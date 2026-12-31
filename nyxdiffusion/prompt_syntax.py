"""The A1111 family's prompt syntax on NyxDiffusion's engine and ComfyUI.

Words written for AUTOMATIC1111, Forge or reForge mean the same here:

- prompt editing over the steps, [a:b:when], [a:when] and [a::when], and alternation, [a|b];
- on the models with a CLIP text encoder (SD 1.x, SD 2.x, SDXL), the way those hosts read
  the words: (word), [word] and (word:1.3) weights, BREAK, the prompt cut into chunks of 75
  tokens (moved back to a comma when one is near), and the weights put on as their
  "Original" emphasis does (the encoder's output times the weight, its mean then brought
  back), so a prompt from reForge or Civitai gives the same picture.

Which reading a model gets is settled when it runs, by its text encoder: one of CLIP's kind
gets the A1111 family's; any other (the language models of the diffusion transformers)
keeps ComfyUI's, as it has no chunks of 75 tokens to begin with. Editing and alternation
work on every model.

On those same CLIP models also, as there:

- an embedding (textual inversion) in the words, by its file's name alone as the A1111 family
  writes it or as ComfyUI's embedding:NAME: its vectors stand among the tokens, never cut in
  two by a chunk, with the weight of the words they are in. On other models embedding:NAME is
  ComfyUI's;
- a AND b:0.3 (Composable Diffusion): each part is a prompt of its own, and the picture goes
  from the negative towards each by its weight: u + CFG x (w1 (c1 - u) + w2 (c2 - u)). Other
  models read AND as a word: it is one in the texts they write into pictures.

What of the words had to be left out is said (encode's `said`).

The parser of the editing syntax follows the grammar of AUTOMATIC1111's
modules/prompt_parser.py (written there with lark, here by hand, so nothing more is
installed); parse_attention, the chunking of tokenize_line and the "Original" emphasis are
ported from modules/prompt_parser.py, sd_hijack_clip.py and sd_emphasis.py of
stable-diffusion-webui (AGPL-3.0, as NyxDiffusion), with reForge's (word:xN) repeat.

NegPiP (hako-mikan's sd-webui-negpip, AGPL-3.0), on the same CLIP models: a tag with a
negative weight, (word:-1), is taken out of the words and encoded on its own at the size of
its weight; its tokens are added to the cross-attention's context with the key as it is and
the value turned over, so the picture moves away from what the tag shows while the tag is
still attended to. The context carries keys and values side by side, row by row (as
ComfyUI-ppm's port does), so a batch that ComfyUI joins keeps them paired; ControlNet gets
the plain context.

NegPiP on the models whose text encoder is a language model (ComfyUI-ppm's and
sd-webui-negpip's ways): the tag's tokens are attended to with their values turned over and
scaled, which the model's own weighting cannot do. On Anima the weight goes to its adapter
as its size and the tag's tokens get their values turned over in the cross-attention
(ComfyUI-ppm); on Z-Image, which has no weights, the tag is encoded on its own and put into
the text before the chat template's end, its tokens' values multiplied by the weight times
a gain in the attention of text and picture together, not in the text's own refiner,
where it would be taken away twice and turn round (sd-webui-negpip); there only the
picture's queries read it turned, so the text the next blocks get stays as it is. Each conditioning carries
one factor per text token (VALUES_KEY); the model gets it as a conditioning of its own, so
a batch of positive and negative keeps each its own. On other models a negative weight is
ComfyUI's.

Cutoff (hnmr293's sd-webui-cutoff, MIT), on the same CLIP models: a colour word is kept on
the thing it is written for. The words are read in parts between commas; for the tokens of
each part with a colour, the words are encoded again with the colours of the other parts
replaced by "_", and those tokens' rows are moved that far (the weight) towards the new
ones, so "blue hair, red shoes" does not give blue shoes. The colours are found in the words
by themselves.

Step ranges: each text of a prompt's schedule is a conditioning of its own marked with the
share of the steps it covers (STEPS_KEY). A wrapper of the sampler (place_steps) turns the
shares into noise levels on the very schedule the run has, so a text changes at the step
the A1111 family changes it. A finish (hires) runs on the last text of each schedule, as
there.
"""
import math
import os
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from . import ideogram

NEGPIP_KEY = "nyxdiffusion_negpip"         # the tokens of the negative-weight tags, (1, n, C)
STEPS_KEY = "nyxdiffusion_steps"            # (start, stop): shares of the steps, stop not included
FULL_SIGMAS_KEY = "nyxdiffusion_full_sigmas"  # transformer_options: the whole schedule a part runs on
CALLS_KEY = "nyxdiffusion_calls"              # transformer_options: how often the sampler asks the model in a step, where not once
CALLED_KEY = "nyxdiffusion_called"            # transformer_options: the calls of the run so far
# The samplers of the A1111 family that ask the model twice in each step ("second_order" there). It counts the
# steps of a prompt by those calls, so [a:b:10] of 20 steps changes at the fifth, and [a|b] within each step.
TWO_CALLS = ("heun", "dpm_2", "dpm_2_ancestral", "dpmpp_2s_ancestral", "dpmpp_sde", "dpmpp_sde_gpu", "restart")
VALUES_KEY = "nyxdiffusion_negpip_values"     # language-model encoders: each text token's factor
VALUES_COND = "c_nyxdiffusion_negpip_values"  # the same, as the model's conditioning
AND_KEY = "nyxdiffusion_and"                  # (which part of an AND, its weight)
JOINT_KEY = "nyxdiffusion_negpip_joint"       # transformer_options: Z-Image's (text, picture) tokens
# Z-Image's chat template around the words: "<|im_start|>user\n" and
# "<|im_end|>\n<|im_start|>assistant\n", kept in its conditioning.
ZIMAGE_HEAD, ZIMAGE_TAIL = 3, 5
# How far a weight of -1 goes on each, measured so that -1 takes the tag away and does not yet
# give its opposite.
GAIN = {"anima": 1.0, "zimage": 3.0}
CHUNK = 75
COMMA_BACKTRACK = 20


# ComfyUI's embedding:NAME. Its colon is no colon of this syntax: it is held under another sign while
# the words are read, as in [embedding:a:embedding:b:0.5] and (embedding:a:1.2).
HELD = "\ue000"
_PREFIX = re.compile(r"(?<![\w])embedding:(?=[^\s:])", re.IGNORECASE)
_EMBEDDING = re.compile(r"(?<![\w])embedding%s([^\s,<\[]+)" % HELD, re.IGNORECASE)


def _held(text):
    # type: (Optional[str]) -> str
    """The words with the colon of each embedding:NAME held, and a folder of it with "/": a "\\" is no letter here."""
    text = _PREFIX.sub("embedding" + HELD, text or "")
    return re.sub(r"embedding%s[^\s,<\[]+" % HELD, lambda found: re.sub(r"\\(?![()\[\]\\])", "/", found.group(0)), text, flags=re.IGNORECASE)


def _freed(text):
    # type: (str) -> str
    return text.replace(HELD, ":")


# ------------------------------------------------------------ AND

_AND = re.compile(r"\bAND\b")
_AND_WEIGHT = re.compile(r"\s*:\s*([-+]?(?:\d+\.?|\d*\.\d+))\s*$")


