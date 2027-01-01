"""The editor's server side: the images being worked on, and the routes the page calls.

The same routes are added to an A1111-family host (FastAPI, see register) and to ComfyUI
(aiohttp, see register_aiohttp). Everything a route does is a plain function that returns (status,
body), so the hosts share it and tests can call it directly.

The page holds the whole job (mask strokes, bones, creases, donors, settings) and sends
it with each call; the server keeps no tool state of its own, only the image, the last
draft built from a job, and the variants of the last run.

A run takes a while (several seeds, one or two passes each), so it goes on in a thread of
its own: /run starts it, /run/state tells how far it got, /run/stop ends it after the
variant being made.
"""
import collections
import io
import json
import os
import re
import sys
import threading
import time
import traceback
import uuid
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import numpy as np
from PIL import Image, PngImagePlugin

from . import access
from . import job as J
from . import passes
from .erase import filling
from .fan import fan
from .patch import patch_fill

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTENSION = os.path.basename(BASE_DIR)
SETTINGS_FILE = os.path.join(BASE_DIR, "user_settings.json")
PREFIX = "/anatomy_fix"
MAX_SESSIONS = 6
UNDO_STEPS = 8
MAX_POINTS = 4000  # per stroke; a page sends far fewer

MISSING_PAGE = ("<html><body style='font-family:sans-serif;background:#111;color:#ddd;padding:2em'>"
                "<h3>Anatomy Fix: the editor is not built</h3><p>ui/dist/index.html is missing. Reinstall the "
                "extension, or build the editor with <code>npm run build</code> in the ui folder.</p></body></html>")

MODEL_DEFAULTS = {
    "steps": 28, "cfg": 5.0, "sampler": "Euler a", "resolution": 1024, "padding": 48, "blur": 6, "count": 4,
    "seed": -1, "soft": False,
}
LIMITS = {
    "steps": (1, 150), "cfg": (0.0, 30.0), "resolution": (512, 1536), "padding": (8, 256), "blur": (0, 32),
    "count": (1, 64), "seed": (-1, 2 ** 64 - 1),
    "outline": (0.0, 6.0), "shading": (0.0, 1.0), "surface": (0.0, 1.0), "depth": (0.0, 1.0), "lash": (0.0, 0.6),
    "drawn": (0.1, 0.9), "erased": (0.3, 1.0), "behind": (0.3, 1.0), "mended": (0.1, 1.0), "split": (0.1, 0.9),
    "copy": (0.1, 0.9), "edge": (0.1, 0.9), "eye": (0.1, 0.9), "teeth": (0.1, 0.9), "top": (0.0, 1.0), "bottom": (0.0, 1.0), "gaps": (0, 24),
    "width": (1.0, 600.0), "radius": (1.0, 400.0), "cover": (0.0, 0.9), "lower": (0.0, 0.9),
    "gaze": (-1.5, 1.5), "guide_weight": (0.0, 2.0), "guide_end": (0.05, 1.0),
}

_lock = threading.Lock()
_sessions = collections.OrderedDict()  # type: collections.OrderedDict
NODE_IMAGES = {}  # type: Dict[str, Image.Image]  # ComfyUI: the image each node last worked on


def remember_node_image(node, image):
    """ComfyUI: keep the image a node received, for the editor opened on that node."""
    with _lock:
        NODE_IMAGES[str(node)] = image
        while len(NODE_IMAGES) > 32:
            NODE_IMAGES.pop(next(iter(NODE_IMAGES)))


# ---------------------------------------------------------------- values from the page

def _number(value, default, limits=None, whole=False):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if number != number:  # NaN
        return default
    if limits:
        number = min(max(number, limits[0]), limits[1])
    return int(round(number)) if whole else number


def _points(value, at_least=1):
    """A list of [x, y] pairs of finite numbers, or None."""
    if not isinstance(value, list) or len(value) < at_least:
        return None
    out = []
    for point in value[:MAX_POINTS]:
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            return None
        x, y = _number(point[0], None), _number(point[1], None)
        if x is None or y is None:
            return None
        out.append([x, y])
    return out


