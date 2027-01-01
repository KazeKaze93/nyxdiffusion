"""nyxdiffusion.lora_scale: the scale a LoRA's file has in its header alone, as diffusers writes it."""
import json
import math
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nyxdiffusion import lora_scale  # noqa: E402

try:
    import torch
except ImportError:  # pragma: no cover
    torch = None

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = next((path for path in (os.path.join(REPO, "app", "core"), os.environ.get("NYXD_COMFY", "")) if path and os.path.isdir(os.path.join(path, "comfy"))), "")


def layer(name, rank=4, side=8, seed=1, halves=(".lora_A.weight", ".lora_B.weight"), dtype=None, alpha=None):
    made = torch.Generator().manual_seed(seed)
    state = {name + halves[0]: torch.randn(rank, side, generator=made).to(dtype or torch.float32),
             name + halves[1]: torch.randn(side, rank, generator=made).to(dtype or torch.float32)}
    if alpha is not None:
        state[name + ".alpha"] = torch.tensor(float(alpha))
    return state


def header(part="transformer", **fields):
    return {"format": "pt", lora_scale.KEY: json.dumps(dict(((part + "." if part else "") + key, value) for key, value in fields.items()))}


@unittest.skipIf(torch is None, "needs torch")
class ScaleTest(unittest.TestCase):
    def factor(self, state, said, name, halves=(".lora_A.weight", ".lora_B.weight")):
        """How many times stronger the layer is than its halves alone."""
        made, why = lora_scale.applied(state, said)
        self.assertIsNone(why)
        was = state[name + halves[1]].float() @ state[name + halves[0]].float()
        now = made[name + halves[1]].float() @ made[name + halves[0]].float()
        return float((now * was).sum() / (was * was).sum())

    def test_the_header_gives_the_scale(self):
        """[MODEL-239] alpha / rank, or alpha / its root with rsLoRA; by layer where the header has patterns."""
        one, two = "transformer.blocks.0.attn.to_q", "transformer.blocks.10.attn.to_q"
        state = dict(layer(one), **layer(two, seed=2))
        for fields, wanted in (({"r": 4, "lora_alpha": 8}, 2.0), ({"r": 4, "lora_alpha": 1}, 0.25), ({"r": 4, "lora_alpha": 4}, 1.0),
                               ({"r": 4, "lora_alpha": 4, "use_rslora": True}, 2.0)):
            self.assertAlmostEqual(self.factor(state, header(**fields), one), wanted, 5)
        by_layer = header(r=4, lora_alpha=4, alpha_pattern={"blocks.0.attn.to_q": 12})
        self.assertAlmostEqual(self.factor(state, by_layer, one), 3.0, 5)
        self.assertAlmostEqual(self.factor(state, by_layer, two), 1.0, 5)
        # "0.attn.to_q" is the end of a name, not of a number: blocks.10 is another layer.
        self.assertAlmostEqual(self.factor(state, header(r=4, lora_alpha=4, alpha_pattern={"0.attn.to_q": 12}), two), 1.0, 5)
        small = dict(layer(one, rank=2), **layer(two, seed=2))
        ranks = header(r=4, lora_alpha=8, rank_pattern={"^blocks.0.attn.to_q": 2})
        self.assertAlmostEqual(self.factor(small, ranks, one), 4.0, 5)
        self.assertAlmostEqual(self.factor(small, ranks, two), 2.0, 5)

    def test_each_part_of_the_model_has_its_own(self):
        """[MODEL-240] The text encoder by its settings; a part without any stays as it is, and so does a
        header without the parts' names, or layers renamed since, where one setting is for all."""
        halves = (".lora_linear_layer.down.weight", ".lora_linear_layer.up.weight")
        state = dict(layer("unet.mid.to_q"), **layer("text_encoder.layers.0.q_proj", halves=halves))
        state.update(layer("text_encoder_2.layers.0.q_proj"))
        said = {lora_scale.KEY: json.dumps({"unet.r": 4, "unet.lora_alpha": 8, "text_encoder.r": 4, "text_encoder.lora_alpha": 2})}
        self.assertAlmostEqual(self.factor(state, said, "unet.mid.to_q"), 2.0, 5)
        self.assertAlmostEqual(self.factor(state, said, "text_encoder.layers.0.q_proj", halves), 0.5, 5)
        self.assertAlmostEqual(self.factor(state, said, "text_encoder_2.layers.0.q_proj"), 1.0, 5)
        self.assertAlmostEqual(self.factor(state, header("", r=4, lora_alpha=8), "unet.mid.to_q"), 2.0, 5)
        self.assertAlmostEqual(self.factor(layer("diffusion_model.mid.to_q"), header(r=4, lora_alpha=8), "diffusion_model.mid.to_q"), 2.0, 5)

    def test_files_without_such_a_header_are_the_same(self):
        """[MODEL-241] The very same tensors: no header, an alpha tensor (it wins), kohya's own word."""
        plain, own = layer("transformer.a"), layer("transformer.a", alpha=2)
        for state, said in ((plain, {}), (plain, {"format": "pt"}), (plain, {"ss_network_alpha": "32", "ss_network_dim": "4"}), (own, header(r=4, lora_alpha=16)),
                            (plain, header(r=4, lora_alpha=4)), (plain, {lora_scale.KEY: "null"}), (plain, {lora_scale.KEY: "{}"}), ({}, header(r=4, lora_alpha=8))):
            made, why = lora_scale.applied(state, said)
            self.assertIsNone(why)
            self.assertIs(made, state)
        # One layer with its own alpha beside one without.
        both = dict(own, **layer("transformer.b"))
        made, _ = lora_scale.applied(both, header(r=4, lora_alpha=16))
        self.assertIs(made["transformer.a.lora_B.weight"], both["transformer.a.lora_B.weight"])
        self.assertTrue(torch.equal(made["transformer.b.lora_B.weight"], both["transformer.b.lora_B.weight"] * 4))

    def test_a_header_that_cannot_be_followed_is_told(self):
        """[MODEL-242] No guess and no half of the layers: the file as it is, and why."""
        state = dict(layer("transformer.a"), **layer("transformer.b"))
        for said in ({lora_scale.KEY: "{no"}, {lora_scale.KEY: "[1]"}, header(r=4), header(r=8, lora_alpha=8), header(r=4, lora_alpha=0), header(r=4, lora_alpha="8"),
                     header(r=4, lora_alpha=True), header(r=4, lora_alpha=8, alpha_pattern={"(a+)+$": 2}), header(r=4, lora_alpha=8, alpha_pattern=[1]),
                     header(r=4, lora_alpha=8, rank_pattern={"b": 2}), header("unet", r=4, lora_alpha=8, alpha_pattern={"a": 2}),
                     header(peft_type="LOKR", r=4, alpha=8), {lora_scale.KEY: json.dumps({"x.r": 4, "x.lora_alpha": 8, "y.r": 4, "y.lora_alpha": 8})}):
            made, why = lora_scale.applied(state, said)
            self.assertIs(made, state, said)
            self.assertTrue(why, said)
        # LoKr whose alpha is its rank acts at 1 with the core too.
        self.assertEqual(lora_scale.applied(state, header(peft_type="LOKR", r=4, alpha=4)), (state, None))

    def test_a_small_scale_keeps_the_numbers_of_half_precision(self):
        """[MODEL-243] fp16 cannot hold what a small alpha makes of small weights."""
        state = layer("transformer.a", rank=64, side=64, dtype=torch.float16)
        state["transformer.a.lora_B.weight"] = state["transformer.a.lora_B.weight"] * 1e-3
        self.assertAlmostEqual(self.factor(state, header(r=64, lora_alpha=1), "transformer.a") * 64, 1.0, 5)

    def test_the_job_names_the_file_that_could_not_be_followed(self):
        """[MODEL-245] Each such LoRA once, and told once; the job that read it has it in its notes."""
        import types
        from unittest import mock

        from nyxdiffusion import comfy as engine, web

        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "odd.safetensors")
            text = json.dumps({"__metadata__": header(r=4)}).encode("utf-8")
            with open(path, "wb") as out:
                out.write(len(text).to_bytes(8, "little") + text)
            root, utils = types.ModuleType("comfy"), types.ModuleType("comfy.utils")
            root.utils = utils
            utils.load_torch_file = lambda path, safe_load=True: layer("transformer.a")
            host = engine.ComfyHost.__new__(engine.ComfyHost)
            host.loras_unscaled()
            host.rest = lambda **_how: True

            def reads(job):
                for _ in range(2):
                    engine._lora_state(path, "style\\odd.safetensors")

            works = types.SimpleNamespace(host=host, live=mock.Mock(), _making=types.SimpleNamespace(), _at_once=lambda job: 1, _run_kind=reads)
            job = types.SimpleNamespace(id="1", kind="sheet", pictures=[], total=1, notes={}, request={})
            with mock.patch.dict(sys.modules, {"comfy": root, "comfy.utils": utils}):
                web.Works._run(works, job)
                self.assertEqual(job.notes, {"loras_unscaled": [engine.lora_name("style\\odd.safetensors")]})
                works._run_kind = lambda job: None
                job.notes = {}
                web.Works._run(works, job)
                self.assertEqual(job.notes, {})

    @unittest.skipUnless(CORE, "needs ComfyUI's core")
    def test_the_core_puts_it_on_at_that_strength(self):
        """[MODEL-244] A file as diffusers writes it, read by the engine and put on a weight by ComfyUI."""
        from safetensors.torch import save_file

        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "small.safetensors")
            save_file(layer("transformer.a"), path, metadata=header(r=4, lora_alpha=8))
            code = """
                import sys
                sys.argv = ["x", "--cpu"]
                sys.path[:0] = [%r, %r]
                import comfy.options; comfy.options.enable_args_parsing()
                import torch, comfy.lora, comfy.utils
                from nyxdiffusion import comfy as engine
                def change(state):
                    patches = comfy.lora.load_lora(state, {"transformer.a": "a.weight"})
                    return comfy.lora.calculate_weight([(1.0, patches["a.weight"], 1.0, None, None)], torch.zeros(8, 8), "a.weight")
                bare = comfy.utils.load_torch_file(%r, safe_load=True)
                whole = bare["transformer.a.lora_B.weight"] @ bare["transformer.a.lora_A.weight"]
                print("SHARES", float((change(bare) / whole).mean()), float((change(engine._lora_state(%r, "small.safetensors")) / whole).mean()))
            """ % (CORE, REPO, path, path)
            done = subprocess.run([sys.executable, "-c", textwrap.dedent(code)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=300)
        said = next((line for line in done.stdout.splitlines() if line.startswith("SHARES")), "")
        self.assertTrue(said, done.stderr[-3000:])
        core, ours = [float(one) for one in said.split()[1:]]
        self.assertAlmostEqual(core, 1.0, 4)  # the core alone does not read the header: half of what was trained
        self.assertAlmostEqual(ours, 2.0, 4)


if __name__ == "__main__":
    unittest.main()