def subprompts(text):
    # type: (Optional[str]) -> List[Tuple[str, float]]
    """The parts of "a AND b:0.3" with their weights, as the A1111 family's get_multicond_prompt_list
    splits them; words without AND are one part, a number at their end a part of them."""
    parts = _AND.split(text or "")
    if len(parts) < 2:
        return [(text or "", 1.0)]
    made = []
    for part in parts:
        weight = _AND_WEIGHT.search(part)
        made.append((part[:weight.start()] if weight else part, float(weight.group(1)) if weight else 1.0))
    return made


def has_and(text):
    # type: (Any) -> bool
    return bool(_AND.search(str(text or "")))


def _composed(executor, model, conds, x, timestep, options, *args, **kwargs):
    """ComfyUI's CALC_COND_BATCH wrapper: the parts of an AND put together. The parts with a weight above 0
    are averaged by the core, by their strength (place_steps); those below 0 are asked for apart."""
    parts = [one for one in (conds[0] or []) if AND_KEY in one] if conds else []
    if not parts:
        return executor(model, conds, x, timestep, options, *args, **kwargs)
    weights = dict(one[AND_KEY] for one in parts)
    towards = [one for one in parts if one[AND_KEY][1] > 0]
    away = [one for one in parts if one[AND_KEY][1] < 0]
    lead = towards or away
    out = list(executor(model, [lead or None] + list(conds[1:]), x, timestep, options, *args, **kwargs))
    if len(conds) < 2 or conds[1] is None:
        return out  # asked for alone (a guidance's own pass): what the parts give together
    nothing = out[1]
    if not lead:
        return [nothing] + out[1:]
    size = sum(weight for weight in weights.values() if weight > 0) if towards else sum(weights.values())
    made = nothing + size * (out[0] - nothing)
    if towards and away:
        against = executor(model, [away], x, timestep, options, *args, **kwargs)[0]
        made = made + sum(weight for weight in weights.values() if weight < 0) * (against - nothing)
    return [made] + out[1:]


# ------------------------------------------------------------ editing and alternation

class _Unparsed(Exception):
    pass


NUMBER = re.compile(r"\s*([+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?))\s*\]")
SPECIAL = "\\[]():|"


def _sequence(text, at, top):
    # type: (str, int, bool) -> Tuple[List[Any], int]
    """The parts from `at` up to a character this level does not take. At the top, a bracket
    that opens nothing whole is kept as it is, as the grammar's stray brackets; "|" there is
    not in the grammar at all."""
    parts = []  # type: List[Any]
    size = len(text)
    while at < size:
        char = text[at]
        if char not in SPECIAL or char == "\\":
            start = at
            while at < size and (text[at] not in SPECIAL or text[at] == "\\"):
                if text[at] == "\\":
                    if at + 1 >= size:
                        raise _Unparsed()
                    at += 2
                else:
                    at += 1
            parts.append(text[start:at])
            continue
        if char in "([":
            made = _bracket(text, at)
            if made is not None:
                parts.append(made[0])
                at = made[1]
                continue
            if not top:
                return parts, at
            parts.append(char)
            at += 1
            continue
        if not top:
            return parts, at
        if char == "|":
            raise _Unparsed()
        parts.append(char)
        at += 1
    return parts, at


def _bracket(text, at):
    # type: (str, int) -> Optional[Tuple[Any, int]]
    size = len(text)
    if text[at] == "(":
        inner, end = _sequence(text, at + 1, False)
        if end < size and text[end] == ")":
            return ("text", ["("] + inner + [")"]), end + 1
        if end < size and text[end] == ":":
            weight, close = _sequence(text, end + 1, False)
            if close < size and text[close] == ")":
                return ("text", ["("] + inner + [":"] + weight + [")"]), close + 1
        return None
    inner, end = _sequence(text, at + 1, False)
    if end >= size:
        return None
    if text[end] == "]":
        return ("text", ["["] + inner + ["]"]), end + 1
    if text[end] == "|":
        options = [inner]
        while end < size and text[end] == "|":
            option, end = _sequence(text, end + 1, False)
            options.append(option)
        if end < size and text[end] == "]":
            return ("alternate", options), end + 1
        return None
    if text[end] == ":":
        number = NUMBER.match(text, end + 1)
        if number is not None:
            return ("scheduled", None, inner, number.group(1)), number.end()
        after, colon = _sequence(text, end + 1, False)
        if colon < size and text[colon] == ":":
            number = NUMBER.match(text, colon + 1)
            if number is not None:
                return ("scheduled", inner, after, number.group(1)), number.end()
    return None


def _walk(parts, found):
    # type: (List[Any], List[Any]) -> None
    for part in parts:
        if isinstance(part, tuple):
            found.append(part)
            if part[0] == "text":
                _walk(part[1], found)
            elif part[0] == "alternate":
                for option in part[1]:
                    _walk(option, found)
            else:
                _walk(part[1] or [], found)
                _walk(part[2], found)


def _render(parts, step, whens):
    # type: (List[Any], int, Dict[int, int]) -> str
    out = []
    for part in parts:
        if not isinstance(part, tuple):
            out.append(part)
        elif part[0] == "text":
            out.append(_render(part[1], step, whens))
        elif part[0] == "alternate":
            options = part[1]
            out.append(_render(options[(step - 1) % len(options)], step, whens))
        else:
            out.append(_render(part[1] or [], step, whens) if step <= whens[id(part)] else _render(part[2], step, whens))
    return "".join(out)


def calls_of(sampler):
    # type: (Any) -> int
    """How many steps of a prompt's schedule one step of the sampler is."""
    return 2 if sampler in TWO_CALLS else 1


def schedule(prompt, steps, hires=None):
    # type: (str, int, Optional[int]) -> List[Tuple[int, str]]
    """[(end_at_step, text)] as the A1111 family's get_learned_conditioning_prompt_schedules
    gives it: a text is used while the step (counted from 0) is at most its end_at_step and
    above the one before's. A prompt the grammar does not take is one text. hires: the steps of
    the second pass of Hires fix, when the schedule is that pass's: a share counts from 1.0 on
    there ([a:b:1.5] changes half-way), a step from the first pass's `steps` on."""
    if _PREFIX.search(prompt):
        return [(end, _freed(text)) for end, text in schedule(_held(prompt), steps, hires)]
    before = 0 if hires is None else int(steps)
    steps = max(1, int(steps if hires is None else hires))
    try:
        parts, end = _sequence(prompt, 0, True)
    except _Unparsed:
        return [(steps, prompt)]
    if end != len(prompt):
        return [(steps, prompt)]
    found = []  # type: List[Any]
    _walk(parts, found)
    ends = {steps}
    whens = {}  # type: Dict[int, int]
    for part in found:
        if part[0] == "scheduled":
            value = float(part[3])
            value = (value - (0.0 if hires is None else 1.0)) * steps if "." in part[3] else value - before
            when = min(steps, int(value))
            whens[id(part)] = when
            if when >= 1:
                ends.add(when)
        elif part[0] == "alternate":
            ends.update(range(1, steps + 1))
    return [(end_at, _render(parts, end_at, whens)) for end_at in sorted(ends)]


