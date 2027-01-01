"""Adjust's pictures on the app's server (app/server, grade.rs with cv.rs, nprandom.rs and
lut_tables.rs) against the engine's own (adjust.py with numpy and OpenCV, Works.answer_adjust_*).

One library is built rich in corners (seeds missing, past 2**63, negative, a bool and a float; a
picture of 9 x 6, one flat grey, one of JPEG blocks, one large enough for the preview to shrink and
the wide blurs to work on a smaller copy; a comic page), copied, and the same questions go to the
engine on one copy and to nyxd-serve on the other. A kept version is a PNG: its pixels are held to
the engine's within 2 levels, almost all of them equal; the record beside it equal. The preview is
a JPEG of another encoder: within a few levels. OpenCV reads Lab from a table, the server computes
it: the colours of a picture within 0.15.
"""
import base64
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, setUpModule as build_server  # noqa: E402
from test_host_facts import Engine  # noqa: E402

from nyxdiffusion import adjust, jobs, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "k" * 32
STATE = {}


def picture(width, height, seed=5):
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:height, 0:width]
    base = np.dstack([xx * 255 // max(1, width - 1), yy * 255 // max(1, height - 1), ((xx + yy) * 3) % 256]).astype(np.int32)
    return Image.fromarray(np.clip(base + rng.integers(-25, 25, (height, width, 3)), 0, 255).astype(np.uint8))


def blocky(width, height):
    out = io.BytesIO()
    picture(width, height, 9).save(out, "JPEG", quality=20)
    return Image.open(io.BytesIO(out.getvalue())).convert("RGB")


PICTURES = {
    "main": (lambda: picture(320, 240), 7), "tiny": (lambda: picture(9, 6), 3), "noseed": (lambda: picture(64, 48), None),
    "bigseed": (lambda: picture(80, 60), 2 ** 63 + 5), "neg": (lambda: picture(80, 60), -3), "boolseed": (lambda: picture(40, 30), True),
    "floatseed": (lambda: picture(40, 30), 7.0), "jpeg": (lambda: blocky(256, 192), 11), "big": (lambda: picture(1800, 1000), 99),
    "flat": (lambda: Image.new("RGB", (50, 40), (128, 128, 128)), 5), "rgba": (lambda: picture(60, 40).convert("RGBA"), 4),
    "page": (lambda: picture(40, 40), 1),
    # For auto-levels: a channel 3 levels wide (flat below 4, not below 3), and one whose few
    # darkest and lightest pixels set the 0.1th and 99.9th percentiles apart from the 0.2th.
    "narrow": (lambda: narrow(), 6), "sparse": (lambda: sparse(), 8),
}


def narrow():
    rgb = np.full((40, 50, 3), 100, np.uint8)
    rgb[::2, :, 0] = 103
    rgb[:, ::3, 1] = 104
    return Image.fromarray(rgb)


def sparse():
    rgb = np.full((100, 100, 3), 128, np.uint8)
    flat = rgb.reshape(-1, 3)
    flat[:30] = np.arange(30)[:, None] * 2
    flat[-30:] = 255 - np.arange(30)[:, None] * 3
    return Image.fromarray(rgb)


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-adjust-pixels-")
    engine_folder, server_folder = os.path.join(root, "engine"), os.path.join(root, "server")
    library = Library(engine_folder)
    ids = {}
    for name, (make, seed) in PICTURES.items():
        image = make()
        params = {"prompt": name, "width": image.width, "height": image.height, "fixed": "anatomy", "own": {"prompt": "x"}}
        if seed is not None:
            params["seed"] = seed
        if name == "page":
            params["page"] = {"panels": []}
        record = library.add(image, params, "%032x" % (len(ids) + 1), infotext="%s\nSteps: 20, Seed: %s" % (name, seed))
        library.mark(record["id"], {"picked": True})
        ids[name] = record["id"]
    # A version Adjust made: what it is adjusted from is the version under it.
    made = library.add(picture(320, 240, 6), {"prompt": "graded", "seed": 7, "fixed": "adjust",
                                              "adjust": {"from": ids["main"], "stack": {"v": 1, "steps": [], "parts": []}}},
                       "%032x" % 1, parent=ids["main"], kind="final", made_from=ids["main"])
    ids["graded"] = made["id"]
    library.close()
    shutil.copytree(engine_folder, server_folder)
    works = web.Works(FakeHost(), engine_folder)
    engine = Engine(works, KEY)
    threading.Thread(target=engine.serve_forever, daemon=True).start()
    port = free_port()
    process = subprocess.Popen([BINARY, "--port", str(port), "--worker", str(engine.server_address[1]), "--data", server_folder, "--code", REPO],
                               env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    end = time.time() + 60
    while time.time() < end:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                break
        except OSError:
            time.sleep(0.05)
    STATE.update(root=root, engine=engine_folder, server=server_folder, works=works, worker=engine, port=port, process=process, ids=ids)


def tearDownModule():
    STATE["process"].kill()
    STATE["process"].wait()
    STATE["worker"].shutdown()
    STATE["works"].library.close()
    shutil.rmtree(STATE["root"], ignore_errors=True)


def step(op, **settings):
    return dict(settings, op=op)


def stack(*steps, **rest):
    return {"v": 1, "steps": list(steps), "parts": list(rest.get("parts", ()))}


def brush(width=30, height=20):
    out = io.BytesIO()
    Image.fromarray((np.add.outer(np.arange(height), np.arange(width)) * 4 % 256).astype(np.uint8), "L").save(out, "PNG")
    return "data:image/png;base64," + base64.b64encode(out.getvalue()).decode("ascii")


def cube_3d(size):
    lines = ['TITLE "t"', "LUT_3D_SIZE %d" % size]
    for b in range(size):
        for g in range(size):
            for r in range(size):
                x = np.array([r, g, b]) / float(size - 1)
                lines.append("%.6f %.6f %.6f" % tuple(np.clip([x[0] ** 0.8, x[1] * 0.9 + 0.05, 1 - (1 - x[2]) ** 1.3], 0, 1)))
    return ("\n".join(lines) + "\n").encode("ascii")


def cube_1d(size):
    lines = ["LUT_1D_SIZE %d" % size]
    for i in range(size):
        x = i / float(size - 1)
        lines.append("%.6f %.6f %.6f" % (x ** 0.5, x, x ** 2))
    return ("\n".join(lines) + "\n").encode("ascii")


class Both(unittest.TestCase):
    maxDiff = None

    @property
    def ids(self):
        return STATE["ids"]

    @property
    def works(self):
        return STATE["works"]

    def ask(self, path, body, query=""):
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s%s" % (STATE["port"], path, query), data=data, method="POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=600) as answer:
                self.assertEqual(answer.headers.get("Cache-Control"), "no-store", path)
                got = answer.read()
                if answer.headers.get("Content-Type", "").startswith("image/"):
                    return answer.status, got, answer.headers.get("Content-Type")
                return answer.status, json.loads(got.decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def pixels(self, folder, record):
        with Image.open(os.path.join(folder, "images", record["id"] + ".png")) as image:
            return np.asarray(image.convert("RGB")).astype(np.int32)

    def close_pixels(self, engine, server, where, most=2, share=0.005):
        self.assertEqual(engine.shape, server.shape, where)
        apart = np.abs(engine - server)
        self.assertLessEqual(int(apart.max()), most, where)
        self.assertLess(float((apart > 1).mean()), share, where)

    def same_record(self, engine, server, where):
        # "took" is of what a model makes: the server's own moment of work is not counted.
        own = ("id", "created", "clean", "thumb", "versions", "made_from", "took")
        self.assertEqual(dict((k, v) for k, v in server.items() if k not in own), dict((k, v) for k, v in engine.items() if k not in own), where)

    def keep(self, name, stack_given, look="", same_pixels=False):
        body = {"id": self.ids[name], "source": self.ids[name], "stack": stack_given}
        if look:
            body["look"] = look
        engine = self.works.answer_adjust_keep(json.loads(json.dumps(body)))
        server = self.ask("/adjust/keep", body)
        where = "%s %s" % (name, json.dumps(stack_given)[:160])
        self.assertEqual(server[0], engine[0], where)
        if engine[0] != 200:
            self.assertEqual(server[1], engine[1], where)
            return None
        # Linux's OpenCV and numpy round otherwise than the Windows ones the server was made after.
        most = (0 if same_pixels else 2) if os.name == "nt" else (1 if same_pixels else 6)
        self.close_pixels(self.pixels(STATE["engine"], engine[1]["picture"]), self.pixels(STATE["server"], server[1]["picture"]), where, most=most)
        self.same_record(engine[1]["picture"], server[1]["picture"], where)
        self.assertEqual([one["id"] for one in server[1]["tray"]], [one["id"] for one in engine[1]["tray"]], where)
        return engine[1]["picture"], server[1]["picture"]


class EveryStepTest(Both):
    def test_each_step_alone(self):
        for name, given in [
            ("main", stack(step("denoise", luminance=60, colour=0))),
            ("main", stack(step("denoise", luminance=30, colour=100))),
            ("jpeg", stack(step("jpeg", amount=80))),
            ("main", stack(step("jpeg", amount=50))),  # no blocks found: only the soft pass
            ("main", stack(step("white_balance", temperature=40, tint=-25))),
            ("main", stack(step("white_balance", temperature=-100, tint=100))),
            ("main", stack(step("levels", channels={"all": {"black": 20, "gamma": 1.4, "white": 230, "out_black": 5, "out_white": 250}}))),
            ("main", stack(step("levels", channels={"all": {"black": 10, "gamma": 0.7, "white": 240, "out_black": 0, "out_white": 255},
                                                    "r": {"black": 0, "gamma": 1.0, "white": 200, "out_black": 0, "out_white": 255}}))),
            ("main", stack(step("haze", amount=60))),
            ("main", stack(step("haze", amount=-80))),
            ("main", stack(step("curve", channels={"all": [[0, 0], [64, 40], [192, 220], [255, 255]]}))),
            ("main", stack(step("curve", channels={"r": [[0, 30], [255, 200]], "b": [[0, 0], [128, 160], [255, 255]]}))),
            ("main", stack(step("curve", channels={"all": [[30, 0], [40, 250], [200, 255]]}))),
            ("main", stack(step("hsl", ranges={"red": {"hue": 30, "saturation": 50, "lightness": -40},
                                               "blue": {"hue": -60, "saturation": -100, "lightness": 70}}))),
            ("main", stack(step("saturation", saturation=60, vibrance=0))),
            ("main", stack(step("saturation", saturation=-30, vibrance=80))),
            ("main", stack(step("split_toning", shadows={"hue": 220, "amount": 60}, highlights={"hue": 40, "amount": 80}, balance=-30))),
            ("main", stack(step("colour_match", name="x", mean=[60.0, 10.0, -20.0], spread=[15.0, 8.0, 12.0], amount=80, tone=50))),
            ("main", stack(step("colour_match", name="x", mean=[40.0, 0.0, 0.0], spread=[25.0, 0.5, 0.5], amount=0, tone=100))),
            ("main", stack(step("clarity", amount=70))),
            ("main", stack(step("clarity", amount=-100))),
            ("main", stack(step("sharpen", amount=120, radius=1.5, edges=0))),
            ("main", stack(step("sharpen", amount=80, radius=0.6, edges=70))),
            ("main", stack(step("fine_detail", amount=80))),
            ("main", stack(step("fine_detail", amount=-60))),
            ("main", stack(step("bloom", amount=70, threshold=60, spread=50))),
            ("main", stack(step("glow", strength=60, reach=40, hue=30, colour=70, x=0.3, y=0.6))),
            ("main", stack(step("vignette", amount=-70, midpoint=40, roundness=30, feather=60))),
            ("main", stack(step("vignette", amount=50, midpoint=10, roundness=-100, feather=0))),
            ("main", stack(step("aberration", amount=80))),
            ("main", stack(step("aberration", amount=-100))),
            ("main", stack(step("grain", amount=60, size=1.0, colour=0))),
            ("main", stack(step("grain", amount=40, size=2.5, colour=60))),
            ("main", stack(step("grain", amount=40, size=0.5, colour=30))),
        ]:
            self.keep(name, given)

    def test_whole_stacks_sizes_and_seeds(self):
        whole = stack(step("denoise", luminance=20, colour=40), step("white_balance", temperature=10, tint=5),
                      step("levels", channels={"all": {"black": 5, "gamma": 1.1, "white": 250, "out_black": 0, "out_white": 255}}),
                      step("curve", channels={"all": [[0, 0], [128, 140], [255, 255]]}), step("saturation", saturation=20, vibrance=10),
                      step("clarity", amount=20), step("sharpen", amount=40, radius=1.0, edges=20),
                      step("vignette", amount=-30, midpoint=50, roundness=0, feather=50), step("grain", amount=20, size=1.5, colour=20))
        self.keep("main", whole, look="Everything")
        self.keep("tiny", stack(step("sharpen", amount=100, radius=2.0, edges=50), step("bloom", amount=50, threshold=50, spread=100),
                                step("grain", amount=50, size=3.0, colour=50)))
        self.keep("flat", stack(step("haze", amount=-50), step("clarity", amount=50)))
        self.keep("rgba", stack(step("saturation", saturation=40, vibrance=0)))
        # Wide blurs are worked out on a smaller copy and enlarged again.
        self.keep("big", stack(step("bloom", amount=60, threshold=55, spread=100), step("glow", strength=50, reach=100, hue=200, colour=50, x=0.9, y=0.1)))
        # The seed: grain and the dither come from it; one that is not a whole number below 2**63 is 0.
        for name in ("noseed", "bigseed", "neg", "boolseed", "floatseed"):
            self.keep(name, stack(step("grain", amount=50, size=1.0, colour=50)))
        # The steps go in the order given; an off step and a neutral one change nothing.
        self.keep("main", stack(step("grain", amount=10, size=1.0, colour=0), step("clarity", amount=40)))
        self.keep("main", stack(dict(step("sharpen", amount=100, radius=1.0, edges=0), on=False), step("saturation", saturation=30, vibrance=0),
                                step("clarity", amount=0)))

    def test_a_grade_of_a_grade(self):
        # A version Adjust made is adjusted from the version under it, with its own grade.
        engine, server = self.keep("main", stack(step("saturation", saturation=50, vibrance=0)), look="L" * 60)
        self.assertEqual(server["params"]["adjust"]["look"], "L" * 40)
        body = {"id": self.ids["main"], "source": self.ids["graded"], "stack": stack(step("clarity", amount=30))}
        self.assertEqual(self.ask("/adjust/keep", body)[0], self.works.answer_adjust_keep(json.loads(json.dumps(body)))[0])

    def test_a_kept_grade_goes_back_to_neutral(self):
        """[ADJUST-007] A kept grade is taken off by keeping nothing changed; the pixels are those before it."""
        self.keep("noseed", stack(step("saturation", saturation=50, vibrance=0)))
        made = self.keep("noseed", stack(), same_pixels=True)
        self.assertIsNotNone(made)
        before = self.pixels(STATE["server"], {"id": self.ids["noseed"]})
        np.testing.assert_array_equal(self.pixels(STATE["server"], made[1]), before)
        self.assertIsNone(self.keep("noseed", stack()))

    def test_parts(self):
        sliders = {"brightness": 40, "contrast": 20, "saturation": -30, "temperature": 20, "tint": -10, "clarity": 30, "sharpen": 50, "fine_detail": 40}
        self.keep("main", stack(step("saturation", saturation=10, vibrance=0),
                                parts=[{"name": "dark", "mask": {"kind": "luminance", "from": 0, "to": 40, "soft": 15}, "adjust": sliders}]))
        self.keep("main", stack(step("grain", amount=10, size=1.0, colour=0),
                                parts=[{"name": "sky", "mask": {"kind": "gradient", "from": [0.2, 0.0], "to": [0.6, 0.8], "invert": True},
                                        "adjust": {"brightness": -50, "contrast": -40}}]))
        self.keep("main", stack(parts=[{"name": "x", "mask": {"kind": "luminance", "from": 50, "to": 100, "soft": 0}, "adjust": {"saturation": 80}}]))
        self.keep("main", stack(parts=[{"name": "b", "mask": {"kind": "brush", "map": brush()}, "adjust": {"brightness": 60, "temperature": -50}}]))
        self.keep("tiny", stack(parts=[{"name": "b", "mask": {"kind": "brush", "map": brush(300, 2)}, "adjust": {"contrast": 70}}]))
        # A part that covers nothing, one that is off, and two on top of each other.
        self.keep("main", stack(step("clarity", amount=10), parts=[{"name": "b", "mask": {"kind": "brush", "map": ""}, "adjust": {"brightness": 60}}]))
        self.keep("main", stack(step("clarity", amount=10), parts=[{"name": "o", "on": False, "mask": {"kind": "luminance"}, "adjust": {"brightness": 60}}]))
        self.keep("main", stack(parts=[{"name": "a", "mask": {"kind": "luminance", "from": 0, "to": 60, "soft": 50}, "adjust": {"brightness": 30}},
                                       {"name": "b", "mask": {"kind": "gradient", "from": [1, 1], "to": [0, 0]}, "adjust": {"saturation": -100}}]))


class RefusalsTest(Both):
    def test_keep_refusals(self):
        ids = self.ids
        # With no grade kept on it: nothing changed is nothing to keep.
        self.keep("main", stack(step("clarity", amount=10)))
        self.keep("main", stack())
        for body in [{"id": ids["main"], "source": ids["main"], "stack": stack()},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(step("sharpen", amount=0))},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(dict(step("sharpen", amount=50), on=False))},
                     {"id": ids["page"], "source": ids["page"], "stack": stack(step("clarity", amount=10))},
                     {"id": ids["main"], "source": ids["tiny"], "stack": stack(step("clarity", amount=10))},
                     {"id": ids["graded"], "source": ids["graded"], "stack": stack(step("clarity", amount=10))},
                     {"id": ids["main"], "source": "gone", "stack": stack(step("clarity", amount=10))},
                     {"source": ids["main"], "stack": stack(step("clarity", amount=10))},
                     {"id": ids["main"], "source": ids["main"], "stack": {"v": 1, "steps": [{"op": "magic"}]}},
                     {"id": ids["main"], "source": ids["main"], "stack": {"v": 2, "steps": []}},
                     {"id": ids["main"], "source": ids["main"], "stack": "x"},
                     {"id": ids["main"], "source": ids["main"]},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(step("clarity", amount=10), step("clarity", amount=20))},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(step("clarity", amount=500))},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(step("lut", lut="0" * 16, name="Gone", strength=100))},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(step("lut", lut="0" * 16, name="", strength=100))},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(parts=[{"name": "", "mask": {"kind": "luminance"}}])},
                     {"id": ids["main"], "source": ids["main"], "stack": stack(parts=[{"name": "g", "mask": {"kind": "gradient", "from": [0, 0], "to": [0, 0]}}])}]:
            self.keep_refused(body)
        for raw in (b"[1, 2]", b"null", b"{", b""):
            self.assertEqual(self.ask("/adjust/keep", raw), self.works.answer_adjust_keep({}), raw)

    def keep_refused(self, body):
        engine = self.works.answer_adjust_keep(json.loads(json.dumps(body)))
        self.assertNotEqual(engine[0], 200, body)
        self.assertEqual(self.ask("/adjust/keep", body), engine, body)


