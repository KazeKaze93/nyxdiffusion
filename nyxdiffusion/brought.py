"""Pictures from outside as other programs show them, and the colours under what is clear: the
engine's side of app/server/src/pictures.rs `brought`, profiles.rs and clear.rs."""
import io

from PIL import Image, ImageCms, ImageOps

SAME = 2  # a profile that moves no colour by more levels than this says sRGB in its own words


def _in_srgb(image):
    """The picture's colours by its profile in sRGB. A profile that is broken, or is of other
    colours than the picture has, leaves them as they are."""
    profile = image.info.pop("icc_profile", None)
    if not profile or image.mode not in ("RGB", "RGBA", "L", "LA"):
        return image
    try:
        source, target = ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB")
        space = source.profile.xcolor_space.strip()
        if space != ("RGB" if image.mode.startswith("RGB") else "GRAY"):
            return image
        alpha = image.getchannel("A") if image.mode.endswith("A") else None
        mode = "RGB" if space == "RGB" else "L"
        change = ImageCms.buildTransform(source, target, mode, "RGB")
        if mode == "L":
            probe = Image.frombytes("L", (256, 1), bytes(range(256)))
        else:
            steps = [step * 255 // 8 for step in range(9)]
            probe = Image.frombytes("RGB", (729, 1), bytes(v for r in steps for g in steps for b in steps for v in (r, g, b)))
        moved = ImageCms.applyTransform(probe, change)
        if all(abs(a - b) <= SAME for a, b in zip(probe.convert("RGB").tobytes(), moved.tobytes())):
            return image
        made = ImageCms.applyTransform(image.convert(mode), change)
        if alpha is not None:
            made.putalpha(alpha)
        made.info.update(image.info)
        return made
    except Exception as error:  # the picture is not refused for its profile
        print("NyxDiffusion: the colour profile of a picture was not used: %s" % error)
        return image


def put_right(image):
    # type: (Image.Image) -> Image.Image
    """A loaded picture from outside, upright, in sRGB, clear where its palette or one colour of it
    is clear, and a grey of 16 bits as its high byte."""
    image = ImageOps.exif_transpose(image)
    if image.mode.startswith("I"):
        import numpy as np
        info, levels = image.info, np.asarray(image).astype("int64")
        clear = info.pop("transparency", None)
        made = Image.fromarray((levels.clip(0, 65535) >> 8).astype("uint8"))
        if isinstance(clear, int) and (levels == clear).any():
            made.putalpha(Image.fromarray(((levels != clear) * 255).astype("uint8")))
        made.info.update(info)
        image = made
    elif "transparency" in image.info:
        info = dict((key, value) for key, value in image.info.items() if key != "transparency")
        made = image.convert("RGBA")
        if made.getchannel("A").getextrema()[0] == 255:
            made = made.convert("RGB")
        made.info = info
        image = made
    elif image.mode == "P":
        info, image = image.info, image.convert("RGB")
        image.info.update(info)
    return _in_srgb(image)


def brought(data):
    # type: (bytes) -> Image.Image
    """The bytes of a file from outside as a picture; raises what Pillow raises."""
    image = Image.open(io.BytesIO(data))
    image.load()
    return put_right(image)


DRAWN = 24          # levels of 255: a model moves plain ground by a few, a thing drawn on it by far more
TOUCHED = 8         # what joins on to something drawn belongs to it from here on: its soft edge
LEAST_DRAWN = 0.001  # of the picture: 32 x 32 at 1024 x 1024


def drawn_outside(made, given, alpha):
    # type: (Image.Image, Image.Image, Image.Image) -> bool
    """Whether a model that was given the cut out picture `given` drew something noticeable where `alpha`
    is clear. Looked at blurred, so that noise does not count, and not in a narrow band along the
    outline, where every pass moves the edge a little."""
    import cv2
    import numpy as np
    short = min(given.size)
    band = 2 * max(2, int(round(short * 0.01))) + 1
    seen = cv2.dilate((np.asarray(alpha) >= 26).astype("uint8"), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (band, band)))
    apart = np.asarray(made.convert("RGB")).astype("float32") - np.asarray(given.convert("RGB")).astype("float32")
    apart[seen > 0] = 0  # before the blur, which would carry it over the band
    side = 2 * max(2, short // 256) + 1
    moved = np.abs(cv2.blur(apart, (side, side))).max(axis=2)
    return int((moved > DRAWN).sum()) > LEAST_DRAWN * seen.size


def with_drawn(made, given, alpha):
    # type: (Image.Image, Image.Image, Image.Image) -> Image.Image
    """`alpha` and what a tool drew on `given` beside it. Text fix and Anatomy change the spot they work
    on alone, every other pixel stays as it was: what differs is their edit."""
    import cv2
    import numpy as np
    apart = np.abs(np.asarray(made.convert("RGB")).astype("int16") - np.asarray(given.convert("RGB")).astype("int16")).max(axis=2)
    _, parts = cv2.connectedComponents((apart > TOUCHED).astype("uint8"), connectivity=8)
    drawn = np.bincount(parts[apart > DRAWN], minlength=int(parts.max()) + 1) >= 16  # fewer are specks
    drawn[0] = False
    return Image.fromarray(np.where(drawn[parts], 255, np.asarray(alpha)).astype("uint8"))


def filled(image, alpha):
    # type: (Image.Image, Image.Image) -> Image.Image
    """An RGB picture with the colours of what is seen carried on under its clear parts, for work
    that mixes neighbours and knows no alpha: else what lies there comes over the edge as a fringe."""
    import numpy as np
    seen = np.asarray(alpha) > 0
    if seen.all() or not seen.any():
        return image
    own = np.asarray(image.convert("RGB"))
    levels = [(own * seen[..., None].astype("float32"), seen.astype("float32"))]
    while max(levels[-1][1].shape) > 1:
        sums, known = levels[-1]
        h, w = known.shape
        edge = ((0, h % 2), (0, w % 2))
        sums, known = np.pad(sums, edge + ((0, 0),)), np.pad(known, edge)
        sums = sums[::2, ::2] + sums[1::2, ::2] + sums[::2, 1::2] + sums[1::2, 1::2]
        known = known[::2, ::2] + known[1::2, ::2] + known[::2, 1::2] + known[1::2, 1::2]
        count = np.maximum(known, 1.0)
        levels.append((sums / count[..., None], np.minimum(known, 1.0)))
    under = levels[-1][0]
    for sums, known in reversed(levels[:-1]):
        h, w = known.shape
        larger = np.stack([np.asarray(Image.fromarray(under[..., k]).resize((w, h), Image.BILINEAR)) for k in range(3)], axis=-1)
        under = np.where(known[..., None] > 0, sums, larger)
    return Image.fromarray(np.where(seen[..., None], own, under.round().clip(0, 255).astype("uint8")))
