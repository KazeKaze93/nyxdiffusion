import os
import sys
import threading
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

    def long_film(self, size, frames):
        """A host, and the core's modules with a film of `size` and `frames` in the place of any file:
        reading its pictures, or loading a model, is noted in self.done."""
        import torch  # noqa: F401 - before sys.modules is patched: what is imported meanwhile is dropped after

        self.done, self.asked = [], []

        def film(path, duration=0.0):
            self.asked.append((path, duration))
            return types.SimpleNamespace(get_dimensions=lambda: size, get_frame_count=lambda: min(frames, int(duration * 24) or frames),
                                         get_components=lambda: self.done.append("read") or self.fail("read"))

        host = object.__new__(comfy.ComfyHost)
        host._lock, host._video = mock.MagicMock(), None
        host._on_queue = lambda work, stopped: work()
        host._let_go_of_seconds = lambda: self.done.append("let go")
        host._video_models = lambda *_: self.done.append("loaded") or self.fail("loaded")
        names = ("comfy", "comfy.model_management", "comfy.samplers", "comfy.utils", "nodes", "comfy_api", "comfy_api.latest", "comfy_extras")
        stubs = {name: mock.MagicMock() for name in names}
        stubs["comfy_api.latest"].InputImpl.VideoFromFile = film
        patch = mock.patch.dict(sys.modules, stubs)
        patch.start()
        self.addCleanup(patch.stop)
        return host

    def refused(self, need, make):
        with self.assertRaisesRegex(RuntimeError, "^This video needs about %d GB of memory from Windows, the page file included, and 20 GB are left" % need):
            make()
        self.assertEqual(self.done, [])

    def test_a_long_film_to_enlarge_is_refused_before_it_is_read(self):
        """[VIDEO-062] 30 s of 1344 x 768 enlarged twice: 36 GB of frames, three times over."""
        host, self.room = self.long_film((1344, 768), 720), 20 * GB
        self.refused(100, lambda: host.upscale_video({"model": "seedvr2.safetensors", "width": 2688, "height": 1536}, "in.mp4", "x.mp4", lambda: False))

    def test_a_long_film_to_smooth_is_refused_before_it_is_read(self):
        """[VIDEO-063]"""
        host, self.room = self.long_film((1920, 1080), 700), 20 * GB
        self.refused(49, lambda: host.smooth_video({"model": "rife.safetensors", "times": 2}, "in.mp4", "x.mp4", lambda: False))

    def test_of_a_long_film_of_motion_only_what_is_followed_is_read(self):
        """[VIDEO-064] A minute at 1920 x 1080 filled the memory for a film of 5 seconds."""
        host = self.long_film((1920, 1080), 1440)
        film = {"family": "wan_animate2", "model": "wan", "width": 832, "height": 480, "frames": 121, "fps": 24, "prompt": ""}
        make = lambda: host.make_video(film, None, None, "x.mp4", lambda: False, motion="motion.mp4")  # noqa: E731
        self.room = 4 * GB
        self.assertRaisesRegex(RuntimeError, "^This video needs about 5 GB", make)
        self.assertEqual(self.done, [])
        self.room = 20 * GB  # there is enough for those: it goes on to its model
        self.assertRaisesRegex(AssertionError, "loaded", make)
        for path, duration in self.asked:
            self.assertEqual(path, "motion.mp4")
            self.assertAlmostEqual(duration, 121 / 24.0 + 1)

    def test_a_full_card_is_said_in_plain_words_when_a_film_is_enlarged_or_smoothed(self):
        """[VIDEO-065]"""
        host = self.long_film((64, 64), 9)
        for name in ("_upscaled_video", "_smoothed_video"):
            setattr(host, name, mock.Mock(side_effect=RuntimeError("CUDA out of memory. Tried to allocate 2 GiB")))
        for make in (host.upscale_video, host.smooth_video):
            with self.assertRaisesRegex(RuntimeError, "^The graphics card ran out of memory"):
                make({}, "in.mp4", "x.mp4", lambda: False)


class EveryPassTest(unittest.TestCase):
    """[VIDEO-060] MiniMax H3 failed at 26 GB ("CUDA error: unknown error"): only LTX-2.5 was watched."""

    def test_the_core_is_told_in_whatever_the_host_makes(self):
        import torch  # noqa: F401 - before sys.modules is changed

        core = types.ModuleType("comfy")
        for name in ("memory_management", "model_management", "system_memory"):
            setattr(core, name, types.ModuleType("comfy." + name))
        core.memory_management.aimdo_enabled = False
        core.model_management.interrupt_current_processing = lambda on: None
        core.model_management.cleanup_models_gc = lambda: None
        freed = []
        core.model_management.free_pins = freed.append
        theirs = core.system_memory.virtual_memory_available = lambda: 40 * GB
        told = lambda: core.system_memory.virtual_memory_available() // GB  # noqa: E731

        def broken():
            raise ValueError(told())

        host = object.__new__(comfy.ComfyHost)
        host._turn = threading.RLock()
        modules = {"comfy": core, **{"comfy." + name: getattr(core, name) for name in ("memory_management", "model_management", "system_memory")}}
        with mock.patch.dict(sys.modules, modules), mock.patch.object(commit, "card_free", lambda: 6 * GB):
            for room, seen, back in ((60, 40, []), (26, 16, []), (3, 0, [5 * GB]), (None, 40, [])):
                with mock.patch.object(commit, "left", lambda: None if room is None else room * GB):
                    del freed[:]
                    self.assertEqual(host._here(told, lambda: False), seen)
                    self.assertEqual(freed, back)
                    with self.assertRaisesRegex(ValueError, "^%d$" % seen):
                        host._here(broken, lambda: False)
                    self.assertIs(core.system_memory.virtual_memory_available, theirs)


class ThisComputerTest(unittest.TestCase):
    def test_windows_is_asked(self):
        left = commit.left()
        self.assertTrue(left > 0 if os.name == "nt" else left is None)
        self.assertGreater(commit.held(), 0)


if __name__ == "__main__":
    unittest.main()
