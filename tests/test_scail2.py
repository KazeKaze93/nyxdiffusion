"""A picture's character moved as somebody in a film, or put into the film in their place (SCAIL-2)."""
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

from nyxdiffusion import comfy, video, what_model  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

HEADER = {"patch_embedding.weight": {"shape": [5120, 20, 1, 2, 2]}, "head.modulation": {"shape": [1, 2, 5120]}, "img_emb.proj.0.weight": {"shape": [1280]},
          "patch_embedding_pose.weight": {"shape": [5120, 20, 1, 2, 2]}, "patch_embedding_mask.weight": {"shape": [5120, 28, 1, 2, 2]}}
SAM = {"detector.backbone.language_backbone.encoder.ln_final.weight": {"shape": [1024]}}


class ToldTest(unittest.TestCase):
    def test_told_from_the_first_scail(self):
        """[VIDEO-164] SCAIL-2 has the tensors of SCAIL and one more; SCAIL is still named and not taken."""
        self.assertEqual((video.family_of_names(HEADER), video.not_yet("any.safetensors", HEADER), video.half_family("x_high_noise.safetensors", HEADER)), ("scail2", "", ""))
        first = dict((name, about) for name, about in HEADER.items() if "mask" not in name)
        self.assertEqual((video.family_of_names(first), video.not_yet("any.safetensors", first)), (None, "SCAIL"))

    def test_sam_is_a_helper(self):
        """[VIDEO-164] SAM 3.1 lies among the checkpoints: it is not offered as a model that draws."""
        with mock.patch.object(what_model, "tensors_of", lambda _path: SAM):
            self.assertEqual([what_model.what("sam3.1.safetensors")[key] for key in ("kind", "runs")], ["checkpoints", True])
        files = {"sam3.1_multiplex_fp16.safetensors": SAM, "mine.safetensors": {"model.diffusion_model.input_blocks.0.0.weight": {"shape": [320, 4, 3, 3]}}}
        paths = mock.MagicMock()
        paths.get_full_path = lambda _kind, name: name
        with mock.patch.dict(sys.modules, {"folder_paths": paths}), mock.patch.object(comfy, "_files", lambda _kind: list(files)), mock.patch.object(comfy, "tensors_of", files.get):
            self.assertEqual(object.__new__(comfy.ComfyHost)._not_pictures(), {"sam3.1_multiplex_fp16.safetensors"})

    def test_what_a_request_keeps(self):
        """[VIDEO-165] Which of the two, and who is meant; nothing of it with another family."""
        asked = {"prompt": "x", "first": "a", "last": "b", "motion_from": "m", "replace": True, "who": "  a dog " + "x" * 300}
        made = video.clean(asked, "scail2")
        self.assertEqual((made["replace"], made["who"][:5], len(made["who"]), made["steps"], made["last"]), (True, "a dog", video.MAX_WHO, 40, ""))
        made = video.clean(dict(asked, replace="yes", who=" ", fast=True), "scail2")
        self.assertEqual((made["replace"], "who" in made, made["steps"], video.sampling_of(made, False)["cfg"]), (False, False, 6, 1.0))
        for family in set(video.FAMILIES) - {"scail2"}:
            self.assertFalse({"replace", "who"} & set(video.clean(asked, family)), family)

    def test_pieces_that_share_frames(self):
        """[VIDEO-166] Together exactly the frames asked for, each piece on the model's grid."""
        for total, lengths in ((5, [5]), (77, [77]), (81, [81]), (85, [81, 9]), (157, [81, 81]), (161, [81, 81, 9]), (449, [81] * 5 + [69])):
            made = video.pieces_of(total, 81, 5)
            self.assertEqual(made, lengths, total)
            self.assertEqual((sum(made) - 5 * (len(made) - 1), {one % 4 for one in made}), (total, {1}))


