"""The app's server (app/server, luts.rs) lists, deletes and puts back LUTs as the engine's own
code did (luts.Luts with Works.answer_luts, answer_lut_delete, answer_lut_restore).

A data folder is built rich in corners (LUTs taken in under names that differ by case and by
Unicode folding, add-ons on and off with .cube files of their own, one a LUT here has too, a
.cube that cannot be read, looks that use LUTs, an index edited by hand), copied, and the same
questions are put to the engine on one copy and to nyxd-serve on the other: the same JSON back,
key for key in the same order, and the same luts/ folder after, byte for byte.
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

from nyxdiffusion import luts, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

NO_SUCH = (404, {"error": "There is no such LUT."})


def cube(size=2, title=None, tint=0.0, one_d=False):
    """A .cube file: an identity table, its red raised by tint."""
    lines = ["# made for a test"]
    if title is not None:
        lines.append("TITLE %s" % title)
    if one_d:
        lines.append("LUT_1D_SIZE %d" % size)
        lines += ["%.6f %.6f %.6f" % (min(1.0, n / (size - 1.0) + tint), n / (size - 1.0), n / (size - 1.0)) for n in range(size)]
    else:
        lines.append("LUT_3D_SIZE %d" % size)
        lines += ["%.6f %.6f %.6f" % (min(1.0, r / (size - 1.0) + tint), g / (size - 1.0), b / (size - 1.0))
                  for b in range(size) for g in range(size) for r in range(size)]
    return ("\n".join(lines) + "\n").encode("utf-8")


def take_in(folder, data, name):
    """A LUT taken in as the engine takes it: its id."""
    entry, _already = luts.Luts(os.path.join(folder, "luts")).add(data, name)
    return entry["id"]


def addon(folder, addon_id, name, on, files, manifest=None):
    place = os.path.join(folder, "addons", addon_id)
    os.makedirs(place)
    with io.open(os.path.join(place, "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
        json.dump(manifest or {"id": addon_id, "api": 1, "name": name, "version": "1.0"}, handle)
    for relative, data in files.items():
        path = os.path.join(place, *relative.split("/"))
        if not os.path.isdir(os.path.dirname(path)):
            os.makedirs(os.path.dirname(path))
        with io.open(path, "wb") as handle:
            handle.write(data if isinstance(data, bytes) else json.dumps(data).encode("utf-8"))
    if on:
        state = os.path.join(folder, "addons.json")
        listed = []
        if os.path.exists(state):
            with io.open(state, encoding="utf-8") as handle:
                listed = json.load(handle)["on"]
        with io.open(state, "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "on": listed + [addon_id]}, handle)


def lut_step(lut_id, name="A LUT"):
    return {"op": "lut", "lut": lut_id, "name": name, "strength": 80}


def look(name, steps):
    return {"name": name, "stack": {"steps": steps, "parts": []}, "created": 100.0}


def write_looks(folder, given):
    with io.open(os.path.join(folder, "looks.json"), "w", encoding="utf-8") as handle:
        json.dump({"version": 1, "looks": given}, handle, ensure_ascii=False)


def index_of(folder):
    with io.open(os.path.join(folder, "luts", "index.json"), encoding="utf-8") as handle:
        return json.load(handle)


def write_index(folder, raw):
    with io.open(os.path.join(folder, "luts", "index.json"), "wb") as handle:
        handle.write(raw)


def build(folder):
    """LUTs here and in add-ons; returns their ids by a short name."""
    ids = {}
    for key, data, name in (("warm", cube(2, tint=0.1), "Warm.cube"), ("eclat", cube(2, tint=0.2), u"éclat grade.CUBE"),
                            ("strasse", cube(2, tint=0.3), u"Straße.cube"), ("upper", cube(2, tint=0.4), "STRASSE.cube"),
                            ("titled", cube(3, title='"Film # 7"'), "ignored.cube"), ("spaced", cube(2, title="  spaced   out  ", tint=0.5), "x.cube"),
                            ("oned", cube(5, one_d=True), "curve.cube"), ("dots", cube(2, tint=0.6), "a.b.c.cube"),
                            ("same", cube(2, tint=0.7), "Shared.cube")):
        ids[key] = take_in(folder, data, name)
    addon(folder, "pack-one", u"Pack “One”", True, {
        "luts/b-teal.cube": cube(2, tint=0.05), "luts/A-ORANGE.CUBE": cube(3, tint=0.15), "luts/broken.cube": b"LUT_3D_SIZE 2\n1 2\n",
        "luts/shared-here.cube": cube(2, tint=0.7), "luts/notes.txt": b"no", "luts/inner/deep.cube": cube(2, tint=0.9),
        "looks/uses.json": {"looks": [look("Pack look", [lut_step(luts.content_id(luts.read_cube(cube(2, tint=0.05), "b-teal.cube")))])]},
    })
    addon(folder, "pack-two", "Pack Two", True, {"luts/again.cube": cube(2, tint=0.05), "luts/own.cube": cube(2, title="Two's own", tint=0.25)})
    addon(folder, "pack-off", "Pack Off", False, {"luts/hidden.cube": cube(2, tint=0.35),
                                                  "looks/off.json": look("Off look", [lut_step(ids["dots"])])})
    # A manifest the add-on code refuses: its LUTs are listed under its id.
    addon(folder, "pack-bad", "Bad", True, {"luts/bad-manifest.cube": cube(2, tint=0.45)}, manifest={"id": "pack-bad", "api": 9, "name": "Bad"})
    ids["teal"] = luts.content_id(luts.read_cube(cube(2, tint=0.05), ""))
    ids["hidden"] = luts.content_id(luts.read_cube(cube(2, tint=0.35), ""))
    return ids


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-luts-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.process = None
        self.works = None

    def tearDown(self):
        self.stop()
        shutil.rmtree(self.root, ignore_errors=True)

    def stop(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
            self.process = None
        if self.works is not None:
            self.works.library.close()
            self.works = None

    def start(self, copy=True):
        if copy:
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

    def files(self, folder):
        """The luts/ folder: each file's name and bytes."""
        place = os.path.join(folder, "luts")
        found = {}
        for name in sorted(os.listdir(place)) if os.path.isdir(place) else []:
            with io.open(os.path.join(place, name), "rb") as handle:
                found[name] = handle.read()
        return found

    def same(self, expected, method, path, body=None, raw=None):
        """The server's answer is the engine's, key for key in the same order, and luts/ is the
        same after, byte for byte."""
        status, headers, data = self.ask(method, path, body, raw)
        answer = json.loads(data.decode("utf-8"))
        where = "%s %s %r" % (method, path, body if raw is None else raw)
        self.assertEqual(json.dumps([status, answer], ensure_ascii=False), json.dumps(list(expected), ensure_ascii=False), where)
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(self.files(self.server_folder), self.files(self.engine_folder), "luts/ after " + where)
        return answer

    def listed(self):
        return self.same(self.works.answer_luts(), "GET", "/adjust/luts")

    def delete(self, body, raw=None):
        # Both write down the second it was deleted in: neither is asked at the end of one.
        if time.time() % 1 > 0.6:
            time.sleep(1.01 - time.time() % 1)
        return self.same(self.works.answer_lut_delete(body if raw is None else {}), "POST", "/adjust/luts/delete", body, raw)

    def restore(self, body, raw=None):
        return self.same(self.works.answer_lut_restore(body if raw is None else {}), "POST", "/adjust/luts/restore", body, raw)


