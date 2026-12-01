"""Regions: parts of the frame that each follow words of their own (two characters in one picture).

The host's own model is not changed and no module of it is replaced: everything here is a set
of attention patches for the ModelPatcher that the A1111 family's patched backend (ldm_patched)
and ComfyUI share, put on a clone of the model for one pass.

- The base prompt is the request as it is: the scene, the camera, what is shared.
- Each region has a mask over the frame and a conditioning of its own, encoded apart from the
  others: no counting of 75-token chunks, so a long region cannot shift into the next one.
- Cross-attention (attn2): the context of every pass becomes the base followed by the regions'
  contexts (their negatives in the unconditional pass), and one softmax runs over all of it.
  An image token sees the base everywhere and a region's tokens by that region's mask, with a
  soft border: a bias, not a hard cut, so there is no seam.
- Self-attention (attn1): in the early steps, while the layout and who is who are being set,
  image tokens of one region attend less to those of another ("bounded" self-attention), which
  is where attributes leak from one character to the other.

Plain torch, nothing of a host: made and tested on its own (tests/test_regions.py).
"""
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

BASE = -1   # a token of the base prompt: seen everywhere
PAD = -2    # a filler token: seen nowhere
FAR = -10000.0  # the bias of what is not to be seen; finite, so that a softmax never gets NaN


MOST_REGIONS = 4
MAX_WORDS = 4000


def clean(given):
    # type: (Any) -> Optional[Dict[str, Any]]
    """The regions of a request, usable, or None for none: {"across": columns (True) or rows,
    "ratios": [one number per region], "prompts": [words per region], "negatives": [...],
    "strength": 0..2, "bound": 0..10, "until": share of the steps (0..1) bounding lasts}."""
    if not isinstance(given, dict) or not isinstance(given.get("prompts"), list):
        return None
    prompts = [str(text)[:MAX_WORDS] for text in given["prompts"][:MOST_REGIONS] if isinstance(text, str)]
    if len(prompts) < 2:
        return None
    count = len(prompts)
    ratios = given.get("ratios") if isinstance(given.get("ratios"), list) else []
    ratios = [float(value) for value in ratios[:count] if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0]
    if len(ratios) != count:
        ratios = [1.0] * count
    negatives = given.get("negatives") if isinstance(given.get("negatives"), list) else []
    negatives = [str(text)[:MAX_WORDS] if isinstance(text, str) else "" for text in negatives[:count]]
    negatives += [""] * (count - len(negatives))

    def number(key, low, high, fallback):
        value = given.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            return fallback
        return round(max(low, min(high, float(value))), 3)

    return {"across": given.get("across") is not False, "ratios": ratios, "prompts": prompts, "negatives": negatives,
            "strength": number("strength", 0.0, 2.0, 0.0), "bound": number("bound", 0.0, 10.0, 0.0),
            "until": number("until", 0.0, 1.0, 0.4)}


def spans(ratios):
    # type: (Sequence[float]) -> List[Tuple[float, float]]
    """Where each region of a split lies, as (start, end) shares of the frame along the split."""
    ratios = [max(0.0, float(value)) for value in ratios] or [1.0]
    total = sum(ratios) or 1.0
    found, start = [], 0.0
    for value in ratios:
        end = start + value / total
        found.append((start, end))
        start = end
    return found


def owner_of(mask, given):
    # type: (Any, Dict[str, Any]) -> int
    """The region a place of a picture belongs to: the one its mask (a PIL image, white where
    the place is) overlaps most. -1 when it overlaps none."""
    width, height = mask.size
    best, owner = 0, -1
    for number, (start, end) in enumerate(spans(given.get("ratios") or [])):
        if given.get("across", True):
            box = (int(start * width), 0, max(int(start * width) + 1, int(end * width)), height)
        else:
            box = (0, int(start * height), width, max(int(start * height) + 1, int(end * height)))
        inside = sum(mask.convert("L").crop(box).point(lambda value: 1 if value > 127 else 0).histogram()[1:])
        if inside > best:
            best, owner = inside, number
    return owner


