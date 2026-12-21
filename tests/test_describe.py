"""What the page's choices mean (nyxdiffusion/describe.py), against the hosts' real lists."""
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import axes, describe, sampling  # noqa: E402
from nyxdiffusion.references import KINDS as REFERENCE_KINDS  # noqa: E402

# reForge's lists as its options gave them on 2026-12-01.
REFORGE_SAMPLERS = [
    "DPM++ 2M", "DPM++ SDE", "DPM++ 2M SDE", "DPM++ 2M SDE Heun", "DPM++ 2S a", "DPM++ 3M SDE", "Euler a", "Euler A2",
    "Euler", "LMS", "Heun", "DPM2", "DPM2 a", "DPM fast", "DPM adaptive", "Restart", "Euler Dy", "Euler SMEA Dy",
    "Euler Negative", "Euler Negative Dy", "DDIM", "PLMS", "UniPC", "LCM", "DPM++ SDE Classic", "ER SDE", "Kohaku_LoNyu_Yog",
    "Euler CFG++", "Euler Ancestral CFG++", "DPM++ 2S Ancestral CFG++", "DPM++ 2M CFG++", "DPM++ SDE CFG++", "DPM++ 3M SDE CFG++",
    "Euler DY CFG++", "Euler SMEA DY CFG++", "Euler A DY CFG++", "DPM++ 2M DY CFG++", "RES Multistep", "RES Multistep CFG++",
    "RES Multistep Ancestral", "RES Multistep Ancestral CFG++", "Gradient Estimation", "Gradient Estimation CFG++", "SEEDS 2 DP",
    "SEEDS 3 DP", "SA-Solver", "SA-Solver-Pece", "EXP Heun 2 x0", "EXP Heun 2 x0 SDE", "DPM++ 2M DY", "DPM++ 3M DY",
    "DPM++ 3M SDE DY", "DDPM", "HeunPP2", "IPNDM", "IPNDM_V", "DEIS", "RES Solver", "ODE (Bosh3)", "ODE (Fehlberg2)",
    "ODE (Adaptive Heun)", "ODE (Dopri5)", "ODE Custom", "Euler A Turbo", "DPM++ 2M Turbo", "DPM++ 2M SDE Turbo", "Euler Comfy",
    "Euler A Comfy", "Euler A Comfy RF", "Heun Comfy", "DPM++ 2S Ancestral Comfy", "DPM++ 2S Ancestral Comfy RF",
    "DPM++ SDE Comfy", "DPM++ 2M Comfy", "DPM++ 2M SDE Comfy", "DPM++ 3M SDE Comfy", "DPM++ 2S Ancestral CFG++ Dyn",
    "DPM++ 2S Ancestral CFG++ Intern", "Custom Sampler",
]
REFORGE_SCHEDULERS = [
    "Automatic", "Karras", "Exponential", "Polyexponential", "Sinusoidal SF", "Invcosinusoidal SF", "React Cosinusoidal DynSF",
    "Uniform", "SGM Uniform", "KL Optimal", "Simple", "Normal", "DDIM", "Align Your Steps", "Align Your Steps Custom", "Beta",
    "Turbo", "Cosine", "Cosine-exponential Blend", "Phi", "Laplace", "Karras Dynamic", "Align Your Steps GITS",
    "Align Your Steps 11", "Align Your Steps 32",
]
REFORGE_UPSCALERS = ["Lanczos", "Nearest", "4x-UltraSharpV2", "4x_IllustrationJaNai_V3detail_DAT2_28k_bf16",
                     "4x_NMKD-YandereNeoXL_200k", "R-ESRGAN 4x+", "R-ESRGAN 4x+ Anime6B"]
COMFY_SAMPLERS_FILE = r"D:\SD\Packages\ComfyUI\comfy\samplers.py"


# ComfyUI core's samplers the A1111 family does not have, measured on NyxDiffusion's engine
COMFY_ONLY_SAMPLERS = ["seeds_2", "seeds_3", "cfgpp_ud10_ab", "uni_pc_bh2"]


