"""Setups: how the page is laid out, made to one's own taste, kept and handed to others.

A setup says, for each place of the page that can be changed (the stations of the top bar, the
tools of Fix, and later the fields of the request form and the blocks of the side panels),
the order its parts are shown in and which of them are hidden. The page knows the parts and
what may not move; here a setup is only kept, and taken in only in the shape a setup has.

The setup in use is data/setup.json; with none, the page is laid out as it always was. Saved
setups ("presets") are files of their own in data/setups/, beside those add-ons bring.

"known" lists every part the page had when the setup was saved: a part that is not in it came
later, and the page shows it in its usual place, so that a new feature is never hidden from
someone only because their setup is older. A setup of a later version is read as far as this
one understands it; older versions are brought up to this one by MIGRATIONS.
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

from .shared import settled

VERSION = 1
MARK = "nyxdiffusion-setup"
MAX_FILE = 64 * 1024
MAX_NAME, MAX_NOTE = 80, 600
MAX_PARTS = 120
MAX_PLACES = 16
PART = re.compile(r"^[a-z][a-zA-Z0-9_-]{0,39}$")
# The stations of add-ons pinned to the rail, in their order: the add-on's id and the station's
# name (nyxdiffusion.addons), with the words they had, for a pin whose add-on is not here.
PIN_ADDON = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
PIN_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
MAX_PINS = 40
MAX_PIN_LABEL, MAX_PIN_FROM = 40, 80
# Migrations from one version to the next: MIGRATIONS[n] takes a setup of version n to n + 1.
MIGRATIONS = {}  # type: Dict[int, Callable[[Dict[str, Any]], Dict[str, Any]]]


def _text(value, limit):
    return value[:limit] if isinstance(value, str) else ""


def _parts(value):
    # type: (Any) -> List[str]
    """A list of part ids, each once, in the order given; what is no id is left out."""
    found = []  # type: List[str]
    for part in value if isinstance(value, list) else []:
        if isinstance(part, str) and PART.match(part) and part not in found:
            found.append(part)
        if len(found) >= MAX_PARTS:
            break
    return found


def _place(value):
    # type: (Any) -> Dict[str, Any]
    value = value if isinstance(value, dict) else {}
    place = {"order": _parts(value.get("order")), "hidden": _parts(value.get("hidden"))}  # type: Dict[str, Any]
    if value.get("columns") in (1, 2):
        place["columns"] = value["columns"]
    return place


def _pins(value):
    # type: (Any) -> List[Dict[str, str]]
    """The pinned stations of add-ons, each once, in the order given; what is none is left out."""
    found = []  # type: List[Dict[str, str]]
    for pin in value if isinstance(value, list) else []:
        if not isinstance(pin, dict):
            continue
        addon, name = pin.get("addon"), pin.get("name")
        if not (isinstance(addon, str) and PIN_ADDON.match(addon) and isinstance(name, str) and PIN_NAME.match(name)):
            continue
        if any(one["addon"] == addon and one["name"] == name for one in found):
            continue
        found.append({"addon": addon, "name": name, "label": _text(pin.get("label"), MAX_PIN_LABEL).strip(),
                      "from": _text(pin.get("from"), MAX_PIN_FROM).strip()})
        if len(found) >= MAX_PINS:
            break
    return found


def clean(given):
    # type: (Any) -> Optional[Dict[str, Any]]
    """A setup as it came from a file or from the page, with nothing in it but what a setup has.
    None for what is no setup. Which parts there are is not judged here: the page leaves out
    the ids it does not have."""
    if not isinstance(given, dict) or given.get("kind") != MARK:
        return None
    version = given.get("version")
    version = version if isinstance(version, int) and not isinstance(version, bool) and version >= 0 else VERSION
    while version < VERSION and version in MIGRATIONS:
        given = MIGRATIONS[version](dict(given))
        version += 1
    places = {}  # type: Dict[str, Dict[str, Any]]
    for name, value in (given.get("places") or {}).items() if isinstance(given.get("places"), dict) else []:
        if isinstance(name, str) and PART.match(name) and len(places) < MAX_PLACES:
            places[name] = _place(value)
    created = given.get("created")
    created = created if isinstance(created, (int, float)) and not isinstance(created, bool) else time.time()
    setup = {"kind": MARK, "version": VERSION, "name": _text(given.get("name"), MAX_NAME).strip(),
             "note": _text(given.get("note"), MAX_NOTE).strip(), "created": created,
             "known": _parts(given.get("known")), "places": places}  # type: Dict[str, Any]
    start = given.get("start")
    if isinstance(start, str) and PART.match(start):
        setup["start"] = start
    pins = _pins(given.get("addonPins"))
    if pins:
        setup["addonPins"] = pins
    return setup


def read_file(path):
    # type: (str) -> Optional[Dict[str, Any]]
    try:
        if os.path.getsize(path) > MAX_FILE:
            return None
        with io.open(path, encoding="utf-8-sig") as handle:
            return clean(json.load(handle))
    except (IOError, OSError, ValueError):
        return None


def _write(path, setup):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = path + ".tmp"
    with io.open(temp, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(setup, ensure_ascii=False, indent=2))
        settled(handle)
    os.replace(temp, path)


def file_name(setup):
    # type: (Dict[str, Any]) -> str
    """What a setup's file is called when it is handed out."""
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", setup.get("name") or "").strip("-")[:60] or "setup"
    return stem + ".nyxd-setup.json"