def words_for(given, number, prompt, negative):
    # type: (Dict[str, Any], int, str, str) -> Tuple[str, str]
    """The words for a part of a picture of region `number`: the base's and the region's."""
    if number < 0 or number >= len(given.get("prompts") or []):
        return prompt, negative
    joined = ", ".join(text for text in (prompt, given["prompts"][number]) if str(text).strip())
    against = ", ".join(text for text in (negative, (given.get("negatives") or [""] * (number + 1))[number]) if str(text).strip())
    return joined, against


def split(width, height, ratios, across=True, feather=0.06):
    # type: (int, int, Sequence[float], bool, float) -> Any
    """Masks for regions side by side (across) or one over the other, of the given ratios, as
    a tensor (regions, height, width) in 0..1. Their borders are soft over `feather` of the
    frame's width (or height), so neighbouring regions share a narrow band."""
    import torch

    ratios = [max(0.0, float(value)) for value in ratios] or [1.0]
    total = sum(ratios) or 1.0
    length = width if across else height
    position = torch.arange(length, dtype=torch.float32) + 0.5
    ramp = max(1.0, feather * length)
    masks = []
    start = 0.0
    for value in ratios:
        end = start + value / total * length
        # 1 inside, falling to 0 over `ramp` pixels across each inner border.
        rise = torch.clamp((position - start) / ramp + 0.5, 0.0, 1.0) if start > 0 else torch.ones(length)
        fall = torch.clamp((end - position) / ramp + 0.5, 0.0, 1.0) if end < length - 1e-6 else torch.ones(length)
        line = torch.minimum(rise, fall)
        masks.append(line[None, :].expand(height, width) if across else line[:, None].expand(height, width))
        start = end
    return torch.stack(masks)


def layer_size(tokens, height, width):
    # type: (int, int, int) -> Tuple[int, int]
    """The grid of an attention layer that holds `tokens` image tokens, for a latent of
    height × width: the latent divided by the layer's factor, rounded as the UNet rounds."""
    factor = max(1, int(round(math.sqrt(height * width / float(tokens)))))
    rows = int(math.ceil(height / float(factor)))
    columns = int(math.ceil(width / float(factor)))
    if rows * columns != tokens:
        # A size the rounding above misses: take the rows from the aspect, the rest follows.
        rows = max(1, int(round(math.sqrt(tokens * height / float(width)))))
        while tokens % rows and rows > 1:
            rows -= 1
        columns = tokens // rows
    return rows, columns


