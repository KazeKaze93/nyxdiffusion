"""What a model file is by its header: the folder it belongs in, and whether this engine can put
it together. Asked by the app's server once a file was downloaded (POST /worker/models/what); a
file whose header says nothing certain is left alone.

The families the engine runs are told by their own tables (comfy, video, audio, mesh). NOT_HERE
names, by the tensors ComfyUI's model_detection tells them by, those that people download most
and that are not put together. The page's table of the names sites use is ui/src/lib/runs.json."""
import os
from typing import Any, Dict

from . import audio, comfy, flux1, mesh, video
from .shared import tensors_of

# (what it is called, tensors it has, tensors it has not), the more certain first.
NOT_HERE = [
    ("FLUX.3", ("single_stream_modulations.txt.lin.weight", "emb_in.image.weight"), ()),
    ("FLUX.2 dev", ("double_stream_modulation_img.lin.weight",), ()),
    ("Chroma1-Radiance", ("distilled_guidance_layer.", "nerf_blocks."), ()),
    ("Stable Diffusion 3", ("joint_blocks.0.context_block.attn.qkv.weight",), ()),
    ("AuraFlow", ("double_layers.0.attn.w1q.weight",), ()),
    ("HunyuanDiT", ("mlp_t5.0.weight",), ()),
    ("HiDream", ("caption_projection.0.linear.weight",), ()),
    ("Mochi", ("t5_yproj.weight",), ()),
    ("OmniGen2", ("time_caption_embed.timestep_embedder.linear_1.bias",), ("double_stream_layers.0.img_instruct_attn.processor.img_to_q.weight",)),
    ("CogVideoX", ("blocks.0.norm1.linear.weight", "blocks.0.attn1.to_q.weight"), ("img_in.weight",)),
    ("Lumina 2", ("cap_embedder.1.weight", "noise_refiner.0.attention.k_norm.weight"), ()),
    ("Qwen-Image-Layered", ("txt_norm.weight", "img_in.weight", "time_text_embed.addition_t_embedding.weight"), ()),
]
# Those of them ComfyUI's core draws with and this program was not tried with: neither "runs" nor "does not run".
CORE_DRAWS = ("Chroma1-Radiance", "Stable Diffusion 3", "AuraFlow", "HunyuanDiT", "HiDream", "OmniGen2", "Lumina 2")
# Text encoders and VAEs by themselves: only the plainest signs of each.
ENCODERS = ("encoder.block.0.layer.0.SelfAttention.k.weight", "model.layers.0.self_attn.q_proj.weight", "text_model.encoder.layers.0.self_attn.k_proj.weight")
# The parts that make a checkpoint of a diffusion model.
INSIDE = ("first_stage_model.", "vae.", "conditioner.", "cond_stage_model.", "text_encoders.")


def _ends(names, end):
    # type: (Any, str) -> bool
    """Whether a tensor has this name, behind any prefix; an end with a dot is the name of a part."""
    if end.endswith("."):
        return any(end in name for name in names)
    return any(name == end or name.endswith("." + end) for name in names)


def known(name, header):
    # type: (str, Dict[str, Any]) -> bool
    """Whether a file is one this program has a word of its own for: a LoRA, a model of a family of any station, one
    it says it does not run, an UNet of SD. What is left is asked of ComfyUI's core (nyxdiffusion.others)."""
    names, file = [one for one in header if one != "__metadata__"], os.path.basename(name)
    if name.lower().endswith(".gguf") or any(end in one for one in names[:50] for end in (".lora_down.", ".lora_up.", ".lora_A.", ".lora_B.")):
        return True
    if _ends(names, "input_blocks.0.0.weight") or flux1.in_bits(header) or flux1.tool(file, header) or comfy.told_by(header) or comfy.edit_only_of(file, header):
        return True
    if video.is_upscaler(header) or video.upscaler_factor(header) or video.not_yet(file, header) or video.half_family(file, header) or video.hunyuan_kind(file, header):
        return True
    return any(family.family_of_names(header, checkpoint=True) or family.family_of_names(header) for family in (video, audio, mesh))


def what(path, kind=""):
    # type: (str, str) -> Dict[str, Any]
    """{"kind": the folder it belongs in or "", "runs": True, False or None (not known),
    "called": the name of a family that does not run}. `kind`: the folder it is in now."""
    nothing = {"kind": "", "runs": None, "called": ""}
    header = tensors_of(path)
    if not isinstance(header, dict) or not header:
        return nothing
    names = [name for name in header if name != "__metadata__"]
    file = os.path.basename(path)

    def found(place, runs=None, called=""):
        return {"kind": place, "runs": runs, "called": called}

    if any(end in name for name in names[:50] for end in (".lora_down.", ".lora_up.", ".lora_A.", ".lora_B.")):
        return found("loras")
    inside = [one for one in INSIDE if any(name.startswith(one) for name in names)]
    if flux1.in_bits(header):
        return found("checkpoints" if inside else "diffusion_models", False, "NF4 (bitsandbytes)")
    tool = flux1.tool(file, header)
    if tool:
        return found("" if "Redux" in tool else "checkpoints" if inside else "diffusion_models", False, tool)
    if comfy.told_by(header) or comfy.edit_only_of(file, header):
        return found("checkpoints" if inside else "diffusion_models", True)
    if video.is_upscaler(header) or video.upscaler_factor(header):
        return found("diffusion_models", True)
    if video.is_sam3(header):
        return found("checkpoints", True)
    called = video.not_yet(file, header)
    if called:
        return found("" if inside else "diffusion_models", False, called)
    if video.half_family(file, header):
        return found("diffusion_models", True)
    if video.hunyuan_kind(file, header):
        return found("diffusion_models", True)
    for family in (video, audio, mesh):
        if family.family_of_names(header, checkpoint=True):
            return found("checkpoints", True)
        if family.family_of_names(header):
            return found("diffusion_models", True)
    if inside and any(name.startswith("model.diffusion_model.") for name in names):
        # The plain loader of checkpoints takes what has its parts in it; the UNet of SD is what it is made for.
        return found("checkpoints", True if _ends(names, "input_blocks.0.0.weight") else None)
    for called, has, lacks in NOT_HERE:
        if all(_ends(names, one) for one in has) and not any(_ends(names, one) for one in lacks):
            return found("diffusion_models", None if called in CORE_DRAWS else False, "" if called in CORE_DRAWS else called)
    if kind in ("checkpoints", "diffusion_models") and not any("diffusion_model" in name for name in names):
        if any(one in header for one in ENCODERS):
            return found("text_encoders")
        if "decoder.conv_in.weight" in header and "decoder.conv_out.weight" in header:
            return found("vae")
    return nothing
