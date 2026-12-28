"""Where each word of a prompt acted in a picture (DAAM: "What the DAAM:
Interpreting Stable Diffusion Using Cross Attention", Tang and others, 2022).

A picture is made once more by its own record (Host.word_maps) with a Capture on the model: a
patch and three wrappers of ComfyUI that add up, for every token of the positive words, how much
each place of the picture looked at it. The call itself goes on as it was, with the same tensors,
so the picture is the one it would have been. Ordinary generation never sees any of this.

- The UNets (SD 1.5, SDXL) and Anima read the words in a cross-attention of their own; ComfyUI
  runs the attn2 patches right before it, so a patch that changes nothing marks the next call.
- Z-Image and FLUX.2 Klein read words and picture in one sequence: words first, then picture.
- With regions the attention is made in nyxdiffusion.regions, which tells of it (`watch`) with
  its bias: without that a word would light up in regions it was barred from.

What counts: the plain pass of the positive words, once a step. The rows are told by the uuid
ComfyUI gives each conditioning; by their number in the call they cannot be told, as SAG runs the
negative alone and PAG the positive twice.

read_words() says which tokens each word of the prompt has, as the model read it: with the
weights' brackets, LoRA tags and editing already gone.
"""
import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import prompt_syntax

FAMILIES = ("", "anima", "zimage", "flux2klein")  # "": SD 1.5 and SDXL
JOINT = ("zimage", "flux2klein")
NAMED = "SD 1.5, SDXL, Anima, Z-Image and FLUX.2 Klein"
PHRASE = 3       # a tag of at most so many words is one unit; a longer one is cut into its words
MOST_AT_ONCE = 64 * 1024 * 1024  # scores worked out at once; more: head by head


class CannotRead(RuntimeError):
    """The words of this picture cannot be shown, with the reason as a sentence."""


# ------------------------------------------------------------ words to tokens

class _Token(int):
    """A token's number that knows which characters of the read text it came from."""
    place = (0, 0)


def _token(number, start, end):
    # type: (int, int, int) -> _Token
    made = _Token(number)
    made.place = (start, end)
    return made


WORD = re.compile(r"\w+(?:[-'’.]\w+)*")
APART = re.compile(r"[,;!?\n，、。；！？]|\.(?=\s|$)")


def units_of(text):
    # type: (str) -> List[Tuple[int, int, int]]
    """(start, end, tag) of each unit of a text: a tag (what stands between commas and the ends of
    sentences) of up to PHRASE words is one, a longer one gives each of its words."""
    found = []  # type: List[Tuple[int, int, int]]
    start, tag = 0, 0
    for cut in [(one.start(), one.end()) for one in APART.finditer(text)] + [(len(text), len(text))]:
        part = text[start:cut[0]]
        if part.strip():
            words = [(start + one.start(), start + one.end()) for one in WORD.finditer(part)]
            if len(words) > PHRASE:
                found.extend((begin, end, tag) for begin, end in words)
            else:  # signs alone (":)") are a unit too
                begin = start + len(part) - len(part.lstrip())
                found.append((begin, start + len(part.rstrip()), tag))
            tag += 1
        start = cut[1]
    return found


def _placed(text, tokens, unknown=None):
    # type: (str, List[Tuple[int, int, int, int]], Optional[int]) -> List[Dict[str, Any]]
    """The units of `text` with the places of their tokens: tokens as (place, number, start, end)."""
    made = []
    for start, end, tag in units_of(text):
        mine = [one for one in tokens if one[2] < end and one[3] > start]
        if not mine:
            continue
        made.append({"text": " ".join(text[start:end].split()), "tag": tag, "places": [one[0] for one in mine],
                     "known": unknown is None or all(one[1] != unknown for one in mine)})
    return made


def _offsets(tokenizer, text):
    # type: (Any, str) -> List[Tuple[int, int, int]]
    """(number, start, end) of every token ComfyUI's tokenizer gives for `text`, its own start and
    end tokens left out. The tokenizers of its files drop the places; the ones under them have
    them."""
    own = tokenizer.tokenizer
    ids = list(own(text)["input_ids"])
    first = getattr(tokenizer, "tokens_start", 0)
    last = len(ids) - (1 if getattr(tokenizer, "tokenizer_adds_end_token", True) else 0)
    under = getattr(own, "tokenizer", None) or getattr(own, "_tokenizer", None) or getattr(own, "backend_tokenizer", None)
    if under is not None and hasattr(under, "encode"):
        for special in (True, False):
            read = under.encode(text, add_special_tokens=special)
            if list(read.ids) == ids:
                return [(ids[at],) + tuple(read.offsets[at]) for at in range(first, last)]
            if list(read.ids) == ids[first:last]:
                return [(number,) + tuple(place) for number, place in zip(read.ids, read.offsets)]
    raise CannotRead("The tokenizer of this model does not say which word its tokens are of.")


