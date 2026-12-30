"""Card pictures: one small picture per card of the packs, to show on its tile in Compose.

A card shows the first it has of three:
- "chosen": a picture of the library picked for it by hand;
- "made": a picture NyxDiffusion made for it on purpose, the card alone in neutral words;
- "stylegrid": the thumbnail Style Grid keeps for it, read where Style Grid keeps it.

The first two are kept here, in the data folder, per card: a card is its pack's file name
and its name together, so the same name in two packs has two pictures. Style Grid's folder
is only read: nothing is ever written, moved or deleted there.
"""
import hashlib
import io
import json
import os
import shutil
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image

from .shared import Guard, read_kept, settled

KINDS = ("chosen", "made")
MODEL_FIELDS = ("checkpoint", "sampler", "scheduler", "steps", "cfg")
SIZE = (384, 512)           # 3 : 4, as Style Grid's thumbnails
QUALITY = 85
BASE = "1girl, solo, upper body, looking at viewer, simple background"
NEGATIVE = "lowres, bad anatomy, text"
STYLE_GRID_EXTS = (".webp", ".png", ".jpg", ".jpeg", ".gif")
MAX_WORDS = 2000


def key_of(source, name):
    # type: (str, str) -> str
    """A card's key: the same name in two packs gives two keys."""
    return hashlib.sha1((source + "\n" + name).encode("utf-8")).hexdigest()[:20]


def fit(image):
    # type: (Image.Image) -> Image.Image
    """The picture cut to its middle at 3 : 4 and made SIZE."""
    image = image.convert("RGB")
    width, height = image.size
    want = SIZE[0] / float(SIZE[1])
    if width / float(height) > want:
        cut = int(round(height * want))
        left = (width - cut) // 2
        image = image.crop((left, 0, left + cut, height))
    elif width / float(height) < want:
        cut = int(round(width / want))
        top = (height - cut) // 2
        image = image.crop((0, top, width, top + cut))
    return image.resize(SIZE, Image.LANCZOS)


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime())


def _same(one, two):
    return os.path.normcase(os.path.normpath(os.path.abspath(one))) == os.path.normcase(os.path.normpath(os.path.abspath(two)))


