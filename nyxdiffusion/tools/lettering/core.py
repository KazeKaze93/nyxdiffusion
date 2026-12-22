"""Entry point: put the user's text into detected bubbles, or straight onto the art."""
import colorsys
import copy
import math
import random
import re
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps
from scipy import ndimage as ndi

from . import painting
from .detect import Bubble, detect_bubbles, edge_energy, erase_letters, luminance
from .fonts import DEFAULT_FONT, list_fonts, missing_glyphs
from .people import person_mask
from .render import (EXTRAS, MOODS, PALETTES, SYMBOLS, Paint, Style, _solid, block_size, bubble_shape,
                     DARK_THEMES, FLAT_THEMES, GLOW_REACH, THEME_BODIES, _gradient, decorate, get_fonts, glow_around, layout, layout_shaped, line_heights, mark_tile, parse_color,
                     parse_text, paste_centered, render_block, shape_score, stem_ratio, text_width)

PLACEMENTS = ["auto", "top", "bottom", "center", "top-left", "top-right", "bottom-left",
              "bottom-right"]
SHAPE_WEIGHT = 0.6   # how much font size a better line shape is worth
SHAPE_REACH = 0.8    # look for a better shape down to this share of the largest size
MAX_LINES = 8        # more lines than this in one bubble is a wall of text: it goes to the caption
SAMPLE_TEXT = u"Hello! Привет! 123"
REPEAT = re.compile(u"^(.*?\\S)\\s*[xX×]\\s*(\\d{1,2})$")  # "THUD x3"
LINE_BREAK = "|"     # in a line of the bubbles text: a line break inside its bubble
# "[6]" or "[6.5%]" at the start of a line of the bubbles text: the largest font size tried in
# its bubble, in the unit of Style.bubble_size (% of image height).
SIZE_MARK = re.compile(r"^\[\s*(\d+(?:[.,]\d+)?)\s*%?\s*\]\s*")
LARGEST_SIZE = 30.0  # % of image height: the largest font size any text is given
FLOOR_SIZE = 0.012   # share of image height: no text is drawn smaller, readable or not
FLOOR_PX = 8         # the same in pixels, for small images
CAP_HEIGHT = 0.78    # of a line's height without its spacing: capitals, not the full em box
SOLID_SHARE = 0.97   # of a line's box that must lie inside the room of a bubble
SHRINK = 0.93        # the step down from one font size tried to the next
NOT_A_COLOR = (-1, -1, -1)  # what parse_color returns for text that is no color, to tell it from a real one
SHOWN_LETTERS = 8    # how many of a font's missing letters a warning names
FONT_REPLACED = u"The font \"%s\" has no letters for %s, so \"%s\" was used for the %s."
FONT_BOXES = u"The font \"%s\" has no letters for %s in the %s: empty boxes appear instead."
BREAKS_DROPPED = (u"Bubble %d: the line breaks typed with \"|\" do not fit, "
                  u"so its text was wrapped automatically.")


def upright(image):
    # type: (Image.Image) -> Image.Image
    """The image turned the way its EXIF orientation says, as a browser shows it: a photo
    from a phone is stored sideways, and lettering placed on the stored pixels would be too."""
    return ImageOps.exif_transpose(image)


def has_alpha(image):
    # type: (Image.Image) -> bool
    """Does the image have transparency to keep?"""
    return "A" in image.getbands() or "transparency" in image.info


def letter(image, text="", caption="", spill=True, placement="auto", style=None, erase=True,
           white_threshold=120, rtl=False, numbers=False, sfx="", pins=None, regions=None):
    # type: (Image.Image, str, str, bool, str, Style, bool, int, bool, bool, str, Dict, List) -> Tuple[Image.Image, Dict]
    """Letter an image: arrange() decides where everything goes, draw() draws it.

    text: one line per bubble, in reading order (top to bottom, left to right). An
    empty line leaves its bubble alone. Within a line, "|" is a line break inside the
    bubble ("Go on,|ask nicely."): the breaks are kept and the font is the largest at which
    those lines fit. "[6]" at the start of a line is the largest font size tried in that
    bubble, in % of image height like style.bubble_size, in place of it; such a line is
    never passed over for being smaller than style.bubble_min_size. See _Line.
    caption: free text drawn straight onto the art, outside the bubbles, or inside a
    bubble drawn for it (style.caption_bubble).
    spill: a line goes into a bubble only if it fits at a readable size
    (style.bubble_min_size); a bubble too small for it is passed over, and lines left
    without a bubble are added to the caption. Off: always write into the bubbles,
    however small, and drop the lines left over.
    numbers: draw each bubble's number instead of any text, to see the order.
    sfx: sound effects, one per line ("SLAP", "THUD", "BAM x5"). Each is drawn big and
    tilted in a calm, empty part of the art, clear of the bubbles, the caption and each
    other. "WORD x5" stacks the word five times in a column.
    pins, regions: what was placed and drawn by hand, as for arrange().

    Text that is placed automatically also keeps off the characters when a person
    segmentation model is available (see people.py); info["characters"] tells.
    """
    scene = arrange(image, text, caption, spill, placement, style, erase, white_threshold, rtl, numbers, sfx,
                    pins, regions)
    return draw(image, scene), scene["info"]


def arrange(image, text="", caption="", spill=True, placement="auto", style=None, erase=True,
            white_threshold=120, rtl=False, numbers=False, sfx="", pins=None, regions=None, panels=None):
    # type: (Image.Image, str, str, bool, str, Style, bool, int, bool, bool, str, Dict, List, List) -> Dict
    """Decide what goes where, without drawing anything. Arguments as for letter().

    pins: what was set by hand, by item id ("caption" for the caption or its balloon,
    "sfx:0" for the first sound effect): {"cx", "cy"} the middle of the item in pixels,
    {"size"} its font size in pixels, {"rotation"} its tilt in degrees, counter-clockwise.
    Whatever a pin leaves out is still decided here. Things placed after a pinned item
    keep off it where it now stands. The caption's "reach" and the balloon's "tall", as
    the scene reported them, keep the line breaks the item had when it was pinned.

    regions: areas drawn on the image by hand, a list of
      {"id", "kind", "shapes", "text", "fill"}
    kind "text": the text is fitted into the area as into a bubble; with fill "light" or
    "dark" the area is painted as a bubble first, with "none" the text gets the caption's
    outline. kind "sfx": the text is a sound effect, sized to the area and put in its
    middle. kind "keepout": nothing that is placed automatically may land there.
    shapes: {"type": "polygon", "points": [[x, y], ...]} for an outline that is closed and
    filled, {"type": "stroke", "points": [...], "width": w} for a brush stroke; a region is
    all of its shapes together. Whatever is placed automatically keeps off every region.
    Optional: "rotation", the tilt of the text or effect in degrees, counter-clockwise
    (an effect is tilted at random without it), and "scale", how large it is against
    what the area would give it (1 by default; above 1 it may reach out of the area).
    "follow": the text runs along the region's longest brush stroke, bending with it, in
    the direction the stroke was drawn (left to right if it was drawn leftwards); its
    letters are about as tall as the brush is wide. "flip" turns that direction round.
    A shape {"type": "erase", "points": [...], "width": w} rubs out what the shapes before
    it painted.
    A look of its own, each part optional: "font" and "mood" (names as in Style), "ink" the
    color of its letters, and for one painted as a bubble "body" its fill, "line" the color of
    its outline and "line_width" how thick that is (1 by default, 0 for none). "soft" (0 to 1)
    fades the edge of a cover or a tone, as a soft brush does.
    kind "voice": the text in a box for a speaker outside the panel; kind "narration": the
    narrator's box (pale yellow, capitals); kind "card": a form,
    its first line the header and each next line "LABEL: value". Both are drawn as large as
    the region's box allows.

    panels: the panels of a comic page, [[x0, y0, x1, y1], ...]. Each item is then drawn only
    inside the panel its middle is in; what is placed automatically keeps inside one panel,
    off the gutters and margins; bubbles found in the art count only inside one panel.

    Returns the scene: a dict of plain values (it survives a trip through JSON) that
    draw() turns into the lettered image. scene["items"] lists what is drawn, in order:

      {"kind": "bubble", "bubble": n, ...}   text inside the n-th bubble found in the art
      {"kind": "caption", ...}               text straight on the art
      {"kind": "balloon", ...}               text inside a bubble drawn for it
      {"kind": "sfx", "index": n, ...}       a sound effect

    Every item has its text, its font size in pixels and its place in pixels. "lines"
    is the text already broken into lines and measured: draw() takes it as it is.
    scene["info"] is what letter() returns as info. info["warnings"] lists, in words, what
    was asked for and could not be done (line breaks typed by hand that did not fit).
    """
    style = style or Style()
    placement = placement if placement in PLACEMENTS else "auto"  # a name that is none of them is "auto"
    info = {"bubbles_found": 0, "bubbles_filled": 0, "free_text": False, "font_sizes": [], "warnings": []}
    items = []
    scene = {"version": 1, "size": [image.width, image.height], "style": dict(vars(style)),
             "white_threshold": int(white_threshold), "rtl": bool(rtl), "erase": bool(erase),
             "people": False, "empty": False, "bubbles": [], "items": items, "info": info,
             "regions": _regions(regions), "panels": _panels(panels, image.width, image.height)}
    areas = scene["regions"]
    lines = [line.strip() for line in (text or "").replace("\r", "").split("\n")]
    while lines and not lines[-1]:
        lines.pop()
    caption = (caption or "").replace("\r", "").strip()
    effects = [line.strip() for line in (sfx or "").replace("\r", "").split("\n") if line.strip()]
    rgb = np.array(image.convert("RGB"))
    height = rgb.shape[0]
    bubbles = _in_panels(detect_bubbles(rgb, white_threshold, rtl=rtl), scene["panels"])  # also so nothing lands on them
    info["bubbles_found"] = len(bubbles)
    # Said without a word asked for too: the page shows what there is to type in.
    scene["bubbles"] = [[int(v) for v in bubble.bbox()] for bubble in bubbles]  # x0, y0, x1, y1, in reading order
    if not lines and not caption and not numbers and not effects and not any(area["text"] or area["kind"] in PAINTED
                                                                               for area in areas):
        scene["empty"] = True  # nothing asked for: draw() hands the image back untouched
        return scene
    style = _with_letters(style, [] if numbers else lines, caption, effects, areas, info["warnings"])
    _own_fonts(style, areas, info["warnings"])
    scene["style"] = dict(vars(style))
    strict = bool(spill)
    if numbers:
        lines = [str(i + 1) for i in range(len(bubbles))]
        caption = ""
        erase = False
        strict = False
    scene["erase"] = bool(erase)
    accent = None
    if "from the art" in (style.bubble_colors, style.caption_colors, style.sfx_colors):
        accent = accent_palette(rgb)
    bubble_look = _fill_look(style)

    def fit(index, line):
        # type: (int, str) -> Optional[Tuple[Tuple, bool]]
        return _fit_line(height, bubbles[index], _Line(line), bubble_look, strict)

    plans, rest = _assign(lines, len(bubbles), fit)
    for index, ((laid_out, size, cx, cy), breaks_kept), line in plans:
        items.append({"kind": "bubble", "id": "bubble:%d" % index, "bubble": index, "text": line, "lines": _plain(laid_out),
                      "size": int(size), "cx": float(cx), "cy": float(cy)})
        info["font_sizes"].append(size)
        info["bubbles_filled"] += 1
        if not breaks_kept:
            info["warnings"].append(BREAKS_DROPPED % (index + 1))
    if erase:
        # Everything below reads the art as it will be once the letters are erased.
        for index, _, _ in plans:
            erase_letters(rgb, bubbles[index])
    # A line that goes to the caption keeps its breaks and loses its size: that was the bubble's.
    spilled = [_Line(line).stacked for line in rest] if spill and not numbers else []
    free = spilled + ([caption] if caption else [])
    effects = [] if numbers else effects
    automatic = bool(effects or (free and (placement == "auto" or style.caption_bubble != "none")))
    scene["people"] = automatic
    static, precious, known = _obstacles(rgb, bubbles, automatic)
    if scene["panels"]:
        static |= _gutters(scene["panels"], rgb.shape[1], rgb.shape[0])
    if automatic:
        info["characters"] = known
    energy = _energy(rgb) if (effects or (free and style.caption_bubble != "none")) else None
    pins = pins if isinstance(pins, dict) else {}
    masks = _region_masks(areas, rgb.shape[1], rgb.shape[0], static, precious)
    held = []  # sound effects that belong to a region: (text, pin)
    for number, (area, mask) in enumerate(zip(areas, masks)):
        if area["kind"] in PAINTED and mask.any():
            tally = "censored" if area["kind"] == "censor" else "decorated"
            info[tally] = info.get(tally, 0) + 1
        if numbers or not area["text"] or not mask.any():
            continue
        line = _stroke_line(area) if area.get("follow") else None
        if area["kind"] == "mark":
            items.append(_place_mark(area, mask, number))
            info["regions"] = info.get("regions", 0) + 1
        elif line is not None:
            item = _place_along(area, line, number, _area_style(style, area), accent)
            items.append(item)
            info["font_sizes"].append(item["size"])
            info["regions"] = info.get("regions", 0) + 1
        elif area["kind"] == "text":
            own = _area_style(style, area)
            item = _place_region(height, area, mask, number, own, palette(own, "caption", accent))
            items.append(item)
            info["font_sizes"].append(item["size"])
            info["regions"] = info.get("regions", 0) + 1
        elif area["kind"] == "sfx":
            held.append((area, _region_pin(area, mask)))
            info["regions"] = info.get("regions", 0) + 1
        elif area["kind"] in BOXES:
            item = _place_box(area, mask, number)
            items.append(item)
            info["font_sizes"].append(item["size"])
            info["regions"] = info.get("regions", 0) + 1
    caption_box = None
    if free:
        item = _place_free_in(scene["panels"], rgb, "\n".join(free), placement, style, static,
                              palette(style, "caption", accent), energy, precious, _pin(pins.get("caption")))
        items.append(item)
        caption_box = item["box"]
        info["free_text"] = True
        info["font_sizes"].append(item["size"])
    if effects or held:
        taken = np.zeros(rgb.shape[:2], dtype=bool)  # the caption and the effects placed so far
        _reserve(taken, caption_box)
    if effects:
        items.extend(_place_sfx(rgb, effects, static, taken, style, energy, precious, pins))
        info["sfx"] = len(effects)
    if held:
        # Effects of the regions come after the others and are numbered apart from them,
        # so adding or removing an ordinary effect does not change how these are drawn.
        own = dict(("sfx:%d" % (REGION_SFX + n), pin) for n, (_, pin) in enumerate(held))
        placed = _place_sfx(rgb, [area["text"] for area, _ in held], static, taken, style, energy, precious, own,
                            REGION_SFX)
        for item, (area, _) in zip(placed, held):
            item["region"] = area["id"]
        items.extend(placed)
    return scene


