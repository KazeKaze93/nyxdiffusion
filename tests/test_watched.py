"""Work of the watched folder on the engine's side: what it leaves as it was, and what it says."""
import os
import shutil
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion.comfy import ComfyHost  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.jobs import Job  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

A, B, C = "a.safetensors", "b.safetensors", "c.safetensors"


class Host(FakeHost):
    """The stand-in, with the checkpoints of the real engine: which one is in use, and how one is loaded."""

    model, _models, _checkpoint_for = ComfyHost.model, ComfyHost._models, ComfyHost._checkpoint_for
    if hasattr(ComfyHost, "aside"):
        aside = ComfyHost.aside

    def __init__(self):
        FakeHost.__init__(self)
        self._lock, self._aside_lock, self._asides = threading.Lock(), threading.Lock(), 0
        self._checkpoint, self._loaded, self._aside, self._merge = "", None, None, None
        self.loads, self.used, self.meanwhile = [], [], []

    def models(self):
        return [A, B, C]

    def family(self, name):
        return None

    def _check_file(self, name):
        pass

    def _skipped(self, clip):
        return clip

    def _chosen_vae(self, name, model, vae):
        return vae

    def draw(self, wanted):
        self._models(self._checkpoint_for(wanted))
        self.used.append(self._checkpoint)
        return self._checkpoint

    def finish(self, image, params, how):
        self.draw(params.get("model"))
        self.meanwhile.append(self.model())
        return FakeHost.finish(self, image, params, how)


class WatchedTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.host = Host()
        loader = lambda: types.SimpleNamespace(load_checkpoint=lambda name: (self.host.loads.append(name) or "model of " + name, "clip", "vae"))  # noqa: E731
        stub = mock.patch.dict(sys.modules, {"nodes": types.SimpleNamespace(CheckpointLoaderSimple=loader)})
        stub.start()
        self.addCleanup(stub.stop)
        self.works = Works(self.host, folder=os.path.join(self.root, "works"))

    def finish(self, model, watched=True, **more):
        params = dict(self.works.clean({"prompt": "a pier"}), seed=3, model=model, **more)
        picture = self.works.library.add(Image.new("RGB", (64, 96), (200, 200, 200)), params, "sheet-1")["id"]
        request = {"ids": [picture], "how": self.works.clean_finish({"detail": False, "tiles": bool(more)})}
        if watched:
            request.update(watched=True, model=A)
        job = Job("finish", request, 1)
        self.works._run_kind(job)
        made = [record for record in self.works.library.records() if record.get("parent") == picture]
        return job, made[0] if made else None

    def test_the_checkpoint_in_use_stays_the_users(self):
        """[GEN-080] A picture of the folder made with another checkpoint leaves the one in use as it was."""
        self.host.draw(A)
        self.finish(B)
        self.assertEqual(self.host.used, [A, B])            # it was made with its own
        self.assertEqual(self.host.meanwhile, [A])          # and the page was told of A all the while
        self.assertEqual(self.host.model(), A)
        self.assertEqual(self.host.draw(""), A)             # a batch that names none, waiting since before
        # The one it left loaded, chosen by hand: it is used, said and in use from then on.
        self.finish(B)
        self.assertEqual((self.host.draw(B), self.host.model()), (B, B))
        # Nothing was drawn yet: the first one, as the page shows it.
        self.host._checkpoint, self.host._loaded = "", None
        self.finish(C)
        self.assertEqual((self.host.model(), self.host.draw("")), (A, A))
        # Hires fix pressed by hand goes on as it did.
        self.finish(B, watched=False)
        self.assertEqual(self.host.model(), B)

    def test_a_picture_that_fails_leaves_it_too(self):
        """[GEN-080] The same when the picture of the folder fails half-way."""
        self.host.draw(A)
        with mock.patch.object(FakeHost, "finish", side_effect=RuntimeError("Out of memory.")):
            with self.assertRaises(RuntimeError):
                self.finish(B)
        self.assertEqual((self.host.model(), self.host.draw("")), (A, A))

    def test_a_checkpoint_that_is_not_here(self):
        """[GEN-081] The one kept with the watch is used, not the one of the moment, and the job says so."""
        self.host.draw(C)
        job, made = self.finish("folder/gone.safetensors")
        self.assertEqual(self.host.used, [C, A])
        self.assertEqual((job.notes, made["params"]["model"]), ({"gone": "gone.safetensors"}, A))
        self.assertEqual(self.finish("gone.safetensors", watched=False)[1]["params"]["model"], C)


if __name__ == "__main__":
    unittest.main()
