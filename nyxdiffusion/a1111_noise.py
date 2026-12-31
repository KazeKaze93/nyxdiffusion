"""Noise drawn as the A1111 family draws it, for the sampling option "a1111noise": a picture of
A1111, Forge or reForge then starts, and goes on, from the noise it was made from.

ComfyUI draws a seed's noise on the processor, that of the steps from a second generator begun anew,
and mixes a variation over the whole latent. The A1111 family draws on the graphics card unless its
setting RNG says otherwise, goes on with the same generator in the steps (or with one of the seed plus
ENSD), mixes a variation column by column, and begins at sigma, not at sqrt(1 + sigma^2).
"NV" is that card's noise worked out on the processor; so is "GPU" where the card is no CUDA one.

Of modules/rng.py, rng_philox.py and sd_samplers_kdiffusion.py of stable-diffusion-webui, written
anew after what they compute. The Philox 4x32 counter generator: Salmon et al., 2011."""
from typing import Any, List, Optional, Tuple

import numpy as np

from .seeds import after as seed_after


def philox(seed, offset, count):
    # type: (int, int, int) -> np.ndarray
    """The normal numbers torch.randn gives on a CUDA card: `count` of them, of the generator's draw
    number `offset`."""
    low, mask = np.uint64(32), np.uint64(0xFFFFFFFF)
    places = np.arange(count, dtype=np.uint64)
    state = [np.full(count, offset, np.uint64), np.zeros(count, np.uint64), places & mask, places >> low]
    keys = [seed & 0xFFFFFFFF, (seed >> 32) & 0xFFFFFFFF]
    for _ in range(10):
        one, other = state[0] * np.uint64(0xD2511F53), state[2] * np.uint64(0xCD9E8D57)
        state = [(other >> low) ^ state[1] ^ np.uint64(keys[0]), other & mask,
                 (one >> low) ^ state[3] ^ np.uint64(keys[1]), one & mask]
        keys = [(keys[0] + 0x9E3779B9) & 0xFFFFFFFF, (keys[1] + 0xBB67AE85) & 0xFFFFFFFF]
    step = np.float32(2.3283064e-10)
    turn = np.float32(2.3283064e-10 * 6.2831855)
    far = state[0].astype(np.uint32) * step + step / 2
    round_ = state[1].astype(np.uint32) * turn + turn / 2
    return (np.sqrt(-2.0 * np.log(far)) * np.sin(round_)).astype(np.float32)


class _Stream(object):
    """The numbers of one seed, one draw after another."""

    def __init__(self, seed, source, device):
        import torch

        self.seed, self.offset, self.generator = int(seed), 0, None
        if source == "CPU":
            self.generator = torch.Generator("cpu").manual_seed(self.seed)
        elif source == "GPU" and device.type == "cuda":
            self.generator = torch.Generator(device).manual_seed(self.seed)

    def draw(self, shape):
        import torch

        if self.generator is not None:
            return torch.randn(shape, device=self.generator.device, generator=self.generator)
        count = int(np.prod(shape))
        self.offset += 1
        return torch.from_numpy(philox(self.seed, self.offset - 1, count).reshape(shape))


def _mixed(first, second, amount):
    """The family's slerp: along each column of the latent by itself. The columns are counted from the end: the
    latent of Anima, Qwen Image and the video models has frames between its channels and its rows."""
    import torch

    dot = (first / first.norm(dim=-2, keepdim=True) * second / second.norm(dim=-2, keepdim=True)).sum(-2, keepdim=True)
    if dot.mean() > 0.9995:
        return first * amount + second * (1 - amount)  # as written there
    omega = torch.acos(dot)
    so = torch.sin(omega)
    return (torch.sin((1.0 - amount) * omega) / so) * first + (torch.sin(amount * omega) / so) * second


