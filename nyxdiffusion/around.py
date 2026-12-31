"""A spot repainted to fit what is around it, on a flow model with no inpainting model of its own.

The ordinary masked pass puts the picture's own noised pixels back around the spot at each step,
and the spot is drawn without the rest having a say in what stands there: the two agree only as
far as the steps left allow. Here, at each step, the spot and what is around it are first brought
to agree at that level of noise, by a few turns of Langevin dynamics on both: the spot moves to
what the model expects of it, what is around it to the picture as it is, and past it by as much as
the model expects something else there (`pull`), which the spot then answers to.

The method is LanPaint's (Zheng, Lan, Wang, "LanPaint: Training-Free Diffusion Inpainting with
Asymptotically Exact and Fast Conditional Sampling", TMLR 2025; github.com/scraed/LanPaint,
GPL-3.0), its first-order scheme and its numbers. The code is written anew for flow models from
the equations; see SOURCES.md. Each turn is one more run of the model.
"""
import math

from . import seeds

# How many turns before each step, by family (comfy.FAMILIES): only those where the spot fits its
# surroundings plainly better than by the ordinary pass. Not Z-Image: tried on five pictures, at
# three times the time the seams stayed and things nobody asked for came.
# Krea 2: of three pictures two fitted, one kept a seam; with 2 turns, one did.
# FLUX.1 dev: of three, one fitted only with it, one anyway, one kept a seam. Not schnell: all three seams stayed.
# MOSS-Image: of three, two were a pasted rectangle without it and fitted with it, one fitted anyway.
# Qwen-Image 2512, 20 steps: of three, two fitted only with it, one came out alike; Extend went on without a seam.
# FLUX.3 klein, the usual file and the base: of three spots all were better with it, two of them only fitted so; Extend without a seam.
# Chroma1-HD: of three spots all fitted only with it; Extend better, a seam still shows. Not 3 turns:
# stripes and rubbish came where the spot met the edge of the picture.
# Not ERNIE-Image, 2 turns and 3: of three spots none was better with it, two were worse (a square behind the new thing).
# Ideogram 4: of three spots and two seeds, the new thing was whole more often with it; without it all of them stood, two cut.
TURNS = {"anima": 2, "flux1": 3, "flux2klein": 3, "krea2": 3, "mossimage": 3, "qwenimage": 3, "flux3klein": 3, "flux3kleinbase": 3, "chroma": 2, "ideogram4": 3}
PULL = 5.0     # how far past the picture what is around is taken where the model expects something else
STRIDE = 0.2   # the length of a turn, as a share of the noise left


def works_with(model):
    """Whether the method is written for this model: a rectified flow (ComfyUI's CONST)."""
    import comfy.model_sampling

    return isinstance(model.get_model_object("model_sampling"), comfy.model_sampling.CONST)


class Around(object):
    """What a sampler calls in place of the masked model (ComfyUI's KSamplerX0Inpaint): the turns
    first, the model's answer after them. The sampler's own state takes the turns too."""

    def __init__(self, masked, turns, seed):
        import torch

        self.masked = masked
        self.turns = int(turns)
        self.last = float(masked.sigmas[-2]) if len(masked.sigmas) > 1 else 0.0
        self.random = torch.Generator(device="cpu").manual_seed(seeds.after(seed, 1))

    def __getattr__(self, name):
        return getattr(self.masked, name)

    def _noise(self, x):
        import torch

        return torch.randn(x.shape, generator=self.random, device="cpu", dtype=torch.float32).to(x.device)

    def __call__(self, x, sigma, denoise_mask=None, model_options=None, seed=None, **more):
        import torch

        options = model_options or {}
        level = float(sigma.reshape(-1)[0])
        # Nothing to bring together without a spot, nor at the last step, whose answer is the picture.
        if denoise_mask is None or level <= self.last or not 0.0 < level:
            return self.masked(x, sigma, denoise_mask=denoise_mask, model_options=options, seed=seed, **more)
        if "denoise_mask_function" in options:
            denoise_mask = options["denoise_mask_function"](sigma, denoise_mask, extra_options={"model": self.masked.inner_model, "sigmas": self.masked.sigmas})
        spot = (denoise_mask > 0.5).to(torch.float32)
        picture = self.masked.latent_image.to(torch.float32)

        def answer(at):
            return self.masked.inner_model(at, sigma, model_options=options, seed=seed).to(torch.float32)

        # The noise scaled so that the variance is kept: z = signal * picture + noise * random.
        size = math.sqrt((1.0 - level) ** 2 + level ** 2)
        signal, noise = (1.0 - level) / size, level / size
        left = noise ** 2
        given = self.masked.inner_model.inner_model.scale_latent_inpaint(
            x=x, sigma=sigma, noise=self.masked.noise, latent_image=self.masked.latent_image).to(torch.float32)
        z = (x.to(torch.float32) * spot + given * (1.0 - spot)) / size
        # dz = (force - rate z) dt + sqrt(2) dW: `rate` the part solved exactly, `force` held over a turn.
        rate = (spot + (1.0 + PULL) * (1.0 - spot)) / left
        stride = STRIDE * left

        def force_at(z):
            made = answer((z * size).to(x.dtype))
            wanted = made * spot + ((1.0 + PULL) * picture - PULL * made) * (1.0 - spot)
            return (signal * wanted - z) / left + rate * z

        def moved(z, force, time):
            shrunk = torch.exp(-rate * time)
            spread = torch.sqrt((1.0 - shrunk ** 2) / rate)  # sqrt(2) dW over that time
            return shrunk * z + force * (1.0 - shrunk) / rate + spread * self._noise(z)

        force = None
        for _ in range(self.turns):
            if force is None:
                force = force_at(z)
                z = moved(z, force, stride)
                continue
            z = moved(z, force, stride / 2)
            now = force_at(z)
            z = moved(z + (now - force) * stride, now, stride / 2)
            force = now
        x.copy_((z * size).to(x.dtype))
        made = answer(x)
        return (made * spot + picture * (1.0 - spot)).to(x.dtype)


def sampler(inner, turns, seed):
    """ComfyUI's sampler `inner` (a KSAMPLER) with the turns before each of its steps."""
    import comfy.samplers

    def run(model, noise, sigmas, extra_args=None, callback=None, disable=None, **options):
        return inner.sampler_function(Around(model, turns, seed), noise, sigmas, extra_args=extra_args, callback=callback,
                                      disable=disable, **options)

    return comfy.samplers.KSAMPLER(run, inner.extra_options, inner.inpaint_options)
