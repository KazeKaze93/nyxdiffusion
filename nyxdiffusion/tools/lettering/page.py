"""Page composer: crops of source images laid out as the panels of a comic page, and lettered.

A page spec says how the page is cut into rows and panels, which crop of which source image
fills each panel, and what each panel says: narration (caption), an off-screen speaker
(voice), speech with a tail (bubble) and sound effects (sfx). All coordinates of crops, tail
targets and keep zones are pixels of the ORIGINAL source image, so they survive a new layout.
The visual side (fonts, shapes, sizes, where each text goes) is decided here.

    python -m comic_lettering.page spec.txt [--list] [--grid] [--out DIR]

The spec format is described in docs/CORE.md (Page composer). compose_page() is the entry
point for code; it takes a spec file path, spec text or a parsed dict.
"""
import argparse
import copy
import functools
import io
import json
import math
import os
import random
import re
import sys
import unicodedata
import zlib
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, features
from scipy import ndimage as ndi

from .core import _Line, _balloon_shape, _drawn_bubble, _fill_look, _sfx_layer, voice as _voice_look
from .core import SIZE_MARK
from .fonts import DEFAULT_FONT, list_fonts, load_font, missing_glyphs
from .render import (BUBBLE_SHAPES, SYMBOLS, Paint, Style, _solid, block_size, get_fonts, layout, parse_color, parse_text,
                     render_block)

# ---------------------------------------------------------------- defaults

MARGIN = 40            # pixels round the page
GUTTER = 30            # pixels between rows and between panels
BORDER = 6             # panel border, pixels
BORDER_COLOR = "#000000"
BACKGROUND = "#ffffff"
MIN_PANEL = 16         # pixels: a panel narrower or lower than this is an error in the spec
UPSCALE_WARN = 1.5     # panel pixels per crop pixel above which a panel looks soft
TRIM_WARN = 0.01       # share of a crop side that may be trimmed to the panel's shape without a warning
BUBBLE_SIZE = 0.026    # of the page height: the font size a bubble starts from
BOX_SIZE = 0.019       # of the page height: the font size of a caption or voice box
SFX_SIZE = 0.055       # of the page height: a sound effect
MIN_TEXT = 30           # pixels at a page width of 1600 (MIN_TEXT_WIDTH): no text is drawn smaller
MIN_TEXT_WIDTH = 1600
SHRINK = (1.0, 0.9, 0.8, 0.7, 0.6)  # font sizes tried, as shares of the starting size, before text may cover a keep zone
INSET = 0.012          # of the page height: free room between a panel's border and anything in it
SPACING = 0.010        # of the page height: free room between two texts in one panel
TAIL_GAP = 0.3         # of the font size: a tail stops this short of its target, so it does not touch the mouth
TAIL_BASE = 0.38       # of the font size: half the width of a tail where it leaves the bubble
SEARCH_LIMIT = 4000    # candidate places checked exactly, best first
BOX_WIDTHS = (0.5, 0.36, 0.27)  # of the panel width: the widths a narration or voice box is wrapped at
TEXT_OVERLAP_COST = 1000  # in a forced place, a pixel over another text weighs this many over a keep zone
VARIANT_COST = 0.05   # a box narrower than the first, or a tall bubble, costs this much more per step
TAIL_COST = 2.5        # a tail as long as the panel's shorter side costs this; text a fifth smaller costs SHRINK_COST * 0.2
TAIL_LIMIT = 0.35      # of the panel's shorter side: a longer tail is tried last and warned
LONG_TAIL_COST = 6.0   # what a place with a tail past TAIL_LIMIT costs on top
BUBBLE_GROW = 1.6      # a bubble with a tail to a point may grow to this many times its starting size
BUBBLE_ANCHOR = 2.0    # how much a bubble with a tail to a point is drawn to its anchor (other texts: 8)
BUBBLE_CALM = 0.35     # how much a bubble minds busy art under it (hats, hair, background); other texts: 1
SHRINK_COST = 3.0      # what a text shrunk to nothing would cost, against the cost of its place

ELEMENT_KINDS = ("caption", "voice", "bubble", "sfx", "card")
ANCHORS = {
    "top-left": (0.0, 0.0), "top-center": (0.5, 0.0), "top-right": (1.0, 0.0),
    "center-left": (0.0, 0.5), "center": (0.5, 0.5), "center-right": (1.0, 0.5),
    "bottom-left": (0.0, 1.0), "bottom-center": (0.5, 1.0), "bottom-right": (1.0, 1.0),
}
ANCHOR_ALIASES = {"top": "top-center", "bottom": "bottom-center", "left": "center-left", "right": "center-right",
                  "middle": "center", "left-center": "center-left", "right-center": "center-right",
                  "center-top": "top-center", "center-bottom": "bottom-center"}
OFFSCREEN = {"offscreen-up": (0.0, -1.0), "offscreen-down": (0.0, 1.0),
             "offscreen-left": (-1.0, 0.0), "offscreen-right": (1.0, 0.0)}
OFFSCREEN_TAILS = {"offscreen-up": "up", "offscreen-down": "down", "offscreen-left": "left", "offscreen-right": "right"}
PAGE_KEYS = ("card_font", "card_value_font", "size", "margin", "gutter", "border", "border_color", "background", "font", "caption_font",
             "voice_font", "sfx_font", "uppercase", "caption_uppercase", "voice_uppercase", "text_size", "box_size", "min_text_px")
FONT_KEYS = ("font", "caption_font", "voice_font", "sfx_font", "card_font", "card_value_font")
PANEL_KEYS = ("src", "crop", "keep") + ELEMENT_KINDS
OPTION_KEYS = ("shape", "theme", "size", "font")
THEMES = ("light", "dark")

# The look of each kind of text. A page may set the fonts; an element may set its own.
CAPTION_FILL = (244, 231, 176)    # narration: a pale yellow box with square corners, capitals
VOICE_FILL = (214, 229, 245)      # an off-screen speaker: a pale blue box with round corners, mixed case
VOICE_LINE = (24, 32, 52)
INK = (12, 12, 12)
PAPER = (252, 252, 250)
NIGHT = (16, 16, 20)
VOICE_FONT = "Comic Neue Bold"
# An application form pinned on the art: printed labels, values filled in by hand.
CARD_PAPER = (240, 228, 200)       # parchment
CARD_EDGE = (98, 62, 34)           # the double border and the rules: brown ink
CARD_LABEL = (74, 40, 22)          # printed labels and the header
CARD_VALUE = (26, 38, 96)          # values in blue-black ink, as if written in
CARD_RULE = (186, 158, 118)        # the faint line each field is written on
CARD_VALUE_FONT = "Patrick Hand"   # bundled, a hand that fills in a form
CARD_WIDTHS = (0.46, 0.38, 0.31, 0.25)  # of the panel width: the widths a card is laid out at
_FIELD = re.compile(r"^([^:]+?)\s*:\s*(.*)$")


class SpecError(ValueError):
    """A page spec that cannot be read; the message names the line."""


# ---------------------------------------------------------------- spec parsing

_PAGE = re.compile(r"^PAGE(?:\s+(\S+))?\s*$", re.I)
_ROW = re.compile(r"^ROW\b(.*)$", re.I)
_PANEL_IN_ROW = re.compile(r"^PANEL\s+(\S+)(.*)$", re.I)
_PANEL_BLOCK = re.compile(r"^-{2,}\s*PANEL\s+(\S+)\s*-{2,}\s*$", re.I)
_KEY = re.compile(r"^([A-Za-z_]+)\s*:\s*(.*)$")
_ATTR = re.compile(r"^([a-z]+)\s*=\s*([0-9.]+)$", re.I)
_OPTION_START = re.compile(r"\s@|\s+tail:|\s+[a-z_]+=|\s+overlap\b", re.I)
_OPTION = re.compile(r'\s*(?:@\s*([A-Za-z-]+)|tail:\s*(\S+)|([a-z_]+)=("[^"]*"|\S+)|(overlap)\b)', re.I)


def _numbers(value, count, line, what):
    # type: (str, int, int, str) -> List[float]
    parts = [p for p in re.split(r"[\s,;x×]+", value.strip()) if p]
    try:
        numbers = [float(p) for p in parts]
    except ValueError:
        raise SpecError("line %d: %s must be %d numbers, got %r" % (line, what, count, value))
    if len(numbers) != count:
        raise SpecError("line %d: %s must be %d numbers, got %r" % (line, what, count, value))
    return numbers


def _rect(value, line, what):
    # type: (str, int, str) -> List[float]
    x0, y0, x1, y1 = _numbers(value, 4, line, what)
    if x1 <= x0 or y1 <= y0:
        raise SpecError("line %d: %s %r is empty: it needs x0,y0,x1,y1 with x1 > x0 and y1 > y0" % (line, what, value))
    return [x0, y0, x1, y1]


def _anchor(value, line):
    # type: (str, int) -> str
    name = value.strip().lower()
    name = ANCHOR_ALIASES.get(name, name)
    if name not in ANCHORS:
        raise SpecError("line %d: unknown anchor %r; one of %s" % (line, value, ", ".join(sorted(ANCHORS))))
    return name


def _tail(value, line):
    # type: (str, int) -> object
    name = value.strip().lower()
    if name in OFFSCREEN:
        return name
    if name.startswith("offscreen"):
        raise SpecError("line %d: unknown tail %r; offscreen-up, -down, -left or -right" % (line, value))
    x, y = _numbers(value, 2, line, "a tail target")
    return [x, y]


def _element(kind, value, line):
    # type: (str, str, int) -> Dict
    """One text of a panel: 'TEXT [@ anchor] [tail: target] [key=value ...] [overlap]'."""
    value = value.strip()
    if value.startswith('"'):
        end = value.find('"', 1)
        if end < 0:
            raise SpecError("line %d: the quoted text is not closed" % line)
        text, rest = value[1:end], value[end + 1:]
    else:
        start = _OPTION_START.search(" " + value)
        cut = start.start() if start else len(value) + 1
        text, rest = value[:max(0, cut - 1)] if start else value, (" " + value)[cut:] if start else ""
    text = text.strip()
    if not text:
        raise SpecError("line %d: %s has no %s" % (line, kind, "header" if kind == "card" else "text"))
    element = {"kind": kind, "text": text, "anchor": None, "tail": None, "overlap": False, "options": {}}
    if kind == "card":
        element["fields"] = []
    position = 0
    rest = rest.rstrip()
    while position < len(rest):
        match = _OPTION.match(rest, position)
        if not match or match.end() == position:
            raise SpecError("line %d: cannot read %r after the text" % (line, rest[position:].strip()))
        anchor, tail, key, option, flag = match.groups()
        if anchor:
            element["anchor"] = _anchor(anchor, line)
        elif tail:
            if kind != "bubble":
                raise SpecError("line %d: only a bubble has a tail" % line)
            element["tail"] = _tail(tail, line)
        elif key:
            key = key.lower()
            option = option.strip('"')
            if key not in OPTION_KEYS:
                raise SpecError("line %d: unknown option %r; one of %s" % (line, key, ", ".join(OPTION_KEYS)))
            if key == "shape" and option not in BUBBLE_SHAPES[1:]:
                raise SpecError("line %d: unknown shape %r; one of %s" % (line, option, ", ".join(BUBBLE_SHAPES[1:])))
            if key == "theme" and option not in THEMES:
                raise SpecError("line %d: unknown theme %r; light or dark" % (line, option))
            if key == "size":
                try:
                    option = float(option.rstrip("px"))
                except ValueError:
                    raise SpecError("line %d: size must be a number of pixels, got %r" % (line, option))
                if not 6 <= option <= 400:
                    raise SpecError("line %d: size %s is outside 6..400 pixels" % (line, option))
            element["options"][key] = option
        elif flag:
            element["overlap"] = True
        position = match.end()
    return element