class ListTest(Both):
    def test_listing(self):
        ids = build(self.engine_folder)
        self.start()
        answer = self.listed()["luts"]
        names = [(one["name"], one.get("addon")) for one in answer]
        # By folded name; a LUT here before an add-on's of the same table; the first add-on's
        # of two alike; an add-on that is off, a .cube that cannot be read and one in a folder
        # below luts/ left out; an add-on whose manifest is refused named by its id.
        # Folded names compare by code point (an accented letter after every ASCII one), names
        # that fold alike keep the order of the index, a title's inner spaces are kept.
        self.assertEqual(names, [("A-ORANGE", u"Pack “One”"), ("a.b.c", None), ("b-teal", u"Pack “One”"), ("bad-manifest", "pack-bad"),
                                 ("curve", None), ("Film # 7", None), ("Shared", None), ("spaced   out", None),
                                 (u"Straße", None), ("STRASSE", None), ("Two's own", "Pack Two"), ("Warm", None), (u"éclat grade", None)])
        self.assertNotIn(ids["hidden"], [one["id"] for one in answer])
        add_on = next(one for one in answer if one.get("addon"))
        self.assertEqual(add_on["created"], 0.0)

    def test_no_luts_at_all(self):
        self.start()
        self.assertEqual(self.listed(), {"luts": []})
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "luts")))

    def test_an_empty_luts_folder_and_only_add_ons(self):
        os.makedirs(os.path.join(self.engine_folder, "luts"))
        addon(self.engine_folder, "only-pack", "Only", True, {"luts/one.cube": cube(2), "luts/Two.Cube": cube(2, tint=0.3)})
        self.start()
        self.assertEqual([one["name"] for one in self.listed()["luts"]], ["one", "Two"])

    def test_indexes_that_cannot_be_read_or_are_edited_by_hand(self):
        ids = build(self.engine_folder)
        entries = index_of(self.engine_folder)["luts"]
        good = entries[0]
        nameless = dict(entries[1])
        del nameless["name"]
        variants = [
            None, b"", b"{", b"[]", b"null", b'"text"', b'{"luts": "ab"}', b'{"luts": {"a": 1}}', b'{"version": 1}', b'{"luts": []}',
            b"\xef\xbb\xbf" + json.dumps({"luts": [good]}).encode("utf-8"),
            json.dumps({"luts": [good]}).encode("utf-16"),
            b"\xff\xfe\x00",
            json.dumps({"luts": [
                good, "text", None, 5, [good["id"]], nameless,
                dict(good, id=good["id"].upper()), dict(good, id=good["id"][:15]), dict(good, id=5), dict(good, id="0123456789abcdef"),
                dict(entries[2], name=7), dict(entries[3], name=None), dict((k, v) for k, v in entries[4].items() if k != "kind"),
                dict((k, v) for k, v in entries[5].items() if k != "size"), dict((k, v) for k, v in entries[6].items() if k != "created"),
                dict(entries[7], extra=[1, 2], created="yesterday", size="big", kind=None),
                dict(entries[8], name=u"  Ünïcode \U0001F308 ", created=True),
            ]}, ensure_ascii=False).encode("utf-8"),
        ]
        for raw in variants:
            if raw is None:
                os.remove(os.path.join(self.engine_folder, "luts", "index.json"))
            else:
                write_index(self.engine_folder, raw)
            self.start()
            self.listed()
            # Deleting through such an index writes back only the entries that are read.
            self.delete({"id": ids["warm"]})
            self.restore({"id": ids["warm"]})
            self.listed()
            self.stop()
            shutil.rmtree(self.server_folder)
        del ids

    def test_an_index_whose_luts_is_not_a_list(self):
        """A known difference (troubles log, "LUT index edited by hand"): "luts" of a number,
        true or null. The engine's Luts._read iterates it and raises TypeError (a 500 over
        HTTP); the server lists none, which is the answer kept."""
        build(self.engine_folder)
        for raw in (b'{"luts": 5}', b'{"luts": null}', b'{"luts": true}', b'{"luts": 1.5}'):
            write_index(self.engine_folder, raw)
            self.start()
            try:
                with self.assertRaises(TypeError):
                    self.works.answer_luts()
                status, _headers, data = self.ask("GET", "/adjust/luts")
                # As the engine lists an index of none (the add-ons' LUTs stay).
                write_index(self.engine_folder, b'{"version": 1, "luts": []}')
                self.assertEqual([status, json.loads(data.decode("utf-8"))], json.loads(json.dumps(list(self.works.answer_luts()))), raw)
            finally:
                self.stop()
                shutil.rmtree(self.server_folder)

    def test_an_index_with_one_id_twice(self):
        """An index edited by hand that holds one id twice: both drop the first entry only (the
        engine's `other is not entry`), and the same index.json is left."""
        ids = build(self.engine_folder)
        entries = index_of(self.engine_folder)["luts"]
        twice = next(one for one in entries if one["id"] == ids["warm"])
        write_index(self.engine_folder, json.dumps({"version": 1, "luts": entries + [dict(twice, name="Warm again")]}).encode("utf-8"))
        self.start()
        self.listed()
        self.delete({"id": ids["warm"]})
        self.listed()
        self.restore({"id": ids["warm"]})
        self.listed()


