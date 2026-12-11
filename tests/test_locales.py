"""Translations of the page (nyxdiffusion/locales.py): only texts are taken, the data folder's and
the add-ons' over the built-in ones, and every built-in one keeps the page's placeholders."""
import io
import json
import os
import re
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import locales  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def write(path, value):
    with io.open(path, "w", encoding="utf-8") as handle:
        handle.write(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False))


class LocalesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-locales-")
        self.built_in = os.path.join(self.folder, "built-in")
        self.own = os.path.join(self.folder, "data", "locales")
        os.makedirs(self.built_in)
        os.makedirs(self.own)
        self.real = locales.BUILT_IN, locales.SERVER
        locales.BUILT_IN = self.built_in
        locales.SERVER = os.path.join(self.built_in, "server.json")

    def tearDown(self):
        locales.BUILT_IN, locales.SERVER = self.real
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_a_locale_keeps_only_texts(self):
        made = locales.clean({"code": "ru", "name": " Русский ", "strings": {"Save": "Сохранить", "Cancel": "  ", "": "x", "Size": 3}})
        self.assertEqual(made, {"code": "ru", "name": "Русский", "strings": {"Save": "Сохранить"}})
        self.assertEqual(locales.clean({"strings": {"Save": "Guardar"}}, "es")["name"], "es")
        for wrong in ({"code": "en", "strings": {"Save": "Save"}}, {"code": "../x", "strings": {"Save": "x"}},
                      {"code": "de", "strings": {}}, ["not", "a", "locale"]):
            self.assertIsNone(locales.clean(wrong), wrong)

    def test_own_files_and_addons_go_over_the_built_in_one(self):
        write(os.path.join(self.built_in, "ru.json"), {"code": "ru", "name": "Русский", "strings": {"Save": "Сохранить", "Close": "Закрыть"}})
        write(os.path.join(self.built_in, "template.json"), {"code": "", "name": "", "strings": {"Save": ""}})
        write(os.path.join(self.own, "ru.json"), {"code": "ru", "name": "Mine", "strings": {"Close": "Закрой", "Keep": "Оставить"}})
        write(os.path.join(self.own, "de.json"), {"name": "Deutsch", "strings": {"Save": "Speichern"}})
        write(os.path.join(self.own, "broken.json"), "{not json")
        addon = os.path.join(self.folder, "fr.json")
        write(addon, {"code": "fr", "name": "Français", "strings": {"Save": "Enregistrer"}})
        files = [(addon, "pack/fr", "Pack")]
        self.assertEqual(locales.listed(self.own, files), [
            {"code": "ru", "name": "Русский", "from": "own", "count": 3},
            {"code": "de", "name": "Deutsch", "from": "own", "count": 1},
            {"code": "fr", "name": "Français", "from": "Pack", "count": 1}])
        self.assertEqual(locales.strings_of("ru", self.own, files), {"Save": "Сохранить", "Close": "Закрой", "Keep": "Оставить"})
        self.assertIsNone(locales.strings_of("ja", self.own, files))

    def test_the_routes(self):
        write(os.path.join(self.built_in, "ru.json"), {"code": "ru", "name": "Русский", "strings": {
            "Save": "Сохранить", "There is no such folder.": "Такой папки нет."}})
        write(locales.SERVER, ["There is no such folder.", "The look {0} is not here."])
        works = Works(FakeHost(), os.path.join(self.folder, "data"))
        status, answer = works.answer_locales()
        self.assertEqual(status, 200)
        self.assertEqual(answer, {"languages": [{"code": "ru", "name": "Русский", "from": "", "count": 2}], "folder": self.own})
        # The server's sentences it has, for the page to translate where they come in.
        self.assertEqual(works.answer_locale({"code": "ru"}), (200, {"code": "ru", "strings": {
            "Save": "Сохранить", "There is no such folder.": "Такой папки нет."}, "server": ["There is no such folder."]}))
        self.assertEqual(works.answer_locale({"code": "ja"})[0], 404)


class ServerSentencesTest(unittest.TestCase):
    def test_values_become_numbered(self):
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
        import server_strings
        self.assertEqual(server_strings.placeholders("The look %s has %d parts."), "The look {0} has {1} parts.")
        self.assertEqual(server_strings.placeholders("At 95% the picture is %.1f%% of it."), "At 95% the picture is {0}% of it.")
        self.assertEqual(server_strings.placeholders("Up to {count} parts in {where!r}."), "Up to {0} parts in {1}.")
        self.assertEqual(server_strings.placeholders("Nothing to put in."), "Nothing to put in.")
        found = server_strings.sentences()
        self.assertIn("There is no such folder.", found)
        self.assertFalse([one for one in found if "%s" in one or "\n" in one])


class BuiltInTest(unittest.TestCase):
    def test_every_built_in_translation_keeps_the_placeholders(self):
        found = [name for name in os.listdir(locales.BUILT_IN) if name.endswith(".json") and name not in ("template.json", "server.json")]
        self.assertTrue(found)
        for name in found:
            read = locales._read(os.path.join(locales.BUILT_IN, name))
            self.assertIsNotNone(read, name)
            for english, text in read["strings"].items():
                self.assertEqual(sorted(re.findall(r"\{\d+\}", english)), sorted(re.findall(r"\{\d+\}", text)), (name, english, text))


if __name__ == "__main__":
    unittest.main()
