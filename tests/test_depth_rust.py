"""Depth of field and parts by depth in Adjust (app/server/src/grade.rs, ensure_depth and
adjust_depth in lib.rs), and the engine's side of it: the depth map the server asks for once per
picture (Works.answer_worker_depth, POST /worker/depth) and keeps beside it.

Held: the map worked out once and reused by preview, keep, /adjust/depth and the batch grade;
its size and its place; the subject kept sharp and what lies behind blurred; a gradient needing
no map; every refusal (no depth reader, an engine that does not answer, a map that is no
picture, a picture that is not there); the map going with its picture.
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

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, PACK, REPO, free_port, setUpModule as build_server  # noqa: E402
from test_host_facts import Engine, Handler, Host  # noqa: E402

from nyxdiffusion import jobs, web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "d" * 32
BASE = {}
NO_DEPTH = "Depth is unavailable: no depth reader is installed on this computer. Use a gradient instead."


def halves(width, height):
    """Bright and flat on the left (near, as the fake host's depth is the brightness), dark
    stripes on the right (far)."""
    a = np.zeros((height, width, 3), np.uint8)
    a[:, : width // 2] = (235, 225, 215)
    stripes = (np.arange(width) // 3) % 2 == 0
    a[:, width // 2:][:, stripes[width // 2:]] = (0, 0, 70)
    return a


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-depth-base-")
    folder, styles = os.path.join(root, "library"), os.path.join(root, "styles")
    os.makedirs(styles)
    with io.open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
        handle.write(PACK)
    library = Library(folder)
    ids = {}
    for n, (name, size) in enumerate((("main", (240, 160)), ("other", (120, 90)), ("tall", (90, 150)))):
        record = library.add(Image.fromarray(halves(*size)), {"prompt": "a lighthouse", "seed": 7, "width": size[0], "height": size[1]}, "%032x" % (n + 1))
        library.mark(record["id"], {"picked": True})
        ids[name] = record["id"]
    library.close()
    BASE.update(root=root, folder=folder, styles=styles, ids=ids)


def tearDownModule():
    shutil.rmtree(BASE["root"], ignore_errors=True)


class DepthHandler(Handler):
    """The engine's /worker/depth, answered by Works, or as the test says."""

    def do_POST(self):  # noqa: N802
        engine = self.server
        length = int(self.headers.get("Content-Length") or 0)
        try:
            given = json.loads(self.rfile.read(length) or b"null")
        except ValueError:
            given = None
        engine.asked.append((self.headers.get("x-nyxd-worker-key"), self.path, given))
        if engine.wait:
            time.sleep(engine.wait)
        if engine.down:
            status, answer = 500, {"error": "broken"}
        elif self.headers.get("x-nyxd-worker-key") != engine.key:
            status, answer = 403, {"error": "no key"}
        elif self.path == "/nyxdiffusion/worker/subject":
            status, answer = 200, engine.subject
        elif self.path != "/nyxdiffusion/worker/depth":
            status, answer = 404, {"error": "no"}
        elif engine.answer is not None:
            status, answer = 200, engine.answer
        else:
            status, answer = engine.works.answer_worker_depth(given)
        data = json.dumps(answer).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class DepthEngine(Engine):
    def __init__(self, works, key):
        Engine.__init__(self, works, key)
        self.RequestHandlerClass = DepthHandler
        self.answer, self.wait = None, 0
        self.subject = {"box": None, "by": ""}


def dof(**settings):
    step = {"op": "depth_of_field", "amount": 100, "source": "depth", "focus": [0.25, 0.5], "zone": 10}
    step.update(settings)
    return {"v": 1, "steps": [step], "parts": []}


def depth_part(**mask):
    given = {"kind": "depth", "from": 50, "to": 100, "soft": 0}
    given.update(mask)
    return {"v": 1, "steps": [], "parts": [{"name": "Near", "mask": given, "adjust": {"brightness": -60}}]}


class DepthTest(unittest.TestCase):

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-depth-")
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

    def ask(self, path, body):
        data = json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method="POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                raw = answer.read()
                kind = answer.headers.get("Content-Type", "")
                return answer.status, (json.loads(raw) if "json" in kind else raw)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def depth_asks(self):
        return [entry for entry in self.worker.asked if entry[1] == "/nyxdiffusion/worker/depth"]

    def map_file(self, name):
        return os.path.join(self.folder, "images", BASE["ids"][name] + ".depth.png")

    def preview(self, name, stack, long=400):
        picture = BASE["ids"][name]
        status, body = self.ask("/adjust/preview", {"source": picture, "stack": stack, "long": long})
        if status != 200:
            return status, body
        with Image.open(io.BytesIO(body)) as image:
            return status, np.asarray(image.convert("RGB")).astype(np.int16)

    def keep(self, name, stack):
        picture = BASE["ids"][name]
        status, body = self.ask("/adjust/keep", {"id": picture, "source": picture, "stack": stack})
        if status != 200:
            return status, body
        with Image.open(os.path.join(self.folder, "images", body["picture"]["id"] + ".png")) as image:
            return status, np.asarray(image.convert("RGB")).astype(np.int16)

    # ------------------------------------------------------------ the engine's side

    def test_the_engine_works_out_a_depth_map(self):
        status, answer = self.works.answer_worker_depth({"id": BASE["ids"]["main"]})
        self.assertEqual((status, answer["by"]), (200, "fake_depth"))
        with Image.open(io.BytesIO(base64.b64decode(answer["map"]))) as image:
            self.assertEqual((image.mode, image.size), ("L", (240, 160)))
            grey = np.asarray(image)
        self.assertGreater(grey[:, :100].mean(), 200)
        self.assertLess(grey[:, 140:].mean(), 40)
        # The reader is shown the picture at most DEPTH_SIDE on its short side, the map comes back at the picture's size.
        seen = []
        original = self.host.preprocess
        self.host.preprocess = lambda image, kind, name, side, settings=None: (seen.append((image.size, kind, name, side)), original(image, kind, name, side).resize((50, 40)))[1]
        status, answer = self.works.answer_worker_depth({"id": BASE["ids"]["tall"]})
        self.assertEqual(seen, [((90, 150), "depth", "fake_depth", 90)])
        with Image.open(io.BytesIO(base64.b64decode(answer["map"]))) as image:
            self.assertEqual(image.size, (90, 150))
        self.host.preprocess = original
        # Nothing to read, or no reader: nothing downloaded, nothing made.
        for body in ({"id": "0" * 32}, {"id": ""}, {"id": 5}, {}, None, []):
            self.assertEqual(self.works.answer_worker_depth(body)[0], 404, body)
        self.host.depth_readers = lambda: []
        self.assertEqual(self.works.answer_worker_depth({"id": BASE["ids"]["main"]}), (200, {"map": None, "by": ""}))

    def test_the_readers_a_host_has(self):
        self.assertEqual(self.host.depth_readers(), ["fake_depth"])
        self.host.control_types = lambda: {"pose": {"preprocessors": ["fake_pose"]}}
        self.assertEqual(self.host.depth_readers(), [])

    def test_the_map_goes_with_its_picture(self):
        library = self.works.library
        picture = BASE["ids"]["other"]
        made = os.path.join(self.engine_folder, "images", picture + ".depth.png")
        Image.new("L", (4, 4), 9).save(made)
        self.assertIn(made, library._files_of(picture))
        with library._lock:
            library._drop([picture])
        self.assertFalse(os.path.exists(made))

    # ------------------------------------------------------------ the server's side

    def test_worked_out_once_and_kept(self):
        status, first = self.preview("main", dof())
        self.assertEqual(status, 200)
        self.assertEqual(len(self.depth_asks()), 1)
        self.assertEqual(self.depth_asks()[0][0], KEY)
        self.assertEqual(self.depth_asks()[0][2], {"id": BASE["ids"]["main"]})
        with Image.open(self.map_file("main")) as image:
            self.assertEqual((image.mode, image.size), ("L", (240, 160)))
        self.assertFalse(os.path.exists(self.map_file("main")[: -len(".png")] + ".part"))
        # A second preview, a keep and /adjust/depth read the kept map: the engine is not asked again.
        self.assertEqual(self.preview("main", dof(zone=30))[0], 200)
        self.assertEqual(self.keep("main", dof())[0], 200)
        status, answer = self.ask("/adjust/depth", {"source": BASE["ids"]["main"]})
        self.assertEqual(status, 200)
        with Image.open(io.BytesIO(base64.b64decode(answer["map"]))) as image:
            self.assertEqual(image.size, (240, 160))
        self.assertEqual(len(self.depth_asks()), 1)
        # Another picture has its own.
        self.assertEqual(self.ask("/adjust/depth", {"source": BASE["ids"]["other"]})[0], 200)
        self.assertEqual(len(self.depth_asks()), 2)
        self.assertTrue(os.path.exists(self.map_file("other")))

    def test_two_asks_at_once_work_it_out_once(self):
        self.worker.wait = 0.4
        answers = []
        threads = [threading.Thread(target=lambda: answers.append(self.ask("/adjust/depth", {"source": BASE["ids"]["main"]})[0])) for _ in range(3)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(answers, [200, 200, 200])
        self.assertEqual(len(self.depth_asks()), 1)

    def test_behind_blurred_the_subject_sharp(self):
        source = halves(240, 160).astype(np.int16)
        status, kept = self.keep("main", dof())
        self.assertEqual(status, 200)
        # The near half (the focus's depth) as it was, but for the edge the blur of what lies behind reaches.
        self.assertLessEqual(np.abs(kept[:, :110] - source[:, :110]).max(), 1)
        # Behind: the stripes run together.
        far, far_source = kept[:, 140:], source[:, 140:]
        self.assertLess(far[:, :, 2].std(), far_source[:, :, 2].std() * 0.35)
        # Nothing of the bright subject bleeds into what lies behind past its edge.
        self.assertLess(far.mean(axis=(0, 1))[0], 15)
        # Focus behind and nothing in front blurred: no change; with the near too, the subject's edge softens.
        status, behind = self.keep("main", dof(focus=[0.8, 0.5]))
        self.assertLessEqual(np.abs(behind - source).max(), 1)
        status, near = self.keep("main", dof(focus=[0.8, 0.5], near=True))
        self.assertGreater(np.abs(near[:, 100:120] - source[:, 100:120]).max(), 20)
        # More blur, a smoother background.
        status, less = self.keep("main", dof(amount=30))
        self.assertGreater(less[:, 140:, 2].std(), far[:, :, 2].std())

    def test_a_gradient_needs_no_map(self):
        self.host.depth_readers = lambda: []
        status, kept = self.keep("main", dof(source="gradient", focus=[0.5, 0.95], **{"from": [0.5, 1.0], "to": [0.5, 0.0]}))
        self.assertEqual(status, 200)
        source = halves(240, 160).astype(np.int16)
        self.assertLessEqual(np.abs(kept[-4:] - source[-4:]).max(), 1)
        self.assertGreater(np.abs(kept[:20] - source[:20]).max(), 20)
        self.assertEqual(self.depth_asks(), [])
        self.assertFalse(os.path.exists(self.map_file("main")))
        # Nothing blurred, a step off or a gradient: the depth is never asked for.
        for stack in (dof(amount=0), {"v": 1, "steps": [dict(dof()["steps"][0], on=False)], "parts": []},
                      {"v": 1, "steps": [], "parts": [dict(depth_part()["parts"][0], on=False)]}):
            self.assertEqual(self.preview("main", stack)[0], 200, stack)
        self.assertEqual(self.depth_asks(), [])

    def test_no_depth_reader(self):
        self.host.depth_readers = lambda: []
        for status, body in (self.preview("main", dof()), self.keep("main", dof()), self.keep("main", depth_part()),
                             self.ask("/adjust/depth", {"source": BASE["ids"]["main"]})):
            self.assertEqual((status, body), (400, {"error": NO_DEPTH}))
        self.assertFalse(os.path.exists(self.map_file("main")))
        # Asked again each time: a reader put in later is found.
        asked = len(self.depth_asks())
        self.host.depth_readers = lambda: ["fake_depth"]
        self.assertEqual(self.preview("main", dof())[0], 200)
        self.assertEqual(len(self.depth_asks()), asked + 1)

    def test_an_engine_that_does_not_answer(self):
        self.worker.down = True
        self.assertEqual(self.keep("main", dof()), (400, {"error": "Could not estimate depth: the engine did not answer."}))
        self.worker.down = False
        self.worker.answer = {"map": "not base64!"}
        self.assertEqual(self.keep("main", dof()), (400, {"error": "The depth reader gave back no picture."}))
        self.worker.answer = {"map": base64.b64encode(b"not a picture").decode("ascii")}
        self.assertEqual(self.keep("main", dof()), (400, {"error": "The depth reader gave back no picture."}))
        self.worker.answer = {"by": "x"}
        self.assertEqual(self.keep("main", dof()), (400, {"error": NO_DEPTH}))
        self.assertFalse(os.path.exists(self.map_file("main")))

    def test_a_map_of_another_size_is_fitted(self):
        out = io.BytesIO()
        Image.new("L", (24, 16), 255).save(out, "PNG")
        self.worker.answer = {"map": base64.b64encode(out.getvalue()).decode("ascii")}
        # All near, the focus near: nothing blurred.
        status, kept = self.keep("main", dof())
        self.assertEqual(status, 200)
        self.assertLessEqual(np.abs(kept - halves(240, 160).astype(np.int16)).max(), 1)

    def test_a_middle_depth(self):
        """A map all at grey 128 is depth 50: in a part from 45 to 55, not in one from 55 to 100."""
        out = io.BytesIO()
        Image.new("L", (240, 160), 128).save(out, "PNG")
        self.worker.answer = {"map": base64.b64encode(out.getvalue()).decode("ascii")}
        source = halves(240, 160).astype(np.int16)
        status, inside = self.keep("main", depth_part(**{"from": 45, "to": 55}))
        self.assertEqual(status, 200)
        self.assertLess(inside[:, :100].mean(), source[:, :100].mean() - 30)
        status, outside = self.keep("main", depth_part(**{"from": 55, "to": 100}))
        self.assertLessEqual(np.abs(outside - source).max(), 1)

    def test_other_parts_ask_no_depth(self):
        for kind in ({"kind": "luminance", "from": 50, "to": 100, "soft": 0}, {"kind": "gradient", "from": [0, 0], "to": [1, 1]}):
            stack = {"v": 1, "steps": [], "parts": [{"name": "A", "mask": kind, "adjust": {"brightness": -60}}]}
            self.assertEqual(self.keep("main", stack)[0], 200, kind)
        self.assertEqual(self.depth_asks(), [])
        self.assertFalse(os.path.exists(self.map_file("main")))

    def test_where_the_focus_goes_at_first(self):
        picture = BASE["ids"]["main"]
        # A subject found: a third of the way down its box, in shares of the picture (240 x 160).
        for by in ("body", "figure", "face"):
            self.worker.subject = {"box": [24, 16, 96, 136], "by": by}
            self.assertEqual(self.ask("/adjust/focus", {"source": picture}), (200, {"focus": [0.25, 0.35], "by": by}))
        self.assertEqual(self.worker.asked[-1], (KEY, "/nyxdiffusion/worker/subject", {"id": picture}))
        # Nothing found, a box that is no box, or no engine: what stands out (the bright flat half).
        for subject in ({"box": None, "by": ""}, {"box": [50, 50, 10, 10], "by": "body"}, {"box": [1, 2, 3], "by": "body"},
                        {"box": [0, 0, 10, 10], "by": "saliency"}, {"by": "face"}):
            self.worker.subject = subject
            status, answer = self.ask("/adjust/focus", {"source": picture})
            self.assertEqual((status, answer["by"]), (200, "saliency"), subject)
        self.worker.down = True
        status, answer = self.ask("/adjust/focus", {"source": picture})
        self.assertEqual((status, answer["by"]), (200, "saliency"))
        self.assertTrue(all(0 <= value <= 1 for value in answer["focus"]))
        # A file in the folder that is no picture of the library's is not one.
        stray = "f" * 32
        Image.fromarray(halves(60, 40)).save(os.path.join(self.folder, "images", stray + ".png"))
        for source in ("0" * 32, "../x", "", None, stray):
            self.assertEqual(self.ask("/adjust/focus", {"source": source}), (404, {"error": "That picture is not in the library."}), source)

    def test_pictures_that_are_not_there(self):
        for source in ("0" * 32, "../images/x", "", None, 5):
            self.assertEqual(self.ask("/adjust/depth", {"source": source}), (404, {"error": "That picture is not in the library."}), source)
            self.assertEqual(self.ask("/adjust/preview", {"source": source, "stack": dof(), "long": 400})[0], 404, source)
        self.assertEqual(self.depth_asks(), [])

    def test_a_part_by_depth(self):
        source = halves(240, 160).astype(np.int16)
        status, kept = self.keep("main", depth_part())
        self.assertEqual(status, 200)
        # The near half darkened, the far half as it was.
        self.assertLess(kept[:, :100].mean(), source[:, :100].mean() - 30)
        self.assertLessEqual(np.abs(kept[:, 140:] - source[:, 140:]).max(), 1)
        status, inverted = self.keep("main", depth_part(invert=True))
        self.assertLessEqual(np.abs(inverted[:, :100] - source[:, :100]).max(), 1)
        self.assertEqual(len(self.depth_asks()), 1)

    def test_a_look_on_many_by_depth(self):
        """A batch look with depth of field: the server works out each picture's map as it grades it."""
        queue = jobs.ServerQueue("http://127.0.0.1:%d" % self.port, KEY, run=lambda job: None)
        for name in ("main", "other"):
            answer = queue.ask("POST", "/worker/adjust/grade", {"id": BASE["ids"][name], "source": BASE["ids"][name], "stack": dof(), "look": "Lens"})
            self.assertTrue(answer["picture"], name)
            self.assertTrue(os.path.exists(self.map_file(name)), name)
        self.assertEqual(len(self.depth_asks()), 2)
        self.host.depth_readers = lambda: []
        # [GEN-055] Said as an answer: as a refusal the job failed with "HTTP Error 400" and no reason.
        said = queue.ask("POST", "/worker/adjust/grade", {"id": BASE["ids"]["tall"], "source": BASE["ids"]["tall"], "stack": dof(), "look": "Lens"})
        self.assertIsNone(said["picture"])
        self.assertIn("depth", said["error"].lower())


if __name__ == "__main__":
    unittest.main()
