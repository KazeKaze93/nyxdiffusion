"""A tiled finish: a picture larger than the model's own size gone over in tiles of that size.

Each step of the sampler, the model's call is cut into overlapping tiles of the latent; the
model sees one tile at a time, at the size it was trained for, and the tiles' outputs are put
back together with weights that fall off towards each tile's edges, so no seam shows. This is
MultiDiffusion (Bar-Tal et al., 2023) with the Gaussian weights of Mixture of Diffusers
(Jimenez, 2023), written from the papers.

It goes on a clone of the model through the ModelPatcher's unet function wrapper, which both
hosts have; a wrapper that was there already is called inside it. Plain torch, nothing of a host.

Not with what places things on the whole frame's grid: regions, a region's LoRA, HyperTile,
and a reference followed by ControlNet (its picture would have to be cut into the same tiles).
"""
import math
from typing import Any, Callable, Dict, List, Optional, Tuple

TILE = 1024      # pixels: SDXL's own size
OVERLAP = 128    # pixels of each tile shared with its neighbour
FACTOR = 8       # pixels per latent cell


def starts(length, tile, overlap):
    # type: (int, int, int) -> List[int]
    """Where the tiles along one side begin, evenly spread so the last ends at the edge."""
    if length <= tile:
        return [0]
    step = max(1, tile - overlap)
    count = int(math.ceil((length - tile) / float(step))) + 1
    if count == 1:
        return [0]
    return [int(round(index * (length - tile) / float(count - 1))) for index in range(count)]


def boxes(height, width, tile, overlap):
    # type: (int, int, int, int) -> List[Tuple[int, int, int, int]]
    """(top, left, height, width) of every tile over a latent of height x width."""
    side_h, side_w = min(tile, height), min(tile, width)
    return [(top, left, side_h, side_w) for top in starts(height, side_h, overlap) for left in starts(width, side_w, overlap)]


def weights(height, width, device=None, dtype=None):
    # type: (int, int, Any, Any) -> Any
    """A tile's weights: a Gaussian bump, highest in the middle, small but never zero at the
    edges, so a place covered by one tile only still has its full value once divided."""
    import torch

    def line(size):
        midpoint = (size - 1) / 2.0
        position = torch.arange(size, dtype=torch.float32)
        variance = 0.01 * size * size
        return torch.exp(-((position - midpoint) ** 2) / (2.0 * variance)) + 1e-3

    return (line(height)[:, None] * line(width)[None, :]).to(device=device, dtype=dtype or torch.float32)


def _sliced(value, top, left, height, width, full):
    """A conditioning value cut to a tile where it is laid out like the latent (an inpainting
    model's concat), else as it is."""
    try:
        import torch
    except ImportError:
        return value
    if isinstance(value, torch.Tensor) and value.ndim >= 4 and tuple(value.shape[-2:]) == full:
        return value[..., top:top + height, left:left + width]
    return value


class Tiles(object):
    """The wrapper. tile and overlap in pixels; the latent is in cells of FACTOR pixels."""

    def __init__(self, tile=TILE, overlap=OVERLAP, on_tile=None):
        # type: (int, int, Optional[Callable[..., None]]) -> None
        """on_tile(left, top, width, height, of_width, of_height): told of each tile as the model
        goes to it, in cells of the latent."""
        self.on_tile = on_tile
        self.tile = max(FACTOR * 8, int(tile)) // FACTOR
        self.overlap = max(0, min(int(overlap), int(tile) // 2)) // FACTOR
        self.calls = {"model": 0, "tiles": 0}
        self.seen = []  # type: List[bool]  # filled at the first call: the host ran it

    def __deepcopy__(self, memo):
        # reForge's UnetPatcher.clone() deep-copies model_options, where this wrapper lives.
        return self

    def wrapper(self, previous=None):
        # type: (Optional[Callable[..., Any]]) -> Callable[..., Any]
        def call(apply_model, args):
            def through(x, timestep, **c):
                if previous is not None:
                    return previous(apply_model, {"input": x, "timestep": timestep, "c": c,
                                                  "cond_or_uncond": args.get("cond_or_uncond")})
                return apply_model(x, timestep, **c)

            return self.run(through, args["input"], args["timestep"], args.get("c") or {})
        return call

    def run(self, model, x, timestep, c):
        # type: (Callable[..., Any], Any, Any, Dict[str, Any]) -> Any
        """The model's output over the whole latent, made tile by tile."""
        import torch

        self.calls["model"] += 1
        if not self.seen:
            self.seen.append(True)
        height, width = int(x.shape[-2]), int(x.shape[-1])
        found = boxes(height, width, self.tile, self.overlap)
        if len(found) == 1:
            return model(x, timestep, **c)
        out = None
        total = torch.zeros((1, 1, height, width), device=x.device, dtype=torch.float32)
        for top, left, tile_h, tile_w in found:
            if self.on_tile is not None:
                self.on_tile(left, top, tile_w, tile_h, width, height)
            piece = x[..., top:top + tile_h, left:left + tile_w]
            given = dict((key, _sliced(value, top, left, tile_h, tile_w, (height, width))) for key, value in c.items())
            made = model(piece, timestep, **given)
            weight = weights(tile_h, tile_w, x.device)[None, None]
            if out is None:
                out = torch.zeros(tuple(made.shape[:-2]) + (height, width), device=x.device, dtype=torch.float32)
            out[..., top:top + tile_h, left:left + tile_w] += made.float() * weight
            total[:, :, top:top + tile_h, left:left + tile_w] += weight
            self.calls["tiles"] += 1
        return (out / total).to(x.dtype)

    def apply(self, patcher):
        """Put the wrapper on a ModelPatcher (a clone made for this pass), around one that was there."""
        previous = patcher.model_options.get("model_function_wrapper")
        patcher.set_model_unet_function_wrapper(self.wrapper(previous))
        return patcher


def conflict(params):
    # type: (Dict[str, Any]) -> Optional[str]
    """Why a picture cannot be finished in tiles, or None. params: what it was made with, with
    the references that go with its finish ("_references")."""
    from . import masked_lora

    given = params.get("regions") or {}
    if given:
        if any(masked_lora.split_tags(text)[1] for text in given.get("prompts") or []):
            return "Tiled Hires fix cannot go with a LoRA in a region."
        return "Tiled Hires fix cannot go with regions: they are placed on the whole frame."
    if "hypertile" in (params.get("sampling") or {}):
        return "Tiled Hires fix cannot use HyperTile, which divides attention into tiles itself."
    if params.get("_references") or params.get("_controls"):
        return "Tiled Hires fix cannot go with Keep the pose: turn one of them off."
    return None
