"""Colouring a black and white photo (nyxdiffusion.colour, DDColor rewritten in plain torch): the
file told by its tensors, its size read from them, the spectral norms folded as the norm does when
not training, sRGB and Lab both ways, a small model built from a state dict as the authors' files
keep it, the photo's own lightness kept; and the engine's side: the folder registered, the models
listed in the options, /worker/colour answered (or why not)."""

import base64
import io
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from PIL import Image  # noqa: E402

from nyxdiffusion import colour, engine, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

try:
    import torch
except ImportError:  # the engine's Python has it
    torch = None


def keys(stages=(3, 3, 9, 3)):
    found = ["encoder.arch.downsample_layers.0.0.weight", "decoder.color_decoder.query_feat.weight", "refine_net.0.0.weight_orig"]
    for stage, depth in enumerate(stages):
        found += ["encoder.arch.stages.%d.%d.gamma" % (stage, block) for block in range(depth)]
    return found


class ToldTest(unittest.TestCase):
    def test_a_ddcolor_file_by_its_tensors(self):
        self.assertTrue(colour.is_ddcolor(keys()))
        self.assertTrue(colour.is_ddcolor(keys()[:2] + ["refine_net.0.0.weight"]))
        for one in range(3):
            self.assertFalse(colour.is_ddcolor([key for index, key in enumerate(keys()) if index != one]))
        self.assertFalse(colour.is_ddcolor([]))

    def test_the_files_the_general_one_first(self):
        names = ["notes.txt", "a_paper_tiny.pth", "ddcolor_artistic.pth", "Other.safetensors", "ddcolor_modelscope.pth", "ddcolor_paper.pt",
                 "readme.md", "DDColor_Modelscope_fp16.safetensors"]
        self.assertEqual(colour.ordered(names), ["ddcolor_modelscope.pth", "DDColor_Modelscope_fp16.safetensors", "ddcolor_artistic.pth",
                                                 "ddcolor_paper.pt", "a_paper_tiny.pth", "Other.safetensors"])
        self.assertEqual(colour.ordered([]), [])