class StyleGrid(object):
    """Style Grid's thumbnails, read only.

    where(): what the host says of Style Grid, {"folders": [thumbnail folders, first first],
    "roots": [[prefix, folder], ...] as its source ids name the folders of its packs,
    "bases": [folders its older keys were made relative to]}. Empty when it is not there.

    A card's thumbnail is named by md5("<name>::<prefix>/<file>") (Style Grid's
    thumbnail_hash_key), before that by md5("<name>::<path relative to a styles folder>"), and
    before that by md5("<name>"). Each folder's listing is kept and read again only when the
    folder changes: a folder of thousands is not listed on every page of cards."""

    def __init__(self, where):
        self._where = where
        self._lock = threading.Lock()
        self._listed = {}  # type: Dict[str, Tuple[Any, float, Dict[str, str]]]
        self._known = (0.0, {})  # type: Tuple[float, Dict[str, Any]]
        self._suffixes = {}  # type: Dict[str, List[str]]

    def _info(self):
        # What the host says is asked again after a few seconds, not for every card of a page.
        if time.time() - self._known[0] < 5.0:
            return self._known[1]
        try:
            info = self._where() or {}
        except Exception:
            info = {}
        info = info if isinstance(info, dict) else {}
        self._known = (time.time(), info)
        self._suffixes = {}
        return info

    def _listing(self, folder):
        # type: (str) -> Dict[str, str]
        """The thumbnails of a folder by their names without extension. The folder is looked
        at again when it has changed, and that is asked at most once a second."""
        with self._lock:
            known = self._listed.get(folder)
            if known and time.time() - known[1] < 1.0:
                return known[2]
            try:
                stamp = os.stat(folder).st_mtime_ns
            except OSError:
                return {}
            if known and known[0] == stamp:
                self._listed[folder] = (stamp, time.time(), known[2])
                return known[2]
            found = {}  # type: Dict[str, str]
            try:
                for name in os.listdir(folder):
                    stem, ext = os.path.splitext(name)
                    if ext.lower() in STYLE_GRID_EXTS and stem not in found:
                        found[stem] = name
            except OSError:
                pass
            self._listed[folder] = (stamp, time.time(), found)
            return found

    @staticmethod
    def suffixes(path, info):
        # type: (str, Dict[str, Any]) -> List[str]
        """What Style Grid puts after "<name>::" for a pack, in the order it looks: the source
        ids ("styles/demo.csv"; one for every prefix whose folder is the pack's), then the older
        path relative to a styles folder (or the file's name). Empty for no path: then only the name is the key."""
        if not path:
            return []
        found = []
        parent = os.path.dirname(os.path.abspath(path))
        base = os.path.basename(path)
        for pair in info.get("roots") or []:
            try:
                prefix, folder = pair[0], pair[1]
            except (IndexError, TypeError):
                continue
            if folder and _same(folder, parent):
                # One folder can stand for several of Style Grid's: the copy of its data folder
                # holds the packs of a ComfyUI (data/) and of a WebUI (webui/, styles/).
                found.append("%s/%s" % (prefix, base))
        relative = None
        for folder in info.get("bases") or []:
            try:
                made = os.path.relpath(os.path.abspath(path), os.path.abspath(folder))
            except ValueError:
                continue
            if not made.startswith(".."):
                relative = made.replace("\\", "/")
                break
        found.append(relative or base)
        if not relative:
            # A pack kept in NyxDiffusion's own folder may have come from a Style Grid: its
            # thumbnails go by the folder it lay in there.
            found.extend("%s/%s" % (prefix, base) for prefix in ("data", "webui", "styles", "imports"))
        return found

    @staticmethod
    def stems(name, path, info, suffixes=None):
        # type: (str, str, Dict[str, Any], Optional[List[str]]) -> List[str]
        """The names Style Grid may have given the thumbnail of a card, in the order it looks."""
        inputs = ["%s::%s" % (name, suffix) for suffix in (StyleGrid.suffixes(path, info) if suffixes is None else suffixes)]
        inputs.append(name)
        stems = []
        for text in inputs:
            stem = hashlib.md5(text.encode("utf-8")).hexdigest()
            if stem not in stems:
                stems.append(stem)
        return stems

    def find(self, name, path):
        # type: (str, str) -> Optional[str]
        """The file of a card's thumbnail, or None. path: the pack's full path."""
        info = self._info()
        folders = [folder for folder in info.get("folders") or [] if folder]
        if not folders:
            return None
        listings = [(folder, self._listing(folder)) for folder in folders]
        if not any(listing for _, listing in listings):
            return None
        if path not in self._suffixes:
            self._suffixes[path] = self.suffixes(path, info)
        for stem in self.stems(name, path, info, self._suffixes[path]):  # Style Grid's own order
            for folder, listing in listings:
                file_name = listing.get(stem)
                if file_name:
                    return os.path.join(folder, file_name)
        return None


