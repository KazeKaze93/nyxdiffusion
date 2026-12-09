"""The tiled finish (nyxdiffusion/tiled.py), with stand-ins for the model."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    import torch
except ImportError:
    torch = None

from nyxdiffusion import tiled  # noqa: E402


@unittest.skipIf(torch is None, "needs torch")
class TiledTest(unittest.TestCase):
    def test_the_tiles_cover_every_place_and_end_at_the_edge(self):
        self.assertEqual(tiled.starts(100, 128, 16), [0])
        self.assertEqual(tiled.starts(128, 128, 16), [0])
        for length, tile, overlap in ((288, 128, 16), (224, 128, 16), (300, 96, 24), (129, 128, 16)):
            found = tiled.starts(length, tile, overlap)
            self.assertEqual(found[0], 0)
            self.assertEqual(found[-1] + tile, length)
            for before, after in zip(found, found[1:]):
                self.assertGreaterEqual(before + tile - after, overlap, (length, found))   # at least the overlap
        found = tiled.boxes(216, 168, 128, 16)              # a 2x finish of 896 x 1152: 1792 x 2304 / 8
        self.assertEqual(len(found), 4)
        cover = torch.zeros(216, 168)
        for top, left, height, width in found:
            cover[top:top + height, left:left + width] += 1
        self.assertTrue(bool((cover >= 1).all()))

    def test_the_weights_are_never_nought(self):
        weight = tiled.weights(128, 96)
        self.assertEqual(tuple(weight.shape), (128, 96))
        self.assertGreater(float(weight.min()), 0.0)
        self.assertGreater(float(weight[64, 48]), float(weight[0, 0]))

    def test_a_model_that_works_point_by_point_gives_the_same_whole(self):
        x = torch.randn(2, 4, 216, 168)
        made = tiled.Tiles().run(lambda part, t, **c: part * 2 + t, x, 3.0, {})
        self.assertTrue(torch.allclose(made, x * 2 + 3.0, atol=1e-5))

    def test_each_tile_gets_its_part_of_what_is_laid_out_like_the_latent(self):
        x = torch.zeros(1, 4, 160, 160)
        concat = torch.arange(160 * 160, dtype=torch.float32).reshape(1, 1, 160, 160)
        words = torch.ones(1, 77, 8)
        seen = []

        def model(part, t, c_concat=None, c_crossattn=None, transformer_options=None):
            seen.append((tuple(part.shape[-2:]), tuple(c_concat.shape[-2:]), tuple(c_crossattn.shape)))
            return part + c_concat

        tiles = tiled.Tiles(tile=1024, overlap=128)
        made = tiles.run(model, x, 1.0, {"c_concat": concat, "c_crossattn": words, "transformer_options": {}})
        self.assertTrue(torch.allclose(made, concat, atol=1e-3))
        self.assertEqual(set(seen), {((128, 128), (128, 128), (1, 77, 8))})
        self.assertEqual((tiles.calls["model"], tiles.calls["tiles"], tiles.seen), (1, 4, [True]))

    def test_one_tile_is_the_model_as_it_is(self):
        calls = []
        x = torch.randn(1, 4, 128, 96)
        tiled.Tiles().run(lambda part, t, **c: calls.append(part.shape) or part, x, 0.0, {})
        self.assertEqual(calls, [x.shape])

    def test_put_on_a_patcher_around_a_wrapper_that_was_there(self):
        class Patcher(object):
            def __init__(self):
                self.model_options = {}

            def set_model_unet_function_wrapper(self, function):
                self.model_options["model_function_wrapper"] = function

        order = []
        patcher = Patcher()
        patcher.set_model_unet_function_wrapper(lambda apply_model, args: order.append("inner") or apply_model(args["input"], args["timestep"], **args["c"]))
        tiled.Tiles().apply(patcher)
        x = torch.randn(1, 4, 160, 160)
        out = patcher.model_options["model_function_wrapper"](lambda part, t, **c: order.append("model") or part,
                                                             {"input": x, "timestep": 0.0, "c": {}, "cond_or_uncond": [0]})
        self.assertTrue(torch.allclose(out, x, atol=1e-5))
        self.assertEqual(order.count("inner"), 4)             # the old wrapper runs for every tile
        import copy
        tiles = tiled.Tiles()
        self.assertIs(copy.deepcopy({"w": tiles})["w"], tiles)

    def test_refused_with_what_is_placed_on_the_whole_frame(self):
        self.assertIsNone(tiled.conflict({}))
        self.assertIn("regions", tiled.conflict({"regions": {"prompts": ["a", "b"]}}))
        self.assertIn("LoRA", tiled.conflict({"regions": {"prompts": ["a <lora:Hero:1>", "b"]}}))
        self.assertIn("HyperTile", tiled.conflict({"sampling": {"hypertile": {}}}))
        self.assertIn("pose", tiled.conflict({"_references": [{"kind": "pose"}]}))
        self.assertIsNone(tiled.conflict({"sampling": {"apg": {}}}))


if __name__ == "__main__":
    unittest.main()
