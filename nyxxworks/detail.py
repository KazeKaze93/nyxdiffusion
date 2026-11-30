"""Detailing: the places a model draws badly from afar, gone over one by one.

A whole figure in a picture leaves a face or a hand a handful of pixels, and they come out
vague. After a picture is finished, detectors find those places; each is then repainted
large by the host's own masked pass (host.repaint) with the words of the picture, and put
back. It is what the ADetailer extension does on the page of the A1111 family, as a part of
finishing here, on every host.

The detectors are YOLO models read through ultralytics, from the folders the host keeps them
in (host.detectors()). Nothing is downloaded: with no detector file, or without ultralytics,
there is no detailing. A detector file runs code when it is loaded, so only the user's own
folders are read.
"""
import os
import random
from typing import Any, Callable, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter

# What is gone over, in this order, each with the first detector file whose name has one of
# the words of "match". The numbers are those of a chain that has served well with ADetailer
# on anime checkpoints: how sure the detector must be, how many places at most (0: all, up to
# MAX_PLACES), how far the place is grown in pixels, and how strongly it is repainted.
CHAIN = (
    {"name": "parts", "match": ("ntd11",), "confidence": 0.8, "top": 0, "grow": 4, "strength": 0.3},
    {"name": "face", "match": ("face",), "confidence": 0.3, "top": 0, "grow": 4, "strength": 0.3},
    {"name": "hands", "match": ("hand",), "confidence": 0.5, "top": 2, "grow": 8, "strength": 0.4},
)  # type: Tuple[Dict[str, Any], ...]
MAX_PLACES = 6
ENDINGS = (".pt", ".onnx")
# What of a step can be set by hand, and within what.
STEP_LIMITS = {"confidence": (0.05, 0.95), "strength": (0.05, 1.0)}

_loaded = {}  # type: Dict[str, Any]  # the detector used last, by its path


def clean_steps(given):
    # type: (Any) -> Dict[str, Dict[str, Any]]
    """What was set by hand for the steps, as {name: {"on", "confidence", "strength"}}: for
    every step of CHAIN, its own values where nothing fitting was given."""
    given = given if isinstance(given, dict) else {}
    cleaned = {}
    for step in CHAIN:
        mine = given.get(step["name"]) if isinstance(given.get(step["name"]), dict) else {}
        one = {"on": mine.get("on") is not False}
        for key, (low, high) in STEP_LIMITS.items():
            value = mine.get(key)
            fits = not isinstance(value, bool) and isinstance(value, (int, float)) and value == value
            one[key] = round(max(low, min(high, float(value))), 2) if fits else step[key]
        cleaned[step["name"]] = one
    return cleaned


def plan(detectors, settings=None):
    # type: (List[str], Any) -> List[Dict[str, Any]]
    """The steps of CHAIN this host has a detector for, each with the file it uses in "model".
    settings: what was set by hand (clean_steps); a step turned off there is left out."""
    files = sorted((path for path in detectors or [] if path.lower().endswith(ENDINGS)),
                   key=lambda path: os.path.basename(path).lower())
    settings = clean_steps(settings)
    steps = []
    for step in CHAIN:
        model = next((path for path in files if any(word in os.path.basename(path).lower() for word in step["match"])), None)
        mine = settings[step["name"]]
        if model is not None and mine["on"]:
            steps.append(dict(step, model=model, confidence=mine["confidence"], strength=mine["strength"]))
    return steps


def available():
    # type: () -> bool
    """Can detectors be read here at all?"""
    try:
        import ultralytics  # noqa: F401
        return True
    except Exception:
        return False


def find(image, path, confidence):
    # type: (Image.Image, str, float) -> List[Tuple[float, Image.Image]]
    """The places a detector finds in a picture, the surest first: (how sure, mask). A model
    that outlines what it finds gives the outline; one that only frames it gives the frame."""
    from ultralytics import YOLO

    model = _loaded.get(path)
    if model is None:
        _loaded.clear()  # one at a time: they are small, but the next picture rarely needs the last one's
        model = _loaded[path] = YOLO(path)
    result = model(image.convert("RGB"), conf=float(confidence), verbose=False)[0]
    boxes = result.boxes
    scores = [float(value) for value in boxes.conf.tolist()] if boxes is not None else []
    found = []
    if result.masks is not None:
        for score, outline in zip(scores, result.masks.xy):
            points = [(float(x), float(y)) for x, y in outline.tolist()]
            if len(points) < 3:
                continue
            mask = Image.new("L", image.size, 0)
            ImageDraw.Draw(mask).polygon(points, fill=255)
            found.append((score, mask))
    elif boxes is not None:
        for score, box in zip(scores, boxes.xyxy.tolist()):
            mask = Image.new("L", image.size, 0)
            ImageDraw.Draw(mask).rectangle([float(value) for value in box], fill=255)
            found.append((score, mask))
    return sorted(found, key=lambda one: -one[0])


def grown(mask, pixels):
    # type: (Image.Image, int) -> Image.Image
    """A mask with its white grown outward by so many pixels."""
    return mask.filter(ImageFilter.MaxFilter(2 * int(pixels) + 1)) if pixels > 0 else mask


def run(image, params, repaint, steps, finder=find, stopped=lambda: False):
    # type: (Image.Image, Dict[str, Any], Callable[..., Any], List[Dict[str, Any]], Callable[..., Any], Callable[[], bool]) -> Tuple[Image.Image, List[Dict[str, Any]]]
    """Go over a picture step by step: (the picture, what was done as [{"name", "model",
    "found", "done"}]).

    Each step looks at the picture as the steps before it left it, as ADetailer does, and
    repaints every place it finds with the words and settings of the picture (`params`).
    repaint is host.repaint. Ends early when stopped() says so."""
    seed = params.get("seed")
    seed = int(seed) if isinstance(seed, int) and not isinstance(seed, bool) and seed >= 0 else random.randrange(0, 2 ** 31)
    report = []
    turn = 0
    for step in steps:
        if stopped():
            break
        places = finder(image, step["model"], step["confidence"])
        places = places[:step["top"] or MAX_PLACES]
        entry = {"name": step["name"], "model": os.path.basename(step["model"]), "found": len(places), "done": 0}
        report.append(entry)
        for _, mask in places:
            if stopped():
                break
            turn += 1
            how = {"prompt": str(params.get("prompt") or ""), "strength": float(step["strength"]), "seed": seed + turn}
            image = repaint(image, grown(mask, step["grow"]), params, how)[0]
            entry["done"] += 1
    return image, report
