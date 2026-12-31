"""LoRAs baked into an Anima model at the Merge station: what of the model's file is changed, where
the new one goes, and what is refused. ComfyUI's modules are stood in for."""
import json
import os
import shutil
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nyxdiffusion import anima_blocks, comfy as engine, merging  # noqa: E402

HEAD = "llm_adapter.blocks.0.cross_attn.q_proj.weight"


def lora(numbers, layer="mlp.layer1"):
    return dict(("diffusion_model.blocks.%d.%s.lora_%s.weight" % (n, layer, half), n) for n in numbers for half in ("A", "B"))


class Model:
    """A model patcher as far as a merge touches it."""

    def __init__(self, blocks, patches=None):
        config = types.SimpleNamespace(unet_config={"image_model": "anima", "num_blocks": blocks})
        kind = types.SimpleNamespace(V_PREDICTION=1)
        self.model = types.SimpleNamespace(model_config=config, model_type=kind)
        self.model_options = {}
        self.patches = dict((key, list(value)) for key, value in (patches or {}).items())
        self.blocks = blocks

    def clone(self):
        return Model(self.blocks, self.patches)

    def get_model_object(self, name):
        return object()


class BakeTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.kinds = {"checkpoints": {}, "diffusion_models": {}, "loras": {}}
        self.states = {}
        for kind in self.kinds:
            os.makedirs(os.path.join(self.folder, kind))

    def file(self, kind, name, names, dtype="BF16", shape=(1,)):
        header = dict((key, {"dtype": dtype, "shape": list(shape), "data_offsets": [0, 0]}) for key in names)
        text = json.dumps(header).encode("utf-8")
        path = os.path.join(self.folder, kind, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as out:
            out.write(struct.pack("<Q", len(text)) + text)
        self.kinds[kind][name] = path
        self.states[path] = dict.fromkeys(names, 0) if not isinstance(names, dict) else names

    def anima(self, name="nyx.safetensors", kind="diffusion_models", head="model.diffusion_model.", dtype="BF16", more=()):
        self.file(kind, name, [head + HEAD, head + "blocks.0.mlp.layer1.weight"] + list(more), dtype)

    def host(self, work, families=None):
        """`work` of a host on those files."""
        comfy, sd, utils, lora_, convert, paths, base, sampling = [types.ModuleType(name) for name in (
            "comfy", "comfy.sd", "comfy.utils", "comfy.lora", "comfy.lora_convert", "folder_paths", "comfy.model_base", "comfy.model_sampling")]
        comfy.sd, comfy.utils, comfy.lora, comfy.lora_convert, comfy.model_base, comfy.model_sampling = sd, utils, lora_, convert, base, sampling

        def load(model, clip, part, one, two):
            model = model.clone()
            for key in part:
                if key.startswith("diffusion_model."):
                    model.patches.setdefault(key.rsplit(".lora_", 1)[0], []).append(one)
            self.clips.append(clip)
            return model, clip

        self.clips = []
        sd.load_lora_for_models = load
        utils.load_torch_file = lambda path, safe_load=True: dict(self.states[path])
        lora_.model_lora_keys_unet = lambda model, known: dict(known)
        lora_.model_lora_keys_clip = lambda model, known: dict(known)
        convert.convert_lora = lambda state: state
        paths.get_full_path = lambda kind, name: self.kinds.get(kind, {}).get(name)
        paths.get_full_path_or_raise = lambda kind, name: self.kinds[kind][name]
        paths.get_folder_paths = lambda kind: [os.path.join(self.folder, kind)] if kind in self.kinds else []
        paths.models_dir = ""
        base.ModelType = types.SimpleNamespace(V_PREDICTION="v", EPS="eps")
        sampling.ModelSamplingContinuousEDM = sampling.V_PREDICTION = type("Other", (), {})
        found = {"comfy": comfy, "comfy.sd": sd, "comfy.utils": utils, "comfy.lora": lora_, "comfy.lora_convert": convert, "folder_paths": paths,
                 "comfy.model_base": base, "comfy.model_sampling": sampling}
        self.modules = found
        families = families if families is not None else dict((name, "anima") for kind in ("checkpoints", "diffusion_models") for name in self.kinds[kind])
        host = engine.ComfyHost.__new__(engine.ComfyHost)
        host._merge_parts = {}
        host._merge = None
        with mock.patch.dict(sys.modules, found), mock.patch.object(engine, "_files", lambda kind: sorted(self.kinds.get(kind, {}))), \
                mock.patch.object(engine.ComfyHost, "family", lambda self, name: families.get(name)):
            return work(host)

    def recipe(self, a, loras, **more):
        return merging.clean(dict({"a": a, "loras": loras}, **more), [a, more.get("b", a)])

    def test_the_loras_go_where_they_go_at_generation(self):
        """[MODEL-231] Each with its weight, one for 2B on the matching blocks of 2.9B, one that does not
        say as the recipe says; nothing on the text encoder, which is no part of the file."""
        self.anima()
        self.file("loras", "old.safetensors", lora(range(28)))
        self.file("loras", "deep.safetensors", lora([39]))
        self.file("loras", "part.safetensors", lora([4, 5], "self_attn.q_proj"))
        recipe = self.recipe("nyx.safetensors", [{"name": "old", "weight": 0.8}, {"name": "deep", "weight": 0.5}, {"name": "part", "weight": 1, "made": "2B"}])
        clip = types.SimpleNamespace(cond_stage_model=None)
        merged, words = self.host(lambda host: host._merged(Model(40), clip, recipe))
        wanted = dict(("diffusion_model.blocks.%d.mlp.layer1" % n, [0.8, 0.8]) for n in anima_blocks.PLACES)
        wanted["diffusion_model.blocks.39.mlp.layer1"] = wanted.get("diffusion_model.blocks.39.mlp.layer1", []) + [0.5, 0.5]
        wanted.update(("diffusion_model.blocks.%d.self_attn.q_proj" % n, [1.0, 1.0]) for n in (6, 7))
        self.assertEqual(merged.patches, wanted)
        self.assertIs(words, clip)
        self.assertEqual(set(self.clips), {None})
        # On 2B it stays where it is.
        merged, _ = self.host(lambda host: host._merged(Model(28), clip, self.recipe("nyx.safetensors", [{"name": "old", "weight": 1}])))
        self.assertEqual(sorted(merged.patches), sorted("diffusion_model.blocks.%d.mlp.layer1" % n for n in range(28)))

    def test_what_cannot_be_is_refused_in_words(self):
        """[MODEL-232] A LoRA that would change nothing, a file of packed numbers, two Anima models."""
        self.anima()
        self.anima("other.safetensors")
        self.anima("packed.safetensors", dtype="F8_E4M3")
        self.file("diffusion_models", "small.gguf", [])
        self.file("loras", "sdxl.safetensors", {"lora_unet_input_blocks_1_1.lora_up.weight": 1})

        def said(recipe):
            with self.assertRaises(RuntimeError) as caught:
                self.host(lambda host: host._merged(Model(40), None, recipe))
            return str(caught.exception)

        one = [{"name": "sdxl", "weight": 1}]
        self.assertIn("would change nothing", said(self.recipe("nyx.safetensors", one)))
        self.assertIn("(f8_e4m3)", said(self.recipe("packed.safetensors", one)))
        self.assertIn("(gguf)", said(self.recipe("small.gguf", one)))
        self.assertIn("cannot be mixed yet", said(self.recipe("nyx.safetensors", [], b="other.safetensors")))
        # Left at 0 it is meant to change nothing.
        self.host(lambda host: host._merged(Model(40), None, self.recipe("nyx.safetensors", [{"name": "sdxl", "weight": 0}])))
        with self.assertRaisesRegex(RuntimeError, "Merging works with"):
            self.host(lambda host: host._check_merge(["nyx.safetensors"]), {"nyx.safetensors": "zimage"})

    def test_the_file_goes_beside_its_model(self):
        """[MODEL-233] A model loaded in parts stays in the folder of those; a checkpoint among checkpoints."""
        self.anima("sub/nyx.safetensors")
        self.anima("whole.safetensors", "checkpoints")

        def where(near, kind="checkpoints", folder="NyxDiffusion"):
            return os.path.relpath(self.host(lambda host: host.merge_path(kind, "new", near, folder)), self.folder).replace(os.sep, "/")

        self.assertEqual(where("sub/nyx.safetensors"), "diffusion_models/NyxDiffusion/new.safetensors")
        self.assertEqual(where("sub/nyx.safetensors", folder=""), "diffusion_models/new.safetensors")
        self.assertEqual(where("whole.safetensors"), "checkpoints/NyxDiffusion/new.safetensors")
        self.assertEqual(where("whole.safetensors", "loras"), "loras/NyxDiffusion/new.safetensors")
        self.assertEqual(where(""), "checkpoints/NyxDiffusion/new.safetensors")
        source = self.host(lambda host: [host.merge_source(name) for name in ("sub/nyx.safetensors", "whole.safetensors", "gone")])
        self.assertEqual(source, [self.kinds["diffusion_models"]["sub/nyx.safetensors"], self.kinds["checkpoints"]["whole.safetensors"], ""])

    def test_the_rest_of_the_file_stays(self):
        """[MODEL-234] The text encoder and the VAE of a whole checkpoint go into the new one as they are, in
        their own precision; a model of parts gets none, though both are loaded beside it."""
        try:
            import torch
        except ImportError:
            self.skipTest("torch is not here")
        full = torch.ones(2, dtype=torch.float32)
        self.anima("whole.safetensors", "checkpoints", more=["text_encoders.qwen3_06b.x", "vae.y"])
        self.anima()
        self.file("loras", "old.safetensors", lora(range(28)))
        self.states[self.kinds["checkpoints"]["whole.safetensors"]].update({"text_encoders.qwen3_06b.x": full, "vae.y": full})
        written = {}

        def saved(name):
            def work(host):
                utils, sd = self.modules["comfy.utils"], self.modules["comfy.sd"]
                given = []

                def save(tensors, path, metadata=None):
                    written.update(tensors)
                    with open(path, "wb") as out:
                        out.write(b"x")

                def checkpoint(path, model, clip, vae, metadata=None, extra_keys=None):
                    given.append((clip, vae))
                    self.modules["comfy.utils"].save_torch_file({"model.diffusion_model.a": torch.ones(2, dtype=torch.bfloat16)}, path, metadata=metadata)

                utils.save_torch_file, sd.save_checkpoint = save, checkpoint
                host._for_pass = lambda params: None
                host._models = lambda name: (Model(40), "words", "vae")
                host._on_queue = lambda work, stopped: work()
                with mock.patch.object(merging, "as_drawn", lambda model, precision="": model):  # its own test: MODEL-247
                    path = host.save_merge(self.recipe(name, [{"name": "old", "weight": 1}]), "new", lambda: False, "NyxDiffusion", "fp16")
                self.assertIs(utils.save_torch_file, save)
                self.assertEqual(given, [(None, None)])
                return path

            written.clear()
            return self.host(work)

        path = saved("whole.safetensors")
        self.assertTrue(os.path.isfile(path))
        self.assertEqual(dict((key, value.dtype) for key, value in written.items()),
                         {"model.diffusion_model.a": torch.float16, "text_encoders.qwen3_06b.x": torch.float32, "vae.y": torch.float32})
        saved("nyx.safetensors")
        self.assertEqual(sorted(written), ["model.diffusion_model.a"])

    def test_what_is_said_of_the_files(self):
        """[MODEL-235] The precision under each name the weights have, and the LoRAs whose text encoder is left out."""
        for at, head in enumerate(("model.diffusion_model.", "net.", "diffusion_model.", "")):
            self.anima("%d.safetensors" % at, head=head, more=["text_encoders.x"] * bool(head))
            path = self.kinds["diffusion_models"]["%d.safetensors" % at]
            self.assertEqual(merging.about_file(path)["precision"], "bf16", head)
        self.assertEqual(merging.beside_drawing(["net.a", "text_encoders.x", "vae.y"]), ["text_encoders.x", "vae.y"])
        self.assertEqual(merging.beside_drawing(["blocks.0.a", "llm_adapter.b"]), [])
        self.file("loras", "plain.safetensors", lora([1]))
        self.file("loras", "words.safetensors", dict(lora([1]), **{"lora_te_layers_0_mlp.lora_up.weight": 1}))
        self.assertEqual(self.host(lambda host: host.merge_words("0.safetensors", ["plain", "words", "gone"])), ["words"])
        self.assertEqual(self.host(lambda host: host.merge_words("0.safetensors", ["words"]), {}), [])

    def test_which_anima_it_was_made_for(self):
        """[MODEL-236] Kept in the recipe where it is said, and nothing else is taken for it."""
        said = merging.clean({"a": "m", "loras": [{"name": "x", "made": "2B"}, {"name": "y", "made": ""}, {"name": "z", "made": None}]}, ["m"])
        self.assertEqual(said["loras"], [{"name": "x", "weight": 1.0, "made": "2B"}, {"name": "y", "weight": 1.0}, {"name": "z", "weight": 1.0}])
        for wrong in ("3B", 2, ["2B"], True):
            with self.assertRaises(merging.Refused):
                merging.clean({"a": "m", "loras": [{"name": "x", "made": wrong}]}, ["m"])


if __name__ == "__main__":
    unittest.main()