class DescribeTest(unittest.TestCase):
    def test_every_setting_kind_the_core_knows_is_described(self):
        self.assertEqual(sorted(describe.SAMPLING), sorted(sampling.OPTIONS))
        self.assertEqual(sorted(describe.AXES), sorted(axes.KINDS))
        self.assertEqual(sorted(describe.REFERENCES), sorted(REFERENCE_KINDS))
        for group in (describe.FIELDS, describe.SAMPLING, describe.AXES, describe.REFERENCES):
            for key, (summary, _) in group.items():
                self.assertTrue(summary.endswith("."), key)

    def test_the_two_hosts_spellings_are_one_sampler(self):
        for a1111, comfy in (("Euler a", "euler_ancestral"), ("DPM++ 2M SDE", "dpmpp_2m_sde"), ("DPM++ 2M SDE", "dpmpp_2m_sde_gpu"),
                             ("UniPC", "uni_pc"), ("DPM2 a", "dpm_2_ancestral"), ("DPM++ 2S a", "dpmpp_2s_ancestral")):
            self.assertEqual(describe.sampler(a1111), describe.sampler(comfy), (a1111, comfy))
            self.assertEqual(describe.sampler(a1111)["source"], "named")
        self.assertEqual(describe.scheduler("SGM Uniform"), describe.scheduler("sgm_uniform"))
        self.assertEqual(describe.scheduler("KL Optimal"), describe.scheduler("kl_optimal"))

    def test_a_sampler_not_named_is_told_from_its_name(self):
        cfgpp = describe.sampler("Euler CFG++")
        self.assertEqual(cfgpp["source"], "parts")
        self.assertTrue(cfgpp["summary"].startswith(describe.SAMPLERS["euler"][0]))   # Euler's own line first
        self.assertIn("CFG about 1 to 2", cfgpp["summary"])
        self.assertIn("CFG about 1 to 2", describe.sampler("euler_ancestral_cfg_pp")["summary"])
        self.assertIn("few-step", describe.sampler("DPM++ 2M Turbo")["summary"])
        self.assertIn("flow models", describe.sampler("Euler A Comfy RF")["summary"])
        self.assertIn("fresh noise", describe.sampler("Euler A Comfy RF")["summary"])
        self.assertIn("large sizes", describe.sampler("Euler SMEA Dy")["summary"])
        # A method with noise of its own keeps its own line, and does not say "settles" too.
        for name in ("Euler A Turbo", "Euler A DY CFG++", "Euler Ancestral CFG++", "euler_ancestral_cfg_pp", "Euler A Comfy RF"):
            summary = describe.sampler(name)["summary"]
            self.assertTrue(summary.startswith("Adds fresh noise at every step"), (name, summary))
            self.assertNotIn("stops changing", summary, name)
        self.assertTrue(describe.sampler("DPM++ SDE CFG++")["summary"].startswith("Fresh noise and two model calls"))
        self.assertEqual(describe.sampler("Kohaku_LoNyu_Yog")["source"], "unknown")
        self.assertEqual(describe.sampler("")["source"], "unknown")

    def test_reforges_lists_are_all_described(self):
        found = describe.catalog(REFORGE_SAMPLERS, REFORGE_SCHEDULERS, REFORGE_UPSCALERS,
                                 ["face_yolov8s.pt", "hand_yolov8s.pt", "person_yolov8n-seg.pt", "mystery.pt"])
        self.assertEqual(sorted(found["samplers"]), sorted(REFORGE_SAMPLERS))
        for group in ("samplers", "schedulers", "upscalers", "detectors"):
            for name, entry in found[group].items():
                self.assertTrue(entry["summary"], (group, name))
        named = [name for name, entry in found["samplers"].items() if entry["source"] != "unknown"]
        # The common ones and every name with a known part; the rest are experimental solvers.
        self.assertGreaterEqual(len(named), 45)
        for name in ("Euler a", "DPM++ 2M", "DPM++ 2M SDE", "DDIM", "UniPC", "LCM", "Restart", "Heun"):
            self.assertEqual(found["samplers"][name]["source"], "named", name)
        self.assertEqual([name for name, entry in found["upscalers"].items() if entry["source"] == "unknown"], [])
        self.assertIn("anime", found["upscalers"]["4x_NMKD-YandereNeoXL_200k"]["summary"])
        for name in ("Karras", "Exponential", "SGM Uniform", "Beta", "Align Your Steps 11", "Automatic"):
            self.assertNotEqual(found["schedulers"][name]["source"], "unknown", name)
        self.assertEqual(found["schedulers"]["Phi"]["source"], "unknown")
        self.assertIn("faces", found["detectors"]["face_yolov8s.pt"]["summary"])
        self.assertIn("hands", found["detectors"]["hand_yolov8s.pt"]["summary"])
        self.assertIn("people", found["detectors"]["person_yolov8n-seg.pt"]["summary"])
        self.assertEqual(found["detectors"]["mystery.pt"]["source"], "unknown")
        self.assertIn("detectors: mystery.pt", describe.unknown(found))

    def test_comfyuis_samplers_are_all_described(self):
        if not os.path.exists(COMFY_SAMPLERS_FILE):
            self.skipTest("no ComfyUI on this machine")
        with open(COMFY_SAMPLERS_FILE, encoding="utf-8") as source:
            text = source.read()
        listed = re.search(r"KSAMPLER_NAMES\s*=\s*\[(.*?)\]", text, re.S)
        names = re.findall(r'"([a-z0-9_]+)"', listed.group(1)) + ["ddim", "uni_pc", "uni_pc_bh2"]
        self.assertGreater(len(names), 20)
        found = describe.catalog(names)["samplers"]
        for name in ("euler", "euler_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_sde", "heun", "lcm", "ddim", "uni_pc"):
            if name in found:
                self.assertEqual(found[name]["source"], "named", name)
        self.assertIn("CFG about 1 to 2", found["euler_cfg_pp"]["summary"])
        # Each of the core's samplers has words of its own and a measured line.
        self.assertEqual([name for name in names if found[name]["source"] == "unknown"], [])
        self.assertEqual([name for name in names if "measured" not in found[name]], [])

    def test_what_was_measured_goes_with_its_value(self):
        found = describe.catalog(REFORGE_SAMPLERS, REFORGE_SCHEDULERS, REFORGE_UPSCALERS)
        self.assertIn("896 x 1152", found["measuredOn"])
        # Every measured name is one of the host's own: none is a spelling that matches nothing.
        for group, listed in (("samplers", REFORGE_SAMPLERS), ("schedulers", REFORGE_SCHEDULERS), ("upscalers", REFORGE_UPSCALERS)):
            keys = set(describe._key(name) for name in listed)
            if group == "samplers":
                keys |= set(describe._key(name) for name in COMFY_ONLY_SAMPLERS)
            for name, text in describe._MEASURED[group]:
                self.assertIn(describe._key(name), keys, (group, name))
                self.assertTrue(text.endswith("."), (group, name))
        self.assertEqual([name for name in REFORGE_SAMPLERS if "measured" not in found["samplers"][name]], ["Custom Sampler"])
        self.assertEqual([name for name in REFORGE_SCHEDULERS if "measured" not in found["schedulers"][name]], [])
        self.assertIn("2.0x Euler's time per step", found["samplers"]["Heun"]["measured"])
        self.assertIn("settled", found["samplers"]["Heun"]["measured"])
        self.assertIn("black picture", found["samplers"]["Euler A Comfy RF"]["measured"])
        self.assertIn("same picture as at 40", found["schedulers"]["Align Your Steps"]["measured"])
        # ComfyUI's spelling of a measured method gets the same line.
        self.assertEqual(describe.sampler("dpmpp_2m")["measured"], found["samplers"]["DPM++ 2M"]["measured"])
        self.assertNotIn("measured", describe.sampler("an unheard-of solver"))
        self.assertNotIn("measured", describe.upscaler("4x-SomethingElse"))

    def test_the_tools_choices_are_all_described_and_no_more(self):
        try:
            from nyxdiffusion.tools.anatomy import guide, model3d
            from nyxdiffusion.tools.lettering import core as lettering, render
            from nyxdiffusion.tools.textfix import core as textfix, web as textfix_web
        except ImportError as error:
            self.skipTest("the tools need %s" % error)
        expected = {
            ("anatomy", "guide"): guide.KINDS, ("anatomy", "hand"): model3d.POSES["hand"], ("anatomy", "foot"): model3d.POSES["foot"],
            ("textfix", "search"): textfix_web.SEARCHES, ("textfix", "material"): textfix.EFFECTS,
            ("lettering", "mood"): render.MOODS, ("lettering", "fill"): lettering.BUBBLE_FILLS, ("lettering", "area"): lettering.REGION_KINDS,
        }
        # Adjust's sliders, held to its registry: every step has its group.
        from nyxdiffusion import adjust
        self.assertTrue(set(adjust.OPS) <= set(adjust.SLIDERS))
        expected.update((("adjust", group), sliders) for group, sliders in adjust.SLIDERS.items())
        found = describe.catalog()["tools"]
        self.assertEqual(sorted((tool, group) for tool in found for group in found[tool]), sorted(expected))
        for (tool, group), values in expected.items():
            self.assertEqual(sorted(found[tool][group]), sorted(values), (tool, group))
            for value, entry in found[tool][group].items():
                self.assertTrue(entry["summary"].endswith("."), (tool, group, value))

    def test_what_15b_put_on_the_page_is_described(self):
        fields = describe.catalog()["fields"]
        for key in ("second_switch", "second_mix", "checkpoint_line", "lora_steps", "shelf_sort", "shelf_favourites", "shelf_other_bases"):
            self.assertTrue(fields[key]["summary"], key)
        # The page's lines under the second model, moved here word for word.
        self.assertEqual(fields["second_switch"]["use"],
                         "Keeps the first model's layout and clothes; around halfway it takes the second model's face. Finishing uses the first.")
        self.assertIn("WEIGHT@WHEN, as 0@0,1@0.5", fields["lora_steps"]["use"])

    def test_lookup_by_list(self):
        self.assertEqual(describe.lookup("samplers", "Euler a"), describe.sampler("Euler a"))
        self.assertIsNone(describe.lookup("nothing", "x"))


if __name__ == "__main__":
    unittest.main()
