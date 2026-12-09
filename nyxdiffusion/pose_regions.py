"""Regions of the frame made from the figures of a pose (handoff 17, 2.3).

A pose estimator (DWPose on ComfyUI, the host ControlNet's openpose preprocessor on the
A1111 family) gives its points as OpenPose JSON: [{"people": [{"pose_keypoints_2d": [x, y,
how sure, ...], "face_keypoints_2d": ..., "hand_left_keypoints_2d": ...,
"hand_right_keypoints_2d": ...}], "canvas_width", "canvas_height"}]. Both read the picture
at a resolution (its shorter side) and pad it on the right and at the bottom to a multiple of
64; the canvas is the padded picture, and the points are shares of it (or its pixels).

Each figure becomes a painted part (regions.read_map): the convex hull of its points grown by
GROW × the frame's shorter side, its head grown HEAD times more; a pixel two figures claim
goes to the one whose nearest bone is nearer. Nothing here needs a model: what the estimator
found is all it reads."""

import base64
import io
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

GROW = 0.12          # a figure's area reaches this share of the frame's shorter side past its points
HEAD = 1.5           # the head's points reach that much farther
SURE = 0.3           # a point counts when the estimator is at least this sure of it
LEAST_POINTS = 6     # a figure counts with this many points of its body (as the Pose reference's check)
MOST_FIGURES = 4
ROUND = 24           # points on the circle a point is grown by
# The bones of the 18 points of OpenPose's body (COCO order), and the points of its head.
BONES = ((1, 2), (1, 5), (2, 3), (3, 4), (5, 6), (6, 7), (1, 8), (8, 9), (9, 10), (1, 11), (11, 12), (12, 13),
         (1, 0), (0, 14), (14, 16), (0, 15), (15, 17))
HEAD_POINTS = (0, 14, 15, 16, 17)

NO_FIGURE = "No figure was found in the pose."
ONE_FIGURE = "There is one figure in the pose: regions need two or more."

Point = Tuple[float, float]


def resolution_of(width, height):
    # type: (int, int) -> int
    """The resolution the estimator reads a frame of this size at, on both hosts: its shorter
    side, in steps of 64."""
    return max(64, min(int(width), int(height)) // 64 * 64)


def _triples(values):
    # type: (Any) -> List[Tuple[float, float, float]]
    if not isinstance(values, list):
        return []
    made = []
    for start in range(0, len(values) - 2, 3):
        x, y, sure = values[start:start + 3]
        if all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in (x, y, sure)):
            made.append((float(x), float(y), float(sure)))
    return made


def figures(frames, width, height, resolution=None):
    # type: (Any, int, int, Optional[int]) -> List[Dict[str, Any]]
    """The figures the estimator found, with their points in pixels of the frame (width ×
    height): [{"body": [point or None] * 18, "head": [points], "points": [every sure point]}].
    A figure with fewer than LEAST_POINTS sure points of its body is no figure: with nobody
    found, an estimator can still give one, with points it does not believe in."""
    resolution = int(resolution or resolution_of(width, height))
    scale = float(min(width, height)) / resolution  # from the estimator's pixels to the frame's
    found = []
    for frame in frames if isinstance(frames, list) else [frames]:
        if not isinstance(frame, dict):
            continue
        # The canvas is the picture read, padded; without it, the picture read itself.
        canvas = (float(frame.get("canvas_width") or width / scale), float(frame.get("canvas_height") or height / scale))
        for person in frame.get("people") or []:
            if not isinstance(person, dict):
                continue
            groups = dict((key, _triples(person.get(key))) for key in
                          ("pose_keypoints_2d", "face_keypoints_2d", "hand_left_keypoints_2d", "hand_right_keypoints_2d"))
            every = [x for group in groups.values() for x, _, sure in group if sure > SURE] + \
                [y for group in groups.values() for _, y, sure in group if sure > SURE]
            shares = bool(every) and max(every) <= 1.0 + 1e-6  # shares of the canvas, or its pixels

            def place(x, y):
                return ((x * canvas[0] if shares else x) * scale, (y * canvas[1] if shares else y) * scale)

            body = [place(x, y) if sure > SURE else None for x, y, sure in groups["pose_keypoints_2d"][:18]]
            body += [None] * (18 - len(body))
            if sum(1 for point in body if point is not None) < LEAST_POINTS:
                continue
            face = [place(x, y) for x, y, sure in groups["face_keypoints_2d"] if sure > SURE]
            hands = [place(x, y) for key in ("hand_left_keypoints_2d", "hand_right_keypoints_2d")
                     for x, y, sure in groups[key] if sure > SURE]
            head = [body[number] for number in HEAD_POINTS if body[number] is not None] + face
            found.append({"body": body, "head": head, "points": [point for point in body if point is not None] + face + hands})
    return found