def _letters_of(text, uppercase):
    # type: (str, bool) -> str
    """The characters of a text that are drawn from a font: not the marks that are drawn as shapes."""
    words = [word for paragraph in parse_text(text, uppercase) for word, _, _ in paragraph]
    return "".join(ch for ch in "".join(words) if ch not in SYMBOLS)


def _region_text(areas, kind, filled=None):
    # type: (List[Dict], str, Optional[bool]) -> str
    """The texts of the regions of one kind, one per line; filled: only those painted as a bubble (True) or not (False).
    A region with a font of its own is looked at by itself, see _own_fonts."""
    return "\n".join(area["text"] for area in areas
                     if area["kind"] == kind and not area.get("font") and (filled is None or (area["fill"] != "none") == filled))


def _with_letters(style, lines, caption, effects, areas, warnings):
    # type: (Style, List[str], str, List[str], List[Dict], List[str]) -> Style
    """The style, with another font for a kind of text whose font lacks letters it uses.

    A font that has no glyph for a letter draws an empty box and says nothing, so the
    default font, which has Latin and Cyrillic, stands in for the whole kind of text
    (bubbles, caption, sound effects: one font each) and the warning says what happened.
    When it lacks the letters too, the text stays as it is and the warning says so. Text that
    spills into the caption is not looked at: which lines spill is only known later."""
    kinds = [
        ("bubbles", "font", "\n".join([_Line(line).stacked for line in lines] + [_region_text(areas, "text", True)])),
        ("caption", "caption_font", "\n".join([caption, _region_text(areas, "text", False)])),
        ("sound effects", "sfx_font", "\n".join(effects + [_region_text(areas, "sfx")])),
    ]
    look = style
    for kind, field, text in kinds:
        name = getattr(look, field) or look.font
        missing = missing_glyphs(name, _letters_of(text, look.uppercase))
        if not missing:
            continue
        shown = " ".join(missing[:SHOWN_LETTERS]) + (u" …" if len(missing) > SHOWN_LETTERS else "")
        if name != DEFAULT_FONT and DEFAULT_FONT in list_fonts() and not missing_glyphs(DEFAULT_FONT, missing):
            if look is style:
                look = copy.copy(style)  # the caller's style stays as it was
            setattr(look, field, DEFAULT_FONT)
            warnings.append(FONT_REPLACED % (name, shown, DEFAULT_FONT, kind))
        else:
            warnings.append(FONT_BOXES % (name, shown, kind))
    return look


def _own_fonts(style, areas, warnings):
    # type: (Style, List[Dict], List[str]) -> None
    """The same for regions with a font of their own: one that lacks letters gives way to the default font."""
    for area in areas:
        name = area.get("font")
        missing = missing_glyphs(name, _letters_of(area["text"], style.uppercase)) if name else []
        if not missing:
            continue
        shown = " ".join(missing[:SHOWN_LETTERS]) + (u" …" if len(missing) > SHOWN_LETTERS else "")
        if name != DEFAULT_FONT and DEFAULT_FONT in list_fonts() and not missing_glyphs(DEFAULT_FONT, missing):
            area["font"] = DEFAULT_FONT
            warnings.append(FONT_REPLACED % (name, shown, DEFAULT_FONT, "area"))
        else:
            warnings.append(FONT_BOXES % (name, shown, "area"))


def _area_style(style, area):
    # type: (Style, Dict) -> Style
    """The style a region's text is set in: everybody's, with the font, mood and ink the region has of its own."""
    if not (area.get("font") or area.get("mood") or area.get("ink")):
        return style
    own = copy.copy(style)
    if area.get("font"):
        own.font = own.caption_font = own.sfx_font = area["font"]
    if area.get("mood"):
        own.bubble_mood = own.caption_mood = own.sfx_mood = area["mood"]
    if area.get("ink"):
        if own.caption_colors != "custom":
            own.stroke_color = "auto"  # it counts with custom colors alone, and those were not asked for
        own.bubble_colors = own.caption_colors = own.sfx_colors = "custom"
        own.text_color = own.sfx_color = area["ink"]
        own.text_color2 = own.sfx_color2 = "auto"
    return own


def _dark_body(area):
    # type: (Dict) -> bool
    """Is a region painted as a bubble dark, so that its text is light?"""
    body = _optional_color(area.get("body") or "")
    return area["fill"] in DARK_FILLS if body is None else _brightness(body) <= 128


def draw(image, scene):
    # type: (Image.Image, Dict) -> Image.Image
    """Draw a scene made by arrange() onto the image it was made for. scene["hidden"]: the ids of
    items to leave out; everything else stays where it was placed with them."""
    if scene.get("empty"):
        return image
    style = Style()
    for key, value in scene["style"].items():
        setattr(style, key, value)
    hidden = set(scene.get("hidden") or [])
    items = [item for item in scene["items"] if item.get("id") not in hidden]
    rgb = np.array(image.convert("RGB"))
    height, width = rgb.shape[:2]
    panels = scene.get("panels") or []
    bubbles = _in_panels(detect_bubbles(rgb, scene["white_threshold"], rtl=scene["rtl"]), panels)
    accent = None
    if "from the art" in (style.bubble_colors, style.caption_colors, style.sfx_colors):
        accent = accent_palette(rgb)
    spoken = [item for item in items if item["kind"] == "bubble" and item["bubble"] < len(bubbles)]
    if scene["erase"]:
        for item in spoken:
            erase_letters(rgb, bubbles[item["bubble"]])
    areas = scene.get("regions") or []
    out = _paint_areas(Image.fromarray(rgb), areas, style.seed, panels)  # under the lettering
    bubble_look = _fill_look(style)
    for item in spoken:
        ink = _bubble_ink(style, bubbles[item["bubble"]], palette(style, "bubble", accent))
        paint = _fill_paint(style, ink, item["size"], _brightness(bubbles[item["bubble"]].color) > 128,
                            _own_second(style, "bubble", style.text_color2))
        out = _clipped(out, paste_centered(out, render_block(_lines(item), item["size"], bubble_look, paint),
                                           item["cx"], item["cy"]), panels, (item["cx"], item["cy"]))
    # The marks around a text keep off the same things the placement kept off.
    static, precious, _ = _obstacles(rgb, bubbles, scene["people"])
    masks = _region_masks(areas, width, height, static, precious)
    taken = np.zeros(rgb.shape[:2], dtype=bool)
    for item in items:
        before = out
        if item["kind"] == "region":
            if item["region"] < len(masks):
                area = areas[item["region"]]
                out = _draw_region(out, item, masks[item["region"]], _area_style(style, area), accent, area)
        elif item["kind"] == "path":
            if item["region"] < len(masks):
                area = areas[item["region"]]
                out = _draw_along(out, item, masks[item["region"]], _area_style(style, area), accent, area)
        elif item["kind"] == "box":
            out = _draw_box(out, item)
        elif item["kind"] == "mark":
            out = _draw_mark(out, item)
        elif item["kind"] == "caption":
            out = _draw_caption(out, item, style, palette(style, "caption", accent), precious)
            _reserve(taken, item["box"])
        elif item["kind"] == "balloon":
            out = _draw_balloon(out, item, style, palette(style, "caption", accent), precious)
            _reserve(taken, item["box"])
        elif item["kind"] == "sfx":
            own = next((_area_style(style, area) for area in areas if area["id"] == item.get("region")), style)
            out = _draw_sfx(out, item, static, taken, own, palette(own, "sfx", accent), width, height)
            _reserve(taken, item["room"])
        if panels and out is not before:
            out = _clipped(before, out, panels, _item_middle(item, masks, areas))
    result = out.convert("RGB")
    if has_alpha(image):
        result.putalpha(image.convert("RGBA").getchannel("A"))  # what was transparent stays so
    return result


REGION_SFX = 1000  # the sound effects of regions are numbered from here
TREMOR_OUTLINE = 0.03                 # of the shorter side: the width given to wavy lines drawn along a polygon
BLACK_BODY = THEME_BODIES["black"]    # the fill of a "black" bubble, and its outline
DARK_FILLS = ("dark", "black", "blue")  # bubble fills the text is light on
BUBBLE_FILLS = ("light", "dark", "black", "gray", "blue", "soft")  # what an area of text may be painted as first
SOFT_BODY = (110, 110, 110)           # the color of a soft patch, which is half clear
SOFT_AREA_ALPHA = 0.55
SOFT_AREA_BLUR = 0.012                # of the image's height: how far a soft area's edge is smeared
REGION_KINDS = ("text", "sfx", "keepout", "censor", "mark", "tone", "lines", "frame", "voice", "card", "narration")
BOXES = ("voice", "card", "narration")  # regions drawn as a box of the page composer: an off-screen speaker, a form, narration
PANEL_INSET = 0.012        # of the page height: a band inside each panel that automatic placement keeps off
PAINTED = ("censor", "tone", "lines", "frame")  # regions that are painted on the art, under the lettering
SOFT_KINDS = ("censor", "tone")                 # painted regions whose edge may fade
SOFT_REACH = 0.25                               # of the region's shorter side: how far the softest edge fades
TEXTLESS = ("keepout",) + PAINTED               # regions that carry no text
INKED = ("mark", "tone", "lines", "frame")      # regions that may have a color of their own
CENSOR_LOOKS = ("bar", "white", "mosaic", "blur", "ghost")  # the first is the default
LOOKS = {"censor": CENSOR_LOOKS, "tone": painting.TONE_LOOKS, "lines": painting.LINES_LOOKS, "frame": painting.FRAME_LOOKS}
BAR_COLORS = {"bar": (0, 0, 0), "white": (255, 255, 255)}
MOSAIC_BLOCK = 0.012  # of the image's shorter side: the side of a mosaic's square, with strength 1
MOSAIC_FLOOR = 4      # pixels: no mosaic square is smaller
BLUR_RADIUS = 0.02    # of the image's shorter side: how far a blur reaches, with strength 1
BLUR_FLOOR = 2.0      # pixels
GHOST_STEP = 0.02     # of the image's shorter side: how far each ghost copy is shifted, with strength 1
GHOST_FLOOR = 3.0     # pixels
GHOST_COPIES = 3      # copies behind the original
GHOST_ALPHA = 0.55    # how strong the nearest copy is; each further one is weaker
GHOST_BLUR = 0.003    # of the image's shorter side, per copy: how soft a copy is
MARK_FLOOR = 8        # pixels: no mark is drawn smaller
MARK_OUTLINE = 0.12   # of a mark's size: the width of its outline
MARK_FILL = (255, 255, 255)  # a mark with no color of its own
HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


def _ghost(image, mask, strength, angle):
    # type: (Image.Image, np.ndarray, float, float) -> Image.Image
    """The area's picture repeated behind itself, shifted along `angle` (degrees, 0 to the right),
    softer and weaker with each copy: the blur of something that moves fast. The area itself stays sharp."""
    side = min(image.size)
    step = max(GHOST_FLOOR, GHOST_STEP * side * strength)
    cos, sin = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    edge = Image.fromarray(mask.astype(np.uint8) * 255, "L").filter(ImageFilter.GaussianBlur(1.0))
    out = image.convert("RGB")
    for number in range(GHOST_COPIES, 0, -1):
        shift = (int(round(cos * step * number)), int(round(sin * step * number)))
        moved = Image.new("RGB", image.size)
        moved.paste(image.convert("RGB"), shift)
        moved = moved.filter(ImageFilter.GaussianBlur(max(0.5, GHOST_BLUR * side * number)))
        shade = Image.new("L", image.size, 0)
        shade.paste(edge, shift)
        shade = shade.point(lambda v, n=number: int(v * GHOST_ALPHA / n))
        out = Image.composite(moved, out, shade)
    return Image.composite(image.convert("RGB"), out, edge)


