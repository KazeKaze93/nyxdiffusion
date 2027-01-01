"""An index of the host's checkpoints, LoRAs and embeddings: what is known of each file without
loading it.

For each model file it reads only what lies beside it or at its start:
- the preview picture the host and the Civitai tools put next to it (NAME.preview.png, or
  NAME.png and the like);
- the sidecar NAME.json the A1111 family's LoRA page and Civitai tools write: description,
  activation text (trigger words), preferred weight, notes, sha256, Civitai ids;
- the header of a .safetensors file: what it was trained on and for which kind of model, and
  the tags of its training pictures, most frequent first.

The host's files are only read, never written. What was read is kept in a cache file in
NyxDiffusion's data folder, by path, size and time, so a folder of hundreds of LoRAs is read once.
Plain Python, nothing of a host: the host says where its folders are (Host.model_folders()).
"""
import json
import os
import re
import struct
import threading
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional

from . import anima_blocks
from .shared import Guard

KINDS = ("checkpoints", "loras", "embeddings")
EXTENSIONS = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".sft")
PICTURES = (".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp", ".png", ".jpg", ".jpeg", ".webp")
PICTURE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
MOST_HEADER = 32 * 1024 * 1024   # a header longer than this is not read
MOST_TAGS = 30
CACHE_VERSION = 16   # 2: the base is also told from the tensors' names; 3: checkpoints have a line; 4: audio, 3D and video told; 5: Wan and Hunyuan told; 6: video LoRAs have a line; 7: LoRAs of FLUX.1 and FLUX.2 told; 8: MiniMax H3 Image told from the video model; 9: Qwen-Image told, and its Edit apart; 10: FLUX.3 told; 11: LoRAs of HunyuanVideo 1.5 have a line; 12: LoRAs of Chroma told from FLUX.1's; 13: ERNIE-Image told; 14: LoRAs of Anima say for how many blocks; 15: Ideogram 4 told; 16: ACE-Step as one file told


def read_safetensors_shapes(path):
    # type: (str) -> tuple
    """(metadata, {tensor name: shape}) of a .safetensors file's header; ({}, {}) for another
    file or a bad header. Only the header is read, not the tensors."""
    if not path.lower().endswith((".safetensors", ".sft")):
        return {}, {}
    try:
        with open(path, "rb") as source:
            length = struct.unpack("<Q", source.read(8))[0]
            if length <= 0 or length > MOST_HEADER:
                return {}, {}
            header = json.loads(source.read(length).decode("utf-8"))
    except Exception:
        return {}, {}
    if not isinstance(header, dict):
        return {}, {}
    found = header.get("__metadata__")
    meta = dict((str(key), str(value)) for key, value in found.items()) if isinstance(found, dict) else {}
    shapes = {}
    for key, value in header.items():
        if key != "__metadata__":
            shape = value.get("shape") if isinstance(value, dict) else None
            shapes[str(key)] = tuple(shape) if isinstance(shape, list) else ()
    return meta, shapes


def read_safetensors_kinds(path):
    # type: (str) -> list
    """[(tensor name, how its numbers are kept, shape)] of a .safetensors file's header; [] for
    another file or a bad header."""
    if not path.lower().endswith((".safetensors", ".sft")):
        return []
    try:
        with open(path, "rb") as source:
            length = struct.unpack("<Q", source.read(8))[0]
            if length <= 0 or length > MOST_HEADER:
                return []
            header = json.loads(source.read(length).decode("utf-8"))
        return [(str(key), str(value["dtype"]), tuple(int(side) for side in value["shape"]))
                for key, value in header.items() if key != "__metadata__"]
    except Exception:
        return []


def read_safetensors(path):
    # type: (str) -> tuple
    """(metadata, tensor names) of a .safetensors file's header; ({}, []) for another file or a
    bad header. Only the header is read, not the tensors."""
    meta, shapes = read_safetensors_shapes(path)
    return meta, list(shapes)


def read_header(path):
    # type: (str) -> Dict[str, str]
    """The metadata of a .safetensors file's header, or {} for another file or a bad header."""
    return read_safetensors(path)[0]


