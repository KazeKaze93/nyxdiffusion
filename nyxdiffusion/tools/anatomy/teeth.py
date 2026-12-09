"""Template (teeth): an open mouth drawn from points.

A mouth is set by its two corners and a point on each lip's inner edge, at the middle.
The opening is two curves from corner to corner through those points. Inside it go the
dark of the mouth, the upper row of teeth along the upper lip and, when asked, the lower
row along the lower lip. Drawn pictures show a row of teeth as one white band; `gaps`
draws the single teeth instead, narrower towards the corners as the row turns away.
"""
from typing import Dict, Optional, Sequence, Tuple

import cv2
import numpy as np

from .common import LUMA

SCALE = 4

DEFAULT_COLORS = {"teeth": (246, 242, 238), "inside": (110, 40, 48), "gum": (200, 120, 125)}


class Mouth(object):
    """An open mouth.

    left, right  the corners, (x, y)
    upper        a point on the inner edge of the upper lip, near the middle
    lower        a point on the inner edge of the lower lip, near the middle
    top          how much of the opening the upper teeth fill, from the upper lip down
    bottom       the same for the lower teeth, from the lower lip up; 0 hides them
    gaps         0 for one white band; otherwise how many teeth show in the upper row
    """

    def __init__(self, left, right, upper, lower, top=0.45, bottom=0.0, gaps=0):
        self.left = np.asarray(left, np.float64)
        self.right = np.asarray(right, np.float64)
        self.upper = np.asarray(upper, np.float64)
        self.lower = np.asarray(lower, np.float64)
        self.top = float(top)
        self.bottom = float(bottom)
        self.gaps = int(gaps)

    def frame(self):
        way = self.right - self.left
        length = float(np.linalg.norm(way))
        if length < 1e-6:
            raise ValueError("a mouth needs two different corners")
        along = way / length
        down = np.array([-along[1], along[0]])
        if down[1] < 0:
            down = -down
        return along, down, length

    def local(self, point):
        along, down, _ = self.frame()
        d = np.asarray(point, np.float64) - self.left
        return float(d @ along), float(d @ down)

    def at(self, u, v):
        along, down, _ = self.frame()
        return self.left + along * u + down * v

    def _curve(self, through, steps=40):
        """A quadratic curve from corner to corner that passes through `through`."""
        _, _, length = self.frame()
        tu, tv = self.local(through)
        t0 = float(np.clip(tu / length, 0.05, 0.95))
        # B(t0) = through, with B(t) = 2(1 - t)t * c + t^2 * end
        cu = (tu - t0 * t0 * length) / (2 * (1 - t0) * t0)
        cv = tv / (2 * (1 - t0) * t0)
        t = np.linspace(0.0, 1.0, steps)
        us = 2 * (1 - t) * t * cu + t * t * length
        vs = 2 * (1 - t) * t * cv
        return np.array([self.at(u, v) for u, v in zip(us, vs)])

    def lips(self):
        # type: () -> Tuple[np.ndarray, np.ndarray]
        """The inner edges of the upper and the lower lip, left corner to right."""
        return self._curve(self.upper), self._curve(self.lower)

    def opening(self, shape):
        upper, lower = self.lips()
        mask = np.zeros(shape[:2], np.uint8)
        cv2.fillPoly(mask, [np.round(np.vstack([upper, lower[::-1]]) * 4).astype(np.int32)], 1, cv2.LINE_8, shift=2)
        return mask > 0


def colors_of(rgb, mouth):
    # type: (np.ndarray, Mouth) -> Dict[str, Tuple[int, int, int]]
    """Colors from the mouth as it is: the teeth from its brightest pixels, the inside from
    its darkest. Where it shows no teeth, they stay a warm white."""
    out = dict(DEFAULT_COLORS)
    opening = mouth.opening(rgb.shape)
    if opening.sum() < 12:
        return out
    pixels = rgb[opening].astype(np.float32)
    tone = pixels @ LUMA
    bright = pixels[tone >= np.percentile(tone, 85)]
    if len(bright):
        found = np.median(bright, axis=0)
        # Teeth are near white and nearly without hue; bright skin or lips are not.
        if float(found @ LUMA) > 170 and float(found.max() - found.min()) < 35:
            out["teeth"] = tuple(int(v) for v in found)
    dark = pixels[tone <= np.percentile(tone, 20)]
    if len(dark) and float(np.median(dark @ LUMA)) < 90:  # lighter is lip or skin taken in by the points
        out["inside"] = tuple(int(v) for v in np.median(dark, axis=0))
    return out


