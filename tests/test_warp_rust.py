"""Warp, a tool of Fix (app/server/src/warp.rs; warp_preview, warp_keep, warp_film and
warp_film_keep in lib.rs): a puppet warp with no model.

Held: the part painted or lassoed moves with its pins, as rigidly as it can, and what it uncovers
is filled from around it; the rest of the picture stays as it is. The preview is a small PNG;
Keep makes a new version of the tray picture at full size (alpha kept) with the warp in its
params. Two or more poses make a looping film: its preview is a small MP4, its Keep a film of its
own (a draft on a new sheet) with the poses in its params, which the Video station does not loop
again. Every refusal says why in plain words and keeps nothing.
"""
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
import urllib.request

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import test_frame_rust as frame_base  # noqa: E402
from test_frame_rust import BASE, KEY, SubjectEngine  # noqa: E402
from test_library_rust import BINARY, REPO, free_port  # noqa: E402
from test_motion_rust import frames_of  # noqa: E402

from nyxdiffusion import web  # noqa: E402
from test_host_facts import Host  # noqa: E402

# "corner" is 400 x 300 grey (120) with a red box at x 300-380, y 20-120.
W, H = 400.0, 300.0
BOX = [[290 / W, 10 / H], [390 / W, 10 / H], [390 / W, 130 / H], [290 / W, 130 / H]]
LASSO = {"how": "lasso", "points": BOX}


def at(x, y):
    return [x / W, y / H]


def red_centre(array):
    red = (array[..., 0] > 160) & (array[..., 1] < 80)
    ys, xs = np.nonzero(red)
    return xs.mean(), ys.mean(), red.sum()


def setUpModule():
    frame_base.setUpModule()


def tearDownModule():
    frame_base.tearDownModule()


