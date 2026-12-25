"""A pose set by hand: the figures of a Pose reference with their points moved, mirrored,
hidden or added on the page, kept as a reference card of its own.

A figure is {"body": [point or None] * 18 (OpenPose's body, COCO order), "left": the 21
points of its left hand or [], "right": its right hand or [], "face": the points of its
face or []}, each point [x, y] in shares of the frame it was set in (0 the left or top
edge, 1 the right or bottom one). The card's picture is the skeleton drawn as an OpenPose
preprocessor draws it, which is what a ControlNet for poses was taught on; the hosts hand
that picture to the ControlNet and read no pose from it. Python 3.9, numpy and PIL only."""

import colorsys
import math
from typing import Any, Dict, List, Optional, Tuple

from . import pose_regions

MOST_FIGURES = pose_regions.MOST_FIGURES
BODY = 18
HAND = 21
MOST_FACE = 70
NO_FIGURE = "Add a figure first: the pose has none."

# How controlnet_aux's OpenPose and DWPose preprocessors draw a skeleton (dwpose/util.py):
# its bones (by 1-based point) and their colours, the width of a bone, the edges of a hand.
LIMBS = ((2, 3), (2, 6), (3, 4), (4, 5), (6, 7), (7, 8), (2, 9), (9, 10), (10, 11), (2, 12), (12, 13), (13, 14),
         (2, 1), (1, 15), (15, 17), (1, 16), (16, 18))
COLOURS = ((255, 0, 0), (255, 85, 0), (255, 170, 0), (255, 255, 0), (170, 255, 0), (85, 255, 0), (0, 255, 0),
           (0, 255, 85), (0, 255, 170), (0, 255, 255), (0, 170, 255), (0, 85, 255), (0, 0, 255), (85, 0, 255),
           (170, 0, 255), (255, 0, 255), (255, 0, 170), (255, 0, 85))