def parse_spec(text, base_dir=""):
    # type: (str, str) -> Dict
    """Read a page spec into a dict: {"base_dir", "pages": [...]}. Raises SpecError naming the line."""
    pages = []  # type: List[Dict]
    defaults = {}  # type: Dict  # settings before the first PAGE: for every page of the file
    page = None  # type: Optional[Dict]
    block = None  # type: Optional[Dict]
    row = None  # type: Optional[Dict]
    card = None  # type: Optional[Dict]  # the card whose indented field lines may follow
    for number, raw in enumerate(text.splitlines(), 1):
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if card is not None and raw[:1] in (" ", "\t"):
            field = _FIELD.match(stripped)
            if not field:
                raise SpecError("line %d: a line of a card is LABEL: value, got %r" % (number, stripped))
            card["fields"].append({"label": field.group(1).strip(), "value": field.group(2).strip(), "line": number})
            continue
        card = None
        match = _PAGE.match(stripped)
        if match:
            page = {"id": match.group(1) or str(len(pages) + 1), "rows": [], "panels": {}, "line": number}
            page.update(copy.deepcopy(defaults))
            pages.append(page)
            block, row = None, None
            continue
        if page is None:
            match = _KEY.match(stripped)
            if not match or match.group(1).lower() not in PAGE_KEYS:
                raise SpecError("line %d: before the first PAGE only page settings may stand (defaults for every "
                                "page), got %r" % (number, stripped))
            _page_setting(defaults, match.group(1).lower(), match.group(2).strip(), number)
            continue
        match = _PANEL_BLOCK.match(stripped)
        if match:
            ident = match.group(1)
            if ident in page["panels"]:
                raise SpecError("line %d: panel %s is described twice" % (number, ident))
            block = {"id": ident, "src": None, "crop": None, "keep": [], "elements": [], "line": number}
            page["panels"][ident] = block
            continue
        if block is None:
            match = _ROW.match(stripped)
            if match:
                row = {"height": None, "panels": [], "line": number}
                for attr in match.group(1).split():
                    found = _ATTR.match(attr)
                    if not found or found.group(1).lower() != "h":
                        raise SpecError("line %d: a ROW takes h=<pixels>, got %r" % (number, attr))
                    row["height"] = float(found.group(2))
                page["rows"].append(row)
                continue
            match = _PANEL_IN_ROW.match(stripped)
            if match:
                if row is None:
                    raise SpecError("line %d: PANEL before any ROW" % number)
                cell = {"id": match.group(1), "weight": 1.0, "rows": 1, "line": number}
                for attr in match.group(2).split():
                    found = _ATTR.match(attr)
                    name = found.group(1).lower() if found else ""
                    if name == "w":
                        cell["weight"] = float(found.group(2))
                        if cell["weight"] <= 0:
                            raise SpecError("line %d: w must be above 0" % number)
                    elif name == "rows":
                        if not found.group(2).isdigit() or int(found.group(2)) < 1:
                            raise SpecError("line %d: rows must be a whole number from 1, got %r" % (number, found.group(2)))
                        cell["rows"] = int(found.group(2))
                    else:
                        raise SpecError("line %d: a PANEL in a ROW takes w=<weight> and rows=<count>, got %r"
                                        % (number, attr))
                row["panels"].append(cell)
                continue
        match = _KEY.match(stripped)
        if not match:
            raise SpecError("line %d: cannot read %r" % (number, stripped))
        key, value = match.group(1).lower(), match.group(2).strip()
        if block is None:
            _page_setting(page, key, value, number)
            continue
        if key not in PANEL_KEYS:
            raise SpecError("line %d: unknown panel setting %r; one of %s" % (number, key, ", ".join(PANEL_KEYS)))
        if key == "src":
            block["src"] = value
            block["src_line"] = number
        elif key == "crop":
            block["crop"] = _rect(value, number, "crop")
            block["crop_line"] = number
        elif key == "keep":
            for part in value.split(";"):
                if part.strip():
                    block["keep"].append(_rect(part, number, "keep"))
        else:
            element = _element(key, value, number)
            element["line"] = number
            block["elements"].append(element)
            if element["kind"] == "card":
                card = element
    if not pages:
        raise SpecError("the spec has no PAGE")
    for page in pages:
        _check_page(page)
    return {"base_dir": base_dir, "pages": pages}


def _page_setting(page, key, value, number):
    # type: (Dict, str, str, int) -> None
    if key not in PAGE_KEYS:
        raise SpecError("line %d: unknown page setting %r; one of %s" % (number, key, ", ".join(PAGE_KEYS)))
    if key == "size":
        width, height = _numbers(value, 2, number, "size")
        if width < 64 or height < 64:
            raise SpecError("line %d: the page is too small" % number)
        page["size"] = [int(width), int(height)]
    elif key in ("margin", "gutter", "border"):
        page[key] = int(_numbers(value, 1, number, key)[0])
        if page[key] < 0:
            raise SpecError("line %d: %s cannot be negative" % (number, key))
    elif key in ("text_size", "box_size", "min_text_px"):
        page[key] = _numbers(value.rstrip("px"), 1, number, key)[0]
        if page[key] < 4:
            raise SpecError("line %d: %s must be at least 4 px" % (number, key))
    elif key.endswith("uppercase"):
        if value.lower() not in ("yes", "no", "true", "false", "on", "off"):
            raise SpecError("line %d: %s is yes or no" % (number, key))
        page[key] = value.lower() in ("yes", "true", "on")
    else:
        page[key] = value
    page.setdefault("lines", {})[key] = number


def _check_page(page):
    # type: (Dict) -> None
    where = "page %s (line %d)" % (page["id"], page["line"])
    if "size" not in page:
        raise SpecError("%s: size: WIDTHxHEIGHT is missing" % where)
    if not page["rows"]:
        raise SpecError("%s: no ROW" % where)
    seen = set()
    for index, row in enumerate(page["rows"]):
        for cell in row["panels"]:
            cell.setdefault("rows", 1)
            cell.setdefault("line", row.get("line", 0))
            if index + cell["rows"] > len(page["rows"]):
                raise SpecError("line %d: panel %s spans %d rows, but only %d rows follow from its own"
                                % (cell["line"], cell["id"], cell["rows"], len(page["rows"]) - index))
            if cell["id"] in seen:
                raise SpecError("%s: panel %s is in the grid twice" % (where, cell["id"]))
            seen.add(cell["id"])
            block = page["panels"].get(cell["id"])
            if block is None:
                raise SpecError("%s: panel %s has no --- PANEL %s --- block" % (where, cell["id"], cell["id"]))
            if not block["src"]:
                raise SpecError("line %d: panel %s has no src" % (block["line"], cell["id"]))
            if not block["crop"]:
                raise SpecError("line %d: panel %s has no crop" % (block["line"], cell["id"]))
            for element in block["elements"]:
                if element["kind"] == "card" and not element.get("fields"):
                    raise SpecError("line %d: the card %r has no fields: indented LABEL: value lines follow it"
                                    % (element.get("line", block["line"]), element["text"]))
    for ident, block in page["panels"].items():
        if ident not in seen:
            raise SpecError("line %d: panel %s is described but is in no ROW" % (block["line"], ident))


def load_spec(spec):
    # type: (object) -> Dict
    """A spec from a file path, from spec text, or a dict already parsed (or written by hand)."""
    if isinstance(spec, dict):
        spec = copy.deepcopy(spec)
        spec.setdefault("base_dir", "")
        for page in spec.get("pages", []):
            page.setdefault("rows", [])
            page.setdefault("panels", {})
            page.setdefault("line", 0)
            for ident, block in page["panels"].items():
                block.setdefault("id", ident)
                block.setdefault("keep", [])
                block.setdefault("elements", [])
                block.setdefault("line", 0)
                for element in block["elements"]:
                    if element.get("kind") == "card":
                        element.setdefault("fields", [])
                    for key, default in (("anchor", None), ("tail", None), ("overlap", False), ("options", {})):
                        element.setdefault(key, default)
            _check_page(page)
        return spec
    if isinstance(spec, str) and "\n" not in spec and os.path.isfile(spec):
        with io.open(spec, encoding="utf-8-sig") as handle:
            text = handle.read()
        return parse_spec(text, os.path.dirname(os.path.abspath(spec)))
    return parse_spec(str(spec), os.getcwd())


# ---------------------------------------------------------------- geometry

def panel_rects(page):
    # type: (Dict) -> Tuple[Dict[str, List[int]], List[str]]
    """The rectangle of every panel on the page, {id: [x0, y0, x1, y1]}, and warnings.

    Row heights that do not add up to the room on the page are scaled to fill it."""
    width, height = page["size"]
    margin, gutter = page.get("margin", MARGIN), page.get("gutter", GUTTER)
    rows = page["rows"]
    room = height - 2 * margin - gutter * (len(rows) - 1)
    warnings = []
    given = [row["height"] for row in rows]
    if any(h is None for h in given):
        known = sum(h for h in given if h is not None)
        free = max(0.0, room - known)
        share = free / max(1, sum(1 for h in given if h is None))
        given = [share if h is None else h for h in given]
    total = sum(given)
    if total <= 0 or room <= 0:
        raise SpecError("line %d: page %s has no room for its rows: margin and gutter take the whole height"
                        % (page["line"], page["id"]))
    if abs(total - room) > 1:
        warnings.append("page %s: the row heights add up to %d px, the page has %d px for them: scaled to fit"
                        % (page["id"], int(round(total)), int(room)))
    heights = [h * room / total for h in given]
    tops = [float(margin)]
    for row_h in heights[:-1]:
        tops.append(tops[-1] + row_h + gutter)
    reserved = [[] for _ in rows]  # per row: the x ranges taken by panels spanning down from rows above
    rects = {}
    for index, row in enumerate(rows):
        free = _free_ranges(float(margin), float(width - margin), reserved[index], gutter)
        cells = row["panels"]
        if not cells:
            if free:
                raise SpecError("line %d: a ROW without panels, and nothing spans down into it" % row["line"])
            continue
        if len(free) == 1:
            groups = [(free[0], cells)]
        elif len(free) == len(cells):
            groups = [(part, [cell]) for part, cell in zip(free, cells)]
        else:
            raise SpecError("line %d: panels from rows above split this row into %d parts: give it one panel per part "
                            "(it has %d)" % (row["line"], len(free), len(cells)))
        for (x0, x1), group in groups:
            span = x1 - x0 - gutter * (len(group) - 1)
            weights = sum(cell["weight"] for cell in group)
            x = x0
            for cell in group:
                cell_w = span * cell["weight"] / weights
                last = index + cell["rows"] - 1
                bottom = tops[last] + heights[last]
                rect = [int(round(x)), int(round(tops[index])), int(round(x + cell_w)), int(round(bottom))]
                if rect[2] - rect[0] < MIN_PANEL or rect[3] - rect[1] < MIN_PANEL:
                    raise SpecError("line %d: panel %s would be %dx%d px: too small to draw (the least is %d px)"
                                    % (cell["line"], cell["id"], rect[2] - rect[0], rect[3] - rect[1], MIN_PANEL))
                rects[cell["id"]] = rect
                for below in range(index + 1, last + 1):
                    reserved[below].append((x, x + cell_w))
                x += cell_w + gutter
    return rects, warnings


def _free_ranges(left, right, taken, gutter):
    # type: (float, float, List[Tuple[float, float]], float) -> List[Tuple[float, float]]
    """The parts of [left, right] not taken, each kept a gutter away from what is taken."""
    parts = []
    x = left
    for x0, x1 in sorted(taken):
        if x0 - gutter > x + 0.5:
            parts.append((x, x0 - gutter))
        x = max(x, x1 + gutter)
    if right > x + 0.5:
        parts.append((x, right))
    return parts


def fit_crop(crop, image_size, panel_size):
    # type: (List[float], Tuple[int, int], Tuple[int, int]) -> Tuple[List[float], List[str]]
    """The crop actually used: inside the image, then trimmed symmetrically to the panel's shape
    (cover fit: the panel is filled, nothing is stretched). Returns (crop, notes)."""
    notes = []
    width, height = image_size
    x0, y0, x1, y1 = crop
    clipped = [max(0.0, x0), max(0.0, y0), min(float(width), x1), min(float(height), y1)]
    if clipped != [x0, y0, x1, y1]:
        notes.append("crop %s reaches outside the %dx%d image: cut to %s"
                     % (_short(crop), width, height, _short(clipped)))
    x0, y0, x1, y1 = clipped
    if x1 - x0 < 2 or y1 - y0 < 2:
        raise SpecError("crop %s is outside the %dx%d image" % (_short(crop), width, height))
    panel_w, panel_h = panel_size
    crop_w, crop_h = x1 - x0, y1 - y0
    want = panel_w / float(panel_h)
    if crop_w / crop_h > want:
        keep_w = crop_h * want
        cut = (crop_w - keep_w) / 2.0
        if cut * 2 > TRIM_WARN * crop_w:
            notes.append("crop trimmed by %d px left and right to the panel's shape" % int(round(cut)))
        x0, x1 = x0 + cut, x1 - cut
    else:
        keep_h = crop_w / want
        cut = (crop_h - keep_h) / 2.0
        if cut * 2 > TRIM_WARN * crop_h:
            notes.append("crop trimmed by %d px top and bottom to the panel's shape" % int(round(cut)))
        y0, y1 = y0 + cut, y1 - cut
    return [x0, y0, x1, y1], notes


