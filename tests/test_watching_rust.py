"""Which folders the app's server lets be watched (POST /watching/look): none it
saves files into, the usual one, Downloads, included. How a watch goes is held in watching.rs."""
import contextlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion.library import Library  # noqa: E402
from test_library_rust import BINARY, PACK, REPO, Both, free_port, picture, setUpModule  # noqa: E402,F401

SAID = "NyxDiffusion saves files into this folder"


class FoldersTest(Both):
    def setUp(self):
        Both.setUp(self)
        self.place = os.path.join(self.root, "home")
        self.downloads = os.path.join(self.place, "Downloads")
        for folder in ("inside", "../Pictures"):
            os.makedirs(os.path.join(self.downloads, folder))
        was = os.environ.get("NYXD_DOWNLOADS")
        os.environ["NYXD_DOWNLOADS"] = self.downloads
        self.addCleanup(lambda: os.environ.pop("NYXD_DOWNLOADS") if was is None else os.environ.update(NYXD_DOWNLOADS=was))
        os.makedirs(self.engine_folder)
        self.start()

    def look(self, folder):
        status, _headers, data = self.ask("POST", "/watching/look", {"folder": folder})
        return status, json.loads(data.decode("utf-8")).get("error", "")

    def test_downloads_inside_it_and_around_it_are_refused(self):
        """[STORAGE-020] Pictures saved go to Downloads unless another folder is chosen: each would be made again."""
        for folder in (self.downloads, os.path.join(self.downloads, "inside"), self.place):
            status, said = self.look(folder)
            self.assertEqual((status, said[:len(SAID)]), (400, SAID), folder)
        self.assertEqual(self.look(os.path.join(self.place, "Pictures")), (200, ""))

    def test_the_folder_chosen_for_saving_is_refused_and_downloads_is_free_then(self):
        """[STORAGE-020] With both kinds of pictures saved elsewhere nothing is written into Downloads."""
        mine = os.path.join(self.root, "mine")
        os.makedirs(mine)
        with open(os.path.join(self.server_folder, "save-folders.json"), "w", encoding="utf-8") as handle:
            json.dump({"pictures": mine, "exports": mine}, handle)
        self.assertEqual(self.look(mine)[1][:len(SAID)], SAID)
        self.assertEqual(self.look(self.downloads), (200, ""))
        shutil.rmtree(mine)
        self.assertEqual(self.look(mine), (400, "There is no such folder."))


class DeletedTogetherTest(Both):
    def test_pictures_deleted_in_storage_are_not_made_again_by_the_watched_folder(self):
        """[STORAGE-049] As with one picture deleted in the Library: the file that waits with its copy is let be."""
        library = Library(self.engine_folder)
        kept = library.add(picture(), {"prompt": "a mill", "seed": 1}, "a" * 32)
        library.close()
        watched = os.path.join(self.root, "watched")
        os.makedirs(watched)
        file = os.path.join(watched, "a.png")
        picture().save(file)
        stamp = os.stat(file)
        with contextlib.closing(sqlite3.connect(os.path.join(self.engine_folder, "watching.db"))) as db:
            db.executescript("""CREATE TABLE watch (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE files (name TEXT PRIMARY KEY, size INTEGER NOT NULL, time INTEGER NOT NULL, sha TEXT NOT NULL,
                    state TEXT NOT NULL, why TEXT NOT NULL, picture TEXT NOT NULL, job TEXT NOT NULL, seen REAL NOT NULL, at REAL NOT NULL);
                CREATE TABLE made (sha TEXT PRIMARY KEY);""")
            watch = {"folder": watched, "work": {"kind": "finish", "how": {}, "prompt": "", "model": ""}, "since": 1.0}
            db.executemany("INSERT INTO watch VALUES (?, ?)", [("watch", json.dumps(watch)), ("state", "paused"), ("why", "")])
            db.execute("INSERT INTO files VALUES ('a.png', ?, ?, ?, 'waiting', '', ?, '', 1.0, 1.0)", (stamp.st_size, stamp.st_mtime_ns, "b" * 64, kept["id"]))
            db.commit()
        self.start()
        told = lambda: json.loads(self.ask("GET", "/watching")[2].decode("utf-8"))
        self.assertEqual((told()["waiting"], told()["left"]), (1, []))
        parts = json.loads(self.ask("GET", "/storage")[2].decode("utf-8"))["parts"]
        shown = [one for one in parts if one["id"] == "pictures"][0]
        self.assertEqual(self.ask("POST", "/storage/delete", {"id": "pictures", "files": shown["files"], "stamp": shown["stamp"]})[0], 200)
        self.assertEqual((told()["waiting"], [one["why"] for one in told()["left"]]), (0, ["deleted"]))


