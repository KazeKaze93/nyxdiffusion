"""nyxdiffusion.lora_halves: a LoRA file that changes one layer under two names gives both
halves, as InvokeAI reads such files since 2026-12-14; ComfyUI alone keeps the last name read."""

import os
import subprocess
import sys
import textwrap
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core_script import skip_without_a_package  # noqa: E402
from nyxdiffusion import lora_halves  # noqa: E402

try:
    import torch
except ImportError:  # pragma: no cover
    torch = None

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(REPO, "app", "core")

# The two names ComfyUI gives one SDXL layer (comfy.lora.model_lora_keys_unet), and a text
# encoder layer, with the model keys they stand for.
STABILITY = "lora_unet_input_blocks_4_1_proj_in"
DIFFUSERS = "lora_unet_down_blocks_1_attentions_0_proj_in"
OTHER = "lora_unet_output_blocks_0_1_proj_out"
TEXT = "lora_te1_text_model_encoder_layers_0_mlp_fc1"
KEY_MAP = {
    STABILITY: "diffusion_model.input_blocks.4.1.proj_in.weight",
    DIFFUSERS: "diffusion_model.input_blocks.4.1.proj_in.weight",
    OTHER: "diffusion_model.output_blocks.0.1.proj_out.weight",
    TEXT: "clip_l.transformer.text_model.encoder.layers.0.mlp.fc1.weight",
}


def layer(name, seed, rank=4, side=8, square=False):
    """A plain LoRA layer's tensors under `name`, its factors from `seed`."""
    made = torch.Generator().manual_seed(seed)
    down = torch.randn(rank, side, generator=made)
    up = torch.randn(side, rank, generator=made)
    if square:
        down, up = down.reshape(rank, side, 1, 1), up.reshape(side, rank, 1, 1)
    return {name + ".lora_down.weight": down, name + ".lora_up.weight": up, name + ".alpha": torch.tensor(float(rank))}


