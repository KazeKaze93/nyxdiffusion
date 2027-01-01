"""Recipes: a way of working kept as one file that can be handed to someone else.

A recipe holds what a sheet is asked with (the words, the cards, the settings, and the regions,
sampling options, checkpoints mixed in or switched to, guides and references), how the
picked pictures are finished, and the axes of a sheet to compare, when there are any. It is a
plain JSON file. The cards are written into it whole, not only by name, so it gives the same
prompt for someone who does not have the packs.

A recipe is a description, never something to run: opening one only fills the forms.
"""
import hashlib
import io
import json
import os
import re
import threading
import time
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import detail
from .cards import named as cards_named
from .lora_names import LORA_TAG, number, said
from .shared import settled

# Version 2 may hold an example picture, the model files it was made with (their sha256) and the
# pictures it was made from: the app's server reads those (recipes.rs), here they are only kept.
VERSION = 3
NEW = ("guidance", "variation", "subseed", "asWritten")  # with one of these, or the steps of a Hires fix, it is version 3; else 2
MARK = "nyxdiffusion-recipe"
# Recipes saved before the rename (NyxxWorks) carry this mark: still taken in.
OLD_MARK = "nyxxworks-recipe"
MAX_FILE = 4 * 1024 * 1024
MAX_FILES, MAX_INPUTS = 64, 8
FILE_KINDS = ("checkpoint", "lora", "vae", "controlnet", "upscaler")
INPUTS = ("controls", "masks", "refs")
REPO = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9._-]{0,95}/[A-Za-z0-9_-][A-Za-z0-9._-]{0,95}\Z")
REPO_FILE = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9 ._-]*(/[A-Za-z0-9_-][A-Za-z0-9 ._-]*)*\Z")
SHA256 = re.compile(r"^[0-9a-f]{64}\Z")
MAX_NAME, MAX_NOTE, MAX_TEXT, MAX_FIELD = 80, 600, 20000, 200
MAX_CARDS = 200
NUMBERS = ("width", "height", "steps", "cfg", "seed", "count", "shift", "guidance")
NAMES = ("sampler", "scheduler", "model", "prediction")
# How pictures are made besides, kept only when it is set: a recipe without them is made the plain way.
SET = ("clipSkip", "vae", "transparent", "seamless", "asWritten")
# The rest of a request, kept as the request had it: regions of the frame, the sampling options,
# a checkpoint mixed in, a second checkpoint for the last steps, guides and reference pictures.
# What they mean to this host is judged when the recipe is used (Works.clean). Guides and
# references name reference cards by id, with the card's name: the pictures themselves are not
# in the recipe, so on another NyxDiffusion they are left out unless it has the same cards.
EXTRAS = ("regions", "sampling", "mix", "switch", "controls", "refs")
MAX_EXTRA = 20000  # characters of each, as JSON
# Regions may hold a painted map (the page keeps it at a quarter of the picture's size, a PNG of
# a few flat colours, some kilobytes) and each part's cards whole: they have a budget of their
# own, well under MAX_FILE, so a recipe file is never refused for its map.
MAX_REGIONS = 256 * 1024
CARD_TEXT = ("source", "name", "title", "category", "prompt", "negative")
# What is kept of an axis beside its kind and its values.
AXIS_FIELDS = {"lora": ("lora",), "lora_blocks": ("lora",), "sampling": ("which", "option", "setting")}


def _text(value, limit):
    return value[:limit] if isinstance(value, str) else ""


def _number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and value == value else None


def _whole(value, most):
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= most else None


def bare(name):
    # type: (str) -> str
    """A file's name without the folders before it, of this system or another; "" for none."""
    name = re.split(r"[/\\]", name)[-1]
    if re.match(r"[A-Za-z]:", name):
        name = name[2:]
    return "" if name in (".", "..") else name


