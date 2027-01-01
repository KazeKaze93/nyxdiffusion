"""The noise of the A1111 family (nyxdiffusion.a1111_noise): the numbers themselves, and that the engine's pass begins
and goes on with them, on ComfyUI's core with a tiny model of random weights on the processor."""
import json
import os
import subprocess
import sys
import types
import unittest
from unittest import mock

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(REPO, "app", "core")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

from core_script import skip_without_a_package  # noqa: E402
from nyxdiffusion import a1111_noise, comfy as engine, prompt_syntax, sampling  # noqa: E402

try:
    import torch
except ImportError:
    torch = None

# What torch.randn gives on a CUDA card for the seed 0, as the notes of A1111's modules/rng_philox.py have it.
CARD = [[-0.92466259, -0.42534415, -2.6438457, 0.14518388], [-0.12086647, -0.57972564, -0.62285122, -0.32838709], [-1.07454231, -0.36314407, -1.67105067, 2.26550497]]


def drawn(source="CPU", seeds=(7,), ensd=0, **more):
    return a1111_noise.Drawn({"source": source, "ensd": ensd}, list(seeds), device=torch.device("cpu"), **more)


def randn(seed, shape, before=0):
    """The processor's numbers of a seed, after `before` draws of the same shape."""
    generator = torch.Generator("cpu").manual_seed(seed)
    for _ in range(before):
        torch.randn(shape, generator=generator)
    return torch.randn(shape, generator=generator)


def by_columns(first, second, amount):
    """A1111's slerp, one column of the latent after another."""
    made = torch.empty_like(first)
    for channel in range(first.shape[0]):
        for column in range(first.shape[2]):
            one, other = first[channel, :, column], second[channel, :, column]
            angle = torch.acos((one / one.norm() * other / other.norm()).sum())
            made[channel, :, column] = (torch.sin((1 - amount) * angle) * one + torch.sin(amount * angle) * other) / torch.sin(angle)
    return made


@unittest.skipIf(torch is None, "needs torch")
class NumbersTest(unittest.TestCase):
    SHAPE = (4, 6, 5)

    def near(self, one, other, why=None):
        self.assertTrue(torch.allclose(one, other, atol=1e-5), why)

    def test_where_the_noise_is_drawn(self):
        """[GEN-220] The card's numbers for GPU and NV, the processor's for CPU: a file that says one never gets the other."""
        for source in ("GPU", "NV"):  # without a CUDA card GPU is worked out as NV is
            self.near(drawn(source, [0]).first(torch.zeros(1, 3, 4)), torch.tensor(CARD)[None], source)
        self.near(drawn("CPU").first(torch.zeros(1, *self.SHAPE)), randn(7, self.SHAPE)[None])

    def test_the_noise_of_the_steps(self):
        """[GEN-221] It goes on with the first noise's generator; with ENSD from one of the seed plus it."""
        latent = torch.zeros(1, *self.SHAPE)
        for ensd, wanted in ((0, randn(7, self.SHAPE, before=1)), (31337, randn(7 + 31337, self.SHAPE))):
            one = drawn(ensd=ensd)
            self.near(one.first(latent)[0], randn(7, self.SHAPE))
            self.near(one.next(latent)[0], wanted, ensd)

    def test_a_variation_by_its_strength(self):
        """[GEN-222] Each picture's noise mixed with that of its own variation seed, column by column, by the strength."""
        for strength in (0.2, 0.7):
            made = drawn(seeds=[7, 8], subseeds=[99, 100], strength=strength).first(torch.zeros(1, *self.SHAPE))
            for place, (seed, other) in enumerate(((7, 99), (8, 100))):
                self.near(made[place], by_columns(randn(seed, self.SHAPE), randn(other, self.SHAPE), strength), (strength, place))


