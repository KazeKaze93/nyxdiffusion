"""ControlNet for the models of families of their own: which file is for which model, what it follows, how it is put on."""
import json
import os
import shutil
import struct
import sys
import tempfile
import types
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import controls, model_index  # noqa: E402

FLUX = {"context_embedder.weight": [3072, 4096], "controlnet_x_embedder.weight": [3072, 64], "controlnet_blocks.0.weight": [3072, 3072]}
QWEN = {"txt_norm.weight": [3584], "img_in.weight": [3072, 64], "controlnet_x_embedder.weight": [3072, 64], "controlnet_blocks.0.weight": [3072, 3072]}
Z = {"control_all_x_embedder.2-1.weight": [3840, 132], "control_layers.0.after_proj.weight": [3840, 3840]}
H3 = {"control_proj_in.weight": [5376, 196], "control_blocks.0.attn.qkv_proj.weight": [16128, 5376]}
SDXL = {"input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight": [640, 2048]}


class Folder(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)

    def file(self, name, tensors):
        header = json.dumps(dict((key, {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}) for key, shape in tensors.items())).encode("utf-8")
        path = os.path.join(self.folder, name)
        with open(path, "wb") as out:
            out.write(struct.pack("<Q", len(header)) + header)
        return path


class ToldTest(Folder):
    """[CN-014] A ControlNet file told by its header, with the kinds of guide its maker names."""

    def told(self, name, tensors):
        return model_index.control_family(self.file(name, tensors))

    def test_each_family_and_the_way_its_files_go_on(self):
        for name, tensors, base, way in (
                ("diffusion_pytorch_model.safetensors", FLUX, "FLUX.1", "net"), ("canny.safetensors", QWEN, "Qwen-Image", "net"),
                ("fun.safetensors", {"control_img_in.weight": [3072, 132]}, "Qwen-Image", "net"),
                ("canny_diffsynth.safetensors", {"img_in.weight": [3072, 64], "controlnet_blocks.0.y_rms.weight": [3072]}, "Qwen-Image", "patch"),
                ("fun21.safetensors", {"control_img_in.weight": [4096, 129]}, "Qwen-Image 2.1", "patch"),
                ("z.safetensors", Z, "Z-Image", "patch"), ("h3.safetensors", H3, "MiniMax H3 Image", "patch"),
                ("any.safetensors", {"lllite_conditioning1.conv1.weight": [32, 3, 4, 4]}, "Anima", "patch"),
                ("xlabs-canny.safetensors", {"input_hint_block.0.weight": [16, 3, 3, 3], "double_blocks.0.img_attn.qkv.weight": [9216, 3072]}, "FLUX.1", "net")):
            made = self.told(name, tensors)
            self.assertEqual((made["base"], made["way"]), (base, way), name)

    def test_the_kinds_are_those_the_maker_names_and_a_name_narrows_them(self):
        kinds = lambda name, tensors: self.told(name, tensors)["types"]
        self.assertEqual(kinds("diffusion_pytorch_model.safetensors", FLUX), ("pose", "edges", "softedge", "depth", "recolor"))
        self.assertEqual(kinds("flux-canny.safetensors", FLUX), ("edges",))
        # The first unions of FLUX.1 have numbered modes: a tile, no soft edges.
        self.assertEqual(kinds("union.safetensors", dict(FLUX, **{"controlnet_mode_embedder.weight": [10, 3072]})), ("pose", "edges", "depth", "tile", "recolor"))
        self.assertNotIn("scribble", kinds("Z-Union-2.1-8steps.safetensors", Z))
        self.assertIn("scribble", kinds("Z-Union-2.1-lite-2601-8steps.safetensors", Z))
        self.assertNotIn("recolor", kinds("Z-Union-2.1-lite-2601-8steps.safetensors", Z))
        self.assertIn("recolor", kinds("Z-Union-2.1-2602-8steps.safetensors", Z))
        self.assertEqual(kinds("Z-Image-Turbo-Fun-Controlnet-Tile-2.1-8steps.safetensors", Z), ("tile",))
        self.assertNotIn("scribble", kinds("h3.safetensors", H3))
        self.assertIn("scribble", kinds("h3.safetensors", dict(H3, **{"control_blocks.9.after_proj.weight": [5376, 5376]})))
        self.assertEqual(kinds("anima-lllite-depth-1.safetensors", {"lllite_conditioning1.conv1.weight": [32, 3, 4, 4]}), ("depth",))

    def test_a_file_that_only_fills_a_spot_follows_nothing(self):
        for name, tensors in (("anima-lllite-inpainting-v2.safetensors", {"lllite_conditioning1.conv1.weight": [32, 4, 4, 4]}),
                              ("InstantX-Inpainting.safetensors", dict(QWEN, **{"controlnet_x_embedder.weight": [3072, 68]})),
                              ("flux-inpaint.safetensors", dict(FLUX, **{"controlnet_x_embedder.weight": [3072, 68]})),
                              ("qwen_inpaint_diffsynth.safetensors", {"img_in.weight": [3072, 68], "controlnet_blocks.0.y_rms.weight": [3072]})):
            self.assertEqual(self.told(name, tensors)["types"], (), name)

    def test_what_is_not_one_is_not_told_as_one(self):
        self.assertEqual(self.told("sdxl.safetensors", SDXL), {})
        self.assertEqual(self.told("lora.safetensors", {"lora_unet_blocks_0.lora_down.weight": [16, 3072]}), {})
        self.assertEqual(self.told("empty.safetensors", {}), {})
        self.assertEqual(self.told("odd.safetensors", {"control_img_in.weight": []}), {})
        self.assertEqual(model_index.control_family(os.path.join(self.folder, "none.safetensors")), {})
        # FLUX.2 dev's own: a name for it, and nothing it is offered for.
        self.assertEqual(self.told("f2.safetensors", {"control_img_in.weight": [6144, 260]}), {"base": "FLUX.2 dev", "way": "", "types": ()})