def clean_job(given):
    # type: (Any) -> Dict[str, Any]
    """The job as the page sent it, with anything malformed left out and numbers kept in
    their limits."""
    given = given if isinstance(given, dict) else {}
    job = {"mask": [], "paint": "mend" if given.get("paint") == "mend" else "erase", "bones": [], "creases": [],
           "donors": [], "eyes": [], "gaze": [0.0, 0.0], "mouths": [], "look": {}, "levels": {}}
    for stroke in given.get("mask") or []:
        if isinstance(stroke, dict):
            pts = _points(stroke.get("points"))
            if pts:
                job["mask"].append({"points": pts, "width": _number(stroke.get("width"), 20.0, LIMITS["width"]),
                                    "erase": bool(stroke.get("erase")), **({"found": True} if stroke.get("found") is True else {})})
    for bone in given.get("bones") or []:
        if isinstance(bone, dict):
            pts = _points(bone.get("points"), 2)
            if pts:
                preset = bone.get("preset") if bone.get("preset") in ("finger", "toe", "limb") else "finger"
                job["bones"].append({"points": pts, "width": _number(bone.get("width"), 20.0, LIMITS["width"]),
                                     "preset": preset})
    for crease in given.get("creases") or []:
        if isinstance(crease, dict):
            pts = _points(crease.get("points"), 2)
            if pts:
                job["creases"].append({"points": pts,
                                       "width": _number(crease.get("width"), 20.0, LIMITS["width"])})
    for donor in given.get("donors") or []:
        if isinstance(donor, dict):
            source, start, end = _points(donor.get("source"), 3), _points(donor.get("from"), 2), _points(donor.get("to"), 2)
            if source and start and end:
                job["donors"].append({"source": source, "from": start[:2], "to": end[:2],
                                      "mirror": bool(donor.get("mirror"))})
    for item in given.get("eyes") or []:
        if not isinstance(item, dict):
            continue
        corners = _points([item.get("inner"), item.get("outer"), item.get("iris")], 3)
        if not corners or corners[0] == corners[1]:
            continue
        job["eyes"].append({"inner": corners[0], "outer": corners[1], "iris": corners[2],
                            "radius": _number(item.get("radius"), 10.0, LIMITS["radius"]),
                            "cover": _number(item.get("cover"), 0.45, LIMITS["cover"]),
                            "lower": _number(item.get("lower"), 0.25, LIMITS["lower"]),
                            "redraw": bool(item.get("redraw", True))})
    for item in given.get("mouths") or []:
        if not isinstance(item, dict):
            continue
        pts = _points([item.get("left"), item.get("right"), item.get("upper"), item.get("lower")], 4)
        if not pts or pts[0] == pts[1]:
            continue
        job["mouths"].append({"left": pts[0], "right": pts[1], "upper": pts[2], "lower": pts[3],
                              "top": _number(item.get("top"), 0.45, LIMITS["top"]),
                              "bottom": _number(item.get("bottom"), 0.0, LIMITS["bottom"]),
                              "gaps": _number(item.get("gaps"), 0, LIMITS["gaps"], whole=True)})
    job["models"] = []
    for item in given.get("models") or []:
        if not isinstance(item, dict):
            continue
        line = _points(item.get("line"), 2)
        if not line or line[0] == line[1]:
            continue
        curl = item.get("curl")
        curl = [_number(c, 0.0, (0.0, 1.0)) for c in curl[:5]] if isinstance(curl, list) else None
        job["models"].append({"kind": "foot" if item.get("kind") == "foot" else "hand", "line": line[:2],
                              "thumb": "right" if item.get("thumb") == "right" else "left",
                              "pose": str(item.get("pose") or "")[:20], "curl": curl,
                              "spread": _number(item.get("spread"), 1.0, (0.0, 2.5)),
                              "yaw": _number(item.get("yaw"), 0.0, (-80.0, 80.0)),
                              "pitch": _number(item.get("pitch"), 0.0, (-80.0, 80.0))})
    guide = given.get("guide")
    if isinstance(guide, dict) and guide.get("kind") in ("depth", "skeleton", "outline"):
        job["guide"] = {"kind": guide["kind"],
                        "weight": _number(guide.get("weight"), 0.6, LIMITS["guide_weight"]),
                        "end": _number(guide.get("end"), 0.6, LIMITS["guide_end"]),
                        "model": str(guide.get("model") or "")[:300]}
    gaze = given.get("gaze")
    if isinstance(gaze, list) and len(gaze) == 2:
        job["gaze"] = [_number(gaze[0], 0.0, LIMITS["gaze"]), _number(gaze[1], 0.0, LIMITS["gaze"])]
    look = given.get("look") if isinstance(given.get("look"), dict) else {}
    for key in ("outline", "shading", "surface", "depth", "lash"):
        job["look"][key] = _number(look.get(key), J.LOOK[key], LIMITS[key])
    color = look.get("color")
    if isinstance(color, list) and len(color) == 3:
        job["look"]["color"] = [int(_number(v, 0, (0, 255), True)) for v in color]
    levels = given.get("levels") if isinstance(given.get("levels"), dict) else {}
    for key in J.LEVELS:
        job["levels"][key] = _number(levels.get(key), J.LEVELS[key], LIMITS[key])
    return job


