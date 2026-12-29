"""HTTP side of the editor in A1111 / Forge / reForge: settings, sessions and the routes
the React page (ui/) talks to. The core does not import this module; only the host script does.
"""
import base64
import datetime
import io
import json
import math
import os
import re
import sys
import threading
import time
import uuid
from collections import OrderedDict
from typing import Dict, List, Optional, Tuple

from PIL import Image, PngImagePlugin

from .core import PLACEMENTS, arrange, draw, has_alpha, upright
from .fonts import font_names, list_fonts
from .render import BUBBLE_SHAPES, BUBBLE_THEMES, EXTRAS, MOODS, PALETTES, TAILS, Style, parse_color, symbol_tile
from .render import SYMBOLS as MARK_SHAPES
from . import page as pages

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SETTINGS_FILE = os.path.join(BASE_DIR, "user_settings.json")
EXTENSION = os.path.basename(BASE_DIR)
SAME_FONT = "same as bubbles"
SFX_FONT = "Bangers"
# Marks that are drawn as shapes; the page offers buttons for them, since a keyboard cannot type them.
SYMBOLS = [
    u"♥", u"♡", u"💕", u"💔", u"💋",
    u"★", u"☆", u"✦", u"✨", u"💥",
    u"💢", u"⚡", u"🔥",
    u"💧", u"💦", u"♨", u"💨",
    u"〃", u"〰", u"🌀", u"💤", u"☁",
    u"♪", u"♫", u"✿", u"🌙", u"☀",
    u"♂", u"♀", u"✖", u"○",
    u"→", u"←", u"↑", u"↓", u"♦", u"♠", u"♣",
    u"😍", u"🙄", u"👅", u"🤤", u"📳", u"🌬", u"✹", u"💓",
]
# The same marks by what they are for, as the page's picker shows them.
MARK_GROUPS = [
    ("Love", [u"♥", u"♡", u"💕", u"💔", u"💋", u"💓"]),
    ("Shine", [u"★", u"☆", u"✦", u"✨", u"💥", u"☀", u"🌙"]),
    ("Feelings and weather", [u"💢", u"⚡", u"🔥", u"💧", u"💦", u"♨", u"💨", u"☁", u"〃", u"〰", u"🌀", u"💤", u"♪", u"♫",
                              u"✿"]),
    ("Signs", [u"♂", u"♀", u"✖", u"○", u"→", u"←", u"↑", u"↓", u"♦", u"♠", u"♣"]),
    ("Faces and motion", [u"😍", u"🙄", u"👅", u"🤤", u"📳", u"🌬", u"✹"]),
]
MARK_MASK_PX = 48  # the side of a mark's mask
_marks_cache = None  # type: Optional[List[Dict[str, str]]]


def _check_groups(shapeless):
    # type: (List[str]) -> None
    """Say so when the groups and the list of marks have drifted apart. Never an error: the
    page still works with the marks that are in both."""
    grouped = set(char for _, chars in MARK_GROUPS for char in chars)
    offered = set(SYMBOLS)
    if grouped == offered and not shapeless:
        return

    def named(chars):
        # Code points, since a console may not be able to print the characters themselves.
        return ", ".join("U+%04X" % ord(char) for char in sorted(chars)) or "none"

    sys.stderr.write("comic_lettering: MARK_GROUPS and SYMBOLS differ. Only in the groups: %s. Only in SYMBOLS: %s. "
                     "Without a shape: %s.\n" % (named(grouped - offered), named(offered - grouped), named(shapeless)))


def _marks():
    # type: () -> List[Dict[str, str]]
    """Every mark the page offers, in the order of MARK_GROUPS: its character, the name of its
    shape, its group, and a mask of the shape exactly as the renderer draws it.

    The mask is a PNG as a data: address, white where the shape is and clear elsewhere, so the
    page can paint it in any color (CSS mask-image goes by the alpha). Made once and kept."""
    global _marks_cache
    if _marks_cache is not None:
        return _marks_cache
    marks = []  # type: List[Dict[str, str]]
    shapeless = []  # type: List[str]
    for group, chars in MARK_GROUPS:
        for char in chars:
            try:
                name = MARK_SHAPES[char]
                tile = symbol_tile(name, MARK_MASK_PX)
            except KeyError:
                shapeless.append(char)
                continue
            picture = Image.new("RGBA", tile.size, (255, 255, 255, 0))
            picture.putalpha(tile)
            buffer = io.BytesIO()
            picture.save(buffer, "PNG", optimize=True)
            marks.append({"symbol": char, "name": name, "group": group,
                          "mask": "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")})
    _check_groups(shapeless)
    _marks_cache = marks
    return marks

# The look, remembered between sessions.
DEFAULTS = {
    "placement": "auto", "font": "", "spill": True, "uppercase": True, "erase": True,
    "bubble_size": 9.0, "bubble_min_size": 1.5, "free_size": 5.5, "text_color": "auto",
    "text_color2": "auto", "sfx_color2": "auto",  # bottom of a gradient from text_color / sfx_color; "auto": none
    "gradient_angle": 0.0,                        # of every gradient, degrees: 0 top to bottom, 90 left to right
    "caption_bubble_color": "auto", "caption_bubble_color2": "auto",  # the fill of the caption's bubble, and its gradient
    "caption_tail_angle": 45.0,                   # the tail "custom": 0 points right, 90 down
    "drip": 0.0, "caption_bubble_glow": 0.0,      # drips from the letters; a glow round the caption's bubble
    "bubble_glow": 0.0, "bubble_glow_color": "auto",  # a glow round the bubbles drawn by hand, and its color
    "sfx_glow": 0.0, "sfx_glow_color": "auto",    # a glow round the letters of a sound effect, and its color
    "extras_color": "auto",                       # the color of the marks around a caption or an effect
    "stroke_color": "auto", "stroke_width": 0.12, "shadow": 0.5, "jitter": 0.3, "arc": 0.0,
    "bubble_stroke_color": "auto", "bubble_stroke_width": 0.0,  # 0: no outline, the look of before
    "rotation": 0.0, "soften": 0.4, "grain": 0.0, "opacity": 1.0, "margin": 0.08,
    "white_threshold": 120, "seed": 0,
    "sfx_font": "", "sfx_size": 7.0, "sfx_color": "auto", "sfx_tilt": 15.0, "sfx_opacity": 0.95,
    "sfx_seed": 0,
    "caption_font": SAME_FONT, "bubble_colors": "auto", "caption_colors": "auto",
    "sfx_colors": "auto", "bubble_mood": "calm", "caption_mood": "calm", "sfx_mood": "shout",
    "caption_extras": "none", "sfx_extras": "none", "caption_bubble": "none",
    "caption_bubble_theme": "light", "caption_tail": "none", "size_jitter": 0.0,
    "line_tilt": 0.0, "line_shift": 0.0, "rough": 0.0, "line_spacing": 1.08,
}
# The range of each number: the editor's sliders and the ComfyUI node's inputs have the same,
# and a value outside it (from a hand-edited file or a call to the route) is brought back into it.
LIMITS = {
    "bubble_size": (1.0, 30.0), "bubble_min_size": (0.5, 10.0), "margin": (0.0, 0.3), "free_size": (1.0, 30.0),
    "stroke_width": (0.0, 0.5), "shadow": (0.0, 1.0), "sfx_size": (1.0, 30.0), "sfx_tilt": (0.0, 45.0),
    "sfx_opacity": (0.1, 1.0), "jitter": (0.0, 1.0), "size_jitter": (0.0, 1.0), "rough": (0.0, 1.0),
    "line_tilt": (0.0, 15.0), "line_shift": (0.0, 1.0), "line_spacing": (0.7, 1.6), "arc": (-1.0, 1.0),
    "rotation": (-45.0, 45.0), "opacity": (0.1, 1.0), "soften": (0.0, 3.0), "grain": (0.0, 1.0),
    "bubble_stroke_width": (0.0, 0.3), "white_threshold": (40, 255),
    "gradient_angle": (-180.0, 180.0), "caption_tail_angle": (0.0, 360.0), "drip": (0.0, 1.0), "caption_bubble_glow": (0.0, 1.0),
    "sfx_glow": (0.0, 1.0), "bubble_glow": (0.0, 1.0),
}
# Lists a saved value must belong to; anything else falls back to the default.
CHOICES = {
    "placement": PLACEMENTS, "bubble_colors": list(PALETTES), "caption_colors": list(PALETTES),
    "sfx_colors": list(PALETTES), "bubble_mood": list(MOODS), "caption_mood": list(MOODS),
    "sfx_mood": list(MOODS), "caption_extras": list(EXTRAS), "sfx_extras": list(EXTRAS),
    "caption_bubble": BUBBLE_SHAPES, "caption_bubble_theme": BUBBLE_THEMES,
    "caption_tail": list(TAILS),
}
# What is lettered onto every new image while it is generated, when switched on.
AUTO_DEFAULTS = {"enabled": False, "text": "", "caption": "", "sfx": ""}
AUTO_KEY = "_auto"

