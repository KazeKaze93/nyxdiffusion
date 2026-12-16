"""DDColor (Apache-2.0, piddnad/DDColor): a black and white photo coloured, run with no package of
its own. A ConvNeXt reads the photo's greys at 512 × 512; a U-Net of pixel shuffles brings its
features back up; a hundred colour queries, refined by a transformer over three of those scales,
each give a colour map; a 1 × 1 convolution turns them into the a and b of Lab. The photo keeps its
own lightness at its own size: only a and b are taken from the model, enlarged to it.

The files go into the models' `colorization` folder (`Colorization` in Stability Matrix's
layout): the authors' `.pth` (read with weights_only, no code in them) or a `.safetensors` of the
same tensors. DDColor-L (ConvNeXt-L: ddcolor_modelscope, ddcolor_artistic, ddcolor_paper) and
DDColor-T (ConvNeXt-T: ddcolor_paper_tiny) are told by their tensors. torch is imported only
when a photo is coloured.

Rewritten from DDColor's ddcolor_arch.py, unet.py, convnext.py, transformer_utils.py and
position_encoding.py (Apache-2.0; the last two from Meta's DETR and Mask2Former, Apache-2.0), in
plain torch, inference only: the spectral and batch norms are folded into the convolutions'
weights when the file is read, the training's initialisations and hooks left out; see
SOURCES.md."""

import math
from typing import Any, Dict, List, Tuple

SIDE = 512
SUFFIXES = (".pth", ".pt", ".safetensors")
# The authors' order of preference, the general model first.
PREFERRED = ("modelscope", "artistic", "paper", "tiny")


def is_ddcolor(keys):
    # type: (Any) -> bool
    """A DDColor file's tensors: its encoder, its colour queries and its last convolution."""
    keys = set(keys)
    return ("encoder.arch.downsample_layers.0.0.weight" in keys and "decoder.color_decoder.query_feat.weight" in keys
            and ("refine_net.0.0.weight_orig" in keys or "refine_net.0.0.weight" in keys))


def ordered(names):
    # type: (List[str]) -> List[str]
    """The files of the colorization folder that may be DDColor's, the general model first."""
    def rank(name):
        lower = name.lower()
        if "tiny" in lower:
            return (len(PREFERRED) - 1, lower)
        for index, word in enumerate(PREFERRED):
            if word in lower:
                return (index, lower)
        return (len(PREFERRED), lower)
    return sorted((name for name in names if name.lower().endswith(SUFFIXES)), key=rank)


def folded(state):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """The tensors with each spectral norm folded into its weight: weight_orig / σ, where σ is
    u · (W v) with the u and v the file keeps (what the norm does when not training)."""
    import torch

    out = {}
    for key, value in state.items():
        if key.endswith(".weight_u") or key.endswith(".weight_v") or key.endswith("num_batches_tracked"):
            continue
        if key.endswith(".weight_orig"):
            stem = key[:-len("_orig")]
            u, v = state[stem + "_u"].float(), state[stem + "_v"].float()
            matrix = value.float().reshape(value.shape[0], -1)
            sigma = torch.dot(u, torch.mv(matrix, v))
            out[stem] = value.float() / sigma
        else:
            out[key] = value
    return out


