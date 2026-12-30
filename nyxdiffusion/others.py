# Copyright (C) 2026 KazeKaze93
# SPDX-License-Identifier: GPL-3.0-or-later
"""Picture models ComfyUI's core knows and no family of ours does.

The core tells a model by the names and sizes of its tensors (comfy.model_detection), and its model
classes say which kind of latent it draws in and which text encoder reads for it (clip_target). Both
are asked here on the headers alone, with tensors that hold nothing, so no list of models is kept
beside the core's: a newer core brings its models with it. What the core does not say is short, and
is written here: which of its models draw no pictures from words, and the names VAE files go by.

Nothing of this was tried with each model; the page says so (docs/ARCHITECTURE.md)."""
import os
import re
import types
from typing import Any, Dict, List, Optional, Tuple

from .shared import tensors_of

# The core's models that are something else than a picture from words, by the name of their class or
# the start of it, told what they are; the latent tells the videos, the sounds and most of the rest.
NOT_DRAWING = [
    (("LotusD", "DepthAnything", "RT_DETR", "SAM3"), "a model that reads a picture"),
    (("PiD", "SeedVR2", "SD_X4Upscaler", "KandinskyImageSR", "HunyuanImage21Refiner", "WAN22_RelayVSR", "HunyuanVideo15_SR"), "an upscaler"),
    (("FluxInpaint",), "an inpainting model"),
    (("SD15_instructpix2pix", "SDXL_instructpix2pix", "JoyImage"), "a model that edits a picture"),
    (("SDXLRefiner",), "a refiner"),
    (("StableAudio", "ACEStep", "AceMusic", "MiniMaxMusic", "YuE"), "a sound model"),
    (("Trellis", "Hunyuan3D", "Direct3D", "TripoSplat", "Stable_Zero123", "SV3D"), "a 3D model"),
    (("SVD", "WAN2", "WAN_", "PAN2", "Cosmos1", "CosmosT2V", "CosmosI2V", "CogVideo", "LTX", "GenmoMochi", "MiniMaxH3", "HunyuanVideo", "Kandinsky5"), "a video model"),
    (("Stable_Cascade",), "a model in several stages"),
]
# Classes a start above would take that do draw.
DRAWING = ("CosmosT2IPredict2", "Kandinsky5Image", "MiniMaxH3Image")
# What a name says the tensors do not: a model that edits or paints in has those of the one that draws.
NAMED = [("inpaint", "an inpainting model"), ("fill", "an inpainting model"), ("edit", "a model that edits a picture"), ("_e1", "a model that edits a picture"),
         ("video2world", "a video model"), ("refiner", "a refiner")]
# The words in the names of the VAE files for each kind of latent (comfy.latent_formats).
VAES = {"SD15": ("vae-ft-mse", "sd15", "sd-vae"), "SDXL": ("sdxl_vae", "sdxl-vae", "sdxl"), "SD3": ("sd3", "sd35", "sd3.5"),
        "Flux": ("ae", "flux_vae", "flux-vae"), "Flux2": ("flux2-vae", "flux2_vae"), "Wan21": ("qwen_image_vae", "wan_2.1_vae", "wan2.1_vae"),
        "Wan22": ("wan2.2_vae", "wan_2.2_vae"), "HunyuanImage21": ("hunyuan_image_2.1_vae",), "QwenImage21": ("qwen_image_2.1", "qwen_image_21"),
        "MageFlow": ("mage_flow_vae",)}
# What the core calls the VAE of a model that draws the pixels themselves.
PIXELS = "pixel_space"
# Careful values: what most flow models give a picture with. The user's own are kept for each model.
DEFAULTS = {"steps": 30, "cfg": 4.0, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024}
QUICK = {"steps": 8, "cfg": 1.0}
QUICK_WORDS = ("turbo", "schnell", "lightning", "hyper", "distill", "_fast", "-fast", "fast_", "fast-", "4step", "8step")

_KNOWN = {}  # type: Dict[Any, Any]   # (what, path, changed, size): what was told


def _once(what, path, find):
    try:
        about = os.stat(path)
    except (OSError, TypeError, ValueError):
        return None
    key = (what, path, about.st_mtime, about.st_size)
    if key not in _KNOWN:
        try:
            _KNOWN[key] = find()
        except Exception:  # noqa: BLE001 - a file the core cannot tell is one we cannot
            _KNOWN[key] = None
    return _KNOWN[key]


