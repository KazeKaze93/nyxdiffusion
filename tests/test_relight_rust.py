"""Light, a tool of Fix (app/server/src/relight.rs; relight_preview, relight_keep and
relight_words in lib.rs): the picture lit anew from a side by its depth read as a relief, with no
model; the words that let an edit model finish it.

Held: the depth map is worked out once by the engine and kept beside the picture; the preview is
a small PNG and keeps nothing; Keep makes a new version of the tray picture at full size (alpha
kept) with the light in its params. A surface facing the viewer keeps its brightness under a white
light; a coloured one tints it. Every refusal says why in plain words and keeps nothing.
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

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import test_frame_rust as frame_base  # noqa: E402
import test_warp_rust as warp_base  # noqa: E402
from test_depth_rust import DepthEngine  # noqa: E402
from test_frame_rust import BASE, KEY  # noqa: E402
from test_host_facts import Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port  # noqa: E402

from nyxdiffusion import web  # noqa: E402

NO_DEPTH = "The depth of this picture is not worked out: there is no depth reader on this computer. Use a gradient instead."
WHITE = {"colour": "#ffffff"}


def setUpModule():
    frame_base.setUpModule()


def tearDownModule():
    frame_base.tearDownModule()


def png(data):
    with Image.open(io.BytesIO(data)) as image:
        image.load()
        return image.copy()


class LightTest(unittest.TestCase):
    # Warp's ask and readers; an engine that works out depth maps (Works.answer_worker_depth).
    ask = warp_base.WarpTest.ask
    images = warp_base.WarpTest.images
    kept = warp_base.WarpTest.kept

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-light-")
        self.folder = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.folder)
        self.engine_folder = os.path.join(self.root, "engine")
        shutil.copytree(BASE["folder"], self.engine_folder)
        self.host = Host()
        self.works = web.Works(self.host, self.engine_folder, BASE["styles"])
        self.worker = DepthEngine(self.works, KEY)
        threading.Thread(target=self.worker.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.worker.server_address[1]),
                                         "--data", self.folder, "--code", REPO, "--styles", BASE["styles"]],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def tearDown(self):
        self.process.kill()
        self.process.wait()
        self.worker.shutdown()
        self.worker.server_close()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def light(self, path, name, light, source=None):
        picture = BASE["ids"][name]
        return self.ask(path, {"id": picture, "source": source or picture, "light": light})

    def refused(self, path, name, light, source=None):
        status, _, body = self.light(path, name, light, source)
        return status, json.loads(body)

    def preview(self, name, light, source=None):
        status, kind, data = self.light("/relight/preview", name, light, source)
        self.assertEqual((status, kind), (200, "image/png"), data[:200])
        return np.asarray(png(data).convert("RGB")).astype(int)

    def map_file(self, name):
        return os.path.join(self.folder, "images", BASE["ids"][name] + ".depth.png")

    # ------------------------------------------------------------ preview

    def test_preview_keeps_nothing_but_the_depth_map(self):
        before = self.images()
        self.assertFalse(os.path.exists(self.map_file("smooth")))
        got = self.preview("smooth", {"from": 180})
        self.assertEqual(got.shape, (300, 400, 3))  # under 640: its own size
        # The depth map is kept beside the picture, worked out once.
        self.assertTrue(os.path.exists(self.map_file("smooth")))
        self.assertEqual(sorted(set(self.images()) - set(before)), [BASE["ids"]["smooth"] + ".depth.png"])
        stamp = os.path.getmtime(self.map_file("smooth"))
        self.preview("smooth", {"from": 0})
        self.assertEqual(os.path.getmtime(self.map_file("smooth")), stamp)

    def test_a_flat_picture_under_a_white_light_is_as_it_was(self):
        flat = BASE["arrays"]["flat"].astype(int)
        for light in (WHITE, dict(WHITE, **{"from": 0}), dict(WHITE, height=5, strength=100, ambient=0, relief=100)):
            self.assertEqual(np.abs(self.preview("flat", light) - flat).max(), 0, light)
        # A warm light: red as it was, blue lowered by the colour's share, never brighter.
        warm = self.preview("flat", {"colour": "#ff8000", "ambient": 0})
        self.assertEqual(warm[100, 150].tolist(), [90, 45, 0])
        mixed = self.preview("flat", {"colour": "#ff8000", "ambient": 50, "strength": 50})
        # The light around keeps half its own colour: facing = 0.5 + 0.75 sin 35° = 0.930;
        # green (0.5 + 0.430 × 128/255) / 0.930 = 0.770, blue 0.5 / 0.930 = 0.538.
        self.assertEqual(mixed[100, 150].tolist(), [90, 69, 48])

    def test_the_side_of_the_light_matters_and_no_relief_changes_nothing(self):
        smooth = BASE["arrays"]["smooth"].astype(int)
        left = self.preview("smooth", dict(WHITE, **{"from": 180, "relief": 100}))
        right = self.preview("smooth", dict(WHITE, **{"from": 0, "relief": 100}))
        above = self.preview("smooth", dict(WHITE, **{"from": 90, "relief": 100}))
        self.assertGreater(np.abs(left - right).mean(), 3)
        self.assertGreater(np.abs(left - above).mean(), 3)
        # What the light on the left brightens, the light on the right darkens.
        lighter = (left - smooth).sum(axis=2) > 6
        self.assertGreater(lighter.sum(), 1000)
        self.assertLess((right - smooth).sum(axis=2)[lighter].mean(), 0)
        self.assertEqual(np.abs(self.preview("smooth", dict(WHITE, relief=0)) - smooth).max(), 0)
        # A light straight in front lights every slope less than one from the side.
        front = self.preview("smooth", dict(WHITE, height=90, relief=100))
        self.assertLess(np.abs(front - smooth).mean(), np.abs(left - smooth).mean())

    # ------------------------------------------------------------ keep

    def test_keep_makes_a_new_version_with_the_light(self):
        light = {"from": 200, "height": 20, "colour": "#9FC4FF", "strength": 80, "ambient": 35, "relief": 60}
        status, _, body = self.light("/relight/keep", "smooth", light)
        self.assertEqual(status, 200, body)
        answer = json.loads(body)
        record = answer["picture"]
        self.assertEqual((record["kind"], record["parent"]), ("final", BASE["ids"]["smooth"]))
        self.assertEqual(record["params"]["fixed"], "relight")
        self.assertEqual(record["params"]["prompt"], "a lighthouse")
        self.assertEqual(record["params"]["relight"], {"from": BASE["ids"]["smooth"], "light": {
            "from": 200.0, "height": 20.0, "colour": "#9fc4ff", "strength": 80.0, "ambient": 35.0, "relief": 60.0}})
        self.assertIn(record["id"], [entry.get("final") for entry in answer["tray"]])
        got = np.asarray(self.kept(record).convert("RGB")).astype(int)
        self.assertEqual(got.shape, (300, 400, 3))
        # As the preview showed it (both at the picture's size).
        self.assertLessEqual(np.abs(got - self.preview("smooth", light)).max(), 1)
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as image:
            self.assertIn("a lighthouse on a rock", image.info.get("parameters", ""))
        # What the page leaves out is the light it starts with.
        status, _, body = self.light("/relight/keep", "flat", None)
        self.assertEqual(status, 200, body)
        self.assertEqual(json.loads(body)["picture"]["params"]["relight"]["light"],
                         {"from": 135.0, "height": 35.0, "colour": "#ffd6a0", "strength": 60.0, "ambient": 50.0, "relief": 50.0})

    def test_keep_from_a_newer_version_and_with_alpha(self):
        status, _, body = self.light("/relight/keep", "wide", dict(WHITE, relief=0), source=BASE["ids"]["final"])
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        self.assertEqual(record["params"]["relight"]["from"], BASE["ids"]["final"])
        got = np.asarray(self.kept(record).convert("RGB")).astype(int)
        self.assertEqual(np.abs(got - BASE["arrays"]["wide"][::-1].astype(int)).max(), 0)
        status, _, body = self.light("/relight/keep", "alpha", WHITE)
        self.assertEqual(status, 200, body)
        kept = self.kept(json.loads(body)["picture"])
        self.assertEqual(kept.mode, "RGBA")
        with Image.open(os.path.join(self.folder, "images", BASE["ids"]["alpha"] + ".png")) as image:
            self.assertEqual(np.asarray(kept)[..., 3].tolist(), np.asarray(image.convert("RGBA"))[..., 3].tolist())

    def test_two_lights_kept_and_lit_from_both_sides(self):
        smooth = BASE["arrays"]["smooth"].astype(int)
        left = dict(WHITE, **{"from": 180, "relief": 100})
        both = self.preview("smooth", dict(left, more=[{"from": 0, "height": 35, "colour": "#ffffff", "strength": 60}]))
        alone = self.preview("smooth", left)
        # What the light on the left leaves dark, the second light brightens.
        darker = (alone - smooth).sum(axis=2) < -6
        self.assertGreater(darker.sum(), 500)
        self.assertGreater((both - alone).sum(axis=2)[darker].mean(), 6)
        light = dict(left, more=[{"from": 10, "height": 20, "colour": "#9FC4FF", "strength": 40}])
        status, _, body = self.light("/relight/keep", "smooth", light)
        self.assertEqual(status, 200, body)
        self.assertEqual(json.loads(body)["picture"]["params"]["relight"]["light"]["more"],
                         [{"from": 10.0, "height": 20.0, "colour": "#9fc4ff", "strength": 40.0}])
        for more, why in [([{}, {}, {}], "Light takes at most three lights."), ([5], "Each other light is a set of numbers."),
                          ([{"strength": 101}], "The light's strength is 0 to 100.")]:
            status, _, body = self.light("/relight/preview", "smooth", dict(left, more=more))
            self.assertEqual((status, json.loads(body)), (400, {"error": why}))

    def test_a_painted_light(self):
        smooth = BASE["arrays"]["smooth"].astype(int)
        stroke = {"points": [[0.2, 0.5], [0.8, 0.5]], "size": 0.08, "colour": "#FF8000"}
        light = dict(WHITE, relief=0, painted=[stroke])
        got = self.preview("smooth", light)
        plain = self.preview("smooth", dict(WHITE, relief=0))
        h, w = got.shape[:2]
        # Brighter along the stroke, more in red than in blue; as it was far from it.
        along = (got - plain)[h // 2, w // 2]
        self.assertGreater(along[0], 30)
        self.assertGreater(along[0], along[2])
        self.assertEqual(np.abs((got - plain)[2, 2]).max(), 0)
        # Kept: the strokes with the light.
        status, _, body = self.light("/relight/keep", "smooth", light)
        self.assertEqual(status, 200, body)
        kept = json.loads(body)["picture"]["params"]["relight"]["light"]
        self.assertEqual(kept["painted"], [{"points": [[0.2, 0.5], [0.8, 0.5]], "size": 0.08, "colour": "#ff8000"}])
        status, _, body = self.light("/relight/keep", "smooth", dict(WHITE, relief=0))
        self.assertNotIn("painted", json.loads(body)["picture"]["params"]["relight"]["light"])
        # Refused as the server refuses it.
        for painted, why in [("x", "The painted light is a list of strokes."),
                             ([{"points": [[2, 0]], "size": 0.1, "colour": "#ffffff"}],
                              "A stroke of painted light is points from 0 to 1, a size of 0.01 to 0.5 and a colour.")]:
            status, _, body = self.light("/relight/preview", "smooth", dict(WHITE, painted=painted))
            self.assertEqual((status, json.loads(body)), (400, {"error": why}))
        # The words.
        status, _, body = self.ask("/relight/words", {"light": dict(WHITE, painted=[stroke])})
        self.assertIn("Some places glow brighter in an orange light, as painted.", json.loads(body)["words"])
        self.assertTrue(json.loads(body)["short"].endswith(", orange glow"))
        # The map for IC-Light: the engine's only, at the size asked; the engine reads it.
        status, _, body = self.ask("/worker/relight/painted", {"light": {"painted": [stroke]}, "width": 64, "height": 32})
        self.assertNotEqual(status, 200)
        from nyxdiffusion import jobs as jobs_module
        queue = jobs_module.ServerQueue("http://127.0.0.1:%d" % self.port, KEY, lambda job: None)
        answer = queue.ask("POST", "/worker/relight/painted", {"light": {"painted": [stroke]}, "width": 64, "height": 32})
        with Image.open(io.BytesIO(base64.b64decode(answer["map"]))) as opened:
            seen = np.asarray(opened.convert("RGB")).astype(int)
        self.assertEqual(seen.shape, (32, 64, 3))
        self.assertGreater(seen[16, 32, 0], 200)
        self.assertEqual(seen[0, 0].tolist(), [0, 0, 0])
        with self.assertRaises(urllib.error.HTTPError):
            queue.ask("POST", "/worker/relight/painted", {"light": {"painted": [stroke]}, "width": 0, "height": 32})
        # The engine's own ask, at most 1024 a side; on its own (no server) none.
        works_queue, self.works.queue = self.works.queue, queue
        try:
            made = self.works._painted_map({"painted": [stroke]}, (4000, 2000))
        finally:
            self.works.queue = works_queue
        self.assertEqual(made.size, (1024, 512))
        self.assertIsNone(self.works._painted_map({"painted": [stroke]}, (40, 20)))

    # ------------------------------------------------------------ words

    def test_words(self):
        status, _, body = self.ask("/relight/words", {"light": {"from": 0, "height": 10, "colour": "#ffffff", "strength": 90}})
        self.assertEqual((status, json.loads(body)), (200, {"words": "Make the lighting look natural and believable, as it is lit now: "
                                                            "a strong, white light coming from the right, low, with long shadows. Keep everything else as it is.",
                                                            "short": "strong, white light coming from the right, low, with long shadows"}))
        status, _, body = self.ask("/relight/words", {})
        self.assertEqual(json.loads(body)["words"], "Make the lighting look natural and believable, as it is lit now: "
                                                    "a pale orange light coming from the upper left. Keep everything else as it is.")
        status, _, body = self.ask("/relight/words", {"light": {"from": 400}})
        self.assertEqual((status, json.loads(body)), (400, {"error": "The light comes from 0 to 360 degrees."}))
        self.assertEqual(self.ask("/relight/words", b"not json")[0], 200)  # nothing readable: the light it starts with
        status, _, body = self.ask("/relight/words", {"light": {"from": 180, "ambient": 10, "more": [{"from": 0, "colour": "#9fc4ff"}]}})
        self.assertEqual((status, json.loads(body)), (200, {
            "words": "Make the lighting look natural and believable, as it is lit now: a pale orange light coming from the left and "
                     "a pale blue light coming from the right. The rest of the picture is dark. Keep everything else as it is.",
            "short": "pale orange light coming from the left, pale blue light coming from the right, dark shadows"}))

    # ------------------------------------------------------------ refusals

    def test_refusals(self):
        before = self.images()
        refusals = [
            ("all", "The light is a set of numbers."),
            ([1, 2], "The light is a set of numbers."),
            ({"from": -1}, "The light comes from 0 to 360 degrees."),
            ({"from": "90"}, "The light comes from 0 to 360 degrees."),
            ({"height": 4}, "The light stands 5 to 90 degrees high."),
            ({"height": 91}, "The light stands 5 to 90 degrees high."),
            ({"colour": "red"}, "The light's colour is written #rrggbb."),
            ({"colour": "#12345"}, "The light's colour is written #rrggbb."),
            ({"strength": 100.5}, "The light's strength is 0 to 100."),
            ({"ambient": -1}, "The light around is 0 to 100."),
            ({"relief": None}, "The relief is 0 to 100."),
        ]
        for light, said in refusals:
            for path in ("/relight/preview", "/relight/keep"):
                self.assertEqual(self.refused(path, "smooth", light), (400, {"error": said}), (path, light))
        self.assertEqual(self.ask("/relight/keep", {"id": "0" * 32, "source": "0" * 32})[0], 404)
        status, _, body = self.ask("/relight/keep", {"id": BASE["ids"]["smooth"], "source": BASE["ids"]["tall"]})
        self.assertEqual((status, json.loads(body)), (400, {"error": "That version is not of this picture."}))
        self.assertEqual(self.ask("/relight/keep", {"id": BASE["ids"]["page"], "source": BASE["ids"]["page"]})[0], 400)
        self.assertEqual(self.ask("/relight/preview", b"not json")[0], 404)
        # A refusal of the light is said before the depth is asked for: no map was made.
        self.assertEqual(self.images(), before)

    def test_no_depth_reader(self):
        self.host.depth_readers = lambda: []
        for path in ("/relight/preview", "/relight/keep"):
            self.assertEqual(self.refused(path, "smooth", WHITE), (400, {"error": NO_DEPTH}))
        self.assertFalse(os.path.exists(self.map_file("smooth")))

    def test_a_kept_depth_map_that_cannot_be_read(self):
        # The map beside the picture is broken: it is not worked out again, and the light refused.
        with open(self.map_file("smooth"), "wb") as handle:
            handle.write(b"not a picture")
        for path in ("/relight/preview", "/relight/keep"):
            self.assertEqual(self.refused(path, "smooth", WHITE), (400, {"error": NO_DEPTH}))


if __name__ == "__main__":
    unittest.main()
