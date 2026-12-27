"""The app's server (app/server, lib.rs: medium_sheets, open_data_folder, open_addons_folder)
answers the lists of films, sounds and meshes and opens the data and add-ons' folders as the
engine's own code did (Works.answer_videos, answer_sounds, answer_meshes, answer_open_folder,
answer_addons_folder).

A library is built with the engine's Library, rich in corners (sheets begun at one moment,
more film sheets than are kept, finished versions of every medium, a finished version of one
medium hung on a draft of another, variants, odd sheet names, a film whose file is gone),
copied, and the same questions are put to the engine on one copy and to nyxd-serve on the
other: the same JSON back, key for key in the same order.

Opening a folder starts the file manager. Neither side does here: the server writes the folder
to the file NYXD_OPENED_LOG names (its test hook), and the engine's web.open_folder is
replaced by one that writes down the folder it was given, failing as os.startfile does for a
folder that is not there.
"""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_library_rust import BINARY, REPO, free_port, lowered, setUpModule  # noqa: E402,F401

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import KEEP_SHEETS, Library  # noqa: E402

ROUTES = (("film", "/videos", "answer_videos"), ("sound", "/sounds", "answer_sounds"), ("mesh", "/meshes", "answer_meshes"))
ABOUT = {"frames": 9, "fps": 7.5, "seconds": 1.25, "sound": True, "rate": 44100, "channels": 2, "vertices": 8, "faces": 12}


def cover(shade=90):
    return Image.new("RGB", (24, 20), (shade, 40, 120))


class Clock(object):
    """time.time for the library: a fixed moment until moved on."""

    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


def keep(library, folder, add, ending, sheet, prompt, about=None, size=500, **more):
    """One film, sound or mesh kept in the library from a file of `size` bytes."""
    made = os.path.join(folder, "made" + ending)
    with io.open(made, "wb") as handle:
        handle.write(b"m" * size)
    return add(made, cover(size % 255), {"prompt": prompt, "seed": size}, sheet, dict(ABOUT, **(about or {})), **more)


def build(folder):
    """Sheets of every medium; returns the ids worth knowing."""
    library = Library(folder)
    clock = Clock(1000.0)
    ids = {}
    with mock.patch("nyxdiffusion.library.time.time", clock):
        # Pictures: never in the lists of the other media.
        ids["picture"] = library.add(cover(), {"prompt": "a picture"}, "pictures-1")["id"]
        for medium, add, ending in (("film", library.add_video, ".mp4"), ("sound", library.add_sound, ".flac"), ("mesh", library.add_mesh, ".glb")):
            # Two sheets begun at one moment: the one put in later is the newer.
            clock.now = 2000.0
            first = keep(library, folder, add, ending, "same moment A", u"first %s" % medium, size=501)
            keep(library, folder, add, ending, "same moment B", u"second %s" % medium, size=502)
            # A sheet of several, its pictures in the order of making, two of them at one moment.
            clock.now = 3000.5
            many = [keep(library, folder, add, ending, u"Шторм у маяка \U0001F30A", "many %d" % n, size=510 + n,
                         about={"seconds": 0.0, "frames": 0, "fps": 0, "rate": 0, "channels": 0, "vertices": 0, "faces": 0, "sound": False})
                    for n in range(3)]
            clock.now = 3001.0
            keep(library, folder, add, ending, u"Шторм у маяка \U0001F30A", "many 3", size=513)
            # Odd names of sheets: spaces, dots, upper case, an empty one.
            clock.now = 2500.0
            for n, sheet in enumerate(("  spaced  sheet ", "dots.in.the.name.MP4", "UPPER", "", "..", "x" * 300)):
                keep(library, folder, add, ending, sheet, "odd %d" % n, size=520 + n)
            # Finished versions: two of one draft (the last wins), one thrown away, a variant
            # (no draft, no finished one).
            clock.now = 4000.0
            keep(library, folder, add, ending, "x", "final 1", size=530, kind="final", parent=many[0]["id"])
            clock.now = 4001.0
            newest = keep(library, folder, add, ending, "x", "final 2", size=531, kind="final", parent=many[0]["id"])
            keep(library, folder, add, ending, "x", "variant", size=532, kind="variant", parent=many[1]["id"])
            ids[medium] = {"first": first["id"], "many": [one["id"] for one in many], "final": newest["id"]}
        # A sound finished from a film draft: not the film's finished version, and no sound's.
        clock.now = 4500.0
        keep(library, folder, library.add_sound, ".flac", "x", "cross", size=540, kind="final", parent=ids["film"]["many"][2])
        # A finished film on a picture: the picture is no film.
        keep(library, folder, library.add_video, ".mp4", "x", "on a picture", size=541, kind="final", parent=ids["picture"])
        # More film sheets than are kept: the oldest go (their drafts thrown away, one picked one
        # and one with a finished version survive), and only the newest KEEP_SHEETS are listed.
        for n in range(KEEP_SHEETS + 2):
            clock.now = 5000.0 + n
            made = keep(library, folder, library.add_video, ".mp4", "pruned %02d" % n, "pruned %d" % n, size=600 + n)
            keep(library, folder, library.add_video, ".mp4", "pruned %02d" % n, "pruned %d b" % n, size=650 + n)
            if n == 0:
                library.mark(made["id"], {"picked": True})
            if n == 1:
                keep(library, folder, library.add_video, ".mp4", "x", "saved by a final", size=700, kind="final", parent=made["id"])
        # A picked and a rejected draft: still listed, marks shown.
        library.mark(ids["sound"]["many"][1], {"picked": True})
        library.mark(ids["mesh"]["many"][2], {"rejected": True, "station": "letter"})
    film = library.video_path(ids["film"]["many"][1])
    library.close()
    # A film whose file is gone: still listed (the list reads the records only).
    os.remove(film)
    return ids


