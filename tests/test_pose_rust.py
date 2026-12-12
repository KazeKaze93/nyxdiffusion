"""A pose set by hand kept as a reference card on the app's server (app/server, pose.rs, draw.rs,
references.rs) against the engine's own (pose_edit.py, references.py, Works.answer_pose_save).

The same poses are kept by the engine in one data folder and by nyxd-serve in a copy: random
figures with hands and faces, points missing, out of the frame or of the wrong kind, exact
binary ties for the rounding to five places, bones of no length, frames from zero to huge, and
names of every kind. The answers must be the same JSON (the new cards' ids mapped, their times
left out), the skeleton PNG the same to the pixel, its small JPEG the same to the byte, and the
cards' index the same after.
"""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_host_facts import Host  # noqa: E402

from nyxdiffusion import web  # noqa: E402


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-pose-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.process = None
        self.works = None
        self.ids = {}  # the server's id of a new card -> the engine's
        self.rng = np.random.default_rng(11)

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def start(self):
        self.works = web.Works(Host(), self.engine_folder)
        # A card kept before, by the engine: listed by both among the new ones.
        self.works.references.add(Image.new("RGB", (64, 48), (10, 120, 200)), u"Older \u00e9")
        shutil.copytree(self.engine_folder, self.server_folder)
        self.port = free_port()
        # Keeping a pose needs no worker: a port nothing answers on.
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/pose/save" % self.port, data=data, method="POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                return answer.status, answer.headers.get("Cache-Control"), json.loads(answer.read())
        except urllib.error.HTTPError as error:
            return error.code, error.headers.get("Cache-Control"), json.loads(error.read())

    def plain(self, value, side):
        """Ids of new cards made the engine's, the times of new cards left out."""
        text = json.dumps(value, ensure_ascii=False)
        if side == "server":
            for server_id, engine_id in self.ids.items():
                text = text.replace(server_id, engine_id)
        new = set(self.ids.values())

        def walk(one):
            if isinstance(one, dict):
                fresh = one.get("id") in new
                return dict((key, walk(item)) for key, item in one.items() if not (fresh and key == "created"))
            if isinstance(one, list):
                return [walk(item) for item in one]
            return one
        return walk(json.loads(text))

    def index(self, folder, side):
        with io.open(os.path.join(folder, "references", "index.json"), encoding="utf-8") as handle:
            return self.plain(json.load(handle), side)

    def same(self, label, body=None, raw=None, expected=None):
        if expected is None:
            expected = self.works.answer_pose_save(body)
        want = json.loads(json.dumps(expected[1]))
        status, cache, got = self.ask(body, raw)
        self.assertEqual(cache, "no-store", label)
        self.assertEqual(status, expected[0], "%s: %r" % (label, got))
        if status != 200:
            self.assertEqual(got, want, label)
            return got
        self.ids[got["card"]["id"]] = want["card"]["id"]
        self.assertEqual(self.plain(got, "server"), self.plain(want, "engine"), label)
        self.assertEqual(self.index(self.server_folder, "server"), self.index(self.engine_folder, "engine"), label + ": the index")
        files = []
        for folder, card in ((self.engine_folder, want["card"]), (self.server_folder, got["card"])):
            path = os.path.join(folder, "references", card["id"])
            with Image.open(path + ".png") as image:
                pixels = np.asarray(image)
            with io.open(path + "-thumb.jpg", "rb") as handle:
                files.append((pixels, handle.read()))
        (wp, wt), (gp, gt) = files
        self.assertEqual(gp.shape, wp.shape, label)
        if (gp != wp).any():
            difference = np.abs(gp.astype(int) - wp.astype(int)).max(axis=-1)
            ys, xs = np.nonzero(difference)
            self.fail("%s: %d pixels differ, first at %s" % (label, len(xs), list(zip(xs[:5].tolist(), ys[:5].tolist()))))
        self.assertEqual(gt, wt, label + ": the small JPEG")
        return got

    def points(self, count, low=0.0, high=1.0, holes=0.0):
        return [None if self.rng.random() < holes else [float(self.rng.uniform(low, high)), float(self.rng.uniform(low, high))]
                for _ in range(count)]

    def figure(self, **more):
        made = {"body": self.points(18, 0.05, 0.95, 0.1), "left": self.points(21, 0.0, 1.0, 0.1), "right": self.points(21, 0.005, 0.03),
                "face": self.points(70, 0.0, 0.2)}
        made.update(more)
        return made


