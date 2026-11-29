"""Template (eye): an eye drawn from points, the gaze of both eyes, and their symmetry.

An eye is set by its two corners and the circle of its iris. The opening is two lid
curves from corner to corner: the upper lid covers the top of the iris a little, the
lower one meets its bottom. Inside it go the white, the iris with its shading, the pupil
and a highlight, and along the upper lid the line of the lashes. The colors are taken
from the healthy eye.

Every eye has its own frame: `along` runs from the inner corner (by the nose) to the
outer one, `down` across it, towards the cheek. Both eyes of a face seen from the front
look the same in their frames, the one mirrored by the frames themselves; that is what
the symmetry check compares.
"""
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from .common import LUMA

SCALE = 4  # drawn this many times larger, for smooth edges

DEFAULT_COLORS = {"sclera": (238, 236, 240), "iris": (90, 70, 60), "pupil": (25, 18, 18), "lash": (30, 22, 24)}


class Eye(object):
    """One eye.

    inner, outer  the corners, (x, y); inner is the one by the nose
    iris          the center of the iris, (x, y)
    radius        the iris's radius, in pixels
    cover         how much of the iris the upper lid hides, as a share of its radius
    lower         the same for the lower lid
    The defaults hide a good part of the iris at both lids, as a drawn eye does; an eye
    open wide in surprise wants them near 0.
    """

    def __init__(self, inner, outer, iris, radius, cover=0.45, lower=0.25):
        self.inner = np.asarray(inner, np.float64)
        self.outer = np.asarray(outer, np.float64)
        self.iris = np.asarray(iris, np.float64)
        self.radius = float(radius)
        self.cover = float(cover)
        self.lower = float(lower)

    def frame(self):
        """(along, down, length): unit vectors of the eye's frame and its width."""
        way = self.outer - self.inner
        length = float(np.linalg.norm(way))
        if length < 1e-6:
            raise ValueError("an eye needs two different corners")
        along = way / length
        down = np.array([-along[1], along[0]])
        if down[1] < 0:
            down = -down
        return along, down, length

    def local(self, point):
        along, down, _ = self.frame()
        d = np.asarray(point, np.float64) - self.inner
        return float(d @ along), float(d @ down)

    def image(self, u, v):
        along, down, _ = self.frame()
        return self.inner + along * u + down * v

    def lids(self, steps=40):
        # type: (int) -> Tuple[np.ndarray, np.ndarray]
        """The upper and the lower lid as n x 2 point lists, inner corner to outer."""
        _, _, length = self.frame()
        iu, iv = self.local(self.iris)
        r = self.radius
        top = iv - r * (1.0 - self.cover)  # where the upper lid crosses the iris's middle line
        bottom = iv + r * (1.0 - self.lower)
        cu = float(np.clip(iu, 0.25 * length, 0.75 * length))
        t = np.linspace(0.0, 1.0, steps)[:, None]

        def curve(peak):
            # A quadratic curve from corner to corner whose highest point is `peak`.
            control = np.array([cu, 2.0 * peak])
            a, b = np.array([0.0, 0.0]), np.array([length, 0.0])
            pts = (1 - t) ** 2 * a + 2 * (1 - t) * t * control + t ** 2 * b
            return np.array([self.image(u, v) for u, v in pts])

        return curve(min(top, -0.05 * length)), curve(max(bottom, 0.05 * length))

    def lash_line(self):
        # type: () -> np.ndarray
        """The upper lid with a short flick past the outer corner, rising a little: where
        the lash line is drawn."""
        upper, _ = self.lids()
        along, down, _ = self.frame()
        tail = upper[-1] - upper[-3]
        tail = tail / max(float(np.linalg.norm(tail)), 1e-6)
        r = self.radius
        flick = [upper[-1] + (tail * 0.7 + along * 0.3) * r * k - down * r * 0.12 * k * k for k in (0.2, 0.4)]
        return np.vstack([upper, flick])

    def opening(self, shape):
        # type: (Tuple[int, ...]) -> np.ndarray
        """Bool mask of the eye's opening."""
        upper, lower = self.lids()
        mask = np.zeros(shape[:2], np.uint8)
        cv2.fillPoly(mask, [np.round(np.vstack([upper, lower[::-1]]) * 4).astype(np.int32)], 1, cv2.LINE_8, shift=2)
        return mask > 0