# When the metadata does not say, the names of the tensors do: (pattern, name), the first that
# any name holds. Checked against the user's own files: SDXL checkpoints and LoRAs, Anima,
# FLUX.2 Klein and Z-Image diffusion models.
BY_TENSORS = [
    # Not models of pictures, though some of them lie among the checkpoints (audio, mesh, video).
    (r"hk_music_token_pair_proj|(^|\.)to_global_embed\.0\.weight$", "Audio"),
    (r"^model\.blocks\.0\.attn1\.k_norm\.weight$", "3D"),
    (r"(^|\.)patchify_proj\.weight$|individual_token_refiner|(^|\.)adaln_t_table$|(^|\.)audio_patch_proj\.", "Video"),
    (r"(^|\.)img2shape\.", "3D"),
    (r"^(model\.diffusion_model\.)?decoder\.condition_embedder\.", "Audio"),
    # Wan, a whole model or a LoRA: its layers are q, k, v, o, where Anima's are q_proj, k_proj.
    (r"(^|[._])blocks[._]\d+[._](self|cross)_attn[._](q|k|v|o|k_img|v_img)\.", "Video"),
    # A LoRA of MiniMax H3, and one of LTX with sound.
    (r"(^|[._])blocks[._]\d+[._]attn[._]qkv_proj[._]|(^|[._])transformer_blocks[._]\d+[._](audio_attn\d|audio_to_video_attn|video_to_audio_attn)[._]", "Video"),
    (r"txt_in\.text_norm|img_mlp[._]gate_(up|layer)", "Qwen-Image 2.1"),
    # Krea 2, a whole model or a LoRA, by its own names or those of diffusers (text_fusion, attn.to_gate).
    (r"(^|[._])(txtfusion|text_fusion)[._]|(^|[._])blocks[._]\d+[._]attn[._]((wq|wk|wv|wo)[._]|to_gate(\.|_lora))", "Krea 2"),
    # MOSS-Image, a whole model or a LoRA: its q, k, v and o stand under "proj".
    (r"shared_block_modulation|(^|[._])layers[._]\d+[._]proj[._](ffn_up_gate|ffn_down|qkv|q|k|v|o)[._]", "MOSS-Image"),
    # Ideogram 4, a whole model or a LoRA: Z-Image's say attention.out.
    (r"(^|[._])layers[._]\d+[._](attention[._]o[._]|adaln_modulation[._]lora)|(^|[._])(embed_image_indicator|llm_cond_proj)[._]", "Ideogram 4"),
    # ERNIE-Image, a whole model or a LoRA.
    (r"(^|[._])layers[._]\d+[._](self_attention[._]to_(q|k|v|out)|mlp[._]linear_fc2)[._]", "ERNIE-Image"),
    # HunyuanVideo's LoRAs: FLUX.1's blocks, one more of each, their layers called otherwise.
    (r"(^|[._])double_blocks[._]19[._]|(^|[._])single_transformer_blocks[._]3[89][._]attn[._]to_[qkv][._]|(^|[._])(double|single)_blocks[._]\d+[._](((img|txt)_mod|modulation)[._]linear|(img|txt)_mlp[._]fc[12])[._]", "Video"),
    # FLUX.3, a whole model or a LoRA: before FLUX.2 and FLUX.1, whose blocks diffusers calls the same.
    (r"(^|[._])(content_mode_blocks|txt_mode_blocks|mode_blocks[._]image(_cond)?)[._]|(^|[._])(early|single)_stream_modulations[._]|(^|[._])single_blocks[._]\d+[._]((q|k|v)_proj|qkv|attn_out|mlp_(in|out))[._]|(^|[._])single_transformer_blocks[._]\d+[._]ff[._]linear_(in|out)[._]", "FLUX.3"),
    # FLUX.2 and FLUX.1, a whole model or a LoRA (kohya, diffusers, ai-toolkit, XLabs). FLUX.1 has a modulation in
    # each block and 19 double blocks, FLUX.2 has 8 at most; where the names say neither, flux_line tells.
    (r"double_stream_modulation_img|(^|[._])single_transformer_blocks[._]\d+[._]attn[._]to_qkv_mlp_proj[._]|(^|[._])transformer_blocks[._]\d+[._]ff(_context)?[._]linear_(in|out)[._]", "FLUX.2"),
    (r"distilled_guidance_layer", "Chroma"),
    (r"(^|[._])(double|single)_blocks[._]\d+[._](((img|txt)_mod|modulation)[._]lin[._]|processor[._](qkv|proj)_lora)|(^|[._])double_blocks[._](8|9|1[0-8])[._](img|txt)_(attn|mlp)[._]|(^|[._])single_transformer_blocks[._]\d+[._](attn[._]to_[qkv]|proj_mlp|proj_out|norm[._]linear)[._]", "FLUX.1"),
    (r"cap_embedder|context_refiner", "Z-Image"),
    (r"llm_adapter|^net\.blocks\.|lora_unet_blocks_\d+_cross_attn", "Anima"),
    (r"^conditioner\.embedders\.1\.|^lora_te2_", "SDXL"),
    (r"^cond_stage_model\.model\.", "SD 2"),
    (r"^cond_stage_model\.transformer\.|^lora_te_|^lora_te1_|lora_unet_down_blocks_", "SD 1.5"),
]


