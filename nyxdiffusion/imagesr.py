"""Kandinsky ImageSR 2.0: a one-step upscaler (MIT, kandinskylab/Kandinsky-ImageSR-2.0), run with
no package of its own. Its transformer is Kandinsky 5's, with the text taken out: what the empty
text gave each block is baked into tables, one row for each of the timesteps it was made for.
A picture is enlarged in tiles of 1024: each tile of the picture is enlarged by bicubic, taken in
by FLUX.1's VAE, corrected once by the transformer (`latent - t * prediction`) and given back; the
tiles overlap by a quarter and are blended by a Hanning window, as the authors' pipeline does.

The file goes into the folder of diffusion models (its header tells it), FLUX.1's VAE (`ae`) into
the folder of VAEs. torch is imported only when a picture is enlarged.

Rewritten from kandinsky-image-sr 1.1.2 (MIT, LICENSE-kandinsky-imagesr.txt: the baked block, the
tiling, the pipeline's one step and its timesteps) and from diffusers' transformer_kandinsky.py
(Apache-2.0: the attention, rotary positions, embeddings and out layer of Kandinsky 5), in plain
torch, so that neither package is needed; see SOURCES.md."""

import math
from typing import Any, Dict, List, Optional, Tuple

# The timesteps the released file has tables for, in the order of its rows.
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


