"""A test on ComfyUI's core that could not run says so: a skip only for want of a whole package (core_script.py), and
where everything is installed (scripts/run_tests.py --all-here) not even then."""
import importlib.util
import os
import re
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from core_script import skip_without_a_package  # noqa: E402

LAST = "Traceback (most recent call last):\n  File \"<string>\", line 3, in <module>\nModuleNotFoundError: No module named '%s'\n"


class CoreScriptTest(unittest.TestCase):
    def test_only_a_package_this_python_goes_without_is_a_skip(self):
        """[REL-009] A module the core renamed was a skip, and the test that watches the core said nothing."""
        for name in ("torch", "av"):
            with self.assertRaises(unittest.SkipTest):
                skip_without_a_package(LAST % name)
        for name in ("comfy.supported_models", "comfy", "comfy_extras.nodes_mask", "folder_paths", "nyxdiffusion.comfy", "torch.fx.gone"):
            skip_without_a_package(LAST % name)
        skip_without_a_package("a warning: No module named 'torch'\nAssertionError")

    def test_no_test_skips_for_any_module_that_is_missing(self):
        """[REL-009]"""
        for name in sorted(os.listdir(HERE)):
            if name.startswith("test_") and name.endswith(".py") and name != os.path.basename(__file__):
                with open(os.path.join(HERE, name), encoding="utf-8") as file:
                    self.assertIsNone(re.search(r'"No module named"', file.read()), name)

    def test_what_is_lacking_is_told_from_what_is_not_for_this_system(self):
        """[REL-009]"""
        at = importlib.util.spec_from_file_location("run_tests", os.path.join(os.path.dirname(HERE), "scripts", "run_tests.py"))
        runner = importlib.util.module_from_spec(at)
        at.loader.exec_module(runner)
        said = runner.reasons("test_a (test_x.A.test_a) ... skipped 'needs torch and the core'\ntest_b (test_x.A.test_b)\nwords ... skipped \"Steam's folders\"\n"
                              "setUpClass (test_x.B) ... skipped 'no av in this Python'\ntest_c ... ok\n\nOK (skipped=3)\n")
        self.assertEqual(said, ["needs torch and the core", "Steam's folders", "no av in this Python"])
        self.assertEqual([bool(runner.LACKS.search(one)) for one in said], [True, False, True])
        for fine in ("a junction", "no font file on this computer", "no tagger on this machine", "a file held open is a Windows matter"):
            self.assertIsNone(runner.LACKS.search(fine), fine)


if __name__ == "__main__":
    unittest.main()
