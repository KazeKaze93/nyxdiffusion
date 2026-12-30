"""Krea 2: a family told by its text fusion, drawn as its template says; a person or a pose of a
reference picture followed by a LoRA of its own, the reference beside the picture drawn."""
import os
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import torch  # noqa: E402
from PIL import Image  # noqa: E402

from nyxdiffusion import comfy, krea_guide, model_index  # noqa: E402

NAME = "krea2_turbo_int8_convrot.safetensors"
LOOK, POSE = "krea2_identity_edit_v2_r64.safetensors", "krea2_turbo_openpose_controlnet.safetensors"


def header(**shapes):
    return dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())


KREA2 = header(**{"txtfusion.projector.weight": [1, 12], "blocks.0.attn.wq.weight": [6144, 6144], "first.weight": [6144, 64]})


class FamilyTest(unittest.TestCase):
    def test_told_by_its_header(self):
        self.assertEqual(comfy.told_by(KREA2), "krea2")
        self.assertIsNone(comfy.told_by(header(**{"txtfusion.projector.weight": [1, 12]})))  # its LoRA of the fusion alone
        self.assertIsNone(comfy.told_by(header(**{"blocks.0.attn.wq.weight": [6144, 6144]})))
        # One family for a file: no other one takes it.
        for family in comfy.FAMILIES:
            if family != "krea2":
                self.assertFalse(all(name in KREA2 for name, _ in comfy.FAMILIES[family]["tell"]), family)

    def test_its_parts_and_values_are_the_template_and_the_card(self):
        parts = comfy.parts_of("krea2", KREA2)
        self.assertEqual((parts["encoder"], parts["clip_type"], parts["vae"]), (("qwen3vl_4b",), "krea2", ("qwen_image_vae",)))
        turbo = {"steps": 8, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024}
        for name in (NAME, "my_krea_mix.safetensors", "drawn-krea2.gguf", "krea2_raw_turbo_merge.safetensors"):
            self.assertEqual(comfy.made_for(name, "krea2"), turbo, name)
        for name in ("krea2_raw_fp8_scaled.safetensors", "Krea-2-Raw-Q4_K_M.gguf", "krea2raw.safetensors"):
            self.assertEqual(comfy.made_for(name, "krea2"), dict(turbo, steps=52, cfg=4.5), name)
        self.assertEqual((comfy.SHIFTS["krea2"], comfy.size_step("krea2")), (3.16, 16))
        self.assertNotIn("krea2", comfy.EDIT_FAMILIES)  # not an edit model: its LoRA only follows a person

    def test_the_model_index_names_it_and_its_loras(self):
        for name in ("txtfusion.projector.weight", "model.diffusion_model.blocks.3.attn.wq.weight", "diffusion_model.blocks.0.attn.wq.lora_A.weight",
                     "transformer.text_fusion.projector.lora_A.weight", "lora_unet_blocks_0_attn_wv.lora_down.weight",
                     "diffusion_model.blocks.0.attn.to_gate.lora_A.weight", "lora_transformer_blocks_0_attn_to_gate_lora_down.weight"):
            self.assertEqual(model_index.base_by_tensors([name]), "Krea 2", name)
        for name, base in (("lora_unet_blocks_0_cross_attn_q_proj.lora_down.weight", "Anima"), ("blocks.0.cross_attn.q.weight", "Video"),
                           ("transformer.double_stream_modulation_img.lin.weight", "FLUX.2")):
            self.assertEqual(model_index.base_by_tensors([name]), base, name)
        self.assertNotEqual(model_index.base_by_tensors(["blocks.0.attn.to_gate_compress.weight"]), "Krea 2")


class BesideTest(unittest.TestCase):
    def test_each_reference_stands_to_the_right_of_what_is_before_it(self):
        def grid(rows, columns, frame):
            return torch.tensor([[frame, row, column] for row in range(rows) for column in range(columns)], dtype=torch.float32)

        ids = torch.cat([grid(2, 3, 0), grid(2, 2, 1), grid(1, 4, 2)])[None]
        given = {"img_ids": ids, "transformer_options": {"reference_image_num_tokens": [4, 4]}, "img": "tokens"}
        made = comfy.krea_beside(given)
        self.assertEqual(made["img"], "tokens")
        self.assertTrue(torch.equal(made["img_ids"][0, :6], ids[0, :6]))                  # the picture drawn stays
        self.assertEqual(made["img_ids"][0, 6:10, 2].tolist(), [3, 4, 3, 4])
        self.assertEqual(made["img_ids"][0, 10:, 2].tolist(), [5, 6, 7, 8])
        self.assertEqual(made["img_ids"][0, 6:, :2].tolist(), ids[0, 6:, :2].tolist())    # their rows and numbers too
        self.assertEqual(ids[0, 6:8, 2].tolist(), [0, 1])                                 # what was given is not changed
        self.assertTrue(torch.equal(comfy.krea_beside({"img_ids": ids, "transformer_options": {}})["img_ids"], ids))


