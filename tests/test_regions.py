"""Regions (nyxdiffusion/regions.py): masks, joined contexts and attention biases, on small tensors."""
import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    import torch
except ImportError:  # the core is tested without torch elsewhere; regions need it
    torch = None

if torch is not None:
    from nyxdiffusion import regions


@unittest.skipIf(torch is None, "regions need torch")
class RegionsTest(unittest.TestCase):
    def test_two_columns_cover_the_frame_with_a_soft_border(self):
        masks = regions.split(100, 40, [1, 1], across=True, feather=0.1)
        self.assertEqual(tuple(masks.shape), (2, 40, 100))
        left, right = masks[0, 0], masks[1, 0]
        self.assertEqual((float(left[0]), float(left[99])), (1.0, 0.0))
        self.assertEqual((float(right[0]), float(right[99])), (0.0, 1.0))
        # The border is a ramp, not a step, and the two halves share it.
        self.assertTrue(0.0 < float(left[50]) < 1.0 and 0.0 < float(right[50]) < 1.0)
        self.assertTrue(bool((left[1:] <= left[:-1]).all()))
        # Rows: one over the other.
        rows = regions.split(30, 60, [1, 2], across=False)
        self.assertEqual(float(rows[0, 0, 0]), 1.0)
        self.assertEqual(float(rows[1, -1, 0]), 1.0)

    def test_the_grid_of_a_layer_follows_the_latent(self):
        # 896 × 1152 pictures: a latent of 144 rows and 112 columns, then halves.
        self.assertEqual(regions.layer_size(144 * 112, 144, 112), (144, 112))
        self.assertEqual(regions.layer_size(72 * 56, 144, 112), (72, 56))
        self.assertEqual(regions.layer_size(36 * 28, 144, 112), (36, 28))
        # Finished at 1.5×: 1344 × 1728, a latent of 216 × 168.
        self.assertEqual(regions.layer_size(108 * 84, 216, 168), (108, 84))
        self.assertEqual(regions.layer_size(54 * 42, 216, 168), (54, 42))

    def region_set(self, **given):
        masks = regions.split(8, 4, [1, 1], feather=0.01)
        positive = [torch.full((1, 5, 6), 1.0), torch.full((1, 7, 6), 2.0)]
        negative = [None, torch.full((1, 3, 6), -2.0)]
        return regions.Regions(masks, positive, negative, **given)

    def test_the_context_is_the_base_and_every_region_by_kind(self):
        found = self.region_set()
        self.assertEqual(found.slots, [5, 7])
        base = torch.arange(2 * 4 * 6, dtype=torch.float32).reshape(2, 4, 6)
        context = torch.cat([base, base + 1000], 0)       # two pictures, unconditional rows first
        options = {"cond_or_uncond": [1, 0]}
        _, joined, value = found.attn2_patch(None, context, context, options)
        self.assertEqual(tuple(joined.shape), (4, 4 + 5 + 7, 6))
        self.assertTrue(torch.equal(joined, value))
        self.assertTrue(torch.equal(joined[:, :4], context))                     # the bases stay as they were
        self.assertTrue(bool((joined[:2, 4:9] == 0).all()))                      # no negative for region 0
        self.assertTrue(bool((joined[:2, 9:12] == -2).all()) and bool((joined[:2, 12:] == 0).all()))
        self.assertTrue(bool((joined[2:, 4:9] == 1).all()) and bool((joined[2:, 9:] == 2).all()))
        self.assertEqual(options["nyxd_base_tokens"], 4)
        self.assertEqual(found.owners(4, 1), [-1] * 4 + [-2] * 5 + [1] * 3 + [-2] * 4)
        self.assertEqual(found.owners(4, 0), [-1] * 4 + [0] * 5 + [1] * 7)

    def test_an_image_token_sees_the_base_and_only_its_own_region(self):
        found = self.region_set()
        options = {"original_shape": [1, 4, 4, 8]}
        owners = found.owners(2, 0)
        bias = found.cross_bias(32, owners, options, "cpu", torch.float32)[0, 0]     # (image tokens, context)
        left, right = 0, 7      # the first and the last column of the first row
        self.assertTrue(bool((bias[:, :2] == 0).all()))                               # the base: everywhere
        self.assertAlmostEqual(float(bias[left, 2]), 0.0, places=4)                  # region 0 at the left
        self.assertLess(float(bias[left, 2 + 5]), -9.0)                              # region 1 not at the left
        self.assertLess(float(bias[right, 2]), -9.0)
        self.assertAlmostEqual(float(bias[right, 2 + 5]), 0.0, places=4)
        with_pads = found.cross_bias(32, found.owners(2, 1), options, "cpu", torch.float32)[0, 0]
        self.assertTrue(bool((with_pads[:, 2:7] == regions.FAR).all()))             # filler tokens: nowhere

    def test_attention_over_the_joined_context_keeps_the_regions_apart(self):
        found = self.region_set()
        heads, inner = 2, 6
        options = {"original_shape": [1, 4, 4, 8], "cond_or_uncond": [0], "n_heads": heads, "nyxd_base_tokens": 2}
        q = torch.zeros((1, 32, inner))
        k = torch.zeros((1, 2 + 5 + 7, inner))
        v = torch.zeros((1, 2 + 5 + 7, inner))
        v[0, 2:7] = 1.0      # what region 0 says
        v[0, 7:] = -1.0      # what region 1 says
        out = found.attn2_replace(q, k, v, options)
        self.assertEqual(tuple(out.shape), (1, 32, inner))
        # With equal scores, the left gets region 0 and the base, never region 1: the result
        # leans positive at the left and negative at the right.
        self.assertGreater(float(out[0, 0].mean()), 0.5)
        self.assertLess(float(out[0, 7].mean()), -0.5)
        self.assertTrue(bool(torch.isfinite(out).all()))

    def test_self_attention_is_bounded_between_regions_in_the_early_steps(self):
        found = self.region_set(bound=3.0, bound_until=5.0)
        options = {"original_shape": [1, 4, 4, 8], "n_heads": 2, "sigmas": torch.tensor([10.0])}
        bias = found.self_bias(32, options, "cpu", torch.float32)[0, 0]
        self.assertAlmostEqual(float(bias[0, 0]), 0.0, places=4)           # a region with itself
        self.assertAlmostEqual(float(bias[0, 7]), -3.0, places=3)          # far left to far right
        self.assertTrue(torch.allclose(bias, bias.t()))
        q = torch.randn((1, 32, 6))
        found.attn1_replace(q, q, q, options)
        self.assertEqual(found.calls["bounded"], 1)
        options["sigmas"] = torch.tensor([1.0])                              # a late step: plain
        plain = found.attn1_replace(q, q, q, options)
        self.assertEqual(found.calls["bounded"], 1)
        expected = torch.nn.functional.scaled_dot_product_attention(q.reshape(1, 32, 2, 3).transpose(1, 2), q.reshape(1, 32, 2, 3).transpose(1, 2),
                                                                      q.reshape(1, 32, 2, 3).transpose(1, 2))
        self.assertTrue(torch.allclose(plain, expected.transpose(1, 2).reshape(1, 32, 6), atol=1e-6))

    def test_the_patches_go_on_every_transformer_block(self):
        class Block(list):
            pass

        class Transformer(object):
            def __init__(self, count):
                self.transformer_blocks = [object()] * count

        class Model(object):
            input_blocks = [Block([object()]), Block([object(), Transformer(2)])]
            middle_block = Block([Transformer(1)])
            output_blocks = [Block([Transformer(3)])]

        class Patcher(object):
            def __init__(self):
                self.calls = []

            def set_model_attn2_patch(self, patch):
                self.calls.append(("attn2_patch",))

            def set_model_attn2_replace(self, patch, name, number, index):
                self.calls.append(("attn2", name, number, index))

            def set_model_attn1_replace(self, patch, name, number, index):
                self.calls.append(("attn1", name, number, index))

        patcher = Patcher()
        self.assertEqual(self.region_set(bound=1.0).apply(patcher, Model()), 6)
        self.assertIn(("attn2", "input", 1, 1), patcher.calls)
        self.assertIn(("attn1", "middle", 0, 0), patcher.calls)
        self.assertIn(("attn2", "output", 0, 2), patcher.calls)
        plain = Patcher()
        self.region_set().apply(plain, Model())
        self.assertFalse([call for call in plain.calls if call[0] == "attn1"])    # no bound: self-attention untouched

    def test_the_regions_of_a_request_are_made_usable(self):
        self.assertIsNone(regions.clean(None))
        self.assertIsNone(regions.clean({"prompts": ["only one"]}))
        found = regions.clean({"prompts": ["a", "b", 3], "ratios": [2, "x"], "negatives": ["n"], "strength": 9, "bound": -1, "across": False})
        self.assertEqual(found, {"layout": "bands", "across": False, "ratios": [1.0, 1.0], "prompts": ["a", "b"], "negatives": ["n", ""],
                                 "strength": 2.0, "bound": 0.0, "until": 0.4})
        self.assertEqual(len(regions.clean({"prompts": ["x"] * 9})["prompts"]), regions.MOST_REGIONS)

    @staticmethod
    def painted(width, height, boxes):
        """A painted map as the page sends it: each box (part, left, top, right, bottom) filled with the part's number."""
        import base64
        import io

        from PIL import Image, ImageDraw

        image = Image.new("L", (width, height), 0)
        draw = ImageDraw.Draw(image)
        for number, left, top, right, bottom in boxes:
            draw.rectangle([left, top, right - 1, bottom - 1], fill=number)
        buffer = io.BytesIO()
        image.save(buffer, "PNG")
        return base64.b64encode(buffer.getvalue()).decode("ascii")

    def test_each_kind_of_regions_gives_its_masks(self):
        from PIL import Image, ImageDraw

        bands = regions.clean({"prompts": ["a", "b", "c"], "ratios": [1, 1, 2]})
        self.assertEqual(tuple(regions.masks(bands, 40, 20).shape), (3, 20, 40))

        grid = regions.clean({"layout": "grid", "prompts": ["tl", "tr", "bl", "br"], "ratios": [0.25, 0.75, 9]})
        self.assertEqual(grid["ratios"], [0.25, 0.75])
        made = regions.masks(grid, 80, 40)
        self.assertEqual(tuple(made.shape), (4, 40, 80))
        # The top-left cell covers the top-left corner and nothing of the bottom right.
        self.assertGreater(float(made[0, 2, 2]), 0.99)
        self.assertLess(float(made[0, 38, 78]), 0.01)
        self.assertGreater(float(made[3, 38, 78]), 0.99)
        # The column split at a quarter of the width, the row split at three quarters of the height.
        self.assertGreater(float(made[1, 5, 30]), 0.9)
        self.assertGreater(float(made[2, 35, 5]), 0.9)

        # A painted map: part 1 on the left, part 2 on the right, ground in the middle.
        painted = regions.clean({"layout": "paint", "prompts": ["one", "two"], "ratios": [5, 5],
                                 "map": self.painted(20, 10, [(1, 0, 0, 6, 10), (2, 14, 0, 20, 10)])})
        self.assertEqual(painted["layout"], "paint")
        made = regions.masks(painted, 40, 20, feather=0.0)
        self.assertEqual(tuple(made.shape), (2, 20, 40))
        self.assertEqual(float(made[0, 10, 2]), 1.0)
        self.assertEqual(float(made[1, 10, 37]), 1.0)
        self.assertEqual(float(made[0, 10, 37]), 0.0)
        # Ground no part covers is 0 in every mask.
        self.assertEqual(float(made[:, 10, 20].sum()), 0.0)
        soft = regions.masks(painted, 40, 20)
        self.assertTrue(0.0 < float(soft[0, 10, 12]) < 1.0)   # the border is softened

        def place(box, size):
            mask = Image.new("L", size, 0)
            ImageDraw.Draw(mask).rectangle(box, fill=255)
            return mask

        # owner_of finds the right part in a grid and in a painted map.
        self.assertEqual(regions.owner_of(place([60, 32, 70, 38], (80, 40)), grid), 3)
        self.assertEqual(regions.owner_of(place([2, 2, 10, 10], (80, 40)), grid), 0)
        self.assertEqual(regions.owner_of(place([30, 5, 38, 15], (40, 20)), painted), 1)
        self.assertEqual(regions.owner_of(place([18, 5, 21, 15], (40, 20)), painted), -1)

    def test_regions_that_cannot_be_used_are_refused_with_a_reason(self):
        self.assertEqual(regions.problem({"layout": "grid", "prompts": ["a", "b", "c"]}), "A grid has four regions.")
        self.assertIsNone(regions.clean({"layout": "grid", "prompts": ["a", "b", "c"]}))
        self.assertEqual(regions.problem({"layout": "paint", "prompts": ["a", "b"], "map": "not a png"}),
                         "The painted parts could not be read: paint them again.")
        # Part 2 has a single pixel of 400: under half a percent.
        thin = self.painted(20, 20, [(1, 0, 0, 10, 20), (2, 15, 0, 16, 1)])
        self.assertEqual(regions.problem({"layout": "paint", "prompts": ["a", "b"], "map": thin}), "Region 2 has nothing painted.")
        self.assertIsNone(regions.clean({"layout": "paint", "prompts": ["a", "b"], "map": thin}))
        self.assertEqual(regions.problem({"prompts": ["a", "b"]}), "")
        self.assertEqual(regions.problem(None), "")

    def test_the_region_check_reads_grid_cells_and_painted_parts(self):
        from nyxdiffusion import region_check

        grid = regions.clean({"layout": "grid", "prompts": ["tl", "tr", "bl", "br"], "ratios": [0.5, 0.5]})
        self.assertEqual(region_check.boxes(100, 60, grid), [(0, 0, 50, 30), (50, 0, 100, 30), (0, 30, 50, 60), (50, 30, 100, 60)])
        self.assertEqual(region_check.owner((75, 45), 100, 60, grid), 3)
        painted = regions.clean({"layout": "paint", "prompts": ["one", "two"],
                                 "map": self.painted(20, 10, [(1, 0, 0, 6, 10), (2, 14, 2, 20, 8)])})
        self.assertEqual(region_check.boxes(20, 10, painted), [(0, 0, 6, 10), (14, 2, 20, 8)])
        self.assertEqual(region_check.owner((10, 5), 20, 10, painted), -1)
        self.assertEqual(region_check.owner((16, 5), 20, 10, painted), 1)

    def test_details_get_the_words_of_the_region_they_are_in(self):
        from PIL import Image, ImageDraw

        from nyxdiffusion import detail

        given = regions.clean({"prompts": ["red hair, blue dress", "blonde hair, black suit"], "negatives": ["", "dress"]})
        self.assertEqual(regions.spans([1, 3]), [(0.0, 0.25), (0.25, 1.0)])

        def place(left):
            mask = Image.new("L", (100, 60), 0)
            ImageDraw.Draw(mask).rectangle([left, 10, left + 20, 30], fill=255)
            return mask

        self.assertEqual(regions.owner_of(place(5), given), 0)
        self.assertEqual(regions.owner_of(place(70), given), 1)
        self.assertEqual(regions.owner_of(Image.new("L", (100, 60), 0), given), -1)
        self.assertEqual(regions.words_for(given, 1, "2girls, white background", "lowres"),
                         ("2girls, white background, blonde hair, black suit", "lowres, dress"))
        self.assertEqual(regions.words_for(given, -1, "base", "neg"), ("base", "neg"))

        asked = []

        def repaint(image, mask, params, how):
            asked.append((params["prompt"], params["negative"], how["prompt"]))
            return image, ""

        steps = [{"name": "face", "model": "face.pt", "confidence": 0.3, "top": 0, "grow": 0, "strength": 0.3}]
        params = {"prompt": "2girls", "negative": "lowres", "seed": 5, "regions": given}
        image = Image.new("RGB", (100, 60))
        _, report = detail.run(image, params, repaint, steps, finder=lambda *_: [(0.9, place(70)), (0.8, place(5))])
        self.assertEqual(asked, [("2girls, blonde hair, black suit", "lowres, dress", "2girls, blonde hair, black suit"),
                                 ("2girls, red hair, blue dress", "lowres", "2girls, red hair, blue dress")])
        self.assertEqual(report[0]["regions"], [1, 0])

    def joint(self):
        # Two regions, left and right, on a picture of 2 × 4 tokens; text: 3 base, 2 + 2 regions.
        masks = regions.split(4, 2, [1, 1], feather=0.01)
        owners = regions.text_owners([3, 2, 2], pad_front=2)
        self.assertEqual(owners, [-1, -1, -1, -1, -1, 0, 0, 1, 1])
        return regions.JointRegions(masks, {0: owners, 1: regions.text_owners([3, 0, 0], pad_front=6)}, picture_tokens=8)

    def test_a_diffusion_transformer_call_is_told_by_its_lengths(self):
        found = self.joint()
        self.assertEqual(found.form_of(0, 17, 17), "joint")
        self.assertEqual(found.form_of(0, 9, 9), "text")
        self.assertEqual(found.form_of(0, 9, 10), None)
        self.assertEqual(found.form_of(0, 8, 8), None)          # picture alone: left as it is
        self.assertEqual(found.form_of(0, 8, 9), "cross")       # a cross-attention of its own (Anima)
        self.assertEqual(found.form_of(1, 17, 17), "joint")
        # As many text tokens as picture tokens: text alone cannot be told from picture alone.
        same = regions.JointRegions(regions.split(4, 2, [1, 1]), {0: regions.text_owners([4, 2, 2])}, picture_tokens=8)
        self.assertEqual((same.form_of(0, 8, 8), same.form_of(0, 16, 16)), (None, "joint"))

    def test_anima_does_not_hold_its_regions_firmly(self):
        # On Anima, leaning a picture token towards its region's words breaks the picture;
        # FLUX.2 and Z-Image take it. The strength given is kept for them and dropped for Anima.
        from unittest import mock

        from nyxdiffusion.comfy import ComfyHost

        class Patcher(object):
            def __init__(self):
                self.model = mock.Mock(diffusion_model=object())
                self.model_options = {}

            def clone(self):
                return self

        def conditioning(text):
            return [[torch.zeros(1, 2, 8), {}]]

        given = {"layout": "bands", "across": True, "ratios": [1, 1], "prompts": ["red hair", "blue hair"],
                 "negatives": ["", ""], "strength": 0.5, "bound": 2.0, "until": 0.4}
        made = {}
        real = regions.JointRegions

        def record(*args, **kwargs):
            made["strength"] = kwargs.get("strength")
            return real(*args, **kwargs)

        with mock.patch.object(regions, "JointRegions", side_effect=record):
            for family, strength in (("anima", 0.0), ("zimage", 0.5), ("flux2klein", 0.5), ("krea2", 0.5), ("mossimage", 0.5)):
                ComfyHost._joint_regional(family, Patcher(), conditioning("a"), conditioning(""), given, 64, 64, conditioning)
                self.assertEqual(made["strength"], strength, family)

    def test_picture_and_text_see_each_other_by_region(self):
        found = self.joint()
        bias = found.bias(0, "joint", "cpu", torch.float32)[0, 0]       # (17, 17): text 9, then picture 8
        left, right = 9 + 0, 9 + 3                                       # picture tokens: first row, far left and far right
        self.assertTrue(bool((bias[left, :5] == 0).all()))               # the base: everywhere
        self.assertAlmostEqual(float(bias[left, 5]), 0.0, places=4)      # region 0 at the left
        self.assertLess(float(bias[left, 7]), -9.0)                      # region 1 not at the left
        self.assertLess(float(bias[right, 5]), -9.0)
        self.assertAlmostEqual(float(bias[right, 7]), 0.0, places=4)
        self.assertTrue(bool((bias[:, 9:] == 0).all()))                  # anything to the picture: as it was
        self.assertEqual(float(bias[5, 7]), regions.FAR)                 # region 0's words do not see region 1's
        self.assertEqual(float(bias[5, 0]), 0.0)                         # but see the base
        self.assertEqual(float(bias[0, 5]), regions.FAR)                 # the base does not see the regions

    def test_the_override_adds_the_bias_and_leaves_other_calls_alone(self):
        found = self.joint()
        q = torch.zeros((2, 1, 17, 4))
        v = torch.zeros((2, 1, 17, 4))
        v[:, :, 5:7] = 1.0     # region 0's words
        v[:, :, 7:9] = -1.0    # region 1's words
        options = {"cond_or_uncond": [1, 0]}
        out = found.attend(None, q, q, v, 1, skip_reshape=True, transformer_options=options)
        self.assertEqual(tuple(out.shape), (2, 17, 4))
        self.assertEqual(found.calls["joint"], 1)
        # The conditional row: the left of the picture leans to region 0, the right to region 1.
        self.assertGreater(float(out[1, 9].mean()), 0.0)
        self.assertLess(float(out[1, 12].mean()), 0.0)
        plain = []
        found.attend(lambda *args, **kwargs: plain.append(True), q[:, :, :7], q[:, :, :7], v[:, :, :7], 1,
                     skip_reshape=True, transformer_options=options)
        self.assertEqual((plain, found.calls["plain"]), ([True], 1))

    def test_a_deep_copy_of_the_model_options_shares_the_patches(self):
        # reForge's UnetPatcher.clone() deep-copies model_options; the patches' bound methods
        # must survive that (they hold the torch module, which cannot be copied).
        import copy

        found, joint = self.region_set(), self.joint()
        options = {"transformer_options": {"patches": {"attn2_patch": [found.attn2_patch]},
                                           "optimized_attention_override": joint.attend}}
        made = copy.deepcopy(options)
        self.assertIs(made["transformer_options"]["patches"]["attn2_patch"][0].__self__, found)
        self.assertIs(made["transformer_options"]["optimized_attention_override"].__self__, joint)

    def test_a_region_without_words_is_refused(self):
        with self.assertRaises(ValueError):
            regions.Regions(regions.split(8, 4, [1, 1]), [torch.zeros((1, 3, 6))])


if __name__ == "__main__":
    unittest.main()
