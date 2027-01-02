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
        # The list the translations are made from is the one the sources give now.
        with io.open(server_strings.OUT, encoding="utf-8") as handle:
            self.assertEqual(json.load(handle), found, "run python scripts/server_strings.py")


    def test_a_sentence_kept_in_a_constant_is_the_servers_too(self):
        """[I18N-005] The server's sentences kept in a `const` had a translation and were shown in English."""
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
        import server_strings
        found = set(server_strings.sentences())
        self.assertIn("The engine stopped while this was being made.", found)
        self.assertIn("The tag list could not be written: {0}.", found)
        # Words told to a model are not the page's.
        self.assertFalse([one for one in found if one.startswith("Make the lighting look natural")])
        # However a source holds it: a whole sentence there that has a translation is on the list.
        ru = locales._read(os.path.join(locales.BUILT_IN, "ru.json"))["strings"]
        folder = os.path.join(server_strings.ROOT, "app", "server", "src")
        missed = []
        for place, _names, files in os.walk(folder):
            for name in files:
                if not name.endswith(".rs"):
                    continue
                with io.open(os.path.join(place, name), encoding="utf-8") as handle:
                    source = handle.read().split("#[cfg(test)]")[0]
                lines = [line for line in source.split("\n") if "// told to a model" not in line and not line.strip().startswith("//")]
                for text in re.findall(r'"([A-Z][^"\\\n{}]* [^"\\\n{}]*[.!?])"', "\n".join(lines)):
                    if text in ru and text not in found and text not in server_strings.DATA:
                        missed.append((name, text))
        self.assertEqual(missed, [])


class BuiltInTest(unittest.TestCase):
    def test_every_built_in_translation_keeps_the_placeholders(self):
        found = [name for name in os.listdir(locales.BUILT_IN) if name.endswith(".json") and name not in ("template.json", "server.json")]
        self.assertTrue(found)
        for name in found:
            read = locales._read(os.path.join(locales.BUILT_IN, name))
            self.assertIsNotNone(read, name)
            for english, text in read["strings"].items():
                self.assertEqual(sorted(re.findall(r"\{\d+\}", english)), sorted(re.findall(r"\{\d+\}", text)), (name, english, text))

    def test_the_engine_is_not_called_a_server(self):
        """[I18N-002] What the page calls the engine, a translation calls the engine too."""
        for name, word in (("ru.json", "сервер"), ("zh-CN.json", "后端")):
            strings = locales._read(os.path.join(locales.BUILT_IN, name))["strings"]
            wrong = [english for english, text in strings.items() if word in text.lower() and "engine" in english.lower() and "server" not in english.lower() and "backend" not in english.lower()]
            self.assertEqual(wrong, [], name)

    def test_a_batch_and_the_pictures_in_work_have_one_name_in_russian(self):
        """[I18N-003] A batch was «серия» in one place and «батч» in the next, «В работе» was «лоток»."""
        import re

        strings = locales._read(os.path.join(locales.BUILT_IN, "ru.json"))["strings"]
        wrong = [english for english, text in strings.items()
                 if "in a series" not in english and re.search("сери[йяиею]|лот(ок|к)|«выбранных»", text.lower())]
        self.assertEqual(wrong, [])

    def test_two_actions_are_not_called_alike(self):
        """[I18N-010] Taking the regions off and folding their panel were one phrase in Chinese, and the
        fourth toe was the ring finger. What stands side by side on the page is told apart by its words."""
        apart = [("Remove regions", "Close the regions"), ("Fourth", "Ring"), ("Little", "Little toe"),
                 ("extended", "redrawn"), ("Picked of all", "Picked of rated")]
        alike = []
        for name in ("zh-CN.json", "ru.json"):
            with io.open(os.path.join(locales.BUILT_IN, name), encoding="utf-8") as handle:
                strings = json.load(handle)["strings"]
            alike += [(name, one, other) for one, other in apart
                      if strings[one] == strings[other] and not (name == "ru.json" and one == "Little")]
        self.assertEqual(alike, [])

    def test_a_word_of_two_meanings_has_a_key_for_each(self):
        """[I18N-007] The key of a Civitai account was called the key of a song in Russian and Chinese: one
        English word, two meanings, one translation. Each of these words stays with the meaning its
        translations have; another one gets words of its own (`API key`, `Hatching`, `Next step`)."""
        meant = {
            "Key": ("stations/audio/",), "Split": ("components/Viewer.tsx",), "Shape": ("stations/extend/", "stations/video/"),
            "To": ("components/DraftPost.tsx",), "Step": ("components/Shell.tsx", "stations/warp/"), "Caption": ("stations/letter/",),
            "Style": ("stations/compose/", "stations/instruct/", "stations/recipes/contents.ts"), "Voice": ("stations/video/",),
            "Large": ("components/Sheet.tsx", "stations/compare/"), "Next": ("stations/compose/",),
            "Less": (), "Reading": (), "mask": ("stations/text/",),
        }
        source = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ui", "src")
        wrong, seen = [], set()
        for place, _names, files in os.walk(source):
            for name in files:
                if not name.endswith((".ts", ".tsx")):
                    continue
                path = os.path.join(place, name)
                shown = os.path.relpath(path, source).replace(os.sep, "/")
                with io.open(path, encoding="utf-8") as handle:
                    said = set(re.findall(r"\bt\('([^'\\]+)'[,)]", handle.read()))
                for word in said & set(meant):
                    seen.add(word)
                    if not shown.startswith(meant[word] or ("-",)):
                        wrong.append((word, shown))
        self.assertEqual(sorted(wrong), [])
        self.assertEqual(seen, {word for word in meant if meant[word]}, "a word no longer used: take it off the list")


if __name__ == "__main__":
    unittest.main()
