"""The app's server (app/server, addon_store.rs and addons.rs) keeps the add-ons as the engine's
own code did (addons.Addons and check, with Works.answer_addons, answer_addon_stage, confirm,
cancel, switch, remove and addon_cover_picture).

Each test puts the same .zip files and folders to the engine (Works on one data folder) and to
nyxd-serve (on a copy): the same JSON back, key for key in the same order (the token a staged
add-on waits under is random on each side and is compared by its place), and after each step
the same addons.json byte for byte and the same files under addons/. The zips are rich in
corners: manifests of every kind of wrong, an api too new, ids twice, entries that reach out of
the folder, links, sizes the listing lies about, files an add-on may not have, odd names. An
engine stand-in on the worker port answers /worker/addons/failed with what the engine's Works
says, so "failed" is compared too, and counts the server's /worker/addons/changed.

The cases of the quick check made before the move (D:/NyxTest/scratch-rr/addons_cmp.py) are
all here, in test_the_first_quick_check.
"""
import http.server
import io
import json
import os
import shutil
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import warnings
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, lowered, setUpModule  # noqa: E402,F401

from nyxdiffusion import jobs, sampling, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

MANIFEST = "nyxdiffusion-addon.json"
FONT = os.path.join(REPO, "fonts", "bundled", "Bangers-Regular.ttf")
with io.open(FONT, "rb") as _handle:
    FONT_DATA = _handle.read()
TOO_BIG = "It is too big: at most 5000 files and 2 GB."
NOT_WAITING = (400, {"error": "That add-on is no longer pending: add it again."})
NO_ADDON = (400, {"error": "There is no such add-on."})
BROKEN_ZIP = "That .zip could not be unpacked."
CODE = "def patch(model, settings, ctx):\n    return model\n"


def cube(size=2, tint=0.0):
    rows = ["%f %f %f" % (min(1.0, r / (size - 1.0) + tint), g / (size - 1.0), b / (size - 1.0))
            for b in range(size) for g in range(size) for r in range(size)]
    return "LUT_3D_SIZE %d\n%s\n" % (size, "\n".join(rows))


def manifest(addon_id="warm-pack", **more):
    given = {"id": addon_id, "api": 1, "name": "Warm  pack", "version": "1.2"}
    given.update(more)
    return json.dumps(given, ensure_ascii=False)


def zipped(files, top="", method=zipfile.ZIP_DEFLATED):
    """A .zip of {name: text or bytes}; a value of (data, external_attr) sets the entry's
    attributes (a link), (data, None, method) its own compression."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", method) as archive:
        for name, given in files.items():
            info = zipfile.ZipInfo(top + name, (2020, 1, 2, 3, 4, 6))
            info.compress_type = method
            if isinstance(given, tuple):
                data = given[0]
                if given[1] is not None:
                    info.external_attr = given[1]
                if len(given) > 2:
                    info.compress_type = given[2]
            else:
                data = given
            archive.writestr(info, data)
    return buffer.getvalue()


def central_sizes(data, size):
    """The zip with every entry's uncompressed size in the central directory set to `size`."""
    data = bytearray(data)
    at = data.find(b"PK\x01\x02")
    while at >= 0:
        struct.pack_into("<I", data, at + 24, size)
        at = data.find(b"PK\x01\x02", at + 4)
    return bytes(data)


def a_ttc(font):
    """A TrueType collection of one font: the font's tables moved 16 bytes on."""
    count = struct.unpack(">H", font[4:6])[0]
    moved = bytearray(font)
    for n in range(count):
        place = 12 + n * 16 + 8
        struct.pack_into(">I", moved, place, struct.unpack(">I", font[place:place + 4])[0] + 16)
    return b"ttcf" + struct.pack(">III", 0x00010000, 1, 16) + bytes(moved)


GOOD = {MANIFEST: manifest(), "luts/warm.cube": cube(3), "looks/a.json": json.dumps({"name": "Soft", "stack": {"steps": []}})}


def with_good(**more):
    files = dict(GOOD)
    files.update(more)
    return files