def ranges(prompt, steps, hires=None):
    # type: (str, int, Optional[int]) -> List[Tuple[str, float, float]]
    """(text, start, stop) for each text of the schedule, start and stop shares of the steps
    (stop not included). The same text in a row is one range. hires: as schedule()'s."""
    texts = schedule(prompt, steps, hires)
    steps = max(1, int(steps if hires is None else hires))
    made = []  # type: List[Tuple[str, float, float]]
    before = -1
    for end_at, text in texts:
        start, stop = before + 1, min(steps, end_at + 1)
        before = end_at
        if stop <= start:
            continue
        if made and made[-1][0] == text:
            made[-1] = (text, made[-1][1], stop / float(steps))
        else:
            made.append((text, start / float(steps), stop / float(steps)))
    if made:
        made[-1] = (made[-1][0], made[-1][1], 1.0)
    return made


# ------------------------------------------------------------ weights (A1111 family)

def number_of(weight):
    # type: (str) -> float
    """The weight of (words:1.2); one written as no number can be (1.2.3) is said."""
    try:
        return float(weight)
    except ValueError:
        raise RuntimeError("The weight %s in the prompt is not a number. Write it like (words:1.2)." % weight)


ATTENTION = re.compile(r"""
\\\(|
\\\)|
\\\[|
\\]|
\\\\|
\\|
\(|
\[|
:\s*(x?[+-]?[.\d]+)\s*\)|
\)|
]|
[^\\()\[\]:]+|
:
""", re.X)
BREAK = re.compile(r"\s*\bBREAK\b\s*", re.S)


def parse_attention(text):
    # type: (str) -> List[List[Any]]
    """[[text, weight]] as the A1111 family's parse_prompt_attention gives them; BREAK is
    ["BREAK", -1]."""
    res = []  # type: List[List[Any]]
    round_brackets = []  # type: List[int]
    square_brackets = []  # type: List[int]

    def multiply_range(start, multiplier):
        for position in range(start, len(res)):
            res[position][1] *= multiplier

    for found in ATTENTION.finditer(text):
        part = found.group(0)
        weight = found.group(1)
        if part.startswith("\\"):
            res.append([part[1:], 1.0])
        elif part == "(":
            round_brackets.append(len(res))
        elif part == "[":
            square_brackets.append(len(res))
        elif weight is not None and round_brackets:
            if weight.lower().startswith("x"):
                value = number_of(weight[1:])
                start = round_brackets.pop()
                segment = res[start:]
                count = max(1, int(abs(value)))
                tail = (abs(value) % 1) + (abs(value) >= 1)
                res[start:] = [[piece, mult] for _ in range(count) for piece, mult in segment]
                if tail > 1e-4:
                    for one in res[-len(segment):]:
                        one[1] *= tail
                if value < 0:
                    multiply_range(start, -1.0)
            else:
                multiply_range(round_brackets.pop(), number_of(weight))
        elif part == ")" and round_brackets:
            multiply_range(round_brackets.pop(), 1.1)
        elif part == "]" and square_brackets:
            multiply_range(square_brackets.pop(), 1 / 1.1)
        else:
            for number, piece in enumerate(re.split(BREAK, part)):
                if number > 0:
                    res.append(["BREAK", -1])
                res.append([piece, 1.0])
    for position in round_brackets:
        multiply_range(position, 1.1)
    for position in square_brackets:
        multiply_range(position, 1 / 1.1)
    if not res:
        res = [["", 1.0]]
    merged = [list(res[0])]
    for piece, weight in res[1:]:
        if abs(weight - merged[-1][1]) < 1e-4:
            merged[-1][0] += piece
        else:
            merged.append([piece, weight])
    return merged


def chunks(parsed, tokenized, start, end, comma):
    # type: (List[List[Any]], List[List[int]], int, int, Optional[int]) -> List[Tuple[List[int], List[float]]]
    """(tokens, multipliers) of 77 each, as the A1111 family's tokenize_line cuts them:
    75 tokens a chunk between the start and end tokens, padded with the end token; BREAK
    begins a new chunk; at a full chunk the words after a comma no more than 20 tokens back
    go on to the next one. An Embedding among the ids takes a place for each of its vectors, all
    in one chunk."""
    made = []  # type: List[Tuple[List[int], List[float]]]
    tokens, mults = [], []  # type: List[int], List[float]
    last_comma = [-1]

    def next_chunk():
        add = CHUNK - len(tokens)
        made.append(([start] + tokens + [end] * add + [end], [1.0] + mults + [1.0] * add + [1.0]))
        del tokens[:]
        del mults[:]
        last_comma[0] = -1

    for ids, (text, weight) in zip(tokenized, parsed):
        if text == "BREAK" and weight == -1:
            next_chunk()
            continue
        for token in ids:
            vectors = token.vectors if isinstance(token, Embedding) else None
            if comma is not None and vectors is None and token == comma:
                last_comma[0] = len(tokens)
            elif len(tokens) == CHUNK and last_comma[0] != -1 and len(tokens) - last_comma[0] <= COMMA_BACKTRACK:
                cut = last_comma[0] + 1
                moved, moved_mults = tokens[cut:], mults[cut:]
                del tokens[cut:]
                del mults[cut:]
                next_chunk()
                tokens.extend(moved)
                mults.extend(moved_mults)
            if len(tokens) == CHUNK or (vectors is not None and len(tokens) + len(vectors) > CHUNK and tokens):
                next_chunk()
            if vectors is None:
                tokens.append(token)
                mults.append(float(weight))
            else:
                tokens.extend(vectors[:CHUNK])
                mults.extend([float(weight)] * len(vectors[:CHUNK]))
    if tokens or not made:
        next_chunk()
    return made


# ------------------------------------------------------------ NegPiP

# sd-webui-negpip's minusgetter: (words:-N), no brackets or colon inside the words
NEGATIVE_WEIGHT = re.compile(r"\(((?:[^(:)\\]|\\.)*):\s*(-\d+(?:\.\d+)?)\s*\)")


def negative_targets(text):
    # type: (str) -> List[Tuple[str, float]]
    return [(found.group(1), float(found.group(2))) for found in NEGATIVE_WEIGHT.finditer(_held(text))
            if found.group(1) != "BREAK"]


def has_negative_weights(text):
    # type: (Any) -> bool
    return bool(NEGATIVE_WEIGHT.search(_held(str(text or ""))))


def _negpip_rows(clip, parts, targets):
    """The tokens of each tag, as sd-webui-negpip has them: "(words:N)" with N the size of
    the weight encoded as the A1111 family does, its tokens and the end token after them."""
    import torch

    rows = []
    for words, weight in targets:
        conditioning = _encode_a1111(clip, parts, "(%s:%s)" % (words, -weight))
        count = sum(len(one.vectors) if isinstance(one, Embedding) else 1
                    for piece, mult in parse_attention(words) if not (piece == "BREAK" and mult == -1) for one in _pieces(parts, parts[0], piece))
        rows.append(conditioning[0][0][:, 1:count + 2])
    return torch.cat(rows, dim=1) if rows else None


# ------------------------------------------------------------ Cutoff

