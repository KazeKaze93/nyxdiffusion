"""Copies of a few of ComfyUI's model patches, for a host that runs ComfyUI's backend without
those nodes: reForge since it took in ComfyUI 0.47 (its comfy/ package) keeps only some of
ComfyUI's nodes (modules_forge.nodes_frozen), and Perturbed-Attention Guidance, Adaptive
Projected Guidance, Tangential Damping CFG, FreSca and ModelMergeSimple are not among them.

Each class is taken from ComfyUI 0.47's comfy_extras (nodes_pag.py, nodes_apg.py,
nodes_tcfg.py, nodes_fresca.py, nodes_model_merging.py; GPL-3.0, see SOURCES.md) with its
sampling code unchanged, but APG's norms (over every dimension but the batch: see project),
written as an old-style node: FUNCTION names the method, which takes the model and the
node's settings and gives (model,). They patch a ModelPatcher the
way the nodes do (sampler pre-/post-CFG functions, an attn1 replacement), so they need a
host whose sampling calls those functions: ComfyUI's comfy.samplers, as reForge has it.
Plain Python until a model is patched; torch and comfy are imported then."""


def project(v0, v1):
    """v0 split into its part along v1 and the rest, each picture of the batch over all its
    other dimensions: channels, height and width, and frames for a latent of five (Anima,
    video), whose last three alone would leave the channels out. In float32 when given less."""
    import torch

    dims = list(range(1, v1.dim()))
    kind = v0.dtype
    if kind != torch.float32:
        v0, v1 = v0.float(), v1.float()
    v1 = torch.nn.functional.normalize(v1, dim=dims)
    v0_parallel = (v0 * v1).sum(dim=dims, keepdim=True) * v1
    v0_orthogonal = v0 - v0_parallel
    return v0_parallel.to(kind), v0_orthogonal.to(kind)


def score_tangential_damping(cond_score, uncond_score):
    """Drop tangential components from uncond score to align with cond score."""
    import torch

    batch_num = cond_score.shape[0]
    cond_score_flat = cond_score.reshape(batch_num, 1, -1).float()
    uncond_score_flat = uncond_score.reshape(batch_num, 1, -1).float()
    score_matrix = torch.cat((uncond_score_flat, cond_score_flat), dim=1)
    try:
        _, _, Vh = torch.linalg.svd(score_matrix, full_matrices=False)
    except RuntimeError:
        _, _, Vh = torch.linalg.svd(score_matrix.cpu(), full_matrices=False)
    v1 = Vh[:, 0:1, :].to(uncond_score_flat.device)
    uncond_score_td = (uncond_score_flat @ v1.transpose(-2, -1)) * v1
    return uncond_score_td.reshape_as(uncond_score).to(uncond_score.dtype)


def fourier_filter(x, scale_low=1.0, scale_high=1.5, freq_cutoff=20):
    """Frequency-dependent scaling of a tensor (..., H, W) through its Fourier transform."""
    import torch
    import torch.fft as fft

    dtype, device = x.dtype, x.device
    x = x.to(torch.float32)
    x_freq = fft.fftn(x, dim=(-2, -1))
    x_freq = fft.fftshift(x_freq, dim=(-2, -1))
    mask = torch.ones(x_freq.shape, device=device) * scale_high
    m = mask
    for d in range(2):
        dim = len(x_freq.shape) - 2 + d
        cc = x_freq.shape[dim] // 2
        f_c = min(freq_cutoff, cc)
        m = m.narrow(dim, cc - f_c, f_c * 2)
    m[:] = scale_low
    x_freq = x_freq * mask
    x_freq = fft.ifftshift(x_freq, dim=(-2, -1))
    x_filtered = fft.ifftn(x_freq, dim=(-2, -1)).real
    return x_filtered.to(dtype)


