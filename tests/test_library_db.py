"""The library's database (nyxdiffusion/library.py, library.sql): what is kept across a restart,
what a change writes, the move from index.json, a damaged database, the daily copies, two
programs on one library. The corners: odd text, records broken or doubled, files gone."""
import contextlib
import datetime
import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import library as library_module  # noqa: E402
from nyxdiffusion.library import KEEP_BACKUPS, KEEP_SHEETS, Library  # noqa: E402
from keeping import keeps_the_newest  # noqa: E402


def picture(colour=(90, 90, 90)):
    return Image.new("RGB", (24, 32), colour)


class Base(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-db-")
        keeps_the_newest(self.folder)
        self.opened = []

    def tearDown(self):
        for library in self.opened:
            try:
                library.close()
            except Exception:  # a test may have broken it on purpose
                pass
        shutil.rmtree(self.folder, ignore_errors=True)

    def open(self):
        library = Library(self.folder)
        self.opened.append(library)
        return library

    def rows(self):
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        try:
            return db.execute("SELECT id, seq, sheet, kind, parent, medium, picked, rejected, station, gone, body FROM records ORDER BY seq").fetchall()
        finally:
            db.close()

    def ids(self, library):
        return [record["id"] for record in library.records()]


class KeptAcrossRestartTest(Base):
    def test_every_field_and_the_order_come_back(self):
        one = self.open()
        params = {"prompt": "кот в шляпе, \"кавычки\", 🐈, \\back\\slash, \u0000nul, \u2028line", "seed": 2 ** 53,
                  "cfg": 5.5, "cards": [{"source": "a.csv", "name": "Ink"}], "nested": {"list": [1, None, True]}}
        made = [one.add(picture(), params, "s1")["id"] for _ in range(3)]
        one.mark(made[1], {"picked": True, "station": "fix"})
        again = self.open()
        self.assertEqual(self.ids(again), made)
        record = again.get(made[1])
        self.assertEqual((record["picked"], record["station"]), (True, "fix"))
        self.assertEqual(record["params"], params)

    def test_the_columns_repeat_the_record(self):
        one = self.open()
        draft = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        final = one.add(picture(), {"finish": {}}, "s1", parent=draft, kind="final")["id"]
        one.mark(draft, {"rejected": True})
        rows = dict((row[0], row) for row in self.rows())
        self.assertEqual(rows[draft][2:10], ("s1", "draft", "", "picture", 0, 1, "pick", 0))
        self.assertEqual(rows[final][3:5], ("final", draft))
        for row in rows.values():
            self.assertEqual(json.loads(row[10])["id"], row[0])

    def test_a_chosen_variant_goes_last_and_stays_last(self):
        one = self.open()
        draft = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        variant = one.add(picture(), {"fixed": "anatomy"}, "s1", parent=draft, kind="variant")["id"]
        other = one.add(picture(), {"fixed": "anatomy"}, "s1", parent=draft, kind="variant")["id"]
        later = one.add(picture(), {"prompt": "b"}, "s1")["id"]
        self.assertTrue(one.promote(variant, draft))
        self.assertEqual(self.ids(self.open()), [draft, later, variant])
        self.assertFalse(os.path.exists(one.path(other) or os.path.join(self.folder, "images", other + ".png")))
        self.assertNotIn(other, [row[0] for row in self.rows()])

    def test_drafts_thrown_away_stay_counted_after_a_restart(self):
        one = self.open()
        first = one.add(picture(), {"prompt": "old"}, "sheet-0")["id"]
        for number in range(1, KEEP_SHEETS + 1):
            one.add(picture(), {"prompt": "x"}, "sheet-%d" % number)
        self.assertTrue(one.cleared(first))
        again = self.open()
        self.assertTrue(again.cleared(first))
        self.assertIsNone(again.get(first))
        self.assertEqual(again.gone_count(), 1)
        self.assertFalse(os.path.exists(os.path.join(self.folder, "images", first + ".png")))

    def test_a_version_taken_back_leaves_no_row(self):
        one = self.open()
        draft = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        final = one.add(picture(), {"finish": {}}, "s1", parent=draft, kind="final")["id"]
        self.assertTrue(one.take_back(final, draft))
        self.assertEqual([row[0] for row in self.rows()], [draft])

    def test_a_change_writes_only_its_own_row(self):
        one = self.open()
        made = [one.add(picture(), {"prompt": str(n)}, "s1")["id"] for n in range(20)]
        before = dict((row[0], row) for row in self.rows())
        changes = one._db.total_changes
        one.mark(made[7], {"picked": True})
        self.assertEqual(one._db.total_changes - changes, 2, "its row and the counter of changes")
        after = dict((row[0], row) for row in self.rows())
        self.assertEqual([key for key in made if before[key] != after[key]], [made[7]])

    def test_nothing_changed_writes_nothing(self):
        one = self.open()
        one.add(picture(), {"prompt": "a"}, "s1")
        changes = one._db.total_changes
        one.mark("no-such-id", {"picked": True})
        one.records(), one.sheets(), one.tray()
        self.assertEqual(one._db.total_changes, changes)


class BrokenRecordsTest(Base):
    def test_a_record_whose_picture_went_is_not_shown_and_comes_back_with_it(self):
        """[STORAGE-008] The pictures' folder may only be away (moved, a drive not there, the Recycle
        Bin): what was picked and how it was made must not be forgotten by the next write."""
        one = self.open()
        kept, lost = (one.add(picture(), {"prompt": n}, "s1")["id"] for n in "ab")
        one.close()
        where = os.path.join(self.folder, "images", lost + ".png")
        os.replace(where, os.path.join(self.folder, "away.png"))
        again = self.open()
        self.assertEqual(self.ids(again), [kept])
        again.mark(kept, {"picked": True})
        later = again.add(picture(), {"prompt": "c"}, "s1")["id"]
        self.assertEqual(self.ids(again), [kept, later])
        again.close()
        os.replace(os.path.join(self.folder, "away.png"), where)
        self.assertEqual(self.ids(self.open()), [kept, lost, later])

    def test_a_row_that_is_not_a_record_is_passed_over(self):
        one = self.open()
        good = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        one.close()
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        db.execute("INSERT INTO records (id, seq, body) VALUES ('bad-json', 50, '{not json')")
        db.execute("INSERT INTO records (id, seq, body) VALUES ('a-list', 51, '[1, 2]')")
        db.execute("INSERT INTO records (id, seq, body) VALUES ('other-id', 52, ?)", (json.dumps({"id": good, "gone": True}),))
        db.commit()
        db.close()
        self.assertEqual(self.ids(self.open()), [good])


class OldIndexTest(Base):
    def write_index(self, content, pictures=()):
        os.makedirs(os.path.join(self.folder, "images"), exist_ok=True)
        for name in pictures:
            picture().save(os.path.join(self.folder, "images", name + ".png"))
        with io.open(os.path.join(self.folder, "index.json"), "w", encoding="utf-8") as handle:
            handle.write(content if isinstance(content, str) else json.dumps(content, ensure_ascii=False))

    def record(self, picture_id, **more):
        return dict({"id": picture_id, "sheet": "s1", "created": 1.0, "width": 24, "height": 32, "params": {"prompt": "ё"},
                     "picked": False, "rejected": False, "station": "pick", "kind": "draft", "parent": ""}, **more)

    def test_the_records_move_in_once_in_their_order(self):
        records = [self.record("c", rejected=True, took=1.5, params={"prompt": "ё", "negative": "fog", "seed": 7}),
                   self.record("a", picked=True, station="fix", created=2.5), self.record("b", gone=True)]
        self.write_index({"version": 1, "records": records}, pictures="ca")
        one = self.open()
        self.assertEqual(self.ids(one), ["c", "a", "b"])
        for was in records[:2]:
            now = one.get(was["id"])
            self.assertEqual({key: now.get(key) for key in was}, was, "every field of it")
        self.assertFalse(os.path.exists(os.path.join(self.folder, "index.json")))
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "index.json.bak")))
        self.assertEqual(self.ids(self.open()), ["c", "a", "b"])

    def test_doubles_and_broken_entries_are_left_out(self):
        records = [self.record("a"), self.record("a", picked=True), "text", None, {"no": "id"}, {"id": ""}, self.record("b")]
        self.write_index({"records": records}, pictures="ab")
        one = self.open()
        self.assertEqual(self.ids(one), ["a", "b"])
        self.assertFalse(one.get("a")["picked"], "the first of two with one id is kept")

    def test_a_broken_index_is_left_where_it_is(self):
        for content in ("{not json", "[1, 2, 3]", json.dumps({"records": "nope"})):
            shutil.rmtree(self.folder, ignore_errors=True)
            self.write_index(content)
            one = self.open()
            self.assertEqual(one.records(), [])
            if content.startswith("{not"):
                with io.open(os.path.join(self.folder, "index.json"), encoding="utf-8") as handle:
                    self.assertEqual(handle.read(), content, "kept as it was, to be looked at")
            one.close()
            self.opened.remove(one)

    def test_an_index_beside_a_database_that_has_records_is_not_taken_in(self):
        one = self.open()
        mine = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        one.close()
        self.write_index({"records": [self.record("old")]}, pictures=["old"])
        self.assertEqual(self.ids(self.open()), [mine])
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "index.json")))

    def test_an_empty_index_moves_aside(self):
        self.write_index({"version": 1, "records": []})
        self.assertEqual(self.open().records(), [])
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "index.json.bak")))


