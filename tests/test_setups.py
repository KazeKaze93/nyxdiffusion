"""Setups: how the page is laid out, kept, handed out and taken in (nyxdiffusion/setups.py)."""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import setups  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def setup(**given):
    made = {"kind": setups.MARK, "version": 1, "name": "Mine", "known": ["compose", "pick", "letter"],
            "places": {"stations": {"order": ["letter", "compare"], "hidden": ["civitai"]}}}
    made.update(given)
    return made


class SetupsTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))

    def test_a_setup_keeps_only_what_a_setup_has(self):
        cleaned = setups.clean(setup(extra="x", start="library", places={
            "stations": {"order": ["letter", "letter", "Bad id", 3, "compare"], "hidden": ["civitai"], "columns": 3},
            "request": {"order": ["seed"], "hidden": [], "columns": 1},
            "../x": {"order": ["a"]}}))
        self.assertNotIn("extra", cleaned)
        self.assertEqual(cleaned["places"], {"stations": {"order": ["letter", "compare"], "hidden": ["civitai"]},
                                             "request": {"order": ["seed"], "hidden": [], "columns": 1}})
        self.assertEqual(cleaned["start"], "library")
        self.assertEqual(cleaned["known"], ["compose", "pick", "letter"])
        self.assertIsNone(setups.clean({"kind": "nyxdiffusion-recipe"}))
        self.assertIsNone(setups.clean(["not", "a", "setup"]))

    def test_pinned_stations_of_addons_are_kept_in_order_each_once(self):
        given = {"kind": setups.MARK, "addonPins": [
            {"addon": "sheet-kit", "name": "contact-sheet", "label": "  Contact sheet ", "from": "Sheet kit", "more": 1},
            {"addon": "sheet-kit", "name": "contact-sheet", "label": "twice"},
            {"addon": "board-kit", "name": "board"}, {"addon": "x", "name": "a"}, {"addon": "Big", "name": "a"},
            {"addon": "ok-kit", "name": "a:b"}, {"addon": "ok-kit", "name": "long", "label": "L" * 50}, "board", None]}
        self.assertEqual(setups.clean(given)["addonPins"], [
            {"addon": "sheet-kit", "name": "contact-sheet", "label": "Contact sheet", "from": "Sheet kit"},
            {"addon": "board-kit", "name": "board", "label": "", "from": ""},
            {"addon": "ok-kit", "name": "long", "label": "L" * 40, "from": ""}])
        many = [{"addon": "many-kit", "name": "s%d" % number} for number in range(50)]
        self.assertEqual(len(setups.clean({"kind": setups.MARK, "addonPins": many})["addonPins"]), setups.MAX_PINS)
        # None: no key at all, as a setup made before pins.
        self.assertNotIn("addonPins", setups.clean({"kind": setups.MARK, "addonPins": []}))
        self.assertNotIn("addonPins", setups.clean({"kind": setups.MARK, "addonPins": "sheet-kit"}))

    def test_a_later_version_is_read_as_far_as_it_is_understood(self):
        cleaned = setups.clean(setup(version=7, places={"stations": {"order": ["pick"], "hidden": [], "dock": "left"}}))
        self.assertEqual(cleaned["version"], setups.VERSION)
        self.assertEqual(cleaned["places"]["stations"], {"order": ["pick"], "hidden": []})

    def test_an_older_version_goes_through_the_migrations(self):
        setups.MIGRATIONS[0] = lambda given: dict(given, places={"stations": {"hidden": given.get("hide", [])}})
        self.addCleanup(setups.MIGRATIONS.pop, 0)
        cleaned = setups.clean({"kind": setups.MARK, "version": 0, "hide": ["stats"]})
        self.assertEqual(cleaned["places"]["stations"]["hidden"], ["stats"])

    def test_the_setup_in_use_is_kept_in_the_data_folder_and_said_with_the_options(self):
        self.assertIsNone(self.works.answer_options()[1]["setup"])
        status, body = self.works.answer_setup_set({"setup": setup()})
        self.assertEqual(status, 200)
        self.assertTrue(os.path.isfile(os.path.join(self.root, "data", "setup.json")))
        self.assertEqual(self.works.answer_options()[1]["setup"]["places"]["stations"]["hidden"], ["civitai"])
        self.assertEqual(self.works.answer_setup_set({"setup": {"kind": "other"}})[0], 400)
        self.assertEqual(self.works.answer_setup()[1]["setup"]["name"], "Mine")  # a wrong one changes nothing
        self.assertEqual(self.works.answer_setup_set({"setup": None}), (200, {"setup": None}))
        self.assertFalse(os.path.exists(os.path.join(self.root, "data", "setup.json")))

    def test_saved_setups_are_used_renamed_handed_out_taken_in_and_deleted(self):
        status, body = self.works.answer_setup_save({"setup": setup(name="Quiet")})
        self.assertEqual(status, 200)
        setup_id = body["saved"]["id"]
        self.assertEqual([one["name"] for one in body["setups"]], ["Quiet"])
        self.assertEqual(self.works.answer_setup_use({"id": setup_id})[1]["setup"]["name"], "Quiet")
        self.assertEqual(self.works.answer_setup_rename({"id": setup_id, "name": "Calm"})[1]["setups"][0]["name"], "Calm")
        name, data = self.works.setup_file(setup_id)
        self.assertEqual(name, "Calm.nyxd-setup.json")
        handed = json.loads(data.decode("utf-8"))
        self.assertNotIn("id", handed)
        status, body = self.works.answer_setup_import(data)
        self.assertEqual(status, 200)
        self.assertEqual(len(body["setups"]), 2)
        self.assertEqual(self.works.answer_setup_import(b"{not json")[0], 400)
        self.assertEqual(self.works.answer_setup_import(json.dumps({"kind": "nyxdiffusion-recipe"}).encode())[0], 400)
        self.assertEqual(self.works.answer_setup_import(b" " * (setups.MAX_FILE + 1))[0], 400)
        self.assertEqual(self.works.answer_setup_delete({"id": setup_id})[0], 200)
        self.assertEqual(self.works.answer_setup_delete({"id": setup_id})[0], 404)
        self.assertEqual(self.works.answer_setup_use({"id": "../setup"})[0], 404)
        self.assertIsNone(self.works.setup_file("nothing"))

    def test_setups_of_an_addon_are_listed_but_deleted_only_with_it(self):
        folder = os.path.join(self.root, "addon", "setups")
        os.makedirs(folder)
        path = os.path.join(folder, "wide.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(setup(name="Wide"), handle)
        listed = setups.Setups(os.path.join(self.root, "other"), lambda: [(path, "pack", "Pack")])
        found = listed.list()
        self.assertEqual([(one["name"], one["addon"]) for one in found], [("Wide", "Pack")])
        self.assertEqual(listed.get(found[0]["id"])["name"], "Wide")
        self.assertFalse(listed.delete(found[0]["id"]))


if __name__ == "__main__":
    unittest.main()
