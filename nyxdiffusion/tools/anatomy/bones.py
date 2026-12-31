"""Bones: tapered drafts drawn along strokes the user places.

A stroke runs from the base of a finger (where it grows out of the hand) to its tip. The
number and the position of the fingers are those of the strokes; the draft only has to be
good enough for an inpaint pass at moderate denoise to turn it into a real finger.

All functions take and return RGB uint8 arrays. Nothing here knows about the host.
"""
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from .common import LUMA, disk_pixels, line_color, middle_color, polygon_mask  # noqa: F401
from .erase import erase as erase_area

# Shape of each preset. taper: width at the tip as a share of the width at the base.
# Shape of each preset. taper: width at the tip as a share of the width at the base.
# joint: how much wider the bone is at each of its inner points (an elbow, a knee).
PRESETS = {
    "finger": {"taper": 0.78, "joint": 0.0},
    "toe": {"taper": 0.92, "joint": 0.0},
    "limb": {"taper": 0.6, "joint": 0.08},
}  # type: Dict[str, Dict[str, float]]

class Bone(object):
    """One stroke.

    points  n x 2 (x, y) in image pixels, from the base to the tip; two points or more
    width   thickness at the base, in pixels
    taper   width at the tip as a share of `width`; None takes the preset's
    preset  finger, toe, or limb: an arm or a leg from shoulder (hip) through elbow (knee)
            to wrist (ankle), its inner points the joints, a little wider there
    """

    def __init__(self, points, width, taper=None, preset="finger"):
        self.points = np.asarray(points, np.float64).reshape(-1, 2)
        if len(self.points) < 2:
            raise ValueError("a bone needs two points or more")
        self.width = float(width)
        self.preset = preset if preset in PRESETS else "finger"
        self.taper = float(PRESETS[self.preset]["taper"] if taper is None else taper)
        self.joint = float(PRESETS[self.preset].get("joint", 0.0))

    def length(self):
        return float(np.linalg.norm(np.diff(self.points, axis=0), axis=1).sum())


def _shape(bone, xs, ys):
    """For every pixel of the grid: how deep inside the bone it lies (pixels, negative
    outside), where across it (-1 on one edge, 1 on the other), and how far along it from
    the base (pixels; negative behind the base, in the palm)."""
    pts = bone.points
    seg = np.diff(pts, axis=0)
    seg_len = np.maximum(np.linalg.norm(seg, axis=1), 1e-6)
    starts = np.concatenate([[0.0], np.cumsum(seg_len)])
    total = starts[-1]
    depth = np.full(xs.shape, -1e9, np.float64)
    across = np.zeros(xs.shape, np.float64)
    along = np.zeros(xs.shape, np.float64)
    for i in range(len(seg)):
        dx, dy = seg[i] / seg_len[i]
        ox, oy = xs - pts[i, 0], ys - pts[i, 1]
        raw = ox * dx + oy * dy
        t = np.clip(raw, 0.0, seg_len[i])
        side = ox * -dy + oy * dx  # signed distance from the line, to the left of it
        dist = np.hypot(ox - t * dx, oy - t * dy)
        s = (starts[i] + t) / max(total, 1e-6)
        radius = 0.5 * bone.width * (1.0 - (1.0 - bone.taper) * s)
        if bone.joint > 0 and len(pts) > 2:
            # Wider at the joints, the inner points of the stroke.
            for j in range(1, len(pts) - 1):
                sj = starts[j] / max(total, 1e-6)
                radius = radius * (1.0 + bone.joint * np.exp(-((s - sj) / 0.16) ** 2))
        here = radius - dist
        better = here > depth
        depth = np.where(better, here, depth)
        across = np.where(better, np.clip(side / np.maximum(radius, 1e-6), -1.0, 1.0), across)
        position = starts[i] + (np.where(raw < 0.0, raw, t) if i == 0 else t)
        along = np.where(better, position, along)
    return depth, across, along


def _normal(bone):
    """Unit vector across the bone, to its left, at its middle."""
    d = bone.points[-1] - bone.points[0]
    d = d / max(np.linalg.norm(d), 1e-6)
    return np.array([-d[1], d[0]])




