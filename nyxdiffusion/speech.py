"""What every speech engine shares: the text cut into the pieces a model says in one go, the voice
sample read from any sound or film, every piece made as loud as the others.

An engine is a family of nyxdiffusion.audio with "speech"; its own file (voxcpm.py, supertonic.py)
has folder_in(folders) and Speaker, whose `rate` is that of the sound it makes and whose say()
gives {"wave": [1, samples], "unended"}, or None when it was stopped."""

import itertools
import re
from typing import Any, List, Tuple

import torch

from . import films_in

PIECE = 300          # the most characters said in one go; a longer text is said in pieces
PAUSE = 0.25         # seconds of silence between two pieces, and between two paragraphs
PARAGRAPH = 0.6
SAMPLE_SECONDS = 30  # how much of a sample is listened to
LOUD = 0.1           # how loud speech is made (-20 dB), and the most a quiet piece is raised (30 dB)
RAISED = 32.0

_ENDS = re.compile(r"(?<=[.!?…])[\"'»”’)\]]*\s+|(?<=[。！？])")
_BREAKS = re.compile(r"(?<=[,;:—])\s+|(?<=[，、；：])")


def _packed(parts, most):
    """Parts put together again as long as they fit into `most` characters."""
    packed = []  # type: List[str]
    for part in parts:
        if packed and len(packed[-1]) + 1 + len(part) <= most:
            packed[-1] = "%s %s" % (packed[-1], part) if packed[-1][-1:].isascii() or part[:1].isascii() else packed[-1] + part
        else:
            packed.append(part)
    return packed


def _split(text, pattern):
    """The text cut where the pattern matches; closing quotes caught by it stay with what they close."""
    parts, start = [], 0
    for found in pattern.finditer(text):
        end = found.start() + len(found.group().rstrip())
        parts.append(text[start:end])
        start = found.end()
    parts.append(text[start:])
    return [part.strip() for part in parts if part.strip()]


def pieces(text, most=PIECE):
    # type: (str, int) -> List[Tuple[str, float]]
    """The text in pieces the model says in one go, each with the seconds of silence after it:
    whole sentences while they fit, a longer one cut at its commas, then at its spaces."""
    found = []  # type: List[Tuple[str, float]]
    for paragraph in re.split(r"\n+", text):
        paragraph = re.sub(r"\s+", " ", paragraph).strip()
        if not re.search(r"\w", paragraph):
            continue  # a line of signs has nothing to say
        parts = []  # type: List[str]
        for sentence in _split(paragraph, _ENDS):
            if len(sentence) <= most:
                parts.append(sentence)
                continue
            for part in _packed(_split(sentence, _BREAKS), most):
                while len(part) > most:
                    cut = part.rfind(" ", 1, most + 1)
                    cut = cut if cut > 0 else most
                    parts.append(part[:cut].strip())
                    part = part[cut:].strip()
                if part:
                    parts.append(part)
        said = _packed(parts, most)
        found.extend((part, PAUSE if index < len(said) - 1 else PARAGRAPH) for index, part in enumerate(said))
    return found


def listened(path, rate, seconds=SAMPLE_SECONDS):
    # type: (str, int, float) -> Any
    """The sound of a file (a film's too), one channel at `rate`, `seconds` of it at most.
    Needs PyAV, as write_sound does."""
    import av

    most, found, length = int(seconds * rate), [], 0  # type: int, List[Any], int
    # The channels are mixed here: FFmpeg's own way of mixing them makes two alike ones louder.
    to = av.AudioResampler(format="fltp", rate=rate)
    with films_in.opened(path) as opened:
        if not opened.streams.audio:
            raise RuntimeError("The voice sample has no sound.")
        for frame in itertools.chain(opened.decode(audio=0), [None]):  # None: what the resampler still holds
            for one in to.resample(frame):
                found.append(torch.from_numpy(one.to_ndarray()).mean(dim=0))
                length += found[-1].shape[0]
            if length >= most:
                break
    wave = torch.cat(found)[:most] if found else torch.zeros(0)
    if wave.shape[0] < rate or float(wave.abs().max()) < 1e-3:
        raise RuntimeError("The voice sample is too short or silent: it needs at least a second of speech.")
    return wave


def evened(wave, rate):
    # type: (Any, int) -> Any
    """A piece as loud as any other, without the silence around it. The model says one text at -10 dB
    and the next at -48, by the seed; and it may stay silent for seconds after the last word."""
    frame = max(1, rate // 50)
    count = wave.shape[0] // frame
    if not count:
        return wave
    levels = wave[:count * frame].view(count, frame).pow(2).mean(dim=1).sqrt()
    heard = levels > levels.max() * 0.1  # speech itself, without its pauses
    if float(levels.max()) < 1e-4:
        return wave
    # The quiet ends of words are kept: a hundredth of the loudest still counts, and a tenth of a second around it.
    kept, around = (levels > levels.max() * 0.01).nonzero(), 5
    wave = wave[max(0, int(kept[0]) - around) * frame:(int(kept[-1]) + 1 + around) * frame]
    gain = min(LOUD / float(levels[heard].pow(2).mean().sqrt()), RAISED, 0.95 / float(wave.abs().max()))
    wave = wave * gain
    edge = min(rate // 200, wave.shape[0] // 2)  # no click where a piece is cut
    if edge:
        ramp = torch.linspace(0, 1, edge)
        wave[:edge] *= ramp
        wave[-edge:] *= ramp.flip(0)
    return wave
