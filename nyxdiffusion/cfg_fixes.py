"""Ways to keep a high CFG from burning the picture, as sampling options (sampling.OPTIONS):
CFG Rescale, Dynamic Thresholding, AutomaticCFG and Skimmed CFG. Each patches a clone of a
ComfyUI ModelPatcher through its sampler CFG functions, which NyxDiffusion's engine, ComfyUI
and reForge (its comfy package) all call, so each works on every host.

Taken from (see SOURCES.md and LICENSE-cfg-fixes.txt):
- rescale_cfg_patch: ComfyUI's RescaleCFG (comfy_extras/nodes_model_advanced.py, 0.48.1;
  GPL-3.0), arXiv 2305.08891. Its standard deviations taken over every dimension but the
  batch, not (1, 2, 3), so a latent of five dimensions works too.
- dyn_thresh_patch: Dynamic Thresholding by Alex "mcmonkey" Goodwin (sd-dynamic-thresholding,
  dynthres_core.py and dynthres_comfyui.py; MIT). Its experiment modes are left out.
- auto_cfg_patch: AutomaticCFG by Extraltodeus (ComfyUI-AutomaticCFG, nodes.py,
  simpleDynamicCFG and what it calls; Apache-2.0), the rescaling alone: its "boost", which
  leaves the negative out of the last steps, is Skip late CFG here.
- skimmed_patch: Skimmed CFG by Extraltodeus (Skimmed_CFG, skimmed_CFG.py,
  CFG_Skimming_Single_Scale_Pre_CFG; Apache-2.0).

Plain Python until a model is patched; torch is imported then."""
import math
from typing import Any, Dict, List

# Dynamic Thresholding's schedules of a scale over the steps, and its two other choices.
DYN_MODES = ["Constant", "Linear Down", "Cosine Down", "Half Cosine Down", "Linear Up", "Cosine Up", "Half Cosine Up",
             "Power Up", "Power Down", "Linear Repeating", "Cosine Repeating", "Sawtooth"]
DYN_STARTPOINTS = ["MEAN", "ZERO"]
DYN_VARIABILITIES = ["AD", "STD"]


def _is_flow(model):
    # type: (Any) -> bool
    """Whether the model predicts flow (FLUX, Anima, Z-Image, SD3): ComfyUI's CONST sampling."""
    timing = model.get_model_object("model_sampling")
    return any(kind.__name__ == "CONST" for kind in type(timing).__mro__)


def _picture_dims(tensor):
    # type: (Any) -> tuple
    return tuple(range(1, tensor.dim()))


# ------------------------------------------------------------------ CFG Rescale


def rescale_cfg_patch(model, settings):
    # type: (Any, Dict[str, Any]) -> Any
    """CFG Rescale: the guided prediction scaled back to the spread of the words' own, then
    mixed with the plain one by `multiplier`. Worked out on the v prediction for eps and v
    models, on x0 for flow models, as ComfyUI's node does."""
    import torch

    multiplier = float(settings["multiplier"])
    flow = _is_flow(model)

    def rescale_cfg(args):
        x_orig = args["input"]
        cond_scale = args["cond_scale"]
        if flow:
            x_0_cond, x_0_uncond = args["cond_denoised"], args["uncond_denoised"]
            x_0_cfg = x_0_uncond + cond_scale * (x_0_cond - x_0_uncond)
            dims = _picture_dims(x_0_cond)
            ro_pos = x_0_cond.std(dim=dims, keepdim=True)
            ro_cfg = x_0_cfg.std(dim=dims, keepdim=True).clamp(min=1e-8)
            x_0_final = multiplier * (x_0_cfg * (ro_pos / ro_cfg)) + (1.0 - multiplier) * x_0_cfg
            return x_orig - x_0_final
        cond, uncond, sigma = args["cond"], args["uncond"], args["sigma"]
        sigma = sigma.view(sigma.shape[:1] + (1,) * (cond.ndim - 1))
        x = x_orig / (sigma * sigma + 1.0)
        cond = ((x - (x_orig - cond)) * (sigma ** 2 + 1.0) ** 0.5) / sigma
        uncond = ((x - (x_orig - uncond)) * (sigma ** 2 + 1.0) ** 0.5) / sigma
        x_cfg = uncond + cond_scale * (cond - uncond)
        dims = _picture_dims(cond)
        ro_pos = torch.std(cond, dim=dims, keepdim=True)
        ro_cfg = torch.std(x_cfg, dim=dims, keepdim=True)
        x_final = multiplier * (x_cfg * (ro_pos / ro_cfg)) + (1.0 - multiplier) * x_cfg
        return x_orig - (x - x_final * sigma / (sigma * sigma + 1.0) ** 0.5)

    patched = model.clone()
    patched.set_model_sampler_cfg_function(rescale_cfg)
    return patched


