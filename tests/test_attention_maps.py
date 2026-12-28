"""nyxdiffusion.attention_maps: where each word of a prompt acted.

The capture is tried on made-up attention first, then on small models of ComfyUI's own classes
with random weights: there the pass must come out as the very same tensor with it and without.
"""
import os
import subprocess
import sys
import unittest

try:
    import torch
except ImportError:
    torch = None

from nyxdiffusion import attention_maps as am

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(REPO, "app", "core")


def plain(q, k, v, heads, mask=None, **kwargs):
    return q + 0


class UnitsTest(unittest.TestCase):
    def of(self, text):
        return [(text[start:end], tag) for start, end, tag in am.units_of(text)]

    def test_a_short_tag_is_one_unit_and_a_sentence_its_words(self):
        self.assertEqual(self.of("fox, snowy forest, :) ,, long_hair"), [("fox", 0), ("snowy forest", 1), (":)", 2), ("long_hair", 3)])
        self.assertEqual(self.of("A red cube on the left. A ball"),
                         [("A", 0), ("red", 0), ("cube", 0), ("on", 0), ("the", 0), ("left", 0), ("A ball", 1)])

    def test_other_writings_and_signs(self):
        self.assertEqual(self.of("красный шар, 红色的立方体，蓝色的球"), [("красный шар", 0), ("红色的立方体", 1), ("蓝色的球", 2)])
        self.assertEqual(self.of("f/1.8 lens\nt-shirt"), [("f/1.8 lens", 0), ("t-shirt", 1)])
        self.assertEqual(self.of(""), [])
        self.assertEqual(self.of(" , ,"), [])


