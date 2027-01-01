"""What a seed, a batch of seeds and a mask do in the engine's own pass, on ComfyUI's core with a tiny model of random
weights on the processor; and the frames a second of a film the engine writes. The words, the VAE and the page are
stand-ins, the pass is the one a picture gets."""
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core_script import skip_without_a_package  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(REPO, "app", "core")

SCRIPT = r"""
import json, os, sys, tempfile
sys.argv = [sys.argv[0], "--cpu"]
sys.path[:0] = [%r, %r]
import comfy.options
comfy.options.enable_args_parsing()  # or --cpu is not read
import numpy as np
import torch
import torch.nn.functional as F
import comfy.model_base, comfy.model_patcher, comfy.sample, comfy.supported_models
from unittest import mock
from nyxdiffusion import comfy as host

torch.manual_seed(0)
config = comfy.supported_models.SD15({"image_size": 32, "in_channels": 4, "out_channels": 4, "model_channels": 32, "num_res_blocks": [1, 1],
    "channel_mult": [1, 2], "transformer_depth": [1, 1], "transformer_depth_output": [1, 1, 1, 1], "transformer_depth_middle": 1, "num_heads": 2,
    "context_dim": 16, "use_spatial_transformer": True, "legacy": False, "use_linear_in_transformer": False, "adm_in_channels": None,
    "use_temporal_attention": False, "dtype": torch.float32})
model = comfy.model_base.BaseModel(config, device=torch.device("cpu"))
for one in model.parameters():
    torch.nn.init.normal_(one, std=0.02)
model.eval()
model = comfy.model_patcher.ModelPatcher(model, torch.device("cpu"), torch.device("cpu"))
words = [[torch.ones(1, 4, 16), {}]]
none = [[torch.zeros(1, 4, 16), {}]]

me = host.ComfyHost.__new__(host.ComfyHost)
me.live = mock.Mock()
me.live.wants.return_value = False
me.family = lambda name: None
me._drawing_family = lambda: None
me._checkpoint_for = lambda name: "m"
request = {"steps": 4, "cfg": 2.0, "sampler": "euler", "scheduler": "simple", "sampling": {}}

told = {}
empty = {"samples": torch.zeros(1, 4, 16, 16)}
def made(seed, **more):
    return me._sample(model, words, none, empty, request, seed, **more)
def far(one, other):
    return float((one - other).abs().mean())

with torch.inference_mode():
    one, again, two = made(11), made(11), made(12)
    told["same seed"], told["another seed"] = far(one, again), far(one, two)
    batch = made(11, seeds=[11, 12])
    told["batch"] = [far(batch[:1], one), far(batch[1:], two)]
    told["batch apart"] = far(batch[:1], batch[1:])

    # A schedule set by a model's authors: what reaches the sampler, whole and for a pass over a picture.
    seen = []
    custom = comfy.sample.sample_custom
    def sigmas_of(*given, **more):
        seen.append([round(float(one), 6) for one in given[4]])
        return custom(*given, **more)
    turbo = dict(request, steps=8, cfg=1.0, scheduler="qwen_image_2.1_turbo")
    with mock.patch.object(comfy.sample, "sample_custom", sigmas_of):
        try:
            me._sample(model, words, none, empty, turbo, 11)
        except RuntimeError as error:
            told["another model"] = str(error)
        me._drawing_family = lambda: "qwenimage21"
        finite = [bool(torch.isfinite(me._sample(model, words, none, empty, turbo, 11, denoise=much)).all()) for much in (1.0, 0.5)]
    me._drawing_family = lambda: None
    told["set"] = [seen, finite]

    # A masked pass over a grey picture: a VAE that is a plain change of size, so what is not redrawn stays grey.
    class Vae(object):
        def encode(self, pixels):
            small = F.avg_pool2d(pixels.movedim(-1, 1), 8)
            return torch.cat([small, small[:, :1]], 1)
        def decode(self, samples):
            return F.interpolate(samples[:, :3], scale_factor=8).movedim(1, -1)
    me._conditioning = lambda *given, **_: (model, Vae(), words, none)
    picture = np.full((128, 128, 3), 128, np.uint8)
    spot = np.zeros((128, 128), bool)
    spot[48:80, 48:80] = True
    left = {"mask": None}
    whole = comfy.sample.sample
    def sample(*given, **more):
        left["samples"] = whole(*given, **more)
        return left["samples"]
    with mock.patch.object(comfy.sample, "sample", sample):
        painted = me._masked(picture, spot, "a", "", 1.0, 11, dict(request, steps=4), 128, 32)
    moved = np.abs(painted.astype(int) - 128)
    told["inside"], told["outside"] = float(moved[56:72, 56:72].mean()), float(moved[:16].mean() + moved[-16:].mean())
    # What the pass itself left alone, before the square is put back into the picture.
    drawn = (left["samples"][0, 0] - 128 / 255.0).abs()
    told["pass inside"], told["pass edge"] = float(drawn[drawn.shape[0] // 2, drawn.shape[1] // 2]), float(drawn[0].mean())

import av
with tempfile.TemporaryDirectory() as folder:
    told["films"] = {}
    for fps in (8, 25):
        path = os.path.join(folder, "%%d.mp4" %% fps)
        sound = {"waveform": torch.zeros(1, 2, 16000 * 9), "sample_rate": 16000}
        host.ComfyHost._moved_film({"fps": fps}, torch.zeros(16, 32, 32, 3), sound, path, "", mock.Mock(told=lambda: []))
        with av.open(path) as film:
            stream = film.streams.video[0]
            frames = sum(1 for _ in film.decode(stream))
            told["films"][fps] = [float(stream.average_rate), frames]
        with av.open(path) as film:
            told["films"][fps].append(round(sum(one.samples for one in film.decode(film.streams.audio[0])) / 16000.0, 1))
print("TOLD " + json.dumps(told))
"""


