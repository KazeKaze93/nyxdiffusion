"""Add-ons (nyxdiffusion/addons.py): only data is taken, a .zip is checked before it is in, and
the packs, LUTs, fonts, presets and recipes of the add-ons that are on are listed and used, and
those of the add-ons that are off are not."""
import base64
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

import numpy as np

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
            "themes/dusk.json": json.dumps({"name": "Dusk", "base": "dark", "tokens": {"primary": "#a855f7"}}),
            "setups/calm.json": json.dumps({"kind": "nyxdiffusion-setup", "version": 1, "name": "Calm", "places": {"stations": {"order": [], "hidden": ["stats"]}}}),
            "locales/eo.json": json.dumps({"code": "eo", "name": "Esperanto", "strings": {"Save": "Konservi"}}),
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
        self.assertEqual(staged["addon"]["contents"], {"locales": 1, "themes": 1, "packs": 1, "cards": 1, "luts": 1, "fonts": 1, "looks": 1, "recipes": 1, "sampling": 0, "adjust": 0, "fix": 0, "stations": 0, "mockups": 0, "setups": 1})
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
        # The add-on's themes and translations are read by the app's server (app/server).
        self.assertEqual([path.replace("\\", "/").rsplit("/", 2)[1:] for path, _id, _name in self.works.addons.files("themes")], [["themes", "dusk.json"]])
        self.assertEqual([(addon_id, name) for _path, addon_id, name in self.works.addons.files("locales")], [("calm-things", "Calm things")])
        self.assertIn("locales/empty.json", self.refused(dict(self.whole, **{"locales/empty.json": json.dumps({"code": "de", "strings": {}})})))
        # A file in themes/ that sets no colour is no theme: the add-on is refused.
        self.assertIn("themes/plain.json", self.refused(dict(self.whole, **{"themes/plain.json": json.dumps({"name": "Plain"})})))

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
        self.assertEqual(sorted(os.listdir(os.path.join(self.folder, "addons"))), [addons.INCOMING, "calm-things", addons.FORMER])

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
        self.assertIn("ID must be", self.refused(dict(self.whole, **{"nyxdiffusion-addon.json": manifest(addon_id="Calm Things")})))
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
        self.assertIn("manifest lists ID calm-things", self.works.answer_addons()[1]["addons"][0]["problem"])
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


# A core node as Host.node_inputs gives it: FreeU_V2 and CFGZeroStar, as ComfyUI 0.47 has them.
CORE = {
    ("nodes_freelunch", "FreeU_V2"): {"required": {"model": ("MODEL", {}), "b1": ("FLOAT", {"min": 0.0, "max": 10.0}),
                                                   "b2": ("FLOAT", {"min": 0.0, "max": 10.0}), "s1": ("FLOAT", {"min": 0.0, "max": 10.0}),
                                                   "s2": ("FLOAT", {"min": 0.0, "max": 10.0})}, "optional": {}, "outputs": ["MODEL"]},
    ("nodes_cfg", "CFGZeroStar"): {"required": {"model": ("MODEL", {})}, "optional": {}, "outputs": ["MODEL"]},
    ("nodes_images", "ImageFlip"): {"required": {"image": ("IMAGE", {})}, "optional": {}, "outputs": ["IMAGE"]},
}
FREEU = {"name": "soft-freeu", "label": "Soft FreeU", "node": "nodes_freelunch.FreeU_V2", "models": "unet", "place": "model",
         "settings": dict((key, {"default": value, "min": 0.0, "max": 2.0}) for key, value in
                          (("b1", 1.1), ("b2", 1.2), ("s1", 0.9), ("s2", 0.2)))}
ZERO = {"name": "zero", "label": "CFG-Zero*", "node": "nodes_cfg.CFGZeroStar"}
DESCRIBED = dict(ZERO, name="described", description="Guidance that starts at zero.", use="Calmer colours at high CFG.")
CODE = {"name": "double", "label": "Double", "code": "double.py", "place": "guidance",
        "settings": {"times": {"default": 2, "min": 1, "max": 4, "label": "Times"}, "fast": {"default": False}}}
DOUBLE = "def patch(model, settings, ctx):\n    return [model, settings['times'], settings['fast'], ctx['family']]\n"


