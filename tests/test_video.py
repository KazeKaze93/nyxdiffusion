"""Video: the families, the request, the films in the library and the routes (nyxdiffusion/video.py)."""
import os
import shutil
import sys
import tempfile
import time
import unittest

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import video  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

# The tensors of a MiniMax H3 file that tell it, as ComfyUI's model detection reads them.
H3 = ["model.diffusion_model.video_patch_proj.weight", "model.diffusion_model.condition_proj.weight",
      "model.diffusion_model.audio_patch_proj.weight", "model.diffusion_model.blocks.0.attn.qkv.weight"]


class FilmHost(FakeHost):
    """A host with one video model that writes a few bytes as its film."""

    def __init__(self, fast=""):
        FakeHost.__init__(self)
        self.fast = fast
        self.asked = []

    def video_models(self):
        return {"h3.safetensors": "minimax_h3"}

    def video_fast(self, family):
        return self.fast

    def make_video(self, request, first, last, path, stopped):
        self.asked.append((dict(request), first is not None, last is not None))
        with open(path, "wb") as handle:
            handle.write(b"film of seed %d" % request["seed"])
        return {"cover": Image.new("RGB", (request["width"], request["height"]), (40, 60, 80)), "lora": self.fast,
                "frames": request["frames"], "sound": True}


class FamiliesTest(unittest.TestCase):
    def test_minimax_h3_is_told_by_its_tensors(self):
        self.assertEqual(video.family_of_names(H3), "minimax_h3")
        # The image model of the same name has no sound stream: not a video model.
        self.assertIsNone(video.family_of_names([name for name in H3 if "audio" not in name]))
        self.assertIsNone(video.family_of_names(["model.diffusion_model.input_blocks.0.0.weight"]))

    def test_wan_and_ltx_are_told_by_their_tensors_and_shapes(self):
        def wan(channels):
            return {"patch_embedding.weight": {"shape": [1536, channels, 1, 2, 2]}, "head.modulation": {"shape": [1, 2, 1536]},
                    "blocks.0.self_attn.q.weight": {"shape": [1536, 1536]}}

        self.assertEqual(video.family_of_names(wan(16)), "wan_t2v")
        self.assertEqual(video.family_of_names(wan(48)), "wan22_5b")
        # Wan's picture-to-video 14B needs a CLIP vision model besides: not offered.
        self.assertIsNone(video.family_of_names(wan(36)))
        # Names alone cannot tell the Wan families apart.
        self.assertIsNone(video.family_of_names(list(wan(16))))
        ltx = {"model.diffusion_model.patchify_proj.weight": {"shape": [2048, 128]},
               "model.diffusion_model.adaln_single.linear.weight": {"shape": [12288, 2048]}, "vae.decoder.conv_in.weight": {"shape": [1]}}
        self.assertEqual(video.family_of_names(ltx, checkpoint=True), "ltxv")
        self.assertIsNone(video.family_of_names(ltx))
        self.assertIsNone(video.family_of_names(dict(ltx, **{"model.diffusion_model.audio_patchify_proj.weight": {"shape": [1]}}), checkpoint=True))
        self.assertIsNone(video.family_of_names(H3, checkpoint=True))

    def test_each_family_has_the_frame_grid_of_its_workflow(self):
        # The lengths of ComfyUI's templates: Wan 2.1 at 16 a second, Wan 2.2 5B and LTX at 24.
        self.assertEqual(video.frames_for("wan_t2v", 5), 81)
        self.assertEqual(video.frames_for("wan22_5b", 5), 121)
        self.assertEqual(video.frames_for("ltxv", 4), 97)
        self.assertEqual((video.frames_for("wan_t2v", 0.1), video.frames_for("ltxv", 0.1)), (5, 9))
        for family in ("wan_t2v", "wan22_5b", "ltxv"):
            step, plus = video.FAMILIES[family]["grid"]
            for seconds in (1, 2.5, 6, 15):
                self.assertEqual(video.frames_for(family, seconds) % step, plus % step)

    def test_a_film_starts_on_a_picture_only_where_the_model_takes_one(self):
        asked = {"prompt": "x", "first": "abc", "last": "def"}
        self.assertEqual((video.clean(asked, "wan_t2v")["first"], video.clean(asked, "wan_t2v")["last"]), ("", ""))
        self.assertEqual((video.clean(asked, "wan22_5b")["first"], video.clean(asked, "wan22_5b")["last"]), ("abc", ""))
        self.assertEqual((video.clean(asked, "minimax_h3")["first"], video.clean(asked, "minimax_h3")["last"]), ("abc", "def"))
        shown = video.options({"a.safetensors": "wan_t2v", "b.safetensors": "ltxv"}, {})["families"]
        self.assertEqual((shown["wan_t2v"]["firstFrame"], shown["ltxv"]["firstFrame"]), (False, True))
        self.assertEqual((shown["wan_t2v"]["fast"], shown["wan_t2v"]["defaults"]["steps"]), ("", 30))

    def test_frames_on_the_grid_of_the_model(self):
        # 17k + 5 frames at 24 a second, rounded up, as ComfyUI's workflow does: 5 s is 124.
        self.assertEqual(video.frames_for("minimax_h3", 5), 124)
        self.assertEqual(video.frames_for("minimax_h3", 0.1), 5)
        for seconds in (1, 2, 3.3, 7.5, 15):
            frames = video.frames_for("minimax_h3", seconds)
            self.assertEqual(frames % 17, 5)
            self.assertGreaterEqual(frames, round(seconds * 24))
            self.assertLess(frames - round(seconds * 24), 17)


