"""Sampling options (nyxdiffusion/sampling.py): off unless asked for, cleaned, refused where they
cannot work, and handed to the host's own nodes in a fixed order."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import sampling  # noqa: E402


class SamplingTest(unittest.TestCase):
    def test_off_unless_asked_for(self):
        self.assertIsNone(sampling.clean(None))
        self.assertIsNone(sampling.clean({}))
        self.assertIsNone(sampling.clean({"hypertile": False, "freeu": None}))
        self.assertIsNone(sampling.clean({"hypertile": "yes"}))
        self.assertIsNone(sampling.clean({"unknown": True}))

    def test_true_takes_the_defaults(self):
        made = sampling.clean(dict((name, True) for name in sampling.ORDER))
        # HyperTile's depth is 1, not the node's 0, which does nothing on SDXL.
        self.assertEqual(made["hypertile"], {"tile_size": 256, "swap_size": 2, "max_depth": 1, "scale_depth": False})
        self.assertEqual(made["freeu"], {"b1": 1.3, "b2": 1.4, "s1": 0.9, "s2": 0.2})
        self.assertEqual(made["fresca"], {"scale_low": 1.0, "scale_high": 1.25, "freq_cutoff": 20})
        self.assertEqual(made["sag"], {"scale": 0.5, "blur_sigma": 2.0})
        self.assertEqual(made["pag"], {"scale": 3.0})
        self.assertEqual(made["apg"], {"eta": 1.0, "norm_threshold": 5.0, "momentum": 0.0})
        self.assertEqual(made["tcfg"], {})
        self.assertEqual(made["perpneg"], {"neg_scale": 1.0})
        self.assertEqual(made["deepshrink"], {"block_number": 3, "downscale_factor": 2.0, "start_percent": 0.0, "end_percent": 0.35,
                                              "downscale_after_skip": True, "downscale_method": "bicubic", "upscale_method": "bicubic"})

    def test_a_setting_with_a_list_takes_only_its_values(self):
        made = sampling.clean({"deepshrink": {"downscale_method": "area", "upscale_method": "sideways",
                                              "downscale_after_skip": False, "block_number": 99}})["deepshrink"]
        self.assertEqual((made["downscale_method"], made["upscale_method"]), ("area", "bicubic"))
        self.assertIs(made["downscale_after_skip"], False)   # a switch that is on by default can be turned off
        self.assertEqual(made["block_number"], 32)
        self.assertIs(sampling.clean({"deepshrink": {"downscale_after_skip": "no"}})["deepshrink"]["downscale_after_skip"], True)
        self.assertEqual(sampling.unet_only(sampling.clean({"deepshrink": True})), ["deepshrink"])

    def test_settings_are_kept_in_their_limits(self):
        made = sampling.clean({"hypertile": {"tile_size": 99999, "swap_size": 0, "max_depth": 3.6, "scale_depth": True},
                               "freeu": {"b1": 50, "s2": -1},
                               "sag": {"scale": -9, "blur_sigma": "x"},
                               "fresca": {"freq_cutoff": 7.7},
                               "apg": {"momentum": 3.0}})
        self.assertEqual(made["hypertile"], {"tile_size": 2048, "swap_size": 1, "max_depth": 4, "scale_depth": True})
        self.assertEqual(made["freeu"], {"b1": 10.0, "b2": 1.4, "s1": 0.9, "s2": 0.0})
        self.assertEqual(made["sag"], {"scale": -2.0, "blur_sigma": 2.0})
        self.assertEqual(made["fresca"]["freq_cutoff"], 8)
        self.assertEqual(made["apg"]["momentum"], 1.0)
        made = sampling.clean({"hypertile": {"tile_size": True, "swap_size": float("nan"), "scale_depth": "true"}})["hypertile"]
        self.assertEqual(made, {"tile_size": 256, "swap_size": 2, "max_depth": 1, "scale_depth": False})

    def test_which_work_on_a_unet_only(self):
        self.assertEqual(sampling.unet_only(sampling.clean({"apg": True, "tcfg": True, "fresca": True})), [])
        self.assertEqual(sampling.unet_only(sampling.clean({"pag": True, "apg": True, "hypertile": True})), ["hypertile", "pag"])

    def test_refused_with_what_they_cannot_go_with(self):
        two = {"prompts": ["red hair", "blonde hair"], "bound": 0.0}
        with_lora = dict(two, prompts=["a <lora:Hero:1>", "b"])
        on = sampling.clean({"hypertile": True})
        self.assertIsNone(sampling.conflict({"sampling": on, "regions": two}))
        self.assertIsNone(sampling.conflict({"regions": with_lora}))
        self.assertIn("LoRA", sampling.conflict({"sampling": on, "regions": with_lora}))
        self.assertIn("bounded", sampling.conflict({"sampling": on, "regions": dict(two, bound=2.0)}))
        # SAG and PAG replace self-attention in the middle block too; the rest go with anything.
        self.assertIn("PAG", sampling.conflict({"sampling": sampling.clean({"pag": True}), "regions": dict(two, bound=2.0)}))
        self.assertIn("SAG", sampling.conflict({"sampling": sampling.clean({"sag": True}), "regions": dict(two, bound=2.0)}))
        self.assertIsNone(sampling.conflict({"sampling": sampling.clean({"pag": True}), "regions": with_lora}))
        self.assertIsNone(sampling.conflict({"sampling": sampling.clean({"freeu": True, "apg": True}), "regions": dict(with_lora, bound=2.0)}))

    def test_applied_through_the_hosts_nodes_in_order(self):
        calls = []

        def node(module, kind, model, settings):
            calls.append((module, kind, model, settings))
            return model + "+" + kind

        self.assertEqual(sampling.apply("model", None, node=node), "model")
        self.assertEqual(calls, [])
        options = sampling.clean({"tcfg": True, "sag": {"scale": 0.7}, "apg": True, "freeu": True})
        self.assertEqual(sampling.apply("model", options, node=node), "model+FreeU_V2+SelfAttentionGuidance+APG+TCFG")
        self.assertEqual(calls[1], ("nodes_sag", "SelfAttentionGuidance", "model+FreeU_V2", {"scale": 0.7, "blur_sigma": 2.0}))
        self.assertEqual([one[0] for one in calls], ["nodes_freelunch", "nodes_sag", "nodes_apg", "nodes_tcfg"])
        self.assertEqual([label for label, _ in sampling.applied(options)], ["FreeU", "SAG", "APG", "TCFG"])
        with self.assertRaises(RuntimeError):
            sampling.apply("model", options)

    def test_sag_beside_regions_reads_the_negative_of_the_regions(self):
        """[GEN-064] SAG runs the negative once more, alone: numbered 0 then, as the positive is. It
        was given the regions' own words where their negatives belong."""
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        from nyxdiffusion import regions

        class Model:
            def __init__(self):
                self.model_options = {"transformer_options": {"patches": "kept"}, "sampler_post_cfg_function": ["first"]}

        found = regions.Regions(regions.split(8, 4, [1, 1]), [torch.full((1, 5, 6), 1.0), torch.full((1, 5, 6), 2.0)],
                                [torch.full((1, 5, 6), -1.0), torch.full((1, 5, 6), -2.0)])
        seen = []

        def pass_of(options, kinds):
            # As calc_cond_batch: the numbers of the call beside what the options carry.
            given = dict(options["transformer_options"], cond_or_uncond=kinds)
            context = torch.zeros((len(kinds), 4, 6))
            joined = found.attn2_patch(None, context, context, given)[1]
            return [float(row[4, 0]) for row in joined], regions.kinds_of(given)

        def node(module, kind, model, settings):
            def sag(args):
                seen.append((pass_of(args["model_options"], [0]), args["model_options"]["transformer_options"]["patches"]))
                return "drawn"
            model.model_options["sampler_post_cfg_function"] = model.model_options["sampler_post_cfg_function"] + [sag]
            return model

        model = sampling.apply(Model(), sampling.clean({"sag": True}), node=node)
        self.assertEqual(model.model_options["sampler_post_cfg_function"][0], "first")
        self.assertEqual(model.model_options["sampler_post_cfg_function"][-1]({"model_options": model.model_options}), "drawn")
        self.assertEqual(seen, [(([-1.0], [1]), "kept")])
        # The passes of the picture itself are told by their own numbers, as before.
        self.assertEqual(pass_of(model.model_options, [1, 0]), ([-1.0, 1.0], [1, 0]))

    def test_hypertile_keeps_every_tile_to_its_own_place(self):
        """[GEN-060] Each tile attended to a band of rows from elsewhere, and a picture that is not
        square was cut by its width taken for its height: bands lay over the finished picture."""
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")

        class Model:
            def clone(self):
                return self

            def set_model_attn1_patch(self, patch):
                self.tiles_in = patch

            def set_model_attn1_output_patch(self, patch):
                self.tiles_out = patch

        def node(module, kind, model, settings):
            self.fail("ComfyUI's own node cuts the asking side alone.")

        # The latent of a Hires fix of 1248 x 1824, a wide one, a square, and one whose half is rounded up.
        for height, width in ((228, 156), (156, 228), (128, 128), (255, 192)):
            model = sampling.apply(Model(), sampling.clean({"hypertile": True}), node=node)
            place = {"original_shape": [2, 4, height, width]}
            rows, columns = (height + 1) // 2, (width + 1) // 2
            down, across = torch.meshgrid(torch.arange(rows), torch.arange(columns), indexing="ij")
            whole = torch.stack([down, across], -1).reshape(1, -1, 2).repeat(2, 1, 1)
            q, k, v = model.tiles_in(whole, whole, whole, place)
            self.assertGreater(q.shape[0], 2, (height, width))
            self.assertTrue(torch.equal(q, k) and torch.equal(q, v))
            for tile in q:
                spans = [int(tile[:, side].max() - tile[:, side].min()) + 1 for side in (0, 1)]
                self.assertEqual(spans[0] * spans[1], tile.shape[0], "a tile is one whole rectangle")
            self.assertTrue(torch.equal(model.tiles_out(q, place), whole))
            # The words of a cross layer go whole to every tile; a layer too deep is left as it is.
            words = torch.zeros(2, 77, 2)
            self.assertEqual(tuple(model.tiles_in(whole, words, words, place)[1].shape), (q.shape[0], 77, 2))
            model.tiles_out(q, place)
            deep = torch.zeros(2, 35, 2)
            self.assertIs(model.tiles_in(deep, deep, deep, place)[0], deep)
            self.assertIs(model.tiles_out(deep, place), deep)

    def test_perp_neg_takes_out_the_negatives_part_along_the_prompt(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        x = torch.zeros(1, 2, 1, 1)
        empty = torch.zeros(1, 2, 1, 1)
        positive = torch.tensor([1.0, 0.0]).reshape(1, 2, 1, 1)
        along = torch.tensor([2.0, 0.0]).reshape(1, 2, 1, 1)       # a negative along the prompt
        across = torch.tensor([0.0, 3.0]).reshape(1, 2, 1, 1)      # a negative across it
        # Along: nothing of it is left, the result is plain guidance towards the prompt.
        noise = sampling.perp_neg(x, positive, along, empty, 1.0, 5.0)
        self.assertTrue(torch.allclose(x - noise, empty + 5.0 * positive))
        # Across: all of it is pushed away from.
        noise = sampling.perp_neg(x, positive, across, empty, 1.0, 5.0)
        self.assertTrue(torch.allclose(x - noise, empty + 5.0 * (positive - across)))

    def test_perp_neg_goes_on_through_the_hosts_helpers(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        calls = []

        class Model(object):
            def __init__(self):
                self.function = None

            def clone(self):
                calls.append("clone")
                return Model()

            def set_model_sampler_cfg_function(self, function):
                self.function = function

        inner = type("Inner", (), {"extra_conds": staticmethod(lambda **kwargs: {})})()
        helpers = {"convert_cond": lambda given: calls.append(("convert", given)) or ["converted"],
                   "encode_model_conds": lambda extra, conds, x, device, kind: calls.append(("encode", conds, kind)) or ["encoded"],
                   "calc_cond_batch": lambda model, conds, x, sigma, options: calls.append(("calc", conds)) or [torch.zeros_like(x)]}
        made = sampling.apply(Model(), sampling.clean({"perpneg": True}), empty=lambda: "EMPTY", helpers=helpers)
        self.assertEqual(calls[:2], ["clone", ("convert", "EMPTY")])
        x = torch.zeros(1, 2, 1, 1)
        positive = torch.tensor([1.0, 0.0]).reshape(1, 2, 1, 1)
        args = {"input": x, "sigma": 1.0, "model": inner, "model_options": {}, "cond_scale": 5.0,
                "cond_denoised": positive, "uncond_denoised": torch.tensor([0.0, 3.0]).reshape(1, 2, 1, 1)}
        self.assertTrue(torch.allclose(x - made.function(args), 5.0 * (positive - args["uncond_denoised"])))
        self.assertIn(("encode", ["converted"], "negative"), calls)
        self.assertIn(("calc", [["encoded"]]), calls)
        # CFG 1, no negative pass: the prompt's prediction as it is, no extra pass.
        before = len(calls)
        self.assertTrue(torch.allclose(x - made.function(dict(args, uncond_denoised=None)), positive))
        self.assertEqual(len(calls), before)
        with self.assertRaises(RuntimeError):
            sampling.apply(Model(), sampling.clean({"perpneg": True}), node=lambda *a: None)

    def test_perp_neg_is_refused_with_regions(self):
        on = sampling.clean({"perpneg": True})
        self.assertIn("Perp-Neg", sampling.conflict({"sampling": on, "regions": {"prompts": ["a", "b"], "bound": 0.0}}))
        self.assertIsNone(sampling.conflict({"sampling": on}))

    def test_skip_layer_guidance_is_for_diffusion_transformers(self):
        on = sampling.clean({"slg": True, "apg": True})
        self.assertEqual(on["slg"], {"scale": 3.0, "block": -1, "count": 3, "start_percent": 0.0, "end_percent": 0.15})
        self.assertEqual((sampling.dit_only(on), sampling.unet_only(on)), (["slg"], []))
        self.assertEqual(sampling.clean({"slg": {"block": 99, "count": 0}})["slg"]["block"], 63)
        # Without a family (reForge, or a UNet model) it is refused, not left out.
        with self.assertRaises(RuntimeError):
            sampling.apply("model", on, node=lambda *a: a[2])
        blocks = type("Net", (), {"blocks": [0] * 28, "layers": [0] * 30, "single_blocks": [0] * 20})()
        self.assertEqual(sampling.slg_blocks(blocks, "anima", on["slg"]), ("blocks", [15, 16, 17]))
        self.assertEqual(sampling.slg_blocks(blocks, "zimage", dict(on["slg"], block=2, count=1)), ("layers", [2]))
        self.assertEqual(sampling.slg_blocks(blocks, "flux2klein", on["slg"]), ("single_block", [7, 8, 9]))
        self.assertEqual(sampling.slg_blocks(blocks, "krea2", on["slg"]), ("blocks", [14, 15, 16]))
        with self.assertRaises(RuntimeError):
            sampling.slg_blocks(blocks, "anima", dict(on["slg"], block=26))   # 26 to 28 of 28
        with self.assertRaises(RuntimeError):
            sampling.slg_blocks(blocks, "sdxl", on["slg"])

    def test_skip_layer_guidance_skips_the_blocks_for_its_own_pass_only(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")

        class Add(torch.nn.Module):
            def __init__(self, amount):
                super(Add, self).__init__()
                self.amount = amount

            def forward(self, x, context=None):
                return x + self.amount

        class Net(torch.nn.Module):
            def __init__(self):
                super(Net, self).__init__()
                self.blocks = torch.nn.ModuleList([Add(1.0), Add(10.0), Add(100.0)])

            def forward(self, x):
                for block in self.blocks:
                    x = block(x, context="words")
                return x

        inner = type("Inner", (), {})()
        inner.diffusion_model = Net()
        timing = type("Timing", (), {"percent_to_sigma": staticmethod(lambda percent: 1.0 - percent)})()

        class Patcher(object):
            def __init__(self):
                self.post = None

            def get_model_object(self, name):
                return {"diffusion_model": inner.diffusion_model, "model_sampling": timing}[name]

            def clone(self):
                return Patcher()

            def set_model_sampler_post_cfg_function(self, function):
                self.post = function

        passes = []

        def calc(model, conds, x, sigma, options):
            passes.append(conds)
            return [model.diffusion_model(x)]

        settings = sampling.clean({"slg": {"block": 1, "count": 1, "scale": 2.0, "start_percent": 0.0, "end_percent": 0.5}})["slg"]
        made = sampling.apply(Patcher(), {"slg": settings}, helpers={"calc_cond_batch": calc, "patch_replace": None}, family="anima")
        x = torch.zeros(1)
        args = {"model": inner, "cond": "COND", "input": x, "model_options": {}, "denoised": torch.tensor([5.0]),
                "cond_denoised": torch.tensor([111.0])}
        # In its share of the steps (sigma 1 to 0.5): the pass without block 1 gives 101, so the
        # result is pushed by 2 x (111 - 101).
        self.assertEqual(float(made.post(dict(args, sigma=torch.tensor([0.8])))), 25.0)
        self.assertEqual(passes, [["COND"]])
        # The hook is gone after its pass: the model is whole again.
        self.assertEqual(float(inner.diffusion_model(x)), 111.0)
        # Outside its share no extra pass.
        self.assertEqual(float(made.post(dict(args, sigma=torch.tensor([0.2])))), 5.0)
        self.assertEqual(len(passes), 1)

    def test_every_option_names_a_node_both_hosts_have(self):
        # The modules and classes as both hosts name them, checked against the hosts on this
        # machine: ComfyUI's comfy_extras; reForge's frozen nodes (modules_forge/nodes_frozen
        # since it took in ComfyUI 0.47, ldm_patched/contrib before) or else NyxDiffusion's own copy.
        from nyxdiffusion import guidance

        comfyui = [r"D:\SD\Packages\ComfyUI\comfy_extras"]
        reforge = [r"D:\SD\Packages\reforge\modules_forge\nodes_frozen", r"D:\SD\Packages\reforge\ldm_patched\contrib"]
        hosts = [(roots, own) for roots, own in ((comfyui, False), (reforge, True))
                 if any(os.path.isdir(root) for root in roots)]
        if not hosts:
            self.skipTest("no host on this machine")
        for name, (module, kind, _, _) in sampling.OPTIONS.items():
            if module is None:
                continue  # NyxDiffusion's own (Perp-Neg)
            for roots, own in hosts:
                if own and name in sampling.COMFY_ONLY:
                    continue  # not offered on the A1111 family
                found = own and kind in guidance.NODES.get(module, {})
                for root in roots:
                    path = os.path.join(root, module + ".py")
                    if not found and os.path.isfile(path):
                        with open(path, encoding="utf-8") as text:
                            found = ("class %s" % kind) in text.read()
                self.assertTrue(found, "%s: %s in %s" % (name, kind, roots))

    def test_own_copies_patch_a_clone(self):
        # NyxDiffusion's copies of the nodes the newer reForge left out patch a clone of the model
        # the way the nodes do, and leave the model they are given as it was.
        from nyxdiffusion import guidance

        class Model(object):
            def __init__(self):
                self.pre, self.post, self.patches = [], [], []

            def clone(self):
                return Model()

            def set_model_sampler_pre_cfg_function(self, function):
                self.pre.append(function)

            def set_model_sampler_post_cfg_function(self, function):
                self.post.append(function)

            def get_key_patches(self, prefix):
                return {prefix + "a.weight": ("w",)}

            def add_patches(self, patches, strength_patch, strength_model):
                self.patches.append((patches, strength_patch, strength_model))

        model = Model()
        self.assertEqual(len(guidance.APG().patch(model, 1.0, 5.0, 0.0)[0].pre), 1)
        self.assertEqual(len(guidance.TCFG().patch(model)[0].pre), 1)
        self.assertEqual(len(guidance.FreSca().patch(model, 1.0, 1.25, 20)[0].pre), 1)
        self.assertEqual(len(guidance.PerturbedAttentionGuidance().patch(model, 3.0)[0].post), 1)
        merged = guidance.ModelMergeSimple().merge(model, Model(), 0.7)[0]
        self.assertEqual(merged.patches, [({"diffusion_model.a.weight": ("w",)}, 1.0 - 0.7, 0.7)])
        self.assertEqual((model.pre, model.post, model.patches), ([], [], []))
        # Below the CFG of the pass they hand the outputs back as they are.
        args = {"conds_out": ["c"], "conds": [None, None], "input": None}
        self.assertEqual(guidance.TCFG().patch(model)[0].pre[0](args), ["c"])
        self.assertEqual(guidance.FreSca().patch(model, 1.0, 1.25, 20)[0].pre[0](args), ["c"])
        self.assertEqual(guidance.APG().patch(model, 1.0, 5.0, 0.0)[0].pre[0](args), ["c"])


class ReforgeSettingsTest(unittest.TestCase):
    """reForge's Skip Early CFG and Discard penultimate sigma, as sampling options on ComfyUI."""

    def test_off_unless_asked_for_and_on_at_reforges_share(self):
        self.assertIsNone(sampling.clean({"skipcfg": False, "discardsigma": None}))
        made = sampling.clean({"skipcfg": True, "discardsigma": True})
        self.assertEqual(made, {"skipcfg": {"share": 0.1}, "discardsigma": {}})
        self.assertEqual(sampling.clean({"skipcfg": {"share": 3}})["skipcfg"], {"share": 1.0})

    def test_skipped_steps_are_counted_as_reforge_counts_them(self):
        sigmas = [float(25 - i) for i in range(26)]  # 25 steps
        skipped = [i for i in range(25) if sampling.skip_step(sigmas[i], sigmas, 0.1)]
        self.assertEqual(skipped, [0, 1, 2])   # 2 / 25 <= 0.1 < 3 / 25
        self.assertTrue(sampling.skip_step(23.5, sigmas, 0.1))   # a second-order sampler's midpoint of step 1
        self.assertTrue(sampling.skip_step(22.5, sigmas, 0.1))   # step 2's
        self.assertFalse(sampling.skip_step(21.5, sigmas, 0.1))  # step 3's
        self.assertFalse(sampling.skip_step(25.0, sigmas, 0.0))

    def test_skip_early_cfg_keeps_the_guidance_after_the_share(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")

        class Model(object):
            def __init__(self, options=None):
                self.model_options = dict(options or {})

            def clone(self):
                return Model(self.model_options)

            def set_model_sampler_cfg_function(self, function):
                self.model_options["sampler_cfg_function"] = function

        helpers = {"patch_replace": None}
        sigmas = torch.tensor([float(10 - i) for i in range(11)])
        cond, uncond = torch.ones(1, 1, 1, 1) * 2, torch.ones(1, 1, 1, 1)

        def args(sigma):
            return {"cond": cond, "uncond": uncond, "cond_scale": 5.0, "sigma": torch.tensor([sigma]),
                    "model_options": {"transformer_options": {"sample_sigmas": sigmas}}}

        made = sampling.apply(Model(), sampling.clean({"skipcfg": True}), helpers=helpers)
        function = made.model_options["sampler_cfg_function"]
        self.assertTrue(torch.equal(function(args(10.0)), cond))                       # step 0 of 10
        self.assertTrue(torch.equal(function(args(9.0)), cond))                        # step 1: 0.1
        self.assertTrue(torch.equal(function(args(8.0)), uncond + (cond - uncond) * 5.0))
        # An option that put the guidance together before keeps doing it after the share.
        earlier = Model({"sampler_cfg_function": lambda given: given["uncond"] * 7})
        function = sampling.apply(earlier, sampling.clean({"skipcfg": True}), helpers=helpers).model_options["sampler_cfg_function"]
        self.assertTrue(torch.equal(function(args(8.0)), uncond * 7))
        self.assertTrue(torch.equal(function(args(10.0)), cond))

    def test_discard_leaves_the_model_as_it_is_and_both_are_comfyui_only(self):
        model = object()
        self.assertIs(sampling.apply(model, sampling.clean({"discardsigma": True}), helpers={"patch_replace": None}), model)
        for name in ("skipcfg", "discardsigma"):
            with self.assertRaises(RuntimeError):
                sampling.apply(model, sampling.clean({name: True}), node=lambda *a: None, helpers={"calc_cond_batch": None})


class SpectrumTest(unittest.TestCase):
    """Spectrum: steps between passes worked out forecast from the outputs before them."""

    @staticmethod
    def model():
        class Model(object):
            def __init__(self):
                self.model_options = {}

            def clone(self):
                made = Model()
                made.model_options = dict(self.model_options)
                return made

            def set_model_unet_function_wrapper(self, wrapper):
                self.model_options["model_function_wrapper"] = wrapper

        return Model()

    def test_off_unless_asked_for_the_defaults_and_the_limits(self):
        self.assertIsNone(sampling.clean({"spectrum": False}))
        self.assertEqual(sampling.clean({"spectrum": True}), {"spectrum": {
            "weight": 0.3, "degree": 3, "ridge": 0.1, "window": 2, "growth": 0.25, "warmup": 6, "stop": 0.9}})
        made = sampling.clean({"spectrum": {"weight": 3, "degree": 0, "ridge": -1, "window": 1, "growth": 9, "warmup": 99, "stop": 2}})
        self.assertEqual(made["spectrum"], {"weight": 1.0, "degree": 1, "ridge": 0.0, "window": 2, "growth": 2.0, "warmup": 20, "stop": 1.0})
        self.assertIn("spectrum", sampling.CACHES)
        self.assertIn("spectrum", sampling.COMFY_ONLY)
        self.assertIsNotNone(sampling.conflict({"sampling": {"spectrum": {}, "easycache": {}}}))
        self.assertIsNotNone(sampling.conflict({"sampling": {"spectrum": {}, "deepcache": {}}}))
        self.assertIsNone(sampling.conflict({"sampling": {"spectrum": {}, "freeu": {}}}))
        with self.assertRaises(RuntimeError):  # ComfyUI's sampling only
            sampling.apply(self.model(), sampling.clean({"spectrum": True}), helpers={})

    def test_where_a_sigma_is_in_the_schedule(self):
        sigmas = [10.0, 8.0, 4.0, 0.0]
        self.assertEqual([sampling.step_at(one, sigmas) for one in (12.0, 10.0, 9.0, 8.0, 6.0, 4.0, 1.0, 0.0)],
                         [0.0, 0.0, 0.5, 1.0, 1.5, 2.0, 2.75, 3.0])

    def test_the_forecast_follows_a_curve_and_the_last_change(self):
        import torch

        times = [-1.0, -0.6, -0.2, 0.2]
        outputs = [torch.full((1, 2), 3 * t * t - t + 1) for t in times]
        exact = sampling.spectrum_forecast(times, outputs, 0.6, 2, 0.0, 1.0)
        self.assertTrue(torch.allclose(exact, torch.full((1, 2), 3 * 0.36 - 0.6 + 1), atol=1e-4))
        straight = sampling.spectrum_forecast(times, outputs, 0.6, 2, 0.0, 0.0)
        last, before = 3 * 0.04 - 0.2 + 1, 3 * 0.04 + 0.2 + 1
        self.assertTrue(torch.allclose(straight, torch.full((1, 2), last + (last - before)), atol=1e-4))
        half = sampling.spectrum_forecast(times, outputs, 0.6, 2, 0.0, 0.5)
        self.assertTrue(torch.allclose(half, (exact + straight) / 2, atol=1e-4))
        self.assertEqual((half.shape, half.dtype), (outputs[0].shape, outputs[0].dtype))
        # One output: that one; a ridge pulls the curve towards nothing.
        one = sampling.spectrum_forecast([0.0], [torch.full((2,), 5.0)], 0.5, 3, 0.0, 0.0)
        self.assertEqual(one.tolist(), [5.0, 5.0])
        self.assertLess(float(sampling.spectrum_forecast(times, outputs, 0.6, 2, 2.0, 1.0)[0, 0]), float(exact[0, 0]))

    def test_which_steps_are_worked_out_and_which_forecast(self):
        import torch

        calls = []
        counts = {}
        # A curve of degree 2 with no ridge: outputs on a straight line are forecast on it.
        made = sampling.spectrum_patch(self.model(), sampling.clean({"spectrum": {"degree": 2, "ridge": 0, "growth": 0}})["spectrum"], counts)
        wrapper = made.model_options["model_function_wrapper"]
        sigmas = torch.tensor([float(25 - i) for i in range(26)])

        def apply_model(x, t, **c):
            calls.append(float(t[0]))
            return x + float(t[0])

        def call(step, cond=(0, 1), size=4, listed=sigmas):
            x = torch.zeros(2, size, 1, 1)
            return wrapper(apply_model, {"input": x, "timestep": torch.tensor([float(listed[step])] * 2),
                                         "c": {"transformer_options": {"sample_sigmas": listed}}, "cond_or_uncond": list(cond)})

        outs = [call(step) for step in range(25)]
        worked = [25 - int(one) for one in calls]
        # The first six, then one in two (the first after the warmup forecast), then the last
        # tenth (from 22.5 on).
        self.assertEqual(worked, [0, 1, 2, 3, 4, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 24])
        self.assertEqual(counts, {"worked": 16, "forecast": 9})
        # A forecast from outputs on a straight line lies on it.
        self.assertAlmostEqual(float(outs[6][0, 0]), 19.0, places=3)
        self.assertAlmostEqual(float(outs[8][0, 0]), 17.0, places=3)
        # The next pass (a sigma above the last) starts afresh: its warmup is worked out again.
        del calls[:]
        for step in range(8):
            call(step)
        self.assertEqual([25 - int(one) for one in calls], [0, 1, 2, 3, 4, 5, 7])
        # Without a warmup too: the next pass's first step has nothing of its own to forecast from.
        bare = sampling.spectrum_patch(self.model(), sampling.clean({"spectrum": {"warmup": 0, "growth": 0, "stop": 1.0}})["spectrum"])
        first = bare.model_options["model_function_wrapper"]
        for again in range(2):
            del calls[:]
            for step in range(25):
                x = torch.zeros(2, 4, 1, 1)
                first(apply_model, {"input": x, "timestep": torch.tensor([float(sigmas[step])] * 2),
                                    "c": {"transformer_options": {"sample_sigmas": sigmas}}, "cond_or_uncond": [0, 1]})
            self.assertEqual([25 - int(one) for one in calls], list(range(0, 25, 2)))
        # Another batch of conditionings and another size each keep their own outputs.
        del calls[:]
        call(9, cond=(1,))
        call(9, size=8)
        self.assertEqual(len(calls), 2)
        # Growth widens the window after each step worked out past the warmup.
        del calls[:]
        grown = sampling.spectrum_patch(self.model(), sampling.clean({"spectrum": {"growth": 1.0, "stop": 1.0}})["spectrum"])
        wrapper = grown.model_options["model_function_wrapper"]
        for step in range(25):
            call(step)
        self.assertEqual([25 - int(one) for one in calls], [0, 1, 2, 3, 4, 5, 7, 10, 14, 19])

    def test_without_a_schedule_every_call_is_worked_out_and_wrappers_chain(self):
        import torch

        seen = []
        model = self.model()
        model.set_model_unet_function_wrapper(lambda apply_model, args: seen.append("before") or apply_model(args["input"], args["timestep"], **args["c"]))
        made = sampling.spectrum_patch(model, sampling.clean({"spectrum": {"warmup": 0}})["spectrum"])
        self.assertIsNot(made, model)
        wrapper = made.model_options["model_function_wrapper"]
        x = torch.zeros(1, 1)
        for _ in range(4):
            wrapper(lambda x, t, **c: x + 1, {"input": x, "timestep": torch.tensor([1.0]), "c": {}})
        self.assertEqual(seen, ["before"] * 4)


class DeepCacheTest(unittest.TestCase):
    """DeepCache: between whole passes only the outer blocks, from what the last whole pass kept."""

    def test_off_unless_asked_for_and_the_whole_steps(self):
        self.assertIsNone(sampling.clean({"deepcache": False}))
        self.assertEqual(sampling.clean({"deepcache": True}), {"deepcache": {"every": 2, "depth": 3}})
        self.assertEqual(sampling.clean({"deepcache": {"every": 9, "depth": 0}}), {"deepcache": {"every": 5, "depth": 1}})
        sigmas = [float(25 - i) for i in range(26)]  # 25 steps
        between = [i for i in range(25) if not sampling.deep_step(sigmas[i], sigmas, 2)]
        self.assertEqual(between, [4, 6, 8, 10, 12, 14, 16, 18, 20, 22])  # whole: 0-3, every 2nd, the last two
        between = [i for i in range(25) if not sampling.deep_step(sigmas[i], sigmas, 3)]
        self.assertEqual(between, [4, 5, 7, 8, 10, 11, 13, 14, 16, 17, 19, 20, 22])

    def test_a_step_between_runs_the_outer_blocks_from_what_was_kept(self):
        import torch

        ran = []

        def blocks(module, h, emb, context, options, output_shape=None):
            ran.append(module)
            return h[:, : h.shape[1] // 2] + 1 if module.startswith("out") else h + 1

        class Unet(object):
            input_blocks = ["in0", "in1", "in2", "in3"]
            output_blocks = ["out0", "out1", "out2", "out3"]
            model_channels = 1
            num_classes = None
            predict_codebook_ids = False

            @staticmethod
            def time_embed(value):
                return value

            @staticmethod
            def out(h):
                return h

        class Model(object):
            def __init__(self):
                self.model_options = {}
                self.wrapper = None

            def clone(self):
                return self

            def set_model_output_block_patch(self, patch):
                self.model_options["output_block_patch"] = patch

            def add_wrapper_with_key(self, kind, key, wrapper):
                self.wrapper = (kind, key, wrapper)

        whole = []

        class Executor(object):
            class_obj = Unet()

            def __call__(self, x, timesteps, context, y, control, options, **kwargs):
                whole.append(float(options["sigmas"][0]))
                h = x
                for number in range(4):
                    options["block"] = ("output", number)
                    h, _ = made.model_options["output_block_patch"](h * 0 + number + 10, None, options)
                return h

        helpers = {"patch_replace": None, "diffusion_wrapper": "diffusion_model",
                   "timestep_embedding": lambda t, channels, repeat_only=False: t, "forward_timestep_embed": blocks}
        made = sampling.apply(Model(), sampling.clean({"deepcache": {"every": 2, "depth": 1}}), helpers=helpers)
        kind, key, forward = made.wrapper
        self.assertEqual((kind, key), ("diffusion_model", "nyxdiffusion_deepcache"))
        sigmas = torch.tensor([float(10 - i) for i in range(11)])
        x = torch.zeros(2, 4, 1, 1)
        for step in range(10):
            del ran[:]
            options = {"sample_sigmas": sigmas, "sigmas": sigmas[step:step + 1], "cond_or_uncond": [0, 1]}
            out = forward(Executor(), x, torch.zeros(2), None, None, None, options)
            if step in (4, 6):
                # input blocks 0 and 1, then output blocks 2 and 3 from what output block 2 got last time
                self.assertEqual(ran, ["in0", "in1", "out2", "out3"])
                # what output block 2 was given in the last whole pass (12), through blocks 2 and 3
                self.assertEqual(out.flatten().tolist(), [14.0] * 8)
            else:
                self.assertEqual(ran, [])
        self.assertEqual(whole, [10.0, 9.0, 8.0, 7.0, 5.0, 3.0, 2.0, 1.0])
        # Another batch, nothing kept for it yet, and a pass with ControlNet: whole.
        options = {"sample_sigmas": sigmas, "sigmas": sigmas[4:5], "cond_or_uncond": [0]}
        forward(Executor(), torch.zeros(1, 4, 1, 1), torch.zeros(1), None, None, None, options)
        options = {"sample_sigmas": sigmas, "sigmas": sigmas[6:7], "cond_or_uncond": [0, 1]}
        forward(Executor(), x, torch.zeros(2), None, None, {"input": []}, options)
        self.assertEqual(whole[-2:], [6.0, 4.0])


class LateCfgTest(unittest.TestCase):
    """Skip late CFG: the negative is not worked out in the last share of the steps."""

    def test_off_unless_asked_for_and_the_last_steps_counted(self):
        self.assertIsNone(sampling.clean({"latecfg": False}))
        self.assertEqual(sampling.clean({"latecfg": True}), {"latecfg": {"share": 0.3}})
        sigmas = [float(25 - i) for i in range(26)]  # 25 steps
        late = [i for i in range(25) if sampling.late_step(sigmas[i], sigmas, 0.3)]
        self.assertEqual(late, list(range(18, 25)))  # 18 / 25 >= 0.7 > 17 / 25
        self.assertTrue(sampling.late_step(6.5, sigmas, 0.3))   # a midpoint of step 18
        self.assertFalse(sampling.late_step(7.5, sigmas, 0.3))  # step 17's
        self.assertFalse(sampling.late_step(1.0, sigmas, 0.0))

    def test_the_negative_is_left_out_late_and_kept_before(self):
        calls = []

        def calc(model, conds, x, sigma, options):
            calls.append(list(conds))
            return ["c" if cond is not None else None for cond in conds]

        class Model(object):
            def __init__(self, options=None):
                self.model_options = dict(options or {})

            def clone(self):
                return Model(self.model_options)

            def set_model_sampler_calc_cond_batch_function(self, function):
                self.model_options["sampler_calc_cond_batch_function"] = function

        class Sigma(object):
            def __init__(self, value):
                self.value = value

            def reshape(self, *shape):
                return [self.value]

        sigmas = [float(10 - i) for i in range(11)]
        made = sampling.apply(Model(), sampling.clean({"latecfg": {"share": 0.3}}), helpers={"patch_replace": None, "calc_cond_batch": calc})
        function = made.model_options["sampler_calc_cond_batch_function"]

        def args(sigma):
            return {"conds": ["words", "negative"], "input": None, "sigma": Sigma(sigma), "model": None,
                    "model_options": {"transformer_options": {"sample_sigmas": sigmas}}}

        self.assertEqual(function(args(4.0)), ["c", "c"])        # step 6 of 10: 0.6, kept
        self.assertEqual(calls[-1], ["words", "negative"])
        self.assertEqual(function(args(3.0)), ["c", "c"])        # step 7: 0.7, left out
        self.assertEqual(calls[-1], ["words", None])
        with self.assertRaises(RuntimeError):
            sampling.apply(object(), sampling.clean({"latecfg": True}), node=lambda *a: None, helpers={"calc_cond_batch": calc})


if __name__ == "__main__":
    unittest.main()
