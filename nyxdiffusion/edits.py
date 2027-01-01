"""A picture edited in another program: the editors installed, the folder of edits, and what
comes back from it.

A version is saved as a PNG into the data folder's "edits" folder and opened in the chosen editor
(Photoshop, Krita, GIMP, Paint.NET, Clip Studio Paint, or the program PNG files open with). The
folder is watched: when the file is saved again, what was saved comes back as a new version of the
picture, and a later save as one more. With no editor, or from another machine, the file can be
taken elsewhere and dropped back on the picture. Plain Python, nothing of a host.
"""
import glob
import json
import os
import re
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import brought
from .shared import Busy, Unread, read_kept, settled

SYSTEM = "system"   # the program PNG files open with
WATCH_EVERY = 2.0   # seconds between two looks at the folder
SETTLE = 1.0        # seconds a file is left alone after it changed: an editor may still be writing

# (id, name, the executables App Paths may list, Windows folders to look in, macOS app globs, Linux commands)
KNOWN = (
    ("photoshop", "Photoshop", ("Photoshop.exe",), (r"Adobe\Adobe Photoshop*\Photoshop.exe",),
     ("/Applications/Adobe Photoshop*/Adobe Photoshop*.app",), ()),
    ("krita", "Krita", ("krita.exe",), (r"Krita*\bin\krita.exe",), ("/Applications/krita.app",), ("krita",)),
    ("gimp", "GIMP", ("gimp.exe",), (r"GIMP*\bin\gimp-*.exe", r"GIMP*\bin\gimp.exe"), ("/Applications/GIMP*.app",), ("gimp",)),
    ("paintnet", "Paint.NET", ("paintdotnet.exe",), (r"paint.net\paintdotnet.exe",), (), ()),
    ("clipstudio", "Clip Studio Paint", ("CLIPStudioPaint.exe",), (r"CELSYS\CLIP STUDIO*\CLIP STUDIO PAINT\CLIPStudioPaint.exe",),
     ("/Applications/CLIP STUDIO*/CLIP STUDIO PAINT.app",), ()),
)
# Where an editor sold on Steam is, under a Steam library's steamapps\common.
STEAM = {
    "krita": (r"Krita\krita\bin\krita.exe", r"Krita\bin\krita.exe"),
    "paintnet": (r"paint.net\paintdotnet.exe",),
    "clipstudio": (r"CLIP STUDIO PAINT*\CLIP STUDIO PAINT\CLIPStudioPaint.exe", r"CLIP STUDIO*\CLIPStudioPaint.exe"),
}


