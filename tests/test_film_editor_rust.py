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
import re
import subprocess
import sys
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
        self.assertFalse([name for name in os.listdir(self.scratch) if name.startswith("nyxd-edit-")])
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
        self.assertFalse([name for name in os.listdir(self.scratch) if name.startswith("nyxd-edit-")])

    def test_what_is_refused(self):
        before = self.images()
        loud, quiet = self.films["loud"], self.films["quiet"]
        for edit, code, why in (
            (None, 400, "The edit is described by clips, music, sound, titles, shape and fit."),
            ({"clips": []}, 400, "An edit has 1 to 50 clips."),
            ({"clips": [self.clip("loud", 0, 1)] * 51}, 400, "An edit has 1 to 50 clips."),
            ({"clips": [{"from": 0, "to": 1}]}, 400, "Clip 1 needs a video."),
            ({"clips": [self.clip("loud", 0, 1), {"id": "0" * 32, "from": 0, "to": 1}]}, 404, "Clip 2: that video is not in the library."),
            ({"clips": [{"id": BASE["ids"]["wide"], "from": 0, "to": 1}]}, 404, "Clip 1: that video is not in the library."),
            ({"clips": [self.clip("loud", 0, 3.2)]}, 400, "Clip 1: the trim must stay inside the video, 0 to 3.0 seconds."),
            ({"clips": [self.clip("loud", 0, 1), self.clip("quiet", 1.5, 2.5)]}, 400, "Clip 2: the trim must stay inside the video, 0 to 2.0 seconds."),
            ({"clips": [self.clip("loud", 1, 0.5)]}, 400, "Clip 1: set a start and end in seconds. The end must follow the start."),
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
            ({"clips": [self.clip("loud", 0, 1)], "titles": [{"text": "x", "from": 0, "to": 2}]}, 400, "Title 1 must start and end inside the video, 0 to 1.0 seconds."),
            ({"clips": [self.clip("loud", 0, 1)], "titles": [{"text": "x", "from": 0, "to": 1}] * 301}, 400, "An edit has at most 300 titles."),
            ({"clips": [self.clip("loud", 0, 1)], "shape": "4:3"}, 400, "The aspect ratio is the video's own, 16:9, 9:16 or 1:1."),
            ({"clips": [self.clip("loud", 0, 1)], "fit": "stretch"}, 400, "The video is cropped or fitted with bars."),
            ({"clips": [self.clip("loud", 0, 1)], "sound": "on"}, 400, "Original video sound is on or off."),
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
        self.assertFalse([name for name in os.listdir(self.scratch) if name.startswith("nyxd-webm-")])
        for picture in (BASE["ids"]["wide"], "0" * 32):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/library/%s/webm" % (self.port, picture), timeout=60)
            self.assertEqual(caught.exception.code, 404)


RED, GREEN = (230, 20, 20), (20, 200, 40)
SAYS_709 = ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1:range=tv"]


def flat(path, colour, size, seconds=1, fps=24, more=(), sound=()):
    """A film of one colour: BT.601 that says nothing, as ffmpeg writes by itself, or as `more` says."""
    made = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % size, "-r", str(fps), "-i", "-", *sound,
                           *more, "-c:v", "libopenh264", "-b:v", "6000000", "-pix_fmt", "yuv420p", path],
                          input=np.full((size[1], size[0], 3), colour, np.uint8).tobytes() * int(round(seconds * eval(str(fps)))))
    assert made.returncode == 0


def says(path):
    return next(line for line in streams(path) if line.startswith("Video: "))


def shown(path, at=0):
    """The colour a player shows in the middle of frame `at`: by what the film says; one that says
    nothing is BT.709 from 720 lines up, else BT.601."""
    about = says(path)
    size = [int(side) for side in re.search(r", (\d+)x(\d+)", about).groups()]
    matrix = "bt709" if "bt709" in about or size[1] >= 720 else "bt601"
    done = subprocess.run([FFMPEG, "-v", "error", "-i", path, "-vf", "trim=start_frame=%d,scale=in_color_matrix=%s,format=rgb24,crop=2:2" % (at, matrix), "-frames:v", "1", "-f", "rawvideo", "-"],
                          capture_output=True, check=True)
    return tuple(done.stdout[:3])


def heard(path):
    """The left channel of a film from the moment its pictures begin."""
    done = subprocess.run([FFMPEG, "-v", "error", "-i", path, "-vn", "-af", "aresample=48000:async=1:first_pts=0,pan=mono|c0=c0", "-f", "f32le", "-"], capture_output=True, check=True)
    return np.frombuffer(done.stdout, "<f4")


