"""Pictures made with a transparent background from the start: LayerDiffuse (Lvmin Zhang and
Maneesh Agrawala, "Transparent Image Layer Diffusion using Latent Transparency") on SDXL.

Two files of LayerDiffusion/layerdiffusion-v1, kept where the user puts them (a "layer_model"
folder of ComfyUI, or "LayerModel" / "layer_model" beside the models): nothing is downloaded.

- layer_xl_transparent_attn.safetensors: patches of the checkpoint's attention, put on the
  model as ComfyUI puts a LoRA on, so its latent carries the transparency;
- vae_transparent_decoder.safetensors: reads the alpha back from the picture and its latent.

The decoder is the UNet1024 of huchenlei/ComfyUI-layerdiffuse (Apache-2.0), written here in
plain torch with the same names of its weights, so diffusers is not needed. See SOURCES.md."""
import os
from typing import Any, Dict, List, Optional, Sequence, Tuple

ATTN = "layer_xl_transparent_attn.safetensors"
DECODER = "vae_transparent_decoder.safetensors"
FOLDERS = ("LayerModel", "layer_model")


def folders_of(model_folders, comfy_folders=()):
    # type: (Any, Sequence[str]) -> List[str]
    """Where the files may be: ComfyUI's own layer_model folders, then "LayerModel" and
    "layer_model" beside each of the host's model folders, by their real path."""
    found = []  # type: List[str]
    for folder in list(comfy_folders or []):
        if folder not in found:
            found.append(folder)
    for paths in (model_folders or {}).values():
        for path in paths or []:
            for name in FOLDERS:
                beside = os.path.join(os.path.dirname(os.path.realpath(path)), name)
                if not any(os.path.normcase(beside) == os.path.normcase(one) for one in found):
                    found.append(beside)
    return found


def find(folders):
    # type: (Sequence[str]) -> Optional[Tuple[str, str]]
    """(attention patches, decoder) when both are in one of these folders, else None."""
    for folder in folders:
        attn, decoder = os.path.join(folder, ATTN), os.path.join(folder, DECODER)
        if os.path.isfile(attn) and os.path.isfile(decoder):
            return attn, decoder
    return None


def patches(state):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """The attention file as ComfyUI's ModelPatcher.add_patches takes it: its keys are
    "<model key>::<patch type>::<index>"."""
    grouped = {}  # type: Dict[str, Dict[str, List[Any]]]
    for key, weight in state.items():
        model_key, kind, index = key.split("::")
        grouped.setdefault(model_key, {}).setdefault(kind, [None] * 16)[int(index)] = weight
    flat = {}  # type: Dict[str, Any]
    for model_key, kinds in grouped.items():
        for kind, weights in kinds.items():
            # A whole new weight ("diff") may be larger than the model's: ComfyUI pads it.
            flat[model_key] = ("diff", [weights[0], {"pad_weight": True}]) if kind == "diff" else (kind, weights)
    return flat