class RequestTest(unittest.TestCase):
    def test_a_request_is_brought_into_range(self):
        made = video.clean({"prompt": "a boat at dawn", "model": "h3.safetensors", "width": 1000, "height": 9999,
                            "seconds": 40, "steps": 0, "count": 50, "seed": -1, "last": "x"}, "minimax_h3", seed=7)
        self.assertEqual((made["width"], made["height"]), (992, 2048))
        self.assertEqual(made["seconds"], 15.0)
        self.assertEqual(made["frames"], video.frames_for("minimax_h3", 15))
        self.assertEqual(made["steps"], 1)
        self.assertEqual(made["count"], video.MAX_COUNT)
        self.assertEqual(made["seed"], 7)
        self.assertEqual(made["last"], "x")
        self.assertEqual(made["fps"], 24)

    def test_defaults_of_the_family_and_of_the_fast_lora(self):
        usual = video.clean({"prompt": "x"}, "minimax_h3", seed=1)
        self.assertEqual((usual["width"], usual["height"], usual["seconds"], usual["steps"]), (1344, 768, 5.0, 20))
        self.assertFalse(usual["fast"])
        self.assertEqual(video.clean({"prompt": "x", "fast": True}, "minimax_h3")["steps"], 8)
        # Not a number is the default, also a bool.
        self.assertEqual(video.clean({"prompt": "x", "seconds": True, "steps": "9"}, "minimax_h3")["steps"], 20)

    def test_options_name_the_models_and_their_families(self):
        made = video.options({"b.safetensors": "minimax_h3", "A.safetensors": "minimax_h3"}, {"minimax_h3": "turbo.safetensors"})
        self.assertEqual([one["name"] for one in made["models"]], ["A.safetensors", "b.safetensors"])
        self.assertEqual(made["families"]["minimax_h3"]["fast"], "turbo.safetensors")
        self.assertTrue(made["families"]["minimax_h3"]["sound"])
        self.assertTrue(all(size["width"] % 32 == 0 and size["height"] % 32 == 0 for size in made["sizes"]))
        self.assertEqual(video.options({}, {})["models"], [])

    def test_described_as_the_a1111_family_writes_it(self):
        text = video.describe({"prompt": "a boat", "steps": 8, "seed": 3, "width": 864, "height": 480, "model": "h3",
                               "frames": 56, "fps": 24, "seconds": 2.33, "fast": True, "lora": "turbo"})
        self.assertTrue(text.startswith("a boat\nSteps: 8, Seed: 3, Size: 864x480, Model: h3"))
        self.assertIn("Frames: 56, FPS: 24", text)
        self.assertIn("Fast LoRA: turbo", text)


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.library = Library(os.path.join(self.root, "lib"))

    def film(self, text=b"mp4"):
        path = os.path.join(self.root, "made.mp4")
        with open(path, "wb") as handle:
            handle.write(text)
        return path

    def test_a_film_is_kept_beside_its_first_frame_and_goes_with_it(self):
        record = self.library.add_video(self.film(), Image.new("RGB", (64, 32)), {"prompt": "x", "seed": 1}, "s1",
                                        {"frames": 124, "fps": 24, "seconds": 5.17, "sound": True}, "x\nSteps: 8")
        self.assertEqual(record["video"], {"frames": 124, "fps": 24.0, "seconds": 5.17, "sound": True})
        path = self.library.video_path(record["id"])
        self.assertTrue(path and path.endswith(record["id"] + ".mp4"))
        self.assertFalse(os.path.exists(os.path.join(self.root, "made.mp4")), "the film is moved in, not copied")
        self.assertEqual((record["width"], record["height"]), (64, 32))
        # A picture is no film.
        picture = self.library.add(Image.new("RGB", (8, 8)), {"prompt": "y"}, "s1")
        self.assertIsNone(self.library.video_path(picture["id"]))
        self.assertIsNone(self.library.video_path("../" + record["id"]))
        with self.library._lock:
            self.library._drop([record["id"]])
            self.library._save()
        self.assertFalse(os.path.exists(path))

    def test_an_old_sheet_of_films_is_thrown_away_with_its_films(self):
        first = self.library.add_video(self.film(), Image.new("RGB", (8, 8)), {"prompt": "x"}, "old", {"frames": 5, "fps": 24})
        path = self.library.video_path(first["id"])
        # Sheets of pictures do not push films off: each keeps its own newest sheets.
        for number in range(12):
            time.sleep(0.002)
            self.library.add(Image.new("RGB", (8, 8)), {"prompt": "y"}, "pictures-%d" % number)
        self.assertEqual(self.library.video_path(first["id"]), path)
        for number in range(12):
            time.sleep(0.002)
            self.library.add_video(self.film(), Image.new("RGB", (8, 8)), {"prompt": "z"}, "films-%d" % number, {"frames": 5, "fps": 24})
        self.assertIsNone(self.library.video_path(first["id"]))
        self.assertFalse(os.path.exists(path))
        self.assertEqual(len(self.library.sheets()), 12)


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def works(self, host):
        works = Works(host, os.path.join(self.root, "data"))
        return works

    def wait(self, works, job_id):
        for _ in range(200):
            job = works.queue.get(job_id)
            if job is not None and job.state in ("done", "failed", "cancelled"):
                return job
            time.sleep(0.02)
        self.fail("the job did not end")

    def test_a_host_without_video_models_says_so(self):
        host = FakeHost()
        host.films = False
        works = self.works(host)
        status, answer = works.answer_video({"prompt": "x", "model": "h3.safetensors"})
        self.assertEqual(status, 400)
        self.assertIn("no video model", answer["error"])
        self.assertEqual(works.video_options()["models"], [])

    def test_a_sheet_of_films_is_made_and_served(self):
        host = FilmHost(fast="minimax_h3_fl2v_turbo.safetensors")
        works = self.works(host)
        start = works.library.add(Image.new("RGB", (16, 16), (200, 10, 10)), {"prompt": "a red square"}, "pictures")
        self.assertEqual(works.answer_video({"prompt": " ", "model": "h3.safetensors"})[0], 400)
        self.assertEqual(works.answer_video({"prompt": "x", "model": "other.safetensors"})[0], 400)
        self.assertEqual(works.answer_video({"prompt": "x", "model": "h3.safetensors", "first": "gone"})[0], 400)
        status, answer = works.answer_video({"prompt": "the square turns", "model": "h3.safetensors", "count": 2, "seed": 10,
                                             "width": 640, "height": 640, "seconds": 2, "fast": True, "first": start["id"]})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        self.assertEqual(len(job.pictures), 2)
        self.assertEqual([asked[0]["seed"] for asked in host.asked], [10, 11])
        self.assertTrue(all(asked[1] and not asked[2] for asked in host.asked))
        record = works.library.get(job.pictures[1])
        self.assertEqual(record["params"]["lora"], "minimax_h3_fl2v_turbo.safetensors")
        self.assertEqual(record["params"]["steps"], 8)
        self.assertEqual(record["video"]["frames"], video.frames_for("minimax_h3", 2))
        self.assertEqual(record["sheet"], answer["sheet"])
        served = works.video_file(job.pictures[1])
        self.assertEqual(served[1], "video/mp4")
        with open(served[0], "rb") as handle:
            self.assertEqual(handle.read(), b"film of seed 11")
        self.assertIsNone(works.video_file(start["id"]))
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith(".making.mp4")])
        self.assertEqual(works.video_options()["families"]["minimax_h3"]["fast"], "minimax_h3_fl2v_turbo.safetensors")

    def test_films_have_sheets_of_their_own_and_are_finished_and_framed(self):
        works = self.works(FakeHost())
        works.library.add(Image.new("RGB", (16, 16)), {"prompt": "a picture"}, "pictures")
        status, answer = works.answer_video({"prompt": "circles drift", "model": "fake-video.safetensors", "count": 2,
                                             "seed": 4, "fast": True, "width": 640, "height": 640, "seconds": 1})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        # Pick has the pictures alone, the Video station the films alone; the tray no film.
        self.assertEqual([sheet["id"] for sheet in works.library.sheets()], ["pictures"])
        films = works.answer_videos()[1]["sheets"]
        self.assertEqual([sheet["id"] for sheet in films], [answer["sheet"]])
        self.assertEqual([film["finished"] for film in films[0]["pictures"]], ["", ""])
        draft = films[0]["pictures"][0]
        self.assertEqual(draft["params"]["lora"], "fake-video-turbo.safetensors")
        works.library.mark(draft["id"], {"picked": True})
        self.assertEqual(works.library.tray(), [])
        # Finished: the same seed, the full steps, no fast LoRA, kept beside the draft.
        status, finish = works.answer_video_finish({"id": draft["id"]})
        self.assertEqual(status, 200)
        job = self.wait(works, finish["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        final = works.library.get(job.pictures[0])
        self.assertEqual((final["kind"], final["parent"]), ("final", draft["id"]))
        self.assertEqual((final["params"]["seed"], final["params"]["steps"], final["params"]["fast"]), (4, 20, False))
        self.assertNotIn("lora", final["params"])
        self.assertEqual(works.answer_videos()[1]["sheets"][0]["pictures"][0]["finished"], final["id"])
        self.assertEqual(works.answer_video_finish({"id": final["id"]})[0], 404)
        self.assertEqual(works.answer_video_finish({"id": "nothing"})[0], 404)
        # A frame taken out: a picture of its own, picked, saying which film and when.
        status, framed = works.answer_video_frame({"id": final["id"], "at": 0.1})
        self.assertEqual(status, 200)
        picture = framed["picture"]
        self.assertTrue(picture["picked"])
        self.assertEqual(picture["params"]["frame_of"], {"id": draft["id"], "at": 0.1})
        self.assertEqual([one["id"] for one in works.library.tray()], [picture["id"]])
        self.assertEqual(works.answer_video_frame({"id": picture["id"]})[0], 404)

    def test_fast_without_the_lora_is_the_usual_steps(self):
        host = FilmHost()
        works = self.works(host)
        status, answer = works.answer_video({"prompt": "x", "model": "h3.safetensors", "fast": True})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        record = works.library.get(job.pictures[0])
        self.assertFalse(record["params"]["fast"])
        self.assertEqual(record["params"]["steps"], 20)
        self.assertNotIn("lora", record["params"])


if __name__ == "__main__":
    unittest.main()
