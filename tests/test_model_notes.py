"""NyxDiffusion's own notes on the host's models (nyxdiffusion/model_notes.py and its routes)."""
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import model_notes  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def safetensors(path):
    header = json.dumps({"__metadata__": {}}).encode("utf-8")
    with open(path, "wb") as target:
        target.write(struct.pack("<Q", len(header)) + header)


class ModelNotesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.notes = model_notes.ModelNotes(os.path.join(self.root, "data", "model-notes.json"))

    def test_values_are_checked(self):
        made = model_notes.clean_change({"favourite": True, "weight": 7, "triggers": ["  hero  ", "", "hero", 5, "red scarf"],
                                         "note": "  kept  ", "defaults": {"steps": 900, "cfg": 4.567, "width": 1001,
                                                                          "sampler": " Euler a ", "unknown": 1}})
        self.assertEqual(made, {"favourite": True, "weight": 2.0, "triggers": ["hero", "red scarf"], "note": "kept",
                                "defaults": {"steps": 150, "cfg": 4.57, "width": 1000, "sampler": "Euler a"}})
        gone = model_notes.clean_change({"favourite": False, "weight": "x", "triggers": None, "note": "", "defaults": {}})
        self.assertEqual(model_notes.clean_change({"triggers": []}), {"triggers": []})
        self.assertEqual(gone, {"favourite": None, "weight": None, "triggers": None, "note": None, "defaults": None})
        self.assertEqual(model_notes.clean_change({"weight": -0.555})["weight"], -0.56)
        self.assertEqual(model_notes.clean_change("nothing"), {})

    def test_kept_changed_and_taken_away(self):
        made = self.notes.change("loras", "style/Look.safetensors", {"favourite": True, "weight": 0.7})
        self.assertEqual(made, {"favourite": True, "weight": 0.7})
        self.notes.change("loras", "style/Look.safetensors", {"note": "soft"})
        again = model_notes.ModelNotes(self.notes.path)      # read back from the file
        self.assertEqual(again.find("loras", "style/Look.safetensors"), {"favourite": True, "weight": 0.7, "note": "soft"})
        self.notes.change("loras", "style/Look.safetensors", {"favourite": False, "weight": None, "note": ""})
        self.assertEqual(self.notes.all(), {})               # nothing left: no note at all
        with self.assertRaises(ValueError):
            self.notes.change("things", "x", {"favourite": True})

    def test_a_note_follows_its_file_to_another_folder(self):
        self.notes.change("loras", "old/Look.safetensors", {"favourite": True}, sha256="ABC")
        self.assertEqual(self.notes.find("loras", "new/Look.safetensors", "abc"), {"favourite": True})
        self.assertEqual(self.notes.find("checkpoints", "new/Look.safetensors", "abc"), {})   # not another kind's
        self.notes.change("loras", "new/Look.safetensors", {"weight": 0.5}, sha256="abc")
        self.assertEqual(list(self.notes.all()), ["loras/new/Look.safetensors"])
        self.assertEqual(self.notes.find("loras", "new/Look.safetensors"), {"favourite": True, "weight": 0.5})

    def test_model_205_a_note_is_not_passed_to_another_model_of_the_name(self):
        """[MODEL-225] Its trigger words and weight went to whatever took the name later."""
        self.notes.change("loras", "Look.safetensors", {"weight": 0.7, "triggers": ["old look"]}, sha256="ABC", size=100)
        self.assertEqual(self.notes.find("loras", "Look.safetensors", "def", 100), {})
        self.assertEqual(self.notes.change("loras", "Look.safetensors", {"note": "new"}, sha256="def", size=100), {"note": "new"})
        self.assertEqual(self.notes.find("loras", "Look.safetensors", "def", 100), {"note": "new"})
        # The first model comes back, under its name or another: its note is there.
        for file in ("Look.safetensors", "sub/Again.safetensors"):
            self.assertEqual(self.notes.find("loras", file, "abc", 100), {"weight": 0.7, "triggers": ["old look"]})
        self.assertEqual(self.notes.change("loras", "Look.safetensors", {"favourite": True}, sha256="abc", size=100)["weight"], 0.7)
        self.assertEqual(self.notes.find("loras", "Look.safetensors", "def", 100), {"note": "new"})
        # Without a hash the size tells; a note from before there was one stays with the name.
        self.notes.change("loras", "Bare.safetensors", {"weight": 0.4}, size=10)
        self.assertEqual((self.notes.find("loras", "Bare.safetensors", "", 11), self.notes.find("loras", "Bare.safetensors", "", 10)), ({}, {"weight": 0.4}))
        self.notes.change("loras", "Bare.safetensors", {"weight": 0.5}, size=11)
        self.assertEqual((self.notes.find("loras", "Bare.safetensors", "", 11), self.notes.find("loras", "Bare.safetensors", "", 10)), ({"weight": 0.5}, {"weight": 0.4}))
        self.notes.change("loras", "Older.safetensors", {"weight": 0.4})
        self.assertEqual(self.notes.find("loras", "Older.safetensors", "abc123", 12), {"weight": 0.4})

    def test_through_the_routes(self):
        loras = os.path.join(self.root, "Lora")
        os.makedirs(loras)
        safetensors(os.path.join(loras, "Look.safetensors"))
        safetensors(os.path.join(loras, "Other.safetensors"))

        class Host(FakeHost):
            def model_folders(self):
                return {"loras": [loras]}

        works = Works(Host(), folder=os.path.join(self.root, "works"))
        status, answer = works.answer_model_note({"kind": "loras", "file": "Look.safetensors", "favourite": True,
                                                  "triggers": ["look style"], "sha256": "ignored"})
        self.assertEqual((status, answer["mine"]), (200, {"favourite": True, "triggers": ["look style"]}))
        self.assertEqual(works.answer_model_note({"kind": "loras", "file": "Missing.safetensors", "favourite": True})[0], 404)
        self.assertEqual(works.answer_model_note({"kind": "things", "file": "Look.safetensors"})[0], 400)
        listed = dict((entry["name"], entry["mine"]) for entry in works.answer_models({"kind": "loras"})[1]["models"])
        self.assertEqual(listed, {"Look": {"favourite": True, "triggers": ["look style"]}, "Other": {}})
        favourites = works.answer_models({"kind": "loras", "favourites": "1"})[1]["models"]
        self.assertEqual([entry["name"] for entry in favourites], ["Look"])


if __name__ == "__main__":
    unittest.main()