# ------------------------------------------------------------------ Dynamic Thresholding


def dyn_scale(scale, mode, lowest, step, steps, sched_val):
    # type: (float, str, float, float, int, float) -> float
    """A scale as its schedule has it at this step (DynThresh.interpret_scale)."""
    scale -= lowest
    frac = step / (steps - 1)
    if mode == "Linear Down":
        scale *= 1.0 - frac
    elif mode == "Half Cosine Down":
        scale *= math.cos(frac)
    elif mode == "Cosine Down":
        scale *= math.cos(frac * 1.5707)
    elif mode == "Linear Up":
        scale *= frac
    elif mode == "Half Cosine Up":
        scale *= 1.0 - math.cos(frac)
    elif mode == "Cosine Up":
        scale *= 1.0 - math.cos(frac * 1.5707)
    elif mode == "Power Up":
        scale *= math.pow(frac, sched_val)
    elif mode == "Power Down":
        scale *= 1.0 - math.pow(frac, sched_val)
    elif mode == "Linear Repeating":
        portion = (frac * sched_val) % 1.0
        scale *= (0.5 - portion) * 2 if portion < 0.5 else (portion - 0.5) * 2
    elif mode == "Cosine Repeating":
        scale *= math.cos(frac * 6.28318 * sched_val) * 0.5 + 0.5
    elif mode == "Sawtooth":
        scale *= (frac * sched_val) % 1.0
    return scale + lowest


def dyn_thresh(cond, uncond, cfg_scale, mimic_scale, settings):
    # type: (Any, Any, float, float, Dict[str, Any]) -> Any
    """Dynamic Thresholding (DynThresh.dynthresh, one cond per picture): the result of the real
    CFG, recentred and clamped to the spread the mimic CFG would give, so the colours and the
    light of the lower scale are kept with the stronger guidance of the higher one."""
    import torch

    if cond.shape[0] > 1:
        # Each picture of a batch by itself: the same picture as when it is made alone.
        return torch.cat([dyn_thresh(cond[at:at + 1], uncond[at:at + 1], cfg_scale, mimic_scale, settings) for at in range(cond.shape[0])])
    relative = cond - uncond
    mim_target = uncond + relative * mimic_scale
    cfg_target = uncond + relative * cfg_scale
    mim_flattened = mim_target.flatten(2)
    cfg_flattened = cfg_target.flatten(2)
    mim_means = mim_flattened.mean(dim=2).unsqueeze(2)
    cfg_means = cfg_flattened.mean(dim=2).unsqueeze(2)
    mim_centered = mim_flattened - mim_means
    cfg_centered = cfg_flattened - cfg_means
    std = settings["variability_measure"] == "STD"
    percentile = float(settings["threshold_percentile"])
    if settings["separate_feature_channels"]:
        if std:
            mim_scaleref = mim_centered.std(dim=2).unsqueeze(2)
            cfg_scaleref = cfg_centered.std(dim=2).unsqueeze(2)
        else:
            mim_scaleref = mim_centered.abs().max(dim=2).values.unsqueeze(2)
            cfg_scaleref = torch.quantile(cfg_centered.abs().float(), percentile, dim=2).unsqueeze(2).to(cfg_centered.dtype)
    else:
        if std:
            mim_scaleref = mim_centered.std()
            cfg_scaleref = cfg_centered.std()
        else:
            mim_scaleref = mim_centered.abs().max()
            cfg_scaleref = _quantile(cfg_centered.abs(), percentile)
    if settings["scaling_startpoint"] == "ZERO":
        result = cfg_flattened * (mim_scaleref / cfg_scaleref)
    else:
        if std:
            renormalized = (cfg_centered / cfg_scaleref) * mim_scaleref
        else:
            max_scaleref = torch.maximum(mim_scaleref, cfg_scaleref)
            renormalized = (cfg_centered.clamp(-max_scaleref, max_scaleref) / max_scaleref) * mim_scaleref
        result = renormalized + cfg_means
    actual = result.unflatten(2, mim_target.shape[2:])
    phi = float(settings["interpolate_phi"])
    if phi != 1.0:
        actual = actual * phi + cfg_target * (1.0 - phi)
    return actual


