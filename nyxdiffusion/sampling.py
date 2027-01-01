"""Sampling options: what the host's own extensions do to the model, applied by NyxDiffusion itself
in its passes, on both hosts. Every option is off unless the request turns it on.

Each option is one of ComfyUI's nodes, put on a clone of the model for one pass. ComfyUI has
them in comfy_extras; reForge carried them in ldm_patched.contrib and, since it took in ComfyUI
0.47, keeps some in modules_forge.nodes_frozen, the others are NyxDiffusion's own copies
(nyxdiffusion.guidance):

- deepshrink: Kohya's deep shrink, the UNet's insides drawn smaller in the early steps, so a
  picture above the model's size gets one body, not two;
- hypertile: self-attention in the larger layers runs over tiles of the picture, faster at
  large sizes (finishing); NyxDiffusion's own, as ComfyUI's node draws bands;
- freeu: FreeU v2, the UNet's backbone and skip features weighted anew;
- fresca: FreSca, the guidance's low and high frequencies scaled apart;
- sag: self-attention guidance;
- pag: perturbed-attention guidance;
- apg: adaptive projected guidance, CFG with less over-saturation;
- tcfg: tangential damping of the negative;
- perpneg: Perp-Neg, the negative's part that runs along the prompt taken out (NyxDiffusion's own,
  on the hosts' sampling helpers);
- slg: skip-layer guidance, guidance away from a pass with some blocks skipped (NyxDiffusion's own,
  for the diffusion transformers on ComfyUI);
- skipcfg: reForge's Skip Early CFG, the negative left out in the first share of the steps
  (NyxDiffusion's own, on ComfyUI);
- latecfg: the negative left out, and not worked out, in the last share of the steps: those
  steps cost half (NyxDiffusion's own, on ComfyUI);
- deepcache: DeepCache, between two whole passes of the UNet only its outer blocks are worked
  out, the deeper part's result taken from the last whole pass (NyxDiffusion's own, on ComfyUI);
- spectrum: Spectrum, the model's output of a step forecast from the ones before it (a curve of
  Chebyshev polynomials fitted to them, mixed with the last change carried on) in place of a
  pass of the model, between passes worked out (NyxDiffusion's own, on ComfyUI);
- discardsigma: reForge's Discard penultimate sigma, the schedule made for one step more and its
  last step but one left out (done by the host where it works out the schedule, on ComfyUI).
- cutoff: Cutoff, each colour word kept on the thing it is written for; on the encoding of the
  words, not the model (nyxdiffusion.prompt_syntax), SD 1.x and SDXL on ComfyUI.
- a1111noise: the noise drawn as A1111, Forge and reForge draw it, so that a picture of theirs can be
  made again (nyxdiffusion.a1111_noise; the host's, where it begins a pass).

A request carries them as "sampling": {name: true or {setting: value}}; an option that is absent
or false is off. Plain Python, nothing of a host: the host hands in a function that runs one of
its nodes.

Add-ons add options of their own (register(), from nyxdiffusion.addons): named
"<add-on id>:<name>", so never one of these, each a node of ComfyUI's core or a patch() of the
add-on's code, put on after the options that change the model's insides ("model") or after
the guidance ones ("guidance"). They run on ComfyUI's sampling only.
"""
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import cfg_fixes
from .regions import KINDS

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
    # NyxDiffusion's own (perp_neg_patch below): reForge's copy of the node calls a function its
    # sample module does not have, and ComfyUI's is deprecated.
    "perpneg": (None, "PerpNeg", {"neg_scale": (1.0, 0.0, 100.0)}, False),
    # NyxDiffusion's own (slg_patch below), for the diffusion transformers only. ComfyUI's
    # SkipLayerGuidanceDiT skips blocks through the "dit" replace patches, which FLUX.2 Klein
    # reads and Anima and Z-Image do not. block -1 is the family's own (SLG_FIRST); "count"
    # blocks from there are skipped. Scale and the end are the node's defaults; it starts at
    # the first step, not the node's 1%, or a model of few steps (Klein's 4) has none in it.
    "slg": (None, "SkipLayerGuidance", {"scale": (3.0, 0.0, 10.0), "block": (-1, -1, 63), "count": (3, 1, 8),
                                        "start_percent": (0.0, 0.0, 1.0), "end_percent": (0.15, 0.0, 1.0)}, False),
    # reForge's settings of the same names (its "Skip Early CFG" and "Always discard next-to-last
    # sigma"), at the share its users run (0.1); NyxDiffusion's own (skip_cfg_patch below, and the
    # host's schedule for discardsigma).
    "skipcfg": (None, "SkipEarlyCFG", {"share": (0.1, 0.0, 1.0)}, False),
    # NyxDiffusion's own (late_cfg_patch below). 0.3: measured on nyx_nai, 25 steps, the picture
    # moves by 1.4 of 255 on average, 12% faster; 0.4 moves it by 3.0, 18% faster.
    "latecfg": (None, "SkipLateCFG", {"share": (0.3, 0.0, 1.0)}, False),
    "discardsigma": (None, "DiscardPenultimateSigma", {}, False),
    # NyxDiffusion's own (detail_daemon_patch below), after Detail Daemon (muerrilla's for A1111,
    # Jonseed's for ComfyUI; MIT): the model is told a lower sigma than the picture's along a
    # curve over the steps, so it draws more fine detail, or less with a negative amount. The
    # settings, defaults and limits are the ComfyUI node's; cfg_scale_override 0: the pass's CFG.
    "detail": (None, "DetailDaemon", {"amount": (0.1, -5.0, 5.0), "start": (0.2, 0.0, 1.0), "end": (0.8, 0.0, 1.0),
                                      "bias": (0.5, 0.0, 1.0), "exponent": (1.0, 0.0, 10.0), "start_offset": (0.0, -1.0, 1.0),
                                      "end_offset": (0.0, -1.0, 1.0), "fade": (0.0, 0.0, 1.0), "smooth": (True, None, None),
                                      "cfg_scale_override": (0.0, 0.0, 100.0)}, False),
    # ComfyUI's own step caches (comfy_extras/nodes_easycache.py), for any model and video: a
    # step whose input has changed little since the last one worked out is given that one's
    # change instead of a pass of the model. The nodes' settings and defaults.
    "easycache": ("nodes_easycache", "EasyCacheNode", {"reuse_threshold": (0.2, 0.0, 3.0), "start_percent": (0.15, 0.0, 1.0),
                                                   "end_percent": (0.95, 0.0, 1.0)}, False),
    "lazycache": ("nodes_easycache", "LazyCacheNode", {"reuse_threshold": (0.2, 0.0, 3.0), "start_percent": (0.15, 0.0, 1.0),
                                                   "end_percent": (0.95, 0.0, 1.0)}, False),
    # Against a high CFG burning the picture, for v-pred models first (nyxdiffusion/cfg_fixes.py,
    # each with the settings, defaults and limits of the node it is taken from).
    "rescalecfg": (None, "RescaleCFG", {"multiplier": (0.7, 0.0, 1.0)}, False),
    "dynthres": (None, "DynamicThresholding", {
        "mimic_scale": (7.0, 0.0, 100.0), "threshold_percentile": (1.0, 0.0, 1.0),
        "mimic_mode": ("Constant", cfg_fixes.DYN_MODES, None), "mimic_scale_min": (0.0, 0.0, 100.0),
        "cfg_mode": ("Constant", cfg_fixes.DYN_MODES, None), "cfg_scale_min": (0.0, 0.0, 100.0), "sched_val": (1.0, 0.0, 100.0),
        "separate_feature_channels": (True, None, None), "scaling_startpoint": ("MEAN", cfg_fixes.DYN_STARTPOINTS, None),
        "variability_measure": ("AD", cfg_fixes.DYN_VARIABILITIES, None), "interpolate_phi": (1.0, 0.0, 1.0)}, False),
    # reference 0: the CFG of the pass.
    "autocfg": (None, "AutomaticCFG", {"hard": (True, None, None), "top_k": (0.25, 0.0, 0.5), "reference": (8.0, 0.0, 100.0)}, False),
    "skimmed": (None, "SkimmedCFG", {"skimming_cfg": (7.0, 0.0, 10.0), "full_skim_negative": (False, None, None),
                                     "flipping_off": (False, None, None), "start_percent": (0.0, 0.0, 1.0),
                                     "end_percent": (1.0, 0.0, 1.0), "flip_percent": (0.0, 0.0, 1.0)}, False),
    # NyxDiffusion's own (nag_patch below): normalized attention guidance (arXiv 2505.21179) as
    # ComfyUI's NAGuidance node has it, with the window over the steps that node leaves out and
    # reForge has. Scale, alpha and tau are the node's defaults.
    "nag": (None, "NAG", {"nag_scale": (5.0, 0.0, 50.0), "nag_alpha": (0.5, 0.0, 1.0), "nag_tau": (1.5, 1.0, 10.0),
                          "start_percent": (0.0, 0.0, 1.0), "end_percent": (1.0, 0.0, 1.0)}, False),
    # NyxDiffusion's own (deep_cache_patch below), arXiv 2312.00858. Measured on nyx_nai, 25 steps,
    # Euler a: depth 3, a whole pass every 2nd step, 33% faster; every 3rd, 43%. The same character
    # and look, the framing and the small things not the same (12 to 22 of 255 on average).
    "deepcache": (None, "DeepCache", {"every": (2, 2, 5), "depth": (3, 1, 6)}, True),
    # NyxDiffusion's own (spectrum_patch below), after the Spectrum paper (Han et al., 2026) as
    # reForge took it in (8ac119fb, from Forge Neo and ruwwww's ComfyUI node): weight is how far
    # the forecast follows the fitted curve (0: the last change carried on), degree the curve's,
    # ridge its regularisation; window the passes forecast in a row plus one, growing by growth
    # after each pass worked out; warmup the first steps always worked out, stop the share of
    # the steps after which every step is. The defaults are ruwwww's (better than reForge's 0.25,
    # 6, 0.5, growth 0 on both models measured). Measured 2026-12-21, 3 seeds, against no cache:
    # nyx_nai, 25 steps, Euler a, 30% faster, 13 of 255 apart on average (DeepCache: 23%, 14;
    # LazyCache 18%, 7; EasyCache 1%); Anima, 30 steps, 34% faster, 7 apart (EasyCache: 50%, 14).
    "spectrum": (None, "Spectrum", {"weight": (0.3, 0.0, 1.0), "degree": (3, 1, 8), "ridge": (0.1, 0.0, 2.0),
                                    "window": (2, 2, 10), "growth": (0.25, 0.0, 2.0), "warmup": (6, 0, 20),
                                    "stop": (0.9, 0.0, 1.0)}, False),
    # Cutoff (nyxdiffusion.prompt_syntax, after hnmr293's sd-webui-cutoff): not on the model but
    # on the encoding of the words, for CLIP text encoders, so SD 1.x and SDXL. The extension's
    # weight, its limits and default; "strong" is its "Cutoff strongly".
    "cutoff": (None, "Cutoff", {"weight": (0.5, -1.0, 2.0), "strong": (False, None, None)}, True),
    # The family's settings RNG and Eta noise seed delta.
    "a1111noise": (None, "A1111Noise", {"source": ("GPU", ["GPU", "CPU", "NV"], None), "ensd": (0, -2147483648, 2147483647)}, False),
}

