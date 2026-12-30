"""MOSS-Image: a family told by its one modulation for all blocks, drawn as its template says, with one
block left out of the negative's pass; its picture stands before the words, which the regions follow."""
import os
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import torch  # noqa: E402

from nyxdiffusion import comfy, gguf_models, model_index, regions, sampling  # noqa: E402


def header(*names):
    return dict((name, {"dtype": "BF16", "shape": [1, 1]}) for name in names)


REST = ["shared_block_modulation.weight", "layers.0.proj.ffn_up_gate.weight", "layers.0.proj.ffn_down.weight", "layers.0.norm1.weight",
        "text_embedder.proj.weight", "video_embedder.weight", "final_linear_video.weight", "video_head_modulation.weight"]
FUSED = header("layers.0.proj.qkv.weight", *REST)
SPLIT = header("layers.0.proj.q.weight", "layers.0.proj.k.weight", "layers.0.proj.v.weight", *REST)
# As their files name them: ai-toolkit, PEFT, the authors' edit LoRA, kohya, diffusers, LoKr.
LORAS = ["diffusion_model.layers.0.proj.qkv.lora_A.weight", "layers.0.proj.q.lora_A", "layers.3.proj.ffn_up_gate.lora_B.weight",
         "lora_unet_layers_0_proj_ffn_down.lora_down.weight", "transformer.layers.7.proj.o.lora_A.weight", "diffusion_model.layers.41.proj.k.lokr_w1"]


class FamilyTest(unittest.TestCase):
    def test_told_by_its_header(self):
        """[MODEL-134] Base and SFT, int8 and bf16, fused and split; a LoRA of it is no model, and no other family takes it."""
        for given in (FUSED, SPLIT, dict(("model.diffusion_model." + name, one) for name, one in FUSED.items())):
            self.assertEqual(comfy.told_by(given), "mossimage")
            for family in comfy.FAMILIES:
                if family != "mossimage":
                    self.assertFalse(all(any(name.endswith(end) for name in given) for end, _ in comfy.FAMILIES[family]["tell"]), family)
        for part in ([], REST[:1], REST[1:], LORAS, ["shared_block_modulation.lora_A.weight", "layers.0.proj.ffn_up_gate.lora_A.weight"]):
            self.assertIsNone(comfy.told_by(header(*part)), part)

    def test_its_parts_and_values_are_the_template(self):
        """[MODEL-135] 25 steps and CFG 2.5; a merge with a distilling LoRA by the word in its name, "non-turbo" not among them."""
        parts = comfy.parts_of("mossimage", FUSED)
        self.assertEqual((parts["clip_type"], parts["vae"][0], parts["encoder"][0]), ("moss_image", "flux2-vae", "qwen3.5_9b"))
        usual = {"steps": 25, "cfg": 2.5, "sampler": "er_sde", "scheduler": "simple", "width": 1024, "height": 1024}
        eight, four = dict(usual, steps=8, cfg=1.0, sampler="euler"), dict(usual, steps=4, cfg=1.0, sampler="euler")
        for name, wanted in (("moss_image_sft_int8_convrot.safetensors", usual), ("moss_image_base_bf16.safetensors", usual), ("my mix.gguf", usual),
                             ("Moss-Image-Turbo-Q4_K_M.gguf", eight), ("moss_8step.safetensors", eight), ("moss_turbo_4step.safetensors", four),
                             ("moss-4-step.safetensors", four), ("moss_non-turbo_v2.safetensors", usual), ("moss_nonTurbo.safetensors", usual)):
            self.assertEqual(comfy.made_for(name, "mossimage"), wanted, name)
        self.assertEqual((comfy.SHIFTS["mossimage"], comfy.size_step("mossimage")), (5.0, 16))
        self.assertNotIn("mossimage", comfy.EDIT_FAMILIES)

    def test_the_model_index_names_it_and_its_loras(self):
        """[MODEL-136] Every way its LoRAs are named; the near ones of other families stay theirs."""
        for name in ["layers.0.proj.qkv.weight", "model.diffusion_model.shared_block_modulation.weight"] + LORAS:
            self.assertEqual(model_index.base_by_tensors([name]), "MOSS-Image", name)
        for name in ("lora_unet_blocks_0_attn_wv.lora_down.weight", "transformer.double_stream_modulation_img.lin.weight", "diffusion_model.layers.0.attention.qkv.lora_A.weight",
                     "lora_unet_input_blocks_1_1_proj_in.lora_down.weight", "text_model.encoder.layers.0.self_attn.q_proj.lora_A.weight",
                     "net.blocks.0.cross_attn.k_proj.weight"):
            self.assertNotEqual(model_index.base_by_tensors([name]), "MOSS-Image", name)