class Engine(http.server.ThreadingHTTPServer):
    """The engine's /worker/addons/failed and /changed, answered from the engine's Works."""

    def __init__(self, port, test):
        self.test, self.changed = test, 0
        http.server.ThreadingHTTPServer.__init__(self, ("127.0.0.1", port), Handler)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def answer(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802
        works = self.server.test.works
        if self.path.startswith("/nyxdiffusion/worker/addons/failed") and works is not None:
            self.answer(200, {"failed": dict(works.addons.failed)})
        else:
            self.answer(404, {"error": "no"})

    def do_POST(self):  # noqa: N802
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        works = self.server.test.works
        if self.path.startswith("/nyxdiffusion/worker/addons/changed") and works is not None:
            self.server.changed += 1
            self.answer(200, {"failed": dict(works.addons.failed)})
        else:
            self.answer(404, {"error": "no"})


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-addons-rust-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.process = None
        self.key = ""
        self.bin = {"NYXD_NO_BIN": "1"}  # a former version stays beside the add-ons, as the engine's own half does it
        self.works = None
        self.engine = None
        self.tokens = {}
        self.added = dict(sampling.ADDED)

    def tearDown(self):
        self.stop()
        sampling.ADDED.clear()
        sampling.ADDED.update(self.added)
        shutil.rmtree(self.root, ignore_errors=True)

    def stop(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
            self.process = None
        if self.engine is not None:
            self.engine.shutdown()
            self.engine.server_close()
            self.engine = None
        if self.works is not None:
            self.works.library.close()
            self.works = None

    def start(self, copy_folder=True):
        if copy_folder:
            shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(FakeHost(), self.engine_folder)
        self.engine = Engine(free_port(), self)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.server_folder, "--code", REPO],
                                        env=dict(os.environ, **self.bin, **({"NYXD_WORKER_KEY": self.key} if self.key else {})), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                # The port is taken before the add-ons are tidied: an answer comes only after.
                with socket.create_connection(("127.0.0.1", self.port), timeout=20) as wire:
                    wire.sendall(b"GET /nyxdiffusion/addons/a/cover HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
                    if wire.recv(1):
                        return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def ask(self, method, path, body=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, lowered(answer.headers), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, lowered(error.headers), error.read()

    # ------------------------------------------------------------ comparing

    def tree(self, folder, server):
        """addons.json and every file and folder under addons/, a waiting add-on's token named
        by the order it was staged in."""
        found = {}
        state = os.path.join(folder, "addons.json")
        if os.path.exists(state):
            with io.open(state, "rb") as handle:
                found["addons.json"] = handle.read()
        place = os.path.join(folder, "addons")
        for root, folders, names in os.walk(place):
            for name in folders + names:
                path = os.path.join(root, name)
                relative = os.path.relpath(path, place).replace("\\", "/")
                for token, label in self.tokens.items():
                    relative = relative.replace(token, label)
                if os.path.isdir(path):
                    found[relative] = "<folder>"
                else:
                    with io.open(path, "rb") as handle:
                        found[relative] = handle.read()
        return found

    def same_files(self, where):
        self.assertEqual(self.tree(self.server_folder, True), self.tree(self.engine_folder, False), "the files after " + where)

    def named(self, value):
        """The answer with each token put as its label."""
        text = json.dumps(value, ensure_ascii=False)
        for token, label in self.tokens.items():
            text = text.replace(token, label)
        return text

    def same(self, expected, method, path, body=None, raw=None, where=None):
        status, headers, data = self.ask(method, path, body, raw)
        answer = json.loads(data.decode("utf-8"))
        where = where or "%s %s %r" % (method, path, body)
        self.assertEqual(self.named([status, answer]), self.named(list(expected)), where)
        self.assertEqual(headers.get("cache-control"), "no-store", where)
        self.same_files(where)
        return answer

    # ------------------------------------------------------------ the routes

    def listed(self):
        return self.same(self.works.answer_addons(), "GET", "/addons")

    def stage(self, data, where="stage"):
        """Both stage one .zip: the same answer (its tokens named alike). (engine's token,
        server's token) or None when it was refused."""
        expected = self.works.answer_addon_stage(data)
        status, headers, raw = self.ask("POST", "/addons/stage", raw=data)
        answer = json.loads(raw.decode("utf-8"))
        tokens = None
        if expected[0] == 200 and status == 200:
            label = "TOKEN-%d" % (len(self.tokens) // 2 + 1)
            self.tokens[expected[1]["token"]] = label
            self.tokens[answer["token"]] = label
            tokens = (expected[1]["token"], answer["token"])
        self.assertEqual(self.named([status, answer]), self.named(list(expected)), where)
        self.assertEqual(headers.get("cache-control"), "no-store", where)
        self.same_files(where)
        return tokens

    def confirm(self, tokens, **more):
        engine_token, server_token = tokens if tokens else ("", "")
        expected = self.works.answer_addon_confirm(dict(more, token=engine_token))
        return self.same(expected, "POST", "/addons/confirm", dict(more, token=server_token), where="confirm %r" % (more,))

    def cancel(self, tokens):
        expected = self.works.answer_addon_cancel({"token": tokens[0]})
        return self.same(expected, "POST", "/addons/cancel", {"token": tokens[1]}, where="cancel")

    def switch(self, body, raw=None):
        return self.same(self.works.answer_addon_switch(body if raw is None else {}), "POST", "/addons/switch", body, raw)

    def remove(self, body, raw=None):
        return self.same(self.works.answer_addon_remove(body if raw is None else {}), "POST", "/addons/remove", body, raw)

    def cover(self, addon_id, path=None):
        found = self.works.addon_cover_picture(addon_id)
        status, headers, data = self.ask("GET", path or "/addons/%s/cover" % urllib.parse.quote(addon_id, safe=""))
        where = path or addon_id
        if found is None:
            self.assertEqual((status, json.loads(data.decode("utf-8"))), (404, {"error": "There is no such thing here."}), where)
        else:
            self.assertEqual((status, headers.get("content-type"), data), (200, found[2], found[1]), where)
        self.assertEqual(headers.get("cache-control"), "no-store", where)
        return found

    def put(self, addon_id, files, on=False, folder_name=None):
        """An add-on folder put in by hand, on the engine's side (before start)."""
        place = os.path.join(self.engine_folder, "addons", folder_name or addon_id)
        for name, data in files.items():
            path = os.path.join(place, *name.split("/"))
            if not os.path.isdir(os.path.dirname(path)):
                os.makedirs(os.path.dirname(path))
            with io.open(path, "wb") as handle:
                handle.write(data if isinstance(data, bytes) else data.encode("utf-8"))
        if on:
            self.state(on=self.read_state().get("on", []) + [addon_id])

    def read_state(self):
        path = os.path.join(self.engine_folder, "addons.json")
        if not os.path.exists(path):
            return {}
        with io.open(path, encoding="utf-8") as handle:
            return json.load(handle)

    def state(self, **given):
        os.makedirs(self.engine_folder, exist_ok=True)
        with io.open(os.path.join(self.engine_folder, "addons.json"), "w", encoding="utf-8") as handle:
            json.dump(dict({"version": 1}, **given), handle)


class StageTest(Both):
    def test_the_first_quick_check(self):
        """Every case of addons_cmp.py, the check made before the move."""
        self.start()
        cases = [
            ("good", zipped(GOOD, "warm/")), ("exe", zipped(with_good(**{"run.exe": "x"}))),
            ("badlut", zipped(with_good(**{"luts/bad.cube": "LUT_3D_SIZE 1\n"}))),
            ("badlut2", zipped(with_good(**{"luts/bad.cube": "LUT_3D_SIZE 2\n0 0 0\n1 1\n"}))),
            ("notzip", b"hello"), ("outside", zipped({"../x.json": "{}"})), ("code", zipped(with_good(**{"sampling/a.py": "x"}))),
            ("badopt", zipped(with_good(**{"sampling/o.json": json.dumps({"name": "Bad Name", "node": "nodes_cfg.X"})}))),
            ("opt", zipped(with_good(**{"sampling/o.json": json.dumps({"name": "ok", "node": "nodes_cfg.X",
                                                                       "settings": {"s": {"default": 2, "min": 3, "max": 4}}})}))),
            ("noapi", zipped({MANIFEST: json.dumps({"id": "x1", "name": "n"})})),
            ("perm", zipped({MANIFEST: json.dumps({"id": "x1", "name": "n", "api": 1, "permissions": [{"a": 1}]})})),
            ("deep", zipped(with_good(**{"luts/a/b.cube": cube(2)}))),
            ("font", zipped(with_good(**{"fonts/a.ttf": "not a font"}))),
            ("mock", zipped(with_good(**{"mockups/t.json": json.dumps({"corners": [[0, 0], [10, 0], [10, 10], [0, 10]]})}))),
            ("nolook", zipped(with_good(**{"looks/b.json": "[]"}))), ("badrecipe", zipped(with_good(**{"recipes/r.json": "{}"}))),
        ]
        for name, data in cases:
            tokens = self.stage(data, name)
            if name == "good":
                self.assertIsNotNone(tokens)
                self.confirm(tokens)
            elif tokens:
                self.cancel(tokens)
        again = self.stage(cases[0][1], "again")
        self.assertEqual(json.loads(self.ask("GET", "/addons")[2])["addons"][0]["version"], "1.2")
        self.cancel(again)
        self.confirm(again)  # no more waiting
        self.switch({"id": "warm-pack", "on": False})
        self.switch({"id": "warm-pack", "on": True})
        self.switch({"id": "nope", "on": True})
        self.listed()
        self.assertEqual(os.listdir(os.path.join(self.server_folder, "addons", ".incoming")), [])
        self.assertTrue(self.remove({"id": "warm-pack"})["gone"])
        self.remove({"id": "warm-pack"})
        self.assertGreaterEqual(self.engine.changed, 4)

    def test_manifests_of_every_kind_of_wrong(self):
        self.start()
        manifests = [
            None, b"", b"{", b"[]", b"null", b'"text"', b"\xff\xfe\x00",
            manifest().encode("utf-16"), b"\xef\xbb\xbf" + manifest("bom-pack").encode("utf-8"),
            b" " * (64 * 1024 + 1), manifest("big-pack", description="d" * (64 * 1024)).encode("utf-8"),
            json.dumps({"api": 1, "name": "n"}), manifest(5), manifest(""), manifest("a"), manifest("x" * 63), manifest("x" * 64),
            manifest("Upper"), manifest("-dash"), manifest("dash-"), manifest("under_score"), manifest(u"ünï"), manifest("a b"),
            manifest(api="1"), manifest(api=True), manifest(api=1.0), manifest(api=2), manifest(api=0), manifest(api=-1), manifest(api=None),
            json.dumps({"id": "no-api", "name": "n"}),
            manifest(name=""), manifest(name="   \t\n "), manifest(name=5), manifest(name=u"  Тёплый \t\n  набор \U0001F30A "),
            manifest(name="n" * 100), manifest(version=""), manifest(version=7), manifest(version=" v  2 "),
            manifest(author="a" * 90, url="u" * 310, license=" MIT ", description=u"line one\nline two\t\tend" + "d" * 700),
            manifest(permissions="code"), manifest(permissions={"code": True}), manifest(permissions=[]),
            manifest(permissions=["code", "net"]), manifest(permissions=[None]), manifest(permissions=[5]), manifest(permissions=[["code"]]),
            manifest(permissions=["CODE"]), manifest(permissions=["x" * 100]), manifest(extra={"nested": [1, 2]}),
        ]
        for n, given in enumerate(manifests):
            files = {} if given is None else {MANIFEST: given}
            tokens = self.stage(zipped(dict(files, **{"luts/x.cube": cube(2)})), "manifest %d" % n)
            if tokens:
                self.cancel(tokens)

    def test_json_with_nan_is_known_to_differ(self):
        """Known and accepted (troubles log, feat/rust-rest): JSON with NaN or Infinity is read
        by Python's json module but refused by serde. The engine takes such a manifest; the
        server says it cannot be read."""
        self.start()
        data = zipped({MANIFEST: '{"id": "nan-pack", "api": 1, "name": "n", "x": NaN}'})
        self.assertEqual(self.works.answer_addon_stage(data)[0], 200)
        status, _headers, raw = self.ask("POST", "/addons/stage", raw=data)
        self.assertEqual((status, json.loads(raw.decode("utf-8"))), (400, {"error": "Its %s is invalid JSON." % MANIFEST}))

    def test_an_api_past_64_bits(self):
        """An "api" past i64 but within u64 is newer, named in full, on both. Past u64 is a known
        difference (troubles log, "Integers past u64"): Python names the number, the server
        reads a float and says the manifest gives no api; both refuse it."""
        self.start()
        for api in (2 ** 63, 2 ** 64 - 1):
            self.stage(zipped({MANIFEST: manifest(api=api)}), "api %d" % api)
        data = zipped({MANIFEST: manifest(api=10 ** 30)})
        self.assertEqual(self.works.answer_addon_stage(data)[0], 400)
        status, _headers, raw = self.ask("POST", "/addons/stage", raw=data)
        self.assertEqual(status, 400)
        self.assertIn("does not specify the API version", json.loads(raw.decode("utf-8"))["error"])

    def test_fonts_are_checked_by_another_reader(self):
        """Known and accepted (troubles log, feat/rust-rest): fonts in add-ons are checked by
        ttf-parser, not FreeType. A TrueType font cut short after its table directory is taken
        by the server and refused by the engine."""
        self.start()
        with io.open(FONT, "rb") as handle:
            ttf = handle.read()
        data = zipped(with_good(**{"fonts/a.ttf": ttf[:2000]}))
        self.assertEqual(self.works.answer_addon_stage(data), (400, {"error": "fonts/a.ttf is not a font that can be read."}))
        status, _headers, raw = self.ask("POST", "/addons/stage", raw=data)
        self.assertEqual((status, json.loads(raw.decode("utf-8"))["addon"]["contents"]["fonts"]), (200, 1))

    def test_entries_that_reach_out_or_are_links(self):
        self.start()
        for name in ("../x.json", "/abs.md", "a/../b.md", "C:x.md", "c:/x.md", "a\\..\\b.md", "./x.md", "a//b.md", "luts/./x.cube",
                     "..", "luts/..", "luts\\..\\..\\up.md", "x:y.md"):
            self.stage(zipped(with_good(**{name: "x"})), name)
        # A link (S_IFLNK in the entry's attributes), also with the top folder, also a link to a
        # folder.
        self.stage(zipped(with_good(**{"luts/link.cube": ("../../secret", (stat.S_IFLNK | 0o777) << 16)})), "link")
        self.stage(zipped(with_good(**{"readme.md": ("x", (stat.S_IFLNK | 0o755) << 16)}), "top/"), "link in a top folder")
        tokens = self.stage(zipped(with_good(**{"readme.md": ("x", (stat.S_IFREG | 0o644) << 16)})), "a plain file's attributes")
        self.cancel(tokens)
        # A name with a NUL: zipfile and the server cut it there ("x.md").
        data = zipped(with_good(**{"zzzzzzzzzz": "x"}))
        tokens = self.stage(data.replace(b"zzzzzzzzzz", b"x.md\x00/../."), "nul")
        if tokens:
            self.cancel(tokens)
        for folder in (self.engine_folder, self.server_folder):
            self.assertFalse(os.path.exists(os.path.join(folder, "secret")))
            self.assertFalse(os.path.exists(os.path.join(folder, "x.json")))
            self.assertFalse(os.path.exists(os.path.join(folder, "addons", "x.json")))

    def test_files_an_add_on_may_or_may_not_have(self):
        self.start()
        allowed = {"luts/X.CUBE": cube(2), u"luts/тёплый тон.cube": cube(2, 0.1), "luts/warm grade.cube": cube(2, 0.2),
                   "luts/a.b.c.Cube": cube(2, 0.3), "Cover.PNG": b"\x89PNG", "README.MD": "# hi", "LICENSE": "MIT", "licence.txt": "x",
                   "copying": "x", "notes.txt": "x", "shot.webp": b"RIFF", "fonts/Font.TTF": FONT_DATA,
                   "wildcards/colours.txt": "red\nblue\n", "cards/pack.csv": u"\ufeffname,prompt,negative_prompt\r\n\"Ink\",\"ink\",\"\"\r\n"}
        tokens = self.stage(zipped(with_good(**allowed)), "allowed")
        self.confirm(tokens)
        for name in ("LUTS/x.cube", ".hidden", "luts/.DS_Store", "Thumbs.db", "desktop.ini", "__MACOSX/._warm.cube", "luts/x.cube.exe",
                     "fonts/a.woff", "looks/a.json.bak", "cover.gif", "licenses", "sampling/o.PY", "readme", "luts/x.cub",
                     "themes/a.css", "mockups/a.svg", "a/b/c.md", "icon.ico"):
            self.stage(zipped(with_good(**{name: cube(2) if name.endswith(".cube") else "x"})), name)

    def test_zips_that_are_not_or_are_broken(self):
        self.start()
        good = zipped(GOOD)
        for name, data in (("empty", b""), ("text", b"PK"), ("cut", good[: len(good) // 2]), ("tail only", good[-22:]),
                           ("no entries", zipped({})), ("only folders", zipped({"warm/": "", "warm/luts/": ""})),
                           ("nested twice", zipped(GOOD, "a/b/")), ("two tops", zipped({"a/" + MANIFEST: manifest(), "b/" + MANIFEST: manifest("b-pack")})),
                           ("top and a stray", zipped({"top/" + MANIFEST: manifest(), "stray.md": "x"})),
                           ("manifest at root beside a top", zipped({MANIFEST: manifest(), "top/" + MANIFEST: manifest("other")}))):
            tokens = self.stage(data, name)
            if tokens:
                self.cancel(tokens)

    def test_ids_twice_and_entries_twice(self):
        self.start()
        first = self.stage(zipped(GOOD), "first")
        second = self.stage(zipped(with_good(**{MANIFEST: manifest(version="2.0", name="Second")})), "second of one id")
        self.confirm(first)
        # A third waits while one of its id is here: it says which version it replaces.
        third = self.stage(zipped(with_good(**{MANIFEST: manifest(version="", name="Third")})), "replaces 1.2")
        self.confirm(second)
        self.listed()
        self.confirm(third)
        self.assertEqual(json.loads(self.ask("GET", "/addons")[2])["addons"][0]["name"], "Third")
        # One entry twice in a zip: the later one is written over the first.
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr(MANIFEST, manifest("twice-pack"))
            archive.writestr("readme.md", "first")
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                archive.writestr("readme.md", "second")
        self.confirm(self.stage(buffer.getvalue(), "entry twice"))
        with io.open(os.path.join(self.server_folder, "addons", "twice-pack", "readme.md"), "rb") as handle:
            self.assertEqual(handle.read(), b"second")

    def test_sizes(self):
        self.start()
        # The listing claims more than 2 GB.
        self.stage(central_sizes(zipped(GOOD), 0xC0000000), "listed past 2 GB")
        # More than 5000 files.
        many = dict(("notes%04d.txt" % n, "") for n in range(5001))
        many[MANIFEST] = manifest()
        self.stage(zipped(many, method=zipfile.ZIP_STORED), "5001 files")
        # 5000 files exactly: taken.
        many = dict(("notes%04d.txt" % n, "") for n in range(4999))
        many[MANIFEST] = manifest("many-pack")
        self.cancel(self.stage(zipped(many, method=zipfile.ZIP_STORED), "5000 files"))
        # A large file that packs small.
        self.cancel(self.stage(zipped(with_good(**{"cover.png": b"\0" * (8 * 1024 * 1024)})), "8 MB unpacked"))
        # A manifest of 64 KB exactly is read; one byte more is too big.
        padded = manifest("edge-pack")
        exact = padded[:-1] + ', "pad": "' + "p" * (64 * 1024 - len(padded) - 11) + '"}'
        self.assertEqual(len(exact.encode("utf-8")), 64 * 1024)
        self.cancel(self.stage(zipped({MANIFEST: exact}), "64 KB manifest"))
        over = exact[:-2] + 'p"}'
        self.stage(zipped({MANIFEST: over}), "64 KB + 1 manifest")

    def test_descriptions_have_a_limit(self):
        """[ADDON-009] The .json of looks, sampling, adjust, fix and stations was read whole whatever its size: a small .zip could take all the memory."""
        self.start()
        station = {"name": "board", "label": "Board"}
        coded = {"name": "one", "code": "one.py", "settings": {"s": {"default": 1, "min": 0, "max": 2}}}
        code = {MANIFEST: manifest("large-pack", permissions=["code"]), "stations/board/index.html": "<p>hi</p>"}
        for kind, given, more in (("looks", {"looks": []}, {}), ("stations", station, {}), ("adjust", coded, {"adjust/one.py": CODE}),
                                  ("fix", coded, {"fix/one.py": CODE}), ("sampling", coded, {"sampling/one.py": CODE})):
            large = json.dumps(dict(given, pad="p" * (1024 * 1024)))
            files = dict(code, **more)
            files["%s/one.json" % kind] = large
            data = zipped(files)
            self.assertLess(len(data), 10000)
            self.assertIsNone(self.stage(data, kind))
            status, answer = self.ask("POST", "/addons/stage", raw=data)[0::2]
            self.assertEqual((status, json.loads(answer.decode("utf-8"))["error"]), (400, "The file %s/one.json is too large: at most 1 MB." % kind))

    def test_sizes_that_wrap_round_are_too_big(self):
        """[ADDON-010] Two files listed with 2^63 bytes each came to nothing, and the 2 GB limit was passed."""
        self.start()
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in with_good(**{"readme.md": "a", "licence.txt": "b"}).items():
                archive.writestr(name, data)
            for info in archive.filelist:
                if info.filename in ("readme.md", "licence.txt"):
                    info.file_size = 2 ** 63
        status, _headers, raw = self.ask("POST", "/addons/stage", raw=buffer.getvalue())
        self.assertEqual((status, "2 GB" in json.loads(raw.decode("utf-8"))["error"]), (400, True), raw)

    def test_listings_that_lie_and_broken_data(self):
        """Known and accepted (troubles log, feat/rust-rest): a zip that zipfile reads with an
        error that is not a refusal (a bad CRC, a size the listing understates) made the engine
        raise (500 over HTTP); the server answers 400 "That .zip could not be unpacked." or that
        it is not what its listing says. Nothing is left behind on either side."""
        self.start()
        stored = zipped(with_good(**{"readme.md": "x" * 4000}), method=zipfile.ZIP_STORED)
        bad_crc = stored.replace(b"x" * 4000, b"x" * 3999 + b"y")
        deflated = zipped(with_good(**{"readme.md": "x" * 4000}))
        smaller = bytearray(deflated)
        place = smaller.find(b"PK\x01\x02")
        while place >= 0:
            if smaller[place + 46: place + 46 + 9] == b"readme.md":
                struct.pack_into("<I", smaller, place + 24, 100)
            place = smaller.find(b"PK\x01\x02", place + 4)
        for name, data, said in (("bad crc", bad_crc, (BROKEN_ZIP,)),
                                 ("size understated", bytes(smaller), (BROKEN_ZIP, "It does not match its own listing (readme.md)."))):
            with self.assertRaises(Exception) as raised:
                self.works.answer_addon_stage(data)
            self.assertNotIsInstance(raised.exception, ValueError, name)
            status, _headers, raw = self.ask("POST", "/addons/stage", raw=data)
            answer = json.loads(raw.decode("utf-8"))
            self.assertEqual(status, 400, name)
            self.assertIn(answer["error"], said, name)
            self.same_files(name)

    def test_compressions_python_reads_and_the_server_does_not(self):
        """Known and accepted (troubles log, feat/rust-rest): the server unpacks deflate and
        stored only; zipfile also reads bzip2 and lzma."""
        self.start()
        for method in (zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA):
            data = zipped(GOOD, method=method)
            self.assertEqual(self.works.answer_addon_stage(data)[0], 200)
            status, _headers, raw = self.ask("POST", "/addons/stage", raw=data)
            self.assertEqual((status, json.loads(raw.decode("utf-8"))), (400, {"error": BROKEN_ZIP}))

    def test_what_is_inside_is_read_as_the_app_reads_it(self):
        self.start()
        ttf = FONT_DATA
        contents = {
            "fonts ok": {"fonts/a.ttf": ttf, "fonts/b.ttc": a_ttc(ttf)},
            "font of junk": {"fonts/a.otf": b"OTTO" + b"\0" * 300},
            "looks": {"looks/many.json": json.dumps({"looks": [{"name": "A", "stack": {"steps": []}}, {"name": "B", "stack": {}}]}),
                      "looks/one.json": u"\ufeff" + json.dumps({"name": u"Тёплый", "stack": {"steps": []}})},
            "bad look": {"looks/bad.json": json.dumps({"looks": [{"name": "", "stack": {"steps": []}}]})},
            "look not json": {"looks/bad.json": "{"},
            "look with nothing": {"looks/bad.json": json.dumps({"looks": []})},
            "pack": {"cards/p.csv": u"\ufeffname,prompt,negative_prompt\r\n\"Ink\",\"ink\",\"\"\r\n\"Two\",\"two\",\"\"\r\n"},
            "empty pack": {"cards/p.csv": "name,prompt\r\n"},
            "lut 1d": {"luts/curve.cube": "LUT_1D_SIZE 3\n0 0 0\n0.5 0.5 0.5\n1 1 1\n"},
            "lut both": {"luts/both.cube": "LUT_1D_SIZE 2\nLUT_3D_SIZE 2\n" + "0 0 0\n" * 8},
            "lut too big": {"luts/big.cube": "LUT_3D_SIZE 130\n"},
            "options": {"sampling/a.json": json.dumps({"name": "one", "node": "nodes_cfg.CFGZeroStar"}),
                        "sampling/b.json": json.dumps({"name": "two", "node": "nodes_x.Y", "models": "dit", "place": "model",
                                                       "settings": {"fast": {"default": False}, "mode": {"default": "a", "choices": ["a", "b"]},
                                                                    "scale": {"default": 1.5, "min": 0, "max": 2}}})},
            "options one name": {"sampling/a.json": json.dumps({"name": "one", "node": "nodes_cfg.X"}),
                                 "sampling/b.json": json.dumps({"name": "one", "node": "nodes_cfg.Y"})},
            "option bad node": {"sampling/a.json": json.dumps({"name": "one", "node": "comfy.X"})},
            "option both": {"sampling/a.json": json.dumps({"name": "one", "node": "nodes_cfg.X", "code": "a.py"})},
            "option bad models": {"sampling/a.json": json.dumps({"name": "one", "node": "nodes_cfg.X", "models": "all"})},
            "option bad setting": {"sampling/a.json": json.dumps({"name": "one", "node": "nodes_cfg.X", "settings": {"Bad": {"default": 1}}})},
            "option choice": {"sampling/a.json": json.dumps({"name": "one", "node": "nodes_cfg.X", "settings": {"m": {"default": "c", "choices": ["a"]}}})},
            "option 17 settings": {"sampling/a.json": json.dumps({"name": "one", "node": "nodes_cfg.X",
                                                                  "settings": dict(("s%d" % n, {"default": True}) for n in range(17))})},
            "recipe": {"recipes/r.json": json.dumps({"prompt": "a"})},
            "theme of nothing": {"themes/t.json": json.dumps({"name": "T", "colours": {}})},
            "theme with sounds": {"themes/t.json": json.dumps({"name": "T", "tokens": {"primary": "#123"}, "sounds": {"done": "Chime.OGG"}}),
                                  "themes/Chime.OGG": b"OggS", "themes/buzz.wav": b"RIFF", "themes/a.mp3": b"ID3", "themes/b.flac": b"fLaC"},
            "sounds and no theme": {"themes/buzz.wav": b"RIFF"},
            "sound of another kind": {"themes/t.json": json.dumps({"tokens": {"primary": "#123"}}), "themes/buzz.aiff": b"FORM"},
            "locale of nothing": {"locales/l.json": json.dumps({"code": "xx"})},
            "setup of nothing": {"setups/s.json": json.dumps({})},
            "mockup without picture": {"mockups/t.json": json.dumps({"corners": [[0, 0], [100, 0], [100, 100], [0, 100]]})},
            "wildcards": {"wildcards/a.txt": "one\ntwo\n", "wildcards/B.TXT": ""},
        }
        for name, files in contents.items():
            tokens = self.stage(zipped(with_good(**files)), name)
            if tokens:
                self.cancel(tokens)


class KeepTest(Both):
    def test_stage_then_cancel_and_confirm_twice(self):
        self.start()
        tokens = self.stage(zipped(GOOD))
        self.assertTrue(os.listdir(os.path.join(self.server_folder, "addons", ".incoming")))
        self.cancel(tokens)
        self.assertEqual(os.listdir(os.path.join(self.server_folder, "addons", ".incoming")), [])
        self.cancel(tokens)  # again: nothing waits, the list all the same
        self.confirm(tokens)
        tokens = self.stage(zipped(GOOD))
        self.confirm(tokens)
        self.confirm(tokens)
        for body in ({"token": "nope"}, {"token": 5}, {"token": None}, {"token": [tokens[1]]}, {}, {"token": "../.."}):
            self.same(self.works.answer_addon_confirm(body), "POST", "/addons/confirm", body)
            self.same(self.works.answer_addon_cancel(body), "POST", "/addons/cancel", body)
        for raw in (b"not json", b"[1]", b""):
            self.same(self.works.answer_addon_confirm({}), "POST", "/addons/confirm", raw=raw)
            self.same(self.works.answer_addon_cancel({}), "POST", "/addons/cancel", raw=raw)

    def test_what_python_left_is_no_part_of_an_add_on(self):
        """[ADDON-002] A __pycache__ in the .zip is not unpacked; one in the folder is not looked into."""
        self.start()
        files = {MANIFEST: manifest("code-pack", name="Code pack", permissions=["code"]), "sampling/patch.py": CODE,
                 "sampling/__pycache__/patch.cpython-313.pyc": b"old",
                 "sampling/o.json": json.dumps({"name": "coded", "code": "patch.py", "settings": {"s": {"default": 1, "min": 0, "max": 2}}})}
        self.confirm(self.stage(zipped(files)), trust=True)
        for folder in (self.engine_folder, self.server_folder):
            place = os.path.join(folder, "addons", "code-pack", "sampling", "__pycache__")
            self.assertFalse(os.path.exists(place))
            os.mkdir(place)
            with open(os.path.join(place, "patch.cpython-313.pyc"), "wb") as handle:
                handle.write(b"old")
        self.switch({"id": "code-pack", "on": False})
        self.switch({"id": "code-pack", "on": True})
        self.assertEqual([entry["problem"] for entry in self.works.answer_addons()[1]["addons"]], [""])

    def test_code_needs_trust(self):
        self.start()
        files = {MANIFEST: manifest("code-pack", name="Code pack", permissions=["code"]), "sampling/patch.py": CODE,
                 "sampling/o.json": json.dumps({"name": "coded", "code": "patch.py", "settings": {"s": {"default": 1, "min": 0, "max": 2}}})}
        tokens = self.stage(zipped(files))
        self.confirm(tokens)              # 409: trust first; it stays waiting
        self.confirm(tokens, trust="yes")  # only true trusts
        self.confirm(tokens, trust=True)
        self.switch({"id": "code-pack", "on": False})
        self.switch({"id": "code-pack", "on": True})  # trusted as it is: on again without asking
        # The code changed by hand: not trusted as it is now.
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "addons", "code-pack", "sampling", "patch.py"), "a", encoding="utf-8") as handle:
                handle.write("# changed\n")
        self.switch({"id": "code-pack", "on": False})
        self.switch({"id": "code-pack", "on": True})
        self.switch({"id": "code-pack", "on": True, "trust": 1})
        self.switch({"id": "code-pack", "on": True, "trust": True})
        # Code without the permission, a code option whose .py is not there.
        self.stage(zipped({MANIFEST: manifest("sly-pack"), "sampling/patch.py": CODE}), "code without permission")
        self.stage(zipped({MANIFEST: manifest("gone-code", permissions=["code"]),
                           "sampling/o.json": json.dumps({"name": "coded", "code": "missing.py"})}), "code not there")
        self.stage(zipped({MANIFEST: manifest("path-code", permissions=["code"]), "sampling/patch.py": CODE,
                           "sampling/o.json": json.dumps({"name": "coded", "code": "../patch.py"})}), "code by a path")
        self.assertTrue(self.remove({"id": "code-pack"})["gone"])

    def test_steps_of_adjust_need_code_and_trust(self):
        """Stage 3: steps of Adjust, each a .json naming its .py, under the code permission."""
        self.start()
        step = {"name": "posterise", "label": "Posterise", "code": "p.py",
                "settings": {"levels": {"default": 0, "min": 0, "max": 16}, "soft": {"default": 0.5, "min": 0, "max": 1.5},
                             "mono_one": {"default": False}, "mode": {"default": "a", "choices": ["a", "b"], "label": "  The   mode "}}}
        coded = "def apply(image, settings, ctx):\n    return image\n"
        files = {MANIFEST: manifest("tone-kit", name="Tone kit", permissions=["code"]), "adjust/p.py": coded,
                 "adjust/posterise.json": json.dumps(step), "sampling/patch.py": CODE,
                 "sampling/o.json": json.dumps({"name": "coded", "code": "patch.py"})}
        tokens = self.stage(zipped(files))
        self.confirm(tokens)
        self.confirm(tokens, trust=True)
        self.listed()
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "addons", "tone-kit", "adjust", "p.py"), "a", encoding="utf-8") as handle:
                handle.write("# changed\n")
        self.switch({"id": "tone-kit", "on": False})
        self.switch({"id": "tone-kit", "on": True})
        self.switch({"id": "tone-kit", "on": True, "trust": True})
        wrong = {
            "without permission": ({MANIFEST: manifest("sly-steps"), "adjust/p.py": coded, "adjust/s.json": json.dumps(step)}),
            "code not there": ({MANIFEST: manifest("no-code", permissions=["code"]), "adjust/s.json": json.dumps(step)}),
            "code by a path": ({MANIFEST: manifest("path-steps", permissions=["code"]), "adjust/p.py": coded,
                                "adjust/s.json": json.dumps(dict(step, code="..\\p.py"))}),
            "no code named": ({MANIFEST: manifest("unnamed", permissions=["code"]), "adjust/s.json": json.dumps({"name": "a"})}),
            "bad name": ({MANIFEST: manifest("bad-name", permissions=["code"]), "adjust/p.py": coded,
                          "adjust/s.json": json.dumps(dict(step, name="-a"))}),
            "two of one name": ({MANIFEST: manifest("twice", permissions=["code"]), "adjust/p.py": coded,
                                 "adjust/a.json": json.dumps(step), "adjust/b.json": json.dumps(step)}),
            "bad setting": ({MANIFEST: manifest("bad-set", permissions=["code"]), "adjust/p.py": coded,
                             "adjust/s.json": json.dumps(dict(step, settings={"x": {"default": 3, "min": 0, "max": 1}}))}),
            "not json": ({MANIFEST: manifest("broken", permissions=["code"]), "adjust/p.py": coded, "adjust/s.json": "["}),
            "not an object": ({MANIFEST: manifest("listy", permissions=["code"]), "adjust/p.py": coded, "adjust/s.json": "[1]"}),
            "a file of another kind": ({MANIFEST: manifest("odd", permissions=["code"]), "adjust/p.py": coded,
                                        "adjust/s.json": json.dumps(step), "adjust/x.txt": "x"}),
            "nested": ({MANIFEST: manifest("nested", permissions=["code"]), "adjust/in/p.py": coded}),
        }
        for name, files in wrong.items():
            got = self.stage(zipped(files), name)
            if got:
                self.cancel(got)

    def test_tools_of_fix_need_code_and_trust(self):
        """Stage 4: tools of Fix, each a .json naming its .py, under the code permission; the
        server checks them as the engine does."""
        self.start()
        tool = {"name": "ink-wash", "label": "Ink wash", "code": "ink.py", "icon": "brush", "mask": True, "words": False,
                "settings": {"strength": {"default": 0.5, "min": 0.1, "max": 1}}}
        coded = "def run(image, mask, settings, ctx):\n    return image\n"
        files = {MANIFEST: manifest("ink-kit", name="Ink kit", permissions=["code"]), "fix/ink.py": coded,
                 "fix/ink-wash.json": json.dumps(tool), "adjust/p.py": coded}
        tokens = self.stage(zipped(files))
        self.confirm(tokens)
        self.confirm(tokens, trust=True)
        self.listed()
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "addons", "ink-kit", "fix", "ink.py"), "a", encoding="utf-8") as handle:
                handle.write("# changed\n")
        self.switch({"id": "ink-kit", "on": False})
        self.switch({"id": "ink-kit", "on": True})
        self.switch({"id": "ink-kit", "on": True, "trust": True})
        wrong = {
            "without permission": ({MANIFEST: manifest("sly-tools"), "fix/ink.py": coded, "fix/t.json": json.dumps(tool)}),
            "code not there": ({MANIFEST: manifest("no-code", permissions=["code"]), "fix/t.json": json.dumps(tool)}),
            "two of one name": ({MANIFEST: manifest("twice", permissions=["code"]), "fix/ink.py": coded,
                                 "fix/a.json": json.dumps(tool), "fix/b.json": json.dumps(tool)}),
            "a flag not true or false": ({MANIFEST: manifest("flaggy", permissions=["code"]), "fix/ink.py": coded,
                                          "fix/t.json": json.dumps(dict(tool, model="yes"))}),
            "bad setting": ({MANIFEST: manifest("bad-set", permissions=["code"]), "fix/ink.py": coded,
                             "fix/t.json": json.dumps(dict(tool, settings={"x": {"default": 3, "min": 0, "max": 1}}))}),
            "a file of another kind": ({MANIFEST: manifest("odd", permissions=["code"]), "fix/ink.py": coded,
                                        "fix/t.json": json.dumps(tool), "fix/x.txt": "x"}),
        }
        for name, files in wrong.items():
            got = self.stage(zipped(files), name)
            if got:
                self.cancel(got)

    def test_stations_need_code_and_trust(self):
        """Stage 5: stations, each a .json and its page in the folder of its name, under the code
        permission and trusted with it; the server checks them as the engine does."""
        self.start()
        station = {"name": "contact-sheet", "label": "Contact sheet", "icon": "grid", "description": "Prints the picked.",
                   "asks": ["picture.read", "pictures.picked", "notify"]}
        page = "<!doctype html><script src=app.js></script>"
        files = {MANIFEST: manifest("sheet-kit", name="Sheet kit", permissions=["code"]), "stations/contact-sheet.json": json.dumps(station),
                 "stations/contact-sheet/index.html": page, "stations/contact-sheet/app.js": "1",
                 "stations/contact-sheet/lib/deep/ok.css": "a{}", "stations/other.json": json.dumps(dict(station, name="other", page="start/main.htm", asks=[])),
                 "stations/other/start/main.htm": page}
        tokens = self.stage(zipped(files))
        self.confirm(tokens)
        self.confirm(tokens, trust=True)
        self.listed()
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "addons", "sheet-kit", "stations", "contact-sheet", "app.js"), "a", encoding="utf-8") as handle:
                handle.write("// changed\n")
        self.switch({"id": "sheet-kit", "on": False})
        self.switch({"id": "sheet-kit", "on": True})
        self.switch({"id": "sheet-kit", "on": True, "trust": True})
        self.listed()
        coded = {"stations/s.json": json.dumps(dict(station, name="s")), "stations/s/index.html": page}
        wrong = {
            "without permission": dict(coded, **{MANIFEST: manifest("sly-page")}),
            "only a page without permission": {MANIFEST: manifest("sly-file"), "stations/s/index.html": page},
            "page not there": {MANIFEST: manifest("no-page", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s"))},
            "page of another name": dict(coded, **{MANIFEST: manifest("named", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", page="x.html"))}),
            "page out of its folder": dict(coded, **{MANIFEST: manifest("outer", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", page="../s.json"))}),
            "page not html": dict(coded, **{MANIFEST: manifest("not-html", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", page="index.js")), "stations/s/index.js": "1"}),
            "page a number": dict(coded, **{MANIFEST: manifest("page-num", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", page=5))}),
            "page with a backslash": dict(coded, **{MANIFEST: manifest("slashed", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", page="a\\index.html"))}),
            "page with an empty part": dict(coded, **{MANIFEST: manifest("emptied", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", page="a//index.html"))}),
            "asks the unknown": dict(coded, **{MANIFEST: manifest("asker", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", asks=["files.read"]))}),
            "asks a number": dict(coded, **{MANIFEST: manifest("asker-n", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", asks=[3]))}),
            "asks not a list": dict(coded, **{MANIFEST: manifest("asker-s", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="s", asks="notify"))}),
            "two of one name": dict(coded, **{MANIFEST: manifest("twice-st", permissions=["code"]), "stations/t.json": json.dumps(dict(station, name="s"))}),
            "bad name": dict(coded, **{MANIFEST: manifest("bad-name", permissions=["code"]), "stations/s.json": json.dumps(dict(station, name="S S"))}),
            "not an object": dict(coded, **{MANIFEST: manifest("listy", permissions=["code"]), "stations/s.json": "[]"}),
            "not json": dict(coded, **{MANIFEST: manifest("broken", permissions=["code"]), "stations/s.json": "{"}),
            "a page file of another kind": dict(coded, **{MANIFEST: manifest("exe", permissions=["code"]), "stations/s/run.exe": "x"}),
            "too deep": dict(coded, **{MANIFEST: manifest("deep", permissions=["code"]), "stations/s/a/b/c/d/e/f/g.js": "1"}),
            "unknown icon and doubled asks": dict(coded, **{MANIFEST: manifest("iconic", permissions=["code"]),
                                                          "stations/s.json": json.dumps(dict(station, name="s", icon="rocket", asks=["notify", "notify"]))}),
        }
        for name, files in wrong.items():
            got = self.stage(zipped(files), name)
            if got:
                self.cancel(got)

    def test_nodes_of_the_pass_are_checked_as_the_engine_checks_them(self):
        """Stage 6: a sampling option whose place is one of the pass is code alone; the server
        takes and refuses it as the engine does."""
        self.start()
        code = "def picture(image, settings, ctx):\n    return image\n"
        node = {"name": "invert", "label": "Invert", "code": "nodes.py", "place": "picture"}
        good = {MANIFEST: manifest("pass-kit", name="Pass kit", permissions=["code"]), "sampling/invert.json": json.dumps(node),
                "sampling/start.json": json.dumps(dict(node, name="start", place="start")), "sampling/nodes.py": code}
        tokens = self.stage(zipped(good))
        self.confirm(tokens, trust=True)
        self.listed()
        wrong = {
            "a core node in the pass": {MANIFEST: manifest("core-pass", permissions=["code"]),
                                        "sampling/c.json": json.dumps({"name": "c", "node": "nodes_cfg.CFGZeroStar", "place": "end"})},
            "a place that is not": dict(good, **{MANIFEST: manifest("nowhere", permissions=["code"]),
                                                 "sampling/invert.json": json.dumps(dict(node, place="after"))}),
            "a place that is a number": dict(good, **{MANIFEST: manifest("numbered", permissions=["code"]),
                                                      "sampling/invert.json": json.dumps(dict(node, place=3))}),
            "both node and code in the pass": dict(good, **{MANIFEST: manifest("both", permissions=["code"]),
                                                            "sampling/invert.json": json.dumps(dict(node, node="nodes_cfg.CFGZeroStar"))}),
        }
        for name, files in wrong.items():
            got = self.stage(zipped(files), name)
            if got:
                self.cancel(got)

    def test_a_stations_page_is_served_only_while_on_and_trusted(self):
        """Stage 5: the server alone serves a station's page, file by file, kept in its folder,
        with a policy that lets it reach nothing."""
        self.start()
        station = {"name": "board", "label": "Board", "asks": ["notify"]}
        files = {MANIFEST: manifest("board-kit", permissions=["code"]), "stations/board.json": json.dumps(station),
                 "stations/board/index.html": "<p>hi</p>", "stations/board/js/app.mjs": "export {}", "stations/board/a b.css": "p{}",
                 "stations/board/pic.png": "png", "cards.csv": "x"}
        del files["cards.csv"]
        tokens = self.stage(zipped(files))
        base = "/addons/board-kit/station/board/"
        self.assertEqual(self.ask("GET", base + "index.html")[0], 404)  # not added yet
        self.confirm(tokens, trust=True)
        status, headers, data = self.ask("GET", base + "index.html")
        self.assertEqual((status, data), (200, b"<p>hi</p>"))
        self.assertEqual(headers["content-type"], "text/html; charset=utf-8")
        self.assertIn("connect-src 'none'", headers["content-security-policy"])
        self.assertEqual(headers["access-control-allow-origin"], "null")
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        self.assertEqual(self.ask("GET", base + "js/app.mjs")[1]["content-type"], "text/javascript; charset=utf-8")
        self.assertEqual(self.ask("GET", base + "a%20b.css")[0], 200)
        self.assertEqual(self.ask("GET", base + "pic.png")[1]["content-type"], "image/png")
        for path in (base + "nothing.html", base + "..%2Fboard.json", base + "js/..%2F..%2Fboard.json", base + "%2E%2E/board.json",
                     base + "js%5Capp.mjs", base + "index.html%00", "/addons/board-kit/station/none/index.html",
                     "/addons/BOARD-KIT/station/board/index.html", "/addons/board-kit/station/board%2F..%2F/index.html",
                     "/addons/board-kit/station/board/", base + "C:index.html", "/addons/board-kit/station/../board.json"):
            self.assertEqual(self.ask("GET", path)[0], 404, path)
        self.switch({"id": "board-kit", "on": False})
        self.assertEqual(self.ask("GET", base + "index.html")[0], 404)
        self.switch({"id": "board-kit", "on": True})
        self.assertEqual(self.ask("GET", base + "index.html")[0], 200)
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "addons", "board-kit", "stations", "board", "index.html"), "a", encoding="utf-8") as handle:
                handle.write("<p>changed</p>")
        self.assertEqual(self.ask("GET", base + "index.html")[0], 404)  # changed code is not trusted
        self.switch({"id": "board-kit", "on": True, "trust": True})
        self.assertEqual(self.ask("GET", base + "index.html")[2], b"<p>hi</p><p>changed</p>")

    def test_failed_says_what_the_engine_says(self):
        """An add-on whose sampling option names a node this ComfyUI has not: the engine says
        why it could not be loaded; the server lists the engine's words."""
        self.start()
        files = with_good(**{"sampling/o.json": json.dumps({"name": "missing", "node": "nodes_none.Nothing"})})
        self.confirm(self.stage(zipped(files)))
        answer = self.listed()
        self.assertIn("nodes_none.Nothing", answer["addons"][0]["failed"])
        self.switch({"id": "warm-pack", "on": False})
        self.assertEqual(self.listed()["addons"][0]["failed"], "")

    def test_one_that_broke_the_start_is_switched_off_for_the_engine(self):
        """[ADDON-007] The add-ons are the server's: the engine that left one out asks it to switch that one off."""
        self.key = "k" * 32
        self.put("one-pack", {MANIFEST: manifest("one-pack"), "luts/a.cube": cube(2)}, on=True)
        self.start()
        ask = lambda key: urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/worker/addons/stopped" % self.port,  # noqa: E731
                                                 data=b'{"id": "one-pack"}', headers={"x-nyxd-worker-key": key, "Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError):
            urllib.request.urlopen(ask("another"), timeout=60)
        self.assertTrue(json.loads(self.ask("GET", "/addons")[2].decode("utf-8"))["addons"][0]["on"])
        with urllib.request.urlopen(ask(self.key), timeout=60) as answer:
            self.assertEqual(answer.status, 200)
        self.assertFalse(json.loads(self.ask("GET", "/addons")[2].decode("utf-8"))["addons"][0]["on"])
        # The whole way: a mark left by an engine that ended, and the next engine under the server.
        self.assertEqual(self.ask("POST", "/addons/switch", {"id": "one-pack", "on": True})[0], 200)
        with open(os.path.join(self.server_folder, "addons-loading.json"), "w") as handle:
            handle.write('{"loading": "one-pack", "stopped": []}')
        jobs.SERVER = ("http://127.0.0.1:%d" % self.port, self.key)
        try:
            works = web.Works(FakeHost(), self.server_folder)
        finally:
            jobs.SERVER = None
        self.addCleanup(works.library.close)
        self.addCleanup(works.queue.close)
        self.assertEqual(works.answer_options()[1]["stoppedAddons"], [works.addons._name("one-pack")])
        self.assertFalse(json.loads(self.ask("GET", "/addons")[2].decode("utf-8"))["addons"][0]["on"])
        self.assertIn("so it was switched off", works.addons.failed["one-pack"])

    def test_switching(self):
        self.put("hand-pack", {MANIFEST: manifest("hand-pack", name="By hand"), "luts/a.cube": cube(2)})
        self.put("wrong-pack", {MANIFEST: manifest("other-id"), "luts/a.cube": cube(2)})
        self.put("broken-pack", {MANIFEST: manifest("broken-pack"), "luts/a.cube": "LUT_3D_SIZE 2\n"})
        self.put("exe-pack", {MANIFEST: manifest("exe-pack"), "run.exe": "x"})
        self.start()
        self.listed()
        for body in [{"id": "hand-pack", "on": True}, {"id": "hand-pack", "on": True}, {"id": "hand-pack", "on": "yes"}, {"id": "hand-pack"},
                     {"id": "hand-pack", "on": 1}, {"id": "hand-pack", "on": True}, {"id": "hand-pack", "on": False}, {"id": "hand-pack", "on": False},
                     {"id": "wrong-pack", "on": True}, {"id": "other-id", "on": True}, {"id": "broken-pack", "on": True}, {"id": "exe-pack", "on": True},
                     {"id": "exe-pack", "on": False}, {"id": "nope", "on": True}, {"id": "nope", "on": False}, {"id": "HAND-PACK", "on": True},
                     {"id": "../hand-pack", "on": True}, {"id": ".incoming", "on": True}, {"id": 5, "on": True}, {"id": None, "on": True},
                     {"id": ["hand-pack"], "on": True}, {"on": True}, {}]:
            self.switch(body)
        for raw in (b"not json", b"[1]", b""):
            self.switch(None, raw)

    def test_removing(self):
        self.put("one-pack", {MANIFEST: manifest("one-pack"), "luts/a.cube": cube(2)}, on=True)
        self.put("two-pack", {MANIFEST: manifest("two-pack"), "luts/sub/deep.txt": "x"})
        self.start()
        for body in [{"id": "nope"}, {"id": 5}, {"id": None}, {}, {"id": "ONE-PACK"}, {"id": "../one-pack"}, {"id": ".incoming"},
                     {"id": "one-pack"}, {"id": "one-pack"}, {"id": "two-pack"}]:
            self.remove(body)
        for raw in (b"not json", b"[]", b""):
            self.remove(None, raw)
        self.assertEqual(sorted(os.listdir(os.path.join(self.server_folder, "addons"))), [])

    def test_removing_one_that_is_waiting_to_be_replaced(self):
        self.start()
        self.confirm(self.stage(zipped(GOOD)))
        waiting = self.stage(zipped(with_good(**{MANIFEST: manifest(version="9")})))
        self.remove({"id": "warm-pack"})
        self.confirm(waiting)  # comes in anew
        self.listed()


class ChangeTest(Both):
    """What a change of the add-ons leaves behind, in the server's own folder. The engine's words on what
    could not be loaded are read from the code that lies there."""

    def setUp(self):
        Both.setUp(self)
        self.bin = {"NYXD_BIN": os.path.join(self.root, "bin")}

    def start(self, copy_folder=True):
        Both.start(self, copy_folder)
        test = self

        class Failed(object):
            @property
            def failed(self):
                found = {}
                for addon_id in test.kept().get("on", []):
                    path = os.path.join(test.server_folder, "addons", addon_id, "adjust", "step.py")
                    if os.path.exists(path) and "def apply" not in io.open(path, encoding="utf-8").read():
                        found[addon_id] = "Its code adjust/step.py could not be loaded: no apply."
                return found

        works = self.works
        self.addCleanup(works.library.close)
        self.works = type("Stand", (object,), {"addons": Failed(), "library": works.library})()

    def kept(self):
        with io.open(os.path.join(self.server_folder, "addons.json"), encoding="utf-8") as handle:
            return json.load(handle)

    def post(self, path, **body):
        status, _headers, data = self.ask("POST", "/addons/" + path, body)
        return status, json.loads(data.decode("utf-8"))

    def give(self, version="1.0", code="def apply(image, settings, ctx):\n    return image\n", addon_id="light-kit"):
        """An archive with a step of Adjust staged and confirmed."""
        data = zipped({MANIFEST: manifest(addon_id, name="Light kit", version=version, permissions=["code"]), "adjust/step.py": code,
                       "adjust/step.json": json.dumps({"name": "step", "code": "step.py", "settings": {"s": {"default": 0, "min": 0, "max": 2}}})})
        status, _headers, raw = self.ask("POST", "/addons/stage", raw=data)
        self.assertEqual(status, 200, raw)
        return self.post("confirm", token=json.loads(raw.decode("utf-8"))["token"], trust=True)

    def row(self, addon_id="light-kit"):
        rows = json.loads(self.ask("GET", "/addons")[2].decode("utf-8"))["addons"]
        found = next((one for one in rows if one["id"] == addon_id), None)
        return found and (found["version"], found["on"], found["trusted"], found["failed"])

    def put_in(self, name, text):
        with io.open(os.path.join(self.server_folder, "addons", "light-kit", name), "w", encoding="utf-8") as handle:
            handle.write(text)

    def places(self, *parts):
        place = os.path.join(self.root, *parts)
        return sorted(os.listdir(place)) if os.path.isdir(place) else []

    def test_a_choice_that_was_not_written_is_not_said_to_be_made(self):
        """[ADDON-023] Switching, adding and deleting answered success when addons.json could not be written."""
        self.start()
        self.assertEqual(self.give()[0], 200)
        before = self.kept()
        blocked = os.path.join(self.server_folder, "addons.json.tmp")
        os.mkdir(blocked)
        for status, answer in (self.post("switch", id="light-kit", on=False), self.post("remove", id="light-kit"), self.give("2.0"), self.give(addon_id="new-kit")):
            self.assertEqual((status, answer.get("error")), (400, "The choice could not be saved."))
        self.assertEqual((self.kept(), self.row()), (before, ("1.0", True, True, "")))
        self.assertIsNone(self.row("new-kit"))
        self.assertEqual(self.places("server", "addons"), [".incoming", "light-kit"])
        self.assertEqual(self.places("server", "addons", ".incoming"), [])
        os.rmdir(blocked)
        self.assertEqual(self.post("switch", id="light-kit", on=False)[0], 200)
        self.assertEqual(self.row(), ("1.0", False, True, ""))

    def test_an_update_keeps_what_was_off_off(self):
        """[ADDON-024] An update switched on an add-on that the user had switched off."""
        self.start()
        self.give()
        self.assertEqual(self.row(), ("1.0", True, True, ""))  # a first installation is switched on
        self.post("switch", id="light-kit", on=False)
        status, answer = self.give("2.0")
        self.assertEqual((status, self.row(), answer.get("former")), (200, ("2.0", False, True, ""), "bin"))
        self.post("switch", id="light-kit", on=True)
        self.assertEqual((self.give("3.0")[0], self.row()), (200, ("3.0", True, True, "")))

    def test_a_version_that_does_not_load_gives_its_place_back(self):
        """[ADDON-025] An update whose code could not be loaded left the user with neither version."""
        self.start()
        self.give()
        before = self.kept()
        status, answer = self.give("2.0", "def other():\n    pass\n")
        self.assertEqual(status, 400)
        self.assertEqual(answer["error"], "Version 2.0 of “Light kit” does not work here (Its code adjust/step.py could not be loaded: no apply), so version 1.0 is back as it was.")
        self.assertEqual((self.kept(), self.row()), (before, ("1.0", True, True, "")))
        self.assertEqual((self.places("server", "addons"), self.places("server", "addons", ".incoming")), ([".incoming", "light-kit"], []))
        # One that did not work before the update either does not come back: the new one says what is wrong.
        self.give(code="x = 1\n", addon_id="bad-kit")
        self.assertEqual(self.give("2.0", "y = 1\n", "bad-kit")[0], 200)
        self.assertEqual(self.row("bad-kit")[0], "2.0")

    def test_what_the_user_had_put_into_it_is_not_lost(self):
        """[ADDON-026] An update deleted the former folder for good, the user's own files in it too."""
        self.start()
        self.give()
        self.put_in("my notes.txt", "mine")
        former = self.give("2.0")[1].get("former")
        with io.open(os.path.join(self.root, "bin", "light-kit 1.0", "my notes.txt"), encoding="utf-8") as handle:
            self.assertEqual((handle.read(), former), ("mine", "bin"))
        self.assertEqual(self.places("server", "addons"), [".incoming", "light-kit"])
        # A disk without a bin: kept beside the add-ons, each under a name of its own.
        self.stop()
        self.bin = {"NYXD_NO_BIN": "1"}
        self.start(copy_folder=False)
        self.put_in("my notes.txt", "more")
        self.assertEqual(self.give("3.0")[1]["former"], "kept")
        self.give("2.0")
        self.give("3.0")
        self.assertEqual(self.places("server", "addons", "former versions"), ["light-kit 2.0", "light-kit 2.0 (2)", "light-kit 3.0"])
        self.assertEqual(self.places("server", "addons", "former versions", "light-kit 2.0"), ["adjust", "my notes.txt", MANIFEST])
        self.assertEqual(self.row(), ("3.0", True, True, ""))
        # The app stopped with the former one moved out and the new one not in yet: it goes back.
        self.stop()
        place = os.path.join(self.server_folder, "addons", ".incoming", "a" * 32)
        os.makedirs(place)
        os.rename(os.path.join(self.server_folder, "addons", "light-kit"), os.path.join(place, "old"))
        self.start(copy_folder=False)
        self.assertEqual(self.row(), ("3.0", True, True, ""))


class ListTest(Both):
    def test_folders_put_in_by_hand(self):
        self.put("good-pack", {MANIFEST: manifest("good-pack", name=u"Тёплый"), "luts/a.cube": cube(2), "cover.webp": b"RIFFwebp"}, on=True)
        self.put("off-pack", {MANIFEST: manifest("off-pack"), "cover.jpeg": b"\xff\xd8jpeg"})
        self.put("wrong-pack", {MANIFEST: manifest("other-pack")}, on=True)
        self.put("no-manifest", {"luts/a.cube": cube(2)}, on=True)
        self.put("bad-lut", {MANIFEST: manifest("bad-lut"), "luts/a.cube": "x"}, on=True)
        for name in ("Upper", "a", "-dash", "under_score", "x" * 64, u"ünï"):
            self.put(name, {MANIFEST: manifest(name)})
        with io.open(os.path.join(self.engine_folder, "addons", "file-pack"), "wb") as handle:
            handle.write(b"a file, not a folder")
        # The state names add-ons that are not here, others twice, and junk.
        self.state(on=["good-pack", "wrong-pack", "no-manifest", "bad-lut", "ghost-pack", "good-pack", 5, None], trusted={"good-pack": "abc", "x": 5})
        self.start()
        self.listed()
        for addon_id in ("good-pack", "off-pack", "wrong-pack", "no-manifest", "ghost-pack", "Upper", "file-pack", "..", "%2e%2e", "a"):
            self.cover(addon_id)
        for path in ("/addons/..%2Fgood-pack/cover", "/addons/good-pack%2F..%2F..%2Fsecret/cover", "/addons/good-pack%5Ccover.webp/cover"):
            status, _headers, data = self.ask("GET", path)
            self.assertEqual((status, json.loads(data.decode("utf-8"))), (404, {"error": "There is no such thing here."}), path)

    def test_covers(self):
        self.put("png-pack", {MANIFEST: manifest("png-pack"), "cover.png": b"\x89PNG one", "cover.jpg": b"\xff\xd8 two", "cover.webp": b"RIFF three"})
        self.put("jpg-pack", {MANIFEST: manifest("jpg-pack"), "cover.jpg": b"\xff\xd8 jpg", "cover.webp": b"RIFF"})
        self.put("upper-pack", {MANIFEST: manifest("upper-pack"), "COVER.WEBP": b"RIFF upper"})
        self.put("none-pack", {MANIFEST: manifest("none-pack"), "cover.gif": b"GIF89a", "covers.png": b"x"})
        self.put("empty-pack", {MANIFEST: manifest("empty-pack"), "cover.png": b""})
        self.put("dir-pack", {MANIFEST: manifest("dir-pack"), "cover.png/inside.txt": "x"})
        self.start()
        for addon_id in ("png-pack", "jpg-pack", "upper-pack", "none-pack", "empty-pack", "dir-pack", "nope-pack"):
            self.cover(addon_id)
        self.listed()

    def test_the_state_and_folders_at_start(self):
        """At start both drop what was being added and remove the add-ons marked to be removed
        (the server always; the engine only when it runs without the server)."""
        self.put("gone-pack", {MANIFEST: manifest("gone-pack")}, on=True)
        self.put("kept-pack", {MANIFEST: manifest("kept-pack")}, on=True)
        os.makedirs(os.path.join(self.engine_folder, "addons", ".incoming", "a" * 32, "addon"))
        state = self.read_state()
        state["remove"] = ["gone-pack", "../kept-pack", "never-here"]
        self.state(**dict((key, value) for key, value in state.items() if key != "version"))
        self.start()
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "addons", "gone-pack")))
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "addons", ".incoming", "a" * 32)))
        self.same_files("start")
        self.listed()

    def test_states_that_cannot_be_read(self):
        for raw in (b"", b"{", b"[]", b"null", b'{"on": "good-pack"}', b'{"on": {"good-pack": 1}}', b'{"remove": 5, "trusted": []}',
                    b"\xef\xbb\xbf" + json.dumps({"on": ["good-pack"]}).encode("utf-8")):
            self.put("good-pack", {MANIFEST: manifest("good-pack"), "luts/a.cube": cube(2)})
            with io.open(os.path.join(self.engine_folder, "addons.json"), "wb") as handle:
                handle.write(raw)
            self.start()
            self.listed()
            self.switch({"id": "good-pack", "on": True})
            self.stop()
            shutil.rmtree(self.engine_folder)
            shutil.rmtree(self.server_folder)

    def test_links_in_and_of_add_ons(self):
        """A junction (no rights needed to make one on Windows) as an add-on's folder hides it;
        one inside an add-on makes it one that cannot be read."""
        if os.name != "nt":
            self.skipTest("junctions are Windows'")
        target = os.path.join(self.root, "target")
        os.makedirs(os.path.join(target, "luts"))
        with io.open(os.path.join(target, MANIFEST), "w", encoding="utf-8") as handle:
            handle.write(manifest("linked-pack"))
        self.put("holder-pack", {MANIFEST: manifest("holder-pack")}, on=True)
        self.state(on=["holder-pack", "linked-pack"])
        self.start()
        for folder in (self.engine_folder, self.server_folder):
            for link, to in ((os.path.join(folder, "addons", "linked-pack"), target), (os.path.join(folder, "addons", "holder-pack", "luts"), os.path.join(target, "luts"))):
                made = subprocess.run(["cmd", "/c", "mklink", "/J", link, to], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if made.returncode != 0:
                    self.skipTest("no junction could be made")
        answer = self.listed()
        self.assertEqual([one["id"] for one in answer["addons"]], ["holder-pack"])
        self.assertIn("link", answer["addons"][0]["problem"])
        self.switch({"id": "linked-pack", "on": True})
        self.switch({"id": "holder-pack", "on": True})
        for folder in (self.engine_folder, self.server_folder):
            for link in (os.path.join(folder, "addons", "linked-pack"), os.path.join(folder, "addons", "holder-pack", "luts")):
                os.rmdir(link)
        self.assertTrue(os.path.isfile(os.path.join(target, MANIFEST)), "the junction's target is left alone")


class RouteTest(unittest.TestCase):
    def test_the_engine_no_longer_answers_them(self):
        works = web.Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-addons-routes-"))
        try:
            paths = [(route[0], route[1]) for route in web.routes(works, {})]
            for gone in (("GET", "/addons"), ("GET", "/addons/{id}/cover"), ("POST", "/addons/stage"), ("POST", "/addons/confirm"),
                         ("POST", "/addons/cancel"), ("POST", "/addons/switch"), ("POST", "/addons/remove")):
                self.assertNotIn(gone, paths)
            self.assertIn(("GET", "/worker/addons/failed"), paths)
            self.assertIn(("POST", "/worker/addons/changed"), paths)
        finally:
            works.library.close()
            shutil.rmtree(works.folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
