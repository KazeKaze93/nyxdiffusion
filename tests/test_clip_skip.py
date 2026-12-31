"""Clip skip: the request keeps it in its limits, the picture's text carries it both ways, and
on ComfyUI's sampling it moves the layer of the text encoders that have one: SD 1.5's, SD 2's and SDXL's."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import library  # noqa: E402
from nyxdiffusion.comfy import ComfyHost  # noqa: E402


class SD1ClipModel(object):
    pass


class SDXLClipModel(object):
    pass


class AnimaTEModel(object):
    pass


class FakeClip(object):
    def __init__(self, model, layer=None):
        self.cond_stage_model = model
        self.layer = layer

    def clone(self):
        return FakeClip(self.cond_stage_model, self.layer)

    def clip_layer(self, layer):
        self.layer = layer


class ClipSkipTest(unittest.TestCase):
    def test_the_picture_text_carries_it(self):
        line = library.describe({"prompt": "a lighthouse", "steps": 25, "cfg": 5.0, "seed": 1, "clipSkip": 2}, (512, 768))
        self.assertIn("Clip skip: 2", line)
        self.assertEqual(library.read_parameters(line)["clipSkip"], 2)
        self.assertNotIn("Clip skip", library.describe({"prompt": "a lighthouse", "clipSkip": 0}, (512, 768)))

    def test_a_deeper_layer_on_sdxl(self):
        """[GEN-217] On SDXL and its line a Clip skip of 3 and more did nothing, without a word: reForge reads the deeper layer.
        1 and 2 are the layer the model reads by itself: its encoder is not touched."""
        host, sdxl = ComfyHost(), FakeClip(SDXLClipModel())
        for skip in (0, 1, 2):
            host._for_pass({"clipSkip": skip})
            self.assertIs(host._skipped(sdxl), sdxl, skip)
        for skip in (3, 12):
            host._for_pass({"clipSkip": skip})
            self.assertEqual(host._skipped(sdxl).layer, -skip)
        self.assertIsNone(sdxl.layer)

    def test_a_model_without_one_says_so(self):
        """[GEN-218] A family whose encoder has no such layer leaves Clip skip out, and the job says it."""
        host, anima = ComfyHost(), FakeClip(AnimaTEModel())
        host._unread = []
        host._for_pass({"clipSkip": 3})
        self.assertIs(host._skipped(anima), anima)
        self.assertEqual(host._unread, ["This model has no Clip skip: it was left out."])
        host._unread = []
        host._for_pass({})
        host._skipped(anima)
        self.assertEqual(host._unread, [])

    def test_only_sd15s_encoder_is_moved(self):
        host = ComfyHost()
        sd15, sdxl = FakeClip(SD1ClipModel()), FakeClip(SDXLClipModel())
        host._for_pass({"clipSkip": 2})
        moved = host._skipped(sd15)
        self.assertEqual(moved.layer, -2)
        self.assertIsNone(sd15.layer)  # the loaded one is left as it is
        self.assertIs(host._skipped(sdxl), sdxl)
        for given in ({}, {"clipSkip": 0}, {"clipSkip": True}, {"clipSkip": 40}, {"clipSkip": "2"}):
            host._for_pass(given)
            self.assertIs(host._skipped(sd15), sd15, given)

    def test_a_dropped_png_gives_it(self):
        import io

        from PIL import Image, PngImagePlugin

        from nyxdiffusion import file_read

        info = PngImagePlugin.PngInfo()
        info.add_text("parameters", "a lighthouse\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 3, Size: 64x64, Clip skip: 2")
        out = io.BytesIO()
        Image.new("RGB", (64, 64)).save(out, "PNG", pnginfo=info)
        self.assertEqual(file_read.read(out.getvalue())["settings"]["clipSkip"], 2)


class RequestTest(unittest.TestCase):
    def test_kept_in_its_limits(self):
        from test_addons import FakeHost  # noqa: F401  (the fake host the web tests share)
        import tempfile
        import shutil

        from nyxdiffusion.web import Works

        folder = tempfile.mkdtemp(prefix="nyxdiffusion-clipskip-")
        self.addCleanup(shutil.rmtree, folder, True)
        works = Works(FakeHost(), folder)
        self.assertEqual(works.clean({})["clipSkip"], 0)
        self.assertEqual(works.clean({"clipSkip": 2})["clipSkip"], 2)
        self.assertEqual(works.clean({"clipSkip": 40})["clipSkip"], 12)
        self.assertEqual(works.clean({"clipSkip": -3})["clipSkip"], 0)


if __name__ == "__main__":
    unittest.main()
