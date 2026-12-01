"""Sampling options: what the host's own extensions do to the model, applied by NyxxWorks itself
in its passes, on both hosts. Every option is off unless the request turns it on.

- HyperTile: self-attention in the larger layers runs over tiles of the picture instead of the
  whole of it, which is faster at large sizes (finishing). It is ComfyUI's HyperTile node, which
  both hosts have (reForge: ldm_patched.contrib.nodes_hypertile), put on a clone of the model.

A request carries them as "sampling": {"hypertile": {"tile_size", "swap_size", "max_depth",
"scale_depth"}}; an option that is absent is off. Plain Python, nothing of a host: the host
hands in its own node when the option is applied.
"""
from typing import Any, Callable, Dict, Optional

# name: (default, lowest, highest), the limits the host's own HyperTile extension has. The
# default depth is 1, not the host's 0: depth 0 tiles only the full-size layers, and SDXL has no
# attention there, so at 0 HyperTile does nothing on SDXL (measured: the same picture).
HYPERTILE = {
    "tile_size": (256, 1, 2048),
    "swap_size": (2, 1, 128),
    "max_depth": (1, 0, 10),
}


def _number(value, default, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return default
    return int(round(max(low, min(high, value))))


def clean(given):
    # type: (Any) -> Optional[Dict[str, Any]]
    """The sampling options of a request, usable, or None when none is on. An option is on when
    its key is there and not false: true takes the host's defaults, an object sets them."""
    if not isinstance(given, dict):
        return None
    found = {}  # type: Dict[str, Any]
    hypertile = given.get("hypertile")
    if hypertile is True or isinstance(hypertile, dict):
        settings = hypertile if isinstance(hypertile, dict) else {}
        made = dict((name, _number(settings.get(name), *limits)) for name, limits in HYPERTILE.items())
        made["scale_depth"] = settings.get("scale_depth") is True
        found["hypertile"] = made
    return found or None


def conflict(request):
    # type: (Dict[str, Any]) -> Optional[str]
    """Why the request's sampling options cannot go with the rest of it, or None. HyperTile cuts
    self-attention into tiles; a region's LoRA and bounded regions place their masks on the
    whole frame's grid and would land in the wrong places on a tile."""
    if not (request.get("sampling") or {}).get("hypertile"):
        return None
    given = request.get("regions") or {}
    if given.get("bound", 0) > 0:
        return "HyperTile cannot go together with bounded regions: turn one of them off."
    from . import masked_lora

    if any(masked_lora.split_tags(text)[1] for text in given.get("prompts") or []):
        return "HyperTile cannot go together with a LoRA in a region: turn HyperTile off for this request."
    return None


def apply(model, options, hypertile=None):
    # type: (Any, Optional[Dict[str, Any]], Optional[Callable[..., Any]]) -> Any
    """The model with the options that are on; the model itself when none is. hypertile is the
    host's node as a function (model, tile_size, swap_size, max_depth, scale_depth) -> model,
    which patches a clone."""
    options = options or {}
    if options.get("hypertile"):
        if hypertile is None:
            raise RuntimeError("This host has no HyperTile.")
        settings = options["hypertile"]
        model = hypertile(model, settings["tile_size"], settings["swap_size"], settings["max_depth"], settings["scale_depth"])
    return model