def _disk(shape, center, radius):
    mask = np.zeros(shape[:2], np.uint8)
    cv2.circle(mask, (int(round(center[0] * 4)), int(round(center[1] * 4))), int(round(radius * 4)), 1, -1,
               cv2.LINE_8, shift=2)
    return mask > 0


def colors_of(rgb, eye):
    # type: (np.ndarray, Eye) -> Dict[str, Tuple[int, int, int]]
    """The colors of a drawn eye, taken from a healthy one: the iris from a ring around
    the pupil (highlights left out), the pupil from the darkest middle, the white from the
    brightest of the opening, the lashes from the darkest along the upper lid."""
    out = dict(DEFAULT_COLORS)
    shape = rgb.shape
    opening = eye.opening(shape)
    r = eye.radius
    iris = _disk(shape, eye.iris, r) & opening
    ring = iris & ~_disk(shape, eye.iris, 0.45 * r)
    pixels = rgb.astype(np.float32)
    tone = pixels @ LUMA
    if ring.sum() >= 8:
        t = tone[ring]
        keep = ring.copy()
        keep[ring] = t <= np.percentile(t, 80)
        out["iris"] = tuple(int(v) for v in np.median(pixels[keep], axis=0))
    middle = iris & _disk(shape, eye.iris, 0.45 * r)
    if middle.sum() >= 4:
        t = tone[middle]
        dark = middle.copy()
        dark[middle] = t <= np.percentile(t, 25)
        out["pupil"] = tuple(int(v) for v in np.median(pixels[dark], axis=0))
    white = opening & ~_disk(shape, eye.iris, 1.1 * r)
    if white.sum() >= 8:
        t = tone[white]
        bright = white.copy()
        bright[white] = (t >= np.percentile(t, 80)) & (t <= np.percentile(t, 98))
        out["sclera"] = tuple(int(v) for v in np.median(pixels[bright], axis=0))
    upper, _ = eye.lids()
    band = np.zeros(shape[:2], np.uint8)
    cv2.polylines(band, [np.round(upper).astype(np.int32)], False, 1, int(max(2, round(0.5 * r))))
    band = band > 0
    if band.sum() >= 8:
        t = tone[band]
        dark = band.copy()
        dark[band] = t <= np.percentile(t, 8)
        out["lash"] = tuple(int(v) for v in np.median(pixels[dark], axis=0))
    return out


def gaze(eyes, x, y):
    # type: (Sequence[Eye], float, float) -> List[Eye]
    """Both irises moved together: by (x, y) iris radii, in the picture's directions, each
    kept far enough inside its opening to stay an eye."""
    out = []
    for eye in eyes:
        moved = eye.iris + np.array([x, y]) * eye.radius
        _, _, length = eye.frame()
        u, v = eye.local(moved)
        u = float(np.clip(u, 0.6 * eye.radius, length - 0.6 * eye.radius))
        iu, iv = eye.local(eye.iris)
        v = float(np.clip(v, iv - 0.5 * eye.radius, iv + 0.5 * eye.radius))
        out.append(Eye(eye.inner, eye.outer, eye.image(u, v), eye.radius, eye.cover, eye.lower))
    return out