def _quantile(values, share):
    # type: (Any, float) -> Any
    """torch.quantile over the whole tensor, which refuses more than 16M values: the k-th
    smallest then, as quantile's linear interpolation between the two around it."""
    import torch

    flat = values.flatten().float()
    if flat.numel() <= 16000000:
        return torch.quantile(flat, share).to(values.dtype)
    where = share * (flat.numel() - 1)
    low = int(math.floor(where))
    below = torch.kthvalue(flat, low + 1).values
    above = torch.kthvalue(flat, min(low + 2, flat.numel())).values
    return (below + (above - below) * (where - low)).to(values.dtype)


def dyn_thresh_patch(model, settings):
    # type: (Any, Dict[str, Any]) -> Any
    """Dynamic Thresholding on a clone of the model (the ComfyUI node's patch): the CFG as
    given, the colours of mimic_scale. At a CFG equal to mimic_scale it is plain CFG."""
    timing = model.get_model_object("model_sampling")

    def sampler_dyn_thresh(args):
        x = args["input"]
        cond = x - args["cond"]
        uncond = x - args["uncond"]
        cond_scale = args["cond_scale"]
        mimic = float(settings["mimic_scale"])
        if cond_scale == mimic:
            return x - (uncond + (cond - uncond) * cond_scale)
        step = 999 - float(timing.timestep(args["sigma"])[0])
        mimic = dyn_scale(mimic, settings["mimic_mode"], float(settings["mimic_scale_min"]), step, 999, float(settings["sched_val"]))
        scale = dyn_scale(float(cond_scale), settings["cfg_mode"], float(settings["cfg_scale_min"]), step, 999, float(settings["sched_val"]))
        return x - dyn_thresh(cond, uncond, scale, mimic, settings)

    patched = model.clone()
    patched.set_model_sampler_cfg_function(sampler_dyn_thresh)
    return patched


# ------------------------------------------------------------------ AutomaticCFG


def denoised_ranges(latent, measure, top_k):
    # type: (Any, str, float) -> List[float]
    """How far each channel of one picture reaches (AutomaticCFG's get_denoised_ranges): the
    mean of its top_k highest and lowest values in each row, halved. A channel of more than
    two dimensions (frames) is taken as rows of its last one."""
    import torch

    found = []  # type: List[float]
    for channel in latent:
        rows = channel.reshape(-1, channel.shape[-1]) if channel.dim() > 2 else channel
        k = max(1, int(len(rows) * top_k))
        values = rows - rows.mean() if measure == "range" else rows
        high = torch.mean(torch.topk(values, k=k, largest=True).values).item()
        lows = torch.topk(values, k=k, largest=False).values
        low = abs(torch.mean(lows).item()) if measure == "soft" else torch.mean(torch.abs(lows)).item()
        found.append((high + low) / 2)
    return found


