"""Collage: pictures of the tray, cut out or whole, laid on a canvas; the canvas becomes a
picture of its own, which Redraw then goes over at 0.3 to 0.5 so the pieces sit in one light.

A collage is asked for as {"width", "height", "background", "pieces"}:

    background  {"colour": "#rrggbb"} or {"id": a picture}, the picture cut to cover the canvas
    pieces      [{"id", "x", "y", "width", "cut", "flip"}], the first lowest: x and y the middle
                of the piece on the canvas, width its width there (its height follows), cut
                whether its background is taken away (when the host can), flip whether it is
                mirrored
"""
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

from PIL import Image, ImageOps

MOST = 12
SIDE = (256, 2048)
COLOUR = re.compile(r"^#[0-9a-fA-F]{6}$")
PEOPLE = set(["1girl", "2girls", "3girls", "multiple girls", "1boy", "2boys", "3boys", "multiple boys", "1other",
              "2others", "multiple others", "solo", "couple"])


class Refused(Exception):
    pass


def _number(value, low, high):
    # type: (Any, float, float) -> Optional[float]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return None
    return max(low, min(high, float(value)))


def clean(body):
    # type: (Any) -> Dict[str, Any]
    """A collage as asked for, checked: sizes in multiples of 8, at most MOST pieces."""
    if not isinstance(body, dict):
        raise Refused("No collage was given.")
    sizes = []
    for key in ("width", "height"):
        value = _number(body.get(key), SIDE[0], SIDE[1])
        if value is None:
            raise Refused("The canvas needs a width and a height.")
        sizes.append(int(round(value / 8.0)) * 8)
    width, height = sizes
    given = body.get("background")
    background = {"colour": "#ffffff"}  # type: Dict[str, str]
    if isinstance(given, dict) and isinstance(given.get("id"), str) and given["id"]:
        background = {"id": given["id"]}
    elif isinstance(given, dict) and isinstance(given.get("colour"), str) and COLOUR.match(given["colour"]):
        background = {"colour": given["colour"].lower()}
    pieces = body.get("pieces")
    if not isinstance(pieces, list) or not pieces:
        raise Refused("Put a picture on the canvas first.")
    if len(pieces) > MOST:
        raise Refused("A collage takes %d pictures at most." % MOST)
    made = []
    for piece in pieces:
        if not isinstance(piece, dict) or not isinstance(piece.get("id"), str) or not piece["id"]:
            raise Refused("A piece of the collage is not a picture.")
        x = _number(piece.get("x"), -width, 2 * width)
        y = _number(piece.get("y"), -height, 2 * height)
        size = _number(piece.get("width"), 16, 4 * max(width, height))
        if x is None or y is None or size is None:
            raise Refused("A piece of the collage has no place.")
        made.append({"id": piece["id"], "x": x, "y": y, "width": size, "cut": piece.get("cut") is True,
                     "flip": piece.get("flip") is True})
    return {"width": width, "height": height, "background": background, "pieces": made}


def cover(image, size):
    # type: (Image.Image, Tuple[int, int]) -> Image.Image
    """The image cut to the shape of `size` from its middle, then made that size."""
    return ImageOps.fit(image.convert("RGB"), size, Image.LANCZOS)


def compose(collage, open_picture, figure=None):
    # type: (Dict[str, Any], Callable[[str], Optional[Image.Image]], Optional[Callable[[Image.Image], Optional[Image.Image]]]) -> Image.Image
    """The canvas with its pieces on it. open_picture(id) gives a picture or None (a piece that
    is gone is refused); figure(image) its figure as a grey mask, or None when the host has no
    model for it: a piece to be cut out then goes on whole."""
    size = (collage["width"], collage["height"])
    background = collage["background"]
    if "id" in background:
        image = open_picture(background["id"])
        if image is None:
            raise Refused("The background picture is gone from the library.")
        canvas = cover(image, size)
    else:
        canvas = Image.new("RGB", size, background["colour"])
    masks = {}  # type: Dict[str, Optional[Image.Image]]
    for piece in collage["pieces"]:
        image = open_picture(piece["id"])
        if image is None:
            raise Refused("A picture of the collage is gone from the library.")
        image = image.convert("RGB")
        mask = None
        if piece["cut"] and figure is not None:
            if piece["id"] not in masks:
                masks[piece["id"]] = figure(image)
            mask = masks[piece["id"]]
        width = max(1, int(round(piece["width"])))
        height = max(1, int(round(piece["width"] * image.height / float(image.width))))
        image = image.resize((width, height), Image.LANCZOS)
        mask = mask.convert("L").resize((width, height), Image.LANCZOS) if mask is not None else Image.new("L", (width, height), 255)
        if piece["flip"]:
            image, mask = ImageOps.mirror(image), ImageOps.mirror(mask)
        canvas.paste(image, (int(round(piece["x"] - width / 2.0)), int(round(piece["y"] - height / 2.0))), mask)
    return canvas


def words_of(pieces, background=""):
    # type: (List[str], str) -> str
    """The words of a collage: those of its pieces, then those of its background picture, each
    tag once. A piece's own background ("simple background", "white background") is not on the
    canvas, so its tag goes; so does "no humans" of a background when the pieces bring someone."""
    seen, kept = set(), []  # type: (set, List[str])

    def take(prompt, drop):
        for piece in (prompt or "").split(","):
            tag = piece.strip()
            low = tag.lower()
            if tag and low not in seen and not drop(low):
                seen.add(low)
                kept.append(tag)

    take(", ".join(pieces), lambda low: low.endswith("background"))
    people = any(low in PEOPLE for low in seen)
    take(background, lambda low: people and low == "no humans")
    return ", ".join(kept)
