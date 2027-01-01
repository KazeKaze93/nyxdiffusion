"""3D: a hand or a foot built in three dimensions, posed, and laid over the picture.

The model is made of a slab for the palm (or the sole): a flat outline with rounded edges,
and capsules (a sphere swept along a segment): three for each finger, two for each toe. A pose bends the joints; the whole model
is then turned (yaw, pitch), placed along a line the user draws (wrist to the tip of the
middle finger, heel to the tip of the second toe) and seen straight on, without
perspective. From it come:

depth      near is bright, as a depth ControlNet expects
shade      how much each pixel faces the light, for a draft painted in the skin's color
silhouette the pixels the model covers
joints     21 points in OpenPose's order, for a skeleton guide (hands only)

No 3D library is used: each capsule is rasterized on its own and a depth buffer keeps the
nearest. Units inside the model: the palm (or the sole) is 1 long.
"""
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

# Curl of thumb, index, middle, ring, little (0 straight, 1 fully bent), and the spread.
POSES = {
    "hand": {
        "open": ([0.0, 0.0, 0.0, 0.0, 0.0], 1.0),
        "relaxed": ([0.2, 0.25, 0.3, 0.35, 0.4], 0.6),
        "fist": ([0.8, 1.0, 1.0, 1.0, 1.0], 0.2),
        "point": ([0.7, 0.0, 1.0, 1.0, 1.0], 0.4),
        "peace": ([0.7, 0.0, 0.0, 1.0, 1.0], 1.5),
        "thumbs_up": ([0.0, 1.0, 1.0, 1.0, 1.0], 0.2),
        "grip": ([0.5, 0.6, 0.6, 0.6, 0.6], 0.5),
    },
    "foot": {
        "flat": ([0.0, 0.0, 0.0, 0.0, 0.0], 1.0),
        "curled": ([0.8, 0.8, 0.8, 0.8, 0.8], 0.8),
        "spread": ([0.0, 0.0, 0.0, 0.0, 0.0], 1.8),
    },
}

# Hand: knuckle (x, y) on the palm, phalanx lengths, base radius, fan angle in degrees.
# The thumb is on the -x side.
_FINGERS = [
    ((-0.33, 0.98), (0.42, 0.25, 0.20), 0.085, -8.0),   # index
    ((-0.11, 1.00), (0.46, 0.28, 0.21), 0.088, 0.0),    # middle
    ((0.11, 0.97), (0.43, 0.26, 0.20), 0.083, 7.0),     # ring
    ((0.32, 0.90), (0.33, 0.20, 0.18), 0.070, 15.0),    # little
]
_THUMB = ((-0.36, 0.22, 0.04), (0.33, 0.27, 0.22), 0.10)
# The length from the wrist to the tip of the open middle finger: what the line spans.
_HAND_LENGTH = 1.0 + 0.46 + 0.28 + 0.21

# Foot, seen from above: toe base (x, y), segment lengths, radius, fan angle.
_TOES = [
    ((-0.17, 0.92), (0.15, 0.12), 0.075, -4.0),   # big toe
    ((-0.03, 0.96), (0.12, 0.09), 0.050, 0.0),    # second
    ((0.07, 0.94), (0.10, 0.08), 0.047, 4.0),
    ((0.16, 0.90), (0.09, 0.07), 0.044, 8.0),
    ((0.24, 0.84), (0.08, 0.06), 0.040, 13.0),
]
_FOOT_LENGTH = 0.96 + 0.12 + 0.09


