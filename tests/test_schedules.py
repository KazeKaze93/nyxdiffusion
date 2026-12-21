"""The schedules ComfyUI has only as nodes (nyxdiffusion/comfy.py SIGMA_SCHEDULES)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, describe  # noqa: E402

EXTRAS = r"D:\SD\Packages\ComfyUI\comfy_extras"


class SchedulesTest(unittest.TestCase):
    def test_align_your_steps_table_by_model(self):
        self.assertEqual(comfy.ays_model_type("SDXL"), "SDXL")
        self.assertEqual(comfy.ays_model_type("SDXLRefiner"), "SDXL")
        self.assertEqual(comfy.ays_model_type("SD15"), "SD1")
        self.assertEqual(comfy.ays_model_type("SD20"), "SD1")
        for other in ("Flux", "Lumina2", "Anima", "", None):
            self.assertIsNone(comfy.ays_model_type(other), other)

    def test_both_are_described(self):
        for name in comfy.SIGMA_SCHEDULES:
            self.assertEqual(describe.scheduler(name)["source"], "named", name)

    def test_the_nodes_are_there_and_take_what_is_given(self):
        if not os.path.isdir(EXTRAS):
            self.skipTest("no ComfyUI on this machine")
        for name, (module, kind) in comfy.SIGMA_SCHEDULES.items():
            with open(os.path.join(EXTRAS, module + ".py"), encoding="utf-8") as source:
                text = source.read()
            self.assertIn("class %s" % kind, text, name)
        with open(os.path.join(EXTRAS, "nodes_align_your_steps.py"), encoding="utf-8") as source:
            self.assertIn("def execute(cls, model_type, steps, denoise)", source.read())
        with open(os.path.join(EXTRAS, "nodes_gits.py"), encoding="utf-8") as source:
            self.assertIn("def execute(cls, coeff, steps, denoise)", source.read())


class Flux2Test(unittest.TestCase):
    """FLUX.2's schedule follows the size the pass is drawn at (the Flux2Scheduler node)."""

    def setUp(self):
        import types

        import torch

        self.asked = []
        test = self

        class Flux2Scheduler(object):
            @classmethod
            def execute(cls, steps, width, height):
                test.asked.append((steps, width, height))
                return types.SimpleNamespace(result=(torch.linspace(1, 0, steps + 1),))

        extras = types.ModuleType("comfy_extras")
        flux = types.ModuleType("comfy_extras.nodes_flux")
        flux.Flux2Scheduler = Flux2Scheduler
        self.saved = {name: sys.modules.get(name) for name in ("comfy_extras", "comfy_extras.nodes_flux")}
        sys.modules.update({"comfy_extras": extras, "comfy_extras.nodes_flux": flux})

    def tearDown(self):
        for name, module in self.saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module

    def test_the_size_and_the_steps_reach_the_node(self):
        sigmas = comfy.flux2_sigmas(4, 4, 1024, 1024, False)
        self.assertEqual(self.asked, [(4, 1024, 1024)])
        self.assertEqual([round(float(one), 3) for one in sigmas], [1.0, 0.75, 0.5, 0.25, 0.0])
        comfy.flux2_sigmas(4, 4, 1536, 2048, False)  # a finish at a larger size: its own schedule
        self.assertEqual(self.asked[-1], (4, 1536, 2048))
        comfy.flux2_sigmas(0, 0, 512, 512, False)
        self.assertEqual(self.asked[-1], (1, 512, 512))

    def test_a_pass_over_a_picture_runs_the_last_steps(self):
        sigmas = comfy.flux2_sigmas(8, 3, 1024, 1024, False)
        self.assertEqual([round(float(one), 3) for one in sigmas], [0.375, 0.25, 0.125, 0.0])

    def test_discard_penultimate_sigma(self):
        sigmas = comfy.flux2_sigmas(4, 4, 1024, 1024, True)
        self.assertEqual(self.asked, [(5, 1024, 1024)])
        self.assertEqual([round(float(one), 3) for one in sigmas], [1.0, 0.8, 0.6, 0.4, 0.0])
        sigmas = comfy.flux2_sigmas(8, 2, 1024, 1024, True)
        self.assertEqual([round(float(one), 3) for one in sigmas], [0.333, 0.222, 0.0])

    def test_the_engine_node_is_the_size_aware_one(self):
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "Engine", "comfyui", "comfy_extras", "nodes_flux.py")
        if not os.path.isfile(path):
            self.skipTest("no engine here")
        with open(path, encoding="utf-8") as source:
            text = source.read()
        self.assertIn("def execute(cls, steps, width, height)", text)
        self.assertIn("mu = compute_empirical_mu(image_seq_len, num_steps)", text)


if __name__ == "__main__":
    unittest.main()
