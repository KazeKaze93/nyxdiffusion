"""Sampling options (nyxxworks/sampling.py): off unless asked for, cleaned, refused where they
cannot work, and handed to the host's own node."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxxworks import sampling  # noqa: E402


class SamplingTest(unittest.TestCase):
    def test_off_unless_asked_for(self):
        self.assertIsNone(sampling.clean(None))
        self.assertIsNone(sampling.clean({}))
        self.assertIsNone(sampling.clean({"hypertile": False}))
        self.assertIsNone(sampling.clean({"hypertile": "yes"}))
        self.assertIsNone(sampling.clean({"unknown": True}))

    def test_true_takes_the_defaults(self):
        # Depth 1, not the host's 0, which does nothing on SDXL.
        self.assertEqual(sampling.clean({"hypertile": True}),
                         {"hypertile": {"tile_size": 256, "swap_size": 2, "max_depth": 1, "scale_depth": False}})

    def test_numbers_are_kept_in_their_limits(self):
        made = sampling.clean({"hypertile": {"tile_size": 99999, "swap_size": 0, "max_depth": 3.6, "scale_depth": True}})["hypertile"]
        self.assertEqual(made, {"tile_size": 2048, "swap_size": 1, "max_depth": 4, "scale_depth": True})
        made = sampling.clean({"hypertile": {"tile_size": True, "swap_size": float("nan"), "scale_depth": "true"}})["hypertile"]
        self.assertEqual(made, {"tile_size": 256, "swap_size": 2, "max_depth": 1, "scale_depth": False})
        self.assertEqual(sampling.clean({"hypertile": {"max_depth": 0}})["hypertile"]["max_depth"], 0)

    def test_refused_with_what_puts_masks_on_the_whole_frame(self):
        on = {"hypertile": {"tile_size": 256, "swap_size": 2, "max_depth": 0, "scale_depth": False}}
        two = {"prompts": ["red hair", "blonde hair"], "bound": 0.0}
        self.assertIsNone(sampling.conflict({"sampling": on, "regions": two}))
        self.assertIsNone(sampling.conflict({"regions": dict(two, prompts=["a <lora:Hero:1>", "b"])}))
        self.assertIn("LoRA", sampling.conflict({"sampling": on, "regions": dict(two, prompts=["a <lora:Hero:1>", "b"])}))
        self.assertIn("bounded", sampling.conflict({"sampling": on, "regions": dict(two, bound=2.0)}))

    def test_applied_through_the_hosts_node(self):
        calls = []

        def node(model, tile_size, swap_size, max_depth, scale_depth):
            calls.append((model, tile_size, swap_size, max_depth, scale_depth))
            return "patched"

        self.assertEqual(sampling.apply("model", None, hypertile=node), "model")
        self.assertEqual(calls, [])
        options = sampling.clean({"hypertile": {"tile_size": 512}})
        self.assertEqual(sampling.apply("model", options, hypertile=node), "patched")
        self.assertEqual(calls, [("model", 512, 2, 1, False)])
        with self.assertRaises(RuntimeError):
            sampling.apply("model", options)


if __name__ == "__main__":
    unittest.main()
