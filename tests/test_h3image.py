"""MiniMax H3 Image: told from the video model whose layers it has, put together with the steps it was
distilled for, one picture at a time; its LoRAs are told by what is said of them."""
import json
import os
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import around, batching, comfy, model_index, video  # noqa: E402


def header(**more):
    shapes = {"video_patch_proj.weight": [7168, 96], "condition_proj.weight": [7168, 5376], "final_layer.video_out.weight": [576, 7168],
              "blocks.0.attn.qkv_proj.weight": [21504, 7168], "adaln_t_table": [4, 4]}
    shapes.update((name.replace("__", "."), shape) for name, shape in more.items())
    return dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items() if shape)


FILM = header(**{"audio_patch_proj__weight": [7168, 64], "final_layer__video_out__weight": [96, 7168]})
LORA = {"diffusion_model.blocks.0.attn.qkv_proj.lora_A.weight": [16, 7168]}


def write(path, shapes, meta=None):
    tensors, at = {}, 0
    for name, shape in shapes.items():
        tensors[name] = {"dtype": "U8", "shape": shape, "data_offsets": [at, at]}
    if meta:
        tensors["__metadata__"] = meta
    head = json.dumps(tensors).encode("utf-8")
    with open(path, "wb") as handle:
        handle.write(struct.pack("<Q", len(head)) + head)


class ToldTest(unittest.TestCase):
    def test_told_from_the_video_model_by_the_header(self):
        """[MODEL-153] No sound and six heads; neither takes the other's file, nor the one-step model on the same layers."""
        self.assertEqual(comfy.told_by(header()), "h3image")
        self.assertEqual(comfy.told_by(dict(("model.diffusion_model." + name, one) for name, one in header().items())), "h3image")
        for other in (FILM, header(audio_patch_proj__weight=[7168, 64]), header(final_layer__video_out__weight=[96, 7168]),
                      header(video_patch_proj__weight=[7168, 192]), header(condition_proj__weight=None)):
            self.assertNotEqual(comfy.told_by(other), "h3image")
        self.assertNotEqual(video.family_of_names(list(header())), "minimax_h3")

    def test_the_steps_are_given_where_the_file_lacks_them(self):
        """[MODEL-154] The core reads them from the file's metadata; what the file says itself is left alone."""
        parts = comfy.parts_of("h3image", header())
        steps = json.loads(parts["metadata"]["config"])["transformer"]
        self.assertEqual((steps["pdd_steps"], len(steps["pdd_sigmas"]), steps["pdd_sigmas"][0], steps["pdd_sigmas"][-1]), (6, 7, 1.0, 0.0))
        self.assertEqual(steps["pdd_sigmas"], sorted(steps["pdd_sigmas"], reverse=True))
        own = dict(header(), __metadata__={"config": json.dumps({"transformer": {"pdd_sigmas": [1, 0]}})})
        self.assertNotIn("metadata", comfy.parts_of("h3image", own))
        self.assertNotIn("metadata", comfy.FAMILIES["h3image"])
        self.assertIn("metadata", comfy.parts_of("h3image", dict(header(), __metadata__={"config": ""})))

    def test_what_it_starts_with(self):
        self.assertEqual(comfy.made_for("minimax_h3_image_pruned_w4a8.safetensors", "h3image"),
                         {"steps": 6, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 2048, "height": 2048})
        self.assertEqual(comfy.size_step("h3image"), 32)
        self.assertIn("h3image", comfy.EDIT_FAMILIES)
        self.assertNotIn("h3image", around.TURNS)    # tried on three pictures: better on one, worse on two


class PartsTest(unittest.TestCase):
    """The two H3 share a text encoder; the prompt expander beside it has their name in its own."""
    RIGHT = "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"
    EXPANDER = "qwen3.8_27b_minimax_h3_image_pe_w4a8_gptq.safetensors"

    def test_the_expander_is_taken_for_no_encoder(self):
        """[VIDEO-103] It was the first file with "minimax_h3" in its name, so Video would have loaded it."""
        import re
        for words in (comfy.FAMILIES["h3image"]["encoder"], video.FAMILIES["minimax_h3"]["encoder"]):
            found = next(one for word in words for one in (self.EXPANDER, self.RIGHT) if re.search(re.escape(word), one))
            self.assertEqual(found, self.RIGHT)