def hollow(header):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """A state dict with the names, the sizes and the types a header tells, and nothing in it."""
    import torch
    from safetensors.torch import _TYPES

    return dict((name, torch.empty(tuple(about["shape"]), dtype=_TYPES.get(about.get("dtype"), torch.float32), device="meta"))
                for name, about in header.items() if name != "__metadata__" and isinstance(about, dict) and "shape" in about)


def model_class(header):
    # type: (Dict[str, Any]) -> Any
    """The core's own configuration of the model a header is of (comfy.supported_models), or None."""
    import comfy.model_detection
    import comfy.utils

    state, said = hollow(header), header.get("__metadata__") or None
    prefix = comfy.model_detection.unet_prefix_from_state_dict(state)
    if not any(name.startswith(prefix) for name in state):
        prefix = ""
    return comfy.model_detection.model_config_from_unet(state, prefix, metadata=said)


def _reader(config, state=None):
    # type: (Any, Any) -> str
    """The module of the core that reads the words for a model: what its text encoder is told by."""
    try:
        target = config.clip_target(state_dict=state or {})
    except Exception:  # noqa: BLE001 - some look for the encoder inside the file
        target = None
    if target is not None:
        return str(getattr(target.tokenizer, "__module__", "") or "").rsplit(".", 1)[-1]
    return str((config.unet_config or {}).get("image_model") or "")  # HiDream: the core has the encoder, and does not say so


def ours_not(name, path):
    # type: (str, str) -> bool
    """Whether a file is left to the core: no family of any station takes it, it is no UNet of SD, and nothing
    else is known of it by its header."""
    from . import what_model

    header = tensors_of(path)
    return bool(header) and not what_model.known(name, header)


def told(path, header=None):
    # type: (str, Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]
    """{"called": the name of a model's class in the core, "what": "" for one that draws a picture from
    words, else what it is, "reader": the module of its text encoder, "latent": the kind of its latent}; None
    for a file the core does not tell."""
    def find():
        found = header if header is not None else tensors_of(path)
        config = model_class(found) if isinstance(found, dict) and found else None
        if config is None:
            return None
        name, latent = type(config).__name__, config.latent_format
        what = ""
        if name not in DRAWING:
            what = next((said for starts, said in NOT_DRAWING if name.startswith(starts)), "")
            if not what and int(getattr(latent, "latent_dimensions", 2)) == 3:
                what = "a video model"
            if not what and int(getattr(latent, "latent_dimensions", 2)) == 1:
                what = "a sound model"
        file = os.path.basename(path).lower()
        if any(one.endswith("time_text_embed.addition_t_embedding.weight") for one in found):
            what = "a model that draws in layers"  # Qwen-Image-Layered: the core calls it Qwen-Image
        what = what or next((said for word, said in NAMED if word in file), "")
        return {"called": name, "what": what, "reader": _reader(config), "latent": type(latent).__name__,
                "widths": widths(found), "channels": int(getattr(latent, "latent_channels", 4) or 4), "pixels": int(getattr(latent, "spacial_downscale_ratio", 8) or 8) == 1}

    return _once("model", path, find)


# The tensors by which a model takes the words in, outside its blocks: as wide as its text encoder's output.
WORDS_IN = re.compile(r"(txt|text|context|caption|cap_embed|llm|cond_seq|byt5)")
IN_BLOCKS = re.compile(r"(blocks|layers|refiner)\.\d+\.")
WORDS_OF = ("embed_tokens.weight", "token_embedding.weight", "shared.weight", "word_embeddings.weight")


def widths(header):
    # type: (Dict[str, Any]) -> List[int]
    """How wide the words are that a model takes; [] where its tensors do not say."""
    found = set()
    for name, about in header.items():
        shape = about.get("shape") if isinstance(about, dict) else None
        if shape and len(shape) == 2 and WORDS_IN.search(name.rsplit("model.", 1)[-1]) and not IN_BLOCKS.search(name) \
                and not name.startswith(("text_encoders.", "vae.", "first_stage_model.", "conditioner.", "cond_stage_model.")):
            found.add(int(shape[1]))
    return sorted(found)


