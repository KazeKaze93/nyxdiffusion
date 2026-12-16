"""Fix's Colour on the app's server (app/server/src/colour.rs, colour_preview and colour_keep in
lib.rs): the engine asked once for its coloured copy (POST /worker/colour), the strength mixed
on the server, the version kept with what was asked; every refusal (no model, the engine's own
sentence, an engine that does not answer, a picture that is no picture, wrong settings)."""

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

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "c" * 32
BASE = {}
NO_MODEL = "There is no colouring model on disk: put a DDColor file (ddcolor_modelscope.pth) in the models' colorization folder."


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-colour-base-")
    folder, styles = os.path.join(root, "library"), os.path.join(root, "styles")
    os.makedirs(styles)
    with io.open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
        handle.write(PACK)
    library = Library(folder)
    grey = np.tile(np.linspace(30, 220, 90).astype(np.uint8), (60, 1))
    record = library.add(Image.fromarray(grey).convert("RGB"), {"prompt": "an old street", "seed": 7, "width": 90, "height": 60}, "%032x" % 1)
    library.mark(record["id"], {"picked": True})
    see_through = Image.fromarray(grey).convert("RGBA")
    see_through.putalpha(Image.fromarray(np.full((60, 90), 100, np.uint8)))
    clear = library.add(see_through, {"prompt": "a cut-out", "seed": 8}, "%032x" % 2)
    library.mark(clear["id"], {"picked": True})
    library.close()
    BASE.update(root=root, folder=folder, styles=styles, ids={"main": record["id"], "clear": clear["id"]})


def tearDownModule():
    shutil.rmtree(BASE["root"], ignore_errors=True)


class ColourHandler(Handler):
    def do_POST(self):  # noqa: N802
        engine = self.server
        length = int(self.headers.get("Content-Length") or 0)
        given = json.loads(self.rfile.read(length) or b"null")
        engine.asked.append((self.path, given))
        if engine.down:
            status, answer = 500, {"error": "broken"}
        elif self.headers.get("x-nyxd-worker-key") != engine.key:
            status, answer = 403, {"error": "no key"}
        elif self.path != "/nyxdiffusion/worker/colour":
            status, answer = 404, {"error": "no"}
        elif engine.answer is not None:
            status, answer = 200, engine.answer
        else:
            status, answer = engine.works.answer_worker_colour(given)
        data = json.dumps(answer).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class ColourEngine(Engine):
    def __init__(self, works, key):
        Engine.__init__(self, works, key)
        self.RequestHandlerClass = ColourHandler
        self.answer = None


class ColourTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-colour-")
        self.folder = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.folder)
        self.engine_folder = os.path.join(self.root, "engine")
        shutil.copytree(BASE["folder"], self.engine_folder)
        self.host = Host()
        self.host.colour_files = ["ddcolor_modelscope.pth", "ddcolor_paper_tiny.pth"]
        self.works = web.Works(self.host, self.engine_folder, BASE["styles"])
        self.worker = ColourEngine(self.works, KEY)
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
                return answer.status, (json.loads(raw) if "json" in answer.headers.get("Content-Type", "") else raw)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def preview(self, colour, name="main"):
        picture = BASE["ids"][name]
        status, body = self.ask("/colour/preview", {"id": picture, "source": picture, "colour": colour})
        if status != 200:
            return status, body
        with Image.open(io.BytesIO(body)) as image:
            return status, image.copy()

    def asks(self):
        return [given for path, given in self.worker.asked if path == "/nyxdiffusion/worker/colour"]

    def fake(self, name="main"):
        """What the fake model makes of the picture (sepia), as the engine sends it."""
        with Image.open(os.path.join(self.folder, "images", BASE["ids"][name] + ".png")) as image:
            return np.asarray(self.host.colourised(image.convert("RGB"), "ddcolor_modelscope.pth")).astype(np.int16)

    def own(self, name="main"):
        with Image.open(os.path.join(self.folder, "images", BASE["ids"][name] + ".png")) as image:
            return np.asarray(image.convert("RGB")).astype(np.int16)

    def test_the_strength_mixes_and_the_engine_is_asked_once(self):
        main = BASE["ids"]["main"]
        own, made = self.own(), self.fake()
        for strength in (1.0, 0.0, 0.5, 1.5):
            status, image = self.preview({"model": "ddcolor_modelscope.pth", "strength": strength})
            self.assertEqual((status, image.mode, image.size), (200, "RGB", (90, 60)), strength)
            want = np.clip(np.round(own + (made - own) * strength), 0, 255)
            self.assertLessEqual(int(np.abs(np.asarray(image).astype(np.int16) - want).max()), 1, strength)
        self.assertEqual(self.asks(), [{"id": main, "model": "ddcolor_modelscope.pth"}])
        # Another model is asked for once more; no model named: the engine's first, asked again.
        self.preview({"model": "ddcolor_paper_tiny.pth"})
        self.preview({})
        self.assertEqual([given["model"] for given in self.asks()], ["ddcolor_modelscope.pth", "ddcolor_paper_tiny.pth", ""])

    def test_kept_as_a_new_version_with_its_alpha(self):
        clear = BASE["ids"]["clear"]
        status, body = self.ask("/colour/keep", {"id": clear, "source": clear, "colour": {"strength": 0.5}})
        self.assertEqual(status, 200)
        kept = body["picture"]
        self.assertEqual((kept["params"]["fixed"], kept["params"]["colour"]),
                         ("colour", {"from": clear, "colour": {"model": "ddcolor_modelscope.pth", "strength": 0.5}}))
        self.assertEqual(kept["parent"], clear)
        self.assertIn(kept["id"], [entry.get("final") for entry in body["tray"]])
        with Image.open(os.path.join(self.folder, "images", kept["id"] + ".png")) as image:
            self.assertEqual(image.mode, "RGBA")
            self.assertEqual(image.getchannel("A").getextrema(), (100, 100))
            rgb = np.asarray(image.convert("RGB")).astype(np.int16)
        own, made = self.own("clear"), self.fake("clear")
        self.assertLessEqual(int(np.abs(rgb - np.round(own + (made - own) * 0.5)).max()), 1)

    def test_refusals(self):
        main = BASE["ids"]["main"]
        for colour, why in (({"strength": 2}, "The strength of the colours is from 0 to 1.5."),
                            ({"model": "../x.pth"}, "There is no such colouring model."),
                            ({"model": "other.pth"}, "There is no such colouring model.")):
            self.assertEqual(self.preview(colour), (400, {"error": why}), colour)
        self.assertEqual(self.ask("/colour/keep", {"id": "f" * 32, "source": "f" * 32})[0], 404)
        self.host.colour_files = []
        self.assertEqual(self.preview({}), (400, {"error": NO_MODEL}))
        self.worker.answer = {"picture": base64.b64encode(b"not a picture").decode("ascii"), "by": "x.pth"}
        self.assertEqual(self.preview({"model": "x.pth"}), (500, {"error": "The colouring model gave back no picture."}))
        small = io.BytesIO()
        Image.new("RGB", (10, 10)).save(small, "PNG")
        self.worker.answer = {"picture": base64.b64encode(small.getvalue()).decode("ascii"), "by": "y.pth"}
        self.assertEqual(self.preview({"model": "y.pth"}), (500, {"error": "The colouring model gave back no picture."}))
        self.worker.answer, self.worker.down = None, True
        self.assertEqual(self.preview({"model": "z.pth"}), (503, {"error": "The photo could not be coloured: the engine did not answer."}))
        self.assertEqual(self.ask("/colour/keep", {"id": main, "source": main, "colour": {"model": "z.pth"}})[0], 503)


if __name__ == "__main__":
    unittest.main()
