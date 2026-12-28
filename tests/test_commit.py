import os
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, commit, video  # noqa: E402

GB = commit.GB


class CommitTest(unittest.TestCase):
    """[VIDEO-059] LTX-2.5 took all the memory Windows had to give while half the RAM was free."""

    def setUp(self):
        self.room, self.card, self.own = 60 * GB, 0, 0
        for name, value in (("left", lambda: self.room), ("card_free", lambda: self.card), ("held", lambda: self.own)):
            patch = mock.patch.object(commit, name, value)
            patch.start()
            self.addCleanup(patch.stop)
        self.core = types.SimpleNamespace(virtual_memory_available=lambda: 40 * GB)
        self.freed = []

    def told(self):
        with commit.watched(self.core):
            return self.core.virtual_memory_available() // GB

    def test_the_core_is_told_what_windows_can_give_once_the_card_is_full(self):
        self.assertEqual(self.told(), 40)
        self.room = 30 * GB
        self.assertEqual(self.told(), 26)
        self.card = 14 * GB
        self.assertEqual(self.told(), 12)
        self.room = 10 * GB
        self.assertEqual(self.told(), 0)
        self.room = None  # not Windows
        self.assertEqual(self.told(), 40)

    def test_after_a_film_the_core_is_as_it_was_and_others_get_their_part(self):
        theirs = self.core.virtual_memory_available
        for room, freed in ((20, []), (3, [5 * GB])):
            self.room, self.freed = room * GB, []
            with self.assertRaises(ValueError):
                with commit.watched(self.core, self.freed.append):
                    raise ValueError("stopped")
            self.assertIs(self.core.virtual_memory_available, theirs)
            self.assertEqual(self.freed, freed)

    def test_a_longer_or_larger_film_asks_for_its_frames_too(self):
        usual = (1280, 704, 121)
        more = lambda width, height, frames: commit.frames_of({"width": width, "height": height, "frames": frames}, usual)  # noqa: E731
        self.assertEqual((more(1280, 704, 121), more(960, 512, 121)), (0, 0))
        self.assertEqual(more(1920, 1088, 361) // GB, 14)
        self.room = 40 * GB
        with commit.watched(self.core, None, 5 * GB):
            self.assertEqual(self.core.virtual_memory_available(), 31 * GB)

    def test_what_the_engine_holds_already_counts_for_the_next_film(self):
        self.room, self.own = 10 * GB, 20 * GB
        self.assertIsNone(commit.short_of(30 * GB))
        self.assertEqual(commit.short_of(31 * GB), 30 * GB)
        self.room = None
        self.assertIsNone(commit.short_of(31 * GB))

    def test_a_film_there_is_no_memory_for_is_refused_before_anything_is_loaded(self):
        host = object.__new__(comfy.ComfyHost)
        host._on_queue = lambda work, stopped: work()
        host._ltx_video = mock.Mock(return_value={"frames": 9})
        core = types.ModuleType("comfy")
        core.model_management = types.ModuleType("comfy.model_management")
        core.model_management.free_pins = self.freed.append
        core.system_memory = types.ModuleType("comfy.system_memory")
        core.system_memory.virtual_memory_available = lambda: 40 * GB
        need = video.FAMILIES["ltx25"]["commit"]
        film = {"family": "ltx25", "width": 1280, "height": 704, "frames": 121}
        with mock.patch.dict(sys.modules, {"comfy": core, "comfy.model_management": core.model_management, "comfy.system_memory": core.system_memory}):
            self.room = (need - 5) * GB
            with self.assertRaisesRegex(RuntimeError, "^This video needs about %d GB of memory from Windows, the page file included, and %d GB are left" % (need, need - 5)):
                host.make_video(dict(film), None, None, "x.mp4", lambda: False)
            host._ltx_video.assert_not_called()
            self.room = need * GB
            self.assertEqual(host.make_video(dict(film), None, None, "x.mp4", lambda: False), {"frames": 9})


class ThisComputerTest(unittest.TestCase):
    def test_windows_is_asked(self):
        left = commit.left()
        self.assertTrue(left > 0 if os.name == "nt" else left is None)
        self.assertGreater(commit.held(), 0)


if __name__ == "__main__":
    unittest.main()
