"""How the model is sampled, set beside the CFG: a request's "shift" for the flow
families that take one, its "prediction" for an SD 1.x or SDXL checkpoint
(nyxdiffusion.web Works.clean, nyxdiffusion.comfy sampled_as and _for_pass, recipes)."""
import os
import shutil
import sys
import tempfile
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, recipes  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class RequestTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-shift-")
        self.works = Works(FakeHost(), self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_a_shift_is_kept_within_its_limits_and_left_out_when_not_one(self):
        clean = self.works.clean
        self.assertEqual(clean({"shift": 3})["shift"], 3.0)
        self.assertIsInstance(clean({"shift": 3})["shift"], float)
        self.assertEqual(clean({"shift": 6.25})["shift"], 6.25)
        self.assertEqual(clean({"shift": 25})["shift"], 20.0)
        self.assertEqual(clean({"shift": 0.001})["shift"], 0.01)
        for given in (0, -1, True, False, "3", None, [3], float("nan")):
            self.assertNotIn("shift", clean({"shift": given}), given)
        self.assertNotIn("shift", clean({}))

    def test_a_prediction_is_one_of_three(self):
        for given in ("eps", "v", "vz"):
            self.assertEqual(self.works.clean({"prediction": given})["prediction"], given)
        for given in ("V", "v_prediction", "", None, 1, True):
            self.assertNotIn("prediction", self.works.clean({"prediction": given}), given)

    def test_the_page_is_told_what_the_engine_takes(self):
        answer = self.works.answer_options()
        options = answer[1] if isinstance(answer, tuple) else answer
        self.assertEqual(options["sampledAs"], {"shifts": {}, "prediction": True, "guided": [], "captioned": [], "ownSchedule": [], "noNegative": [], "noWeights": []})
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        self.assertEqual(host.sample_settings(), {"shifts": {"anima": 3.0, "zimage": 3.0, "krea2": 3.16, "mossimage": 5.0, "qwenimage": 3.16, "flux1": 3.16, "flux1schnell": 1.0, "flux3klein": 16.0, "flux3kleinbase": 16.0, "chroma": 1.0, "ernie": 3.0}, "prediction": True, "guided": ["flux1"], "captioned": ["ideogram4", "ideogram46"],
                         "ownSchedule": ["flux2klein", "ideogram4", "ideogram46"], "noNegative": ["ideogram4"],
                         "noWeights": [one for one in comfy.FAMILIES if one not in ("anima", "flux1", "flux1schnell", "chroma")]})
        host.sample_settings()["shifts"]["anima"] = 9  # a copy: the engine's own is not changed
        self.assertEqual(comfy.SHIFTS["anima"], 3.0)
        from nyxdiffusion.host import Host
        self.assertEqual(Host.sample_settings(host), {"shifts": {}, "prediction": False, "guided": [], "captioned": [], "ownSchedule": [], "noNegative": [], "noWeights": []})

    def test_a_recipe_keeps_them(self):
        made = recipes.clean({"kind": recipes.MARK, "name": "r", "request": {"prompt": "a", "shift": 4.5, "prediction": "vz"}})
        self.assertEqual((made["request"]["shift"], made["request"]["prediction"]), (4.5, "vz"))
        made = recipes.clean({"kind": recipes.MARK, "name": "r", "request": {"prompt": "a"}})
        self.assertNotIn("shift", made["request"])
        self.assertNotIn("prediction", made["request"])


class SampledAsTest(unittest.TestCase):
    """What goes on the model: ModelSamplingAuraFlow for a shift, ModelSamplingDiscrete for a
    prediction, each only on the models that take it."""

    def setUp(self):
        self.done = []
        test = self

        class ModelSamplingAuraFlow(object):
            def patch_aura(self, model, shift):
                test.done.append(("aura", model, shift))
                return (model + "+aura",)

        class ModelSamplingSD3(object):
            def patch(self, model, shift):
                test.done.append(("thousands", model, shift))
                return (model + "+sd3",)

        class ModelSamplingDiscrete(object):
            def patch(self, model, sampling, zsnr):
                test.done.append(("discrete", model, sampling, zsnr))
                return (model + "+discrete",)

        advanced = types.ModuleType("comfy_extras.nodes_model_advanced")
        advanced.ModelSamplingAuraFlow = ModelSamplingAuraFlow
        advanced.ModelSamplingDiscrete = ModelSamplingDiscrete
        advanced.ModelSamplingSD3 = ModelSamplingSD3
        extras = types.ModuleType("comfy_extras")
        extras.nodes_model_advanced = advanced
        self.saved = {name: sys.modules.get(name) for name in ("comfy_extras", "comfy_extras.nodes_model_advanced")}
        sys.modules.update({"comfy_extras": extras, "comfy_extras.nodes_model_advanced": advanced})

    def tearDown(self):
        for name, module in self.saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module

    def test_a_shift_goes_to_the_flow_families_alone(self):
        self.assertEqual(comfy.sampled_as("m", "anima", 6.0, ""), "m+aura")
        self.assertEqual(comfy.sampled_as("m", "zimage", 2.5, ""), "m+aura")
        self.assertEqual(self.done, [("aura", "m", 6.0), ("aura", "m", 2.5)])
        del self.done[:]
        for family in ("flux2klein", None, ""):
            self.assertEqual(comfy.sampled_as("m", family, 6.0, ""), "m", family)
        self.assertEqual(comfy.sampled_as("m", "anima", 0.0, ""), "m")
        self.assertEqual(self.done, [])
        self.assertEqual(sorted(comfy.SHIFTS), ["anima", "chroma", "ernie", "flux1", "flux1schnell", "flux3klein", "flux3kleinbase", "krea2", "mossimage", "qwenimage", "zimage"])

    def test_a_model_that_counts_to_a_thousand_is_shifted_so(self):
        """[MODEL-211] ERNIE-Image with any shift gave noise alone: its time was counted to 1."""
        self.assertEqual(comfy.sampled_as("m", "ernie", 6.0, ""), "m+sd3")
        self.assertEqual(comfy.sampled_as("m", "ernie", 0.0, ""), "m")
        self.assertEqual(self.done, [("thousands", "m", 6.0)])

    def test_a_prediction_goes_to_a_checkpoint_alone(self):
        self.assertEqual(comfy.sampled_as("m", None, 0.0, "eps"), "m+discrete")
        comfy.sampled_as("m", "", 0.0, "v")
        comfy.sampled_as("m", None, 0.0, "vz")
        self.assertEqual(self.done, [("discrete", "m", "eps", False), ("discrete", "m", "v_prediction", False),
                                     ("discrete", "m", "v_prediction", True)])
        del self.done[:]
        self.assertEqual(comfy.sampled_as("m", "anima", 0.0, "v"), "m")
        self.assertEqual(comfy.sampled_as("m", None, 0.0, "x0"), "m")
        self.assertEqual(comfy.sampled_as("m", None, 3.0, ""), "m")  # a checkpoint takes no shift
        self.assertEqual(self.done, [])

    def test_the_pass_reads_them_from_its_settings(self):
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._for_pass({"shift": 4.0, "prediction": "v"})
        self.assertEqual((host._shift, host._prediction), (4.0, "v"))
        host._for_pass({"shift": True, "prediction": "x"})
        self.assertEqual((host._shift, host._prediction), (0.0, ""))
        host._for_pass({})  # a tool's own pass: the model as its file has it
        self.assertEqual((host._shift, host._prediction), (0.0, ""))


if __name__ == "__main__":
    unittest.main()