class SamplingAddonsTest(unittest.TestCase):
    def setUp(self):
        from nyxdiffusion import sampling

        self.sampling = sampling
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-addons-")
        host = FakeHost()
        host.node_inputs = lambda module, kind: CORE.get((module, kind))
        self.works = Works(host, self.folder)
        self.addCleanup(lambda: sampling.set_added({}))

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def addon(self, options, code=None, addon_id="soft-light", permissions=None):
        files = {"nyxdiffusion-addon.json": manifest(addon_id=addon_id, **({"permissions": permissions} if permissions is not None else {}))}
        for option in options:
            files["sampling/%s.json" % option["name"]] = json.dumps(option)
        if code is not None:
            files["sampling/double.py"] = code
        return zipped(files)

    def stage(self, data):
        status, answer = self.works.answer_addon_stage(data)
        self.assertEqual(status, 200, answer)
        return answer

    def test_a_core_node_becomes_an_option_in_its_place(self):
        answer = self.stage(self.addon([FREEU, ZERO, DESCRIBED]))
        self.assertEqual(answer["addon"]["contents"]["sampling"], 3)
        self.works.answer_addon_confirm({"token": answer["token"]})
        order = self.sampling.order()
        self.assertLess(order.index("freeu"), order.index("soft-light:soft-freeu"))
        self.assertLess(order.index("soft-light:soft-freeu"), order.index("sag"))
        self.assertLess(order.index("slg"), order.index("soft-light:zero"))
        self.assertLess(order.index("soft-light:zero"), order.index("perpneg"))
        table = dict((entry["name"], entry) for entry in web.sampling_table())
        self.assertEqual((table["soft-light:soft-freeu"]["label"], table["soft-light:soft-freeu"]["addon"], table["soft-light:soft-freeu"]["models"]),
                         ("Soft FreeU", "Calm things", "unet"))
        self.assertEqual([setting["key"] for setting in table["soft-light:soft-freeu"]["settings"]], ["b1", "b2", "s1", "s2"])
        # Held to its own limits, as the built-in ones are.
        self.assertEqual(self.sampling.clean({"soft-light:soft-freeu": {"b1": 9.0}})["soft-light:soft-freeu"]["b1"], 2.0)
        ran = []
        helpers = {"patch_replace": None}
        model = self.sampling.apply("model", self.sampling.clean({"soft-light:soft-freeu": True, "freeu": True}),
                                    node=lambda module, kind, model, settings: ran.append((module, kind, settings)) or model + "+" + kind,
                                    helpers=helpers)
        self.assertEqual(model, "model+FreeU_V2+FreeU_V2")
        self.assertEqual(ran[1], ("nodes_freelunch", "FreeU_V2", {"b1": 1.1, "b2": 1.2, "s1": 0.9, "s2": 0.2}))
        self.assertEqual(self.sampling.unet_only({"soft-light:soft-freeu": {}}), ["soft-light:soft-freeu"])
        from nyxdiffusion import describe, turbo

        words = describe.catalog()["sampling"]
        self.assertEqual(words["soft-light:zero"]["summary"], "From the add-on “Calm things”.")
        self.assertEqual(words["freeu"]["source"], "named")
        self.assertEqual((words["soft-light:described"]["summary"], words["soft-light:described"]["use"], words["soft-light:described"]["source"]),
                         ("Guidance that starts at zero.", "Calmer colours at high CFG.", "addon"))
        why = turbo.why_not({"model": "m", "width": 896, "height": 1152, "sampling": {"soft-light:zero": {}}})
        self.assertIn("CFG-Zero*", why or "")

    def test_off_it_is_no_option_and_a_recipe_says_so(self):
        answer = self.stage(self.addon([ZERO]))
        self.works.answer_addon_confirm({"token": answer["token"]})
        self.assertIn("soft-light:zero", self.sampling.order())
        self.works.answer_addon_switch({"id": "soft-light", "on": False})
        self.assertNotIn("soft-light:zero", self.sampling.order())
        self.assertIsNone(self.sampling.clean({"soft-light:zero": True}))
        with self.assertRaises(RuntimeError):
            self.sampling.apply("model", {"soft-light:zero": {}}, node=lambda *a: a, helpers={"patch_replace": None})

    def test_only_on_comfyuis_sampling(self):
        answer = self.stage(self.addon([ZERO]))
        self.works.answer_addon_confirm({"token": answer["token"]})
        with self.assertRaises(RuntimeError) as raised:
            self.sampling.apply("model", {"soft-light:zero": {}}, node=lambda *a: a, helpers=None)
        self.assertIn("ComfyUI and NyxDiffusion's own engine only", str(raised.exception))

    def test_a_node_that_does_not_fit_is_said_and_left_out(self):
        bad = [dict(ZERO, name="flip", node="nodes_images.ImageFlip"), dict(ZERO, name="gone", node="nodes_cfg.NoSuchNode"),
               dict(FREEU, name="wide", settings=dict(FREEU["settings"], b1={"default": 1.0, "min": 0.0, "max": 50.0})),
               dict(FREEU, name="short", settings={"b1": {"default": 1.0, "min": 0.0, "max": 2.0}})]
        answer = self.stage(self.addon(bad + [ZERO]))
        self.works.answer_addon_confirm({"token": answer["token"]})
        listed = self.works.answer_addons()[1]["addons"][0]
        self.assertIn("does not accept and return a model", listed["failed"])
        self.assertIn("is not in this ComfyUI", listed["failed"])
        self.assertIn("setting b1 does not match", listed["failed"])
        self.assertIn("needs the settings b2, s1, s2", listed["failed"])
        self.assertEqual([name for name in self.sampling.order() if ":" in name], ["soft-light:zero"])

    def test_descriptors_are_checked_when_it_comes_in(self):
        def refused(option):
            status, answer = self.works.answer_addon_stage(self.addon([option]))
            self.assertEqual(status, 400, option)
            return answer["error"]
        self.assertIn("is a node of ComfyUI's core", refused(dict(ZERO, node="os.system")))
        self.assertIn("is a node of ComfyUI's core", refused(dict(ZERO, node="comfy.sd.load")))
        self.assertIn("one of them", refused({"name": "x", "label": "X"}))
        self.assertIn("min <= default <= max", refused(dict(ZERO, settings={"a": {"default": 5, "min": 0, "max": 1}})))
        self.assertIn("its choices must hold its default", refused(dict(ZERO, settings={"a": {"default": "c", "choices": ["a"]}})))
        self.assertIn("\"place\" is model, guidance, prompt, conditioning, start, end, picture.", refused(dict(ZERO, place="first")))

    def test_code_needs_its_permission_and_trust(self):
        refused = self.works.answer_addon_stage(self.addon([CODE], DOUBLE))
        self.assertEqual(refused[0], 400)
        self.assertIn("its manifest does not say so", refused[1]["error"])
        answer = self.stage(self.addon([CODE], DOUBLE, permissions=["code"]))
        self.assertTrue(answer["addon"]["code"])
        status, asked = self.works.answer_addon_confirm({"token": answer["token"]})
        self.assertEqual((status, asked["trust"]), (409, True))
        self.assertIn("runs its own code", asked["error"])
        self.assertNotIn("soft-light:double", self.sampling.order())
        status, done = self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        self.assertEqual(status, 200, done)
        listed = done["addons"][0]
        self.assertEqual((listed["code"], listed["trusted"], listed["failed"]), (True, True, ""))
        options = self.sampling.clean({"soft-light:double": {"times": 3}})
        self.assertEqual(self.sampling.apply("m", options, node=None, helpers={"patch_replace": None}, family="anima"),
                         ["m", 3, False, "anima"])

    def test_running_the_code_leaves_nothing_in_the_folder(self):
        """[ADDON-002] Python's __pycache__ made an add-on with code broken after its first run."""
        self.addCleanup(setattr, sys, "dont_write_bytecode", sys.dont_write_bytecode)
        sys.dont_write_bytecode = False
        answer = self.stage(self.addon([CODE], DOUBLE, permissions=["code"]))
        listed = self.works.answer_addon_confirm({"token": answer["token"], "trust": True})[1]["addons"][0]
        self.assertEqual((listed["problem"], listed["trusted"]), ("", True))
        place = os.path.join(self.folder, "addons", "soft-light", "sampling")
        self.assertEqual([name for name in os.listdir(place) if name == "__pycache__"], [])
        # One left by an earlier version is no fault of the add-on.
        os.mkdir(os.path.join(place, "__pycache__"))
        with open(os.path.join(place, "__pycache__", "double.cpython-313.pyc"), "wb") as handle:
            handle.write(b"old")
        listed = self.works.answer_addons()[1]["addons"][0]
        self.assertEqual((listed["problem"], listed["trusted"], listed["contents"]["sampling"]), ("", True, 1))

    def test_changed_code_is_not_loaded_until_trusted_again(self):
        answer = self.stage(self.addon([CODE], DOUBLE, permissions=["code"]))
        self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        with open(os.path.join(self.folder, "addons", "soft-light", "sampling", "double.py"), "a") as handle:
            handle.write("# changed\n")
        self.works.load_addon_sampling()
        self.assertNotIn("soft-light:double", self.sampling.order())
        listed = self.works.answer_addons()[1]["addons"][0]
        self.assertFalse(listed["trusted"])
        self.assertIn("changed after you trusted it", listed["failed"])
        self.works.answer_addon_switch({"id": "soft-light", "on": False})
        self.assertEqual(self.works.answer_addon_switch({"id": "soft-light", "on": True})[0], 409)
        self.assertEqual(self.works.answer_addon_switch({"id": "soft-light", "on": True, "trust": True})[0], 200)
        self.assertIn("soft-light:double", self.sampling.order())

    def test_code_that_fails_is_said_and_the_rest_goes_on(self):
        answer = self.stage(self.addon([CODE], "raise ValueError('broken on purpose')\n", permissions=["code"]))
        status, done = self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        self.assertEqual(status, 200)
        self.assertIn("broken on purpose", done["addons"][0]["failed"])
        self.assertNotIn("soft-light:double", self.sampling.order())
        answer = self.stage(self.addon([CODE], "def patch(model, settings, ctx):\n    raise KeyError('inside')\n", permissions=["code"]))
        self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        with self.assertRaises(RuntimeError) as raised:
            self.sampling.apply("m", {"soft-light:double": {"times": 2, "fast": False}}, helpers={"patch_replace": None})
        self.assertIn("Double from the add-on “Calm things” failed", str(raised.exception))

    def test_code_that_ends_the_engine_is_said_and_the_rest_goes_on(self):
        """[ADDON-006] sys.exit() in an add-on's code is no Exception: it ended the engine at every start."""
        answer = self.stage(self.addon([CODE], "import sys\nsys.exit(3)\n", permissions=["code"]))
        status, done = self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        self.assertEqual(status, 200)
        self.assertIn("sampling/double.py could not be loaded", done["addons"][0]["failed"])
        self.assertTrue(done["addons"][0]["on"])  # the engine goes on, so it may stay

    def test_an_add_on_that_broke_the_start_is_left_out_of_the_next(self):
        """[ADDON-007] An add-on whose code crashed the engine as it was loaded was loaded at every start: the program could not be opened any more."""
        from nyxdiffusion import addons

        answer = self.stage(self.addon([CODE], DOUBLE, permissions=["code"]))
        self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        self.works.library.close()
        code = os.path.join(self.folder, "addons", "soft-light", "sampling", "double.py")
        with open(code, "w") as handle:
            handle.write("import os\nos._exit(7)\n")
        state_path = os.path.join(self.folder, "addons.json")
        with open(state_path) as handle:
            state = json.load(handle)
        state["trusted"]["soft-light"] = addons.code_hash(os.path.join(self.folder, "addons", "soft-light"))
        with open(state_path, "w") as handle:
            json.dump(state, handle)
        # An engine of its own each time, as the program starts one.
        script = ("import json, sys; from nyxdiffusion.web import Works; from nyxdiffusion.host import FakeHost\n"
                  "works = Works(FakeHost(), sys.argv[1])\n"
                  "one = works.answer_addons()[1]['addons'][0]\n"
                  "print(json.dumps([one['on'], one['trusted'], one['failed'], works.answer_options()[1].get('stoppedAddons')]))")
        start = lambda: subprocess.run([sys.executable, "-c", script, self.folder], cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),  # noqa: E731
                                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=120)
        self.assertEqual(start().returncode, 7)
        second = start()
        self.assertEqual(second.returncode, 0)
        on, trusted, why, named = json.loads(second.stdout.decode().strip().splitlines()[-1])
        self.assertEqual((on, trusted, named), (False, True, ["Calm things"]))
        self.assertIn("so it was switched off", why)
        # Said in Add-ons for as long as it is off, at the start only once.
        third = json.loads(start().stdout.decode().strip().splitlines()[-1])
        self.assertEqual((third[0], third[2], third[3]), (False, why, []))
        # Mended and switched on again it is as any other.
        with open(code, "w") as handle:
            handle.write(DOUBLE)
        works = Works(self.works.host, self.folder)
        self.addCleanup(works.library.close)
        one = works.answer_addon_switch({"id": "soft-light", "on": True, "trust": True})[1]["addons"][0]
        self.assertEqual((one["on"], one["failed"]), (True, ""))
        self.assertIn("soft-light:double", self.sampling.order())

    def test_an_update_with_code_asks_again(self):
        answer = self.stage(self.addon([CODE], DOUBLE, permissions=["code"]))
        self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        answer = self.stage(self.addon([CODE], DOUBLE + "# new\n", permissions=["code"]))
        self.assertEqual(self.works.answer_addon_confirm({"token": answer["token"]})[0], 409)
        self.assertEqual(self.works.answer_addon_confirm({"token": answer["token"], "trust": True})[0], 200)

    def test_an_axis_of_compare_over_its_setting(self):
        from nyxdiffusion import axes

        answer = self.stage(self.addon([FREEU]))
        self.works.answer_addon_confirm({"token": answer["token"]})
        axis = axes._sampling_axis({"option": "soft-light:soft-freeu", "setting": "b1", "values": ["0.5", "1.5", "9"]})
        self.assertEqual([value["label"] for value in axis["values"]], ["0.5", "1.5", "2"])
        self.assertEqual(axis["name"], "Soft FreeU b1")

