"""The recipe a sheet was made from (`request["recipe"]`): kept only as an id of a recipe, and
recorded in the params of the pictures, which is how a recipe's card finds its pictures."""
import os
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

GOOD = "0123456789abcdef0123456789abcdef"


class RecipeMarkTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-recipe-mark-")
        self.works = Works(FakeHost(), self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_only_an_id_of_a_recipe_is_kept(self):
        self.assertEqual(self.works.clean({"prompt": "bells", "recipe": GOOD})["recipe"], GOOD)
        for given in (GOOD.upper(), GOOD + "\n", GOOD[:-1], GOOD + "0", "../" + GOOD[:29], "", None, 5, [GOOD], {"id": GOOD}):
            self.assertNotIn("recipe", self.works.clean({"prompt": "bells", "recipe": given}), given)
        self.assertNotIn("recipe", self.works.clean({"prompt": "bells"}))

    def test_the_pictures_record_it(self):
        self.works.answer_sheet({"request": {"prompt": "bells", "count": 2, "seed": 4, "width": 256, "height": 256, "recipe": GOOD}})
        deadline = time.time() + 30
        while time.time() < deadline and self.works.queue.busy():
            time.sleep(0.05)
        pictures = self.works.answer_library()[1]["sheets"][0]["pictures"]
        self.assertEqual(len(pictures), 2)
        self.assertEqual({picture["params"].get("recipe") for picture in pictures}, {GOOD})

if __name__ == "__main__":
    unittest.main()