def _hull(points):
    # type: (Sequence[Point]) -> List[Point]
    """The convex hull of points, counter-clockwise (Andrew's monotone chain)."""
    points = sorted(set(points))
    if len(points) < 3:
        return list(points)

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower, upper = [], []  # type: List[Point], List[Point]
    for point in points:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], point) <= 0:
            lower.pop()
        lower.append(point)
    for point in reversed(points):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], point) <= 0:
            upper.pop()
        upper.append(point)
    return lower[:-1] + upper[:-1]


def _grown(points, radius):
    # type: (Sequence[Point], float) -> List[Point]
    return [(x + radius * math.cos(2 * math.pi * step / ROUND), y + radius * math.sin(2 * math.pi * step / ROUND))
            for x, y in points for step in range(ROUND)]


def _segments(figure):
    # type: (Dict[str, Any]) -> List[Tuple[Point, Point]]
    """The figure's bones; each point no bone reaches (a hand's, the face's) as a bone of no length."""
    body = figure["body"]
    made = [(body[a], body[b]) for a, b in BONES if body[a] is not None and body[b] is not None]
    on_bones = set(point for bone in made for point in bone)
    made.extend((point, point) for point in figure["points"] if point not in on_bones)
    return made


def build(frames, width, height, resolution=None):
    # type: (Any, int, int, Optional[int]) -> Dict[str, Any]
    """The parts the figures of a pose give, for a frame of width × height: {"map": a painted
    map as regions.read_map reads it, at a quarter of the frame, "figures": how many parts,
    "skeleton": the bones in white on a transparent ground at half the frame, as base64 PNG}
    and "note" when there were more than MOST_FIGURES. The parts go left to right by the
    centre of their points. Raises ValueError with the sentence for the page when there are
    fewer than two figures."""
    import numpy as np
    from PIL import Image, ImageDraw

    found = figures(frames, width, height, resolution)
    if not found:
        raise ValueError(NO_FIGURE)
    if len(found) == 1:
        raise ValueError(ONE_FIGURE)
    side_x, side_y = max(1, int(width) // 4), max(1, int(height) // 4)
    sx, sy = float(side_x) / width, float(side_y) / height
    grow = GROW * min(width, height)
    areas = []
    for figure in found:
        shape = _hull(_grown(figure["points"], grow) + _grown(figure["head"], grow * HEAD))
        mask = Image.new("L", (side_x, side_y), 0)
        ImageDraw.Draw(mask).polygon([(x * sx, y * sy) for x, y in shape], fill=1)
        areas.append(np.asarray(mask, dtype=bool))
    note = None
    order = list(range(len(found)))
    if len(found) > MOST_FIGURES:
        note = "%d figures found: the four largest have parts." % len(found)
        order = sorted(order, key=lambda number: -int(areas[number].sum()))[:MOST_FIGURES]
    order.sort(key=lambda number: sum(x for x, _ in found[number]["points"]) / len(found[number]["points"]))

    # The distance of each pixel of the map to the nearest bone of each figure, where it claims it.
    ys, xs = np.mgrid[0:side_y, 0:side_x]
    px, py = (xs + 0.5) / sx, (ys + 0.5) / sy
    nearest = np.full((len(order), side_y, side_x), np.inf)
    for place, number in enumerate(order):
        best = np.full((side_y, side_x), np.inf)
        for (ax, ay), (bx, by) in _segments(found[number]):
            dx, dy = bx - ax, by - ay
            length = dx * dx + dy * dy
            along = np.clip(((px - ax) * dx + (py - ay) * dy) / length, 0.0, 1.0) if length > 0 else 0.0
            best = np.minimum(best, np.hypot(px - (ax + along * dx), py - (ay + along * dy)))
        nearest[place] = np.where(areas[number], best, np.inf)
    owner = nearest.argmin(axis=0)
    claimed = np.isfinite(nearest.min(axis=0))
    painted = np.where(claimed, owner + 1, 0).astype(np.uint8)
    buffer = io.BytesIO()
    Image.fromarray(painted, "L").save(buffer, "PNG")

    # The bones, for the page to show under the frame.
    half = (max(1, int(width) // 2), max(1, int(height) // 2))
    skeleton = Image.new("RGBA", half, (0, 0, 0, 0))
    draw = ImageDraw.Draw(skeleton)
    thick = max(2, int(round(min(half) / 120.0)))
    for number in order:
        for (ax, ay), (bx, by) in _segments(found[number]):
            ends = [(ax * half[0] / width, ay * half[1] / height), (bx * half[0] / width, by * half[1] / height)]
            if ends[0] == ends[1]:
                x, y = ends[0]
                draw.ellipse([x - 1, y - 1, x + 1, y + 1], fill=(255, 255, 255, 255))
            else:
                draw.line(ends, fill=(255, 255, 255, 255), width=thick)
    picture = io.BytesIO()
    skeleton.save(picture, "PNG")
    made = {"map": base64.b64encode(buffer.getvalue()).decode("ascii"), "figures": len(order),
            "skeleton": base64.b64encode(picture.getvalue()).decode("ascii")}
    if note:
        made["note"] = note
    return made