class MasksTest(unittest.TestCase):
    def masks(self, seen, **request):
        """_scail_masks() where `seen` says how many figures each word finds in the film and in the picture; what was asked for."""
        asked, rendered = [], []

        def track(images, _model, conditioning, **_more):
            where = "film" if len(images) > 1 else "picture"
            asked.append((where, conditioning))
            count = seen.get((where, conditioning), 0)
            return [{"packed_masks": torch.zeros(len(images), count, 2) if count else None, "is": where}]

        def render(film, indices, order, replace, ref_track_data):
            rendered.append((film["is"], ref_track_data["is"], indices, order, replace))
            return ["film mask", "picture mask", "more"]

        nodes, extras = mock.MagicMock(), mock.MagicMock()
        nodes.CheckpointLoaderSimple().load_checkpoint.return_value = ("model", "clip", None)
        nodes.CLIPTextEncode().encode = lambda _clip, word: [word]
        extras.nodes_sam3.SAM3_VideoTrack.execute = track
        extras.nodes_scail.SCAIL2ColoredMask.execute = render
        host = object.__new__(comfy.ComfyHost)
        host._gguf = mock.Mock(installed=lambda: False)
        with mock.patch.dict(sys.modules, {"nodes": nodes, "comfy_extras": extras, "comfy_extras.nodes_sam3": extras.nodes_sam3, "comfy_extras.nodes_scail": extras.nodes_scail}), \
                mock.patch.object(comfy.ComfyHost, "_beside", lambda *_a: "sam3.1.safetensors"), \
                mock.patch.object(comfy.ComfyHost, "_whole_figures", staticmethod(lambda mask: mask + ", whole")):
            made = host._scail_masks(dict({"model": "m", "family": "scail2", "replace": True}, **request), torch.zeros(3, 8, 8, 3), torch.zeros(1, 8, 8, 3))
        return made, asked, rendered

    def test_who_is_looked_for(self):
        """[VIDEO-167] People first, then a drawn figure or an animal; the user's own words alone where there are any."""
        made, asked, rendered = self.masks({("picture", "character"): 1, ("film", "human"): 3})
        self.assertEqual((made, asked), (("film mask", "picture mask, whole"), [("picture", "human"), ("picture", "character"), ("film", "human")]))
        # One character takes the place of one, the largest.
        self.assertEqual(rendered, [("film", "picture", "0", "area", True)])
        made, asked, rendered = self.masks({("picture", "human"): 2, ("film", "dog"): 4}, who="dog", replace=False)
        self.assertEqual((asked[-1], rendered), (("film", "dog"), [("film", "picture", "0,1", "left_to_right", False)]))
        self.assertEqual(made, ("film mask", "picture mask"))

    def test_the_holes_of_a_figure_are_closed(self):
        """[VIDEO-174] A dark cape SAM saw in specks came back with black spots; the space between legs and the other figure stay as they were."""
        blue, red = torch.tensor([0.0, 0.0, 1.0]), torch.tensor([1.0, 0.0, 0.0])
        mask = torch.zeros(1, 200, 300, 3)
        mask[0, 20:180, 20:120] = blue
        mask[0, 60:100, 40:90] = 0.0  # missed inside
        mask[0, 120:160, 20:60][torch.arange(40) % 5 != 0] = 0.0  # missed at the edge, but for thin lines
        mask[0, 115:180, 80:105] = 0.0  # between the legs, open below
        mask[0, 20:180, 122:200] = red
        made = comfy.ComfyHost._whole_figures(mask)
        self.assertEqual((made.shape, made.dtype), (mask.shape, mask.dtype))
        self.assertTrue(bool((made[0, 60:100, 40:90] == blue).all()) and bool((made[0, 125:155, 25:55] == blue).all()))
        self.assertTrue(bool((made[0, 125:180, 90:95] == 0).all()))
        self.assertTrue(bool((made[0, 20:180, 122:200] == red).all()) and bool((made[0, :, 210:] == 0).all()))
        self.assertTrue(bool((comfy.ComfyHost._whole_figures(torch.zeros(1, 50, 50, 3)) == 0).all()))

    def test_nobody_is_said_in_words(self):
        """[VIDEO-167] In the picture, in the film, and by the user's words."""
        for seen, more, said in (({}, {}, "No figure was found in the picture"), ({("picture", "human"): 1}, {}, "Say in words who it is"),
                                 ({("picture", "human"): 1, ("film", "human"): 1}, {"who": "a cat"}, "by the words \"a cat\"")):
            with self.assertRaisesRegex(RuntimeError, said):
                self.masks(seen, **more)


class StationTest(unittest.TestCase):
    def test_a_character_goes_into_a_film(self):
        """[VIDEO-165] A film and a picture are needed; what was asked stays with the film and in its words."""
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        works = Works(FakeHost(), root)

        def made(body):
            status, answer = works.answer_video(body)
            self.assertEqual(status, 200, answer)
            end = time.time() + 20
            while time.time() < end:
                job = works.queue.get(answer["job"]["id"])
                if job.state in ("done", "failed", "stopped"):
                    self.assertEqual(job.state, "done", job.error)
                    return works.library.get(job.pictures[0])
                time.sleep(0.02)
            self.fail("not made in time")

        source = made({"prompt": "circles", "model": "fake-video.safetensors", "seconds": 1, "seed": 1})["id"]
        picture = works.library.add(Image.new("RGB", (64, 64), (220, 0, 0)), {"prompt": "red"}, "pictures")["id"]
        asked = {"prompt": "a robot", "model": "fake-scail.safetensors", "seconds": 1, "motion_from": source, "first": picture, "replace": True, "who": "man"}
        self.assertEqual(works.answer_video(dict(asked, motion_from=""))[0], 400)
        self.assertEqual(works.answer_video(dict(asked, first=""))[0], 400)
        self.assertTrue(works.video_options()["families"]["scail2"]["replaces"])
        film = made(asked)
        self.assertEqual((film["params"]["replace"], film["params"]["who"]), (True, "man"))
        told = video.describe(dict(film["params"], helper_lora="dpo.safetensors"))
        for part in ("Character: in the place of the person in %s" % source, "Who in the video: man", "LoRA of the model's makers: dpo.safetensors"):
            self.assertIn(part, told)


if __name__ == "__main__":
    unittest.main()
