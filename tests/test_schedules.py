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


if __name__ == "__main__":
    unittest.main()
