"""NAG for FLUX.2 Klein (sampling.nag_patch) and APG's norms over every dimension of a picture
(guidance.project), which ComfyUI's node takes over the last three alone."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import guidance, sampling  # noqa: E402


class Timing(object):
    def percent_to_sigma(self, share):
        return 1.0 - share  # sigma 1 at the start, 0 at the end


class Model(object):
    def __init__(self):
        self.patch = None
        self.cfg1 = True

    def clone(self):
        return Model()

    def get_model_object(self, name):
        return Timing()

    def set_model_attn1_output_patch(self, patch):
        self.patch = patch

    def disable_model_cfg1_optimization(self):
        self.cfg1 = False


class NagTest(unittest.TestCase):
    def test_defaults_and_comfy_only(self):
        made = sampling.clean({"nag": True})
        self.assertEqual(made["nag"], {"nag_scale": 5.0, "nag_alpha": 0.5, "nag_tau": 1.5, "start_percent": 0.0, "end_percent": 1.0})
        self.assertIn("nag", sampling.COMFY_ONLY)
        self.assertEqual(sampling.FAMILY_ONLY["nag"], ("flux2klein",))
        with self.assertRaises(RuntimeError):
            sampling.apply(Model(), made)  # no helpers: not ComfyUI

    def test_refused_on_other_families(self):
        made = sampling.clean({"nag": True})
        helpers = {"patch_replace": None, "calc_cond_batch": None}
        for family in (None, "anima", "zimage"):
            with self.assertRaises(RuntimeError):
                sampling.apply(Model(), made, helpers=helpers, family=family)
        patched = sampling.apply(Model(), made, helpers=helpers, family="flux2klein")
        self.assertIsNotNone(patched.patch)
        self.assertFalse(patched.cfg1)  # the negative is worked out also at CFG 1

    def test_pushes_away_from_the_negative_within_the_window(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        settings = sampling.clean({"nag": {"nag_scale": 2.0, "nag_alpha": 1.0, "nag_tau": 10.0, "end_percent": 0.5}})["nag"]
        patch = sampling.nag_patch(Model(), settings).patch
        out = torch.tensor([[[1.0, 1.0]], [[0.5, 0.5]]])  # [positive, negative]
        made = patch(out.clone(), {"cond_or_uncond": [0, 1], "sigmas": torch.tensor([0.9])})
        self.assertTrue(torch.allclose(made[0], torch.tensor([[1.5, 1.5]])))  # 2*pos - 1*neg
        # Outside the window (sigma below the end's 0.5) and without a negative: as it was.
        self.assertTrue(torch.equal(patch(out.clone(), {"cond_or_uncond": [0, 1], "sigmas": torch.tensor([0.2])}), out))
        self.assertTrue(torch.equal(patch(out[:1].clone(), {"cond_or_uncond": [0]}), out[:1]))

    def test_size_held_to_tau(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        settings = sampling.clean({"nag": {"nag_scale": 10.0, "nag_alpha": 1.0, "nag_tau": 1.5}})["nag"]
        patch = sampling.nag_patch(Model(), settings).patch
        out = torch.tensor([[[1.0, 0.0]], [[0.0, 1.0]]])
        made = patch(out.clone(), {"cond_or_uncond": [0, 1]})
        self.assertAlmostEqual(float(made[0].abs().sum()), 1.5, places=5)


class ApgTest(unittest.TestCase):
    def test_project_over_every_dimension_but_the_batch(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        torch.manual_seed(0)
        for shape in ((2, 4, 8, 8), (2, 16, 3, 8, 8)):  # a picture's latent, and Anima's or a video's
            v0, v1 = torch.randn(shape), torch.randn(shape)
            parallel, orthogonal = guidance.project(v0, v1)
            self.assertTrue(torch.allclose(parallel + orthogonal, v0, atol=1e-5))
            for picture in range(shape[0]):
                # The rest is at a right angle to v1 for each picture as a whole.
                self.assertAlmostEqual(float((orthogonal[picture] * v1[picture]).sum()), 0.0, places=3)

    def test_project_keeps_the_kind(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        v0, v1 = torch.randn(1, 4, 4, 4).half(), torch.randn(1, 4, 4, 4).half()
        parallel, orthogonal = guidance.project(v0, v1)
        self.assertEqual((parallel.dtype, orthogonal.dtype), (torch.float16, torch.float16))


if __name__ == "__main__":
    unittest.main()