# The engine with a fake host that gets the Hires fix of each draft ready, a second and a half a draft.
READY = """
import sys, time
from nyxdiffusion import __main__, host
host.FakeHost.preparing = True
host.FakeHost.prepare_finish = lambda self, image, params, how: time.sleep(1.5)
__main__.main()
"""


# The same, one draft in many small tiles: half a minute of it.
TILES = READY.replace("time.sleep(1.5)", "[(time.sleep(0.1), stages.counted(tile, 1200)) for tile in range(1200)]").replace("import __main__, host", "import __main__, host, stages")


class AheadTest(unittest.TestCase):
    """The server and an engine that runs jobs, as in the program."""

    engine = READY

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxd-ahead-")
        self.addCleanup(shutil.rmtree, self.root, True)
        data, styles, self.folder = (os.path.join(self.root, name) for name in ("data", "styles", "in"))
        for folder in (data, styles, self.folder):
            os.makedirs(folder)
        with open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write(PACK)
        self.port, engine = free_port(), free_port()
        env = dict(os.environ, NYXD_WORKER_KEY="the-key", NYXD_SERVER="http://127.0.0.1:%d" % self.port, PYTHONPATH=REPO)
        for command in ([sys.executable, "-B", "-c", self.engine, str(engine), data, styles],
                        [BINARY, "--port", str(self.port), "--worker", str(engine), "--data", data, "--code", REPO, "--styles", styles]):
            process = subprocess.Popen(command, cwd=REPO, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.addCleanup(process.wait)
            self.addCleanup(process.kill)

    def ask(self, path, body=None):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), headers={"Content-Type": "application/json"},
                                         data=None if body is None else json.dumps(body).encode("utf-8"))
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=30) as answer:
            return json.loads(answer.read().decode("utf-8"))

    def until(self, test, what, seconds=60):
        end = time.time() + seconds
        while time.time() < end:
            try:
                found = test()
            except OSError:
                found = None
            if found:
                return found
            time.sleep(0.1)
        self.fail("waited in vain: " + what)

    def ready(self):
        return next((job for job in self.ask("/jobs")["jobs"] if job["kind"] == "prepare"), None)

    def test_a_new_picture_does_not_wait_for_the_drafts_made_ready(self):
        """[GEN-115] The drafts of a batch are enlarged ahead for Hires fix: nobody asked for that, so a
        picture that comes into the watched folder goes between two of them."""
        settings = self.until(lambda: self.ask("/options"), "the engine")["settings"]
        self.ask("/watching/begin", {"folder": self.folder, "how": {}, "prompt": ""})
        self.ask("/sheet", {"request": dict(settings, prompt="a pier", count=8, width=64, height=64, cards=[], refs=[], controls=[], regions=None)})
        self.until(lambda: (self.ready() or {}).get("state") == "running", "the drafts made ready")
        picture().save(os.path.join(self.folder, "new.png"))
        self.until(lambda: self.ask("/watching")["done"] == 1, "the picture of the folder")
        job = self.ready()
        self.assertIn(job["state"], ("running", "paused"))
        self.assertLess(job["done"], job["total"])
        # It goes on afterwards, to its end.
        self.until(lambda: self.ready()["state"] == "done", "the rest of the drafts")
        self.assertEqual(self.ready()["done"], 8)


class AheadInTilesTest(AheadTest):
    engine = TILES

    def test_a_new_picture_does_not_wait_for_the_drafts_made_ready(self):
        """[GEN-253] Nor for the draft being enlarged: a batch asked for meanwhile begins within a tile or two."""
        settings = self.until(lambda: self.ask("/options"), "the engine")["settings"]
        sheet = {"request": dict(settings, prompt="a pier", count=2, width=64, height=64, cards=[], refs=[], controls=[], regions=None)}
        self.ask("/sheet", sheet)
        self.until(lambda: (self.ready() or {}).get("state") == "running", "the drafts made ready")
        asked, job = time.time(), self.ask("/sheet", sheet)["job"]["id"]
        self.until(lambda: any(one["id"] == job and one["state"] == "done" for one in self.ask("/jobs")["jobs"]), "the second batch")
        self.assertLess(time.time() - asked, 60)
        self.assertEqual(self.ready()["done"], 0)


if __name__ == "__main__":
    unittest.main()
