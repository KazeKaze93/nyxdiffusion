"""ERNIE-Image: told by its header, put together as its templates, its LoRAs told, and regions put on a model
whose attention does not get ComfyUI's options."""
import json
import os
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import around, comfy, model_index, regions, sampling, what_model  # noqa: E402

try:
    import torch
except ImportError:  # pragma: no cover
    torch = None

MODEL = {"x_embedder.proj.weight": [4096, 128, 1, 1], "text_proj.weight": [4096, 3072], "adaLN_modulation.1.weight": [24576, 4096],
         "layers.0.self_attention.to_q.weight": [4096, 4096], "layers.0.mlp.linear_fc2.weight": [4096, 12288], "final_linear.weight": [128, 4096]}
ENCODER = {"model.layers.0.self_attn.q_proj.weight": [4096, 3072], "model.layers.0.mlp.gate_proj.weight": [9216, 3072]}
TOOLKIT = {"diffusion_model.layers.0.self_attention.to_q.lora_A.weight": [16, 4096], "diffusion_model.layers.0.mlp.linear_fc2.lora_B.weight": [4096, 16]}
FUSED = {"transformer.layers.35.self_attention.to_out.0.lora_A.weight": [16, 4096]}
KOHYA = {"lora_unet_layers_0_self_attention_to_q.lora_down.weight": [16, 4096]}


def header(shapes):
    return dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())


class ToldTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def file(self, name, shapes, metadata=None):
        path = os.path.join(self.folder.name, name)
        about = dict((one, {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}) for one, shape in shapes.items())
        raw = json.dumps(dict(about, __metadata__=metadata) if metadata else about).encode()
        with open(path, "wb") as made:
            made.write(struct.pack("<Q", len(raw)) + raw)
        return path

    def test_told_by_its_header(self):
        """[MODEL-205] Plain, in 8 bits and with a prefix; its text encoder is not it."""
        small = dict(MODEL, **{"layers.0.self_attention.to_q.weight_scale": [4096, 1]})
        for given in (MODEL, small, dict(("model.diffusion_model." + name, shape) for name, shape in MODEL.items())):
            self.assertEqual(comfy.told_by(header(given)), "ernie")
        self.assertIsNone(comfy.told_by(header(ENCODER)))
        self.assertIsNone(comfy.told_by(header(dict(MODEL, **{"text_proj.weight": [4096, 4096]}))))
        self.assertEqual(what_model.what(self.file("a.safetensors", MODEL), "checkpoints"), {"kind": "diffusion_models", "runs": True, "called": ""})

    def test_a_file_in_a_format_the_core_does_not_read(self):
        """[MODEL-212] Said with the format and what to take, before loading; it was the bare KeyError 'int8_rowwise'."""
        paths, quant = types.ModuleType("folder_paths"), types.ModuleType("comfy.quant_ops")
        quant.QUANT_ALGOS = {"float8_e4m3fn": {}}
        paths.get_filename_list = lambda kind: os.listdir(self.folder.name) if kind == "diffusion_models" else []
        paths.get_full_path = lambda kind, name: os.path.join(self.folder.name, name)
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        said = lambda form: {"_quantization_metadata": json.dumps({"layers": {"layers.0.mlp.up_proj": {"format": form}}})}
        for name, metadata in (("odd.safetensors", said("int8_rowwise")), ("known.safetensors", said("float8_e4m3fn")), ("plain.safetensors", None), ("bad.safetensors", {"_quantization_metadata": "{"})):
            self.file(name, MODEL, metadata)
        with mock.patch.dict(sys.modules, {"folder_paths": paths, "comfy": types.ModuleType("comfy"), "comfy.quant_ops": quant}):
            with self.assertRaisesRegex(RuntimeError, "is stored as int8_rowwise, which this ComfyUI cannot read"):
                host._check_file("odd.safetensors")
            for name in ("known.safetensors", "plain.safetensors", "bad.safetensors", "gone.safetensors"):
                host._check_file(name)

    def test_no_extra_steps_around_a_spot(self):
        """[MODEL-213] Tried on three pictures with 2 and 3 turns: better on none, so it is not offered."""
        self.assertNotIn("ernie", around.TURNS)

    def test_put_together_as_its_templates(self):
        """[MODEL-205] The first model by its name; Turbo, and what does not say, in 8 steps without CFG. The prompt enhancer is no encoder of it."""
        for name in ("ernie-image-turbo.safetensors", "sub/ERNIE-Image-Turbo-Q4_K_M.gguf", "StoicERNIE_v2_fp8.safetensors"):
            made = comfy.made_for(name, "ernie")
            self.assertEqual((made["steps"], made["cfg"]), (8, 1.0), name)
        for name in ("ernie-image.safetensors", "turbo/ernie_image_fp8.safetensors"):
            made = comfy.made_for(name, "ernie")
            self.assertEqual((made["steps"], made["cfg"], made["sampler"], made["scheduler"]), (20, 4.0, "euler", "simple"), name)
        family = comfy.FAMILIES["ernie"]
        self.assertEqual(comfy.part_named(["ernie-image-prompt-enhancer.safetensors", "ministral-3-3b.safetensors"], family["encoder"]), "ministral-3-3b.safetensors")
        self.assertIsNone(comfy.part_named(["ernie-image-prompt-enhancer.safetensors"], family["encoder"]) or None)
        self.assertEqual(comfy.size_step("ernie"), 16)

    def test_its_loras_are_told(self):
        """[MODEL-206]"""
        def base(name, shapes, metadata=None):
            return model_index.describe_file("loras", self.folder.name, self.file(name, shapes, metadata))["base"]

        for shapes in (TOOLKIT, FUSED, KOHYA):
            self.assertEqual(base("look.safetensors", shapes), "ERNIE-Image")
        self.assertEqual(base("said.safetensors", {"a.weight": [1]}, {"ss_base_model_version": "ernie_image"}), "ERNIE-Image")
        self.assertEqual(base("bernie.safetensors", {"lora_te2_a.weight": [1]}, {"ss_sd_model_name": "bernie_xl.safetensors"}), "SDXL")
        self.assertEqual(base("z.safetensors", {"diffusion_model.layers.0.attention.to_q.lora_A.weight": [16, 3840], "diffusion_model.cap_embedder.1.lora_A.weight": [16, 2560]}), "Z-Image")
        self.assertNotEqual(base("encoder.safetensors", ENCODER), "ERNIE-Image")

    def test_skip_layer_guidance_takes_its_blocks(self):
        """[MODEL-205]"""
        model, wanted = types.SimpleNamespace(layers=[0] * 36), sampling.clean({"slg": True})["slg"]
        where, numbers = sampling.slg_blocks(model, "ernie", wanted)
        self.assertEqual((where, numbers[0]), ("layers", sampling.SLG_FIRST["ernie"]))


