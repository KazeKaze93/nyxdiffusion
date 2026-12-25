"""What is said in a sound, written as subtitles: the words with their times (speech_apart.Speaker.hear)
put into lines as they are read on a screen."""

import re
from typing import Any, Dict, List, Tuple

WIDE = 42       # the most letters of a line on a screen
WIDE_SIGNS = 18  # and of one in Chinese, Japanese or Korean signs, twice as wide
LINES = 2
PAUSE = 0.7     # a silence this long ends a line
LONGEST = 6.0   # the most seconds one stays
SHORTEST = 1.0  # what is said sooner stays this long where the next one lets it
AFTER = 0.3     # how long it stays after its last word
_SIGNS = re.compile("[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")
_ENDS = re.compile("[.!?…。！？]+[\"'»”’)」』]*$")
_OPENS = re.compile("(?:(?<=\\s)|(?=[「『（《]))([\"'«“„‘(\\[¿¡「『（《]+)$")
# Words with a full stop that ends no sentence.
_SHORT = re.compile(r"(?i)^[\"'(«“]*(?:dr|mr|mrs|ms|st|vs|no|prof|jr|sr|e\.g|i\.e|г|гг|ул|им|т\.е|т\.д|т\.п|св|z\.b|bzw|nr|sig|m|mme|\w)\.$")
_RESTS = re.compile("[,;:，、；：—–]+[\"'»”’)]*$")


def _placed(text, words):
    # type: (str, List[List[Any]]) -> List[Tuple[float, float, str]]
    """Each word as it is written in the text, with the signs after it: the aligner gives words bare."""
    low, spans, at = text.lower(), [], 0  # type: str, List[Tuple[float, float, int]], int
    for start, end, word in words:
        found = low.find(word.lower(), at) if word else -1
        if found < 0 or found - at > 40:  # written otherwise there: it goes with the one before it
            if spans:
                spans[-1] = (spans[-1][0], end, spans[-1][2])
            continue
        opening = _OPENS.search(text[at:found])  # a quote or a bracket opened before it is its own
        spans.append((start, end, (found - len(opening.group(1)) if opening else found) if spans else 0))
        at = found + len(word)
    return [(start, end, text[place:spans[n + 1][2] if n + 1 < len(spans) else len(text)]) for n, (start, end, place) in enumerate(spans)]


def _parted(held, most):
    # type: (List[Tuple[float, float, str]], int) -> List[List[Tuple[float, float, str]]]
    """A sentence too long for a screen in halves as even as may be, at a comma where one is near and
    not after a short word, which belongs with the next; those again, until each fits."""
    upto = [0]
    for word in held:
        upto.append(upto[-1] + len(word[2]))
    if len(held) < 2 or (len("".join(word[2] for word in held).strip()) <= most and held[-1][1] - held[0][0] <= LONGEST):
        return [held]

    def bad(cut):
        # type: (int) -> float
        last = held[cut - 1][2].strip()
        rests = bool(_RESTS.search(last))
        return abs(upto[-1] - 2 * upto[cut]) / float(upto[-1]) - (0.35 if rests else 0) + (0.15 if len(last) < 4 and not rests and not _SIGNS.search(last) else 0)

    cut = min(range(1, len(held)), key=bad)
    return _parted(held[:cut], most) + _parted(held[cut:], most)


def lines(text, words):
    # type: (str, List[List[Any]]) -> List[Dict[str, Any]]
    """[{"from", "to", "text"}]: a new one at the end of a sentence, after a pause, and within a
    sentence too long for a screen (_parted)."""
    text = " ".join(text.split())
    most = LINES * (WIDE_SIGNS if len(_SIGNS.findall(text)) * 3 > len(text) else WIDE)
    made, held = [], []  # type: List[List[Tuple[float, float, str]]], List[Tuple[float, float, str]]
    for word in _placed(text, words):
        if held and word[0] - held[-1][1] > PAUSE:
            made += _parted(held, most)
            held = []
        held.append(word)
        if _ENDS.search(word[2].strip()) and not _SHORT.search(word[2].strip()):
            made += _parted(held, most)
            held = []
    made += _parted(held, most) if held else []
    found = [{"from": one[0][0], "to": one[-1][1], "text": "".join(word[2] for word in one).strip()} for one in made]
    found = [one for one in found if re.search(r"\w", one["text"])]
    for n, one in enumerate(found):
        end = max(one["to"] + AFTER, one["from"] + SHORTEST)
        one["to"] = min(end, found[n + 1]["from"]) if n + 1 < len(found) else end
        one["from"], one["to"] = round(one["from"], 2), round(max(one["to"], one["from"] + 0.1), 2)
    return found