class ReferencesTest(unittest.TestCase):
    def setUp(self):
        self.host = object.__new__(comfy.ComfyHost)
        self.host.family = lambda name: "krea2"
        self.host.model = lambda: NAME
        self.files = []
        self.nodes = {comfy.POSE_NODE: object}
        for name, made in (("_files", lambda kind: list(self.files) if kind == "loras" else []), ("_node_mappings", lambda: self.nodes)):
            patch = mock.patch.object(comfy, name, made)
            patch.start()
            self.addCleanup(patch.stop)

    def kinds(self):
        return [way["kind"] for way in self.host.references(NAME)]

    def test_what_is_offered_is_what_its_files_can_do(self):
        self.assertEqual(self.kinds(), [])
        self.files = ["krea2_softwatercolor.safetensors"]
        self.assertEqual(self.kinds(), [])
        self.files = [LOOK]
        self.assertEqual(self.kinds(), list(comfy.LOOKS))
        self.files = ["krea/" + POSE, LOOK]
        self.assertEqual(self.kinds(), ["pose"] + list(comfy.LOOKS))
        self.nodes = {}
        self.assertEqual(self.kinds(), list(comfy.LOOKS))

    def test_the_lora_of_a_person_goes_on_once(self):
        self.files = [LOOK]
        given = []

        class Model(object):
            patch = None

            def clone(self):
                return Model()

            def set_model_post_input_patch(self, patch):
                self.patch = patch

        self.host._with_loras = lambda model, clip, tags, blocks=None: given.append(tags) or (model, clip)
        made = self.host._krea_look(Model(), [("soft", 0.8)])
        self.assertEqual((given, made.patch), ([[("krea2_identity_edit_v2_r64", 1.0)]], comfy.krea_beside))
        self.host._krea_look(Model(), [("Krea2_Identity_Edit_V2_r64", 0.7)])   # already named in the prompt
        self.assertEqual(len(given), 1)
        self.files = []
        with self.assertRaisesRegex(RuntimeError, "krea2_identity_edit"):
            self.host._krea_look(Model(), [])

    def posed(self, request=None, references=(1,)):
        return self.host._posed_krea("model", "p", "n", "vae", {"kind": "pose", "weight": 1.0, "image": None}, 1024, 1024, request or {}, list(references))

    def test_a_pose_that_cannot_be_followed_is_refused_in_words(self):
        with mock.patch.dict(sys.modules, {"node_helpers": types.ModuleType("node_helpers")}):
            with self.assertRaisesRegex(RuntimeError, "krea2_turbo_openpose_controlnet"):
                self.posed()
            self.files = [POSE]
            with self.assertRaisesRegex(RuntimeError, "together with regions"):
                self.posed({"regions": {"parts": [{}]}})
            with self.assertRaisesRegex(RuntimeError, "without other references"):
                self.posed(references=(1, 2))


class ReadingTest(unittest.TestCase):
    def test_the_references_go_in_by_the_encoder_and_as_latents_told_by_number(self):
        helpers = types.ModuleType("node_helpers")
        helpers.conditioning_set_values = lambda conditioning, values, append=False: [[one, dict(kept, **values)] for one, kept in conditioning]
        host = object.__new__(comfy.ComfyHost)
        seen = []
        host._krea_seen = lambda clip, words, pixels, what: seen.append((words, [tuple(one.shape) for one in pixels], what)) or [[words, {}]]
        vae = types.SimpleNamespace(encode=lambda pixels: tuple(pixels.shape))
        looks = [{"image": Image.new("RGB", (1024, 1024))}, {"image": Image.new("RGB", (1024, 1024)), "start": 0}]
        with mock.patch.dict(sys.modules, {"node_helpers": helpers}):
            positive, negative = host._reading(looks, "clip", vae, "a woman", "blurry", None, None, "krea2")
        shapes = [(1, 1024, 1024, 3)] * 2
        self.assertEqual(seen, [("a woman", shapes, "look"), ("blurry", shapes, "look")])
        self.assertEqual(positive, [["a woman", {"reference_latents": shapes, "reference_latents_method": "index"}]])
        self.assertEqual(negative[0][1], positive[0][1])


