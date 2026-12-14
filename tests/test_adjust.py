"""Adjust (nyxdiffusion/adjust.py): the stack, its operations, parts and masks, on small pictures."""
import base64
import io
import os
import shutil
import sys
import tempfile
import unittest

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import adjust, luts  # noqa: E402
from nyxdiffusion.adjust import Refused  # noqa: E402

CTX = {"seed": 7, "full": (64, 48), "scale": 1.0}


def scene(width=64, height=48):
    """A picture with something of everything: a ramp of grey, saturated patches, noise."""
    rng = np.random.default_rng(3)
    plane = np.zeros((height, width, 3), np.float32)
    plane[...] = np.linspace(0.05, 0.95, width, dtype=np.float32)[None, :, None]
    plane[: height // 4, : width // 4] = (0.85, 0.25, 0.2)      # red
    plane[: height // 4, width // 4: width // 2] = (0.2, 0.35, 0.85)  # blue
    plane[: height // 4, width // 2: 3 * width // 4] = (0.9, 0.65, 0.5)  # skin
    plane += rng.normal(0.0, 0.02, plane.shape).astype(np.float32)
    return np.clip(plane, 0.0, 1.0)


def flat(colour, width=16, height=16):
    return np.tile(np.array(colour, np.float32), (height, width, 1))


def run(steps, image=None, parts=None, ctx=None):
    stack = adjust.clean_stack({"v": 1, "steps": steps, "parts": parts or []})
    return adjust.apply(scene() if image is None else image, stack, ctx or CTX)


def png(plane):
    buffer = io.BytesIO()
    Image.fromarray((plane * 255).astype(np.uint8), "L").save(buffer, "PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


NEUTRAL = [
    {"op": "denoise"},
    {"op": "jpeg"},
    {"op": "white_balance"},
    {"op": "levels", "channels": {"all": dict(adjust.LEVELS_NEUTRAL), "r": {}}},
    {"op": "haze"},
    {"op": "curve", "channels": {"all": [[0, 0], [128, 128], [255, 255]], "b": [[0, 0], [255, 255]]}},
    {"op": "hsl", "ranges": {"red": {}, "blue": {"hue": 0}}},
    {"op": "saturation"},
    {"op": "split_toning", "shadows": {"hue": 215}, "highlights": {"hue": 40}},
    {"op": "lut", "strength": 60},
    {"op": "clarity"},
    {"op": "sharpen", "radius": 2.0, "edges": 50},
    {"op": "fine_detail", "amount": 0},
    {"op": "bloom"},
    {"op": "glow", "x": 0.2, "reach": 80},
    {"op": "vignette", "midpoint": 20},
    {"op": "aberration"},
    {"op": "grain", "size": 2.0, "colour": 50},
]

EVERY = [
    {"op": "denoise", "luminance": 30, "colour": 40},
    {"op": "jpeg", "amount": 40},
    {"op": "white_balance", "temperature": 30, "tint": -10},
    {"op": "levels", "channels": {"all": {"black": 10, "gamma": 1.1, "white": 240}, "g": {"out_black": 5}}},
    {"op": "haze", "amount": -40},
    {"op": "curve", "channels": {"all": [[0, 0], [64, 52], [184, 200], [255, 255]]}},
    {"op": "hsl", "ranges": {"blue": {"hue": 40, "saturation": 20}, "orange": {"lightness": 30}}},
    {"op": "saturation", "saturation": 10, "vibrance": 30},
    {"op": "split_toning", "shadows": {"hue": 215, "amount": 40}, "highlights": {"hue": 40, "amount": 30}, "balance": 20},
    {"op": "clarity", "amount": 40},
    {"op": "sharpen", "amount": 80, "radius": 1.5, "edges": 30},
    {"op": "fine_detail", "amount": 30},
    {"op": "bloom", "amount": 50, "threshold": 70, "spread": 30},
    {"op": "glow", "strength": 40, "reach": 40, "hue": 30, "colour": 70, "x": 0.3, "y": 0.2},
    {"op": "vignette", "amount": -40, "midpoint": 40, "roundness": 20, "feather": 60},
    {"op": "aberration", "amount": 30},
    {"op": "grain", "amount": 40, "size": 1.5, "colour": 30},
]


def sky(width=96, height=256):
    """A smooth 8-bit sky, the kind of picture that bands after a strong grade."""
    t = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None, None]
    plane = (np.array([0.55, 0.70, 0.88], np.float32) * (1 - t) + np.array([0.72, 0.80, 0.90], np.float32) * t)
    return Image.fromarray(np.round(np.broadcast_to(plane, (height, width, 3)) * 255).astype(np.uint8))


STRONG = {"v": 1, "steps": [{"op": "curve", "channels": {"all": [[0, 0], [150, 70], [215, 245], [255, 255]]}},
                            {"op": "saturation", "saturation": 40}], "parts": []}


def dots(width=96, height=128):
    """Black with a white dot near the top-left corner and one at the centre."""
    plane = np.zeros((height, width, 3), np.float32)
    plane[6:10, 6:10] = 1.0
    plane[height // 2 - 2:height // 2 + 2, width // 2 - 2:width // 2 + 2] = 1.0
    return plane


def centre_of(plane, rows, columns):
    found = np.nonzero(plane[rows, columns] > 0.3)
    return np.array([found[0].mean(), found[1].mean()])


def misty(width=96, height=128, seed=5):
    """A clean scene of a sky and dark, coloured discs, with the mist it is seen through."""
    rng = np.random.default_rng(seed)
    t = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None, None]
    clean = np.broadcast_to(np.array([0.45, 0.55, 0.85], np.float32) + np.array([0.4, 0.3, 0.1], np.float32) * t,
                            (height, width, 3)).copy()
    ys, xs = np.mgrid[0:height, 0:width]
    for _ in range(12):
        cx, cy, r = rng.uniform(0, width), rng.uniform(height * 0.4, height), rng.uniform(0.05, 0.15) * width
        clean[(xs - cx) ** 2 + (ys - cy) ** 2 <= r * r] = rng.uniform(0.0, 0.6, 3)
    clean[-8:, :8] = 0.0
    mist = np.array([0.80, 0.82, 0.85], np.float32)
    return clean, clean * 0.55 + mist * 0.45


def drawn(width=192, height=256, seed=9):
    """A clean 8-bit picture: a soft gradient with dark lines 2 px wide and a few flat patches."""
    rng = np.random.default_rng(seed)
    t = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None, None]
    plane = np.broadcast_to(np.array([0.85, 0.75, 0.70], np.float32) * (1 - t) + np.array([0.45, 0.55, 0.80], np.float32) * t,
                            (height, width, 3)).copy()
    for _ in range(6):
        y0, x0 = int(rng.integers(0, height - 40)), int(rng.integers(0, width - 40))
        plane[y0:y0 + 36, x0:x0 + 36] = rng.uniform(0.2, 0.9, 3)
    for x in range(20, width, 37):
        plane[:, x:x + 2] = 0.08
    for y in range(30, height, 53):
        plane[y:y + 2, :] = 0.08
    return np.round(plane * 255).astype(np.uint8)


def field(width=256, height=256, seed=4):
    """A clean, smooth 8-bit picture with soft colour shapes and no drawn lines, as a painted
    background is: what the JPEG grid and colour noise are measured on."""
    rng = np.random.default_rng(seed)
    plane = cv2.GaussianBlur(rng.random((height, width, 3)).astype(np.float32), (0, 0), 10)
    plane = (plane - plane.min()) / (plane.max() - plane.min()) * 0.8 + 0.1
    return np.round(plane * 255).astype(np.uint8)


def psnr(a, b):
    return 10 * np.log10(255.0 ** 2 / np.mean((np.asarray(a, np.float32) - np.asarray(b, np.float32)) ** 2))


def edge_strength(u8, where):
    level = np.asarray(u8, np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    return float(np.hypot(*np.gradient(level))[where].mean())


def as_jpeg(u8, quality=40):
    buffer = io.BytesIO()
    Image.fromarray(u8).save(buffer, "JPEG", quality=quality)
    return np.asarray(Image.open(buffer).convert("RGB"))


def blockiness(u8):
    level = np.asarray(u8, np.float32).mean(axis=2)
    steps = np.abs(np.diff(level, axis=1)).mean(axis=0)
    strength = np.array([steps[phase::8].mean() for phase in range(8)])
    return float(strength.max() / np.median(strength))


def clean_with(u8, steps):
    return np.asarray(adjust.cleaned(Image.fromarray(u8), {"v": 1, "steps": steps, "parts": []}))


class DenoiseAndJpegTest(unittest.TestCase):
    def test_denoise_takes_noise_away_and_keeps_the_lines(self):
        clean = drawn()
        noisy = np.clip(clean + np.random.default_rng(1).normal(0, 6, clean.shape), 0, 255).astype(np.uint8)
        out = clean_with(noisy, [{"op": "denoise", "luminance": 50, "colour": 50}])
        self.assertGreater(psnr(out, clean), psnr(noisy, clean) + 3)
        level = clean.astype(np.float32).mean(axis=2)
        lines = np.hypot(*np.gradient(level)) > 20
        self.assertGreater(edge_strength(out, lines), 0.85 * edge_strength(clean, lines))
        np.testing.assert_array_equal(clean_with(noisy, [{"op": "denoise"}]), noisy)

    def test_denoise_colour_leaves_the_light_alone(self):
        clean = field()
        ycc = cv2.cvtColor(clean, cv2.COLOR_RGB2YCrCb).astype(np.float32)
        blot = cv2.GaussianBlur(np.random.default_rng(2).normal(0, 12, ycc.shape[:2] + (2,)).astype(np.float32), (0, 0), 1.5)
        ycc[..., 1:] += blot
        noisy = cv2.cvtColor(np.clip(ycc + 0.5, 0, 255).astype(np.uint8), cv2.COLOR_YCrCb2RGB)
        out = clean_with(noisy, [{"op": "denoise", "colour": 60}])
        before = cv2.cvtColor(noisy, cv2.COLOR_RGB2YCrCb).astype(np.float32)
        after = cv2.cvtColor(out, cv2.COLOR_RGB2YCrCb).astype(np.float32)
        truth = cv2.cvtColor(clean, cv2.COLOR_RGB2YCrCb).astype(np.float32)
        # Blotches of 1.5 px are wider than the bilateral reaches at 3 px: about a third goes.
        self.assertLess(float((after - truth)[..., 1:].std()), 0.75 * float((before - truth)[..., 1:].std()))
        self.assertLess(float(np.abs(after[..., 0] - before[..., 0]).mean()), 1.0)

    def test_the_jpeg_grid_is_found_where_there_is_one(self):
        clean = field()
        found = lambda u8: adjust.jpeg_grid(u8.astype(np.float32) / 255)
        self.assertEqual(found(as_jpeg(clean)), (7, 7))
        self.assertEqual(found(as_jpeg(clean)[5:, 3:]), (4, 2))
        enlarged = np.asarray(Image.fromarray(as_jpeg(clean)).resize((384, 384), Image.LANCZOS))
        self.assertIsNone(found(enlarged))
        self.assertIsNone(found(clean))

    def test_jpeg_clean_up_smooths_the_blocks(self):
        clean = field()
        seen = as_jpeg(clean)
        out = clean_with(seen, [{"op": "jpeg", "amount": 50}])
        self.assertGreater(blockiness(seen), 1.3)
        self.assertLess(blockiness(out), 1.2)
        self.assertGreater(psnr(out, clean), psnr(seen, clean))
        # No grid: the bilateral alone.
        plane = clean.astype(np.float32) / 255
        alone = cv2.bilateralFilter(plane, 0, 0.12 * 50 / 255.0, 3.0)
        np.testing.assert_array_equal(clean_with(clean, [{"op": "jpeg", "amount": 50}]),
                                      np.asarray(adjust.to_image(np.clip(alone, 0, 1))))

    def test_cleaning_is_done_before_render_and_only_there(self):
        clean = drawn()
        noisy = Image.fromarray(np.clip(clean + np.random.default_rng(3).normal(0, 6, clean.shape), 0, 255).astype(np.uint8))
        with_it = {"v": 1, "steps": [{"op": "denoise", "luminance": 60}, {"op": "white_balance", "temperature": 20}], "parts": []}
        without = {"v": 1, "steps": [{"op": "white_balance", "temperature": 20}], "parts": []}
        np.testing.assert_array_equal(np.asarray(adjust.render(noisy, with_it, 4)), np.asarray(adjust.render(noisy, without, 4)))
        self.assertGreater(float(np.abs(np.asarray(adjust.cleaned(noisy, with_it), np.float32) - np.asarray(noisy, np.float32)).mean()), 1.0)
        self.assertIs(adjust.cleaned(noisy, without), noisy)

    def test_denoise_and_jpeg_refuse_what_is_out_of_range(self):
        for step, sentence in (({"op": "denoise", "luminance": 101}, "Luminance noise is 0 to 100."),
                               ({"op": "denoise", "colour": -1}, "Colour noise is 0 to 100."),
                               ({"op": "jpeg", "amount": 101}, "JPEG clean-up is 0 to 100."),
                               ({"op": "jpeg", "grid": 8}, 'JPEG clean-up has no setting "grid".')):
            with self.assertRaises(Refused) as caught:
                adjust.clean_stack({"v": 1, "steps": [step], "parts": []})
            self.assertEqual(str(caught.exception), sentence)


def warm_cube():
    """The bytes of a 17-point .cube: a warm grade, written here."""
    axis = np.linspace(0.0, 1.0, 17, dtype=np.float32)
    blue, green, red = np.meshgrid(axis, axis, axis, indexing="ij")
    table = np.stack([red ** 0.8, green, blue * 0.8], axis=-1)
    rows = "\n".join("%.6f %.6f %.6f" % tuple(row) for row in table.reshape(-1, 3))
    return ('TITLE "Warm"\nLUT_3D_SIZE 17\n' + rows + "\n").encode("ascii")


class LutStepTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-lut-")
        self.store = luts.Luts(self.folder)
        self.entry = self.store.add(warm_cube(), "warm.cube")[0]
        adjust.use_luts(self.store)

    def tearDown(self):
        adjust.use_luts(None)
        shutil.rmtree(self.folder, ignore_errors=True)

    def stack(self, **settings):
        return {"v": 1, "steps": [dict({"op": "lut", "lut": self.entry["id"], "name": "Warm"}, **settings)], "parts": []}

    def test_the_lut_is_put_on_by_render_at_its_strength(self):
        image = sky()
        plane = np.asarray(image, np.float32) / 255
        made = np.asarray(adjust.render(image, self.stack(), 3), np.float32) / 255
        wanted = np.stack([plane[..., 0] ** 0.8, plane[..., 1], plane[..., 2] * 0.8], axis=-1)
        self.assertLess(float(np.abs(made - wanted).mean()), 1.0 / 255)
        half = np.asarray(adjust.render(image, self.stack(strength=50), 3), np.float32) / 255
        self.assertLess(float(np.abs(half - (plane + wanted) / 2).mean()), 1.0 / 255)
        self.assertIsNone(adjust.lut_missing(adjust.clean_stack(self.stack())))

    def test_off_or_at_strength_0_it_is_not_looked_up(self):
        adjust.use_luts(None)
        image = sky()
        for stack in (self.stack(strength=0), dict(self.stack(), steps=[dict(self.stack()["steps"][0], on=False)])):
            self.assertIsNone(adjust.lut_missing(adjust.clean_stack(stack)))
            np.testing.assert_array_equal(np.asarray(adjust.render(image, stack, 3)), np.asarray(adjust.render(image, adjust.empty(), 3)))

    def test_a_missing_lut_is_named(self):
        gone = {"v": 1, "steps": [{"op": "lut", "lut": "0123456789abcdef", "name": "Teal and orange"}], "parts": []}
        sentence = "The LUT “Teal and orange” is not here: take its .cube file in again, or turn it off."
        self.assertEqual(adjust.lut_missing(adjust.clean_stack(gone)), sentence)
        with self.assertRaises(Refused) as caught:
            adjust.render(sky(), gone, 3)
        self.assertEqual(str(caught.exception), sentence)
        gone["steps"][0]["name"] = ""
        self.assertEqual(adjust.lut_missing(adjust.clean_stack(gone)), "The LUT is not here: take its .cube file in again, or turn it off.")

    def test_lut_refusals(self):
        for step, sentence in (({"op": "lut", "strength": 101}, "LUT strength is 0 to 100."),
                               ({"op": "lut", "lut": "../x"}, "The LUT could not be read."),
                               ({"op": "lut", "name": 5}, "The LUT could not be read."),
                               ({"op": "lut", "size": 33}, 'LUT has no setting "size".')):
            with self.assertRaises(Refused) as caught:
                adjust.clean_stack({"v": 1, "steps": [step], "parts": []})
            self.assertEqual(str(caught.exception), sentence)


class HazeAndGlowTest(unittest.TestCase):
    def test_haze_added_lifts_the_blacks_and_lowers_the_contrast(self):
        image = scene()
        out = run([{"op": "haze", "amount": 100}], image)
        self.assertGreater(float(np.percentile(adjust.luma(out), 1)), float(np.percentile(adjust.luma(image), 1)) + 0.2)
        self.assertLess(float(adjust.luma(out).std()), 0.7 * float(adjust.luma(image).std()))
        np.testing.assert_array_equal(run([{"op": "haze", "amount": 0}], image), image)

    def test_haze_removed_brings_back_the_scene_behind_the_mist(self):
        clean, seen = misty()
        out = np.clip(run([{"op": "haze", "amount": -100}], seen), 0.0, 1.0)
        self.assertGreater(float(np.abs(seen - clean).mean()), 0.08)
        self.assertLess(float(np.abs(out - clean).mean()), 0.04)

    def test_haze_removed_leaves_a_picture_with_true_blacks_alone(self):
        clean, _ = misty()
        out = run([{"op": "haze", "amount": -100}], clean)
        self.assertLessEqual(float(np.abs(out - clean).max()), 1.0 / 255)

    def test_haze_reads_the_same_mist_on_the_preview_and_the_full_size(self):
        _, seen = misty(512, 640)
        full = seen
        small = np.asarray(Image.fromarray((seen * 255).astype(np.uint8)).resize((240, 300), Image.BOX), np.float32) / 255
        full = (full * 255).astype(np.uint8).astype(np.float32) / 255
        mist_full, mist_small = adjust.mist_colour(full), adjust.mist_colour(small)
        np.testing.assert_allclose(mist_full, mist_small, atol=0.01)
        self.assertAlmostEqual(adjust.veil(full, mist_full), adjust.veil(small, mist_small), delta=0.01)

    def test_glow_is_brightest_at_its_point_and_takes_its_colour(self):
        image = flat((0.2, 0.2, 0.2), 96, 128)
        ctx = {"seed": 0, "full": (96, 128), "scale": 1.0}
        out = run([{"op": "glow", "strength": 60, "x": 0.3, "y": 0.2}], image, ctx=ctx)
        y, x = np.unravel_index(int(np.argmax(adjust.luma(out))), out.shape[:2])
        self.assertLessEqual(abs(x + 0.5 - 0.3 * 96), 1.0)
        self.assertLessEqual(abs(y + 0.5 - 0.2 * 128), 1.0)
        np.testing.assert_array_equal(run([{"op": "glow", "strength": 0, "x": 0.3}], image, ctx=ctx), image)
        white = run([{"op": "glow", "strength": 60, "colour": 0}], image, ctx=ctx) - image
        np.testing.assert_allclose(white[..., 0], white[..., 2], atol=1e-6)
        red = run([{"op": "glow", "strength": 60, "colour": 100, "hue": 0}], image, ctx=ctx) - image
        self.assertGreater(float(red[..., 0].max()), 0.1)
        self.assertLessEqual(float(np.abs(red[..., 1:]).max()), 1e-6)

    def test_glow_lights_the_preview_as_the_full_size(self):
        image = flat((0.3, 0.3, 0.3), 384, 512)
        settings = {"op": "glow", "strength": 50, "reach": 30, "x": 0.7, "y": 0.4}
        big = run([settings], image, ctx={"seed": 0, "full": (384, 512), "scale": 1.0})
        copy = run([settings], flat((0.3, 0.3, 0.3), 96, 128), ctx={"seed": 0, "full": (384, 512), "scale": 0.25})
        shrunk = big.reshape(128, 4, 96, 4, 3).mean(axis=(1, 3))
        self.assertLessEqual(float(np.abs(shrunk - copy).max()), 1.0 / 255)

    def test_haze_and_glow_refuse_what_is_out_of_range(self):
        for step, sentence in (({"op": "haze", "amount": 101}, "Haze is −100 to 100."),
                               ({"op": "glow", "x": 1.2}, "The glow's point is 0 to 1 across and down."),
                               ({"op": "glow", "strength": -1}, "Glow strength is 0 to 100."),
                               ({"op": "glow", "point": [0, 0]}, 'Glow from a point has no setting "point".')):
            with self.assertRaises(Refused) as caught:
                adjust.clean_stack({"v": 1, "steps": [step], "parts": []})
            self.assertEqual(str(caught.exception), sentence)


class DitherAndAberrationTest(unittest.TestCase):
    def test_dither_breaks_the_bands_of_a_strong_grade(self):
        import cv2
        picture = sky()
        stack = adjust.clean_stack(STRONG)
        ideal = np.clip(adjust.apply(adjust.to_float(picture), stack, adjust.context(1, picture.size, picture.size)), 0, 1) * 255

        def banding(image):
            blurred = cv2.GaussianBlur(np.asarray(image, np.float32), (0, 0), 3)
            return float(np.abs(blurred - cv2.GaussianBlur(ideal.astype(np.float32), (0, 0), 3)).mean())
        rounded = banding(adjust.to_image(ideal / 255))
        dithered = banding(adjust.render(picture, STRONG, 1))
        self.assertLess(dithered, rounded / 2)

    def test_dither_keeps_exact_levels(self):
        source = np.random.default_rng(3).integers(0, 256, (40, 30, 3), dtype=np.uint8)
        picture = Image.fromarray(source)
        np.testing.assert_array_equal(np.asarray(adjust.render(picture, adjust.empty(), 5)), source)
        np.testing.assert_array_equal(np.asarray(adjust.render(picture, {"v": 1, "steps": NEUTRAL, "parts": []}, 5)), source)

    def test_dither_follows_the_seed(self):
        picture = sky()
        first = np.asarray(adjust.render(picture, STRONG, 11))
        np.testing.assert_array_equal(first, np.asarray(adjust.render(picture, STRONG, 11)))
        self.assertFalse((first == np.asarray(adjust.render(picture, STRONG, 12))).all())

    def test_dither_is_not_a_step(self):
        with self.assertRaises(Refused) as caught:
            adjust.clean_stack({"v": 1, "steps": [{"op": "dither"}], "parts": []})
        self.assertEqual(str(caught.exception), 'Adjust has no step called "dither".')

    def test_aberration_moves_red_out_and_blue_in_at_the_corners(self):
        image = dots()
        ctx = {"seed": 0, "full": (96, 128), "scale": 1.0}
        corner, middle = (slice(0, 20), slice(0, 20)), (slice(54, 74), slice(38, 58))
        out = run([{"op": "aberration", "amount": 100}], image, ctx=ctx)
        red, green, blue = (centre_of(out[..., channel], *corner) for channel in range(3))
        np.testing.assert_allclose(green, centre_of(image[..., 1], *corner), atol=1e-6)
        self.assertTrue((red < green).all() and (blue > green).all())  # red towards the corner, blue towards the middle
        for channel in range(3):
            np.testing.assert_allclose(centre_of(out[..., channel], *middle), centre_of(image[..., channel], *middle), atol=0.05)
        swapped = run([{"op": "aberration", "amount": -100}], image, ctx=ctx)
        self.assertTrue((centre_of(swapped[..., 0], *corner) > green).all())
        self.assertTrue((centre_of(swapped[..., 2], *corner) < green).all())
        np.testing.assert_array_equal(run([{"op": "aberration", "amount": 0}], image, ctx=ctx), image)

    def test_aberration_on_a_copy_moves_the_same_share_of_the_picture(self):
        import cv2
        full = np.zeros((512, 384, 3), np.float32)
        full[24:40, 24:40] = 1.0  # a dot near the corner that is still 4 px on the quarter copy
        small = cv2.resize(full, (96, 128), interpolation=cv2.INTER_AREA)
        corner_full, corner_small = (slice(0, 80), slice(0, 80)), (slice(0, 20), slice(0, 20))
        big = run([{"op": "aberration", "amount": 100}], full, ctx={"seed": 0, "full": (384, 512), "scale": 1.0})
        copy = run([{"op": "aberration", "amount": 100}], small, ctx={"seed": 0, "full": (384, 512), "scale": 0.25})
        shift_full = centre_of(big[..., 2], *corner_full) - centre_of(big[..., 0], *corner_full)
        shift_small = centre_of(copy[..., 2], *corner_small) - centre_of(copy[..., 0], *corner_small)
        np.testing.assert_allclose(shift_full / 4.0, shift_small, atol=0.5)

    def test_aberration_out_of_range_is_refused(self):
        with self.assertRaises(Refused) as caught:
            adjust.clean_stack({"v": 1, "steps": [{"op": "aberration", "amount": 101}], "parts": []})
        self.assertEqual(str(caught.exception), "Chromatic aberration is −100 to 100.")


class StackTest(unittest.TestCase):
    def test_every_op_at_its_neutral_value_changes_nothing(self):
        image = scene()
        for step in NEUTRAL:
            out = run([step], image)
            self.assertLessEqual(float(np.abs(out - image).max()), 1.0 / 255, step["op"])
        # Every one together, and the empty stack.
        self.assertLessEqual(float(np.abs(run(NEUTRAL, image) - image).max()), 1.0 / 255)
        self.assertTrue(adjust.changes_nothing(adjust.clean_stack({"v": 1, "steps": NEUTRAL, "parts": []})))
        self.assertTrue(adjust.changes_nothing(adjust.clean_stack(adjust.empty())))

    def test_the_registry_has_the_ops_of_iterations_18_to_23_in_their_slots(self):
        self.assertEqual(sorted((op.slot, name) for name, op in adjust.OPS.items()),
                         [(10, "denoise"), (11, "jpeg"), (20, "white_balance"), (30, "levels"), (31, "haze"), (32, "curve"), (40, "hsl"), (41, "saturation"),
                          (42, "split_toning"), (43, "lut"), (44, "colour_match"), (45, "gradient_map"), (50, "clarity"), (51, "sharpen"), (52, "fine_detail"), (61, "depth_of_field"), (70, "bloom"), (71, "glow"), (72, "vignette"),
                          (74, "line_art"), (75, "halftone"), (80, "aberration"), (81, "grain")])

    def test_colours_like_a_picture_take_its_mean_and_spread(self):
        import cv2

        warm = adjust.colour_stats(Image.new("RGB", (32, 32), (170, 140, 115)))   # within reach at the light of `cool`
        cool = np.zeros((8, 8, 3), np.float32)
        cool[:, :4] = (0.1, 0.2, 0.5)
        cool[:, 4:] = (0.2, 0.4, 0.8)
        made = run([dict(op="colour_match", name="warm", **warm)], cool)
        lab = cv2.cvtColor(np.clip(made, 0, 1).astype(np.float32), cv2.COLOR_RGB2Lab).reshape(-1, 3)
        self.assertAlmostEqual(float(lab[:, 1].mean()), warm["mean"][1], delta=3)     # its red-green
        self.assertAlmostEqual(float(lab[:, 2].mean()), warm["mean"][2], delta=3)     # its blue-yellow
        before = cv2.cvtColor(cool, cv2.COLOR_RGB2Lab).reshape(-1, 3)
        self.assertAlmostEqual(float(lab[:, 0].mean()), float(before[:, 0].mean()), delta=3)   # its light stays
        lit = run([dict(op="colour_match", name="warm", tone=100, **warm)], cool)
        lab = cv2.cvtColor(np.clip(lit, 0, 1).astype(np.float32), cv2.COLOR_RGB2Lab).reshape(-1, 3)
        self.assertAlmostEqual(float(lab[:, 0].mean()), warm["mean"][0], delta=3)              # with tone, its light too
        self.assertTrue(np.allclose(run([dict(op="colour_match", amount=0, **warm)], cool), cool, atol=1e-4))
        self.assertTrue(adjust.step_neutral(adjust.clean_stack({"v": 1, "steps": [dict(op="colour_match", amount=0, **warm)], "parts": []})["steps"][0]))
        for wrong in ({"mean": [50, 0]}, {"mean": [150, 0, 0]}, {"spread": [0, 1, 1]}, {"amount": 101}, {"name": 4}):
            with self.assertRaises(adjust.Refused):
                adjust.clean_stack({"v": 1, "steps": [dict({"op": "colour_match"}, **wrong)], "parts": []})

    def test_white_balance_warms_and_keeps_a_grey_bright(self):
        grey = flat((0.5, 0.5, 0.5))
        warm = run([{"op": "white_balance", "temperature": 60}], grey)[0, 0]
        self.assertGreater(warm[0], warm[2])
        self.assertAlmostEqual(float(warm @ adjust.LUMA), 0.5, places=3)
        magenta = run([{"op": "white_balance", "tint": 60}], grey)[0, 0]
        self.assertLess(magenta[1], magenta[0])
        # The grey picker gives back what undoes a cast.
        cast = grey * adjust.wb_gains(-40, 20)
        temperature, tint = adjust.wb_neutral(tuple(cast[0, 0]))
        fixed = cast * adjust.wb_gains(temperature, tint)
        self.assertLess(float(np.ptp(fixed[0, 0])), 0.01)

    def test_levels_spread_and_each_channel_on_its_own(self):
        ramp = np.tile(np.linspace(0.2, 0.8, 32, dtype=np.float32)[None, :, None], (4, 1, 3))
        spread = run([{"op": "levels", "channels": {"all": {"black": 51, "white": 204}}}], ramp)
        self.assertLess(float(spread.min()), 0.01)
        self.assertGreater(float(spread.max()), 0.99)
        red = run([{"op": "levels", "channels": {"r": {"gamma": 2.0}}}], ramp)
        self.assertTrue((red[..., 0] >= ramp[..., 0] - 1e-6).all())
        np.testing.assert_allclose(red[..., 1:], ramp[..., 1:])
        auto = adjust.auto_levels(Image.fromarray((ramp * 255).astype(np.uint8)))
        self.assertEqual((auto["r"]["black"], auto["r"]["white"]), (51, 204))
        # One flat colour has nothing to spread: Auto leaves it as it is, not black.
        flat = adjust.auto_levels(Image.new("RGB", (16, 16), (120, 120, 120)))
        self.assertEqual((flat["g"]["black"], flat["g"]["white"]), (0, 255))

    def test_a_red_curve_changes_red_only(self):
        image = scene()
        out = run([{"op": "curve", "channels": {"r": [[0, 0], [128, 180], [255, 255]]}}], image)
        self.assertGreater(float((out[..., 0] - image[..., 0]).mean()), 0.05)
        np.testing.assert_allclose(out[..., 1:], image[..., 1:])
        # A monotone curve stays monotone and flat beyond its end points.
        table = adjust.curve_table([[30, 20], [128, 200], [200, 210]])
        self.assertTrue((np.diff(table) >= -1e-6).all())
        self.assertAlmostEqual(float(table[0]), 20 / 255.0, places=4)
        self.assertAlmostEqual(float(table[-1]), 210 / 255.0, places=4)

    def test_hsl_moves_its_range_and_leaves_the_others(self):
        image = scene()
        blue_patch, red_patch, skin = (slice(0, 12), slice(16, 32)), (slice(0, 12), slice(0, 16)), (slice(0, 12), slice(32, 48))
        teal = run([{"op": "hsl", "ranges": {"blue": {"hue": -100}}}], image)
        hue_before = adjust._rgb_to_hsv(image[blue_patch])[0].mean()
        hue_after = adjust._rgb_to_hsv(teal[blue_patch])[0].mean()
        self.assertLess(hue_after, hue_before - 15)
        self.assertLess(float(np.abs(teal[red_patch] - image[red_patch]).max()), 1.0 / 255)
        grey_skin = run([{"op": "hsl", "ranges": {"orange": {"saturation": -100}}}], image)
        self.assertLess(adjust._rgb_to_hsv(grey_skin[skin])[1].mean(), adjust._rgb_to_hsv(image[skin])[1].mean() * 0.5)
        self.assertLess(float(np.abs(grey_skin[blue_patch] - image[blue_patch]).max()), 1.0 / 255)
        # Greys never change with lightness; neighbouring weights sum to 1.
        grey = flat((0.4, 0.4, 0.4))
        np.testing.assert_allclose(run([{"op": "hsl", "ranges": {"red": {"lightness": 100}}}], grey), grey, atol=1e-6)
        weights = adjust.hsl_weights(np.linspace(0, 359, 360, dtype=np.float32))
        np.testing.assert_allclose(weights.sum(axis=-1), 1.0, atol=1e-5)

    def test_saturation_vibrance_and_split_toning(self):
        image = scene()
        grey = run([{"op": "saturation", "saturation": -100}], image)
        self.assertLess(float(np.ptp(grey, axis=-1).max()), 1e-5)
        dull, vivid = flat((0.5, 0.45, 0.42)), flat((0.9, 0.1, 0.1))
        lift = lambda plane: float(np.ptp(run([{"op": "saturation", "vibrance": 100}], plane)[0, 0]) / np.ptp(plane[0, 0]))  # noqa: E731
        self.assertGreater(lift(dull), lift(vivid))
        toned = run([{"op": "split_toning", "shadows": {"hue": 220, "amount": 100}, "highlights": {"hue": 40, "amount": 100}}],
                    np.tile(np.array([[0.1], [0.9]], np.float32)[:, :, None], (1, 4, 3)))
        self.assertGreater(toned[0, 0, 2], toned[0, 0, 0])   # dark: blue
        self.assertGreater(toned[1, 0, 0], toned[1, 0, 2])   # light: orange

    def test_clarity_sharpen_bloom_vignette_and_grain_do_what_they_say(self):
        image = scene()
        soft = run([{"op": "clarity", "amount": -100}], image)
        self.assertLess(float(np.abs(np.diff(soft, axis=1)).mean()), float(np.abs(np.diff(image, axis=1)).mean()))
        sharp = run([{"op": "sharpen", "amount": 150}], image)
        self.assertGreater(float(np.abs(np.diff(sharp, axis=1)).mean()), float(np.abs(np.diff(image, axis=1)).mean()))
        # Edges only at 100 leaves a flat noisy patch nearly as it was, and sharpens an edge.
        rng = np.random.default_rng(1)
        noisy = np.clip(flat((0.5, 0.5, 0.5), 32, 32) + rng.normal(0, 0.01, (32, 32, 3)).astype(np.float32), 0, 1)
        noisy[:, 16:] += 0.3
        edged = run([{"op": "sharpen", "amount": 150, "edges": 100}], noisy)
        plain = run([{"op": "sharpen", "amount": 150}], noisy)
        flat_area = (slice(2, 30), slice(2, 10))
        self.assertLess(float(np.abs(edged[flat_area] - noisy[flat_area]).mean()), float(np.abs(plain[flat_area] - noisy[flat_area]).mean()) * 0.5)
        glow = flat((0.1, 0.1, 0.1), 64, 64)
        glow[28:36, 28:36] = 1.0
        bloomed = run([{"op": "bloom", "amount": 100, "threshold": 80, "spread": 100}], glow)
        self.assertGreater(float(bloomed[25, 32, 0]), 0.15)
        self.assertAlmostEqual(float(bloomed[2, 2, 0]), 0.1, places=3)
        dark = run([{"op": "vignette", "amount": -100}], flat((0.5, 0.5, 0.5), 64, 48))
        self.assertLess(float(dark[0, 0, 0]), 0.3)
        self.assertAlmostEqual(float(dark[24, 32, 0]), 0.5, places=4)
        first = run([{"op": "grain", "amount": 60}], image)
        self.assertGreater(float(np.abs(first - image).mean()), 0.005)
        np.testing.assert_array_equal(first, run([{"op": "grain", "amount": 60}], image))
        other = run([{"op": "grain", "amount": 60}], image, ctx=dict(CTX, seed=8))
        self.assertGreater(float(np.abs(other - first).mean()), 0.001)

    def test_the_order_is_kept_as_written(self):
        image = scene()
        warm_then_grey = run([{"op": "white_balance", "temperature": 80}, {"op": "saturation", "saturation": -100}], image)
        grey_then_warm = run([{"op": "saturation", "saturation": -100}, {"op": "white_balance", "temperature": 80}], image)
        self.assertLess(float(np.ptp(warm_then_grey, axis=-1).max()), 1e-5)
        self.assertGreater(float(np.ptp(grey_then_warm, axis=-1).max()), 0.05)
        # A step that is off is kept and skipped.
        stack = adjust.clean_stack({"v": 1, "steps": [{"op": "clarity", "amount": 50, "on": False}]})
        self.assertEqual(stack["steps"][0]["on"], False)
        self.assertTrue(adjust.changes_nothing(stack))

    def test_refusals_name_the_slider(self):
        cases = [
            ({"steps": [{"op": "saturation", "saturation": -101}]}, "Saturation is −100 to 100."),
            ({"steps": [{"op": "saturation", "saturation": "a lot"}]}, "Saturation is −100 to 100."),
            ({"steps": [{"op": "curve", "channels": {"all": [[0, 0]]}}]}, "A curve has 2 to 16 points."),
            ({"steps": [{"op": "curve", "channels": {"all": [[0, 0]] * 17}}]}, "A curve has 2 to 16 points."),
            ({"steps": [{"op": "curve", "channels": {"all": [[10, 0], [10, 50]]}}]}, "A curve's points go from left to right."),
            ({"steps": [{"op": "hald"}]}, 'Adjust has no step called "hald".'),
            ({"steps": [{"op": "clarity"}, {"op": "clarity"}]}, "Clarity is there twice."),
            ({"steps": [{"op": "clarity", "radius": 2}]}, 'Clarity has no setting "radius".'),
            ({"steps": [{"op": "levels", "channels": {"all": {"black": 100, "white": 101}}}]}, "Black must be at least 2 below white."),
            ({"steps": [{"op": "levels", "channels": {"all": {"gamma": 12}}}]}, "Gamma is 0.10 to 9.99."),
            ({"steps": [{"op": "levels", "channels": {"alpha": {}}}]}, 'Levels has no channel "alpha".'),
            ({"steps": [{"op": "sharpen", "radius": 0.1}]}, "Radius is 0.5 to 3.0."),
            ({"steps": [{"op": "bloom", "threshold": 20}]}, "From is 50 to 100."),
            ({"steps": [{"op": "hsl", "ranges": {"teal": {}}}]}, 'Colour ranges has no range "teal".'),
            ({"steps": [{"op": "hsl", "ranges": {"blue": {"hue": 300}}}]}, "Hue of Blue is −100 to 100."),
            ({"v": 2}, "This look was made by a newer NyxDiffusion."),
            ({"steps": [{"op": "clarity"}] * 33}, "There are at most 32 steps."),
            ({"parts": [{"name": "P", "mask": {"kind": "brush"}}] * 9}, "Up to 8 parts."),
            ({"parts": [{"name": "", "mask": {"kind": "brush"}}]}, "A part's name is 1 to 40 characters."),
            ({"parts": [{"name": "x" * 41, "mask": {"kind": "brush"}}]}, "A part's name is 1 to 40 characters."),
            ({"parts": [{"name": "P", "mask": {"kind": "lasso"}}]}, 'A part has no mask called "lasso".'),
            ({"parts": [{"name": "P", "mask": {"kind": "brush", "map": "not a picture"}}]},
             "The painted mask could not be read: paint it again."),
            ({"parts": [{"name": "P", "mask": {"kind": "gradient", "from": [0.5, 0.5], "to": [0.5, 0.5]}}]}, "Drag the gradient longer."),
            ({"parts": [{"name": "P", "mask": {"kind": "luminance", "from": 50, "to": 40}}]}, "From must be below To."),
            ({"parts": [{"name": "P", "mask": {"kind": "brush"}, "adjust": {"brightness": 200}}]}, "Brightness is −100 to 100."),
        ]
        for given, sentence in cases:
            with self.assertRaises(Refused, msg=sentence) as caught:
                adjust.clean_stack(dict({"v": 1}, **given))
            self.assertEqual(str(caught.exception), sentence)
        big = Image.new("L", (1100, 10))
        buffer = io.BytesIO()
        big.save(buffer, "PNG")
        with self.assertRaises(Refused):
            adjust.read_map(base64.b64encode(buffer.getvalue()).decode("ascii"))

    def test_render_on_a_quarter_copy_looks_as_the_full_size_does(self):
        rng = np.random.default_rng(5)
        base = np.clip(np.kron(rng.random((12, 16, 3)), np.ones((32, 32, 1))) + rng.normal(0, 0.01, (384, 512, 3)), 0, 1)
        full_image = Image.fromarray((base * 255).astype(np.uint8))
        steps = [step for step in EVERY if step["op"] not in ("sharpen", "grain")]
        stack = {"v": 1, "steps": steps, "parts": [
            {"name": "Sky", "mask": {"kind": "gradient", "from": [0.5, 0.0], "to": [0.5, 0.5]}, "adjust": {"brightness": -40}},
            {"name": "Shadows", "mask": {"kind": "luminance", "from": 0, "to": 35, "soft": 10}, "adjust": {"temperature": -40}}]}
        full = adjust.render(full_image, stack, 3).resize((128, 96), Image.LANCZOS)
        small = adjust.render(full_image.resize((128, 96), Image.LANCZOS), stack, 3, full_size=full_image.size)
        difference = np.abs(np.asarray(full, np.float32) - np.asarray(small, np.float32)).mean() / 255.0
        self.assertLess(difference, 4.0 / 255)
        # Every op, sharpen and grain too, runs on the copy and keeps the size.
        every = adjust.render(full_image.resize((128, 96)), dict(stack, steps=EVERY), 3, full_size=full_image.size)
        self.assertEqual(every.size, (128, 96))

    def test_a_picture_with_alpha_is_rendered_without_it(self):
        image = Image.new("RGBA", (8, 8), (200, 100, 50, 0))
        out = adjust.render(image, {"v": 1, "steps": [{"op": "clarity", "amount": 10}], "parts": []}, None)
        self.assertEqual((out.mode, out.size), ("RGB", (8, 8)))

    def test_the_grey_picker_reads_a_patch_and_refuses_black(self):
        picture = Image.fromarray((adjust.to_float(Image.new("RGB", (20, 20), (128, 128, 128))) * adjust.wb_gains(50, -30) * 255)
                                  .clip(0, 255).astype(np.uint8))
        temperature, tint = adjust.neutral_at(picture, adjust.empty(), 0, 0.5, 0.5)
        self.assertLess(temperature, -30)
        self.assertGreater(tint, 15)
        with self.assertRaises(Refused) as caught:
            adjust.neutral_at(Image.new("RGB", (20, 20)), adjust.empty(), 0, 0.5, 0.5)
        self.assertEqual(str(caught.exception), "Pick something grey, not black or white.")


def grating(wavelength, size=256):
    """A grey sine of amplitude 0.02 around 0.5, across the picture."""
    row = 0.5 + 0.02 * np.sin(2 * np.pi * np.arange(size, dtype=np.float32) / wavelength)
    return np.repeat(np.repeat(row[None, :, None], 32, 0), 3, 2).astype(np.float32)


def gain(out, size=256):
    row = adjust.luma(out)[16, size // 4: 3 * size // 4]
    return float((row.max() - row.min()) / 2 / 0.02)


class FineDetailTest(unittest.TestCase):
    def fine(self, image, amount, scale=1.0):
        return adjust.fine_detail(image, amount, scale)

    def test_it_works_on_the_band_between_sharpen_and_clarity(self):
        self.assertGreater(gain(self.fine(grating(12), 100)), 1.7)
        self.assertGreater(gain(self.fine(grating(16), 100)), 1.7)
        self.assertLess(gain(self.fine(grating(3), 100)), 1.0)
        self.assertLess(gain(self.fine(grating(12), -100)), 0.5)

    def test_drawn_lines_stay_while_the_texture_moves(self):
        rng = np.random.default_rng(5)
        image = np.clip(0.6 + rng.normal(0.0, 0.01, (64, 64, 1)), 0, 1).astype(np.float32).repeat(3, 2)
        image[:, 31:33] = 0.15
        depth = lambda plane: float(adjust.luma(plane)[:, 8:20].mean() - adjust.luma(plane)[:, 31:33].mean())  # noqa: E731
        # Texture is measured in the band itself: most of white noise lies finer than it.
        band = lambda plane: cv2.GaussianBlur(adjust.luma(plane), (0, 0), 1.5) - cv2.GaussianBlur(adjust.luma(plane), (0, 0), 6.0)  # noqa: E731
        spread = lambda plane: float(band(plane)[:, 4:20].std())  # noqa: E731
        for amount in (100, -100):
            out = self.fine(image, amount)
            self.assertTrue(0.9 <= depth(out) / depth(image) <= 1.1, amount)
        self.assertGreater(spread(self.fine(image, 100)) / spread(image), 1.3)
        self.assertLess(spread(self.fine(image, -100)) / spread(image), 0.8)

    def test_its_band_follows_the_copy_s_scale(self):
        # A 16 px wave of the full picture is 8 px on a half-size copy. (Waves of 6 px or less are
        # not used: their samples miss the peaks, so max - min reads them short.)
        for wavelength in (16, 32):
            full = gain(self.fine(grating(wavelength), 100))
            half = gain(self.fine(grating(wavelength // 2), 100, scale=0.5))
            self.assertAlmostEqual(half, full, delta=0.05)

    def test_refusals_and_neutral(self):
        with self.assertRaisesRegex(Refused, "Fine detail"):
            run([{"op": "fine_detail", "amount": 101}])
        with self.assertRaisesRegex(Refused, "Fine detail"):
            run([{"op": "fine_detail", "amount": "x"}])
        with self.assertRaises(Refused):
            run([{"op": "fine_detail", "amount": 10, "radius": 2}])
        self.assertTrue(adjust.changes_nothing(adjust.clean_stack({"v": 1, "steps": [{"op": "fine_detail", "amount": 0}], "parts": []})))
        image = scene()
        self.assertGreater(float(np.abs(run([{"op": "fine_detail", "amount": 60}], image) - image).max()), 0.002)


class GradientMapAndHalftoneTest(unittest.TestCase):
    """Both are drawn by the app's server (grade.rs, its own tests): here their settings checked."""

    def clean(self, step):
        return adjust.clean_stack({"v": 1, "steps": [step], "parts": []})["steps"][0]

    def refused(self, step, sentence):
        with self.assertRaises(adjust.Refused) as caught:
            self.clean(step)
        self.assertEqual(str(caught.exception), sentence)

    def test_gradient_map_settings(self):
        self.assertEqual(self.clean({"op": "gradient_map"}),
                         {"op": "gradient_map", "on": True, "amount": 0, "stops": [[0, "#000000"], [100, "#ffffff"]]})
        five = [[0, "#0A0B0C"], [20.4, "#ffffff"], [20.6, "#FF0000"], [21, "#00ff00"], [100, "#000000"]]
        self.assertEqual(self.clean({"op": "gradient_map", "amount": 60.5, "stops": five})["stops"],
                         [[0, "#0a0b0c"], [20, "#ffffff"], [21, "#ff0000"], [21, "#00ff00"], [100, "#000000"]])
        self.assertEqual(self.clean({"op": "gradient_map", "amount": 60.5})["amount"], 60)
        for stops in (None, [], [[0, "#000000"]], [[0, "#000000"]] * 6, "#000000", {}):
            self.refused({"op": "gradient_map", "stops": stops}, "A gradient map has 2 to 5 colours.")
        for stop in ([0], [0, "#000000", 1], "0 #000000", None, {"at": 0}):
            self.refused({"op": "gradient_map", "stops": [stop, [100, "#ffffff"]]}, "A gradient map's colour could not be read.")
        for at in (-1, 100.6, "5", None, True, float("nan")):
            self.refused({"op": "gradient_map", "stops": [[at, "#000000"], [100, "#ffffff"]]}, "The place of a colour is 0 to 100.")
        for colour in ("#00000", "#0000000", "000000#", "#00000g", "red", "", None, 0, u"#\u00e9\u00e9\u00e9"):
            self.refused({"op": "gradient_map", "stops": [[0, colour], [100, "#ffffff"]]}, "A gradient map's colours are written as #rrggbb.")
        self.refused({"op": "gradient_map", "stops": [[60, "#000000"], [40, "#ffffff"]]}, "A gradient map's colours go from left to right.")
        self.refused({"op": "gradient_map", "stops": [[0, "#000000"], [50.6, "#ffffff"], [50.4, "#ffffff"]]}, "A gradient map's colours go from left to right.")
        self.refused({"op": "gradient_map", "amount": 101}, "Gradient map is 0 to 100.")
        self.refused({"op": "gradient_map", "colour": "#000000"}, 'Gradient map has no setting "colour".')
        # Amount first, as the server checks it.
        self.refused({"op": "gradient_map", "amount": -1, "stops": []}, "Gradient map is 0 to 100.")

    def test_halftone_settings(self):
        self.assertEqual(self.clean({"op": "halftone"}),
                         {"op": "halftone", "on": True, "amount": 0, "mode": "mono", "shape": "dot", "size": 8, "angle": 45})
        self.assertEqual(self.clean({"op": "halftone", "amount": 100, "mode": "colour", "shape": "line", "size": 2, "angle": 0}),
                         {"op": "halftone", "on": True, "amount": 100, "mode": "colour", "shape": "line", "size": 2, "angle": 0})
        self.assertEqual(self.clean({"op": "halftone", "size": 39.6, "angle": 90})["size"], 40)
        for mode in ("Mono", "color", "", None, 1):
            self.refused({"op": "halftone", "mode": mode}, "Halftone is in black or in print colours.")
        for shape in ("dots", "Line", None, 0):
            self.refused({"op": "halftone", "shape": shape}, "Halftone is made of dots or of lines.")
        self.refused({"op": "halftone", "size": 1}, "Cell size is 2 to 40.")
        self.refused({"op": "halftone", "size": 41}, "Cell size is 2 to 40.")
        self.refused({"op": "halftone", "angle": 91}, "Angle is 0 to 90.")
        self.refused({"op": "halftone", "angle": -1}, "Angle is 0 to 90.")
        self.refused({"op": "halftone", "amount": "x"}, "Halftone is 0 to 100.")
        self.refused({"op": "halftone", "colour": True}, 'Halftone has no setting "colour".')
        self.refused({"op": "halftone", "amount": 200, "mode": "x"}, "Halftone is 0 to 100.")
        self.refused({"op": "halftone", "mode": "x", "size": 1}, "Halftone is in black or in print colours.")

    def test_line_art_settings(self):
        self.assertEqual(self.clean({"op": "line_art"}),
                         {"op": "line_art", "on": True, "amount": 0, "detail": 50, "width": 1, "clean": 10, "tones": 0, "size": 6})
        self.assertEqual(self.clean({"op": "line_art", "amount": 100, "detail": 0, "width": 5, "clean": 100, "tones": 3, "size": 40}),
                         {"op": "line_art", "on": True, "amount": 100, "detail": 0, "width": 5, "clean": 100, "tones": 3, "size": 40})
        self.assertEqual(self.clean({"op": "line_art", "tones": 2.5, "width": 1.5})["tones"], 2)
        for key, value, sentence in (("amount", 101, "Line art is 0 to 100."), ("detail", -1, "Detail is 0 to 100."),
                                     ("width", 0, "Line width is 1 to 5."), ("width", 6, "Line width is 1 to 5."),
                                     ("clean", 101, "Clean-up is 0 to 100."), ("tones", 4, "Tones is 0 to 3."),
                                     ("tones", -1, "Tones is 0 to 3."), ("size", 1, "Tone cell size is 2 to 40."),
                                     ("size", 41, "Tone cell size is 2 to 40."), ("detail", "x", "Detail is 0 to 100."),
                                     ("tones", True, "Tones is 0 to 3.")):
            self.refused({"op": "line_art", key: value}, sentence)
        self.refused({"op": "line_art", "colour": 1}, 'Line art has no setting "colour".')
        self.refused({"op": "line_art", "amount": -1, "size": 1}, "Line art is 0 to 100.")

    def test_neutral_and_drawn_by_the_app_only(self):
        for op in ("gradient_map", "halftone", "line_art"):
            self.assertTrue(adjust.changes_nothing(adjust.clean_stack({"v": 1, "steps": [{"op": op}], "parts": []})))
            self.assertFalse(adjust.changes_nothing(adjust.clean_stack({"v": 1, "steps": [{"op": op, "amount": 1}], "parts": []})))
        image = np.full((8, 8, 3), 0.5, np.float32)
        for op, title in (("gradient_map", "Gradient map"), ("halftone", "Halftone"), ("line_art", "Line art")):
            with self.assertRaises(adjust.Refused) as caught:
                run([{"op": op, "amount": 50}], image)
            self.assertEqual(str(caught.exception), "%s is drawn by the app, not by the engine alone." % title)
            # Off, or at 0, the engine has nothing to draw.
            self.assertTrue(np.array_equal(run([{"op": op, "amount": 50, "on": False}], image), image))
            self.assertTrue(np.array_equal(run([{"op": op, "amount": 0}], image), image))


class ColourRoutesTest(unittest.TestCase):
    def setUp(self):
        from nyxdiffusion.host import FakeHost
        from nyxdiffusion.web import Works

        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.works = Works(FakeHost(), self.folder)

    def test_the_colours_of_a_picture_or_a_file(self):
        picture = self.works.library.add(Image.new("RGB", (64, 48), (230, 140, 60)), {"prompt": "x", "seed": 51}, "sheet")
        status, said = self.works.answer_colours({"id": picture["id"]})
        self.assertEqual((status, said["name"]), (200, "seed 51"))
        self.assertEqual(said["mean"], adjust.colour_stats(Image.new("RGB", (64, 48), (230, 140, 60)))["mean"])
        self.assertEqual(self.works.answer_colours({"id": "gone"})[0], 404)
        data = io.BytesIO()
        Image.new("RGB", (40, 40), (20, 60, 200)).save(data, "PNG")
        status, said = self.works.answer_colours_file(data.getvalue(), "night")
        self.assertEqual((status, said["name"], len(said["spread"])), (200, "night", 3))
        self.assertLess(said["mean"][2], 0)          # blue: towards blue on blue-yellow
        self.assertEqual(self.works.answer_colours_file(b"not a picture", "x")[0], 400)


class PartsTest(unittest.TestCase):
    def test_fine_detail_in_a_part_changes_only_its_side(self):
        rng = np.random.default_rng(9)
        image = np.clip(0.5 + rng.normal(0.0, 0.02, (48, 64, 1)), 0, 1).astype(np.float32).repeat(3, 2)
        out = run([], image, [self.part({"kind": "gradient", "from": [0.5, 0.0], "to": [0.5, 0.4]}, fine_detail=80)])
        self.assertGreater(float(np.abs(out[:8] - image[:8]).mean()), 0.002)
        np.testing.assert_allclose(out[30:], image[30:])
        # A part stored before Fine detail existed cleans with it at 0.
        stack = adjust.clean_stack({"v": 1, "steps": [], "parts": [self.part({"kind": "brush", "map": ""}, brightness=10)]})
        self.assertEqual(stack["parts"][0]["adjust"]["fine_detail"], 0)

    def part(self, mask, **sliders):
        return {"name": "Part 1", "on": True, "mask": mask, "adjust": sliders}

    def test_an_empty_brush_changes_nothing_and_a_full_one_is_the_whole_picture(self):
        image = scene()
        empty = run([], image, [self.part({"kind": "brush", "map": ""}, brightness=50)])
        np.testing.assert_array_equal(empty, image)
        zero = run([], image, [self.part({"kind": "brush", "map": png(np.zeros((12, 16), np.float32))}, brightness=50)])
        np.testing.assert_array_equal(zero, image)
        full = run([], image, [self.part({"kind": "brush", "map": png(np.ones((12, 16), np.float32))}, saturation=-100)])
        whole = run([{"op": "saturation", "saturation": -100}], image)
        self.assertLess(float(np.abs(full - whole).max()), 1e-5)
        # Inverted, the empty brush is the whole picture.
        inverted = run([], image, [self.part({"kind": "brush", "map": "", "invert": True}, saturation=-100)])
        self.assertLess(float(np.abs(inverted - whole).max()), 1e-5)

    def test_a_brush_changes_only_where_it_was_painted(self):
        image = scene()
        coverage = np.zeros((12, 16), np.float32)
        coverage[:, :8] = 1.0
        out = run([], image, [self.part({"kind": "brush", "map": png(coverage)}, brightness=60)])
        self.assertGreater(float(out[:, :28].mean()), float(image[:, :28].mean()) + 0.05)
        np.testing.assert_allclose(out[:, 36:], image[:, 36:])
        # A part that is off, or neutral, changes nothing.
        off = dict(self.part({"kind": "brush", "map": png(coverage)}, brightness=60), on=False)
        np.testing.assert_array_equal(run([], image, [off]), image)

    def test_gradient_masks_at_their_ends(self):
        plane = adjust.mask_plane({"kind": "gradient", "from": [0.5, 0.0], "to": [0.5, 0.5]}, flat((0.5, 0.5, 0.5), 20, 40), None)
        self.assertGreater(float(plane[0, 10]), 0.99)
        self.assertLess(float(plane[20, 10]), 0.01)
        self.assertEqual(float(plane[39, 10]), 0.0)
        np.testing.assert_allclose(plane[5], plane[5, 0])   # constant across the line
        inverted = adjust.mask_plane({"kind": "gradient", "from": [0.5, 0.0], "to": [0.5, 0.5], "invert": True},
                                     flat((0.5, 0.5, 0.5), 20, 40), None)
        np.testing.assert_allclose(inverted, 1.0 - plane, atol=1e-6)
        # It darkens only the sky.
        image = scene()
        out = run([], image, [self.part({"kind": "gradient", "from": [0.5, 0.0], "to": [0.5, 0.4]}, brightness=-60)])
        self.assertLess(float(out[0].mean()), float(image[0].mean()) - 0.05)
        np.testing.assert_allclose(out[30:], image[30:])

    def test_brightness_masks_at_their_bounds(self):
        ramp = np.tile(np.linspace(0, 1, 101, dtype=np.float32)[None, :, None], (2, 1, 3))
        level = adjust.luma(ramp)
        hard = adjust.mask_plane({"kind": "luminance", "from": 20, "to": 40, "soft": 0}, ramp, level)
        self.assertEqual((float(hard[0, 19]), float(hard[0, 20]), float(hard[0, 40]), float(hard[0, 41])), (0.0, 1.0, 1.0, 0.0))
        soft = adjust.mask_plane({"kind": "luminance", "from": 20, "to": 40, "soft": 10}, ramp, level)
        self.assertEqual((float(soft[0, 10]), float(soft[0, 30]), float(soft[0, 50])), (0.0, 1.0, 0.0))
        self.assertTrue(0.0 < float(soft[0, 15]) < 1.0)
        # It cools only the shadows.
        cooled = run([], ramp, [self.part({"kind": "luminance", "from": 0, "to": 35, "soft": 0}, temperature=-80)])
        self.assertGreater(cooled[0, 20, 2], cooled[0, 20, 0])
        np.testing.assert_allclose(cooled[0, 60], ramp[0, 60])

    def test_coverage_and_without_brushes(self):
        coverage = np.zeros((10, 10), np.float32)
        coverage[:, :1] = 1.0
        self.assertAlmostEqual(adjust.coverage({"kind": "brush", "map": png(coverage)}, flat((0.5, 0.5, 0.5), 40, 40)), 0.1, places=2)
        stack = {"v": 1, "steps": [], "parts": [{"name": "A", "mask": {"kind": "brush"}}, {"name": "B", "mask": {"kind": "gradient"}}]}
        self.assertEqual([part["name"] for part in adjust.without_brushes(stack)["parts"]], ["B"])


if __name__ == "__main__":
    unittest.main()
