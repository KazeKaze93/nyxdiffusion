"""Sampling options: what the host's own extensions do to the model, applied by NyxxWorks itself
in its passes, on both hosts. Every option is off unless the request turns it on.

Each option is one of ComfyUI's nodes, which both hosts have (reForge carries them in
ldm_patched.contrib, ComfyUI in comfy_extras), put on a clone of the model for one pass:

- deepshrink: Kohya's deep shrink, the UNet's insides drawn smaller in the early steps, so a
  picture above the model's size gets one body, not two;
- hypertile: self-attention in the larger layers runs over tiles of the picture, faster at
  large sizes (finishing);
- freeu: FreeU v2, the UNet's backbone and skip features weighted anew;
- fresca: FreSca, the guidance's low and high frequencies scaled apart;
- sag: self-attention guidance;
- pag: perturbed-attention guidance;
- apg: adaptive projected guidance, CFG with less over-saturation;
- tcfg: tangential damping of the negative;
- perpneg: Perp-Neg, the negative's part that runs along the prompt taken out (NyxxWorks' own,
  on the hosts' sampling helpers).

A request carries them as "sampling": {name: true or {setting: value}}; an option that is absent
or false is off. Plain Python, nothing of a host: the host hands in a function that runs one of
its nodes.
"""
from typing import Any, Callable, Dict, List, Optional, Tuple

# The ways the downscale node resizes, as both hosts' node lists them.
RESIZE = ["bicubic", "nearest-exact", "bilinear", "area", "bislerp"]

# name: (module of the node, its class, {setting: (default, lowest, highest)}, UNet only).
# Limits and defaults are the nodes' own, except HyperTile's depth (see below). Numbers that
# are whole in the node are ints here; scale_depth is the one switch.
OPTIONS = {
    # Depth 1, not the node's 0: depth 0 tiles only the full-size layers, and SDXL has no
    # attention there, so at 0 HyperTile does nothing on SDXL (measured: the same picture).
    "hypertile": ("nodes_hypertile", "HyperTile",
                  {"tile_size": (256, 1, 2048), "swap_size": (2, 1, 128), "max_depth": (1, 0, 10), "scale_depth": (False, None, None)}, True),
    "freeu": ("nodes_freelunch", "FreeU_V2",
              {"b1": (1.3, 0.0, 10.0), "b2": (1.4, 0.0, 10.0), "s1": (0.9, 0.0, 10.0), "s2": (0.2, 0.0, 10.0)}, True),
    "fresca": ("nodes_fresca", "FreSca",
               {"scale_low": (1.0, 0.0, 10.0), "scale_high": (1.25, 0.0, 10.0), "freq_cutoff": (20, 1, 10000)}, False),
    "sag": ("nodes_sag", "SelfAttentionGuidance", {"scale": (0.5, -2.0, 5.0), "blur_sigma": (2.0, 0.0, 10.0)}, True),
    "pag": ("nodes_pag", "PerturbedAttentionGuidance", {"scale": (3.0, 0.0, 100.0)}, True),
    "apg": ("nodes_apg", "APG", {"eta": (1.0, -10.0, 10.0), "norm_threshold": (5.0, 0.0, 50.0), "momentum": (0.0, -5.0, 1.0)}, False),
    "tcfg": ("nodes_tcfg", "TCFG", {}, False),
    # Kohya's deep shrink: the UNet's insides drawn smaller in the early steps, so a picture
    # above the model's size gets one body, not two. A setting with a list is one of its values.
    "deepshrink": ("nodes_model_downscale", "PatchModelAddDownscale",
                   {"block_number": (3, 1, 32), "downscale_factor": (2.0, 0.1, 9.0), "start_percent": (0.0, 0.0, 1.0),
                    "end_percent": (0.35, 0.0, 1.0), "downscale_after_skip": (True, None, None),
                    "downscale_method": ("bicubic", RESIZE, None), "upscale_method": ("bicubic", RESIZE, None)}, True),
    # NyxxWorks' own (perp_neg_patch below): reForge's copy of the node calls a function its
    # sample module does not have, and ComfyUI's is deprecated.
    "perpneg": (None, "PerpNeg", {"neg_scale": (1.0, 0.0, 100.0)}, False),
}

# The order they go on the model: what changes the model's insides first, then the guidance;
# Perp-Neg last, as it replaces how the guidance is put together.
ORDER = ["deepshrink", "hypertile", "freeu", "sag", "pag", "fresca", "apg", "tcfg", "perpneg"]

# Options that replace self-attention in the UNet's middle block for a pass of their own.
SELF_ATTENTION = ("hypertile", "sag", "pag")


def _setting(value, default, low, high):
    if isinstance(default, bool):
        return value if isinstance(value, bool) else default
    if isinstance(default, str):
        return value if value in (low or []) else default
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return default
    value = max(low, min(high, value))
    return int(round(value)) if isinstance(default, int) else round(float(value), 4)