_lock = threading.Lock()
_sessions = OrderedDict()  # type: OrderedDict
MAX_SESSIONS = 6  # images kept besides a page's own and the ones its panels show
MAX_TRAY = 32     # images put aside for a comic page
THUMB = 192       # pixels: the longer side of a thumbnail
IMAGE_TYPES = (".png", ".jpg", ".jpeg", ".webp")
# The images of the last generation before any lettering, per tab ("txt2img", "img2img").
LAST_CLEAN = {}  # type: Dict[str, List[Image.Image]]
# Counts the generations per tab, so the page can tell an image it already has from a new one.
GENERATION = {}  # type: Dict[str, int]


def begin_generation(tab):
    """Forget the images of the previous generation of a tab."""
    LAST_CLEAN[tab] = []
    GENERATION[tab] = GENERATION.get(tab, 0) + 1


# ---------------------------------------------------------------- settings

def clean_values(values):
    """Make every value usable: known fonts, known list entries, the right number types."""
    fonts = font_names()
    if values.get("font") not in fonts:
        values["font"] = fonts[0]
    if values.get("sfx_font") not in fonts:
        values["sfx_font"] = SFX_FONT if SFX_FONT in fonts else fonts[0]
    if values.get("caption_font") not in fonts:
        values["caption_font"] = SAME_FONT
    for key, allowed in CHOICES.items():
        if values.get(key) not in allowed:
            values[key] = DEFAULTS[key]
    for key in ("seed", "sfx_seed", "white_threshold"):
        values[key] = int(values.get(key) or 0)
    for key, (low, high) in LIMITS.items():
        value = values[key]
        if not math.isfinite(value):  # NaN or infinity: JSON can carry both
            value = DEFAULTS[key]
        values[key] = type(DEFAULTS[key])(max(low, min(high, value)))
    return values


def merge_values(given):
    """The defaults overlaid with what is given, as far as the types agree."""
    values = dict(DEFAULTS)
    for key in DEFAULTS:
        if key not in (given or {}):
            continue
        value = given[key]
        if isinstance(DEFAULTS[key], bool):
            if isinstance(value, bool):
                values[key] = value
        elif isinstance(DEFAULTS[key], float):
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                values[key] = float(value)
        elif isinstance(DEFAULTS[key], int):
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                values[key] = int(value)
        elif isinstance(value, type(DEFAULTS[key])) or isinstance(value, str):
            values[key] = value
    return clean_values(values)