def auto_cfg_patch(model, settings):
    # type: (Any, Dict[str, Any]) -> Any
    """AutomaticCFG on a clone of the model: each channel's guidance scaled so the picture
    the reference CFG would give reaches as far as CFG / 10, whatever the CFG asked for."""
    timing = model.get_model_object("model_sampling")
    sigmax = float(timing.sigma(timing.timestep(timing.sigma_max)))
    measure = "hard" if settings["hard"] else "soft"
    top_k = float(settings["top_k"])
    state = {"last": 1.0}

    def automatic_cfg_function(args):
        cond_scale = args["cond_scale"]
        x = args["input"]
        cond_pred, uncond_pred = args["cond_denoised"], args["uncond_denoised"]
        sigma = float(args["sigma"][0])
        reference = float(settings["reference"]) or cond_scale
        if sigma >= sigmax or cond_scale > 1:
            state["last"] = cond_scale
        target = state["last"] / 10
        if cond_scale == 1:
            return x - cond_pred
        cond = x - cond_pred
        uncond = x - uncond_pred
        made = x - (uncond + reference * (cond - uncond))
        for b in range(len(made)):
            ranges = denoised_ranges(made[b], measure, top_k)
            for c in range(len(made[b])):
                scale = reference * target / ranges[c] if ranges[c] else reference
                made[b][c] = uncond[b][c] + scale * (cond[b][c] - uncond[b][c])
        return made

    patched = model.clone()
    patched.set_model_sampler_cfg_function(automatic_cfg_function)
    return patched


# ------------------------------------------------------------------ Skimmed CFG


def skimming_mask(x_orig, cond, uncond, cond_scale, flipping_off):
    # type: (Any, Any, Any, float, bool) -> Any
    """Where the guidance pushes a value past where both predictions agree (get_skimming_mask):
    the values CFG would overshoot. With it, the guided prediction."""
    denoised = x_orig - ((x_orig - uncond) + cond_scale * ((x_orig - cond) - (x_orig - uncond)))
    matching_pred_signs = (cond - uncond).sign() == cond.sign()
    matching_diff_after = cond.sign() == (cond * cond_scale - uncond * (cond_scale - 1)).sign()
    if flipping_off:
        outer = matching_pred_signs & matching_diff_after
    else:
        outer = matching_pred_signs & matching_diff_after & (denoised.sign() == (denoised - x_orig).sign())
    return outer, denoised


def skimmed(x_orig, cond, uncond, cond_scale, skimming_scale, flipping_off):
    # type: (Any, Any, Any, float, float, bool) -> Any
    """cond with its overshooting values pulled back to what skimming_scale would give
    (skimmed_CFG), as a new tensor."""
    outer, denoised = skimming_mask(x_orig, cond, uncond, cond_scale, flipping_off)
    low = x_orig - ((x_orig - uncond) + skimming_scale * ((x_orig - cond) - (x_orig - uncond)))
    made = cond.clone()
    made[outer] = cond[outer] - ((denoised - low)[outer] / cond_scale)
    return made


def skimmed_patch(model, settings):
    # type: (Any, Dict[str, Any]) -> Any
    """Skimmed CFG on a clone of the model, before the CFG is put together: the words' and the
    negative's predictions skimmed where they would overshoot, inside the window of steps."""
    import torch

    timing = model.get_model_object("model_sampling")
    start = float(timing.percent_to_sigma(settings["start_percent"]))
    end = float(timing.percent_to_sigma(settings["end_percent"]))
    flip_at = float(settings["flip_percent"])
    flip_sigma = float(timing.percent_to_sigma(flip_at))
    scale = float(settings["skimming_cfg"])
    off = bool(settings["flipping_off"])

    def pre_cfg(args):
        conds_out = args["conds_out"]
        if len(conds_out) < 2 or conds_out[1] is None:
            return conds_out
        cond_scale = args["cond_scale"]
        x_orig = args["input"]
        sigma = float(args["sigma"][0])
        if not torch.any(conds_out[1]) or sigma <= end or sigma >= start:
            return conds_out
        flipping_off = (not off) if (flip_at > 0 and sigma > flip_sigma) else off
        with torch.no_grad():
            out = list(conds_out)
            out[1] = skimmed(x_orig, out[1], out[0], cond_scale, 0.0 if settings["full_skim_negative"] else scale, flipping_off)
            out[0] = skimmed(x_orig, out[0], out[1], cond_scale - 1, scale, flipping_off)
        return out

    patched = model.clone()
    patched.set_model_sampler_pre_cfg_function(pre_cfg)
    return patched