class DamageAndCopiesTest(Base):
    def backups(self):
        folder = os.path.join(self.folder, "backups")
        return sorted(os.listdir(folder)) if os.path.isdir(folder) else []

    def test_a_copy_is_made_once_a_day(self):
        self.open().add(picture(), {"prompt": "a"}, "s1")
        self.open()
        today = "library-%s.db" % datetime.date.today().strftime("%Y%m%d")
        self.assertEqual(self.backups(), [today])

    def test_only_the_newest_copies_are_kept_and_strangers_are_left(self):
        folder = os.path.join(self.folder, "backups")
        os.makedirs(folder)
        for day in range(1, 11):
            io.open(os.path.join(folder, "library-202001%02d.db" % day), "wb").close()
        for stranger in ("notes.txt", "library-2020.db", "library-20200101.db.tmp"):
            io.open(os.path.join(folder, stranger), "wb").close()
        self.open()
        copies = [name for name in self.backups() if name.endswith(".db") and len(name) == len("library-20200101.db")]
        self.assertEqual(len(copies), KEEP_BACKUPS)
        self.assertIn("library-%s.db" % datetime.date.today().strftime("%Y%m%d"), copies)
        self.assertNotIn("library-20200104.db", copies)
        for stranger in ("notes.txt", "library-2020.db", "library-20200101.db.tmp"):
            self.assertIn(stranger, self.backups())

    def test_the_library_opens_when_no_copy_can_be_made(self):
        io.open(os.path.join(self.folder, "backups"), "wb").close()  # a file where the folder should be
        self.open().add(picture(), {"prompt": "a"}, "s1")
        self.assertEqual(len(self.open().records()), 1)

    def damage(self):
        with io.open(os.path.join(self.folder, "library.db"), "wb") as handle:
            handle.write(b"this is not a database at all" * 100)

    def test_a_damaged_database_is_put_aside_and_the_newest_copy_taken(self):
        one = self.open()
        kept = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        one.close()
        os.remove(os.path.join(self.folder, "backups", os.listdir(os.path.join(self.folder, "backups"))[0]))
        self.open().close()  # today's copy, with the picture in it
        for end in ("-wal", "-shm"):
            if os.path.exists(os.path.join(self.folder, "library.db" + end)):
                os.remove(os.path.join(self.folder, "library.db" + end))
        self.damage()
        again = self.open()
        self.assertEqual(self.ids(again), [kept])
        aside = [name for name in os.listdir(self.folder) if ".damaged-" in name]
        self.assertTrue(aside, "the damaged file is kept to be looked at")

    def test_a_database_that_cannot_be_opened_now_is_not_taken_for_a_damaged_one(self):
        """[STORAGE-009] No room on the disk, or another program busy in it: the library stays where it is
        and the start fails, instead of going on with a copy of another day or with nothing."""
        one = self.open()
        kept = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        one.close()
        whole = library_module.sqlite3.connect
        for why, code in (("database or disk is full", sqlite3.SQLITE_FULL), ("database is locked", sqlite3.SQLITE_BUSY),
                          ("disk I/O error", sqlite3.SQLITE_IOERR)):
            def refuse(*_args, **_more):
                error = sqlite3.OperationalError(why)
                error.sqlite_errorcode = code
                raise error
            library_module.sqlite3.connect = refuse
            try:
                with self.assertRaises(sqlite3.OperationalError):
                    Library(self.folder)
            finally:
                library_module.sqlite3.connect = whole
            self.assertEqual([name for name in os.listdir(self.folder) if ".damaged-" in name], [], why)
        self.assertEqual(self.ids(self.open()), [kept])

    def test_a_damaged_database_without_copies_starts_empty_and_is_kept(self):
        os.makedirs(self.folder, exist_ok=True)
        self.damage()
        one = self.open()
        self.assertEqual(one.records(), [])
        one.add(picture(), {"prompt": "a"}, "s1")
        self.assertEqual(len(self.open().records()), 1)
        self.assertTrue([name for name in os.listdir(self.folder) if ".damaged-" in name])


