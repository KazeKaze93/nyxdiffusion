"""Style Grid's {sg:...} tokens (nyxdiffusion/wildcards.py) and favourite cards."""
import io
import os
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import wildcards  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

POOL = {"hair": [{"name": "HAIR_Red", "prompt": "red hair", "negative_prompt": "blue hair", "source": "a.csv"},
                 {"name": "HAIR_Blue", "prompt": "blue hair", "negative_prompt": "red hair", "source": "a.csv"},
                 {"name": "HAIR_BlueLong", "prompt": "long blue hair", "negative_prompt": "", "source": "a.csv"}],
        "scene": [{"name": "SCENE_Park", "prompt": "park, {sg:hair}", "negative_prompt": "", "source": "a.csv"}]}


class WildcardsTest(unittest.TestCase):
    def test_a_slice_keeps_its_includes_less_its_excludes(self):
        names = lambda found: [card["name"] for card in found]  # noqa: E731
        self.assertEqual(names(wildcards.slice_of(POOL["hair"], "hair", "Blue*")), ["HAIR_Blue", "HAIR_BlueLong"])
        self.assertEqual(names(wildcards.slice_of(POOL["hair"], "hair", "-blue*")), ["HAIR_Red"])
        self.assertEqual(names(wildcards.slice_of(POOL["hair"], "hair", "red, bluelong")), ["HAIR_Red", "HAIR_BlueLong"])
        self.assertEqual(wildcards.parse(" Hair : red, -x "), ("hair", "red, -x"))
        self.assertEqual(wildcards.normalized("B, a ,"), "a,b")

    def test_the_same_seed_and_picture_draw_the_same_and_the_negative_follows(self):
        one = wildcards.resolve("1girl, {sg:hair}", POOL, "prompt", 7, 2)
        again = wildcards.resolve("1girl, {sg:hair}", POOL, "prompt", 7, 2)
        self.assertEqual(one[0], again[0])
        negative = wildcards.resolve("lowres, {sg:hair}", POOL, "negative_prompt", 7, 2, paired=one[1])[0]
        card = one[1][0][1]
        self.assertEqual(one[0], "1girl, " + card["prompt"])
        self.assertEqual(negative, ("lowres, " + card["negative_prompt"]) if card["negative_prompt"] else "lowres, ")
        self.assertEqual(wildcards.resolve("{sg:hair:red}", POOL)[0], "red hair")
        self.assertEqual(wildcards.resolve("a {sg:hair:nothing} b", POOL)[0], "a  b")          # an empty slice: nothing
        self.assertEqual(wildcards.resolve("a {sg:unknown} b", POOL)[0], "a  b")              # no such category: left out
        made, picks = wildcards.resolve("{sg:scene}", POOL, "prompt", 3, 0)                    # a card with a token in it
        self.assertTrue(made.startswith("park, ") and "{" not in made)
        self.assertEqual(len(picks), 2)

    def test_a_deck_gives_every_card_before_one_again(self):
        drawn = [wildcards.resolve("{sgd:hair}", POOL, "prompt", 11, index)[0] for index in range(6)]
        self.assertEqual(sorted(drawn[:3]), sorted(["red hair", "blue hair", "long blue hair"]))
        self.assertEqual(sorted(drawn[3:]), sorted(["red hair", "blue hair", "long blue hair"]))
        self.assertNotEqual(drawn[2], drawn[3])                                                # no card twice at a seam
        self.assertEqual(sorted(wildcards.deck_position(5, 9, "x", index) for index in range(5)), [0, 1, 2, 3, 4])


class SheetAndFavouritesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        styles = os.path.join(self.folder, "styles")
        os.makedirs(styles)
        with io.open(os.path.join(styles, "one.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write("name,prompt,negative_prompt\nHAIR_Red,red hair,blue hair\nHAIR_Blue,blue hair,red hair\n"
                         "HAIR_Green,green hair,\nSCENE_Park,park,indoors\n")
        self.works = Works(FakeHost(), os.path.join(self.folder, "data"), styles)

    def test_each_picture_of_a_sheet_draws_its_own_cards(self):
        works = self.works
        works.answer_sheet({"request": {"prompt": "1girl, {sgd:hair}", "negative": "lowres, {sgd:hair}", "count": 3, "seed": 50,
                                        "width": 256, "height": 320}})
        end = time.time() + 10
        while works.queue.busy() and time.time() < end:
            time.sleep(0.02)
        pictures = works.answer_library()[1]["sheets"][0]["pictures"]
        prompts = sorted(p["params"]["prompt"] for p in pictures)
        self.assertEqual(prompts, ["1girl, blue hair", "1girl, green hair", "1girl, red hair"])   # a deck: each once
        for picture in pictures:
            params = picture["params"]
            drawn = params["drawn"][0]
            self.assertEqual((drawn["category"], drawn["source"]), ("hair", "one.csv"))
            self.assertIn(params["prompt"].split(", ")[1].split()[0], drawn["name"].lower())
            self.assertEqual(params["own"]["prompt"], "1girl, {sgd:hair}")                       # the words as written
        self.assertEqual(sorted(p["params"]["seed"] for p in pictures), [50, 51, 52])

    def test_favourite_cards_are_marked_and_can_be_listed_alone(self):
        works = self.works
        self.assertEqual(works.answer_card_favourite({"source": "one.csv", "name": "Nope", "favourite": True})[0], 404)
        self.assertEqual(works.answer_card_favourite({"source": "one.csv", "name": "HAIR_Blue", "favourite": True})[1]["favourite"], True)
        found = works.answer_cards_find({"source": "one.csv"})[1]["cards"]
        self.assertEqual([card["name"] for card in found if card["favourite"]], ["HAIR_Blue"])
        alone = works.answer_cards_find({"favourites": "1"})[1]
        self.assertEqual(([card["name"] for card in alone["cards"]], alone["total"]), (["HAIR_Blue"], 1))
        works.answer_card_favourite({"source": "one.csv", "name": "HAIR_Blue", "favourite": False})
        self.assertEqual(works.answer_cards_find({"favourites": "1"})[1]["total"], 0)
        # They outlive a restart.
        works.answer_card_favourite({"source": "one.csv", "name": "SCENE_Park", "favourite": True})
        again = Works(FakeHost(), os.path.join(self.folder, "data"), os.path.join(self.folder, "styles"))
        self.assertEqual([card["name"] for card in again.answer_cards_find({"favourites": "1"})[1]["cards"]], ["SCENE_Park"])


if __name__ == "__main__":
    unittest.main()
