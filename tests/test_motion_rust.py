"""Motion, a tool of Fix (app/server/src/motion.rs and film.rs; motion_preview and motion_keep in
lib.rs): a looping film made from a still by the app's own ffmpeg, no model.

Held: the preview is a small MP4 of the move at 12 frames a second; Keep writes the film at its
size and keeps it as a film of its own (a draft on a new sheet, made from the version, its
cover the first frame), not as a version of the tray picture; Zoom and Pan need no depth; the
depth moves use the kept depth map or ask the engine for one, and say so when there is no depth
reader; every refusal keeps nothing.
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
from test_frame_rust import BASE, KEY, SubjectEngine, SubjectHandler  # noqa: E402
from test_library_rust import BINARY, REPO, free_port  # noqa: E402

from nyxdiffusion import web  # noqa: E402
from test_host_facts import Host  # noqa: E402

FFMPEG = os.path.join(REPO, "app", "ffmpeg", "bin", "ffmpeg.exe" if os.name == "nt" else "ffmpeg")
NO_DEPTH = "The depth of this picture is not worked out: there is no depth reader on this computer. Zoom and Pan need none."
NO_DEPTH_SCENE = "Depth is unavailable: no depth reader is installed on this computer. The video wallpaper doesn't need one."


def setUpModule():
    frame_base.setUpModule()


def tearDownModule():
    frame_base.tearDownModule()


class DepthHandler(SubjectHandler):
    """The engine's /worker/depth answered by Works (the fake host has no depth reader)."""

    def do_POST(self):  # noqa: N802
        if not self.path.endswith("/worker/depth"):
            return SubjectHandler.do_POST(self)
        length = int(self.headers.get("Content-Length") or 0)
        given = json.loads(self.rfile.read(length) or b"{}")
        self.server.asked.append((self.headers.get("x-nyxd-worker-key"), self.path, given))
        status, answer = self.server.works.answer_worker_depth(given)
        data = json.dumps(answer).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def frames_of(film, width, height):
    """The film's frames as RGB arrays, read back by the app's ffmpeg."""
    done = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-i", film, "-vf", "format=rgb24,crop=%d:%d:0:0" % (width, height),
                           "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
    size = width * height * 3
    return [np.frombuffer(done.stdout[at:at + size], np.uint8).reshape(height, width, 3) for at in range(0, len(done.stdout) - size + 1, size)]


