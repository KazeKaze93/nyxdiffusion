"""Translations of the page: locale files, each {"code": "ru", "name": "Русский", "strings":
{"English text": "the same text in that language"}}. The page writes every text in English and
looks it up here by the English itself (ui/src/lib/i18n.ts); a text a file does not have stays
in English, so a file may hold only some of them.

The ones that come with NyxDiffusion are in nyxdiffusion/locales/. A user's own go in
<data>/locales/, and an add-on that is on may carry some in its locales/ folder: one of those
with the code of a built-in one changes or adds to its texts, so a translation can be put right
on one's own machine without waiting for a release. ui/scripts/strings.mjs writes the template
of every text and says which a file lacks. Python 3.9, standard library only."""

import io
import json
import os
import re
from typing import Any, Dict, List, Optional, Tuple

BUILT_IN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "locales")
# The sentences the server says, as scripts/server_strings.py found them: the page translates
# these where they come in, not only its own texts.
SERVER = os.path.join(BUILT_IN, "server.json")
CODE = re.compile(r"^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$")
MOST_BYTES = 4 * 1024 * 1024
MOST_TEXT = 4000
MAX_NAME = 60


def clean(given, fallback_code=""):
    # type: (Any, str) -> Optional[Dict[str, Any]]
    """A locale as a file gave it, usable: {"code", "name", "strings"} with only texts that are
    text; None when it has no code or no text."""
    if not isinstance(given, dict):
        return None
    code = given.get("code") if isinstance(given.get("code"), str) else fallback_code
    if not CODE.match(code or "") or code == "en":
        return None
    strings = {}  # type: Dict[str, str]
    raw = given.get("strings") if isinstance(given.get("strings"), dict) else {}
    for key, value in raw.items():
        if isinstance(key, str) and isinstance(value, str) and key and value.strip() and len(key) <= MOST_TEXT and len(value) <= MOST_TEXT:
            strings[key] = value
    if not strings:
        return None
    name = given.get("name") if isinstance(given.get("name"), str) and given.get("name").strip() else code
    return {"code": code, "name": name.strip()[:MAX_NAME], "strings": strings}


def _read(path):
    # type: (str) -> Optional[Dict[str, Any]]
    try:
        if os.path.getsize(path) > MOST_BYTES:
            return None
        with io.open(path, encoding="utf-8-sig") as handle:
            return clean(json.load(handle), os.path.splitext(os.path.basename(path))[0])
    except (IOError, OSError, ValueError):
        return None


def _files(folder):
    # type: (str) -> List[str]
    if not os.path.isdir(folder):
        return []
    return [os.path.join(folder, name) for name in sorted(os.listdir(folder), key=str.lower)
            if name.lower().endswith(".json") and os.path.isfile(os.path.join(folder, name))]


def _all(folder, addon_files=()):
    # type: (str, Any) -> List[Tuple[Dict[str, Any], str]]
    """Every locale there is, each with where it came from ("" built in, "own" the data folder,
    else the add-on's name), built-in ones first."""
    found = []  # type: List[Tuple[Dict[str, Any], str]]
    for path in _files(BUILT_IN):
        read = _read(path)
        if read:
            found.append((read, ""))
    for path in _files(folder):
        read = _read(path)
        if read:
            found.append((read, "own"))
    for path, _addon_id, label in addon_files:
        read = _read(path)
        if read:
            found.append((read, label))
    return found


def listed(folder, addon_files=()):
    # type: (str, Any) -> List[Dict[str, Any]]
    """The languages the page can be in besides English: {"code", "name", "from", "count"}, one
    for each code. A code of several files is named as its first one, "from" where the last
    came from, and counts the texts of all of them together."""
    made = {}  # type: Dict[str, Dict[str, Any]]
    texts = {}  # type: Dict[str, set]
    for locale, where in _all(folder, addon_files):
        code = locale["code"]
        if code not in made:
            made[code] = {"code": code, "name": locale["name"], "from": where}
            texts[code] = set()
        else:
            made[code]["from"] = where
        texts[code].update(locale["strings"])
    return [dict(entry, count=len(texts[entry["code"]])) for entry in made.values()]


def server_sentences():
    # type: () -> List[str]
    """The English sentences of the server there are translations for, in any language."""
    try:
        with io.open(SERVER, encoding="utf-8") as handle:
            listed = json.load(handle)
    except (IOError, OSError, ValueError):
        return []
    return [one for one in listed if isinstance(one, str)] if isinstance(listed, list) else []


def strings_of(code, folder, addon_files=()):
    # type: (str, str, Any) -> Optional[Dict[str, str]]
    """The texts of one language: the built-in file's, then the data folder's and the add-ons'
    over them. None for a language there is no file of."""
    merged = None  # type: Optional[Dict[str, str]]
    for locale, _where in _all(folder, addon_files):
        if locale["code"] == code:
            merged = dict(merged or {}, **locale["strings"])
    return merged
