"""A comic page put on the disk so that the good copy of it is never lost.

The copy of sd-comic-lettering is not edited (SOURCES.md): it writes a page straight over the one
that is there. Here it writes into a folder beside the comics, and the finished files take their
places by a rename each. A page that is new takes a number and never the place of another: on
Windows the comic "book" is the folder of "Book"."""

import hashlib
import json
import os
import re
import shutil
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from .shared import Guard, settled

MOST = 999  # pages of a comic, as comics.rs has it
TRIES = 5  # to save a page while others change places
_PAGE = re.compile(r"page_(\d+)\.(?:json|png)")
_saving = threading.Lock()


def folder_of(comics, name):
    # type: (str, str) -> str
    """The comic of that name that is there already, whatever its case; else the name."""
    there = [entry for entry in os.listdir(comics) if os.path.isdir(os.path.join(comics, entry))] if os.path.isdir(comics) else []
    if name in there:
        return name
    return next((entry for entry in sorted(there) if entry.casefold() == name.casefold()), name)


def free_number(comic, asked):
    # type: (str, int) -> int
    """`asked`, or the number after the last page when a page of that number is there."""
    taken = set()
    for folder in (comic, os.path.join(comic, "_edit")):
        for name in os.listdir(folder) if os.path.isdir(folder) else []:
            found = _PAGE.fullmatch(name)
            if found:
                taken.add(int(found.group(1)))
    return max(taken) + 1 if asked in taken else asked


def stamp(comic, number):
    # type: (str, int) -> Optional[str]
    """Which copy of a page stands under a number: a sum of the file that opens it again, the same
    wherever the page is moved. None when there is no such page."""
    try:
        with open(os.path.join(comic, "_edit", "page_%02d.json" % number), "rb") as handle:
            return hashlib.sha1(handle.read()).hexdigest()
    except FileNotFoundError:
        return None


def _mark(comic, number):
    # type: (str, int) -> Any
    """The mark the page gave the save that wrote this copy; None without one."""
    try:
        with open(os.path.join(comic, "_edit", "page_%02d.json" % number), encoding="utf-8") as handle:
            page = json.load(handle)
        return page.get("mark") if isinstance(page, dict) else None
    except (OSError, ValueError):
        return None


def _guard(root):
    # type: (str) -> Guard
    """The lock both programs hold while files of comics take their places (comics.rs, `held`)."""
    os.makedirs(root, exist_ok=True)
    return Guard(os.path.join(root, "comics"), lambda: None)


def _settle(root):
    # type: (str) -> None
    """A page whose files were all written when the program stopped is put in its place. With the lock held."""
    ready = os.path.join(root, "comic-saving", "ready.json")
    try:
        with open(ready, encoding="utf-8") as handle:
            files = json.load(handle)["files"]
    except (OSError, ValueError, KeyError, TypeError):
        return
    for source, place in files:
        if os.path.isfile(os.path.join(root, source)):
            _put(os.path.join(root, source), os.path.join(root, place))
    os.remove(ready)


def _still(root):
    # type: (str) -> None
    """No page takes a place while others are half-way to theirs: the server finishes that (comics.rs, `settle`)."""
    try:
        with open(os.path.join(root, "comics-moving.json"), encoding="utf-8") as handle:
            moving = json.load(handle).get("moves")
    except (OSError, ValueError, AttributeError):
        return
    if any(os.path.isfile(os.path.join(root, os.path.dirname(source), "~" + os.path.basename(source))) for source, _place in moving or ()):
        raise OSError("The comic could not be changed: another program is using its files.")


def load(lettering, body, root):
    # type: (Any, Dict[str, Any], str) -> Tuple[int, Dict[str, Any]]
    """The tool's answer_page_load, with the "stamp" of the copy that was opened."""
    comic = os.path.join(root, "comic-pages", lettering._slug(body.get("project"), "comic"))
    with _saving:
        if os.path.isfile(os.path.join(root, "comic-saving", "ready.json")):
            try:
                with _guard(root) as guard:
                    guard.sure()
                    _settle(root)
            except OSError:
                pass  # the copy from before is opened
        try:
            # Before the page is read: replaced in between, it is taken for another one, never for this.
            opened = stamp(comic, lettering._number(body.get("number"), 1, 1, MOST))
        except OSError:
            opened = None  # the tool says why the page cannot be read
        status, done = lettering.answer_page_load(body, root)
    return status, dict(done, stamp=opened) if status == 200 else done


