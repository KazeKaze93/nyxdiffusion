"""Steps of Adjust from add-ons (stage 3) on the app's server against the engine's own.

The server draws Adjust's own steps (grade.rs) and hands the float picture to the engine for the
steps of add-ons (/worker/adjust/addon, Works.answer_worker_adjust_addon); the engine alone puts
the whole stack on (adjust.render). Both sides hold the same trusted add-on, put in by hand, and
the same library; previews, Keeps and refusals are held to each other, and the server says when
no engine runs the steps.
"""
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

import http.server

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, setUpModule as build_server  # noqa: E402
from test_adjust_pixels_rust import picture  # noqa: E402

from nyxdiffusion import addons, adjust, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "k" * 32
STATE = {}
OP = "addon:poster:posterise"
STEP = {"name": "posterise", "label": "Posterise", "code": "posterise.py", "description": "Fewer tones.",
        "settings": {"levels": {"default": 0, "min": 0, "max": 16, "label": "Levels"}, "strength": {"default": 1.0, "min": 0.0, "max": 1.0},
                     "mono": {"default": False}, "mode": {"default": "even", "choices": ["even", "soft"]}}}
CODE = ("import numpy as np\n"
        "def apply(image, settings, ctx):\n"
        "    if settings['mode'] == 'soft' and ctx['scale'] > 2:\n"
        "        raise ValueError('soft is for previews')\n"
        "    if image.min() < 0 or image.max() > 1:\n"
        "        raise ValueError('given %s to %s' % (image.min(), image.max()))\n"
        "    if settings['levels'] == 13:\n"
        "        raise ValueError('thirteen on purpose')\n"
        "    if settings['mono']:\n"
        "        image = image.mean(axis=2, keepdims=True).repeat(3, axis=2)\n"
        "    levels = max(2, settings['levels'])\n"
        "    made = np.round(np.clip(image, 0, 1) * (levels - 1)) / (levels - 1)\n"
        "    return image + (made - image) * settings['strength']\n")


def put_addon(folder):
    place = os.path.join(folder, "addons", "poster")
    os.makedirs(os.path.join(place, "adjust"))
    files = {"nyxdiffusion-addon.json": json.dumps({"id": "poster", "api": 1, "name": "Poster kit", "permissions": ["code"]}),
             "adjust/posterise.json": json.dumps(STEP), "adjust/posterise.py": CODE}
    for name, text in files.items():
        with open(os.path.join(place, *name.split("/")), "wb") as handle:
            handle.write(text.encode("utf-8"))
    with open(os.path.join(folder, "addons.json"), "w") as handle:
        json.dump({"version": 1, "on": ["poster"], "trusted": {"poster": addons.code_hash(place)}}, handle)