def _page(given):
    """The page a file is on, by numbers and names alone: an address is never taken from a recipe."""
    if not isinstance(given, dict):
        return None
    if given.get("site") == "civitai":
        model, version = _whole(given.get("model"), 1 << 53), _whole(given.get("version"), 1 << 53)
        return {"site": "civitai", "model": model, "version": version} if model and version else None
    if given.get("site") == "huggingface":
        repo, name = given.get("repo"), given.get("file")
        if isinstance(repo, str) and REPO.match(repo) and isinstance(name, str) and len(name) <= 300 and REPO_FILE.match(name):
            return {"site": "huggingface", "repo": repo, "file": name}
    return None


def _files(given):
    """The model files a recipe was made with: their kind, bare name, size, sha256 and page."""
    files = []
    for file in given if isinstance(given, list) else []:
        if not isinstance(file, dict) or not isinstance(file.get("kind"), str) or file["kind"] not in FILE_KINDS:
            continue
        name = "".join(c for c in bare(file["name"] if isinstance(file.get("name"), str) else "") if c >= " ")[:MAX_FIELD]
        if not name:
            continue
        one = {"kind": file["kind"], "name": name}
        if _whole(file.get("size"), 1 << 53) is not None:
            one["size"] = file["size"]
        sha = file["sha256"] if isinstance(file.get("sha256"), str) else ""
        if len(sha) == 64 and SHA256.match(sha.lower()):
            one["sha256"] = sha.lower()
        page = _page(file.get("page"))
        if page:
            one["page"] = page
        files.append(one)
        if len(files) >= MAX_FILES:
            break
    return files


def _extra(key, value):
    """Whether an extra is of the kind the request has: a list of units, or a table."""
    if not value:
        return False
    if key in ("controls", "refs"):
        return isinstance(value, list) and all(isinstance(one, dict) for one in value)
    if not isinstance(value, dict):
        return False
    return key not in ("mix", "switch") or (isinstance(value.get("model"), str) and len(value["model"]) <= MAX_FIELD)