# The colour words Cutoff keeps on their things, found in the words by themselves.
COLOURS = ("red", "blue", "green", "yellow", "pink", "purple", "orange", "black", "white", "grey", "gray",
           "brown", "silver", "gold", "golden", "blonde", "aqua", "cyan", "magenta", "violet", "beige",
           "crimson", "navy", "teal", "turquoise", "lavender", "maroon", "scarlet", "indigo", "emerald")
_COLOUR = re.compile(r"\b(%s)\b" % "|".join(COLOURS), re.I)
CUTOFF_PAD = "_"


def cutoff_targets(text):
    # type: (str) -> List[str]
    """The colour words of `text`, as written, each once."""
    return list(dict.fromkeys(found.group(1) for found in _COLOUR.finditer(text or "")))


def _cutoff_parts(text, targets, count):
    # type: (str, List[str], Callable[[str], int]) -> Tuple[List[str], List[str]]
    """The parts of `text` between commas, as they are and with the targets replaced by as
    many "_" as they have tokens (sd-webui-cutoff's CutoffPrompt)."""
    patterns = [(re.compile(r"\b" + re.escape(one) + r"\b"), " " + " ".join([CUTOFF_PAD] * count(one)) + " ") for one in targets]
    base = text.split(",")
    cut = []
    for part in base:
        for pattern, padding in patterns:
            part = pattern.sub(padding, part)
        cut.append(part)
    return base, cut


def _token_parts(parts, text):
    # type: (List[Tuple[str, Any, Any]], str) -> List[int]
    """For each place of the encoded words (77 a chunk), the number of the comma-separated
    part its token belongs to; -1 for the start, end and pad tokens and the commas
    (sd-webui-cutoff's token_to_block)."""
    key, tokenizer, _ = parts[0]
    comma = _comma(tokenizer)
    edges = (tokenizer.start_token, tokenizer.end_token, getattr(tokenizer, "pad_token", None))
    found = []
    part = 0
    for ids, _ in _a1111_tokens(parts, text)[key]:
        for place, token in enumerate(ids):
            if place == 0 or place == len(ids) - 1 or token in edges:
                found.append(-1)
            elif comma is not None and token == comma:
                part += 1
                found.append(-1)
            else:
                found.append(part)
    return found


def _with_cutoff(clip, parts, text, conditioning, cutoff):
    """`conditioning` (the encoding of `text`) with Cutoff on: the rows of the tokens in a part
    with a colour moved towards the encoding without the other parts' colours ("strong": the
    other tokens towards the one without any)."""
    targets = cutoff_targets(text)
    if not targets:
        return conditioning
    import torch

    tokenizer = parts[0][1]
    base, cut = _cutoff_parts(text, targets, lambda one: len(_ids(tokenizer, one)))
    active = set(number for number in range(len(base)) if base[number] != cut[number])
    if len(active) < 2 and not cutoff.get("strong"):
        return conditioning
    places = {}  # type: Dict[str, List[int]]
    for place, number in enumerate(_token_parts(parts, text)):
        if number in active:
            words = ",".join(cut[one] if one in active and one != number else base[one] for one in range(len(base)))
        else:
            words = ",".join(cut) if cutoff.get("strong") else text
        places.setdefault(words, []).append(place)
    weight = float(cutoff.get("weight", 0.5))
    made = []
    for tensor, extra in conditioning:
        out = tensor.clone()
        for words, at in places.items():
            if words == text:
                continue
            other = _encode_a1111(clip, parts, words)[0][0].to(out)
            if other.shape != out.shape:
                continue
            index = torch.tensor(at, device=out.device)
            out[:, index] = torch.lerp(out[:, index], other[:, index], weight)
        made.append([out, extra])
    return made


# ------------------------------------------------------------ encoding

def _clip_parts(clip):
    # type: (Any) -> Optional[List[Tuple[str, Any, Any]]]
    """(key, tokenizer, encoder) of each of the model's text encoders when all are CLIP's
    kind (77 tokens, start and end tokens, the token-weight encoder), else None."""
    try:
        keys = list(clip.tokenize("").keys())
    except Exception:
        return None
    if not keys or any(key not in ("l", "g", "h") for key in keys):
        return None
    found = []
    for key in keys:
        tokenizer = getattr(clip.tokenizer, "clip_" + key, None)
        encoder = getattr(clip.cond_stage_model, "clip_" + key, None)
        if tokenizer is None or encoder is None or getattr(tokenizer, "max_length", None) != CHUNK + 2 \
                or getattr(tokenizer, "start_token", None) is None or getattr(tokenizer, "end_token", None) is None \
                or not hasattr(encoder, "encode_token_weights"):
            return None
        found.append((key, tokenizer, encoder))
    return found


def _ids(tokenizer, text):
    # type: (Any, str) -> List[int]
    ids = tokenizer.tokenizer(text)["input_ids"]
    return list(ids[getattr(tokenizer, "tokens_start", 1):-1])


class Vector(object):
    """One vector of an embedding, in the place of a token."""

    def __init__(self, value):
        # type: (Any) -> None
        self.value = value


class Embedding(object):
    """An embedding among the tokens of the words: its vectors for one text encoder."""

    def __init__(self, values):
        # type: (Any) -> None
        self.vectors = [Vector(one) for one in values]


def _embedding_files():
    # type: () -> List[str]
    """The files of the embeddings folders, given from their folder."""
    try:
        import folder_paths

        return list(folder_paths.get_filename_list("embeddings"))
    except Exception:  # noqa: BLE001 - no folder of them: no embeddings
        return []


class _Encoders(list):
    """_clip_parts() with the embeddings the words may name. An embedding is taken when it has vectors as wide as
    each of the text encoders reads; `missed`: those named as embedding:NAME that are not here or do not fit."""

    def __init__(self, parts):
        # type: (Sequence[Tuple[str, Any, Any]]) -> None
        list.__init__(self, parts)
        self.names = {}  # type: Dict[str, str]
        for file in _embedding_files():
            path = os.path.splitext(file.replace("\\", "/"))[0]
            self.names.setdefault(path.rsplit("/", 1)[-1], path)
        self.missed = []  # type: List[str]
        self._made = {}  # type: Dict[Tuple[str, bool], Optional[Dict[str, Embedding]]]
        self._starts = {}  # type: Dict[str, Dict[int, List[Tuple[List[int], str]]]]

    def vectors(self, name, bare=False):
        # type: (str, bool) -> Optional[Dict[str, Embedding]]
        """An embedding for each text encoder by its key, or None. bare: named by its file alone, as the A1111 family
        does, which takes one made for this kind of model only; ComfyUI takes an SDXL one's first half on SD 1.5 too."""
        if (name, bare) not in self._made:
            from comfy.sd1_clip import load_embed

            made = {}  # type: Optional[Dict[str, Embedding]]
            for key, tokenizer, _ in self:
                found = load_embed(name, tokenizer.embedding_directory, tokenizer.embedding_size, tokenizer.embedding_key) if tokenizer.embedding_directory else None
                if found is None or found.shape[-1] != tokenizer.embedding_size:
                    made = None
                    break
                made[key] = Embedding(found.reshape(-1, found.shape[-1]))
            if made and bare and len(self) == 1 and tokenizer.embedding_key == "clip_l":
                other = load_embed(name, tokenizer.embedding_directory, 1280, "clip_g")
                made = None if other is not None and other.shape[-1] == 1280 else made
            self._made[(name, bare)] = made
        return self._made[(name, bare)]

    def among(self, key, tokenizer, ids):
        # type: (str, Any, List[int]) -> List[Any]
        """The ids of words with the embeddings they name in their place (find_embedding_at_position)."""
        if not self.names:
            return ids
        if key not in self._starts:
            starts = self._starts[key] = {}
            for name, path in self.names.items():
                own = _ids(tokenizer, name)
                if own:
                    starts.setdefault(own[0], []).append((own, path))
            for one in starts.values():
                one.sort(key=lambda entry: -len(entry[0]))
        made, at = [], 0  # type: List[Any], int
        while at < len(ids):
            for own, path in self._starts[key].get(ids[at], ()):
                found = self.vectors(path, True) if ids[at:at + len(own)] == own else None
                if found:
                    made.append(found[key])
                    at += len(own)
                    break
            else:
                made.append(ids[at])
                at += 1
        return made