class DeleteRestoreTest(Both):
    def test_deleting_and_putting_back(self):
        ids = build(self.engine_folder)
        write_looks(self.engine_folder, [look("Uses warm", [lut_step(ids["warm"])]), look("Grain only", [{"op": "grain", "amount": 10, "size": 1.0}]),
                                         look("Other lut", [lut_step(ids["eclat"])])])
        self.start()
        # Refused: not one, not this one, a look uses it, an add-on's (here a look of an add-on
        # that is on uses it as well; the look is named first).
        for body in [{"id": "0123456789abcdef"}, {"id": ids["warm"].upper()}, {"id": ids["warm"] + " "}, {"id": "../index.json"},
                     {"id": 5}, {"id": None}, {"id": [ids["warm"]]}, {"id": {}}, {"id": True}, {}, {"name": ids["warm"]},
                     {"id": ids["warm"]}, {"id": ids["eclat"]}, {"id": ids["teal"]}, {"id": ids["hidden"]}]:
            self.delete(body)
        for raw in (b"not json", b"[1]", b"", b"null"):
            self.delete(None, raw)
        # Deleted: an own LUT no look uses, one an add-on that is off has a look of, one that is
        # also an add-on's (the add-on's then shows).
        for key in ("strasse", "dots", "same"):
            answer = self.delete({"id": ids[key]})
            self.assertEqual(answer["deleted"]["id"], ids[key])
            self.assertTrue(os.path.isfile(os.path.join(self.server_folder, "luts", ids[key] + ".npy.deleted")))
        self.assertEqual(next(one for one in self.listed()["luts"] if one["id"] == ids["same"])["addon"], u"Pack “One”")
        # Deleted again, while it waits to be put back: no such LUT.
        self.delete({"id": ids["strasse"]})
        # Put back: twice (the second time there is none), unknown ids, one never deleted.
        for body in [{"id": ids["strasse"]}, {"id": ids["strasse"]}, {"id": ids["warm"]}, {"id": "0123456789abcdef"}, {"id": ids["dots"].upper()},
                     {"id": 7}, {"id": None}, {}, {"id": ids["same"]}]:
            self.restore(body)
        for raw in (b"{broken", b"[]"):
            self.restore(None, raw)
        # Deleted and put back again: the entry comes back as it was (its time too), last.
        self.delete({"id": ids["strasse"]})
        self.restore({"id": ids["strasse"]})
        self.assertEqual(index_of(self.server_folder)["luts"][-1]["id"], ids["strasse"])
        self.listed()

    def test_putting_back_after_the_index_was_lost(self):
        ids = build(self.engine_folder)
        self.start()
        self.delete({"id": ids["warm"]})
        for folder in (self.engine_folder, self.server_folder):
            os.remove(os.path.join(folder, "luts", "index.json"))
        self.listed()
        self.restore({"id": ids["warm"]})
        self.assertEqual([one["id"] for one in index_of(self.server_folder)["luts"]], [ids["warm"]])

    def test_a_table_gone_from_disk(self):
        ids = build(self.engine_folder)
        os.remove(os.path.join(self.engine_folder, "luts", ids["warm"] + ".npy"))
        self.start()
        self.listed()
        self.delete({"id": ids["warm"]})
        # A deleted table taken away before it is put back: no such LUT.
        self.delete({"id": ids["eclat"]})
        for folder in (self.engine_folder, self.server_folder):
            os.remove(os.path.join(folder, "luts", ids["eclat"] + ".npy.deleted"))
        self.restore({"id": ids["eclat"]})

    def test_the_last_lut_deleted(self):
        ids = {"only": take_in(self.engine_folder, cube(2), "only.cube")}
        self.start()
        self.assertEqual(self.delete({"id": ids["only"]})["luts"], [])
        self.assertEqual(index_of(self.server_folder), {"version": 1, "luts": []})
        self.restore({"id": ids["only"]})

    def test_deleted_tables_are_gone_for_good_after_a_restart(self):
        ids = build(self.engine_folder)
        self.start()
        self.delete({"id": ids["warm"]})
        self.stop()
        self.start(copy=False)
        # What was deleted could be put back only while the one that deleted it ran.
        status, _headers, data = self.ask("POST", "/adjust/luts/restore", {"id": ids["warm"]})
        self.assertEqual((status, json.loads(data.decode("utf-8"))), NO_SUCH)
        self.assertEqual(self.works.answer_lut_restore({"id": ids["warm"]}), NO_SUCH)
        # Known and accepted (troubles log, feat/rust-rest): the server clears the deleted tables
        # when it starts; the engine (Luts(clean=False) under the server) leaves them alone.
        self.assertNotIn(ids["warm"] + ".npy.deleted", os.listdir(os.path.join(self.server_folder, "luts")))
        self.assertIn(ids["warm"] + ".npy.deleted", os.listdir(os.path.join(self.engine_folder, "luts")))
        server, engine = self.ask("GET", "/adjust/luts"), self.works.answer_luts()
        self.assertEqual(json.loads(server[2].decode("utf-8")), engine[1])

    def test_an_add_on_switched_off_then_its_lut_is_listed_no_more(self):
        ids = build(self.engine_folder)
        self.start()
        self.listed()
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "addons.json"), "w", encoding="utf-8") as handle:
                json.dump({"version": 1, "on": ["pack-two"]}, handle)
        answer = self.listed()
        self.assertEqual([one["addon"] for one in answer["luts"] if one.get("addon")], ["Pack Two", "Pack Two"])
        # Pack One's look no longer holds its LUT back, but Pack Two has the same table: its
        # refusal names Pack Two now. A LUT here that Pack One had too is deleted.
        self.delete({"id": ids["teal"]})
        self.delete({"id": ids["same"]})


class RouteTest(unittest.TestCase):
    def test_the_engine_no_longer_answers_them(self):
        works = web.Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-luts-routes-"))
        try:
            paths = [(route[0], route[1]) for route in web.routes(works, {})]
            for gone in (("GET", "/adjust/luts"), ("POST", "/adjust/luts/delete"), ("POST", "/adjust/luts/restore")):
                self.assertNotIn(gone, paths)
        finally:
            works.library.close()
            shutil.rmtree(works.folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