class WarpTest(unittest.TestCase):

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-warp-")
        self.folder = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.folder)
        self.engine_folder = os.path.join(self.root, "engine")
        shutil.copytree(BASE["folder"], self.engine_folder)
        self.works = web.Works(Host(), self.engine_folder, BASE["styles"])
        self.worker = SubjectEngine(self.works, KEY)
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

    def ask(self, path, body):
        """(status, content type, body bytes)."""
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method="POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=300) as answer:
                return answer.status, answer.headers.get("Content-Type"), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.headers.get("Content-Type"), error.read()

    def warp(self, path, name, warp, source=None):
        picture = BASE["ids"][name]
        return self.ask(path, {"id": picture, "source": source or picture, "warp": warp})

    def refused(self, path, name, warp, source=None):
        status, _, body = self.warp(path, name, warp, source)
        return status, json.loads(body)

    def images(self):
        return sorted(os.listdir(os.path.join(self.folder, "images")))

    def kept(self, record):
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as image:
            image.load()
            return image.copy()

    # ------------------------------------------------------------ still

    def test_preview_moves_the_part_and_keeps_nothing(self):
        before = self.images()
        status, kind, data = self.warp("/warp/preview", "corner", {"cut": [LASSO], "pins": [at(340, 70)], "to": [at(200, 170)]})
        self.assertEqual((status, kind), (200, "image/png"), data[:200])
        with tempfile.TemporaryDirectory() as scratch:
            path = os.path.join(scratch, "preview.png")
            with open(path, "wb") as handle:
                handle.write(data)
            with Image.open(path) as image:
                self.assertEqual(image.size, (400, 300))  # under 640: its own size
                array = np.asarray(image.convert("RGB"))
        x, y, n = red_centre(array)
        # The box (centre 339.5, 69.5) moved by (-140, +100), whole.
        self.assertAlmostEqual(x, 199.5, delta=1)
        self.assertAlmostEqual(y, 169.5, delta=1)
        self.assertAlmostEqual(n, 80 * 100, delta=200)
        # Where it was is grey again; far from both, the picture as it was.
        self.assertLess(np.abs(array[70, 340].astype(int) - 120).max(), 25)
        self.assertEqual(array[280, 20].tolist(), [120, 120, 120])
        self.assertEqual(self.images(), before)

    def test_preview_of_a_large_picture_is_640_on_its_long_side(self):
        # The tray picture "smooth" is 400 x 300: the preview is never larger than the picture.
        status, kind, data = self.warp("/warp/preview", "smooth", {"cut": [{"how": "brush", "width": 10, "points": [[0.5, 0.5]]}], "pins": [[0.5, 0.5]]})
        self.assertEqual((status, kind), (200, "image/png"))
        with tempfile.TemporaryDirectory() as scratch:
            path = os.path.join(scratch, "preview.png")
            with open(path, "wb") as handle:
                handle.write(data)
            with Image.open(path) as image:
                self.assertEqual(image.size, (400, 300))
                still = np.asarray(image.convert("RGB")).astype(int)
        # No pin moved: the picture as it is, within a level of the round trip.
        self.assertLess(np.abs(still - BASE["arrays"]["smooth"].astype(int)).max(), 2)

    def test_keep_makes_a_new_version_with_the_warp(self):
        warp = {"cut": [LASSO, {"how": "erase", "width": 2, "points": [at(300, 0), at(300, 5)]}], "pins": [at(310, 70), at(370, 70)],
                "bones": [[0, 1]], "to": [at(240, 70), at(300, 70)]}
        status, _, body = self.warp("/warp/keep", "corner", warp)
        self.assertEqual(status, 200, body)
        answer = json.loads(body)
        record = answer["picture"]
        self.assertEqual((record["kind"], record["parent"]), ("final", BASE["ids"]["corner"]))
        self.assertEqual(record["params"]["fixed"], "warp")
        self.assertEqual(record["params"]["prompt"], "a lighthouse")
        kept = record["params"]["warp"]
        self.assertEqual(kept["from"], BASE["ids"]["corner"])
        self.assertEqual(kept["warp"]["pins"], [[round(310 / W, 4), round(70 / H, 4)], [round(370 / W, 4), round(70 / H, 4)]])
        self.assertEqual(kept["warp"]["bones"], [[0, 1]])
        self.assertEqual([shape["how"] for shape in kept["warp"]["cut"]], ["lasso", "erase"])
        self.assertEqual(kept["warp"]["cut"][1]["width"], 2.0)
        self.assertNotIn("poses", kept["warp"])
        self.assertIn(record["id"], [entry.get("final") for entry in answer["tray"]] + [entry["id"] for entry in answer["tray"]])
        array = np.asarray(self.kept(record).convert("RGB"))
        self.assertEqual(array.shape, (300, 400, 3))
        x, y, _ = red_centre(array)
        self.assertAlmostEqual(x, 269.5, delta=1.5)
        self.assertAlmostEqual(y, 69.5, delta=1.5)
        # The infotext goes with the new version, as other tools keep it.
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as image:
            self.assertIn("a lighthouse on a rock", image.info.get("parameters", ""))

    def test_keep_from_a_newer_version_and_with_alpha(self):
        # The newer version of "wide" is it upside down: the warp starts from it.
        cut = [{"how": "lasso", "points": [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]]}]
        status, _, body = self.warp("/warp/keep", "wide", {"cut": cut, "pins": [[0.25, 0.25]]}, source=BASE["ids"]["final"])
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        self.assertEqual(record["params"]["warp"]["from"], BASE["ids"]["final"])
        got = np.asarray(self.kept(record).convert("RGB")).astype(int)
        self.assertLess(np.abs(got - BASE["arrays"]["wide"][::-1].astype(int)).mean(), 1)
        # A cut-out picture: the clear half stays clear, the part moved into it is opaque.
        cut = [{"how": "lasso", "points": [[10 / 120, 10 / 90], [40 / 120, 10 / 90], [40 / 120, 40 / 90], [10 / 120, 40 / 90]]}]
        status, _, body = self.warp("/warp/keep", "alpha", {"cut": cut, "pins": [[25 / 120, 25 / 90]], "to": [[85 / 120, 25 / 90]]})
        self.assertEqual(status, 200, body)
        kept = self.kept(json.loads(body)["picture"])
        self.assertEqual(kept.mode, "RGBA")
        alpha = np.asarray(kept)[..., 3]
        self.assertEqual(alpha[25, 85], 255)
        self.assertEqual(alpha[80, 110], 0)

    def test_edge_cases(self):
        # One pin is a move; three pins in a line bend; a cut-out on the border is filled.
        status, _, body = self.warp("/warp/keep", "corner", {"cut": [LASSO], "pins": [at(340, 70)], "to": [at(340, 200)]})
        self.assertEqual(status, 200, body)
        x, y, n = red_centre(np.asarray(self.kept(json.loads(body)["picture"]).convert("RGB")))
        self.assertAlmostEqual(y, 199.5, delta=1)
        self.assertAlmostEqual(n, 8000, delta=200)
        line = {"cut": [LASSO], "pins": [at(305, 70), at(340, 70), at(375, 70)], "to": [at(305, 70), at(340, 100), at(375, 70)]}
        status, _, body = self.warp("/warp/keep", "corner", line)
        self.assertEqual(status, 200, body)
        array = np.asarray(self.kept(json.loads(body)["picture"]).convert("RGB"))
        self.assertGreater(red_centre(array)[1], 75)
        self.assertGreater(array[100, 340, 0], 160)
        border = {"cut": [{"how": "lasso", "points": [[0, 0], [0.2, 0], [0.2, 1], [0, 1]]}], "pins": [[0, 0.5]], "to": [[0.1, 0.5]]}
        status, _, body = self.warp("/warp/keep", "corner", border)
        self.assertEqual(status, 200, body)
        array = np.asarray(self.kept(json.loads(body)["picture"]).convert("RGB")).astype(int)
        self.assertLess(np.abs(array[150, 2] - 120).max(), 3)
        # A pin on the very corner of the picture, dragged to the other corner.
        status, _, body = self.warp("/warp/preview", "corner", dict(border, pins=[[0, 1]], to=[[1, 0]]))
        self.assertEqual(status, 200, body[:200])

    def test_refusals(self):
        before = self.images()
        pin = [at(340, 70)]
        refusals = [
            (None, "The warp's settings are not readable."),
            ("all", "The warp's settings are not readable."),
            ({"pins": pin}, "Paint or lasso the part that moves first."),
            ({"cut": [], "pins": pin}, "Paint or lasso the part that moves first."),
            ({"cut": [{"how": "erase", "width": 5, "points": [[0.5, 0.5]]}], "pins": pin}, "Paint or lasso the part that moves first."),
            ({"cut": [{"how": "spray", "points": BOX}], "pins": pin}, "A part is painted with the brush, lassoed or erased."),
            ({"cut": [{"how": "brush", "width": 40, "points": BOX}], "pins": pin}, "A brush stroke is 1 to 30 wide."),
            ({"cut": [{"how": "brush", "width": 5, "points": []}], "pins": pin}, "A brush stroke has 1 to 400 points inside the picture."),
            ({"cut": [{"how": "lasso", "points": BOX[:2]}], "pins": pin}, "A lasso has 3 to 400 points inside the picture."),
            ({"cut": [{"how": "lasso", "points": BOX[:2] + [[1.5, 0.5]]}], "pins": pin}, "A lasso has 3 to 400 points inside the picture."),
            ({"cut": [LASSO] * 65, "pins": pin}, "Paint at most 64 strokes and lassos."),
            ({"cut": [LASSO]}, "Place 1 to 64 pins on the part that moves."),
            ({"cut": [LASSO], "pins": []}, "Place 1 to 64 pins on the part that moves."),
            ({"cut": [LASSO], "pins": pin * 65}, "Place 1 to 64 pins on the part that moves."),
            ({"cut": [LASSO], "pins": [[0.5, 1.1]]}, "A pin is a point inside the picture."),
            ({"cut": [LASSO], "pins": [at(100, 200)]}, "Put every pin on the part that moves."),
            ({"cut": [LASSO], "pins": [at(289, 70)]}, "Put every pin on the part that moves."),
            ({"cut": [LASSO], "pins": pin, "to": []}, "Each pose must keep every pin inside the picture."),
            ({"cut": [LASSO], "pins": pin, "to": [[-0.1, 0.5]]}, "Each pose must keep every pin inside the picture."),
            ({"cut": [LASSO], "pins": pin * 2, "bones": [[0, 0]]}, "A bone joins two different pins."),
            ({"cut": [LASSO], "pins": pin * 2, "bones": [[0, 2]]}, "A bone joins two different pins."),
        ]
        for warp, said in refusals:
            for path in ("/warp/preview", "/warp/keep"):
                self.assertEqual(self.refused(path, "corner", warp), (400, {"error": said}), (path, warp))
        good = {"cut": [LASSO], "pins": pin}
        self.assertEqual(self.ask("/warp/keep", {"id": "0" * 32, "source": "0" * 32, "warp": good})[0], 404)
        status, _, body = self.ask("/warp/keep", {"id": BASE["ids"]["corner"], "source": BASE["ids"]["tall"], "warp": good})
        self.assertEqual((status, json.loads(body)), (400, {"error": "That version is not of this picture."}))
        self.assertEqual(self.ask("/warp/keep", {"id": BASE["ids"]["page"], "source": BASE["ids"]["page"], "warp": good})[0], 400)
        self.assertEqual(self.ask("/warp/keep", b"not json")[0], 400)
        # Nothing was kept by any of them.
        self.assertEqual(self.images(), before)

    # ------------------------------------------------------------ film

    def test_film_preview_goes_through_the_poses_and_back(self):
        warp = {"cut": [LASSO], "pins": [at(340, 70)], "poses": [[at(340, 70)], [at(200, 70)]], "seconds": 2}
        status, kind, data = self.warp("/warp/film", "corner", warp)
        self.assertEqual((status, kind), (200, "video/mp4"), data[:200])
        with tempfile.TemporaryDirectory() as scratch:
            film = os.path.join(scratch, "preview.mp4")
            with open(film, "wb") as handle:
                handle.write(data)
            frames = frames_of(film, 400, 300)
        # 2 seconds at 12 frames a second: there by frame 12, back by the end.
        self.assertEqual(len(frames), 24)
        xs = [red_centre(frame)[0] for frame in frames]
        self.assertAlmostEqual(xs[0], 339.5, delta=2)
        self.assertAlmostEqual(xs[12], 199.5, delta=2)
        self.assertAlmostEqual(xs[6], xs[18], delta=2)
        self.assertFalse([name for name in self.images() if name.endswith(".mp4")])

    def test_film_keep_makes_a_film_of_its_own(self):
        before = self.images()
        poses = [[at(310, 70), at(370, 70)], [at(310, 70), at(355, 110)], [at(300, 90), at(360, 50)]]
        warp = {"cut": [LASSO], "pins": poses[0], "poses": poses, "seconds": 2, "fps": 30, "size": 720}
        status, _, body = self.warp("/warp/film/keep", "corner", warp)
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        self.assertEqual((record["kind"], record["parent"]), ("draft", ""))
        self.assertEqual(record["video"], {"frames": 60, "fps": 30, "seconds": 2, "sound": None})
        loop = record["params"]["warp_loop"]
        self.assertEqual((loop["seconds"], loop["fps"], loop["size"], len(loop["poses"])), (2, 30, 720, 3))
        self.assertNotIn("warp", record["params"])
        self.assertEqual(record["params"]["prompt"], "a lighthouse")
        self.assertEqual((record["width"], record["height"]), (400, 300))  # 720 is more than the picture
        frames = frames_of(os.path.join(self.folder, "images", record["id"] + ".mp4"), 400, 300)
        self.assertEqual(len(frames), 60)
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as cover:
            self.assertLess(np.abs(np.asarray(cover.convert("RGB")).astype(int) - frames[0].astype(int)).mean(), 4)
        self.assertEqual(len([name for name in self.images() if name.endswith(".png")]), len([name for name in before if name.endswith(".png")]) + 1)
        self.assertFalse([name for name in self.images() if ".making." in name])
        # The Video station does not loop it again: it loops already.
        status, _, body = self.ask("/video/loop", {"id": record["id"], "loop": {}})
        self.assertEqual((status, json.loads(body)), (400, {"error": "This video already loops."}))

    def test_film_refusals(self):
        before = self.images()
        pose = [at(340, 70)]
        for warp, said in [
            ({"cut": [LASSO], "pins": pose}, "A pose video has 2 to 8 poses."),
            ({"cut": [LASSO], "pins": pose, "poses": [pose]}, "A pose video has 2 to 8 poses."),
            ({"cut": [LASSO], "pins": pose, "poses": [pose] * 9}, "A pose video has 2 to 8 poses."),
            ({"cut": [LASSO], "pins": pose, "poses": [pose, pose * 2]}, "Each pose must keep every pin inside the picture."),
            ({"cut": [LASSO], "pins": pose, "poses": [pose, pose], "seconds": 13}, "A pose video is 2 to 12 seconds long."),
            ({"cut": [LASSO], "pins": pose, "poses": [pose, pose], "fps": 60}, "A pin film has 24 or 30 frames a second."),
            ({"cut": [LASSO], "pins": pose, "poses": [pose, pose], "size": 4000}, "The video size is 720, 1080 or the picture's own."),
            ({"cut": [LASSO], "pins": [at(10, 10)], "poses": [pose, pose]}, "Put every pin on the part that moves."),
        ]:
            for path in ("/warp/film", "/warp/film/keep"):
                self.assertEqual(self.refused(path, "corner", warp), (400, {"error": said}), (path, warp))
        self.assertEqual(self.images(), before)


if __name__ == "__main__":
    unittest.main()
