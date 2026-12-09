"""Donor: a good fragment of the same picture put in place of a bad one.

The user outlines the good fragment (a finger, an eye, a button, an earring) and draws a
line along it, from its base to its tip. A second line, drawn where the bad one is, says
where the copy goes: the copy is moved, scaled and turned so that its line lies on that
one. With `mirror` the copy is flipped across its own line first: the other eye of a face
seen from the front, the other earring of a pair.
"""
from typing import Optional, Sequence, Tuple

import cv2
import numpy as np

from .common import disk_pixels, grow, middle_color
from .erase import erase


def transform(source_line, target_line, mirror=False):
    # type: (Sequence[Sequence[float]], Sequence[Sequence[float]], bool) -> np.ndarray
    """The 2 x 3 affine matrix that carries the source line onto the target line: a move,
    a turn and an even scale; with `mirror`, a flip across the source line before that."""
    s0, s1 = np.asarray(source_line, np.float64)[:2]
    d0, d1 = np.asarray(target_line, np.float64)[:2]
    sv, dv = s1 - s0, d1 - d0
    ls, ld = np.linalg.norm(sv), np.linalg.norm(dv)
    if ls < 1e-6 or ld < 1e-6:
        raise ValueError("a donor line needs two different points")
    scale = ld / ls
    angle = np.arctan2(dv[1], dv[0]) - np.arctan2(sv[1], sv[0])
    c, s = np.cos(angle) * scale, np.sin(angle) * scale
    rot = np.array([[c, -s], [s, c]])
    if mirror:
        # Reflection across the source line's direction, done around s0.
        u = sv / ls
        reflect = np.array([[u[0] * u[0] - u[1] * u[1], 2 * u[0] * u[1]],
                            [2 * u[0] * u[1], u[1] * u[1] - u[0] * u[0]]])
        rot = rot @ reflect
    shift = d0 - rot @ s0
    return np.hstack([rot, shift[:, None]])


def place(rgb, source_mask, source_line, target_line, mirror=False, feather=None, match=0.6,
          clear=None, source_image=None):
    # type: (np.ndarray, np.ndarray, Sequence[Sequence[float]], Sequence[Sequence[float]], bool, Optional[float], float, Optional[np.ndarray], Optional[np.ndarray]) -> Tuple[np.ndarray, np.ndarray]
    """Copy the outlined fragment onto the target line. Returns (image, where the copy lies
    as a float alpha map).

    feather  soft edge of the copy in pixels; None takes 3% of the line's length
    match    0..1: how far the copy's color moves towards the light of the place it goes
             to, judged at the base of the two lines (a finger copied from the lit side
             of a hand into its shadow must not shine). Not by what lies under the copy:
             that is the bad fragment, or the background where a finger is missing.
    clear    a bool mask of the bad fragment, painted over before the copy is laid down, so
             that no part of it shows past the copy's edge
    source_image  the picture the fragment is taken from, when it is not `rgb` (the copy
             comes from the original, not from a draft other tools have drawn on)
    """
    h, w = rgb.shape[:2]
    m = transform(source_line, target_line, mirror)
    length = float(np.linalg.norm(np.subtract(target_line[1], target_line[0])))
    feather = float(feather) if feather is not None else max(1.5, 0.03 * length)
    base = rgb
    if clear is not None and clear.any():
        copy_color = np.median(rgb[source_mask].astype(np.float32), axis=0) if source_mask.any() else None
        base = erase(rgb, clear, None, copy_color)
    taken = rgb if source_image is None else source_image
    moved = cv2.warpAffine(taken, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    shape = cv2.warpAffine(source_mask.astype(np.float32), m, (w, h), flags=cv2.INTER_LINEAR)
    inner = shape > 0.5
    if not inner.any():
        return rgb, np.zeros((h, w), np.float32)
    # A soft edge on the outline itself. The outline is drawn a little wider than the good
    # fragment, so its own edge (the line around a drawn finger) comes along whole.
    alpha = cv2.GaussianBlur(inner.astype(np.float32), (0, 0), feather / 2.0)
    alpha = np.minimum(alpha, shape)
    paint = moved.astype(np.float32)
    if match > 0:
        radius = max(3.0, 0.08 * length)
        there = disk_pixels(taken, target_line[0], radius)
        here = disk_pixels(taken, source_line[0], radius)
        if len(there) and len(here):
            shift = (np.array(middle_color(there), np.float32) - np.array(middle_color(here), np.float32)) * match
            paint = paint + shift[None, None, :]
    out = base.astype(np.float32) * (1.0 - alpha[..., None]) + paint * alpha[..., None]
    return np.clip(out, 0, 255).astype(np.uint8), alpha


def unlikeness(rgb, source_mask, source_line, target_line, mirror=False):
    # type: (np.ndarray, np.ndarray, Sequence[Sequence[float]], Sequence[Sequence[float]], bool) -> float
    """How unlike the copy is to the fragment it was copied from, in the same picture: 0
    for a perfect copy, about 1 for none at all. The fragment is carried onto the copy's
    place as the Donor carries it and the two are compared inside its outline, brightness
    and contrast evened out (a copy in shadow is no fault). For paired details: after the
    model pass, the better variant keeps its copy closer to the original."""
    h, w = rgb.shape[:2]
    m = transform(source_line, target_line, mirror)
    gray = (rgb.astype(np.float32) @ np.array([0.299, 0.587, 0.114], np.float32))
    carried = cv2.warpAffine(gray, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    shape = cv2.warpAffine(source_mask.astype(np.float32), m, (w, h), flags=cv2.INTER_LINEAR) > 0.5
    # Only the inside of the outline: its rim carries what lay around the fragment.
    shape = cv2.erode(shape.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=2) > 0
    if shape.sum() < 16:
        return 1.0

    def norm(x):
        x = cv2.GaussianBlur(x, (0, 0), 1.0)[shape]
        x = x - x.mean()
        return x / max(float(x.std()), 1e-3)

    # Gray only. A color term was tried and left out: the outline holds the background
    # around the detail too (hair by one ear, skin by the other), and its mean color is
    # the background's, not the earring's.
    return float(np.mean(np.abs(norm(carried) - norm(gray))) / 1.13)


def strength_map(alpha, level=0.35, edge=0.45, ring=None):
    # type: (np.ndarray, float, float, Optional[float]) -> np.ndarray
    """The denoise for a pass over the copy: low over the copy itself, so it is kept, and
    higher along its edge, where it has to be blended into what lies around it."""
    inside = alpha > 0.5
    if not inside.any():
        return np.zeros(alpha.shape, np.float32)
    if ring is None:
        ys, xs = np.nonzero(inside)
        ring = max(2.0, 0.08 * max(xs.max() - xs.min(), ys.max() - ys.min()))
    band = grow(inside, ring) & ~cv2.erode(inside.astype(np.uint8), np.ones((3, 3), np.uint8),
                                             iterations=int(max(1, ring // 2))).astype(bool)
    out = np.zeros(alpha.shape, np.float32)
    out[inside] = level
    out[band] = edge
    return cv2.GaussianBlur(out, (0, 0), max(1.0, ring / 3.0))
