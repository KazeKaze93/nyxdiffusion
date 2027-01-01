import os
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, engine  # noqa: E402


class InterruptProcessingException(Exception):
    """Named as ComfyUI's own stop is: the engine tells it by its name."""


class EngineTest(unittest.TestCase):
    def test_arguments(self):
        args, more = engine.parse(["--core", "C:/core", "--port", "8191", "--", "--lowvram"])
        self.assertEqual((args.core, args.port, args.listen, args.models_dir, args.styles, args.style_grid), ("C:/core", 8191, "127.0.0.1", "", "", ""))
        self.assertEqual(more, ["--lowvram"])

    def test_the_processors_packages_are_the_cards_at_the_same_versions(self):
        import re

        folder = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app", "python")

        def versions(name):
            with open(os.path.join(folder, name), encoding="utf-8") as handle:
                return dict(re.findall(r"^([A-Za-z0-9._-]+)==([^\s;]+)", handle.read(), re.M))

        for card, processor in (("python.lock", "python-cpu.lock"), ("python-linux.lock", "python-cpu-linux.lock")):
            one, other = versions(card), versions(processor)
            self.assertGreater(len(other), 80)
            self.assertEqual((other["torch"].split("+")[1], other["torchvision"].split("+")[1]), ("cpu", "cpu"))
            self.assertNotIn("onnxruntime-gpu", other)
            self.assertEqual(other["onnxruntime"], one["onnxruntime-gpu"])
            for name, version in other.items():
                if name != "onnxruntime":
                    self.assertEqual(version.split("+")[0], one[name].split("+")[0], name)
            with open(os.path.join(folder, processor), encoding="utf-8") as handle:
                self.assertNotIn("whl/cu", handle.read())

    def test_the_host_says_when_it_runs_on_the_processor(self):
        kinds = []
        package, management = types.ModuleType("comfy"), types.ModuleType("comfy.model_management")
        management.get_torch_device = lambda: types.SimpleNamespace(type=kinds[-1])
        package.model_management = management
        kept = dict((name, sys.modules.get(name)) for name in ("comfy", "comfy.model_management"))
        sys.modules.update({"comfy": package, "comfy.model_management": management})
        try:
            host = comfy.ComfyHost.__new__(comfy.ComfyHost)
            for kind, expected in (("cpu", True), ("cuda", False)):
                kinds.append(kind)
                self.assertIs(host.on_processor(), expected)
        finally:
            for name, module in kept.items():
                if module is None:
                    sys.modules.pop(name)
                else:
                    sys.modules[name] = module

    def test_the_detectors_library_does_not_go_online(self):
        """[PRIVACY-001] Ultralytics sends no statistics and installs nothing by itself."""
        code = ("import os, sys; sys.path.insert(0, %r); import nyxdiffusion; "
                "from ultralytics import utils; from ultralytics.utils.events import events; "
                "print(utils.ONLINE, utils.AUTOINSTALL, events.enabled)" % os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        given = dict((name, value) for name, value in os.environ.items() if not name.startswith("YOLO_"))
        done = subprocess.run([sys.executable, "-c", code], env=given, capture_output=True, text=True, timeout=300)
        if "No module named 'ultralytics'" in done.stderr:
            self.skipTest("no ultralytics in this Python")
        self.assertEqual(done.stdout.split()[-3:], ["False", "False", "False"], done.stderr[-800:])

    def test_no_library_reports_on_this_computer(self):
        """[PRIVACY-006] ONNX Runtime and Hugging Face's libraries were not told to keep quiet. They read it once,
        as they are loaded: it has to be set before the core, which loads some of them."""
        names = ("ORT_DISABLE_TELEMETRY", "HF_HUB_DISABLE_TELEMETRY", "HF_HUB_OFFLINE", "DO_NOT_TRACK", "YOLO_OFFLINE")
        given = dict((name, value) for name, value in os.environ.items() if name not in names)
        repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with tempfile.TemporaryDirectory() as core:
            os.makedirs(os.path.join(core, "comfy"))
            with open(os.path.join(core, "comfy", "__init__.py"), "w", encoding="utf-8") as opened:
                opened.write("import os\nprint([os.environ.get(name) for name in %r], flush=True)\nos._exit(0)\n" % (names,))
            code = "import sys, types; sys.path.insert(0, %r); import engine; engine.setup_core(types.SimpleNamespace(core=%r), [])" % (os.path.join(repo, "nyxdiffusion"), core)
            done = subprocess.run([sys.executable, "-c", code], env=given, capture_output=True, text=True, timeout=300)
        self.assertEqual(done.stdout.strip(), str(["1", "1", "1", "1", "true"]), done.stderr[-800:])

    def test_onnx_runtime_is_told_to_keep_quiet(self):
        """[PRIVACY-006] And where it cannot be told, or is not there, the engine starts all the same."""
        asked = []
        for library in (types.SimpleNamespace(disable_telemetry_events=lambda: asked.append(1)), types.SimpleNamespace(), None):
            with mock.patch.dict(sys.modules, {"onnxruntime": library}):
                engine.quiet_onnx()
        self.assertEqual(asked, [1])

    def test_a_detector_file_runs_nothing(self):
        """[SAFE-033] Code in a detector file was run as the file was loaded."""
        with tempfile.TemporaryDirectory() as folder:
            mark, bad, good = (os.path.join(folder, name) for name in ("ran", "bad_face.pt", "good_face.pt"))
            code = ("import os, sys; sys.path.insert(0, %r); from nyxdiffusion import detail\n"
                    "import torch\nfrom PIL import Image\nfrom ultralytics import YOLO\n"
                    "class Mark:\n    def __reduce__(self): return (open, (%r, 'w'))\n"
                    "torch.save({'model': Mark()}, %r)\n"
                    "whole = YOLO('yolov8n.yaml'); whole.ckpt = {}; whole.save(%r)\n"
                    "picture = Image.new('RGB', (64, 64))\n"
                    "try: detail.find(picture, %r, 0.3)\nexcept RuntimeError as error: print('SAID', error)\n"
                    "print('FOUND', detail.find(picture, %r, 0.9))"
                    % (os.path.dirname(os.path.dirname(os.path.abspath(__file__))), mark, bad, good, bad, good))
            done = subprocess.run([sys.executable, "-c", code], env=dict(os.environ, YOLO_CONFIG_DIR=folder), capture_output=True, text=True, timeout=300)
            if "No module named 'ultralytics'" in done.stderr or "No module named 'torch'" in done.stderr:
                self.skipTest("no ultralytics in this Python")
            self.assertFalse(os.path.exists(mark), "the code in the file ran")
            self.assertIn("SAID The detector bad_face.pt was not loaded", done.stdout, done.stderr[-800:])
            self.assertIn("FOUND []", done.stdout, done.stderr[-800:])

    def test_search_path(self):
        # The core first, then the repository; the folder of engine.py itself is taken out,
        # its comfy.py would hide the core's comfy package.
        core, repo = os.path.abspath("C:/core"), os.path.abspath("C:/repo")
        here = os.path.join(repo, "nyxdiffusion")
        made = engine.search_path([here, "C:/lib", repo, core], core, repo, here)
        self.assertEqual(made, [core, repo, "C:/lib"])

    def test_models_moved_to_another_folder(self):
        own, theirs = os.path.abspath("C:/core/models"), os.path.abspath("D:/ComfyUI/models")
        folders = {"checkpoints": ([os.path.join(own, "checkpoints"), os.path.abspath("E:/more")], {".safetensors"}),
                   "custom_nodes": ([os.path.abspath("C:/core/custom_nodes")], set())}
        moved = engine.moved_models(folders, own, theirs)
        self.assertEqual(moved["checkpoints"][0], [os.path.join(theirs, "checkpoints"), os.path.abspath("E:/more")])
        self.assertEqual(moved["checkpoints"][1], {".safetensors"})
        self.assertEqual(moved["custom_nodes"][0], [os.path.abspath("C:/core/custom_nodes")], "outside models/: left")

    def test_models_laid_out_as_stability_matrix(self):
        import shutil
        import tempfile

        root = tempfile.mkdtemp()
        try:
            models = os.path.join(root, "Models")
            for folder in ("StableDiffusion", "Lora", "LyCORIS", os.path.join("Ultralytics", "bbox")):
                os.makedirs(os.path.join(models, folder))
            with open(engine.models_file(os.path.join(root, "Engine"), models), encoding="utf-8") as text:
                written = text.read()
            base = models.replace("\\", "/")
            self.assertTrue(written.startswith("nyxdiffusion_models:\n  is_default: true\n  checkpoints: |-\n    %s/StableDiffusion\n" % base), written)
            # Read as ComfyUI reads it: each folder goes to the front of its kind's list.
            listed = {}
            for line in written.splitlines()[2:]:
                if line.endswith("|-"):
                    kind = line.split(":")[0].strip()
                    listed[kind] = ["core/" + kind]
                else:
                    listed[kind].insert(0, line.strip())
            self.assertEqual(sorted(listed), sorted(kind for kind, _ in engine.SM_LAYOUT), "every kind, so that none goes into the core")
            self.assertEqual(listed["loras"], [base + "/Lora", base + "/LyCORIS", "core/loras"])
            self.assertEqual(listed["ultralytics_bbox"][0], base + "/Ultralytics/bbox")
            self.assertEqual(listed["controlnet"], [base + "/ControlNet", "core/controlnet"], "not there yet: its usual name")
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_why_the_engine_does_not_start_is_said_in_every_language(self):
        """[SHELL-027] What the shell says of a failed start is a text of the languages: a sentence
        the list of texts cannot read stayed in English under a translated title."""
        import json
        import re

        shell = os.path.join(engine.REPO, "app", "src-tauri", "src")
        said = []
        for name, call in (("engine.rs", r"""fail\(&app, run, (?:&format!\()?"((?:[^"\\]|\\.)*)\""""), ("python.rs", r"""Err\(format!\("(Installing (?:[^"\\]|\\.)*)\"""")):
            with open(os.path.join(shell, name), encoding="utf-8") as text:
                found = re.findall(call, text.read())
            self.assertTrue(found, name)
            said += found
        for name in ("template", "ru", "zh-CN"):
            with open(os.path.join(engine.HERE, "locales", name + ".json"), encoding="utf-8") as text:
                strings = json.load(text)["strings"]
            for one in said:
                numbers = iter(range(9))
                self.assertIn(re.sub(r"\{[a-z_]*\}", lambda _: "{%d}" % next(numbers), one), strings, name)

    def test_address(self):
        self.assertEqual(engine.address("0.0.0.0", 8190), "http://127.0.0.1:8190/")
        self.assertEqual(engine.address("::1", 8190), "http://[::1]:8190/")


class DirectRunTest(unittest.TestCase):
    """ComfyHost: a pass runs at once, one at a time."""

    def setUp(self):
        self.cleared = []
        management = types.ModuleType("comfy.model_management")
        management.interrupt_current_processing = lambda value=True: self.cleared.append(value)
        management.cleanup_models_gc = lambda: None
        memory = types.ModuleType("comfy.memory_management")
        memory.aimdo_enabled = False
        package = types.ModuleType("comfy")
        system = types.ModuleType("comfy.system_memory")
        management.free_pins, system.virtual_memory_available = lambda size: None, lambda: 0
        package.model_management, package.memory_management, package.system_memory = management, memory, system
        self.saved = {name: sys.modules.get(name) for name in ("comfy", "comfy.model_management", "comfy.memory_management", "comfy.system_memory")}
        sys.modules["comfy"], sys.modules["comfy.model_management"] = package, management
        sys.modules["comfy.memory_management"], sys.modules["comfy.system_memory"] = memory, system
        self.host = comfy.ComfyHost()

    def tearDown(self):
        for name, module in self.saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module

    def test_runs_and_clears_an_old_stop(self):
        import torch

        self.assertEqual(self.host._on_queue(lambda: torch.is_inference_mode_enabled(), lambda: False), True,
                         "a pass runs in inference mode, as in ComfyUI's executor")
        self.assertEqual(self.host._on_queue(lambda: 5, lambda: False), 5)
        self.assertEqual(self.cleared, [False, False])

    def test_given_up_before_its_turn(self):
        ran = []
        self.assertIsNone(self.host._on_queue(lambda: ran.append(1), lambda: True))
        self.assertEqual(ran, [])

    def test_stopped_while_running(self):
        def work():
            raise InterruptProcessingException()
        self.assertIsNone(self.host._on_queue(work, lambda: False))
        with self.assertRaises(RuntimeError):
            self.host._run(work)

    def test_errors_are_raised(self):
        def work():
            raise ValueError("bad")
        with self.assertRaises(ValueError):
            self.host._on_queue(work, lambda: False)

        def leaving():
            raise SystemExit(3)
        with self.assertRaises(RuntimeError):
            self.host._on_queue(leaving, lambda: False)


class PreprocessorFilesTest(unittest.TestCase):
    """nyxdiffusion.preprocess finds the pack's model folder and offers only what is on disk."""

    def setUp(self):
        import tempfile

        self.root = tempfile.mkdtemp()

    def tearDown(self):
        import shutil

        shutil.rmtree(self.root, ignore_errors=True)

    def test_model_folder_and_files(self):
        from nyxdiffusion import preprocess

        first, second = os.path.join(self.root, "a"), os.path.join(self.root, "b")
        ckpts = os.path.join(second, preprocess.PACK, "ckpts")
        os.makedirs(os.path.join(ckpts, "yzd-v", "DWPose"))
        self.assertEqual(preprocess.model_folder([first, second]), ckpts, "the first custom_nodes folder that has the pack")
        self.assertEqual(preprocess.model_folder([first]), "")
        self.assertFalse(preprocess.has(ckpts, "yzd-v/DWPose", "yolox_l.onnx"))
        open(os.path.join(ckpts, "yzd-v", "DWPose", "yolox_l.onnx"), "w").close()
        self.assertTrue(preprocess.has(ckpts, "yzd-v/DWPose", "yolox_l.onnx"))
        self.assertFalse(preprocess.has("", "yzd-v/DWPose", "yolox_l.onnx"), "no folder: nothing is on disk")


if __name__ == "__main__":
    unittest.main()