def clean_model(given):
    # type: (Any) -> Dict[str, Any]
    given = given if isinstance(given, dict) else {}
    model = {}
    for key, default in MODEL_DEFAULTS.items():
        if key == "sampler":
            model[key] = str(given.get(key) or default)
        elif key == "soft":
            model[key] = given.get(key) is True
        else:
            model[key] = _number(given.get(key), default, LIMITS[key], whole=key != "cfg")
    for key in ("prompt", "background", "negative"):
        model[key] = str(given.get(key) or "")[:4000]
    return model


def load_settings():
    # type: () -> Dict[str, Any]
    try:
        with io.open(SETTINGS_FILE, encoding="utf-8") as handle:
            data = json.load(handle)
    except (IOError, OSError, ValueError):
        data = {}
    data = data if isinstance(data, dict) else {}
    levels = data.get("levels")
    if isinstance(levels, dict) and "mended" not in levels:
        # Saved before 0.3.0: chosen for another way of erasing ("Large area: erase fully" kept 1.0).
        levels = dict((key, value) for key, value in levels.items() if key != "erased")
    job = clean_job({"look": data.get("look"), "levels": levels})
    job["look"].pop("color", None)  # a color belongs to one picture, not to the user's habits
    model = clean_model(data.get("model"))
    for key in ("prompt", "negative"):
        model.pop(key, None)  # these belong to the picture, not to the user's habits
    return {"look": job["look"], "levels": job["levels"], "model": model}


def save_settings(given):
    # type: (Any) -> Dict[str, Any]
    given = given if isinstance(given, dict) else {}
    job = clean_job({"look": given.get("look"), "levels": given.get("levels")})
    job["look"].pop("color", None)
    model = clean_model(given.get("model"))
    for key in ("prompt", "negative"):
        model.pop(key, None)
    settings = {"look": job["look"], "levels": job["levels"], "model": model}
    tmp = SETTINGS_FILE + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as handle:
        json.dump(settings, handle, indent=1)
    os.replace(tmp, SETTINGS_FILE)
    return settings


# ---------------------------------------------------------------- images being worked on

def prompts_of(parameters):
    # type: (Optional[str]) -> Tuple[str, str]
    """Prompt and negative prompt from the generation parameters an A1111-family host
    writes into its PNGs: the prompt, "Negative prompt: ...", then a line of settings."""
    if not parameters:
        return "", ""
    lines = parameters.strip().split("\n")
    if len(lines) > 1 and re.match(r"^\s*\w[\w ]*: ", lines[-1]) and "Steps:" in lines[-1]:
        lines = lines[:-1]
    text = "\n".join(lines)
    prompt, marker, negative = text.partition("Negative prompt:")
    return prompt.strip(), negative.strip() if marker else ""


class Run(object):
    """A run of variants going on in a thread."""

    def __init__(self, count):
        self.id = uuid.uuid4().hex
        self.count = count
        self.variants = []  # type: List[J.Variant]
        self.done = False
        self.stopped = False
        self.error = None  # type: Optional[str]
        self.expected = None  # type: Optional[int]


