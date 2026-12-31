"""Regions: parts of the frame that each follow words of their own (two characters in one picture).

The host's own model is not changed and no module of it is replaced: everything here is a set
of attention patches for the ModelPatcher that reForge's backend (ComfyUI's own comfy package since
reForge took in ComfyUI 0.47, ldm_patched before) and ComfyUI share, put on a clone of the model for one pass.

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
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from .words import join as join_words

# In a pass's transformer_options: which each of its rows is, where the numbers of the call do not tell.
KINDS = "nyxd_kinds"


# In a conditioning: the number of its set of words, when a pass has more than the two (words
# that change over the steps).
SET_KEY = "nyxd_region_set"


def kinds_of(options, sets=None):
    # type: (Dict[str, Any], Optional[Dict[Any, int]]) -> List[int]
    """Which conditionings a pass holds, in order: 0 the positive, 1 the negative, more for a set
    of words that `sets` knows by the conditioning's own name in the core."""
    kinds = options.get(KINDS) or options.get("cond_or_uncond") or [0]
    names = options.get("uuids") or []
    if not sets or len(names) != len(kinds):
        return kinds
    return [sets.get(name, kind) for name, kind in zip(names, kinds)]


def follow_sets(patcher, made):
    """Let `made` (Regions, JointRegions) know which conditioning of a run holds which set of
    words: the core names them anew for each run (ComfyUI's OUTER_SAMPLE wrapper)."""
    import comfy.patcher_extension

    def wrapper(executor, *args, **kwargs):
        made.sets = dict((cond["uuid"], cond[SET_KEY]) for conds in executor.class_obj.conds.values() for cond in conds
                         if SET_KEY in cond and "uuid" in cond)
        return executor(*args, **kwargs)

    patcher.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.OUTER_SAMPLE, "nyxdiffusion_region_sets", wrapper)

BASE = -1   # a token of the base prompt: seen everywhere
PAD = -2    # a filler token: seen nowhere
FAR = -10000.0  # the bias of what is not to be seen; finite, so that a softmax never gets NaN


MOST_REGIONS = 4
MAX_WORDS = 4000
MOST_CARDS = 20          # cards of one part
LAYOUTS = ("bands", "grid", "paint")
MAP_SIDE = 2048           # the longest side of a painted map, in pixels
MAP_BYTES = 512 * 1024    # a painted map's PNG, decoded from base64
LEAST_PAINTED = 0.005     # a painted part's share of the map, at least
GRID_LIMITS = (0.1, 0.9)  # a grid's column and row shares


def _number(value):
    # type: (Any) -> Optional[float]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return None
    return float(value)


def read_map(text):
    # type: (Any) -> Any
    """A painted map (a PNG as base64, mode L or P, each pixel its part's number, 0 for ground)
    as a PIL image in mode L, or None when it cannot be read or is too large."""
    import base64
    import io

    if not isinstance(text, str) or not text:
        return None
    try:
        data = base64.b64decode(text, validate=True)
    except Exception:
        return None
    if len(data) > MAP_BYTES:
        return None
    try:
        from PIL import Image
        image = Image.open(io.BytesIO(data))
        if image.format != "PNG" or image.mode not in ("L", "P") or max(image.size) > MAP_SIDE:
            return None
        # P keeps its indices as the values; L is the values themselves.
        return image.point(lambda value: value) if image.mode == "L" else Image.frombytes("L", image.size, image.tobytes())
    except Exception:
        return None


def painted_shares(image, count):
    # type: (Any, int) -> List[float]
    """Each part's share of a painted map's pixels."""
    histogram = image.histogram()
    total = float(image.width * image.height) or 1.0
    return [histogram[number] / total for number in range(1, count + 1)]


def problem(given):
    # type: (Any) -> str
    """Why the regions of a request cannot be used, in a sentence for the page, or "" when they
    can (or when there are none: clean() says so)."""
    if not isinstance(given, dict) or not isinstance(given.get("prompts"), list):
        return ""
    count = len([text for text in given["prompts"][:MOST_REGIONS] if isinstance(text, str)])
    layout = given.get("layout")
    if layout == "grid" and count != 4:
        return "A grid has four regions."
    if layout == "paint" and count >= 2:
        image = read_map(given.get("map"))
        if image is None:
            return "The painted parts could not be read: paint them again."
        for number, share in enumerate(painted_shares(image, count), 1):
            if share < LEAST_PAINTED:
                return "Region %d has nothing painted." % number
    return ""