def _read_clip(parts, text):
    """CLIP, as the A1111 family cuts the words into chunks of 77."""
    tokenizer = parts[0][1]
    parsed = prompt_syntax.parse_attention(text)
    whole, tokenized = "", []
    for piece, weight in parsed:
        if piece == "BREAK" and weight == -1:
            whole += "\n"
            tokenized.append([])
            continue
        tokenized.append([_token(number, len(whole) + start, len(whole) + end) for number, start, end in _offsets(tokenizer, piece)])
        whole += piece
    cut = prompt_syntax.chunks(parsed, tokenized, tokenizer.start_token, tokenizer.end_token, prompt_syntax._comma(tokenizer))
    tokens, place = [], 0
    for ids, _ in cut:
        for number in ids:
            if isinstance(number, _Token):
                tokens.append((place, int(number)) + number.place)
            place += 1
    return _placed(whole, tokens), place


def _read_weighted(tokenizer, text):
    """Anima: the places are the T5 tokens', read piece by piece as ComfyUI's weights cut them."""
    from comfy import sd1_clip

    whole, tokens = "", []
    for piece, weight in sd1_clip.token_weights(sd1_clip.escape_important(text), 1.0):
        piece = sd1_clip.unescape_important(piece)
        if not piece:
            continue
        for number, start, end in _offsets(tokenizer, piece):
            # What NegPiP pushes away is not among the words that act: its place stays empty.
            where = (len(whole) + start, len(whole) + end) if weight >= 0 else (-1, -1)
            tokens.append((len(tokens), number) + where)
        whole += piece
    unknown = tokenizer.tokenizer("\U000f0000")["input_ids"][-2:-1]
    return _placed(whole, tokens, unknown[0] if unknown else None), len(tokens) + 1  # and the end token


def _read_template(tokenizer, template, text):
    """A chat template round the words (Z-Image, FLUX.2 Klein): the words' own part of it."""
    whole = template.format(text)
    begin = template.index("{}")
    read = _offsets(tokenizer, whole)
    tokens = [(place, number, start - begin, end - begin) for place, (number, start, end) in enumerate(read)
              if end > begin and start < begin + len(text)]
    return _placed(text, tokens), len(read)


def read_words(clip, text, steps, family=""):
    # type: (Any, str, int, str) -> List[Dict[str, Any]]
    """What prompt_syntax.encode() encodes of `text` (no LoRA tags in it any more): for each text of
    its schedule {"share": (start, stop) of the steps, "units": [{"text", "tag", "places",
    "known"}], "length": its tokens}."""
    if "embedding:" in (text or ""):
        raise CannotRead("The prompt has an embedding: which places its words take cannot be told.")
    made, done = [], {}  # type: List[Dict[str, Any]], Dict[str, Any]
    parts = prompt_syntax._clip_parts(clip) if not family else None
    if not family and parts is None:
        raise CannotRead("Where the words acted can be shown for %s only." % NAMED)
    for one, start, stop in prompt_syntax.ranges(text or "", steps):
        if parts is not None or family == "zimage":
            one = prompt_syntax.NEGATIVE_WEIGHT.sub("", one)
        if one not in done:
            if parts is not None:
                done[one] = _read_clip(parts, one)
            elif family == "anima":
                done[one] = _read_weighted(clip.tokenizer.t5xxl, prompt_syntax._plain(one))
            else:
                own = clip.tokenizer
                done[one] = _read_template(getattr(own, own.clip), own.llama_template, prompt_syntax._plain(one))
        units, length = done[one]
        made.append({"share": (start, stop), "units": units, "length": length})
    return made


# ------------------------------------------------------------ the capture

