"""The scale of a LoRA whose file keeps it in the header alone.

Most files have an `.alpha` tensor beside each layer, and ComfyUI's core scales the layer by
alpha / rank. diffusers writes no such tensor: it puts PEFT's settings into the safetensors header,
under "lora_adapter_metadata", as one JSON object of "PART.FIELD" ("transformer.lora_alpha",
"text_encoder.r"). The core does not read them, so such a LoRA would act at a scale of 1: at half its
strength where alpha is twice the rank, far too strong where alpha is 1.

Here the scale is put into the layers themselves (the up half times the scale), as the file is
read, before any of its names are changed: the names in the header's patterns are those of the file.
A layer with an alpha of its own is left alone, and a file without the header is the very same.

`ss_network_alpha` of kohya's trainer is not used: it writes alpha tensors, and its own loader takes a
layer without one at a scale of 1.
"""

import json
import math
import re

from typing import Any, Dict, List, Optional, Tuple

KEY = "lora_adapter_metadata"
# The ends of a layer's two halves (up, down), as the core reads them: longer ones first.
HALVES = (
    (".lora_B.default.weight", ".lora_A.default.weight"),
    (".lora_B.weight", ".lora_A.weight"),
    (".lora_linear_layer.up.weight", ".lora_linear_layer.down.weight"),
    (".lora.up.weight", ".lora.down.weight"),
    ("_lora.up.weight", "_lora.down.weight"),
    (".lora_up.weight", ".lora_down.weight"),
    (".lora_B", ".lora_A"),
)
PLAIN = re.compile(r"^\^?[\w.]+$")


class Unread(Exception):
    """The header has settings, and what scale they mean cannot be told."""


def _number(value):
    # type: (Any) -> float
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise Unread("a rank or an alpha is not a number above 0: %r" % (value,))
    return float(value)


def sections(header):
    # type: (Dict[str, str]) -> Dict[str, Dict[str, Any]]
    """PEFT's settings of each part of the model ({"transformer": {field: value}}); {} without them."""
    said = (header or {}).get(KEY)
    if not said:
        return {}
    try:
        found = json.loads(said)
    except (ValueError, RecursionError):
        raise Unread("the settings are not JSON")
    if found is None:
        return {}
    if not isinstance(found, dict):
        raise Unread("the settings are not an object")
    made = {}  # type: Dict[str, Dict[str, Any]]
    for key, value in found.items():
        part, _, field = str(key).rpartition(".")
        made.setdefault(part, {})[field] = value
    return made


def _of_layer(pattern, layer, usual):
    # type: (Any, str, Any) -> Any
    """The value a pattern ({name: value}) gives a layer, by the end of its name as PEFT looks it
    up, else the usual one. PEFT takes the names as regular expressions; only plain ones are here."""
    if not pattern:
        return usual
    if not isinstance(pattern, dict):
        raise Unread("a pattern is not an object")
    for name, value in pattern.items():
        if not PLAIN.match(name):
            raise Unread("a pattern names its layers by an expression: %r" % name)
        if layer == name.lstrip("^") or (not name.startswith("^") and layer.endswith("." + name)):
            return value
    return usual


def _pairs(state):
    # type: (Dict[str, Any]) -> List[Tuple[str, str, str]]
    """[(layer, key of its up half, key of its down half)] of the layers with no alpha of their own."""
    found = []
    for key in state:
        for up, down in HALVES:
            if key.endswith(up):
                layer = key[:-len(up)]
                if layer + down in state and layer + ".alpha" not in state:
                    found.append((layer, key, layer + down))
                break
    return found


def _scale(settings, layer, rank):
    # type: (Dict[str, Any], str, int) -> float
    if "lora_alpha" not in settings:
        raise Unread("no lora_alpha")
    wanted = _number(_of_layer(settings.get("rank_pattern"), layer, settings.get("r", rank)))
    if wanted != rank:
        raise Unread("the rank of %s is %d, the settings say %g" % (layer, rank, wanted))
    alpha = _number(_of_layer(settings.get("alpha_pattern"), layer, settings["lora_alpha"]))
    return alpha / (math.sqrt(rank) if settings.get("use_rslora") is True else rank)


def _other_kind(settings):
    # type: (Dict[str, Any]) -> bool
    """Settings of LoKr or LoHa that ask for a scale other than 1, which the core gives them."""
    if str(settings.get("peft_type") or "LORA").upper() == "LORA":
        return False
    return bool(settings.get("alpha_pattern")) or bool(settings.get("rank_pattern")) or settings.get("alpha") != settings.get("r")


def scales(state, header):
    # type: (Dict[str, Any], Dict[str, str]) -> Dict[str, float]
    """{key of an up half: what it is multiplied by} for the layers the header gives another scale
    than 1. Unread when the header cannot be followed: then no layer is scaled, never some of them."""
    parts = sections(header)
    if not parts:
        return {}
    pairs = _pairs(state)
    if any(_other_kind(settings) for settings in parts.values()) and not any(key.endswith(".alpha") for key in state):
        raise Unread("settings of another kind than LoRA")
    parts = dict((part, settings) for part, settings in parts.items() if str(settings.get("peft_type") or "LORA").upper() == "LORA")
    made, used = {}, set()
    for layer, up, down in pairs:
        part = next((one for one in sorted(parts, key=len, reverse=True) if one and layer.startswith(one + ".")), None)
        if part is None and "" in parts:
            part = ""
        if part is None:
            continue
        used.add(part)
        scale = _scale(parts[part], layer[len(part) + 1:] if part else layer, int(state[down].shape[0]))
        if scale != 1.0:
            made[up] = scale
    if pairs and not used and parts:
        # The layers were renamed after the file was made. Settings that are one for all still say it.
        only = list(parts.values())
        if len(only) != 1 or only[0].get("alpha_pattern") or only[0].get("rank_pattern"):
            raise Unread("the settings are for parts the file does not name")
        for layer, up, down in pairs:
            scale = _scale(only[0], layer, int(state[down].shape[0]))
            if scale != 1.0:
                made[up] = scale
    return made


def applied(state, header):
    # type: (Dict[str, Any], Dict[str, str]) -> Tuple[Dict[str, Any], Optional[str]]
    """The LoRA's tensors with the header's scale in them, the very `state` given when there is none
    to put in; and why the header could not be followed, else None."""
    try:
        found = scales(state, header)
    except Unread as error:
        return state, str(error)
    if not found:
        return state, None
    made = dict(state)
    downs = dict((up, down) for _, up, down in _pairs(state))
    for up, scale in found.items():
        # In full precision: a small alpha would take half-precision numbers below what they can hold.
        made[up] = state[up].float() * scale
        made[downs[up]] = state[downs[up]].float()
    return made, None
