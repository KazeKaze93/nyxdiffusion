"""A finish in tiles: a picture that cannot go in tiles is finished the plain way, not refused."""
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.jobs import Job  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class Host(FakeHost):
    def __init__(self):
        FakeHost.__init__(self)
        self.asked = []  # (prompt, how) of each finish, in order

    def finish(self, image, params, how):
        self.asked.append((params.get("prompt"), dict(how)))
        return FakeHost.finish(self, image, params, how)


class FinishTilesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.host = Host()
        self.works = Works(self.host, folder=os.path.join(self.root, "works"))

    def picture(self, prompt, **more):
        params = dict(self.works.clean({"prompt": prompt}), seed=3, **more)
        return self.works.library.add(Image.new("RGB", (64, 96), (200, 200, 200)), params, "sheet-1")["id"]

    def run_finish(self, ids):
        how = self.works.clean_finish({"tiles": True, "detail": False})
        self.assertIs(how["tiles"], True)
        job = Job("finish", {"ids": ids, "how": how}, len(ids))
        self.works._run_finish(job)
        finals = {record["params"]["prompt"]: record for record in self.works.library.records() if record.get("kind") == "final"}
        return job, finals

    def test_regions_go_the_plain_way_and_the_others_in_tiles(self):
        regions = {"across": True, "split": [0.5], "prompts": ["a girl", "a boy"], "negatives": ["", ""]}
        job, finals = self.run_finish([self.picture("two people", regions=regions), self.picture("a lighthouse")])
        # Both are finished; only the plain one in tiles.
        self.assertEqual(job.done, 2)
        self.assertEqual(sorted(finals), ["a lighthouse", "two people"])
        asked = dict((prompt, how["tiles"]) for prompt, how in self.host.asked)
        self.assertEqual(asked, {"two people": False, "a lighthouse": True})
        self.assertIs(finals["a lighthouse"]["params"]["finish"]["tiles"], True)
        self.assertNotIn("tiles_not", finals["a lighthouse"]["params"]["finish"])
        held = finals["two people"]["params"]["finish"]
        self.assertIs(held["tiles"], False)
        self.assertIn("regions", held["tiles_not"])
        # The job reports one picture the plain way, and why.
        self.assertEqual(job.describe()["notes"], {"plain": 1, "why": [held["tiles_not"]]})
        self.assertIs(job.describe()["tiles"], True)

    def test_reasons_are_counted_once_each(self):
        regions = {"across": True, "split": [0.5], "prompts": ["a", "b"], "negatives": ["", ""]}
        job, _ = self.run_finish([self.picture("one", regions=regions), self.picture("two", regions=regions),
                                  self.picture("three", sampling={"hypertile": {}})])
        notes = job.describe()["notes"]
        self.assertEqual(notes["plain"], 3)
        self.assertEqual(len(notes["why"]), 2)
        self.assertTrue(any("HyperTile" in why for why in notes["why"]))

    def test_no_notes_when_all_go_in_tiles(self):
        job, _ = self.run_finish([self.picture("a lighthouse")])
        self.assertEqual(job.describe()["notes"], {})


class RecipeTilesTest(unittest.TestCase):
    def test_a_recipe_keeps_tiles(self):
        from nyxdiffusion import recipes

        kept = recipes.clean({"kind": recipes.MARK, "name": "tiled", "request": {"prompt": "a lighthouse"}, "finish": {"scale": 2, "denoise": 0.4, "tiles": True}})
        self.assertIs(kept["finish"]["tiles"], True)

    def test_a_recipe_saved_before_the_rename_is_taken_in(self):
        from nyxdiffusion import recipes

        kept = recipes.clean({"kind": "nyxxworks-recipe", "name": "old", "request": {"prompt": "a lighthouse"}})
        self.assertEqual((kept["kind"], kept["name"]), (recipes.MARK, "old"))


if __name__ == "__main__":
    unittest.main()
