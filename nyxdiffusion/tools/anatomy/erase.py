"""Erase: paint an area over with what surrounds it.

Small areas (a stray finger, a speck) are done here, without the model. A large area (an
extra limb) needs a model pass at high strength over the erased place: see passes.py.
"""
import contextlib
import threading
from typing import Any, Optional, Sequence

import cv2
import numpy as np

from .common import bounds, grow


_host = threading.local()


@contextlib.contextmanager
def filling(way):
    # type: (Any) -> Any
    """While it lasts, `erase` in this thread fills with the host's own model for removing
    things: way(rgb, hole) -> rgb. None: the fill of this file, as ever."""
    before = getattr(_host, "way", None)
    _host.way = way
    try:
        yield
    finally:
        _host.way = before


def fill(window, hole, surface, scale):
    """Paint the hole with what lies around it (from sd-text-fix).

    Each pixel around the hole counts by how much it looks like the surface: a dark seam or
    the edge of another thing next to the hole adds little. Near pixels are used first, so
    that a gradient of the surface runs on through the hole. `scale` is the size of the
    things being erased, in pixels; it sets how far the fill reaches at each step.
    """
    if surface.sum() < 20:
        return cv2.inpaint(window, hole.astype(np.uint8) * 255, 3, cv2.INPAINT_TELEA)
    pixels = window.astype(np.float32)
    tone = np.median(pixels[surface], axis=0)
    apart = np.linalg.norm(pixels - tone, axis=2)
    spread = max(25.0, 2.5 * float(np.median(apart[surface])))
    weight = np.where(hole, 0.0, np.exp(-(apart / spread) ** 2)).astype(np.float32)
    filled = np.zeros_like(pixels)
    done = np.zeros(hole.shape, bool)
    for sigma in (0.15 * scale, 0.4 * scale, 1.0 * scale, 2.5 * scale):
        sigma = max(1.0, sigma)
        total = cv2.GaussianBlur(weight, (0, 0), sigma)
        mixed = cv2.GaussianBlur(pixels * weight[..., None], (0, 0), sigma)
        ready = hole & ~done & (total > 0.08)
        filled[ready] = mixed[ready] / total[ready][:, None]
        done |= ready
        if done[hole].all():
            break
    filled[hole & ~done] = tone
    out = pixels.copy()
    out[hole] = filled[hole]
    return np.clip(out, 0, 255).astype(np.uint8)


def thickness(mask):
    # type: (np.ndarray) -> float
    """How thick the masked thing is, in pixels: twice its typical depth."""
    if not mask.any():
        return 8.0
    depth = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 3)
    return float(max(4.0, 2.0 * np.percentile(depth[mask], 75)))


def erase(rgb, mask, scale=None, avoid=None):
    # type: (np.ndarray, np.ndarray, Optional[float], Optional[Sequence[float]]) -> np.ndarray
    """Paint the masked area over with what surrounds it.

    scale  the size of what is erased, in pixels; None measures the mask.
    avoid  a color left out of what the hole is filled from. Around a bad finger lie the
           palm and the good fingers; where a finger is taken away the background has to
           show, not a smear of skin.
    """
    if not mask.any():
        return rgb
    scale = float(scale) if scale else thickness(mask)
    ring = int(max(4, round(0.6 * scale)))
    grown = grow(mask, ring)
    box = bounds(grown, ring, rgb.shape)
    x0, y0, x1, y1 = box
    window = np.ascontiguousarray(rgb[y0:y1, x0:x1])
    hole = mask[y0:y1, x0:x1]
    surface = grown[y0:y1, x0:x1] & ~hole
    out = rgb.copy()
    way = getattr(_host, "way", None)
    if way is not None:
        # The avoided color around the hole is hidden from the model too, or it carries it on.
        hidden = mask.copy()
        if avoid is not None:
            apart = np.linalg.norm(window.astype(np.float32) - np.asarray(avoid, np.float32), axis=2)
            hidden[y0:y1, x0:x1] |= surface & (apart <= 45.0)
        made = way(rgb, hidden)
        out[mask] = made[mask]
        return out
    if avoid is not None:
        apart = np.linalg.norm(window.astype(np.float32) - np.asarray(avoid, np.float32), axis=2)
        background = surface & (apart > 45.0)
        if background.sum() >= 20:
            # What has the avoided color must not leak in through the blur of the fill
            # either: it is treated as part of the hole, then put back as it was.
            keep = surface & ~background
            filled = fill(window, hole | keep, background, scale)
            filled[keep] = window[keep]
            out[y0:y1, x0:x1] = filled
            return out
    out[y0:y1, x0:x1] = fill(window, hole, surface, scale)
    return out
