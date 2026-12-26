"""[STORAGE-011] The lists the engine keeps beside the server (references, favourites, looks, LUTs,
style previews, notes on models, the last request): a damaged one is kept beside before a new one
takes its place, and a BOM an editor put before it is no damage."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import shared  # noqa: E402
from nyxdiffusion.adjust import Looks  # noqa: E402
from nyxdiffusion.model_notes import ModelNotes  # noqa: E402
from nyxdiffusion.references import References  # noqa: E402


class DamagedTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-damaged-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def damage(self, path):
        with io.open(path, "rb") as handle:
            whole = handle.read()
        with io.open(path, "wb") as handle:
            handle.write(whole[:-3])
        return whole[:-3]

    def aside(self, path):
        with io.open(path + ".damaged", "rb") as handle:
            return handle.read()

    def test_references(self):
        References(self.folder).add(Image.new("RGB", (8, 8)), "one")
        path = os.path.join(self.folder, "index.json")
        with io.open(path, "rb") as handle:
            whole = handle.read()
        with io.open(path, "wb") as handle:
            handle.write(b"\xef\xbb\xbf" + whole)
        self.assertEqual(len(References(self.folder).list()), 1)
        cut = self.damage(path)
        References(self.folder).add(Image.new("RGB", (8, 8)), "two")
        self.assertEqual(self.aside(path), cut)

    def test_looks_and_notes(self):
        path = os.path.join(self.folder, "looks.json")
        with io.open(path, "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "looks": []}, handle)
        cut = self.damage(path)
        Looks(path).list()
        self.assertEqual(self.aside(path), cut)
        path = os.path.join(self.folder, "model-notes.json")
        with io.open(path, "w", encoding="utf-8") as handle:
            json.dump({"notes": {"checkpoints/a": {"note": "mine"}}}, handle)
        cut = self.damage(path)
        ModelNotes(path).all()
        self.assertEqual(self.aside(path), cut)

    def test_nothing_there_and_a_whole_file_leave_nothing_beside(self):
        path = os.path.join(self.folder, "x.json")
        self.assertIsNone(shared.read_kept(path))
        with io.open(path, "w", encoding="utf-8") as handle:
            handle.write("[1]")
        self.assertEqual(shared.read_kept(path), [1])
        self.assertEqual(os.listdir(self.folder), ["x.json"])


class SafeWritesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-safe-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_a_file_is_on_the_disk_before_it_takes_the_old_ones_place(self):
        """[STORAGE-015] The new file took the old one's place before it was on the disk: a power cut then left
        an empty one."""
        from unittest import mock

        from nyxdiffusion import setups, shared

        order = []
        fsync, replace = os.fsync, os.replace
        path = os.path.join(self.folder, "setup.json")
        with mock.patch.object(shared.os, "fsync", lambda number: (order.append("disk"), fsync(number))), \
                mock.patch.object(setups.os, "replace", lambda one, other: (order.append("place"), replace(one, other))):
            setups._write(path, {"a": 1})
        self.assertEqual(order, ["disk", "place"])

    def test_a_lock_held_long_is_not_taken_from_a_program_that_lives(self):
        """[STORAGE-013] After 15 seconds the lock was taken from the program that held it, and that one then took
        away the lock of the next."""
        import threading

        from nyxdiffusion.shared import Guard

        path = os.path.join(self.folder, "library.db")
        one, other = Guard(path, lambda: None), Guard(path, lambda: None)
        lock = path + ".lock"
        one.__enter__()
        os.utime(lock, (1, 1))
        entered = threading.Event()

        def second():
            with other:
                entered.set()

        thread = threading.Thread(target=second)
        thread.start()
        if os.name == "nt":
            self.assertFalse(entered.wait(0.4), "waited for")
        one.__exit__()
        self.assertTrue(entered.wait(5))
        thread.join()
        self.assertFalse(os.path.exists(lock))


if __name__ == "__main__":
    unittest.main()
