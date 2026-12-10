import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import library_search  # noqa: E402


def draft(number, prompt, model="sdxl\\nyx.safetensors [0123abcd]", cards=(), picked=False, rejected=False, gone=False, negative=""):
    record = {"id": "d%d" % number, "sheet": "s%d" % (number // 10), "created": 1000.0 + number, "width": 512, "height": 512,
              "params": {"prompt": prompt, "negative": negative, "model": model, "seed": number,
                         "cards": [{"source": source, "name": name} for source, name in cards]},
              "picked": picked, "rejected": rejected, "station": "pick", "kind": "draft", "parent": ""}
    if gone:
        record["gone"] = True
    return record


RECORDS = [
    draft(1, "a fox in the snow <lora:winter_light:0.8>", cards=[("styles_core.csv", "Style_Ink")], picked=True),
    draft(2, "a fox at the sea", model="sd15.safetensors", rejected=True),
    draft(3, "a lighthouse <lora:sub/Winter_Light:1>", cards=[("styles_core.csv", "Style_Ink"), ("styles_core.csv", "Light_Dusk")]),
    draft(4, "an old fox", gone=True),
    draft(5, "a cat", negative="fox"),
    {"id": "f1", "sheet": "s0", "created": 2000.0, "params": {"prompt": "a fox in the snow"}, "kind": "final", "parent": "d1",
     "picked": False, "rejected": False},
    {"id": "f2", "sheet": "s0", "created": 2001.0, "params": {"prompt": "a fox in the snow"}, "kind": "final", "parent": "d1",
     "picked": False, "rejected": False},
]


def ids(answer):
    return [picture["id"] for picture in answer["pictures"]]


class SearchTest(unittest.TestCase):
    def find(self, **query):
        return library_search.search(RECORDS, query, lambda source, name: {"title": name.replace("_", " "), "category": "STYLE"})

    def test_all_the_pictures_of_the_sheets_kept_the_newest_first(self):
        answer = self.find()
        self.assertEqual(ids(answer), ["d5", "d3", "d2", "d1"])  # finals stand for their draft, not beside it
        self.assertEqual((answer["total"], answer["gone"]), (4, 1))
        # A picked picture shows its newest version, as in the tray.
        self.assertEqual([picture["final"] for picture in answer["pictures"]], ["", "", "", "f2"])

    def test_words_are_found_in_the_words_and_the_negative_all_of_them(self):
        self.assertEqual(ids(self.find(words="FOX")), ["d5", "d2", "d1"])
        self.assertEqual(ids(self.find(words="fox snow")), ["d1"])
        # One thrown away matched too: it is counted, not shown.
        self.assertEqual(self.find(words="old fox")["gone"], 1)

    def test_a_card_a_checkpoint_and_a_lora(self):
        self.assertEqual(ids(self.find(card={"source": "styles_core.csv", "name": "Style_Ink"})), ["d3", "d1"])
        self.assertEqual(ids(self.find(card={"source": "other.csv", "name": "Style_Ink"})), [])  # a card is its file and its name
        self.assertEqual(ids(self.find(model="nyx.safetensors")), ["d5", "d3", "d1"])  # by its file, whatever the host wrote
        self.assertEqual(ids(self.find(lora="WINTER_LIGHT")), ["d3", "d1"])

    def test_dates_and_marks(self):
        self.assertEqual(ids(self.find(since=1002, until=1005)), ["d3", "d2"])
        self.assertEqual(ids(self.find(mark="picked")), ["d1"])
        self.assertEqual(ids(self.find(mark="rejected")), ["d2"])
        self.assertEqual(ids(self.find(mark="unmarked")), ["d5", "d3"])
        self.assertEqual(ids(self.find(mark="nonsense")), ["d5", "d3", "d2", "d1"])

    def test_a_page_at_a_time(self):
        first = self.find(limit=2)
        second = self.find(limit=2, offset=2)
        self.assertEqual((ids(first), ids(second), first["total"]), (["d5", "d3"], ["d2", "d1"], 4))

    def test_the_choices_are_those_of_the_pictures_kept(self):
        choices = self.find(words="nothing like it")["choices"]
        self.assertEqual(choices["models"], [{"name": "nyx.safetensors", "count": 3}, {"name": "sd15.safetensors", "count": 1}])
        self.assertEqual(choices["loras"], [{"name": "winter_light", "count": 2}])
        self.assertEqual([(card["name"], card["title"], card["count"]) for card in choices["cards"]],
                         [("Style_Ink", "Style Ink", 2), ("Light_Dusk", "Light Dusk", 1)])
        self.assertEqual((choices["first"], choices["last"]), (1001.0, 1005.0))


if __name__ == "__main__":
    unittest.main()