def clean(given):
    # type: (Any) -> Optional[Dict[str, Any]]
    """A recipe as it came from a file or from the page, with nothing in it but what a recipe
    has, each thing of its kind and no longer than it may be. None for what is no recipe.

    What the values mean to this host (is there such a sampler, such a model) is not judged
    here: that is done when the recipe is used."""
    if not isinstance(given, dict) or given.get("kind") not in (MARK, OLD_MARK):
        return None
    request = given.get("request") if isinstance(given.get("request"), dict) else {}
    recipe = {"kind": MARK, "version": 2, "name": _text(given.get("name"), MAX_NAME).strip() or "Recipe",
              "note": _text(given.get("note"), MAX_NOTE), "created": _number(given.get("created")) or time.time()}
    kept = {"prompt": _text(request.get("prompt"), MAX_TEXT), "negative": _text(request.get("negative"), MAX_TEXT)}
    for key in NUMBERS:
        number = _number(request.get(key))
        if number is not None:
            kept[key] = number
    for key in NAMES:
        if isinstance(request.get(key), str):
            kept[key] = request[key][:MAX_FIELD]
    if (_number(request.get("clipSkip")) or 0) > 0:
        kept["clipSkip"] = request["clipSkip"]
    if _text(request.get("vae"), MAX_FIELD):
        kept["vae"] = _text(request["vae"], MAX_FIELD)
    if (_number(request.get("variation")) or 0) > 0 and _number(request.get("subseed")) is not None:
        kept.update(variation=request["variation"], subseed=request["subseed"])
    if request.get("transparent") is True:
        kept["transparent"] = True
    if request.get("seamless") is True or request.get("seamless") == "across":
        kept["seamless"] = request["seamless"]
    if request.get("asWritten") is True:
        kept["asWritten"] = True
    cards = []
    for card in request.get("cards") if isinstance(request.get("cards"), list) else []:
        if isinstance(card, dict) and isinstance(card.get("name"), str) and card["name"]:
            cards.append(dict((key, _text(card.get(key), MAX_TEXT if key in ("prompt", "negative") else MAX_FIELD))
                              for key in CARD_TEXT))
            if card.get("written") is True:  # its words are in the prompt already
                cards[-1]["written"] = True
        if len(cards) >= MAX_CARDS:
            break
    kept["cards"] = cards
    for key in EXTRAS:
        value = request.get(key)
        if _extra(key, value) and len(json.dumps(value)) <= (MAX_REGIONS if key == "regions" else MAX_EXTRA):
            kept[key] = value
    recipe["request"] = kept
    look = given.get("look")
    if isinstance(look, dict):
        from . import adjust
        try:
            # A look without its brush parts: their masks are of one picture.
            recipe["look"] = adjust.without_brushes(adjust.keep_stack(look))
        except adjust.Refused:
            pass
    finish = given.get("finish")
    if isinstance(finish, dict):
        how = {}
        for key in ("scale", "denoise"):
            number = _number(finish.get(key))
            if number is not None:
                how[key] = number
        if isinstance(finish.get("upscaler"), str):
            how["upscaler"] = finish["upscaler"][:MAX_FIELD]
        if isinstance(finish.get("detail"), bool):
            how["detail"] = finish["detail"]
        if (_number(finish.get("hires_steps")) or 0) > 0:
            how["hires_steps"] = finish["hires_steps"]
        for key in ("tiles", "enlarge_only", "pose"):
            if finish.get(key) is True:
                how[key] = True  # only when on: a recipe without it finishes the plain way
        if isinstance(finish.get("steps"), dict):
            how["steps"] = detail.clean_steps(finish["steps"])
        recipe["finish"] = how
    axes = given.get("axes")
    if isinstance(axes, dict):
        forms = {}
        for key in ("x", "y", "z"):
            form = axes.get(key)
            if isinstance(form, dict) and isinstance(form.get("kind"), str):
                forms[key] = {"kind": form["kind"][:MAX_FIELD], "values": _text(form.get("values"), 40000)}
                # A LoRA axis says whose weight changes, a sampling axis which option and setting.
                for more in AXIS_FIELDS.get(form["kind"], ()):
                    if isinstance(form.get(more), str):
                        forms[key][more] = form[more][:MAX_FIELD]
        if forms:
            recipe["axes"] = forms
    if isinstance(given.get("app"), str):
        recipe["app"] = given["app"][:40]
    files = _files(given.get("files"))
    if files:
        recipe["files"] = files
    # Of the pictures only what they are: the pictures themselves lie beside the recipe.
    example = given.get("example")
    if isinstance(example, dict) and _whole(example.get("width"), 4096) and _whole(example.get("height"), 4096):
        recipe["example"] = {"width": example["width"], "height": example["height"]}
        if example.get("adult") is True:
            recipe["example"]["adult"] = True
    inputs = [{"for": one["for"], "at": one["at"]} for one in (given["inputs"] if isinstance(given.get("inputs"), list) else [])
              if isinstance(one, dict) and isinstance(one.get("for"), str) and one["for"] in INPUTS and _whole(one.get("at"), 63) is not None][:MAX_INPUTS]
    if inputs:
        recipe["inputs"] = inputs
    if isinstance(given.get("from_file"), str) and SHA256.match(given["from_file"]):
        recipe["from_file"] = given["from_file"]  # the sha256 of the file it was taken in from
    if any(key in recipe["request"] for key in NEW) or "hires_steps" in recipe.get("finish", {}):
        recipe["version"] = VERSION
    return recipe


def with_unread(recipe, raw):
    # type: (Dict[str, Any], Any) -> Dict[str, Any]
    """The recipe with what clean() left out of `raw`, the file it was read from."""
    read = clean(raw) if isinstance(raw, dict) else None
    if read is None:
        return recipe
    made = dict(recipe)
    for place in (None, "request", "finish"):
        was, known = (raw, read) if place is None else (raw.get(place), read.get(place))
        into = made if place is None else made.get(place)
        if not all(isinstance(one, dict) for one in (was, known, into)):
            continue
        more = dict((key, value) for key, value in was.items() if key not in known and key not in into and key not in ("id", "addon"))
        if place is None:
            made.update(more)
        else:
            made[place] = dict(into, **more)
    version = raw.get("version")
    if isinstance(version, (int, float)) and not isinstance(version, bool) and version > made["version"]:
        made["version"] = version
    return made