def _rot_x(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def _rot_y(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def _rot_z(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def _rodrigues(v, axis, angle):
    k = axis / max(np.linalg.norm(axis), 1e-9)
    return v * np.cos(angle) + np.cross(k, v) * np.sin(angle) + k * np.dot(k, v) * (1 - np.cos(angle))


class Model(object):
    """A posed hand or foot.

    kind     "hand" or "foot"
    line     [(x, y), (x, y)] in the picture: wrist to the middle fingertip, or heel to the
             second toe's tip
    thumb    "left" or "right" of the line, as seen in the picture (the big toe for a foot)
    curl     five values 0..1, thumb (big toe) first
    spread   how far the fingers fan out; 1 is a relaxed open hand
    yaw      turn about the line, in degrees: the hand seen from its side
    pitch    tilt towards or away from the viewer, in degrees
    """

    def __init__(self, kind, line, thumb="left", curl=None, spread=1.0, yaw=0.0, pitch=0.0):
        self.kind = "foot" if kind == "foot" else "hand"
        self.line = np.asarray(line, np.float64).reshape(2, 2)
        if np.linalg.norm(self.line[1] - self.line[0]) < 1e-6:
            raise ValueError("a 3D model needs a line of some length")
        self.thumb = "right" if thumb == "right" else "left"
        self.curl = [float(np.clip(c, 0.0, 1.0)) for c in (curl if curl is not None else [0.0] * 5)][:5]
        while len(self.curl) < 5:
            self.curl.append(0.0)
        self.spread = float(spread)
        self.yaw = float(yaw)
        self.pitch = float(pitch)

    # ------------------------------------------------------------ the model in its own space

    def _hand(self):
        """(capsules, joints, slabs): capsules as (a, b, ra, rb, part) in model space; joints
        the 21 OpenPose points; slabs as (outline points, half thickness, part)."""
        caps = []
        # The palm: a flat outline from the wrist round the knuckles, with rounded edges.
        palm = [(-0.27, -0.02), (-0.36, 0.28), (-0.41, 0.70), (-0.42, 0.97), (-0.22, 1.06), (-0.02, 1.08),
                (0.18, 1.04), (0.38, 0.96), (0.42, 0.62), (0.36, 0.22), (0.25, -0.02)]
        slabs = [([np.array([x, y, 0.0]) for x, y in palm], 0.12, "palm")]
        # A short stub of the wrist, so the hand grows out of an arm.
        caps.append((np.array([0.0, 0.05, 0.0]), np.array([0.0, -0.35, 0.0]), 0.2, 0.19, "wrist"))

        joints = [np.array([0.0, 0.0, 0.0])]
        # Thumb: from its base at the side of the palm, out and up, bending across the palm.
        base, lengths, r = _THUMB
        c = self.curl[0]
        direction = np.array([-0.62, 0.74, 0.26])
        direction = _rot_z(np.radians(-35.0 * c)).dot(direction)  # across the palm
        axis = np.cross(direction, np.array([0.0, 0.0, 1.0]))
        p = np.array(base)
        joints.append(p.copy())
        for i, (length, bend) in enumerate(zip(lengths, (30.0, 45.0, 45.0))):
            direction = _rodrigues(direction, axis, np.radians(bend * c))
            q = p + direction * length
            caps.append((p, q, r * (1.0 - 0.08 * i), r * (0.92 - 0.08 * i), "thumb"))
            p = q
            joints.append(p.copy())
        # Fingers: fanned in the palm's plane, bent towards the palm (the viewer's side).
        for k, ((x, y), lengths, r, fan) in enumerate(_FINGERS):
            c = self.curl[k + 1]
            angle = -np.radians(fan * self.spread * (1.0 - 0.6 * c))  # a positive turn goes to -x, the thumb's side
            p = np.array([x, y, 0.0])
            joints.append(p.copy())
            bend = 0.0
            for i, (length, flex) in enumerate(zip(lengths, (80.0, 100.0, 70.0))):
                bend += np.radians(flex * c)
                direction = _rot_z(angle).dot(np.array([0.0, np.cos(bend), np.sin(bend)]))
                q = p + direction * length
                caps.append((p, q, r * (1.0 - 0.06 * i), r * (0.94 - 0.06 * i), "finger%d" % k))
                p = q
                joints.append(p.copy())
        return caps, joints, slabs

    def _foot(self):
        caps = []
        # The foot seen from above: a rounded outline from the heel to the ball.
        sole = [(-0.10, -0.12), (-0.17, 0.05), (-0.17, 0.35), (-0.24, 0.70), (-0.26, 0.90), (-0.10, 0.98),
                (0.10, 0.97), (0.28, 0.86), (0.25, 0.62), (0.16, 0.35), (0.15, 0.05), (0.08, -0.12)]
        slabs = [([np.array([x, y, 0.0]) for x, y in sole], 0.12, "sole")]
        joints = []
        for k, ((x, y), lengths, r, fan) in enumerate(_TOES):
            c = self.curl[k]
            angle = -np.radians(fan * self.spread)
            p = np.array([x, y, 0.0])
            bend = 0.0
            for i, (length, flex) in enumerate(zip(lengths, (60.0, 70.0))):
                bend += np.radians(flex * c)
                direction = _rot_z(angle).dot(np.array([0.0, np.cos(bend), -np.sin(bend)]))
                q = p + direction * length
                caps.append((p, q, r, r * 0.92, "toe%d" % k))
                p = q
            joints.append(p.copy())
        return caps, joints, slabs

    # ------------------------------------------------------------ into the picture

    def frame(self):
        """(origin, along, across, scale): where model space lands in the picture."""
        start, end = self.line
        along = (end - start) / np.linalg.norm(end - start)
        left = np.array([along[1], -along[0]])  # left of the line as seen in the picture (y down)
        # The thumb lies on the model's -x side.
        across = -left if self.thumb == "left" else left
        length = _HAND_LENGTH if self.kind == "hand" else _FOOT_LENGTH
        scale = float(np.linalg.norm(end - start)) / length
        return start, along, across, scale

    def _place(self, p):
        """Model space to (x, y, z) in the picture, z towards the viewer, in pixels."""
        r = _rot_y(np.radians(self.yaw)).dot(_rot_x(np.radians(-self.pitch)))
        q = r.dot(p)
        origin, along, across, scale = self.frame()
        xy = origin + (across * q[0] + along * q[1]) * scale
        return np.array([xy[0], xy[1], q[2] * scale])

    def _built(self):
        return self._hand() if self.kind == "hand" else self._foot()

    def parts(self):
        """The capsules in the picture: (a, b, ra, rb, part), a and b as (x, y, z)."""
        caps, _, _ = self._built()
        _, _, _, scale = self.frame()
        return [(self._place(a), self._place(b), ra * scale, rb * scale, part) for a, b, ra, rb, part in caps]

    def slabs(self):
        """The slabs in the picture: (outline as n x 3 points, half thickness, part)."""
        _, _, slabs = self._built()
        _, _, _, scale = self.frame()
        return [(np.array([self._place(p) for p in outline]), half * scale, part) for outline, half, part in slabs]

    def joints(self):
        # type: () -> Optional[List[np.ndarray]]
        """The 21 OpenPose hand points in the picture (x, y); None for a foot."""
        if self.kind != "hand":
            return None
        _, joints, _ = self._built()
        return [self._place(j)[:2] for j in joints]

    def width(self):
        """The width of a finger (a toe) at its base, in pixels."""
        _, _, _, scale = self.frame()
        return 2.0 * (0.085 if self.kind == "hand" else 0.05) * scale


def render(shape, models, light=(-0.45, -0.55, 0.7)):
    # type: (Tuple[int, ...], Sequence[Model], Sequence[float]) -> Dict[str, np.ndarray]
    """The models in the picture's frame:

    z           float32, the height of the nearest surface towards the viewer (-inf where
                nothing is), in pixels
    silhouette  bool
    shade       float32 0..1: how much the surface faces `light` (x right, y down, z out)
    part        int32: which capsule is nearest, -1 where nothing is
    """
    h, w = shape[:2]
    zbuf = np.full((h, w), -np.inf, np.float32)
    shade = np.zeros((h, w), np.float32)
    part = np.full((h, w), -1, np.int32)
    light = np.asarray(light, np.float64)
    light = light / np.linalg.norm(light)
    index = 0
    for model in models:
        for outline, half, _name in model.slabs():
            index = _slab(outline, half, light, zbuf, shade, part, index)
        for a, b, ra, rb, _name in model.parts():
            pad = max(ra, rb) + 2
            x0, y0 = int(max(0, np.floor(min(a[0], b[0]) - pad))), int(max(0, np.floor(min(a[1], b[1]) - pad)))
            x1, y1 = int(min(w, np.ceil(max(a[0], b[0]) + pad) + 1)), int(min(h, np.ceil(max(a[1], b[1]) + pad) + 1))
            if x1 <= x0 or y1 <= y0:
                index += 1
                continue
            ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float64) + 0.5
            seg = b[:2] - a[:2]
            length2 = float(seg.dot(seg))
            if length2 < 1e-9:
                t = np.zeros_like(xs)
            else:
                t = np.clip(((xs - a[0]) * seg[0] + (ys - a[1]) * seg[1]) / length2, 0.0, 1.0)
            cx, cy = a[0] + seg[0] * t, a[1] + seg[1] * t
            radius = ra + (rb - ra) * t
            dx, dy = xs - cx, ys - cy
            d2 = dx * dx + dy * dy
            inside = d2 < radius * radius
            if not inside.any():
                index += 1
                continue
            up = np.sqrt(np.clip(radius * radius - d2, 0.0, None))
            z = a[2] + (b[2] - a[2]) * t + up
            window = zbuf[y0:y1, x0:x1]
            nearer = inside & (z > window)
            nx, ny, nz = dx / radius, dy / radius, up / radius
            facing = np.clip(nx * light[0] + ny * light[1] + nz * light[2], 0.0, 1.0)
            window[nearer] = z[nearer]
            shade[y0:y1, x0:x1][nearer] = facing[nearer]
            part[y0:y1, x0:x1][nearer] = index
            index += 1
    return {"z": zbuf, "silhouette": np.isfinite(zbuf), "shade": shade, "part": part}


def _slab(outline, half, light, zbuf, shade, part, index):
    """Rasterize a slab: inside its outline the plane through its corners, raised towards
    the viewer by `half`, the raise falling off over the last `half` pixels to its edge."""
    import cv2

    h, w = zbuf.shape
    pts = outline[:, :2]
    x0, y0 = np.floor(pts.min(axis=0) - 2).astype(int)
    x1, y1 = np.ceil(pts.max(axis=0) + 2).astype(int) + 1
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
    if x1 <= x0 or y1 <= y0:
        return index + 1
    mask = np.zeros((y1 - y0, x1 - x0), np.uint8)
    cv2.fillPoly(mask, [np.round((pts - (x0, y0)) * 4).astype(np.int32)], 1, cv2.LINE_8, shift=2)
    if not mask.any():
        return index + 1
    # The plane z = a x + b y + c through the corners (a least-squares fit: after the turn
    # they lie on one plane anyway).
    design = np.c_[outline[:, 0], outline[:, 1], np.ones(len(outline))]
    coef = np.linalg.lstsq(design, outline[:, 2], rcond=None)[0]
    ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float64) + 0.5
    plane = coef[0] * xs + coef[1] * ys + coef[2]
    inner = cv2.distanceTransform(mask, cv2.DIST_L2, 5).astype(np.float64)
    edge = np.clip(inner / max(half, 1.0), 0.0, 1.0)
    raise_ = half * np.sqrt(1.0 - (1.0 - edge) ** 2)
    # The distance transform is stepped along the outline's corners: a light blur keeps the
    # shading from breaking into streaks there.
    raise_ = cv2.GaussianBlur(raise_.astype(np.float32), (0, 0), max(1.0, 0.15 * half)).astype(np.float64)
    z = plane + raise_
    gy, gx = np.gradient(z)
    norm = np.sqrt(gx * gx + gy * gy + 1.0)
    facing = np.clip((-gx * light[0] - gy * light[1] + light[2]) / norm, 0.0, 1.0)
    window = zbuf[y0:y1, x0:x1]
    nearer = (mask > 0) & (z > window)
    window[nearer] = z[nearer]
    shade[y0:y1, x0:x1][nearer] = facing[nearer]
    part[y0:y1, x0:x1][nearer] = index
    return index + 1


def depth_image(rendered):
    # type: (Dict[str, np.ndarray]) -> np.ndarray
    """A depth guide, RGB uint8: the nearest part white, the farthest a mid gray, nothing black."""
    z, inside = rendered["z"], rendered["silhouette"]
    out = np.zeros(z.shape, np.float32)
    if inside.any():
        lo, hi = float(z[inside].min()), float(z[inside].max())
        out[inside] = 0.35 + 0.65 * (z[inside] - lo) / max(hi - lo, 1e-6)
    gray = (out * 255).astype(np.uint8)
    return np.dstack([gray] * 3)


def edges(rendered, width):
    # type: (Dict[str, np.ndarray], float) -> np.ndarray
    """Bool mask of the model's lines: its silhouette, and where one part lies over another
    (the depth jumps by more than a third of a finger)."""
    import cv2

    inside = rendered["silhouette"]
    line = np.zeros(inside.shape, bool)
    outer = cv2.morphologyEx(inside.astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
    line |= outer
    z = np.where(inside, rendered["z"], np.nan).astype(np.float32)
    zf = np.nan_to_num(z, nan=-1e6)
    part = rendered["part"]
    jump = np.zeros(inside.shape, bool)
    for dy, dx in ((0, 1), (1, 0)):
        shifted = np.roll(np.roll(zf, -dy, axis=0), -dx, axis=1)
        other = np.roll(np.roll(part, -dy, axis=0), -dx, axis=1)
        # A line where one part lies over another, not between two parts that join.
        jump |= (np.abs(zf - shifted) > max(1.0, width / 3.0)) & (part != other)
    line |= jump & inside
    return line


def like_skin(pixels):
    """Whether a sample has a tone of skin, light or dark, photographed or drawn: reddish, neither grey
    nor as strong as leaves or cloth."""
    from .common import middle_color

    return bool(len(pixels)) and bool(skin_toned(np.asarray(middle_color(pixels), np.float32)))


def skin_toned(colors):
    """Which of the colors (..., 3) have a tone of skin."""
    r, g, b = (colors[..., n].astype(np.float32) for n in range(3))
    light = 0.299 * r + 0.587 * g + 0.114 * b
    red, blue = 128 + 0.713 * (r - light), 128 + 0.564 * (b - light)
    return (135 <= red) & (red <= 175) & (85 <= blue) & (blue <= 126)


def skin_for(rgb, models, mask=None):
    """The skin's color for the models, from the picture."""
    from .common import disk_pixels, middle_color

    # The skin where the model joins the arm: the wrist (the heel for a foot). When that is painted
    # over too, it is taken from under the paint: around it are only the sleeve and the background.
    def beside(m):
        x, y = (int(round(v)) for v in m.line[0])
        under = mask is not None and 0 <= y < mask.shape[0] and 0 <= x < mask.shape[1] and mask[y, x]
        return None if under else mask

    def sample(m):
        """At a long sleeve the wrist is the cuff, and the hand came out grey as the sweater: then the
        palm of the hand that is there tells, when it looks like skin and the wrist does not."""
        reach, start, tip = max(3.0, 1.2 * m.width()), np.asarray(m.line[0], float), np.asarray(m.line[1], float)
        wrist = disk_pixels(rgb, m.line[0], reach, beside(m))
        palm = disk_pixels(rgb, start + (tip - start) * 0.3, reach)
        return palm if like_skin(palm) and not like_skin(wrist) else wrist

    samples = [sample(m) for m in models]
    samples = [s for s in samples if len(s)]
    return middle_color(np.concatenate(samples)) if samples else (220, 180, 160)


def skin_of_hand(rgb, models, found, mask, bones=()):
    """The skin of the hand found under the models or the bones: the old hand is asked itself, in the middle of its place, as
    the wrist of a model laid over it met the cuff or the leaves. As without it where it has no tone of skin (a glove)."""
    from .bones import hand_color
    from .common import middle_color

    if found.any():
        ys, xs = np.nonzero(found)
        (top, low), (left, right) = np.percentile(ys, (20, 80)).astype(int), np.percentile(xs, (20, 80)).astype(int)
        pixels = rgb[top:low + 1, left:right + 1].reshape(-1, 3)
        toned = pixels[skin_toned(pixels)]
        if len(toned) > 0.1 * len(pixels):
            return middle_color(toned)
    return hand_color(rgb, bones, mask) if bones else skin_for(rgb, models, mask)


def old_hand(rgb, found, skin):
    # type: (np.ndarray, np.ndarray, Any) -> np.ndarray
    """The hand alone in the place where one was found: its skin with the outline. The place is a box, and with
    the whole of it painted over the sleeve and the leaves beside the hand went too: the fill made a blot of
    them, and the model a second hand or a bag of that blot. No hand to be told by its color: the whole place."""
    import cv2
    from .variants import background_colors, skin_mask

    if not found.any():
        return found
    ys, xs = np.nonzero(found)
    side = max(int(xs.max() - xs.min()), int(ys.max() - ys.min())) + 1
    # Told apart from what is around the place, and from grey: a cuff is as light as the skin and lies inside it.
    others = np.vstack([background_colors(rgb, found, skin, 0.1 * side).reshape(-1, 3), np.full((1, 3), float(np.mean(skin)), np.float32)])
    near = (skin_mask(rgb, skin, 30.0, others) & found).astype(np.uint8)
    near = cv2.morphologyEx(near, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))

    def round_of(r):
        return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1,) * 2)

    reach = int(max(3, round(0.03 * side)))
    # A finger parted from the palm by its outline is of the hand too; skin-colored things further off are not.
    _, labels, stats, _ = cv2.connectedComponentsWithStats(cv2.dilate(near, round_of(reach)), connectivity=8)
    if len(stats) < 2:
        return found
    hand = (labels == 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))) & (near > 0)
    if not 0.05 <= hand.sum() / float(found.sum()) <= 0.85:
        return found
    whole = cv2.morphologyEx(hand.astype(np.uint8), cv2.MORPH_CLOSE, round_of(reach))
    return (cv2.dilate(whole, round_of(reach)) > 0) & found