def clean(given, clean_cards=None):
    # type: (Any, Optional[Callable[[Any], List[Dict[str, str]]]]) -> Optional[Dict[str, Any]]
    """The regions of a request, usable, or None for none: {"layout": "bands", "grid" or
    "paint", "across": columns (True) or rows, "ratios": [one number per region] (bands) or
    [the left column's share, the top row's share] (grid), "map": the painted parts (paint, see
    read_map), "prompts": [words per region], "negatives": [...], "strength": 0..2,
    "bound": 0..10, "until": share of the steps (0..1) bounding lasts}; with "cards": one list
    of {"source", "name"} per part when any part has cards, cleaned by `clean_cards` (the
    library's Cards.clean: cards no pack has are left out), at most MOST_CARDS a part."""
    if not isinstance(given, dict) or not isinstance(given.get("prompts"), list):
        return None
    prompts = [str(text)[:MAX_WORDS] for text in given["prompts"][:MOST_REGIONS] if isinstance(text, str)]
    if len(prompts) < 2 or problem(given):
        return None
    count = len(prompts)
    layout = given.get("layout") if given.get("layout") in LAYOUTS else "bands"
    ratios = given.get("ratios") if isinstance(given.get("ratios"), list) else []
    if layout == "grid":
        shares = [_number(value) for value in ratios[:2]]
        ratios = [round(max(GRID_LIMITS[0], min(GRID_LIMITS[1], value)), 3) if value is not None else 0.5 for value in shares]
        ratios += [0.5] * (2 - len(ratios))
    else:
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

    made = {"layout": layout, "across": given.get("across") is not False, "ratios": ratios, "prompts": prompts, "negatives": negatives,
            "strength": number("strength", 0.0, 2.0, 0.0), "bound": number("bound", 0.0, 10.0, 0.0),
            "until": number("until", 0.0, 1.0, 0.4)}
    if layout == "paint":
        made["map"] = given["map"]
    if clean_cards is not None and isinstance(given.get("cards"), list):
        lists = given["cards"][:count]
        cards = [clean_cards(lists[number] if number < len(lists) else [])[:MOST_CARDS] for number in range(count)]
        if any(cards):
            made["cards"] = cards
    return made


def masks(given, width, height, feather=0.06):
    # type: (Dict[str, Any], int, int, float) -> Any
    """The masks of a request's regions at width × height, whatever their kind, as split()
    gives them: a tensor (regions, height, width) in 0..1 with soft borders. Every user of the
    regions takes their masks from here.
    - bands: split();
    - grid: a column split times a row split, top left, top right, bottom left, bottom right;
    - paint: the map at this size (nearest neighbour), each part 1 where it is painted, its
      border softened by a Gaussian of `feather` × the shorter side. Ground no part covers is 0
      in every mask: the base words speak there alone."""
    import torch

    layout = given.get("layout") or "bands"
    if layout == "grid":
        left, top = (list(given.get("ratios") or []) + [0.5, 0.5])[:2]
        columns = split(width, height, [left, 1.0 - left], True, feather)
        rows = split(width, height, [top, 1.0 - top], False, feather)
        return torch.stack([rows[0] * columns[0], rows[0] * columns[1], rows[1] * columns[0], rows[1] * columns[1]])
    if layout == "paint":
        from PIL import Image, ImageFilter

        image = read_map(given.get("map"))
        count = len(given.get("prompts") or [])
        if image is None:
            raise ValueError("The painted parts could not be read: paint them again.")
        image = image.resize((max(1, int(width)), max(1, int(height))), Image.NEAREST)
        radius = feather * min(width, height) / 2.0
        made = []
        for number in range(1, count + 1):
            part = image.point(lambda value, number=number: 255 if value == number else 0)
            if radius >= 0.5:
                part = part.filter(ImageFilter.GaussianBlur(radius))
            made.append(torch.frombuffer(bytearray(part.tobytes()), dtype=torch.uint8).reshape(part.height, part.width).float() / 255.0)
        return torch.stack(made)
    return split(width, height, given.get("ratios") or [1.0], given.get("across", True), feather)


