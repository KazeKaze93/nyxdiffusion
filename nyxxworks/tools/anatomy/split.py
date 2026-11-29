"""Split: two fingers grown together become two again.

The user draws the line where they should part, from the web between them towards the
tips. Along it a crease is drawn: a narrow dark shadow where the two surfaces meet, a
wider soft shade on both sides of it, and, for line art, a drawn line. That is enough for
the model to read two rounded fingers instead of one wide one.
"""
from typing import Optional, Sequence, Tuple

import cv2
import numpy as np

from .common import LUMA, disk_pixels, line_color, middle_color


class Crease(object):
    """One dividing line.

    points  n x 2 (x, y), from the web between the fingers to where they part
    width   width of one of the two fingers, in pixels: sets how wide the shade is
    """

    def __init__(self, points, width):
        self.points = np.asarray(points, np.float64).reshape(-1, 2)
        if len(self.points) < 2:
            raise ValueError("a crease needs two points or more")
        self.width = float(width)


def _distance(crease, xs, ys):
    """Distance of every pixel of the grid to the line, and how far along the line its
    nearest point lies (pixels from the start)."""
    pts = crease.points
    seg = np.diff(pts, axis=0)
    seg_len = np.maximum(np.linalg.norm(seg, axis=1), 1e-6)
    starts = np.concatenate([[0.0], np.cumsum(seg_len)])
    best = np.full(xs.shape, 1e9)
    along = np.zeros(xs.shape)
    for i in range(len(seg)):
        dx, dy = seg[i] / seg_len[i]
        ox, oy = xs - pts[i, 0], ys - pts[i, 1]
        t = np.clip(ox * dx + oy * dy, 0.0, seg_len[i])
        dist = np.hypot(ox - t * dx, oy - t * dy)
        closer = dist < best
        best = np.where(closer, dist, best)
        along = np.where(closer, starts[i] + t, along)
    return best, along, starts[-1]


def area(shape, crease, reach=0.6):
    # type: (Tuple[int, ...], Crease, float) -> np.ndarray
    """Bool mask of the pixels within `reach` finger widths of the line."""
    h, w = shape[:2]
    pad = reach * crease.width + 2
    x0, y0 = np.floor(crease.points.min(axis=0) - pad).astype(int)
    x1, y1 = np.ceil(crease.points.max(axis=0) + pad).astype(int) + 1
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
    out = np.zeros((h, w), bool)
    if x1 <= x0 or y1 <= y0:
        return out
    xs, ys = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
    dist, _, _ = _distance(crease, xs, ys)
    out[y0:y1, x0:x1] = dist <= reach * crease.width
    return out


def _notch(out, source, crease, lines, outline):
    """Cut a narrow wedge of the background into the far end of the line: where fused
    fingers end in one round tip, two tips show. The edge and the background are looked
    for in `source`, the picture before the creases were drawn."""
    end = crease.points[-1]
    way = end - crease.points[-2]
    way = way / max(np.linalg.norm(way), 1e-6)
    side = np.array([-way[1], way[0]])
    w = crease.width
    h, wd = out.shape[:2]
    # The line seldom ends exactly at the edge of the tip: walk on from its end until the
    # color stops being the finger's. Beyond that edge lies the background.
    skin = np.array(middle_color(disk_pixels(source, end, 0.2 * w)), np.float32)
    edge = None
    for step in np.arange(0.0, 1.5 * w, 1.0):
        x, y = np.round(end + way * step).astype(int)
        if not (0 <= x < wd and 0 <= y < h):
            break
        if np.linalg.norm(source[y, x].astype(np.float32) - skin) > 45.0:
            edge = end + way * step
            break
    if edge is None:
        return out  # no edge within reach: the line does not end near a tip
    behind = disk_pixels(source, edge + way * 0.45 * w, 0.2 * w)
    if not len(behind):
        return out
    ground = np.array(middle_color(behind), np.float32)
    # Deep enough to reach back to the crease, wide enough to read as a gap.
    apex = edge - way * max(0.9 * w, float(np.linalg.norm(edge - end)) + 0.2 * w)
    wedge = np.array([apex, edge + way * 0.1 * w + side * 0.28 * w, edge + way * 0.1 * w - side * 0.28 * w])
    canvas = np.zeros((h, wd), np.uint8)
    cv2.fillPoly(canvas, [np.round(wedge * 4).astype(np.int32)], 255, cv2.LINE_AA, shift=2)
    alpha = (canvas.astype(np.float32) / 255.0)[..., None]
    out = out * (1.0 - alpha) + ground[None, None, :] * alpha
    if lines is not None:
        sides = np.round(np.array([wedge[1], wedge[0], wedge[2]]) * 4).astype(np.int32)
        ink = np.zeros((h, wd), np.uint8)
        cv2.polylines(ink, [sides], False, 255, max(1, int(round(outline))), cv2.LINE_AA, shift=2)
        a = (ink.astype(np.float32) / 255.0)[..., None]
        out = out * (1.0 - a) + lines[None, None, :] * a
    return out


