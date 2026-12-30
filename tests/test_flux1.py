"""FLUX.1: dev and schnell told by their headers and Kontext still apart; Fill, Canny, Depth, Redux and NF4
named, not run as a plain model; its guidance apart from CFG from the request to the words; a checkpoint
with some of its parts inside; its LoRAs told from those of FLUX.2."""
import json
import os
import struct
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import around, axes, comfy, flux1, gguf_models, library, model_index, recipes, sampling, what_model  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def header(*names, **shapes):
    made = dict((name, {"dtype": "BF16", "shape": [1, 1]}) for name in names)
    made.update((name.replace("__", "."), {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())
    return made


def model(wide=64, words=4096, guided=True, before=""):
    names = ["double_blocks.0.img_attn.qkv.weight", "single_blocks.0.modulation.lin.weight"] + (["guidance_in.in_layer.weight"] if guided else [])
    made = header(*names, img_in__weight=[3072, wide], txt_in__weight=[3072, words])
    return dict((before + name, one) for name, one in made.items())


CLIP, VAE = "text_encoders.clip_l.transformer.text_model.embeddings.position_embedding.weight", "vae.decoder.conv_in.weight"
INSIDE = "model.diffusion_model."


def write(folder, name, tensors):
    path = os.path.join(folder, name)
    text = json.dumps(dict((one, dict(about, data_offsets=[0, 0])) for one, about in tensors.items())).encode()
    with open(path, "wb") as made:
        made.write(struct.pack("<Q", len(text)) + text)
    return path


class ToldTest(unittest.TestCase):
    def test_dev_and_schnell_by_the_header(self):
        """[MODEL-137] In parts and whole; by the guidance a dev model takes. FLUX.2, Chroma and the tools are neither."""
        for before in ("", INSIDE):
            self.assertEqual(comfy.told_by(model(before=before)), "flux1")
            self.assertEqual(comfy.told_by(model(guided=False, before=before)), "flux1schnell")
        for other in (model(wide=128), model(wide=384), model(words=7680), dict(model(), **header("double_stream_modulation_img.lin.weight")),
                      dict(model(guided=False), **header("distilled_guidance_layer.norms.0.scale")), {}, header("double_blocks.0.img_attn.qkv.weight")):
            self.assertIsNone(comfy.told_by(other), other)

    def test_a_name_says_what_a_header_cannot(self):
        """[MODEL-138] Krea dev looks as dev does: its own steps and guidance by the word in its name; a quick merge by its."""
        dev = comfy.made_for("flux1-dev-fp8.safetensors", "flux1")
        self.assertEqual((dev["steps"], dev["cfg"], dev["guidance"]), (20, 1.0, 3.5))
        krea = comfy.made_for("flux1-krea-dev_fp8_scaled.safetensors", "flux1")
        self.assertEqual((krea["steps"], krea["cfg"], krea["guidance"]), (28, 1.0, 4.5))
        self.assertEqual([comfy.made_for(name, "flux1")["steps"] for name in ("flux-turbo.safetensors", "Flux_Hyper_8step.gguf", "dev-schnell-4step.safetensors")], [8, 8, 4])
        schnell = comfy.made_for("flux1-schnell-fp8.safetensors", "flux1schnell")
        self.assertEqual((schnell["steps"], schnell["cfg"], "guidance" in schnell), (4, 1.0, False))

    def test_the_tools_are_named(self):
        """[MODEL-139] Fill, Canny and Depth by the width of the first layer, Redux and the LoRA forms by their tensors."""
        for name, tensors, wanted in [
            ("flux1-fill-dev.safetensors", model(384), "FLUX.1 Fill"), ("a.safetensors", model(384, before=INSIDE), "FLUX.1 Fill"),
            ("flux1-canny-dev.safetensors", model(128), "FLUX.1 Canny"), ("x/flux1-depth-dev.safetensors", model(128), "FLUX.1 Depth"),
            ("mine.safetensors", model(128), "FLUX.1 Canny or Depth"), ("flux1-redux-dev.safetensors", header("redux_up.weight", "redux_down.weight"), "FLUX.1 Redux"),
            ("fill.safetensors", model(), ""), ("depth.safetensors", model(guided=False), ""), ("canny.safetensors", {}, ""),
        ]:
            self.assertEqual(flux1.tool(name, tensors), wanted, name)
        lora = ["img_in.lora_A.weight", "single_blocks.0.norm.key_norm.scale"]
        self.assertEqual((flux1.control_lora("flux1-depth-dev-lora.safetensors", lora), flux1.control_lora("a_depth_look.safetensors", lora[:1])), ("FLUX.1 Depth", ""))

    def test_what_a_downloaded_file_is(self):
        """[MODEL-140] Its folder, and that NF4 and the tools do not run here, by their names."""
        folder = tempfile.mkdtemp()
        parts = header(CLIP, VAE)
        nf4 = header("double_blocks.0.img_attn.qkv.weight.quant_state.bitsandbytes__nf4")
        for name, tensors, wanted in [
            ("flux1-dev.safetensors", model(), ("diffusion_models", True, "")), ("whole.safetensors", dict(model(before=INSIDE), **parts), ("checkpoints", True, "")),
            ("schnell.safetensors", model(guided=False), ("diffusion_models", True, "")), ("flux1-kontext-dev.safetensors", model(), ("diffusion_models", True, "")),
            ("bnb.safetensors", dict(model(), **nf4), ("diffusion_models", False, "NF4 (bitsandbytes)")),
            ("bnb-whole.safetensors", dict(model(before=INSIDE), **dict(nf4, **parts)), ("checkpoints", False, "NF4 (bitsandbytes)")),
            ("fill.safetensors", model(384), ("diffusion_models", False, "FLUX.1 Fill")), ("redux.safetensors", header("redux_up.weight", "redux_down.weight"), ("", False, "FLUX.1 Redux")),
        ]:
            found = what_model.what(write(folder, name, tensors), "checkpoints")
            self.assertEqual((found["kind"], found["runs"], found["called"]), wanted, name)


class LoraTest(unittest.TestCase):
    def test_by_the_names_of_each_trainer(self):
        """[MODEL-141] kohya, diffusers and ai-toolkit; FLUX.1 stands apart from FLUX.2, Chroma and HunyuanVideo."""
        for name, wanted in [
            ("lora_unet_double_blocks_12_img_attn_qkv.lora_down.weight", "FLUX.1"), ("lora_unet_double_blocks_0_img_mod_lin.lora_down.weight", "FLUX.1"),
            ("lora_unet_single_blocks_37_modulation_lin.lora_up.weight", "FLUX.1"), ("transformer.single_transformer_blocks.3.attn.to_q.lora_A.weight", "FLUX.1"),
            ("transformer.single_transformer_blocks.3.proj_mlp.lora_B.weight", "FLUX.1"), ("diffusion_model.double_blocks.18.txt_mlp.0.lora_A.weight", "FLUX.1"),
            ("double_blocks.0.processor.qkv_lora1.down.weight", "FLUX.1"),
            ("transformer.single_transformer_blocks.3.attn.to_qkv_mlp_proj.lora_A.weight", "FLUX.2"), ("transformer.transformer_blocks.0.ff.linear_in.lora_A.weight", "FLUX.2"),
            ("double_stream_modulation_img.lin.weight", "FLUX.2"), ("distilled_guidance_layer.layers.0.in_layer.weight", "Chroma"),
            ("diffusion_model.double_blocks.3.img_mod.linear.lora_A.weight", "Video"), ("transformer.single_transformer_blocks.39.attn.to_q.lora_A.weight", "Video"),
            ("lora_unet_double_blocks_2_img_attn_qkv.lora_down.weight", ""), ("transformer.transformer_blocks.0.attn.to_q.lora_A.weight", ""),
        ]:
            self.assertEqual(model_index.base_by_tensors([name]), wanted, name)

    def test_by_the_sides_where_the_names_fit_both(self):
        """[MODEL-142] A LoRA of a few blocks alone: the sides of its layers are FLUX.1's or they are not."""
        for name, shape, wanted in [
            ("lora_unet_single_blocks_7_linear1.lora_up.weight", [21504, 16], "FLUX.1"), ("lora_unet_single_blocks_7_linear1.lora_up.weight", [27648, 16], "FLUX.2"),
            ("diffusion_model.single_blocks.7.linear2.lora_A.weight", [16, 15360], "FLUX.1"), ("diffusion_model.single_blocks.7.linear2.lora_A.weight", [16, 12288], "FLUX.2"),
            ("diffusion_model.double_blocks.2.img_mlp.0.lora_B.weight", [12288, 4], "FLUX.1"), ("diffusion_model.double_blocks.2.img_mlp.0.lora_B.weight", [18432, 4], "FLUX.2"),
            ("lora_unet_double_blocks_2_img_attn_qkv.lora_up.weight", [9216, 16], ""), ("lora_unet_single_blocks_7_linear1.lora_up.weight", [21504], ""),
        ]:
            self.assertEqual(model_index.flux_line({name: shape}), wanted, name)

    def test_the_names_of_xlabs_are_read(self):
        """[MODEL-148] ComfyUI passed over a LoRA of XLabs that changes a part of the blocks, and said nothing."""
        for name, wanted in [
            ("double_blocks.0.processor.qkv_lora1.down.weight", "diffusion_model.double_blocks.0.img_attn.qkv.lora_down.weight"),
            ("double_blocks.18.processor.proj_lora2.up.weight", "diffusion_model.double_blocks.18.txt_attn.proj.lora_up.weight"),
            ("single_blocks.37.processor.qkv_lora.up.weight", "diffusion_model.single_blocks.37.linear1_qkv.lora_up.weight"),
            ("diffusion_model.single_blocks.3.processor.proj_lora.down.weight", "diffusion_model.single_blocks.3.linear2.lora_down.weight"),
            ("lora_unet_double_blocks_2_img_attn_qkv.lora_up.weight", "lora_unet_double_blocks_2_img_attn_qkv.lora_up.weight"),
            ("transformer.transformer_blocks.0.attn.processor.to_q_lora.down.weight", "transformer.transformer_blocks.0.attn.processor.to_q_lora.down.weight"),
        ]:
            self.assertEqual(flux1.usual_names({name: 7}), {wanted: 7}, name)


class Loader(object):
    made = []  # type: list

    def __init__(self, kind):
        self.kind = kind

    def __getattr__(self, method):
        return lambda *rest: Loader.made.append((self.kind,) + rest) or (self.kind + " model", self.kind + " clip", self.kind + " vae")


class AssembledTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.files = {"text_encoders": ["clip_l.safetensors", "t5xxl_fp8_e4m3fn_scaled.safetensors", "umt5_xxl_fp8.safetensors"], "vae": ["ae.safetensors"], "checkpoints": []}
        del Loader.made[:]
        nodes, folders, core, sd = (types.ModuleType(name) for name in ("nodes", "folder_paths", "comfy", "comfy.sd"))
        for kind in ("VAELoader", "UNETLoader", "CLIPLoader", "DualCLIPLoader", "CheckpointLoaderSimple"):
            setattr(nodes, kind, (lambda kind: lambda: Loader(kind))(kind))
        folders.get_full_path_or_raise = folders.get_full_path = lambda kind, name: os.path.join(self.folder, name)
        folders.get_folder_paths = lambda kind: [self.folder]
        sd.load_checkpoint_guess_config = lambda path, output_vae, output_clip, embedding_directory: \
            Loader.made.append(("guess", output_clip, output_vae)) or ("own model", "own clip" if output_clip else None, "own vae" if output_vae else None, None)
        sd.load_diffusion_model = lambda path: Loader.made.append(("alone",)) or "own model"
        core.sd = sd
        for patch in (mock.patch.dict(sys.modules, {"nodes": nodes, "folder_paths": folders, "comfy": core, "comfy.sd": sd}),
                      mock.patch.object(comfy, "_files", lambda kind: self.files.get(kind, []))):
            patch.start()
            self.addCleanup(patch.stop)

    def whole(self, *parts):
        write(self.folder, "all.safetensors", dict(model(before=INSIDE), **header(*parts)))
        self.files["checkpoints"] = ["all.safetensors"]
        return comfy.ComfyHost._assembled("all.safetensors", comfy.FAMILIES["flux1"])

    def test_the_model_alone(self):
        """[MODEL-143] Two encoders and the VAE beside it; Wan's umt5 is not taken for T5; what is missing is named."""
        self.assertEqual(comfy.ComfyHost._assembled("dev.safetensors", comfy.FAMILIES["flux1"]), ("UNETLoader model", "DualCLIPLoader model", "VAELoader model"))
        self.assertIn(("DualCLIPLoader", "clip_l.safetensors", "t5xxl_fp8_e4m3fn_scaled.safetensors", "flux", "default"), Loader.made)
        del self.files["text_encoders"][1]
        with self.assertRaisesRegex(RuntimeError, "needs a text encoder named t5xxl"):
            comfy.ComfyHost._assembled("dev.safetensors", comfy.FAMILIES["flux1"])
        self.files["vae"] = ["sdxl_vae.safetensors"]
        self.files["text_encoders"].append("t5xxl_fp16.safetensors")
        with self.assertRaisesRegex(RuntimeError, "needs a VAE named ae"):
            comfy.ComfyHost._assembled("dev.safetensors", comfy.FAMILIES["flux1"])

    def test_a_checkpoint_gives_what_it_has(self):
        """[MODEL-144] Whole: ComfyUI's own loader and no file beside it. With a part missing only that one is looked for."""
        self.files.update(text_encoders=[], vae=[])
        self.assertEqual(self.whole(CLIP, VAE)[0], "CheckpointLoaderSimple model")
        with self.assertRaisesRegex(RuntimeError, "needs a text encoder named clip_l"):
            self.whole(VAE)
        self.files.update(text_encoders=["clip_l.safetensors", "t5xxl_fp16.safetensors"])
        del Loader.made[:]
        self.assertEqual(self.whole(VAE), ("own model", "DualCLIPLoader model", "own vae"))
        self.assertEqual(Loader.made[0], ("guess", False, True))
        self.files.update(vae=["ae.safetensors"])
        self.assertEqual(self.whole(), ("own model", "DualCLIPLoader model", "VAELoader model"))

    def test_what_does_not_run_is_said_before_it_is_loaded(self):
        """[MODEL-145] An NF4 file and the tools, by name, and nothing is loaded."""
        host = object.__new__(comfy.ComfyHost)
        for tensors, words in ((dict(model(), **header("a.weight.quant_state.bitsandbytes__nf4")), "NF4"), (model(384), "FLUX.1 Fill"), (model(128), "Canny or Depth")):
            host._header_of = lambda name, tensors=tensors: tensors
            with self.assertRaisesRegex(RuntimeError, words):
                host._check_file("one.safetensors")
        host._header_of = lambda name: model()
        host._check_file("one.safetensors")
        self.assertEqual(Loader.made, [])


class GuidanceTest(unittest.TestCase):
    def setUp(self):
        self.works = Works(FakeHost(), tempfile.mkdtemp())

    def test_a_request_and_a_recipe_keep_it(self):
        """[GEN-123] Within its limits, left out where it is no number: the model's own then."""
        for given, wanted in ((3, 3.0), (2.55, 2.55), (99, 30.0), (0.01, 0.1)):
            self.assertEqual(self.works.clean({"guidance": given})["guidance"], wanted)
        for given in (0, -1, True, "3", None, float("nan")):
            self.assertNotIn("guidance", self.works.clean({"guidance": given}), given)
        made = recipes.clean({"kind": recipes.MARK, "name": "r", "request": {"prompt": "a", "guidance": 2.5}})
        self.assertEqual(made["request"]["guidance"], 2.5)

    def test_the_model_says_what_an_empty_field_means(self):
        """[GEN-124] Asked for, else the model's own; a model that takes none has none, whatever was asked."""
        host = object.__new__(comfy.ComfyHost)
        host.family = lambda name: {"dev": "flux1", "krea": "flux1", "schnell": "flux1schnell"}.get(name)
        host.model_defaults = lambda: {}
        for name, asked, wanted in (("dev", None, 3.5), ("dev", 2.0, 2.0), ("krea", None, 4.5), ("schnell", 2.0, None), ("sdxl", 2.0, None)):
            self.assertEqual(host.guidance_of(name, asked), wanted, (name, asked))
        for given, wanted in (({"guidance": 2.5}, 2.5), ({}, None), ({"guidance": True}, None), ({"guidance": "3"}, None)):
            host._for_pass(given)
            self.assertEqual(host._guidance, wanted, given)

    def test_it_is_written_and_read_as_forge_does(self):
        """[GEN-125] "Distilled CFG Scale" beside the CFG scale, both ways; an old file without it says nothing of it."""
        text = library.describe({"prompt": "a cat", "steps": 20, "cfg": 1.0, "guidance": 3.5, "seed": 1, "sampler": "Euler"}, (64, 64))
        self.assertIn("CFG scale: 1.0, Distilled CFG Scale: 3.5", text)
        forge = "a cat\nSteps: 20, Sampler: Euler, Schedule type: Simple, CFG scale: 1, Distilled CFG Scale: 2.5, Seed: 7, Size: 896x1152, Model: flux1-dev-bnb-nf4-v2"
        self.assertEqual(library.read_parameters(forge)["guidance"], 2.5)
        self.assertNotIn("guidance", library.read_parameters(forge.replace("Distilled CFG Scale: 2.5, ", "")))
        self.assertNotIn("guidance", library.read_parameters(forge.replace("2.5", "x")))

    def test_an_axis_of_it(self):
        """[GEN-126] X/Y/Z plot: CFG does nothing on dev, this one does. Held to the request's limits."""
        limits = {"guidance": (0.1, 30.0)}
        axis = axes.clean_axis({"kind": "guidance", "values": ["2", "3.5", "99", "x"]}, {}, lambda pick: None, limits, [])
        self.assertEqual(axis["name"], "Distilled CFG")
        self.assertEqual([one["guidance"] for one in axis["values"]], [2.0, 3.5, 30.0])

    def test_what_was_tried_on_dev_alone_is_refused_on_schnell(self):
        """[GEN-129] Skip-layer guidance burned the colours of schnell, and `Fit what is around` left every seam."""
        model, wanted = types.SimpleNamespace(single_blocks=[0] * 38), sampling.clean({"slg": True})["slg"]
        self.assertEqual(sampling.slg_blocks(model, "flux1", wanted), ("single_block", [3, 4, 5]))
        with self.assertRaisesRegex(RuntimeError, "FLUX.1 dev, "):
            sampling.slg_blocks(model, "flux1schnell", wanted)
        self.assertIn("flux1", around.TURNS)
        self.assertNotIn("flux1schnell", around.TURNS)


if __name__ == "__main__":
    unittest.main()
