"""What a write that fails, a file another program holds and a program that dies half-way may cost: nothing of
the user's. The engine's side (nyxdiffusion/library.py, shared.py); the server's is tested in app/server."""
import concurrent.futures
import contextlib
import io
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from PIL import Image  # noqa: E402

from nyxdiffusion import library as library_module, shared  # noqa: E402
from nyxdiffusion.library import KEEP_BACKUPS, KEEP_SHEETS, Library  # noqa: E402
from keeping import keeps_the_newest  # noqa: E402

RED, BLUE = (200, 20, 20), (20, 20, 200)


def picture(colour=RED):
    return Image.new("RGB", (24, 32), colour)


class Dying(object):
    """The database, counting its steps with the file operations: the program ends at step `at`."""

    def __init__(self, db, step):
        self._db, self._step = db, step

    def __getattr__(self, name):
        return getattr(self._db, name)

    def execute(self, words, *rest):
        if words.split()[0] in ("BEGIN", "COMMIT", "UPDATE"):
            self._step()
        return self._db.execute(words, *rest)

    def executemany(self, words, *rest):
        self._step()
        return self._db.executemany(words, *rest)


def child(folder, what, at):
    """Run in a process of its own: does `what` and ends without a word at its step number `at`."""
    left = [int(at)]

    def step():
        left[0] -= 1
        if left[0] < 0:
            os._exit(77)

    def stepped(real):
        def run(*args, **more):
            step()
            return real(*args, **more)
        return run

    library = None if what == "open" else Library(folder)
    if library is not None:
        library._db = Dying(library._db, step)
    for name in ("replace", "remove"):
        setattr(os, name, stepped(getattr(os, name)))
    shutil.copyfile = stepped(shutil.copyfile)
    if what == "open":
        Library(folder)
    elif what == "add":
        library.add(picture(BLUE), {}, "newest")
    elif what == "carry":
        library.carried_on(library.early()[0], picture(BLUE))
    elif what == "take back":
        final = next(record for record in library.records() if record["kind"] == "final")
        library.take_back(final["id"], final["parent"])