def _pieces(parts, part, text):
    # type: (Any, Tuple[str, Any, Any], str) -> List[Any]
    """The token ids of a piece of the words for one text encoder, an Embedding where the words name one."""
    key, tokenizer, _ = part
    if not isinstance(parts, _Encoders):
        return _ids(tokenizer, text)
    made, at = [], 0  # type: List[Any], int
    for found in _EMBEDDING.finditer(text):
        # A dot at its end is the sentence's; Windows would find the file with it too.
        name = found.group(1).rstrip(".") or found.group(1)
        after = found.group(1)[len(name):]
        vectors = parts.vectors(name)
        if vectors is None and name.rstrip(".;:!?)"):
            name = name.rstrip(".;:!?)")
            after = found.group(1)[len(name):]
            vectors = parts.vectors(name)
        made += parts.among(key, tokenizer, _ids(tokenizer, text[at:found.start()]))
        if vectors is None:
            parts.missed.append(name)
        else:
            made.append(vectors[key])
        made += _ids(tokenizer, after) if after else []
        at = found.end()
    return made + parts.among(key, tokenizer, _ids(tokenizer, text[at:]))


def _comma(tokenizer):
    # type: (Any) -> Optional[int]
    ids = _ids(tokenizer, ",")
    return ids[0] if len(ids) == 1 else None


def _a1111_tokens(parts, text):
    # type: (List[Tuple[str, Any, Any]], str) -> Dict[str, List[Tuple[List[int], List[float]]]]
    parsed = parse_attention(_held(text))
    made = {}
    for part in parts:
        key, tokenizer, _ = part
        tokenized = [[] if piece == "BREAK" and weight == -1 else _pieces(parts, part, piece) for piece, weight in parsed]
        cut = chunks(parsed, tokenized, tokenizer.start_token, tokenizer.end_token, _comma(tokenizer))
        if not getattr(tokenizer, "pad_with_end", True):
            # SD 2 and SDXL's second encoder: after the first end token, the pad token.
            cut = [(ids[:ids.index(tokenizer.end_token) + 1] + [tokenizer.pad_token] * (len(ids) - ids.index(tokenizer.end_token) - 1), mults)
                   for ids, mults in cut]
        made[key] = cut
    return made


class _Emphasis(object):
    """While on, each CLIP encoder runs on weights of 1 and puts the A1111 family's
    "Original" emphasis on: the output of each chunk times its multipliers, then scaled
    back to the mean it had. `means` holds, per encoder and chunk, the (before, after) mean
    to scale with: the mean over all the texts of a schedule, as those hosts take it over
    the batch they encode together; None takes each chunk's own."""

    def __init__(self, parts, multipliers, means=None, record=None):
        self.parts = parts
        self.multipliers = multipliers
        self.means = means
        self.record = record

    def __enter__(self):
        import torch

        for key, _, encoder in self.parts:
            def encode(pairs, key=key, encoder=encoder):
                plain = [[(pair[0], 1.0) + tuple(pair[2:]) for pair in chunk] for chunk in pairs]
                result = type(encoder).encode_token_weights(encoder, plain)
                out = result[0].clone()
                size = out.shape[-2] // max(1, len(pairs))
                for number in range(len(pairs)):
                    mults = self.multipliers[key][number] if number < len(self.multipliers[key]) else [1.0] * size
                    z = out[:, number * size:(number + 1) * size]
                    weighted = z * torch.tensor(mults[:size], dtype=z.dtype, device=z.device).reshape(1, -1, 1)
                    if self.record is not None:
                        self.record.setdefault((key, number), []).append((z.float().sum().item(), weighted.float().sum().item(), z.numel()))
                    if self.means is not None and (key, number) in self.means:
                        before, after = self.means[(key, number)]
                    else:
                        before, after = z.mean(), weighted.mean()
                    out[:, number * size:(number + 1) * size] = weighted * (before / after)
                return (out,) + tuple(result[1:])

            encoder.encode_token_weights = encode
        return self

    def __exit__(self, *exc):
        for _, _, encoder in self.parts:
            try:
                del encoder.encode_token_weights
            except AttributeError:
                pass
        return False


def _encode_a1111(clip, parts, text, means=None, record=None):
    # type: (Any, List[Tuple[str, Any, Any]], str, Any, Any) -> Any
    cut = _a1111_tokens(parts, text)
    tokens = dict((key, [[(token.value if isinstance(token, Vector) else token, 1.0) for token in ids] for ids, _ in chunks_of])
                  for key, chunks_of in cut.items())
    multipliers = dict((key, [mults for _, mults in chunks_of]) for key, chunks_of in cut.items())
    with _Emphasis(parts, multipliers, means, record):
        return clip.encode_from_tokens_scheduled(tokens)


def _empty_chunk_record(clip, parts, record):
    """The empty chunk the A1111 family encodes for a text with fewer chunks than another of
    its batch: start, then end tokens."""
    tokens = {}
    multipliers = {}
    for key, tokenizer, _ in parts:
        ids = [tokenizer.start_token] + [tokenizer.end_token] * (CHUNK + 1)
        if not getattr(tokenizer, "pad_with_end", True):
            ids = ids[:2] + [tokenizer.pad_token] * (len(ids) - 2)
        tokens[key] = [[(token, 1.0) for token in ids]]
        multipliers[key] = [[1.0] * len(ids)]
    with _Emphasis(parts, multipliers, None, record):
        clip.encode_from_tokens_scheduled(tokens)


def _plain(text):
    # type: (str) -> str
    """Words for an encoder that is not CLIP's kind: BREAK, which only cuts CLIP's chunks,
    left out."""
    return re.sub(BREAK, " ", text).strip()


def reads_weights(clip):
    # type: (Any) -> bool
    """Whether the model's text encoder takes (word:1.3) as a weight. The core turns that off for most encoders that
    read sentences (disable_weights), and the brackets and the number would reach the model as words."""
    try:
        told = clip.tokenize("(a:1.5)")
    except Exception:  # an encoder that wants more than words: left as the core has it
        return True

    def weighed(one):
        if isinstance(one, dict):
            return any(weighed(part) for part in one.values())
        if isinstance(one, tuple) and len(one) > 1 and isinstance(one[1], (int, float)):
            return one[1] != 1.0
        return isinstance(one, (list, tuple)) and any(weighed(part) for part in one)

    return weighed(told)