class TwoProgramsTest(Base):
    def test_each_sees_the_others_changes_order_and_deletions(self):
        one, two = self.open(), self.open()
        draft = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        variant = two.add(picture(), {"fixed": "x"}, "s1", parent=draft, kind="variant")["id"]
        later = one.add(picture(), {"prompt": "b"}, "s1")["id"]
        two.promote(variant, draft)
        self.assertEqual(self.ids(one), [draft, later, variant])
        one.take_back(variant, draft)
        self.assertEqual(self.ids(two), [draft, later])
        two.mark(later, {"picked": True})
        self.assertEqual([record["id"] for record in one.tray()], [later])

    def test_new_records_of_both_get_their_own_places(self):
        one, two = self.open(), self.open()
        made = []
        for turn in range(6):
            made.append((one if turn % 2 else two).add(picture(), {"prompt": str(turn)}, "s1")["id"])
        seqs = [row[1] for row in self.rows()]
        self.assertEqual(len(seqs), len(set(seqs)))
        self.assertEqual(self.ids(self.open()), made)


    def test_what_was_changed_since_the_page_said_what_goes_stays(self):
        """The drafts the page names as the next to go, and one picked, one made into a version by another program before
        the next batch comes: these stay, the third goes."""
        one, two = self.open(), self.open()
        picked, parent, plain = [one.add(picture(), {}, "s0")["id"] for _ in range(3)]
        for number in range(1, KEEP_SHEETS):
            one.add(picture(), {}, "s%d" % number)
        self.assertEqual(one.sheets(KEEP_SHEETS)[-1]["deletes"], [picked, parent, plain])
        two.mark(picked, {"picked": True})
        two.add(picture(), {}, "s0", parent=parent, kind="final")
        one.add(picture(), {}, "the next")
        self.assertEqual([os.path.isfile(os.path.join(self.folder, "images", one_id + ".png")) for one_id in (picked, parent, plain)], [True, True, False])