class Both(unittest.TestCase):
    """A data folder, a copy, the engine's Works on one and nyxd-serve on the other."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-lists-")
        self.engine_folder = os.path.join(self.root, "engine")
        # The server's data folder has spaces and letters past ASCII in its name.
        self.server_folder = os.path.join(self.root, u"server data ü")
        self.opened_log = os.path.join(self.root, "opened.txt")
        os.makedirs(self.engine_folder)
        self.process = None
        self.works = None
        self.engine_opened = []

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def start(self):
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(FakeHost(), self.engine_folder)
        self.port = free_port()
        # NYXD_OPENED_LOG is always set: no test may start the file manager.
        env = dict(os.environ, NYXD_OPENED_LOG=self.opened_log)
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def ask(self, method, path, body=None, raw=None, headers=None):
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        for name, value in (headers or {}).items():
            request.add_header(name, value)
        try:
            with urllib.request.urlopen(request, timeout=30) as answer:
                return answer.status, lowered(answer.headers), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, lowered(error.headers), error.read()

    def same(self, expected, method, path, body=None, raw=None):
        """The server's answer is the engine's, key for key in the same order."""
        status, headers, data = self.ask(method, path, body, raw)
        answer = json.loads(data.decode("utf-8"))
        self.assertEqual(json.dumps([status, answer], ensure_ascii=False), json.dumps(list(expected), ensure_ascii=False), "%s %s" % (method, path))
        self.assertEqual(headers.get("cache-control"), "no-store")
        return answer

    def server_opened(self):
        if not os.path.exists(self.opened_log):
            return []
        with io.open(self.opened_log, encoding="utf-8") as handle:
            return handle.read().splitlines()

    def engine_open(self, path):
        """web.open_folder without the file manager: os.startfile fails for a folder not there."""
        if not os.path.isdir(path):
            raise FileNotFoundError(path)
        self.engine_opened.append(path)


class ListsTest(Both):
    def test_a_rich_library(self):
        ids = build(self.engine_folder)
        self.start()
        for medium, path, answer in ROUTES:
            listed = self.same(getattr(self.works, answer)(), "GET", path)
            self.assertEqual(listed["keep"], KEEP_SHEETS)
            sheets = listed["sheets"]
            if medium == "film":
                # All that are kept are listed: those older than the newest KEEP_SHEETS too, picked or finished.
                self.assertGreater(len(sheets), KEEP_SHEETS)
                self.assertTrue({"pruned 00", "pruned 01"} <= {sheet["id"] for sheet in sheets})
                self.assertEqual(sheets[0]["id"], "pruned %02d" % (KEEP_SHEETS + 1))
                continue
            names = [sheet["id"] for sheet in sheets]
            # Newest first; of two sheets begun at one moment the later one first; no picture's
            # sheet and no sheet of finished versions or variants.
            self.assertEqual(names[0], u"Шторм у маяка \U0001F30A")
            self.assertEqual(names[-2:], ["same moment B", "same moment A"])
            self.assertNotIn("pictures-1", names)
            self.assertNotIn("x", names)
            many = sheets[0]["pictures"]
            self.assertEqual([one["id"] for one in many[:3]], ids[medium]["many"])
            self.assertEqual(many[0]["finished"], ids[medium]["final"], "the last finished version wins")
            self.assertEqual([one["finished"] for one in many[1:]], ["", "", ""], "a variant is no finished version")
            # Of four drafts, one has finished versions and one a variant: two would go.
            self.assertEqual(sheets[0]["deletable"], 2)
            self.assertEqual(len(sheets[0]["deletes"]), 2)
            self.assertTrue(set(sheets[0]["deletes"]) <= set(one["id"] for one in many))

    def test_the_cross_medium_final_counts_for_neither(self):
        ids = build(self.engine_folder)
        self.start()
        films = self.same(self.works.answer_videos(), "GET", "/videos")
        everything = [one for sheet in films["sheets"] for one in sheet["pictures"]]
        self.assertNotIn(ids["film"]["many"][2], [one["id"] for one in everything if one["finished"]])

    def test_an_empty_data_folder(self):
        # No library.db at all on the server's side. The server never makes the library: the
        # engine does when it starts (test_library_rust.test_before_the_engine_opened_it), so
        # until then the lists are 503, where the engine, having just made it, lists nothing.
        self.start()
        for _medium, path, _answer in ROUTES:
            status, _headers, data = self.ask("GET", path)
            self.assertEqual((status, json.loads(data.decode("utf-8"))),
                             (503, {"error": "The library is not open yet: the engine opens it when it starts."}), path)
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "library.db")))
        # Once made, an empty library: the same empty lists.
        Library(self.server_folder).close()
        for _medium, path, answer in ROUTES:
            self.assertEqual(self.same(getattr(self.works, answer)(), "GET", path)["sheets"], [])

    def test_only_pictures(self):
        library = Library(self.engine_folder)
        for n in range(3):
            library.add(cover(n * 30), {"prompt": "p %d" % n}, "sheet %d" % n)
        library.close()
        self.start()
        for _medium, path, answer in ROUTES:
            self.assertEqual(self.same(getattr(self.works, answer)(), "GET", path)["sheets"], [])

    def test_every_draft_thrown_away(self):
        """Films whose sheets were all pruned save the newest: a list of only what is left."""
        library = Library(self.engine_folder)
        clock = Clock(10.0)
        with mock.patch("nyxdiffusion.library.time.time", clock):
            for n in range(KEEP_SHEETS * 2 + 1):
                clock.now = 10.0 + n
                keep(library, self.engine_folder, library.add_sound, ".flac", "s%02d" % n, "s", size=800 + n)
        library.close()
        self.start()
        sounds = self.same(self.works.answer_sounds(), "GET", "/sounds")
        self.assertEqual([sheet["id"] for sheet in sounds["sheets"]], ["s%02d" % n for n in range(KEEP_SHEETS * 2, KEEP_SHEETS, -1)])

    def test_the_lists_take_no_query(self):
        build(self.engine_folder)
        self.start()
        self.same(self.works.answer_meshes(), "GET", "/meshes?limit=1&medium=film")
        self.same(self.works.answer_videos(), "GET", "/videos?keep=0")


class FoldersTest(Both):
    def test_the_data_folder_is_opened_and_only_it(self):
        self.start()
        with mock.patch.object(web, "open_folder", self.engine_open):
            expected = self.works.answer_open_folder({web.CLIENT: "127.0.0.1"})
        # Nothing in the request names a path: a body naming one, junk and none all open the
        # data folder itself.
        for body, raw in (({}, None), ({"path": "C:\\Windows", "folder": ".."}, None), (None, b"not json"), (None, b"[1]"), (None, b"")):
            self.same(expected, "POST", "/folder/open", body, raw)
        self.assertEqual(self.engine_opened, [os.path.realpath(self.engine_folder)])
        self.assertEqual(self.server_opened(), [os.path.realpath(self.server_folder)] * 5)

    def test_a_folder_is_opened_once_the_request_is_read(self):
        """Answered in the middle of a body, Windows breaks the connection and the answer is lost."""
        self.start()
        for path in ("/folder/open", "/folder/open/themes"):
            with socket.create_connection(("127.0.0.1", self.port), timeout=10) as line:
                line.sendall(("POST /nyxdiffusion%s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nConnection: close\r\nContent-Length: 2\r\n\r\n" % (path, self.port)).encode())
                line.settimeout(0.3)
                with self.assertRaises(socket.timeout, msg=path):
                    line.recv(1)
                line.settimeout(10)
                line.sendall(b"{}")
                self.assertIn(b" 200 ", line.recv(200), path)

    def test_a_folder_of_settings_by_its_name_only(self):
        self.start()
        for name in ("themes", "tags", "fonts", "locales"):
            status, _headers, _data = self.ask("POST", "/folder/open/" + name, {"path": "C:\\Windows"})
            self.assertEqual(status, 200, name)
        self.assertEqual(self.server_opened(), [os.path.realpath(os.path.join(self.server_folder, name)) for name in ("themes", "tags", "fonts", "locales")])
        for name in ("addons", "Themes", "..", "..%2Fthemes", "library"):
            self.assertIn(self.ask("POST", "/folder/open/" + name, {})[0], (400, 404, 405), name)
        self.assertEqual(len(self.server_opened()), 4)

    def test_the_addons_folder_is_made_then_opened(self):
        self.start()
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "addons")))
        with mock.patch.object(web, "open_folder", self.engine_open):
            expected = self.works.answer_addons_folder({web.CLIENT: "127.0.0.1"})
            self.assertEqual(expected, (200, {}))
            self.same(expected, "POST", "/addons/folder", {"path": "elsewhere"})
            # Again, now that it is there.
            self.same(self.works.answer_addons_folder({web.CLIENT: "::1"}), "POST", "/addons/folder", raw=b"{broken")
        self.assertTrue(os.path.isdir(os.path.join(self.server_folder, "addons")))
        self.assertEqual(self.engine_opened, [os.path.realpath(os.path.join(self.engine_folder, "addons"))] * 2)
        self.assertEqual(self.server_opened(), [os.path.realpath(os.path.join(self.server_folder, "addons"))] * 2)
        self.assertEqual(os.listdir(os.path.join(self.server_folder, "addons")), [])

    def test_an_addons_folder_that_is_a_file_cannot_be_opened(self):
        with io.open(os.path.join(self.engine_folder, "addons"), "wb") as handle:
            handle.write(b"not a folder")
        self.start()
        with mock.patch.object(web, "open_folder", self.engine_open):
            expected = self.works.answer_addons_folder({web.CLIENT: "127.0.0.1"})
        self.assertEqual(expected, (500, {"error": "The folder could not be opened."}))
        self.same(expected, "POST", "/addons/folder", {})
        self.assertEqual((self.engine_opened, self.server_opened()), ([], []))
        with io.open(os.path.join(self.server_folder, "addons"), "rb") as handle:
            self.assertEqual(handle.read(), b"not a folder", "the file is left as it was")

    def test_a_data_folder_gone_cannot_be_opened(self):
        """The data folder taken away under both: 500, nothing opened. The server is asked
        before its library is first opened, so the folder can be removed on Windows."""
        self.start()
        self.works.library.close()
        shutil.rmtree(self.engine_folder)
        shutil.rmtree(self.server_folder)
        if os.path.exists(self.server_folder):
            self.skipTest("the server holds a file of its data folder open")
        with mock.patch.object(web, "open_folder", self.engine_open):
            expected = self.works.answer_open_folder({web.CLIENT: "127.0.0.1"})
        self.assertEqual(expected, (500, {"error": "The folder could not be opened."}))
        self.same(expected, "POST", "/folder/open", {})
        self.assertEqual((self.engine_opened, self.server_opened()), ([], []))
        self.works = None

    def test_requests_from_another_page_or_machine_open_nothing(self):
        """The engine refused a client that is not this machine (403); the server takes requests
        on 127.0.0.1 only, and its guard refuses another host or another page's origin."""
        self.start()
        self.assertEqual(self.works.answer_open_folder({web.CLIENT: "192.168.1.20"}),
                         (403, {"error": "The folder can be opened only on the machine running the engine."}))
        self.assertEqual(self.works.answer_addons_folder({web.CLIENT: ""})[0], 403)
        refused = {"error": "Only this computer's own page may use NyxDiffusion."}
        for path in ("/folder/open", "/addons/folder"):
            for headers in ({"Host": "example.com"}, {"Origin": "http://evil.example"}, {"Origin": "null"},
                            {"Origin": "https://127.0.0.1:%d" % self.port}):
                status, _headers, data = self.ask("POST", path, {}, headers=headers)
                self.assertEqual((status, json.loads(data.decode("utf-8"))), (403, refused), (path, headers))
        self.assertEqual(self.server_opened(), [])
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "addons")), "a refused request makes no folder")
        # The page's own origin is let through.
        status = self.ask("POST", "/folder/open", {}, headers={"Origin": "http://127.0.0.1:%d" % self.port})[0]
        self.assertEqual(status, 200)
        self.assertEqual(self.server_opened(), [os.path.realpath(self.server_folder)])


class RouteTest(unittest.TestCase):
    def test_the_engine_no_longer_answers_them(self):
        works = web.Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-lists-routes-"))
        try:
            paths = [(route[0], route[1]) for route in web.routes(works, {})]
            for gone in (("GET", "/videos"), ("GET", "/sounds"), ("GET", "/meshes"), ("POST", "/folder/open"), ("POST", "/addons/folder")):
                self.assertNotIn(gone, paths)
        finally:
            works.library.close()
            shutil.rmtree(works.folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
