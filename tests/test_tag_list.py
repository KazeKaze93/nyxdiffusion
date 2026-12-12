"""The booru tags offered while the words are typed (nyxdiffusion/tag_list.py and /tags/list)."""
import os
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import tag_list  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(text)


class TagListTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.tagger = os.path.join(self.root, "Taggers", "wd", "selected_tags.csv")
        write(self.tagger, "tag_id,name,category,count\n1,general,9,100\n2,1girl,0,500\n3,red_hair,0,40\n4,hatsune_miku,4,90\n")
        self.folder = os.path.join(self.root, "data", "tags")

    def test_the_tagger_list_without_its_ratings_the_most_used_first(self):
        made = tag_list.TagList().get(self.tagger, self.folder)
        self.assertEqual(made["tags"], [["1girl", 0, 500, ""], ["hatsune_miku", 4, 90, ""], ["red_hair", 0, 40, ""]])
        self.assertEqual(made["sources"], ["selected_tags.csv"])

    def test_tagcomplete_lists_are_merged_in_and_read_again_when_changed(self):
        listed = tag_list.TagList()
        write(os.path.join(self.folder, "danbooru.csv"), 'red_hair,0,9000,"redhead,red_hairs"\nsmile,0,7000,""\nbad row,0,many\n')
        made = listed.get(self.tagger, self.folder)
        self.assertEqual(made["tags"][:2], [["red_hair", 0, 9000, "redhead,red_hairs"], ["smile", 0, 7000, ""]])
        self.assertEqual(len(made["tags"]), 4)
        self.assertEqual(made["sources"], ["selected_tags.csv", "danbooru.csv"])
        time.sleep(0.05)
        write(os.path.join(self.folder, "danbooru.csv"), "smile,0,7000\nblush,0,8000,blushing\n")
        self.assertEqual([tag[0] for tag in listed.get(self.tagger, self.folder)["tags"]], ["blush", "smile", "1girl", "hatsune_miku", "red_hair"])

    def test_a_count_past_a_float_is_zero_not_a_failure(self):
        write(self.tagger, "name,category,count\nhuge,0,1e400\ninf,0,inf\nnan,0,nan\nfine,0,3\n")
        # In a tagcomplete list such a count is not digits: the row is skipped.
        write(os.path.join(self.folder, "a.csv"), "big,0,1e400\n")
        made = tag_list.TagList().get(self.tagger, self.folder)
        self.assertEqual(made["tags"], [["fine", 0, 3, ""], ["huge", 0, 0, ""], ["inf", 0, 0, ""], ["nan", 0, 0, ""]])

    def test_the_route_answers_with_no_tagger_and_no_lists(self):
        works = Works(FakeHost(), os.path.join(self.root, "data2"))
        status, made = works.answer_tag_list()
        self.assertEqual((status, made["tags"], made["sources"]), (200, [], []))
        write(os.path.join(works.folder, "tags", "mine.csv"), "cat_ears,0,12\n")
        self.assertEqual(works.answer_tag_list()[1]["tags"], [["cat_ears", 0, 12, ""]])


if __name__ == "__main__":
    unittest.main()
