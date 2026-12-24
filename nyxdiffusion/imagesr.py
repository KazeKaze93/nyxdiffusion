"""Kandinsky ImageSR 2.0: a one-step upscaler (MIT, kandinskylab/Kandinsky-ImageSR-2.0). Its
transformer is Kandinsky 5's, with the text taken out: what the empty text gave each block is
baked into tables, one row for each of the timesteps it was made for. ComfyUI's core reads and
runs it (KandinskyImageSR, since 0.50.0). Here are the file told by its header, the factor and
its timestep, and the tiles: a picture is enlarged in tiles of 1024, each enlarged by bicubic,
taken in by FLUX.1's VAE, corrected once by the transformer (`latent - t * prediction`) and given
back; the tiles overlap by a quarter and are blended by a Hanning window, as the authors'
pipeline does.

The file goes into the folder of diffusion models (its header tells it), FLUX.1's VAE (`ae`) into
the folder of VAEs. torch is imported only when a picture is enlarged.

Rewritten from kandinsky-image-sr 1.1.2 (MIT, LICENSE-kandinsky-imagesr.txt: the tiling, the
pipeline's one step and its timesteps); see SOURCES.md."""

import math
from typing import Any, Dict, List, Optional, Tuple

# The timesteps the released file has tables for, one row each.
BAKED = (0.005, 0.01, 0.015, 0.02, 0.025, 0.035, 0.05, 0.07, 0.086, 0.1, 0.118, 0.134, 0.15, 0.17, 0.18,
         0.1885, 0.207, 0.21, 0.2255, 0.244, 0.27, 0.278, 0.3, 0.312, 0.346, 0.38)
# How much the model may invent, 0 to 8, for each factor: the authors' calibrated timesteps.
CREATIVITY = {
    1: (0.005, 0.015, 0.025, 0.035, 0.05, 0.07, 0.086, 0.1, 0.118),
    2: (0.07, 0.086, 0.118, 0.134, 0.15, 0.18, 0.21, 0.27, 0.3),
    4: (0.17, 0.1885, 0.207, 0.2255, 0.244, 0.278, 0.312, 0.346, 0.38),
}
CREATIVITY_DEFAULT = 4
FACTORS = (2, 4)
TILE = 1024
OVERLAP = 0.25
# FLUX.1's VAE, as the authors scale its latents (no shift).
SCALE = 0.3611
VAE_WORDS = ("ae", "flux_vae", "flux-vae")


def is_imagesr(header):
    # type: (Dict[str, Any]) -> bool
    """Kandinsky ImageSR 2.0's transformer, by its tensors: the baked tables, no text blocks."""
    def shape(name):
        entry = header.get(name)
        return entry.get("shape") if isinstance(entry, dict) and isinstance(entry.get("shape"), list) else None

    table = shape("time_embed_table")
    rows = shape("visual_transformer_blocks.0.visual_modulation_table")
    bias = shape("visual_transformer_blocks.0.xattn_bias_table")
    return bool(table and rows and bias and len(table) == 2 and table[0] == len(BAKED) and rows[0] == len(BAKED)
                and bias[0] == len(BAKED)) and "text_embeddings.in_layer.weight" not in header


def factor_for(scale):
    # type: (float) -> int
    """The model's factor for an enlargement of `scale`: the smallest that reaches it (4 past 4;
    the rest by resizing)."""
    for factor in FACTORS:
        if float(scale) <= factor + 1e-6:
            return factor
    return FACTORS[-1]


def timestep_for(factor, creativity=CREATIVITY_DEFAULT):
    # type: (int, int) -> float
    level = max(0, min(8, int(creativity)))
    return CREATIVITY[int(factor)][level]


def positions(length, tile, stride):
    # type: (int, int, int) -> List[int]
    """Where the tiles start along one side: every `stride`, the last against the end."""
    if length <= tile:
        return [0]
    found = list(range(0, length - tile, stride))
    if found[-1] + tile < length:
        found.append(length - tile)
    return found


def window(size, top, bottom, left, right):
    """A Hanning window over a tile, flat (1) on the halves that lie on the picture's edges."""
    import torch

    ramp = 0.5 - 0.5 * torch.cos(2 * math.pi * torch.arange(size, dtype=torch.float32) / size)
    rows, columns = ramp.clone(), ramp.clone()
    if top:
        rows[:size // 2] = 1.0
    if bottom:
        rows[size // 2:] = 1.0
    if left:
        columns[:size // 2] = 1.0
    if right:
        columns[size // 2:] = 1.0
    return rows[:, None] * columns[None, :]


def enlarge(image, width, height, flow, encode, decode, factor, creativity=CREATIVITY_DEFAULT, device=None, say=None):
    """`image` (PIL) enlarged to width × height: by the model's `factor` in tiles, then resized.
    `flow(latent, t)` is the transformer's answer for a tile's latent (1, 16, h, w) and the
    timestep t; `encode` takes pixels (1, 3, H, W) in 0..1 to a latent, `decode` the reverse."""
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image

    t = timestep_for(factor, creativity)
    pixels = torch.from_numpy(np.asarray(image.convert("RGB")).astype(np.float32) / 255.0).permute(2, 0, 1)[None]
    small = TILE // factor
    stride = max(1, int(small * (1.0 - OVERLAP)))
    tall, wide = pixels.shape[-2:]
    if tall < small or wide < small:
        pixels = F.pad(pixels, (0, max(0, small - wide), 0, max(0, small - tall)), mode="replicate")
    tops = positions(pixels.shape[-2], small, stride)
    lefts = positions(pixels.shape[-1], small, stride)
    out = torch.zeros(1, 3, pixels.shape[-2] * factor, pixels.shape[-1] * factor)
    weights = torch.zeros(1, 1, out.shape[-2], out.shape[-1])
    total = len(tops) * len(lefts)
    done = 0
    for row, top in enumerate(tops):
        for column, left in enumerate(lefts):
            tile = pixels[:, :, top:top + small, left:left + small]
            tile = F.interpolate(tile, size=(TILE, TILE), mode="bicubic", align_corners=False).clamp(0.0, 1.0)
            latent = encode(tile.to(device) if device is not None else tile).float() * SCALE
            corrected = latent - t * flow(latent, t).float().to(latent.device)
            result = decode(corrected / SCALE).float().clamp(0.0, 1.0).cpu()
            mask = window(TILE, row == 0, row == len(tops) - 1, column == 0, column == len(lefts) - 1)[None, None]
            y, x = top * factor, left * factor
            out[:, :, y:y + TILE, x:x + TILE] += result * mask
            weights[:, :, y:y + TILE, x:x + TILE] += mask
            done += 1
            if say is not None:
                say(done, total)
    out = (out / weights.clamp_min(1e-6))[:, :, :tall * factor, :wide * factor]
    array = (out[0].permute(1, 2, 0).numpy() * 255.0).round().clip(0, 255).astype(np.uint8)
    larger = Image.fromarray(array)
    return larger if larger.size == (int(width), int(height)) else larger.resize((int(width), int(height)), Image.LANCZOS)


def files(names, header_of):
    # type: (List[str], Any) -> List[str]
    """Those of `names` (files of the diffusion models' folder) that are ImageSR's transformer."""
    found = []
    for name in names:
        header = header_of(name)
        if isinstance(header, dict) and is_imagesr(header):
            found.append(name)
    return sorted(found, key=str.lower)