class Recipes(object):
    """The recipes kept in a folder, one file each.

    extra() gives the recipe files of the add-ons that are on, as (path, add-on id, add-on
    name): they are listed and used as well, with "addon", under an id made of the add-on and
    the file's name. Saving one (renaming it) keeps a copy here under that id, which is then
    the one shown; it is never deleted here."""

    def __init__(self, folder, extra=None):
        # type: (str, Optional[Callable[[], List[Tuple[str, str, str]]]]) -> None
        self.folder = folder
        self._extra = extra or (lambda: [])
        self._lock = threading.Lock()

    def _path(self, recipe_id):
        # type: (str) -> Optional[str]
        """The file of a recipe; None for an id that is not one of ours. An id is never joined
        into a path as it came."""
        if not re.match(r"^[0-9a-f]{32}$", recipe_id or ""):
            return None
        return os.path.join(self.folder, recipe_id + ".json")

    def _read(self, path):
        try:
            if os.path.getsize(path) > MAX_FILE:
                return None
            with io.open(path, encoding="utf-8") as handle:
                return clean(json.load(handle))
        except (IOError, OSError, ValueError):
            return None

    def _added(self):
        # type: () -> List[Dict[str, Any]]
        """The recipes of the add-ons that are on, each with its id and "addon"."""
        found = []
        for path, addon_id, label in self._extra():
            recipe = self._read(path)
            if recipe is not None:
                recipe_id = hashlib.md5(("addon\n%s\n%s" % (addon_id, os.path.basename(path))).encode("utf-8")).hexdigest()
                found.append(dict(recipe, id=recipe_id, addon=label))
        return found

    def list(self):
        # type: () -> List[Dict[str, Any]]
        """Every recipe, newest first, each with its id; those of add-ons after."""
        found = []
        if os.path.isdir(self.folder):
            for name in sorted(os.listdir(self.folder)):
                path = self._path(name[:-5]) if name.endswith(".json") else None
                recipe = self._read(path) if path else None
                if recipe is not None:
                    found.append(dict(recipe, id=name[:-5]))
        mine = sorted(found, key=lambda recipe: -recipe["created"])
        ids = set(recipe["id"] for recipe in mine)
        return mine + [recipe for recipe in self._added() if recipe["id"] not in ids]

    def get(self, recipe_id):
        # type: (str) -> Optional[Dict[str, Any]]
        path = self._path(recipe_id)
        recipe = self._read(path) if path and os.path.isfile(path) else None
        if recipe is not None:
            return dict(recipe, id=recipe_id)
        return next((recipe for recipe in self._added() if path and recipe["id"] == recipe_id), None)

    def change(self, recipe, recipe_id):
        # type: (Dict[str, Any], str) -> Optional[Dict[str, Any]]
        """A kept recipe written again with a change to it: what its file holds that cannot be read
        now (a preset that cannot be used, things of a newer version) stays in it."""
        path = self._path(recipe_id)
        try:
            with io.open(path or "", encoding="utf-8") as handle:
                raw = json.load(handle)
        except (IOError, OSError, ValueError):
            raw = None
        return self.save(recipe, recipe_id, raw)

    def save(self, recipe, recipe_id=None, over=None):
        # type: (Dict[str, Any], Optional[str]) -> Optional[Dict[str, Any]]
        """Keep a recipe; with an id, in place of the one of that id. Returns it with its id,
        or None for what is no recipe. over: what that one's file holds (change())."""
        recipe = clean(recipe)
        recipe_id = recipe_id or uuid.uuid4().hex
        path = self._path(recipe_id)
        if recipe is None or path is None:
            return None
        with self._lock:
            os.makedirs(self.folder, exist_ok=True)
            temp = path + ".tmp"
            with io.open(temp, "w", encoding="utf-8") as handle:
                handle.write(json.dumps(with_unread(recipe, over), ensure_ascii=False, indent=2))
                settled(handle)
            os.replace(temp, path)
        return dict(recipe, id=recipe_id)

    def delete(self, recipe_id):
        # type: (str) -> bool
        path = self._path(recipe_id)
        if not path or not os.path.isfile(path):
            return False
        with self._lock:
            os.remove(path)
        return True


