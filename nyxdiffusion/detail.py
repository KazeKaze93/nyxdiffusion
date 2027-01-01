"""Detailing: the places a model draws badly from afar, gone over one by one.

A whole figure in a picture leaves a face or a hand a handful of pixels, and they come out
vague. After a picture is finished, detectors find those places; each is then repainted
large by the host's own masked pass (host.repaint) with the words of the picture, and put
back. It is what the ADetailer extension does on the page of the A1111 family, as a part of
finishing here, on every host.

The detectors are YOLO models read through ultralytics, from the folders the host keeps them
in (host.detectors()). Nothing is downloaded: with no detector file, or without ultralytics,
there is no detailing. A detector file could run code when it is loaded: the library is told to
read it strictly (__init__.py), and a file with anything but a model in it is refused.
"""
import os
import random
from typing import Any, Callable, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter

from . import read_files, seeds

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

_loaded = {}  # type: Dict[Any, Any]  # the detector used last, by its path and what the file was


def clean_steps(given):
    # type: (Any) -> Dict[str, Dict[str, Any]]
    """What was set by hand for the steps, as {name: {"on", "confidence", "strength"}}: only
    what was given and fits. What was not set by hand is not filled in here, so that it keeps
    following where the steps come from (the host's own detailing settings, or CHAIN)."""
    given = given if isinstance(given, dict) else {}
    cleaned = {}
    for name, mine in given.items():
        if not isinstance(name, str) or not isinstance(mine, dict):
            continue
        one = {}  # type: Dict[str, Any]
        if isinstance(mine.get("on"), bool):
            one["on"] = mine["on"]
        for key, (low, high) in STEP_LIMITS.items():
            value = mine.get(key)
            if not isinstance(value, bool) and isinstance(value, (int, float)) and value == value:
                one[key] = round(max(low, min(high, float(value))), 2)
        if one:
            cleaned[name[:60]] = one
    return cleaned


def name_of(detector, taken):
    # type: (str, List[str]) -> str
    """The name a step is shown by: the word of CHAIN its detector file has (parts, face,
    hands), else the file's own name; a second step of the same name gets a number."""
    base = os.path.basename(detector)
    lower = base.lower()
    name = next((step["name"] for step in CHAIN if any(word in lower for word in step["match"])), os.path.splitext(base)[0])
    found, number = name, 2
    while found in taken:
        found, number = "%s %d" % (name, number), number + 1
    return found


def plan(detectors, settings=None, tabs=None):
    # type: (List[str], Any, Any) -> List[Dict[str, Any]]
    """The steps of detailing, each with the detector file it uses in "model".

    tabs: the host's own detailing settings (Host.detail_tabs(): ADetailer's tabs on the A1111
    family), in their order, with their numbers. Without them, the steps of CHAIN this host has a
    detector for. settings: what was set by hand (clean_steps); it wins over both, and a step
    turned off there is left out."""
    files = sorted((path for path in detectors or [] if path.lower().endswith(ENDINGS)),
                   key=lambda path: os.path.basename(path).lower())
    settings = clean_steps(settings)
    found = []  # type: List[Dict[str, Any]]
    if tabs:
        for tab in tabs:
            wanted = os.path.basename(str(tab.get("detector") or "")).lower()
            model = next((path for path in files if os.path.basename(path).lower() == wanted), None)
            if model is not None:
                found.append(dict(tab, name=name_of(model, [step["name"] for step in found]), model=model))
    else:
        for step in CHAIN:
            model = next((path for path in files if any(word in os.path.basename(path).lower() for word in step["match"])), None)
            if model is not None:
                found.append(dict(step, model=model))
    steps = []
    for step in found:
        mine = settings.get(step["name"], {})
        if mine.get("on") is not False:
            steps.append(dict(step, confidence=mine.get("confidence", step["confidence"]), strength=mine.get("strength", step["strength"])))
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

    known = (path, read_files.state_of(path))  # another file may have been put in its place
    model = _loaded.get(known)
    if model is None:
        _loaded.clear()  # one at a time: they are small, but the next picture rarely needs the last one's
        try:
            model = _loaded[known] = YOLO(path)
        except TypeError as error:  # what the strict reading raises
            if "references types outside" not in str(error):
                raise
            raise RuntimeError("The detector %s was not loaded: there is more in it than a detector needs, and such a file could run a program of its own. Use another one."
                               % os.path.basename(path))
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