class PoseTest(Both):
    def test_figures(self):
        self.start()
        f = self.figure
        cases = [
            ("random", {"figures": [f() for _ in range(3)], "width": 768, "height": 1024, "name": "Mine"}),
            ("five cut to four", {"figures": [f() for _ in range(5)], "width": 512, "height": 512}),
            ("ties", {"figures": [f(body=[[i / 64.0, (i % 7) / 128.0] for i in range(18)], left=[[0.015625, 0.5]] * 21)], "width": 1000, "height": 999}),
            ("rounding halves", {"figures": [f(body=[[0.123455, 0.987655], [0.000005, 0.999995], [0.5000049, 0.5000051]] + [[0.3, 0.3]] * 15)]}),
            ("edges", {"figures": [f(body=[[0, 0], [1, 1], [0, 1], [1, 0]] * 4 + [[0.01, 0.01], [0.0100001, 0.5]],
                                     left=[[0.01, 0.5], [0.010004, 0.5]] * 10 + [[1.0, 1.0]], face=[[0.01, 0.3], [0.011, 0.011]])],
                       "width": 2048, "height": 256}),
            ("same ends", {"figures": [f(body=[[0.5, 0.5]] * 18, left=[[0.3, 0.3]] * 21, right=[], face=[])], "width": 640, "height": 640}),
            ("upright and flat bones", {"figures": [f(body=[[0.2, 0.2 + i * 0.03] if i % 2 else [0.2 + i * 0.03, 0.2] for i in range(18)])],
                                        "width": 333, "height": 777}),
            ("missing points", {"figures": [{"body": [None, [0.5, 0.2], None, None, [0.6, 0.6]], "left": [None] * 21, "right": [[0.4, 0.4]], "face": [None, [0.5, 0.1]]}]}),
            ("short and long lists", {"figures": [f(body=self.points(30), left=self.points(40), right=self.points(5), face=self.points(100))]}),
            ("out of the frame", {"figures": [f(body=[[1.5, 0.5], [0.5, -0.1], [0.4, 0.4], [0.6, 0.6], [1.0000001, 0.2], [-0.0, 0.0]] + [[2, 2]] * 12,
                                                left=[[-1, 0.5]] * 21, right=[[0.5, 1.01]] * 21, face=[[5, 5], [0.5, 0.5]])]}),
            ("odd points", {"figures": [f(body=[[True, 0.1], [0.3, 0.3], "x", [0.1], [0.2, 0.2, 0.9], {"x": 0.1, "y": 0.2}, [None, 0.5], ["0.5", 0.5],
                                                [0.7, False], [1, 0], [0, 1]] + [None] * 7)]}),
            ("one point", {"figures": [{"body": [[0.5, 0.5]]}, {"body": [[0.5, 0.5], [0.6, 0.6]]}]}),
            ("figures not objects", {"figures": [1, "a", None, [], f()]}),
            ("hands not lists", {"figures": [f(left="x", right={"a": 1}, face=5)]}),
            ("unicode name", {"figures": [f()], "name": u"\u0420\u0443\u043a\u0430 \u2014 \u00e9t\u00e9 \U0001F600"}),
        ]
        for label, body in cases:
            with self.subTest(label):
                self.same(label, body)

    def test_frames(self):
        self.start()
        frames = [
            ("missing", {}), ("zero", {"width": 0, "height": 0}), ("negative", {"width": -100, "height": -1}),
            ("huge", {"width": 99999, "height": 1e300}), ("past a long", {"width": 10 ** 30, "height": 2 ** 64}),
            ("bool", {"width": True, "height": False}), ("text", {"width": "512", "height": "big"}), ("null", {"width": None, "height": [512]}),
            ("halves to even", {"width": 260, "height": 268}), ("fractions", {"width": 300.5, "height": 1999.9}), ("odd", {"width": 333, "height": 777}),
            ("smallest", {"width": 256, "height": 256}), ("largest", {"width": 2048, "height": 2048}), ("flat", {"width": 2048, "height": 256}),
        ]
        for label, frame in frames:
            with self.subTest(label):
                self.same(label, dict(frame, figures=[self.figure()]))

    def test_names(self):
        self.start()
        names = [
            ("missing", None, False), ("empty", "", True), ("spaces", "   ", True), ("long", "n" * 200, True),
            ("unicode at the cut", u"\u0436" * 79 + u"\U0001F600" + "tail", True), ("tab and newline", "a\tb\nc", True),
            ("zero", 0, True), ("number", 12.5, True), ("int", 7, True), ("true", True, True), ("false", False, True),
            ("big float", 1e16, True), ("tiny float", 1e-7, True), ("float sum", 0.1 + 0.2, True), ("whole float", 3.0, True),
            ("minus zero", -0.0, True), ("past an i64", 2 ** 63, True), ("largest u64", 2 ** 64 - 1, True), ("negative", -5, True),
            ("empty list", [], True), ("list", ["a", 1, None, True, 2.5], True), ("object", {"a": 1, u"\u00e9": [1.0]}, True),
            ("quotes", ["it's", 'say "hi"', "both ' \""], True), ("null", None, True), ("empty object", {}, True), ("keys not in order", {"b": 1, "a": {"z": 0, "c": None}}, True),
            ("control in a list", ["\x01\u00e9\x7f"], True),
        ]
        for label, name, given in names:
            with self.subTest(label):
                body = {"figures": [self.figure()], "width": 256, "height": 256}
                if given:
                    body["name"] = name
                self.same(label, body)

    # Mismatches found by this cross-test, not in the troubles log: kept as expected failures
    # until the server is fixed (each in a test of its own, so that the cards listed after it
    # do not carry the difference into other cases).
    def test_a_name_past_the_largest_u64(self):
        """A known difference (troubles log, "Integers past u64"): Python's str() of an int keeps
        every digit ("18446744073709551617"); serde reads a number past u64 as f64, so the card
        is named "1.8446744073709552e+19". 2**63 and 2**64-1 are named alike."""
        self.start()
        for name in (2 ** 63, 2 ** 64 - 1):
            self.same("name %d" % name, {"figures": [self.figure()], "name": name})
        status, _, got = self.ask({"figures": [self.figure()], "name": 2 ** 64 + 1})
        self.assertEqual((status, got["card"]["name"]), (200, "1.8446744073709552e+19"))

    def test_a_name_with_unprintable_unicode_in_a_list(self):
        """Python's repr() escapes every character str.isprintable() refuses (\\u3000 for an
        ideographic space, \\u200b, \\x85, \\U0010ffff), so does py::repr."""
        self.start()
        self.same("unprintable", {"figures": [self.figure()], "name": [u"\u3000\u200b\x85"]})
        self.same("unprintable dict", {"figures": [self.figure()], "name": {u"k\u2028": [u"\U0010ffff\xa0 \u00e9"]}})

    def test_refusals(self):
        self.start()
        cases = [("none", {"figures": []}), ("not a list", {"figures": {"body": []}}), ("missing", {"name": "x"}),
                 ("all with one point", {"figures": [{"body": [[0.5, 0.5]] + [None] * 17}] * 3}), ("text", {"figures": "a"}),
                 ("points all outside", {"figures": [{"body": [[2, 2]] * 18}]}), ("an empty object", {})]
        for label, body in cases:
            with self.subTest(label):
                self.same(label, body)
        # The engine's HTTP layer reads a body that is not an object as {}; so does the server.
        empty = self.works.answer_pose_save({})
        self.assertEqual(empty, (400, {"error": "Add a figure first: the pose has none."}))
        for raw in (b"[1]", b"nope", b"", b"null", b'[{"body": [[0.1, 0.1], [0.2, 0.2]]}]', b"\xef\xbb\xbf{}"):
            with self.subTest(raw):
                self.same(repr(raw), raw=raw, expected=empty)
        # Known accepted difference (troubles log, feat/rust-rest: "A pose set by hand"): the
        # engine reads NaN and keeps the pose without that point; serde refuses the body, which
        # is then {}, and the server answers "Add a figure first".
        nan = b'{"figures": [{"body": [[NaN, 0.5], [0.5, 0.5], [0.2, 0.2]]}], "width": NaN}'
        self.assertEqual(self.works.answer_pose_save(json.loads(nan))[0], 200)
        self.same("NaN", raw=nan, expected=empty)
        infinite = b'{"figures": [{"body": [[0.1, 0.5], [0.5, 0.5]]}], "width": Infinity}'
        self.assertEqual(self.works.answer_pose_save(json.loads(infinite))[0], 200)
        self.same("Infinity", raw=infinite, expected=empty)

    def test_cards_listed_newest_first(self):
        """Several kept one after another: both list them newest first, the older card last."""
        self.start()
        for n in range(4):
            got = self.same("card %d" % n, {"figures": [self.figure()], "name": "Pose %d" % n})
        self.assertEqual([card["name"] for card in got["cards"]], ["Pose 3", "Pose 2", "Pose 1", "Pose 0", u"Older \u00e9"])


class RouteTest(unittest.TestCase):
    def test_the_engine_no_longer_keeps_poses(self):
        folder = tempfile.mkdtemp(prefix="nyxdiffusion-pose-routes-")
        works = web.Works(Host(), folder)
        try:
            found = [(method, path) for method, path, _, _ in web.routes(works, {})]
            for gone in (("POST", "/pose/save"), ("POST", "/collage"), ("POST", "/mockup"), ("GET", "/mockups"), ("GET", "/mockups/thumb")):
                self.assertNotIn(gone, found)
            self.assertIn(("POST", "/pose/read"), found)
        finally:
            works.library.close()
            shutil.rmtree(folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
