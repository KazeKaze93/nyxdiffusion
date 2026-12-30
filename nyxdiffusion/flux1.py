"""The files of FLUX.1 told apart by their header: dev and schnell are families of comfy.FAMILIES
and Kontext one of comfy.EDIT_ONLY; Fill, Canny, Depth and Redux are named here, so that they are
not run as a plain model. Also the files kept in bitsandbytes' NF4, of any model, which ComfyUI's
core does not read. Plain Python, by the names and shapes of the tensors alone."""
import os
import re
from typing import Any, Dict

# What bitsandbytes writes beside a weight it keeps in four or eight bits.
BITS = (".quant_state.bitsandbytes__", ".weight_format", ".SCB")
# The second side of img_in.weight: the picture's own 64 channels, and what stands beside them.
PLAIN, CONTROL, FILL = 64, 128, 384


def in_bits(tensors):
    # type: (Dict[str, Any]) -> bool
    """Whether a file is kept in bitsandbytes' four bits (NF4, FP4) or eight."""
    return any(name.endswith(BITS[1:]) or BITS[0] in name for name in tensors)


def _side(tensors, end, side):
    # type: (Dict[str, Any], str, int) -> int
    for name, about in tensors.items():
        if (name == end or name.endswith("." + end)) and isinstance(about, dict):
            shape = about.get("shape") or []
            return int(shape[side]) if len(shape) > side else 0
    return 0


def _word(file):
    # type: (str) -> str
    named = os.path.basename(str(file).replace("\\", "/")).lower()
    return "Canny" if "canny" in named else "Depth" if "depth" in named else "Canny or Depth"


def tool(file, tensors):
    # type: (str, Dict[str, Any]) -> str
    """"FLUX.1 Fill", "FLUX.1 Canny", "FLUX.1 Depth" (or both words where the name does not say) or
    "FLUX.1 Redux" for a file of those; "" for any other. Canny and Depth are alike inside."""
    if "redux_up.weight" in tensors and "redux_down.weight" in tensors:
        return "FLUX.1 Redux"
    ends = set(name[name.rfind("double_blocks."):] for name in tensors if "double_blocks.0.img_attn.qkv.weight" in name)
    if "double_blocks.0.img_attn.qkv.weight" not in ends or _side(tensors, "txt_in.weight", 1) != 4096:
        return ""
    wide = _side(tensors, "img_in.weight", 1)
    return "FLUX.1 Fill" if wide == FILL else "FLUX.1 " + _word(file) if wide == CONTROL else ""


def control_lora(file, names):
    # type: (str, Any) -> str
    """The same name for the LoRA form of Canny and Depth, which widens the model's first layer for
    a second picture; "" for a LoRA of any other kind."""
    if "img_in.lora_A.weight" in names and "single_blocks.0.norm.key_norm.scale" in names:
        return "FLUX.1 " + _word(file)
    return ""


# The LoRAs of XLabs name the attention of a block their own way. ComfyUI reads those names only in
# a file that changes every block, and passes over the others without a word.
XLABS = re.compile(r"^(?:diffusion_model\.)?((?:double|single)_blocks\.\d+)\.processor\.(qkv_lora|proj_lora)([12]?)\.(down|up)\.weight$")
XLABS_LAYERS = {("qkv_lora", "1"): "img_attn.qkv", ("proj_lora", "1"): "img_attn.proj", ("qkv_lora", "2"): "txt_attn.qkv",
                ("proj_lora", "2"): "txt_attn.proj", ("qkv_lora", ""): "linear1_qkv", ("proj_lora", ""): "linear2"}
# What PEFT itself writes for a model of diffusers (Wuli's quick LoRAs of Qwen-Image): ComfyUI reads the
# layers of FLUX.1 and Qwen-Image under "transformer." and passes over these.
PEFT_START = "base_model.model."
PEFT = re.compile(r"^base_model\.model\.(single_)?transformer_blocks\.")


def usual_names(state):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """A LoRA with XLabs' names, or PEFT's before the names of diffusers, under those ComfyUI reads;
    any other file as it is."""
    made = {}
    peft = any(PEFT.match(name) for name in state)
    for name, tensor in state.items():
        if peft and name.startswith(PEFT_START):
            name = "transformer." + name[len(PEFT_START):]
        found = XLABS.match(name)
        if found:
            block, layer, side, way = found.groups()
            name = "diffusion_model.%s.%s.lora_%s.weight" % (block, XLABS_LAYERS[(layer, side)], way)
        made[name] = tensor
    return made
