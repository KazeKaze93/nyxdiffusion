"""Editing over the steps, [a:b:when] and [a|b], together with regions of the frame.

The words are made-up tensors; the models are small ones of ComfyUI's own classes with random
weights, on the processor, and what each step was really given is read inside the model."""
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core_script import skip_without_a_package  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(REPO, "app", "core")

SCRIPT = r"""
import sys
sys.argv = [sys.argv[0], "--cpu"]
sys.path[:0] = [%r, %r]
import comfy.options
comfy.options.enable_args_parsing()  # or --cpu is not read
import torch
import comfy.model_base, comfy.model_patcher, comfy.sample, comfy.supported_models
from unittest import mock
from nyxdiffusion import comfy as host, prompt_syntax

def tiny(kind):
    torch.manual_seed(0)
    S, B = comfy.supported_models, comfy.model_base
    if kind == "sdxl":   # a UNet: what regions do to it does not depend on its size
        config = S.SD15({"image_size": 32, "in_channels": 4, "out_channels": 4, "model_channels": 32, "num_res_blocks": [1, 1],
            "channel_mult": [1, 2], "transformer_depth": [1, 1], "transformer_depth_output": [1, 1, 1, 1], "transformer_depth_middle": 1, "num_heads": 2,
            "context_dim": 16, "use_spatial_transformer": True, "legacy": False, "use_linear_in_transformer": False, "adm_in_channels": None,
            "use_temporal_attention": False, "dtype": torch.float32})
        model = B.BaseModel(config, device=torch.device("cpu"))
    elif kind == "anima":
        config = S.Anima({"image_model": "anima", "max_img_h": 32, "max_img_w": 32, "max_frames": 4, "in_channels": 16, "out_channels": 16,
            "patch_spatial": 2, "patch_temporal": 1, "model_channels": 64, "num_blocks": 1, "num_heads": 2, "crossattn_emb_channels": 1024,
            "concat_padding_mask": True, "pos_emb_cls": "rope3d", "pos_emb_learnable": False, "pos_emb_interpolation": "crop",
            "min_fps": 1, "max_fps": 30, "use_adaln_lora": False, "rope_h_extrapolation_ratio": 1.0, "rope_w_extrapolation_ratio": 1.0,
            "rope_t_extrapolation_ratio": 1.0, "extra_per_block_abs_pos_emb": False, "rope_enable_fps_modulation": False, "dtype": torch.float32})
        model = B.Anima(config, device=torch.device("cpu"))
    elif kind == "zimage":
        config = S.ZImage({"image_model": "lumina2", "patch_size": 2, "in_channels": 16, "dim": 256, "n_layers": 1, "n_refiner_layers": 1, "n_heads": 2,
            "n_kv_heads": 2, "multiple_of": 32, "ffn_dim_multiplier": 1.0, "norm_eps": 1e-5, "qk_norm": True, "cap_feat_dim": 32,
            "axes_dims": [32, 48, 48], "axes_lens": [512, 64, 64], "rope_theta": 256.0, "z_image_modulation": True, "time_scale": 1000.0,
            "pad_tokens_multiple": 32, "dtype": torch.float32})
        model = B.Lumina2(config, device=torch.device("cpu"))
    else:
        config = S.Flux2({"image_model": "flux2", "in_channels": 128, "out_channels": 128, "vec_in_dim": None, "context_in_dim": 32, "hidden_size": 64,
            "mlp_ratio": 2.0, "num_heads": 2, "depth": 1, "depth_single_blocks": 1, "axes_dim": [8, 8, 8, 8], "theta": 2000, "patch_size": 1,
            "qkv_bias": False, "guidance_embed": False, "txt_ids_dims": [3], "global_modulation": True, "mlp_silu_act": True, "ops_bias": False,
            "dtype": torch.float32})
        model = B.Flux2(config, device=torch.device("cpu"))
    for one in model.parameters():
        torch.nn.init.normal_(one, std=0.05)
    model.eval()
    return comfy.model_patcher.ModelPatcher(model, torch.device("cpu"), torch.device("cpu"))

STEPS = 4
WIDTH = {"sdxl": 16, "anima": 1024, "zimage": 32, "flux2klein": 32}

class Words(object):
    # Each text is as many tokens as it has letters, all of them the number of its first letter.
    def __init__(self, kind):
        self.kind = kind

    def encode(self, text):
        tensor = torch.full((1, len(text), WIDTH[self.kind]), float(ord(text[0]) - 96)) if text else torch.zeros(1, 1, WIDTH[self.kind])
        return [[tensor, {}]]

def encode(clip, text, steps, cutoff=None, hires=None, **_):
    made, spans = [], prompt_syntax.ranges(text, steps, hires)
    for one, start, stop in spans:
        for tensor, extra in clip.encode(one):
            made.append([tensor, dict(extra, **({prompt_syntax.STEPS_KEY: (start, stop)} if len(spans) > 1 else {}))])
    return made

# Which words the picture's attention sees at each step, at the far left and at the far right.
def seen(kind, base, negative, prompts, hires=None):
    model, clip = tiny(kind), Words(kind)
    given = {"layout": "bands", "across": True, "ratios": [1, 1], "prompts": prompts, "negatives": ["", ""], "strength": 0.0, "bound": 0.0, "until": 1.0}
    size = 256
    me = host.ComfyHost.__new__(host.ComfyHost)
    me._checkpoint_for = lambda name: "m"
    me.family = lambda name: None if kind == "sdxl" else kind
    me._models = lambda name: (model, clip, None)
    me._with_loras = lambda m, c, *a: (m, c)
    channels, down = {"sdxl": (4, 8), "anima": (16, 8), "zimage": (16, 8), "flux2klein": (128, 16)}[kind]
    latent = torch.zeros(*((1, channels, 1) if kind == "anima" else (1, channels)), size // down, size // down)
    with mock.patch.object(prompt_syntax, "encode", encode):
        out = me._regional(model, encode(clip, base, STEPS, hires=hires), encode(clip, negative, STEPS, hires=hires), {"regions": given, "steps": STEPS, "prompt": base}, size, size, hires=hires)
    patched, positive, negative = out
    import torch.nn.functional as F
    # The words are read where they enter the model, before any projection of it.
    entered = {}
    def wrapper(apply, args):
        entered["c"] = args["c"]["c_crossattn"]
        entered["kinds"] = args["cond_or_uncond"]
        entered["sigma"] = float(args["timestep"][0])
        entered["taken"] = False
        return apply(args["input"], args["timestep"], **args["c"])
    patched = patched.clone()
    patched.set_model_unet_function_wrapper(wrapper)
    rows = {}
    def note(bias, context):
        # bias: (rows, 1, picture, text). For each row, the letters seen at both edges.
        for row, which in enumerate(entered["kinds"]):
            def letters(place):
                open_ = bias[row, 0, place] > -1.0
                found = context[row][open_][:, 0]
                return "".join(sorted(set(chr(96 + int(round(float(one)))) for one in found if round(float(one)) > 0)))
            rows.setdefault(entered["sigma"], {})[which] = (letters(0), letters(edge))
    edge = (size // 16) - 1
    if kind == "sdxl":
        edge = 32 - 1
        own = patched.model_options["transformer_options"]["patches"]["attn2_patch"][0]
        def joined(n, context, value, options):
            made = own(n, context, value, options)
            entered["whole"] = made[1]
            return made
        patched.model_options["transformer_options"]["patches"]["attn2_patch"] = [joined]
        bias_of = F.scaled_dot_product_attention
        def product(q, k, v, attn_mask=None, **kw):
            if attn_mask is not None and not entered["taken"] and attn_mask.shape[-1] == entered["whole"].shape[1] and attn_mask.shape[-2] == 1024:
                entered["taken"] = True
                note(attn_mask, entered["whole"])
            return bias_of(q, k, v, attn_mask=attn_mask, **kw)
        patches = [mock.patch.object(F, "scaled_dot_product_attention", product)]
    else:
        import comfy.ldm.modules.attention as attention
        inner = attention.attention_pytorch
        def product(q, k, v, heads, mask=None, **kw):
            context = entered["c"]
            text, picture = context.shape[1], 256
            if kind == "zimage":
                text += (-text) %% 32
                context = torch.nn.functional.pad(context, (0, 0, 0, text - context.shape[1]))
            if mask is not None and not entered["taken"] and mask.shape[-1] in (text, text + picture) and mask.shape[-2] in (picture, text + picture):
                entered["taken"] = True
                note(mask[:, :, -picture:, :text], context)
            return inner(q, k, v, heads, mask=mask, **kw)
        patches = [mock.patch.object(attention, "attention_pytorch", product)]
    ready = prompt_syntax.with_steps(patched, positive, negative)
    noise = comfy.sample.prepare_noise(latent, 5)
    for one in patches:
        one.start()
    try:
        with torch.inference_mode():
            comfy.sample.sample(ready, noise, STEPS, 5.0, "euler", "simple", positive, negative, latent, seed=5, disable_pbar=True)
    finally:
        for one in patches:
            one.stop()
    return " | ".join("%%s,%%s;%%s" %% (rows[sigma].get(0, ("-", "-")) + (rows[sigma].get(1, ("-", "-"))[0],)) for sigma in sorted(rows, reverse=True))

for kind in ("sdxl", "anima", "zimage", "flux2klein"):
    for name, words in (("plain", ("aa", "n", ["ll", "rrr"])),
                        ("main", ("[aa:bbb:0.5]", "n", ["ll", "rrr"])),
                        ("turns", ("[aa|bbb]", "n", ["ll", "rrr"])),
                        ("negative", ("aa", "[n:mm:0.5]", ["ll", "rrr"])),
                        ("region", ("aa", "n", ["[ll:kkkk:2]", "rrr"])),
                        ("both", ("[aa:bbb:0.25]", "n", ["[ll:kkkk:0.5]", "rrr"]))):
        print("==", kind, name, seen(kind, *words))
    print("==", kind, "hires", seen(kind, "[aa:bbb:0.5]", "n", ["[ll:kkkk:1.5]", "rrr"], hires=STEPS))
"""

