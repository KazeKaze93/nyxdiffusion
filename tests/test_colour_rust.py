"""Fix's Colour on the app's server (app/server/src/colour.rs, colour_preview and colour_keep in
lib.rs): the engine asked once for its coloured copy (POST /worker/colour), the strength mixed
on the server, the version kept with what was asked; line art coloured by strokes and by the
colours of a variant, with no engine; Retouch's routes beside it; every refusal (no model, the engine's own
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
    # Line art: a box on white; a variant of it an edit model coloured, and one of another picture.
    lines = np.full((60, 90, 3), 255, np.uint8)
    lines[10:12, 10:80] = lines[48:50, 10:80] = lines[10:50, 10:12] = lines[10:50, 78:80] = 0
    art = library.add(Image.fromarray(lines), {"prompt": "a box", "seed": 9}, "%032x" % 3)
    library.mark(art["id"], {"picked": True})
    painted = lines.copy()
    painted[12:48, 12:78] = (200, 80, 40)
    variant = library.add(Image.fromarray(painted), {"prompt": "a box"}, "%032x" % 3, kind="variant", parent=art["id"])
    other = library.add(Image.fromarray(painted), {"prompt": "a box"}, "%032x" % 1, kind="variant", parent=record["id"])
    library.close()
    BASE.update(root=root, folder=folder, styles=styles,
                ids={"main": record["id"], "clear": clear["id"], "art": art["id"], "variant": variant["id"], "other": other["id"]})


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

    def test_strokes_colour_line_art_without_the_engine(self):
        art = BASE["ids"]["art"]
        stroke = {"points": [[0.5, 0.5]], "size": 0.05, "colour": "#ff0000"}
        colour = {"way": "strokes", "strokes": [stroke], "gap": 8, "lines": 50}
        status, image = self.preview(colour, "art")
        self.assertEqual((status, image.size), (200, (90, 60)))
        self.assertEqual([image.getpixel(at) for at in ((20, 20), (10, 30), (3, 3))], [(255, 0, 0), (0, 0, 0), (255, 255, 255)])
        half = self.preview(dict(colour, strength=0.5), "art")[1]
        self.assertEqual(half.getpixel((20, 20)), (255, 128, 128))
        status, body = self.ask("/colour/keep", {"id": art, "source": art, "colour": colour})
        self.assertEqual(status, 200)
        self.assertEqual(body["picture"]["params"]["colour"], {"from": art, "colour": {
            "way": "strokes", "strokes": [{"points": [[0.5, 0.5]], "size": 0.05, "colour": "#ff0000"}], "gap": 8.0, "lines": 50.0, "strength": 1.0}})
        self.assertEqual(self.asks(), [])
        for more, why in (({"way": "flood"}, "Colorize works by model, strokes or picture."),
                          ({"gap": 41}, "The gap closed is from 0 to 40."),
                          ({"strokes": [dict(stroke, colour="red")]}, "A stroke's colour is #rrggbb, or none to leave its area as it is.")):
            self.assertEqual(self.preview(dict(colour, **more), "art"), (400, {"error": why}))

    def test_the_colours_of_a_variant_go_under_the_own_lines(self):
        art, variant = BASE["ids"]["art"], BASE["ids"]["variant"]
        colour = {"way": "picture", "variant": variant}
        status, image = self.preview(colour, "art")
        self.assertEqual(status, 200)
        self.assertLessEqual(max(abs(a - b) for a, b in zip(image.getpixel((45, 30)), (200, 80, 40))), 2)
        self.assertEqual(image.getpixel((10, 30)), (0, 0, 0))
        status, body = self.ask("/colour/keep", {"id": art, "source": art, "colour": dict(colour, own_lines=False)})
        self.assertEqual((status, body["picture"]["params"]["colour"]["colour"]), (200, {"way": "picture", "own_lines": False, "strength": 1.0}))
        with Image.open(os.path.join(self.folder, "images", body["picture"]["id"] + ".png")) as kept:
            self.assertEqual(kept.convert("RGB").getpixel((45, 30)), (200, 80, 40))
        # A variant of another picture, one that is no variant, and none.
        gone = (404, {"error": "That variant is no longer there. Make the variants again."})
        for wrong in (BASE["ids"]["other"], art, "f" * 32, "../" + variant):
            self.assertEqual(self.preview(dict(colour, variant=wrong), "art"), gone, wrong)
        self.assertEqual(self.preview({"way": "picture"}, "art"), (400, gone[1]))
        self.assertEqual(self.asks(), [])

    def test_retouch(self):
        clear = BASE["ids"]["clear"]
        strokes = [{"points": [[0.5, 0.5]], "size": 0.1, "how": "spot"}, {"points": [[0.2, 0.2], [0.8, 0.2]], "size": 0.05, "how": "texture", "strength": 40}]
        given = {"id": clear, "source": clear, "retouch": {"strokes": strokes, "detail": 6}}
        status, body = self.ask("/retouch/preview", given)
        self.assertEqual(status, 200)
        with Image.open(io.BytesIO(body)) as image:
            self.assertEqual((image.size, image.mode, image.getchannel("A").getextrema()), ((90, 60), "RGBA", (100, 100)))
            shown = np.asarray(image).copy()
        status, body = self.ask("/retouch/keep", given)
        self.assertEqual(status, 200)
        kept = body["picture"]
        self.assertEqual((kept["params"]["fixed"], kept["params"]["retouch"]["from"], kept["params"]["retouch"]["retouch"]["detail"]), ("retouch", clear, 6.0))
        self.assertEqual([one["strength"] for one in kept["params"]["retouch"]["retouch"]["strokes"]], [100.0, 40.0])
        with Image.open(os.path.join(self.folder, "images", kept["id"] + ".png")) as image:
            self.assertTrue((np.asarray(image) == shown).all())
        for more, code, why in (({"retouch": {}}, 400, "Paint over what to retouch first."),
                                ({"retouch": {"strokes": [dict(strokes[0], how="blur")]}}, 400, "A stroke is a spot, tone or texture."),
                                ({"id": "f" * 32}, 404, "That picture is not in the library.")):
            self.assertEqual(self.ask("/retouch/preview", dict(given, **more)), (code, {"error": why}))
            self.assertEqual(self.ask("/retouch/keep", dict(given, **more)), (code, {"error": why}))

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
