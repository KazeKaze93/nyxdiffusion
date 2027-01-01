"""Frame, a tool of Fix (app/server/src/frame.rs, frame_keep and frame_fit in lib.rs), and the
engine's side of it: the subject's box the server asks for (Works.answer_worker_subject, POST
/worker/subject).

Held: each part of a frame alone and all together, to the pixel where pixels are only copied
(flips, quarter turns, crops) and against Pillow's own bicubic turn where they are sampled; alpha
going the same way; what the new version records; every refusal; fitting a ratio on the subject
the engine finds (a body, the figure, a face widened), moved with the frame, and on saliency
when there is no engine or nothing is found.
"""
import io
import json
import math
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
from unittest import mock

import numpy as np
from PIL import Image, ImageOps

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, PACK, REPO, free_port, setUpModule as build_server  # noqa: E402
from test_host_facts import Engine, Handler, Host  # noqa: E402

from nyxdiffusion import detail, web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "k" * 32
BASE = {}
WORDS = "a lighthouse on a rock\nSteps: 20, Seed: 7"


def gradient(width, height):
    yy, xx = np.mgrid[0:height, 0:width]
    return np.dstack([xx * 255 // max(1, width - 1), yy * 255 // max(1, height - 1), ((xx * 3 + yy * 5) % 256)]).astype(np.uint8)


def smooth(width, height):
    """A picture with no hard edges, where two good bicubic turns agree closely."""
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float64)
    r = 128 + 100 * np.sin(xx / 23.0) * np.cos(yy / 31.0)
    g = 128 + 100 * np.cos((xx + yy) / 40.0)
    b = 64 + 0.5 * xx % 128
    return np.dstack([r, g, b]).clip(0, 255).astype(np.uint8)


def spot(width, height, box):
    """Grey, with a red rectangle at box (x0, y0, x1, y1)."""
    a = np.full((height, width, 3), 120, np.uint8)
    x0, y0, x1, y1 = box
    a[y0:y1, x0:x1] = (230, 30, 30)
    return a


SPECS = {
    "wide": lambda: gradient(300, 200), "tall": lambda: gradient(150, 260), "smooth": lambda: smooth(400, 300),
    "small": lambda: gradient(40, 30), "corner": lambda: spot(400, 300, (300, 20, 380, 120)), "flat": lambda: np.full((200, 300, 3), 90, np.uint8),
}


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-frame-base-")
    folder, styles = os.path.join(root, "library"), os.path.join(root, "styles")
    os.makedirs(styles)
    with io.open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
        handle.write(PACK)
    library = Library(folder)
    ids, arrays = {}, {}
    for n, (name, make) in enumerate(SPECS.items()):
        array = make()
        arrays[name] = array
        params = {"prompt": "a lighthouse", "seed": 7, "width": array.shape[1], "height": array.shape[0], "steps": 20}
        record = library.add(Image.fromarray(array), params, "%032x" % (n + 1), infotext=WORDS) if "infotext" in Library.add.__code__.co_varnames \
            else library.add(Image.fromarray(array), params, "%032x" % (n + 1))
        library.mark(record["id"], {"picked": True})
        ids[name] = record["id"]
    # A cut-out: alpha with a hole.
    rgba = np.dstack([gradient(120, 90), np.where(np.mgrid[0:90, 0:120][1] < 60, 255, 0).astype(np.uint8)])
    record = library.add(Image.fromarray(rgba, "RGBA"), {"prompt": "cut out", "seed": 1}, "%032x" % 20)
    library.mark(record["id"], {"picked": True})
    ids["alpha"], arrays["alpha"] = record["id"], rgba
    # A newer version of "wide", and a comic page.
    ids["final"] = library.add(Image.fromarray(gradient(300, 200)[::-1].copy()), {"prompt": "finished"}, "%032x" % 1, parent=ids["wide"], kind="final")["id"]
    record = library.add(Image.fromarray(gradient(200, 300)), {"prompt": "page", "page": {"panels": 2}}, "%032x" % 30)
    ids["page"] = record["id"]
    library.close()
    BASE.update(root=root, folder=folder, styles=styles, ids=ids, arrays=arrays)


def tearDownModule():
    shutil.rmtree(BASE["root"], ignore_errors=True)


class SubjectHandler(Handler):
    """The engine's /worker/subject, answered by Works."""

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
        elif self.path != "/nyxdiffusion/worker/subject":
            status, answer = 404, {"error": "no"}
        elif engine.answer is not None:
            status, answer = 200, engine.answer
        else:
            status, answer = engine.works.answer_worker_subject(given)
        data = json.dumps(answer).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class SubjectEngine(Engine):
    def __init__(self, works, key):
        Engine.__init__(self, works, key)
        self.RequestHandlerClass = SubjectHandler
        self.answer = None


def square(size, box):
    mask = Image.new("L", size, 0)
    mask.paste(255, box)
    return mask


class FrameTest(unittest.TestCase):

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-frame-")
        self.folder = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.folder)
        self.engine_folder = os.path.join(self.root, "engine")
        shutil.copytree(BASE["folder"], self.engine_folder)
        self.host = Host()
        self.works = web.Works(self.host, self.engine_folder, BASE["styles"])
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
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method="POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                return answer.status, json.loads(answer.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def keep(self, name, frame, source=None):
        picture = BASE["ids"][name]
        return self.ask("/frame/keep", {"id": picture, "source": source or picture, "frame": frame})

    def kept(self, answer):
        with Image.open(os.path.join(self.folder, "images", answer["picture"]["id"] + ".png")) as image:
            image.load()
            return image.copy()

    def pixels(self, name, frame):
        status, answer = self.keep(name, frame)
        self.assertEqual(status, 200, answer)
        return np.asarray(self.kept(answer).convert("RGB")), answer

    # ------------------------------------------------------------ keeping

    def test_flips_turns_and_crops_copy_pixels(self):
        original = Image.fromarray(BASE["arrays"]["wide"])
        cases = [
            ({"flip_x": True}, ImageOps.mirror(original)),
            ({"flip_y": True}, ImageOps.flip(original)),
            ({"flip_x": True, "flip_y": True}, original.rotate(180)),
            ({"turns": 1}, original.transpose(Image.ROTATE_270)),
            ({"turns": 2}, original.transpose(Image.ROTATE_180)),
            ({"turns": 3}, original.transpose(Image.ROTATE_90)),
            # Flips come before turns.
            ({"flip_x": True, "turns": 1}, ImageOps.mirror(original).transpose(Image.ROTATE_270)),
            ({"crop": [0.1, 0.25, 0.5, 0.5]}, original.crop((30, 50, 180, 150))),
            ({"turns": 1, "crop": [0, 0, 1, 0.5]}, original.transpose(Image.ROTATE_270).crop((0, 0, 200, 150))),
            ({"crop": [0.5, 0.5, 0.5, 0.5]}, original.crop((150, 100, 300, 200))),
        ]
        for frame, expected in cases:
            got, _ = self.pixels("wide", frame)
            self.assertEqual(got.shape, (expected.height, expected.width, 3), frame)
            self.assertTrue(np.array_equal(got, np.asarray(expected)), frame)

    def test_straightening_keeps_the_largest_shape_inside(self):
        for angle in (0.5, 7.3, -12.0, 30.0, 45.0, -45.0):
            got, _ = self.pixels("smooth", {"angle": angle})
            w, h = 400.0, 300.0
            s, c = abs(math.sin(math.radians(angle))), abs(math.cos(math.radians(angle)))
            scale = min(w / (w * c + h * s), h / (w * s + h * c))
            self.assertEqual(got.shape[:2], (math.floor(h * scale + 1e-9), math.floor(w * scale + 1e-9)), angle)
            # Pillow's bicubic turn of the same picture, its middle cut to the same size: close.
            turned = Image.fromarray(BASE["arrays"]["smooth"]).rotate(-angle, resample=Image.BICUBIC, expand=True)
            left, top = (turned.width - got.shape[1]) / 2.0, (turned.height - got.shape[0]) / 2.0
            reference = np.asarray(turned.crop((int(round(left)), int(round(top)), int(round(left)) + got.shape[1], int(round(top)) + got.shape[0])))
            inner = (slice(4, -4), slice(4, -4))
            difference = np.abs(got[inner].astype(int) - reference[inner].astype(int)).mean()
            self.assertLess(difference, 6.0, angle)
            # No filled corner: nothing of the black Pillow fills turned corners with.
            self.assertGreater(got.reshape(-1, 3).sum(axis=1).min(), 30, angle)

    def test_all_together(self):
        def framed(flip=True, turns=1, angle=10, crop=(0.1, 0.1, 0.6, 0.5), size=None):
            """The same by Pillow, in the order the frame says: flip, turn, straighten, crop."""
            image = Image.fromarray(BASE["arrays"]["smooth"])
            image = ImageOps.mirror(image) if flip else image
            image = image.rotate(-90 * turns, expand=True)
            s, c = abs(math.sin(math.radians(angle))), abs(math.cos(math.radians(angle)))
            scale = min(image.width / (image.width * c + image.height * s), image.height / (image.width * s + image.height * c))
            wide, tall = int(image.width * scale), int(image.height * scale)
            image = image.rotate(-angle, resample=Image.BICUBIC, expand=True)
            left, top = (image.width - wide) / 2.0 + crop[0] * wide, (image.height - tall) / 2.0 + crop[1] * tall
            size = size or (int(round(crop[2] * wide)), int(round(crop[3] * tall)))
            return np.asarray(image.crop((int(round(left)), int(round(top)), int(round(left)) + size[0], int(round(top)) + size[1])))

        def apart(one, other):
            return np.abs(one[4:-4, 4:-4].astype(int) - other[4:-4, 4:-4].astype(int)).mean()

        got, _ = self.pixels("smooth", {"flip_x": True, "turns": 1, "angle": 10, "crop": [0.1, 0.1, 0.6, 0.5]})
        right = framed()
        self.assertEqual(got.shape, right.shape)
        self.assertLess(apart(got, right), 6.0)
        # What a step left out or turned round would give is far from it.
        size = (got.shape[1], got.shape[0])
        for wrong in ({"flip": False}, {"turns": 3}, {"angle": -10}, {"crop": (0.0, 0.0, 0.6, 0.5)}, {"crop": (0.1, 0.3, 0.6, 0.5)}):
            self.assertGreater(apart(got, framed(size=size, **wrong)), 12.0, wrong)
        got, answer = self.pixels("wide", {"flip_x": True, "turns": 1, "angle": 10, "crop": [0.1, 0.1, 0.6, 0.5]})
        record = answer["picture"]
        self.assertEqual((record["kind"], record["parent"]), ("final", BASE["ids"]["wide"]))
        self.assertEqual(record["params"]["fixed"], "frame")
        self.assertEqual(record["params"]["frame"], {"from": BASE["ids"]["wide"], "frame": {"flip_x": True, "flip_y": False, "turns": 1, "angle": 10.0,
                                                                                           "crop": [0.1, 0.1, 0.6, 0.5]}})
        self.assertEqual(record["params"]["prompt"], "a lighthouse")
        self.assertIn(record["id"], [entry.get("final") for entry in answer["tray"]] + [entry["id"] for entry in answer["tray"]])

    def test_from_a_newer_version(self):
        picture = BASE["ids"]["wide"]
        status, answer = self.ask("/frame/keep", {"id": picture, "source": BASE["ids"]["final"], "frame": {"flip_x": True}})
        self.assertEqual(status, 200, answer)
        expected = ImageOps.mirror(Image.fromarray(gradient(300, 200)[::-1].copy()))
        self.assertTrue(np.array_equal(np.asarray(self.kept(answer).convert("RGB")), np.asarray(expected)))
        self.assertEqual(answer["picture"]["params"]["frame"]["from"], BASE["ids"]["final"])

    def test_alpha_goes_with_the_colours(self):
        status, answer = self.keep("alpha", {"turns": 1, "crop": [0, 0, 1, 0.6]})
        self.assertEqual(status, 200, answer)
        kept = self.kept(answer)
        self.assertEqual(kept.mode, "RGBA")
        expected = Image.fromarray(BASE["arrays"]["alpha"], "RGBA").transpose(Image.ROTATE_270).crop((0, 0, 90, 72))
        self.assertTrue(np.array_equal(np.asarray(kept), np.asarray(expected)))
        status, answer = self.keep("alpha", {"angle": 5})
        self.assertEqual(status, 200, answer)
        alpha = np.asarray(self.kept(answer))[..., 3]
        self.assertEqual((alpha[:, :5].min(), alpha[:, -5:].max()), (255, 0))

    def test_a_small_picture_is_framed_whole(self):
        # Under 64 px a side, the picture's own side is the least a crop may keep.
        got, _ = self.pixels("small", {"flip_x": True})
        self.assertEqual(got.shape[:2], (30, 40))
        status, answer = self.keep("small", {"crop": [0, 0, 0.5, 1]})
        self.assertEqual((status, answer), (400, {"error": "The crop must keep at least 64 pixels a side."}))

    def test_refusals(self):
        refusals = [
            ({}, "Nothing has changed yet."), (None, "Nothing has changed yet."),
            ({"flip_x": False, "turns": 0, "angle": 0, "crop": [0, 0, 1, 1]}, "Nothing has changed yet."),
            ({"angle": 45.1}, "Straighten turns by −45° to 45°."), ({"angle": -46}, "Straighten turns by −45° to 45°."),
            ({"angle": "5"}, "Straighten turns by −45° to 45°."), ({"angle": True}, "Straighten turns by −45° to 45°."),
            ({"turns": 4}, "Turn by quarter turns: 0 to 3."), ({"turns": -1}, "Turn by quarter turns: 0 to 3."),
            ({"turns": 1.5}, "Turn by quarter turns: 0 to 3."), ({"turns": True}, "Turn by quarter turns: 0 to 3."),
            ({"flip_x": "yes"}, "A flip is on or off."), ({"flip_y": 1}, "A flip is on or off."),
            ({"crop": [0.5, 0, 0.6, 1]}, "That crop is not inside the picture."), ({"crop": [0, 0, 0, 1]}, "That crop is not inside the picture."),
            ({"crop": [-0.1, 0, 0.5, 1]}, "That crop is not inside the picture."), ({"crop": [0, 0, 1]}, "That crop is not inside the picture."),
            ({"crop": ["0", 0, 1, 1]}, "That crop is not inside the picture."), ({"crop": "all"}, "That crop is not inside the picture."),
            ({"crop": [0, 0, 0.1, 1]}, "The crop must keep at least 64 pixels a side."),
            ("turn", "Frame must be an object."), ([1], "Frame must be an object."),
        ]
        for frame, said in refusals:
            self.assertEqual(self.keep("wide", frame), (400, {"error": said}), frame)
        flip = {"flip_x": True}
        self.assertEqual(self.ask("/frame/keep", {"id": "0" * 32, "source": "0" * 32, "frame": flip}), (404, {"error": "That picture is not in the library."}))
        self.assertEqual(self.ask("/frame/keep", {"id": BASE["ids"]["wide"], "source": BASE["ids"]["tall"], "frame": flip}),
                         (400, {"error": "That version is not of this picture."}))
        self.assertEqual(self.ask("/frame/keep", {"id": BASE["ids"]["final"], "source": BASE["ids"]["final"], "frame": flip})[0], 404)
        self.assertEqual(self.ask("/frame/keep", {"id": BASE["ids"]["page"], "source": BASE["ids"]["page"], "frame": flip})[0], 400)
        self.assertEqual(self.ask("/frame/keep", b"not json")[0], 404)
        # Nothing was kept by any of them.
        self.assertEqual(sorted(os.listdir(os.path.join(self.folder, "images"))), sorted(os.listdir(os.path.join(BASE["folder"], "images"))))

    # ------------------------------------------------------------ fitting

    def fit(self, name, ratio, frame=None):
        return self.ask("/frame/fit", {"source": BASE["ids"][name], "ratio": ratio, "frame": frame or {}})

    def test_fitting_on_saliency(self):
        status, answer = self.fit("corner", [1, 1])
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["by"], "saliency")
        x, y, w, h = answer["crop"]
        self.assertAlmostEqual(w * 400, 300, delta=1)
        self.assertAlmostEqual(h, 1.0)
        self.assertGreaterEqual(x * 400 + w * 400, 380 - 2)   # the red spot is in it
        # Flipped, the spot is at the left, and so is the crop.
        status, flipped = self.fit("corner", [1, 1], {"flip_x": True})
        self.assertLessEqual(flipped["crop"][0] * 400, 20 + 2)
        # A flat picture is cropped in its middle.
        status, flat = self.fit("flat", [1, 1])
        self.assertEqual((flat["by"], flat["crop"][1:]), ("saliency", [0.0, 2 / 3.0, 1.0]))
        self.assertAlmostEqual(flat["crop"][0], 1 / 6.0, delta=0.005)
        # The picture's own ratio keeps it all.
        self.assertEqual(self.fit("wide", [3, 2])[1]["crop"], [0.0, 0.0, 1.0, 1.0])
        # A wide ratio on a tall picture: the whole width.
        status, wide = self.fit("tall", [16, 9])
        self.assertEqual((wide["crop"][0], wide["crop"][2]), (0.0, 1.0))

    def test_fitting_on_what_the_engine_finds(self):
        def finder(image, path, confidence):
            if "person" in path:
                return [(0.4, square(image.size, (10, 10, 30, 30))), (0.9, square(image.size, (250, 40, 290, 180)))]
            if "face" in path:
                return [(0.8, square(image.size, (60, 60, 80, 80)))]
            return []

        with mock.patch.object(Host, "detectors", lambda host: ["/m/person_yolov8s-seg.pt", "/m/face_yolov8n.pt"]), \
                mock.patch.object(detail, "available", lambda: True), mock.patch.object(detail, "find", finder):
            self.assertEqual(self.works.answer_worker_subject({"id": BASE["ids"]["corner"]}), (200, {"box": [250, 40, 290, 180], "by": "body"}))
            status, answer = self.fit("corner", [1, 1])
            self.assertEqual(answer["by"], "body")
            # Centred on the body (270) the square would pass the right edge: it stops there.
            self.assertEqual(answer["crop"], [0.25, 0.0, 0.75, 1.0])
            # Mirrored, the body is at the left, and so is a tall crop on it: 110..150 of 400, centred.
            status, answer = self.fit("corner", [1, 2], {"flip_x": True})
            self.assertEqual(answer["by"], "body")
            self.assertAlmostEqual(answer["crop"][0], 130 / 400.0 - 0.375 / 2)
            self.assertAlmostEqual(answer["crop"][2], 0.375)
            # Turned a quarter, the body is low in a tall picture.
            status, answer = self.fit("corner", [1, 1], {"turns": 1})
            self.assertEqual((answer["by"], answer["crop"][0], answer["crop"][2]), ("body", 0.0, 1.0))
        with mock.patch.object(Host, "detectors", lambda host: ["/m/face_yolov8n.pt"]), \
                mock.patch.object(detail, "available", lambda: True), mock.patch.object(detail, "find", finder):
            # A face is widened to the shoulders: one side each way, two below.
            self.assertEqual(self.works.answer_worker_subject({"id": BASE["ids"]["corner"]}), (200, {"box": [40, 60, 100, 120], "by": "face"}))
        with mock.patch.object(Host, "background_models", lambda host: ["birefnet.safetensors"]), \
                mock.patch.object(Host, "figure_mask", lambda host, image, model: square(image.size, (100, 50, 200, 250))), \
                mock.patch.object(detail, "available", lambda: False):
            self.assertEqual(self.works.answer_worker_subject({"id": BASE["ids"]["corner"]}), (200, {"box": [100, 50, 200, 250], "by": "figure"}))
            self.assertEqual(self.fit("corner", [1, 1])[1]["by"], "figure")
        # Nothing to find with: saliency.
        self.assertEqual(self.works.answer_worker_subject({"id": BASE["ids"]["corner"]}), (200, {"box": None, "by": ""}))
        self.assertEqual(self.fit("corner", [1, 1])[1]["by"], "saliency")
        self.assertEqual(self.works.answer_worker_subject({"id": "0" * 32})[0], 404)
        self.assertEqual(self.works.answer_worker_subject("odd")[0], 404)

    def test_odd_engine_answers_fall_back_to_saliency(self):
        for answer in ({"box": [10, 10, 5, 5], "by": "body"}, {"box": [10, 10, 10, 50], "by": "body"}, {"box": [10, 50, 30, 50], "by": "figure"}, {"box": [1, 2, 3], "by": "body"}, {"box": [1, 2, 30, 40], "by": "elbow"},
                       {"box": "everything", "by": "figure"}, {"by": "face"}, [1, 2]):
            self.worker.answer = answer
            self.assertEqual(self.fit("corner", [1, 1])[1]["by"], "saliency", answer)
        self.worker.answer, self.worker.down = None, True
        self.assertEqual(self.fit("corner", [1, 1])[1]["by"], "saliency")
        # No engine at all: its port closed.
        self.worker.shutdown()
        self.worker.server_close()
        self.assertEqual(self.fit("corner", [1, 1])[1]["by"], "saliency")

    def test_the_box_of_the_subject(self):
        def finder(image, path, confidence):
            return [(0.9, square(image.size, (250, 40, 290, 180)))] if "person" in path else []

        where = {"source": BASE["ids"]["corner"]}
        # Nothing to find with: the box round what stands out, the red spot at the right.
        status, answer = self.ask("/frame/subject", where)
        self.assertEqual((status, answer["by"]), (200, "saliency"))
        x0, y0, x1, y1 = answer["box"]
        self.assertTrue(0.5 < x0 < x1 <= 1.0 and 0.0 <= y0 < y1 <= 1.0, answer)
        # A flat picture: all of it.
        self.assertEqual(self.ask("/frame/subject", {"source": BASE["ids"]["flat"]})[1], {"box": [0.0, 0.0, 1.0, 1.0], "by": "saliency"})
        with mock.patch.object(Host, "detectors", lambda host: ["/m/person_yolov8s-seg.pt"]), \
                mock.patch.object(detail, "available", lambda: True), mock.patch.object(detail, "find", finder):
            status, answer = self.ask("/frame/subject", where)
            self.assertEqual(answer, {"box": [250 / 400.0, 40 / 300.0, 290 / 400.0, 180 / 300.0], "by": "body"})
        self.assertEqual(self.ask("/frame/subject", {"source": "0" * 32})[0], 404)
        self.assertEqual(self.ask("/frame/subject", b"not json")[0], 404)
        self.worker.down = True
        self.assertEqual(self.ask("/frame/subject", where)[1]["by"], "saliency")

    def test_margins_past_the_picture(self):
        base = BASE["ids"]["corner"]
        with Image.open(os.path.join(self.folder, "images", base + ".png")) as image:
            before = image.convert("RGB")
        status, answer = self.keep("corner", {"crop": [-0.25, -0.5, 1.5, 2.0], "fill": "#0A141E"})
        self.assertEqual(status, 200, answer)
        made = self.kept(answer)
        self.assertEqual(made.size, (600, 600))
        self.assertEqual([made.convert("RGB").getpixel(at) for at in ((0, 0), (99, 300), (500, 300), (300, 149), (300, 450))], [(10, 20, 30)] * 5)
        self.assertEqual(made.convert("RGB").crop((100, 150, 500, 450)).tobytes(), before.tobytes())
        self.assertEqual(answer["picture"]["params"]["frame"]["frame"]["fill"], "#0a141e")
        # The picture it was made from stays as it was.
        with Image.open(os.path.join(self.folder, "images", base + ".png")) as image:
            self.assertEqual(image.convert("RGB").tobytes(), before.tobytes())
        # Past the edge without a colour, a colour that is none, beside the picture, too large.
        for frame in ({"crop": [-0.25, 0, 1, 1]}, {"crop": [0, 0, 1, 1.5], "fill": None}, {"crop": [0, 0, 1, 1.5], "fill": "white"}, {"crop": [0, 0, 1, 1.5], "fill": 7},
                      {"crop": [1, 0, 1, 1], "fill": "#ffffff"}, {"crop": [0, 0, 9, 1], "fill": "#ffffff"}, {"crop": [0, 0, 8, 1], "angle": 0, "turns": 1, "flip_x": "no", "fill": "#ffffff"}):
            self.assertEqual(self.keep("corner", frame)[0], 400, frame)

    def test_fitting_refusals(self):
        for ratio in (None, [], [1], [1, 1, 1], [0, 1], [1, -2], [1, 6], [6, 1], ["1", 1], [True, 1], "1:1", 1):
            self.assertEqual(self.fit("wide", ratio), (400, {"error": "That aspect ratio is not available."}), ratio)
        self.assertEqual(self.fit("wide", [1, 1], {"angle": 90})[0], 400)
        self.assertEqual(self.ask("/frame/fit", {"source": "0" * 32, "ratio": [1, 1]}), (404, {"error": "That picture is not in the library."}))
        self.assertEqual(self.fit("wide", [1, 5])[0], 200)
        self.assertEqual(self.fit("wide", [5, 1])[0], 200)


if __name__ == "__main__":
    unittest.main()
