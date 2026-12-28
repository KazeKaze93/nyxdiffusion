"""Fix's Face: a face moved as a face in a film moves (nyxdiffusion/portrait.py), its routes and
the films taken in from outside to move faces by."""
import os
import shutil
import struct
import sys
import tempfile
import time
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import portrait, video  # noqa: E402
from nyxdiffusion.host import FakeHost, Host  # noqa: E402
from nyxdiffusion.liveportrait import crop  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def write_film(path, frames=12, fps=12, size=(48, 32), sound=False):
    """A small film, red growing brighter, with a tone as its sound when asked."""
    import av

    with av.open(path, "w") as out:
        stream = out.add_stream("libx264", rate=fps)
        stream.width, stream.height, stream.pix_fmt = size[0], size[1], "yuv420p"
        heard = None
        if sound:
            heard = out.add_stream("aac", rate=16000)
            heard.layout = "mono"
        for index in range(frames):
            picture = Image.new("RGB", size, (80 + index * 10, 20, 20))
            for packet in stream.encode(av.VideoFrame.from_image(picture)):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
        if heard is not None:
            samples = int(16000 * frames / float(fps))
            tone = (np.sin(np.arange(samples) / 8.0) * 0.3).astype(np.float32)[None, :]
            frame = av.AudioFrame.from_ndarray(tone, format="fltp", layout="mono")
            frame.sample_rate = 16000
            for packet in heard.encode(frame):
                out.mux(packet)
            for packet in heard.encode():
                out.mux(packet)


