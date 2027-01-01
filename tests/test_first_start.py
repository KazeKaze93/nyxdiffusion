"""What the form starts with before the first sheet: the values of the model the host starts with,
and an upscale model where one is on disk."""
import os
import shutil
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

KLEIN = {"steps": 4, "cfg": 1.0, "sampler": "Euler", "scheduler": "Karras", "width": 1024, "height": 1024, "family": "flux2klein"}


class Host(FakeHost):
    names = ["klein.safetensors", "old.safetensors", "xl.safetensors"]
    first = "klein.safetensors"

    def models(self):
        return list(self.names)

    def model(self):
        return self.first

    def model_defaults(self):
        return {"klein.safetensors": dict(KLEIN)}


class FirstValuesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.host = Host()
        self.works = Works(self.host, os.path.join(self.root, "data"))
        self.works._checkpoints_by_name = lambda: {"old.safetensors": ({"base": "SD 1.5"}, {}), "xl.safetensors": ({"base": "SDXL"}, {}),
                                                   "two.safetensors": ({"base": "SD 2"}, {}), "odd.safetensors": ({}, {})}

    def start(self, model):
        self.host.first = model
        found = self.works.settings()
        return tuple(found[key] for key in ("width", "height", "steps", "cfg", "sampler", "scheduler", "model"))

    def test_a_familys_model_starts_with_its_own_values(self):
        self.assertEqual(self.start("klein.safetensors"), (1024, 1024, 4, 1.0, "Euler", "Karras", ""))

    def test_an_older_checkpoint_starts_at_its_size_and_the_rest_as_usual(self):
        usual = self.start("xl.safetensors")
        self.assertEqual(usual[:4], (896, 1152, 25, 5.0))
        self.assertEqual(self.start("old.safetensors"), (512, 768) + usual[2:])
        self.assertEqual(self.start("two.safetensors")[:2], (768, 768))
        for none_known in ("odd.safetensors", "gone.safetensors", ""):
            self.assertEqual(self.start(none_known), usual)

    def test_model_259_what_an_author_advises_is_filled_in(self):
        """[MODEL-259] RealVisXL came with the usual sampler and steps, and its author's advice stood in words only."""
        by_name = {"RealVisXL_V5.0_fp16.safetensors": "sub\\RealVisXL_V5.0_fp16.safetensors", "RealVisXL_V5.0_Lightning_fp16.safetensors": "RealVisXL_V5.0_Lightning_fp16.safetensors"}
        self.works._checkpoints_by_name = lambda: dict((name, ({"base": "SDXL", "file": file}, {})) for name, file in by_name.items())
        usual = self.start("RealVisXL_V5.0_Lightning_fp16.safetensors")
        # A host's own names of them; one it does not have is left at the usual.
        for samplers, schedulers, told in ((["Euler a", "DPM++ SDE"], ["Automatic", "Karras"], {"steps": 30, "sampler": "DPM++ SDE", "scheduler": "Karras"}),
                                           (["euler", "dpmpp_sde"], ["normal", "karras"], {"steps": 30, "sampler": "dpmpp_sde", "scheduler": "karras"}),
                                           (["Euler a"], ["Automatic"], {"steps": 30})):
            self.host.samplers, self.host.schedulers = (lambda found=samplers: found), (lambda found=schedulers: found)
            self.assertEqual(self.works.usual_sizes(), {"RealVisXL_V5.0_fp16.safetensors": told})
        self.assertEqual((usual[2], self.start("RealVisXL_V5.0_fp16.safetensors")[:4]), (25, (896, 1152, 30, 5.0)))

    def test_the_last_sheets_values_win_and_a_kept_finish_alone_is_no_sheet(self):
        self.works._remember(finish={"scale": 2.0, "own": ["scale"]})
        self.assertEqual(self.start("klein.safetensors")[2], 4)
        self.works._remember(request=self.works.clean({"steps": 33, "width": 640, "height": 640}))
        self.assertEqual(self.start("klein.safetensors")[:3], (640, 640, 33))

    def test_the_page_is_told_the_smaller_sizes_and_the_usual_values_stay_usual(self):
        options = self.works.answer_options()[1]
        self.assertEqual(options["usualSizes"], {"old.safetensors": {"width": 512, "height": 768}, "two.safetensors": {"width": 768, "height": 768}})
        self.assertEqual((options["defaults"]["steps"], options["settings"]["steps"]), (25, 4))

    def test_the_upscaler_not_chosen_by_hand_is_the_hosts_usual_one(self):
        self.host.usual_upscaler = lambda: "Nearest"
        self.assertEqual(self.works.clean_finish({})["upscaler"], "Nearest")
        self.assertEqual(self.works.clean_finish({"own": ["upscaler"], "upscaler": "Gone"})["upscaler"], "Nearest")
        self.assertEqual(self.works.clean_finish({"own": ["upscaler"], "upscaler": "Lanczos"})["upscaler"], "Lanczos")
        self.assertEqual(self.works.host_facts()["upscaler"], "Nearest")


class UsualUpscalerTest(unittest.TestCase):
    def usual(self, files):
        """The usual upscaler with these files ({name: size}) among the upscale models."""
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        for name, size in files.items():
            with open(os.path.join(root, name), "wb") as target:
                target.truncate(size)
        paths = types.SimpleNamespace(get_filename_list=lambda kind: list(files) if kind == "upscale_models" else [],
                                      get_full_path=lambda _kind, name: os.path.join(root, name))
        with mock.patch.dict(sys.modules, {"folder_paths": paths}), mock.patch.object(comfy, "LIGHT_UPSCALER", 1000):
            return comfy.ComfyHost.usual_upscaler(mock.Mock(spec=[]))

    def test_plain_resampling_where_there_is_no_upscale_model(self):
        self.assertEqual(self.usual({}), "Lanczos")
        self.assertEqual(self.usual({"1x_Clean.pth": 10, "1x-Skin.pth": 10}), "Lanczos")

    def test_a_quick_model_goes_before_a_slow_one_then_the_name(self):
        self.assertEqual(self.usual({"4x_a_DAT.pth": 1001, "4x_c.pth": 1000, "4x_B.pth": 10}), "4x_B.pth")
        self.assertEqual(self.usual({"4x_z_DAT.pth": 2000, "4x_a_DAT.pth": 3000}), "4x_a_DAT.pth")

    def test_16x_is_not_1x(self):
        self.assertEqual(self.usual({"16x_big.pth": 10, "1x_clean.pth": 10}), "16x_big.pth")
        self.assertEqual(self.usual({"11x_odd.pth": 10}), "11x_odd.pth")


if __name__ == "__main__":
    unittest.main()
