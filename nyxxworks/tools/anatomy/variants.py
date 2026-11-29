"""Variants: rank the results of one run without a neural network.

Tip count: the skin inside the worked area is found by its color, thinned to a skeleton,
and the skeleton's free ends are counted. A finger is a branch with a free end, so the
count is compared with the number of strokes the user drew. This is a hint for the order
in which the results are shown, not a judge: a finger that crosses another, a ring or a
shadow across a finger can all change the count.
"""
from typing import List, Optional, Sequence, Tuple

import cv2
import numpy as np

from .common import bounds, grow


def thin(mask):
    # type: (np.ndarray) -> np.ndarray
    """Zhang-Suen thinning: a one-pixel-wide skeleton of a bool mask."""
    img = np.pad(mask.astype(np.uint8), 1)
    while True:
        changed = False
        for step in (0, 1):
            p2 = img[:-2, 1:-1]
            p3 = img[:-2, 2:]
            p4 = img[1:-1, 2:]
            p5 = img[2:, 2:]
            p6 = img[2:, 1:-1]
            p7 = img[2:, :-2]
            p8 = img[1:-1, :-2]
            p9 = img[:-2, :-2]
            ring = [p2, p3, p4, p5, p6, p7, p8, p9, p2]
            count = sum(ring[:8])
            turns = sum(((ring[i] == 0) & (ring[i + 1] == 1)).astype(np.uint8) for i in range(8))
            if step == 0:
                side = (p2 * p4 * p6 == 0) & (p4 * p6 * p8 == 0)
            else:
                side = (p2 * p4 * p8 == 0) & (p2 * p6 * p8 == 0)
            drop = (img[1:-1, 1:-1] == 1) & (count >= 2) & (count <= 6) & (turns == 1) & side
            if drop.any():
                img[1:-1, 1:-1][drop] = 0
                changed = True
        if not changed:
            return img[1:-1, 1:-1] > 0


# The 8 neighbors in order around the pixel, starting above it.
_RING = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)]


def kinds(skeleton):
    # type: (np.ndarray) -> Tuple[np.ndarray, np.ndarray]
    """For every skeleton pixel: how many neighbors it has, and how many separate runs of
    neighbors lie around it. A free end has one run (one neighbor, or two side by side on
    a staircase), a line two, a fork three or more. Counting runs instead of neighbors keeps
    the corners of a staircase from looking like forks or hiding an end."""
    img = np.pad(skeleton.astype(np.uint8), 1)
    h, w = skeleton.shape
    ring = [img[1 + dy:1 + dy + h, 1 + dx:1 + dx + w] for dy, dx in _RING]
    count = sum(r.astype(int) for r in ring)
    runs = sum(((ring[i] == 0) & (ring[(i + 1) % 8] == 1)).astype(int) for i in range(8))
    return count * skeleton, runs * skeleton


def ends_of(skeleton):
    # type: (np.ndarray) -> np.ndarray
    count, runs = kinds(skeleton)
    return skeleton & (runs == 1) & (count <= 3)


def prune(skeleton, shortest):
    # type: (np.ndarray, float) -> np.ndarray
    """Remove the short side branches a bumpy edge leaves on a skeleton: a branch from a
    free end to a fork that is shorter than `shortest` pixels."""
    skel = skeleton.copy()
    h, w = skel.shape
    for _ in range(3):
        _, runs = kinds(skel)
        removed = False
        for y, x in zip(*np.nonzero(ends_of(skel))):
            path = [(y, x)]
            seen = {(y, x)}
            cy, cx = y, x
            fork = False
            while len(path) <= shortest:
                nxt = [(cy + dy, cx + dx) for dy, dx in _RING
                       if 0 <= cy + dy < h and 0 <= cx + dx < w and skel[cy + dy, cx + dx]
                       and (cy + dy, cx + dx) not in seen]
                if not nxt:
                    break
                # On a staircase two neighbors are one step: take the straight one, and
                # count the other as passed.
                straight = [p for p in nxt if p[0] == cy or p[1] == cx]
                step = straight[0] if straight else nxt[0]
                seen.update(nxt)
                cy, cx = step
                if runs[cy, cx] >= 3:
                    fork = True
                    break
                path.append((cy, cx))
            if fork and len(path) < shortest:
                for py, px in path:
                    skel[py, px] = False
                removed = True
        if not removed:
            break
    return skel


