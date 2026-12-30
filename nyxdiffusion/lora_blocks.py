"""A LoRA on some blocks of the model only: <lora:NAME:WEIGHT:lbw=VALUE> in the words.

The same way of writing as the sd-webui-lora-block-weight extension of the A1111 family. VALUE
is a preset's name or a list of weights, one for each block, in that extension's orders:

    SD 1.5, 17: BASE, IN01, IN02, IN04, IN05, IN07, IN08, M00, OUT03 … OUT11
    SD 1.5, 26: BASE, IN00 … IN11, M00, OUT00 … OUT11
    SDXL,   12: BASE, IN04, IN05, IN07, IN08, M00, OUT00 … OUT05
    SDXL,   20: BASE, IN00 … IN08, M00, OUT00 … OUT08

BASE is the text encoder. In a short list, a block it leaves out (one with no attention, which
most LoRAs do not touch) takes the weight of the nearest one of its side before it. The weight
of a block multiplies the tag's weight.

VALUE may also say which Anima the LoRA was made for, 2B or 2.9B, where its file does not
(nyxdiffusion.anima_blocks): it then works on all of the model.

The presets of this file: ALL, NONE, INALL and OUTALL (as the extension has them), and two of
NyxDiffusion's own, NOSTYLE ("without its style": the blocks that read the picture and its
middle, not those that draw it again) and STYLE ("its style only": the blocks that draw it
again). The text encoder keeps the LoRA in every preset but NONE, so its words are understood.

Plain Python, nothing of a host.
"""
import re
from typing import Dict, Iterable, List, Optional, Tuple

from .anima_blocks import CHOICES

KINDS = ("sd15", "sdxl")
MOST = 2.0   # a block's weight, either way

ALL_BLOCKS = {
    "sd15": ["BASE"] + ["IN%02d" % n for n in range(12)] + ["M00"] + ["OUT%02d" % n for n in range(12)],
    "sdxl": ["BASE"] + ["IN%02d" % n for n in range(9)] + ["M00"] + ["OUT%02d" % n for n in range(9)],
}
ORDERS = {
    "sd15": {17: ["BASE", "IN01", "IN02", "IN04", "IN05", "IN07", "IN08", "M00"] + ["OUT%02d" % n for n in range(3, 12)],
             26: ALL_BLOCKS["sd15"]},
    "sdxl": {12: ["BASE", "IN04", "IN05", "IN07", "IN08", "M00"] + ["OUT%02d" % n for n in range(6)],
             20: ALL_BLOCKS["sdxl"]},
}
# A preset: the weight of the text encoder, of the In blocks, of the middle one and of the Out ones.
PRESETS = {
    "ALL": (1, 1, 1, 1),
    "NONE": (0, 0, 0, 0),
    "INALL": (1, 1, 0, 0),
    "OUTALL": (1, 0, 0, 1),
    "NOSTYLE": (1, 1, 1, 0),
    "STYLE": (1, 0, 0, 1),
}
# The words of the page for NyxDiffusion's presets; the others are named as written.
WORDS = {"NOSTYLE": "Without its style", "STYLE": "Its style only", "ALL": "All of it", "2B": "Made for Anima 2B", "2.9B": "Made for Anima 2.9B"}
PART = re.compile(r"^\s*lbw\s*=\s*(.*?)\s*$", re.IGNORECASE)
TAG = re.compile(r"<lora:([^:>]+)((?::[^:>]*)*)>", re.IGNORECASE)


def carried_on(words, made_with, here):
    # type: (str, str, Iterable[str]) -> Tuple[str, List[str], List[str]]
    """Words with the LoRAs a picture was made with: the tags of its prompt (`made_with`) that the words do not
    name themselves go after them as they were written, with their weights over the steps and their blocks. One
    whose file is not among `here` (the names a LoRA is called by) is left out. The words, the names of the
    LoRAs of the picture they have now, and of those left out. Words with nothing to add are given back as they are."""
    known = set(name.lower() for name in here)
    used, gone, tags = [], [], []  # type: List[str], List[str], List[str]
    typed = set(match.group(1).strip().lower() for match in TAG.finditer(words or ""))
    for match in TAG.finditer(made_with or ""):
        name = match.group(1).strip()
        if not name or name.lower() in [one.lower() for one in used + gone]:
            continue
        if name.lower() not in known:
            gone.append(name)
        else:
            used.append(name)
            if name.lower() not in typed:
                tags.append(match.group(0))
    if gone:
        lost = set(name.lower() for name in gone)
        words = TAG.sub(lambda match: "" if match.group(1).strip().lower() in lost else match.group(0), words or "")
    return (" ".join([words.rstrip().rstrip(",") + ("," if words.strip() else "")] + tags).strip() if tags else words), used, gone


