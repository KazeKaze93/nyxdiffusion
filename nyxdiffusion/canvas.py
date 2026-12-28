"""What Repaint and Extend put on a picture before the host's masked pass: colour hints
painted over a spot, and a larger canvas with its new margins filled and masked."""
import re
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image, ImageChops, ImageColor, ImageFilter

from .library import MAX_STROKES, clean_strokes, stroke_mask

COLOUR = re.compile(r"^#[0-9a-fA-F]{6}$")
# Extending the canvas: how far a side may grow at once, in pixels, and the largest side of the
# result. Sides are whole multiples of 8, as the model's latent is.
MAX_EXTEND = 1024
MAX_SIDE = 4096
SIDES = ("left", "right", "top", "bottom")
# How far into the picture the new margins' mask reaches, so the seam is drawn over too.
OVERLAP = 64
# How soft the fill of a new margin is: the picture's edge stretched out, then blurred this much.
FILL_BLUR = 48


def clean_colours(given, width, height):
    # type: (Any, int, int) -> List[Dict[str, Any]]
    """Colour hints from the page: strokes as clean_strokes() takes them, each with a
    "colour" "#rrggbb". Anything malformed is left out."""
    made = []  # type: List[Dict[str, Any]]
    for stroke in given if isinstance(given, list) else []:
        colour = stroke.get("colour") if isinstance(stroke, dict) else None
        if not isinstance(colour, str) or not COLOUR.match(colour):
            continue
        kept = clean_strokes([stroke], width, height)
        if kept:
            made.append(dict(kept[0], colour=colour.lower()))
        if len(made) >= MAX_STROKES:
            break
    return made


def paint_colours(image, colours):
    # type: (Image.Image, List[Dict[str, Any]]) -> Image.Image
    """The picture with the colour hints painted on it, solid, in the order they were drawn."""
    painted = image.convert("RGB").copy()
    for stroke in colours:
        painted.paste(ImageColor.getrgb(stroke["colour"]), (0, 0) + painted.size, stroke_mask(painted.size, [stroke]))
    return painted


def spot_with_colours(size, strokes, colours):
    # type: (Tuple[int, int], List[Dict[str, Any]], List[Dict[str, Any]]) -> Image.Image
    """Repaint's spot: where the brush went and where colour hints were painted."""
    return ImageChops.lighter(stroke_mask(size, strokes), stroke_mask(size, colours))


