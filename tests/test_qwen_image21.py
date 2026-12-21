"""Qwen-Image 2.1 (ROADMAP §11, reForge 1aaa3b2): a family that draws and edits, told by its
header; an edit reads the picture and the other pictures through its text encoder and as
reference latents (TextEncodeQwenImage21), the start the size of the first picture."""
import os
import sys
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import comfy, model_index  # noqa: E402

NAME = "qwen_image_2.1_int8_convrot.safetensors"


def header(**shapes):
    return dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())


# The tensors that tell it, as in the published file (its 32 blocks cut to one).
QWEN21 = header(**{"txt_in.text_norm.weight": [4096], "img_in.weight": [4096, 64], "modulation.1.weight": [16384, 4096],
                   "transformer_blocks.0.img_mlp.gate_up.weight": [24576, 4096], "proj_out.weight": [64, 4096]})


class FamilyTest(unittest.TestCase):
    def test_told_by_its_header(self):
        self.assertEqual(comfy.told_by(QWEN21), "qwenimage21")
        # Its own text norm and a latent of 64 channels, both.
        self.assertIsNone(comfy.told_by(header(**{"txt_in.text_norm.weight": [4096], "img_in.weight": [4096, 128]})))
        self.assertIsNone(comfy.told_by(header(**{"img_in.weight": [4096, 64], "txt_norm.weight": [3584]})))
        # Not a model that only edits (Qwen-Image-Edit has txt_norm), even with "edit" in its name.
        self.assertIsNone(comfy.edit_only_of("qwen_image_2.1_edit.safetensors", QWEN21))

    def test_its_parts_and_values_are_the_core_templates(self):
        parts = comfy.parts_of("qwenimage21", QWEN21)
        self.assertEqual((parts["encoder"], parts["clip_type"], parts["vae"]), (("qwen3vl_8b",), "qwen_image", ("qwen_image_2.1_vae",)))
        self.assertEqual(comfy.made_for(NAME, "qwenimage21"),
                         {"steps": 25, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024})
        self.assertEqual(comfy.made_for("qwen_image_2.1_turbo_int8_convrot.safetensors", "qwenimage21")["steps"], 8)
        self.assertIn("qwenimage21", comfy.EDIT_FAMILIES)
        # Its schedule is the model's own: a request's shift does not go to it.
        self.assertNotIn("qwenimage21", comfy.SHIFTS)

    def test_the_model_index_names_it(self):
        self.assertEqual(model_index.base_by_tensors(list(QWEN21)), "Qwen-Image 2.1")
        self.assertEqual(model_index.base_by_tensors(["transformer.double_stream_modulation_img.lin.weight"]), "FLUX.2")


class RefusedTest(unittest.TestCase):
    def setUp(self):
        host = object.__new__(comfy.ComfyHost)
        host._checkpoint_for = lambda model: model or NAME
        host.family = lambda name: "qwenimage21" if name == NAME else None
        host._models = lambda name: self.fail("nothing is loaded for a refused request")
        self.host = host

    def test_parts_of_the_frame(self):
        with self.assertRaises(RuntimeError) as raised:
            self.host._regional("model", "p", "n", {"model": NAME, "regions": {"parts": [{}]}}, 1024, 1024)
        self.assertIn("not on Qwen-Image 2.1", str(raised.exception))
        self.assertEqual(self.host._regional("m", "p", "n", {"model": NAME}, 1024, 1024), ("m", "p", "n"))

    def test_skip_layer_guidance(self):
        with self.assertRaises(RuntimeError) as raised:
            self.host._check_sampling({"model": NAME, "sampling": {"slg": {}}})
        self.assertIn("works on diffusion transformers", str(raised.exception))


class EditTest(unittest.TestCase):
    """ComfyHost.edit() on Qwen-Image 2.1, its node stubbed: what it is given, what is sampled."""

    def setUp(self):
        seen = self.seen = {}

        class Encode(object):
            @classmethod
            def PREPARE_CLASS_CLONE(cls, hidden):
                return cls

            @classmethod
            def execute(cls, clip, prompt, negative, vae=None, resolution=1024, images=None):
                seen["encode"] = (clip, prompt, negative, vae, resolution, dict((name, tuple(one.shape)) for name, one in images.items()))
                return ("positive", "negative", {"samples": "start"})

        qwen = types.ModuleType("comfy_extras.nodes_qwen")
        qwen.TextEncodeQwenImage21 = Encode
        extras = types.ModuleType("comfy_extras")
        extras.nodes_qwen = qwen
        helpers = types.ModuleType("node_helpers")  # what the edit of other families uses
        self.saved = {name: sys.modules.get(name) for name in ("comfy_extras", "comfy_extras.nodes_qwen", "node_helpers")}
        sys.modules.update({"comfy_extras": extras, "comfy_extras.nodes_qwen": qwen, "node_helpers": helpers})

        host = object.__new__(comfy.ComfyHost)
        host._in_parts = lambda: {NAME: "qwenimage21"}
        host._edit_only = lambda: {}
        host.family = lambda name: host._in_parts().get(name)
        host._for_pass = lambda params: seen.__setitem__("pass", params)
        host._settings = lambda sampler, scheduler, steps, cfg: {"steps": steps, "cfg": cfg, "sampler": sampler, "scheduler": scheduler}
        host._models = lambda name: ("model", "clip", "vae")
        host._with_loras = staticmethod(lambda model, clip, tags, blocks=None: (seen.__setitem__("loras", tags) or model + "+l", clip + "+l"))
        host._conditioning = lambda *rest: self.fail("the words are encoded with the pictures, by the node")

        def sample(model, positive, negative, latent, settings, seed, **rest):
            seen["sample"] = (model, positive, negative, latent, settings, seed)
            return "samples"

        host._sample = sample
        host._picture = lambda vae, samples: seen.__setitem__("picture", (vae, samples)) or Image.new("RGB", (1024, 1024), (9, 9, 9))
        host._run = lambda work: work()
        self.host = host

    def tearDown(self):
        for name, module in self.saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module

    def test_the_pictures_are_read_by_the_encoder_in_order_at_their_own_size(self):
        others = [Image.new("RGB", (300, 200)), Image.new("RGB", (2000, 1000))]
        out, info = self.host.edit(Image.new("RGB", (512, 640)), "put her in the room of picture 2 <lora:light:0.5>",
                                   {"model": NAME, "seed": 7}, others)
        self.assertEqual((out.size, info), ((512, 640), ""))
        clip, prompt, negative, vae, resolution, images = self.seen["encode"]
        self.assertEqual((clip, prompt, negative, vae, resolution), ("clip+l", "put her in the room of picture 2", "", "vae", 1024))
        # The node brings each to about a million pixels itself; it is given them as they are.
        self.assertEqual(images, {"image_1": (1, 640, 512, 3), "image_2": (1, 200, 300, 3), "image_3": (1, 1000, 2000, 3)})
        self.assertEqual(self.seen["loras"], [("light", 0.5)])
        self.assertEqual(self.seen["sample"], ("model+l", "positive", "negative", {"samples": "start"},
                                               {"steps": 25, "cfg": 1.0, "sampler": "euler", "scheduler": "simple"}, 7))
        self.assertEqual((self.seen["picture"], self.seen["pass"]), (("vae", "samples"), {}))

    def test_it_is_an_edit_model(self):
        self.assertEqual(self.host.edit_models(), [NAME])


if __name__ == "__main__":
    unittest.main()