def hard_masks(given, width, height):
    # type: (Dict[str, Any], int, int) -> Any
    """The regions' masks with no soft border, for telling which part a place belongs to."""
    return masks(given, width, height, feather=0.0) > 0.5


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
    import torch

    width, height = mask.size
    place = torch.frombuffer(bytearray(mask.convert("L").tobytes()), dtype=torch.uint8).reshape(height, width) > 127
    best, owner = 0, -1
    for number, part in enumerate(hard_masks(given, width, height)):
        inside = int((part & place).sum())
        if inside > best:
            best, owner = inside, number
    return owner


def words_for(given, number, prompt, negative):
    # type: (Dict[str, Any], int, str, str) -> Tuple[str, str]
    """The words for a part of a picture of region `number`: the base's and the region's."""
    if number < 0 or number >= len(given.get("prompts") or []):
        return prompt, negative
    joined = join_words([prompt, given["prompts"][number]])
    against = join_words([negative, (given.get("negatives") or [""] * (number + 1))[number]])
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

    def __init__(self, masks, positive, negative=None, strength=0.0, bound=0.0, bound_until=None, most_tokens=6144, more=None):
        # type: (Any, List[Any], Optional[List[Any]], float, float, Optional[float], int, Optional[Dict[int, List[Any]]]) -> None
        import torch

        self.masks = masks.float().clamp(0.0, 1.0)
        count = self.masks.shape[0]
        if len(positive) != count:
            raise ValueError("Each region needs its prompt: %d masks, %d prompts." % (count, len(positive)))
        negative = list(negative or [None] * count)
        if len(negative) != count:
            raise ValueError("Give every region a negative prompt, or none of them.")
        # The regions' words by kind: 0 the positive, 1 the negative, and `more` for the other
        # texts of words that change over the steps.
        self.words = dict(more or {})
        self.words.update({0: list(positive), 1: negative})
        self.sets = {}  # type: Dict[Any, int]
        # Every region gets one slot as long as the longest of its conditionings; a shorter
        # one is filled up with tokens that nothing sees.
        self.slots = [max(self._tokens(one[number]) for one in self.words.values()) for number in range(count)]
        self.strength = float(strength)
        self.bound = float(bound)
        self.bound_until = float(bound_until) if bound_until else None
        self.most_tokens = int(most_tokens)
        self._layers = {}  # type: Dict[Tuple[int, int, str], Any]
        self.calls = {"attn2": 0, "attn1": 0, "bounded": 0}
        self._torch = torch

    def __deepcopy__(self, memo):
        # reForge's UnetPatcher.clone() deep-copies model_options, where these patches live:
        # they are for one pass and do not change, so a clone shares them (and their caches).
        return self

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
            raise ValueError("A region's prompt is encoded for another model (%d channels, the model takes %d)." % (made.shape[-1], channels))
        if made.shape[1] < slot:
            made = torch.cat([made, torch.zeros((1, slot - made.shape[1], channels), device=like.device, dtype=like.dtype)], 1)
        return made

    def owners(self, base_tokens, kind):
        # type: (int, int) -> List[int]
        """Who each token of the joined context belongs to, for a row of kind 0 (conditional),
        1 (unconditional) or another set of words: BASE for the base's tokens, the region's number, or PAD."""
        found = [BASE] * base_tokens
        for number, slot in enumerate(self.slots):
            given = self._tokens(self.words[kind][number])
            found.extend([number] * given + [PAD] * (slot - given))
        return found

    def attn2_patch(self, n, context, value, extra_options):
        """The context of a cross-attention: the base followed by every region's conditioning,
        the positive one in the conditional rows and the negative one in the others."""
        torch = self._torch
        kinds = kinds_of(extra_options, self.sets)
        rows = context.shape[0] // len(kinds)
        joined = []
        for kind in kinds:
            part = [context[:1]]
            for number, slot in enumerate(self.slots):
                part.append(self._filled(self.words[kind][number], slot, context))
            joined.append(torch.cat(part, 1).expand(rows, -1, -1))
        # Every row of one kind has the same base; a batch of several pictures repeats it.
        whole = torch.cat(joined, 0)
        if whole.shape[0] != context.shape[0]:
            raise ValueError("The batch does not split into its conditional and unconditional parts.")
        base = context.shape[1]
        # The rows differ from the first one only where the batch holds different bases.
        whole[:, :base] = context
        extra_options["nyxd_base_tokens"] = base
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
        kinds = kinds_of(extra_options, self.sets)
        batch, tokens, inner = q.shape
        rows = batch // len(kinds)
        base = int(extra_options.get("nyxd_base_tokens") or (k.shape[1] - sum(self.slots)))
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


