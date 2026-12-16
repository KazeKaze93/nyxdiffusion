"""Mock-ups: a picture placed on a template, with the template's perspective and light.

A template is a picture of a thing (a poster on a wall, a phone, a book) and the four corners of
the place the picture goes, in its pixels: top left, top right, bottom right, bottom left. The
picture is cut to the shape of that place, put into it in perspective, and the light of the
template's place is laid over it: where the place is darker than its brightest part, so is the
picture. A template may give a mask of its own (white where the picture shows) for a place that
is not a plain four-cornered one, such as one partly hidden.

The app's own templates are drawn here by code, so no photograph of anyone's is shipped. More
come in add-ons, in their mockups/ folder: <name>.json beside a picture of the same name,

    {"name": "Poster in a hall", "corners": [[x, y], [x, y], [x, y], [x, y]],
     "light": 1.0, "mask": "poster-mask.png"}

"light" (0 to 1, 1 by default) is how much of the template's light is laid over the picture;
"mask" is optional, a picture beside it.
"""
import io
import json
import math
import os
from typing import Any, Callable, Dict, List, Optional, Tuple

from PIL import Image, ImageChops, ImageDraw, ImageFilter

PICTURES = (".png", ".jpg", ".jpeg", ".webp")
MAX_FILE = 64 * 1024
MAX_SIDE = 4096
SUPER = 4  # the edge of the place drawn this many times larger, then made smaller: no jagged edge
THUMB = 320

Corners = List[Tuple[float, float]]


class Refused(Exception):
    pass


# ------------------------------------------------------------ the app's own templates

def _gradient(size, top, bottom, left_light=0.0):
    # type: (Tuple[int, int], Tuple[int, int, int], Tuple[int, int, int], float) -> Image.Image
    """A vertical gradient from top to bottom, a little lighter to the left by left_light."""
    width, height = size
    column = Image.new("RGB", (1, height))
    for y in range(height):
        t = y / max(1.0, height - 1.0)
        column.putpixel((0, y), tuple(int(round(a + (b - a) * t)) for a, b in zip(top, bottom)))
    made = column.resize(size)
    if left_light:
        ramp = Image.linear_gradient("L").rotate(90, expand=True).resize(size)   # white on the left
        made = Image.blend(made, ImageChops.screen(made, Image.merge("RGB", [ramp] * 3)), left_light)
    return made


def _shadow(base, polygon, offset, blur, strength):
    # type: (Image.Image, Corners, Tuple[int, int], float, float) -> Image.Image
    """A soft shadow of the polygon on base, moved by offset."""
    mask = Image.new("L", base.size, 0)
    ImageDraw.Draw(mask).polygon([(x + offset[0], y + offset[1]) for x, y in polygon], fill=int(255 * strength))
    mask = mask.filter(ImageFilter.GaussianBlur(blur))
    return Image.composite(Image.new("RGB", base.size, (0, 0, 0)), base, mask)


def _surface(base, polygon, light):
    # type: (Image.Image, Corners, Image.Image) -> Image.Image
    """The place drawn as a light surface, with the light given (its brightness is what the
    picture gets)."""
    mask = Image.new("L", base.size, 0)
    ImageDraw.Draw(mask).polygon(polygon, fill=255)
    return Image.composite(light, base, mask)


def _poster():
    # type: () -> Tuple[Image.Image, Corners]
    size = (1600, 1200)
    wall = _gradient(size, (196, 190, 180), (150, 144, 135), 0.25)
    corners = [(500.0, 150.0), (1060.0, 215.0), (1060.0, 895.0), (500.0, 960.0)]
    wall = _shadow(wall, corners, (18, 22), 22, 0.45)
    paper = _gradient(size, (250, 250, 248), (222, 222, 218), 0.35)
    wall = _surface(wall, corners, paper)
    floor = Image.new("L", size, 0)
    ImageDraw.Draw(floor).rectangle((0, 1090, size[0], size[1]), fill=255)
    wall = Image.composite(_gradient(size, (120, 96, 74), (92, 72, 55)), wall, floor.filter(ImageFilter.GaussianBlur(2)))
    return wall, corners


