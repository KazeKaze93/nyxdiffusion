"""What the program 0.1.1 left on the disk, opened by the program of today: tests/from_0_1_1/data.zip was made by the real
0.1.1 (make.py beside it), together with what 0.1.1 itself said of it. Nothing of that may be missing or another."""
import contextlib
import io
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from PIL import Image  # noqa: E402
from test_import_rust import BINARY, KEY, REPO, Engine, free_port, setUpModule  # noqa: E402,F401

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import KEEP_SHEETS  # noqa: E402

KEPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "from_0_1_1", "data.zip")
# Of the moment and the place, not of the user: a session, a path, when a file was unpacked, whether a model is here, the room on the disk.
PASSING = {"session", "path", "mtime", "stamp", "needs", "disk"}


class FromTheReleasedVersionTest(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-from-011-")
        self.addCleanup(shutil.rmtree, self.root, True)
        with zipfile.ZipFile(KEPT) as kept:
            kept.extractall(self.root)
        self.data = os.path.join(self.root, "data")
        with io.open(os.path.join(self.root, "answers.json"), encoding="utf-8") as handle:
            self.said = json.load(handle)
        self.stop = lambda: None
        self.addCleanup(lambda: self.stop())

    def start(self):
        """The program of today on it, the engine and the server on one folder as they are for a user."""
        self.stop()  # one that failed half-way
        works = web.Works(FakeHost(), self.data, os.path.join(self.root, "styles"))
        engine = Engine(works, KEY)
        threading.Thread(target=engine.serve_forever, daemon=True).start()
        self.port = free_port()
        process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(engine.server_address[1]), "--data", self.data, "--code", REPO,
                                    "--styles", os.path.join(self.root, "styles")], env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def stop():
            self.stop = lambda: None
            process.kill()
            process.wait()
            engine.shutdown()
            engine.server_close()
            works.library.close()

        self.stop = stop
        end = time.monotonic() + 60
        while True:
            try:
                socket.create_connection(("127.0.0.1", self.port), timeout=0.2).close()
                return works
            except OSError:
                self.assertLess(time.monotonic(), end, "nyxd-serve did not start")
                time.sleep(0.05)

    def ask(self, path, body=None):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=None if body is None else json.dumps(body).encode())
        request.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(request, timeout=60) as answer:
            return json.loads(answer.read().decode("utf-8"))

    def holds(self, now, then, where):
        """All that 0.1.1 said is said still; more may be said beside it."""
        if isinstance(then, dict):
            self.assertIsInstance(now, dict, where)
            for key, value in then.items():
                if key not in PASSING:
                    self.assertIn(key, now, where)
                    self.holds(now[key], value, "%s.%s" % (where, key))
        elif isinstance(then, list):
            self.assertEqual(len(now), len(then), where)
            for at, value in enumerate(then):
                self.holds(now[at], value, "%s[%d]" % (where, at))
        else:
            self.assertEqual(now, then, where)

    def files(self):
        """The user's own files, each with what is in it."""
        found = {}
        for part in ("images", "letter", "recipes"):
            for folder, _folders, names in os.walk(os.path.join(self.data, part)):
                for name in names:
                    if not name.endswith(".lock"):
                        with open(os.path.join(folder, name), "rb") as handle:
                            found[os.path.relpath(os.path.join(folder, name), self.data)] = handle.read()
        return found

    def test_nothing_of_it_is_lost(self):
        """[SAFE-029] Twice in a row, and after something new was made in it."""
        self.assertGreater(len(self.said["/library/search"]["pictures"]), 12)
        before = self.files()
        for turn in ("first start", "second start"):
            with self.subTest(turn):
                works = self.start()
                for path, then in self.said.items():
                    if path == "/letter/page/load":
                        now = [works_load(works, page["page"]["project"], page["page"]["number"]) for page in then]
                    else:
                        now = self.ask(path, {"limit": 200} if path == "/library/search" else None)
                    if path == "/letter/page/saved":  # the newest first, and unpacked they are all of one moment
                        now, then = (sorted(one["pages"], key=lambda page: page["number"]) for one in (now, then))
                    self.holds(now, then, path)
                self.stop()
                self.assertEqual({name: data for name, data in self.files().items() if name in before}, before)
        with io.open(os.path.join(self.root, "data", "settings.json"), encoding="utf-8") as handle:
            settings = json.load(handle)
        with zipfile.ZipFile(KEPT) as kept:
            self.holds(settings, json.loads(kept.read("data/settings.json")), "settings.json")
            favourites = json.loads(kept.read("data/card-favourites.json"))
        with io.open(os.path.join(self.data, "card-favourites.json"), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle), favourites)
        # A batch of today: the picked ones, their versions and what was brought in are there after it.
        works = self.start()
        kept = [one["id"] for one in self.said["/library/search"]["pictures"] if one["picked"] or one["final"] or one["params"].get("imported")]
        self.assertEqual(len(kept), 3)
        works.library.add(Image.new("RGB", (64, 64), "green"), {"prompt": "of today"}, "a" * 32)
        now = {one["id"]: one for one in self.ask("/library/search", {"limit": 200})["pictures"]}
        self.assertTrue(set(kept) <= set(now))
        self.stop()
        with contextlib.closing(sqlite3.connect(os.path.join(self.data, "library.db"))) as db:
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")

    def test_what_is_kept_goes_on_as_it_was_and_a_new_library_keeps_all(self):
        """[SAFE-051] Every draft is kept by a new library alone: who used the program before and never chose goes on with the newest
        batches, and who chose, with that. A rule that is lost later deletes nothing."""
        rule = os.path.join(self.data, "storage.json")
        self.assertFalse(os.path.exists(rule), "0.1.1 wrote one only when it was chosen")

        def kept():
            works = self.start()
            said = self.ask("/library")["keep"]
            for number in range(KEEP_SHEETS + 1):
                works.library.add(Image.new("RGB", (8, 8)), {"prompt": "x"}, "%s %d" % (said, number))
            left = len([one for one in works.library.records() if one["sheet"] == "%s 0" % said and not one.get("gone")])
            self.stop()
            return said, left

        whole = self.data
        self.assertEqual(kept(), (KEEP_SHEETS, 0))
        self.assertEqual(kept()[0], KEEP_SHEETS, "the second start")
        os.remove(rule)
        self.assertEqual(kept(), (0, 1), "lost later")
        os.remove(rule) if os.path.exists(rule) else None
        with io.open(rule, "w", encoding="utf-8") as handle:
            handle.write('{"batches": 50}')
        self.assertEqual(kept()[0], 50)
        self.data = os.path.join(self.root, "new")
        self.assertEqual(kept(), (0, 1), "a new library")
        self.assertEqual(kept()[0], 0, "its second start")
        self.data = whole


def works_load(works, project, number):
    """A page of a comic opened to go on with, as Letter asks for it."""
    lettering = web.attach_lettering(works.library.folder)
    routes = dict(((method, path), handler) for method, path, _kind, handler in web.lettering_routes(lettering, works))
    return routes[("POST", "/letter/page/load")]({"project": project, "number": number})[1]


if __name__ == "__main__":
    unittest.main()