STICK = 4
HAND_EDGES = ((0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (0, 9), (9, 10), (10, 11), (11, 12),
              (0, 13), (13, 14), (14, 15), (15, 16), (0, 17), (17, 18), (18, 19), (19, 20))
EDGE = 0.01  # a hand's or the face's point this near the top or left edge is not drawn, as there

Point = Optional[List[float]]


def _point(value):
    # type: (Any) -> Point
    if not isinstance(value, (list, tuple)) or len(value) < 2:
        return None
    x, y = value[0], value[1]
    if not all(isinstance(one, (int, float)) and not isinstance(one, bool) and one == one for one in (x, y)):
        return None
    if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
        return None
    return [round(float(x), 5), round(float(y), 5)]


def _points(values, most):
    # type: (Any, int) -> List[Point]
    return [_point(value) for value in values[:most]] if isinstance(values, list) else []


def clean(given):
    # type: (Any) -> List[Dict[str, Any]]
    """The figures as the page sent them, usable: points in the frame, MOST_FIGURES at most,
    a figure with fewer than two points of its body left out. Raises ValueError with the
    sentence for the page when none is left."""
    figures = []
    for figure in given if isinstance(given, list) else []:
        if not isinstance(figure, dict):
            continue
        body = _points(figure.get("body"), BODY)
        body += [None] * (BODY - len(body))
        if sum(1 for point in body if point is not None) < 2:
            continue
        hands = dict((side, _points(figure.get(side), HAND)) for side in ("left", "right"))
        for side in hands:
            if not any(hands[side]):
                hands[side] = []
            else:
                hands[side] += [None] * (HAND - len(hands[side]))
        face = [point for point in _points(figure.get("face"), MOST_FACE) if point is not None]
        figures.append({"body": body, "left": hands["left"], "right": hands["right"], "face": face})
        if len(figures) >= MOST_FIGURES:
            break
    if not figures:
        raise ValueError(NO_FIGURE)
    return figures


def read(frames, width, height, resolution=None):
    # type: (Any, int, int, Optional[int]) -> List[Dict[str, Any]]
    """The figures a pose estimator found (its OpenPose JSON, as pose_regions reads it) in a
    picture fitted to a frame of width × height, in shares of the frame: points it is not
    sure of are left out, and so is a figure with too few of its body's points."""
    resolution = int(resolution or pose_regions.resolution_of(width, height))
    scale = float(min(width, height)) / resolution
    found = []
    for frame in frames if isinstance(frames, list) else [frames]:
        if not isinstance(frame, dict):
            continue
        canvas = (float(frame.get("canvas_width") or width / scale), float(frame.get("canvas_height") or height / scale))
        for person in frame.get("people") or []:
            if not isinstance(person, dict):
                continue
            groups = dict((key, pose_regions._triples(person.get(key))) for key in
                          ("pose_keypoints_2d", "face_keypoints_2d", "hand_left_keypoints_2d", "hand_right_keypoints_2d"))
            every = [value for group in groups.values() for x, y, sure in group if sure > pose_regions.SURE for value in (x, y)]
            shares = bool(every) and max(every) <= 1.0 + 1e-6

            def place(x, y, sure):
                if sure <= pose_regions.SURE:
                    return None
                return _point([(x * canvas[0] if shares else x) * scale / width, (y * canvas[1] if shares else y) * scale / height])

            body = [place(*triple) for triple in groups["pose_keypoints_2d"][:BODY]]
            body += [None] * (BODY - len(body))
            if sum(1 for point in body if point is not None) < pose_regions.LEAST_POINTS:
                continue
            figure = {"body": body, "face": [point for point in (place(*triple) for triple in groups["face_keypoints_2d"]) if point]}
            for side, key in (("left", "hand_left_keypoints_2d"), ("right", "hand_right_keypoints_2d")):
                hand = [place(*triple) for triple in groups[key][:HAND]]
                figure[side] = hand + [None] * (HAND - len(hand)) if any(hand) else []
            found.append(figure)
    return found[:MOST_FIGURES]


def fit(figures, made, frame):
    # type: (List[Dict[str, Any]], Tuple[int, int], Tuple[int, int]) -> List[Dict[str, Any]]
    """Figures set in a frame of size `made`, in a frame of size `frame`: the first scaled to
    cover the second and its middle kept, as a reference picture is fitted (ImageOps.fit).
    A point that falls outside is hidden."""
    (mw, mh), (fw, fh) = made, frame
    scale = max(float(fw) / mw, float(fh) / mh)
    left, top = (mw * scale - fw) / 2.0, (mh * scale - fh) / 2.0

    def moved(point):
        # type: (Point) -> Point
        if point is None:
            return None
        return _point([(point[0] * mw * scale - left) / fw, (point[1] * mh * scale - top) / fh])

    fitted = []
    for figure in figures:
        one = {"body": [moved(point) for point in figure["body"]], "face": [point for point in map(moved, figure["face"]) if point]}
        for side in ("left", "right"):
            hand = [moved(point) for point in figure[side]]
            one[side] = hand if any(hand) else []
        fitted.append(one)
    return fitted


def frames_of(figures, width, height):
    # type: (List[Dict[str, Any]], int, int) -> List[Dict[str, Any]]
    """The figures as an estimator's OpenPose JSON, in shares of a canvas of the frame's size:
    what pose_regions.build reads, at resolution min(width, height)."""
    def triples(points):
        made = []  # type: List[float]
        for point in points:
            made.extend([point[0], point[1], 1.0] if point is not None else [0.0, 0.0, 0.0])
        return made

    people = [{"pose_keypoints_2d": triples(figure["body"]), "face_keypoints_2d": triples(figure["face"]),
               "hand_left_keypoints_2d": triples(figure["left"]), "hand_right_keypoints_2d": triples(figure["right"])}
              for figure in figures]
    return [{"people": people, "canvas_width": int(width), "canvas_height": int(height)}]


def stick(width, height):
    # type: (int, int) -> int
    """How wide a bone is on a picture of this size: STICK as at 512, wider on a larger one. The
    ControlNets of SDXL learnt from bones as wide as that, and hardly see thinner ones."""
    return max(STICK, (max(int(width), int(height)) + 50) // 100)


def _bone(draw, a, b, colour, width):
    # type: (Any, Tuple[float, float], Tuple[float, float], Tuple[int, int, int], int) -> None
    """A bone as controlnet_aux draws one: a filled ellipse from end to end, `width` wide, its
    colour at 60 percent."""
    (ax, ay), (bx, by) = a, b
    middle = ((ax + bx) / 2.0, (ay + by) / 2.0)
    half = math.hypot(bx - ax, by - ay) / 2.0
    angle = math.atan2(by - ay, bx - ax)
    shape = []
    for step in range(0, 360, 10):
        turn = math.radians(step)
        x, y = half * math.cos(turn), width * math.sin(turn)
        shape.append((middle[0] + x * math.cos(angle) - y * math.sin(angle), middle[1] + x * math.sin(angle) + y * math.cos(angle)))
    draw.polygon(shape, fill=tuple(int(part * 0.6) for part in colour))


def _dot(draw, x, y, radius, colour):
    draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=colour)


def draw(figures, width, height, wide=None):
    # type: (List[Dict[str, Any]], int, int, Optional[int]) -> Any
    """The skeleton of the figures on black, width × height, as controlnet_aux's OpenPose
    preprocessor draws a pose it found: the body's bones and points in their colours, each
    hand's edges in the colours of the rainbow and its points in blue, the face in white
    dots. `wide`: half a bone, else by the picture (stick())."""
    from PIL import Image, ImageDraw

    width, height = int(width), int(height)
    picture = Image.new("RGB", (width, height), (0, 0, 0))
    canvas = ImageDraw.Draw(picture)

    def at(point):
        return point[0] * width, point[1] * height

    wide = wide or stick(width, height)
    for figure in figures:
        body = figure["body"]
        for (first, second), colour in zip(LIMBS, COLOURS):
            a, b = body[first - 1], body[second - 1]
            if a is not None and b is not None:
                _bone(canvas, at(a), at(b), colour, wide)
        for point, colour in zip(body, COLOURS):
            if point is not None:
                _dot(canvas, int(point[0] * width), int(point[1] * height), wide, colour)
        for side in ("left", "right"):
            hand = figure[side]
            if not hand:
                continue
            for number, (first, second) in enumerate(HAND_EDGES):
                a, b = hand[first], hand[second]
                if a is None or b is None or min(a[0], a[1], b[0], b[1]) <= EDGE:
                    continue
                colour = tuple(int(part * 255) for part in colorsys.hsv_to_rgb(number / float(len(HAND_EDGES)), 1.0, 1.0))
                canvas.line([(int(a[0] * width), int(a[1] * height)), (int(b[0] * width), int(b[1] * height))], fill=colour, width=2)
            for point in hand:
                if point is not None and min(point) > EDGE:
                    _dot(canvas, int(point[0] * width), int(point[1] * height), 4, (0, 0, 255))
        for point in figure["face"]:
            if min(point) > EDGE:
                _dot(canvas, int(point[0] * width), int(point[1] * height), 3, (255, 255, 255))
    return picture


def regions(figures, made, width, height):
    # type: (List[Dict[str, Any]], Tuple[int, int], int, int) -> Dict[str, Any]
    """The regions of a frame of width × height the figures of a pose set by hand give
    (pose_regions.build), with no estimator: the figures are fitted to the frame first."""
    fitted = fit(figures, made, (width, height))
    return pose_regions.build(frames_of(fitted, width, height), width, height, min(int(width), int(height)))
