"""Two LoRA files of one name in different folders (nyxdiffusion/lora_names.py) and what loads them."""
import os
import shutil
import sys
import tempfile
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, lora_names  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

FILES = ["fog.safetensors", "ink.safetensors", "look\\ink.safetensors", "style\\Ink.safetensors", "style\\ink.pt"]


class LoraNamesTest(unittest.TestCase):
    def test_the_first_keeps_the_short_name(self):
        """[MODEL-107]"""
        self.assertEqual(lora_names.named(FILES), {
            "fog": "fog.safetensors", "ink": "ink.safetensors", "look/ink": "look\\ink.safetensors",
            "style/Ink": "style\\Ink.safetensors", "style/ink.pt": "style\\ink.pt"})
        self.assertEqual(lora_names.named(["a/ink.pt", "ink.pt"]), {"ink": "a/ink.pt", "./ink": "ink.pt"})
        self.assertEqual(sorted(lora_names.shared(lora_names.named(FILES))), ["ink", "look/ink", "style/Ink", "style/ink.pt"])

    def test_a_tag_means_one_file(self):
        """[MODEL-107]"""
        for said, file in (("ink", "ink.safetensors"), ("INK", "ink.safetensors"), ("./ink", "ink.safetensors"), ("look/ink", "look\\ink.safetensors"),
                           ("Look\\INK", "look\\ink.safetensors"), ("style/ink", "style\\Ink.safetensors"), ("style/ink.pt", "style\\ink.pt"),
                           # A folder of another computer: the only file of that name, never one of several.
                           ("old/fog", "fog.safetensors"), ("old/ink", None), ("smoke", None), ("", None)):
            with self.subTest(said=said):
                self.assertEqual(lora_names.file_of(said, FILES), file)
        # The one that has the short name, by its folder, as the host lists it on Windows.
        self.assertEqual(lora_names.file_of("look/ink", FILES[2:]), "look\\ink.safetensors")
        self.assertEqual(lora_names.file_of("LOOK/ink.safetensors", FILES[2:]), "look\\ink.safetensors")


    def test_a_file_that_is_not_here_is_not_written_as_another(self):
        """[MODEL-107]"""
        table = lora_names.named(FILES)
        for file, name in (("look\\ink.safetensors", "look/ink"), ("gone/ink.safetensors", "gone/ink"), ("old/fog.pt", "fog"), ("gone/smoke.pt", None)):
            self.assertEqual(lora_names.called(file, table, lora_names.shared(table)), name)


class LoadedTest(unittest.TestCase):
    def setUp(self):
        self.loaded = []
        folder = types.ModuleType("folder_paths")
        folder.get_filename_list = lambda kind: list(FILES) if kind == "loras" else []
        folder.get_full_path = folder.get_full_path_or_raise = lambda kind, name: name
        held = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = folder
        self.addCleanup(lambda: sys.modules.__setitem__("folder_paths", held) if held else sys.modules.pop("folder_paths", None))

    def test_the_engine_lists_and_finds_both(self):
        """[MODEL-107] The list had one name for both, and the second file could not be asked for."""
        host = object.__new__(comfy.ComfyHost)
        self.assertEqual(host.loras(), ["fog", "ink", "look/ink", "style/Ink", "style/ink.pt"])
        self.assertEqual(host.lora_files()["look/ink"], "look/ink.safetensors")
        for name in host.loras():
            self.assertEqual(comfy.lora_name(lora_names.file_of(name, FILES)), name)


class WorksTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxd-lora-names-")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        for path in ("a/ink.safetensors", "b/ink.safetensors", "fog.safetensors"):
            path = os.path.join(self.root, "models", "loras", path)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as out:
                out.write(b"\x02\0\0\0\0\0\0\0{}")
        self.works = Works(FakeHost(models=os.path.join(self.root, "models")), os.path.join(self.root, "data"), os.path.join(self.root, "styles"))
        self.addCleanup(self.works.library.close)

    def test_the_page_gets_both_and_a_plot_goes_over_either(self):
        """[MODEL-107]"""
        options = self.works.answer_options()[1]
        self.assertEqual((options["loras"], options["loraFiles"]), (["b/ink", "fog", "ink"], {"ink": "a/ink.safetensors", "b/ink": "b/ink.safetensors"}))
        status, answer = self.works.answer_matrix({"x": {"kind": "lora", "lora": "b/ink", "values": "0.5\n1"}, "request": {"prompt": "a mill <lora:ink:0.3> <lora:b/ink:0.7>"}})
        self.assertEqual(status, 200, answer)
        self.assertEqual(self.works.answer_matrix({"x": {"kind": "lora", "lora": "c/ink", "values": "1"}, "request": {"prompt": "a mill"}})[0], 400)
        while self.works.queue.busy():
            pass
        prompts = [p["params"]["prompt"] for p in self.works.answer_library()[1]["sheets"][0]["pictures"]]
        self.assertEqual(prompts, ["a mill <lora:ink:0.3> <lora:b/ink:0.5>", "a mill <lora:ink:0.3> <lora:b/ink:1>"])


if __name__ == "__main__":
    unittest.main()
