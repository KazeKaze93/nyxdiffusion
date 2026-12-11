"""The library's database (nyxdiffusion/library.py, library.sql): what is kept across a restart,
what a change writes, the move from index.json, a damaged database, the daily copies, two
programs on one library. The corners: odd text, records broken or doubled, files gone."""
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


def picture(colour=(90, 90, 90)):
    return Image.new("RGB", (24, 32), colour)


class Base(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-db-")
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
        self.assertEqual(one._db.total_changes - changes, 1)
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
    def test_a_record_whose_picture_went_is_dropped_but_one_thrown_away_is_kept(self):
        one = self.open()
        kept, lost = (one.add(picture(), {"prompt": n}, "s1")["id"] for n in "ab")
        one.close()
        os.remove(os.path.join(self.folder, "images", lost + ".png"))
        again = self.open()
        self.assertEqual(self.ids(again), [kept])
        again.mark(kept, {"picked": True})  # the next write takes the lost one out of the database too
        self.assertEqual([row[0] for row in self.rows()], [kept])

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
        records = [self.record("c"), self.record("a", picked=True), self.record("b", gone=True)]
        self.write_index({"version": 1, "records": records}, pictures="ca")
        one = self.open()
        self.assertEqual(self.ids(one), ["c", "a", "b"])
        self.assertTrue(one.get("a")["picked"])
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
        self.assertLess(time.time() - started, 2.0)

    def test_closing_twice_is_harmless(self):
        one = self.open()
        one.close()
        one.close()
        self.assertFalse(os.path.exists(one.index_file + ".lock"))


class SchemaTest(unittest.TestCase):
    def test_the_schema_can_be_run_again(self):
        with io.open(library_module.SCHEMA, encoding="utf-8") as handle:
            script = handle.read()
        db = sqlite3.connect(":memory:")
        db.executescript(script)
        db.executescript(script)
        names = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'records_%'")]
        self.assertEqual(sorted(names), ["records_parent", "records_seq", "records_sheet"])
        db.close()


if __name__ == "__main__":
    unittest.main()
