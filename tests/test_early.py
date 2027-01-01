"""A sheet shown at half of its steps and carried on afterwards, with the fake host: plain
Python, no host program needed.

    python -m unittest discover tests
"""
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import ImageChops  # noqa: E402

from nyxdiffusion.comfy import EARLY_SAMPLERS, early_step  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion import stages  # noqa: E402
from nyxdiffusion.jobs import Job  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

SHEET = {"prompt": "a cat", "count": 3, "seed": 40, "width": 256, "height": 320}


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return False


class Held(FakeHost):
    """The fake host, its carrying on held until let go."""

    def __init__(self):
        FakeHost.__init__(self)
        self.free = threading.Event()

    def go_on(self, params, state, stopped):
        self.free.wait(10)
        return FakeHost.go_on(self, params, state, stopped)


class Cannot(FakeHost):
    def can_stop_early(self):
        return False


class EarlyTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-test-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def pictures(self, works):
        return works.answer_library()[1]["sheets"][0]["pictures"]

    def same(self, first, second):
        return ImageChops.difference(first.convert("RGB"), second.convert("RGB")).getbbox() is None

    def test_an_early_sheet_is_shown_then_carried_on_in_the_background(self):
        host = Held()
        works = Works(host, self.folder)
        status, body = works.answer_sheet({"request": SHEET, "early": True})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: any(job["kind"] == "go_on" for job in works.answer_jobs()[1]["jobs"])))
        shown = self.pictures(works)
        self.assertEqual([picture.get("early") for picture in shown], [True, True, True])
        self.assertNotIn("early", shown[0]["params"])
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "images", shown[0]["id"] + ".early")))
        # Not kept by the browser while it is half-way.
        self.assertEqual(works.image_file(shown[0]["id"], "thumb")[2], "no-store")
        half = works.library.open(shown[0]["id"])
        host.free.set()
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        whole = self.pictures(works)
        self.assertEqual([picture.get("early") for picture in whole], [None, None, None])
        self.assertEqual([state["seed"] for state in host.went_on], [40, 41, 42])
        self.assertFalse(os.path.isfile(os.path.join(self.folder, "images", shown[0]["id"] + ".early")))
        self.assertEqual(len(works.image_file(shown[0]["id"], "thumb")), 2)
        # The whole picture is the one a sheet made in one go gives.
        plain = Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-test-", dir=self.folder))
        plain.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not plain.queue.busy()))
        made = self.pictures(plain)
        for one, other in zip(whole, made):
            self.assertTrue(self.same(works.library.open(one["id"]), plain.library.open(other["id"])))
        self.assertFalse(self.same(half, works.library.open(shown[0]["id"])))

    def test_a_finish_carries_its_picture_on_first(self):
        host = FakeHost()
        works = Works(host, self.folder)
        works._go_on_later = lambda ids: None  # nothing in the background: the finish does it
        works.answer_sheet({"request": SHEET, "early": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        second = self.pictures(works)[1]
        self.assertTrue(second.get("early"))
        status, _ = works.answer_finish({"ids": [second["id"]], "how": {"scale": 1.5, "detail": False}})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([state["seed"] for state in host.went_on], [41])
        self.assertEqual([picture.get("early") for picture in self.pictures(works)], [True, None, True])
        self.assertTrue(self.same(works.library.open(second["id"]), host.draw(41, 256, 320)))

    def test_picked_pictures_are_carried_on_first(self):
        host = FakeHost()
        works = Works(host, self.folder)
        works._go_on_later = lambda ids: None
        works.answer_sheet({"request": SHEET, "early": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        ids = [picture["id"] for picture in self.pictures(works)]
        works.answer_mark({"id": ids[2], "picked": True})
        job = Job("go_on", {"ids": ids}, len(ids))
        works._run_go_on(job)
        self.assertEqual([state["seed"] for state in host.went_on], [42, 40, 41])
        self.assertEqual(job.done, 3)

    def test_pictures_left_half_way_are_carried_on_at_the_next_start(self):
        works = Works(FakeHost(), self.folder)
        works._go_on_later = lambda ids: None
        works.answer_sheet({"request": SHEET, "early": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(len(works.library.early()), 3)
        again = Works(FakeHost(), self.folder)
        self.assertTrue(wait_for(lambda: not again.queue.busy()))
        self.assertEqual(again.library.early(), [])

    def test_a_picture_whose_state_is_lost_stays_as_it_looked(self):
        host = FakeHost()
        works = Works(host, self.folder)
        works._go_on_later = lambda ids: None
        works.answer_sheet({"request": SHEET, "early": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        first = self.pictures(works)[0]
        os.remove(os.path.join(self.folder, "images", first["id"] + ".early"))
        self.assertTrue(works._carry_on(first["id"], lambda: False))
        self.assertIsNone(works.library.get(first["id"]).get("early"))
        self.assertFalse(hasattr(host, "went_on"))

    def test_a_host_that_cannot_makes_the_sheet_whole(self):
        works = Works(Cannot(), self.folder)
        self.assertEqual(works.answer_options()[1]["early"], [])
        works.answer_sheet({"request": SHEET, "early": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([picture.get("early") for picture in self.pictures(works)], [None, None, None])
        self.assertEqual([job["kind"] for job in works.answer_jobs()[1]["jobs"]], ["sheet"])

    def test_without_asking_a_sheet_is_whole(self):
        works = Works(FakeHost(), self.folder)
        self.assertEqual(works.answer_options()[1]["early"], FakeHost().samplers())
        works.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([picture.get("early") for picture in self.pictures(works)], [None, None, None])


class PrepareTest(unittest.TestCase):
    """The finish of a sheet's pictures got ready while they are looked at."""

    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-test-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def host(self):
        host = FakeHost()
        host.preparing = True
        return host

    def test_after_a_sheet_its_pictures_are_got_ready_the_way_the_last_were_finished(self):
        host = self.host()
        works = Works(host, self.folder)
        works.answer_finish_settings({"how": {"scale": 1.75}})
        works.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(host.prepared, [(40, 1.75), (41, 1.75), (42, 1.75)])
        kinds = [job["kind"] for job in works.answer_jobs()[1]["jobs"]]
        self.assertEqual(kinds, ["sheet", "prepare"])

    def test_half_way_pictures_are_got_ready_once_whole_and_the_picked_first(self):
        host = self.host()
        works = Works(host, self.folder)
        works._go_on_later = lambda ids: None
        works.answer_sheet({"request": SHEET, "early": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertFalse(hasattr(host, "prepared"))  # none was whole
        ids = [picture["id"] for picture in works.answer_library()[1]["sheets"][0]["pictures"]]
        works.answer_mark({"id": ids[1], "picked": True})
        works._run_go_on(Job("go_on", {"ids": ids}, 3))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([seed for seed, _ in host.prepared], [41, 40, 42])

    def test_what_is_asked_for_does_not_wait_for_the_picture_being_got_ready(self):
        """[GEN-253] The enlarging ahead gave way between two pictures alone: a slow upscaler, with no room on the card
        beside a TensorRT engine, held a batch for two and a half minutes."""
        begun, at, ready = threading.Event(), [], []

        class Slow(FakeHost):
            preparing = True

            def prepare_finish(self, image, params, how):
                first = not begun.is_set()
                begun.set()
                with stages.doing("enlarge"):
                    for tile in range(150 if first else 2):  # 15 s, but for a batch asked for meanwhile
                        time.sleep(0.1)
                        stages.counted(tile + 1, 150)
                ready.append(params["seed"])
                return True

        works = Works(Slow(), self.folder)
        works.answer_sheet({"request": SHEET})
        self.assertTrue(begun.wait(20))
        asked = time.time()
        job = works.answer_sheet({"request": dict(SHEET, seed=90, count=1)})[1]["job"]["id"]
        self.assertTrue(wait_for(lambda: works.queue.get(job).state == "done"))
        at.append(time.time())
        self.assertLess(at[0] - asked, 6)
        # What was left is done after it, once each, the one broken off too, and nothing counts as failed.
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(sorted(ready), [40, 41, 42, 90])
        self.assertEqual([(one["state"], one["done"]) for one in works.answer_jobs()[1]["jobs"] if one["kind"] == "prepare"], [("done", 3), ("done", 1)])


class StepTest(unittest.TestCase):
    def test_a_sheet_stops_at_about_half_of_its_steps(self):
        self.assertEqual([early_step(steps) for steps in (25, 20, 10, 3, 2, 1)], [13, 10, 5, 2, 1, 1])

    def test_samplers_with_nothing_carried_between_steps_and_dpm_plus_plus(self):
        for name in ("euler_ancestral", "heun", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_2m_sde_gpu", "dpmpp_3m_sde", "dpmpp_sde",
                     "dpmpp_2s_ancestral"):
            self.assertIn(name, EARLY_SAMPLERS)
        # The CFG++ ones of DPM++ keep a guess the model's answer does not give back; the others
        # call the model where the schedule has no step.
        for name in ("dpmpp_2m_cfg_pp", "dpmpp_2s_ancestral_cfg_pp", "uni_pc", "lcm", "dpm_adaptive"):
            self.assertNotIn(name, EARLY_SAMPLERS)


if __name__ == "__main__":
    unittest.main()
