"""One film, sound or 3D model, or pictures, deleted and brought back, and the data of imported pictures read anew
(app/server: library/deleting.rs, rereading.rs, library/patching.rs). The server alone does both: a
folder is built with the engine's Library, and nyxd-serve is asked over HTTP."""
import io
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from test_colours_rust import P3  # noqa: E402
from test_import_rust import Both, enc, records_of, setUpModule, text_info  # noqa: E402,F401

from nyxdiffusion.library import Library  # noqa: E402


class Served(Both):
    def setUp(self):
        Both.setUp(self)
        self.no_bin = os.environ.get("NYXD_NO_BIN")
        self.bin = os.path.join(self.root, "bin")
        os.environ["NYXD_BIN"] = self.bin  # a folder in the place of the user's Recycle Bin

    def tearDown(self):
        os.environ.pop("NYXD_BIN", None)
        Both.tearDown(self)

    def get(self, path):
        import urllib.request
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), timeout=60) as answer:
            return json.loads(answer.read().decode("utf-8"))

    def ask(self, path, body):
        status, answer = Both.ask(self, path, body)
        for key in ("name", "seed"):  # of the first, for the page's words
            (answer.get("ask") or {}).pop(key, None)
        # What a question is about, and whether it is asked again: test_a_picture_changed_since_the_question.
        self.rev, self.changed = answer.pop("rev", None), answer.pop("changed", None)
        return status, answer

    def image(self, name):
        return os.path.join(self.server_folder, "images", name)

    def restart(self):
        """The server ended and started again on the same folder."""
        self.process.kill()
        self.process.wait()
        arguments = self.process.args
        self.process = subprocess.Popen(arguments, env=dict(os.environ, NYXD_WORKER_KEY="k" * 32), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(200):
            try:
                self.get("/library")
                return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start again")


ASK = {"pictures": 1, "versions": 0, "used": 0, "voiced": 0, "picked": 0, "busy": 0, "forever": False, "lost": False, "version": None}


class DeletingTest(Served):
    def build(self):
        library = Library(self.engine_folder)
        cover = Image.new("RGB", (64, 48), (10, 80, 90))
        made = os.path.join(self.engine_folder, "made")

        def film(params, **more):
            with open(made, "wb") as handle:
                handle.write(b"film " + json.dumps(params).encode())
            return library.add_video(made, cover, dict({"prompt": "waves", "seed": 5, "model": "m"}, **params), more.pop("sheet", "%032x" % 1),
                                     {"frames": 8, "fps": 8, "seconds": 1, "sound": True}, **more)["id"]
        ids = {"film": film({"fast": True})}
        ids["full"] = film({}, kind="final", parent=ids["film"])
        ids["next"] = film({"after": ids["full"]}, sheet="%032x" % 2)
        ids["lone"] = film({"seed": 6}, sheet="%032x" % 3)

        def sound(params):
            with open(made, "wb") as handle:
                handle.write(b"fLaC")
            return library.add_sound(made, cover, dict({"prompt": "rain"}, **params), "%032x" % 4, {"seconds": 2, "rate": 44100, "channels": 2})["id"]
        ids["voice"], ids["sound"] = sound({}), sound({})
        ids["said"] = sound({"sample": ids["sound"]})
        ids["talks"] = film({"voice": ids["voice"]}, sheet="%032x" % 5)
        ids["picture"] = library.add(cover, {"prompt": "a jug"}, "%032x" % 6)["id"]
        with open(made, "wb") as handle:
            handle.write(b"glTF")
        ids["mesh"] = library.add_mesh(made, cover, {"image": ids["picture"]}, "%032x" % 7, {"vertices": 8, "faces": 12})["id"]
        library.close()
        return ids

    def shown(self, path):
        return [picture["id"] for sheet in self.get(path)["sheets"] for picture in sheet["pictures"]]

    def test_one_goes_and_comes_back(self):
        """[LIB-016] A sound, a model and a film each go alone, into the bin, and Undo brings each back
        whole and in its place."""
        ids = self.build()
        self.start()
        for name, path, ending in (("said", "/sounds", ".flac"), ("mesh", "/meshes", ".glb"), ("lone", "/videos", ".mp4")):
            with self.subTest(name):
                before, id = self.shown(path), ids[name]
                record = self.records()[id]
                status, answer = self.ask("/library/delete", {"id": id})
                self.assertEqual((status, answer["deleted"], answer["binned"]), (200, [id], True))
                self.assertEqual(self.shown(path), [one for one in before if one != id])
                self.assertFalse(os.path.exists(self.image(id + ending)))
                self.assertTrue(os.path.exists(os.path.join(self.bin, id + ending)))
                self.assertTrue(self.records()[id]["gone"])
                self.assertEqual(self.ask("/library/delete", {"id": id})[0], 404)
                self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]}), (200, {"restored": [id]}))
                self.assertEqual(self.shown(path), before)
                self.assertTrue(os.path.exists(self.image(id + ending)))
                self.assertEqual(self.records()[id], record)
                # Twice is once.
                self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 404)
        # The picture the model was made from is whole.
        self.assertIsNone(self.records()[ids["picture"]].get("gone"))

    def records(self):
        return records_of(self.server_folder)

    def test_the_voice_of_other_sounds_is_said_first(self):
        """[LIB-046] A sound others are said in the voice of went without the question; one of them that is
        deleted itself, or goes along with it, is nobody's loss."""
        ids = self.build()
        self.start()
        self.assertEqual(self.ask("/library/delete", {"id": ids["sound"]}), (200, {"ask": dict(ASK, voiced=1)}))
        self.assertTrue(os.path.exists(self.image(ids["sound"] + ".flac")))
        answer = self.ask("/library/delete", {"id": ids["sound"], "sure": True})[1]
        self.assertEqual((answer["deleted"], answer["binned"]), ([ids["sound"]], True))
        self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 200)
        both = self.ask("/library/delete", {"ids": [ids["sound"], ids["said"]], "look": True})[1]["ask"]
        self.assertEqual((both["pictures"], both["voiced"]), (2, 0))
        self.assertEqual(self.ask("/library/delete", {"id": ids["said"]})[1]["deleted"], [ids["said"]])
        self.assertEqual(self.ask("/library/delete", {"id": ids["sound"]})[1]["deleted"], [ids["sound"]])

    def test_what_hangs_on_it_is_said_first(self):
        """[LIB-017] A film with a full version, one that is carried on, and a sound a film speaks with:
        said before, nothing touched until the user is sure; the others stay whole."""
        ids = self.build()
        self.start()
        self.assertEqual(self.ask("/library/delete", {"id": ids["film"]}), (200, {"ask": dict(ASK, versions=1, used=1, version=ids["full"])}))
        self.assertEqual(self.ask("/library/delete", {"id": ids["voice"]}), (200, {"ask": dict(ASK, used=1)}))
        self.assertTrue(os.path.exists(self.image(ids["full"] + ".mp4")))
        # Only the full version: the draft stays, as if it had never been made in full.
        status, answer = self.ask("/library/delete", {"id": ids["full"], "sure": True})
        self.assertEqual((status, answer["deleted"]), (200, [ids["full"]]))
        self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 200)
        status, answer = self.ask("/library/delete", {"id": ids["film"], "sure": True})
        self.assertEqual((status, sorted(answer["deleted"])), (200, sorted([ids["film"], ids["full"]])))
        self.assertEqual(sorted(self.shown("/videos")), sorted([ids["next"], ids["lone"], ids["talks"]]))
        self.assertTrue(os.path.exists(self.image(ids["next"] + ".mp4")))
        self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 200)
        films = {picture["id"]: picture for sheet in self.get("/videos")["sheets"] for picture in sheet["pictures"]}
        self.assertEqual(films[ids["film"]]["finished"], ids["full"])
        # A text said in the voice of a sound stays when that goes.
        self.assertIn("deleted", self.ask("/library/delete", {"id": ids["sound"], "sure": True})[1])
        self.assertTrue(os.path.exists(self.image(ids["said"] + ".flac")))

    def test_what_is_not_deleted(self):
        """[LIB-018] A nonsense id, one the work in progress takes, one another program holds."""
        ids = self.build()
        self.start()
        for wrong in ("", "../library", None, 5, "0" * 32):
            self.assertEqual(self.ask("/library/delete", {"id": wrong, "sure": True})[0], 404, wrong)
        for wrong in ("", "..", "../../images", None, "z" * 32, "0" * 32):
            self.assertEqual(self.ask("/library/restore", {"undo": wrong})[0], 404, wrong)
        self.assertTrue(os.path.exists(self.image(ids["picture"] + ".png")))
        if os.name == "nt":
            import ctypes
            # Opened by a program that lets nobody delete it.
            handle = ctypes.windll.kernel32.CreateFileW(self.image(ids["lone"] + ".mp4"), 0x80000000, 1, None, 3, 0, None)
            try:
                status, _ = self.ask("/library/delete", {"id": ids["lone"]})
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
            self.assertEqual(status, 409)
            self.assertTrue(all(os.path.exists(self.image(ids["lone"] + ending)) for ending in (".mp4", ".png", "-thumb.jpg")))
            self.assertIn(ids["lone"], self.shown("/videos"))
        self.assertEqual(self.ask("/library/delete", {"id": ids["lone"]})[0], 200)

    def test_undo_ends_with_the_program(self):
        """[LIB-019] The copies for Undo go at the next start; what the user takes out of the bin is in
        the library again."""
        ids = self.build()
        self.start()
        undo = self.ask("/library/delete", {"id": ids["lone"]})[1]["undo"]
        aside = os.path.join(self.server_folder, "tmp", "deleted")
        self.assertEqual(os.listdir(aside), [undo])
        self.restart()
        self.assertFalse(os.path.exists(aside))
        self.assertEqual(self.ask("/library/restore", {"undo": undo})[0], 404)
        for name in os.listdir(self.bin):
            shutil.move(os.path.join(self.bin, name), self.image(name))
        self.restart()
        self.assertIn(ids["lone"], self.shown("/videos"))