class LutTest(Both):
    def test_luts_taken_in_and_put_on(self):
        for name, data in (("cube17.cube", cube_3d(17)), ("cube70.cube", cube_3d(70)), ("wide 1d.cube", cube_1d(5000)), ("small 1d.cube", cube_1d(16)),
                           ("dir/../path\\name.cube", cube_3d(2))):
            engine = self.works.answer_lut_add(data, os.path.basename(name))
            server = self.ask("/adjust/luts/add", data, "?name=" + urllib.parse.quote(name))
            self.assertEqual(server[0], engine[0], name)
            self.assertEqual((server[1]["lut"]["id"], server[1]["already"]), (engine[1]["lut"]["id"], engine[1]["already"]), name)
            self.assertEqual([one["id"] for one in server[1]["luts"]], [one["id"] for one in engine[1]["luts"]], name)
            lut = engine[1]["lut"]["id"]
            with open(os.path.join(STATE["engine"], "luts", lut + ".npy"), "rb") as one, open(os.path.join(STATE["server"], "luts", lut + ".npy"), "rb") as other:
                self.assertEqual(other.read(), one.read(), name)
            for strength in (100, 35):
                self.keep("main", stack(step("lut", lut=lut, name=name, strength=strength)), same_pixels=strength == 100)
        again = cube_3d(17)
        self.assertEqual(self.ask("/adjust/luts/add", again, "?name=again.cube")[1]["already"], self.works.answer_lut_add(again, "again.cube")[1]["already"])
        for name, data in (("empty", b""), ("junk", b"hello"), ("bad size", b"LUT_3D_SIZE 1\n0 0 0\n"), ("short", b"LUT_3D_SIZE 2\n0 0 0\n"),
                           ("text", "LUT_3D_SIZE 2\n" + "é 0 0\n" * 8)):
            data = data if isinstance(data, bytes) else data.encode("utf-8")
            self.assertEqual(self.ask("/adjust/luts/add", data, "?name=" + urllib.parse.quote(name)), self.works.answer_lut_add(data, name), name)


