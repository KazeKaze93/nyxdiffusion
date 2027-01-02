"""Adjust: a picture made better the way a photo editor does it, with no pass of the model.

The changes are a stack, plain JSON, kept with the picture, in a look and in a recipe:

    {"v": 1,
     "steps": [{"op": "white_balance", "on": true, "temperature": 14}, ...],
     "parts": [{"name": "Face light", "on": true,
                "mask": {"kind": "brush", "invert": false, "map": "<base64 PNG>"},
                "adjust": {"brightness": 18}}]}

- `steps` are applied in list order. The page writes them in the canonical order below; the
  core does not reorder them, so a later operation is placed by writing it in its slot.
- A step or a part with "on": false is kept and skipped.
- A setting left out takes its neutral value: a step holds only what differs.
- The parts are applied at their slot (60), each in turn, blended over the picture by their mask.

Every operation works on float32 RGB in sRGB gamma space, 0..1, H x W x 3, and does not clip;
render() clips once at the end and rounds to 8 bits. Sizes are given as a share of the shorter
side, or in pixels of the full size scaled by ctx["scale"], so a preview on a smaller copy looks
as the full size does.

The canonical order (slot, step, the iteration that builds it):

    10  denoise        noise reduction                         21
    11  jpeg           JPEG artefact clean-up                  21
                       (these two work on the full picture before the
                       preview's copy is made: CLEAN_END, cleaned())
    20  white_balance                                          18
    30  levels                                                 18
    31  haze           lift or remove haze                     20
    32  curve                                                  18
    40  hsl            colour ranges                           18
    41  saturation     saturation and vibrance                 18
    42  split_toning                                           18
    43  lut            a LUT taken in (.cube), by id: luts.py  22
    44  colour_match   colours like another picture: its mean
                       and spread in Lab, carried over          wave 3
    50  clarity                                                18
    51  sharpen                                                18
    60  the parts, in their order                              18
    70  bloom                                                  18
    71  glow           glow from a point                       20
    72  vignette                                               18
    80  aberration     chromatic aberration                    19
    81  grain                                                  18
    90  steps of add-ons (addon:<id>:<name>), in the order the stack has them: set_added()
        dither         not a step: render's last stage, from   19
                       the picture's seed

A step of an add-on that is not here (its add-on off, gone or not trusted) is left out of the
stack when it is checked, not refused: a look made with it still puts on the rest.

numpy, scipy, OpenCV and Pillow only. Nothing of a host.
"""
import base64
import binascii
import io
import json
import math
import os
import re
import threading
import time
import zlib
from collections import namedtuple
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image
from scipy.interpolate import PchipInterpolator

from . import luts, seeds
from .shared import Guard, put_aside, read_kept, settled, shown

VERSION = 1
MAX_STEPS = 32
MAX_PARTS = 8
MAX_NAME = 40
PARTS_SLOT = 60
MAP_BYTES = 512 * 1024   # a brush map, as sent
MAP_SIDE = 1024          # its longer side
LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)

# White balance: the share each channel's gain moves at ±100. Tuned on live pictures
# (report 18): ±100 is about what Lightroom gives at ±2000 K from 5500 K.
WB_TEMPERATURE = 0.22
WB_TINT = 0.16
SPLIT_STRENGTH = 0.3     # split toning: how far a tint of amount 100 moves the colour
GRAIN_STRENGTH = 0.12    # grain: the noise's spread at amount 100
HSL_CENTRES = (("red", 0.0), ("orange", 30.0), ("yellow", 60.0), ("green", 120.0),
               ("aqua", 180.0), ("blue", 220.0), ("purple", 270.0), ("magenta", 310.0))
CHANNELS = ("all", "r", "g", "b")


class Refused(ValueError):
    """A stack that cannot be used; the message is the sentence the page shows."""


Op = namedtuple("Op", "name slot title fields clean apply neutral")
OPS = {}  # type: Dict[str, Op]


def register(name, slot, title, fields, clean, apply, neutral):
    # type: (str, int, str, Tuple[str, ...], Callable, Callable, Callable) -> None
    """Add an operation. clean(given) -> settings checks and fills one step (given without "op"
    and "on"); apply(image, settings, ctx) -> image; neutral(settings) -> whether it changes
    nothing. fields are the settings a step may hold, as describe.py names them."""
    OPS[name] = Op(name, slot, title, tuple(fields), clean, apply, neutral)


# ------------------------------------------------------------ checking what is given

def _span(value):
    # type: (float) -> str
    text = ("%g" % abs(value))
    return ("−" + text) if value < 0 else text


