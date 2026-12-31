"""What a job at work says it is doing (nyxdiffusion/stages.py), and that a job's description carries it."""
import os
import sys
import threading
import time
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import stages  # noqa: E402
from nyxdiffusion.jobs import Job, Queue  # noqa: E402


class StagesTest(unittest.TestCase):
    """[GEN-162] The watched folder stood at 0 % while the model was loaded and the picture enlarged."""

    def test_one_inside_another_gives_way_to_it_with_its_share(self):
        with stages.job(), stages.doing("hires"):
            stages.counted(1, 4)
            with stages.doing("load"):
                self.assertEqual(stages.now(), ("load", None))
            self.assertEqual(stages.now(), ("hires", 0.25))
            stages.counted(0, 4)  # the next pass: nothing of it is counted yet
            self.assertEqual(stages.now(), ("hires", None))
        self.assertEqual(stages.now(), ("", None))

    def test_one_that_fails_does_not_stay(self):
        with stages.job():
            with self.assertRaises(RuntimeError), stages.doing("load"):
                raise RuntimeError("no memory")
            self.assertEqual(stages.now(), ("", None))

    def test_a_job_let_first_leaves_the_stage_of_the_one_that_waits(self):
        with stages.job(), stages.doing("detail"):
            with stages.job():
                self.assertEqual(stages.now(), ("", None))
            self.assertEqual(stages.now(), ("detail", None))

    def test_what_another_thread_loads_is_not_the_jobs(self):
        with stages.job(), stages.doing("hires"):
            def other():
                with stages.doing("load"):
                    stages.counted(1, 2)
                    seen.append(stages.now())
            seen = []
            thread = threading.Thread(target=other)
            thread.start()
            thread.join()
            self.assertEqual(seen, [("hires", None)])

    def test_the_loaders_of_the_core_say_so_once_wrapped_and_only_once(self):
        seen = []
        core = types.ModuleType("comfy.utils")
        core.load_torch_file = lambda path: seen.append((path, stages.now()[0]))
        with mock.patch.object(stages, "LOADERS", (("comfy.utils", "load_torch_file"), ("comfy.utils", "not_there"), ("no.such.module", "x"))), \
                mock.patch.dict(sys.modules, {"comfy": types.ModuleType("comfy"), "comfy.utils": core}):
            stages.watch_loaders()
            wrapped = core.load_torch_file
            stages.watch_loaders()
            self.assertIs(core.load_torch_file, wrapped)
            with stages.job():
                core.load_torch_file("a.safetensors")
        self.assertEqual(seen, [("a.safetensors", "load")])

    def test_tiles_are_counted(self):
        with stages.job(), stages.doing("enlarge"):
            bar = stages.Bar(4)
            bar.update(1)
            bar.update(1)
            self.assertEqual(stages.now(), ("enlarge", 0.5))

    def test_the_running_job_says_it_and_no_other(self):
        begun, go = threading.Event(), threading.Event()

        def run(job):
            with stages.job(), stages.doing("enlarge"):
                stages.counted(1, 3)
                begun.set()
                go.wait(10)
            job.done += 1

        queue = Queue(run, stage=stages.now)
        queue.submit("finish", {}, 1)
        queue.submit("finish", {}, 1)
        self.assertTrue(begun.wait(10))
        said = [(one["state"], one.get("stage"), one.get("share")) for one in queue.state()]
        go.set()
        while queue.busy():  # the next test has the stages to itself
            time.sleep(0.01)
        self.assertEqual(said, [("running", "enlarge", 0.3333), ("waiting", None, None)])
        self.assertNotIn("stage", Job("finish", {}, 1).describe())


if __name__ == "__main__":
    unittest.main()
