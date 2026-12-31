"""LoRAs made for Anima 2B (28 blocks) on Anima 2.9B (40 blocks): nyxdiffusion.anima_blocks, and the
one place of the host all LoRAs of the words go through."""
import json
import os
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import anima_blocks, comfy as engine, lora_blocks, model_index  # noqa: E402

NEW = {2, 5, 8, 11, 14, 17, 21, 24, 27, 30, 33, 36}
PEFT, KOHYA = "diffusion_model.blocks.%d.mlp.layer1.%s", "lora_unet_blocks_%d_mlp_layer1.%s"


def lora(numbers, name=PEFT, ending="lora_A.weight"):
    return dict((name % (number, ending), number) for number in numbers)


def numbers(state):
    return [int(anima_blocks.BLOCK.match(key).group(3)) for key in state]


class BlocksTest(unittest.TestCase):
    def test_the_map(self):
        """[GEN-163] The old blocks stand in their order, each new one after the one it was copied from."""
        self.assertEqual(len(anima_blocks.PLACES), 28)
        self.assertEqual(anima_blocks.PLACES, tuple(sorted(set(range(40)) - NEW)))
        self.assertEqual([anima_blocks.PLACES[one] for one in (0, 1, 2, 3, 4, 13, 14, 27)], [0, 1, 3, 4, 6, 19, 20, 39])

    def test_every_notation_is_moved_and_the_rest_is_not(self):
        """[GEN-164] Names of PEFT and of kohya; LoRA, LoHa, LoKr, DoRA and alphas; the text adapter,
        the text encoder and what stands outside the blocks as they were."""
        for name in (PEFT, KOHYA):
            for ending in ("lora_A.weight", "lora_B.weight", "lora_down.weight", "lora_up.weight", "alpha", "dora_scale", "hada_w1_a", "hada_t2",
                           "lokr_w1", "lokr_w2_b", "diff", "diff_b"):
                state = lora(range(28), name, ending)
                moved = anima_blocks.placed(state, 40)
                self.assertEqual(moved, dict((name % (anima_blocks.PLACES[number], ending), number) for number in range(28)), ending)
                self.assertEqual(numbers(state), list(range(28)), "the tensors given are not changed")
        others = {"diffusion_model.llm_adapter.blocks.3.mlp.0.lora_A.weight": 1, "lora_unet_llm_adapter_blocks_3_mlp_0.alpha": 2, "lora_te_model_layers_3_mlp.alpha": 3,
                  "text_encoders.qwen3_06b.transformer.model.layers.3.mlp.lora_A.weight": 4, "diffusion_model.final_layer.linear.lora_A.weight": 5, "diffusion_model.t_embedder.1.lora_A.weight": 6}
        moved = anima_blocks.placed(dict(lora(range(28)), **others), 40)
        self.assertEqual(dict((key, value) for key, value in moved.items() if not anima_blocks.BLOCK.match(key)), others)

    def test_one_for_the_deeper_model_stays(self):
        """[GEN-165] With all 40 blocks, with a few of them, and whatever is said of it; and no model but one of 40 moves anything."""
        for state in (lora(range(40)), lora([3, 30]), lora([39], KOHYA), lora(sorted(set(range(40)) - NEW))):
            for choice in ("", "2B", "2.9B"):
                self.assertIs(anima_blocks.placed(state, 40, {"ss_sd_model_name": "anima-base-v1.0"}, "x_2b", choice), state)
        for blocks in (0, 27, 28, 36, 41):
            state = lora(range(28))
            self.assertIs(anima_blocks.placed(state, blocks, None, "", "2B"), state)
        for state in ({}, {"lora_unet_llm_adapter_blocks_3_mlp_0.alpha": 1}):
            self.assertIs(anima_blocks.placed(state, 40, None, "", "2B"), state)

    def test_what_it_was_made_for(self):
        """[GEN-166] A few blocks under 28 prove nothing: the model it was taught on says it, then its name, then the user."""
        part = lora([4, 5, 6])
        told = anima_blocks.made_for
        self.assertEqual([told(lora(range(28))), told(lora(range(40))), told(lora([28])), told(lora([45])), told(part), told({"lora_te_x.alpha": 1})], [28, 40, 40, 46, 0, None])
        for model, wanted in (("anima-base-v1.0.safetensors", 28), ("anima_baseV10.safetensors", 28), ("circlestone-labs/Anima-Base-v1.0-Diffusers", 28), ("animaOfficial_preview3", 28),
                              ("Anima-2B.safetensors", 28), ("anima-2.9b-preview.safetensors", 40), ("oneObsession_anima29BV1", 40), ("Turbo V4-29B", 40), ("anima 2_9B", 40),
                              ("nyx_anima.safetensors", 0), ("anima_12b", 0), ("turbo_v1.2b", 0), ("animals_2bears", 0), ("", 0), (None, 0)):
            self.assertEqual(told(part, {"ss_sd_model_name": model}), wanted, model)
            self.assertEqual(told(part, {}, model or ""), wanted, model)
        self.assertEqual(told(lora(range(28)), {"ss_sd_model_name": "anima29B"}), 40, "taught on 2.9B, on its first blocks")
        self.assertEqual(told(part, {"ss_sd_model_name": "anima-base", "modelspec.title": "for 2.9B"}), 28)
        self.assertEqual(told(part, {"modelspec.architecture": "anima-preview/lora", "ss_base_model_version": "anima"}), 0, "written for any Anima")
        self.assertIs(anima_blocks.placed(part, 40), part)
        self.assertEqual(numbers(anima_blocks.placed(part, 40, None, "", "2B")), [6, 7, 9])
        whole = lora(range(28))
        self.assertIs(anima_blocks.placed(whole, 40, None, "", "2.9B"), whole)

    def test_the_words_say_which_anima(self):
        """[GEN-167] As a LoRA's blocks are written; on no model does it count as weights by block."""
        self.assertEqual(lora_blocks.of_prompt("a cat <lora:One:0.8:lbw=2b> <lora:Two:0@0,1@1:lbw=2.9B>"), {"one": "2B", "two": "2.9B"})
        self.assertEqual(lora_blocks.with_blocks("<lora:One:0.8>", "One", "2B"), "<lora:One:0.8:lbw=2B>")
        self.assertTrue(lora_blocks.problem("<lora:One:1:lbw=3B>"))


