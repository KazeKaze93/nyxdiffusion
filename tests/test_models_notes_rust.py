"""The app's server keeps NyxDiffusion's own notes on the models as the engine did
(app/server/src/models.rs): POST /models/note answers as Works.answer_model_note and leaves
model-notes.json as the engine leaves it, byte for byte. The engine reads the notes again when
the server changed them, so a sheet starts from a checkpoint's defaults as they are now; both
write under one lock file.
"""
import io
import json
import os
import sys
import threading
import time
import unittest
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from held_lock import hold  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401
from test_models_read_rust import ModelFolders, ModelsHost  # noqa: E402

from nyxdiffusion import web  # noqa: E402

LONG = "x" * 1999 + "  tail"


class NotesTest(ModelFolders):
    def post(self, body):
        data = body if isinstance(body, (bytes, bytearray)) else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/models/note" % self.port, data=data,
                                         headers={"Content-Type": "application/json", "Origin": "http://127.0.0.1:%d" % self.port}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def notes_file(self, folder):
        try:
            with open(os.path.join(folder, "model-notes.json"), "rb") as handle:
                return handle.read()
        except IOError:
            return None

    def ask(self, body):
        """The same change asked of the engine and of the server: one answer, one file."""
        expected = self.works.answer_model_note(body if isinstance(body, dict) else None)
        found = self.post(body)
        self.assertEqual(found[0], expected[0], body)
        self.assertEqual(json.dumps(found[1], ensure_ascii=False), json.dumps(expected[1], ensure_ascii=False), body)
        self.assertEqual(self.notes_file(self.server_folder), self.notes_file(self.engine_folder), body)
        return found

    def lora(self, **fields):
        return dict(fields, kind="loras", file="style.safetensors")

    def test_each_field_as_the_engine_keeps_it(self):
        for flag in (True, False, 1, "true", None, [True]):
            self.ask(self.lora(favourite=flag))
        for weight in (0.555, 0.125, 2.5, -3, 1, "1", True, 1e308, -0.001, 0.005, None, 0.7):
            self.ask(self.lora(weight=weight))
        for triggers in (["a", " a ", "b", "", "   ", 5, None, "y" * 250, "y" * 200 + "z"], [u"тег", u"тег "],
                         ["w%d" % number for number in range(60)], "not a list", [], None, ["kept"]):
            self.ask(self.lora(triggers=triggers))
        for note in (LONG, "  ", 5, u"  заметка  ", None, "kept"):
            self.ask(self.lora(note=note))
        # Several at once, in another order than the engine sets them.
        self.ask(self.lora(note="n", weight=0.5, favourite=True, triggers=["t"]))
        # Nothing left: the note goes.
        self.ask(self.lora(note=None, weight=None, favourite=None, triggers=None, defaults=None))
        self.ask(self.lora(other="nothing"))

    def test_a_checkpoints_defaults(self):
        one = {"kind": "checkpoints", "file": "One.safetensors"}
        for defaults in ({"steps": 0, "cfg": 7.125, "width": 1004, "height": 99999, "scale": 0.5, "denoise": 0.001},
                         {"width": 1012, "height": 1020, "steps": 4.5},  # ties: to the even eighth, to the even step
                         {"steps": 2.5, "cfg": 30.5, "width": 1000, "height": 100, "scale": 2.345, "denoise": 0.555},
                         {"steps": 3.5, "cfg": True, "width": "1024", "height": None, "scale": float("1e400") if False else 4.0},
                         {"sampler": "  euler  ", "scheduler": "", "upscaler": 5, "line": "Pony"},
                         {"sampler": "s" * 100, "scheduler": "  karras", "upscaler": " 4x ", "line": " My own family %s " % ("x" * 40)},
                         {"line": 5, "steps": [1]}, {}, "not an object", None,
                         {"steps": 30, "cfg": 5, "width": 896, "height": 1152, "sampler": "Euler a", "line": "NoobAI"}):
            self.ask(dict(one, defaults=defaults))

    def test_models_that_are_not_here_and_bodies_that_are_no_change(self):
        for body in ({"kind": "loras", "file": "gone.safetensors", "favourite": True}, {"kind": "wrong", "file": "style.safetensors"},
                     {"kind": "Loras", "file": "style.safetensors"}, {"file": "style.safetensors"}, {"kind": "loras"},
                     {"kind": "loras", "file": "STYLE.safetensors", "favourite": True}, {"kind": "loras", "file": "./style.safetensors"},
                     {"kind": 5, "file": "style.safetensors"}, {}, [], None):
            self.ask(body)
        self.ask(b"{broken")

    def test_a_note_moves_with_its_file(self):
        # One's note was kept under its old place by sha256: a change moves it to the new place.
        self.ask({"kind": "checkpoints", "file": "One.safetensors", "weight": 1})
        kept = json.loads(self.notes_file(self.server_folder).decode("utf-8"))["notes"]
        self.assertNotIn("checkpoints/old place/One.safetensors", kept)
        self.assertEqual(kept["checkpoints/One.safetensors"]["note"], "moved")
        # A model with a sha256 and no note yet: its new note keeps the sha256 in lower case.
        self.ask({"kind": "loras", "file": "flux one.safetensors", "favourite": True})
        self.assertEqual(json.loads(self.notes_file(self.server_folder).decode("utf-8"))["notes"]["loras/flux one.safetensors"]["sha256"], "cd" * 32)
        # A model with no sha256 keeps its note under its file alone; broken notes are dropped.
        self.ask({"kind": "embeddings", "file": "emb.pt", "defaults": {"steps": 9}})
        self.assertNotIn("loras/broken", json.loads(self.notes_file(self.server_folder).decode("utf-8"))["notes"])

    def test_model_205_another_model_of_the_name_gets_no_note_of_the_first(self):
        """[MODEL-225] By the size where there is no hash; the engine and the server alike."""
        path = os.path.join(self.folders["loras"][0], "style.safetensors")
        self.ask(self.lora(weight=0.6, triggers=["old look"]))
        with open(path, "rb") as handle:
            first = handle.read()
        mine = lambda: next(one["mine"] for one in json.loads(self.get("/models?kind=loras")[2].decode("utf-8"))["models"] if one["file"] == "style.safetensors")  # noqa: E731
        self.assertEqual(mine()["weight"], 0.6)
        with open(path, "wb") as handle:
            handle.write(first + b" of another")
        self.assertEqual(mine(), {})
        self.ask(self.lora(note="another"))
        self.assertEqual(mine(), {"note": "another"})
        with open(path, "wb") as handle:
            handle.write(first)
        self.assertEqual(mine()["triggers"], ["old look"])
        self.ask(self.lora(weight=0.8))

    def test_broken_or_missing_notes_file(self):
        for text in (None, "", "{", "[]", '{"notes": []}', '{"notes": {"loras/style.safetensors": 5}}', u"﻿{}"):
            for folder in (self.engine_folder, self.server_folder):
                path = os.path.join(folder, "model-notes.json")
                if text is None:
                    if os.path.exists(path):
                        os.remove(path)
                    continue
                with io.open(path, "w", encoding="utf-8") as handle:
                    handle.write(text)
            self.ask(self.lora(favourite=True))

    def test_the_engine_reads_what_the_server_wrote(self):
        engine = web.Works(ModelsHost(self.folders), self.server_folder)
        try:
            engine.host.more_models.append("One.safetensors")
            self.assertEqual(engine.checkpoint_defaults(), {})
            status, _answer = self.post({"kind": "checkpoints", "file": "One.safetensors", "defaults": {"steps": 33, "line": "Pony"}})
            self.assertEqual(status, 200)
            self.assertEqual(engine.checkpoint_defaults(), {"One.safetensors": {"steps": 33, "line": "Pony"}})
            self.assertEqual(engine.checkpoint_lines(), {"One.safetensors": "Pony"})
            # The engine writes; the server's list and its next change see it, nothing lost.
            engine.model_notes.change("loras", "z.safetensors", {"favourite": True})
            found = self.get("/models?kind=loras&favourites=1")
            names = [entry["name"] for entry in json.loads(found[2].decode("utf-8"))["models"]]
            self.assertIn("z", names)
            self.post(self.lora(weight=1.5))
            kept = json.loads(self.notes_file(self.server_folder).decode("utf-8"))["notes"]
            self.assertEqual((kept["loras/z.safetensors"]["favourite"], kept["loras/style.safetensors"]["weight"]), (True, 1.5))
            self.assertEqual(engine.model_notes.find("loras", "style.safetensors")["weight"], 1.5)
        finally:
            engine.library.close()

    def test_the_server_waits_for_the_engines_lock(self):
        lock = os.path.join(self.server_folder, "model-notes.json.lock")
        let_go = hold(lock)
        said = []
        asking = threading.Thread(target=lambda: said.append(self.post(self.lora(note="waited"))))
        asking.start()
        time.sleep(0.6)
        self.assertEqual(said, [], "held while the engine holds the notes")
        let_go()
        asking.join(20)
        self.assertEqual((said[0][0], said[0][1]["mine"]["note"]), (200, "waited"))
        self.assertFalse(os.path.exists(lock))

    def test_many_changes_at_once_lose_none(self):
        files = ["again/one.safetensors", "again/two.safetensors", "linked/deep/linked lora.safetensors", "style.safetensors", "z.safetensors",
                 "flux one.safetensors", "flux two.safetensors", "anima_char.safetensors", "values.safetensors", "pony_style.safetensors"]
        said = []
        threads = [threading.Thread(target=lambda file=file, number=number: said.append(self.post({"kind": "loras", "file": file, "note": "n%d" % number})))
                   for number, file in enumerate(files)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        self.assertEqual([status for status, _answer in said], [200] * len(files))
        kept = json.loads(self.notes_file(self.server_folder).decode("utf-8"))["notes"]
        for number, file in enumerate(files):
            self.assertEqual(kept["loras/" + file]["note"], "n%d" % number)

    def test_a_page_of_another_site_is_refused(self):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/models/note" % self.port,
                                         data=json.dumps(self.lora(note="x")).encode("utf-8"),
                                         headers={"Content-Type": "application/json", "Origin": "http://evil.example"}, method="POST")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=10)
        self.assertEqual(caught.exception.code, 403)
        self.assertNotIn(b'"x"', self.notes_file(self.server_folder))


if __name__ == "__main__":
    unittest.main()