def _short(rect):
    # type: (List[float]) -> str
    return ",".join(str(int(round(v))) for v in rect)


class Mapping(object):
    """Source pixels to page pixels for one panel."""

    def __init__(self, crop, rect):
        # type: (List[float], List[int]) -> None
        self.crop = crop
        self.rect = rect
        self.scale = (rect[2] - rect[0]) / float(crop[2] - crop[0])

    def point(self, x, y):
        # type: (float, float) -> Tuple[float, float]
        return (self.rect[0] + (x - self.crop[0]) * self.scale, self.rect[1] + (y - self.crop[1]) * self.scale)

    def box(self, rect):
        # type: (List[float]) -> List[float]
        x0, y0 = self.point(rect[0], rect[1])
        x1, y1 = self.point(rect[2], rect[3])
        return [x0, y0, x1, y1]


# ---------------------------------------------------------------- pages laid out in the editor
#
# The editor cuts a page by hand: a layout is a tree whose leaves are panels and whose other
# nodes split their room into rows (one above the other) or columns (side by side), with a
# weight for each part. The parts of a split always fill it, so the rows always add up to the
# page. Each panel shows a view of a source image: its middle in source pixels and a zoom, 1
# being the largest crop of the panel's shape that the image holds.

MAX_ZOOM = 8.0
SPLITS = ("rows", "cols")


def check_layout(node, seen=None):
    # type: (Dict, Optional[set]) -> List[str]
    """The panel ids of a layout tree, in reading order; raises SpecError if the tree is malformed."""
    seen = set() if seen is None else seen
    if not isinstance(node, dict):
        raise SpecError("a layout node is an object, got %r" % (node,))
    if "panel" in node:
        ident = str(node["panel"])
        if not ident or ident in seen:
            raise SpecError("panel id %r is empty or used twice" % ident)
        seen.add(ident)
        return [ident]
    if node.get("split") not in SPLITS:
        raise SpecError("a layout split is 'rows' or 'cols', got %r" % node.get("split"))
    children, sizes = node.get("children"), node.get("sizes")
    if not isinstance(children, list) or len(children) < 2:
        raise SpecError("a split has at least two parts")
    if not isinstance(sizes, list) or len(sizes) != len(children):
        raise SpecError("a split has one size per part")
    if any(not isinstance(size, (int, float)) or size <= 0 for size in sizes):
        raise SpecError("the sizes of a split are numbers above 0, got %r" % (sizes,))
    order = []
    for child in children:
        order += check_layout(child, seen)
    return order


def layout_rects(layout, size, margin=MARGIN, gutter=GUTTER):
    # type: (Dict, List[int], int, int) -> Dict[str, List[int]]
    """The rectangle of every panel of a layout tree, {id: [x0, y0, x1, y1]}, in page pixels.

    The edges are rounded from running sums, so neighbours stay exactly a gutter apart."""
    check_layout(layout)
    width, height = int(size[0]), int(size[1])
    rects = {}

    def place(node, x0, y0, x1, y1):
        if "panel" in node:
            rect = [int(round(x0)), int(round(y0)), int(round(x1)), int(round(y1))]
            if rect[2] - rect[0] < MIN_PANEL or rect[3] - rect[1] < MIN_PANEL:
                raise SpecError("panel %s would be %dx%d px: too small to draw (the least is %d px)"
                                % (node["panel"], rect[2] - rect[0], rect[3] - rect[1], MIN_PANEL))
            rects[str(node["panel"])] = rect
            return
        across = node["split"] == "cols"
        start, end = (x0, x1) if across else (y0, y1)
        room = end - start - gutter * (len(node["children"]) - 1)
        if room <= 0:
            raise SpecError("the gutters take the whole room of a split")
        total = float(sum(node["sizes"]))
        at = start
        for child, share in zip(node["children"], node["sizes"]):
            part = room * share / total
            if across:
                place(child, at, y0, at + part, y1)
            else:
                place(child, x0, at, x1, at + part)
            at += part + gutter

    if width - 2 * margin < MIN_PANEL or height - 2 * margin < MIN_PANEL:
        raise SpecError("the margin takes the whole page")
    place(layout, margin, margin, width - margin, height - margin)
    return rects


def view_crop(image_size, panel_size, view=None):
    # type: (Tuple[int, int], Tuple[int, int], Optional[Dict]) -> List[float]
    """The crop of a source image a panel shows: the panel's shape, centred on view["cx"],
    view["cy"] (source pixels, the image's middle by default), view["zoom"] times smaller than
    the largest such crop, and moved inside the image where it would reach out of it."""
    view = view or {}
    width, height = float(image_size[0]), float(image_size[1])
    want = panel_size[0] / float(panel_size[1])
    if width / height > want:
        base_w, base_h = height * want, height
    else:
        base_w, base_h = width, width / want
    zoom = min(MAX_ZOOM, max(1.0, float(view.get("zoom") or 1.0)))
    crop_w, crop_h = base_w / zoom, base_h / zoom
    cx = float(view["cx"]) if view.get("cx") is not None else width / 2.0
    cy = float(view["cy"]) if view.get("cy") is not None else height / 2.0
    x0 = min(max(0.0, cx - crop_w / 2.0), width - crop_w)
    y0 = min(max(0.0, cy - crop_h / 2.0), height - crop_h)
    return [x0, y0, x0 + crop_w, y0 + crop_h]


def crop_view(image_size, panel_size, crop):
    # type: (Tuple[int, int], Tuple[int, int], List[float]) -> Dict
    """The view of a panel that shows a crop given in source pixels (a crop of a spec): the
    crop is first trimmed to the panel's shape, as fit_crop does."""
    used, _ = fit_crop(crop, image_size, panel_size)
    whole = view_crop(image_size, panel_size)
    return {"cx": (used[0] + used[2]) / 2.0, "cy": (used[1] + used[3]) / 2.0,
            "zoom": round((whole[2] - whole[0]) / (used[2] - used[0]), 4)}


def reading_order(rects, gutter=GUTTER):
    # type: (Dict[str, List[int]], int) -> List[str]
    """Panel ids in the order a reader reads them: by their top edge, then left to right; panels
    whose tops are within a gutter of each other count as one row. The editor numbers them so."""
    ids = list(rects)
    tolerance = max(2, gutter)

    def before(a, b):
        if abs(rects[a][1] - rects[b][1]) > tolerance:
            return rects[a][1] - rects[b][1]
        return rects[a][0] - rects[b][0]

    return sorted(ids, key=functools.cmp_to_key(before))


def compose_panels(size, panels, background=BACKGROUND, border=BORDER, border_color=BORDER_COLOR):
    # type: (List[int], List[Dict], str, int, str) -> Tuple[Image.Image, List[Dict]]
    """A page with no text: every panel's view of its image, framed. panels: {"id", "rect",
    "image" (a PIL image or None for an empty panel), "view", and optionally "number", its name in
    warnings}. Returns the page and, per panel, {"id", "number", "rect", "crop", "upscale", "empty"}
    plus warnings for soft panels."""
    width, height = int(size[0]), int(size[1])
    page = Image.new("RGB", (width, height), parse_color(background, (255, 255, 255)))
    edge = parse_color(border_color, (0, 0, 0))
    out = []
    for panel in panels:
        rect = panel["rect"]
        panel_w, panel_h = rect[2] - rect[0], rect[3] - rect[1]
        entry = {"id": panel["id"], "number": panel.get("number", panel["id"]), "rect": list(rect), "crop": None,
                 "upscale": None, "empty": panel.get("image") is None, "warnings": []}
        source = panel.get("image")
        if source is not None:
            crop = view_crop(source.size, (panel_w, panel_h), panel.get("view"))
            picture = source.convert("RGB").resize((panel_w, panel_h), Image.LANCZOS, box=tuple(crop))
            page.paste(picture, (rect[0], rect[1]))
            entry["crop"] = [round(v, 1) for v in crop]
            entry["upscale"] = round(panel_w / (crop[2] - crop[0]), 3)
            if entry["upscale"] > UPSCALE_WARN:
                entry["warnings"].append("panel %s: upscale %.2fx (above %.1fx): it will look soft; zoom out or use a "
                                         "larger image" % (entry["number"], entry["upscale"], UPSCALE_WARN))
        _outline_panel(page, rect, border, edge)
        out.append(entry)
    return page, out


def page_debug(size, panels):
    # type: (List[int], List[Dict]) -> Tuple[Image.Image, Dict[str, Image.Image]]
    """Debug pictures of a page built in the editor: the panels numbered with their upscale, and
    each source image with the crops taken from it. panels as compose_panels returns them, each
    with its "image" and "name" (the source's name) added."""
    width, height = int(size[0]), int(size[1])
    grid = Image.new("RGB", (width, height), (235, 235, 235))
    pen = ImageDraw.Draw(grid, "RGBA")
    font = get_fonts(_style(DEFAULT_FONT, 0, True), max(24, int(0.04 * height)))[0]
    small = get_fonts(_style(DEFAULT_FONT, 0, True), max(14, int(0.014 * height)))[0]
    crops = {}  # type: Dict[str, Image.Image]
    for panel in panels:
        rect = panel["rect"]
        source = panel.get("image")
        if source is not None and panel.get("crop"):
            grid.paste(source.convert("RGB").resize((rect[2] - rect[0], rect[3] - rect[1]), Image.LANCZOS,
                                                    box=tuple(panel["crop"])), (rect[0], rect[1]))
            shown = crops.get(panel["name"])
            if shown is None:
                shown = crops[panel["name"]] = source.convert("RGB")
            draw = ImageDraw.Draw(shown, "RGBA")
            draw.rectangle(tuple(panel["crop"]), outline=(0, 200, 255, 255), width=5)
            draw.text((panel["crop"][0] + 10, panel["crop"][1] + 6), "panel %s" % panel.get("number", panel["id"]), font=small,
                      fill=(0, 200, 255))
        pen.rectangle(tuple(rect), outline=(0, 0, 0, 255), width=4)
        label = "%s  %s" % (panel.get("number", panel["id"]), "empty" if panel.get("upscale") is None else "%.2fx" % panel["upscale"])
        pen.rectangle((rect[0] + 6, rect[1] + 6, rect[0] + 16 + int(font.getlength(label)), rect[1] + 16 + font.size),
                      fill=(255, 255, 255, 210))
        soft = panel.get("upscale") is not None and panel["upscale"] > UPSCALE_WARN
        pen.text((rect[0] + 11, rect[1] + 8), label, font=font, fill=(200, 0, 0) if soft else (0, 0, 0))
    return grid, crops


# ---------------------------------------------------------------- planning (no rendering)

def _source(spec, name):
    # type: (Dict, str) -> str
    """A source image: an absolute path, or one beside the spec, or in the folder above it
    (a spec kept in a subfolder of the images)."""
    if os.path.isabs(name):
        return name
    base = spec.get("base_dir") or ""
    here = os.path.join(base, name)
    above = os.path.join(os.path.dirname(os.path.abspath(base or ".")), name)
    return here if os.path.isfile(here) or not os.path.isfile(above) else above


