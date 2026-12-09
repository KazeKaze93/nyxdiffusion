"""Guide: the same drafts, rendered as pictures a ControlNet follows.

The strokes the user placed for Bones (and the eyes and mouths of the Template) are drawn
again here, not as paint but as the kind of picture a ControlNet model was trained on:

depth     near is bright. Each finger is a cylinder, brightest along its middle; the hand
          they grow from is a flat middle gray; everything else is far (black).
skeleton  a hand in the OpenPose style: the wrist and four joints on every finger, the
          bones between them in OpenPose's rainbow of colors.
outline   white lines on black: the edges of the drawn fingers, the eyes' lids and irises
          and the mouths, and, outside the worked area, the edges of the picture itself, so
          that the lines go on into what is kept.

A guide is the size of the picture. The host crops it as it crops the picture.
"""
from typing import List, Optional, Sequence, Tuple

import colorsys

import cv2
import numpy as np

from . import bones as B
from .common import grow

KINDS = ("depth", "skeleton", "outline")


def _bone_depth(shape, bone):
    """Depth of one bone: 1 along its middle, falling to 0 at its edge, as a cylinder."""
    h, w = shape[:2]
    out = np.zeros((h, w), np.float32)
    reach = 0.5 * bone.width + 2
    x0, y0 = np.floor(bone.points.min(axis=0) - reach).astype(int)
    x1, y1 = np.ceil(bone.points.max(axis=0) + reach).astype(int) + 1
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
    if x1 <= x0 or y1 <= y0:
        return out
    xs, ys = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
    depth, across, along = B._shape(bone, xs, ys)
    inside = (depth > 0) & (along >= 0)
    round_ = np.sqrt(np.clip(1.0 - across ** 2, 0.0, 1.0))
    out[y0:y1, x0:x1] = np.where(inside, round_, 0.0)
    return out


def depth(shape, bones, hand=None):
    # type: (Tuple[int, ...], Sequence[B.Bone], Optional[np.ndarray]) -> np.ndarray
    """The depth guide, RGB uint8. `hand`: a bool mask of the hand the fingers grow from
    (the skin around their bases), drawn as a flat middle gray under them."""
    out = np.zeros(shape[:2], np.float32)
    if hand is not None:
        out[hand] = 0.45
    for bone in bones:
        d = _bone_depth(shape, bone)
        out = np.maximum(out, np.where(d > 0, 0.55 + 0.45 * d, 0.0))
    gray = (np.clip(out, 0, 1) * 255).astype(np.uint8)
    return np.dstack([gray] * 3)


# OpenPose's hand: the wrist (0) and four points on each finger, thumb first.
_EDGES = [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (0, 9), (9, 10), (10, 11), (11, 12),
          (0, 13), (13, 14), (14, 15), (15, 16), (0, 17), (17, 18), (18, 19), (19, 20)]


def wrist_of(bones):
    # type: (Sequence[B.Bone]) -> np.ndarray
    """Where the wrist is, when the user did not say: behind the bases of the fingers, as
    far back as the fingers are long."""
    bases = np.array([b.points[0] for b in bones])
    tips = np.array([b.points[-1] for b in bones])
    way = (tips - bases).mean(axis=0)
    length = float(np.mean([b.length() for b in bones]))
    way = way / max(float(np.linalg.norm(way)), 1e-6)
    return bases.mean(axis=0) - way * 1.1 * length


def _joints(bone):
    """Four points along a bone, base to tip, at its joints."""
    pts = bone.points
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    total = max(float(seg.sum()), 1e-6)
    starts = np.concatenate([[0.0], np.cumsum(seg)])
    out = []
    for share in (0.0, 0.45, 0.75, 1.0):
        d = share * total
        i = int(np.clip(np.searchsorted(starts, d, side="right") - 1, 0, len(seg) - 1))
        t = (d - starts[i]) / max(seg[i], 1e-6)
        out.append(pts[i] + (pts[i + 1] - pts[i]) * t)
    return out