def scores(q, k, heads, split, bias=None, scale=None, rows=None):
    """How much each query looks at each key, the mean of the heads, for one row of a call:
    (queries, keys). split: q and k come cut into heads (heads, tokens, size), else (tokens,
    heads * size). rows: only these queries (first, count)."""
    import torch

    if not split:
        q = q.reshape(q.shape[0], heads, -1).transpose(0, 1)
        k = k.reshape(k.shape[0], heads, -1).transpose(0, 1)
    if rows is not None:
        q = q[:, rows[0]:rows[0] + rows[1]]
        if bias is not None and bias.shape[-2] > 1:
            bias = bias[..., rows[0]:rows[0] + rows[1], :]
    factor = float(scale) if scale is not None else q.shape[-1] ** -0.5
    if bias is not None:
        bias = bias.float()
        while bias.ndim > 2:
            bias = bias[0]

    def of(queries, keys):
        found = torch.matmul(queries.float() * factor, keys.float().transpose(-1, -2))
        return torch.softmax(found if bias is None else found + bias, dim=-1)

    if q.shape[0] * q.shape[1] * k.shape[1] <= MOST_AT_ONCE:
        return of(q, k).mean(0)
    total = None
    for head in range(q.shape[0]):
        one = of(q[head], k[head])
        total = one if total is None else total.add_(one)
    return total / q.shape[0]