class OneAtATimeTest(unittest.TestCase):
    def test_a_batch_says_why_not(self):
        """[GEN-130] The model takes one picture in a pass; the other families go on in batches."""
        request = {"batch": 4, "count": 4, "sampler": "euler", "prompt": "a fox"}
        self.assertEqual(batching.why_not(request, family="h3image"), "This model makes one picture at a time.")
        for family in (None, "", "anima", "flux1"):
            self.assertEqual(batching.why_not(request, family=family), "", family)


class IndexTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()

    def entry(self, kind, name, shapes, meta=None, side=None):
        path = os.path.join(self.folder, name)
        write(path, shapes, meta)
        if side:
            with open(os.path.splitext(path)[0] + ".json", "w", encoding="utf-8") as handle:
                json.dump(side, handle)
        found = model_index.describe_file(kind, self.folder, path)
        return (found["base"], found["line"])

    def test_the_layers_alone_say_only_h3(self):
        """[MODEL-155] A LoRA says itself which of the two it is for; the narrow ones (only fc1, fc2 or out_proj) had no base."""
        shapes = dict((name, one["shape"]) for name, one in header().items())
        film = dict((name, one["shape"]) for name, one in FILM.items())
        self.assertTrue(model_index.h3_image(shapes))
        self.assertFalse(model_index.h3_image(film, "MiniMax H3 Image"))
        self.assertFalse(model_index.h3_image(LORA))
        self.assertFalse(model_index.h3_image(LORA, "", None, "h3_video_style"))
        self.assertFalse(model_index.h3_image({"lora_unet_single_blocks_7_linear1.lora_up.weight": [21504, 16]}, "h3_image"))
        for said in ("MiniMax-H3-Image", "minimax_h3_image", "MiniMax H3 Image", "h3image_look"):
            self.assertTrue(model_index.h3_image(LORA, said), said)
        for name, shape in (("blocks.3.mlp.fc1.lora_A.weight", [8, 7168]), ("lora_unet_blocks_3_mlp_fc2.lora_down.weight", [8, 14336]),
                            ("diffusion_model.blocks.3.attn.out_proj.lora_A.weight", [8, 7168])):
            self.assertEqual(model_index.video_line({name: shape}), "MiniMax H3", name)
        for name, shape in (("blocks.3.mlp.fc1.lora_A.weight", [8, 1280]), ("text_model.encoder.layers.0.mlp.fc1.lora_A.weight", [8, 7168])):
            self.assertEqual(model_index.video_line({name: shape}), "", name)

    def test_a_file_is_listed_by_what_it_says(self):
        """[MODEL-156] The whole model was listed among the video ones, and its LoRAs could not be told from Video's."""
        whole = dict((name, one["shape"]) for name, one in header().items())
        film = dict((name, one["shape"]) for name, one in FILM.items())
        fc = {"lora_unet_blocks_3_mlp_fc1.lora_down.weight": [8, 5376]}
        self.assertEqual(self.entry("checkpoints", "a.safetensors", whole)[0], "MiniMax H3 Image")
        self.assertEqual(self.entry("checkpoints", "minimax_h3_image_like.safetensors", film)[0], "Video")
        for name, shapes, meta, side, wanted in (
                ("kohya.safetensors", fc, {"ss_base_model_version": "minimax_h3_image"}, None, "MiniMax H3 Image"),
                ("diffusers.safetensors", LORA, {"base_model": "MiniMax-H3-Image"}, None, "MiniMax H3 Image"),
                ("civitai.safetensors", LORA, None, {"baseModel": "MiniMax H3 Image"}, "MiniMax H3 Image"),
                ("h3-image-light.safetensors", LORA, None, None, "MiniMax H3 Image"),
                ("film.safetensors", LORA, None, {"baseModel": "MiniMax H3"}, "Video"), ("silent.safetensors", fc, None, None, "Video"),
                ("h3 image of an sdxl.safetensors", {"lora_unet_input_blocks_4_1_transformer_blocks_0_attn1_to_q.lora_down.weight": [16, 640]}, None, None, "")):
            self.assertEqual(self.entry("loras", name, shapes, meta, side)[0], wanted, name)
        self.assertEqual(self.entry("loras", "silent2.safetensors", fc), ("Video", "MiniMax H3"))


if __name__ == "__main__":
    unittest.main()
