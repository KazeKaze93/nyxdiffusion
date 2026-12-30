"""The sampling options as GET /options gives them to the page: every option of sampling.py,
each setting with the default and the limits sampling.clean() holds it to."""
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import sampling  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class SamplingOptionsTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        self.table = Works(FakeHost(), os.path.join(root, "data")).answer_options()[1]["sampling"]

    def test_every_option_in_order(self):
        self.assertEqual([entry["name"] for entry in self.table], sampling.ORDER)
        self.assertEqual(sorted(sampling.ORDER), sorted(sampling.OPTIONS))
        for entry in self.table:
            self.assertEqual(entry["label"], sampling.LABELS[entry["name"]])

    def test_every_setting_with_its_default_and_limits(self):
        for entry in self.table:
            settings = sampling.OPTIONS[entry["name"]][2]
            self.assertEqual([setting["key"] for setting in entry["settings"]], list(settings))
            for setting in entry["settings"]:
                default, low, high = settings[setting["key"]]
                self.assertEqual(setting["default"], default)
                self.assertTrue(setting["label"])
                if setting["kind"] == "number":
                    self.assertEqual((setting["min"], setting["max"]), (low, high))
                    self.assertEqual(setting["whole"], isinstance(default, int))
                    # The limits are the ones clean() holds a value to.
                    clean = sampling.clean({entry["name"]: {setting["key"]: high * 10 + 10}})
                    self.assertEqual(clean[entry["name"]][setting["key"]], high)
                    clean = sampling.clean({entry["name"]: {setting["key"]: low - abs(high) * 10 - 10}})
                    self.assertEqual(clean[entry["name"]][setting["key"]], low)
                    self.assertTrue(low <= default <= high and low < high, setting)
                    for inside in (low, high):
                        self.assertEqual(sampling.clean({entry["name"]: {setting["key"]: inside}})[entry["name"]][setting["key"]], inside)
                elif setting["kind"] == "choice":
                    self.assertEqual(setting["choices"], low)
                else:
                    self.assertEqual(setting["kind"], "bool")
                    self.assertIsInstance(default, bool)

    def test_models_and_clashes(self):
        found = dict((entry["name"], entry) for entry in self.table)
        self.assertEqual([name for name in sampling.ORDER if found[name]["models"] == "unet"],
                         ["deepcache", "deepshrink", "hypertile", "freeu", "sag", "pag", "cutoff"])
        self.assertEqual(found["slg"]["models"], "dit")
        self.assertEqual(found["apg"]["models"], "any")
        self.assertTrue(all("hosts" not in entry for entry in self.table), "one host: nothing is told by host")
        self.assertEqual((found["nag"]["models"], found["nag"]["families"]), ("dit", ["flux2klein"]))
        self.assertNotIn("families", found["slg"])
        self.assertEqual(dict((name, found[name].get("clash")) for name in sampling.ORDER if found[name].get("clash")),
                         {"hypertile": "bound", "sag": "bound", "pag": "bound", "perpneg": "regions"})
        self.assertEqual([name for name in sampling.ORDER if found[name].get("regionLora")], ["hypertile"])
        self.assertEqual(found["tcfg"]["settings"], [])


if __name__ == "__main__":
    unittest.main()