def _number(given, key, label, low, high, default, whole=False, span=None):
    # type: (Dict[str, Any], str, str, float, float, float, bool, Optional[str]) -> Any
    if key not in given:
        return default
    value = given[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or not low <= value <= high:
        raise Refused("%s is %s." % (label, span or "%s to %s" % (_span(low), _span(high))))
    return int(round(value)) if whole else float(value)


def _only(given, allowed, title):
    # type: (Dict[str, Any], Tuple[str, ...], str) -> None
    for key in given:
        if key not in allowed:
            raise Refused('%s has no setting "%s".' % (title, key))


def _dict(value, what):
    # type: (Any, str) -> Dict[str, Any]
    if not isinstance(value, dict):
        raise Refused("%s could not be read." % what)
    return value


def _signed(given, key, label, whole=True):
    return _number(given, key, label, -100, 100, 0, whole=whole)


# ------------------------------------------------------------ shared pieces

def luma(image):
    # type: (np.ndarray) -> np.ndarray
    return image @ LUMA


def _spread(plane):
    # type: (np.ndarray) -> np.ndarray
    """A plane as three equal channels: far quicker in arithmetic with a picture than numpy's
    broadcasting of a trailing axis."""
    plane = np.ascontiguousarray(plane, dtype=np.float32)
    return cv2.merge([plane, plane, plane]).reshape(plane.shape + (3,))


def _shorter(image):
    # type: (np.ndarray) -> int
    return min(image.shape[0], image.shape[1])


def _blur(plane, sigma):
    # type: (np.ndarray, float) -> np.ndarray
    if sigma <= 0.05:
        return plane.copy()
    if sigma > 6.0:
        # A wide blur is worked out on a smaller copy and enlarged again: the same look, a
        # fraction of the time.
        height, width = plane.shape[:2]
        step = min(8, int(sigma / 3.0))
        small = cv2.resize(plane, (max(1, width // step), max(1, height // step)), interpolation=cv2.INTER_AREA)
        small = cv2.GaussianBlur(small, (0, 0), sigmaX=sigma / step, sigmaY=sigma / step, borderType=cv2.BORDER_REFLECT)
        return cv2.resize(small, (width, height), interpolation=cv2.INTER_LINEAR).reshape(plane.shape)
    return cv2.GaussianBlur(plane, (0, 0), sigmaX=float(sigma), sigmaY=float(sigma), borderType=cv2.BORDER_REFLECT)


class _Kept(object):
    """The last few results of a costly function of plain values (noise, a vignette's falloff),
    so that a drag of another slider does not pay for them again."""

    def __init__(self, size=4):
        self.size = size
        self.found = []  # type: List[Tuple[Any, Any]]

    def get(self, key, make):
        for index, (known, value) in enumerate(self.found):
            if known == key:
                self.found.append(self.found.pop(index))
                return value
        value = make()
        self.found.append((key, value))
        del self.found[:-self.size]
        return value


def _smoothstep(low, high, value):
    # type: (float, float, np.ndarray) -> np.ndarray
    if high <= low:
        return (value >= high).astype(np.float32)
    t = np.clip((value - low) / (high - low), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _relight(image, before, after):
    # type: (np.ndarray, np.ndarray, np.ndarray) -> np.ndarray
    """The picture with its luma moved from before to after, its colour kept: RGB scaled by the
    ratio of the two."""
    eps = 1e-3
    ratio = (after + eps) / (before + eps)
    return image * _spread(ratio)


def _rgb_to_hsv(image):
    # type: (np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]
    """Hue in degrees 0..360, saturation and value 0..1, of a picture clipped to 0..1."""
    hsv = cv2.cvtColor(np.ascontiguousarray(np.clip(image, 0.0, 1.0), dtype=np.float32), cv2.COLOR_RGB2HSV)
    return hsv[..., 0], hsv[..., 1], hsv[..., 2]


def _saturation_of(image):
    # type: (np.ndarray) -> np.ndarray
    """HSV saturation, 0..1, of a picture clipped to 0..1."""
    rgb = np.clip(image, 0.0, 1.0)
    value = rgb.max(axis=-1)
    return (value - rgb.min(axis=-1)) / np.maximum(value, 1e-6)


def _hsv_to_rgb(hue, saturation, value):
    # type: (np.ndarray, np.ndarray, np.ndarray) -> np.ndarray
    hsv = np.stack([np.mod(hue, 360.0), saturation, value], axis=-1).astype(np.float32)
    return cv2.cvtColor(hsv.reshape((-1, 1, 3)) if hsv.ndim != 3 else hsv, cv2.COLOR_HSV2RGB).reshape(hsv.shape)


TABLE_SIZE = 4096


def _table(function):
    # type: (Callable[[np.ndarray], np.ndarray]) -> np.ndarray
    """A pointwise change of 0..1 as a table of TABLE_SIZE values."""
    return np.asarray(function(np.linspace(0.0, 1.0, TABLE_SIZE, dtype=np.float64)), dtype=np.float32)


def _look_up(plane, table):
    # type: (np.ndarray, np.ndarray) -> np.ndarray
    """A table made by _table() read at each value of a plane (clipped to 0..1)."""
    index = np.clip(plane, 0.0, 1.0)
    index *= TABLE_SIZE - 1
    index += 0.5
    return table[index.astype(np.int32)]


def hue_colour(hue):
    # type: (float) -> np.ndarray
    """The pure colour of a hue in degrees, RGB 0..1."""
    rgb = _hsv_to_rgb(np.array([hue], np.float32), np.array([1.0], np.float32), np.array([1.0], np.float32))
    return rgb[0]


def hsl_weights(hue):
    # type: (np.ndarray) -> np.ndarray
    """Each colour range's weight for hues in degrees, shape hue.shape + (8,): a raised cosine
    falling to 0 at the neighbouring centres, so neighbouring weights sum to 1."""
    centres = [centre for _name, centre in HSL_CENTRES]
    weights = np.zeros(hue.shape + (len(centres),), dtype=np.float32)
    h = hue % 360.0
    for index, start in enumerate(centres):
        end = centres[(index + 1) % len(centres)] + (360.0 if index == len(centres) - 1 else 0.0)
        span = end - start
        offset = (h - start) % 360.0
        inside = offset < span
        t = np.where(inside, offset / span, 0.0)
        falling = 0.5 * (1.0 + np.cos(np.pi * t))
        weights[..., index] += np.where(inside, falling, 0.0)
        weights[..., (index + 1) % len(centres)] += np.where(inside, 1.0 - falling, 0.0)
    return weights


def wb_gains(temperature, tint):
    # type: (float, float) -> np.ndarray
    """Per-channel gains for a white balance, scaled so a mid grey keeps its luma."""
    warm = temperature / 100.0 * WB_TEMPERATURE
    green = tint / 100.0 * WB_TINT
    gains = np.array([1.0 + warm, 1.0 - green, 1.0 - warm], dtype=np.float32)
    return gains / float(gains @ LUMA)


def wb_neutral(rgb):
    # type: (Tuple[float, float, float]) -> Tuple[int, int]
    """The temperature and tint that make a colour grey, clamped to ±100."""
    r, g, b = (max(1e-4, float(value)) for value in rgb)
    warm = (b - r) / (r + b)                      # r(1 + w) = b(1 - w)
    green = 1.0 - r * (1.0 + warm) / g            # g(1 - t) = r(1 + w)
    temperature = int(round(max(-100.0, min(100.0, warm / WB_TEMPERATURE * 100.0))))
    tint = int(round(max(-100.0, min(100.0, green / WB_TINT * 100.0))))
    return temperature, tint


# ------------------------------------------------------------ noise reduction (10)

CLEAN_END = 20         # slots below this clean the source: applied at full size, before the copy
DENOISE_RANGE = 40.0   # at 100, the bilateral's range in levels (about 3 x a noise sigma of 13)


def _clean_denoise(given):
    _only(given, ("luminance", "colour"), "Noise reduction")
    return {"luminance": _number(given, "luminance", "Luminance noise", 0, 100, 0, whole=True),
            "colour": _number(given, "colour", "Colour noise", 0, 100, 0, whole=True)}


def _apply_denoise(image, settings, ctx):
    # Bilateral in YCrCb: luma with a small spatial reach (1.5 px), colour noise, which is
    # blotchy, with a wider one (3 px). It runs on the full picture (CLEAN_END), so the reach is
    # in its own pixels; the range is in 0..1 units.
    ycc = cv2.cvtColor(np.ascontiguousarray(image, dtype=np.float32), cv2.COLOR_RGB2YCrCb)
    for channels, share, reach in (((0,), settings["luminance"], 1.5), ((1, 2), settings["colour"], 3.0)):
        if share:
            for channel in channels:
                ycc[..., channel] = cv2.bilateralFilter(np.ascontiguousarray(ycc[..., channel]), 0,
                                                        share / 100.0 * DENOISE_RANGE / 255.0, reach)
    return cv2.cvtColor(ycc, cv2.COLOR_YCrCb2RGB)


register("denoise", 10, "Noise reduction", ("luminance", "colour"), _clean_denoise, _apply_denoise,
         lambda s: s["luminance"] == 0 and s["colour"] == 0)


# ------------------------------------------------------------ JPEG clean-up (11)

JPEG_FOUND = 1.10   # the grid's phase must beat the next one by this on both axes


def jpeg_grid(image):
    # type: (np.ndarray) -> Optional[Tuple[int, int]]
    """The column and row phase (0..7) after which JPEG's 8 x 8 blocks end, or None when the
    picture shows no such grid on both axes (never a JPEG, or resized since)."""
    level = luma(image)
    found = []
    for steps in (np.abs(np.diff(level, axis=1)).mean(axis=0), np.abs(np.diff(level, axis=0)).mean(axis=1)):
        if steps.size < 16:
            return None
        strength = np.array([steps[phase::8].mean() for phase in range(8)])
        first, second = np.sort(strength)[::-1][:2]
        if first < JPEG_FOUND * max(float(second), 1e-6):
            return None
        found.append(int(np.argmax(strength)))
    return found[0], found[1]


def _deblock(image, threshold, phases):
    # type: (np.ndarray, float, Tuple[int, int]) -> np.ndarray
    """Across each block edge, a step smaller than threshold (0..1), with both sides flat, is a
    block, not a drawn edge: it is spread over the 4 pixels around the edge (1/8, 3/8 | -3/8,
    -1/8). Columns first, then rows; the edges of one pass never share a pixel."""
    out = image.copy()
    for axis, phase in ((1, phases[0]), (0, phases[1])):
        view = out if axis == 1 else out.transpose(1, 0, 2)
        size = view.shape[1]
        edges = np.arange(phase, size - 2, 8)
        edges = edges[edges >= 1]
        if not edges.size:
            continue
        before, a0, a1, after = (view[:, edges + shift] for shift in (-1, 0, 1, 2))
        step = a1 - a0
        block = (np.abs(step) < threshold) & (np.abs(a0 - before) < threshold / 2) & (np.abs(after - a1) < threshold / 2)
        step = np.where(block, step, np.float32(0.0))
        for shift, weight in ((-1, 0.125), (0, 0.375), (1, -0.375), (2, -0.125)):
            view[:, edges + shift] += step * np.float32(weight)
    return out


def _clean_jpeg(given):
    _only(given, ("amount",), "JPEG clean-up")
    return {"amount": _number(given, "amount", "JPEG clean-up", 0, 100, 0, whole=True)}


def _apply_jpeg(image, settings, ctx):
    # Blocks smoothed where an 8 px grid is found, then a light bilateral over the halos around
    # edges. On the full picture (CLEAN_END): a copy has no 8 px grid.
    amount = settings["amount"]
    out = np.ascontiguousarray(image, dtype=np.float32)
    grid = jpeg_grid(out)
    if grid is not None:
        out = _deblock(out, (4.0 + 0.25 * amount) / 255.0, grid)
    return cv2.bilateralFilter(np.ascontiguousarray(out), 0, 0.12 * amount / 255.0, 3.0)


register("jpeg", 11, "JPEG clean-up", ("amount",), _clean_jpeg, _apply_jpeg, lambda s: s["amount"] == 0)


# ------------------------------------------------------------ white balance (20)

def _clean_wb(given):
    _only(given, ("temperature", "tint"), "White balance")
    return {"temperature": _signed(given, "temperature", "Temperature"), "tint": _signed(given, "tint", "Tint")}


def _apply_wb(image, settings, ctx):
    return image * wb_gains(settings["temperature"], settings["tint"])


register("white_balance", 20, "White balance", ("temperature", "tint"), _clean_wb, _apply_wb,
         lambda s: s["temperature"] == 0 and s["tint"] == 0)


# ------------------------------------------------------------ levels (30)

LEVELS_NEUTRAL = {"black": 0, "gamma": 1.0, "white": 255, "out_black": 0, "out_white": 255}


def _clean_levels(given):
    _only(given, ("channels",), "Levels")
    channels = _dict(given.get("channels", {}), "Levels")
    found = {}
    for name, level in channels.items():
        if name not in CHANNELS:
            raise Refused('Levels has no channel "%s".' % name)
        level = _dict(level, "Levels")
        _only(level, tuple(LEVELS_NEUTRAL), "Levels")
        done = {"black": _number(level, "black", "Black", 0, 253, 0, whole=True),
                "gamma": round(_number(level, "gamma", "Gamma", 0.1, 9.99, 1.0, span="0.10 to 9.99"), 2),
                "white": _number(level, "white", "White", 2, 255, 255, whole=True),
                "out_black": _number(level, "out_black", "Output black", 0, 255, 0, whole=True),
                "out_white": _number(level, "out_white", "Output white", 0, 255, 255, whole=True)}
        if done["white"] - done["black"] < 2:
            raise Refused("Black must be at least 2 below white.")
        found[name] = done
    return {"channels": found}


def _level(plane, level):
    low, high = level["black"] / 255.0, level["white"] / 255.0
    x = np.clip((plane - low) / (high - low), 0.0, 1.0)
    if level["gamma"] != 1.0:
        x = np.power(x, 1.0 / level["gamma"])
    return level["out_black"] / 255.0 + x * ((level["out_white"] - level["out_black"]) / 255.0)


def _per_channel(image, changes):
    # type: (np.ndarray, Dict[str, Callable[[np.ndarray], np.ndarray]]) -> np.ndarray
    """Pointwise changes of "all" and then of each channel's own, read from one table a channel.
    Each change clips what it is given to 0..1, as levels and curves do."""
    out = np.empty_like(image)
    every = changes.get("all")
    for index, name in enumerate("rgb"):
        own = changes.get(name)
        if every is None and own is None:
            out[..., index] = image[..., index]
            continue
        if every is not None and own is not None:
            function = (lambda first, then: lambda x: then(np.clip(first(x), 0.0, 1.0)))(every, own)
        else:
            function = every or own
        out[..., index] = _look_up(image[..., index], _table(function))
    return out


def _apply_levels(image, settings, ctx):
    return _per_channel(image, dict((name, (lambda level: lambda x: _level(x, level))(level))
                                    for name, level in settings["channels"].items() if level != LEVELS_NEUTRAL))


register("levels", 30, "Levels", ("channels",), _clean_levels, _apply_levels,
         lambda s: all(level == LEVELS_NEUTRAL for level in s["channels"].values()))


# ------------------------------------------------------------ haze (31)

HAZE_ADD = 0.5       # at +100, the mist's share
HAZE_SAMPLE = 256    # the longer side of the copy the mist and its veil are read on


def _small(image):
    # type: (np.ndarray) -> np.ndarray
    height, width = image.shape[:2]
    share = float(HAZE_SAMPLE) / max(height, width)
    if share >= 1.0:
        return image
    return cv2.resize(np.ascontiguousarray(image), (max(1, int(width * share)), max(1, int(height * share))),
                      interpolation=cv2.INTER_AREA)


def mist_colour(image):
    # type: (np.ndarray) -> np.ndarray
    """The colour of the picture's mist: the mean of its pixels with the highest dark channel
    (the 0.1 % brightest of a 7 px minimum over the three channels), read on a small copy, so the
    preview and the full size find the same."""
    small = _small(image)
    dark = cv2.erode(np.ascontiguousarray(small.min(axis=2)), np.ones((7, 7), np.uint8))
    count = max(1, dark.size // 1000)
    brightest = np.argpartition(dark.ravel(), -count)[-count:]
    return np.clip(small.reshape(-1, 3)[brightest].mean(axis=0), 0.05, 1.0).astype(np.float32)


def veil(image, mist):
    # type: (np.ndarray, np.ndarray) -> float
    """How much mist lies over the picture's darkest parts: the 0.5th percentile of its dark
    channel against the mist's colour, 0 to 0.95."""
    dark = (_small(image) / mist).min(axis=2)
    return float(np.clip(np.percentile(dark, 0.5), 0.0, 0.95))


def _clean_haze(given):
    _only(given, ("amount",), "Haze")
    return {"amount": _signed(given, "amount", "Haze")}


def _apply_haze(image, settings, ctx):
    # One model both ways: a picture seen through mist is J (1 - s) + A s. Above 0 the mist is
    # added; below 0 the picture's own veil is taken away. Global, not local: the dark channel
    # per area reads anime's flat bright areas (sky, white clothes) as mist.
    mist = mist_colour(image)
    share = settings["amount"] / 100.0
    if share > 0:
        s = HAZE_ADD * share
        return image * np.float32(1.0 - s) + mist * np.float32(s)
    s = -share * veil(image, mist)
    return (image - mist * np.float32(s)) / np.float32(1.0 - s)


register("haze", 31, "Haze", ("amount",), _clean_haze, _apply_haze, lambda s: s["amount"] == 0)


# ------------------------------------------------------------ curve (32)

def _clean_curve(given):
    _only(given, ("channels",), "Curve")
    channels = _dict(given.get("channels", {}), "Curve")
    found = {}
    for name, points in channels.items():
        if name not in CHANNELS:
            raise Refused('Curve has no channel "%s".' % name)
        if not isinstance(points, list) or not 2 <= len(points) <= 16:
            raise Refused("A curve has 2 to 16 points.")
        clean = []
        for point in points:
            if (not isinstance(point, (list, tuple)) or len(point) != 2
                    or any(isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or not 0 <= v <= 255 for v in point)):
                raise Refused("A curve's points are 0 to 255.")
            clean.append([round(float(point[0]), 2), round(float(point[1]), 2)])
        if any(b[0] <= a[0] for a, b in zip(clean, clean[1:])):
            raise Refused("A curve's points go from left to right.")
        found[name] = clean
    return {"channels": found}


def _straight(points):
    return all(abs(x - y) < 1e-6 for x, y in points)


def curve_table(points, size=1024):
    # type: (List[List[float]], int) -> np.ndarray
    """The curve through the points (0..255) as a table of `size` values over 0..1."""
    return _curve(points)(np.linspace(0.0, 1.0, size)).astype(np.float32)


def _curve(points):
    xs = np.array([p[0] for p in points], dtype=np.float64) / 255.0
    ys = np.array([p[1] for p in points], dtype=np.float64) / 255.0
    through = PchipInterpolator(xs, ys)
    return lambda x: np.clip(through(np.clip(x, xs[0], xs[-1])), 0.0, 1.0)


def _apply_curve(image, settings, ctx):
    return _per_channel(image, dict((name, _curve(points)) for name, points in settings["channels"].items()
                                    if not _straight(points)))


register("curve", 32, "Curve", ("channels",), _clean_curve, _apply_curve,
         lambda s: all(_straight(points) for points in s["channels"].values()))


# ------------------------------------------------------------ colour ranges (40)

HSL_FIELDS = ("hue", "saturation", "lightness")


def _clean_hsl(given):
    _only(given, ("ranges",), "Colour ranges")
    ranges = _dict(given.get("ranges", {}), "Colour ranges")
    names = dict(HSL_CENTRES)
    found = {}
    for name, values in ranges.items():
        if name not in names:
            raise Refused('Colour ranges has no range "%s".' % name)
        values = _dict(values, "Colour ranges")
        _only(values, HSL_FIELDS, "Colour ranges")
        found[name] = dict((field, _signed(values, field, "%s of %s" % (field.capitalize(), name.capitalize())))
                           for field in HSL_FIELDS)
    return {"ranges": found}


def _apply_hsl(image, settings, ctx):
    table = np.zeros((len(HSL_CENTRES), 3), dtype=np.float32)
    for index, (name, _centre) in enumerate(HSL_CENTRES):
        values = settings["ranges"].get(name)
        if values:
            table[index] = (values["hue"] * 0.3, values["saturation"] / 100.0, values["lightness"] / 100.0 * 0.3)
    if not table.any():
        return image
    hsv = cv2.cvtColor(np.ascontiguousarray(np.clip(image, 0.0, 1.0), dtype=np.float32), cv2.COLOR_RGB2HSV)
    # The weights depend on the hue alone: worked out once on a fine table of hues.
    bins = 1440
    moved = hsl_weights(np.arange(bins, dtype=np.float32) * (360.0 / bins)) @ table
    index = (hsv[..., 0] * (bins / 360.0) + 0.5).astype(np.int32)
    index %= bins
    saturation = hsv[..., 1].copy()
    hsv[..., 0] += np.take(moved[:, 0], index)
    hsv[..., 0] %= 360.0
    hsv[..., 1] *= 1.0 + np.take(moved[:, 1], index)
    np.clip(hsv[..., 1], 0.0, 1.0, out=hsv[..., 1])
    out = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)
    out += _spread(np.take(moved[:, 2], index) * saturation)
    if image.min() < 0.0 or image.max() > 1.0:
        # What lies outside 0..1 before is kept as it was moved, not clipped by the round trip.
        out += image - np.clip(image, 0.0, 1.0)
    return out


register("hsl", 40, "Colour ranges", ("ranges",), _clean_hsl, _apply_hsl,
         lambda s: all(not any(values.values()) for values in s["ranges"].values()))


# ------------------------------------------------------------ saturation and vibrance (41)

def _clean_saturation(given):
    _only(given, ("saturation", "vibrance"), "Saturation")
    return {"saturation": _signed(given, "saturation", "Saturation"), "vibrance": _signed(given, "vibrance", "Vibrance")}


def chroma_scaled(image, factor):
    # type: (np.ndarray, Any) -> np.ndarray
    """The picture with its chroma (what differs from its luma) scaled, its luma kept."""
    if not isinstance(factor, np.ndarray):
        # level + (rgb - level) * factor is one matrix on RGB.
        matrix = factor * np.eye(3, dtype=np.float32) + (1.0 - factor) * np.outer(np.ones(3, np.float32), LUMA)
        return cv2.transform(np.ascontiguousarray(image, dtype=np.float32), matrix.astype(np.float32)).reshape(image.shape)
    level = _spread(luma(image))
    out = image - level
    out *= _spread(factor)
    out += level
    return out


def _apply_saturation(image, settings, ctx):
    factor = 1.0 + settings["saturation"] / 100.0
    if settings["vibrance"]:
        _hue, saturation, _value = _rgb_to_hsv(image)
        factor = (1.0 + settings["vibrance"] / 100.0 * (1.0 - saturation)) * factor
    return chroma_scaled(image, factor)


register("saturation", 41, "Saturation", ("saturation", "vibrance"), _clean_saturation, _apply_saturation,
         lambda s: s["saturation"] == 0 and s["vibrance"] == 0)


# ------------------------------------------------------------ split toning (42)

def _clean_split(given):
    _only(given, ("shadows", "highlights", "balance"), "Split toning")
    found = {"balance": _signed(given, "balance", "Balance")}
    for key, title in (("shadows", "Shadows"), ("highlights", "Highlights")):
        tone = _dict(given.get(key, {}), "Split toning")
        _only(tone, ("hue", "amount"), "Split toning")
        found[key] = {"hue": _number(tone, "hue", "The hue of %s" % title.lower(), 0, 359, 0, whole=True),
                      "amount": _number(tone, "amount", "The amount of %s" % title.lower(), 0, 100, 0, whole=True)}
    return found


def _apply_split(image, settings, ctx):
    power = math.log(0.5) / math.log(0.5 + settings["balance"] / 400.0)
    tints = np.zeros((2, 3), np.float32)
    for row, key in enumerate(("shadows", "highlights")):
        tone = settings[key]
        colour = hue_colour(tone["hue"])
        tints[row] = (colour - float(colour @ LUMA)) * (tone["amount"] / 100.0 * SPLIT_STRENGTH)
    # Shadows by (1 - l)², highlights by l², l the luma moved so the two meet at the balance.
    weights = np.stack([_table(lambda x: (1.0 - x ** power) ** 2), _table(lambda x: x ** (2.0 * power))], axis=-1)
    return image + _look_up(luma(image), weights) @ tints


register("split_toning", 42, "Split toning", ("shadows", "highlights", "balance"), _clean_split, _apply_split,
         lambda s: s["shadows"]["amount"] == 0 and s["highlights"]["amount"] == 0)


# ------------------------------------------------------------ colour_match (44)

# Colours like another picture: the mean and the spread of each channel of the picture in Lab
# moved to those of the other one (Reinhard, Adhikhmin, Gooch and Shirley, "Color Transfer
# between Images", 2001). The other picture's numbers are kept in the step, so a look made with
# it goes on any picture without the other one at hand.
MATCH_RANGES = ((0.0, 100.0), (-128.0, 128.0), (-128.0, 128.0))
MATCH_SPREAD = (0.5, 100.0)


def colour_stats(image):
    # type: (Any) -> Dict[str, List[float]]
    """{"mean", "spread"} of a picture (a PIL image or float RGB 0..1) in Lab, L 0..100."""
    if not isinstance(image, np.ndarray):
        image = image.convert("RGB")
        image.thumbnail((512, 512))
        image = np.asarray(image, np.float32) / 255.0
    lab = cv2.cvtColor(np.clip(image, 0, 1).astype(np.float32), cv2.COLOR_RGB2Lab).reshape(-1, 3)
    return {"mean": [round(float(value), 3) for value in lab.mean(axis=0)],
            "spread": [round(max(MATCH_SPREAD[0], float(value)), 3) for value in lab.std(axis=0)]}


def _clean_match(given):
    _only(given, ("name", "mean", "spread", "amount", "tone"), "Colours like a picture")
    name = given.get("name", "")
    if not isinstance(name, str) or len(name) > MAX_NAME * 2:
        raise Refused("The name of the picture whose colours are taken is too long.")
    found = {"name": name}
    for key, ranges in (("mean", MATCH_RANGES), ("spread", (MATCH_SPREAD,) * 3)):
        values = given.get(key)
        if values is None:
            values = [50.0, 0.0, 0.0] if key == "mean" else [20.0, 10.0, 10.0]
        if not isinstance(values, list) or len(values) != 3:
            raise Refused("The colours of the other picture could not be read.")
        found[key] = []
        for value, (low, high) in zip(values, ranges):
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or not low <= value <= high:
                raise Refused("The colours of the other picture could not be read.")
            found[key].append(float(value))
    found["amount"] = _number(given, "amount", "How much of its colour", 0, 100, 100, whole=True)
    found["tone"] = _number(given, "tone", "How much of its light", 0, 100, 0, whole=True)
    return found


def _apply_match(image, settings, ctx):
    lab = cv2.cvtColor(np.clip(image, 0, 1).astype(np.float32), cv2.COLOR_RGB2Lab)
    flat = lab.reshape(-1, 3)
    mean, spread = flat.mean(axis=0), np.maximum(flat.std(axis=0), MATCH_SPREAD[0])
    moved = lab.copy()
    for channel, share in ((0, settings["tone"] / 100.0), (1, settings["amount"] / 100.0), (2, settings["amount"] / 100.0)):
        if share:
            target = (lab[..., channel] - mean[channel]) * (settings["spread"][channel] / spread[channel]) + settings["mean"][channel]
            moved[..., channel] = lab[..., channel] + (target - lab[..., channel]) * share
    moved[..., 0] = np.clip(moved[..., 0], 0, 100)
    out = cv2.cvtColor(moved, cv2.COLOR_Lab2RGB)
    # Only what the step changed, so values outside 0..1 that came in go on as they were.
    return image + (out - np.clip(image, 0, 1))


register("colour_match", 44, "Colours like a picture", ("name", "mean", "spread", "amount", "tone"), _clean_match, _apply_match,
         lambda s: s["amount"] == 0 and s["tone"] == 0)


# ------------------------------------------------------------ gradient map (45)

# Gradient map and halftone are drawn by the app's server only (app/server/src/grade.rs); the
# engine checks their settings as the server does and refuses to draw them.
DRAWN_BY_THE_APP = "%s is drawn by the app, not by the engine alone."
MAX_STOPS = 5
_HEX = "0123456789abcdefABCDEF"


def _hex_colour(value):
    # type: (Any) -> Optional[str]
    if isinstance(value, str) and len(value.encode("utf-8")) == 7 and value[:1] == "#" and all(c in _HEX for c in value[1:]):
        return value.lower()
    return None


def _clean_gradient_map(given):
    _only(given, ("amount", "stops"), "Gradient map")
    amount = _number(given, "amount", "Gradient map", 0, 100, 0, whole=True)
    if "stops" not in given:
        return {"amount": amount, "stops": [[0, "#000000"], [100, "#ffffff"]]}
    stops = given["stops"]
    if not isinstance(stops, list) or not 2 <= len(stops) <= MAX_STOPS:
        raise Refused("A gradient map has 2 to %d colours." % MAX_STOPS)
    clean = []
    last = 0
    for stop in stops:
        if not isinstance(stop, list) or len(stop) != 2:
            raise Refused("A gradient map's colour could not be read.")
        at = _number({"at": stop[0]}, "at", "The place of a colour", 0, 100, 0, whole=True)
        colour = _hex_colour(stop[1])
        if colour is None:
            raise Refused("A gradient map's colours are written as #rrggbb.")
        if at < last:
            raise Refused("A gradient map's colours go from left to right.")
        last = at
        clean.append([at, colour])
    return {"amount": amount, "stops": clean}


def _drawn_by_the_app(title):
    def apply(image, settings, ctx):
        raise Refused(DRAWN_BY_THE_APP % title)
    return apply


register("gradient_map", 45, "Gradient map", ("amount", "stops"), _clean_gradient_map, _drawn_by_the_app("Gradient map"),
         lambda s: s["amount"] == 0)


# ------------------------------------------------------------ lut (43)

# The LUTs taken in are kept by luts.Luts in NyxDiffusion's data; a step names one by id, with its
# name so that a missing one can be named. The store of this process is set by use_luts().
LUTS = None  # type: Optional[Any]


def use_luts(store):
    # type: (Any) -> None
    """The store LUT steps are looked up in (web.Works sets it)."""
    global LUTS
    LUTS = store


def _clean_lut(given):
    _only(given, ("lut", "name", "strength"), "LUT")
    lut = given.get("lut", "")
    name = given.get("name", "")
    if not (lut == "" or luts.is_id(lut)) or not isinstance(name, str) or len(name) > luts.MAX_NAME:
        raise Refused("The LUT could not be read.")
    return {"lut": lut, "name": name, "strength": _number(given, "strength", "LUT strength", 0, 100, 100, whole=True)}


def _missing(settings):
    # type: (Dict[str, Any]) -> str
    if settings["name"]:
        return "The LUT “%s” is not here: import its .cube file again, or turn it off." % settings["name"]
    return "The LUT is not here: import its .cube file again, or turn it off."


def lut_missing(stack):
    # type: (Dict[str, Any]) -> Optional[str]
    """For a checked stack: the sentence for the first LUT step that is on, changes something,
    and whose LUT is not here; None when every one is."""
    for step in stack["steps"]:
        if step["op"] == "lut" and step["on"] and not step_neutral(step):
            if LUTS is None or LUTS.find(step["lut"]) is None:
                return _missing(step)
    return None


def _apply_lut(image, settings, ctx):
    prepared = LUTS.get(settings["lut"]) if LUTS is not None else None
    if prepared is None:
        raise Refused(_missing(settings))
    return luts.apply_lut(image, prepared, settings["strength"] / 100.0)


register("lut", 43, "LUT", ("lut", "name", "strength"), _clean_lut, _apply_lut,
         lambda s: s["lut"] == "" or s["strength"] == 0)


# ------------------------------------------------------------ clarity (50)

def _clean_clarity(given):
    _only(given, ("amount",), "Clarity")
    return {"amount": _signed(given, "amount", "Clarity")}


def clarity(image, amount):
    # type: (np.ndarray, float) -> np.ndarray
    level = luma(image)
    detail = level - _blur(level, 0.015 * _shorter(image))
    mid = np.clip(level, 0.0, 1.0)
    after = level + (amount / 100.0) * detail * (4.0 * mid * (1.0 - mid))
    return _relight(image, level, after)


def _apply_clarity(image, settings, ctx):
    return clarity(image, settings["amount"])


register("clarity", 50, "Clarity", ("amount",), _clean_clarity, _apply_clarity, lambda s: s["amount"] == 0)


# ------------------------------------------------------------ sharpen (51)

def _clean_sharpen(given):
    _only(given, ("amount", "radius", "edges"), "Sharpen")
    return {"amount": _number(given, "amount", "Sharpen", 0, 150, 0, whole=True),
            "radius": round(_number(given, "radius", "Radius", 0.5, 3.0, 1.0, span="0.5 to 3.0"), 2),
            "edges": _number(given, "edges", "Edges only", 0, 100, 0, whole=True)}


def sharpen(image, amount, radius, edges, scale):
    # type: (np.ndarray, float, float, float, float) -> np.ndarray
    """An unsharp mask on luma, held back on flat areas by `edges` (0..100)."""
    sigma = max(0.3, radius * scale)
    level = luma(image)
    detail = level - _blur(level, sigma)
    if edges:
        gx = cv2.Sobel(level, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(level, cv2.CV_32F, 0, 1, ksize=3)
        # A gradient per pixel grows as the copy shrinks: scaled back to the full size's.
        strength = _blur(np.sqrt(gx * gx + gy * gy) * scale, 2.0 * sigma)
        found = np.clip(strength / 0.25, 0.0, 1.0)
        share = edges / 100.0
        detail = detail * ((1.0 - share) + share * found)
    return image + _spread((amount / 100.0) * detail)


def _apply_sharpen(image, settings, ctx):
    return sharpen(image, settings["amount"], settings["radius"], settings["edges"], ctx["scale"])


register("sharpen", 51, "Sharpen", ("amount", "radius", "edges"), _clean_sharpen, _apply_sharpen, lambda s: s["amount"] == 0)


# ------------------------------------------------------------ fine detail (52)

FINE_LO = 1.5  # the band's inner blur, px of the full picture
FINE_HI = 6.0  # its outer blur
FINE_HOLD = 0.03  # band swings well above this (drawn lines, edges) are held back
FINE_UP = 1.5  # gain to the right
FINE_DOWN = 1.0  # gain to the left


def _clean_fine_detail(given):
    _only(given, ("amount",), "Fine detail")
    return {"amount": _signed(given, "amount", "Fine detail")}


def fine_detail(image, amount, scale):
    # type: (np.ndarray, float, float) -> np.ndarray
    """Contrast of the 4-16 px band of luma; large swings (drawn lines) are held back."""
    level = luma(image)
    band = _blur(level, max(0.3, FINE_LO * scale)) - _blur(level, max(0.3, FINE_HI * scale))
    held = band / (1.0 + (band / FINE_HOLD) ** 2)
    gain = FINE_UP if amount > 0 else FINE_DOWN
    return _relight(image, level, level + gain * (amount / 100.0) * held)


def _apply_fine_detail(image, settings, ctx):
    return fine_detail(image, settings["amount"], ctx["scale"])


register("fine_detail", 52, "Fine detail", ("amount",), _clean_fine_detail, _apply_fine_detail,
         lambda s: s["amount"] == 0)


# ------------------------------------------------------------ depth of field (61)

# Drawn by the app's server only (app/server/src/grade.rs), which keeps each picture's depth map.
ONLY_THE_APP = "Depth of field and depth masks are drawn by the app, not by the engine alone."


def _point_or(given, key, what, start):
    return list(start) if key not in given else _point(given[key], what)


def _clean_depth_of_field(given):
    _only(given, ("amount", "source", "focus", "zone", "near", "from", "to"), "Depth of field")
    source = given.get("source", "depth")
    if source not in ("depth", "gradient") or not isinstance(source, str):
        raise Refused("Depth of field works by the depth or by a gradient.")
    near = given.get("near", False)
    if not isinstance(near, bool):
        raise Refused("Near blur: on or off.")
    start = _point_or(given, "from", "The gradient's start", (0.5, 1.0))
    end = _point_or(given, "to", "The gradient's end", (0.5, 0.0))
    if start == end:
        raise Refused("Draw a longer gradient.")
    return {"amount": _number(given, "amount", "Blur", 0, 100, 0, whole=True), "source": source,
            "focus": _point_or(given, "focus", "The focus", (0.5, 0.5)),
            "zone": _number(given, "zone", "Sharp zone", 0, 100, 20, whole=True), "near": near, "from": start, "to": end}


def _apply_depth_of_field(image, settings, ctx):
    raise Refused(ONLY_THE_APP)


register("depth_of_field", 61, "Depth of field", ("amount", "source", "focus", "zone", "near", "from", "to"),
         _clean_depth_of_field, _apply_depth_of_field, lambda s: s["amount"] == 0)


# ------------------------------------------------------------ bloom (70)

def _clean_bloom(given):
    _only(given, ("amount", "threshold", "spread"), "Bloom")
    return {"amount": _number(given, "amount", "Bloom", 0, 100, 0, whole=True),
            "threshold": _number(given, "threshold", "From", 50, 100, 80, whole=True),
            "spread": _number(given, "spread", "Spread", 1, 100, 40, whole=True)}


def _apply_bloom(image, settings, ctx):
    height, width = image.shape[:2]
    cut = settings["threshold"] / 100.0
    small = cv2.resize(np.ascontiguousarray(image), (max(1, width // 4), max(1, height // 4)), interpolation=cv2.INTER_AREA)
    small = small * _spread(_smoothstep(cut - 0.05, cut + 0.05, luma(small)))
    share = 0.005 + (settings["spread"] - 1) / 99.0 * 0.055
    small = _blur(small, share * _shorter(image) / 4.0)
    glow = cv2.resize(small, (width, height), interpolation=cv2.INTER_LINEAR)
    glow = np.clip(glow * (settings["amount"] / 100.0), 0.0, 1.0)
    return 1.0 - (1.0 - image) * (1.0 - glow)


register("bloom", 70, "Bloom", ("amount", "threshold", "spread"), _clean_bloom, _apply_bloom, lambda s: s["amount"] == 0)


# ------------------------------------------------------------ glow from a point (71)

def _clean_glow(given):
    _only(given, ("strength", "reach", "hue", "colour", "x", "y"), "Glow from a point")
    found = {"strength": _number(given, "strength", "Glow strength", 0, 100, 0, whole=True),
             "reach": _number(given, "reach", "Reach", 1, 100, 50, whole=True),
             "hue": _number(given, "hue", "The glow's hue", 0, 359, 36, whole=True),
             "colour": _number(given, "colour", "The glow's colour", 0, 100, 60, whole=True)}
    for key, start in (("x", 0.5), ("y", 0.25)):
        found[key] = round(_number(given, key, "The glow's point", 0, 1, start, span="0 to 1 across and down"), 4)
    return found


def glow_sigma(reach, full, scale):
    # type: (float, Tuple[int, int], float) -> float
    """The glow's spread in pixels of the copy: a share of the full picture's diagonal."""
    return (0.05 + reach / 100.0 * 0.6) * math.hypot(full[0], full[1]) * scale / 2.0


def _apply_glow(image, settings, ctx):
    # A Gaussian falloff of light from the point, screen-blended in white mixed with the hue.
    height, width = image.shape[:2]
    sigma = glow_sigma(settings["reach"], ctx["full"], ctx["scale"])
    xs = (np.arange(width, dtype=np.float32) + 0.5 - settings["x"] * width) ** 2
    ys = (np.arange(height, dtype=np.float32) + 0.5 - settings["y"] * height) ** 2
    falloff = np.exp(-(ys[:, None] + xs[None, :]) / np.float32(2.0 * sigma * sigma))
    share = settings["colour"] / 100.0
    tint = ((1.0 - share) + share * hue_colour(settings["hue"])).astype(np.float32)
    light = _spread(falloff * np.float32(settings["strength"] / 100.0)) * tint
    return 1.0 - (1.0 - image) * (1.0 - light)


register("glow", 71, "Glow from a point", ("strength", "reach", "hue", "colour", "x", "y"), _clean_glow, _apply_glow,
         lambda s: s["strength"] == 0)


# ------------------------------------------------------------ vignette (72)

def _clean_vignette(given):
    _only(given, ("amount", "midpoint", "roundness", "feather"), "Vignette")
    return {"amount": _signed(given, "amount", "Vignette"),
            "midpoint": _number(given, "midpoint", "Midpoint", 0, 100, 50, whole=True),
            "roundness": _signed(given, "roundness", "Roundness"),
            "feather": _number(given, "feather", "Feather", 0, 100, 50, whole=True)}


_FALLOFF = _Kept()


def _falloff(height, width, midpoint, roundness, feather):
    half_x, half_y = width / 2.0, height / 2.0
    t = (roundness + 100) / 200.0
    circle = math.sqrt(half_x * half_y)
    reach_x = half_x ** (1.0 - t) * circle ** t
    reach_y = half_y ** (1.0 - t) * circle ** t
    xs = (np.arange(width, dtype=np.float32) + 0.5 - half_x) / reach_x
    ys = (np.arange(height, dtype=np.float32) + 0.5 - half_y) / reach_y
    distance = np.sqrt(ys[:, None] ** 2 + xs[None, :] ** 2)
    start = 0.25 + midpoint / 100.0 * 0.9
    width_of_edge = 0.03 + feather / 100.0 * 1.0
    return _spread(np.power(np.clip((distance - start) / width_of_edge, 0.0, 1.0), 2.2))


def _apply_vignette(image, settings, ctx):
    height, width = image.shape[:2]
    key = (height, width, settings["midpoint"], settings["roundness"], settings["feather"])
    falloff = _FALLOFF.get(key, lambda: _falloff(*key))
    amount = settings["amount"] / 100.0
    if amount < 0:
        return image * (1.0 + amount * falloff)
    return image + (1.0 - image) * (amount * falloff)


register("vignette", 72, "Vignette", ("amount", "midpoint", "roundness", "feather"), _clean_vignette, _apply_vignette,
         lambda s: s["amount"] == 0)


# ------------------------------------------------------------ line art (74)

def _clean_line_art(given):
    _only(given, ("amount", "detail", "width", "clean", "tones", "size"), "Line art")
    return {"amount": _number(given, "amount", "Line art", 0, 100, 0, whole=True),
            "detail": _number(given, "detail", "Detail", 0, 100, 50, whole=True),
            "width": _number(given, "width", "Line width", 1, 5, 1, whole=True),
            "clean": _number(given, "clean", "Clean-up", 0, 100, 10, whole=True),
            "tones": _number(given, "tones", "Tones", 0, 3, 0, whole=True),
            "size": _number(given, "size", "Tone cell size", 2, 40, 6, whole=True)}


register("line_art", 74, "Line art", ("amount", "detail", "width", "clean", "tones", "size"), _clean_line_art,
         _drawn_by_the_app("Line art"), lambda s: s["amount"] == 0)


# ------------------------------------------------------------ halftone (75)

def _word(given, key, words, start, sorry):
    value = given.get(key, start)
    if not isinstance(value, str) or value not in words:
        raise Refused(sorry)
    return value


def _clean_halftone(given):
    _only(given, ("amount", "mode", "shape", "size", "angle"), "Halftone")
    amount = _number(given, "amount", "Halftone", 0, 100, 0, whole=True)
    mode = _word(given, "mode", ("mono", "colour"), "mono", "Halftone is in black or in print colours.")
    shape = _word(given, "shape", ("dot", "line"), "dot", "Halftone is made of dots or of lines.")
    size = _number(given, "size", "Cell size", 2, 40, 8, whole=True)
    angle = _number(given, "angle", "Angle", 0, 90, 45, whole=True)
    return {"amount": amount, "mode": mode, "shape": shape, "size": size, "angle": angle}


register("halftone", 75, "Halftone", ("amount", "mode", "shape", "size", "angle"), _clean_halftone, _drawn_by_the_app("Halftone"),
         lambda s: s["amount"] == 0)


# ------------------------------------------------------------ chromatic aberration (80)

ABERRATION_SHIFT = 0.005  # at 100, the corners' red and blue move this share of the shorter side


def _clean_aberration(given):
    _only(given, ("amount",), "Chromatic aberration")
    return {"amount": _signed(given, "amount", "Chromatic aberration")}


def _apply_aberration(image, settings, ctx):
    # At 100 the corners' red moves out, and their blue in, by 0.5 % of the full picture's
    # shorter side; the centre stays. Negative amounts swap red and blue.
    height, width = image.shape[:2]
    shift = settings["amount"] / 100.0 * ABERRATION_SHIFT * min(ctx["full"]) * ctx["scale"]  # px on this copy
    corner = math.hypot(width / 2.0, height / 2.0)
    out = image.copy()
    for channel, sign in ((0, 1.0), (2, -1.0)):
        s = 1.0 + sign * shift / corner
        matrix = np.float32([[s, 0, (1 - s) * (width - 1) / 2.0], [0, s, (1 - s) * (height - 1) / 2.0]])
        out[..., channel] = cv2.warpAffine(np.ascontiguousarray(image[..., channel]), matrix, (width, height),
                                           flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    return out


register("aberration", 80, "Chromatic aberration", ("amount",), _clean_aberration, _apply_aberration,
         lambda s: s["amount"] == 0)


# ------------------------------------------------------------ grain (81)

def _clean_grain(given):
    _only(given, ("amount", "size", "colour"), "Grain")
    return {"amount": _number(given, "amount", "Grain", 0, 100, 0, whole=True),
            "size": round(_number(given, "size", "Size", 0.5, 3.0, 1.0, span="0.5 to 3.0"), 2),
            "colour": _number(given, "colour", "Colour", 0, 100, 0, whole=True)}


def _noise(rng, height, width, cell, channels):
    """Gaussian noise of one cell size over a plane of that size: drawn at 1/cell resolution and
    enlarged bicubic, or, for cells under a pixel, drawn per pixel with the spread an average of
    that many cells would have."""
    if cell >= 1.0:
        small = rng.standard_normal((max(1, int(math.ceil(height / cell))), max(1, int(math.ceil(width / cell))), channels),
                                    dtype=np.float32)
        big = cv2.resize(small, (width, height), interpolation=cv2.INTER_CUBIC)
        return big.reshape(height, width, channels)
    return rng.standard_normal((height, width, channels), dtype=np.float32) * cell


_GRAIN = _Kept()


def _grain(seed, height, width, cell, colour):
    rng = np.random.default_rng(seed)
    mono = _spread(_noise(rng, height, width, cell, 1)[..., 0])
    if not colour:
        return mono
    share = colour / 100.0
    return (1.0 - share) * mono + share * _noise(rng, height, width, cell, 3)


def _apply_grain(image, settings, ctx):
    height, width = image.shape[:2]
    cell = settings["size"] * ctx["scale"]
    key = (int(ctx["seed"]), height, width, cell, settings["colour"])
    noise = _GRAIN.get(key, lambda: _grain(key[0], height, width, cell, settings["colour"]))
    level = np.clip(luma(image), 0.0, 1.0)
    weight = _spread(4.0 * level * (1.0 - level) * (settings["amount"] / 100.0 * GRAIN_STRENGTH))
    return image + noise * weight


register("grain", 81, "Grain", ("amount", "size", "colour"), _clean_grain, _apply_grain, lambda s: s["amount"] == 0)


# ------------------------------------------------------------ parts (60)

PART_FIELDS = ("brightness", "contrast", "temperature", "tint", "saturation", "clarity", "sharpen", "fine_detail")
PART_LABELS = {"brightness": "Brightness", "contrast": "Contrast", "temperature": "Temperature", "tint": "Tint",
               "saturation": "Saturation", "clarity": "Clarity", "sharpen": "Sharpen", "fine_detail": "Fine detail"}
MASK_KINDS = ("brush", "gradient", "luminance", "depth")


def read_map(text):
    # type: (Any) -> Optional[np.ndarray]
    """A brush map as coverage 0..1, or None for an empty one; Refused when it cannot be read."""
    if text in (None, ""):
        return None
    sorry = Refused("The painted mask could not be read: paint it again.")
    if not isinstance(text, str):
        raise sorry
    try:
        data = base64.b64decode(text.split(",", 1)[-1], validate=True)
    except (binascii.Error, ValueError):
        raise sorry
    if len(data) > MAP_BYTES:
        raise sorry
    try:
        with Image.open(io.BytesIO(data)) as found:
            if found.format != "PNG" or max(found.size) > MAP_SIDE:
                raise sorry
            plane = np.asarray(found.convert("L"), dtype=np.float32) / 255.0
    except Refused:
        raise
    except Exception:
        raise sorry
    return plane


def _point(value, what):
    if (not isinstance(value, (list, tuple)) or len(value) != 2
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or not 0 <= v <= 1 for v in value)):
        raise Refused("%s is a point of the picture, 0 to 1 across and down." % what)
    return [round(float(value[0]), 4), round(float(value[1]), 4)]


def _clean_mask(given):
    mask = _dict(given, "A part's mask")
    kind = mask.get("kind")
    if kind not in MASK_KINDS:
        raise Refused('A part has no mask called "%s".' % kind)
    invert = mask.get("invert", False)
    if not isinstance(invert, bool):
        raise Refused("A mask's Invert is on or off.")
    if kind == "brush":
        _only(mask, ("kind", "invert", "map"), "A brush mask")
        read_map(mask.get("map"))
        return {"kind": kind, "invert": invert, "map": mask.get("map") or ""}
    if kind == "gradient":
        _only(mask, ("kind", "invert", "from", "to"), "A gradient mask")
        start, end = _point(mask.get("from"), "The gradient's start"), _point(mask.get("to"), "The gradient's end")
        if start == end:
            raise Refused("Draw a longer gradient.")
        return {"kind": kind, "invert": invert, "from": start, "to": end}
    title, start, stop = ("A depth mask", 50, 100) if kind == "depth" else ("A brightness mask", 0, 35)
    _only(mask, ("kind", "invert", "from", "to", "soft"), title)
    found = {"kind": kind, "invert": invert,
             "from": _number(mask, "from", "From", 0, 100, start, whole=True),
             "to": _number(mask, "to", "To", 0, 100, stop, whole=True),
             "soft": _number(mask, "soft", "Soft", 0, 50, 10, whole=True)}
    if found["from"] >= found["to"]:
        raise Refused("From must be below To.")
    return found


def _clean_part(given):
    part = _dict(given, "A part")
    _only(part, ("name", "on", "mask", "adjust"), "A part")
    name = part.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= MAX_NAME:
        raise Refused("A part's name is 1 to %d characters." % MAX_NAME)
    on = part.get("on", True)
    if not isinstance(on, bool):
        raise Refused("A part is on or off.")
    adjust = _dict(part.get("adjust", {}), "A part's sliders")
    _only(adjust, PART_FIELDS, "A part")
    sliders = dict((field, _signed(adjust, field, PART_LABELS[field])) for field in PART_FIELDS if field != "sharpen")
    sliders["sharpen"] = _number(adjust, "sharpen", "Sharpen", 0, 100, 0, whole=True)
    return {"name": name.strip(), "on": on, "mask": _clean_mask(part.get("mask")), "adjust": sliders}


def mask_plane(mask, image, level):
    # type: (Dict[str, Any], np.ndarray, np.ndarray) -> Optional[np.ndarray]
    """A part's mask over the picture, 0..1, inverted when asked; None when it covers nothing."""
    height, width = image.shape[:2]
    kind = mask["kind"]
    if kind == "brush":
        found = read_map(mask.get("map"))
        if found is None:
            plane = np.zeros((height, width), np.float32)
        else:
            plane = cv2.resize(found, (width, height), interpolation=cv2.INTER_LINEAR)
    elif kind == "gradient":
        x0, y0 = mask["from"][0] * width, mask["from"][1] * height
        x1, y1 = mask["to"][0] * width, mask["to"][1] * height
        dx, dy = x1 - x0, y1 - y0
        length = dx * dx + dy * dy
        xs = np.arange(width, dtype=np.float32) + 0.5 - x0
        ys = np.arange(height, dtype=np.float32) + 0.5 - y0
        t = (ys[:, None] * dy + xs[None, :] * dx) / max(length, 1e-6)
        plane = 1.0 - _smoothstep(0.0, 1.0, t)
    elif kind == "depth":
        raise Refused(ONLY_THE_APP)
    else:
        value = level * 100.0
        soft = float(mask["soft"])
        plane = _smoothstep(mask["from"] - soft, mask["from"], value) * (1.0 - _smoothstep(mask["to"], mask["to"] + soft, value))
        if soft == 0:
            plane = ((value >= mask["from"]) & (value <= mask["to"])).astype(np.float32)
    if mask.get("invert"):
        plane = 1.0 - plane
    plane = np.clip(plane, 0.0, 1.0).astype(np.float32)
    return plane if plane.max() > 0 else None


def coverage(mask, image):
    # type: (Dict[str, Any], np.ndarray) -> float
    """The mask's mean coverage of the picture, 0..1."""
    plane = mask_plane(mask, image, np.clip(luma(image), 0.0, 1.0))
    return 0.0 if plane is None else float(plane.mean())


def part_neutral(part):
    # type: (Dict[str, Any]) -> bool
    return not any(part["adjust"].values())


def adjust_part(image, sliders, ctx):
    # type: (np.ndarray, Dict[str, Any], Dict[str, Any]) -> np.ndarray
    """The whole picture changed by a part's sliders, before its mask is laid over it."""
    out = image
    if sliders["temperature"] or sliders["tint"]:
        out = out * wb_gains(sliders["temperature"], sliders["tint"])
    if sliders["brightness"]:
        out = out * (2.0 ** (sliders["brightness"] / 100.0 * 1.5 / 2.2))
    if sliders["contrast"]:
        out = (out - 0.5) * (1.0 + sliders["contrast"] / 100.0) + 0.5
    if sliders["saturation"]:
        out = chroma_scaled(out, 1.0 + sliders["saturation"] / 100.0)
    if sliders["clarity"]:
        out = clarity(out, sliders["clarity"])
    if sliders["sharpen"]:
        out = sharpen(out, sliders["sharpen"], 1.0, 30, ctx["scale"])
    if sliders["fine_detail"]:
        out = fine_detail(out, sliders["fine_detail"], ctx["scale"])
    return out


def _apply_parts(image, parts, ctx):
    level = np.clip(luma(image), 0.0, 1.0)
    out = image
    for part in parts:
        if not part["on"] or part_neutral(part):
            continue
        plane = mask_plane(part["mask"], out, level)
        if plane is None:
            continue
        adjusted = adjust_part(out, part["adjust"], ctx)
        out = out + _spread(plane) * (adjusted - out)
    return out


# ------------------------------------------------------------ steps of add-ons

ADDED_SLOT = 90
ADDED_PREFIX = "addon:"


def _clean_added(title, settings, labels):
    # type: (str, Dict[str, Any], Dict[str, str]) -> Callable[[Dict[str, Any]], Dict[str, Any]]
    def clean(given):
        _only(given, tuple(settings), title)
        out = {}
        for key, (default, low, high) in settings.items():
            label = labels.get(key, key)
            if key not in given:
                out[key] = default
            elif isinstance(default, bool):
                if not isinstance(given[key], bool):
                    raise Refused("%s is on or off." % label)
                out[key] = given[key]
            elif isinstance(default, str):
                if given[key] not in low:
                    raise Refused("%s is one of %s." % (label, ", ".join(low)))
                out[key] = given[key]
            else:
                out[key] = _number(given, key, label, low, high, default, whole=isinstance(default, int))
        return out
    return clean


def _apply_added(title, code):
    # type: (str, Callable[..., Any]) -> Callable[..., np.ndarray]
    def apply_it(image, settings, ctx):
        try:
            # Steps before it may leave values below 0 and above 1; what follows it cuts them off anyway.
            made = code(np.clip(image, 0.0, 1.0), dict(settings), dict(ctx))
        except Exception as error:
            raise Refused("%s (of an add-on) failed: %s" % (title, error))
        made = np.asarray(made) if made is not None else None
        if made is None or made.shape != image.shape:
            raise Refused("%s (of an add-on) gave back no picture of the same size." % title)
        return np.nan_to_num(made.astype(np.float32, copy=False))
    return apply_it


def set_added(steps):
    # type: (Dict[str, Dict[str, Any]]) -> None
    """The steps of the add-ons that are on, as the engine loaded them: {"<id>:<name>": {"label",
    "settings" (read_settings), "labels", "apply" (the add-on's own)}}; those set before go."""
    for name in [name for name in OPS if name.startswith(ADDED_PREFIX)]:
        del OPS[name]
    for key, step in steps.items():
        defaults = dict((field, limits[0]) for field, limits in step["settings"].items())
        register(ADDED_PREFIX + key, ADDED_SLOT, step["label"], tuple(step["settings"]),
                 _clean_added(step["label"], step["settings"], step["labels"]),
                 _apply_added(step["label"], step["apply"]),
                 lambda settings, defaults=defaults: all(settings.get(key) == value for key, value in defaults.items()))


def added_steps(stack):
    # type: (Dict[str, Any]) -> List[Dict[str, Any]]
    """The steps of add-ons in a checked stack that are on and change something."""
    return [step for step in stack["steps"] if step["op"].startswith(ADDED_PREFIX) and step["on"] and not step_neutral(step)]


# ------------------------------------------------------------ the stack

def empty():
    # type: () -> Dict[str, Any]
    return {"v": VERSION, "steps": [], "parts": []}


# The op of an add-on's step, as addons.py takes their ids and names.
ADDED_OP = re.compile(r"^addon:[a-z0-9][a-z0-9-]{1,62}:[a-z0-9][a-z0-9-]{0,39}\Z")


def _could_be_added(step):
    # type: (Dict[str, Any]) -> bool
    """Whether a step whose add-on is not here could be one: its op, and at most 16 settings,
    each a number, a choice or on and off."""
    def usable(value):
        if isinstance(value, str):
            return len(value) <= 60
        return isinstance(value, (bool, int)) or (isinstance(value, float) and math.isfinite(value))
    return (ADDED_OP.match(step["op"]) is not None and isinstance(step.get("on", True), bool)
            and len([key for key in step if key not in ("op", "on")]) <= 16
            and all(len(key) <= 41 and usable(value) for key, value in step.items() if key != "op"))


def keep_stack(given):
    # type: (Any) -> Dict[str, Any]
    """clean_stack for a stack that is kept in a file (a look, a recipe): a step of an add-on
    that is not here stays in it as it is, and works again when its add-on is back. Never for
    drawing: clean_stack takes such steps out."""
    return clean_stack(given, keep=True)


def clean_stack(given, keep=False):
    # type: (Any, bool) -> Dict[str, Any]
    """The stack checked and filled: every step with all its settings. Refused with the
    sentence the page shows. keep: as keep_stack says."""
    stack = _dict(given, "The changes")
    version = stack.get("v", VERSION)
    if isinstance(version, bool) or not isinstance(version, int):
        raise Refused("The changes could not be read.")
    if version > VERSION:
        raise Refused("This preset was made by a newer NyxDiffusion.")
    for key in stack:
        if key not in ("v", "steps", "parts"):
            raise Refused('The changes have no part called "%s".' % key)
    steps = stack.get("steps", [])
    parts = stack.get("parts", [])
    if not isinstance(steps, list) or not isinstance(parts, list):
        raise Refused("The changes could not be read.")
    if len(steps) > MAX_STEPS:
        raise Refused("There are at most %d steps." % MAX_STEPS)
    if len(parts) > MAX_PARTS:
        raise Refused("Up to %d parts." % MAX_PARTS)
    seen = set()
    clean_steps = []
    for step in steps:
        step = _dict(step, "A step")
        name = step.get("op")
        op = OPS.get(name) if isinstance(name, str) else None
        if op is None and isinstance(name, str) and name.startswith(ADDED_PREFIX):
            # Its add-on is not here: the rest of the stack still holds.
            if keep and name not in seen and _could_be_added(step):
                seen.add(name)
                clean_steps.append(dict(step))
            continue
        if op is None:
            raise Refused('Adjust has no step called "%s".' % name)
        if name in seen:
            raise Refused("%s is there twice." % op.title)
        seen.add(name)
        on = step.get("on", True)
        if not isinstance(on, bool):
            raise Refused("A step is on or off.")
        settings = op.clean(dict((key, value) for key, value in step.items() if key not in ("op", "on")))
        clean_steps.append(dict(settings, op=name, on=on))
    # The steps of add-ons come after every step of Adjust's own, in the order they were given.
    clean_steps = ([step for step in clean_steps if not step["op"].startswith(ADDED_PREFIX)]
                   + [step for step in clean_steps if step["op"].startswith(ADDED_PREFIX)])
    return {"v": VERSION, "steps": clean_steps, "parts": [_clean_part(part) for part in parts]}


def step_neutral(step):
    # type: (Dict[str, Any]) -> bool
    op = OPS[step["op"]]
    return op.neutral(dict((key, value) for key, value in step.items() if key not in ("op", "on")))


def changes_nothing(stack):
    # type: (Dict[str, Any]) -> bool
    """Whether a checked stack leaves every picture as it is."""
    return (all(not step["on"] or step_neutral(step) for step in stack["steps"])
            and all(not part["on"] or part_neutral(part) for part in stack["parts"]))


def without_brushes(stack):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """The stack with its brush parts taken out: their masks are of one picture."""
    return dict(stack, parts=[part for part in stack.get("parts", []) if part.get("mask", {}).get("kind") != "brush"])


def apply(image, stack, ctx, before_slot=None, from_slot=None):
    # type: (np.ndarray, Dict[str, Any], Dict[str, Any], Optional[int], Optional[int]) -> np.ndarray
    """A checked stack on a float picture, unclipped. before_slot: only the steps whose slot is
    below it (the parts too when it is above theirs). from_slot: the steps below it skipped."""
    out = image
    parts_done = False
    for step in stack["steps"]:
        op = OPS[step["op"]]
        if before_slot is not None and op.slot >= before_slot:
            break
        if from_slot is not None and op.slot < from_slot:
            continue
        if not parts_done and op.slot > PARTS_SLOT:
            out = _apply_parts(out, stack["parts"], ctx)
            parts_done = True
        if step["on"] and not step_neutral(step):
            out = op.apply(out, dict((key, value) for key, value in step.items() if key not in ("op", "on")), ctx)
            out = out.astype(np.float32, copy=False)
    if not parts_done and (before_slot is None or before_slot > PARTS_SLOT):
        out = _apply_parts(out, stack["parts"], ctx)
    return out


def to_float(image):
    # type: (Image.Image) -> np.ndarray
    plane = np.asarray(image.convert("RGB")).astype(np.float32)
    plane *= np.float32(1.0 / 255.0)
    return plane


DITHER_SALT = 0x5D17  # the dither's noise differs from the grain's at the same seed


def to_image(plane, seed=None):
    # type: (np.ndarray, Optional[int]) -> Image.Image
    """Float RGB 0..1 to 8 bits. With a seed: random rounding from one noise plane for all
    channels, so smooth gradients do not band; a value already on a level stays that level.
    Without one: rounded."""
    scaled = cv2.multiply(np.ascontiguousarray(plane, dtype=np.float32), 255.0)
    np.clip(scaled, 0.0, 255.0, out=scaled)
    if seed is None:
        scaled += 0.5  # rounded, as every value is now at least 0
        return Image.fromarray(scaled.astype(np.uint8).reshape(plane.shape), "RGB")
    near = np.round(scaled)
    on_level = np.abs(scaled - near) < 1e-3
    rng = np.random.default_rng((int(seed) ^ DITHER_SALT) & (2 ** 63 - 1))
    noise = rng.random(scaled.shape[:2], dtype=np.float32)[..., None]  # 0..1: floor(x + u) rounds at random
    out = np.where(on_level, near, np.floor(scaled + noise))
    np.clip(out, 0.0, 255.0, out=out)
    return Image.fromarray(out.astype(np.uint8).reshape(plane.shape), "RGB")


def grain_seed(version):
    # type: (Dict[str, Any]) -> int
    """The seed of the grain laid on this version of a picture: the picture's own, and on a version made
    from it one that goes by that version too. With the same seed each time, Adjust, another tool and
    Adjust again would lay the same grain on itself, and it would grow as it is."""
    seed = (version.get("params") or {}).get("seed")
    usable = isinstance(seed, int) and not isinstance(seed, bool) and 0 <= seed <= seeds.MOST
    return (seed if usable else 0) ^ (zlib.crc32(str(version.get("id") or "").encode("utf-8")) if version.get("kind") == "final" else 0)


def context(seed, full_size, size):
    # type: (Any, Tuple[int, int], Tuple[int, int]) -> Dict[str, Any]
    """What an operation may need besides its settings: the picture's seed (0 when it has none),
    its full size and the scale of the copy being worked on."""
    usable = isinstance(seed, int) and not isinstance(seed, bool) and 0 <= seed <= seeds.MOST
    return {"seed": seed if usable else 0, "full": tuple(full_size),
            "scale": float(max(size)) / float(max(1, max(full_size)))}


def cleaned(image, stack):
    # type: (Image.Image, Dict[str, Any]) -> Image.Image
    """The picture with the stack's cleaning steps (slots below CLEAN_END) on it, at its own
    size, rounded to 8 bits; the picture itself when the stack has none that change anything.
    Given the full-size picture: noise and JPEG blocks are properties of its own pixels."""
    stack = clean_stack(stack)
    if not any(OPS[step["op"]].slot < CLEAN_END and step["on"] and not step_neutral(step) for step in stack["steps"]):
        return image
    plane = apply(to_float(image), dict(stack, parts=[]), context(0, image.size, image.size), before_slot=CLEAN_END)
    return to_image(np.clip(plane, 0.0, 1.0))


def render(image, stack, seed, full_size=None):
    # type: (Image.Image, Dict[str, Any], Any, Optional[Tuple[int, int]]) -> Image.Image
    """The one way a stack is put on a picture, for the preview, Keep and every picture in work.
    image went through cleaned() (the cleaning steps are skipped here), and may be a smaller
    copy of a picture of full_size (its own size when None). Alpha is dropped; the result is
    clipped once and dithered to 8 bits from the picture's seed."""
    stack = clean_stack(stack)
    full = tuple(full_size or image.size)
    ctx = context(seed, full, image.size)
    return to_image(apply(to_float(image), stack, ctx, from_slot=CLEAN_END), ctx["seed"])


def auto_levels(image):
    # type: (Image.Image) -> Dict[str, Dict[str, Any]]
    """Levels per channel that clip 0.1 % at each end, gamma 1. A channel of almost one value
    (under 4 levels apart) is left as it is: spreading it would only push it to black or white."""
    plane = np.asarray(image.convert("RGB"))
    found = {}
    for index, name in enumerate("rgb"):
        low, high = np.percentile(plane[..., index], [0.1, 99.9])
        if high - low < 4:
            found[name] = {"black": 0, "gamma": 1.0, "white": 255, "out_black": 0, "out_white": 255}
            continue
        black = int(max(0, min(253, math.floor(low))))
        white = int(max(black + 2, min(255, math.ceil(high))))
        found[name] = {"black": black, "gamma": 1.0, "white": white, "out_black": 0, "out_white": 255}
    return found


def neutral_at(image, stack, seed, x, y, full_size=None):
    # type: (Image.Image, Dict[str, Any], Any, float, float, Optional[Tuple[int, int]]) -> Tuple[int, int]
    """The temperature and tint that make a 5 x 5 patch at (x, y), 0..1, grey: read after the
    stack's steps that come before white balance."""
    stack = clean_stack(stack)
    full = tuple(full_size or image.size)
    plane = apply(to_float(image), stack, context(seed, full, image.size), before_slot=OPS["white_balance"].slot,
                  from_slot=CLEAN_END)
    height, width = plane.shape[:2]
    cx = int(min(width - 1, max(0, round(x * (width - 1)))))
    cy = int(min(height - 1, max(0, round(y * (height - 1)))))
    patch = plane[max(0, cy - 2):cy + 3, max(0, cx - 2):cx + 3].reshape(-1, 3).mean(axis=0)
    level = float(patch @ LUMA)
    if level < 0.05 or level > 0.95:
        raise Refused("Pick something grey, not black or white.")
    return wb_neutral(tuple(patch))


# ------------------------------------------------------------ what the page shows

# Every slider and handle of the panel by the step it sets, as describe.py has a line for each.
SLIDERS = {
    "denoise": ("luminance", "colour"),
    "jpeg": ("amount",),
    "white_balance": ("temperature", "tint", "pick"),
    "levels": ("black", "gamma", "white", "out_black", "out_white", "auto"),
    "haze": ("amount",),
    "curve": ("points",),
    "hsl": ("hue", "saturation", "lightness", "pick"),
    "saturation": ("saturation", "vibrance"),
    "split_toning": ("shadows_hue", "shadows_amount", "highlights_hue", "highlights_amount", "balance"),
    "lut": ("strength", "pick"),
    "colour_match": ("amount", "tone", "pick"),
    "gradient_map": ("amount", "stops", "preset", "reverse"),
    "clarity": ("amount",),
    "sharpen": ("amount", "radius", "edges"),
    "fine_detail": ("amount",),
    "depth_of_field": ("amount", "zone", "near", "focus", "source"),
    "bloom": ("amount", "threshold", "spread"),
    "glow": ("strength", "reach", "hue", "colour", "point"),
    "vignette": ("amount", "midpoint", "roundness", "feather"),
    "line_art": ("amount", "detail", "width", "clean", "tones", "size"),
    "halftone": ("amount", "mode", "shape", "size", "angle"),
    "aberration": ("amount",),
    "grain": ("amount", "size", "colour"),
    "part": PART_FIELDS,
    "mask": MASK_KINDS + ("invert", "luminance_from", "luminance_to", "luminance_soft", "depth_from", "depth_to", "depth_soft"),
}


# ------------------------------------------------------------ looks of their own

MAX_LOOKS = 100


def _same_name(a, b):
    # type: (str, str) -> bool
    return a.strip().casefold() == b.strip().casefold()


class Looks(object):
    """Looks kept by name in one JSON file: a stack without brush parts (their masks are of one
    picture), with the time it was made.

    extra() gives the looks of the add-ons that are on, as (look as given, add-on name): they
    are listed and found as well, with "addon", and are not renamed or deleted here. A look
    kept here under the same name is the one shown.

    A look that cannot be used now (of a newer version, with a setting its add-on no longer takes)
    stays in the file as it is and is in unusable(), until it can be used again or is deleted.

    The app's server keeps these looks too (app/server/src/looks.rs): both hold looks.json.lock
    while they read and write the file."""

    def __init__(self, path, extra=None):
        # type: (str, Optional[Callable[[], List[Tuple[Any, str]]]]) -> None
        self.path = path
        self._extra = extra or (lambda: [])
        self._lock = Guard(path, lambda: None)  # the file is read again each time anyway
        self._aside = ""

    def _read(self):
        # type: () -> Tuple[Dict[str, Any], List[Dict[str, Any]]]
        """What the file holds besides the looks, and each thing in its list: "raw", as it is there,
        "name" ("" when it has none), "look", or None with "problem" when it cannot be used."""
        self._aside = ""
        saved = read_kept(self.path)
        looks = saved.get("looks", []) if isinstance(saved, dict) else None
        if not isinstance(looks, list) and os.path.isfile(self.path) and os.path.getsize(self.path):
            self._aside = put_aside(self.path)  # damaged, or of another make: written over it would be gone
        found = []
        for raw in looks if isinstance(looks, list) else []:
            entry = {"raw": raw, "name": "", "look": None, "problem": ""}
            try:
                entry["look"] = self._clean(raw)
                entry["name"] = entry["look"]["name"]
            except Refused as error:
                entry["problem"] = str(error)
                if isinstance(raw, dict) and isinstance(raw.get("name"), str):
                    entry["name"] = raw["name"].strip()
            found.append(entry)
        rest = dict((key, value) for key, value in saved.items() if key != "looks") if isinstance(saved, dict) else {}
        return rest, found

    @staticmethod
    def _made(look):
        # type: (Dict[str, Any]) -> Dict[str, Any]
        return {"raw": look, "name": look["name"], "look": look, "problem": ""}

    @staticmethod
    def _place(entries, name):
        # type: (List[Dict[str, Any]], Any) -> Optional[Dict[str, Any]]
        """The one of this name: one that can be used before one that cannot."""
        same = [one for one in entries if isinstance(name, str) and one["name"] and _same_name(one["name"], name)]
        return next((one for one in same if one["look"]), same[0] if same else None)

    def _put(self, rest, entries, look):
        # type: (Dict[str, Any], List[Dict[str, Any]], Dict[str, Any]) -> None
        """A look written in the place of the one of its name."""
        taken = next((one for one in entries if not one["look"] and one["name"] and _same_name(one["name"], look["name"])), None)
        if taken is not None:
            raise Refused("The preset “%s” is kept, though it cannot be used now: choose another name, or delete it first." % taken["name"])
        kept = [one for one in entries if not one["look"] or not _same_name(one["name"], look["name"])]
        if len(kept) >= MAX_LOOKS:
            raise Refused("There are %d presets: delete one first." % MAX_LOOKS)
        self._write(rest, kept + [self._made(look)])

    def _write(self, rest, entries):
        # type: (Dict[str, Any], List[Dict[str, Any]]) -> None
        self._lock.sure()
        folder = os.path.dirname(self.path)
        if folder:
            os.makedirs(folder, exist_ok=True)
        temp = self.path + ".tmp"
        with io.open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(dict({"version": 1, "looks": [one["raw"] for one in entries]}, **rest), ensure_ascii=False))
            settled(handle)
        os.replace(temp, self.path)

    @staticmethod
    def name(given):
        # type: (Any) -> str
        if not isinstance(given, str) or not 1 <= len(given.strip()) <= MAX_NAME:
            raise Refused("A preset's name is 1 to %d characters." % MAX_NAME)
        return given.strip()

    def _clean(self, given):
        # type: (Any) -> Dict[str, Any]
        look = _dict(given, "The preset")
        created = look.get("created")
        usable = isinstance(created, (int, float)) and not isinstance(created, bool)
        return {"name": self.name(look.get("name")), "stack": without_brushes(keep_stack(look.get("stack"))),
                "created": float(created) if usable else time.time()}

    def _added(self):
        # type: () -> List[Dict[str, Any]]
        found = []
        for given, label in self._extra():
            try:
                look = self._clean(given)
            except Refused:
                continue
            look["created"] = 0.0
            look["addon"] = label
            found.append(look)
        return found

    def list(self):
        # type: () -> List[Dict[str, Any]]
        looks = [one["look"] for one in self._entries() if one["look"]]
        for look in self._added():
            if not any(_same_name(other["name"], look["name"]) for other in looks):
                looks.append(look)
        return sorted(looks, key=lambda look: look["name"].casefold())

    def _entries(self):
        # type: () -> List[Dict[str, Any]]
        with self._lock:
            return (shown(self._read) or ({}, []))[1]

    def damaged(self):
        # type: () -> str
        """The name of the copy of a file that cannot be read, until the next look is saved; else ""."""
        with self._lock:
            shown(self._read)
            return self._aside

    def unusable(self):
        # type: () -> List[Dict[str, Any]]
        """The looks kept here that cannot be used now, by name, each with the reason."""
        found = [{"name": one["name"], "problem": one["problem"]} for one in self._entries() if not one["look"] and one["name"]]
        return sorted(found, key=lambda one: one["name"].casefold())

    def using(self, lut_id):
        # type: (str) -> Optional[str]
        """The name of a look that uses this LUT; one that cannot be used now counts as well."""
        stacks = [(look["name"], look["stack"]) for look in self.list()]
        stacks += [(one["name"], one["raw"].get("stack")) for one in self._entries() if not one["look"] and one["name"]]
        for name, stack in stacks:
            steps = stack.get("steps") if isinstance(stack, dict) else None
            for step in steps if isinstance(steps, list) else []:
                if isinstance(step, dict) and step.get("op") == "lut" and step.get("lut") == lut_id:
                    return name
        return None

    def _refuse_added(self, name):
        # type: (Any) -> None
        look = next((other for other in self._added() if isinstance(name, str) and _same_name(other["name"], name)), None)
        if look is not None:
            raise Refused("This preset comes with the add-on “%s”: save it under a name of your own to change it." % look["addon"])

    def find(self, name):
        # type: (str) -> Optional[Dict[str, Any]]
        return next((look for look in self.list() if _same_name(look["name"], name)), None)

    def save(self, name, stack):
        # type: (Any, Any) -> Dict[str, Any]
        """Keep a look; one of the same name (case aside) is replaced. Returns it."""
        look = {"name": self.name(name), "stack": without_brushes(keep_stack(stack)), "created": time.time()}
        with self._lock:
            self._put(*self._read(), look)
        return look

    def rename(self, name, to):
        # type: (Any, Any) -> None
        to = self.name(to)
        with self._lock:
            rest, entries = self._read()
            found = self._place(entries, name)
            if found is None:
                self._refuse_added(name)
                raise Refused("There is no such preset.")
            if any(other is not found and _same_name(other["name"], to) for other in entries):
                raise Refused("There is a preset called “%s” already." % to)
            found["raw"] = dict(found["raw"], name=to)
            self._write(rest, entries)

    def delete(self, name):
        # type: (Any) -> Dict[str, Any]
        """Delete a look; returns it, for restore(): one that cannot be used with what stood in the
        file as "kept"."""
        with self._lock:
            rest, entries = self._read()
            found = self._place(entries, name)
            if found is None:
                self._refuse_added(name)
                raise Refused("There is no such preset.")
            self._write(rest, [other for other in entries if other is not found])
        return found["look"] or {"name": found["name"], "problem": found["problem"], "kept": found["raw"]}

    def restore(self, given):
        # type: (Any) -> None
        """Put a deleted look back as it was, its time of making kept."""
        raw = given.get("kept") if isinstance(given, dict) else None
        if isinstance(raw, dict):
            if not isinstance(raw.get("name"), str) or not raw["name"].strip():
                raise Refused("The preset could not be read.")
            with self._lock:
                rest, entries = self._read()
                if self._place(entries, raw["name"]) is not None:
                    raise Refused("There is a preset called “%s” already." % raw["name"].strip())
                if len(entries) >= MAX_LOOKS:
                    raise Refused("There are %d presets: delete one first." % MAX_LOOKS)
                self._write(rest, entries + [{"raw": raw}])
            return
        look = self._clean(given)
        with self._lock:
            self._put(*self._read(), look)

    def take_in(self, name, stack):
        # type: (str, Dict[str, Any]) -> Optional[str]
        """A look carried by a recipe: kept under the recipe's name, unless an equal look is
        there already. A name that is taken gets " 2", " 3" and so on. Returns the name it is
        under, or None for a stack that cannot be read."""
        try:
            stack = without_brushes(keep_stack(stack))
            base = self.name(name[:MAX_NAME])
        except Refused:
            return None
        with self._lock:
            rest, entries = self._read()
            same = next((one["name"] for one in entries if one["look"] and one["look"]["stack"] == stack), None)
            if same is not None:
                return same
            taken = set(one["name"].casefold() for one in entries)
            chosen, number = base, 1
            while chosen.casefold() in taken:
                number += 1
                suffix = " %d" % number
                chosen = base[:MAX_NAME - len(suffix)].rstrip() + suffix
            if len(entries) >= MAX_LOOKS:
                return None
            self._write(rest, entries + [self._made({"name": chosen, "stack": stack, "created": time.time()})])
        return chosen