def _steam_libraries():
    # type: () -> List[str]
    """The Steam libraries of this machine: Steam's own folder, as its registry entry or the
    usual place says, and every path its libraryfolders.vdf lists."""
    steam = []
    try:
        import winreg  # type: ignore[import]

        for root, key_name, value_name in ((winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
                                           (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath")):
            try:
                with winreg.OpenKey(root, key_name) as key:
                    steam.append(os.path.normpath(str(winreg.QueryValueEx(key, value_name)[0])))
            except OSError:
                continue
    except ImportError:
        pass
    for key in ("ProgramFiles(x86)", "ProgramFiles"):
        if os.environ.get(key):
            steam.append(os.path.join(os.environ[key], "Steam"))
    found = []  # type: List[str]
    seen = set()
    for folder in steam:
        if not os.path.isdir(folder) or os.path.normcase(folder) in seen:
            continue
        seen.add(os.path.normcase(folder))
        found.append(folder)
        try:
            with open(os.path.join(folder, "steamapps", "libraryfolders.vdf"), encoding="utf-8", errors="replace") as handle:
                listed = re.findall(r'"path"\s+"([^"]+)"', handle.read())
        except (IOError, OSError):
            listed = []
        for path in listed:
            path = os.path.normpath(path.replace("\\\\", "\\"))
            if os.path.normcase(path) not in seen and os.path.isdir(path):
                seen.add(os.path.normcase(path))
                found.append(path)
    return found


def _app_path(exe):
    # type: (str) -> str
    """Where Windows' App Paths says an executable is, or ""."""
    try:
        import winreg  # type: ignore[import]
    except ImportError:
        return ""
    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(root, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\%s" % exe) as key:
                value = str(winreg.QueryValueEx(key, "")[0] or "").strip().strip('"')
        except OSError:
            continue
        if value and os.path.isfile(value):
            return value
    return ""


def editors():
    # type: () -> List[Dict[str, str]]
    """The editors installed on this machine, {"id", "name", "path"} each, and last the program
    PNG files open with."""
    found = []
    steam = None  # type: Optional[List[str]]
    for ident, name, exes, folders, apps, commands in KNOWN:
        path = ""
        if os.name == "nt":
            path = next((hit for hit in (_app_path(exe) for exe in exes) if hit), "")
            roots = [os.environ.get(key) for key in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432")]
            for root in (root for root in roots if root):
                if path:
                    break
                for pattern in folders:
                    hits = sorted(glob.glob(os.path.join(root, pattern)), reverse=True)
                    if hits:
                        path = hits[0]
                        break
            if not path and ident in STEAM:
                steam = _steam_libraries() if steam is None else steam
                hits = sorted((hit for library in steam for pattern in STEAM[ident]
                               for hit in glob.glob(os.path.join(library, "steamapps", "common", pattern))), reverse=True)
                path = hits[0] if hits else ""
        elif sys.platform == "darwin":
            hits = sorted((hit for pattern in apps for hit in glob.glob(pattern)), reverse=True)
            path = hits[0] if hits else ""
        else:
            from shutil import which
            path = next((hit for hit in (which(command) for command in commands) if hit), "")
        if path:
            found.append({"id": ident, "name": name, "path": path})
    found.append({"id": SYSTEM, "name": "The program PNG files open with", "path": ""})
    return found


def launch(editor, path):
    # type: (Dict[str, str], str) -> None
    """Open a file in an editor of editors() on this machine."""
    if editor["id"] == SYSTEM or not editor.get("path"):
        if os.name == "nt":
            os.startfile(path)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", path])
        else:
            subprocess.Popen(["xdg-open", path])
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-a", editor["path"], path])
    else:
        subprocess.Popen([editor["path"], path], close_fds=True)


def _stamp(path):
    # type: (str) -> Optional[List[float]]
    try:
        info = os.stat(path)
    except OSError:
        return None
    return [round(info.st_mtime, 3), float(info.st_size)]


def _slug(text):
    # type: (str) -> str
    return re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-")[:40] or "picture"


class Edits(object):
    """The folder of edits and what is known of each file in it: which picture and version it
    was saved from, and how it was when last seen. `bring` takes a changed file in:
    bring(draft_id, from_id, image) -> the new version's id, or None."""

    def __init__(self, folder, bring):
        # type: (str, Callable[[str, str, Any], Optional[str]]) -> None
        self.folder = folder
        self.bring = bring
        self.changes = 0         # how many edits came back: the page asks, and reads the library again
        self.last = {}  # type: Dict[str, str]
        self._lock = threading.Lock()
        self._thread = None  # type: Optional[threading.Thread]
        self._state, self._unread = {"editor": "", "files": {}}, True
        self._ask()

    def _state_path(self):
        return os.path.join(self.folder, "edits.json")

    def _read(self):
        # type: () -> Dict[str, Any]
        state = read_kept(self._state_path())
        if isinstance(state, dict) and isinstance(state.get("files"), dict):
            return state
        return {"editor": "", "files": {}}

    def _ask(self):
        """The file read, when it could not be before: until then it is not written over."""
        if self._unread:
            try:
                self._state, self._unread = self._read(), False
            except Unread:
                pass

    def _write(self):
        if self._unread:
            raise Busy()
        os.makedirs(self.folder, exist_ok=True)
        temporary = self._state_path() + ".tmp"
        with open(temporary, "w", encoding="utf-8") as handle:
            json.dump(self._state, handle, indent=1)
            settled(handle)
        os.replace(temporary, self._state_path())

    @property
    def editor(self):
        # type: () -> str
        """The editor chosen last, by its id."""
        return str(self._state.get("editor") or "")

    def choose(self, ident):
        # type: (str) -> None
        with self._lock:
            self._ask()
            self._state["editor"] = ident
            self._write()

    def save(self, image, draft_id, from_id, title):
        # type: (Any, str, str, str) -> str
        """The version saved into the folder for an editor: the path. A version already there is
        saved again over its file only when the file has not been edited since."""
        os.makedirs(self.folder, exist_ok=True)
        with self._lock:
            self._ask()
            name = "%s-%s.png" % (_slug(title), from_id[:8])
            path = os.path.join(self.folder, name)
            known = self._state["files"].get(name)
            if not (known and os.path.isfile(path) and _stamp(path) != known.get("stamp")):
                image.save(path, "PNG")
            self._state["files"][name] = {"draft": draft_id, "from": from_id, "stamp": _stamp(path)}
            self._write()
        self.start()
        return path

    def look(self, now=None):
        # type: (Optional[float]) -> List[str]
        """Take in each file saved since it was last seen and left alone for SETTLE seconds:
        the ids of the new versions."""
        from PIL import Image

        now = time.time() if now is None else now
        made = []
        with self._lock:
            self._ask()
            for name, entry in list(self._state["files"].items()):
                path = os.path.join(self.folder, name)
                stamp = _stamp(path)
                if stamp is None:
                    del self._state["files"][name]
                    self._write()
                    continue
                if stamp == entry.get("stamp") or now - stamp[0] < SETTLE:
                    continue
                try:
                    with Image.open(path) as opened:
                        opened.load()
                        image = brought.put_right(opened.copy())
                except Exception:
                    continue    # not a whole picture yet: looked at again later
                new_id = self.bring(entry["draft"], entry["from"], image)
                entry["stamp"] = stamp
                if new_id:
                    # A later save of this file is one more version, made from this one.
                    entry["from"] = new_id
                    made.append(new_id)
                    self.last[entry["draft"]] = new_id
                    self.changes += 1
                self._write()
        return made

    def start(self):
        # type: () -> None
        """Watch the folder from now on, once."""
        if self._thread is not None:
            return

        def watch():
            while True:
                time.sleep(WATCH_EVERY)
                try:
                    if self._state["files"]:
                        self.look()
                except Exception:
                    pass

        self._thread = threading.Thread(target=watch, name="nyxdiffusion-edits", daemon=True)
        self._thread.start()

    def watched(self):
        # type: () -> List[Tuple[str, str]]
        """(file name, draft id) of each file watched."""
        return [(name, entry["draft"]) for name, entry in self._state["files"].items()]