def _censor(image, mask, look, strength, angle=0.0):
    # type: (Image.Image, np.ndarray, str, float, float) -> Image.Image
    """The image with the area of `mask` covered: a flat color, a mosaic of squares, or a blur
    (or, as a ghost, repeated behind itself). strength scales the mosaic's squares, the blur's
    reach and the ghost's step; angle turns the ghost."""
    side = min(image.size)
    if look == "ghost":
        return _ghost(image, mask, strength, angle)
    if look in BAR_COLORS:
        covered = Image.new("RGB", image.size, BAR_COLORS[look])
    elif look == "mosaic":
        block = max(MOSAIC_FLOOR, int(round(MOSAIC_BLOCK * side * strength)))
        small = image.resize((max(1, image.width // block), max(1, image.height // block)), Image.BOX)
        covered = small.resize(image.size, Image.NEAREST)
    else:
        covered = image.filter(ImageFilter.GaussianBlur(max(BLUR_FLOOR, BLUR_RADIUS * side * strength)))
    return Image.composite(covered, image, Image.fromarray(mask.astype(np.uint8) * 255, "L"))


def _paths_of(area, short_side):
    # type: (Dict, int) -> List[Tuple[List[Tuple[float, float]], float]]
    """The lines a region was drawn along, with the width to run beside them: a brush stroke's own
    path and width, a polygon's outline (closed) at a thin default."""
    paths = []
    for shape in area["shapes"]:
        points = [(x, y) for x, y in shape["points"]]
        if shape["type"] == "stroke":
            paths.append((points, shape["width"]))
        elif shape["type"] == "polygon":
            paths.append((points + points[:1], TREMOR_OUTLINE * short_side))
    return paths


def _lay_region(image, area, mask, seed):
    # type: (Image.Image, Dict, np.ndarray, int) -> Image.Image
    """One painted region laid on the image: a cover, a tone, lines or a frame."""
    kind, look, strength = area["kind"], area.get("look") or "", area.get("scale") or 1.0
    if kind == "censor":
        return _censor(image, mask, look or CENSOR_LOOKS[0], strength, area.get("rotation") or 0.0)
    side = min(image.size)
    ink = parse_color(area.get("color"), painting.BLACK)
    angle = area.get("rotation") or 0.0
    if kind == "tone":
        cell = max(painting.TONE_FLOOR, int(round(painting.TONE_CELL * side * strength)))
        layer = painting.tone(mask, look, cell, angle, ink)
    elif kind == "lines" and look in ("tremor", "dashes"):
        layer = painting.tremor(mask.shape, _paths_of(area, side), strength, ink, seed, side, dashed=look == "dashes")
    elif kind == "lines" and look == "halo":
        layer = painting.halo(mask.shape, _paths_of(area, side), strength, ink, seed, side)
    elif kind == "frame" and look == "xray":
        width = max(painting.FRAME_FLOOR, int(round(painting.FRAME_WIDTH * side * strength)))
        layer = painting.xray(image, mask, width, parse_color(area.get("color"), painting.XRAY_TINT))
    elif kind == "lines":
        layer = painting.lines(mask, look, strength, angle, ink, seed, side)
    else:
        layer = painting.frame(mask, look, max(painting.FRAME_FLOOR, int(round(painting.FRAME_WIDTH * side * strength))), ink)
    return Image.alpha_composite(image.convert("RGBA"), layer).convert("RGB")


def _faded(mask, soft):
    # type: (np.ndarray, float) -> Image.Image
    """A mask whose edge fades inward: solid in its middle, clear at its outline."""
    if mask.all():
        return Image.new("L", (mask.shape[1], mask.shape[0]), 255)  # the whole image: there is no edge to fade
    ys, xs = np.nonzero(mask)
    side = min(xs.max() - xs.min() + 1, ys.max() - ys.min() + 1)
    reach = max(1.0, SOFT_REACH * side * soft)
    # Room around, so that the edge of the image is no edge of the area.
    inside = ndi.distance_transform_edt(np.pad(mask, 1, mode="edge"))[1:-1, 1:-1]
    return Image.fromarray((np.clip(inside / (2.0 * reach), 0.0, 1.0) * 255).astype(np.uint8), "L")


def _paint_areas(image, areas, seed, panels=None):
    # type: (Image.Image, List[Dict], int, Optional[List]) -> Image.Image
    """The image with every painted region (censor, tone, lines, frame) laid on it, in the order
    they were drawn; the image itself when there are none. With panels, each only inside its panel."""
    shown = [area for area in areas if area["kind"] in PAINTED]
    if not shown:
        return image
    out = image.convert("RGB")
    for number, (area, mask) in enumerate(zip(shown, _region_masks(shown, out.width, out.height))):
        if mask.any():
            laid = _lay_region(out, area, mask, seed + number)
            if area.get("soft"):
                laid = Image.composite(laid, out, _faded(mask, area["soft"]))
            out = _clipped(out, laid, panels, _mask_middle(mask)) if panels else laid
    return out


# ---------------------------------------------------------------- the panels of a comic page

def _panels(panels, width, height):
    """The panels of a page as whole-pixel boxes inside the image; [] for anything else."""
    clean = []
    for rect in panels if isinstance(panels, list) else []:
        if isinstance(rect, (list, tuple)) and len(rect) == 4 and all(_is_number(v) for v in rect):
            x0, y0 = max(0, int(round(rect[0]))), max(0, int(round(rect[1])))
            x1, y1 = min(width, int(round(rect[2]))), min(height, int(round(rect[3])))
            if x1 - x0 >= 2 and y1 - y0 >= 2:
                clean.append([x0, y0, x1, y1])
    return clean


def _panel_at(panels, x, y):
    """The panel a point is in; the nearest one for a point on a gutter or a margin."""
    def away(rect):
        return math.hypot(max(rect[0] - x, 0, x - rect[2]), max(rect[1] - y, 0, y - rect[3]))
    return min(panels, key=away)


def _clipped(before, after, panels, middle):
    """`after` inside the panel `middle` is in, `before` everywhere else: what was drawn stays in its panel."""
    if not panels or middle is None:
        return after
    x0, y0, x1, y1 = _panel_at(panels, middle[0], middle[1])
    out = before.convert(after.mode) if before.mode != after.mode else before.copy()
    out.paste(after.crop((x0, y0, x1, y1)), (x0, y0))
    return out


def _place_free_in(panels, rgb, text, placement, style, static, pal, energy, precious, pin):
    """The free text on a page: placed inside one panel as if that panel were the image (the
    one its pin is in, else the first), so a named place such as top-right is that panel's.
    Its size stays a share of the page's height."""
    if not panels:
        return _place_free(rgb, text, placement, style, static, pal, energy, precious, pin)
    pin = dict(pin or {})
    x0, y0, x1, y1 = _panel_at(panels, pin["cx"], pin["cy"]) if "cx" in pin and "cy" in pin else panels[0]
    if "cx" in pin and "cy" in pin:
        pin["cx"], pin["cy"] = pin["cx"] - x0, pin["cy"] - y0

    def cut(array):
        return None if array is None else np.ascontiguousarray(array[y0:y1, x0:x1])

    # Its size is still a share of the page's height, as on any image: a small panel keeps it from growing too large.
    look = copy.copy(style)
    look.free_size = style.free_size * rgb.shape[0] / float(max(1, y1 - y0))
    item = _place_free(cut(rgb), text, placement, look, cut(static), pal, cut(energy), cut(precious), pin)
    for key, shift in (("cx", x0), ("cy", y0), ("x", x0), ("y", y0)):
        if key in item:
            item[key] = type(item[key])(item[key] + shift)
    if item.get("box"):
        box = item["box"]
        item["box"] = [type(box[0])(box[0] + x0), type(box[1])(box[1] + y0), type(box[2])(box[2] + x0), type(box[3])(box[3] + y0)]
    return item


def _mask_middle(mask):
    ys, xs = np.nonzero(mask)
    if not len(xs):
        return None
    return (float(xs.min() + xs.max()) / 2.0, float(ys.min() + ys.max()) / 2.0)


def _item_middle(item, masks, areas=()):
    """Where an item stands, to tell which panel it belongs to: a region's by the middle of its
    area (of its body, for a bubble made from a template)."""
    if item["kind"] in ("region", "path", "mark") and item.get("region", -1) < len(masks):
        area = areas[item["region"]] if item["region"] < len(areas) else {}
        return tuple(area["middle"]) if area.get("middle") else _mask_middle(masks[item["region"]])
    if item["kind"] == "sfx" and item.get("room"):
        room = item["room"]
        return ((room[0] + room[2]) / 2.0, (room[1] + room[3]) / 2.0)
    if "cx" in item and "cy" in item:
        return (item["cx"], item["cy"])
    if item.get("box"):
        box = item["box"]
        return ((box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0)
    return None


def _in_panels(bubbles, panels):
    """Bubbles found in the art, without those that are not inside one panel (a white gutter is no bubble)."""
    if not panels:
        return bubbles
    kept = []
    for bubble in bubbles:
        x0, y0, x1, y1 = bubble.bbox()
        if any(r[0] <= x0 and r[1] <= y0 and x1 <= r[2] and y1 <= r[3] for r in panels):
            kept.append(bubble)
    return kept


def _gutters(panels, width, height):
    """Everything outside the panels, and a band inside each panel's edge: what is placed automatically keeps off it."""
    outside = np.ones((height, width), dtype=bool)
    band = max(4, int(round(PANEL_INSET * height)))
    for x0, y0, x1, y1 in panels:
        if x1 - x0 > 2 * band and y1 - y0 > 2 * band:
            outside[y0 + band:y1 - band, x0 + band:x1 - band] = False
    return outside


# ---------------------------------------------------------------- an off-screen voice and a form

def _place_box(area, mask, number):
    """The scene item for a voice box or a form, as large as the region's box allows."""
    from . import page as pages  # the page composer draws them; it imports this module

    ys, xs = np.nonzero(mask)
    box_w, box_h = int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)
    size = pages.box_size(area["kind"], area["text"], box_w, box_h)
    return {"kind": "box", "id": "region:%s" % area["id"], "region": number, "text": area["text"], "box_kind": area["kind"],
            "size": int(size), "width": box_w, "height": box_h,
            "cx": float(xs.min() + xs.max() + 1) / 2.0, "cy": float(ys.min() + ys.max() + 1) / 2.0}


def _draw_box(image, item):
    from . import page as pages

    sprite = pages.box_sprite(item["box_kind"], item["text"], item["width"], item["height"], item["size"])
    return paste_centered(image, sprite.image, item["cx"], item["cy"])


def _place_mark(area, mask, number):
    # type: (Dict, np.ndarray, int) -> Dict
    """The scene item for a mark standing in a region: as large as the region's box, times its scale."""
    ys, xs = np.nonzero(mask)
    item = {"kind": "mark", "id": "region:%s" % area["id"], "region": number, "text": area["text"],
            "mark": SYMBOLS[area["text"]], "color": area.get("color") or "",
            "size": max(MARK_FLOOR, int(max(xs.max() - xs.min() + 1, ys.max() - ys.min() + 1) * (area.get("scale") or 1.0))),
            "cx": float(xs.min() + xs.max() + 1) / 2.0, "cy": float(ys.min() + ys.max() + 1) / 2.0}
    if area.get("rotation") is not None:
        item["rotation"] = float(area["rotation"])
    return item


def _draw_mark(image, item):
    # type: (Image.Image, Dict) -> Image.Image
    """A mark from a scene item: white with a dark outline, or in the color it was given with
    the outline the other way (dark on a light color, light on a dark one)."""
    fill = parse_color(item.get("color"), MARK_FILL)
    outline = (0, 0, 0) if _brightness(fill) > 128 else (255, 255, 255)
    size = item["size"]
    tile = mark_tile(item["mark"], size, fill, outline, max(2, int(size * MARK_OUTLINE)))
    if item.get("rotation"):
        tile = tile.rotate(item["rotation"], resample=Image.BICUBIC, expand=True)
    return paste_centered(image, tile, item["cx"], item["cy"])


def _look_of(kind, look):
    # type: (str, object) -> str
    """The look of a region of this kind: the one asked for if the kind has it, else the kind's first; "" for a kind with none."""
    looks = LOOKS.get(kind)
    if not looks:
        return ""
    return look if look in looks else looks[0]


def _first_mark(text):
    # type: (str) -> str
    """The first character of a text that is drawn as a mark ("<3" is a heart), or ""."""
    for char in text.replace("<3", u"♥"):
        if char in SYMBOLS:
            return char
    return ""


def _is_number(value):
    # type: (object) -> bool
    """A real, finite number: not a bool, and neither NaN nor infinity (JSON can carry both)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _regions(regions):
    """The regions with only what they may carry; see arrange()."""
    clean = []
    for number, region in enumerate(regions if isinstance(regions, list) else []):
        if not isinstance(region, dict) or region.get("kind") not in REGION_KINDS:
            continue
        shapes = []
        for shape in region.get("shapes") if isinstance(region.get("shapes"), list) else []:
            if not isinstance(shape, dict) or not isinstance(shape.get("points"), list):
                continue
            points = [[float(p[0]), float(p[1])] for p in shape["points"][:4000]
                      if isinstance(p, (list, tuple)) and len(p) == 2 and all(_is_number(v) for v in p)]
            if shape.get("type") == "polygon" and len(points) >= 3:
                shapes.append({"type": "polygon", "points": points})
            elif shape.get("type") in ("stroke", "erase") and points:
                wide = shape.get("width")
                wide = float(wide) if _is_number(wide) else 20.0
                shapes.append({"type": shape["type"], "points": points, "width": max(2.0, min(2000.0, wide))})
        if not any(shape["type"] != "erase" for shape in shapes):
            continue
        kind = region["kind"]
        text = region.get("text") if isinstance(region.get("text"), str) else ""
        if kind == "mark":
            text = _first_mark(text)

        def number_of(key, low, high, default):
            value = region.get(key)
            return max(low, min(high, float(value))) if _is_number(value) else default

        clean.append({"id": str(region.get("id") or number)[:40], "kind": kind, "shapes": shapes[:200],
                      "text": "" if kind in TEXTLESS else text.replace("\r", "").strip(),
                      "fill": region.get("fill") if kind == "text" and region.get("fill") in BUBBLE_FILLS else "none",
                      "rotation": number_of("rotation", -180.0, 180.0, None), "scale": number_of("scale", 0.2, 4.0, 1.0),
                      "follow": kind in ("text", "sfx") and region.get("follow") is True,
                      "flip": region.get("flip") is True,
                      "look": _look_of(kind, region.get("look")),
                      "color": region.get("color") if kind in INKED and HEX_COLOR.match(str(region.get("color"))) else ""})
        clean[-1].update(_own_look(region, kind, clean[-1]["fill"] != "none", number_of))
        box = (region.get("template") or {}).get("box") if isinstance(region.get("template"), dict) else None
        if isinstance(box, list) and len(box) == 4 and all(_is_number(v) for v in box):
            # A bubble made from a template: its body's middle says which panel it is in, not its tail.
            clean[-1]["middle"] = [(float(box[0]) + float(box[2])) / 2.0, (float(box[1]) + float(box[3])) / 2.0]
        if len(clean) >= 40:
            break
    return clean


def _own_look(region, kind, filled, number_of):
    # type: (Dict, str, bool, Callable) -> Dict
    """What a region has of its own look, only the parts that count for its kind; see arrange()."""
    def color(key):
        return region.get(key) if HEX_COLOR.match(str(region.get(key))) else ""

    own = {}  # type: Dict
    if kind in ("text", "sfx"):
        own = {"font": region.get("font") if region.get("font") in list_fonts() else "",
               "mood": region.get("mood") if region.get("mood") in MOODS else "", "ink": color("ink")}
    if filled:
        own.update({"body": color("body"), "line": color("line"), "line_width": number_of("line_width", 0.0, 6.0, None)})
    if kind in SOFT_KINDS:
        own["soft"] = number_of("soft", 0.0, 1.0, 0.0)
    return dict((key, value) for key, value in own.items() if value not in ("", None) and (key != "soft" or value))


def _region_masks(areas, width, height, static=None, precious=None):
    """The area of every region as a mask. Each is also added to static and precious,
    when given: whatever is placed automatically keeps off the regions."""
    masks = []
    for area in areas:
        canvas = Image.new("L", (width, height), 0)
        pen = ImageDraw.Draw(canvas)
        for shape in area["shapes"]:
            points = [(x, y) for x, y in shape["points"]]
            if shape["type"] == "polygon":
                pen.polygon(points, fill=255)
            else:
                ink = 0 if shape["type"] == "erase" else 255  # shapes apply in the order they were drawn
                wide = shape["width"]
                if len(points) > 1:
                    pen.line(points, fill=ink, width=int(round(wide)))
                for x, y in points:  # round ends and joints
                    pen.ellipse((x - wide / 2.0, y - wide / 2.0, x + wide / 2.0, y + wide / 2.0), fill=ink)
        # A hand is not steady: round the outline off a little.
        soft = canvas.filter(ImageFilter.GaussianBlur(max(1.5, 0.004 * min(width, height))))
        mask = np.asarray(soft) > 127
        masks.append(mask)
        if static is not None:
            static |= mask
        if precious is not None:
            precious |= mask
    return masks


class _Area(object):
    """A region in the form the bubble fitter takes: a mask cut to its box, and where the box is."""

    def __init__(self, mask):
        ys, xs = np.nonzero(mask)
        self.y0, self.x0 = int(ys.min()), int(xs.min())
        self.body = mask[self.y0:int(ys.max()) + 1, self.x0:int(xs.max()) + 1]


def _region_look(style, filled, pal):
    """Text in a painted region is bubble text; on bare art it is caption text."""
    look = _fill_look(style) if filled else _caption_look(style, pal)
    look.bubble_size = LARGEST_SIZE  # as large as the area allows
    return look


def _place_region(height, area, mask, number, style, pal):
    """The scene item for a text fitted into a region."""
    filled = area["fill"] != "none"
    look = _region_look(style, filled, pal)
    room = mask
    scale = area.get("scale") or 1.0
    turn = math.radians(area.get("rotation") or 0.0)
    my, mx = ndi.center_of_mass(mask)
    if scale != 1.0 or turn:
        # The text is fitted in a frame of its own. Larger or smaller than the area gives:
        # the area is blown up, or shrunk, about its middle. Tilted: the area is turned back
        # by the tilt, so the lines are laid out level and fill the area once they are
        # turned with it. Each point of the frame reads the area at the point it came from.
        cos, sin = math.cos(turn) / scale, math.sin(turn) / scale
        matrix = np.array([[cos, -sin], [sin, cos]])  # rows and columns: y, x
        middle = np.array([my, mx])
        room = ndi.affine_transform(mask.astype(np.uint8), matrix, offset=middle - matrix.dot(middle), order=0) > 0
        if not room.any():
            room = mask
    lines, size, cx, cy = _fit_text(height, _Area(room), parse_text(area["text"], style.uppercase), look, False)
    if turn and room is not mask:
        # Back from the level frame to where the text stands on the image.
        dx, dy = cx - mx, cy - my
        cx = mx + dx * math.cos(turn) + dy * math.sin(turn)
        cy = my - dx * math.sin(turn) + dy * math.cos(turn)
    item = {"kind": "region", "id": "region:%s" % area["id"], "region": number, "text": area["text"],
            "lines": _plain(lines), "size": int(size), "cx": float(cx), "cy": float(cy), "fill": area["fill"]}
    if area.get("rotation") is not None:
        item["rotation"] = float(area["rotation"])
    return item


def _stroke_line(area):
    """(points, brush width) of the centre line of a region's longest brush stroke, evened
    out and smoothed; None if there is no stroke long enough to write along."""
    best = None
    for shape in area["shapes"]:
        if shape["type"] != "stroke" or len(shape["points"]) < 2:
            continue
        points = np.array(shape["points"], dtype=np.float64)
        length = float(np.hypot(*np.diff(points, axis=0).T).sum())
        if best is None or length > best[0]:
            best = (length, points, float(shape["width"]))
    if best is None or best[0] < 0.8 * best[2]:
        return None
    length, points, wide = best
    steps = np.hypot(*np.diff(points, axis=0).T)
    points = points[np.concatenate([[True], steps > 1e-6])]
    along = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(points, axis=0).T))])
    count = max(8, int(length / 4.0))
    marks = np.linspace(0.0, along[-1], count)
    line = np.stack([np.interp(marks, along, points[:, 0]), np.interp(marks, along, points[:, 1])], axis=1)
    # A hand shakes: average over about half the brush width. The ends are padded with
    # themselves so the line keeps its length.
    window = max(1, int(wide / 2.0 / max(along[-1] / count, 1e-6))) | 1
    if window > 1 and count > window:
        padded = np.pad(line, ((window // 2, window // 2), (0, 0)), mode="edge")
        kernel = np.ones(window) / window
        line = np.stack([np.convolve(padded[:, 0], kernel, mode="valid"),
                         np.convolve(padded[:, 1], kernel, mode="valid")], axis=1)
    # Text reads left to right: a stroke drawn leftwards is taken the other way round.
    run = line[-1] - line[0]
    if abs(run[0]) > abs(run[1]) and run[0] < 0:
        line = line[::-1]
    if area.get("flip"):
        line = line[::-1]  # asked for: the other way round, which also turns the letters over
    return line, wide


def _along_look(style, voice_name, pal):
    """The style of a text that runs along a stroke: straight here, the stroke bends it."""
    if voice_name == "sfx":
        look = voice(style, "sfx")
        look.opacity = style.sfx_opacity
        look.line_spacing += 1.2 * (0.14 + (0.07 if pal and pal.get("outer") else 0.0))
    elif voice_name == "bubble":
        look = _fill_look(style)
    else:
        look = _caption_look(style, pal)
    look.rotation = 0.0
    look.arc = 0.0
    return look


def _along_voice(area):
    return "sfx" if area["kind"] == "sfx" else ("bubble" if area["fill"] != "none" else "caption")


def _place_along(area, line, number, style, accent):
    """The scene item for a text that runs along a region's brush stroke."""
    points, wide = line
    voice_name = _along_voice(area)
    pal = palette(style, "sfx" if voice_name == "sfx" else "bubble" if voice_name == "bubble" else "caption", accent)
    look = _along_look(style, voice_name, pal)
    paragraphs = [[word for words in parse_text(area["text"], style.uppercase) for word in words]]
    length = float(np.hypot(*np.diff(points, axis=0).T).sum())
    size = max(8, int(0.6 * wide * (area.get("scale") or 1.0)))
    lines = layout(paragraphs, get_fonts(look, size), 1e9)
    long = lines[0][1] + 2 * _outline_room(look, size)  # an outline, if any, counts at both ends
    if long > 0.94 * length and size > 8:
        # Too long for the stroke at this size: as large as fits its length.
        size = max(8, int(size * 0.94 * length / long))
        lines = layout(paragraphs, get_fonts(look, size), 1e9)
    return {"kind": "path", "id": "region:%s" % area["id"], "region": number, "text": area["text"],
            "lines": _plain(lines), "size": int(size), "voice": voice_name, "fill": area["fill"],
            "path": [[round(float(x), 2), round(float(y), 2)] for x, y in points]}


def _draw_along(image, item, mask, style, accent, area):
    """Draw a text bent along its stroke: the straight text is cut into thin slices and
    each slice is set on the line, turned the way the line runs there."""
    size, voice_name = item["size"], item["voice"]
    if voice_name == "bubble":
        image = _paint_area(image, mask, item["fill"], style, size, area)
        pal = palette(style, "bubble", accent)
        dark = _dark_body(area)
        plain = (255, 255, 255) if dark else (0, 0, 0)
        ink = (pal["fill"] if dark else pal["ink"]) if pal else _own_color(style, "bubble", style.text_color, plain)
        paint = _fill_paint(style, ink, size, not dark, _own_second(style, "bubble", style.text_color2))
        look = _along_look(style, "bubble", None)
    else:
        pal = palette(style, "sfx" if voice_name == "sfx" else "caption", accent)
        look = _along_look(style, voice_name, pal)
        paint = _paint(style, voice_name, pal, size, look.font)
    layer = render_block(_lines(item), size, look, paint)
    bounds = layer.getbbox()
    if bounds is None:
        return image
    layer = layer.crop(bounds)
    points = np.array(item["path"], dtype=np.float64)
    along = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(points, axis=0).T))])
    length = along[-1]
    if length <= 0:
        return image

    def at(distance):
        distance = min(max(distance, 0.0), length)
        return np.interp(distance, along, points[:, 0]), np.interp(distance, along, points[:, 1])

    pad = layer.height + layer.width // 8 + 8
    canvas = Image.new("RGBA", (image.width + 2 * pad, image.height + 2 * pad), (0, 0, 0, 0))
    start = (length - layer.width) / 2.0  # the text sits in the middle of the stroke
    step = 3
    reach = max(6.0, 0.25 * size)  # the direction is read over this much of the line
    for left in range(0, layer.width, step):
        piece = layer.crop((max(0, left - 1), 0, min(layer.width, left + step + 1), layer.height))
        if piece.getbbox() is None:
            continue
        where = start + left + step / 2.0
        x, y = at(where)
        x0, y0 = at(where - reach)
        x1, y1 = at(where + reach)
        turned = piece.rotate(-math.degrees(math.atan2(y1 - y0, x1 - x0)), resample=Image.BICUBIC, expand=True)
        corner = (int(round(x - turned.width / 2.0)) + pad, int(round(y - turned.height / 2.0)) + pad)
        if 0 <= corner[0] <= canvas.width - turned.width and 0 <= corner[1] <= canvas.height - turned.height:
            canvas.alpha_composite(turned, corner)
    bent = canvas.crop((pad, pad, pad + image.width, pad + image.height))
    return Image.alpha_composite(image.convert("RGBA"), bent)


