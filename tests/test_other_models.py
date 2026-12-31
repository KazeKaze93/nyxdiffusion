"""Picture models ComfyUI's core knows and no family here does (nyxdiffusion.others): told by their headers, put
together with the parts the core says, refused in words when a part is missing or does not fit."""
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import types
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, others, what_model  # noqa: E402

CORE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "Engine", "comfyui")
LUMINA = {"cap_embedder.1.weight": [2304, 2304], "noise_refiner.0.attention.k_norm.weight": [96], "layers.0.feed_forward.w1.weight": [9216, 2304]}
SD3 = {"model.diffusion_model.joint_blocks.0.context_block.attn.qkv.weight": [4608, 1536], "model.diffusion_model.context_embedder.weight": [1536, 4096],
       "text_encoders.clip_l.x": [1], "first_stage_model.x": [1]}


class Folder(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)

    def file(self, name, tensors, size=0):
        header = json.dumps(dict((key, {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}) for key, shape in tensors.items())).encode("utf-8")
        path = os.path.join(self.folder, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as out:
            out.write(struct.pack("<Q", len(header)) + header + b"\0" * size)
        return path


class PartsTest(Folder):
    """[MODEL-197] What the header says without the core: the width of the words, the VAE, careful values, whose file it is."""

    def test_the_width_of_the_words_and_an_encoder_that_gives_it(self):
        about = {"widths": others.widths(dict((name, {"shape": shape}) for name, shape in LUMINA.items()))}
        self.assertEqual(about["widths"], [2304])  # the blocks' own tensors are not asked
        fits, not_fit, silent = (self.file(name, tensors) for name, tensors in (
            ("a.safetensors", {"model.embed_tokens.weight": [256000, 2304]}), ("b.safetensors", {"model.embed_tokens.weight": [262208, 2560]}), ("c.safetensors", {"x": [1]})))
        self.assertTrue(others.wide_enough(about, fits))
        self.assertFalse(others.wide_enough(about, not_fit))
        self.assertTrue(others.wide_enough(about, silent))
        self.assertTrue(others.wide_enough({"widths": []}, not_fit))  # a model that does not say it refuses nothing
        self.assertTrue(others.wide_enough({"widths": [11520]}, self.file("d.safetensors", {"embed_tokens.weight": [9, 2880]})))  # four layers side by side

    def test_the_vae_by_the_kind_of_latent(self):
        files = ["qwen_image_vae.safetensors", "flux2-vae.safetensors", "ae.safetensors", "sdxl_vae.safetensors"]
        for latent, name in (("Flux", "ae.safetensors"), ("Flux2", "flux2-vae.safetensors"), ("SDXL", "sdxl_vae.safetensors"), ("Wan21", "qwen_image_vae.safetensors"),
                             ("SD3", None), ("Unheard", None)):
            self.assertEqual(others.vae_for({"latent": latent, "pixels": False}, files), name, latent)
        self.assertEqual(others.vae_for({"latent": "ChromaRadiance", "pixels": True}, []), "pixel_space")
        self.assertEqual(others.vae_channels(self.file("v.safetensors", {"decoder.conv_in.weight": [512, 16, 3, 3]})), 16)
        self.assertEqual(others.vae_channels(self.file("w.safetensors", {"x": [1]})), 0)

    def test_careful_values_and_quick_ones_by_the_name(self):
        self.assertEqual((others.made_for("a.safetensors")["steps"], others.made_for("a.safetensors")["cfg"]), (30, 4.0))
        for name in ("m/hidream_i1_fast_fp8.safetensors", "Lens-Turbo.safetensors", "x_4step.safetensors"):
            self.assertEqual((others.made_for(name)["steps"], others.made_for(name)["cfg"]), (8, 1.0), name)
        self.assertEqual(comfy.made_for("a.safetensors", comfy.OTHER), others.made_for("a.safetensors"))

    def test_a_file_of_ours_is_never_left_to_the_core(self):
        ours = [("krea.safetensors", {"txtfusion.projector.weight": [1, 1], "blocks.0.attn.wq.weight": [1, 1]}),
                ("sdxl.safetensors", {"model.diffusion_model.input_blocks.0.0.weight": [320, 4, 3, 3]}),
                ("lora.safetensors", {"diffusion_model.a.lora_A.weight": [4, 4], "diffusion_model.a.lora_B.weight": [4, 4]})]
        for name, tensors in ours:
            self.assertFalse(others.ours_not(name, self.file(name, tensors)), name)
        self.assertTrue(others.ours_not("lumina.safetensors", self.file("lumina.safetensors", LUMINA)))
        self.assertFalse(others.ours_not("none.safetensors", os.path.join(self.folder, "none.safetensors")))  # gone, or not to be read
        self.assertTrue(what_model.known("m.gguf", LUMINA))


class HostTest(Folder):
    """[MODEL-198] Offered, drawn with, and refused in words."""

    def host(self, told, encoders=(), chosen=None):
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._parts_loaded, host._loaded, host._checkpoint = None, None, ""
        host._gguf = types.SimpleNamespace(installed=lambda: False)
        host.parts_chosen = lambda: chosen or {}
        for folder in ("checkpoints", "diffusion_models", "text_encoders", "vae", "embeddings"):
            os.makedirs(os.path.join(self.folder, folder), exist_ok=True)
        paths = types.SimpleNamespace(get_filename_list=lambda kind: sorted(os.listdir(os.path.join(self.folder, kind))),
                                      get_full_path=lambda kind, name: next((path for path in [os.path.join(self.folder, kind, name)] if os.path.exists(path)), None),
                                      get_folder_paths=lambda kind: [os.path.join(self.folder, kind)])
        paths.get_full_path_or_raise = paths.get_full_path
        loaded = []
        sd = types.SimpleNamespace(load_clip=lambda ckpt_paths, embedding_directory, clip_type: loaded.append(("clip", [os.path.basename(one) for one in ckpt_paths], clip_type)) or "clip",
                                   load_diffusion_model=lambda path: loaded.append(("model", os.path.basename(path))) or "model",
                                   load_checkpoint_guess_config=lambda path, output_vae, output_clip, embedding_directory: loaded.append(("whole", output_vae, output_clip)) or ("model", "own clip" if output_clip else None, "own vae" if output_vae else None),
                                   CLIPType={"LUMINA2": "as lumina", "STABLE_DIFFUSION": "plain"})
        nodes = types.SimpleNamespace(VAELoader=lambda: types.SimpleNamespace(load_vae=lambda name: loaded.append(("vae", name)) or ("vae",)))
        for patch in (unittest.mock.patch.dict(sys.modules, {"folder_paths": paths, "nodes": nodes, "comfy": types.SimpleNamespace(sd=sd), "comfy.sd": sd}),
                      unittest.mock.patch.object(others, "told", lambda path, header=None: told.get(os.path.basename(path))),
                      unittest.mock.patch.object(others, "encoders_for", lambda about, files: (list(encoders), "LUMINA2") if encoders else ([], "")),
                      unittest.mock.patch.object(others, "type_of", lambda reader, files: "")):
            patch.start()
            self.addCleanup(patch.stop)
        comfy.ComfyHost._told_once.clear()
        return host, loaded

    ABOUT = {"called": "Lumina2", "what": "", "reader": "lumina2", "latent": "Flux", "widths": [2304], "channels": 16, "pixels": False}

    def test_offered_beside_ours_and_the_rest_named_as_what_it_is(self):
        self.file("diffusion_models/lumina_2.safetensors", LUMINA)
        self.file("diffusion_models/krea.safetensors", {"txtfusion.projector.weight": [1, 1], "blocks.0.attn.wq.weight": [1, 1]})
        self.file("diffusion_models/hidream_e1.safetensors", {"caption_projection.0.linear.weight": [2560, 4096]})
        self.file("diffusion_models/odd.safetensors", {"nobody.knows": [1, 1]})
        self.file("vae/ae.safetensors", {})
        host, _ = self.host({"lumina_2.safetensors": self.ABOUT, "hidream_e1.safetensors": dict(self.ABOUT, called="HiDream", what="a model that edits a picture")}, ["gemma.safetensors"])
        self.assertEqual(host.models(), ["krea.safetensors", "lumina_2.safetensors"])
        self.assertEqual([host.family(name) for name in ("krea.safetensors", "lumina_2.safetensors", "hidream_e1.safetensors", "odd.safetensors", None)],
                         ["krea2", comfy.OTHER, None, None, None])
        self.assertEqual(host.other_models(), {
            "lumina_2.safetensors": {"called": "Lumina2", "what": "", "encoders": ["gemma.safetensors"], "vae": "ae.safetensors", "inside": []},
            "hidream_e1.safetensors": {"called": "HiDream", "what": "a model that edits a picture"}})
        self.assertEqual(host.model_defaults()["lumina_2.safetensors"]["family"], comfy.OTHER)

    def test_the_table_of_our_families_is_not_asked_for_it(self):
        """The first real picture stopped at `KeyError: other`: the pass looked its schedule up in the table."""
        self.assertEqual([comfy.own_schedule(family) for family in (comfy.OTHER, None, "", "zimage", "flux2klein")], ["", "", "", "", "flux2"])
        with open(comfy.__file__, encoding="utf-8") as file:
            asked = [line.strip() for line in file if re.search(r"(?<![.\w])FAMILIES\[family\]", line)]
        self.assertEqual(len(asked), 3, asked)  # told of a file of ours, and the values of a family, OTHER answered before

    def test_put_together_with_what_was_found_or_chosen(self):
        self.file("diffusion_models/lumina_2.safetensors", LUMINA)
        for name in ("ae", "mine"):
            self.file("vae/%s.safetensors" % name, {"decoder.conv_in.weight": [512, 16, 3, 3]})
        for name in ("gemma", "gemma_mine"):
            self.file("text_encoders/%s.safetensors" % name, {"model.embed_tokens.weight": [1, 2304]})
        host, loaded = self.host({"lumina_2.safetensors": self.ABOUT}, ["gemma.safetensors"])
        self.assertEqual(host._assembled_other("lumina_2.safetensors"), ("model", "clip", "vae"))
        self.assertEqual(loaded, [("clip", ["gemma.safetensors"], "as lumina"), ("vae", "ae.safetensors"), ("model", "lumina_2.safetensors")])
        del loaded[:]
        host.parts_chosen = lambda: {"lumina_2.safetensors": {"encoders": ["gemma_mine.safetensors", "gone.safetensors"], "vae": "mine.safetensors"}}
        host._assembled_other("lumina_2.safetensors")
        self.assertEqual(loaded[:2], [("clip", ["gemma_mine.safetensors"], "plain"), ("vae", "mine.safetensors")])

    def test_what_is_in_a_checkpoint_is_used_and_what_is_chosen_goes_before_it(self):
        self.file("checkpoints/sd35.safetensors", SD3)
        self.file("vae/mine.safetensors", {"decoder.conv_in.weight": [512, 16, 3, 3]})
        host, loaded = self.host({"sd35.safetensors": dict(self.ABOUT, called="SD3", latent="SD3")})
        self.assertEqual(host._assembled_other("sd35.safetensors"), ("model", "own clip", "own vae"))
        self.assertEqual(loaded, [("whole", True, True)])
        host.parts_chosen = lambda: {"sd35.safetensors": {"vae": "mine.safetensors"}}
        self.assertEqual(host._assembled_other("sd35.safetensors"), ("model", "own clip", "vae"))

    def test_a_part_that_is_missing_or_does_not_fit_is_named_before_anything_is_loaded(self):
        self.file("diffusion_models/lumina_2.safetensors", LUMINA)
        self.file("text_encoders/other.safetensors", {"model.embed_tokens.weight": [1, 2560]})
        host, loaded = self.host({"lumina_2.safetensors": self.ABOUT})
        with self.assertRaisesRegex(RuntimeError, 'No text encoder for lumina_2.safetensors was found.*"lumina2"'):
            host._assembled_other("lumina_2.safetensors")
        host.parts_chosen = lambda: {"lumina_2.safetensors": {"encoders": ["other.safetensors"]}}
        with self.assertRaisesRegex(RuntimeError, "The text encoder other.safetensors does not fit the model"):
            host._assembled_other("lumina_2.safetensors")
        self.assertEqual(loaded, [])
        self.file("text_encoders/gemma.safetensors", {"model.embed_tokens.weight": [1, 2304]})
        host.parts_chosen = lambda: {"lumina_2.safetensors": {"encoders": ["gemma.safetensors"]}}
        with self.assertRaisesRegex(RuntimeError, 'No VAE for lumina_2.safetensors was found.*"Flux"'):
            host._assembled_other("lumina_2.safetensors")
        self.file("vae/ae.safetensors", {"decoder.conv_in.weight": [512, 4, 3, 3]})
        with self.assertRaisesRegex(RuntimeError, "VAE ae.safetensors does not fit.*4 channels, the model's 16"):
            host._assembled_other("lumina_2.safetensors")
        self.assertEqual(loaded, [])

    def test_an_error_of_sizes_names_the_parts_and_any_other_is_left_as_it_is(self):
        self.file("diffusion_models/lumina_2.safetensors", LUMINA)
        self.file("vae/ae.safetensors", {})
        host, _ = self.host({"lumina_2.safetensors": self.ABOUT}, ["gemma.safetensors"])
        host._checkpoint = "lumina_2.safetensors"
        with self.assertRaisesRegex(RuntimeError, r"text encoder gemma.safetensors and the VAE ae.safetensors.*\(ComfyUI: mat1 and mat2 shapes cannot be multiplied\)"):
            host._say_parts(RuntimeError("mat1 and mat2 shapes cannot be multiplied\nmore"))
        self.assertIsNone(host._say_parts(RuntimeError("the disk is full")))
        host._checkpoint = "gone.safetensors"
        self.assertIsNone(host._say_parts(RuntimeError("shape")))
        self.assertIsNone(comfy.ComfyHost.__new__(comfy.ComfyHost)._say_parts(RuntimeError("shape")))  # before any model was loaded

    def test_every_tool_that_repaints_refuses_it_before_loading(self):
        """[MODEL-210] Only Repaint did: Anatomy went on to load it."""
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._checkpoint_for = lambda wanted: "lumina_2.safetensors"
        host.family = lambda name: comfy.OTHER
        host._conditioning = lambda *_: self.fail("it was loaded")
        with self.assertRaisesRegex(RuntimeError, "lumina_2.safetensors was not tried"):
            host._masked(None, None, "a", "", 0.5, 1, {}, 1024, 64)


@unittest.skipUnless(os.path.isdir(CORE), "ComfyUI's core is not here")
class CoreTest(Folder):
    """[MODEL-199] What the core itself says of a header: the model, its text encoder's module, its latent. In a process of
    its own: the core reads the command line and keeps the card."""

    def test_a_lora_by_the_names_of_diffusers_and_one_with_nothing_for_the_model(self):
        """The first LoRA tried on Lumina 2 changed no pixel: diffusers says `attn` where the core says `attention`."""
        known = {"transformer.layers.0.attention.to_q": "q", "transformer.layers.0.attn.out": "o", "lora_unet_blocks_0": "b"}
        state = {"transformer.layers.0.attn.to_q.lora_A.weight": 1, "transformer.layers.0.attn.out.lora_A.weight": 2, "lora_unet_blocks_0.alpha": 3, "transformer.x.attn.to_q.lora_A.weight": 4}
        self.assertEqual(others.lora_names_for(state, known), {"transformer.layers.0.attention.to_q.lora_A.weight": 1, "transformer.layers.0.attn.out.lora_A.weight": 2,
                                                               "lora_unet_blocks_0.alpha": 3, "transformer.x.attn.to_q.lora_A.weight": 4})
        self.assertTrue(others.changes_something(state, known))
        self.assertFalse(others.changes_something({"transformer.x.attn.to_q.lora_A.weight": 4}, known))
        self.assertFalse(others.changes_something({}, known))

    def test_the_three_layers_of_attention_are_joined_into_the_one_of_the_model(self):
        """Keys and values narrower than the queries, as Lumina 2's are: ComfyUI's own map cut them out of the wrong rows."""
        import torch
        wide = {"q": 6, "k": 2, "v": 2}
        parts = dict((one, (torch.randn(4, 6), torch.randn(rows, 4))) for one, rows in wide.items())
        state = {"transformer.layers.0.attn.to_k.alpha": torch.tensor(2.0), "transformer.layers.1.attn.to_q.lora_A.weight": torch.ones(4, 6)}
        for one, (down, up) in parts.items():
            state["transformer.layers.0.attn.to_%s.lora_A.weight" % one], state["transformer.layers.0.attn.to_%s.lora_B.weight" % one] = down, up
        made = others.lora_names_for(state, {"diffusion_model.layers.0.attention.qkv": "qkv", "diffusion_model.layers.1.attention.qkv": "qkv"})
        self.assertEqual(sorted(made), ["diffusion_model.layers.0.attention.qkv.lora_A.weight", "diffusion_model.layers.0.attention.qkv.lora_B.weight",
                                        "transformer.layers.1.attn.to_q.lora_A.weight"])  # one without its other two stays as it is
        added = made["diffusion_model.layers.0.attention.qkv.lora_B.weight"] @ made["diffusion_model.layers.0.attention.qkv.lora_A.weight"]
        asked = torch.cat([parts["q"][1] @ parts["q"][0], parts["k"][1] @ parts["k"][0] * 0.5, parts["v"][1] @ parts["v"][0]])
        self.assertTrue(torch.allclose(added, asked, atol=1e-5))

    def test_a_lora_that_changes_nothing_is_refused_with_such_a_model_alone(self):
        core = types.SimpleNamespace(model_lora_keys_unet=lambda model, keys: {"diffusion_model.a": "a"})
        utils = types.SimpleNamespace(load_torch_file=lambda path, safe_load=True: {"diffusion_model.z.lora_A.weight": 1})
        convert = types.SimpleNamespace(convert_lora=lambda state: state)
        whole = types.SimpleNamespace(lora=core, utils=utils, lora_convert=convert)
        paths = types.SimpleNamespace(get_full_path_or_raise=lambda kind, name: name)
        with unittest.mock.patch.dict(sys.modules, {"comfy": whole, "comfy.lora": core, "comfy.utils": utils, "comfy.lora_convert": convert, "folder_paths": paths}):
            ours, other = (types.SimpleNamespace(model=None, model_options=options) for options in ({}, {comfy.OTHER_MARK: True}))
            self.assertEqual(len(comfy.ComfyHost._lora_parts("odd.safetensors", ours, None)), 1)
            with self.assertRaisesRegex(RuntimeError, "The LoRA odd has no layer of this model"):
                comfy.ComfyHost._lora_parts("odd.safetensors", other, None)

    def test_asked_of_the_core(self):
        import subprocess

        lumina = dict(LUMINA, **{"layers.%d.attention.k_norm.weight" % number: [96] for number in range(26)})
        lumina.update({"x_embedder.weight": [2304, 64], "layers.0.attention.qkv.weight": [5520, 2304]})
        model = self.file("lumina_2.safetensors", lumina)
        gemma = self.file("gemma.safetensors", {"model.layers.0.post_feedforward_layernorm.weight": [2304], "model.embed_tokens.weight": [256000, 2304],
                                               "model.layers.0.self_attn.k_proj.weight": [1024, 2304], "model.norm.weight": [2304]})
        clip = self.file("clip_l.safetensors", {"text_model.encoder.layers.0.mlp.fc1.weight": [3072, 768], "text_model.embeddings.token_embedding.weight": [49408, 768]})
        code = ("import sys, json; sys.argv = sys.argv[:1] + ['--cpu']; sys.path[:0] = [%r, %r]\n"
                "import comfy.options; comfy.options.enable_args_parsing()\n"  # or --cpu is not read
                "from nyxdiffusion import others\n"
                "about = others.told(%r); print('SAID' + json.dumps([about, others.encoders_for(about, [('clip_l', %r), ('gemma', %r)]), others.told(%r)]))"
                % (CORE, os.path.dirname(os.path.dirname(os.path.abspath(__file__))), model, clip, gemma, self.file("odd.safetensors", {"nobody.knows": [1, 1]})))
        done = subprocess.run([sys.executable, "-c", code], stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=300)
        said = [line[4:] for line in done.stdout.splitlines() if line.startswith("SAID")]
        self.assertTrue(said, done.stderr[-2000:])
        about, encoders, odd = json.loads(said[0])
        self.assertEqual((about["called"], about["what"], about["reader"], about["latent"], about["widths"]), ("Lumina2", "", "lumina2", "Flux", [2304]))
        self.assertEqual(encoders, [["gemma"], "LUMINA2"])
        self.assertIsNone(odd)


if __name__ == "__main__":
    unittest.main()