@unittest.skipIf(torch is None, "torch is not installed")
class CaptureTest(unittest.TestCase):
    """The rows, the repeats and the regions, on made-up keys: each token looks like one place."""

    def capture(self, family="", length=4, texts=1):
        made = am.Capture(family)
        shares = [(n / texts, (n + 1) / texts) for n in range(texts)]
        made.texts = [{"share": share, "length": length,
                       "units": [{"text": "w%d" % n, "tag": n, "places": [n], "known": True} for n in range(length)]} for share in shares]
        made._mine = dict(("p%d" % n, (n, length)) for n in range(texts))
        return made

    def keyed(self, places, size=16):
        """Queries that are each their own direction, and keys that each point at one of them."""
        q = torch.eye(size)[None] * 40
        k = torch.stack([torch.eye(size)[one] if one is not None else torch.zeros(size) for one in places])[None]
        return q, k

    def run_pass(self, made, q, k, uuids, shape=(4, 4), layers=1, family=""):
        made._seen = set()
        options = {"uuids": uuids, "cond_or_uncond": [0] * len(uuids), "activations_shape": [1, 1] + list(shape)}
        attend = made._override(None)

        def model(x, transformer_options):
            for _ in range(layers):
                made._mark(None, None, None, {}) if not family else made._mark_dit(None, None, None)
                out = attend(plain, q, k, k, 1, transformer_options=options, skip_reshape=family != "")
                self.assertTrue(torch.equal(out, q))
                attend(plain, q, q, q, 1, transformer_options=options, skip_reshape=family != "")  # self-attention: not read
            return out

        run = type("E", (), {"class_obj": None, "__call__": lambda self, *a, **kw: model(*a, **kw)})()
        x = torch.zeros(q.shape[0], 4, shape[0] * 2, shape[1] * 2)
        return made._pass(run, x, transformer_options=options)

    def peaks(self, found):
        return [int(one.argmax()) for one in found["maps"].flatten(1)]

    def test_each_word_peaks_where_it_was_looked_at(self):
        made = self.capture()
        q, k = self.keyed([3, 7, 0, 12])
        self.run_pass(made, q, k, ["p0"])
        found = made.finish()
        self.assertEqual(found["grid"], (4, 4))
        self.assertEqual(self.peaks(found), [3, 7, 0, 12])

    def test_only_the_positive_rows_count(self):
        q, k = self.keyed([3, 7, 0, 12])
        _, other = self.keyed([1, 1, 1, 1])
        for uuids, keys in ((["n", "p0"], [other, k]), (["p0", "n"], [k, other])):
            made = self.capture()
            self.run_pass(made, torch.cat([q, q]), torch.cat(keys), uuids)
            self.assertEqual(self.peaks(made.finish()), [3, 7, 0, 12], uuids)
        # SAG: a pass of the negative alone, numbered 0. PAG: the positive once more, disturbed.
        made = self.capture()
        self.run_pass(made, q, k, ["p0"])
        self.run_pass(made, q, other, ["n"])
        made._seen = {"p0"}
        run = type("E", (), {"class_obj": None, "__call__": lambda self, *a, **kw: made._call})()
        self.assertIsNone(made._pass(run, torch.zeros(1, 4, 8, 8), transformer_options={"uuids": ["p0"], "cond_or_uncond": [0]}))
        self.assertEqual(self.peaks(made.finish()), [3, 7, 0, 12])

    def test_references_stand_before_the_picture(self):
        made = self.capture()
        q, k = self.keyed([3, 7, 0, 12])
        _, other = self.keyed([1, 1, 1, 1])
        self.run_pass(made, torch.cat([q, q, q, q]), torch.cat([other, k, other, other]), ["p0", "n"])
        self.assertEqual(self.peaks(made.finish()), [3, 7, 0, 12])

    def test_repeated_keys_are_added_up(self):
        q, k = self.keyed([3, 7, 0, 12])
        one, three = self.capture(), self.capture()
        self.run_pass(one, q, k, ["p0"])
        self.run_pass(three, q, k.repeat(1, 3, 1), ["p0"])
        self.assertTrue(torch.allclose(one.finish()["maps"], three.finish()["maps"], atol=1e-6))

    def test_a_pass_with_fewer_layers_is_left_out(self):
        made = self.capture()
        q, k = self.keyed([3, 7, 0, 12])
        _, other = self.keyed([1, 1, 1, 1])
        step = type("E", (), {"__call__": lambda self, keys, layers: outer.run_pass(made, q, keys, ["p0"], layers=layers)})
        outer = self
        for keys, layers in ((other, 1), (k, 3), (other, 1), (k, 3)):
            made._step(step(), keys, layers)
        found = made.finish()
        self.assertEqual(found["steps"], (2, 4))
        self.assertEqual(self.peaks(found), [3, 7, 0, 12])

    def test_two_texts_over_the_steps(self):
        made = self.capture(texts=2)
        q, k = self.keyed([3, 7, 0, 12])
        _, later = self.keyed([3, 7, 0, 5])
        made.texts[1]["units"][3] = {"text": "other", "tag": 3, "places": [3], "known": True}
        self.run_pass(made, q, k, ["p0"])
        self.run_pass(made, q, later, ["p1"])
        found = made.finish()
        self.assertEqual([one["text"] for one in found["words"]], ["w0", "w1", "w2", "other", "w3"])
        self.assertEqual(self.peaks(found), [3, 7, 0, 5, 12])
        self.assertEqual([one["share"] for one in found["words"]], [(0.0, 1.0)] * 3 + [(0.5, 1.0), (0.0, 0.5)])

    def test_layers_of_other_sizes_are_brought_to_the_finest(self):
        made = self.capture()
        q, k = self.keyed([0, 15, 3, 12])
        small_q, small_k = self.keyed([0, 3, 1, 2], size=4)
        self.run_pass(made, q, k, ["p0"])
        self.run_pass(made, small_q, small_k, ["p0"], shape=(2, 2))
        found = made.finish()
        self.assertEqual(found["grid"], (4, 4))
        self.assertEqual(self.peaks(found), [0, 15, 3, 12])

    def test_nothing_read_is_an_error_and_never_an_empty_map(self):
        with self.assertRaises(RuntimeError):
            self.capture().finish()

    def test_head_by_head_gives_the_same(self):
        torch.manual_seed(1)
        q, k = torch.randn(9, 24), torch.randn(5, 24)
        whole = am.scores(q, k, 4, False)
        before, am.MOST_AT_ONCE = am.MOST_AT_ONCE, 1
        try:
            self.assertTrue(torch.allclose(whole, am.scores(q, k, 4, False), atol=1e-6))
        finally:
            am.MOST_AT_ONCE = before
        self.assertTrue(torch.allclose(whole.sum(1), torch.ones(9)))

    def test_an_override_there_before_is_called_once_with_the_same(self):
        made, calls = self.capture(), []

        def previous(func, *args, **kwargs):
            calls.append((args, kwargs))
            return "out"

        q, k = self.keyed([1, 2, 3, 4])
        out = made._override(previous)(plain, q, k, k, 1, mask=None, transformer_options={}, more=5)
        self.assertEqual((out, len(calls)), ("out", 1))
        self.assertIs(calls[0][0][0], q)
        self.assertEqual(calls[0][1], {"mask": None, "transformer_options": {}, "more": 5})

    def test_a_word_of_one_region_has_nothing_in_another(self):
        from nyxdiffusion import regions

        masks = torch.zeros(2, 4, 4)
        masks[0, :, :2] = 1
        masks[1, :, 2:] = 1
        torch.manual_seed(2)
        unit = [{"text": "r", "tag": 0, "places": [1], "known": True}]
        for family in ("", "anima"):
            made = self.capture(family)
            made.inside = [{"units": unit, "length": 4, "share": (0, 1)}] * 2
            if family:
                held = regions.JointRegions(masks, {0: [regions.BASE] * 4 + [0] * 4 + [1] * 4})
                held.watch = made.watch
            else:
                held = regions.Regions(masks, [torch.zeros(1, 4, 8), torch.zeros(1, 4, 8)])
                held.watch = made.watch
            made.regions = held
            made._call = None
            q, k = torch.randn(1, 16, 8), torch.randn(1, 12, 8)
            options = {"uuids": ["p0"], "cond_or_uncond": [0], "activations_shape": [1, 1, 4, 4], "original_shape": [1, 4, 4, 4], "n_heads": 1}

            def model(x, transformer_options):
                if family:
                    made._mark_dit(None, None, None)
                    made._override(held.attend)(plain, q[:, None], k[:, None], k[:, None], 1, skip_reshape=True, transformer_options=options)
                else:
                    made._mark(None, None, None, {})
                    held.attn2_replace(q, k, k, options)

            run = type("E", (), {"class_obj": None, "__call__": lambda self, *a, **kw: model(*a, **kw)})()
            made._pass(run, torch.zeros(1, 4, 8, 8), transformer_options=options)
            found = made.finish()
            self.assertEqual([one["region"] for one in found["words"]], [0] * 4 + [1, 2], family)
            for at, own, other in ((4, slice(0, 2), slice(2, 4)), (5, slice(2, 4), slice(0, 2))):
                one = found["maps"][at]
                self.assertGreater(float(one[:, own].mean()), 50 * float(one[:, other].mean()), family)

    def test_the_picture_of_the_maps(self):
        maps = torch.zeros(2, 2, 3)
        maps[0, 0, 1], maps[1, 1, 2] = 5.0, 0.01
        made = am.picture_of(maps)
        self.assertEqual((made.size, made.mode), ((3, 4), "L"))
        self.assertEqual([made.getpixel((1, 0)), made.getpixel((2, 3)), made.getpixel((0, 0))], [255, 255, 0])