def _classes():
    import torch
    from torch import nn
    import torch.nn.functional as F

    class ChannelNorm(nn.Module):
        """ConvNeXt's LayerNorm over the channels of an N C H W tensor."""

        def __init__(self, dim):
            super().__init__()
            self.weight = nn.Parameter(torch.ones(dim))
            self.bias = nn.Parameter(torch.zeros(dim))

        def forward(self, x):
            mean = x.mean(1, keepdim=True)
            spread = (x - mean).pow(2).mean(1, keepdim=True)
            x = (x - mean) / torch.sqrt(spread + 1e-6)
            return self.weight[:, None, None] * x + self.bias[:, None, None]

    class Block(nn.Module):
        def __init__(self, dim):
            super().__init__()
            self.dwconv = nn.Conv2d(dim, dim, kernel_size=7, padding=3, groups=dim)
            self.norm = nn.LayerNorm(dim, eps=1e-6)
            self.pwconv1 = nn.Linear(dim, 4 * dim)
            self.pwconv2 = nn.Linear(4 * dim, dim)
            self.gamma = nn.Parameter(torch.ones(dim))

        def forward(self, x):
            y = self.dwconv(x).permute(0, 2, 3, 1)
            y = self.pwconv2(F.gelu(self.pwconv1(self.norm(y))))
            return x + (self.gamma * y).permute(0, 3, 1, 2)

    class ConvNeXt(nn.Module):
        """The encoder: the four stages' outputs, each through its own norm, are the features."""

        def __init__(self, depths, dims):
            super().__init__()
            self.downsample_layers = nn.ModuleList(
                [nn.Sequential(nn.Conv2d(3, dims[0], kernel_size=4, stride=4), ChannelNorm(dims[0]))]
                + [nn.Sequential(ChannelNorm(dims[i]), nn.Conv2d(dims[i], dims[i + 1], kernel_size=2, stride=2)) for i in range(3)])
            self.stages = nn.ModuleList(nn.Sequential(*[Block(dims[i]) for _ in range(depths[i])]) for i in range(4))
            for i in range(4):
                self.add_module("norm%d" % i, ChannelNorm(dims[i]))

        def forward(self, x):
            features = []
            for i in range(4):
                x = self.stages[i](self.downsample_layers[i](x))
                features.append(getattr(self, "norm%d" % i)(x))
            return features

    class Shuffle(nn.Module):
        """A 1 × 1 convolution, ReLU, a pixel shuffle and the 2 × 2 blur that hides its
        checkerboard; `bn`: a batch norm after the convolution."""

        def __init__(self, ni, nf, scale, bn):
            super().__init__()
            layers = [nn.Conv2d(ni, nf * scale * scale, 1, bias=not bn)]
            if bn:
                layers.append(nn.BatchNorm2d(nf * scale * scale))
            self.conv = nn.Sequential(*layers)
            self.scale = scale

        def forward(self, x):
            x = F.pixel_shuffle(F.relu(self.conv(x)), self.scale)
            return F.avg_pool2d(F.pad(x, (1, 0, 1, 0), mode="replicate"), 2, stride=1)

    class UpBlock(nn.Module):
        def __init__(self, up_in, skip_in, out):
            super().__init__()
            self.shuf = Shuffle(up_in, out, 2, True)
            self.bn = nn.BatchNorm2d(skip_in)
            self.conv = nn.Sequential(nn.Conv2d(out + skip_in, out, 3, padding=1, bias=False), nn.ReLU(), nn.BatchNorm2d(out))

        def forward(self, x, skip):
            return self.conv(F.relu(torch.cat([self.shuf(x), self.bn(skip)], dim=1)))

    def sine_positions(x):
        """DETR's sine positions, normalised, 128 for y then 128 for x: N C H W."""
        n, _, h, w = x.shape
        feats = 128
        y_embed = torch.arange(1, h + 1, dtype=torch.float32, device=x.device)[:, None].expand(h, w)
        x_embed = torch.arange(1, w + 1, dtype=torch.float32, device=x.device)[None, :].expand(h, w)
        y_embed = y_embed / (h + 1e-6) * 2 * math.pi
        x_embed = x_embed / (w + 1e-6) * 2 * math.pi
        dim_t = torch.arange(feats, dtype=torch.float32, device=x.device)
        dim_t = 10000 ** (2 * torch.div(dim_t, 2, rounding_mode="floor") / feats)
        pos_x = x_embed[:, :, None] / dim_t
        pos_y = y_embed[:, :, None] / dim_t
        pos_x = torch.stack((pos_x[:, :, 0::2].sin(), pos_x[:, :, 1::2].cos()), dim=3).flatten(2)
        pos_y = torch.stack((pos_y[:, :, 0::2].sin(), pos_y[:, :, 1::2].cos()), dim=3).flatten(2)
        return torch.cat((pos_y, pos_x), dim=2).permute(2, 0, 1)[None].expand(n, -1, -1, -1).to(x.dtype)

    class Attention(nn.Module):
        """Attention (its module named as the file names it), added to `kept` and normed after."""

        def __init__(self, inner):
            super().__init__()
            setattr(self, inner, nn.MultiheadAttention(256, 8))
            self.inner = inner
            self.norm = nn.LayerNorm(256)

        def forward(self, query, key, value, kept):
            return self.norm(kept + getattr(self, self.inner)(query, key, value, need_weights=False)[0])

    class FFN(nn.Module):
        def __init__(self):
            super().__init__()
            self.linear1 = nn.Linear(256, 2048)
            self.linear2 = nn.Linear(2048, 256)
            self.norm = nn.LayerNorm(256)

        def forward(self, x):
            return self.norm(x + self.linear2(F.relu(self.linear1(x))))

    class MLP(nn.Module):
        def __init__(self):
            super().__init__()
            self.layers = nn.ModuleList(nn.Linear(256, 256) for _ in range(3))

        def forward(self, x):
            for index, layer in enumerate(self.layers):
                x = layer(x) if index == 2 else F.relu(layer(x))
            return x

    class ColourDecoder(nn.Module):
        def __init__(self, queries, layers=9, scales=3):
            super().__init__()
            self.transformer_self_attention_layers = nn.ModuleList(Attention("self_attn") for _ in range(layers))
            self.transformer_cross_attention_layers = nn.ModuleList(Attention("multihead_attn") for _ in range(layers))
            self.transformer_ffn_layers = nn.ModuleList(FFN() for _ in range(layers))
            self.decoder_norm = nn.LayerNorm(256)
            self.query_feat = nn.Embedding(queries, 256)
            self.query_embed = nn.Embedding(queries, 256)
            self.level_embed = nn.Embedding(scales, 256)
            self.input_proj = nn.ModuleList(nn.Conv2d(c, 256, 1) for c in (512, 512, 256))
            self.color_embed = MLP()
            self.scales = scales

        def forward(self, scales, picture):
            sources, places = [], []
            for i in range(self.scales):
                places.append(sine_positions(scales[i]).flatten(2).permute(2, 0, 1))
                sources.append((self.input_proj[i](scales[i]).flatten(2) + self.level_embed.weight[i][None, :, None]).permute(2, 0, 1))
            n = sources[0].shape[1]
            query_place = self.query_embed.weight.unsqueeze(1).repeat(1, n, 1)
            out = self.query_feat.weight.unsqueeze(1).repeat(1, n, 1)
            for i in range(len(self.transformer_ffn_layers)):
                level = i % self.scales
                out = self.transformer_cross_attention_layers[i](out + query_place, sources[level] + places[level], sources[level], out)
                out = self.transformer_self_attention_layers[i](out + query_place, out + query_place, out, out)
                out = self.transformer_ffn_layers[i](out)
            colours = self.color_embed(self.decoder_norm(out).transpose(0, 1))
            return torch.einsum("bqc,bchw->bqhw", colours, picture)

    class Decoder(nn.Module):
        def __init__(self, dims, queries):
            super().__init__()
            self.layers = nn.ModuleList([UpBlock(dims[3], dims[2], 512), UpBlock(512, dims[1], 512), UpBlock(512, dims[0], 256)])
            self.last_shuf = Shuffle(256, 256, 4, False)
            self.color_decoder = ColourDecoder(queries)

        def forward(self, features):
            out0 = self.layers[0](features[3], features[2])
            out1 = self.layers[1](out0, features[1])
            out2 = self.layers[2](out1, features[0])
            return self.color_decoder([out0, out1, out2], self.last_shuf(out2))

    class Encoder(nn.Module):
        def __init__(self, depths, dims):
            super().__init__()
            self.arch = ConvNeXt(depths, dims)

    class DDColor(nn.Module):
        def __init__(self, depths, dims, queries):
            super().__init__()
            self.encoder = Encoder(depths, dims)
            self.decoder = Decoder(dims, queries)
            self.refine_net = nn.Sequential(nn.Sequential(nn.Conv2d(queries + 3, 2, 1)))
            self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1))
            self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

        def forward(self, x):
            x = (x - self.mean) / self.std
            features = self.encoder.arch(x)
            return self.refine_net(torch.cat([self.decoder(features), x], dim=1))

    return DDColor