try:
    import torch  # before sys.modules is played with: read again, it breaks
except ImportError:
    torch = None


@unittest.skipIf(torch is None, "needs torch")
class HostTest(Folder):
    """[CN-015] The files of three folders, offered by what is in them, and put on in their own way."""

    def host(self, family="zimage"):
        from nyxdiffusion import comfy
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._checkpoint, host._net, host._patch = "z.safetensors", None, None
        host.family = lambda name: family
        for folder, name, tensors in (("controlnet", "union-sdxl.safetensors", SDXL), ("controlnet", "z-union-2602.safetensors", Z),
                                      ("model_patches", "h3.safetensors", H3), ("model_patches", "talk.safetensors", {"audio_proj.proj1.weight": [1, 1]}),
                                      ("controlnet", "diffusion_pytorch_model.safetensors", FLUX),
                                      ("loras", "moss_image_sft_canny_control_lora.safetensors", {}), ("loras", "moss_image_style.safetensors", {})):
            os.makedirs(os.path.join(self.folder, folder), exist_ok=True)
            self.file(os.path.join(folder, name), tensors)
        paths = types.SimpleNamespace(get_filename_list=lambda kind: sorted(os.listdir(os.path.join(self.folder, kind))),
                                      get_full_path=lambda kind, name: next((path for path in [os.path.join(self.folder, kind, name)] if os.path.exists(path)), None))
        paths.get_full_path_or_raise = paths.get_full_path
        patched = unittest.mock.patch.dict(sys.modules, {"folder_paths": paths, "nodes": unittest.mock.MagicMock()})
        patched.start()
        self.addCleanup(patched.stop)
        return host, paths

    def test_offered_by_what_is_in_them_with_what_they_cannot_do(self):
        host, _ = self.host()
        self.assertEqual(host.control_bases(), {"union-sdxl.safetensors": "SDXL", "z-union-2602.safetensors": "Z-Image", "h3.safetensors": "MiniMax H3 Image",
                                                "diffusion_pytorch_model.safetensors": "FLUX.1", "moss_image_sft_canny_control_lora.safetensors": "MOSS-Image"})
        offered = dict((kind, has["models"]) for kind, has in host.control_types().items())
        self.assertEqual(offered["lines"], ["union-sdxl.safetensors"])  # a union file of a family is not offered for what it was not taught
        self.assertIn("diffusion_pytorch_model.safetensors", offered["pose"])  # its name says nothing at all
        self.assertIn("moss_image_sft_canny_control_lora.safetensors", offered["edges"])
        self.assertNotIn("moss_image_sft_canny_control_lora.safetensors", offered["depth"])
        self.assertNotIn("talk.safetensors", [name for models in offered.values() for name in models])
        self.assertEqual(host.control_without(), {"h3.safetensors": ["mask"], "moss_image_sft_canny_control_lora.safetensors": ["mask", "steps"]})

    def unit(self, model, **more):
        return dict({"model": model, "type": "edges", "mode": "balanced", "preprocessor": "none", "image": Image.new("RGB", (32, 32)),
                     "weight": 1.0, "start": 0.0, "end": 1.0}, **more)

    def test_a_file_of_another_family_and_a_family_with_none_are_refused_in_words(self):
        host, _ = self.host()
        with self.assertRaisesRegex(RuntimeError, r"diffusion_pytorch_model\.safetensors is made for FLUX\.1, and the checkpoint is Z-Image"):
            host._controlled("model", [], [], None, [self.unit("diffusion_pytorch_model.safetensors")], 32, 32)
        with self.assertRaisesRegex(RuntimeError, r"h3\.safetensors is made for MiniMax H3 Image"):
            host._controlled("model", [], [], None, [self.unit("h3.safetensors")], 32, 32)
        with self.assertRaisesRegex(RuntimeError, "is not one for Z-Image"):
            host._controlled("model", [], [], None, [self.unit("gone.safetensors")], 32, 32)
        for family in ("chroma", "flux2klein", "flux3klein", "krea2", "mingimage"):
            host.family = lambda name: family
            with self.assertRaisesRegex(RuntimeError, "none was published for them"):
                host._controlled("model", [], [], None, [self.unit("z-union-2602.safetensors")], 32, 32)
            self.assertEqual(host._controlled("model", "p", "n", None, [], 32, 32), ("model", "p", "n"))

    def test_a_patch_goes_on_the_model_and_a_mask_it_cannot_take_is_said(self):
        host, _ = self.host()
        asked = []
        host._patched_by = lambda model, vae, unit, about, hint, width, height: asked.append((about["folder"], tuple(hint.shape))) or model + "+"
        self.assertEqual(host._controlled("model", "p", "n", None, [self.unit("z-union-2602.safetensors")] * 2, 32, 48), ("model++", "p", "n"))
        self.assertEqual(asked, [("controlnet", (1, 48, 32, 3))] * 2)
        host.family = lambda name: "h3image"
        with self.assertRaisesRegex(RuntimeError, "acts on the whole picture"):
            host._controlled("model", "p", "n", None, [self.unit("h3.safetensors", mask_image=Image.new("L", (32, 32)))], 32, 32)

    def test_where_a_new_unit_starts_is_within_the_limits(self):
        for base, start in controls.STARTS.items():
            self.assertIn(base, controls.FAMILY_BASES.values())
            for key, value in start.items():
                self.assertTrue(controls.LIMITS[key][0] <= value <= controls.LIMITS[key][1], (base, key))
                self.assertNotEqual(value, controls.DEFAULTS[key])

    def test_lines_are_given_dark_to_the_file_taught_so(self):
        host, _ = self.host("anima")
        for name in ("anima-lllite-lineart-1.safetensors", "anima-lllite-any-test-like-v2.safetensors"):
            self.file(os.path.join("model_patches", name), {"lllite_conditioning1.conv1.weight": [32, 3, 4, 4]})
        seen = []
        host._patched_by = lambda model, vae, unit, about, hint, width, height: seen.append(float(hint.mean())) or model
        host._preprocessed = lambda name, card, resolution, settings: Image.new("RGB", card.size)  # what a reader draws on: black
        for name in ("anima-lllite-lineart-1.safetensors", "anima-lllite-any-test-like-v2.safetensors"):
            host._controlled("model", "p", "n", None, [self.unit(name, type="lines", preprocessor="Canny", resolution=0)], 32, 32)
        host._controlled("model", "p", "n", None, [self.unit("anima-lllite-lineart-1.safetensors", type="lines")], 32, 32)
        self.assertEqual(seen, [1.0, 0.0, 0.0])  # a finished map of one's own goes in as it is

    def test_a_patch_is_read_from_the_folder_it_lies_in(self):
        host, paths = self.host()
        usual = paths.get_full_path_or_raise
        read = []

        class Loader(object):
            def load_model_patch(self, name):
                read.append(paths.get_full_path_or_raise("model_patches", name))
                if "bad" in name:
                    raise ValueError(name)
                told.append(utils.load_torch_file(name, return_metadata=True))
                return (name,)

        def load(name, return_metadata=False):
            return {"a.weight": 1}, dict({"_quantization_metadata": "{}"} if "w4a8" in name else {}, format="pt")

        told = []
        utils = types.SimpleNamespace(load_torch_file=load, convert_old_quants=lambda state, prefix, metadata: (dict(state, **{"a.comfy_quant": 2}), metadata))
        comfy_ = types.SimpleNamespace(utils=utils)
        with unittest.mock.patch.dict(sys.modules, {"comfy": comfy_, "comfy.utils": utils, "comfy_extras": types.ModuleType("comfy_extras"),
                                                    "comfy_extras.nodes_model_patch": types.SimpleNamespace(ModelPatchLoader=Loader)}):
            self.assertEqual(host._control_patch("z-union-2602.safetensors", "controlnet"), "z-union-2602.safetensors")
            self.assertEqual(host._control_patch("z-union-2602.safetensors", "controlnet"), "z-union-2602.safetensors")  # kept, not read twice
            with self.assertRaises(ValueError):
                host._control_patch("bad", "controlnet")
            host._control_patch("h3-w4a8.safetensors", "model_patches")
        self.assertEqual(read[:2], [os.path.join(self.folder, "controlnet", "z-union-2602.safetensors"), None])
        # How the layers of a file were made small is told where only its metadata says it, and any other file is left as it is.
        self.assertEqual([sorted(state) for state, _ in told], [["a.weight"], ["a.comfy_quant", "a.weight"]])
        self.assertIs(utils.load_torch_file, load)
        self.assertIs(paths.get_full_path_or_raise, usual)  # put back, after an error too
        self.assertEqual(host._patch[0], "h3-w4a8.safetensors")

    def test_a_control_lora_goes_alone_and_not_with_regions(self):
        host, _ = self.host("mossimage")
        unit = self.unit("moss_image_sft_canny_control_lora.safetensors")
        with self.assertRaisesRegex(RuntimeError, "follows one picture"):
            host._controlled("model", "p", "n", None, [unit, unit], 32, 32)
        with unittest.mock.patch.dict(sys.modules, {"comfy_extras": types.ModuleType("comfy_extras"),
                                                    "comfy_extras.nodes_moss_image": types.SimpleNamespace(TextEncodeMOSSImageEdit=None)}):
            with self.assertRaisesRegex(RuntimeError, "does not go with regions"):
                host._controlled("model", "p", "n", None, [unit], 32, 32, {"regions": {"prompts": ["a", "b"]}})