def sample_color(rgb, bone, mask=None):
    # type: (np.ndarray, Bone, Optional[np.ndarray]) -> Tuple[int, int, int]
    """The color of what the finger grows from: the skin (or glove, or sleeve) at its base.

    The sample is taken a little behind the base, inside the palm: right at the base an
    outer finger often touches the background. Pixels under the mask are the bad fingers
    and are left out when enough others remain. Of what is left, the ones close to the
    middle tone win: a dark line at the edge of the hand must not tint the finger.
    """
    way = bone.points[1] - bone.points[0]
    way = way / max(np.linalg.norm(way), 1e-6)
    pixels = disk_pixels(rgb, bone.points[0] - way * 0.7 * bone.width, 0.6 * bone.width, mask)
    return middle_color(pixels)


def hand_color(rgb, bones, mask=None):
    # type: (np.ndarray, Sequence[Bone], Optional[np.ndarray]) -> Tuple[int, int, int]
    """One color for all the fingers of a hand: the sample most of the bones agree on.
    A bone whose base lies at the edge of the hand samples the background; it is outvoted."""
    samples = np.array([sample_color(rgb, bone, mask) for bone in bones], np.float32)
    if len(samples) < 3:
        return tuple(int(v) for v in samples[0])
    middle = np.median(samples, axis=0)
    apart = np.linalg.norm(samples - middle, axis=1)
    agree = samples[apart <= max(20.0, np.median(apart) * 1.5)]
    return tuple(int(v) for v in np.median(agree, axis=0))




def light_side(rgb, bones, mask):
    # type: (np.ndarray, Sequence[Bone], Optional[np.ndarray]) -> np.ndarray
    """Which way the light comes from, as a unit vector in the image (x, y): the way the
    tone of the hand grows, over a wide area around the bases of the fingers."""
    gray = rgb.astype(np.float32) @ LUMA
    width = float(np.median([b.width for b in bones]))
    blurred = cv2.GaussianBlur(gray, (0, 0), max(2.0, 1.5 * width))
    gy, gx = np.gradient(blurred)
    total = np.zeros(2)
    for bone in bones:
        x, y = np.clip(np.round(bone.points[0]).astype(int), 0, [rgb.shape[1] - 1, rgb.shape[0] - 1])
        total += (gx[y, x], gy[y, x])
    size = np.linalg.norm(total)
    if size < 0.02 * len(bones):
        return np.array([0.0, -1.0])  # no clear direction: from above
    return total / size