class PreviewTest(Both):
    def preview(self, body, raw=None):
        engine = self.works.answer_adjust_preview(json.loads(json.dumps(body)) if raw is None else {})
        server = self.ask("/adjust/preview", raw if raw is not None else body)
        self.assertEqual(server[0], engine[0], body)
        if engine[0] != 200:
            self.assertEqual(server[1], engine[1], body)
            return
        self.assertEqual((server[2], engine[2]), ("image/jpeg", "image/jpeg"))
        one = np.asarray(Image.open(io.BytesIO(engine[1])).convert("RGB")).astype(np.int32)
        other = np.asarray(Image.open(io.BytesIO(server[1])).convert("RGB")).astype(np.int32)
        self.assertEqual(one.shape, other.shape, body)
        self.assertLessEqual(int(np.abs(one - other).max()), 12, body)
        self.assertLess(float(np.abs(one - other).mean()), 1.5, body)

    def test_previews(self):
        ids = self.ids
        self.preview({"source": ids["big"], "stack": stack(step("clarity", amount=30))})
        for long in (100, 400, 800.7, 1600, 5000, True, "900", None, [1]):
            self.preview({"source": ids["big"], "stack": stack(step("sharpen", amount=50, radius=1.0, edges=30)), "long": long})
        # Cleaning steps go on at full size before the copy is made, the others after.
        self.preview({"source": ids["big"], "stack": stack(step("denoise", luminance=40, colour=40), step("grain", amount=30, size=1.0, colour=0)), "long": 600})
        self.preview({"source": ids["jpeg"], "stack": stack(step("jpeg", amount=100), step("vignette", amount=-40, midpoint=50, roundness=0, feather=50))})
        self.preview({"source": ids["tiny"], "stack": stack()})
        self.preview({"source": ids["main"], "stack": stack(parts=[{"name": "b", "mask": {"kind": "brush", "map": brush()}, "adjust": {"brightness": 60}}])})
        # The same picture again: the copy kept is used.
        self.preview({"source": ids["big"], "stack": stack(step("clarity", amount=31))})
        for body in ({"source": "nope", "stack": stack()}, {"source": ids["main"], "stack": "x"}, {"source": ids["main"]},
                     {"source": ids["main"], "stack": stack(step("lut", lut="1" * 16, name="", strength=50))}):
            self.preview(body)
        self.preview({}, raw=b"[]")


