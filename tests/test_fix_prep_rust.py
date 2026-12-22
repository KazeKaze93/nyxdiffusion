"""What Repaint and Extend put on a picture before the pass, made by the app's server when the
job is asked for (app/server, fix_prep.rs), against the engine's own (canvas.spot_with_colours,
segment.from_data_url, canvas.paint_colours, canvas.extended).

The engine keeps the pictures; the server shares its data folder. Jobs are asked for through
POST /worker/jobs and taken back with GET /worker/jobs/next: the spot, the painted picture, the
larger canvas and its spots the engine reads from "prepared" (canvas.prepared_repaint and
prepared_extend) must be the engine's own to the pixel. Corners: strokes off the picture, of
one point, of widths with halves, many colours over each other, masks given at other sizes,
empty, at 127/128, of other kinds or past the limit, pictures from 1x1 up, sides of every
length, strips cut into pieces. A picture shown half-way, or a mask the server cannot read as
Pillow does, gets no "prepared": the engine makes it itself. Then a whole repaint and extend
run through the server, the engine's own preparation refused.
"""
import base64
import io
import json
import os
import random
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

import numpy as np
from PIL import Image, ImageChops

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_host_facts import Engine  # noqa: E402

from nyxdiffusion import canvas, jobs, segment, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

KEY = "f" * 32


def noisy(size, seed):
    rng = np.random.default_rng(seed)
    base = rng.integers(0, 256, (size[1], size[0], 3), dtype=np.uint8)
    # Smooth parts as well as noise, so a blur has edges to soften.
    ys, xs = np.mgrid[0:size[1], 0:size[0]]
    base[..., 1] = ((xs * 3 + ys) % 256).astype(np.uint8)
    return Image.fromarray(base, "RGB")


def png_url(image, **save):
    buffer = io.BytesIO()
    image.save(buffer, "PNG", **save)
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