# The order they go on the model: what changes the model's insides first, then the guidance;
# Perp-Neg last, as it replaces how the guidance is put together.
# Skip Early CFG after that: it keeps whatever puts the guidance together for the later steps.
# DeepCache first: what it keeps of a whole pass is taken before any other option's patch.
ORDER = ["deepcache", "easycache", "lazycache", "spectrum", "deepshrink", "detail", "hypertile", "freeu", "sag", "pag", "fresca", "apg", "tcfg", "slg", "nag", "skimmed", "rescalecfg", "dynthres", "autocfg", "perpneg", "skipcfg", "latecfg",
         "discardsigma", "a1111noise", "cutoff"]

# Options that replace self-attention in the UNet's middle block for a pass of their own.
SELF_ATTENTION = ("hypertile", "sag", "pag")

# Options for the diffusion transformers alone (Anima, Z-Image, FLUX.2 Klein), so ComfyUI's.
DIT_ONLY = ("slg",)

# Options NyxDiffusion puts together on ComfyUI's sampling only (its own engine and the ComfyUI
# extension); a host of the A1111 family has its own settings for them.
COMFY_ONLY = ("slg", "skipcfg", "latecfg", "discardsigma", "deepcache", "nag", "easycache", "lazycache", "spectrum", "cutoff", "a1111noise")

# Step caches: one at a time, as each keeps its own idea of the last step worked out.
CACHES = ("deepcache", "easycache", "lazycache", "spectrum")
# Caches that keep the steps before: a picture carried on from where it stopped would start
# without them, so a sheet with one is made whole at once (comfy.py).
# So does the family's noise: its generator would begin anew.
REMEMBERING = ("deepcache", "spectrum", "a1111noise")