def weights_unread(text, below=True):
    # type: (Optional[str], bool) -> List[str]
    """What to say of the weights in words for a model that reads none (ideogram.bare takes them out)."""
    text = text or ""
    if ideogram.is_caption(text) or ideogram.bare(text, below) == text:
        return []
    gone = [words.strip() for words, _ in negative_targets(text)] if below else []
    return (["This model does not read weights: (word:1.3) was read as word."] if ideogram.bare(text, False) != text else []) \
        + ["A weight below 0 is not read by this model: “%s” was left out." % words for words in dict.fromkeys(gone)]


def still(text, steps, clip, said=None):
    # type: (str, int, Any, Optional[List[str]]) -> str
    """Words for an encoder that reads them with pictures, once for all the steps: as they are at the first step,
    with no BREAK and no weights the encoder would take for words."""
    if ideogram.is_caption(text):
        return text
    spans = ranges(text or "", steps)
    if len(spans) > 1 and said is not None:
        said.append("With reference images this model reads the prompt once: words that change over the steps stay as at the first one.")
    words = _plain(spans[0][0])
    return words if reads_weights(clip) else ideogram.bare(words)


def encode(clip, text, steps, cutoff=None, composed=False, said=None, hires=None):
    # type: (Any, str, int, Optional[Dict[str, Any]], bool, Optional[List[str]], Optional[int]) -> List[Any]
    """The conditioning of `text`: one entry per text of its schedule, marked with its share
    of the steps when there is more than one. cutoff: Cutoff's settings ("weight", "strong")
    when it is on; it works on CLIP models only. composed: AND parts the words, which the
    sampling puts together (with_steps); for the prompt alone, as in AUTOMATIC1111. said: gets
    what of the words was left out or read otherwise than the A1111 family does, in sentences.
    hires: as schedule()'s."""
    parts = _clip_parts(clip)
    if parts is not None:
        parts = _Encoders(parts)
        if composed and has_and(text):
            made = []
            for number, (one, weight) in enumerate(subprompts(text)):
                for tensor, extra in encode(clip, one, steps, cutoff, said=said, hires=hires):
                    made.append([tensor, dict(extra, **{AND_KEY: (number, weight)})])
            return made
        made = _encoded(clip, parts, _held(text), steps, cutoff, hires)
        if said is not None:
            said += ["The embedding %s is not here or was made for another kind of model: it was left out." % name for name in dict.fromkeys(parts.missed)]
        return made
    if said is not None and not ideogram.is_caption(text):
        said += (["This model reads AND as a word: it does not part the prompt."] if composed and has_and(text) else []) \
            + (["This model does not read a prompt in chunks: BREAK was left out."] if re.search(r"\bBREAK\b", text or "") else [])
    if not ideogram.is_caption(text):
        below = _llm_kind(clip) != "zimage"  # it has a way of its own for those (_zimage_values)
        plain = ideogram.bare(text or "", below)
        if plain != (text or "") and not reads_weights(clip):
            if said is not None:
                said += weights_unread(text, below)
            text = plain
    return _encoded(clip, None, text, steps, None, hires)


def _encoded(clip, parts, text, steps, cutoff, hires=None):
    # type: (Any, Any, str, int, Optional[Dict[str, Any]], Optional[int]) -> List[Any]
    """encode() of one prompt; parts: _Encoders of a CLIP model, None for any other."""
    # A prompt that is a JSON object (Ideogram 4, FLUX.2) goes in as it is: its brackets are not this syntax.
    spans = [(text.strip(), 0.0, 1.0)] if parts is None and ideogram.is_caption(text) else ranges(text or "", steps, hires)
    llm = _llm_kind(clip) if parts is None else None
    targets = [negative_targets(one) if parts is not None or llm == "zimage" else [] for one, _, _ in spans]
    if parts is not None or llm == "zimage":
        spans = [(NEGATIVE_WEIGHT.sub("", one), start, stop) for one, start, stop in spans]
        text = NEGATIVE_WEIGHT.sub("", text or "")
    texts = [one for one, _, _ in spans]
    made = []
    if parts is None:
        import nodes

        encoded = [nodes.CLIPTextEncode().encode(clip, one if ideogram.is_caption(one) else _plain(one))[0] for one in texts]
    elif len(set(texts)) == 1:
        # One text for every span (the same once NegPiP's tags are taken out of each).
        encoded = [_encode_a1111(clip, parts, texts[0])] * len(texts)
    else:
        # The A1111 family encodes all the texts of a schedule (repeats too) as one batch,
        # and its emphasis takes the mean over the batch, a shorter text's missing chunks
        # standing in as empty ones: first the sums of each, then each scaled with them.
        batch = [one for _, one in schedule(text, steps, hires)]
        unique = list(dict.fromkeys(texts))
        sums = {}
        for one in set(batch) | set(unique):
            record = {}  # type: Dict[Any, List[Tuple[float, float, int]]]
            _encode_a1111(clip, parts, one, record=record)
            sums[one] = record
        keys = set(key for record in sums.values() for key in record)
        empty = None
        if any(key not in sums[one] for one in batch for key in keys):
            empty = {}
            _empty_chunk_record(clip, parts, empty)
        means = {}
        for key in keys:
            rows = [row for one in batch for row in (sums[one].get(key) or empty[(key[0], 0)])]
            count = float(sum(row[2] for row in rows))
            means[key] = (sum(row[0] for row in rows) / count, sum(row[1] for row in rows) / count)
        done = dict((one, _encode_a1111(clip, parts, one, means=means)) for one in unique)
        encoded = [done[one] for one in texts]
    if parts is not None and cutoff:
        done = {}
        for number, one in enumerate(texts):
            if one not in done:
                done[one] = _with_cutoff(clip, parts, one, encoded[number], cutoff)
            encoded[number] = done[one]
    assert len(encoded) == len(spans) == len(targets)
    for conditioning, (_, start, stop), tags in zip(encoded, spans, targets):
        rows = _negpip_rows(clip, parts, tags) if tags and parts is not None else None
        if llm == "anima":
            conditioning = _anima_values(conditioning)
        elif llm == "zimage" and tags:
            conditioning = _zimage_values(clip, conditioning, tags)
        for tensor, extra in conditioning:
            extra = dict(extra)
            if len(spans) > 1:
                extra[STEPS_KEY] = (start, stop)
            if rows is not None:
                extra[NEGPIP_KEY] = rows
            made.append([tensor, extra])
    return made


def crossed(base, others):
    # type: (Any, Sequence[Any]) -> List[Tuple[Any, Dict[str, Any], List[Any]]]
    """The words of a base and of what goes with it (the regions), each a conditioning with
    texts over the steps of its own, cut into stretches where none of them changes: [(tensor,
    extra, [the entry of each other, None for one without words])], extra marked with the
    stretch."""
    def span(extra):
        return extra.get(STEPS_KEY, (0.0, 1.0))

    made = []
    for tensor, extra in base:
        start, stop = span(extra)
        cuts = {start, stop}
        for one in others:
            cuts.update(cut for entry in one or [] for cut in span(entry[1]) if start < cut < stop)
        cuts = sorted(cuts)
        for since, until in zip(cuts, cuts[1:]):
            mine = dict(extra)
            if (since, until) != (0.0, 1.0):
                mine[STEPS_KEY] = (since, until)
            made.append((tensor, mine, [next(entry for entry in one if span(entry[1])[0] <= since < span(entry[1])[1]) if one else None
                                        for one in others]))
    return made


