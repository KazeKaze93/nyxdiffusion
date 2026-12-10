"""Add-ons: folders of data, no code, that add to what the app offers.

An add-on is a folder with a manifest, nyxdiffusion-addon.json, and some of these folders:

    cards/    CSV packs (the format of Style Grid's packs)
    luts/     .cube LUTs for Adjust
    fonts/    .ttf, .otf, .ttc for Letter and the text tool
    looks/    .json, looks for Adjust as looks.json keeps them ({"looks": [...]})
    recipes/  .json, recipes as the Recipes view hands them out

and beside the manifest a cover picture, a readme and a licence. Nothing else is taken: a
file of any other kind anywhere in it, or a link, and the add-on is refused. So "no code" is
checked, not promised. The loaders read only those folders and those kinds of file anyway.

The add-ons are kept in <data>/addons/<id>/. Which are on is in <data>/addons.json. One comes
in as a .zip: unpacked into <data>/addons/.incoming, checked there, and moved in only when the
page says so (it may replace the one of that id). A folder put in by hand is listed too, off
until it is switched on, and it is checked when it is.
"""
import io
import json
import os
import re
import shutil
import stat
import threading
import uuid
import zipfile
from typing import Any, Callable, Dict, List, Optional, Tuple

MANIFEST = "nyxdiffusion-addon.json"
API = 1
KINDS = {
    "cards": (".csv",),
    "luts": (".cube",),
    "fonts": (".ttf", ".otf", ".ttc"),
    "looks": (".json",),
    "recipes": (".json",),
}
BESIDE = (".png", ".jpg", ".jpeg", ".webp", ".md", ".txt")  # cover, readme, licence
BESIDE_NAMES = ("license", "licence", "copying")             # a licence without an extension
COVERS = ("cover.png", "cover.jpg", "cover.jpeg", "cover.webp")
MAX_BYTES = 2 * 1024 ** 3
MAX_FILES = 5000
MAX_MANIFEST = 64 * 1024
FIELD = 200
INCOMING = ".incoming"
STATE = "addons.json"
ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
REPARSE = 0x400  # FILE_ATTRIBUTE_REPARSE_POINT: a junction or a link on Windows


class Refused(ValueError):
    """What the page is told, as it is."""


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
        raise Refused("Its %s is not JSON that can be read." % MANIFEST)
    if not isinstance(given, dict):
        raise Refused("Its %s is not a JSON object." % MANIFEST)
    addon_id = given.get("id")
    if not isinstance(addon_id, str) or not ID.match(addon_id):
        raise Refused("Its id must be 2 to 63 small Latin letters, digits and dashes, starting with a letter or digit.")
    api = given.get("api")
    if not isinstance(api, int) or isinstance(api, bool):
        raise Refused("Its manifest does not say which api it is made for (\"api\": %d)." % API)
    if api > API:
        raise Refused("It is made for a newer NyxDiffusion (add-on api %d; this one has %d)." % (api, API))
    name = _text(given.get("name"), 80)
    if not name:
        raise Refused("Its manifest has no name.")
    return {"id": addon_id, "name": name, "version": _text(given.get("version"), 40) or "0",
            "author": _text(given.get("author"), 80), "url": _text(given.get("url"), 300),
            "license": _text(given.get("license"), 80), "description": _text(given.get("description"), 600),
            "api": api}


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
    return len(parts) == 2 and parts[0] in KINDS and low.endswith(KINDS[parts[0]])


def files_of(folder):
    # type: (str) -> Dict[str, List[str]]
    """The files of an add-on by kind, as the loaders will read them. A walk that meets a link
    or a file it may not have raises Refused."""
    found = dict((kind, []) for kind in KINDS)  # type: Dict[str, List[str]]
    count, size = 0, 0
    for root, folders, names in os.walk(folder):
        for name in folders:
            if _linked(os.path.join(root, name)):
                raise Refused("It has a link in it (%s): links are not taken." % name)
        for name in names:
            path = os.path.join(root, name)
            relative = os.path.relpath(path, folder).replace("\\", "/")
            if _linked(path):
                raise Refused("It has a link in it (%s): links are not taken." % relative)
            if not _allowed(relative):
                raise Refused("It has a file an add-on may not have: %s. Add-ons hold data only: "
                              "packs, LUTs, fonts, looks and recipes in their folders." % relative)
            count += 1
            size += os.path.getsize(path)
            if count > MAX_FILES or size > MAX_BYTES:
                raise Refused("It is too big: at most %d files and 2 GB." % MAX_FILES)
            kind = relative.split("/")[0]
            if kind in found:
                found[kind].append(path)
    for kind in found:
        found[kind].sort(key=lambda path: os.path.basename(path).lower())
    return found


def looks_in(path):
    # type: (str) -> List[Any]
    """The looks a file of looks/ holds, as given (Looks cleans them)."""
    try:
        with io.open(path, encoding="utf-8-sig") as handle:
            given = json.load(handle)
    except (IOError, OSError, ValueError):
        return []
    if isinstance(given, dict) and isinstance(given.get("looks"), list):
        return given["looks"]
    return [given] if isinstance(given, dict) and "stack" in given else []


def check(folder):
    # type: (str) -> Dict[str, Any]
    """Read all of an add-on the way the app will, and say what is in it. Raises Refused with
    the first thing wrong."""
    from PIL import ImageFont

    from . import adjust, luts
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
    return dict(manifest, contents={"packs": len(found["cards"]), "cards": cards, "luts": len(found["luts"]),
                                    "fonts": len(found["fonts"]), "looks": looks, "recipes": len(found["recipes"])})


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
                raise Refused("It has a file outside its own folder (%s)." % info.filename)
            if stat.S_ISLNK(info.external_attr >> 16):
                raise Refused("It has a link in it (%s): links are not taken." % info.filename)
            names.append(name)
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
                        raise Refused("It is not what its own listing says it is (%s)." % info.filename)
                    out.write(chunk)
    return root


