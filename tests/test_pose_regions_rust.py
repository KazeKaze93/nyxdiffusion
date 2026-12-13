"""A pose set by hand put to use on the app's server (app/server, pose_regions.rs), against the
engine's own (pose_edit.fit, pose_edit.regions, pose_regions.build, Works.answer_pose_read and
Works.answer_regions_from_pose).

The engine keeps the Pose cards; the server reads a copy of its data folder. For each card and
frame both are asked /pose/read and /regions/from-pose: the answers must be the same JSON, the
painted map and the skeleton the same to the pixel. Cards of one figure, of none left after the
frame cuts them, of more than four, figures on top of each other (ties for the nearest bone),
points on the frame's edges, and frames from the smallest to the largest and of no number. A
card that is a picture is not the server's: it is passed on to the engine whole (a stub here),
and a card that is not there is refused by both alike.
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
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_host_facts import Host  # noqa: E402

from nyxdiffusion import web  # noqa: E402


class Stub(BaseHTTPRequestHandler):
    """The engine, as far as passing on goes: it answers what it was asked."""
    asked = []

    def do_POST(self):  # noqa: N802
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        Stub.asked.append((self.path, body, self.headers.get("x-nyxd-worker-key")))
        made = json.dumps({"passed": self.path}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(made)))
        self.end_headers()
        self.wfile.write(made)

    def log_message(self, *args):
        pass


class Both(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp(prefix="nyxdiffusion-pose-regions-")
        engine_folder, server_folder = os.path.join(cls.root, "engine"), os.path.join(cls.root, "server")
        os.makedirs(engine_folder)
        cls.works = web.Works(Host(), engine_folder)
        cls.rng = np.random.default_rng(23)
        cls.cards = {}
        for label, body in cls.poses():
            status, answer = cls.works.answer_pose_save(body)
            assert status == 200, (label, answer)
            cls.cards[label] = answer["card"]["id"]
        cls.picture = cls.works.references.add(Image.new("RGB", (96, 64), (200, 30, 40)), "A picture")["id"]
        gone = cls.works.answer_pose_save({"figures": [cls.figure(), cls.figure()], "name": "Its picture gone"})[1]["card"]["id"]
        shutil.copytree(engine_folder, server_folder)
        for folder in (engine_folder, server_folder):
            os.remove(os.path.join(folder, "references", gone + ".png"))
        cls.gone = gone
        cls.stub = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
        threading.Thread(target=cls.stub.serve_forever, daemon=True).start()
        cls.port = free_port()
        cls.process = subprocess.Popen([BINARY, "--port", str(cls.port), "--worker", str(cls.stub.server_address[1]), "--data", server_folder,
                                        "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                       env=dict(os.environ, NYXD_WORKER_KEY="pose-key"))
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
        cls.stub.shutdown()
        cls.works.library.close()
        shutil.rmtree(cls.root, ignore_errors=True)

    @classmethod
    def points(cls, count, low, high, holes=0.0):
        return [None if cls.rng.random() < holes else [float(cls.rng.uniform(low, high)), float(cls.rng.uniform(low, high))]
                for _ in range(count)]

    @classmethod
    def figure(cls, left=0.05, right=0.95, holes=0.1):
        """A figure somewhere between `left` and `right` of the frame."""
        middle = float(cls.rng.uniform(left, right))
        body = [None if cls.rng.random() < holes else [min(1.0, max(0.0, middle + float(cls.rng.normal(0, 0.08)))), float(cls.rng.uniform(0.05, 0.95))]
                for _ in range(18)]
        return {"body": body, "left": cls.points(21, max(0.0, middle - 0.1), min(1.0, middle + 0.1), 0.3) if cls.rng.random() < 0.5 else [],
                "right": cls.points(21, max(0.0, middle - 0.05), min(1.0, middle + 0.05), 0.5) if cls.rng.random() < 0.3 else [],
                "face": cls.points(int(cls.rng.integers(0, 70)), max(0.0, middle - 0.03), min(1.0, middle + 0.03))}

    @classmethod
    def poses(cls):
        f = cls.figure
        made = [("random %d" % number, {"figures": [f() for _ in range(int(cls.rng.integers(2, 5)))], "width": int(cls.rng.integers(256, 2049)),
                                       "height": int(cls.rng.integers(256, 2049))}) for number in range(30)]
        standing = [[0.3, 0.1 + i * 0.045] for i in range(18)]
        made += [
            ("one figure", {"figures": [f(holes=0.0)], "width": 512, "height": 768}),
            ("two on top of each other", {"figures": [{"body": standing}, {"body": [list(point) for point in standing]}], "width": 640, "height": 640}),
            ("mirrored", {"figures": [{"body": standing}, {"body": [[1.0 - x, y] for x, y in standing]}], "width": 1000, "height": 600}),
            ("on the edges", {"figures": [{"body": [[0.0, i / 17.0] for i in range(18)]}, {"body": [[1.0, i / 17.0] for i in range(18)]}],
                              "width": 2048, "height": 256}),
            ("all in one point", {"figures": [{"body": [[0.5, 0.5]] * 18}, {"body": [[0.25, 0.75]] * 18}], "width": 256, "height": 256}),
            ("few points", {"figures": [{"body": [[0.2, 0.2], [0.3, 0.3], None, [0.4, 0.4], None, [0.5, 0.5], [0.6, 0.6]] + [None] * 11},
                                        {"body": [[0.7, 0.2 + i * 0.03] for i in range(6)] + [None] * 12}], "width": 768, "height": 512}),
            ("hands and face far out", {"figures": [dict(f(holes=0.0), left=[[0.0, 0.0]] * 21, face=[[1.0, 1.0]] * 70), f(holes=0.0)],
                                        "width": 800, "height": 800}),
            ("four", {"figures": [f(i * 0.25, i * 0.25 + 0.2, 0.0) for i in range(4)], "width": 1024, "height": 512}),
            ("tall frame, wide crowd", {"figures": [f(i * 0.25, i * 0.25 + 0.2, 0.0) for i in range(4)], "width": 256, "height": 2048}),
        ]
        return made

    def ask(self, path, body=None, raw=None):
        data = raw if raw is not None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method="POST")
        request.add_header("Content-Type", "application/json")
        request.add_header("Origin", "http://127.0.0.1:%d" % self.port)
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                return answer.status, json.loads(answer.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    @staticmethod
    def pixels(text):
        with Image.open(io.BytesIO(base64.b64decode(text))) as image:
            return image.mode, np.asarray(image)

    def same(self, label, path, body):
        engine = self.works.answer_pose_read if path == "/pose/read" else self.works.answer_regions_from_pose
        status, want = engine(dict(body) if isinstance(body, dict) else body)
        want = json.loads(json.dumps(want))
        got_status, got = self.ask(path, body)
        self.assertEqual(got_status, status, "%s: %r" % (label, got))
        if status != 200 or path == "/pose/read":
            self.assertEqual(got, want, label)
            return got
        self.assertEqual(sorted(got), sorted(want), label)
        self.assertEqual((got["figures"], got.get("note")), (want["figures"], want.get("note")), label)
        for key in ("map", "skeleton"):
            (got_mode, got_pixels), (want_mode, want_pixels) = self.pixels(got[key]), self.pixels(want[key])
            self.assertEqual((got_mode, got_pixels.shape), (want_mode, want_pixels.shape), "%s: %s" % (label, key))
            if (got_pixels != want_pixels).any():
                difference = np.abs(got_pixels.astype(int) - want_pixels.astype(int))
                if difference.ndim == 3:
                    difference = difference.max(axis=-1)
                ys, xs = np.nonzero(difference)
                self.fail("%s: %s: %d pixels differ, first at %s" % (label, key, len(xs), list(zip(xs[:5].tolist(), ys[:5].tolist()))))
        return got


class PoseRegionsTest(Both):
    FRAMES = [(512, 768), (1024, 1024), (2048, 256), (256, 2048), (900, 1100), (0, 99999), ("a", None), (333.3, 777.7), (True, 640)]

    def test_regions_and_figures_of_every_card_in_every_frame(self):
        answers = {}
        for label, card in sorted(self.cards.items()):
            for width, height in self.FRAMES:
                body = {"ref": card, "width": width, "height": height}
                for path in ("/pose/read", "/regions/from-pose"):
                    with self.subTest(label=label, frame=(width, height), path=path):
                        got = self.same("%s %s %r" % (label, path, (width, height)), path, body)
                        answers.setdefault(path, []).append("error" not in got)
        # Both kinds of answer were met: regions made, and refused for too few figures.
        self.assertTrue(any(answers["/regions/from-pose"]) and not all(answers["/regions/from-pose"]))

    def test_a_crowd_keeps_the_four_largest(self):
        # A pose is kept with four figures at most; an index written by hand may hold more.
        body = {"figures": [self.figure(i * 0.18, i * 0.18 + 0.1, 0.0) for i in range(4)], "width": 1280, "height": 720}
        card = self.works.answer_pose_save(body)[1]["card"]["id"]
        fifth = self.figure(0.85, 0.95, 0.0)
        for side in ("engine", "server"):
            references = os.path.join(self.root, side, "references")
            if side == "server":
                for name in (card + ".png", card + "-thumb.jpg"):
                    shutil.copy(os.path.join(self.root, "engine", "references", name), os.path.join(references, name))
            path = os.path.join(references, "index.json")
            with io.open(path, encoding="utf-8") as handle:
                saved = json.load(handle)
            if side == "engine":
                for kept in saved["cards"]:
                    if kept["id"] == card:
                        kept["pose"]["figures"].append(fifth)
                engine_index = saved
            with io.open(path, "w", encoding="utf-8") as handle:
                json.dump(engine_index, handle)
        self.works.references._cards = dict((kept["id"], kept) for kept in engine_index["cards"])
        got = self.same("five figures", "/regions/from-pose", {"ref": card, "width": 1280, "height": 720})
        self.assertEqual((got["figures"], got["note"]), (4, "5 figures found: the four largest have parts."))
        self.assertEqual(len(self.same("five figures read", "/pose/read", {"ref": card, "width": 1280, "height": 720})["figures"]), 5)

    def test_refusals_alike(self):
        for label, body in [("no card", {"width": 512}), ("unknown card", {"ref": "0" * 32}), ("a number", {"ref": 5}),
                            ("not an id", {"ref": "../index"}), ("its picture gone", {"ref": self.gone}),
                            ("empty", {})]:
            for path in ("/pose/read", "/regions/from-pose"):
                with self.subTest(label=label, path=path):
                    self.same(label, path, body)
        for path in ("/pose/read", "/regions/from-pose"):
            self.assertEqual(self.ask(path, raw=b"{not json")[0], 404)
            self.assertEqual(self.ask(path, raw=b"")[0], 404)

    def test_a_picture_card_goes_on_to_the_engine_whole(self):
        for path in ("/pose/read", "/regions/from-pose"):
            Stub.asked[:] = []
            raw = json.dumps({"ref": self.picture, "width": 640, "height": 480, "more": u"é"}).encode("utf-8")
            status, answer = self.ask(path, raw=raw)
            self.assertEqual((status, answer), (200, {"passed": "/nyxdiffusion" + path}))
            self.assertEqual(Stub.asked, [("/nyxdiffusion" + path, raw, "pose-key")])

    def test_a_body_too_large_is_refused(self):
        status, answer = self.ask("/regions/from-pose", raw=b'{"ref": "' + b"a" * (2 << 20) + b'"}')
        self.assertEqual(status, 413)
        self.assertEqual(answer, {"error": "That request is too large."})


if __name__ == "__main__":
    unittest.main()