def base_by_tensors(names):
    # type: (List[str]) -> str
    for pattern, name in BY_TENSORS:
        test = re.compile(pattern)
        if any(test.search(key) for key in names):
            return name
    return ""


# The video models a LoRA is made for, by a layer's name and how wide it is: (pattern, {width: line}),
# None for any width. Wan 2.1 and Wan 2.2 of 14B are one: their layers are the same.
VIDEO_LINES = [
    (r"(^|[._])blocks[._]\d+[._]attn[._]qkv_proj[._]", {None: "MiniMax H3"}),
    (r"(^|[._])blocks[._]\d+[._](attn[._]out_proj|mlp[._]fc[12])[._]", {7168: "MiniMax H3", 5376: "MiniMax H3", 14336: "MiniMax H3"}),
    (r"(^|[._])transformer_blocks[._]\d+[._](audio_attn\d|audio_to_video_attn|video_to_audio_attn)[._]", {None: "LTX-2"}),
    (r"(^|[._])blocks[._]\d+[._](self|cross)_attn[._](q|k|v)[._]", {5120: "Wan 14B", 3072: "Wan 2.2 5B", 1536: "Wan 1.3B"}),
    (r"^(diffusion_model|transformer)\.transformer_blocks\.\d+\.attn1\.to_(q|k|v)\.", {4096: "LTX-2", 2048: "LTX-Video"}),
    # FLUX's blocks are 3072 wide, and so are those of the first HunyuanVideo.
    (r"(^|[._])double_blocks[._]\d+[._](img|txt)_attn[._]?(qkv|q|k|v)[._]", {2048: "HunyuanVideo 1.5"}),
]
# The side of a LoRA that takes what goes into the layer, or the layer's own weight: its second side is the width.
TAKES_IN = re.compile(r"(lora_A(\.default)?|lora_down|lora\.down|(self|cross)_attn\.[qkv]|to_[qkv])\.weight$|\.diff$")


# A LoRA of FLUX.1 or FLUX.2 on a few blocks only: how long the side of a layer is that FLUX.1 has, by the
# layer and the half of the LoRA; another length is FLUX.2's.
FLUX_SIDES = [
    (re.compile(r"(^|[._])single_blocks[._]\d+[._]linear1[._]lora(_up|\.up|_B)(\.default)?\.weight$"), 0, 21504),
    (re.compile(r"(^|[._])single_blocks[._]\d+[._]linear2[._]lora(_down|\.down|_A)(\.default)?\.weight$"), 1, 15360),
    (re.compile(r"(^|[._])double_blocks[._]\d+[._](img|txt)_mlp[._]0[._]lora(_up|\.up|_B)(\.default)?\.weight$"), 0, 12288),
]


def flux_line(shapes):
    # type: (Mapping[str, Any]) -> str
    """"FLUX.1" or "FLUX.2" for a LoRA whose names fit both, by {tensor name: shape}; "" where it has none of those layers."""
    for name, shape in shapes.items():
        for test, side, length in FLUX_SIDES:
            if test.search(name) and len(shape) == 2:
                return "FLUX.1" if int(shape[side]) == length else "FLUX.2"
    return ""


