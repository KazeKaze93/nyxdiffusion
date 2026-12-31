"""Fill a hole with pieces of the picture around it, without a model.

The quick fill of erase.py carries the colors of the surroundings into the hole and leaves a
smooth place there: over leaves, bricks or cloth it reads as a blot, and the model, which starts
from it, turns it into an object of that very shape. This fill finds for each place of the hole
the piece of the picture that goes best with what lies next to it, and copies it (PatchMatch,
Barnes et al. 2009, with the votes of Wexler et al. 2007, from coarse to fine). It takes a second
or two, so it is used for a run, not for the draft shown while painting.
"""
from typing import Tuple

import cv2
import numpy as np

HALF = 3        # a piece is 7 by 7
WORK = 288      # the longest side the search works at; the pieces are then taken at full size
MARGIN = 0.75   # how far around the hole pieces are looked for, in its own sizes


def _window(hole):
    # type: (np.ndarray) -> Tuple[int, int, int, int]
    ys, xs = np.nonzero(hole)
    h, w = hole.shape
    pad = int(max(48, MARGIN * max(xs.max() - xs.min(), ys.max() - ys.min())))
    return (max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad),
            min(w, int(xs.max()) + 1 + pad), min(h, int(ys.max()) + 1 + pad))


def _apart(image, padded, ty, tx, sy, sx):
    """How unlike the pieces around the targets and around the sources are (mean square)."""
    total = np.zeros(len(ty), np.float32)
    for dy in range(-HALF, HALF + 1):
        for dx in range(-HALF, HALF + 1):
            total += ((padded[ty + dy + HALF, tx + dx + HALF] - image[sy + dy, sx + dx]) ** 2).sum(axis=1)
    return total


def _search(image, targets, whole, sy, sx, rng, rounds):
    """Better sources for the targets: those of the neighbours moved along, and random ones."""
    h, w = whole.shape
    ty, tx = targets
    padded = cv2.copyMakeBorder(image, HALF, HALF, HALF, HALF, cv2.BORDER_REPLICATE)
    index = np.full((h, w), -1, np.int64)
    index[ty, tx] = np.arange(len(ty))
    best = _apart(image, padded, ty, tx, sy, sx)

    def offer(cy, cx, these):
        cy, cx = np.clip(cy, HALF, h - 1 - HALF), np.clip(cx, HALF, w - 1 - HALF)
        good = whole[cy, cx]
        these, cy, cx = these[good], cy[good], cx[good]
        if not len(these):
            return
        cost = _apart(image, padded, ty[these], tx[these], cy, cx)
        better = cost < best[these]
        these = these[better]
        best[these], sy[these], sx[these] = cost[better], cy[better], cx[better]

    everyone = np.arange(len(ty))
    for _ in range(rounds):
        for step in (8, 4, 2, 1):
            for dy, dx in ((0, step), (step, 0), (0, -step), (-step, 0)):
                ny, nx = ty + dy, tx + dx
                inside = (ny >= 0) & (ny < h) & (nx >= 0) & (nx < w)
                near = np.full(len(ty), -1, np.int64)
                near[inside] = index[ny[inside], nx[inside]]
                these = everyone[near >= 0]
                offer(sy[near[these]] - dy, sx[near[these]] - dx, these)
        reach = max(h, w) // 2
        while reach >= 1:
            offer(sy + rng.integers(-reach, reach + 1, len(sy)), sx + rng.integers(-reach, reach + 1, len(sx)), everyone)
            reach //= 2
    return sy, sx, best


def _vote(image, hole, targets, sy, sx, cost):
    """Each pixel of the hole from all the pieces that lie over it, the likelier ones first."""
    h, w = hole.shape
    ty, tx = targets
    weight = np.exp(-cost / (2.0 * max(float(np.percentile(cost, 75)), 1.0)))
    made, total = np.zeros((h, w, 3), np.float32), np.zeros((h, w), np.float32)
    for dy in range(-HALF, HALF + 1):
        for dx in range(-HALF, HALF + 1):
            y, x = ty + dy, tx + dx
            ok = (y >= 0) & (y < h) & (x >= 0) & (x < w)
            made[y[ok], x[ok]] += image[sy[ok] + dy, sx[ok] + dx] * weight[ok, None]
            total[y[ok], x[ok]] += weight[ok]
    out = image.copy()
    put = hole & (total > 0)
    out[put] = made[put] / total[put][:, None]
    return out