class PicturesTest(Served):
    """Pictures of the library deleted: library/deleting.rs."""

    def build(self, plain=3):
        library = Library(self.engine_folder)
        cover = Image.new("RGB", (64, 48), (10, 80, 90))
        ids = {"plain": [library.add(cover, {"prompt": "a jug", "seed": 10 + at}, "%032x" % (20 + at % 3))["id"] for at in range(plain)]}
        ids["draft"] = library.add(cover, {"prompt": "a mill", "seed": 5}, "%032x" % 1)["id"]
        ids["hires"] = library.add(cover, {"prompt": "a mill", "seed": 5, "finish": {"scale": 2}}, "%032x" % 1, kind="final", parent=ids["draft"])["id"]
        ids["fixed"] = library.add(cover, {"prompt": "a mill", "seed": 5, "finish": {"scale": 2}, "fixed": "redraw"}, "%032x" % 1, kind="final", parent=ids["draft"])["id"]
        ids["variant"] = library.add(cover, {"prompt": "a mill"}, "%032x" % 1, kind="variant", parent=ids["draft"])["id"]
        library.mark(ids["draft"], {"picked": True})
        made = os.path.join(self.engine_folder, "made")

        def beside(add, params, about, sheet):
            with open(made, "wb") as handle:
                handle.write(b"made")
            return add(made, cover, params, "%032x" % sheet, about)["id"]
        ids["film"] = beside(library.add_video, {"first": ids["fixed"], "seed": 1}, {"frames": 8, "fps": 8, "seconds": 1}, 2)
        ids["last"] = beside(library.add_video, {"last": ids["draft"], "seed": 2}, {"frames": 8, "fps": 8, "seconds": 1}, 3)
        ids["mesh"] = beside(library.add_mesh, {"image": ids["hires"]}, {"vertices": 8, "faces": 12}, 4)
        library.close()
        return ids

    def records(self):
        return records_of(self.server_folder)

    def found(self, **query):
        return self.ask("/library/search", query)[1]

    def files(self, id):
        return sorted(name for name in os.listdir(os.path.join(self.server_folder, "images")) if name.startswith(id))

    def test_one_goes_with_all_that_lies_beside_it(self):
        """[LIB-026] One picture goes at once with its depth map and eyes, and Undo brings it back as it
        was: rejected, half-way, in its pinned batch. The library does not call it one of an old batch."""
        ids = self.build()
        one = ids["plain"][1]
        for ending in (".depth.png", ".eyes-closed.png", ".eyes-aside.png", ".early"):
            with open(os.path.join(self.engine_folder, "images", one + ending), "wb") as handle:
                handle.write(b"beside")
        library = Library(self.engine_folder)
        library.mark(one, {"rejected": True})
        with library._lock:
            library._records[one]["early"] = {"step": 3}
            library._touch(one)
            with library._lock:
                library._save()
        library.close()
        self.start()
        self.assertEqual(self.ask("/library/pin", {"sheet": "%032x" % 21})[0], 200)
        before, files, record = self.get("/library"), self.files(one), self.records()[one]
        self.assertEqual((len(files), record["early"]), (6, {"step": 3}))
        found = self.found()
        status, answer = self.ask("/library/delete", {"ids": [one]})
        self.assertEqual((status, answer["deleted"], answer["binned"], answer["failed"]), (200, [one], True, []))
        self.assertEqual((self.files(one), sorted(os.listdir(self.bin))), ([], files))
        now = self.found()
        self.assertEqual((now["total"], now["gone"]), (found["total"] - 1, 0))
        self.assertEqual(self.found(mark="rejected")["total"], 0)
        self.assertEqual(self.get("/library")["pinned"], "")
        self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]}), (200, {"restored": [one]}))
        self.assertEqual((self.records()[one], self.files(one)), (record, files))
        self.assertEqual((self.get("/library"), self.found()), (before, found))

    def test_versions_and_what_was_made_from_it(self):
        """[LIB-027] Asked by its newest version, the picture goes with all versions and variants, and what
        was made from any of them is said first; or this version alone, and the one before stands for it."""
        ids = self.build()
        self.start()
        ask = dict(ASK, versions=2, used=3, picked=1, version=ids["fixed"])
        for asked in ("draft", "fixed"):
            self.assertEqual(self.ask("/library/delete", {"ids": [ids[asked]]}), (200, {"ask": ask}))
        self.assertEqual(self.ask("/library/delete", {"ids": [ids["hires"]]}), (200, {"ask": dict(ask, version=ids["hires"])}))
        before, found = self.get("/library"), self.found(words="mill")
        self.assertEqual(before["tray"][0]["final"], ids["fixed"])
        status, answer = self.ask("/library/delete", {"ids": [ids["fixed"]], "alone": True, "sure": True})
        self.assertEqual((status, answer["deleted"], answer["newest"]), (200, [ids["fixed"]], ids["hires"]))
        tray = self.get("/library")["tray"][0]
        self.assertEqual((tray["final"], tray["last"], tray["clean"]), (ids["hires"], "finished", ids["hires"]))
        self.assertEqual(self.found(words="mill")["pictures"][0]["final"], ids["hires"])
        # The engine says the same of the same folder.
        engine = Library(self.server_folder)
        self.assertEqual((engine.tray()[0]["final"], engine.latest(ids["draft"])), (ids["hires"], ids["hires"]))
        engine.close()
        second = self.ask("/library/delete", {"ids": [ids["hires"]], "alone": True, "sure": True})[1]
        self.assertEqual(second["newest"], ids["draft"])
        self.assertEqual(self.get("/library")["tray"][0]["final"], "")
        for undo in (second["undo"], answer["undo"]):
            self.assertEqual(self.ask("/library/restore", {"undo": undo})[0], 200)
        self.assertEqual((self.get("/library"), self.found(words="mill")), (before, found))
        status, answer = self.ask("/library/delete", {"ids": [ids["fixed"]], "sure": True})
        self.assertEqual(sorted(answer["deleted"]), sorted(ids[name] for name in ("draft", "hires", "fixed", "variant")))
        self.assertEqual((self.get("/library")["tray"], self.found(words="mill")["total"]), ([], 0))
        # What was made from them is whole.
        self.assertTrue(all(os.path.exists(self.image(name)) for name in (ids["film"] + ".mp4", ids["mesh"] + ".glb")))
        self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 200)
        self.assertEqual((self.get("/library"), self.found(words="mill")), (before, found))

    def test_a_picture_changed_since_the_question(self):
        """[SAFE-026] Between the question and "Delete" a version was made or the picture picked, here or by another
        program: it went too, and nobody had been told of it."""
        ids = self.build()
        self.start()
        library = Library(self.server_folder)
        self.addCleanup(library.close)
        cover = Image.new("RGB", (64, 48), (10, 80, 90))
        one, other = ids["plain"][:2]

        def asked(body):
            status, answer = self.ask("/library/delete", dict(body, look=True))
            self.assertEqual((status, list(answer), self.changed), (200, ["ask"], False))
            return self.rev

        # A version made meanwhile.
        since = asked({"ids": [one]})
        version = library.add(cover, {"prompt": "a jug"}, "%032x" % 20, kind="final", parent=one)["id"]
        self.assertEqual(self.ask("/library/delete", {"ids": [one], "sure": True, "forever": True, "since": since}), (200, {"ask": dict(ASK, versions=1, version=version)}))
        self.assertTrue(self.changed)
        # Picked meanwhile, as the question was asked anew.
        since = self.rev
        library.mark(one, {"picked": True})
        self.assertEqual(self.ask("/library/delete", {"ids": [one, other], "sure": True, "since": since}), (200, {"ask": dict(ASK, pictures=2, versions=1, picked=1)}))
        self.assertEqual([len(self.files(id)) for id in (one, version, other)], [2, 2, 2])
        # What was written of others changes nothing, and nor do the parts of one deletion.
        since = self.rev
        library.mark(ids["plain"][2], {"picked": True})
        first = self.ask("/library/delete", {"ids": [other], "sure": True, "since": since})[1]
        self.assertEqual(first["deleted"], [other])
        second = self.ask("/library/delete", {"ids": [one], "sure": True, "since": since, "undo": first["undo"]})[1]
        self.assertEqual(sorted(second["deleted"]), sorted([one, version]))
        # A question about a library that was put back since from an older copy.
        self.assertIn("ask", self.ask("/library/delete", {"ids": [ids["plain"][2]], "sure": True, "since": 10 ** 9})[1])

    def test_many_go_in_parts_and_come_back_together(self):
        """[LIB-028] Ten are asked about, and so are two when one of them is picked; the parts of many have
        one Undo, and the last five deletions keep theirs."""
        ids = self.build(plain=12)
        self.start()
        plain = ids["plain"]
        self.assertEqual(self.ask("/library/delete", {"ids": plain}), (200, {"ask": dict(ASK, pictures=12)}))
        self.assertEqual(self.ask("/library/delete", {"ids": [plain[0], ids["draft"], plain[0], "nonsense", 5]}),
                         (200, {"ask": dict(ASK, pictures=2, versions=2, used=3, picked=1)}))
        self.assertEqual(self.ask("/library/delete", {"ids": []})[0], 404)
        self.assertEqual(self.ask("/library/delete", {"ids": ["../library"]})[0], 404)
        self.assertEqual(self.ask("/library/delete", {"ids": [plain[0]], "look": True}), (200, {"ask": ASK}))
        before = self.get("/library")
        first = self.ask("/library/delete", {"ids": plain[:5], "sure": True})[1]
        second = self.ask("/library/delete", {"ids": plain[5:], "sure": True, "undo": first["undo"]})[1]
        self.assertEqual((second["undo"], sorted(first["deleted"] + second["deleted"])), (first["undo"], sorted(plain)))
        self.assertEqual(self.found()["total"], 1)
        # A picture gone since the page listed it is no failure of the others.
        status, answer = self.ask("/library/delete", {"ids": plain, "sure": True})
        self.assertEqual((status, answer["deleted"], answer["pictures"], answer["undo"]), (200, [], 0, ""))
        self.assertEqual(sorted(self.ask("/library/restore", {"undo": first["undo"]})[1]["restored"]), sorted(plain))
        self.assertEqual(self.get("/library"), before)
        # An Undo that is no longer kept, or that is no token, is not written into.
        for wrong in ("0" * 32, "../../images", ""):
            one = plain.pop()
            answer = self.ask("/library/delete", {"ids": [one], "undo": wrong})[1]
            self.assertEqual((answer["deleted"], answer["undo"]), ([one], ""))
        undos = [self.ask("/library/delete", {"ids": [one]})[1]["undo"] for one in plain[:7]]
        self.assertEqual(sorted(os.listdir(os.path.join(self.server_folder, "tmp", "deleted"))), sorted(undos[-5:]))

    def test_the_bubbles_on_them_go_and_come_back(self):
        """[LIB-041] What is lettered on a picture goes with it and is there again after Undo: of one, of a
        version alone, and of many deleted in parts, each its own."""
        ids = self.build()
        self.start()
        lettered = {ids[name]: {"at": 5, "text": name, "regions": [{"text": "Hey, " + name}]} for name in ("draft", "hires", "fixed")}
        lettered.update({id: {"at": 6, "text": "one of many", "regions": [{"text": id}]} for id in ids["plain"]})
        for id, kept in lettered.items():
            self.assertEqual(self.ask("/letter/kept", {"id": id, "at": kept["at"], "kept": kept})[0], 200)

        def there(id):
            with open(self.image(id + ".letter.json"), encoding="utf-8") as handle:
                return self.get("/letter/kept?id=" + id)["kept"] == lettered[id] == json.load(handle)

        def gone(id):
            return not os.path.exists(self.image(id + ".letter.json")) and os.path.exists(os.path.join(self.bin, id + ".letter.json"))
        self.assertTrue(all(map(there, lettered)))
        one = ids["plain"][0]
        undo = self.ask("/library/delete", {"ids": [one]})[1]["undo"]
        self.assertTrue(gone(one))
        # The page may still hand over what it held: it is refused, and nothing is written for a deleted picture.
        self.assertEqual(self.ask("/letter/kept", {"id": one, "at": 9, "kept": {"text": "late"}})[0], 404)
        self.assertTrue(gone(one))
        self.assertEqual(self.ask("/library/restore", {"undo": undo})[0], 200)
        self.assertTrue(there(one))
        # The newest version alone: the bubbles of the others stay where they are.
        undo = self.ask("/library/delete", {"ids": [ids["fixed"]], "alone": True, "sure": True})[1]["undo"]
        self.assertEqual([gone(ids["fixed"]), there(ids["hires"]), there(ids["draft"])], [True] * 3)
        self.assertEqual(self.ask("/library/restore", {"undo": undo})[0], 200)
        self.assertTrue(all(map(there, lettered)))
        # Many, in two parts with one Undo.
        undo = self.ask("/library/delete", {"ids": ids["plain"], "sure": True})[1]["undo"]
        self.ask("/library/delete", {"ids": [ids["draft"]], "sure": True, "undo": undo})
        self.assertTrue(all(map(gone, lettered)))
        self.assertEqual(self.ask("/library/restore", {"undo": undo})[0], 200)
        self.assertTrue(all(map(there, lettered)))

    def test_of_a_plot_and_a_version_put_on_top_again(self):
        """[LIB-042] A cell of an X/Y/Z plot deleted is named as gone, and is a cell again after Undo; an
        older version put on top again goes alone, and the one below stands for the picture as before."""
        ids = self.build()
        library = Library(self.engine_folder)
        plot = [library.add(Image.new("RGB", (64, 48)), {"prompt": "p", "seed": 1, "matrix": {"x": at, "y": 0, "z": 0}}, "%032x" % 77)["id"] for at in range(3)]
        library.close()
        self.start()

        def cells():
            sheet = next(one for one in self.get("/library")["sheets"] if one["id"] == "%032x" % 77)
            return sorted(one["id"] for one in sheet["pictures"]), sheet.get("gone")
        self.assertEqual(cells(), (sorted(plot), None))
        undo = self.ask("/library/delete", {"ids": [plot[1]]})[1]["undo"]
        self.assertEqual(cells(), (sorted([plot[0], plot[2]]), [[1, 0, 0]]))
        self.assertEqual(self.ask("/library/restore", {"undo": undo})[0], 200)
        self.assertEqual(cells(), (sorted(plot), None))
        before = self.get("/library")
        status, answer = self.ask("/picture/current", {"id": ids["hires"]})
        self.assertEqual(status, 200)
        top = self.get("/library")["tray"][0]["final"]
        self.assertNotIn(top, ids.values())
        answer = self.ask("/library/delete", {"ids": [top], "alone": True, "sure": True})[1]
        self.assertEqual((answer["deleted"], answer["newest"]), ([top], ids["fixed"]))
        self.assertEqual(self.get("/library")["tray"], before["tray"])
        self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 200)
        self.assertEqual(self.get("/library")["tray"][0]["final"], top)

    @unittest.skipUnless(os.name == "nt", "Windows holds the files its programs read")
    def test_one_that_is_held_is_named(self):
        """[LIB-029] Of several, one another program holds stays whole and is named; the rest go, and Undo
        does not touch it."""
        import ctypes
        ids = self.build()
        self.start()
        held = ids["hires"]
        handle = ctypes.windll.kernel32.CreateFileW(self.image(held + ".png"), 0x80000000, 1, None, 3, 0, None)
        files = {id: self.files(id) for id in (ids["draft"], ids["hires"], ids["fixed"])}
        try:
            status, answer = self.ask("/library/delete", {"ids": [ids["draft"]] + ids["plain"], "sure": True})
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
        self.assertEqual((status, answer["deleted"]), (200, ids["plain"]))
        self.assertEqual(answer["failed"], [{"id": ids["draft"], "why": "held", "name": "", "seed": "5"}])
        self.assertEqual({id: self.files(id) for id in files}, files)
        self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 200)
        self.assertEqual({id: self.files(id) for id in files}, files)

    def test_for_good_only_when_told(self):
        """[LIB-030] What the bin has no room for, or a disk without a bin, deletes nothing, also of films,
        until the user has said that it may go for good."""
        ids = self.build()
        for env, value in (("NYXD_BIN_ROOM", "20"), ("NYXD_NO_BIN", "1")):
            with self.subTest(env):
                if env == "NYXD_NO_BIN":
                    os.environ.pop("NYXD_BIN")
                os.environ[env] = value
                self.addCleanup(os.environ.pop, env, None)
                self.start() if env == "NYXD_BIN_ROOM" else self.restart()
                one = ids["plain"].pop()
                for body in ({"ids": [one]}, {"ids": [one], "sure": True}):
                    self.assertEqual(self.ask("/library/delete", body), (200, {"ask": dict(ASK, forever=True)}))
                self.assertEqual(len(self.files(one)), 2)
                self.assertTrue(self.ask("/library/delete", {"id": ids["mesh"]})[1]["ask"]["forever"])
                answer = self.ask("/library/delete", {"ids": [one], "sure": True, "forever": True})[1]
                self.assertEqual((answer["deleted"], answer["binned"], os.path.exists(self.bin)), ([one], False, False))
                self.assertEqual(self.ask("/library/restore", {"undo": answer["undo"]})[0], 200)
                os.environ.pop(env)

    def test_nothing_goes_without_a_word_when_undo_has_no_copy(self):
        """[LIB-049] With no bin and no room for the copies of Undo either, the page had promised that only
        Undo brings it back, and the files went for good."""
        ids = self.build()
        os.environ.pop("NYXD_BIN")
        os.environ["NYXD_NO_BIN"] = "1"
        self.addCleanup(os.environ.pop, "NYXD_NO_BIN", None)
        self.start()
        tmp = os.path.join(self.server_folder, "tmp")
        os.makedirs(tmp, exist_ok=True)
        with open(os.path.join(tmp, "deleted"), "w"):
            pass  # a file in the way of the folder: no copy can be laid there
        one = ids["plain"].pop()
        before = self.files(one)
        self.assertEqual(self.ask("/library/delete", {"ids": [one], "sure": True, "forever": True}), (200, {"ask": dict(ASK, forever=True, lost=True)}))
        self.assertEqual((self.files(one), self.found()["total"] > 0), (before, True))
        self.assertTrue(self.ask("/library/delete", {"id": ids["mesh"], "sure": True, "forever": True})[1]["ask"]["lost"])
        self.assertTrue(os.path.exists(self.image(ids["mesh"] + ".glb")))
        answer = self.ask("/library/delete", {"ids": [one], "sure": True, "forever": True, "lost": True})[1]
        self.assertEqual((answer["deleted"], answer["binned"], answer["undo"], self.files(one)), ([one], False, "", []))

    def test_a_part_without_copies_leaves_the_undo_of_the_parts_before(self):
        """[LIB-050] A second part whose copies could not be made took the first part's away with it, and went itself."""
        first, second = self.build()["plain"][:2]
        self.start()
        undo = self.ask("/library/delete", {"ids": [first], "sure": True})[1]["undo"]
        folder = os.path.join(self.server_folder, "tmp", "deleted", undo)
        kept = sorted(os.listdir(folder))
        blocked = sorted(self.files(second))[-1]
        os.makedirs(os.path.join(folder, blocked))
        there = self.files(second)
        self.assertEqual(self.ask("/library/delete", {"ids": [second], "sure": True, "undo": undo})[0], 500)
        self.assertEqual(self.files(second), there)  # one Undo is offered for all: what it could not bring back stays
        self.assertEqual(sorted(os.listdir(folder)), sorted(kept + [blocked]))
        os.rmdir(os.path.join(folder, blocked))
        self.assertEqual(self.ask("/library/restore", {"undo": undo})[1]["restored"], [first])

    def test_many_a_part_at_a_time_are_counted_together(self):
        """[LIB-043] Each part fitted the bin alone, and the first were thrown out of it for good."""
        ids = self.build()["plain"]
        self.start()  # the pictures are taken over from the old folder
        size = lambda id: sum(os.path.getsize(self.image(name)) for name in os.listdir(os.path.dirname(self.image("x"))) if name.startswith(id))
        first, second = ids[:2]
        os.environ["NYXD_BIN_ROOM"] = str(size(first) + size(second) // 2)
        self.addCleanup(os.environ.pop, "NYXD_BIN_ROOM", None)
        self.restart()
        answer = self.ask("/library/delete", {"ids": [first], "sure": True})[1]
        self.assertEqual((answer["deleted"], answer["binned"]), ([first], True))
        status, asked = self.ask("/library/delete", {"ids": [second], "sure": True, "undo": answer["undo"]})
        self.assertEqual((status, asked.get("ask", {}).get("forever")), (200, True), asked)
        self.assertEqual(len(self.files(second)), 2)


A1111 = "a stone bridge\nNegative prompt: blurry\nSteps: 28, Sampler: Euler a Karras, CFG scale: 6, Seed: 8234567890123456, Size: 512x640, Model: dream"
KEYS = ("prompt", "negative", "steps", "cfg", "sampler", "scheduler", "seed", "model")


class RereadingTest(Served):
    def build(self, extra=0):
        """Pictures as an earlier version left them in the library."""
        library = Library(self.engine_folder)
        self.originals = os.path.join(self.root, "originals")
        os.makedirs(self.originals)
        self.ids = ids = {}
        rows = []

        def add(name, params, text="", file=None, watched=False, number=1):
            pixels = Image.fromarray(self.noise(64, 80))
            given = dict({"imported": name}, **params)
            if watched:
                given["watched"] = True
            id = library.add(pixels, given, "%032x" % (100 + len(ids)), text or None)["id"]
            ids[name] = id
            if file:
                path = os.path.join(self.originals, name)
                file(pixels, path)
                rows.append((name, id))
            return id
        usual = {"prompt": "", "negative": "", "steps": 20, "cfg": 7.0, "sampler": "DPM++ 2M", "scheduler": "Karras", "seed": 1, "model": ""}
        add("wrong.png", dict(usual, prompt="a stone bridge", negative="blurry", steps=28, cfg=6.0, seed=8234567890123456, model="dream",
                              sampler="Euler a Karras", scheduler="Automatic"), A1111)
        add("right.png", {"prompt": "a mill", "negative": "", "steps": 9, "seed": 4, "width": 512, "height": 640, "model": "dream"},
            "a mill\nSteps: 9, Seed: 4, Size: 512x640, Model: dream")
        add("invented.png", dict(usual, prompt="only words"), "only words")
        add("bare.png", dict(usual))
        library.mark(ids["wrong.png"], {"picked": True})
        library.mark(ids["bare.png"], {"rejected": True})
        exif = Image.Exif()
        exif.get_ifd(0x8769)[0x9286] = b"UNICODE\x00" + A1111.encode("utf-16-be")

        def webp(pixels, path):
            pixels.save(path, "WEBP", lossless=True, exif=exif)

        def graph(pixels, path):
            nodes = {"1": {"class_type": "KSampler", "inputs": {"seed": 77, "steps": 12, "cfg": 5.5, "sampler_name": "euler_ancestral", "scheduler": "karras",
                                                                "denoise": float("nan"), "model": ["2", 0], "positive": ["3", 0], "negative": ["4", 0],
                                                                "latent_image": ["7", 0]}},
                     "7": {"class_type": "EmptyLatentImage", "inputs": {"width": 512, "height": 640, "batch_size": 1}},
                     "2": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "dream.safetensors"}},
                     "3": {"class_type": "CLIPTextEncode", "inputs": {"text": u"\u043c\u0430\u044f\u043a", "clip": ["2", 1]}},
                     "4": {"class_type": "CLIPTextEncode", "inputs": {"text": "fog", "clip": ["2", 1]}},
                     "5": {"class_type": "VAEDecode", "inputs": {"samples": ["1", 0], "vae": ["2", 2]}},
                     "6": {"class_type": "SaveImage", "inputs": {"images": ["5", 0], "filename_prefix": "x"}, "is_changed": [float("nan")]}}
            pixels.save(path, "PNG", pnginfo=text_info(prompt=json.dumps(nodes)))
        add("words.webp", dict(usual), file=webp, watched=True)
        add("graph.png", dict(usual), file=graph, watched=True)
        add("other.png", dict(usual), file=lambda pixels, path: Image.new("RGB", (64, 80), (1, 2, 3)).save(path), watched=True)
        # [COLOUR-010] Taken in when a colour profile was passed over: the copy has the numbers as they stand.
        add("wide.webp", dict(usual), file=lambda pixels, path: pixels.save(path, "WEBP", lossless=True, exif=exif, icc_profile=P3), watched=True)
        add("silent.png", dict(usual), file=lambda pixels, path: pixels.save(path), watched=True)
        add("gone.webp", dict(usual), file=webp, watched=True)
        os.remove(os.path.join(self.originals, "gone.webp"))
        ids["made here"] = library.add(Image.fromarray(self.noise(64, 80)), dict(usual, prompt="mine"), "%032x" % 9, "other words\nSteps: 3")["id"]
        # A version made of an imported picture says how it was made itself.
        ids["version"] = library.add(Image.fromarray(self.noise(64, 80)), dict(usual, prompt="fixed"), "x", parent=ids["wrong.png"], kind="final")["id"]
        for number in range(extra):
            library.add(Image.fromarray(self.noise(8, 8)), dict(usual, imported="%d.png" % number, prompt="number %d" % number), "%032x" % (1000 + number),
                        "number %d\nSteps: 5, Sampler: Euler, Seed: %d" % (number, number))
        library.close()
        ledger = sqlite3.connect(os.path.join(self.engine_folder, "watching.db"))
        ledger.executescript("""CREATE TABLE watch (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE files (name TEXT PRIMARY KEY, size INTEGER NOT NULL, time INTEGER NOT NULL, sha TEXT NOT NULL,
                state TEXT NOT NULL, why TEXT NOT NULL, picture TEXT NOT NULL, job TEXT NOT NULL, seen REAL NOT NULL, at REAL NOT NULL);
            CREATE TABLE made (sha TEXT PRIMARY KEY);""")
        ledger.execute("INSERT INTO watch VALUES ('watch', ?), ('state', '\"paused\"')", (json.dumps({"folder": self.originals, "work": {"kind": "finish"}, "since": 1.0}),))
        ledger.executemany("INSERT INTO files VALUES (?, 1, 1, '', 'done', '', ?, '', 1, 1)", rows)
        ledger.commit()
        ledger.close()

    def ended(self, *states):
        # 1500 pictures take 20 s on a free computer: it is given up when it stands still, not when it is slow.
        done, moved = None, time.monotonic()
        while time.monotonic() - moved < 30:
            told = self.get("/library/reread")
            if told["state"] not in ("looking", "writing"):
                self.assertIn(told["state"], states, told)
                return told
            if told["done"] != done:
                done, moved = told["done"], time.monotonic()
            time.sleep(0.02)
        self.fail("it stands still: %s" % told)

    def records(self):
        return records_of(self.server_folder)

    def test_look_change_and_undo(self):
        """[LIB-020] The look says what would change and what cannot be read and changes nothing; the change
        takes only what the file says; marks, batch and names stay; Undo gives every record back."""
        self.build()
        self.start()
        before = self.records()
        self.assertEqual(self.ask("/library/reread", {})[0], 200)
        told = self.ended("ready")
        self.assertEqual(self.records(), before)
        self.assertEqual((told["total"], told["change"], told["same"], told["former"]), (10, 5, 1, 0), told)
        self.assertEqual(told["unread"], {"bare": 1, "gone": 1, "other": 1, "silent": 1})
        self.assertEqual(sorted(told["names"]), ["bare.png", "gone.webp", "other.png", "silent.png"])
        self.assertEqual(self.ask("/library/reread/write", {"run": told["run"]})[0], 200)
        done = self.ended("done")
        self.assertEqual((done["changed"], done["former"]), (5, 5))
        after = self.records()

        def values(name):
            params = after[self.ids[name]]["params"]
            return tuple(params.get(key) for key in KEYS)
        self.assertEqual(values("wrong.png"), ("a stone bridge", "blurry", 28, 6.0, "Euler a", "Karras", 8234567890123456, "dream"))
        self.assertEqual(values("words.webp"), values("wrong.png"))
        self.assertEqual(values("wide.webp"), values("wrong.png"))
        self.assertEqual(values("graph.png")[:7], (u"\u043c\u0430\u044f\u043a", "fog", 12, 5.5, "Euler a", "Karras", 77))
        # What a request had put in where the file is silent goes.
        self.assertEqual(values("invented.png"), ("only words", "", None, None, None, None, None, ""))
        for name, id in self.ids.items():
            changed = name in ("wrong.png", "words.webp", "wide.webp", "graph.png", "invented.png")
            self.assertEqual(after[id] != before[id], changed, name)
            for record in (after, before):
                record[id]["rest"] = {key: value for key, value in record[id].items() if key not in ("params", "reread", "rest")}
            self.assertEqual(after[id].pop("rest"), before[id].pop("rest"), name)
        # The words of an original are in the library's copy now, its picture as it was.
        with Image.open(self.image(self.ids["words.webp"] + ".png")) as copy, Image.open(os.path.join(self.originals, "words.webp")) as original:
            self.assertEqual(copy.info["parameters"], A1111)
            self.assertEqual(np.asarray(copy).tobytes(), np.asarray(original.convert("RGB")).tobytes())
        self.assertEqual(self.leftovers(self.server_folder), [])
        # Found by what they say now.
        found = self.ask("/library/search", {"sampler": "Euler a"})[1]
        self.assertEqual(sorted(one["id"] for one in found["pictures"]), sorted(self.ids[name] for name in ("wrong.png", "words.webp", "wide.webp", "graph.png")))
        # Once more: nothing is left to change.
        self.ask("/library/reread", {})
        told_again = self.ended("ready")
        self.assertEqual(told_again["change"], 0, told_again)
        self.assertEqual(self.ask("/library/reread/back", {"run": "0" * 32}), (200, {"back": 0}))
        self.assertEqual(self.ask("/library/reread/back", {"run": told["run"]}), (200, {"back": 5}))
        self.assertEqual(self.records(), before)

    def test_only_the_chosen_and_former_values_after_a_restart(self):
        """[LIB-021] Those chosen and no others, one that was not imported passed over; the former values are
        there after the program was started again, the first ones after two readings."""
        self.build()
        self.start()
        before = self.records()
        self.ask("/library/reread", {"ids": [self.ids["invented.png"], self.ids["made here"], "nonsense", 5]})
        told = self.ended("ready")
        self.assertEqual((told["total"], told["change"]), (1, 1))
        # A run that is not the last look's writes nothing.
        self.assertEqual(self.ask("/library/reread/write", {"run": "0" * 32})[0], 409)
        self.assertEqual(self.ask("/library/reread/write", {})[0], 409)
        self.ask("/library/reread/write", {"run": told["run"]})
        self.ended("done")
        self.assertEqual(self.ask("/library/reread/write", {"run": told["run"]})[0], 409)
        self.restart()
        self.assertEqual((self.get("/library/reread")["former"], self.get("/library/reread")["state"]), (1, ""))
        self.assertEqual(self.ask("/library/reread/back", {}), (200, {"back": 1}))
        self.assertEqual(self.records(), before)
        self.ask("/library/reread", {"ids": []})
        self.assertEqual(self.ended("ready")["total"], 0)

    def test_stopped_and_broken_off(self):
        """[LIB-022] Stopped or killed in the middle of the change, every picture has its old values or its new
        ones, and the rest can be done and all of it undone."""
        self.build(extra=1500)
        self.start()
        before = self.records()
        self.ask("/library/reread", {})
        self.assertEqual(self.ask("/library/reread", {})[0], 409)
        self.ask("/library/reread/stop", {})
        self.assertEqual(self.ended("stopped", "ready")["changed"], 0)
        self.assertEqual(self.records(), before)

        def whole(records):
            new = 0
            for id, record in records.items():
                if "reread" in record:
                    new += 1
                    self.assertTrue(set(record["reread"]["was"]), id)
                    # Its old values and the new ones make the record it was.
                    params = dict(record["params"], **record["reread"]["was"])
                    self.assertEqual({key: value for key, value in params.items() if value is not None}, before[id]["params"], id)
                else:
                    self.assertEqual(record, before[id], id)
            return new
        for end in ("stop", "kill"):
            self.ask("/library/reread", {})
            told = self.ended("ready")
            self.ask("/library/reread/write", {"run": told["run"]})
            if end == "stop":
                self.ask("/library/reread/stop", {})
                self.ended("stopped", "done")
            else:
                self.restart()
            whole(self.records())
        self.ask("/library/reread", {})
        told = self.ended("ready")
        self.ask("/library/reread/write", {"run": told["run"]})
        self.ended("done")
        self.assertEqual(whole(self.records()), 1505)
        self.assertEqual(self.ask("/library/reread/back", {})[1], {"back": 1505})
        self.assertEqual(self.records(), before)


if __name__ == "__main__":
    unittest.main()