def draft(rgb, bones, mask=None, color=None, outline=0.0, shading=0.6, surface=0.5, erase=True):
    # type: (np.ndarray, Sequence[Bone], Optional[np.ndarray], Optional[Tuple[int, int, int]], float, float, float, bool) -> np.ndarray
    """Draw the bones into the image.

    mask     bool array of the image's size: the area the user outlined (the bad fingers);
             with `erase` it is painted over with its surroundings first. None: draw only.
    color    the fingers' color; None samples it at the base of each bone
    outline  width of a drawn outline in pixels, for anime and other line art; 0 for none
    shading  0..1: how round the fingers look (light on one side, shadow on the other)
    surface  0..1: how much of the hand's own wide light and shadow shows on the fingers
    Bones are drawn in order: a later one lies over an earlier one.
    """
    if not bones:
        return rgb
    if mask is not None and not mask.any():
        mask = None
    source = rgb
    skin = np.array(color if color is not None else hand_color(source, bones, mask), np.float32)
    width = float(np.median([b.width for b in bones]))
    base = erase_area(rgb, mask, width, skin) if (mask is not None and erase) else rgb
    out = base.astype(np.float32)
    light = light_side(source, bones, mask)
    gray = base.astype(np.float32) @ LUMA
    lines = None
    if outline > 0:
        around = mask if mask is not None else coverage(rgb.shape, bones)
        lines = np.array(line_color(source, around, int(max(4, max(b.width for b in bones))), skin), np.float32)
    h, w = rgb.shape[:2]
    for bone in bones:
        reach = 0.5 * bone.width + outline + 2
        x0, y0 = np.floor(bone.points.min(axis=0) - reach).astype(int)
        x1, y1 = np.ceil(bone.points.max(axis=0) + reach).astype(int) + 1
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
        if x1 <= x0 or y1 <= y0:
            continue
        xs, ys = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        depth, across, along = _shape(bone, xs, ys)
        alpha = np.clip(depth + 0.5, 0.0, 1.0).astype(np.float32)
        # The finger grows out of the palm: behind its base it fades into what is there.
        root = 0.5 * bone.width
        alpha *= np.clip(1.0 + along / root, 0.0, 1.0).astype(np.float32)
        if not alpha.any():
            continue

        # A round finger: its surface turns from the light on one side to the shadow on the
        # other. `across` is the place across the finger; the light comes from `side`.
        side = float(np.clip(np.dot(light, _normal(bone)), -1.0, 1.0))
        up = np.sqrt(np.clip(1.0 - across ** 2, 0.0, 1.0))
        facing = across * side + up * np.sqrt(1.0 - side ** 2)
        tone = 1.0 + shading * (0.35 * facing - 0.12)
        paint = skin[None, None, :] * tone[..., None].astype(np.float32)
        if surface > 0:
            wide = cv2.GaussianBlur(gray[y0:y1, x0:x1], (0, 0), max(1.5, bone.width))
            inside = alpha > 0.5
            level = float(np.median(wide[inside])) if inside.any() else float(wide.mean())
            paint += ((wide - level) * 0.8 * surface)[..., None]
        if lines is not None:
            # The outline sits on the edge of the finger, inside it.
            edge = np.clip((outline - depth) / max(outline, 1.0) + 0.5, 0.0, 1.0)
            edge = np.where(depth > -0.5, edge, 0.0)
            # No line where the finger meets the palm: it starts a little past the base.
            edge = (edge * np.clip(along / root - 0.2, 0.0, 1.0)).astype(np.float32)
            paint = paint * (1.0 - edge[..., None]) + lines[None, None, :] * edge[..., None]
        a = alpha[..., None]
        out[y0:y1, x0:x1] = out[y0:y1, x0:x1] * (1.0 - a) + paint * a
    return np.clip(out, 0, 255).astype(np.uint8)


def coverage(shape, bones):
    # type: (Tuple[int, ...], Sequence[Bone]) -> np.ndarray
    """Bool mask of the pixels the bones cover."""
    h, w = shape[:2]
    covered = np.zeros((h, w), bool)
    for bone in bones:
        reach = 0.5 * bone.width + 2
        x0, y0 = np.floor(bone.points.min(axis=0) - reach).astype(int)
        x1, y1 = np.ceil(bone.points.max(axis=0) + reach).astype(int) + 1
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
        if x1 <= x0 or y1 <= y0:
            continue
        xs, ys = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        depth, _, _ = _shape(bone, xs, ys)
        covered[y0:y1, x0:x1] |= depth > 0
    return covered


def blend_mask(shape, bones, mask=None, grow=0.35):
    # type: (Tuple[int, ...], Sequence[Bone], Optional[np.ndarray], float) -> np.ndarray
    """The area handed to the model: the user's mask and the bones, with a margin of
    `grow` bone widths around the bones so their edges are blended in too."""
    area = coverage(shape, bones)
    width = float(np.median([b.width for b in bones])) if bones else 8.0
    r = int(max(2, round(grow * width)))
    area = cv2.dilate(area.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1,) * 2)) > 0
    if mask is not None:
        area |= mask
    return area


def strength_map(shape, bones, mask=None, drawn=0.5, erased=0.85, grow=0.12, outside=0.35):
    # type: (Tuple[int, ...], Sequence[Bone], Optional[np.ndarray], float, float, float, float) -> np.ndarray
    """How strongly the model may repaint each pixel (0..1, float32), for a pass that takes
    a different denoise per pixel (Differential Diffusion, soft inpainting).

    The new fingers get `drawn`: low, so that their number and place survive. What was
    erased around them gets `erased`: high. An erased finger leaves a flat patch of its own
    shape, and at the low strength the model reads that patch as a finger and draws it back.

    The drawn level reaches only `grow` finger widths past the finger's edge: a bad finger
    often lies right beside the new one, and a wider margin hands it the low strength.
    Outside the mask the margin is wider (`outside`), so the new finger's edges still blend.
    """
    width = float(np.median([b.width for b in bones])) if bones else 8.0
    near = blend_mask(shape, bones, None, grow)
    area = blend_mask(shape, bones, None, outside)
    if mask is not None:
        area = near | (area & ~mask)
    out = np.zeros(shape[:2], np.float32)
    if mask is not None:
        out[mask] = erased
    out[area] = drawn
    # Soft steps between the levels and at the outer edge; the drawn level is kept whole
    # over the bones themselves.
    out = cv2.GaussianBlur(out, (0, 0), max(1.0, 0.15 * width))
    out[coverage(shape, bones)] = drawn
    return out