# Options for some families alone: NAG works on the attention of FLUX's blocks (ComfyUI's
# attention output patches, which Anima and Z-Image do not read, and which on a UNet reach
# self-attention, not the words). The names are comfy.FAMILIES' keys.
FAMILY_ONLY = {"nag": ("flux2klein",)}  # type: Dict[str, Tuple[str, ...]]

# Where skip-layer guidance starts in each family when the request does not say: where
# skipping three blocks was found harmless at the default scale. Anima has 40
# blocks; Z-Image 30, falling apart from 4 and from 14 at scale 3, whole from 7; Klein's are
# its 20 single-stream blocks (the 4B).
# MOSS-Image has 42, and its authors skip from 22.
# FLUX.1 dev's are its 38 single-stream blocks: from 3 the poses held on three pictures, from 7 and 14 one
# went soft. Not schnell: in four steps the colours burn at the default scale.
SLG_FIRST = {"anima": 15, "zimage": 7, "flux2klein": 7, "krea2": 14, "mossimage": 22, "flux1": 3, "chroma": 3, "ernie": 7, "ideogram4": 7}

# The block a family's own workflow leaves out of the negative's pass, and until which share of the
# steps (ComfyUI's SkipLayerGuidanceDiTSimple): part of how the family is drawn, in every pass with a
# negative (CFG above 1); skip-layer guidance takes its place (apply).
SKIPPED_NEGATIVE = {"mossimage": (22, 0.5)}


# Options added by add-ons, by name: {"label", "module", "kind" (a core node) or "patch"
# (patch(model, settings, ctx) -> model), "settings": {setting: (default, lowest, highest)},
# "labels": {setting: label}, "models": "unet" | "dit" | "any", "place": "model" | "guidance",
# "addon": the add-on's name}; a node of the pass has a "place" of PASS and "run" (the function
# of that place's name) in place of "patch". Set as a whole by set_added().
ADDED = {}  # type: Dict[str, Dict[str, Any]]
# Where the added options go in ORDER: before the first of these.
PLACES = {"model": "sag", "guidance": "perpneg"}
# The places of the pass an add-on's node steps into (nyxdiffusion.addons.PASS), in the order
# the pass reaches them; never on the model, so after ORDER.
PASS = ("prompt", "conditioning", "start", "end", "picture")


def set_added(options):
    # type: (Dict[str, Dict[str, Any]]) -> None
    """The options of the add-ons that are on, all of them, in place of those there were."""
    ADDED.clear()
    ADDED.update(options)


def added_facts():
    # type: () -> Dict[str, Dict[str, Any]]
    """ADDED as it is told to the app's server: without the functions of the add-ons' code,
    which no JSON holds."""
    return dict((name, dict((key, value) for key, value in entry.items() if key not in ("patch", "run")))
                for name, entry in ADDED.items())


def order():
    # type: () -> List[str]
    """ORDER with the added options in their places, each place's in the order of their names."""
    found = []  # type: List[str]
    for name in ORDER:
        for place, before in PLACES.items():
            if name == before:
                found.extend(sorted(key for key, entry in ADDED.items() if entry["place"] == place))
        found.append(name)
    for place in PASS:
        found.extend(sorted(key for key, entry in ADDED.items() if entry["place"] == place))
    return found


def run_pass(place, options, value, ctx):
    # type: (str, Optional[Dict[str, Any]], Any, Dict[str, Any]) -> Any
    """value as the nodes of the pass at `place` that are on hand it on, each in the order of
    its name: the first given value, the next what the first gave back. What a node raises, or
    giving nothing back, is said with its name and its add-on's."""
    for name in order():
        entry = ADDED.get(name)
        if entry is None or entry["place"] != place or name not in (options or {}):
            continue
        try:
            given = entry["run"](value, dict(options[name]), dict(ctx))
        except Exception as error:  # noqa: BLE001 - an add-on's code may raise anything
            raise RuntimeError("%s from the add-on “%s” failed: %s" % (entry["label"], entry["addon"], error))
        if given is None:
            raise RuntimeError("%s from the add-on “%s” gave nothing back." % (entry["label"], entry["addon"]))
        value = given
    return value


def settings_of(name):
    # type: (str) -> Dict[str, Tuple[Any, Any, Any]]
    """{setting: (default, lowest, highest)} of an option, built in or added."""
    if name in OPTIONS:
        return OPTIONS[name][2]
    return ADDED[name]["settings"] if name in ADDED else {}


def known(name):
    # type: (str) -> bool
    return name in OPTIONS or name in ADDED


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
    for name in order():
        value = given.get(name)
        if value is not True and not isinstance(value, dict):
            continue
        settings = value if isinstance(value, dict) else {}
        found[name] = dict((key, _setting(settings.get(key), *limits)) for key, limits in settings_of(name).items())
    return found or None


def unet_only(options):
    # type: (Optional[Dict[str, Any]]) -> List[str]
    """The options that are on and work on a UNet only, not on a diffusion transformer."""
    return [name for name in order() if name in (options or {})
            and (OPTIONS[name][3] if name in OPTIONS else ADDED.get(name, {}).get("models") == "unet")]


def dit_only(options):
    # type: (Optional[Dict[str, Any]]) -> List[str]
    """The options that are on and work on a diffusion transformer only."""
    return [name for name in order() if name in (options or {})
            and (name in DIT_ONLY or ADDED.get(name, {}).get("models") == "dit")]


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
    caches = [name for name in CACHES if name in options]
    if len(caches) > 1:
        return "%s and %s are both step caches: turn one of them off." % (_label(caches[0]), _label(caches[1]))
    own = [name for name in OWN_CFG if name in options]
    if len(own) > 1:
        return "%s and %s each put the CFG together their own way: turn one of them off." % (_label(own[0]), _label(own[1]))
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
          "perpneg": "Perp-Neg", "deepshrink": "Deep Shrink", "slg": "Skip-layer guidance", "skipcfg": "Skip early CFG", "latecfg": "Skip late CFG", "deepcache": "DeepCache",
          "discardsigma": "Discard penultimate sigma", "nag": "NAG",
          "detail": "Detail Daemon", "rescalecfg": "CFG Rescale", "dynthres": "Dynamic Thresholding", "autocfg": "AutomaticCFG",
          "skimmed": "Skimmed CFG", "easycache": "EasyCache", "lazycache": "LazyCache", "spectrum": "Spectrum", "cutoff": "Cutoff",
          "a1111noise": "A1111 noise"}