@unittest.skipIf(torch is None, "torch is not installed")
class ModelTest(unittest.TestCase):
    def small(self, queries=4):
        """A DDColor of the authors' layout but tiny, its tensors as the authors' files keep them:
        each spectral norm's weight_orig, u and v; a classifier head the model does not use."""
        torch.manual_seed(3)
        model = colour._classes()([1, 1, 2, 1], [8, 8, 16, 16], queries)
        state = {}
        for key, value in model.state_dict().items():
            if key.endswith(".weight") and value.dim() == 4 and (".shuf.conv.0." in key or ".conv.0." in key and "decoder.layers" in key
                                                               or "last_shuf.conv.0" in key or key.startswith("refine_net")):
                stem = key[:-len(".weight")]
                u, v = torch.randn(value.shape[0]), torch.randn(value[0].numel())
                matrix = value.reshape(value.shape[0], -1)
                sigma = float(torch.dot(u, torch.mv(matrix, v)))
                state[stem + ".weight_orig"] = value * sigma
                state[stem + ".weight_u"], state[stem + ".weight_v"] = u, v
            else:
                state[key] = value.clone() + (torch.rand_like(value) * 0.1 if value.is_floating_point() and "running_var" not in key else 0)
        state["encoder.arch.head_cls.weight"] = torch.zeros(4, 16)
        state["encoder.arch.norm.weight"] = torch.ones(16)
        state["decoder.layers.0.bn.num_batches_tracked"] = torch.tensor(5)
        return state

    def test_its_size_read_from_the_tensors(self):
        self.assertEqual(colour.shape_of(self.small(queries=6)), ([1, 1, 2, 1], [8, 8, 16, 16], 6))

    def test_the_spectral_norm_folded_as_it_acts_when_not_training(self):
        torch.manual_seed(1)
        conv = torch.nn.utils.spectral_norm(torch.nn.Conv2d(5, 7, 3))
        conv.train()
        for _ in range(3):
            conv(torch.randn(1, 5, 8, 8))
        conv.eval()
        state = {"c." + key: value for key, value in conv.state_dict().items()}
        folded = colour.folded(state)
        self.assertEqual(sorted(folded), ["c.bias", "c.weight"])
        self.assertTrue(torch.allclose(folded["c.weight"], conv.weight, atol=1e-6))
        x = torch.randn(1, 5, 8, 8)
        self.assertTrue(torch.allclose(torch.nn.functional.conv2d(x, folded["c.weight"], folded["c.bias"]), conv(x), atol=1e-5))

    def test_built_from_the_file_and_the_head_left_out(self):
        model = colour.build({"params": self.small()})
        self.assertFalse(model.training)
        out = model(torch.rand(1, 3, 64, 64))
        self.assertEqual(tuple(out.shape), (1, 2, 64, 64))
        self.assertTrue(torch.isfinite(out).all())
        # Bare tensors are read as well; anything else is refused.
        colour.build(self.small())
        with self.assertRaises(ValueError):
            colour.build({"params": {"some.weight": torch.zeros(1)}})
        broken = self.small()
        del broken["decoder.color_decoder.level_embed.weight"]
        with self.assertRaises(RuntimeError):
            colour.build(broken)

    def test_lab_both_ways(self):
        rgb = torch.tensor([[1.0, 1.0, 1.0], [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, 0.5, 0.5], [0.002, 0.001, 0.003]]).T.reshape(1, 3, 5, 1)
        lab = colour.lab_of(rgb)[0, :, :, 0].T
        # White is L 100, black 0, both without colour; red as OpenCV gives it (53.24, 80.09, 67.20).
        self.assertTrue(torch.allclose(lab[0], torch.tensor([100.0, 0.0, 0.0]), atol=0.01))
        self.assertTrue(torch.allclose(lab[1], torch.tensor([0.0, 0.0, 0.0]), atol=0.01))
        self.assertTrue(torch.allclose(lab[2], torch.tensor([53.24, 80.09, 67.20]), atol=0.05))
        self.assertTrue(torch.allclose(lab[3, 1:], torch.zeros(2), atol=0.01))
        self.assertTrue(torch.allclose(colour.rgb_of(colour.lab_of(rgb)), rgb, atol=1e-4))
        torch.manual_seed(2)
        many = torch.rand(1, 3, 16, 16)
        self.assertTrue(torch.allclose(colour.rgb_of(colour.lab_of(many)), many, atol=1e-4))
        # Out of gamut: held to 0..1.
        far = colour.rgb_of(torch.tensor([50.0, 120.0, -120.0]).reshape(1, 3, 1, 1))
        self.assertTrue(bool((far >= 0).all() and (far <= 1).all()))

    def test_the_model_sees_the_greys_alone(self):
        """A colour photo is coloured as its own greys would be: the model is shown L alone."""
        model = colour.build(self.small())
        torch.manual_seed(5)
        photo = torch.rand(1, 3, 32, 48)
        lab = colour.lab_of(photo)
        lab[:, 1:] = 0.0
        greys = colour.rgb_of(lab)
        self.assertTrue(torch.allclose(colour.coloured(photo, model), colour.coloured(greys, model), atol=2e-3))

    def test_the_photo_keeps_its_own_lightness(self):
        model = colour.build(self.small())
        # Gentle colours (a few units of a and b): inside sRGB, where the lightness can be kept.
        with torch.no_grad():
            model.refine_net[0][0].weight.zero_()
            model.refine_net[0][0].bias.copy_(torch.tensor([6.0, -4.0]))
        torch.manual_seed(4)
        grey = (0.2 + 0.6 * torch.rand(1, 1, 40, 70)).repeat(1, 3, 1, 1)
        made = colour.coloured(grey, model)
        self.assertEqual(tuple(made.shape), (1, 3, 40, 70))
        before, after = colour.lab_of(grey)[:, 0], colour.lab_of(made)[:, 0]
        # The lightness kept where the colours stay inside sRGB (most of it at these colours).
        self.assertLess(float((before - after).abs().max()), 0.5)
        # Its colour is the model's: a 6, b −4 everywhere.
        self.assertTrue(torch.allclose(colour.lab_of(made)[:, 1:].mean((2, 3)), torch.tensor([[6.0, -4.0]]), atol=0.05))


class EngineSideTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-colour-")
        self.host = FakeHost()
        self.works = web.Works(self.host, self.folder)
        grey = Image.linear_gradient("L").resize((60, 40)).convert("RGB")
        self.picture = self.works.library.add(grey, {"prompt": "an old street", "seed": 1}, "a" * 32)

    def tearDown(self):
        self.works.library.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_the_folder_is_registered(self):
        class Paths(object):
            models_dir = os.path.join("m", "models")
            folder_names_and_paths = {"checkpoints": (["x"], {".safetensors"})}
        engine.colour_folder(Paths)
        self.assertEqual(Paths.folder_names_and_paths["colorization"], ([os.path.join("m", "models", "colorization")], set(colour.SUFFIXES)))
        Paths.folder_names_and_paths["colorization"] = (["own"], {".pth"})
        engine.colour_folder(Paths)  # one there already is kept
        self.assertEqual(Paths.folder_names_and_paths["colorization"], (["own"], {".pth"}))
        self.assertIn(("colorization", ("Colorization",)), engine.SM_LAYOUT)

    def test_the_engine_file_imports_nothing_relative(self):
        """engine.py is started as a script: `from . import x` fails there, where tests pass."""
        import ast

        with open(engine.__file__, encoding="utf-8") as handle:
            tree = ast.parse(handle.read())
        relative = [node.lineno for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.level]
        self.assertEqual(relative, [])

    def test_the_models_in_the_options(self):
        self.assertEqual(self.works.answer_options()[1]["colour_models"], ["ddcolor_fake.pth"])
        self.host.colour_files = []
        self.assertEqual(self.works.answer_options()[1]["colour_models"], [])

    def test_the_worker_colours_a_picture(self):
        status, answer = self.works.answer_worker_colour({"id": self.picture["id"]})
        self.assertEqual((status, answer["by"]), (200, "ddcolor_fake.pth"))
        with Image.open(io.BytesIO(base64.b64decode(answer["picture"]))) as image:
            self.assertEqual((image.mode, image.size), ("RGB", (60, 40)))
            red, _, blue = image.getpixel((30, 20))
            self.assertGreater(red, blue)
        status, answer = self.works.answer_worker_colour({"id": self.picture["id"], "model": "ddcolor_fake.pth"})
        self.assertEqual((status, self.host.coloured_by), (200, "ddcolor_fake.pth"))

    def test_why_not(self):
        cases = [({"id": "f" * 32}, "That picture is not in the library."), ({"id": 3}, "That picture is not in the library."),
                 (None, "That picture is not in the library."),
                 ({"id": self.picture["id"], "model": "other.pth"}, "There is no such colouring model.")]
        for body, why in cases:
            self.assertEqual(self.works.answer_worker_colour(body), (200, {"picture": None, "by": "", "error": why}), body)
        broken = self.host.colourised

        def failing(image, model):
            raise RuntimeError("other.pth is not a DDColor model.")
        self.host.colourised = failing
        self.assertEqual(self.works.answer_worker_colour({"id": self.picture["id"]})[1]["error"], "other.pth is not a DDColor model.")
        # A model's picture of another size is brought to the photo's.
        self.host.colourised = lambda image, model: Image.new("RGB", (30, 20), (200, 120, 60))
        answer = self.works.answer_worker_colour({"id": self.picture["id"]})[1]
        with Image.open(io.BytesIO(base64.b64decode(answer["picture"]))) as image:
            self.assertEqual(image.size, (60, 40))
        self.host.colourised = broken
        self.host.colour_files = []
        self.assertEqual(self.works.answer_worker_colour({"id": self.picture["id"]}), (200, {"picture": None, "by": ""}))


if __name__ == "__main__":
    unittest.main()