class ReadingTest(Both):
    def test_auto_levels(self):
        for name in ("main", "flat", "tiny", "jpeg", "rgba", "big", "narrow", "sparse"):
            body = {"source": self.ids[name]}
            self.assertEqual(self.ask("/adjust/auto-levels", body), self.works.answer_adjust_auto_levels(body), name)
        for body in ({"source": "nope"}, {}, {"source": 5}):
            self.assertEqual(self.ask("/adjust/auto-levels", body), self.works.answer_adjust_auto_levels(body), body)

    def test_neutral(self):
        ids = self.ids
        levels = step("levels", channels={"all": {"black": 10, "gamma": 1.2, "white": 245, "out_black": 0, "out_white": 255}})
        for body in [{"source": ids["main"], "x": 0.5, "y": 0.5}, {"source": ids["main"], "x": 0, "y": 1}, {"source": ids["main"], "x": 1, "y": 0},
                     {"source": ids["main"], "x": 0.3, "y": 0.4, "stack": stack(levels, step("white_balance", temperature=50, tint=0))},
                     {"source": ids["main"], "x": 0.3, "y": 0.4, "stack": None}, {"source": ids["main"], "x": 0.3, "y": 0.4, "stack": {}},
                     {"source": ids["flat"], "x": 0.5, "y": 0.5}, {"source": ids["big"], "x": 0.77, "y": 0.21}, {"source": ids["tiny"], "x": 0.99, "y": 0.01},
                     {"source": ids["main"], "x": 1.5, "y": 0.5}, {"source": ids["main"], "x": -0.1, "y": 0.5}, {"source": ids["main"], "x": True, "y": 0.5},
                     {"source": ids["main"], "x": "0.5", "y": 0.5}, {"source": ids["main"]}, {"source": "nope", "x": 0.5, "y": 0.5},
                     {"source": ids["main"], "x": 0.5, "y": 0.5, "stack": "x"}]:
            engine = self.works.answer_adjust_neutral(json.loads(json.dumps(body)))
            server = self.ask("/adjust/neutral", body)
            self.assertEqual(server[0], engine[0], body)
            if engine[0] == 200:
                for key in ("temperature", "tint"):
                    self.assertLessEqual(abs(server[1][key] - engine[1][key]), 1, body)
            else:
                self.assertEqual(server[1], engine[1], body)
        # Black and white are refused.
        dark = self.works.answer_adjust_neutral({"source": self.ids["main"], "x": 0, "y": 0})
        self.assertEqual(self.ask("/adjust/neutral", {"source": self.ids["main"], "x": 0, "y": 0})[0], dark[0])

    def close_colours(self, engine, server, where):
        self.assertEqual(server[0], engine[0], where)
        if engine[0] != 200:
            self.assertEqual(server[1], engine[1], where)
            return
        self.assertEqual(list(server[1]), ["mean", "spread", "name"], where)
        self.assertEqual(server[1]["name"], engine[1]["name"], where)
        for key in ("mean", "spread"):
            for one, other in zip(engine[1][key], server[1][key]):
                self.assertLessEqual(abs(one - other), 0.15, where)

    def test_colours(self):
        for name in ("main", "noseed", "big", "bigseed", "boolseed", "floatseed", "flat", "rgba", "graded"):
            body = {"id": self.ids[name]}
            self.close_colours(self.works.answer_colours(body), self.ask("/adjust/colours", body), name)
        for body in ({"id": "nope"}, {}, {"id": self.ids["graded"]}):
            self.close_colours(self.works.answer_colours(body), self.ask("/adjust/colours", body), body)
        with open(os.path.join(STATE["engine"], "images", self.ids["main"] + ".png"), "rb") as handle:
            png = handle.read()
        out = io.BytesIO()
        Image.new("LA", (20, 10), (90, 128)).save(out, "PNG")
        for name, data in (("pic", png), ("", png), ("n" * 100, png), ("grey alpha", out.getvalue()), ("empty", b""), ("junk", b"abc")):
            self.close_colours(self.works.answer_colours_file(data, name), self.ask("/adjust/colours/file", data, "?name=" + urllib.parse.quote(name)), name)