# For each of the four steps: the first letters of the words the picture sees at its left edge and
# at its right edge, and of the negative ones at the left. The base's words are a then b, the left
# region's l then k, the right region's r. A change at 0.5 of 4 steps comes after the third of
# them, as in A1111.
WANTED = [
    ("plain", "al,ar;n | al,ar;n | al,ar;n | al,ar;n"),
    ("main", "al,ar;n | al,ar;n | al,ar;n | bl,br;n"),
    ("turns", "al,ar;n | al,ar;n | bl,br;n | al,ar;n"),
    ("negative", "al,ar;n | al,ar;n | al,ar;n | al,ar;m"),
    ("region", "al,ar;n | al,ar;n | al,ar;n | ak,ar;n"),
    ("both", "al,ar;n | al,ar;n | bl,br;n | bk,br;n"),
    ("hires", "bl,br;n | bl,br;n | bl,br;n | bk,br;n"),
]


@unittest.skipUnless(os.path.isdir(os.path.join(CORE, "comfy")), "ComfyUI's core is not in app/core")
class RegionStepsTest(unittest.TestCase):
    def test_the_words_of_each_step_reach_their_places(self):
        """[GEN-082] Words that change over the steps go on past their first text with regions."""
        done = subprocess.run([sys.executable, "-c", SCRIPT % (CORE, REPO)], cwd=CORE, capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=600)
        if done.returncode:
            skip_without_a_package(done.stderr)
        self.assertEqual(done.returncode, 0, done.stderr[-3000:])
        found = [line.split(" ", 3)[1:] for line in done.stdout.splitlines() if line.startswith("== ")]
        self.assertEqual(found, [[kind, name, steps] for kind in ("sdxl", "anima", "zimage", "flux2klein") for name, steps in WANTED])


if __name__ == "__main__":
    unittest.main()