class LockTest(Base):
    def test_a_failed_read_does_not_leave_the_lock_held(self):
        import time

        one = self.open()
        one._load = None  # stands for a read that fails
        one._lock._reload = lambda: 1 / 0
        one._lock._stamp = "stale"
        with self.assertRaises(ZeroDivisionError):
            with one._lock:
                pass
        self.assertFalse(os.path.exists(one.index_file + ".lock"))
        started = time.time()
        self.open().add(picture(), {"prompt": "a"}, "s1")
        self.assertLess(time.time() - started, 9, "a lock left held is waited for ten seconds")

    def test_closing_twice_is_harmless(self):
        one = self.open()
        one.close()
        one.close()
        self.assertFalse(os.path.exists(one.index_file + ".lock"))


V1 = """CREATE TABLE records (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, sheet TEXT NOT NULL DEFAULT '', created REAL NOT NULL DEFAULT 0,
kind TEXT NOT NULL DEFAULT 'draft', parent TEXT NOT NULL DEFAULT '', medium TEXT NOT NULL DEFAULT 'picture', picked INTEGER NOT NULL DEFAULT 0,
rejected INTEGER NOT NULL DEFAULT 0, station TEXT NOT NULL DEFAULT 'pick', gone INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL);
CREATE INDEX records_seq ON records (seq);"""