class HandedOnTest(unittest.TestCase):
    """What the engine hands on to its own parts, those parts being stand-ins."""

    def test_the_words_of_the_second_pass_have_its_steps(self):
        """[GEN-223] The words are placed by the second pass's own steps, two for each on a sampler that asks twice."""
        host, asked = engine.ComfyHost.__new__(engine.ComfyHost), []
        host._cutoff, host._unread = None, None
        host._with_loras = lambda model, clip, *_: (model, clip)
        with mock.patch.object(prompt_syntax, "encode", lambda clip, text, steps, *_, hires=None, **__: asked.append((text, steps, hires))):
            host._worded("m", "c", "a", "n", 8, "euler", 5)
            host._worded("m", "c", "a", "n", 8, "heun", 5)
            host._worded("m", "c", "a", "n", 8, "heun")
        self.assertEqual(asked, [("a", 8, 5), ("n", 8, 5), ("a", 16, 10), ("n", 16, 10), ("a", 16, None), ("n", 16, None)])

    def test_the_words_of_regions_count_so_too(self):
        """[GEN-230] The words of regions are placed by the same steps as the prompt's."""
        host, asked = engine.ComfyHost.__new__(engine.ComfyHost), []
        host._unread = None
        host.family, host._checkpoint_for = lambda name: "ideogram4", lambda name: "m"
        host._models = lambda name: ("m", "c", "v")
        host._with_loras = lambda model, clip, *_: (model, clip)
        host._laid_out = lambda *_: "a"
        with mock.patch.object(prompt_syntax, "encode", lambda clip, text, steps, *_, hires=None, **__: asked.append((text, steps, hires))):
            for sampler, hires in (("euler", 5), ("heun", 5), ("heun", None)):
                host._regional("m", "p", "n", {"regions": {"prompts": ["b"]}, "steps": 8, "sampler": sampler}, 64, 64, hires=hires)
        self.assertEqual(asked, [("a", 8, 5), ("a", 16, 10), ("a", 16, None)])

    @unittest.skipIf(torch is None, "needs torch")
    def test_the_second_pass_begins_as_the_first(self):
        """[GEN-224] Hires fix with A1111's noise: the variation of the picture again, and all of the Hires steps."""
        from PIL import Image

        host, asked = engine.ComfyHost.__new__(engine.ComfyHost), []
        host.live = mock.Mock()
        host.family, host._checkpoint_for = lambda name: None, lambda name: "m"
        host._run = lambda work: work()
        for name in ("_for_pass", "_check_sampling", "_check_mix", "_sampling_helpers"):
            setattr(host, name, lambda *_, **__: None)
        host._settings = lambda sampler, scheduler, steps, cfg: {"sampler": sampler, "scheduler": scheduler, "steps": steps, "cfg": cfg}
        host._regional = lambda model, positive, negative, *_, **__: (model, positive, negative)
        host._turbo_on = lambda model, *_: model
        host._start_of_finish = lambda *_: "latent"
        host._picture = lambda vae, samples: samples
        host._conditioning = lambda *given, **more: asked.append((given[3], more["hires"])) or ("m", "v", "p", "n")
        host._sample = lambda model, positive, negative, latent, request, seed, denoise=1.0, subseed=None, strength=0.0: \
            asked.append((seed, subseed, strength, request["steps"], request.get("whole"))) or "made"
        params = {"sampler": "euler", "scheduler": "karras", "steps": 20, "cfg": 5, "seed": 7, "variation": 0.2, "subseed": 99}
        how = {"scale": 1.5, "denoise": 0.4, "hires_steps": 12}
        with mock.patch.object(sampling, "apply", lambda model, *_, **__: model):
            for noise in ({"a1111noise": {"source": "CPU", "ensd": 0}}, None):
                self.assertEqual(host.finish(Image.new("RGB", (64, 64)), dict(params, sampling=noise), how), ("made", ""))
        # The words by the first pass's 20 steps and the second's 12; without the option the pass has noise of its own.
        self.assertEqual(asked, [(20, 12), (7, 99, 0.2, 12, True), (20, 12), (7, None, 0.0, 12, True)])

    def test_a_lora_on_blocks_keeps_the_encoders_weight(self):
        """[GEN-225] <lora:NAME:0.2:0.8:lbw=...>: the text encoder at 0.2, the model at 0.8 times the block's."""
        class Part(object):
            def __init__(self):
                self.put = []
                self.model = types.SimpleNamespace(model_config=types.SimpleNamespace(unet_config={"channel_mult": [1, 2, 4], "context_dim": 2048}))
                self.cond_stage_model = None

            def clone(self):
                return self

            def add_patches(self, patches, weight):
                self.put.append((sorted(patches), round(weight, 6)))

        core = types.ModuleType("comfy")
        core.lora = types.ModuleType("comfy.lora")
        core.lora.model_lora_keys_unet = core.lora.model_lora_keys_clip = lambda model, keys: keys
        core.lora.load_lora = lambda part, keys: {"diffusion_model.input_blocks.4.1.w": 1, "clip_l.w": 2}
        model, clip = Part(), Part()
        with mock.patch.dict(sys.modules, {"comfy": core, "comfy.lora": core.lora}), \
                mock.patch.object(engine.ComfyHost, "_lora_parts", staticmethod(lambda *_, **__: [{}])):
            engine.ComfyHost._lora_on_blocks(model, clip, "ink.safetensors", engine.lora_names.Weight(0.8, 0.2), "1,0.5,1,1,1,1,1,1,1,1,1,1", "ink")
        self.assertEqual((model.put, clip.put), ([(["diffusion_model.input_blocks.4.1.w"], 0.4)], [(["clip_l.w"], 0.2)]))