def of_faces(step):
    # type: (Dict[str, Any]) -> bool
    """Whether a step goes over faces (name_of() names it so)."""
    return str(step["name"]).split(" ")[0] == "face"


def run(image, params, repaint, steps, finder=find, stopped=lambda: False, on_step=lambda name: None, looks=None):
    # type: (Image.Image, Dict[str, Any], Callable[..., Any], List[Dict[str, Any]], Callable[..., Any], Callable[[], bool], Callable[[str], None], Optional[Callable[[], List[Dict[str, Any]]]]) -> Tuple[Image.Image, List[Dict[str, Any]]]
    """Go over a picture step by step: (the picture, what was done as [{"name", "model",
    "found", "done"}]).

    Each step looks at the picture as the steps before it left it, as ADetailer does, and
    repaints every place it finds with the words and settings of the picture (`params`).
    A picture made with regions (params["regions"]) gives each place the words of the base and
    of the region the place lies in: two faces get the words of their own characters.
    repaint is host.repaint. Ends early when stopped() says so. on_step(name) is told of each
    step before it looks for its places. looks() gives the character the picture was made to
    follow, [{"image", "weight"}]: its faces are gone over with that followed again (repaint's
    how["looks"]), its hands and parts are not. Asked for once, when there is a face."""
    from . import regions as regional

    given = params.get("regions") if isinstance(params.get("regions"), dict) else None
    seed = params.get("seed")
    seed = int(seed) if isinstance(seed, int) and not isinstance(seed, bool) and seed >= 0 else random.randrange(0, 2 ** 31)
    report = []
    turn = 0
    for step in steps:
        if stopped():
            break
        on_step(step["name"])
        places = finder(image, step["model"], step["confidence"])
        # The places kept, when there are more than "top": the surest, or the largest.
        if step.get("by") == "area":
            places = sorted(places, key=lambda one: -area(one[1]))
        places = places[:step["top"] or MAX_PLACES]
        entry = {"name": step["name"], "model": os.path.basename(step["model"]), "found": len(places), "done": 0}
        report.append(entry)
        followed = looks() if looks is not None and places and of_faces(step) and not stopped() else []
        if followed:
            entry["look"] = True
        for _, mask in places:
            if stopped():
                break
            turn += 1
            mine = params
            if given:
                number = regional.owner_of(mask, given)
                prompt, negative = regional.words_for(given, number, str(params.get("prompt") or ""), str(params.get("negative") or ""))
                mine = dict(params, prompt=prompt, negative=negative)
                entry.setdefault("regions", []).append(number)
            how = repaint_how(step, mine, seeds.after(seed, turn), image.size)
            if followed:
                how.update(looks=followed, looks_own=True)
            image = repaint(image, grown(mask, step["grow"]), mine, how)[0]
            entry["done"] += 1
    return image, report


def area(mask):
    # type: (Image.Image) -> int
    """How many pixels of a mask are white."""
    return int(sum(mask.convert("L").point(lambda value: 1 if value > 127 else 0).histogram()[1:]))


def repaint_how(step, params, seed, size):
    # type: (Dict[str, Any], Dict[str, Any], int, Tuple[int, int]) -> Dict[str, Any]
    """What host.repaint is asked for one place of a step: the words (the step's own, with
    [PROMPT] standing for the picture's, as in ADetailer; the picture's when it has none), the
    strength and the seed, and what the step sets of its own: steps, CFG, sampler, schedule,
    the edge of the mask, the room around the place, and the size it is repainted at
    ("picture": as large as the picture)."""
    own = str(params.get("prompt") or "")
    words = str(step.get("prompt") or "").strip()
    how = {"prompt": words.replace("[PROMPT]", own) if words else own, "strength": float(step["strength"]), "seed": int(seed)}
    against = str(step.get("negative") or "").strip()
    if against:
        how["negative"] = against.replace("[PROMPT]", str(params.get("negative") or ""))
    for key in ("steps", "cfg", "sampler", "scheduler", "blur", "padding"):
        if step.get(key) not in (None, ""):
            how[key] = step[key]
    if step.get("size") == "picture":
        how["size"] = [int(size[0]), int(size[1])]
    elif isinstance(step.get("size"), (list, tuple)) and len(step["size"]) == 2:
        how["size"] = [int(step["size"][0]), int(step["size"][1])]
    return how