class Both(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp(prefix="nyxdiffusion-fix-prep-")
        cls.folder = os.path.join(cls.root, "data")
        cls.works = web.Works(FakeHost(), cls.folder)
        cls.port = free_port()
        cls.process = subprocess.Popen([BINARY, "--port", str(cls.port), "--worker", str(free_port()), "--data", cls.folder, "--code", REPO],
                                       env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", cls.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        raise AssertionError("nyxd-serve did not start")

    @classmethod
    def tearDownClass(cls):
        cls.process.kill()
        cls.process.wait()
        cls.works.library.close()
        shutil.rmtree(cls.root, ignore_errors=True)

    def call(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        request.add_header("Content-Type", "application/json")
        request.add_header("x-nyxd-worker-key", KEY)
        request.add_header("x-nyxd-engine", "fix-prep-test")
        with urllib.request.urlopen(request, timeout=120) as answer:
            return json.loads(answer.read())

    def handed(self, kind, request):
        """The request as the engine is handed it, after the server had it."""
        self.call("POST", "/worker/jobs", {"kind": kind, "request": request, "total": 1})
        job = self.call("GET", "/worker/jobs/next")["job"]
        self.assertEqual(job["kind"], kind)
        return job["request"]

    def picture(self, image):
        return self.works.library.add(image, {"prompt": "a test"}, "s" + "0" * 31, "")["id"]

    def same_pixels(self, label, got, want):
        self.assertEqual((got.mode, got.size), (want.mode, want.size), label)
        a, b = np.asarray(got), np.asarray(want)
        if (a != b).any():
            difference = np.abs(a.astype(int) - b.astype(int))
            if difference.ndim == 3:
                difference = difference.max(axis=-1)
            ys, xs = np.nonzero(difference)
            self.fail("%s: %d pixels differ (most %d), first at %s" % (label, len(xs), difference.max(),
                                                                     list(zip(xs[:5].tolist(), ys[:5].tolist()))))


class RepaintTest(Both):
    def strokes(self, rng, width, height, count, colour=False):
        longest = float(max(width, height))
        made = []
        for _ in range(count):
            points = [[rng.uniform(-longest, 2 * longest) if rng.random() < 0.1 else rng.uniform(0, width),
                       rng.uniform(-longest, 2 * longest) if rng.random() < 0.1 else rng.uniform(0, height)]
                      for _ in range(rng.choice([1, 1, 2, 3, 8, 30]))]
            if rng.random() < 0.3:
                points = [[float(int(x)), float(int(y))] for x, y in points]
            wide = rng.choice([2, 2.5, 3.5, 4.5, rng.uniform(2, 80), longest, 1.0, 500.0])
            stroke = {"points": points, "width": wide}
            if colour:
                stroke["colour"] = "#%06X" % rng.randrange(1 << 24)
            made.append(stroke)
        return made

    def engine_side(self, image, request):
        """What _run_repaint makes on its own."""
        strokes = web.clean_strokes(request.get("strokes"), image.width, image.height)
        colours = canvas.clean_colours(request.get("colours"), image.width, image.height)
        mask = canvas.spot_with_colours(image.size, strokes, colours)
        drawn = segment.from_data_url(request.get("mask"), image.size)
        if drawn is not None:
            mask = ImageChops.lighter(mask, drawn)
        return mask, (canvas.paint_colours(image, colours) if colours else image)

    def check(self, label, image, picture_id, strokes, colours=(), mask=None, prepared=True):
        cleaned = {"source": picture_id, "strokes": web.clean_strokes(strokes, image.width, image.height),
                   "colours": canvas.clean_colours(list(colours), image.width, image.height)}
        if mask is not None:
            cleaned["mask"] = mask
        got = self.handed("repaint", cleaned)
        if not prepared:
            self.assertNotIn("prepared", got, label)
            return
        self.assertIn("prepared", got, label)
        made = canvas.prepared_repaint(got["prepared"], image)
        self.assertIsNotNone(made, label)
        want = self.engine_side(image, cleaned)
        self.same_pixels(label + ": the spot", made[0], want[0])
        self.same_pixels(label + ": the picture", made[1].convert("RGB"), want[1].convert("RGB"))

    def test_strokes_and_colours_of_every_kind(self):
        rng = random.Random(7)
        for size in [(1, 1), (2, 3), (64, 48), (333, 201), (201, 333), (1024, 768)]:
            image = noisy(size, size[0])
            picture_id = self.picture(image)
            for case in range(12 if size[0] < 500 else 4):
                with self.subTest(size=size, case=case):
                    self.check("%r %d" % (size, case), image, picture_id, self.strokes(rng, size[0], size[1], rng.randrange(0, 6)),
                               self.strokes(rng, size[0], size[1], rng.randrange(0, 5), colour=True) if case % 2 else ())

    def test_masks_given(self):
        image = noisy((257, 190), 3)
        picture_id = self.picture(image)
        rng = np.random.default_rng(5)
        line = [{"points": [[10.5, 20.5], [100.5, 150.5]], "width": 9}]

        def grey(size, low=0, high=256):
            return Image.fromarray(rng.integers(low, high, (size[1], size[0]), dtype=np.uint8), "L")

        cases = [("same size", grey((257, 190)), True), ("smaller", grey((64, 47)), True), ("larger", grey((1000, 999)), True),
                 ("one pixel", grey((1, 1), 200), True), ("thin", grey((257, 1)), True), ("at the threshold", grey((257, 190), 127, 129), True),
                 ("all dark", grey((257, 190), 0, 128), True), ("all dark, no strokes", grey((300, 20), 0, 128), True)]
        for label, mask, ready in cases:
            with self.subTest(label):
                self.check(label, image, picture_id, [] if "no strokes" in label else line, mask=png_url(mask), prepared=ready)
        with self.subTest("optimized"):
            self.check("optimized", image, picture_id, line, mask=png_url(grey((257, 190)), optimize=True))
        # As the page's own canvas writes a mask: colours, all of them grey, with an alpha passed over.
        colours = grey((257, 190)).convert("RGBA")
        see_through = colours.copy()
        see_through.putalpha(Image.fromarray(rng.integers(0, 256, (190, 257), dtype=np.uint8), "L"))
        for label, mask in [("grey in colours", grey((257, 190)).convert("RGB")), ("grey in colours with alpha", colours),
                            ("grey seen through", see_through), ("grey in colours, smaller", grey((40, 30)).convert("RGBA"))]:
            with self.subTest(label):
                self.check(label, image, picture_id, line, mask=png_url(mask))
        almost = colours.copy()
        almost.putpixel((256, 189), (10, 11, 10, 255))
        with self.subTest("one pixel in colour"):
            self.check("one pixel in colour", image, picture_id, line, mask=png_url(almost), prepared=False)
        # Kinds the server does not read as Pillow does: the engine makes the spot itself.
        rgb = Image.fromarray(rng.integers(0, 256, (190, 257, 3), dtype=np.uint8), "RGB")
        for label, mask in [("colour", png_url(rgb)), ("grey with alpha", png_url(grey((257, 190)).convert("LA"))),
                            ("16 bits", png_url(grey((257, 190)).convert("I;16"))), ("palette", png_url(rgb.convert("P"))),
                            ("not base64", "data:image/png;base64,***"), ("no padding", png_url(grey((9, 9)))[:-2] if png_url(grey((9, 9))).endswith("==") else "data:image/png;base64,QQ"),
                            ("not a picture", "data:image/png;base64," + base64.b64encode(b"hello there").decode("ascii"))]:
            with self.subTest(label):
                self.check(label, image, picture_id, line, mask=mask, prepared=False)
        # Not a mask at all, or past the limit: none, on both.
        for label, mask in [("a JPEG", "data:image/jpeg;base64,AAAA"), ("a number", 5), ("empty", "")]:
            with self.subTest(label):
                self.check(label, image, picture_id, line, mask=mask)
        huge = grey((3000, 3000))
        self.assertGreater(len(base64.b64decode(png_url(huge).split(",", 1)[1])), segment.MOST_MASK)
        self.check("past the limit", image, picture_id, line, mask=png_url(huge))

    def test_left_to_the_engine(self):
        image = noisy((40, 30), 9)
        early = self.picture(image)
        self.works.library.keep_early(early, b"state")
        line = [{"points": [[1.0, 2.0]], "width": 5}]
        self.check("shown half-way", image, early, line, prepared=False)
        self.check("not there", image, "0" * 32, line, prepared=False)
        for label, request in [("strokes not a list", {"strokes": 5}), ("a point not a pair", {"strokes": [{"points": [[1]], "width": 3}]}),
                               ("a colour of another kind", {"colours": [{"points": [[1, 1]], "width": 3, "colour": "red"}]}),
                               ("a colour without one", {"colours": [{"points": [[1, 1]], "width": 3}]}),
                               ("a stroke with a colour", {"strokes": [{"points": [[1, 1]], "width": 3, "colour": "#000000"}]})]:
            with self.subTest(label):
                got = self.handed("repaint", dict(request, source=self.picture(image)))
                self.assertNotIn("prepared", got)
        # A prepared spot for a picture of another size is not used.
        other = self.handed("repaint", {"source": self.picture(noisy((41, 30), 1)), "strokes": line, "colours": []})
        self.assertIsNone(canvas.prepared_repaint(other["prepared"], image))


class ExtendTest(Both):
    def test_canvases_and_spots(self):
        rng = random.Random(3)
        sizes = [(16, 16), (64, 48), (99, 301), (640, 480), (1500, 400), (400, 1500), (1, 1), (8, 3000)]
        for size in sizes:
            image = noisy(size, size[1])
            picture_id = self.picture(image)
            asks = [{"left": 1024, "right": 1024, "top": 1024, "bottom": 1024}, {"left": 8}, {"bottom": 17},
                    dict((name, rng.randrange(0, 1100)) for name in canvas.SIDES), {"left": 0, "top": 5000, "right": 3}]
            for ask in asks:
                sides = canvas.clean_sides(ask, image.width, image.height)
                if not any(sides.values()):
                    continue
                with self.subTest(size=size, sides=sides):
                    got = self.handed("extend", {"source": picture_id, "sides": sides})
                    self.assertIn("prepared", got)
                    made = canvas.prepared_extend(got["prepared"], image, sides)
                    self.assertIsNotNone(made)
                    larger, spots = canvas.extended(image, sides)
                    self.same_pixels("%r %r" % (size, sides), made[0], larger)
                    self.assertEqual(made[1], spots)

    def test_sides_not_as_cleaned_are_left_to_the_engine(self):
        picture_id = self.picture(noisy((64, 64), 2))
        for sides in [{"left": 7, "right": 0, "top": 0, "bottom": 0}, {"left": 8}, {"left": -8, "right": 0, "top": 0, "bottom": 0},
                      {"left": 1032, "right": 0, "top": 0, "bottom": 0}, {"left": 8.0, "right": 0, "top": 0, "bottom": 0}, "wide", None]:
            with self.subTest(sides=sides):
                self.assertNotIn("prepared", self.handed("extend", {"source": picture_id, "sides": sides}))

    def test_a_blur_of_a_large_canvas_matches(self):
        image = noisy((2048, 1536), 4)
        sides = canvas.clean_sides({"left": 1024, "right": 1024, "top": 768, "bottom": 768}, image.width, image.height)
        got = self.handed("extend", {"source": self.picture(image), "sides": sides})
        made = canvas.prepared_extend(got["prepared"], image, sides)
        self.same_pixels("large", made[0], canvas.extended(image, sides)[0])


class WholeWayTest(unittest.TestCase):
    """A repaint and an extend run by the engine under the server, its own preparation refused,
    give what the engine on its own gives."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-fix-prep-whole-")
        self.alone = web.Works(FakeHost(), os.path.join(self.root, "a"))
        self.folder = os.path.join(self.root, "b")
        self.works = web.Works(FakeHost(), self.folder)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.folder, "--code", REPO],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.05)
        self.queue = jobs.ServerQueue("http://127.0.0.1:%d" % self.port, KEY, self.works._run)
        self.works.queue = self.queue
        self.works.library.keeper = self.queue.hand

    def tearDown(self):
        self.queue.close()
        self.process.kill()
        self.process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        self.alone.library.close()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def wait(self, works, job):
        end = time.time() + 120
        while time.time() < end:
            found = [one for one in works.queue.state() if one["id"] == job["id"]]
            if found and found[0]["state"] in ("done", "failed", "cancelled"):
                self.assertEqual(found[0]["state"], "done", found[0])
                return found[0]["pictures"]
            time.sleep(0.05)
        self.fail("the job did not end")

    def test_repaint_and_extend(self):
        image = noisy((320, 240), 6)
        ids = []
        for works in (self.alone, self.works):
            ids.append(works.library.add(image, {"prompt": "a test", "negative": ""}, "s" * 32, "")["id"])
            works.library.mark(ids[-1], {"picked": True})
        originals = (canvas.spot_with_colours, canvas.paint_colours, canvas.extended)
        asks = [("repaint", {"strokes": [{"points": [[10, 10], [200, 120]], "width": 21}],
                             "colours": [{"points": [[50, 60], [70, 90]], "width": 12, "colour": "#ff8000"}],
                             "mask": png_url(Image.new("L", (32, 24), 0).point(lambda _: 0).resize((32, 24))), "prompt": "a flower", "seed": 4,
                             "strength": 0.6, "count": 2}),
                ("extend", {"sides": {"left": 64, "right": 0, "top": 32, "bottom": 96}, "prompt": "more of it", "seed": 9, "count": 1})]
        try:
            for kind, body in asks:
                made = []
                for place, works in enumerate((self.alone, self.works)):
                    if place == 1:
                        def refused(*_args, **_kwargs):
                            raise AssertionError("the engine prepared the pass itself under the server")
                        canvas.spot_with_colours = canvas.paint_colours = canvas.extended = refused
                    answer = getattr(works, "answer_" + kind)(dict(body, id=ids[place]))
                    self.assertEqual(answer[0], 200, answer)
                    pictures = self.wait(works, answer[1]["job"])
                    made.append([np.asarray(works.library.open(one)) for one in pictures])
                    canvas.spot_with_colours, canvas.paint_colours, canvas.extended = originals
                self.assertEqual(len(made[0]), len(made[1]), kind)
                for a, b in zip(*made):
                    self.assertTrue((a == b).all(), kind)
        finally:
            canvas.spot_with_colours, canvas.paint_colours, canvas.extended = originals


if __name__ == "__main__":
    unittest.main()
