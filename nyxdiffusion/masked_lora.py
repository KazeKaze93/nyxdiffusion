"""A LoRA for one region only: the LoRA's difference is added inside that region's mask and
nowhere else, in the same pass as the regions themselves (nyxdiffusion.regions).

A LoRA is loaded by the host's own loader (load_lora with the host's key maps: comfy on
ComfyUI and on reForge since it took in ComfyUI 0.47, ldm_patched on the older reForge), which gives for each weight of the model a patch. Nothing
is merged into the model's weights: while the model runs, forward hooks on the layers the LoRA
touches add each region's difference, times that region's mask at the layer's size:

- a convolution: the mask at the size of its output;
- a linear layer over image tokens: the mask at the layer's grid of tokens;
- the key and value of a cross-attention (attn2.to_k, attn2.to_v), whose input is the joined
  context of the regions: only the tokens of that region's own words;
- a linear layer without tokens (the time and class embeddings): left alone, as it acts on the
  whole frame at once.

The hooks live for one call of the model only, as the layers belong to the host's model too.
The words of a region are encoded with its LoRA on the text encoder in the same way, unmasked,
for that region's encoding only.

Plain torch, nothing of a host: made and tested on its own (tests/test_masked_lora.py).
"""
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from . import regions as regions_core

TAG = re.compile(r"<lora:([^:>]+)(?::([^:>]*))?(?::[^>]*)?>", re.IGNORECASE)
# Layers of a UNet that act on the frame as a whole, not on its places.
WHOLE_FRAME = ("time_embed", "label_emb", "emb_layers")
CONTEXT = (".attn2.to_k", ".attn2.to_v")


def split_tags(text):
    # type: (str) -> Tuple[str, List[Tuple[str, float]]]
    """Words with their <lora:NAME:WEIGHT> tags taken out, and the tags as (name, weight). A tag
    with no weight, or one that is no number, counts as 1."""
    found = []  # type: List[Tuple[str, float]]

    def take(match):
        name = match.group(1).strip()
        try:
            weight = float(match.group(2)) if match.group(2) not in (None, "") else 1.0
        except ValueError:
            weight = 1.0
        if name:
            found.append((name, weight))
        return ""

    words = TAG.sub(take, text or "")
    words = re.sub(r"\s*,\s*(,\s*)+", ", ", words).strip().strip(",").strip()
    return words, found


def module_at(root, path):
    # type: (Any, str) -> Any
    """The module of a model at a dotted path ("diffusion_model.input_blocks.4.1.proj_in")."""
    found = root
    for part in path.split("."):
        found = getattr(found, part)
    return found


class Delta(object):
    """One layer's LoRA difference, as low rank (down, up, scale) or as a whole weight."""

    def __init__(self, down=None, up=None, scale=1.0, full=None):
        # type: (Any, Any, float, Any) -> None
        self.down, self.up, self.scale, self.full = down, up, float(scale), full
        self._on = {}  # type: Dict[Tuple[str, str], Tuple[Any, Any, Any]]

    def _tensors(self, device, dtype):
        key = (str(device), str(dtype))
        if key not in self._on:
            move = (lambda t: None if t is None else t.to(device=device, dtype=dtype))
            self._on[key] = (move(self.down), move(self.up), move(self.full))
        return self._on[key]

    def __call__(self, module, x):
        """What the LoRA adds to the layer's output for the input x."""
        import torch
        import torch.nn.functional as F

        down, up, full = self._tensors(x.device, x.dtype)
        if isinstance(module, torch.nn.Conv2d):
            how = dict(stride=module.stride, padding=module.padding, dilation=module.dilation)
            if full is not None:
                return F.conv2d(x, full.reshape(module.weight.shape) if full.ndim != 4 else full, None, groups=module.groups, **how)
            if down.ndim == 2:
                down = down[:, :, None, None]
            if up.ndim == 2:
                up = up[:, :, None, None]
            return F.conv2d(F.conv2d(x, down, None, **how), up) * self.scale
        if full is not None:
            return F.linear(x, full)
        return F.linear(F.linear(x, down.flatten(1)), up.flatten(1)) * self.scale


class Several(object):
    """The differences of several LoRAs on one layer, added up."""

    def __init__(self, parts):
        # type: (List[Any]) -> None
        self.parts = list(parts)

    def __call__(self, module, x):
        made = None
        for part in self.parts:
            one = part(module, x)
            made = one if made is None else made + one
        return made