POSTER = {"name": "posterise", "label": "Posterise", "code": "posterise.py", "description": "Fewer tones.",
          "settings": {"levels": {"default": 0, "min": 0, "max": 16, "label": "Levels"}, "mono": {"default": False},
                       "mode": {"default": "even", "choices": ["even", "soft"]}}}
POSTERISE = ("import numpy as np\n"
             "def apply(image, settings, ctx):\n"
             "    if settings['mono']:\n"
             "        image = image.mean(axis=2, keepdims=True).repeat(3, axis=2)\n"
             "    levels = max(2, settings['levels'])\n"
             "    return np.round(image * (levels - 1)) / (levels - 1) + ctx['seed'] * 0\n")


# Nodes of the pass: one .py with a function for each place it steps into.
PASS_CODE = """
from PIL import ImageOps

def prompt(words, settings, ctx):
    return {"prompt": words["prompt"] + ", " + settings["add"], "negative": words["negative"]}

def picture(image, settings, ctx):
    return ImageOps.invert(image.convert("RGB")) if settings["invert"] else image

def start(latent, settings, ctx):
    return dict(latent, seen=ctx["seed"])

def end(latent, settings, ctx):
    return latent

def conditioning(encoded, settings, ctx):
    return encoded
"""
PASS_NODES = [
    {"name": "words", "label": "More words", "code": "nodes.py", "place": "prompt",
     "settings": {"add": {"default": "a", "choices": ["a", "glow"]}}},
    {"name": "invert", "label": "Invert", "code": "nodes.py", "place": "picture", "settings": {"invert": {"default": True}}},
    {"name": "noise", "label": "Noise", "code": "nodes.py", "place": "start"},
]