def _framed():
    # type: () -> Tuple[Image.Image, Corners]
    size = (1600, 1200)
    wall = _gradient(size, (82, 94, 104), (58, 67, 76), 0.2)
    outer = [(470.0, 140.0), (1130.0, 140.0), (1130.0, 1020.0), (470.0, 1020.0)]
    wall = _shadow(wall, outer, (14, 26), 26, 0.6)
    draw = ImageDraw.Draw(wall)
    draw.rectangle((470, 140, 1130, 1020), fill=(38, 30, 24))
    draw.rectangle((482, 152, 1118, 1008), fill=(58, 46, 37))
    mat = _gradient(size, (244, 242, 236), (226, 224, 218), 0.2)
    wall = _surface(wall, [(510.0, 180.0), (1090.0, 180.0), (1090.0, 980.0), (510.0, 980.0)], mat)
    corners = [(570.0, 240.0), (1030.0, 240.0), (1030.0, 920.0), (570.0, 920.0)]
    inner = _shadow(wall, [(x, y) for x, y in corners], (0, 4), 4, 0.35)       # the mat's edge
    paper = _gradient(size, (252, 252, 250), (236, 236, 232), 0.25)
    return _surface(inner, corners, paper), corners


def _phone():
    # type: () -> Tuple[Image.Image, Corners]
    size = (1600, 1200)
    desk = _gradient(size, (172, 160, 146), (128, 116, 104), 0.3)
    body = [(580.0, 90.0), (1020.0, 90.0), (1020.0, 1110.0), (580.0, 1110.0)]
    desk = _shadow(desk, body, (22, 26), 30, 0.55)
    shape = Image.new("L", size, 0)
    ImageDraw.Draw(shape).rounded_rectangle((580, 90, 1020, 1110), radius=58, fill=255)
    desk = Image.composite(_gradient(size, (34, 36, 40), (20, 21, 24)), desk, shape)
    corners = [(602.0, 116.0), (998.0, 116.0), (998.0, 1084.0), (602.0, 1084.0)]
    screen = _gradient(size, (255, 255, 255), (246, 246, 246), 0.08)
    desk = _surface(desk, corners, screen)
    return desk, corners


def _book():
    # type: () -> Tuple[Image.Image, Corners]
    size = (1600, 1200)
    table = _gradient(size, (210, 204, 196), (170, 163, 154), 0.3)
    corners = [(520.0, 150.0), (1010.0, 205.0), (1000.0, 1010.0), (510.0, 1060.0)]
    pages = [(1010.0, 205.0), (1062.0, 236.0), (1052.0, 1034.0), (1000.0, 1010.0)]
    table = _shadow(table, corners + [pages[1], pages[2]], (24, 20), 26, 0.5)
    draw = ImageDraw.Draw(table)
    draw.polygon(pages, fill=(236, 230, 214))
    for step in range(1, 12):     # the edges of the pages
        t = step / 12.0
        top = (1010 + 52 * t, 205 + 31 * t)
        bottom = (1000 + 52 * t, 1010 + 24 * t)
        draw.line([top, bottom], fill=(214, 206, 188), width=1)
    cover = _gradient(size, (246, 246, 244), (224, 224, 220), 0.4)
    table = _surface(table, corners, cover)
    spine = Image.new("L", size, 0)        # the fold of the cover by the spine, a little darker
    ImageDraw.Draw(spine).polygon([(520.0, 150.0), (548.0, 153.0), (538.0, 1057.0), (510.0, 1060.0)], fill=60)
    return Image.composite(Image.new("RGB", size, (0, 0, 0)), table, spine.filter(ImageFilter.GaussianBlur(6))), corners


