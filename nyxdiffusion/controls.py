"""ControlNet units in a request: a reference card followed in any way the host's ControlNet can.

request["controls"] is a list of units, each
    {"ref": a reference card's id, "type": one of TYPES, "preprocessor": a name the host gives
     for that type, or "none" (the card is the hint as it is), "model": a ControlNet model the
     host gives for that type, "weight": 0..2, "start", "end": shares of the steps,
     "mode": one of MODES the host can do, "resolution": the preprocessor's, 0 for the
     picture's own size (pixel perfect), and optionally "settings": {name: number} of the
     preprocessor's own (its thresholds), "mask": a card whose white is where the unit acts}

What each type has on a host comes from Host.control_types():
    {type: {"preprocessors": [...], "models": [...], "modes": [...],
            "settings": {preprocessor: [{"name", "label", "min", "max", "default", "integer"}]}}}
and only what is there is kept. The simple references (references.KINDS: a pose, a
character, a style) stay as they are and go in the same pass.

A union ControlNet (xinsir's) is told the kind of hint by UNION_OF, in the names of ComfyUI's
control_types, which reForge has too (comfy.cldm, ldm_patched.controlnet before). Plain Python, nothing of a host.
"""
import re
from typing import Any, Callable, Dict, List, Optional

TYPES = ("pose", "lines", "edges", "softedge", "scribble", "depth", "normal", "segmentation", "tile", "recolor", "inpaint", "qr")
MODES = ("balanced", "prompt", "picture")
MAX_IN_REQUEST = 4
LIMITS = {"weight": (0.0, 2.0), "start": (0.0, 1.0), "end": (0.0, 1.0), "resolution": (0, 2048)}
DEFAULTS = {"weight": 1.0, "start": 0.0, "end": 1.0, "resolution": 0, "mode": "balanced"}
NO_PREPROCESSOR = "none"

# A union model's kind of hint for each type (comfy/cldm/control_types.py); None: it has none.
UNION_OF = {
    "pose": "openpose", "depth": "depth", "lines": "canny/lineart/anime_lineart/mlsd",
    "edges": "canny/lineart/anime_lineart/mlsd", "softedge": "hed/pidi/scribble/ted",
    "scribble": "hed/pidi/scribble/ted", "normal": "normal", "segmentation": "segment", "tile": "tile",
    "inpaint": "repaint", "recolor": None, "qr": None,
}
# Words in a ControlNet file's name that say it is made for a type; a union model is for all.
MODEL_WORDS = {
    "pose": ("openpose", "pose", "dwpose"), "lines": ("lineart", "line"), "edges": ("canny", "edge", "mlsd"),
    "softedge": ("softedge", "hed", "pidi"), "scribble": ("scribble", "sketch"), "depth": ("depth",),
    "normal": ("normal",), "segmentation": ("seg",), "tile": ("tile", "blur"), "recolor": ("recolor", "color"),
    "inpaint": ("inpaint",),
    # A QR ControlNet (QR Code Monster, the Illusion Diffusion models): its card is the code itself.
    "qr": ("qrcode", "qr_code", "qr-code", "illusion"),
}
UNION_WORDS = ("union", "promax")

# The families of models that have ControlNets of their own, and the name those are told by
# (model_index.control_family). The others have none: nothing
# was published for them. That of MiniMax H3 is for the video model: on H3 Image it disturbs a picture and steers nothing.
# Where a new unit starts for the models of a base, where its makers say otherwise than DEFAULTS. At weight 1 to the
# end FLUX.1 keeps the lines and forgets the prompt (tried with Union Pro 2.0).
STARTS = {"FLUX.1": {"weight": 0.7, "end": 0.8}}  # type: Dict[str, Dict[str, float]]
FAMILY_BASES = {"anima": "Anima", "zimage": "Z-Image", "flux1": "FLUX.1", "flux1schnell": "FLUX.1", "qwenimage": "Qwen-Image",
                "qwenimage21": "Qwen-Image 2.1", "mossimage": "MOSS-Image"}