class Drawn(object):
    """The noise of one pass: seeds (one for each picture of the batch), subseeds and strength of a
    variation. While it is on, the samplers' own noise comes from the same generators."""

    NAMES = ("default_noise_sampler", "BrownianTreeNoiseSampler")

    def __init__(self, options, seeds, subseeds=None, strength=0.0, device=None, starts=None):
        # type: (Any, List[int], Optional[List[int]], float, Any, Any) -> None
        if device is None:
            import comfy.model_management

            device = comfy.model_management.get_torch_device()
        self.source, self.ensd, self.device = options.get("source") or "GPU", int(options.get("ensd") or 0), device
        self.seeds = [int(seed) for seed in seeds]
        self.streams = [_Stream(seed, self.source, device) for seed in self.seeds]
        self.others = [_Stream(seed, self.source, device) for seed in subseeds] if subseeds and strength > 0 else None
        self.strength = float(strength)
        # The variations a picture had before this one, [strength, seed] each: mixed in first, in their order.
        self.starts = [(float(share), [_Stream(int(seed), self.source, device) for _ in self.seeds]) for share, seed in starts or []]
        self.kept = []  # type: List[Tuple[Any, str, Any]]
        self.highest = None  # type: Optional[float]

    def first(self, latent, model=None, denoise=1.0):
        """The noise the pass begins with, for a latent of one picture: on the processor."""
        import torch

        shape = tuple(latent.shape[1:])
        noises = [stream.draw(shape) for stream in self.streams]
        for share, streams in self.starts:
            noises = [_mixed(one, stream.draw(shape), share) for one, stream in zip(noises, streams)]
        if self.others is not None:
            noises = [_mixed(one, other.draw(shape), self.strength) for one, other in zip(noises, self.others)]
        if self.ensd:
            self.streams = [_Stream(seed_after(seed, self.ensd), self.source, self.device) for seed in self.seeds]
        noise = torch.stack(noises).float().cpu()
        scaling = model.get_model_object("model_sampling") if model is not None else None
        highest = getattr(scaling, "sigma_max", None)
        if highest is not None:
            self.highest = float(highest)
            import comfy.model_sampling

            if denoise >= 1.0 and isinstance(scaling, comfy.model_sampling.EPS) and not getattr(scaling, "zsnr", False):
                noise = noise * (self.highest / (1.0 + self.highest ** 2) ** 0.5)  # ComfyUI gives it back sqrt(1 + sigma^2)
        return noise

    def next(self, x):
        """The noise of a step, for as many pictures as x has; what stands before them (references) has its own."""
        import torch

        drawn = torch.stack([stream.draw(tuple(x.shape[1:])) for stream in self.streams]).to(x)
        before = x.shape[0] - drawn.shape[0]
        return drawn if before <= 0 else torch.cat([torch.randn_like(x[:before]), drawn])

    def __enter__(self):
        import sys

        from comfy.k_diffusion import sampling as k_sampling

        for module in [k_sampling] + [one for one in (sys.modules.get(__package__ + ".reforge_samplers"),) if one is not None]:
            for name in self.NAMES:
                own = getattr(module, name, None)
                if own is not None:
                    self.kept.append((module, name, own))
                    setattr(module, name, self._steps if name == self.NAMES[0] else self._tree(own))
        return self

    def __exit__(self, *_):
        for module, name, own in self.kept:
            setattr(module, name, own)
        self.kept = []

    def _steps(self, x, seed=None):
        return lambda sigma, sigma_next: self.next(x)

    def _tree(self, make):
        """The Brownian tree of the SDE samplers: of the pictures' seeds, on the card, over the whole schedule."""
        def made(x, sigma_min, sigma_max, seed=None, **kwargs):
            if x.shape[0] != len(self.seeds):
                return make(x, sigma_min, sigma_max, seed=seed, **kwargs)
            highest = sigma_max if self.highest is None else max(float(sigma_max), self.highest)
            return make(x, sigma_min, sigma_max * 0 + highest, seed=list(self.seeds), **dict(kwargs, cpu=False))

        return made
