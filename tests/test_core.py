"""Tests of the core with the fake host: plain Python, no host program needed.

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

from PIL import Image  # noqa: E402

from nyxxworks.host import FakeHost, Host  # noqa: E402
from nyxxworks.jobs import Queue  # noqa: E402
from nyxxworks.library import Library  # noqa: E402
from nyxxworks.web import Works  # noqa: E402


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return False


class Temp(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxxworks-test-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)


class LibraryTest(Temp):
    def picture(self, library, seed=1, sheet="s1"):
        return library.add(Image.new("RGB", (640, 896), (10, 20, 30)), {"prompt": "a cat", "negative": "dog", "seed": seed,
                                                                         "steps": 20, "cfg": 5.0, "sampler": "Euler a"}, sheet)

    def test_a_picture_is_kept_with_its_parameters(self):
        library = Library(self.folder)
        record = self.picture(library, seed=7)
        full, thumb = library.path(record["id"]), library.path(record["id"], thumb=True)
        self.assertTrue(os.path.isfile(full) and os.path.isfile(thumb))
        with Image.open(full) as opened:
            text = opened.info["parameters"]
        self.assertTrue(text.startswith("a cat\nNegative prompt: dog\n"))
        self.assertIn("Seed: 7", text)
        self.assertIn("Size: 640x896", text)
        with Image.open(thumb) as opened:
            self.assertLessEqual(max(opened.size), 448)

    def test_the_hosts_own_description_wins(self):
        library = Library(self.folder)
        record = library.add(Image.new("RGB", (64, 64)), {"prompt": "x"}, "s", infotext="from the host")
        with Image.open(library.path(record["id"])) as opened:
            self.assertEqual(opened.info["parameters"], "from the host")

    def test_marks_survive_a_restart(self):
        library = Library(self.folder)
        first, second = self.picture(library, 1), self.picture(library, 2)
        library.mark(first["id"], {"picked": True})
        library.mark(second["id"], {"rejected": True})
        again = Library(self.folder)
        self.assertEqual([record["id"] for record in again.tray()], [first["id"]])
        self.assertTrue(again.get(second["id"])["rejected"])

    def test_picked_and_rejected_exclude_each_other(self):
        library = Library(self.folder)
        record = self.picture(library)
        library.mark(record["id"], {"picked": True})
        after = library.mark(record["id"], {"rejected": True})
        self.assertEqual((after["picked"], after["rejected"]), (False, True))
        after = library.mark(record["id"], {"picked": True})
        self.assertEqual((after["picked"], after["rejected"]), (True, False))

    def test_marks_of_the_wrong_kind_are_ignored(self):
        library = Library(self.folder)
        record = self.picture(library)
        after = library.mark(record["id"], {"picked": "yes", "station": "nowhere", "id": "other", "width": 1})
        self.assertEqual((after["picked"], after["station"], after["id"], after["width"]), (False, "pick", record["id"], 640))

    def test_an_unknown_id_gives_no_path(self):
        library = Library(self.folder)
        self.picture(library)
        for bad in ("", "nope", "../index", "..\\..\\x", "a/b"):
            self.assertIsNone(library.path(bad))
            self.assertIsNone(library.mark(bad, {"picked": True}))

    def test_a_record_without_its_file_is_dropped_on_loading(self):
        library = Library(self.folder)
        kept, lost = self.picture(library, 1), self.picture(library, 2)
        os.remove(library.path(lost["id"]))
        again = Library(self.folder)
        self.assertIsNotNone(again.get(kept["id"]))
        self.assertIsNone(again.get(lost["id"]))

    def test_sheets_are_newest_first_with_pictures_in_order(self):
        library = Library(self.folder)
        a1 = self.picture(library, 1, "a")
        time.sleep(0.01)
        b1 = self.picture(library, 1, "b")
        a2 = self.picture(library, 2, "a")
        sheets = library.sheets()
        self.assertEqual([sheet["id"] for sheet in sheets], ["b", "a"])
        self.assertEqual([p["id"] for p in sheets[1]["pictures"]], [a1["id"], a2["id"]])
        self.assertEqual(sheets[0]["pictures"][0]["id"], b1["id"])


class QueueTest(unittest.TestCase):
    def test_jobs_run_one_at_a_time_in_order(self):
        order, running, most = [], [0], [0]
        lock = threading.Lock()

        def run(job):
            with lock:
                running[0] += 1
                most[0] = max(most[0], running[0])
            time.sleep(0.05)
            order.append(job.request["n"])
            job.done = job.total
            with lock:
                running[0] -= 1

        queue = Queue(run)
        for n in range(4):
            queue.submit("sheet", {"n": n}, 1)
        self.assertTrue(wait_for(lambda: not queue.busy()))
        self.assertEqual(order, [0, 1, 2, 3])
        self.assertEqual(most[0], 1)
        self.assertEqual([job["state"] for job in queue.state()], ["done"] * 4)

    def test_a_waiting_job_is_cancelled_without_running(self):
        gate, ran = threading.Event(), []

        def run(job):
            ran.append(job.request["n"])
            gate.wait(5)
            job.done = job.total

        queue = Queue(run)
        queue.submit("sheet", {"n": 0}, 1)
        second = queue.submit("sheet", {"n": 1}, 1)
        self.assertTrue(wait_for(lambda: ran == [0]))
        self.assertEqual(queue.cancel(second["id"])["state"], "cancelled")
        gate.set()
        self.assertTrue(wait_for(lambda: not queue.busy()))
        self.assertEqual(ran, [0])
        self.assertIsNone(queue.cancel("no such job"))

    def test_a_failed_job_does_not_stop_the_queue(self):
        def run(job):
            if job.request["n"] == 0:
                raise ValueError("boom")
            job.done = job.total

        queue = Queue(run)
        stderr, sys.stderr = sys.stderr, open(os.devnull, "w")  # the traceback of the failure is expected
        try:
            queue.submit("sheet", {"n": 0}, 1)
            queue.submit("sheet", {"n": 1}, 1)
            self.assertTrue(wait_for(lambda: not queue.busy()))
        finally:
            sys.stderr.close()
            sys.stderr = stderr
        states = queue.state()
        self.assertEqual([job["state"] for job in states], ["failed", "done"])
        self.assertEqual(states[0]["error"], "ValueError: boom")


class WorksTest(Temp):
    def test_a_request_is_made_usable(self):
        works = Works(FakeHost(), self.folder)
        request = works.clean({"prompt": 5, "width": 901, "height": 99999, "steps": "many", "cfg": True, "count": 0,
                               "sampler": "No such", "scheduler": "Karras", "seed": -7, "extra": 1})
        self.assertEqual(request["prompt"], "")
        self.assertEqual((request["width"], request["height"]), (904, 2048))
        self.assertEqual((request["steps"], request["cfg"], request["count"]), (25, 5.0, 1))
        self.assertEqual((request["sampler"], request["scheduler"], request["seed"]), ("Euler a", "Karras", -1))
        self.assertNotIn("extra", request)

    def test_an_empty_prompt_is_refused(self):
        works = Works(FakeHost(), self.folder)
        status, body = works.answer_sheet({"request": {"prompt": "   "}})
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_a_sheet_is_made_kept_and_remembered(self):
        works = Works(FakeHost(), self.folder)
        status, body = works.answer_sheet({"request": {"prompt": "a cat", "count": 3, "seed": 40, "width": 256, "height": 320}})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][0]
        self.assertEqual((job["state"], job["done"], job["progress"]), ("done", 3, 1.0))
        sheets = works.answer_library()[1]["sheets"]
        self.assertEqual(len(sheets), 1)
        self.assertEqual(sheets[0]["id"], body["sheet"])
        self.assertEqual([p["params"]["seed"] for p in sheets[0]["pictures"]], [40, 41, 42])
        self.assertEqual([p["id"] for p in sheets[0]["pictures"]], job["pictures"])
        picture = sheets[0]["pictures"][0]
        self.assertEqual(works.image_file(picture["id"], "full")[1], "image/png")
        self.assertEqual(works.image_file(picture["id"], "thumb")[1], "image/jpeg")
        self.assertIsNone(works.image_file("nope", "full"))
        status, marked = works.answer_mark({"id": picture["id"], "picked": True})
        self.assertEqual((status, [p["id"] for p in marked["tray"]]), (200, [picture["id"]]))
        # Another NyxxWorks on the same folder: the sheet, the pick and the settings are there.
        again = Works(FakeHost(), self.folder)
        self.assertEqual([p["id"] for p in again.answer_library()[1]["tray"]], [picture["id"]])
        settings = again.answer_options()[1]["settings"]
        self.assertEqual((settings["prompt"], settings["count"], settings["seed"]), ("a cat", 3, 40))

    def test_a_seed_of_minus_one_is_settled_but_not_remembered(self):
        works = Works(FakeHost(), self.folder)
        works.answer_sheet({"request": {"prompt": "x", "count": 2, "width": 256, "height": 256}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        seeds = [p["params"]["seed"] for p in works.answer_library()[1]["sheets"][0]["pictures"]]
        self.assertTrue(seeds[0] >= 0 and seeds[1] == seeds[0] + 1)
        self.assertEqual(works.settings()["seed"], -1)

    def test_a_running_sheet_stops_after_the_picture_being_made(self):
        host = FakeHost(delay=0.15)
        works = Works(host, self.folder)
        _, body = works.answer_sheet({"request": {"prompt": "x", "count": 20, "width": 256, "height": 256}})
        self.assertTrue(wait_for(lambda: works.answer_jobs()[1]["jobs"][0]["done"] >= 2))
        status, _ = works.answer_cancel({"job": body["job"]["id"]})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][0]
        self.assertEqual(job["state"], "cancelled")
        self.assertTrue(2 <= job["done"] < 20)
        self.assertEqual(len(works.answer_library()[1]["sheets"][0]["pictures"]), job["done"])
        self.assertEqual(works.answer_cancel({"job": "nope"})[0], 404)

    def test_a_host_that_fails_is_reported(self):
        class Broken(Host):
            def generate(self, request, count, on_image, stopped):
                raise RuntimeError("no model")

        works = Works(Broken(), self.folder)
        stderr, sys.stderr = sys.stderr, open(os.devnull, "w")
        try:
            works.answer_sheet({"request": {"prompt": "x"}})
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
        finally:
            sys.stderr.close()
            sys.stderr = stderr
        job = works.answer_jobs()[1]["jobs"][0]
        self.assertEqual((job["state"], job["error"]), ("failed", "RuntimeError: no model"))


if __name__ == "__main__":
    unittest.main()