def _mug():
    # type: () -> Tuple[Image.Image, Corners]
    """A white mug on a table, its print area facing; the server bends the picture round it
    (mockups.rs, BENT), this drawing gives the round light of its body."""
    import math

    size = (1600, 1200)
    table = _gradient(size, (196, 186, 172), (150, 140, 128), 0.3)
    left, right, top, bottom, rim = 520, 1040, 330, 990, 46
    # Its shadow on the table, to the right of it.
    shadow = Image.new("L", size, 0)
    ImageDraw.Draw(shadow).ellipse((left + 60, bottom - 50, right + 170, bottom + 60), fill=150)
    table = Image.composite(Image.new("RGB", size, (0, 0, 0)), table, shadow.filter(ImageFilter.GaussianBlur(34)))
    # The handle, a thick ring to the right, darker on its far side.
    draw = ImageDraw.Draw(table)
    draw.ellipse((right - 70, 450, right + 150, 820), outline=(196, 196, 192), width=46)
    draw.arc((right - 70, 450, right + 150, 820), 300, 60, fill=(226, 226, 222), width=18)
    # The body: each column lit as a cylinder by a light from the upper left, a gloss stripe.
    columns = []
    for x in range(right - left):
        turn = ((x + 0.5) / (right - left)) * math.pi - math.pi / 2.0
        light = 0.58 + 0.42 * max(0.0, math.cos(turn + 0.45))
        light += 0.18 * math.exp(-((turn + 0.62) / 0.12) ** 2)
        columns.append(int(round(min(1.0, light) * 248)))
    row = Image.new("L", (right - left, 1))
    row.putdata(columns)
    body = Image.merge("RGB", [row.resize((right - left, bottom - top + rim))] * 3)
    shape = Image.new("L", size, 0)
    shaped = ImageDraw.Draw(shape)
    shaped.rectangle((left, top, right, bottom), fill=255)
    shaped.ellipse((left, bottom - rim, right, bottom + rim), fill=255)
    canvas = Image.new("RGB", size)
    canvas.paste(body, (left, top))
    table = Image.composite(canvas, table, shape)
    # The rim seen from a little above: the inside of the mug, darker, in its mouth.
    draw = ImageDraw.Draw(table)
    draw.ellipse((left, top - rim, right, top + rim), fill=(236, 236, 232))
    draw.ellipse((left + 16, top - rim + 10, right - 16, top + rim - 8), fill=(150, 146, 140))
    draw.ellipse((left + 16, top - rim + 26, right - 16, top + rim + 4), fill=(122, 118, 112))
    corners = [(560.0, 380.0), (1000.0, 380.0), (1000.0, 940.0), (560.0, 940.0)]
    return table, corners


OWN = [
    ("poster", "Poster on a wall", _poster),
    ("framed", "Framed print", _framed),
    ("phone", "Phone screen", _phone),
    ("book", "Book cover", _book),
    ("mug", "Mug", _mug),
]  # type: List[Tuple[str, str, Callable[[], Tuple[Image.Image, Corners]]]]


# ------------------------------------------------------------ templates from files

def _corners(given):
    # type: (Any) -> Optional[Corners]
    if not isinstance(given, list) or len(given) != 4:
        return None
    made = []
    for point in given:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            return None
        if not all(isinstance(value, (int, float)) and not isinstance(value, bool) and value == value for value in point):
            return None
        made.append((float(point[0]), float(point[1])))
    return made