class Session(object):
    """One image in the editor, the last draft built on it, and the last run's variants."""

    def __init__(self, image, name=""):
        info = image.info if isinstance(getattr(image, "info", None), dict) else {}
        parameters = info.get("parameters")
        self.id = uuid.uuid4().hex
        self.name = name or ""
        self.parameters = parameters if isinstance(parameters, str) else None
        self.history = []  # type: List[Image.Image]
        self.lock = threading.Lock()  # one build or run of this session at a time
        self.version = 0
        self.set_image(image.convert("RGB"))

    def set_image(self, image):
        self.image = image
        self.rgb = np.asarray(image)
        self.built = None  # type: Optional[J.Built]
        self.built_key = None  # type: Optional[str]
        self.run = None  # type: Optional[Run]
        self.result = None  # type: Optional[Image.Image]
        self.png = {}  # type: Dict[str, bytes]

    def build(self, job):
        # type: (Dict[str, Any]) -> J.Built
        """The draft of a job, built once per job."""
        key = json.dumps(job, sort_keys=True)
        if key != self.built_key:
            self.built = J.build(self.rgb, job)
            self.built_key = key
            self.png.pop("draft", None)
            self.png.pop("levels", None)
            self.png.pop("guide", None)
        return self.built


def new_session(image, name=""):
    session = Session(image, name)
    with _lock:
        _sessions[session.id] = session
        while len(_sessions) > MAX_SESSIONS:
            _sessions.popitem(last=False)
    return session


def get_session(session_id):
    with _lock:
        session = _sessions.get(session_id or "")
        if session is not None:
            _sessions.move_to_end(session.id)
        return session


def result_image(session_id):
    # type: (str) -> Optional[Image.Image]
    """What "To gallery" sends: the picked variant, or the image when none is picked. The
    generation parameters of the source go along."""
    session = get_session(session_id)
    if session is None:
        return None
    image = (session.result or session.image).copy()
    if session.parameters:
        image.info["parameters"] = session.parameters
    return image


def session_payload(session):
    prompt, negative = prompts_of(session.parameters)
    return {
        "session": session.id, "width": session.image.width, "height": session.image.height,
        "name": session.name, "prompt": prompt, "negative": negative, "history": len(session.history),
        "version": session.version,
    }


def _png(image):
    buffer = io.BytesIO()
    image.save(buffer, "PNG", compress_level=1)
    return buffer.getvalue()


def _variant(session, seed):
    """The variant of the last run made with this seed; variants are named by seed because
    their order changes as better ones come in."""
    run = session.run
    try:
        seed = int(seed)
    except (TypeError, ValueError):
        return None
    if run is None:
        return None
    with _lock:
        for variant in run.variants:
            if variant.seed == seed:
                return variant
    return None


def session_png(session, which):
    # type: (Session, str) -> Optional[bytes]
    """image | draft | levels | result | variant-<seed>"""
    with _lock:
        cached = session.png.get(which)
    if cached is not None:
        return cached
    held = (session.image, session.result, session.built)
    if which == "image":
        image = session.image
    elif which == "result":
        image = session.result or session.image
    elif which == "draft":
        if session.built is None:
            return None
        image = Image.fromarray(session.built.draft)
    elif which == "levels":
        if session.built is None:
            return None
        image = Image.fromarray((np.clip(session.built.levels, 0, 1) * 255).astype(np.uint8), "L")
    elif which == "guide":
        if session.built is None or session.built.guide is None:
            return None
        image = Image.fromarray(session.built.guide.image)
    elif which.startswith("variant-"):
        variant = _variant(session, which[len("variant-"):])
        if variant is None:
            return None
        return _png(Image.fromarray(variant.image))  # a run can be started again: not cached
    else:
        return None
    data = _png(image)
    with _lock:
        # Made anew meanwhile: these bytes are not of the picture there now.
        if all(was is now for was, now in zip(held, (session.image, session.result, session.built))):
            session.png[which] = data
    return data


# ---------------------------------------------------------------- what the routes do