class PassNodeAddonsTest(unittest.TestCase):
    """Stage 6: an add-on's code steps into the pass at a place of addons.PASS, chosen as a
    sampling option is (sampling.run_pass)."""

    def setUp(self):
        from nyxdiffusion import sampling

        self.sampling = sampling
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-addons-")
        self.host = FakeHost()
        self.works = Works(self.host, self.folder)
        self.addCleanup(lambda: sampling.set_added({}))

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def add(self, nodes=PASS_NODES, code=PASS_CODE, addon_id="pass-kit"):
        files = {"nyxdiffusion-addon.json": manifest(addon_id=addon_id, permissions=["code"]), "sampling/nodes.py": code}
        for node in nodes:
            files["sampling/%s.json" % node["name"]] = json.dumps(node)
        status, answer = self.works.answer_addon_stage(zipped(files))
        self.assertEqual(status, 200, answer)
        status, done = self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        self.assertEqual(status, 200, done)
        return done["addons"][0]

    def made(self, sampling_options):
        pictures = []
        request = {"prompt": "a lighthouse", "negative": "", "seed": 7, "width": 64, "height": 64, "model": "",
                   "sampling": self.sampling.clean(sampling_options)}
        self.host.generate(request, 1, lambda image, params, info: pictures.append(image), lambda: False)
        return np.asarray(pictures[0].convert("RGB"), dtype=np.int32)

    def test_nodes_are_options_after_every_model_option_in_the_order_of_the_pass(self):
        listed = self.add()
        self.assertEqual(listed["failed"], "")
        order = self.sampling.order()
        self.assertEqual(order[-3:], ["pass-kit:words", "pass-kit:noise", "pass-kit:invert"])
        table = {entry["name"]: entry for entry in web.sampling_table()}
        self.assertEqual(table["pass-kit:invert"]["addon"], "Calm things")
        # Never put on the model.
        self.assertEqual(self.sampling.apply("m", self.sampling.clean({"pass-kit:invert": True}), helpers={"patch_replace": None}), "m")

    def test_each_place_hands_on_what_its_nodes_give(self):
        self.add()
        chosen = self.sampling.clean({"pass-kit:words": {"add": "glow"}, "pass-kit:noise": True})
        ctx = {"seed": 5}
        self.assertEqual(self.sampling.run_pass("prompt", chosen, {"prompt": "x", "negative": "n"}, ctx), {"prompt": "x, glow", "negative": "n"})
        self.assertEqual(self.sampling.run_pass("start", chosen, {"samples": 1}, ctx), {"samples": 1, "seen": 5})
        # Not chosen, or of another place: the value as it was.
        self.assertEqual(self.sampling.run_pass("picture", chosen, "image", ctx), "image")
        self.assertEqual(self.sampling.run_pass("end", None, {"samples": 1}, ctx), {"samples": 1})

    def test_the_picture_and_the_words_of_a_pass_are_the_nodes(self):
        self.add()
        plain = self.made({})
        inverted = self.made({"pass-kit:invert": True})
        self.assertTrue(np.array_equal(inverted, 255 - plain))
        self.assertTrue(np.array_equal(self.made({"pass-kit:invert": {"invert": False}}), plain))
        worded = self.made({"pass-kit:words": {"add": "glow"}})
        self.assertFalse(np.array_equal(worded[-24:], plain[-24:]))  # the words it gave, along the bottom
        self.assertTrue(np.array_equal(worded[:-24], plain[:-24]))

    def test_a_node_that_fails_or_gives_nothing_is_said_by_name(self):
        self.add(code=PASS_CODE.replace("return ImageOps.invert", "raise ValueError('bad pixels'); return ImageOps.invert")
                 .replace("    return {\"prompt\"", "    return None\n    return {\"prompt\""))
        with self.assertRaises(RuntimeError) as raised:
            self.made({"pass-kit:invert": True})
        self.assertEqual(str(raised.exception), "Invert from the add-on “Calm things” failed: bad pixels")
        with self.assertRaises(RuntimeError) as raised:
            self.made({"pass-kit:words": True})
        self.assertEqual(str(raised.exception), "More words from the add-on “Calm things” gave nothing back.")

    def test_a_missing_function_or_a_core_node_in_the_pass_is_refused(self):
        listed = self.add(code=PASS_CODE.replace("def picture(", "def pictured("))
        self.assertIn("has no picture(image, settings, ctx) -> image", listed["failed"])
        self.assertNotIn("pass-kit:invert", self.sampling.order())
        self.assertIn("pass-kit:words", self.sampling.order())
        node = {"name": "core", "node": "nodes_cfg.CFGZeroStar", "place": "end"}
        files = {"nyxdiffusion-addon.json": manifest(addon_id="core-kit", permissions=["code"]), "sampling/core.json": json.dumps(node)}
        status, answer = self.works.answer_addon_stage(zipped(files))
        self.assertEqual(status, 400)
        self.assertIn("a node of the pass (\"place\": end) is the add-on's own \"code\"", answer["error"])
        node = {"name": "where", "code": "nodes.py", "place": "after"}
        files = {"nyxdiffusion-addon.json": manifest(addon_id="core-kit", permissions=["code"]), "sampling/where.json": json.dumps(node),
                 "sampling/nodes.py": PASS_CODE}
        status, answer = self.works.answer_addon_stage(zipped(files))
        self.assertEqual(status, 400)
        self.assertIn("\"place\" is model, guidance, prompt, conditioning, start, end, picture.", answer["error"])

    def test_untrusted_code_is_no_node(self):
        self.add()
        with open(os.path.join(self.folder, "addons", "pass-kit", "sampling", "nodes.py"), "a") as handle:
            handle.write("# changed\n")
        self.works.load_addon_sampling()
        self.assertFalse(any(name.startswith("pass-kit:") for name in self.sampling.order()))
        with self.assertRaises(RuntimeError):
            self.sampling.apply("m", {"pass-kit:invert": {"invert": True}})


