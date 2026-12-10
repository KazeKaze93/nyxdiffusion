"""Words written as tags or as sentences: telling them apart, and joining words of either kind.

Booru tags are short pieces between commas ("1girl, red coat, rain"); a model with a language
encoder (Anima, Z-Image, FLUX.2 Klein) reads sentences ("A woman in a red coat walks through
the rain, holding an umbrella."). What takes the words apart at commas (saying a tag once,
the tags a picture lacks) leaves sentences as they are written. Plain Python, nothing of a host.
"""
import re
from typing import Iterable

# A piece of this many words or more between two commas is a clause, not a tag: the longest
# booru tags have four or five ("holding umbrella over head").
CLAUSE_WORDS = 6
# A full stop, ! or ? after a word and before another: two sentences in one piece.
_SENTENCE_END = re.compile(r"[A-Za-z0-9\)\]][.!?]+\s+\S")
_ENDS_SENTENCE = re.compile(r"[.!?:;…]['\")\]]*$")
_WEIGHTS = re.compile(r"<[^>]*>|\([^()]*:\s*-?[\d.]+\s*\)")


def pieces(text):
    # type: (str) -> list
    """The pieces between commas and lines, LoRA tags and weights left out."""
    plain = _WEIGHTS.sub(" ", str(text or ""))
    return [piece.strip() for piece in re.split(r"[,\n]", plain) if piece.strip()]


def is_sentences(text):
    # type: (str) -> bool
    """Whether the words are written as sentences: a clause of CLAUSE_WORDS words or more
    between two commas, or a sentence ending inside a piece or at the end of one of three
    words or more."""
    for piece in pieces(text):
        words = piece.split()
        if len(words) >= CLAUSE_WORDS or _SENTENCE_END.search(piece):
            return True
        if len(words) >= 3 and _ENDS_SENTENCE.search(piece):
            return True
    return False


def join(parts):
    # type: (Iterable[str]) -> str
    """Words put one after another: after a sentence's end with a space, else with ", "."""
    made = ""
    for part in parts:
        part = str(part or "").strip().strip(",").strip()
        if not part:
            continue
        if not made:
            made = part
        elif _ENDS_SENTENCE.search(made):
            made = made + " " + part
        else:
            made = made + ", " + part
    return made