class HostTest(unittest.TestCase):
    """The way from the words to the model, with ComfyUI's loader stood in for."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def file(self, name, state, meta=None):
        header = dict((key, {"dtype": "F32", "shape": [1], "data_offsets": [0, 0]}) for key in state)
        header["__metadata__"] = meta or {}
        text = json.dumps(header).encode("utf-8")
        with open(os.path.join(self.folder.name, name), "wb") as target:
            target.write(struct.pack("<Q", len(text)) + text)

    def bytes_of(self, name):
        with open(os.path.join(self.folder.name, name), "rb") as source:
            return source.read()

    def ran(self, work, files, blocks=40, image_model="anima", on=None):
        """What the loader was given, one dictionary a call."""
        for name, (state, meta) in files.items():
            self.file(name, state, meta)
        given = []
        comfy, sd, utils, lora_, convert, paths = [types.ModuleType(name) for name in ("comfy", "comfy.sd", "comfy.utils", "comfy.lora", "comfy.lora_convert", "folder_paths")]
        comfy.sd, comfy.utils, comfy.lora, comfy.lora_convert = sd, utils, lora_, convert
        sd.load_lora_for_models = lambda model, clip, part, one, two: given.append((part, one)) or (model, clip)
        utils.load_torch_file = lambda path, safe_load: dict(files[os.path.basename(path)][0])
        utils.get_attr = lambda model, key: key
        lora_.model_lora_keys_unet = lambda model, known: dict(known)
        lora_.model_lora_keys_clip = lambda model, known: dict(known)
        lora_.load_lora = lambda part, keys, log_missing=True: given.append((part, None)) or part
        convert.convert_lora = lambda state: state
        paths.get_full_path_or_raise = lambda kind, name: os.path.join(self.folder.name, name)
        config = types.SimpleNamespace(unet_config={"image_model": image_model, "num_blocks": blocks})
        model = types.SimpleNamespace(model=types.SimpleNamespace(model_config=config), model_options={}, set_model_unet_function_wrapper=lambda wrapper: None)
        model.clone = lambda: model
        found = {"comfy": comfy, "comfy.sd": sd, "comfy.utils": utils, "comfy.lora": lora_, "comfy.lora_convert": convert, "folder_paths": paths}
        with mock.patch.dict(sys.modules, found), mock.patch.object(engine, "_files", lambda kind: sorted(files)):
            work(model)
        return given

    def test_a_list_of_both_kinds(self):
        """[GEN-168] Each LoRA of the words by itself: one for 2B is moved, one for 2.9B is not, one that
        does not say goes as the words say; the file on the disk stays as it was."""
        files = {"old.safetensors": (lora(range(28)), {}), "deep.safetensors": (lora(range(40)), {}), "part.safetensors": (lora([4, 5]), {}),
                 "taught.safetensors": (lora([4, 5], KOHYA), {"ss_sd_model_name": "anima_baseV10.safetensors"})}
        tags = [(name, 0.5) for name in ("old", "deep", "part", "taught")]
        given = self.ran(lambda model: engine.ComfyHost._with_loras(model, None, tags), files)
        self.assertEqual([numbers(part) for part, _ in given], [list(anima_blocks.PLACES), list(range(40)), [4, 5], [6, 7]])
        self.assertEqual([weight for _, weight in given], [0.5] * 4)
        before = self.bytes_of("old.safetensors")
        given = self.ran(lambda model: engine.ComfyHost._with_loras(model, None, tags, {"part": "2B", "old": "2.9B"}), files)
        self.assertEqual([numbers(part) for part, _ in given], [list(range(28)), list(range(40)), [6, 7], [6, 7]])
        self.assertEqual(self.bytes_of("old.safetensors"), before)

    def test_other_models_get_it_as_it_is(self):
        """[GEN-169] Anima 2B, an Anima of another depth, another family and the text encoder alone."""
        files = {"old.safetensors": (lora(range(28)), {})}
        for blocks, kind in ((28, "anima"), (36, "anima"), (40, "cosmos_predict2"), (40, None)):
            for value in ({}, {"old": "2B"}):
                given = self.ran(lambda model: engine.ComfyHost._with_loras(model, None, [("old", 1.0)], value), files, blocks, kind)
                self.assertEqual(numbers(given[0][0]), list(range(28)), (blocks, kind))
        given = self.ran(lambda model: engine.ComfyHost._with_loras(None, types.SimpleNamespace(cond_stage_model=None), [("old", 1.0)]), files)
        self.assertEqual(numbers(given[0][0]), list(range(28)))

    def test_a_weight_over_the_steps(self):
        """[GEN-170] The LoRA whose weight changes over the steps goes on the same blocks."""
        from nyxdiffusion import masked_lora

        files = {"part.safetensors": (lora([4, 5]), {}), "old.safetensors": (lora(range(28)), {})}
        over = [("part", [(0.0, 0.0), (1.0, 1.0)]), ("old", [(0.0, 0.0), (1.0, 1.0)])]
        with mock.patch.object(masked_lora, "deltas", lambda found, weight, get: (found, [])), mock.patch.object(masked_lora, "merged", lambda parts: parts[0]):
            given = self.ran(lambda model: engine.ComfyHost._over_steps(model, None, over, {"part": "2B"}), files)
        self.assertEqual([numbers(part) for part, weight in given if weight is None], [[6, 7], list(anima_blocks.PLACES)])

    def test_weights_by_block_are_refused_as_before(self):
        """[GEN-171] They are of SD and SDXL: on Anima there is no numbering to name."""
        files = {"old.safetensors": (lora(range(28)), {})}
        with self.assertRaisesRegex(RuntimeError, "SD 1.5 and SDXL"):
            self.ran(lambda model: engine.ComfyHost._with_loras(model, None, [("old", 1.0)], {"old": "OUTALL"}), files)

    def test_the_index_says_it(self):
        """[GEN-172] What the page goes by."""
        said = {}
        for name, state, meta in (("old", lora(range(28)), {"ss_base_model_version": "anima"}), ("deep", lora(range(40)), {"ss_base_model_version": "anima"}),
                                  ("part", lora([4]), {"ss_base_model_version": "anima"}), ("other", lora(range(28)), {"ss_base_model_version": "sdxl"})):
            self.file(name + ".safetensors", state, meta)
            said[name] = model_index.describe_file("loras", self.folder.name, os.path.join(self.folder.name, name + ".safetensors"))["blocks"]
        self.assertEqual(said, {"old": 28, "deep": 40, "part": 0, "other": None})


if __name__ == "__main__":
    unittest.main()
