"""The model pass, planned without the host.

What the tools hand over is a draft and a strength map: how strongly the model may repaint
each pixel. That map is turned into passes here. The host runs each one as an ordinary
masked inpaint ("only masked": a square around the mask, worked at full size, pasted back
with a soft edge) and feeds the result of one pass into the next.

Erased areas get a pass of their own, first, with a prompt that names only the background.
A single pass over everything gives the erased place the full prompt, and with "hand" and
"fingers" in it the model draws a finger into a hole the shape of the finger just erased.

Bones or a 3D hand drawn over a painted place, and that place, are one pass with both prompts.
In two passes the background was painted around a mannequin, and the hole came out as a blot or
a thing of its own shape; painted together, the model sees one picture.

A place only painted over is not erased: it gets a pass with the user's own prompt, over what
is there. (It was taken for erased once, and a painted hand came back as a wall.)
"""
from typing import Any, List, Optional, Tuple

import cv2
import numpy as np

# Words added to the negative prompt of a background pass: no hands or people in the place
# something was erased from, and no bare skin or body shapes either: with nothing in the
# prompt to follow, a large erased place drew rounded skin-colored blobs.
NOT_HANDS = "hand, hands, fingers, arm, person, face, skin, body, nude, nsfw"
# The prompt of a background pass when the user named nothing behind the erased place.
PLAIN_BACKGROUND = "background, scenery, plain"


class Guide(object):
    """A ControlNet guide for a pass: the picture (RGB uint8, the size of the image), its
    kind (depth, skeleton, outline), how strongly it is followed, until which share of
    the steps, and the name of the ControlNet model the host should use."""

    def __init__(self, image, kind, weight=0.6, end=0.6, model=""):
        self.image = image
        self.kind = kind
        self.weight = float(weight)
        self.end = float(end)
        self.model = model or ""


class Pass(object):
    """One masked inpaint.

    area      bool mask of the pixels the model may change
    strength  denoise
    role      "background": the prompt names only what lies behind (the erased place);
              "whole": both prompts, a drawn part together with the painted place around it;
              "mend": the full prompt, over a place painted to be mended, with no draft in it;
              "subject": the full prompt (the drawn fingers, the copy, the crease)
    guide     a Guide for a subject pass, or None
    """

    def __init__(self, area, strength, role, guide=None):
        self.area = area
        self.strength = float(strength)
        self.role = role
        self.guide = guide

    def __repr__(self):
        return "Pass(%s, %.2f, %d px)" % (self.role, self.strength, int(self.area.sum()))


def plan(levels, erased=None, floor=0.02, guide=None, mended=None, back=None,
         together=None):
    # type: (np.ndarray, Optional[np.ndarray], float, Optional[Guide], Optional[np.ndarray], Optional[float], Optional[np.ndarray]) -> List[Pass]
    """Passes from a strength map (float, 0..1, as the tools' strength_map gives it).

    erased  bool mask of what a tool painted over (bones.erased_area). It gets a background
            pass first, at the level `back`: next to a drawn part the map is softened, so its top
            level there may be the part's own. None takes that top level. Which pixels were erased is the
            tool's to say: a high level alone does not mean it (a copy's edge is high too).
    mended  bool mask of what the user painted over to be mended. It gets a pass of its own
            with the user's prompt, before the drawn parts, which are kept at a lower level.
    together  bool mask of a part drawn over a painted place, with that place: one pass at the level
            `back`, with the guide, in place of the background pass and that part's own.
    Everything else that may change gets one subject pass, at the level most of it has,
    with the `guide` when there is one (a background pass has nothing to follow).
    """
    used = levels > floor
    if not used.any():
        return []
    passes = []
    whole = (together & used) if together is not None else np.zeros(levels.shape, bool)
    if whole.any():
        passes.append(Pass(whole, float(levels[whole].max() if back is None else back), "whole", guide))
    erased = (erased & used & ~whole) if erased is not None else np.zeros(levels.shape, bool)
    if erased.any():
        passes.append(Pass(erased, float(levels[erased].max() if back is None else back), "background"))
    mended = (mended & used & ~erased & ~whole) if mended is not None else np.zeros(levels.shape, bool)
    if mended.any():
        passes.append(Pass(mended, float(levels[mended].max()), "mend"))
    rest = used & ~erased & ~mended & ~whole
    if rest.any():
        # Most of the area sits at the tool's level; its soft edges pull the median down.
        passes.append(Pass(rest, float(np.percentile(levels[rest], 75)), "subject", guide))
    return passes