def _modules():
    """The decoder's torch modules, made when first needed (torch is the host's)."""
    import torch
    import torch.nn.functional as F
    from torch import nn

    class Resnet(nn.Module):
        def __init__(self, inner, outer, groups, eps):
            super().__init__()
            self.norm1 = nn.GroupNorm(groups, inner, eps=eps)
            self.conv1 = nn.Conv2d(inner, outer, 3, padding=1)
            self.norm2 = nn.GroupNorm(groups, outer, eps=eps)
            self.conv2 = nn.Conv2d(outer, outer, 3, padding=1)
            self.conv_shortcut = nn.Conv2d(inner, outer, 1) if inner != outer else None

        def forward(self, x):
            h = self.conv1(F.silu(self.norm1(x)))
            h = self.conv2(F.silu(self.norm2(h)))
            return (self.conv_shortcut(x) if self.conv_shortcut is not None else x) + h

    class Attention(nn.Module):
        def __init__(self, channels, head, groups, eps):
            super().__init__()
            self.heads = channels // head
            self.group_norm = nn.GroupNorm(groups, channels, eps=eps)
            self.to_q = nn.Linear(channels, channels)
            self.to_k = nn.Linear(channels, channels)
            self.to_v = nn.Linear(channels, channels)
            self.to_out = nn.ModuleList([nn.Linear(channels, channels)])

        def forward(self, x):
            b, c, h, w = x.shape
            y = self.group_norm(x).reshape(b, c, h * w).transpose(1, 2)

            def split(t):
                return t.reshape(b, h * w, self.heads, c // self.heads).transpose(1, 2)

            out = F.scaled_dot_product_attention(split(self.to_q(y)), split(self.to_k(y)), split(self.to_v(y)))
            out = self.to_out[0](out.transpose(1, 2).reshape(b, h * w, c))
            return out.transpose(1, 2).reshape(b, c, h, w) + x

    class Down(nn.Module):
        def __init__(self, inner, outer, layers, attention, downsample, groups, eps, head):
            super().__init__()
            self.resnets = nn.ModuleList([Resnet(inner if i == 0 else outer, outer, groups, eps) for i in range(layers)])
            self.attentions = nn.ModuleList([Attention(outer, head, groups, eps) for _ in range(layers)]) if attention else None
            self.downsamplers = nn.ModuleList([_Conv(outer, 2)]) if downsample else None

        def forward(self, x):
            states = ()
            for i, resnet in enumerate(self.resnets):
                x = resnet(x)
                if self.attentions is not None:
                    x = self.attentions[i](x)
                states += (x,)
            if self.downsamplers is not None:
                x = self.downsamplers[0](x)
                states += (x,)
            return x, states

    class Up(nn.Module):
        def __init__(self, inner, outer, before, layers, attention, upsample, groups, eps, head):
            super().__init__()
            self.resnets = nn.ModuleList([
                Resnet((before if i == 0 else outer) + (inner if i == layers - 1 else outer), outer, groups, eps) for i in range(layers)])
            self.attentions = nn.ModuleList([Attention(outer, head, groups, eps) for _ in range(layers)]) if attention else None
            self.upsamplers = nn.ModuleList([_Conv(outer, 1)]) if upsample else None

        def forward(self, x, skips):
            for i, resnet in enumerate(self.resnets):
                x = resnet(torch.cat([x, skips[-1]], dim=1))
                skips = skips[:-1]
                if self.attentions is not None:
                    x = self.attentions[i](x)
            if self.upsamplers is not None:
                x = self.upsamplers[0](F.interpolate(x, scale_factor=2.0, mode="nearest"))
            return x

    class _Conv(nn.Module):
        def __init__(self, channels, stride):
            super().__init__()
            self.conv = nn.Conv2d(channels, channels, 3, stride=stride, padding=1)

        def forward(self, x):
            return self.conv(x)

    class Mid(nn.Module):
        def __init__(self, channels, groups, eps, head):
            super().__init__()
            self.resnets = nn.ModuleList([Resnet(channels, channels, groups, eps), Resnet(channels, channels, groups, eps)])
            self.attentions = nn.ModuleList([Attention(channels, head, groups, eps)])

        def forward(self, x):
            return self.resnets[1](self.attentions[0](self.resnets[0](x)))

    class UNet1024(nn.Module):
        """1024 x 1024 x 3 to 16 x 16 x 512 and back, with the latent added at the fourth level."""

        def __init__(self, inner=3, outer=4, channels=(32, 32, 64, 128, 256, 512, 512), layers=2, groups=4, eps=1e-5, head=8):
            super().__init__()
            self.conv_in = nn.Conv2d(inner, channels[0], 3, padding=1)
            self.latent_conv_in = nn.Conv2d(4, channels[2], 1)
            self.down_blocks = nn.ModuleList()
            previous = channels[0]
            for i, width in enumerate(channels):
                self.down_blocks.append(Down(previous, width, layers, i >= 4, i < len(channels) - 1, groups, eps, head))
                previous = width
            self.mid_block = Mid(channels[-1], groups, eps, head)
            self.up_blocks = nn.ModuleList()
            backwards = list(reversed(channels))
            previous = backwards[0]
            for i, width in enumerate(backwards):
                inner_width = backwards[min(i + 1, len(channels) - 1)]
                self.up_blocks.append(Up(inner_width, width, previous, layers + 1, i < 3, i < len(channels) - 1, groups, eps, head))
                previous = width
            self.conv_norm_out = nn.GroupNorm(groups, channels[0], eps=eps)
            self.conv_out = nn.Conv2d(channels[0], outer, 3, padding=1)

        def forward(self, x, latent):
            from_latent = self.latent_conv_in(latent)
            x = self.conv_in(x)
            skips = (x,)
            for i, block in enumerate(self.down_blocks):
                if i == 3:
                    x = x + from_latent
                x, states = block(x)
                skips += states
            x = self.mid_block(x)
            for block in self.up_blocks:
                count = len(block.resnets)
                x = block(x, skips[-count:])
                skips = skips[:-count]
            return self.conv_out(F.silu(self.conv_norm_out(x)))

    return UNet1024


class Decoder(object):
    """The transparent VAE decoder: the alpha of a picture, read from its pixels and its latent."""

    def __init__(self, state, device, dtype):
        # type: (Dict[str, Any], Any, Any) -> None
        model = _modules()()
        model.load_state_dict(state, strict=True)
        self.model = model.to(device=device, dtype=dtype).eval()
        self.device, self.dtype = device, dtype

    def read(self, pixels, latent):
        # type: (Any, Any) -> Any
        """pixels: B x 3 x H x W, 0..1, H and W multiples of 64; latent: B x 4 x H/8 x W/8.
        B x 4 x H x W, 0..1, on the CPU: the alpha first, then the colours of what is not
        transparent. The median of eight turned and flipped readings, as the original does it,
        which takes the decoder's small slips away."""
        import torch

        pixels = pixels.to(self.device, self.dtype)
        latent = latent.to(self.device, self.dtype)
        found = []
        with torch.no_grad():
            for flip in (False, True):
                for turn in range(4):
                    p, l = (torch.flip(pixels, dims=(3,)), torch.flip(latent, dims=(3,))) if flip else (pixels, latent)
                    p, l = torch.rot90(p, k=turn, dims=(2, 3)), torch.rot90(l, k=turn, dims=(2, 3))
                    y = torch.rot90(self.model(p, l).clip(0, 1), k=-turn, dims=(2, 3))
                    found.append(torch.flip(y, dims=(3,)) if flip else y)
            median = torch.median(torch.stack(found, dim=0).float().cpu(), dim=0).values
        return median