def plan(spec):
    # type: (object) -> Dict
    """Lay the pages out without drawing: panels, crops used, upscale and warnings."""
    spec = load_spec(spec)
    sizes = {}  # type: Dict[str, Tuple[int, int]]
    result = {"pages": [], "warnings": []}
    for page in spec["pages"]:
        for key in FONT_KEYS:
            if page.get(key) and not (os.path.isfile(page[key]) or page[key] in list_fonts()):
                raise SpecError("line %d: font %r is not installed or bundled; the bundled ones are in fonts/bundled"
                                % (page.get("lines", {}).get(key, page["line"]), page[key]))
        rects, warnings = panel_rects(page)
        entry = {"page": page["id"], "size": page["size"], "panels": [], "warnings": list(warnings)}
        for row in page["rows"]:
            for cell in row["panels"]:
                block = page["panels"][cell["id"]]
                path = _source(spec, block["src"])
                if path not in sizes:
                    if not os.path.isfile(path):
                        raise SpecError("line %d: source image %s not found" % (block.get("src_line", block["line"]), path))
                    try:
                        with Image.open(path) as image:
                            sizes[path] = image.size
                    except (OSError, ValueError) as error:
                        raise SpecError("line %d: %s cannot be read as an image (%s)" % (block.get("src_line", block["line"]), path, error))
                rect = rects[cell["id"]]
                crop_line = block.get("crop_line", block["line"])
                try:
                    crop, notes = fit_crop(block["crop"], sizes[path], (rect[2] - rect[0], rect[3] - rect[1]))
                except SpecError as error:
                    raise SpecError("line %d: panel %s: %s" % (crop_line, cell["id"], error))
                notes = [("%s (line %d)" % (note, crop_line)) if "outside" in note else note for note in notes]
                mapping = Mapping(crop, rect)
                notes = list(notes)
                if mapping.scale > UPSCALE_WARN:
                    notes.append("upscale %.2fx (above %.1fx): the panel will look soft; a larger crop or a smaller "
                                 "panel helps" % (mapping.scale, UPSCALE_WARN))
                for keep in block["keep"]:
                    inside = [max(keep[0], crop[0]), max(keep[1], crop[1]), min(keep[2], crop[2]), min(keep[3], crop[3])]
                    if inside[2] <= inside[0] or inside[3] <= inside[1]:
                        notes.append("keep zone %s is outside the crop" % _short(keep))
                width_px, height_px = sizes[path]
                seen = [max(0.0, block["crop"][0]), max(0.0, block["crop"][1]),
                        min(float(width_px), block["crop"][2]), min(float(height_px), block["crop"][3])]
                for element in block["elements"]:
                    tail = element.get("tail")
                    if isinstance(tail, list) and not (seen[0] <= tail[0] <= seen[2] and seen[1] <= tail[1] <= seen[3]):
                        raise SpecError("line %d: the tail target %s of %r is outside the crop %s of panel %s; for a "
                                        "speaker outside the panel use tail: offscreen-up, -down, -left or -right"
                                        % (element.get("line", block["line"]), _short(tail), element["text"],
                                           _short(seen), cell["id"]))
                    font = element["options"].get("font")
                    if font and not (os.path.isfile(font) or font in list_fonts()):
                        raise SpecError("line %d: font %r is not installed or bundled" % (element.get("line", block["line"]), font))
                panel = {"panel": cell["id"], "rect": rect, "src": block["src"], "path": path,
                         "source_size": list(sizes[path]), "crop": block["crop"], "crop_used": [round(v, 1) for v in crop],
                         "upscale": round(mapping.scale, 3), "elements": len(block["elements"]), "warnings": notes}
                entry["panels"].append(panel)
                entry["warnings"] += ["page %s panel %s: %s" % (page["id"], cell["id"], note) for note in notes]
        result["pages"].append(entry)
        result["warnings"] += entry["warnings"]
    return result


# ---------------------------------------------------------------- the look of each text

def _seed(*parts):
    # type: (*object) -> int
    """A seed from the text and its place: the same spec draws the same pixels."""
    return zlib.crc32("|".join(str(p) for p in parts).encode("utf-8")) & 0x7FFFFFFF


def _style(font, seed, uppercase, mood="calm", shape="oval"):
    # type: (str, int, bool, str, str) -> Style
    return Style(font=font, caption_font=font, sfx_font=font, uppercase=uppercase, seed=seed, sfx_seed=seed,
                 caption_bubble=shape, caption_tail="none", caption_mood=mood, bubble_mood=mood, caption_colors="custom",
                 stroke_width=0.0, shadow=0.0, jitter=0.12)


class Sprite(object):
    """A text ready to place: its fill mask (where it is solid), what to paste, and the bubble's middle."""

    def __init__(self, kind, image, mask, center, size, font, lines_text):
        # type: (str, Image.Image, np.ndarray, Tuple[float, float], int, str, List[str]) -> None
        self.kind = kind
        self.image = image          # RGBA, everything but a bubble's tail
        self.mask = mask            # bool, the area it covers (for keep zones and other texts)
        self.center = center        # where a tail starts, in the sprite
        self.size = size
        self.font = font
        self.lines = lines_text
        self.body = None            # a bubble: (fill L, body color, line color, outline px) to redraw with its tail
        self.notes = []             # what was said about its letters (a font standing in, boxes, right-to-left)

    @property
    def width(self):
        # type: () -> int
        return self.image.width

    @property
    def height(self):
        # type: () -> int
        return self.image.height


def _letters(text):
    # type: (str) -> str
    """The characters of a text that are drawn from a font: without the marks drawn as shapes,
    the markup (*, |, [N]) and spaces."""
    text = SIZE_MARK.sub("", text).replace("<3", "")
    return "".join(c for c in text if c not in SYMBOLS and c not in "*|" and not c.isspace())


def _is_rtl(char):
    # type: (str) -> bool
    return unicodedata.bidirectional(char) in ("R", "AL")


def _covering_font(font, text):
    # type: (str, str) -> Tuple[str, List[str]]
    """The font to draw a text with, and notes. A font without some of its letters gives way to
    the default font, then to the first bundled or installed font (by name) that has them all;
    when none has them, the letters are drawn as empty boxes and the note says so."""
    letters = _letters(text)
    notes = []
    missing = missing_glyphs(font, letters)
    if missing:
        names = sorted(list_fonts())
        stand_in = next((name for name in [DEFAULT_FONT] + names if not missing_glyphs(name, letters)), None)
        if stand_in:
            notes.append("the font %s has no letters for %r in %r: %s was used for this text" % (font, missing, text, stand_in))
            font = stand_in
        else:
            # Some fonts draw nothing at all for a letter they lack: the default one draws a box, so
            # the page itself shows that something is missing.
            notes.append("no font here has letters for %r in %r: %s was used, and draws them as empty boxes"
                         % (missing, text, DEFAULT_FONT))
            font = DEFAULT_FONT
    if any(_is_rtl(char) for char in letters):
        notes.append("%r runs right to left: that is not supported, its letters are drawn left to right%s"
                     % (text, "" if features.check("raqm") else " and Arabic letters are not joined"))
    return font, notes


def _text_lines(lines):
    # type: (List) -> List[str]
    return [" ".join(word for word, _, _, _ in words) for words, _ in lines]


def _balanced(paragraphs, fonts, max_width):
    # type: (List, Tuple, float) -> List
    """Word wrap with lines of even length: as many lines as max_width needs, but no line
    much longer than the others (no lonely last word)."""
    lines = layout(paragraphs, fonts, max_width)
    if len(lines) < 2 or len(paragraphs) > 1:
        return lines
    total = layout(paragraphs, fonts, 1e9)[0][1]

    def badness(trial):
        widths = [w for _, w in trial]
        ragged = (max(widths) - min(widths)) / max(1.0, max(widths))
        # a line that ends on a number or a one- or two-letter word reads badly ("GUILD. 9 / A.M.")
        dangling = sum(1 for words, _ in trial[:-1] if words and (len(words[-1][0].strip(".,!?")) <= 2
                                                              or words[-1][0][:1].isdigit()))
        return ragged + 0.6 * dangling

    best = None
    target = total / len(lines)
    while target <= max_width * 1.001:
        trial = layout(paragraphs, fonts, target)
        if len(trial) <= len(lines):
            score = badness(trial)
            if best is None or score < best[0] - 1e-9:
                best = (score, trial)
        target *= 1.03
    return best[1] if best else lines


def _box_sprite(element, page, panel_w, panel_h, size, variant=0):
    # type: (Dict, Dict, int, int, int, int) -> Sprite
    floor = min_text(page)
    """Narration (caption) and an off-screen speaker (voice): text in a box."""
    kind = element["kind"]
    if kind == "caption":
        font = element["options"].get("font") or page.get("caption_font") or DEFAULT_FONT
        uppercase, fill, line, radius = page.get("caption_uppercase", True), CAPTION_FILL, INK, 0.0
    else:
        font = element["options"].get("font") or page.get("voice_font") or VOICE_FONT
        uppercase, fill, line, radius = page.get("voice_uppercase", False), VOICE_FILL, VOICE_LINE, 0.45
    if element["options"].get("theme") == "dark":
        fill, line = NIGHT, (236, 236, 236)
    font, script_notes = _covering_font(font, element["text"])
    ink = INK if sum(fill) > 384 else (240, 240, 240)
    look = _style(font, _seed(kind, element["text"]), uppercase)
    parsed = _Line(element["text"])
    text = parsed.stacked if parsed.broken else parsed.wrapped
    paragraphs = parse_text(text, uppercase)
    while True:
        fonts = get_fonts(look, size)
        lines = layout(paragraphs, fonts, 1e9) if parsed.broken else _balanced(paragraphs, fonts, panel_w * BOX_WIDTHS[variant])
        block_w, block_h = block_size(lines, size, look)
        if (block_w <= panel_w * 0.8 and block_h <= panel_h * 0.4) or size <= floor:
            break
        size = max(floor, int(size * 0.92))
    pad_x, pad_y = int(round(size * 0.5)), int(round(size * 0.32))
    stroke = max(2, int(round(size * 0.08)))
    box_w, box_h = int(math.ceil(block_w)) + 2 * pad_x, int(math.ceil(block_h)) + 2 * pad_y
    layer = Image.new("RGBA", (box_w, box_h), (0, 0, 0, 0))
    pen = ImageDraw.Draw(layer)
    pen.rounded_rectangle((0, 0, box_w - 1, box_h - 1), radius=int(radius * size), fill=tuple(fill) + (255,),
                          outline=tuple(line) + (255,), width=stroke)
    text_layer = render_block(lines, size, look, Paint(ink))
    layer.alpha_composite(text_layer, (int(round(box_w / 2.0 - text_layer.width / 2.0)),
                                       int(round(box_h / 2.0 - text_layer.height / 2.0))))
    mask = np.asarray(layer.getchannel("A")) > 0
    sprite = Sprite(kind, layer, mask, (box_w / 2.0, box_h / 2.0), size, font, _text_lines(lines))
    sprite.notes = script_notes
    return sprite


def _bubble_sprite(element, page, panel_w, panel_h, size, variant=0):
    # type: (Dict, Dict, int, int, int, int) -> Sprite
    floor = min_text(page)
    """Speech: the core's own bubble drawing (shape, diamond of text) without a tail; the tail
    is drawn on the page, toward its target."""
    options = element["options"]
    font = options.get("font") or page.get("font") or DEFAULT_FONT
    font, script_notes = _covering_font(font, element["text"])
    shape = options.get("shape", "oval")
    dark = options.get("theme") == "dark"
    uppercase = page.get("uppercase", True)
    style = _style(font, _seed("bubble", element["text"]), uppercase, shape=shape)
    tail = element.get("tail")
    if isinstance(tail, str):
        # An off-screen speaker: the core's own short tail toward that edge, part of the
        # bubble's shape, so the place it takes counts when the bubble is placed.
        style.caption_tail = OFFSCREEN_TAILS[tail]
    look = _fill_look(style, "caption")
    parsed = _Line(element["text"])
    if parsed.broken:
        paragraphs = parse_text(parsed.stacked, uppercase)
        while True:
            lines = layout(paragraphs, get_fonts(look, size), 1e9)
            block_w, block_h = block_size(lines, size, look)
            if (block_w <= panel_w * 0.62 and block_h <= panel_h * 0.4) or size <= floor:
                break
            size = max(floor, int(size * 0.92))
        fill_mask, outline, bx, by = _balloon_shape(lines, size, look, style)
    else:
        paragraphs = parse_text(parsed.wrapped, uppercase)
        wanted, room = size, 1.0
        for _ in range(8):
            # The core shrinks a bubble that is large for its picture: here the floor comes first, so
            # it is given more room until it keeps a size above the floor.
            lines, size, fill_mask, outline, bx, by = _drawn_bubble(paragraphs, look, style, wanted, panel_w * room,
                                                                    panel_h * room, tall=variant == 1)
            if size >= floor:
                break
            room *= 1.3
    body = NIGHT if dark else PAPER
    line = (236, 236, 236) if dark else INK
    ink = (245, 245, 245) if dark else INK
    layer = Image.alpha_composite(_solid(line, outline), _solid(body, fill_mask))
    text_layer = render_block(lines, size, look, Paint(ink))
    layer.alpha_composite(text_layer, (int(round(bx - text_layer.width / 2.0)), int(round(by - text_layer.height / 2.0))))
    mask = (np.asarray(outline) > 0) | (np.asarray(fill_mask) > 0)
    sprite = Sprite("bubble", layer, mask, (float(bx), float(by)), size, font, _text_lines(lines))
    sprite.body = (body, line, max(2, int(round(size * 0.09))), shape)
    sprite.text_layer = text_layer
    sprite.text_at = (int(round(bx - text_layer.width / 2.0)), int(round(by - text_layer.height / 2.0)))
    sprite.fill_mask = fill_mask
    sprite.notes = script_notes
    return sprite