def merged(found):
    # type: (Sequence[Dict[str, Any]]) -> Dict[str, Any]
    """The differences of several LoRAs (each from deltas()) as one {module path: difference}."""
    joined = {}  # type: Dict[str, List[Any]]
    for one in found:
        for path, delta in one.items():
            joined.setdefault(path, []).append(delta)
    return dict((path, parts[0] if len(parts) == 1 else Several(parts)) for path, parts in joined.items())


def _adapter_parts(patch):
    """(up, down, alpha, mid, dora_scale, reshape) of a plain LoRA patch, or None."""
    weights = getattr(patch, "weights", None)
    if type(patch).__name__ == "LoRAAdapter" and isinstance(weights, (tuple, list)) and len(weights) >= 5:
        parts = list(weights) + [None] * (6 - len(weights))
        return tuple(parts[:6])
    if isinstance(patch, tuple) and len(patch) == 2 and patch[0] == "lora":
        parts = list(patch[1]) + [None] * (6 - len(patch[1]))
        return tuple(parts[:6])
    return None


def deltas(patches, strength, weight_of=None):
    # type: (Dict[Any, Any], float, Optional[Callable[[str], Any]]) -> Tuple[Dict[str, Delta], List[str]]
    """The differences of a loaded LoRA ({model key: patch}, as the host's load_lora gives it)
    at a strength, by the module's path (the key without ".weight"), and the keys left out.

    A plain LoRA stays low rank. Any other kind (LoHa, LoKr, DoRA, a LoRA with a middle) is
    made into a whole difference by the patch itself: weight_of(key) gives the model's weight
    for it, and only the layers such a LoRA touches are made."""
    import torch

    found = {}  # type: Dict[str, Delta]
    left = []  # type: List[str]
    for key, patch in patches.items():
        if not isinstance(key, str) or not key.endswith(".weight"):
            left.append(str(key))
            continue
        path = key[:-len(".weight")]
        if any(part in path for part in WHOLE_FRAME):
            left.append(key)
            continue
        parts = _adapter_parts(patch)
        if parts is not None and parts[3] is None and parts[4] is None and parts[5] is None:
            up, down, alpha = parts[0], parts[1], parts[2]
            scale = (float(alpha) / down.shape[0]) if alpha is not None else 1.0
            found[path] = Delta(down=down.detach(), up=up.detach(), scale=scale * float(strength))
            continue
        if isinstance(patch, tuple) and len(patch) == 2 and patch[0] == "diff":
            found[path] = Delta(full=patch[1][0].detach().float() * float(strength))
            continue
        if weight_of is None or not hasattr(patch, "calculate_weight"):
            left.append(key)
            continue
        weight = weight_of(key).detach().float()
        made = patch.calculate_weight(weight.clone(), key, float(strength), 1.0, None, None, torch.float32, weight)
        found[path] = Delta(full=(made.float() - weight).to(torch.float16).cpu())
    return found, left


