"""The checkpoint a picture names (checkpoint_names.py and checkpoint_names.rs): A1111 writes its
file's name without the ending and the folder, and the first ten signs of its sha256 beside it.
Every way in, on the engine and on the app's server: reading a file, adding a picture, a recipe
made from one and used, and finishing one."""
import json
import io
import os
import shutil
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, PngImagePlugin  # noqa: E402

import test_recipes_share_rust as share  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401
from test_recipes_share_rust import sha, tensors  # noqa: E402

from nyxdiffusion import checkpoint_names  # noqa: E402
from nyxdiffusion.jobs import Job  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

A, B = os.path.join("a", "nyx.safetensors"), os.path.join("b", "nyx.safetensors")
LOADED = "Aardvark.safetensors"  # the first of the list is the one loaded


def written(model, code=""):
    """A picture as A1111 saves it."""
    info = PngImagePlugin.PngInfo()
    said = "Model hash: %s, " % code if code else ""
    info.add_text("parameters", "a lighthouse\nNegative prompt: blur\nSteps: 20, Sampler: Euler a, Schedule type: Karras, CFG scale: 5, Seed: 7, Size: 64x64, %sModel: %s, Version: v1.10.1" % (said, model))
    into = io.BytesIO()
    Image.new("RGB", (64, 64), (90, 140, 200)).save(into, "PNG", pnginfo=info)
    return into.getvalue()


class FindTest(unittest.TestCase):
    def test_the_same_as_the_server_finds(self):
        """[MODEL-126] The cases of checkpoint_names.rs."""
        models = ["a\\nyx.safetensors", "b\\nyx.safetensors", "one.v1.5.safetensors", "sd/two.ckpt", "renamed.safetensors"]
        shas = {models[1]: "0123456789ab" + "0" * 52, "renamed.safetensors": "f" * 12 + "0" * 52}

        def is_(wanted, name, code, among, known=True):
            self.assertEqual(tuple(checkpoint_names.find(name, code, among, lambda one: shas.get(one, "") if known else "")), wanted, (name, code))
        is_(("one.v1.5.safetensors", 1, False), "one.v1.5", "", models)
        is_(("sd/two.ckpt", 1, False), "two", "", models)
        is_((None, 0, False), "two.safetensors", "", models)
        is_((None, 0, False), "gone", "", models)
        is_((None, 0, False), "", "0123456789", models)
        is_((models[1], 1, False), "b/nyx.safetensors", "", models)
        is_((models[1], 1, False), "nyx", "0123456789", models)
        is_((models[1], 1, False), "nyx.safetensors [0123456789]", "", models)
        is_((models[0], 2, False), "nyx", "", models)
        is_((models[0], 2, False), "nyx", "0123456789", models, known=False)
        is_((models[0], 1, False), "nyx", "aaaaaaaaaa", models)
        is_((models[0], 2, False), "nyx", "01234567", models)
        is_((models[1], 1, True), "nyx", "aaaaaaaaaa", models[1:])
        is_(("renamed.safetensors", 1, False), "first", "ffffffffff", models)


NOISE = "Sampling options in use: a1111noise."