# Chroma has FLUX.1's blocks but for the modulation in each, so a LoRA of it reads as one of FLUX.1: it is
# Chroma's where that is said of it and it changes nothing Chroma has not.
CHROMA_SAID = re.compile(r"(^|[^a-z])chroma(hd|flash)?([^a-z]|$)")
FLUX_ALONE = re.compile(r"(^|[._])((img|txt)_mod|modulation|norm1(_context)?|norm|guidance_in|vector_in|time_text_embed|lora_te1)[._]")


def chroma_line(shapes, *said):
    # type: (Mapping[str, Any], *Any) -> bool
    """Whether a LoRA that reads as one of FLUX.1 is of Chroma, by its {tensor name: shape} and what is `said` of it."""
    return any(CHROMA_SAID.search(str(one or "").lower()) for one in said) and not any(FLUX_ALONE.search(name) for name in shapes)


# MiniMax H3 Image has the layers of MiniMax H3, the video model, and so have the LoRAs of both: only what
# is said of a LoRA (its metadata, Civitai's base model, its name) tells whose it is. The model itself has
# no sound, and six output heads (comfy.FAMILIES).
H3_IMAGE = "MiniMax H3 Image"
H3_SAID = re.compile(r"h3.?image")


def h3_image(shapes, *said):
    # type: (Mapping[str, Any], *Any) -> bool
    """Whether a file is MiniMax H3 Image or a LoRA of it, by its {tensor name: shape} and what is `said` of it."""
    whole = [shape for name, shape in shapes.items() if name.endswith("final_layer.video_out.weight")]
    if whole:
        return list(whole[0][:1]) == [576] and not any(name.endswith("audio_patch_proj.weight") for name in shapes)
    return video_line(shapes) == "MiniMax H3" and any(H3_SAID.search(str(one or "").lower()) for one in said)


# Qwen-Image and Qwen-Image-Edit are one architecture: which of them a file is of is only said (the
# metadata, Civitai's base model, the name), but for Edit 2511 and Layered, which have a tensor of their own.
# A LoRA is told by a layer only they have, or by blocks 3072 wide past the 19 that FLUX.1 has under these names.
QWEN_LAYERS = re.compile(r"(^|[._])(img|txt)_(mlp[._]net|mod[._]1)[._]")
QWEN_ATTENTION = re.compile(r"(?:^|\.|unet_|transformer_|lycoris_|diffusion_model_)transformer_blocks[._](\d+)[._]attn[._](?:to|add)_")
QWEN_WIDE = 3072
QWEN_SAID = re.compile(r"qwen")
QWEN_21 = re.compile(r"qwen.?(image)?.?2([._-]?1)?($|[^0-9])")
QWEN_EDIT = re.compile(r"(^|[^a-z]|image|qwen)edit|2509|2511")


def qwen_line(shapes, *said):
    # type: (Mapping[str, Any], *Any) -> str
    """"Qwen-Image", "Qwen-Image-Edit" or "Qwen-Image-Layered" for a model or a LoRA of those, by its
    {tensor name: shape} and what is `said` of it; "" for any other file."""
    words = [str(one or "").lower() for one in said]
    told = any(QWEN_SAID.search(one) for one in words) and not any(QWEN_21.search(one) for one in words)
    single = any("single_transformer_blocks" in name for name in shapes)
    fits = False
    for name, shape in shapes.items():
        wide = QWEN_WIDE in shape or ".lokr_" in name or ".hada_" in name
        found = QWEN_ATTENTION.search(name)
        if wide and (QWEN_LAYERS.search(name) or found and not single and (told or int(found.group(1)) > 19 and QWEN_WIDE in shape)):
            fits = True
            break
    if not fits:
        return ""
    if any(name.endswith("time_text_embed.addition_t_embedding.weight") for name in shapes) or any("layered" in one for one in words):
        return "Qwen-Image-Layered"
    if any(name.endswith("__index_timestep_zero__") for name in shapes) or any(QWEN_EDIT.search(one) for one in words):
        return "Qwen-Image-Edit"
    return "Qwen-Image"