def _lab(colors):
    return cv2.cvtColor(np.asarray(colors, np.uint8).reshape(-1, 1, 3), cv2.COLOR_RGB2LAB).astype(np.float32).reshape(-1, 3)


def _apart(lab, ref):
    # Lightness counts for half: a finger in shadow is still a finger.
    return np.sqrt(0.25 * (lab[..., 0] - ref[0]) ** 2 + (lab[..., 1] - ref[1]) ** 2 + (lab[..., 2] - ref[2]) ** 2)


def background_colors(rgb, area, skin, width, count=3):
    # type: (np.ndarray, np.ndarray, Sequence[float], float, int) -> np.ndarray
    """The main colors around the area that are not skin, count x 3 RGB: what the fingers
    are told apart from."""
    ring = grow(area, max(3.0, width)) & ~area
    pixels = rgb[ring].astype(np.float32)
    if len(pixels) < 20:
        return np.zeros((0, 3), np.float32)
    far = _apart(_lab(pixels.astype(np.uint8)), _lab([skin])[0]) > 12.0
    pixels = pixels[far]
    if len(pixels) < count * 10:
        return pixels[:count] if len(pixels) else np.zeros((0, 3), np.float32)
    if len(pixels) > 4000:
        pixels = pixels[np.random.RandomState(0).choice(len(pixels), 4000, replace=False)]
    _, _, centers = cv2.kmeans(pixels, count, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0),
                               3, cv2.KMEANS_PP_CENTERS)
    return centers


def skin_mask(rgb, skin, tolerance=30.0, background=None):
    # type: (np.ndarray, Sequence[float], float, Optional[np.ndarray]) -> np.ndarray
    """The pixels whose color is near the skin's, judged in Lab, where distances match what
    the eye sees. With `background` colors given, a pixel is skin only when it is nearer to
    the skin than to every one of them: pale skin before a pale pink sky is told apart by
    which of the two it is closer to, not by a fixed distance."""
    lab = cv2.cvtColor(np.ascontiguousarray(rgb), cv2.COLOR_RGB2LAB).astype(np.float32)
    d = _apart(lab, _lab([skin])[0])
    out = d <= tolerance
    if background is not None and len(background):
        for ref in _lab(np.clip(background, 0, 255)):
            out &= d < _apart(lab, ref)
    return out