def _paint_area(image, mask, fill, style=None, size=0, area=None):
    """Paint a region as a bubble: a body with an outline around it. fill: "light", "dark" (a
    light outline), "black", "gray" or "blue" (an outline of the body's own color, so none
    shows), or "soft" (a blurred, half-clear patch with no outline). With style.bubble_glow,
    a glow round the bubble first, reaching out in proportion to the text size. area: the region,
    for a fill and an outline of its own."""
    area = area or {}
    if fill == "soft":
        patch = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(max(3.0, SOFT_AREA_BLUR * image.height)))
        return Image.alpha_composite(image.convert("RGBA"), _solid(parse_color(area.get("body"), SOFT_BODY), patch.point(lambda v: int(v * SOFT_AREA_ALPHA))))
    if fill in FLAT_THEMES:
        body, line = THEME_BODIES[fill], THEME_BODIES[fill]
    else:
        body, line = ((14, 14, 18), (245, 245, 245)) if fill == "dark" else ((250, 250, 250), (15, 15, 15))
    wide = max(2, int(round(0.004 * image.height)))
    thick = area.get("line_width")
    if thick is not None:
        wide = int(round(wide * thick))
    if area.get("body"):
        body = parse_color(area["body"], body)
        if fill in FLAT_THEMES:
            line = body  # these have no outline of their own: none shows on another fill either
    line = parse_color(area.get("line"), line)
    # binary_dilation takes 0 for "until nothing changes": no outline is the mask itself.
    edge = Image.fromarray(((ndi.binary_dilation(mask, iterations=wide) if wide > 0 else mask) * 255).astype(np.uint8))
    if style is not None and style.bubble_glow > 0:
        auto = body if fill in ("gray", "blue") else (255, 255, 255)
        reach = max(2.0, GLOW_REACH * max(size, MARK_FLOOR) * style.bubble_glow)
        halo = edge.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(max(2.0, reach * 0.45)))
        image = Image.alpha_composite(image.convert("RGBA"), _solid(parse_color(style.bubble_glow_color, auto),
                                                                     halo.point(lambda v: min(255, int(v * 1.8)))))
    fill = Image.fromarray((mask * 255).astype(np.uint8))
    soft = ImageFilter.GaussianBlur(0.8)
    painted = Image.alpha_composite(_solid(line, edge.filter(soft)), _solid(body, fill.filter(soft)))
    return Image.alpha_composite(image.convert("RGBA"), painted)