class CardPictures(object):
    def __init__(self, folder, stylegrid=None):
        # type: (str, Optional[StyleGrid]) -> None
        self.folder = folder
        self.removed_folder = os.path.join(folder, ".removed")
        self.index_file = os.path.join(folder, "card_pictures.json")
        self.stylegrid = stylegrid
        self._data = self._empty()
        self._lock = Guard(self.index_file, self._load)
        # A removal is undone in the same run only: what was kept for it goes at start.
        shutil.rmtree(self.removed_folder, ignore_errors=True)
        if os.path.isdir(folder):
            with self._lock:
                pass

    @staticmethod
    def _empty():
        # model: the model and sampling card pictures are made with, kept apart from the request
        # ({checkpoint, sampler, scheduler, steps, cfg}); None until a run sets it.
        return {"v": 1, "base": BASE, "negative": NEGATIVE, "kept": False, "model": None, "seconds": {}, "cards": {}}

    def _load(self):
        data = self._empty()
        saved = read_kept(self.index_file)
        try:
            if isinstance(saved, dict):
                for field in ("base", "negative"):
                    if isinstance(saved.get(field), str):
                        data[field] = saved[field]
                data["kept"] = saved.get("kept") is True
                if isinstance(saved.get("model"), dict) and isinstance(saved["model"].get("checkpoint"), str):
                    data["model"] = dict((field, saved["model"].get(field)) for field in MODEL_FIELDS)
                if isinstance(saved.get("seconds"), dict):
                    data["seconds"] = dict((str(size), float(value)) for size, value in saved["seconds"].items()
                                           if isinstance(value, (int, float)))
                if isinstance(saved.get("cards"), dict):
                    data["cards"] = dict((key, entry) for key, entry in saved["cards"].items() if isinstance(entry, dict))
        except (IOError, OSError, ValueError):
            pass
        self._data = data

    def _save(self):
        self._lock.sure()
        os.makedirs(self.folder, exist_ok=True)
        temp = self.index_file + ".tmp"
        with io.open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(self._data, ensure_ascii=False))
            settled(handle)
        os.replace(temp, self.index_file)
        self._lock.saved()

    def _file(self, key, kind, removed=False):
        return os.path.join(self.removed_folder if removed else self.folder, "%s.%s.webp" % (key, kind))

    def _entry(self, source, name):
        key = key_of(source, name)
        entry = self._data["cards"].get(key)
        if entry is None:
            entry = {"source": source, "name": name, "chosen": None, "made": None}
            self._data["cards"][key] = entry
        return key, entry

    # ------------------------------------------------------------ reading

    def settings(self):
        # type: () -> Dict[str, Any]
        with self._lock:
            # kept: the base words were set by a run once; before that they are the defaults.
            return {"base": self._data["base"], "negative": self._data["negative"], "kept": self._data["kept"],
                    "model": dict(self._data["model"]) if self._data["model"] else None,
                    "seconds": dict(self._data["seconds"])}

    def shown(self, source, name, path=""):
        # type: (str, str, str) -> Tuple[str, Optional[str]]
        """(where the picture on show is from, its file): "chosen", "made", "stylegrid", or
        ("", None). path: the pack's full path, for Style Grid's key."""
        with self._lock:
            entry = dict(self._data["cards"].get(key_of(source, name)) or {})
        about = self._shown(entry, source, name, path)
        return about[0], about[1]

    def _shown(self, entry, source, name, path):
        key = key_of(source, name)
        stylegrid = self.stylegrid.find(name, path) if self.stylegrid else None
        for kind in KINDS:
            if entry.get(kind) and os.path.isfile(self._file(key, kind)):
                # A record that is no object (a file written by hand) says nothing more.
                record = entry[kind] if isinstance(entry[kind], dict) else {}
                return kind, self._file(key, kind), record, stylegrid
        # A hidden card does not show Style Grid's picture: it is a name tile.
        if stylegrid and not entry.get("hidden"):
            return "stylegrid", stylegrid, {}, stylegrid
        return "", None, {}, stylegrid

    def _about(self, entry, source, name, path):
        kind, found, record, stylegrid = self._shown(entry, source, name, path)
        stamp = 0
        if found:
            try:
                stamp = int(os.path.getmtime(found))
            except OSError:
                stamp = 0
        made = kind == "made" or (bool(entry.get("made")) and os.path.isfile(self._file(key_of(source, name), "made")))
        about = {"picture": kind, "pv": stamp, "pictureAt": record.get("made") or record.get("at") or "",
                 "stylegrid": bool(stylegrid), "made": made, "hidden": bool(entry.get("hidden"))}
        if kind == "made":
            about.update(pictureModel=str(record.get("model") or ""), pictureSeed=record.get("seed"))
        return about

    def about(self, source, name, path=""):
        # type: (str, str, str) -> Dict[str, Any]
        """What the page needs of a card's picture: picture (where it is from), pv (a version
        for its URL), pictureAt (the day it was made: of the picture chosen, or made for it),
        stylegrid (whether Style Grid has one for it too), made (whether it has a made one,
        shown or under a chosen one)."""
        return self.about_all([(source, name)], lambda _source: path)[0]

    def about_all(self, cards, path_of):
        # type: (List[Tuple[str, str]], Any) -> List[Dict[str, Any]]
        """about() of many cards, (source, name) each, with the index read once: a search of all
        packs asks for thousands. path_of(source): the pack's full path."""
        with self._lock:
            entries = self._data["cards"]
            mine = [dict(entries.get(key_of(source, name)) or {}) for source, name in cards]
        return [self._about(entry, source, name, path_of(source)) for entry, (source, name) in zip(mine, cards)]

    def has(self, source, name, kind):
        # type: (str, str, str) -> bool
        key = key_of(source, name)
        with self._lock:
            entry = self._data["cards"].get(key) or {}
            return bool(entry.get(kind)) and os.path.isfile(self._file(key, kind))

    # ------------------------------------------------------------ changing

    def put(self, source, name, kind, image, record, undoable=False):
        # type: (str, str, str, Image.Image, Dict[str, Any], bool) -> None
        """Keep a picture as a card's chosen or made one, replacing the one it had. undoable:
        the change is the step Undo takes back (a picture chosen by hand): the one replaced is
        kept aside for it, or Undo takes the new one off when there was none."""
        if kind not in KINDS:
            raise ValueError("kind")
        picture = fit(image)
        os.makedirs(self.folder, exist_ok=True)
        with self._lock:
            key, entry = self._entry(source, name)
            if undoable:
                if entry.get(kind) and os.path.isfile(self._file(key, kind)):
                    self._keep_removed([(key, kind, entry)])
                else:
                    self._keep_removed([])
                    self._note_step([{"key": key, "kind": kind, "source": source, "name": name, "new": True}])
            temp = self._file(key, kind) + ".tmp"
            picture.save(temp, "WEBP", quality=QUALITY)
            os.replace(temp, self._file(key, kind))
            entry[kind] = dict(record, at=_now())
            self._save()

    def set_defaults(self, base, negative):
        # type: (str, str) -> None
        with self._lock:
            self._data["base"] = str(base or "")[:MAX_WORDS]
            self._data["negative"] = str(negative or "")[:MAX_WORDS]
            self._data["kept"] = True
            self._save()

    def set_model(self, model):
        # type: (Dict[str, Any]) -> None
        """Keep the model and sampling card pictures are made with: {checkpoint, sampler,
        scheduler, steps, cfg}."""
        with self._lock:
            self._data["model"] = dict((field, model.get(field)) for field in MODEL_FIELDS)
            self._save()

    def measured(self, size, seconds):
        # type: (str, float) -> None
        with self._lock:
            self._data["seconds"][size] = round(float(seconds), 1)
            self._save()

    def _keep_removed(self, items):
        # type: (List[Tuple[str, str, Dict[str, Any]]]) -> None
        """Move these (key, kind, entry) files aside as the one step Undo puts back; the step
        kept before is dropped."""
        shutil.rmtree(self.removed_folder, ignore_errors=True)
        os.makedirs(self.removed_folder, exist_ok=True)
        step = []
        for key, kind, entry in items:
            os.replace(self._file(key, kind), self._file(key, kind, True))
            step.append({"key": key, "kind": kind, "source": entry["source"], "name": entry["name"], "record": entry[kind]})
            entry[kind] = None
        self._note_step(step)

    def _note_step(self, step):
        # type: (List[Dict[str, Any]]) -> None
        os.makedirs(self.removed_folder, exist_ok=True)
        with io.open(os.path.join(self.removed_folder, "step.json"), "w", encoding="utf-8") as handle:
            handle.write(json.dumps(step, ensure_ascii=False))

    def remove(self, source, name, path=""):
        # type: (str, str, str) -> Optional[str]
        """Remove the picture on show when it is chosen or made. Returns its kind, or None
        when there is nothing of NyxDiffusion's own to remove."""
        key = key_of(source, name)
        with self._lock:
            entry = self._data["cards"].get(key) or {}
            for kind in KINDS:
                if entry.get(kind) and os.path.isfile(self._file(key, kind)):
                    self._keep_removed([(key, kind, entry)])
                    self._save()
                    return kind
        return None

    def use_stylegrid(self, source, name):
        # type: (str, str) -> List[str]
        """Remove both chosen and made, as one step for Undo. Returns the kinds removed."""
        key = key_of(source, name)
        with self._lock:
            entry = self._data["cards"].get(key) or {}
            kinds = [kind for kind in KINDS if entry.get(kind) and os.path.isfile(self._file(key, kind))]
            if kinds:
                self._keep_removed([(key, kind, entry) for kind in kinds])
                self._save()
            return kinds

    def hide(self, source, name, hidden=True):
        # type: (str, str, bool) -> bool
        """Hide Style Grid's picture of a card, or show it again. It is the step Undo takes
        back. Nothing is written into Style Grid's folder. Returns whether anything changed."""
        with self._lock:
            key = key_of(source, name)
            # Nothing changed, nothing made: no empty entry is left in memory to be written later.
            was = bool((self._data["cards"].get(key) or {}).get("hidden"))
            if was == bool(hidden):
                return False
            key, entry = self._entry(source, name)
            shutil.rmtree(self.removed_folder, ignore_errors=True)
            self._note_step([{"key": key, "source": source, "name": name, "hidden": was}])
            if hidden:
                entry["hidden"] = True
            else:
                entry.pop("hidden", None)
            self._save()
            return True

    def undo(self):
        # type: () -> Optional[Dict[str, Any]]
        """Put back the last removal. Returns {source, name, kinds}, or None."""
        step_file = os.path.join(self.removed_folder, "step.json")
        with self._lock:
            try:
                with io.open(step_file, encoding="utf-8") as handle:
                    step = json.load(handle)
            except (IOError, OSError, ValueError):
                return None
            put = []
            card = None
            for item in step if isinstance(step, list) else []:
                key, kind = item.get("key"), item.get("kind")
                if "hidden" in item and kind is None:
                    # Hiding or showing Style Grid's picture: Undo puts the mark back as it was.
                    _, entry = self._entry(item["source"], item["name"])
                    if item["hidden"]:
                        entry["hidden"] = True
                    else:
                        entry.pop("hidden", None)
                    put.append("hidden" if item["hidden"] else "shown")
                    card = {"source": item["source"], "name": item["name"]}
                    continue
                if kind in KINDS and item.get("new"):
                    # A picture put where there was none: Undo takes it off.
                    _, entry = self._entry(item["source"], item["name"])
                    try:
                        os.remove(self._file(key, kind))
                    except OSError:
                        pass
                    entry[kind] = None
                    put.append(kind)
                    card = {"source": item["source"], "name": item["name"]}
                    continue
                if kind not in KINDS or not os.path.isfile(self._file(key, kind, True)):
                    continue
                _, entry = self._entry(item["source"], item["name"])
                os.replace(self._file(key, kind, True), self._file(key, kind))
                entry[kind] = item.get("record") or {"at": _now()}
                put.append(kind)
                card = {"source": item["source"], "name": item["name"]}
            shutil.rmtree(self.removed_folder, ignore_errors=True)
            if not put:
                return None
            self._save()
            return dict(card, kinds=put)