class Host(object):
    """What the editor needs from the host it runs in. The defaults are those of a host that
    can do none of it."""

    name = "none"

    def save(self, image, parameters, tab):
        folder = os.path.join(BASE_DIR, "saved")
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, "anatomyfix-%s.png" % time.strftime("%Y%m%d-%H%M%S"))
        info = None
        if parameters:
            info = PngImagePlugin.PngInfo()
            info.add_text("parameters", parameters)
        image.save(path, "PNG", pnginfo=info)
        return path

    def inpaint(self, image, area, prompt, negative, strength, seed, model, guide=None):
        """One masked inpaint: RGB uint8 in and out, `area` a bool mask. `guide`: a
        passes.Guide to follow with a ControlNet, or None. `model["levels"]`, when not None,
        is the strength map: repaint each pixel as strongly as it says (passes.soft_mask)."""
        raise RuntimeError("The model pass is not available here.")

    def filler(self):
        """The host's model for removing things, as fill(rgb, hole) -> rgb: a run fills what it
        erases with it. None: patch.py, pieces of the picture around it."""
        return None

    def samplers(self):
        return []

    def controlnets(self):
        """The ControlNet models the host can use; none: the Guide is not offered."""
        return []

    def can_inpaint(self):
        return False

    def can_soften(self):
        """True when the host can repaint each pixel by the strength map (soft edges)."""
        return False

    def busy(self):
        """True while the host is generating something of the user's: a run waits for it
        between passes rather than taking the GPU from under it."""
        return False


def answer_options(host):
    return 200, {"samplers": host.samplers(), "canInpaint": host.can_inpaint(), "host": host.name,
                 "canSoften": host.can_soften(),
                 "controlnets": host.controlnets(),
                 "settings": load_settings(), "defaults": {"model": MODEL_DEFAULTS, "look": J.LOOK,
                                                           "levels": J.LEVELS},
                 "limits": LIMITS}


def answer_upload(data, name):
    if not data:
        return 400, {"error": "No image was sent."}
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:
        return 400, {"error": "That file is not an image this editor can open."}
    if image.width * image.height > 40000000:
        return 400, {"error": "The image is too large."}
    return 200, session_payload(new_session(image, name))


def answer_node(body):
    """ComfyUI: open the image the node last received."""
    node = str((body or {}).get("node", ""))
    with _lock:
        image = NODE_IMAGES.get(node)
    if image is None:
        return 404, {"error": "Run the workflow once: the editor works on the image this node last received."}
    return 200, session_payload(new_session(image, "node-%s" % node))


def _session_of(body):
    session = get_session((body or {}).get("session"))
    if session is None:
        return None, (404, {"error": "This image is no longer open on the server. Open it again."})
    return session, None


def _plan_payload(built):
    return [{"role": one.role, "strength": round(one.strength, 3), "pixels": int(one.area.sum())}
            for one in built.plan()]


def answer_draft(body):
    """The draft of a job, for the live preview."""
    session, failure = _session_of(body)
    if failure:
        return failure
    job = clean_job(body.get("job"))
    with session.lock:
        built = session.build(job)
        session.version += 1
        version = session.version
    counting = built.counting(session.rgb)
    from .guide import available
    return 200, {"version": version, "plan": _plan_payload(built),
                 "guides": available(built.bones, built.eyes, job["mouths"], built.models),
                 "guide": built.guide.kind if built.guide is not None else None,
                 "expected": counting["expected"] if counting and counting["kind"] == "tips" else None,
                 "judge": counting["kind"] if counting else None}


def answer_fan(body):
    """Five bones of a hand or a foot from one line, for the page to place and then edit."""
    body = body or {}
    line = _points(body.get("line"), 2)
    if not line:
        return 400, {"error": "Draw the line first."}
    kind = "foot" if body.get("kind") == "foot" else "hand"
    thumb = "right" if body.get("thumb") == "right" else "left"
    spread = _number(body.get("spread"), 1.0, (0.0, 2.5))
    width = _number(body.get("width"), 0.0, (0.0, LIMITS["width"][1]))
    try:
        made = fan(line[:2], kind, thumb, spread, width or None)
    except ValueError as error:
        return 400, {"error": str(error)}
    preset = "toe" if kind == "foot" else "finger"
    return 200, {"bones": [{"points": [[round(float(x), 1), round(float(y), 1)] for x, y in b.points],
                            "width": round(b.width, 1), "preset": preset} for b in made]}