class FilmsTogetherTest(unittest.TestCase):
    """What an edit, a loop and a film of Motion keep of what they are made from."""

    setUp = motion_base.MotionTest.setUp
    tearDown = motion_base.MotionTest.tearDown
    ask = motion_base.MotionTest.ask
    edit = FilmEditorTest.edit
    post = FilmEditorTest.post
    clip = FilmEditorTest.clip
    film_file = FilmEditorTest.film_file

    def prepare(self):
        self.films = {}
        self.library = Library(self.folder)
        self.addCleanup(self.library.close)

    def film(self, name, size=(W, H), fps=24, seconds=1.0, colour=RED, params=None, sound=(), **made):
        path = os.path.join(self.library.images, name + ".making.mp4")
        flat(path, colour, size, seconds, fps, sound=sound, **made)
        rate = eval(str(fps))
        about = {"frames": int(round(seconds * rate)), "fps": round(rate, 3), "seconds": seconds, "sound": bool(sound)}
        self.films[name] = self.library.add_video(path, Image.new("RGB", size), dict({"prompt": name, "seed": 1}, **(params or {})), SHEET, about)["id"]
        return self.films[name]

    def tone(self, name, samples, rate=48000):
        path = os.path.join(self.library.images, name + ".making.flac")
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "-", "-c:a", "flac", path], input=samples.astype("<f4").tobytes(), check=True)
        return self.library.add_sound(path, Image.new("RGB", (8, 8)), {"prompt": name}, "%032x" % 92, {"seconds": len(samples) / rate, "rate": rate, "channels": 1})["id"]

    def made(self, clips, **edit):
        status, answer = self.edit(dict({"clips": clips}, **edit))
        self.assertEqual(status, 200, answer)
        return answer["film"], self.film_file(answer["film"])

    def near(self, seen, meant, most=4):
        self.assertLessEqual(max(abs(a - b) for a, b in zip(seen, meant)), most, (seen, meant))

    def test_the_colours_of_a_film_from_a_still(self):
        """[VIDEO-200] A film of Motion was BT.601 and did not say so: red 230 20 20 was shown as 246 38 18."""
        picture = self.library.add(Image.new("RGB", (1280, 720), RED), {"prompt": "red"}, "%032x" % 93)["id"]
        status, _, body = self.ask("/motion/keep", {"id": picture, "source": picture, "motion": {"move": "zoom", "seconds": 2, "size": 0}})
        self.assertEqual(status, 200, body)
        path = self.film_file(json.loads(body)["picture"])
        self.assertIn("tv, bt709/bt709/iec61966-2-1", says(path))
        self.near(shown(path), RED)
        # Saved from here it is as it was: WebM, GIF.
        for kind in ("webm", "gif"):
            saved = os.path.join(self.root, "saved." + kind)
            address = "http://127.0.0.1:%d/nyxdiffusion/library/%s/%s" % (self.port, json.loads(body)["picture"]["id"], kind)
            with urllib.request.urlopen(address, timeout=300) as answer, open(saved, "wb") as handle:
                handle.write(answer.read())
            if kind == "gif":
                with Image.open(saved) as gif:
                    self.near(gif.convert("RGB").getpixel((200, 100)), RED, 8)
            else:
                self.near(shown(saved), RED)

    def test_a_gif_of_a_film_that_does_not_say_its_colours(self):
        """[VIDEO-210] A camera's film in HD was read as BT.601; an old one of Motion's is that and stays so."""
        size = (1280, 720)
        as_709 = ("-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=unknown:color_primaries=unknown:color_trc=unknown:range=unknown")
        self.film("camera", size, more=as_709, params={"imported": "a.mp4"})
        self.assertNotIn("bt709", says(self.film_file({"id": self.films["camera"]})))
        self.film("old motion", size, params={"motion": {"move": "zoom"}})
        for name in ("camera", "old motion"):
            saved = os.path.join(self.root, "saved.gif")
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/library/%s/gif" % (self.port, self.films[name]), timeout=300) as answer, open(saved, "wb") as handle:
                handle.write(answer.read())
            with Image.open(saved) as gif:
                self.near(gif.convert("RGB").getpixel((200, 100)), RED, 8)

    def test_the_colours_of_films_joined_and_looped(self):
        """[VIDEO-200] What a player shows of each clip is what it shows of the film made of them."""
        size = (1280, 720)
        self.film("marked", size, more=SAYS_709)
        self.film("camera", size, colour=GREEN)
        self.film("old motion", size, colour=GREEN, params={"motion": {"move": "zoom"}})
        self.near(shown(self.film_file({"id": self.films["marked"]})), RED)
        camera = shown(self.film_file({"id": self.films["camera"]}))
        self.near(camera, (6, 174, 35))
        for first in ("camera", "old motion", "marked"):
            order = [first] + [name for name in self.films if name != first]
            film, path = self.made([self.clip(name, 0, 1) for name in order])
            self.assertIn("bt709", says(path))
            meant = {"marked": RED, "camera": camera, "old motion": GREEN}
            for at, name in enumerate(order):
                self.near(shown(path, at * 24 + 12), meant[name], 5)
        for name, meant in (("marked", RED), ("camera", camera)):
            for how in ("blend", "bounce"):
                status, _, body = self.ask("/video/loop", {"id": self.films[name], "loop": {"how": how, "blend": 0.2}})
                self.assertEqual(status, 200, body)
                path = self.film_file(json.loads(body)["film"])
                self.assertIn("bt709", says(path))
                self.near(shown(path), meant)

    def test_fifty_clips_are_one_film(self):
        """[VIDEO-201] From the 41st clip on Windows refused the command: it was too long."""
        self.film("short", seconds=1)
        film, path = self.made([self.clip("short", 0, 0.5)] * 50)
        self.assertEqual(film["video"]["frames"], 600)
        self.assertEqual(len(frames_of(path, W, H)), 600)

    def test_music_over_loud_sound_is_not_cut_off(self):
        """[VIDEO-203] The sum of the two went over the top: a quarter of it was flat."""
        at = np.arange(48000 * 3) / 48000
        loud = ["-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=48000,volume=17dB", "-c:a", "aac", "-b:a", "128k"]
        self.film("loud", seconds=3, sound=loud)
        self.film("calm", seconds=3, sound=["-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=48000", "-c:a", "aac", "-b:a", "128k"])
        music = self.tone("loud music", 0.9 * np.sin(2 * np.pi * 523 * at))
        for volume in (1, 2):
            sound = heard(self.made([self.clip("loud", 0, 3)], music={"id": music, "volume": volume})[1])
            self.assertLess(np.abs(sound).max(), 0.95, volume)
            self.assertGreater(np.abs(sound).max(), 0.8, volume)
        # Louder than it was made, alone: the same.
        self.assertLess(np.abs(heard(self.made([self.clip("loud", 0, 3)], sound=False, music={"id": music, "volume": 2})[1])).max(), 0.95)
        # A mix that fits is as loud as it was: 0.125 and a quarter of 0.9, each of one channel spread over two.
        sound = heard(self.made([self.clip("calm", 0, 3)], music={"id": music, "volume": 0.25})[1])[4800:-4800]
        self.assertAlmostEqual(float(np.sqrt((sound ** 2).mean())), np.sqrt((0.125 ** 2 + 0.225 ** 2) / 4), delta=0.002)

    def test_the_best_clip_gives_the_size_and_the_rate(self):
        """[VIDEO-204] The first clip gave both: a small slow one first took a third of the pictures of the rest and their size."""
        self.film("small", (320, 180), 16)
        self.film("large", (1280, 720), 24)
        clips = [self.clip("small", 0, 1), self.clip("large", 0, 1)]
        film, path = self.made(clips)
        self.assertEqual((film["width"], film["height"], film["video"]["fps"], film["video"]["frames"]), (1280, 720, 24, 48))
        self.assertIn("1280x720", says(path))
        for shape, size in (("film", (1280, 720)), ("9:16", (720, 1280))):
            status, _, body = self.post("/video/edit/size", {"clips": clips, "shape": shape})
            self.assertEqual((status, json.loads(body)), (200, {"width": size[0], "height": size[1], "fps": 24}))
        status, _, body = self.post("/video/edit/size", {"clips": [self.clip("small", 0, 1), {"id": "0" * 32, "from": 0, "to": 1}]})
        self.assertEqual((status, json.loads(body)), (404, {"error": "Clip 2: that video is not in the library."}))

    def test_a_rate_of_the_cinema_stays(self):
        """[VIDEO-205] 23.976 pictures a second became 24, in an edit and in a loop."""
        self.film("cinema", fps="24000/1001", seconds=2.002)
        film, path = self.made([self.clip("cinema", 0, 2)])
        self.assertEqual(film["video"]["fps"], 23.976)
        self.assertIn("23.98 fps", says(path))
        status, _, body = self.ask("/video/loop", {"id": self.films["cinema"], "loop": {"trim": False}})
        self.assertEqual((status, json.loads(body)["film"]["video"]["fps"]), (200, 23.976))
        self.assertIn("23.98 fps", says(self.film_file(json.loads(body)["film"])))

    def test_picture_and_sound_of_a_clip_begin_together(self):
        """[VIDEO-206] Cut between two frames the picture began up to a frame after the sound."""
        path = os.path.join(self.library.images, "flash.making.mp4")
        frames = np.zeros((48, H, W, 3), np.uint8)
        frames[24] = 255  # white for one picture at 1 s, with a beep
        sound = os.path.join(self.root, "beep.wav")
        at = np.arange(96000) / 48000
        beep = np.where((at >= 1) & (at < 1 + 1 / 24), 0.5 * np.sin(2 * np.pi * 1000 * (at - 1)), 0)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "f32le", "-ar", "48000", "-ac", "1", "-i", "-", sound], input=beep.astype("<f4").tobytes(), check=True)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % (W, H), "-r", "24", "-i", "-", "-i", sound, "-c:v", "libopenh264", "-b:v", "3000000",
                        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", path], input=frames.tobytes(), check=True)
        self.films["flash"] = self.library.add_video(path, Image.new("RGB", (W, H)), {"prompt": "flash"}, SHEET, {"frames": 48, "fps": 24, "seconds": 2, "sound": True})["id"]
        for start in (0.1, 0.3, 0.7):
            path = self.made([self.clip("flash", start, 1.9)])[1]
            white = next(i for i, frame in enumerate(frames_of(path, W, H)) if frame.mean() > 120) / 24
            begun = int(np.argmax(np.abs(heard(path)) > 0.1)) / 48000
            self.assertLess(abs(begun - white), 0.004, start)

    def test_a_cut_does_not_click(self):
        """[VIDEO-206] A tone cut near its top and begun again at zero jumped in one sample."""
        tone = ["-f", "lavfi", "-i", "sine=frequency=100:duration=2:sample_rate=48000,volume=12dB", "-c:a", "aac", "-b:a", "128k"]
        self.film("tone", seconds=2, sound=tone)
        step = np.abs(np.diff(heard(self.film_file({"id": self.films["tone"]}))[4800:-4800])).max()
        cut = np.abs(np.diff(heard(self.made([self.clip("tone", 0, 13 / 24), self.clip("tone", 15 / 24, 1.5)])[1])[4800:-4800])).max()
        self.assertLess(cut, 3 * step)
        # One film cut in two and played through is not touched.
        whole = heard(self.made([self.clip("tone", 0, 1), self.clip("tone", 1, 2)])[1])
        self.assertGreater(np.abs(whole[48000 - 480:48000 + 480]).max(), 0.95 * np.abs(whole[24000:24960]).max())

    def test_a_loop_keeps_the_sound(self):
        """[VIDEO-207] A loop of a film with sound was silent. Played back and forth it still is."""
        tone = ["-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=48000", "-c:a", "aac"]
        self.film("sings", seconds=3, sound=tone)
        status, _, body = self.ask("/video/loop", {"id": self.films["sings"], "loop": {"blend": 0.5, "trim": False}})
        film = json.loads(body)["film"]
        self.assertEqual((status, film["video"]["frames"], film["video"]["sound"]), (200, 60, True))
        path = self.film_file(film)
        sound = heard(path)
        self.assertAlmostEqual(len(sound) / 48000, 2.5, delta=0.05)
        self.assertGreater(np.sqrt((sound[2400:-2400].reshape(-1, 2400)[:40] ** 2).mean(axis=1)).min(), 0.02)
        self.assertEqual(len(frames_of(path, W, H)), 60)
        status, _, body = self.ask("/video/loop", {"id": self.films["sings"], "loop": {"how": "bounce"}})
        self.assertEqual((status, json.loads(body)["film"]["video"]["sound"]), (200, None))
        self.assertEqual(len(streams(self.film_file(json.loads(body)["film"]))), 1)
        self.assertFalse([name for name in os.listdir(os.path.join(self.folder, "images")) if name.endswith(".sound.mp4")])


