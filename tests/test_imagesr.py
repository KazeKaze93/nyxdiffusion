"""Kandinsky ImageSR 2.0 (nyxdiffusion.imagesr): the file told by its header, the factor and the
timestep, the tiles and their blending, and the core's transformer asked for one step a tile."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from nyxdiffusion import imagesr  # noqa: E402

try:
    import torch
except ImportError:  # the tests of the tiles need torch; the engine's Python has it
    torch = None


def header(rows=26, text=False):
    found = {"time_embed_table": {"shape": [rows, 512]},
             "visual_transformer_blocks.0.visual_modulation_table": {"shape": [rows, 15360]},
             "visual_transformer_blocks.0.xattn_bias_table": {"shape": [rows, 2560]}}
    if text:
        found["text_embeddings.in_layer.weight"] = {"shape": [2560, 3584]}
    return found


class ToldTest(unittest.TestCase):
    def test_its_header(self):
        self.assertTrue(imagesr.is_imagesr(header()))
        for other in (header(rows=25), header(text=True), {}, {"time_embed_table": {"shape": [26, 512]}},
                      dict(header(), time_embed_table={"shape": [26]}), dict(header(), time_embed_table="odd"),
                      dict(header(), **{"visual_transformer_blocks.0.xattn_bias_table": {"shape": [20, 2560]}}),
                      dict(header(), **{"visual_transformer_blocks.0.visual_modulation_table": {"shape": [20, 15360]}})):
            self.assertFalse(imagesr.is_imagesr(other), other)

    def test_the_factor_and_the_timestep(self):
        self.assertEqual([imagesr.factor_for(scale) for scale in (1.0, 1.5, 2.0, 2.01, 3, 4, 6)], [2, 2, 2, 4, 4, 4, 4])
        self.assertEqual((imagesr.timestep_for(2), imagesr.timestep_for(4), imagesr.timestep_for(1)), (0.15, 0.244, 0.05))
        self.assertEqual((imagesr.timestep_for(4, 0), imagesr.timestep_for(4, 8), imagesr.timestep_for(4, 99), imagesr.timestep_for(2, -3)),
                         (0.17, 0.38, 0.38, 0.07))
        # Every calibrated timestep has a table.
        for values in imagesr.CREATIVITY.values():
            for value in values:
                self.assertIn(value, imagesr.BAKED)

    def test_where_the_tiles_start(self):
        self.assertEqual(imagesr.positions(200, 256, 192), [0])
        self.assertEqual(imagesr.positions(256, 256, 192), [0])
        self.assertEqual(imagesr.positions(300, 256, 192), [0, 44])
        self.assertEqual(imagesr.positions(640, 256, 192), [0, 192, 384])
        self.assertEqual(imagesr.positions(448, 256, 192), [0, 192])
        self.assertEqual(imagesr.positions(449, 256, 192), [0, 192, 193])


@unittest.skipIf(torch is None, "torch is not installed")
class TilesTest(unittest.TestCase):
    def test_the_window_is_flat_on_the_pictures_edges(self):
        inner = imagesr.window(8, False, False, False, False)
        self.assertEqual(float(inner[0, 0]), 0.0)
        self.assertAlmostEqual(float(inner[4, 4]), 1.0)
        corner = imagesr.window(8, True, False, True, False)
        self.assertEqual((float(corner[0, 0]), float(corner[3, 3])), (1.0, 1.0))
        self.assertLess(float(corner[7, 7]), 0.2)
        whole = imagesr.window(8, True, True, True, True)
        self.assertTrue(bool((whole == 1.0).all()))

    def run_through(self, image, width, height, factor, flow=None):
        from PIL import Image  # noqa: F401

        seen = {"tiles": 0, "t": [], "said": []}

        def encode(pixels):
            seen["tiles"] += 1
            self.assertEqual(tuple(pixels.shape), (1, 3, imagesr.TILE, imagesr.TILE))
            return pixels[:, :1].repeat(1, 16, 1, 1) / imagesr.SCALE

        def decode(latent):
            return (latent[:, :3] * imagesr.SCALE).clamp(0, 1)

        def answer(latent, t):
            seen["t"].append(t)
            return torch.zeros_like(latent) if flow is None else flow(latent)

        out = imagesr.enlarge(image, width, height, answer, encode, decode, factor, say=lambda done, total: seen["said"].append((done, total)))
        return out, seen

    def test_a_grey_picture_stays_grey_through_tiles(self):
        from PIL import Image

        image = Image.new("RGB", (300, 260), (128, 128, 128))
        out, seen = self.run_through(image, 1200, 1040, 4)
        self.assertEqual(out.size, (1200, 1040))
        # Tiles of 256 every 192: two by two.
        self.assertEqual((seen["tiles"], seen["said"][-1], set(seen["t"])), (4, (4, 4), {0.244}))
        for point in ((0, 0), (600, 520), (1199, 1039), (800, 300)):
            self.assertEqual(out.getpixel(point), (128, 128, 128), point)

    def test_a_small_picture_is_padded_and_cut_back(self):
        from PIL import Image

        image = Image.new("RGB", (100, 60), (40, 40, 40))
        out, seen = self.run_through(image, 200, 120, 2)
        self.assertEqual((out.size, seen["tiles"], set(seen["t"])), ((200, 120), 1, {0.15}))
        self.assertEqual(out.getpixel((199, 119)), (40, 40, 40))
        # Another size asked than the factor gives: resized.
        out, _ = self.run_through(image, 150, 90, 2)
        self.assertEqual(out.size, (150, 90))

    def test_the_flow_is_taken_off_the_latent_times_t(self):
        from PIL import Image

        image = Image.new("RGB", (64, 64), (100, 100, 100))
        # A flow of -1 everywhere raises the latent by t (the fake VAE's latent is the picture).
        out, _ = self.run_through(image, 128, 128, 2, flow=lambda latent: -torch.ones_like(latent))
        expected = round((100 / 255.0 + 0.15) * 255)
        self.assertEqual(out.getpixel((64, 64))[0], expected)


class ListedTest(unittest.TestCase):
    """The ComfyUI host offers the file as an upscaler when FLUX.1's VAE is there too."""

    def test_offered_beside_the_vae(self):
        import types

        from nyxdiffusion import comfy

        files = {"diffusion_models": ["k-sr.safetensors", "flux.safetensors", "Another SR.safetensors"], "vae": ["ae.safetensors"],
                 "upscale_models": ["4x.pth"]}
        headers = {"k-sr.safetensors": header(), "Another SR.safetensors": header(), "flux.safetensors": {"double_blocks.0.x": {"shape": [1]}}}
        paths = types.ModuleType("folder_paths")
        paths.get_full_path = lambda kind, name: "%s/%s" % (kind, name)
        saved = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = paths
        self.addCleanup(lambda: sys.modules.pop("folder_paths", None) if saved is None else sys.modules.__setitem__("folder_paths", saved))
        real_files, real_tensors = comfy._files, comfy.tensors_of
        comfy._files = lambda kind: list(files.get(kind, []))
        comfy.tensors_of = lambda path: headers.get(path.split("/", 1)[-1], {})
        self.addCleanup(lambda: (setattr(comfy, "_files", real_files), setattr(comfy, "tensors_of", real_tensors)))
        host = object.__new__(comfy.ComfyHost)
        self.assertEqual(host.upscalers(), ["Lanczos", "Bicubic", "Nearest", "Another SR.safetensors", "k-sr.safetensors", "4x.pth"])
        # FLUX.2's VAE is not FLUX.1's: none offered.
        files["vae"] = ["flux2-vae.safetensors", "qwen_image_vae.safetensors"]
        self.assertEqual(host.upscalers(), ["Lanczos", "Bicubic", "Nearest", "4x.pth"])
        files["vae"] = ["my_flux_vae.safetensors"]
        self.assertEqual(comfy._imagesr_files(), ["Another SR.safetensors", "k-sr.safetensors"])
        # Asked for with no VAE: said.
        files["vae"] = []
        with self.assertRaises(RuntimeError) as raised:
            comfy._imagesr_enlarged(None, 8, 8, "k-sr.safetensors")
        self.assertIn("FLUX.1's VAE", str(raised.exception))

    @unittest.skipIf(torch is None, "torch is not installed")
    def test_enlarged_by_the_cores_model_in_one_step(self):
        import types

        from PIL import Image

        from nyxdiffusion import comfy

        seen = {"loads": [], "steps": []}

        def sample_custom(model, noise, cfg, sampler, sigmas, positive, negative, latent, disable_pbar=False):
            seen["steps"].append((model, float(noise.abs().max()), cfg, sampler, [round(float(one), 4) for one in sigmas], positive))
            # The core works on 5 dimensions for some models; half of the latent is taken off.
            return (latent * 0.5).unsqueeze(2)

        class VAE:
            def encode(self, pixels):
                return pixels[..., :1].movedim(-1, 1).repeat(1, 16, 1, 1) / imagesr.SCALE

            def decode(self, latent):
                return latent[:, :3].movedim(1, -1)[None] * imagesr.SCALE

        class VAELoader:
            def load_vae(self, name):
                seen["loads"].append(name)
                return (VAE(),)

        def module(name, **what):
            made = types.ModuleType(name)
            for key, value in what.items():
                setattr(made, key, value)
            return made

        sample = module("comfy.sample", sample_custom=sample_custom)
        samplers = module("comfy.samplers", sampler_object=lambda name: "sampler " + name)
        sd = module("comfy.sd", load_diffusion_model=lambda path: seen["loads"].append(path) or "model of " + path)
        fakes = {"comfy": module("comfy", sample=sample, samplers=samplers, sd=sd), "comfy.sample": sample, "comfy.samplers": samplers,
                 "comfy.sd": sd, "nodes": module("nodes", VAELoader=VAELoader),
                 "folder_paths": module("folder_paths", get_full_path=lambda kind, name: "%s/%s" % (kind, name))}
        saved = {name: sys.modules.get(name) for name in fakes}
        sys.modules.update(fakes)
        real_files = comfy._files
        comfy._files = lambda kind: ["ae.safetensors"] if kind == "vae" else []

        def back():
            comfy._files = real_files
            comfy._IMAGESR.clear()
            for name, one in saved.items():
                sys.modules.pop(name, None) if one is None else sys.modules.__setitem__(name, one)

        self.addCleanup(back)
        comfy._IMAGESR.clear()
        image = Image.new("RGB", (64, 64), (200, 200, 200))
        out = comfy._imagesr_enlarged(image, 128, 128, "sr.safetensors")
        self.assertEqual((out.size, out.getpixel((64, 64))), ((128, 128), (100, 100, 100)))
        self.assertEqual(seen["steps"], [("model of diffusion_models/sr.safetensors", 0.0, 1.0, "sampler euler", [0.15, 0.0], [[None, {}]])])
        # Kept for the next picture; another file is read anew.
        comfy._imagesr_enlarged(image, 256, 256, "sr.safetensors")
        self.assertEqual(seen["loads"], ["diffusion_models/sr.safetensors", "ae.safetensors"])
        self.assertEqual(seen["steps"][-1][4], [0.244, 0.0])
        comfy._imagesr_enlarged(image, 128, 128, "other.safetensors")
        self.assertEqual(seen["loads"][2:], ["diffusion_models/other.safetensors", "ae.safetensors"])


if __name__ == "__main__":
    unittest.main()