def wide_enough(about, path):
    # type: (Dict[str, Any], str) -> bool
    """Whether a text encoder gives words as wide as the model takes them, one of its layers or several side by
    side; True where one of the two does not say."""
    own = next((int(one["shape"][1]) for name, one in tensors_of(path).items() if name.endswith(WORDS_OF) and len(one.get("shape") or ()) == 2), 0)
    return not own or not about["widths"] or any(width % own == 0 for width in about["widths"])


def quick(name):
    # type: (str) -> bool
    return any(word in os.path.basename(name).lower() for word in QUICK_WORDS)


def made_for(name):
    # type: (str) -> Dict[str, Any]
    return dict(DEFAULTS, **(QUICK if quick(name) else {}))


# ------------------------------------------------------------ the text encoder

def _asked(states, kind):
    # type: (List[Dict[str, Any]], Any) -> str
    """The module of the class the core would load these text encoder files with, as this type of CLIP: its
    own load_text_encoder_state_dicts, run with a CLIP that only says what it was given."""
    import comfy.sd

    seen = []

    def noted(target=None, *_, **__):
        seen.append(target)
        raise StopIteration

    load = comfy.sd.load_text_encoder_state_dicts
    asked = types.FunctionType(load.__code__, dict(load.__globals__, CLIP=noted), load.__name__, load.__defaults__, load.__closure__)
    asked.__kwdefaults__ = load.__kwdefaults__
    try:
        asked([dict(state) for state in states], clip_type=kind)
    except Exception:  # noqa: BLE001 - our StopIteration, or files this type does not go with
        pass
    return str(getattr(getattr(seen[0], "tokenizer", None), "__module__", "") or "").rsplit(".", 1)[-1] if seen else ""


def _types(reader):
    # type: (str) -> List[Any]
    """The core's types of CLIP, those named like the reader first: "hunyuan_image" for HUNYUAN_IMAGE."""
    import comfy.sd

    def plain(word):
        return "".join(letter for letter in word.lower() if letter.isalnum())

    return sorted(comfy.sd.CLIPType, key=lambda one: (plain(one.name) not in plain(reader) and plain(reader) not in plain(one.name), one.value))


def encoder_kind(path):
    # type: (str) -> str
    """What the core takes a text encoder file for (comfy.sd.TEModel); "" for one it does not tell."""
    def find():
        import comfy.sd
        found = comfy.sd.detect_te_model(hollow(tensors_of(path)))
        return found.name if found is not None else ""

    return _once("encoder", path, find) or ""


def encoders_for(about, files):
    # type: (Dict[str, Any], List[Tuple[str, str]]) -> Tuple[List[str], str]
    """([names of the text encoder files to load together], the type of CLIP to load them as) for a model
    (told()); ([], "") when none of `files` ((name, path)) is one of its. Of two files of one kind the first by
    name is taken; each kind the module takes goes in, as SD 3.5 has three."""
    reader = about["reader"]
    if not reader:
        return [], ""

    def fit(path):
        def find():
            state, kind = hollow(tensors_of(path)), encoder_kind(path)
            # A file the core has no place for is taken for SD 1.5's CLIP: any type would seem to go with it.
            if kind != "CLIP_L" and _asked([state], _plain()) == "sd1_clip":
                return ""
            return next((one.name for one in _types(reader) if _asked([state], one) == reader), "")
        return _once("reads " + reader, path, find) or ""

    kinds, by_type = set(), {}  # type: Any, Dict[str, List[Tuple[str, str]]]
    for name, path in sorted(files, key=lambda one: one[0].lower()):
        kind, taken = encoder_kind(path), fit(path)
        if kind and taken and (taken, kind) not in kinds:
            kinds.add((taken, kind))
            by_type.setdefault(taken, []).append((name, path))
    for kind, group in sorted(by_type.items(), key=lambda one: -len(one[1])):
        wide = [one for one in group if wide_enough(about, one[1])]
        if not wide:
            continue
        if len(group) > 1 and check(reader, [path for _, path in group], kind):
            group = [max(wide, key=lambda one: os.path.getsize(one[1]))]
        return [name for name, _ in group], kind
    return [], ""


def _plain():
    import comfy.sd
    return comfy.sd.CLIPType.STABLE_DIFFUSION


def type_of(reader, paths):
    # type: (str, List[str]) -> str
    """The type of CLIP under which files chosen by hand are read by this module, "" when none does so."""
    states = [hollow(tensors_of(path)) for path in paths]
    return next((kind.name for kind in _types(reader) if _asked(states, kind) == reader), "")