def read_layout(text):
    # type: (str) -> Tuple[Dict, List]
    """What was placed and drawn by hand, from JSON text: (pins, regions). Anything that is
    not an object with a "pins" object and a "regions" list gives {} and [] for that part."""
    try:
        data = json.loads(text) if text else {}
    except (TypeError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    pins = data.get("pins") if isinstance(data.get("pins"), dict) else {}
    regions = data.get("regions") if isinstance(data.get("regions"), list) else []
    return pins, regions


def _read_file():
    try:
        with io.open(SETTINGS_FILE, encoding="utf-8") as handle:
            saved = json.load(handle)
        return saved if isinstance(saved, dict) else {}
    except (IOError, OSError, ValueError):
        return {}


def load_settings():
    return merge_values(_read_file())


def load_auto():
    auto = dict(AUTO_DEFAULTS)
    saved = _read_file().get(AUTO_KEY)
    if isinstance(saved, dict):
        auto["enabled"] = bool(saved.get("enabled"))
        for key in ("text", "caption", "sfx"):
            if isinstance(saved.get(key), str):
                auto[key] = saved[key]
    return auto


def save_settings(values, auto=None):
    """Write the look and, when given, what is lettered onto new images.

    The file is written beside itself and moved into place, so a crash half way leaves the
    old settings, not half of the new ones (which would read as none). Raises OSError when
    it cannot be written: the page tells the person, and the settings are not saved."""
    with _lock:
        data = dict(merge_values(values))
        data[AUTO_KEY] = auto if auto is not None else load_auto()
        pending = SETTINGS_FILE + ".tmp"
        with io.open(pending, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(data, indent=2, sort_keys=True))
        os.replace(pending, SETTINGS_FILE)


def make_style(s):
    style = Style()
    for key, value in s.items():
        if key in ("placement", "spill", "erase", "white_threshold"):
            continue  # arguments of arrange(), not style options
        if hasattr(style, key):
            setattr(style, key, value)
    if s["caption_font"] == SAME_FONT:
        style.caption_font = ""
    return style


def make_scene(image, text, caption, numbers, s, sfx="", pins=None, regions=None, panels=None):
    return arrange(image, text, caption=caption, spill=s["spill"], placement=s["placement"],
                   style=make_style(s), erase=s["erase"], white_threshold=s["white_threshold"],
                   numbers=numbers, sfx=sfx, pins=pins, regions=regions, panels=panels)


def describe(info):
    # type: (Dict) -> Tuple[str, bool]
    """What was done with an image: (message, is it a warning)."""
    message = "Bubbles found: %d, filled: %d%s%s." % (
        info.get("bubbles_found", 0), info.get("bubbles_filled", 0),
        ", plus a caption" if info.get("free_text") else "",
        ", sound effects: %d" % info["sfx"] if info.get("sfx") else "")
    for key, label in (("censored", "censored"), ("decorated", "tones, lines and frames")):
        if info.get(key):
            message = message[:-1] + ", %s: %d." % (label, info[key])
    notes = list(info.get("warnings") or [])  # what the core could not do as asked, in its words
    if info.get("characters") is False:
        notes.append("Character detection is off (no ultralytics or no person_yolov8*-seg.pt"
                     " found), so text may land on a character.")
    return " ".join([message] + notes), bool(notes)


def log_warnings(info):
    # type: (Dict) -> None
    """Put the core's warnings on the server's error stream, for the hosts that letter with
    no page to show them on: automatic mode, the ComfyUI node, the command line."""
    for note in info.get("warnings") or []:
        sys.stderr.write("comic_lettering: %s\n" % note)


# ---------------------------------------------------------------- sessions

def new_session(image, name="", tray=False):
    """Keep an image to letter; returns the id the page refers to it by.

    tray: an image put aside for a comic page; up to MAX_TRAY of them stay in memory."""
    info = image.info.get("parameters") if isinstance(image.info, dict) else None
    session = {"id": uuid.uuid4().hex, "image": image.convert("RGBA" if has_alpha(image) else "RGB"), "result": None,
               "name": name,
               "parameters": info if isinstance(info, str) else None, "version": 0, "png": {},
               "rendering": threading.Lock()}  # one render of this image at a time, see render_session
    if tray:
        session["tray"] = True
    with _lock:
        _sessions[session["id"]] = session
        _forget_old()
    return session


def _forget_old():
    """Drop the oldest images past MAX_SESSIONS. A page, and the images its panels show, stay:
    the page is drawn from them again on every change. Images put aside for a page (its tray)
    stay too, the newest MAX_TRAY of them. Called with _lock held."""
    held = set()
    for kept in _sessions.values():
        held |= kept.get("holds", set())
    tray = [key for key, kept in _sessions.items() if kept.get("tray") and key not in held]
    while len(tray) > MAX_TRAY:
        _sessions.pop(tray.pop(0), None)
    free = [key for key, kept in _sessions.items() if key not in held and not kept.get("tray")]
    while len(free) > MAX_SESSIONS:
        _sessions.pop(free.pop(0), None)


def get_session(session_id):
    with _lock:
        session = _sessions.get(session_id)
        if session is not None:
            _sessions.move_to_end(session_id)
        return session


def render_session(session, text, caption, sfx, numbers, settings, pins=None, regions=None, hidden=None):
    """Letter the session's image; returns what the page needs to show the result.

    pins, regions: what was placed and drawn by hand on the page, see arrange().
    hidden: the ids of items to leave out of the picture; they are listed all the same.
    """
    s = merge_values(settings)
    # Renders of one image take turns, in the order they came. Side by side, a slow older one
    # that finished last would put its picture over the newer one's, under the newer one's version.
    with session["rendering"]:
        # A comic page: everything stays inside its panel, in the panels' reading order.
        panels = [entry["rect"] for entry in session["page"]["panels"]] if session.get("page") else None
        scene = make_scene(session["image"], text or "", caption or "", bool(numbers), s, sfx or "", pins, regions, panels)
        scene["hidden"] = [name for name in hidden if isinstance(name, str)] if isinstance(hidden, list) else []
        result = draw(session["image"], scene)
        with _lock:
            session["result"] = None if scene.get("empty") else result
            session["version"] += 1
            session["png"].pop("result", None)
            version = session["version"]
    message, warning = describe(scene["info"])
    if scene["info"].get("regions"):
        # The count belongs to the first sentence; whatever describe() added comes after it.
        head, dot, notes = message.partition(".")
        message = "%s, areas filled: %d%s%s" % (head, scene["info"]["regions"], dot, notes)
    if scene.get("empty"):
        message, warning = "No text: this is the original image.", False
    return {"version": version, "status": message, "warning": warning, "empty": bool(scene.get("empty")),
            "info": scene["info"], "items": scene["items"], "bubbles": scene.get("bubbles", [])}


def session_png(session, which):
    """PNG bytes of the session's original or lettered image, encoded once."""
    image = session["image"] if which == "original" or session["result"] is None else session["result"]
    key = "original" if image is session["image"] else "result"
    with _lock:
        cached = session["png"].get(key)
    if cached is None:
        buffer = io.BytesIO()
        image.save(buffer, "PNG", compress_level=1)
        cached = buffer.getvalue()
        with _lock:
            # Another picture may have taken its place meanwhile: these bytes are not of that one.
            if session["image" if key == "original" else "result"] is image:
                session["png"][key] = cached
    return cached


def save_session(session, folder):
    """Write the lettered image (or the original, if nothing is lettered) into a folder."""
    image = session["result"] or session["image"]
    os.makedirs(folder, exist_ok=True)
    stem = re.sub(r"[^A-Za-z0-9_-]+", "_", os.path.splitext(session["name"] or "")[0]).strip("_")[:40]
    name = "lettered-%s%s.png" % (datetime.datetime.now().strftime("%Y%m%d-%H%M%S"), "-" + stem if stem else "")
    path = os.path.normpath(os.path.join(folder, name))
    extra = None
    if session["parameters"]:
        extra = PngImagePlugin.PngInfo()
        extra.add_text("parameters", session["parameters"])
    image.save(path, "PNG", pnginfo=extra)
    return path


# ---------------------------------------------------------------- pages

PAGE_PRESETS = {"1600x2100": [1600, 2100], "1600x2040": [1600, 2040], "1200x1700": [1200, 1700], "2100x1600": [2100, 1600]}


def _number(value, default, low, high):
    try:
        number = int(round(float(value)))
    except (TypeError, ValueError):
        return default
    return min(high, max(low, number))


def compose_page_session(body):
    """Build a page from its layout and the images its panels show, as a session that is lettered
    like any image. Returns the session and what the page needs to know of each panel."""
    spec = body.get("page") if isinstance(body.get("page"), dict) else {}
    size = spec.get("size") if isinstance(spec.get("size"), list) and len(spec["size"]) == 2 else [1600, 2100]
    size = [_number(size[0], 1600, 256, 8000), _number(size[1], 2100, 256, 8000)]
    margin = _number(spec.get("margin"), pages.MARGIN, 0, 1000)
    gutter = _number(spec.get("gutter"), pages.GUTTER, 0, 500)
    border = _number(spec.get("border"), pages.BORDER, 0, 60)
    background = str(spec.get("background") or pages.BACKGROUND)
    border_color = str(spec.get("border_color") or pages.BORDER_COLOR)
    layout = spec.get("layout") or {"panel": "1"}
    rects = pages.layout_rects(layout, size, margin, gutter)
    fills = spec.get("panels") if isinstance(spec.get("panels"), dict) else {}
    panels, holds, sources, missing = [], set(), {}, []
    # Numbered and listed as a reader reads them, the way the editor numbers them.
    order = pages.reading_order(rects, gutter)
    for ident in order:
        fill = fills.get(ident) if isinstance(fills.get(ident), dict) else {}
        source = get_session(str(fill.get("session") or "")) if fill.get("session") else None
        if fill.get("session") and source is None:
            missing.append(ident)
        if source is not None:
            holds.add(source["id"])
            sources[ident] = source
        view = {key: fill.get(key) for key in ("cx", "cy", "zoom") if isinstance(fill.get(key), (int, float))}
        panels.append({"id": ident, "number": order.index(ident) + 1, "rect": rects[ident],
                       "image": source["image"] if source else None, "view": view})
    # The art without frames is what the placement engine reads (as the command line does); the page gets its frames.
    art, laid = pages.compose_panels(size, panels, background, 0, border_color)
    image = art.copy()
    for entry in laid:
        pages._outline_panel(image, entry["rect"], border, parse_color(border_color, (0, 0, 0)))
    for entry in laid:
        source = sources.get(entry["id"])
        entry["source"] = source["id"] if source else None
        entry["name"] = (source["name"] or "image") if source else None
    page_info = {"size": size, "panels": laid, "art": art}
    session = get_session(str(body.get("session") or ""))
    if session is None or "page" not in session:
        session = new_session(image, "page")
    else:
        # The new page replaces the old one in its session, so what was lettered on it stays and is
        # drawn again; a render of the old page under way finishes first.
        with session["rendering"]:
            with _lock:
                session["image"] = image
                session["result"] = None
                session["png"] = {}
                session["version"] += 1
    keep = [str(key) for key in body.get("keep") or [] if isinstance(key, str)]
    gone = [key for key in keep if get_session(key) is None]
    with _lock:
        for key in keep:
            if key in _sessions:
                _sessions[key]["tray"] = True
        session["page"] = page_info
        session["holds"] = holds | {session["id"]}
        session["revision"] = session.get("revision", 0) + 1
        _forget_old()
    warnings = [note for entry in laid for note in entry["warnings"]]
    warnings += ["panel %d: its image is gone from memory, load it again" % (order.index(ident) + 1) for ident in missing]
    return session, {"session": session["id"], "width": size[0], "height": size[1], "revision": session["revision"],
                     "panels": [{key: entry[key] for key in ("id", "number", "rect", "crop", "upscale", "empty", "source")}
                                for entry in laid],
                     "missing": missing, "gone": gone, "warnings": warnings}


def thumbnail_jpeg(image):
    """A small JPEG of an image, for the tray and the list of recent outputs."""
    small = image.convert("RGB")
    small.thumbnail((THUMB, THUMB), Image.LANCZOS)
    buffer = io.BytesIO()
    small.save(buffer, "JPEG", quality=82)
    return buffer.getvalue()


def session_thumb(session):
    with _lock:
        cached = session["png"].get("thumb")
    if cached is None:
        image = session["image"]
        cached = thumbnail_jpeg(image)
        with _lock:
            if session["image"] is image:
                session["png"]["thumb"] = cached
    return cached


SCAN_DEPTH = 3  # folders below an image folder that are looked into: date and prompt subfolders


def _roots(folders):
    """The image folders, absolute and each once; a folder inside another one is looked through as part of that one."""
    found = []
    for folder in folders or []:
        if folder and os.path.isdir(folder):
            folder = os.path.normpath(os.path.abspath(folder))
            if folder not in found:
                found.append(folder)
    return [folder for folder in found
            if not any(other != folder and folder.startswith(other + os.sep) for other in found)]


def _output_path(folders, path):
    """The image file a path names, if it is inside one of the image folders; None otherwise.

    Links are not followed for the check (an outputs subfolder is often a link to another drive),
    but a path that climbs out with .. is refused."""
    if not path:
        return None
    path = os.path.normpath(os.path.abspath(str(path)))
    if not path.lower().endswith(IMAGE_TYPES) or not os.path.isfile(path):
        return None
    if not any(path.startswith(root + os.sep) for root in _roots(folders)):
        return None
    return path


def recent_outputs(folders, limit=60):
    """The newest images in the folders the host saves into (not the comic pages):
    [{path, name, folder, mtime}], newest first; path is absolute, folder is the one it is in."""
    import heapq

    found = []
    seen = set()
    for root in _roots(folders):
        stack = [(root, 0)]
        while stack:
            folder, depth = stack.pop()
            try:
                entries = list(os.scandir(folder))
            except OSError:
                continue
            for entry in entries:
                try:
                    if entry.is_dir():
                        if depth < SCAN_DEPTH and entry.name not in ("comic-pages", "_debug") and not entry.name.startswith("."):
                            stack.append((entry.path, depth + 1))
                    elif entry.name.lower().endswith(IMAGE_TYPES) and entry.path not in seen:
                        seen.add(entry.path)
                        found.append((entry.stat().st_mtime, entry.path))
                except OSError:
                    pass
    newest = heapq.nlargest(limit, found)
    return [{"path": os.path.normpath(path), "name": os.path.basename(path),
             "folder": os.path.basename(os.path.dirname(path)), "mtime": int(mtime)}
            for mtime, path in newest]


_thumbs = OrderedDict()  # type: OrderedDict  # (path, mtime) -> JPEG bytes of a recent output


def output_thumb(folders, path):
    path = _output_path(folders, path)
    if path is None:
        return None
    key = (path, os.path.getmtime(path))
    with _lock:
        cached = _thumbs.get(key)
    if cached is None:
        with Image.open(path) as image:
            cached = thumbnail_jpeg(image)
        with _lock:
            _thumbs[key] = cached
            while len(_thumbs) > 300:
                _thumbs.popitem(last=False)
    return cached


def answer_page_open(body, folders):
    """Open an image of the folders the host saves into, for a comic page."""
    path = _output_path(folders, body.get("path"))
    if path is None:
        return 404, {"error": "No such image in the outputs folder."}
    try:
        with Image.open(path) as opened:
            info = opened.info
            image = upright(opened)
            image.load()
            image.info.update(info)
    except Exception as error:
        return 400, {"error": "Could not read %s: %s" % (os.path.basename(path), error)}
    session = new_session(image, os.path.basename(path), tray=True)
    return 200, {"session": session["id"], "width": image.width, "height": image.height, "path": path}


def _region_box(region):
    """The box around a region's shapes as the page sends them (a template bubble's body without
    its tail), or None."""
    body = (region.get("template") or {}).get("box") if isinstance(region.get("template"), dict) else None
    if isinstance(body, list) and len(body) == 4 and all(isinstance(v, (int, float)) for v in body):
        return [float(v) for v in body]
    points = [point for shape in region.get("shapes") or [] if isinstance(shape, dict) and shape.get("type") != "erase"
              for point in shape.get("points") or [] if isinstance(point, (list, tuple)) and len(point) == 2]
    if not points:
        return None
    xs, ys = [float(p[0]) for p in points], [float(p[1]) for p in points]
    return [min(xs), min(ys), max(xs), max(ys)]


def _tail_of(region, rect):
    """Where a bubble's tail points for the placement engine: its tip inside the panel, or the
    side of the panel a tip outside it lies past; None without a tip."""
    tip = (region.get("template") or {}).get("tip")
    if not (isinstance(tip, (list, tuple)) and len(tip) == 2):
        # a speaker outside the panel, as a spec said it
        return region.get("offscreen") if region.get("offscreen") in pages.OFFSCREEN else None
    x, y = float(tip[0]), float(tip[1])
    if rect[0] <= x <= rect[2] and rect[1] <= y <= rect[3]:
        return [x, y]
    past = {"offscreen-left": rect[0] - x, "offscreen-right": x - rect[2], "offscreen-up": rect[1] - y,
            "offscreen-down": y - rect[3]}
    return max(past, key=past.get)


PLACED_KINDS = ("text", "voice", "card", "sfx", "narration")


def place_on_page(session, regions, wanted=None, settings=None):
    """Run the page composer's placement engine on panels of a page built in the editor.

    regions: the page's areas as the editor keeps them. Those marked "auto" with a text are
    placed (bubbles, voice boxes, forms, sound effects); every other area of the panel, and
    every area kept clear, is a place they keep off. wanted: panel ids, all panels when None.
    Returns {"placed": {region id: box}, "warnings": [...]}."""
    info = session.get("page") or {}
    image = info.get("art") or session["image"]
    placed, warnings = {}, []
    for entry in info.get("panels", []):
        if wanted is not None and entry["id"] not in wanted:
            continue
        rect = entry["rect"]
        inside = []
        for region in regions:
            box = _region_box(region) if isinstance(region, dict) else None
            if box is None:
                continue
            cx, cy = (box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0
            if _rect_has(rect, cx, cy):
                inside.append((region, box))
        elements, movers, keep = [], [], []
        for region, box in inside:
            text = str(region.get("text") or "").strip()
            kind = region.get("kind")
            if kind != "card":
                # An area breaks its lines with real line breaks, the engine with "|".
                text = "|".join(part.strip() for part in text.split("\n") if part.strip())
                size = region.get("text_size")
                if isinstance(size, (int, float)) and not isinstance(size, bool) and 0 < size <= 30:
                    text = "[%g]%s" % (size, text)  # a spec's size mark, kept beside the area's text
            if region.get("auto") and text and kind in PLACED_KINDS and not region.get("follow"):
                if kind == "text":
                    template = region.get("template") or {}
                    shape = template.get("shape") if template.get("shape") in BUBBLE_SHAPES else "oval"
                    options = {"shape": shape}
                    if region.get("fill") in ("dark", "black"):
                        options["theme"] = "dark"
                    elements.append({"kind": "bubble", "text": text, "tail": _tail_of(region, rect), "options": options})
                elif kind == "card":
                    header, fields = pages.card_parts(text)
                    elements.append({"kind": "card", "text": header, "fields": fields, "options": {}})
                else:
                    elements.append({"kind": "caption" if kind == "narration" else kind, "text": text, "options": {}})
                if region.get("anchor") in pages.ANCHORS:
                    elements[-1]["anchor"] = region["anchor"]  # a spec's hint where it goes
                movers.append(region)
            elif kind not in ("censor", "tone", "lines", "frame"):
                keep.append(box)
        if not elements:
            continue
        result = pages.place_panel(image, rect, elements, keep, settings)
        for region, done in zip(movers, result["elements"]):
            placed[str(region.get("id"))] = [float(v) for v in done["box"]]
        warnings += ["panel %s: %s" % (entry.get("number", entry["id"]), note) for note in result["warnings"]]
    return {"placed": placed, "warnings": list(dict.fromkeys(warnings))}


def _rect_has(rect, x, y):
    return rect[0] <= x < rect[2] and rect[1] <= y < rect[3]


def place_settings(body):
    """The look the placement engine sizes texts with, as the editor draws them: the page's
    font (a spec's) or the editor's, and capitals or not."""
    settings = {}
    font = body.get("font")
    if isinstance(font, str) and font in list_fonts():
        settings["font"] = font
    if isinstance(body.get("uppercase"), bool):
        settings["uppercase"] = body["uppercase"]
    return settings


def answer_page_place(body):
    session = get_session(str(body.get("session") or ""))
    if session is None:
        return 404, {"error": GONE}
    if "page" not in session:
        return 400, {"error": "This image is not a page."}
    regions = body.get("regions") if isinstance(body.get("regions"), list) else []
    wanted = body.get("panels")
    wanted = [str(key) for key in wanted] if isinstance(wanted, list) else None
    try:
        return 200, place_on_page(session, regions, wanted, place_settings(body))
    except Exception as error:
        return 500, {"error": "%s: %s" % (type(error).__name__, error)}


def answer_page_compose(body):
    try:
        return 200, compose_page_session(body)[1]
    except pages.SpecError as error:
        return 400, {"error": str(error)}
    except Exception as error:  # report it on the page instead of a bare 500
        return 500, {"error": "%s: %s" % (type(error).__name__, error)}


def _slug(text, default):
    # Letters and digits of any alphabet (the server's comics.rs and the page name it the same way).
    slug = re.sub(r"[^\w-]+", "_", str(text or "")).strip("_")[:60]
    return slug or default


def export_page(session, root, project, number, debug=False):
    """Write a page into <root>/comic-pages/<project>/page_NN.png, replacing a page of that
    number; with debug, also the grid, the crops and report.json into a _debug folder there."""
    folder = os.path.join(root, "comic-pages", _slug(project, "comic"))
    os.makedirs(folder, exist_ok=True)
    name = "page_%02d" % number
    path = os.path.normpath(os.path.join(folder, name + ".png"))
    replaced = os.path.isfile(path)
    (session["result"] or session["image"]).save(path, "PNG")
    files = [path]
    info = session.get("page") or {"size": [session["image"].width, session["image"].height], "panels": []}
    warnings = [note for entry in info["panels"] for note in entry["warnings"]]
    warnings += ["panel %d is empty" % entry["number"] for entry in info["panels"] if entry["empty"]]
    if debug:
        debug_dir = os.path.join(folder, "_debug")
        os.makedirs(debug_dir, exist_ok=True)
        held = []
        for entry in info["panels"]:
            source = get_session(entry["source"] or "") if entry["source"] else None
            held.append(dict(entry, image=source["image"] if source else None,
                             name=_slug(os.path.splitext(entry["name"] or "")[0], "image")))
        grid, crops = pages.page_debug(info["size"], held)
        grid_path = os.path.join(debug_dir, name + "_grid.png")
        grid.save(grid_path)
        files.append(grid_path)
        for source_name, shown in crops.items():
            crop_path = os.path.join(debug_dir, "%s_%s_crops.png" % (name, source_name))
            shown.save(crop_path)
            files.append(crop_path)
        report = {"page": number, "file": path, "size": info["size"],
                  "panels": [{key: entry[key] for key in ("number", "id", "rect", "crop", "upscale", "empty", "name")}
                             for entry in info["panels"]],
                  "warnings": warnings}
        report_path = os.path.join(debug_dir, name + ".report.json")
        with io.open(report_path, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(report, indent=2, ensure_ascii=False))
        files.append(report_path)
    return {"path": path, "replaced": replaced, "files": [os.path.normpath(f) for f in files], "warnings": warnings}


def answer_page_export(body, root):
    session = get_session(str(body.get("session") or ""))
    if session is None:
        return 404, {"error": GONE}
    if "page" not in session:
        return 400, {"error": "This image is not a page."}
    root = root or os.path.join(BASE_DIR, "outputs")
    number = _number(body.get("number"), 1, 1, 999)
    try:
        done = export_page(session, root, body.get("project"), number, bool(body.get("debug")))
        if isinstance(body.get("doc"), dict):
            done["edit"] = save_edit(root, body.get("project"), number, body["doc"], body.get("lettering"))
        return 200, done
    except Exception as error:
        return 500, {"error": "Could not export the page: %s" % error}


# ---------------------------------------------------------------- pages saved to open again, and specs

def _edit_folder(root, project):
    return os.path.join(root, "comic-pages", _slug(project, "comic"), "_edit")


def save_edit(root, project, number, doc, lettering):
    """Keep what the editor needs to open a page again: <project>/_edit/page_NN.json, and the
    images of its panels as files beside it (sources/), so it opens after a restart too."""
    import hashlib

    folder = _edit_folder(root, project)
    sources = os.path.join(folder, "sources")
    os.makedirs(sources, exist_ok=True)
    panels = {}
    for ident, fill in (doc.get("panels") or {}).items():
        source = get_session(str((fill or {}).get("session") or ""))
        if source is None:
            continue
        image = source["image"]
        digest = hashlib.sha1(image.tobytes() + repr(image.size).encode("ascii")).hexdigest()[:16]
        name = "%s.png" % digest
        path = os.path.join(sources, name)
        if not os.path.isfile(path):
            image.save(path, "PNG")
        panels[str(ident)] = {"source": "sources/" + name, "name": str(fill.get("name") or source["name"] or "image"),
                              "cx": fill.get("cx"), "cy": fill.get("cy"), "zoom": fill.get("zoom")}
        if isinstance(fill.get("picture"), str):
            panels[str(ident)]["picture"] = fill["picture"]
    keep = dict((key, doc.get(key)) for key in ("size", "margin", "gutter", "border", "background", "layout", "font"))
    keep.update({"panels": panels, "project": doc.get("project"), "number": number})
    lettering = lettering if isinstance(lettering, dict) else {}
    data = {"version": 1, "page": keep,
            "lettering": {"pins": lettering.get("pins") or {}, "regions": lettering.get("regions") or [],
                          "flags": lettering.get("flags") or {}}}
    if isinstance(lettering.get("texts"), dict):  # the words of the bubbles found in the art, the caption, the effects
        data["lettering"]["texts"] = dict((key, str(lettering["texts"].get(key) or "")) for key in ("text", "caption", "sfx"))
    path = os.path.join(folder, "page_%02d.json" % number)
    with io.open(path, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(data, ensure_ascii=False, indent=1))
    return os.path.normpath(path)


def saved_pages(root):
    """The pages saved to open again: [{project, number, mtime}], newest first."""
    found = []
    base = os.path.join(root or "", "comic-pages")
    if not root or not os.path.isdir(base):
        return found
    for project in os.listdir(base):
        folder = os.path.join(base, project, "_edit")
        if not os.path.isdir(folder):
            continue
        for name in os.listdir(folder):
            match = re.match(r"^page_(\d+)\.json$", name)
            if match:
                found.append({"project": project, "number": int(match.group(1)),
                              "mtime": int(os.path.getmtime(os.path.join(folder, name)))})
    return sorted(found, key=lambda entry: -entry["mtime"])


def _opened(path, name, opened):
    """A tray session for an image file, opened once per path."""
    if path not in opened:
        with Image.open(path) as image:
            info = image.info
            picture = upright(image)
            picture.load()
            picture.info.update(info)
        session = new_session(picture, name, tray=True)
        opened[path] = {"session": session["id"], "width": picture.width, "height": picture.height, "name": name,
                        "path": os.path.normpath(path)}
    return opened[path]


def answer_page_load(body, root):
    project = _slug(body.get("project"), "comic")
    number = _number(body.get("number"), 1, 1, 999)
    folder = _edit_folder(root, project)
    path = os.path.join(folder, "page_%02d.json" % number)
    if not root or not os.path.isfile(path):
        return 404, {"error": "No saved page %s / %d." % (project, number)}
    try:
        with io.open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        page = data.get("page") or {}
        opened, panels, missing = {}, {}, []
        for ident, fill in (page.get("panels") or {}).items():
            source = os.path.normpath(os.path.join(folder, str(fill.get("source") or "")))
            if not source.startswith(os.path.normpath(folder) + os.sep) or not os.path.isfile(source):
                missing.append(ident)
                continue
            image = _opened(source, fill.get("name") or "image", opened)
            panels[ident] = dict(image, **dict((key, fill.get(key)) for key in ("cx", "cy", "zoom", "picture") if fill.get(key) is not None))
        page["panels"] = panels
        page["project"], page["number"] = project, number
        return 200, {"page": page, "lettering": data.get("lettering") or {"pins": {}, "regions": []},
                     "tray": list(opened.values()),
                     "warnings": ["panel %s: its image file is missing" % ident for ident in missing]}
    except Exception as error:
        return 500, {"error": "Could not open the saved page: %s" % error}


def answer_page_specs(folder):
    folder = os.path.expanduser(str(folder or "").strip().strip('"'))
    if not folder or not os.path.isdir(folder):
        return 400, {"error": "No such folder: %s" % (folder or "(empty)")}
    return 200, {"folder": os.path.normpath(folder), "specs": pages.spec_pages(folder)}


def answer_page_import(body):
    """A page of a spec file, ready for the editor: its images opened, its texts as areas."""
    path = str(body.get("path") or "")
    if not path.lower().endswith(".txt") or not os.path.isfile(path):
        return 404, {"error": "No such spec file: %s" % path}
    try:
        page = pages.spec_to_editor(path, body.get("page"))
        opened, panels = {}, {}
        for ident, fill in page["panels"].items():
            panels[ident] = dict(_opened(fill["path"], fill["name"], opened), **fill["view"])
        page["panels"] = panels
        regions = page.pop("regions")
        return 200, {"page": page, "lettering": {"pins": {}, "regions": regions}, "tray": list(opened.values()),
                     "warnings": page.pop("warnings")}
    except pages.SpecError as error:
        return 400, {"error": "%s: %s" % (os.path.basename(path), error)}
    except Exception as error:
        return 500, {"error": "Could not import %s: %s: %s" % (os.path.basename(path), type(error).__name__, error)}


def result_image(session_id):
    # type: (str) -> Optional[Image.Image]
    session = get_session(session_id or "")
    if session is None:
        return None
    return session["result"] or session["image"]


# ---------------------------------------------------------------- routes

def options_payload():
    fonts = font_names()
    return {
        "fonts": fonts, "sameFont": SAME_FONT, "palettes": list(PALETTES), "moods": list(MOODS),
        "extras": list(EXTRAS), "shapes": list(BUBBLE_SHAPES), "themes": list(BUBBLE_THEMES),
        "tails": list(TAILS), "placements": list(PLACEMENTS), "symbols": SYMBOLS, "marks": _marks(),
        "defaults": merge_values({}), "settings": load_settings(), "auto": load_auto(),
    }


def ui_html(base=None):
    """The built page with every relative asset address turned into an address of the host.

    base: where the host serves ui/dist from; the A1111 file route by default.
    A fresh ?v= on each call keeps the browser from showing an old build.
    """
    with io.open(os.path.join(BASE_DIR, "ui", "dist", "index.html"), encoding="utf-8") as handle:
        html = handle.read()
    base = base or "/file=extensions/%s/ui/dist" % EXTENSION
    stamp = str(int(time.time()))

    def swap(match):
        return "%s=%s%s/%s?v=%s%s" % (match.group("attr"), match.group("q"), base, match.group("path")[2:],
                                       stamp, match.group("q"))

    return re.sub(r'(?P<attr>\b(?:src|href))=(?P<q>["\'])(?P<path>\./[^"\']+)(?P=q)', swap, html)


MISSING_PAGE = "<p>Comic Lettering: ui/dist is missing. Build the page (npm run build in ui/).</p>"
GONE = "The image is gone from memory. Load it again."

# What each route answers, as (status, payload), free of any web framework: the A1111
# family serves them through FastAPI, ComfyUI through aiohttp.


def answer_settings(body):
    auto = None
    if isinstance(body.get("auto"), dict):
        auto = dict(AUTO_DEFAULTS)
        auto["enabled"] = bool(body["auto"].get("enabled"))
        for key in ("text", "caption", "sfx"):
            if isinstance(body["auto"].get(key), str):
                auto[key] = body["auto"][key]
    try:
        save_settings(body.get("settings") or {}, auto)
    except OSError as error:  # IOError is the same class
        return 500, {"error": "Could not save the settings: %s" % error}
    return 200, {"ok": True}


def answer_upload(data, name, tray=False):
    if not data:
        return 400, {"error": "no image"}
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:
        return 400, {"error": "not an image"}
    info = image.info
    image = upright(image)
    image.info.update(info)  # the generation text of a PNG is kept, whatever the turn did to the info
    session = new_session(image, name, tray)
    return 200, {"session": session["id"], "width": image.width, "height": image.height}


def answer_last(body):
    """A session from the clean copy of an image of the last generation of a tab (or of a ComfyUI node)."""
    tab = str(body.get("tab") or "txt2img")
    images = LAST_CLEAN.get(tab) or []
    index, count = body.get("index"), body.get("count")
    if not isinstance(index, int) or not isinstance(count, int):
        return 404, {"error": "no such image"}
    # A gallery with more images than were generated starts with their grid.
    index -= max(0, count - len(images))
    if index < 0 or index >= len(images):
        return 404, {"error": "no such image"}
    # The same image as the page already has: it keeps its session and what was done there.
    origin = "%s:%d:%d" % (tab, GENERATION.get(tab, 0), index)
    if body.get("known") == origin and get_session(str(body.get("session") or "")) is not None:
        return 200, {"same": True, "origin": origin}
    image = images[index]
    session = new_session(image, "generation", bool(body.get("tray")))
    return 200, {"session": session["id"], "width": image.width, "height": image.height, "origin": origin}


def answer_render(body):
    session = get_session(str(body.get("session") or ""))
    if session is None:
        return 404, {"error": GONE}
    try:
        return 200, render_session(session, body.get("text"), body.get("caption"), body.get("sfx"), body.get("numbers"),
                                   body.get("settings") or {}, body.get("pins"), body.get("regions"), body.get("hidden"))
    except Exception as error:  # report it on the page instead of a bare 500
        return 500, {"error": "%s: %s" % (type(error).__name__, error)}


def answer_save(body, saver, tab):
    session = get_session(str(body.get("session") or ""))
    if session is None:
        return 404, {"error": GONE}
    try:
        if saver:
            path = saver(session["result"] or session["image"], session["parameters"], tab)
        else:
            path = save_session(session, os.path.join(BASE_DIR, "saved"))
    except Exception as error:  # the host's own saving can fail in its own ways: say so on the page
        return 500, {"error": "Could not save: %s" % error}
    return 200, {"path": os.path.normpath(str(path))}


def register(app, saver=None, outputs=None, folders=None):
    """Add the routes to the FastAPI app of an A1111-family host.

    saver(image, parameters, tab) saves an image the way the host saves its own and returns
    the file's path. Without one, images go into a "saved" folder beside this package.
    outputs: the host's output folder; pages are exported into its comic-pages folder.
    folders(): the folders the host saves images into, for a page's Recent outputs (the outputs folder by default).
    """
    image_folders = folders or (lambda: [outputs] if outputs else [])
    from fastapi import Request
    from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
    from starlette.concurrency import run_in_threadpool

    def reply(answer):
        return JSONResponse(answer[1], status_code=answer[0])

    @app.get("/comic_lettering/ui")
    async def page():
        try:
            return HTMLResponse(ui_html(), headers={"Cache-Control": "no-store"})
        except (IOError, OSError):
            return HTMLResponse(MISSING_PAGE, status_code=500)

    @app.get("/comic_lettering/options")
    async def options():
        return JSONResponse(await run_in_threadpool(options_payload), headers={"Cache-Control": "no-store"})

    @app.get("/comic_lettering/font")
    async def font(name: str = ""):
        path = list_fonts().get(name)
        if not path or not os.path.isfile(path):
            return reply((404, {"error": "unknown font"}))
        return FileResponse(path, headers={"Cache-Control": "max-age=86400"})

    @app.post("/comic_lettering/settings")
    async def settings(request: Request):
        return reply(await run_in_threadpool(answer_settings, await request.json()))

    @app.post("/comic_lettering/session")
    async def upload(request: Request, name: str = "", tray: str = ""):
        return reply(answer_upload(await request.body(), name, tray == "1"))

    @app.post("/comic_lettering/session/last")
    async def last(request: Request):
        return reply(answer_last(await request.json()))

    @app.get("/comic_lettering/image/{session_id}/{which}")
    async def image_bytes(session_id: str, which: str):
        session = get_session(session_id)
        if session is None or which not in ("original", "result"):
            return reply((404, {"error": "unknown image"}))
        data = await run_in_threadpool(session_png, session, which)
        return Response(data, media_type="image/png", headers={"Cache-Control": "no-store"})

    @app.post("/comic_lettering/render")
    async def render(request: Request):
        return reply(await run_in_threadpool(answer_render, await request.json()))

    @app.post("/comic_lettering/save")
    async def save(request: Request):
        body = await request.json()
        tab = "img2img" if body.get("tab") == "img2img" else "txt2img"
        return reply(await run_in_threadpool(answer_save, body, saver, tab))

    @app.post("/comic_lettering/page/compose")
    async def page_compose(request: Request):
        return reply(await run_in_threadpool(answer_page_compose, await request.json()))

    @app.post("/comic_lettering/page/place")
    async def page_place(request: Request):
        return reply(await run_in_threadpool(answer_page_place, await request.json()))

    @app.post("/comic_lettering/page/export")
    async def page_export(request: Request):
        return reply(await run_in_threadpool(answer_page_export, await request.json(), outputs))

    @app.get("/comic_lettering/page/saved")
    async def page_saved():
        listed = await run_in_threadpool(saved_pages, outputs)
        return JSONResponse({"pages": listed}, headers={"Cache-Control": "no-store"})

    @app.post("/comic_lettering/page/load")
    async def page_load(request: Request):
        return reply(await run_in_threadpool(answer_page_load, await request.json(), outputs))

    @app.get("/comic_lettering/page/specs")
    async def page_specs(folder: str = ""):
        return reply(await run_in_threadpool(answer_page_specs, folder))

    @app.post("/comic_lettering/page/import")
    async def page_import(request: Request):
        return reply(await run_in_threadpool(answer_page_import, await request.json()))

    @app.get("/comic_lettering/page/recent")
    async def page_recent():
        listed = await run_in_threadpool(recent_outputs, image_folders())
        return JSONResponse({"images": listed}, headers={"Cache-Control": "no-store"})

    @app.get("/comic_lettering/page/thumb")
    async def page_thumb(path: str = ""):
        data = await run_in_threadpool(output_thumb, image_folders(), path)
        if data is None:
            return reply((404, {"error": "no such image"}))
        return Response(data, media_type="image/jpeg", headers={"Cache-Control": "max-age=3600"})

    @app.post("/comic_lettering/page/open")
    async def page_open(request: Request):
        return reply(await run_in_threadpool(answer_page_open, await request.json(), image_folders()))

    @app.get("/comic_lettering/thumb/{session_id}")
    async def thumb(session_id: str):
        session = get_session(session_id)
        if session is None:
            return reply((404, {"error": "unknown image"}))
        data = await run_in_threadpool(session_thumb, session)
        return Response(data, media_type="image/jpeg", headers={"Cache-Control": "max-age=3600"})


def register_aiohttp(routes, saver=None, outputs=None, folders=None):
    """Add the same routes to an aiohttp route table: ComfyUI's PromptServer.instance.routes.

    The page's files are served from ui/dist by a route of their own, so they are not in the
    folder ComfyUI loads node scripts from (it would run the page's script on its own page).
    """
    import asyncio
    import mimetypes

    from aiohttp import web as aio

    static = "/comic_lettering/static"
    image_folders = folders or (lambda: [outputs] if outputs else [])
    dist = os.path.realpath(os.path.join(BASE_DIR, "ui", "dist"))

    def reply(answer):
        return aio.json_response(answer[1], status=answer[0])

    async def threaded(function, *args):
        return await asyncio.get_running_loop().run_in_executor(None, function, *args)

    async def body_of(request):
        try:
            body = await request.json()
        except Exception:
            body = None
        return body if isinstance(body, dict) else {}

    @routes.get("/comic_lettering/ui")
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

    @routes.get("/comic_lettering/options")
    async def options(request):
        return aio.json_response(await threaded(options_payload), headers={"Cache-Control": "no-store"})

    @routes.get("/comic_lettering/font")
    async def font(request):
        path = list_fonts().get(request.query.get("name", ""))
        if not path or not os.path.isfile(path):
            return reply((404, {"error": "unknown font"}))
        return aio.FileResponse(path, headers={"Cache-Control": "max-age=86400"})

    @routes.post("/comic_lettering/settings")
    async def settings(request):
        return reply(await threaded(answer_settings, await body_of(request)))

    @routes.post("/comic_lettering/session")
    async def upload(request):
        return reply(answer_upload(await request.read(), request.query.get("name", ""), request.query.get("tray") == "1"))

    @routes.post("/comic_lettering/session/last")
    async def last(request):
        return reply(answer_last(await body_of(request)))

    @routes.get("/comic_lettering/image/{session_id}/{which}")
    async def image_bytes(request):
        session = get_session(request.match_info["session_id"])
        which = request.match_info["which"]
        if session is None or which not in ("original", "result"):
            return reply((404, {"error": "unknown image"}))
        data = await threaded(session_png, session, which)
        return aio.Response(body=data, content_type="image/png", headers={"Cache-Control": "no-store"})

    @routes.post("/comic_lettering/render")
    async def render(request):
        return reply(await threaded(answer_render, await body_of(request)))

    @routes.post("/comic_lettering/save")
    async def save(request):
        body = await body_of(request)
        return reply(await threaded(answer_save, body, saver, str(body.get("tab") or "")))

    @routes.post("/comic_lettering/page/compose")
    async def page_compose(request):
        return reply(await threaded(answer_page_compose, await body_of(request)))

    @routes.post("/comic_lettering/page/place")
    async def page_place(request):
        return reply(await threaded(answer_page_place, await body_of(request)))

    @routes.post("/comic_lettering/page/export")
    async def page_export(request):
        return reply(await threaded(answer_page_export, await body_of(request), outputs))

    @routes.get("/comic_lettering/page/saved")
    async def page_saved(request):
        listed = await threaded(saved_pages, outputs)
        return aio.json_response({"pages": listed}, headers={"Cache-Control": "no-store"})

    @routes.post("/comic_lettering/page/load")
    async def page_load(request):
        return reply(await threaded(answer_page_load, await body_of(request), outputs))

    @routes.get("/comic_lettering/page/specs")
    async def page_specs(request):
        return reply(await threaded(answer_page_specs, request.query.get("folder", "")))

    @routes.post("/comic_lettering/page/import")
    async def page_import(request):
        return reply(await threaded(answer_page_import, await body_of(request)))

    @routes.get("/comic_lettering/page/recent")
    async def page_recent(request):
        listed = await threaded(recent_outputs, image_folders())
        return aio.json_response({"images": listed}, headers={"Cache-Control": "no-store"})

    @routes.get("/comic_lettering/page/thumb")
    async def page_thumb(request):
        data = await threaded(output_thumb, image_folders(), request.query.get("path", ""))
        if data is None:
            return reply((404, {"error": "no such image"}))
        return aio.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "max-age=3600"})

    @routes.post("/comic_lettering/page/open")
    async def page_open(request):
        return reply(await threaded(answer_page_open, await body_of(request), image_folders()))

    @routes.get("/comic_lettering/thumb/{session_id}")
    async def thumb(request):
        session = get_session(request.match_info["session_id"])
        if session is None:
            return reply((404, {"error": "unknown image"}))
        data = await threaded(session_thumb, session)
        return aio.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "max-age=3600"})
