"""Anima 1.2 (Turbo by its name: CFG 1, 10 steps) and Ming-Image Design (ROADMAP §11): a Z-Image
model without Z-Image's pad tokens, read by Ling-mini 2.0, its flow shifted by the picture's
size as its template does (ModelSamplingFlux 1.15, 0.5)."""
import os
import sys
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy  # noqa: E402

ZIMAGE = {"cap_embedder.1.weight": {"shape": [3840, 2560]}, "noise_refiner.0.attention.k_norm.weight": {"shape": [128]},
          "cap_pad_token": {"shape": [1, 3840]}}
MING = dict((name, about) for name, about in ZIMAGE.items() if name != "cap_pad_token")


class AnimaTest(unittest.TestCase):
    def test_turbo_by_its_name(self):
        for name in ("anima-turbo-v1.2.safetensors", "anima-turbo-v1.2b.safetensors", "Anima-Turbo-v1.0.gguf"):
            values = comfy.made_for(name, "anima")
            self.assertEqual((values["steps"], values["cfg"]), (10, 1.0), name)
        for name in ("anima-aesthetic-v1.1.safetensors", "anima-base-v1.0.safetensors"):
            self.assertEqual(comfy.made_for(name, "anima"), comfy.FAMILIES["anima"]["defaults"], name)


class MingTest(unittest.TestCase):
    def test_told_apart_from_z_image(self):
        self.assertEqual(comfy.told_by(MING), "mingimage")
        self.assertEqual(comfy.told_by(ZIMAGE), "zimage")
        # A prefixed pad token is still Z-Image's.
        self.assertEqual(comfy.told_by(dict(MING, **{"model.diffusion_model.cap_pad_token": {"shape": [1, 3840]}})), "zimage")

    def test_its_parts_and_values_are_the_templates(self):
        parts = comfy.parts_of("mingimage", MING)
        self.assertEqual((parts["encoder"], parts["clip_type"], parts["vae"]), (("ling_mini",), "qwen_image", ("ming_image_vae",)))
        self.assertEqual(comfy.made_for("ming_image_0.2_design_int8_convrot.safetensors", "mingimage"),
                         {"steps": 12, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024})
        self.assertEqual(comfy.part_named(["qwen_3_4b.safetensors", "ming_image_0.2_ling_mini_2.0_w4a8.safetensors"], parts["encoder"]),
                         "ming_image_0.2_ling_mini_2.0_w4a8.safetensors")
        self.assertEqual(comfy.part_named(["ae.safetensors", "ming_image_vae_bf16.safetensors"], parts["vae"]), "ming_image_vae_bf16.safetensors")
        self.assertNotIn("mingimage", comfy.SHIFTS)
        self.assertNotIn("mingimage", comfy.REGION_FAMILIES)
        self.assertNotIn("mingimage", comfy.EDIT_FAMILIES)


class SizeShiftTest(unittest.TestCase):
    """_sample puts ModelSamplingFlux on a family that has flux_shift, at the pass's size, and on
    no other; what follows is stopped by a sampler that is not there."""

    def setUp(self):
        seen = self.seen = []

        class Flux(object):
            def patch(self, model, high, low, width, height):
                seen.append((model, high, low, width, height))
                return (model,)

        advanced = types.ModuleType("comfy_extras.nodes_model_advanced")
        advanced.ModelSamplingFlux = Flux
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

    def test_ming_at_the_size_of_its_pass(self):
        self.assertEqual(comfy.size_shifted("m", "mingimage", 1024, 2048), "m")
        self.assertEqual(self.seen, [("m", 1.15, 0.5, 1024, 2048)])

    def test_not_other_families(self):
        for family in ("zimage", "anima", "flux2klein", "qwenimage21", None, "", "gone"):
            self.assertEqual(comfy.size_shifted("m", family, 1024, 1024), "m", family)
        self.assertEqual(self.seen, [])

    def test_the_pass_does_it_before_it_samples(self):
        import inspect

        source = inspect.getsource(comfy.ComfyHost._sample)
        shifted = source.index("model = size_shifted(model, family, latent_image.shape[-1] * ratio, latent_image.shape[-2] * ratio)")
        self.assertLess(source.index("family = self._drawing_family()"), shifted)
        self.assertLess(shifted, source.index("def chosen(sigmas):"))


if __name__ == "__main__":
    unittest.main()
