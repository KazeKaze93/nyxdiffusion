"""Themes of the page made by others: JSON files in the data folder's "themes" folder and in the
"themes" folder of an add-on that is on.

A theme is {"name": "...", "base": "dark" or "light", "tokens": {"background": "222 18% 9%",
"primary": "#f97316", ...}}. Its base is the built-in theme it starts from; its tokens change
some of the page's colour variables (TOKENS, the names in ui/src/index.css without their "--"),
each as the page writes them (hue, saturation and lightness: "24 95% 53%") or as a hex colour,
which is turned into that. A name the page does not have, or a value it cannot read, is left
out: a theme only ever sets colours. Python 3.9, nothing beyond the standard library."""

import colorsys
import io
import json
import os
import re
from typing import Any, Dict, List, Optional, Tuple

TOKENS = ("background", "foreground", "canvas", "card", "card-foreground", "popover", "popover-foreground",
          "primary", "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground",
          "accent", "accent-foreground", "destructive", "destructive-foreground", "border", "input", "ring",
          "found", "chosen", "mask", "warning", "region-1", "region-2", "region-3", "region-4", "primary-text",
          "hand") + tuple("cat-%d" % number for number in range(30))
BASES = ("dark", "light")
MOST_THEMES = 100
MOST_BYTES = 64 * 1024
MAX_NAME = 60
HSL = re.compile(r"^\s*(\d{1,3}(?:\.\d+)?)\s+(\d{1,3}(?:\.\d+)?)%\s+(\d{1,3}(?:\.\d+)?)%\s*$")
HEX = re.compile(r"^\s*#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\s*$")


def colour(value):
    # type: (Any) -> Optional[str]
    """A colour as the page's variables hold it ("24 95% 53%"), from that or a hex colour; None
    for anything else."""
    if not isinstance(value, str):
        return None
    found = HSL.match(value)
    if found:
        hue, saturation, lightness = (float(part) for part in found.groups())
        if hue > 360 or saturation > 100 or lightness > 100:
            return None
        return "%g %g%% %g%%" % (hue, saturation, lightness)
    found = HEX.match(value)
    if not found:
        return None
    digits = found.group(1)
    if len(digits) == 3:
        digits = "".join(part * 2 for part in digits)
    red, green, blue = (int(digits[start:start + 2], 16) / 255.0 for start in (0, 2, 4))
    hue, lightness, saturation = colorsys.rgb_to_hls(red, green, blue)
    return "%g %g%% %g%%" % (round(hue * 360), round(saturation * 100), round(lightness * 100))


def clean(given, fallback_name=""):
    # type: (Any, str) -> Optional[Dict[str, Any]]
    """A theme as a file gave it, usable: {"name", "base", "tokens"}; None when it is no theme
    (not an object, or no colour of it can be read)."""
    if not isinstance(given, dict):
        return None
    tokens = {}  # type: Dict[str, str]
    raw = given.get("tokens") if isinstance(given.get("tokens"), dict) else {}
    for key, value in raw.items():
        name = str(key).strip().lstrip("-")
        read = colour(value)
        if name in TOKENS and read is not None:
            tokens[name] = read
    if not tokens:
        return None
    name = given.get("name") if isinstance(given.get("name"), str) and given.get("name").strip() else fallback_name
    base = given.get("base") if given.get("base") in BASES else "dark"
    return {"name": name.strip()[:MAX_NAME], "base": base, "tokens": tokens}


def _read(path):
    # type: (str) -> Optional[Dict[str, Any]]
    try:
        if os.path.getsize(path) > MOST_BYTES:
            return None
        with io.open(path, encoding="utf-8-sig") as handle:
            return clean(json.load(handle), os.path.splitext(os.path.basename(path))[0])
    except (IOError, OSError, ValueError):
        return None


def found(folder, addon_files=()):
    # type: (str, Any) -> List[Dict[str, Any]]
    """The themes of the data folder's `folder`, then those of the add-ons that are on
    (addon_files: (path, add-on id, add-on name) each), each {"id", "name", "base", "tokens",
    "from"}: "from" is "" for one of the folder and the add-on's name for one of an add-on. The
    id is the file's for the first and "<add-on id>/<file>" for the others."""
    places = []  # type: List[Tuple[str, str, str]]
    if os.path.isdir(folder):
        for name in sorted(os.listdir(folder), key=str.lower):
            path = os.path.join(folder, name)
            if name.lower().endswith(".json") and os.path.isfile(path):
                places.append((path, os.path.splitext(name)[0], ""))
    for path, addon_id, label in addon_files:
        places.append((path, addon_id + "/" + os.path.splitext(os.path.basename(path))[0], label))
    made = []
    for path, theme_id, label in places:
        theme = _read(path)
        if theme is not None:
            made.append(dict(theme, id=theme_id, **{"from": label}))
        if len(made) >= MOST_THEMES:
            break
    return made