def check(reader, paths, kind):
    # type: (str, List[str], str) -> str
    """"" when the core reads these files together by the module the model needs, else the module it would take."""
    import comfy.sd

    found = _asked([hollow(tensors_of(path)) for path in paths], comfy.sd.CLIPType[kind])
    return "" if found == reader else found or "?"


# ------------------------------------------------------------ the VAE

def vae_channels(path):
    # type: (str) -> int
    """How many channels the latent of a VAE file has, by its header; 0 when it does not say."""
    def find():
        header = tensors_of(path)
        for end, side in (("decoder.conv_in.weight", 1), ("decoder.conv1.weight", 1), ("post_quant_conv.weight", 0)):
            for name, about in header.items():
                if name == end or name.endswith("." + end):
                    return int(about["shape"][side])
        return 0

    return _once("vae", path, find) or 0


def vae_for(about, files):
    # type: (Dict[str, Any], List[str]) -> Optional[str]
    """The VAE file for a model (told()), by the names its kind of latent goes by; None when there is none."""
    from .comfy import part_named

    if about.get("pixels"):
        return PIXELS
    return part_named(files, VAES.get(about["latent"], (about["latent"].lower(),)))


def lora_names_for(state, key_map):
    # type: (Dict[str, Any], Dict[str, Any]) -> Dict[str, Any]
    """A LoRA with its layers under the names the core knows (`key_map`): Lumina 2's come from diffusers, which
    says `attn` where the core says `attention`. Its three layers of attention are one in the core, whose own map
    takes them for equally wide, which Lumina 2's are not: they are joined here. Names the core knows stay."""
    state = _joined(state, key_map)

    def named(key):
        other = key.replace(".attn.", ".attention.")
        return other if not _layer_of(key, key_map) and _layer_of(other, key_map) else key

    return dict((named(key), value) for key, value in state.items())


def _joined(state, key_map):
    # type: (Dict[str, Any], Dict[str, Any]) -> Dict[str, Any]
    """The parts of a LoRA for to_q, to_k and to_v as one part for the layer `attention.qkv` of the model: beside
    each other in rank, each in the rows of its own."""
    import torch

    left = dict(state)
    for key in state:
        found = re.match(r"(?:transformer\.|diffusion_model\.)?(.+)\.attn\.to_q\.lora_A\.weight$", key)
        whole = "diffusion_model.%s.attention.qkv" % found.group(1) if found else ""
        layers = [key.replace(".to_q.lora_A.weight", ".to_%s" % one) for one in "qkv"]
        if whole not in key_map or not all(layer + side in state for layer in layers for side in (".lora_A.weight", ".lora_B.weight")):
            continue
        downs, ups = [], []
        for layer in layers:
            down, up, alpha = left.pop(layer + ".lora_A.weight"), left.pop(layer + ".lora_B.weight"), left.pop(layer + ".alpha", None)
            downs.append(down)
            ups.append(up if alpha is None else up * (float(alpha) / down.shape[0]))
        left[whole + ".lora_A.weight"], left[whole + ".lora_B.weight"] = torch.cat(downs), torch.block_diag(*ups)
    return left


def _layer_of(key, key_map):
    # type: (str, Dict[str, Any]) -> str
    """The layer a key of a LoRA belongs to, of those the core knows; '' for none of them."""
    parts = key.split(".")
    return next((name for name in (".".join(parts[:end]) for end in range(len(parts), 0, -1)) if name in key_map), "")


def changes_something(state, key_map):
    # type: (Dict[str, Any], Dict[str, Any]) -> bool
    """Whether a LoRA has a layer of the model at all: put on without one it does nothing, and nobody says so."""
    return any(_layer_of(key, key_map) for key in state)


def empty(model, count, width, height):
    # type: (Any, int, int, int) -> Dict[str, Any]
    """An empty latent of the kind the model says it draws in."""
    import torch

    kind = model.get_model_object("latent_format")
    cell = int(getattr(kind, "spacial_downscale_ratio", 8) or 8)
    size = [count, int(kind.latent_channels)] + ([1] if int(getattr(kind, "latent_dimensions", 2)) == 3 else []) + [height // cell, width // cell]
    return {"samples": torch.zeros(size)}