def draw_hand(shape, points, width, thickness=None):
    """21 hand points in OpenPose's order drawn as OpenPose draws a hand; None points and
    their edges are left out."""
    h, w = shape[:2]
    out = np.zeros((h, w, 3), np.uint8)
    line = int(thickness or max(2, round(0.18 * width)))
    for k, (a, b) in enumerate(_EDGES):
        if points[a] is None or points[b] is None:
            continue
        r, g, bl = colorsys.hsv_to_rgb(k / float(len(_EDGES)), 1.0, 1.0)
        pa = tuple(int(round(v)) for v in points[a])
        pb = tuple(int(round(v)) for v in points[b])
        cv2.line(out, pa, pb, (int(r * 255), int(g * 255), int(bl * 255)), line, cv2.LINE_AA)
    for p in points:
        if p is not None:
            cv2.circle(out, tuple(int(round(v)) for v in p), max(2, line // 2 + 1), (0, 0, 255), -1, cv2.LINE_AA)
    return out


def skeleton(shape, bones, wrist=None, thickness=None):
    # type: (Tuple[int, ...], Sequence[B.Bone], Optional[Sequence[float]], Optional[int]) -> np.ndarray
    """The skeleton guide, RGB uint8: a hand drawn the way OpenPose draws hands. Up to five
    bones are taken, thumb first, in the order they were placed (the fan gives that order)."""
    h, w = shape[:2]
    out = np.zeros((h, w, 3), np.uint8)
    if not bones:
        return out
    fingers = list(bones)[:5]
    points = [np.asarray(wrist, np.float64) if wrist is not None else wrist_of(fingers)]
    for bone in fingers:
        points.extend(_joints(bone))
    while len(points) < 21:
        points.append(None)  # a hand with fewer fingers: their edges are left out
    return draw_hand(shape, points, float(np.median([b.width for b in fingers])), thickness)


def outline(shape, bones=(), eyes=(), mouths=(), picture=None, keep=None, thickness=None):
    """The outline guide, RGB uint8: white lines on black.

    picture  the picture as it is; outside `keep` its own edges are traced, so the
             lines of the drawn parts meet the lines of what stays
    keep     bool mask of the worked area, where the picture's edges are not traced
    """
    h, w = shape[:2]
    lines = np.zeros((h, w), np.uint8)
    size = float(np.median([b.width for b in bones])) if bones else 20.0
    line = int(thickness or max(1, round(0.08 * size)))
    if bones:
        cover = B.coverage(shape, bones)
        edge = cv2.morphologyEx(cover.astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
        if line > 1:
            edge = grow(edge, line // 2)
        lines[edge] = 255
    for eye in eyes:
        upper, lower = eye.lids()
        cv2.polylines(lines, [np.round(upper).astype(np.int32), np.round(lower).astype(np.int32)], False, 255,
                      max(1, int(round(0.08 * eye.radius))), cv2.LINE_AA)
        cv2.circle(lines, tuple(int(round(v)) for v in eye.iris), int(round(eye.radius)), 255,
                   max(1, int(round(0.06 * eye.radius))), cv2.LINE_AA)
    for mouth in mouths:
        upper, lower = mouth.lips()
        cv2.polylines(lines, [np.round(upper).astype(np.int32), np.round(lower).astype(np.int32)], False, 255,
                      max(1, line), cv2.LINE_AA)
    if picture is not None:
        gray = cv2.cvtColor(np.ascontiguousarray(picture), cv2.COLOR_RGB2GRAY)
        found = cv2.Canny(cv2.GaussianBlur(gray, (0, 0), 1.0), 60, 140)
        if keep is not None:
            found[keep] = 0
        lines = np.maximum(lines, found)
    return np.dstack([lines] * 3)


def hand_mask(rgb, bones, mask=None):
    # type: (np.ndarray, Sequence[B.Bone], Optional[np.ndarray]) -> np.ndarray
    """The hand the bones grow from, as a bool mask: the skin around them that is joined
    to their bases, outside the user's mask (inside it lies what is being replaced)."""
    from . import variants as V
    if not bones:
        return np.zeros(rgb.shape[:2], bool)
    width = float(np.median([b.width for b in bones]))
    area = V.area_for(rgb.shape, bones, mask)
    skin = B.hand_color(rgb, bones, mask)
    near = grow(area, 2.0 * width)
    if mask is not None:
        near &= ~mask
    found = V.skin_mask(rgb, skin, 30.0, V.background_colors(rgb, area, skin, width)) & near
    count, labels = cv2.connectedComponents(found.astype(np.uint8), connectivity=8)
    keep = np.zeros(count, bool)
    r = int(max(2, round(0.6 * width)))
    for bone in bones:
        x, y = np.round(bone.points[0]).astype(int)
        y0, y1 = max(0, y - r), min(rgb.shape[0], y + r + 1)
        x0, x1 = max(0, x - r), min(rgb.shape[1], x + r + 1)
        keep[np.unique(labels[y0:y1, x0:x1])] = True
    keep[0] = False
    return keep[labels]


def render(kind, shape, bones=(), eyes=(), mouths=(), picture=None, keep=None, hand=None, wrist=None,
           models=(), rendered=None):
    """The guide of a kind, or None when the marks give nothing to draw for it (a skeleton
    needs bones or a 3D hand; depth needs bones or a 3D model). A 3D model's guide is taken
    from its render (`rendered`, as model3d.render gives it) and laid with the others."""
    from . import model3d as M3

    if kind == "depth":
        if not (bones or models):
            return None
        out = depth(shape, bones, hand) if bones else np.zeros(tuple(shape[:2]) + (3,), np.uint8)
        if models:
            out = np.maximum(out, M3.depth_image(rendered if rendered is not None else M3.render(shape, models)))
        return out
    if kind == "skeleton":
        hands = [m for m in models if m.kind == "hand"]
        if not (bones or hands):
            return None
        out = skeleton(shape, bones, wrist) if bones else np.zeros(tuple(shape[:2]) + (3,), np.uint8)
        for m in hands:
            out = np.maximum(out, draw_hand(shape, m.joints(), m.width()))
        return out
    if kind == "outline":
        if not (bones or eyes or mouths or models):
            return None
        out = outline(shape, bones, eyes, mouths, picture, keep)
        if models:
            r = rendered if rendered is not None else M3.render(shape, models)
            line = M3.edges(r, float(np.median([m.width() for m in models])))
            out[line] = 255
        return out
    raise ValueError("unknown guide: %r" % (kind,))


def available(bones=(), eyes=(), mouths=(), models=()):
    # type: (Sequence, Sequence, Sequence, Sequence) -> List[str]
    """The kinds of guide the marks can give."""
    out = []
    if bones or models:
        out.append("depth")
    if bones or any(m.kind == "hand" for m in models):
        out.append("skeleton")
    if bones or eyes or mouths or models:
        out.append("outline")
    return out