@unittest.skipIf(torch is None, "needs torch")
class MaskTest(unittest.TestCase):
    """[CN-016] A mask weighs a ControlNet that adds to a transformer's tokens, not to a picture of cells."""

    def test_the_tokens_of_a_net(self):
        class Net(object):
            def control_merge(self, control, control_prev, output_dtype):
                return control

            def copy(self):
                return Net()

        mask = Image.new("L", (128, 64), 0)
        mask.paste(255, (64, 0, 128, 64))
        net = controls.masked_control(Net(), mask, 128, 64)
        made = net.control_merge({"input": [torch.ones(2, 4 * 8, 3), None], "output": [torch.ones(1, 7, 3)]}, None, None)
        rows = made["input"][0].reshape(2, 4, 8, 3)
        self.assertEqual((float(rows[:, :, :3].max()), float(rows[:, :, 5:].min())), (0.0, 1.0))
        self.assertIsNone(made["input"][1])
        self.assertEqual(float(made["output"][0].min()), 1.0)  # tokens that are no picture of this shape stay

    def test_the_tokens_of_a_patch_with_what_follows_them(self):
        class Patch(object):
            model_patch = "one"

            def __call__(self, kwargs):
                kwargs["img"][:] += 1.0
                return kwargs

            def models(self):
                return ["one"]

        other, patch = object(), Patch()
        model = types.SimpleNamespace(model_options={"transformer_options": {"patches": {"noise_refiner": [patch], "double_block": [other, patch]}}})
        mask = Image.new("L", (64, 64), 0)
        mask.paste(255, (0, 0, 64, 32))
        controls.masked_patch(model, mask, 64, 64)
        patches = model.model_options["transformer_options"]["patches"]
        self.assertIs(patches["double_block"][0], other)
        img = torch.zeros(1, 16 + 4, 2)  # 4 by 4 tokens, and padding after them
        made = patches["double_block"][1]({"img": img, "x": torch.zeros(1, 16, 8, 8)})
        self.assertEqual((float(made["img"][0, 0, 0]), float(made["img"][0, 15, 0])), (1.0, 0.0))
        self.assertEqual(patches["noise_refiner"][0].models(), ["one"])


if __name__ == "__main__":
    unittest.main()