SCRIPT = r"""
import json, sys
sys.argv = [sys.argv[0], "--cpu"]
sys.path[:0] = [%r, %r]
import comfy.options
comfy.options.enable_args_parsing()  # or --cpu is not read
import torch
import comfy.model_base, comfy.model_patcher, comfy.sample, comfy.supported_models
from comfy.k_diffusion import sampling as k_sampling
from unittest import mock
from nyxdiffusion import a1111_noise, comfy as host

torch.manual_seed(0)
config = comfy.supported_models.SD15({"image_size": 32, "in_channels": 4, "out_channels": 4, "model_channels": 32, "num_res_blocks": [1, 1],
    "channel_mult": [1, 2], "transformer_depth": [1, 1], "transformer_depth_output": [1, 1, 1, 1], "transformer_depth_middle": 1, "num_heads": 2,
    "context_dim": 16, "use_spatial_transformer": True, "legacy": False, "use_linear_in_transformer": False, "adm_in_channels": None,
    "use_temporal_attention": False, "dtype": torch.float32})
inner = comfy.model_base.BaseModel(config, device=torch.device("cpu"))
for one in inner.parameters():
    torch.nn.init.normal_(one, std=0.02)
model = comfy.model_patcher.ModelPatcher(inner.eval(), torch.device("cpu"), torch.device("cpu"))
words, none = [[torch.ones(1, 4, 16), {}]], [[torch.zeros(1, 4, 16), {}]]
me = host.ComfyHost.__new__(host.ComfyHost)
me.live = mock.Mock()
me.live.wants.return_value = False
me.family = lambda name: None
me._drawing_family = lambda: None
me._checkpoint_for = lambda name: "m"
option = {"a1111noise": {"source": "CPU", "ensd": 0}}
empty = {"samples": torch.zeros(1, 4, 16, 16)}
begun = []
whole = comfy.sample.sample
def sample(given, noise, *rest, **more):
    begun.append(noise.clone())
    return whole(given, noise, *rest, **more)
def made(sampler="euler", options=option, seed=7, more_request=None, **more):
    del begun[:]
    me.live.step.reset_mock()
    request = dict({"steps": 4, "cfg": 2.0, "sampler": sampler, "scheduler": "simple", "sampling": options}, **(more_request or {}))
    with mock.patch.object(comfy.sample, "sample", sample):
        out = me._sample(model, words, none, empty, request, seed, **more)
    return out, begun[0], me.live.step.call_args[0][1]
def far(one, other):
    return float((one - other).abs().max())
def randn(seed, before=0):
    generator = torch.Generator("cpu").manual_seed(seed)
    for _ in range(before):
        torch.randn(4, 16, 16, generator=generator)
    return torch.randn(4, 16, 16, generator=generator)

told = {}
with torch.inference_mode():
    top = float(model.get_model_object("model_sampling").sigma_max)
    share = top / (1 + top ** 2) ** 0.5
    told["scale"] = 1 - share
    told["begins"] = far(made()[1][0], randn(7) * share)
    told["begins at a strength"] = far(made(denoise=0.5)[1][0], randn(7))
    mixed = a1111_noise._mixed(randn(7), randn(99), 0.3)
    told["variation"] = far(made(subseed=99, strength=0.3)[1][0], mixed * share)
    both = made(seeds=[7, 8], subseeds=[99, 100], strength=0.3)[1]
    told["variation of a batch"] = max(far(both[0], mixed * share), far(both[1], a1111_noise._mixed(randn(8), randn(100), 0.3) * share))
    starts = {"starts": [[0.4, 55], [0.2, 66]]}
    twice = a1111_noise._mixed(a1111_noise._mixed(randn(7), randn(55), 0.4), randn(66), 0.2)
    told["after variations"] = far(made(more_request=starts, subseed=99, strength=0.3)[1][0], a1111_noise._mixed(twice, randn(99), 0.3) * share)
    # The likes of a picture lie about it: at a small strength the noise is that picture's own.
    own = host._slerp(host._slerp(randn(7)[None], randn(55)[None], 0.4), randn(66)[None], 0.2)
    told["about the picture"] = far(made(options={}, more_request=starts, subseed=99, strength=1e-6)[1], own)
    several = made(options={}, more_request=starts, seeds=[7, 7], subseeds=[99, 100], strength=0.3)[1]
    told["a batch about it"] = max(far(several[:1], host._slerp(own, randn(99)[None], 0.3)), far(several[1:], host._slerp(own, randn(100)[None], 0.3)))
    told["without the option"] = far(made(options={})[1][0], randn(7))
    told["steps"] = [made(denoise=0.5)[2], made(denoise=0.5, more_request={"whole": True})[2]]

    # The samplers' own noise, while the pass lasts.
    x, own = torch.zeros(2, 4, 16, 16), k_sampling.default_noise_sampler
    asked = []
    def tree(x, sigma_min, sigma_max, seed=None, **more):
        asked.append([float(sigma_min), float(sigma_max), seed, more])
    with mock.patch.object(k_sampling, "BrownianTreeNoiseSampler", tree):
        with a1111_noise.Drawn({"source": "CPU"}, [7, 8], device=torch.device("cpu")) as noise:
            noise.first(torch.zeros(1, 4, 16, 16), model, 0.5)
            step = k_sampling.default_noise_sampler(x, seed=3)(1.0, 0.5)
            told["a step"] = max(far(step[0], randn(7, 1)), far(step[1], randn(8, 1)))
            k_sampling.BrownianTreeNoiseSampler(x, torch.tensor(0.1), torch.tensor(5.0), seed=3, cpu=True)
    told["the tree"] = [asked[0][2], asked[0][3], abs(asked[0][1] - top) < 1e-3]
    told["given back"] = k_sampling.default_noise_sampler is own
    # An ancestral picture hears it: the same numbers but another ENSD.
    told["ENSD"] = far(made("euler_ancestral")[0], made("euler_ancestral", {"a1111noise": {"source": "CPU", "ensd": 5}})[0])
print("TOLD " + json.dumps(told))
"""


