"""What the engine keeps of a model file it read, and letting go of it before the file is deleted."""
import gc
import os
import shutil
import sys
import tempfile
import threading
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import read_files  # noqa: E402

try:
    import safetensors
    import torch
    from safetensors.torch import save_file
except ImportError:
    torch = None


def over(path):
    """Whether the file can be written over: on Windows not while any of it is mapped."""
    try:
        with open(path, "r+b") as handle:
            handle.truncate(8)
        return True
    except OSError:
        return False


@unittest.skipIf(torch is None, "no torch here")
class LetGoTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-let-go-")
        self.addCleanup(shutil.rmtree, self.folder, True)
        from nyxdiffusion import comfy

        self.calls = []
        memory = types.ModuleType("comfy.model_management")
        for name in ("cleanup_models_gc", "reset_cast_buffers", "soft_empty_cache"):
            setattr(memory, name, lambda name=name: self.calls.append(name))
        core = types.ModuleType("comfy")
        core.model_management = memory
        old = {name: sys.modules.get(name) for name in ("comfy", "comfy.model_management")}
        sys.modules.update({"comfy": core, "comfy.model_management": memory})
        self.addCleanup(lambda: [sys.modules.pop(name) if one is None else sys.modules.__setitem__(name, one) for name, one in old.items()])
        self.host = comfy.ComfyHost()
        self.host.TURN = 0.2

    def read(self, name):
        path = os.path.join(self.folder, name + ".safetensors")
        save_file({"weight": torch.ones(1 << 16), "more": torch.ones(4)}, path)
        with safetensors.safe_open(path, "pt") as opened:
            state = {key: opened.get_tensor(key) for key in opened.keys()}
        read_files.mapped(path, state)
        return path, state

    def model(self, state):
        """As a model has its weights: deep in modules that know one another, and a method of it kept beside."""
        inner, outer = torch.nn.Linear(1, 1), torch.nn.Module()
        inner.weight = torch.nn.Parameter(state["weight"].view(256, 256), requires_grad=False)
        outer.inner, outer.back = inner, {"host": self.host}
        return types.SimpleNamespace(model=outer, hook=outer.forward)

    def test_only_what_holds_the_file_goes(self):
        """[MODEL-274] A used model could not be deleted: its weights are a map of the file, which Windows then keeps out of its bin."""
        one, a = self.read("one")
        two, b = self.read("two")
        vae, c = self.read("vae")
        lora, d = self.read("lora")
        self.host._loaded = ("one", self.model(a), None, None)
        self.host._video = ("two", self.model(b), None, None, None)
        self.host._vae_loaded = ("vae", self.model(c))
        self.host._merge_parts = {"x": (self.model(b), (lambda kept=d["more"]: kept))}
        del a, b, c, d
        kept = self.host._video
        self.assertEqual([over(path) for path in (one, two, vae, lora)], [os.name != "nt"] * 4)
        for path in (one, two, vae, lora):  # whole again where writing was let
            self.assertGreater(os.path.getsize(path), 0)
        self.assertTrue(self.host.let_go_of([one.upper() if os.name == "nt" else one]))
        self.assertIsNone(self.host._loaded)
        self.assertIs(self.host._video, kept)
        self.assertIsNotNone(self.host._vae_loaded)
        self.assertTrue(over(one))
        self.assertIn("soft_empty_cache", self.calls)
        del kept
        self.host.let_go_of([lora])
        self.assertEqual((self.host._merge_parts, self.host._video is None), ({}, False))
        self.assertTrue(over(lora))
        self.host.let_go_of([two, vae])
        self.assertEqual((self.host._video, self.host._vae_loaded), (None, None))
        self.assertEqual([over(two), over(vae)], [True, True])

    def test_work_that_goes_on_is_not_waited_for_without_end(self):
        """[MODEL-274] What is kept from before goes at once; the card is left to the pass."""
        one, a = self.read("one")
        self.host._net = ("one", self.model(a))
        del a
        begun, done = threading.Event(), threading.Event()

        def busy():
            with self.host._turn:
                begun.set()
                done.wait(30)

        thread = threading.Thread(target=busy)
        thread.start()
        begun.wait(30)
        try:
            self.assertFalse(self.host.let_go_of([one]))
            self.assertEqual((self.host._net, self.calls), (None, []))
            gc.collect()
            self.assertTrue(over(one))
        finally:
            done.set()
            thread.join()


if __name__ == "__main__":
    unittest.main()
