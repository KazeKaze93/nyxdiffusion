"""A video of one's own taken into the library (server film_import.rs; videos_import in lib.rs).

Held: of any length, upright, with its sound, on a sheet of its own, under the name of its file;
how far it is can be asked and it can be stopped; a page that leaves stops it too; whatever is
refused says why and leaves no file behind."""

import http.client
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import test_motion_rust as motion_base  # noqa: E402
from test_motion_rust import FFMPEG, frames_of  # noqa: E402


def setUpModule():
    motion_base.setUpModule()


def tearDownModule():
    motion_base.tearDownModule()


H264 = ("-c:v", "libopenh264", "-b:v", "1000000", "-pix_fmt", "yuv420p")


class FilmImportTest(motion_base.Served):
    def setUp(self):
        self.mine = tempfile.TemporaryDirectory()
        self.addCleanup(self.mine.cleanup)
        super().setUp()

    def made(self, name, *args):
        """The bytes of a file ffmpeg writes from its own sources."""
        path = os.path.join(self.mine.name, name)
        subprocess.run([FFMPEG, "-v", "error", "-y"] + list(args) + [path], check=True)
        with open(path, "rb") as handle:
            return handle.read()

    def call(self, method, path, body=None):
        asked = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        try:
            asked.request(method, "/nyxdiffusion" + path, body)
            answer = asked.getresponse()
            return answer.status, json.loads(answer.read())
        finally:
            asked.close()

    def take(self, data, query="name=film.mp4"):
        return self.call("POST", "/videos/import?" + query, data)

    def left(self):
        return [name for name in os.listdir(os.path.join(self.folder, "images")) if ".taking" in name or ".making" in name]

    def test_a_video_is_kept_whole_with_its_sound(self):
        """[VIDEO-074] Longer than the minute Face takes, on a sheet of its own, under its name."""
        given = self.made("long.mp4", "-f", "lavfi", "-i", "testsrc=s=64x48:r=5:d=70", "-f", "lavfi", "-i", "sine=duration=70", *(H264 + ("-c:a", "aac")))
        status, answer = self.take(given, "name=C%3A%5Cphone%5Cmy%20day.MOV")
        self.assertEqual(status, 200, answer)
        film = answer["film"]
        self.assertEqual((film["width"], film["height"], film["video"]["frames"], film["video"]["fps"], film["video"]["seconds"], film["video"]["sound"]), (64, 48, 350, 5, 70, True))
        self.assertEqual((film["params"]["prompt"], film["params"]["imported"], film["kind"], answer["short"]), ("my day", "C:\\phone\\my day.MOV", "draft", None))
        listed = self.call("GET", "/videos")[1]["sheets"]
        self.assertEqual([one["id"] for one in listed[0]["pictures"]], [film["id"]])
        # Its beginning alone, as Fix's Face takes it.
        status, answer = self.take(given, "name=a.mp4&seconds=2")
        self.assertEqual((status, answer["film"]["video"]["frames"]), (200, 10), answer)
        self.assertEqual(self.left(), [])

    def test_a_beep_in_silence_comes_in(self):
        """[VIDEO-208] One channel at 192 kbit/s: ffmpeg's AAC never ended on it, and the video never came in."""
        beep = "aevalsrc='if(between(t,1,1.0416667),0.5*sin(2*PI*1000*(t-1)),0)':s=48000:d=2"
        given = self.made("beep.mkv", "-f", "lavfi", "-i", "testsrc=s=64x48:r=10:d=2", "-f", "lavfi", "-i", beep, *(H264 + ("-c:a", "pcm_s16le")))
        status, answer = self.take(given, "name=beep.mkv")
        self.assertEqual((status, answer["film"]["video"]["sound"], answer["film"]["video"]["seconds"]), (200, True, 2), answer)
        path = os.path.join(self.folder, "images", answer["film"]["id"] + ".mp4")
        heard = np.frombuffer(subprocess.run([FFMPEG, "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-"], capture_output=True, check=True).stdout, "<f4")
        self.assertAlmostEqual(float(np.abs(heard).max()), 0.5, delta=0.1)
        self.assertAlmostEqual(int(np.argmax(np.abs(heard) > 0.1)) / 48000, 1, delta=0.005)

    def test_a_video_too_large_to_be_written_is_made_smaller(self):
        """[VIDEO-209] OpenH264 takes no more than 3840 x 2160 pixels: a video of 3840 x 2880 was called unreadable."""
        given = self.made("large.mkv", "-f", "lavfi", "-i", "testsrc=s=3840x2880:r=2:d=1", "-pix_fmt", "yuv420p", "-c:v", "ffv1")
        status, answer = self.take(given, "name=large.mkv")
        self.assertEqual((status, answer.get("film", {}).get("width"), answer.get("film", {}).get("height"), answer.get("smaller")), (200, 3542, 2656, True), answer)

    def test_a_phone_s_film_is_taken_in_as_it_was_held(self):
        """[VIDEO-061] A phone held upright writes a lying film and how far to turn it."""
        film = self.made("lying.mp4", "-f", "lavfi", "-i", "color=red:s=32x64:r=12:d=0.5[a];color=blue:s=64x64:r=12:d=0.5[b];[a][b]hstack", *H264)
        one, less = 0x10000, 0xFFFF0000
        # The turn (clockwise) as the file's matrix says it; where the red side is then.
        for matrix, size, red, blue in (((one, 0, 0, one), (96, 64), (10, 32), (80, 32)),
                                        ((0, one, less, 0), (64, 96), (32, 10), (32, 80)),
                                        ((less, 0, 0, less), (96, 64), (85, 32), (15, 32)),
                                        ((0, less, one, 0), (64, 96), (32, 85), (32, 15))):
            at = film.index(b"tkhd") + 4 + 40
            a, b, c, d = matrix
            status, answer = self.take(film[:at] + struct.pack(">9I", a, b, 0, c, d, 0, 0, 0, 0x40000000) + film[at + 36:])
            self.assertEqual(status, 200, answer)
            self.assertEqual((answer["film"]["width"], answer["film"]["height"]), size, matrix)
            frame = frames_of(os.path.join(self.folder, "images", answer["film"]["id"] + ".mp4"), *size)[0].astype(int)
            self.assertGreater(frame[red[1], red[0]][0], 150, matrix)
            self.assertGreater(frame[blue[1], blue[0]][2], 150, matrix)

    def test_what_is_no_video_is_refused_and_leaves_nothing(self):
        """[VIDEO-075] Each refusal in words."""
        still = self.made("still.png", "-f", "lavfi", "-i", "color=red:s=64x64", "-frames:v", "1")
        song = self.made("song.mp3", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "libmp3lame") if b"libmp3lame" in subprocess.run([FFMPEG, "-hide_banner", "-encoders"], capture_output=True).stdout else self.made("song.wav", "-f", "lavfi", "-i", "sine=duration=1")
        before = len(self.call("GET", "/videos")[1]["sheets"])
        for data, why in ((b"", "That file is empty."), (b"not a film at all", "That file is not a readable video."), (song, "That file is not a readable video."), (still, "That file is a still picture, not a video.")):
            self.assertEqual(self.take(data), (400, {"error": why}))
        self.assertEqual(self.left(), [])
        self.assertEqual(len(self.call("GET", "/videos")[1]["sheets"]), before)

    def begun(self, token, size=10 ** 9, headers=()):
        """A request that has sent only a part of its video."""
        asked = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        asked.putrequest("POST", "/nyxdiffusion/videos/import?name=big.mp4&take=" + token)
        asked.putheader("Content-Length", str(size))
        asked.endheaders()
        asked.send(b"x" * 10 ** 6)
        return asked

    def until(self, what):
        for _ in range(2000):
            if what():
                return
            time.sleep(0.03)
        self.fail("it did not come to that")

    def test_a_video_on_its_way_is_told_and_stopped(self):
        """[VIDEO-076] By its token; a page that closed stops its own."""
        asked = self.begun("one")
        # What was sent comes in pieces.
        self.until(lambda: self.call("GET", "/videos/import?take=one")[1] == {"copied": 0.001, "written": 0.0})
        self.assertEqual(len(self.left()), 1)
        self.assertEqual(self.call("POST", "/videos/import/stop", json.dumps({"take": "one"}))[0], 200)
        asked.send(b"x" * 1000)
        answer = asked.getresponse()
        self.assertEqual((answer.status, json.loads(answer.read())["error"]), (400, "The video was not added: it was stopped."))
        asked.close()
        self.until(lambda: not self.left())
        asked = self.begun("two")
        self.until(lambda: len(self.left()) == 1)
        asked.close()
        self.until(lambda: not self.left())
        self.assertEqual(self.call("GET", "/videos/import?take=two")[1], {"copied": 0, "written": 0})
        # Stopped, or left, while it is written.
        slow = self.made("slow.webm", "-f", "lavfi", "-i", "testsrc=s=1280x720:r=30:d=30", "-c:v", "libvpx-vp9", "-b:v", "1M", "-cpu-used", "8", "-deadline", "realtime", "-row-mt", "1")
        told = {}
        worker = threading.Thread(target=lambda: told.update(answer=self.take(slow, "name=slow.webm&take=three")))
        worker.start()
        self.until(lambda: self.call("GET", "/videos/import?take=three")[1]["written"] > 0)
        self.call("POST", "/videos/import/stop", json.dumps({"take": "three"}))
        worker.join(60)
        self.assertEqual(told["answer"], (400, {"error": "The video was not added: it was stopped."}))
        self.assertEqual(self.left(), [])

    def test_one_there_is_no_room_for_is_not_begun(self):
        """[VIDEO-077] [VIDEO-191] Asked before a byte of it is written, for the file and for the copy made of it."""
        asked = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        asked.putrequest("POST", "/nyxdiffusion/videos/import?name=big.mp4")
        asked.putheader("Content-Length", str(1 << 60))
        asked.endheaders()
        answer = asked.getresponse()
        said = json.loads(answer.read())["error"]
        self.assertEqual(answer.status, 400)
        self.assertRegex(said, r"^There is not enough room for this video: it needs 2147483649\.0 GB, and the disk has [\d.]+ GB free\.$")
        asked.close()
        self.assertEqual(self.left(), [])


if __name__ == "__main__":
    unittest.main()
