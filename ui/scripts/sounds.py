"""The page's own sounds (ui/src/lib/sounds.ts), made here from sine tones so that they are the
project's own: run it to write ui/public/sounds/*.wav again. Mono, 16-bit, 22 050 Hz, quiet
(peak at -12 dB) and short.

    python ui/scripts/sounds.py
"""

import math
import os
import struct
import wave

RATE = 22050
PEAK = 10 ** (-12 / 20)
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "sounds")


def note(frequency, seconds, start=0.0, decay=6.0, overtone=0.18):
    """(start, samples) of a soft bell: a sine and its octave, a quick rise and a falling tail."""
    count = int(seconds * RATE)
    rise = int(0.006 * RATE)
    made = []
    for at in range(count):
        time = at / RATE
        envelope = min(1.0, at / rise) * math.exp(-decay * time)
        tone = math.sin(2 * math.pi * frequency * time) + overtone * math.sin(4 * math.pi * frequency * time)
        made.append(envelope * tone)
    return int(start * RATE), made


def mixed(*notes):
    length = max(start + len(samples) for start, samples in notes)
    out = [0.0] * length
    for start, samples in notes:
        for at, value in enumerate(samples):
            out[start + at] += value
    # The last 10 ms fade to nothing, so no sound ends in a click.
    tail = int(0.01 * RATE)
    for at in range(tail):
        out[length - 1 - at] *= at / tail
    loudest = max(abs(value) for value in out) or 1.0
    return [value / loudest * PEAK for value in out]


SOUNDS = {
    # A sheet or another job done: two rising notes, E5 then A5.
    "done": lambda: mixed(note(659.25, 0.35), note(880.0, 0.45, start=0.11)),
    # A job failed: two low falling notes, A3 then F3, duller.
    "failed": lambda: mixed(note(220.0, 0.3, decay=7, overtone=0.35), note(174.61, 0.4, start=0.14, decay=7, overtone=0.35)),
    # A picture picked: one short high tick.
    "pick": lambda: mixed(note(1318.5, 0.09, decay=40, overtone=0.05)),
    # Something kept: a short low-high pair, G5 then C6.
    "keep": lambda: mixed(note(783.99, 0.12, decay=18), note(1046.5, 0.2, start=0.06, decay=14)),
}


def write(name, samples):
    path = os.path.join(OUT, name + ".wav")
    with wave.open(path, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(b"".join(struct.pack("<h", int(round(value * 32767))) for value in samples))
    return path


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for name, make in SOUNDS.items():
        print(write(name, make()))