class Capture(object):
    """The maps of one pass. Used once: read_words() of the prompt and of its regions, attach()
    on every model of the pass, the pass, finish()."""

    def __init__(self, family=""):
        # type: (str) -> None
        self.family = family or ""
        self.texts = []    # type: List[Dict[str, Any]]
        self.inside = []   # type: List[Dict[str, Any]]  # the words of each region
        self.regions = None  # type: Any
        self.asked = 0     # steps the sampler asked for
        self.read = 0      # steps the model worked out
        self._sums = {}    # type: Dict[Tuple[int, Tuple[int, int]], Any]
        self._weights = {} # type: Dict[Tuple[int, Tuple[int, int]], float]
        self._mine = {}    # type: Dict[Any, Tuple[int, int]]  # uuid -> (text, tokens)
        self._seen = set()  # type: set
        self._most = 0
        self._call = None  # type: Optional[Dict[str, Any]]

    def __deepcopy__(self, memo):
        return self

    # -------------------------------------------------------- putting it on

    def attach(self, model):
        """`model`, a clone with the capture on it, after everything else a pass puts there."""
        from comfy.patcher_extension import WrappersMP

        model = model.clone()
        model.add_wrapper_with_key(WrappersMP.OUTER_SAMPLE, "nyxdiffusion_word_maps", self._begin)
        model.add_wrapper_with_key(WrappersMP.PREDICT_NOISE, "nyxdiffusion_word_maps", self._step)
        model.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "nyxdiffusion_word_maps", self._pass)
        if self.family not in JOINT:
            model.set_model_attn2_patch(self._mark_dit if self.family else self._mark)
        options = model.model_options.setdefault("transformer_options", {})
        options["optimized_attention_override"] = self._override(options.get("optimized_attention_override"))
        if self.regions is not None:
            self.regions.watch = self.watch
        return model

    def let_go(self):
        if self.regions is not None:
            self.regions.watch = None

    def _begin(self, executor, *args, **kwargs):
        """OUTER_SAMPLE: which text of the schedule each positive conditioning is."""
        guider = executor.class_obj
        halves = bool(((guider.model_options or {}).get("transformer_options") or {}).get(prompt_syntax.NEGPIP_KEY))
        shares = [tuple(one["share"]) for one in self.texts]
        for cond in guider.conds.get("positive") or []:
            share = tuple(cond.get(prompt_syntax.STEPS_KEY) or ())
            number = shares.index(share) if share in shares else 0
            words = cond.get("cross_attn")
            length = 0 if words is None else int(words.shape[1]) // (2 if halves else 1)
            self._mine[cond["uuid"]] = (number, length)
        return executor(*args, **kwargs)

    def _step(self, executor, *args, **kwargs):
        """PREDICT_NOISE: a step begins; in it each text counts once."""
        self._seen = set()
        self.asked += 1
        before = self.read
        try:
            return executor(*args, **kwargs)
        finally:
            self.read = min(self.read, before + 1)

    def _pass(self, executor, *args, **kwargs):
        """DIFFUSION_MODEL: which rows of this call are the positive words'. What a call gives is
        added to the maps when it is over, and only when it went through as many layers as a whole
        one: DeepCache leaves out most of them."""
        options = kwargs.get("transformer_options") or next((one for one in args if isinstance(one, dict) and "cond_or_uncond" in one), {})
        uuids = list(options.get("uuids") or [])
        rows = []
        for place, uuid in enumerate(uuids):
            if uuid in self._mine and uuid not in self._seen:
                self._seen.add(uuid)
                rows.append((place,) + self._mine[uuid])
        if not rows:
            return executor(*args, **kwargs)
        x = args[0]
        self._call = {"rows": rows, "of": len(uuids), "marked": False, "layers": 0, "sums": {}, "weights": {},
                      "grid": (int(math.ceil(x.shape[-2] / 2.0)), int(math.ceil(x.shape[-1] / 2.0))),
                      "multiple": int(getattr(executor.class_obj, "pad_tokens_multiple", None) or 1)}
        try:
            out = executor(*args, **kwargs)
            self._keep(self._call)
            return out
        finally:
            self._call = None

    def _keep(self, call):
        if not call["layers"] or call["layers"] < self._most:
            return
        if call["layers"] > self._most:  # the ones before were not whole
            self._most = call["layers"]
            self._sums, self._weights, self.read = {}, {}, 0
        for key, value in call["sums"].items():
            self._sums[key] = self._sums[key] + value if key in self._sums else value
            self._weights[key] = self._weights.get(key, 0.0) + call["weights"][key]
        self.read += 1

    # -------------------------------------------------------- the attention

    def _mark(self, n, context, value, extra_options):
        if self._call is not None:
            self._call["marked"] = True
        return n, context, value

    def _mark_dit(self, q, k, v, pe=None, attn_mask=None, extra_options=None):
        if self._call is not None:
            self._call["marked"] = True
        return {"q": q, "k": k, "v": v, "pe": pe}

    def _override(self, previous):
        """ComfyUI's optimized_attention_override: the call as it was, read first."""
        def override(func, q, k, v, heads, mask=None, **kwargs):
            call = self._call
            options = kwargs.get("transformer_options") or {}
            mine = call is not None and (options.get("block_type") in ("double", "single") if self.family in JOINT else call["marked"])
            if mine:
                call["marked"] = False
                if self.regions is None:
                    self._add(q, k, heads, bool(kwargs.get("skip_reshape")), mask, options, scale=kwargs.get("scale"))
            if previous is not None:
                out = previous(func, q, k, v, heads, mask=mask, **kwargs)
            else:
                out = func(q, k, v, heads, mask=mask, **kwargs)
            if mine:
                call["marked"] = False
            return out
        return override

    def watch(self, q, k, heads, bias, options, base=None):
        """What nyxdiffusion.regions tells of an attention it makes itself. base: on a UNet, how
        many of the keys are the prompt's own; the regions' follow."""
        if self._call is None or (self.family in JOINT and options.get("block_type") not in ("double", "single")):
            return
        self._call["marked"] = False
        self._add(q, k, heads, q.ndim == 4, bias, options, base=base)

    def _add(self, q, k, heads, split, bias, options, base=None, scale=None):
        import torch

        call = self._call
        if self.family:
            grid = call["grid"]
        else:
            shape = options.get("activations_shape") or ()
            grid = tuple(int(one) for one in shape[-2:])
        size = grid[0] * grid[1] if len(grid) == 2 else 0
        axis = 2 if split else 1
        queries, keys = q.shape[axis], k.shape[axis]
        each = q.shape[0] // call["of"]
        told = False
        for place, number, length in call["rows"]:
            row = (place + 1) * each - 1  # the pictures of references stand before the one made
            text = keys
            rows = None
            if self.family in JOINT:
                text = max(512, length) if self.family == "flux2klein" else length + (-length) % call["multiple"]
                if queries < text + size or keys < text + size:
                    continue
                rows = (text, size)
            elif queries != size:
                continue
            own = bias
            if bias is not None and bias.ndim == 4:
                own = bias[row if bias.shape[0] > 1 else 0]
            if own is not None and own.dtype == torch.bool:
                own = torch.zeros_like(own, dtype=torch.float32).masked_fill(~own, float("-inf"))
            found = scores(q[row], k[row], heads, split, own, scale, rows)[:, :text]
            if not self.family:
                found = self._folded(found, length, keys if base is None else base)
            key = (number, grid)
            found = found.transpose(0, 1)
            if key in call["sums"] and call["sums"][key].shape != found.shape:
                continue
            call["sums"][key] = call["sums"][key] + found if key in call["sums"] else found.clone()
            call["weights"][key] = call["weights"].get(key, 0.0) + 1.0
            told = True
        if told:
            call["layers"] += 1

    @staticmethod
    def _folded(found, length, base):
        """ComfyUI repeats the shorter of two texts of one call to the length of the longer: the
        repeated keys' shares are added up."""
        import torch

        if not length or base <= length or base % length:
            return found
        own = found[:, :base].reshape(found.shape[0], base // length, length).sum(1)
        return torch.cat([own, found[:, base:]], 1)

    # -------------------------------------------------------- the maps

    def _starts(self, number):
        # type: (int) -> List[int]
        """Where the tokens of the base's words and of each region's begin among the keys."""
        length = self.texts[number]["length"]
        if self.regions is None:
            if self.family == "flux2klein":
                return [max(0, 512 - length)]
            return [0]
        if not self.family:
            own = max((tokens for text, tokens in self._mine.values() if text == number), default=length)
            starts = [0]
            for slot in self.regions.slots:
                starts.append(own)
                own += slot
            return starts
        owners = self.regions.owners[0]
        found = [owners.index(one) if one in owners else len(owners) for one in range(len(self.inside))]
        return [found[0] - length] + found

    def finish(self):
        # type: () -> Dict[str, Any]
        """{"grid": (columns, rows), "steps": (read, asked), "words": [{"text", "tag", "region",
        "known", "share", "peak"}], "maps": a tensor (words, rows, columns) of floats}. region: 0
        for the prompt itself. peak: how high the map gets, against the middle one of the words."""
        import torch
        import torch.nn.functional as F

        self.let_go()
        if not self._sums or not self.texts:
            raise RuntimeError("The model told nothing of where it looked: the words of this picture cannot be shown.")
        finest = max((grid for _, grid in self._sums), key=lambda grid: grid[0] * grid[1])
        whole = {}  # type: Dict[int, Any]
        for (number, grid), value in self._sums.items():
            one = value.float().reshape(1, value.shape[0], grid[0], grid[1])
            if grid != finest:
                one = F.interpolate(one, size=finest, mode="bicubic", align_corners=False).clamp(min=0)
            whole[number] = whole[number] + one[0] if number in whole else one[0]
        layers = sum(self._weights.values()) or 1.0
        words = []  # type: List[Dict[str, Any]]
        maps = []   # type: List[Any]
        for number in sorted(whole):
            starts = self._starts(number)
            lists = [self.texts[number]["units"]] + [one["units"] for one in self.inside]
            at, met = 0, {}  # type: int, Dict[Any, int]
            for region, (start, units) in enumerate(zip(starts, lists)):
                for unit in units:
                    places = [start + place for place in unit["places"] if start + place < whole[number].shape[0]]
                    if not places:
                        continue
                    value = whole[number][places].mean(0) / layers
                    name = (region, unit["text"].lower())
                    met[name] = met.get(name, 0) + 1
                    # The same word in another text of the schedule is one word, with both maps.
                    same = next((index for index, one in enumerate(words) if one["_name"] == name + (met[name],)), None)
                    if same is not None:
                        maps[same] = maps[same] + value
                        words[same]["share"] = (min(words[same]["share"][0], self.texts[number]["share"][0]),
                                                max(words[same]["share"][1], self.texts[number]["share"][1]))
                        at = same + 1
                        continue
                    words.insert(at, {"text": unit["text"], "tag": unit["tag"], "region": region, "known": unit["known"],
                                      "share": self.texts[number]["share"], "_name": name + (met[name],)})
                    maps.insert(at, value)
                    at += 1
        if not words:
            raise CannotRead("The prompt of this picture has no words to show.")
        stacked = torch.stack(maps)
        highest = stacked.flatten(1).max(1).values
        middle = float(highest.median()) or 1.0
        for one, peak in zip(words, highest):
            one.pop("_name")
            one["peak"] = round(float(peak) / middle, 4)
        return {"grid": (finest[1], finest[0]), "steps": (self.read, self.asked), "words": words, "maps": stacked.cpu()}


def picture_of(maps):
    """One grey picture of all the maps, one under another, each to its own highest place."""
    from PIL import Image

    flat = maps.flatten(1)
    low, high = flat.min(1).values[:, None, None], flat.max(1).values[:, None, None]
    grey = ((maps - low) / (high - low).clamp(min=1e-12) * 255.0).round().clamp(0, 255).byte()
    count, rows, columns = grey.shape
    return Image.frombytes("L", (columns, rows * count), bytes(grey.reshape(rows * count, columns).numpy().tobytes()))