def _wrap(text, font, width):
    # type: (str, object, float) -> List[str]
    """Greedy word wrap by pixel width; "|" breaks a line by hand. A word longer than the width
    stands on a line of its own."""
    lines = []
    for part in text.split("|"):
        current = ""
        for word in part.split():
            trial = (current + " " + word).strip()
            if current and font.getlength(trial) > width:
                lines.append(current)
                current = word
            else:
                current = trial
        lines.append(current)
    return lines


def _card_sprite(element, page, panel_w, panel_h, size, variant=0):
    # type: (Dict, Dict, int, int, int, int) -> Sprite
    """An application form: a parchment card with a double brown border, a printed header over a
    rule, and fields: printed labels in a column, values in blue-black ink as if written in by hand,
    each on a faint line and wrapped inside the card."""
    floor = min_text(page)
    fields = element["fields"]
    label_name = element["options"].get("font") or page.get("card_font") or page.get("font") or DEFAULT_FONT
    value_name = page.get("card_value_font") or CARD_VALUE_FONT
    label_name, notes = _covering_font(label_name, element["text"] + " " + " ".join(f["label"] for f in fields))
    value_name, more = _covering_font(value_name, " ".join(f["value"] for f in fields))
    notes = notes + more
    target = panel_w * CARD_WIDTHS[variant]
    while True:
        label_font = load_font(label_name, size)
        head_font = load_font(label_name, int(round(size * 1.3)))
        value_font = load_font(value_name, int(round(size * 1.12)))
        pad, gap = int(round(size * 0.75)), int(round(size * 0.45))
        label_w = int(math.ceil(max([label_font.getlength(f["label"] + ":") for f in fields] or [0])))
        value_w = max(size * 4.0, target - 2 * pad - label_w - gap)
        rows = [(f, _wrap(f["value"], value_font, value_w) if f["value"] else [""]) for f in fields]
        head_lines = _wrap(element["text"], head_font, label_w + gap + value_w)
        widest = max([label_w + gap + max(value_font.getlength(t) for t in lines) for _, lines in rows]
                     + [head_font.getlength(t) for t in head_lines] + [size * 4.0])
        head_a, head_d = head_font.getmetrics()
        val_a, val_d = value_font.getmetrics()
        lab_a, lab_d = label_font.getmetrics()
        head_h = len(head_lines) * (head_a + head_d)
        line_h = max(val_a + val_d, lab_a + lab_d) + int(round(size * 0.12))
        body_h = sum(len(lines) * line_h + int(round(size * 0.35)) for _, lines in rows)
        card_w = int(math.ceil(widest)) + 2 * pad
        card_h = pad + head_h + int(round(size * 0.7)) + body_h + pad - int(round(size * 0.2))
        if (card_w <= panel_w * 0.9 and card_h <= panel_h * 0.9) or size <= floor:
            break
        size = max(floor, int(size * 0.92))
    layer = Image.new("RGBA", (card_w, card_h), (0, 0, 0, 0))
    pen = ImageDraw.Draw(layer)
    edge = max(2, int(round(size * 0.1)))
    pen.rectangle((0, 0, card_w - 1, card_h - 1), fill=CARD_PAPER + (255,), outline=CARD_EDGE + (255,), width=edge)
    inner = edge + max(2, int(round(size * 0.12)))
    pen.rectangle((inner, inner, card_w - 1 - inner, card_h - 1 - inner), outline=CARD_EDGE + (255,),
                  width=max(1, edge // 2))
    y = pad
    for text in head_lines:
        pen.text((card_w / 2.0, y + head_a), text, font=head_font, fill=CARD_LABEL, anchor="ms")
        y += head_a + head_d
    rule_y = y + int(round(size * 0.3))
    pen.line((pad, rule_y, card_w - pad, rule_y), fill=CARD_EDGE, width=max(1, edge // 2))
    y = rule_y + int(round(size * 0.4))
    base = max(lab_a, val_a)
    for field, lines in rows:
        pen.text((pad, y + base), field["label"] + ":", font=label_font, fill=CARD_LABEL, anchor="ls")
        for index, text in enumerate(lines):
            line_y = y + index * line_h + base
            pen.line((pad + label_w + gap, line_y + max(2, int(size * 0.14)), card_w - pad, line_y + max(2, int(size * 0.14))),
                     fill=CARD_RULE, width=1)
            pen.text((pad + label_w + gap, line_y), text, font=value_font, fill=CARD_VALUE, anchor="ls")
        y += len(lines) * line_h + int(round(size * 0.35))
    mask = np.asarray(layer.getchannel("A")) > 0
    shown = [element["text"]] + ["%s: %s" % (f["label"], " / ".join(lines)) for f, lines in rows]
    sprite = Sprite("card", layer, mask, (card_w / 2.0, card_h / 2.0), size, label_name, shown)
    sprite.notes = notes
    return sprite


def _sfx_sprite(element, page, panel_w, panel_h, size):
    # type: (Dict, Dict, int, int, int) -> Sprite
    floor = min_text(page)
    font = element["options"].get("font") or page.get("sfx_font") or "Bangers"
    font, script_notes = _covering_font(font, element["text"])
    seed = _seed("sfx", element["text"])
    style = Style(font=font, sfx_font=font, uppercase=True, seed=seed, sfx_seed=seed, sfx_tilt=12.0)
    look = _voice_look(style, "sfx")
    wanted, room = size, 1.0
    for _ in range(8):
        layer, _, size = _sfx_layer(element["text"], wanted, look, style, None, random.Random(seed), seed,
                                    panel_w * room, panel_h * room)
        if size >= floor:
            break
        room *= 1.3
    if layer is None:
        layer = Image.new("RGBA", (8, 8), (0, 0, 0, 0))
    mask = np.asarray(layer.getchannel("A")) > 24
    sprite = Sprite("sfx", layer, mask, (layer.width / 2.0, layer.height / 2.0), size, font, [element["text"]])
    sprite.notes = script_notes
    return sprite


def _variants(element):
    # type: (Dict) -> range
    """The shapes a text may take: a box wraps at BOX_WIDTHS, a bubble is wide or tall (a line
    broken by hand keeps its breaks: one shape), an effect has one."""
    if element["kind"] == "sfx" or _Line(element["text"]).broken:
        return range(1)
    if element["kind"] == "card":
        return range(len(CARD_WIDTHS))
    return range(2) if element["kind"] == "bubble" else range(len(BOX_WIDTHS))


def _sprite(element, page, panel_w, panel_h, size, variant=0):
    # type: (Dict, Dict, int, int, int, int) -> Sprite
    if element["kind"] == "bubble":
        return _bubble_sprite(element, page, panel_w, panel_h, size, variant)
    if element["kind"] == "sfx":
        return _sfx_sprite(element, page, panel_w, panel_h, size)
    if element["kind"] == "card":
        return _card_sprite(element, page, panel_w, panel_h, size, variant)
    return _box_sprite(element, page, panel_w, panel_h, size, variant)


def min_text(page):
    # type: (Dict) -> int
    """The smallest font size any text of the page is drawn at: min_text_px, or MIN_TEXT scaled
    to the page's width."""
    if page.get("min_text_px"):
        return int(round(page["min_text_px"]))
    return max(4, int(round(MIN_TEXT * page["size"][0] / float(MIN_TEXT_WIDTH))))


def _start_size(element, page):
    # type: (Dict, Dict) -> int
    height = page["size"][1]
    parsed = _Line(element["text"])
    if "size" in element["options"]:
        return int(element["options"]["size"])
    if parsed.size is not None:
        return max(8, int(round(parsed.size / 100.0 * height)))
    if element["kind"] == "bubble":
        return max(10, int(round(page.get("text_size") or BUBBLE_SIZE * height)))
    if element["kind"] == "sfx":
        return max(12, int(round(SFX_SIZE * height)))
    return max(10, int(round(page.get("box_size") or BOX_SIZE * height)))


# ---------------------------------------------------------------- specs opened in the editor

def tree_from_rects(rects):
    # type: (Dict[str, List[int]]) -> Dict
    """The layout tree of the editor for panel rectangles: the page is cut across where no panel
    is in the way (rows), else down (columns), and each part again. Each part's size is its
    length in pixels, so layout_rects gives the same rectangles back. SpecError for a grid that
    cannot be cut this way."""
    ids = list(rects)
    if len(ids) == 1:
        return {"panel": ids[0]}
    for axis, (lo, hi) in (("rows", (1, 3)), ("cols", (0, 2))):
        ordered = sorted(ids, key=lambda key: rects[key][lo])
        groups, reach = [], None
        for key in ordered:
            if reach is not None and rects[key][lo] >= reach:
                groups.append([])
            if not groups:
                groups.append([])
            groups[-1].append(key)
            reach = max(reach or rects[key][hi], rects[key][hi])
        if len(groups) > 1:
            sizes = [max(rects[k][hi] for k in group) - min(rects[k][lo] for k in group) for group in groups]
            return {"split": axis, "sizes": [float(v) for v in sizes],
                    "children": [tree_from_rects(dict((k, rects[k]) for k in group)) for group in groups]}
    raise SpecError("the panels %s cannot be cut apart by straight lines across the page" % ", ".join(ids))


SPEC_SHAPES = ("oval", "box", "cloud", "burst", "thought", "wavy", "jagged", "drip", "torn", "message", "soft", "label")
OFFSCREEN_SIDES = {"offscreen-up": "up", "offscreen-down": "down", "offscreen-left": "left", "offscreen-right": "right"}


def _box_in(rect, share_w, share_h, step):
    # type: (List[int], float, float, int) -> List[float]
    """A starting box in a panel, a little lower for each text, until the engine places it."""
    w, h = (rect[2] - rect[0]) * share_w, (rect[3] - rect[1]) * share_h
    cx = (rect[0] + rect[2]) / 2.0
    cy = rect[1] + (rect[3] - rect[1]) * min(0.85, 0.25 + 0.15 * step)
    return [round(cx - w / 2.0, 1), round(cy - h / 2.0, 1), round(cx + w / 2.0, 1), round(cy + h / 2.0, 1)]


def _rect_shape(box):
    # type: (List[float]) -> Dict
    x0, y0, x1, y1 = [round(float(v), 1) for v in box]
    return {"type": "polygon", "points": [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]}


def _area_text(text):
    # type: (str) -> str
    """A spec's text as an area of the editor holds it: "|" breaks become real line breaks, and a
    size mark ("[6]") goes into the area's "text_size" instead (see spec_to_editor)."""
    return _Line(text).stacked


def spec_to_editor(spec_path, page_id=None):
    # type: (str, Optional[str]) -> Dict
    """One page of a spec file as the editor keeps a page: its paper, the layout tree, each
    panel's source image (an absolute path) with the view that shows its crop, and its texts as
    areas for the placement engine ("auto"): bubbles with their tails, voice boxes, narration,
    forms and effects; keep zones as areas kept clear. Coordinates are page pixels."""
    spec = load_spec(spec_path)
    pages = spec["pages"]
    page = next((p for p in pages if page_id is None or p["id"] == str(page_id)), None)
    if page is None:
        raise SpecError("the spec has no PAGE %s" % page_id)
    laid = next(entry for entry, p in zip(plan(spec)["pages"], pages) if p is page)
    rects, _ = panel_rects(page)
    regions, panels = [], {}
    count = [0]

    def ident():
        count[0] += 1
        return "s%d" % count[0]

    for entry in laid["panels"]:
        key, rect = entry["panel"], entry["rect"]
        block = page["panels"][key]
        mapping = Mapping(entry["crop_used"], rect)
        size = tuple(entry["source_size"])
        panels[key] = {"path": os.path.abspath(entry["path"]), "width": size[0], "height": size[1],
                       "name": os.path.basename(entry["path"]),
                       "view": crop_view(size, (rect[2] - rect[0], rect[3] - rect[1]), block["crop"])}
        for zone in block["keep"]:
            regions.append({"id": ident(), "kind": "keepout", "text": "", "fill": "none",
                            "shapes": [_rect_shape(mapping.box(zone))]})
        for step, element in enumerate(block["elements"]):
            kind, options = element["kind"], element.get("options") or {}
            before = len(regions)
            if kind == "bubble":
                box = _box_in(rect, 0.34, 0.18, step)
                tail = element.get("tail")
                template = {"shape": options.get("shape") if options.get("shape") in SPEC_SHAPES else "oval",
                            "tail": "none", "box": box}
                if isinstance(tail, list):
                    template["tail"] = "down"
                    template["tip"] = [round(v, 1) for v in mapping.point(tail[0], tail[1])]
                elif tail in OFFSCREEN_SIDES:
                    template["tail"] = OFFSCREEN_SIDES[tail]
                regions.append({"id": ident(), "kind": "text", "text": _area_text(element["text"]),
                                "offscreen": tail if isinstance(tail, str) and tail in OFFSCREEN_SIDES else None,
                                "fill": "dark" if options.get("theme") == "dark" else "light",
                                "template": template, "shapes": [], "auto": True})
            elif kind == "card":
                text = "\n".join([element["text"]] + ["%s: %s" % (f["label"], f["value"]) for f in element.get("fields", [])])
                regions.append({"id": ident(), "kind": "card", "text": text, "fill": "none", "auto": True,
                                "shapes": [_rect_shape(_box_in(rect, 0.4, 0.4, step))]})
            else:
                region_kind = {"caption": "narration", "voice": "voice", "sfx": "sfx"}[kind]
                regions.append({"id": ident(), "kind": region_kind, "text": _area_text(element["text"]), "fill": "none", "auto": True,
                                "shapes": [_rect_shape(_box_in(rect, 0.4, 0.12, step))]})
            if element.get("anchor") and len(regions) > before:
                regions[-1]["anchor"] = element["anchor"]  # the spec's hint where it goes, for the engine
            size = _Line(element["text"]).size if kind != "card" else None
            if size is not None and len(regions) > before:
                regions[-1]["text_size"] = size  # a "[6]" size mark, for the engine
    name = os.path.splitext(os.path.basename(spec_path))[0]
    folder = os.path.basename(os.path.dirname(os.path.abspath(spec_path)))
    if folder.lower() in ("specs", "spec", "pages"):
        folder = os.path.basename(os.path.dirname(os.path.dirname(os.path.abspath(spec_path))))
    digits = re.findall(r"\d+", page["id"]) or re.findall(r"\d+", name) or ["1"]
    prefix = re.sub(r"[\d_\-\s]+$", "", page["id"]) if not page["id"].isdigit() else ""
    return {"size": list(page["size"]), "margin": page.get("margin", MARGIN), "gutter": page.get("gutter", GUTTER),
            "border": page.get("border", BORDER), "background": page.get("background", BACKGROUND),
            "layout": tree_from_rects(rects), "panels": panels, "regions": regions,
            "project": folder + ("-" + prefix if prefix else ""), "number": int(digits[-1]),
            "font": page.get("font"), "warnings": laid["warnings"]}


def spec_pages(folder):
    # type: (str) -> List[Dict]
    """The spec files of a folder and the pages in each: [{path, file, page, error}], by file name."""
    found = []
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if not name.lower().endswith(".txt") or not os.path.isfile(path):
            continue
        try:
            spec = load_spec(path)
            for page in spec["pages"]:
                found.append({"path": path, "file": name, "page": page["id"], "error": None})
        except SpecError as error:
            found.append({"path": path, "file": name, "page": None, "error": str(error)})
    return found


# ---------------------------------------------------------------- boxes drawn in the editor

def card_parts(text):
    # type: (str) -> Tuple[str, List[Dict]]
    """A form typed in the editor: the first line is its header, each next line "LABEL: value"
    (a line without a colon is a label with nothing written in)."""
    lines = [line.strip() for line in (text or "").replace("\r", "").split("\n") if line.strip()]
    fields = []
    for line in lines[1:]:
        label, colon, value = line.partition(":")
        fields.append({"label": label.strip(), "value": value.strip() if colon else ""})
    return (lines[0] if lines else ""), fields


def _editor_page(box_h):
    # type: (int) -> Dict
    return {"size": [1, max(64, box_h)], "min_text_px": 6}


def box_sprite(kind, text, box_w, box_h, size):
    # type: (str, str, int, int, int) -> Sprite
    """A voice box or a form drawn by the editor, at a font size, wrapped to a box of box_w."""
    page = _editor_page(box_h)
    if kind == "card":
        header, fields = card_parts(text)
        element = {"kind": "card", "text": header, "fields": fields, "options": {}}
        return _card_sprite(element, page, box_w / CARD_WIDTHS[0], 1e6, size)
    element = {"kind": "caption" if kind == "narration" else "voice", "text": text or " ", "options": {}}
    return _box_sprite(element, page, 2.0 * max(8.0, box_w - size), 1e6, size)


def box_size(kind, text, box_w, box_h):
    # type: (str, str, int, int) -> int
    """The largest font size at which a voice box or a form fits a box (a search between the
    smallest size and the box's height)."""
    def fits(size):
        sprite = box_sprite(kind, text, box_w, box_h, size)
        return sprite.width <= box_w + 1 and sprite.height <= box_h + 1

    low, high = 6, max(7, int(box_h))
    if not fits(low):
        return low
    while high - low > 1:
        middle = (low + high) // 2
        if fits(middle):
            low = middle
        else:
            high = middle
    return low


def place_panel(page_image, rect, elements, keep, settings=None, border=BORDER):
    # type: (Image.Image, List[int], List[Dict], List[List[float]], Optional[Dict], int) -> Dict
    """Run the placement engine on one panel of a page built in the editor, without drawing it.

    elements: {"kind": "bubble" | "voice" | "card" | "sfx", "text", "tail" ([x, y] in page pixels,
    "offscreen-up" and so on, or None), "fields" (a card), "options"}, in reading order. keep:
    boxes in page pixels that nothing may cover. Returns {"elements": [{"box", "size", "tail_tip",
    "warnings"}, ...] in the same order, "warnings"}, everything in page pixels."""
    page = {"id": "editor", "size": [page_image.width, page_image.height], "line": 0}
    page.update(settings or {})
    for element in elements:
        element.setdefault("options", {})
        element.setdefault("anchor", None)
        element.setdefault("overlap", False)
        element.setdefault("tail", None)
        if element["kind"] == "card":
            element.setdefault("fields", [])
    corners = [float(v) for v in rect]
    panel = {"panel": "editor", "rect": list(rect), "crop_used": corners, "mapping": Mapping(corners, list(rect)),
             "inset": border + max(2, int(INSET * page_image.height))}
    entry = {"elements": [], "warnings": []}
    _render_panel(page, panel, {"keep": [list(map(float, zone)) for zone in keep], "elements": elements},
                  page_image, entry)
    return entry


# ---------------------------------------------------------------- placement

def _integral(array):
    # type: (np.ndarray) -> np.ndarray
    return np.pad(array.astype(np.float64).cumsum(axis=0).cumsum(axis=1), ((1, 0), (1, 0)))


def _box_sums(table, w, h):
    # type: (np.ndarray, int, int) -> np.ndarray
    """Sum of every w x h box: result[y, x] for the box with its top-left corner at (x, y)."""
    return table[h:, w:] - table[:-h, w:] - table[h:, :-w] + table[:-h, :-w]


def _energy(panel_image):
    # type: (Image.Image) -> np.ndarray
    """How busy the picture is at every pixel: text is better on calm areas."""
    gray = np.asarray(panel_image.convert("L"), dtype=np.float32)
    grad = np.abs(np.diff(gray, axis=0, append=gray[-1:])) + np.abs(np.diff(gray, axis=1, append=gray[:, -1:]))
    return ndi.uniform_filter(grad, size=9)


def _tail_tip(element, mapping, rect, center):
    # type: (Dict, Mapping, List[int], Tuple[float, float]) -> Optional[Tuple[float, float]]
    """Where a tail points, in page pixels: a point of the source mapped through the crop, or a
    point just past the panel's edge toward an off-screen speaker."""
    tail = element.get("tail")
    if tail is None:
        return None
    if isinstance(tail, str):
        dx, dy = OFFSCREEN[tail]
        cx, cy = center
        reach = 400.0
        x = cx + dx * reach
        y = cy + dy * reach
        return (min(max(x, rect[0] - 2.0), rect[2] + 2.0), min(max(y, rect[1] - 2.0), rect[3] + 2.0))
    return mapping.point(tail[0], tail[1])


def _place(sprite, element, panel, keep, taken, energy, order, page_h, order_top=None):
    # type: (Sprite, Dict, Dict, np.ndarray, np.ndarray, np.ndarray, int, int) -> Optional[Tuple[int, int, float]]
    """The best top-left corner (x, y) for a sprite in its panel, in panel pixels, or None when
    every place covers a keep zone or another text. The third value is the cost."""
    rect = panel["rect"]
    panel_w, panel_h = rect[2] - rect[0], rect[3] - rect[1]
    inset = panel["inset"]
    w, h = sprite.width, sprite.height
    if element["overlap"]:
        lo_x, lo_y, hi_x, hi_y = 0, 0, panel_w - w, panel_h - h
    else:
        lo_x, lo_y, hi_x, hi_y = inset, inset, panel_w - inset - w, panel_h - inset - h
    if order_top is not None:
        # reading order: a text sits above an earlier one when its middle is higher than that text's top;
        # its middle reaches at least the top of the lowest-starting earlier text
        lo_y = max(lo_y, int(math.ceil(order_top - h / 2.0)))
    if hi_x < lo_x or hi_y < lo_y:
        return None
    step = max(4, int(min(w, h) / 10))
    xs = np.arange(lo_x, hi_x + 1, step)
    ys = np.arange(lo_y, hi_y + 1, step)
    if xs[-1] != hi_x:
        xs = np.append(xs, hi_x)
    if ys[-1] != hi_y:
        ys = np.append(ys, hi_y)
    keep_box = _box_sums(_integral(keep), w, h)[np.ix_(ys, xs)]
    taken_box = _box_sums(_integral(taken), w, h)[np.ix_(ys, xs)]
    calm = _box_sums(_integral(energy), w, h)[np.ix_(ys, xs)] / float(w * h)
    calm = calm / max(1e-6, float(energy.mean()) * 2.0)
    gx, gy = np.meshgrid(xs + w / 2.0, ys + h / 2.0)
    diag = math.hypot(panel_w, panel_h)
    tail = element.get("tail")
    pointed = isinstance(tail, list)
    cost = (BUBBLE_CALM if pointed else 1.0) * np.minimum(calm, 3.0)
    anchor = element.get("anchor")
    if anchor:
        fx, fy = ANCHORS[anchor]
        ax = lo_x + fx * (hi_x - lo_x) + w / 2.0
        ay = lo_y + fy * (hi_y - lo_y) + h / 2.0
        cost = cost + (BUBBLE_ANCHOR if pointed else 8.0) * np.hypot(gx - ax, gy - ay) / diag
    else:
        # reading order: the first text of a panel near its top left, the next ones after it
        cost = cost + 0.8 * (gy / panel_h + 0.5 * gx / panel_w) * (1.0 if order == 0 else 0.4)
        if element["kind"] in ("caption", "voice", "card"):
            corner = np.minimum(np.minimum(gx - w / 2.0, panel_w - gx - w / 2.0), np.minimum(gy - h / 2.0, panel_h - gy - h / 2.0))
            cost = cost + 1.2 * corner / diag
    if pointed:
        tx, ty = panel["mapping"].point(tail[0], tail[1])
        tx, ty = tx - rect[0], ty - rect[1]
        # a short tail: the gap from the bubble's box to the speaker, against the panel's shorter side;
        # past TAIL_LIMIT a place is tried only when nothing nearer is clear
        gap = np.hypot(np.maximum(np.abs(gx - tx) - w / 2.0, 0), np.maximum(np.abs(gy - ty) - h / 2.0, 0))
        short = float(min(panel_w, panel_h))
        cost = cost + TAIL_COST * gap / short
        cost = cost + np.where(gap > TAIL_LIMIT * short, LONG_TAIL_COST, 0.0)
        cost = cost + np.where((np.abs(gx - tx) < w / 2.0) & (np.abs(gy - ty) < h / 2.0), 50.0, 0.0)
    elif isinstance(tail, str):
        dx, dy = OFFSCREEN[tail]
        edge = np.where(dy < 0, gy - h / 2.0, np.where(dy > 0, panel_h - gy - h / 2.0,
                                                       np.where(dx < 0, gx - w / 2.0, panel_w - gx - w / 2.0)))
        cost = cost + 1.5 * edge / diag
    order_idx = np.argsort(cost, axis=None, kind="stable")
    checked = 0
    for flat in order_idx:
        iy, ix = divmod(int(flat), len(xs))
        x, y = int(xs[ix]), int(ys[iy])
        if keep_box[iy, ix] > 0 or taken_box[iy, ix] > 0:
            # the box touches something: the text's own shape decides (an oval's corners are free);
            # past SEARCH_LIMIT such checks only places whose whole box is clear are still taken
            checked += 1
            if checked > SEARCH_LIMIT:
                continue
            if (keep[y:y + h, x:x + w] & sprite.mask).any() or (taken[y:y + h, x:x + w] & sprite.mask).any():
                continue
        return x, y, float(cost[iy, ix])
    return None


def _fallback(sprite, element, panel, keep, taken):
    # type: (Sprite, Dict, Dict, np.ndarray, np.ndarray) -> Tuple[int, int, str, int]
    """Nothing is clear: the place that covers the least of the keep zones (other texts count
    more), and what it covers."""
    rect = panel["rect"]
    panel_w, panel_h = rect[2] - rect[0], rect[3] - rect[1]
    inset = 0 if element["overlap"] else panel["inset"]
    w, h = sprite.width, sprite.height
    hi_x, hi_y = max(inset, panel_w - inset - w), max(inset, panel_h - inset - h)
    step = max(4, int(min(w, h) / 10))
    best = None
    for y in range(inset, hi_y + 1, step):
        for x in range(inset, hi_x + 1, step):
            region = sprite.mask[:max(0, min(h, panel_h - y)), :max(0, min(w, panel_w - x))]
            over_keep = int((keep[y:y + region.shape[0], x:x + region.shape[1]] & region).sum())
            over_text = int((taken[y:y + region.shape[0], x:x + region.shape[1]] & region).sum())
            score = over_keep + TEXT_OVERLAP_COST * over_text
            if best is None or score < best[0]:
                best = (score, x, y, over_keep, over_text)
    _, x, y, over_keep, over_text = best
    what = []
    if over_keep:
        what.append("placed where it covers the least")  # which zones, and how much, is said for every text
    if over_text:
        what.append("overlaps another text by %d px" % over_text)
    return x, y, " and ".join(what) or "placed outside its preferred area", best[0]


# ---------------------------------------------------------------- drawing

def _tail_masks(sprite, at, tip, panel_size):
    # type: (Sprite, Tuple[int, int], Tuple[float, float], Tuple[int, int]) -> Image.Image
    """The tail of a bubble as an L mask the size of the panel: a wedge from inside the bubble
    toward the tip, stopping short of it."""
    canvas = Image.new("L", panel_size, 0)
    cx, cy = at[0] + sprite.center[0], at[1] + sprite.center[1]
    dx, dy = tip[0] - cx, tip[1] - cy
    length = math.hypot(dx, dy)
    if length < 1:
        return canvas
    ux, uy = dx / length, dy / length
    gap = TAIL_GAP * sprite.size
    end = (tip[0] - ux * gap, tip[1] - uy * gap)
    half = TAIL_BASE * sprite.size
    start = (cx + ux * 0.25 * min(sprite.width, sprite.height), cy + uy * 0.25 * min(sprite.width, sprite.height))
    scale = 4
    big = Image.new("L", (panel_size[0] * scale, panel_size[1] * scale), 0)
    points = [(start[0] - uy * half, start[1] + ux * half), (start[0] + uy * half, start[1] - ux * half), end]
    ImageDraw.Draw(big).polygon([(x * scale, y * scale) for x, y in points], fill=255)
    return big.resize(panel_size, Image.LANCZOS)


def _draw_bubble(panel_image, sprite, at, tip):
    # type: (Image.Image, Sprite, Tuple[int, int], Optional[Tuple[float, float]]) -> Image.Image
    """A bubble with its tail: the fill and the tail are one shape, outlined together."""
    body, line, stroke, shape = sprite.body
    size = panel_image.size
    fill = Image.new("L", size, 0)
    fill.paste(sprite.fill_mask, at)
    if tip is not None:
        fill = Image.fromarray(np.maximum(np.asarray(fill), np.asarray(_tail_masks(sprite, at, tip, size))))
    outline = Image.new("L", size, 0) if shape == "soft" else fill.filter(ImageFilter.MaxFilter(2 * min(stroke, 15) + 1))
    out = Image.alpha_composite(panel_image, _solid(line, outline))
    out = Image.alpha_composite(out, _solid(body, fill))
    out.alpha_composite(sprite.text_layer, (at[0] + sprite.text_at[0], at[1] + sprite.text_at[1]))
    return out


def _render_panel(page, panel, block, source, report):
    # type: (Dict, Dict, Dict, Image.Image, Dict) -> Image.Image
    rect = panel["rect"]
    panel_w, panel_h = rect[2] - rect[0], rect[3] - rect[1]
    crop = panel["crop_used"]
    picture = source.convert("RGB").resize((panel_w, panel_h), Image.LANCZOS, box=tuple(crop))
    mapping = panel["mapping"]
    keep = np.zeros((panel_h, panel_w), dtype=bool)
    zones = []  # (the zone in source pixels, its mask on the panel): every text is checked against each
    for zone in block["keep"]:
        x0, y0, x1, y1 = mapping.box(zone)
        x0, y0 = int(math.floor(x0 - rect[0])), int(math.floor(y0 - rect[1]))
        x1, y1 = int(math.ceil(x1 - rect[0])), int(math.ceil(y1 - rect[1]))
        one = np.zeros_like(keep)
        one[max(0, y0):max(0, y1), max(0, x0):max(0, x1)] = True
        keep |= one
        zones.append((zone, one))
    # a tail's own target stays clear too: a bubble never sits on the mouth it comes from
    for element in block["elements"]:
        if isinstance(element.get("tail"), list):
            tx, ty = mapping.point(*element["tail"])
            r = int(0.03 * page["size"][1])
            tx, ty = int(tx - rect[0]), int(ty - rect[1])
            keep[max(0, ty - r):max(0, ty + r), max(0, tx - r):max(0, tx + r)] = True
    energy = _energy(picture)
    taken = np.zeros_like(keep)
    spacing = max(2, int(SPACING * page["size"][1]))
    canvas = picture.convert("RGBA")
    placed = []
    tops = []  # the top of every text placed so far, in panel pixels, for reading order
    for order, element in enumerate(block["elements"]):
        floor = min_text(page)
        start = max(floor, _start_size(element, page))
        found = None
        sprite = None
        best = None
        # every size is tried: a smaller text where it was asked for can beat a larger one far off;
        # none is smaller than the floor
        top = start
        if element["kind"] == "bubble" and isinstance(element.get("tail"), list) and "size" not in element["options"] \
                and _Line(element["text"]).size is None:
            # dialogue with a speaker in the panel: as large as fits near the speaker
            top = int(round(start * BUBBLE_GROW))
        sizes = sorted(set([max(floor, int(round(top * factor))) for factor in (1.0, 0.88, 0.76)]
                           + [max(floor, int(round(start * factor))) for factor in SHRINK]), reverse=True)
        trials = []
        for size in sizes:
            for variant in _variants(element):
                trials.append(_sprite(element, page, panel_w, panel_h, size, variant))
        # Keep zones first, reading order second, text size third: every size and shape is tried in
        # reading order before reading order is given up, and never a keep zone for either.
        order_top = max(tops) if tops else None
        out_of_order = False
        for wanted in ((order_top, None) if order_top is not None else (None,)):
            for trial in trials:
                spot = _place(trial, element, panel, keep, taken, energy, order, page["size"][1], wanted)
                if spot:
                    variant = _variant_of(trial, trials, element)
                    score = spot[2] + SHRINK_COST * (1.0 - trial.size / float(top)) + VARIANT_COST * variant
                    if best is None or score < best[0]:
                        best = (score, trial, spot)
            if best:
                out_of_order = wanted is None and order_top is not None
                break
        notes = list(trials[0].notes)  # what was said about its letters: the same for every size and shape
        if best:
            sprite, found = best[1], best[2]
            x, y, _ = found
        else:
            # nothing is clear: of every size and shape, the one that covers the least
            fallen = min((_fallback(trial, element, panel, keep, taken) + (trial,) for trial in trials),
                         key=lambda item: (item[3], -item[4].size))
            x, y, what, _, sprite = fallen
            region = sprite.mask[:max(0, min(sprite.height, panel_h - y)), :max(0, min(sprite.width, panel_w - x))]
            blocked = int(((keep | taken)[y:y + region.shape[0], x:x + region.shape[1]] & region).sum())
        if not best and blocked:
            notes.append("%r does not fit above the smallest text size (%d px): it needs a clear space of %dx%d px, and "
                         "the best place still has %d px of it taken by keep zones or other texts (%s); drawn at %d px"
                         % (element["text"], floor, sprite.width, sprite.height, blocked, what, sprite.size))
        if sprite.size < min(start, top) * 0.95:
            notes.append("%r shrunk from %d px to %d px to fit" % (element["text"], start, sprite.size))
        if order_top is not None and y + sprite.height / 2.0 < order_top:
            earlier = [e["text"] for e, top in zip(block["elements"][:order], tops) if y + sprite.height / 2.0 < top]
            notes.append("reading order: %r comes after %s in the spec but sits above %s: there is no clear place for it "
                         "lower down, even at %d px" % (element["text"], ", ".join(repr(t) for t in earlier),
                                                        "it" if len(earlier) == 1 else "them", floor))
        tops.append(y)
        region = sprite.mask[:max(0, min(sprite.height, panel_h - y)), :max(0, min(sprite.width, panel_w - x))]
        grown = ndi.binary_dilation(region, iterations=spacing)
        taken[y:y + region.shape[0], x:x + region.shape[1]] |= grown
        tip = None
        if element["kind"] == "bubble" and isinstance(element.get("tail"), list):
            center = (rect[0] + x + sprite.center[0], rect[1] + y + sprite.center[1])
            page_tip = _tail_tip(element, mapping, rect, center)
            tip = (page_tip[0] - rect[0], page_tip[1] - rect[1])
        tail_px = None
        if tip is not None:
            tx, ty = mapping.point(*element["tail"])
            tail_px = _tail_length(sprite, (x, y), (tx - rect[0], ty - rect[1]))
            limit = TAIL_LIMIT * min(panel_w, panel_h)
            if tail_px > limit:
                # how near a bubble could come at all: the free pixel nearest the target, outside keep zones
                free = np.zeros_like(keep)
                inset = panel["inset"]
                free[inset:panel_h - inset, inset:panel_w - inset] = True
                free &= ~keep
                tyi = int(min(max(ty - rect[1], 0), panel_h - 1))
                txi = int(min(max(tx - rect[0], 0), panel_w - 1))
                nearest = int(round(float(ndi.distance_transform_edt(~free)[tyi, txi]))) if free.any() else 0
                notes.append("the tail of %r is %d px long, more than %d px (%d%% of the panel's shorter side); the keep "
                             "zones leave no free pixel nearer its speaker than %d px" % (
                                 element["text"], tail_px, limit, int(TAIL_LIMIT * 100), nearest))
        covered = _keep_covered(sprite, (x, y), zones)
        for zone, pixels in covered:
            notes.append("%s %r covers %d px of keep zone %s" % (element["kind"], element["text"], pixels, _short(zone)))
        placed.append((element, sprite, (x, y), tip, notes, covered, tail_px))
    # draw in reading order; tails are drawn with their bubbles
    for element, sprite, at, tip, notes, covered, tail_px in placed:
        if element["kind"] == "bubble":
            canvas = _draw_bubble(canvas, sprite, at, tip)
        else:
            canvas.alpha_composite(sprite.image, at)
        entry = {"kind": element["kind"], "text": element["text"], "anchor": element.get("anchor"),
                 "box": [rect[0] + at[0], rect[1] + at[1], rect[0] + at[0] + sprite.width, rect[1] + at[1] + sprite.height],
                 "font": sprite.font, "size": sprite.size, "lines": sprite.lines,
                 "keep_covered": [{"zone": zone, "px": pixels} for zone, pixels in covered], "warnings": notes}
        if element["kind"] == "card":
            entry["fields"] = [{"label": f["label"], "value": f["value"]} for f in element["fields"]]
        if element["kind"] == "bubble":
            entry["shape"] = sprite.body[3]
            entry["tail"] = element.get("tail")
            entry["tail_tip"] = [round(tip[0] + rect[0], 1), round(tip[1] + rect[1], 1)] if tip else None
            entry["tail_px"] = tail_px
        report["elements"].append(entry)
        report["warnings"] += notes
    return canvas


def _tail_length(sprite, at, target):
    # type: (Sprite, Tuple[int, int], Tuple[float, float]) -> int
    """How far a tail runs: from the nearest edge of the bubble to its target, in pixels."""
    ys, xs = np.nonzero(sprite.mask)
    if not len(xs):
        return 0
    return int(round(float(np.min(np.hypot(xs + at[0] - target[0], ys + at[1] - target[1])))))


def _variant_of(trial, trials, element):
    # type: (Sprite, List[Sprite], Dict) -> int
    """Which shape of its text a trial is: trials are laid out size by size, every shape at each."""
    return trials.index(trial) % len(_variants(element))


def _keep_covered(sprite, at, zones):
    # type: (Sprite, Tuple[int, int], List) -> List[Tuple[List[float], int]]
    """Which keep zones a placed text covers, and by how many pixels: its own shape, for every
    kind of text (a bubble's tail to a point is not counted: it goes to a mouth on purpose)."""
    x, y = at
    out = []
    for zone, mask in zones:
        region = mask[y:y + sprite.height, x:x + sprite.width]
        shape = sprite.mask[:region.shape[0], :region.shape[1]]
        pixels = int((region & shape).sum())
        if pixels:
            out.append((zone, pixels))
    return out


def _outline_panel(page_image, rect, width, color):
    # type: (Image.Image, List[int], int, Tuple[int, int, int]) -> None
    if width <= 0:
        return
    ImageDraw.Draw(page_image).rectangle((rect[0], rect[1], rect[2] - 1, rect[3] - 1), outline=tuple(color), width=width)


def _render_page(spec, page, layout_page):
    # type: (Dict, Dict, Dict) -> Tuple[Image.Image, Dict]
    width, height = page["size"]
    background = parse_color(page.get("background", BACKGROUND), (255, 255, 255))
    border = page.get("border", BORDER)
    border_color = parse_color(page.get("border_color", BORDER_COLOR), (0, 0, 0))
    image = Image.new("RGB", (width, height), background)
    sources = {}  # type: Dict[str, Image.Image]
    report = {"page": page["id"], "size": [width, height], "panels": [], "warnings": list(layout_page["warnings"])}
    for panel in layout_page["panels"]:
        block = page["panels"][panel["panel"]]
        if panel["path"] not in sources:
            with Image.open(panel["path"]) as opened:
                sources[panel["path"]] = opened.convert("RGB")
        panel["mapping"] = Mapping(panel["crop_used"], panel["rect"])
        panel["inset"] = border + max(2, int(INSET * height))
        entry = {"panel": panel["panel"], "rect": panel["rect"], "src": panel["src"], "crop": panel["crop"],
                 "crop_used": panel["crop_used"], "upscale": panel["upscale"], "elements": [],
                 "warnings": list(panel["warnings"])}
        drawn = _render_panel(page, panel, block, sources[panel["path"]], entry)
        entry["warnings"] = list(dict.fromkeys(entry["warnings"]))
        image.paste(drawn.convert("RGB"), (panel["rect"][0], panel["rect"][1]))
        _outline_panel(image, panel["rect"], border, border_color)
        report["panels"].append(entry)
        report["warnings"] += ["page %s panel %s: %s" % (page["id"], panel["panel"], note)
                               for note in entry["warnings"] if note not in panel["warnings"]]
    for panel in layout_page["panels"]:
        panel.pop("mapping", None)
    return image, report


# ---------------------------------------------------------------- debug grid

def _render_grid(spec, page, layout_page):
    # type: (Dict, Dict, Dict) -> Tuple[Image.Image, Dict[str, Image.Image]]
    """The page with its panels numbered and keep zones shown, and each source with its crops."""
    width, height = page["size"]
    image = Image.new("RGB", (width, height), (235, 235, 235))
    pen = ImageDraw.Draw(image, "RGBA")
    sources = {}  # type: Dict[str, Image.Image]
    font = get_fonts(_style(DEFAULT_FONT, 0, True), max(24, int(0.04 * height)))[0]
    small = get_fonts(_style(DEFAULT_FONT, 0, True), max(14, int(0.014 * height)))[0]
    for panel in layout_page["panels"]:
        block = page["panels"][panel["panel"]]
        rect = panel["rect"]
        if panel["path"] not in sources:
            with Image.open(panel["path"]) as opened:
                sources[panel["path"]] = opened.convert("RGB")
        source = sources[panel["path"]]
        picture = source.resize((rect[2] - rect[0], rect[3] - rect[1]), Image.LANCZOS, box=tuple(panel["crop_used"]))
        image.paste(picture, (rect[0], rect[1]))
        mapping = Mapping(panel["crop_used"], rect)
        for zone in block["keep"]:
            pen.rectangle(tuple(mapping.box(zone)), outline=(230, 30, 30, 255), fill=(230, 30, 30, 60), width=3)
        for element in block["elements"]:
            if isinstance(element.get("tail"), list):
                x, y = mapping.point(*element["tail"])
                pen.ellipse((x - 9, y - 9, x + 9, y + 9), outline=(20, 160, 255, 255), width=4)
        pen.rectangle(tuple(rect), outline=(0, 0, 0, 255), width=4)
        label = "%s  %.2fx" % (panel["panel"], panel["upscale"])
        pen.rectangle((rect[0] + 6, rect[1] + 6, rect[0] + 16 + int(font.getlength(label)), rect[1] + 16 + font.size),
                      fill=(255, 255, 255, 210))
        pen.text((rect[0] + 11, rect[1] + 8), label, font=font, fill=(200, 0, 0) if panel["upscale"] > UPSCALE_WARN else (0, 0, 0))
    crops = {}
    for path, source in sources.items():
        shown = source.copy()
        draw = ImageDraw.Draw(shown, "RGBA")
        for panel in layout_page["panels"]:
            if panel["path"] != path:
                continue
            block = page["panels"][panel["panel"]]
            draw.rectangle(tuple(panel["crop"]), outline=(255, 200, 0, 255), width=3)
            draw.rectangle(tuple(panel["crop_used"]), outline=(0, 200, 255, 255), width=5)
            for zone in block["keep"]:
                draw.rectangle(tuple(zone), outline=(230, 30, 30, 255), fill=(230, 30, 30, 50), width=3)
            draw.text((panel["crop_used"][0] + 10, panel["crop_used"][1] + 6), "panel %s" % panel["panel"], font=small,
                      fill=(0, 200, 255))
        crops[path] = shown
    return image, crops


# ---------------------------------------------------------------- entry points

def compose_page(spec, out_dir=None, grid=False):
    # type: (object, Optional[str], bool) -> Dict
    """Render every page of a spec into out_dir (default: pages/ beside the spec file) and write
    the report there: <spec name>.report.json for a spec file (so the specs of a book share one
    folder), report.json for a spec given as text or a dict. grid: draw the debug pictures too
    (panel numbers, keep zones, crops on the sources). Returns the report."""
    source_path = spec if isinstance(spec, str) and "\n" not in spec and os.path.isfile(spec) else None
    spec = load_spec(spec)
    if out_dir is None:
        out_dir = os.path.join(spec.get("base_dir") or os.getcwd(), "pages")
    if not os.path.isdir(out_dir):
        os.makedirs(out_dir)
    laid = plan(spec)
    report = {"spec": os.path.abspath(source_path) if source_path else None, "out_dir": os.path.abspath(out_dir),
              "pages": [], "warnings": []}
    for page, layout_page in zip(spec["pages"], laid["pages"]):
        name = "page_%s" % (page["id"].zfill(2) if page["id"].isdigit() else page["id"])
        files = []
        if grid:
            image, crops = _render_grid(spec, page, layout_page)
            path = os.path.join(out_dir, name + "_grid.png")
            image.save(path)
            files.append(path)
            for source, shown in crops.items():
                crop_path = os.path.join(out_dir, "%s_%s_crops.png" % (name, os.path.splitext(os.path.basename(source))[0]))
                shown.save(crop_path)
                files.append(crop_path)
        image, entry = _render_page(spec, page, layout_page)
        path = os.path.join(out_dir, name + ".png")
        image.save(path)
        entry["file"] = path
        entry["files"] = [path] + files
        report["pages"].append(entry)
        report["warnings"] += entry["warnings"]
    report["warnings"] = list(dict.fromkeys(report["warnings"]))
    name = "%s.report.json" % os.path.splitext(os.path.basename(source_path))[0] if source_path else "report.json"
    report["report"] = os.path.join(os.path.abspath(out_dir), name)
    with io.open(report["report"], "w", encoding="utf-8") as handle:
        handle.write(json.dumps(report, indent=2, ensure_ascii=False))
    return report


def _print_plan(laid, spec):
    # type: (Dict, Dict) -> None
    for page, entry in zip(spec["pages"], laid["pages"]):
        print("PAGE %s  %dx%d" % (entry["page"], entry["size"][0], entry["size"][1]))
        for panel in entry["panels"]:
            block = page["panels"][panel["panel"]]
            rect = panel["rect"]
            print("  panel %-4s %4dx%-4d at %d,%d  src %s  crop %s -> %s  upscale %.2fx%s"
                  % (panel["panel"], rect[2] - rect[0], rect[3] - rect[1], rect[0], rect[1], panel["src"],
                     _short(panel["crop"]), _short(panel["crop_used"]), panel["upscale"],
                     "  SOFT" if panel["upscale"] > UPSCALE_WARN else ""))
            for element in block["elements"]:
                extra = []
                if element.get("anchor"):
                    extra.append("@ " + element["anchor"])
                if element.get("tail") is not None:
                    tail = element["tail"]
                    extra.append("tail " + (tail if isinstance(tail, str) else _short(tail)))
                for key, value in sorted(element["options"].items()):
                    extra.append("%s=%s" % (key, value))
                if element.get("overlap"):
                    extra.append("overlap")
                print("      %-7s %r  %s" % (element["kind"], element["text"], "  ".join(extra)))
    if laid["warnings"]:
        print("WARNINGS")
        for warning in laid["warnings"]:
            print("  " + warning)
    else:
        print("no warnings")


def main(argv=None):
    # type: (Optional[List[str]]) -> int
    parser = argparse.ArgumentParser(prog="python -m comic_lettering.page",
                                     description="Make comic pages with text from a page description.")
    parser.add_argument("spec", help="the page spec file")
    parser.add_argument("--list", action="store_true", help="dry run: print panels, crops, upscale and warnings")
    parser.add_argument("--grid", action="store_true", help="debug pictures: numbered panels, keep zones, crops on the sources")
    parser.add_argument("--out", help="output folder (default: pages/ beside the spec)")
    args = parser.parse_args(argv)
    try:
        spec = load_spec(args.spec)
        if args.list:
            _print_plan(plan(spec), spec)
            return 0
        report = compose_page(args.spec, args.out, grid=args.grid)
    except SpecError as error:
        sys.stderr.write("spec error: %s\n" % error)
        return 2
    except Exception as error:  # never a traceback for the user: say what failed
        sys.stderr.write("error: %s: %s\n" % (type(error).__name__, error))
        return 1
    for page in report["pages"]:
        for path in page["files"]:
            print(path)
    print(report["report"])
    for warning in report["warnings"]:
        print("WARNING " + warning)
    return 0


if __name__ == "__main__":
    sys.exit(main())