def read_template(path):
    # type: (str) -> Dict[str, Any]
    """A template's .json read and checked against the picture beside it: {"name", "picture",
    "corners", "light", "mask"} with full paths. Refused with why when it is not one."""
    base = os.path.basename(path)
    try:
        if os.path.getsize(path) > MAX_FILE:
            raise Refused("%s is too large for a template." % base)
        with io.open(path, encoding="utf-8-sig") as handle:
            given = json.load(handle)
    except (OSError, IOError, ValueError):
        raise Refused("%s is not a template that can be read." % base)
    if not isinstance(given, dict):
        raise Refused("%s is not a template." % base)
    folder, stem = os.path.dirname(path), os.path.splitext(base)[0]
    pictures = [os.path.join(folder, stem + ending) for ending in PICTURES if os.path.isfile(os.path.join(folder, stem + ending))]
    if not pictures:
        raise Refused("%s has no picture beside it (%s.png, .jpg or .webp)." % (base, stem))
    try:
        with Image.open(pictures[0]) as image:
            size = image.size
    except (OSError, IOError):
        raise Refused("The picture of %s cannot be read." % base)
    if max(size) > MAX_SIDE:
        raise Refused("The picture of %s is larger than %d pixels." % (base, MAX_SIDE))
    corners = _corners(given.get("corners"))
    if corners is None:
        raise Refused("%s needs \"corners\": four [x, y] points, top left first." % base)
    if any(not (0 <= x <= size[0] and 0 <= y <= size[1]) for x, y in corners):
        raise Refused("A corner of %s is outside its picture." % base)
    if _area(corners) < 64 * 64:
        raise Refused("The place of %s is too small, or its corners are not in order." % base)
    light = given.get("light", 1.0)
    if isinstance(light, bool) or not isinstance(light, (int, float)) or not 0 <= light <= 1:
        raise Refused("\"light\" of %s is from 0 to 1." % base)
    mask = given.get("mask")
    if mask is not None:
        if not isinstance(mask, str) or os.path.basename(mask) != mask or not mask.lower().endswith(PICTURES) \
                or not os.path.isfile(os.path.join(folder, mask)):
            raise Refused("\"mask\" of %s is a picture beside it." % base)
        mask = os.path.join(folder, mask)
    # A place bent round a cylinder, and a map of folds: the app's server lays them
    # (mockups.rs); here they are only read and checked, as it reads them.
    shapes = {}
    for key, most, why in (("curve", 180, "the degrees of a cylinder seen, from 0 to 180"), ("bow", 0.3, "from 0 to 0.3")):
        value = given.get(key)
        if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or not 0 <= value <= most):
            raise Refused("\"%s\" of %s is %s." % (key, base, why))
        shapes[key] = float(value or 0)
    displace = given.get("displace")
    if displace is not None:
        if not isinstance(displace, str) or os.path.basename(displace) != displace or not displace.lower().endswith(PICTURES) \
                or not os.path.isfile(os.path.join(folder, displace)):
            raise Refused("\"displace\" of %s is a picture beside it." % base)
        displace = os.path.join(folder, displace)
    depth = given.get("depth")
    if depth is not None and (isinstance(depth, bool) or not isinstance(depth, (int, float)) or depth != depth or not 1 <= depth <= 64):
        raise Refused("\"depth\" of %s is from 1 to 64 pixels." % base)
    name = given.get("name")
    name = name.strip()[:80] if isinstance(name, str) and name.strip() else stem
    return {"name": name, "picture": pictures[0], "corners": corners, "light": float(light), "mask": mask, "curve": shapes["curve"],
            "bow": shapes["bow"], "displace": displace, "depth": float(12 if depth is None else depth)}


def _area(corners):
    # type: (Corners) -> float
    """The area of the place, by the shoelace formula: positive when the corners go clockwise
    on the picture (top left, top right, bottom right, bottom left)."""
    total = 0.0
    for index, (x, y) in enumerate(corners):
        nx, ny = corners[(index + 1) % 4]
        total += x * ny - nx * y
    return total / 2.0


class Templates(object):
    """The app's own templates and those of the add-ons that are on (folders(), their mockups/)."""

    def __init__(self, folders):
        # type: (Callable[[], List[str]]) -> None
        self.folders = folders
        self._own = {}  # type: Dict[str, Tuple[Image.Image, Corners]]

    def list(self):
        # type: () -> List[Dict[str, Any]]
        """{"id", "name", "width", "height", "from"} of each template; an add-on's that cannot be
        read is left out."""
        found = [{"id": key, "name": name, "width": 1600, "height": 1200, "from": ""} for key, name, _ in OWN]
        for folder in self.folders():
            addon = os.path.basename(os.path.dirname(folder))
            for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
                if not name.lower().endswith(".json"):
                    continue
                try:
                    read = read_template(os.path.join(folder, name))
                    with Image.open(read["picture"]) as image:
                        size = image.size
                except (Refused, OSError, IOError):
                    continue
                found.append({"id": "%s/%s" % (addon, os.path.splitext(name)[0]), "name": read["name"],
                              "width": size[0], "height": size[1], "from": addon})
        return found

    def get(self, template_id):
        # type: (str) -> Optional[Tuple[Image.Image, Corners, float, Optional[Image.Image]]]
        """(picture, corners, light, mask or None) of a template, or None when there is none."""
        for key, _, draw in OWN:
            if key == template_id:
                if key not in self._own:
                    self._own[key] = draw()
                picture, corners = self._own[key]
                return picture.copy(), list(corners), 1.0, None
        if "/" not in template_id:
            return None
        addon, stem = template_id.split("/", 1)
        for folder in self.folders():
            if os.path.basename(os.path.dirname(folder)) != addon:
                continue
            path = os.path.join(folder, stem + ".json")
            if os.path.basename(stem) != stem or not os.path.isfile(path):
                return None
            try:
                read = read_template(path)
                picture = Image.open(read["picture"]).convert("RGB")
                mask = Image.open(read["mask"]).convert("L").resize(picture.size) if read["mask"] else None
            except (Refused, OSError, IOError):
                return None
            return picture, read["corners"], read["light"], mask
        return None