def combine(*maps):
    # type: (np.ndarray) -> np.ndarray
    """Strength maps of several tools on one picture: each pixel takes the strongest."""
    out = None
    for m in maps:
        if m is None:
            continue
        out = m.copy() if out is None else np.maximum(out, m)
    return out


CONTEXT = 320  # the smallest square the model is shown, in picture pixels


def context_padding(area, pad, minimum=CONTEXT):
    # type: (np.ndarray, int, int) -> int
    """The padding that shows the model at least a `minimum` square around a small area.

    "Only masked" crops a square around the mask and works on it at full size. Around a
    button or an earring that square is a patch of cloth or hair blown up many times, with
    nothing in it the prompt speaks of, and the model paints what the prompt says (a face,
    skin) into it. A larger square keeps enough of the picture around for it to know where
    it is."""
    ys, xs = np.nonzero(area)
    if not len(ys):
        return int(pad)
    extent = max(int(xs.max() - xs.min()), int(ys.max() - ys.min())) + 1
    return int(max(pad, (minimum - extent + 1) // 2))


HAND_ROOM = 0.19  # of the picture's side: 192 pixels on a picture of 1024 x 1024


def hand_room(shape, pad=0):
    # type: (Any, int) -> int
    """How much of the picture around a hand the model is shown: its arm and a part of the figure. With the
    hand alone in the square it drew a small person there, and a hand of another colour."""
    return max(int(pad), int(round(HAND_ROOM * (int(shape[0]) * int(shape[1])) ** 0.5)))


def crop_box(mask, pad, minimum=64):
    # type: (np.ndarray, int, int) -> Tuple[int, int, int]
    """The square around the mask with `pad` pixels to spare, inside the image, as the
    WebUI's "only masked" takes it: (x0, y0, side)."""
    ys, xs = np.nonzero(mask)
    h, w = mask.shape
    x0, x1, y0, y1 = xs.min() - pad, xs.max() + pad, ys.min() - pad, ys.max() + pad
    size = max(x1 - x0, y1 - y0, minimum)
    size = min(size, min(h, w))
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    x0 = int(round(min(max(cx - size / 2.0, 0), w - size)))
    y0 = int(round(min(max(cy - size / 2.0, 0), h - size)))
    return x0, y0, int(size)


def soft_edge(area, blur):
    # type: (np.ndarray, float) -> np.ndarray
    """The area as a float mask with a soft outer edge, whole inside."""
    soft = cv2.GaussianBlur(area.astype(np.float32), (0, 0), max(0.5, blur))
    return np.maximum(soft, area.astype(np.float32))


def soft_mask(area, levels, strength, blur=6.0):
    # type: (np.ndarray, np.ndarray, float, float) -> np.ndarray
    """A soft mask for one pass, 0..1 over the whole picture: the strength map as a share
    of the pass's strength, inside the area's soft edge. Differential Diffusion (ComfyUI) and
    soft inpainting (the A1111 family) read it per pixel: a pixel at the pass's level or above
    is repainted fully, one at half of it about half as much, so the drawn part fades into
    the picture instead of ending at a hard line."""
    share = np.clip(levels / max(float(strength), 1e-6), 0.0, 1.0)
    return np.minimum(soft_edge(area, blur), share).astype(np.float32)


def crop_rect(mask, pad, side):
    # type: (np.ndarray, int, int) -> Tuple[int, int, int, int]
    """The place the model works on: the square of crop_box, or, where the mask is longer than
    a square inside the picture can hold (a figure or a background the picture's full height),
    the rectangle around it with `pad` to spare: (x0, y0, width, height)."""
    x0, y0, size = crop_box(mask, pad)
    ys, xs = np.nonzero(mask)
    if ys.max() - ys.min() + 1 <= size and xs.max() - xs.min() + 1 <= size:
        return x0, y0, size, size
    h, w = mask.shape
    x0, y0 = max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad)
    x1, y1 = min(w, int(xs.max()) + 1 + pad), min(h, int(ys.max()) + 1 + pad)
    return x0, y0, x1 - x0, y1 - y0


def crop(image, area, side=1024, pad=48, blur=6.0, step=8):
    # type: (np.ndarray, np.ndarray, int, int, float, int) -> Tuple[np.ndarray, np.ndarray, Tuple[int, int, int, int]]
    """The place the model works on (crop_rect): (image with its longer side at `side`, in
    multiples of `step`, its mask as uint8 0..255, (x0, y0, width, height) in the full picture)."""
    x0, y0, width, height = crop_rect(area, context_padding(area, pad), side)
    scale = float(side) / max(width, height)
    size = (max(step, int(round(width * scale / step)) * step), max(step, int(round(height * scale / step)) * step))
    piece = cv2.resize(image[y0:y0 + height, x0:x0 + width], size, interpolation=cv2.INTER_LANCZOS4)
    soft = soft_edge(area, blur)[y0:y0 + height, x0:x0 + width]
    mask = cv2.resize(soft, size, interpolation=cv2.INTER_LINEAR)
    return piece, (np.clip(mask, 0, 1) * 255).astype(np.uint8), (x0, y0, width, height)


def guide_end(end, strength, percent_to_sigma=None, sigmas=None):
    # type: (float, float, Any, Any) -> float
    """Where a guide lets go, as ComfyUI counts it. `end` is the share of the steps this pass
    runs, as the A1111 family has it; ComfyUI counts from pure noise, and a pass over a picture
    starts further on: at the strength of 0.5 a guide "until 0.6" was over before the first step.
    `sigmas`: the noise of each step of this pass, `percent_to_sigma` the model's own measure of
    it. Without them the share is counted from the strength."""
    end, strength = min(1.0, max(0.0, float(end))), min(1.0, max(0.0, float(strength)))
    if end >= 1.0:
        return 1.0
    if percent_to_sigma is None or sigmas is None or len(sigmas) < 3:
        return 1.0 - strength * (1.0 - end)
    steps = len(sigmas) - 1
    last = min(steps, max(1, int(round(end * steps))))  # the first step without the guide
    wanted = (float(sigmas[last - 1]) + float(sigmas[last])) / 2.0
    low, high = 0.0, 1.0
    for _ in range(24):  # the noise only falls as the percent grows
        middle = (low + high) / 2.0
        if float(percent_to_sigma(middle)) > wanted:
            low = middle
        else:
            high = middle
    return high


def paste(image, result, area, box, blur=6.0):
    # type: (np.ndarray, np.ndarray, np.ndarray, Tuple[int, ...], float) -> np.ndarray
    """Put the model's piece back into the full picture, through the area's soft edge:
    nothing outside it changes. `box` is crop's (x0, y0, width, height), or (x0, y0, side)."""
    x0, y0, width, height = box if len(box) == 4 else (box[0], box[1], box[2], box[2])
    back = cv2.resize(result, (width, height), interpolation=cv2.INTER_AREA).astype(np.float32)
    a = soft_edge(area, blur)[y0:y0 + height, x0:x0 + width, None]
    out = image.astype(np.float32).copy()
    out[y0:y0 + height, x0:x0 + width] = out[y0:y0 + height, x0:x0 + width] * (1.0 - a) + back * a
    return np.clip(out + 0.5, 0, 255).astype(np.uint8)  # rounded: cut, the soft edge would darken with each pass


def prompt_for(one, prompt, background):
    # type: (Pass, str, str) -> str
    """The prompt of a pass: what lies behind for a background pass, the user's own for a drawn
    part, and both where they are painted together."""
    if one.role == "background":
        return background or PLAIN_BACKGROUND
    if one.role == "whole":
        return ", ".join(text for text in ((prompt or "").strip().rstrip(","), (background or "").strip()) if text)
    return prompt


def negative_for(one, negative):
    # type: (Pass, Optional[str]) -> str
    """The negative prompt of a pass: a background pass also keeps hands out."""
    negative = (negative or "").strip()
    if one.role != "background":
        return negative
    return (negative + ", " + NOT_HANDS) if negative else NOT_HANDS