def _model_class():
    import torch
    import torch.nn.functional as F
    from torch import nn

    def rms(x, weight):
        x = x.float()
        return x * torch.rsqrt(x.pow(2).mean(-1, keepdim=True) + torch.finfo(torch.float32).eps) * weight.float()

    def rotate(x, rope):
        pairs = x.reshape(*x.shape[:-1], -1, 1, 2).float()
        return (rope * pairs).sum(dim=-1).reshape(*x.shape).to(torch.bfloat16)

    class Attention(nn.Module):
        def __init__(self, width, head):
            super().__init__()
            self.heads = width // head
            self.to_query = nn.Linear(width, width)
            self.to_key = nn.Linear(width, width)
            self.to_value = nn.Linear(width, width)
            self.query_norm = nn.RMSNorm(head)
            self.key_norm = nn.RMSNorm(head)
            self.out_layer = nn.Linear(width, width)

        def forward(self, x, rope):
            shape = x.shape[:-1]
            query = self.to_query(x).reshape(*shape, self.heads, -1)
            key = self.to_key(x).reshape(*shape, self.heads, -1)
            value = self.to_value(x).reshape(*shape, self.heads, -1)
            query = rotate(rms(query, self.query_norm.weight).type_as(query), rope).type_as(query)
            key = rotate(rms(key, self.key_norm.weight).type_as(key), rope).type_as(key)
            out = F.scaled_dot_product_attention(query.transpose(1, 2), key.transpose(1, 2), value.transpose(1, 2)).transpose(1, 2)
            return self.out_layer(out.flatten(-2, -1))

    class FeedForward(nn.Module):
        def __init__(self, width, inner):
            super().__init__()
            self.in_layer = nn.Linear(width, inner, bias=False)
            self.activation = nn.GELU()
            self.out_layer = nn.Linear(inner, width, bias=False)

        def forward(self, x):
            return self.out_layer(self.activation(self.in_layer(x)))

    def modulated(x, shift, scale):
        return (F.layer_norm(x.float(), x.shape[-1:]) * (scale.float() + 1.0) + shift.float()).type_as(x)

    class Block(nn.Module):
        def __init__(self, width, inner, head):
            super().__init__()
            self.self_attention = Attention(width, head)
            self.feed_forward = FeedForward(width, inner)
            self.register_buffer("visual_modulation_table", torch.zeros(len(BAKED), 6 * width, dtype=torch.bfloat16))
            self.register_buffer("xattn_bias_table", torch.zeros(len(BAKED), width))

        def forward(self, x, rope, row):
            modulation = self.visual_modulation_table.index_select(0, row).unsqueeze(1)
            attention, forward = modulation.chunk(2, dim=-1)
            shift, scale, gate = attention.chunk(3, dim=-1)
            out = self.self_attention(modulated(x, shift, scale), rope)
            x = (x.float() + gate.float() * out.float()).type_as(x)
            x = (x.float() + self.xattn_bias_table.index_select(0, row).unsqueeze(1)).type_as(x)
            shift, scale, gate = forward.chunk(3, dim=-1)
            out = self.feed_forward(modulated(x, shift, scale))
            return (x.float() + gate.float() * out.float()).type_as(x)

    class Modulation(nn.Module):
        def __init__(self, time, width, count):
            super().__init__()
            self.activation = nn.SiLU()
            self.out_layer = nn.Linear(time, count * width)

        def forward(self, x):
            return self.out_layer(self.activation(x))

    class OutLayer(nn.Module):
        def __init__(self, width, time, channels, patch):
            super().__init__()
            self.patch = patch
            self.modulation = Modulation(time, width, 2)
            self.out_layer = nn.Linear(width, math.prod(patch) * channels)

        def forward(self, x, time):
            shift, scale = torch.chunk(self.modulation(time).unsqueeze(1), 2, dim=-1)
            x = (F.layer_norm(x.float(), x.shape[-1:]) * (scale.float()[:, None, None] + 1.0) + shift.float()[:, None, None]).type_as(x)
            x = self.out_layer(x)
            batch, frames, height, width, _ = x.shape
            pt, ph, pw = self.patch
            x = x.view(batch, frames, height, width, -1, pt, ph, pw).permute(0, 1, 5, 2, 6, 3, 7, 4)
            return x.flatten(1, 2).flatten(2, 3).flatten(3, 4)

    class Embeddings(nn.Module):
        def __init__(self, channels, width, patch):
            super().__init__()
            self.patch = patch
            self.in_layer = nn.Linear(math.prod(patch) * channels, width)

        def forward(self, x):
            batch, frames, height, width, channels = x.shape
            pt, ph, pw = self.patch
            x = x.view(batch, frames // pt, pt, height // ph, ph, width // pw, pw, channels)
            return self.in_layer(x.permute(0, 1, 3, 5, 2, 4, 6, 7).flatten(4, 7))

    class ImageSR(nn.Module):
        """The baked transformer: `forward(latent, row)` takes a tile's latent channels last,
        (1, 1, H, W, 16), and the row of the timestep in BAKED; it gives the flow, the same shape."""

        def __init__(self, width=2560, inner=10240, head=128, blocks=50, time=512, channels=16, patch=(1, 2, 2)):
            super().__init__()
            self.patch = patch
            self.axes = (head // 4, 3 * head // 8, head - head // 4 - 3 * head // 8)
            self.visual_embeddings = Embeddings(channels, width, patch)
            self.visual_transformer_blocks = nn.ModuleList([Block(width, inner, head) for _ in range(blocks)])
            self.out_layer = OutLayer(width, time, channels, patch)
            self.register_buffer("time_embed_table", torch.zeros(len(BAKED), time))

        def rope(self, shape, device):
            batch, frames, height, width = shape
            parts = []
            for axis, (size, count) in enumerate(zip(self.axes, (frames, height, width))):
                freqs = torch.exp(-math.log(10000.0) * torch.arange(size // 2, dtype=torch.float32, device=device) / (size // 2))
                args = torch.outer(torch.arange(count, dtype=torch.float32, device=device), freqs)
                view = [1, 1, 1, 1, -1]
                view[axis + 1] = count
                repeat = [batch, frames, height, width, 1]
                repeat[axis + 1] = 1
                parts.append(args.view(*view).repeat(*repeat))
            args = torch.cat(parts, dim=-1)
            rope = torch.stack([torch.cos(args), -torch.sin(args), torch.sin(args), torch.cos(args)], dim=-1)
            return rope.view(*rope.shape[:-1], 2, 2).unsqueeze(-4)

        def forward(self, latent, row):
            time = self.time_embed_table.index_select(0, row)
            x = self.visual_embeddings(latent)
            shape = x.shape[:-1]
            rope = self.rope(shape, x.device).flatten(1, 3)
            x = x.flatten(1, 3)
            for block in self.visual_transformer_blocks:
                x = block(x, rope, row)
            return self.out_layer(x.reshape(*shape, x.shape[-1]), time)

    return ImageSR


def build(state):
    """The transformer of a state dict (its sizes read from it), the weights in place, on the CPU."""
    import torch

    blocks = len({key.split(".")[1] for key in state if key.startswith("visual_transformer_blocks.")})
    width, packed = state["visual_embeddings.in_layer.weight"].shape
    inner = state["visual_transformer_blocks.0.feed_forward.in_layer.weight"].shape[0]
    head = state["visual_transformer_blocks.0.self_attention.query_norm.weight"].shape[0]
    time = state["time_embed_table"].shape[1]
    channels = state["out_layer.out_layer.weight"].shape[0] // 4
    if packed != channels * 4:
        raise RuntimeError("This is not a Kandinsky ImageSR 2.0 file NyxDiffusion can read.")
    with torch.device("meta"):
        model = _model_class()(width=width, inner=inner, head=head, blocks=blocks, time=time, channels=channels)
    model.load_state_dict(state, strict=True, assign=True)
    return model.eval()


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


def row_of(t):
    # type: (float) -> int
    for index, value in enumerate(BAKED):
        if abs(value - float(t)) <= 1e-6:
            return index
    raise ValueError("Kandinsky ImageSR 2.0 has no table for the timestep %s." % t)


def files(names, header_of):
    # type: (List[str], Any) -> List[str]
    """Those of `names` (files of the diffusion models' folder) that are ImageSR's transformer."""
    found = []
    for name in names:
        header = header_of(name)
        if isinstance(header, dict) and is_imagesr(header):
            found.append(name)
    return sorted(found, key=str.lower)

