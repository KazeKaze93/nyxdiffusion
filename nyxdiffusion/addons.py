"""Add-ons: folders of data, no code, that add to what the app offers.

An add-on is a folder with a manifest, nyxdiffusion-addon.json, and some of these folders:

    cards/    CSV packs (the format of Style Grid's packs)
    luts/     .cube LUTs for Adjust
    fonts/    .ttf, .otf, .ttc for Letter and the text tool
    looks/    .json, looks for Adjust as looks.json keeps them ({"looks": [...]})
    recipes/  .json, recipes as the Recipes view hands them out
    wildcards/ .txt, wildcard lists for __name__ in the words (nyxdiffusion.wildcards), one entry
              a line
    mockups/  templates for mock-ups (nyxdiffusion.mockups): <name>.json beside its picture
    themes/   .json, themes of the page (nyxdiffusion.themes): colours, and the sounds beside them
    setups/   .json, layouts of the page (nyxdiffusion.setups): stations and fields shown
    locales/  .json, translations of the page (nyxdiffusion.locales): texts only
    sampling/ .json, sampling options (see read_option); .py, their code, only in an add-on
              whose manifest has "permissions": ["code"]
    adjust/   .json, steps of Adjust (see read_step); .py, their code, under the same
              permission
    fix/      .json, tools of Fix (see read_tool); .py, their code, under the same permission

and beside the manifest a cover picture, a readme and a licence. Nothing else is taken: a
file of any other kind anywhere in it, or a link, and the add-on is refused. So "no code" is
checked, not promised. The loaders read only those folders and those kinds of file anyway.

The add-ons are kept in <data>/addons/<id>/. Which are on is in <data>/addons.json. One comes
in as a .zip: unpacked into <data>/addons/.incoming, checked there, and moved in only when the
page says so (it may replace the one of that id). A folder put in by hand is listed too, off
until it is switched on, and it is checked when it is.

An add-on with code runs it in the engine, as the app's own: that cannot be fenced in. So its
code is loaded only once the user has trusted it, and the trust is kept as a hash of its code
files: code changed in any way (an update, an edit by hand) is not loaded until it is trusted
again.
"""
import contextlib
import hashlib
import io
import json
import ntpath
import os
import re
import shutil
import stat
import threading
import types
import uuid
import zipfile
from typing import Any, Callable, Dict, List, Optional, Tuple

from .shared import Unread, read_kept, settled, shown

MANIFEST = "nyxdiffusion-addon.json"
PYCACHE = "__pycache__"  # never part of an add-on: not unpacked, not looked into
API = 1
KINDS = {
    "cards": (".csv",),
    "luts": (".cube",),
    "fonts": (".ttf", ".otf", ".ttc"),
    "looks": (".json",),
    "recipes": (".json",),
    "setups": (".json",),
    "sampling": (".json", ".py"),
    "adjust": (".json", ".py"),
    "fix": (".json", ".py"),
    "wildcards": (".txt",),
    "mockups": (".json", ".png", ".jpg", ".jpeg", ".webp"),
    "themes": (".json", ".wav", ".ogg", ".mp3", ".flac"),  # a theme and the sounds it brings
    "locales": (".json",),
    "stations": (".json",),  # a station's description; its page is the folder of the same name beside it
}
CODE = ".py"
# The files a station's page may have, in stations/<name>/ and folders in it, at most PAGE_DEPTH deep.
PAGE = (".html", ".htm", ".js", ".mjs", ".css", ".json", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
        ".woff", ".woff2", ".ttf", ".otf", ".txt", ".md")
PAGE_DEPTH = 8
# What a station's page may ask the app for, each only when its description lists it.
ASKS = ("pictures.picked", "picture.read", "picture.add", "notify")
MAX_SETTINGS = 16
OPTION = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
SETTING = re.compile(r"^[a-z_][a-z0-9_]{0,40}$")
# The signs a tool of Fix may name; any other is shown as a piece of a puzzle.
ICONS = ("brush", "wand", "sparkles", "palette", "scissors", "layers", "sun", "droplet", "grid", "shapes")
CORE_MODULE = re.compile(r"^nodes_[a-z0-9_]+$")
CORE_CLASS = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,80}$")
BESIDE = (".png", ".jpg", ".jpeg", ".webp", ".md", ".txt")  # cover, readme, licence
BESIDE_NAMES = ("license", "licence", "copying")             # a licence without an extension
COVERS = ("cover.png", "cover.jpg", "cover.jpeg", "cover.webp")
MAX_BYTES = 2 * 1024 ** 3
MAX_FILES = 5000
MAX_MANIFEST = 64 * 1024
MAX_JSON = 1024 * 1024  # a description of sampling/, adjust/, fix/ or stations/, a file of looks/
# The add-on whose code is being loaded, and those switched off for ending the engine there.
LOADING = "addons-loading.json"
# Where the version an update took the place of is kept. No ID has a space.
FORMER = "former versions"
STOPPED = "The engine stopped, or was closed, while the code of this add-on was being loaded, so it was switched off. Switch it on to try again, or look for a newer version."
FIELD = 200
INCOMING = ".incoming"
STATE = "addons.json"
ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
REPARSE = 0x400  # FILE_ATTRIBUTE_REPARSE_POINT: a junction or a link on Windows
TRUST = ("“%s” runs its own code in the engine, with the same rights as you: it can read and change your files, read "
         "the saved keys of Civitai and Hugging Face, and use the network. Switch it on only if you trust whoever made it.")


class Refused(ValueError):
    """What the page is told, as it is."""


class NeedsTrust(Refused):
    """An add-on with code, not trusted yet: the page asks the user and comes again with trust."""


