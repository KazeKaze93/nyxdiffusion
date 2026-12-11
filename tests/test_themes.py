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


if __name__ == "__main__":
    unittest.main()