def split(rgb, creases, depth=0.5, outline=0.0, skin=None, notch=True):
    # type: (np.ndarray, Sequence[Crease], float, float, Optional[Sequence[float]], bool) -> np.ndarray
    """Draw a crease along every line.

    depth    0..1: how dark the crease is
    outline  width of a drawn line for line art, in pixels; 0 for none
    skin     the fingers' color, for the line's color when the drawing has no lines to
             copy; None samples it along the creases
    notch    cut a wedge of the background into the far end, so one round tip becomes two;
             the line has to end at the edge of the fused tip
    """
    if not creases:
        return rgb
    out = rgb.astype(np.float32)
    h, w = rgb.shape[:2]
    lines = None
    if outline > 0:
        near = np.zeros((h, w), bool)
        for crease in creases:
            near |= area(rgb.shape, crease, 0.5)
        if skin is None:
            skin = np.median(rgb[near].astype(np.float32), axis=0)
        lines = np.array(line_color(rgb, near, int(max(4, max(c.width for c in creases))), skin), np.float32)
    for crease in creases:
        pad = 0.8 * crease.width + outline + 2
        x0, y0 = np.floor(crease.points.min(axis=0) - pad).astype(int)
        x1, y1 = np.ceil(crease.points.max(axis=0) + pad).astype(int) + 1
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
        if x1 <= x0 or y1 <= y0:
            continue
        xs, ys = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        dist, along, total = _distance(crease, xs, ys)
        # The crease fades in from the web over a third of a finger's width, and stops at
        # its far end as the fingers part.
        start = np.clip(along / max(0.3 * crease.width, 1.0), 0.0, 1.0)
        end = np.clip((total - along) / max(0.15 * crease.width, 1.0) + 0.3, 0.0, 1.0)
        fade = start * end
        narrow = np.exp(-(dist / max(1.0, 0.07 * crease.width)) ** 2)
        wide = np.exp(-(dist / max(1.5, 0.35 * crease.width)) ** 2)
        shade = 1.0 - depth * (0.75 * narrow + 0.35 * wide) * fade
        here = out[y0:y1, x0:x1] * np.clip(shade, 0.0, 1.0)[..., None].astype(np.float32)
        if lines is not None:
            ink = (np.clip(outline / 2.0 + 0.5 - dist, 0.0, 1.0) * fade).astype(np.float32)[..., None]
            here = here * (1.0 - ink) + lines[None, None, :] * ink
        out[y0:y1, x0:x1] = here
        if notch:
            out = _notch(out, rgb, crease, lines, outline)
    return np.clip(out, 0, 255).astype(np.uint8)


def strength_map(shape, creases, level=0.45, reach=0.6):
    # type: (Tuple[int, ...], Sequence[Crease], float, float) -> np.ndarray
    """The denoise for a pass over the split: low, so the crease is kept, over the two
    fingers next to it."""
    out = np.zeros(shape[:2], np.float32)
    for crease in creases:
        out[area(shape, crease, reach)] = level
    width = float(np.median([c.width for c in creases])) if creases else 8.0
    return cv2.GaussianBlur(out, (0, 0), max(1.0, 0.15 * width))


def tone(rgb, creases):
    """The mean brightness along the creases: lower after `split`. For tests."""
    vals = []
    for crease in creases:
        for p in np.linspace(0.3, 0.9, 7):
            i = p * (len(crease.points) - 1)
            a = crease.points[int(np.floor(i))]
            b = crease.points[min(len(crease.points) - 1, int(np.floor(i)) + 1)]
            x, y = a + (b - a) * (i - np.floor(i))
            vals.append(float(rgb[int(y), int(x)].astype(np.float32) @ LUMA))
    return float(np.mean(vals))
