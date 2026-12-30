"""A film enlarged by RelayVSR (nyxdiffusion/comfy.py, _relayed_video), ComfyUI's parts stubbed."""
import json
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)

import torch  # noqa: E402

from nyxdiffusion import comfy  # noqa: E402

GB = 1024 ** 3
MODEL = "relayvsr_x2.safetensors"


def head(factor):
    return {"lr_encoder.layers.0.weight": {"shape": [64, 3, 3, 3]}, "__metadata__": {"config": json.dumps({"upscale_factor": factor})}}


class RelayTest(unittest.TestCase):
    def host(self, vaes, frames=17, size=(96, 64), sound="the sound"):
        """A host whose vae folder has `vaes` {name: header}; what was done is written into self.done."""
        self.done, self.parts = [], []
        ns = types.SimpleNamespace
        host = object.__new__(comfy.ComfyHost)
        host._lock, host._video, host._part = mock.MagicMock(), None, 0.0
        host._on_queue = lambda work, stopped: work()
        host._told_plainly = lambda work: work()
        host._let_go_of_seconds = lambda: None
        names = ("comfy", "comfy.model_management", "comfy.utils", "nodes", "folder_paths", "comfy_api", "comfy_api.latest", "comfy_extras")
        stubs = {name: mock.MagicMock() for name in names}
        film = ns(get_dimensions=lambda: size, get_frame_count=lambda: frames,
                  get_components=lambda: ns(images=torch.rand(frames, size[1], size[0], 3), audio=sound, frame_rate=24))
        stubs["comfy_api.latest"].InputImpl.VideoFromFile = lambda _path: film
        utils = stubs["comfy.utils"]
        utils.PROGRESS_BAR_HOOK = "theirs"
        utils.set_progress_bar_global_hook = lambda hook: setattr(utils, "PROGRESS_BAR_HOOK", hook)
        stubs["comfy"].utils = utils
        stubs["comfy"].model_management = stubs["comfy.model_management"]

        def resized(images, width, height, *_how):
            self.done.append(("resized", width, height))
            return torch.zeros(images.shape[0], 3, height, width)

        utils.common_upscale = resized
        nodes = stubs["nodes"]
        nodes.VAELoader = lambda: ns(load_vae=lambda name: self.done.append(("vae", name)) or ("the vae",))
        nodes.UNETLoader = lambda: ns(load_unet=lambda name, _kind: self.done.append(("model", name)) or ("the model",))
        nodes.common_ksampler = lambda model, seed, steps, cfg, sampler, scheduler, plus, minus, latent: self.done.append(
            ("sampled", seed, steps, cfg, sampler, scheduler, plus == minus)) or (latent,)

        def decoded(vae, latent, images):
            for frame in range(images.shape[0]):
                utils.PROGRESS_BAR_HOOK(frame + 1, images.shape[0], None, node_id=None)
                self.parts.append(host._part)
            if self.breaks:
                raise RuntimeError("out of memory")
            return ns(result=(torch.zeros(images.shape[0], images.shape[1] * 2, images.shape[2] * 2, 3),))

        extras = stubs["comfy_extras"]
        extras.nodes_wan = ns(RelayVSRConditioning=ns(execute=lambda model, images: ns(result=("words", {"samples": tuple(images.shape)}))), VSRDecode=ns(execute=decoded))
        extras.nodes_video = ns(CreateVideo=ns(execute=lambda images, fps, audio=None: ns(
            result=(ns(save_to=lambda path: self.done.append(("saved", tuple(images.shape), fps, audio))),))))
        self.utils, self.breaks = utils, False
        for patch in (mock.patch.dict(sys.modules, stubs), mock.patch.object(comfy, "_files", lambda _kind: list(vaes)),
                      mock.patch.object(comfy, "tensors_of", lambda name: vaes[name])):
            patch.start()
            self.addCleanup(patch.stop)
        stubs["folder_paths"].get_full_path = lambda _kind, name: name
        return host

    def enlarge(self, host, **more):
        request = dict({"model": MODEL, "factor": 2, "width": 192, "height": 128, "seed": 5}, **more)
        return host.upscale_video(request, "in.mp4", os.path.join(tempfile.gettempdir(), "x.mp4"), lambda: False)

    def test_one_step_then_every_frame(self):
        """[VIDEO-144] The decoder of this factor by its metadata, one step at CFG 1, the sound and the rate kept, the frames counted."""
        host = self.host({"a_x4.safetensors": head(4), "renamed.safetensors": head(2), "seedvr2.safetensors": {}})
        made = self.enlarge(host)
        self.assertEqual(self.done, [("vae", "renamed.safetensors"), ("model", MODEL), ("sampled", 5, 1, 1.0, "euler", "simple", True),
                                     ("saved", (17, 128, 192, 3), 24.0, "the sound")])
        self.assertEqual((made["frames"], made["sound"], made["cover"].size), (17, True, (192, 128)))
        self.assertEqual((self.parts[0], self.parts[-1], host._part, self.utils.PROGRESS_BAR_HOOK), (1 / 17, 1.0, 0.0, "theirs"))
        # The next film finds both loaded.
        del self.done[:]
        self.enlarge(host)
        self.assertEqual([one[0] for one in self.done], ["sampled", "saved"])

    def test_a_film_too_large_is_made_smaller_first(self):
        """[VIDEO-145] The model takes the size the result is a whole multiple of."""
        host = self.host({"x2.safetensors": head(2)}, frames=1, sound=None)
        made = self.enlarge(host, width=100, height=66)
        self.assertIn(("resized", 50, 33), self.done)
        self.assertEqual((made["frames"], made["sound"], made["cover"].size), (1, False, (100, 66)))

    def test_what_is_missing_is_named_before_anything_is_loaded(self):
        """[VIDEO-146] The decoder of the other factor would draw noise: it is not taken."""
        host = self.host({"relayvsr_flash_vae_x2_fp32.safetensors": head(4)})
        with self.assertRaisesRegex(RuntimeError, "needs its decoder, relayvsr_flash_vae_x2_fp32.safetensors, in the vae folder"):
            self.enlarge(host)
        self.assertEqual(self.done, [])

    def test_a_break_gives_the_progress_back(self):
        """[VIDEO-147]"""
        host = self.host({"x2.safetensors": head(2)})
        self.breaks = True
        with self.assertRaisesRegex(RuntimeError, "out of memory"):
            self.enlarge(host)
        self.assertEqual((host._part, self.utils.PROGRESS_BAR_HOOK), (0.0, "theirs"))

    def test_a_long_film_is_refused_before_it_is_read(self):
        """[VIDEO-148] The film and the enlarged one are held at once."""
        host = self.host({"x2.safetensors": head(2)}, frames=1440, size=(1344, 768))
        with mock.patch.object(comfy.commit, "short_of", lambda need: 20 * GB if need > 20 * GB else None):
            with self.assertRaisesRegex(RuntimeError, "^This video needs about 84 GB of memory"):
                self.enlarge(host, width=2688, height=1536)
        self.assertEqual(self.done, [])


if __name__ == "__main__":
    unittest.main()
