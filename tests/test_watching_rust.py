"""Which folders the app's server lets be watched (POST /watching/look): none it
saves files into, the usual one, Downloads, included. How a watch goes is held in watching.rs."""
import json
import os
import shutil
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import Both, setUpModule  # noqa: E402,F401

SAID = "NyxDiffusion saves files into this folder"


class FoldersTest(Both):
    def setUp(self):
        Both.setUp(self)
        self.place = os.path.join(self.root, "home")
        self.downloads = os.path.join(self.place, "Downloads")
        for folder in ("inside", "../Pictures"):
            os.makedirs(os.path.join(self.downloads, folder))
        was = os.environ.get("NYXD_DOWNLOADS")
        os.environ["NYXD_DOWNLOADS"] = self.downloads
        self.addCleanup(lambda: os.environ.pop("NYXD_DOWNLOADS") if was is None else os.environ.update(NYXD_DOWNLOADS=was))
        os.makedirs(self.engine_folder)
        self.start()

    def look(self, folder):
        status, _headers, data = self.ask("POST", "/watching/look", {"folder": folder})
        return status, json.loads(data.decode("utf-8")).get("error", "")

    def test_downloads_inside_it_and_around_it_are_refused(self):
        """[STORAGE-020] Pictures saved go to Downloads unless another folder is chosen: each would be made again."""
        for folder in (self.downloads, os.path.join(self.downloads, "inside"), self.place):
            status, said = self.look(folder)
            self.assertEqual((status, said[:len(SAID)]), (400, SAID), folder)
        self.assertEqual(self.look(os.path.join(self.place, "Pictures")), (200, ""))

    def test_the_folder_chosen_for_saving_is_refused_and_downloads_is_free_then(self):
        """[STORAGE-020] With both kinds of pictures saved elsewhere nothing is written into Downloads."""
        mine = os.path.join(self.root, "mine")
        os.makedirs(mine)
        with open(os.path.join(self.server_folder, "save-folders.json"), "w", encoding="utf-8") as handle:
            json.dump({"pictures": mine, "exports": mine}, handle)
        self.assertEqual(self.look(mine)[1][:len(SAID)], SAID)
        self.assertEqual(self.look(self.downloads), (200, ""))
        shutil.rmtree(mine)
        self.assertEqual(self.look(mine), (400, "There is no such folder."))


if __name__ == "__main__":
    unittest.main()
