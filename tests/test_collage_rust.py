"""A collage on the app's server (app/server, collage.rs and collage_make in lib.rs) against the
engine's own (collage.py, Works.answer_collage), and the engine's side of it: the figure masks
the server asks for (Works.answer_worker_figure, POST /worker/figure).

One library is built rich in corners (wide, tall, tiny and large pictures, a newer finished
version that stands in for its picture, a picture whose file is gone), copied, and the same
collages are asked of the engine on one copy and of nyxd-serve on the other, whose worker is a
small HTTP stand-in answering /worker/figure with the same engine's Works. The answers must be
the same JSON (ids of new pictures mapped, times and sheet tokens left out), the PNG written the
same to the pixel with the same text in it, and its small JPEG the same to the byte.
"""
import base64
import io
import json
import os
import re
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
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, PACK, REPO, free_port, setUpModule as build_server  # noqa: E402
from test_host_facts import Engine, Handler, Host  # noqa: E402

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "k" * 32
BASE = {}


class Masked(Host):
    """A host with two background removal models; the lite one must not be chosen. Its mask is
    soft and of another size than the picture, as a model's may be."""

    def __init__(self):
        Host.__init__(self)
        self.used = []

    def background_models(self):
        return ["zz_birefnet_lite.safetensors", "birefnet.safetensors"]

    def figure_mask(self, image, model):
        self.used.append(model)
        a = np.asarray(image.convert("RGB")).astype(np.int32)
        mask = Image.fromarray(((a[..., 0] * 3 + a[..., 2]) % 256).astype(np.uint8), "L")
        return mask.resize((max(1, image.width // 2 + 1), max(1, image.height // 2 + 3)))


class Hollow(Host):
    """A host with a model that finds no figure: a piece to be cut out goes on whole."""

    def background_models(self):
        return ["birefnet.safetensors"]

    def figure_mask(self, image, model):
        return None


class Broken(Host):
    """A host whose list of models fails: as if it had none."""

    def background_models(self):
        raise RuntimeError("no folder")


class FigureHandler(Handler):
    """The engine's /worker/figure, answered by Works as the engine's HTTP layer does: a body
    that is not a JSON object is {}."""

    def do_POST(self):  # noqa: N802
        engine = self.server
        length = int(self.headers.get("Content-Length") or 0)
        try:
            given = json.loads(self.rfile.read(length) or b"null")
        except ValueError:
            given = None
        given = given if isinstance(given, dict) else {}
        engine.asked.append((self.headers.get("x-nyxd-worker-key"), self.path, given))
        if engine.down:
            status, answer = 500, {"error": "broken"}
        elif self.headers.get("x-nyxd-worker-key") != engine.key:
            status, answer = 403, {"error": "no key"}
        elif self.path != "/nyxdiffusion/worker/figure":
            status, answer = 404, {"error": "no"}
        elif engine.junk:
            status, answer = 200, {"model": True, "masks": dict((one, "not base64 at all!") for one in given.get("ids") or [])}
        else:
            status, answer = engine.works.answer_worker_figure(given)
        data = json.dumps(answer).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class FigureEngine(Engine):
    def __init__(self, works, key):
        Engine.__init__(self, works, key)
        self.RequestHandlerClass = FigureHandler
        self.junk = False


def picture(width, height, rng):
    yy, xx = np.mgrid[0:height, 0:width]
    base = np.dstack([(xx * 255 // max(1, width - 1)), (yy * 255 // max(1, height - 1)), ((xx + yy) * 7) % 256]).astype(np.int32)
    return Image.fromarray(np.clip(base + rng.integers(-30, 30, (height, width, 3)), 0, 255).astype(np.uint8))


SPECS = {
    "wide": (300, 120, "1girl, white background, smile, <lora:x:1>"), "tall": (90, 260, "cat, simple background, Smile"),
    "square": (200, 200, "forest, no humans, river"), "tiny": (7, 5, ""), "big": (1100, 700, "city, night, no humans"),
    "adj": (64, 64, "graded"), "one": (1, 1, u"\u00e9t\u00e9, plage"), "thin": (400, 1, "line"),
}


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-collage-base-")
    folder, styles = os.path.join(root, "library"), os.path.join(root, "styles")
    os.makedirs(styles)
    with io.open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
        handle.write(PACK)
    rng = np.random.default_rng(5)
    library = Library(folder)
    ids = {}
    for name, (width, height, prompt) in SPECS.items():
        params = {"prompt": prompt, "negative": "bad", "steps": 20, "cfg": 5.0, "seed": 7, "width": width, "height": height,
                  "sampler": "Euler a", "own": {"prompt": "x"}, "regions": {"a": 1}, "fixed": "anatomy", "like": "z",
                  "controls": [1], "loras": [{"name": "a"}], "redraw": {"prompt": "r"}, "instruct": {"words": "w"}}
        if name == "adj":
            params.update(adjust={"stack": []}, fixed="adjust")
        record = library.add(picture(width, height, rng), params, "%032x" % (len(ids) + 1))
        library.mark(record["id"], {"picked": True})
        ids[name] = record["id"]
    # A newer version of "wide": a collage takes it in its place.
    ids["final"] = library.add(picture(310, 100, rng), {"prompt": "1girl, finished", "width": 310, "height": 100}, "%032x" % 1,
                               parent=ids["wide"], kind="final")["id"]
    ids["gone"] = library.add(picture(40, 40, rng), {"prompt": "gone"}, "%032x" % 50)["id"]
    library.mark(ids["gone"], {"picked": True})
    library.close()
    os.remove(os.path.join(folder, "images", ids["gone"] + ".png"))
    BASE.update(root=root, folder=folder, styles=styles, ids=ids)


def tearDownModule():
    shutil.rmtree(BASE["root"], ignore_errors=True)


def piece(name, **more):
    return dict({"id": BASE["ids"].get(name, name), "x": 100, "y": 100, "width": 120}, **more)


def canvas(*pieces, **more):
    return dict({"width": 512, "height": 512, "pieces": list(pieces)}, **more)


class Both(unittest.TestCase):
    host_class = Masked

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-collage-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.engine_folder)
        shutil.copytree(BASE["folder"], self.server_folder)
        self.process = None
        self.works = None
        self.worker = None
        self.ids = {}  # the server's id of a new picture -> the engine's

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if self.worker is not None:
            self.worker.shutdown()
            self.worker.server_close()
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def start(self, host=None):
        self.host = host or self.host_class()
        self.works = web.Works(self.host, self.engine_folder, BASE["styles"])
        self.worker = FigureEngine(self.works, KEY)
        threading.Thread(target=self.worker.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.worker.server_address[1]),
                                         "--data", self.server_folder, "--code", REPO, "--styles", BASE["styles"]],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def ask(self, body=None, raw=None):
        data = raw if raw is not None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/collage" % self.port, data=data, method="POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                return answer.status, answer.headers.get("Cache-Control"), json.loads(answer.read())
        except urllib.error.HTTPError as error:
            return error.code, error.headers.get("Cache-Control"), json.loads(error.read())

    def plain(self, value, side):
        """The answer with the ids of new pictures made the engine's, and the times and sheet
        tokens of new pictures left out."""
        text = json.dumps(value)
        if side == "server":
            for server_id, engine_id in self.ids.items():
                text = text.replace(server_id, engine_id)
        new = set(self.ids.values())

        def walk(one):
            if isinstance(one, dict):
                fresh = one.get("id") in new
                return dict((key, walk(item)) for key, item in one.items() if not (fresh and key in ("created", "sheet")))
            if isinstance(one, list):
                return [walk(item) for item in one]
            return one
        return walk(json.loads(text))

    def files(self, folder, picture_id):
        path = os.path.join(folder, "images", picture_id)
        with Image.open(path + ".png") as image:
            pixels, text, mode = np.asarray(image.convert("RGB")), dict(image.text), image.mode
        with io.open(path + "-thumb.jpg", "rb") as handle:
            thumb = handle.read()
        return pixels, text, mode, thumb

    def same(self, label, body=None, raw=None, expected=None):
        """The server's answer to a collage is the engine's, and so are the files it wrote."""
        if expected is None:
            expected = self.works.answer_collage(body)
        want = json.loads(json.dumps(expected[1]))
        status, cache, got = self.ask(body, raw)
        self.assertEqual(cache, "no-store", label)
        self.assertEqual(status, expected[0], "%s: %r" % (label, got))
        if status != 200:
            self.assertEqual(got, want, label)
            return got
        self.ids[got["picture"]["id"]] = want["picture"]["id"]
        self.assertEqual(self.plain(got, "server"), self.plain(want, "engine"), label)
        wp, wt, wm, wj = self.files(self.engine_folder, want["picture"]["id"])
        gp, gt, gm, gj = self.files(self.server_folder, got["picture"]["id"])
        self.assertEqual((gp.shape, gm), (wp.shape, wm), label)
        if (gp != wp).any():
            difference = np.abs(gp.astype(int) - wp.astype(int))
            self.fail("%s: pixels differ, at most %d, on %d" % (label, difference.max(), int((difference.max(axis=2) > 0).sum())))
        self.assertEqual(gt, wt, label + ": the PNG's text")
        self.assertEqual(gj, wj, label + ": the small JPEG")
        return got


class CollageTest(Both):
    def test_collages_with_a_mask_model(self):
        self.start()
        ids = BASE["ids"]
        cases = [
            ("colour", canvas(piece("wide"), piece("tall", x=400, flip=True), width=512, height=384, background={"colour": "#3366CC"})),
            ("picture behind", canvas(piece("tall", cut=True), piece("square", x=500, y=300, width=333.5), width=640, height=448,
                                      background={"id": ids["big"]})),
            ("behind square", canvas(piece("tiny", width=16), width=256, height=1024, background={"id": ids["square"]})),
            ("same size behind", canvas(piece("adj"), width=1104, height=704, background={"id": ids["big"]})),
            ("behind tiny", canvas(piece("one"), width=256, height=256, background={"id": ids["tiny"]})),
            ("behind thin", canvas(piece("thin", cut=True), width=300, height=300, background={"id": ids["thin"]})),
            ("cut flip edges", canvas(piece("wide", x=-50, y=-20, width=500, cut=True, flip=True), piece("big", x=290, y=250, width=400, cut=True),
                                      piece("wide", x=150, y=130, width=80, cut=True), width=300, height=260)),
            ("half pixels", canvas(piece("square", x=100.5, y=99.5, width=101), piece("tall", x=0.5, y=255.5, width=50.5), width=256, height=256)),
            ("rounding to even", canvas(piece("square", x=2.5, y=3.5, width=100.5), piece("tall", x=200.5, y=1.5, width=101.5), width=260, height=268)),
            ("same size piece", canvas(piece("square", width=200), width=256, height=256)),
            ("twelve", canvas(*[piece("tiny", x=i * 40, y=i * 40, width=16 + i * 10, flip=i % 2 == 0) for i in range(12)],
                              background={"colour": "#zzzzzz"})),
            ("final id", canvas({"id": ids["final"], "x": 1, "y": 1, "width": 30})),
            ("a one pixel piece", canvas(piece("one", width=700, cut=True))),
            ("a one pixel high piece", canvas(piece("thin", width=2048, x=256, y=256, cut=True), piece("thin", width=10))),
            ("narrow piece rounds to 0 high", canvas(piece("thin", width=16))),
            ("piece under 16", canvas(piece("square", width=3))),
            ("piece past 4 times the canvas", canvas(piece("tiny", width=99999, x=256, y=256))),
            ("all out of the canvas", canvas(piece("wide", x=2000, y=2000), piece("tall", x=-2000, y=-2000))),
            ("just off every edge", canvas(piece("square", x=-60, y=256, width=100), piece("square", x=572, y=256, width=100),
                                           piece("square", x=256, y=-60, width=100), piece("square", x=256, y=572, width=100))),
            ("same picture cut twice", canvas(piece("tall", cut=True), piece("tall", x=300, cut=True, flip=True))),
            ("cut and whole of one picture", canvas(piece("tall", cut=True), piece("tall", x=300))),
            ("rotation is not a thing", canvas(piece("wide", rotate=90, angle=45, rotation=1.5))),
            ("flip and cut not true", canvas(piece("wide", flip="true", cut=1), piece("tall", flip=1, cut="yes"), piece("square", flip=None, cut=[]))),
            ("words of a background without people", canvas(piece("square"), background={"id": ids["big"]})),
            ("unicode words", canvas(piece("one"), piece("wide"))),
            ("upper case colour", canvas(piece("tiny"), background={"colour": "#ABCDEF"})),
            ("short colour", canvas(piece("tiny"), background={"colour": "#fff"})),
            ("colour not text", canvas(piece("tiny"), background={"colour": 0x123456})),
            ("id and colour", canvas(piece("tiny"), background={"id": ids["square"], "colour": "#000000"})),
            ("empty background id", canvas(piece("tiny"), background={"id": "", "colour": "#102030"})),
            ("background id not text", canvas(piece("tiny"), background={"id": 5, "colour": "#102030"})),
            ("background not an object", canvas(piece("tiny"), background="#102030")),
            ("background a list", canvas(piece("tiny"), background=[ids["square"]])),
        ]
        for label, body in cases:
            with self.subTest(label):
                self.same(label, body)
        self.assertEqual(set(self.host.used), {"birefnet.safetensors"}, "the lite model goes last")

    def test_canvas_sizes(self):
        self.start()
        sizes = [
            ("missing", {"height": 512}), ("missing height", {"width": 512}), ("zero", {"width": 0, "height": 0}),
            ("negative", {"width": -512, "height": 300}), ("huge", {"width": 1e9, "height": 10 ** 30}), ("just over", {"width": 2049, "height": 2052}),
            ("bool", {"width": True, "height": 512}), ("text", {"width": "512", "height": 512}), ("null", {"width": None, "height": 512}),
            ("list", {"width": [512], "height": 512}), ("object", {"width": {"v": 1}, "height": 512}),
            ("halves to even", {"width": 260, "height": 268}), ("odd fractions", {"width": 300.4, "height": 299.99}),
            ("smallest", {"width": 256, "height": 256}), ("largest", {"width": 2048, "height": 2048}),
        ]
        for label, size in sizes:
            with self.subTest(label):
                body = dict(size, pieces=[piece("tiny", x=0, y=0, width=40)])
                self.same(label, body)

    def test_refusals(self):
        self.start()
        ids = BASE["ids"]
        cases = [
            ("no pieces", canvas()), ("pieces not a list", dict(canvas(), pieces={"id": ids["wide"]})), ("pieces missing", {"width": 512, "height": 512}),
            ("thirteen", canvas(*[piece("tiny")] * 13)), ("piece not an object", canvas("a")), ("piece null", canvas(None)),
            ("piece id empty", canvas(piece("wide", id=""))), ("piece id a number", canvas(piece("wide", id=5))), ("piece without id", canvas({"x": 1, "y": 1, "width": 30})),
            ("no x", canvas({"id": ids["wide"], "y": 1, "width": 30})), ("x as text", canvas(piece("wide", x="1"))), ("bool x", canvas(piece("wide", x=True))),
            ("bool width", canvas(piece("wide", width=False))), ("no width", canvas({"id": ids["wide"], "x": 1, "y": 1})),
            ("gone piece", canvas(piece("wide"), {"id": ids["gone"], "x": 1, "y": 1, "width": 30})),
            ("gone piece cut", canvas(piece("gone", cut=True))),
            ("unknown piece", canvas({"id": "nope", "x": 1, "y": 1, "width": 30})),
            ("unknown piece cut", canvas(piece("nope", cut=True))),
            ("gone behind", canvas(piece("wide"), background={"id": ids["gone"]})),
            ("unknown behind", canvas(piece("wide"), background={"id": "../images"})),
            ("an empty object", {}),
        ]
        for label, body in cases:
            with self.subTest(label):
                self.same(label, body)

    def test_bodies_that_are_not_objects(self):
        """The engine's HTTP layer reads a POST body that is not a JSON object as {} (add_aiohttp),
        so its answer over HTTP is answer_collage({}); the server reads it as object_of does."""
        self.start()
        empty = self.works.answer_collage({})
        self.assertEqual(empty, (400, {"error": "The canvas needs a width and a height."}))
        for raw in (b"[1]", b"not json", b"", b"null", b"5", b'"text"', b"true", b"\xef\xbb\xbf{}", b"{\"width\": 512,"):
            with self.subTest(raw):
                self.same(repr(raw), raw=raw, expected=empty)
        # Known accepted difference (troubles log, feat/rust-rest: "JSON with NaN or Infinity"):
        # Python's json reads NaN and Infinity, serde refuses the whole body, which is then {}.
        # Where the engine would refuse the NaN itself, the words happen to be the same.
        nan_size = b'{"width": NaN, "height": 512, "pieces": []}'
        self.assertEqual(self.works.answer_collage(json.loads(nan_size)), empty)
        self.same("NaN width", raw=nan_size, expected=empty)
        # Elsewhere they differ: the engine refuses the piece, the server the canvas.
        nan_piece = ('{"width": 512, "height": 512, "pieces": [{"id": "%s", "x": NaN, "y": 1, "width": 30}]}' % BASE["ids"]["wide"]).encode()
        self.assertEqual(self.works.answer_collage(json.loads(nan_piece)), (400, {"error": "A collage item has no position."}))
        self.same("NaN x", raw=nan_piece, expected=empty)
        infinite = ('{"width": Infinity, "height": 512, "pieces": [{"id": "%s", "x": 1, "y": 1, "width": 30}]}' % BASE["ids"]["wide"]).encode()
        self.assertEqual(self.works.answer_collage(json.loads(infinite))[0], 200, "the engine clamps Infinity to the largest canvas")
        self.same("Infinity width", raw=infinite, expected=empty)

    def test_the_server_asks_for_the_newest_versions_once(self):
        self.start()
        ids = BASE["ids"]
        self.same("asked", canvas(piece("wide", cut=True), piece("wide", x=300, cut=True), piece("tall", cut=True), piece("square"),
                                  background={"id": ids["big"]}))
        figure = [one for one in self.worker.asked if one[1] == "/nyxdiffusion/worker/figure"]
        self.assertEqual(figure, [(KEY, "/nyxdiffusion/worker/figure", {"ids": [ids["final"], ids["tall"]]})])
        self.worker.asked[:] = []
        self.same("nothing to cut", canvas(piece("square")))
        self.assertEqual([one[2] for one in self.worker.asked], [{"ids": []}])


class WithoutMasksTest(Both):
    def test_a_host_without_a_model(self):
        self.start(Host())
        body = canvas(piece("wide", cut=True), piece("tall", cut=True, flip=True), width=512, height=384)
        self.assertFalse(self.same("bare cut", body)["cut"])
        self.same("bare whole", canvas(piece("square")))

    def test_a_host_whose_models_cannot_be_listed(self):
        self.start(Broken())
        self.assertFalse(self.same("broken list", canvas(piece("tall", cut=True)))["cut"])

    def test_a_model_that_finds_no_figure(self):
        self.start(Hollow())
        self.assertTrue(self.same("hollow", canvas(piece("tall", cut=True), piece("wide", x=300, cut=True, flip=True)))["cut"])

    def test_an_engine_that_does_not_answer(self):
        """Server-only: with no answer from /worker/figure the server lays every piece whole and
        says "cut" false, as the engine with no model does."""
        self.start()
        bare = web.Works(Host(), self.engine_folder, BASE["styles"])
        try:
            for label, how in (("down", "down"), ("wrong key", "key")):
                with self.subTest(label):
                    if how == "down":
                        self.worker.down = True
                    else:
                        self.worker.down, self.worker.key = False, "another"
                    body = canvas(piece("tall", cut=True), piece("wide", x=300, cut=True))
                    got = self.same(label, body, expected=bare.answer_collage(body))
                    self.assertFalse(got["cut"])
        finally:
            bare.library.close()

    def test_masks_that_cannot_be_read(self):
        """Server-only: a mask that is not base64 of a picture is left out, the piece goes on
        whole, and "cut" is the engine's "model": as the engine with a model that finds none."""
        self.start()
        self.worker.junk = True
        hollow = web.Works(Hollow(), self.engine_folder, BASE["styles"])
        try:
            body = canvas(piece("tall", cut=True), piece("wide", x=300, cut=True))
            self.assertTrue(self.same("junk masks", body, expected=hollow.answer_collage(body))["cut"])
        finally:
            hollow.library.close()


class WorkerFigureTest(unittest.TestCase):
    """Works.answer_worker_figure itself: what the server reads its masks from."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-figure-")
        self.folder = os.path.join(self.root, "engine")
        shutil.copytree(BASE["folder"], self.folder)
        self.works = None

    def tearDown(self):
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def answer(self, host, body):
        if self.works is not None:
            self.works.library.close()
        self.works = web.Works(host, self.folder, BASE["styles"])
        return self.works.answer_worker_figure(body)

    def test_with_a_model(self):
        ids = BASE["ids"]
        host = Masked()
        asked = [ids["tall"], ids["wide"], ids["final"], ids["gone"], "nope", "", 5, None, [ids["tall"]], {"id": ids["tall"]}, ids["tall"]]
        status, answer = self.answer(host, {"ids": asked})
        self.assertEqual(status, 200)
        self.assertEqual(answer["model"], True)
        # Each id as given, not its newest version: the server sends the newest itself. The gone,
        # unknown and non-text ones are left out; one given twice is there once.
        self.assertEqual(sorted(answer["masks"]), sorted([ids["tall"], ids["wide"], ids["final"]]))
        json.dumps(answer)
        for one in (ids["tall"], ids["final"]):
            data = base64.b64decode(answer["masks"][one])
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            with Image.open(io.BytesIO(data)) as mask:
                self.assertEqual(mask.mode, "L")
                image = self.works.library.open(one)
                wanted = Masked().figure_mask(image, "birefnet.safetensors").convert("L")
                self.assertEqual(mask.size, wanted.size)
                self.assertEqual(mask.size, (image.width // 2 + 1, image.height // 2 + 3), "the mask's own size, not the picture's")
                self.assertTrue((np.asarray(mask) == np.asarray(wanted)).all())
        self.assertEqual(set(host.used), {"birefnet.safetensors"})

    def test_ids_that_are_not_a_list(self):
        for body in ({}, {"ids": None}, {"ids": BASE["ids"]["tall"]}, {"ids": {"a": BASE["ids"]["tall"]}}, {"ids": 5}, {"ids": []}, [BASE["ids"]["tall"]], None, "x"):
            with self.subTest(body):
                self.assertEqual(self.answer(Masked(), body), (200, {"model": True, "masks": {}}))

    def test_without_a_model(self):
        for host in (Host(), Broken()):
            with self.subTest(type(host).__name__):
                host_used = []
                host.figure_mask = lambda image, model: host_used.append(model)
                self.assertEqual(self.answer(host, {"ids": [BASE["ids"]["tall"], BASE["ids"]["wide"]]}), (200, {"model": False, "masks": {}}))
                self.assertEqual(host_used, [], "no picture is read for nothing")

    def test_a_model_that_finds_nothing(self):
        self.assertEqual(self.answer(Hollow(), {"ids": [BASE["ids"]["tall"]]}), (200, {"model": True, "masks": {}}))

    def test_the_route_is_the_engines(self):
        works = self.works = web.Works(Host(), self.folder, BASE["styles"])
        found = [(method, path, kind) for method, path, kind, _ in web.routes(works, {})]
        self.assertIn(("POST", "/worker/figure", "json"), found)
        self.assertNotIn(("POST", "/collage", "json"), found)


if __name__ == "__main__":
    unittest.main()


class CharacterSheetTest(Both):
    """GET /character/views and POST /character/layout (character_sheet.rs): the views Change
    draws for a character sheet, and the collage that lays them side by side."""

    def call(self, path, body=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method="GET" if body is None else "POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, json.loads(answer.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def test_views_and_their_layout(self):
        self.start()
        ids = BASE["ids"]
        status, answer = self.call("/character/views")
        self.assertEqual(status, 200)
        self.assertEqual([one["key"] for one in answer["views"]], ["front", "three_quarter", "side", "back", "clothes"])
        self.assertEqual(answer["views"][0]["label"], "Front")
        self.assertIn("from behind", answer["views"][3]["words"])
        # "wide" is laid as its newest version (310 x 100), "tall" as it is (90 x 260): as tall as 1024
        # would make it too wide, so (2048 - 72) / (3.1 + 0.346) tall.
        status, made = self.call("/character/sheet", {"ids": [ids["wide"], ids["tall"]]})
        self.assertEqual(status, 200, made)
        tall = int((2048 - 72) / (310 / 100.0 + 90 / 260.0))
        picture = made["picture"]
        self.assertEqual((picture["height"], picture["params"]["collage"], picture["params"]["character_sheet"]), (int(round((tall + 48) / 8.0)) * 8, 2, 2))
        # The words and settings of the first view (its newest version), what was its own left out.
        self.assertEqual(picture["params"]["prompt"], "1girl, finished")
        self.assertNotIn("instruct", picture["params"])
        self.assertIn(picture["id"], [one["id"] for one in made["tray"]])
        pixels, _text, _mode, _thumb = self.files(self.server_folder, picture["id"])
        # The light canvas around the views, the first view where it was laid.
        self.assertEqual(tuple(pixels[2, 2]), (0xE6, 0xE6, 0xE6))
        self.assertNotEqual(tuple(pixels[24 + tall // 2, 30]), (0xE6, 0xE6, 0xE6))
        self.assertNotIn("palette", picture["params"])
        # With its colours: taller by their row, and they are kept.
        status, coloured = self.call("/character/sheet", {"ids": [ids["wide"], ids["tall"]], "palette": True})
        self.assertEqual(status, 200, coloured)
        colours = coloured["picture"]["params"]["palette"]
        self.assertTrue(1 <= len(colours) <= 5 and all(re.fullmatch("#[0-9a-f]{6}", one) for one in colours), colours)
        self.assertEqual(coloured["picture"]["height"] - picture["height"], 96)
        for body, wanted in [
            ({"ids": [ids["wide"]]}, (400, {"error": "A character sheet lays out 2 to 6 views."})),
            ({"ids": []}, (400, {"error": "A character sheet lays out 2 to 6 views."})),
            ({}, (400, {"error": "A character sheet lays out 2 to 6 views."})),
            ({"ids": [ids["wide"], "nothing"]}, (404, {"error": "A view of the sheet is not in the library any more."})),
            ({"ids": [ids["wide"], ids["final"]]}, (404, {"error": "A view of the sheet is not in the library any more."})),
            ({"ids": [ids["wide"], ids["gone"]]}, (404, {"error": "A view of the sheet is not in the library any more."})),
        ]:
            self.assertEqual(self.call("/character/sheet", body), wanted, body)