def draw(rgb, eyes, colors=None, lash=0.3, highlight=(-0.35, -0.35), shading=0.5):
    # type: (np.ndarray, Sequence[Eye], Optional[Dict[str, Sequence[float]]], float, Sequence[float], float) -> np.ndarray
    """Draw every eye over the picture.

    colors     sclera, iris, pupil, lash; None samples each eye itself
    lash       width of the lash line along the upper lid, at its widest, in iris radii;
               0 for none
    highlight  where the main highlight sits in the iris, in radii from its middle (x, y);
               a small second one sits across from it
    shading    0..1: how much the upper lid shades the white and the iris
    """
    out = rgb.astype(np.float32)
    h, w = rgb.shape[:2]
    for eye in eyes:
        c = {k: np.array(v, np.float32) for k, v in (colors or colors_of(rgb, eye)).items()}
        r = eye.radius
        upper, lower = eye.lids()
        pad = int(2 * r + 4)
        x0 = int(max(0, min(upper[:, 0].min(), lower[:, 0].min()) - pad))
        x1 = int(min(w, max(upper[:, 0].max(), lower[:, 0].max()) + pad + 1))
        y0 = int(max(0, min(upper[:, 1].min(), eye.iris[1] - r) - pad))
        y1 = int(min(h, max(lower[:, 1].max(), eye.iris[1] + r) + pad + 1))
        if x1 <= x0 or y1 <= y0:
            continue
        big = ((y1 - y0) * SCALE, (x1 - x0) * SCALE)
        offset = np.array([x0, y0], np.float64)

        def poly(points):
            mask = np.zeros(big, np.uint8)
            cv2.fillPoly(mask, [np.round((points - offset) * SCALE).astype(np.int32)], 255, cv2.LINE_AA)
            return mask

        def circle(center, radius):
            mask = np.zeros(big, np.uint8)
            cx, cy = (np.asarray(center) - offset) * SCALE
            cv2.circle(mask, (int(round(cx)), int(round(cy))), int(round(radius * SCALE)), 255, -1, cv2.LINE_AA)
            return mask

        def small(mask):
            return cv2.resize(mask, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0

        opening = small(poly(np.vstack([upper, lower[::-1]])))
        iris = small(circle(eye.iris, r)) * opening
        pupil = small(circle(eye.iris, 0.3 * r)) * opening
        spot = eye.iris + np.array(highlight, np.float64) * r
        shine = small(circle(spot, 0.16 * r)) * opening
        second = eye.iris - np.array(highlight, np.float64) * r * 0.85
        shine = np.maximum(shine, 0.8 * small(circle(second, 0.08 * r)) * opening)

        # Distance under the upper lid, for its shadow on the white and the iris.
        ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float32) + 0.5
        along, down, _ = eye.frame()
        lid_v = np.interp((xs - eye.inner[0]) * along[0] + (ys - eye.inner[1]) * along[1],
                          [(p - eye.inner) @ along for p in upper], [(p - eye.inner) @ down for p in upper])
        under = ((xs - eye.inner[0]) * down[0] + (ys - eye.inner[1]) * down[1]) - lid_v
        lid_shadow = 1.0 - shading * 0.45 * np.exp(-np.clip(under, 0, None) / max(1.0, 0.5 * r))

        # The iris: dark at the top, where the lid shades it, light at the bottom, with a
        # dark ring at its rim, as drawn eyes are.
        dist = np.hypot(xs - eye.iris[0], ys - eye.iris[1]) / max(r, 1e-6)
        rel_v = ((xs - eye.iris[0]) * down[0] + (ys - eye.iris[1]) * down[1]) / max(r, 1e-6)
        iris_tone = 0.55 + 0.4 * (np.clip(rel_v, -1, 1) + 1) / 2 * 1.6
        rim = np.clip((dist - 0.72) / 0.22, 0.0, 1.0)
        iris_tone = iris_tone * (1.0 - 0.45 * rim * rim * (3 - 2 * rim))
        iris_tone = iris_tone[..., None]
        layer = out[y0:y1, x0:x1]
        white = c["sclera"][None, None, :] * lid_shadow[..., None]
        layer = layer * (1 - opening[..., None]) + white * opening[..., None]
        iris_paint = c["iris"][None, None, :] * iris_tone * lid_shadow[..., None]
        layer = layer * (1 - iris[..., None]) + iris_paint * iris[..., None]
        layer = layer * (1 - pupil[..., None]) + c["pupil"][None, None, :] * pupil[..., None]
        layer = layer * (1 - shine[..., None]) + np.array([255, 255, 255], np.float32) * shine[..., None]

        if lash > 0:
            ink = np.zeros(big, np.uint8)
            pts = np.round((eye.lash_line() - offset) * SCALE).astype(np.int32)
            n = len(pts)
            # Thin at the inner corner, widest towards the outer one, thinning again in
            # the flick past it.
            for i in range(n - 1):
                k = i / float(n - 1)
                width = lash * r * SCALE * (0.25 + 0.75 * min(1.0, k / 0.75)) * (1.0 - 0.6 * max(0.0, k - 0.9) / 0.1)
                cv2.line(ink, tuple(pts[i]), tuple(pts[i + 1]), 255, int(max(1, round(width))), cv2.LINE_AA)
            # The lower lid: a faint thin line along its outer part only.
            low = np.round((lower[int(len(lower) * 0.4):] - offset) * SCALE).astype(np.int32)
            cv2.polylines(ink, [low], False, 70, int(max(1, round(0.05 * r * SCALE))), cv2.LINE_AA)
            a = small(ink)[..., None]
            layer = layer * (1 - a) + c["lash"][None, None, :] * a
        out[y0:y1, x0:x1] = layer
    return np.clip(out, 0, 255).astype(np.uint8)