def _on_disk(path):
    # type: (str) -> None
    with open(path, "rb+") as handle:
        os.fsync(handle.fileno())


def _put(source, place):
    # type: (str, str) -> None
    """The written file in its place. A reader may hold the old one for a moment."""
    os.makedirs(os.path.dirname(place), exist_ok=True)
    for wait in (0.05, 0.15, 0.4, 1, None):
        try:
            os.replace(source, place)
            return
        except PermissionError:
            if wait is None:
                raise
            time.sleep(wait)


def _lend(lettering, doc, comic, beside):
    # type: (Any, Dict[str, Any], str, str) -> None
    """The pictures the comic has already, lent to the folder the tool writes into: it names them
    by what is in them, and does not write again those it finds."""
    os.makedirs(beside, exist_ok=True)
    panels = doc.get("panels")
    for fill in (panels.values() if isinstance(panels, dict) else ()):
        source = lettering.get_session(str((fill or {}).get("session") or ""))
        if source is None:
            continue
        image = source["image"]
        name = hashlib.sha1(image.tobytes() + repr(image.size).encode("ascii")).hexdigest()[:16] + ".png"
        kept = os.path.join(comic, "_edit", "sources", name)
        if os.path.isfile(kept) and not os.path.exists(os.path.join(beside, name)):
            try:
                os.link(kept, os.path.join(beside, name))
            except OSError:  # a disk without links: written again
                pass


def export(lettering, body, root, finish):
    # type: (Any, Dict[str, Any], str, Callable[[str, Dict[str, Any]], None]) -> Tuple[int, Dict[str, Any]]
    """The tool's answer_page_export, its files put in place only when all are written. With
    body["fresh"] the page is new: it takes a free number, told as "number" with the comic's name as
    "project". body["over"] is the stamp of the copy it was opened from: with another copy there (a
    second window saved or moved pages, also while this one was drawn) nothing is written over, the
    page is new too and "stayed" is true. "stamp" is that of the copy written. body["mark"] names this
    save and is written into the page's file; body["sent"] is the mark of a save whose answer never
    came: a copy with it is the page's own and is replaced. `finish(path, page)` adds to the file that opens the page again. {"kept": {panel: path}}
    tells where the comic keeps the picture of each panel."""
    if lettering.get_session(str(body.get("session") or "")) is None:
        return lettering.answer_page_export(body, root)  # its own words for it
    comics = os.path.join(root, "comic-pages")
    aside = os.path.join(root, "comic-saving")
    with _saving:
        for _again in range(TRIES):
            done = _export(lettering, body, root, comics, aside, finish)
            if done is not None:
                return done
    return 500, {"error": "The comic has changed meanwhile. Try again."}


