"""FLUX.3 klein, the usual one and the base: told by their headers, drawn with their authors' numbers, their
LoRAs named and read in every way they are published, the words of regions kept apart before the picture."""
import json
import math
import os
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import torch  # noqa: E402

from nyxdiffusion import around, comfy, flux3, gguf_models, model_index, regions, what_model  # noqa: E402

WIDE = 3072
BASE = {"content_mode_blocks.image.0.attn_out.weight": [WIDE, WIDE], "single_stream_modulations.txt.lin.weight": [3 * WIDE, WIDE],
        "emb_in.image.weight": [WIDE, 128], "txt_in.weight": [WIDE, 20480], "time_in.in_layer.weight": [WIDE, 256]}
QUICK = dict(BASE, **{"ref_time_in.in_layer.weight": [WIDE, 256]})
FAMILIES = ("flux3klein", "flux3kleinbase")


def header(shapes):
    return dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())


class FamilyTest(unittest.TestCase):
    def test_told_by_its_header(self):
        """[MODEL-173] The distilled one by the time it takes beside the usual; with a prefix, in int8, or with q, k and v as one."""
        fused = {"content_mode_blocks.image.0.qkv.weight": [3 * WIDE, WIDE], "content_mode_blocks.image.0.qkv.comfy_quant": [72]}
        for given, wanted in ((QUICK, "flux3klein"), (BASE, "flux3kleinbase")):
            self.assertEqual(comfy.told_by(header(given)), wanted)
            self.assertEqual(comfy.told_by(header(dict(given, **fused))), wanted)
            self.assertEqual(comfy.told_by(header(dict(("model.diffusion_model." + name, shape) for name, shape in given.items()))), wanted)
            self.assertIsNone(comfy.told_by(header(dict(given, **{"txt_in.weight": [WIDE, 15360]}))))   # another size, read by another encoder
        self.assertEqual(what_model.NOT_HERE[0][0], "FLUX.3")  # which is then named as one that does not run

    def test_its_numbers_and_parts(self):
        """[MODEL-175] 16 steps at CFG 1, the base 50 at CFG 4, whatever the file is called; one encoder and FLUX.2's VAE."""
        for family, steps, cfg in (("flux3klein", 16, 1.0), ("flux3kleinbase", 50, 4.0)):
            for name in ("flux3-image-klein-base-bf16.safetensors", "my mix.safetensors", "turbo.gguf"):
                self.assertEqual(comfy.made_for(name, family), {"steps": steps, "cfg": cfg, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024})
            parts = comfy.parts_of(family, header(QUICK))
            self.assertEqual((parts["encoder"], parts["clip_type"], parts["vae"][0]), (("qwen3vl_4b",), "flux3", "flux2-vae"))
            self.assertEqual((comfy.SHIFTS[family], comfy.size_step(family)), (16.0, 16))
            self.assertIn(family, comfy.EDIT_FAMILIES)
            self.assertIn(family, comfy.REGION_FAMILIES)

    def test_its_flow_is_shifted_as_its_authors_do(self):
        """[MODEL-176] By 16 when nothing is asked for, where ComfyUI's own is 6.93, and by what is asked for otherwise."""
        asked = []

        class Node(object):
            def patch(self, model, most, least, width, height):
                asked.append((round(math.exp(most), 3), most == least))
                return (model + "+",)

        node = types.ModuleType("comfy_extras.nodes_model_advanced")
        node.ModelSamplingFlux = Node
        extras = types.ModuleType("comfy_extras")
        extras.nodes_model_advanced = node
        with mock.patch.dict(sys.modules, {"comfy_extras": extras, "comfy_extras.nodes_model_advanced": node}):
            for family in FAMILIES:
                self.assertEqual((comfy.sampled_as("m", family, 0.0, ""), comfy.sampled_as("m", family, 3.0, "")), ("m+", "m+"))
            self.assertEqual(comfy.sampled_as("m", "flux1", 0.0, ""), "m")
        self.assertEqual(asked, [(16.0, True), (3.0, True)] * 2)

    def test_a_gguf_that_does_not_name_its_architecture_is_known(self):
        """[MODEL-177] stable-diffusion.cpp writes none: the node pack is told of it by its tensors."""
        self.assertTrue(all(name in BASE for name in gguf_models.TAUGHT["flux3"]))


class LoraTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def base(self, shapes, metadata=None):
        about = dict((one, {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}) for one, shape in shapes.items())
        raw = json.dumps(dict(about, __metadata__=metadata) if metadata else about).encode()
        path = os.path.join(self.folder.name, "a.safetensors")
        with open(path, "wb") as made:
            made.write(struct.pack("<Q", len(raw)) + raw)
        return model_index.describe_file("loras", self.folder.name, path)["base"]

    def test_a_lora_is_named(self):
        """[MODEL-174] Taken for FLUX.1's by its blocks in diffusers' names, and by "flux" in its metadata."""
        for name in ("diffusion_model.content_mode_blocks.image.0.q_proj.lora_A.weight", "diffusion_model.single_blocks.3.qkv.lora_down.weight",
                     "transformer.mode_blocks.image_cond.0.attn.to_k.lora_A.weight", "single_transformer_blocks.3.ff.linear_in.lora_A.default.weight",
                     "lora_unet_txt_mode_blocks_1_mlp_out.lora_down.weight", "early_stream_modulations.image.lin.lora_A.weight"):
            # Beside a layer that diffusers calls as FLUX.1's.
            self.assertEqual(self.base({name: [16, WIDE], "transformer.single_transformer_blocks.3.attn.to_q.lora_A.weight": [16, WIDE]}), "FLUX.3", name)
        self.assertEqual(self.base({"x.lora_A.weight": [16, WIDE]}, {"ss_base_model_version": "flux3"}), "FLUX.3")
        self.assertEqual(self.base({"transformer.single_transformer_blocks.3.attn.to_q.lora_A.weight": [16, WIDE]}), "FLUX.1")
        self.assertEqual(self.base({"transformer.single_transformer_blocks.3.attn.to_qkv_mlp_proj.lora_A.weight": [16, WIDE]}), "FLUX.2")
        self.assertEqual([self.base(BASE), self.base(QUICK)], ["FLUX.3", "FLUX.3"])

    def test_the_names_of_diffusers_are_read(self):
        """[MODEL-178] ComfyUI passed over every layer of such a file: most of what is published changed nothing."""
        for given, wanted in (
                ("transformer.mode_blocks.image.0.attn.to_q.lora_A.weight", "content_mode_blocks.image.0.q_proj.lora_A.weight"),
                ("mode_blocks.image_cond.4.attn.to_out.0.lora_B.default.weight", "content_mode_blocks.image_cond.4.attn_out.lora_B.weight"),
                ("base_model.model.txt_mode_blocks.1.ff.linear_in.lora_A.weight", "txt_mode_blocks.1.mlp_in.lora_A.weight"),
                ("transformer.single_transformer_blocks.27.ff.linear_out.lora_B.weight", "single_blocks.27.mlp_out.lora_B.weight"),
                ("transformer.early_stream_modulations.image.linear.lora_A.weight", "early_stream_modulations.image.lin.lora_A.weight")):
            self.assertEqual(flux3.usual_names({given: 1}), {"diffusion_model." + wanted: 1})
        own = "transformer.mode_blocks.image.0.attn.to_q.lora_A.weight"
        for given, wanted in (("transformer.x_embedders.image.lora_A.weight", "emb_in.image.lora_A.weight"), ("transformer.context_embedder.lora_A.weight", "txt_in.lora_A.weight"),
                              ("transformer.timestep_embedder.linear_2.lora_A.weight", "time_in.out_layer.lora_A.weight"),
                              ("transformer.target_timestep_embedder.linear_1.lora_A.weight", "ref_time_in.in_layer.lora_A.weight")):
            self.assertIn("diffusion_model." + wanted, flux3.usual_names({own: 1, given: 2}))
        for name in ("diffusion_model.single_blocks.3.q_proj.lora_A.weight", "lora_unet_single_blocks_3_q_proj.lora_down.weight"):
            self.assertEqual(flux3.usual_names({name: 1}), {name: 1})

    def test_other_loras_are_left_alone(self):
        """[MODEL-179] FLUX.1's and FLUX.2's have layers of the same names."""
        for name in ("transformer.single_transformer_blocks.3.attn.to_q.lora_A.weight", "transformer.single_transformer_blocks.3.attn.to_qkv_mlp_proj.lora_A.weight",
                     "transformer.transformer_blocks.0.ff.linear_in.lora_A.weight", "diffusion_model.single_blocks.3.linear1.lora_A.weight"):
            given = {name: 1, "transformer.norm_out.linear.lora_B.weight": 2}
            self.assertIs(flux3.usual_names(given), given, name)

    def test_what_diffusers_keeps_another_way_is_turned(self):
        """[MODEL-189] The last layer's two halves change places; q, k and v changed as one layer are taken apart."""
        made = flux3.usual_names({"transformer.mode_blocks.image.0.attn.to_q.lora_A.weight": 1, "transformer.norm_out.linear.lora_A.weight": torch.tensor([[7.0]]),
                                  "transformer.norm_out.linear.lora_B.weight": torch.tensor([[1.0], [2.0]])})
        end = "diffusion_model.final_layer.image.adaLN_modulation.1.lora_%s.weight"
        self.assertEqual((made[end % "A"].tolist(), made[end % "B"].tolist()), ([[7.0]], [[2.0], [1.0]]))
        name = "diffusion_model.single_blocks.0.qkv."
        made = flux3.usual_names({name + "lora_up.weight": torch.arange(6.0).reshape(6, 1), name + "lora_down.weight": torch.ones(1, 4), name + "alpha": torch.tensor(4.0)})
        self.assertEqual([made["diffusion_model.single_blocks.0.%s_proj.lora_up.weight" % one].flatten().tolist() for one in "qkv"], [[0, 1], [2, 3], [4, 5]])
        self.assertEqual((len(made), made["diffusion_model.single_blocks.0.v_proj.lora_down.weight"].shape), (9, (1, 4)))

    def test_a_lora_that_needs_a_sampler_of_its_own_is_refused(self):
        """[MODEL-181] A last layer for each step (PDD): without its node such a file draws noise."""
        for given, wanted in (({"pdd.heads": torch.zeros(2, 2, 2)}, True), ({"proj_out.weight": torch.zeros(2, 2, 2)}, True),
                              ({"proj_out.weight": torch.zeros(2, 2)}, False), ({"diffusion_model.single_blocks.3.q_proj.lora_A.weight": torch.zeros(2, 2)}, False)):
            self.assertEqual(flux3.needs_a_sampler(given), wanted)