def _text(value, limit=FIELD):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def read_manifest(folder):
    # type: (str) -> Dict[str, Any]
    """The manifest of an add-on folder, checked. Raises Refused."""
    path = os.path.join(folder, MANIFEST)
    if not os.path.isfile(path):
        raise Refused("There is no %s in it: that is not an add-on." % MANIFEST)
    if os.path.getsize(path) > MAX_MANIFEST:
        raise Refused("Its %s is too big." % MANIFEST)
    try:
        with io.open(path, encoding="utf-8-sig") as handle:
            given = json.load(handle)
    except (IOError, OSError, ValueError):
        raise Refused("Its %s is invalid JSON." % MANIFEST)
    if not isinstance(given, dict):
        raise Refused("Its %s is not a JSON object." % MANIFEST)
    addon_id = given.get("id")
    if not isinstance(addon_id, str) or not ID.match(addon_id):
        raise Refused("Its ID must be 2 to 63 lowercase Latin letters, digits and dashes, starting with a letter or digit.")
    api = given.get("api")
    if not isinstance(api, int) or isinstance(api, bool):
        raise Refused("Its manifest does not specify the API version (\"api\": %d)." % API)
    if api > API:
        raise Refused("It needs a newer NyxDiffusion (add-on API %d; this version has %d)." % (api, API))
    name = _text(given.get("name"), 80)
    if not name:
        raise Refused("Its manifest has no name.")
    permissions = given.get("permissions") if isinstance(given.get("permissions"), list) else []
    unknown = [one for one in permissions if one != "code"]
    if unknown:
        raise Refused("Its manifest requests an unsupported permission: %s." % _text(str(unknown[0]), 40))
    return {"id": addon_id, "name": name, "version": _text(given.get("version"), 40) or "0",
            "author": _text(given.get("author"), 80), "url": _text(given.get("url"), 300),
            "license": _text(given.get("license"), 80), "description": _text(given.get("description"), 600),
            "api": api, "code": "code" in permissions}


def _linked(path):
    # type: (str) -> bool
    """Whether a path is a link or a junction, not a plain file or folder."""
    try:
        info = os.lstat(path)
    except OSError:
        return True
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & REPARSE)


def _allowed(relative):
    # type: (str) -> bool
    """Whether a file at this place in an add-on is one it may have."""
    parts = relative.replace("\\", "/").split("/")
    low = parts[-1].lower()
    if len(parts) == 1:
        return low == MANIFEST or low.endswith(BESIDE) or low in BESIDE_NAMES
    if parts[0] == "stations" and 3 <= len(parts) <= PAGE_DEPTH:
        return all(parts) and low.endswith(PAGE)
    return len(parts) == 2 and parts[0] in KINDS and low.endswith(KINDS[parts[0]])


def files_of(folder):
    # type: (str) -> Dict[str, List[str]]
    """The files of an add-on by kind, as the loaders will read them. A walk that meets a link
    or a file it may not have raises Refused."""
    found = dict((kind, []) for kind in KINDS)  # type: Dict[str, List[str]]
    found["pages"] = []  # the files of the stations' pages
    count, size = 0, 0
    for root, folders, names in os.walk(folder):
        # What Python once left beside an add-on's code (load_code leaves nothing now).
        folders[:] = [name for name in folders if name != PYCACHE]
        for name in folders:
            if _linked(os.path.join(root, name)):
                raise Refused("It contains a link (%s). Links are not imported." % name)
        for name in names:
            path = os.path.join(root, name)
            relative = os.path.relpath(path, folder).replace("\\", "/")
            if _linked(path):
                raise Refused("It contains a link (%s). Links are not imported." % relative)
            if not _allowed(relative):
                raise Refused("It contains a file not allowed in an add-on: %s. Add-ons store packs, LUTs, fonts, "
                              "presets and recipes in their own folders." % relative)
            count += 1
            size += os.path.getsize(path)
            if count > MAX_FILES or size > MAX_BYTES:
                raise Refused("It is too big: at most %d files and 2 GB." % MAX_FILES)
            kind = relative.split("/")[0]
            if kind == "stations" and relative.count("/") > 1:
                found["pages"].append(path)
            elif kind in found:
                found[kind].append(path)
    for kind in found:
        found[kind].sort(key=lambda path: os.path.basename(path).lower())
    return found


def described(path, where):
    # type: (str, str) -> Any
    """A description of an add-on, read as JSON. `where`: its place in the add-on. Raises Refused."""
    try:
        if os.path.getsize(path) > MAX_JSON:
            raise Refused("The file %s is too large: at most 1 MB." % where)
        with io.open(path, encoding="utf-8-sig") as handle:
            return json.load(handle)
    except Refused:
        raise
    except (IOError, OSError, ValueError):
        raise Refused("%s is not JSON that can be read." % where)


def looks_in(path):
    # type: (str) -> List[Any]
    """The looks a file of looks/ holds, as given (Looks cleans them)."""
    try:
        if os.path.getsize(path) > MAX_JSON:
            return []
        with io.open(path, encoding="utf-8-sig") as handle:
            given = json.load(handle)
    except (IOError, OSError, ValueError):
        return []
    if isinstance(given, dict) and isinstance(given.get("looks"), list):
        return given["looks"]
    return [given] if isinstance(given, dict) and "stack" in given else []


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value


def read_option(path, folder):
    # type: (str, str) -> Dict[str, Any]
    """A sampling option of an add-on, from its .json in sampling/:

        {"name": "cfg-zero", "label": "CFG-Zero*", "node": "nodes_cfg.CFGZeroStar",
         "models": "any", "place": "guidance",
         "description": "what it does, one line", "use": "when to use it, one line",
         "settings": {"scale": {"default": 1.0, "min": 0.0, "max": 2.0, "label": "Scale"},
                      "fast": {"default": false}, "mode": {"default": "a", "choices": ["a", "b"]}}}

    "node" names a node of ComfyUI's core (comfy_extras), whose settings these are; or "code"
    names a .py beside it with patch(model, settings, ctx) -> model.

    A node of the pass has a "place" of PASS (the words before they are encoded, the encoded
    words, the latent before sampling and after it, the picture as soon as it is decoded) and
    is code alone: its .py has a function of that place's name (PASS_SHAPES). Returns {"name", "label",
    "node" or "code" (the .py's path), "models", "place", "settings": {key: (default, lowest,
    highest)}, "labels"}. Raises Refused."""
    where = "sampling/" + os.path.basename(path)
    given = described(path, where)
    if not isinstance(given, dict):
        raise Refused("%s is not a JSON object." % where)
    name = given.get("name")
    if not isinstance(name, str) or not OPTION.match(name):
        raise Refused("%s: its name must be 1 to 40 small Latin letters, digits and dashes." % where)
    label = _text(given.get("label"), 40) or name
    models = given.get("models", "any")
    place = given.get("place", "guidance")
    if models not in ("unet", "dit", "any"):
        raise Refused("%s: \"models\" is unet, dit or any." % where)
    if place not in ("model", "guidance") + PASS:
        raise Refused("%s: \"place\" is model, guidance, %s." % (where, ", ".join(PASS)))
    option = {"name": name, "label": label, "models": models, "place": place,
              "description": _text(given.get("description"), 200), "use": _text(given.get("use"), 200)}  # type: Dict[str, Any]
    node, code = given.get("node"), given.get("code")
    if (node is None) == (code is None):
        raise Refused("%s names either a \"node\" of ComfyUI's core or its \"code\", one of them." % where)
    if node is not None and place in PASS:
        raise Refused("%s: a node of the pass (\"place\": %s) is the add-on's own \"code\", not a node of ComfyUI's core." % (where, place))
    if node is not None:
        parts = node.split(".") if isinstance(node, str) else []
        if len(parts) != 2 or not CORE_MODULE.match(parts[0]) or not CORE_CLASS.match(parts[1]):
            raise Refused("%s: \"node\" is a node of ComfyUI's core as module.Class, as nodes_cfg.CFGZeroStar." % where)
        option["node"] = (parts[0], parts[1])
    else:
        if not isinstance(code, str) or ntpath.basename(code) != code or not code.endswith(CODE):
            raise Refused("%s: \"code\" is the name of a .py beside it." % where)
        if not os.path.isfile(os.path.join(folder, "sampling", code)):
            raise Refused("%s: its code %s is not there." % (where, code))
        option["code"] = os.path.join(folder, "sampling", code)
    option["settings"], option["labels"] = read_settings(given.get("settings", {}), where)
    return option


