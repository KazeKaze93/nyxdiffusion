"""A LoRA for one region (nyxdiffusion/masked_lora.py), on a tiny model of plain torch layers."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    import torch
except ImportError:
    torch = None

if torch is not None:
    from nyxdiffusion import masked_lora, regions


class LoRAAdapter(object):
    """Stands in for the hosts' weight_adapter.LoRAAdapter: only its name and weights count."""

    def __init__(self, up, down, alpha, mid=None, dora=None, reshape=None):
        self.weights = (up, down, alpha, mid, dora, reshape)


class Full(object):
    """A patch of another kind: it can only say the whole patched weight."""

    def __init__(self, difference):
        self.difference = difference

    def calculate_weight(self, weight, key, strength, strength_model, offset, function, dtype, original):
        return weight + self.difference * strength


@unittest.skipIf(torch is None, "needs torch")
class MaskedLoraTest(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(0)
        self.addCleanup(torch.set_grad_enabled, torch.is_grad_enabled())
        torch.set_grad_enabled(False)
        self.model = torch.nn.Module()
        self.model.diffusion_model = torch.nn.Module()
        dm = self.model.diffusion_model
        dm.conv = torch.nn.Conv2d(4, 6, 3, padding=1)
        dm.proj = torch.nn.Linear(6, 6)
        dm.time_embed = torch.nn.Linear(6, 6)
        dm.attn2 = torch.nn.Module()
        dm.attn2.to_k = torch.nn.Linear(5, 6, bias=False)

    def test_tags_come_out_of_a_regions_words(self):
        words, tags = masked_lora.split_tags("red hair, <lora:Hero v2:0.8>, blue dress <lora:other>")
        self.assertEqual(words, "red hair, blue dress")
        self.assertEqual(tags, [("Hero v2", 0.8), ("other", 1.0)])
        self.assertEqual(masked_lora.split_tags("plain")[1], [])
        self.assertEqual(masked_lora.split_tags("<lora:x:oops>")[1], [("x", 1.0)])

    def test_low_rank_and_whole_frame_keys(self):
        up, down = torch.randn(6, 2), torch.randn(2, 6)
        found, left = masked_lora.deltas({
            "diffusion_model.proj.weight": LoRAAdapter(up, down, 4.0),
            "diffusion_model.time_embed.weight": LoRAAdapter(up, down, None),
            "diffusion_model.proj.bias": ("diff", (torch.zeros(6),)),
        }, 0.5)
        self.assertEqual(sorted(found), ["diffusion_model.proj"])
        self.assertEqual(sorted(left), ["diffusion_model.proj.bias", "diffusion_model.time_embed.weight"])
        delta = found["diffusion_model.proj"]
        x = torch.randn(1, 3, 6)
        expected = x @ (up @ down).t() * (4.0 / 2) * 0.5
        self.assertTrue(torch.allclose(delta(self.model.diffusion_model.proj, x), expected, atol=1e-5))

    def test_another_kind_of_patch_becomes_a_whole_difference(self):
        difference = torch.randn(6, 6)
        layer = self.model.diffusion_model.proj
        found, left = masked_lora.deltas({"diffusion_model.proj.weight": Full(difference)}, 2.0,
                                         weight_of=lambda key: layer.weight)
        x = torch.randn(1, 3, 6)
        expected = x @ (difference * 2.0).t()
        self.assertTrue(torch.allclose(found["diffusion_model.proj"](layer, x).float(), expected, atol=1e-2))

    def _masks(self, height, width):
        return regions.split(width, height, [1, 1], across=True, feather=0.001)

    def test_conv_difference_only_inside_its_region(self):
        conv = self.model.diffusion_model.conv
        up, down = torch.randn(6, 2), torch.randn(2, 4, 3, 3)
        found, _ = masked_lora.deltas({"diffusion_model.conv.weight": LoRAAdapter(up, down, None)}, 1.0)
        made = masked_lora.MaskedLoras(self._masks(8, 8), [found, {}])
        x = torch.randn(2, 4, 8, 8)
        plain = conv(x)
        handles = made.register(self.model, x.shape, [0, 1])
        try:
            hooked = conv(x)
        finally:
            for handle in handles:
                handle.remove()
        full = plain + torch.nn.functional.conv2d(torch.nn.functional.conv2d(x, down, padding=1), up[:, :, None, None])
        # Left half: as the LoRA on the whole frame; right half: as no LoRA at all.
        self.assertTrue(torch.allclose(hooked[..., :4], full[..., :4], atol=1e-4))
        self.assertTrue(torch.allclose(hooked[..., 4:], plain[..., 4:], atol=1e-4))
        # The hooks are gone after the call.
        self.assertTrue(torch.allclose(conv(x), plain))

    def test_image_tokens_follow_the_layer_grid(self):
        proj = self.model.diffusion_model.proj
        up, down = torch.randn(6, 2), torch.randn(2, 6)
        found, _ = masked_lora.deltas({"diffusion_model.proj.weight": LoRAAdapter(up, down, None)}, 1.0)
        made = masked_lora.MaskedLoras(self._masks(8, 8), [{}, found])
        x = torch.randn(1, 16, 6)   # a 4 × 4 grid of an 8 × 8 latent
        plain = proj(x)
        handles = made.register(self.model, (1, 4, 8, 8), [0])
        try:
            hooked = proj(x)
        finally:
            for handle in handles:
                handle.remove()
        grid = (hooked - plain).reshape(4, 4, 6)
        self.assertEqual(float(grid[:, :2].abs().max()), 0.0)
        expected = (x @ (up @ down).t()).reshape(4, 4, 6)
        self.assertTrue(torch.allclose(grid[:, 2:], expected[:, 2:], atol=1e-4))

    def test_context_tokens_of_its_own_words_only(self):
        to_k = self.model.diffusion_model.attn2.to_k
        up, down = torch.randn(6, 2), torch.randn(2, 5)
        found, _ = masked_lora.deltas({"diffusion_model.attn2.to_k.weight": LoRAAdapter(up, down, None)}, 1.0)
        # Region 0 has 3 words, region 1 has 2; the base has 4.
        joined = regions.Regions(self._masks(8, 8), [torch.zeros(1, 3, 5), torch.zeros(1, 2, 5)])
        made = masked_lora.MaskedLoras(self._masks(8, 8), [found, {}], regions=joined)
        context = torch.randn(2, 4 + 3 + 2, 5)   # a conditional and an unconditional row
        plain = to_k(context)
        handles = made.register(self.model, (2, 4, 8, 8), [0, 1])
        try:
            hooked = to_k(context)
        finally:
            for handle in handles:
                handle.remove()
        changed = (hooked - plain).abs().sum(-1)[0] > 1e-6
        self.assertEqual(changed.tolist(), [False] * 4 + [True] * 3 + [False] * 2)
        # The unconditional row has no negative for region 0: nothing of it changes.
        self.assertEqual(float((hooked - plain)[1].abs().max()), 0.0)

    def test_wrapper_calls_the_model_and_takes_the_hooks_off(self):
        proj = self.model.diffusion_model.proj
        found, _ = masked_lora.deltas({"diffusion_model.proj.weight": LoRAAdapter(torch.randn(6, 2), torch.randn(2, 6), None)}, 1.0)
        made = masked_lora.MaskedLoras(self._masks(8, 8), [found, {}])
        seen = []

        def apply_model(x, t, **c):
            seen.append(len(proj._forward_hooks))
            return x

        wrapped = made.wrapper(self.model)
        wrapped(apply_model, {"input": torch.zeros(1, 4, 8, 8), "timestep": 0, "c": {}, "cond_or_uncond": [0]})
        self.assertEqual(seen, [1])
        self.assertEqual(len(proj._forward_hooks), 0)
        self.assertEqual(made.calls["model"], 1)

    def test_text_encoder_hooks_last_for_one_encoding(self):
        proj = self.model.diffusion_model.proj
        found, _ = masked_lora.deltas({"diffusion_model.proj.weight": LoRAAdapter(torch.randn(6, 2), torch.randn(2, 6), None)}, 1.0)
        x = torch.randn(1, 3, 6)
        plain = proj(x)
        with masked_lora.Unmasked(self.model, found) as on:
            self.assertFalse(torch.allclose(proj(x), plain))
        self.assertEqual(on.layers, 1)
        self.assertTrue(torch.allclose(proj(x), plain))

    def test_no_hook_stays_when_a_layer_is_missing(self):
        proj = self.model.diffusion_model.proj
        up, down = torch.randn(6, 2), torch.randn(2, 6)
        found = {"diffusion_model.proj": masked_lora.deltas({"diffusion_model.proj.weight": LoRAAdapter(up, down, None)}, 1.0)[0]["diffusion_model.proj"],
                 "diffusion_model.nowhere": masked_lora.deltas({"diffusion_model.proj.weight": LoRAAdapter(up, down, None)}, 1.0)[0]["diffusion_model.proj"]}
        made = masked_lora.MaskedLoras(self._masks(8, 8), [found, {}])
        with self.assertRaises(AttributeError):
            made.register(self.model, (1, 4, 8, 8), [0])
        self.assertEqual(len(proj._forward_hooks), 0)
        with self.assertRaises(AttributeError):
            with masked_lora.Unmasked(self.model, found):
                pass
        self.assertEqual(len(proj._forward_hooks), 0)

    def test_a_missing_lora_is_an_error(self):
        with self.assertRaises(RuntimeError):
            masked_lora.lora_files(["<lora:nobody:1>"], lambda name: None)
        self.assertEqual(masked_lora.lora_files(["a <lora:Hero:0.7>", "b"], lambda name: "/x/%s.safetensors" % name),
                         [[("/x/Hero.safetensors", 0.7)], []])


if __name__ == "__main__":
    unittest.main()