SCRIPT = """
import sys, types
sys.argv = [sys.argv[0], "--cpu"]
sys.path[:0] = [%r, %r]
import torch
import comfy.model_base, comfy.model_patcher, comfy.sample, comfy.samplers, comfy.supported_models, comfy.ops
from nyxdiffusion import attention_maps as am, prompt_syntax, sampling

def tiny(kind):
    torch.manual_seed(0)
    if kind == "sd15":
        config = comfy.supported_models.SD15({"image_size": 32, "in_channels": 4, "out_channels": 4, "model_channels": 32, "num_res_blocks": [1, 1],
            "channel_mult": [1, 2], "transformer_depth": [1, 1], "transformer_depth_output": [1, 1, 1, 1], "transformer_depth_middle": 1, "num_heads": 2,
            "context_dim": 16, "use_spatial_transformer": True, "legacy": False, "use_linear_in_transformer": False, "adm_in_channels": None,
            "use_temporal_attention": False, "dtype": torch.float32})
        model = comfy.model_base.BaseModel(config, device=torch.device("cpu"))
    else:
        config = comfy.supported_models.Anima({"image_model": "anima", "max_img_h": 32, "max_img_w": 32, "max_frames": 4, "in_channels": 16, "out_channels": 16,
            "patch_spatial": 2, "patch_temporal": 1, "model_channels": 64, "num_blocks": 2, "num_heads": 2, "crossattn_emb_channels": 1024,
            "concat_padding_mask": True, "pos_emb_cls": "rope3d", "pos_emb_learnable": False, "pos_emb_interpolation": "crop",
            "min_fps": 1, "max_fps": 30, "use_adaln_lora": False, "rope_h_extrapolation_ratio": 1.0, "rope_w_extrapolation_ratio": 1.0,
            "rope_t_extrapolation_ratio": 1.0, "extra_per_block_abs_pos_emb": False, "rope_enable_fps_modulation": False, "dtype": torch.float32})
        model = comfy.model_base.Anima(config, device=torch.device("cpu"))
    for one in model.parameters():
        torch.nn.init.normal_(one, std=0.05)
    model.eval()
    return comfy.model_patcher.ModelPatcher(model, torch.device("cpu"), torch.device("cpu"))

def run(model, kind, capture=None, steps=4, long=1):
    torch.manual_seed(1)
    if kind == "sd15":
        positive = [[torch.randn(1, 77, 16), {}]]
        negative = [[torch.randn(1, 77 * long, 16), {}]]
        latent = torch.zeros(1, 4, 16, 24)
    else:
        words = lambda: [[torch.randn(1, 9, 1024), {"t5xxl_ids": torch.arange(5, dtype=torch.int), "t5xxl_weights": torch.ones(5)}]]
        positive, negative, latent = words(), words(), torch.zeros(1, 16, 1, 16, 24)
    noise = comfy.sample.prepare_noise(latent, 5)
    if capture is not None:
        model = capture.attach(model)
    with torch.inference_mode():
        return comfy.sample.sample(model, noise, steps, 5.0, "euler", "simple", positive, negative, latent, seed=5, disable_pbar=True)

for kind, family, length in (("sd15", "", 77), ("anima", "anima", 5)):
    model = tiny(kind)
    for name, long in (("plain", 1), ("longer negative", 2)):
        capture = am.Capture(family)
        capture.texts = [{"share": (0.0, 1.0), "length": length, "units": [{"text": "a", "tag": 0, "places": [1], "known": True}, {"text": "b", "tag": 1, "places": [2, 3], "known": True}]}]
        before = run(model, kind, long=long)
        after = run(model, kind, capture, long=long)
        found = capture.finish()
        print(kind, name, bool(torch.equal(before, after)), bool(torch.isfinite(before).all() and before.std() > 0), found["grid"], found["steps"], capture._most, tuple(found["maps"].shape))
"""


@unittest.skipUnless(os.path.isdir(os.path.join(CORE, "comfy")), "ComfyUI's core is not in app/core")
class CoreTest(unittest.TestCase):
    def test_the_pass_is_the_same_with_the_capture_and_every_layer_is_read(self):
        done = subprocess.run([sys.executable, "-c", SCRIPT % (CORE, REPO)], cwd=CORE, capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=600)
        if done.returncode and "No module named" in done.stderr:
            self.skipTest(done.stderr.strip().splitlines()[-1])
        self.assertEqual(done.returncode, 0, done.stderr[-3000:])
        said = [line for line in done.stdout.splitlines() if line.startswith(("sd15", "anima"))]
        self.assertEqual(said, [
            "sd15 plain True True (24, 16) (4, 4) 7 (2, 16, 24)",
            "sd15 longer negative True True (24, 16) (4, 4) 7 (2, 16, 24)",
            "anima plain True True (12, 8) (4, 4) 2 (2, 8, 12)",
            "anima longer negative True True (12, 8) (4, 4) 2 (2, 8, 12)",
        ])


if __name__ == "__main__":
    unittest.main()
