"""A picture that tiles (ROADMAP 369): the request's "seamless", and the engine's convolutions
wrapping round the picture's edges while it is drawn (nyxdiffusion.comfy.Seamless)."""
import os
import shutil
import sys
import tempfile
import time
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import torch  # noqa: E402

from nyxdiffusion import comfy  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return condition()


def network():
    torch.manual_seed(3)
    return torch.nn.Sequential(torch.nn.Conv2d(3, 4, 3, padding=1), torch.nn.SiLU(), torch.nn.Conv2d(4, 4, 5, padding=2),
                               torch.nn.Conv2d(4, 2, 1))


class SeamlessTest(unittest.TestCase):
    def test_the_edges_wrap_round_while_inside(self):
        net = network()
        vae = types.SimpleNamespace(first_stage_model=net)
        picture = torch.rand(1, 3, 16, 20)
        rolled = torch.roll(picture, shifts=(5, 7), dims=(2, 3))
        with torch.no_grad():
            flat = net(picture)
            # Zero padding: moving the picture round does not move what is drawn of it.
            self.assertFalse(torch.allclose(torch.roll(flat, shifts=(5, 7), dims=(2, 3)), net(rolled), atol=1e-5))
            with comfy.Seamless([vae]):
                self.assertEqual([conv.padding_mode for conv in net if isinstance(conv, torch.nn.Conv2d)], ["circular", "circular", "zeros"])
                round_ = net(picture)
                # Wrapped: the picture has no edge, so drawing it moved round is the drawing moved round.
                self.assertTrue(torch.allclose(torch.roll(round_, shifts=(5, 7), dims=(2, 3)), net(rolled), atol=1e-5))
            self.assertEqual([conv.padding_mode for conv in net if isinstance(conv, torch.nn.Conv2d)], ["zeros"] * 3)
            self.assertTrue(torch.allclose(net(picture), flat))

    def test_a_panorama_wraps_across_only(self):
        net = network()
        picture = torch.rand(1, 3, 16, 20)
        with torch.no_grad():
            flat = net(picture)
            with comfy.Seamless([net], across=True):
                drawn = net(picture)
                across = net(torch.roll(picture, shifts=7, dims=3))
                down = net(torch.roll(picture, shifts=5, dims=2))
                self.assertEqual(net[0].padding_mode, "zeros")
            # Moved round sideways, the drawing moves with it; moved up or down, it does not.
            self.assertTrue(torch.allclose(torch.roll(drawn, shifts=7, dims=3), across, atol=1e-5))
            self.assertFalse(torch.allclose(torch.roll(drawn, shifts=5, dims=2), down, atol=1e-5))
            # The top and bottom rows are padded with zeros as before: away from the sides the
            # drawing is the flat one's.
            self.assertTrue(torch.allclose(drawn[..., 3:-3], flat[..., 3:-3], atol=1e-5))
            self.assertFalse(torch.allclose(drawn[..., :, 0], flat[..., :, 0], atol=1e-5))
            # Put back: the module draws as before.
            self.assertNotIn("_conv_forward", net[0].__dict__)
            self.assertTrue(torch.allclose(net(picture), flat))

    def test_a_models_unet_and_nothing_else(self):
        unet, other = network(), network()
        patcher = types.SimpleNamespace(model=types.SimpleNamespace(diffusion_model=unet))
        with comfy.Seamless([patcher]):
            self.assertEqual(unet[0].padding_mode, "circular")
            self.assertEqual(other[0].padding_mode, "zeros")
        self.assertEqual(unet[0].padding_mode, "zeros")
        # Nothing asked: nothing changed; a thing with no module: nothing.
        with comfy.Seamless([]):
            self.assertEqual(unet[0].padding_mode, "zeros")
        with comfy.Seamless([types.SimpleNamespace(model=None)]):
            pass

    def test_put_back_after_a_failure(self):
        net = network()
        net[0].padding_mode = "reflect"
        with self.assertRaises(ValueError):
            with comfy.Seamless([net]):
                self.assertEqual(net[0].padding_mode, "circular")
                raise ValueError("stopped")
        self.assertEqual((net[0].padding_mode, net[2].padding_mode), ("reflect", "zeros"))


class SeamlessRequestTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-seamless-")
        self.works = Works(FakeHost(), self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_only_true_asks_for_it(self):
        self.assertIs(self.works.clean({"prompt": "bricks", "seamless": True})["seamless"], True)
        self.assertEqual(self.works.clean({"prompt": "a valley", "seamless": "across"})["seamless"], "across")
        for given in (False, 1, "true", None, "Across", "both", "down"):
            self.assertNotIn("seamless", self.works.clean({"prompt": "bricks", "seamless": given}), given)
        self.assertNotIn("seamless", self.works.clean({"prompt": "bricks"}))

    def test_the_picture_records_it(self):
        self.works.answer_sheet({"request": {"prompt": "moss on stone", "count": 1, "seed": 4, "width": 256, "height": 256, "seamless": True}})
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        picture = self.works.answer_library()[1]["sheets"][0]["pictures"][0]
        self.assertIs(picture["params"].get("seamless"), True)


if __name__ == "__main__":
    unittest.main()
