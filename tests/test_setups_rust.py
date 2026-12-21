"""The app's server (app/server, setups.rs) answers the setups' routes as the engine's own code
(setups.py, Works.answer_setup*) does.

Each test builds a data folder with the engine's Setups, rich in corners (setups of add-ons on
and off, files that are not setups, broken and too big ones, a setup of a later version),
copies it, and puts the same questions to the engine on one copy and to nyxd-serve on the
other: the answers must be the same JSON, and the folders the same files after.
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

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, lowered, setUpModule  # noqa: E402,F401

from nyxdiffusion import setups, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

MARK = setups.MARK


def setup(name, created, **more):
    given = {"kind": MARK, "version": 1, "name": name, "note": "", "created": created, "known": ["pick", "fix"],
             "places": {"top": {"order": ["fix", "pick"], "hidden": []}}}
    given.update(more)
    return given


def addon(folder, addon_id, name, on, files):
    place = os.path.join(folder, "addons", addon_id)
    os.makedirs(os.path.join(place, "setups"))
    with io.open(os.path.join(place, "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
        json.dump({"id": addon_id, "api": 1, "name": name, "version": "1.0"}, handle)
    for file_name, given in files.items():
        with io.open(os.path.join(place, "setups", file_name), "wb") as handle:
            handle.write(given if isinstance(given, bytes) else json.dumps(given).encode("utf-8"))
    if on:
        state = os.path.join(folder, "addons.json")
        listed = json.load(io.open(state, encoding="utf-8"))["on"] if os.path.exists(state) else []
        with io.open(state, "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "on": listed + [addon_id]}, handle)


def files_of(folder):
    """Every file of the setups, by its path inside the folder, with its bytes."""
    found = {}
    for name in ["setup.json"] + [os.path.join("setups", one) for one in sorted(os.listdir(os.path.join(folder, "setups")))
                                  if os.path.isdir(os.path.join(folder, "setups"))]:
        path = os.path.join(folder, name)
        if os.path.isfile(path):
            with io.open(path, "rb") as handle:
                data = handle.read()
            try:  # setups as JSON (any_time leaves their times out), and byte for byte below
                found[name.replace("\\", "/")] = (json.loads(data.decode("utf-8")), data)
            except ValueError:
                found[name.replace("\\", "/")] = (None, data)
    return found


def untimed(value):
    """The value with the time of every setup in it left out."""
    if isinstance(value, dict):
        return dict((key, 0 if key == "created" and value.get("kind") == MARK else untimed(one)) for key, one in value.items())
    if isinstance(value, (list, tuple)):
        return [untimed(one) for one in value]
    return value


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-setups-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.process = None

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if getattr(self, "works", None) is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def start(self):
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(FakeHost(), self.engine_folder)
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def ask(self, method, path, body=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        try:
            with urllib.request.urlopen(request, timeout=30) as answer:
                return answer.status, lowered(answer.headers), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, lowered(error.headers), error.read()

    def same(self, expected, method, path, body=None, raw=None, any_time=False):
        """The server's answer is the engine's; a setup made new gets the engine's id on both.
        any_time: a setup sent without a time of its own is given the time it is kept, which
        is not the same on both."""
        status, headers, data = self.ask(method, path, body, raw)
        answer = json.loads(data.decode("utf-8"))
        made = (expected[1].get("saved") or {}).get("id")
        if made and isinstance(answer.get("saved"), dict):
            mine = answer["saved"]["id"]
            os.replace(os.path.join(self.server_folder, "setups", mine + ".json"), os.path.join(self.server_folder, "setups", made + ".json"))
            answer = json.loads(json.dumps(answer).replace(mine, made))
            # The list was answered before the file was renamed: the engine's order.
            answer["setups"] = json.loads(self.ask("GET", "/setups")[2])["setups"]
        timeless = untimed if any_time else (lambda value: value)
        self.assertEqual(timeless((status, answer)), timeless(expected), "%s %s %r" % (method, path, body if raw is None else raw[:80]))
        self.assertEqual(headers.get("cache-control"), "no-store")
        server, engine = files_of(self.server_folder), files_of(self.engine_folder)
        self.assertEqual(timeless(dict((name, read) for name, (read, _data) in server.items())),
                         timeless(dict((name, read) for name, (read, _data) in engine.items())), "the files after %s %s" % (method, path))
        if not any_time:
            self.assertEqual(server, engine, "byte for byte after %s %s" % (method, path))
        return answer


def build(folder):
    saved = setups.Setups(folder)
    ids = {}
    ids["old"] = saved.save(setup("Old one", 100))["id"]
    ids["new"] = saved.save(setup("  Newest фото \U0001F30A ", 300.5, note="n" * 700, start="compose"))["id"]
    ids["same"] = saved.save(setup("Same time A", 200))["id"]
    ids["same2"] = saved.save(setup("Same time B", 200))["id"]
    os.makedirs(os.path.join(folder, "setups"), exist_ok=True)
    for name, data in (("notes.txt", b"x"), ("abc.json", json.dumps(setup("short id", 1)).encode()),
                       ("0" * 32 + ".json.tmp", b"{}"), ("f" * 32 + ".json", b"{broken"),
                       ("e" * 32 + ".json", json.dumps(setup("too big", 5, note="x" * 70000)).encode()),
                       ("d" * 32 + ".json", json.dumps({"kind": "nyxdiffusion-recipe"}).encode()),
                       ("c" * 32 + ".json", b"\xef\xbb\xbf" + json.dumps(setup("with a BOM", 50)).encode()),
                       ("b" * 32 + ".json", json.dumps(setup("later version", 60, version=7, extra=[1])).encode()),
                       ("A" * 32 + ".json", json.dumps(setup("upper case id", 70)).encode())):
        with io.open(os.path.join(folder, "setups", name), "wb") as handle:
            handle.write(data)
    addon(folder, "pack-one", "Pack One", True, {"Wide.JSON": setup("Wide", 10), "broken.json": b"[", "z.txt": b"no"})
    addon(folder, "pack-two", "Pack Two", True, {"wide.json": setup("Wide too", 400)})
    addon(folder, "pack-off", "Pack Off", False, {"hidden.json": setup("Hidden", 999)})
    return ids


class SameAnswersTest(Both):
    def test_reading(self):
        build(self.engine_folder)
        self.start()
        self.same(self.works.answer_setup(), "GET", "/setup")
        self.same(self.works.answer_setups(), "GET", "/setups")
        # Four saved, one with a BOM, one of a later version, one of each add-on that is on.
        names = [one["name"] for one in self.works.answer_setups()[1]["setups"]]
        names[1:3] = sorted(names[1:3])  # two of one time: in the order of their files' names
        self.assertEqual(names, [u"Newest \u0444\u043e\u0442\u043e \U0001F30A", "Same time A", "Same time B", "Old one",
                                 "later version", "with a BOM", "Wide", "Wide too"])

    def test_using_and_setting(self):
        ids = build(self.engine_folder)
        self.start()
        listed = self.works.answer_setups()[1]["setups"]
        from_addon = next(one["id"] for one in listed if one.get("addon") == "Pack Two")
        bodies = [
            {"id": ids["new"]}, {"id": from_addon}, {"id": "nope"}, {"id": "../setup"}, {"id": None}, {"id": 5}, {"id": True}, {},
            {"id": "f" * 32}, {"id": ids["old"] + "\n"},
        ]
        for body in bodies:
            self.same(self.works.answer_setup_use(body), "POST", "/setups/use", body)
            self.same(self.works.answer_setup(), "GET", "/setup")
        for body in [{"setup": setup("Set", 7, start="Bad", known=["a"] * 200 + ["b"], places=dict(("p%d" % n, {"columns": n % 3, "order": ["x", 1, "x"]}) for n in range(20)))},
                     {"setup": setup("columns", 8, places={"a": {"columns": True}, "b": {"columns": 2.0}, "c": {"columns": False}, "d": []})},
                     {"setup": {"kind": "other"}}, {"setup": "text"}, {"setup": [1]}, {"setup": dict(setup("odd", "yesterday", known="pick"), name=7, note=None)},
                     {"setup": setup("\u001f\u00a0 Spaced\u3000 \t", True)}, {"setup": None}, {},
                     # Pinned stations of add-ons: kept in order, each once, their words cut and trimmed.
                     {"setup": setup("pins", 9, addonPins=[
                         {"addon": "sheet-kit", "name": "contact-sheet", "label": " Contact sheet\u3000", "from": "Sheet kit"},
                         {"addon": "sheet-kit", "name": "contact-sheet", "label": "again"},
                         {"addon": "x", "name": "one"}, {"addon": "Bad", "name": "a"}, {"addon": "ok-kit", "name": "Upper"},
                         {"addon": "ok-kit", "name": "b", "label": "L" * 60, "from": 5}, "text", 3, None,
                     ] + [{"addon": "many-kit", "name": "s%d" % n} for n in range(50)])},
                     {"setup": setup("no pins", 10, addonPins="sheet-kit")}, {"setup": setup("empty pins", 11, addonPins=[])}]:
            timed = isinstance(body.get("setup"), dict) and isinstance(body["setup"].get("created"), (int, float)) and body["setup"]["created"] is not True
            self.same(self.works.answer_setup_set(body), "POST", "/setup", body, any_time=not timed)
        for raw in (b"not json", b"[1]", b"", b"\xef\xbb\xbf{}", b"null"):
            self.same(self.works.answer_setup_set({}), "POST", "/setup", raw=raw)

    def test_saving_renaming_and_deleting(self):
        ids = build(self.engine_folder)
        self.start()
        listed = self.works.answer_setups()[1]["setups"]
        from_addon = next(one["id"] for one in listed if one.get("addon") == "Pack One")
        for body in [{"setup": setup("Kept", 500)}, {"setup": {"kind": "nope"}}, {}, {"setup": setup("Kept", 500, places=[])}]:
            self.same(self.works.answer_setup_save(body), "POST", "/setups/save", body)
        for body in [{"id": ids["old"], "name": "  Renamed ", "note": "a note"}, {"id": ids["old"], "name": 5, "note": None},
                     {"id": from_addon, "name": "Mine now"}, {"id": "nope", "name": "x"}, {"id": ids["same"]}]:
            self.same(self.works.answer_setup_rename(body), "POST", "/setups/rename", body)
        other_addon = next(one["id"] for one in listed if one.get("addon") == "Pack Two")
        for body in [{"id": ids["same2"]}, {"id": ids["same2"]}, {"id": other_addon}, {"id": from_addon}, {"id": from_addon},
                     {"id": "nope"}, {"id": "f" * 32}, {"id": ""}, {}]:
            self.same(self.works.answer_setup_delete(body), "POST", "/setups/delete", body)

    def test_files_in_and_out(self):
        ids = build(self.engine_folder)
        self.start()
        for data in [json.dumps(setup("Imported", 600)).encode(), b"\xef\xbb\xbf" + json.dumps(setup("BOM", 601)).encode(), b"",
                     b"x" * (setups.MAX_FILE + 1), b"\xff\xfe", b"[1, 2]", b"null", json.dumps({"kind": "nyxdiffusion-recipe"}).encode(),
                     json.dumps(setup("Big but fits", 602, note="y" * 500)).encode()]:
            self.same(self.works.answer_setup_import(data), "POST", "/setups/import", raw=data)
        listed = self.works.answer_setups()[1]["setups"]
        for one in listed + [{"id": "nope"}, {"id": "f" * 32}]:
            expected = self.works.setup_file(one["id"])
            status, headers, data = self.ask("GET", "/setups/%s/file" % one["id"])
            if expected is None:
                self.assertEqual((status, json.loads(data)), (404, {"error": "There is no such thing here."}))
                continue
            self.assertEqual((status, headers.get("content-disposition"), headers.get("content-type")),
                             (200, 'attachment; filename="%s"' % expected[0], "application/json"))
            self.assertEqual(data, expected[1], "the same bytes")
        self.assertEqual(self.ask("GET", "/setups/%s/file" % ids["new"])[0], 200)


class TogetherTest(Both):
    def test_the_engine_reads_what_the_server_set(self):
        Setups = setups.Setups
        os.makedirs(self.server_folder)
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                status = self.ask("GET", "/setup")[0]
                break
            except OSError:
                time.sleep(0.05)
        self.assertEqual(status, 200)
        engine = Setups(self.server_folder)
        self.assertIsNone(engine.current())
        answer = json.loads(self.ask("POST", "/setup", {"setup": setup("Mine", 9)})[2])
        self.assertEqual(engine.current(), answer["setup"], "the engine's /options reads it")
        self.assertFalse([name for name in os.listdir(self.server_folder) if name.endswith(".tmp")])
        self.ask("POST", "/setup", {"setup": None})
        self.assertIsNone(engine.current())


if __name__ == "__main__":
    unittest.main()