def _draw_region(image, item, mask, style, accent, area):
    size = item["size"]
    if item["fill"] == "none":
        pal = palette(style, "caption", accent)
        look = _region_look(style, False, pal)
        look.rotation = item.get("rotation", look.rotation)
        paint = _paint(style, "caption", pal, size, look.font)
        return paste_centered(image, render_block(_lines(item), size, look, paint), item["cx"], item["cy"])
    dark = _dark_body(area)
    image = _paint_area(image, mask, item["fill"], style, size, area)
    pal = palette(style, "bubble", accent)
    plain = (255, 255, 255) if dark else (0, 0, 0)
    ink = (pal["fill"] if dark else pal["ink"]) if pal else _own_color(style, "bubble", style.text_color, plain)
    look = _region_look(style, True, None)
    look.rotation = item.get("rotation", look.rotation)
    paint = _fill_paint(style, ink, size, not dark, _own_second(style, "bubble", style.text_color2))
    return paste_centered(image, render_block(_lines(item), size, look, paint), item["cx"], item["cy"])


def _sfx_units(word):
    """The width of a sound effect in letters, estimated without a font."""
    return sum(0.95 if ch in SYMBOLS else 0.3 if ch.isspace() else 0.5 for ch in word.replace("*", ""))


def _region_pin(area, mask):
    """The pin that puts a region's sound effect into it: its middle, the size that fills it, its tilt if set."""
    ys, xs = np.nonzero(mask)
    box_w, box_h = xs.max() - xs.min() + 1, ys.max() - ys.min() + 1
    word, count = _repeat(area["text"])
    size = min(box_w / (_sfx_units(word) + 0.8), box_h / (1.4 if count == 1 else 0.75 * count + 0.8))
    cy, cx = ndi.center_of_mass(mask)
    pin = {"cx": float(cx), "cy": float(cy), "size": max(10, int(size * 0.9 * (area.get("scale") or 1.0)))}
    if area.get("rotation") is not None:
        pin["rotation"] = float(area["rotation"])
    return pin


def _pin(pin):
    """A pin with only the numbers it may carry; {} for anything else."""
    clean = {}
    if isinstance(pin, dict):
        for key in ("cx", "cy", "size", "rotation", "reach"):
            value = pin.get(key)
            if _is_number(value):
                clean[key] = float(value)
        if "size" in clean:
            clean["size"] = max(8, min(2000, int(round(clean["size"]))))
        if "cx" not in clean or "cy" not in clean:
            clean.pop("cx", None)
            clean.pop("cy", None)
        if isinstance(pin.get("tall"), bool):
            clean["tall"] = pin["tall"]
    return clean


def _plain(lines):
    """Laid-out lines as plain lists, for the scene: [[[word, emphasized, width, glued], ...], width]."""
    return [[[[word, bool(emph), float(word_w), bool(glue)] for word, emph, word_w, glue in words], float(line_w)]
            for words, line_w in lines]


def _lines(item):
    """The lines of a scene item in the form the renderer takes."""
    return [([tuple(word) for word in words], line_w) for words, line_w in item["lines"]]


def _obstacles(rgb, bubbles, with_people):
    """(static, precious, characters known): what text must keep off.

    static: the bubbles found in the art and, when asked for and known, the characters.
    precious: what must not be covered even when there is no free place: bubbles and heads.
    """
    static = np.zeros(rgb.shape[:2], dtype=bool)
    for bubble in bubbles:
        h, w = bubble.filled.shape
        static[bubble.y0:bubble.y0 + h, bubble.x0:bubble.x0 + w] |= bubble.filled
    precious = static.copy()
    known = None
    if with_people:
        people = person_mask(rgb)
        known = people is not None
        if people is not None:
            static |= people
            precious |= _heads(people)
    return static, precious, known


def _reserve(taken, box):
    """Mark a box (x0, y0, x1, y1), or nothing for None, in the mask of places already used."""
    if box is not None:
        x0, y0, x1, y1 = box
        taken[max(0, y0):max(0, y1), max(0, x0):max(0, x1)] = True


# ---------------------------------------------------------------- looks and colors# ---------------------------------------------------------------- looks and colors

def _heads(people):
    """The top part of every character in a person mask: roughly the head and hair."""
    labels, count = ndi.label(people)
    heads = np.zeros_like(people)
    smallest = 0.01 * people.size
    for index, box in enumerate(ndi.find_objects(labels), start=1):
        rows, cols = box
        if (rows.stop - rows.start) * (cols.stop - cols.start) < smallest:
            continue
        top = slice(rows.start, rows.start + max(1, int(0.28 * (rows.stop - rows.start))))
        heads[top, cols] |= labels[top, cols] == index
    return heads


def voice(style, which):
    """The style for one kind of text (bubble, caption, sfx): its font and its mood."""
    look = copy.copy(style)
    if which == "caption" and style.caption_font:
        look.font = style.caption_font
    elif which == "sfx":
        look.font = style.sfx_font or style.font
    mood = MOODS.get(getattr(style, which + "_mood", "custom"))
    if mood:
        for key, value in mood.items():
            setattr(look, key, value)
    return look


def _outline_px(wide, size):
    """An outline width in pixels: `wide` is a fraction of the font size; none for 0 or less."""
    return max(1, int(round(size * wide))) if wide > 0 else 0


def _outline_room(look, size):
    """The pixels to keep free around text of this look for its outline; 0 unless _fill_look set it."""
    return _outline_px(getattr(look, "outline_room", 0.0), size)


def _fill_look(style, which="bubble"):
    """The style of text that sits on a bubble fill: a bubble found in the art, a painted
    area, a balloon drawn for the caption (which="caption").

    An outline (style.bubble_stroke_width) makes the letters larger than the fitting
    measures them. The room for it is reserved here, once, for everything that fits or
    measures such text: the lines stand further apart, as the caption's do, and
    look.outline_room tells the fitting to keep that much clear around each line, so the
    outline stays inside the bubble. Without an outline the look is the plain voice.
    """
    look = voice(style, which)
    wide = style.bubble_stroke_width
    if wide > 0:
        look.line_spacing += 1.2 * wide
        look.outline_room = wide  # fraction of the font size, see _outline_room
    return look


def _fill_paint(style, ink, size, fill_light, fill2=None):
    # type: (Style, Tuple, int, bool, Optional[Tuple]) -> Paint
    """The colors of text on a bubble fill: its ink and, when asked for, an outline.

    fill_light: is the fill the text sits on a light one?
    fill2: the bottom color of a gradient from the ink, if the text has one.

    The outline color is taken as it is with any color preset (it is not one of the
    "custom" color fields, so no _own_color here). "auto" goes by the fill, not by the
    ink: black on a light fill, white on a dark one. The ink is already chosen against
    the fill (dark on light, light on dark), so an outline chosen against the ink would
    have the color of the fill and vanish into it; the outline is there to part the
    letters from the fill. Black ink on a light fill only gets bolder letters from it.
    """
    stroke_px = _outline_px(style.bubble_stroke_width, size)
    if not stroke_px:
        return Paint(ink, fill2=fill2, angle=style.gradient_angle)
    auto = (0, 0, 0) if fill_light else (255, 255, 255)
    return Paint(ink, parse_color(style.bubble_stroke_color, auto), stroke_px, fill2=fill2, angle=style.gradient_angle)


def palette(style, which, accent):
    """The color preset for one kind of text: a dict, or None for the plain defaults."""
    spec = PALETTES.get(getattr(style, which + "_colors", "auto"))
    if spec == "custom":
        return None  # no preset: the color fields decide, see _own_color
    return accent if spec == "accent" else spec


def _own_color(style, which, value, default):
    """A color field (text_color and the like): it counts only with the colors set to "custom"."""
    if getattr(style, which + "_colors", "auto") != "custom":
        return default
    return parse_color(value, default)


def _own_second(style, which, value):
    # type: (Style, str, str) -> Optional[Tuple[int, int, int]]
    """The bottom color of a gradient (text_color2 and the like), or None for a single color.

    Like _own_color it counts only with the colors set to "custom"; "auto" or anything
    that is not a color leaves the text one color, as it was before gradients of your own."""
    if getattr(style, which + "_colors", "auto") != "custom":
        return None
    return _optional_color(value)


def _marks_paint(style, paint):
    # type: (Style, Paint) -> Paint
    """The paint the marks around a text are drawn with: the text's own, or a color of your own
    (style.extras_color) with an outline that parts it from the art."""
    color = _optional_color(style.extras_color)
    if color is None:
        return paint
    return Paint(color, (0, 0, 0) if _brightness(color) > 128 else (255, 255, 255))


def _optional_color(value):
    # type: (str) -> Optional[Tuple[int, int, int]]
    """A color field that may be left to the script: its color, or None for "auto" and anything that is no color."""
    color = parse_color(value, NOT_A_COLOR)
    return None if color == NOT_A_COLOR else color


def accent_palette(rgb):
    """Colors taken from the art: its strongest saturated hue. None if the art is gray."""
    pixels = rgb[::4, ::4].reshape(-1, 3).astype(np.float32) / 255.0
    high = pixels.max(axis=1)
    low = pixels.min(axis=1)
    spread = high - low
    saturation = np.where(high > 0, spread / np.maximum(high, 1e-6), 0)
    keep = (saturation > 0.35) & (high > 0.35)
    if keep.sum() < 50:
        return None
    r, g, b = pixels[keep, 0], pixels[keep, 1], pixels[keep, 2]
    top, delta = high[keep], np.maximum(spread[keep], 1e-6)
    hue = np.where(top == r, ((g - b) / delta) % 6, np.where(top == g, (b - r) / delta + 2,
                                                             (r - g) / delta + 4)) / 6.0
    weights = saturation[keep] * top
    counts, edges = np.histogram(hue, bins=36, range=(0, 1), weights=weights)
    peak = int(counts.argmax())
    center = (edges[peak] + edges[peak + 1]) / 2.0

    def color(s, v):
        return tuple(int(round(c * 255)) for c in colorsys.hsv_to_rgb(center, s, v))

    return dict(fill=color(0.55, 1.0), stroke=color(0.85, 0.14), ink=color(0.85, 0.6))


def _brightness(color):
    return color[0] * 0.299 + color[1] * 0.587 + color[2] * 0.114


def _bubble_ink(style, bubble, pal):
    """Text color inside a found bubble."""
    light = _brightness(bubble.color) > 128
    plain = (0, 0, 0) if light else (getattr(bubble, "outline_color", None) or (255, 255, 255))
    if pal is None:
        return _own_color(style, "bubble", style.text_color, plain)
    return pal["ink"] if light else pal["fill"]


def _paint(style, which, pal, size, font=None):
    """Colors and outline widths for a caption or a sound effect, with a sound effect's glow."""
    paint = _paint_plain(style, which, pal, size, font)
    if which == "sfx" and style.sfx_glow > 0:
        paint.glow = parse_color(style.sfx_glow_color, paint.glow or paint.fill)
        paint.glow_power = style.sfx_glow
    return paint


def _paint_plain(style, which, pal, size, font=None):
    """Colors and outline widths for a caption or a sound effect."""
    stroke_px = int(round(size * max(0.0, style.stroke_width if which == "caption" else 0.14)))
    shadow = style.shadow if which == "caption" else 0.0
    if pal is None:
        fill = _own_color(style, which, style.text_color if which == "caption" else style.sfx_color,
                          (255, 255, 255))
        stroke = (0, 0, 0) if _brightness(fill) > 128 else (255, 255, 255)
        if which == "caption":
            stroke = _own_color(style, which, style.stroke_color, stroke)
        second = style.text_color2 if which == "caption" else style.sfx_color2
        return Paint(fill, stroke, stroke_px, fill2=_own_second(style, which, second), shadow=shadow,
                     angle=style.gradient_angle)
    # A colored fill needs body: on a thin font the outlines would be wider than the
    # letters and drown the color. Thicken the fill and keep the outlines modest.
    bold_px = 0
    thin = 0.1 - stem_ratio(font or style.font)
    if thin > 0:
        bold_px = int(round(thin * size * 0.55))
        stroke_px = min(stroke_px, max(2, int(round(size * 0.07))))
    outer = pal.get("outer")
    outer_px = max(2, int(round(size * (0.05 if thin > 0 else 0.07)))) if outer else 0
    return Paint(pal["fill"], pal.get("stroke"), stroke_px, outer, outer_px, pal.get("fill2"),
                 pal.get("glow"), shadow, bold_px, style.gradient_angle)


# ---------------------------------------------------------------- bubbles

