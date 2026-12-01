"""ControlNet units in a request: a reference card followed in any way the host's ControlNet can.

request["controls"] is a list of units, each
    {"ref": a reference card's id, "type": one of TYPES, "preprocessor": a name the host gives
     for that type, or "none" (the card is the hint as it is), "model": a ControlNet model the
     host gives for that type, "weight": 0..2, "start", "end": shares of the steps,
     "mode": one of MODES the host can do, "resolution": the preprocessor's, 0 for the
     picture's own size (pixel perfect)}

What each type has on a host comes from Host.control_types():
    {type: {"preprocessors": [...], "models": [...], "modes": [...]}}
and only what is there is kept. The simple references (references.KINDS: a pose, a
character, a style) stay as they are and go in the same pass.

A union ControlNet (xinsir's) is told the kind of hint by UNION_OF, in the names of ComfyUI's
control_types, which reForge's ldm_patched has too. Plain Python, nothing of a host.
"""
from typing import Any, Callable, Dict, List, Optional

TYPES = ("pose", "lines", "edges", "softedge", "scribble", "depth", "normal", "segmentation", "tile", "recolor", "inpaint")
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
    "inpaint": "repaint", "recolor": None,
}
# Words in a ControlNet file's name that say it is made for a type; a union model is for all.
MODEL_WORDS = {
    "pose": ("openpose", "pose", "dwpose"), "lines": ("lineart", "line"), "edges": ("canny", "edge", "mlsd"),
    "softedge": ("softedge", "hed", "pidi"), "scribble": ("scribble", "sketch"), "depth": ("depth",),
    "normal": ("normal",), "segmentation": ("seg",), "tile": ("tile", "blur"), "recolor": ("recolor", "color"),
    "inpaint": ("inpaint",),
}
UNION_WORDS = ("union", "promax")


def is_union(name):
    # type: (str) -> bool
    return any(word in str(name).lower() for word in UNION_WORDS)


def models_for(kind, names):
    # type: (str, List[str]) -> List[str]
    """Of a host's ControlNet files, those for a type: by the words of their names, and every
    union model. A union model without ProMax has no repaint (inpaint)."""
    words = MODEL_WORDS.get(kind, ())
    found = []
    for name in names:
        lower = str(name).lower()
        if not name or lower == "none":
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
        made.append({"ref": card, "type": kind, "preprocessor": preprocessor, "model": unit["model"],
                     "weight": _number(unit.get("weight"), "weight"), "start": start, "end": end, "mode": mode,
                     "resolution": _number(unit.get("resolution"), "resolution")})
    return made


def union_kind(units):
    # type: (List[Dict[str, Any]]) -> Optional[str]
    """The one kind of hint to tell the union models of a pass where a host can tell them only
    one (the A1111 family): that of its union units when they all share it, else None."""
    kinds = set(UNION_OF.get(unit["type"]) for unit in units if is_union(unit["model"]))
    return kinds.pop() if len(kinds) == 1 else None