def video_line(shapes):
    # type: (Mapping[str, Any]) -> str
    """The video model a LoRA, or a model, is of, by {tensor name: shape} of its header; "" where they do not say."""
    for pattern, widths in VIDEO_LINES:
        test = re.compile(pattern)
        found = [name for name in shapes if test.search(name)]
        if not found:
            continue
        if None in widths:
            return widths[None]
        for name in found:
            width = shapes[name][1] if TAKES_IN.search(name) and len(shapes[name]) > 1 else None
            if isinstance(width, int) and width in widths:
                return widths[width]
    return ""


# How wide the words are that a ControlNet's attention takes: the one sure mark of its base, as
# neither its metadata nor the names of its tensors tell SD 1.5 from SDXL.
WIDTHS = {768: "SD 1.5", 1024: "SD 2", 2048: "SDXL"}


def control_base(path):
    # type: (str) -> str
    """The base a ControlNet file is made for, by its header; "" where it cannot be told."""
    for name, shape in read_safetensors_shapes(path)[1].items():
        if re.search(r"attn2\.to_k\.(weight|down)$", name) and len(shape) == 2:
            return WIDTHS.get(int(shape[1]), "")
    return ""


def control_family(path):
    # type: (str) -> Dict[str, Any]
    """What a ControlNet file made for a model of a family of its own is, by its header: {"base": the name of
    its models, "way": how the engine puts it on ("net", ComfyUI's ControlNet; "patch", a model patch), "types":
    the kinds of guide its maker names (nyxdiffusion.controls), none for a file that only fills a spot, "dark": its lines are
    black on white}. {} for the
    files of SD and SDXL and for any other file. Several makers name their files alike or not at all
    (diffusion_pytorch_model), so the name only narrows what the header says."""
    from . import controls

    shapes = read_safetensors_shapes(path)[1]
    name = os.path.basename(path).lower()

    def side(tensor, which):
        shape = shapes.get(tensor) or ()
        return int(shape[which]) if len(shape) > which else 0

    def told(base, way, types):
        own = [kind for kind in controls.kinds_named(name) if kind != "inpaint"] if not controls.is_union(name) else []
        return {"base": base, "way": way, "types": tuple(own or types)}

    newest = "2602" in name  # the files of alibaba-pai of that month know more kinds
    if "lllite_conditioning1.conv1.weight" in shapes:
        found = told("Anima", "patch", () if side("lllite_conditioning1.conv1.weight", 1) == 4 else ("lines", "edges", "scribble", "recolor"))
        # kohya-ss taught the one for lines on black lines over white; the readers draw them white on black.
        return dict(found, dark=True) if found["types"] == ("lines",) else found
    if "control_all_x_embedder.2-1.weight" in shapes:
        return told("Z-Image", "patch", ("pose", "edges", "softedge", "depth") + (("scribble",) if newest or "2601" in name else ())
                    + (("recolor",) if newest else ()))
    if "control_img_in.weight" in shapes:
        taken = (side("control_img_in.weight", 0), side("control_img_in.weight", 1))
        if taken == (4096, 129):
            return told("Qwen-Image 2.1", "patch", ("pose", "lines", "edges", "softedge", "scribble", "depth", "recolor"))
        if taken[0] == 3072:
            return told("Qwen-Image", "net", ("pose", "edges", "softedge", "scribble", "depth") + (("recolor",) if newest else ()))
        return {"base": "FLUX.2 dev", "way": "", "types": ()} if taken[0] == 6144 else {}
    if "control_proj_in.weight" in shapes and "control_blocks.0.attn.qkv_proj.weight" in shapes:
        return told("MiniMax H3", "patch", ("pose", "edges", "softedge", "depth")
                    + (("scribble", "recolor") if "control_blocks.9.after_proj.weight" in shapes else ()))
    if "controlnet_blocks.0.y_rms.weight" in shapes:
        return told("Qwen-Image", "patch", () if side("img_in.weight", 1) > 64 else ("edges", "depth"))
    if "controlnet_x_embedder.weight" in shapes:
        fills = side("controlnet_x_embedder.weight", 1) > 64
        if "txt_norm.weight" in shapes:
            return told("Qwen-Image", "net", () if fills else ("pose", "edges", "softedge", "depth"))
        if side("context_embedder.weight", 1) == 4096 and side("controlnet_x_embedder.weight", 0) == 3072:
            numbered = "controlnet_mode_embedder.weight" in shapes
            return told("FLUX.1", "net", () if fills else ("pose", "edges", "depth", "tile", "recolor") if numbered
                        else ("pose", "edges", "softedge", "depth", "recolor"))
        return {}
    if "input_hint_block.0.weight" in shapes and "double_blocks.0.img_attn.qkv.weight" in shapes:
        return told("FLUX.1", "net", ())
    return {}