# The control LoRAs of MOSS-Image, which read the guide as a reference picture: told by their names, as
# they are LoRAs like any other.
CONTROL_LORA = re.compile(r"moss.?image.*(canny|depth|normal|pose).*control|moss.?image.*control.*(canny|depth|normal|pose)", re.I)
# The kind of hint a union ControlNet of FLUX.1 with numbered modes is told (InstantX's and the first Union Pro).
FLUX_MODES = {"edges": 0, "tile": 1, "depth": 2, "pose": 4, "recolor": 5}


def is_union(name):
    # type: (str) -> bool
    return any(word in str(name).lower() for word in UNION_WORDS)


def kinds_named(name):
    # type: (str) -> List[str]
    """The types a file's name says it is made for."""
    lower = str(name).lower()
    return [kind for kind in TYPES if any(word in lower for word in MODEL_WORDS[kind])]


def models_for(kind, names, told=None):
    # type: (str, List[str], Optional[Dict[str, Any]]) -> List[str]
    """Of a host's ControlNet files, those for a type: by the words of their names, and every
    union model. A union model without ProMax has no repaint (inpaint). `told`: {name: its types}
    of the files whose header says them (those of the families)."""
    words = MODEL_WORDS.get(kind, ())
    found = []
    for name in names:
        lower = str(name).lower()
        if not name or lower == "none":
            continue
        if told and name in told:
            if kind in told[name]:
                found.append(name)
            continue
        union = is_union(lower) and UNION_OF.get(kind) is not None and (kind != "inpaint" or "promax" in lower)
        if union or any(word in lower for word in words):
            found.append(name)
    return found