class MaskedLoras(object):
    """The LoRAs of the regions of one pass.

    masks: (regions, H, W) in 0..1, as for nyxdiffusion.regions.Regions. per_region: for each
    region its differences by module path (deltas()), empty for a region with no LoRA.
    regions: the Regions object of the same pass, which tells the tokens of each region's words
    in a cross-attention's context."""

    def __init__(self, masks, per_region, regions=None):
        # type: (Any, Sequence[Dict[str, Delta]], Any) -> None
        self.masks = masks.float().clamp(0.0, 1.0)
        if len(per_region) != self.masks.shape[0]:
            raise ValueError("Each region needs its LoRAs, or none: %d masks, %d entries." % (self.masks.shape[0], len(per_region)))
        self.per_region = [dict(one) for one in per_region]
        self.regions = regions
        self.by_path = {}  # type: Dict[str, List[Tuple[int, Delta]]]
        for number, found in enumerate(self.per_region):
            for path, delta in found.items():
                self.by_path.setdefault(path, []).append((number, delta))
        self._cache = {}  # type: Dict[Any, Any]
        self.calls = {"model": 0, "layers": 0, "skipped": 0}

    def __deepcopy__(self, memo):
        # reForge's UnetPatcher.clone() deep-copies model_options, where this wrapper lives:
        # it is for one pass and does not change, so a clone shares it.
        return self

    def __bool__(self):
        return bool(self.by_path)

    __nonzero__ = __bool__

    # ------------------------------------------------------------ masks at a layer

    def _area(self, number, rows, columns, device):
        import torch.nn.functional as F

        key = ("area", number, rows, columns, str(device))
        if key not in self._cache:
            self._cache[key] = F.interpolate(self.masks[number][None, None], size=(rows, columns), mode="area")[0, 0].to(device)
        return self._cache[key]

    def _context(self, number, tokens, kinds, rows, device):
        """(batch, tokens, 1): 1 on the tokens of region `number`'s words in each row."""
        import torch

        if self.regions is None:
            return None
        base = tokens - sum(self.regions.slots)
        if base < 0:
            return None
        made = []
        for kind in kinds:
            owners = torch.tensor(self.regions.owners(base, kind), device=device)
            made.append((owners == number).float()[None, :, None].expand(rows, -1, -1))
        return torch.cat(made, 0)

    def mask(self, number, path, output, latent, kinds):
        """Region `number`'s mask for a layer's output, broadcastable to it, or None where the
        layer has no places."""
        if output.ndim == 4:
            return self._area(number, output.shape[-2], output.shape[-1], output.device)[None, None]
        if output.ndim != 3:
            return None
        tokens = output.shape[1]
        if path.endswith(CONTEXT):
            rows = output.shape[0] // max(1, len(kinds))
            return self._context(number, tokens, kinds, rows, output.device)
        rows, columns = regions_core.layer_size(tokens, int(latent[-2]), int(latent[-1]))
        if rows * columns != tokens:
            return None
        return self._area(number, rows, columns, output.device).reshape(1, tokens, 1)

    # ------------------------------------------------------------ hooks

    def _hook(self, path, latent, kinds):
        def hook(module, inputs, output):
            x = inputs[0]
            added = None
            for number, delta in self.by_path[path]:
                where = self.mask(number, path, output, latent, kinds)
                if where is None:
                    self.calls["skipped"] += 1
                    continue
                term = delta(module, x).to(output.dtype) * where.to(output.dtype)
                added = term if added is None else added + term
            self.calls["layers"] += 1
            return output if added is None else output + added
        return hook

    def register(self, root, latent, kinds):
        """Forward hooks on every layer a region's LoRA touches; returns their handles. The
        layers are the host's own, shared with every other pass: when one cannot be hooked,
        the hooks already on are taken off before the error goes on."""
        handles = []
        try:
            for path in self.by_path:
                handles.append(module_at(root, path).register_forward_hook(self._hook(path, tuple(latent), list(kinds))))
        except Exception:
            for handle in handles:
                handle.remove()
            raise
        return handles

    def wrapper(self, root, previous=None):
        """A model function wrapper (ModelPatcher.set_model_unet_function_wrapper): the hooks
        are on the model for that call only. `previous` is a wrapper that was there already."""
        def wrapped(apply_model, args):
            x = args["input"]
            options = (args.get("c") or {}).get("transformer_options") or {}
            kinds = regions_core.kinds_of(dict(options, cond_or_uncond=args.get("cond_or_uncond") or options.get("cond_or_uncond")),
                                          getattr(self.regions, "sets", None))
            handles = self.register(root, x.shape, kinds)
            self.calls["model"] += 1
            try:
                if previous is not None:
                    return previous(apply_model, args)
                return apply_model(x, args["timestep"], **args["c"])
            finally:
                for handle in handles:
                    handle.remove()
        return wrapped


class Unmasked(object):
    """A LoRA's differences on a text encoder while one region's words are encoded:
    `with Unmasked(root, found): encode(...)`."""

    def __init__(self, root, found):
        # type: (Any, Dict[str, Delta]) -> None
        self.root, self.found, self.handles = root, found, []  # type: Any, Dict[str, Delta], List[Any]
        self.layers = 0

    def __enter__(self):
        # __exit__ does not run when __enter__ fails: take off what is on before the error goes on.
        try:
            for path, delta in self.found.items():
                self.handles.append(module_at(self.root, path).register_forward_hook(self._hook(delta)))
        except Exception:
            self.__exit__()
            raise
        return self

    def _hook(self, delta):
        def hook(module, inputs, output):
            self.layers += 1
            return output + delta(module, inputs[0]).to(output.dtype)
        return hook

    def __exit__(self, *exc):
        for handle in self.handles:
            handle.remove()
        self.handles = []
        return False


def lora_files(given, find):
    # type: (Sequence[str], Callable[[str], Optional[str]]) -> List[List[Tuple[str, float]]]
    """For each region's words, its LoRA tags as (file, weight), with find(name) giving a
    file or None. A name that is not found is an error,
    as a region that silently loses its LoRA would draw someone else."""
    made = []
    for text in given:
        tags = split_tags(text)[1]
        files = []
        for name, weight in tags:
            path = find(name)
            if path is None:
                raise RuntimeError("The LoRA %s of a region is not in the engine's LoRA folders." % name)
            files.append((path, weight))
        made.append(files)
    return made