class GuideTest(unittest.TestCase):
    """[GEN-086] A pose is read apart from the picture drawn: in one row with it, the picture broke into dark blots."""

    def setUp(self):
        flux = types.ModuleType("comfy.ldm.flux")
        maths, layers = types.ModuleType("comfy.ldm.flux.math"), types.ModuleType("comfy.ldm.flux.layers")
        maths.apply_rope = lambda q, k, pe: (q + pe, k + pe)
        layers.timestep_embedding = lambda time, size: time[:, None].repeat(1, size)
        utils = types.ModuleType("comfy.utils")
        utils.repeat_to_batch_size = lambda one, batch: one.repeat(batch, 1, 1, 1)
        core = types.ModuleType("comfy")
        core.utils = utils
        patch = mock.patch.dict(sys.modules, {"comfy": core, "comfy.utils": utils, "comfy.ldm": types.ModuleType("comfy.ldm"), "comfy.ldm.flux": flux,
                                              "comfy.ldm.flux.math": maths, "comfy.ldm.flux.layers": layers})
        patch.start()
        self.addCleanup(patch.stop)
        guide = self.guide = krea_guide.Guide()
        self.ran = ran = []

        def block(number):
            def run(row, time, turned, mask, transformer_options):
                ran.append((number, row.shape[1], float(time.abs().max())))
                self.assertEqual(transformer_options["block_index"], number)
                q = row[:, None]
                guide.attend(q, q, q * 10, pe=turned[:, None], extra_options=transformer_options)
                return row + 1
            return run

        self.model = types.SimpleNamespace(blocks=[block(0), block(1)], tdim=1, first=lambda row: row, tmlp=lambda one: one, tproj=lambda one: one,
                                           pe_embedder=lambda places: places,
                                           process_img=lambda one, index=0: (torch.ones(one.shape[0], 4, 1) * index, torch.full((one.shape[0], 4, 1), 0.5), 2, 2))
        self.given = []
        self.executor = lambda *rest, **more: self.given.append(rest[4]) or "drawn"
        self.executor.class_obj = self.model

    def step(self, batch=1):
        return self.guide.step(self.executor, torch.zeros(batch, 16, 1, 4, 4), torch.full((batch,), 0.8), None, None, [torch.zeros(1, 16, 1, 4, 4)], {})

    def test_it_is_read_once_at_a_time_of_nought_and_never_put_in_the_row(self):
        self.assertEqual([self.step(), self.step()], ["drawn", "drawn"])
        self.assertEqual(self.ran, [(0, 4, 0.0), (1, 4, 0.0)])
        self.assertEqual(self.given, [None, None])  # the reference did not go on into the model's own row
        self.step(batch=2)                           # another batch: read again
        self.assertEqual((len(self.ran), self.guide.kept[0][0].shape[0]), (4, 2))

    def test_each_block_sees_its_own_keys_of_the_guide_beside_those_of_the_picture(self):
        self.step()
        one = torch.zeros(1, 1, 3, 1)
        out = self.guide.attend(one, one, one, pe=torch.full((1, 1, 3, 1), 7.0), extra_options={"block_index": 1})
        self.assertEqual((out["q"].flatten().tolist(), out["pe"]), ([7, 7, 7], None))
        self.assertEqual(out["k"].flatten().tolist(), [7, 7, 7, 2.5, 2.5, 2.5, 2.5])
        self.assertEqual(out["v"].flatten().tolist(), [0, 0, 0, 20, 20, 20, 20])

    def test_nothing_of_it_stays_after_the_run_also_when_it_was_stopped(self):
        def stopped():
            self.step()
            raise KeyboardInterrupt()

        with self.assertRaises(KeyboardInterrupt):
            self.guide.run(stopped)
        self.assertEqual((self.guide.kept, self.guide.kept_for), ([], None))
        self.assertEqual(self.guide.attend(1, 2, 3), {})


class RawTest(unittest.TestCase):
    """[MODEL-202] Krea 2 Raw as a set of its own: the encoder and the VAE of Turbo's set, its own steps and CFG by its name."""

    def test_the_set_brings_only_the_model_beside_what_turbo_has(self):
        import json

        with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app", "server", "src", "kits.json"), encoding="utf-8") as handle:
            kits = dict((kit["id"], kit["files"]) for kit in json.load(handle))
        shared = [one for one in kits["krea-raw"] if one in kits["krea"]]
        self.assertEqual([one["folder"] for one in shared], ["text_encoders", "vae"])
        own = [one["path"].split("/")[-1] for one in kits["krea-raw"] if one not in shared]
        self.assertEqual(own, ["krea2_raw_int8_convrot.safetensors"])
        for name, steps, cfg in ((own[0], 52, 4.5), ("Krea-2-Raw-bf16.safetensors", 52, 4.5), ("krea2_turbo_int8.safetensors", 8, 1.0), ("krea2_drawn.safetensors", 8, 1.0)):
            made = comfy.made_for(name, "krea2")
            self.assertEqual((made["steps"], made["cfg"]), (steps, cfg), name)


if __name__ == "__main__":
    unittest.main()