def read_settings(settings, where):
    # type: (Any, str) -> Tuple[Dict[str, Any], Dict[str, str]]
    """The settings of an option or a step: {key: (default, lowest, highest)} (a choice:
    (default, choices, None); true or false: (default, None, None)) and {key: label}."""
    if not isinstance(settings, dict) or len(settings) > MAX_SETTINGS:
        raise Refused("%s: \"settings\" is an object of at most %d settings." % (where, MAX_SETTINGS))
    found, labels = {}, {}  # type: Dict[str, Any], Dict[str, str]
    for key, spec in settings.items():
        if not SETTING.match(key) or not isinstance(spec, dict) or "default" not in spec:
            raise Refused("%s: the setting %s needs a name of small letters, digits and _, and a default." % (where, _text(key, 40)))
        default = spec["default"]
        if isinstance(default, bool):
            limits = (default, None, None)
        elif isinstance(default, str):
            choices = spec.get("choices")
            if not isinstance(choices, list) or not choices or len(choices) > 40 \
                    or not all(isinstance(one, str) and len(one) <= 60 for one in choices) or default not in choices:
                raise Refused("%s: the setting %s is a choice: its choices must hold its default." % (where, key))
            limits = (default, list(choices), None)
        elif _number(default) and _number(spec.get("min")) and _number(spec.get("max")) and spec["min"] <= default <= spec["max"]:
            whole = all(isinstance(spec[one], int) for one in ("default", "min", "max"))
            limits = (default, spec["min"], spec["max"]) if whole else (float(default), float(spec["min"]), float(spec["max"]))
        else:
            raise Refused("%s: the setting %s is a number with min <= default <= max, a true or false, or a choice." % (where, key))
        found[key] = limits
        labels[key] = _text(spec.get("label"), 40) or key.replace("_", " ").capitalize()
    return found, labels


def read_step(path, folder):
    # type: (str, str) -> Dict[str, Any]
    """A step of Adjust from an add-on, its .json in adjust/:

        {"name": "posterise", "label": "Posterise", "code": "posterise.py",
         "description": "what it does, one line",
         "settings": {"levels": {"default": 0, "min": 0, "max": 16, "label": "Levels"}}}

    The settings are as a sampling option's (read_settings); at their defaults the step must
    change nothing, as Adjust's own steps do at neutral, and it is skipped there. "code" names
    a .py beside it with apply(image, settings, ctx) -> image: float32 RGB, 0..1, H x W x 3,
    the same size back; ctx holds "seed", "full" (the picture's full size) and "scale" (of the
    copy worked on). Returns {"name", "label", "description", "code" (the .py's path),
    "settings", "labels"}. Raises Refused."""
    return _read_code_entry(path, folder, "adjust")


def read_tool(path, folder):
    # type: (str, str) -> Dict[str, Any]
    """A tool of Fix from an add-on, its .json in fix/:

        {"name": "ink-wash", "label": "Ink wash", "code": "ink.py", "description": "one line",
         "icon": "brush", "mask": true, "words": true, "model": true,
         "settings": {"strength": {"default": 0.6, "min": 0.1, "max": 1}}}

    "mask": the page gives a brush and the code the spot painted (or None, nothing painted);
    "words": the page asks for words, the code gets them in ctx["words"]; "model": the code may
    call ctx["repaint"] to draw a spot again with the host's model, as Repaint does. "icon" is
    one of ICONS. "code" names a .py beside it with run(image, mask, settings, ctx) -> image:
    image float32 RGB 0..1, H x W x 3, the same size back; mask bool H x W or None; ctx holds
    "seed", "words", "index" (of the picture of the count), "stopped" (a function: the user
    stopped it) and, with "model", "repaint"(image, mask, words, strength, seed=None) -> image.
    Returns read_step's keys and "icon", "mask", "words", "model". Raises Refused."""
    return _read_code_entry(path, folder, "fix")