class PartsTest(unittest.TestCase):
    def test_the_request_is_made_safe(self):
        self.assertEqual(portrait.clean({"id": "a", "source": "b", "film": "c", "strength": 1.5, "sound": False}),
                         {"id": "a", "source": "b", "film": "c", "strength": 1.5, "sound": False})
        # The version is the picture itself when none is named; the sound comes along unless refused.
        self.assertEqual(portrait.clean({"id": "a"}), {"id": "a", "source": "a", "film": "", "strength": 1.0, "sound": True})
        for wrong, kept in ((99, 2.0), (-3, 0.25), ("x", 1.0), (None, 1.0), (float("nan"), 1.0), ("0.5", 0.5)):
            self.assertEqual(portrait.clean({"strength": wrong})["strength"], kept, wrong)
        self.assertTrue(portrait.clean({"sound": "no"})["sound"])
        self.assertEqual(portrait.clean(None)["id"], "")

    def test_at_most_a_minute_of_a_film_is_taken(self):
        self.assertEqual(portrait.most_frames(24), 1440)
        self.assertEqual(portrait.most_frames(30), 1800)
        self.assertEqual(portrait.most_frames(240), 3600)  # no more than 60 a second
        self.assertEqual((portrait.most_frames(0), portrait.most_frames(None)), (1440, 1440))
        self.assertEqual(portrait.most_frames(0.5), 60)

    def test_the_files_still_missing_are_named(self):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        self.assertEqual(portrait.missing(""), list(portrait.FILES))
        self.assertEqual(portrait.missing(folder), list(portrait.FILES))
        for name in portrait.FILES[:-1]:
            open(os.path.join(folder, name), "wb").close()
        self.assertEqual(portrait.missing(folder), ["landmark.onnx"])
        open(os.path.join(folder, "landmark.onnx"), "wb").close()
        self.assertEqual(portrait.missing(folder), [])

    def test_a_square_is_cut_around_a_face(self):
        cut = portrait.square_around((100, 50, 200, 250), 224)
        # The box's centre goes to the square's centre; its longer side (200) is 1.4 times as large.
        centre = cut[:, :2] @ np.array([150.0, 150.0]) + cut[:, 2]
        self.assertTrue(np.allclose(centre, [112, 112]))
        self.assertAlmostEqual(float(cut[0, 0]), 224 / 280.0, places=5)
        back = portrait.inverse(cut)
        self.assertTrue(np.allclose(back[:2, :2] @ [112, 112] + back[:2, 2], [150, 150], atol=1e-3))
        # A box with no size is not a division by nothing.
        self.assertTrue(np.isfinite(portrait.square_around((10, 10, 10, 10), 224)).all())

    def test_sides_are_made_even_for_the_film(self):
        self.assertEqual(portrait.even(725, 725), (724, 724))
        self.assertEqual(portrait.even(1344, 1728), (1344, 1728))
        self.assertEqual(portrait.even(1, 3), (0, 2))

    def test_the_face_is_put_back_through_its_mask(self):
        picture = np.full((40, 60, 3), 10, dtype=np.uint8)
        face = np.ones((portrait.FACE, portrait.FACE, 3), dtype=np.float32)
        mask = np.zeros((portrait.FACE, portrait.FACE), dtype=np.float32)
        mask[:, : portrait.FACE // 2] = 1.0
        # The face drawn at 512 shrunk into the top-left 20 × 20 of the picture.
        to_picture = np.array([[20.0 / portrait.FACE, 0, 0], [0, 20.0 / portrait.FACE, 0], [0, 0, 1]])
        made = portrait.paste(picture, face, to_picture, mask)
        self.assertEqual((made.shape, made.dtype), (picture.shape, np.uint8))
        self.assertEqual(made[10, 4].tolist(), [255, 255, 255])  # under the mask: the face
        self.assertEqual(made[10, 16].tolist(), [10, 10, 10])    # beside it: the picture
        self.assertEqual(made[30, 40].tolist(), [10, 10, 10])    # outside the face: the picture
        # The picture handed in is left as it was.
        self.assertEqual(int(picture.max()), 10)

    def test_the_mask_is_lifeportraits_own(self):
        mask = portrait.mask_template()
        self.assertEqual(mask.shape, (portrait.FACE, portrait.FACE))
        self.assertGreater(float(mask[256, 256]), 0.99)
        self.assertLess(float(mask[0, 0]), 0.01)

    def test_only_the_203_points_of_liveportrait_are_read(self):
        points = np.zeros((203, 2), dtype=np.float32)
        points[:, 0] = np.linspace(100, 200, 203)
        points[:, 1] = np.linspace(100, 220, 203)
        self.assertEqual(crop.parse_pt2_from_pt_x(points).shape, (2, 2))
        with self.assertRaises(ValueError):
            crop.parse_pt2_from_pt_x(np.zeros((106, 2), dtype=np.float32))


class ComfyHostTest(unittest.TestCase):
    """What ComfyHost says LivePortrait still needs, with ComfyUI's folders stubbed."""

    def setUp(self):
        import types

        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.first, self.second = os.path.join(self.root, "a"), os.path.join(self.root, "b")
        for folder in (self.first, self.second):
            os.makedirs(folder)
        folders = {"liveportrait": [self.first, self.second]}
        stub = types.SimpleNamespace(get_folder_paths=lambda kind: folders[kind])
        previous = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = stub
        self.addCleanup(lambda: sys.modules.__setitem__("folder_paths", previous) if previous else sys.modules.pop("folder_paths", None))
        from nyxdiffusion import comfy, detail

        self.host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        self.found = []
        self.host.detectors = lambda: list(self.found)
        available = detail.available
        detail.available = lambda: True
        self.addCleanup(setattr, detail, "available", available)

    def fill(self, folder, names):
        for name in names:
            open(os.path.join(folder, name), "wb").close()

    def test_what_is_missing_is_said_until_all_is_there(self):
        said = self.host.portrait_missing()
        self.assertIn(self.first, said)
        self.assertIn("Kijai/LivePortrait_safetensors", said)
        self.assertIn("landmark.onnx", said)
        # The folder that has every file wins over the first one.
        self.fill(self.first, portrait.FILES[:2])
        self.fill(self.second, portrait.FILES)
        self.assertEqual(self.host.portrait_folder(), self.second)
        self.assertIn("face detector", self.host.portrait_missing())
        self.found = ["D:/m/hand_yolov8s.pt", "D:/m/face_yolov8s.pt", "D:/m/Face_yolov8m.pt"]
        self.assertEqual(self.host.portrait_missing(), "")
        # The larger face model first; a hand detector never.
        self.assertEqual(self.host._face_detector(), "D:/m/Face_yolov8m.pt")
        self.found = ["D:/m/hand_yolov8s.pt"]
        self.assertIn("face detector", self.host.portrait_missing())

    def test_the_folder_is_registered(self):
        from nyxdiffusion import engine

        class Paths(object):
            models_dir = os.path.join("m", "models")
            folder_names_and_paths = {}
        engine.colour_folder(Paths)
        self.assertEqual(Paths.folder_names_and_paths["liveportrait"],
                         ([os.path.join("m", "models", "liveportrait")], {".safetensors", ".onnx"}))
        self.assertIn(("liveportrait", ("LivePortrait",)), engine.SM_LAYOUT)


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def works(self, host):
        return Works(host, os.path.join(self.root, "data"))

    def wait(self, works, job_id):
        for _ in range(400):
            job = works.queue.get(job_id)
            if job is not None and job.state in ("done", "failed", "cancelled"):
                return job
            time.sleep(0.02)
        self.fail("the job did not end")

    def film(self, works, sound=False, frames=12, name="face.mp4"):
        path = os.path.join(self.root, os.path.basename(name))
        write_film(path, frames=frames, sound=sound)
        with open(path, "rb") as handle:
            status, answer = works.answer_portrait_film(handle.read(), {"name": name})
        self.assertEqual(status, 200, answer)
        return answer["film"]

    def test_a_host_without_it_says_what_is_needed(self):
        host = FakeHost()
        host.films = False
        works = self.works(host)
        self.assertEqual(works.answer_portrait_state(), (200, {"missing": "A face is moved only on ComfyUI and in NyxDiffusion's own app."}))
        picture = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a face"}, "pictures")
        film = self.film(works)
        status, answer = works.answer_portrait({"id": picture["id"], "film": film["id"]})
        self.assertEqual((status, answer["error"]), (400, Host.portrait_missing(host)))
        self.assertEqual(works.queue.list() if hasattr(works.queue, "list") else [], [])

    def test_a_film_from_outside_is_taken_in(self):
        works = self.works(FakeHost())
        film = self.film(works, sound=True, frames=15, name="C:/phone/my face.MOV")
        self.assertEqual((film["video"]["frames"], film["video"]["fps"], film["video"]["seconds"], film["video"]["sound"]),
                         (15, 12, 1.25, True))
        self.assertEqual((film["params"]["prompt"], film["params"]["imported"]), ("my face", "C:/phone/my face.MOV"))
        self.assertEqual((film["width"], film["height"]), (48, 32))
        path = works.video_file(film["id"])[0]
        self.assertTrue(os.path.isfile(path))
        import av

        with av.open(path) as opened:
            self.assertEqual(opened.streams.video[0].codec_context.name, "h264")
            self.assertEqual(len(opened.streams.audio), 1)
        # A film with no sound stays without one; the Video station lists both.
        quiet = self.film(works, name="quiet.mp4")
        self.assertFalse(quiet["video"]["sound"])
        listed = [one["id"] for sheet in works.answer_videos()[1]["sheets"] for one in sheet["pictures"]]
        self.assertEqual(sorted(listed), sorted([film["id"], quiet["id"]]))
        # Nothing left behind.
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith((".taking", ".making.mp4", ".pictures.mp4"))])

    def test_a_phone_s_film_is_taken_in_as_it_was_held(self):
        """[VIDEO-061] A phone held upright writes a lying film and how far to turn it."""
        import av

        lying = os.path.join(self.root, "lying.mp4")
        with av.open(lying, "w") as out:  # its left third red, the rest blue
            stream = out.add_stream("libx264", rate=12)
            stream.width, stream.height, stream.pix_fmt = 96, 64, "yuv420p"
            picture = Image.new("RGB", (96, 64), (20, 20, 220))
            picture.paste((220, 20, 20), (0, 0, 32, 64))
            for _ in range(6):
                out.mux(stream.encode(av.VideoFrame.from_image(picture)))
            out.mux(stream.encode())
        with open(lying, "rb") as handle:
            film = handle.read()
        one, less = 0x10000, 0xFFFF0000
        works = self.works(FakeHost())
        # The turn (clockwise) as the file's matrix says it; where the red side is then.
        for matrix, size, red, blue in (((one, 0, 0, one), (96, 64), (10, 32), (80, 32)),
                                        ((0, one, less, 0), (64, 96), (32, 10), (32, 80)),
                                        ((less, 0, 0, less), (96, 64), (85, 32), (15, 32)),
                                        ((0, less, one, 0), (64, 96), (32, 85), (32, 15))):
            at = film.index(b"tkhd") + 4 + 40
            a, b, c, d = matrix
            turned = film[:at] + struct.pack(">9I", a, b, 0, c, d, 0, 0, 0, 0x40000000) + film[at + 36:]
            status, answer = works.answer_portrait_film(turned, {"name": "phone.mov"})
            self.assertEqual(status, 200, answer)
            self.assertEqual((answer["film"]["width"], answer["film"]["height"]), size, matrix)
            with av.open(works.video_file(answer["film"]["id"])[0]) as opened:
                frame = next(opened.decode(video=0))
                self.assertEqual((frame.width, frame.height, frame.rotation), size + (0,))
                shown = frame.to_image()
            self.assertGreater(shown.getpixel(red)[0], 150, matrix)
            self.assertGreater(shown.getpixel(blue)[2], 150, matrix)

    def test_a_file_that_is_no_film_is_refused(self):
        works = self.works(FakeHost())
        self.assertEqual(works.answer_portrait_film(b"", {"name": "x.mp4"}), (400, {"error": "That file is empty."}))
        status, answer = works.answer_portrait_film(b"not a film at all", {"name": "x.mp4"})
        self.assertEqual((status, answer["error"]), (400, "That file is not a readable video."))
        buffer = os.path.join(self.root, "still.png")
        Image.new("RGB", (8, 8)).save(buffer)
        with open(buffer, "rb") as handle:
            status, answer = works.answer_portrait_film(handle.read(), None)
        self.assertEqual((status, answer["error"]), (400, "That file is a still picture, not a video."))
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith((".taking", ".making.mp4", ".pictures.mp4"))])

    def test_only_the_first_minute_of_a_long_film_is_taken(self):
        original = portrait.MOST_SECONDS
        portrait.MOST_SECONDS = 0.5
        self.addCleanup(setattr, portrait, "MOST_SECONDS", original)
        works = self.works(FakeHost())
        film = self.film(works, frames=20)
        self.assertEqual(film["video"]["frames"], 6)

    def test_a_face_is_moved_as_the_film_moves(self):
        works = self.works(FakeHost())
        picture = works.library.add(Image.new("RGB", (65, 41), (30, 90, 160)), {"prompt": "a face"}, "pictures")
        version = works.library.add(Image.new("RGB", (65, 41), (200, 90, 30)), {"prompt": "a face, fixed"}, "pictures")
        film = self.film(works, sound=True, frames=9)
        self.assertEqual(works.answer_portrait_state(), (200, {"missing": ""}))
        status, answer = works.answer_portrait({"id": picture["id"], "source": version["id"], "film": film["id"], "strength": 7})
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        self.assertEqual((job.kind, job.total, job.request["label"], job.request["strength"]), ("portrait", 1, "Moving the face", 2.0))
        made = works.library.get(job.pictures[0])
        self.assertEqual(made["sheet"], answer["sheet"])
        self.assertNotIn(made["sheet"], (picture["sheet"], film["sheet"]))
        # The version named is the one moved, at its size made even; a frame for each of the film's, with its sound.
        self.assertEqual((made["width"], made["height"]), (64, 40))
        self.assertEqual((made["video"]["frames"], made["video"]["fps"], made["video"]["sound"]), (9, 12, True))
        self.assertEqual(made["params"]["portrait"], {"picture": picture["id"], "source": version["id"], "film": film["id"], "strength": 2.0})
        frame = video.frame_at(works.video_file(made["id"])[0], 0)
        self.assertGreater(frame.getpixel((32, 20))[0], 150)
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith((".making.mp4", ".pictures.mp4"))])
        # Without the sound when it is refused.
        status, answer = works.answer_portrait({"id": picture["id"], "film": film["id"], "sound": False})
        quiet = works.library.get(self.wait(works, answer["job"]["id"]).pictures[0])
        self.assertFalse(quiet["video"]["sound"])
        self.assertEqual(quiet["params"]["portrait"]["source"], picture["id"])

    def test_a_missing_picture_or_film_is_said(self):
        works = self.works(FakeHost())
        picture = works.library.add(Image.new("RGB", (16, 16)), {"prompt": "a face"}, "pictures")
        film = self.film(works)
        self.assertEqual(works.answer_portrait({"id": "gone", "film": film["id"]}),
                         (404, {"error": "That picture is not in the library."}))
        self.assertEqual(works.answer_portrait({"id": picture["id"]}), (404, {"error": "Choose a face video."}))
        # A picture is not a film.
        self.assertEqual(works.answer_portrait({"id": picture["id"], "film": picture["id"]})[0], 404)
        self.assertEqual(works.answer_portrait(None)[0], 404)

    def test_a_stopped_run_keeps_nothing(self):
        works = self.works(FakeHost())
        picture = works.library.add(Image.new("RGB", (16, 16)), {"prompt": "a face"}, "pictures")
        film = self.film(works)
        before = len(works.answer_videos()[1]["sheets"])
        status, answer = works.answer_portrait({"id": picture["id"], "film": film["id"]})
        works.queue.cancel(answer["job"]["id"])
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.pictures, [])
        self.assertEqual(len(works.answer_videos()[1]["sheets"]), before)


if __name__ == "__main__":
    unittest.main()