def has_steps(conditioning):
    # type: (Any) -> bool
    return any(STEPS_KEY in one[1] for one in (conditioning or []))


def has_negpip(conditioning):
    # type: (Any) -> bool
    return any(NEGPIP_KEY in one[1] for one in (conditioning or []))


def has_values(conditioning):
    # type: (Any) -> bool
    return any(VALUES_KEY in one[1] for one in (conditioning or []))


def _llm_kind(clip):
    # type: (Any) -> Optional[str]
    """'anima' or 'zimage' for their text encoders (by their tokenizers), else None."""
    tokenizer = getattr(clip, "tokenizer", None)
    if tokenizer is None:
        return None
    if hasattr(tokenizer, "t5xxl") and hasattr(tokenizer, "qwen3_06b"):
        return "anima"
    if type(tokenizer).__name__.startswith("ZImage"):
        return "zimage"
    return None


def _anima_values(conditioning):
    """Anima: a negative weight's size to the adapter, its sign to the tag's values."""
    import torch

    made = []
    for tensor, extra in conditioning:
        weights = extra.get("t5xxl_weights")
        if weights is not None and bool((weights < 0).any()):
            extra = dict(extra)
            extra["t5xxl_weights"] = weights.abs()
            extra[VALUES_KEY] = torch.where(weights < 0, torch.full_like(weights, -GAIN["anima"]),
                                            torch.ones_like(weights)).float()
        made.append([tensor, extra])
    return made


def _zimage_values(clip, conditioning, tags):
    """Z-Image: each tag encoded alone, its tokens put before the template's end, with the
    weight times the gain as their factor."""
    import nodes
    import torch

    rows, factors = [], []
    for words, weight in tags:
        alone = nodes.CLIPTextEncode().encode(clip, _plain(words))[0][0][0]
        found = alone[:, ZIMAGE_HEAD:alone.shape[1] - ZIMAGE_TAIL]
        rows.append(found)
        factors.extend([weight * GAIN["zimage"]] * found.shape[1])
    added = torch.cat(rows, 1)
    made = []
    for tensor, extra in conditioning:
        extra = dict(extra)
        end = tensor.shape[1] - ZIMAGE_TAIL
        tensor = torch.cat([tensor[:, :end], added.to(tensor), tensor[:, end:]], 1)
        mask = extra.get("attention_mask")
        if mask is not None:
            mask = mask.reshape(1, -1)
            extra["attention_mask"] = torch.cat([mask[:, :end], torch.ones((1, added.shape[1]), dtype=mask.dtype, device=mask.device),
                                                 mask[:, end:]], 1)
        values = torch.ones(tensor.shape[1])
        values[end:end + added.shape[1]] = torch.tensor(factors)
        extra[VALUES_KEY] = values
        made.append([tensor, extra])
    return made


def _values_extra_conds(previous):
    """The model's extra_conds, with a conditioning's factors passed on as one of the model's."""
    def extra_conds(**kwargs):
        import comfy.conds

        values = kwargs.pop(VALUES_KEY, None)
        out = previous(**kwargs)
        if values is not None:
            out[VALUES_COND] = comfy.conds.CONDRegular(values.reshape(1, -1, 1))
        return out
    return extra_conds


def _values_to_options(executor, *args, **kwargs):
    """ComfyUI's DIFFUSION_MODEL wrapper: the factors of this call's batch where the
    attention finds them; for Z-Image also how many text and picture tokens it has."""
    values = kwargs.pop(VALUES_COND, None)
    if values is None:
        return executor(*args, **kwargs)
    options = dict(kwargs.get("transformer_options") or {})
    options[VALUES_KEY] = values
    if options.get(JOINT_KEY) is not None:
        model = executor.class_obj
        multiple = int(getattr(model, "pad_tokens_multiple", None) or 1)
        size = int(getattr(model, "patch_size", None) or 2)
        x = args[0]
        picture = int(math.ceil(x.shape[-2] / float(size)) * math.ceil(x.shape[-1] / float(size)))
        text = int(values.shape[1])
        options[JOINT_KEY] = (text + (-text) % multiple, picture + (-picture) % multiple)
    kwargs["transformer_options"] = options
    return executor(*args, **kwargs)


def _scaled(v, values, length_axis):
    """`v` with its first text tokens multiplied by `values` (batch, tokens, 1)."""
    import torch

    if values.shape[0] not in (1, v.shape[0]) or values.shape[1] > v.shape[length_axis]:
        return v
    scale = torch.ones((values.shape[0], v.shape[length_axis]), device=v.device, dtype=v.dtype)
    scale[:, :values.shape[1]] = values[:, :, 0].to(device=v.device, dtype=v.dtype)
    shape = [scale.shape[0]] + [1] * (v.ndim - 1)
    shape[length_axis] = scale.shape[1]
    return v * scale.reshape(shape)


def values_attn2(q, k, v, pe=None, attn_mask=None, extra_options=None):
    """Anima's attn2 patch: the text's values (before their projection, which has no bias)
    times each token's factor."""
    values = (extra_options or {}).get(VALUES_KEY)
    if values is None:
        return {"q": q, "k": k, "v": v, "pe": pe}
    return {"q": q, "k": k, "v": _scaled(v, values, 1), "pe": pe}


def _values_attention(previous):
    """ComfyUI's optimized_attention_override for Z-Image: in an attention of the text
    then the picture, the text's values times each token's factor. The text's own refiner
    is left alone: turned there too, the tag is taken away from its neighbours before the
    joint attention takes it away again, and the picture moves towards it."""
    def override(func, q, k, v, heads, mask=None, **kwargs):
        options = kwargs.get("transformer_options") or {}
        values, joint = options.get(VALUES_KEY), options.get(JOINT_KEY)
        if values is not None and joint:
            text, picture = joint
            axis = 2 if kwargs.get("skip_reshape") else 1
            length = v.shape[axis]
            if length == text + picture and axis == 2 and mask is None and not kwargs.get("skip_output_reshape"):
                # The picture reads the tag turned over; the text reads it as it is, so that
                # the text the next blocks get is not turned too.
                import torch

                picture_out = attend(func, q[:, :, text:], k, _scaled(v, values, axis), heads, mask=mask, **kwargs)
                text_out = attend(func, q[:, :, :text], k, v, heads, mask=mask, **kwargs)
                return torch.cat([text_out, picture_out], 1)
        return attend(func, q, k, v, heads, mask=mask, **kwargs)

    def attend(func, q, k, v, heads, mask=None, **kwargs):
        if previous is not None:
            return previous(func, q, k, v, heads, mask=mask, **kwargs)
        return func(q, k, v, heads, mask=mask, **kwargs)
    return override