class Regions(object):
    """The regions of one pass and the patches that make the model follow them.

    masks: (regions, H, W) in 0..1, at any size; they are resized to every layer.
    positive, negative: for each region its conditioning, a tensor (1, tokens, channels), or
    None for an empty negative. strength: how strongly a region holds against the base inside
    its mask (0: as the base; 1: a little more). bound: how much less one region's image
    tokens attend to another's in self-attention (0: not at all). bound_until: the sigma above
    which bounding applies (the early steps); 0 or None: in every step. most_tokens: self-
    attention layers larger than this are not bounded (the bias would cost too much memory)."""

    def __init__(self, masks, positive, negative=None, strength=0.0, bound=0.0, bound_until=None, most_tokens=6144):
        # type: (Any, List[Any], Optional[List[Any]], float, float, Optional[float], int) -> None
        import torch

        self.masks = masks.float().clamp(0.0, 1.0)
        count = self.masks.shape[0]
        if len(positive) != count:
            raise ValueError("Each region needs its words: %d masks, %d prompts." % (count, len(positive)))
        negative = list(negative or [None] * count)
        if len(negative) != count:
            raise ValueError("Each region needs a negative, or none at all.")
        # Every region gets one slot as long as the longer of its two conditionings; the
        # shorter one is filled up with tokens that nothing sees.
        self.slots = [max(self._tokens(a), self._tokens(b)) for a, b in zip(positive, negative)]
        self.positive, self.negative = positive, negative
        self.strength = float(strength)
        self.bound = float(bound)
        self.bound_until = float(bound_until) if bound_until else None
        self.most_tokens = int(most_tokens)
        self._layers = {}  # type: Dict[Tuple[int, int, str], Any]
        self.calls = {"attn2": 0, "attn1": 0, "bounded": 0}
        self._torch = torch

    @staticmethod
    def _tokens(conditioning):
        return 0 if conditioning is None else int(conditioning.shape[1])

    # ------------------------------------------------------------ contexts

    def _filled(self, conditioning, slot, like):
        """A region's conditioning made `slot` tokens long, on the device and in the type of `like`."""
        torch = self._torch
        channels = like.shape[-1]
        if conditioning is None or conditioning.shape[1] == 0:
            return torch.zeros((1, slot, channels), device=like.device, dtype=like.dtype)
        made = conditioning.to(device=like.device, dtype=like.dtype)
        if made.shape[-1] != channels:
            raise ValueError("A region's words are encoded for another model (%d channels, the model takes %d)." % (made.shape[-1], channels))
        if made.shape[1] < slot:
            made = torch.cat([made, torch.zeros((1, slot - made.shape[1], channels), device=like.device, dtype=like.dtype)], 1)
        return made

    def owners(self, base_tokens, kind):
        # type: (int, int) -> List[int]
        """Who each token of the joined context belongs to, for a row of kind 0 (conditional)
        or 1 (unconditional): BASE for the base's tokens, the region's number, or PAD."""
        found = [BASE] * base_tokens
        for number, slot in enumerate(self.slots):
            given = self._tokens((self.positive if kind == 0 else self.negative)[number])
            found.extend([number] * given + [PAD] * (slot - given))
        return found

    def attn2_patch(self, n, context, value, extra_options):
        """The context of a cross-attention: the base followed by every region's conditioning,
        the positive one in the conditional rows and the negative one in the others."""
        torch = self._torch
        kinds = extra_options.get("cond_or_uncond") or [0]
        rows = context.shape[0] // len(kinds)
        joined = []
        for kind in kinds:
            part = [context[:1]]
            for number, slot in enumerate(self.slots):
                part.append(self._filled((self.positive if kind == 0 else self.negative)[number], slot, context))
            joined.append(torch.cat(part, 1).expand(rows, -1, -1))
        # Every row of one kind has the same base; a batch of several pictures repeats it.
        whole = torch.cat(joined, 0)
        if whole.shape[0] != context.shape[0]:
            raise ValueError("The batch does not split into its conditional and unconditional parts.")
        base = context.shape[1]
        # The rows differ from the first one only where the batch holds different bases.
        whole[:, :base] = context
        extra_options["nyxx_base_tokens"] = base
        return n, whole, whole

    # ------------------------------------------------------------ attention

    def _resized(self, rows, columns, device, dtype):
        """The masks at a layer's grid, flattened: (regions, rows * columns)."""
        torch = self._torch
        key = (rows, columns, str(device))
        found = self._layers.get(key)
        if found is None:
            import torch.nn.functional as F
            found = F.interpolate(self.masks[None], size=(rows, columns), mode="area")[0].reshape(self.masks.shape[0], -1)
            found = found.to(device)
            self._layers[key] = found
        return found.to(dtype)

    def _grid(self, tokens, extra_options):
        shape = extra_options.get("original_shape") or [1, 4, 64, 64]
        return layer_size(tokens, int(shape[-2]), int(shape[-1]))

    def cross_bias(self, tokens, owners, extra_options, device, dtype):
        """The bias of a cross-attention for one row of owners: (1, 1, image tokens, context
        tokens). The same layer and the same context give the same bias in every step."""
        key = ("cross", tokens, tuple(owners), str(device), str(dtype))
        if key not in self._layers:
            self._layers[key] = self._cross_bias(tokens, owners, extra_options, device, dtype)
        return self._layers[key]

    def _cross_bias(self, tokens, owners, extra_options, device, dtype):
        torch = self._torch
        rows, columns = self._grid(tokens, extra_options)
        masks = self._resized(rows, columns, device, torch.float32)       # (R, N)
        who = torch.tensor(owners, device=device)
        bias = torch.zeros((tokens, len(owners)), device=device, dtype=torch.float32)
        for number in range(masks.shape[0]):
            mine = who == number
            if bool(mine.any()):
                inside = masks[number][:, None]
                # log of the mask: 0 inside, very negative far outside, soft at the border;
                # strength leans a little further towards the region inside it.
                bias[:, mine] = torch.log(inside.clamp(min=1e-4)) + self.strength * inside
        bias[:, who == PAD] = FAR
        return bias.to(dtype)[None, None]

    def attn2_replace(self, q, k, v, extra_options):
        """Cross-attention over the joined context, each image token seeing the base and the
        regions by their masks."""
        torch = self._torch
        import torch.nn.functional as F

        self.calls["attn2"] += 1
        heads = int(extra_options["n_heads"])
        kinds = extra_options.get("cond_or_uncond") or [0]
        batch, tokens, inner = q.shape
        rows = batch // len(kinds)
        base = int(extra_options.get("nyxx_base_tokens") or (k.shape[1] - sum(self.slots)))
        biases = [self.cross_bias(tokens, self.owners(base, kind), extra_options, q.device, q.dtype).expand(rows, 1, -1, -1)
                  for kind in kinds]
        bias = torch.cat(biases, 0)
        out = F.scaled_dot_product_attention(self._heads(q, heads), self._heads(k, heads), self._heads(v, heads), attn_mask=bias)
        return out.transpose(1, 2).reshape(batch, tokens, inner)

    def self_bias(self, tokens, extra_options, device, dtype):
        """The bias of a self-attention between image tokens: -bound × how much a query is in
        one region and a key in another. (1, 1, tokens, tokens)."""
        key = ("self", tokens, str(device), str(dtype))
        if key not in self._layers:
            self._layers[key] = self._self_bias(tokens, extra_options, device, dtype)
        return self._layers[key]

    def _self_bias(self, tokens, extra_options, device, dtype):
        torch = self._torch
        rows, columns = self._grid(tokens, extra_options)
        masks = self._resized(rows, columns, device, torch.float32)       # (R, N)
        total = masks.sum(0)
        # Σ over pairs of different regions a ≠ b of m_a(i) m_b(j).
        apart = total[:, None] * total[None, :] - masks.t() @ masks
        return (-self.bound * apart).to(dtype)[None, None]

    def _early(self, extra_options):
        if not self.bound_until:
            return True
        sigmas = extra_options.get("sigmas")
        try:
            return float(sigmas.reshape(-1)[0]) >= self.bound_until
        except Exception:
            return True

    def attn1_replace(self, q, k, v, extra_options):
        """Self-attention, bounded between regions in the early steps; plain otherwise."""
        import torch.nn.functional as F

        self.calls["attn1"] += 1
        heads = int(extra_options["n_heads"])
        batch, tokens, inner = q.shape
        bias = None
        if self.bound > 0 and tokens <= self.most_tokens and k.shape[1] == tokens and self._early(extra_options):
            bias = self.self_bias(tokens, extra_options, q.device, q.dtype)
            self.calls["bounded"] += 1
        out = F.scaled_dot_product_attention(self._heads(q, heads), self._heads(k, heads), self._heads(v, heads), attn_mask=bias)
        return out.transpose(1, 2).reshape(batch, tokens, inner)

    @staticmethod
    def _heads(tensor, heads):
        batch, tokens, inner = tensor.shape
        return tensor.reshape(batch, tokens, heads, inner // heads).transpose(1, 2)

    # ------------------------------------------------------------ putting it on a model

    def apply(self, patcher, diffusion_model):
        """Put the patches on a ModelPatcher (a clone made for this pass): attn2's context for
        every block, and attn2 and attn1 replaced in every transformer block of the UNet."""
        patcher.set_model_attn2_patch(self.attn2_patch)
        count = 0
        for name, blocks in (("input", getattr(diffusion_model, "input_blocks", [])),
                             ("middle", [getattr(diffusion_model, "middle_block", [])]),
                             ("output", getattr(diffusion_model, "output_blocks", []))):
            for number, block in enumerate(blocks):
                for layer in block:
                    for index in range(len(getattr(layer, "transformer_blocks", []) or [])):
                        patcher.set_model_attn2_replace(self.attn2_replace, name, number, index)
                        if self.bound > 0:
                            patcher.set_model_attn1_replace(self.attn1_replace, name, number, index)
                        count += 1
        if not count:
            raise RuntimeError("This model has no cross-attention blocks of the kind regions work on.")
        return count