class AdjustAddonsTest(unittest.TestCase):
    """Steps of Adjust from add-ons (stage 3): code only, after every step of Adjust's own."""

    def setUp(self):
        from nyxdiffusion import adjust

        self.adjust = adjust
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-addons-")
        self.works = Works(FakeHost(), self.folder)
        self.addCleanup(lambda: adjust.set_added({}))

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def addon(self, steps=(POSTER,), code=POSTERISE, permissions=("code",), more=None):
        files = {"nyxdiffusion-addon.json": manifest(addon_id="soft-light", permissions=list(permissions))}
        for step in steps:
            files["adjust/%s.json" % step["name"]] = json.dumps(step)
        if code is not None:
            files["adjust/posterise.py"] = code
        files.update(more or {})
        return zipped(files)

    def added(self, data=None, trust=True):
        status, answer = self.works.answer_addon_stage(data or self.addon())
        self.assertEqual(status, 200, answer)
        return self.works.answer_addon_confirm({"token": answer["token"], "trust": trust})

    def test_a_step_is_offered_checked_and_put_on_last(self):
        status, done = self.added()
        self.assertEqual(status, 200, done)
        self.assertEqual(done["addons"][0]["contents"]["adjust"], 1)
        self.assertEqual(done["addons"][0]["failed"], "")
        table = self.works.adjust_addons_table()
        self.assertEqual([(row["op"], row["label"], row["addon"], row["description"]) for row in table],
                         [("addon:soft-light:posterise", "Posterise", "Calm things", "Fewer tones.")])
        self.assertEqual(table[0]["fields"], [
            {"key": "levels", "label": "Levels", "default": 0, "kind": "number", "min": 0, "max": 16, "whole": True},
            {"key": "mono", "label": "Mono", "default": False, "kind": "bool"},
            {"key": "mode", "label": "Mode", "default": "even", "kind": "choice", "choices": ["even", "soft"]}])
        op = "addon:soft-light:posterise"
        stack = self.adjust.clean_stack({"steps": [{"op": op, "levels": 3}, {"op": "grain", "amount": 10}]})
        self.assertEqual([step["op"] for step in stack["steps"]], ["grain", op])
        self.assertEqual(stack["steps"][1], {"levels": 3, "mono": False, "mode": "even", "op": op, "on": True})
        # Held to its limits and kinds, as Adjust's own are.
        for bad, words in (({"levels": 17}, "Levels is 0 to 16."), ({"mono": 1}, "Mono is on or off."),
                           ({"mode": "x"}, "Mode is one of even, soft."), ({"other": 1}, 'Posterise has no setting "other".')):
            with self.assertRaises(self.adjust.Refused) as raised:
                self.adjust.clean_stack({"steps": [dict(bad, op=op)]})
            self.assertEqual(str(raised.exception), words)
        # At its defaults it changes nothing and is skipped.
        self.assertTrue(self.adjust.changes_nothing(self.adjust.clean_stack({"steps": [{"op": op}]})))
        self.assertEqual(self.adjust.added_steps(stack), [stack["steps"][1]])
        # Put on after every step of Adjust's own, whatever the order it was written in: a grey
        # ramp posterised to three tones, then grain would break the tones; after, they stay.
        ramp = np.repeat(np.linspace(0, 1, 64, dtype=np.float32)[None, :, None], 3, axis=2).repeat(4, axis=0)
        ctx = {"seed": 5, "full": (64, 4), "scale": 1.0}
        made = self.adjust.apply(ramp, stack, ctx)
        self.assertEqual(sorted(set(np.round(made.ravel(), 4).tolist())), [0.0, 0.5, 1.0])

    def test_the_route_of_the_server_puts_the_steps_on_a_plane(self):
        self.added()
        plane = np.linspace(0, 1, 2 * 3 * 3, dtype="<f4").reshape(2, 3, 3)
        body = {"plane": base64.b64encode(plane.tobytes()).decode("ascii"), "w": 3, "h": 2, "seed": 1, "full": [6, 4], "scale": 0.5,
                "steps": [{"op": "addon:soft-light:posterise", "levels": 2}]}
        status, answer = self.works.answer_worker_adjust_addon(body)
        self.assertEqual(status, 200, answer)
        made = np.frombuffer(base64.b64decode(answer["plane"]), dtype="<f4").reshape(2, 3, 3)
        self.assertEqual(made.tolist(), np.round(plane).tolist())
        for broken, words in ((dict(body, plane="!!"), "could not be read"), (dict(body, w=4), "could not be read"),
                              (dict(body, steps=[{"op": "grain", "amount": 5}]), "steps of add-ons could not be read"),
                              (dict(body, steps=[{"op": "addon:soft-light:gone"}]), "not here any more"),
                              (dict(body, steps=[{"op": "addon:soft-light:posterise", "levels": 99}]), "Levels is 0 to 16.")):
            self.assertIn(words, self.works.answer_worker_adjust_addon(broken)[1]["error"])

    def test_off_or_gone_its_step_is_left_out_and_the_rest_holds(self):
        self.added()
        look = {"steps": [{"op": "addon:soft-light:posterise", "levels": 3}, {"op": "grain", "amount": 10}]}
        self.works.answer_addon_switch({"id": "soft-light", "on": False})
        self.assertEqual(self.works.adjust_addons_table(), [])
        self.assertEqual([step["op"] for step in self.adjust.clean_stack(look)["steps"]], ["grain"])
        # A step of Adjust's own that is not there is still refused.
        with self.assertRaises(self.adjust.Refused):
            self.adjust.clean_stack({"steps": [{"op": "posterise"}]})

    def test_code_needs_its_permission_and_trust_and_changed_code_waits(self):
        status, answer = self.works.answer_addon_stage(self.addon(permissions=()))
        self.assertEqual(status, 400)
        self.assertIn("It has code (adjust/posterise.py), but its manifest does not say so", answer["error"])
        status, asked = self.added(trust=False)
        self.assertEqual((status, asked.get("trust")), (409, True))
        self.assertEqual(self.works.adjust_addons_table(), [])
        self.assertEqual(self.added()[0], 200)
        with open(os.path.join(self.folder, "addons", "soft-light", "adjust", "posterise.py"), "a") as handle:
            handle.write("# changed\n")
        self.works.load_addon_sampling()
        self.assertEqual(self.works.adjust_addons_table(), [])
        self.assertIn("changed after you trusted it", self.works.answer_addons()[1]["addons"][0]["failed"])

    def test_the_trust_of_an_addon_with_sampling_code_only_is_kept(self):
        from nyxdiffusion import addons

        folder = os.path.join(self.folder, "older")
        os.makedirs(os.path.join(folder, "sampling"))
        with open(os.path.join(folder, "sampling", "double.py"), "wb") as handle:
            handle.write(DOUBLE.encode())
        # The hash as it was before steps of Adjust came: the name and the contents.
        import hashlib
        before = hashlib.sha256(b"double.py\0" + DOUBLE.encode() + b"\0").hexdigest()
        self.assertEqual(addons.code_hash(folder), before)
        os.makedirs(os.path.join(folder, "adjust"))
        with open(os.path.join(folder, "adjust", "double.py"), "wb") as handle:
            handle.write(DOUBLE.encode())
        self.assertNotEqual(addons.code_hash(folder), before)

    def test_descriptors_are_checked_when_it_comes_in(self):
        def refused(step, code=POSTERISE, more=None):
            status, answer = self.works.answer_addon_stage(self.addon([step], code, more=more))
            self.assertEqual(status, 400, step)
            return answer["error"]
        self.assertIn("\"code\" is the name of a .py beside it", refused(dict(POSTER, code="../x.py")))
        self.assertIn("\"code\" is the name of a .py beside it", refused({"name": "a", "label": "A"}))
        self.assertIn("its code posterise.py is not there", refused(POSTER, code=None))
        self.assertIn("its name must be", refused(dict(POSTER, name="Big Name")))
        self.assertIn("min <= default <= max", refused(dict(POSTER, settings={"a": {"default": 5, "min": 0, "max": 1}})))
        self.assertIn("Two of its Adjust steps have the same name",
                      refused(POSTER, more={"adjust/again.json": json.dumps(POSTER)}))
        self.assertIn("is not JSON", refused(POSTER, more={"adjust/broken.json": "{"}))

    def test_a_look_put_on_every_picture_fails_with_the_steps_words(self):
        from test_adjust_web import wait_for

        self.added(self.addon(code="def apply(image, settings, ctx):\n    raise KeyError('inside')\n"))
        self.works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 3, "width": 64, "height": 64}})
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        picture = self.works.answer_library()[1]["sheets"][0]["pictures"][0]
        self.works.answer_mark({"id": picture["id"], "picked": True})
        status, body = self.works.answer_adjust_every({"look": {"name": "Poster", "stack": {"steps": [{"op": "addon:soft-light:posterise", "levels": 3}]}}})
        self.assertEqual(status, 200, body)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        job = next(entry for entry in self.works.answer_jobs()[1]["jobs"] if entry["id"] == body["job"]["id"])
        self.assertEqual(job["state"], "failed")
        self.assertIn("Posterise (of an add-on) failed: 'inside'", job["error"])
        # Kept by hand, the same words.
        self.assertEqual(self.works.answer_adjust_keep({"id": picture["id"], "source": picture["id"],
                                                        "stack": {"steps": [{"op": "addon:soft-light:posterise", "levels": 3}]}}),
                         (400, {"error": "Posterise (of an add-on) failed: 'inside'"}))

    def test_code_that_fails_or_gives_back_the_wrong_thing_is_said(self):
        status, done = self.added(self.addon(code="raise ValueError('broken on purpose')\n"))
        self.assertEqual(status, 200)
        self.assertIn("could not be loaded: broken on purpose", done["addons"][0]["failed"])
        self.assertEqual(self.works.adjust_addons_table(), [])
        status, done = self.added(self.addon(code="x = 1\n"))
        self.assertIn("has no apply(image, settings, ctx)", done["addons"][0]["failed"])
        image = np.zeros((2, 2, 3), dtype=np.float32)
        for code, words in (("def apply(image, settings, ctx):\n    raise KeyError('inside')\n", "Posterise (of an add-on) failed: 'inside'"),
                            ("def apply(image, settings, ctx):\n    return image[:1]\n", "gave back no picture of the same size"),
                            ("def apply(image, settings, ctx):\n    return None\n", "gave back no picture of the same size")):
            self.added(self.addon(code=code))
            stack = self.adjust.clean_stack({"steps": [{"op": "addon:soft-light:posterise", "levels": 2}]})
            with self.assertRaises(self.adjust.Refused) as raised:
                self.adjust.apply(image, stack, {"seed": 0, "full": (2, 2), "scale": 1.0})
            self.assertIn(words, str(raised.exception))
        # The add-on's code is given a copy: it cannot change the picture behind the stack's back.
        self.added(self.addon(code="def apply(image, settings, ctx):\n    image[:] = 1\n    return image * 0\n"))
        stack = self.adjust.clean_stack({"steps": [{"op": "addon:soft-light:posterise", "levels": 2}]})
        self.assertEqual(float(self.adjust.apply(image, stack, {"seed": 0, "full": (2, 2), "scale": 1.0}).max()), 0.0)
        self.assertEqual(float(image.max()), 0.0)