class Base(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-safe-")
        keeps_the_newest(self.folder)
        self.opened = []

    def tearDown(self):
        self.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    def close(self):
        for library in self.opened:
            with contextlib.suppress(Exception):
                library.close()
        self.opened = []

    def open(self, folder=None):
        library = Library(folder or self.folder)
        self.opened.append(library)
        return library

    def file(self, picture_id, end=".png", folder=None):
        return os.path.join(folder or self.folder, "images", picture_id + end)

    def row(self, picture_id, columns="gone"):
        db = sqlite3.connect(os.path.join(self.folder, "library.db"))
        try:
            return db.execute("SELECT %s FROM records WHERE id = ?" % columns, (picture_id,)).fetchone()
        finally:
            db.close()

    def killed_at_each_step(self, what, check):
        """The library of self.folder copied, `what` done in it by a program that dies at step 0, 1, 2 …, and
        check(folder) after each."""
        self.close()

        def run(at):
            folder = os.path.join(self.folder, "..", "%s-%d" % (os.path.basename(self.folder), at))
            self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
            shutil.copytree(self.folder, folder)
            return at, folder, subprocess.run([sys.executable, "-c", "import sys; sys.path[:0] = %r; import test_data_safety; test_data_safety.child(*sys.argv[1:])" % [ROOT, os.path.join(ROOT, "tests")],
                                              folder, what, str(at)], capture_output=True, text=True)
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            for first in range(0, 200, 4):
                for at, folder, done in list(pool.map(run, range(first, first + 4))):
                    self.assertIn(done.returncode, (0, 77), done.stderr)
                    with self.subTest(what=what, at=at):
                        check(folder)
                    self.close()
                    if done.returncode == 0:
                        self.assertGreater(at, 3, "the steps were counted")
                        return
        self.fail("it never came to its end")


@contextlib.contextmanager
def held(path):
    """The file open as another program holds it: it can be read, neither replaced nor deleted (Windows)."""
    with open(path, "rb"):
        yield


class PruningTest(Base):
    def full(self):
        library = self.open()
        return library, [library.add(picture(), {}, "s%d" % n)["id"] for n in range(KEEP_SHEETS)]

    def test_a_batch_that_cannot_be_saved_costs_no_old_draft(self):
        """[SAFE-002] The files of the oldest drafts went before the new batch was saved: when that failed, both were lost."""
        library, ids = self.full()
        library._db.execute("CREATE TRIGGER refuse BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'no room'); END")
        before = sorted(os.listdir(os.path.join(self.folder, "images")))
        with self.assertRaises(sqlite3.Error):
            library.add(picture(BLUE), {}, "newest")
        self.assertEqual(sorted(os.listdir(os.path.join(self.folder, "images"))), before, "every old one, and nothing of the new one")
        self.assertEqual([one["id"] for one in library.records() if not one.get("gone")], ids)

    @unittest.skipUnless(os.name == "nt", "a file held open is a Windows matter")
    def test_a_draft_that_cannot_be_deleted_is_not_marked_gone(self):
        """[SAFE-002] It was marked gone with its file still there, out of sight for good."""
        library, ids = self.full()
        with held(self.file(ids[0])):
            library.add(picture(), {}, "s-a")
            self.assertEqual(self.row(ids[0]), (0,))
            self.assertIsNotNone(library.get(ids[0]))
            self.assertTrue(os.path.isfile(self.file(ids[0], "-thumb.jpg")), "whole")
        library.add(picture(), {}, "s-b")
        for one in ids[:2]:
            self.assertEqual(self.row(one), (1,))
            self.assertFalse(os.path.exists(self.file(one)), "the next pruning came to it")

    @unittest.skipUnless(os.name == "nt", "a file held open is a Windows matter")
    def test_the_small_copy_left_behind_goes_with_the_next_pruning(self):
        """[SAFE-002]"""
        library, ids = self.full()
        with held(self.file(ids[0], "-thumb.jpg")):
            library.add(picture(), {}, "s-a")
            self.assertIsNone(library.get(ids[0]))
        library.add(picture(), {}, "s-b")
        self.assertFalse(os.path.exists(self.file(ids[0], "-thumb.jpg")))
        self.assertNotIn("leaving", next(one for one in library.records() if one["id"] == ids[0]))

    def test_a_program_that_dies_while_pruning_leaves_whole_drafts(self):
        """[SAFE-002] Killed at every step: each old draft is there whole, or thrown away with its files."""
        library, ids = self.full()
        library.add(picture(), {}, "s0")  # two in the oldest

        def check(folder):
            again = self.open(folder)
            for record in again.records():
                there = os.path.isfile(self.file(record["id"], folder=folder))
                self.assertEqual(there, not record.get("gone"), record)
                self.assertNotIn("leaving", record)
            self.assertGreaterEqual(sum(1 for one in again.records() if not one.get("gone")), KEEP_SHEETS)
        self.killed_at_each_step("add", check)

    def test_a_version_not_taken_back_keeps_its_file(self):
        """[SAFE-002] take_back and promote deleted the files before saving."""
        library = self.open()
        draft = library.add(picture(), {}, "s")["id"]
        final = library.add(picture(BLUE), {}, "s", parent=draft, kind="final")["id"]
        one, two = [library.add(picture(BLUE), {}, "s", parent=draft, kind="variant")["id"] for _ in range(2)]
        library._db.execute("CREATE TRIGGER refuse BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT, 'no room'); END")
        with self.assertRaises(sqlite3.Error):
            library.take_back(final, draft)
        with self.assertRaises(sqlite3.Error):
            library.promote(one, draft)
        for each in (final, one, two):
            self.assertTrue(os.path.isfile(self.file(each)))
            self.assertIsNotNone(library.get(each))
        library._db.execute("DROP TRIGGER refuse")
        older, final = final, library.add(picture(BLUE), {}, "s", parent=draft, kind="final")["id"]
        self.assertFalse(library.take_back(older, draft), "the newest alone is taken back")
        self.assertTrue(library.take_back(final, draft))
        self.assertTrue(os.path.isfile(self.file(older)) and os.path.isfile(self.file(draft)), "the version before it and the draft stay")
        self.assertEqual(library.promote(one, draft)["kind"], "final")
        for each in (final, two):
            self.assertFalse(os.path.exists(self.file(each)))
            self.assertIsNone(self.row(each), "no row either")

    def test_a_program_that_dies_while_taking_back_does_it_or_does_not(self):
        """[SAFE-002] Killed at every step."""
        library = self.open()
        draft = library.add(picture(), {}, "s")["id"]
        final = library.add(picture(BLUE), {}, "s", parent=draft, kind="final")["id"]

        def check(folder):
            again = self.open(folder)
            self.assertIsNotNone(again.get(draft))
            self.assertEqual(again.get(final) is not None, os.path.isfile(self.file(final, folder=folder)))
        self.killed_at_each_step("take back", check)


class RestoringTest(Base):
    def setUp(self):
        Base.setUp(self)
        library = self.open()
        self.id = library.add(picture(), {"prompt": "kept"}, "s")["id"]
        for path in library._backup_files():
            os.remove(path)
        library._back_up()
        self.close()
        self.base = os.path.join(self.folder, "library.db")
        self.daily = os.path.join(self.folder, "backups", os.listdir(os.path.join(self.folder, "backups"))[0])

    def comes_back(self, folder=None):
        self.assertIsNotNone(self.open(folder).get(self.id), "the record is there")

    def empty(self, path):
        open(path, "wb").close()

    def test_an_empty_base_or_none_is_put_back_from_the_copy(self):
        """[SAFE-003] SQLite makes an empty base where there is none, and that passed for a sound one."""
        self.empty(self.base)
        self.comes_back()
        self.close()
        os.remove(self.base)
        self.comes_back()

    def test_a_base_made_anew_with_nothing_in_it_is_put_back(self):
        """[SAFE-003] As 0.1.1 left it after a restore that was cut off."""
        os.remove(self.base)
        with mock.patch.object(Library, "_sound_copy", lambda self: None):
            Library(self.folder).close()
        self.comes_back()

    def test_a_restore_that_fails_is_done_the_next_time(self):
        """[SAFE-003] The damaged base was moved away before the copy was there: the next start began an empty one."""
        with open(self.base, "wb") as handle:
            handle.write(b"not a database" * 50)
        with mock.patch.object(library_module.shutil, "copyfile", side_effect=OSError("no room")):
            with self.assertRaises(OSError):
                Library(self.folder)
        self.comes_back()

    def test_a_bad_newest_copy_is_passed_over(self):
        """[SAFE-003] Only the newest copy was looked at, whatever it was."""
        older = os.path.join(os.path.dirname(self.daily), "library-20010103.db")
        for bad in (b"", b"torn" * 999, None):
            with self.subTest(bad=bad and bad[:4]):
                if not os.path.exists(older):
                    shutil.copyfile(self.daily, older)
                self.empty(self.daily)
                if bad is None:  # whole, with no record in it
                    sqlite3.connect(self.daily).close()
                else:
                    with open(self.daily, "wb") as handle:
                        handle.write(bad)
                with open(self.base, "wb") as handle:
                    handle.write(b"not a database" * 50)
                self.comes_back()
                self.close()

    def test_killed_at_every_step_of_a_restore(self):
        """[SAFE-003]"""
        with open(self.base, "wb") as handle:
            handle.write(b"not a database" * 50)
        self.killed_at_each_step("open", self.comes_back)

    def test_the_copy_from_before_a_loss_is_not_rotated_out(self):
        """[SAFE-003] Seven days on a library begun anew pushed out the last copy of the old one."""
        folder = os.path.dirname(self.daily)
        library = self.open()
        for _ in range(4):
            library.add(picture(), {}, "s")
        for n in range(1, 4):
            library._db.execute("VACUUM INTO ?", (os.path.join(folder, "library-2001010%d.db" % n),))
        os.remove(self.daily)
        library._db.execute("DELETE FROM records WHERE id != ?", (self.id,))
        for n in range(4, 4 + KEEP_BACKUPS):
            library._db.execute("VACUUM INTO ?", (os.path.join(folder, "library-200101%02d.db" % n),))
        library._back_up()
        kept = sorted(os.listdir(folder))
        self.assertIn("library-20010103.db", kept)
        self.assertNotIn("library-20010102.db", kept)
        self.assertEqual(len(kept), KEEP_BACKUPS + 1)

    def test_a_first_start_and_a_folder_with_an_odd_name(self):
        """[SAFE-003] Nothing to put back: a new library; a copy is found in a folder named with # ? % too."""
        odd = os.path.join(self.folder, "a #1 100% кот")
        self.open(odd)
        self.assertEqual(self.opened[-1].records(), [])
        self.close()
        shutil.copyfile(self.daily, os.path.join(odd, "backups", os.path.basename(self.daily)))
        shutil.copyfile(self.file(self.id), self.file(self.id, folder=odd))
        self.comes_back(odd)


    def noted(self, folder=None):
        with io.open(os.path.join(folder or self.folder, "restored.json"), encoding="utf-8") as handle:
            return json.load(handle)

    def test_a_base_put_back_is_noted_with_the_day_of_the_copy(self):
        """[SAFE-023] Nothing said that the pictures made after the copy have no record."""
        self.comes_back()
        self.close()
        self.assertFalse(os.path.exists(os.path.join(self.folder, "restored.json")), "an ordinary start says nothing")
        os.rename(self.daily, os.path.join(os.path.dirname(self.daily), "library-20261229.db"))
        os.remove(self.base)
        self.comes_back()
        note = self.noted()
        self.assertEqual((note["day"], note["seen"]), ("2026-12-29", False))
        self.assertLess(abs(note["at"] - time.time()), 60)

    def test_without_a_copy_it_is_noted_only_where_there_are_pictures(self):
        """[SAFE-023] A first start has nothing to say."""
        os.remove(self.daily)
        os.remove(self.base)
        self.assertEqual(self.open().records(), [])
        self.assertEqual(self.noted()["day"], "")
        first = os.path.join(self.folder, "first")
        self.open(first)
        self.assertFalse(os.path.exists(os.path.join(first, "restored.json")))

    def test_a_note_that_cannot_be_written_keeps_nobody_from_the_library(self):
        """[SAFE-023]"""
        os.makedirs(os.path.join(self.folder, "restored.json.tmp"))
        os.remove(self.base)
        self.comes_back()

    def test_drafts_of_a_base_put_back_are_not_pruned(self):
        """[SAFE-021] What was picked after the copy is not picked in it: the next batches threw it away.
        A picture without a record is touched by nothing [SAFE-020]."""
        unknown = "ab" * 16
        for end in (".png", "-thumb.jpg", ".mp4", ".early"):
            shutil.copyfile(self.file(self.id), self.file(unknown, end))
        os.remove(self.base)
        library = self.open()
        new = [library.add(picture(), {}, "n%d" % n)["id"] for n in range(KEEP_SHEETS + 1)]
        self.assertIsNotNone(library.get(self.id))
        self.assertTrue(os.path.isfile(self.file(self.id)))
        self.assertIsNone(library.get(new[0]), "those made since go as ever")
        for end in (".png", "-thumb.jpg", ".mp4", ".early"):
            self.assertTrue(os.path.isfile(self.file(unknown, end)))


class HalfWayTest(Base):
    def setUp(self):
        Base.setUp(self)
        self.library = self.open()
        self.id = self.library.add(picture(), {}, "s")["id"]
        self.library.keep_early(self.id, b"what it needs")
        self.state = self.file(self.id, ".early")

    def carry(self):
        from nyxdiffusion.web import Works

        return Works._carry_on(types.SimpleNamespace(library=self.library), self.id, lambda: False)

    def refused(self, times):
        real, left = io.open, [times]

        def opened(path, *rest, **more):
            if path == self.state and left[0] > 0:
                left[0] -= 1
                raise PermissionError(13, "held")
            return real(path, *rest, **more)
        return mock.patch.object(library_module.io, "open", opened)

    def test_a_state_that_cannot_be_read_now_is_kept(self):
        """[SAFE-004] Any error of reading was taken for the state being lost, and the state was deleted."""
        with self.refused(10 ** 6), self.assertRaises(RuntimeError):
            self.carry()
        self.assertTrue(os.path.isfile(self.state))
        self.assertEqual(self.library.early(), [self.id])
        with self.refused(3):
            self.assertEqual(self.library.early_state(self.id), b"what it needs")

    def test_a_state_that_is_lost_lets_the_picture_stay_as_it_is(self):
        """[SAFE-004]"""
        os.remove(self.state)
        self.assertTrue(self.carry())
        self.assertEqual(self.library.early(), [])

    def colour(self, folder=None):
        with Image.open(self.file(self.id, folder=folder)) as image:
            return image.convert("RGB").getpixel((3, 3))

    def test_a_finished_picture_that_is_not_saved_leaves_the_half_way_one(self):
        """[SAFE-015] The picture was replaced before its record was saved."""
        self.library._db.execute("CREATE TRIGGER refuse BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT, 'no room'); END")
        small = open(self.file(self.id, "-thumb.jpg"), "rb").read()
        with self.assertRaises(sqlite3.Error):
            self.library.carried_on(self.id, picture(BLUE))
        self.assertEqual(self.colour(), RED)
        self.assertEqual(open(self.file(self.id, "-thumb.jpg"), "rb").read(), small)
        self.assertEqual(self.library.early(), [self.id])
        self.assertTrue(os.path.isfile(self.state))

    @unittest.skipUnless(os.name == "nt", "a file held open is a Windows matter")
    def test_a_file_held_by_another_program_leaves_the_half_way_one(self):
        """[SAFE-015]"""
        for end in ("-thumb.jpg", ".png"):
            with self.subTest(end=end), held(self.file(self.id, end)):
                with self.assertRaises(OSError):
                    self.library.carried_on(self.id, picture(BLUE))
                self.assertEqual(self.colour(), RED)
                self.assertEqual(self.library.early(), [self.id])
        self.assertEqual(sorted(name[32:] for name in os.listdir(os.path.join(self.folder, "images"))), ["-thumb.jpg", ".early", ".png"])
        self.library.carried_on(self.id, picture(BLUE))
        self.assertEqual(self.colour(), BLUE)

    def test_killed_at_every_step_of_finishing(self):
        """[SAFE-015] Half-way with what it needs to go on, or finished; whole either way."""
        def check(folder):
            again = self.open(folder)
            if again.early():
                self.assertEqual(again.early_state(self.id), b"what it needs")
                self.colour(folder)
            else:
                self.assertEqual(self.colour(folder), BLUE)
        self.killed_at_each_step("carry", check)


class LockTest(Base):
    def test_a_write_without_the_lock_is_refused(self):
        """[SAFE-007] After ten seconds a write went on without the lock, and the other program undid it."""
        one, two = self.open(), self.open()
        picture_id = one.add(picture(), {}, "s")["id"]
        with mock.patch.object(shared, "PATIENCE", 0.2), one._lock:
            started = time.monotonic()
            with self.assertRaises(shared.Busy):
                two.mark(picture_id, {"picked": True})
            self.assertLess(time.monotonic() - started, 9, "the page does not hang")
            self.assertIsNotNone(two.get(picture_id), "reading goes on")
            one.mark(picture_id, {"station": "fix"})
        self.assertFalse(two.get(picture_id)["picked"], "what was refused is not shown")
        two.mark(picture_id, {"picked": True})
        self.assertEqual((one.get(picture_id)["picked"], one.get(picture_id)["station"]), (True, "fix"))

    def test_a_write_over_a_change_not_seen_is_refused(self):
        """[SAFE-007] A program that went without the lock wrote in between."""
        one, two = self.open(), self.open()
        picture_id = one.add(picture(), {}, "s")["id"]
        with one._lock:
            with mock.patch.object(two._lock, "_take", lambda: os.open(os.devnull, os.O_RDONLY)), mock.patch.object(shared.os, "remove"):
                two.mark(picture_id, {"picked": True})
            with self.assertRaises(shared.Busy):
                one.mark(picture_id, {"station": "fix"})
        one.mark(picture_id, {"station": "fix"})
        self.assertTrue(one.get(picture_id)["picked"])

    @unittest.skipUnless(os.name == "nt", "elsewhere it is told by its age alone")
    def test_the_lock_of_a_program_that_died_is_not_waited_out(self):
        """[SAFE-007] The write is not refused because of it either."""
        library = self.open()
        picture_id = library.add(picture(), {}, "s")["id"]
        subprocess.run([sys.executable, "-c", "import os, sys; os.open(sys.argv[1], os.O_CREAT | os.O_EXCL); os._exit(1)", library.index_file + ".lock"])
        started = time.monotonic()
        library.mark(picture_id, {"picked": True})
        self.assertLess(time.monotonic() - started, 9)
        self.assertEqual(self.row(picture_id, "picked"), (1,))

    def test_many_writers_lose_nothing(self):
        """[SAFE-007]"""
        libraries = [self.open() for _ in range(4)]
        ids = [libraries[0].add(picture(), {}, "s")["id"] for _ in range(20)]

        def write(at):
            for number, picture_id in enumerate(ids):
                if number % 4 == at:
                    libraries[at].mark(picture_id, {"picked": True})
        threads = [threading.Thread(target=write, args=(at,)) for at in range(4)]
        [thread.start() for thread in threads]
        [thread.join() for thread in threads]
        self.assertEqual([self.row(one, "picked") for one in ids], [(1,)] * 20)


def writes(folder, name, start, after=""):
    """Run in a process of its own: batches of pictures, a mark and a version among them, as fast as it can;
    `after`: the programs whose end the first batch waits for before its mark, with commas between them."""
    library = Library(folder)
    open(os.path.join(folder, name + ".ready"), "w").close()
    while not os.path.exists(start):
        time.sleep(0.001)
    made, late = [], []
    for number in range(8):
        for one in range(2):
            made.append(library.add(picture(BLUE), {"prompt": "%s %d" % (name, number)}, "%s-%d" % (name, number))["id"])
        if not number:
            while not all(os.path.exists(os.path.join(folder, other + ".ended")) for other in after.split(",") if other):
                time.sleep(0.01)
        # A program held up here may find its batch pushed out by twelve newer ones: a draft nobody had picked yet.
        if library.mark(made[-1], {"picked": True}) is None:
            late.append(made[-1])
        made.append(library.add(picture(RED), {"prompt": "%s %d" % (name, number)}, "%s-%d" % (name, number), kind="final", parent=made[-1])["id"])
    open(os.path.join(folder, name + ".ended"), "w").close()
    print(json.dumps([made, late]))


class TwoProcessesTest(Base):
    def test_programs_that_write_at_once_lose_nothing(self):
        """[SAFE-027] Three programs of their own on one library, each pushing the drafts of the others out: every
        picked one, its version and the files of all that is shown are there, each with a place of its own."""
        self.written_at_once()

    def test_a_batch_pushed_out_before_it_was_picked_is_told_to_the_one_who_picks(self):
        """[SAFE-049] One of the three is held up until the others made more batches than are kept."""
        made, late = self.written_at_once("two,three")
        self.assertIn(made["one"][1], late)

    def written_at_once(self, after=""):
        self.open()
        self.close()
        start = os.path.join(self.folder, "start")
        names = ("one", "two", "three")
        programs = [subprocess.Popen([sys.executable, "-c", "import sys; sys.path[:0] = %r; import test_data_safety; test_data_safety.writes(*sys.argv[1:])" % [ROOT, os.path.join(ROOT, "tests")],
                                      self.folder, name, start, after if name == "one" else ""], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for name in names]
        end = time.monotonic() + 60
        while not all(os.path.exists(os.path.join(self.folder, name + ".ready")) for name in names):
            self.assertLess(time.monotonic(), end, "a program did not start")
            time.sleep(0.01)
        open(start, "w").close()
        made, late = {}, []
        for name, program in zip(names, programs):
            said, wrong = program.communicate(timeout=120)
            self.assertEqual(program.returncode, 0, wrong)
            made[name], gone = json.loads(said)
            late += gone
        ids = [one for name in names for one in made[name]]
        with contextlib.closing(sqlite3.connect(os.path.join(self.folder, "library.db"))) as db:
            rows = dict((row[0], row[1:]) for row in db.execute("SELECT id, seq, gone, picked, body FROM records"))
        self.assertEqual(sorted(rows), sorted(ids))
        self.assertEqual(len(set(row[0] for row in rows.values())), len(ids), "a place of its own for each")
        for name in names:
            self.assertEqual([rows[one][0] for one in made[name]], sorted(rows[one][0] for one in made[name]), "in the order they were made")
            for number in range(0, len(made[name]), 3):
                draft, chosen, version = made[name][number:number + 3]
                self.assertEqual((rows[chosen][1:3], rows[version][1]), ((1, 0) if chosen in late else (0, 1), 0))
                self.assertEqual(json.loads(rows[version][3])["parent"], chosen)
                self.assertEqual(json.loads(rows[draft][3])["params"]["prompt"], "%s %d" % (name, number // 3))
        # The files are those of what is still there: the newest batches whole, of the older ones the picked and their
        # versions. Which batch is the twelfth is not told to one: a batch is as new as the first picture it has left,
        # so of batches made in turns by several programs one may go a place or two early.
        def files():
            return set(one[:32] for one in os.listdir(os.path.join(self.folder, "images")))

        there = set(one for one in ids if not rows[one][1])
        self.assertEqual(files(), there)
        self.assertLessEqual(len(there), 24 * 2 + library_module.KEEP_SHEETS)
        drafts = sorted((one for name in names for one in made[name][::3]), key=lambda one: json.loads(rows[one][3])["created"])
        newest = set(drafts[-library_module.KEEP_SHEETS // 2:])
        self.assertTrue(newest <= there)
        shown = set(record["id"] for record in self.open().records() if not record.get("gone"))
        self.assertEqual(files(), shown)
        self.assertTrue(newest | set(ids) - set(drafts) - set(late) <= shown <= there)
        return made, late


class RolledBackTest(Base):
    def test_what_the_base_refused_is_not_written_later(self):
        """[SAFE-010] A mark that failed stayed in memory and went into the base with the next change."""
        library = self.open()
        picture_id = library.add(picture(), {}, "s")["id"]
        for refusal in ("CREATE TRIGGER refuse BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT, 'no'); END",
                        "CREATE TRIGGER refuse BEFORE UPDATE ON counter BEGIN SELECT RAISE(ROLLBACK, 'no'); END"):
            library._db.execute(refusal)
            with self.assertRaises(sqlite3.Error):
                library.mark(picture_id, {"picked": True})
            self.assertFalse(library.get(picture_id)["picked"])
            library._db.execute("DROP TRIGGER refuse")
            library.mark(picture_id, {"station": "fix"})
            self.assertEqual(self.row(picture_id, "picked, station"), (0, "fix"))


if __name__ == "__main__":
    unittest.main()