def draft(rgb, models, mask=None, color=None, outline=0.0, lines=None):
    """Draw the models into the picture in the skin's color, lit as their surface faces the
    light. Returns (image, rendered). With a `mask`, what lies under it is painted over first,
    the skin's color left out of the fill (the bad hand goes, the background shows)."""
    from .common import line_color
    from .erase import erase

    rendered = render(rgb.shape, models)
    inside = rendered["silhouette"]
    if color is None:
        color = skin_for(rgb, models, mask)
    skin = np.asarray(color, np.float32)
    base = rgb
    if mask is not None and mask.any():
        base = erase(rgb, mask, float(np.median([m.width() for m in models])) * 2.0, skin)
    out = base.astype(np.float32)
    paint = skin[None, None, :] * (0.6 + 0.55 * rendered["shade"])[..., None]
    out[inside] = paint[inside]
    if outline > 0:
        ink = np.asarray(lines if lines is not None else line_color(rgb, mask if mask is not None else inside,
                                                                    int(max(4, models[0].width())), skin),
                         np.float32)
        line = edges(rendered, float(np.median([m.width() for m in models])))
        if outline > 1.5:
            import cv2
            r = int(round(outline / 2.0))
            line = cv2.dilate(line.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1,) * 2)) > 0
        out[line] = ink
    return np.clip(out, 0, 255).astype(np.uint8), rendered


def hand_from_dict(item):
    # type: (Dict) -> Model
    kind = item.get("kind", "hand")
    pose = item.get("pose")
    curl = item.get("curl")
    spread = item.get("spread")
    if pose in POSES.get(kind, {}):
        preset_curl, preset_spread = POSES[kind][pose]
        curl = curl if curl is not None else preset_curl
        spread = spread if spread is not None else preset_spread
    return Model(kind, item["line"], item.get("thumb", "left"), curl, 1.0 if spread is None else spread,
                 item.get("yaw", 0.0), item.get("pitch", 0.0))