class EngineJobTest(Both):
    def test_a_look_on_many_is_graded_by_the_server(self):
        look = adjust.clean_stack(stack(step("clarity", amount=40), step("grain", amount=20, size=1.0, colour=0)))
        pictures = [[self.ids["tiny"], self.ids["tiny"]], [self.ids["neg"], self.ids["neg"]], ["0" * 32, "0" * 32], [self.ids["noseed"], "gone"]]
        engine_job = jobs.Job("adjust", {"look": "Look", "stack": look, "pictures": pictures}, len(pictures))
        self.works._run_adjust(engine_job)
        server_works = web.Works(FakeHost(), STATE["server"])
        try:
            server_works.queue = jobs.ServerQueue("http://127.0.0.1:%d" % STATE["port"], KEY, run=lambda job: None)
            server_job = jobs.Job("adjust", {"look": "Look", "stack": look, "pictures": pictures}, len(pictures))
            server_works._run_adjust(server_job)
            self.assertEqual((len(server_job.pictures), server_job.done), (len(engine_job.pictures), engine_job.done))
            self.assertEqual(len(server_job.pictures), 2)
            for one, other in zip(engine_job.pictures, server_job.pictures):
                engine_record, server_record = self.works.library.get(one), server_works.library.get(other)
                self.close_pixels(self.pixels(STATE["engine"], engine_record), self.pixels(STATE["server"], server_record), one)
                self.same_record(engine_record, server_record, one)
                self.assertEqual(server_record["params"]["adjust"]["look"], "Look")
                self.assertEqual(server_works.library.get(server_record["parent"])["station"], "letter")
            # A stack that cannot be read grades nothing; without the worker's key nothing is asked.
            self.assertIsNone(server_works.queue.ask("POST", "/worker/adjust/grade", {"id": self.ids["main"], "source": self.ids["main"], "stack": "x"})["picture"])
            stranger = jobs.ServerQueue("http://127.0.0.1:%d" % STATE["port"], "w" * 32, run=lambda job: None)
            with self.assertRaises(urllib.error.HTTPError) as refused:
                stranger.ask("POST", "/worker/adjust/grade", {"id": self.ids["main"], "source": self.ids["main"], "stack": look})
            self.assertEqual(refused.exception.code, 403)
        finally:
            server_works.library.close()