def _assign(lines, count, fit):
    """Map text lines to bubbles, in order.

    fit(index, text) returns a layout, or None if the text does not fit that bubble;
    the line then tries the next bubble. An empty line uses up one bubble; a line that
    fits no bubble uses up none.
    Returns ([(bubble index, layout, line)], leftover lines).
    """
    taken = [False] * count
    plans = []
    rest = []
    for line in lines:
        placed = False
        passed = []
        for index in range(count):
            if taken[index]:
                continue
            taken[index] = True
            passed.append(index)
            if not line:
                placed = True
                break
            result = fit(index, line)
            if result is not None:
                plans.append((index, result, line))
                placed = True
                break
        if not placed and line:
            rest.append(line)
            # It fits nowhere: the bubbles it passed over stay free for the next lines.
            for index in passed:
                taken[index] = False
    return plans, rest


def font_sample(style, text="", size=(640, 110)):
    """A strip showing the font both ways: in a bubble and as a caption."""
    first = [line.strip() for line in (text or "").split("\n") if line.strip()]
    paragraphs = parse_text(first[0] if first else SAMPLE_TEXT, style.uppercase)
    width, height = size
    image = Image.new("RGB", size, (112, 118, 126))
    pad = max(3, height // 14)
    ImageDraw.Draw(image).rounded_rectangle([pad, pad, width // 2 - pad, height - pad],
                                            radius=height // 4, fill=(250, 250, 250),
                                            outline=(15, 15, 15), width=max(2, height // 28))
    font_size = int(height * 0.36)
    while True:
        lines = layout(paragraphs, get_fonts(style, font_size), 10 ** 6)
        if block_size(lines, font_size, style)[0] <= width / 2.0 - 6 * pad or font_size <= 8:
            break
        font_size -= 2
    image = paste_centered(image, render_block(lines, font_size, style, Paint((0, 0, 0))),
                           width * 0.25, height / 2.0)
    free = render_block(lines, font_size, style, _paint(style, "caption", None, font_size))
    return paste_centered(image, free, width * 0.75, height / 2.0).convert("RGB")


def _fits(lines, size, style, inner, cy, cx):
    heights = line_heights(lines, size, style)
    room = _outline_room(style, size)  # an outline reaches this far beyond the letters, on every side
    top = cy - sum(heights) / 2.0
    for index, (words, width) in enumerate(lines):
        line_top = top
        top += heights[index]
        if not words:
            continue
        ink = int(heights[index] / style.line_spacing * CAP_HEIGHT)
        y0 = int(line_top + (heights[index] - ink) / 2.0) - room
        y1 = y0 + ink + 2 * room
        x0 = int(cx - width / 2.0) - room
        x1 = int(math.ceil(cx + width / 2.0)) + room
        if y0 < 0 or x0 < 0 or y1 > inner.shape[0] or x1 > inner.shape[1]:
            return False
        if inner[y0:y1, x0:x1].mean() < SOLID_SHARE:
            return False
    return True


def _room_for(paragraphs, fonts, size, style, area):
    # type: (List[List[Tuple]], Tuple, int, Style, int) -> bool
    """Can the text fit at all, however it is broken, in a bubble with `area` pixels of room?

    A cheap test run before the layouts are tried: _fits wants every line's box almost
    solid inside the room, so the room cannot be smaller than the words laid side by side
    at the height of their capitals. Text far too long for its bubble fails it at once at
    every size, instead of being broken into lines in a dozen ways at each of sixty sizes.
    With an outline the boxes of neighbouring lines overlap and the sum is no bound: True.
    """
    if _outline_room(style, size):
        return True
    base, big = fonts
    letters = sum(text_width(big if emph else base, word) for para in paragraphs for word, emph, _ in para)
    return area >= SOLID_SHARE * max(0.0, CAP_HEIGHT * size - 1) * letters  # the -1: ink is rounded down


class _Line(object):
    """One line of the bubbles text, and what it asks for its own bubble.

    "[6]Go on,|ask nicely." has a size of its own, 6 (% of image height, the unit of
    Style.bubble_size), and two lines broken by hand. Both marks are optional, and a line
    without them reads as it always did. Neither character means anything else in a text:
    "*" marks emphasis, "-" a place to break a word, "<3" a heart, and no mark is drawn for
    "|", "[" or "]". The size is in square brackets and not in braces because a host that
    expands "{a|b}" in its text fields would otherwise read a size followed by a break.
    """

    def __init__(self, raw):
        # type: (str) -> None
        self.size = None  # type: Optional[float]
        body = raw
        mark = SIZE_MARK.match(raw)
        if mark:
            self.size = min(LARGEST_SIZE, float(mark.group(1).replace(",", ".")))
            body = raw[mark.end():]
        parts = [part for part in (piece.strip() for piece in body.split(LINE_BREAK)) if part]
        self.broken = len(parts) > 1       # are there line breaks typed by hand?
        self.wrapped = " ".join(parts)     # the text for automatic wrapping
        self.stacked = "\n".join(parts)    # the text with its breaks, as parse_text() reads them


def _fit_line(image_height, bubble, line, style, strict):
    # type: (int, Bubble, _Line, Style, bool) -> Optional[Tuple[Tuple, bool]]
    """Fit one line of the bubbles text into a bubble: (the fit as _fit_text gives it, were
    the breaks typed by hand kept), or None if it does not fit this bubble.

    A size of its own replaces style.bubble_size for this bubble. Whoever typed it meant this
    bubble, so the line is written there however small it has to be, as with spill off.
    Breaks typed by hand that do not fit are given up for automatic wrapping, and the caller
    is told, so it can say so.
    """
    if line.size is not None:
        style = copy.copy(style)
        style.bubble_size = line.size
        strict = False
    if line.broken:
        fixed = _fit_broken(image_height, bubble, parse_text(line.stacked, style.uppercase), style, strict)
        if fixed is not None:
            return fixed, True
    result = _fit_bubble(image_height, bubble, line.wrapped, style, strict)
    return None if result is None else (result, not line.broken)


def _has_emphasis(paragraphs):
    # type: (List[List[Tuple]]) -> bool
    return any(emph for words in paragraphs for _, emph, _ in words)


def _without_emphasis(paragraphs):
    # type: (List[List[Tuple]]) -> List[List[Tuple]]
    return [[(word, False, glue) for word, _, glue in words] for words in paragraphs]


def _fit_broken(image_height, bubble, paragraphs, style, strict):
    # type: (int, Bubble, List[List[Tuple]], Style, bool) -> Optional[Tuple]
    """The largest size at which text fits a bubble with exactly the line breaks it came with,
    one line per paragraph: (lines, size, cx, cy) as _fit_text gives it, or None.

    Nothing is weighed here: the breaks are given, so the largest size that fits is the
    answer, and the sizes are tried pixel by pixel. As in _fit_bubble, emphasis is given up
    before the text is.
    """
    if strict and len(paragraphs) > MAX_LINES:
        return None
    inner, cy, cx, _ = _inner(bubble, style)
    smallest, largest = _size_range(image_height, style, strict)
    attempts = [paragraphs]
    if _has_emphasis(paragraphs):
        attempts.append(_without_emphasis(paragraphs))
    for attempt in attempts:
        for size in range(largest, smallest - 1, -1):
            lines = layout(attempt, get_fonts(style, size), float("inf"))
            if _fits(lines, size, style, inner, cy, cx):
                return lines, size, bubble.x0 + cx, bubble.y0 + cy
    return None


def _fit_bubble(image_height, bubble, text, style, strict):
    """_fit_text, and when *emphasis* is all that keeps the text out of the bubble, without it."""
    paragraphs = parse_text(text, style.uppercase)
    result = _fit_text(image_height, bubble, paragraphs, style, strict)
    if result is None and _has_emphasis(paragraphs):
        paragraphs = _without_emphasis(paragraphs)
        result = _fit_text(image_height, bubble, paragraphs, style, strict)
    # Still out: break the longest word with a hyphen, then the two longest, then three.
    # A broken word can only help when it lands on two lines, so no hyphen is ever
    # shown inside a line.
    for count in (1, 2, 3):
        if result is not None:
            break
        broken = _hyphenated(paragraphs, count)
        if broken is None:
            break
        result = _fit_text(image_height, bubble, broken, style, strict)
    return result


VOWELS = u"AEIOUYaeiouy\u0410\u0415\u0401\u0418\u041e\u0423\u042b\u042d\u042e\u042f\u0430\u0435\u0451\u0438\u043e\u0443\u044b\u044d\u044e\u044f"


def _split_word(word):
    """("unbe-", "lievable") for a long word, or None. The break is near the middle, after a
    vowel that a consonant follows where there is one, with three letters or more on each side."""
    letters = [i for i, ch in enumerate(word) if ch.isalpha()]
    if len(letters) < 6 or "-" in word:
        return None
    places = letters[3:len(letters) - 2]  # index of the first letter of the second half
    middle = (letters[0] + letters[-1] + 1) / 2.0

    def badness(i):
        natural = word[i - 1] in VOWELS and word[i] not in VOWELS
        return abs(i - middle) + (0.0 if natural else 1.5)

    places = [i for i in places if word[i - 1].isalpha()]
    if not places:
        return None
    at = min(places, key=badness)
    return word[:at] + "-", word[at:]


def _hyphenated(paragraphs, count):
    """The paragraphs with their `count` longest words broken in two, or None if there are
    fewer words that can be broken."""
    words = [(len(word), p, i) for p, para in enumerate(paragraphs) for i, (word, _, glue) in enumerate(para)
             if not glue and _split_word(word)]
    words.sort(key=lambda item: -item[0])
    if len(words) < count:
        return None
    chosen = set((p, i) for _, p, i in words[:count])
    result = []
    for p, para in enumerate(paragraphs):
        pieces = []
        for i, (word, emph, glue) in enumerate(para):
            if (p, i) in chosen:
                head, tail = _split_word(word)
                pieces.extend([(head, emph, glue), (tail, emph, True)])
            else:
                pieces.append((word, emph, glue))
        result.append(pieces)
    return result


def _inner(bubble, style):
    # type: (Bubble, Style) -> Tuple[np.ndarray, float, float, int]
    """Where text may stand in a bubble: (the mask of its body without the gap to the edge,
    the mask's middle as cy and cx, the width of the body), all in the bubble's own box."""
    body = bubble.body
    ys, xs = np.nonzero(body)
    body_h = ys.max() - ys.min() + 1
    body_w = xs.max() - xs.min() + 1
    margin = max(2.0, style.margin * min(body_h, body_w))
    inner = ndi.distance_transform_edt(np.pad(body, 1))[1:-1, 1:-1] > margin
    if not inner.any():
        inner = body
    cy, cx = ndi.center_of_mass(inner)
    return inner, cy, cx, body_w


def _size_range(image_height, style, strict):
    # type: (int, Style, bool) -> Tuple[int, int]
    """(smallest, largest) font size in pixels to try in a bubble. strict: nothing below the
    readable minimum, style.bubble_min_size."""
    smallest = max(FLOOR_PX, int(FLOOR_SIZE * image_height))
    if strict:
        smallest = max(smallest, int(round(style.bubble_min_size / 100.0 * image_height)))
    largest = style.bubble_size if _is_number(style.bubble_size) else Style().bubble_size  # not NaN, not infinity
    return smallest, max(smallest, int(min(largest, LARGEST_SIZE) / 100.0 * image_height))


def _fit_text(image_height, bubble, paragraphs, style, strict):
    """Largest layout of text that fits the bubble: (lines, size, cx, cy).

    Several ways to break the lines are tried, at the largest size that fits and a
    little below it. The winner balances size against shape: a layout close to a
    diamond (short lines at the top and bottom, long in the middle) may win over a
    slightly bigger one that stacks single words or leaves a lone last word.

    strict: return None when it only fits below the readable minimum. Otherwise fall
    back to the smallest size even if it overflows.
    """
    inner, cy, cx, body_w = _inner(bubble, style)
    area = int(inner.sum())
    smallest, size = _size_range(image_height, style, strict)
    largest = None   # the largest size at which anything fits
    best = None      # (quality, lines, size)
    while True:
        fonts = get_fonts(style, size)
        candidates = []
        if _room_for(paragraphs, fonts, size, style, area):
            candidates = [layout(paragraphs, fonts, body_w * fraction)
                          for fraction in (0.95, 0.82, 0.7, 0.58, 0.46)]
            candidates += [layout_shaped(paragraphs, fonts, count) for count in range(2, 7)]
        for lines in candidates:
            if lines is None or not _fits(lines, size, style, inner, cy, cx):
                continue
            if strict and len(lines) > MAX_LINES:
                continue
            if largest is None:
                largest = size
            quality = size / float(largest) - SHAPE_WEIGHT * shape_score(lines)
            if best is None or quality > best[0]:
                best = (quality, lines, size)
        # Keep looking a little below the largest fit: a better shape may be worth it.
        if largest is not None and (size <= smallest or size * SHRINK < largest * SHAPE_REACH):
            return best[1], best[2], bubble.x0 + cx, bubble.y0 + cy
        if size <= smallest:
            if strict:
                return None
            return layout(paragraphs, fonts, body_w * 0.82), size, bubble.x0 + cx, bubble.y0 + cy
        size = max(smallest, min(size - 1, int(size * SHRINK)))


# ---------------------------------------------------------------- caption

def _anchor(placement, box_w, box_h, width, height):
    """Center of a box for a named placement."""
    edge = int(0.04 * height)
    cx = width / 2.0
    if placement.endswith("left"):
        cx = edge + box_w / 2.0
    elif placement.endswith("right"):
        cx = width - edge - box_w / 2.0
    cy = height / 2.0
    if placement.startswith("top"):
        cy = edge + box_h / 2.0
    elif placement.startswith("bottom"):
        cy = height - edge - box_h / 2.0
    return cx, cy


def _caption_look(style, pal):
    """The caption's style. Outlines make the lines taller: leave room for them."""
    look = voice(style, "caption")
    look.line_spacing += 1.2 * (max(0.0, style.stroke_width) + (0.07 if pal and pal.get("outer") else 0.0))
    return look


def _draw_caption(image, item, style, pal, precious):
    look = _caption_look(style, pal)
    look.rotation = item.get("rotation", look.rotation)
    size = item["size"]
    paint = _paint(style, "caption", pal, size, look.font)
    layer = render_block(_lines(item), size, look, paint)
    layer = decorate(layer, EXTRAS.get(style.caption_extras), size, _marks_paint(style, paint), style.seed, precious,
                     (item["cx"], item["cy"]))
    return paste_centered(image, layer, item["cx"], item["cy"])


def _place_free(rgb, text, placement, style, static, pal, energy, precious=None, pin=None):
    """The scene item for the free text: a caption, or a balloon drawn for it."""
    pin = pin or {}
    if style.caption_bubble != "none":
        return _place_balloon(rgb, text, placement, style, static, energy, precious, pin)
    height, width = rgb.shape[:2]
    look = _caption_look(style, pal)
    look.rotation = pin.get("rotation", look.rotation)
    paragraphs = parse_text(text, style.uppercase)
    full = pin["size"] if "size" in pin else max(8, int(style.free_size / 100.0 * height))
    # A size set by hand is kept: no smaller one is tried to find a clear place.
    factors = (1.0,) if "size" in pin else (1.0, 0.85, 0.72)
    reach = 0.46 if "-" in placement else 0.88

    def fitted(size, reach):
        while True:
            lines = layout(paragraphs, get_fonts(look, size), width * reach)
            block_w, block_h = block_size(lines, size, look)
            # A size set by hand is taken as it is, even if the block comes out large.
            if (block_h <= height * 0.36 and block_w <= width * (reach + 0.04)) or size <= 8 or "size" in pin:
                if look.rotation or look.arc or look.line_tilt:
                    # Tilted or bent, the text takes more room than its straight block:
                    # measure what is really drawn, so the place is chosen for that.
                    drawn = render_block(lines, size, look, _paint(style, "caption", pal, size, look.font)).getbbox()
                    if drawn:
                        block_w, block_h = max(block_w, drawn[2] - drawn[0]), max(block_h, drawn[3] - drawn[1])
                return lines, size, block_w, block_h
            size = max(8, min(size - 1, int(size * 0.92)))

    if "cx" in pin:
        # A place set by hand: the line breaks stay as wide as they were when it was pinned.
        reach = 0.46 if pin.get("reach", 0.88) < 0.5 else 0.88
        lines, size, block_w, block_h = fitted(full, reach)
    elif placement == "auto":
        # A band at the top or the bottom, or a narrower block in a corner; if none of
        # them is clear of bubbles and characters, the same a little smaller. The calmest
        # clear one wins. If nothing is clear, the full-size one that covers the least,
        # a head counting most: a caption across the legs is fine, across the face it is not.
        options = []  # (smaller, narrow, cost, clear, name, fit), in order of preference
        for factor in factors:
            for names, wide in ((("top", "bottom"), 0.88),
                                (("top-left", "top-right", "bottom-left", "bottom-right"), 0.46)):
                fit = fitted(max(8, int(full * factor)), wide)
                for name in names:
                    cx, cy = _anchor(name, fit[2], fit[3], width, height)
                    x0, y0 = int(cx - fit[2] / 2.0), int(cy - fit[3] / 2.0)
                    rows = (max(0, y0), min(height, y0 + int(fit[3])))
                    cols = slice(max(0, x0), max(0, x0 + int(fit[2])))
                    covered = static[rows[0]:rows[1], cols]
                    share = float(covered.mean()) if covered.size else 1.0
                    total = edge_energy(rgb, *rows) + 1000.0 * share
                    clear = share < 0.02
                    if precious is not None:
                        total += 3000.0 * float(precious[rows[0]:rows[1], cols].mean())
                        # A small bubble is far below 2% of the block: none of it may be
                        # touched, the outline and the shadow around the letters included.
                        pad = int(0.5 * fit[1])
                        if precious[max(0, rows[0] - pad):rows[1] + pad,
                                    max(0, x0 - pad):max(0, x0 + int(fit[2]) + pad)].any():
                            clear = False
                            total += 400.0  # when nothing is clear: rather on a body than on a bubble
                    options.append((factor < 1.0, wide < 0.5, total, clear, name, fit))
            if any(option[3] for option in options):
                break
        clear = [option for option in options if option[3]]
        if clear:
            kind = clear[0][:2]
            best = min((option for option in clear if option[:2] == kind), key=lambda option: option[2])
        else:
            best = min((option for option in options if not option[0]), key=lambda option: option[2])
        placement, (lines, size, block_w, block_h) = best[4], best[5]
        reach = 0.46 if best[1] else 0.88
    else:
        lines, size, block_w, block_h = fitted(full, reach)
    if "cx" in pin:
        cx, cy = min(max(pin["cx"], 0.0), float(width)), min(max(pin["cy"], 0.0), float(height))
    else:
        cx, cy = _anchor(placement, block_w, block_h, width, height)
    box = [int(cx - block_w / 2.0 - size), int(cy - block_h / 2.0 - size * 0.5),
           int(cx + block_w / 2.0 + size), int(cy + block_h / 2.0 + size * 0.5)]
    return {"kind": "caption", "id": "caption", "text": text, "placement": placement, "lines": _plain(lines),
            "size": int(size), "cx": float(cx), "cy": float(cy), "box": box, "rotation": float(look.rotation),
            "reach": reach}


def _covered(static, precious, x, y, box_w, box_h):
    """How much of a box lies on bubbles and characters; heads and bubbles count four times."""
    rows, cols = slice(max(0, int(y)), max(0, int(y + box_h))), slice(max(0, int(x)), max(0, int(x + box_w)))
    part = static[rows, cols]
    if not part.size:
        return 1.0
    score = float(part.mean())
    if precious is not None:
        score += 3.0 * float(precious[rows, cols].mean())
    return score


def _drawn_bubble(paragraphs, look, style, size, width, height, tall=False):
    """Lay the text out and draw a bubble around it, trimmed to what is drawn.

    tall: a narrow bubble with more lines, for the strips of background beside a character.
    """
    shares, counts, aspect = ((0.12, 0.16, 0.2), range(3, 9), 0.75) if tall else ((0.24, 0.32, 0.42), range(2, 7), 1.7)
    while True:
        fonts = get_fonts(look, size)
        candidates = [layout(paragraphs, fonts, width * share) for share in shares]
        candidates += [shaped for shaped in (layout_shaped(paragraphs, fonts, n) for n in counts)
                       if shaped is not None and block_size(shaped, size, look)[0] <= width * 0.46]

        def unfit(candidate):
            # A good bubble is a diamond of text, about 1.7 times wider than tall (or
            # taller than wide when a tall one is asked for).
            w, h = block_size(candidate, size, look)
            return shape_score(candidate) + 0.3 * abs(math.log(max(w, 1.0) / (aspect * max(h, 1.0))))

        lines = min(candidates, key=unfit)
        block_w, block_h = block_size(lines, size, look)
        if (block_w <= width * 0.5 and block_h <= height * 0.3) or size <= 8:
            break
        size = max(8, min(size - 1, int(size * 0.92)))
    fill_mask, outline, bx, by = _balloon_shape(lines, size, look, style)
    return lines, size, fill_mask, outline, bx, by


def _balloon_shape(lines, size, look, style):
    """The bubble drawn around laid-out text, trimmed to what is drawn: (fill, outline, text x, text y)."""
    block_w, block_h = block_size(lines, size, look)
    block_w += 2 * _outline_room(look, size)  # the bubble is drawn around the letters with their outline
    fill_mask, outline, (bx, by) = bubble_shape(style.caption_bubble, block_w, block_h, size,
                                                style.caption_tail, style.seed, style.caption_tail_angle)
    # The bubble is placed by what is drawn, tail and spikes included.
    bounds = outline.getbbox() or fill_mask.getbbox()  # a soft bubble has no outline: its fill is the box
    if bounds:
        fill_mask, outline = fill_mask.crop(bounds), outline.crop(bounds)
        bx, by = bx - bounds[0], by - bounds[1]
    return fill_mask, outline, bx, by


def _place_balloon(rgb, text, placement, style, static, energy, precious=None, pin=None):
    """The scene item for a caption inside a bubble drawn for it."""
    pin = pin or {}
    height, width = rgb.shape[:2]
    look = _fill_look(style, "caption")
    paragraphs = parse_text(text, style.uppercase)
    full = pin["size"] if "size" in pin else max(8, int(style.free_size / 100.0 * height))
    sized = "size" in pin  # a size set by hand is kept: no smaller one is tried
    tall = False
    if "cx" in pin:
        # A place set by hand: the bubble keeps the shape it had when it was pinned.
        tall = bool(pin.get("tall"))
        lines, size, fill_mask, outline, bx, by = _drawn_bubble(paragraphs, look, style, full, width, height, tall)
        x, y = int(pin["cx"] - fill_mask.width / 2.0), int(pin["cy"] - fill_mask.height / 2.0)
    elif placement == "auto":
        # Try the bubble wide, then tall and narrow, each time a little smaller (down to
        # half), until it fits clear of bubbles and characters. If nothing fits, take
        # the one that covers the least, heads counting most.
        table = _integral(static)
        heavy = _integral(precious) if precious is not None else None
        chosen = None
        for factor in ((1.0,) if sized else (1.0, 0.85, 0.72, 0.6, 0.5)):
            for shape in (False, True):
                drawn = _drawn_bubble(paragraphs, look, style, max(8, int(full * factor)), width, height, shape)
                x, y, clear, score = _calm_spot(energy, table, None, drawn[2].width, drawn[2].height,
                                                width, height, random.Random(style.seed), heavy)
                if clear or chosen is None or score < chosen[0]:
                    chosen = (score, drawn, x, y, shape)
                if clear:
                    break
            if clear:
                break
        _, (lines, size, fill_mask, outline, bx, by), x, y, tall = chosen
    else:
        # A fixed place: smaller sizes are tried there until the bubble is clear of bubbles
        # and characters. If none is, it lands on them anyway: then a moderately smaller
        # one is drawn, not the smallest, which would only be harder to read.
        tried = []
        for factor in ((1.0,) if sized else (1.0, 0.85, 0.72, 0.6)):
            drawn = _drawn_bubble(paragraphs, look, style, max(8, int(full * factor)), width, height)
            cx, cy = _anchor(placement, drawn[2].width, drawn[2].height, width, height)
            x, y = int(cx - drawn[2].width / 2.0), int(cy - drawn[2].height / 2.0)
            tried.append((drawn, x, y))
            clear = _covered(static, precious, x, y, drawn[2].width, drawn[2].height) < 0.02
            if clear and precious is not None:
                clear = not precious[max(0, y):max(0, y + drawn[2].height), max(0, x):max(0, x + drawn[2].width)].any()
            if clear:
                break
        (lines, size, fill_mask, outline, bx, by), x, y = tried[-1] if clear else tried[min(2, len(tried) - 1)]
    x = max(0, min(x, width - fill_mask.width))
    y = max(0, min(y, height - fill_mask.height))
    return {"kind": "balloon", "id": "caption", "text": text, "lines": _plain(lines), "size": int(size),
            "x": int(x), "y": int(y), "tall": bool(tall),
            "box": [int(x), int(y), int(x + fill_mask.width), int(y + fill_mask.height)]}


def _draw_balloon(image, item, style, pal, precious):
    look = _fill_look(style, "caption")
    lines, size, x, y = _lines(item), item["size"], item["x"], item["y"]
    fill_mask, outline, bx, by = _balloon_shape(lines, size, look, style)
    theme = style.caption_bubble_theme
    flat = theme in FLAT_THEMES                              # black, gray, blue: no outline to be seen
    dark = theme in DARK_THEMES
    own_fill = _optional_color(style.caption_bubble_color)   # a fill of your own: the theme only picks the rest
    fill_to = _optional_color(style.caption_bubble_color2)
    body = own_fill or THEME_BODIES.get(theme) or ((14, 14, 18) if dark else (250, 250, 250))
    light = _brightness(body) > 128 if own_fill else not dark  # is the text on a light fill?
    if dark:
        letters = pal["fill"] if pal else _own_color(style, "caption", style.text_color, (255, 255, 255))
        line = body if flat else letters
        ink = pal["ink"] if pal and light else (0, 0, 0) if light else letters
    else:
        line = body if flat else (15, 15, 15)
        ink = pal["ink"] if pal else _own_color(style, "caption", style.text_color, (0, 0, 0))
        if own_fill and not light and not pal:
            ink = _own_color(style, "caption", style.text_color, (255, 255, 255))
    fill_layer = _gradient(body, fill_to, fill_mask, style.gradient_angle) if fill_to else _solid(body, fill_mask)
    bubble = Image.alpha_composite(_solid(line, outline), fill_layer)
    center = (x + bubble.width / 2.0, y + bubble.height / 2.0)  # the glow below is the same on every side: the middle stays
    if style.caption_bubble_glow > 0:
        glow = pal["fill"] if pal else _own_color(style, "caption", style.text_color, (255, 255, 255) if dark else line)
        bubble = glow_around(bubble, outline, glow, GLOW_REACH * size * style.caption_bubble_glow)
    marks = _marks_paint(style, Paint(pal["fill"] if pal else (255, 255, 255), line if not dark else body))
    shown = decorate(bubble, EXTRAS.get(style.caption_extras), size, marks, style.seed, precious, center)
    image = paste_centered(image, shown, center[0], center[1])
    paint = _fill_paint(style, ink, size, light, _own_second(style, "caption", style.text_color2))
    return paste_centered(image, render_block(lines, size, look, paint), x + bx, y + by)


# ---------------------------------------------------------------- sound effects

def _integral(array):
    """Summed-area table with a zero first row and column."""
    return np.pad(array.astype(np.float64).cumsum(axis=0).cumsum(axis=1), ((1, 0), (1, 0)))


def _energy(rgb):
    """Integral image of the edge strength: low sums mean calm, empty areas."""
    lum = luminance(rgb.astype(np.float32))
    energy = np.zeros(lum.shape, dtype=np.float32)
    energy[:-1] += np.abs(np.diff(lum, axis=0))
    energy[:, :-1] += np.abs(np.diff(lum, axis=1))
    return _integral(energy)


def _calm_spot(energy, static, taken, box_w, box_h, width, height, rng, heavy=None, turn=None):
    """A place for a box: (x, y, clear, score).

    Candidates clear of the static obstacles (bubbles, characters) and not among the
    busiest third of them are preferred; rng picks a random point of the image and the
    candidate nearest to it wins, so repeated picks spread over the whole art. The
    choice depends only on the image and the box, so it stays put when styles change.
    A place that collides with `taken` (the caption, earlier effects) is never used
    while any other is left: the search widens to every clear place, then to places
    on a character, where `heavy` (heads, bubbles) counts several times more than the
    rest. clear tells whether the place returned is clear; score how much is covered if not.

    turn: an arrangement number, used instead of rng. The usable places are reduced to a
    few anchors that lie far apart, and turn picks one of them in rotation, so the next
    number always gives a visibly different place. With fewer than three such places
    clear of the characters, places on a character (never a head first) join in.
    static, taken and heavy are summed-area tables; taken and heavy may be None.
    """
    box_w, box_h = int(box_w), int(box_h)
    margin = int(0.02 * min(width, height))
    stride = max(4, min(width, height) // 40)
    xs = np.arange(margin, width - box_w - margin + 1, stride)
    ys = np.arange(margin, height - box_h - margin + 1, stride)
    if len(xs) == 0 or len(ys) == 0:
        return max(0, (width - box_w) // 2), max(0, (height - box_h) // 2), False, float("inf")
    area = float(max(1, box_w * box_h))

    def boxes(table):
        return ((table[np.ix_(ys + box_h, xs + box_w)] - table[np.ix_(ys, xs + box_w)]
                 - table[np.ix_(ys + box_h, xs)] + table[np.ix_(ys, xs)]) / area).ravel()

    cost = boxes(energy)
    blocked = boxes(static)
    penalty = cost + 1000.0 * blocked
    if heavy is not None:
        penalty = penalty + 6000.0 * boxes(heavy)
    clear = np.nonzero(blocked < 0.002)[0]
    found = len(clear) > 0

    def centers(candidates):
        return xs[candidates % len(xs)] + box_w / 2.0, ys[candidates // len(xs)] + box_h / 2.0

    def anchors(pool, limit=6):
        """Up to `limit` places of the pool that lie far apart, the calmest one first."""
        px, py = centers(pool)
        chosen = [int(np.argmin(penalty[pool]))]
        apart = np.hypot(px - px[chosen[0]], py - py[chosen[0]])
        while len(chosen) < limit:
            far = int(np.argmax(apart))
            if apart[far] < 0.14 * min(width, height):
                break  # what is left is too close to count as another place
            chosen.append(far)
            apart = np.minimum(apart, np.hypot(px - px[far], py - py[far]))
        return [(float(px[i]), float(py[i])) for i in chosen]

    if turn is None:
        target_x, target_y = rng.random() * width, rng.random() * height
    else:
        spots = anchors(clear[cost[clear] <= np.quantile(cost[clear], 0.85)]) if found else []
        if len(spots) < 3:
            least = np.argsort(penalty)[:max(1, int(penalty.size * 0.12))]
            extra = [s for s in anchors(least) if all(np.hypot(s[0] - o[0], s[1] - o[1])
                                                    >= 0.14 * min(width, height) for o in spots)]
            spots = spots + extra
        target_x, target_y = spots[turn % len(spots)]

    def nearest(candidates):
        center_x, center_y = centers(candidates)
        return candidates[np.argsort((center_x - target_x) ** 2 + (center_y - target_y) ** 2)]

    # Tiers of candidates, best first: calm and clear, any clear place, then anywhere,
    # ordered by how little is covered. The first one free of `taken` wins, so two
    # effects never share a place while there is room left anywhere.
    tiers = []
    if found:
        tiers.append(nearest(clear[cost[clear] <= np.quantile(cost[clear], 0.85 if turn is not None else 0.7)]))
        tiers.append(nearest(clear))
    if turn is not None:
        # The anchor may be a place on a character: let the nearest low-cover place win.
        least = np.argsort(penalty)[:max(1, int(penalty.size * 0.12))]
        tiers.insert(0, nearest(np.union1d(tiers[0], least) if tiers else least)[:1])
    tiers.append(np.argsort(penalty))
    score = 0.0 if found else float(penalty.min())
    pick = int(tiers[0][0])
    if taken is not None:
        busy = boxes(taken)
        for tier in tiers:
            free = tier[busy[tier] < 0.002]
            if len(free):
                pick = int(free[0])
                break
        else:
            pick = int(np.argmin(busy + penalty * 1e-6))
    return int(xs[pick % len(xs)]), int(ys[pick // len(xs)]), bool(blocked[pick] < 0.002), score


def _sfx_layer(effect, size, base_look, style, pal, rng, seed, width, height, rotation=None):
    """One sound effect as a cropped RGBA layer, with the paint used for it.

    rotation: the tilt to use instead of the random one (which is still drawn from rng,
    so everything after it comes out the same).
    """
    look = copy.copy(base_look)
    look.rotation = rng.uniform(-style.sfx_tilt, style.sfx_tilt)
    if rotation is not None:
        look.rotation = rotation
    look.arc = rng.uniform(-0.2, 0.2)
    look.opacity = style.sfx_opacity
    look.seed = seed
    look.line_spacing += 1.2 * (0.14 + (0.07 if pal and pal.get("outer") else 0.0))
    paragraphs = parse_text(effect, style.uppercase)
    while True:
        lines = layout(paragraphs, get_fonts(look, size), width * 0.7)
        block_w, block_h = block_size(lines, size, look)
        if (block_w <= width * 0.72 and block_h <= height * 0.4) or size <= 10:
            break
        size = max(10, int(size * 0.9))
    paint = _paint(style, "sfx", pal, size, look.font)
    layer = render_block(lines, size, look, paint)
    bounds = layer.getbbox()
    return (layer.crop(bounds) if bounds else None), paint, size


def _repeat(effect):
    """("BAM", 5) for "BAM x5"; (the effect, 1) otherwise."""
    repeat = REPEAT.match(effect)
    count = min(12, int(repeat.group(2))) if repeat else 1
    return (repeat.group(1) if repeat and count > 1 else effect), count


def _place_sfx(rgb, effects, static, taken, style, energy, precious=None, pins=None, first=0):
    """The scene items for the sound effects. `taken` gains the room of each one.

    first: the number of the first effect; the effects of regions are numbered apart.
    """
    height, width = rgb.shape[:2]
    static_table = _integral(static)
    heavy = _integral(precious) if precious is not None else None
    items = []
    for index, effect in enumerate(effects, first):
        # Two random streams, both independent of the look: one for the size and tilt,
        # one for the place. Changing fonts, colors or moods then moves nothing.
        rng = random.Random(style.sfx_seed * 1000003 + index)
        size = max(10, int(style.sfx_size / 100.0 * height * rng.uniform(0.85, 1.15)))
        word, count = _repeat(effect)
        pin = _pin((pins or {}).get("sfx:%d" % index))
        # The tilt a single word gets is the next number of the stream; a column of words
        # tilts each word by itself, so its own tilt is none unless set by hand.
        rotation = pin.get("rotation", rng.uniform(-style.sfx_tilt, style.sfx_tilt) if count == 1 else 0.0)
        if "size" in pin:
            size = max(10, pin["size"])
        # The place is chosen for a nominal box that depends on the text and size only.
        # Its width is estimated per character, not measured, so the font does not matter.
        units = _sfx_units(word)
        # An effect that would land on a character is tried smaller first. Like the place,
        # the size then depends on the image and the text only.
        taken_table = _integral(taken)
        tried = []
        for factor in ((1.0,) if "size" in pin or "cx" in pin else (1.0, 0.8, 0.65)):
            trial = max(10, int(size * factor))
            trial_w = int(min(width * 0.9, (units + 0.8) * trial))
            trial_h = int(min(height * 0.9, trial * (1.4 if count == 1 else 0.75 * count + 0.8)))
            if "cx" in pin:
                # Where it was put by hand, as far as its box stays inside the image.
                x = int(min(max(pin["cx"] - trial_w / 2.0, 0), max(0, width - trial_w)))
                y = int(min(max(pin["cy"] - trial_h / 2.0, 0), max(0, height - trial_h)))
                clear = True
            else:
                x, y, clear, _ = _calm_spot(energy, static_table, taken_table, trial_w, trial_h, width, height,
                                            None, heavy, turn=style.sfx_seed + index)
            tried.append((trial, trial_w, trial_h, x, y))
            if clear:
                break
        size, nominal_w, nominal_h, x, y = tried[-1] if clear else tried[min(1, len(tried) - 1)]
        # Reserve room for this effect so the next one keeps off it. The room is worked
        # out from the text and the size alone, generous enough for a wide font and for
        # marks around: were it measured from what was drawn, a change of font or marks
        # would resize it and push the later effects somewhere else.
        room_w = (units * 0.62 + 1.0) * size + 2.8 * size
        room_h = size * (1.5 if count == 1 else 0.75 * count + 0.9) + 2.8 * size
        center_x, center_y = x + nominal_w / 2.0, y + nominal_h / 2.0
        room = [max(0, int(center_x - room_w / 2.0)), max(0, int(center_y - room_h / 2.0)),
                max(0, int(center_x + room_w / 2.0)), max(0, int(center_y + room_h / 2.0))]
        _reserve(taken, room)
        items.append({"kind": "sfx", "id": "sfx:%d" % index, "text": effect, "index": index, "size": int(size),
                      "x": int(x), "y": int(y), "nominal": [int(nominal_w), int(nominal_h)], "room": room,
                      "rotation": float(rotation)})
    return items


def _draw_sfx(image, item, static, taken, style, pal, width, height):
    """Draw one sound effect. `taken` is the room of what was drawn before it."""
    base_look = voice(style, "sfx")
    index, effect, size, x, y = item["index"], item["text"], item["size"], item["x"], item["y"]
    nominal_w, nominal_h = item["nominal"]
    rng = random.Random(style.sfx_seed * 1000003 + index)
    rng.uniform(0.85, 1.15)  # the draw that sized the effect when it was placed: keep the stream in step
    seed = style.sfx_seed + index * 101
    word, count = _repeat(effect)
    if count > 1:
        # "THUD x3": the word several times in a ragged column.
        rows = []
        for row in range(count):
            piece, paint, _ = _sfx_layer(word, max(10, int(size * rng.uniform(0.7, 1.15))),
                                         base_look, style, pal, rng, seed + row, width, height)
            if piece is not None:
                rows.append((piece, int(rng.uniform(-0.3, 0.3) * size)))
        if not rows:
            return image
        reach = int(0.3 * size)
        layer = Image.new("RGBA", (max(p.width for p, _ in rows) + 2 * reach,
                                   int(sum(p.height * 0.72 for p, _ in rows) + rows[-1][0].height * 0.28) + 2),
                          (0, 0, 0, 0))
        top = 0.0
        for piece, shift in rows:
            layer.alpha_composite(piece, (max(0, (layer.width - piece.width) // 2 + shift), int(top)))
            top += piece.height * 0.72
        if item.get("rotation"):
            layer = layer.rotate(item["rotation"], resample=Image.BICUBIC, expand=True)  # the whole column
        bounds = layer.getbbox()
        if bounds is None:
            return image
        layer = layer.crop(bounds)
    else:
        layer, paint, size = _sfx_layer(effect, size, base_look, style, pal, rng, seed, width, height,
                                        item.get("rotation"))
        if layer is None:
            return image
    if layer.width > width * 0.9 or layer.height > height * 0.9:
        layer.thumbnail((max(1, int(width * 0.9)), max(1, int(height * 0.9))), Image.LANCZOS)  # a 1 px image has no 0 px room
    cx = min(max(x + nominal_w / 2.0, layer.width / 2.0), width - layer.width / 2.0)
    cy = min(max(y + nominal_h / 2.0, layer.height / 2.0), height - layer.height / 2.0)
    # An effect made of symbols alone gets no marks around it: hearts around hearts.
    plain = [ch for ch in word if not ch.isspace() and ch != "*"]
    kind = None if plain and all(ch in SYMBOLS for ch in plain) else EXTRAS.get(style.sfx_extras)
    # Marks keep off the characters, the bubbles and the room of earlier effects.
    layer = decorate(layer, kind, size, _marks_paint(style, paint), seed, static | taken, (cx, cy))
    return paste_centered(image, layer, cx, cy)