# The names of video models, in lower case, as headers and Civitai write them.
VIDEO = r"(^|[^a-z])(wan.?(video|2)|hunyuan.?video|ltx|mochi|cogvideo)"

# What a header's architecture or base version says, to a short name: (pattern, name).
BASES = [
    (VIDEO, "Video"),
    (r"krea.?2", "Krea 2"),
    (r"moss.?image", "MOSS-Image"),
    (r"ideogram[-_. ]?v?4[-_. ]6([^0-9]|$)", "Ideogram 4.6"),
    (r"ideogram[-_. ]?v?4", "Ideogram 4"),
    (r"ernie.?image|(^|[^a-z])ernie([^a-z]|$)", "ERNIE-Image"),
    (r"h3.?image", "MiniMax H3 Image"),
    (r"qwen.?image.?2([._-]?1)?($|[^0-9])", "Qwen-Image 2.1"),
    (r"qwen.?image", "Qwen-Image"),
    (r"chroma", "Chroma"),
    (r"flux.?3", "FLUX.3"),
    (r"flux.?2", "FLUX.2"),
    (r"flux", "FLUX.1"),
    (r"z.?image", "Z-Image"),
    (r"anima|cosmos", "Anima"),
    (r"stable-diffusion-3|sd3", "SD3"),
    (r"sdxl|stable-diffusion-xl", "SDXL"),
    (r"sd.?v?2|stable-diffusion-v2", "SD 2"),
    (r"sd.?v?1|stable-diffusion-v1", "SD 1.5"),
]

# The model a LoRA was trained on, from its name, to the line it belongs to.
LINES = [
    (r"noob", "NoobAI"),
    (r"illustrious|illu", "Illustrious"),
    (r"pony", "Pony"),
    (r"animagine", "Animagine"),
]
LINE_NAMES = tuple(name for _, name in LINES)


def base_of(meta):
    # type: (Dict[str, str]) -> str
    """What kind of model a file is for, from its header: "SDXL", "SD 1.5", "FLUX.1"... or ""."""
    for key in ("modelspec.architecture", "ss_base_model_version", "ss_v2", "ss_sd_model_name"):
        value = str(meta.get(key) or "").lower()
        if key == "ss_v2":
            if value == "true":
                return "SD 2"
            continue
        for pattern, name in BASES:
            if value and re.search(pattern, value):
                return name
    return ""


def line_of(meta, file_name="", civitai_base=""):
    # type: (Dict[str, str], str, str) -> str
    """The line of models a file belongs to (Illustrious, NoobAI, Pony...): for a LoRA the one
    it was trained on, from the name of the model in its header; else Civitai's base model as a
    sidecar gives it ("baseModel"); else the file's own name; or ""."""
    for text in (meta.get("ss_sd_model_name"), meta.get("modelspec.title"), civitai_base, file_name):
        text = str(text or "").lower()
        for pattern, name in LINES:
            if text and re.search(pattern, text):
                return name
    return ""


def tags_of(meta, most=MOST_TAGS):
    # type: (Dict[str, str], int) -> List[str]
    """The tags of a LoRA's training pictures, most frequent first, from its header."""
    try:
        frequency = json.loads(meta.get("ss_tag_frequency") or "{}")
    except Exception:
        return []
    counts = {}  # type: Dict[str, int]
    if isinstance(frequency, dict):
        for found in frequency.values():
            if isinstance(found, dict):
                for tag, count in found.items():
                    tag = str(tag).strip()
                    if tag and isinstance(count, (int, float)):
                        counts[tag] = counts.get(tag, 0) + int(count)
    return [tag for tag, _ in sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:most]]