def patch_fill(rgb, hole, seed=0):
    # type: (np.ndarray, np.ndarray, int) -> np.ndarray
    """The picture with the hole filled from pieces of what lies around it."""
    out = rgb.copy()
    if not hole.any():
        return out
    x0, y0, x1, y1 = _window(hole)
    window, gap = rgb[y0:y1, x0:x1].astype(np.float32), hole[y0:y1, x0:x1]
    h, w = gap.shape
    rng = np.random.default_rng(seed)
    scale = min(1.0, WORK / float(max(h, w)))
    sizes = []
    while True:
        size = (max(1, int(round(w * scale))), max(1, int(round(h * scale))))
        sizes.append(size)
        small = cv2.resize(gap.astype(np.uint8), size, interpolation=cv2.INTER_AREA) > 0
        if min(size) < 40 or not small.any() or cv2.distanceTransform(small.astype(np.uint8), cv2.DIST_L2, 3).max() < 3:
            break
        scale /= 1.6
    kept = (~gap).astype(np.float32)
    field = None  # where each pixel of the last level was taken from: offsets, in its pixels
    image = None
    square = np.ones((2 * HALF + 1,) * 2, np.uint8)
    for size in reversed(sizes):
        share = cv2.resize(kept, size, interpolation=cv2.INTER_AREA)
        color = cv2.resize(window * kept[..., None], size, interpolation=cv2.INTER_AREA) / np.maximum(share, 1e-3)[..., None]
        small = share < 0.999
        whole = cv2.erode((~small).astype(np.uint8), square, borderType=cv2.BORDER_CONSTANT, borderValue=0) > 0
        if whole.sum() < 50:
            continue
        ty, tx = np.nonzero(cv2.dilate(small.astype(np.uint8), square) > 0)
        from_y, from_x = np.nonzero(whole)
        any_one = rng.integers(0, len(from_y), len(ty))
        sy, sx = from_y[any_one].copy(), from_x[any_one].copy()
        if image is None:
            flat = cv2.inpaint(np.clip(color, 0, 255).astype(np.uint8), small.astype(np.uint8), 3, cv2.INPAINT_TELEA)
            image = np.where(small[..., None], flat.astype(np.float32), color)
        else:
            image = np.where(small[..., None], cv2.resize(image, size, interpolation=cv2.INTER_LINEAR), color)
            grown = cv2.resize(field, size, interpolation=cv2.INTER_NEAREST) * (size[0] / float(field.shape[1]))
            gy = np.clip(np.round(ty + grown[ty, tx, 0]).astype(int), HALF, size[1] - 1 - HALF)
            gx = np.clip(np.round(tx + grown[ty, tx, 1]).astype(int), HALF, size[0] - 1 - HALF)
            good = whole[gy, gx]
            sy[good], sx[good] = gy[good], gx[good]
        for turn in range(6 if field is None else 3):
            sy, sx, cost = _search(image, (ty, tx), whole, sy, sx, rng, 1)
            image = _vote(image, small, (ty, tx), sy, sx, cost)
        field = np.zeros((size[1], size[0], 2), np.float32)
        field[ty, tx, 0], field[ty, tx, 1] = sy - ty, sx - tx
    if field is None:
        return out
    # At full size: the same pieces from the picture itself, over the tone the search ended with.
    hy, hx = np.nonzero(gap)
    up = cv2.resize(field, (w, h), interpolation=cv2.INTER_NEAREST) * (w / float(field.shape[1]))
    fy = np.clip(np.round(hy + up[hy, hx, 0]).astype(int), 0, h - 1)
    fx = np.clip(np.round(hx + up[hy, hx, 1]).astype(int), 0, w - 1)
    tone = cv2.resize(image, (w, h), interpolation=cv2.INTER_CUBIC)
    good = ~gap[fy, fx]
    blur = max(1.0, 0.7 * w / float(field.shape[1]))
    weight = np.maximum(cv2.GaussianBlur(kept, (0, 0), blur), 1e-3)[..., None]
    fine = window - cv2.GaussianBlur(window * kept[..., None], (0, 0), blur) / weight
    made = tone[hy, hx]
    made[good] += fine[fy[good], fx[good]]
    out[y0 + hy, x0 + hx] = np.clip(made, 0, 255).astype(np.uint8)
    return out
