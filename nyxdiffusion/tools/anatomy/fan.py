"""The fan-of-five preset of Bones: a whole hand or foot of strokes from one line.

The user draws one line: for a hand, from the wrist to the tip of the middle finger; for a
foot, from the heel to the tip of the second toe. Five strokes are laid out from it with
ordinary proportions, and the user moves each one afterwards. `spread` opens or closes the
fan, `thumb` says on which side of the line the thumb (or the big toe) lies, as seen in
the picture: "left" or "right" of the line, looking from its start to its end.
"""
from typing import List, Sequence

import numpy as np

from .bones import Bone

# Per finger: (along the line, across it in finger widths) of the base, length and width
# as shares of the line's length and of a finger width, and the angle of the fan in
# degrees. Across is counted away from the thumb.
_HAND = {
    "width": 0.095,  # a finger's width as a share of the hand's length
    "fingers": [
        # base along, base across, length, width, angle
        (0.47, -1.5, 0.48, 1.0, -9.0),   # index
        (0.47, -0.5, 0.53, 1.0, 0.0),    # middle
        (0.46, 0.5, 0.50, 0.95, 8.0),    # ring
        (0.43, 1.45, 0.40, 0.85, 18.0),  # little
    ],
    # the thumb: base, joint and tip, (along, across in widths), and its width
    "thumb": [(0.12, -1.9), (0.30, -2.9), (0.45, -3.4)],
    "thumb_width": 1.15,
    "preset": "finger",
}

_FOOT = {
    "width": 0.075,
    "fingers": [
        (0.77, 0.0, 0.23, 1.0, 0.0),     # second toe
        (0.75, 1.0, 0.20, 0.95, 5.0),    # third
        (0.72, 1.9, 0.17, 0.9, 10.0),    # fourth
        (0.68, 2.7, 0.14, 0.85, 16.0),   # little
    ],
    "thumb": [(0.74, -1.4), (0.85, -1.45), (0.97, -1.4)],  # the big toe
    "thumb_width": 1.6,
    "preset": "toe",
}


def _turn(axis, across, degrees):
    """`axis` turned by `degrees` towards `across`."""
    r = np.radians(degrees)
    return axis * np.cos(r) + across * np.sin(r)


def fan(line, kind="hand", thumb="left", spread=1.0, width=None):
    # type: (Sequence[Sequence[float]], str, str, float, float) -> List[Bone]
    """Five bones from one line. Returns the thumb (or big toe) first, then the others in
    order away from it.

    line    [(x, y) of the wrist or heel, (x, y) of the middle finger's or second toe's tip]
    kind    "hand" or "foot"
    thumb   "left" or "right" of the line, as seen in the picture
    spread  1.0 for a relaxed open hand; 0 closes the fan, 2 opens it wide
    width   a finger's width in pixels; None takes it from the line's length
    """
    table = _HAND if kind == "hand" else _FOOT
    start, end = np.asarray(line, np.float64)[:2]
    axis = end - start
    length = float(np.linalg.norm(axis))
    if length < 1e-6:
        raise ValueError("the fan line needs two different points")
    axis /= length
    left = np.array([axis[1], -axis[0]])  # to the left of the line as seen in the picture (y down)
    away = -left if thumb == "left" else left  # away from the thumb
    w = float(width) if width else table["width"] * length

    bones = [Bone([start + axis * a * length + away * c * w for a, c in table["thumb"]],
                  w * table["thumb_width"], preset=table["preset"])]
    for along, across, size, thick, angle in table["fingers"]:
        base = start + axis * along * length + away * across * w
        way = _turn(axis, away, angle * spread)
        bones.append(Bone([base, base + way * size * length], w * thick, preset=table["preset"]))
    return bones