class EveryWayTest(share.CivitaiRig):
    def setUp(self):
        share.CivitaiRig.setUp(self)
        self.side = share.Side(self, "a")
        kinds = self.side.kinds["checkpoints"]
        self.side.works.host.merge_source = lambda name: os.path.join(kinds, name)
        self.data = {LOADED: tensors(1), A: tensors(2), B: tensors(3), "dream.v1.5.safetensors": tensors(4)}
        for name, data in self.data.items():
            path = self.side.put("checkpoints", name.replace("\\", "/"), data)
            if name == B:  # the only one whose sha256 is known
                with open(os.path.splitext(path)[0] + ".json", "w") as handle:
                    json.dump({"sha256": sha(data).upper()}, handle)
        Library(self.side.data).close()  # the engine makes it as it starts
        self.side.start()

    def tearDown(self):
        self.side.end()
        share.CivitaiRig.tearDown(self)

    def ways(self, model, code=""):
        """What each way in takes: the file read, the recipe made from it, that recipe used, its
        notes; each asked of the engine and of the server, which must agree. Then the engine's job."""
        data, works, side = written(model, code), self.side.works, self.side
        read = works.answer_picture_read(data)
        self.assertEqual(side.ask("/picture/read", raw=data), read)
        mine = works.answer_import(data)[1]["picture"]
        status, answer = side.ask("/import", raw=data)
        self.assertEqual(status, 200, answer)
        theirs = answer["picture"]
        self.assertEqual((theirs["params"]["model"], theirs["params"].get("modelHash")), (model, code or None))
        self.assertEqual(dict(theirs["params"], imported=""), dict(mine["params"], imported=""))
        made = works.answer_recipe_from({"id": mine["id"], "name": "One"})[1]["recipe"]
        same = side.ask("/recipes/from", {"id": theirs["id"], "name": "One"})[1]["recipe"]
        self.assertEqual(same["request"], made["request"])
        used, there = works.answer_recipe_use({"id": made["id"]})[1], side.ask("/recipes/use", {"id": same["id"]})[1]
        self.assertEqual((there["request"]["model"], there["notes"]), (used["request"]["model"], used["notes"]))
        job = Job("finish", {}, 1)
        record = works._with_checkpoint(job, mine)
        self.assertNotIn("modelHash", record["params"] if record["params"]["model"] != model else {})
        # The noise of an A1111 picture comes with it: said each time, and not what is asked here.
        self.assertIn(NOISE, there["notes"])
        there["notes"].remove(NOISE)
        return read[1], made["request"]["model"], there, (record["params"]["model"], job.notes)

    def test_a_name_without_its_ending(self):
        """[MODEL-126] "Model: dream.v1.5" was not here, and the loaded checkpoint was used in its place."""
        read, kept, used, done = self.ways("dream.v1.5")
        self.assertEqual((read["host"]["model"], read["take"]["model"]), ({"here": True, "name": "dream.v1.5"}, "dream.v1.5.safetensors"))
        self.assertEqual((kept, used["request"]["model"], used["notes"]), ("dream.v1.5.safetensors", "dream.v1.5.safetensors", []))
        self.assertEqual(done, ("dream.v1.5.safetensors", {}))

    def test_two_of_one_name_are_told_apart_by_the_hash(self):
        """[MODEL-127] Of two files of one name the first was taken, though the hash says which."""
        read, kept, used, done = self.ways("nyx", sha(self.data[B])[:10])
        self.assertEqual((read["host"]["model"], read["take"]["model"]), ({"here": True, "name": "nyx"}, B))
        self.assertEqual((kept, used["request"]["model"], used["notes"], done), (B, B, [], (B, {})))

    def test_a_hash_the_server_worked_out(self):
        """[MODEL-127] What the server knows of a file (model-hashes.json) the engine reads too, and only for the file as it was."""
        side, need = self.side, {"kind": "checkpoint", "name": "nyx.safetensors", "size": len(self.data[A]), "sha256": sha(self.data[A])}
        side.files({"kind": share.recipes.MARK, "name": "One", "request": {"prompt": "a", "model": "nyx.safetensors"}, "files": [need]}, read=True)
        shutil.copy(os.path.join(side.data, "model-hashes.json"), side.works.folder)
        self.assertEqual(self.ways("nyx", sha(self.data[A])[:10])[3], (A, {}))
        side.put("checkpoints", A.replace("\\", "/"), tensors(9))
        self.assertEqual(side.works._checkpoint_shas()(A), "")

    def test_two_of_one_name_that_cannot_be_told_apart_are_said(self):
        """[MODEL-127] Nothing said that another file of that name is here."""
        read, kept, used, done = self.ways("nyx")
        self.assertEqual((read["host"]["model"], read["take"]["model"]), ({"here": True, "name": "nyx", "alike": 2}, A))
        self.assertEqual((kept, used["request"]["model"], used["notes"]), ("nyx", A, ["Several checkpoints here are called nyx: %s is used." % A]))
        self.assertEqual(done, (A, {"alike": ["nyx", A]}))

    def test_the_file_here_is_another_one(self):
        """[MODEL-127] One of that name whose hash is another is used, and it is said."""
        os.remove(os.path.join(self.side.kinds["checkpoints"], A))
        read, kept, used, done = self.ways("nyx", "ab" * 5)
        self.assertEqual(read["host"]["model"], {"here": True, "name": "nyx", "other": True})
        self.assertEqual((kept, used["request"]["model"], used["notes"]),
                         ("nyx [ababababab]", B, ["The checkpoint %s here is another file than the one the picture was made with." % B]))
        self.assertEqual(done, (B, {"other": ["nyx", B]}))

    def test_one_not_here(self):
        """[MODEL-126] A recipe made from a picture whose checkpoint is not here named the loaded one."""
        read, kept, used, done = self.ways("elsewhere", "cd" * 5)
        self.assertEqual((read["host"]["model"]["here"], kept, used["request"]["model"]), (False, "elsewhere [cdcdcdcdcd]", ""))
        self.assertEqual(used["notes"], ["The checkpoint elsewhere is not here: the one that is loaded is used."])
        self.assertEqual(done, (LOADED, {"gone": "elsewhere"}))


if __name__ == "__main__":
    unittest.main()
