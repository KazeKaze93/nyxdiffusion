"""Qwen-Image, the first one and 2512: a family told by its header from Edit, Layered and 2.1, drawn as its
templates say, with its LoRAs named and read in every way they are published."""
import json
import os
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import torch  # noqa: E402

from nyxdiffusion import around, comfy, flux1, model_index, regions, what_model  # noqa: E402

WIDE = 3072
MODEL = {"txt_norm.weight": [3584], "img_in.weight": [WIDE, 64], "txt_in.weight": [WIDE, 3584], "proj_out.weight": [64, WIDE],
         "transformer_blocks.0.img_mod.1.weight": [6 * WIDE, WIDE], "transformer_blocks.0.img_mlp.net.0.proj.weight": [4 * WIDE, WIDE],
         "transformer_blocks.0.attn.to_q.weight": [WIDE, WIDE], "transformer_blocks.59.attn.to_q.weight": [WIDE, WIDE]}
# A tensor each of its relatives has beside those.
EDIT_2511 = dict(MODEL, __index_timestep_zero__=[0])
LAYERED = dict(MODEL, **{"time_text_embed.addition_t_embedding.weight": [2, WIDE]})
LENS = dict(MODEL, **{"transformer_blocks.0.img_mlp.w1.weight": [4 * WIDE, WIDE]})
QWEN_21 = {"txt_in.text_norm.weight": [4096], "img_in.weight": [4096, 64], "transformer_blocks.0.img_mlp.gate_up.weight": [24576, 4096]}


def header(shapes, metadata=None):
    made = dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())
    return dict(made, __metadata__=metadata) if metadata else made


def prefixed(shapes, prefix="model.diffusion_model."):
    return dict((prefix + name, shape) for name, shape in shapes.items())


