"""Sampling options: what the host's own extensions do to the model, applied by NyxxWorks itself
in its passes, on both hosts. Every option is off unless the request turns it on.

Each option is one of ComfyUI's nodes, which both hosts have (reForge carries them in
ldm_patched.contrib, ComfyUI in comfy_extras), put on a clone of the model for one pass:

- hypertile: self-attention in the larger layers runs over tiles of the picture, faster at
  large sizes (finishing);
- freeu: FreeU v2, the UNet's backbone and skip features weighted anew;
- fresca: FreSca, the guidance's low and high frequencies scaled apart;
- sag: self-attention guidance;
- pag: perturbed-attention guidance;
- apg: adaptive projected guidance, CFG with less over-saturation;
- tcfg: tangential damping of the negative.

A request carries them as "sampling": {name: true or {setting: value}}; an option that is absent
or false is off. Plain Python, nothing of a host: the host hands in a function that runs one of
its nodes.
"""
from typing import Any, Callable, Dict, List, Optional, Tuple

# name: (module of the node, its class, {setting: (default, lowest, highest)}, UNet only).
# Limits and defaults are the nodes' own, except HyperTile's depth (see below). Numbers that
# are whole in the node are ints here; scale_depth is the one switch.
OPTIONS = {
    # Depth 1, not the node's 0: depth 0 tiles only the full-size layers, and SDXL has no
    # attention there, so at 0 HyperTile does nothing on SDXL (measured: the same picture).
    "hypertile": ("nodes_hypertile", "HyperTile",
                  {"tile_size": (256, 1, 2048), "swap_size": (2, 1, 128), "max_depth": (1, 0, 10), "scale_depth": (False, None, None)}, True),
    "freeu": ("nodes_freelunch", "FreeU_V2",
              {"b1": (1.3, 0.0, 10.0), "b2": (1.4, 0.0, 10.0), "s1": (0.9, 0.0, 10.0), "s2": (0.2, 0.0, 10.0)}, True),
    "fresca": ("nodes_fresca", "FreSca",
               {"scale_low": (1.0, 0.0, 10.0), "scale_high": (1.25, 0.0, 10.0), "freq_cutoff": (20, 1, 10000)}, False),
    "sag": ("nodes_sag", "SelfAttentionGuidance", {"scale": (0.5, -2.0, 5.0), "blur_sigma": (2.0, 0.0, 10.0)}, True),
    "pag": ("nodes_pag", "PerturbedAttentionGuidance", {"scale": (3.0, 0.0, 100.0)}, True),
    "apg": ("nodes_apg", "APG", {"eta": (1.0, -10.0, 10.0), "norm_threshold": (5.0, 0.0, 50.0), "momentum": (0.0, -5.0, 1.0)}, False),
    "tcfg": ("nodes_tcfg", "TCFG", {}, False),
}

# The order they go on the model: what changes the model's insides first, then the guidance.
ORDER = ["hypertile", "freeu", "sag", "pag", "fresca", "apg", "tcfg"]

# Options that replace self-attention in the UNet's middle block for a pass of their own.
SELF_ATTENTION = ("hypertile", "sag", "pag")


def _setting(value, default, low, high):
    if isinstance(default, bool):
        return value is True
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return default
    value = max(low, min(high, value))
    return int(round(value)) if isinstance(default, int) else round(float(value), 4)


def clean(given):
    # type: (Any) -> Optional[Dict[str, Any]]
    """The sampling options of a request, usable, or None when none is on. An option is on when
    its key is there and not false: true takes the defaults, an object sets them."""
    if not isinstance(given, dict):
        return None
    found = {}  # type: Dict[str, Any]
    for name in ORDER:
        value = given.get(name)
        if value is not True and not isinstance(value, dict):
            continue
        settings = value if isinstance(value, dict) else {}
        found[name] = dict((key, _setting(settings.get(key), *limits)) for key, limits in OPTIONS[name][2].items())
    return found or None


def unet_only(options):
    # type: (Optional[Dict[str, Any]]) -> List[str]
    """The options that are on and work on a UNet only, not on a diffusion transformer."""
    return [name for name in ORDER if name in (options or {}) and OPTIONS[name][3]]


def conflict(request):
    # type: (Dict[str, Any]) -> Optional[str]
    """Why the request's sampling options cannot go with the rest of it, or None."""
    options = request.get("sampling") or {}
    if not options:
        return None
    given = request.get("regions") or {}
    named = [name for name in SELF_ATTENTION if name in options]
    if named and given.get("bound", 0) > 0:
        # Bounded regions replace self-attention themselves.
        return "%s cannot go together with bounded regions: turn one of them off." % _label(named[0])
    if "hypertile" in options:
        # HyperTile cuts self-attention into tiles; a region's LoRA places its masks on the
        # whole frame's grid and would land in the wrong places on a tile.
        from . import masked_lora

        if any(masked_lora.split_tags(text)[1] for text in given.get("prompts") or []):
            return "HyperTile cannot go together with a LoRA in a region: turn HyperTile off for this request."
    return None


LABELS = {"hypertile": "HyperTile", "freeu": "FreeU", "fresca": "FreSca", "sag": "SAG", "pag": "PAG", "apg": "APG", "tcfg": "TCFG"}


def _label(name):
    return LABELS.get(name, name)


def apply(model, options, node=None):
    # type: (Any, Optional[Dict[str, Any]], Optional[Callable[[str, str, Any, Dict[str, Any]], Any]]) -> Any
    """The model with the options that are on, in ORDER; the model itself when none is. node is
    the host's way to run one of its nodes: (module, class, model, settings) -> patched model."""
    options = options or {}
    for name in ORDER:
        if name not in options:
            continue
        if node is None:
            raise RuntimeError("This host cannot apply %s." % _label(name))
        module, kind, _, _ = OPTIONS[name]
        model = node(module, kind, model, dict(options[name]))
    return model


def applied(options):
    # type: (Optional[Dict[str, Any]]) -> List[Tuple[str, Dict[str, Any]]]
    """The options that are on as (label, settings), in the order they go on."""
    return [(_label(name), options[name]) for name in ORDER if name in (options or {})]
