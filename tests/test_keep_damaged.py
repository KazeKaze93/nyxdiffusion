"""[STORAGE-011] The lists the engine keeps beside the server (references, favourites, looks, LUTs,
style previews, notes on models, the last request): a damaged one is kept beside before a new one
takes its place, and a BOM an editor put before it is no damage."""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import shared  # noqa: E402
from nyxdiffusion.addons import Addons  # noqa: E402
from nyxdiffusion.adjust import Looks  # noqa: E402
from nyxdiffusion.card_pictures import CardPictures  # noqa: E402
from nyxdiffusion.edits import Edits  # noqa: E402
from nyxdiffusion.luts import Luts  # noqa: E402
from nyxdiffusion.model_notes import ModelNotes  # noqa: E402
from nyxdiffusion.references import References  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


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


class HeldTest(unittest.TestCase):
    """[SAFE-050] A file another program lets nobody read for a moment was taken for an empty one, and the next
    change wrote only itself: all that was in it was gone, with the answer "saved"."""

    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-held-")
        self.addCleanup(shutil.rmtree, self.folder, True)

    def path(self, *names):
        return os.path.join(self.folder, *names)

    @contextlib.contextmanager
    def held(self, path):
        """Nobody can read the file; it is free again when it is written."""
        real = open

        def refusing(name, mode="r", *given, **more):
            if isinstance(name, str) and os.path.normcase(name) == os.path.normcase(path) and "r" in mode:
                raise PermissionError(13, "another program holds it", path)
            return real(name, mode, *given, **more)
        with mock.patch("builtins.open", refusing), mock.patch("io.open", refusing), mock.patch.object(shared, "HELD", 0.05, create=True):
            yield

    def text(self, path):
        with io.open(path, encoding="utf-8") as handle:
            return handle.read()

    def stores(self):
        """(name, file, what is put in first, the change, what shows it)."""
        def write(name, value):
            path = self.path(*name.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with io.open(path, "w", encoding="utf-8") as handle:
                json.dump(value, handle)
            return path

        stack = {"v": 1, "steps": [], "parts": []}
        looks = Looks(write("looks.json", {"version": 1, "looks": [{"name": "kept-one", "stack": stack, "created": 1.0}]}))
        yield "looks", looks.path, lambda: looks.save("new", stack), looks.list
        write("references/%s.png" % ("ab" * 16), "")
        index = write("references/index.json", {"version": 1, "cards": [{"id": "ab" * 16, "name": "kept-one"}]})
        yield "references", index, lambda: References(self.path("references")).add(Image.new("RGB", (8, 8)), "new"), References(self.path("references")).list
        notes = write("model-notes.json", {"notes": {"loras/a": {"note": "kept-one"}}})
        yield "notes", notes, lambda: ModelNotes(notes).change("loras", "b", {"note": "new"}), ModelNotes(notes).all
        cards = write("cards/card_pictures.json", {"cards": {"1": {"source": "a.csv", "name": "kept-one"}}})
        yield "previews", cards, lambda: CardPictures(self.path("cards")).put("b.csv", "Y", "chosen", Image.new("RGB", (8, 8)), {}), None
        write("luts/%s.npy" % ("ab" * 8), "")
        luts = write("luts/index.json", {"version": 1, "luts": [{"id": "ab" * 8, "name": "kept-one", "kind": "1d", "size": 2, "created": 1.0}]})
        yield "luts", luts, lambda: Luts(self.path("luts")).add(b"LUT_1D_SIZE 2\n0 0 0\n1 1 1\n", "new.cube"), Luts(self.path("luts")).list
        edits = write("edits/edits.json", {"editor": "", "files": {"kept-one.png": {"draft": "a", "from": "a", "stamp": [1, 2]}}})
        yield "edits", edits, lambda: Edits(self.path("edits"), None).choose("new"), None
        addons = write("addons.json", {"version": 1, "on": ["kept-one", "other"], "remove": [], "trusted": {}})
        yield "add-ons", addons, lambda: Addons(self.path("addons")).put_off("other"), Addons(self.path("addons")).on
        works = Works.__new__(Works)
        works._settings_file = write("settings.json", {"prompt": "kept-one"})
        works._settings_guard = shared.Guard(works._settings_file, lambda: None)
        yield "last form", works._settings_file, lambda: works._remember(finish={"how": "new"}), None

    def test_what_is_in_it_stays(self):
        lost = []
        for name, path, change, show in self.stores():
            with self.held(path):
                if show:
                    show()
                try:
                    change()
                except OSError:
                    pass  # refused, and said so
            if "kept-one" not in self.text(path):
                lost.append(name)
                continue
            change()  # free again
            self.assertIn("kept-one", self.text(path), name)
            self.assertTrue("other" not in self.text(path) if name == "add-ons" else "new" in self.text(path) or "b.csv" in self.text(path), name)
            self.assertFalse(os.path.exists(path + ".damaged"), name)
        self.assertEqual(lost, [])

    def test_the_same_store_goes_on_after_it(self):
        """What was known is shown meanwhile, and a write goes through as soon as the file is free."""
        path = self.path("model-notes.json")
        notes = ModelNotes(path)
        notes.change("loras", "a", {"note": "kept-one"})
        other = ModelNotes(path)
        other.change("loras", "b", {"note": "by another program"})
        with self.held(path):
            self.assertEqual(notes.find("loras", "a"), {"note": "kept-one"})
            with self.assertRaises(shared.Busy):
                notes.change("loras", "c", {"note": "new"})
        notes.change("loras", "c", {"note": "new"})
        self.assertEqual(sorted(notes.all()), ["loras/a", "loras/b", "loras/c"])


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
        self.assertFalse(entered.wait(0.4), "waited for")
        one.__exit__()
        self.assertTrue(entered.wait(60))
        thread.join()
        self.assertFalse(os.path.exists(lock))


if __name__ == "__main__":
    unittest.main()
