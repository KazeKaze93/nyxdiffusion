"""The film editor of the Video station (server cutting.rs; video_edit, video_edit_preview and
library_webm in lib.rs): films of the library trimmed, sped up or slowed, joined by cuts or
crossfades, with music of the Audio station, titles and a shape, rendered by the app's own
ffmpeg, no model.

Held: the edit is kept as a new film on a sheet of its own, the edit in its params, its cover
the first frame, its length the clips' less the crossfades; the preview is a small MP4 and
keeps nothing; every refusal says why in plain words and keeps nothing; a film comes out as a
WebM too."""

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

W, H, FPS = 160, 96, 20
SHEET = "%032x" % 91


def setUpModule():
    motion_base.setUpModule()


def tearDownModule():
    motion_base.tearDownModule()


def grey(i):
    """Frame i of a test film: all grey of 10 * i (mod 250)."""
    return np.full((H, W, 3), (10 * i) % 250, np.uint8)


def written(path, count, tone):
    data = b"".join(grey(i).tobytes() for i in range(count))
    args = [FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % (W, H), "-r", str(FPS), "-i", "-"]
    if tone:
        args += ["-f", "lavfi", "-i", "sine=frequency=440:duration=%f" % (count / FPS), "-c:a", "aac"]
    args += ["-c:v", "libopenh264", "-b:v", "3000000", "-pix_fmt", "yuv420p", path]
    subprocess.run(args, input=data, check=True)


def duration(path):
    done = subprocess.run([FFMPEG, "-hide_banner", "-i", path], capture_output=True)
    said = done.stderr.decode("utf-8", "replace")
    at = said.index("Duration: ") + 10
    hours, minutes, seconds = said[at:at + 11].split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def streams(path):
    done = subprocess.run([FFMPEG, "-hide_banner", "-i", path], capture_output=True)
    return [line.split(": ", 1)[1] for line in done.stderr.decode("utf-8", "replace").splitlines() if line.strip().startswith("Stream #")]