def _side_by_side(cond):
    """A conditioning's context with keys and values row by row: the context's own rows
    twice, then the NegPiP tags' rows with their values turned over."""
    import torch

    context = cond["cross_attn"]
    keys, values = context, context
    rows = cond.get(NEGPIP_KEY)
    if rows is not None:
        rows = rows.to(context).expand(context.shape[0], -1, -1)
        keys, values = torch.cat([context, rows], 1), torch.cat([context, -rows], 1)
    paired = torch.stack([keys, values], dim=2).reshape(keys.shape[0], keys.shape[1] * 2, keys.shape[2])
    made = dict(cond)
    made["cross_attn"] = paired
    made.setdefault("cross_attn_controlnet", context)
    return made


def negpip_attn2(n, context, value, extra_options):
    """ComfyUI's attn2 patch: the keys from the even rows of the context, the values from
    the odd ones."""
    return n, context[:, 0::2], value[:, 1::2]


# ------------------------------------------------------------ steps to noise levels

def _boundary(sigmas, step):
    # type: (Sequence[float], int) -> float
    """A noise level between step-1's and step's."""
    return (float(sigmas[step - 1]) + float(sigmas[step])) / 2.0


def levels(start, stop, sigmas):
    # type: (float, float, Sequence[float]) -> Optional[Tuple[Optional[float], Optional[float]]]
    """(timestep_start, timestep_end) for a text over [start, stop) of the steps of the whole
    schedule `sigmas`: noise levels, so they hold in a part of it too; None when the text is
    not used in the run at all."""
    steps = len(sigmas) - 1
    first, end = int(round(start * steps)), int(round(stop * steps))
    if end <= first:
        return None
    return (_boundary(sigmas, first) if first > 0 else None, _boundary(sigmas, end) if end < steps else None)


def place_steps(executor, noise, latent_image, sampler, sigmas, *args, **kwargs):
    """ComfyUI's OUTER_SAMPLE wrapper: the marked conditionings get the noise levels of their
    steps on this run's schedule, a text the run does not reach left out; with NegPiP, every
    conditioning of the run gets its keys and values side by side."""
    guider = executor.class_obj
    options = (guider.model_options or {}).get("transformer_options", {})
    full = options.get(FULL_SIGMAS_KEY)
    calls = int(options.get(CALLS_KEY) or 1)
    whole = [float(one) for one in (full if full is not None else sigmas)]
    negpip = bool(options.get(NEGPIP_KEY))
    for kind, conds in list(guider.conds.items()):
        kept = []
        for cond in conds:
            if negpip and "cross_attn" in cond:
                cond = _side_by_side(cond)
            if AND_KEY in cond and cond[AND_KEY][1]:
                cond = dict(cond, strength=cond.get("strength", 1.0) * abs(cond[AND_KEY][1]))
            if STEPS_KEY not in cond or calls > 1:
                kept.append(cond)
                continue
            start, stop = cond[STEPS_KEY]
            found = levels(start, stop, whole)
            if found is None:
                continue
            cond = dict(cond)
            since, until = found
            if "start_percent" in cond or "end_percent" in cond:
                # A share of its own beside its steps (a reference read from a share on): both
                # hold. The core would take that share in place of the steps.
                sampling = guider.model_patcher.get_model_object("model_sampling")
                first, end = cond.pop("start_percent", 0.0), cond.pop("end_percent", 1.0)
                if first > 0.0:
                    first = float(sampling.percent_to_sigma(first))
                    since = first if since is None else min(since, first)
                if 0.0 < end < 1.0:
                    end = float(sampling.percent_to_sigma(end))
                    until = end if until is None else max(until, end)
                if since is not None and until is not None and since <= until:
                    continue
            if since is not None:
                cond["timestep_start"] = since
            if until is not None:
                cond["timestep_end"] = until
            kept.append(cond)
        guider.conds[kind] = kept
    if calls > 1:
        options[CALLED_KEY] = {"sigmas": whole}
    return executor(noise, latent_image, sampler, sigmas, *args, **kwargs)


def _by_calls(executor, x, timestep, *args, **kwargs):
    """ComfyUI's PREDICT_NOISE wrapper, for a sampler that asks the model twice in a step: of the
    marked conditionings those of this call alone. The first call of a run tells by its noise
    level which step it is, so a run in parts goes on where it was."""
    guider = executor.class_obj
    options = guider.model_options["transformer_options"]
    run = options.get(CALLED_KEY)
    if not run:
        return executor(x, timestep, *args, **kwargs)
    steps = len(run["sigmas"]) - 1
    total = steps * int(options[CALLS_KEY])
    if "next" not in run:
        now = float(timestep.max()) if hasattr(timestep, "max") else float(timestep)
        run["next"] = min(range(steps), key=lambda step: abs(run["sigmas"][step] - now)) * int(options[CALLS_KEY])
    call = min(run["next"], total - 1)
    run["next"] += 1
    whole = guider.conds
    guider.conds = dict((kind, [cond for cond in conds if STEPS_KEY not in cond or round(cond[STEPS_KEY][0] * total) <= call < round(cond[STEPS_KEY][1] * total)])
                        for kind, conds in whole.items())
    try:
        return executor(x, timestep, *args, **kwargs)
    finally:
        guider.conds = whole


def with_steps(model, positive, negative, full_sigmas=None, calls=1):
    """`model`, or a clone that places the marked conditionings' steps and puts NegPiP on
    when the words have either. calls: how often the sampler asks the model in a step (calls_of)."""
    negpip = has_negpip(positive) or has_negpip(negative)
    values = has_values(positive) or has_values(negative)
    parts = dict(one[1][AND_KEY] for one in positive or [] if AND_KEY in one[1])
    if not (has_steps(positive) or has_steps(negative) or negpip or values or parts):
        return model
    import comfy.patcher_extension

    model = model.clone()
    model.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.OUTER_SAMPLE, "nyxdiffusion_prompt_steps", place_steps)
    options = model.model_options.setdefault("transformer_options", {})
    if negpip:
        model.set_model_attn2_patch(negpip_attn2)
        options[NEGPIP_KEY] = True
    if values:
        model.add_object_patch("extra_conds", _values_extra_conds(model.get_model_object("extra_conds")))
        model.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.DIFFUSION_MODEL, "nyxdiffusion_negpip_values", _values_to_options)
        if any("t5xxl_ids" in one[1] for one in list(positive or []) + list(negative or [])):
            model.set_model_attn2_patch(values_attn2)
        else:
            options[JOINT_KEY] = True
            options["optimized_attention_override"] = _values_attention(options.get("optimized_attention_override"))
    if parts:
        model.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.CALC_COND_BATCH, "nyxdiffusion_and", _composed)
        if any(weight <= 0 for weight in parts.values()) or not math.isclose(sum(parts.values()), 1.0):
            model.model_options["disable_cfg1_optimization"] = True  # at CFG 1 too it goes from the negative
    if full_sigmas is not None:
        options[FULL_SIGMAS_KEY] = [float(one) for one in full_sigmas]
    if calls > 1 and (has_steps(positive) or has_steps(negative)):
        options[CALLS_KEY] = int(calls)
        model.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.PREDICT_NOISE, "nyxdiffusion_prompt_calls", _by_calls)
    return model