class Engine(http.server.ThreadingHTTPServer):
    def __init__(self, works):
        self.works, self.down, self.asked = works, False, 0
        http.server.ThreadingHTTPServer.__init__(self, ("127.0.0.1", 0), Handler)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def answer(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802
        self.answer(404, {"error": "no"})

    def do_POST(self):  # noqa: N802
        given = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        engine = self.server
        if self.path.startswith("/nyxdiffusion/worker/adjust/addon") and not engine.down and self.headers.get("x-nyxd-worker-key") == KEY:
            engine.asked += 1
            self.answer(*engine.works.answer_worker_adjust_addon(given))
        else:
            self.answer(503, {"error": "down"})


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-adjust-addons-")
    engine_folder, server_folder = os.path.join(root, "engine"), os.path.join(root, "server")
    library = Library(engine_folder)
    ids = {}
    for name, (width, height, seed) in {"main": (320, 240, 7), "big": (1800, 1000, 9)}.items():
        image = picture(width, height, seed)
        record = library.add(image, {"prompt": name, "seed": seed, "width": width, "height": height}, "%032x" % (len(ids) + 1),
                             infotext="%s\nSteps: 20, Seed: %s" % (name, seed))
        library.mark(record["id"], {"picked": True})
        ids[name] = record["id"]
    library.close()
    put_addon(engine_folder)
    shutil.copytree(engine_folder, server_folder)
    works = web.Works(FakeHost(), engine_folder)
    engine = Engine(works)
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
    adjust.set_added({})
    shutil.rmtree(STATE["root"], ignore_errors=True)


def stack(*steps):
    return {"v": 1, "steps": list(steps), "parts": []}


class AddonStepsTest(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        STATE["worker"].down = False

    @property
    def works(self):
        return STATE["works"]

    @property
    def ids(self):
        return STATE["ids"]

    def ask(self, path, body):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (STATE["port"], path), data=json.dumps(body).encode("utf-8"), method="POST")
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=600) as answer:
                got = answer.read()
                if answer.headers.get("Content-Type", "").startswith("image/"):
                    return answer.status, got
                return answer.status, json.loads(got.decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def preview(self, body):
        engine = self.works.answer_adjust_preview(json.loads(json.dumps(body)))
        server = self.ask("/adjust/preview", body)
        self.assertEqual(server[0], engine[0], body)
        if engine[0] != 200:
            self.assertEqual(server[1], engine[1], body)
            return None
        one = np.asarray(Image.open(io.BytesIO(engine[1])).convert("RGB")).astype(np.int32)
        other = np.asarray(Image.open(io.BytesIO(server[1])).convert("RGB")).astype(np.int32)
        self.assertEqual(one.shape, other.shape, body)
        self.assertLessEqual(int(np.abs(one - other).max()), 12, body)
        self.assertLess(float(np.abs(one - other).mean()), 1.5, body)
        return other

    def keep(self, name, given):
        body = {"id": self.ids[name], "source": self.ids[name], "stack": given}
        engine = self.works.answer_adjust_keep(json.loads(json.dumps(body)))
        server = self.ask("/adjust/keep", body)
        self.assertEqual(server[0], engine[0], given)
        if engine[0] != 200:
            self.assertEqual(server[1], engine[1], given)
            return None
        pixels = []
        for folder, record in ((STATE["engine"], engine[1]["picture"]), (STATE["server"], server[1]["picture"])):
            with Image.open(os.path.join(folder, "images", record["id"] + ".png")) as image:
                pixels.append(np.asarray(image.convert("RGB")).astype(np.int32))
        apart = np.abs(pixels[0] - pixels[1])
        self.assertLessEqual(int(apart.max()), 2, given)
        self.assertEqual(server[1]["picture"]["params"]["adjust"], engine[1]["picture"]["params"]["adjust"])
        return pixels[1]

    def test_the_step_is_put_on_after_adjusts_own_in_preview_and_keep(self):
        asked = STATE["worker"].asked
        both = stack({"op": OP, "levels": 3}, {"op": "grain", "amount": 20}, {"op": "clarity", "amount": 30})
        made = self.preview({"source": self.ids["main"], "stack": both})
        self.assertGreater(STATE["worker"].asked, asked, "the server asked the engine")
        kept = self.keep("main", both)
        # Posterised last: three tones a channel, whatever the grain did before.
        self.assertLessEqual(set(np.unique(kept).tolist()), {0, 127, 128, 255})
        self.assertIsNotNone(made)
        # Every kind of setting, a preview of a large picture on a smaller copy.
        self.preview({"source": self.ids["big"], "stack": stack({"op": OP, "levels": 5, "strength": 0.5, "mono": True, "mode": "soft"}), "long": 800})
        self.keep("main", stack({"op": OP, "levels": 4, "strength": 0.25, "mono": True}))

    def test_a_step_is_given_what_the_guide_promises(self):
        """[ADDON-027] A step of an add-on was given values below 0 and above 1 after Saturation or Grain."""
        for before in ({"op": "saturation", "saturation": 100}, {"op": "grain", "amount": 100}, {"op": "white_balance", "temperature": 100}):
            both = stack(before, {"op": OP, "levels": 3})
            self.assertIsNotNone(self.preview({"source": self.ids["main"], "stack": both}), before)
            self.assertIsNotNone(self.keep("main", both), before)

    def test_refusals_are_the_same(self):
        for given in (stack({"op": OP, "levels": 17}), stack({"op": OP, "strength": True}), stack({"op": OP, "mono": 1}),
                      stack({"op": OP, "mode": "hard"}), stack({"op": OP, "other": 1}), stack({"op": OP, "levels": 2}, {"op": OP, "levels": 3}),
                      stack({"op": OP, "on": "yes"}), stack({"op": OP})):
            self.preview({"source": self.ids["main"], "stack": given})
            self.keep("main", given)
        # A step of an add-on that is not here is left out, the rest holds; alone, nothing changes.
        self.keep("main", stack({"op": "addon:gone:thing", "x": 1}, {"op": "grain", "amount": 10}))
        self.keep("main", stack({"op": "addon:gone:thing"}))
        # The add-on's code failing: the same sentence.
        self.keep("main", stack({"op": OP, "levels": 13}))
        self.preview({"source": self.ids["main"], "stack": stack({"op": OP, "levels": 13})})

    def test_no_engine_no_steps_of_add_ons(self):
        STATE["worker"].down = True
        status, answer = self.ask("/adjust/keep", {"id": self.ids["main"], "source": self.ids["main"], "stack": stack({"op": OP, "levels": 3})})
        self.assertEqual((status, answer), (400, {"error": "Steps of add-ons are run by the engine, and it is not running now."}))
        status, answer = self.ask("/adjust/preview", {"source": self.ids["main"], "stack": stack({"op": OP, "levels": 3})})
        self.assertEqual((status, answer), (400, {"error": "Steps of add-ons are run by the engine, and it is not running now."}))
        # Adjust's own steps go on without it.
        self.assertEqual(self.ask("/adjust/preview", {"source": self.ids["main"], "stack": stack({"op": "grain", "amount": 10})})[0], 200)


if __name__ == "__main__":
    unittest.main()