@unittest.skipIf(torch is None, "needs torch")
class PartsTest(unittest.TestCase):
    def test_a_file_that_names_each_layer_once_is_one_part_the_same(self):
        state = dict(layer(STABILITY, 1), **layer(OTHER, 2))
        state.update(layer(TEXT, 3))
        found = lora_halves.parts(state, KEY_MAP)
        self.assertEqual(len(found), 1)
        self.assertIs(found[0], state)
        # Keys the model does not know are no layer of it: left as they are.
        state["lora_unet_not_a_layer.lora_down.weight"] = torch.zeros(1)
        self.assertIs(lora_halves.parts(state, KEY_MAP)[0], state)
        self.assertEqual(lora_halves.parts({}, KEY_MAP), [{}])

    def test_a_layer_under_both_names_gives_a_second_part(self):
        state = dict(layer(STABILITY, 1), **layer(DIFFUSERS, 2))
        state.update(layer(OTHER, 3))
        state.update(layer(TEXT, 4))
        first, second = lora_halves.parts(state, KEY_MAP)
        # The names in their order (down_blocks before input_blocks): the first one stays with
        # the rest of the file.
        self.assertEqual(sorted(first), sorted(k for k in state if not k.startswith(STABILITY + ".")))
        self.assertEqual(sorted(second), sorted(k for k in state if k.startswith(STABILITY + ".")))
        for part in (first, second):
            for key, value in part.items():
                self.assertIs(value, state[key])

    def test_the_same_weights_under_both_names_count_once(self):
        state = dict(layer(STABILITY, 1), **layer(DIFFUSERS, 1))
        found = lora_halves.parts(state, KEY_MAP)
        self.assertEqual(len(found), 1)
        self.assertEqual(sorted(found[0]), sorted(layer(DIFFUSERS, 1)))  # the first name in order
        # A 1x1 factor kept as a matrix by one name and as (out, in, 1, 1) by the other.
        state = dict(layer(STABILITY, 1, square=True), **layer(DIFFUSERS, 1))
        self.assertEqual(len(lora_halves.parts(state, KEY_MAP)), 1)
        # A tensor that differs, an alpha that differs, a tensor more or a rank of its own: two.
        other = layer(DIFFUSERS, 1)
        other[DIFFUSERS + ".lora_up.weight"] = other[DIFFUSERS + ".lora_up.weight"] * 2
        self.assertEqual(len(lora_halves.parts(dict(layer(STABILITY, 1), **other), KEY_MAP)), 2)
        other = layer(DIFFUSERS, 1)
        other[DIFFUSERS + ".alpha"] = torch.tensor(1.0)
        self.assertEqual(len(lora_halves.parts(dict(layer(STABILITY, 1), **other), KEY_MAP)), 2)
        other = dict(layer(DIFFUSERS, 1), **{DIFFUSERS + ".dora_scale": torch.ones(8, 1)})
        self.assertEqual(len(lora_halves.parts(dict(layer(STABILITY, 1), **other), KEY_MAP)), 2)
        self.assertEqual(len(lora_halves.parts(dict(layer(STABILITY, 1), **layer(DIFFUSERS, 1, rank=2)), KEY_MAP)), 2)

    def test_three_names_and_a_sliced_target(self):
        third = "lora_unet_third_name_of_it"
        names = dict(KEY_MAP, **{third: KEY_MAP[STABILITY]})
        state = dict(layer(STABILITY, 1), **layer(DIFFUSERS, 2))
        state.update(layer(third, 3))
        self.assertEqual(len(lora_halves.parts(state, names)), 3)
        state.update(layer(third, 2))  # the same as the diffusers copy: dropped
        found = lora_halves.parts(state, names)
        self.assertEqual(len(found), 2)
        self.assertFalse(any(key.startswith(third + ".") for part in found for key in part))
        # Two names for two slices of one weight (as ComfyUI maps FLUX's q, k and v) are two
        # layers; the same slice twice is one layer twice.
        sliced = {"lora_q": ("w", (0, 0, 8)), "lora_k": ("w", (0, 8, 8)), "lora_k2": ["w", [0, 8, 8]]}
        state = dict(layer("lora_q", 1), **layer("lora_k", 2))
        self.assertEqual(len(lora_halves.parts(state, sliced)), 1)
        state.update(layer("lora_k2", 3))
        self.assertEqual(len(lora_halves.parts(state, sliced)), 2)

    def test_numpy_copies_are_compared_too(self):
        import numpy as np

        one = {STABILITY + ".w": np.ones((4, 2, 1, 1)), DIFFUSERS + ".w": np.ones((4, 2))}
        self.assertEqual(len(lora_halves.parts(one, KEY_MAP)), 1)
        one[DIFFUSERS + ".w"] = np.zeros((4, 2))
        self.assertEqual(len(lora_halves.parts(one, KEY_MAP)), 2)
        one[DIFFUSERS + ".w"] = np.ones((2, 4))
        self.assertEqual(len(lora_halves.parts(one, KEY_MAP)), 2)