class PerturbedAttentionGuidance(object):
    FUNCTION = "patch"

    def patch(self, model, scale=3.0):
        unet_block = "middle"
        unet_block_id = 0
        m = model.clone()

        def perturbed_attention(q, k, v, extra_options, mask=None):
            return v

        def post_cfg_function(args):
            import comfy.model_patcher
            import comfy.samplers

            model = args["model"]
            cond_pred = args["cond_denoised"]
            cond = args["cond"]
            cfg_result = args["denoised"]
            sigma = args["sigma"]
            model_options = args["model_options"].copy()
            x = args["input"]
            if scale == 0:
                return cfg_result
            model_options = comfy.model_patcher.set_model_options_patch_replace(
                model_options, perturbed_attention, "attn1", unet_block, unet_block_id)
            (pag,) = comfy.samplers.calc_cond_batch(model, [cond], x, sigma, model_options)
            return cfg_result + (cond_pred - pag) * scale

        m.set_model_sampler_post_cfg_function(post_cfg_function)
        return (m,)


class APG(object):
    FUNCTION = "patch"

    def patch(self, model, eta=1.0, norm_threshold=5.0, momentum=0.0):
        import torch

        state = {"running_avg": 0, "prev_sigma": None}

        def pre_cfg_function(args):
            if len(args["conds_out"]) <= 1 or None in args["conds"][:2]:
                return args["conds_out"]
            cond = args["conds_out"][0]
            uncond = args["conds_out"][1]
            sigma = args["sigma"][0]
            cond_scale = args["cond_scale"]
            if state["prev_sigma"] is not None and sigma > state["prev_sigma"]:
                state["running_avg"] = 0
            state["prev_sigma"] = sigma
            guidance = cond - uncond
            if momentum != 0:
                if not torch.is_tensor(state["running_avg"]):
                    state["running_avg"] = guidance
                else:
                    state["running_avg"] = momentum * state["running_avg"] + guidance
                guidance = state["running_avg"]
            if norm_threshold > 0:
                guidance_norm = guidance.norm(p=2, dim=list(range(1, guidance.dim())), keepdim=True)
                scale = torch.minimum(torch.ones_like(guidance_norm), norm_threshold / guidance_norm)
                guidance = guidance * scale
            guidance_parallel, guidance_orthogonal = project(guidance, cond)
            modified_guidance = guidance_orthogonal + eta * guidance_parallel
            modified_cond = (uncond + modified_guidance) + (cond - uncond) / cond_scale
            return [modified_cond, uncond] + args["conds_out"][2:]

        m = model.clone()
        m.set_model_sampler_pre_cfg_function(pre_cfg_function)
        return (m,)


class TCFG(object):
    FUNCTION = "patch"

    def patch(self, model):
        m = model.clone()

        def tangential_damping_cfg(args):
            x = args["input"]
            conds_out = args["conds_out"]
            if len(conds_out) <= 1 or None in args["conds"][:2]:
                return conds_out
            cond_pred = conds_out[0]
            uncond_pred = conds_out[1]
            uncond_td = score_tangential_damping(x - cond_pred, x - uncond_pred)
            uncond_pred_td = x - uncond_td
            return [cond_pred, uncond_pred_td] + conds_out[2:]

        m.set_model_sampler_pre_cfg_function(tangential_damping_cfg)
        return (m,)


class FreSca(object):
    FUNCTION = "patch"

    def patch(self, model, scale_low=1.0, scale_high=1.25, freq_cutoff=20):
        def custom_cfg_function(args):
            conds_out = args["conds_out"]
            if len(conds_out) <= 1 or None in args["conds"][:2]:
                return conds_out
            cond = conds_out[0]
            uncond = conds_out[1]
            guidance = cond - uncond
            filtered_guidance = fourier_filter(guidance, scale_low=scale_low, scale_high=scale_high,
                                               freq_cutoff=freq_cutoff)
            return [filtered_guidance + uncond, uncond] + conds_out[2:]

        m = model.clone()
        m.set_model_sampler_pre_cfg_function(custom_cfg_function)
        return (m,)


class ModelMergeSimple(object):
    FUNCTION = "merge"

    def merge(self, model1, model2, ratio):
        m = model1.clone()
        kp = model2.get_key_patches("diffusion_model.")
        for k in kp:
            m.add_patches({k: kp[k]}, 1.0 - ratio, ratio)
        return (m,)


# The node classes by the ComfyUI module they come from.
NODES = {
    "nodes_pag": {"PerturbedAttentionGuidance": PerturbedAttentionGuidance},
    "nodes_apg": {"APG": APG},
    "nodes_tcfg": {"TCFG": TCFG},
    "nodes_fresca": {"FreSca": FreSca},
    "nodes_model_merging": {"ModelMergeSimple": ModelMergeSimple},
}
