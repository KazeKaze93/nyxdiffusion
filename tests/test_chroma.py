"""Chroma: told by its header from FLUX.1 and from Radiance, put together with T5 alone, its LoRAs told from
FLUX.1's, whose blocks they have."""
import json
import os
import struct
import sys
import tempfile
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, model_index, sampling, what_model  # noqa: E402

WIDE = 3072
MODEL = {"img_in.weight": [WIDE, 64], "txt_in.weight": [WIDE, 4096], "distilled_guidance_layer.in_proj.weight": [5120, 64],
         "distilled_guidance_layer.norms.0.scale": [5120], "double_blocks.0.img_attn.qkv.weight": [3 * WIDE, WIDE],
         "single_blocks.0.linear1.weight": [21504, WIDE], "final_layer.linear.weight": [64, WIDE]}
RADIANCE = dict((name, shape) for name, shape in MODEL.items() if name not in ("img_in.weight", "final_layer.linear.weight"))
RADIANCE.update({"img_in_patch.weight": [WIDE, 3, 16, 16], "nerf_blocks.0.norm.scale": [64]})
FLUX = {"img_in.weight": [WIDE, 64], "txt_in.weight": [WIDE, 4096], "double_blocks.0.img_attn.qkv.weight": [3 * WIDE, WIDE],
        "single_blocks.0.modulation.lin.weight": [3 * WIDE, WIDE]}
# A layer of each block, as kohya and ai-toolkit write it: FLUX.1 has the same ones.
KOHYA = {"lora_unet_double_blocks_0_img_mlp_0.lora_up.weight": [12288, 16], "lora_unet_double_blocks_0_img_mlp_0.lora_down.weight": [16, WIDE],
         "lora_unet_single_blocks_0_linear1.lora_up.weight": [21504, 16], "lora_unet_single_blocks_0_linear1.lora_down.weight": [16, WIDE]}
TOOLKIT = {"diffusion_model.double_blocks.0.img_attn.qkv.lora_A.weight": [16, WIDE], "diffusion_model.double_blocks.0.img_mlp.0.lora_B.weight": [12288, 16]}
FUSED = {"transformer.single_transformer_blocks.0.proj_mlp.lora_A.weight": [16, WIDE], "transformer.transformer_blocks.0.attn.to_q.lora_A.weight": [16, WIDE]}


def header(shapes):
    return dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())


class ToldTest(unittest.TestCase):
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

    def test_told_by_its_header(self):
        """[MODEL-190] Plain, scaled and with a prefix; FLUX.1 and Radiance, which has no VAE, are others."""
        scaled = dict(MODEL, **{"double_blocks.0.img_attn.qkv.weight_scale": [1], "double_blocks.0.img_attn.qkv.comfy_quant": [27]})
        for given in (MODEL, scaled, dict(("model.diffusion_model." + name, shape) for name, shape in MODEL.items())):
            self.assertEqual(comfy.told_by(header(given)), "chroma")
        self.assertEqual(comfy.told_by(header(FLUX)), "flux1schnell")
        self.assertIsNone(comfy.told_by(header(RADIANCE)))
        self.assertEqual(what_model.what(self.file("chroma.safetensors", MODEL), "checkpoints"), {"kind": "diffusion_models", "runs": True, "called": ""})
        self.assertEqual(what_model.what(self.file("radiance.safetensors", RADIANCE), "diffusion_models"), {"kind": "diffusion_models", "runs": False, "called": "Chroma1-Radiance"})

    def test_put_together_as_its_template(self):
        """[MODEL-191] T5 alone and FLUX.1's VAE; a CFG of its own, but not for the distilled Flash."""
        family = comfy.FAMILIES["chroma"]
        self.assertEqual((family["clip_type"], "encoders" in family), ("chroma", False))
        self.assertEqual(comfy.part_named(["clip_l.safetensors", "t5xxl_fp8_e4m3fn_scaled.safetensors"], family["encoder"]), "t5xxl_fp8_e4m3fn_scaled.safetensors")
        self.assertEqual(comfy.part_named(["flux2-vae.safetensors", "ae.safetensors"], family["vae"]), "ae.safetensors")
        usual, flash = comfy.made_for("Chroma1-HD-fp8mixed.safetensors", "chroma"), comfy.made_for("sub/Chroma1-HD-Flash.gguf", "chroma")
        self.assertEqual((usual["steps"], usual["cfg"], usual["sampler"], usual["scheduler"]), (26, 3.5, "euler", "beta"))
        self.assertEqual((flash["steps"], flash["cfg"], flash["sampler"]), (8, 1.0, "heun"))
        self.assertIn("chroma", comfy.REGION_FAMILIES)
        self.assertIn("chroma", comfy.WIDE_CELLS)

    def test_its_loras_are_told_from_those_of_flux(self):
        """[MODEL-192] The metadata, Civitai's base model or the name says so; one that changes a modulation is FLUX.1's whatever its name."""
        def base(name, shapes, metadata=None, side=None):
            return model_index.describe_file("loras", self.folder.name, self.file(name, shapes, metadata, side))["base"]

        for shapes in (KOHYA, TOOLKIT, FUSED):
            self.assertEqual(base("a_look.safetensors", shapes), "FLUX.1")
            self.assertEqual(base("b_look.safetensors", shapes, {"ss_base_model_version": "chroma"}), "Chroma")
            self.assertEqual(base("c_look.safetensors", shapes, side={"baseModel": "Chroma"}), "Chroma")
            for name in ("Hyper-Chroma-low-step-LoRA.safetensors", "the_artist_for_chromaHD.safetensors", "chroma1_look.safetensors"):
                self.assertEqual(base(name, shapes), "Chroma", name)
            for name in ("chromatic_glow.safetensors", "chromakey.safetensors", "monochroma.safetensors"):
                self.assertEqual(base(name, shapes), "FLUX.1", name)
        self.assertEqual(base("d_look.safetensors", KOHYA, {"modelspec.architecture": "flux-1-dev/lora", "ss_base_model_version": "flux1"}), "FLUX.1")
        self.assertEqual(base("chroma_key.safetensors", dict(KOHYA, **{"lora_unet_double_blocks_0_img_mod_lin.lora_down.weight": [16, WIDE]})), "FLUX.1")
        self.assertEqual(base("e_look.safetensors", dict(KOHYA, **{"lora_unet_distilled_guidance_layer_in_proj.lora_down.weight": [16, 64]})), "Chroma")
        self.assertEqual(base("chroma_wide.safetensors", {"diffusion_model.double_blocks.0.img_mlp.0.lora_B.weight": [36864, 16]}), "FLUX.2")

    def test_skip_layer_guidance_takes_its_single_blocks(self):
        """[MODEL-193]"""
        model, wanted = types.SimpleNamespace(single_blocks=[0] * 38), sampling.clean({"slg": True})["slg"]
        self.assertEqual(sampling.slg_blocks(model, "chroma", wanted), ("single_block", [3, 4, 5]))

    def test_fit_what_is_around_takes_two_turns(self):
        """[MODEL-196] With three, stripes came where the spot met the edge of the picture."""
        from nyxdiffusion import around

        self.assertEqual(around.TURNS.get("chroma"), 2)


if __name__ == "__main__":
    unittest.main()