class Model(object):
    """The part of the core's Flux3 that its text goes through first: here each word becomes the sum of all it sees."""

    def __init__(self):
        self.seen = []

    def preprocess_conds(self, context, ref_latents=None, vec_target=None, transformer_options={}):
        self.seen.append((tuple(context.shape[:2]), vec_target))
        refs = None if not ref_latents else torch.cat([one.flatten(2).transpose(1, 2) for one in ref_latents], 1)
        return context.sum(1, keepdim=True).expand_as(context).clone(), refs


class Patcher(object):
    def __init__(self):
        self.model = types.SimpleNamespace(diffusion_model=Model())
        self.patches = {}

    def add_object_patch(self, name, made):
        self.patches[name] = made


class ToolsTest(unittest.TestCase):
    def test_a_reference_makes_a_new_picture(self):
        """[MODEL-187] With the seed the reference was drawn with, its place and pose came back: the picture starts from a noise of its own."""
        from PIL import Image

        one, other = ({"image": Image.new("RGB", (8, 8), colour)} for colour in ("red", "blue"))
        made = [comfy.noise_apart(seed, looks) for looks in ([one], [other], [one, other], [other, one]) for seed in (0, 1, 2 ** 64 - 1)]
        self.assertEqual(len(set(made)), 12)
        self.assertFalse(set(made) & {0, 1, 2 ** 64 - 1})
        self.assertTrue(all(0 <= seed < 2 ** 64 for seed in made))
        self.assertEqual(comfy.noise_apart(1, [one]), made[1])
        self.assertEqual(comfy.APART_FAMILIES, ("flux3klein", "flux3kleinbase"))

    def test_a_spot_can_fit_what_is_around(self):
        """[MODEL-188] Both files fitted by turns where the plain pass left seams."""
        self.assertEqual([around.TURNS.get(family) for family in ("flux3klein", "flux3kleinbase")], [3, 3])