def _variant_rows(run):
    with _lock:
        return [{"seed": v.seed, "tips": v.tips, "score": round(v.score, 4),
                 "asymmetry": None if v.asymmetry is None else round(v.asymmetry, 4)} for v in run.variants]


def run_state(session):
    run = session.run
    if run is None:
        return {"run": None}
    return {"run": run.id, "done": run.done, "stopped": run.stopped, "error": run.error, "count": run.count,
            "made": len(run.variants), "expected": run.expected, "variants": _variant_rows(run)}


def answer_run(body, host):
    """Start a run of variants in a thread; the page asks /run/state how far it got."""
    session, failure = _session_of(body)
    if failure:
        return failure
    if not host.can_inpaint():
        return 400, {"error": "The model pass is not available here."}
    if session.run is not None and not session.run.done:
        return 409, {"error": "This image is already being processed."}
    job = clean_job(body.get("job"))
    model = clean_model(body.get("model"))
    with session.lock:
        built = session.build(job)
    if not built.plan():
        return 400, {"error": "Nothing to do yet: paint a mask or place a tool first."}
    # A hand under the paint: of this run, not one of the settings that are kept.
    hand = isinstance(body.get("model"), dict) and body["model"].get("hand") is True
    # And the spot of a hand made to fit what is around it, where the host can.
    fit = isinstance(body.get("model"), dict) and body["model"].get("fit") is True
    seed = model["seed"] if model["seed"] >= 0 else int(np.random.randint(0, 2 ** 31 - 1 - model["count"]))
    run = Run(model["count"])
    counting = built.counting(session.rgb)
    run.expected = counting["expected"] if counting and counting["kind"] == "tips" else None
    session.run = run
    session.result = None
    session.png.pop("result", None)

    def inpaint(image, area, prompt, negative, strength, this_seed, guide=None):
        while host.busy() and not run.stopped:
            time.sleep(0.5)
        # A small area gets a wider padding, so the model sees what is around it. With soft
        # edges on, the host also gets the strength map, to repaint each pixel by it.
        pad = passes.hand_room(area.shape, model["padding"]) if hand else model["padding"]
        settings = dict(model, padding=passes.context_padding(area, pad),
                        levels=built.levels if model["soft"] else None, **({"fit": True} if fit else {}))
        if guide is not None:
            return host.inpaint(image, area, prompt, negative, strength, this_seed, settings, guide=guide)
        return host.inpaint(image, area, prompt, negative, strength, this_seed, settings)

    def work():
        try:
            drawn, way = built, host.filler() or patch_fill
            if built.erased is not None and built.erased.any():
                with filling(way):
                    drawn = J.build(session.rgb, job)
            for n in range(run.count):
                if run.stopped:
                    break
                made = J.run(session.rgb, drawn, inpaint, count=1, seed=(seed + n) % 2 ** 64, prompt=model["prompt"],
                             background=model["background"], negative=model["negative"])
                with _lock:
                    run.variants = sorted(run.variants + made, key=lambda v: (v.score, v.seed))
        except Exception as error:
            run.error = str(error) or error.__class__.__name__
            sys.stderr.write("anatomy_fix: the run failed:\n%s" % traceback.format_exc())
        finally:
            run.done = True

    threading.Thread(target=work, name="anatomy_fix_run", daemon=True).start()
    return 200, run_state(session)


def answer_run_state(body):
    session, failure = _session_of(body)
    if failure:
        return failure
    return 200, run_state(session)


def answer_run_stop(body):
    session, failure = _session_of(body)
    if failure:
        return failure
    if session.run is not None:
        session.run.stopped = True
    return 200, run_state(session)


def answer_pick(body):
    """A variant chosen as the result."""
    session, failure = _session_of(body)
    if failure:
        return failure
    variant = _variant(session, body.get("seed"))
    if variant is None:
        return 400, {"error": "There is no such variant."}
    with session.lock:
        session.result = Image.fromarray(variant.image)
        session.png.pop("result", None)
        session.version += 1
    return 200, {"version": session.version}