@unittest.skipUnless(os.path.isdir(os.path.join(CORE, "comfy")), "ComfyUI's core is not in app/core")
class SeedMaskRateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        done = subprocess.run([sys.executable, "-c", SCRIPT % (CORE, REPO)], cwd=CORE, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
        if done.returncode:
            skip_without_a_package(done.stderr)
        if done.returncode:
            raise AssertionError(done.stderr[-3000:])
        cls.told = json.loads([line for line in done.stdout.splitlines() if line.startswith("TOLD ")][0][5:])

    def test_a_seed_gives_its_picture_and_another_gives_another(self):
        self.assertEqual(self.told["same seed"], 0.0)
        self.assertGreater(self.told["another seed"], 0.05)

    def test_each_picture_of_a_batch_is_the_one_of_its_own_seed(self):
        self.assertLess(max(self.told["batch"]), 1e-4)
        self.assertGreater(self.told["batch apart"], 0.05)

    def test_a_schedule_set_by_the_authors_reaches_the_sampler_as_it_stands(self):
        """[GEN-258] Qwen-Image 2.1 Turbo's own 8 steps, no shift over them; half a pass runs the last ones; another model is refused in words."""
        own = [1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0]
        self.assertEqual(self.told["set"], [[own, own[4:]], [True, True]])
        self.assertIn("made for Qwen-Image 2.1 Turbo", self.told["another model"])

    def test_a_masked_pass_draws_in_the_spot_and_leaves_the_rest(self):
        self.assertGreater(self.told["inside"], 10)
        self.assertEqual(self.told["outside"], 0)
        self.assertGreater(self.told["pass inside"], 0.05)
        self.assertLess(self.told["pass edge"], 0.01)

    def test_a_film_has_the_frames_a_second_that_were_asked(self):
        """And its sound is cut to the film's length at that rate."""
        self.assertEqual(self.told["films"], {"8": [8.0, 16, 2.0], "25": [25.0, 16, 0.6]})


if __name__ == "__main__":
    unittest.main()
