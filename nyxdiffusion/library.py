"""The pictures NyxDiffusion keeps, on disk.

Every picture made is a record in the library's database (library.db, SQLite: the schema is
library.sql) and a PNG beside it, with a small JPEG for the sheet. The records are held in memory
and each change writes only the rows it changed, in one transaction. The database is what the
page shows after a restart: the sheets, what was picked and
rejected, and which station each picked picture is at. A PNG carries its generation
parameters the way the A1111 family writes them, so any picture can be taken back into work.

Only the newest KEEP_SHEETS sheets are shown, so the drafts of older sheets that nobody can
see any more are thrown away: when the library is opened and each time a new sheet starts.
What was picked, and what anything was finished or fixed from, is never thrown away. The
record of a thrown-away draft stays in the index, marked "gone" and without its files, so that
Statistics still counts it.

A sheet picture may be kept as it looked half-way through its steps (record["early"]): beside
its PNG is then what the host needs to carry it on (<id>.early), and once carried on the PNG is
the finished one and the state goes.

A film of the Video station is a record like a picture's, its PNG the first frame (with how it
was made), and the film itself beside it as <id>.mp4 (record["video"]: frames, fps, seconds,
sound). It goes and is thrown away with its record. The sheets of films are apart from those
of pictures: Pick shows the pictures, the Video station the films, each keeping its newest
KEEP_SHEETS; the tray has no films.
"""
import datetime
import io
import json
import os
import re
import shutil
import sqlite3
import struct
import threading
import time
import uuid
import urllib.parse
from collections import OrderedDict
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from PIL import Image, ImageDraw, PngImagePlugin

from . import merging, seeds
from .shared import Busy, Guard, settled

THUMB_SIDE = 448           # the longer side of a sheet picture
STATIONS = ("pick", "fix", "letter", "done")
KINDS = ("draft", "final", "variant")
LETTERED = "letter"        # params["fixed"] of a picture the Letter station made
ADJUSTED = "adjust"        # params["fixed"] of a version Adjust made
FIX_MARKS = frozenset(("repaint", "redraw", "instruct", "extend", "addon_tool"))  # params of a version a tool of Fix made
MAX_POINTS = 4000          # per stroke of a mask; a page sends far fewer
MAX_STROKES = 400
MARKS = {"picked": bool, "rejected": bool, "station": str}
# What a record is: a picture, a film (its .mp4 beside it) or a sound (its .flac). Each has
# sheets of its own, kept and thrown away apart from the others.


def medium_of(record):
    # type: (Dict[str, Any]) -> str
    return "film" if record.get("video") else "sound" if record.get("audio") else "mesh" if record.get("mesh") else "picture"


# The mark, in params, of a picture the watched folder brought in (app/server/src/watching.rs):
# its batches stand outside the kept ones, and Results do not show them.
WATCHED = "watched"
KEEP_SHEETS = 12           # the sheets Pick shows; the drafts of older ones are thrown away
DATABASE = "library.db"
OLD_INDEX = "index.json"   # what the library was kept in before the database; moved in once
KEEP_BACKUPS = 7           # daily copies of the database, in backups/
# In the record of a picture being thrown away, from the moment it is marked gone until its files are:
# {"drop": its row goes too, "early": it was shown half-way}. A program that died between is made good by _sweep().
LEAVING = "leaving"
SCHEMA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "library.sql")
SCHEMA_VERSION = 2
# application_id of a library begun when the rule of keeping was always written down (storage.rs MARK).
SETTLED = 0x4e797832
COLUMNS = "id, seq, sheet, created, kind, parent, medium, picked, rejected, station, gone, body, rev"
# Up to so many changed rows are found by the index of the counter; more of them sooner by going over all in
# their order. The same rule as in app/server/src/library.rs. `+seq`: the order is no reason to take the index
# of seq, which SQLite otherwise takes and reads every row.
FEW = 5000
FEW_CHANGED = "SELECT id, seq, body FROM records WHERE rev > ? ORDER BY +seq"
ALL_CHANGED = "SELECT id, seq, body FROM records WHERE rev > ? ORDER BY seq"
UPSERT = ("INSERT INTO records (%s) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
          "seq=excluded.seq, sheet=excluded.sheet, created=excluded.created, kind=excluded.kind, parent=excluded.parent, "
          "medium=excluded.medium, picked=excluded.picked, rejected=excluded.rejected, station=excluded.station, "
          "gone=excluded.gone, body=excluded.body, rev=excluded.rev" % COLUMNS)


class NewerLibrary(RuntimeError):
    """A library kept by a newer version, whose rows this one would read and write wrongly."""

    def __init__(self):
        RuntimeError.__init__(self, "This library was kept by a newer NyxDiffusion, and this version cannot read it. "
                                    "Nothing in it was changed: install the newer version again.")


class _Guard(Guard):
    """The lock of the library across programs, which reads the records again when another
    program has written to the database since (SQLite's data_version, not the file's time: with
    WAL the file itself changes only now and then)."""

    def __init__(self, path, reload, version):
        Guard.__init__(self, path, reload)
        self._version = version

    def _now(self):
        return self._version()


def _row(record, seq, rev=0):
    # type: (Dict[str, Any], int, int) -> Tuple[Any, ...]
    return (record["id"], seq, str(record.get("sheet") or ""), float(record.get("created") or 0),
            str(record.get("kind") or "draft"), str(record.get("parent") or ""), medium_of(record),
            int(bool(record.get("picked"))), int(bool(record.get("rejected"))), str(record.get("station") or "pick"),
            int(bool(record.get("gone"))), json.dumps(record, ensure_ascii=False), rev)


