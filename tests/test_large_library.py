"""Large collections, the engine's side and the answers the page keeps: counted in rows, files and
requests, not in milliseconds. The server's own: app/server/src/library/speed.rs, hashes.rs, watching.rs."""
import io
import os
import re
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_letter_rust import Both, png, setUpModule  # noqa: E402,F401

from nyxdiffusion import library as library_module, wildcards  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class ChangesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-large-")
        self.addCleanup(shutil.rmtree, self.folder, True)

    def opened(self):
        library = Library(self.folder)
        self.addCleanup(library.close)
        return library

    def test_few_changes_are_found_by_the_index_and_very_many_in_their_order(self):
        """[SPEED-001]"""
        first = self.opened()
        ids = [first.add(Image.new("RGB", (8, 8)), {"seed": n}, "s%d" % n, "")["id"] for n in range(6)]
        plan = lambda query: "; ".join(row[3] for row in first._db.execute("EXPLAIN QUERY PLAN " + query, (0,)))
        self.assertIn("records_rev", plan(library_module.FEW_CHANGED))
        self.assertNotIn("SCAN", plan(library_module.FEW_CHANGED))
        self.assertIn("records_seq", plan(library_module.ALL_CHANGED))
        for few in (5000, 1):   # both ways end with the same
            with self.subTest(few=few):
                asked = []
                keep, library_module.FEW = library_module.FEW, few
                try:
                    other = self.opened()
                    first._db.set_trace_callback(asked.append)
                    for one in (ids[4], ids[1], ids[3]):
                        other.mark(one, {"picked": few == 5000})
                    marks = lambda: [(one, record["picked"]) for one, record in first._records.items()]
                    seen = marks()
                    first._load()
                    self.assertNotEqual(seen, marks())
                finally:
                    first._db.set_trace_callback(None)
                    library_module.FEW = keep
                self.assertEqual(any("ORDER BY +seq" in one for one in asked), few == 5000)
                self.assertEqual(list(first._records), list(self.opened()._records))


class ListsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-lists-")
        self.addCleanup(shutil.rmtree, self.folder, True)

    def put(self, name, text):
        path = os.path.join(self.folder, name + ".txt")
        with io.open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        return path

    def test_a_list_that_did_not_change_is_not_read_again(self):
        """[SPEED-006]"""
        for n in range(5):
            self.put("list%d" % n, "one %d\ntwo\n" % n)
        wildcards.read_lists(self.folder)
        read, lines_of = [], wildcards.lines_of
        wildcards.lines_of = lambda data: read.append(data) or lines_of(data)
        self.addCleanup(setattr, wildcards, "lines_of", lines_of)
        self.assertEqual((len(wildcards.read_lists(self.folder)), read), (5, []))
        path = self.put("list3", "red\nblue\ngreen\n")
        os.utime(path, (1, 1))
        self.put("list7", "new")
        os.remove(os.path.join(self.folder, "list0.txt"))
        found = wildcards.read_lists(self.folder)
        self.assertEqual((sorted(found), len(read)), (["list1", "list2", "list3", "list4", "list7"], 2))
        self.assertEqual(found["list3"], ["red", "blue", "green"])

    def test_what_is_not_read_is_named(self):
        """[SPEED-007]"""
        for name in ("MAX_LIST_FILES", "MAX_LIST_BYTES"):
            self.addCleanup(setattr, wildcards, name, getattr(wildcards, name))
        self.put("a", "x" * 50)
        self.put("b", "y\n")
        self.put("c", "z\n")
        wildcards.MAX_LIST_BYTES = 20
        left = {}
        self.assertEqual((sorted(wildcards.read_lists(self.folder, (), left)), left), (["b", "c"], {"large": ["a"], "more": 0}))
        wildcards.MAX_LIST_FILES = 2
        self.assertEqual((sorted(wildcards.read_lists(self.folder, (), left)), left), (["b"], {"large": ["a"], "more": 1}))

    def test_the_server_reads_as_many_as_the_engine_tells_of(self):
        """[SPEED-007]"""
        with io.open(os.path.join(REPO, "app", "server", "src", "wildcards.rs"), encoding="utf-8") as handle:
            source = handle.read()
        said = lambda name: eval(re.search(r"const %s: \w+ = ([0-9_ *]+);" % name, source).group(1))
        self.assertEqual((said("MAX_LIST_FILES"), said("MAX_LIST_BYTES")), (wildcards.MAX_LIST_FILES, wildcards.MAX_LIST_BYTES))
        self.assertGreaterEqual(wildcards.MAX_LIST_FILES, 20000)


class StripTest(Both):
    def test_the_small_picture_of_a_page_is_kept_by_the_browser_until_the_page_is_saved_anew(self):
        """[SPEED-008]"""
        folder = os.path.join(self.engine_folder, "letter", "comic-pages", "Book")
        os.makedirs(os.path.join(folder, "_edit"))
        for number in (1, 2):
            with io.open(os.path.join(folder, "_edit", "page_%02d.json" % number), "w") as handle:
                handle.write("{}")
            with io.open(os.path.join(folder, "page_%02d.png" % number), "wb") as handle:
                handle.write(png((number * 60, 0, 0)))
            os.utime(handle.name, ns=(10 ** 18, 10 ** 18 + number * 1000))
        Library(self.engine_folder).close()
        self.start()
        drawn = lambda: dict((page["number"], page["drawn"]) for page in self.get("/letter/page/saved")[1]["pages"])
        path = lambda number, v: "/letter/comic/thumb?project=Book&number=%d&v=%s" % (number, v)

        def small(number, v):
            status, headers, body = self.raw("GET", path(number, v))
            self.assertEqual(status, 200)
            return "immutable" in headers["cache-control"], Image.open(io.BytesIO(body)).convert("RGB").getpixel((3, 3))[0]
        was = drawn()
        self.assertNotEqual(was[1], was[2])
        self.assertEqual([small(n, was[n])[0] for n in (1, 2)], [True, True])
        self.assertEqual([small(1, v)[0] for v in ("", "5", was[2])], [False] * 3)
        # Saved anew, within the same second: another address, and the old one is not kept any more.
        page = os.path.join(self.server_folder, "letter", "comic-pages", "Book", "page_01.png")
        about = os.stat(page)
        with io.open(page, "wb") as handle:
            handle.write(png((200, 0, 0)))
        os.utime(page, ns=(about.st_atime_ns, about.st_mtime_ns + 1000000))
        now = drawn()
        self.assertNotEqual(now[1], was[1])
        self.assertEqual(now[2], was[2])
        self.assertFalse(small(1, was[1])[0])
        kept, red = small(1, now[1])
        self.assertTrue(kept and abs(red - 200) < 6, red)
        # Two pages change places: each keeps its small picture's name with it.
        self.assertEqual(self.post("/letter/comic/arrange", {"project": "Book", "order": [2, 1]})[0], 200)
        self.assertEqual(drawn(), {1: now[2], 2: now[1]})


if __name__ == "__main__":
    unittest.main()