class RegionsTest(unittest.TestCase):
    def setUp(self):
        self.patcher = Patcher()
        self.words, self.plain = torch.tensor([1.0, 2.0, 10.0, 20.0, 100.0]).reshape(1, 5, 1), torch.tensor([3.0, 4.0, 5.0, 6.0, 7.0]).reshape(1, 5, 1)
        flux3.ApartWords([(self.words, [2, 2, 1]), (self.plain, [5, 0, 0])]).apply(self.patcher)
        self.go = self.patcher.patches["diffusion_model.preprocess_conds"]

    def test_the_words_of_a_region_are_read_alone(self):
        """[MODEL-182] In the blocks before the picture each word saw every region's; the negative beside it, as long, is one text."""
        out, refs = self.go(self.words, None, "time")
        self.assertEqual((out.flatten().tolist(), refs), ([3, 3, 30, 30, 100], None))
        self.assertEqual(self.patcher.model.diffusion_model.seen, [((1, 2), "time"), ((1, 2), "time"), ((1, 1), "time")])
        out, _ = self.go(torch.cat([self.plain, self.words]).double())
        self.assertEqual(out[..., 0].tolist(), [[25] * 5, [3, 3, 30, 30, 100]])
        self.assertEqual(self.go(torch.ones(2, 3, 1))[0][..., 0].tolist(), [[3] * 3] * 2)   # a text it was not told of

    def test_the_references_are_read_once_for_each_picture(self):
        """[MODEL-183]"""
        one, two = torch.ones(1, 1, 2, 2), torch.arange(2.0).reshape(2, 1, 1, 1)
        out, refs = self.go(torch.cat([self.words, self.words]), [one.expand(2, -1, -1, -1), two])
        self.assertEqual((out.shape, refs[..., 0].tolist()), ((2, 5, 1), [[1, 1, 1, 1, 0], [1, 1, 1, 1, 1]]))

    def test_the_picture_stands_before_its_words(self):
        """[MODEL-184] The joint call, the heads together: a region's words reach its side alone; the blocks of the picture alone are left."""
        found = regions.JointRegions(regions.split(4, 2, [1, 1]), {0: regions.text_owners([5, 2, 2])}, picture_tokens=8, picture_first=True)
        q, v = torch.zeros((1, 17, 4)), torch.zeros((1, 17, 4))
        v[:, 13:15], v[:, 15:17] = 1.0, -1.0
        plain = []
        out = found.attend(lambda *args, **more: plain.append(True), q, q, v, 1, transformer_options={"cond_or_uncond": [0]})
        self.assertEqual((found.calls["joint"], plain), (1, []))
        self.assertGreater(float(out[0, 0].mean()), 0.0)
        self.assertLess(float(out[0, 3].mean()), 0.0)
        found.attend(lambda *args, **more: plain.append(True), q[:, :8], q[:, :8], v[:, :8], 1, transformer_options={"cond_or_uncond": [0]})
        self.assertEqual(plain, [True])


if __name__ == "__main__":
    unittest.main()
