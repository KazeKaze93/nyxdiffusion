"""A spot drawn to fit what is around it: which checkpoints it is offered with, and the turns of
nyxdiffusion.around on a model small enough to know the answer of."""
import os
import shutil
import sys
import tempfile
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import around  # noqa: E402
from nyxdiffusion.host import NO_INPAINT_MODEL, FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

PROMAX = "diffusion_pytorch_model_promax.safetensors"


class OfferedTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def works(self, ways):
        asked = []

        class Host(FakeHost):
            def inpaint_model(self):
                return PROMAX

            def fit_way(self, model):
                return ways[model]

            def repaint(self, image, mask, params, how):
                asked.append(dict(how))
                return FakeHost.repaint(self, image, mask, params, how)

        works = Works(Host(), self.root)
        picture = works.library.add(Image.new("RGB", (256, 256), (90, 120, 160)), {"prompt": "a hill", "model": "fake-a"}, "s1")
        return works, picture["id"], asked

    def wait(self, works, answer):
        job = works.queue.get(answer["job"]["id"])
        for _ in range(400):
            if job.state in ("done", "error", "stopped"):
                break
            import time

            time.sleep(0.02)
        return job

    def test_not_with_a_checkpoint_the_controlnet_is_not_made_for(self):
        """[FIX-012] With a ProMax file there it was offered, and tried, on every checkpoint."""
        works, picture, asked = self.works({"fake-a": ("", "Not with this one."), "fake-b": ("control", "")})
        self.assertEqual(works.answer_options()[1]["repaint"]["fits"], {"fake-a": "", "fake-b": "control"})
        strokes = [{"points": [[40, 40], [120, 40]], "width": 30}]
        for answer in (works.answer_repaint({"id": picture, "strokes": strokes, "prompt": "a tree", "inpaint": True, "count": 1}),
                       works.answer_extend({"id": picture, "sides": {"left": 64}, "inpaint": True, "count": 1})):
            self.assertEqual(answer, (400, {"error": "Not with this one."}))
        self.assertEqual(asked, [])
        # Without it the pass is made as ever.
        status, answer = works.answer_repaint({"id": picture, "strokes": strokes, "prompt": "a tree", "count": 1})
        self.assertEqual((status, self.wait(works, answer).state), (200, "done"))
        self.assertFalse(asked[0].get("inpaint") or asked[0].get("around"))

    def test_each_way_is_what_the_engine_is_told(self):
        strokes = [{"points": [[40, 40], [120, 40]], "width": 30}]
        for way, told in (("control", {"inpaint": PROMAX}), ("turns", {"around": True})):
            works, picture, asked = self.works({"fake-a": (way, ""), "fake-b": ("", "no")})
            for answer in (works.answer_repaint({"id": picture, "strokes": strokes, "prompt": "a tree", "inpaint": True, "count": 1}),
                           works.answer_extend({"id": picture, "sides": {"left": 64}, "inpaint": True, "count": 1})):
                self.assertEqual(answer[0], 200)
                self.assertEqual(self.wait(works, answer[1]).state, "done")
            self.assertEqual([dict((key, how[key]) for key in ("inpaint", "around") if how.get(key)) for how in asked], [told, told])

    def test_the_engine_tells_them_by_family_and_base(self):
        """[FIX-012] SDXL takes the ControlNet; SD 1.5 and the families of other models do not."""
        from nyxdiffusion import comfy

        bases = {"xl.safetensors": "SDXL", "old.safetensors": "SD 1.5", "odd.safetensors": "", PROMAX: "SDXL"}
        families = {"klein.safetensors": "flux2klein", "turbo.safetensors": "zimage", "qwen.safetensors": "qwenimage21"}

        class Host(comfy.ComfyHost):
            net = PROMAX

            def models(self):
                return [name for name in bases if name != PROMAX] + list(families)

            def model(self):
                return "xl.safetensors"

            def family(self, name):
                return families.get(name)

            def inpaint_model(self):
                return self.net

            def _base_of_file(self, path):
                return bases[path]

        paths = types.ModuleType("folder_paths")
        paths.get_full_path = lambda kind, name: name
        held = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = paths
        self.addCleanup(lambda: sys.modules.__setitem__("folder_paths", held) if held else sys.modules.pop("folder_paths", None))
        host = object.__new__(Host)
        ways = dict((name, host.fit_way(name)) for name in host.models())
        self.assertEqual(dict((name, way) for name, (way, _why) in ways.items()),
                         {"xl.safetensors": "control", "old.safetensors": "", "odd.safetensors": "control", "klein.safetensors": "turns", "turbo.safetensors": "", "qwen.safetensors": ""})
        self.assertIn("does not work with old.safetensors", ways["old.safetensors"][1])
        self.assertIn("made for SDXL checkpoints", ways["qwen.safetensors"][1])
        # Without the ControlNet it is said to be missing only where it would help.
        host.net = ""
        self.assertEqual(host.fit_way("xl.safetensors"), ("missing", NO_INPAINT_MODEL))
        self.assertEqual([host.fit_way(name)[0] for name in ("old.safetensors", "qwen.safetensors", "klein.safetensors")], ["", "", "turns"])


