"""The app's server (app/server, looks.rs) answers Adjust's looks routes as the engine's own code
(adjust.Looks, Works.answer_look*) does, and both keep looks.json together under one lock.

A data folder is built rich in corners (looks of add-ons on and off, broken looks in the file,
names that differ only by case or by Unicode folding), copied, and the same questions are put to
the engine on one copy and to nyxd-serve on the other: the same JSON back, the same file after.
"""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from held_lock import hold  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, lowered, setUpModule  # noqa: E402,F401
from test_adjust_rust import GOOD_PNG, b64  # noqa: E402

from nyxdiffusion import adjust, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

BRUSH = {"name": "Painted", "mask": {"kind": "brush", "map": b64(GOOD_PNG)}}
GRADIENT = {"name": "Sky", "mask": {"kind": "gradient", "from": [0, 0], "to": [0, 1]}, "adjust": {"brightness": 10}}


def stack(amount, parts=()):
    return {"steps": [{"op": "grain", "amount": amount, "size": 1.005}], "parts": list(parts)}


def look(name, amount, created=100.0, parts=()):
    return {"name": name, "stack": stack(amount, parts), "created": created}


def addon(folder, addon_id, name, on, files):
    place = os.path.join(folder, "addons", addon_id)
    os.makedirs(os.path.join(place, "looks"))
    with io.open(os.path.join(place, "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
        json.dump({"id": addon_id, "api": 1, "name": name, "version": "1.0"}, handle)
    for file_name, given in files.items():
        with io.open(os.path.join(place, "looks", file_name), "wb") as handle:
            handle.write(given if isinstance(given, bytes) else json.dumps(given).encode("utf-8"))
    if on:
        state = os.path.join(folder, "addons.json")
        listed = []
        if os.path.exists(state):
            with io.open(state, encoding="utf-8") as handle:
                listed = json.load(handle)["on"]
        with io.open(state, "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "on": listed + [addon_id]}, handle)


def write_looks(folder, given, raw=None):
    with io.open(os.path.join(folder, "looks.json"), "wb") as handle:
        handle.write(raw if raw is not None else json.dumps({"version": 1, "looks": given}, ensure_ascii=False).encode("utf-8"))


def build(folder, own=True):
    if own:
        write_looks(folder, [
            look("Warm", 10, 300.0), look(u"Éclat", 20, 200), look("  spaced  ", 30, 50.5), look("Brushed", 40, 10.0, [BRUSH, GRADIENT]),
            look("Straße", 5, 7.0),
            # Not looks: skipped on reading.
            "text", None, {"name": "", "stack": stack(1)}, {"name": "x" * 41, "stack": stack(1)}, {"name": "Bad stack", "stack": {"v": 2}},
            {"name": 5, "stack": stack(1)}, {"name": "No stack"}, look("Bool time", 1, True) if False else {"name": "Int time", "stack": stack(2), "created": 5},
        ])
    addon(folder, "pack-one", "Pack One", True, {
        "many.json": {"looks": [look("Film", 60), look("warm", 61), look("Broken", 1, parts=[{"name": ""}]), "x"]},
        "one.json": look("Single", 62, parts=[BRUSH]),
        "bom.json": b"\xef\xbb\xbf" + json.dumps(look("With BOM", 63)).encode("utf-8"),
        "broken.json": b"{", "list.json": b"[1]", "notes.txt": b"no",
        "nolooks.json": json.dumps({"looks": "Film"}).encode("utf-8"),
    })
    addon(folder, "pack-two", u"Pack “Two”", True, {"z.json": {"looks": [look("STRASSE", 64), look("Film", 65)]}})
    addon(folder, "pack-off", "Pack Off", False, {"hidden.json": look("Hidden", 66)})


def untimed(value):
    """The value with the time of every look made just now left out."""
    if isinstance(value, dict):
        return dict((key, 0 if key == "created" and "stack" in value else untimed(one)) for key, one in value.items())
    if isinstance(value, list):
        return [untimed(one) for one in value]
    return value


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-looks-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.process = None
        self.works = None

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def start(self, folder=None, copy=True):
        if copy:
            shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(FakeHost(), self.engine_folder)
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", folder or self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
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
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, lowered(answer.headers), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, lowered(error.headers), error.read()

    def file(self, folder):
        path = os.path.join(folder, "looks.json")
        if not os.path.exists(path):
            return None
        with io.open(path, "rb") as handle:
            return handle.read()

    def same(self, expected, method, path, body=None, raw=None, any_time=False):
        """The server's answer is the engine's, key for key in the same order, and so is the file
        after. any_time: a look made now has a time of its own on each; the engine's file is
        then copied over the server's, so that what follows compares byte for byte again."""
        status, headers, data = self.ask(method, path, body, raw)
        answer = json.loads(data.decode("utf-8"))
        timeless = untimed if any_time else (lambda value: value)
        where = "%s %s %r" % (method, path, body if raw is None else raw[:80])
        self.assertEqual(json.dumps(timeless([status, answer]), ensure_ascii=False), json.dumps(timeless(list(expected)), ensure_ascii=False), where)
        self.assertEqual(headers.get("cache-control"), "no-store")
        server, engine = self.file(self.server_folder), self.file(self.engine_folder)
        if any_time and server is not None and engine is not None:
            self.assertEqual(untimed(json.loads(server.decode("utf-8"))), untimed(json.loads(engine.decode("utf-8"))), "the file after " + where)
            shutil.copyfile(os.path.join(self.engine_folder, "looks.json"), os.path.join(self.server_folder, "looks.json"))
        else:
            self.assertEqual(server, engine, "the file byte for byte after " + where)
        for folder in (self.server_folder, self.engine_folder):
            self.assertEqual(sorted(name for name in os.listdir(folder) if name.startswith("looks") and ".damaged" not in name), ["looks.json"] if engine is not None else [],
                             "no lock or temporary file is left after " + where)
        return answer


class SameAnswersTest(Both):
    def test_reading(self):
        build(self.engine_folder)
        self.start()
        answer = self.same(self.works.answer_looks(), "GET", "/adjust/looks")
        names = [(one["name"], one.get("addon")) for one in answer["looks"]]
        # Sorted by their folded names (by code point: an accented letter after every ASCII one),
        # an own look before an add-on's of the same name, add-ons' brushes taken out, broken
        # looks and those of an add-on that is off left out.
        self.assertEqual(names, [("Brushed", None), ("Film", "Pack One"), ("Int time", None), ("Single", "Pack One"), ("spaced", None),
                                 (u"Straße", None), ("Warm", None), ("With BOM", "Pack One"), (u"Éclat", None)])
        self.assertEqual(next(one for one in answer["looks"] if one["name"] == "Brushed")["stack"]["parts"][0]["name"], "Sky")
        self.assertEqual(next(one for one in answer["looks"] if one["name"] == "Int time")["created"], 5.0)

    def test_files_that_cannot_be_read(self):
        for raw in (None, b"", b"{", b"[]", b"\xef\xbb\xbf" + json.dumps({"looks": [look("A", 1)]}).encode(), b'{"looks": 5}',
                    b'{"looks": {"a": 1}}', b'{"looks": "ab"}', b'"text"', b"\xff\xfe", json.dumps({"looks": [look(u"ф", 1)]}).encode("utf-16")):
            shutil.rmtree(self.engine_folder)
            os.makedirs(self.engine_folder)
            if raw is not None:
                write_looks(self.engine_folder, None, raw)
            build(self.engine_folder, own=False)
            self.start()
            self.same(self.works.answer_looks(), "GET", "/adjust/looks")
            self.tearDown()
            self.setUp()

    def test_saving(self):
        build(self.engine_folder)
        self.start()
        bodies = [
            {"name": "New", "stack": stack(70)}, {"name": "  warm ", "stack": stack(71, [BRUSH, GRADIENT])}, {"name": u"éCLAT", "stack": stack(72)},
            {"name": "STRASSE", "stack": stack(73)}, {"name": "x" * 40, "stack": stack(74)}, {"name": " " + "y" * 40 + " ", "stack": stack(75)},
            {"name": "Film", "stack": stack(76)},  # an add-on's name: kept as one's own, shown instead
            {"name": "x" * 41, "stack": stack(1)}, {"name": "", "stack": stack(1)}, {"name": "　\u001f ", "stack": stack(1)}, {"name": 5, "stack": stack(1)},
            {"stack": stack(1)}, {"name": "No stack"}, {"name": "Newer", "stack": {"v": 2}}, {"name": "Bad", "stack": {"steps": [{"op": "nope"}]}},
            {"name": 7, "stack": {"v": 2}}, {"name": "Empty", "stack": {}}, {},
        ]
        for body in bodies:
            self.same(self.works.answer_look_save(body), "POST", "/adjust/looks/save", body, any_time=True)
        for raw in (b"not json", b"[1]", b"", b"null", b"\xef\xbb\xbf{}"):
            self.same(self.works.answer_look_save({}), "POST", "/adjust/looks/save", raw=raw)

    def test_addon_014_the_steps_of_an_addon_that_is_off_stay_in_the_presets(self):
        """[ADDON-014] With an add-on off, another preset saved, renamed, deleted or put back left
        its steps out of every preset for good. They stay as they are, and work when it is on again."""
        step = {"op": "addon:poster:posterise", "levels": 3, "mode": "soft", "on": False}
        mixed = {"v": 1, "steps": [{"op": "grain", "amount": 10}, step], "parts": []}
        twice = {"v": 1, "steps": [step, dict(step, levels=5)], "parts": []}
        junk = {"v": 1, "steps": [{"op": "addon:poster:posterise", "levels": {"deep": [1]}}, {"op": "addon:../x:y", "levels": 1}], "parts": []}
        write_looks(self.engine_folder, [{"name": "With a step", "stack": mixed, "created": 5.0}, {"name": "Twice", "stack": twice, "created": 6.0},
                                         {"name": "Junk", "stack": junk, "created": 7.0}])
        addon(self.engine_folder, "poster", "Poster kit", False, {"own.json": {"name": "Its own", "stack": mixed}})
        self.start()

        def kept(name):
            return next(one for one in json.loads(self.file(self.server_folder))["looks"] if one["name"] == name)["stack"]["steps"]

        self.same(self.works.answer_look_save({"name": "Other", "stack": stack(4)}), "POST", "/adjust/looks/save", {"name": "Other", "stack": stack(4)}, any_time=True)
        self.assertIn(step, kept("With a step"))
        # What no add-on could have is not read, and stays in the file all the same.
        self.assertEqual(kept("Twice"), twice["steps"])
        self.assertEqual(kept("Junk"), junk["steps"])
        for path, answer, body in (("rename", self.works.answer_look_rename, {"name": "Other", "to": "Another"}),
                                   ("delete", self.works.answer_look_delete, {"name": "Another"})):
            self.same(answer(body), "POST", "/adjust/looks/" + path, body)
            self.assertIn(step, kept("With a step"))
        # The preset itself put on a picture and saved under another name, or deleted and put back.
        body = {"name": "Copy", "stack": mixed}
        self.same(self.works.answer_look_save(body), "POST", "/adjust/looks/save", body, any_time=True)
        self.assertIn(step, kept("Copy"))
        gone = self.same(self.works.answer_look_delete({"name": "Copy"}), "POST", "/adjust/looks/delete", {"name": "Copy"})["deleted"]
        self.same(self.works.answer_look_restore({"look": gone}), "POST", "/adjust/looks/restore", {"look": gone})
        self.assertIn(step, kept("Copy"))
        # It is kept, not drawn: what is put on a picture has no step of it.
        self.assertEqual([one["op"] for one in adjust.clean_stack(mixed)["steps"]], ["grain"])

    def test_addon_014_a_recipe_keeps_them_too(self):
        """[ADDON-014] A recipe's preset, as the looks."""
        from nyxdiffusion import recipes

        step = {"op": "addon:poster:posterise", "levels": 3}
        given = {"kind": "nyxdiffusion-recipe", "version": 1, "name": "R", "request": {"prompt": "a park"}, "look": {"v": 1, "steps": [step], "parts": []}}
        self.assertEqual(recipes.clean(given)["look"]["steps"], [step])
        self.start()
        status, _headers, data = self.ask("POST", "/recipes/import", given)
        self.assertEqual(status, 200, data)
        made = json.loads(data.decode("utf-8"))["recipes"][0]
        self.assertEqual(made["look"]["steps"], [step])
        status, _headers, data = self.ask("POST", "/recipes/rename", {"id": made["id"], "name": "Named anew", "note": ""})
        self.assertEqual(status, 200, data)
        self.assertEqual(json.loads(data.decode("utf-8"))["recipes"][0]["look"]["steps"], [step])

    # Presets this version cannot use: of a newer one, a step it does not know, a setting out of its range.
    UNUSABLE = [
        {"name": "Newer", "stack": {"v": 2, "steps": [{"op": "aurora", "deep": {"a": [1, 2.50]}}]}, "created": 11, "stars": 3},
        {"name": "Unknown step", "stack": {"v": 1, "steps": [{"op": "aurora", "amount": 5}], "parts": []}, "created": 12.0},
        {"name": "Out of range", "stack": {"v": 1, "steps": [{"op": "grain", "amount": 5000}], "parts": []}, "created": 13.0},
        {"name": "n" * 60, "stack": {"v": 2}}, {"stack": {"v": 2}, "title": "no name"}, "text",
    ]

    def test_addon_019_a_preset_that_cannot_be_used_now_stays_in_the_file(self):
        """[ADDON-019] A preset this version cannot read was gone with the next one saved, renamed, deleted or put back."""
        write_looks(self.engine_folder, None, json.dumps({"version": 3, "looks": [look("Warm", 10)] + self.UNUSABLE, "order": ["Warm"]}).encode("utf-8"))
        self.start()

        def kept():
            saved = json.loads(self.file(self.server_folder).decode("utf-8"))
            self.assertEqual((saved["version"], saved["order"]), (3, ["Warm"]))
            self.assertEqual([one for one in saved["looks"] if one in self.UNUSABLE], self.UNUSABLE)

        def ask(path, answer, body, any_time=False):
            got = self.same(answer(body), "POST", "/adjust/looks/" + path, body, any_time=any_time)
            kept()
            return got

        works = self.works
        listed = self.same(works.answer_looks(), "GET", "/adjust/looks")
        self.assertEqual([one["name"] for one in listed["looks"]], ["Warm"])
        why = dict((one["name"], one["problem"]) for one in listed["unusable"])
        self.assertEqual(sorted(why), sorted(one["name"] for one in self.UNUSABLE[:4]))
        self.assertEqual(why["Newer"], "This preset was made by a newer NyxDiffusion.")
        self.assertTrue(all(why.values()), why)
        ask("save", works.answer_look_save, {"name": "Other", "stack": stack(4)}, True)
        ask("rename", works.answer_look_rename, {"name": "Other", "to": "Another"})
        ask("restore", works.answer_look_restore, {"look": ask("delete", works.answer_look_delete, {"name": "Another"})["deleted"]})
        # Its name is not free: nothing takes its place without a word.
        for path, answer, body in (("save", works.answer_look_save, {"name": "newer", "stack": stack(4)}),
                                   ("rename", works.answer_look_rename, {"name": "Warm", "to": "NEWER"}),
                                   ("restore", works.answer_look_restore, {"look": look("Newer", 3)})):
            self.assertIn("error", ask(path, answer, body))
        self.assertEqual(works.looks.take_in("Newer", stack(77)), "Newer 2")
        shutil.copyfile(os.path.join(self.engine_folder, "looks.json"), os.path.join(self.server_folder, "looks.json"))
        kept()
        # Deleted by the user, and put back as it was.
        body = {"name": "Newer"}
        gone = self.same(works.answer_look_delete(body), "POST", "/adjust/looks/delete", body)
        self.assertNotIn("Newer", [one["name"] for one in gone["unusable"]])
        body = {"look": gone["deleted"]}
        self.same(works.answer_look_restore(body), "POST", "/adjust/looks/restore", body)
        self.assertIn(self.UNUSABLE[0], json.loads(self.file(self.server_folder).decode("utf-8"))["looks"])
        for junk in ({"kept": {"stack": {"v": 2}}}, {"kept": "text"}, {"kept": None, "name": "A"}):
            self.assertIn("error", self.same(works.answer_look_restore({"look": junk}), "POST", "/adjust/looks/restore", {"look": junk}))

    def test_addon_019_it_is_back_when_it_fits_again(self):
        """[ADDON-019] An updated add-on took another range of a setting: the preset waits for one it fits."""
        from nyxdiffusion import addons

        def add_on(most):
            settings = addons.read_settings({"levels": {"default": 2, "min": 2, "max": most}}, "it")[0]
            adjust.set_added({"poster:posterise": {"label": "Posterise", "settings": settings, "labels": {"levels": "Levels"}, "apply": None}})

        self.addCleanup(adjust.set_added, {})
        write_looks(self.engine_folder, [{"name": "Poster", "stack": {"v": 1, "steps": [{"op": "addon:poster:posterise", "levels": 9}], "parts": []}, "created": 5.0}])
        kept = adjust.Looks(os.path.join(self.engine_folder, "looks.json"))
        add_on(4)
        self.assertEqual(kept.list(), [])
        kept.save("Other", stack(1))
        add_on(16)
        self.assertEqual([one["name"] for one in kept.list()], ["Other", "Poster"])
        self.assertEqual(kept.find("Poster")["stack"]["steps"][0]["levels"], 9)

    def test_addon_019_a_lut_such_a_preset_uses_is_not_deleted(self):
        """[ADDON-019]"""
        entry, _already = web.luts.Luts(os.path.join(self.engine_folder, "luts")).add(b"LUT_1D_SIZE 2\n0 0 0\n1 1 1\n", "a.cube")
        write_looks(self.engine_folder, [{"name": "Newer", "stack": {"v": 2, "steps": ["x", {"op": "lut", "lut": entry["id"]}]}}])
        self.start()
        body = {"id": entry["id"]}
        answer = self.same(self.works.answer_lut_delete(body), "POST", "/adjust/luts/delete", body)
        self.assertIn("“Newer”", answer["error"])

    def test_addon_020_a_file_that_cannot_be_read_is_put_aside_first(self):
        """[ADDON-020] A looks.json of another make was written over; so was the copy of an earlier damage, and
        a second damage of the same length got no copy at all."""
        for own in (True, False):
            folder = self.engine_folder if own else self.server_folder
            if not own:
                self.start()
            for raw in (b'{"looks": [{"name": "aa', b'{"looks": [{"name": "bb', b'{"looks": [{"name": "longer one', b'[{"name": "a list"}]', b'{"looks": {"Warm": 1}}'):
                write_looks(folder, None, raw)
                if own:
                    adjust.Looks(os.path.join(folder, "looks.json")).save("New", stack(1))
                else:
                    self.assertEqual(self.ask("POST", "/adjust/looks/save", {"name": "New", "stack": stack(1)})[0], 200)
                aside = []
                for name in sorted(os.listdir(folder)):
                    if name.startswith("looks.json.damaged"):
                        with io.open(os.path.join(folder, name), "rb") as handle:
                            aside.append(handle.read())
                self.assertIn(raw, aside)
                self.assertEqual([one["name"] for one in json.loads(self.file(folder).decode("utf-8"))["looks"]], ["New"])
            self.assertEqual(len(aside), 5, "every one of them, once")

    def test_addon_022_a_damaged_file_is_named_until_the_next_preset(self):
        """[ADDON-022] The list of presets was empty and nothing said why."""
        os.makedirs(self.engine_folder, exist_ok=True)
        self.start()
        for raw in (b'{"looks": [{"name": "aa', b'[{"name": "a list"}]'):
            for folder in (self.engine_folder, self.server_folder):
                write_looks(folder, None, raw)
            named = self.same(self.works.answer_looks(), "GET", "/adjust/looks")["damaged"]
            with io.open(os.path.join(self.server_folder, named), "rb") as handle:
                self.assertEqual(handle.read(), raw)
        body = {"name": "New", "stack": stack(1)}
        self.assertEqual(self.same(self.works.answer_look_save(body), "POST", "/adjust/looks/save", body, any_time=True)["damaged"], "")
        self.assertEqual(self.same(self.works.answer_looks(), "GET", "/adjust/looks")["damaged"], "")

    def test_addon_020_without_a_copy_nothing_is_written(self):
        """[ADDON-020]"""
        raw = b'{"looks": [{"name": "aa'
        for folder in (self.engine_folder, self.server_folder):
            os.makedirs(folder, exist_ok=True)
            write_looks(folder, None, raw)
            for number in range(1, 100):  # no name is free for a copy
                os.makedirs(os.path.join(folder, "looks.json.damaged" + ("" if number == 1 else "-%d" % number)))
        with self.assertRaises(OSError):
            adjust.Looks(os.path.join(self.engine_folder, "looks.json")).save("New", stack(1))
        self.start(self.server_folder, copy=False)
        self.assertEqual(self.ask("POST", "/adjust/looks/save", {"name": "New", "stack": stack(1)})[0], 400)
        self.assertEqual((self.file(self.engine_folder), self.file(self.server_folder)), (raw, raw))

    def test_addon_021_a_recipe_renamed_keeps_what_cannot_be_read_now(self):
        """[ADDON-021] A recipe given another name, or another checkpoint, lost the preset in it that this version
        cannot use, and all a newer version had written."""
        from nyxdiffusion import recipes

        look_of = {"v": 2, "steps": [{"op": "aurora"}]}
        given = {"kind": "nyxdiffusion-recipe", "version": 9, "name": "R", "note": "", "created": 5.0, "request": {"prompt": "a park", "model": "a.safetensors", "glow": {"a": 1}},
                 "look": look_of, "finish": {"scale": 2.0, "later": [1]}, "mood": "calm"}
        place = os.path.join(self.engine_folder, "recipes")
        os.makedirs(place)
        ident = "ab" * 16
        with io.open(os.path.join(place, ident + ".json"), "w", encoding="utf-8") as handle:
            json.dump(given, handle)
        self.start()

        def holds(folder, name, model):
            with io.open(os.path.join(folder, "recipes", ident + ".json"), encoding="utf-8") as handle:
                saved = json.load(handle)
            self.assertEqual((saved["name"], saved["version"], saved.get("look"), saved.get("mood")), (name, 9, look_of, "calm"))
            self.assertEqual((saved["request"].get("glow"), saved["request"]["model"], saved["finish"].get("later")), ({"a": 1}, model, [1]))

        status, _headers, data = self.ask("POST", "/recipes/rename", {"id": ident, "name": "Anew"})
        self.assertEqual(status, 200)
        self.assertNotIn("look", json.loads(data.decode("utf-8"))["recipes"][0])
        holds(self.server_folder, "Anew", "a.safetensors")
        self.assertEqual(self.ask("POST", "/recipes/model", {"id": ident, "from": "a.safetensors", "to": "b.safetensors"})[0], 200)
        holds(self.server_folder, "Anew", "b.safetensors")
        self.assertEqual(self.works.answer_recipe_rename({"id": ident, "name": "Anew"})[0], 200)
        holds(self.engine_folder, "Anew", "a.safetensors")
        self.assertEqual(recipes.Recipes(place).get(ident)["name"], "Anew")

    def test_renaming_deleting_and_restoring(self):
        build(self.engine_folder)
        self.start()
        for body in [{"name": "Warm", "to": "Hot"}, {"name": "hot", "to": "HOT"}, {"name": "HOT", "to": u"éclat"}, {"name": "HOT", "to": " Sun "},
                     {"name": "film", "to": "Mine"}, {"name": "Hidden", "to": "Mine"}, {"name": "nope", "to": "Mine"}, {"name": "Sun", "to": ""},
                     {"name": "Sun", "to": "z" * 41}, {"name": None, "to": "Mine"}, {"name": ["Sun"], "to": "Mine"}, {"name": "Sun"}, {},
                     {"name": "strasse", "to": "Road"}, {"name": u"ÉCLAT", "to": "Straße"}]:
            self.same(self.works.answer_look_rename(body), "POST", "/adjust/looks/rename", body)
        deleted = None
        for body in [{"name": "  sun"}, {"name": "Sun"}, {"name": "FILM"}, {"name": "Single"}, {"name": None}, {"name": 3}, {}]:
            answer = self.same(self.works.answer_look_delete(body), "POST", "/adjust/looks/delete", body)
            deleted = answer.get("deleted") or deleted
        self.assertEqual(deleted["name"], "Sun")
        for body in [{"look": deleted}, {"look": dict(deleted, name="Again")}, {"look": dict(deleted, created=True)}, {"look": dict(deleted, created="x")},
                     {"look": dict(deleted, stack={"v": 2})}, {"look": dict(deleted, name="")}, {"look": "Sun"}, {"look": None}, {},
                     {"look": dict(deleted, created=12)}, {"look": dict(deleted, stack=stack(5, [BRUSH]))}]:
            self.same(self.works.answer_look_restore(body), "POST", "/adjust/looks/restore", body, any_time=True)

    def test_at_most_a_hundred(self):
        write_looks(self.engine_folder, [look("Look %d" % n, n % 100, float(n)) for n in range(100)])
        self.start()
        for body in [{"name": "One more", "stack": stack(1)}, {"name": "look 7", "stack": stack(2)}]:
            self.same(self.works.answer_look_save(body), "POST", "/adjust/looks/save", body, any_time=True)
        for body in [{"look": look("One more", 3)}, {"look": look("LOOK 8", 4)}]:
            self.same(self.works.answer_look_restore(body), "POST", "/adjust/looks/restore", body)
        self.same(self.works.answer_look_delete({"name": "Look 9"}), "POST", "/adjust/looks/delete", {"name": "Look 9"})
        self.same(self.works.answer_look_save({"name": "Now room", "stack": stack(5)}), "POST", "/adjust/looks/save", {"name": "Now room", "stack": stack(5)},
                  any_time=True)
        self.assertEqual(len(json.loads(self.file(self.server_folder))["looks"]), 100)


class TogetherTest(Both):
    def test_both_writing_at_once_lose_nothing(self):
        """The engine takes looks in from recipes while the server saves others, both on one
        looks.json: every look is there after, and the lock is let go."""
        self.start(self.engine_folder, copy=False)
        failures = []

        def engine():
            try:
                for n in range(40):
                    self.assertEqual(self.works.looks.take_in("Recipe %d" % n, stack(n)), "Recipe %d" % n)
            except BaseException as error:  # noqa: BLE001
                failures.append(error)

        thread = threading.Thread(target=engine)
        thread.start()
        for n in range(40):
            status, _headers, data = self.ask("POST", "/adjust/looks/save", {"name": "Saved %d" % n, "stack": stack(50 + n)})
            self.assertEqual(status, 200, data)
        thread.join()
        self.assertEqual(failures, [])
        names = sorted(one["name"] for one in json.loads(self.file(self.engine_folder))["looks"])
        self.assertEqual(names, sorted(["Recipe %d" % n for n in range(40)] + ["Saved %d" % n for n in range(40)]))
        self.assertFalse(os.path.exists(os.path.join(self.engine_folder, "looks.json.lock")))

    def test_each_sees_what_the_other_wrote(self):
        self.start(self.engine_folder, copy=False)
        self.ask("POST", "/adjust/looks/save", {"name": "From the server", "stack": stack(9)})
        self.assertEqual(self.works.looks.take_in("Other name", stack(9)), "From the server")  # an equal look is used
        self.assertEqual(self.works.looks.take_in("from the SERVER", stack(10)), "from the SERVER 2")
        names = [one["name"] for one in json.loads(self.ask("GET", "/adjust/looks")[2])["looks"]]
        self.assertEqual(names, ["From the server", "from the SERVER 2"])

    def test_a_lock_the_engine_holds_is_waited_for_and_one_left_behind_taken_over(self):
        self.start(self.engine_folder, copy=False)
        lock = os.path.join(self.engine_folder, "looks.json.lock")
        threading.Timer(0.4, hold(lock)).start()
        started = time.time()
        self.assertEqual(self.ask("POST", "/adjust/looks/save", {"name": "Waited", "stack": stack(1)})[0], 200)
        self.assertGreater(time.time() - started, 0.3)
        with io.open(lock, "wb"):
            pass
        old = time.time() - 60
        os.utime(lock, (old, old))
        started = time.time()
        self.assertEqual(self.ask("POST", "/adjust/looks/save", {"name": "Taken over", "stack": stack(2)})[0], 200)
        self.assertLess(time.time() - started, 9, "one left behind is not waited out")
        self.assertFalse(os.path.exists(lock))


class RouteTest(unittest.TestCase):
    def test_the_engine_no_longer_answers_looks(self):
        works = web.Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-looks-routes-"))
        try:
            paths = [route[1] for route in web.routes(works, {})]
            for gone in ("/adjust/looks", "/adjust/looks/save", "/adjust/looks/rename", "/adjust/looks/delete", "/adjust/looks/restore"):
                self.assertNotIn(gone, paths)
            # The engine's routes are still read: one it keeps is there.
            self.assertIn("/finish/folder", paths)
        finally:
            works.library.close()
            shutil.rmtree(works.folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
