"""CFG Rescale, Dynamic Thresholding, AutomaticCFG and Skimmed CFG (nyxdiffusion/cfg_fixes.py)
as sampling options: wired in, one CFG-putting option at a time, and their maths."""
import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import cfg_fixes, sampling  # noqa: E402


class Timing(object):
    sigma_max = 14.6

    def timestep(self, sigma):
        return sigma * 60

    def sigma(self, timestep):
        return timestep / 60.0

    def percent_to_sigma(self, share):
        return 14.6 * (1.0 - share)


class CONST(Timing):  # a flow model's sampling, by its class name as ComfyUI calls it
    pass


class Model(object):
    def __init__(self, timing=None):
        self.timing = timing or Timing()
        self.cfg = self.pre = None

    def clone(self):
        made = Model(self.timing)
        made.cfg, made.pre = self.cfg, self.pre
        return made

    def get_model_object(self, name):
        return self.timing

    def set_model_sampler_cfg_function(self, function):
        self.cfg = function

    def set_model_sampler_pre_cfg_function(self, function):
        self.pre = function


def torch_or_skip(case):
    try:
        import torch
    except ImportError:
        case.skipTest("needs torch")
    torch.manual_seed(0)
    return torch


class WiringTest(unittest.TestCase):
    def test_defaults_are_the_nodes(self):
        made = sampling.clean({"rescalecfg": True, "dynthres": True, "autocfg": True, "skimmed": True})
        self.assertEqual(made["rescalecfg"], {"multiplier": 0.7})
        self.assertEqual(made["dynthres"]["mimic_scale"], 7.0)
        self.assertEqual(made["dynthres"]["mimic_mode"], "Constant")
        self.assertEqual(made["autocfg"], {"hard": True, "top_k": 0.25, "reference": 8.0})
        self.assertEqual(made["skimmed"]["skimming_cfg"], 7.0)
        self.assertEqual(sampling.clean({"dynthres": {"cfg_mode": "Cosine Down"}})["dynthres"]["cfg_mode"], "Cosine Down")
        self.assertEqual(sampling.clean({"dynthres": {"cfg_mode": "Sideways"}})["dynthres"]["cfg_mode"], "Constant")

    def test_one_way_of_putting_cfg_together_at_a_time(self):
        self.assertIsNotNone(sampling.conflict({"sampling": {"rescalecfg": {}, "dynthres": {}}}))
        self.assertIsNotNone(sampling.conflict({"sampling": {"autocfg": {}, "perpneg": {}}}))
        self.assertIsNone(sampling.conflict({"sampling": {"rescalecfg": {}, "skimmed": {}, "apg": {}}}))
        self.assertIsNotNone(sampling.conflict({"sampling": {"easycache": {}, "lazycache": {}}}))
        self.assertIsNotNone(sampling.conflict({"sampling": {"deepcache": {}, "easycache": {}}}))
        self.assertEqual(sampling.clean({"easycache": True})["easycache"], {"reuse_threshold": 0.2, "start_percent": 0.15, "end_percent": 0.95})

    def test_applied_on_every_host(self):
        for name, kind in (("rescalecfg", "cfg"), ("dynthres", "cfg"), ("autocfg", "cfg"), ("skimmed", "pre")):
            patched = sampling.apply(Model(), sampling.clean({name: True}))
            self.assertIsNotNone(getattr(patched, kind), name)
            self.assertNotIn(name, sampling.COMFY_ONLY)