@unittest.skipIf(torch is None, "needs torch")
class RegionsTest(unittest.TestCase):
    def setUp(self):
        class Attention(torch.nn.Module):
            def __init__(self):
                super().__init__()
                self.seen = []

            def forward(self, x, attention_mask=None, image_rotary_emb=None):
                self.seen.append(attention_mask)
                return x

        class Block(torch.nn.Module):
            def __init__(self):
                super().__init__()
                self.self_attention = Attention()

        class Model(torch.nn.Module):
            def __init__(self):
                super().__init__()
                self.layers = torch.nn.ModuleList([Block(), Block()])

            def forward(self, x, timesteps, context, **kwargs):
                states = torch.cat([x.flatten(2).transpose(1, 2), context], 1)
                for block in self.layers:
                    states = block.self_attention(states, attention_mask=None)
                if kwargs.get("fail"):
                    raise ValueError("stopped")
                return states

        self.model = Model()
        self.patches = {}
        patcher = types.SimpleNamespace(model=types.SimpleNamespace(diffusion_model=self.model), get_model_object=lambda name: self.patches.get(name, self.model.forward),
                                        add_object_patch=lambda name, made: self.patches.__setitem__(name, made))
        masks = torch.zeros((1, 2, 2))
        masks[0, :, 0] = 1.0
        self.made = regions.JointRegions(masks, {0: [regions.BASE, 0], 1: [regions.BASE]}, picture_first=True)
        self.made.apply_by_mask(patcher)

    def run_it(self, words, side=2, kinds=(0,), **more):
        for block in self.model.layers:
            block.self_attention.seen.clear()
        self.patches["diffusion_model.forward"](torch.zeros((len(kinds), 3, side, side)), None, torch.zeros((len(kinds), words, 3)),
                                                transformer_options={"cond_or_uncond": list(kinds)}, **more)
        return [block.self_attention.seen[0] for block in self.model.layers]

    def test_every_block_gets_the_places_of_the_words(self):
        """[MODEL-207] The picture stands first: its left half sees the region's word, the right half does not, the base's all of it."""
        first, second = self.run_it(2)
        self.assertEqual(tuple(first.shape), (1, 1, 6, 6))
        self.assertTrue(torch.equal(first, second))
        sees = first[0, 0, :4, 5] > -5
        self.assertEqual(sees.tolist(), [True, False, True, False])
        self.assertEqual(first[0, 0, :, 4].tolist(), [0.0] * 6)
        self.assertEqual(self.made.calls["joint"], 2)

    def test_what_does_not_fit_is_left_alone(self):
        """[MODEL-207] Another size (a tile), other words; and nothing stays on the model, even after an error."""
        self.assertEqual(self.run_it(2, side=3), [None, None])
        self.assertEqual(self.run_it(7), [None, None])
        with self.assertRaises(ValueError):
            self.run_it(2, fail=True)
        self.assertFalse(any(block.self_attention._forward_pre_hooks for block in self.model.layers))


if __name__ == "__main__":
    unittest.main()