# Options that put the CFG together in a way of their own (a sampler CFG function): one at a
# time, as each replaces the others'.
OWN_CFG = ("rescalecfg", "dynthres", "autocfg", "perpneg")


def _label(name):
    return LABELS.get(name) or ADDED.get(name, {}).get("label") or name


def perp_neg(x, positive, negative, empty, neg_scale, cond_scale):
    # type: (Any, Any, Any, Any, float, float) -> Any
    """Perp-Neg's guidance (arXiv 2304.04968): the negative's part that runs along the positive
    is taken out, so the negative words hold back what they name and not what the prompt asks
    for. positive, negative, empty: the model's denoised predictions; the result is the noise
    to take away, as a sampler's CFG function gives it."""
    import torch

    if x.shape[0] > 1:
        # Each picture of a batch by itself: the same picture as when it is made alone.
        return torch.cat([perp_neg(*(one[at:at + 1] for one in (x, positive, negative, empty)), neg_scale, cond_scale) for at in range(x.shape[0])])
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


def _tiles_along(side, least, choices):
    # type: (int, int, int) -> int
    """Into how many equal tiles of at least `least` a side is cut, drawn among the first
    `choices` ways as the node draws it (the last of them is never drawn there)."""
    from torch import randint

    least = min(least, side)
    ways = [side // one for one in range(least, side + 1) if side % one == 0][:choices]
    return ways[randint(low=0, high=len(ways) - 1, size=(1,)).item()] if len(ways) > 1 else ways[0]


def hyper_tile_patch(model, options):
    # type: (Any, Dict[str, Any]) -> Any
    """HyperTile on a clone of a UNet model: each tile of a layer attends to itself. ComfyUI's
    own node cuts the asking side alone, so each tile attends to a band of rows from elsewhere,
    and takes the width for the height besides: both draw bands over the picture. Here all three
    are cut alike, by the latent's own sides, halved and rounded up as the UNet halves them."""
    patched = model.clone()
    least = max(32, int(options["tile_size"])) // 8
    cut = []  # type: List[Tuple[int, int, int, int]]

    def tiles_in(q, k, v, extra_options):
        del cut[:]
        height, width = extra_options["original_shape"][-2:]
        for depth in range(int(options["max_depth"]) + 1):
            if height * width == q.shape[1]:
                size = least * (2 ** depth if options["scale_depth"] else 1)
                down, across = _tiles_along(height, size, int(options["swap_size"])), _tiles_along(width, size, int(options["swap_size"]))
                if down * across > 1:
                    cut.append((down, across, height // down, width // across))
                    whole = q.shape[1]

                    def tiled(one):
                        if one.shape[1] != whole:  # words, say: every tile takes them all
                            return one.repeat_interleave(down * across, dim=0)
                        parts = one.reshape(one.shape[0], down, height // down, across, width // across, one.shape[-1])
                        return parts.transpose(2, 3).reshape(one.shape[0] * down * across, -1, one.shape[-1])

                    return tiled(q), tiled(k), tiled(v)
                break
            height, width = (height + 1) // 2, (width + 1) // 2
        return q, k, v

    def tiles_out(out, extra_options):
        if not cut:
            return out
        down, across, height, width = cut.pop()
        out = out.reshape(-1, down, across, height, width, out.shape[-1]).transpose(2, 3)
        return out.reshape(out.shape[0], down * height * across * width, -1)

    patched.set_model_attn1_patch(tiles_in)
    patched.set_model_attn1_output_patch(tiles_out)
    return patched


def skip_step(sigma, sigmas, share):
    # type: (float, Any, float) -> bool
    """Whether the step at `sigma` is in the first `share` of the steps of the schedule `sigmas`,
    as reForge counts it: step i of n is skipped while i / n <= share (with 25 steps and 0.1,
    the first three). A sigma between two of the schedule's (a second-order sampler's) counts
    with the step it is in."""
    values = [float(one) for one in sigmas]
    steps = len(values) - 1
    if steps < 1 or share <= 0:
        return False
    index = next((i for i in range(steps) if sigma > values[i + 1]), steps)
    return index / float(steps) <= share


def late_step(sigma, sigmas, share):
    # type: (float, Any, float) -> bool
    """Whether the step at `sigma` is in the last `share` of the steps of the schedule `sigmas`:
    step i of n while i / n >= 1 - share (with 25 steps and 0.3, the last seven). A sigma between
    two of the schedule's counts with the step it is in."""
    values = [float(one) for one in sigmas]
    steps = len(values) - 1
    if steps < 1 or share <= 0:
        return False
    index = next((i for i in range(steps) if sigma > values[i + 1]), steps)
    return index / float(steps) >= 1.0 - share


def late_cfg_patch(model, share, calc_cond_batch):
    # type: (Any, float, Callable[..., Any]) -> Any
    """Skip late CFG on a clone of the model: in the last `share` of the steps only the words are
    worked out, and the negative's place is given their result, so the guidance of any kind gives
    what the words alone give (CFG 1) and the step costs half. calc_cond_batch: the host's."""
    patched = model.clone()
    before = patched.model_options.get("sampler_calc_cond_batch_function")

    def calc(args):
        sigmas = (args["model_options"].get("transformer_options") or {}).get("sample_sigmas")
        if sigmas is None or not late_step(float(args["sigma"].reshape(-1)[0]), sigmas, share):
            if before is not None:
                return before(args)
            return calc_cond_batch(args["model"], args["conds"], args["input"], args["sigma"], args["model_options"])
        conds = [args["conds"][0], None]
        if before is not None:
            out = before(dict(args, conds=conds))
        else:
            out = calc_cond_batch(args["model"], conds, args["input"], args["sigma"], args["model_options"])
        return [out[0], out[0]]

    patched.set_model_sampler_calc_cond_batch_function(calc)
    return patched


def skip_cfg_patch(model, share):
    # type: (Any, float) -> Any
    """Skip Early CFG on a clone of the model: in the first `share` of the steps the picture is
    what the words alone give (CFG 1), as reForge does; after that the guidance is put together
    as it was before (by an option set earlier, or ComfyUI's CFG). The negative is still worked
    out in those steps, so it is not faster as in reForge."""
    patched = model.clone()
    before = patched.model_options.get("sampler_cfg_function")

    def cfg_function(args):
        sigmas = (args["model_options"].get("transformer_options") or {}).get("sample_sigmas")
        if sigmas is not None and skip_step(float(args["sigma"].reshape(-1)[0]), sigmas, share):
            return args["cond"]
        if before is not None:
            return before(args)
        return args["uncond"] + (args["cond"] - args["uncond"]) * args["cond_scale"]

    patched.set_model_sampler_cfg_function(cfg_function)
    return patched


def slg_blocks(diffusion, family, settings):
    # type: (Any, str, Dict[str, Any]) -> Tuple[str, List[int]]
    """Which blocks skip-layer guidance skips: (where they are, their numbers). Where is
    "single_block" for FLUX.2 Klein and MOSS-Image (skipped through ComfyUI's "dit" replace patches;
    MOSS-Image's blocks write into what they are given, so a hook could not hand it back), else the
    name of the model's own list of blocks: "blocks" (Anima, Krea 2), "layers" (Z-Image, ERNIE-Image, Ideogram 4)."""
    where = {"anima": "blocks", "zimage": "layers", "flux2klein": "single_blocks", "krea2": "blocks", "mossimage": "layers", "ernie": "layers",
             "ideogram4": "layers", "flux1": "single_blocks", "chroma": "single_blocks"}.get(family)
    if where is None:
        raise RuntimeError("Skip-layer guidance works on Anima, Z-Image, FLUX.1 dev, FLUX.2 Klein, Chroma, ERNIE-Image, Ideogram 4, Krea 2 and MOSS-Image only.")
    total = len(getattr(diffusion, where, None) or [])
    first = settings["block"] if settings["block"] >= 0 else SLG_FIRST[family]
    numbers = list(range(first, first + settings["count"]))
    if not total or numbers[-1] >= total:
        asked = "block %d" % numbers[0] if len(numbers) == 1 else "blocks %d to %d" % (numbers[0], numbers[-1])
        raise RuntimeError("Skip-layer guidance: this model has blocks 0 to %d; %s will not fit." % (total - 1, asked))
    return ("single_block" if family in ("flux2klein", "mossimage", "flux1", "chroma") else where), numbers


def slg_patch(model, settings, family, helpers):
    # type: (Any, Dict[str, Any], str, Dict[str, Callable[..., Any]]) -> Any
    """Skip-layer guidance on a clone of the model: in a share of the steps, one more pass of the
    words with some blocks skipped, and the guidance pushed away from what that pass gives.
    The blocks are skipped for that pass alone: on Klein and MOSS-Image through ComfyUI's "dit" replace
    patches, on Anima and Z-Image by a hook on each block that hands back its input, put on
    before the pass and taken off after it. helpers: the host's calc_cond_batch and
    set_model_options_patch_replace (as "patch_replace")."""
    where, numbers = slg_blocks(model.get_model_object("diffusion_model"), family, settings)
    timing = model.get_model_object("model_sampling")
    high, low = float(timing.percent_to_sigma(settings["start_percent"])), float(timing.percent_to_sigma(settings["end_percent"]))
    scale = settings["scale"]
    patched = model.clone()

    def handed_back(module, given, named, output):
        return given[0] if given else output

    def post_cfg(args):
        sigma = float(args["sigma"][0])
        if scale <= 0 or not low <= sigma <= high:
            return args["denoised"]
        options = args["model_options"].copy()
        hooks = []
        if where == "single_block":
            for number in numbers:
                options = helpers["patch_replace"](options, lambda given, extra: given, "dit", "single_block", number)
        else:
            blocks = getattr(args["model"].diffusion_model, where)
            hooks = [blocks[number].register_forward_hook(handed_back, with_kwargs=True) for number in numbers]
        try:
            skipped = helpers["calc_cond_batch"](args["model"], [args["cond"]], args["input"], args["sigma"], options)[0]
        finally:
            for hook in hooks:
                hook.remove()
        return args["denoised"] + (args["cond_denoised"] - skipped) * scale

    patched.set_model_sampler_post_cfg_function(post_cfg)
    return patched


def nag_patch(model, settings):
    # type: (Any, Dict[str, Any]) -> Any
    """Normalized attention guidance on a clone of the model: in each attention block, the
    output for the words is pushed away from the output for the negative, its size held to
    nag_tau times the words' own, and blended in by nag_alpha; inside the window of steps
    alone. The negative is worked out also at CFG 1, where ComfyUI would leave it out."""
    import torch

    timing = model.get_model_object("model_sampling")
    high, low = float(timing.percent_to_sigma(settings["start_percent"])), float(timing.percent_to_sigma(settings["end_percent"]))
    scale, alpha, tau = float(settings["nag_scale"]), float(settings["nag_alpha"]), float(settings["nag_tau"])
    patched = model.clone()

    def guided(out, extra):
        which = extra.get("cond_or_uncond")
        if not which or 0 not in which or 1 not in which:
            return out
        sigmas = extra.get("sigmas")
        if sigmas is not None and len(sigmas) and not low <= float(sigmas[0]) <= high:
            return out
        part = extra.get("img_slice")
        whole = out
        if part is not None:
            out = out[:, part[0]:part[1]]
        half = out.shape[0] // len(which)
        pos = slice(half * which.index(0), half * (which.index(0) + 1))
        neg = slice(half * which.index(1), half * (which.index(1) + 1))
        z_pos, z_neg = out[pos], out[neg]
        pushed = z_pos * scale - z_neg * (scale - 1.0)
        size_pos = torch.norm(z_pos, p=1, dim=-1, keepdim=True).clamp_min(1e-6)
        size = torch.norm(pushed, p=1, dim=-1, keepdim=True).clamp_min(1e-6)
        ratio = size / size_pos
        held = pushed * (torch.clamp(ratio, max=tau) / ratio)
        final = held * alpha + z_pos * (1.0 - alpha)
        if part is None:
            out[pos] = final
            return out
        whole[pos, part[0]:part[1]] = final
        whole[neg, part[0]:part[1]] = final
        return whole

    patched.set_model_attn1_output_patch(guided)
    patched.disable_model_cfg1_optimization()
    return patched


def detail_schedule(steps, start, end, bias, amount, exponent, start_offset, end_offset, fade, smooth):
    # type: (int, float, float, float, float, float, float, float, float, bool) -> List[float]
    """Detail Daemon's multiplier for each step (its make_schedule): rising from start to the
    middle (bias of the way to end), falling to end, the offsets outside, all times 1 - fade."""
    import math

    def ramp(count, rising, offset):
        if count <= 1:
            values = [0.0 if rising else 1.0][:count]
        else:
            values = [(i / (count - 1.0)) if rising else (1.0 - i / (count - 1.0)) for i in range(count)]
        if smooth:
            values = [0.5 * (1.0 - math.cos(value * math.pi)) for value in values]
        values = [value ** exponent for value in values]
        if any(values):
            values = [value * (amount - offset) + offset for value in values]
        return values

    start = min(start, end)
    mid = start + bias * (end - start)
    first, middle, last = [int(round(x * (steps - 1))) for x in (start, mid, end)]
    made = [0.0] * steps
    made[first:middle + 1] = ramp(middle - first + 1, True, start_offset)
    made[middle:last + 1] = ramp(last - middle + 1, False, end_offset)
    made[:first] = [start_offset] * first
    made[last + 1:] = [end_offset] * max(0, steps - last - 1)
    return [value * (1.0 - fade) for value in made[:steps]]


def detail_at(sigma, sigmas, schedule):
    # type: (float, List[float], List[float]) -> float
    """The schedule's value at a sigma (Detail Daemon's get_dd_schedule): the nearest step's,
    or between two steps' by how far between their sigmas it is; 0 outside the schedule."""
    if len(schedule) < 2 or len(sigmas) < 2 or sigma <= 0 or not sigmas[-1] <= sigma <= sigmas[0]:
        return 0.0
    deltas = [abs(value - sigma) for value in sigmas[:-1]]
    idx = deltas.index(min(deltas))
    if (idx == 0 and sigma >= sigmas[0]) or (idx == len(schedule) - 1 and sigma <= sigmas[-2]) or deltas[idx] == 0:
        return schedule[idx]
    low, high = (idx, idx - 1) if sigma > sigmas[idx] else (idx + 1, idx)
    if sigmas[high] == sigmas[low]:
        return schedule[low]
    ratio = min(1.0, max(0.0, (sigma - sigmas[low]) / (sigmas[high] - sigmas[low])))
    return schedule[low] + (schedule[high] - schedule[low]) * ratio


def detail_daemon_patch(model, settings, cfg):
    # type: (Any, Dict[str, Any], Optional[float]) -> Any
    """Detail Daemon on a clone of the model, through a model function wrapper: each call of the
    model inside the schedule's sigmas gets sigma * (1 - value * 0.1 * CFG), the value as
    detail_schedule gives it for the steps of the pass (the sampler's sample_sigmas). Both
    hosts' samplers hand those to the model; without them the model is called as it was."""
    scale = float(settings["cfg_scale_override"]) or float(cfg or 1.0)
    made = {}  # type: Dict[str, Any]
    patched = model.clone()
    before = patched.model_options.get("model_function_wrapper")

    def wrapper(apply_model, args):
        sigma = args["timestep"]
        listed = ((args.get("c") or {}).get("transformer_options") or {}).get("sample_sigmas")
        if listed is not None and len(listed) > 1:
            key = id(listed)
            if made.get("key") != key:
                sigmas = [float(value) for value in listed]
                made.update(key=key, sigmas=sigmas, schedule=detail_schedule(
                    len(sigmas) - 1, settings["start"], settings["end"], settings["bias"], settings["amount"],
                    settings["exponent"], settings["start_offset"], settings["end_offset"], settings["fade"], settings["smooth"]))
            sigmas = made["sigmas"]
            now = float(sigma.max())
            if sigmas[-1] + 1e-05 <= now <= sigmas[0]:
                value = detail_at(now, sigmas, made["schedule"]) * 0.1
                if value:
                    args = dict(args)
                    args["timestep"] = sigma * max(1e-06, 1.0 - value * scale)
        if before is not None:
            return before(apply_model, args)
        return apply_model(args["input"], args["timestep"], **args["c"])

    patched.set_model_unet_function_wrapper(wrapper)
    return patched


CFG_FIXES = {"rescalecfg": cfg_fixes.rescale_cfg_patch, "dynthres": cfg_fixes.dyn_thresh_patch,
             "autocfg": cfg_fixes.auto_cfg_patch, "skimmed": cfg_fixes.skimmed_patch}


def _tell_negative(model):
    # type: (Any) -> None
    """SAG runs the negative once more and alone, where its number in the call is 0, as the
    positive's is: its options say what it is, for the regions and their LoRAs (kinds_of)."""
    functions = (getattr(model, "model_options", None) or {}).get("sampler_post_cfg_function")
    if not functions:
        return
    own = functions[-1]

    def told(args):
        options = args["model_options"]
        inner = dict(options.get("transformer_options") or {})
        inner[KINDS] = [1]
        return own(dict(args, model_options=dict(options, transformer_options=inner)))

    model.model_options["sampler_post_cfg_function"] = list(functions[:-1]) + [told]


def skipped_negative_patch(model, block, until, helpers):
    # type: (Any, int, float, Dict[str, Callable[..., Any]]) -> Any
    """The negative's pass with one block left out, up to a share of the steps, on a clone of the
    model (SKIPPED_NEGATIVE). Written after ComfyUI's SkipLayerGuidanceDiTSimple."""
    low = float(model.get_model_object("model_sampling").percent_to_sigma(until))
    patched = model.clone()

    def calc(args):
        conds, options = args["conds"], args["model_options"]

        def run(asked, how):
            return helpers["calc_cond_batch"](args["model"], asked, args["input"], args["sigma"], how)

        if len(conds) != 2 or conds[0] is None or conds[1] is None or float(args["sigma"].reshape(-1)[0]) < low:
            return run(conds, options)
        without = helpers["patch_replace"](options.copy(), lambda given, extra: given, "dit", "single_block", block)
        return [run([conds[0], None], options)[0], run([None, conds[1]], without)[1]]

    patched.set_model_sampler_calc_cond_batch_function(calc)
    return patched


def apply(model, options, node=None, empty=None, helpers=None, family=None, cfg=None):
    # type: (Any, Optional[Dict[str, Any]], Optional[Callable[[str, str, Any, Dict[str, Any]], Any]], Optional[Callable[[], Any]], Optional[Dict[str, Callable[..., Any]]], Optional[str], Optional[float]) -> Any
    """The model with the options that are on, in ORDER; the model itself when none is. node is
    the host's way to run one of its nodes: (module, class, model, settings) -> patched model.
    For Perp-Neg, empty() gives the encoding of empty words and helpers the host's sampling
    helpers (perp_neg_patch); for skip-layer guidance, family is the model's family
    (slg_patch); for Detail Daemon, cfg is the pass's CFG."""
    options = options or {}
    gone = [name for name in options if not known(name)]
    if gone:
        # A picture made with an add-on's option, finished when that add-on is off: said, not
        # left out, or the finish would not be of the picture as it was made.
        raise RuntimeError("The sampling option %s requires an inactive add-on: switch it on, or turn the option off."
                           % gone[0])
    if "slg" in options and family in SKIPPED_NEGATIVE:
        model = model.clone()
        model.model_options.pop("sampler_calc_cond_batch_function", None)  # skipped_negative_patch: one or the other
    for name in order():
        if name not in options:
            continue
        if name not in OPTIONS:
            if ADDED[name]["place"] in PASS:
                continue  # its place in the pass is the host's (run_pass)
            model = _apply_added(name, model, options[name], node, helpers, family)
            continue
        module, kind, _, _ = OPTIONS[name]
        if name in COMFY_ONLY and (helpers is None or "patch_replace" not in helpers):
            raise RuntimeError("%s works on ComfyUI and NyxDiffusion's own engine only." % _label(name))
        if name in ("discardsigma", "cutoff", "a1111noise"):
            continue  # the host's schedule does it, or the encoding of the words (comfy.py)
        if name == "skipcfg":
            model = skip_cfg_patch(model, options[name]["share"])
            continue
        if name == "latecfg":
            model = late_cfg_patch(model, options[name]["share"], helpers["calc_cond_batch"])
            continue
        if name == "hypertile":
            model = hyper_tile_patch(model, options[name])
            continue
        if name == "deepcache":
            model = deep_cache_patch(model, options[name]["every"], options[name]["depth"], helpers)
            continue
        if name == "spectrum":
            model = spectrum_patch(model, options[name])
            continue
        if name in CFG_FIXES:
            model = CFG_FIXES[name](model, options[name])
            continue
        if name == "detail":
            model = detail_daemon_patch(model, options[name], cfg)
            continue
        if name == "nag":
            if family not in FAMILY_ONLY["nag"]:
                raise RuntimeError("NAG works on FLUX.2 Klein here: turn it off for this model.")
            model = nag_patch(model, options[name])
            continue
        if name == "slg":
            if not family or helpers is None or "patch_replace" not in helpers:
                raise RuntimeError("Skip-layer guidance works on diffusion transformers (Anima, Z-Image, FLUX.1 dev, FLUX.2 Klein, Chroma, ERNIE-Image, Ideogram 4, Krea 2, MOSS-Image) on ComfyUI only.")
            model = slg_patch(model, options[name], family, helpers)
            continue
        if module is None:
            if empty is None or helpers is None:
                raise RuntimeError("This engine cannot apply %s." % _label(name))
            model = perp_neg_patch(model, empty(), options[name]["neg_scale"], helpers)
            continue
        if node is None:
            raise RuntimeError("This engine cannot apply %s." % _label(name))
        settings = dict(options[name])
        if name in ("easycache", "lazycache"):
            settings["verbose"] = False
        model = node(module, kind, model, settings)
        if name == "sag":
            _tell_negative(model)
    return model


# Whole passes of DeepCache at the start and at the end: the first steps settle the picture,
# the last ones its small things.
DEEPCACHE_FIRST, DEEPCACHE_LAST = 3, 2


def deep_step(sigma, sigmas, every):
    # type: (float, Any, int) -> bool
    """Whether the step at `sigma` of the schedule `sigmas` is a whole pass of DeepCache: the
    first DEEPCACHE_FIRST steps, the last DEEPCACHE_LAST, and every `every`-th between."""
    values = [float(one) for one in sigmas]
    steps = len(values) - 1
    index = next((i for i in range(steps) if sigma > values[i + 1]), steps)
    if index < DEEPCACHE_FIRST or index >= steps - DEEPCACHE_LAST:
        return True
    return (index - DEEPCACHE_FIRST) % max(1, int(every)) == 0


def deep_cache_patch(model, every, depth, helpers):
    # type: (Any, int, int, Dict[str, Any]) -> Any
    """DeepCache on a clone of a UNet model. A whole pass keeps what goes into output block
    n-1-depth (taken before any other option's patch there); a pass between two whole ones works
    out the time embedding, input blocks 0..depth and output blocks n-1-depth.. only, starting
    from what was kept. Kept apart for each batch of conditionings and size; a pass with
    ControlNet, or with nothing kept for it, is a whole one."""
    import torch

    patched = model.clone()
    kept = {}  # type: Dict[Any, Any]
    embedding, blocks = helpers["timestep_embedding"], helpers["forward_timestep_embed"]

    def keep(h, hsp, transformer_options):
        save = transformer_options.get("nyx_deepcache")
        if save is not None and transformer_options.get("block") == ("output", save[1]):
            kept[save[0]] = h
        return h, hsp

    def forward(executor, x, timesteps=None, context=None, y=None, control=None, transformer_options={}, **kwargs):
        unet = executor.class_obj
        outputs = len(getattr(unet, "output_blocks", []))
        start = outputs - 1 - int(depth)
        sigmas = transformer_options.get("sample_sigmas")
        sigma = transformer_options.get("sigmas")
        key = (tuple(transformer_options.get("cond_or_uncond") or ()), tuple(x.shape))
        whole = (start < 1 or sigmas is None or sigma is None or control is not None or key not in kept
                 or deep_step(float(sigma.reshape(-1)[0]), sigmas, every))
        if whole:
            options = dict(transformer_options, nyx_deepcache=(key, start)) if start >= 1 else transformer_options
            return executor(x, timesteps, context, y, control, options, **kwargs)
        options = transformer_options
        options["original_shape"] = list(x.shape)
        options["transformer_index"] = 0
        patches = options.get("patches", {})
        emb = unet.time_embed(embedding(timesteps, unet.model_channels, repeat_only=False).to(x.dtype))
        for patch in patches.get("emb_patch", []):
            emb = patch(emb, unet.model_channels, options)
        if unet.num_classes is not None:
            emb = emb + unet.label_emb(y)
        hs = []
        h = x
        for number in range(int(depth) + 1):
            options["block"] = ("input", number)
            h = blocks(unet.input_blocks[number], h, emb, context, options)
            for patch in patches.get("input_block_patch", []):
                h = patch(h, options)
            hs.append(h)
            for patch in patches.get("input_block_patch_after_skip", []):
                h = patch(h, options)
        h = kept[key]
        for number in range(start, outputs):
            options["block"] = ("output", number)
            skip = hs.pop()
            for patch in patches.get("output_block_patch", []):
                h, skip = patch(h, skip, options)
            h = torch.cat([h, skip], dim=1)
            h = blocks(unet.output_blocks[number], h, emb, context, options, hs[-1].shape if hs else None)
        h = h.type(x.dtype)
        return unet.id_predictor(h) if unet.predict_codebook_ids else unet.out(h)

    patched.set_model_output_block_patch(keep)
    patched.add_wrapper_with_key(helpers["diffusion_wrapper"], "nyxdiffusion_deepcache", forward)
    return patched


def step_at(sigma, sigmas):
    # type: (float, List[float]) -> float
    """Where `sigma` is in the schedule `sigmas` (falling), counted in steps: 2.0 at its third
    sigma, 2.5 halfway to the fourth (a second-order sampler's call between two steps)."""
    steps = len(sigmas) - 1
    for i in range(steps):
        high, low = sigmas[i], sigmas[i + 1]
        if sigma >= high:
            return float(i)
        if sigma > low:
            return i + (high - sigma) / (high - low)
    return float(steps)


def spectrum_forecast(times, outputs, at, degree, ridge, weight):
    # type: (List[float], List[Any], float, int, float, float) -> Any
    """The output at time `at` (-1..1) from the ones worked out at `times`: a ridge fit of
    Chebyshev polynomials up to `degree` over all of them, mixed by `weight` with the last change
    carried on in a straight line (the last output alone when there is one)."""
    import torch

    device = outputs[-1].device
    flat = torch.stack([one.reshape(-1).float() for one in outputs])

    def basis(points):
        points = points.reshape(-1, 1)
        rows = [torch.ones_like(points), points]
        while len(rows) <= degree:
            rows.append(2 * points * rows[-1] - rows[-2])
        return torch.cat(rows[:degree + 1], dim=1)

    design = basis(torch.tensor(times, dtype=torch.float32, device=device))
    normal = design.T @ design + ridge * torch.eye(degree + 1, device=device)
    try:
        factor = torch.linalg.cholesky(normal)
    except RuntimeError:  # not positive definite with no ridge and few points: nudged
        factor = torch.linalg.cholesky(normal + 1e-5 * normal.diagonal().mean() * torch.eye(degree + 1, device=device))
    fitted = (basis(torch.tensor([at], dtype=torch.float32, device=device)) @ torch.cholesky_solve(design.T @ flat, factor))[0]
    last = flat[-1]
    if len(outputs) > 1 and times[-1] != times[-2]:
        last = last + (at - times[-1]) / (times[-1] - times[-2]) * (last - flat[-2])
    return ((1.0 - weight) * last + weight * fitted).to(outputs[-1].dtype).reshape(outputs[-1].shape)


def spectrum_patch(model, settings, counts=None):
    # type: (Any, Dict[str, Any], Optional[Dict[str, int]]) -> Any
    """Spectrum on a clone of the model, through a model function wrapper: inside the sampler's
    schedule (sample_sigmas), a step after the warmup and before the stop whose window is not
    yet used up gets the output spectrum_forecast gives from the last outputs worked out, not a
    pass of the model. Kept apart for each batch of conditionings, size and schedule; a call
    above the last one's sigma starts afresh (the next pass). `counts` gets "worked" and
    "forecast" added up, for tests and the log."""
    import torch

    degree, keep = int(settings["degree"]), max(int(settings["degree"]) + 2, 8)
    counts = counts if counts is not None else {}
    counts.setdefault("worked", 0)
    counts.setdefault("forecast", 0)
    states = {}  # type: Dict[Any, Dict[str, Any]]
    patched = model.clone()
    before = patched.model_options.get("model_function_wrapper")

    def wrapper(apply_model, args):
        def worked():
            counts["worked"] += 1
            if before is not None:
                return before(apply_model, args)
            return apply_model(args["input"], args["timestep"], **args["c"])

        x, sigma = args["input"], args["timestep"]
        options = (args.get("c") or {}).get("transformer_options") or {}
        listed = options.get("sample_sigmas")
        if not isinstance(x, torch.Tensor) or not x.is_floating_point() or listed is None or len(listed) < 2:
            return worked()
        sigmas = [float(one) for one in listed]
        steps = len(sigmas) - 1
        now = float(sigma.reshape(-1)[0]) if isinstance(sigma, torch.Tensor) else float(sigma)
        step = step_at(now, sigmas)
        key = (tuple(args.get("cond_or_uncond") or ()), tuple(options.get("uuids") or ()), tuple(x.shape), x.dtype, str(x.device), steps)
        state = states.get(key)
        if state is None or now >= state["sigma"]:
            state = states[key] = {"times": [], "outputs": [], "window": float(settings["window"]), "run": 0}
            while len(states) > 8:
                states.pop(next(iter(states)))
        state["sigma"] = now
        time = step / steps * 2.0 - 1.0
        if (step < int(settings["warmup"]) or step >= steps * float(settings["stop"]) or not state["outputs"]
                or state["run"] + 1 >= int(state["window"])):
            output = worked()
            if not isinstance(output, torch.Tensor) or output.shape != x.shape:
                return output
            state["times"].append(time)
            state["outputs"].append(output.detach())
            del state["times"][:-keep], state["outputs"][:-keep]
            if step >= int(settings["warmup"]):
                state["window"] += float(settings["growth"])
            state["run"] = 0
            return output
        counts["forecast"] += 1
        state["run"] += 1
        return spectrum_forecast(state["times"], state["outputs"], time, degree, float(settings["ridge"]), float(settings["weight"]))

    patched.set_model_unet_function_wrapper(wrapper)
    return patched


def applied(options):
    # type: (Optional[Dict[str, Any]]) -> List[Tuple[str, Dict[str, Any]]]
    """The options that are on as (label, settings), in the order they go on."""
    return [(_label(name), options[name]) for name in order() if name in (options or {})]


def _apply_added(name, model, settings, node, helpers, family):
    # type: (str, Any, Dict[str, Any], Any, Any, Optional[str]) -> Any
    """An add-on's option on the model: its core node through the host, or its patch()."""
    entry = ADDED.get(name)
    if entry is None:
        raise RuntimeError("The sampling option %s requires an inactive add-on." % name)
    if helpers is None or "patch_replace" not in helpers:
        raise RuntimeError("%s (from the add-on “%s”) works on ComfyUI and NyxDiffusion's own engine only."
                           % (entry["label"], entry["addon"]))
    try:
        if entry.get("patch") is not None:
            patched = entry["patch"](model, dict(settings), {"node": node, "helpers": helpers, "family": family})
        else:
            if node is None:
                raise RuntimeError("this host cannot run ComfyUI's nodes")
            patched = node(entry["module"], entry["kind"], model, dict(settings))
    except Exception as error:
        raise RuntimeError("The sampling option %s from the add-on “%s” failed: %s" % (entry["label"], entry["addon"], error))
    if patched is None:
        raise RuntimeError("The sampling option %s from the add-on “%s” returned no model." % (entry["label"], entry["addon"]))
    return patched