class MathsTest(unittest.TestCase):
    def test_dyn_scale_schedules(self):
        self.assertEqual(cfg_fixes.dyn_scale(7.0, "Constant", 0.0, 500, 999, 1.0), 7.0)
        self.assertAlmostEqual(cfg_fixes.dyn_scale(10.0, "Linear Down", 2.0, 499, 999, 1.0), 2.0 + 8.0 * (1 - 499 / 998.0))
        self.assertAlmostEqual(cfg_fixes.dyn_scale(10.0, "Cosine Down", 0.0, 0, 999, 1.0), 10.0)
        self.assertAlmostEqual(cfg_fixes.dyn_scale(10.0, "Power Up", 0.0, 998, 999, 2.0), 10.0)

    def test_dyn_thresh_keeps_the_mimic_spread(self):
        torch = torch_or_skip(self)
        cond, uncond = torch.randn(1, 4, 8, 8), torch.randn(1, 4, 8, 8)
        settings = sampling.clean({"dynthres": {"mimic_scale": 4.0}})["dynthres"]
        made = cfg_fixes.dyn_thresh(cond, uncond, 12.0, 4.0, settings)
        mimic = uncond + (cond - uncond) * 4.0
        # Percentile 1, per channel: each channel reaches as far from its mean as the mimic's does.
        for c in range(4):
            reach = (made[0, c] - made[0, c].mean()).abs().max()
            self.assertAlmostEqual(float(reach), float((mimic[0, c] - mimic[0, c].mean()).abs().max()), places=4)
        patch = sampling.apply(Model(), {"dynthres": settings}).cfg
        x = torch.randn(1, 4, 8, 8)
        plain = patch({"input": x, "cond": x - cond, "uncond": x - uncond, "cond_scale": 4.0, "sigma": torch.tensor([3.0])})
        self.assertTrue(torch.allclose(plain, x - (uncond + (cond - uncond) * 4.0), atol=1e-5))

    def test_rescale_cfg_matches_the_spread_of_the_words(self):
        torch = torch_or_skip(self)
        for timing in (Timing(), CONST()):
            patch = sampling.apply(Model(timing), {"rescalecfg": {"multiplier": 1.0}}).cfg
            x = torch.randn(1, 4, 8, 8)
            cond_d, uncond_d = torch.randn(1, 4, 8, 8), torch.randn(1, 4, 8, 8)
            out = patch({"input": x, "cond": x - cond_d, "uncond": x - uncond_d, "cond_denoised": cond_d, "uncond_denoised": uncond_d,
                         "cond_scale": 9.0, "sigma": torch.tensor([2.0])})
            if isinstance(timing, CONST):
                self.assertAlmostEqual(float((x - out).std()), float(cond_d.std()), places=4)
            else:
                self.assertEqual(out.shape, x.shape)
                self.assertTrue(torch.isfinite(out).all())
        # Five dimensions (Anima, video): no error, the shape kept.
        patch = sampling.apply(Model(CONST()), {"rescalecfg": {"multiplier": 0.7}}).cfg
        x = torch.randn(1, 16, 1, 8, 8)
        out = patch({"input": x, "cond_denoised": torch.randn_like(x), "uncond_denoised": torch.randn_like(x), "cond_scale": 5.0,
                     "sigma": torch.tensor([0.5])})
        self.assertEqual(out.shape, x.shape)

    def test_auto_cfg_reaches_a_tenth_of_the_cfg(self):
        torch = torch_or_skip(self)
        patch = sampling.apply(Model(), sampling.clean({"autocfg": True})).cfg
        x = torch.zeros(1, 4, 16, 16)
        cond_d, uncond_d = torch.randn(1, 4, 16, 16) * 3, torch.randn(1, 4, 16, 16)
        args = {"input": x, "cond_denoised": cond_d, "uncond_denoised": uncond_d, "cond_scale": 12.0, "sigma": torch.tensor([3.0])}
        out = patch(dict(args))
        # As the original: the picture at the reference CFG (8) measured per channel, and each
        # channel's guidance scaled by 8 * (CFG / 10) / its reach.
        cond, uncond = x - cond_d, x - uncond_d
        reach = cfg_fixes.denoised_ranges((x - (uncond + 8.0 * (cond - uncond)))[0], "hard", 0.25)
        for c in range(4):
            expected = uncond[0, c] + 8.0 * 1.2 / reach[c] * (cond[0, c] - uncond[0, c])
            self.assertTrue(torch.allclose(out[0, c], expected, atol=1e-5))
        args["cond_scale"] = 1
        self.assertTrue(torch.equal(patch(args), x - cond_d))

    def test_skimmed_leaves_what_does_not_overshoot(self):
        torch = torch_or_skip(self)
        x = torch.zeros(1, 1, 1, 2)
        cond = torch.tensor([[[[1.0, 1.0]]]])
        uncond = torch.tensor([[[[0.5, 2.0]]]])
        made = cfg_fixes.skimmed(x, cond, uncond, 7.0, 3.0, True)
        # First value: the push away from uncond goes the way cond already points, so CFG
        # overshoots it and it is skimmed; the second is pushed back towards zero and kept.
        self.assertLess(float(made[0, 0, 0, 0]), 1.0)
        self.assertEqual(float(made[0, 0, 0, 1]), 1.0)
        self.assertTrue(torch.equal(cond, torch.tensor([[[[1.0, 1.0]]]])))  # the given one is not changed
        patch = sampling.apply(Model(), sampling.clean({"skimmed": True})).pre
        out = patch({"conds_out": [cond, uncond], "cond_scale": 7.0, "input": x, "sigma": torch.tensor([5.0])})
        self.assertEqual(len(out), 2)
        self.assertTrue(math.isfinite(float(out[0].sum())))


if __name__ == "__main__":
    unittest.main()
