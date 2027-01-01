"""ComfyUI's core as the engine's host.

What this module asks of ComfyUI it imports inside the functions that need it, so the module
itself can be imported anywhere (the tests do).

NyxDiffusion's own engine (nyxdiffusion/engine.py) has ComfyUI's core as a library, without
its server, queue or graphs. A pass is made of the same calls ComfyUI's own nodes are made of,
run at once and one at a time (ComfyHost._here), so the pictures are those ComfyUI makes.

Built so far: sheets (with axes and "more like this"), finishing, the three tools of Fix,
which share one masked pass (_masked), and two ways of following a reference picture: its
pose (_posed) and the one in it (_like).

Two kinds of models: a checkpoint, which holds the model, its text encoder and its VAE in one
file, and a model that ComfyUI loads in parts, each from a folder of its own (FAMILIES).
"""
import collections
import contextlib
import gc
import importlib
import io
import json
import logging
import math
import os
import re
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import a1111_noise, anima_blocks, around, audio, batching, commit, controls, films_in, flux1, flux3, ideogram, live, lora_blocks, lora_halves, lora_names, lora_scale, merging, mesh, mixing, model_index, others, read_files, sampling, speech_cpp, stages, tiled, video
from .host import PART_KINDS, Host
from .lora_names import split_loras
from .seeds import after as seed_after
from .shared import tensors_of

STOPPED = "ComfyUI was told to stop while the pass was running."
# What the anatomy tool's guide kinds are to a union ControlNet (comfy/cldm/control_types.py).
UNION_TYPES = {"depth": "depth", "skeleton": "openpose", "outline": "canny/lineart/anime_lineart/mlsd",
               "repaint": "repaint"}  # the last: Repaint's inpainting model (host.inpaint_controlnet())
# The preprocessors of each type of ControlNet unit (nyxdiffusion.controls): nodes of
# comfyui_controlnet_aux, and ComfyUI's own Canny; only those this ComfyUI has are offered.
CONTROL_NODES = {
    "pose": ["DWPreprocessor", "OpenposePreprocessor"],
    "lines": ["LineartStandardPreprocessor", "AnimeLineArtPreprocessor", "LineArtPreprocessor", "Manga2Anime_LineArt_Preprocessor"],
    "edges": ["CannyEdgePreprocessor", "Canny", "M-LSDPreprocessor"],
    "softedge": ["TEEDPreprocessor", "HEDPreprocessor", "PiDiNetPreprocessor"],
    "scribble": ["Scribble_XDoG_Preprocessor", "ScribblePreprocessor", "Scribble_PiDiNet_Preprocessor"],
    "depth": ["DepthAnythingV2Preprocessor", "DepthAnythingPreprocessor", "MiDaS-DepthMapPreprocessor", "Zoe-DepthMapPreprocessor"],
    "normal": ["BAE-NormalMapPreprocessor", "DSINE-NormalMapPreprocessor", "MiDaS-NormalMapPreprocessor"],
    "segmentation": ["OneFormer-COCO-SemSegPreprocessor", "OneFormer-ADE20K-SemSegPreprocessor", "UniFormer-SemSegPreprocessor"],
    "tile": ["TilePreprocessor", "TTPlanet_TileSimple_Preprocessor", "TTPlanet_TileGF_Preprocessor"],
    "recolor": ["ImageLuminanceDetector", "ImageIntensityDetector"],
    "inpaint": [],
    "qr": [],  # the card is the hint as it is
}
# The families whose ControlNet is a patch that adds to the picture's tokens alone, so a unit's mask can weigh it.
PATCH_MASKED = ("Z-Image", "Qwen-Image")
# What reads the pose of a reference picture: the DWPose node of comfyui_controlnet_aux, with
# the detector files it is set to when first put into a workflow.
POSE_NODE = "DWPreprocessor"
POSE_FILES = {"bbox_detector": "yolox_l.onnx", "pose_estimator": "dw-ll_ucoco_384_bs5.torchscript.pt"}
# The models ComfyUI loads in parts that NyxDiffusion knows how to put together, by family.
#   tell       how a file of the family is told from its header alone: tensors it must have,
#              each as (end of the name, None) or (end of the name, (which side, how long)),
#              how long being one length or a tuple of those allowed.
#              ComfyUI's own model detection looks at the same tensors.
#   encoder, vae   parts of the name of the text encoder and of the VAE file to load beside
#              it, the likeliest first; a word of three letters or fewer is the whole name
#   clip_type  what ComfyUI's CLIPLoader is told for that encoder
#   defaults   the values of a request such a model is made for, in place of those of SDXL
#   named      values that differ for the files with a word in their name (a distilled model,
#              a base one): the two cannot be told apart by what is in the file
#   shift      the shift of its flow where its authors have another than ComfyUI (sampled_as)
#   sigmas     a schedule of the family's own in place of the request's scheduler (_sample)
#   by_width   (end of a tensor's name, {its second side: parts}): parts that differ for a file
#              whose tensor is that wide (another size of the model, another text encoder)
#   encoders   in place of `encoder`: such words for each of two text encoders (DualCLIPLoader)
# All the numbers are those of ComfyUI's own workflows for these models.
FLUX1_PARTS = {"encoders": (("clip_l", "clip-l", "vit-l-14"), ("t5xxl", "t5_xxl", "t5-v1_1-xxl", "t5-xxl")), "clip_type": "flux",
               "vae": ("ae", "flux_vae", "flux-vae")}  # type: Dict[str, Any]
FLUX1_TELL = [("double_blocks.0.img_attn.qkv.weight", None), ("single_blocks.0.modulation.lin.weight", None),
              ("img_in.weight", (1, 64)), ("txt_in.weight", (1, 4096))]  # type: List[Any]
FLUX1_LACKS = ("double_stream_modulation_img.lin.weight", "distilled_guidance_layer.norms.0.scale")
FLUX1_QUICK = [(word, {"steps": 8}) for word in ("turbo", "hyper", "8step", "8-step", "8_step")] \
    + [(word, {"steps": 4}) for word in ("schnell", "4step", "4-step", "4_step")]  # type: List[Any]
QWEN25_VL = ("qwen_2.5_vl_7b", "qwen_25_vl_7b", "qwen2.5_vl_7b", "qwen2.5-vl-7b")
FAMILIES = {
    "anima": {"tell": [("llm_adapter.blocks.0.cross_attn.q_proj.weight", None)],
              "encoder": ("qwen_3_06b",), "clip_type": "stable_diffusion", "vae": ("qwen_image_vae",),
              "defaults": {"steps": 30, "cfg": 4.5, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024},
              # Anima-Turbo (1.0 to 1.2) is distilled: CFG 1 and 8 to 12 steps, as its card says.
              "named": [("turbo", {"steps": 10, "cfg": 1.0})]},
    # Ming-Image (Design) is a Z-Image model without Z-Image's learned pad tokens (cap_pad_token)
    # or its edit's dec_net: ComfyUI tells it so. Read by Ling-mini 2.0; its flow shifted by the
    # size of the picture (ModelSamplingFlux 1.15, 0.5), 12 steps, CFG 1, as its template. Told
    # before Z-Image, whose tensors it has.
    "mingimage": {"tell": [("cap_embedder.1.weight", (0, 3840)), ("noise_refiner.0.attention.k_norm.weight", None)],
                  "lacks": ("cap_pad_token", "dec_net.cond_embed.weight"),
                  "encoder": ("ling_mini",), "clip_type": "qwen_image", "vae": ("ming_image_vae",),
                  "defaults": {"steps": 12, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024},
                  "flux_shift": (1.15, 0.5)},
    # Z-Image is a Lumina 2 model 3840 wide; Lumina Image 2.0 itself (2304) has another text encoder.
    "zimage": {"tell": [("cap_embedder.1.weight", (0, 3840)), ("noise_refiner.0.attention.k_norm.weight", None)],
               "encoder": ("qwen_3_4b",), "clip_type": "lumina2", "vae": ("ae", "flux_vae", "flux-vae"),
               "defaults": {"steps": 25, "cfg": 4.0, "sampler": "res_multistep", "scheduler": "simple", "width": 1024, "height": 1024},
               "named": [("turbo", {"steps": 8, "cfg": 1.0})]},
    # FLUX.2 klein 4B: a FLUX.2 model that reads the Qwen3 4B encoder (3 layers of 2560); klein
    # 9B the same, reading Qwen3 8B (3 layers of 4096). FLUX.2 dev reads another encoder and is
    # not put together here.
    "flux2klein": {"tell": [("double_stream_modulation_img.lin.weight", None), ("txt_in.weight", (1, (7680, 12288)))],
                   "encoder": ("qwen_3_4b",), "clip_type": "flux2", "vae": ("flux2-vae", "flux2_vae"),
                   "defaults": {"steps": 4, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024},
                   "named": [("base", {"steps": 20, "cfg": 5.0})], "sigmas": "flux2",
                   "by_width": ("txt_in.weight", {12288: {"encoder": ("qwen_3_8b",)}})},
    # FLUX.3 klein: a row of 28 blocks after five apart for the picture, the references and the words, read by
    # Qwen3-VL 4B, FLUX.2's VAE. The distilled one also takes the time each step goes to (ref_time_in), which
    # tells the two. Numbers of the authors' templates, whose flow is shifted by 16 at every size, where
    # ComfyUI's own is 6.93.
    "flux3klein": {"tell": [("content_mode_blocks.image.0.attn_out.weight", None), ("txt_in.weight", (1, 20480)), ("ref_time_in.in_layer.weight", None)],
                   "encoder": ("qwen3vl_4b",), "clip_type": "flux3", "vae": ("flux2-vae", "flux2_vae"), "shift": 16.0,
                   "defaults": {"steps": 16, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024}},
    "flux3kleinbase": {"tell": [("content_mode_blocks.image.0.attn_out.weight", None), ("txt_in.weight", (1, 20480))],
                       "lacks": ("ref_time_in.in_layer.weight",),
                       "encoder": ("qwen3vl_4b",), "clip_type": "flux3", "vae": ("flux2-vae", "flux2_vae"), "shift": 16.0,
                       "defaults": {"steps": 50, "cfg": 4.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024}},
    # Qwen-Image 2.1: its text goes in through a norm of its own (txt_in.text_norm), its latent
    # has 64 channels; read by the whole Qwen3-VL 8B, which also sees the reference pictures of
    # an edit (TextEncodeQwenImage21). Turbo by name, on the schedule its authors set for it (SET_SCHEDULES).
    "qwenimage21": {"tell": [("txt_in.text_norm.weight", None), ("img_in.weight", (1, 64))],
                    "encoder": ("qwen3vl_8b",), "clip_type": "qwen_image", "vae": ("qwen_image_2.1_vae",),
                    "defaults": {"steps": 25, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024},
                    "named": [("turbo", {"steps": 8, "cfg": 1.0, "scheduler": "qwen_image_2.1_turbo"})]},
    # Qwen-Image, the first one and 2512 alike: 60 double blocks reading Qwen2.5-VL 7B, whose words go in
    # through one norm (txt_norm). The two, and what is distilled from them, have the same tensors to the
    # last one, so only the name tells them. Numbers of the templates: 20 steps for the first, 50 for 2512
    # (as its authors have it), CFG 4 for both; CFG 1 and few steps for a distilled file. Told apart from
    # Qwen-Image-Edit by edit_only_of, and from Layered, Edit 2511 and Lens by a tensor of theirs.
    "qwenimage": {"tell": [("txt_norm.weight", (0, 3584)), ("img_in.weight", (1, 64)), ("transformer_blocks.0.img_mod.1.weight", None)],
                  "lacks": ("time_text_embed.addition_t_embedding.weight", "__index_timestep_zero__", "transformer_blocks.0.img_mlp.w1.weight"),
                  "encoder": QWEN25_VL, "clip_type": "qwen_image", "vae": ("qwen_image_vae",),
                  "defaults": {"steps": 20, "cfg": 4.0, "sampler": "euler", "scheduler": "simple", "width": 1328, "height": 1328},
                  "named": [("2512", {"steps": 50}), ("distill", {"steps": 15, "cfg": 1.0})]
                  + [(word, {"steps": 8, "cfg": 1.0}) for word in ("lightning", "turbo", "8step", "8-step", "8_step")]
                  + [(word, {"steps": 4, "cfg": 1.0}) for word in ("4step", "4-step", "4_step")]},
    # Krea 2: its words go in through a fusion of 12 layers of Qwen3-VL 4B (txtfusion). Turbo as its
    # template; most of what is made from Krea 2 is made from Turbo, so a file that does not say is
    # taken for it. Raw as its card, whose CFG of 3.5 is 4.5 here: Krea counts it from 0.
    "krea2": {"tell": [("txtfusion.projector.weight", None), ("blocks.0.attn.wq.weight", None)],
              "encoder": ("qwen3vl_4b",), "clip_type": "krea2", "vae": ("qwen_image_vae",),
              "defaults": {"steps": 8, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024},
              "named": [(word, {"steps": 52, "cfg": 4.5}) for word in ("_raw", "-raw", "2raw")] + [("turbo", {"steps": 8, "cfg": 1.0})]},
    # MOSS-Image, base and SFT: one row of 42 blocks under one modulation, read by the whole Qwen3.5 9B,
    # FLUX.2's VAE. As its template, the same for both; the authors' own is 50 steps, CFG 3, Euler.
    # The template also leaves a block out of the negative's pass (sampling.SKIPPED_NEGATIVE).
    # Turbo and "4step" files are merges with a distilling LoRA, run as the cards of those say.
    "mossimage": {"tell": [("shared_block_modulation.weight", None), ("layers.0.proj.ffn_up_gate.weight", None)],
                  "encoder": ("qwen3.5_9b", "qwen35_9b", "qwen_3.5_9b"), "clip_type": "moss_image", "vae": ("flux2-vae", "flux2_vae"),
                  "defaults": {"steps": 25, "cfg": 2.5, "sampler": "er_sde", "scheduler": "simple", "width": 1024, "height": 1024},
                  "named": [(word, {"steps": 8, "cfg": 1.0, "sampler": "euler"}) for word in ("turbo", "8step", "8-step", "8_step")]
                  + [(word, {"steps": 4, "cfg": 1.0, "sampler": "euler"}) for word in ("4step", "4-step", "4_step")]
                  + [(word, {"steps": 25, "cfg": 2.5, "sampler": "er_sde"}) for word in ("non-turbo", "non_turbo", "nonturbo", "non turbo")]},
    # FLUX.1 dev and what is made from it, Krea dev among them: a guidance of its own (guidance_in)
    # in place of CFG, as its template has it. Krea dev has dev's tensors to the last one, so it is
    # told by its name; its numbers are those of its authors (28 to 32 steps, guidance 3.5 to 5).
    # A distilled file says so by its name. Kontext is not one (edit_only_of).
    "flux1": dict(FLUX1_PARTS, tell=FLUX1_TELL + [("guidance_in.in_layer.weight", None)], lacks=FLUX1_LACKS,
                  defaults={"steps": 20, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024, "guidance": 3.5},
                  named=[("krea", {"steps": 28, "guidance": 4.5})] + FLUX1_QUICK),
    # FLUX.1 schnell and what is made from it: no guidance to give, 1 to 4 steps.
    "flux1schnell": dict(FLUX1_PARTS, tell=FLUX1_TELL, lacks=FLUX1_LACKS + ("guidance_in.in_layer.weight",),
                         defaults={"steps": 4, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024}),
    # Chroma1-HD and what is made from it: FLUX.1 schnell's blocks without a modulation of their own, which a small network
    # gives them all (distilled_guidance_layer), T5 alone, and a CFG with a real negative prompt. As its template;
    # its makers say 40 steps, CFG 3. Flash files are distilled: CFG 1 in 8 steps of Heun, as they are named.
    "chroma": {"tell": [("distilled_guidance_layer.in_proj.weight", None), ("double_blocks.0.img_attn.qkv.weight", None),
                        ("img_in.weight", (1, 64)), ("txt_in.weight", (1, 4096))],
               "encoder": ("t5xxl", "t5_xxl", "t5-v1_1-xxl", "t5-xxl"), "clip_type": "chroma", "vae": ("ae", "flux_vae", "flux-vae"), "shift": 1.0,
               "defaults": {"steps": 26, "cfg": 3.5, "sampler": "euler", "scheduler": "beta", "width": 1024, "height": 1024},
               "named": [("flash", {"steps": 8, "cfg": 1.0, "sampler": "heun"})]},
    # ERNIE-Image and its Turbo: one row of 36 blocks, the picture first and the words after it, read by Ministral 3 3B,
    # FLUX.2's VAE. The two have the same tensors to the last one, so only the name tells them; what is made from
    # it is mostly made from Turbo, so a file that does not say is taken for that. Numbers of the templates (the
    # authors' own for the first are 50 steps).
    "ernie": {"tell": [("layers.0.mlp.linear_fc2.weight", None), ("layers.0.self_attention.to_q.weight", None), ("text_proj.weight", (1, 3072))],
              "encoder": ("ministral-3-3b", "ministral_3_3b", "ministral3_3b"), "clip_type": "flux2", "vae": ("flux2-vae", "flux2_vae"),
              "defaults": {"steps": 8, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024},
              "named": [(word, {"steps": 20, "cfg": 4.0}) for word in ("ernie-image", "ernie_image", "ernie image")] + [("turbo", {"steps": 8, "cfg": 1.0})]},
    # Ideogram 4: one row of 34 blocks, the words first, read by Qwen3-VL 8B at 13 of its layers, FLUX.2's VAE. Its
    # guidance needs a second model that draws without words, and its schedule is its own (nyxdiffusion.ideogram).
    "ideogram4": {"tell": [("embed_image_indicator.weight", None), ("final_layer.linear.weight", None), ("llm_cond_proj.weight", (1, 53248))],
                  "lacks": ("ref_latent_proj.weight",),
                  "encoder": ("qwen3vl_8b",), "clip_type": "ideogram4", "vae": ("flux2-vae", "flux2_vae"), "sigmas": "ideogram4",
                  "defaults": {"steps": 20, "cfg": 7.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024}},
    # Ideogram 4.6: the same row, one model without CFG, made to change pictures as well (references as latents).
    "ideogram46": {"tell": [("embed_image_indicator.weight", None), ("final_layer.linear.weight", None), ("ref_latent_proj.weight", None)],
                   "encoder": ("qwen3vl_8b",), "clip_type": "ideogram4", "vae": ("flux2-vae", "flux2_vae"), "sigmas": "ideogram46",
                   "defaults": {"steps": 12, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024}},
    # MiniMax H3 Image: the video model's layers without its sound, and six output heads, one for each of
    # its 6 steps (24 channels x 4 x 6 = 576), where p-h3-image, another model on the same layers, has one.
    # The video model's own text encoder, a VAE of its own; as its template: 6 steps, CFG 1. It is made for
    # large pictures: at 1024 a drawn figure may fall apart that is whole at 2048 (tried).
    "h3image": {"tell": [("video_patch_proj.weight", (1, 96)), ("condition_proj.weight", None), ("final_layer.video_out.weight", (0, 576))],
                "lacks": ("audio_patch_proj.weight",),
                "encoder": ("qwen3vl_32b_minimax", "qwen3vl_32b"), "clip_type": "minimax", "vae": ("minimax_h3_image_vae",),
                "defaults": {"steps": 6, "cfg": 1.0, "sampler": "euler", "scheduler": "simple", "width": 2048, "height": 2048}},
}  # type: Dict[str, Dict[str, Any]]
# The steps MiniMax H3 Image was distilled for, which ComfyUI reads from the file's own metadata ("config").
# Some GGUF files of it were written without them (unsloth's); it is one model, so they get the published ones.
H3IMAGE_CONFIG = json.dumps({"transformer": {"pdd_steps": 6, "pdd_sigmas": [
    1.0, 0.9675236940383911, 0.8875485062599182, 0.75, 0.5327739119529724, 0.23200887441635132, 0.0]}})
# What follows a pose with an Anima model: a control patch (LLLite) that takes any guide.
ANIMA_CONTROL = ("lllite", "any")
# The parts made for Anima are made for the model as it was published: 28 blocks. A model with
# more of them (some trained further from it have 40) runs with such a part and ignores it.
ANIMA_DEPTH = 28
# The picture reader of Anima's IP-Adapter: a folder of this name with the files of
# google/siglip2-base-patch16-512, in clip_vision or where the adapter's own node keeps it.
ANIMA_READER = "siglip2-base-patch16-512"
PIXEL_UPSCALERS = ["Lanczos", "Bicubic", "Nearest"]
# An upscale model's file up to this many bytes is a quick one: ESRGAN's are 67 MB, DAT's 140.
LIGHT_UPSCALER = 100 * 1000 * 1000



def speech_engine(family):
    """The module of a speech engine: folder_in() and Speaker (nyxdiffusion.speech)."""
    return importlib.import_module("." + audio.FAMILIES[family]["speech"], __package__)


def _files(kind):
    # type: (str) -> List[str]
    try:
        import folder_paths
        return list(folder_paths.get_filename_list(kind))
    except Exception:
        return []


_LORA_ALIASES = lora_names.Aliases(lambda path: (model_index.read_safetensors(path)[0] or {}).get("ss_output_name") if path.lower().endswith(".safetensors") else None)


def _blocks_of(name, weight, blocks=None):
    # type: (str, Any, Optional[Dict[str, str]]) -> str
    """The blocks a LoRA tag is for: its own, else those said for its name."""
    own = getattr(weight, "blocks", None)
    return (blocks or {}).get(name.lower()) or "" if own is None else lora_blocks.clean(own) if own else ""


def _lora_aliases(wait=True):
    # type: (bool) -> Dict[str, str]
    """The other names of the LoRAs here (lora_names.Aliases); without `wait` those read by now."""
    try:
        import folder_paths
        paths = dict((name, folder_paths.get_full_path("loras", file)) for name, file in lora_names.named(_files("loras")).items())
    except Exception:
        return {}
    paths = dict((name, path) for name, path in paths.items() if path)
    return _LORA_ALIASES.all(paths) if wait else _LORA_ALIASES.now(paths)


def _heavy_upscaler(name):
    # type: (str) -> bool
    """Whether an upscale model is a large, slow one, by the size of its file."""
    try:
        import folder_paths
        return os.path.getsize(folder_paths.get_full_path("upscale_models", name) or "") > LIGHT_UPSCALER
    except Exception:
        return True


def _node_mappings():
    # type: () -> Optional[Dict[str, Any]]
    """The nodes ComfyUI has, its own and the installed ones, by name. None outside ComfyUI."""
    try:
        import nodes
        return nodes.NODE_CLASS_MAPPINGS
    except Exception:
        return None


def depth_of(tensors):
    # type: (Dict[str, Any]) -> int
    """How many blocks a diffusion transformer has, by the header of its file; 0 when it names
    none. The blocks of a part inside it (Anima's llm_adapter) are not counted."""
    last = -1
    for name in tensors:
        found = re.match(r"(?:.*\.)?blocks\.(\d+)\.", name)
        if found and "llm_adapter" not in name:
            last = max(last, int(found.group(1)))
    return last + 1


# The least Clip skip that changes something, by the class of ComfyUI's text encoder.
CLIP_SKIPS = {"SD1ClipModel": 1, "SDXLClipModel": 3, "SDXLRefinerClipModel": 3, "SD2ClipModel": 3}

# The "family" of the picture models ComfyUI's core knows and no family above does (nyxdiffusion.others).
OTHER = "other"
OTHER_MARK = "nyxdiffusion_other"  # in the options of such a model, for what gets the model alone
OTHER_ONLY_DRAWS = "The model %s was not tried with NyxDiffusion: it only makes pictures from a prompt here. Choose another model for this."
_TOLD = {}  # type: Dict[Any, Optional[str]]  # family_of() by (path, changed, size)


def family_of(path):
    # type: (str) -> Optional[str]
    """The family (a key of FAMILIES) of a diffusion model file, or None for a file NyxDiffusion
    cannot put together. Only the header of a .safetensors file is read: its list of tensor
    names, a few hundred kilobytes at the start of a file of gigabytes."""
    try:
        stat = os.stat(path)
        known = (path, stat.st_mtime, stat.st_size)
    except OSError:
        return None
    if known not in _TOLD:
        try:
            _TOLD[known] = told_by(tensors_of(path))
        except AttributeError:  # a header that is not what a header should be
            _TOLD[known] = None
    return _TOLD[known]


def inside_of(tensors):
    # type: (Dict[str, Any]) -> set
    """What a checkpoint has beside its model: "clip" (its text encoders), "vae"."""
    found = set()
    if any(name.startswith(("text_encoders.", "conditioner.", "cond_stage_model.")) for name in tensors):
        found.add("clip")
    if any(name.startswith(("vae.", "first_stage_model.")) for name in tensors):
        found.add("vae")
    return found


def told_by(tensors):
    # type: (Dict[str, Any]) -> Optional[str]
    """The family whose tensors a header has, all of them and of the sizes asked for. `tensors`
    is the header of a .safetensors file: {name: {"shape": [...], ...}}."""
    def has(end, side):
        for name, about in tensors.items():
            if name.endswith(end) and isinstance(about, dict):
                shape = about.get("shape") or []
                lengths = side[1] if side is not None and isinstance(side[1], tuple) else (side[1],) if side else ()
                if side is None or (len(shape) > side[0] and shape[side[0]] in lengths):
                    return True
        return False

    for name, parts in FAMILIES.items():
        if all(has(end, side) for end, side in parts["tell"]) and not any(has(end, None) for end in parts.get("lacks", ())):
            return name
    return None


def parts_of(family, tensors):
    # type: (str, Dict[str, Any]) -> Dict[str, Any]
    """The parts a model of a family is put together with, by the header of its file: the
    family's, or those of its by_width for a file whose tensor is that wide. None for a model the
    core alone knows: its parts are asked of it (nyxdiffusion.others)."""
    if family == OTHER:
        return {}
    parts = FAMILIES[family]
    if family == "h3image" and "pdd_sigmas" not in str((tensors.get("__metadata__") or {}).get("config") or ""):
        return dict(parts, metadata={"config": H3IMAGE_CONFIG})
    by = parts.get("by_width")
    if by:
        for name, about in tensors.items():
            if (name == by[0] or name.endswith("." + by[0])) and isinstance(about, dict):
                shape = about.get("shape") or []
                if len(shape) > 1 and shape[1] in by[1]:
                    return dict(parts, **by[1][shape[1]])
    return parts


# The families whose text encoder takes (word:1.3) as a weight; the core turns that off for the others, which read
# sentences (prompt_syntax.reads_weights asks the encoder itself while a picture is made).
WEIGHED = ("anima", "flux1", "flux1schnell", "chroma")


def own_schedule(family):
    # type: (Optional[str]) -> str
    """The schedule a family brings along; a model only the core knows (OTHER) has the ones of the page."""
    return FAMILIES.get(family or "", {}).get("sigmas") or ""


def made_for(name, family):
    # type: (str, str) -> Dict[str, Any]
    """The values of a request a model of a family is made for, with what its name says of it."""
    if family == OTHER:
        return others.made_for(name)
    values = dict(FAMILIES[family]["defaults"])
    for word, other in FAMILIES[family].get("named", []):
        if word in os.path.basename(name).lower():
            values.update(other)
    return values


def _sigma_at(sampling, share):
    """The noise a pass has just before the step at this share of them (on the line itself the
    rounding would decide), or None for its beginning."""
    return float(sampling.percent_to_sigma(max(0.001, float(share) - 0.01))) if share else None


def _v3(node, *inputs, **named):
    """What a node of ComfyUI's newer kind (comfy_api IO.ComfyNode) gives for these inputs, run
    the way ComfyUI runs it: on a clone of its class with its hidden inputs (none outside a
    graph, so no progress text on a node), its outputs as a tuple."""
    made = node.PREPARE_CLASS_CLONE(None).execute(*inputs, **named)
    return getattr(made, "result", made)


def s2v_pieces(frames, piece):
    # type: (int, int) -> int
    """How many pieces of `piece` frames Wan S2V makes for a film of `frames`: each piece is
    (piece - 1) // 4 + 1 latent frames, and n latent frames decode (as ComfyUI's template does
    it) to 4n - 2 frames."""
    latents = (int(piece) - 1) // 4 + 1
    count = 1
    while 4 * latents * count - 2 < int(frames):
        count += 1
    return count


# The rates AAC (a film's sound) is written at; a sound at another is brought to 48 kHz.
AAC_RATES = (8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 64000, 88200, 96000)


def joined_sounds(sounds):
    # type: (List[Dict[str, Any]]) -> Dict[str, Any]
    """ComfyUI sounds ({"waveform": [1, channels, samples], "sample_rate"}) one after the
    other, at the first one's rate (48 kHz when AAC is not written at it) and with as many
    channels as the most of them (a mono one repeated). One sound at a rate AAC takes is given
    back as it is."""
    rate = int(sounds[0]["sample_rate"])
    if rate not in AAC_RATES:
        rate = 48000
    if len(sounds) == 1 and int(sounds[0]["sample_rate"]) == rate:
        return sounds[0]
    import torch

    channels = max(int(one["waveform"].shape[1]) for one in sounds)
    parts = []
    for one in sounds:
        wave = one["waveform"].float()
        if int(one["sample_rate"]) != rate:
            length = max(1, int(round(wave.shape[-1] * rate / float(one["sample_rate"]))))
            wave = torch.nn.functional.interpolate(wave, size=length, mode="linear", align_corners=False)
        if wave.shape[1] != channels:
            wave = wave.mean(dim=1, keepdim=True).expand(-1, channels, -1)
        parts.append(wave)
    return {"waveform": torch.cat(parts, dim=-1), "sample_rate": rate}


def part_named(files, words):
    # type: (List[str], Tuple[str, ...]) -> Optional[str]
    """The file to load beside a model: the first whose name has one of the words, the words
    tried in their order. A word of three letters or fewer has to be the whole name."""
    ordered = sorted(files, key=str.lower)
    for word in words:
        for file in ordered:
            stem = os.path.splitext(os.path.basename(file.replace("\\", "/")))[0].lower()
            if "umt5" in stem and "umt5" not in word:
                continue  # Wan's encoder has the name of FLUX.1's inside its own
            if stem == word or (len(word) > 3 and word in stem):
                return file
    return None


# An Anima model follows a pose by the outline of the figure in the picture (_posed_anima).
POSE_SET_ON_ANIMA = ("A hand-set pose has no outline for Anima to follow. Use the picture it was set on or a model "
                     "from another family.")


def seen_clearly(frames, points=6, sure=0.3):
    # type: (Any, int, float) -> bool
    """Is there a figure in what a pose estimator found? `frames` is what the DWPose node
    gives beside its picture: [{"people": [{"pose_keypoints_2d": [x, y, how sure, ...]}]}].
    A figure counts when enough of the points of its body are sure enough: with the whole
    picture taken for the figure, a picture of no one still gives a person, with points the
    estimator does not believe in."""
    for frame in frames or []:
        for person in (frame.get("people") if isinstance(frame, dict) else None) or []:
            body = person.get("pose_keypoints_2d") or []
            if sum(1 for value in body[2::3] if isinstance(value, (int, float)) and value > sure) >= points:
                return True
    return False


NO_FIGURE = ("No person was detected in the ControlNet picture. Use a picture with a large, fully visible figure, set the "
             "pose by hand, or remove this ControlNet.")


def hand_seen(frames, points=10, sure=0.3):
    # type: (Any, int, float) -> bool
    """Is there a hand in what a pose estimator found: enough of its 21 points sure enough? A
    picture of a hand alone has no body, and its map still leads the drawing."""
    for frame in frames or []:
        for person in (frame.get("people") if isinstance(frame, dict) else None) or []:
            for side in ("hand_left_keypoints_2d", "hand_right_keypoints_2d"):
                if sum(1 for value in (person.get(side) or [])[2::3] if isinstance(value, (int, float)) and value > sure) >= points:
                    return True
    return False


def pose_frames(result):
    # type: (Any) -> Optional[List[Any]]
    """What a pose preprocessor found, from what its node gives beside its picture (the DWPose
    node: the points; the others: the same as JSON for the page). None when it says nothing
    of figures, as every other preprocessor."""
    made = result.get("result") if isinstance(result, dict) else getattr(result, "result", result)
    for one in list(made or [])[1:]:
        if isinstance(one, list) and one and all(isinstance(frame, dict) and "people" in frame for frame in one):
            return one
    shown = result.get("ui") if isinstance(result, dict) else getattr(result, "ui", None)
    told = shown.get("openpose_json") if isinstance(shown, dict) else None
    if not told:
        return None
    try:
        read = json.loads(told[0]) if isinstance(told[0], str) else told[0]
    except (TypeError, ValueError, KeyError, IndexError):
        return None
    read = read if isinstance(read, list) else [read]
    return read if all(isinstance(frame, dict) and "people" in frame for frame in read) else None


def lora_name(file_name):
    # type: (str) -> str
    """What a LoRA file is called by in a prompt (nyxdiffusion.lora_names)."""
    return lora_names.name_of(file_name, _files("loras"))


# The families whose joint attention parts of the frame are put on (_joint_regional).
REGION_FAMILIES = ("anima", "zimage", "flux2klein", "krea2", "mossimage", "flux1", "flux1schnell", "h3image", "qwenimage", "flux3klein", "flux3kleinbase",
                   "chroma", "ernie", "ideogram4", "ideogram46")
# The families of models that change a picture as words say, the picture read as their reference
# (ComfyUI's ReferenceLatent): FLUX.2 Klein, FLUX.3 Klein and Ideogram 4.6; Qwen-Image 2.1 and MiniMax H3 Image, whose text encoder sees them too.
EDIT_FAMILIES = ("flux2klein", "flux3klein", "flux3kleinbase", "qwenimage21", "h3image", "ideogram46")
# The families that read a reference picture beside the words, not by an adapter in the model's
# attention: those, and Krea 2, which was not taught to and does it by a LoRA (KREA_LOOK).
READING_FAMILIES = EDIT_FAMILIES + ("krea2",)
# The families whose latent has cells of 16 pixels, not 8.
WIDE_CELLS = READING_FAMILIES + ("mossimage", "flux1", "flux1schnell", "qwenimage", "chroma", "ernie", "ideogram4")
# The families with a guidance of their own beside CFG (FluxGuidance, "Distilled CFG" in Forge): a
# request's "guidance", or the one the model is made for.
GUIDED = ("flux1",)
# The kinds of a reference that follow someone: all of the picture, or the face cut out of it.
LOOKS = ("character", "face")
# What Krea 2 follows a reference picture by: a LoRA each, told by the start of its name (the newest
# version and the smallest file of it first). For a person conradlocke's Identity Edit, for a pose
# thedeoxen's OpenPose. Both read the picture twice, by the text encoder and as a reference latent.
KREA_LOOK = ("krea2_identity_edit_v2_r64", "krea2_identity_edit_v2", "krea2_identity_edit")
KREA_POSE = ("krea2_turbo_openpose", "krea2_openpose", "krea2-openpose")
# The longest side of the picture the text encoder is shown for each, as they were taught.
KREA_SEEN = {"look": 768, "pose": 384}
# What the models of EDIT_FAMILIES are told of the pictures they read beside a drawing: without
# it they may take them for pictures to change. The page shows it under the reference.
LOOK_WORDS = {1: "The person is the one in the reference image.", 2: "The person is the one in the reference images."}
# FLUX.3 klein brings back the place and the pose of a reference drawn from the very noise it starts from, as with a fixed seed.
APART_FAMILIES = ("flux3klein", "flux3kleinbase")


def noise_apart(seed, looks):
    """The seed of the noise for a picture that follows `looks`: one of its own for each seed and each set of references,
    so that also a picture made with a reference can be the next one's."""
    import zlib

    mark = 0
    for one in looks:
        mark = zlib.crc32(one["image"].convert("RGB").tobytes(), mark)
    return int(seed) ^ (mark or 1)


# The flow families a request's "shift" goes to, with the shift ComfyUI gives them (its
# supported_models' sampling_settings) or, for a family with a "shift", its authors do. FLUX.2 has a schedule of its own by size instead.
SHIFTS = {"anima": 3.0, "zimage": 3.0, "krea2": 3.16, "mossimage": 5.0,  # Krea 2, FLUX.1 dev and Qwen-Image: e to the 1.15 of their flow
          "qwenimage": 3.16, "flux1": 3.16, "flux1schnell": 1.0, "flux3klein": 16.0, "flux3kleinbase": 16.0, "chroma": 1.0, "ernie": 3.0}
# A request's "prediction", for an SD 1.x or SDXL checkpoint: ModelSamplingDiscrete's sampling
# and zero terminal SNR.
PREDICTIONS = {"eps": ("eps", False), "v": ("v_prediction", False), "vz": ("v_prediction", True)}
# The area such a model works at: about a million pixels, as it was taught, whatever the picture's.
EDIT_AREA = 1024 * 1024
# The models that do nothing but change a picture, so they are not offered for drawing, each put
# together as the core's own workflow puts it. The encoded picture is the reference and the start
# of the sampling.
#   Qwen-Image-Edit (the first, 2509, 2511; "Image Edit (Qwen 2511)"): the picture goes to the text
#   encoder too, which sees it; the model's flow shifted 3.1, CFG normed, an empty negative.
#   FLUX.1 Kontext dev (ComfyUI's Kontext example): two text encoders, a guidance of 2.5 in place
#   of CFG, the negative the positive zeroed out.
EDIT_ONLY = {
    "qwen_image_edit": {"encoder": QWEN25_VL, "clip_type": "qwen_image",
                        "vae": ("qwen_image_vae",), "shift": 3.1,
                        "defaults": {"steps": 20, "cfg": 4.0, "sampler": "euler", "scheduler": "simple"}},
    "flux_kontext": dict(FLUX1_PARTS, guidance=2.5, defaults={"steps": 20, "cfg": 1.0, "sampler": "euler", "scheduler": "simple"}),
}  # type: Dict[str, Dict[str, Any]]


# IC-Light (lllyasviel/ic-light, "fc"): an SD 1.5 UNet taught to light the picture beside its
# noise (four more channels in) as its start shows. Its file is the difference from SD 1.5 in
# diffusers' names, put on an SD 1.5 checkpoint. As its demo: the start, a smooth map of the
# light (light_map; Light's preview, with the picture's own shapes in it, is not followed: tried),
# drawn over at 0.9 at about 512 x 640, then at 1.5 times that size at 0.5; 25 steps, CFG 2,
# DPM++ 2M SDE Karras, its own words added and its negative.
ICLIGHT = {"steps": 25, "cfg": 2.0, "sampler": "dpmpp_2m_sde", "scheduler": "karras", "denoise": 0.9, "area": 512 * 640,
           "finer": 1.5, "finer_denoise": 0.5, "positive": "best quality",
           "negative": "lowres, bad anatomy, bad hands, cropped, worst quality"}


def _shaped(tensors, end, check):
    # type: (Dict[str, Any], str, Any) -> bool
    for name, about in tensors.items():
        if (name == end or name.endswith("." + end)) and isinstance(about, dict):
            if check(list(about.get("shape") or [])):
                return True
    return False


def is_iclight(tensors, channels=8):
    # type: (Dict[str, Any], int) -> bool
    """An IC-Light file: SD 1.5's UNet in diffusers' names, its first layer taking `channels`:
    8 for the one that reads the picture alone ("fc"), 12 for the one that reads a background
    beside it ("fbc")."""
    return _shaped(tensors, "conv_in.weight", lambda shape: shape[:2] == [320, channels]) \
        and _shaped(tensors, "down_blocks.0.attentions.0.transformer_blocks.0.attn2.to_k.weight", lambda shape: shape == [320, 768])


def is_sd15(tensors):
    # type: (Dict[str, Any]) -> bool
    """An SD 1.5 checkpoint: its UNet takes 4 channels at 320, its text encoder is CLIP ViT-L's."""
    return _shaped(tensors, "model.diffusion_model.input_blocks.0.0.weight", lambda shape: shape[:2] == [320, 4]) \
        and any(name.startswith("cond_stage_model.transformer.") for name in tensors) \
        and not any(name.startswith("conditioner.") for name in tensors)


def light_map(light, size):
    # type: (Dict[str, Any], Tuple[int, int]) -> Any
    """The light Light was set to (the Rust server's relight::Light as its wire has it: from,
    height in degrees, colour "#rrggbb", strength, ambient 0-100) as IC-Light's demo gives its
    light: a smooth picture, bright where the light comes from, of its colour, dark away from
    it as little light is around; flat as the light comes from the front. Its other lights
    ("more": from, height, colour, strength each, the light around the first one's) each so, the
    brightest of them kept at each point: lights from two sides leave the middle darker. A PIL
    picture."""
    import math

    import numpy as np
    from PIL import Image

    def number(one, key, default, low, high):
        value = one.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            value = default
        return max(low, min(high, float(value)))

    width, height = max(1, int(size[0])), max(1, int(size[1]))
    xs = np.linspace(-1.0, 1.0, width, dtype=np.float32)[None, :]
    ys = np.linspace(-1.0, 1.0, height, dtype=np.float32)[:, None]
    floor = 0.6 * number(light, "ambient", 50.0, 0.0, 100.0) / 100.0
    more = light.get("more") if isinstance(light.get("more"), list) else []
    made = None
    for one in [light] + [other for other in more[:2] if isinstance(other, dict)]:
        across, up = math.radians(number(one, "from", 135.0, -360.0, 360.0)), math.radians(number(one, "height", 35.0, 0.0, 90.0))
        towards = (math.cos(up) * math.cos(across), -math.cos(up) * math.sin(across), math.sin(up))
        colour = str(one.get("colour") or "")
        try:
            tint = np.array([int(colour[1 + 2 * part:3 + 2 * part], 16) for part in range(3)], dtype=np.float32) if re.match(r"^#[0-9a-fA-F]{6}$", colour) else np.ones(3, np.float32) * 255
        except ValueError:
            tint = np.ones(3, np.float32) * 255
        tint = tint / max(1.0, float(tint.max()))
        level = np.clip(0.5 * (1.0 + xs * towards[0] + ys * towards[1]) + 0.5 * towards[2], 0.0, 1.0)
        peak = 0.5 + 0.5 * number(one, "strength", 60.0, 0.0, 100.0) / 100.0
        shade = (peak * (floor + (1.0 - floor) * level))[..., None] * tint[None, None, :]
        made = shade if made is None else np.maximum(made, shade)
    return Image.fromarray(np.clip(made * 255.0, 0, 255).astype(np.uint8), "RGB")


def relight_size(width, height, area=None):
    # type: (int, int, Optional[int]) -> Tuple[int, int]
    """The size IC-Light works at: about `area` pixels (its demo's 512 x 640), the picture's
    shape, each side a multiple of 64 and at least 256."""
    area = area or ICLIGHT["area"]
    scale = (float(area) / max(1, width * height)) ** 0.5
    return (max(256, int(round(width * scale / 64.0)) * 64), max(256, int(round(height * scale / 64.0)) * 64))


def edit_only_of(name, tensors):
    # type: (str, Dict[str, Any]) -> Optional[str]
    """The family of EDIT_ONLY a diffusion model is of, by its header and its name, or None.
    Qwen-Image-Edit has Qwen-Image's tensors: 2511 says it edits by one of its own, the earlier
    ones only by "edit" in their name. Qwen-Image-Layered (a tensor of its own) is not one.
    FLUX.1 Kontext has FLUX.1 dev's tensors and says it by "kontext" in its name."""
    def has(end):
        return any(one == end or one.endswith("." + end) for one in tensors)

    named = os.path.basename(name.replace("\\", "/")).lower()
    if has("double_blocks.0.img_attn.qkv.weight") and has("guidance_in.in_layer.weight") \
            and not has("double_stream_modulation_img.lin.weight") and "kontext" in named:
        return "flux_kontext"
    if not (has("txt_norm.weight") and has("img_in.weight")) or has("time_text_embed.addition_t_embedding.weight"):
        return None
    if has("__index_timestep_zero__") or "edit" in named:
        return "qwen_image_edit"
    return None


def drawing_family(name, path):
    # type: (str, str) -> Optional[str]
    """family_of() for a model to draw with: None for one that only edits and has the tensors of a
    family that draws (FLUX.1 Kontext, the first Qwen-Image-Edits), which its name alone says."""
    family = family_of(path)
    if family == ideogram.FAMILY and ideogram.is_second(name):
        return None
    return None if family in ("flux1", "qwenimage") and edit_only_of(name, tensors_of(path)) else family


def edit_size(width, height, step=16):
    # type: (int, int, int) -> Tuple[int, int]
    """The size an edit model works on a picture at: its shape, about EDIT_AREA pixels, each
    side a multiple of `step` (FLUX.2 cuts the picture into tokens of 16 pixels, Ideogram 4.6 reads
    a reference by 32), at least 256."""
    scale = math.sqrt(EDIT_AREA / float(max(1, width * height)))
    return max(256, int(round(width * scale / float(step))) * step), max(256, int(round(height * scale / float(step))) * step)


def edit_pixels(picture, width, height):
    """A picture at (width, height) as ComfyUI's IMAGE: a batch of one, 0..1, channels last."""
    import numpy as np
    import torch
    from PIL import Image

    seen = picture.convert("RGB").resize((int(width), int(height)), Image.LANCZOS)
    return torch.from_numpy(np.asarray(seen).astype(np.float32) / 255.0)[None]


def edit_pixels_of(pixels, width, height):
    """ComfyUI's IMAGE at another size; as it is when it has that one."""
    if tuple(pixels.shape[1:3]) == (int(height), int(width)):
        return pixels
    import comfy.utils

    return comfy.utils.common_upscale(pixels.movedim(-1, 1), int(width), int(height), "lanczos", "disabled").movedim(1, -1)


def finish_size(width, height, scale, step=8):
    # type: (int, int, float, int) -> Tuple[int, int]
    """The size a picture is finished at: enlarged, each side a multiple of `step` (size_step)."""
    return max(64, int(round(width * scale / step)) * step), max(64, int(round(height * scale / step)) * step)


def krea_beside(given):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """A patch of Krea 2 (post_input): the reference pictures stand to the right of the picture
    drawn, one after another, instead of on it. Their places alone say so to the model."""
    lengths = given["transformer_options"].get("reference_image_num_tokens") or []
    ids = given["img_ids"].clone()
    at = ids.shape[1] - sum(lengths)
    edge = float(ids[:, :at, 2].max()) + 1.0
    for length in lengths:
        ids[:, at:at + length, 2] += edge
        edge = float(ids[:, at:at + length, 2].max()) + 1.0
        at += length
    return dict(given, img_ids=ids)


def zeroed(conditioning):
    """A conditioning of nothing, as ComfyUI's ConditioningZeroOut: for a model that reads no negative."""
    import nodes

    return nodes.ConditioningZeroOut().zero_out(conditioning)[0]


def h3image_seen(clip, vae, text, pictures):
    """(conditioning, empty latent) of the words with the pictures they speak of, as MiniMax H3 Image
    reads them (the core's MiniMaxH3ImageConditioning): by its text encoder and as references."""
    from comfy_extras import nodes_minimax_h3

    images = dict(("image_%d" % (place + 1), one) for place, one in enumerate(pictures))
    return tuple(_v3(nodes_minimax_h3.MiniMaxH3ImageConditioning, clip, text, 0, 0, vae, images)[:2])


def size_step(family):
    # type: (Optional[str]) -> int
    """The pixels of one cell of a family's latent: a side between two would be cut."""
    return 32 if family in ("h3image", OTHER) else 16 if family in WIDE_CELLS else 8  # MiniMax H3 Image: a cell is 16, a token two of them


# Schedules ComfyUI has as nodes that give the sigmas, not as names KSampler takes:
# name: (module in comfy_extras, node class).
SIGMA_SCHEDULES = {
    "align_your_steps": ("nodes_align_your_steps", "AlignYourStepsScheduler"),
    "gits": ("nodes_gits", "GITSScheduler"),
}
# Schedules a model's authors set as they are: name: (family, its sigmas). Qwen-Image 2.1 Turbo's stand in its
# model_index.json ("sample_sigmas") and in the core's template; its scheduler shifts nothing, so they are run as they stand.
SET_SCHEDULES = {
    "qwen_image_2.1_turbo": ("qwenimage21", (1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0)),
}


_UPSCALER = {}  # type: Dict[str, Any]  # the upscale model used last: {"name", "model"}
# Finishes worked out ahead (ComfyHost.prepare_finish): the enlarged picture as the VAE took it
# in, by prepared_key(); the newest PREPARED_KEEP.
_PREPARED = collections.OrderedDict()  # type: Any
PREPARED_KEEP = 32


def prepared_key(image, width, height, upscaler, checkpoint):
    # type: (Any, int, int, str, str) -> str
    """What a finish's start depends on: the picture itself, the finished size, the upscaler and
    the checkpoint whose VAE takes it in."""
    import hashlib

    digest = hashlib.sha1(image.convert("RGB").tobytes()).hexdigest()
    return "%s|%dx%d|%s|%s" % (digest, int(width), int(height), upscaler or "", checkpoint or "")


def _imagesr_files():
    # type: () -> List[str]
    """Kandinsky ImageSR 2.0's transformers in the diffusion models' folder, offered as
    upscalers when FLUX.1's VAE is there too (nyxdiffusion.imagesr)."""
    from . import imagesr

    if part_named(_files("vae"), imagesr.VAE_WORDS) is None:
        return []
    try:
        import folder_paths
    except Exception:
        return []
    found = []
    for name in _files("diffusion_models"):
        header = tensors_of(folder_paths.get_full_path("diffusion_models", name) or "")
        if isinstance(header, dict) and imagesr.is_imagesr(header):
            found.append(name)
    return sorted(found, key=str.lower)


# Kandinsky ImageSR's transformer and VAE, read once and kept while the same are asked for.
_IMAGESR = {}  # type: Dict[str, Any]


def _imagesr_enlarged(image, width, height, name):
    """The picture enlarged by Kandinsky ImageSR 2.0 to width × height: by 2 or 4 in tiles, then
    resized to the size asked for. The transformer is the core's own (KandinskyImageSR): one
    Euler step from the tile's latent, no noise and no words."""
    from . import imagesr

    vae_name = part_named(_files("vae"), imagesr.VAE_WORDS)
    if vae_name is None:
        raise RuntimeError("Kandinsky ImageSR needs FLUX.1's VAE, ae.safetensors, in the vae folder.")
    import comfy.sample
    import comfy.samplers
    import comfy.sd
    import folder_paths
    import nodes
    import torch

    if _IMAGESR.get("name") != name:
        _IMAGESR.clear()
        _IMAGESR.update(name=name, patcher=comfy.sd.load_diffusion_model(folder_paths.get_full_path("diffusion_models", name)))
    if _IMAGESR.get("vae_name") != vae_name:
        _IMAGESR.update(vae_name=vae_name, vae=nodes.VAELoader().load_vae(vae_name)[0])
    patcher, vae = _IMAGESR["patcher"], _IMAGESR["vae"]

    def flow(latent, t):
        # The sampler gives the corrected latent back, on the VAE's scale: the flow is what it took off.
        start = latent / imagesr.SCALE
        words = [[None, {}]]
        done = comfy.sample.sample_custom(patcher, torch.zeros_like(start), 1.0, comfy.samplers.sampler_object("euler"),
                                          torch.tensor([t, 0.0]), words, words, start, disable_pbar=True)
        return (latent - done.reshape(latent.shape).to(latent) * imagesr.SCALE) / t

    def encode(pixels):
        return vae.encode(pixels.movedim(1, -1))

    def decode(latent):
        pixels = vae.decode(latent)
        if pixels.dim() == 5:
            pixels = pixels.reshape(-1, *pixels.shape[-3:])
        return pixels[..., :3].movedim(-1, 1)

    factor = imagesr.factor_for(max(float(width) / image.width, float(height) / image.height))
    with torch.no_grad():
        return imagesr.enlarge(image, width, height, flow, encode, decode, factor, say=stages.counted)


def _upscale_half(model, pixels):
    """What ComfyUI's ImageUpscaleWithModel does, in half precision: the same tiles, about half
    the time, a difference of under 0.1 of 255 on average (checked with 4x YandereNeoXL). None
    where the model cannot run in half precision, there is no CUDA device, the card is slower in
    half precision, or the result is not finite; the caller then runs ComfyUI's own node, in full
    precision."""
    import comfy.model_management as mm
    import comfy.utils
    import torch

    device = model.patcher.load_device
    if not getattr(model, "supports_half", False) or getattr(device, "type", "") != "cuda":
        return None
    # Cards before Turing (GTX 10xx and older) run half precision slower than full: ComfyUI's
    # own judgement of the card decides, as it does for the model.
    if not mm.should_use_fp16(device, prioritize_performance=True):
        return None
    needed = (512 * 512 * 3) * 2 * max(model.scale, 1.0) * 384.0 + pixels.nelement() * pixels.element_size()
    mm.load_models_gpu([model.patcher], memory_required=needed, force_full_load=True)
    image = pixels[..., :3].movedim(-1, -3).to(device)
    tile = 512
    while True:
        bar = stages.Bar(image.shape[0] * comfy.utils.get_tiled_scale_steps(image.shape[3], image.shape[2], tile_x=tile, tile_y=tile, overlap=32))
        try:
            with torch.autocast(device_type="cuda", dtype=torch.float16):
                made = comfy.utils.tiled_scale(image, lambda part: model(part.half()).float(), tile_x=tile, tile_y=tile, overlap=32,
                                               upscale_amount=model.scale, output_device=mm.intermediate_device(), pbar=bar)
            break
        except Exception as error:
            mm.raise_non_oom(error)
            tile //= 2
            if tile < 128:
                raise
    if not bool(torch.isfinite(made).all()):
        return None
    return torch.clamp(made.movedim(-3, -1), min=0, max=1.0)


# The samplers a sheet can stop half-way with and go on later to the very same pixels: each
# step of theirs needs the picture as it stands and the noise they draw, nothing that an
# earlier step left behind.
STATELESS_SAMPLERS = ("euler", "euler_ancestral", "heun", "dpm_2", "dpm_2_ancestral", "ddpm", "euler_cfg_pp", "euler_ancestral_cfg_pp")
# DPM++ keeps what earlier steps gave (2M and 3M) or draws its noise from a Brownian tree laid
# over the whole schedule (SDE): going on, they run again from the start, the model's answers
# to the steps already made given back as they were kept, then on with the model.
REPLAY_SAMPLERS = ("dpmpp_2s_ancestral", "dpmpp_sde", "dpmpp_sde_gpu", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_2m_sde_gpu",
                   "dpmpp_2m_sde_heun", "dpmpp_2m_sde_heun_gpu", "dpmpp_3m_sde", "dpmpp_3m_sde_gpu")
EARLY_SAMPLERS = STATELESS_SAMPLERS + REPLAY_SAMPLERS
EARLY_SHARE = 0.5  # where a sheet stops: half of its steps, when the composition is settled


def early_step(steps, share=EARLY_SHARE):
    # type: (int, float) -> int
    """The step a sheet of `steps` steps stops at: about `share` of them, one at the least and
    one before the last at the most."""
    return max(1, min(int(steps) - 1, int(int(steps) * float(share) + 0.5)))


class _NoisePerPicture(object):
    """While it is on, the step noise of the samplers (comfy.k_diffusion.sampling's and
    nyxdiffusion.reforge_samplers') is drawn for each picture of a batch from a generator of its
    own seed, as each would draw it alone: a batch's pictures are those of their seeds. A sampler
    asks for its noise with the batch's first seed (or that plus one, in a second stage); each
    picture's seed is moved by as much."""

    NAMES = ("default_noise_sampler", "BrownianTreeNoiseSampler")

    def __init__(self, seeds):
        self.seeds = [int(seed) for seed in seeds]
        self.kept = []  # type: List[Tuple[Any, str, Any]]

    def __enter__(self):
        import sys

        from comfy.k_diffusion import sampling as k_sampling

        modules = [k_sampling] + [module for module in (sys.modules.get(__package__ + ".reforge_samplers"),) if module is not None]
        for module in modules:
            for name in self.NAMES:
                own = getattr(module, name, None)
                if own is not None:
                    self.kept.append((module, name, own))
                    setattr(module, name, self._each(own))
        return self

    def __exit__(self, *_):
        for module, name, own in self.kept:
            setattr(module, name, own)
        self.kept = []

    def _each(self, make):
        seeds = self.seeds

        def made(x, *args, **kwargs):
            seed = kwargs.get("seed")
            if seed is None or isinstance(seed, (list, tuple)) or x.shape[0] != len(seeds):
                return make(x, *args, **kwargs)
            moved = int(seed) - seeds[0]
            parts = [make(x[index:index + 1], *args, **dict(kwargs, seed=seed_after(one, moved))) for index, one in enumerate(seeds)]

            def draw(sigma, sigma_next):
                import torch

                return torch.cat([part(sigma, sigma_next) for part in parts])

            return draw

        return made


# A finish that had to go without the character reference (how["look_not"], beside web.py's reasons).
LOOK_MEMORY = "Not enough VRAM to use the character reference at this size."
SEAMLESS_ONLY = "A seamless tile is made with SD 1.5 and SDXL checkpoints only."


def _convolutions(owner):
    """The 2D convolutions of a model or a VAE as ComfyUI holds them (ModelPatcher's model, the
    VAE's first_stage_model), or of a torch module itself."""
    import torch

    module = getattr(getattr(owner, "model", None), "diffusion_model", None)
    if module is None:
        module = getattr(owner, "first_stage_model", None)
    if module is None:
        module = owner
    if not isinstance(module, torch.nn.Module):
        return []
    return [one for one in module.modules() if isinstance(one, torch.nn.Conv2d) and any(int(side) > 0 for side in one.padding)]


def _across(conv):
    """The convolution of `conv` that wraps round its left and right edges only, padding top and
    bottom with zeros: a 360° panorama joins at its sides, not at its top and bottom."""
    import torch.nn.functional as F

    def forward(picture, weight, bias):
        across, _, down, _ = conv._reversed_padding_repeated_twice
        picture = F.pad(picture, (across, across, 0, 0), mode="circular")
        picture = F.pad(picture, (0, 0, down, down), mode="constant", value=0.0)
        return F.conv2d(picture, weight, bias, conv.stride, 0, conv.dilation, conv.groups)

    return forward


class Seamless(object):
    """A picture that tiles: while inside, every padded 2D convolution of the given models and
    VAEs wraps round the picture's edges (circular padding) instead of padding with zeros, so the
    left edge is drawn as the right edge's neighbour and the top as the bottom's. `across`: the
    left and right edges only (a 360° panorama). Put back after."""

    def __init__(self, owners, across=False):
        self.owners = owners
        self.across = across
        self.was = []  # type: List[Any]

    def __enter__(self):
        for owner in self.owners:
            for conv in _convolutions(owner):
                self.was.append((conv, conv.padding_mode))
                if self.across:
                    conv._conv_forward = _across(conv)
                else:
                    conv.padding_mode = "circular"
        return self

    def __exit__(self, *_):
        for conv, mode in self.was:
            conv.padding_mode = mode
            conv.__dict__.pop("_conv_forward", None)
        self.was = []
        return False


class _Nothing(object):
    """A `with` that does nothing."""

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


def _out_of_memory(error):
    # type: (BaseException) -> bool
    """Whether an error is the card running out of memory."""
    try:
        import comfy.model_management

        if isinstance(error, comfy.model_management.OOM_EXCEPTION):
            return True
    except Exception:  # noqa: BLE001
        pass
    return "out of memory" in str(error).lower()


def _free_memory():
    try:
        import comfy.model_management

        comfy.model_management.soft_empty_cache(True)
    except Exception:  # noqa: BLE001
        pass


def _part_sampler(name, at=None, state=None):
    """ComfyUI's sampler of that name on a part of the schedule. With `at`: the steps before
    step `at`; it gives back its last guess of the clean picture, to be shown, and keeps in
    .kept what going on needs: the picture as the sampler holds it (never scaled back and
    forth, which moves it), the step and how many noises it drew. With `state` (such a .kept):
    the steps from there to the end, the noise generator moved past the noises already drawn.
    The model sees the whole schedule both times, so options that count steps by it count them
    as in one run."""
    import inspect

    import comfy.samplers
    from comfy.k_diffusion import sampling as k_sampling

    base = comfy.samplers.sampler_object(name)

    class Part(comfy.samplers.KSAMPLER):
        kept = None

        def sample(self, model_wrap, sigmas, extra_args, callback, noise, latent_image=None, denoise_mask=None, disable_pbar=False):
            extra_args["denoise_mask"] = denoise_mask
            model_k = comfy.samplers.KSamplerX0Inpaint(model_wrap, sigmas)
            model_k.latent_image = latent_image
            model_k.noise = noise
            scaling = model_wrap.inner_model.model_sampling
            total = len(sigmas) - 1
            if name in REPLAY_SAMPLERS:
                return self._replayed(model_k, scaling, sigmas, extra_args, callback, noise, latent_image, disable_pbar, model_wrap)
            if state is None:
                first = 0
                x = scaling.noise_scaling(sigmas[0], noise, latent_image, self.max_denoise(model_wrap, sigmas))
                part = sigmas[:int(at) + 1]
            else:
                first = int(state["at"])
                x = state["x"].to(device=noise.device, dtype=noise.dtype)
                part = sigmas[first:]
            draw = k_sampling.default_noise_sampler(x, seed=extra_args.get("seed"))
            for _ in range(int(state["drawn"]) if state is not None else 0):
                draw(None, None)
            drawn = [0]

            def noise_sampler(sigma, sigma_next):
                drawn[0] += 1
                return draw(sigma, sigma_next)

            last = {}

            def k_callback(step):
                last["denoised"] = step["denoised"]
                if callback is not None:
                    callback(first + step["i"], step["denoised"], step["x"], total)

            options = dict(self.extra_options)
            if "noise_sampler" in inspect.signature(self.sampler_function).parameters:
                options["noise_sampler"] = noise_sampler
            out = self.sampler_function(model_k, x, part, extra_args=extra_args, callback=k_callback, disable=disable_pbar, **options)
            if state is None:
                self.kept = {"x": out.detach().to("cpu"), "at": int(at), "steps": total, "drawn": drawn[0]}
                return last["denoised"]
            return scaling.inverse_noise_scaling(sigmas[-1], out)

        def _replayed(self, model_k, scaling, sigmas, extra_args, callback, noise, latent_image, disable_pbar, model_wrap):
            """The whole schedule, as one run has it. Stopping (`at`): the model's answers are
            kept until it is asked for step `at`, and there it stops. Going on (`state`): the
            kept answers stand in for the model until they run out."""
            total = len(sigmas) - 1
            kept = []  # type: List[Any]  # the answers of this run, when it stops
            answers = [] if state is None else list(state["answers"])  # those of the run that stopped
            given = [0]
            seen = [-1]
            stop = None if state is not None else float(sigmas[int(at)])
            last = {}

            class Stopped(Exception):
                pass

            def model(x, sigma, **kwargs):
                if stop is not None and seen[0] == int(at) - 1 and float(sigma.reshape(-1)[0]) == stop:
                    raise Stopped()
                if given[0] < len(answers):
                    given[0] += 1
                    return answers[given[0] - 1].to(device=x.device, dtype=x.dtype)
                made = model_k(x, sigma, **kwargs)
                if stop is not None:
                    kept.append(made.detach().to("cpu"))
                return made

            model.inner_model = model_k.inner_model

            def k_callback(step):
                seen[0] = step["i"]
                last["denoised"] = step["denoised"]
                if callback is not None:
                    callback(step["i"], step["denoised"], step["x"], total)

            x = scaling.noise_scaling(sigmas[0], noise, latent_image, self.max_denoise(model_wrap, sigmas))
            try:
                out = self.sampler_function(model, x, sigmas, extra_args=extra_args, callback=k_callback, disable=disable_pbar,
                                            **self.extra_options)
            except Stopped:
                self.kept = {"answers": kept, "at": int(at), "steps": total}
                return last["denoised"]
            if given[0] < len(answers):
                raise RuntimeError("This picture cannot resume from where it stopped: make it again.")
            return scaling.inverse_noise_scaling(sigmas[-1], out)

    return Part(base.sampler_function, base.extra_options, base.inpaint_options)


def state_of(state, index):
    # type: (Dict[str, Any], int) -> Dict[str, Any]
    """The state of one picture of a batch that stopped half-way (_part_sampler's .kept): the
    picture as the sampler holds it, or the model's answers so far, cut to that picture. Going on
    from it alone gives the picture its seed gives alone."""
    cut = dict(state)
    if "x" in cut:
        cut["x"] = state["x"][index:index + 1]
    if "answers" in cut:
        cut["answers"] = [answer[index:index + 1] for answer in state["answers"]]
    return cut


def pack_state(state):
    # type: (Dict[str, Any]) -> bytes
    """A stopped picture's state as bytes, for the library to keep."""
    import torch

    buffer = io.BytesIO()
    torch.save(state, buffer)
    return buffer.getvalue()


def unpack_state(data):
    # type: (bytes) -> Dict[str, Any]
    import torch

    return torch.load(io.BytesIO(data), map_location="cpu", weights_only=True)


def _schedule_node(name):
    """The node class of a schedule in SIGMA_SCHEDULES, or None where this ComfyUI has none."""
    import importlib

    module, kind = SIGMA_SCHEDULES[name]
    try:
        return getattr(importlib.import_module("comfy_extras." + module), kind)
    except Exception:
        return None


def sampled_as(model, family, shift, prediction):
    # type: (Any, Optional[str], float, str) -> Any
    """The model sampled as the pass asks, beside its CFG: a shift for a family of SHIFTS
    (ModelSamplingAuraFlow, as ComfyUI's workflows for them; ModelSamplingFlux for a family with a "shift" of
    its own, which it is given when none is asked for), a prediction for an SD 1.x or SDXL
    checkpoint (ModelSamplingDiscrete). What a model does not take is left as the file has it."""
    own = FAMILIES.get(family or "", {}).get("shift")
    if own:
        from comfy_extras import nodes_model_advanced

        flow = math.log(float(shift or own))
        model = nodes_model_advanced.ModelSamplingFlux().patch(model, flow, flow, 1024, 1024)[0]
    elif shift and family in SHIFTS:
        from comfy_extras import nodes_model_advanced

        # ERNIE-Image counts its time to 1000 (ModelSamplingSD3), the others to 1: the wrong one gives noise.
        model = nodes_model_advanced.ModelSamplingSD3().patch(model, float(shift))[0] if family == "ernie" \
            else nodes_model_advanced.ModelSamplingAuraFlow().patch_aura(model, float(shift))[0]
    if prediction in PREDICTIONS and not family:
        from comfy_extras import nodes_model_advanced

        kind, zsnr = PREDICTIONS[prediction]
        model = nodes_model_advanced.ModelSamplingDiscrete().patch(model, kind, zsnr)[0]
    return model


def size_shifted(model, family, width, height):
    # type: (Any, Optional[str], int, int) -> Any
    """The model with its flow shifted by the size of the picture (ModelSamplingFlux), for a
    family whose template does that (its "flux_shift": max and base shift); as it is otherwise."""
    shift = FAMILIES.get(family or "", {}).get("flux_shift")
    if not shift:
        return model
    from comfy_extras import nodes_model_advanced

    return nodes_model_advanced.ModelSamplingFlux().patch(model, shift[0], shift[1], int(width), int(height))[0]


def flux2_sigmas(asked, run, width, height, discard):
    # type: (int, int, int, int, bool) -> Any
    """The sigmas of a FLUX.2 pass: the Flux2Scheduler node's for `asked` steps at the size the
    pass is drawn at (width, height in pixels: a finish's larger size gives a schedule of its
    own), the last `run` of them where a pass over an existing picture runs fewer; with
    Discard penultimate sigma made for one step more and its last step but one left out."""
    import torch
    from comfy_extras.nodes_flux import Flux2Scheduler

    more = 1 if discard else 0
    made = Flux2Scheduler.execute(max(1, int(asked)) + more, int(width), int(height))
    sigmas = getattr(made, "result", made)[0]
    if run + more < len(sigmas) - 1:
        sigmas = sigmas[-(run + more + 1):]
    if discard and len(sigmas) > 2:
        sigmas = torch.cat([sigmas[:-2], sigmas[-1:]])
    return sigmas


def set_sigmas(name, asked, run):
    # type: (str, int, int) -> List[float]
    """The sigmas of a schedule of SET_SCHEDULES for `asked` steps, the last `run` of them where a pass over an
    existing picture runs fewer. Another number of steps than its own is drawn between its sigmas on a log scale, as the
    Align Your Steps node does it."""
    own = SET_SCHEDULES[name][1]
    asked = max(1, int(asked))
    if asked == len(own) - 1:
        made = list(own)
    else:
        known = [math.log(one) for one in own[:-1]]
        made = []
        for at in range(asked):
            place = at * (len(known) - 1) / float(max(1, asked - 1))
            low = min(int(place), len(known) - 2)
            made.append(math.exp(known[low] + (known[low + 1] - known[low]) * (place - low)))
        made.append(0.0)
    return made[-(max(1, int(run)) + 1):]


def ays_model_type(config_name):
    # type: (str) -> Optional[str]
    """Which of Align Your Steps' tables fits a model, by the name of its ComfyUI config
    class: SDXL, SD1 (SD 1.x and 2.x), or None for a model it has no table for."""
    name = str(config_name or "")
    if name.startswith("SDXL"):
        return "SDXL"
    if name.startswith("SD1") or name.startswith("SD2"):
        return "SD1"
    return None


def steps_for(steps, denoise):
    # type: (int, float) -> int
    """The steps a pass over an existing picture runs, by the A1111 family's rule: the share
    of the steps that the strength is. ComfyUI's own rule is all of them at any strength,
    which would make the same settings mean another thing on each host."""
    steps = max(1, int(steps))
    return steps if denoise >= 1.0 else max(1, int(round(steps * max(0.0, float(denoise)))))


# The engine's own folder (nyxdiffusion/engine.py sets it): the text tool's models are in textfix.
ENGINE_DIR = ""
# A copy of the ComfyUI Style Grid's folder (engine.py sets it; the app copies it once from a
# ComfyUI it finds): its packs (and imports/), its thumbnails, its samples/. "": none.
STYLE_GRID = ""


class _Halves(object):
    """A video model of two files: each half loaded when its steps come. Both stay in memory for
    the next film where they fit; where they do not, one is let go of before the other is read."""

    ROOM = 1.25  # of the file: ComfyUI may hold it in another precision for a while

    def __init__(self, files, gguf):
        self.files = tuple(files)
        self.gguf = gguf
        self._held = {}  # type: Dict[int, Any]

    def half(self, number):
        # type: (int) -> Any
        import comfy.model_management
        import folder_paths
        import nodes
        import torch

        from . import gguf_models

        if number not in self._held:
            name = self.files[number]
            packed = name.lower().endswith(".gguf")
            path = gguf_models.path_of(name) if packed else folder_paths.get_full_path("diffusion_models", name)
            if path is None or not os.path.isfile(path):
                raise RuntimeError("The model file %s is not here any more." % name)
            if self._held and comfy.model_management.get_free_memory(torch.device("cpu")) < os.path.getsize(path) * self.ROOM:
                self._held.clear()
                gc.collect()
                comfy.model_management.cleanup_models_gc()
            self._held[number] = self.gguf.load(name) if packed else nodes.UNETLoader().load_unet(name, "default")[0]
        return self._held[number]


_UNSCALED = []  # type: List[str]  (LoRAs whose header could not be followed, since they were last told)


def _lora_state(path, file_name):
    # type: (str, str) -> Dict[str, Any]
    """The tensors of a LoRA the user chose, with the scale its header gives it (nyxdiffusion.lora_scale)."""
    import comfy.utils

    state, why = lora_scale.applied(comfy.utils.load_torch_file(path, safe_load=True), model_index.read_safetensors_shapes(path)[0])
    if why:
        logging.warning("[NyxDiffusion] The LoRA %s: the scale in its header could not be read (%s), it works at a scale of 1.", file_name, why)
        if lora_name(file_name) not in _UNSCALED:
            _UNSCALED.append(lora_name(file_name))
    return state


class _FilmLoras(object):
    """The user's own LoRAs of one film, put on its model or on the halves of a pair (video.lora_places),
    on the model's layers alone, as ComfyUI's video workflows load them. One that fits no layer
    stops the film: ComfyUI leaves it out with a line in the log."""

    def __init__(self, request, pair):
        # type: (Dict[str, Any], bool) -> None
        table = lora_names.named(_files("loras")) if request.get("loras") else {}
        self.places = video.lora_places(request.get("loras") or [], table, lora_names.shared(table), pair, _lora_aliases() if request.get("loras") else None)
        gone = next((one["name"] for one in self.places if not one["on"]), None)
        if gone is not None:
            raise RuntimeError("The LoRA %s is not in the loras folder any more." % gone)
        self.files = table
        self.layers = {}  # type: Dict[str, Tuple[int, int]]

    def on(self, number):
        # type: (int) -> List[Tuple[str, float]]
        """The LoRAs of a file of the model, those at weight 0 left out: they change nothing."""
        return [(one["on"][number], one["weight"]) for one in self.places if one["on"][number] and one["weight"]]

    def holds(self, file_name, number):
        # type: (str, int) -> bool
        return any(self.files[name] == file_name for name, _weight in self.on(number))

    def put(self, model, number=0, all_halves=False):
        """The model with its LoRAs on it, the very same one without any. `all_halves`: those of the
        other half are read too, so that one that does not fit is told before the first leg is made."""
        if all_halves:
            for name, _weight in self.on(1):
                self._patches(model, name)
        chosen = self.on(number)
        if chosen:
            model = model.clone()
        for name, weight in chosen:
            for patches in self._patches(model, name):
                model.add_patches(patches, weight)
        return model

    def _patches(self, model, name):
        """The changes a LoRA makes to the model, in parts that name a layer once (lora_halves);
        those of another shape than their layer left out, and how many fit counted."""
        import comfy.lora
        import comfy.lora_convert
        import comfy.utils
        import folder_paths

        path = folder_paths.get_full_path_or_raise("loras", self.files[name])
        state = comfy.lora_convert.convert_lora(_lora_state(path, self.files[name]))
        key_map = comfy.lora.model_lora_keys_unet(model.model, {})
        # Names without the "diffusion_model." before them, as DiffSynth writes them for Wan: ComfyUI
        # reads them for some models alone.
        for key, target in list(key_map.items()):
            if isinstance(key, str) and key.startswith("diffusion_model."):
                key_map.setdefault(key[len("diffusion_model."):], target)
        weights = model.model.state_dict()
        made, fit = [], set()
        for part in lora_halves.parts(state, key_map):
            found = dict((key, patch) for key, patch in comfy.lora.load_lora(part, key_map, log_missing=False).items() if lora_fits(key, patch, weights))
            # A layer's weight and its bias are one; the slices of one weight are layers of the LoRA each.
            fit.update((key, "") if isinstance(key, str) else (key[0], str(key[1:])) for key in found)
            made.append(found)
        if not fit:
            raise RuntimeError("The LoRA %s fits no layer of this video model: it was made for another one. Take it out of the prompt." % name)
        whole = len(set(lora_layer(key) for key in state))
        self.layers[name] = (min(len(set((key.rsplit(".", 1)[0], part) for key, part in fit)), whole), whole)
        return made

    def told(self):
        # type: () -> List[Dict[str, Any]]
        return video.loras_told(self.places, self.layers)


LAYER_END = re.compile(r"[._]lora[._](up|down|mid|A|B|linear_layer)([._](up|down|default))*(\.weight)?$|"
                       r"\.(alpha|dora_scale|diff|diff_b|set_weight|reshape_weight|oft_blocks|oft_diag|rescale|w_norm|b_norm|[ab][12]\.weight|(hada|lokr)_\w+)$")


def lora_layer(key):
    # type: (str) -> str
    """The layer a tensor of a LoRA is of: its name without the ending that says which part it is."""
    return LAYER_END.sub("", key)


def lora_fits(key, patch, weights):
    # type: (Any, Any, Any) -> bool
    """Whether a change of a LoRA, as ComfyUI reads it, is of the size of the model's layer it names
    (a key, or a key and the slice of it). ComfyUI tries such a one, and leaves the layer as it was."""
    name, part = (key, None) if isinstance(key, str) else (key[0], key[1] if len(key) > 1 else None)
    weight = weights.get(name)
    if weight is None:
        return False
    shape = list(weight.shape)
    if part is not None:
        shape[part[0]] = part[2]
    if isinstance(patch, tuple):  # ("diff", (tensor, ...))
        given = patch[1][0] if len(patch) > 1 and patch[0] in ("diff", "set") and patch[1] else None
        return given is None or list(given.shape) == shape
    parts = getattr(patch, "weights", None)
    if getattr(patch, "name", "") != "lora" or not isinstance(parts, (tuple, list)) or len(parts) < 6 or parts[3] is not None or parts[5] is not None:
        return True  # another kind of change: its own to judge
    up, down = parts[0], parts[1]
    return up.shape[0] == shape[0] and up.shape[0] * down.flatten(start_dim=1).shape[1] == math.prod(shape)


def with_loras_of(prompt, params):
    # type: (str, Dict[str, Any]) -> str
    """The words of a repair with the LoRAs its picture was made with (params["loras"], their tags); one the words
    name themselves stays as they have it."""
    from . import lora_blocks

    tags = str(params.get("loras") or "")
    return lora_blocks.carried_on(prompt, tags, [match.group(1).strip() for match in lora_blocks.TAG.finditer(tags)])[0]


class ComfyHost(Host):
    name = "comfyui"
    _guidance = None   # type: Optional[float]  # the guidance of the pass going on (_for_pass), None: the model's own

    def on_processor(self):
        # type: () -> bool
        try:
            import comfy.model_management as mm
        except ImportError:  # no core: nothing runs anywhere
            return False
        return getattr(mm.get_torch_device(), "type", "") == "cpu"

    def __init__(self):
        self._turbo = None
        self._gguf = None           # type: Any  # nyxdiffusion.gguf_models.Gguf (gguf())
        self._turbo_wanted = False  # the switch as the last request sent it (want_turbo)  # nyxdiffusion.turbo.Turbo, set by the engine (use_turbo)
        self._turn = threading.RLock()  # what keeps passes one at a time (_here)
        self._background_lock = threading.Lock()  # figure_mask's, called beside the queue
        self._checkpoint = ""       # the one used last: what "the loaded one" means in ComfyUI
        self._aside_lock = threading.Lock()
        self._asides = 0            # how many such works are on their way at once
        self._aside = None          # type: Optional[str]  # that one while work of the watched folder uses another (aside)
        self._loaded = None         # type: Any  # (name, model, clip, vae) of that checkpoint
        self._clip_skip = 0         # the Clip skip of the pass going on (_for_pass), 0: the model's own
        self._cutoff = None         # Cutoff's settings for the pass going on (_for_pass), None: off
        self._vae_choice = ""       # the VAE file of the pass going on (_for_pass), "": the model's own
        self._shift = 0.0           # the shift of the pass going on (_for_pass), 0: the model's own
        self._prediction = ""       # the prediction of the pass going on (_for_pass), "": the file's own
        self._merge = None          # the merge recipe of the pass going on (_for_pass), None: the checkpoint as it is
        self._merge_parts = {}      # type: Dict[str, Any]  # name: (model, clip or None) of the other checkpoints of a merge
        self._parts_loaded = None   # type: Any  # what was chosen for the model loaded, where only the core knows it (_assembled_other)
        self._vae_loaded = None     # type: Any  # (file, vae) of the VAE chosen last
        self._net = None            # type: Any  # (name, ControlNet) of the one used last
        self._patch = None          # type: Any  # (name, control patch) of the one used last
        self._adapter = None        # type: Any  # (name, Anima IP-Adapter) of the one used last
        self._part = 0.0            # how far the picture being made has got
        self._steps = (0, 0)        # the step it is on, of how many
        self._video = None          # type: Any  # (name, model, clip, vae, audio vae) of the video model used last
        self._speaker = None        # type: Any  # the speech engine in a process of its own (speech_apart.py)
        self._sound = None          # type: Any  # (name, model, clip, vae) of the audio model used last
        self._mesh = None           # type: Any  # (name, model, image encoder, vae) of the 3D model used last
        self._lock = threading.Lock()

    # ------------------------------------------------------------ what ComfyUI has

    def model(self):
        """ComfyUI has no checkpoint that is "the loaded one": each workflow names its own.
        Here it is the one NyxDiffusion used last, and before that the first there is."""
        names = self.models()
        used = self._checkpoint if self._aside is None else self._aside
        if used in names:
            return used
        return names[0] if names else ""

    @contextlib.contextmanager
    def aside(self):
        # Several at once (a file of the watched folder, a repair) lend from the same one: the first puts
        # it by, the last brings it back.
        with self._aside_lock:
            if not self._asides:
                self._aside = self._checkpoint
            self._asides += 1
        try:
            yield
        finally:
            with self._aside_lock:
                self._asides -= 1
                if not self._asides:
                    self._checkpoint, self._aside = self._aside, None

    def models(self):
        """The checkpoints, then the models loaded in parts that NyxDiffusion can put together.
        A checkpoint of a video, audio or 3D model is not one: it makes no pictures. Nor is one
        that only edits (EDIT_ONLY)."""
        told = self._told_by_core()
        left = self._not_pictures() | set(self._edit_only()) | set(name for name, about in told.items() if about["what"])
        whole = [name for name in _files("checkpoints") if name not in left]
        apart = set(self._in_parts()) | set(name for name, about in told.items() if not about["what"])
        return sorted(whole, key=str.lower) + sorted(apart - set(whole), key=str.lower)

    def _told_by_core(self):
        # type: () -> Dict[str, Dict[str, Any]]
        """The models of the two folders that no family here is of and the core tells, as {name: what it says
        (others.told), "kind": the folder}. Not the UNets of SD 1.5 and SDXL, which are drawn with as they are."""
        try:
            import folder_paths
        except Exception:
            return {}
        found = {}
        for kind in ("checkpoints", "diffusion_models"):
            for name in _files(kind):
                path = folder_paths.get_full_path(kind, name) or ""
                about = self._told(name, path) if name not in found else None
                if about:
                    found[name] = dict(about, kind=kind)
        return found

    _told_once = {}  # type: Dict[Any, Any]   # (path, changed, size): what the core said, read once

    @classmethod
    def _told(cls, name, path):
        # type: (str, str) -> Optional[Dict[str, Any]]
        try:
            about = os.stat(path)
        except (OSError, ValueError):
            return None
        key = (path, about.st_mtime, about.st_size)
        if key not in cls._told_once:
            cls._told_once[key] = others.told(path) if others.ours_not(name, path) else None
        return cls._told_once[key]

    def other_models(self):
        # type: () -> Dict[str, Dict[str, Any]]
        """The models ours_not() left to the core, for the page: {name: {"called", "what" ("" for one that is drawn
        with), and for those "encoders", "vae": the files found or chosen, "" and [] where there is none}}."""
        made = {}
        for name, about in self._told_by_core().items():
            made[name] = {"called": about["called"], "what": about["what"]}
            if not about["what"]:
                encoders, _, vae = self._parts_beside(name, about)
                made[name].update(encoders=encoders, vae=vae, inside=sorted(inside_of(self._header_of(name))) if about["kind"] == "checkpoints" else [])
        return made

    def _parts_beside(self, name, about):
        # type: (str, Dict[str, Any]) -> Tuple[List[str], str, str]
        """(text encoder files, the type of CLIP they are loaded as, VAE file) of a model the core tells: those
        chosen for it by hand (parts_chosen), else those that fit it by what the core says."""
        import folder_paths

        chosen = self.parts_chosen().get(name) or {}
        there = _files("text_encoders")
        encoders, kind = [one for one in chosen.get("encoders") or [] if one in there], ""
        if not encoders:
            encoders, kind = others.encoders_for(about, [(one, folder_paths.get_full_path("text_encoders", one) or "") for one in there])
        vae = chosen.get("vae") if chosen.get("vae") in _files("vae") else ""
        return encoders, kind, vae or others.vae_for(about, _files("vae")) or ""

    def text_encoders(self):
        return sorted(_files("text_encoders"), key=str.lower)

    def _not_pictures(self):
        # type: () -> set
        """The checkpoints of a video, audio or 3D family, by the header of each file."""
        try:
            import folder_paths
        except Exception:
            return set()
        found = set()
        for name in _files("checkpoints"):
            try:
                header = tensors_of(folder_paths.get_full_path("checkpoints", name) or "")
            except Exception:
                continue
            if video.is_sam3(header) or any(kind.family_of_names(header, checkpoint=True) for kind in (video, audio, mesh)):
                found.add(name)
        return found

    def _in_parts(self):
        # type: () -> Dict[str, str]
        """The diffusion models of a known family, as {name: family}. A name a checkpoint also
        has is the checkpoint's."""
        try:
            import folder_paths
        except Exception:
            return {}
        whole = set(_files("checkpoints"))
        found = {}
        for name in _files("diffusion_models"):
            if name in whole:
                continue
            path = folder_paths.get_full_path("diffusion_models", name) or ""
            family = drawing_family(name, path)
            if family:
                found[name] = family
        if self.gguf().installed():
            found.update(self._gguf_families())
        return found

    def _gguf_families(self):
        # type: () -> Dict[str, str]
        """The .gguf diffusion models of a known family, as {name: family}."""
        from . import gguf_models

        found = {}
        for name in gguf_models.files():
            path = gguf_models.path_of(name) or ""
            family = drawing_family(name, path)
            if family:
                found[name] = family
        return found

    def _whole(self, name=None):
        # type: (Optional[str]) -> Dict[str, str]
        """The checkpoints of a known family, as {name: family}, or that one alone: a model with
        its text encoders and VAE in one file, or one without them that lies in the checkpoints
        folder, as Forge keeps them."""
        try:
            import folder_paths
        except Exception:
            return {}
        found = {}
        for one in _files("checkpoints"):
            if name is not None and one != name:
                continue
            path = folder_paths.get_full_path("checkpoints", one) or ""
            family = drawing_family(one, path)
            if family:
                found[one] = family
        return found

    def _header_of(self, name):
        # type: (str) -> Dict[str, Any]
        """The header of a checkpoint, of a diffusion model of the folder, or of a .gguf one; empty
        when there is none to read."""
        path = None
        try:
            import folder_paths

            path = folder_paths.get_full_path("checkpoints" if name in _files("checkpoints") else "diffusion_models", name)
        except Exception:
            path = None
        if not path and name.lower().endswith(".gguf"):
            from . import gguf_models

            path = gguf_models.path_of(name)
        found = tensors_of(path or "")
        return found if isinstance(found, dict) else {}

    def family(self, name):
        # type: (Any) -> Optional[str]
        """The family of a model of FAMILIES, in parts or whole; None for the checkpoints of the
        A1111 family (SD 1.5, SDXL and the like). OTHER for a model only the core knows."""
        if not isinstance(name, str):
            return None
        return self._in_parts().get(name) or self._whole(name).get(name) or (OTHER if self._drawn_by_core(name) else None)

    def _drawn_by_core(self, name):
        # type: (str) -> Optional[Dict[str, Any]]
        """What the core says of this model when it is one to draw with that no family here is of."""
        try:
            import folder_paths
        except Exception:
            return None
        for kind in ("checkpoints", "diffusion_models"):
            if name in _files(kind):
                about = self._told(name, folder_paths.get_full_path(kind, name) or "")
                return dict(about, kind=kind) if about and not about["what"] else None
        return None

    def guidance_of(self, name, asked=None):
        # type: (str, Optional[float]) -> Optional[float]
        """The guidance a pass on a model runs with: the one asked for, else the one the model is
        made for; None for a model that has none (GUIDED)."""
        family = self.family(name)
        if family not in GUIDED:
            return None
        return float(asked) if asked is not None else float(made_for(name, family)["guidance"])

    def _families(self):
        # type: () -> Dict[str, str]
        told = dict((name, OTHER) for name, about in self._told_by_core().items() if not about["what"])
        return dict(told, **dict(self._whole(), **self._in_parts()))

    def model_defaults(self):
        told = dict((name, dict(made_for(name, family), family=family)) for name, family in self._families().items())
        for name, about in told.items():
            if about["family"] == "anima":
                about["blocks"] = self._anima_depth(name, ("diffusion_models", "checkpoints"))
        return told

    def edit_models(self):
        drawing = [name for name, family in self._families().items() if family in EDIT_FAMILIES]
        return sorted(set(drawing) | set(self._edit_only()), key=str.lower)

    def _edit_only(self):
        # type: () -> Dict[str, str]
        """The diffusion models that only edit (EDIT_ONLY), as {name: family}."""
        try:
            import folder_paths
        except Exception:
            return {}
        found = {}
        for kind in ("checkpoints", "diffusion_models"):
            for name in _files(kind):
                try:
                    header = tensors_of(folder_paths.get_full_path(kind, name) or "")
                except Exception:  # not a .safetensors file, or not one whose header can be read
                    continue
                family = edit_only_of(name, header) if isinstance(header, dict) and name not in found else None
                if family:
                    found[name] = family
        if self.gguf().installed():
            from . import gguf_models

            for name in gguf_models.files():
                family = edit_only_of(name, tensors_of(gguf_models.path_of(name) or ""))
                if family == "flux_kontext":
                    found.setdefault(name, family)
        return found

    def _edit_parts(self, name, parts):
        """(model, clip, vae) of a model that only edits, loaded as the core's workflow loads it.
        It stays loaded as a drawing model does, in its place: the two seldom fit together."""
        with self._lock:
            loaded = self._loaded
        if loaded is None or loaded[0] != name:
            self._loaded = None
            self._video = None
            self._sound = None
            self._mesh = None
            model, clip, vae = self._assembled(name, parts, self.gguf() if name.lower().endswith(".gguf") else None, said="The edit model %s needs %s named %s, in the %s folder.")
            loaded = (name, model, clip, vae)
            with self._lock:
                self._loaded = loaded
        return loaded[1:]

    def plain_pose(self, model):
        # FLUX.2 Klein copies thin lines onto the person. Qwen-Image-Edit was taught on them, and
        # takes the colours of thick ones into the whole picture.
        return self.family(model) == "flux2klein"

    def edit(self, image, words, how, references=None):
        """The picture changed as the words say: the edit model reads it as its reference
        (ComfyUI's ReferenceLatent) and draws it anew at about a million pixels, with the steps
        and CFG the model is made for; the result is put back at the picture's size. Each of
        `references` (other pictures) is read as one more reference after it, at about a
        million pixels of its own shape, as ComfyUI's templates chain ReferenceLatent."""
        from PIL import Image

        name = str(how.get("model") or "")
        if name not in self.edit_models():
            raise RuntimeError("That edit model is not on disk any more: pick another.")
        others = list(references or [])
        only = self._edit_only().get(name)
        if only:
            return self._edited_only(image, words, how, name, EDIT_ONLY[only], others)
        values = made_for(name, self.family(name))
        step = 32 if self.family(name) == "ideogram46" else 16
        width, height = edit_size(image.width, image.height, step)
        settings = self._settings(values["sampler"], values["scheduler"], values["steps"], values["cfg"])
        drawing = self._checkpoint

        def work():
            self._for_pass({})
            import node_helpers
            import torch

            if self.family(name) == "qwenimage21":
                return self._picture(*self._qwen21_edit(name, words, [image] + others, settings, int(how["seed"])))
            if self.family(name) == "h3image":
                return self._picture(*self._h3image_edit(name, words, [image] + others, settings, int(how["seed"])))
            model, vae, positive, negative = self._conditioning(name, words, "", settings["steps"], change=[image] + others)
            read = [vae.encode(edit_pixels(one, *edit_size(one.width, one.height, step) if place else (width, height)))
                    for place, one in enumerate([image] + others)]
            positive, negative = [node_helpers.conditioning_set_values(one, {"reference_latents": read}, append=True)
                                  for one in (positive, negative)]
            latent = {"samples": torch.zeros([1, 4, height // 8, width // 8])}
            return self._picture(vae, self._sample(model, positive, negative, latent, settings, int(how["seed"])))

        try:
            out = self._run(work)
        finally:
            # A model that only edits is not taken for the one pictures are drawn with.
            self._checkpoint = drawing
        return (out if out.size == image.size else out.resize(image.size, Image.LANCZOS)), ""

    def _qwen21_edit(self, name, words, pictures, settings, seed):
        """(vae, samples) of a Qwen-Image 2.1 edit, as the core's template does it: each picture
        (the one edited first) read by the text encoder and as a reference latent, at about a
        million pixels of its own shape (TextEncodeQwenImage21); the start empty, at the first
        picture's size, as any other size shifts the edit."""
        from comfy_extras import nodes_qwen

        model, clip, vae = self._models(name)
        model, clip = self._with_loras(model, clip, split_loras(words)[1])
        images = dict(("image_%d" % (place + 1), edit_pixels(one, one.width, one.height)) for place, one in enumerate(pictures))
        positive, negative, latent = _v3(nodes_qwen.TextEncodeQwenImage21, clip, split_loras(words)[0], "", vae, 1024, images)[:3]
        return vae, self._sample(model, positive, negative, latent, settings, seed)

    def _h3image_edit(self, name, words, pictures, settings, seed):
        """(vae, samples) of a MiniMax H3 Image edit, as the core's template does it: each picture (the
        one edited first) read by the text encoder and by the model, its short side brought between 1024
        and 2048 (MiniMaxH3ImageConditioning); the start empty, at the first picture's size so brought."""
        model, clip, vae = self._models(name)
        text, tags = split_loras(words)
        model, clip = self._with_loras(model, clip, tags)
        read = [edit_pixels(one, one.width, one.height) for one in pictures]
        positive, latent = h3image_seen(clip, vae, text, read)
        return vae, self._sample(model, positive, zeroed(positive), latent, settings, seed)

    def _sd15_checkpoints(self):
        # type: () -> List[str]
        """The checkpoints that are SD 1.5, by their headers."""
        try:
            import folder_paths
        except Exception:
            return []
        found = []
        for name in _files("checkpoints"):
            header = tensors_of(folder_paths.get_full_path("checkpoints", name) or "")
            if isinstance(header, dict) and is_sd15(header):
                found.append(name)
        return sorted(found, key=str.lower)

    def relight_models(self):
        # type: () -> List[str]
        """The IC-Light files of the diffusion models, when there is an SD 1.5 checkpoint to
        put one on; none without one."""
        try:
            import folder_paths
        except Exception:
            return []
        found = []
        for name in _files("diffusion_models"):
            header = tensors_of(folder_paths.get_full_path("diffusion_models", name) or "")
            if isinstance(header, dict) and (is_iclight(header) or is_iclight(header, 12)):
                found.append(name)
        return sorted(found, key=str.lower) if found and self._sd15_checkpoints() else []

    def relight_backgrounds(self):
        # type: () -> List[str]
        """The IC-Light files of relight_models() that read a background beside the picture."""
        try:
            import folder_paths
        except Exception:
            return []
        found = []
        for name in self.relight_models():
            header = tensors_of(folder_paths.get_full_path("diffusion_models", name) or "")
            if isinstance(header, dict) and is_iclight(header, 12):
                found.append(name)
        return found

    def _relight_parts(self, base, name):
        """(model, clip, vae) of the SD 1.5 checkpoint `base` with the IC-Light file `name` put
        on its UNet: a difference for each layer, the first layer grown to take the picture
        (ComfyUI pads it). Kept loaded in a drawing model's place, as a model that only edits."""
        import comfy.utils
        import folder_paths
        import nodes

        key = "%s + %s" % (base, name)
        with self._lock:
            loaded = self._loaded
        if loaded is None or loaded[0] != key:
            self._loaded = None
            self._video = None
            self._sound = None
            self._mesh = None
            model, clip, vae = nodes.CheckpointLoaderSimple().load_checkpoint(base)[:3]
            names = comfy.utils.unet_to_diffusers(model.model.model_config.unet_config)
            made = comfy.utils.load_torch_file(folder_paths.get_full_path("diffusion_models", name))
            model = model.clone()
            model.add_patches(dict(("diffusion_model." + names[one], ("diff", [value, {"pad_weight": one == "conv_in.weight"}]))
                                   for one, value in made.items() if one in names), 1.0)
            loaded = (key, model, clip, vae)
            with self._lock:
                self._loaded = loaded
        return loaded[1:]

    def relight(self, image, original, words, how, background=None):
        """The lit picture `image` (Light's preview at full size) made believable by IC-Light
        how["model"]: `original`, the picture before the light, read beside the noise; the start
        the map of how["light"] (light_map), the brighter of it and how["painted"] (the light
        painted by hand, as the app's server draws it) at each point, or the lit picture itself
        when there is no light; the
        picture's own words (how["prompt"], its LoRA tags left out) with the light's. On the
        picture's checkpoint when it is SD 1.5 (how["checkpoint"]), else on the first SD 1.5
        one. At the picture's size. With `background` (an "fbc" file), as its demo: the figure of
        `original` (how["figure"], its mask; all of it without one) on grey and the background
        both read beside the noise, the first pass drawn from noise alone (denoise 1), lit as
        the background lights it; no light map."""
        import numpy as np
        from PIL import Image, ImageOps

        name = str(how.get("model") or "")
        if name not in self.relight_models():
            raise RuntimeError("That IC-Light file is no longer on disk, or no SD 1.5 checkpoint is available.")
        bases = self._sd15_checkpoints()
        base = how.get("checkpoint") if how.get("checkpoint") in bases else bases[0]
        text = ", ".join(one for one in (split_loras(str(how.get("prompt") or ""))[0].strip(), words.strip(), ICLIGHT["positive"]) if one)
        settings = self._settings(ICLIGHT["sampler"], ICLIGHT["scheduler"], ICLIGHT["steps"], ICLIGHT["cfg"])
        first = relight_size(image.width, image.height)
        finer = relight_size(image.width, image.height, int(ICLIGHT["area"] * ICLIGHT["finer"] ** 2))

        def work():
            import node_helpers
            import torch

            from . import prompt_syntax

            self._for_pass({})
            model, clip, vae = self._relight_parts(base, name)
            # Each pass has steps of its own, and words over the steps change at theirs.
            denoises = (1.0 if background is not None else ICLIGHT["denoise"], ICLIGHT["finer_denoise"])
            worded = [[prompt_syntax.encode(clip, one, steps_for(settings["steps"], denoise)) for one in (text, ICLIGHT["negative"])] for denoise in denoises]

            def pixels(picture, size):
                seen = picture.convert("RGB").resize(size, Image.LANCZOS)
                return torch.from_numpy(np.asarray(seen).astype(np.float32) / 255.0)[None]

            def figure_on_grey(size):
                if how.get("figure") is None:
                    return original
                grey = Image.new("RGB", original.size, (127, 127, 127))
                return Image.composite(original.convert("RGB"), grey, how["figure"].convert("L").resize(original.size, Image.BILINEAR))

            def made(size, start, number):
                if background is not None:
                    cover = ImageOps.fit(background.convert("RGB"), size, Image.LANCZOS)
                    beside = torch.cat([model.model.latent_format.process_in(vae.encode(pixels(figure_on_grey(size), size))),
                                        model.model.latent_format.process_in(vae.encode(pixels(cover, size)))], dim=1)
                else:
                    beside = model.model.latent_format.process_in(vae.encode(pixels(original, size)))
                both = [node_helpers.conditioning_set_values(one, {"noise_concat": beside}) for one in worded[number]]
                return self._sample(model, both[0], both[1], {"samples": vae.encode(pixels(start, size))}, settings,
                                    int(how["seed"]), denoise=denoises[number])

            start = light_map(how["light"], first) if isinstance(how.get("light"), dict) and background is None else image
            if how.get("painted") is not None and isinstance(how.get("light"), dict) and background is None:
                # The light painted by hand beside the dial's: the brighter of the two.
                painted = how["painted"].convert("RGB").resize(start.size, Image.BILINEAR)
                start = Image.fromarray(np.maximum(np.asarray(start.convert("RGB")), np.asarray(painted)))
            rough = self._picture(vae, made(first, start, 0))
            return self._picture(vae, made(finer, rough, 1))

        out = self._run(work)
        return (out if out.size == image.size else out.resize(image.size, Image.LANCZOS)), ""

    def _drawing_family(self):
        # type: () -> Optional[str]
        """The family of the drawing model used last, which the sampling follows (its own
        schedule); none while a model that only edits is loaded in its place (_edit_parts)."""
        loaded = self._loaded
        return self.family(self._checkpoint) if loaded is None or loaded[0] == self._checkpoint else None

    def _edited_only(self, image, words, how, name, parts, others=()):
        """The picture changed by a model that only edits (EDIT_ONLY), as the core's workflow
        does it, the picture at about a million pixels encoded as the reference and the start.
        Qwen-Image-Edit: the picture read by the text encoder for the words and for an empty
        negative; the model's flow shifted, CFG normed. Kontext: the words alone encoded, with
        the reference and the guidance; the negative that zeroed out. The words' LoRA tags are
        not read: such a model has none here. `others`: more pictures read after it, Kontext's
        as more references, Qwen-Image-Edit's as its encoder's image2 and image3."""
        from PIL import Image

        values = parts["defaults"]
        width, height = edit_size(image.width, image.height)
        settings = self._settings(values["sampler"], values["scheduler"], values["steps"], values["cfg"])

        def work():
            import torch

            self._for_pass({})
            model, clip, vae = self._edit_parts(name, parts)
            pixels = edit_pixels(image, width, height)
            more = [edit_pixels(one, *edit_size(one.width, one.height)) for one in others]
            if parts.get("guidance") is not None:
                import node_helpers
                import nodes

                start = vae.encode(pixels)
                positive = nodes.CLIPTextEncode().encode(clip, words)[0]
                positive = node_helpers.conditioning_set_values(positive, {"reference_latents": [start] + [vae.encode(one) for one in more]},
                                                                append=True)
                positive = node_helpers.conditioning_set_values(positive, {"guidance": parts["guidance"]})
                negative = nodes.ConditioningZeroOut().zero_out(positive)[0]
                return self._picture(vae, self._sample(model, positive, negative, {"samples": start}, settings, int(how["seed"])))
            from comfy_extras import nodes_cfg, nodes_model_advanced, nodes_qwen

            seen = ([pixels] + more + [None, None])[:3]
            positive = _v3(nodes_qwen.TextEncodeQwenImageEditPlus, clip, words, vae, *seen)[0]
            negative = _v3(nodes_qwen.TextEncodeQwenImageEditPlus, clip, "", vae, *seen)[0]
            model = nodes_model_advanced.ModelSamplingAuraFlow().patch_aura(model, parts["shift"])[0]
            model = _v3(nodes_cfg.CFGNorm, model, 1.0)[0]
            latent = {"samples": vae.encode(pixels)}
            return self._picture(vae, self._sample(model, positive, negative, latent, settings, int(how["seed"])))

        out = self._run(work)
        return (out if out.size == image.size else out.resize(image.size, Image.LANCZOS)), ""

    def loras(self):
        return sorted(lora_names.named(_files("loras")), key=str.lower)

    def lora_files(self):
        return lora_names.shared(lora_names.named(_files("loras")))

    def lora_aliases(self):
        return _lora_aliases(wait=False)

    def connect_folders(self, folders):
        try:
            import folder_paths
        except ImportError:
            return
        wanted = set((kind, folder) for kind, listed in folders.items() for folder in listed if os.path.isdir(folder))
        before = getattr(self, "_connected", set())
        for kind, folder in before - wanted:
            listed = folder_paths.folder_names_and_paths.get(kind, ([],))[0]
            if folder in listed:
                listed.remove(folder)
            # The core's kept list does not notice a folder that is gone.
            getattr(folder_paths, "filename_list_cache", {}).pop(kind, None)
        self._connected = before & wanted
        for kind, folder in sorted(wanted - before):
            # One the core reads anyway is not taken for a connected one: it is never let go.
            if folder not in folder_paths.folder_names_and_paths.get(kind, ([],))[0]:
                folder_paths.add_model_folder_path(kind, folder)
                self._connected.add((kind, folder))

    def model_folders(self):
        """ComfyUI's own folders for each kind, extra_model_paths.yaml's included."""
        try:
            import folder_paths
        except ImportError:
            return {}
        found = {}
        for kind in ("checkpoints", "loras", "embeddings"):
            try:
                found[kind] = list(folder_paths.get_folder_paths(kind))
            except Exception:
                found[kind] = []
        return found

    def part_folders(self):
        """ComfyUI's own folders of diffusion models, text encoders and VAEs."""
        try:
            import folder_paths
        except ImportError:
            return {}
        found = {}
        for kind in PART_KINDS:
            try:
                found[kind] = list(folder_paths.get_folder_paths(kind))
            except Exception:
                found[kind] = []
        return found

    def kit_folders(self):
        """ComfyUI's own folders of each kind, or where it would look for one it does not list. The
        folders of other programs come after: the first is the one that is downloaded into."""
        from .host import KIT_KINDS
        try:
            import folder_paths
        except ImportError:
            return {}
        own = {"ultralytics_bbox": os.path.join("ultralytics", "bbox")}
        found = {}
        for kind in KIT_KINDS:
            try:
                found[kind] = [folder for folder in folder_paths.get_folder_paths(kind) if folder]
            except Exception:
                found[kind] = []
            base = getattr(folder_paths, "models_dir", "")
            if base and all((kind, folder) in getattr(self, "_connected", set()) for folder in found[kind]):
                found[kind].insert(0, os.path.join(base, own.get(kind, kind)))
        return found

    def samplers(self):
        try:
            import comfy.samplers
            return list(comfy.samplers.KSampler.SAMPLERS)
        except Exception:
            return []

    def schedulers(self):
        try:
            import comfy.samplers
            found = list(comfy.samplers.KSampler.SCHEDULERS)
        except Exception:
            return []
        # The schedules ComfyUI has only as nodes (the A1111 family lists them as schedules).
        return found + [name for name in SIGMA_SCHEDULES if name not in found and _schedule_node(name) is not None] + list(SET_SCHEDULES)

    def defaults(self):
        """ComfyUI calls its samplers and schedules by other names than the A1111 family."""
        wanted = {"sampler": "euler_ancestral", "scheduler": "karras"}
        have = {"sampler": self.samplers(), "scheduler": self.schedulers()}
        return dict((key, value) for key, value in wanted.items() if value in have[key])

    def _layer_files(self):
        """LayerDiffuse's two files (nyxdiffusion.layers), or None."""
        from . import layers

        try:
            import folder_paths
        except Exception:
            return None
        if "layer_model" in getattr(folder_paths, "folder_names_and_paths", {}):
            own = list(folder_paths.get_folder_paths("layer_model"))
        else:
            own = [os.path.join(getattr(folder_paths, "models_dir", ""), "layer_model")]
        return layers.find(layers.folders_of(self.model_folders(), own))

    def transparent(self):
        return self._layer_files() is not None

    def sample_settings(self):
        return {"shifts": dict(SHIFTS), "prediction": True, "guided": list(GUIDED), "captioned": list(ideogram.CAPTIONED),
                "ownSchedule": [family for family in FAMILIES if own_schedule(family)], "noNegative": [ideogram.FAMILY],
                "noWeights": [family for family in FAMILIES if family not in WEIGHED]}

    def faces(self):
        # The model's own attention reads the face (_like): SD and SDXL checkpoints, inside ComfyUI.
        return _node_mappings() is not None

    def _layered(self, model):
        """The model with LayerDiffuse's attention patches on, as a LoRA is put on (SDXL only)."""
        import comfy.supported_models
        import comfy.utils

        from . import layers

        files = self._layer_files()
        if files is None:
            raise RuntimeError("A transparent background needs LayerDiffuse's files: put %s and %s into a "
                               "layer_model folder of the models." % (layers.ATTN, layers.DECODER))
        if not isinstance(model.model.model_config, comfy.supported_models.SDXL):
            raise RuntimeError("A transparent background is made with SDXL checkpoints only.")
        kept = getattr(self, "_layer_patches", None)
        if kept is None or kept[0] != files[0]:
            self._layer_patches = kept = (files[0], layers.patches(comfy.utils.load_torch_file(files[0], safe_load=True)))
        layered = model.clone()
        layered.add_patches(kept[1], 1.0)
        return layered

    def _with_alpha(self, vae, samples):
        """The picture of what was sampled with LayerDiffuse on: RGBA, the colours and the
        alpha both read by its transparent decoder from the VAE's picture and the latent."""
        import comfy.model_management as memory
        import comfy.utils
        import numpy as np
        import torch
        import torch.nn.functional as F
        from PIL import Image

        from . import layers

        files = self._layer_files()
        kept = getattr(self, "_layer_decoder", None)
        if kept is None or kept[0] != files[1]:
            dtype = torch.float16 if memory.should_use_fp16() else torch.float32
            self._layer_decoder = kept = (files[1], layers.Decoder(comfy.utils.load_torch_file(files[1], safe_load=True),
                                                                    memory.get_torch_device(), dtype))
        latent = samples[-1:].float()
        decoded = vae.decode(samples[-1:])
        if decoded.dim() == 5:
            decoded = decoded.reshape(-1, *decoded.shape[-3:])
        pixels = decoded[:1, :, :, :3].movedim(-1, 1).float()
        height, width = pixels.shape[2], pixels.shape[3]
        # The decoder works on multiples of 64: the edges are carried out that far, then cut off.
        right, bottom = (-width) % 64, (-height) % 64
        if right or bottom:
            pixels = F.pad(pixels, (0, right, 0, bottom), mode="replicate")
            latent = F.pad(latent, (0, right // 8, 0, bottom // 8), mode="replicate")
        read = kept[1].read(pixels, latent)[0, :, :height, :width]
        rgba = torch.cat([read[1:], read[:1]], dim=0).movedim(0, -1).numpy()
        return Image.fromarray((rgba * 255.0).round().clip(0, 255).astype(np.uint8), "RGBA")

    def background_models(self):
        try:
            import comfy.bg_removal_model  # noqa: F401  ComfyUI's core has it since 0.4x
        except Exception:
            return []
        return sorted(_files("background_removal"), key=str.lower)

    def figure_mask(self, image, model):
        """BiRefNet, moved to the graphics card and back by hand as DDColor is, not by ComfyUI's model
        management (BackgroundRemovalModel.encode_image): this is answered beside the queue, and with
        a generation at work the management of both at once broke its reading of the weights."""
        if model not in self.background_models():
            return None
        import folder_paths
        import numpy as np
        import torch
        import comfy.bg_removal_model
        import comfy.clip_model
        import comfy.model_management as mm
        from PIL import Image

        path = folder_paths.get_full_path("background_removal", model)
        kept = getattr(self, "_background", None)
        if kept is None or kept[0] != path:
            loaded = comfy.bg_removal_model.load(path)
            if loaded is None:
                raise RuntimeError("%s is not a background removal model ComfyUI can read." % model)
            net = loaded.model
            for name, weight in list(net.named_parameters()) + list(net.named_buffers()):
                weight.data = weight.data.clone()    # not a window into the file
            self._background = kept = (path, net, loaded.dtype)
        pixels = torch.from_numpy(np.asarray(image.convert("RGB")).astype(np.float32) / 255.0)[None]
        # The models are trained at 1024 square, the HR ones at 2048; their names say which.
        side = 2048 if "_hr" in model.lower() else 1024
        device = mm.get_torch_device()
        with self._background_lock:
            mm.free_memory(3 << 30, device)
            net = kept[1].to(device)
            try:
                with torch.no_grad():
                    seen = comfy.clip_model.clip_preprocess(pixels.to(device), size=side, mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225],
                                                            crop=False).to(kept[2])
                    mask = torch.nn.functional.interpolate(net(pixel_values=seen).float(), size=pixels.shape[1:3], mode="bicubic",
                                                           antialias=False).sigmoid()[0, 0]
            finally:
                kept[1].to("cpu")
                mm.soft_empty_cache()
        plane = (mask.clamp(0, 1).float().cpu().numpy() * 255.0).round().astype(np.uint8)
        return Image.fromarray(plane, "L")

    def colour_models(self):
        from . import colour

        return colour.ordered(_files("colorization"))

    def colourised(self, image, model):
        """DDColor on the graphics card, kept on the CPU between photos (0.9 GB for the large
        model) and read again only when another file is asked for."""
        if model not in self.colour_models():
            raise RuntimeError("There is no colouring model %s." % model)
        import folder_paths
        import numpy as np
        import torch
        import comfy.model_management as mm
        import comfy.utils
        from PIL import Image
        from . import colour

        path = folder_paths.get_full_path("colorization", model)
        kept = getattr(self, "_colour", None)
        if kept is None or kept[0] != path:
            try:
                self._colour = kept = (path, colour.build(comfy.utils.load_torch_file(path, safe_load=True)))
            except (ValueError, KeyError, RuntimeError):
                raise RuntimeError("%s is not a DDColor model." % model)
        device = mm.get_torch_device()
        mm.free_memory(1 << 30, device)
        pixels = torch.from_numpy(np.asarray(image.convert("RGB")).astype(np.float32) / 255.0).permute(2, 0, 1)[None]
        model_now = kept[1].to(device)
        try:
            made = colour.coloured(pixels, model_now, device=device)
        finally:
            kept[1].to("cpu")
            mm.soft_empty_cache()
        plane = (made[0].permute(1, 2, 0).numpy() * 255.0).round().astype(np.uint8)
        return Image.fromarray(plane, "RGB")

    def upscalers(self):
        return PIXEL_UPSCALERS + _imagesr_files() + sorted(_files("upscale_models"), key=str.lower)

    def usual_upscaler(self):
        """An upscale model where one is on disk, plain resampling where none is: a small file
        first (ESRGAN and the like take a second, the transformers many), never one that only
        cleans a picture at its own size (1x by its name)."""
        names = [name for name in sorted(_files("upscale_models"), key=str.lower)
                 if not re.match(r"1x(?![0-9])", os.path.basename(name).lower())]
        return min(names, key=_heavy_upscaler) if names else PIXEL_UPSCALERS[0]

    def style_files(self):
        """The packs of the copy of the ComfyUI Style Grid's folder (STYLE_GRID): its own packs and
        the ones taken in, not its samples."""
        if not STYLE_GRID or not os.path.isdir(STYLE_GRID):
            return []
        folders = [STYLE_GRID, os.path.join(STYLE_GRID, "imports")]
        found, names = [], set()
        for folder in folders:
            if not os.path.isdir(folder):
                continue
            for name in sorted(os.listdir(folder)):
                # A pack of the same name in an earlier folder is the one in use.
                if name.lower().endswith(".csv") and name.lower() not in names:
                    names.add(name.lower())
                    found.append(os.path.join(folder, name))
        return found

    def stylegrid(self):
        """Style Grid's thumbnails, read only, as the ComfyUI Style Grid keeps them, in the copy of
        its folder (STYLE_GRID): thumbnails/, a card's key naming its pack by the folder it is in
        (data, imports or samples). Packs copied from a WebUI's Style Grid lie in the same folder,
        their thumbnails named as there: webui/ for the WebUI's own folder, styles/ for the
        extension's."""
        if not STYLE_GRID or not os.path.isdir(STYLE_GRID):
            return {}
        data = STYLE_GRID
        imports = os.path.join(data, "imports")
        samples = os.path.join(data, "samples")
        return {"folders": [os.path.join(data, "thumbnails")],
                "roots": [["data", data], ["webui", data], ["styles", data], ["imports", imports], ["samples", samples]],
                "bases": [data, imports, samples]}

    def _pose_model(self):
        # type: () -> Optional[str]
        """The ControlNet file to follow a pose with: the first with "openpose" in its name."""
        return next((name for name in sorted(_files("controlnet"), key=str.lower) if "openpose" in name.lower()), None)

    def _anima_control(self):
        # type: () -> Optional[str]
        """The control patch to follow a pose with on an Anima model, or None: the last by name,
        which is the newest of the ones published so far."""
        return next((name for name in sorted(_files("model_patches"), key=str.lower, reverse=True)
                     if all(word in name.lower() for word in ANIMA_CONTROL)), None)

    def _anima_adapter(self):
        # type: () -> Optional[Tuple[str, str]]
        """(the IP-Adapter file for Anima models, the folder of its picture reader), or None
        when either is not on disk. The adapter is told by what is in the file, not by its name."""
        try:
            import folder_paths
            folder_paths.folder_names_and_paths.setdefault(
                "ipadapter", ([os.path.join(folder_paths.models_dir, "ipadapter")], {".safetensors"}))
            places = [os.path.join(folder, ANIMA_READER) for folder in folder_paths.get_folder_paths("clip_vision")]
            places.append(os.path.join(folder_paths.models_dir, "siglip2", ANIMA_READER))
            reader = next((place for place in places if all(os.path.isfile(os.path.join(place, name))
                                                            for name in ("config.json", "model.safetensors"))), None)
            if reader is None:
                return None
            for name in sorted(_files("ipadapter"), key=str.lower):
                tensors = tensors_of(folder_paths.get_full_path("ipadapter", name) or "")
                if "blocks.0.adaln_ip.1.weight" in tensors and tensors.get("blocks.0.ip_k_proj.weight", {}).get("shape") == [2048, 768]:
                    return name, reader
        except Exception:
            pass
        return None

    def _anima_depth(self, name, kinds=("diffusion_models",)):
        # type: (Any, Tuple[str, ...]) -> int
        """How many blocks the Anima model `name` of those folders has; 0 when it cannot be read."""
        try:
            import folder_paths
            return depth_of(tensors_of(next(filter(None, (folder_paths.get_full_path(kind, name) for kind in kinds)), "")))
        except Exception:
            return 0

    def references(self, model=None):
        """What can be followed depends on the model the pictures are made with.

        An SD or SDXL checkpoint: a pose needs the DWPose node of comfyui_controlnet_aux and a
        ControlNet for poses; the one in the picture needs nothing, the model reads the
        reference itself (_like). A style apart from what is in the picture cannot be followed
        here, so it is not offered.
        An Anima model: a pose, by the outlines of the picture with Anima's own control patch
        (_posed_anima), and the one in the picture, with Anima's IP-Adapter (_like_anima). Both
        parts were made for Anima as it was published; a model with another number of blocks
        ignores them, so it is offered nothing.
        FLUX.2 Klein and Qwen-Image 2.1 read pictures themselves, as in Change (_reading).
        Any other model loaded in parts: nothing."""
        mappings = _node_mappings()
        if mappings is None:
            return []  # outside ComfyUI
        family = self.family(model if model else self.model())
        if family == "anima":
            if self._anima_depth(model if model else self.model()) != ANIMA_DEPTH:
                return []
            ways = []
            patch, adapter = self._anima_control(), self._anima_adapter()
            if patch:
                ways.append({"kind": "pose", "with": "the outlines of the picture, with %s" % patch})
            if adapter:
                ways.append({"kind": "character", "with": "Anima's IP-Adapter, %s" % adapter[0]})
            return ways
        if family in EDIT_FAMILIES:
            # Read whole, beside the drawing: there is no share of the steps to weigh.
            told = {"with": "the model's own reading of reference pictures", "weight": False, "words": LOOK_WORDS[1]}
            return [dict(told, kind=kind) for kind in LOOKS]
        if family == "krea2":
            ways = []
            pose, look = self._krea_lora("pose"), self._krea_lora("look")
            if pose and POSE_NODE in mappings:
                ways.append({"kind": "pose", "with": "DWPose with %s" % pose})
            if look:
                told = {"with": "the LoRA %s" % look, "weight": False, "words": LOOK_WORDS[1]}
                ways += [dict(told, kind=kind) for kind in LOOKS]
            return ways
        if family:
            return []
        ways = []
        pose = self._pose_model()
        if POSE_NODE in mappings and pose is not None:
            ways.append({"kind": "pose", "with": "DWPose with %s" % pose})
        ways.append({"kind": "character", "with": "the model's own attention, no extra model"})
        return ways

    def node_inputs(self, module, kind):
        import importlib

        try:
            node = getattr(importlib.import_module("comfy_extras." + module), kind)
            inputs = node.INPUT_TYPES()
            outputs = list(getattr(node, "RETURN_TYPES", None) or [])
        except Exception:
            return None
        return {"required": dict(inputs.get("required") or {}), "optional": dict(inputs.get("optional") or {}), "outputs": outputs}

    def detectors(self):
        """The detector files of ComfyUI: where the Impact Pack keeps them (the ultralytics
        folders, also those an extra_model_paths.yaml names), bbox and segm alike."""
        try:
            import folder_paths
        except Exception:
            return []
        found = []
        for kind in ("ultralytics_bbox", "ultralytics_segm", "ultralytics"):
            try:
                found.extend(path for path in (folder_paths.get_full_path(kind, name) for name in folder_paths.get_filename_list(kind)) if path)
            except Exception:
                continue  # that kind of folder is not known to this ComfyUI
        base = os.path.join(getattr(folder_paths, "models_dir", ""), "ultralytics")
        for part in ("", "bbox", "segm"):
            folder = os.path.join(base, part)
            if os.path.isdir(folder):
                found.extend(os.path.join(folder, name) for name in sorted(os.listdir(folder)) if os.path.isfile(os.path.join(folder, name)))
        seen, kept = set(), []
        for path in found:
            key = os.path.normcase(os.path.abspath(path))
            if key not in seen:
                seen.add(key)
                kept.append(path)
        return kept

    def progress(self):
        return self._part

    def steps(self):
        # Only while they say the same as progress(): work of another kind counts no steps here.
        step, total = self._steps
        return (step, total) if total and abs(self._part - step / float(total)) < 1e-6 else (0, 0)

    def interrupt(self):
        try:
            import nodes
            nodes.interrupt_processing()
        except Exception:
            pass

    # ------------------------------------------------------------ one pass at a time

    def _on_queue(self, work, stopped):
        # type: (Callable[[], Any], Callable[[], bool]) -> Any
        """Have work() run when its turn comes, and give back what it gives (_here)."""
        return self._here(work, stopped)

    @contextlib.contextmanager
    def _in_turn(self, stopped):
        # type: (Callable[[], bool]) -> Any
        """The turn of a pass, waited for; False when it was stopped before the turn came. What goes on
        meanwhile may take half an hour (words_in), and its own Cancel is not this one's."""
        while not self._turn.acquire(timeout=0.2):
            if stopped():
                yield False
                return
        try:
            yield True
        finally:
            self._turn.release()

    def _here(self, work, stopped):
        # type: (Callable[[], Any], Callable[[], bool]) -> Any
        """work() on the calling thread, after any pass running on another one. None when it was
        given up before its turn or told to stop while it ran, its error raised otherwise."""
        with self._in_turn(stopped) as mine:
            if not mine or stopped():
                return None
            import comfy.memory_management
            import comfy.model_management
            import comfy.system_memory
            import torch

            # What ComfyUI's executor does around a prompt and a node (execution.py): a stop
            # asked for an earlier pass is not this one's, models left unused are collected,
            # the node runs in inference mode, and dynamic VRAM's buffers are reset after it.
            comfy.model_management.interrupt_current_processing(False)
            comfy.model_management.cleanup_models_gc()
            stages.watch_loaders()
            self._part = 0.0  # what the pass before got to is not this one's
            self._let_go_of_changed()
            try:
                with commit.watched(comfy.system_memory, comfy.model_management.free_pins), torch.inference_mode():
                    try:
                        return work()
                    finally:
                        if comfy.memory_management.aimdo_enabled:
                            import comfy.model_prefetch
                            import comfy_aimdo.model_vbar

                            comfy.model_prefetch.cleanup_prefetch_queues()
                            comfy.model_management.reset_cast_buffers()
                            # Since ComfyUI 0.48 the executor, not reset_cast_buffers, marks
                            # dynamic models as no longer in use; marked in use, they would
                            # never be let go of when another model needs the memory.
                            for loaded in comfy.model_management.loaded_models():
                                pins = getattr(getattr(loaded, "model", None), "dynamic_pins", None)
                                if loaded is not None and loaded.is_dynamic() and pins and loaded.load_device in pins:
                                    pins[loaded.load_device]["active"] = False
                            comfy_aimdo.model_vbar.vbars_reset_watermark_limits()
                        if hasattr(comfy.model_management, "cleanup_ephemeral_models"):
                            comfy.model_management.cleanup_ephemeral_models()
            except BaseException as error:  # also ComfyUI's own "stop": it is no Exception
                if type(error).__name__ == "InterruptProcessingException":
                    return None
                if isinstance(error, Exception):
                    raise
                raise RuntimeError("%s: %s" % (type(error).__name__, error))

    TURN = 3.0  # the most seconds the end of a pass is waited for before its files are taken from it

    def let_go_of(self, paths):
        # type: (List[str]) -> bool
        """Whatever is kept that is a map of one of these files goes: a model with its text encoder and VAE, one mixed
        in, a ControlNet, an upscaler. Found by the weights themselves, not by names, which differ with each of them."""
        import comfy.model_management

        wanted = {read_files.place(path) for path in paths}
        mine = self._turn.acquire(timeout=self.TURN)
        try:
            for name, kept in list(vars(self).items()):
                if kept is not None and read_files.holds(kept, wanted, but=(self,)):
                    setattr(self, name, {} if isinstance(kept, dict) else None)
            kept = None  # the last one looked at is not to be held by this very look
            for more in (_UPSCALER, _IMAGESR, _PREPARED):
                if read_files.holds(more, wanted, but=(self,)):
                    more.clear()
            speaker = self._speaker
            if speaker is not None and any(path.startswith(os.path.join(read_files.place(speaker.folder), "")) for path in wanted):
                self._speaker = None
                speaker.close()
            speaker = None
            gc.collect()
            if mine:  # a pass going on has the card to itself
                comfy.model_management.cleanup_models_gc()
                comfy.model_management.reset_cast_buffers()
                comfy.model_management.soft_empty_cache()
        finally:
            if mine:
                self._turn.release()
        return mine

    def _let_go_of_changed(self):
        """Models are kept by their names: when the file of one is another by now, all that is kept goes and is
        read anew. Not for a LoRA, which is read each time."""
        if not read_files.changed():
            return
        import folder_paths

        loras = tuple(os.path.join(os.path.abspath(folder), "") for folder in folder_paths.get_folder_paths("loras"))
        others_now = read_files.changed(lambda path: not path.startswith(loras))
        if not others_now:
            return
        logging.info("[NyxDiffusion] Another file under the name of one in use, the models are read anew: %s", ", ".join(others_now))
        with self._lock:
            self._loaded = self._video = self._sound = self._mesh = None
        self._vae_loaded = self._net = self._patch = self._adapter = None
        self._let_go_of_seconds()
        _UPSCALER.clear()
        _PREPARED.clear()  # taken in by the VAE there was
        read_files.forget()

    # ------------------------------------------------------------ the parts of a pass
    # Everything below this line runs on ComfyUI's own thread, inside _on_queue.

    def _models(self, name):
        """(model, clip, vae) of a checkpoint. The one used last stays loaded, as the output of
        a loader node stays cached in a workflow."""
        import nodes

        with self._lock:
            loaded = self._loaded
        if loaded is not None and loaded[0] == name and self._parts_loaded is not None and self._parts_loaded != self.parts_chosen().get(name, {}):
            loaded = None  # another text encoder or VAE was chosen for it since
        if loaded is None or loaded[0] != name:
            self._parts_loaded = None
            self._check_file(name)
            self._loaded = None  # let go of the other one before this one is loaded
            self._video = None   # and of a video model: the two seldom fit on the card together
            self._sound = None
            self._mesh = None
            family = self.family(name)
            if family == OTHER:
                model, clip, vae = self._assembled_other(name)
            elif family:
                model, clip, vae = self._assembled(name, parts_of(family, self._header_of(name)), self.gguf())
            else:
                model, clip, vae = nodes.CheckpointLoaderSimple().load_checkpoint(name)[:3]
            loaded = (name, model, clip, vae)
            with self._lock:
                self._loaded = loaded
        self._checkpoint = name  # also when it was loaded already: by work done aside, or for an edit
        model, clip = loaded[1], self._skipped(loaded[2])
        if self._merge is not None and self._merge.get("a") == name:
            model, clip = self._merged(model, clip, self._merge)
        return model, clip, self._chosen_vae(name, loaded[1], loaded[3])

    @staticmethod
    def _unknown_formats(name):
        # type: (str) -> List[str]
        """The formats a quantized file says its layers are kept in and the core has no reader for;
        without this the core stops at the first such layer with the bare name of the format."""
        try:
            import folder_paths
            from comfy.quant_ops import QUANT_ALGOS

            path = folder_paths.get_full_path("checkpoints" if name in _files("checkpoints") else "diffusion_models", name)
            layers = json.loads(model_index.read_header(path or "").get("_quantization_metadata") or "{}").get("layers") or {}
            return sorted({str(one.get("format")) for one in layers.values() if one.get("format")} - set(QUANT_ALGOS))
        except Exception:
            return []

    def _check_file(self, name):
        # type: (str) -> None
        """Refuse a file that this engine cannot run as a model of pictures, before it is loaded:
        one kept in NF4, and FLUX.1's Fill, Canny, Depth and Redux (nyxdiffusion.flux1)."""
        header = self._header_of(name)
        if flux1.in_bits(header):
            raise RuntimeError("The model %s is stored as NF4 (bitsandbytes), which NyxDiffusion cannot read. Take the fp8 or the GGUF file of the same model." % name)
        strange = self._unknown_formats(name)
        if strange:
            raise RuntimeError("The model %s is stored as %s, which this ComfyUI cannot read. Take the fp8 or the GGUF file of the same model." % (name, ", ".join(strange)))
        tool = flux1.tool(name, header)
        if tool:
            raise RuntimeError("The model %s is %s: it works from a second picture, which NyxDiffusion cannot give it yet. Choose FLUX.1 dev, schnell or Krea dev." % (name, tool))

    def _let_go_of_seconds(self):
        """The models kept beside the drawing one (mixed in, gone on with, merged, an upscaler's):
        let go with it when another station takes the card."""
        self._mixed_with = self._switch_to = None
        self._merge_parts = {}
        _IMAGESR.clear()

    # ------------------------------------------------------------ the Video station

    def video_models(self):
        # type: () -> Dict[str, str]
        """The models of a video family (nyxdiffusion.video), as {name: family}, by the header of
        each file: the diffusion models, and the checkpoints of the families made from one."""
        return self._video_files()[0]

    def video_later(self):
        # type: () -> Dict[str, str]
        """The video models here that are not made with yet, as {name: what it is} (video.not_yet)."""
        return self._video_files()[1]

    def video_lines(self):
        # type: () -> Dict[str, str]
        wide = [name for name, family in self.video_models().items() if family == "wan_t2v"]
        return dict((name, video.line_of("wan_t2v", self._header_of(name))) for name in wide)

    def _video_files(self, waiting=False):
        # type: (bool) -> Tuple[Dict[str, str], Dict[str, str], Dict[str, Tuple[str, str]]]
        """({name: family}, {name: what it is} of those not made with, {name: (high, low)} of the
        models that are two files). The .gguf ones only once their loader is here; `waiting`: those alone."""
        try:
            import folder_paths
        except Exception:
            return {}, {}, {}
        from . import gguf_models

        places = [] if waiting else [(kind, name, folder_paths.get_full_path(kind, name)) for kind in ("diffusion_models", "checkpoints") for name in _files(kind)]
        if waiting or self.gguf().installed():
            places += [("diffusion_models", name, gguf_models.path_of(name)) for name in gguf_models.files()]
        halves, pairs = {}, {}  # type: Dict[str, List[str]], Dict[str, Tuple[str, str]]
        found, later = {}, {}  # type: Dict[str, str], Dict[str, str]
        for kind, name, path in places:
            try:
                header = tensors_of(path or "")
            except Exception:  # not a .safetensors file, or not one whose header can be read
                continue
            called = video.not_yet(name, header)
            if called:
                later.setdefault(name, called)
                continue
            half = video.half_family(name, header) if kind == "diffusion_models" else ""
            if half:
                halves.setdefault(half, []).append(name)
                continue
            family = video.family_of(name, header, checkpoint=kind == "checkpoints")
            if family and name not in found:
                found[name] = family
        for family, names in halves.items():
            whole, alone = video.paired(names)
            for name, files in whole.items():
                found[name], pairs[name] = family, files
            later.update((name, video.half_called(name)) for name in alone)
        return found, dict((name, called) for name, called in later.items() if name not in found), pairs

    def video_fast(self, family):
        # type: (str) -> str
        """The LoRA that makes a model of this family in few steps, "" when there is none. It is
        looked for among the LoRAs, then among the diffusion models, where it is often put
        beside the model it is for (ComfyUI's own LoRA loader does not look there). Both files'
        names for a pair."""
        return " + ".join(self._video_fast(family)[0])

    def _video_fast(self, family):
        # type: (str) -> Tuple[Tuple[str, ...], str]
        """(names, the kind of folder they are in) of the fast LoRA of a family: one, or the high
        and the low noise ones of a pair; ((), "") without one."""
        parts = video.FAMILIES[family]
        words = parts["fast"]
        if not words:
            return (), ""
        for kind in ("loras", "diffusion_models"):
            fit = [name for name in sorted(_files(kind), key=str.lower)
                   if name.lower().endswith(".safetensors") and all(word in os.path.basename(name).lower() for word in words)
                   and not any(word in os.path.basename(name).lower() for word in parts.get("fast_not", ()))]
            if parts.get("pair"):
                # Whole models with the LoRA in them have the same words in their names.
                pairs = video.paired(name for name in fit if video.half_of(name) and (kind == "loras" or self._is_lora(kind, name)))[0]
                if pairs:
                    return pairs[max(pairs, key=str.lower)], kind  # the latest version of several
            elif "high_noise" not in words:  # half of a pair is no LoRA for a model of one file
                fit = [name for name in fit if not video.half_of(name)]
            if fit and not parts.get("pair"):
                return (fit[0],), kind
        return (), ""

    @staticmethod
    def _is_lora(kind, name):
        # type: (str, str) -> bool
        """Whether a file is a LoRA rather than a model, by its header."""
        import folder_paths

        try:
            return any("lora_" in key for key in tensors_of(folder_paths.get_full_path(kind, name) or ""))
        except Exception:
            return False

    def _fast(self, model, family, number=0, own=None):
        """(the video model with its family's fast LoRA on it, the LoRA's name), whichever folder
        the LoRA lies in; as it was, and "", without one. `number`: which of a pair's two. One
        among the user's own (`own`, _FilmLoras) is put on there, at the weight given to it."""
        names, kind = self._video_fast(family)
        if not names:
            return model, ""
        name = names[number]
        if own is not None and kind == "loras" and own.holds(name, number):
            return model, name
        if kind == "loras":
            import nodes

            return nodes.LoraLoaderModelOnly().load_lora_model_only(model, name, video.FAMILIES[family].get("fast_weight", 1.0))[0], name
        import comfy.sd
        import comfy.utils
        import folder_paths

        weights = comfy.utils.load_torch_file(folder_paths.get_full_path(kind, name), safe_load=True)
        return comfy.sd.load_lora_for_models(model, None, weights, video.FAMILIES[family].get("fast_weight", 1.0), 0)[0], name

    # What a video model needs beside it: the word of its family (video.FAMILIES) that has the names
    # it goes by, the folder it is in, and what it is called to a person.
    VIDEO_PARTS = (("encoder", "text_encoders", "a text encoder"), ("encoder2", "text_encoders", "a second text encoder"),
                   ("audio_vae", "vae", "a VAE for its sound"), ("vae", "vae", "a VAE"),
                   ("latent_upscaler", "latent_upscale_models", "a latent upscaler"), ("clip_vision", "clip_vision", "a CLIP vision model"),
                   ("dev_lora", "loras", "a LoRA that lets it work in few steps,"), ("tracker", "checkpoints", "SAM 3.1, which finds people in the video,"))

    def _beside(self, name, family, word):
        # type: (str, str, str) -> str
        """The file of one of VIDEO_PARTS for a video model; an error that says what to put where
        without it, "" for a family that needs none."""
        words = video.FAMILIES[family].get(word)
        if not words or (word == "dev_lora" and not video.is_ltx_dev(name)):
            return ""
        kind, what = next((kind, what) for one, kind, what in self.VIDEO_PARTS if one == word)
        found = part_named(_files(kind), words)
        if found is None:
            raise RuntimeError("The video model %s needs %s named %s, in the %s folder." % (name, what, " or ".join(words), kind))
        return found

    def video_missing(self, name, picture=True):
        # type: (str, bool) -> str
        """What a video model lacks beside it, as a sentence; "" when all is here. `picture`: whether
        the film starts or ends on one, which Wan 2.1 needs its CLIP vision model for."""
        family = self.video_models().get(name)
        try:
            for word, _kind, _what in self.VIDEO_PARTS if family else ():
                if word != "clip_vision" or picture:
                    self._beside(name, family, word)
        except RuntimeError as error:
            return str(error)
        return ""

    def _video_models(self, name, family):
        """(model, text encoder, vae, audio vae or None) of a video model, loaded as ComfyUI's own
        workflow loads it. The one used last stays loaded; a picture model is let go of first."""
        import nodes

        with self._lock:
            loaded = self._video
        if loaded is None or loaded[0] != name:
            self._video = None
            self._loaded = None
            self._let_go_of_seconds()
            self._sound = None
            self._mesh = None
            parts = video.FAMILIES[family]
            files = dict((word, self._beside(name, family, word)) for word, _kind, _what in self.VIDEO_PARTS if word != "clip_vision")
            audio = nodes.VAELoader().load_vae(files["audio_vae"])[0] if files["audio_vae"] else None
            clip = None
            if family == "ltx23_full":
                from comfy_extras import nodes_lt_audio

                audio = nodes_lt_audio.LTXVAudioVAELoader.execute(name).result[0]
                clip = nodes_lt_audio.LTXAVTextEncoderLoader.execute(files["encoder"], name).result[0]
            if parts.get("checkpoint"):
                model, _clip, vae = nodes.CheckpointLoaderSimple().load_checkpoint(name)[:3]
            else:
                vae = nodes.VAELoader().load_vae(files["vae"])[0]
                if parts.get("pair"):
                    _found, later, pairs = self._video_files()
                    pair = pairs.get(name)
                    if pair is None:
                        raise RuntimeError(video.why_gone(name, later) or "The video model %s is not here any more." % name)
                    model = _Halves(pair, self.gguf())
                elif name.lower().endswith(".gguf"):
                    model = self.gguf().load(name)
                else:
                    model = nodes.UNETLoader().load_unet(name, "default")[0]
            if files["dev_lora"]:
                model = nodes.LoraLoaderModelOnly().load_lora_model_only(model, files["dev_lora"], self.LTX_DEV_LORA)[0]
            clip = clip or (nodes.DualCLIPLoader().load_clip(files["encoder"], files["encoder2"], parts["clip_type"], "default")[0] if files["encoder2"]
                            else nodes.CLIPLoader().load_clip(files["encoder"], parts["clip_type"], "default")[0])
            loaded = (name, model, clip, vae, audio)
            with self._lock:
                self._video = loaded
        return loaded[1:]

    def video_talk(self, family):
        # type: (str) -> str
        """The InfiniteTalk patch of a family that can speak, "" without it or a wav2vec2 audio
        encoder beside it."""
        parts = video.FAMILIES[family]
        if parts.get("sound_driven"):  # Wan S2V: the audio encoder alone
            return part_named(_files("audio_encoders"), parts["audio_encoder"]) or ""
        if not parts.get("talk"):
            return ""
        patch = part_named(_files("model_patches"), parts["talk"])
        heard = part_named(_files("audio_encoders"), parts["audio_encoder"])
        return patch if patch and heard else ""

    def video_talk_two(self, family):
        # type: (str) -> str
        """The InfiniteTalk multi patch of a family that can speak (two people, a voice each),
        "" without it or a wav2vec2 audio encoder beside it."""
        parts = video.FAMILIES[family]
        if not parts.get("talk_two"):
            return ""
        patch = part_named(_files("model_patches"), parts["talk_two"])
        heard = part_named(_files("audio_encoders"), parts["audio_encoder"])
        return patch if patch and heard else ""

    def _clip_vision_of(self, name, parts, needed=True):
        """The CLIP vision model of a family (kept loaded); None when there is none and it is not
        needed, else an error that says what to put where."""
        import nodes

        seen = getattr(self, "_clip_vision", None)
        found = part_named(_files("clip_vision"), parts["clip_vision"])
        if found is None:
            if not needed:
                return None
            raise RuntimeError("The video model %s needs a CLIP vision model named %s, in the clip_vision folder." % (name, " or ".join(parts["clip_vision"])))
        if seen is None or seen[0] != found:
            seen = (found, nodes.CLIPVisionLoader().load_clip(found)[0])
            self._clip_vision = seen
        return seen[1]

    def _told_plainly(self, work):
        # type: (Callable[[], Any]) -> Any
        """work(), a film being made: memory that ran out is said in plain words."""
        try:
            return work()
        except Exception as error:  # noqa: BLE001 - only running out of memory is taken
            if "hostbuf" in str(error):
                # The core's reader of model files: Windows had no memory left to give (its error 1450).
                # What it holds may be half read: the next film loads it anew.
                self._video = None
                raise RuntimeError("Not enough RAM to load the model. Close other programs, then try again.") from error
            if not _out_of_memory(error):
                raise
            # Never made smaller by itself: another film than asked would come of it.
            raise RuntimeError("The graphics card ran out of memory. Try a smaller resolution or a shorter video.") from error

    # What reads the frames of a film that is followed (video.FOLLOWED), of those here.
    FOLLOW_NODES = {"pose": "DWPreprocessor", "depth": "DepthAnythingV2Preprocessor", "lines": "LineartStandardPreprocessor"}
    FOLLOW_BATCH = 8  # frames read at once: between two such the job can be cancelled

    def film_follows(self):
        mappings = _node_mappings() or {}
        return [way for way in video.FOLLOWED if way not in self.FOLLOW_NODES or self.FOLLOW_NODES[way] in mappings]

    def _followed(self, request, path):
        """(what the film at `path` gives Wan VACE to follow, frame by frame, at the rate and the size of
        the request; in how many of them nobody was seen). A pose is black where there is nobody."""
        import comfy.model_management
        import numpy as np
        import torch

        size = (int(request["width"]), int(request["height"]))
        pictures = video.frames_at(path, float(request["fps"]), int(request["frames"]), size)
        if not pictures:
            raise RuntimeError("The video to follow has no frames.")
        frames = torch.from_numpy(np.stack([np.asarray(one) for one in pictures]).astype(np.float32) / 255.0)
        del pictures
        way = request["follow"]
        if way not in self.FOLLOW_NODES:
            return frames, 0
        node = (_node_mappings() or {}).get(self.FOLLOW_NODES[way])
        if node is None:
            raise RuntimeError("This way of following a video is not available here.")
        given = self._preprocessor_inputs(node, min(size))

        def read(some, **more):
            made = getattr(node(), node.FUNCTION)(**dict(given, image=some, **more))
            result = (made.get("result") if isinstance(made, dict) else getattr(made, "result", made))[0][..., :3].float().cpu()
            if result.shape[1:3] != some.shape[1:3]:
                result = torch.nn.functional.interpolate(result.movedim(-1, 1), some.shape[1:3], mode="bilinear").movedim(1, -1)
            found = pose_frames(made) or [] if way == "pose" else []
            return result, [seen_clearly([one]) or hand_seen([one]) for one in found]

        unseen = 0
        for start in range(0, len(frames), self.FOLLOW_BATCH):
            comfy.model_management.throw_exception_if_processing_interrupted()
            some = frames[start:start + self.FOLLOW_BATCH].clone()
            made, seen = read(some)
            if way == "pose":
                for at in [at for at in range(len(some)) if at >= len(seen) or not seen[at]]:
                    # The finder of people was taught on photographs: the whole frame for a drawn figure.
                    whole, again = read(some[at:at + 1], bbox_detector="None")
                    made[at] = whole[0] if again and again[0] else 0.0
                    unseen += 0 if again and again[0] else 1
            # VACE learned outlines as dark lines on white; the preprocessor draws them light on black.
            frames[start:start + self.FOLLOW_BATCH] = 1.0 - made if way == "lines" else made
        if unseen == len(frames):
            raise RuntimeError("Nobody was detected in the video to follow. Choose a video with a fully visible person, or follow its depth or outlines.")
        comfy.model_management.soft_empty_cache()
        return frames, unseen

    def make_video(self, request, first, last, path, stopped, motion=None, voice=None, reference=None):
        # type: (Dict[str, Any], Any, Any, str, Callable[[], bool], Optional[str], Optional[str], Any) -> Optional[Dict[str, Any]]
        """One film of a request (nyxdiffusion.video.clean), written to `path` as an .mp4 with its
        sound: what ComfyUI's own workflow for the family does. `first` and `last` are pictures
        (PIL) to start and end on, or None. request["loras"]: the user's own, [(name, weight)]. Gives
        {"cover": the first frame (PIL), "lora": the fast LoRA used or "", "loras": what was put on
        (video.loras_told)}; None when it was stopped."""
        def work():
            if video.FAMILIES[request["family"]]["graph"] == "wan_animate2":
                return self._animated_video(request, first, motion, path)
            if video.FAMILIES[request["family"]]["graph"] == "scail2":
                return self._scail_video(request, first, motion, path)
            if video.FAMILIES[request["family"]]["graph"] == "wan_s2v":
                return self._sound_video(request, first, voice, path)
            if voice:
                return self._talking_video(request, first, voice, path)
            if video.FAMILIES[request["family"]]["graph"] == "ltx25":
                import comfy.system_memory

                parts = video.FAMILIES[request["family"]]
                usual = parts["defaults"]
                more = commit.frames_of(request, (usual["width"], usual["height"], video.frames_for(request["family"], usual["seconds"])))
                commit.enough(parts["commit"] * commit.GB + more)
                with commit.watched(comfy.system_memory, more=more):  # the usual is watched already (_here)
                    return self._ltx_video(request, first, last, path)
            return self._made_video(request, first, last, path, motion, reference)

        return self._on_queue(lambda: self._told_plainly(work), stopped)

    # Wan Animate makes its film in pieces of this many frames, each going on from the last frame
    # of the one before (ComfyUI's blueprint makes one piece of 81).
    ANIMATE_PIECE = 81

    def _animated_video(self, request, first, motion, path):
        """A character (`first`) moved as the people of the film at `motion` move: ComfyUI's
        blueprint "Motion Transfer (Wan Animate 2 Distilled)", piece after piece, each going on
        from the last frame of the one before. The film keeps the motion film's sound."""
        import comfy.model_management
        import comfy.samplers
        import comfy.utils
        import nodes
        import numpy as np
        import torch
        from comfy_api.latest import InputImpl
        from comfy_extras import nodes_custom_sampler, nodes_model_advanced, nodes_wan

        def out(made):
            return getattr(made, "result", made)

        family = request["family"]
        parts = video.FAMILIES[family]
        width, height, total = int(request["width"]), int(request["height"]), int(request["frames"])
        # Of the motion film only what is followed is read, a second over: a long one fills the memory.
        source = InputImpl.VideoFromFile(motion, duration=total / float(request["fps"]) + 1)
        followed = min(source.get_frame_count(), total + int(math.ceil(float(request["fps"]))))
        commit.enough(commit.pictures(*source.get_dimensions(), followed) + 2 * commit.pictures(width, height, total))
        model, clip, vae, _audio = self._video_models(request["model"], family)
        own = _FilmLoras(request, False)
        model = own.put(model)
        vision = self._clip_vision_of(request["model"], parts)
        source = source.get_components()
        poses, sound = source.images, source.audio
        character = torch.from_numpy(np.asarray(first.convert("RGB"), dtype=np.float32) / 255.0)[None, ...] if first is not None else None
        if character is not None:
            character = comfy.utils.common_upscale(character.movedim(-1, 1), width, height, "area", "center").movedim(1, -1)
        sized = comfy.utils.common_upscale(poses[:1].movedim(-1, 1), width, height, "area", "center").movedim(1, -1)
        seeing = nodes.CLIPVisionEncode().encode(vision, character, "none")[0] if character is not None else None
        seeing_pose = nodes.CLIPVisionEncode().encode(vision, sized, "none")[0]
        encode = nodes.CLIPTextEncode()
        positive = encode.encode(clip, request["prompt"])[0]
        negative = encode.encode(clip, parts["negative"])[0]
        pose_words = encode.encode(clip, "")[0]
        model = nodes_model_advanced.ModelSamplingSD3().patch(model, parts["shift"])[0]
        model = out(nodes_wan.WanAnimate2Cache.execute(model, "gpu", "int8"))[0]
        sampler = comfy.samplers.sampler_object(parts["sampler"])
        sigmas = comfy.samplers.calculate_sigmas(model.get_model_object("model_sampling"), parts["scheduler"], request["steps"]).cpu()
        pieces = []
        made_frames = 0
        offset = 0
        before = None
        number = 0
        pieces_count = max(1, -(-(total - 1) // (self.ANIMATE_PIECE - 1)))
        self._part = 0.0
        try:
            while made_frames < total:
                comfy.model_management.throw_exception_if_processing_interrupted()
                left = total - made_frames + (1 if before is not None else 0)
                length = min(self.ANIMATE_PIECE, max(5, ((left - 1 + 3) // 4) * 4 + 1))
                conds = out(nodes_wan.WanAnimate2ToVideo.execute(
                    positive, negative, vae, width, height, length, 1, offset, reference_image=character, pose_video=poses,
                    clip_vision_output=seeing, positive_pose=pose_words, clip_vision_output_pose=seeing_pose, continue_motion=before))
                piece_positive, piece_negative, latent, trim_latent, trim_image, offset = conds[:6]
                guider = comfy.samplers.CFGGuider(model)
                guider.set_conds(piece_positive, piece_negative)
                guider.set_cfg(parts["cfg"])
                samples = latent["samples"]
                noise = nodes_custom_sampler.Noise_RandomNoise(seed_after(request["seed"], number)).generate_noise({"samples": samples})
                steps = max(1, sigmas.shape[-1] - 1)

                def step(at, *_):
                    comfy.model_management.throw_exception_if_processing_interrupted()
                    self._part = min(1.0, (number + (at + 1) / float(steps)) / float(pieces_count))

                made = guider.sample(noise, samples, sampler, sigmas, callback=step, disable_pbar=True, seed=seed_after(request["seed"], number))
                made = made.to(comfy.model_management.intermediate_device())[:, :, int(trim_latent):]
                frames = nodes.VAEDecode().decode(vae, {"samples": made})[0]
                if frames.dim() == 5:
                    frames = frames.reshape(-1, *frames.shape[-3:])
                if before is not None:
                    frames = frames[max(1, int(trim_image)):]
                frames = frames[:total - made_frames]
                pieces.append(frames)
                made_frames += int(frames.shape[0])
                before = frames
                number += 1
                if offset >= int(poses.shape[0]):
                    break
        finally:
            self._part = 0.0
        return self._moved_film(request, torch.cat(pieces, dim=0), sound, path, "", own)

    @staticmethod
    def _moved_film(request, frames, sound, path, lora, own):
        """The film of a character moved as another film: its frames with that film's sound, as long as they are."""
        from comfy_extras import nodes_video
        from PIL import Image

        if sound is not None:
            sound = dict(sound, waveform=sound["waveform"][..., :int(round(sound["sample_rate"] * frames.shape[0] / float(request["fps"])))])
        film = nodes_video.CreateVideo.execute(frames, float(request["fps"]), audio=sound)
        getattr(film, "result", film)[0].save_to(path)
        cover = Image.fromarray((frames[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        return {"cover": cover, "lora": lora, "loras": own.told(), "frames": int(frames.shape[0]), "sound": sound is not None}

    # SCAIL-2 makes its film in pieces of so many frames that share so many, as it was taught.
    SCAIL_PIECE = 81
    SCAIL_SHARED = 5
    # Who is looked for, in this order, when nobody says it: a drawn figure or an animal is no "human".
    SCAIL_WHO = ("human", "character", "animal")
    SCAIL_MOST = 4  # figures followed at once

    def _scail_masks(self, request, poses, picture):
        """(the coloured mask of the film's frames, that of the picture) SCAIL-2 is told by who is who:
        SAM 3.1 finds the figures in both. As many of the film are taken as the picture has, one by
        its size and several from left to right; the others stay as they are."""
        import nodes
        from comfy_extras import nodes_sam3, nodes_scail

        model, clip = nodes.CheckpointLoaderSimple().load_checkpoint(self._beside(request["model"], request["family"], "tracker"))[:2]

        def found(images, words):
            for word in words:
                track = nodes_sam3.SAM3_VideoTrack.execute(images, model, conditioning=nodes.CLIPTextEncode().encode(clip, word)[0], detection_threshold=0.5, max_objects=self.SCAIL_MOST)
                track = getattr(track, "result", track)[0]
                count = 0 if track.get("packed_masks") is None else int(track["packed_masks"].shape[1])
                if count:
                    return track, count
            return None, 0

        seen, here = found(picture, self.SCAIL_WHO)
        if not here:
            raise RuntimeError("No figure was found in the picture. Choose one where the character is seen clearly.")
        film, there = found(poses, (request["who"],) if request.get("who") else self.SCAIL_WHO)
        if not there:
            raise RuntimeError("Nobody was found in the video by the words \"%s\"." % request["who"] if request.get("who") else
                               "Nobody was found in the video to copy the motion from. Say in words who it is.")
        used = min(here, there)
        made = nodes_scail.SCAIL2ColoredMask.execute(film, ",".join(str(at) for at in range(used)), "left_to_right" if used > 1 else "area", bool(request.get("replace")), ref_track_data=seen)
        of_film, of_picture = getattr(made, "result", made)[:2]
        return of_film, self._whole_figures(of_picture) if request.get("replace") else of_picture

    @staticmethod
    def _whole_figures(mask):
        """The coloured mask of a picture with its holes closed: the core cuts the figure out by it, and
        what SAM missed of a dark cape goes into the film as black spots. Black is where nobody is."""
        import numpy as np
        import torch
        from scipy import ndimage

        made = mask.cpu().numpy().copy()
        reach = max(1, round(min(made.shape[1:3]) * 0.02))
        near = np.hypot(*np.ogrid[-reach:reach + 1, -reach:reach + 1]) <= reach
        for one in made:
            taken = one.max(axis=-1) > 0.1
            for colour in np.unique(one[taken], axis=0):
                figure = np.pad((one == colour).all(axis=-1), reach)
                whole = ndimage.binary_fill_holes(ndimage.binary_closing(figure, near))[reach:-reach, reach:-reach]
                one[whole & ~taken] = colour
                taken |= whole
        return torch.from_numpy(made).to(mask)

    def _scail_video(self, request, first, motion, path):
        """The character of a picture moved as somebody in the film at `motion` moves, or put into it in
        their place (request["replace"]): ComfyUI's template for SCAIL-2, piece after piece, each going on
        from the last 5 frames of the one before. The film keeps the sound of the one it follows."""
        import comfy.model_management
        import comfy.samplers
        import comfy.utils
        import nodes
        import numpy as np
        import torch
        from comfy_api.latest import InputImpl
        from comfy_extras import nodes_custom_sampler, nodes_model_advanced, nodes_scail

        def out(made):
            return getattr(made, "result", made)

        family = request["family"]
        parts = video.sampling_of(request, False)
        width, height, total = int(request["width"]), int(request["height"]), int(request["frames"])
        source = InputImpl.VideoFromFile(motion, duration=total / float(request["fps"]) + 1)
        followed = min(source.get_frame_count(), total + int(math.ceil(float(request["fps"]))))
        # The film as it is, then the same at the new size, its mask and what is made of it.
        commit.enough(commit.pictures(*source.get_dimensions(), followed) + 4 * commit.pictures(width, height, total))
        own = _FilmLoras(request, False)
        source = source.get_components()
        sound = source.audio
        poses = source.images[:total]
        poses = torch.cat([comfy.utils.common_upscale(poses[at:at + 16, ..., :3].movedim(-1, 1), width, height, "area", "center").movedim(1, -1) for at in range(0, len(poses), 16)])
        del source
        picture = torch.from_numpy(np.asarray(first.convert("RGB"), dtype=np.float32) / 255.0)[None, ...]
        film_mask, picture_mask = self._scail_masks(request, poses, picture)
        model, clip, vae, _audio = self._video_models(request["model"], family)
        # Its makers' LoRA for cleaner films: one the user put on themself keeps their weight.
        always = part_named(_files("loras"), parts["always_lora"]) or ""
        if own.holds(always, 0):
            always = ""
        if always:
            model = nodes.LoraLoaderModelOnly().load_lora_model_only(model, always, 1.0)[0]
        lora = ""
        if request.get("fast"):
            model, lora = self._fast(model, family, own=own)
        model = own.put(model)
        seeing = nodes.CLIPVisionEncode().encode(self._clip_vision_of(request["model"], parts), picture, "none")[0]
        encode = nodes.CLIPTextEncode()
        positive, negative = encode.encode(clip, request["prompt"])[0], encode.encode(clip, parts["negative"])[0]
        # As in the template, the steps are laid out before the shift is set: with the model's own, 8.
        sigmas = comfy.samplers.calculate_sigmas(model.get_model_object("model_sampling"), parts["scheduler"], request["steps"]).cpu()
        model = nodes_model_advanced.ModelSamplingSD3().patch(model, parts["shift"])[0]
        sampler = comfy.samplers.sampler_object(parts["sampler"])
        lengths = video.pieces_of(total, self.SCAIL_PIECE, self.SCAIL_SHARED)
        count = len(lengths)
        steps = max(1, sigmas.shape[-1] - 1)
        pieces, made_frames, before = [], 0, None
        self._part = 0.0
        try:
            for number, length in enumerate(lengths):
                comfy.model_management.throw_exception_if_processing_interrupted()
                piece_positive, piece_negative, latent = out(nodes_scail.WanSCAILToVideo.execute(
                    positive, negative, vae, width, height, length, 1, 1.0, 0.0, 1.0, made_frames, self.SCAIL_SHARED, replacement_mode=bool(request.get("replace")),
                    reference_image=picture, clip_vision_output=seeing, pose_video=poses, pose_video_mask=film_mask, reference_image_mask=picture_mask, previous_frames=before))[:3]
                guider = comfy.samplers.CFGGuider(model)
                guider.set_conds(piece_positive, piece_negative)
                guider.set_cfg(parts["cfg"])
                seed = seed_after(request["seed"], number)
                noise = nodes_custom_sampler.Noise_RandomNoise(seed).generate_noise({"samples": latent["samples"]})

                def step(at, *_):
                    comfy.model_management.throw_exception_if_processing_interrupted()
                    self._part = min(1.0, (number + (at + 1) / float(steps)) / float(count))

                made = guider.sample(noise, latent["samples"], sampler, sigmas, denoise_mask=latent.get("noise_mask"), callback=step, disable_pbar=True, seed=seed)
                frames = nodes.VAEDecode().decode(vae, {"samples": made.to(comfy.model_management.intermediate_device())})[0]
                frames = frames.reshape(-1, *frames.shape[-3:])
                if before is not None:
                    frames = frames[self.SCAIL_SHARED:]
                pieces.append(frames)
                made_frames += int(frames.shape[0])
                before = torch.cat([before, frames])[-self.SCAIL_SHARED:] if before is not None else frames[-self.SCAIL_SHARED:]
        finally:
            self._part = 0.0
        return dict(self._moved_film(request, torch.cat(pieces, dim=0), sound, path, lora, own), **({"helper_lora": always} if always else {}))

    def _talking_video(self, request, first, voice, path):
        """A picture that speaks or sings a voice: ComfyUI's template "video_wan2_1_infinitetalk"
        (single speaker), piece after piece of 81 frames, each going on from the last 9 frames of
        the film so far, as the template's "Video Extend" groups do. The voice is the film's sound.
        `voice` may be two files: two people speak, the first on request["first_side"] of the
        picture and then the second on the other (InfiniteTalk multi's "two_speakers", a mask of
        each half); the film's sound is the one voice after the other."""
        import comfy.model_management
        import comfy.samplers
        import comfy.utils
        import nodes
        import numpy as np
        import torch
        from comfy_extras import nodes_audio_encoder, nodes_custom_sampler, nodes_model_patch, nodes_video, nodes_wan

        def out(made):
            return getattr(made, "result", made)

        family = request["family"]
        parts = video.FAMILIES[family]
        if request.get("fast") and parts.get("fast_sampling"):
            parts = dict(parts, **parts["fast_sampling"])
        model, clip, vae, _audio = self._video_models(request["model"], family)
        own = _FilmLoras(request, False)
        model, lora = self._fast(model, family, own=own) if request.get("fast") else (model, "")
        model = own.put(model)
        voices = list(voice) if isinstance(voice, (list, tuple)) else [voice]
        patch_name = self.video_talk_two(family) if len(voices) > 1 else self.video_talk(family)
        if not patch_name and len(voices) > 1:
            raise RuntimeError("There is no model here to make two people speak: put InfiniteTalk multi (wan2.1_infiniteTalk_multi) in the "
                               "model_patches folder and a wav2vec2 audio encoder in audio_encoders.")
        if not patch_name:
            raise RuntimeError("No model is installed to make a video speak: put InfiniteTalk "
                               "(wan2.1_infiniteTalk_single) in the model_patches folder and a wav2vec2 audio encoder "
                               "in audio_encoders.")
        cached = getattr(self, "_talk", None)
        if cached is None or cached[0] != patch_name:
            heard_name = part_named(_files("audio_encoders"), parts["audio_encoder"])
            cached = (patch_name, nodes_model_patch.ModelPatchLoader().load_model_patch(patch_name)[0],
                      out(nodes_audio_encoder.AudioEncoderLoader.execute(heard_name))[0])
            self._talk = cached
        patch, hearing = cached[1], cached[2]
        sounds = [self._heard(one) for one in voices]
        encoded = [out(nodes_audio_encoder.AudioEncoderEncode.execute(hearing, one))[0] for one in sounds]
        sound = joined_sounds(sounds)
        width, height, total = int(request["width"]), int(request["height"]), int(request["frames"])
        mode = {"mode": "single_speaker"}
        if len(encoded) > 1:
            left = torch.zeros((1, height, width))
            left[:, :, :width // 2] = 1.0
            right = 1.0 - left
            first_mask, second_mask = (right, left) if request.get("first_side") == "right" else (left, right)
            mode = {"mode": "two_speakers", "audio_encoder_output_2": encoded[1], "mask_1": first_mask, "mask_2": second_mask}
        start = torch.from_numpy(np.asarray(first.convert("RGB"), dtype=np.float32) / 255.0)[None, ...]
        encode = nodes.CLIPTextEncode()
        positive = encode.encode(clip, request["prompt"])[0]
        negative = encode.encode(clip, parts["negative"])[0]
        sampler = comfy.samplers.sampler_object(parts["sampler"])
        made = None
        number = 0
        pieces_count = max(1, -(-(total - 1) // (self.TALK_PIECE - self.TALK_CONTEXT - 1)))
        self._part = 0.0
        try:
            while made is None or made.shape[0] < total:
                comfy.model_management.throw_exception_if_processing_interrupted()
                talking, piece_positive, piece_negative, latent, trim = out(nodes_wan.WanInfiniteTalkToVideo.execute(
                    mode, model, patch, positive, negative, vae, width, height, self.TALK_PIECE, encoded[0],
                    self.TALK_CONTEXT, start_image=start, previous_frames=made, audio_scale=1.0))[:5]
                guider = comfy.samplers.CFGGuider(talking)
                guider.set_conds(piece_positive, piece_negative)
                guider.set_cfg(parts["cfg"])
                sigmas = comfy.samplers.calculate_sigmas(talking.get_model_object("model_sampling"), parts["scheduler"], request["steps"]).cpu()
                samples = latent["samples"]
                noise = nodes_custom_sampler.Noise_RandomNoise(seed_after(request["seed"], number)).generate_noise({"samples": samples})
                steps = max(1, sigmas.shape[-1] - 1)

                def step(at, *_):
                    comfy.model_management.throw_exception_if_processing_interrupted()
                    self._part = min(1.0, (number + (at + 1) / float(steps)) / float(pieces_count))

                sampled = guider.sample(noise, samples, sampler, sigmas, callback=step, disable_pbar=True, seed=seed_after(request["seed"], number))
                frames = nodes.VAEDecode().decode(vae, {"samples": sampled.to(comfy.model_management.intermediate_device())})[0]
                if frames.dim() == 5:
                    frames = frames.reshape(-1, *frames.shape[-3:])
                frames = frames[int(trim):]
                made = frames if made is None else torch.cat([made, frames], dim=0)
                number += 1
        finally:
            self._part = 0.0
        frames = made[:total]
        sound = dict(sound, waveform=sound["waveform"][..., :int(round(sound["sample_rate"] * frames.shape[0] / float(request["fps"])))])
        out(nodes_video.CreateVideo.execute(frames, float(request["fps"]), audio=sound))[0].save_to(path)
        from PIL import Image

        cover = Image.fromarray((frames[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        return {"cover": cover, "lora": lora, "loras": own.told(), "frames": int(frames.shape[0]), "sound": True}

    # Wan S2V makes a film in pieces of this many frames, each going on from the film so far
    # (ComfyUI's template: "Chunk Length" 77).
    S2V_PIECE = 77

    def _heard(self, one):
        """The sound of a sound or of a film as ComfyUI takes one, a second longer than the
        longest film there is to be made of it."""
        import torch

        wave, rate = audio.sound_in(one, video.SECONDS[1] + 1)
        return {"waveform": torch.from_numpy(wave).unsqueeze(0), "sample_rate": rate}

    def _sound_video(self, request, first, voice, path):
        """A picture moved by a voice with Wan 2.2 S2V: ComfyUI's template "video_wan2_2_14B_s2v",
        piece after piece of S2V_PIECE frames (WanSoundImageToVideo, then
        WanSoundImageToVideoExtend on the film so far), decoded as the template does (the first
        latent frame put before the rest, the first 3 frames dropped). The voice is the film's sound."""
        import comfy.model_management
        import comfy.samplers
        import nodes
        import numpy as np
        import torch
        from comfy_extras import nodes_audio_encoder, nodes_custom_sampler, nodes_model_advanced, nodes_video, nodes_wan

        def out(made):
            return getattr(made, "result", made)

        family = request["family"]
        parts = video.FAMILIES[family]
        if request.get("fast") and parts.get("fast_sampling"):
            parts = dict(parts, **parts["fast_sampling"])
        if not voice:
            raise RuntimeError("Wan S2V animates the picture to match a voice: choose a voice.")
        heard_name = self.video_talk(family)
        if not heard_name:
            raise RuntimeError("Wan S2V needs the audio encoder wav2vec2_large_english in the audio_encoders folder.")
        model, clip, vae, _audio = self._video_models(request["model"], family)
        own = _FilmLoras(request, False)
        model, lora = self._fast(model, family, own=own) if request.get("fast") else (model, "")
        model = own.put(model)
        model = nodes_model_advanced.ModelSamplingSD3().patch(model, parts["shift"])[0]
        cached = getattr(self, "_talk", None)
        if cached is None or cached[0] != "s2v:" + heard_name:
            cached = ("s2v:" + heard_name, None, out(nodes_audio_encoder.AudioEncoderLoader.execute(heard_name))[0])
            self._talk = cached
        sound = joined_sounds([self._heard(voice)])
        encoded = out(nodes_audio_encoder.AudioEncoderEncode.execute(cached[2], sound))[0]
        width, height, total = int(request["width"]), int(request["height"]), int(request["frames"])
        start = torch.from_numpy(np.asarray(first.convert("RGB"), dtype=np.float32) / 255.0)[None, ...] if first is not None else None
        encode = nodes.CLIPTextEncode()
        positive = encode.encode(clip, request["prompt"])[0]
        negative = encode.encode(clip, parts["negative"])[0]
        sampler = comfy.samplers.sampler_object(parts["sampler"])
        sigmas = comfy.samplers.calculate_sigmas(model.get_model_object("model_sampling"), parts["scheduler"], request["steps"]).cpu()
        pieces_count = s2v_pieces(total, self.S2V_PIECE)
        latent = None
        self._part = 0.0
        try:
            for number in range(pieces_count):
                comfy.model_management.throw_exception_if_processing_interrupted()
                if latent is None:
                    made = nodes_wan.WanSoundImageToVideo.execute(positive, negative, vae, width, height, self.S2V_PIECE, 1,
                                                                  ref_image=start, audio_encoder_output=encoded)
                else:
                    made = nodes_wan.WanSoundImageToVideoExtend.execute(positive, negative, vae, self.S2V_PIECE, {"samples": latent},
                                                                        ref_image=start, audio_encoder_output=encoded)
                piece_positive, piece_negative, empty = out(made)[:3]
                guider = comfy.samplers.CFGGuider(model)
                guider.set_conds(piece_positive, piece_negative)
                guider.set_cfg(parts["cfg"])
                samples = empty["samples"]
                noise = nodes_custom_sampler.Noise_RandomNoise(seed_after(request["seed"], number)).generate_noise({"samples": samples})
                steps = max(1, sigmas.shape[-1] - 1)

                def step(at, *_):
                    comfy.model_management.throw_exception_if_processing_interrupted()
                    self._part = min(1.0, (number + (at + 1) / float(steps)) / float(pieces_count))

                sampled = guider.sample(noise, samples, sampler, sigmas, callback=step, disable_pbar=True, seed=seed_after(request["seed"], number))
                sampled = sampled.to(comfy.model_management.intermediate_device())
                latent = sampled if latent is None else torch.cat([latent, sampled], dim=2)
        finally:
            self._part = 0.0
        frames = nodes.VAEDecode().decode(vae, {"samples": torch.cat([latent[:, :, :1], latent], dim=2)})[0]
        if frames.dim() == 5:
            frames = frames.reshape(-1, *frames.shape[-3:])
        frames = frames[3:][:total]
        sound = dict(sound, waveform=sound["waveform"][..., :int(round(sound["sample_rate"] * frames.shape[0] / float(request["fps"])))])
        out(nodes_video.CreateVideo.execute(frames, float(request["fps"]), audio=sound))[0].save_to(path)
        from PIL import Image

        cover = Image.fromarray((frames[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        return {"cover": cover, "lora": lora, "loras": own.told(), "frames": int(frames.shape[0]), "sound": True}

    @staticmethod
    def _reference_on_white(picture, width, height):
        """A reference picture whole in the frame of a film, white beside it, as Wan VACE was taught on; None without one."""
        if picture is None:
            return None
        import numpy as np
        import torch
        from PIL import Image, ImageOps

        fitted = ImageOps.contain(picture.convert("RGB"), (int(width), int(height)), Image.LANCZOS)
        whole = Image.new("RGB", (int(width), int(height)), (255, 255, 255))
        whole.paste(fitted, ((whole.width - fitted.width) // 2, (whole.height - fitted.height) // 2))
        return torch.from_numpy(np.asarray(whole, dtype=np.float32) / 255.0)[None, ...]

    # InfiniteTalk makes a film in pieces of this many frames, each going on from the last
    # TALK_CONTEXT frames of the film so far (ComfyUI's template: 81 and 9).
    TALK_PIECE = 81
    TALK_CONTEXT = 9

    def _made_video(self, request, first, last, path, motion=None, reference=None):
        import comfy.model_management
        import comfy.sample
        import comfy.samplers
        import nodes
        import torch
        from comfy_extras import nodes_audio, nodes_custom_sampler, nodes_video

        family = request["family"]
        parts = video.sampling_of(request, last is not None)
        if parts.get("kind"):  # what the file says of itself, and over it what a fast LoRA wants
            said = video.file_sampling(request["model"], self._header_of(request["model"]))
            parts = dict(parts, **dict(said, **((parts.get("fast_sampling") or {}) if request.get("fast") else {})))
        own = _FilmLoras(request, bool(parts.get("pair")))  # one that is gone is told before the models are read
        followed, unseen = self._followed(request, motion) if request.get("follow") else (None, 0)
        whole, clip, vae, audio_vae = self._video_models(request["model"], family)
        lora = self.video_fast(family) if request.get("fast") else ""
        trim = 0  # the latents of a reference, before those of the film

        def tensor(picture):
            if picture is None:
                return None
            import numpy as np

            array = np.asarray(picture.convert("RGB"), dtype=np.float32) / 255.0
            return torch.from_numpy(array)[None, ...]

        def out(made):
            return getattr(made, "result", made)

        width, height, length = request["width"], request["height"], request["frames"]
        graph = parts["graph"]
        negative = None
        if graph == "minimax_h3":
            from comfy_extras import nodes_minimax_h3

            positive, latent = out(nodes_minimax_h3.MiniMaxH3ImageToVideo.execute(
                clip, vae, request["prompt"], width, height, length, first_frame=tensor(first), last_frame=tensor(last)))[:2]
        else:
            encode = nodes.CLIPTextEncode()
            positive = encode.encode(clip, request["prompt"])[0]
            negative = encode.encode(clip, parts.get("negative") or "")[0]
            if graph == "wan":
                from comfy_extras import nodes_hunyuan

                latent = out(nodes_hunyuan.EmptyHunyuanLatentVideo.execute(width, height, length, 1))[0]
            elif graph == "wan_i2v":
                from comfy_extras import nodes_wan

                vision = self._clip_vision_of(request["model"], parts, needed=first is not None)
                seen = nodes.CLIPVisionEncode().encode(vision, tensor(first), "none")[0] if vision is not None and first is not None else None
                positive, negative, latent = out(nodes_wan.WanImageToVideo.execute(
                    positive, negative, vae, width, height, length, 1, start_image=tensor(first), clip_vision_output=seen))[:3]
            elif graph == "wan22_i2v" and last is None:
                from comfy_extras import nodes_wan

                positive, negative, latent = out(nodes_wan.WanImageToVideo.execute(
                    positive, negative, vae, width, height, length, 1, start_image=tensor(first)))[:3]
            elif graph == "wan22_i2v":
                from comfy_extras import nodes_wan

                positive, negative, latent = out(nodes_wan.WanFirstLastFrameToVideo.execute(
                    positive, negative, vae, width, height, length, 1, start_image=tensor(first), end_image=tensor(last)))[:3]
            elif graph == "wan_flf2v":
                from comfy_extras import nodes_wan

                vision = self._clip_vision_of(request["model"], parts)
                seen_first = nodes.CLIPVisionEncode().encode(vision, tensor(first), "none")[0] if first is not None else None
                seen_last = nodes.CLIPVisionEncode().encode(vision, tensor(last), "none")[0] if last is not None else None
                positive, negative, latent = out(nodes_wan.WanFirstLastFrameToVideo.execute(
                    positive, negative, vae, width, height, length, 1, start_image=tensor(first), end_image=tensor(last),
                    clip_vision_start_image=seen_first, clip_vision_end_image=seen_last))[:3]
            elif graph == "hunyuan15":
                from comfy_extras import nodes_hunyuan

                if first is None:
                    latent = out(nodes_hunyuan.EmptyHunyuanVideo15Latent.execute(width, height, length, 1))[0]
                else:
                    seen = nodes.CLIPVisionEncode().encode(self._clip_vision_of(request["model"], parts), tensor(first), "center")[0]
                    positive, negative, latent = out(nodes_hunyuan.HunyuanVideo15ImageToVideo.execute(
                        positive, negative, vae, width, height, length, 1, start_image=tensor(first), clip_vision_output=seen))[:3]
            elif graph == "wan_vace":
                import comfy.utils
                from comfy_extras import nodes_wan

                # What is followed, grey where nothing is; the pictures it starts and ends on are kept (mask 0).
                control = torch.full((length, height, width, 3), 0.5)
                if followed is not None:
                    control[:len(followed)] = followed[:length]
                masks = torch.ones((length, height, width))
                for at, picture in ((0, first), (-1, last)):
                    if picture is not None:
                        control[at] = comfy.utils.common_upscale(tensor(picture).movedim(-1, 1), width, height, "lanczos", "center").movedim(1, -1)[0]
                        masks[at] = 0.0
                positive, negative, latent, trim = out(nodes_wan.WanVaceToVideo.execute(
                    positive, negative, vae, width, height, length, 1, 1.0, control_video=control, control_masks=masks,
                    reference_image=self._reference_on_white(reference, width, height)))[:4]
            elif graph == "wan22":
                from comfy_extras import nodes_wan

                latent = out(nodes_wan.Wan22ImageToVideoLatent.execute(vae, width, height, length, 1, start_image=tensor(first)))[0]
            else:  # ltxv
                from comfy_extras import nodes_lt

                if first is not None:
                    positive, negative, latent = out(nodes_lt.LTXVImgToVideo.execute(positive, negative, tensor(first), vae, width, height, length, 1, 1.0))[:3]
                else:
                    latent = out(nodes_lt.EmptyLTXVLatentVideo.execute(width, height, length, 1))[0]
                positive, negative = out(nodes_lt.LTXVConditioning.execute(positive, negative, parts["condition_fps"]))[:2]
        cached = video.caching(family, request)
        skipped = 0
        total = 0
        sampler = comfy.samplers.sampler_object(parts["sampler"])
        samples, noise, sigmas = latent["samples"], None, None
        # A model of two files makes the film in two legs: the first on the noise and up to the
        # switch, the second on from there with no noise of its own (KSamplerAdvanced twice).
        legs = 2 if parts.get("pair") else 1
        self._part = 0.0
        try:
            for number in range(legs):
                comfy.model_management.throw_exception_if_processing_interrupted()
                if number and switch >= total:
                    break  # so few steps that the first file made them all
                guider = None  # lets go of the first half before the second is loaded
                model = whole.half(number) if legs > 1 else whole
                if request.get("fast"):
                    model = self._fast(model, family, number, own)[0]
                model = own.put(model, number, all_halves=legs > 1 and not number)
                if parts.get("shift"):
                    from comfy_extras import nodes_model_advanced

                    model = nodes_model_advanced.ModelSamplingSD3().patch(model, parts["shift"])[0]
                if cached:
                    model = sampling.apply(model, cached, node=self._node, helpers=self._sampling_helpers())
                if negative is None:
                    guider = nodes_custom_sampler.Guider_Basic(model)
                    guider.set_conds(positive)
                else:
                    guider = comfy.samplers.CFGGuider(model)
                    guider.set_conds(positive, negative)
                    guider.set_cfg(parts.get("cfg", 1.0))
                if sigmas is None:
                    if graph == "ltxv" and parts.get("sigmas"):
                        sigmas = torch.tensor(parts["sigmas"], dtype=torch.float32)
                    elif graph == "ltxv":
                        from comfy_extras import nodes_lt

                        sigmas = out(nodes_lt.LTXVScheduler.execute(request["steps"], 2.05, 0.95, True, 0.1, latent=latent))[0].cpu()
                    else:
                        sigmas = comfy.samplers.calculate_sigmas(model.get_model_object("model_sampling"), parts["scheduler"], request["steps"]).cpu()
                    samples = comfy.sample.fix_empty_latent_channels(model, samples, latent.get("downscale_ratio_spacial"), latent.get("downscale_ratio_temporal"))
                    noise = nodes_custom_sampler.Noise_RandomNoise(request["seed"]).generate_noise({"samples": samples})
                    total = max(1, sigmas.shape[-1] - 1)
                    switch = video.switched(total, parts["switch"]) if legs > 1 else total
                else:
                    noise = torch.zeros_like(samples)
                begun, before = number * switch, skipped
                leg = sigmas[begun:] if number == legs - 1 else sigmas[:switch + 1]

                def step(at, *_):
                    comfy.model_management.throw_exception_if_processing_interrupted()
                    self._part = min(1.0, (begun + at + 1) / float(total))
                    if cached:  # counted by the node, which forgets it when the sampling ends
                        nonlocal skipped
                        skipped = before + int(guider.model_options["transformer_options"][video.CACHE].total_steps_skipped)

                samples = guider.sample(noise, samples, sampler, leg, denoise_mask=latent.get("noise_mask"), callback=step,
                                        disable_pbar=True, seed=request["seed"])
                model = None
        finally:
            self._part = 0.0
        made = {"samples": samples.to(comfy.model_management.intermediate_device())[:, :, int(trim):]}
        frames = nodes.VAEDecode().decode(vae, made)[0]
        if frames.dim() == 5:  # a video VAE gives [batch, frames, h, w, c]
            frames = frames.reshape(-1, *frames.shape[-3:])
        sound = None
        if audio_vae is not None and request.get("sound") is not False:
            decoded = nodes_audio.VAEDecodeAudio.execute(audio_vae, made)
            sound = getattr(decoded, "result", decoded)[0]
        if motion and followed is not None:  # the sound of the film that is followed, as long as the new one
            from comfy_api.latest import InputImpl

            seconds = frames.shape[0] / float(parts["fps"])
            sound = InputImpl.VideoFromFile(motion, duration=seconds).get_components().audio
            if sound is not None:
                sound = dict(sound, waveform=sound["waveform"][..., :int(round(sound["sample_rate"] * seconds))])
        film = nodes_video.CreateVideo.execute(frames, float(parts["fps"]), audio=sound)
        getattr(film, "result", film)[0].save_to(path)
        from PIL import Image

        cover = Image.fromarray((frames[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        about = {"cover": cover, "lora": lora, "loras": own.told(), "frames": int(frames.shape[0]), "sound": sound is not None}
        if legs > 1:
            about["files"] = list(whole.files)
        if unseen:
            about["unseen"] = unseen
        return dict(about, skipped=skipped) if cached else about

    # A picture an LTX-2.5 film starts or ends on: its long side, and how much it is compressed (as a
    # frame of a film is), as ComfyUI's templates prepare it.
    LTX_PICTURE = 1536
    LTX_COMPRESSION = 18
    LTX_DEV_LORA = 0.5  # the strength of the distilled LoRA on the full model of LTX-2.3

    def _ltx_video(self, request, first, last, path):
        """A film of LTX-2.5 or 2.3 with its sound: at half the size, enlarged as a latent and gone over once
        more; with a picture to end on in one pass at the full size (video.FAMILIES says from where)."""
        import comfy.model_management
        import comfy.samplers
        import nodes
        import numpy as np
        import torch
        from comfy_extras import nodes_custom_sampler, nodes_hunyuan, nodes_lt, nodes_lt_audio, nodes_lt_upsampler, nodes_video

        def out(made):
            return getattr(made, "result", made)

        def prepared(picture):
            if picture is None:
                return None
            scale = self.LTX_PICTURE / float(max(picture.size))
            sized = picture.convert("RGB").resize(tuple(max(1, int(round(side * scale))) for side in picture.size), Image.LANCZOS)
            return out(nodes_lt.LTXVPreprocess.execute(torch.from_numpy(np.asarray(sized, dtype=np.float32) / 255.0)[None, ...], self.LTX_COMPRESSION))[0]

        from PIL import Image

        family = request["family"]
        parts = video.FAMILIES[family]
        own = _FilmLoras(request, False)
        model, clip, vae, audio_vae = self._video_models(request["model"], family)
        model = own.put(model)
        width, height, length, fps = request["width"], request["height"], request["frames"], parts["fps"]
        first, last = prepared(first), prepared(last)
        encode = nodes.CLIPTextEncode()
        positive, negative = out(nodes_lt.LTXVConditioning.execute(
            encode.encode(clip, request["prompt"])[0], encode.encode(clip, "")[0], float(fps)))[:2]
        sound = out(nodes_lt_audio.LTXVEmptyLatentAudio.execute(length, fps, 1, audio_vae))[0]
        schedules = [parts["sigmas"]] if last is not None else [parts["sigmas"], parts["sigmas_large"]]
        total = sum(len(one) - 1 for one in schedules)
        half = len(schedules)
        film = out(nodes_lt.EmptyLTXVLatentVideo.execute(width // half, height // half, length, 1))[0]
        if last is not None:
            for picture, at in ((first, 0), (last, -1)):
                if picture is not None:
                    positive, negative, film = out(nodes_lt.LTXVAddGuide.execute(positive, negative, vae, film, picture, at, 0.7))[:3]
        elif first is not None:
            film = out(nodes_lt.LTXVImgToVideoInplace.execute(vae, first, film, 0.7))[0]
        sampler = comfy.samplers.ksampler("euler_ancestral", {"eta": 0.0 if last is not None or parts["sampler"] == "euler" else 1.0, "s_noise": 1.0})
        begun = 0
        self._part = 0.0
        try:
            for number, schedule in enumerate(schedules):
                comfy.model_management.throw_exception_if_processing_interrupted()
                if number:
                    upscaler = out(nodes_hunyuan.LatentUpscaleModelLoader.execute(self._beside(request["model"], family, "latent_upscaler")))[0]
                    film = out(nodes_lt_upsampler.LTXVLatentUpsampler.execute(film, upscaler, vae))[0]
                    upscaler = None
                    if first is not None:
                        film = out(nodes_lt.LTXVImgToVideoInplace.execute(vae, first, film, 1.0))[0]
                both = out(nodes_lt.LTXVConcatAVLatent.execute(film, sound))[0]
                guider = out(nodes_lt.LTXVDualCFGGuider.execute(model, positive, negative, 1.0, 1.0))[0]
                seed = request["seed"] + number
                noise = nodes_custom_sampler.Noise_RandomNoise(seed).generate_noise(both)

                def step(at, *_):
                    comfy.model_management.throw_exception_if_processing_interrupted()
                    self._part = min(1.0, (begun + at + 1) / float(total))

                samples = guider.sample(noise, both["samples"], sampler, torch.tensor(schedule), denoise_mask=both.get("noise_mask"),
                                        callback=step, disable_pbar=True, seed=seed)
                both = dict(both, samples=samples.to(comfy.model_management.intermediate_device()))
                film, sound = out(nodes_lt.LTXVSeparateAVLatent.execute(both))[:2]
                begun += len(schedule) - 1
            guider = None
            if last is not None:
                film = out(nodes_lt.LTXVCropGuides.execute(positive, negative, film))[2]
            comfy.model_management.throw_exception_if_processing_interrupted()
        finally:
            self._part = 0.0
        frames = nodes.VAEDecodeTiled().decode(vae, film, 512, 64, 64, 16)[0]
        heard = out(nodes_lt_audio.LTXVAudioVAEDecode.execute(sound, audio_vae))[0] if request.get("sound") is not False else None
        out(nodes_video.CreateVideo.execute(frames, float(fps), audio=heard))[0].save_to(path)
        cover = Image.fromarray((frames[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        return {"cover": cover, "lora": "", "loras": own.told(), "frames": int(frames.shape[0]), "sound": heard is not None}

    def video_upscalers(self):
        # type: () -> Dict[str, int]
        """The diffusion models that enlarge films, by their tensors, as {name: the one factor it
        knows}: 0 for SeedVR2, which takes any scale, 2 or 4 for RelayVSR."""
        try:
            import folder_paths
        except Exception:
            return {}
        found = {}
        for name in _files("diffusion_models"):
            try:
                header = tensors_of(folder_paths.get_full_path("diffusion_models", name) or "")
            except Exception:  # not a .safetensors file, or not one whose header can be read
                continue
            factor = video.upscaler_factor(header)
            if factor or video.is_upscaler(header):
                found[name] = factor
        return found

    def upscale_video(self, request, source, path, stopped):
        # type: (Dict[str, Any], str, str, Callable[[], bool]) -> Optional[Dict[str, Any]]
        """A film enlarged by RelayVSR (_relayed_video), or by SeedVR2 as ComfyUI's own blueprint "Upscale Video (SeedVR2)" does it:
        the frames resized (Lanczos), padded, encoded in tiles, sampled one step in chunks of time
        the free memory allows, decoded in tiles, cropped back; the film's sound kept."""
        def work():
            with stages.doing("enlarge"):
                return (self._relayed_video if request.get("factor") else self._upscaled_video)(request, source, path)

        return self._on_queue(lambda: self._told_plainly(work), stopped)

    def _upscaler_parts(self, name, decoder):
        # type: (str, str) -> Tuple[Any, Any]
        """(model, vae) of a video upscaler, kept for the next film."""
        import nodes

        with self._lock:
            loaded = self._video
        if loaded is None or loaded[0] != "upscale:" + name:
            self._video = None
            self._loaded = None
            self._let_go_of_seconds()
            self._sound = None
            self._mesh = None
            vae = nodes.VAELoader().load_vae(decoder)[0]
            model = nodes.UNETLoader().load_unet(name, "default")[0]
            loaded = ("upscale:" + name, model, None, vae, None)
            with self._lock:
                self._video = loaded
        return loaded[1], loaded[3]

    def _relayed_video(self, request, source, path):
        """A film enlarged by RelayVSR as ComfyUI's template "Video Upscale: RelayVSR 2x" does it:
        every 15th frame goes through the model in one step, and its decoder makes each frame from
        the small one and the two made ones around it."""
        import comfy.model_management
        import comfy.utils
        import folder_paths
        import nodes
        from comfy_api.latest import InputImpl
        from comfy_extras import nodes_video, nodes_wan
        from PIL import Image

        def out(made):
            return getattr(made, "result", made)

        name, factor = request["model"], int(request["factor"])
        width, height = int(request["width"]), int(request["height"])
        film = InputImpl.VideoFromFile(source)
        commit.enough(sum(commit.pictures(*size, film.get_frame_count()) for size in (film.get_dimensions(), (width, height))))
        decoder = next((one for one in sorted(_files("vae"), key=str.lower)
                        if video.is_relay_decoder(tensors_of(folder_paths.get_full_path("vae", one) or ""), factor)), None)
        if decoder is None:
            raise RuntimeError("The video upscaler %s needs its decoder, relayvsr_flash_vae_x%d_fp32.safetensors, in the vae folder." % (name, factor))
        model, vae = self._upscaler_parts(name, decoder)
        film = film.get_components()
        images, sound, fps = film.images[..., :3], film.audio, float(film.frame_rate)
        del film
        if (images.shape[2], images.shape[1]) != (width // factor, height // factor):
            images = comfy.utils.common_upscale(images.movedim(-1, 1), width // factor, height // factor, "lanczos", "disabled").movedim(1, -1).clamp_(0, 1)
        positive, latent = out(nodes_wan.RelayVSRConditioning.execute(model, images))[:2]
        latent = nodes.common_ksampler(model, int(request["seed"]), 1, 1.0, "euler", "simple", positive, positive, latent)[0]
        comfy.model_management.throw_exception_if_processing_interrupted()

        def drawn(done, total, *_given, **_named):
            self._part = min(1.0, done / float(max(1, total)))
            stages.counted(done, total)

        theirs = comfy.utils.PROGRESS_BAR_HOOK
        comfy.utils.set_progress_bar_global_hook(drawn)  # the decoder counts its frames
        try:
            images = out(nodes_wan.VSRDecode.execute(vae, latent, images))[0]
        finally:
            comfy.utils.set_progress_bar_global_hook(theirs)
            self._part = 0.0
        out(nodes_video.CreateVideo.execute(images, fps, audio=sound))[0].save_to(path)
        cover = Image.fromarray((images[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        return {"cover": cover, "frames": int(images.shape[0]), "sound": sound is not None}

    def _upscaled_video(self, request, source, path):
        import comfy.model_management
        import comfy.utils
        import nodes
        from comfy_api.latest import InputImpl
        from comfy_extras import nodes_seedvr, nodes_video

        def out(made):
            return getattr(made, "result", made)

        name = request["model"]
        width, height = int(request["width"]), int(request["height"])
        film = InputImpl.VideoFromFile(source)
        given, enlarged = (commit.pictures(*size, film.get_frame_count()) for size in (film.get_dimensions(), (width, height)))
        # Resized beside the film itself; then the resized, the padded and what is being made of them.
        commit.enough(max(given + 2 * enlarged, 3 * enlarged))
        found = part_named(_files("vae"), ("seedvr2",))
        if found is None:
            raise RuntimeError("The video upscaler %s needs its VAE, named seedvr2, in the vae folder." % name)
        model, vae = self._upscaler_parts(name, found)
        film = film.get_components()
        count, sound, fps = int(film.images.shape[0]), film.audio, float(film.frame_rate)
        resized = comfy.utils.common_upscale(film.images.movedim(-1, 1), width, height, "lanczos", "disabled").movedim(1, -1)
        del film  # each copy of a long film is gigabytes: none is held longer than it is used
        resized = resized.clamp_(0, 1)
        padded = out(nodes_seedvr.SeedVR2Preprocess.execute(resized))[0]
        with stages.doing("read"), stages.by_core():
            latent = nodes.VAEEncodeTiled().encode(vae, padded, 512, 128, 64, 8)[0]
        del padded
        chunks, overlap = out(nodes_seedvr.SeedVR2TemporalChunk.execute(latent, 0, {"chunking_mode": "auto"}))[:2]
        made = []
        self._part = 0.0
        try:
            for number, chunk in enumerate(chunks):
                comfy.model_management.throw_exception_if_processing_interrupted()
                positive, negative = out(nodes_seedvr.SeedVR2Conditioning.execute(model, chunk))[:2]
                made.append(nodes.common_ksampler(model, int(request["seed"]), 1, 1.0, "euler", "simple", positive, negative, chunk,
                                                  denoise=1.0, disable_noise=False)[0])
                self._part = (number + 1) / float(len(chunks))
                stages.counted(number + 1, len(chunks))
        finally:
            self._part = 0.0
        merged = out(nodes_seedvr.SeedVR2TemporalMerge.execute(made, [overlap]))[0]
        with stages.doing("decode"), stages.by_core():
            decoded = nodes.VAEDecodeTiled().decode(vae, merged, 512, 128, 64, 8)[0]
        images = out(nodes_seedvr.SeedVR2PostProcessing.execute(decoded, resized, "none"))[0]
        if images.dim() == 5:
            images = images.reshape(-1, *images.shape[-3:])
        images = images[:count]
        made_film = nodes_video.CreateVideo.execute(images, fps, audio=sound)
        out(made_film)[0].save_to(path)
        from PIL import Image

        cover = Image.fromarray((images[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        return {"cover": cover, "frames": int(images.shape[0]), "sound": sound is not None}

    def portrait_folder(self):
        # type: () -> Optional[str]
        """The liveportrait folder that has all of LivePortrait's files (nyxdiffusion.portrait),
        or the first one there is (to say what is missing in it); None with no such folder."""
        from . import portrait

        try:
            import folder_paths

            folders = [folder for folder in folder_paths.get_folder_paths("liveportrait") if folder]
        except Exception:
            return None
        return next((folder for folder in folders if not portrait.missing(folder)), folders[0] if folders else None)

    def _face_detector(self):
        # type: () -> Optional[str]
        """The detector file that finds faces (its name says "face"), the larger model first."""
        found = [one for one in self.detectors() if "face" in os.path.basename(one).lower()]
        return sorted(found, key=lambda one: ("yolov8m" not in one.lower(), one.lower()))[0] if found else None

    def portrait_missing(self):
        # type: () -> str
        """What LivePortrait still needs here, in words; "" when it can run."""
        from . import detail, portrait

        folder = self.portrait_folder()
        absent = portrait.missing(folder)
        if absent:
            return ("Moving a face needs LivePortrait's files in the liveportrait folder of the models (%s), from %s on "
                    "Hugging Face: %s." % (folder or "models/liveportrait", portrait.WHERE, ", ".join(absent)))
        if not detail.available() or self._face_detector() is None:
            return "Animating a face needs a face detector: put face_yolov8m.pt in the models' ultralytics bbox folder."
        return ""

    def portrait_video(self, request, picture, film, path, stopped):
        # type: (Dict[str, Any], str, str, str, Callable[[], bool]) -> Optional[Dict[str, Any]]
        """The picture at `picture` with its face moved as the face of the film at `film` moves
        (nyxdiffusion.portrait), written to `path` as an .mp4 at the film's rate, with the
        film's sound when request["sound"]. The networks are loaded for the run and let go after
        it: the models of the other stations are let go first, the run needs some 7 GB."""
        def work():
            return self._portrait(request, picture, film, path, stopped)

        return self._on_queue(work, stopped)

    def _portrait(self, request, picture, film, path, stopped):
        import av
        import comfy.model_management
        import comfy.utils
        from PIL import Image

        from . import detail, portrait, video

        with self._lock:
            self._video = None
            self._loaded = None
            self._let_go_of_seconds()
            self._sound = None
            self._mesh = None
        comfy.model_management.unload_all_models()
        comfy.model_management.soft_empty_cache()
        folder = self.portrait_folder()
        missing = self.portrait_missing()
        if missing:
            raise RuntimeError(missing)
        detector = self._face_detector()

        def face_of(image):
            found = detail.find(image, detector, 0.3)
            return found[0][1].getbbox() if found else None

        source = Image.open(picture).convert("RGB")
        box = face_of(source)
        if box is None:
            raise RuntimeError("No face was found in the picture.")
        with films_in.opened(film) as opened:
            stream = opened.streams.video[0]
            fps = float(stream.average_rate or stream.guessed_rate or 24)
            heard = bool(opened.streams.audio)
            counted = int(stream.frames or 0)
        most = portrait.most_frames(fps)
        total = min(counted, most) if counted else most
        bar = comfy.utils.ProgressBar(total)
        networks = portrait.Networks(folder, comfy.model_management.get_torch_device(), comfy.utils.load_torch_file)
        width, height = portrait.even(*source.size)
        quiet = path + ".pictures.mp4" if request.get("sound") and heard else path
        made = {"cover": None}
        try:
            with av.open(quiet, "w") as out, films_in.opened(film) as opened:
                stream = video.film_stream(out, video.rate_of(fps), (width, height))

                def frames():
                    for index, frame in enumerate(opened.decode(video=0)):
                        if index >= most:
                            return
                        yield frame.to_image()

                def write(rgb):
                    rgb = rgb[:height, :width]
                    if made["cover"] is None:
                        made["cover"] = Image.fromarray(rgb)
                    for packet in stream.encode(video.film_frame(av.VideoFrame.from_ndarray(rgb.copy(order="C"), format="rgb24"))):
                        out.mux(packet)

                count = portrait.animate(networks, source, box, frames(), face_of, request["strength"], write, stopped,
                                         lambda: bar.update(1))
                for packet in stream.encode():
                    out.mux(packet)
            if not count or stopped():
                return None
            if quiet != path:
                video.with_sound(quiet, film, path)
        finally:
            del networks
            comfy.model_management.soft_empty_cache()
            if quiet != path and os.path.exists(quiet):
                os.remove(quiet)
        return {"cover": made["cover"], "frames": count, "fps": fps, "sound": quiet != path}

    def video_smoothers(self):
        # type: () -> List[str]
        """The files of the frame interpolation folder (RIFE, FILM): ComfyUI's loader tells
        them by their tensors when one is loaded."""
        return sorted(_files("frame_interpolation"), key=str.lower)

    def smooth_video(self, request, source, path, stopped):
        # type: (Dict[str, Any], str, str, Callable[[], bool]) -> Optional[Dict[str, Any]]
        """Frames put between frames as ComfyUI's own blueprint "Frame Interpolation" does it:
        the model loaded by FrameInterpolationModelLoader, FrameInterpolate with the times, the
        film made again at its rate times as many (as long as it was, its sound kept) or, slowed,
        at its own rate with no sound."""
        def work():
            return self._smoothed_video(request, source, path)

        return self._on_queue(lambda: self._told_plainly(work), stopped)

    def _smoothed_video(self, request, source, path):
        from comfy_api.latest import InputImpl
        from comfy_extras import nodes_frame_interpolation, nodes_video

        def out(made):
            return getattr(made, "result", made)

        name = request["model"]
        times, slow = int(request["times"]), bool(request.get("slow"))
        film = InputImpl.VideoFromFile(source)
        given = film.get_frame_count()
        commit.enough(commit.pictures(*film.get_dimensions(), given + (given - 1) * times + 1))
        with self._lock:
            loaded = self._video
        if loaded is None or loaded[0] != "smooth:" + name:
            self._video = None
            self._loaded = None
            self._let_go_of_seconds()
            self._sound = None
            self._mesh = None
            model = out(nodes_frame_interpolation.FrameInterpolationModelLoader.execute(name))[0]
            loaded = ("smooth:" + name, model, None, None, None)
            with self._lock:
                self._video = loaded
        film = film.get_components()
        frames, sound, fps = film.images, film.audio, float(film.frame_rate)
        images = out(nodes_frame_interpolation.FrameInterpolate.execute(loaded[1], frames, times))[0]
        rate = fps if slow else fps * times
        kept = None if slow else sound
        out(nodes_video.CreateVideo.execute(images, rate, audio=kept))[0].save_to(path)
        from PIL import Image

        cover = Image.fromarray((images[0].clamp(0, 1).cpu().numpy() * 255.0).round().astype("uint8"))
        return {"cover": cover, "frames": int(images.shape[0]), "fps": rate, "sound": kept is not None}

    # ------------------------------------------------------------ the Audio station

    def audio_models(self):
        # type: () -> Dict[str, str]
        """The models of an audio family (nyxdiffusion.audio), as {name: family}, by the header of
        each file: the diffusion models, and the checkpoints of the families made from one."""
        try:
            import folder_paths
        except Exception:
            return {}
        found = {}
        for kind in ("diffusion_models", "checkpoints"):
            for name in _files(kind):
                try:
                    header = tensors_of(folder_paths.get_full_path(kind, name) or "")
                except Exception:  # not a .safetensors file, or not one whose header can be read
                    continue
                family = audio.family_of(name, header, checkpoint=kind == "checkpoints")
                if family and name not in found:
                    found[name] = family
        for family, parts in audio.FAMILIES.items():
            if (parts.get("speech") or parts.get("apart")) and self._speech_folder(family):
                found.setdefault(parts["name"], family)
        return found

    def _speech_folder(self, family):
        # type: (str) -> Optional[str]
        """The folder with the files of a speech engine, or None."""
        import folder_paths

        parts = speech_cpp.HEARING if family == audio.HEARING else audio.FAMILIES[family]
        try:
            folders = [folder for folder in folder_paths.get_folder_paths(parts["folder"]) if folder]
            return audio.folder_of(family, folders) if parts.get("apart") else speech_engine(family).folder_in(folders)
        except KeyError:  # a core started without the engine's own kinds
            return None

    def _spoken(self, request, path, sample, stopped):
        """A text said aloud by the engine of its family. The model stays loaded for the next one."""
        def said(share):
            self._part = share

        said(0.0)
        try:
            parts = audio.FAMILIES[request["family"]]
            say = self._apart if parts.get("apart") else self._on_card if parts["card"] else self._on_processor
            made, rate = say(request, sample, stopped, said)
        finally:
            said(0.0)
        if made is None:
            return None
        wave = made["wave"].float().numpy()
        audio.write_sound(wave, rate, path)
        about = {"cover": audio.waveform(wave), "seconds": round(wave.shape[-1] / float(rate), 2), "rate": rate, "channels": 1}
        return dict(about, unended=made["unended"]) if made["unended"] else about

    def _speech_files(self, family):
        folder = self._speech_folder(family)
        if folder is None:
            parts = audio.FAMILIES[family]
            raise RuntimeError("The files of %s are no longer in the %s folder of the models." % (parts["name"], parts["folder"]))
        return folder

    def _apart(self, request, sample, stopped, said):
        """Speech by an engine in a process of its own, which stays for the next text."""
        speaker = self._speaker_of(request["family"])
        if not speaker.ready(stopped):
            return None, 0
        made = speaker.say(dict(request, language=audio.tongue(request)), sample, stopped, said)
        return made, speaker.rate  # the rate after it: some know theirs only by the first sound

    def hears_words(self):
        try:
            return bool(self._speech_folder(audio.HEARING))
        except ImportError:  # outside ComfyUI
            return False

    def words_in(self, path):
        def never():
            return False

        def work():
            speaker = self._speaker_of(audio.HEARING)
            try:
                speaker.ready(never)
                return speaker.hear(path, never)
            finally:
                if self.drawing:  # between two passes of a job, which needs the card for the rest
                    self.rest()

        return self._on_queue(work, never)

    def _speaker_of(self, family):
        # type: (str) -> Any
        """The engine of a family, running. ComfyUI does not see its memory: what was on the card is
        taken off for it, and it goes for others (rest)."""
        import comfy.model_management

        if self._speaker is not None and (self._speaker.family != family or not self._speaker.alive()):
            self.rest()
        if self._speaker is None:
            from . import speech_apart

            parts = speech_cpp.HEARING if family == audio.HEARING else audio.FAMILIES[family]
            comfy.model_management.unload_all_models()
            comfy.model_management.soft_empty_cache()
            device = str(comfy.model_management.get_torch_device()) if parts["card"] else "cpu"
            within = self._speech_files(family)
            self._speaker = speech_apart.Speaker(parts.get("engine") or parts["speech"], os.path.join(within, parts.get("within") or family),
                                                 os.path.join(within, *parts["packages"].split("/")),
                                                 os.path.join(ENGINE_DIR, "speech", parts.get("engine") or parts["speech"]), device, parts.get("native"))
            self._speaker.family = family
        return self._speaker

    def rest(self, wait=True, stopped=lambda: False):
        """The speech engine let go, with its memory. What it says or listens to is waited for: another
        thread may be in the middle of it (words_in). Not as the engine ends (wait=False). False when
        stopped before that."""
        with self._in_turn(stopped) if wait else contextlib.nullcontext(True) as mine:
            if mine:
                speaker, self._speaker = self._speaker, None
                if speaker is not None:
                    speaker.close()
            return mine

    def _on_processor(self, request, _sample, stopped, said):
        """Speech without the graphics card: what is loaded there for pictures stays."""
        name, family = "speech:" + request["model"], request["family"]
        with self._lock:
            loaded = self._sound
        if loaded is None or loaded[0] != name:
            loaded = (name, speech_engine(family).Speaker(self._speech_files(family)), None, None)
            with self._lock:
                self._sound = loaded
        speaker = loaded[1]
        return speaker.say(request["prompt"], request.get("speaker") or "", request["seed"], request["steps"], stopped, said), speaker.rate

    def _on_card(self, request, sample, stopped, said):
        """Speech by a model of torch's, which ComfyUI's memory management takes off the card when
        another model needs the place."""
        import comfy.model_management
        import comfy.model_patcher
        import comfy.utils
        import torch
        from .speech import listened

        name, family = "speech:" + request["model"], request["family"]
        with self._lock:
            loaded = self._sound
        if loaded is None or loaded[0] != name:
            loaded = self._sound = self._loaded = self._video = self._mesh = None
            folder = self._speech_files(family)
            device = comfy.model_management.get_torch_device()
            # Outside of inference mode, so that it can be moved by whoever needs the memory.
            with torch.inference_mode(False), torch.no_grad():
                speaker = speech_engine(family).Speaker(folder, lambda file: comfy.utils.load_torch_file(file, safe_load=True))
                if comfy.model_management.is_device_mps(device):
                    speaker.float()  # half precision is not steady there, as the authors found
            loaded = (name, comfy.model_patcher.ModelPatcher(speaker, device, comfy.model_management.unet_offload_device()), None, None)
            with self._lock:
                self._sound = loaded
        patcher = loaded[1]
        comfy.model_management.load_models_gpu([patcher], memory_required=2 * 1024 ** 3, force_full_load=True)
        speaker = patcher.model.to(patcher.load_device)
        heard = speaker.heard(listened(sample, speaker.codec.heard)) if sample else None
        return speaker.say(request["prompt"], request.get("voice") or "", heard, request["seed"], request["steps"],
                           audio.FAMILIES[family]["cfg"], stopped, said), speaker.rate

    def _audio_models(self, name, family):
        """(model, text encoder, vae) of an audio model, loaded as ComfyUI's own workflow loads
        it. The one used last stays loaded; a picture or video model is let go of first."""
        import nodes

        with self._lock:
            loaded = self._sound
        if loaded is None or loaded[0] != name:
            self._sound = None
            self._loaded = None
            self._let_go_of_seconds()
            self._video = None
            self._mesh = None
            parts = audio.FAMILIES[family]

            def beside(kind, words, what):
                found = part_named(_files(kind), words)
                if found is None:
                    raise RuntimeError("The audio model %s needs %s named %s, in the %s folder." % (name, what, " or ".join(words), kind))
                return found

            # A family of parts may come as one file too, everything inside: it lies among the checkpoints.
            whole = bool(parts.get("checkpoint")) or (bool(parts.get("whole")) and name not in _files("diffusion_models"))
            encoders = [] if parts.get("whole") and whole else [beside("text_encoders", words, "a text encoder") for words in parts["encoders"]]
            if whole:
                model, clip, vae = nodes.CheckpointLoaderSimple().load_checkpoint(name)[:3]
            else:
                vae = nodes.VAELoader().load_vae(beside("vae", parts["vae"], "a VAE"))[0]
                model = nodes.UNETLoader().load_unet(name, "default")[0]
            if len(encoders) == 2:
                clip = nodes.DualCLIPLoader().load_clip(encoders[0], encoders[1], parts["clip_type"], "default")[0]
            elif encoders:
                clip = nodes.CLIPLoader().load_clip(encoders[0], parts["clip_type"], "default")[0]
            loaded = (name, model, clip, vae)
            with self._lock:
                self._sound = loaded
        return loaded[1:]

    def make_sound(self, request, path, stopped, sample=None):
        # type: (Dict[str, Any], str, Callable[[], bool], Optional[str]) -> Optional[Dict[str, Any]]
        """One sound of a request (nyxdiffusion.audio.clean), written to `path` as a .flac: what
        ComfyUI's own workflow for the family does. Gives {"cover": its waveform (PIL), "seconds",
        "rate", "channels"}; None when it was stopped. `sample`: the file whose voice speech is said
        in; "unended" then counts the pieces of the text the model did not end by itself."""
        def work():
            if not audio.FAMILIES[request["family"]].get("apart"):
                self.rest()
            if audio.FAMILIES[request["family"]].get("speech") or audio.FAMILIES[request["family"]].get("apart"):
                return self._spoken(request, path, sample, stopped)
            return self._made_sound(request, path)

        return self._on_queue(work, stopped)

    def _made_sound(self, request, path):
        import nodes
        from comfy_extras import nodes_audio

        def out(made):
            return getattr(made, "result", made)

        family = request["family"]
        parts = audio.FAMILIES[family]
        model, clip, vae = self._audio_models(request["model"], family)
        seconds = float(request["seconds"])
        if parts["graph"] == "stable_audio":
            encode = nodes.CLIPTextEncode()
            positive = encode.encode(clip, request["prompt"])[0]
            negative = encode.encode(clip, "")[0]
            # The length the model is told is the length asked, as Stable Audio was trained.
            positive, negative = out(nodes_audio.ConditioningStableAudio.execute(positive, negative, 0.0, seconds))[:2]
            latent = out(nodes_audio.EmptyLatentAudio.execute(seconds, 1))[0]
        elif parts["graph"] == "stable_audio3":
            # The length is told by the latent itself.
            encode = nodes.CLIPTextEncode()
            positive, negative = encode.encode(clip, request["prompt"])[0], encode.encode(clip, "")[0]
            latent = out(nodes_audio.EmptyLatentAudio.execute(seconds, 1))[0]
        elif parts["graph"] == "ace_music_flash":
            from comfy_extras import nodes_ace

            # ComfyUI's template: Generate ABC writes a plan and a score, Generate Music is given
            # both, and the length it gives back (the song may end before the ceiling asked) is
            # the latent's. One seed for all three, as there.
            seed = int(request["seed"])
            score, plan = out(nodes_ace.AceMusicFlashGenerateABC.execute(
                clip, request["prompt"], request["lyrics"], seconds, seed, plan_mode={"plan_mode": "generate"}))[:2]
            positive, length = out(nodes_ace.TextEncodeAceMusicFlash.execute(
                clip, request["prompt"], request["lyrics"], seconds, seed, use_abc=False,
                plan_mode={"plan_mode": "use supplied plan", "plan": plan}, abc=score))[:2]
            negative = nodes.ConditioningZeroOut().zero_out(positive)[0]
            latent = out(nodes_ace.EmptyAceMusicFlashLatentAudio.execute(length, 1))[0]
        elif parts["graph"] == "minimax_music3":
            from comfy_extras import nodes_minimax_music

            # The song is as long as its text encoder wrote it, the length asked at most.
            positive, length = out(nodes_minimax_music.MiniMaxMusic3TextEncode.execute(clip, request["prompt"], request["lyrics"], int(request["seed"]), seconds, parts["cfg"], 50))[:2]
            negative = nodes.ConditioningZeroOut().zero_out(positive)[0]
            latent = out(nodes_minimax_music.EmptyMiniMaxMusic3LatentAudio.execute(length, 1))[0]
        elif parts["graph"] == "yue2":
            from comfy_extras import nodes_yue2

            seed, words = int(request["seed"]), (request["prompt"], request["lyrics"])
            score = out(nodes_yue2.YuE2GenerateABC.execute(clip, *words, seed, "full", 8192))[0]
            positive, length = out(nodes_yue2.YuE2GenerateMusic.execute(clip, *words, seed, "full", seconds, 1.0, 0.95, 100, 1.2, abc=score))[:2]
            negative = nodes.ConditioningZeroOut().zero_out(positive)[0]
            latent = out(nodes_yue2.EmptyYuE2LatentAudio.execute(length, 1))[0]
        else:  # ace_step15
            from comfy_extras import nodes_ace, nodes_model_advanced

            if parts.get("shift"):
                model = nodes_model_advanced.ModelSamplingAuraFlow().patch_aura(model, parts["shift"])[0]
            positive = out(nodes_ace.TextEncodeAceStepAudio15.execute(
                clip, request["prompt"], request["lyrics"], int(request["seed"]), int(request["bpm"]), seconds, request["meter"],
                request["language"], request["key"], True, 2.0, 0.85, 0.9, 0, 0.0))[0]
            negative = nodes.ConditioningZeroOut().zero_out(positive)[0]
            latent = out(nodes_ace.EmptyAceStep15LatentAudio.execute(seconds, 1))[0]
        made = self._sampled(model, positive, negative, latent, parts, request["steps"], request["seed"])
        sound = out(nodes_audio.VAEDecodeAudio.execute(vae, made))[0]
        wave = sound["waveform"][0].float().cpu().numpy()
        audio.write_sound(wave, int(sound["sample_rate"]), path)
        return {"cover": audio.waveform(wave), "seconds": round(wave.shape[-1] / float(sound["sample_rate"]), 2),
                "rate": int(sound["sample_rate"]), "channels": int(wave.shape[0])}

    def _sampled(self, model, positive, negative, latent, parts, steps, seed):
        """A latent sampled as ComfyUI's KSampler samples it, with the sampler, scheduler and CFG
        of a family (`parts`); the progress of the job follows the steps."""
        import comfy.model_management
        import comfy.sample
        import comfy.samplers
        from comfy_extras import nodes_custom_sampler

        guider = comfy.samplers.CFGGuider(model)
        guider.set_conds(positive, negative)
        guider.set_cfg(parts["cfg"])
        sampler = comfy.samplers.sampler_object(parts["sampler"])
        sigmas = comfy.samplers.calculate_sigmas(model.get_model_object("model_sampling"), parts["scheduler"], steps).cpu()
        # The node of an empty sound counts its length for the first Stable Audio; without what it says of it a sound of the third is twice as long.
        samples = comfy.sample.fix_empty_latent_channels(model, latent["samples"], latent.get("downscale_ratio_spacial"), latent.get("downscale_ratio_temporal"))
        noise = nodes_custom_sampler.Noise_RandomNoise(seed).generate_noise({"samples": samples})
        total = max(1, sigmas.shape[-1] - 1)

        def step(at, *_):
            comfy.model_management.throw_exception_if_processing_interrupted()
            self._part = min(1.0, (at + 1) / float(total))

        self._part = 0.0
        try:
            made = guider.sample(noise, samples, sampler, sigmas, denoise_mask=latent.get("noise_mask"), callback=step,
                                 disable_pbar=True, seed=seed)
        finally:
            self._part = 0.0
        made = dict(latent, samples=made.to(comfy.model_management.intermediate_device()))
        made.pop("noise_mask", None)
        return made

    # ------------------------------------------------------------ 3D

    def mesh_models(self):
        # type: () -> Dict[str, str]
        """The models of a 3D family (nyxdiffusion.mesh), as {name: family}, by the header of each
        file: the diffusion models, and the checkpoints of the families made from one."""
        try:
            import folder_paths
        except Exception:
            return {}
        found = {}
        for kind in ("diffusion_models", "checkpoints"):
            for name in _files(kind):
                try:
                    header = tensors_of(folder_paths.get_full_path(kind, name) or "")
                except Exception:
                    continue
                family = mesh.family_of(name, header, checkpoint=kind == "checkpoints")
                if family and name not in found:
                    found[name] = family
        return found

    def mesh_refines(self):
        # type: () -> Dict[int, str]
        """The stages of Direct3D-V3 there are, {stage: file} (mesh.refine_stages): the diffusion
        models told as its stages by their header; none without DINOv3 among the image encoders."""
        try:
            import folder_paths
        except Exception:
            return {}
        if part_named(_files("clip_vision"), mesh.REFINE["encoder"]) is None:
            return {}
        stages = []
        for name in _files("diffusion_models"):
            try:
                header = tensors_of(folder_paths.get_full_path("diffusion_models", name) or "")
            except Exception:
                continue
            if mesh.is_refiner(header):
                stages.append(name)
        return mesh.refine_stages(stages)

    def _refined(self, shape, held, figure, request):
        """A mesh made finer by Direct3D-V3 as the core's example workflow does it: DINOv3 sees
        the picture and its figure, the stages from 512 up to the one asked each sample the shape
        (KSampler lcm, simple, 15 steps, CFG 1 with CFGOverride 4 from 10 to 90 %), the last is
        read out (Surface Nets) and remeshed at 1536."""
        import nodes
        import numpy as np
        import torch
        from comfy_extras import nodes_custom_sampler, nodes_direct3d_v3 as d3d, nodes_mesh_postprocess as post

        # Hunyuan 3D 2.1 and TRELLIS.2 both give the mesh facing as the picture does (+z), as
        # Direct3D-V3 wants it: measured on a bust made by both, the front where the face is.
        stages = self.mesh_refines()
        last = int(request["refine"])
        wanted = [stage for stage in mesh.REFINE_STAGES if stage <= last]
        if any(stage not in stages for stage in wanted):
            raise RuntimeError("Direct3D-V3 needs a file for each of its stages up to %d, in the diffusion_models folder." % last)
        parts = held.setdefault("refine", {})
        if "encoder" not in parts:
            parts["encoder"] = nodes.CLIPVisionLoader().load_clip(part_named(_files("clip_vision"), mesh.REFINE["encoder"]))[0]
        picture, mask = figure
        pixels = torch.from_numpy(np.asarray(picture.convert("RGB")).astype(np.float32) / 255.0)[None]
        seen = None
        if mask is not None:
            seen = torch.from_numpy(np.asarray(mask.convert("L").resize(picture.size)).astype(np.float32) / 255.0)[None]
        cfg, start, end = mesh.REFINE["guidance"]
        guided = {"cfg": mesh.REFINE["cfg"], "sampler": mesh.REFINE["sampler"], "scheduler": mesh.REFINE["scheduler"]}
        positive = negative = latent = made = None
        for stage in wanted:
            if stage not in parts:
                parts[stage] = nodes.UNETLoader().load_unet(stages[stage], "default")[0]
            model = _v3(nodes_custom_sampler.CFGOverride, parts[stage], cfg, start, end)[0]
            if made is None:
                positive, negative, latent = _v3(d3d.Direct3DV3Conditioning, parts["encoder"], str(stage), shape, pixels, seen)[:3]
            else:
                positive, negative, latent = _v3(d3d.Direct3DV3UpsampleStage, positive, made, str(stage))[:3]
            made = self._sampled(model, positive, negative, latent, guided, mesh.REFINE["steps"], int(request["seed"]))
        finer = _v3(d3d.Direct3DV3Decode, made)[0]
        return _v3(post.RemeshMesh, finer, mesh.REFINE["remesh"], {"sign_mode": "solid", "fill": 20.0, "qef": False},
                   1.0, 0.0, False, 0, 0.0, 20000000)[0]

    def _mesh_models(self, name, family):
        """The parts of a 3D model, loaded as ComfyUI's own workflow for its family loads them:
        {"model", "encoder", "vae"} for a checkpoint (ImageOnlyCheckpointLoader), {"model",
        "encoder", "shape_vae", "texture_vae"} for a model in parts. The one used last stays
        loaded; any other model is let go of first."""
        import nodes

        with self._lock:
            loaded = self._mesh
        if loaded is None or loaded[0] != name:
            self._mesh = None
            self._loaded = None
            self._let_go_of_seconds()
            self._video = None
            self._sound = None
            parts = mesh.FAMILIES[family]

            def beside(kind, words, what):
                found = part_named(_files(kind), words)
                if found is None:
                    raise RuntimeError("The 3D model %s needs %s named %s, in the %s folder." % (name, what, " or ".join(words), kind))
                return found

            if parts.get("checkpoint"):
                from comfy_extras import nodes_video_model

                model, encoder, vae = nodes_video_model.ImageOnlyCheckpointLoader().load_checkpoint(name)[:3]
                held = {"model": model, "encoder": encoder, "vae": vae}
            else:
                encoder = nodes.CLIPVisionLoader().load_clip(beside("clip_vision", parts["encoder"], "an image encoder"))[0]
                shape_vae = nodes.VAELoader().load_vae(beside("vae", parts["shape_vae"], "a VAE for its shape"))[0]
                texture_vae = nodes.VAELoader().load_vae(beside("vae", parts["texture_vae"], "a VAE for its colours"))[0]
                held = {"model": nodes.UNETLoader().load_unet(name, "default")[0], "encoder": encoder,
                        "shape_vae": shape_vae, "texture_vae": texture_vae}
            loaded = (name, held)
            with self._lock:
                self._mesh = loaded
        return loaded[1]

    def make_mesh(self, request, image, path, stopped, figure=None, views=None):
        # type: (Dict[str, Any], Image.Image, str, Callable[[], bool], Any, Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]
        """One mesh of a request (nyxdiffusion.mesh.clean) from `image` (already as the model
        wants it: mesh.prepare), written to `path` as a .glb: what ComfyUI's own workflow for the
        family does, then the mesh brought down to the faces asked and smoothed. Gives {"cover":
        a picture of it (PIL), "vertices", "faces"}; None when it was stopped. With
        request["refine"], the shape is made finer by Direct3D-V3 (_refined) looking at `figure`,
        (the picture, the mask of its figure or None), before it is brought down. `views`: the other
        sides of the object for a family that takes them, {"left", "back", "right"}, as `image`.
        Gives "angle" too where the camera's angle was read off the picture."""
        def work():
            return self._made_mesh(request, image, path, figure if figure is not None else (image, None), views or {})

        return self._on_queue(work, stopped)

    def _made_mesh(self, request, image, path, figure, views):
        import copy

        import numpy as np
        import torch
        from comfy_extras import nodes_mesh_postprocess as post, nodes_save_3d
        from PIL import Image

        held = self._mesh_models(request["model"], request["family"])
        def tensor(picture):
            return torch.from_numpy(np.asarray(picture.convert("RGB")).astype(np.float32) / 255.0)[None]

        pixels, angle = tensor(image), None
        if mesh.FAMILIES[request["family"]]["graph"] == "trellis2":
            seen, angle = self._seen_in_3d(request["family"], held, pixels, dict((side, tensor(one)) for side, one in views.items()))
            shape = self._trellis2(request, held, seen, figure)
        else:
            shape = self._hunyuan3d(request, held, pixels, figure)
        glb = nodes_save_3d.mesh_item_to_glb_bytes(shape, 0)
        if glb is None:
            raise RuntimeError("The model made no shape from this picture: try another seed, or a picture of one object on a plain background.")
        with open(path, "wb") as handle:
            handle.write(glb)
        # Its picture: seen from three quarters and a little above, as one looks at an object;
        # with its texture when it has one.
        turn = torch.tensor(mesh.turned(-35.0, 20.0), dtype=shape.vertices.dtype, device=shape.vertices.device)
        shown = copy.copy(shape)
        shown.vertices = shape.vertices @ turn.T
        if getattr(shape, "normals", None) is not None:
            shown.normals = shape.normals @ turn.T.to(shape.normals.dtype)
        seen_from = _v3(post.RenderMesh, shown, "auto", 768, 768, "#202024")[0]
        cover = Image.fromarray((seen_from[0].float().cpu().numpy() * 255.0).round().clip(0, 255).astype(np.uint8), "RGB")
        made = {"cover": cover, "vertices": int(shape.vertices.shape[1]), "faces": int(shape.faces.shape[1])}
        return dict(made, angle=angle) if angle else made

    def _seen_in_3d(self, family, held, pixels, views):
        """((positive, negative), angle) of the picture for the stages of TRELLIS.2: as TRELLIS.2 is
        told it, or as Pixal3D is, by the angle of its camera. The angle is read by MoGe where it is
        here, else the usual one is taken and None given back; several views have their own."""
        from comfy_extras import nodes_trellis2 as trellis

        parts = mesh.FAMILIES[family]
        if parts.get("look") != "pixels":
            return _v3(trellis.Trellis2Conditioning, held["encoder"], pixels)[:2], None
        if parts.get("views"):
            return _v3(trellis.Pixal3DMultiViewConditioning, held["encoder"], parts["angle"], front=pixels, **views)[:2], None
        angle = None
        camera = part_named(_files("geometry_estimation"), parts["camera"])
        if camera is not None:
            from comfy_extras import nodes_moge

            if "camera" not in held:
                held["camera"] = _v3(nodes_moge.LoadMoGeModel, camera)[0]
            geometry = _v3(nodes_moge.MoGeInference, held["camera"], pixels, 9, 0.0, 4, True, True, 3)[0]
            angle = round(max(1.0, min(170.0, float(_v3(nodes_moge.MoGeGeometryToFOV, geometry, "horizontal", "degrees")[0]))), 2)
        return _v3(trellis.Pixal3DConditioning, held["encoder"], pixels, angle or parts["angle"])[:2], angle

    def _hunyuan3d(self, request, held, pixels, figure):
        """The mesh of ComfyUI's Hunyuan 3D 2.1 template, brought down to the faces asked and smoothed."""
        import nodes
        from comfy_extras import nodes_hunyuan3d, nodes_mesh_postprocess as post, nodes_model_advanced

        parts = mesh.FAMILIES[request["family"]]
        model = nodes_model_advanced.ModelSamplingAuraFlow().patch_aura(held["model"], parts["shift"])[0]
        seen = nodes.CLIPVisionEncode().encode(held["encoder"], pixels, "center")[0]
        positive, negative = _v3(nodes_hunyuan3d.Hunyuan3Dv2Conditioning, seen)[:2]
        latent = _v3(nodes_hunyuan3d.EmptyLatentHunyuan3Dv2, parts["latent"], 1)[0]
        made = self._sampled(model, positive, negative, latent, parts, request["steps"], request["seed"])
        voxels = _v3(nodes_hunyuan3d.VAEDecodeHunyuan3D, held["vae"], made, 8000, int(request["detail"]))[0]
        shape = _v3(nodes_hunyuan3d.VoxelToMesh, voxels, "surface net", 0.6)[0]
        if request.get("refine"):
            shape = self._refined(shape, held, figure, request)
        if request.get("faces"):
            shape = _v3(post.DecimateMesh, shape, int(request["faces"]), {"placement_mode": "midpoint"})[0]
        return _v3(post.MeshSmoothNormals, shape, 180.0)[0]

    def _trellis2(self, request, held, seen, figure):
        """The textured mesh of ComfyUI's template for TRELLIS.2 and Pixal3D
        (3d_pixal3d_trellis2_image_to_model) from the picture as the model was told it: structure, shape, the shape upsampled and its colours, each with
        the template's sampler, steps and CFG; then remeshed, brought down to the faces asked,
        unwrapped, and its colour, metal, roughness, normals and shading baked into textures."""
        import nodes
        from comfy_extras import nodes_custom_sampler, nodes_mesh_postprocess as post, nodes_model_advanced, nodes_trellis2 as trellis

        seed = int(request["seed"])

        def guided(cfg, scheduler):
            return {"cfg": cfg, "sampler": "euler", "scheduler": scheduler}

        def overridden(start, rescale):
            model = _v3(nodes_custom_sampler.CFGOverride, held["model"], 1.0, start, 1.0)[0]
            return nodes_model_advanced.RescaleCFG().patch(model, rescale)[0]

        positive, negative = seen
        structure_model = nodes_model_advanced.ModelSamplingSD3().patch(overridden(0.667, 0.7), 5.0)[0]
        shape_model = overridden(0.769, 0.5)
        empty = _v3(trellis.EmptyTrellis2LatentStructure, 1)[0]
        structure = self._sampled(structure_model, positive, negative, empty, guided(7.5, "normal"), 12, seed)
        voxels = _v3(trellis.VaeDecodeStructureTrellis2, structure, held["shape_vae"], "32")[0]
        shape_positive, shape_negative, latent = _v3(trellis.Trellis2ShapeStage, positive, negative, voxels)[:3]
        coarse = self._sampled(shape_model, shape_positive, shape_negative, latent, guided(7.5, "normal"), 20, seed)
        fine_positive, fine_negative, latent = _v3(trellis.Trellis2UpsampleStage, shape_positive, shape_negative, coarse,
                                                   held["shape_vae"], int(request["detail"]))[:3]
        fine = self._sampled(shape_model, fine_positive, fine_negative, latent, guided(7.5, "simple"), 12, seed)
        shape, subdivides = _v3(trellis.VaeDecodeShapeTrellis, fine, held["shape_vae"])[:2]
        colours = None
        if request.get("texture"):
            texture_positive, texture_negative, latent = _v3(trellis.Trellis2TextureStage, fine_positive, fine_negative, fine)[:3]
            painted = self._sampled(held["model"], texture_positive, texture_negative, latent, guided(1.0, "normal"), 12, seed)
            colours = _v3(trellis.VaeDecodeTextureTrellis, painted, held["texture_vae"], subdivides)[0]
        if request.get("refine"):
            # Made finer, then coloured from TRELLIS.2's own voxels: the shape keeps its place.
            whole = self._refined(shape, held, figure, request)
        else:
            whole = _v3(post.RemeshMesh, shape, 768, {"sign_mode": "solid", "fill": 20.0, "qef": False}, 1, 0, False, 20, 0.01, 20000000)[0]
        made = whole
        if request.get("faces"):
            made = _v3(post.DecimateMesh, made, int(request["faces"]), {"placement_mode": "midpoint"})[0]
        made = _v3(post.MeshSmoothNormals, made, 180.0)[0]
        if colours is None:
            return made
        side = mesh.TEXTURE
        made = _v3(post.UnwrapMesh, made, "pec", side, 1, 0.0002)[0]
        colour, metal, rough = _v3(post.BakeTextureFromVoxel, made, colours, side, shape)[:3]
        normals = _v3(post.BakeNormalMapFromMesh, made, whole, side, 0.05, True)[0]
        shading = _v3(post.BakeAmbientOcclusion, made, whole, side // 2, 64, 0.71, 1.0, 0.01)[0]
        made = _v3(post.ApplyTextureToMesh, made, colour, metal, rough, shading, normals)[0]
        return _v3(post.MeshSmoothNormals, made, 180.0)[0]

    # ------------------------------------------------------------ the Merge station

    def merges(self):
        return _node_mappings() is not None

    def lora_blocks(self):
        return _node_mappings() is not None

    def batches(self):
        return _node_mappings() is not None

    def merge_blocks(self, name):
        import folder_paths

        path = folder_paths.get_full_path("checkpoints", name) if name in _files("checkpoints") else None
        return merging.blocks_of(path) if path else []

    @staticmethod
    def _merge_folder(name):
        # type: (str) -> str
        """The kind of folder a model to merge lies in: an Anima one is mostly loaded in parts."""
        return "diffusion_models" if name not in _files("checkpoints") and name in _files("diffusion_models") else "checkpoints"

    def merge_source(self, name):
        import folder_paths

        kind = self._merge_folder(name)
        return (folder_paths.get_full_path(kind, name) if name in _files(kind) else None) or ""

    def loras_unscaled(self):
        # type: () -> List[str]
        found, _UNSCALED[:] = list(_UNSCALED), []
        return found

    def merge_words(self, name, loras):
        # type: (str, List[str]) -> List[str]
        """Those of `loras` whose layers of the text encoder are left out of a bake into `name`: an
        Anima model's text encoder is a file of its own, or stays as it is in the checkpoint."""
        import folder_paths

        if self.family(name) != "anima":
            return []
        files = _files("loras")
        found = [(one, lora_names.file_of(one, files)) for one in loras]
        return [one for one, file in found if file and merging.reads_words(folder_paths.get_full_path("loras", file) or "")]

    def merge_path(self, kind, name, near, folder=merging.SUBFOLDER):
        # type: (str, str, str, str) -> str
        """Where a saved merge ("checkpoints") or a LoRA taken out ("loras") of that name goes:
        that folder (NyxDiffusion) of the checkpoints folder `near` is in, or the LoRA folder beside
        it (Stability Matrix's StableDiffusion and Lora, ComfyUI's checkpoints and loras); else
        the first folder of that kind outside the engine's own. Never into a folder of another
        program that was added (connect_folders): those are only read."""
        import folder_paths

        def inside(path, folder):
            return os.path.normcase(os.path.abspath(path)).startswith(os.path.normcase(os.path.abspath(folder)) + os.sep)

        beside = self._merge_folder(near) if near else "checkpoints"
        kind = beside if kind == "checkpoints" else kind  # a model loaded in parts stays among those
        added = set(folder for _, folder in getattr(self, "_connected", set()))
        folders = [folder for folder in folder_paths.get_folder_paths(kind) if os.path.isdir(folder) and folder not in added]
        source = folder_paths.get_full_path(beside, near) if near else None
        home = next((folder for folder in folder_paths.get_folder_paths(beside) if source and inside(source, folder)), None)
        home = None if home in added else home
        chosen = None
        if home and kind == beside:
            chosen = home
        elif home:
            parent = os.path.normcase(os.path.dirname(os.path.abspath(home)))
            chosen = next((folder for folder in folders if os.path.normcase(os.path.dirname(os.path.abspath(folder))) == parent), None)
        if chosen is None:
            own = getattr(folder_paths, "models_dir", "")
            chosen = next((folder for folder in folders if not (own and inside(folder, own))), folders[0] if folders else None)
        if chosen is None:
            raise RuntimeError("ComfyUI has no %s folder." % kind)
        return os.path.join(chosen, *(folder.split("/") if folder else []), name + ".safetensors")

    def _merge_part(self, name, clip):
        """(model, text encoder or None) of a checkpoint taken into a merge, loaded on its own
        and kept while the merges use it."""
        import comfy.sd
        import folder_paths

        kept = self._merge_parts.get(name)
        if kept is None or (clip and kept[1] is None):
            path = folder_paths.get_full_path("checkpoints", name)
            if not path:
                raise RuntimeError("The checkpoint %s is not in ComfyUI's checkpoints folder." % name)
            made = comfy.sd.load_checkpoint_guess_config(path, output_vae=False, output_clip=bool(clip))
            kept = (made[0], made[1] if clip else None)
            self._merge_parts[name] = kept
        return kept

    def _check_merge(self, names):
        """Refuse checkpoints that cannot be merged: those of the families loaded in parts, and
        two of different kinds (nyxdiffusion.mixing), before the others are loaded."""
        import folder_paths

        if len(names) == 1 and self.family(names[0]) == "anima":
            kept = merging.about_file(self.merge_source(names[0]))["precision"]
            if kept not in merging.PLAIN:
                raise RuntimeError("LoRAs are baked into a model kept in bf16, fp16 or fp32. %s is packed smaller (%s): take the full file of the same model." % (names[0], kept or os.path.splitext(names[0])[1].lstrip(".") or "?"))
            return
        for name in names:
            if self.family(name) == "anima":
                raise RuntimeError("Two Anima models cannot be mixed yet, nor a LoRA extracted from them: LoRAs can be baked into one.")
            if self.family(name):
                raise RuntimeError("Merging works with A1111-family checkpoints (SD 1.5, SDXL and the like), not with %s." % name)
        paths = [folder_paths.get_full_path("checkpoints", name) or name for name in names]
        for other in paths[1:]:
            why = mixing.problem(paths[0], other)
            if why:
                raise RuntimeError(why.replace("Mix in needs", "A merge needs").replace("Choose a second model", "Choose models"))

    def _merged(self, model, clip, recipe):
        """The model and the text encoder of a merge recipe (nyxdiffusion.merging), A being the
        loaded checkpoint: B (and C) added as patches, a share for each block, the LoRAs baked
        in last. Nothing is written; the patches are applied when the model is loaded."""
        names = [recipe["a"]] + ([recipe["b"]] if recipe["b"] else []) + ([recipe["c"]] if recipe["method"] == "difference" else [])
        self._check_merge(names)
        for name in list(self._merge_parts):
            if name not in names[1:]:
                del self._merge_parts[name]
        with_clip = recipe["clip"] > 0 and len(names) > 1
        parts = [self._merge_part(name, with_clip) for name in names[1:]]
        merged = model.clone()
        added = [part[0].get_key_patches("diffusion_model.") for part in parts]
        for key, patch in (added[0] if added else {}).items():
            share = merging.ratio_of(key[len("diffusion_model."):], recipe)
            if recipe["method"] == "sum":
                if share:
                    merged.add_patches({key: patch}, share, 1.0 - share)
            elif share:
                merged.add_patches({key: patch}, share, 1.0)
                if key in added[1]:
                    merged.add_patches({key: added[1][key]}, -share, 1.0)
        if with_clip and clip is not None:
            clip = clip.clone()
            share = recipe["clip"]
            words = [part[1].get_key_patches() for part in parts]
            for key, patch in words[0].items():
                if key.endswith(".position_ids") or key.endswith(".logit_scale"):
                    continue
                if recipe["method"] == "sum":
                    clip.add_patches({key: patch}, share, 1.0 - share)
                else:
                    clip.add_patches({key: patch}, share, 1.0)
                    if key in words[1]:
                        clip.add_patches({key: words[1][key]}, -share, 1.0)
        if recipe["loras"] and self.family(recipe["a"]) == "anima":
            for one in recipe["loras"]:
                before = sum(map(len, merged.patches.values()))
                # The words' encoder is no part of what is saved, so the pictures before it are made without it too.
                merged = self._with_loras(merged, None, [(one["name"], one["weight"])], {one["name"].lower(): one.get("made", "")})[0]
                if one["weight"] and sum(map(len, merged.patches.values())) == before:
                    raise RuntimeError("The LoRA %s has no layer of this model: baked in, it would change nothing." % one["name"])
        elif recipe["loras"]:
            merged, clip = self._with_loras(merged, clip, [(one["name"], one["weight"]) for one in recipe["loras"]])
        return merged, clip

    def save_merge(self, recipe, name, stopped, folder=merging.SUBFOLDER, precision=""):
        path = self.merge_path("checkpoints", name, recipe["a"], folder)

        def work():
            import comfy.model_base
            import comfy.model_sampling
            import comfy.sd
            import comfy.utils
            import torch

            self._for_pass({"merge": recipe})
            try:
                model, clip, vae = self._models(recipe["a"])
            finally:
                self._merge = None
            meta = merging.metadata(recipe)
            extra = {}
            rest = {}  # type: Dict[str, Any]
            if self.family(recipe["a"]):  # loaded in parts: the drawing model is saved, all else of its file as it is
                clip = vae = None
                source = comfy.utils.load_torch_file(self.merge_source(recipe["a"]), safe_load=True)
                rest = dict((key, source[key]) for key in merging.beside_drawing(source))
                del source
            # As ComfyUI's CheckpointSave keeps them: what kind of prediction the model makes.
            sampling_of = model.get_model_object("model_sampling")
            if model.model.model_type == comfy.model_base.ModelType.V_PREDICTION:
                meta["modelspec.predict_key"] = "v"
                extra["v_pred"] = torch.tensor([])
                if getattr(sampling_of, "zsnr", False):
                    extra["ztsnr"] = torch.tensor([])
            elif model.model.model_type == comfy.model_base.ModelType.EPS:
                meta["modelspec.predict_key"] = "epsilon"
            if isinstance(sampling_of, comfy.model_sampling.ModelSamplingContinuousEDM) and isinstance(sampling_of, comfy.model_sampling.V_PREDICTION):
                extra["edm_vpred.sigma_max"] = torch.tensor(sampling_of.sigma_max).float()
                extra["edm_vpred.sigma_min"] = torch.tensor(sampling_of.sigma_min).float()
            os.makedirs(os.path.dirname(path), exist_ok=True)
            part = path + ".part"
            # ComfyUI writes the numbers as they are in memory: turned into the precision asked for
            # on the way to the file.
            written = comfy.utils.save_torch_file
            comfy.utils.save_torch_file = lambda tensors, *others, **more: written(dict(merging.in_precision(tensors, precision), **rest), *others, **more)
            try:
                comfy.sd.save_checkpoint(part, merging.as_drawn(model, precision), merging.mixed_encoder(clip, precision) if clip is not None else None, vae, metadata=meta, extra_keys=extra)
                merging.put(part, path)
            finally:
                comfy.utils.save_torch_file = written
                if os.path.exists(part):
                    os.remove(part)
            return path

        made = self._on_queue(work, stopped)
        if made is None:
            raise RuntimeError("The merge was stopped before it was saved.")
        return made

    def extract_lora(self, tuned, base, rank, name, stopped, folder=merging.SUBFOLDER):
        path = self.merge_path("loras", name, tuned, folder)

        def work():
            import comfy.lora
            import comfy.utils
            import torch
            from comfy_extras.nodes_lora_extract import LORAType, calc_lora_model

            self._check_merge([tuned, base])
            self._merge_parts = {}
            tuned_model, tuned_clip = self._merge_part(tuned, True)
            base_model, base_clip = self._merge_part(base, True)
            try:
                difference = tuned_model.clone()
                for key, patch in base_model.get_key_patches("diffusion_model.").items():
                    difference.add_patches({key: patch}, -1.0, 1.0)
                found = calc_lora_model(difference, rank, "diffusion_model.", "diffusion_model.", {}, LORAType.STANDARD, bias_diff=False)
                words = tuned_clip.clone()
                for key, patch in base_clip.get_key_patches().items():
                    if not (key.endswith(".position_ids") or key.endswith(".logit_scale")):
                        words.add_patches({key: patch}, -1.0, 1.0)
                found = calc_lora_model(words.patcher, rank, "", "text_encoders.", found, LORAType.STANDARD, bias_diff=False)
                # The names the A1111 family's LoRAs have (kohya's), which ComfyUI reads too.
                known = comfy.lora.model_lora_keys_clip(tuned_clip.cond_stage_model, {})
                encoder_names = {}
                for lora_key, model_key in sorted(known.items(), key=lambda item: (not item[0].startswith(("lora_te1_", "lora_te2_")), item[0])):
                    if lora_key.startswith("lora_te") and isinstance(model_key, str):
                        encoder_names.setdefault(model_key[:-len(".weight")], lora_key)
            finally:
                self._merge_parts = {}
            made = {}
            for key in found:
                if not key.endswith(".lora_up.weight"):
                    continue
                stem = key[:-len(".lora_up.weight")]
                up, down = found[key], found.get(stem + ".lora_down.weight")
                if down is None or not float(up.abs().max()) or not float(down.abs().max()):
                    continue  # a weight the two checkpoints have alike: nothing to keep
                if stem.startswith("diffusion_model."):
                    named = "lora_unet_" + stem[len("diffusion_model."):].replace(".", "_")
                else:
                    named = encoder_names.get(stem[len("text_encoders."):])
                    if named is None:
                        continue
                made[named + ".lora_up.weight"] = up
                made[named + ".lora_down.weight"] = down
                made[named + ".alpha"] = torch.tensor(float(down.shape[0]))
            if not made:
                raise RuntimeError("The two checkpoints are the same: there is no difference to extract.")
            meta = {"ss_network_module": "networks.lora", "ss_network_dim": str(rank), "ss_network_alpha": str(rank),
                    "nyxdiffusion.extracted": json.dumps({"tuned": tuned, "base": base, "rank": rank})}
            os.makedirs(os.path.dirname(path), exist_ok=True)
            part = path + ".part"
            try:
                comfy.utils.save_torch_file(made, part, metadata=meta)
                merging.put(part, path)
            finally:
                if os.path.exists(part):
                    os.remove(part)
            return path

        made = self._on_queue(work, stopped)
        if made is None:
            raise RuntimeError("LoRA extraction was stopped before saving.")
        return made

    def _for_pass(self, params):
        """The Clip skip, the VAE and Cutoff of the pass about to run, from the request or the
        picture's settings; {} for the model's own (the tools of Fix)."""
        params = params if isinstance(params, dict) else {}
        value = params.get("clipSkip")
        self._clip_skip = int(value) if isinstance(value, int) and not isinstance(value, bool) and 0 < value <= 12 else 0
        self._cutoff = (sampling.clean(params.get("sampling")) or {}).get("cutoff")
        vae = params.get("vae")
        self._vae_choice = vae if isinstance(vae, str) else ""
        shift = params.get("shift")
        self._shift = float(shift) if isinstance(shift, (int, float)) and not isinstance(shift, bool) and shift > 0 else 0.0
        guidance = params.get("guidance")
        self._guidance = float(guidance) if isinstance(guidance, (int, float)) and not isinstance(guidance, bool) and guidance >= 0 else None
        self._prediction = params.get("prediction") if params.get("prediction") in PREDICTIONS else ""
        self._as_written = params.get("asWritten") is True
        self._change_caption = None
        merge = params.get("merge")
        self._merge = merge if isinstance(merge, dict) else None

    def vaes(self):
        # ComfyUI's vae folder holds the VAEs of audio and video models too: those are left out.
        return [name for name in sorted(_files("vae"), key=str.lower) if not re.search(r"audio|video", name, re.I)]

    def _chosen_vae(self, checkpoint, model, own):
        """The VAE the pass asked for in place of the checkpoint's own, loaded once and kept;
        one whose latent is not the model's is said, not used."""
        name = self._vae_choice
        if not name:
            return own
        import nodes

        if self._vae_loaded is None or self._vae_loaded[0] != name:
            if name not in _files("vae"):
                raise RuntimeError("The VAE %s is not in ComfyUI's vae folder." % name)
            self._vae_loaded = (name, nodes.VAELoader().load_vae(name)[0])
        vae = self._vae_loaded[1]
        wants = getattr(getattr(getattr(model, "model", None), "latent_format", None), "latent_channels", None)
        has = getattr(vae, "latent_channels", None)
        if wants is not None and has is not None and wants != has:
            raise RuntimeError("The VAE %s does not fit the model %s (its latent has %d channels, the model's %d): "
                               "choose another VAE, or the model's own." % (name, checkpoint, has, wants))
        return vae

    def _skipped(self, clip):
        """The text encoder reading its words from the layer the Clip skip says (ComfyUI's
        CLIPSetLastLayer). SDXL and its line and SD 2 already read the layer before the last: there
        1 and 2 are the model's own, as in reForge. The other families' encoders have no such layer
        to pick: it is left out, and the job says so."""
        if self._clip_skip < 1 or clip is None:
            return clip
        least = CLIP_SKIPS.get(type(getattr(clip, "cond_stage_model", None)).__name__)
        if least is None:
            if self._unread is not None:
                self._unread.append("This model has no Clip skip: it was left out.")
            return clip
        if self._clip_skip < least:
            return clip
        clip = clip.clone()
        clip.clip_layer(-self._clip_skip)
        return clip

    @staticmethod
    def _assembled(name, parts, gguf=None, said="The model %s needs %s named %s, in ComfyUI's %s folder."):
        """(model, text encoder, vae) of a model loaded in parts: what ComfyUI's own three
        loader nodes give (a .gguf model: ComfyUI-GGUF's, `gguf`). The encoder and the VAE are
        the first files whose names have the family's words; without one of them the model
        cannot be used, and that is said. A checkpoint gives what it has inside, and only what
        it lacks is taken from those files."""
        import nodes

        def beside(kind, words, what):
            found = part_named(_files(kind), words)
            if found is None:
                raise RuntimeError(said % (name, what, " or ".join(words), kind))
            return found

        whole = name in _files("checkpoints")
        path, has = None, set()  # type: Any, set
        if whole:
            import folder_paths

            path = folder_paths.get_full_path_or_raise("checkpoints", name)
            has = inside_of(tensors_of(path))
            if has == {"clip", "vae"}:
                return tuple(nodes.CheckpointLoaderSimple().load_checkpoint(name)[:3])
        encoders = [] if "clip" in has else [beside("text_encoders", words, "a text encoder") for words in parts.get("encoders") or (parts["encoder"],)]
        vae_file = None if "vae" in has else beside("vae", parts["vae"], "a VAE")
        clip = vae = None
        if has:
            import comfy.sd

            model, clip, vae = comfy.sd.load_checkpoint_guess_config(path, output_vae="vae" in has, output_clip="clip" in has,
                                                                     embedding_directory=folder_paths.get_folder_paths("embeddings"))[:3]
        elif whole:
            import comfy.sd

            model = comfy.sd.load_diffusion_model(path)
        elif name.lower().endswith(".gguf") and gguf is not None:
            model = gguf.load(name, parts.get("metadata"))
        elif parts.get("metadata"):
            import comfy.sd
            import comfy.utils
            import folder_paths

            state, said_there = comfy.utils.load_torch_file(folder_paths.get_full_path_or_raise("diffusion_models", name), return_metadata=True)
            model = comfy.sd.load_diffusion_model_state_dict(state, metadata=dict(said_there or {}, **parts["metadata"]))
        else:
            model = nodes.UNETLoader().load_unet(name, "default")[0]
        if len(encoders) > 1:
            clip = nodes.DualCLIPLoader().load_clip(encoders[0], encoders[1], parts["clip_type"], "default")[0]
        elif encoders:
            clip = nodes.CLIPLoader().load_clip(encoders[0], parts["clip_type"], "default")[0]
        if vae_file:
            vae = nodes.VAELoader().load_vae(vae_file)[0]
        return model, clip, vae

    def _assembled_other(self, name):
        """(model, text encoder, vae) of a model only the core knows, with the files that fit it or were chosen
        for it (_parts_beside). What is missing or does not go with it is said before anything is loaded."""
        import comfy.sd
        import folder_paths
        import nodes

        about = self._drawn_by_core(name)
        if about is None:
            raise RuntimeError("The model %s is not on disk any more." % name)
        whole = about["kind"] == "checkpoints"
        path = folder_paths.get_full_path_or_raise(about["kind"], name)
        has = inside_of(tensors_of(path)) if whole else set()
        chosen = self.parts_chosen().get(name) or {}
        encoders, kind, vae_file = self._parts_beside(name, about)
        own_clip, own_vae = "clip" in has and not chosen.get("encoders"), "vae" in has and not chosen.get("vae")
        model = clip = vae = None
        if not own_clip:
            if not encoders:
                raise RuntimeError("No text encoder for %s was found. ComfyUI reads its prompt with \"%s\". Put that text encoder into the "
                                   "text_encoders folder, or choose one under the model." % (name, about["reader"]))
            paths = [folder_paths.get_full_path_or_raise("text_encoders", one) for one in encoders]
            kind = kind or others.type_of(about["reader"], paths)
            if not kind and not any(others.wide_enough(about, one) for one in paths):
                raise RuntimeError("The text encoder %s does not fit the model %s: ComfyUI reads its prompt with \"%s\". Choose another one under the model."
                                   % (" + ".join(encoders), name, about["reader"]))
        if not own_vae:
            if not vae_file:
                raise RuntimeError("No VAE for %s was found: its latent is of the kind \"%s\". Put that VAE into the vae folder, or choose one under the model."
                                   % (name, about["latent"]))
            channels = others.vae_channels(folder_paths.get_full_path("vae", vae_file) or "")
            if channels and channels != about["channels"] and (channels, about["channels"]) != (32, 128):  # FLUX.2's are packed by four
                raise RuntimeError("The VAE %s does not fit the model %s: its latent has %d channels, the model's %d. Choose another one under the model."
                                   % (vae_file, name, channels, about["channels"]))
        if not own_clip:
            clip = comfy.sd.load_clip(ckpt_paths=paths, embedding_directory=folder_paths.get_folder_paths("embeddings"),
                                      clip_type=comfy.sd.CLIPType[kind or "STABLE_DIFFUSION"])
        if not own_vae:
            vae = nodes.VAELoader().load_vae(vae_file)[0]
        if whole:
            model, inner, inner_vae = comfy.sd.load_checkpoint_guess_config(path, output_vae=own_vae, output_clip=own_clip,
                                                                            embedding_directory=folder_paths.get_folder_paths("embeddings"))[:3]
            clip, vae = clip or inner, vae or inner_vae
        else:
            model = comfy.sd.load_diffusion_model(path)
        if hasattr(model, "model_options"):
            model.model_options[OTHER_MARK] = True  # its copies carry it on: a LoRA is read for it otherwise
        self._parts_loaded = dict(chosen)
        return model, clip, vae

    def _checkpoint_for(self, wanted):
        # type: (Any) -> str
        """The checkpoint to use: the one asked for when ComfyUI has it, else the current one."""
        names = self.models()
        if isinstance(wanted, str) and wanted in names:
            return wanted
        current = self.model()
        if not current:
            raise RuntimeError("ComfyUI has no checkpoints: put one into its models/checkpoints folder.")
        return current

    @staticmethod
    def _with_loras(model, clip, tags, blocks=None):
        """The model and the text encoder with the LoRAs of the prompt's tags on them; one named
        in `blocks` ({name in small letters: value}, nyxdiffusion.lora_blocks) on those blocks."""
        import comfy.sd

        if not tags:
            return model, clip
        files = _files("loras")
        for name, weight in tags:
            file_name = lora_names.file_of(name, files, _lora_aliases)
            if file_name is None:
                raise RuntimeError("The LoRA %s is not in ComfyUI's loras folder." % name)
            value = _blocks_of(name, weight, blocks)
            words = getattr(weight, "te", weight)  # the text encoder's own (lora_names.Weight)
            if value and value not in anima_blocks.CHOICES:
                model, clip = ComfyHost._lora_on_blocks(model, clip, file_name, weight, value, name)
            elif weight or words:
                for part in ComfyHost._lora_parts(file_name, model, clip, value, getattr(weight, "rank", None)):
                    model, clip = comfy.sd.load_lora_for_models(model, clip, part, float(weight), float(words))
        return model, clip

    @staticmethod
    def _lora_parts(file_name, model, clip, choice="", rank=None):
        """A LoRA of the loras folder as ComfyUI reads it, in parts that each change a layer of
        the model once (nyxdiffusion.lora_halves): one part for nearly every file, more for a
        file that names a layer under two names, so both halves are put on. Read each time, not
        kept: the file is mapped, not copied, so reading is quick, and a file kept open could
        not be replaced on Windows. One made for Anima 2B gets the numbers its blocks have in a
        2.9B model (nyxdiffusion.anima_blocks), `choice` being which of them the words say it is for.
        rank: only so many of its ranks (lora_names.fewer_ranks)."""
        import comfy.lora
        import comfy.lora_convert
        import comfy.utils
        import folder_paths

        path = folder_paths.get_full_path_or_raise("loras", file_name)
        state = _lora_state(path, file_name)
        tool = flux1.control_lora(file_name, state)
        if tool:
            raise RuntimeError("The LoRA %s is %s: it works from a second picture, which NyxDiffusion cannot give it yet. Remove it from the prompt." % (lora_name(file_name), tool))
        if flux3.needs_a_sampler(state):
            raise RuntimeError("The LoRA %s needs a sampler of its own, which NyxDiffusion does not have: with any other it draws noise. Remove it from the prompt." % lora_name(file_name))
        state = comfy.lora_convert.convert_lora(flux3.usual_names(flux1.usual_names(state)))
        key_map = comfy.lora.model_lora_keys_unet(model.model, {}) if model is not None else {}
        if clip is not None:
            key_map = comfy.lora.model_lora_keys_clip(clip.cond_stage_model, key_map)
        if (getattr(model, "model_options", None) or {}).get(OTHER_MARK):
            state = others.lora_names_for(state, key_map)
            if not others.changes_something(state, key_map):
                raise RuntimeError("The LoRA %s has no layer of this model: it would change nothing. Remove it from the prompt." % lora_name(file_name))
        built = getattr(getattr(getattr(model, "model", None), "model_config", None), "unet_config", None) or {}
        if built.get("image_model") == "anima":
            placed = anima_blocks.placed(state, built.get("num_blocks") or 0, model_index.read_safetensors_shapes(path)[0], lora_name(file_name), choice)
            if placed is not state:
                logging.info("[NyxDiffusion] The LoRA %s was made for Anima 2B: put on the same blocks of this 2.9B model.", file_name)
            state = placed
        found = [lora_names.fewer_ranks(part, rank) for part in lora_halves.parts(state, key_map)]
        if len(found) > 1:
            logging.info("[NyxDiffusion] The LoRA %s changes some layers under two names: both are put on, added up (%d parts).", file_name, len(found))
        return found

    @staticmethod
    def _block_weights(model, value, name):
        # type: (Any, str, str) -> Dict[str, float]
        """The weight of each block of this model for the value of a LoRA's lbw=."""
        config = getattr(getattr(model.model, "model_config", None), "unet_config", None) or {}
        mult = config.get("channel_mult")
        if not mult or "context_dim" not in config:
            raise RuntimeError("Block weights work with LoRAs of SD 1.5 and SDXL checkpoints, not on this model (%s)." % name)
        try:
            return lora_blocks.factors(value, "sdxl" if len(mult) == 3 else "sd15")
        except ValueError as error:
            raise RuntimeError("%s: %s" % (name, error))

    @staticmethod
    def _deltas(patches, strength, weight_of, weights=None):
        """The differences of a loaded LoRA on the model (masked_lora.deltas), each block's by its own weight when
        there are some (_block_weights)."""
        from . import masked_lora

        if weights is None:
            return masked_lora.deltas(patches, strength, weight_of)[0]
        by, found = {}, {}  # type: Dict[float, Dict[Any, Any]], Dict[str, Any]
        for key, patch in patches.items():
            target = key if isinstance(key, str) else key[0]
            by.setdefault(weights.get(merging.block_of(target[len("diffusion_model."):]), weights["BASE"]), {})[key] = patch
        for share, some in by.items():
            if share:
                found.update(masked_lora.deltas(some, strength * share, weight_of)[0])
        return found

    @staticmethod
    def _lora_on_blocks(model, clip, file_name, weight, value, name):
        """A LoRA put on with a weight of its own for each block (<lora:NAME:W:lbw=VALUE>): its
        patches, as ComfyUI's LoraLoader reads them, grouped by the block each one changes."""
        import comfy.lora

        weights = ComfyHost._block_weights(model, value, name)
        key_map = comfy.lora.model_lora_keys_unet(model.model, {})
        if clip is not None:
            key_map = comfy.lora.model_lora_keys_clip(clip.cond_stage_model, key_map)
        on_model, on_clip = [], []  # type: List[Tuple[float, Dict[Any, Any]]], List[Tuple[float, Dict[Any, Any]]]
        for part in ComfyHost._lora_parts(file_name, model, clip, rank=getattr(weight, "rank", None)):
            by_model, by_clip = {}, {}  # type: Dict[float, Dict[Any, Any]], Dict[float, Dict[Any, Any]]
            for key, patch in comfy.lora.load_lora(part, key_map).items():
                target = key if isinstance(key, str) else key[0]
                if target.startswith("diffusion_model."):
                    share = weights.get(merging.block_of(target[len("diffusion_model."):]), weights["BASE"])
                    by_model.setdefault(share, {})[key] = patch
                else:
                    by_clip.setdefault(weights["BASE"], {})[key] = patch
            on_model.extend(by_model.items())
            on_clip.extend(by_clip.items())
        model = model.clone()
        for share, patches in on_model:
            if share:
                model.add_patches(patches, weight * share)
        if clip is not None:
            clip = clip.clone()
            for share, patches in on_clip:
                if share:
                    clip.add_patches(patches, getattr(weight, "te", weight) * share)
        return model, clip

    @staticmethod
    def _krea_lora(what):
        # type: (str) -> Optional[str]
        """The LoRA Krea 2 follows a person ("look") or a pose ("pose") by; None: not on disk."""
        return part_named(_files("loras"), KREA_POSE if what == "pose" else KREA_LOOK)

    @staticmethod
    def _krea_seen(clip, text, pictures, what):
        """The words encoded with the pictures they are about, for a LoRA of Krea 2: as the nodes
        those LoRAs were taught for do it (comfyui-krea2edit, ComfyUI-Krea2-Ostris-Edit)."""
        import comfy.utils
        from comfy.text_encoders.krea2 import KREA2_TEMPLATE

        from . import prompt_syntax

        shown = []
        for one in pictures:
            side = one.movedim(-1, 1)
            across, down = side.shape[3], side.shape[2]
            # A person by the longer side, a pose by the area, each as its nodes do.
            share = min(1.0, KREA_SEEN[what] / (float(max(across, down)) if what == "look" else (across * down) ** 0.5))
            height, width = [max(16, int(round(length * share))) for length in side.shape[2:]]
            shown.append(comfy.utils.common_upscale(side, width, height, "area", "disabled").movedim(1, -1)[..., :3])
        mark = "<|vision_start|><|image_pad|><|vision_end|>"
        before = "Picture 1: " + mark if what == "pose" else mark * len(shown)
        return clip.encode_from_tokens_scheduled(clip.tokenize(before + prompt_syntax._plain(text), images=shown, llama_template=KREA2_TEMPLATE))

    def _krea_look(self, model, tags):
        """Krea 2 with its LoRA for a person, the reference pictures set beside the picture drawn
        and not under it: under it the frame of the reference comes over with the person."""
        name = self._krea_lora("look")
        if name is None:
            raise RuntimeError("Krea 2 can no longer follow a person. It needs the LoRA krea2_identity_edit in the loras folder.")
        files = _files("loras")
        if name not in [lora_names.file_of(tag, files, _lora_aliases) for tag, _ in tags]:  # twice, it draws noise
            model = self._with_loras(model, None, [(lora_name(name), 1.0)])[0]
        model = model.clone()
        model.set_model_post_input_patch(krea_beside)
        return model

    def _reading(self, looks, clip, vae, prompt, negative, positive, negative_c, family):
        """(positive, negative) with the reference pictures `looks` read beside the drawing, the way
        the family's own template does: FLUX.2 Klein as latents; Qwen-Image 2.1 by its text
        encoder too, so its words are encoded anew. Each at about a million pixels. With a "start"
        they are read from that share of the steps on, and the words alone lead before it."""
        import node_helpers

        if family == "qwenimage21":
            from comfy_extras import nodes_qwen

            images = dict(("image_%d" % (place + 1), edit_pixels(one["image"], *one["image"].size)) for place, one in enumerate(looks))
            seen = _v3(nodes_qwen.TextEncodeQwenImage21, clip, prompt, negative, vae, 1024, images)[:2]
        elif family == "h3image":
            seen = h3image_seen(clip, vae, prompt, [edit_pixels(one["image"], *one["image"].size) for one in looks])[0], negative_c
        elif family == "krea2":
            pixels = [edit_pixels(one["image"], *edit_size(*one["image"].size)) for one in looks]
            read = {"reference_latents": [vae.encode(one) for one in pixels], "reference_latents_method": "index"}
            seen = tuple(node_helpers.conditioning_set_values(self._krea_seen(clip, words, pixels, "look"), read) for words in (prompt, negative))
        else:
            step = 32 if family == "ideogram46" else 16
            read = [vae.encode(edit_pixels(one["image"], *edit_size(*one["image"].size, step=step))) for one in looks]
            seen = tuple(node_helpers.conditioning_set_values(one, {"reference_latents": read}, append=True) for one in (positive, negative_c))
        start = min(float(one.get("start") or 0.0) for one in looks)
        if not start:
            return seen
        # Just before the step at that share: on the line itself both would lead it.
        at = max(0.001, start - 0.01)
        return tuple(node_helpers.conditioning_set_values(before, {"start_percent": 0.0, "end_percent": at})
                     + node_helpers.conditioning_set_values(after, {"start_percent": at, "end_percent": 1.0})
                     for before, after in zip((positive, negative_c), seen))

    def _conditioning(self, request_model, prompt, negative, steps=25, mix=None, looks=None, change=None, sampler=None, hires=None):
        """(model, vae, positive, negative) for a prompt of the A1111 family's kind: its LoRA
        tags taken out and loaded, the rest encoded. A LoRA whose weight changes over the steps
        (nyxdiffusion.lora_steps) goes on the text encoder at its highest weight and on a clone of
        the model as a wrapper that adds it at each step's weight. A second checkpoint (`mix`) is
        mixed in before the LoRAs: after them it would thin them out by its share.
        `looks`: the references a model of EDIT_FAMILIES reads itself; the other models follow
        theirs elsewhere (_like, _like_anima).
        `change`: the pictures the words want changed, the one that is drawn anew first (edit).
        `sampler` and `hires` (the steps of a second pass) place the prompt's editing (prompt_syntax.schedule)."""
        from . import prompt_syntax

        checkpoint = self._checkpoint_for(request_model)
        family = self.family(checkpoint)
        looks = (looks or []) if family in READING_FAMILIES else []
        if looks and not (family in ideogram.CAPTIONED and ideogram.is_caption(split_loras(prompt)[0])):  # behind a caption it would break it
            prompt = "%s %s" % (prompt.rstrip(), LOOK_WORDS[min(2, len(looks))])
        model, clip, vae = self._models(checkpoint)
        model = sampled_as(model, self.family(checkpoint), self._shift, self._prediction)
        if family in sampling.SKIPPED_NEGATIVE:
            model = sampling.skipped_negative_patch(model, *sampling.SKIPPED_NEGATIVE[family], helpers=self._sampling_helpers())
        if family == ideogram.FAMILY:
            model = ideogram.Second(lambda: self._second_of(checkpoint)).apply(model)
        model = self._mixed(model, mix)
        bare = clip
        if self._unread is not None and family == ideogram.FAMILY and split_loras(negative)[0].strip():
            self._unread.append("Ideogram 4 does not read a negative prompt: it was left out.")
        if family in ideogram.CAPTIONED and not self._as_written:
            if self._unread is not None:
                self._unread += prompt_syntax.weights_unread(split_loras(prompt)[0])
            pictures = change or [one["image"] for one in looks]
            prompt = self._captioned(checkpoint, bare, prompt, steps, pictures if family == ideogram.NEXT else ())
        model, (positive, negative_c) = self._worded(model, clip, prompt, negative, steps, sampler, hires)
        guidance = self.guidance_of(checkpoint, self._guidance)
        if guidance is not None:
            import node_helpers

            positive, negative_c = [node_helpers.conditioning_set_values(one, {"guidance": guidance}) for one in (positive, negative_c)]
        if looks:
            if family in ("qwenimage21", "krea2", "h3image"):  # its encoder reads the pictures with the words, under the same LoRAs
                bare = self._with_loras(None, clip, split_loras(prompt)[1])[1]
            if family == "krea2":
                model = self._krea_look(model, split_loras(prompt)[1])
            # Read with the pictures, the words are one text for all the steps.
            words = [prompt_syntax.still(split_loras(one)[0], steps, bare, self._unread) for one in (prompt, negative)]
            positive, negative_c = self._reading(looks, bare, vae, words[0], words[1], positive, negative_c, family)
        return model, vae, positive, negative_c

    _unread = None  # type: Optional[List[str]]  # gets what of the prompt was left out, while a picture is generated

    _captions = {}  # type: Dict[Tuple[str, str], str]  # (model, words): the caption written of them

    _change_caption = None  # type: Optional[str]  # the caption written of the words and the reference pictures of this pass

    _spot = None  # type: Any  # (the piece of a picture, the box of the spot in it, whether it is a whole side) that the words of a masked pass are for

    _as_written = False  # the request's "asWritten": no caption is written of the prompt (_for_pass)

    def caption_of(self, name, prompt):
        # type: (str, str) -> Optional[str]
        """The caption that was written of a prompt for this model, to keep with the picture; None when none was."""
        words = split_loras(prompt)[0].strip()
        made = self._captions.get((name, words))
        return made if made != words else None

    def _laid_out(self, name, request, width, height):
        # type: (str, Dict[str, Any], int, int) -> str
        """The caption of a request with regions (ideogram.with_regions)."""
        from . import prompt_syntax, regions

        given, steps = request["regions"], int(request.get("steps") or 25)
        prompt = split_loras(str(request.get("prompt") or ""))[0].strip()
        if any(len(prompt_syntax.ranges(text, steps)) > 1 for text in [prompt] + list(given["prompts"]) if not ideogram.is_caption(text)):
            raise RuntimeError("Words that change over the steps do not go together with regions on Ideogram 4: remove one of the two.")
        words = prompt if ideogram.is_caption(prompt) else ideogram.bare(prompt_syntax._plain(prompt))
        places = ideogram.boxes(regions.hard_masks(given, max(1, width // 8), max(1, height // 8)), self.family(name))
        caption = None if self._as_written else self.caption_of(name, prompt)
        return ideogram.with_regions(words, caption, [ideogram.bare(prompt_syntax._plain(text)) for text in given["prompts"]], places)

    def _captioned(self, name, clip, prompt, steps, pictures=()):
        # type: (str, Any, str, int, Any) -> str
        """The prompt with its plain words written out as a caption (ideogram.write_caption), its LoRA tags kept.
        Words that are a caption, change over the steps or give none stay as they are, and so do all of them with
        the request's "asWritten". With `pictures` the caption is of a change (ideogram.write_change)."""
        from . import prompt_syntax

        words = split_loras(prompt)[0].strip()
        if not words or ideogram.is_caption(words) or len(prompt_syntax.ranges(words, steps)) > 1:
            return prompt
        if pictures:
            made = ideogram.write_change(clip, ideogram.bare(prompt_syntax._plain(words)), [edit_pixels(one, one.width, one.height) for one in pictures])
            self._change_caption = made
            return " ".join([made or words] + re.findall(r"<[^<>]+>", prompt))
        if self._spot is not None:  # a spot in a picture: its own each time, not kept
            plain = ideogram.bare(prompt_syntax._plain(words))
            made = ideogram.of_place(plain) if self._spot[2] and self.family(name) == ideogram.NEXT else ideogram.write_caption(clip, plain, self._spot[:2])
            tags = " ".join(re.findall(r"<[^<>]+>", prompt))
            return " ".join(one for one in (made or words, tags) if one)
        if (name, words) not in self._captions:
            made = ideogram.write_caption(clip, ideogram.bare(prompt_syntax._plain(words)), family=self.family(name))
            if len(self._captions) > 200:
                self._captions.clear()
            self._captions[(name, words)] = made or words
        tags = " ".join(re.findall(r"<[^<>]+>", prompt))
        return " ".join(one for one in (self._captions[(name, words)], tags) if one)

    def _second_of(self, name):
        # type: (str) -> Any
        """The model without words that goes with an Ideogram 4 model, kept on that one and let go of with it."""
        from . import gguf_models
        import nodes

        packed = [one for one in gguf_models.files() if family_of(gguf_models.path_of(one) or "") == ideogram.FAMILY] if self.gguf().installed() else []
        file = ideogram.second_for(name, _files("diffusion_models") + packed)
        if file is None:
            raise RuntimeError("The model %s needs its second model, named unconditional, in the diffusion_models folder. Without it only CFG 1 works." % name)
        words = self._loaded[1]
        if getattr(words, "nyxd_second", (None,))[0] != file:
            words.nyxd_second = (None,)
            words.nyxd_second = (file, self.gguf().load(file) if file.lower().endswith(".gguf") else nodes.UNETLoader().load_unet(file, "default")[0])
        return words.nyxd_second[1]

    def _worded(self, model, clip, prompt, negative, steps, sampler=None, hires=None):
        """(the model with the LoRAs of the words on it, (positive, negative) encoded)."""
        from . import lora_steps

        try:
            blocks = lora_blocks.of_prompt(prompt)
        except ValueError as error:
            raise RuntimeError(str(error))
        tags, over = lora_steps.apart(prompt, int(steps or 25))
        text = split_loras(prompt)[0]
        model, clip = self._with_loras(model, clip, tags, blocks)
        if over:
            model, clip = self._over_steps(model, clip, over, blocks)
        from . import prompt_syntax

        steps = int(steps or 25)
        negative = split_loras(lora_steps.flat(negative, steps))[0]
        calls = prompt_syntax.calls_of(sampler)
        first, second = steps * calls, None if hires is None else int(hires) * calls
        # Cutoff on the positive words alone, as sd-webui-cutoff by default.
        return model, (prompt_syntax.encode(clip, text, first, self._cutoff, composed=True, said=self._unread, hires=second),
                       prompt_syntax.encode(clip, negative, first, said=self._unread, hires=second))

    @staticmethod
    def _over_steps(model, clip, over, blocks=None):
        """The LoRAs whose weight changes over the steps (lora_steps.apart): on the text encoder alone at the
        weight of their tags, and on a clone of the model as differences added at each step's weight
        (nyxdiffusion.lora_steps.OverSteps)."""
        import comfy.lora
        import comfy.sd
        import comfy.utils

        from . import lora_steps, masked_lora

        files = _files("loras")
        patched = model.clone()
        keys = comfy.lora.model_lora_keys_unet(patched.model, {})
        loras = []
        for name, schedule, *own in over:
            file_name = lora_names.file_of(name, files, _lora_aliases)
            if file_name is None:
                raise RuntimeError("The LoRA %s is not in ComfyUI's loras folder." % name)
            weight = own[0] if own else None
            words = weight.te if weight is not None else max(one for _, one in schedule)
            value = _blocks_of(name, weight, blocks)
            weights = ComfyHost._block_weights(patched, value, name) if value and value not in anima_blocks.CHOICES else None
            if weights is not None:
                words *= weights["BASE"]
            parts = []
            for part in ComfyHost._lora_parts(file_name, patched, clip, value, getattr(weight, "rank", None)):
                if words:
                    clip = comfy.sd.load_lora_for_models(None, clip, part, 0.0, words)[1]
                parts.append(ComfyHost._deltas(comfy.lora.load_lora(part, keys, log_missing=False), 1.0,
                                               lambda key: comfy.utils.get_attr(patched.model, key), weights))
            found = masked_lora.merged(parts)
            if not found and weights is None:
                raise RuntimeError("The LoRA %s does not fit this checkpoint." % name)
            loras.append((found, schedule))
        made = lora_steps.OverSteps(loras, lora_steps.share_from_options())
        patched.set_model_unet_function_wrapper(made.wrapper(patched.model, patched.model_options.get("model_function_wrapper")))
        return patched, clip

    def _regional(self, model, positive, negative, request, width, height, hires=None):
        """(model, positive, negative) for the regions of a request (nyxdiffusion.regions): each
        region's words encoded by the same text encoder, with the prompt's LoRAs, as the base's.
        A UNet gets attention patches on a clone; a diffusion transformer gets the regions' words
        joined to the base's conditioning and an attention override on a clone. As they were
        when the request has no regions. hires: as _conditioning's."""
        given = request.get("regions")
        if not given:
            return model, positive, negative

        from . import regions

        name = self._checkpoint_for(request.get("model"))
        if self.family(name) and self.family(name) not in REGION_FAMILIES:
            raise RuntimeError("Regions of the frame work on SDXL, Anima, Z-Image, FLUX.1, FLUX.2 Klein, FLUX.3 Klein, Krea 2, MOSS-Image, MiniMax H3 Image, Chroma, ERNIE-Image, Ideogram 4 and Qwen-Image for now, not on %s." % name)
        _, clip, _ = self._models(name)
        from . import lora_steps

        # A LoRA over the steps is on the text encoder at its highest weight, as for the base.
        steps = int(request.get("steps") or 25)
        _, clip = self._with_loras(model, clip, split_loras(lora_steps.flat(str(request.get("prompt") or ""), steps))[1],
                                   lora_blocks.of_prompt(str(request.get("prompt") or "")))
        from . import prompt_syntax

        def conditioning(text):
            text = split_loras(text)[0]
            calls = prompt_syntax.calls_of(request.get("sampler"))
            return prompt_syntax.encode(clip, text, steps * calls, said=self._unread, hires=None if hires is None else int(hires) * calls) if text.strip() else None

        from . import masked_lora

        family = self.family(name)
        wanted = any(masked_lora.split_tags(text)[1] for text in given["prompts"])
        if family:
            if wanted:
                raise RuntimeError("A LoRA for one region works on UNet models (SDXL and the like) for now, not on %s." % family)
            if family in ideogram.CAPTIONED:  # its own way to lay a picture out: no attention is touched
                return model, conditioning(self._laid_out(name, request, width, height)), negative
            return self._joint_regional(family, model, positive, negative, given, width, height, conditioning)

        def encoded(text, found=None):
            if found:
                with masked_lora.Unmasked(clip.cond_stage_model, found):
                    made = conditioning(text)
            else:
                made = conditioning(text)
            return made

        patched = model.clone()
        loras = self._region_loras(patched, clip, given) if wanted else None
        positive_regions = [encoded(text, loras[1][number] if loras else None) for number, text in enumerate(given["prompts"])]
        if any(one is None for one in positive_regions):
            raise RuntimeError("A region has no prompt.")
        negative_regions = [encoded(text) for text in given["negatives"]]
        # Words that change over the steps, the regions' own among them: a set of the regions'
        # words for each stretch of the steps.
        words = {}

        def over_steps(kind, base, others):
            if not any(prompt_syntax.has_steps(one) for one in others):
                words[kind] = [one[0][0] if one else None for one in others]
                return base
            made = []
            for tensor, extra, mine in prompt_syntax.crossed(base, others):
                number = kind if kind not in words else len(words) + 2
                words[number] = [one[0] if one else None for one in mine]
                made.append([tensor, dict(extra, **{regions.SET_KEY: number})])
            return made

        positive = over_steps(0, positive, positive_regions)
        negative = over_steps(1, negative, negative_regions)
        until = None
        if given["bound"] > 0 and given["until"] < 1.0:
            until = float(patched.get_model_object("model_sampling").percent_to_sigma(given["until"]))
        masks = regions.masks(given, max(1, width // 8), max(1, height // 8))
        made = regions.Regions(masks, words.pop(0), words.pop(1), strength=given["strength"], bound=given["bound"], bound_until=until, more=words)
        made.apply(patched, patched.model.diffusion_model)
        if words:
            regions.follow_sets(patched, made)
        if loras:
            inside = masked_lora.MaskedLoras(masks, loras[0], regions=made)
            patched.set_model_unet_function_wrapper(inside.wrapper(patched.model, patched.model_options.get("model_function_wrapper")))
        return patched, positive, negative

    @staticmethod
    def _region_loras(patched, clip, given):
        """For each region, the differences of its LoRA tags on the model and on the text
        encoder (nyxdiffusion.masked_lora), loaded with ComfyUI's own LoRA loader; a file that
        names a layer under two names gives both halves (nyxdiffusion.lora_halves)."""
        import comfy.lora
        import comfy.lora_convert
        import comfy.utils
        import folder_paths

        from . import masked_lora

        files = _files("loras")

        def find(name):
            file_name = lora_names.file_of(name, files, _lora_aliases)
            return folder_paths.get_full_path("loras", file_name) if file_name else None

        files = masked_lora.lora_files(given["prompts"], find)
        unet_keys = comfy.lora.model_lora_keys_unet(patched.model, {})
        clip_keys = comfy.lora.model_lora_keys_clip(clip.cond_stage_model, {})
        on_unet, on_clip, loaded = [], [], {}
        for region in files:
            unet_parts, clip_parts = [], []
            for path, weight in region:
                if path not in loaded:
                    state = comfy.lora_convert.convert_lora(flux3.usual_names(flux1.usual_names(_lora_state(path, os.path.basename(path)))))
                    loaded[path] = (lora_halves.parts(state, unet_keys), lora_halves.parts(state, clip_keys))
                unet_halves, clip_halves = loaded[path]
                value = _blocks_of("", weight)
                weights = ComfyHost._block_weights(patched, value, lora_name(os.path.basename(path))) if value and value not in anima_blocks.CHOICES else None
                found = masked_lora.merged([ComfyHost._deltas(comfy.lora.load_lora(part, unet_keys, log_missing=False), weight,
                                                              lambda key: comfy.utils.get_attr(patched.model, key), weights)
                                            for part in (lora_names.fewer_ranks(one, weight.rank) for one in unet_halves)])
                if not found and weights is None:
                    raise RuntimeError("The LoRA %s does not fit this checkpoint." % os.path.basename(path))
                unet_parts.append(found)
                clip_parts.append(masked_lora.merged([masked_lora.deltas(comfy.lora.load_lora(part, clip_keys, log_missing=False), weight.te * (1.0 if weights is None else weights["BASE"]),
                                                                         lambda key: comfy.utils.get_attr(clip.cond_stage_model, key))[0]
                                                      for part in (lora_names.fewer_ranks(one, weight.rank) for one in clip_halves)]))
            on_unet.append(masked_lora.merged(unet_parts))
            on_clip.append(masked_lora.merged(clip_parts))
        return on_unet, on_clip

    @staticmethod
    def _joint_regional(family, model, positive, negative, given, width, height, conditioning):
        """Regions on a diffusion transformer: the base's and the regions' words joined into one
        conditioning, in that order, and regions.JointRegions on a clone of the model, told who
        each text token belongs to and where each picture token is. Words that change over the
        steps, the regions' own among them, make one such conditioning for each stretch of them."""
        import math

        import torch

        from . import prompt_syntax, regions

        diffusion = model.model.diffusion_model
        adapted = {}  # Anima's words through its adapter, once for each text

        def parts(tensor, extra):
            """The text tensor of a conditioning and the rest of it; tokens the encoder masked
            out are left out, and Anima's words go through its own adapter here, one part at a
            time, so that each part is as long as its words."""
            whole, extra = tensor, dict(extra)
            mask = extra.pop("attention_mask", None)
            if mask is not None:
                keep = mask.reshape(-1).bool().to(tensor.device)
                if keep.shape[0] == tensor.shape[1]:
                    tensor = tensor[:, keep]
            if family == "anima" and extra.get("t5xxl_ids") is not None:
                ids = extra.pop("t5xxl_ids")
                weights = extra.pop("t5xxl_weights", None)
                if id(whole) in adapted:
                    return adapted[id(whole)], extra
                device = next(diffusion.llm_adapter.parameters()).device
                dtype = next(diffusion.llm_adapter.parameters()).dtype
                with torch.no_grad():
                    out = diffusion.preprocess_text_embeds(
                        tensor.to(device=device, dtype=dtype), ids.unsqueeze(0).to(device),
                        t5xxl_weights=None if weights is None else weights.unsqueeze(0).unsqueeze(-1).to(device=device, dtype=dtype))
                tensor = adapted[id(whole)] = out[:, :ids.shape[-1]].cpu()
            if family == "h3image":
                # Its words go through a small transformer of their own first: each part alone here, so
                # that one region's words do not read another's. The model takes them as they are then.
                extra.pop("minimax_token_tags", None)  # which of them are a picture's: none is
                if id(whole) not in adapted:
                    import comfy.model_management

                    comfy.model_management.load_models_gpu([model])
                    with torch.no_grad():
                        adapted[id(whole)] = diffusion.preprocess_text_embeds(
                            tensor.to(device=model.load_device, dtype=model.model.get_dtype_inference())).cpu()
                tensor = adapted[id(whole)]
            return tensor, extra

        def joined(tensor, extra, others):
            first, extra = parts(tensor, extra)
            pieces, lengths = [first], [first.shape[1]]
            for made in others:
                if made is None:
                    lengths.append(0)
                    continue
                tensor, _ = parts(*made)
                pieces.append(tensor.to(first.dtype))
                lengths.append(tensor.shape[1])
            whole = torch.cat(pieces, 1)
            front = back = 0
            if family == "flux2klein":
                front = max(0, 512 - whole.shape[1])          # FLUX.2 pads its text in front, to 512
            elif family == "zimage":
                multiple = getattr(diffusion, "pad_tokens_multiple", None) or 1
                back = (-whole.shape[1]) % multiple           # Z-Image pads its caption behind
            elif family == "anima":
                back = max(0, 512 - whole.shape[1])           # as Anima's adapter pads, done here
                whole = torch.nn.functional.pad(whole, (0, 0, 0, back))
            return whole, extra, regions.text_owners(lengths, front, 0 if family == "anima" else back) + ([regions.BASE] * back if family == "anima" else [])

        if any(not str(text).strip() for text in given["prompts"]):
            raise RuntimeError("A region has no prompt.")
        owners = {}
        flux_3 = str(family).startswith("flux3klein")
        apart = []  # FLUX.3's joined words with the length of each part

        def over_steps(kind, base, texts):
            made = []
            others = [conditioning(text) if str(text).strip() else None for text in texts]
            for entry in prompt_syntax.crossed(base, others):
                whole, extra, mine = joined(*entry)
                if flux_3:
                    apart.append((whole, [mine.count(one) for one in range(regions.BASE, len(texts))]))
                # Texts of one length share a set: what is seen goes by the places alone.
                number = kind if owners.setdefault(kind, mine) == mine else \
                    next((one for one, found in owners.items() if one > 1 and found == mine), max(1, *owners) + 1)
                owners[number] = mine
                made.append([whole, extra if number == kind else dict(extra, **{regions.SET_KEY: number})])
            return made

        positive = over_steps(0, positive, given["prompts"])
        negative = over_steps(1, negative, given["negatives"])
        # The picture is cut into tokens of 16 × 16 pixels in all of them but MiniMax H3 Image; Z-Image pads their count.
        side = 32.0 if family == "h3image" else 16.0
        rows, columns = int(math.ceil(height / side)), int(math.ceil(width / side))
        tokens = rows * columns
        if family == "zimage":
            multiple = getattr(diffusion, "pad_tokens_multiple", None) or 1
            tokens += (-tokens) % multiple
        # Anima reads its words in a cross-attention of its own: there, leaning a picture token
        # towards its region's words (strength) breaks the picture into smears even at 0.25,
        # where FLUX.2 and Z-Image take it well. It is not used with Anima, as `bound` is not.
        strength = 0.0 if family == "anima" else given["strength"]
        made = regions.JointRegions(regions.masks(given, columns, rows),
                                    owners, picture_tokens=tokens, strength=strength, picture_first=flux_3 or family in ("mossimage", "ernie"))
        patched = model.clone()
        (made.apply_by_mask if family == "ernie" else made.apply)(patched)
        if flux_3:
            flux3.ApartWords(apart).apply(patched)
        if len(owners) > 2:
            regions.follow_sets(patched, made)
        return patched, positive, negative

    def _sample(self, model, positive, negative, latent, request, seed, denoise=1.0, subseed=None, strength=0.0, switch=None,
                early=None, resume=None, seeds=None, subseeds=None, turns=0, apart=None, drawn_by=None):
        """What ComfyUI's own KSampler does, with two additions: how far it has got is kept for
        the page, and the noise can be a mix of the noises of two seeds, which is how a picture
        "like" the one of a seed is made.

        early (a share of the steps): stop there, with a sampler of EARLY_SAMPLERS; what comes
        back is the guess of the clean picture at that step, and self._kept what going on needs
        (None when it ran to the end: another sampler, a second checkpoint or a mask). resume
        (such a self._kept): go on from where that stopped, to the picture one run would give.
        seeds (and subseeds, with a variation): a batch of pictures, one for each, `seed` the first
        (nyxdiffusion.batching); each starts from the noise its seed gives alone, and the caller
        has _NoisePerPicture on for the noise of the steps. turns: a masked pass whose spot is brought to
        agree with what is around it, so many turns before each step (nyxdiffusion.around). apart: the references
        whose own noise the picture must not start from (noise_apart). drawn_by: the noise of the A1111 family
        (nyxdiffusion.a1111_noise), begun here for a request with that sampling option. request["whole"]: all the
        steps are run at any strength, as that family's Hires steps are."""
        a1111 = (request.get("sampling") or {}).get("a1111noise")
        if a1111 and drawn_by is None and resume is None:
            with a1111_noise.Drawn(a1111, seeds or [seed], subseeds or ([subseed] if subseed is not None else None), strength, starts=request.get("starts")) as drawn_by:
                return self._sample(model, positive, negative, latent, request, seed, denoise, subseed, strength, switch, early, resume,
                                    seeds, subseeds, turns, apart, drawn_by)
        import comfy.sample
        import comfy.utils
        import latent_preview

        import torch

        from . import prompt_syntax

        # A spot brought to agree in turns asks the model more often: its words go by the noise level.
        calls = 1 if turns else prompt_syntax.calls_of(request.get("sampler"))
        model = prompt_syntax.with_steps(model, positive, negative, calls=calls)

        # An empty latent is made as SD has it (4 channels, an eighth of the picture); ComfyUI
        # turns it into what the model has, as it does for its own empty-latent nodes.
        try:
            latent_image = comfy.sample.fix_empty_latent_channels(model, latent["samples"], 8)
        except TypeError:  # an older ComfyUI, with no size to tell
            latent_image = comfy.sample.fix_empty_latent_channels(model, latent["samples"])
        # The picture is the last of the batch; reference pictures, when there are any, stand
        # before it (_like). Its noise is the noise of its seed alone, with or without them.
        own = latent_image[-1:]

        def drawn(one):
            return comfy.sample.prepare_noise(own, noise_apart(one, apart) if apart else int(one))

        def begun(one):
            """The noise of a seed; "more like" a picture with variations: moved by them first, in their order."""
            noise = drawn(one)
            for share, other in request.get("starts") or []:
                noise = _slerp(noise, drawn(other), float(share))
            return noise

        if drawn_by is not None:
            noise = drawn_by.first(own, model, float(denoise))
        elif seeds is not None and len(seeds) > 1:
            # A batch: each picture's own noise (the noise of its steps: _NoisePerPicture).
            noises = [begun(one) for one in seeds]
            if subseeds is not None and strength > 0:
                noises = [_slerp(one, drawn(other), float(strength)) for one, other in zip(noises, subseeds)]
            noise = torch.cat(noises)
        else:
            noise = begun(seed)
            if subseed is not None and strength > 0:
                noise = _slerp(noise, drawn(subseed), float(strength))
        if latent_image.shape[0] > 1 and noise.shape[0] < latent_image.shape[0]:
            noise = torch.cat([comfy.sample.prepare_noise(latent_image[:-1], seed_after(seed, 1)), noise])
        # full: the steps the schedule is made for; steps: those of them that are run.
        full, steps = int(request["steps"]), steps_for(request["steps"], float(denoise))
        if request.get("whole"):
            full, steps = max(1, int(full / min(0.999, max(0.01, float(denoise))))) if denoise < 1 else full, full
        shown = latent_preview.prepare_callback(model, steps)
        # The guess of the clean picture at each step, for the page (nyxdiffusion.live). It never
        # stands in the way of the pass: a family whose latent is not read so shows none.
        look = {"format": model.get_model_object("latent_format") if self.live.wants() else None}
        pictures = len(seeds) if seeds is not None else 1

        def callback(step, x0, x, total_steps):
            self._part = min(1.0, (step + 1) / float(max(1, total_steps)))
            self._steps = (step + 1, total_steps)
            stages.counted(step + 1, total_steps)
            frame = None
            if look["format"] is not None:
                try:
                    frame = live.of_latent(x0, look["format"], pictures)
                except Exception:  # noqa: BLE001 - the picture is made whether or not it is shown
                    logging.warning("[NyxDiffusion] The steps of this picture cannot be shown.", exc_info=True)
                if frame is None:
                    look["format"] = None
            self.live.step(step + 1, total_steps, frame)
            shown(step, x0, x, total_steps)

        self._part = 0.0
        stages.counted(0, 1)
        self._kept = None
        quiet = not comfy.utils.PROGRESS_BAR_ENABLED
        family = self._drawing_family()
        ratio = getattr(model.get_model_object("latent_format"), "spacial_downscale_ratio", 8)
        model = size_shifted(model, family, latent_image.shape[-1] * ratio, latent_image.shape[-2] * ratio)
        # DeepCache and Spectrum keep what the steps before worked out: a picture carried on
        # would start without it, so a sheet with either is made whole at once.
        parts = (early is not None or resume is not None) and switch is None and latent.get("noise_mask") is None \
            and request["sampler"] in EARLY_SAMPLERS and not set(sampling.REMEMBERING) & set(request.get("sampling") or {})
        if resume is not None and not parts:
            raise RuntimeError("This picture cannot resume from where it stopped: make it again.")
        held = {}

        def chosen(sigmas):
            """The sampler to run on the schedule `sigmas`: ComfyUI's own, or one that stops
            early or goes on (_part_sampler)."""
            import comfy.samplers

            if turns:
                return around.sampler(comfy.samplers.sampler_object(request["sampler"]), turns, seed)
            if not parts:
                return comfy.samplers.sampler_object(request["sampler"])
            held["sampler"] = _part_sampler(request["sampler"], at=None if resume is not None else early_step(len(sigmas) - 1, early),
                                            state=resume)
            return held["sampler"]

        def kept(samples):
            if early is not None and held.get("sampler") is not None:
                self._kept = held["sampler"].kept
            return samples

        if request["scheduler"] == "align_your_steps_32":
            # reForge's schedule (nyxdiffusion/reforge_samplers, own engine only) has a table for
            # SDXL and one for SD 1.5, chosen by the model as Align Your Steps' are.
            from . import reforge_samplers

            kind = ays_model_type(type(model.model.model_config).__name__)
            if kind is None:
                raise RuntimeError("Align Your Steps 32 is made for SD 1.5 and SDXL; with this model choose another schedule.")
            reforge_samplers.AYS_SDXL = kind == "SDXL"
        # reForge's Discard penultimate sigma (sampling option "discardsigma"): the schedule is
        # made for one step more and its last step but one left out. ComfyUI does that by itself
        # for the samplers it knows to need it (DPM2 and the like); for those nothing changes.
        import comfy.samplers

        discard = "discardsigma" in (request.get("sampling") or {})             and request["sampler"] not in comfy.samplers.KSampler.DISCARD_PENULTIMATE_SIGMA_SAMPLERS
        more = 1 if discard else 0

        def dropped(sigmas):
            return torch.cat([sigmas[:-2], sigmas[-1:]]) if discard and len(sigmas) > 2 else sigmas

        if switch is not None and (family or request["scheduler"] in SIGMA_SCHEDULES or request["scheduler"] in SET_SCHEDULES):
            raise RuntimeError("Continuing with a second checkpoint works with A1111-family checkpoints and the usual schedules.")
        if own_schedule(family):
            # FLUX.2 and Ideogram 4 have a schedule of their own, set by the size of the picture: what the
            # Flux2Scheduler and Ideogram4Scheduler nodes give. A pass over an existing picture runs its last steps.
            import comfy.samplers

            ratio = getattr(model.get_model_object("latent_format"), "spacial_downscale_ratio", 8)
            sigmas = {"flux2": flux2_sigmas, "ideogram4": ideogram.sigmas, "ideogram46": ideogram.sigmas_46}[own_schedule(family)](full, steps, latent_image.shape[-1] * ratio, latent_image.shape[-2] * ratio, discard)
            return kept(comfy.sample.sample_custom(model, noise, float(request["cfg"]), chosen(sigmas),
                                                   sigmas, positive, negative, latent_image, noise_mask=latent.get("noise_mask"),
                                                   callback=callback, disable_pbar=quiet, seed=int(seed)))
        if request["scheduler"] in SET_SCHEDULES:
            if family != SET_SCHEDULES[request["scheduler"]][0]:
                raise RuntimeError("This schedule is made for Qwen-Image 2.1 Turbo; with this model choose another schedule.")
            import comfy.samplers

            sigmas = dropped(torch.tensor(set_sigmas(request["scheduler"], full + more, steps + more), dtype=torch.float32))
            return kept(comfy.sample.sample_custom(model, noise, float(request["cfg"]), chosen(sigmas),
                                                   sigmas, positive, negative, latent_image, noise_mask=latent.get("noise_mask"),
                                                   callback=callback, disable_pbar=quiet, seed=int(seed)))
        if request["scheduler"] in SIGMA_SCHEDULES:
            # A schedule ComfyUI has as a node. The node takes the share of its steps that the
            # strength is, as steps_for does.
            import comfy.samplers

            node = _schedule_node(request["scheduler"])
            if node is None:
                raise RuntimeError("This ComfyUI has no %s schedule." % request["scheduler"])
            if request["scheduler"] == "align_your_steps":
                kind = ays_model_type(type(model.model.model_config).__name__)
                if kind is None:
                    raise RuntimeError("Align Your Steps is made for SD 1.5 and SDXL; with this model choose another schedule.")
                made = node.execute(kind, max(1, full) + more, min(1.0, float(denoise)))
            else:
                made = node.execute(1.20, max(2, full) + more, min(1.0, float(denoise)))
            sigmas = dropped(getattr(made, "result", made)[0])
            return kept(comfy.sample.sample_custom(model, noise, float(request["cfg"]), chosen(sigmas),
                                                   sigmas, positive, negative, latent_image, noise_mask=latent.get("noise_mask"),
                                                   callback=callback, disable_pbar=quiet, seed=int(seed)))
        if switch is not None:
            # Two stages on one schedule, as KSamplerAdvanced does it: the first checkpoint for
            # the steps before switch["at"], left with its noise; the second for the rest, with
            # no new noise added. The schedule is the one comfy.sample.sample would run.
            import comfy.samplers

            sigmas = dropped(comfy.samplers.KSampler(model, steps=steps + more, device=model.load_device, sampler=request["sampler"],
                                                     scheduler=request["scheduler"], denoise=float(denoise), model_options=model.model_options).sigmas)
            cut = max(1, min(len(sigmas) - 2, int(round((len(sigmas) - 1) * float(switch["at"])))))
            # Each part places the words' steps on the whole schedule, not on its own share.
            if prompt_syntax.has_steps(positive) or prompt_syntax.has_steps(negative):
                model.model_options["transformer_options"][prompt_syntax.FULL_SIGMAS_KEY] = [float(one) for one in sigmas]
            switch = dict(switch, model=prompt_syntax.with_steps(switch["model"], switch["positive"], switch["negative"], full_sigmas=sigmas, calls=calls))
            sampler = comfy.samplers.sampler_object(request["sampler"])
            begun = comfy.sample.sample_custom(model, noise, float(request["cfg"]), sampler, sigmas[:cut + 1], positive, negative,
                                               latent_image, noise_mask=latent.get("noise_mask"), callback=callback,
                                               disable_pbar=quiet, seed=int(seed))
            return comfy.sample.sample_custom(switch["model"], torch.zeros_like(begun), float(request["cfg"]), sampler, sigmas[cut:],
                                              switch["positive"], switch["negative"], begun, noise_mask=latent.get("noise_mask"),
                                              callback=callback, disable_pbar=quiet, seed=seed_after(seed, 1))
        if discard or parts or turns:
            # The schedule comfy.sample.sample would run, given to the sampler by hand: as one
            # step less (Discard penultimate sigma), or for a sampler that stops, goes on or takes turns.
            sigmas = dropped(comfy.samplers.KSampler(model, steps=steps + more, device=model.load_device, sampler=request["sampler"],
                                                     scheduler=request["scheduler"], denoise=float(denoise), model_options=model.model_options).sigmas)
            return kept(comfy.sample.sample_custom(model, noise, float(request["cfg"]), chosen(sigmas),
                                                   sigmas, positive, negative, latent_image, noise_mask=latent.get("noise_mask"),
                                                   callback=callback, disable_pbar=quiet, seed=int(seed)))
        return comfy.sample.sample(model, noise, steps, float(request["cfg"]), request["sampler"], request["scheduler"],
                                   positive, negative, latent_image, denoise=float(denoise), noise_mask=latent.get("noise_mask"),
                                   callback=callback, disable_pbar=quiet, seed=int(seed))

    @staticmethod
    def _picture(vae, samples):
        """The picture of what was sampled. Rounded to 8 bits: cut, as A1111 and ComfyUI do it, each pass of
        Fix would make it half a level darker."""
        import numpy as np
        from PIL import Image

        decoded = vae.decode(samples)
        if decoded.dim() == 5:  # some VAEs give a batch of frames
            decoded = decoded.reshape(-1, *decoded.shape[-3:])
        levels = decoded[0, :, :, :3].detach().float().cpu().numpy() * 255.0
        # The VAE of Qwen Image and Anima (Wan's first) itself gives half a level too bright, measured in
        # full precision too: cut, a picture keeps its light over many passes; rounded, it would gain it each time.
        bright = type(getattr(vae, "first_stage_model", None)).__module__ == "comfy.ldm.wan.vae"
        pixels = (levels if bright else levels.round()).clip(0, 255).astype(np.uint8)
        return Image.fromarray(pixels)

    @staticmethod
    def _enlarged(image, width, height, upscaler):
        with stages.doing("enlarge"), stages.by_core():
            return ComfyHost._larger(image, width, height, upscaler)

    @staticmethod
    def _larger(image, width, height, upscaler):
        """The picture at another size, by one of PIL's ways or through an upscale model."""
        import numpy as np
        import torch
        from PIL import Image

        ways = {"Lanczos": Image.LANCZOS, "Bicubic": Image.BICUBIC, "Nearest": Image.NEAREST}
        if upscaler in ways or not upscaler:
            return image.resize((width, height), ways.get(upscaler, Image.LANCZOS))
        if upscaler in _imagesr_files():
            return _imagesr_enlarged(image, width, height, upscaler)
        from comfy_extras.nodes_upscale_model import ImageUpscaleWithModel, UpscaleModelLoader

        def result(node, *args):
            # Newer ComfyUI has these as schema nodes (execute), older as plain ones.
            if hasattr(node, "execute"):
                out = node.execute(*args)
                return getattr(out, "result", out)[0]
            return getattr(node(), node.FUNCTION)(*args)[0]

        pixels = torch.from_numpy(np.asarray(image.convert("RGB")).astype(np.float32) / 255.0)[None]
        # The model is read from disk once and kept while the same one is asked for.
        if _UPSCALER.get("name") != upscaler:
            _UPSCALER.clear()
            _UPSCALER.update(name=upscaler, model=result(UpscaleModelLoader, upscaler))
        model = _UPSCALER["model"]
        larger = _upscale_half(model, pixels)
        if larger is None:  # a model that cannot run in half precision, or a result that broke in it
            larger = result(ImageUpscaleWithModel, model, pixels)
        array = (larger[0].detach().float().cpu().numpy() * 255.0).round().clip(0, 255).astype(np.uint8)
        # The model enlarges by its own factor; the size asked for is reached from there.
        return Image.fromarray(array).resize((width, height), Image.LANCZOS)

    def _tool_samplers(self):
        # type: () -> List[str]
        """The samplers as the tools of Fix are told them: the one this host starts with first.
        A tool's own first choice is a sampler of the A1111 family; where ComfyUI has none of
        that name, its page takes the first of the list."""
        names = self.samplers()
        first = self.defaults().get("sampler")
        return [first] + [name for name in names if name != first] if first in names else names

    def _settings(self, sampler, scheduler, steps, cfg):
        # type: (Any, Any, Any, Any) -> Dict[str, Any]
        """How a pass over an existing picture is sampled. A sampler or a schedule ComfyUI does
        not have (a picture or a setting of the A1111 family) gives way to the ones it starts with."""
        start = self.defaults()
        return {"steps": int(steps or 25), "cfg": float(cfg or 5.0),
                "sampler": sampler if sampler in self.samplers() else start.get("sampler", "euler"),
                "scheduler": scheduler if scheduler in self.schedulers() else start.get("scheduler", "normal")}

    def _control_files(self):
        # type: () -> Dict[str, Dict[str, Any]]
        """{file: what it is (model_index.control_family), "folder"} of all ControlNet files: those of the
        controlnet folders; the model patches told as one, which ComfyUI keeps apart; the control LoRAs of
        MOSS-Image. A file of the same name in two folders is that of the first."""
        import folder_paths

        found = {}  # type: Dict[str, Dict[str, Any]]
        for folder in ("controlnet", "model_patches"):
            for name in _files(folder):
                about = self._family_of_control(folder_paths.get_full_path(folder, name))
                if name not in found and (about or folder == "controlnet"):
                    found[name] = dict(about, folder=folder)
        for name in _files("loras"):
            if name not in found and controls.CONTROL_LORA.search(os.path.basename(name)):
                found[name] = {"base": "MOSS-Image", "way": "lora", "types": tuple(controls.kinds_named(name)), "folder": "loras"}
        return found

    _control_families = {}  # type: Dict[Any, Dict[str, Any]]   # (path, size, changed): what it is, read once

    def _family_of_control(self, path):
        # type: (Any) -> Dict[str, Any]
        try:
            about = os.stat(path)
        except (OSError, TypeError):
            return {}
        key = (path, about.st_size, about.st_mtime)
        if key not in self._control_families:
            self._control_families[key] = model_index.control_family(path)
        return self._control_families[key]

    def _control_patch(self, name, folder):
        """A ControlNet that ComfyUI reads as a model patch, whichever folder it lies in: Civitai's and
        the makers' pages send people to controlnet, ComfyUI looks into model_patches alone."""
        import folder_paths
        from comfy_extras.nodes_model_patch import ModelPatchLoader

        if self._patch is None or self._patch[0] != name:
            self._patch = None
            loader, usual = ModelPatchLoader(), folder_paths.get_full_path_or_raise
            folder_paths.get_full_path_or_raise = lambda kind, file: usual(folder if kind == "model_patches" else kind, file)
            try:
                self._patch = (name, loader.load_model_patch(name)[0])
            finally:
                folder_paths.get_full_path_or_raise = usual
        return self._patch[1]

    def _control(self, name, kind):
        """The ControlNet of that file, told the kind of guide it gets when it is a union model
        (xinsir promax and the like). The one used last stays loaded."""
        import comfy.controlnet
        import folder_paths

        if self._net is None or self._net[0] != name:
            path = folder_paths.get_full_path("controlnet", name) or folder_paths.get_full_path("model_patches", name)
            if not path:
                raise RuntimeError("The ControlNet model %s is not in ComfyUI's controlnet folders." % name)
            self._net = None  # let go of the other one before this one is loaded
            net = comfy.controlnet.load_controlnet(path)
            if net is None:
                raise RuntimeError("ComfyUI could not read the ControlNet model %s." % name)
            self._net = (name, net)
        net = self._net[1]
        if getattr(getattr(net, "control_model", None), "num_union_modes", 0):  # FLUX.1's, with numbers of its own
            told = net.copy()
            told.set_extra_arg("control_type", [controls.FLUX_MODES[kind]] if kind in controls.FLUX_MODES else [])
            return told
        if getattr(getattr(net, "control_model", None), "num_control_type", None) is None:
            return net
        try:
            from comfy.cldm.control_types import UNION_CONTROLNET_TYPES
        except ImportError:
            return net
        # A kind of the anatomy tool's guide, or already a union model's own kind of hint.
        number = UNION_CONTROLNET_TYPES.get(UNION_TYPES.get(kind, kind), -1)
        told = net.copy()
        told.set_extra_arg("control_type", [number] if number >= 0 else [])
        return told

    def _masked(self, image, area, prompt, negative, strength, seed, settings, resolution, padding, blur=6.0,
                levels=None, guide=None, checkpoint=None, turbo=None, looks=None, mix=None, turns=0):
        """One masked pass, done as the A1111 family's "only masked" does it: a square around
        the area, enlarged to `resolution`, repainted from what is there, and pasted back
        through the area's soft edge, so nothing outside it changes. Adapted from the Pass of
        comfy_nodes.py of sd-anatomy-fix; see SOURCES.md.

        image    RGB uint8, the whole picture; area: bool mask of what may change
        levels   the anatomy tool's strength map, or None. With it the model runs through
                 ComfyUI's Differential Diffusion and each pixel is repainted as strongly as
                 the map says
        mix      None, or the second checkpoint mixed in (request["mix"])
        turbo    None, or the request of the picture's sheet (its words those of the pass): its
                 engine runs the pass when built (nyxdiffusion.turbo)
        guide    None, or {"model", "kind", "weight", "end", "image"}: a ControlNet to follow.
                 "image" is the guide, the size of the picture; None: the edges (canny) of the
                 square as it is, which keeps the shapes of what is drawn there
        turns    how many times before each step the spot and what is around it are brought to
                 agree (nyxdiffusion.around); 0: the ordinary pass
        Returns the whole picture, RGB uint8."""
        if self.family(self._checkpoint_for(checkpoint)) == OTHER:
            raise RuntimeError(OTHER_ONLY_DRAWS % self._checkpoint_for(checkpoint))
        import cv2
        import nodes
        import numpy as np
        import torch

        from .tools.anatomy import passes as P

        piece, mask, box = P.crop(image, area, int(resolution), int(padding), float(blur), size_step(self.family(self._checkpoint_for(checkpoint))))
        if self.family(self._checkpoint_for(checkpoint)) in ideogram.CAPTIONED and strength >= ideogram.SPOT_FROM and (mask > 127).any():
            rows, columns = np.nonzero(mask > 127)
            sides = (rows.min() / mask.shape[0], columns.min() / mask.shape[1], (rows.max() + 1) / mask.shape[0], (columns.max() + 1) / mask.shape[1])
            self._spot = (torch.from_numpy(piece[:, :, :3].astype(np.float32) / 255.0)[None], [int(1000 * side) for side in sides],
                          any(bool((side > 127).all()) for side in (mask[0], mask[-1], mask[:, 0], mask[:, -1])))
        try:
            # The steps this pass runs, not those of a whole picture: words over the steps change at their own step.
            model, vae, positive, negative_c = self._conditioning(checkpoint, prompt, negative, steps_for(settings.get("steps") or 25, float(strength)), mix, looks, sampler=settings.get("sampler"))
        finally:
            self._spot = None
        if self.family(self._checkpoint_for(checkpoint)) in READING_FAMILIES:
            looks = None  # read with the words
        if settings.get("sampling"):
            model = sampling.apply(model, settings["sampling"], node=self._node, empty=lambda: self._empty(checkpoint),
                                   helpers=self._sampling_helpers(), family=self.family(self._checkpoint_for(checkpoint)), cfg=settings.get("cfg"))
        x0, y0, width, height = box
        self.live.box(x0, y0, width, height, image.shape[1], image.shape[0])
        fit = (piece.shape[1], piece.shape[0])  # the piece's own size: a square, or a rectangle for a long area
        spot = mask > 127  # the spot itself, before a strength map takes the mask's place
        if levels is not None:
            wrapped = _differential(model)
            if wrapped is not None:
                model = wrapped
                given = P.soft_mask(area, levels, strength, float(blur))[y0:y0 + height, x0:x0 + width]
                mask = (np.clip(cv2.resize(given, fit, interpolation=cv2.INTER_LINEAR), 0, 1) * 255).astype(np.uint8)
        if turbo is not None and guide is None:
            model = self._turbo_on(model, turbo, int(turbo.get("width") or 0), int(turbo.get("height") or 0), keep=True)
        pixels = torch.from_numpy(piece.astype(np.float32) / 255.0)[None]
        noise_mask = torch.from_numpy(mask.astype(np.float32) / 255.0).reshape(1, 1, *mask.shape)
        latent = {"samples": vae.encode(pixels[:, :, :, :3]), "noise_mask": noise_mask}
        adapted = model if looks and self.family(self._checkpoint_for(checkpoint)) == "anima" else None
        if looks and adapted is None:
            # The reference pictures beside the piece in one batch (_like), each kept as it is.
            model, batch = self._like(model, vae, looks, {"samples": latent["samples"]}, fit[0], fit[1], denoise=float(strength))
            kept = torch.zeros((len(looks),) + tuple(noise_mask.shape[1:]))
            latent = {"samples": batch["samples"], "noise_mask": torch.cat([kept, noise_mask])}
        if guide is not None:
            base = model_index.WIDTHS.get(int(positive[0][0].shape[-1]), "")
            made_for = self.control_bases().get(guide["model"], "")
            if made_for and base != made_for:
                if not base:
                    raise RuntimeError("The ControlNet model %s does not work in a repair on %s: take it off, or choose an SDXL or SD 1.5 checkpoint for the repair."
                                       % (os.path.basename(guide["model"]), os.path.basename(self._checkpoint_for(checkpoint))))
                raise RuntimeError("The ControlNet model %s is made for %s checkpoints: it does not work with %s."
                                   % (os.path.basename(guide["model"]), made_for, os.path.basename(self._checkpoint_for(checkpoint))))
            if guide.get("kind") == "repaint":
                # Union ProMax's repaint: the square with the spot blacked out, as xinsir's own
                # example gives it. The -1 of the older inpaint ControlNet (the A1111 family's
                # inpaint_only) turned the spot black: tried on both hosts.
                hint = piece.astype(np.float32) / 255.0
                hint[spot] = 0.0
                hint = torch.from_numpy(hint)[None]
            else:
                if guide.get("image") is None:
                    edges = cv2.Canny(cv2.cvtColor(piece, cv2.COLOR_RGB2GRAY), 100, 200)
                    hint = np.stack([edges] * 3, axis=-1)
                else:
                    hint = cv2.resize(np.ascontiguousarray(guide["image"])[y0:y0 + height, x0:x0 + width], fit,
                                      interpolation=cv2.INTER_LINEAR)
                hint = torch.from_numpy(hint.astype(np.float32) / 255.0)[None]
            positive, negative_c = nodes.ControlNetApplyAdvanced().apply_controlnet(
                positive, negative_c, self._control(guide["model"], guide.get("kind") or ""), hint,
                float(guide["weight"]), 0.0, self._guide_end(model, settings, float(strength), float(guide["end"])), vae=vae)[:2]
        try:
            if adapted is not None:
                model = self._like_anima(model, looks, again=True)
            samples = self._sample(model, positive, negative_c, latent, settings, seed, denoise=float(strength), turns=turns)
        finally:
            if adapted is not None:
                self._unlike_anima(adapted)
        painted = np.asarray(self._picture(vae, samples[-1:]))  # the last of the batch: references stand before it
        return P.paste(image, painted, area, box, float(blur))

    @staticmethod
    def _guide_end(model, settings, strength, end):
        # type: (Any, Dict[str, Any], float, float) -> float
        """Where a guide of a pass over a picture lets go, as ComfyUI counts it (passes.guide_end):
        `end` is a share of the steps this pass runs, as in the A1111 family."""
        from .tools.anatomy import passes as P

        if end >= 1.0:
            return 1.0
        try:
            import comfy.samplers

            measure = model.get_model_object("model_sampling").percent_to_sigma
            if settings["scheduler"] not in comfy.samplers.KSampler.SCHEDULERS:  # a node of its own
                return P.guide_end(end, strength)
            sigmas = comfy.samplers.KSampler(model, steps=steps_for(settings["steps"], strength), device="cpu", sampler=settings["sampler"],
                                             scheduler=settings["scheduler"], denoise=strength).sigmas
        except Exception:  # an older ComfyUI
            return P.guide_end(end, strength)
        return P.guide_end(end, strength, measure, sigmas)

    @staticmethod
    def _fitted(image, width, height):
        """A reference picture at the size of the request, cut to its shape: as a batch of one."""
        import numpy as np
        import torch
        from PIL import Image, ImageOps

        fitted = ImageOps.fit(image.convert("RGB"), (int(width), int(height)), Image.LANCZOS)
        return torch.from_numpy(np.asarray(fitted).astype(np.float32) / 255.0)[None]

    def _skeleton(self, node, reference, width, height):
        """The skeleton of the figure in a reference picture, as a picture, read by the DWPose
        node. Its own finder of people was taught on photographs and can miss a drawn figure
        that is plain to see; then the whole picture is taken for the figure, which is what a
        pose reference is. A picture meant to follow a pose must not pass for one that did:
        with nobody found the skeleton is a black picture, so that is an error."""
        pixels = self._fitted(reference["image"], width, height)
        for finder in (POSE_FILES["bbox_detector"], "None"):
            made = node().estimate_pose(pixels, detect_hand="enable", detect_body="enable", detect_face="enable",
                                        resolution=max(64, min(int(width), int(height)) // 64 * 64),
                                        bbox_detector=finder, pose_estimator=POSE_FILES["pose_estimator"])
            skeleton, found = made["result"][:2] if isinstance(made, dict) else made[:2]
            if seen_clearly(found):
                return skeleton
        raise RuntimeError("No person was detected in the reference picture. Use a picture with a large, fully visible "
                           "figure or remove the pose reference.")

    def pose_points(self, image, resolution):
        return self._run(lambda: self._pose_points(image, resolution))

    def _pose_points(self, image, resolution):
        """What the DWPose node finds in a picture fitted to the frame, as the Pose reference
        reads it (_skeleton): with its finder of people first, then with the whole picture
        taken for one figure when that finds nobody clearly."""
        node = (_node_mappings() or {}).get(POSE_NODE)
        if node is None:
            raise RuntimeError("ComfyUI cannot read a pose. It needs the DWPose node from comfyui_controlnet_aux.")
        pixels = self._fitted(image, image.width, image.height)
        found = []
        for finder in (POSE_FILES["bbox_detector"], "None"):
            made = node().estimate_pose(pixels, detect_hand="enable", detect_body="enable", detect_face="enable",
                                        resolution=int(resolution), bbox_detector=finder, pose_estimator=POSE_FILES["pose_estimator"])
            found = (made["result"] if isinstance(made, dict) else made)[1]
            if seen_clearly(found):
                return found
        return found

    def _posed(self, positive, negative, vae, reference, width, height):
        """The conditioning made to follow the pose of a reference picture: its skeleton, read
        by the DWPose node, handed to a ControlNet for poses. A pose set by hand
        (reference["pose"], nyxdiffusion.pose_edit) is drawn at the frame's size and read by
        no node."""
        import nodes

        name = self._pose_model()
        if reference.get("pose") is not None:
            if name is None:
                raise RuntimeError("ComfyUI can no longer follow a pose. It needs a ControlNet model with openpose in its name.")
            import numpy as np
            import torch

            from . import pose_edit

            drawn = np.asarray(pose_edit.draw(reference["pose"], width, height), dtype=np.float32) / 255.0
            return nodes.ControlNetApplyAdvanced().apply_controlnet(
                positive, negative, self._control(name, "skeleton"), torch.from_numpy(drawn)[None], float(reference["weight"]),
                0.0, 1.0, vae=vae)[:2]
        node = (_node_mappings() or {}).get(POSE_NODE)
        if node is None or name is None:
            raise RuntimeError("ComfyUI can no longer follow a pose. It needs the DWPose node of "
                               "comfyui_controlnet_aux and a ControlNet model with openpose in its name.")
        skeleton = self._skeleton(node, reference, width, height)
        return nodes.ControlNetApplyAdvanced().apply_controlnet(
            positive, negative, self._control(name, "skeleton"), skeleton, float(reference["weight"]), 0.0, 1.0, vae=vae)[:2]

    def _posed_krea(self, model, prompt, negative, vae, reference, width, height, request, references):
        """(model, positive, negative) of Krea 2 made to follow a pose: its skeleton, read by the
        DWPose node or set by hand, given to the model as a reference picture under its LoRA for
        poses, whose strength is the weight. The skeleton is read apart from the picture drawn, as
        the LoRA was taught (nyxdiffusion.krea_guide)."""
        import node_helpers
        import numpy as np
        import torch

        from . import krea_guide, lora_steps, pose_edit

        name = self._krea_lora("pose")
        node = (_node_mappings() or {}).get(POSE_NODE)
        if name is None or (node is None and reference.get("pose") is None):
            raise RuntimeError("Krea 2 can no longer follow a pose. It needs the LoRA krea2_turbo_openpose_controlnet in the loras folder.")
        if request.get("regions"):
            raise RuntimeError("Krea 2 cannot follow a pose together with regions: remove one of them.")
        if len(references) > 1:
            raise RuntimeError("Krea 2 follows a pose alone, without other references: keep the pose or the others.")
        if reference.get("pose") is not None:
            drawn = np.asarray(pose_edit.draw(reference["pose"], width, height), dtype=np.float32) / 255.0
            skeleton = torch.from_numpy(drawn)[None]
        else:
            skeleton = self._skeleton(node, reference, width, height)
        steps = int(request.get("steps") or 25)
        text, tags = split_loras(lora_steps.flat(prompt, steps))
        clip = self._with_loras(None, self._models(self._checkpoint_for(request.get("model")))[1], tags)[1]
        model = krea_guide.Guide().put_on(self._with_loras(model, None, [(lora_name(name), float(reference["weight"]))])[0].clone())
        read = {"reference_latents": [vae.encode(edit_pixels_of(skeleton, width, height))], "reference_latents_method": "index_timestep_zero"}
        return (model,) + tuple(node_helpers.conditioning_set_values(self._krea_seen(clip, words, [skeleton], "pose"), read)
                                for words in (text, split_loras(lora_steps.flat(negative, steps))[0]))

    def _posed_anima(self, model, reference, width, height):
        """An Anima model made to follow the figure of a reference picture: the edges of the
        picture, handed to Anima's control patch. What ComfyUI's own workflow for that patch
        does (its Canny node at 0.17 and 0.45).

        Not a skeleton: the patch was taught on outlines, and given the sticks of a skeleton it
        draws the sticks. So with an Anima model a pose comes over with the outline of the
        whole figure, its hair and clothes too; a lower weight leaves the model more room.
        Tried on anima-base-v1.0, where it holds the figure; on a model made from Anima by
        further training it did next to nothing."""
        import cv2
        import numpy as np
        import torch
        from comfy_extras.nodes_model_patch import AnimaLLLiteApply, ModelPatchLoader

        if reference.get("pose") is not None:
            raise RuntimeError(POSE_SET_ON_ANIMA)
        name = self._anima_control()
        if name is None:
            raise RuntimeError("Anima can no longer follow a pose. It needs the Anima control patch "
                               "(anima-lllite-any...) in ComfyUI's model_patches folder.")
        picture = (self._fitted(reference["image"], width, height)[0].numpy() * 255.0).clip(0, 255).astype(np.uint8)
        edges = cv2.Canny(cv2.cvtColor(picture, cv2.COLOR_RGB2GRAY), 43, 115)
        guide = torch.from_numpy(np.stack([edges] * 3, axis=-1).astype(np.float32) / 255.0)[None]
        if self._patch is None or self._patch[0] != name:
            self._patch = None
            self._patch = (name, ModelPatchLoader().load_model_patch(name)[0])
        return AnimaLLLiteApply().apply_patch(model, self._patch[1], guide, float(reference["weight"]), 0.0, 1.0)[0]

    def _like_anima(self, model, looks, again=False):
        """An Anima model made to follow the one in a reference picture, with Anima's IP-Adapter:
        the picture is read by SigLIP2 and every block of the model may look at what was read.
        The nodes of ComfyUI-Anima_IP-Adapter, copied unchanged; see SOURCES.md.

        `again`: a pass over a picture that is there, which follows from its beginning.

        One picture: the adapter takes one. Its weight is the adapter's strength. The adapter
        writes into the blocks of the loaded model itself, and those are shared by every later
        picture, so _unlike_anima() has to be called when this picture is done."""
        import numpy as np
        import torch
        from .tools import animaip

        found = self._anima_adapter()
        if found is None:
            raise RuntimeError("To use a character reference, Anima needs its IP-Adapter in "
                               "ipadapter and the image encoder %s in clip_vision." % ANIMA_READER)
        if len(looks) > 1:
            raise RuntimeError("Anima follows a person in one reference image. Keep one of the %d references." % len(looks))
        from .tools.animaip import nodes as taken

        name, reader = found
        if self._adapter is None or self._adapter[0] != name:
            self._adapter = None
            animaip.SIGLIP2_DIR = reader  # a folder that is there: nothing is fetched
            self._adapter = (name, taken.AnimaIPAdapterLoader().load(name, False)[0])
        shown = torch.from_numpy(np.asarray(looks[0]["image"].convert("RGB")).astype(np.float32) / 255.0)[None]
        made = taken.AnimaIPAdapterApply().apply(model, self._adapter[1], shown, float(looks[0]["weight"]))[0]
        since = None if again else _sigma_at(model.get_model_object("model_sampling"), looks[0].get("start"))
        if since is not None:
            plain, following = model.model_options.get("model_function_wrapper"), made.model_options["model_function_wrapper"]

            def later(run, given):
                if float(given["timestep"].max()) <= since:
                    return following(run, given)
                return plain(run, given) if plain else run(given["input"], given["timestep"], **given["c"])

            made.set_model_unet_function_wrapper(later)
        return made

    @staticmethod
    def _unlike_anima(model):
        """Take out of the loaded model what _like_anima() left in its blocks for good: the
        adapter's own low-rank weights around the layers that read the prompt. Left there, they
        would change every later picture made without a reference. What else the adapter added
        does nothing as long as no picture is handed to it."""
        for block in model.model.diffusion_model.blocks:
            reading = getattr(block, "cross_attn", None)
            for name in ("q_proj", "k_proj", "v_proj", "output_proj"):
                layer = getattr(reading, name, None)
                if type(layer).__name__ == "_LoRALinear":
                    setattr(reading, name, layer.base)

    def _like(self, model, vae, looks, latent, width, height, denoise=1.0):
        """(model, latent) made to follow the ones in the reference pictures `looks`.

        The reference pictures go through the model beside the picture being made, in one
        batch, each kept as it is by the noise mask. In every self-attention layer the picture
        being made may look at them too, so it takes over who is there and how they are drawn.
        This is the "reference only" of the A1111 family's ControlNet. Adapted from
        reference_only.py of ComfyUI_experiments by comfyanonymous; see SOURCES.md.

        The weight of a reference is the share of the steps it is followed for, from the
        first: 0.5 is the first half, 1 and above all of them. A pass that starts from a picture
        does the last `denoise` of the way: its weight is the share of that. One with a "start" is
        followed from that share of the steps on: before it the frame is laid out without it. A
        pass over a picture has its frame already, and follows from its beginning."""
        import torch

        shown = [vae.encode(self._fitted(one["image"], width, height)[:, :, :, :3]) for one in looks]
        count, batch = len(shown), len(shown) + 1
        sampling = model.get_model_object("model_sampling")
        begun = 1.0 - max(0.0, min(1.0, float(denoise)))
        until = [float(sampling.percent_to_sigma(begun + (1.0 - begun) * max(0.0, min(1.0, float(one["weight"]))))) for one in looks]
        since = [_sigma_at(sampling, one.get("start")) if begun == 0 else None for one in looks]

        def follow(q, k, v, extra_options):
            sigmas = extra_options.get("sigmas")
            now = float(sigmas.max()) if sigmas is not None else None
            tokens = q.shape[1]
            # Every picture of the batch gets its own keys once for itself and once for each
            # reference; for the picture being made those places are filled with the references.
            wide = k.clone().repeat(1, batch, 1)
            for start in range(0, q.shape[0] - batch + 1, batch):  # the positive and the negative halves
                for place in range(count):
                    if now is None or (now >= until[place] and (since[place] is None or now <= since[place])):
                        wide[start + count, (place + 1) * tokens:(place + 2) * tokens] = q[start + place]
            return q, wide, wide

        following = model.clone()
        following.set_model_attn1_patch(follow)
        own = latent["samples"]
        samples = torch.cat([one.to(own.dtype) for one in shown] + [own])
        mask = torch.cat([torch.zeros((count, 1) + tuple(own.shape[-2:])), torch.ones((1, 1) + tuple(own.shape[-2:]))])
        return following, {"samples": samples, "noise_mask": mask}

    def _run(self, work):
        """work() on the engine's turn; an error when it was told to stop meanwhile."""
        made = self._on_queue(work, lambda: False)
        if made is None:
            raise RuntimeError(STOPPED)
        return made

    # ------------------------------------------------------------ what the core asks for

    def _check_sampling(self, request):
        """Refuse sampling options this request cannot have: some work on the UNet's blocks,
        which a diffusion transformer has not, and some not with what replaces self-attention
        or places masks on the whole frame (nyxdiffusion.sampling.conflict). A negative weight
        in the words (NegPiP, nyxdiffusion.prompt_syntax) on a CLIP model, Anima or Z-Image
        changes every conditioning's context, which regions and Perp-Neg build their own way."""
        from . import prompt_syntax

        words = [request.get("prompt"), request.get("negative")]
        regions = request.get("regions") or {}
        words += list(regions.get("prompts") or []) + list(regions.get("negatives") or [])
        if regions and any(prompt_syntax.has_and(one) for one in [words[0]] + list(regions.get("prompts") or [])) \
                and self.family(self._checkpoint_for(request.get("model"))) is None:
            raise RuntimeError("AND in the prompt does not work together with regions: remove the regions or AND.")
        if any(prompt_syntax.has_negative_weights(one) for one in words) \
                and self.family(self._checkpoint_for(request.get("model"))) in (None, "anima", "zimage"):
            if regions:
                raise RuntimeError("A negative weight in the prompt (NegPiP) does not work together with regions yet: remove "
                                   "the regions or write the tag without a negative weight.")
            if "perpneg" in (request.get("sampling") or {}):
                raise RuntimeError("A negative weight in the prompt (NegPiP) and Perp-Neg both work on the negative prompt: "
                                   "turn Perp-Neg off.")
        if not request.get("sampling"):
            return
        why = sampling.conflict(request)
        if why:
            raise RuntimeError(why)
        name = self._checkpoint_for(request.get("model"))
        unet = sampling.unet_only(request["sampling"])
        if unet and self.family(name):
            raise RuntimeError("%s works on UNet models (SD 1.5, SDXL); %s is a diffusion transformer: turn it off."
                               % (sampling._label(unet[0]), name))
        for option, families in sampling.FAMILY_ONLY.items():
            if option in request["sampling"] and self.family(name) not in families:
                raise RuntimeError("%s works on FLUX.2 Klein here; %s is not one: turn it off." % (sampling._label(option), name))
        dit = sampling.dit_only(request["sampling"])
        if dit and self.family(name) not in sampling.SLG_FIRST:
            raise RuntimeError("Turn off %s: it works on diffusion transformers (Anima, Z-Image, FLUX.1, FLUX.2 Klein, Krea 2, MOSS-Image, Chroma, ERNIE-Image, Ideogram 4), and %s is not one."
                               % (sampling._label(dit[0]), name))

    def _empty(self, request_model):
        """Empty words encoded by the checkpoint's own text encoder (Perp-Neg's pass)."""
        import nodes

        _, clip, _ = self._models(self._checkpoint_for(request_model))
        return nodes.CLIPTextEncode().encode(clip, "")[0]

    @staticmethod
    def _sampling_helpers():
        """ComfyUI's own sampling helpers, for the options NyxDiffusion puts together itself."""
        import comfy.model_patcher
        import comfy.patcher_extension
        import comfy.sampler_helpers
        import comfy.samplers
        from comfy.ldm.modules.diffusionmodules import openaimodel

        return {"convert_cond": comfy.sampler_helpers.convert_cond, "encode_model_conds": comfy.samplers.encode_model_conds,
                "calc_cond_batch": comfy.samplers.calc_cond_batch, "patch_replace": comfy.model_patcher.set_model_options_patch_replace,
                # For DeepCache: the wrapper around the diffusion model's forward, and the UNet's own pieces.
                "diffusion_wrapper": comfy.patcher_extension.WrappersMP.DIFFUSION_MODEL,
                "timestep_embedding": openaimodel.timestep_embedding, "forward_timestep_embed": openaimodel.forward_timestep_embed}

    def control_types(self):
        """What each type of unit has here: the preprocessor nodes this ComfyUI has for it, and
        its ControlNet files for it (by name, union models too). ComfyUI's ControlNet has no
        control mode, so "balanced" alone."""
        mappings = _node_mappings() or {}
        files = self._control_files()
        told = dict((name, about["types"]) for name, about in files.items() if about.get("base"))
        made = {}
        for kind in controls.TYPES:
            models = controls.models_for(kind, list(files), told)
            if models:
                found = [name for name in CONTROL_NODES.get(kind, []) if name in mappings]
                made[kind] = {"preprocessors": found, "models": models, "modes": ["balanced"],
                              "settings": dict((name, self._node_settings(mappings[name])) for name in found)}
        return made

    _control_bases = {}  # type: Dict[Any, str]   # (path, size, changed): base, read once

    def control_bases(self):
        import folder_paths

        found = {}
        for name, about in self._control_files().items():
            base = about.get("base") or self._base_of_file(folder_paths.get_full_path("controlnet", name))
            if base:
                found[name] = base
        return found

    def control_without(self):
        """{file: what of a unit's settings it cannot do}: "mask", the part of the picture it acts in; "steps",
        those it acts in. A patch in the model's own blocks acts on the whole picture, a LoRA in every step."""
        made = {}
        for name, about in self._control_files().items():
            if about.get("way") == "lora":
                made[name] = ["mask", "steps"]
            elif about.get("way") == "patch" and about["base"] not in PATCH_MASKED:
                made[name] = ["mask"]
        return made

    def _base_of_file(self, path):
        # type: (Any) -> str
        """The base of a UNet's file, a ControlNet or a checkpoint (model_index.control_base)."""
        try:
            about = os.stat(path)
        except (OSError, TypeError):
            return ""
        key = (path, about.st_size, about.st_mtime)
        if key not in self._control_bases:
            self._control_bases[key] = model_index.control_base(path)
        return self._control_bases[key]

    @staticmethod
    def _node_settings(node):
        """The number inputs of a preprocessor node, but its resolution: its settings, with
        their limits and defaults."""
        specs = []
        try:
            inputs = node.INPUT_TYPES()
        except Exception:
            return specs
        for group in ("required", "optional"):
            for key, spec in (inputs.get(group) or {}).items():
                if key in ("image", "resolution") or not isinstance(spec, (list, tuple)) or not spec:
                    continue
                kind = spec[0] if isinstance(spec[0], str) else ""
                given = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
                if kind not in ("INT", "FLOAT") or "default" not in given:
                    continue
                specs.append({"name": key, "label": key.replace("_", " "), "min": float(given.get("min", 0)),
                              "max": float(given.get("max", 4096)), "default": given["default"], "integer": kind == "INT"})
        return specs

    @staticmethod
    def _preprocessor_inputs(node, resolution, settings=None):
        # type: (Any, int, Optional[Dict[str, Any]]) -> Dict[str, Any]
        """What a preprocessor node is given but the picture: its own defaults, and over them `settings`."""
        given = {}  # type: Dict[str, Any]
        asked = settings or {}
        for group in ("required", "optional"):
            for key, spec in (node.INPUT_TYPES().get(group) or {}).items():
                if key in asked:
                    given[key] = asked[key]
                elif key == "image":
                    continue
                elif key == "resolution":
                    given[key] = int(resolution)
                elif key == "scale_stick_for_xinsr_cn":
                    # Bones as wide as the ControlNets of SDXL learnt from (pose_edit.stick).
                    given[key] = "enable" if resolution > 768 else "disable"
                elif isinstance(spec, (list, tuple)) and len(spec) > 1 and isinstance(spec[1], dict) and "default" in spec[1]:
                    given[key] = spec[1]["default"]
                elif isinstance(spec, (list, tuple)) and spec and isinstance(spec[0], (list, tuple)) and spec[0]:
                    given[key] = spec[0][0]
        return given

    @staticmethod
    def _preprocessed(name, image, resolution, settings=None):
        """What a preprocessor node makes of a picture (PIL), with its own defaults: the
        picture is its "image", resolution 0 the picture's shorter side. A picture, PIL."""
        import numpy as np
        import torch
        from PIL import Image

        found = (_node_mappings() or {}).get(name)
        if found is None:
            raise RuntimeError("This ComfyUI has no %s node any more." % name)
        picture = image.convert("RGB")
        given = ComfyHost._preprocessor_inputs(found, int(resolution or min(picture.size)), settings)
        given["image"] = torch.from_numpy(np.asarray(picture).astype(np.float32) / 255.0)[None]

        def run():
            return (getattr(found(), found.FUNCTION) if getattr(found, "FUNCTION", None) else found.execute)(**given)

        made = run()
        # A pose: a skeleton with nobody in it is a black picture, which the model follows by
        # doing nothing. As for a Pose reference (_skeleton): the finder of people, taught on
        # photographs, misses drawn figures, so the whole picture is taken for the figure; and
        # when that finds nobody either, it is said.
        body = given.get("detect_body") != "disable"
        if name in CONTROL_NODES["pose"] and body and not seen_clearly(pose_frames(made)):
            if given.get("bbox_detector") not in (None, "None"):
                given["bbox_detector"] = "None"
                made = run()
            frames = pose_frames(made)
            if frames is not None and not seen_clearly(frames) and not hand_seen(frames):
                raise RuntimeError(NO_FIGURE)
        result = made.get("result") if isinstance(made, dict) else getattr(made, "result", made)
        pixels = (result[0][0, :, :, :3].detach().float().cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
        return Image.fromarray(pixels)

    def preprocess(self, image, kind, preprocessor, resolution, settings=None):
        return self._run(lambda: self._preprocessed(preprocessor, image, resolution, settings))

    def depth_readers(self):
        mappings = _node_mappings() or {}
        return [name for name in CONTROL_NODES["depth"] if name in mappings]

    def _controlled(self, model, positive, negative, vae, units, width, height, request=None):
        """(model, positive, negative) made to follow the request's ControlNet units (nyxdiffusion.controls):
        each card cut to the picture's shape, through its preprocessor (or as it is), applied
        with ControlNetApplyAdvanced at its weight between its start and end. A union model is
        told its type's kind of hint.

        A model of a family of its own takes the ControlNets made for it (controls.FAMILY_BASES), by one of three
        ways, told by the file: as those of SDXL; as a patch of the model's blocks, on a clone that ends with the
        pass; a control LoRA, which reads the guide as a reference picture beside the words."""
        import nodes
        import numpy as np
        import torch
        from PIL import Image, ImageOps

        family = self.family(self._checkpoint) if units else None
        if family and family not in controls.FAMILY_BASES:
            raise RuntimeError("There is no ControlNet for models like %s: none was published for them." % self._checkpoint)
        files = self._control_files() if family else {}
        # The words as the checkpoint encodes them are as wide as its ControlNets take them: a
        # ControlNet of another base stops in the middle of a sum, so it is said before.
        bases = self.control_bases() if units else {}
        base = controls.FAMILY_BASES[family] if family else model_index.WIDTHS.get(int(positive[0][0].shape[-1]), "") if units and positive else ""
        for unit in units or []:
            made_for = bases.get(unit["model"], "")
            if base and made_for and made_for != base:
                raise RuntimeError("The ControlNet model %s is made for %s, and the checkpoint is %s. Choose a ControlNet model for %s."
                                   % (os.path.basename(unit["model"]), made_for, base, base))
            if family and not made_for:
                raise RuntimeError("The ControlNet model %s is not one for %s." % (os.path.basename(unit["model"]), base))
            if unit["mode"] != "balanced":
                raise RuntimeError("ComfyUI's ControlNet has no control mode: set the unit to balanced.")
            card = ImageOps.fit(unit["image"].convert("RGB"), (int(width), int(height)), Image.LANCZOS)
            if unit["preprocessor"] != controls.NO_PREPROCESSOR:
                card = self._preprocessed(unit["preprocessor"], card, unit["resolution"], unit.get("settings")).resize(
                    (int(width), int(height)), Image.LANCZOS)
                if family and files[unit["model"]].get("dark"):
                    card = ImageOps.invert(card.convert("RGB"))
            elif family and unit["type"] == "recolor":
                card = card.convert("L").convert("RGB")  # its guide is grey, and the picture itself is mostly not
            hint = torch.from_numpy(np.asarray(card).astype(np.float32) / 255.0)[None]
            way = files[unit["model"]]["way"] if family else "net"
            if unit.get("mask_image") is not None and way != "net" and base not in PATCH_MASKED:
                raise RuntimeError("The ControlNet model %s acts on the whole picture: remove its mask." % os.path.basename(unit["model"]))
            if way == "patch":
                model = self._patched_by(model, vae, unit, files[unit["model"]], hint, int(width), int(height))
                continue
            if way == "lora":
                if len(units) > 1:
                    raise RuntimeError("A control LoRA of MOSS-Image follows one picture: remove the other ControlNets.")
                model, positive, negative = self._by_control_lora(model, vae, unit, hint, request or {})
                continue
            net = self._control(unit["model"], unit["type"] if family else controls.UNION_OF.get(unit["type"]) or "")
            if unit.get("mask_image") is not None:
                net = controls.masked_control(net, unit["mask_image"], int(width), int(height))
            positive, negative = nodes.ControlNetApplyAdvanced().apply_controlnet(
                positive, negative, net, hint, float(unit["weight"]), float(unit["start"]), float(unit["end"]), vae=vae)[:2]
        return model, positive, negative

    def _patched_by(self, model, vae, unit, about, hint, width, height):
        """A clone of the model with a ControlNet on it that is a patch of its blocks."""
        patch = self._control_patch(unit["model"], about["folder"])
        weight, start, end = float(unit["weight"]), float(unit["start"]), float(unit["end"])
        if about["base"] == "Anima":
            from comfy_extras.nodes_model_patch import AnimaLLLiteApply
            return AnimaLLLiteApply().apply_patch(model, patch, hint, weight, start, end)[0]
        from comfy_extras.nodes_model_patch import QwenImageDiffsynthControlnet
        made = QwenImageDiffsynthControlnet().diffsynth_controlnet(model, patch, vae, hint, weight, start_percent=start, end_percent=end)[0]
        if unit.get("mask_image") is not None and about["base"] in PATCH_MASKED and made is not model:
            controls.masked_patch(made, unit["mask_image"], width, height)
        return made

    def _by_control_lora(self, model, vae, unit, hint, request):
        """MOSS-Image with a control LoRA: the guide goes in as the picture to edit, seen by the text encoder too,
        in the layout the LoRA was taught (ai-toolkit's); the weight is the LoRA's."""
        from comfy_extras.nodes_moss_image import TextEncodeMOSSImageEdit

        from . import lora_steps

        if request.get("regions"):
            raise RuntimeError("A control LoRA of MOSS-Image does not go with regions: remove one of them.")
        steps = int(request.get("steps") or 25)
        text, tags = split_loras(lora_steps.flat(str(request.get("prompt") or ""), steps))
        clip = self._with_loras(None, self._models(self._checkpoint)[1], tags)[1]
        model = self._with_loras(model, None, [(lora_name(unit["model"]), float(unit["weight"]))])[0]
        return (model,) + tuple(TextEncodeMOSSImageEdit.execute(clip, words, "ai-toolkit", {"image_1": hint}, vae=vae).args[0]
                                for words in (text, split_loras(lora_steps.flat(str(request.get("negative") or ""), steps))[0]))

    def _switched(self, switch, prompt, negative, steps=25, sampler=None):
        """What the second stage of a pass needs (request["switch"]): the second checkpoint's
        model, and the words encoded by its own text encoder with the prompt's LoRAs on both,
        as the A1111 family's refiner has them. Loaded on its own and kept for the next pass."""
        if not switch:
            return None
        import comfy.sd
        import folder_paths

        name = switch["model"]
        if self.family(name):
            raise RuntimeError("Continuing with a second checkpoint works with A1111-family checkpoints, not with %s." % name)
        kept = getattr(self, "_switch_to", None)
        if kept is None or kept[0] != name:
            self._switch_to = None  # let go of the other one first
            path = folder_paths.get_full_path("checkpoints", name)
            if not path:
                raise RuntimeError("The checkpoint %s to go on with is not in ComfyUI's checkpoints folder." % name)
            made = comfy.sd.load_checkpoint_guess_config(path, output_vae=False, output_clip=True)
            kept = (name, made[0], made[1])
            self._switch_to = kept
        # The words as the first checkpoint has them: its Clip skip, its LoRAs on their blocks
        # and over the steps.
        model, words = self._worded(kept[1], self._skipped(kept[2]), prompt, negative, steps, sampler)
        return {"model": model, "at": float(switch["at"]), "positive": words[0], "negative": words[1]}

    def _check_mix(self, model, mix):
        """Refuse a mix of two models of different kinds (nyxdiffusion.mixing), before the second
        is loaded: it would mix nothing, or a few weights only."""
        if not mix:
            return
        import folder_paths

        first = self._checkpoint_for(model)
        first_path = folder_paths.get_full_path("checkpoints", first) or folder_paths.get_full_path("diffusion_models", first) or ""
        second_path = folder_paths.get_full_path("checkpoints", mix["model"]) or ""
        why = mixing.problem(first_path or first, second_path or mix["model"], self.family(first), self.family(mix["model"]))
        if why:
            raise RuntimeError(why)

    def _mixed(self, model, mix):
        """The model with a second checkpoint mixed in for this pass only (request["mix"]):
        ComfyUI's ModelMergeSimple, mix["ratio"] of the second, the rest the first. The second
        is loaded on its own (its model only) and kept for the next pass with the same one."""
        if not mix:
            return model
        import comfy.sd
        import folder_paths
        from comfy_extras.nodes_model_merging import ModelMergeSimple

        name = mix["model"]
        if self.family(name):
            raise RuntimeError("Mixing works with A1111-family checkpoints (SDXL and the like), not with %s." % name)
        mixed_with = getattr(self, "_mixed_with", None)
        if mixed_with is None or mixed_with[0] != name:
            self._mixed_with = None  # let go of the other one first
            path = folder_paths.get_full_path("checkpoints", name)
            if not path:
                raise RuntimeError("The checkpoint %s to mix in is not in ComfyUI's checkpoints folder." % name)
            mixed_with = (name, comfy.sd.load_checkpoint_guess_config(path, output_vae=False, output_clip=False)[0])
            self._mixed_with = mixed_with
        # ModelMergeSimple's ratio is the share of the first model: the loaded one.
        return ModelMergeSimple().merge(model, mixed_with[1], 1.0 - float(mix["ratio"]))[0]

    @staticmethod
    def _node(module, kind, model, settings):
        """One of ComfyUI's own nodes (comfy_extras), run on the model. APG is NyxDiffusion's copy
        (guidance.APG): ComfyUI's norms a latent of five dimensions (Anima, video) over its
        last three alone, leaving the channels out."""
        import importlib

        if module == "nodes_apg":
            from nyxdiffusion import guidance

            return guidance.APG().patch(model, **settings)[0]
        made = getattr(importlib.import_module("comfy_extras." + module), kind).execute(model, **settings)
        result = getattr(made, "result", made)
        return result[0]

    def generate(self, request, count, on_image, stopped):
        references = request.get("_references") or []
        name = self._checkpoint_for(request.get("model")) if references else ""
        family = self.family(name) if references else None
        can = [way["kind"] for way in self.references(name)] if references else []
        cannot = [one["kind"] for one in references if one["kind"] not in can]
        if cannot:
            raise RuntimeError("The model %s cannot use a reference for %s: remove it." % (name, cannot[0]))
        if request.get("regions") and any(one["kind"] != "pose" for one in references):
            # A character reference works through the same attention the regions take over.
            raise RuntimeError("Regions go together with a pose reference only, not with a character or a style reference.")
        self._check_sampling(request)
        self._check_mix(request.get("model"), request.get("mix"))
        variation = request.get("variation")
        # A sheet may be shown at about half of its steps (request["early"]): each picture is
        # then the guess of the clean picture there, and params["_early"] what going on needs
        # (go_on), when its sampler can stop so.
        early = EARLY_SHARE if request.get("early") else None
        # Several pictures at once where the request allows it (nyxdiffusion.batching); a pass
        # the card has no memory for is made again with half as many.
        at_once = 1 if batching.why_not(request, family=self.family(self._checkpoint_for(request.get("model")))) else batching.size(request)
        todo = list(range(count))
        while todo:
            if stopped():
                return
            batch = []
            for number in todo[:at_once]:
                params = dict(request)
                if variation is None:
                    params["seed"] = seed_after(request["seed"], number)
                else:
                    params["subseed"] = seed_after(request["subseed"], number)
                batch.append(params)
            self.live.begin(len(batch), interrupt=self.interrupt)
            self._unread = lora_names.unread(" ".join([str(request.get("prompt") or "")] + [str(one) for one in (request.get("regions") or {}).get("prompts") or []]))
            try:
                made = self._on_queue(lambda batch=batch: self._made(request, batch[0], references, family, early=early,
                                                                     batch=batch if len(batch) > 1 else None), stopped)
            except Exception as error:  # noqa: BLE001 - only running out of memory is taken
                if len(batch) < 2 or not _out_of_memory(error):
                    self._say_parts(error)
                    raise
                at_once = max(1, (len(batch) + 1) // 2)
                logging.warning("[NyxDiffusion] Not enough memory for %d pictures at once: going on with %d.", len(batch), at_once)
                _free_memory()
                # What was left out of the pass that did not fit stays left out.
                left_out = self.live.end()
                todo = [one for number, one in enumerate(todo) if number not in left_out]
                continue
            left_out = self.live.end()
            if stopped() or (made is None and len(left_out) < len(batch)):
                return  # a picture given up half-way is not a picture
            todo = todo[len(batch):]
            if made is None:
                continue  # every picture of the pass was left out: on with the next
            for number, (params, picture) in enumerate(zip(batch, made[0])):
                if number in left_out:
                    continue
                params["model"] = made[1]
                guidance = self.guidance_of(made[1], request.get("guidance"))
                params.pop("guidance", None)
                if guidance is not None:
                    params["guidance"] = guidance  # what it was made with, the model's own said too
                params.pop("ownSchedule", None)
                if own_schedule(self.family(made[1])):
                    params["ownSchedule"] = True  # the Schedule type of the form was not used
                params.pop("unread", None)
                if self._unread:
                    params["unread"] = list(dict.fromkeys(self._unread))  # what of its prompt was left out
                params.pop("caption", None)
                caption = None
                if self.family(made[1]) in ideogram.CAPTIONED:
                    if request.get("regions"):
                        caption = self._laid_out(made[1], request, int(params["width"]), int(params["height"]))
                    elif not request.get("asWritten"):
                        caption = self._change_caption or self.caption_of(made[1], str(request.get("prompt") or ""))
                if caption:
                    params["caption"] = caption  # what the model read in place of the prompt
                step = size_step(self.family(made[1]))
                if step > 8:  # what it was made at, when the size asked for fell between two cells
                    params["width"], params["height"] = int(params["width"]) // step * step, int(params["height"]) // step * step
                params.pop("early", None)
                if len(batch) > 1:
                    params["batch"] = len(batch)  # what the pass was: the page shows a picture's own
                else:
                    params.pop("batch", None)
                if made[2] is not None:
                    params["_early"] = pack_state(state_of(made[2], number) if len(batch) > 1 else made[2])
                on_image(picture, params, "")

    def _say_parts(self, error):
        # type: (BaseException) -> None
        """Says the error of a pass with the parts named for a model only the core knows: sizes that do not go
        together are its text encoder's or its VAE's. Any other error is left to the caller."""
        name, text = getattr(self, "_checkpoint", None), str(error)
        about = self._drawn_by_core(name) if name and re.search(r"shape|size of tensor|mat1|channels|dimension", text) else None
        if about is None or name in text:
            return
        encoders, _, vae = self._parts_beside(name, about)
        raise RuntimeError("The model %s could not draw with the text encoder %s and the VAE %s: one of them, or a LoRA of the prompt, does not fit it. Choose another under the model (ComfyUI: %s)."
                            % (name, " + ".join(encoders) or "of the file", vae or "of the file", text.strip().split("\n")[0][:300])) from error

    def can_stop_early(self):
        return True

    def early_samplers(self):
        return [name for name in EARLY_SAMPLERS if name in self.samplers()]

    def go_on(self, params, state, stopped):
        """A sheet picture that stopped early carried on from where it stopped, with the request
        it was made with (`params`, its references opened again) and the state generate() gave
        (params["_early"], as bytes): the picture one run would have made, the same pixels.
        None when it was given up."""
        references = params.get("_references") or []
        name = self._checkpoint_for(params.get("model")) if references else ""
        family = self.family(name) if references else None
        self._check_sampling(params)
        self._check_mix(params.get("model"), params.get("mix"))
        made = self._on_queue(lambda: self._made(params, params, references, family, resume=unpack_state(state)), stopped)
        return None if made is None or stopped() else made[0][0]

    def _made(self, request, params, references, family, early=None, resume=None, batch=None):
        """The pictures of one pass of generate(): ([pictures], checkpoint, state to go on from or
        None). One picture of `params`, or with `batch` (a params for each, the first `params`)
        those of a pass of several (nyxdiffusion.batching)."""
        import torch

        self._for_pass(request)
        variation = request.get("variation")
        step = size_step(self.family(self._checkpoint_for(request.get("model"))))
        width, height = int(request["width"]) // step * step, int(request["height"]) // step * step
        # The nodes of the pass that add-ons bring (sampling.run_pass), each at its place.
        chosen = request.get("sampling")
        ctx = {"seed": int(params["seed"]), "seeds": [int(one["seed"]) for one in batch] if batch else [int(params["seed"])],
               "width": width, "height": height, "steps": request.get("steps") or 25, "cfg": request.get("cfg"),
               "checkpoint": self._checkpoint_for(request.get("model"))}
        ctx["family"] = self.family(ctx["checkpoint"])
        words = sampling.run_pass("prompt", chosen, {"prompt": request["prompt"], "negative": request["negative"]}, ctx)
        looks = [one for one in references if one["kind"] in LOOKS]
        model, vae, positive, negative = self._conditioning(request.get("model"), words["prompt"], words["negative"],
                                                            request.get("steps") or 25, request.get("mix"), looks, sampler=request.get("sampler"))
        apart = looks if family in APART_FAMILIES else None
        if family in READING_FAMILIES:
            looks = []  # read with the words
        model, positive, negative = self._regional(model, positive, negative, request, width, height)
        encoded = sampling.run_pass("conditioning", chosen, {"positive": positive, "negative": negative}, ctx)
        positive, negative = encoded["positive"], encoded["negative"]
        ctx["vae"] = vae
        model = sampling.apply(model, request.get("sampling"), node=self._node, empty=lambda: self._empty(request.get("model")),
                               helpers=self._sampling_helpers(), family=self.family(self._checkpoint_for(request.get("model"))),
                               cfg=request.get("cfg"))
        latent = {"samples": torch.zeros([len(batch) if batch else 1, 4, height // 8, width // 8])}
        if ctx["family"] == OTHER:
            latent = others.empty(model, len(batch) if batch else 1, width, height)
        for one in references:
            if one["kind"] == "pose" and family == "anima":
                model = self._posed_anima(model, one, width, height)
            elif one["kind"] == "pose" and family == "krea2":
                model, positive, negative = self._posed_krea(model, words["prompt"], words["negative"], vae, one, width, height, request, references)
            elif one["kind"] == "pose":
                positive, negative = self._posed(positive, negative, vae, one, width, height)
        if request.get("_controls"):
            model, positive, negative = self._controlled(model, positive, negative, vae, request["_controls"], width, height,
                                                         dict(request, prompt=words["prompt"], negative=words["negative"]))
        transparent = bool(request.get("transparent"))
        seamless = bool(request.get("seamless"))
        across = request.get("seamless") == "across"
        if seamless and self.family(self._checkpoint_for(request.get("model"))) is not None:
            raise RuntimeError(SEAMLESS_ONLY)
        plain = model
        try:
            if looks and family == "anima":
                model = self._like_anima(model, looks)
            elif looks:
                model, latent = self._like(model, vae, looks, latent, width, height)
            if transparent:
                model = self._layered(model)  # no turbo: its engine is built without the patches
            elif not seamless:  # nor for seamless: its engine pads with zeros
                model = self._turbo_on(model, request, width, height)
            latent = sampling.run_pass("start", chosen, latent, ctx)
            seeds = [int(one["seed"]) for one in batch] if batch else None
            subseeds = [int(one["subseed"]) for one in batch] if batch and variation is not None else None
            second = self._switched(request.get("switch"), request["prompt"], request["negative"], request.get("steps") or 25, request.get("sampler"))
            if second and transparent:
                second["model"] = self._layered(second["model"])
            tiling = [model, vae] + ([second["model"]] if second else [])
            with _NoisePerPicture(seeds) if seeds else _Nothing(), Seamless(tiling if seamless else [], across):
                samples = self._sample(model, positive, negative, latent, request, params["seed"],
                                       subseed=params.get("subseed"), strength=float(variation or 0.0),
                                       switch=second,
                                       early=early, resume=resume, seeds=seeds, subseeds=subseeds, apart=apart)
        finally:
            # Whatever stopped the pass: the adapter is in the loaded model itself, not in a clone.
            if looks and family == "anima":
                self._unlike_anima(plain)
        samples = sampling.run_pass("end", chosen, {"samples": samples}, ctx)["samples"]

        def kept(pictures):
            return [sampling.run_pass("picture", chosen, picture, dict(ctx, index=number)) for number, picture in enumerate(pictures)]

        with Seamless([vae] if seamless else [], across):
            if batch:
                # Each picture decoded on its own: the memory of one, the same pixels. A batch that
                # stopped half-way keeps the state of the whole pass; generate() cuts it (state_of).
                pictures = [self._picture(vae, samples[number:number + 1]) for number in range(len(batch))]
                return kept(pictures), self._checkpoint, self._kept if early is not None else None
            # The last of the batch: references stand before it.
            if transparent:
                return kept([self._with_alpha(vae, samples)]), self._checkpoint, self._kept if early is not None else None
            return kept([self._picture(vae, samples[-1:])]), self._checkpoint, self._kept if early is not None else None

    def enlarge(self, image, scale, upscaler):
        """The picture enlarged by the chosen upscaler alone, at finish()'s size: no model pass."""
        width, height = finish_size(image.width, image.height, float(scale))
        return self._run(lambda: self._enlarged(image.convert("RGB"), width, height, upscaler or ""))

    def can_prepare(self):
        return True

    # ------------------------------------------------------------ GGUF (nyxdiffusion.gguf_models)

    def gguf(self):
        """The GGUF loader: ComfyUI's ComfyUI-GGUF, or the engine's own (use_gguf)."""
        if self._gguf is None:
            from . import gguf_models

            self._gguf = gguf_models.Gguf()
        return self._gguf

    def use_gguf(self, folder, uv=""):
        """The GGUF loader installed into `folder` when asked for (the engine sets it; the ComfyUI
        extension never does)."""
        from . import gguf_models

        self._gguf = gguf_models.Gguf(folder, uv)

    def gguf_state(self):
        """GGUF models for the page: whether they can be loaded, whether the loader can be
        installed here, and the .gguf models found that wait for it."""
        from . import gguf_models

        loader = self.gguf()
        installed = loader.installed()
        state = {"can": installed or loader.can_install(), "installed": installed, "download": gguf_models.DOWNLOAD}
        if not installed:
            state["waiting"] = sorted(self._gguf_families(), key=str.lower)
            state["waiting_video"] = sorted(self._video_files(waiting=True)[0], key=str.lower)
        return state

    def install_gguf(self, say, stopped):
        self.gguf().install(say, stopped)

    # ------------------------------------------------------------ turbo (nyxdiffusion.turbo)

    def use_turbo(self, folder, uv=""):
        """Turbo with its packages and engines in `folder` (the engine sets it; the ComfyUI
        extension never does)."""
        from . import turbo

        self._turbo = turbo.Turbo(folder, uv)
        self._turbo.use_site()

    def can_turbo(self):
        return getattr(self, "_turbo", None) is not None

    def turbo_state(self):
        if not self.can_turbo():
            return {"can": False}
        wanted = self._turbo.wanted()
        if wanted is None:
            import torch

            return {"can": False, "why": "No TensorRT for torch %s is available here." % torch.__version__}
        return {"can": True, "installed": self._turbo.installed(), "download": wanted["download"], "disk": wanted["disk"],
                "engines": [{"checkpoint": one.get("checkpoint", ""), "loras": one.get("loras", []), "width": one.get("width"),
                             "height": one.get("height"), "bytes": one["bytes"]} for one in self._turbo.kept()]}

    def _turbo_key(self, request):
        """The key of the engine a sheet of this request would use, or (None, why)."""
        from . import lora_steps, turbo

        if not self.can_turbo():
            return None, "TensorRT works only in NyxDiffusion's engine."
        why = turbo.why_not(request)
        if why:
            return None, why
        name = self._checkpoint_for(request.get("model"))
        if self.family(name):
            return None, "TensorRT works only with SDXL checkpoints."
        import folder_paths

        path = folder_paths.get_full_path("checkpoints", name) or name
        header = tensors_of(path)
        if isinstance(header, dict) and is_sd15(header):
            return None, "TensorRT works only with SDXL checkpoints."
        prompt, over = lora_steps.split(str(request.get("prompt") or ""), int(request.get("steps") or 25))
        if over:
            return None, "Not with a LoRA whose weight changes over the steps."
        return turbo.key(path, self._with_files(split_loras(prompt)[1]), request["width"], request["height"]), None

    @staticmethod
    def _with_files(loras):
        # type: (List[Tuple[str, Any]]) -> List[Tuple[str, Any, Optional[str]]]
        """The LoRAs of a prompt, each with the file it is read from: an engine holds what was in it."""
        import folder_paths

        files = _files("loras") if loras else []
        found = []
        for name, weight in loras:
            file = lora_names.file_of(name, files, _lora_aliases)
            found.append((name, weight, folder_paths.get_full_path("loras", file) if file else None))
        return found

    def want_turbo(self, on):
        self._turbo_wanted = bool(on)

    def _turbo_sheet_for(self, prompt, side, steps):
        """For a tool's masked pass in a square of this side with these words: the request of a
        sheet whose built engine takes it (its checkpoint the last one used, its LoRAs those of
        the words), when the switch is on; else None. Nothing is built for a tool."""
        from . import lora_steps, turbo

        if not self._turbo_wanted or not self.can_turbo() or not self._turbo.installed():
            return None
        name = self._checkpoint_for(None)
        if not name or self.family(name):
            return None
        words, over = lora_steps.split(str(prompt or ""), int(steps or 25))
        if over:
            return None
        import folder_paths

        path = folder_paths.get_full_path("checkpoints", name) or name
        found = self._turbo.covering(path, self._with_files(split_loras(words)[1]), (int(side) // 8, int(side) // 8))
        if found is None:
            return None
        return {"model": None, "prompt": str(prompt or ""), "steps": int(steps or 25), "width": found["width"],
                "height": found["height"], "turbo": True}

    def turbo_for(self, request):
        made_for, why = self._turbo_key(request)
        if made_for is None:
            return {"state": "off", "why": why}
        if not self._turbo.installed():
            return {"state": "install", "why": ""}
        if self._turbo.ready(made_for):
            return {"state": "ready", "why": ""}
        if self._turbo.building(made_for):
            return {"state": "building", "why": ""}
        failed = self._turbo.failed(made_for)
        if failed:
            return {"state": "failed", "why": failed}
        return {"state": "build", "why": self._turbo.unread(made_for)}

    def install_turbo(self, say, stopped):
        if not self.can_turbo():
            raise RuntimeError("TensorRT works only in NyxDiffusion's engine.")
        self._turbo.install(say, stopped)

    def build_turbo(self, request, stopped):
        """Build the engine for this request's checkpoint, LoRAs and size, on the engine's turn."""
        made_for, why = self._turbo_key(request)
        if made_for is None:
            raise RuntimeError(why)
        if not self._turbo.installed():
            raise RuntimeError("TensorRT is not installed.")
        if self._turbo.ready(made_for):
            return

        def work():
            self._for_pass(request)
            model = self._conditioning(request.get("model"), request["prompt"], request["negative"], request.get("steps") or 25)[0]
            name = self._checkpoint_for(request.get("model"))
            from . import lora_steps

            tags = split_loras(lora_steps.split(request["prompt"], int(request.get("steps") or 25))[0])[1]
            self._turbo.build(model, made_for, int(request["width"]) // 8 * 8, int(request["height"]) // 8 * 8,
                              {"checkpoint": name, "loras": [[tag, weight] for tag, weight in tags]})
            return True

        self._on_queue(work, stopped)

    def _turbo_on(self, model, request, width, height, keep=False):
        """The model with its engine in place of the UNet, when turbo was asked for and the engine
        for this request is built; as it was otherwise. keep: a pass without it keeps the loaded
        engine (a repaint between the finishes of a run)."""
        made_for = self._turbo_key(request)[0] if request.get("turbo") and self.can_turbo() else None
        if made_for is None or not self._turbo.installed() or not self._turbo.ready(made_for):
            if keep:
                return model
            # An engine holds the UNet's weights on the graphics card: a pass without it lets it go.
            if self._turbo is not None and self._turbo.let_go():
                import comfy.model_management

                comfy.model_management.soft_empty_cache()
            return model
        from . import turbo

        try:
            module = self._turbo.module(made_for)
        except Exception as error:
            self._turbo.not_loaded(made_for, error)
            return model
        import comfy.patcher_extension

        model = model.clone()
        model.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.DIFFUSION_MODEL, "nyxdiffusion_turbo",
                                   turbo.wrapper(module, model.model.get_dtype(), (height // 8, width // 8)))
        return model

    def _read_by(self, name, params):
        # type: (str, Dict[str, Any]) -> str
        """What a picture is taken in by, for the key of a prepared finish: the model, the VAE of the request and
        the parts chosen for the model."""
        return "\n".join([name, str(params.get("vae") or ""), json.dumps(self.parts_chosen().get(name, {}), sort_keys=True)])

    def prepare_finish(self, image, params, how):
        """Work out ahead what a finish starts from: the picture enlarged and taken in by the VAE
        (finish() then takes it, the same tensor). True when it is there now."""
        if how.get("enlarge_only"):
            return False
        width, height = finish_size(image.width, image.height, float(how["scale"]), size_step(self.family(self._checkpoint_for(params.get("model")))))
        name = self._checkpoint_for(params.get("model"))
        key = prepared_key(image, width, height, how.get("upscaler") or "", self._read_by(name, params) + "\n" + str(bool(how.get("tiles"))))
        if key in _PREPARED:
            return True

        def start():
            self._for_pass(params)
            vae = self._models(name)[2]
            # As finish() takes it in: a seamless tile's edges wrap round, but not in tiles.
            with Seamless([vae] if params.get("seamless") and not how.get("tiles") else [], params.get("seamless") == "across"):
                return self._start_of_finish(key, image, width, height, how.get("upscaler") or "", vae)

        self._run(start)
        return True

    def _start_of_finish(self, key, image, width, height, upscaler, vae):
        """The latent a finish starts from: kept from prepare_finish, or made now and kept."""
        import numpy as np
        import torch

        found = _PREPARED.get(key)
        if found is not None:
            _PREPARED.move_to_end(key)
            return found
        enlarged = self._enlarged(image, width, height, upscaler)
        pixels = torch.from_numpy(np.asarray(enlarged.convert("RGB")).astype(np.float32) / 255.0)[None]
        made = vae.encode(pixels[:, :, :, :3])
        _PREPARED[key] = made
        while len(_PREPARED) > PREPARED_KEEP:
            _PREPARED.popitem(last=False)
        return made

    def finish(self, image, params, how):
        """Enlarge the picture with the chosen upscaler, then go over the whole of it with the
        model, starting from the enlarged picture, with the prompt and settings it was made with."""
        width, height = finish_size(image.width, image.height, float(how["scale"]), size_step(self.family(self._checkpoint_for(params.get("model")))))
        key = prepared_key(image, width, height, how.get("upscaler") or "",
                           self._read_by(self._checkpoint_for(params.get("model")), params) + "\n" + str(bool(how.get("tiles"))))
        seed = params.get("seed")
        request = self._settings(params.get("sampler"), params.get("scheduler"), params.get("steps"), params.get("cfg"))
        request["sampling"] = params.get("sampling")  # "Discard penultimate sigma" is the schedule's own
        first = int(request["steps"])
        if how.get("hires_steps"):
            request.update(steps=int(how["hires_steps"]), whole=True)
        # The A1111 family begins the second pass from the noise of the first one's seeds, the variation's too.
        varied = params.get("variation") if (params.get("sampling") or {}).get("a1111noise") else None
        if varied and params.get("starts"):
            request["starts"] = params["starts"]
        self._check_sampling(params)
        self._check_mix(params.get("model"), params.get("mix"))

        def work():
            import numpy as np
            import torch

            self._for_pass(params)
            second = request["steps"] if request.get("whole") else steps_for(request["steps"], float(how["denoise"]))  # the steps this pass runs
            looks = [one for one in params.get("_references") or [] if one["kind"] in LOOKS] if not how.get("tiles") else []
            model, vae, positive, negative = self._conditioning(params.get("model"), str(params.get("prompt") or ""),
                                                                str(params.get("negative") or ""), first, params.get("mix"), looks,
                                                                sampler=request.get("sampler"), hires=second)
            if self.family(self._checkpoint_for(params.get("model"))) in READING_FAMILIES:
                looks = []  # read with the words
            # A picture made with regions is finished with them.
            model, positive, negative = self._regional(model, positive, negative, dict(params, sampler=request.get("sampler"), steps=first), width, height, hires=second)
            # The sampling options it was made with go on in finishing too.
            model = sampling.apply(model, params.get("sampling"), node=self._node, empty=lambda: self._empty(params.get("model")),
                                   helpers=self._sampling_helpers(), family=self.family(self._checkpoint_for(params.get("model"))),
                                   cfg=request.get("cfg"))
            # A pose reference kept in finishing (how["pose"]: the core opens it into
            # "_references"), at the finished picture's size.
            poses = [one for one in params.get("_references") or [] if one["kind"] == "pose"]
            if poses:
                family = self.family(self._checkpoint_for(params.get("model")))
                for one in poses:
                    if family == "anima":
                        model = self._posed_anima(model, one, width, height)
                    elif family == "krea2":
                        model, positive, negative = self._posed_krea(model, str(params.get("prompt") or ""), str(params.get("negative") or ""), vae,
                                                                     one, width, height, params, params.get("_references") or [])
                    else:
                        positive, negative = self._posed(positive, negative, vae, one, width, height)
            # The pose guides of the request, with all their own settings ("_controls" opened by
            # the core).
            guides = [unit for unit in params.get("_controls") or [] if unit.get("type") == "pose"]
            if guides:
                model, positive, negative = self._controlled(model, positive, negative, vae, guides, width, height, params)
            # A tiled finish (how["tiles"]): the model goes over the picture in tiles of its own size.
            tiles = tiled.Tiles(on_tile=self.live.box) if how.get("tiles") else None
            if tiles is not None:
                model = tiles.apply(model.clone())
            # Turbo, when asked for and built: the engine of the picture's sheet takes its finish
            # too (never in tiles).
            # A seamless tile is finished seamless (its edges wrap round), never in tiles nor by Turbo.
            seamless = bool(params.get("seamless")) and tiles is None
            across = params.get("seamless") == "across"
            if tiles is None and not seamless:
                model = self._turbo_on(model, params, params.get("width") or image.width, params.get("height") or image.height)
            with Seamless([model, vae] if seamless else [], across):
                # Enlarged and taken in by the VAE: worked out ahead while the sheet was looked at, or now.
                latent = {"samples": self._start_of_finish(key, image, width, height, how.get("upscaler") or "", vae)}
                plain, adapted = model, bool(looks) and self.family(self._checkpoint_for(params.get("model"))) == "anima"
                try:
                    # The character it was made to follow, followed again at this size.
                    if adapted:
                        model = self._like_anima(model, looks, again=True)
                    elif looks:
                        model, latent = self._like(model, vae, looks, latent, width, height, denoise=float(how["denoise"]))
                    samples = self._sample(model, positive, negative, latent, request,
                                           seed if isinstance(seed, int) and seed >= 0 else int(time.time()) % (2 ** 31),
                                           denoise=float(how["denoise"]),
                                           subseed=params.get("subseed") if varied else None, strength=float(varied or 0.0))
                    if looks and not adapted:
                        samples = samples[-1:]  # the references stand before the picture
                finally:
                    if adapted:
                        self._unlike_anima(plain)
                if tiles is not None and not tiles.seen:
                    raise RuntimeError("Hires fix did not use tiles.")
                return self._picture(vae, samples)

        try:
            return self._run(work), ""
        except Exception as error:  # noqa: BLE001 - only running out of memory is taken
            looks = [one for one in params.get("_references") or [] if one["kind"] in LOOKS]
            if not looks or how.get("tiles") or not _out_of_memory(error):
                raise
            # Each reference is as much again for the card as the picture: the pass that fitted
            # before without it is made, and the record says so.
            logging.warning("[NyxDiffusion] Not enough memory to follow the character reference in Hires fix: going on without it.")
            _free_memory()
        how["look_not"] = LOOK_MEMORY
        kept = [one for one in params["_references"] if one["kind"] not in LOOKS]
        return self.finish(image, dict(params, _references=kept), how)

    def repaint(self, image, mask, params, how):
        """The spot repainted large and put back, with the checkpoint the picture was made
        with when ComfyUI has it. The same numbers as on the A1111 family: a 1024 square, 64
        pixels around the spot, an edge 8 pixels soft."""
        import numpy as np
        from PIL import Image

        settings = self._settings(params.get("sampler"), params.get("scheduler"), params.get("steps"), params.get("cfg"))
        rgb = np.asarray(image.convert("RGB"))
        area = np.asarray(mask.convert("L").resize(image.size)) > 127
        if not area.any():
            raise RuntimeError("Nothing is painted over: there is no spot to repaint.")

        # Soft edges: the repaint fades in over how["blur"] pixels, through Differential Diffusion.
        soft = bool(how.get("soft"))
        if soft and not _differential(None, probe=True):
            raise RuntimeError("This ComfyUI has no Differential Diffusion: turn Soft edges off.")
        levels = np.full(area.shape, float(how["strength"]), np.float32) if soft else None
        # An inpainting ControlNet (how["inpaint"], its file): a union model told "repaint".
        guide = {"model": str(how["inpaint"]), "kind": "repaint", "weight": 1.0, "end": 1.0} if how.get("inpaint") else None
        # Turbo: the engine of the picture's sheet, when the words of the pass load the same LoRAs.
        sheet = dict(params, prompt=how["prompt"]) if params.get("turbo") else None
        # A face put on from another picture, or (how["looks_own"]) the character the picture was
        # made to follow: followed inside the spot by the model's own attention, or by Anima's adapter.
        looks = how.get("looks") or None
        if looks:
            if self.family(self._checkpoint_for(params.get("model"))) not in ((None, "anima") + READING_FAMILIES if how.get("looks_own") else (None,)):
                raise RuntimeError("Face replacement works with SD 1.5 and SDXL checkpoints only.")
            sheet = None  # turbo's engine does not take the reference beside the picture

        # The spot and what is around it matched at each step (nyxdiffusion.around).
        turns = 0
        if how.get("around"):
            turns = around.TURNS.get(self.family(self._checkpoint_for(params.get("model"))) or "", 0)
            if not turns:
                raise RuntimeError("Fit what is around does not work with this checkpoint: turn it off.")
        # The sampling options the picture was made with, as in its Hires fix; not beside a face put on
        # from elsewhere, which takes the same attention (the picture's own went with them). What keeps the answers of the steps before
        # would take the turns between two steps for steps.
        kept = dict((name, given) for name, given in (params.get("sampling") or {}).items() if not (turns and name in sampling.CACHES))
        if kept and (not looks or how.get("looks_own")):
            settings["sampling"] = kept
            self._check_sampling(dict(params, regions=None, prompt=how["prompt"]))

        def work():
            self._for_pass(params)
            return self._masked(rgb, area, how["prompt"], str(how.get("negative") or params.get("negative") or ""), float(how["strength"]),
                                int(how["seed"]), settings, 1024, int(how.get("padding", 64)), float(how.get("blur", 24)) if soft else 8.0,
                                levels=levels, guide=guide, checkpoint=params.get("model"), turbo=sheet, looks=looks, mix=params.get("mix"),
                                turns=turns)

        return Image.fromarray(self._run(work)), ""

    def inpaint_model(self):
        from .host import inpaint_controlnet

        return inpaint_controlnet(_files("controlnet"))

    def fit_way(self, model):
        import folder_paths

        from .host import NO_INPAINT_MODEL

        name = self._checkpoint_for(model)
        family = self.family(name)
        if family in around.TURNS:
            return "turns", ""
        base, net = "" if family else self._checkpoint_base(name), self.inpaint_model()
        made_for = self._base_of_file(folder_paths.get_full_path("controlnet", net)) if net else "SDXL"
        if family or (base and made_for and base != made_for):
            return "", ("Fit what is around does not work with %s: the inpainting ControlNet is made for %s checkpoints. "
                        "Turn it off." % (os.path.basename(name), made_for or "SDXL"))
        return ("control", "") if net else ("missing", NO_INPAINT_MODEL)

    def _checkpoint_base(self, name):
        # type: (str) -> str
        """"SD 1.5", "SD 2" or "SDXL" by the header of a checkpoint; "" where it cannot be told."""
        import folder_paths

        return self._base_of_file(folder_paths.get_full_path("checkpoints", name))

    def anatomy(self):
        """The anatomy tool's masked pass, with a ControlNet for its guide and Differential
        Diffusion for its soft edges. The checkpoint is the picture's own or the one chosen for
        the repair (Works.repair_params), as Inpaint has it; the one used last where none is known."""
        from .tools.anatomy import web as anatomy

        host = self

        class ComfyAnatomy(anatomy.Host):
            name = "comfyui"

            def can_inpaint(self):
                return True

            def can_soften(self):
                return _differential(None, probe=True)

            def samplers(self):
                return host._tool_samplers()

            def controlnets(self):
                return sorted(_files("controlnet"), key=str.lower)

            def inpaint(self, image, area, prompt, negative, strength, seed, model, guide=None):
                params = model.get("params") or {}
                if params.get("refused"):
                    raise RuntimeError(params["refused"])
                settings = host._settings(model.get("sampler"), params.get("scheduler"), model.get("steps"), model.get("cfg"))
                prompt = with_loras_of(prompt, params)
                if params.get("sampling"):  # those the picture was made with, as in Inpaint
                    settings["sampling"] = params["sampling"]
                    host._check_sampling(dict(params, regions=None, prompt=prompt))
                # Anima hardly sees what is around a hand and paints a background of its own behind it, which ends
                # in an edge: the two are matched at each step, as in Inpaint. Tried for a hand on no other family.
                family = host.family(host._checkpoint_for(params.get("model")))
                turns = around.TURNS[family] if model.get("fit") and family == "anima" else 0
                if turns and settings.get("sampling"):  # as in repaint(): they would take the turns for steps
                    settings["sampling"] = dict((name, given) for name, given in settings["sampling"].items() if name not in sampling.CACHES)
                follow = None
                if guide is not None:
                    if not guide.model:
                        raise RuntimeError("ControlNet needs a model: pick one, or turn ControlNet off.")
                    follow = {"model": guide.model, "kind": guide.kind, "weight": guide.weight, "end": guide.end,
                              "image": guide.image}

                def work():
                    # The checkpoint of this repair alone does not become the one in use. Lent on the
                    # engine's turn, not before it: what is drawn meanwhile keeps its own.
                    with host.aside() if params.get("lent") else contextlib.nullcontext():
                        return repaired()

                def repaired():
                    host._for_pass(params)
                    used = host._checkpoint_for(params.get("model")) == host._checkpoint_for(None)
                    # Turbo: a built engine of a sheet with these words takes the pass when it fits.
                    sheet = host._turbo_sheet_for(prompt, int(model["resolution"]), settings.get("steps")) if used else None
                    return host._masked(image, area, prompt, negative, float(strength), int(seed), settings,
                                        int(model["resolution"]), int(model["padding"]), float(model["blur"]),
                                        levels=model.get("levels"), guide=follow, turbo=sheet,
                                        checkpoint=params.get("model") or None, mix=params.get("mix"), turns=turns)

                return host._run(work)

        return ComfyAnatomy()

    def text(self):
        """The text tool's blending pass over the new letters, guided by their edges with a
        ControlNet when asked. The checkpoint is the one NyxDiffusion used last."""
        from .tools.textfix import blend_mask
        from .tools.textfix import web as textfix

        host = self

        class ComfyText(textfix.Host):
            name = "comfyui"

            def can_blend(self):
                return True

            def samplers(self):
                return host._tool_samplers()

            def controlnets(self):
                return sorted(_files("controlnet"), key=str.lower)

            def model_dir(self):
                # The detector's models, in the engine folder.
                if ENGINE_DIR:
                    return os.path.join(ENGINE_DIR, "textfix")
                return textfix.Host.model_dir(self)

            def blend(self, image, selection, model):
                import numpy as np
                from PIL import Image

                rgb = np.asarray(image.convert("RGB"))
                area = np.asarray(blend_mask(rgb.shape[:2], selection)).astype(bool)
                if not area.any():
                    return image
                settings = host._settings(model.get("sampler"), None, model.get("steps"), model.get("cfg"))
                seed = int(model.get("seed", -1))
                if seed < 0:
                    seed = int(time.time() * 1000) % (2 ** 31)
                follow = None
                if model.get("guide"):
                    follow = {"model": model["guide"], "kind": "outline", "weight": float(model["guideWeight"]),
                              "end": 1.0, "image": None}

                def work():
                    host._for_pass({})
                    # Turbo, as for the anatomy tool: a built engine that takes the pass when it fits
                    # (never with the outline guide).
                    sheet = host._turbo_sheet_for(model.get("prompt") or "", int(model["resolution"]), settings.get("steps"))
                    return host._masked(rgb, area, model.get("prompt") or "", model.get("negative") or "",
                                        float(model["strength"]), seed, settings, int(model["resolution"]),
                                        int(model["padding"]), float(max(2, round(0.3 * selection.height()))), guide=follow,
                                        turbo=sheet)

                return Image.fromarray(host._run(work))

        return ComfyText()


def _differential(model, probe=False):
    """The model wrapped by ComfyUI's Differential Diffusion, or None where it is missing.
    Newer ComfyUI has it as a schema node (execute), older as a plain one (apply).
    probe: only say whether this ComfyUI has it."""
    try:
        from comfy_extras.nodes_differential_diffusion import DifferentialDiffusion
    except ImportError:
        return False if probe else None
    if probe:
        return True
    if hasattr(DifferentialDiffusion, "execute"):
        out = DifferentialDiffusion.execute(model)
        return getattr(out, "result", out)[0]
    return DifferentialDiffusion().apply(model)[0]


def _slerp(first, second, amount):
    """Between two noises, along the sphere they lie on: a mix that is still noise, which a
    straight mix of the two would not be."""
    import torch

    a, b = first.flatten().double(), second.flatten().double()
    cosine = torch.clamp(torch.dot(a / a.norm(), b / b.norm()), -1.0, 1.0)
    angle = torch.acos(cosine)
    if float(angle.abs()) < 1e-6:
        return first
    sine = torch.sin(angle)
    mixed = (torch.sin((1.0 - amount) * angle) / sine) * a + (torch.sin(amount * angle) / sine) * b
    return mixed.reshape(first.shape).to(first.dtype)
