"""Pillow's pixel work as the app's server does it (app/server/src/pictures.rs and png_read.rs),
put to it through `nyxd-check pixels` (one JSON line a picture on stdin, one answer a line) and
held to Pillow 13 itself.

Resampling (LANCZOS, BICUBIC, BILINEAR, with and without a box and a reducing gap), thumbnail,
reduce and the paste on white are ported from Pillow's C and must give the same pixels, each one
(the troubles log: 210 random cases identical after the vertical-pass-first fix). JPEG is
libjpeg-turbo's code (mozjpeg with its fastest defaults) and lossy WebP is libwebp 1.6.0 set as
Pillow's _webp.c sets it: both files byte for byte Pillow's. Decoding a file (pictures::open)
gives Pillow's `convert("RGB")` and the alpha of an RGBA or LA picture.

The corners: 1 x 1 and odd sizes, 1 x 2000 and 2000 x 1, L and RGB, every filter up and down,
thumbnail sides below, at and above the picture, reduce factors from 1 to past the picture, an
alpha of all 0, all 255 and noise, and files that are broken, cut short, junk or too large.
All random pictures come from fixed seeds.
"""
import base64
import io
import json
import os
import struct
import subprocess
import sys
import unittest
import zlib

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, SERVER, cargo  # noqa: E402

CHECK = BINARY.replace("nyxd-serve", "nyxd-check")
FILTERS = {"lanczos": Image.LANCZOS, "bicubic": Image.BICUBIC, "bilinear": Image.BILINEAR}


def setUpModule():
    subprocess.run([cargo(), "build", "--quiet", "--bin", "nyxd-check"], cwd=SERVER, check=True)


def b64(data):
    return base64.b64encode(bytes(data)).decode("ascii")


def run(lines):
    """Each line to `nyxd-check pixels`, the answers parsed, one for each."""
    text = "\n".join(line if isinstance(line, str) else json.dumps(line) for line in lines) + "\n"
    done = subprocess.run([CHECK, "pixels"], input=text.encode("utf-8"), capture_output=True, timeout=300)
    if done.returncode != 0:
        raise AssertionError("nyxd-check failed (%d): %s" % (done.returncode, done.stderr.decode("utf-8", "replace")[-2000:]))
    answers = [json.loads(line) for line in done.stdout.decode("utf-8").splitlines()]
    if len(answers) != len(lines):
        raise AssertionError("%d answers to %d lines" % (len(answers), len(lines)))
    return answers


def given(img, **request):
    a = np.asarray(img)
    return dict(request, width=img.width, height=img.height, channels=1 if a.ndim == 2 else a.shape[2], data=b64(a.tobytes()))


def noise(width, height, mode="RGB", seed=0):
    rng = np.random.default_rng(seed)
    shape = (height, width, 3) if mode == "RGB" else (height, width)
    return Image.fromarray(rng.integers(0, 256, shape, dtype=np.uint8), mode)