def read_station(path, folder):
    # type: (str, str) -> Dict[str, Any]
    """A station from an add-on, its .json in stations/ and its page in the folder of its name:

        {"name": "contact-sheet", "label": "Contact sheet", "description": "one line",
         "icon": "grid", "page": "index.html", "asks": ["pictures.picked", "picture.read"]}

    The page is shown in a frame of its own with no reach into the app: it asks for what it
    needs by messages, and only for what "asks" lists (of ASKS). "page" is the .html of its
    folder to open, "index.html" when not given. Returns {"name", "label", "description",
    "icon", "page", "asks"}. Raises Refused."""
    where = "stations/" + os.path.basename(path)
    given = described(path, where)
    if not isinstance(given, dict):
        raise Refused("%s is not a JSON object." % where)
    name = given.get("name")
    if not isinstance(name, str) or not OPTION.match(name):
        raise Refused("%s: its name must be 1 to 40 small Latin letters, digits and dashes." % where)
    page = given.get("page", "index.html")
    parts = page.split("/") if isinstance(page, str) else []
    if (not parts or not all(parts) or any(part in (".", "..") or "\\" in part or ":" in part for part in parts)
            or not page.lower().endswith((".html", ".htm"))):
        raise Refused("%s: \"page\" is the .html of its folder to open." % where)
    if not os.path.isfile(os.path.join(folder, "stations", name, *parts)):
        raise Refused("%s: its page stations/%s/%s is not there." % (where, name, page))
    asks = given.get("asks", [])
    if not isinstance(asks, list):
        raise Refused("%s: \"asks\" is a list of what its page asks for." % where)
    for ask in asks:
        if ask not in ASKS:
            raise Refused("%s: it asks for %s, which a page cannot ask for (%s)." % (where, _text(str(ask), 40), ", ".join(ASKS)))
    icon = given.get("icon")
    return {"name": name, "label": _text(given.get("label"), 40) or name, "description": _text(given.get("description"), 200),
            "icon": icon if icon in ICONS else "", "page": page, "asks": [ask for ask in ASKS if ask in asks]}


def _read_code_entry(path, folder, kind):
    # type: (str, str, str) -> Dict[str, Any]
    where = kind + "/" + os.path.basename(path)
    given = described(path, where)
    if not isinstance(given, dict):
        raise Refused("%s is not a JSON object." % where)
    name = given.get("name")
    if not isinstance(name, str) or not OPTION.match(name):
        raise Refused("%s: its name must be 1 to 40 small Latin letters, digits and dashes." % where)
    code = given.get("code")
    if not isinstance(code, str) or ntpath.basename(code) != code or not code.endswith(CODE):
        raise Refused("%s: \"code\" is the name of a .py beside it." % where)
    if not os.path.isfile(os.path.join(folder, kind, code)):
        raise Refused("%s: its code %s is not there." % (where, code))
    settings, labels = read_settings(given.get("settings", {}), where)
    found = {"name": name, "label": _text(given.get("label"), 40) or name, "description": _text(given.get("description"), 200),
             "code": os.path.join(folder, kind, code), "settings": settings, "labels": labels}  # type: Dict[str, Any]
    if kind == "fix":
        for flag in ("mask", "words", "model"):
            if not isinstance(given.get(flag, False), bool):
                raise Refused("%s: \"%s\" is true or false." % (where, flag))
            found[flag] = given.get(flag, False)
        icon = given.get("icon")
        found["icon"] = icon if icon in ICONS else ""
    return found


def code_hash(folder):
    # type: (str) -> str
    """A hash of an add-on's code files, names and contents: what trusting it trusts. The
    sampling code by its name alone, as before steps of Adjust came, so an add-on trusted then
    is trusted still; Adjust's and Fix's code by their folder and name."""
    digest = hashlib.sha256()
    for kind, prefix in (("sampling", ""), ("adjust", "adjust/"), ("fix", "fix/")):
        place = os.path.join(folder, kind)
        for name in sorted(os.listdir(place)) if os.path.isdir(place) else []:
            if name.lower().endswith(CODE):
                digest.update((prefix + name).encode("utf-8") + b"\0")
                with open(os.path.join(place, name), "rb") as handle:
                    digest.update(handle.read())
                digest.update(b"\0")
    place = os.path.join(folder, "stations")
    pages = []  # type: List[str]
    for root, _, names in os.walk(place):
        pages.extend(os.path.relpath(os.path.join(root, name), place).replace("\\", "/") for name in names)
    for relative in sorted(pages, key=lambda text: text.encode("utf-8")):
        digest.update(("stations/" + relative).encode("utf-8") + b"\0")
        with open(os.path.join(place, *relative.split("/")), "rb") as handle:
            digest.update(handle.read())
        digest.update(b"\0")
    return digest.hexdigest()


def node_fits(option, inputs):
    # type: (Dict[str, Any], Optional[Dict[str, Any]]) -> Optional[str]
    """Why a sampling option that names a core node cannot run it, or None: the node must take
    a model and give one back, and its settings must be the node's inputs, of their kinds, in
    the node's limits. inputs: as Host.node_inputs gives them."""
    module, kind = option["node"]
    named = "%s.%s" % (module, kind)
    if inputs is None:
        return "The node %s is not in this ComfyUI." % named
    required, optional = inputs.get("required") or {}, inputs.get("optional") or {}
    model = required.get("model")
    if not (isinstance(model, (list, tuple)) and model and model[0] == "MODEL") or list(inputs.get("outputs") or []) != ["MODEL"]:
        return "The node %s does not accept and return a model." % named
    wanted = set(key for key in required if key != "model")
    given = set(option["settings"])
    if wanted - given:
        return "The node %s needs the settings %s." % (named, ", ".join(sorted(wanted - given)))
    for key, (default, low, high) in option["settings"].items():
        spec = required.get(key) or optional.get(key)
        if not isinstance(spec, (list, tuple)) or not spec:
            return "The node %s has no setting %s." % (named, key)
        kind_of, more = spec[0], (spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {})
        if isinstance(default, bool):
            fits = kind_of == "BOOLEAN"
        elif isinstance(default, str):
            fits = isinstance(kind_of, (list, tuple)) and all(choice in kind_of for choice in low)
        else:
            fits = kind_of in ("INT", "FLOAT") and (kind_of == "FLOAT" or isinstance(default, int)) \
                and ("min" not in more or low >= more["min"]) and ("max" not in more or high <= more["max"])
        if not fits:
            return "The setting %s does not match the node %s's type or limits." % (key, named)
    return None


_CODE = {}  # type: Dict[str, Tuple[str, Any]]

# The places of the pass an add-on's code may step into, in the order the pass reaches them,
# and what each function of that name is given and gives back.
PASS = ("prompt", "conditioning", "start", "end", "picture")
PASS_SHAPES = {
    "prompt": "prompt(words, settings, ctx) -> words",
    "conditioning": "conditioning(encoded, settings, ctx) -> encoded",
    "start": "start(latent, settings, ctx) -> latent",
    "end": "end(latent, settings, ctx) -> latent",
    "picture": "picture(image, settings, ctx) -> image",
}


