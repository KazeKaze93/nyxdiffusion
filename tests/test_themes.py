"""Themes of the page made by others (nyxdiffusion/themes.py): only colours of the page's own
variables are taken, from the data folder and the add-ons that are on."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import themes  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class ThemesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-themes-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_colours_are_read_as_the_page_writes_them(self):
        self.assertEqual(themes.colour("24 95% 53%"), "24 95% 53%")
        self.assertEqual(themes.colour(" 210.5 40%  8% "), "210.5 40% 8%")
        self.assertEqual(themes.colour("#ff0000"), "0 100% 50%")
        self.assertEqual(themes.colour("#fff"), "0 0% 100%")
        for wrong in ("400 10% 10%", "10 10 10", "red", "#12345", "url(x)", 12, None):
            self.assertIsNone(themes.colour(wrong), wrong)

    def test_a_theme_sets_only_the_colours_the_page_has(self):
        made = themes.clean({"name": "  Sea ", "base": "light", "tokens": {
            "--background": "#e0f2fe", "primary": "199 89% 48%", "font-family": "Comic Sans", "card": "url(evil)", "cat-3": "#0f0"}})
        self.assertEqual(made, {"name": "Sea", "base": "light", "tokens": {"background": "204 94% 94%", "primary": "199 89% 48%", "cat-3": "120 100% 50%"}})
        self.assertEqual(themes.clean({"tokens": {"primary": "#000"}}, "file")["base"], "dark")
        self.assertEqual(themes.clean({"tokens": {"primary": "#000"}, "base": "blue"}, "file")["name"], "file")
        self.assertIsNone(themes.clean({"name": "Nothing", "tokens": {"font": "x"}}))
        self.assertIsNone(themes.clean(["not", "a", "theme"]))

    def test_the_route_lists_the_folder_then_the_addons(self):
        works = Works(FakeHost(), self.folder)
        folder = os.path.join(self.folder, "themes")
        os.makedirs(folder)
        with io.open(os.path.join(folder, "sea.json"), "w", encoding="utf-8") as handle:
            json.dump({"name": "Sea", "base": "light", "tokens": {"primary": "#0ea5e9"}}, handle)
        with io.open(os.path.join(folder, "broken.json"), "w", encoding="utf-8") as handle:
            handle.write("{not json")
        with io.open(os.path.join(folder, "notes.txt"), "w", encoding="utf-8") as handle:
            handle.write("not a theme")
        status, answer = works.answer_themes()
        self.assertEqual(status, 200)
        self.assertEqual(answer["folder"], folder)
        self.assertEqual(answer["themes"], [{"id": "sea", "name": "Sea", "base": "light", "tokens": {"primary": "199 89% 48%"}, "from": ""}])
        # An add-on's theme comes after, known by the add-on.
        theme = os.path.join(self.folder, "plum.json")
        with io.open(theme, "w", encoding="utf-8") as handle:
            json.dump({"name": "Plum", "tokens": {"primary": "#7e22ce"}}, handle)
        listed = themes.found(folder, [(theme, "night-pack", "Night pack")])
        self.assertEqual([(one["id"], one["name"], one["from"]) for one in listed], [("sea", "Sea", ""), ("night-pack/plum", "Plum", "Night pack")])


if __name__ == "__main__":
    unittest.main()