class Addons(object):
    """The add-ons in <data>/addons, and which are on."""

    def __init__(self, folder):
        # type: (str) -> None
        self.folder = folder
        self._state_path = os.path.join(os.path.dirname(folder), STATE)
        self._lock = threading.Lock()
        self._staged = {}  # type: Dict[str, Tuple[str, Dict[str, Any]]]
        self._seen = {}  # type: Dict[str, Any]
        self.changed = []  # type: List[Callable[[], None]]
        shutil.rmtree(os.path.join(folder, INCOMING), ignore_errors=True)
        state = self._state()
        for addon_id in state.get("remove", []):
            if ID.match(addon_id):
                shutil.rmtree(os.path.join(folder, addon_id), ignore_errors=True)
        if state.get("remove"):
            state["remove"] = [addon_id for addon_id in state["remove"] if os.path.isdir(os.path.join(folder, addon_id))]
            self._save(state)

    # ------------------------------------------------------------ state

    def _state(self):
        # type: () -> Dict[str, Any]
        try:
            with io.open(self._state_path, encoding="utf-8") as handle:
                given = json.load(handle)
        except (IOError, OSError, ValueError):
            given = {}
        given = given if isinstance(given, dict) else {}
        on = given.get("on") if isinstance(given.get("on"), list) else []
        remove = given.get("remove") if isinstance(given.get("remove"), list) else []
        return {"version": 1, "on": [item for item in on if isinstance(item, str)],
                "remove": [item for item in remove if isinstance(item, str)]}

    def _save(self, state):
        # type: (Dict[str, Any]) -> None
        os.makedirs(os.path.dirname(self._state_path), exist_ok=True)
        temp = self._state_path + ".tmp"
        with io.open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(state, ensure_ascii=False, indent=2))
        os.replace(temp, self._state_path)

    def _tell(self):
        for function in self.changed:
            function()

    def _folders(self):
        # type: () -> List[str]
        """The ids of the add-on folders here, by name."""
        if not os.path.isdir(self.folder):
            return []
        removed = set(self._state()["remove"])
        return sorted(name for name in os.listdir(self.folder)
                      if ID.match(name) and name not in removed and os.path.isdir(os.path.join(self.folder, name))
                      and not _linked(os.path.join(self.folder, name)))

    def on(self):
        # type: () -> List[str]
        """The ids of the add-ons that are on and here."""
        wanted = set(self._state()["on"])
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
                        raise Refused("Its folder is %s, but its manifest says its id is %s." % (addon_id, about["id"]))
                    about["problem"] = ""
                except Refused as error:
                    about = {"id": addon_id, "name": addon_id, "version": "", "author": "", "url": "", "license": "",
                             "description": "", "contents": {}, "problem": str(error)}
                seen = (stamp, about)
                self._seen[addon_id] = seen
            cover = next((name for name in COVERS if os.path.isfile(os.path.join(folder, name))), "")
            listing.append(dict(seen[1], on=addon_id in on, cover=bool(cover)))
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

    def switch(self, addon_id, on):
        # type: (str, bool) -> None
        """Switch an add-on on (checked first) or off."""
        if addon_id not in self._folders():
            raise Refused("There is no such add-on.")
        with self._lock:
            if on:
                about = check(os.path.join(self.folder, addon_id))
                if about["id"] != addon_id:
                    raise Refused("Its folder is %s, but its manifest says its id is %s." % (addon_id, about["id"]))
            state = self._state()
            state["on"] = [other for other in state["on"] if other != addon_id] + ([addon_id] if on else [])
            self._save(state)
        self._tell()

    def stage(self, data):
        # type: (bytes) -> Dict[str, Any]
        """Unpack and check a .zip. Returns {"token", "addon", "replaces"}: replaces is the
        version of the add-on of that id here, or None. Nothing is in until confirm(token)."""
        token = uuid.uuid4().hex
        place = os.path.join(self.folder, INCOMING, token)
        os.makedirs(place)
        try:
            root = unpack(data, place)
            about = check(root)
        except Exception:
            shutil.rmtree(place, ignore_errors=True)
            raise
        replaces = None
        if about["id"] in self._folders():
            here = next((item for item in self.list() if item["id"] == about["id"]), None)
            replaces = (here or {}).get("version") or "?"
        with self._lock:
            self._staged[token] = (root, about)
        return {"token": token, "addon": about, "replaces": replaces}

    def confirm(self, token):
        # type: (str) -> Dict[str, Any]
        """Move a staged add-on in, in place of the one of its id, and switch it on."""
        with self._lock:
            staged = self._staged.pop(token or "", None)
        if staged is None:
            raise Refused("That add-on is not waiting any more: add it again.")
        root, about = staged
        target = os.path.join(self.folder, about["id"])
        place = os.path.dirname(root)
        try:
            with self._lock:
                old = None
                if os.path.isdir(target):
                    old = os.path.join(place, "old")
                    try:
                        os.replace(target, old)
                    except OSError:
                        raise Refused("The add-on that is there now is in use: switch it off, restart the app and add it again.")
                os.replace(root, target)
                state = self._state()
                state["on"] = [other for other in state["on"] if other != about["id"]] + [about["id"]]
                state["remove"] = [other for other in state["remove"] if other != about["id"]]
                self._save(state)
        finally:
            shutil.rmtree(place, ignore_errors=True)
        self._seen.pop(about["id"], None)
        self._tell()
        return about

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
