"""Add-ons (nyxdiffusion/addons.py): only data is taken, a .zip is checked before it is in, and
the packs, LUTs, fonts, looks and recipes of the add-ons that are on are listed and used, and
those of the add-ons that are off are not."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import addons, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

from test_adjust_web import warm_cube  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = os.path.join(ROOT, "fonts", "bundled", "BalsamiqSans-Bold.ttf")
OTHER_FONT = os.path.join(os.environ.get("WINDIR", "C:/Windows"), "Fonts", "consola.ttf")
WARM = {"v": 1, "steps": [{"op": "white_balance", "temperature": 40}], "parts": []}
PACK = '"name","prompt","negative_prompt","description","category"\r\n"MOOD_Calm","calm, soft light","","A calm look","MOOD"\r\n'


def manifest(addon_id="calm-things", version="1.0", **more):
    return json.dumps(dict({"id": addon_id, "name": "Calm things", "version": version, "author": "Someone", "api": 1}, **more))


def zipped(files):
    """The bytes of a .zip of {name: bytes or text}."""
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return data.getvalue()


def font_bytes():
    with open(FONT, "rb") as handle:
        return handle.read()


class AddonsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-addons-")
        self.works = Works(FakeHost(), self.folder)
        recipe = self.works.answer_recipe_save({"name": "Quiet park", "note": "", "request": {"prompt": "a park", "steps": 20}, "finish": None})[1]["recipe"]
        self.recipe = self.works.recipe_file(recipe["id"])[1]
        self.works.answer_recipe_delete({"id": recipe["id"]})
        self.whole = {
            "nyxdiffusion-addon.json": manifest(),
            "cover.png": b"\x89PNG not checked",
            "README.md": "Calm things.",
            "cards/styles.csv": PACK,
            "luts/warm.cube": warm_cube(),
            "fonts/Balsamiq.ttf": font_bytes(),
            "looks/calm.json": json.dumps({"looks": [{"name": "Calm", "stack": WARM}]}),
            "recipes/quiet.json": self.recipe,
        }

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def add(self, files):
        status, answer = self.works.answer_addon_stage(zipped(files))
        self.assertEqual(status, 200, answer)
        status, confirmed = self.works.answer_addon_confirm({"token": answer["token"]})
        self.assertEqual(status, 200, confirmed)
        return answer

    def refused(self, files):
        status, answer = self.works.answer_addon_stage(zipped(files))
        self.assertEqual(status, 400)
        self.assertEqual(os.listdir(os.path.join(self.folder, "addons", addons.INCOMING)), [])
        return answer["error"]

    def test_a_whole_addon_is_added_and_used(self):
        staged = self.add(self.whole)
        self.assertIsNone(staged["replaces"])
        self.assertEqual(staged["addon"]["contents"], {"packs": 1, "cards": 1, "luts": 1, "fonts": 1, "looks": 1, "recipes": 1})
        listed = self.works.answer_addons()[1]["addons"]
        self.assertEqual([(item["id"], item["on"], item["cover"], item["problem"]) for item in listed], [("calm-things", True, True, "")])
        # The pack is known by the add-on and its file, never meeting a styles.csv of elsewhere.
        packs = self.works.answer_cards()[1]["packs"]
        self.assertIn("calm-things/styles.csv", [pack["source"] for pack in packs])
        self.assertIsNotNone(self.works.cards.get("calm-things/styles.csv", "MOOD_Calm"))
        luts = self.works.answer_luts()[1]["luts"]
        self.assertEqual([(lut["name"], lut["addon"]) for lut in luts], [("Warm", "Calm things")])
        self.assertIsNotNone(self.works.luts.get(luts[0]["id"]))
        looks = self.works.answer_looks()[1]["looks"]
        self.assertEqual([(look["name"], look.get("addon")) for look in looks], [("Calm", "Calm things")])
        recipes = self.works.answer_recipes()[1]["recipes"]
        self.assertEqual([(recipe["name"], recipe.get("addon")) for recipe in recipes], [("Quiet park", "Calm things")])
        self.assertIsNotNone(self.works.recipe_file(recipes[0]["id"]))
        self.assertEqual(self.works.addon_cover_picture("calm-things")[2], "image/png")

    def test_what_comes_with_an_addon_is_not_deleted_one_by_one(self):
        self.add(self.whole)
        lut = self.works.answer_luts()[1]["luts"][0]
        status, answer = self.works.answer_lut_delete({"id": lut["id"]})
        self.assertEqual(status, 404)
        self.assertIn("comes with the add-on “Calm things”", answer["error"])
        self.assertIn("comes with the add-on", self.works.answer_look_delete({"name": "Calm"})[1]["error"])
        self.assertIn("comes with the add-on", self.works.answer_look_rename({"name": "Calm", "to": "Mine"})[1]["error"])
        recipe = self.works.answer_recipes()[1]["recipes"][0]
        status, answer = self.works.answer_recipe_delete({"id": recipe["id"]})
        self.assertEqual(status, 400)
        self.assertIn("comes with the add-on", answer["error"])

    def test_switched_off_it_is_gone_everywhere_and_back_on_again(self):
        self.add(self.whole)
        lut_id = self.works.answer_luts()[1]["luts"][0]["id"]
        self.assertIsNotNone(self.works.luts.get(lut_id))
        self.assertEqual(self.works.answer_addon_switch({"id": "calm-things", "on": False})[0], 200)
        self.assertNotIn("calm-things/styles.csv", [pack["source"] for pack in self.works.answer_cards()[1]["packs"]])
        self.assertEqual(self.works.answer_luts()[1]["luts"], [])
        self.assertIsNone(self.works.luts.get(lut_id))  # not kept prepared from before
        self.assertEqual(self.works.answer_looks()[1]["looks"], [])
        self.assertEqual(self.works.answer_recipes()[1]["recipes"], [])
        self.assertEqual(self.works.answer_addon_switch({"id": "calm-things", "on": True})[0], 200)
        self.assertEqual(len(self.works.answer_luts()[1]["luts"]), 1)

    @unittest.skipUnless(os.path.isfile(OTHER_FONT), "needs a font that is not bundled")
    def test_its_fonts_reach_letter_and_the_text_tool(self):
        from nyxdiffusion.tools.lettering import fonts as letter_fonts
        from nyxdiffusion.tools.textfix import web as text_web

        web.hook_addon_fonts(self.works.addons)
        self.addCleanup(lambda: web._FONT_ADDONS.update(addons=None, stamp=None, fonts={}))
        with open(OTHER_FONT, "rb") as handle:
            other = handle.read()
        self.add(dict(self.whole, **{"fonts/other.ttf": other}))
        self.assertIn("Consolas", letter_fonts.list_fonts())
        self.assertIn("Consolas", text_web.list_fonts())
        # A font the tool has already keeps its own file under its name.
        self.assertEqual(web._with_addon_fonts({"Consolas": "bundled.ttf"})["Consolas"], "bundled.ttf")
        self.assertIsNotNone(letter_fonts.load_font("Consolas", 20))
        self.works.answer_addon_switch({"id": "calm-things", "on": False})
        self.assertNotIn("Consolas", letter_fonts.list_fonts())
        self.assertNotIn("Consolas", text_web.list_fonts())

    def test_mine_come_first(self):
        self.add(self.whole)
        self.works.answer_look_save({"name": "Calm", "stack": WARM})
        looks = self.works.answer_looks()[1]["looks"]
        self.assertEqual([(look["name"], look.get("addon")) for look in looks], [("Calm", None)])
        self.assertEqual(self.works.answer_lut_add(warm_cube(), "warm.cube")[1]["already"], False)
        self.assertEqual([lut.get("addon") for lut in self.works.answer_luts()[1]["luts"]], [None])

    def test_an_update_says_what_it_replaces(self):
        self.add(self.whole)
        status, answer = self.works.answer_addon_stage(zipped(dict(self.whole, **{"nyxdiffusion-addon.json": manifest(version="1.1")})))
        self.assertEqual((status, answer["replaces"], answer["addon"]["version"]), (200, "1.0", "1.1"))
        self.works.answer_addon_confirm({"token": answer["token"]})
        self.assertEqual(self.works.answer_addons()[1]["addons"][0]["version"], "1.1")
        self.assertEqual(sorted(os.listdir(os.path.join(self.folder, "addons"))), [addons.INCOMING, "calm-things"])

    def test_a_zip_with_one_folder_around_it_is_taken(self):
        staged = self.add(dict(("calm/" + name, content) for name, content in self.whole.items()))
        self.assertEqual(staged["addon"]["id"], "calm-things")

    def test_anything_but_data_is_refused(self):
        error = self.refused(dict(self.whole, **{"cards/run.py": "print(1)"}))
        self.assertIn("cards/run.py", error)
        self.assertIn("cards/model.safetensors", self.refused(dict(self.whole, **{"cards/model.safetensors": b"x"})))
        self.assertIn("tool.exe", self.refused(dict(self.whole, **{"tool.exe": b"MZ"})))
        self.assertIn("scripts/a.js", self.refused(dict(self.whole, **{"scripts/a.js": "x"})))
        self.assertIn("luts/deep/warm.cube", self.refused(dict(self.whole, **{"luts/deep/warm.cube": warm_cube()})))

    def test_a_path_out_of_its_folder_is_refused(self):
        self.assertIn("outside its own folder", self.refused(dict(self.whole, **{"../evil.csv": PACK})))
        self.assertIn("outside its own folder", self.refused(dict(self.whole, **{"/abs.csv": PACK})))
        self.assertFalse(os.path.exists(os.path.join(self.folder, "addons", "evil.csv")))

    def test_a_link_in_a_zip_is_refused(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            for name, content in self.whole.items():
                archive.writestr(name, content)
            link = zipfile.ZipInfo("cards/link.csv")
            link.external_attr = (0o120777 << 16)
            archive.writestr(link, "C:/Windows/win.ini")
        status, answer = self.works.answer_addon_stage(data.getvalue())
        self.assertEqual(status, 400)
        self.assertIn("link", answer["error"])

    def test_broken_data_and_manifests_are_refused(self):
        self.assertIn("not a .zip", self.works.answer_addon_stage(b"not a zip")[1]["error"])
        self.assertIn("no nyxdiffusion-addon.json", self.refused({"cards/styles.csv": PACK}))
        self.assertIn("id must be", self.refused(dict(self.whole, **{"nyxdiffusion-addon.json": manifest(addon_id="Calm Things")})))
        self.assertIn("newer NyxDiffusion", self.refused(dict(self.whole, **{"nyxdiffusion-addon.json": manifest(api=2)})))
        self.assertIn("luts/bad.cube", self.refused(dict(self.whole, **{"luts/bad.cube": "nothing"})))
        self.assertIn("fonts/bad.ttf", self.refused(dict(self.whole, **{"fonts/bad.ttf": b"no font"})))
        self.assertIn("cards/empty.csv", self.refused(dict(self.whole, **{"cards/empty.csv": ""})))
        self.assertIn("recipes/bad.json", self.refused(dict(self.whole, **{"recipes/bad.json": "{}"})))

    def test_a_folder_put_in_by_hand_is_off_and_checked_when_switched_on(self):
        place = os.path.join(self.folder, "addons", "by-hand")
        os.makedirs(os.path.join(place, "cards"))
        with open(os.path.join(place, addons.MANIFEST), "w") as handle:
            handle.write(manifest(addon_id="by-hand"))
        with open(os.path.join(place, "cards", "a.csv"), "w", encoding="utf-8") as handle:
            handle.write(PACK)
        with open(os.path.join(place, "cards", "b.bat"), "w") as handle:
            handle.write("echo")
        listed = self.works.answer_addons()[1]["addons"]
        self.assertEqual((listed[0]["id"], listed[0]["on"]), ("by-hand", False))
        self.assertIn("cards/b.bat", listed[0]["problem"])
        status, answer = self.works.answer_addon_switch({"id": "by-hand", "on": True})
        self.assertEqual(status, 400)
        self.assertIn("cards/b.bat", answer["error"])
        os.remove(os.path.join(place, "cards", "b.bat"))
        self.assertEqual(self.works.answer_addon_switch({"id": "by-hand", "on": True})[0], 200)
        self.assertIn("by-hand/a.csv", [pack["source"] for pack in self.works.answer_cards()[1]["packs"]])

    def test_a_folder_whose_id_differs_from_its_manifest_cannot_be_switched_on(self):
        place = os.path.join(self.folder, "addons", "other-name")
        os.makedirs(place)
        with open(os.path.join(place, addons.MANIFEST), "w") as handle:
            handle.write(manifest())
        self.assertIn("manifest says its id is calm-things", self.works.answer_addons()[1]["addons"][0]["problem"])
        self.assertEqual(self.works.answer_addon_switch({"id": "other-name", "on": True})[0], 400)

    def test_removed_it_is_gone(self):
        self.add(self.whole)
        status, answer = self.works.answer_addon_remove({"id": "calm-things"})
        self.assertEqual((status, answer["gone"], answer["addons"]), (200, True, []))
        self.assertEqual(self.works.answer_luts()[1]["luts"], [])
        self.assertEqual(self.works.answer_addon_remove({"id": "calm-things"})[0], 400)
        self.assertEqual(self.works.answer_addon_remove({"id": "../luts"})[0], 400)

    def test_a_cancelled_addon_leaves_nothing(self):
        status, answer = self.works.answer_addon_stage(zipped(self.whole))
        self.works.answer_addon_cancel({"token": answer["token"]})
        self.assertEqual(self.works.answer_addons()[1]["addons"], [])
        self.assertEqual(os.listdir(os.path.join(self.folder, "addons", addons.INCOMING)), [])
        self.assertEqual(self.works.answer_addon_confirm({"token": answer["token"]})[0], 400)

    def test_a_new_start_clears_what_was_left_half_way(self):
        status, answer = self.works.answer_addon_stage(zipped(self.whole))
        Works(FakeHost(), self.folder)
        self.assertFalse(os.path.exists(os.path.join(self.folder, "addons", addons.INCOMING)))


if __name__ == "__main__":
    unittest.main()