def _number(value, key):
    low, high = LIMITS[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        value = DEFAULTS[key]
    value = max(low, min(high, float(value)))
    return int(round(value)) if key == "resolution" else round(value, 3)


def clean(given, offered, card_exists):
    # type: (Any, Dict[str, Dict[str, List[str]]], Callable[[str], bool]) -> List[Dict[str, Any]]
    """The units of a request that the host can follow: a known type, a model and a
    preprocessor it has for it, a card that exists; numbers in their limits, the end after the
    start, a mode it can do. Others are left out."""
    made = []  # type: List[Dict[str, Any]]
    for unit in given if isinstance(given, list) else []:
        if len(made) >= MAX_IN_REQUEST:
            break
        if not isinstance(unit, dict) or unit.get("type") not in TYPES:
            continue
        kind = unit["type"]
        has = offered.get(kind) or {}
        if unit.get("model") not in (has.get("models") or []):
            continue
        preprocessor = unit.get("preprocessor") or NO_PREPROCESSOR
        if preprocessor != NO_PREPROCESSOR and preprocessor not in (has.get("preprocessors") or []):
            continue
        card = str(unit.get("ref") or "")
        if not card or not card_exists(card):
            continue
        start, end = _number(unit.get("start"), "start"), _number(unit.get("end"), "end")
        if end <= start:
            start, end = DEFAULTS["start"], DEFAULTS["end"]
        mode = unit.get("mode") if unit.get("mode") in (has.get("modes") or ["balanced"]) else "balanced"
        found = {"ref": card, "type": kind, "preprocessor": preprocessor, "model": unit["model"],
                 "weight": _number(unit.get("weight"), "weight"), "start": start, "end": end, "mode": mode,
                 "resolution": _number(unit.get("resolution"), "resolution")}
        settings = clean_settings(unit.get("settings"), (has.get("settings") or {}).get(preprocessor) or [])
        if settings:
            found["settings"] = settings
        mask = unit.get("mask")
        if isinstance(mask, str) and mask and card_exists(mask):
            found["mask"] = mask
        made.append(found)
    return made


def clean_settings(given, specs):
    # type: (Any, List[Dict[str, Any]]) -> Dict[str, Any]
    """A preprocessor's settings set by hand, each one it has (specs: {"name", "min", "max",
    "integer"}) and in its limits; the rest stay its own defaults."""
    given = given if isinstance(given, dict) else {}
    made = {}  # type: Dict[str, Any]
    for spec in specs:
        value = given.get(spec["name"])
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            continue
        value = max(float(spec["min"]), min(float(spec["max"]), float(value)))
        made[spec["name"]] = int(round(value)) if spec.get("integer") else round(value, 4)
    return made


def masked_control(net, mask, width, height):
    """A copy of a ControlNet (ComfyUI's, or reForge's ldm_patched one: the same control_merge
    and copy) whose own control is weighted by a mask (PIL, white where it acts), at the size
    of each of its outputs. Neither host is given a unit's mask: ComfyUI's apply node has
    none, and reForge's preprocessors would take it as their own."""
    return weigh(net.copy(), mask, width, height)


def on_tokens(weights, tokens):
    """A mask (1, 1, height, width) at the places of a transformer's picture tokens, row by row
    (1, tokens, 1); None when the tokens are not a picture of its shape."""
    import torch.nn.functional as F

    high, wide = weights.shape[-2:]
    rows = int(round((tokens * high / float(wide)) ** 0.5))
    if rows < 1 or tokens % rows:
        return None
    return F.interpolate(weights, size=(rows, tokens // rows), mode="bilinear").reshape(1, tokens, 1)


def weigh(target, mask, width, height):
    """Weight a ControlNet's own control by a mask, in place (a ControlNet already in a pass's
    chain, as on reForge). The control of a ControlNet before it in the chain is left as it
    is; its copies are weighted too."""
    import numpy as np
    import torch
    import torch.nn.functional as F

    weights = torch.from_numpy(np.asarray(mask.convert("L").resize((int(width), int(height))), dtype=np.float32) / 255.0)[None, None]

    def placed(x):
        if x is None or x.ndim not in (3, 4):
            return x
        if x.ndim == 4:
            return x * F.interpolate(weights.to(x.device, x.dtype), size=tuple(x.shape[-2:]), mode="bilinear")
        where = on_tokens(weights, x.shape[1])  # the models made of transformer blocks alone
        return x if where is None else x * where.to(x.device, x.dtype)

    def weighted(control):
        return dict((key, [placed(x) for x in outputs]) for key, outputs in control.items())

    merge, copy = target.control_merge, target.copy

    def control_merge(control, control_prev, output_dtype):
        return merge(weighted(control), control_prev, output_dtype)

    target.control_merge = control_merge
    target.copy = lambda: weigh(copy(), mask, width, height)
    return target

class _Weighed(object):
    """A patch of a model's blocks that adds to the picture's tokens in place, its sum weighed by a mask."""

    def __init__(self, patch, weights):
        self.patch, self.weights = patch, weights

    def __call__(self, kwargs):
        img, high, wide = kwargs["img"], kwargs["x"].shape[-2] // 2, kwargs["x"].shape[-1] // 2
        before = img.clone()
        made = self.patch(kwargs)
        import torch.nn.functional as F
        # The picture's tokens stand first, row by row; what may follow them is padding.
        where = F.interpolate(self.weights, size=(high, wide), mode="bilinear").reshape(1, high * wide, 1).to(img.device, img.dtype)
        part = slice(0, high * wide)
        img[:, part] = before[:, part] + (img[:, part] - before[:, part]) * where
        return made

    def to(self, where):
        self.patch.to(where)
        return self

    def models(self):
        return self.patch.models()


def masked_patch(model, mask, width, height):
    """Weigh by a mask (PIL, white where it acts) what the ControlNet just put on this clone of a model as a
    patch of its blocks adds (Z-Image's, DiffSynth's for Qwen-Image)."""
    import numpy as np
    import torch

    weights = torch.from_numpy(np.asarray(mask.convert("L").resize((int(width), int(height))), dtype=np.float32) / 255.0)[None, None]
    patches = model.model_options["transformer_options"]["patches"]
    for name in ("noise_refiner", "double_block"):
        if patches.get(name) and not isinstance(patches[name][-1], _Weighed) and hasattr(patches[name][-1], "model_patch"):
            patches[name] = patches[name][:-1] + [_Weighed(patches[name][-1], weights)]


def union_kind(units):
    # type: (List[Dict[str, Any]]) -> Optional[str]
    """The one kind of hint to tell the union models of a pass where a host can tell them only
    one (the A1111 family): that of its union units when they all share it, else None."""
    kinds = set(UNION_OF.get(unit["type"]) for unit in units if is_union(unit["model"]))
    return kinds.pop() if len(kinds) == 1 else None
