"""Sampling options (nyxxworks/sampling.py): off unless asked for, cleaned, refused where they
cannot work, and handed to the host's own nodes in a fixed order."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxxworks import sampling  # noqa: E402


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
        options = sampling.clean({"tcfg": True, "hypertile": {"tile_size": 512}, "apg": True, "freeu": True})
        self.assertEqual(sampling.apply("model", options, node=node), "model+HyperTile+FreeU_V2+APG+TCFG")
        self.assertEqual(calls[0], ("nodes_hypertile", "HyperTile", "model", {"tile_size": 512, "swap_size": 2, "max_depth": 1, "scale_depth": False}))
        self.assertEqual([one[0] for one in calls], ["nodes_hypertile", "nodes_freelunch", "nodes_apg", "nodes_tcfg"])
        self.assertEqual([label for label, _ in sampling.applied(options)], ["HyperTile", "FreeU", "APG", "TCFG"])
        with self.assertRaises(RuntimeError):
            sampling.apply("model", options)

    def test_every_option_names_a_node_both_hosts_have(self):
        # The modules and classes as both hosts name them (checked against reForge's
        # ldm_patched.contrib and ComfyUI's comfy_extras when they are on this machine).
        roots = [r"D:\SD\Packages\reforge\ldm_patched\contrib", r"D:\SD\Packages\ComfyUI\comfy_extras"]
        roots = [root for root in roots if os.path.isdir(root)]
        if not roots:
            self.skipTest("no host on this machine")
        for name, (module, kind, _, _) in sampling.OPTIONS.items():
            for root in roots:
                with open(os.path.join(root, module + ".py"), encoding="utf-8") as text:
                    self.assertIn("class %s" % kind, text.read(), "%s: %s in %s" % (name, kind, root))


if __name__ == "__main__":
    unittest.main()
