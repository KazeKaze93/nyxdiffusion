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
        self.assertEqual(staged["addon"]["contents"], {"locales": 1, "themes": 1, "packs": 1, "cards": 1, "luts": 1, "fonts": 1, "looks": 1, "recipes": 1, "sampling": 0, "mockups": 0, "setups": 1})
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
        themes = self.works.answer_themes()[1]["themes"]
        self.assertEqual([(theme["id"], theme["name"], theme["from"]) for theme in themes], [("calm-things/dusk", "Dusk", "Calm things")])
        languages = self.works.answer_locales()[1]["languages"]
        self.assertIn({"code": "eo", "name": "Esperanto", "from": "Calm things", "count": 1}, languages)
        self.assertEqual(self.works.answer_locale({"code": "eo"})[1]["strings"], {"Save": "Konservi"})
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
        self.assertEqual((table["soft-light:soft-freeu"]["label"], table["soft-light:soft-freeu"]["addon"], table["soft-light:soft-freeu"]["models"],
                          table["soft-light:soft-freeu"]["hosts"]), ("Soft FreeU", "Calm things", "unet", "comfy"))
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
        self.assertIn("does not take a model and give one back", listed["failed"])
        self.assertIn("is not in this ComfyUI", listed["failed"])
        self.assertIn("setting b1 does not fit", listed["failed"])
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
        self.assertIn("\"place\" is model or guidance", refused(dict(ZERO, place="first")))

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

    def test_changed_code_is_not_loaded_until_trusted_again(self):
        answer = self.stage(self.addon([CODE], DOUBLE, permissions=["code"]))
        self.works.answer_addon_confirm({"token": answer["token"], "trust": True})
        with open(os.path.join(self.folder, "addons", "soft-light", "sampling", "double.py"), "a") as handle:
            handle.write("# changed\n")
        self.works.load_addon_sampling()
        self.assertNotIn("soft-light:double", self.sampling.order())
        listed = self.works.answer_addons()[1]["addons"][0]
        self.assertFalse(listed["trusted"])
        self.assertIn("changed since it was trusted", listed["failed"])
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


if __name__ == "__main__":
    unittest.main()