class Patcher(object):
    """As much of ComfyUI's model patcher as the patch asks for."""

    def __init__(self, options=None):
        self.model_options = options or {"transformer_options": {}}

    def clone(self):
        return Patcher(dict(self.model_options))

    def get_model_object(self, name):
        return types.SimpleNamespace(percent_to_sigma=lambda share: 1.0 - share)

    def set_model_sampler_calc_cond_batch_function(self, function):
        self.model_options["sampler_calc_cond_batch_function"] = function


class SkippedNegativeTest(unittest.TestCase):
    def setUp(self):
        self.passes = []

        def calc(model, conds, x, sigma, options):
            left_out = sorted(options.get("transformer_options", {}).get("patches_replace", {}).get("dit", {}))
            self.passes.append((conds, left_out))
            return [None if one is None else one + "!" for one in conds]

        def replace(options, patch, name, block, number):
            made = dict(options.get("transformer_options") or {})
            made["patches_replace"] = {name: {(block, number): patch}}
            options["transformer_options"] = made
            return options

        self.helpers = {"calc_cond_batch": calc, "patch_replace": replace}

    def run_at(self, model, sigma, conds):
        return model.model_options["sampler_calc_cond_batch_function"](
            {"model": None, "conds": conds, "input": None, "sigma": torch.tensor([sigma]), "model_options": model.model_options})

    def test_one_block_is_left_out_of_the_negative_alone_in_the_first_half(self):
        """[GEN-122] The words' own pass stays whole, the second half and CFG 1 are the plain pass, and the model given is untouched."""
        plain = Patcher()
        model = sampling.skipped_negative_patch(plain, 22, 0.5, self.helpers)
        self.assertEqual(self.run_at(model, 0.9, ["words", "not"]), ["words!", "not!"])
        self.assertEqual(self.passes, [(["words", None], []), ([None, "not"], [("single_block", 22)])])
        self.assertNotIn("patches_replace", model.model_options["transformer_options"])
        for sigma, conds in ((0.4, ["words", "not"]), (0.9, ["words", None])):
            del self.passes[:]
            self.run_at(model, sigma, conds)
            self.assertEqual(self.passes, [(conds, [])])
        self.assertNotIn("sampler_calc_cond_batch_function", plain.model_options)

    def test_skip_layer_guidance_takes_its_place(self):
        """[GEN-121] Not both at once; the other options leave it where it is, and late CFG goes round it."""
        self.assertEqual(sampling.slg_blocks(types.SimpleNamespace(layers=[0] * 42), "mossimage", sampling.clean({"slg": True})["slg"]), ("single_block", [22, 23, 24]))
        model = sampling.skipped_negative_patch(Patcher(), 22, 0.5, self.helpers)
        seen = []
        with mock.patch.object(sampling, "slg_patch", side_effect=lambda model, *rest: seen.append(model) or model):
            sampling.apply(model, sampling.clean({"slg": True}), family="mossimage", helpers=self.helpers)
        self.assertNotIn("sampler_calc_cond_batch_function", seen[0].model_options)
        self.assertIn("sampler_calc_cond_batch_function", model.model_options)
        late = sampling.late_cfg_patch(model, 0.3, self.helpers["calc_cond_batch"])
        self.run_at(late, 0.9, ["words", "not"])
        self.assertEqual(self.passes[-1][1], [("single_block", 22)])