def shape_of(state):
    # type: (Dict[str, Any]) -> Tuple[List[int], List[int], int]
    """(depths, dims, queries) of a DDColor file: ConvNeXt-L or -T by the stem's width and the
    third stage's length."""
    dims = [int(state["encoder.arch.downsample_layers.0.0.weight"].shape[0])]
    dims += [int(state["encoder.arch.downsample_layers.%d.1.weight" % i].shape[0]) for i in (1, 2, 3)]
    depths = []
    for stage in range(4):
        count = 0
        while "encoder.arch.stages.%d.%d.gamma" % (stage, count) in state:
            count += 1
        depths.append(count)
    return depths, dims, int(state["decoder.color_decoder.query_feat.weight"].shape[0])


def build(state):
    # type: (Dict[str, Any]) -> Any
    """The model of a DDColor file's tensors (the authors' {"params": ...} or bare), in eval."""
    if isinstance(state, dict) and "params" in state and isinstance(state["params"], dict):
        state = state["params"]
    if not is_ddcolor(state.keys()):
        raise ValueError("This file is not a DDColor model.")
    depths, dims, queries = shape_of(state)
    model = _classes()(depths, dims, queries)
    weights = folded(state)
    weights = {key: value for key, value in weights.items() if not key.startswith("encoder.arch.head_cls.") and key != "encoder.arch.norm.weight" and key != "encoder.arch.norm.bias"}
    model.load_state_dict(weights, strict=True)
    return model.eval()


