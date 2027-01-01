"""A model kept in memory is known by its name: another file put under that name is read anew."""
import contextlib
import os
import shutil
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, detail, stages  # noqa: E402


def text_of(path):
    with open(path) as file:
        return file.read()


class ReplacedTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        for name in ("checkpoints", "vae", "loras", "upscale_models"):
            os.makedirs(os.path.join(self.folder, name))
        self.reads = []
        modules = {name: types.ModuleType(name) for name in ("comfy", "comfy.utils", "comfy.sd", "comfy.model_management", "comfy.memory_management", "comfy.system_memory",
                                                             "folder_paths", "nodes", "torch")}
        for name, module in modules.items():
            if name.startswith("comfy."):
                setattr(modules["comfy"], name[6:], module)
        modules["comfy.utils"].load_torch_file = lambda path, **more: self.reads.append(os.path.basename(path)) or text_of(path)
        modules["comfy.model_management"].interrupt_current_processing = lambda on: None
        modules["comfy.model_management"].cleanup_models_gc = lambda: None
        modules["comfy.model_management"].free_pins = lambda *given: None
        modules["comfy.memory_management"].aimdo_enabled = False
        modules["torch"].inference_mode = lambda *given: contextlib.nullcontext()
        modules["folder_paths"].get_folder_paths = lambda kind: [os.path.join(self.folder, kind)]
        modules["folder_paths"].get_full_path = lambda kind, name: self.path(kind, name)
        modules["folder_paths"].get_filename_list = lambda kind: sorted(os.listdir(os.path.join(self.folder, kind)))
        read = lambda kind, name: modules["comfy.utils"].load_torch_file(self.path(kind, name), safe_load=True)  # noqa: E731
        modules["nodes"].CheckpointLoaderSimple = lambda: types.SimpleNamespace(load_checkpoint=lambda name: (read("checkpoints", name), None, "its own"))
        modules["nodes"].VAELoader = lambda: types.SimpleNamespace(load_vae=lambda name: (read("vae", name),))
        self.read = read
        for one in (mock.patch.dict(sys.modules, modules), mock.patch.object(stages, "LOADERS", (("comfy.utils", "load_torch_file"),)),
                    mock.patch.object(comfy.commit, "watched", lambda *given: contextlib.nullcontext())):
            one.start()
            self.addCleanup(one.stop)
        self.host = comfy.ComfyHost()
        self.host.family, self.host._check_file, self.host._skipped = (lambda name: ""), (lambda name: None), (lambda clip: clip)
        self.put("checkpoints", "a", "first")
        self.put("vae", "v", "first")

    def path(self, kind, name):
        return os.path.join(self.folder, kind, name)

    def put(self, kind, name, text, at=1000):
        with open(self.path(kind, name), "w") as file:
            file.write(text)
        os.utime(self.path(kind, name), (at, at))

    def drawn(self, vae="", lora=""):
        """What a pass draws with: (checkpoint, VAE)."""
        def work():
            self.host._for_pass({"vae": vae})
            model, _clip, its = self.host._models("a")
            if lora:
                self.read("loras", lora)
            return model, its
        return self.host._here(work, lambda: False)

    def test_what_did_not_change_stays_in_memory(self):
        self.assertEqual([self.drawn("v") for _ in range(3)], [("first", "first")] * 3)
        self.assertEqual(self.reads, ["a", "v"])

    def test_a_checkpoint_replaced_under_its_name_is_read_anew(self):
        """[MODEL-260] A checkpoint or a VAE deleted and another put under its name: pictures went on coming from the old one until the next start."""
        self.drawn("v")
        self.put("checkpoints", "a", "other", 2000)  # as long as the first
        self.assertEqual(self.drawn("v"), ("other", "first"))
        self.put("vae", "v", "another")
        self.assertEqual(self.drawn("v"), ("other", "another"))
        self.reads.clear()
        self.assertEqual(self.drawn("v"), ("other", "another"))
        self.assertEqual(self.reads, [])

    def test_what_was_worked_out_with_the_old_file_goes_too(self):
        """[MODEL-261] An upscaler replaced under its name was used on, and a finish prepared ahead kept what the old VAE took in."""
        self.addCleanup(comfy._PREPARED.clear)
        self.addCleanup(comfy._UPSCALER.clear)
        self.put("upscale_models", "u", "first")
        self.host._here(lambda: comfy._UPSCALER.update(name="u", model=self.read("upscale_models", "u")) or True, lambda: False)
        comfy._PREPARED["k"] = "taken in"
        self.drawn()
        self.assertEqual((comfy._UPSCALER["model"], list(comfy._PREPARED)), ("first", ["k"]))
        self.put("upscale_models", "u", "second")
        self.drawn()
        self.assertEqual((dict(comfy._UPSCALER), list(comfy._PREPARED)), ({}, []))

    def test_a_changed_lora_and_a_file_that_is_away_read_nothing_anew(self):
        self.put("loras", "l", "first")
        self.drawn("v", "l")
        self.put("loras", "l", "second")
        os.remove(self.path("vae", "v"))  # a disk that is away for a moment
        self.reads.clear()
        self.drawn()
        self.assertEqual(self.reads, [])
        self.put("vae", "v", "second")
        self.assertEqual(self.drawn("v"), ("first", "second"))

    def test_a_detector_replaced_under_its_name_is_read_anew(self):
        """[MODEL-262] A detector of ADetailer was kept by its path alone."""
        path = os.path.join(self.folder, "face.pt")
        made = []
        boxes = types.SimpleNamespace(conf=types.SimpleNamespace(tolist=list), xyxy=types.SimpleNamespace(tolist=list))

        def yolo(path):
            made.append(text_of(path))
            return lambda image, **more: [types.SimpleNamespace(boxes=boxes, masks=None)]
        from PIL import Image

        detail._loaded.clear()
        self.addCleanup(detail._loaded.clear)
        with mock.patch.dict(sys.modules, {"ultralytics": types.SimpleNamespace(YOLO=yolo)}):
            for text in ("one", "one", "three"):
                with open(path, "w") as file:
                    file.write(text)
                os.utime(path, (5, 5))
                detail.find(Image.new("RGB", (8, 8)), path, 0.3)
        self.assertEqual(made, ["one", "three"])
        self.assertEqual(len(detail._loaded), 1)


if __name__ == "__main__":
    unittest.main()