def area(shape, eyes, grow=0.45):
    # type: (Tuple[int, ...], Sequence[Eye], float) -> np.ndarray
    """The eyes' openings and lash lines, widened by `grow` iris radii."""
    out = np.zeros(shape[:2], bool)
    for eye in eyes:
        here = eye.opening(shape) | _disk(shape, eye.iris, eye.radius)
        band = np.zeros(shape[:2], np.uint8)
        cv2.polylines(band, [np.round(eye.lash_line()).astype(np.int32)], False, 1,
                      int(max(2, round(0.5 * eye.radius))))
        here |= band > 0
        r = int(max(2, round(grow * eye.radius)))
        out |= cv2.dilate(here.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1,) * 2)) > 0
    return out


def strength_map(shape, eyes, level=0.5):
    # type: (Tuple[int, ...], Sequence[Eye], float) -> np.ndarray
    """The denoise for a pass over drawn eyes: enough for the model to give the drawn eye
    the picture's own style, little enough for the shape, the place of the irises and the
    gaze to stay (0.5 did both on anime faces; 0.42 kept more of the plain drawing)."""
    out = np.zeros(shape[:2], np.float32)
    out[area(shape, eyes)] = level
    r = float(np.median([e.radius for e in eyes])) if eyes else 4.0
    return cv2.GaussianBlur(out, (0, 0), max(1.0, 0.3 * r))


# ---------------------------------------------------------------- symmetry

def _to_frame(eye, width):
    along, down, length = eye.frame()
    height = int(round(width * 0.75))
    src = np.float32([eye.inner, eye.outer, eye.inner + down * length * 0.5])
    dst = np.float32([[0, height / 2.0], [width, height / 2.0], [0, height / 2.0 + width * 0.5]])
    return cv2.getAffineTransform(src, dst), (width, height), length


def unrolled(rgb, eye, width=64):
    # type: (np.ndarray, Eye, int) -> Tuple[np.ndarray, np.ndarray]
    """The eye in its own frame, as a gray picture `width` wide, with its opening as a bool
    mask: inner corner at the left, outer at the right, its middle line across the middle.
    Both eyes of a face come out alike, one of them mirrored by its frame."""
    m, size, length = _to_frame(eye, width)
    gray = rgb.astype(np.float32) @ LUMA
    flags = cv2.INTER_AREA if width < length else cv2.INTER_LINEAR
    picture = cv2.warpAffine(gray, m, size, flags=flags, borderMode=cv2.BORDER_REPLICATE)
    # Highlights go: the light falls on both eyes from the same side, so in their mirrored
    # frames the highlights sit on opposite sides, and that is no fault. A gray opening
    # takes away bright spots smaller than a fifth of the eye's height; a light blur then
    # forgives the pixel the two frames never quite agree on.
    spot = int(max(3, round(0.1 * width))) | 1
    picture = cv2.morphologyEx(picture, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (spot, spot)))
    picture = cv2.GaussianBlur(picture, (0, 0), 1.0)
    opening = cv2.warpAffine(eye.opening(rgb.shape).astype(np.float32), m, size, flags=cv2.INTER_LINEAR) > 0.5
    return picture, opening


def asymmetry(rgb, first, second, width=64):
    # type: (np.ndarray, Eye, Eye, int) -> float
    """How unlike two eyes are, each in its own frame: 0 for twins, about 1 for no likeness
    at all. Only the openings are compared (brows and hair around them may differ), and
    brightness and contrast are evened out first: one eye in shadow is no fault."""
    a, open_a = unrolled(rgb, first, width)
    b, open_b = unrolled(rgb, second, width)
    both = cv2.dilate((open_a | open_b).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    if both.sum() < 16:
        return 1.0

    def norm(x):
        x = x[both]
        x = x - x.mean()
        return x / max(float(x.std()), 1e-3)

    return float(np.mean(np.abs(norm(a) - norm(b))) / 1.13)  # 1.13: the mean of |x - y| for unlike noise