class TurnsTest(unittest.TestCase):
    """A model that expects one flat value over the whole picture: the mean of what it is shown."""

    def masked(self, sigmas, expects):
        import torch

        calls = []

        class Inner(object):
            class inner_model(object):
                @staticmethod
                def scale_latent_inpaint(x, sigma, noise, latent_image):
                    return float(sigma[0]) * noise + (1.0 - float(sigma[0])) * latent_image

            def __call__(self, x, sigma, model_options=None, seed=None):
                calls.append(float(sigma[0]))
                return expects(x, float(sigma[0]))

        class Masked(object):
            def __init__(self):
                self.inner_model = Inner()
                self.sigmas = torch.tensor(sigmas)
                self.latent_image = torch.full((1, 1, 8, 8), 2.0)
                self.noise = torch.randn((1, 1, 8, 8), generator=torch.Generator().manual_seed(1))

            def __call__(self, x, sigma, denoise_mask=None, model_options=None, seed=None):
                calls.append("plain")
                return x

        return Masked(), calls

    def spot(self):
        import torch

        mask = torch.zeros((1, 1, 8, 8))
        mask[..., 2:6, 2:6] = 1.0
        return mask

    def test_what_is_around_is_the_picture_and_the_turns_cost_a_run_each(self):
        import torch

        masked, calls = self.masked([1.0, 0.75, 0.5, 0.0], lambda x, level: torch.full_like(x, 5.0))
        x = torch.randn((1, 1, 8, 8), generator=torch.Generator().manual_seed(2))
        before, mask = x.clone(), self.spot()
        made = around.Around(masked, 3, 7)(x, torch.tensor([0.75]), denoise_mask=mask)
        self.assertEqual(calls, [0.75] * 4)
        self.assertTrue(torch.all(made[mask == 0] == 2.0))
        self.assertTrue(torch.all(made[mask == 1] == 5.0))
        self.assertFalse(torch.equal(before, x))   # the sampler goes on from where the turns came
        self.assertTrue(torch.isfinite(x).all())

    def test_the_same_seed_gives_the_same_and_another_another(self):
        import torch

        def run(seed):
            masked, _calls = self.masked([1.0, 0.75, 0.0], lambda x, level: x * 0.5)
            x = masked.noise.clone()
            around.Around(masked, 2, seed)(x, torch.tensor([1.0]), denoise_mask=self.spot())
            return x

        self.assertTrue(torch.equal(run(3), run(3)))
        self.assertFalse(torch.equal(run(3), run(4)))

    def test_the_last_step_and_a_pass_without_a_spot_are_the_ordinary_ones(self):
        import torch

        masked, calls = self.masked([1.0, 0.5, 0.0], lambda x, level: x)
        turned = around.Around(masked, 3, 7)
        x = masked.noise.clone()
        turned(x, torch.tensor([0.5]), denoise_mask=self.spot())
        turned(x, torch.tensor([1.0]), denoise_mask=None)
        self.assertEqual(calls, ["plain", "plain"])
        self.assertTrue(torch.equal(x, masked.noise))

    def test_the_turns_come_to_rest_where_the_model_expects_the_spot(self):
        """Many turns at one level: the spot's mean goes to what the model expects there, noised."""
        import torch

        masked, _calls = self.masked([1.0, 0.6, 0.3, 0.0], lambda x, level: torch.full_like(x, 5.0))
        x = torch.zeros((1, 1, 8, 8))
        around.Around(masked, 400, 7)(x, torch.tensor([0.6]), denoise_mask=torch.ones((1, 1, 8, 8)))
        # x = 0.4 * 5 + 0.6 * noise
        self.assertAlmostEqual(float(x.mean()), 2.0, delta=0.35)
        self.assertAlmostEqual(float(x.std()), 0.6, delta=0.2)


if __name__ == "__main__":
    unittest.main()