def _export(lettering, body, root, comics, aside, finish):
    # type: (Any, Dict[str, Any], str, str, str, Callable[[str, Dict[str, Any]], None]) -> Optional[Tuple[int, Dict[str, Any]]]
    """One try of `export`; None when another page came to stand under the number while this one was drawn."""
    try:
        with _guard(root) as guard:
            guard.sure()
            _settle(root)  # else what is left there is of a save that was cut off
            shutil.rmtree(aside, ignore_errors=True)
        name = folder_of(comics, lettering._slug(body.get("project"), "comic"))
        comic = os.path.join(comics, name)
        number = lettering._number(body.get("number"), 1, 1, MOST)
        over = body.get("over")
        stands = stamp(comic, number)
        # Looked at after the stamp: another copy since then has another stamp, and it is tried anew.
        sent = body.get("sent")
        own = isinstance(sent, str) and bool(sent) and _mark(comic, number) == sent
        fresh = bool(body.get("fresh")) and not own
        stayed = not fresh and not own and bool(over) and stands not in (None, over)
        if fresh or stayed:
            number = free_number(comic, number)
            if number > MOST:
                return 400, {"error": "A comic holds up to 999 pages."}
            stands = None
        doc = body.get("doc")
        written = os.path.join(aside, "comic-pages", name)
        if isinstance(doc, dict):
            _lend(lettering, doc, comic, os.path.join(written, "_edit", "sources"))
        status, done = lettering.answer_page_export(dict(body, project=name, number=number), aside)
        if status != 200:
            return status, done
        page = None  # type: Optional[Dict[str, Any]]
        if done.get("edit"):
            with open(done["edit"], encoding="utf-8") as handle:
                page = json.load(handle)
            finish(done["edit"], page)
            if isinstance(body.get("mark"), str) and body["mark"]:
                page["mark"] = body["mark"][:64]
                with open(done["edit"], "w", encoding="utf-8") as handle:
                    json.dump(page, handle, ensure_ascii=False, indent=1)
        picture = os.path.normpath(os.path.join(comic, "page_%02d.png" % number))
        for path in done["files"]:
            if path.endswith(".report.json"):  # for a developer: it names the page's file
                with open(path, encoding="utf-8") as handle:
                    report = dict(json.load(handle), file=picture)
                with open(path, "w", encoding="utf-8") as handle:
                    json.dump(report, handle, indent=2, ensure_ascii=False)
        with _guard(root) as guard:
            guard.sure()
            _still(root)
            replaced = os.path.isfile(picture)
            new = fresh or stayed
            if stamp(comic, number) != stands or folder_of(comics, name) != name or (new and free_number(comic, number) != number):
                return None
            _place(written, comic, root)
        now = stamp(comic, number)
    except OSError as error:
        return 500, {"error": "Could not export the page: %s" % (error.strerror or error)}
    finally:
        if not os.path.isfile(os.path.join(aside, "ready.json")):
            shutil.rmtree(aside, ignore_errors=True)

    def there(path):
        # type: (str) -> str
        return os.path.normpath(os.path.join(comic, os.path.relpath(path, written)))

    done.update(path=picture, files=[there(path) for path in done["files"]], replaced=replaced, project=name, number=number, stamp=now, stayed=stayed)
    if page is not None:
        done["edit"] = there(done["edit"])
        folder = os.path.dirname(done["edit"])
        done["kept"] = dict((ident, os.path.normpath(os.path.join(folder, fill["source"]))) for ident, fill in page["page"]["panels"].items())
    return status, done


def _place(written, comic, root):
    # type: (str, str, str) -> None
    """Every written file in its place in the comic, all or none: the pictures of the panels first, then
    the page's own picture, which a viewer may hold, then what opens the page again. Which files they
    are is written down, for a program that is stopped in between (`_settle`)."""
    found = []  # type: List[Tuple[int, str]]
    for folder, _folders, names in os.walk(written):
        inside = os.path.relpath(folder, written)
        turn = 0 if inside.endswith("sources") else 1 if inside == "." else 2 if inside == "_edit" else 3
        found += [(turn, os.path.normpath(os.path.join(inside, name))) for name in names]
    aside = os.path.join(root, "comic-saving")
    ready, kept = os.path.join(aside, "ready.json"), os.path.join(aside, "before")
    files = [(os.path.join(written, name), os.path.join(comic, name)) for turn, name in sorted(found) if turn or not os.path.isfile(os.path.join(comic, name))]
    for source, _to in files:
        _on_disk(source)
    os.makedirs(kept)
    with open(ready + ".tmp", "w", encoding="utf-8") as handle:
        json.dump({"files": [[os.path.relpath(source, root), os.path.relpath(place, root)] for source, place in files]}, handle)
        settled(handle)
    before = []  # type: List[Tuple[str, str, Optional[str]]]
    os.replace(ready + ".tmp", ready)
    try:
        for source, place in files:
            old = None  # type: Optional[str]
            if os.path.isfile(place):
                old = os.path.join(kept, str(len(before)))
                try:
                    os.link(place, old)
                except OSError:  # a disk without links
                    shutil.copy2(place, old)
            before.append((source, place, old))
            _put(source, place)
    except BaseException:
        # The page as it was. The new files go back too: if this fails as well, `_settle` has them to go on with.
        for source, place, old in reversed(before[:-1]):
            _put(place, source)
            if old is not None:
                _put(old, place)
        os.remove(ready)
        raise
    os.remove(ready)