def gradient(width, height, mode="RGB"):
    y, x = np.mgrid[0:height, 0:width]
    a = ((x * 255 // max(width, 1) + y * 7) % 256).astype(np.uint8)
    if mode == "RGB":
        a = np.stack([a, 255 - a, (a.astype(int) * 3) % 256], -1).astype(np.uint8)
    return Image.fromarray(a, mode)


def stripes(width, height, mode="RGB", seed=0):
    """Hard black and white edges: the worst case for ringing filters (LANCZOS clips)."""
    rng = np.random.default_rng(seed)
    shape = (height, width) if mode == "L" else (height, width, 3)
    return Image.fromarray(np.where(rng.random(shape) > 0.5, 255, 0).astype(np.uint8), mode)


def smooth(width, height):
    y, x = np.mgrid[0:height, 0:width]
    a = np.dstack([(x * 255 // max(width, 1)), (y * 255 // max(height, 1)), ((x + y) * 128 // max(width + height, 1) + 60)]).astype(np.uint8)
    a[height // 3:2 * height // 3, width // 3:2 * width // 3] = [200, 30, 40]
    return Image.fromarray(a)


class PixelsTest(unittest.TestCase):
    maxDiff = None

    def same(self, cases):
        """cases: [(label, request, Pillow's picture)]: the server's pixels equal, each one."""
        answers = run([request for _, request, _ in cases])
        for (label, request, want), got in zip(cases, answers):
            with self.subTest(label):
                self.assertIn("ok", got, label)
                self.assertEqual((got["width"], got["height"]), want.size, label)
                g = np.frombuffer(base64.b64decode(got["ok"]), np.uint8)
                w = np.asarray(want).reshape(-1)
                self.assertEqual(g.size, w.size, label)
                apart = np.abs(g.astype(int) - w.astype(int))
                self.assertEqual(int(apart.max()) if apart.size else 0, 0,
                                 "%s: %d pixels apart, by up to %d" % (label, int((apart > 0).sum()), int(apart.max())))

    # -------------------------------------------------------------- the random sweep (pixels_cmp)

    def test_random_sweep(self):
        """The 210 cases of the first comparison: random sizes up to 900, L and RGB, noise,
        gradients and hard stripes; thumbnail, a resize with Pillow's own gap, reduce, white."""
        rng = np.random.default_rng(7)
        cases = []
        for i in range(60):
            w, h = int(rng.integers(1, 900)), int(rng.integers(1, 900))
            mode = ["RGB", "L"][i % 2]
            kind = i % 3
            if kind == 0:
                a = rng.integers(0, 256, (h, w, 3) if mode == "RGB" else (h, w), dtype=np.uint8)
            elif kind == 1:
                y, x = np.mgrid[0:h, 0:w]
                a = ((x * 255 // max(w, 1) + y * 7) % 256).astype(np.uint8)
                a = np.stack([a, 255 - a, (a.astype(int) * 3) % 256], -1).astype(np.uint8) if mode == "RGB" else a
            else:
                a = np.where(rng.random((h, w) if mode == "L" else (h, w, 3)) > 0.5, 255, 0).astype(np.uint8)
            img = Image.fromarray(a.astype(np.uint8), mode)
            side = int(rng.choice([448, 64, 100, 1024, 7]))
            t = img.copy()
            t.thumbnail((side, side), Image.LANCZOS)
            cases.append(("sweep %d thumbnail %s %s" % (i, img.size, side), given(img, op="thumbnail", side=side), t))
            nw, nh = int(rng.integers(1, 1200)), int(rng.integers(1, 1200))
            f = ["lanczos", "bicubic", "bilinear"][i % 3]
            cases.append(("sweep %d %s %s->%s" % (i, f, img.size, (nw, nh)), given(img, op="gap", size=[nw, nh], filter=f, gap=None),
                          img.resize((nw, nh), FILTERS[f])))
            fx, fy = int(rng.integers(1, 7)), int(rng.integers(1, 7))
            cases.append(("sweep %d reduce %s %s" % (i, img.size, (fx, fy)), given(img, op="reduce", factor=[fx, fy]), img.reduce((fx, fy))))
            if mode == "RGB":
                al = Image.fromarray(rng.integers(0, 256, (h, w), dtype=np.uint8), "L")
                white = Image.new("RGB", img.size, (255, 255, 255))
                white.paste(img, (0, 0), al)
                cases.append(("sweep %d white %s" % (i, img.size), given(img, op="white", alpha=b64(np.asarray(al).tobytes())), white))
        self.assertEqual(len(cases), 210)
        self.same(cases)

    # ------------------------------------------------------------------------------- resizing

    def test_every_filter_on_small_odd_and_extreme_sizes(self):
        """Every filter, L and RGB, from and to 1 x 1, odd sizes, 1 x 2000 and 2000 x 1."""
        sizes = [(1, 1), (2, 1), (1, 2), (3, 5), (7, 13), (17, 1), (1, 17), (2000, 1), (1, 2000), (5, 600), (600, 5)]
        targets = [(1, 1), (2, 3), (9, 4), (13, 7), (1, 50), (50, 1), (300, 2), (2, 300), (64, 64)]
        cases = []
        for mode in ("L", "RGB"):
            for at, size in enumerate(sizes):
                img = noise(size[0], size[1], mode, seed=100 + at) if at % 2 else gradient(size[0], size[1], mode)
                for f in FILTERS:
                    for target in targets:
                        if target == size:
                            continue
                        cases.append(("%s %s %s->%s" % (mode, f, size, target), given(img, op="gap", size=list(target), filter=f, gap=None),
                                      img.resize(target, FILTERS[f])))
        self.same(cases)

    def test_same_size_is_the_same_picture(self):
        cases = []
        for mode in ("L", "RGB"):
            img = noise(31, 17, mode, seed=3)
            for f in FILTERS:
                cases.append(("%s %s same" % (mode, f), given(img, op="gap", size=[31, 17], filter=f, gap=None), img.resize((31, 17), FILTERS[f])))
                cases.append(("%s %s same gap" % (mode, f), given(img, op="gap", size=[31, 17], filter=f, gap=2.0),
                              img.resize((31, 17), FILTERS[f], reducing_gap=2.0)))
        self.same(cases)

    def test_reducing_gap(self):
        """Pillow's resize(..., reducing_gap=g): reduced by whole factors first where the
        picture is g times larger, then resized from the box that leaves."""
        cases = []
        for mode in ("L", "RGB"):
            for at, (size, target) in enumerate([((640, 480), (100, 75)), ((999, 333), (10, 10)), ((1001, 7), (3, 7)), ((7, 1001), (7, 3)),
                                                  ((257, 129), (64, 128)), ((2000, 1), (9, 1)), ((300, 300), (149, 151))]):
                img = noise(size[0], size[1], mode, seed=200 + at) if at % 2 else stripes(size[0], size[1], mode, seed=at)
                for f in FILTERS:
                    for gap in (1.0, 1.5, 2.0, 3.0, 8.0):
                        cases.append(("%s %s %s->%s gap %s" % (mode, f, size, target, gap),
                                      given(img, op="gap", size=list(target), filter=f, gap=gap), img.resize(target, FILTERS[f], reducing_gap=gap)))
        self.same(cases)

    def test_resize_from_a_box(self):
        """resize(size, filter, box): whole and fractional boxes, a box of one pixel, a box
        smaller than the target (an enlargement of a part), the whole picture as a box."""
        cases = []
        for mode in ("L", "RGB"):
            img = noise(97, 61, mode, seed=11)
            boxes = [(0, 0, 97, 61), (10, 5, 60, 40), (0.5, 0.25, 96.5, 60.75), (13.3, 7.7, 14.3, 8.7), (0, 0, 1, 1),
                     (40, 0, 41, 61), (0, 30, 97, 31.5), (90.1, 55.2, 97, 61)]
            for f in FILTERS:
                for box in boxes:
                    for target in ((20, 30), (1, 1), (150, 7), (97, 61)):
                        cases.append(("%s %s box %s -> %s" % (mode, f, box, target),
                                      given(img, op="resize", size=list(target), filter=f, box=list(box)), img.resize(target, FILTERS[f], box=box)))
        self.same(cases)

    def test_vertical_pass_first(self):
        """Pillow runs the vertical pass first when the height is cut more than twice as much
        as the width: the case that was 44 levels off before the fix. Both sides of the line."""
        cases = []
        for mode in ("L", "RGB"):
            for at, (size, target) in enumerate([((100, 400), (90, 100)), ((100, 400), (60, 200)), ((100, 400), (50, 300)),
                                                  ((100, 301), (99, 100)), ((100, 300), (99, 100)), ((400, 100), (100, 90)),
                                                  ((50, 50), (49, 48)), ((50, 50), (48, 45)), ((3, 900), (1, 2))]):
                img = stripes(size[0], size[1], mode, seed=300 + at)
                for f in FILTERS:
                    cases.append(("%s %s %s->%s" % (mode, f, size, target), given(img, op="gap", size=list(target), filter=f, gap=None),
                                  img.resize(target, FILTERS[f])))
        self.same(cases)

    # ------------------------------------------------------------------------------ thumbnail

    def test_thumbnail_sides(self):
        """Sides smaller than, equal to and larger than the picture (then it stays as it is),
        side 1, a side equal to one dimension only, extreme ratios rounded to at least 1."""
        cases = []
        for mode in ("L", "RGB"):
            for at, size in enumerate([(1, 1), (2, 1), (1, 2), (3, 5), (448, 448), (449, 448), (640, 480), (480, 640), (2000, 1),
                                       (1, 2000), (2000, 3), (1023, 1025), (7, 13)]):
                img = noise(size[0], size[1], mode, seed=400 + at) if at % 2 else gradient(size[0], size[1], mode)
                for side in sorted(set([1, 2, 7, 64, 448, 1024, 4096, max(size), min(size), max(size) - 1, max(size) + 1]) - {0}):
                    t = img.copy()
                    t.thumbnail((side, side), Image.LANCZOS)
                    cases.append(("%s thumbnail %s side %d" % (mode, size, side), given(img, op="thumbnail", side=side), t))
        self.same(cases)

    # --------------------------------------------------------------------------------- reduce

    def test_reduce_factors(self):
        """Factors from 1 (the picture itself) up to past the picture's size (one block of
        all of it), square and not, on sizes the factor does not divide."""
        cases = []
        for mode in ("L", "RGB"):
            for at, size in enumerate([(1, 1), (2, 3), (7, 13), (13, 7), (64, 64), (101, 37), (1, 300), (300, 1)]):
                img = noise(size[0], size[1], mode, seed=500 + at)
                for factor in [(1, 1), (1, 2), (2, 1), (2, 2), (3, 3), (1, 7), (7, 1), (5, 4), (8, 8), (13, 13), (64, 1), (1000, 1000), (301, 2)]:
                    cases.append(("%s reduce %s by %s" % (mode, size, factor), given(img, op="reduce", factor=list(factor)), img.reduce(factor)))
        self.same(cases)

    # ------------------------------------------------------------------------------ on white

    def test_alpha_on_white(self):
        """Colours pasted on white through an alpha: all clear (white), all solid (the colours),
        noise, a ramp of every level, on L and RGB."""
        cases = []
        for mode in ("L", "RGB"):
            for at, size in enumerate([(1, 1), (7, 13), (256, 3), (100, 60)]):
                img = noise(size[0], size[1], mode, seed=600 + at)
                ramp = np.resize(np.arange(256, dtype=np.uint8), size[0] * size[1]).reshape(size[1], size[0])
                alphas = {"clear": np.zeros((size[1], size[0]), np.uint8), "solid": np.full((size[1], size[0]), 255, np.uint8),
                          "noise": np.asarray(noise(size[0], size[1], "L", seed=700 + at)), "ramp": ramp}
                for name, alpha in alphas.items():
                    white = Image.new(mode, img.size, 255 if mode == "L" else (255, 255, 255))
                    white.paste(img, (0, 0), Image.fromarray(alpha, "L"))
                    cases.append(("%s white %s %s" % (mode, size, name), given(img, op="white", alpha=b64(alpha.tobytes())), white))
        self.same(cases)

    # ------------------------------------------------------------------------------- encoders

    def jpeg_cases(self):
        rng = np.random.default_rng(1)
        return [("smooth", smooth(448, 336)), ("noise", Image.fromarray(rng.integers(0, 256, (336, 448, 3), dtype=np.uint8))),
                ("odd", noise(13, 7, seed=21)), ("one", noise(1, 1, seed=22)), ("wide", gradient(2000, 1)), ("tall", gradient(1, 2000)),
                ("grey", noise(33, 17, "L", seed=23)), ("grey one", noise(1, 1, "L", seed=24)), ("flat", Image.new("RGB", (16, 16), (12, 200, 99))),
                ("stripes", stripes(17, 9, seed=25))]

    def test_jpeg_is_pillows_file(self):
        """The server's JPEG at quality 88 is the file Pillow writes, byte for byte (so the same
        pixels and size), for RGB and L."""
        pictures = self.jpeg_cases()
        answers = run([given(img, op="jpeg") for _, img in pictures])
        for (label, img), got in zip(pictures, answers):
            with self.subTest(label):
                out = io.BytesIO()
                img.save(out, "JPEG", quality=88)
                ours = base64.b64decode(got["ok"])
                self.assertEqual(len(ours), len(out.getvalue()), label)
                self.assertEqual(ours, out.getvalue(), label)

    def test_jpeg_decoding_is_pillows(self):
        """Pillow's own JPEG files decoded by the server: the same pixels (libjpeg-turbo's IDCT
        and fancy upsampling), also progressive, 4:4:4, grey, low quality and an Adobe CMYK."""
        files = []
        for label, img in self.jpeg_cases():
            for options in ({"quality": 88}, {"quality": 5}, {"quality": 100, "subsampling": 0}, {"quality": 75, "progressive": True},
                            {"quality": 90, "subsampling": 1}):
                out = io.BytesIO()
                img.save(out, "JPEG", **options)
                files.append(("%s %s" % (label, options), out.getvalue()))
        out = io.BytesIO()
        # Pillow writes CMYK with the Adobe marker, inverted: the case the server converts as
        # cmyk2rgb does. (A CMYK file without the marker is in the troubles log, not tested.)
        Image.fromarray(np.random.default_rng(31).integers(0, 256, (20, 30, 4), dtype=np.uint8), "CMYK").save(out, "JPEG", quality=90)
        files.append(("cmyk adobe", out.getvalue()))
        self.decoded_same(files)

    def decoded_same(self, files, check_alpha=True):
        answers = run([{"op": "decode", "data": b64(data)} for _, data in files])
        for (label, data), got in zip(files, answers):
            with self.subTest(label):
                try:
                    with Image.open(io.BytesIO(data)) as image:
                        image.load()
                        mode = image.mode
                        want = np.asarray(image.convert("RGB"))
                        alpha = np.asarray(image.getchannel("A")) if image.mode in ("RGBA", "LA") else None
                except Exception:
                    self.assertEqual(got, {"none": True}, label)
                    continue
                self.assertIn("ok", got, label)
                self.assertEqual((got["width"], got["height"]), (want.shape[1], want.shape[0]), label)
                ours = np.frombuffer(base64.b64decode(got["ok"]), np.uint8).reshape(want.shape)
                self.assertEqual(int(np.abs(ours.astype(int) - want.astype(int)).max()), 0, "%s (%s)" % (label, mode))
                if check_alpha:
                    if alpha is None:
                        self.assertIsNone(got.get("alpha"), label)
                    else:
                        self.assertEqual(base64.b64decode(got["alpha"]), alpha.tobytes(), label)

    def test_webp_is_pillows_file(self):
        """Lossy WebP of RGB at several qualities: the file Pillow 13 writes with libwebp 1.6.0,
        byte for byte."""
        rng = np.random.default_rng(5)
        pictures = [("smooth", smooth(384, 512)), ("noise", Image.fromarray(rng.integers(0, 256, (512, 384, 3), dtype=np.uint8))),
                    ("odd", Image.fromarray(rng.integers(0, 256, (7, 13, 3), dtype=np.uint8))), ("one", noise(1, 1, seed=41)),
                    ("wide", gradient(2000, 1)), ("tall", gradient(1, 2000)), ("flat", Image.new("RGB", (9, 9), (0, 0, 0)))]
        cases = []
        for label, img in pictures:
            for quality in (85, 0, 1, 50, 99, 100):
                cases.append(("%s q%d" % (label, quality), img, quality))
        answers = run([given(img, op="webp", quality=quality) for _, img, quality in cases])
        for (label, img, quality), got in zip(cases, answers):
            with self.subTest(label):
                out = io.BytesIO()
                img.save(out, "WEBP", quality=quality)
                self.assertEqual(base64.b64decode(got["ok"]), out.getvalue(), label)

    # -------------------------------------------------------------------------------- decoding

    def test_decoding_every_kind_of_file(self):
        """PNG of every colour type and depth (grey 1/2/4/8/16 bits, palette with and without
        tRNS, LA, RGB, RGBA, 16-bit RGB(A), interlaced), WebP lossy, lossless and with alpha,
        GIF, BMP of 24 and 32 bits: Pillow's convert("RGB") and the alpha of RGBA/LA."""
        rng = np.random.default_rng(51)
        rgb = Image.fromarray(rng.integers(0, 256, (13, 21, 3), dtype=np.uint8))
        rgba = Image.fromarray(rng.integers(0, 256, (13, 21, 4), dtype=np.uint8), "RGBA")
        files = []

        def put(label, img, fmt, **options):
            out = io.BytesIO()
            img.save(out, fmt, **options)
            files.append((label, out.getvalue()))

        for mode in ("1", "L", "LA", "RGB", "RGBA", "P"):
            source = rgba if mode in ("LA", "RGBA") else rgb
            put("png " + mode, source.convert(mode), "PNG")
        put("png I;16", Image.fromarray(rng.integers(0, 65536, (9, 11), dtype=np.uint16)), "PNG")
        put("png I;16 low", Image.fromarray(rng.integers(0, 256, (9, 11), dtype=np.uint16)), "PNG")
        put("png P 16 colours", rgb.convert("P", palette=Image.ADAPTIVE, colors=16), "PNG", bits=4)
        put("png P 2 colours", rgb.convert("P", palette=Image.ADAPTIVE, colors=2), "PNG", bits=1)
        put("png P tRNS", rgb.convert("P"), "PNG", transparency=3)
        put("png L tRNS", rgb.convert("L"), "PNG", transparency=40)
        put("png RGB tRNS", rgb, "PNG", transparency=(1, 2, 3))
        put("png 1x1", noise(1, 1, seed=52), "PNG")
        put("png 2000x1", gradient(2000, 1), "PNG")
        put("png 1x2000 L", gradient(1, 2000, "L"), "PNG")
        files.append(("png 16-bit rgb", png_raw(5, 4, 2, 16, rng.integers(0, 256, 5 * 4 * 6, dtype=np.uint8).tobytes(), 6)))
        files.append(("png 16-bit rgba", png_raw(5, 4, 6, 16, rng.integers(0, 256, 5 * 4 * 8, dtype=np.uint8).tobytes(), 8)))
        files.append(("png 16-bit la", png_raw(5, 4, 4, 16, rng.integers(0, 256, 5 * 4 * 4, dtype=np.uint8).tobytes(), 4)))
        files.append(("png grey 2 bit", png_raw(9, 3, 0, 2, rng.integers(0, 256, 3 * 3, dtype=np.uint8).tobytes(), None, row=3)))
        files.append(("png grey 4 bit", png_raw(9, 3, 0, 4, rng.integers(0, 256, 3 * 5, dtype=np.uint8).tobytes(), None, row=5)))
        files.append(("png interlaced rgb", png_interlaced(rgb)))
        files.append(("png interlaced odd", png_interlaced(noise(3, 5, seed=53))))
        put("webp lossy", rgb, "WEBP", quality=80)
        put("webp lossless", rgb, "WEBP", lossless=True)
        put("webp alpha", rgba, "WEBP", lossless=True)
        put("gif", rgb.convert("P"), "GIF")
        put("bmp 24", rgb, "BMP")
        put("bmp 32", rgba, "BMP")
        put("bmp L", rgb.convert("L"), "BMP")
        self.decoded_same(files)

    def test_gif_transparency(self):
        """A GIF with a transparent index: both drop the transparency (Pillow's palette picture
        has none). The colour under that index can differ (troubles log): the image crate
        gives what it decodes there. Every other pixel the same."""
        rgb = noise(12, 8, seed=61).convert("P")
        out = io.BytesIO()
        rgb.save(out, "GIF", transparency=0)
        data = out.getvalue()
        got = run([{"op": "decode", "data": b64(data)}])[0]
        self.assertIsNone(got.get("alpha"))
        with Image.open(io.BytesIO(data)) as image:
            index = np.asarray(image)
            want = np.asarray(image.convert("RGB"))
        ours = np.frombuffer(base64.b64decode(got["ok"]), np.uint8).reshape(want.shape)
        kept = index != 0
        self.assertTrue(kept.any())
        self.assertTrue(np.array_equal(ours[kept], want[kept]))

    def test_broken_files(self):
        """Files Pillow cannot open or load give {"none": true}, those it can the same pixels:
        empty, junk, a signature only, cut short at every part, a bad checksum before and after
        the picture's data, a decompression bomb's header."""
        rgb = noise(40, 30, seed=71)
        out = io.BytesIO()
        rgb.save(out, "PNG")
        good = out.getvalue()
        idat = good.index(b"IDAT") - 4
        iend = good.index(b"IEND") - 4
        out = io.BytesIO()
        rgb.save(out, "JPEG", quality=90)
        jpeg = out.getvalue()
        out = io.BytesIO()
        rgb.save(out, "WEBP", quality=80)
        webp = out.getvalue()
        out = io.BytesIO()
        rgb.save(out, "BMP")
        bmp = out.getvalue()
        bad_crc_head = bytearray(good)
        bad_crc_head[29] ^= 0xFF  # the IHDR checksum
        bad_crc_idat = bytearray(good)
        bad_crc_idat[iend - 1] ^= 0xFF  # the last IDAT checksum
        files = [
            ("empty", b""), ("junk", b"not a picture at all"), ("zeros", bytes(64)),
            ("png signature", good[:8]), ("png head only", good[:33]), ("png cut in IDAT", good[:idat + 30]),
            ("png no IEND", good[:iend]), ("png bad IHDR crc", bytes(bad_crc_head)), ("png bad IDAT crc", bytes(bad_crc_idat)),
            ("png junk after", good + b"trailing junk"),
            ("png bomb", png_raw(20000, 20000, 0, 8, b"", None, row=0, data=zlib.compress(b"\0" * 64))),
            ("jpeg soi only", b"\xff\xd8"), ("jpeg head only", jpeg[:200]),
            ("webp cut", webp[:len(webp) // 2]), ("webp riff junk", b"RIFF\x10\0\0\0WEBPjunkjunk"),
            ("bmp cut", bmp[:len(bmp) // 2]), ("bmp magic only", b"BM"), ("gif magic only", b"GIF89a"),
        ]
        self.decoded_same(files)

    def test_jpeg_cut_short(self):
        """A JPEG cut inside its scan data, or only without its end marker: Pillow refuses to
        load it ("image file is truncated"), and so does the server (pictures::jpeg_whole), where
        libjpeg alone would fill the rest grey."""
        rgb = noise(40, 30, seed=71)
        files = []
        for progressive in (False, True):
            out = io.BytesIO()
            rgb.save(out, "JPEG", quality=90, progressive=progressive)
            jpeg = out.getvalue()
            for cut in (len(jpeg) // 2, len(jpeg) - 10, len(jpeg) - 2):
                files.append(("jpeg progressive=%s cut at %d of %d" % (progressive, cut, len(jpeg)), jpeg[:cut]))
        answers = run([{"op": "decode", "data": b64(data)} for _, data in files])
        self.assertEqual([answer.get("none") for answer in answers], [True] * len(files), [label for label, _ in files])

    def test_lines_the_check_cannot_take(self):
        """A line that is not JSON, and an op it does not know: answered, and the next lines
        still are."""
        img = noise(3, 2, seed=81)
        answers = run(["{not json", {"op": "nothing", "width": 1, "height": 1, "channels": 3, "data": b64(b"\0\0\0")},
                       given(img, op="reduce", factor=[1, 1])])
        self.assertEqual(answers[0], {"unread": True})
        self.assertEqual(answers[1], {"unread": True})
        self.assertEqual(base64.b64decode(answers[2]["ok"]), np.asarray(img).tobytes())


def chunk(kind, body):
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)


def png_raw(width, height, colour, bits, pixels, per_pixel, row=None, data=None):
    """A PNG written by hand: filter 0 on every row of `pixels` (row bytes each)."""
    row = row if row is not None else width * per_pixel
    if data is None:
        data = zlib.compress(b"".join(b"\0" + pixels[y * row:(y + 1) * row] for y in range(height)))
    head = struct.pack(">IIBBBBB", width, height, bits, colour, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", data) + chunk(b"IEND", b"")


def png_interlaced(img):
    """An Adam7 interlaced RGB PNG of `img`, filter 0 on every row of every pass."""
    a = np.asarray(img.convert("RGB"))
    h, w = a.shape[:2]
    raw = b""
    for x0, y0, dx, dy in ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)):
        part = a[y0::dy, x0::dx]
        if part.shape[0] == 0 or part.shape[1] == 0:
            continue
        raw += b"".join(b"\0" + line.tobytes() for line in part)
    head = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 1)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    unittest.main()