@unittest.skipUnless(torch is not None and os.path.isdir(os.path.join(CORE, "comfy")), "needs torch and the core")
class PassTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        done = subprocess.run([sys.executable, "-c", SCRIPT % (CORE, REPO)], cwd=CORE, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
        if done.returncode:
            skip_without_a_package(done.stderr)
        if done.returncode:
            raise AssertionError(done.stderr[-3000:])
        cls.told = json.loads([line for line in done.stdout.splitlines() if line.startswith("TOLD ")][0][5:])

    def test_the_pass_begins_with_it(self):
        """[GEN-226] The engine's pass begins with the family's noise at its scale, the variation's by its strength, a batch's each by its own.
        [GEN-233] More like a picture with variations of its own: those come first."""
        self.assertGreater(self.told["scale"], 1e-3)  # what the scale is told from
        for one in ("begins", "begins at a strength", "variation", "variation of a batch", "without the option", "after variations", "about the picture", "a batch about it"):
            self.assertLess(self.told[one], 1e-4, one)

    def test_the_steps_go_on_with_it(self):
        """[GEN-227] The samplers' noise comes from the pictures' own generators, the tree's from all their seeds and the whole schedule."""
        self.assertLess(self.told["a step"], 1e-5)
        self.assertEqual(self.told["the tree"], [[7, 8], {"cpu": False}, True])
        self.assertTrue(self.told["given back"])
        self.assertGreater(self.told["ENSD"], 0.01)

    def test_all_the_hires_steps_are_run(self):
        """[GEN-228] Hires steps of its own are run in full at any strength; else the strength's share of the first pass's."""
        self.assertEqual(self.told["steps"], [2, 4])


if __name__ == "__main__":
    unittest.main()