def erased_area(shape, bones, mask, grow=0.12):
    # type: (Tuple[int, ...], Sequence[Bone], Optional[np.ndarray], float) -> np.ndarray
    """What `draft` paints over and does not draw on: the mask without the new fingers and
    their near edge. This is what a background pass works on (passes.plan)."""
    if mask is None:
        return np.zeros(shape[:2], bool)
    return mask & ~blend_mask(shape, bones, None, grow)


def palm_area(shape, bones):
    # type: (Tuple[int, ...], Sequence[Bone]) -> np.ndarray
    """The hand the fingers grow out of (or the foot, for toes): what lies between their bases
    and behind them, towards the wrist. The user who paints over the whole hand paints this
    too, but nothing is drawn there: erased, it came back as whatever stands behind the hand.
    It reaches back about as far as the bases lie apart."""
    canvas = np.zeros(shape[:2], np.uint8)
    roots = [b for b in bones if b.preset != "limb"]
    if not roots:
        return canvas > 0
    width = float(np.median([b.width for b in roots]))
    base = np.array([b.points[0] for b in roots], np.float64)
    ahead = np.array([b.points[-1] - b.points[0] for b in roots], np.float64)
    ahead = (ahead / np.maximum(np.linalg.norm(ahead, axis=1), 1e-6)[:, None]).mean(axis=0)
    ahead /= max(float(np.linalg.norm(ahead)), 1e-6)
    apart = max(float(np.linalg.norm(a - b)) for a in base for b in base)
    back = base - ahead * max(1.2 * apart, 3.0 * width)
    hull = cv2.convexHull(np.concatenate([base, back]).astype(np.float32))
    cv2.fillPoly(canvas, [np.round(hull).astype(np.int32)], 1, cv2.LINE_8)
    if len(roots) < 3:  # a line or a sliver: as wide as the fingers
        for a, b in zip(base, back):
            cv2.line(canvas, tuple(int(round(v)) for v in a), tuple(int(round(v)) for v in b), 1, max(1, int(round(width))))
    return canvas > 0


def overlay(rgb, bones, mask=None):
    # type: (np.ndarray, Sequence[Bone], Optional[np.ndarray]) -> np.ndarray
    """The image with the strokes (green, tip marked) and the mask's edge (yellow) drawn
    on it: what the editor will show while the user places the bones."""
    out = np.ascontiguousarray(rgb).copy()
    thick = max(1, int(round(min(rgb.shape[:2]) / 500.0)))
    if mask is not None:
        contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(out, contours, -1, (255, 210, 0), thick, cv2.LINE_AA)
    for bone in bones:
        pts = np.round(bone.points).astype(np.int32)
        cv2.polylines(out, [pts], False, (0, 255, 120), thick, cv2.LINE_AA)
        cv2.circle(out, tuple(int(v) for v in pts[-1]), thick * 2 + 1, (0, 255, 120), -1, cv2.LINE_AA)
    return out


def bones_from(spec):
    # type: (Dict) -> List[Bone]
    """Bones from a plain description: {"preset", "width", "bones": [[[x, y], ...], ...]},
    where a bone may also be {"points", "width", "taper"} to differ from the rest."""
    preset = spec.get("preset", "finger")
    out = []
    for item in spec["bones"]:
        if isinstance(item, dict):
            out.append(Bone(item["points"], item.get("width", spec["width"]), item.get("taper"), preset))
        else:
            out.append(Bone(item, spec["width"], None, preset))
    return out