class Files(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def file(self, name, shapes, metadata=None, side=None):
        path = os.path.join(self.folder.name, name)
        about = dict((one, {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}) for one, shape in shapes.items())
        raw = json.dumps(dict(about, __metadata__=metadata) if metadata else about).encode()
        with open(path, "wb") as made:
            made.write(struct.pack("<Q", len(raw)) + raw)
        if side:
            with open(os.path.splitext(path)[0] + ".json", "w", encoding="utf-8") as made:
                json.dump(side, made)
        return path


class FamilyTest(Files):
    def test_told_by_its_header(self):
        """[MODEL-159] Plain and with a prefix, scaled and mixed files; Edit 2511, Layered, Lens and 2.1 are others."""
        scaled = dict(MODEL, scaled_fp8=[0], **{"transformer_blocks.0.attn.to_q.scale_weight": [1]})
        for given in (MODEL, prefixed(MODEL), scaled):
            self.assertEqual(comfy.told_by(header(given)), "qwenimage")
        for given, wanted in ((EDIT_2511, None), (LAYERED, None), (LENS, None), (prefixed(LAYERED), None), (QWEN_21, "qwenimage21")):
            self.assertEqual(comfy.told_by(header(given)), wanted)
        for left in ("txt_norm.weight", "img_in.weight", "transformer_blocks.0.img_mod.1.weight"):
            self.assertIsNone(comfy.told_by(header(dict((name, shape) for name, shape in MODEL.items() if name != left))), left)
        self.assertIsNone(comfy.told_by(header(dict(MODEL, **{"txt_norm.weight": [2560]}))))

    def test_what_draws_and_what_only_edits(self):
        """[MODEL-160] The first Edit and 2509 have its tensors: their name keeps them out of the models to draw with."""
        for name, shapes, draws, edits in (
                ("qwen_image_fp8_e4m3fn.safetensors", MODEL, "qwenimage", None), ("qwen_image_2512_bf16.safetensors", prefixed(MODEL), "qwenimage", None),
                ("qwen_image_edit_2509_fp8.safetensors", MODEL, None, "qwen_image_edit"), ("Qwen-Image-Edit.safetensors", MODEL, None, "qwen_image_edit"),
                ("q.safetensors", EDIT_2511, None, "qwen_image_edit"), ("qwen_image_layered.safetensors", LAYERED, None, None)):
            path = self.file(name, shapes)
            self.assertEqual((comfy.drawing_family(name, path), comfy.edit_only_of(name, header(shapes))), (draws, edits), name)
        self.assertEqual(comfy.drawing_family("gone.safetensors", os.path.join(self.folder.name, "gone.safetensors")), None)

    def test_a_download_says_whether_it_runs(self):
        """[MODEL-161] Layered is named as one that does not run, not as Qwen-Image."""
        for name, shapes, wanted in (("qwen_image.safetensors", MODEL, (True, "")), ("qwen_image_edit.safetensors", MODEL, (True, "")),
                                     ("qwen_image_layered.safetensors", LAYERED, (False, "Qwen-Image-Layered"))):
            found = what_model.what(self.file(name, shapes), "checkpoints")
            self.assertEqual((found["kind"], (found["runs"], found["called"])), ("diffusion_models", wanted), name)

    def test_its_values_go_by_the_name(self):
        """[MODEL-162] 20 steps for the first, 50 for 2512, CFG 4; a distilled or Lightning file has its own few and CFG 1."""
        parts = comfy.parts_of("qwenimage", header(MODEL))
        edit = comfy.EDIT_ONLY["qwen_image_edit"]
        self.assertEqual((parts["encoder"], parts["vae"], parts["clip_type"]), (edit["encoder"], edit["vae"], edit["clip_type"]))
        for name, steps, cfg in (("qwen_image_fp8_e4m3fn.safetensors", 20, 4.0), ("Qwen-Image-Q4_K_M.gguf", 20, 4.0), ("my mix.safetensors", 20, 4.0),
                                 ("sub/qwen_image_2512_fp8_e4m3fn.safetensors", 50, 4.0), ("2512/qwen_image.safetensors", 20, 4.0),
                                 ("qwen_image_distill_full_fp8_e4m3fn.safetensors", 15, 1.0), ("qwen_image_2512_distill.safetensors", 15, 1.0),
                                 ("Qwen-Image-Lightning.safetensors", 8, 1.0), ("qwen_image_2512_lightning_8steps.gguf", 8, 1.0),
                                 ("qwen_image_2512_fp8_scaled_lightning_4steps.safetensors", 4, 1.0), ("qwen-image-4-step.safetensors", 4, 1.0)):
            self.assertEqual(comfy.made_for(name, "qwenimage"),
                             {"steps": steps, "cfg": cfg, "sampler": "euler", "scheduler": "simple", "width": 1328, "height": 1328}, name)
        self.assertEqual((comfy.SHIFTS["qwenimage"], comfy.size_step("qwenimage")), (3.16, 16))
        self.assertNotIn("qwenimage", comfy.READING_FAMILIES)


class LoraTest(Files):
    # A layer of each way its LoRAs are published: ai-toolkit, diffusers, musubi, SimpleTuner, lightx2v, DiffSynth, PEFT.
    WAYS = ["diffusion_model.transformer_blocks.%d.%s.lora_A.weight", "transformer.transformer_blocks.%d.%s.lora.down.weight",
            "transformer_blocks.%d.%s.lora_down.weight", "transformer_blocks.%d.%s.lora_A.default.weight", "base_model.model.transformer_blocks.%d.%s.lora_A.weight"]

    def base(self, name, shapes, metadata=None, civitai=None):
        side = {"baseModel": civitai} if civitai else None
        return model_index.describe_file("loras", self.folder.name, self.file(name, shapes, metadata, side))["base"]

    def test_a_lora_is_named_by_its_layers(self):
        """[MODEL-163] By a layer only it has, or by blocks past FLUX.1's; a LoRA of FLUX.1, SD 3.5 or 2.1 with such names is not taken."""
        for way in self.WAYS:
            for block, layer in ((0, "img_mlp.net.2"), (3, "txt_mod.1"), (20, "attn.to_q"), (59, "attn.add_k_proj")):
                self.assertEqual(self.base("a.safetensors", {way % (block, layer): [16, WIDE]}), "Qwen-Image", way % (block, layer))
            self.assertEqual(self.base("a.safetensors", {way % (18, "attn.to_q"): [16, WIDE]}), "", way)
            self.assertEqual(self.base("a.safetensors", {way % (30, "attn.to_q"): [16, 2432]}), "", way)
        self.assertEqual(self.base("a.safetensors", {"lora_unet_transformer_blocks_40_attn_to_q.lora_down.weight": [16, WIDE]}), "Qwen-Image")
        self.assertEqual(self.base("a.safetensors", {"lycoris_transformer_blocks_0_img_mlp_net_2.lokr_w1": [16, 16]}), "Qwen-Image")
        self.assertEqual(self.base("a.safetensors", {"transformer.single_transformer_blocks.30.attn.to_q.lora_A.weight": [16, WIDE]}), "FLUX.1")
        self.assertEqual(self.base("qwen look.safetensors", {"transformer_blocks.0.img_mlp.gate_layer.lora_A.default.weight": [16, 4096]}), "Qwen-Image 2.1")

    def test_a_lora_of_a_few_blocks_is_named_by_what_is_said(self):
        """[MODEL-164] Its first blocks look like FLUX.1's: the metadata, Civitai's base model or the name say whose they are."""
        few = {"diffusion_model.transformer_blocks.3.attn.to_q.lora_A.weight": [16, WIDE]}
        self.assertEqual(self.base("a.safetensors", few), "")
        self.assertEqual(self.base("b.safetensors", few, {"ss_base_model_version": "qwen_image"}), "Qwen-Image")
        self.assertEqual(self.base("c.safetensors", few, None, "Qwen"), "Qwen-Image")
        self.assertEqual(self.base("d.safetensors", few, None, "Qwen 2.1"), "")
        self.assertEqual(self.base("qwen-look.safetensors", few), "Qwen-Image")

    def test_the_loras_of_edit_and_layered_stand_apart(self):
        """[MODEL-165] One architecture, another family: only what is said tells, and "meditation" does not say edit."""
        deep = {"transformer.transformer_blocks.40.attn.to_q.lora_A.weight": [16, WIDE]}
        for name, wanted in (("Qwen-Image-Edit-2511-Angles", "Qwen-Image-Edit"), ("qwen_2509_scene", "Qwen-Image-Edit"), ("QwenEdit look", "Qwen-Image-Edit"),
                             ("qwen_layered_x", "Qwen-Image-Layered"), ("qwen_meditation", "Qwen-Image"), ("Qwen-Image-2512-Lightning-4steps", "Qwen-Image")):
            self.assertEqual(self.base(name + ".safetensors", deep), wanted, name)
        self.assertEqual(self.base("x.safetensors", deep, {"modelspec.architecture": "qwen-image-edit/lora"}), "Qwen-Image-Edit")
        whole = lambda shapes, name: model_index.describe_file("diffusion_models", self.folder.name, self.file(name, shapes))["base"]  # noqa: E731
        self.assertEqual([whole(MODEL, "m.safetensors"), whole(prefixed(MODEL), "p.safetensors"), whole(EDIT_2511, "e.safetensors"), whole(LAYERED, "l.safetensors")],
                         ["Qwen-Image", "Qwen-Image", "Qwen-Image-Edit", "Qwen-Image-Layered"])

    def test_the_names_of_peft_are_read(self):
        """[MODEL-166] ComfyUI passed over every layer of such a file and said it in its log alone."""
        given = {"base_model.model.transformer_blocks.0.attn.to_q.lora_A.weight": 1, "base_model.model.txt_in.lora_A.weight": 2}
        self.assertEqual(flux1.usual_names(given), {"transformer.transformer_blocks.0.attn.to_q.lora_A.weight": 1, "transformer.txt_in.lora_A.weight": 2})
        for name in ("base_model.model.double_blocks.0.img_attn.qkv.lora_A.weight", "base_model.model.layers.0.attn1.to_q.lora_A.weight",
                     "transformer_blocks.0.attn.to_q.lora_A.weight"):
            self.assertEqual(flux1.usual_names({name: 1}), {name: 1}, name)


class RegionsTest(unittest.TestCase):
    def test_its_words_stand_before_the_picture(self):
        """[MODEL-167] The joint call of its attention, the heads apart and the words first, is followed; its mask is kept."""
        owners = {0: regions.text_owners([5, 2, 2]), 1: regions.text_owners([9])}
        found = regions.JointRegions(regions.split(4, 2, [1, 1]), owners, picture_tokens=8)
        q, v = torch.zeros((2, 1, 17, 4)), torch.zeros((2, 1, 17, 4))
        v[:, :, 5:7], v[:, :, 7:9] = 1.0, -1.0
        plain = []
        out = found.attend(lambda *args, **more: plain.append(True), q, q, v, 1, mask=torch.zeros((2, 1, 17)), skip_reshape=True,
                           transformer_options={"cond_or_uncond": [1, 0]})
        self.assertEqual((found.calls["joint"], plain), (1, []))
        flat = out.reshape(2, 17, -1)
        self.assertGreater(float(flat[1, 9].mean()), 0.0)
        self.assertLess(float(flat[1, 9 + 3].mean()), 0.0)
        self.assertIn("qwenimage", comfy.REGION_FAMILIES)

    def test_what_it_cannot_do_is_said(self):
        """[MODEL-168] No skip-layer guidance for it: the form's option is refused by name, not left out."""
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._checkpoint_for = lambda wanted: "qwen_image.safetensors"
        host.family = lambda name: "qwenimage"
        with self.assertRaisesRegex(RuntimeError, "qwen_image.safetensors is not one"):
            host._check_sampling({"model": "", "sampling": {"slg": {}}})

    def test_a_spot_can_fit_what_is_around(self):
        """[MODEL-172] Fit what is around goes by turns with it; 2.1 was not tried and has none."""
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._checkpoint_for = lambda wanted: wanted
        host.family = lambda name: "qwenimage"
        with mock.patch.dict(sys.modules, {"folder_paths": types.ModuleType("folder_paths")}):
            self.assertEqual(host.fit_way("qwen.safetensors")[0], "turns")
        self.assertNotIn("qwenimage21", around.TURNS)


if __name__ == "__main__":
    unittest.main()
