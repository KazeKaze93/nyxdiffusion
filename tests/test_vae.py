"""A VAE in place of the checkpoint's own: kept to the host's files, carried in the picture's
text, and on ComfyUI's sampling refused when its latent is not the model's."""
import os
import shutil
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, library  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class FakeVae(object):
    def __init__(self, channels):
        self.latent_channels = channels


def model_with(channels):
    return types.SimpleNamespace(model=types.SimpleNamespace(latent_format=types.SimpleNamespace(latent_channels=channels)))


class VaeTest(unittest.TestCase):
    def test_kept_to_the_hosts_files(self):
        folder = tempfile.mkdtemp(prefix="nyxdiffusion-vae-")
        self.addCleanup(shutil.rmtree, folder, True)
        works = Works(FakeHost(), folder)
        self.assertEqual(works.clean({})["vae"], "")
        self.assertEqual(works.clean({"vae": "sdxl_vae.safetensors"})["vae"], "sdxl_vae.safetensors")
        self.assertEqual(works.clean({"vae": "gone.safetensors"})["vae"], "")
        self.assertEqual(works.answer_options()[1]["vaes"], ["sdxl_vae.safetensors"])

    def test_the_picture_text_carries_it(self):
        line = library.describe({"prompt": "a lighthouse", "steps": 20, "seed": 1, "vae": "sdxl_vae.safetensors"}, (64, 64))
        self.assertIn("VAE: sdxl_vae.safetensors", line)
        self.assertEqual(library.read_parameters(line)["vae"], "sdxl_vae.safetensors")
        self.assertNotIn("VAE", library.describe({"prompt": "a lighthouse", "vae": ""}, (64, 64)))

    def test_the_engine_uses_it_when_it_fits(self):
        host = comfy.ComfyHost()
        own = object()
        host._for_pass({})
        self.assertIs(host._chosen_vae("m", model_with(4), own), own)
        loader = types.SimpleNamespace(VAELoader=lambda: types.SimpleNamespace(load_vae=lambda name: (FakeVae(4 if "sdxl" in name else 16),)))
        with mock.patch.dict(sys.modules, {"nodes": loader}), \
                mock.patch.object(comfy, "_files", lambda kind: ["sdxl_vae.safetensors", "ae.safetensors"]):
            host._for_pass({"vae": "sdxl_vae.safetensors"})
            chosen = host._chosen_vae("m", model_with(4), own)
            self.assertEqual(chosen.latent_channels, 4)
            self.assertIs(host._chosen_vae("m", model_with(4), own), chosen)  # loaded once
            host._for_pass({"vae": "ae.safetensors"})
            with self.assertRaises(RuntimeError) as raised:
                host._chosen_vae("m", model_with(4), own)
            self.assertIn("does not fit the model m", str(raised.exception))
            host._for_pass({"vae": "missing.safetensors"})
            with self.assertRaises(RuntimeError):
                host._chosen_vae("m", model_with(4), own)

    def test_audio_and_video_vaes_are_not_listed(self):
        with mock.patch.object(comfy, "_files", lambda kind: ["sdxl_vae.safetensors", "minimax_h3_audio_vae_fp32.safetensors",
                                                              "x_video_vae.safetensors", "ae.safetensors"]):
            self.assertEqual(comfy.ComfyHost().vaes(), ["ae.safetensors", "sdxl_vae.safetensors"])


if __name__ == "__main__":
    unittest.main()