class EveryPictureTest(Both):
    """POST /adjust/every and /adjust/take-back on the server, the job run by an engine that
    takes it from the server's line, against the engine's own line doing the same."""

    def wait(self, check, what):
        end = time.time() + 120
        while time.time() < end:
            found = check()
            if found:
                return found
            time.sleep(0.1)
        self.fail(what)

    def test_no_pictures_in_work(self):
        """Every picture let go on both sides: /adjust/every is refused alike, nothing submitted."""
        look = {"name": "N", "stack": stack(step("clarity", amount=10))}
        held = [record["id"] for record in self.works.library.tray()]
        try:
            for picture_id in held:
                self.assertEqual(self.works.answer_mark({"id": picture_id, "picked": False})[0], 200)
                self.assertEqual(self.ask("/mark", {"id": picture_id, "picked": False})[0], 200)
            answer = self.ask("/adjust/every", {"look": look})
            self.assertEqual(answer, (400, {"error": "There are no pictures in the tray."}))
            self.assertEqual(answer, self.works.answer_adjust_every(json.loads(json.dumps({"look": look}))))
        finally:
            for picture_id in held:
                self.works.answer_mark({"id": picture_id, "picked": True})
                self.ask("/mark", {"id": picture_id, "picked": True})

    def test_a_look_on_every_picture_and_taking_it_back(self):
        look = {"name": "  Warm  ", "stack": stack(step("white_balance", temperature=30, tint=0), step("grain", amount=15, size=1.0, colour=0),
                                                   parts=[{"name": "b", "mask": {"kind": "brush", "map": brush()}, "adjust": {"brightness": 50}}])}
        # Refusals first: they submit nothing.
        for body in ({}, {"look": "Warm"}, {"look": {"name": "", "stack": stack(step("clarity", amount=10))}},
                     {"look": {"name": "x" * 41, "stack": stack(step("clarity", amount=10))}},
                     {"look": {"name": "N", "stack": stack()}}, {"look": {"name": "N", "stack": {"v": 9}}},
                     {"look": {"name": "N", "stack": stack(parts=look["stack"]["parts"])}},
                     {"look": {"name": "N", "stack": stack(step("lut", lut="2" * 16, name="Gone", strength=80))}}):
            self.assertEqual(self.ask("/adjust/every", body), self.works.answer_adjust_every(json.loads(json.dumps(body))), body)
        for body in ({}, {"job": "nope"}, {"job": 5}):
            self.assertEqual(self.ask("/adjust/take-back", body), self.works.answer_adjust_take_back(body), body)

        engine_answer = self.works.answer_adjust_every(json.loads(json.dumps({"look": look})))
        server_answer = self.ask("/adjust/every", {"look": look})
        self.assertEqual((server_answer[0], engine_answer[0]), (200, 200))
        own = ("id",)
        self.assertEqual(dict((k, v) for k, v in server_answer[1]["job"].items() if k not in own),
                         dict((k, v) for k, v in engine_answer[1]["job"].items() if k not in own))
        # The engine's own line runs its job in this process.
        engine_job = self.wait(lambda: (lambda job: job if job and job.state == "done" else None)(self.works.queue.get(engine_answer[1]["job"]["id"])),
                               "the engine's job did not end")
        # An engine whose line is the server's takes the server's job, grades each picture there
        # and says how it ended.
        server_works = web.Works(FakeHost(), STATE["server"])
        try:
            server_works.queue = jobs.ServerQueue("http://127.0.0.1:%d" % STATE["port"], KEY, server_works._run)
            server_works.queue.start()
            job_id = server_answer[1]["job"]["id"]
            said = self.wait(lambda: next((one for one in server_works.queue.state() if one["id"] == job_id and one["state"] == "done"), None),
                             "the server's job did not end")
            self.assertEqual((said["done"], len(said["pictures"])), (engine_job.done, len(engine_job.pictures)))
            self.assertGreater(len(said["pictures"]), 3)
            for one, other in zip(engine_job.pictures, said["pictures"]):
                engine_record, server_record = self.works.library.get(one), server_works.library.get(other)
                self.close_pixels(self.pixels(STATE["engine"], engine_record), self.pixels(STATE["server"], server_record), one)
                self.same_record(engine_record, server_record, one)
                self.assertEqual(server_record["params"]["adjust"]["look"], "Warm")
                self.assertEqual(server_record["params"]["adjust"]["stack"]["parts"], [])
            # One picture is graded again by hand: its version from the job is no longer the
            # newest, so it is left; the others are taken back. A second take-back takes nothing.
            first = self.works.library.get(engine_job.pictures[0])["parent"]
            again = {"id": first, "source": first, "stack": stack(step("clarity", amount=5))}
            self.assertEqual(self.works.answer_adjust_keep(json.loads(json.dumps(again)))[0], 200)
            self.assertEqual(self.ask("/adjust/keep", again)[0], 200)
            for _ in range(2):
                engine_back = self.works.answer_adjust_take_back({"job": engine_job.id})
                server_back = self.ask("/adjust/take-back", {"job": job_id})
                self.assertEqual(server_back[0], engine_back[0])
                self.assertEqual((server_back[1]["taken"], server_back[1]["left"]), (engine_back[1]["taken"], engine_back[1]["left"]))
                self.assertEqual([one["id"] for one in server_back[1]["tray"]], [one["id"] for one in engine_back[1]["tray"]])
            # What the job still holds is the version left.
            left = next(one for one in self.ask_jobs() if one["id"] == job_id)["pictures"]
            self.assertEqual(len(left), len(engine_job.pictures))
        finally:
            server_works.queue.close()
            server_works.library.close()

    def ask_jobs(self):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/jobs" % STATE["port"])
        with urllib.request.urlopen(request, timeout=60) as answer:
            return json.loads(answer.read().decode("utf-8"))["jobs"]


if __name__ == "__main__":
    unittest.main()