def tips(rgb, area, skin, width, tolerance=30.0, background=None, anchors=None, branch=1.5):
    # type: (np.ndarray, np.ndarray, Sequence[float], float, float, Optional[np.ndarray], Optional[Sequence[Sequence[float]]], float) -> Tuple[List[Tuple[int, int]], np.ndarray]
    """The free ends of the skin's skeleton inside `area` (bool mask). Ends near the edge
    of the area are where the skin goes on beyond it (the palm, the wrist) and are not
    counted. `background`: the colors the skin is told apart from (background_colors);
    None measures them on this image. `anchors`: points on the hand (the bases of the
    strokes); only the skin connected to one of them is the hand, the rest is background
    of a skin-like color. `branch`: a finger is a branch at least this many finger widths
    long; shorter ones are creases and bumps. Returns ([(x, y), ...], the skeleton, of the image's
    size)."""
    box = bounds(area, 2, rgb.shape)
    out_skel = np.zeros(area.shape, bool)
    if box is None:
        return [], out_skel
    x0, y0, x1, y1 = box
    region = area[y0:y1, x0:x1]
    if background is None:
        background = background_colors(rgb, area, skin, width)
    skin_here = skin_mask(rgb[y0:y1, x0:x1], skin, tolerance, background) & region
    # Cut hair-thin bridges, then fill small holes (a glint, a nail). No closing: the thin
    # dark line between two fingers that touch is all that tells them apart.
    small = int(max(1, round(0.12 * width)))
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * small + 1, 2 * small + 1))
    skin_here = cv2.morphologyEx(skin_here.astype(np.uint8), cv2.MORPH_OPEN, k) > 0
    count, labels, stats, _ = cv2.connectedComponentsWithStats((~skin_here).astype(np.uint8), connectivity=4)
    holes = np.zeros(count, bool)
    holes[1:] = stats[1:, cv2.CC_STAT_AREA] < 0.3 * width * width
    skin_here = skin_here | (holes[labels] & region)
    # Specks of skin color in the background are not fingers.
    count, labels, stats, _ = cv2.connectedComponentsWithStats(skin_here.astype(np.uint8), connectivity=8)
    keep = np.zeros(count, bool)
    keep[1:] = stats[1:, cv2.CC_STAT_AREA] >= 0.5 * width * width
    skin_here = keep[labels]
    if anchors is not None and len(anchors):
        count, labels = cv2.connectedComponents(skin_here.astype(np.uint8), connectivity=8)
        hand = np.zeros(count, bool)
        reach = max(2.0, 0.5 * width)
        for ax, ay in anchors:
            ax, ay = ax - x0, ay - y0
            ya, yb = int(max(0, ay - reach)), int(min(skin_here.shape[0], ay + reach + 1))
            xa, xb = int(max(0, ax - reach)), int(min(skin_here.shape[1], ax + reach + 1))
            if ya < yb and xa < xb:
                hand[np.unique(labels[ya:yb, xa:xb])] = True
        hand[0] = False
        if hand.any():
            skin_here = hand[labels]
    skel = prune(thin(skin_here), branch * width)
    # An end is not a tip where the skin runs on out of the area (the palm, the wrist): the
    # skeleton of a cut-off blob ends about its own half width short of the cut.
    depth = cv2.distanceTransform(skin_here.astype(np.uint8), cv2.DIST_L2, 3)
    room = cv2.distanceTransform(np.pad(region, 1).astype(np.uint8), cv2.DIST_L2, 3)[1:-1, 1:-1]
    free = room > depth + 0.5 * width + 2
    ends = [(int(x) + x0, int(y) + y0) for y, x in zip(*np.nonzero(ends_of(skel) & free))]
    out_skel[y0:y1, x0:x1] = skel
    return ends, out_skel


def score(count, expected):
    # type: (int, int) -> float
    """0 for the right number of tips, growing with how far off the count is."""
    return float(abs(count - expected))


def rank(results, area, skin, width, expected, tolerance=30.0, background=None, anchors=None):
    # type: (Sequence[np.ndarray], np.ndarray, Sequence[float], float, int, float, Optional[np.ndarray], Optional[Sequence[Sequence[float]]]) -> List[Tuple[int, int, float]]
    """Order the results by tip count: [(index, tips found, score), ...], best first. Equal
    scores keep the order they came in. Pass the source image's `background` colors: the
    results differ inside the area, not around it."""
    rows = []
    for i, image in enumerate(results):
        found, _ = tips(image, area, skin, width, tolerance, background, anchors)
        rows.append((i, len(found), score(len(found), expected)))
    return sorted(rows, key=lambda row: (row[2], row[0]))


def expected_tips(bones, area):
    # type: (Sequence, np.ndarray) -> int
    """How many tips the strokes ask for inside the area: one per stroke whose tip lies in
    it, away from its edge."""
    h, w = area.shape
    n = 0
    for bone in bones:
        x, y = np.round(bone.points[-1]).astype(int)
        if 0 <= x < w and 0 <= y < h and area[y, x]:
            n += 1
    return n


def area_for(shape, bones, mask=None, margin=0.6):
    # type: (Tuple[int, ...], Sequence, Optional[np.ndarray], float) -> np.ndarray
    """The area the count is made in: the strokes and the user's mask, widened by `margin`
    finger widths so the whole of every finger lies inside it."""
    from .bones import coverage
    width = float(np.median([b.width for b in bones])) if bones else 8.0
    out = coverage(shape, bones)
    if mask is not None:
        out = out | mask
    return grow(out, margin * width)