def draw(rgb, mouths, colors=None, shading=0.5):
    # type: (np.ndarray, Sequence[Mouth], Optional[Dict[str, Sequence[float]]], float) -> np.ndarray
    """Draw every mouth's teeth over the picture.

    colors   teeth, inside, gum; None samples each mouth itself
    shading  0..1: how much the rows darken towards the corners and under the upper lip
    """
    out = rgb.astype(np.float32)
    h, w = rgb.shape[:2]
    for mouth in mouths:
        c = {k: np.array(v, np.float32) for k, v in (colors or colors_of(rgb, mouth)).items()}
        upper, lower = mouth.lips()
        pts = np.vstack([upper, lower])
        pad = 4
        x0, y0 = np.floor(pts.min(axis=0)).astype(int) - pad
        x1, y1 = np.ceil(pts.max(axis=0)).astype(int) + pad + 1
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
        if x1 <= x0 or y1 <= y0:
            continue
        big = ((y1 - y0) * SCALE, (x1 - x0) * SCALE)
        offset = np.array([x0, y0], np.float64)

        def poly(points):
            mask = np.zeros(big, np.uint8)
            cv2.fillPoly(mask, [np.round((points - offset) * SCALE).astype(np.int32)], 255, cv2.LINE_AA)
            return mask

        def small(mask):
            return cv2.resize(mask, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0

        opening = small(poly(np.vstack([upper, lower[::-1]])))
        # A row of teeth: from the lip, a share of the way across the opening.
        rows = []
        if mouth.top > 0:
            edge = upper + (lower - upper) * mouth.top
            rows.append((upper, edge))
        if mouth.bottom > 0:
            edge = lower + (upper - lower) * mouth.bottom
            rows.append((lower, edge))
        teeth = np.zeros((y1 - y0, x1 - x0), np.float32)
        for lip, edge in rows:
            # The row is rounded at the corners: it starts and ends a little inside them.
            shape = np.vstack([lip[2:-2], edge[2:-2][::-1]])
            teeth = np.maximum(teeth, small(poly(shape)))
        teeth *= opening

        ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float32) + 0.5
        along, down, length = mouth.frame()
        u = ((xs - mouth.left[0]) * along[0] + (ys - mouth.left[1]) * along[1]) / length
        # Towards the corners the rows turn away from the light, and under the upper lip
        # its shadow falls on the teeth.
        side = 1.0 - shading * 0.45 * (2 * np.abs(np.clip(u, 0, 1) - 0.5)) ** 2
        lip_v = np.interp(u * length, [(p - mouth.left) @ along for p in upper], [(p - mouth.left) @ down for p in upper])
        under = ((xs - mouth.left[0]) * down[0] + (ys - mouth.left[1]) * down[1]) - lip_v
        _, iv = mouth.local(mouth.lower)
        _, uv = mouth.local(mouth.upper)
        gap = max(2.0, abs(iv - uv))
        lid = 1.0 - shading * 0.35 * np.exp(-np.clip(under, 0, None) / max(1.0, 0.18 * gap))
        tone = (side * lid)[..., None]

        if mouth.gaps > 0:
            # Lines between the teeth, closer together towards the corners.
            n = mouth.gaps
            k = np.clip(u, 0, 1) * 2 - 1
            place = (np.arcsin(np.clip(k, -0.999, 0.999)) / np.pi + 0.5) * n
            # The distance to the nearest gap in pixels (a tooth is about length / n wide
            # at the middle), and a line about a pixel and a half wide there.
            pixels = (place - np.round(place)) * (length / n)
            line = np.exp(-(pixels / 1.2) ** 2 / 2.0)
            tone = tone * (1.0 - 0.35 * line)[..., None]

        layer = out[y0:y1, x0:x1]
        inside = c["inside"][None, None, :] * (0.8 + 0.2 * side)[..., None]
        layer = layer * (1 - opening[..., None]) + inside * opening[..., None]
        layer = layer * (1 - teeth[..., None]) + c["teeth"][None, None, :] * tone * teeth[..., None]
        out[y0:y1, x0:x1] = layer
    return np.clip(out, 0, 255).astype(np.uint8)


def area(shape, mouths, grow=0.25):
    # type: (Tuple[int, ...], Sequence[Mouth], float) -> np.ndarray
    """The openings, widened by `grow` times the opening's height."""
    out = np.zeros(shape[:2], bool)
    for mouth in mouths:
        here = mouth.opening(shape)
        _, uv = mouth.local(mouth.upper)
        _, lv = mouth.local(mouth.lower)
        r = int(max(2, round(grow * max(4.0, abs(lv - uv)))))
        out |= cv2.dilate(here.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1,) * 2)) > 0
    return out


def strength_map(shape, mouths, level=0.45):
    # type: (Tuple[int, ...], Sequence[Mouth], float) -> np.ndarray
    out = np.zeros(shape[:2], np.float32)
    out[area(shape, mouths)] = level
    return cv2.GaussianBlur(out, (0, 0), 1.5)
