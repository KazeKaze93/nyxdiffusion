"""The index of the host's model files (nyxdiffusion/model_index.py), on folders made for it."""
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import model_index  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def safetensors(path, metadata):
    """A .safetensors file with no tensors and the given metadata."""
    header = json.dumps({"__metadata__": metadata}).encode("utf-8")
    with open(path, "wb") as target:
        target.write(struct.pack("<Q", len(header)) + header)


class ModelIndexTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.loras = os.path.join(self.root, "Lora")
        self.checkpoints = os.path.join(self.root, "Stable-diffusion")
        os.makedirs(os.path.join(self.loras, "style"))
        os.makedirs(self.checkpoints)
        frequency = {"1_set": {"1girl": 40, "smile": 12, "red scarf": 30}, "2_more": {"smile": 25, "outdoors": 3}}
        safetensors(os.path.join(self.loras, "style", "Watercolor Look.safetensors"),
                    {"ss_sd_model_name": "illustriousXL_v01.safetensors", "ss_base_model_version": "sdxl_base_v1-0",
                     "ss_tag_frequency": json.dumps(frequency), "ss_output_name": "watercolor_look"})
        with open(os.path.join(self.loras, "style", "Watercolor Look.json"), "w", encoding="utf-8") as target:
            json.dump({"description": "Soft paint.", "activation text": "wcl style", "preferred weight": 0.7,
                       "sd version": "Other", "sha256": "ABC", "modelId": 12, "modelVersionId": 34}, target)
        Image.new("RGB", (8, 8), (200, 10, 10)).save(os.path.join(self.loras, "style", "Watercolor Look.preview.png"))
        safetensors(os.path.join(self.loras, "plain.safetensors"), {"modelspec.architecture": "stable-diffusion-v1/lora"})
        with open(os.path.join(self.loras, "notes.txt"), "w") as target:
            target.write("not a model")
        safetensors(os.path.join(self.checkpoints, "base_model.safetensors"), {"modelspec.architecture": "stable-diffusion-xl-v1-base"})
        with open(os.path.join(self.checkpoints, "base_model.json"), "w", encoding="utf-8") as target:
            json.dump({"sha256": "DEF", "modelId": "Model not found", "modelVersionId": "Model not found"}, target)
        self.folders = {"loras": [self.loras, self.loras + os.sep], "checkpoints": [self.checkpoints], "embeddings": []}
        self.cache = os.path.join(self.root, "data", "models-index.json")
        self.index = model_index.ModelIndex(lambda: self.folders, self.cache)

    def test_what_the_files_beside_a_lora_say(self):
        found = self.index.list("loras")
        self.assertEqual([entry["file"] for entry in found], ["plain.safetensors", "style/Watercolor Look.safetensors"])
        lora = found[1]
        self.assertEqual((lora["name"], lora["folder"], lora["picture"]), ("Watercolor Look", "style", True))
        self.assertEqual((lora["description"], lora["triggers"], lora["weight"]), ("Soft paint.", "wcl style", 0.7))
        self.assertEqual(lora["civitai"], {"model": 12, "version": 34})
        self.assertEqual((lora["base"], lora["line"], lora["title"]), ("SDXL", "Illustrious", "watercolor_look"))
        self.assertEqual(lora["tags"][:3], ["1girl", "smile", "red scarf"])   # 40, 12 + 25, 30
        self.assertEqual(lora["sha256"], "abc")
        plain = found[0]
        self.assertEqual((plain["base"], plain["picture"], plain["triggers"], plain["civitai"]), ("SD 1.5", False, "", None))

    def test_checkpoints_and_a_sidecar_without_civitai(self):
        found = self.index.list("checkpoints")
        self.assertEqual(len(found), 1)
        self.assertEqual((found[0]["base"], found[0]["civitai"], found[0]["tags"]), ("SDXL", None, []))
        self.assertEqual(self.index.list("embeddings"), [])
        self.assertEqual(self.index.list("nothing"), [])

    def test_a_query_keeps_what_holds_every_word(self):
        self.assertEqual([entry["name"] for entry in self.index.list("loras", "wcl")], ["Watercolor Look"])
        self.assertEqual([entry["name"] for entry in self.index.list("loras", "red scarf")], ["Watercolor Look"])
        self.assertEqual(self.index.list("loras", "red tractor"), [])

    def test_read_once_then_again_when_a_file_changes(self):
        calls = []
        original = model_index.describe_file

        def counted(*given):
            calls.append(given[2])
            return original(*given)

        model_index.describe_file = counted
        self.addCleanup(setattr, model_index, "describe_file", original)
        self.index.list("loras")
        self.assertEqual(len(calls), 2)
        self.assertTrue(os.path.isfile(self.cache))
        model_index.ModelIndex(lambda: self.folders, self.cache).list("loras")   # a new start reads the cache
        self.assertEqual(len(calls), 2)
        side = os.path.join(self.loras, "style", "Watercolor Look.json")
        stamp = os.stat(side).st_mtime + 10
        with open(side, "w", encoding="utf-8") as target:
            json.dump({"activation text": "new words"}, target)
        os.utime(side, (stamp, stamp))
        found = self.index.list("loras")
        self.assertEqual(len(calls), 3)
        self.assertEqual(found[1]["triggers"], "new words")

    def test_a_picture_only_from_inside_the_folders(self):
        path = self.index.picture("loras", "style/Watercolor Look.safetensors")
        self.assertTrue(path.endswith("Watercolor Look.preview.png"))
        self.assertIsNone(self.index.picture("loras", "plain.safetensors"))          # has none
        for bad in ("../Stable-diffusion/base_model.safetensors", "style/../../x.safetensors", "/etc/passwd",
                    "C:/Windows/win.ini", "style/Watercolor Look.preview.png", ""):
            self.assertIsNone(self.index.picture("loras", bad), bad)
        self.assertIsNone(self.index.picture("nothing", "plain.safetensors"))

    def test_the_base_from_the_tensors_and_the_line_from_the_name(self):
        def header(path, names):
            body = json.dumps(dict((name, {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]}) for name in names)).encode("utf-8")
            with open(path, "wb") as target:
                target.write(struct.pack("<Q", len(body)) + body + b"\x00\x00")

        made = {
            "xl_check.safetensors": ["conditioner.embedders.1.model.ln_final.weight", "model.diffusion_model.out.0.weight"],
            "old_check.safetensors": ["cond_stage_model.transformer.text_model.final_layer_norm.weight"],
            "kleinish.safetensors": ["double_blocks.0.img_attn.qkv.weight", "double_stream_modulation_img.lin.weight"],
            "zimageish.safetensors": ["cap_embedder.0.weight", "context_refiner.0.attention.qkv.weight"],
            "songish.safetensors": ["model.diffusion_model.embeddings.hk_music_token_pair_proj.weight"],
            "meshish.safetensors": ["model.blocks.0.attn1.k_norm.weight"],
            "filmish.safetensors": ["model.diffusion_model.patchify_proj.weight"],
            "animaish.safetensors": ["net.blocks.0.self_attn.q_proj.weight", "net.llm_adapter.embed.weight"],
        }
        for name, names in made.items():
            header(os.path.join(self.checkpoints, name), names)
        bases = dict((entry["name"], entry["base"]) for entry in self.index.list("checkpoints"))
        self.assertEqual(bases, {"base_model": "SDXL", "xl_check": "SDXL", "old_check": "SD 1.5", "kleinish": "FLUX.2",
                                 "zimageish": "Z-Image", "animaish": "Anima", "songish": "Audio", "meshish": "3D",
                                 "filmish": "Video"})
        header(os.path.join(self.loras, "Hero_Illu_v2.safetensors"), ["lora_te1_text_model_encoder_layers_0_mlp_fc1.alpha",
                                                                      "lora_te2_text_model_encoder_layers_0_mlp_fc1.alpha"])
        header(os.path.join(self.loras, "anima_lora.safetensors"), ["lora_unet_blocks_0_cross_attn_k_proj.alpha"])
        found = dict((entry["name"], entry) for entry in self.index.list("loras"))
        self.assertEqual((found["Hero_Illu_v2"]["base"], found["Hero_Illu_v2"]["line"]), ("SDXL", "Illustrious"))
        self.assertEqual(found["anima_lora"]["base"], "Anima")
        self.assertEqual(found["plain"]["line"], "")
        # A checkpoint's line: Civitai's base model in its sidecar, else its file's name; a plain one has none.
        with open(os.path.join(self.checkpoints, "xl_check.json"), "w", encoding="utf-8") as target:
            json.dump({"baseModel": "Pony"}, target)
        header(os.path.join(self.checkpoints, "noobaiXL_eps.safetensors"), ["conditioner.embedders.1.model.ln_final.weight"])
        lines = dict((entry["name"], entry["line"]) for entry in self.index.list("checkpoints"))
        self.assertEqual((lines["xl_check"], lines["noobaiXL_eps"], lines["old_check"]), ("Pony", "NoobAI", ""))

    def test_a_video_lora_says_which_model_it_is_for(self):
        """[MODEL-125] By the width of its layers, as the keys of each trainer call them."""
        for shapes, line in (({"diffusion_model.blocks.0.attn.qkv_proj.lora_A.weight": [16, 5376]}, "MiniMax H3"),
                             ({"diffusion_model.blocks.0.self_attn.q.lora_A.weight": [16, 5120]}, "Wan 14B"),
                             ({"lora_unet_blocks_0_cross_attn_k.lora_down.weight": [16, 5120], "lora_unet_blocks_0_cross_attn_k.alpha": []}, "Wan 14B"),
                             ({"blocks.0.self_attn.v.lora_down.weight": [16, 3072]}, "Wan 2.2 5B"),
                             ({"blocks.0.self_attn.q.lora_A.default.weight": [16, 1536]}, "Wan 1.3B"),
                             # The side that gives out is not the width; a width of no model here is not guessed.
                             ({"blocks.0.self_attn.q.lora_B.weight": [5120, 1536]}, ""), ({"blocks.0.self_attn.q.lora_A.weight": [16, 999]}, ""),
                             ({"diffusion_model.transformer_blocks.0.audio_attn1.to_q.lora_A.weight": [16, 2048]}, "LTX-2"),
                             ({"diffusion_model.transformer_blocks.0.attn1.to_k.lora_A.weight": [16, 4096]}, "LTX-2"),
                             ({"transformer.transformer_blocks.0.attn1.to_k.lora_A.weight": [16, 2048]}, "LTX-Video"),
                             ({"lora_unet_input_blocks_4_1_transformer_blocks_0_attn1_to_q.lora_down.weight": [16, 640]}, ""), ({}, "")):
            self.assertEqual(model_index.video_line(shapes), line, shapes)
        body = json.dumps({"diffusion_model.blocks.0.attn.qkv_proj.lora_A.weight": {"dtype": "F16", "shape": [1, 5376], "data_offsets": [0, 2]}}).encode("utf-8")
        with open(os.path.join(self.loras, "pony film.safetensors"), "wb") as target:
            target.write(struct.pack("<Q", len(body)) + body + b"\x00\x00")
        found = [entry for entry in self.index.list("loras") if entry["name"] == "pony film"][0]
        self.assertEqual((found["base"], found["line"]), ("Video", "MiniMax H3"))

    def test_a_bad_header_is_no_metadata(self):
        broken = os.path.join(self.loras, "broken.safetensors")
        with open(broken, "wb") as target:
            target.write(b"\xff" * 16)
        self.assertEqual(model_index.read_header(broken), {})
        self.assertEqual(model_index.read_header(os.path.join(self.loras, "notes.txt")), {})
        self.assertIn("broken.safetensors", [entry["file"] for entry in self.index.list("loras")])

    def test_served_with_the_rest(self):
        folders = self.folders

        class Host(FakeHost):
            def model_folders(self):
                return folders

        works = Works(Host(), folder=os.path.join(self.root, "works"))
        status, answer = works.answer_models({"kind": "loras", "q": "wcl"})
        self.assertEqual((status, [entry["name"] for entry in answer["models"]]), (200, ["Watercolor Look"]))
        self.assertEqual(works.answer_models({"kind": "everything"})[0], 400)
        path, kind, cache = works.model_picture("loras", "style/Watercolor Look.safetensors")
        self.assertEqual((os.path.basename(path), kind, cache), ("Watercolor Look.preview.png", "image/png", "max-age=3600"))
        self.assertIsNone(works.model_picture("loras", "../x"))

    def test_how_often_a_model_was_used_and_picked(self):
        folders = self.folders

        class Host(FakeHost):
            def model_folders(self):
                return folders

        works = Works(Host(), folder=os.path.join(self.root, "works"))

        def picture(prompt, picked=False, created=0, kind="draft", **params):
            return {"kind": kind, "picked": picked, "created": created, "params": dict(params, prompt=prompt)}

        records = [
            picture("1girl, <lora:Watercolor Look:0.7>", picked=True, created=50, model="sd\\base_model.safetensors [0123abcd]"),
            picture("1girl, <LORA:watercolor look:0@0,1@1>", created=90, mix={"model": "base_model.safetensors", "ratio": 0.5}),
            picture("1girl, <lora:Watercolor Look:0>", created=99),       # a LoRA axis's picture without it
            picture("1girl", created=120, regions={"prompts": ["a <lora:plain:1>", "b"]}),
            picture("1girl, <lora:plain:1>", picked=True, created=200, kind="finish"),   # finishing is the same choice
            picture("1girl, <lora:plain:1>", created=300, imported=True),                 # not made here
        ]
        works.library.records = lambda: records
        loras = works.answer_models({"kind": "loras"})[1]["models"]
        self.assertEqual(dict((entry["name"], entry["use"]) for entry in loras),
                         {"plain": {"used": 1, "picked": 0, "last": 120}, "Watercolor Look": {"used": 2, "picked": 1, "last": 90}})
        self.assertEqual([entry["name"] for entry in works.answer_models({"kind": "loras", "sort": "used"})[1]["models"]],
                         ["Watercolor Look", "plain"])
        self.assertEqual([entry["name"] for entry in works.answer_models({"kind": "loras", "sort": "last"})[1]["models"]],
                         ["plain", "Watercolor Look"])
        self.assertEqual([entry["name"] for entry in works.answer_models({"kind": "loras", "sort": "picked"})[1]["models"]],
                         ["Watercolor Look", "plain"])
        # A checkpoint by its file, whatever folder and hash the host writes; mixed in counts too.
        checkpoints = works.answer_models({"kind": "checkpoints"})[1]["models"]
        self.assertEqual(checkpoints[0]["use"], {"used": 2, "picked": 1, "last": 90})
        # The order of an unknown sort is the index's own.
        self.assertEqual([entry["name"] for entry in works.answer_models({"kind": "loras", "sort": "x"})[1]["models"]],
                         ["plain", "Watercolor Look"])


if __name__ == "__main__":
    unittest.main()