class TimelineTest(unittest.TestCase):
    """One timeline in whole frames of the finished film: the preview, the film, its titles, its sound
    and the .srt all take their times from it."""

    setUp = motion_base.MotionTest.setUp
    tearDown = motion_base.MotionTest.tearDown
    ask = motion_base.MotionTest.ask
    edit = FilmEditorTest.edit
    post = FilmEditorTest.post
    film_file = FilmEditorTest.film_file
    prepare = FilmsTogetherTest.prepare
    film = FilmsTogetherTest.film
    made = FilmsTogetherTest.made

    def line(self, rate=24, count=20, seconds=0.3, speed=1, fade=0, other=None):
        """`count` short clips of a silent black film, then a second of a grey one that sounds, a title over its first half."""
        black = self.film("black", fps=other or rate, seconds=3, colour=(0, 0, 0))
        grey = self.film("grey", fps=rate, seconds=1, colour=(110, 110, 110), sound=("-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac"))
        clips = [{"id": black, "from": 0, "to": seconds * speed, "speed": speed, "fade": fade if i else 0} for i in range(count)] + [{"id": grey, "from": 0, "to": 1}]
        starts = count * seconds - (count - 1) * fade
        return {"clips": clips, "titles": [{"text": "HHHH", "from": starts, "to": starts + 0.5, "place": "top", "size": "large"}]}, starts

    def measured(self, path, rate):
        """How many pictures a film has and, in seconds, where the grey clip begins, where the title is and where the sound begins."""
        frames = frames_of(path, W, H)
        grey = [at for at, frame in enumerate(frames) if frame[H - 4, 4, 0] > 55]
        titled = [at for at, frame in enumerate(frames) if frame[: H // 2].max() > 190]
        loud = np.flatnonzero(np.abs(heard(path)) > 0.03)
        return {"frames": len(frames), "cut": grey[0] / rate, "title": titled[0] / rate, "off": (titled[-1] + 1) / rate, "sound": loud[0] / 48000}

    def both(self, edit, rate, small):
        record, path = self.made(edit["clips"], titles=edit["titles"])
        status, _, body = self.post("/video/edit/preview", edit)
        self.assertEqual(status, 200, body[:200])
        look = os.path.join(self.root, "look.mp4")
        with open(look, "wb") as handle:
            handle.write(body)
        film, preview = self.measured(path, rate), self.measured(look, small)
        if os.environ.get("NYXD_SAY"):
            print("\n", self._testMethodName, "record", record["video"], "\n film", film, "\n preview", preview)
        return record["video"], film, preview

    def same(self, edit, starts, rate, small):
        about, film, preview = self.both(edit, rate, small)
        self.assertEqual(about["frames"], film["frames"])
        self.assertLessEqual(abs(film["frames"] / rate - starts - 1), 0.5 / rate + 1e-6)
        self.assertLessEqual(abs(film["cut"] - starts), 0.5 / rate + 1e-6)
        # In the film the title comes with the clip it is laid over, to the frame.
        self.assertEqual(film["title"], film["cut"])
        self.assertAlmostEqual(film["off"] - film["title"], 0.5, delta=1.01 / rate)
        for name in ("cut", "title", "off"):
            self.assertLessEqual(abs(preview[name] - film[name]), 1 / small + 1e-6, (name, film, preview))
        self.assertLessEqual(abs(preview["frames"] / small - film["frames"] / rate), 1 / small + 1e-6)
        for seen in (film, preview):
            self.assertLessEqual(abs(seen["sound"] - film["cut"]), 0.03, seen)
        return film

    def test_twenty_short_clips(self):
        """[VIDEO-216] 20 clips of 0.3 seconds and one of a second: promised 7 seconds, the preview's cut stood at
        6.667, the film's at 5.833, the title at 6."""
        edit, starts = self.line()
        film = self.same(edit, starts, 24, 12)
        self.assertEqual((film["frames"], film["cut"]), (168, 6.0))

    def test_speeds_crossfades_and_unlike_rates(self):
        """[VIDEO-217] The same with speeds, crossfades and films of unlike frame rates. Crossfades of a picture or two
        lost the clips before them: the preview had 18 pictures of 72."""
        edit, starts = self.line(rate=30, count=14, seconds=0.45, speed=1.5, fade=0.1, other=16)
        self.same(edit, starts, 30, 12)

    def test_the_srt_is_of_the_film(self):
        """[VIDEO-218] The .srt says the times of the finished film's pictures."""
        edit, starts = self.line(count=5, seconds=0.31)
        edit["titles"][0]["text"] = " one\ntwo "
        status, kind, body = self.post("/video/edit/srt", edit)
        self.assertEqual((status, kind), (200, "application/x-subrip"), body[:200])
        # 1.55 seconds are 37.2 pictures of 24 a second: 37; half a second on, 49.2: 49. Never after the picture itself.
        self.assertEqual(body.decode("utf-8"), "1\n00:00:01,541 --> 00:00:02,041\none\ntwo\n")
        status, _, body = self.post("/video/edit/srt", {"clips": [{"id": "0" * 32, "from": 0, "to": 1}]})
        self.assertEqual((status, json.loads(body)), (404, {"error": "Clip 1: that video is not in the library."}))


if __name__ == "__main__":
    unittest.main()
