"""Seamless loops made from a film by the app's server (POST /video/loop, server looping.rs) and
a film as a GIF (GET /library/{id}/gif), with the app's own ffmpeg, no model."""

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import test_motion_rust as motion_base  # noqa: E402
from test_motion_rust import BASE, FFMPEG, frames_of  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

# 20 frames a second, not the 24 the server falls back on: the film's own rate is read.
W, H, FPS, COUNT, PERIOD = 240, 160, 20, 48, 30
SHEET = "%032x" % 77


def setUpModule():
    motion_base.setUpModule()


def tearDownModule():
    motion_base.tearDownModule()


def drawn(i):
    """Frame i of the film: a white square going round a circle once every PERIOD frames."""
    frame = np.full((H, W, 3), 70, np.uint8)
    angle = 2 * np.pi * i / PERIOD
    x, y = int(W / 2 + 70 * np.cos(angle)), int(H / 2 + 50 * np.sin(angle))
    frame[y - 12:y + 12, x - 12:x + 12] = 240
    return frame


def written(path, count=COUNT):
    data = b"".join(drawn(i).tobytes() for i in range(count))
    subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % (W, H),
                    "-r", str(FPS), "-i", "-", "-c:v", "libopenh264", "-b:v", "4000000", "-pix_fmt", "yuv420p", path], input=data, check=True)


class LoopTest(unittest.TestCase):
    # The server and its engine are started as for Motion (not imported by name: unittest would
    # run Motion's tests here again).
    setUp = motion_base.MotionTest.setUp
    tearDown = motion_base.MotionTest.tearDown
    ask = motion_base.MotionTest.ask

    def prepare(self):
        library = Library(self.folder)
        try:
            self.films = {}
            for name, count in (("film", COUNT), ("short", 20)):
                made = os.path.join(library.images, "%s.making.mp4" % name)
                written(made, count)
                about = {"frames": count, "fps": FPS, "seconds": count / FPS, "sound": False}
                record = library.add_video(made, Image.fromarray(drawn(0)), {"prompt": "a square going round", "seed": 31}, SHEET, about)
                self.films[name] = record["id"]
        finally:
            library.close()

    def loop(self, film, settings=None):
        body = {"id": film}
        if settings is not None:
            body["loop"] = settings
        status, _, answer = self.ask("/video/loop", body)
        return status, json.loads(answer)

    def kept(self, record):
        return frames_of(os.path.join(self.folder, "images", record["id"] + ".mp4"), W, H)

    def test_a_blended_loop_ends_where_the_film_comes_round(self):
        status, answer = self.loop(self.films["film"])
        self.assertEqual(status, 200, answer)
        record = answer["film"]
        self.assertEqual(record["params"]["loop"], {"how": "blend", "blend": 0.5, "trim": True})
        self.assertEqual(record["params"]["prompt"], "a square going round")
        self.assertEqual(record["sheet"], SHEET)
        self.assertEqual(record["video"], {"frames": PERIOD, "fps": FPS, "seconds": 1.5, "sound": None})
        frames = self.kept(record)
        self.assertEqual(len(frames), PERIOD)
        # It starts at the blend's end (0.5 s: frame 10) and comes round to it without a jump.
        self.assertLess(np.abs(frames[0].astype(int) - drawn(10).astype(int)).mean(), 3)
        step = np.mean([np.abs(frames[i + 1].astype(int) - frames[i].astype(int)).mean() for i in range(PERIOD - 1)])
        self.assertLess(np.abs(frames[0].astype(int) - frames[-1].astype(int)).mean(), 1.5 * step)
        # The cover is the loop's first frame.
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as cover:
            self.assertLess(np.abs(np.asarray(cover.convert("RGB")).astype(int) - frames[0].astype(int)).mean(), 4)
        # No .making file left; the film it came from is as it was.
        self.assertFalse([name for name in os.listdir(os.path.join(self.folder, "images")) if ".making." in name])
        self.assertEqual(len(self.kept({"id": self.films["film"]})), COUNT)

    def test_without_trim_the_film_keeps_its_own_end(self):
        status, answer = self.loop(self.films["film"], {"trim": False, "blend": 0.25})
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["film"]["video"]["frames"], COUNT - 5)
        self.assertEqual(len(self.kept(answer["film"])), COUNT - 5)

    def test_a_bounce_plays_forward_and_back(self):
        status, answer = self.loop(self.films["film"], {"how": "bounce"})
        self.assertEqual(status, 200, answer)
        frames = self.kept(answer["film"])
        self.assertEqual(len(frames), 2 * COUNT - 2)
        self.assertEqual(answer["film"]["video"]["frames"], 2 * COUNT - 2)
        source = self.kept({"id": self.films["film"]})
        for at, like in ((0, 0), (COUNT - 1, COUNT - 1), (COUNT, COUNT - 2), (2 * COUNT - 3, 1)):
            self.assertLess(np.abs(frames[at].astype(int) - source[like].astype(int)).mean(), 3, (at, like))

    def test_what_is_refused(self):
        status, answer = self.loop(self.films["film"])
        self.assertEqual(status, 200, answer)
        for film, settings, code, why in (
            (answer["film"]["id"], None, 400, "This video already loops."),
            (self.films["short"], {"blend": 0.5}, 400, "This video is too short to loop with a blend that long."),
            (self.films["film"], {"blend": 3}, 400, "The blend is 0.2 to 2 seconds."),
            (self.films["film"], {"how": "spin"}, 400, "A loop is made by blend or by bounce."),
            (BASE["ids"]["wide"], None, 404, "That video is not in the library."),
            ("0" * 32, None, 404, "That video is not in the library."),
        ):
            self.assertEqual(self.loop(film, settings), (code, {"error": why}), (film, settings))
        # A film Motion made loops already.
        status, _, body = self.ask("/motion/keep", {"id": BASE["ids"]["wide"], "source": BASE["ids"]["wide"], "motion": {"move": "zoom", "seconds": 2}})
        self.assertEqual(status, 200, body)
        self.assertEqual(self.loop(json.loads(body)["picture"]["id"]), (400, {"error": "This video already loops."}))
        # The short film loops with a shorter blend: 20 frames, a blend of 4.
        status, answer = self.loop(self.films["short"], {"blend": 0.2})
        self.assertEqual(status, 200, answer)

    def test_a_film_as_a_gif(self):
        address = "http://127.0.0.1:%d/nyxdiffusion/library/%s/gif" % (self.port, self.films["film"])
        scratch = lambda: {name for name in os.listdir(tempfile.gettempdir()) if name.startswith("nyxd-gif-")}  # noqa: E731
        left = scratch()
        with urllib.request.urlopen(address, timeout=300) as answer:
            self.assertEqual(answer.headers.get("Content-Type"), "image/gif")
            self.assertEqual(answer.headers.get("Content-Disposition"), 'attachment; filename="film-31.gif"')
            data = answer.read()
        with Image.open(io.BytesIO(data)) as gif:
            # Never larger than the film; 2.4 s at 15 frames a second; it loops.
            self.assertEqual(gif.size, (W, H))
            self.assertIn(gif.n_frames, (35, 36, 37))
            self.assertEqual(gif.info.get("loop"), 0)
        self.assertEqual(scratch() - left, set())
        for picture in (BASE["ids"]["wide"], "0" * 32):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/library/%s/gif" % (self.port, picture), timeout=60)
            self.assertEqual(caught.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