def kept_sheets(folder):
    # type: (str) -> Optional[int]
    """How many of the newest sheets keep all their drafts, by storage.json of the data folder
    ({"batches": 50}, written by the app's server, app/server/src/storage.rs); None: every one. One
    that is not there or cannot be read keeps everything: a lost file loses no draft."""
    try:
        with open(os.path.join(folder, "storage.json"), encoding="utf-8") as file:
            batches = json.load(file)["batches"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if type(batches) is not int or batches <= 0:
        return None
    return max(KEEP_SHEETS, batches)


def restored_at(folder):
    # type: (str) -> float
    """When the base was last put back from a copy (Library._note_restored()), 0 for never: of a note that
    cannot be read, when it was written. As `at` of app/server/src/restored.rs."""
    path = os.path.join(folder, "restored.json")
    try:
        with io.open(path, encoding="utf-8") as file:
            return float(json.load(file)["at"])
    except FileNotFoundError:
        return 0.0
    except (OSError, ValueError, KeyError, TypeError):
        return os.path.getmtime(path) if os.path.exists(path) else 0.0


def pinned_sheet(folder):
    # type: (str) -> str
    """The sheet pinned in Results, "" for none: "pinned" of the same storage.json. Its drafts are
    never thrown away, however old it is."""
    try:
        with open(os.path.join(folder, "storage.json"), encoding="utf-8") as file:
            pinned = json.load(file).get("pinned")
    except (OSError, ValueError, AttributeError):
        return ""
    return pinned if isinstance(pinned, str) else ""


class Library(object):
    def __init__(self, folder, prune=True):
        # type: (str, bool) -> None
        """prune: throw the old drafts away now. Not under the app's server: it does so itself, and jobs of
        its line may wait with one of them."""
        self.folder = folder
        # needed(): the ids of the pictures and sheets the jobs that wait or run were asked for with.
        self.needed = lambda: set()  # type: Callable[[], Any]
        # card_of(source, name): a card of the packs or None, for NyxDiffusion's own text in a
        # picture (set by the works; without it the cards are written by name alone).
        self.card_of = None  # type: Any
        # keeper(path, data): the app's server, which keeps the pictures made when the engine runs
        # under the app (POST /worker/pictures/keep and /carried, app/server/src/lib.rs); None:
        # the engine on its own keeps them itself (_write).
        self.keeper = None  # type: Any
        # clock(): how many seconds the picture being kept took to make, None when no job made it
        # (Works._took).
        self.clock = lambda: None  # type: Callable[[], Optional[float]]
        self.images = os.path.join(folder, "images")
        self.index_file = os.path.join(folder, DATABASE)
        self.backups = os.path.join(folder, "backups")
        self._records = OrderedDict()  # type: OrderedDict
        self._seq = {}  # type: Dict[str, int]
        self._last = 0
        self._rev = None  # type: Optional[int]  # everything up to it is in memory; None: nothing yet
        self._changed = set()  # type: set
        self._removed = set()  # type: set
        os.makedirs(self.images, exist_ok=True)
        self._db = self._open()
        # Another program may keep the same library: the records are read again whenever it has
        # written, and only one program is in it at a time (see shared.Guard).
        self._lock = _Guard(self.index_file, self._load, lambda: self._db.execute("PRAGMA data_version").fetchone()[0])
        with self._lock:
            self._move_old_index()
            if prune:
                try:
                    self._sweep()
                    thrown = self._prune()
                    if thrown:
                        self._save()
                        self._clear(thrown)
                except Busy:
                    pass  # another time
        self._back_up()

    # ------------------------------------------------------------ the database

    def _connect(self):
        db = sqlite3.connect(self.index_file, timeout=10, isolation_level=None, check_same_thread=False)
        try:
            # Before anything is written, the pragmas below too.
            if db.execute("PRAGMA user_version").fetchone()[0] > SCHEMA_VERSION:
                raise NewerLibrary()
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=NORMAL")
            db.execute("PRAGMA busy_timeout=10000")
        except (sqlite3.Error, NewerLibrary):
            db.close()  # else the damaged file stays open and cannot be put aside (Windows)
            raise
        return db

    def close(self):
        """Let go of the database (the tests, before their folder goes); again does nothing."""
        if self._db is None:
            return
        with self._lock:
            self._db.close()
            self._db = None

    def _open(self):
        """The database, checked: one that is damaged, not there or without a single record is put aside
        and the newest daily copy that is whole and has records taken in its place (or a new one begun
        when there is none: the first start). One that only cannot be read now (no room on the disk,
        another program busy in it) is not damaged: the error is said and the file stays."""
        db = None
        try:
            # One that is not there is not asked for: SQLite would make an empty one.
            healthy = os.path.exists(self.index_file)
            if healthy:
                db = self._connect()
                healthy = db.execute("PRAGMA quick_check").fetchone()[0] == "ok" and (self._rows(db) > 0 or self._sound_copy() is None)
        except sqlite3.DatabaseError as error:
            # An error may carry more than its kind: the kind is the lowest byte.
            if (getattr(error, "sqlite_errorcode", None) or 0) & 0xFF not in (sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB):
                if db is not None:
                    db.close()
                raise
            healthy = False
        if not healthy:
            if db is not None:
                db.close()
            self._put_right()
            db = self._connect()
        self._upgrade(db)
        return db

    def _put_right(self):
        """The newest sound copy in the place of a database that is damaged, empty or not there. The copy
        is made ready beside before anything is moved: when that fails, or the program dies at any step,
        the next start finds the same to do."""
        copy = self._sound_copy()
        fresh = self.index_file + ".tmp"
        if copy is not None:
            shutil.copyfile(copy, fresh)
            with io.open(fresh, "rb+") as handle:
                settled(handle)
            if not self._records_in(fresh):
                raise OSError("The library's daily copy %s could not be copied whole." % os.path.basename(copy))
            print("library.db was damaged or gone: %s is taken in its place" % os.path.basename(copy), flush=True)
        self._note_restored(copy)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        for end in ("-wal", "-shm", ""):
            if os.path.exists(self.index_file + end):
                os.replace(self.index_file + end, "%s.damaged-%s%s" % (self.index_file, stamp, end))
        if copy is not None:
            os.replace(fresh, self.index_file)

    def _note_restored(self, copy):
        # type: (Optional[str]) -> None
        """Say in restored.json of which day the copy is, "" for none: pictures made after it may lie in images/
        without a record, and what was picked since is not picked in it. The app's server tells the page and
        brings them back (app/server/src/restored.rs). A first start has no pictures and nothing to say."""
        if copy is None and not any(re.match(r"^[0-9a-f]{32}\.png$", name) for name in os.listdir(self.images)):
            return
        day = re.search(r"(\d{4})(\d{2})(\d{2})\.db$", copy) if copy else None
        path = os.path.join(self.folder, "restored.json")
        try:
            with io.open(path + ".tmp", "w", encoding="utf-8") as handle:
                handle.write(json.dumps({"day": "-".join(day.groups()) if day else "", "at": time.time(), "seen": False}))
                settled(handle)
            os.replace(path + ".tmp", path)
        except OSError as error:  # no reason to stay without the library
            print("That the library was put back could not be noted: %s" % error, flush=True)

    @staticmethod
    def _rows(db):
        # type: (Any) -> int
        """How many records a database holds; 0 for one without the table too."""
        if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'records'").fetchone() is None:
            return 0
        return db.execute("SELECT count(*) FROM records").fetchone()[0]

    def _records_in(self, path):
        # type: (str) -> int
        """How many records a copy holds, 0 for one that is damaged, empty or of a newer version. It is only read."""
        place = os.path.abspath(path).replace("\\", "/")
        try:
            db = sqlite3.connect("file://%s?mode=ro" % urllib.parse.quote(place if place.startswith("/") else "/" + place, safe="/:"), uri=True, timeout=10)
            try:
                if db.execute("PRAGMA user_version").fetchone()[0] > SCHEMA_VERSION or db.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    return 0
                return self._rows(db)
            finally:
                db.close()
        except sqlite3.Error:
            return 0

    def _sound_copy(self):
        # type: () -> Optional[str]
        """The newest daily copy that is whole and has records, or None."""
        return next((copy for copy in reversed(self._backup_files()) if self._records_in(copy)), None)

    def _upgrade(self, db):
        """The schema as library.sql has it. A library of version 1 gets `rev` on its rows and
        the words of its records in records_text. It is copied into backups/ first; without the
        copy it is not touched."""
        version = db.execute("PRAGMA user_version").fetchone()[0]
        columns = [row[1] for row in db.execute("PRAGMA table_info(records)")]
        if columns and version < SCHEMA_VERSION:
            self._copy_before(db)
        if columns and "rev" not in columns:
            try:
                db.execute("ALTER TABLE records ADD COLUMN rev INTEGER NOT NULL DEFAULT 0")
            except sqlite3.OperationalError:
                pass  # another program did it just now
        with io.open(SCHEMA, encoding="utf-8") as handle:
            db.executescript(handle.read())
        if not columns:
            db.execute("PRAGMA application_id = %d" % SETTLED)
        if version < SCHEMA_VERSION:
            db.execute("BEGIN IMMEDIATE")
            try:
                db.execute("INSERT INTO records_text (rowid, words) SELECT rowid, CASE WHEN json_valid(body) THEN "
                           "coalesce(json_extract(body, '$.params.prompt'), '') || char(10) || "
                           "coalesce(json_extract(body, '$.params.negative'), '') ELSE '' END FROM records "
                           "WHERE rowid NOT IN (SELECT rowid FROM records_text)")
                db.execute("PRAGMA user_version = %d" % SCHEMA_VERSION)
                db.execute("COMMIT")
            except sqlite3.Error:
                db.execute("ROLLBACK")
                raise

    def _copy_before(self, db):
        """The database as it is before it is brought up to SCHEMA_VERSION, beside the daily copies
        and not counted among them, so that it stays."""
        target = os.path.join(self.backups, "library-before-v%d-%s.db" % (SCHEMA_VERSION, datetime.date.today().strftime("%Y%m%d")))
        if os.path.exists(target):
            return
        os.makedirs(self.backups, exist_ok=True)
        temp = "%s.%s.tmp" % (target, uuid.uuid4().hex)
        try:
            db.execute("VACUUM INTO ?", (temp,))
            os.replace(temp, target)
        finally:
            if os.path.exists(temp):
                os.remove(temp)

    def _backup_files(self):
        # type: () -> List[str]
        """The daily copies, oldest first."""
        try:
            names = sorted(name for name in os.listdir(self.backups) if re.match(r"^library-\d{8}\.db$", name))
        except OSError:
            return []
        return [os.path.join(self.backups, name) for name in names]

    def _back_up(self):
        """Today's copy of the database, once a day; the newest KEEP_BACKUPS are kept, and the newest of
        the older ones that has more than twice today's records: records hardly ever go, so much was lost
        since, and the copies from after that must not push out the one from before."""
        target = os.path.join(self.backups, "library-%s.db" % datetime.date.today().strftime("%Y%m%d"))
        if os.path.exists(target):
            return
        try:
            os.makedirs(self.backups, exist_ok=True)
            temp = target + ".tmp"
            if os.path.exists(temp):
                os.remove(temp)
            self._db.execute("VACUUM INTO ?", (temp,))
            os.replace(temp, target)
        except (OSError, sqlite3.Error):
            return
        many, spared = self._rows(self._db), False
        for old in reversed(self._backup_files()[:-KEEP_BACKUPS]):
            if not spared and self._records_in(old) > 2 * many:
                spared = True
                continue
            try:
                os.remove(old)
            except OSError:
                pass

    def _move_old_index(self):
        """A library kept in index.json, from before the database: its records are moved in
        once, in their order, and the file is kept beside as index.json.bak. The caller holds
        the lock."""
        old = os.path.join(self.folder, OLD_INDEX)
        if not os.path.isfile(old) or self._db.execute("SELECT 1 FROM records LIMIT 1").fetchone():
            return
        try:
            with io.open(old, encoding="utf-8") as handle:
                saved = json.load(handle)
        except (IOError, OSError, ValueError):
            return
        rows = []
        seen = set()
        for record in saved.get("records", []) if isinstance(saved, dict) else []:
            if isinstance(record, dict) and record.get("id") and record["id"] not in seen:
                seen.add(record["id"])
                rows.append(_row(record, len(rows) + 1))
        self._lock.sure()
        self._db.execute("BEGIN IMMEDIATE")
        try:
            self._db.executemany("INSERT INTO records (%s) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)" % COLUMNS, rows)
            self._db.execute("COMMIT")
        except sqlite3.Error:
            self._db.execute("ROLLBACK")
            raise
        os.replace(old, old + ".bak")
        self._rev = None
        self._load()
        self._lock.saved()

    # ------------------------------------------------------------ the index

    def _usable(self, picture_id, body):
        """The record a row holds, or None: not a record of that id, or one whose picture is
        missing (there is nothing to show for it; one thrown away on purpose stays, for
        Statistics). The row itself stays: the pictures may only be away, and come back."""
        try:
            record = json.loads(body)
        except ValueError:
            return None
        if isinstance(record, dict) and record.get("id") == picture_id and (record.get("gone") or os.path.isfile(self._file(picture_id, False))):
            return record
        return None

    def _load(self):
        """The records into memory: all of them the first time, after that only what another
        program wrote or deleted since (rev); the caller holds the lock."""
        rev = self._db.execute("SELECT rev FROM counter").fetchone()[0]
        if self._rev is None or rev < self._rev:
            records = OrderedDict()  # type: OrderedDict
            seqs = {}  # type: Dict[str, int]
            last = 0
            for picture_id, seq, body in self._db.execute("SELECT id, seq, body FROM records ORDER BY seq"):
                last = max(last, seq)
                record = self._usable(picture_id, body)
                if record is not None:
                    records[picture_id] = record
                    seqs[picture_id] = seq
            self._records, self._seq, self._last = records, seqs, last
            self._changed, self._removed, self._rev = set(), set(), rev
            return
        if rev == self._rev:
            return
        for (picture_id,) in self._db.execute("SELECT id FROM removed WHERE rev > ?", (self._rev,)):
            self._records.pop(picture_id, None)
            self._seq.pop(picture_id, None)
        many = self._db.execute("SELECT count(*) FROM (SELECT 1 FROM records WHERE rev > ? LIMIT ?)", (self._rev, FEW + 1)).fetchone()[0]
        for picture_id, seq, body in self._db.execute(ALL_CHANGED if many > FEW else FEW_CHANGED, (self._rev,)):
            self._last = max(self._last, seq)
            record = self._usable(picture_id, body)
            if record is None:
                self._records.pop(picture_id, None)
                self._seq.pop(picture_id, None)
                continue
            moved = picture_id in self._seq and self._seq[picture_id] != seq
            self._records[picture_id] = record
            self._seq[picture_id] = seq
            if moved:
                self._records.move_to_end(picture_id)  # a new seq is the newest: it goes last
        self._rev = rev

    def _touch(self, picture_id, last=False):
        """A record changed (or new): written by the next _save(). last: it goes to the end of
        the order, as the newest."""
        if last or picture_id not in self._seq:
            self._last += 1
            self._seq[picture_id] = self._last
        self._changed.add(picture_id)

    def _save(self):
        """Write the rows changed since the last save, in one transaction: a crash leaves the
        database as it was before or after, whole. When it cannot be written, or not without
        overwriting another program's change (Busy), what is in memory is read again next time."""
        try:
            self._write_rows()
        except BaseException:
            self._changed, self._removed, self._rev = set(), set(), None
            self._lock.forget()
            raise
        self._lock.saved()

    def _write_rows(self):
        changed, removed = self._changed, self._removed
        self._changed, self._removed = set(), set()
        rows = []
        for picture_id in changed:
            record = self._records.get(picture_id)
            if record is None:
                removed.add(picture_id)
            else:
                rows.append(_row(record, self._seq[picture_id]))
        if rows or removed:
            self._lock.sure()
            self._db.execute("BEGIN IMMEDIATE")
            try:
                self._db.execute("UPDATE counter SET rev = rev + 1")
                rev = self._db.execute("SELECT rev FROM counter").fetchone()[0]
                if self._rev is None or rev != self._rev + 1:
                    raise Busy()  # written meanwhile by a program that went without the lock
                self._db.executemany(UPSERT, [row[:-1] + (rev,) for row in rows])
                self._db.executemany("DELETE FROM records WHERE id = ?", [(picture_id,) for picture_id in removed])
                self._db.execute("COMMIT")
            except BaseException:
                if self._db.in_transaction:
                    self._db.execute("ROLLBACK")
                raise
            self._rev = rev

    def _file(self, picture_id, thumb):
        return os.path.join(self.images, "%s%s" % (picture_id, "-thumb.jpg" if thumb else ".png"))

    def _early_file(self, picture_id):
        return os.path.join(self.images, "%s.early" % picture_id)

    def _video_file(self, picture_id):
        return os.path.join(self.images, "%s.mp4" % picture_id)

    def _sound_file(self, picture_id):
        return os.path.join(self.images, "%s.flac" % picture_id)

    def _mesh_file(self, picture_id):
        return os.path.join(self.images, "%s.glb" % picture_id)

    def _files_of(self, picture_id):
        """Every file a record may have: the picture, its thumbnail, its early picture, its film,
        its sound, its mesh, its depth map (the app's server keeps it for Adjust), the eyes Motion
        had repainted for it, what is lettered on it (the app's server keeps it for Letter)."""
        return (self._file(picture_id, False), self._file(picture_id, True), self._early_file(picture_id),
                self._video_file(picture_id), self._sound_file(picture_id), self._mesh_file(picture_id),
                os.path.join(self.images, "%s.depth.png" % picture_id),
                os.path.join(self.images, "%s.eyes-closed.png" % picture_id), os.path.join(self.images, "%s.eyes-aside.png" % picture_id),
                os.path.join(self.images, "%s.letter.json" % picture_id), os.path.join(self.images, "%s.letter-damaged.json" % picture_id))

    def _live(self, picture_id):
        """The record of a picture that is still there, or None; the caller holds the lock."""
        record = self._records.get(picture_id)
        return record if record is not None and not record.get("gone") else None

    def _parents(self):
        """What something was made from: a version, a film, a 3D model, a sound said in its voice; the
        caller holds the lock."""
        made = set(record.get("parent") for record in self._records.values()
                   if record.get("kind") in ("final", "variant") and record.get("parent"))
        for record in self._records.values():
            made.update(taken_by(record))
        # Of a sound thrown away too: its voice is still chosen on the page.
        made.update(record["params"]["sample"] for record in self._records.values()
                    if medium_of(record) == "sound" and (record.get("params") or {}).get("sample"))
        return made

    def _survives(self, record, parents, since):
        """survives_pruning(), or it is from before the base was put back from a copy (`since`, restored_at():
        what was picked after that copy, or made from one, is not in it), or a person lettered it in Letter."""
        return survives_pruning(record, parents) or record["created"] <= since or any(
            os.path.isfile(os.path.join(self.images, record["id"] + end)) for end in (".letter.json", ".letter-damaged.json"))

    def _leave(self, record, drop):
        """Mark a record as being thrown away; its files go once that is saved (_clear())."""
        record[LEAVING] = {"drop": drop, "early": bool(record.pop("early", None))}
        record["gone"] = True
        self._touch(record["id"])

    def _delete_files(self, picture_id):
        # type: (str) -> bool
        """Whether none of a record's files is there any more, the picture itself first: while another
        program holds that one, the others stay too."""
        for path in self._files_of(picture_id):
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
            except OSError:
                if path == self._file(picture_id, False):
                    return False
        return not any(os.path.exists(path) for path in self._files_of(picture_id))

    def _clear(self, ids, again=False):
        # type: (Iterable[str], bool) -> None
        """The files of what is marked as leaving, deleted: called after the save that marked it, so that
        a save that failed has cost nothing. A draft whose picture cannot be deleted now, or that a
        job took meanwhile, is of the library again; the next pruning comes to it. `again`: marked in an
        earlier run, which died before the files went: a draft whose picture is there is of the library again."""
        needed = self.needed()
        for picture_id in ids:
            record = self._records[picture_id]
            leaving = record[LEAVING]
            picture = self._file(picture_id, False)
            clear = False
            if leaving.get("drop") or not (again and os.path.isfile(picture) or picture_id in needed or record["sheet"] in needed):
                clear = self._delete_files(picture_id)
            if clear and leaving.get("drop"):
                self._records.pop(picture_id)
                self._seq.pop(picture_id, None)
                self._removed.add(picture_id)
                continue
            if not clear:
                if leaving.get("drop") or not os.path.isfile(picture):
                    continue  # something of it is left: once more another time
                record.pop("gone")
                if leaving.get("early"):
                    record["early"] = True
            record.pop(LEAVING)
            self._touch(picture_id)
        try:
            self._save()
        except (sqlite3.Error, Busy) as error:  # what this was called for is saved; _sweep() goes on from here
            print("The library could not note what was thrown away: %s" % error, flush=True)

    def _sweep(self):
        """What an earlier run marked as leaving and did not come to, or could not delete."""
        left = [record["id"] for record in self._records.values() if record.get(LEAVING)]
        if left:
            self._clear(left, again=True)

    def _prune(self):
        # type: () -> List[str]
        """Mark the drafts of the sheets outside the kept ones (kept_sheets()) as thrown away: their
        records stay marked "gone", and their files go by _clear() once that is saved. What _survives()
        keeps stays whole. Gives their ids; the caller holds the lock and saves the index. A picture brought in from
        outside counts for no sheet and is never among them (taken()), nor is a film, a sound or a 3D
        model: their stations have nothing to mark one as kept with."""
        kept = kept_sheets(self.folder)
        if kept is None:
            return []
        drafts = [record for record in self._records.values()
                  if record.get("kind", "draft") == "draft" and not record.get("gone") and not watched(record) and not taken(record) and medium_of(record) == "picture"]
        pinned = pinned_sheet(self.folder)
        # Plots and comparisons are counted apart: as many of them, and none pushes a batch of Generate out.
        ranked = newest_first(drafts)
        older = [pictures for apart in (False, True) for sheet, pictures in [one for one in ranked if trial(one[1][0]) == apart][kept:]
                 if not pinned or sheet != pinned]
        if not older:
            return []
        parents, needed, since = self._parents(), self.needed(), restored_at(self.folder)
        thrown = []
        for pictures in older:
            for record in pictures:
                if self._survives(record, parents, since) or record["id"] in needed or record["sheet"] in needed:
                    continue  # what a job waits with is left for a later time
                self._leave(record, False)
                thrown.append(record["id"])
        return thrown

    def _save_new(self, picture_id, new_sheet):
        """A record just put in, saved; a new sheet pushes the oldest one shown off the page: its drafts
        go then. What cannot be saved leaves no files."""
        try:
            thrown = self._prune() if new_sheet else []
            self._save()
        except BaseException:
            self._delete_files(picture_id)
            raise
        if new_sheet:
            self._sweep_after(thrown)

    def _sweep_after(self, thrown):
        """The files of these, and of what an earlier pruning could not delete."""
        self._clear(thrown)
        self._sweep()

    # ------------------------------------------------------------ pictures

    def add(self, image, params, sheet, infotext="", parent=None, kind="draft", made_from=None):
        # type: (Image.Image, Dict[str, Any], str, str, Optional[str], str, Optional[str]) -> Dict[str, Any]
        """Keep a picture just made. `params` is what it was asked for; `infotext` is the host's
        own description of how it was made, written into the PNG when there is one.

        parent: the picture this one was made from, for a variation or a finished picture.
        kind: "draft" for a picture of a sheet; "final" for a picture finished from its parent,
        which is not shown on the sheets and stands in for its parent in the tray; "variant" for
        one of several a tool offers for its parent, shown nowhere until it is chosen (promote).
        made_from: for a final or a variant, the version it was made from: the parent itself or
        a live final of the same parent; anything else is kept as "" (versions() then falls
        back)."""
        took = self.clock()
        if self.keeper is not None:
            return self._kept("/worker/pictures/keep", image, {"params": dict(params), "sheet": sheet, "infotext": infotext or "",
                                                                "kind": kind, "parent": parent or "", "made_from": made_from or "", "took": took})
        picture_id = uuid.uuid4().hex
        image = self._write(picture_id, image, params, infotext)
        record = {"id": picture_id, "sheet": sheet, "created": time.time(), "width": image.width, "height": image.height,
                  "params": dict(params), "picked": False, "rejected": False, "station": "pick",
                  "kind": kind if kind in KINDS else "draft", "parent": parent or ""}
        if took:
            record["took"] = took
        with self._lock:
            if record["kind"] != "draft":
                record["from"] = self._checked_from(made_from, record["parent"])
            new_sheet = kind == "draft" and not any(other.get("sheet") == sheet for other in self._records.values())
            self._records[picture_id] = record
            self._touch(picture_id)
            self._save_new(picture_id, new_sheet)
        return dict(record)

    def add_video(self, film, cover, params, sheet, about, infotext="", kind="draft", parent=None):
        # type: (str, Image.Image, Dict[str, Any], str, Dict[str, Any], str, str, Optional[str]) -> Dict[str, Any]
        """Keep a film just made: `film` is the .mp4 written (moved into the library), `cover` its
        first frame, `about` {"frames", "fps", "seconds", "sound"}. Otherwise as add()."""
        return self._add_beside(film, self._video_file, "video", cover, params, sheet, infotext, kind, parent,
                                {"frames": int(about.get("frames") or 0), "fps": float(about.get("fps") or 0),
                                 "seconds": float(about.get("seconds") or 0), "sound": bool(about.get("sound"))})

    def add_sound(self, sound, cover, params, sheet, about, infotext="", kind="draft", parent=None):
        # type: (str, Image.Image, Dict[str, Any], str, Dict[str, Any], str, str, Optional[str]) -> Dict[str, Any]
        """Keep a sound just made: `sound` is the .flac written (moved into the library), `cover`
        a picture of its waveform, `about` {"seconds", "rate", "channels"}. Otherwise as add()."""
        return self._add_beside(sound, self._sound_file, "audio", cover, params, sheet, infotext, kind, parent,
                                {"seconds": float(about.get("seconds") or 0), "rate": int(about.get("rate") or 0),
                                 "channels": int(about.get("channels") or 0)})

    def add_mesh(self, made, cover, params, sheet, about, infotext="", kind="draft", parent=None):
        # type: (str, Image.Image, Dict[str, Any], str, Dict[str, Any], str, str, Optional[str]) -> Dict[str, Any]
        """Keep a mesh just made: `made` is the .glb written (moved into the library), `cover` a
        picture of it, `about` {"vertices", "faces"}. Otherwise as add()."""
        return self._add_beside(made, self._mesh_file, "mesh", cover, params, sheet, infotext, kind, parent,
                                {"vertices": int(about.get("vertices") or 0), "faces": int(about.get("faces") or 0)})

    def _kept(self, path, image, header):
        # type: (str, Image.Image, Dict[str, Any]) -> Optional[Dict[str, Any]]
        """A picture handed to the server to keep (keeper): its RGB bytes and, when it has one,
        its alpha channel, as _write would take them. Its record, read here too."""
        alpha = image.getchannel("A") if image.mode in ("RGBA", "LA") else None
        rgb = image.convert("RGB")
        head = json.dumps(dict(header, width=rgb.width, height=rgb.height, alpha=alpha is not None), allow_nan=False).encode("utf-8")
        record = self.keeper(path, struct.pack("<I", len(head)) + head + rgb.tobytes() + (alpha.tobytes() if alpha is not None else b""))["record"]
        with self._lock:
            pass  # what the server wrote is read in (shared.Guard), before anyone asks for it
        return record

    def _add_beside(self, made, where, key, cover, params, sheet, infotext, kind, parent, about):
        """A record whose picture stands for a file kept beside it (a film, a sound)."""
        took = self.clock()
        if self.keeper is not None and os.path.dirname(os.path.abspath(made)) == os.path.abspath(self.images):
            return self._kept("/worker/pictures/keep", cover, {"params": dict(params), "sheet": sheet, "infotext": infotext or "", "kind": kind,
                                                                "parent": parent or "", "made_from": parent or "", "took": took,
                                                                "beside": {"key": key, "file": os.path.basename(made), "about": about}})
        picture_id = uuid.uuid4().hex
        image = self._write(picture_id, cover, params, infotext)
        os.replace(made, where(picture_id))
        record = {"id": picture_id, "sheet": sheet, "created": time.time(), "width": image.width, "height": image.height,
                  "params": dict(params), "picked": False, "rejected": False, "station": "pick",
                  "kind": kind if kind in KINDS else "draft", "parent": parent or "", key: about}
        if took:
            record["took"] = took
        with self._lock:
            if record["kind"] != "draft":
                record["from"] = self._checked_from(parent, record["parent"])
            new_sheet = record["kind"] == "draft" and not any(other.get("sheet") == sheet for other in self._records.values())
            self._records[picture_id] = record
            self._touch(picture_id)
            self._save_new(picture_id, new_sheet)
        return dict(record)

    def video_path(self, picture_id):
        # type: (str) -> Optional[str]
        """The .mp4 of a film in the library, or None for an id that is not a film there."""
        with self._lock:
            record = self._live(picture_id)
            if record is None or not record.get("video"):
                return None
        path = self._video_file(picture_id)
        return path if os.path.isfile(path) else None

    def mesh_path(self, picture_id):
        # type: (str) -> Optional[str]
        """The .glb of a mesh in the library, or None for an id that is not a mesh there."""
        with self._lock:
            record = self._live(picture_id)
            if record is None or not record.get("mesh"):
                return None
        path = self._mesh_file(picture_id)
        return path if os.path.isfile(path) else None

    def sound_path(self, picture_id):
        # type: (str) -> Optional[str]
        """The .flac of a sound in the library, or None for an id that is not a sound there."""
        with self._lock:
            record = self._live(picture_id)
            if record is None or not record.get("audio"):
                return None
        path = self._sound_file(picture_id)
        return path if os.path.isfile(path) else None

    def _write(self, picture_id, image, params, infotext=""):
        # type: (str, Image.Image, Dict[str, Any], str) -> Image.Image
        """The PNG of a picture and its small JPEG, written; the picture in RGB. A picture with
        an alpha channel (a transparent background) keeps it in its PNG; the JPEG shows it on
        white, and open() gives the colours alone, as every tool works on them. Written beside and
        put in their places, the picture last: one that is there already stays whole until then."""
        alpha = image.getchannel("A") if image.mode in ("RGBA", "LA") else None
        image = image.convert("RGB")
        # A picture that says nothing of how it was made (taken in from outside, with no prompt)
        # is kept that way: made-up parameters would be read back as its prompt.
        text = infotext or (describe(params, image.size) if str(params.get("prompt") or "").strip() else "")
        extra = None
        if text:
            extra = PngImagePlugin.PngInfo()
            extra.add_text("parameters", text)
        # NyxDiffusion's own text beside it: the words as written, the cards apart and the regions,
        # so another NyxDiffusion reading the file names them (file_read.py).
        from .file_read import CHUNK, chunk_of

        mine = chunk_of(params, self.card_of)
        if mine:
            extra = extra or PngImagePlugin.PngInfo()
            extra.add_text(CHUNK, mine)
        try:
            self._write_pair(picture_id, image, alpha, extra)
        except BaseException:
            for small in (True, False):
                try:
                    os.remove(self._file(picture_id, small) + ".tmp")
                except OSError:
                    pass
            raise
        return image

    def _write_pair(self, picture_id, image, alpha, extra):
        if alpha is not None:
            kept = image.copy()
            kept.putalpha(alpha)
            kept.save(self._file(picture_id, False) + ".tmp", "PNG", pnginfo=extra)
            thumb = Image.new("RGB", image.size, (255, 255, 255))
            thumb.paste(image, (0, 0), alpha)
        else:
            image.save(self._file(picture_id, False) + ".tmp", "PNG", pnginfo=extra)
            thumb = image.copy()
        thumb.thumbnail((THUMB_SIDE, THUMB_SIDE), Image.LANCZOS)
        thumb.save(self._file(picture_id, True) + ".tmp", "JPEG", quality=88)
        for small in (True, False):
            os.replace(self._file(picture_id, small) + ".tmp", self._file(picture_id, small))

    # ------------------------------------------------------------ pictures shown early

    def keep_early(self, picture_id, state):
        # type: (str, bytes) -> None
        """Mark a sheet picture as shown half-way through its steps, with what the host needs to
        carry it on (bytes of its own making)."""
        with self._lock:
            record = self._live(picture_id)
            if record is None:
                return
            temp = self._early_file(picture_id) + ".tmp"
            with io.open(temp, "wb") as handle:
                handle.write(state)
            os.replace(temp, self._early_file(picture_id))
            record["early"] = True
            self._touch(picture_id)
            self._save()

    def early(self):
        # type: () -> List[str]
        """The pictures still shown as they were half-way, oldest first."""
        with self._lock:
            return [record["id"] for record in self._records.values() if record.get("early") and not record.get("gone")]

    def early_state(self, picture_id):
        # type: (str) -> Optional[bytes]
        """What the host keeps to carry a picture on, or None: not shown early, or the file lost. One that is
        there and cannot be read now is an error, not a loss: asked for again for up to 2 seconds."""
        with self._lock:
            record = self._live(picture_id)
            if record is None or not record.get("early"):
                return None
        end = time.monotonic() + 2.0
        while True:
            try:
                with io.open(self._early_file(picture_id), "rb") as handle:
                    return handle.read()
            except FileNotFoundError:
                return None
            except OSError as error:
                if time.monotonic() > end:
                    raise RuntimeError("What this half-way picture needs to go on cannot be read now (%s). It is kept: try again." % (error.strerror or error))
            time.sleep(0.05)

    def carried_on(self, picture_id, image=None):
        # type: (str, Optional[Image.Image]) -> Optional[Dict[str, Any]]
        """The picture made whole: its files are now `image`, and it is no longer early. Without
        an image it only stops being early (its state was lost: it stays as it looked)."""
        took = self.clock()
        if self.keeper is not None and image is not None:
            return self._kept("/worker/pictures/carried", image, {"id": picture_id, "took": took})
        with self._lock:
            record = self._live(picture_id)
            if record is None:
                return None
            before = [(self._file(picture_id, small), self._bytes(self._file(picture_id, small))) for small in (False, True)] if image is not None else []
            try:
                if image is not None:
                    image = self._write(picture_id, image, record["params"])
                    record["width"], record["height"] = image.width, image.height
                    if took:
                        record["took"] = round((record.get("took") or 0) + took, 1)
                record.pop("early", None)
                self._touch(picture_id)
                self._save()
            except BaseException:
                # Half-way still, by its record: so are its files, and it can be carried on again.
                for path, data in before:
                    self._put_back(path, data)
                raise
        try:
            os.remove(self._early_file(picture_id))
        except OSError:
            pass
        return dict(record)

    @staticmethod
    def _bytes(path):
        # type: (str) -> Optional[bytes]
        try:
            with io.open(path, "rb") as handle:
                return handle.read()
        except OSError:
            return None

    @staticmethod
    def _put_back(path, data):
        # type: (str, Optional[bytes]) -> None
        try:
            if data is not None and Library._bytes(path) != data:
                with io.open(path + ".tmp", "wb") as handle:
                    handle.write(data)
                os.replace(path + ".tmp", path)
        except OSError as error:
            print("%s could not be put back: %s" % (path, error), flush=True)

    def _checked_from(self, made_from, parent):
        # type: (Optional[str], str) -> str
        """made_from when it is the draft `parent` or a live final of it, else ""; the caller
        holds the lock."""
        found = self._live(str(made_from or ""))
        if not found or not parent:
            return ""
        if found["id"] == parent and found.get("kind", "draft") == "draft":
            return parent
        if found.get("kind") == "final" and found.get("parent") == parent:
            return found["id"]
        return ""

    def versions(self, picture_id):
        # type: (str) -> Optional[Tuple[str, List[Dict[str, Any]]]]
        """(the draft, its versions in the order they were made) of a draft or of any of its
        versions: the draft first, then each live final; variants not chosen are left out. Each
        says what made it ("made", "tool", "look") and in "from" the version it was made from.
        One put on top again ("again") says what it was made by then.
        A record that names none, or names one taken back since, gets the adjusted version's
        own source when that is there, else the newest version made before it. None for an
        id that is not in the library."""
        with self._lock:
            record = self._live(picture_id)
            if record is None or record.get("kind") == "variant":
                return None
            draft_id = picture_id if record.get("kind", "draft") == "draft" else str(record.get("parent") or "")
            draft = self._live(draft_id)
            if draft is None:
                return None
            records = [dict(draft)] + [dict(other) for other in self._records.values()
                                       if other.get("kind") == "final" and other.get("parent") == draft_id and not other.get("gone")]
        place = dict((entry["id"], index) for index, entry in enumerate(records))
        listed = []  # type: List[Dict[str, Any]]
        for index, entry in enumerate(records):
            params = entry.get("params") or {}
            made, tool, look, source = "draft", "", "", ""
            if index:
                graded = params.get("adjust") if isinstance(params.get("adjust"), dict) else {}
                named = str(entry.get("from") or "")
                if not (named in place and place[named] < index):
                    named = str(graded.get("from") or "")
                    if not (named in place and place[named] < index):
                        named = records[index - 1]["id"]
                source = named
            was = restored(entry)
            if was is not None:
                # An older version put on top again: what it was made by then.
                made = was.get("made") if was.get("made") in ("finished", "fixed", "adjusted", "lettered") else "draft"
                tool, look = str(was.get("tool") or ""), str(was.get("look") or "")
                finish = params.get("finish") if isinstance(params.get("finish"), dict) else {}
            elif index:
                fixed = params.get("fixed")
                marks = own_marks(params, records[place[source]].get("params") or {})
                if marks:
                    made, tool = "fixed", marks[-1]
                elif fixed == LETTERED:
                    made = "lettered"
                elif fixed == ADJUSTED:
                    made, look = "adjusted", str(graded.get("look") or "")
                elif fixed:
                    made, tool = "fixed", str(fixed)
                else:
                    finish = params.get("finish") if isinstance(params.get("finish"), dict) else {}
                    made, tool = "finished", "enlarge" if finish.get("enlarge_only") else ""
            version = {"id": entry["id"], "kind": "draft" if not index else "final", "made": made, "tool": tool,
                       "look": look, "width": entry.get("width"), "height": entry.get("height"), "from": source}
            if made == "finished":
                # How it was finished, for the large view's line: in tiles, or why not.
                version["finish"] = dict(finish)
            if entry.get("took"):
                version["took"] = entry["took"]
            if was is not None:
                version["again"] = True
            listed.append(version)
        return draft_id, listed

    def records(self):
        # type: () -> List[Dict[str, Any]]
        """Every record, in the order of making, also those thrown away ("gone"): Statistics
        counts them."""
        with self._lock:
            return [dict(record) for record in self._records.values()]

    def made_with(self, source, name, limit=24):
        # type: (str, str, int) -> List[Dict[str, Any]]
        """The pictures made with a card, (source, name) both: picked first, then the newest;
        pictures still there only, drafts and finished ones. Each {id, picked, cards, at}."""
        found = []
        with self._lock:
            for record in self._records.values():
                if record.get("gone") or record.get("kind", "draft") not in ("draft", "final"):
                    continue
                cards = [card for card in (record.get("params") or {}).get("cards") or [] if isinstance(card, dict)]
                if any(card.get("source") == source and card.get("name") == name for card in cards):
                    found.append({"id": record["id"], "picked": chosen(record),
                                  "cards": [{"source": card.get("source", ""), "name": card.get("name", "")} for card in cards],
                                  "at": record.get("created", 0)})
        found.sort(key=lambda one: (not one["picked"], -one["at"]))
        return found[:max(0, int(limit))]

    def finished_as(self, picture_id, draft):
        # type: (str, str) -> Optional[Dict[str, Any]]
        """The record a version has its way of finishing from: its own, else that of the version it
        was made from, and so on down. None where the picture itself was put on top again; for the
        picture itself, the last one it has (final_of)."""
        with self._lock:
            at = picture_id
            for _ in range(200):
                if at == draft and at != picture_id:
                    return None
                record = self._records.get(at) if at != draft else None
                if record is None:
                    break
                if "finish" in (record.get("params") or {}):
                    return dict(record)
                if (record.get("restored") or {}).get("made") == "draft":
                    return None
                at = str(record.get("from") or "")
        return self.final_of(draft)

    def final_of(self, picture_id):
        # type: (str) -> Optional[Dict[str, Any]]
        """The record of what was finished from a picture last by the model (enlarged and gone
        over), or None: how it was finished is in its params["finish"]."""
        with self._lock:
            found = None
            for record in self._records.values():
                if record.get("kind") == "final" and record.get("parent") == picture_id and not record.get("gone") and "finish" in record["params"]:
                    found = record
            return dict(found) if found else None

    def get(self, picture_id):
        # type: (str) -> Optional[Dict[str, Any]]
        with self._lock:
            record = self._live(picture_id)
            return dict(record) if record else None

    def path(self, picture_id, thumb=False):
        # type: (str, bool) -> Optional[str]
        """The file of a picture, or None for an id that is not in the library. The id is looked
        up, never joined into a path as it came."""
        with self._lock:
            if self._live(picture_id) is None:
                return None
        return self._file(picture_id, thumb)

    def mark(self, picture_id, changes):
        # type: (str, Dict[str, Any]) -> Optional[Dict[str, Any]]
        """Pick or reject a picture, or move it to a station. A picked picture is not rejected
        and the other way round."""
        with self._lock:
            record = self._live(picture_id)
            if record is None:
                return None
            # Taken off the tray, not rejected. It counts for the clearing alone: a pick by mistake is no choice for Statistics.
            if record.get("picked") and changes.get("picked") is False:
                record["held"] = True
            for key, kind in MARKS.items():
                if key in changes and isinstance(changes[key], kind):
                    if key == "station" and changes[key] not in STATIONS:
                        continue
                    record[key] = changes[key]
            if changes.get("picked") is True:
                record["rejected"] = False
            if changes.get("rejected") is True:
                record["picked"] = False
                record.pop("chosen", None)  # the user's own word stands over what Hires fix kept
                record.pop("held", None)
            self._touch(picture_id)
            self._save()
            return dict(record)

    def finished(self, picture_id):
        # type: (str) -> None
        """Hires fix of a picture is done: it goes on to the next station, and stays in the tray until
        the user takes it off. That it was chosen is kept beyond that, for the statistics and the library."""
        with self._lock:
            record = self._live(picture_id)
            if record is None:
                return
            if record.get("picked"):
                record["chosen"] = True
            record["station"] = "fix"
            self._touch(picture_id)
            self._save()

    def sheets(self, limit=None, medium="picture"):
        # type: (Optional[int], str) -> List[Dict[str, Any]]
        """The latest sheets of one medium ("picture", "film", "sound"), newest first (without a limit: of pictures
        KEEP_SHEETS, as the Library finds the older ones; of the others, which have no other list, all), each with
        its pictures in the order they were made, in "deletes" which and in "deletable" how many of them the pruning
        would throw away once the sheet is no longer among the newest KEEP_SHEETS
        (_survives(), as the pruning itself). Plots and comparisons ("trial") are ranked apart, as
        the pruning does; "gone" has the places of theirs that were deleted. A film or a sound has "finished": the id of
        its newest finished version ("" for none); a picture has it in "final", and in "last"
        what made it, as in tray(). Sheets of pictures brought in from outside ("taken") are counted
        apart, as many of them at most, and nothing of them is thrown away."""
        with self._lock:
            records = [dict(record) for record in self._records.values()
                       if record.get("kind", "draft") == "draft" and not record.get("gone") and not watched(record) and medium_of(record) == medium]
            parents, since = self._parents(), restored_at(self.folder)
            lost = {}  # type: Dict[str, List[List[int]]]
            for record in self._records.values():
                if record.get("kind", "draft") == "draft" and record.get("gone") and trial(record):
                    lost.setdefault(record["sheet"], []).append(place_of(record))
            finished = {}  # type: Dict[str, Dict[str, Any]]
            for record in self._records.values():
                if record.get("kind") == "final" and medium_of(record) == medium and record.get("parent") and not record.get("gone"):
                    finished[record["parent"]] = record
            for record in records:
                newest = finished.get(record["id"])
                if medium == "picture":
                    record["final"], record["last"] = (newest["id"], made_by(newest, self._live(str(newest.get("from") or "")))) if newest else ("", "")
                else:
                    record["finished"] = newest["id"] if newest else ""
        if limit is None:
            limit = KEEP_SHEETS if medium == "picture" else len(records)
        pinned = pinned_sheet(self.folder)
        ranked = newest_first(records)
        # The pinned one stands after them where it is older than they are.
        latest, ranks = [], {"": 0, "taken": 0, "trial": 0}
        for sheet, pictures in ranked:
            of = "taken" if all(taken(picture) for picture in pictures) else "trial" if trial(pictures[0]) else ""
            ranks[of] += 1
            if ranks[of] <= max(1, int(limit)) or (pinned and sheet == pinned):
                latest.append((sheet, pictures, of))
        held = lambda sheet: bool(pinned) and sheet == pinned  # nothing of it is thrown away
        found = []
        for sheet, pictures, of in latest:
            deletes = [picture["id"] for picture in pictures if not (medium != "picture" or held(sheet) or taken(picture) or self._survives(picture, parents, since))]
            found.append({"id": sheet, "created": pictures[0]["created"], "pictures": pictures, "deletable": len(deletes), "deletes": deletes})
            if of:
                found[-1][of] = True
            if of == "trial" and lost.get(sheet):
                found[-1]["gone"] = lost[sheet]
        return found

    def cleared(self, picture_id):
        # type: (str) -> bool
        """Whether a picture was thrown away by the pruning (its record is there, marked gone)."""
        with self._lock:
            record = self._records.get(picture_id)
            return bool(record and record.get("gone"))

    def gone_count(self):
        # type: () -> int
        """How many drafts the pruning has thrown away so far."""
        with self._lock:
            return sum(1 for record in self._records.values() if record.get("gone"))

    def tray(self):
        # type: () -> List[Dict[str, Any]]
        """The picked pictures, in the order they were made. Each says in "final" which picture
        was finished from it last, or "" for none yet, in "last" what was done to make that one
        ("finished", "fixed" or "lettered"; "" for none yet), in "clean" the newest version
        with no lettering on it, the picture itself when there is none: what is lettered anew,
        and in "reached" what was done to make that clean version ("draft" for the picture
        itself): how far along the path a lettered picture had come before its lettering.
        "relettering" is true when the picture has a lettered version older than its newest
        one, and that newest one is not lettered: its lettering is still to be put back.
        "adjusted", when Adjust made that clean version, is {"from", "stack"}: the version it
        was graded from ("" when that one is gone) and the grade. "words" is the prompt of the
        newest version when it is not the picture's own: img2img drew it with others."""
        with self._lock:
            finals = {}  # type: Dict[str, str]
            lasts = {}   # type: Dict[str, str]
            words = {}   # type: Dict[str, str]
            cleans = {}  # type: Dict[str, str]
            reached = {}  # type: Dict[str, str]
            lettered = set()  # type: set
            graded = {}  # type: Dict[str, Any]
            for record in self._records.values():
                if record.get("kind") == "final" and record.get("parent") and not record.get("gone"):
                    finals[record["parent"]] = record["id"]  # the index is in the order of making: the last one wins
                    fixed = record["params"].get("fixed")
                    # A repainted, redrawn or extended picture carries the marks of the version it
                    # was made from, so its own mark is looked at first: all three are tools of Fix.
                    lasts[record["parent"]] = made_by(record, self._live(str(record.get("from") or "")))
                    words[record["parent"]] = str(record["params"].get("prompt") or "")
                    # An older lettered version put on top again: what it was lettered from is what is lettered anew.
                    under = self._live(str(record.get("from") or "")) if fixed == LETTERED and restored(record) else None
                    if fixed == LETTERED:
                        lettered.add(record["parent"])
                    clean = under if fixed == LETTERED else record
                    if clean is not None:
                        itself = clean.get("kind", "draft") == "draft"
                        cleans[record["parent"]] = clean["id"]
                        reached[record["parent"]] = "draft" if itself else made_by(clean, self._live(str(clean.get("from") or "")))
                        made = None if itself else graded_of(clean)
                        if made is not None:
                            source = str(made.get("from") or "")
                            graded[record["parent"]] = {"from": source if self._live(source) else "", "stack": made.get("stack")}
                        else:
                            graded.pop(record["parent"], None)
            return [dict(record, final=finals.get(record["id"], ""), last=lasts.get(record["id"], ""),
                         clean=cleans.get(record["id"], record["id"]), reached=reached.get(record["id"], "draft"),
                         relettering=record["id"] in lettered and lasts.get(record["id"]) != "lettered",
                         **dict({"adjusted": graded[record["id"]]} if record["id"] in graded else {},
                                **({"words": words[record["id"]]} if words.get(record["id"], own_prompt(record)) != own_prompt(record) else {})))
                    for record in self._records.values()
                    if record["picked"] and record.get("kind", "draft") == "draft" and medium_of(record) == "picture"]

    def latest(self, picture_id):
        # type: (str) -> Optional[str]
        """The newest version of a picture of a sheet: what was finished or fixed from it last,
        or the picture itself. None for an id that is not a picture of a sheet."""
        with self._lock:
            record = self._live(picture_id)
            if record is None or record.get("kind", "draft") != "draft":
                return None
            newest = picture_id
            for other in self._records.values():
                if other.get("kind") == "final" and other.get("parent") == picture_id and not other.get("gone"):
                    newest = other["id"]
            return newest

    def promote(self, variant_id, parent):
        # type: (str, str) -> Optional[Dict[str, Any]]
        """A variant chosen: it becomes the newest final of its parent. The other variants of
        that parent are thrown away. None when it is not a variant of that parent."""
        with self._lock:
            record = self._live(variant_id)
            if record is None or record.get("kind") != "variant" or record.get("parent") != parent:
                return None
            record["kind"] = "final"
            self._records.move_to_end(variant_id)  # the newest final is the last one in the order
            self._touch(variant_id, last=True)
            self._drop([other["id"] for other in self._records.values()
                        if other.get("kind") == "variant" and other.get("parent") == parent])
            return dict(record)

    def take_back(self, version_id, parent):
        # type: (str, str) -> bool
        """Delete a version of a picture while it is still its newest one; says whether it did."""
        with self._lock:
            record = self._live(version_id)
            if record is None or record.get("kind") != "final" or record.get("parent") != parent:
                return False
            newest = None
            for other in self._records.values():
                if other.get("kind") == "final" and other.get("parent") == parent and not other.get("gone"):
                    newest = other["id"]
            if newest != version_id:
                return False
            self._drop([version_id])
            return True

    def variants_of(self, parent):
        # type: (str) -> List[str]
        """The ids of a picture's variants that were not chosen."""
        with self._lock:
            return [record["id"] for record in self._records.values() if record.get("kind") == "variant" and record.get("parent") == parent and not record.get("gone")]

    def drop_variants(self, parent, ids):
        # type: (str, Iterable[str]) -> int
        """Throw away these variants of a picture; one chosen meanwhile, or gone, is passed over. Says
        how many."""
        with self._lock:
            ids = [one for one in ids if (self._records.get(one) or {}).get("kind") == "variant" and self._records[one].get("parent") == parent]
            if ids:
                self._drop(ids)
            return len(ids)

    def _drop(self, ids):
        """Save, with these records and their files out of the library; the caller holds the lock."""
        for picture_id in ids:
            self._leave(self._records[picture_id], True)
        self._save()
        self._clear(ids)

    def alpha(self, picture_id):
        # type: (str) -> Optional[Image.Image]
        """The alpha channel of a picture made with a transparent background, or None."""
        path = self.path(picture_id)
        if path is None or not os.path.isfile(path):
            return None
        with Image.open(path) as image:
            return image.getchannel("A").copy() if image.mode in ("RGBA", "LA") else None

    def open(self, picture_id):
        # type: (str) -> Optional[Image.Image]
        """The picture itself, in full, or None."""
        path = self.path(picture_id)
        if path is None or not os.path.isfile(path):
            return None
        with Image.open(path) as image:
            return image.convert("RGB")


def chosen(record):
    # type: (Dict[str, Any]) -> bool
    """Whether the user chose it: it is picked, or was until its own Hires fix (Library.finished())."""
    return bool(record.get("picked") or record.get("chosen"))


def own_prompt(record):
    # type: (Dict[str, Any]) -> str
    return str(record["params"].get("prompt") or "")


def graded_of(record):
    # type: (Dict[str, Any]) -> Optional[Dict[str, Any]]
    """What Adjust made a version with, or None for one of anything else."""
    made = record["params"].get("adjust")
    return made if record["params"].get("fixed") == ADJUSTED and isinstance(made, dict) else None


def restored(record):
    # type: (Dict[str, Any]) -> Optional[Dict[str, Any]]
    """What an older version was made by, when this record is that version put on top again (make_current of the
    app's library.rs), else None."""
    was = record.get("restored")
    return was if isinstance(was, dict) else None


def own_marks(params, before):
    # type: (Dict[str, Any], Optional[Dict[str, Any]]) -> List[str]
    """The marks of the tools of Fix that are a version's own: one carries those of the version it was made from,
    whose params are `before` (None when that is not known). Nothing for one made by another tool since, which
    its "fixed" names."""
    marks = [mark for mark in ("repaint", "redraw", "instruct", "extend", "addon_tool") if mark in params]
    own = [mark for mark in marks if (before or {}).get(mark) != params.get(mark)]
    return own or ([] if params.get("fixed") and before is not None else marks)


def made_by(record, before=None):
    # type: (Dict[str, Any], Optional[Dict[str, Any]]) -> str
    """What a version was made by last: "fixed", "lettered" or "finished" (Hires fix); "draft" for the picture
    itself put on top again. `before`: the version it was made from."""
    if (restored(record) or {}).get("made") == "draft":
        return "draft"
    params = record["params"]
    fixed = params.get("fixed")
    return "fixed" if own_marks(params, before["params"] if before else None) else "lettered" if fixed == LETTERED else "fixed" if fixed else "finished"


def survives_pruning(record, parents):
    # type: (Dict[str, Any], Any) -> bool
    """Whether a draft stays whole when its sheet is pruned: it is picked or was until it was taken off the tray, or something was
    finished, fixed, offered or a film or a 3D model made from it (its id is among `parents`,
    Library._parents()). What is lettered on it is Library._survives()'s to look for."""
    return bool(record.get("picked") or record.get("held")) or record["id"] in parents


def taken_by(record):
    # type: (Dict[str, Any]) -> List[str]
    """The pictures, films and sounds a film or a 3D model still there was made with."""
    if record.get("gone") or medium_of(record) not in ("film", "mesh") or record.get("kind", "draft") != "draft":
        return []
    params = record.get("params") or {}
    return [params[key] for key in ("after", "voice", "voice2", "motion_from", "reference", "first", "last", "image", "left", "back", "right") if isinstance(params.get(key), str)]


def taken(record):
    # type: (Dict[str, Any]) -> bool
    """Whether this picture was brought in from outside: it takes no place among the sheets made here
    and is never thrown away by itself."""
    return "imported" in (record.get("params") or {})


def trial(record):
    # type: (Dict[str, Any]) -> bool
    """Whether this picture is of an X/Y/Z plot or a comparison of Merge: they are kept apart from the
    batches of Generate, as many of them."""
    params = record.get("params") or {}
    return bool(params.get("matrix") or params.get("compare"))


def place_of(record):
    # type: (Dict[str, Any]) -> List[int]
    """Where on its plot, or in its row of a comparison, a picture stands: [x, y, z]."""
    params = record.get("params") or {}
    matrix, compare = params.get("matrix"), params.get("compare")
    given = [matrix.get(key) for key in ("x", "y", "z")] if isinstance(matrix, dict) and matrix else [compare.get("at"), 0, 0] if isinstance(compare, dict) else []
    return [at if isinstance(at, int) and not isinstance(at, bool) else 0 for at in (given + [0, 0, 0])[:3]]


def watched(record):
    # type: (Dict[str, Any]) -> bool
    """Whether the watched folder brought this picture in."""
    return bool((record.get("params") or {}).get(WATCHED))


def newest_first(drafts):
    # type: (List[Dict[str, Any]]) -> List[Tuple[str, List[Dict[str, Any]]]]
    """The drafts by sheet, the newest sheet first, each with its pictures in the order of making.
    A sheet is as new as its first picture; of two sheets begun at the same moment the one put
    into the index later is the newer. Pick shows and the library keeps by this one order."""
    grouped = OrderedDict()  # type: OrderedDict
    for record in drafts:
        grouped.setdefault(record["sheet"], []).append(record)
    ranked = sorted(enumerate(grouped.items()), key=lambda item: (-item[1][1][0]["created"], -item[0]))
    return [entry for _place, entry in ranked]


def clean_strokes(given, width, height):
    # type: (Any, int, int) -> List[Dict[str, Any]]
    """Brush strokes from the page, usable: [{"points": [[x, y], ...], "width": w}] in the
    pixels of a picture of that size. Anything malformed is left out."""
    strokes = []
    longest = float(max(width, height))
    for stroke in given if isinstance(given, list) else []:
        if not isinstance(stroke, dict) or not isinstance(stroke.get("points"), list):
            continue
        points = [[float(p[0]), float(p[1])] for p in stroke["points"][:MAX_POINTS]
                  if isinstance(p, (list, tuple)) and len(p) == 2
                  and all(isinstance(v, (int, float)) and not isinstance(v, bool) and v == v for v in p)
                  and -longest <= p[0] <= 2 * longest and -longest <= p[1] <= 2 * longest]
        wide = stroke.get("width")
        if not points or isinstance(wide, bool) or not isinstance(wide, (int, float)) or wide != wide:
            continue
        strokes.append({"points": points, "width": max(2.0, min(longest, float(wide)))})
        if len(strokes) >= MAX_STROKES:
            break
    return strokes


def stroke_mask(size, strokes):
    # type: (Tuple[int, int], List[Dict[str, Any]]) -> Image.Image
    """The mask the strokes paint, white where they went, with round ends and joints."""
    mask = Image.new("L", size, 0)
    pen = ImageDraw.Draw(mask)
    for stroke in strokes:
        points = [(x, y) for x, y in stroke["points"]]
        wide = stroke["width"]
        if len(points) > 1:
            pen.line(points, fill=255, width=int(round(wide)))
        for x, y in points:
            pen.ellipse((x - wide / 2.0, y - wide / 2.0, x + wide / 2.0, y + wide / 2.0), fill=255)
    return mask


# A key is begun where a run of its letters begins, not at each of them: a run without a colon took the square of its length.
PARAM = re.compile(r'(?<![\w \-/])[ \-/]*(\w[\w \-/]*):\s*("(?:\\.|[^\\"])*"|[^,]*)(?:,|$)')
READ = {"Steps": ("steps", int), "Sampler": ("sampler", str), "Schedule type": ("scheduler", str),
        "CFG scale": ("cfg", float), "Distilled CFG Scale": ("guidance", float), "Seed": ("seed", int), "Model": ("model", str), "Clip skip": ("clipSkip", int),
        "VAE": ("vae", str)}


def unquoted(value):
    # type: (str) -> str
    """A value of the A1111 line as written: one in quotes ("a: 1, b: 2") without them and with
    its escapes read."""
    value = value.strip()
    if len(value) > 1 and value[0] == '"' and value[-1] == '"':
        try:
            read = json.loads(value)
            if isinstance(read, str):
                return read
        except ValueError:
            pass
        return value[1:-1]
    return value


KEY = re.compile(r"(?:^|,)\s*(\w[\w \-/]*):")


def _is_settings(line):
    # type: (str) -> bool
    """Whether a line is the A1111 family's settings: from "Steps" on, or in another order, which that family takes
    from three keys on. Weights read as keys there too, "(red hat:1.2), (sky:1.1)": two of them must be known ones."""
    if re.match(r"^\s*Steps: \d", line):
        return True
    names = KEY.findall(line)
    return not line.startswith("Negative prompt:") and len(names) >= 3 and sum(name in READ or name in ("Size", "Model hash", "Version") for name in names) >= 2


def is_parameters(text):
    # type: (str) -> bool
    """Whether a text is of the A1111 family: with its settings or its negative prompt."""
    lines = (text or "").replace("\r", "").strip().split("\n")
    return any(line.startswith("Negative prompt:") for line in lines) or _is_settings(lines[-1])


def read_parameters(text, other=None):
    # type: (str, Optional[List[Dict[str, str]]]) -> Dict[str, Any]
    """What a PNG of the A1111 family says of how it was made, as far as NyxDiffusion uses it:
    prompt, negative, steps, sampler, scheduler, cfg, seed, width, height, model. A text that
    is not of that form gives the whole of it as the prompt. With `other`, every other key of
    the last line is added to it in order, {"key", "value"}, a quoted value without its quotes."""
    lines = (text or "").replace("\r", "").strip().split("\n")
    found = {}  # type: Dict[str, Any]
    if lines and _is_settings(lines[-1]):
        for name, value in PARAM.findall(lines.pop()):
            value = unquoted(value)
            if name == "Size" and re.match(r"^\d+x\d+$", value):
                found["width"], found["height"] = (int(part) for part in value.split("x"))
            elif name in READ:
                key, kind = READ[name]
                try:
                    found[key] = kind(value)
                except ValueError:
                    pass
                if key == "seed" and found.get(key, 0) > seeds.MOST:
                    del found[key]  # no seed at all: another would be another picture
            elif other is not None and name.strip():
                other.append({"key": name.strip(), "value": value})
    prompt, negative, target = [], [], None
    for line in lines:
        if line.startswith("Negative prompt:"):
            target = negative
            line = line[len("Negative prompt:"):].lstrip()
        (prompt if target is None else target).append(line)
    found["prompt"] = "\n".join(prompt).strip()
    found["negative"] = "\n".join(negative).strip()
    return found


def second_pass(params):
    # type: (Dict[str, Any]) -> Optional[Dict[str, Any]]
    """The Hires fix a picture has had, or None: one that was only enlarged had no pass of the model."""
    how = params.get("finish")
    return how if isinstance(how, dict) and how.get("scale") and how.get("denoise") is not None and not how.get("enlarge_only") else None


def _finish_words(params):
    # type: (Dict[str, Any]) -> List[Tuple[str, Any]]
    """Hires fix, or the enlarging alone, in the words of the A1111 family (its Extras tab for the second)."""
    how = params.get("finish")
    if not isinstance(how, dict) or not how.get("scale"):
        return []
    upscaler = re.sub(r"\.(safetensors|pth|pt|bin)$", "", str(how.get("upscaler") or "Lanczos").replace("\\", "/").split("/")[-1], flags=re.I)
    if re.search('[,:"]', upscaler):
        upscaler = json.dumps(upscaler, ensure_ascii=False)
    if how.get("enlarge_only"):
        return [("Postprocess upscale by", "%g" % how["scale"]), ("Postprocess upscaler", upscaler)]
    if second_pass(params) is None:
        return []
    # That family runs every one of its Hires steps: those that were run are told, not the share they were.
    steps, denoise = how.get("hires_steps") or None, float(how["denoise"])
    if steps is None and params.get("steps"):
        own = max(1, int(params["steps"]))
        steps = own if denoise >= 1.0 else max(1, int(round(own * denoise)))
    return [("Denoising strength", "%g" % denoise), ("Hires upscale", "%g" % how["scale"]), ("Hires steps", steps), ("Hires upscaler", upscaler)]


def describe(params, size):
    """The generation parameters as the A1111 family writes them into a PNG: after Hires fix the size is that of
    the first pass, and the enlarging is told beside it."""
    finish = _finish_words(params)
    if finish and params.get("width") and params.get("height"):
        size = (params["width"], params["height"])
    parts = [("Steps", params.get("steps")), ("Sampler", params.get("sampler")), ("Schedule type", None if params.get("ownSchedule") else params.get("scheduler")),
             ("CFG scale", params.get("cfg")), ("Distilled CFG Scale", params.get("guidance") or None), ("Seed", params.get("seed")), ("Size", "%dx%d" % tuple(size)),
             ("Model", params.get("model")),
             # Made on a merge that was not saved: the model is its first checkpoint alone.
             ("Merge", json.dumps(merging.short(params["merge"]), ensure_ascii=False) if params.get("merge") else None),
             ("Clip skip", params.get("clipSkip") or None), ("VAE", params.get("vae") or None)] + finish + [
             # Another checkpoint than the picture's own, taken for a repair alone.
             ("Inpaint checkpoint", (params.get("repaint") or {}).get("model")),
             ("Anatomy checkpoint", (params.get("repair") or {}).get("model")),
             ("Variation seed", params.get("subseed") if params.get("variation") else None),
             ("Variation seed strength", params.get("variation") or None),
             # "More like" a picture with variations: those come first. A1111 has no field for them.
             ("Variations before", "; ".join("%s at %s" % (seed, share) for share, seed in params.get("starts") or []) or None)]
    noise = (params.get("sampling") or {}).get("a1111noise") if isinstance(params.get("sampling"), dict) else None
    if isinstance(noise, dict):
        parts += [("ENSD", noise.get("ensd") or None), ("RNG", noise.get("source"))]
    line = ", ".join("%s: %s" % (name, value) for name, value in parts if value not in (None, ""))
    text = str(params.get("prompt") or "")
    if params.get("negative"):
        text += "\nNegative prompt: %s" % params["negative"]
    return "%s\n%s" % (text, line)