@unittest.skipIf(torch is None or not os.path.isdir(os.path.join(CORE, "comfy")), "needs torch and the core")
class OnTheModelTest(unittest.TestCase):
    def test_comfyui_keeps_one_half_and_the_parts_put_on_both(self):
        """On a small model, through ComfyUI's own load_lora and ModelPatcher: the file alone
        changes the layer by one half; its parts change it by both halves added up."""
        script = textwrap.dedent("""
            import sys
            sys.argv = [sys.argv[0], "--cpu"]
            sys.path[:0] = [%r, %r]
            import comfy.options
            comfy.options.enable_args_parsing()  # or --cpu is not read
            import torch
            import comfy.lora, comfy.model_patcher
            from nyxdiffusion import lora_halves

            torch.manual_seed(0)
            model = torch.nn.Module()
            model.diffusion_model = torch.nn.Linear(8, 8, bias=False)
            start = model.diffusion_model.weight.detach().clone()
            key_map = {"lora_unet_a": "diffusion_model.weight", "lora_unet_b": "diffusion_model.weight"}
            halves = {}
            for name in ("a", "b"):
                down, up = torch.randn(2, 8), torch.randn(8, 2)
                halves[name] = up @ down
                halves["lora_unet_%%s.lora_down.weight" %% name] = down
                halves["lora_unet_%%s.lora_up.weight" %% name] = up
            state = dict((k, v) for k, v in halves.items() if "." in k)

            def changed(parts):
                patcher = comfy.model_patcher.ModelPatcher(model, torch.device("cpu"), torch.device("cpu"))
                for part in parts:
                    patcher.add_patches(comfy.lora.load_lora(part, key_map, log_missing=False), 1.0)
                patcher.patch_model()
                made = model.diffusion_model.weight.detach().clone() - start
                patcher.unpatch_model()
                return made

            alone = changed([state])
            both = changed(lora_halves.parts(state, key_map))
            # ComfyUI works the change out at a lower precision: a few thousandths off.
            near = lambda one, other: int(torch.allclose(one, other, atol=0.05))
            print(near(alone, halves["b"]), near(both, halves["a"] + halves["b"]), near(alone, halves["a"] + halves["b"]))
        """) % (CORE, REPO)
        done = subprocess.run([sys.executable, "-c", script], cwd=CORE, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
        if done.returncode:
            skip_without_a_package(done.stderr)
        self.assertEqual(done.returncode, 0, done.stderr[-2000:])
        self.assertEqual(done.stdout.strip().splitlines()[-1], "1 1 0")


HOST_SCRIPT = """
import os, sys, tempfile, types
sys.argv = [sys.argv[0], "--cpu"]
sys.path[:0] = [%r, %r]
import comfy.options
comfy.options.enable_args_parsing()  # or --cpu is not read
import torch
from safetensors.torch import save_file
import comfy.model_patcher
import folder_paths
from nyxdiffusion import lora_steps
from nyxdiffusion.comfy import ComfyHost
from nyxdiffusion.lora_names import Weight

# A small model with two SDXL layers at their places, and SDXL's UNet settings, so that ComfyUI
# gives each layer both of its names.
config = {"num_res_blocks": [2, 2, 2], "channel_mult": [1, 2, 4], "transformer_depth": [0, 0, 2, 2, 10, 10],
          "transformer_depth_output": [0, 0, 0, 2, 2, 2, 10, 10, 10], "transformer_depth_middle": 10,
          "context_dim": 2048, "model_channels": 320, "use_linear_in_transformer": True}
torch.manual_seed(0)
tiny = torch.nn.Module()
tiny.diffusion_model = torch.nn.Module()
tiny.diffusion_model.input_blocks = torch.nn.ModuleList([torch.nn.Identity() for _ in range(4)] + [torch.nn.ModuleList([torch.nn.Identity(), torch.nn.Module()])])
tiny.diffusion_model.input_blocks[4][1].proj_in = torch.nn.Linear(8, 8, bias=False)
tiny.diffusion_model.output_blocks = torch.nn.ModuleList([torch.nn.ModuleList([torch.nn.Identity(), torch.nn.Module()])])
tiny.diffusion_model.output_blocks[0][1].proj_out = torch.nn.Linear(8, 8, bias=False)
tiny.model_config = types.SimpleNamespace(unet_config=config)
layers = {"in": tiny.diffusion_model.input_blocks[4][1].proj_in, "out": tiny.diffusion_model.output_blocks[0][1].proj_out}
start = dict((name, one.weight.detach().clone()) for name, one in layers.items())

# The file: the in-layer under its Stability AI name and again under its diffusers name, the
# out-layer once; and a file of the same in-layer half alone.
changes, state = {}, {}
for name in ("lora_unet_input_blocks_4_1_proj_in", "lora_unet_down_blocks_1_attentions_0_proj_in", "lora_unet_output_blocks_0_1_proj_out"):
    down, up = torch.randn(2, 8), torch.randn(8, 2)
    changes[name] = up @ down
    state[name + ".lora_down.weight"], state[name + ".lora_up.weight"] = down, up
folder = tempfile.mkdtemp()
save_file(state, os.path.join(folder, "doubled.safetensors"))
folder_paths.folder_names_and_paths["loras"] = ([folder], {".safetensors"})
folder_paths.filename_list_cache.clear()
both = changes["lora_unet_input_blocks_4_1_proj_in"] + changes["lora_unet_down_blocks_1_attentions_0_proj_in"]
out = changes["lora_unet_output_blocks_0_1_proj_out"]

def made(patcher):
    patcher.patch_model()
    found = dict((name, one.weight.detach().clone() - start[name]) for name, one in layers.items())
    patcher.unpatch_model()
    return found

def near(one, other):
    return int(torch.allclose(one, other, atol=0.05))

patcher = comfy.model_patcher.ModelPatcher(tiny, torch.device("cpu"), torch.device("cpu"))
found = made(ComfyHost._with_loras(patcher, None, [("doubled", 0.5)])[0])
print("loras", near(found["in"], 0.5 * both), near(found["out"], 0.5 * out))
print("weight 0", len(ComfyHost._with_loras(patcher, None, [("doubled", 0.0)])[0].patches))
found = made(ComfyHost._lora_on_blocks(patcher, None, "doubled.safetensors", 1.0, "1,0.5,1,1,1,1,0.25,1,1,1,1,1", "doubled")[0])
print("blocks", near(found["in"], 0.5 * both), near(found["out"], 0.25 * out))

# A file in a form ComfyUI renames first (Wan Fun's "lora_unet__"): renamed before it is split,
# so it fits on blocks too.
fun = {}
for name in ("lora_unet__blocks_0_cross_attn_k", "lora_unet__input_blocks_4_1_proj_in"):
    fun[name + ".lora_down.weight"], fun[name + ".lora_up.weight"] = torch.randn(2, 8), torch.randn(8, 2)
save_file(fun, os.path.join(folder, "fun.safetensors"))
folder_paths.filename_list_cache.clear()
found = made(ComfyHost._lora_on_blocks(patcher, None, "fun.safetensors", 1.0, "1,1,1,1,1,1,1,1,1,1,1,1", "fun")[0])
print("converted", near(found["in"], fun["lora_unet__input_blocks_4_1_proj_in.lora_up.weight"] @ fun["lora_unet__input_blocks_4_1_proj_in.lora_down.weight"]))

# A text encoder layer under both of ComfyUI's names for CLIP-L (lora_te_ and lora_te1_): both
# halves reach the text encoder.
class Clip(object):
    def __init__(self, model, patches=()):
        self.cond_stage_model, self.patches = model, list(patches)

    def clone(self):
        return Clip(self.cond_stage_model, self.patches)

    def add_patches(self, patches, strength_patch=1.0, strength_model=1.0):
        self.patches.append(dict(patches))
        return list(patches)

text = torch.nn.Module()
text.clip_l = torch.nn.Module()
text.clip_l.transformer = torch.nn.Module()
text.clip_l.transformer.text_model = torch.nn.Module()
text.clip_l.transformer.text_model.encoder = torch.nn.Module()
text.clip_l.transformer.text_model.encoder.layers = torch.nn.ModuleList([torch.nn.Module()])
text.clip_l.transformer.text_model.encoder.layers[0].mlp = torch.nn.Module()
text.clip_l.transformer.text_model.encoder.layers[0].mlp.fc1 = torch.nn.Linear(8, 8, bias=False)
words = {}
for name in ("lora_te_text_model_encoder_layers_0_mlp_fc1", "lora_te1_text_model_encoder_layers_0_mlp_fc1"):
    words[name + ".lora_down.weight"], words[name + ".lora_up.weight"] = torch.randn(2, 8), torch.randn(8, 2)
save_file(words, os.path.join(folder, "words.safetensors"))
folder_paths.filename_list_cache.clear()
clip = ComfyHost._with_loras(patcher, Clip(text), [("words", 1.0)])[1]
print("text", sum(1 for one in clip.patches if "clip_l.transformer.text_model.encoder.layers.0.mlp.fc1.weight" in one))

seen = []
real = lora_steps.OverSteps
lora_steps.OverSteps = lambda loras, share: seen.append(loras) or real(loras, share)
ComfyHost._over_steps(patcher, None, [("doubled", [(0.0, 0.0), (1.0, 1.0)])])
found = seen[0][0][0]
print("steps", type(found["diffusion_model.input_blocks.4.1.proj_in"]).__name__,
      len(getattr(found["diffusion_model.input_blocks.4.1.proj_in"], "parts", [])), type(found["diffusion_model.output_blocks.0.1.proj_out"]).__name__)

# The same LoRA on some of its blocks: each block's change by its own weight, whatever puts it on.
blocks = "1,0.5,1,1,1,1,0.25,1,1,1,1,1"
def whole(delta):
    return sum((whole(one) for one in delta.parts), 0) if hasattr(delta, "parts") else delta.full if getattr(delta, "full", None) is not None else delta.up @ delta.down * delta.scale
def shares(found):
    return near(whole(found["diffusion_model.input_blocks.4.1.proj_in"]), 0.5 * both), near(whole(found["diffusion_model.output_blocks.0.1.proj_out"]), 0.25 * out)
ComfyHost._over_steps(patcher, None, [("doubled", [(0.0, 0.0), (1.0, 1.0)], Weight(1.0, blocks=blocks))])
print("steps-blocks", *shares(seen[-1][0][0]))
ComfyHost._over_steps(patcher, None, [("doubled", [(0.0, 0.0), (1.0, 1.0)], Weight(1.0, blocks="OUTALL"))])
print("steps-some", *sorted(seen[-1][0][0]))
clip = types.SimpleNamespace(cond_stage_model=torch.nn.Module())
print("regions-blocks", *shares(ComfyHost._region_loras(patcher, clip, {"prompts": ["a <lora:doubled:1:lbw=%%s>" %% blocks]})[0][0]))
print("regions-none", len(ComfyHost._region_loras(patcher, clip, {"prompts": ["a <lora:doubled:1:lbw=NONE>"]})[0][0]))
try:
    tiny.model_config.unet_config = {"image_model": "lumina2"}
    ComfyHost._over_steps(patcher, None, [("doubled", [(0.0, 0.0), (1.0, 1.0)], Weight(1.0, blocks="OUTALL"))])
except RuntimeError as error:
    print("steps-other", "Block weights work" in str(error))
tiny.model_config.unet_config = config
on_unet, on_clip = ComfyHost._region_loras(patcher, clip, {"prompts": ["a <lora:doubled:1>", "b"]})
print("regions", type(on_unet[0]["diffusion_model.input_blocks.4.1.proj_in"]).__name__,
      len(getattr(on_unet[0]["diffusion_model.input_blocks.4.1.proj_in"], "parts", [])), len(on_unet[1]), len(on_clip[0]))
"""


@unittest.skipIf(torch is None or not os.path.isdir(os.path.join(CORE, "comfy")), "needs torch and the core")
class HostTest(unittest.TestCase):
    def test_every_way_the_engine_puts_a_lora_on_gives_both_halves(self):
        """ComfyHost's LoRAs of the prompt, on blocks, over the steps and in regions, on a small
        model with SDXL's names, through ComfyUI's own loaders."""
        done = subprocess.run([sys.executable, "-c", HOST_SCRIPT % (CORE, REPO)], cwd=CORE, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
        if done.returncode:
            skip_without_a_package(done.stderr)
        self.assertEqual(done.returncode, 0, done.stderr[-3000:])
        said = dict(line.split(" ", 1) for line in done.stdout.strip().splitlines() if line.split(" ", 1)[0] in
                    ("loras", "weight", "blocks", "converted", "text", "steps", "regions", "steps-blocks", "steps-some", "regions-blocks", "regions-none", "steps-other"))
        self.assertEqual(said["loras"], "1 1")
        self.assertEqual(said["weight"], "0 0")  # a LoRA at 0 is not put on at all
        self.assertEqual(said["blocks"], "1 1")
        self.assertEqual(said["converted"], "1")
        self.assertEqual(said["text"], "2")
        self.assertEqual(said["steps"], "Several 2 Delta")
        self.assertEqual(said["regions"], "Several 2 0 0")
        # [MODEL-251] A LoRA on some blocks stays on them with a weight over the steps and in a region.
        self.assertEqual((said["steps-blocks"], said["regions-blocks"], said["regions-none"]), ("1 1", "1 1", "0"))
        self.assertEqual(said["steps-some"], "diffusion_model.output_blocks.0.1.proj_out")
        self.assertEqual(said["steps-other"], "True")


if __name__ == "__main__":
    unittest.main()