def load_code(path, addon_id, wanted="patch"):
    # type: (str, str, str) -> Callable[..., Any]
    """The function `wanted` (patch() of sampling, apply() of Adjust) of an add-on's .py, the
    file run once while it stays the same. The caller has made sure it is trusted. Raises what
    the code raises, or Refused when there is no such function.

    The text read here is what runs: an import would leave a __pycache__ in the add-on's folder,
    a file it may not have, and would run that instead of the text that was trusted."""
    with open(path, "rb") as handle:
        source = handle.read()
    digest = hashlib.sha256(source).hexdigest()
    cached = _CODE.get(path)
    if cached is None or cached[0] != digest:
        stem = re.sub(r"[^a-z0-9_]", "_", os.path.splitext(os.path.basename(path))[0].lower())
        kind = os.path.basename(os.path.dirname(path))
        name = "nyxaddon_%s_%s_%s" % (addon_id.replace("-", "_"), kind, stem)
        module = types.ModuleType(name)
        module.__file__ = path
        exec(compile(source, path, "exec"), module.__dict__)
        cached = (digest, module)
        _CODE[path] = cached
    found = getattr(cached[1], wanted, None)
    if not callable(found):
        shapes = dict(PASS_SHAPES, patch="patch(model, settings, ctx)", apply="apply(image, settings, ctx)")
        shape = shapes.get(wanted, "run(image, mask, settings, ctx)")
        raise Refused("%s/%s has no %s." % (os.path.basename(os.path.dirname(path)), os.path.basename(path), shape))
    return found


def check(folder):
    # type: (str) -> Dict[str, Any]
    """Read all of an add-on the way the app will, and say what is in it. Raises Refused with
    the first thing wrong."""
    from PIL import ImageFont

    from . import adjust, locales, luts, mockups, setups, themes
    from .cards import read_pack

    manifest = read_manifest(folder)
    found = files_of(folder)
    cards = 0
    for path in found["cards"]:
        read = read_pack(path)
        if not read:
            raise Refused("cards/%s has no cards that can be read." % os.path.basename(path))
        cards += len(read)
    for path in found["luts"]:
        try:
            with open(path, "rb") as handle:
                luts.read_cube(handle.read(), os.path.basename(path))
        except luts.Refused as error:
            raise Refused("luts/%s: %s" % (os.path.basename(path), error))
    for path in found["fonts"]:
        try:
            ImageFont.truetype(path, 12).getname()
        except (OSError, IOError):
            raise Refused("fonts/%s is not a font that can be read." % os.path.basename(path))
    looks = 0
    keeper = adjust.Looks(os.devnull)
    for path in found["looks"]:
        if os.path.getsize(path) > MAX_JSON:
            raise Refused("The file %s is too large: at most 1 MB." % ("looks/" + os.path.basename(path)))
        given = looks_in(path)
        if not given:
            raise Refused("looks/%s holds no looks." % os.path.basename(path))
        for look in given:
            try:
                keeper._clean(look)
            except adjust.Refused as error:
                raise Refused("looks/%s: %s" % (os.path.basename(path), error))
        looks += len(given)
    for path in found["recipes"]:
        if read_recipe(path) is None:
            raise Refused("recipes/%s is not a recipe." % os.path.basename(path))
    for kind in ("sampling", "adjust", "fix"):
        code = [path for path in found[kind] if path.lower().endswith(CODE)]
        if code and not manifest["code"]:
            raise Refused("It has code (%s/%s), but its manifest does not say so (\"permissions\": [\"code\"])."
                          % (kind, os.path.basename(code[0])))
    if (found["stations"] or found["pages"]) and not manifest["code"]:
        first = (found["stations"] + found["pages"])[0]
        raise Refused("It has a page of its own (%s), but its manifest does not say so (\"permissions\": [\"code\"])."
                      % os.path.relpath(first, folder).replace("\\", "/"))
    options = [read_option(path, folder) for path in found["sampling"] if not path.lower().endswith(CODE)]
    names = [option["name"] for option in options]
    if len(set(names)) != len(names):
        raise Refused("Two of its sampling options have the same name.")
    steps = [read_step(path, folder) for path in found["adjust"] if not path.lower().endswith(CODE)]
    if len(set(step["name"] for step in steps)) != len(steps):
        raise Refused("Two of its Adjust steps have the same name.")
    tools = [read_tool(path, folder) for path in found["fix"] if not path.lower().endswith(CODE)]
    if len(set(tool["name"] for tool in tools)) != len(tools):
        raise Refused("Two of its Fix tools have the same name.")
    stations = [read_station(path, folder) for path in found["stations"]]
    if len(set(station["name"] for station in stations)) != len(stations):
        raise Refused("Two of its stations have one name.")
    templates = 0
    for path in found["mockups"]:
        if path.lower().endswith(".json"):
            try:
                mockups.read_template(path)
            except mockups.Refused as error:
                raise Refused("mockups/%s" % error)
            templates += 1
    for path in found["setups"]:
        if setups.read_file(path) is None:
            raise Refused("setups/%s is not a layout of the page." % os.path.basename(path))
    theme_files = [path for path in found["themes"] if path.lower().endswith(".json")]
    for path in theme_files:
        if themes._read(path) is None:
            raise Refused("themes/%s is not a theme: it sets no colour the page has." % os.path.basename(path))
    for path in found["locales"]:
        if locales._read(path) is None:
            raise Refused("locales/%s is not a translation: it has no code or no text." % os.path.basename(path))
    return dict(manifest, contents={"locales": len(found["locales"]), "themes": len(theme_files), "packs": len(found["cards"]), "cards": cards, "luts": len(found["luts"]),
                                    "fonts": len(found["fonts"]), "looks": looks, "recipes": len(found["recipes"]),
                                    "sampling": len(options), "adjust": len(steps), "fix": len(tools), "stations": len(stations), "mockups": templates,
                                    "setups": len(found["setups"])}, stations=stations)


def read_recipe(path):
    # type: (str) -> Optional[Dict[str, Any]]
    from . import recipes

    try:
        if os.path.getsize(path) > recipes.MAX_FILE:
            return None
        with io.open(path, encoding="utf-8-sig") as handle:
            return recipes.clean(json.load(handle))
    except (IOError, OSError, ValueError):
        return None


