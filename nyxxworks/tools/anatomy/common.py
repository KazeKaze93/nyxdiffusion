"""Small pieces every tool uses: masks, color samples, the color of the drawing's lines."""
from typing import Sequence, Tuple

import cv2
import numpy as np

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


def disk(radius):
    # type: (int) -> np.ndarray
    """A round structuring element `radius` pixels to each side of its middle."""
    r = int(max(0, radius))
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


def grow(mask, radius):
    # type: (np.ndarray, float) -> np.ndarray
    """A bool mask widened by `radius` pixels."""
    r = int(round(radius))
    if r <= 0:
        return mask.astype(bool)
    return cv2.dilate(mask.astype(np.uint8), disk(r)) > 0


def polygon_mask(shape, points):
    # type: (Tuple[int, ...], Sequence[Sequence[float]]) -> np.ndarray
    """A bool mask from an outline drawn as a polygon."""
    mask = np.zeros(shape[:2], np.uint8)
    cv2.fillPoly(mask, [np.round(np.asarray(points, np.float64)).astype(np.int32)], 1)
    return mask > 0


def disk_pixels(rgb, center, radius, avoid=None):
    """The pixels within `radius` of `center`, n x 3 float32. Pixels under `avoid` are left
    out when at least ten others remain."""
    h, w = rgb.shape[:2]
    cx, cy = center
    r = int(max(2, round(radius)))
    x0, x1 = max(0, int(cx) - r), min(w, int(cx) + r + 1)
    y0, y1 = max(0, int(cy) - r), min(h, int(cy) + r + 1)
    if x1 <= x0 or y1 <= y0:
        return np.zeros((0, 3), np.float32)
    yy, xx = np.mgrid[y0:y1, x0:x1]
    inside = (xx - cx) ** 2 + (yy - cy) ** 2 <= r * r
    if avoid is not None:
        kept = inside & ~avoid[y0:y1, x0:x1]
        if kept.sum() >= 10:
            inside = kept
    return rgb[y0:y1, x0:x1][inside].astype(np.float32)


def middle_color(pixels, keep=60):
    # type: (np.ndarray, float) -> Tuple[int, int, int]
    """The typical color of a sample: the median of the `keep` percent nearest to its
    median, so that a dark line or a bit of another surface in it does not tint it."""
    if not len(pixels):
        return (200, 160, 140)
    middle = np.median(pixels, axis=0)
    apart = np.linalg.norm(pixels - middle, axis=1)
    near = pixels[apart <= np.percentile(apart, keep)]
    return tuple(int(v) for v in np.median(near, axis=0))


def line_color(rgb, mask, ring, skin):
    # type: (np.ndarray, np.ndarray, int, Sequence[float]) -> Tuple[int, int, int]
    """The color of the drawing's outlines: the darkest pixels around the masked area.

    Lines are thin, so they are a small share of what lies around: only the darkest
    percent is looked at. When even that is not clearly darker than the skin, there are
    no lines to copy, and a deep shade of the skin is used.
    """
    fallback = tuple(int(v * 0.4) for v in skin)
    around = rgb[grow(mask, ring) & ~mask].astype(np.float32)
    if len(around) < 20:
        return fallback
    tone = around @ LUMA
    dark = around[tone <= np.percentile(tone, 1)]
    color = np.median(dark, axis=0)
    if float(color @ LUMA) > 0.6 * float(np.asarray(skin, np.float32) @ LUMA):
        return fallback
    return tuple(int(v) for v in color)


def bounds(mask, pad, shape):
    """(x0, y0, x1, y1) of a mask's pixels with `pad` to spare, inside the image; None
    for an empty mask."""
    ys, xs = np.nonzero(mask)
    if not len(ys):
        return None
    h, w = shape[:2]
    return (max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad),
            min(w, int(xs.max()) + pad + 1), min(h, int(ys.max()) + pad + 1))