INK = {"name": "ink-wash", "label": "Ink wash", "code": "ink.py", "description": "Greys a spot, then lets the model draw it.",
       "icon": "brush", "mask": True, "words": True, "model": True,
       "settings": {"strength": {"default": 0.5, "min": 0.1, "max": 1}, "grey": {"default": True}}}
# Greys the spot (or all of it), keeps what it was given, then repaints the spot when there are words.
INK_CODE = ("import numpy as np\n"
            "SEEN = []\n"
            "def run(image, mask, settings, ctx):\n"
            "    SEEN.append((None if mask is None else int(mask.sum()), ctx['words'], ctx['index'], ctx['seed'], 'repaint' in ctx))\n"
            "    where = np.ones(image.shape[:2], bool) if mask is None else mask\n"
            "    if settings['grey']:\n"
            "        image[where] = image[where].mean(axis=1, keepdims=True)\n"
            "    if 'repaint' in ctx and ctx['words']:\n"
            "        image = ctx['repaint'](image, where, ctx['words'], settings['strength'])\n"
            "    return image\n")


class StationAddonsTest(unittest.TestCase):
    """Stage 5: stations of add-ons, a .json and its page, read and trusted with the code."""

    def setUp(self):
        self.folder = tempfile.mkdtemp(dir=os.environ.get("NYXD_TEST_TMP"))
        self.addCleanup(shutil.rmtree, self.folder, True)

    def make(self, files):
        target = os.path.join(self.folder, "made-%d" % len(os.listdir(self.folder)))
        for name, content in files.items():
            path = os.path.join(target, *name.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as handle:
                handle.write(content.encode("utf-8") if isinstance(content, str) else content)
        return target

    STATION = {"name": "board", "label": "Board", "description": "Copies a picked picture.", "icon": "grid",
               "asks": ["notify", "pictures.picked"]}

    def files(self, **more):
        files = {addons.MANIFEST: manifest("board-kit", permissions=["code"]), "stations/board.json": json.dumps(self.STATION),
                 "stations/board/index.html": "<p>hi</p>", "stations/board/js/app.js": "1"}
        files.update(more)
        return files

    def test_read_and_counted(self):
        about = addons.check(self.make(self.files()))
        self.assertEqual(about["contents"]["stations"], 1)
        self.assertEqual(about["stations"], [{"name": "board", "label": "Board", "description": "Copies a picked picture.", "icon": "grid",
                                              "page": "index.html", "asks": ["pictures.picked", "notify"]}])
        # An icon it does not know is none; asks twice, once, in ASKS's order; label from the name.
        odd = dict(self.STATION, icon="rocket", asks=["notify", "notify"], label="")
        about = addons.check(self.make(self.files(**{"stations/board.json": json.dumps(odd)})))
        self.assertEqual((about["stations"][0]["icon"], about["stations"][0]["asks"], about["stations"][0]["label"]), ("", ["notify"], "board"))
        # A page deeper in its folder.
        deep = dict(self.STATION, page="a/b/start.htm")
        about = addons.check(self.make(self.files(**{"stations/board.json": json.dumps(deep), "stations/board/a/b/start.htm": "x"})))
        self.assertEqual(about["stations"][0]["page"], "a/b/start.htm")

    def test_refused(self):
        cases = {
            "manifest does not say so": self.files(**{addons.MANIFEST: manifest("board-kit")}),
            "is not there": self.files(**{"stations/board.json": json.dumps(dict(self.STATION, page="none.html"))}),
            "the .html of its folder": self.files(**{"stations/board.json": json.dumps(dict(self.STATION, page="../board.json"))}),
            "cannot ask for": self.files(**{"stations/board.json": json.dumps(dict(self.STATION, asks=["files.write"]))}),
            "a list of what": self.files(**{"stations/board.json": json.dumps(dict(self.STATION, asks="notify"))}),
            "one name": self.files(**{"stations/two.json": json.dumps(self.STATION)}),
            "not allowed in an add-on": self.files(**{"stations/board/run.exe": "x"}),
            "not allowed in an add-on: stations/board/a/b/c/d/e/f/g.js": self.files(**{"stations/board/a/b/c/d/e/f/g.js": "x"}),
        }
        for why, files in cases.items():
            with self.assertRaises(addons.Refused, msg=why) as caught:
                addons.check(self.make(files))
            self.assertIn(why, str(caught.exception))

    def test_a_page_is_trusted_with_the_code(self):
        folder = self.make(self.files())
        before = addons.code_hash(folder)
        with open(os.path.join(folder, "stations", "board", "js", "app.js"), "a") as handle:
            handle.write("2")
        self.assertNotEqual(addons.code_hash(folder), before)
        # A file moved, its bytes the same: another page, asked about again.
        moved = addons.code_hash(folder)
        os.rename(os.path.join(folder, "stations", "board", "js", "app.js"), os.path.join(folder, "stations", "board", "js", "main.js"))
        self.assertNotEqual(addons.code_hash(folder), moved)
        bare = self.make({addons.MANIFEST: manifest("plain"), "cards/a.csv": PACK})
        self.assertEqual(addons.code_hash(bare), addons.code_hash(self.make({addons.MANIFEST: manifest("plain")})))


class FixToolAddonsTest(unittest.TestCase):
    """Tools of Fix from add-ons (stage 4): code only, run as a job of the engine, its pictures
    variants of the picture as Repaint's are."""

    def setUp(self):
        from test_adjust_web import wait_for

        self.wait_for = wait_for
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-addons-")
        self.works = Works(FakeHost(), self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def addon(self, tools=(INK,), code=INK_CODE, permissions=("code",), more=None):
        files = {"nyxdiffusion-addon.json": manifest(addon_id="ink-kit", permissions=list(permissions))}
        for tool in tools:
            files["fix/%s.json" % tool["name"]] = json.dumps(tool)
        if code is not None:
            files["fix/ink.py"] = code
        files.update(more or {})
        return zipped(files)

    def added(self, data=None, trust=True):
        status, answer = self.works.answer_addon_stage(data or self.addon())
        self.assertEqual(status, 200, answer)
        return self.works.answer_addon_confirm({"token": answer["token"], "trust": trust})

    def picked(self):
        self.works.answer_sheet({"request": {"prompt": "a lighthouse", "count": 1, "seed": 3, "width": 64, "height": 48}})
        self.assertTrue(self.wait_for(lambda: not self.works.queue.busy()))
        picture = self.works.answer_library()[1]["sheets"][0]["pictures"][0]
        self.works.answer_mark({"id": picture["id"], "picked": True})
        return picture

    def run_tool(self, body):
        status, answer = self.works.answer_fix_addon(body)
        self.assertEqual(status, 200, answer)
        self.assertTrue(self.wait_for(lambda: not self.works.queue.busy()))
        return next(entry for entry in self.works.answer_jobs()[1]["jobs"] if entry["id"] == answer["job"]["id"])

    def seen(self):
        return self.works._fix_addons["addon:ink-kit:ink-wash"]["run"].__globals__["SEEN"]

    def test_a_tool_is_offered_with_its_settings_and_flags(self):
        status, done = self.added()
        self.assertEqual(status, 200, done)
        self.assertEqual((done["addons"][0]["contents"]["fix"], done["addons"][0]["failed"]), (1, ""))
        self.assertEqual(self.works.fix_addons_table(), [{
            "tool": "addon:ink-kit:ink-wash", "label": "Ink wash", "description": "Greys a spot, then lets the model draw it.",
            "addon": "Calm things", "icon": "brush", "mask": True, "words": True, "model": True,
            "fields": [{"key": "strength", "label": "Strength", "default": 0.5, "kind": "number", "min": 0.1, "max": 1.0, "whole": False},
                       {"key": "grey", "label": "Grey", "default": True, "kind": "bool"}]}])
        self.assertEqual(self.works.answer_options()[1]["fixAddons"], self.works.fix_addons_table())
        # An icon not on the list is left to the page's own sign.
        odd = dict(INK, icon="rocket")
        self.assertEqual(addons.read_tool(self.write("fix/ink-wash.json", odd), self.folder)["icon"], "")

    def write(self, name, given):
        path = os.path.join(self.folder, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(given, handle)
        open(os.path.join(os.path.dirname(path), "ink.py"), "a").close()
        return path

    def test_the_tool_runs_on_the_spot_and_its_pictures_are_variants(self):
        self.added()
        picture = self.picked()
        strokes = [{"points": [[10, 10], [30, 20]], "width": 8}]
        job = self.run_tool({"id": picture["id"], "tool": "addon:ink-kit:ink-wash", "settings": {"strength": 0.8},
                             "words": "a calm sea", "strokes": strokes, "count": 2, "seed": 40})
        self.assertEqual((job["kind"], job["state"], len(job["pictures"])), ("addon_tool", "done", 2))
        seen = self.seen()
        self.assertEqual([entry[1:] for entry in seen], [("a calm sea", 0, 40, True), ("a calm sea", 1, 41, True)])
        self.assertTrue(0 < seen[0][0] < 64 * 48)  # the spot painted, not the whole picture
        variant = self.works.library.get(job["pictures"][0])
        self.assertEqual(variant["params"]["addon_tool"], {"tool": "addon:ink-kit:ink-wash", "label": "Ink wash",
                                                            "settings": {"strength": 0.8, "grey": True}, "seed": 40, "words": "a calm sea"})
        # Chosen as any variant is, it is the picture's newest version, a version a tool of Fix made.
        status, chosen = self.works.answer_promote({"id": picture["id"], "variant": variant["id"]})
        self.assertEqual(status, 200, chosen)
        self.assertEqual(self.works.library.latest(picture["id"]), chosen["picture"]["id"])

    def test_what_is_asked_is_checked(self):
        self.added()
        picture = self.picked()
        tool = "addon:ink-kit:ink-wash"
        for body, answer in (
                ({"id": "nope", "tool": tool}, (404, {"error": "That picture is not in the library."})),
                ({"id": picture["id"], "tool": "addon:ink-kit:gone"},
                 (404, {"error": "That tool of an add-on is not here any more: switch the add-on on again."})),
                ({"id": picture["id"], "tool": tool, "settings": {"strength": 3}, "strokes": [{"points": [[1, 1]], "width": 4}]},
                 (400, {"error": "Strength is 0.1 to 1."})),
                ({"id": picture["id"], "tool": tool, "settings": {"grey": "yes"}, "strokes": [{"points": [[1, 1]], "width": 4}]},
                 (400, {"error": "Grey is on or off."})),
                ({"id": picture["id"], "tool": tool}, (400, {"error": "Paint over the spot first."}))):
            self.assertEqual(self.works.answer_fix_addon(body), answer)

    def test_a_tool_without_mask_words_or_model_gets_none_of_them(self):
        plain = dict(INK, mask=False, words=False, model=False)
        self.added(self.addon(tools=(plain,)))
        picture = self.picked()
        job = self.run_tool({"id": picture["id"], "tool": "addon:ink-kit:ink-wash", "words": "ignored", "count": 99, "seed": 2,
                             "strokes": [{"points": [[1, 1]], "width": 4}]})
        self.assertEqual((job["state"], len(job["pictures"])), ("done", 64))  # at most 64, as every tool
        self.assertEqual(self.seen()[0], (None, "", 0, 2, False))
        made = self.works.library.open(job["pictures"][0]).convert("RGB")
        pixels = np.asarray(made, dtype=np.int16)
        self.assertLessEqual(int(np.abs(pixels - pixels.mean(axis=2, keepdims=True)).max()), 1)  # all of it greyed

    def test_code_that_fails_or_gives_back_the_wrong_thing_fails_the_job(self):
        for code, words in (("def run(image, mask, settings, ctx):\n    raise KeyError('inside')\n", "Ink wash (of an add-on) failed: 'inside'"),
                            ("def run(image, mask, settings, ctx):\n    return image[:4]\n", "Ink wash (of an add-on) gave back no picture of the same size."),
                            ("def run(image, mask, settings, ctx):\n    return ctx['repaint'](image, mask[:2], 'x', 1)\n",
                             "Ink wash (of an add-on) asked to repaint a spot not of the picture's size.")):
            with self.subTest(words=words):
                self.tearDown()
                self.setUp()
                self.added(self.addon(code=code))
                picture = self.picked()
                job = self.run_tool({"id": picture["id"], "tool": "addon:ink-kit:ink-wash", "strokes": [{"points": [[1, 1]], "width": 4}]})
                self.assertEqual((job["state"], job["pictures"]), ("failed", []))
                self.assertIn(words, job["error"])

    def test_untrusted_or_without_permission_it_is_not_loaded(self):
        status, answer = self.works.answer_addon_stage(self.addon(permissions=()))
        self.assertEqual((status, answer["error"]),
                         (400, 'It has code (fix/ink.py), but its manifest does not say so ("permissions": ["code"]).'))
        status, answer = self.works.answer_addon_stage(self.addon(more={"fix/other.json": json.dumps(dict(INK, label="Twice"))}))
        self.assertEqual((status, answer["error"]), (400, "Two of its Fix tools have the same name."))
        status, answer = self.works.answer_addon_stage(self.addon(tools=(dict(INK, mask="yes"),)))
        self.assertEqual((status, answer["error"]), (400, 'fix/ink-wash.json: "mask" is true or false.'))
        self.added()
        self.assertEqual(len(self.works.fix_addons_table()), 1)
        # Its code changed by hand: not loaded until trusted again.
        with open(os.path.join(self.folder, "addons", "ink-kit", "fix", "ink.py"), "ab") as handle:
            handle.write(b"\n# changed\n")
        self.works.load_addon_sampling()
        self.assertEqual(self.works.fix_addons_table(), [])
        self.assertIn("changed after you trusted it", self.works.addons.failed["ink-kit"])
        # Off: gone.
        self.works.answer_addon_switch({"id": "ink-kit", "on": True, "trust": True})
        self.assertEqual(len(self.works.fix_addons_table()), 1)
        self.works.answer_addon_switch({"id": "ink-kit", "on": False})
        self.assertEqual(self.works.fix_addons_table(), [])


if __name__ == "__main__":
    unittest.main()