def answer_apply(body):
    """"Go on from this": the result becomes the image to fix further; the old one is kept
    for Undo."""
    session, failure = _session_of(body)
    if failure:
        return failure
    with session.lock:
        if session.result is None:
            return 400, {"error": "Pick a variant first."}
        history = (session.history + [session.image])[-UNDO_STEPS:]
        session.set_image(session.result)
        session.history = history
        session.version += 1
    return 200, session_payload(session)


def answer_undo(body):
    session, failure = _session_of(body)
    if failure:
        return failure
    with session.lock:
        if not session.history:
            return 400, {"error": "Nothing to undo."}
        history = session.history[:-1]
        session.set_image(session.history[-1])
        session.history = history
        session.version += 1
    return 200, session_payload(session)


def answer_save(body, host):
    session, failure = _session_of(body)
    if failure:
        return failure
    tab = "img2img" if (body or {}).get("tab") == "img2img" else "txt2img"
    try:
        path = host.save(session.result or session.image, session.parameters, tab)
    except Exception as error:
        return 500, {"error": "Could not save: %s" % error}
    return 200, {"path": os.path.normpath(str(path))}


def answer_settings(body):
    try:
        return 200, {"settings": save_settings(body)}
    except (IOError, OSError) as error:
        return 500, {"error": "Could not keep the settings: %s" % error}


def files_base():
    # type: () -> str
    """Where the A1111 family serves the page's files: by the path from its own folder, and by the
    whole path when the extensions lie elsewhere (--data-dir). There the editor opened empty."""
    if os.path.isfile(os.path.join("extensions", EXTENSION, "ui", "dist", "index.html")):
        return "/file=extensions/%s/ui/dist" % EXTENSION
    return "/file=%s/ui/dist" % quote(BASE_DIR.replace(os.sep, "/"), safe="/:")


def ui_html(base=None):
    """The built page, with its relative asset addresses turned into addresses of the host.
    A fresh ?v= on each call keeps the browser from showing an old build."""
    with io.open(os.path.join(BASE_DIR, "ui", "dist", "index.html"), encoding="utf-8") as handle:
        html = handle.read()
    base = base or files_base()
    stamp = str(int(time.time()))

    def swap(match):
        return "%s=%s%s/%s?v=%s%s" % (match.group("attr"), match.group("q"), base, match.group("path")[2:],
                                       stamp, match.group("q"))

    return re.sub(r'(?P<attr>\b(?:src|href))=(?P<q>["\'])(?P<path>\./[^"\']+)(?P=q)', swap, html)


# ---------------------------------------------------------------- the host's route table

POSTS = {
    "/draft": answer_draft, "/run/state": answer_run_state, "/run/stop": answer_run_stop, "/pick": answer_pick,
    "/apply": answer_apply, "/undo": answer_undo, "/settings": answer_settings, "/fan": answer_fan,
    "/session/node": answer_node,
}


def register(app, host):
    """Add the routes to the FastAPI app of an A1111-family host."""
    from fastapi import Request
    from fastapi.responses import HTMLResponse, JSONResponse, Response
    from starlette.concurrency import run_in_threadpool

    routes = access.guarded(app)

    def here(request):
        return access.from_here(request.client.host if request.client else "", request.headers)

    def reply(answer, request=None):
        told = answer[1] if request is None or here(request) else access.bare(answer[1])
        return JSONResponse(told, status_code=answer[0], headers={"Cache-Control": "no-store"})

    async def body_of(request):
        try:
            body = await request.json()
        except Exception:
            body = None
        return body if isinstance(body, dict) else {}

    @routes.get(PREFIX + "/ui")
    async def page():
        try:
            return HTMLResponse(ui_html(), headers={"Cache-Control": "no-store"})
        except (IOError, OSError):
            return HTMLResponse(MISSING_PAGE, status_code=500)

    @routes.get(PREFIX + "/options")
    async def options():
        return reply(await run_in_threadpool(answer_options, host))

    @routes.post(PREFIX + "/session")
    async def upload(request: Request, name: str = ""):
        data = await request.body()
        return reply(await run_in_threadpool(answer_upload, data, name))

    @routes.get(PREFIX + "/image/{session_id}/{which}")
    async def image_bytes(session_id: str, which: str):
        session = get_session(session_id)
        data = await run_in_threadpool(session_png, session, which) if session is not None else None
        if data is None:
            return reply((404, {"error": "unknown image"}))
        return Response(data, media_type="image/png", headers={"Cache-Control": "no-store"})

    @routes.post(PREFIX + "/run")
    async def start(request: Request):
        body = await body_of(request)
        return reply(await run_in_threadpool(answer_run, body, host), request)

    @routes.post(PREFIX + "/save")
    async def save(request: Request):
        body = await body_of(request)
        return reply(await run_in_threadpool(answer_save, body, host), request)

    def add_post(path, function):
        async def route(request: Request):
            body = await body_of(request)
            return reply(await run_in_threadpool(function, body), request)
        routes.add_api_route(PREFIX + path, route, methods=["POST"])

    for path, function in POSTS.items():
        add_post(path, function)
    app.include_router(routes)