class JointRegions(object):
    """Regions on a diffusion transformer (Anima, FLUX.2, Z-Image): the same idea as Regions,
    in models whose attention is not split into UNet blocks.

    The regions' words are joined to the base's in the model's text input, and every attention
    call of the model passes through attend() (ComfyUI's optimized_attention_override). It
    tells the calls apart by their lengths and adds a bias where text and picture meet:
    - picture to text: a picture token sees the base everywhere and a region's words by that
      region's mask, softly;
    - text to text: a region's words see themselves and the base, the base sees itself;
    - picture to picture and text to picture: unchanged.

    masks: (regions, rows, columns) at the model's grid of picture tokens (rows × columns real
    tokens; the model may pad more after them). owners: for kind 0 (conditional), 1
    (unconditional) and any further set of words (sets), who each text token belongs to as the model sees the text, its padding
    included: BASE, a region's number, or PAD. text_first: the joint sequence is text then
    picture (FLUX.2, Z-Image), or picture then text (picture_first: MOSS-Image, ERNIE-Image); a model with
    a cross-attention of its own (Anima) has no joint sequence. picture_tokens: how many
    picture tokens the model has, its padding included."""

    def __init__(self, masks, owners, picture_tokens=None, strength=0.0, picture_first=False):
        # type: (Any, Dict[int, List[int]], Optional[int], float, bool) -> None
        import torch

        self.masks = masks.float().clamp(0.0, 1.0).reshape(masks.shape[0], -1)   # (R, n)
        self.real = int(self.masks.shape[1])
        self.picture = int(picture_tokens or self.real)
        self.owners = dict((int(kind), list(found)) for kind, found in owners.items())
        self.sets = {}  # type: Dict[Any, int]
        self.strength = float(strength)
        self.picture_first = bool(picture_first)
        self._cache = {}  # type: Dict[Any, Any]
        self.calls = {"joint": 0, "text": 0, "cross": 0, "plain": 0}
        self._torch = torch

    def __deepcopy__(self, memo):
        # As Regions: a clone of the model shares the patch of one pass.
        return self

    # ------------------------------------------------------------ the bias blocks

    def _picture_to_text(self, kind, device):
        """(picture tokens, text tokens): what a picture token may see of the text."""
        torch = self._torch
        who = torch.tensor(self.owners[kind], device=device)
        masks = self.masks.to(device)
        bias = torch.zeros((self.picture, who.shape[0]), device=device)
        for number in range(masks.shape[0]):
            mine = who == number
            if bool(mine.any()):
                inside = torch.zeros((self.picture, 1), device=device)
                inside[:self.real, 0] = masks[number]
                bias[:, mine] = torch.log(inside.clamp(min=1e-4)) + self.strength * inside
        bias[:, who == PAD] = FAR
        return bias

    def _text_to_text(self, kind, device):
        """(text tokens, text tokens): a region's words see themselves and the base."""
        torch = self._torch
        who = torch.tensor(self.owners[kind], device=device)
        query, key = who[:, None], who[None, :]
        seen = (query == key) | (key == BASE) | (key == PAD) & (query == BASE)
        bias = torch.full((who.shape[0], who.shape[0]), FAR, device=device)
        bias[seen] = 0.0
        return bias

    def bias(self, kind, form, device, dtype):
        """The bias of one kind of call: "joint" (text then picture, or the other way round), "text" or "cross"."""
        key = (kind, form, str(device), str(dtype))
        if key in self._cache:
            return self._cache[key]
        torch = self._torch
        if form == "cross":
            made = self._picture_to_text(kind, device)
        elif form == "text":
            made = self._text_to_text(kind, device)
        else:
            text = len(self.owners[kind])
            made = torch.zeros((text + self.picture, text + self.picture), device=device)
            made[:text, :text] = self._text_to_text(kind, device)
            made[text:, :text] = self._picture_to_text(kind, device)
            if self.picture_first:
                made = made.roll((-text, -text), (0, 1))
        made = made.to(dtype)[None, None]
        self._cache[key] = made
        return made

    # ------------------------------------------------------------ the attention

    def form_of(self, kind, queries, keys):
        """Which kind of call an attention is, by its lengths: None for one left alone."""
        text = len(self.owners.get(kind, []))
        if not text:
            return None
        if queries == keys == text + self.picture:
            return "joint"
        # Text alone, unless the picture has as many tokens: then a call of the picture alone
        # could not be told from it, and it is safer to leave both alone.
        if queries == keys == text and text != self.picture:
            return "text"
        if queries == self.picture and keys == text and text != self.picture:
            return "cross"
        return None

    def attend(self, func, q, k, v, heads, mask=None, **kwargs):
        """ComfyUI's optimized_attention_override: the call as it was, with the regions'
        bias added where text and picture meet."""
        torch = self._torch
        options = kwargs.get("transformer_options") or {}
        kinds = kinds_of(options, self.sets)
        # MOSS-Image gives its tokens with the heads still together: (batch, tokens, all of them).
        flat = not kwargs.get("skip_reshape")
        if flat and not self.picture_first:
            self.calls["plain"] += 1
            return func(q, k, v, heads, mask=mask, **kwargs)
        batch, queries, keys = q.shape[0], q.shape[1 if flat else 2], k.shape[1 if flat else 2]
        forms = [self.form_of(kind, queries, keys) for kind in kinds]
        if any(form is None for form in forms) or batch % len(kinds):
            self.calls["plain"] += 1
            return func(q, k, v, heads, mask=mask, **kwargs)
        rows = batch // len(kinds)
        bias = torch.cat([self.bias(kind, form, q.device, q.dtype).expand(rows, 1, -1, -1) for kind, form in zip(kinds, forms)], 0)
        if mask is not None:
            given = mask.to(q.device)
            if given.dtype == torch.bool:
                given = torch.zeros_like(given, dtype=q.dtype).masked_fill(~given, FAR)
            while given.ndim < 4:
                given = given.unsqueeze(1 if given.ndim == 3 else 0)
            bias = bias + given.to(q.dtype)
        self.calls[forms[0]] += 1
        try:
            from comfy.ldm.modules.attention import attention_pytorch
        except ImportError:  # outside ComfyUI (the tests): the same with torch alone
            import torch.nn.functional as F
            if flat:
                q, k, v = (one.reshape(batch, one.shape[1], heads, -1).transpose(1, 2) for one in (q, k, v))
            out = F.scaled_dot_product_attention(q, k, v, attn_mask=bias)
            return out if kwargs.get("skip_output_reshape") else out.transpose(1, 2).reshape(batch, queries, -1)
        return attention_pytorch(q, k, v, heads, mask=bias, **kwargs)

    def apply(self, patcher):
        """Put attend() on a ModelPatcher (a clone made for this pass)."""
        attend = self.attend

        def override(func, *args, **kwargs):
            return attend(func, *args, **kwargs)

        patcher.model_options.setdefault("transformer_options", {})["optimized_attention_override"] = override

    def apply_by_mask(self, patcher):
        """The same for a model that does not hand its options on to its attention (ERNIE-Image): its blocks take a
        mask, and get the bias as one, for the pass alone."""
        inner = patcher.get_model_object("diffusion_model.forward")
        blocks = patcher.model.diffusion_model.layers

        def forward(x, timesteps, context, **kwargs):
            kinds = kinds_of(kwargs.get("transformer_options") or {}, self.sets)

            def with_bias(module, given, named):
                states = given[0]
                forms = [self.form_of(kind, states.shape[1], states.shape[1]) for kind in kinds]
                if any(form is None for form in forms) or states.shape[0] % len(kinds):
                    self.calls["plain"] += 1
                    return None
                rows = states.shape[0] // len(kinds)
                self.calls[forms[0]] += 1
                bias = self._torch.cat([self.bias(kind, form, states.device, states.dtype).expand(rows, 1, -1, -1) for kind, form in zip(kinds, forms)], 0)
                return given, dict(named, attention_mask=bias)

            hooks = [block.self_attention.register_forward_pre_hook(with_bias, with_kwargs=True) for block in blocks]
            try:
                return inner(x, timesteps, context, **kwargs)
            finally:
                for hook in hooks:
                    hook.remove()

        patcher.add_object_patch("diffusion_model.forward", forward)


def text_owners(lengths, pad_front=0, pad_back=0):
    # type: (Sequence[int], int, int) -> List[int]
    """Who each text token belongs to, for the base (the first length) and the regions after it,
    with the model's padding (seen as the base's) before or after."""
    found = [BASE] * int(pad_front)
    for number, length in enumerate(lengths):
        found.extend([BASE if number == 0 else number - 1] * int(length))
    return found + [BASE] * int(pad_back)