def file_name(recipe):
    # type: (Dict[str, Any]) -> str
    """What a recipe's file is called when it is handed out."""
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", recipe.get("name") or "").strip("-")[:60] or "recipe"
    return stem + ".nyxd.json"


def model_file(name):
    # type: (Any) -> str
    """A checkpoint by its file alone: without the folder a host lists it under and without the
    hash a host of the A1111 family writes after it. The hosts name the same file differently
    ("sd\\nyx.safetensors [0123abcd]" and "nyx.safetensors"); two files of different names
    stay two."""
    return os.path.basename(re.sub(r"\s*\[[0-9a-f]+\]$", "", str(name)).replace("\\", "/"))


def same_names(samplers, schedulers):
    # type: (List[Any], List[Any]) -> Dict[str, Dict[str, str]]
    """Which names ComfyUI has for what a host of the A1111 family calls otherwise, worked out
    from that host's own lists and from nothing else: {"sampler": {ComfyUI's name: the A1111
    name}, "scheduler": {...}}.

    samplers: (label, function) of the host's k-diffusion samplers, as its list has them:
    ("Euler a", "sample_euler_ancestral"). ComfyUI calls a sampler by that function without
    "sample_". A function that two labels share (they differ by an option, which the name of
    the function does not tell) is left out: it is not known which of them ComfyUI's is.
    schedulers: (label, name) of the host's schedules: ("Karras", "karras")."""
    by_function = {}  # type: Dict[str, List[str]]
    for pair in samplers:
        label, function = pair[0], pair[1]
        if isinstance(label, str) and isinstance(function, str) and function.startswith("sample_"):
            by_function.setdefault(function[len("sample_"):], []).append(label)
    return {"sampler": dict((name, labels[0]) for name, labels in by_function.items() if len(labels) == 1 and name != labels[0]),
            "scheduler": dict((name, label) for label, name in ((pair[0], pair[1]) for pair in schedulers)
                              if isinstance(label, str) and isinstance(name, str) and name and name != label)}


def _drafts(records):
    # type: (List[Dict[str, Any]]) -> List[Dict[str, Any]]
    """The pictures of sheets: what was finished or fixed from a picture is the same choice,
    and a picture taken in from outside was not made here."""
    return [record for record in records if record.get("kind", "draft") == "draft"
            and "imported" not in record.get("params", {})]


def lora_key(name):
    # type: (Any) -> str
    """A LoRA as a picture's words and the model index both know it: its file's name without
    the folder and ending, in any case."""
    text = os.path.basename(str(name).strip().replace("\\", "/"))
    stem, ending = os.path.splitext(text)
    return (stem if ending.lower() in (".safetensors", ".pt", ".ckpt", ".bin") else text).lower()


def model_use(records):
    # type: (List[Dict[str, Any]]) -> Dict[str, Dict[str, Dict[str, Any]]]
    """How often each checkpoint and LoRA went into the pictures of the sheets:
    {"checkpoints": {model_file in lower case: row}, "loras": {lora_key: row}}, each row
    {"used": pictures made with it, "picked": of those picked, "last": when it was last used}.

    A checkpoint counts as the picture's own, one mixed in or one switched to. A LoRA counts
    where a <lora:...> tag of the picture's words or of a region's words names it, unless its
    weight is plainly 0 (a LoRA axis's picture without it)."""
    use = {"checkpoints": {}, "loras": {}}  # type: Dict[str, Dict[str, Dict[str, Any]]]
    for record in _drafts(records):
        params = record.get("params") or {}
        found = {"checkpoints": set(), "loras": set()}  # type: Dict[str, Any]

        def inner(key):
            # A part that is not an object (a record written by hand or broken) names nothing.
            return params.get(key) if isinstance(params.get(key), dict) else {}

        for value in (params.get("model"), inner("mix").get("model"), inner("switch").get("model")):
            if isinstance(value, str) and value:
                found["checkpoints"].add(model_file(value).lower())
        prompts = inner("regions").get("prompts")
        texts = [params.get("prompt")] + (list(prompts) if isinstance(prompts, list) else [])
        for text in texts:
            for match in LORA_TAG.finditer(text if isinstance(text, str) else ""):
                told = said(match.group(2))  # one over the steps is no number: used
                if number(told.te) == 0 and number(told.unet) == 0:
                    continue
                found["loras"].add(lora_key(match.group(1)))
        for kind, keys in found.items():
            for key in keys:
                row = use[kind].setdefault(key, {"used": 0, "picked": 0, "last": 0})
                row["used"] += 1
                row["picked"] += 1 if record.get("picked") or record.get("chosen") else 0
                row["last"] = max(row["last"], int(record.get("created") or 0))
    return use