def clean(given):
    # type: (Any) -> Optional[Dict[str, Any]]
    """The sampling options of a request, usable, or None when none is on. An option is on when
    its key is there and not false: true takes the defaults, an object sets them."""
    if not isinstance(given, dict):
        return None
    found = {}  # type: Dict[str, Any]
    for name in ORDER:
        value = given.get(name)
        if value is not True and not isinstance(value, dict):
            continue
        settings = value if isinstance(value, dict) else {}
        found[name] = dict((key, _setting(settings.get(key), *limits)) for key, limits in OPTIONS[name][2].items())
    return found or None


def unet_only(options):
    # type: (Optional[Dict[str, Any]]) -> List[str]
    """The options that are on and work on a UNet only, not on a diffusion transformer."""
    return [name for name in ORDER if name in (options or {}) and OPTIONS[name][3]]


def conflict(request):
    # type: (Dict[str, Any]) -> Optional[str]
    """Why the request's sampling options cannot go with the rest of it, or None."""
    options = request.get("sampling") or {}
    if not options:
        return None
    given = request.get("regions") or {}
    named = [name for name in SELF_ATTENTION if name in options]
    if named and given.get("bound", 0) > 0:
        # Bounded regions replace self-attention themselves.
        return "%s cannot go together with bounded regions: turn one of them off." % _label(named[0])
    if "perpneg" in options and given:
        # Regions put their negatives into every pass without the words, Perp-Neg's empty one
        # too, which is meant to have no words at all.
        return "Perp-Neg cannot go together with regions: turn one of them off."
    if "hypertile" in options:
        # HyperTile cuts self-attention into tiles; a region's LoRA places its masks on the
        # whole frame's grid and would land in the wrong places on a tile.
        from . import masked_lora

        if any(masked_lora.split_tags(text)[1] for text in given.get("prompts") or []):
            return "HyperTile cannot go together with a LoRA in a region: turn HyperTile off for this request."
    return None


LABELS = {"hypertile": "HyperTile", "freeu": "FreeU", "fresca": "FreSca", "sag": "SAG", "pag": "PAG", "apg": "APG", "tcfg": "TCFG",
          "perpneg": "Perp-Neg", "deepshrink": "Deep Shrink"}


def _label(name):
    return LABELS.get(name, name)


def perp_neg(x, positive, negative, empty, neg_scale, cond_scale):
    # type: (Any, Any, Any, Any, float, float) -> Any
    """Perp-Neg's guidance (arXiv 2304.04968): the negative's part that runs along the positive
    is taken out, so the negative words hold back what they name and not what the prompt asks
    for. positive, negative, empty: the model's denoised predictions; the result is the noise
    to take away, as a sampler's CFG function gives it."""
    import torch

    pos = positive - empty
    neg = negative - empty
    perp = neg - (torch.mul(neg, pos).sum() / (torch.norm(pos) ** 2)) * pos
    return x - (empty + cond_scale * (pos - perp * neg_scale))


def perp_neg_patch(model, empty_conditioning, neg_scale, helpers):
    # type: (Any, Any, float, Dict[str, Callable[..., Any]]) -> Any
    """Perp-Neg on a clone of the model. empty_conditioning: the encoding of empty words, as
    ComfyUI's nodes take a conditioning ([[tensor, {"pooled_output": ...}]]). helpers: the
    host's own convert_cond, encode_model_conds and calc_cond_batch."""
    patched = model.clone()
    nothing = helpers["convert_cond"](empty_conditioning)

    def cfg_function(args):
        x, sigma = args["input"], args["sigma"]
        inner = args["model"]
        if args.get("uncond_denoised") is None:
            # No negative pass (CFG 1): nothing to take a part out of.
            return x - args["cond_denoised"]
        encoded = helpers["encode_model_conds"](inner.extra_conds, nothing, x, x.device, "negative")
        empty = helpers["calc_cond_batch"](inner, [encoded], x, sigma, args["model_options"])[0]
        return perp_neg(x, args["cond_denoised"], args["uncond_denoised"], empty, neg_scale, args["cond_scale"])

    patched.set_model_sampler_cfg_function(cfg_function)
    return patched


def apply(model, options, node=None, empty=None, helpers=None):
    # type: (Any, Optional[Dict[str, Any]], Optional[Callable[[str, str, Any, Dict[str, Any]], Any]], Optional[Callable[[], Any]], Optional[Dict[str, Callable[..., Any]]]) -> Any
    """The model with the options that are on, in ORDER; the model itself when none is. node is
    the host's way to run one of its nodes: (module, class, model, settings) -> patched model.
    For Perp-Neg, empty() gives the encoding of empty words and helpers the host's sampling
    helpers (perp_neg_patch)."""
    options = options or {}
    for name in ORDER:
        if name not in options:
            continue
        module, kind, _, _ = OPTIONS[name]
        if module is None:
            if empty is None or helpers is None:
                raise RuntimeError("This host cannot apply %s." % _label(name))
            model = perp_neg_patch(model, empty(), options[name]["neg_scale"], helpers)
            continue
        if node is None:
            raise RuntimeError("This host cannot apply %s." % _label(name))
        model = node(module, kind, model, dict(options[name]))
    return model


def applied(options):
    # type: (Optional[Dict[str, Any]]) -> List[Tuple[str, Dict[str, Any]]]
    """The options that are on as (label, settings), in the order they go on."""
    return [(_label(name), options[name]) for name in ORDER if name in (options or {})]