class FilmEditorTest(unittest.TestCase):
    setUp = motion_base.MotionTest.setUp
    tearDown = motion_base.MotionTest.tearDown
    ask = motion_base.MotionTest.ask

    def prepare(self):
        library = Library(self.folder)
        try:
            self.films = {}
            # 3 s with a tone, 2 s silent.
            for name, count, tone, seed in (("loud", 60, True, 41), ("quiet", 40, False, 42)):
                made = os.path.join(library.images, "%s.making.mp4" % name)
                written(made, count, tone)
                about = {"frames": count, "fps": FPS, "seconds": count / FPS, "sound": tone}
                record = library.add_video(made, Image.fromarray(grey(0)), {"prompt": "grey " + name, "seed": seed}, SHEET, about)
                self.films[name] = record["id"]
            sound = os.path.join(library.images, "music.making.flac")
            subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=10", "-c:a", "flac", sound], check=True)
            record = library.add_sound(sound, Image.fromarray(grey(5)), {"prompt": "a low hum", "seed": 7}, "%032x" % 92, {"seconds": 10, "rate": 44100, "channels": 1})
            self.sound = record["id"]
        finally:
            library.close()

    def post(self, path, edit):
        status, kind, body = self.ask(path, {"edit": edit})
        return status, kind, body

    def edit(self, edit):
        status, _, body = self.post("/video/edit", edit)
        return status, json.loads(body)

    def film_file(self, record):
        return os.path.join(self.folder, "images", record["id"] + ".mp4")

    def images(self):
        return sorted(os.listdir(os.path.join(self.folder, "images")))

    def clip(self, name, start, end, speed=1, fade=0):
        return {"id": self.films[name], "from": start, "to": end, "speed": speed, "fade": fade}

    def test_an_edit_is_kept_as_a_new_film(self):
        edit = {"clips": [self.clip("loud", 0.5, 2.5, 2), self.clip("quiet", 0, 2, 1, 0.4)],
                "music": {"id": self.sound, "volume": 0.5, "fade": 1}, "titles": [{"text": "Hello", "from": 0.2, "to": 2, "place": "top"}]}
        status, answer = self.edit(edit)
        self.assertEqual(status, 200, answer)
        record = answer["film"]
        self.assertNotEqual(record["sheet"], SHEET)
        wire = record["params"]["edit"]
        self.assertEqual([clip["id"] for clip in wire["clips"]], [self.films["loud"], self.films["quiet"]])
        self.assertEqual(wire["clips"][0], {"id": self.films["loud"], "from": 0.5, "to": 2.5, "speed": 2.0, "fade": 0.0})
        self.assertEqual(wire["music"], {"id": self.sound, "volume": 0.5, "fade": 1.0})
        self.assertEqual(wire["titles"], [{"text": "Hello", "from": 0.2, "to": 2.0, "place": "top", "size": "medium"}])
        self.assertEqual((wire["shape"], wire["fit"], wire["sound"]), ("film", "crop", True))
        # 1 s, then 2 s joined by a crossfade of 0.4 s: 2.6 s, with sound.
        self.assertEqual(record["video"], {"frames": 52, "fps": FPS, "seconds": 2.6, "sound": True})
        self.assertEqual((record["width"], record["height"]), (W, H))
        path = self.film_file(record)
        self.assertAlmostEqual(duration(path), 2.6, delta=0.08)
        kinds = streams(path)
        self.assertTrue(kinds[0].startswith("Video: h264"), kinds)
        self.assertTrue(kinds[1].startswith("Audio: aac"), kinds)
        frames = frames_of(path, W, H)
        self.assertIn(len(frames), (51, 52, 53))
        # Frame 2 shows the film's frame 14 (two frames on, at twice the speed, from 0.5 s), in
        # a corner the title does not reach; the last one the quiet film's last (frame 39: grey 140).
        self.assertLess(abs(int(frames[2][H - 4, 4, 0]) - 140), 12)
        self.assertLess(abs(int(frames[-1][H - 4, 4, 0]) - 140), 12)
        # The title is drawn at the top while it is on: light letters on the dark grey of the
        # film's frame 30 (grey 50), none once it is off (the quiet film's frame 38, grey 130).
        self.assertGreater(int(frames[10][: H // 3].max()), 150)
        self.assertLess(int(frames[10][H // 2:].max()), 70)
        self.assertLess(int(frames[50][: H // 3].max()), 150)
        # The cover is the first frame; no .making file or work folder is left.
        with Image.open(os.path.join(self.folder, "images", record["id"] + ".png")) as cover:
            self.assertLess(np.abs(np.asarray(cover.convert("RGB")).astype(int) - frames[0].astype(int)).mean(), 4)
        self.assertFalse([name for name in self.images() if ".making." in name])
        self.assertFalse([name for name in os.listdir(tempfile.gettempdir()) if name.startswith("nyxd-edit-")])
        # It is a film of the Video station, newest first.
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/videos" % self.port, timeout=60) as answered:
            sheets = json.loads(answered.read())["sheets"]
        self.assertEqual(sheets[0]["pictures"][0]["id"], record["id"])
        # An edit is a film like another: it can be a clip of the next edit.
        status, again = self.edit({"clips": [{"id": record["id"], "from": 0, "to": 1}]})
        self.assertEqual(status, 200, again)

    def test_shapes_for_shorts_and_reels(self):
        for shape, fit, size in (("9:16", "crop", (90, 160)), ("9:16", "bars", (90, 160)), ("1:1", "bars", (160, 160)), ("16:9", "crop", (160, 90))):
            status, answer = self.edit({"clips": [self.clip("quiet", 0, 1)], "shape": shape, "fit": fit, "sound": False})
            self.assertEqual(status, 200, answer)
            record = answer["film"]
            self.assertEqual((record["width"], record["height"]), size, shape)
            self.assertEqual(record["video"]["sound"], False)
            self.assertEqual(len(streams(self.film_file(record))), 1)
            frame = frames_of(self.film_file(record), size[0], size[1])[5]
            if fit == "bars" and shape == "9:16":
                # A wide film in a tall frame: black above and below it.
                self.assertLess(int(frame[2].max()), 20)
                self.assertGreater(int(frame[size[1] // 2].mean()), 30)
            elif fit == "crop":
                self.assertGreater(int(frame[2].mean()), 30)

    def test_the_films_own_sound_off_and_slowed(self):
        # Slowed to a quarter: 0.5 s of the film plays 2 s; no music, the sound off: silent.
        status, answer = self.edit({"clips": [self.clip("loud", 1, 1.5, 0.25)], "sound": False})
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["film"]["video"]["sound"], False)
        self.assertEqual(len(streams(self.film_file(answer["film"]))), 1)
        self.assertAlmostEqual(duration(self.film_file(answer["film"])), 2.0, delta=0.08)
        # With the sound on, the slowed tone is there, as long as the pictures.
        status, answer = self.edit({"clips": [self.clip("loud", 1, 1.5, 0.25)]})
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["film"]["video"]["sound"], True)
        # A silent film alone has no sound even with the switch on.
        status, answer = self.edit({"clips": [self.clip("quiet", 0, 1)]})
        self.assertEqual(answer["film"]["video"]["sound"], False)

    def test_a_preview_keeps_nothing(self):
        before = self.images()
        status, kind, body = self.post("/video/edit/preview", {"clips": [self.clip("loud", 0, 3), self.clip("quiet", 0, 2, 1, 1)], "shape": "9:16"})
        self.assertEqual(status, 200, body[:200])
        self.assertEqual(kind, "video/mp4")
        path = os.path.join(self.root, "preview.mp4")
        with open(path, "wb") as handle:
            handle.write(body)
        # Never larger than the film, 12 frames a second at most: 4 s.
        self.assertEqual(len(frames_of(path, 90, 160)), 48)
        self.assertAlmostEqual(duration(path), 4.0, delta=0.1)
        self.assertEqual(self.images(), before)
        self.assertFalse([name for name in os.listdir(tempfile.gettempdir()) if name.startswith("nyxd-edit-")])

    def test_what_is_refused(self):
        before = self.images()
        loud, quiet = self.films["loud"], self.films["quiet"]
        for edit, code, why in (
            (None, 400, "The edit is described by clips, music, sound, titles, shape and fit."),
            ({"clips": []}, 400, "An edit has 1 to 50 clips."),
            ({"clips": [self.clip("loud", 0, 1)] * 51}, 400, "An edit has 1 to 50 clips."),
            ({"clips": [{"from": 0, "to": 1}]}, 400, "Clip 1 names no film."),
            ({"clips": [self.clip("loud", 0, 1), {"id": "0" * 32, "from": 0, "to": 1}]}, 404, "Clip 2: that film is not in the library."),
            ({"clips": [{"id": BASE["ids"]["wide"], "from": 0, "to": 1}]}, 404, "Clip 1: that film is not in the library."),
            ({"clips": [self.clip("loud", 0, 3.2)]}, 400, "Clip 1: the trim must stay inside the film, 0 to 3.0 seconds."),
            ({"clips": [self.clip("loud", 0, 1), self.clip("quiet", 1.5, 2.5)]}, 400, "Clip 2: the trim must stay inside the film, 0 to 2.0 seconds."),
            ({"clips": [self.clip("loud", 1, 0.5)]}, 400, "Clip 1: the trim is a start and an end in seconds, the end after the start."),
            ({"clips": [self.clip("loud", 0, 1, 5)]}, 400, "Clip 1: the speed is 0.25 to 4 times."),
            ({"clips": [self.clip("loud", 0, 1, 0.2)]}, 400, "Clip 1: the speed is 0.25 to 4 times."),
            ({"clips": [self.clip("loud", 0, 1), self.clip("quiet", 0, 2, 1, 3)]}, 400, "Clip 2: a crossfade is 0 to 2 seconds."),
            ({"clips": [self.clip("loud", 0, 1), self.clip("quiet", 0, 2, 1, 0.8)]}, 400, "Clip 2: a crossfade is at most half as long as each clip it joins."),
            ({"clips": [self.clip("loud", 0, 0.1)]}, 400, "Clip 1 is too short: it must play at least 0.2 seconds."),
            ({"clips": [self.clip("loud", 0, 1)], "music": {"id": "0" * 32}}, 404, "That sound is not in the library."),
            ({"clips": [self.clip("loud", 0, 1)], "music": {"id": loud}}, 404, "That sound is not in the library."),
            ({"clips": [self.clip("loud", 0, 1)], "music": {"id": self.sound, "volume": 3}}, 400, "The music's volume is 0 to 200%."),
            ({"clips": [self.clip("loud", 0, 1)], "music": {"id": self.sound, "fade": 11}}, 400, "The music's fade-out is 0 to 10 seconds."),
            ({"clips": [self.clip("loud", 0, 1)], "titles": [{"text": "", "from": 0, "to": 1}]}, 400, "Title 1 has no text."),
            ({"clips": [self.clip("loud", 0, 1)], "titles": [{"text": "x" * 201, "from": 0, "to": 1}]}, 400, "Title 1 is longer than 200 letters."),
            ({"clips": [self.clip("loud", 0, 1)], "titles": [{"text": "a\nb\nc\nd", "from": 0, "to": 1}]}, 400, "Title 1 has more than 3 lines."),
            ({"clips": [self.clip("loud", 0, 1)], "titles": [{"text": "x", "from": 0, "to": 2}]}, 400, "Title 1 must start and end inside the film, 0 to 1.0 seconds."),
            ({"clips": [self.clip("loud", 0, 1)], "titles": [{"text": "x", "from": 0, "to": 1}] * 11}, 400, "An edit has at most 10 titles."),
            ({"clips": [self.clip("loud", 0, 1)], "shape": "4:3"}, 400, "The shape is the film's own, 16:9, 9:16 or 1:1."),
            ({"clips": [self.clip("loud", 0, 1)], "fit": "stretch"}, 400, "The film is fitted to its shape by crop or by bars."),
            ({"clips": [self.clip("loud", 0, 1)], "sound": "on"}, 400, "The films' own sound is on or off."),
        ):
            for path in ("/video/edit", "/video/edit/preview"):
                status, _, body = self.post(path, edit)
                self.assertEqual((status, json.loads(body)), (code, {"error": why}), (path, edit))
        self.assertEqual(self.images(), before)
        self.assertTrue(quiet)

    def test_a_film_as_a_webm(self):
        address = "http://127.0.0.1:%d/nyxdiffusion/library/%s/webm" % (self.port, self.films["loud"])
        with urllib.request.urlopen(address, timeout=300) as answer:
            self.assertEqual(answer.headers.get("Content-Type"), "video/webm")
            self.assertEqual(answer.headers.get("Content-Disposition"), 'attachment; filename="film-41.webm"')
            data = answer.read()
        self.assertEqual(data[:4], b"\x1a\x45\xdf\xa3")
        path = os.path.join(self.root, "film.webm")
        with open(path, "wb") as handle:
            handle.write(data)
        kinds = streams(path)
        self.assertTrue(kinds[0].startswith("Video: vp9"), kinds)
        self.assertTrue(kinds[1].startswith("Audio: opus"), kinds)
        self.assertEqual(len(frames_of(path, W, H)), 60)
        self.assertFalse([name for name in os.listdir(tempfile.gettempdir()) if name.startswith("nyxd-webm-")])
        for picture in (BASE["ids"]["wide"], "0" * 32):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/library/%s/webm" % (self.port, picture), timeout=60)
            self.assertEqual(caught.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