class RegionsTest(unittest.TestCase):
    """Its joint sequence is the picture, then the words, and the heads come still together."""

    def joint(self, **more):
        owners = {0: regions.text_owners([5, 2, 2]), 1: regions.text_owners([9])}
        return regions.JointRegions(regions.split(4, 2, [1, 1]), owners, picture_tokens=8, **more)

    def test_the_bias_is_that_of_the_others_turned_round(self):
        """[RP-001] The picture's rows and columns come first; each part still leans to its own words."""
        first = self.joint(picture_first=True).bias(0, "joint", "cpu", torch.float32)[0, 0]
        after = self.joint().bias(0, "joint", "cpu", torch.float32)[0, 0]
        order = list(range(9, 17)) + list(range(9))
        self.assertTrue(torch.equal(first, after[order][:, order]))
        self.assertLess(float(first[0, 8 + 7]), -9.0)    # the left of the picture, the right part's words

    def test_flat_tokens_are_followed_only_where_the_picture_comes_first(self):
        """[RP-002] The override works on them; the words alone and another family's flat call go as they were."""
        found = self.joint(picture_first=True)
        q, v = torch.zeros((2, 17, 4)), torch.zeros((2, 17, 4))
        v[:, 8 + 5:8 + 7], v[:, 8 + 7:] = 1.0, -1.0
        plain = []
        as_is = lambda *args, **kwargs: plain.append(True)  # noqa: E731
        out = found.attend(as_is, q, q, v, 2, transformer_options={"cond_or_uncond": [1, 0]})
        self.assertEqual((tuple(out.shape), found.calls["joint"], plain), ((2, 17, 4), 1, []))
        self.assertGreater(float(out[1, 0].mean()), 0.0)
        self.assertLess(float(out[1, 3].mean()), 0.0)
        self.joint().attend(as_is, q, q, v, 2, transformer_options={"cond_or_uncond": [1, 0]})
        self.assertEqual(plain, [True])


class GgufTest(unittest.TestCase):
    def test_the_loader_is_taught_the_architecture(self):
        """[MODEL-129] Told by the file's own word and, without one, by its tensors; taught once, and the pack's own are left alone."""
        class Template(object):
            keys_banned = []

        pack = types.ModuleType("taught_pack")
        loader, tools, convert = (types.ModuleType("taught_pack" + end) for end in (".loader", ".tools", ".tools.convert"))
        loader.IMG_ARCH_LIST, convert.arch_list, convert.ModelTemplate = {"flux"}, ["flux's"], Template
        with mock.patch.dict(sys.modules, {one.__name__: one for one in (pack, loader, tools, convert)}):
            gguf_models._teach(pack)
            gguf_models._teach(pack)
        self.assertEqual(loader.IMG_ARCH_LIST, {"flux", "moss_image", "flux3", "ernie_image"})
        self.assertEqual((convert.arch_list[0], sorted(one.arch for one in convert.arch_list[1:])), ("flux's", ["ernie_image", "flux3", "moss_image"]))
        for keys in convert.arch_list[1].keys_detect:
            self.assertTrue(all(key in SPLIT and key in FUSED for key in keys))


class FitTest(unittest.TestCase):
    def test_a_new_thing_is_fitted_by_turns_and_needs_no_controlnet(self):
        """[MODEL-133] Fit what is around: offered for MOSS-Image by turns, not for a family it was not shown to help."""
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._checkpoint_for = lambda wanted: wanted
        host.family = lambda name: {"moss.safetensors": "mossimage", "z.safetensors": "zimage"}[name]
        host.inpaint_model = lambda: ""
        with mock.patch.dict(sys.modules, {"folder_paths": types.ModuleType("folder_paths")}):
            self.assertEqual(host.fit_way("moss.safetensors"), ("turns", ""))
            self.assertEqual(host.fit_way("z.safetensors")[0], "")


if __name__ == "__main__":
    unittest.main()