def _sidecar(stem):
    # type: (str) -> Dict[str, Any]
    try:
        with open(stem + ".json", encoding="utf-8-sig") as source:
            found = json.load(source)
        return found if isinstance(found, dict) else {}
    except Exception:
        return {}


def _number(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value
    try:
        return float(str(value))
    except Exception:
        return None


def _picture(stem):
    # type: (str) -> str
    for ending in PICTURES:
        if os.path.isfile(stem + ending):
            return stem + ending
    return ""


def describe_file(kind, root, path):
    # type: (str, str, str) -> Dict[str, Any]
    """What is known of one model file without loading it."""
    stem = os.path.splitext(path)[0]
    relative = os.path.relpath(path, root).replace("\\", "/")
    side = _sidecar(stem)
    meta, shapes = read_safetensors_shapes(path)
    film = video_line(shapes) if kind == "loras" else ""
    base = qwen_line(shapes, meta.get("modelspec.architecture"), meta.get("ss_base_model_version"), meta.get("base_model"), side.get("baseModel"), os.path.basename(stem)) or base_of(meta) or (H3_IMAGE if h3_image(shapes, meta.get("base_model"), side.get("baseModel"), os.path.basename(stem)) else "") or base_by_tensors(list(shapes)) or flux_line(shapes) or ("Video" if film or re.search(VIDEO, str(side.get("baseModel") or "").lower()) else "")
    if base == "FLUX.1" and chroma_line(shapes, meta.get("modelspec.architecture"), meta.get("ss_base_model_version"), meta.get("base_model"), side.get("baseModel"), os.path.basename(stem)):
        base = "Chroma"
    stat = os.stat(path)
    version = side.get("modelVersionId")
    weight = _number(side.get("preferred weight"))
    entry = {
        "kind": kind,
        "name": os.path.basename(stem),
        "file": relative,
        "folder": os.path.dirname(relative),
        "size": int(stat.st_size),
        "modified": int(stat.st_mtime),
        "picture": bool(_picture(stem)),
        "description": str(side.get("description") or "").strip(),
        "triggers": str(side.get("activation text") or "").strip(),
        "weight": weight if weight else None,
        "notes": str(side.get("notes") or "").strip(),
        "sha256": str(side.get("sha256") or "").lower(),
        "civitai": {"model": side.get("modelId"), "version": version}
        if isinstance(version, int) or str(version or "").isdigit() else None,
        "base": base,
        "line": film if base == "Video" and kind == "loras" else line_of(meta, os.path.basename(stem), str(side.get("baseModel") or "")) if kind != "embeddings" else "",
        "blocks": anima_blocks.made_for(shapes, meta, os.path.basename(stem)) if kind == "loras" and base == "Anima" else None,
        "tags": tags_of(meta) if kind == "loras" else [],
        "title": str(meta.get("modelspec.title") or meta.get("ss_output_name") or "").strip(),
    }
    return entry


class ModelIndex(object):
    """The host's model files, as describe_file() says them, kept in a cache file.

    folders: a function giving {kind: [folder, ...]}; cache: the cache file's path, or None."""

    def __init__(self, folders, cache=None):
        # type: (Callable[[], Dict[str, Iterable[str]]], Optional[str]) -> None
        self.folders = folders
        self.cache_path = cache
        # The app's server keeps the same cache file (app/server/src/models.rs): it is read again
        # whenever it changed, under the lock file both hold.
        self._lock = Guard(cache, self._reload) if cache else threading.Lock()
        self._cache = None  # type: Optional[Dict[str, Any]]

    def _reload(self):
        self._cache = None

    def _load(self):
        if self._cache is None:
            self._cache = {}
            if self.cache_path:
                try:
                    with open(self.cache_path, encoding="utf-8") as source:
                        found = json.load(source)
                    if found.get("version") == CACHE_VERSION and isinstance(found.get("files"), dict):
                        self._cache = found["files"]
                except Exception:
                    pass
        return self._cache

    def _save(self):
        if not self.cache_path:
            return
        try:
            os.makedirs(os.path.dirname(self.cache_path), exist_ok=True)
            temporary = self.cache_path + ".tmp"
            with open(temporary, "w", encoding="utf-8") as target:
                json.dump({"version": CACHE_VERSION, "files": self._cache}, target, ensure_ascii=False)
            os.replace(temporary, self.cache_path)
            if isinstance(self._lock, Guard):
                self._lock.saved()
        except Exception:
            pass

    def roots(self, kind):
        # type: (str) -> List[str]
        found = (self.folders() or {}).get(kind) or []
        seen, roots = set(), []
        for folder in found:
            real = os.path.realpath(str(folder))
            if os.path.isdir(real) and real not in seen:
                seen.add(real)
                roots.append(real)
        return roots

    def files(self, kind):
        # type: (str) -> List[tuple]
        """(root, path) of every model file of a kind, following linked folders."""
        found = []
        seen = set()
        for root in self.roots(kind):
            for folder, _, names in os.walk(root, followlinks=True):
                for name in sorted(names):
                    if name.lower().endswith(EXTENSIONS):
                        path = os.path.join(folder, name)
                        real = os.path.realpath(path)
                        if real not in seen:
                            seen.add(real)
                            found.append((root, path))
        return found

    def list(self, kind, query=""):
        # type: (str, str) -> List[Dict[str, Any]]
        """The models of a kind, by folder and name; with a query, those whose name, title,
        trigger words, description or tags hold every word of it."""
        if kind not in KINDS:
            return []
        with self._lock:
            cache = self._load()
            changed = False
            made, names = [], set()
            for root, path in self.files(kind):
                # Of one name in two folders the host loads the first: the other is not listed.
                name = os.path.normcase(os.path.relpath(path, root))
                if name in names:
                    continue
                names.add(name)
                try:
                    stat = os.stat(path)
                except OSError:
                    continue
                stem = os.path.splitext(path)[0]
                side = stem + ".json"
                stamp = [int(stat.st_size), int(stat.st_mtime),
                         int(os.stat(side).st_mtime) if os.path.isfile(side) else 0, bool(_picture(stem))]
                key = "%s|%s" % (kind, os.path.realpath(path))
                kept = cache.get(key)
                # Also read again when it is reached from another folder now: its file is named
                # from the folder it is found in.
                if not kept or kept.get("stamp") != stamp or \
                        (kept.get("entry") or {}).get("file") != os.path.relpath(path, root).replace("\\", "/"):
                    kept = {"stamp": stamp, "entry": describe_file(kind, root, path)}
                    cache[key] = kept
                    changed = True
                made.append(kept["entry"])
            if changed:
                self._save()
        words = [word for word in re.split(r"\s+", str(query or "").lower()) if word]
        if words:
            def text(entry):
                return " ".join([entry["name"], entry["title"], entry["triggers"], entry["description"], " ".join(entry["tags"])]).lower()
            made = [entry for entry in made if all(word in text(entry) for word in words)]
        return sorted(made, key=lambda entry: (entry["folder"].lower(), entry["name"].lower()))

    def picture(self, kind, file):
        # type: (str, str) -> Optional[str]
        """The preview picture of a model named by its file as list() gives it, or None. Only
        a file inside one of the kind's folders is looked at."""
        if kind not in KINDS or not file:
            return None
        parts = str(file).replace("\\", "/").split("/")
        if any(part in ("", ".", "..") for part in parts) or os.path.isabs(str(file)) or ":" in str(file):
            return None
        for root in self.roots(kind):
            # Not resolved: a subfolder may be a link to another place (the user's model
            # folders are), and the file is in the kind's folder as far as the host goes.
            path = os.path.normpath(os.path.join(root, *parts))
            if not path.startswith(root + os.sep) or not os.path.isfile(path) or not path.lower().endswith(EXTENSIONS):
                continue
            found = _picture(os.path.splitext(path)[0])
            return found or None
        return None