# ------------------------------------------------------------ placing a picture

def _coefficients(target, source):
    # type: (Corners, Corners) -> List[float]
    """The eight numbers of PIL's PERSPECTIVE transform that take each point of `target` (on
    the result) to the point of `source` (on the picture)."""
    rows, values = [], []
    for (x, y), (u, v) in zip(target, source):
        rows.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        values.append(u)
        rows.append([0, 0, 0, x, y, 1, -v * x, -v * y])
        values.append(v)
    return _solve(rows, values)


def _solve(rows, values):
    # type: (List[List[float]], List[float]) -> List[float]
    """Gaussian elimination with partial pivoting, for the 8 × 8 system of _coefficients."""
    size = len(values)
    matrix = [list(row) + [value] for row, value in zip(rows, values)]
    for column in range(size):
        pivot = max(range(column, size), key=lambda index: abs(matrix[index][column]))
        if abs(matrix[pivot][column]) < 1e-12:
            raise Refused("The corners of the template do not make a place.")
        matrix[column], matrix[pivot] = matrix[pivot], matrix[column]
        for row in range(size):
            if row != column:
                factor = matrix[row][column] / matrix[column][column]
                matrix[row] = [a - factor * b for a, b in zip(matrix[row], matrix[column])]
    return [matrix[index][size] / matrix[index][index] for index in range(size)]


def aspect(corners):
    # type: (Corners) -> float
    """Width over height of the place, by the mean length of its opposite sides."""
    (ax, ay), (bx, by), (cx, cy), (dx, dy) = corners
    width = (math.hypot(bx - ax, by - ay) + math.hypot(cx - dx, cy - dy)) / 2.0
    height = (math.hypot(dx - ax, dy - ay) + math.hypot(cx - bx, cy - by)) / 2.0
    return width / max(1e-6, height)


def cover(picture, ratio):
    # type: (Image.Image, float) -> Image.Image
    """The middle of the picture with this width over height, as large as it fits."""
    width, height = picture.size
    if width / float(height) > ratio:
        cut = int(round(height * ratio))
        left = (width - cut) // 2
        return picture.crop((left, 0, left + cut, height))
    cut = int(round(width / ratio))
    top = (height - cut) // 2
    return picture.crop((0, top, width, top + cut))


def place(picture, template, corners, light=1.0, mask=None):
    # type: (Image.Image, Image.Image, Corners, float, Optional[Image.Image]) -> Image.Image
    """The picture put into the template's place, in perspective, under the template's light."""
    template = template.convert("RGB")
    piece = cover(picture.convert("RGB"), aspect(corners))
    w, h = piece.size
    source = [(0.0, 0.0), (float(w), 0.0), (float(w), float(h)), (0.0, float(h))]
    warped = piece.transform(template.size, Image.PERSPECTIVE, _coefficients(corners, source), Image.BICUBIC)
    # Where it shows: the place, drawn large for a smooth edge, and the template's own mask.
    big = Image.new("L", (template.width * SUPER, template.height * SUPER), 0)
    ImageDraw.Draw(big).polygon([(x * SUPER, y * SUPER) for x, y in corners], fill=255)
    shown = big.resize(template.size, Image.LANCZOS)
    if mask is not None:
        shown = ImageChops.multiply(shown, mask.convert("L").resize(template.size))
    if light > 0:
        # The light of the place: its brightness over that of its brightest part (a few per
        # cent of it left out, for a speck), 1 where it is as bright.
        grey = template.convert("L")
        counts = grey.histogram(mask=shown.point(lambda v: 255 if v > 200 else 0))
        white, seen, total = 255.0, 0, sum(counts)
        for value, count in enumerate(counts):
            seen += count
            if total and seen > total * 0.98:
                white = float(value)
                break
        scale = 255.0 / max(1.0, white)
        shade = grey.point(lambda v: int(min(255, v * scale)))
        lit = ImageChops.multiply(warped, Image.merge("RGB", [shade] * 3))
        warped = Image.blend(warped, lit, float(light)) if light < 1 else lit
    return Image.composite(warped, template, shown)


def thumb(image, side=THUMB):
    # type: (Image.Image, int) -> Image.Image
    made = image.copy()
    made.thumbnail((side, side), Image.LANCZOS)
    return made