def clean(value):
    # type: (str) -> str
    """A block value as written, checked: a preset's name in capitals, or the list of weights
    with spaces taken out. ValueError with the reason when it cannot be read."""
    text = re.sub(r"\s+", "", str(value or ""))
    if text.upper() in PRESETS or text.upper() in CHOICES:
        return text.upper()
    parts = text.split(",")
    if len(parts) not in (12, 17, 20, 26):
        raise ValueError("LoRA block weights must be a preset (%s) or 12, 17, 20 or 26 numbers. %r is invalid." % (", ".join(sorted(PRESETS)), value))
    for part in parts:
        try:
            number = float(part)
        except ValueError:
            raise ValueError("A LoRA's block weight %r is not a number." % part)
        if number != number or abs(number) > MOST:
            raise ValueError("A LoRA's block weights are from -%g to %g." % (MOST, MOST))
    return text


def _side(block):
    # type: (str) -> str
    return "BASE" if block == "BASE" else "M" if block == "M00" else block[:-2]


def factors(value, kind):
    # type: (str, str) -> Dict[str, float]
    """The weight of every block of a model of that kind ("sd15", "sdxl") for a value."""
    value = clean(value)
    blocks = ALL_BLOCKS[kind]
    if value in PRESETS:
        base, inside, middle, out = PRESETS[value]
        weight = {"BASE": base, "IN": inside, "M": middle, "OUT": out}
        return dict((block, float(weight[_side(block)])) for block in blocks)
    numbers = [float(part) for part in value.split(",")]
    order = ORDERS[kind].get(len(numbers))
    if order is None:
        other = next(name for name in KINDS if len(numbers) in ORDERS[name])
        raise ValueError("These %d block weights are for %s LoRAs, not %s ones." % (len(numbers), _named(other), _named(kind)))
    given = dict(zip(order, numbers))
    found = {}  # type: Dict[str, float]
    last = {}  # type: Dict[str, float]
    for block in blocks:
        side = _side(block)
        if block in given:
            last[side] = given[block]
        found[block] = given.get(block, last.get(side, next((given[one] for one in order if _side(one) == side), 1.0)))
    return found


def _named(kind):
    # type: (str) -> str
    return {"sd15": "SD 1.5", "sdxl": "SDXL"}[kind]


def of_prompt(prompt):
    # type: (str) -> Dict[str, str]
    """The block values of the words' LoRA tags, by the LoRA's name in small letters; a tag
    with none is not there. ValueError when a value cannot be read."""
    found = {}  # type: Dict[str, str]
    for match in TAG.finditer(prompt or ""):
        for part in match.group(2).split(":")[1:]:
            value = PART.match(part)
            if value:
                found.setdefault(match.group(1).strip().lower(), clean(value.group(1)))
    return found


def problem(prompt):
    # type: (str) -> str
    """Why the words' block weights cannot be used; "" when they can."""
    try:
        of_prompt(prompt)
    except ValueError as error:
        return str(error)
    return ""


def with_blocks(text, name, value):
    # type: (str, str, Optional[str]) -> str
    """The words with the LoRA `name` on the blocks `value` (None or "" for all of it): its tag
    changed where the words have it, its weight kept; else the tag added at the end."""
    pattern = re.compile(r"<lora:%s((?::[^:>]*)*)>" % re.escape(name), re.IGNORECASE)
    found = pattern.search(text or "")
    parts = [part for part in (found.group(1).split(":")[1:] if found else []) if not PART.match(part)]
    if not parts:
        parts = ["1"]
    if value:
        parts.append("lbw=" + clean(value))
    tag = "<lora:%s:%s>" % (name, ":".join(parts))
    if found:
        return (text[:found.start()] + tag + text[found.end():])
    from .words import join as join_words

    return join_words([text or "", tag])


def label(value):
    # type: (str) -> str
    """A value in the page's words."""
    value = clean(value)
    return WORDS.get(value, value)


def all_presets():
    # type: () -> List[str]
    return ["ALL", "NOSTYLE", "STYLE", "INALL", "OUTALL", "NONE"]
