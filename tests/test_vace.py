"""Films that follow another film, and those with a reference picture (Wan VACE)."""
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)

import torch  # noqa: E402
from PIL import Image  # noqa: E402

from nyxdiffusion import comfy, video  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import FOLLOW_LACKS, Works  # noqa: E402

FAMILIES = ("wan_vace", "wan_vace_small")


def header(width, **more):
    return dict({"patch_embedding.weight": {"shape": [width, 16, 1, 2, 2]}, "head.modulation": {"shape": [1, 2, width]},
                 "vace_patch_embedding.weight": {"shape": [width, 96, 1, 2, 2]}}, **more)


class RequestTest(unittest.TestCase):
    def test_told_by_the_header_in_its_two_sizes(self):
        """[VIDEO-152] 14B and 1.3B apart, as the fast LoRA is for one; Wan 2.2's pair is named and not taken."""
        self.assertEqual((video.family_of_names(header(5120)), video.family_of_names(header(1536))), FAMILIES)
        prefixed = dict(("model.diffusion_model." + name, about) for name, about in header(1536).items())
        self.assertEqual(video.family_of_names(prefixed), "wan_vace_small")
        self.assertIsNone(video.family_of_names(header(2048)))
        self.assertEqual(video.not_yet("wan2.1_vace_14B_fp16.safetensors", header(5120)), "")
        for name in ("wan2.2_vace_high_noise_14B.safetensors", "Wan2.2-VACE-Fun-A14B-low.safetensors", "Wan2.2-VACE-Fun-A14B.safetensors"):
            self.assertEqual((video.not_yet(name, header(5120)), video.half_family(name, header(5120))), ("Wan 2.2 VACE", ""), name)

    def test_what_a_request_keeps(self):
        """[VIDEO-153] A way of following only with a film to follow; keyframes not beside it."""
        asked = {"prompt": "x", "first": "a", "last": "b", "between": ["c"], "reference": "r", "motion_from": "m", "follow": "depth"}
        for family in FAMILIES:
            made = video.clean(asked, family)
            self.assertEqual((made["follow"], made["motion_from"], made["reference"], made["first"], made["last"], made["between"]), ("depth", "m", "r", "a", "b", []))
            self.assertEqual(video.clean(dict(asked, follow="jazz"), family)["follow"], "pose")
            alone = video.clean(dict(asked, motion_from=""), family)
            self.assertEqual(("follow" in alone, alone["between"]), (False, ["c"]))
            self.assertNotIn("reference", video.clean({"prompt": "x", "reference": None}, family))
        # No other family's request has changed.
        for family in set(video.FAMILIES) - set(FAMILIES):
            made = video.clean(asked, family)
            self.assertFalse({"follow", "reference"} & set(made), family)
        self.assertEqual(video.FAMILIES["wan_vace_small"]["fast"], None)

    def test_the_guidance_and_the_shift_are_the_authors(self):
        """[VIDEO-173] At the templates' 6 and 8 the films came out nearly black; the fast LoRA keeps its own."""
        for family, fast, wanted in (("wan_vace", False, (5.0, 16.0)), ("wan_vace", True, (1.0, 8.0)), ("wan_vace_small", False, (5.0, 16.0))):
            parts = video.sampling_of({"family": family, "fast": fast}, False)
            self.assertEqual((parts["cfg"], parts["shift"]), wanted, (family, fast))
        told = video.options(dict((family + ".safetensors", family) for family in FAMILIES), {}, {})["families"]
        self.assertEqual([told[family]["referenceWeak"] for family in FAMILIES], [False, True])

    def test_the_length_is_that_of_the_film_followed(self):
        """[VIDEO-154] At the model's own rate, on its grid, never longer than the film: beyond its end the model makes things up."""
        for seconds, film, frames in ((5, 60, 81), (5, 2.0, 33), (5, 0.1, 5), (1, 60, 17), (5, 0, 5)):
            request = video.clean({"prompt": "x", "seconds": seconds, "motion_from": "m"}, "wan_vace")
            video.fit_to_followed(request, film)
            self.assertEqual((request["frames"], request["fps"], request["seconds"]), (frames, 16, round(frames / 16.0, 2)), (seconds, film))

    def test_frames_of_a_film_at_another_rate(self):
        """[VIDEO-155] 30 a second read at 16, and 8 read at 16: the moments stay where they were; a wide film is cut round its middle."""
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        for rate in (30, 8):
            path = os.path.join(root, "%d.mp4" % rate)
            video.write_film([Image.new("RGB", (128, 64), (int(200 * at / (2.0 * rate)),) * 3) for at in range(2 * rate)], rate, path)
            taken = video.frames_at(path, 16, 81, (32, 32))
            self.assertEqual((len(taken), taken[0].size), (32, (32, 32)), rate)
            for at in (0, 8, 16, 31):
                self.assertAlmostEqual(taken[at].getpixel((16, 16))[0], 200 * (at / 16.0) / 2.0, delta=14, msg=str((rate, at)))
            self.assertEqual(len(video.frames_at(path, 16, 5, (32, 32))), 5)


class StationTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.works = Works(FakeHost(), self.root)
        self.addCleanup(shutil.rmtree, self.root, True)

    def made(self, body):
        status, answer = self.works.answer_video(body)
        self.assertEqual(status, 200, answer)
        end = time.time() + 60
        while time.time() < end:
            job = self.works.queue.get(answer["job"]["id"])
            if job.state in ("done", "failed", "stopped"):
                self.assertEqual(job.state, "done", job.error)
                return self.works.library.get(job.pictures[0])
            time.sleep(0.02)
        self.fail("not made in time")

    def test_a_film_follows_another(self):
        """[VIDEO-156] What is missing is named before the job waits; what was followed, and where nobody was seen, stays with the film."""
        works = self.works
        source = self.made({"prompt": "circles", "model": "fake-video.safetensors", "seconds": 1, "seed": 1})["id"]
        picture = works.library.add(Image.new("RGB", (64, 64), (220, 0, 0)), {"prompt": "red"}, "pictures")["id"]
        asked = {"prompt": "a robot", "model": "fake-wan-vace.safetensors", "seed": 4, "seconds": 5, "motion_from": source, "follow": "pose", "reference": picture}
        self.assertEqual(works.answer_video(dict(asked, motion_from=picture)), (400, {"error": "The video to follow is no longer in the library."}))
        self.assertEqual(works.answer_video(dict(asked, reference="gone")), (400, {"error": "The reference picture is no longer in the library."}))
        works.host.follows = ("lines", "film")
        self.assertEqual(works.video_options()["families"]["wan_vace"]["follow"], ["lines", "film"])
        for way in ("pose", "depth"):
            self.assertEqual(works.answer_video(dict(asked, follow=way)), (400, {"error": FOLLOW_LACKS[way]}))
        works.host.follows = FakeHost.follows
        film = self.made(asked)
        params = film["params"]
        self.assertEqual((params["follow"], params["motion_from"], params["reference"], params["unseen"], params["fps"]), ("pose", source, picture, 1, 16))
        self.assertLessEqual(film["video"]["seconds"], 1.3)
        told = video.describe(params)
        for part in ("Follows: pose of %s" % source, "Reference: %s" % picture, "Frames with nobody seen: 1 of"):
            self.assertIn(part, told)
        # From words alone it asks for nothing.
        self.assertNotIn("follow", self.made({"prompt": "a robot", "model": "fake-wan-vace.safetensors", "seconds": 1})["params"])
        # Another film would come of it without its reference: finishing is refused.
        with mock.patch.object(works.library, "path", lambda _id: None):
            self.assertEqual(works.answer_video_finish({"id": film["id"]}), (400, {"error": "The reference picture is no longer in the library."}))