class Served(unittest.TestCase):
    """The server on a copy of the test library, an engine for its depth; no tests of its own."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-motion-")
        self.folder = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.folder)
        self.prepare()
        self.engine_folder = os.path.join(self.root, "engine")
        shutil.copytree(BASE["folder"], self.engine_folder)
        self.works = web.Works(Host(), self.engine_folder, BASE["styles"])
        self.worker = SubjectEngine(self.works, KEY)
        self.worker.RequestHandlerClass = DepthHandler
        threading.Thread(target=self.worker.serve_forever, daemon=True).start()
        self.port = free_port()
        # Temporary files of its own: other tests running beside this one make such files too.
        self.scratch = os.path.join(self.root, "scratch")
        os.makedirs(self.scratch, exist_ok=True)
        own = dict(os.environ, NYXD_WORKER_KEY=KEY, TMP=self.scratch, TEMP=self.scratch, TMPDIR=self.scratch)
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.worker.server_address[1]),
                                         "--data", self.folder, "--code", REPO, "--styles", BASE["styles"]],
                                        env=own, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def prepare(self):
        """What a test case adds to the data folder before the server starts."""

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

    def motion(self, path, name, motion, source=None):
        picture = BASE["ids"][name]
        return self.ask(path, {"id": picture, "source": source or picture, "motion": motion})

    def refused(self, path, name, motion, source=None):
        status, _, body = self.motion(path, name, motion, source)
        return status, json.loads(body)

    def library_ids(self):
        return sorted(name for name in os.listdir(os.path.join(self.folder, "images")) if name.endswith(".png") and "depth" not in name)

    def depth_asked(self):
        return [path for _, path, _ in self.worker.asked if path.endswith("/worker/depth")]

    def put_depth(self, name, near_box):
        """A kept depth map for a picture: far 0.1, near 0.9 in the box."""
        array = BASE["arrays"][name]
        depth = np.full(array.shape[:2], 25, np.uint8)
        x0, y0, x1, y1 = near_box
        depth[y0:y1, x0:x1] = 230
        Image.fromarray(depth, "L").save(os.path.join(self.folder, "images", BASE["ids"][name] + ".depth.png"))


class MotionTest(Served):

    # ------------------------------------------------------------ preview

    def test_preview_is_a_small_looping_mp4(self):
        status, kind, data = self.motion("/motion/preview", "wide", {"move": "zoom", "strength": 100, "seconds": 2})
        self.assertEqual((status, kind), (200, "video/mp4"), data[:200])
        self.assertEqual(data[4:8], b"ftyp")
        with tempfile.TemporaryDirectory() as scratch:
            film = os.path.join(scratch, "preview.mp4")
            with open(film, "wb") as handle:
                handle.write(data)
            frames = frames_of(film, 300, 200)
        # 2 seconds at 12 frames a second; the picture is 300 × 200, under the preview's 480.
        self.assertEqual(len(frames), 24)
        first, middle = frames[0].astype(int), frames[12].astype(int)
        self.assertGreater(np.abs(first - middle).mean(), 3)
        self.assertLess(np.abs(first - frames[-1].astype(int)).mean(), np.abs(first - middle).mean() / 3)
        # Nothing kept, no file left behind.
        self.assertFalse([name for name in os.listdir(os.path.join(self.folder, "images")) if name.endswith(".mp4")])

    def test_preview_of_a_large_picture_is_480_on_its_long_side(self):
        status, _, data = self.motion("/motion/preview", "smooth", {"move": "pan", "seconds": 2})
        self.assertEqual(status, 200)
        with tempfile.TemporaryDirectory() as scratch:
            film = os.path.join(scratch, "preview.mp4")
            with open(film, "wb") as handle:
                handle.write(data)
            probe = subprocess.run([FFMPEG, "-hide_banner", "-i", film], capture_output=True, text=True).stderr
        self.assertIn("400x300", probe)  # 400 × 300 is under 480: its own size

    # ------------------------------------------------------------ keep

    def test_keep_makes_a_film_of_its_own(self):
        before = self.library_ids()
        status, _, body = self.motion("/motion/keep", "wide", {"move": "pan", "strength": 80, "seconds": 2, "fps": 30})
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        self.assertEqual(record["kind"], "draft")
        self.assertEqual(record["parent"], "")
        self.assertNotEqual(record["sheet"], "%032x" % 1)
        self.assertEqual(record["video"], {"frames": 60, "fps": 30, "seconds": 2, "sound": None})
        self.assertEqual(record["params"]["motion"], {"move": "pan", "strength": 80, "focus": 70, "seconds": 2, "fps": 30, "size": 1080,
                                                     "overlay": "none", "amount": 50, "place": "front", "light": "none", "glow": 50,
                                                     "part": "none", "swing": 50, "blink": False, "glance": False})
        self.assertEqual(record["params"]["prompt"], "a lighthouse")
        self.assertEqual((record["width"], record["height"]), (300, 200))
        film = os.path.join(self.folder, "images", record["id"] + ".mp4")
        frames = frames_of(film, 300, 200)
        self.assertEqual(len(frames), 60)
        # The cover is the film's first frame.
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as cover:
            self.assertLess(np.abs(np.asarray(cover.convert("RGB")).astype(int) - frames[0].astype(int)).mean(), 4)
        # One picture more; no .making file left; the tray picture has no new version.
        self.assertEqual(len(self.library_ids()), len(before) + 1)
        self.assertFalse([name for name in os.listdir(os.path.join(self.folder, "images")) if ".making." in name])
        status, _, tray = self.ask("/tray", b"")
        if status == 200:
            for entry in json.loads(tray).get("tray", []):
                self.assertNotEqual(entry.get("final"), record["id"])

    def test_a_film_as_a_wallpaper_engine_wallpaper(self):
        import io
        import zipfile
        scratch = lambda: {name for name in os.listdir(self.scratch) if name.startswith("nyxd-wallpaper-")}  # noqa: E731
        left = scratch()
        status, _, body = self.motion("/motion/keep", "wide", {"move": "pan", "seconds": 2, "fps": 24})
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        address = "http://127.0.0.1:%d/nyxdiffusion/library/%s/wallpaper" % (self.port, record["id"])
        with urllib.request.urlopen(address, timeout=300) as answer:
            self.assertEqual(answer.headers.get("Content-Type"), "application/zip")
            self.assertEqual(answer.headers.get("Content-Disposition"), 'attachment; filename="wallpaper-%d.zip"' % record["params"]["seed"])
            data = answer.read()
        folder = "wallpaper-%d/" % record["params"]["seed"]
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            # One folder, ready to drop into Wallpaper Engine's projects/myprojects.
            self.assertEqual(sorted(package.namelist()), [folder + "film.mp4", folder + "preview.gif", folder + "project.json"])
            project = json.loads(package.read(folder + "project.json"))
            self.assertEqual((project["type"], project["file"], project["preview"], project["title"]), ("video", "film.mp4", "preview.gif", "a lighthouse"))
            # The film as it is kept.
            with open(os.path.join(self.folder, "images", record["id"] + ".mp4"), "rb") as kept:
                self.assertEqual(package.read(folder + "film.mp4"), kept.read())
            with Image.open(io.BytesIO(package.read(folder + "preview.gif"))) as preview:
                self.assertEqual(preview.format, "GIF")
                # 320 on the long side at most, never larger than the film (300 wide here).
                self.assertEqual(preview.size, (300, 200))
                self.assertGreater(preview.n_frames, 12)
                self.assertEqual(preview.info.get("loop"), 0)
        # No scratch preview left behind.
        self.assertEqual(scratch() - left, set())
        # A picture with no film, and no picture at all: nothing here.
        for picture in (BASE["ids"]["wide"], "0" * 32):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/library/%s/wallpaper" % (self.port, picture), timeout=60)
            self.assertEqual(caught.exception.code, 404)

    def scene_wallpaper(self, picture):
        """(status, headers, body) of GET /library/{picture}/scene-wallpaper."""
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/library/%s/scene-wallpaper" % (self.port, picture), timeout=300) as answer:
                return answer.status, answer.headers, answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.headers, error.read()

    def test_a_film_as_a_wallpaper_engine_scene(self):
        import io
        import zipfile
        status, _, body = self.motion("/motion/keep", "wide", {"move": "pan", "seconds": 2, "fps": 24})
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        # The film's cover with a depth map kept beside it (this test's engine has its own copy
        # of the library, without the new film).
        depth = np.full((200, 300), 25, np.uint8)
        depth[50:150, 100:200] = 230
        Image.fromarray(depth, "L").save(os.path.join(self.folder, "images", record["id"] + ".depth.png"))
        status, headers, data = self.scene_wallpaper(record["id"])
        self.assertEqual(status, 200, data[:300])
        self.assertEqual(headers.get("Content-Type"), "application/zip")
        self.assertEqual(headers.get("Content-Disposition"), 'attachment; filename="scene-wallpaper-%d.zip"' % record["params"]["seed"])
        self.assertEqual(self.depth_asked(), [])
        folder = "scene-wallpaper-%d/" % record["params"]["seed"]
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            names = package.namelist()
            # One folder, ready to drop into Wallpaper Engine's projects/myprojects.
            self.assertTrue(all(name.startswith(folder) for name in names), names)
            project = json.loads(package.read(folder + "project.json"))
            self.assertEqual((project["type"], project["file"], project["preview"], project["title"]), ("scene", "scene.json", "preview.jpg", "a lighthouse"))
            scene = json.loads(package.read(folder + project["file"]))
            self.assertTrue(scene["general"]["cameraparallax"])
            self.assertEqual(scene["general"]["orthogonalprojection"], {"width": 300, "height": 200})
            objects = scene["objects"]
            self.assertEqual(len(objects), 2)
            self.assertEqual(objects[0]["parallaxDepth"], "0.00000 0.00000")
            wanted = {folder + "project.json", folder + "scene.json", folder + "preview.jpg"}
            for one in objects:
                model = json.loads(package.read(folder + one["image"]))
                material = json.loads(package.read(folder + model["material"]))
                texture = material["passes"][0]["textures"][0]
                with Image.open(io.BytesIO(package.read(folder + "materials/%s.png" % texture))) as layer:
                    self.assertEqual((layer.mode, layer.size), ("RGBA", (300, 200)))
                self.assertEqual(json.loads(package.read(folder + "materials/%s.tex-json" % texture))["format"], "rgba8888")
                wanted |= {folder + one["image"], folder + model["material"], folder + "materials/%s.png" % texture, folder + "materials/%s.tex-json" % texture}
            # Nothing more and nothing less than what the scene names.
            self.assertEqual(set(names), wanted)
            with Image.open(io.BytesIO(package.read(folder + "preview.jpg"))) as preview:
                self.assertEqual((preview.format, preview.size), ("JPEG", (300, 200)))

    def test_a_scene_asks_for_the_depth_once(self):
        for _ in range(2):
            status, _, data = self.scene_wallpaper(BASE["ids"]["smooth"])
            self.assertEqual(status, 200, data[:300])
        self.assertEqual(len(self.depth_asked()), 1)
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "images", BASE["ids"]["smooth"] + ".depth.png")))

    def test_a_scene_is_cut_by_the_kept_depth(self):
        import io
        import zipfile
        self.put_depth("corner", (300, 20, 380, 120))
        status, headers, data = self.scene_wallpaper(BASE["ids"]["corner"])
        self.assertEqual(status, 200, data[:300])
        self.assertEqual(self.depth_asked(), [])
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            folder = package.namelist()[0].split("/")[0] + "/"
            self.assertEqual(headers.get("Content-Disposition"), 'attachment; filename="%s.zip"' % folder[:-1])
            scene = json.loads(package.read(folder + "scene.json"))
            # Far ground and the near box: two layers, the far one still, the near one moving.
            self.assertEqual([one["parallaxDepth"] for one in scene["objects"]], ["0.00000 0.00000", "0.66700 0.66700"])
            back = np.asarray(Image.open(io.BytesIO(package.read(folder + "materials/layer1.png"))))
            near = np.asarray(Image.open(io.BytesIO(package.read(folder + "materials/layer2.png"))))
        self.assertEqual(back.shape, (300, 400, 4))
        self.assertTrue((back[..., 3] == 255).all())
        # The near layer is the box, see-through elsewhere.
        self.assertTrue((near[30:110, 310:370, 3] == 255).all())
        self.assertTrue((near[200:, :200, 3] == 0).all())
        np.testing.assert_array_equal(near[30:110, 310:370, :3], BASE["arrays"]["corner"][30:110, 310:370])
        # Behind the box the back is filled from around it, not left as the box.
        red = (back[30:110, 310:370, 0] > 160) & (back[30:110, 310:370, 1] < 90)
        self.assertLess(red.mean(), 0.05)

    def test_scene_refusals(self):
        self.works.host.depth_readers = lambda: []
        status, _, body = self.scene_wallpaper(BASE["ids"]["wide"])
        self.assertEqual((status, json.loads(body)), (400, {"error": NO_DEPTH_SCENE}))
        self.assertTrue(self.depth_asked())
        for picture in ("0" * 32, "..%5C..%5Cx", "a.b"):
            self.assertEqual(self.scene_wallpaper(picture)[0], 404, picture)
        # No depth file was made by a refusal.
        self.assertFalse([name for name in os.listdir(os.path.join(self.folder, "images")) if name.endswith(".depth.png")])

    def test_painted_motion(self):
        """A part painted with a stroke moves, the rest stays as the picture is; the strokes are kept
        with the film; Paint with no stroke, and strokes that are not right, are refused."""
        # Across the red box's left edge (box x 300-380, y 20-120 on 400 x 300).
        stroke = {"how": "flow", "width": 20, "points": [[0.6, 0.2333], [0.9, 0.2333]]}
        status, _, body = self.motion("/motion/keep", "corner", {"move": "paint", "strength": 100, "seconds": 2, "paint": [stroke]})
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        kept = record["params"]["motion"]
        self.assertEqual((kept["move"], kept["paint"]), ("paint", [{"how": "flow", "width": 20.0, "points": [[0.6, 0.2333], [0.9, 0.2333]]}]))
        frames = frames_of(os.path.join(self.folder, "images", record["id"] + ".mp4"), 400, 300)
        self.assertEqual(len(frames), 48)
        # The box's edge under the stroke moves from frame to frame; the bottom, far from it,
        # stays (all but what the film's encoding moves).
        edge = [np.abs(frames[i][55:85, 280:320].astype(int) - frames[i + 12][55:85, 280:320].astype(int)).mean() for i in (0, 10, 20, 30)]
        bottom = [np.abs(frames[i][220:].astype(int) - frames[i + 12][220:].astype(int)).mean() for i in (0, 10, 20, 30)]
        self.assertGreater(min(edge), 3 * max(bottom) + 1, (edge, bottom))
        # The preview moves the same parts.
        status, kind, body = self.motion("/motion/preview", "corner", {"move": "paint", "strength": 100, "seconds": 2, "paint": [stroke]})
        self.assertEqual((status, kind), (200, "video/mp4"))
        # Strokes sent with another move are not kept.
        status, _, body = self.motion("/motion/keep", "flat", {"move": "zoom", "seconds": 2, "paint": [stroke]})
        self.assertEqual(status, 200, body)
        self.assertNotIn("paint", json.loads(body)["picture"]["params"]["motion"])
        for motion, said in [({"move": "paint"}, "Paint where the picture moves first."),
                             ({"move": "paint", "paint": []}, "Paint where the picture moves first."),
                             ({"move": "paint", "paint": [dict(stroke, how="spin")]}, "A painted stroke flows, sways, or marks where the light is, the part that moves or the eyes."),
                             ({"move": "paint", "paint": [dict(stroke, width=40)]}, "A painted stroke is 1 to 30 wide."),
                             ({"move": "paint", "paint": [dict(stroke, points=[[0.5, 0.5]])]}, "A painted stroke has 2 to 400 points inside the picture."),
                             ({"move": "zoom", "paint": "all"}, "The painted strokes are not readable.")]:
            for path in ("/motion/preview", "/motion/keep"):
                self.assertEqual(self.refused(path, "flat", motion), (400, {"error": said}), (path, motion))

    def test_light_and_water(self):
        """Light over a painted area moves it and nothing else, with any move; the area strokes are
        kept with the film while there is a light; a light with no area lights the whole picture;
        Paint needs a flow or sway stroke beside an area one; a wrong light is refused."""
        # Over the red box (x 300-380, y 20-120 on 400 x 300).
        area = {"how": "area", "width": 25, "points": [[0.75, 0.2333], [0.95, 0.2333]]}
        status, _, body = self.motion("/motion/keep", "corner", {"move": "zoom", "strength": 0, "seconds": 2, "light": "caustics", "glow": 100, "paint": [area]})
        self.assertEqual(status, 200, body)
        kept = json.loads(body)["picture"]["params"]["motion"]
        self.assertEqual((kept["light"], kept["glow"], kept["paint"]), ("caustics", 100, [{"how": "area", "width": 25.0, "points": [[0.75, 0.2333], [0.95, 0.2333]]}]))
        frames = frames_of(os.path.join(self.folder, "images", json.loads(body)["picture"]["id"] + ".mp4"), 400, 300)
        box = [np.abs(frames[i][30:110, 300:380].astype(int) - frames[i + 12][30:110, 300:380].astype(int)).mean() for i in (0, 10, 20, 30)]
        far = [np.abs(frames[i][180:, :200].astype(int) - frames[i + 12][180:, :200].astype(int)).mean() for i in (0, 10, 20, 30)]
        self.assertGreater(min(box), 3 * max(far) + 1, (box, far))
        # With no area, the whole picture: the far corner shimmers too.
        status, _, body = self.motion("/motion/keep", "corner", {"move": "zoom", "strength": 0, "seconds": 2, "light": "ripples", "glow": 100})
        self.assertEqual(status, 200, body)
        self.assertNotIn("paint", json.loads(body)["picture"]["params"]["motion"])
        # Area strokes with no light, and flow strokes with another move, are not kept.
        flow = {"how": "flow", "width": 20, "points": [[0.1, 0.5], [0.9, 0.5]]}
        status, _, body = self.motion("/motion/keep", "corner", {"move": "zoom", "seconds": 2, "paint": [area, flow]})
        self.assertNotIn("paint", json.loads(body)["picture"]["params"]["motion"])
        status, _, body = self.motion("/motion/keep", "corner", {"move": "zoom", "seconds": 2, "light": "shine", "paint": [area, flow]})
        self.assertEqual([one["how"] for one in json.loads(body)["picture"]["params"]["motion"]["paint"]], ["area"])
        # Painted with both: both kept; the preview works with every light.
        status, _, body = self.motion("/motion/keep", "corner", {"move": "paint", "seconds": 2, "light": "glitter", "paint": [flow, area]})
        self.assertEqual([one["how"] for one in json.loads(body)["picture"]["params"]["motion"]["paint"]], ["flow", "area"])
        for light in ("ripples", "caustics", "rays", "shine", "glitter"):
            status, kind, _ = self.motion("/motion/preview", "corner", {"move": "push", "seconds": 2, "light": light, "paint": [area]})
            self.assertEqual((status, kind), (200, "video/mp4"), light)
        for motion, said in [({"move": "paint", "light": "rays", "paint": [area]}, "Paint where the picture moves first."),
                             ({"light": "fog"}, "The light is one of none, ripples, caustics, rays, shine and glitter."),
                             ({"light": "rays", "glow": 150}, "The light's strength is 0 to 100."),
                             ({"light": "rays", "paint": [dict(area, how="glow")]}, "A painted stroke flows, sways, or marks where the light is, the part that moves or the eyes.")]:
            for path in ("/motion/preview", "/motion/keep"):
                self.assertEqual(self.refused(path, "corner", motion), (400, {"error": said}), (path, motion))

    def test_a_part_that_moves(self):
        """A painted part is cut out, its place filled, and moves on its own over the rest, which
        stays; the part strokes are kept while a part moves; a part's move with no part painted,
        and wrong settings, are refused."""
        # The red box (x 300-380, y 20-120 on 400 x 300) spins.
        part = {"how": "part", "width": 25, "points": [[0.8, 0.2333], [0.9, 0.2333]]}
        status, _, body = self.motion("/motion/keep", "corner", {"move": "zoom", "strength": 0, "seconds": 2, "part": "spin", "swing": 50, "paint": [part]})
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        kept = record["params"]["motion"]
        self.assertEqual((kept["part"], kept["swing"], [one["how"] for one in kept["paint"]]), ("spin", 50, ["part"]))
        frames = frames_of(os.path.join(self.folder, "images", record["id"] + ".mp4"), 400, 300)
        red = lambda frame: (frame[..., 0] > 160) & (frame[..., 1] < 90)
        # A quarter turn in, the box is turned: red where the grey was, about as much of it.
        start, quarter = red(frames[0]), red(frames[12])
        self.assertLess(abs(int(start.sum()) - int(quarter.sum())), 0.25 * start.sum())
        self.assertGreater((start != quarter).sum(), 0.2 * start.sum())
        # The far left never moves (only what the film's encoding does).
        left = [np.abs(frames[i][:, :150].astype(int) - frames[0][:, :150].astype(int)).mean() for i in (6, 12, 24, 36)]
        self.assertLess(max(left), 1.0, left)
        # A sway turns from where the stroke starts (the box's left end): its right end moves
        # more than its left.
        status, _, body = self.motion("/motion/keep", "corner", {"move": "zoom", "strength": 0, "seconds": 2, "part": "sway", "swing": 100, "paint": [part]})
        self.assertEqual(status, 200, body)
        frames = frames_of(os.path.join(self.folder, "images", json.loads(body)["picture"]["id"] + ".mp4"), 400, 300)
        moved = np.abs(frames[12].astype(int) - frames[0].astype(int)).mean(axis=(0, 2))
        near, far = moved[300:315].mean(), moved[365:380].mean()
        self.assertGreater(far, 1.4 * near, (near, far))
        # Part strokes with no part's move are not kept; the preview works for each move.
        status, _, body = self.motion("/motion/keep", "corner", {"move": "zoom", "seconds": 2, "paint": [part]})
        self.assertNotIn("paint", json.loads(body)["picture"]["params"]["motion"])
        for move in ("sway", "pulse", "shake", "spin"):
            status, kind, _ = self.motion("/motion/preview", "corner", {"move": "orbit", "seconds": 2, "part": move, "paint": [part]})
            self.assertEqual((status, kind), (200, "video/mp4"), move)
        area = dict(part, how="area")
        for motion, said in [({"part": "spin"}, "Paint the part that moves first."),
                             ({"part": "spin", "light": "rays", "paint": [area]}, "Paint the part that moves first."),
                             ({"part": "hop", "paint": [part]}, "The part's move is one of none, sway, pulse, shake and spin."),
                             ({"part": "spin", "swing": -1, "paint": [part]}, "Movement amount must be 0 to 100.")]:
            for path in ("/motion/preview", "/motion/keep"):
                self.assertEqual(self.refused(path, "corner", motion), (400, {"error": said}), (path, motion))

    def test_keep_from_a_newer_version(self):
        status, _, body = self.motion("/motion/keep", "wide", {"move": "zoom", "seconds": 2}, source=BASE["ids"]["final"])
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as cover:
            got = np.asarray(cover.convert("RGB")).astype(int)
        # Zoom starts on the whole picture: the cover is the newer version (upside down).
        expected = BASE["arrays"]["wide"][::-1].astype(int)
        self.assertLess(np.abs(got - expected).mean(), 3)

    def test_particles_follow_the_seed_of_the_version(self):
        # The same particles in two films of the same picture; the preview and Keep agree.
        motion = {"move": "zoom", "strength": 0, "seconds": 2, "overlay": "snow", "amount": 100}
        films = []
        for _ in range(2):
            status, _, body = self.motion("/motion/keep", "flat", motion)
            self.assertEqual(status, 200, body[:300])
            record = json.loads(body)["picture"]
            self.assertEqual(record["params"]["motion"]["overlay"], "snow")
            films.append(frames_of(os.path.join(self.folder, "images", record["id"] + ".mp4"), 300, 200))
        self.assertEqual(len(films[0]), 48)
        self.assertLess(np.abs(films[0][5].astype(int) - films[1][5].astype(int)).mean(), 0.5)
        # Snow on a flat grey: brighter specks that move from frame to frame.
        grey = BASE["arrays"]["flat"].astype(int)
        self.assertGreater((films[0][0].astype(int) - grey).max(), 60)
        self.assertGreater(np.abs(films[0][0].astype(int) - films[0][12].astype(int)).mean(), 0.3)

    # ------------------------------------------------------------ depth

    def test_depth_moves_say_when_there_is_no_depth_reader(self):
        self.works.host.depth_readers = lambda: []
        for move in ("push", "orbit", "sway"):
            self.assertEqual(self.refused("/motion/preview", "wide", {"move": move}), (400, {"error": NO_DEPTH}), move)
        self.assertTrue(self.depth_asked())
        # Zoom and pan never ask.
        self.worker.asked.clear()
        for move in ("zoom", "pan"):
            self.assertEqual(self.motion("/motion/preview", "wide", {"move": move, "seconds": 2})[0], 200)
        self.assertEqual(self.depth_asked(), [])

    def test_depth_is_worked_out_once_and_kept(self):
        for move in ("orbit", "push"):
            status, kind, body = self.motion("/motion/preview", "smooth", {"move": move, "seconds": 2})
            self.assertEqual((status, kind), (200, "video/mp4"), body[:300])
        self.assertEqual(len(self.depth_asked()), 1)
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "images", BASE["ids"]["smooth"] + ".depth.png")))

    def test_depth_moves_use_the_kept_depth_map(self):
        self.put_depth("corner", (300, 20, 380, 120))
        status, _, body = self.motion("/motion/keep", "corner", {"move": "sway", "strength": 100, "focus": 10, "seconds": 2})
        self.assertEqual(status, 200, body[:300])
        self.assertEqual(self.depth_asked(), [])
        record = json.loads(body)["picture"]
        frames = frames_of(os.path.join(self.folder, "images", record["id"] + ".mp4"), 400, 300)

        def red_x(frame):
            red = (frame[..., 0] > 160) & (frame[..., 1] < 90)
            return np.nonzero(red)[1].mean()

        # Focus far: the near red box slides across and back; the grey around it is filled.
        xs = [red_x(frame) for frame in frames]
        self.assertGreater(max(xs) - min(xs), 6)
        self.assertLess(abs(xs[0] - xs[-1]), (max(xs) - min(xs)) / 3)
        self.assertTrue(all(frame.astype(int).sum(axis=2).min() > 90 for frame in frames))

    # ------------------------------------------------------------ refusals

    def test_refusals_keep_nothing(self):
        before = self.library_ids()
        for motion, said in [({"move": "spin"}, "The move is one of push, orbit, sway, zoom, pan and paint."),
                             ({"strength": 120}, "The strength is 0 to 100."),
                             ({"seconds": 20}, "A video from a still is 2 to 12 seconds long."),
                             ({"fps": 60}, "A video from a still has 24 or 30 frames a second."),
                             ({"size": 4096}, "The video size is 720, 1080 or the picture's own."),
                             ({"overlay": "hail"}, "The particles are one of none, snow, rain, petals, embers and dust."),
                             ({"place": "under"}, "The particles go in front or behind."),
                             ("zoom", "The motion's settings are not readable.")]:
            for path in ("/motion/preview", "/motion/keep"):
                self.assertEqual(self.refused(path, "wide", motion), (400, {"error": said}), (path, motion))
        zoom = {"move": "zoom"}
        for path in ("/motion/preview", "/motion/keep"):
            self.assertEqual(json.loads(self.ask(path, {"id": "0" * 32, "source": "0" * 32, "motion": zoom})[2]), {"error": "That picture is not in the library."})
            self.assertEqual(json.loads(self.ask(path, {"id": BASE["ids"]["wide"], "source": BASE["ids"]["tall"], "motion": zoom})[2]),
                             {"error": "That version is not of this picture."})
            self.assertEqual(self.ask(path, {"id": BASE["ids"]["page"], "source": BASE["ids"]["page"], "motion": zoom})[0], 400)
            self.assertEqual(self.ask(path, b"not json")[0], 404)
        self.assertEqual(self.library_ids(), before)



class MotionEyesTest(Served):
    """Eyes that blink and look aside: a variant Repaint made (the eyes closed, looking aside)
    kept by /motion/eyes beside its version, then shown where the eyes are painted."""

    def prepare(self):
        from nyxdiffusion.library import Library
        library = Library(self.folder)
        flat = BASE["arrays"]["flat"].copy()
        flat[90:110, 130:170] = (220, 30, 30)
        self.ids = {
            "closed": library.add(Image.fromarray(flat), {"prompt": "closed eyes"}, "x", parent=BASE["ids"]["flat"], kind="variant")["id"],
            "small": library.add(Image.new("RGB", (30, 20)), {"prompt": "closed eyes"}, "x", parent=BASE["ids"]["flat"], kind="variant")["id"],
            "other": library.add(Image.new("RGB", (400, 300)), {"prompt": "closed eyes"}, "x", parent=BASE["ids"]["corner"], kind="variant")["id"],
            # A version of the picture, not a variant: never taken as eyes.
            "final": library.add(Image.fromarray(flat), {"prompt": "a version"}, "x", parent=BASE["ids"]["flat"], kind="final")["id"],
        }
        library.close()

    def eyes(self, variant, which="closed", name="flat"):
        status, _, body = self.ask("/motion/eyes", {"id": BASE["ids"][name], "source": BASE["ids"][name], "variant": variant, "which": which})
        return status, json.loads(body)

    def kept_file(self, which):
        return os.path.join(self.folder, "images", "%s.eyes-%s.png" % (BASE["ids"]["flat"], which))

    def test_eyes_kept_and_blinking(self):
        flat = BASE["ids"]["flat"]
        eyes = {"how": "eyes", "width": 10, "points": [[0.45, 0.5], [0.55, 0.5]]}
        # Nothing made yet: blinking and looking aside say what to do first; no eye strokes either.
        for motion, said in [({"blink": True, "paint": [eyes]}, "Make the closed eyes first."),
                             ({"glance": True, "paint": [eyes]}, "Make the eyes that look aside first."),
                             ({"blink": True}, "Paint over the eyes first."),
                             ({"blink": "yes", "paint": [eyes]}, "Blinking is on or off.")]:
            for path in ("/motion/preview", "/motion/keep"):
                self.assertEqual(self.refused(path, "flat", dict({"move": "zoom", "seconds": 2}, **motion)), (400, {"error": said}), (path, motion))
        made = lambda: json.loads(self.ask("/motion/eyes/made", {"id": flat, "source": flat})[2])
        self.assertEqual(made(), {"closed": False, "aside": False})
        # Kept as the version's closed eyes; the variant stays what it was.
        self.assertEqual(self.eyes(self.ids["closed"]), (200, {"which": "closed", "source": flat}))
        self.assertEqual(made(), {"closed": True, "aside": False})
        with Image.open(self.kept_file("closed")) as kept:
            self.assertEqual(np.asarray(kept.convert("RGB"))[100, 150].tolist(), [220, 30, 30])
        # A blinking film: shut at 0.79 s (frame 19 of 48), open at the start; the eyes' strokes kept.
        status, _, body = self.motion("/motion/keep", "flat", {"move": "zoom", "strength": 0, "seconds": 2, "blink": True, "paint": [eyes]})
        self.assertEqual(status, 200, body)
        record = json.loads(body)["picture"]
        kept = record["params"]["motion"]
        self.assertEqual((kept["blink"], kept["glance"], [one["how"] for one in kept["paint"]]), (True, False, ["eyes"]))
        frames = frames_of(os.path.join(self.folder, "images", record["id"] + ".mp4"), 300, 200)
        red = lambda frame: int(((frame[..., 0] > 160) & (frame[..., 1] < 90)).sum())
        self.assertEqual(red(frames[0]), 0)
        self.assertGreater(red(frames[19]), 500)
        self.assertEqual(red(frames[34]), 0)
        # Eye strokes are not kept when the eyes do nothing.
        status, _, body = self.motion("/motion/keep", "flat", {"move": "zoom", "seconds": 2, "paint": [eyes]})
        self.assertNotIn("paint", json.loads(body)["picture"]["params"]["motion"])
        # Looking aside from the same frame (kept as "aside" too): on at 1.4 s.
        self.assertEqual(self.eyes(self.ids["closed"], "aside")[0], 200)
        status, kind, _ = self.motion("/motion/preview", "flat", {"move": "pan", "seconds": 2, "blink": True, "glance": True, "paint": [eyes]})
        self.assertEqual((status, kind), (200, "video/mp4"))
        # A frame of another size on disk (left by an older version of the picture) is not used.
        Image.new("RGB", (120, 90), (220, 30, 30)).save(self.kept_file("closed"))
        self.assertEqual(self.refused("/motion/preview", "flat", {"move": "zoom", "seconds": 2, "blink": True, "paint": [eyes]}),
                         (400, {"error": "Make the closed eyes first."}))

    def test_eyes_refused(self):
        drafts = BASE["ids"]
        for given, answer in [
            (dict(variant=self.ids["closed"], which="open"), (400, {"error": "The eyes are closed or look aside."})),
            (dict(variant=self.ids["closed"], which=""), (400, {"error": "The eyes are closed or look aside."})),
            (dict(variant="nope"), (404, {"error": "That variant is gone: make the eyes again."})),
            (dict(variant=drafts["corner"]), (404, {"error": "That variant is gone: make the eyes again."})),
            (dict(variant=self.ids["other"]), (404, {"error": "That variant is gone: make the eyes again."})),
            (dict(variant=self.ids["final"]), (404, {"error": "That variant is gone: make the eyes again."})),
            (dict(variant=self.ids["small"]), (400, {"error": "Those eyes were made for another version: make them again."})),
        ]:
            self.assertEqual(self.eyes(**given), answer, given)
        status, _, body = self.ask("/motion/eyes", {"id": "nope", "source": "nope", "variant": self.ids["closed"], "which": "closed"})
        self.assertEqual((status, json.loads(body)), (404, {"error": "That picture is not in the library."}))
        self.assertFalse(os.path.exists(self.kept_file("closed")))
        status, _, body = self.ask("/motion/eyes/made", {"id": "nope", "source": "nope"})
        self.assertEqual((status, json.loads(body)), (404, {"error": "That picture is not in the library."}))

    def test_eye_frames_go_with_their_version(self):
        files = self.works.library._files_of("x")
        for which in ("closed", "aside"):
            self.assertIn(os.path.join(self.works.library.images, "x.eyes-%s.png" % which), files)


if __name__ == "__main__":
    unittest.main()