# sRGB and CIE Lab with D65, as OpenCV converts float pictures (the authors' pipeline).
_WHITE = (0.950456, 1.0, 1.088754)


def lab_of(rgb):
    """N 3 H W sRGB in 0..1 → N 3 H W Lab (L 0..100)."""
    import torch

    linear = torch.where(rgb > 0.04045, ((rgb + 0.055) / 1.055) ** 2.4, rgb / 12.92)
    r, g, b = linear[:, 0], linear[:, 1], linear[:, 2]
    x = (0.412453 * r + 0.357580 * g + 0.180423 * b) / _WHITE[0]
    y = (0.212671 * r + 0.715160 * g + 0.072169 * b) / _WHITE[1]
    z = (0.019334 * r + 0.119193 * g + 0.950227 * b) / _WHITE[2]

    def f(t):
        return torch.where(t > 0.008856, t.clamp(min=1e-12) ** (1.0 / 3.0), 7.787 * t + 16.0 / 116.0)

    fx, fy, fz = f(x), f(y), f(z)
    light = torch.where(y > 0.008856, 116.0 * fy - 16.0, 903.3 * y)
    return torch.stack((light, 500.0 * (fx - fy), 200.0 * (fy - fz)), dim=1)


def rgb_of(lab):
    """N 3 H W Lab → N 3 H W sRGB in 0..1 (clipped)."""
    import torch

    light, a, b = lab[:, 0], lab[:, 1], lab[:, 2]
    fy = (light + 16.0) / 116.0
    fx, fz = fy + a / 500.0, fy - b / 200.0

    def g(t):
        return torch.where(t > 0.206893, t ** 3, (t - 16.0 / 116.0) / 7.787)

    y = torch.where(light > 7.9996, fy ** 3, light / 903.3)
    x, z = g(fx) * _WHITE[0], g(fz) * _WHITE[2]
    r = 3.240479 * x - 1.537150 * y - 0.498535 * z
    gr = -0.969256 * x + 1.875992 * y + 0.041556 * z
    bl = 0.055648 * x - 0.204043 * y + 1.057311 * z
    linear = torch.stack((r, gr, bl), dim=1).clamp(0.0, 1.0)
    return torch.where(linear > 0.0031308, 1.055 * linear ** (1.0 / 2.4) - 0.055, 12.92 * linear).clamp(0.0, 1.0)


def coloured(rgb, model, device=None, dtype=None):
    """N 3 H W sRGB in 0..1 coloured by `model`: the photo's own lightness, the model's a and b
    worked out at SIDE × SIDE and enlarged to it (bilinear: the authors' nearest leaves steps on
    the edges of large photos)."""
    import torch
    import torch.nn.functional as F

    with torch.inference_mode():
        lab = lab_of(rgb.float())
        small = F.interpolate(rgb.float(), size=(SIDE, SIDE), mode="bilinear", align_corners=False, antialias=True)
        grey = lab_of(small)
        grey[:, 1:] = 0.0
        shown = rgb_of(grey)
        if device is not None:
            shown = shown.to(device)
        if dtype is not None:
            shown = shown.to(dtype)
        ab = model(shown).float().cpu()
        ab = F.interpolate(ab, size=rgb.shape[-2:], mode="bilinear", align_corners=False)
        return rgb_of(torch.cat((lab[:, :1], ab), dim=1))
