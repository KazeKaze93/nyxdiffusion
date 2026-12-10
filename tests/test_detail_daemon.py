"""Detail Daemon (sampling.detail_schedule, detail_at, detail_daemon_patch): the curve of the
original, and the sigma the model is told, on both hosts through a model function wrapper."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import axes, sampling  # noqa: E402


class Model(object):
    def __init__(self, options=None):
        self.model_options = dict(options or {})

    def clone(self):
        return Model(self.model_options)

    def set_model_unet_function_wrapper(self, wrapper):
        self.model_options["model_function_wrapper"] = wrapper


DEFAULTS = sampling.clean({"detail": True})["detail"]


def schedule(steps, **changed):
    given = dict(DEFAULTS, **changed)
    return sampling.detail_schedule(steps, given["start"], given["end"], given["bias"], given["amount"], given["exponent"],
                                    given["start_offset"], given["end_offset"], given["fade"], given["smooth"])


class DetailDaemonTest(unittest.TestCase):
    def test_defaults_are_the_nodes(self):
        self.assertEqual(DEFAULTS, {"amount": 0.1, "start": 0.2, "end": 0.8, "bias": 0.5, "exponent": 1.0, "start_offset": 0.0,
                                    "end_offset": 0.0, "fade": 0.0, "smooth": True, "cfg_scale_override": 0.0})
        self.assertNotIn("detail", sampling.COMFY_ONLY)  # reForge's sampler hands the model sample_sigmas too

    def test_the_curve(self):
        made = schedule(25)
        self.assertEqual(len(made), 25)
        # Nothing before 20% of the steps (5) and after 80% (19), the amount in the middle (12).
        self.assertTrue(all(value == 0 for value in made[:6] + made[19:]))
        self.assertAlmostEqual(made[12], 0.1)
        self.assertTrue(all(a <= b for a, b in zip(made[5:13], made[6:13])))
        self.assertAlmostEqual(sum(schedule(25, fade=0.5)), sum(made) * 0.5)
        self.assertEqual(schedule(25, start_offset=0.05)[:5], [0.05] * 5)
        self.assertEqual(len(schedule(1)), 1)
        self.assertEqual(len(schedule(4)), 4)

    def test_between_steps(self):
        sigmas = [10.0, 5.0, 2.0, 0.0]
        values = [0.0, 1.0, 0.5]
        self.assertEqual(sampling.detail_at(5.0, sigmas, values), 1.0)
        self.assertAlmostEqual(sampling.detail_at(7.5, sigmas, values), 0.5)
        self.assertAlmostEqual(sampling.detail_at(3.5, sigmas, values), 0.75)
        self.assertEqual(sampling.detail_at(11.0, sigmas, values), 0.0)
        self.assertEqual(sampling.detail_at(0.0, sigmas, values), 0.0)

    def test_the_model_is_told_a_lower_sigma(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        calls = []

        def before(apply_model, args):
            calls.append("before")
            return apply_model(args["input"], args["timestep"], **args["c"])

        def apply_model(x, timestep, **c):
            calls.append(float(timestep[0]))
            return x

        sigmas = torch.linspace(10.0, 0.0, 26)
        patched = sampling.apply(Model({"model_function_wrapper": before}), {"detail": DEFAULTS}, cfg=5.0)
        wrapper = patched.model_options["model_function_wrapper"]
        c = {"transformer_options": {"sample_sigmas": sigmas}}
        middle = float(sigmas[12])
        wrapper(apply_model, {"input": torch.zeros(1), "timestep": torch.tensor([middle]), "c": c})
        self.assertEqual(calls[0], "before")
        self.assertAlmostEqual(calls[1], middle * (1 - 0.1 * 0.1 * 5.0), places=5)
        # The first step (outside the curve), and a call without the steps: as given.
        del calls[:]
        wrapper(apply_model, {"input": torch.zeros(1), "timestep": torch.tensor([10.0]), "c": c})
        wrapper(apply_model, {"input": torch.zeros(1), "timestep": torch.tensor([middle]), "c": {}})
        self.assertEqual(calls, ["before", 10.0, "before", middle])
        # cfg_scale_override wins over the pass's CFG.
        patched = sampling.apply(Model(), {"detail": dict(DEFAULTS, cfg_scale_override=1.0)}, cfg=5.0)
        del calls[:]
        patched.model_options["model_function_wrapper"](apply_model, {"input": torch.zeros(1), "timestep": torch.tensor([middle]), "c": c})
        self.assertAlmostEqual(calls[0], middle * (1 - 0.1 * 0.1), places=5)

    def test_compare_axis_over_the_amount(self):
        made = axes._sampling_axis({"option": "detail", "values": ["off", "0.2", "0.5", "-0.3"]})
        self.assertEqual([value["label"] for value in made["values"]], ["off", "0.2", "0.5", "-0.3"])
        self.assertEqual(made["values"][2]["sampling"]["settings"], {"amount": 0.5})


if __name__ == "__main__":
    unittest.main()