class Setups(object):
    """The setup in use (setup.json in the data folder) and the saved ones (a folder of files).

    extra() gives the setup files of the add-ons that are on, as (path, add-on id, add-on name):
    they are listed and can be used, with "addon", but are deleted only with their add-on."""

    def __init__(self, data_folder, extra=None):
        # type: (str, Optional[Callable[[], List[Tuple[str, str, str]]]]) -> None
        self.current_path = os.path.join(data_folder, "setup.json")
        self.folder = os.path.join(data_folder, "setups")
        self._extra = extra or (lambda: [])
        self._lock = threading.Lock()

    # -------------------------------------------------------------- the setup in use
    def current(self):
        # type: () -> Optional[Dict[str, Any]]
        """The setup in use; None when the page is laid out as it always was."""
        return read_file(self.current_path) if os.path.isfile(self.current_path) else None

    def set_current(self, given):
        # type: (Any) -> Tuple[bool, Optional[Dict[str, Any]]]
        """Use a setup (None: back to the usual layout). (False, None) for what is no setup."""
        with self._lock:
            if given is None:
                if os.path.isfile(self.current_path):
                    os.remove(self.current_path)
                return True, None
            setup = clean(given)
            if setup is None:
                return False, None
            _write(self.current_path, setup)
            return True, setup

    # -------------------------------------------------------------- the saved setups
    def _path(self, setup_id):
        # type: (str) -> Optional[str]
        if not re.match(r"^[0-9a-f]{32}$", setup_id or ""):
            return None
        return os.path.join(self.folder, setup_id + ".json")

    def _added(self):
        # type: () -> List[Dict[str, Any]]
        found = []
        for path, addon_id, label in self._extra():
            setup = read_file(path)
            if setup is not None:
                setup_id = hashlib.md5(("addon-setup\n%s\n%s" % (addon_id, os.path.basename(path))).encode("utf-8")).hexdigest()
                found.append(dict(setup, id=setup_id, addon=label))
        return found

    def list(self):
        # type: () -> List[Dict[str, Any]]
        """Every saved setup, newest first, each with its id; those of add-ons after."""
        found = []
        if os.path.isdir(self.folder):
            for name in sorted(os.listdir(self.folder)):
                path = self._path(name[:-5]) if name.endswith(".json") else None
                setup = read_file(path) if path else None
                if setup is not None:
                    found.append(dict(setup, id=name[:-5]))
        mine = sorted(found, key=lambda setup: -setup["created"])
        ids = set(setup["id"] for setup in mine)
        return mine + [setup for setup in self._added() if setup["id"] not in ids]

    def get(self, setup_id):
        # type: (str) -> Optional[Dict[str, Any]]
        path = self._path(setup_id)
        setup = read_file(path) if path and os.path.isfile(path) else None
        if setup is not None:
            return dict(setup, id=setup_id)
        return next((setup for setup in self._added() if path and setup["id"] == setup_id), None)

    def save(self, given, setup_id=None):
        # type: (Any, Optional[str]) -> Optional[Dict[str, Any]]
        """Keep a setup; with an id, in place of the one of that id. None for what is no setup."""
        setup = clean(given)
        setup_id = setup_id or uuid.uuid4().hex
        path = self._path(setup_id)
        if setup is None or path is None:
            return None
        with self._lock:
            _write(path, setup)
        return dict(setup, id=setup_id)

    def delete(self, setup_id):
        # type: (str) -> bool
        path = self._path(setup_id)
        if not path or not os.path.isfile(path):
            return False
        with self._lock:
            os.remove(path)
        return True