def clean_sides(given, width, height):
    # type: (Any, int, int) -> Dict[str, int]
    """How far each side grows: {"left", "right", "top", "bottom"} in whole multiples of 8, up
    to MAX_EXTEND and to half the picture's shorter side (a margin is drawn in one pass with
    the picture beside it: Host.repaint takes a square no larger than the canvas's shorter
    side), cut so that neither side of the result is over MAX_SIDE."""
    given = given if isinstance(given, dict) else {}
    most = min(MAX_EXTEND, min(width, height) // 2)
    sides = {}
    for name in SIDES:
        value = given.get(name)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            value = 0
        sides[name] = int(max(0, min(most, value))) // 8 * 8
    for first, second, own in (("left", "right", width), ("top", "bottom", height)):
        while own + sides[first] + sides[second] > MAX_SIDE:
            bigger = first if sides[first] >= sides[second] else second
            sides[bigger] -= 8
    return sides


def extended(image, sides):
    # type: (Image.Image, Dict[str, int]) -> Tuple[Image.Image, List[Image.Image]]
    """The picture on a larger canvas, and the spots the model is to draw there, one pass
    each, in order.

    The new margins are filled with the picture's own edge stretched out and blurred, so the
    passes start from its colours and light rather than from grey. Each side that grew is a
    strip over its margin and OVERLAP pixels into the picture, so the seam is drawn over as
    well; a strip longer than the canvas's shorter side is cut into pieces that overlap by
    PIECE_OVERLAP, as the host's masked pass works on a square no larger than that side."""
    import numpy as np

    rgb = np.asarray(image.convert("RGB"))
    left, right, top, bottom = (sides[name] for name in SIDES)
    stretched = np.pad(rgb, ((top, bottom), (left, right), (0, 0)), mode="edge")
    canvas = Image.fromarray(stretched)
    height, width = stretched.shape[:2]
    inside = Image.new("L", (width, height), 0)
    inside.paste(255, (left, top, left + image.width, top + image.height))
    blurred = canvas.filter(ImageFilter.GaussianBlur(FILL_BLUR))
    canvas = Image.composite(canvas, blurred, inside)
    x0, y0, x1, y1 = left, top, left + image.width, top + image.height
    strips = []  # (box, along x)
    if left:
        strips.append(((0, 0, x0 + OVERLAP, height), False))
    if right:
        strips.append(((x1 - OVERLAP, 0, width, height), False))
    if top:
        strips.append(((0, 0, width, y0 + OVERLAP), True))
    if bottom:
        strips.append(((0, y1 - OVERLAP, width, height), True))
    longest = min(width, height)
    spots = []
    for (a, b, c, d), along_x in strips:
        start, end = (a, c) if along_x else (b, d)
        for first, last in pieces(start, end, longest):
            spots.append((first, b, last, d) if along_x else (a, first, c, last))
    return canvas, spots


def _data_url_picture(given):
    # type: (Any) -> Optional[Image.Image]
    import base64
    import io

    if not isinstance(given, str) or not given.startswith("data:image/png;base64,"):
        return None
    try:
        picture = Image.open(io.BytesIO(base64.b64decode(given.split(",", 1)[1])))
        picture.load()
    except Exception:
        return None
    return picture


def prepared_repaint(prepared, image):
    # type: (Any, Image.Image) -> Optional[Tuple[Image.Image, Image.Image]]
    """Repaint's spot and the picture with its colour hints, as the app's server made them when
    the job was asked for (request["prepared"]: spot_with_colours, the mask given, and
    paint_colours as one layer); None when there are none for a picture of this size."""
    if not isinstance(prepared, dict):
        return None
    mask = _data_url_picture(prepared.get("mask"))
    if mask is None or mask.mode != "L" or mask.size != image.size:
        return None
    if prepared.get("colours") is None:
        return mask, image
    layer = _data_url_picture(prepared["colours"])
    if layer is None or layer.mode != "RGBA" or layer.size != image.size:
        return None
    painted = image.convert("RGB").copy()
    painted.paste(layer.convert("RGB"), (0, 0), layer.getchannel("A"))
    return mask, painted


def prepared_extend(prepared, image, sides):
    # type: (Any, Image.Image, Dict[str, int]) -> Optional[Tuple[Image.Image, List[Tuple[int, int, int, int]]]]
    """extended()'s canvas and spots as the app's server made them (request["prepared"]: the
    margins, black where the picture goes), with the picture put in; None when there are none
    for a picture of this size."""
    if not isinstance(prepared, dict):
        return None
    larger = _data_url_picture(prepared.get("canvas"))
    spots = prepared.get("spots")
    width = image.width + sides["left"] + sides["right"]
    height = image.height + sides["top"] + sides["bottom"]
    if larger is None or larger.mode != "RGB" or larger.size != (width, height) or not isinstance(spots, list):
        return None
    larger.paste(image.convert("RGB"), (sides["left"], sides["top"]))
    return larger, [tuple(spot) for spot in spots]


def spot_mask(size, box):
    # type: (Tuple[int, int], Tuple[int, int, int, int]) -> Image.Image
    """A spot of extended() as the mask Host.repaint takes."""
    mask = Image.new("L", size, 0)
    mask.paste(255, box)
    return mask


def blend_in(before, drawn, box):
    # type: (Image.Image, Image.Image, Tuple[int, int, int, int]) -> Image.Image
    """What the host drew over a spot, put on the canvas as it was before the pass: whole
    deep inside the spot, fading to nothing over OVERLAP pixels towards each of its edges that
    is not the canvas's own. The hosts' soft edge starts at half strength at a spot's edge,
    which leaves a line where the picture's tone and the drawn one differ; this does not."""
    import numpy as np

    width, height = before.size
    x0, y0, x1, y1 = box

    def ramp(length, low, high, own_low, own_high):
        place = np.arange(length, dtype=np.float32) + 0.5
        inside = ((place >= low) & (place <= high)).astype(np.float32)
        weight = np.ones(length, np.float32)
        if not own_low:
            weight = np.minimum(weight, (place - low) / OVERLAP)
        if not own_high:
            weight = np.minimum(weight, (high - place) / OVERLAP)
        return np.clip(weight, 0.0, 1.0) * inside

    across = ramp(width, x0, x1, x0 <= 0, x1 >= width)
    down = ramp(height, y0, y1, y0 <= 0, y1 >= height)
    weight = (down[:, None] * across[None, :])[:, :, None]
    old = np.asarray(before.convert("RGB"), dtype=np.float32)
    new = np.asarray(drawn.convert("RGB").resize(before.size), dtype=np.float32)
    return Image.fromarray(np.clip(old * (1.0 - weight) + new * weight + 0.5, 0, 255).astype(np.uint8))


def sight(size, box):
    # type: (Tuple[int, int], Tuple[int, int, int, int]) -> int
    """How much around a spot of extended() its pass sees (Host.repaint's how["padding"]): 64, or as
    much as makes its square as large as the canvas holds. The short end of a cut margin saw a corner
    of the picture alone and drew there what the words name once more."""
    longer = max(box[2] - box[0], box[3] - box[1])
    return max(64, (min(size) - longer + 1) // 2)


PIECE_OVERLAP = 128


def pieces(start, end, longest):
    # type: (int, int, int) -> List[Tuple[int, int]]
    """The span start..end cut into pieces no longer than `longest`, overlapping by
    PIECE_OVERLAP, the last one ending at `end`."""
    if end - start <= longest:
        return [(start, end)]
    made = []
    first = start
    while True:
        last = min(end, first + longest)
        made.append((first, last))
        if last >= end:
            return made
        first = max(first + 1, last - PIECE_OVERLAP)