def statistics(records, title_of, names=None):
    # type: (List[Dict[str, Any]], Any, Optional[Dict[str, Dict[str, str]]]) -> Dict[str, Any]
    """What was picked and what never is, counted over the pictures of the sheets.

    For every card and every value of a setting: how many pictures were made with it, how many
    of those were picked and how many rejected. Only pictures of sheets count: what was
    finished or fixed from a picture is the same choice, not another one. title_of(source,
    name) gives what a card is called and its category, or None for one no pack has now.

    A checkpoint is counted by its file (model_file), so the same file is one value whichever
    host made the picture. names (see same_names) says which names of ComfyUI are a sampler
    or a schedule the A1111 family calls otherwise; such a value is counted under the A1111
    name. A name the table does not have is counted as the picture has it."""
    names = names or {}
    # Films, sounds and 3D models are not pictures: the library a row opens does not show them.
    drafts = [record for record in _drafts(records) if not (record.get("video") or record.get("audio") or record.get("mesh"))]
    cards = {}  # type: Dict[Any, Dict[str, Any]]
    settings = dict((key, {}) for key in ("model", "sampler", "scheduler", "steps", "cfg", "size"))  # type: Dict[str, Dict[Any, Dict[str, Any]]]

    def count(into, key, value, record):
        row = into.get(key)
        if row is None:
            row = into[key] = dict(value, made=0, picked=0, rejected=0)
        row["made"] += 1
        row["picked"] += 1 if record.get("picked") or record.get("chosen") else 0
        row["rejected"] += 1 if record.get("rejected") else 0

    for record in drafts:
        params = record.get("params") or {}
        for pick in params.get("cards") or []:
            if isinstance(pick, dict) and pick.get("name"):
                key = (str(pick.get("source") or ""), str(pick["name"]))
                known = title_of(key[0], key[1])
                if known is None:
                    # No pack here has the card (it was chosen on the other host, or the pack is
                    # gone): it is called by the rule the packs are read with, not by its raw name.
                    category, title = cards_named(key[1]) if "_" in key[1] or "-" in key[1] else ("", key[1])
                    known = {"title": title, "category": category}
                count(cards, key, {"source": key[0], "name": key[1], "title": known.get("title") or key[1],
                                   "category": known.get("category") or ""}, record)
        for key in ("model", "sampler", "scheduler", "steps", "cfg"):
            value = params.get(key)
            if value not in (None, ""):
                if key == "model":
                    value = model_file(value)
                elif isinstance(value, str):
                    value = (names.get(key) or {}).get(value, value)
                count(settings[key], value, {"value": value}, record)
        size = "%sx%s" % (record.get("width"), record.get("height"))
        count(settings["size"], size, {"value": size}, record)

    def ranked(rows):
        return sorted(rows.values(), key=lambda row: (-row["picked"], -row["made"], str(row.get("title") or row.get("value")).lower()))

    return {"pictures": len(drafts), "picked": sum(1 for record in drafts if record.get("picked") or record.get("chosen")),
            "rejected": sum(1 for record in drafts if record.get("rejected")),
            "cards": ranked(cards), "settings": dict((key, ranked(rows)) for key, rows in settings.items())}