def register_aiohttp(routes, host=None):
    """Add the same routes to ComfyUI's PromptServer.instance.routes.

    The page's files are served from ui/dist by a route of their own, so they are not in the
    folder ComfyUI loads node scripts from (it would run the page's script on its own page).
    """
    import asyncio
    import mimetypes

    from aiohttp import web as aio

    host = host or Host()
    static = PREFIX + "/static"
    dist = os.path.realpath(os.path.join(BASE_DIR, "ui", "dist"))

    def here(request):
        return access.from_here(request.remote, request.headers)

    def reply(answer, request=None):
        told = answer[1] if request is None or here(request) else access.bare(answer[1])
        return aio.json_response(told, status=answer[0], headers={"Cache-Control": "no-store"})

    async def threaded(function, *args):
        return await asyncio.get_running_loop().run_in_executor(None, function, *args)

    async def body_of(request):
        try:
            body = await request.json()
        except Exception:
            body = None
        return body if isinstance(body, dict) else {}

    @routes.get(PREFIX + "/ui")
    async def page(request):
        try:
            return aio.Response(text=ui_html(static), content_type="text/html", headers={"Cache-Control": "no-store"})
        except (IOError, OSError):
            return aio.Response(text=MISSING_PAGE, content_type="text/html", status=500)

    @routes.get(static + "/{path:.*}")
    async def files(request):
        path = os.path.realpath(os.path.join(dist, request.match_info["path"]))
        if not path.startswith(dist + os.sep) or not os.path.isfile(path):
            return reply((404, {"error": "no such file"}))
        kind = mimetypes.guess_type(path)[0] or "application/octet-stream"
        if path.endswith(".js"):
            kind = "text/javascript"  # Windows sometimes has this as text/plain, and a module then will not load
        with open(path, "rb") as handle:
            return aio.Response(body=handle.read(), content_type=kind, headers={"Cache-Control": "no-cache"})

    @routes.get(PREFIX + "/options")
    async def options(request):
        return reply(await threaded(answer_options, host))

    @routes.post(PREFIX + "/session")
    async def upload(request):
        data = await request.read()
        return reply(await threaded(answer_upload, data, request.query.get("name", "")))

    @routes.get(PREFIX + "/image/{session_id}/{which}")
    async def image_bytes(request):
        session = get_session(request.match_info["session_id"])
        data = await threaded(session_png, session, request.match_info["which"]) if session is not None else None
        if data is None:
            return reply((404, {"error": "unknown image"}))
        return aio.Response(body=data, content_type="image/png", headers={"Cache-Control": "no-store"})

    @routes.post(PREFIX + "/run")
    async def start(request):
        return reply(await threaded(answer_run, await body_of(request), host), request)

    @routes.post(PREFIX + "/save")
    async def save(request):
        return reply(await threaded(answer_save, await body_of(request), host), request)

    def add_post(path, function):
        async def route(request):
            return reply(await threaded(function, await body_of(request)), request)
        routes.post(PREFIX + path)(route)

    for path, function in POSTS.items():
        add_post(path, function)