class FollowedTest(unittest.TestCase):
    """What the engine reads from the film (ComfyHost._followed), the preprocessor stubbed."""

    def read(self, seen, way="pose", wholes=()):
        """_followed() of a film whose frames have somebody in them as `seen` says; `wholes`: those where a figure is found only in the whole frame."""
        body = {"people": [{"pose_keypoints_2d": [1.0, 1.0, 0.9] * 18}]}
        calls = []

        class Node(object):
            FUNCTION = "estimate_pose"

            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"image": ("IMAGE",)}, "optional": {"resolution": ("INT", {"default": 512}), "bbox_detector": (["yolox_l.onnx", "None"], {"default": "yolox_l.onnx"})}}

            def estimate_pose(self, image, resolution, bbox_detector):
                numbers = [int(round(float(one[0, 0, 0]) * 100)) for one in image]
                calls.append((bbox_detector, len(image)))
                found = [body if (bbox_detector == "None" and at in wholes) or (bbox_detector != "None" and seen[at]) else {"people": []} for at in numbers]
                return {"ui": {}, "result": (torch.full((len(image), 64, 64, 3), 0.8), found)}

        host = object.__new__(comfy.ComfyHost)
        stubs = {name: mock.MagicMock() for name in ("comfy", "comfy.model_management")}
        pictures = [Image.new("RGB", (32, 32), (int(round(at * 2.55)),) * 3) for at in range(len(seen))]
        with mock.patch.dict(sys.modules, stubs), mock.patch.object(video, "frames_at", lambda *_a: pictures), \
                mock.patch.object(comfy, "_node_mappings", lambda: dict.fromkeys(comfy.ComfyHost.FOLLOW_NODES.values(), Node)):
            made = host._followed({"width": 32, "height": 32, "fps": 16, "frames": len(seen), "follow": way}, "film.mp4")
        return made, calls

    def test_frames_with_nobody_are_black_and_counted(self):
        """[VIDEO-157] One such frame does not end the job, and does not lead the film with what the estimator made up."""
        (frames, unseen), calls = self.read([True, False, True, False] + [True] * 6, wholes=(3,))
        self.assertEqual((tuple(frames.shape), unseen), ((10, 32, 32, 3), 1))
        self.assertEqual([round(float(one.mean()), 1) for one in frames[:4]], [0.8, 0.0, 0.8, 0.8])
        self.assertEqual(calls, [("yolox_l.onnx", 8), ("None", 1), ("None", 1), ("yolox_l.onnx", 2)])
        with self.assertRaisesRegex(RuntimeError, "Nobody was detected in the video to follow"):
            self.read([False] * 3)

    def test_outlines_are_dark_on_white(self):
        """[VIDEO-170] As the model learned them: light lines on black came back as a glowing drawing."""
        (lines, _), _ = self.read([True] * 9, way="lines")
        (depth, _), _ = self.read([True] * 9, way="depth")
        self.assertEqual([round(float(one.mean()), 1) for one in lines], [0.2] * 9)
        self.assertEqual([round(float(one.mean()), 1) for one in depth], [0.8] * 9)

    def test_a_control_film_goes_in_as_it_is(self):
        """[VIDEO-157] With no preprocessor asked, and an empty film is an error in words."""
        (frames, unseen), calls = self.read([True] * 3, way="film")
        self.assertEqual((len(frames), unseen, calls), (3, 0, []))
        with self.assertRaisesRegex(RuntimeError, "has no frames"):
            self.read([], way="film")

    def test_a_reference_is_whole_on_white(self):
        """[VIDEO-158] A tall picture in a wide film: nothing of it is cut off."""
        made = comfy.ComfyHost._reference_on_white(Image.new("RGB", (50, 100), (255, 0, 0)), 160, 80)
        self.assertEqual(tuple(made.shape), (1, 80, 160, 3))
        self.assertEqual([[int(one) for one in made[0, at, 80]] for at in (0, 79)], [[1, 0, 0]] * 2)
        self.assertEqual([int(one) for one in made[0, 40, 10]], [1, 1, 1])
        self.assertIsNone(comfy.ComfyHost._reference_on_white(None, 8, 8))


if __name__ == "__main__":
    unittest.main()