class ChangesTest(Base):
    """Schema 2: what another program changed is read alone (rev), and the words are indexed."""

    def words(self, text):
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        try:
            return sorted(row[0] for row in db.execute(
                "SELECT r.id FROM records_text t JOIN records r ON r.rowid = t.rowid WHERE records_text MATCH ?", ('"%s"' % text,)))
        finally:
            db.close()

    def library_of_version_1(self):
        os.makedirs(os.path.join(self.folder, "images"), exist_ok=True)
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        db.executescript(V1)
        for number, picture_id in enumerate(("aa", "bb")):
            picture().save(os.path.join(self.folder, "images", picture_id + ".png"))
            body = {"id": picture_id, "sheet": "s1", "created": number, "params": {"prompt": "lighthouse %d" % number, "negative": "fog"},
                    "picked": False, "rejected": False, "station": "pick", "kind": "draft", "parent": ""}
            db.execute("INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", (picture_id, number + 1, "s1", number, "draft", "", "picture", 0, 0, "pick", 0, json.dumps(body)))
        db.commit()
        db.close()

    def test_a_library_is_copied_before_it_is_brought_up(self):
        """[LIB-005] The daily copy is made after the change, so there was none from before it."""
        self.library_of_version_1()
        self.open().close()
        backups = os.path.join(self.folder, "backups")
        before = [name for name in os.listdir(backups) if name.startswith("library-before-v2-")]
        self.assertEqual(len(before), 1, os.listdir(backups))
        db = sqlite3.connect(os.path.join(backups, before[0]))
        self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 0)
        self.assertNotIn("rev", [row[1] for row in db.execute("PRAGMA table_info(records)")])
        self.assertEqual(db.execute("SELECT count(*) FROM records").fetchone()[0], 2)
        db.close()
        # It is no daily copy: it is neither thrown away with them nor taken for the newest.
        self.assertNotIn(before[0], [os.path.basename(path) for path in self.open()._backup_files()])

    def test_without_the_copy_a_library_is_not_brought_up(self):
        """[LIB-005]"""
        self.library_of_version_1()
        with io.open(os.path.join(self.folder, "backups"), "w") as handle:
            handle.write("a file where the folder should be")
        with self.assertRaises(OSError):
            self.open()
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        self.assertNotIn("rev", [row[1] for row in db.execute("PRAGMA table_info(records)")])
        db.close()
        os.remove(os.path.join(self.folder, "backups"))
        self.assertEqual(self.ids(self.open()), ["aa", "bb"])

    def test_a_library_from_before_the_index_of_the_bin_gets_it(self):
        """[SPEED-010] One of 0.2.0, of the same schema version: no copy is made for it, and nothing else of it changes."""
        library = self.open()
        library.add(picture(), {"prompt": "fog"}, "s")
        said = lambda: [db.execute(one).fetchall() for one in ("SELECT * FROM records", "SELECT * FROM counter", "PRAGMA user_version", "SELECT words FROM records_text")]
        has = lambda: db.execute("SELECT name FROM sqlite_master WHERE name = 'records_binned'").fetchall()
        library.close()
        with contextlib.closing(sqlite3.connect(os.path.join(self.folder, "library.db"), isolation_level=None)) as db:
            db.execute("DROP INDEX records_binned")
            was = said()
            self.open().close()
            self.assertEqual((said(), has(), db.execute("PRAGMA integrity_check").fetchall()), (was, [("records_binned",)], [("ok",)]))
        self.assertEqual([name for name in os.listdir(os.path.join(self.folder, "backups")) if "before" in name], [])

    def test_a_new_library_makes_no_copy_from_before(self):
        self.open().close()
        self.assertEqual([name for name in os.listdir(os.path.join(self.folder, "backups")) if "before" in name], [])

    def test_a_library_of_a_newer_version_is_left_alone(self):
        """[LIB-006]"""
        self.open().close()
        path = os.path.join(self.folder, "library.db")
        db = sqlite3.connect(path)
        db.executescript("CREATE TABLE of_the_newer (id TEXT); PRAGMA user_version = 3; PRAGMA wal_checkpoint(TRUNCATE);")
        db.close()
        with io.open(path, "rb") as handle:
            was = handle.read()
        with self.assertRaisesRegex(RuntimeError, "newer NyxDiffusion"):
            library_module.Library(self.folder)
        with io.open(path, "rb") as handle:
            self.assertEqual(handle.read(), was)
        self.assertEqual([name for name in os.listdir(self.folder) if "damaged" in name], [])

    def test_a_library_of_version_1_is_brought_up(self):
        self.library_of_version_1()
        one = self.open()
        self.assertEqual(self.ids(one), ["aa", "bb"])
        self.assertEqual(self.words("lighthouse"), ["aa", "bb"])
        self.assertEqual(self.words("fog"), ["aa", "bb"])
        one.mark("aa", {"picked": True})
        self.assertTrue(self.open().get("aa")["picked"])
        version = sqlite3.connect(os.path.join(self.folder, "library.db"))
        self.assertEqual(version.execute("PRAGMA user_version").fetchone()[0], 2)
        version.close()

    def test_the_words_follow_each_record(self):
        one = self.open()
        first = one.add(picture(), {"prompt": "Маяк на скале", "negative": "blurry"}, "s1")["id"]
        second = one.add(picture(), {"prompt": "a lighthouse"}, "s1")["id"]
        self.assertEqual(self.words("маяк"), [first], "case is folded beyond ASCII")
        self.assertEqual(self.words("ghthou"), [second], "any piece of three letters")
        self.assertEqual(self.words("blurry"), [first], "the negative too")
        with one._lock:
            one._records[first]["params"]["prompt"] = "a windmill"
            one._touch(first)
            with one._lock:
                one._save()
        self.assertEqual(self.words("маяк"), [])
        self.assertEqual(self.words("windmill"), [first])
        draft = one.add(picture(), {"prompt": "base"}, "s1")["id"]
        variant = one.add(picture(), {"prompt": "variant only"}, "s1", parent=draft, kind="variant")["id"]
        self.assertEqual(self.words("variant only"), [variant])
        one.drop_variants(draft, one.variants_of(draft))
        self.assertEqual(self.words("variant only"), [])

    def test_a_mark_changes_no_words(self):
        one = self.open()
        made = one.add(picture(), {"prompt": "a lighthouse"}, "s1")["id"]
        one.mark(made, {"picked": True})
        self.assertEqual(self.words("lighthouse"), [made])

    def test_another_programs_change_is_read_alone(self):
        one, two = self.open(), self.open()
        made = [one.add(picture(), {"prompt": str(n)}, "s1")["id"] for n in range(30)]
        two.records()
        read = []
        usable = two._usable
        two._usable = lambda picture_id, body: read.append(picture_id) or usable(picture_id, body)
        one.mark(made[3], {"picked": True})
        self.assertTrue(two.get(made[3])["picked"])
        self.assertEqual(read, [made[3]])
        one.drop_variants("nothing", ["nothing"])  # writes nothing
        two.records()
        self.assertEqual(read, [made[3]])

    def test_another_programs_deletions_and_moves_are_followed(self):
        one, two = self.open(), self.open()
        draft = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        kept, dropped = (one.add(picture(), {"fixed": "x"}, "s1", parent=draft, kind="variant")["id"] for _ in range(2))
        later = one.add(picture(), {"prompt": "b"}, "s1")["id"]
        self.assertEqual(self.ids(two), [draft, kept, dropped, later])
        one.promote(kept, draft)
        self.assertEqual(self.ids(two), [draft, later, kept])
        self.assertIsNone(two.get(dropped))
        one.take_back(kept, draft)
        self.assertEqual(self.ids(two), [draft, later])
        # Two's own write after reading one's: the numbers keep going up, nothing is undone.
        two.mark(later, {"rejected": True})
        self.assertEqual([(record["id"], record["rejected"]) for record in self.open().records()], [(draft, False), (later, True)])

    def test_a_counter_gone_back_reads_everything_again(self):
        one = self.open()
        first = one.add(picture(), {"prompt": "a"}, "s1")["id"]
        one.close()
        copy = os.path.join(self.folder, "earlier.db")
        shutil.copyfile(os.path.join(self.folder, "library.db"), copy)
        two = self.open()
        two.add(picture(), {"prompt": "b"}, "s1")
        three = self.open()
        self.assertEqual(len(three.records()), 2)
        # The database put back as it was (a copy taken in): the counter is lower than three's.
        two.close()
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        old = sqlite3.connect(copy)
        old.backup(db)
        old.close()
        db.close()
        self.assertEqual(self.ids(three), [first])

    def test_a_body_that_is_not_json_has_no_words_and_breaks_nothing(self):
        one = self.open()
        good = one.add(picture(), {"prompt": "a lighthouse"}, "s1")["id"]
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        db.execute("INSERT INTO records (id, seq, body) VALUES ('bad', 99, '{oops')")
        db.execute("UPDATE records SET body = '{still bad' WHERE id = 'bad'")
        db.commit()
        db.close()
        self.assertEqual(self.ids(one), [good])
        self.assertEqual(self.words("lighthouse"), [good])


class SchemaTest(unittest.TestCase):
    def test_the_schema_can_be_run_again(self):
        with io.open(library_module.SCHEMA, encoding="utf-8") as handle:
            script = handle.read()
        db = sqlite3.connect(":memory:")
        db.executescript(script)
        db.executescript(script)
        names = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'records_%'")]
        self.assertEqual(sorted(names), ["records_binned", "records_parent", "records_rev", "records_seq", "records_sheet"])
        db.close()


if __name__ == "__main__":
    unittest.main()
