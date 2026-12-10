"""A transparent background from the start (nyxdiffusion/layers.py, LayerDiffuse) and pictures with alpha in the library."""
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, ImageDraw  # noqa: E402

from nyxdiffusion import layers  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return condition()


class LayersTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def test_the_two_files_are_found_together(self):
        checkpoints = os.path.join(self.root, "models", "checkpoints")
        os.makedirs(checkpoints)
        beside = os.path.join(self.root, "models", "LayerModel")
        os.makedirs(beside)
        folders = layers.folders_of({"checkpoints": [checkpoints]}, [os.path.join(self.root, "comfy", "layer_model")])
        self.assertEqual(folders[0], os.path.join(self.root, "comfy", "layer_model"))   # ComfyUI's own first
        self.assertIn(os.path.realpath(beside), [os.path.realpath(one) for one in folders])
        open(os.path.join(beside, layers.ATTN), "wb").close()
        self.assertIsNone(layers.find(folders))            # the decoder is missing
        open(os.path.join(beside, layers.DECODER), "wb").close()
        self.assertEqual(layers.find(folders), (os.path.join(beside, layers.ATTN), os.path.join(beside, layers.DECODER)))

    def test_the_attention_file_becomes_patches(self):
        made = layers.patches({"m.a.weight::lora::0": "up", "m.a.weight::lora::1": "down", "m.b.weight::diff::0": "whole"})
        self.assertEqual(made["m.a.weight"][0], "lora")
        self.assertEqual(made["m.a.weight"][1][:3], ["up", "down", None])
        self.assertEqual(len(made["m.a.weight"][1]), 16)
        self.assertEqual(made["m.b.weight"], ("diff", ["whole", {"pad_weight": True}]))

    def test_the_decoder_has_the_weights_of_the_original(self):
        try:
            import torch
        except ImportError:
            self.skipTest("no torch here")
        model = layers._modules()()
        keys = model.state_dict().keys()
        self.assertEqual(len(keys), 538)      # as vae_transparent_decoder.safetensors has them
        for key in ("down_blocks.4.attentions.1.to_out.0.weight", "down_blocks.0.downsamplers.0.conv.weight",
                    "mid_block.attentions.0.group_norm.weight", "up_blocks.0.resnets.2.conv_shortcut.weight",
                    "up_blocks.5.upsamplers.0.conv.bias", "latent_conv_in.weight", "conv_norm_out.bias"):
            self.assertIn(key, keys)
        self.assertNotIn("down_blocks.6.downsamplers.0.conv.weight", keys)   # the last level does not go down
        decoder = layers.Decoder(model.state_dict(), torch.device("cpu"), torch.float32)
        read = decoder.read(torch.rand(1, 3, 64, 128), torch.rand(1, 4, 8, 16))
        self.assertEqual(tuple(read.shape), (1, 4, 64, 128))


class TransparentPicturesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))

    def test_a_picture_with_alpha_keeps_it_and_the_tools_see_its_colours(self):
        image = Image.new("RGBA", (64, 80), (200, 30, 30, 0))
        ImageDraw.Draw(image).rectangle((10, 10, 40, 60), fill=(20, 120, 220, 255))
        record = self.works.library.add(image, {"prompt": "a thing", "seed": 1}, "sheet")
        alpha = self.works.library.alpha(record["id"])
        self.assertEqual((alpha.getpixel((0, 0)), alpha.getpixel((20, 20))), (0, 255))
        self.assertEqual(self.works.library.open(record["id"]).mode, "RGB")
        with Image.open(self.works.library.path(record["id"], thumb=True)) as thumb:
            self.assertTrue(min(thumb.convert("RGB").getpixel((1, 1))) > 240)    # the small one on white
        plain = self.works.library.add(Image.new("RGB", (8, 8)), {"prompt": "x", "seed": 2}, "sheet")
        self.assertIsNone(self.works.library.alpha(plain["id"]))

    def test_finishing_keeps_the_transparent_background(self):
        image = Image.new("RGBA", (64, 80), (0, 0, 0, 0))
        ImageDraw.Draw(image).rectangle((16, 16, 47, 63), fill=(20, 120, 220, 255))
        record = self.works.library.add(image, {"prompt": "a thing", "seed": 1, "width": 64, "height": 80}, "sheet")
        self.works.library.mark(record["id"], {"picked": True})
        status, said = self.works.answer_finish({"ids": [record["id"]], "how": {"scale": 2, "detail": False}})
        self.assertEqual(status, 200, said)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        final = self.works.answer_jobs()[1]["jobs"][-1]["pictures"][0]
        alpha = self.works.library.alpha(final)
        self.assertEqual(alpha.size, (128, 160))
        self.assertEqual((alpha.getpixel((2, 2)), alpha.getpixel((64, 80))), (0, 255))

    def test_the_request_asks_for_it_only_where_the_host_can(self):
        asked = {"prompt": "a thing", "transparent": True}
        self.assertNotIn("transparent", self.works.clean(asked))
        self.assertFalse(self.works.answer_options()[1]["transparent"])
        with mock.patch.object(FakeHost, "transparent", lambda host: True):
            self.assertTrue(self.works.clean(asked)["transparent"])
            self.assertNotIn("transparent", self.works.clean({"prompt": "a thing", "transparent": "yes"}))


if __name__ == "__main__":
    unittest.main()