def unpack(data, into):
    # type: (bytes, str) -> str
    """Unpack a .zip into a folder; returns the folder of the add-on in it (the zip's top, or
    the one folder it has). Raises Refused for what is not a zip of an add-on."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except (zipfile.BadZipFile, ValueError):
        raise Refused("That file is not a .zip.")
    with archive:
        entries = [info for info in archive.infolist() if not info.is_dir()]
        if len(entries) > MAX_FILES or sum(info.file_size for info in entries) > MAX_BYTES:
            raise Refused("It is too big: at most %d files and 2 GB." % MAX_FILES)
        names = []
        for info in entries:
            name = info.filename.replace("\\", "/")
            parts = name.split("/")
            if name.startswith("/") or ":" in name or any(part in ("", ".", "..") for part in parts):
                raise Refused("It has a file outside its own folder (%s)." % name)
            if stat.S_ISLNK(info.external_attr >> 16):
                raise Refused("It contains a link (%s). Links are not imported." % info.filename)
            names.append(name)
        kept = [(info, name) for info, name in zip(entries, names) if PYCACHE not in name.split("/")]
        entries, names = [info for info, _ in kept], [name for _, name in kept]
        tops = set(name.split("/")[0] for name in names)
        prefix = ""
        if MANIFEST not in names and len(tops) == 1 and (next(iter(tops)) + "/" + MANIFEST) in names:
            prefix = next(iter(tops)) + "/"
        root = os.path.join(into, "addon")
        os.makedirs(root)
        for info, name in zip(entries, names):
            if prefix and not name.startswith(prefix):
                continue
            target = os.path.join(root, *name[len(prefix):].split("/"))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            written = 0
            with archive.open(info) as source, open(target, "wb") as out:
                while True:
                    chunk = source.read(1 << 20)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > info.file_size:
                        raise Refused("It does not match its own listing (%s)." % info.filename)
                    out.write(chunk)
    return root


class Addons(object):
    """The add-ons in <data>/addons, and which are on."""

    def __init__(self, folder, clean=True):
        # type: (str, bool) -> None
        """clean: drop what was being added and remove the add-ons marked to be removed. Not
        in the app, whose server keeps the add-ons (app/server/src/addon_store.rs)."""
        self.folder = folder
        self._state_path = os.path.join(os.path.dirname(folder), STATE)
        self._lock = threading.Lock()
        self._staged = {}  # type: Dict[str, Tuple[str, Dict[str, Any]]]
        self._seen = {}  # type: Dict[str, Any]
        self.changed = []  # type: List[Callable[[], None]]
        # Why an add-on that is on could not be loaded (its code, a node this ComfyUI has not):
        # set by whoever loads it (Works), shown on the page.
        self.failed = {}  # type: Dict[str, str]
        if not clean:
            return
        shutil.rmtree(os.path.join(folder, INCOMING), ignore_errors=True)
        state = shown(self._state) or {}  # not to be read now: what waits to be deleted waits for the next start
        for addon_id in state.get("remove", []):
            if ID.match(addon_id):
                shutil.rmtree(os.path.join(folder, addon_id), ignore_errors=True)
        if state.get("remove"):
            state["remove"] = [addon_id for addon_id in state["remove"] if os.path.isdir(os.path.join(folder, addon_id))]
            self._save(state)

    # ------------------------------------------------------------ state

    def _state(self):
        # type: () -> Dict[str, Any]
        given = read_kept(self._state_path)
        given = given if isinstance(given, dict) else {}
        on = given.get("on") if isinstance(given.get("on"), list) else []
        remove = given.get("remove") if isinstance(given.get("remove"), list) else []
        trusted = given.get("trusted") if isinstance(given.get("trusted"), dict) else {}
        return {"version": 1, "on": [item for item in on if isinstance(item, str)],
                "remove": [item for item in remove if isinstance(item, str)],
                "trusted": dict((key, value) for key, value in trusted.items() if isinstance(key, str) and isinstance(value, str))}

    def _save(self, state):
        # type: (Dict[str, Any]) -> None
        os.makedirs(os.path.dirname(self._state_path), exist_ok=True)
        temp = self._state_path + ".tmp"
        with io.open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(state, ensure_ascii=False, indent=2))
            settled(handle)
        os.replace(temp, self._state_path)

    # ------------------------------------------------------------ an add-on that ends the engine

    def _loading_state(self):
        # type: () -> Dict[str, Any]
        given = read_kept(os.path.join(os.path.dirname(self.folder), LOADING))
        given = given if isinstance(given, dict) else {}
        stopped = given.get("stopped") if isinstance(given.get("stopped"), list) else []
        return {"loading": given["loading"] if isinstance(given.get("loading"), str) else "",
                "stopped": [item for item in stopped if isinstance(item, str)]}

    def _keep_loading_state(self, state):
        # type: (Dict[str, Any]) -> None
        path = os.path.join(os.path.dirname(self.folder), LOADING)
        try:
            if not state["loading"] and not state["stopped"]:
                if os.path.exists(path):
                    os.remove(path)
                return
            with io.open(path + ".tmp", "w", encoding="utf-8") as handle:
                handle.write(json.dumps(state))
            os.replace(path + ".tmp", path)
        except OSError:
            pass  # a full disk: the add-on is loaded without the mark

    @contextlib.contextmanager
    def loading(self, addon_id):
        """Around the loading of an add-on's code: a mark on the disk that stays when the code
        crashes or hangs the engine, for the next start. sys.exit() in it is a failure as any other."""
        state = shown(self._loading_state)  # None: it is loaded without the mark, what the file says stays
        if state is not None:
            self._keep_loading_state(dict(state, loading=addon_id))
        try:
            yield
        except SystemExit:
            raise Refused("it asked the engine to end (sys.exit).")
        finally:
            if state is not None:
                self._keep_loading_state(dict(state, loading=""))

    def after_broken_start(self):
        # type: () -> str
        """The add-on whose code was being loaded when the last engine ended, "" for none: kept
        as stopped. The caller switches it off."""
        state = shown(self._loading_state)
        addon_id = state["loading"] if state else ""
        if not addon_id:
            return ""
        known = ID.match(addon_id) is not None and addon_id in self.on()
        self._keep_loading_state({"loading": "", "stopped": [item for item in state["stopped"] if item != addon_id] + ([addon_id] if known else [])})
        return addon_id if known else ""

    def stopped(self):
        # type: () -> List[str]
        """The add-ons switched off for that and not switched on since."""
        state = shown(self._loading_state)
        if state and state["stopped"]:
            on, here = set(self.on()), set(self._folders())
            left = [item for item in state["stopped"] if item in here and item not in on]
            if left != state["stopped"]:
                self._keep_loading_state(dict(state, stopped=left))
            return left
        return []

    def _tell(self):
        for function in self.changed:
            function()

    def _folders(self):
        # type: () -> List[str]
        """The ids of the add-on folders here, by name."""
        if not os.path.isdir(self.folder):
            return []
        removed = set((shown(self._state) or {}).get("remove", []))
        return sorted(name for name in os.listdir(self.folder)
                      if ID.match(name) and name not in removed and os.path.isdir(os.path.join(self.folder, name))
                      and not _linked(os.path.join(self.folder, name)))

    def on(self):
        # type: () -> List[str]
        """The ids of the add-ons that are on and here."""
        wanted = set((shown(self._state) or {}).get("on", []))
        return [addon_id for addon_id in self._folders() if addon_id in wanted]

    # ------------------------------------------------------------ what the loaders read

    def files(self, kind):
        # type: (str) -> List[Tuple[str, str, str]]
        """(path, add-on id, add-on name) of the files of one kind in the add-ons that are on.
        Only the files of that kind in that folder, never anything else."""
        found = []
        for addon_id in self.on():
            folder = os.path.join(self.folder, addon_id, kind)
            if not os.path.isdir(folder) or _linked(folder):
                continue
            label = self._name(addon_id)
            for name in sorted(os.listdir(folder), key=str.lower):
                path = os.path.join(folder, name)
                if name.lower().endswith(KINDS[kind]) and os.path.isfile(path) and not _linked(path):
                    found.append((path, addon_id, label))
        return found

    def card_files(self):
        # type: () -> List[Tuple[str, str]]
        """(path, source) of the packs of the add-ons that are on. A pack's source is
        <add-on id>/<file name>, so it never meets a pack of the same file name elsewhere."""
        return [(path, addon_id + "/" + os.path.basename(path)) for path, addon_id, _ in self.files("cards")]

    def trusted(self, addon_id):
        # type: (str) -> bool
        """Whether an add-on's code, as it is now, was trusted."""
        return (shown(self._state) or {"trusted": {}})["trusted"].get(addon_id) == code_hash(os.path.join(self.folder, addon_id))

    def sampling(self):
        # type: () -> List[Dict[str, Any]]
        """The sampling options of the add-ons that are on: {"addon" (id), "label" (its name),
        "options" (read_option each), "trusted"} per add-on; one whose options cannot be read
        has "error" instead."""
        found = []
        for addon_id in self.on():
            folder = os.path.join(self.folder, addon_id)
            place = os.path.join(folder, "sampling")
            if not os.path.isdir(place) or _linked(place):
                continue
            entry = {"addon": addon_id, "label": self._name(addon_id), "options": [], "trusted": False}  # type: Dict[str, Any]
            try:
                entry["code"] = read_manifest(folder)["code"]
                entry["options"] = [read_option(os.path.join(place, name), folder) for name in sorted(os.listdir(place))
                                    if name.lower().endswith(".json") and not _linked(os.path.join(place, name))]
                entry["trusted"] = entry["code"] and self.trusted(addon_id)
            except Refused as error:
                entry["error"] = str(error)
            found.append(entry)
        return found

    def adjust(self):
        # type: () -> List[Dict[str, Any]]
        """The steps of Adjust of the add-ons that are on: {"addon" (id), "label" (its name),
        "steps" (read_step each), "trusted"} per add-on; "error" instead when they cannot be
        read. Every step is code, so it runs only when "trusted"."""
        return self._code_entries("adjust", read_step)

    def fix(self):
        # type: () -> List[Dict[str, Any]]
        """The tools of Fix of the add-ons that are on, as adjust() gives steps (read_tool each,
        under "steps")."""
        return self._code_entries("fix", read_tool)

    def _code_entries(self, kind, reader):
        # type: (str, Callable[[str, str], Dict[str, Any]]) -> List[Dict[str, Any]]
        found = []
        for addon_id in self.on():
            folder = os.path.join(self.folder, addon_id)
            place = os.path.join(folder, kind)
            if not os.path.isdir(place) or _linked(place):
                continue
            entry = {"addon": addon_id, "label": self._name(addon_id), "steps": [], "trusted": False}  # type: Dict[str, Any]
            try:
                entry["steps"] = [reader(os.path.join(place, name), folder) for name in sorted(os.listdir(place))
                                  if name.lower().endswith(".json") and not _linked(os.path.join(place, name))]
                entry["trusted"] = read_manifest(folder)["code"] and self.trusted(addon_id)
            except Refused as error:
                entry["error"] = str(error)
            found.append(entry)
        return found

    def mockup_folders(self):
        # type: () -> List[str]
        return [os.path.join(self.folder, addon_id, "mockups") for addon_id in self.on()
                if os.path.isdir(os.path.join(self.folder, addon_id, "mockups"))]

    def font_folders(self):
        # type: () -> List[str]
        return [os.path.join(self.folder, addon_id, "fonts") for addon_id in self.on()
                if os.path.isdir(os.path.join(self.folder, addon_id, "fonts"))]

    def _name(self, addon_id):
        # type: (str) -> str
        try:
            return read_manifest(os.path.join(self.folder, addon_id))["name"]
        except Refused:
            return addon_id

    # ------------------------------------------------------------ the page

    def list(self):
        # type: () -> List[Dict[str, Any]]
        """Every add-on here with what is in it and whether it is on; one that cannot be read
        says why."""
        on = set(self.on())
        listing = []
        for addon_id in self._folders():
            folder = os.path.join(self.folder, addon_id)
            stamp = self._stamp(folder)
            seen = self._seen.get(addon_id)
            if not seen or seen[0] != stamp:
                try:
                    about = check(folder)
                    if about["id"] != addon_id:
                        raise Refused("Its folder is %s, but its manifest lists ID %s." % (addon_id, about["id"]))
                    about["problem"] = ""
                except Refused as error:
                    about = {"id": addon_id, "name": addon_id, "version": "", "author": "", "url": "", "license": "",
                             "description": "", "contents": {}, "problem": str(error)}
                seen = (stamp, about)
                self._seen[addon_id] = seen
            cover = next((name for name in COVERS if os.path.isfile(os.path.join(folder, name))), "")
            code = bool(seen[1].get("code"))
            listing.append(dict(seen[1], on=addon_id in on, cover=bool(cover), code=code,
                                trusted=code and self.trusted(addon_id), failed=self.failed.get(addon_id, "")))
        return listing

    @staticmethod
    def _stamp(folder):
        # type: (str) -> Any
        stamp = []
        for root, _, names in os.walk(folder):
            for name in names:
                try:
                    info = os.stat(os.path.join(root, name))
                except OSError:
                    continue
                stamp.append((os.path.relpath(os.path.join(root, name), folder), info.st_mtime, info.st_size))
        return tuple(sorted(stamp))

    def cover(self, addon_id):
        # type: (str) -> Optional[str]
        if not ID.match(addon_id or ""):
            return None
        folder = os.path.join(self.folder, addon_id)
        return next((os.path.join(folder, name) for name in COVERS if os.path.isfile(os.path.join(folder, name))), None)

    def put_off(self, addon_id):
        # type: (str) -> None
        """Off without being read, its trust kept."""
        with self._lock:
            state = self._state()
            state["on"] = [other for other in state["on"] if other != addon_id]
            self._save(state)

    def switch(self, addon_id, on, trust=False):
        # type: (str, bool, bool) -> None
        """Switch an add-on on (checked first) or off. One with code not trusted as it is now
        is switched on only with trust: else NeedsTrust."""
        if addon_id not in self._folders():
            raise Refused("There is no such add-on.")
        with self._lock:
            state = self._state()
            if on:
                folder = os.path.join(self.folder, addon_id)
                about = check(folder)
                if about["id"] != addon_id:
                    raise Refused("Its folder is %s, but its manifest lists ID %s." % (addon_id, about["id"]))
                if about["code"] and state["trusted"].get(addon_id) != code_hash(folder):
                    if not trust:
                        raise NeedsTrust(TRUST % about["name"])
                    state["trusted"][addon_id] = code_hash(folder)
            state["on"] = [other for other in state["on"] if other != addon_id] + ([addon_id] if on else [])
            self._save(state)
        self._tell()

    def stage(self, data):
        # type: (bytes) -> Dict[str, Any]
        """Unpack and check a .zip. Returns {"token", "addon", "replaces", "former"}:
        replaces is the version of the add-on of that id here, or None; former its name, version
        and author, None too when it cannot be read. Nothing is in until confirm(token)."""
        token = uuid.uuid4().hex
        place = os.path.join(self.folder, INCOMING, token)
        os.makedirs(place)
        try:
            root = unpack(data, place)
            about = check(root)
        except Exception:
            shutil.rmtree(place, ignore_errors=True)
            raise
        replaces = former = None
        if about["id"] in self._folders():
            here = next((item for item in self.list() if item["id"] == about["id"]), None)
            replaces = (here or {}).get("version") or "?"
            if here and not here["problem"]:
                former = dict((key, here[key]) for key in ("name", "version", "author"))
        with self._lock:
            self._staged[token] = (root, about)
        return {"token": token, "addon": about, "replaces": replaces, "former": former}

    def confirm(self, token, trust=False):
        # type: (str, bool) -> Dict[str, Any]
        """Move a staged add-on in, in place of the one of its id. A new one is switched on, an update
        is as the former was, and the former folder is kept under FORMER (the app's server puts it into
        the bin where there is one, and takes an update that does not load back). One with code comes
        in only with trust: else NeedsTrust, and it stays waiting."""
        with self._lock:
            staged = self._staged.get(token or "")
            if staged is not None and staged[1]["code"] and not trust:
                raise NeedsTrust(TRUST % staged[1]["name"])
            staged = self._staged.pop(token or "", None)
        if staged is None:
            raise Refused("That add-on is no longer pending: add it again.")
        root, about = staged
        target = os.path.join(self.folder, about["id"])
        place = os.path.dirname(root)
        try:
            with self._lock:
                state = self._state()
                old = None
                former = os.path.isdir(target) and about["id"] not in state["remove"]
                if os.path.isdir(target):
                    old = os.path.join(place, "old")
                    try:
                        os.replace(target, old)
                    except OSError:
                        raise Refused("The existing add-on is in use: switch it off, restart the app and add it again.")
                os.replace(root, target)
                if former:
                    self._keep(old, about["id"])
                else:
                    state["on"] = [other for other in state["on"] if other != about["id"]] + [about["id"]]
                state["remove"] = [other for other in state["remove"] if other != about["id"]]
                state["trusted"].pop(about["id"], None)
                if about["code"]:
                    state["trusted"][about["id"]] = code_hash(target)
                self._save(state)
        finally:
            shutil.rmtree(place, ignore_errors=True)
        self._seen.pop(about["id"], None)
        self._tell()
        return dict(about, former="kept" if former else None)

    def _keep(self, old, addon_id):
        # type: (str, str) -> None
        try:
            version = re.sub(r"[^A-Za-z0-9.+_-]", "-", read_manifest(old)["version"][:40]).rstrip(".")
        except Refused:
            version = ""
        name, at = (addon_id + " " + version).rstrip(), 1
        folder = os.path.join(self.folder, FORMER)
        os.makedirs(folder, exist_ok=True)
        while os.path.lexists(os.path.join(folder, name if at == 1 else "%s (%d)" % (name, at))):
            at += 1
        os.replace(old, os.path.join(folder, name if at == 1 else "%s (%d)" % (name, at)))

    def cancel(self, token):
        # type: (str) -> None
        with self._lock:
            staged = self._staged.pop(token or "", None)
        if staged is not None:
            shutil.rmtree(os.path.dirname(staged[0]), ignore_errors=True)

    def remove(self, addon_id):
        # type: (str) -> bool
        """Delete an add-on's folder. A file in use (a font being drawn with) can keep it: then
        it is off and hidden now, and deleted when the app starts next. Returns whether it is
        gone now."""
        if addon_id not in self._folders():
            raise Refused("There is no such add-on.")
        with self._lock:
            state = self._state()
            state["on"] = [other for other in state["on"] if other != addon_id]
            state["trusted"].pop(addon_id, None)
            self._save(state)
        self._tell()
        shutil.rmtree(os.path.join(self.folder, addon_id), ignore_errors=True)
        gone = not os.path.exists(os.path.join(self.folder, addon_id))
        if not gone:
            with self._lock:
                state = self._state()
                state["remove"] = [other for other in state["remove"] if other != addon_id] + [addon_id]
                self._save(state)
        self._seen.pop(addon_id, None)
        return gone
