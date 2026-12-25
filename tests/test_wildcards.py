"""Style Grid's {sg:...} tokens (nyxdiffusion/wildcards.py) and favourite cards. What a sheet's pictures
draw is drawn by the app's server now, by these rules: test_expand_rust.py holds it to them."""
import io
import os
import shutil
import sys
import tempfile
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

    def test_a_pack_after_an_at_sign_draws_from_that_pack_alone(self):
        """[STYLE-006] A random style took from every pack, whichever was open."""
        pool = {"hair": [{"name": "HAIR_A", "prompt": "a", "negative_prompt": "", "source": "My Pack.csv"},
                         {"name": "HAIR_B", "prompt": "b", "negative_prompt": "", "source": "add-on/other.csv"}],
                "odd@name": [{"name": "X_C", "prompt": "c", "negative_prompt": "", "source": "other.csv"}]}
        drawn = lambda text: {wildcards.resolve(text, pool, "prompt", seed)[0] for seed in range(30)}  # noqa: E731
        self.assertEqual(drawn("{sg:hair@my pack}"), {"a"})
        self.assertEqual(drawn("{sgd:hair@Add-on/Other.csv}"), {"b"})
        self.assertEqual(drawn("{sg:hair@my pack:a}"), {"a"})
        self.assertEqual(drawn("{sg:hair}"), {"a", "b"})
        self.assertEqual(drawn("{sg:hair@gone}"), {""})
        self.assertEqual(drawn("{sg:odd@name}"), {"c"})                                        # a category's own @

    def test_a_style_of_several_packs_is_drawn_no_oftener_than_the_others(self):
        """[STYLE-020] A style in five packs came up five times as often as one in a single pack."""
        red = [{"name": "HAIR_Red", "prompt": "red", "negative_prompt": "", "source": "%d.csv" % n} for n in range(5)]
        alone = [{"name": "HAIR_Blue", "prompt": "blue", "negative_prompt": "", "source": "0.csv"},
                 {"name": "HAIR_Red", "prompt": "red", "negative_prompt": "grey", "source": "9.csv"}]    # another negative: another style
        drawn = [wildcards.resolve("{sg:hair}", {"hair": red + alone}, "prompt", seed)[1][0][1] for seed in range(900)]
        for of in (red[0], alone[0], alone[1]):
            self.assertTrue(240 < sum(card is of for card in drawn) < 360, of)
        self.assertEqual(wildcards.distinct(POOL["hair"]), POOL["hair"])                       # none twice: the draws of old seeds stay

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

LISTS = {"colours": ["red", "blue", "{dark|light} green"], "colours-warm": ["orange"], "people/africa": ["Namibian"],
         "people/asia": ["Thai"], "season": ["summer", "__colours__ autumn"]}


class VariantsTest(unittest.TestCase):
    def draws(self, text, times=200):
        return set(wildcards.expand(text, LISTS, seed) for seed in range(times))

    def test_one_of_the_options_the_same_for_the_same_seed(self):
        self.assertEqual(self.draws("a {red|blue} dress"), {"a red dress", "a blue dress"})
        self.assertEqual(wildcards.expand("{a|b|c|d}", LISTS, 7, 2), wildcards.expand("{a|b|c|d}", LISTS, 7, 2))
        self.assertEqual(len(set(wildcards.expand("{a|b|c|d}", LISTS, 7, index) for index in range(40))), 4)
        self.assertEqual(self.draws("{a}"), {"a"})

    def test_weights_counts_ranges_and_joiners(self):
        self.assertEqual(self.draws("{0::never|always}"), {"always"})
        counts = [wildcards.expand("{9::common|1::rare}", LISTS, seed) for seed in range(400)]
        self.assertGreater(counts.count("common"), 300)
        two = self.draws("{2$$a|b|c}")
        self.assertTrue(all(len(one.split(", ")) == 2 and len(set(one.split(", "))) == 2 for one in two))
        self.assertEqual(len(two), 6)                                     # none twice, either order
        self.assertEqual({len(one.split(" and ")) for one in self.draws("{1-3$$ and $$a|b|c|d}")}, {1, 2, 3})
        self.assertEqual({len(one.split(", ")) for one in self.draws("{-2$$a|b|c}")}, {1, 2})
        self.assertEqual(self.draws("{5$$a|b}"), {"a, b", "b, a"})        # no more than there are

    def test_wildcard_lists_nested_globbed_and_inside_variants(self):
        self.assertEqual(self.draws("__colours__"), {"red", "blue", "dark green", "light green"})
        self.assertEqual(self.draws("__season__"), {"summer", "red autumn", "blue autumn", "dark green autumn", "light green autumn"})
        self.assertEqual(self.draws("__colours*__"), {"red", "blue", "dark green", "light green", "orange"})
        self.assertEqual(self.draws("__people/**__"), {"Namibian", "Thai"})
        three = self.draws("{3$$__colours__}")
        self.assertTrue(all(len(one.split(", ")) == 3 for one in three))
        self.assertEqual(self.draws("__unknown__ hat"), {"__unknown__ hat"})    # left as written

    def test_style_grid_tokens_and_escaped_braces_stay(self):
        self.assertEqual(self.draws("{sg:hair}, {sgd:scene:park}"), {"{sg:hair}, {sgd:scene:park}"})
        self.assertEqual(self.draws(r"\{json\} {x|x}"), {"{json} x"})
        self.assertTrue(wildcards.has_variants("a {x|y}") and wildcards.has_variants("__x__"))
        self.assertFalse(wildcards.has_variants(r"{sg:hair}, \{x\}, (a:1.2), [a|b], a_b"))

    def test_lists_read_from_folders_comments_and_the_first_name_kept(self):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        os.makedirs(os.path.join(folder, "People"))
        with io.open(os.path.join(folder, "Colours.txt"), "w", encoding="utf-8") as handle:
            handle.write("# a comment\nred\n\n  blue  \n")
        with io.open(os.path.join(folder, "People", "Asia.txt"), "w", encoding="utf-8") as handle:
            handle.write("Thai\n")
        extra = os.path.join(folder, "other.txt")
        with io.open(extra, "w", encoding="utf-8") as handle:
            handle.write("green\n")
        found = wildcards.read_lists(folder, [(extra, "colours"), (extra, "more")])
        self.assertEqual(found["colours"], ["red", "blue"])
        self.assertEqual(found["people/asia"], ["Thai"])
        self.assertEqual(found["more"], ["green"])



if __name__ == "__main__":
    unittest.main()
