"""Tests of the core with the fake host: plain Python, no host program needed.

    python -m unittest discover tests
"""
import errno
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, PngImagePlugin  # noqa: E402

from nyxdiffusion.host import FakeHost, Host  # noqa: E402
from nyxdiffusion.jobs import Queue  # noqa: E402
from nyxdiffusion import library as library_module  # noqa: E402
from nyxdiffusion.library import Library, clean_strokes, describe, read_parameters, stroke_mask  # noqa: E402
from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402
from nyxdiffusion import detail as _detail
from keeping import keeps_the_newest  # noqa: E402
from waiting import wait_for  # noqa: E402

# The steps of detailing as they are when nothing was set by hand.
STEPS = _detail.clean_steps(None)
# A way of finishing given with its values (a recipe, a call without the page): every value counts as set by hand.
# The pose reference is not kept in finishing, nor is the finish tiled, unless asked for.
BY_HAND = {"hires_steps": 0, "own": ["upscaler", "scale", "denoise"], "pose": False, "tiles": False, "enlarge_only": False}


class Temp(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-test-")
        keeps_the_newest(self.folder)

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

    def small(self, library, sheet, seed=1):
        return library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat", "seed": seed}, sheet)

    def test_the_batches_of_a_watched_folder_are_neither_shown_nor_counted(self):
        library = Library(self.folder)
        mine = self.small(library, "mine")
        for number in range(library_module.KEEP_SHEETS + 2):
            library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat", "watched": True}, "w%d" % number)
        self.assertEqual([sheet["id"] for sheet in library.sheets()], ["mine"])
        self.assertIsNotNone(library.get(mine["id"]))
        self.assertFalse([record for record in library.records() if record.get("gone")])

    def test_the_drafts_of_sheets_no_longer_shown_are_thrown_away(self):
        library = Library(self.folder)
        dropped, picked, finished = self.small(library, "s0", 1), self.small(library, "s0", 2), self.small(library, "s0", 3)
        library.mark(picked["id"], {"picked": True})
        library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat"}, "s0", parent=finished["id"], kind="final")
        for number in range(1, library_module.KEEP_SHEETS + 1):
            self.small(library, "s%d" % number)
        # The oldest sheet is off the page now: its plain draft is gone, files and all.
        self.assertEqual(len(library.sheets()), library_module.KEEP_SHEETS)
        self.assertNotIn("s0", [sheet["id"] for sheet in library.sheets()])
        self.assertIsNone(library.get(dropped["id"]))
        self.assertIsNone(library.path(dropped["id"]))
        self.assertIsNone(library.mark(dropped["id"], {"picked": True}))
        self.assertFalse(os.path.exists(os.path.join(self.folder, "images", dropped["id"] + ".png")))
        self.assertFalse(os.path.exists(os.path.join(self.folder, "images", dropped["id"] + "-thumb.jpg")))
        # What was picked, and what something was finished from, stays whole.
        for kept in (picked, finished):
            self.assertTrue(os.path.isfile(library.path(kept["id"])))
        self.assertEqual([record["id"] for record in library.tray()], [picked["id"]])
        # Statistics still counts the thrown-away draft, also after a restart.
        again = Library(self.folder)
        gone = [record for record in again.records() if record["id"] == dropped["id"]]
        self.assertEqual(len(gone), 1)
        self.assertTrue(gone[0]["gone"])
        self.assertIsNone(again.get(dropped["id"]))

    def test_the_pinned_sheet_stays_whole_and_shown_however_old_it_is(self):
        library = Library(self.folder)
        pinned = self.small(library, "s0")
        self.small(library, "s1")
        with open(os.path.join(self.folder, "storage.json"), "w", encoding="utf-8") as file:
            json.dump({"batches": library_module.KEEP_SHEETS, "pinned": "s0"}, file)
        for number in range(2, library_module.KEEP_SHEETS + 3):
            self.small(library, "s%d" % number)
        self.assertIsNotNone(library.get(pinned["id"]))
        sheets = library.sheets()
        # The newest ones as ever, and the pinned one after them; nothing of it is to be deleted.
        self.assertEqual(len(sheets), library_module.KEEP_SHEETS + 1)
        self.assertEqual((sheets[-1]["id"], sheets[-1]["deletable"], sheets[-1]["deletes"]), ("s0", 0, []))
        self.assertNotIn("s1", [sheet["id"] for sheet in sheets])
        self.assertEqual(sheets[-2]["deletable"], 1)
        # Unpinned, it goes as any other of its age.
        with open(os.path.join(self.folder, "storage.json"), "w", encoding="utf-8") as file:
            json.dump({"batches": library_module.KEEP_SHEETS}, file)
        again = Library(self.folder)
        self.assertIsNone(again.get(pinned["id"]))
        # A pin that is no name of a sheet holds nothing and breaks nothing.
        for odd in (None, 5, ["s2"], "nope"):
            with open(os.path.join(self.folder, "storage.json"), "w", encoding="utf-8") as file:
                json.dump({"batches": library_module.KEEP_SHEETS, "pinned": odd}, file)
            self.assertEqual(len(Library(self.folder).sheets()), library_module.KEEP_SHEETS)

    def test_the_newest_sheets_are_never_thrown_away(self):
        library = Library(self.folder)
        made = [self.small(library, "s%d" % number) for number in range(library_module.KEEP_SHEETS)]
        again = Library(self.folder)
        self.assertTrue(all(again.get(record["id"]) for record in made))
        self.assertEqual(len(again.sheets()), library_module.KEEP_SHEETS)

    def test_opening_the_library_throws_away_what_is_not_shown(self):
        library = Library(self.folder)
        old, new = self.small(library, "old"), self.small(library, "new")
        kept = library_module.KEEP_SHEETS
        library_module.KEEP_SHEETS = 1
        keeps_the_newest(self.folder, 1)
        try:
            again = Library(self.folder)
        finally:
            library_module.KEEP_SHEETS = kept
        self.assertIsNone(again.get(old["id"]))
        self.assertIsNotNone(again.get(new["id"]))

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


class ReachTest(unittest.TestCase):
    def tried(self, *errors):
        """How many times the server is asked when the first asks end with these errors, and the answer."""
        from nyxdiffusion import jobs

        asked = []

        class Opener(object):
            def open(self, request, timeout):
                asked.append(request)
                if len(asked) <= len(errors):
                    raise urllib.error.URLError(errors[len(asked) - 1])
                return io.BytesIO(b'{"jobs": []}')

        with mock.patch.object(jobs, "_OPENER", Opener()):
            try:
                return jobs.ServerQueue("http://127.0.0.1:1", "", None).state(), len(asked)
            except urllib.error.URLError as error:
                return error.reason, len(asked)

    def test_a_connection_not_made_in_its_time_is_tried_again(self):
        """[ENG-001] On a busy machine one connection to the app's server that timed out failed a whole batch."""
        late = OSError(errno.ETIMEDOUT, "no answer in time")
        self.assertEqual(self.tried(late), ([], 2))
        self.assertEqual(self.tried(late, late, late), (late, 3))
        gone = ConnectionRefusedError(errno.ECONNREFUSED, "nobody there")
        self.assertEqual(self.tried(gone), (gone, 1))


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
            gate.wait(60)
            job.done = job.total

        queue = Queue(run)
        queue.submit("sheet", {"n": 0}, 1)
        second = queue.submit("sheet", {"n": 1}, 1)
        queue.submit("sheet", {"n": 2}, 1)
        self.assertTrue(wait_for(lambda: ran == [0]))
        self.assertEqual(queue.cancel(second["id"])["state"], "cancelled")
        gate.set()
        self.assertTrue(wait_for(lambda: not queue.busy()))
        self.assertEqual(ran, [0, 2], "that one alone, the others go on")
        self.assertEqual([job["state"] for job in queue.state()], ["done", "cancelled", "done"])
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

    def test_an_error_with_a_sentence_for_a_person_is_that_sentence(self):
        """[GEN-007] With "RuntimeError: " before it the page knew no translation of it."""
        from nyxdiffusion.jobs import worded

        class OutOfMemoryError(RuntimeError):
            pass

        self.assertEqual(worded(RuntimeError("No such model.")), "No such model.")
        self.assertEqual(worded(RuntimeError()), "RuntimeError: ")
        self.assertEqual(worded(KeyError("model")), "KeyError: 'model'")
        self.assertEqual(worded(OverflowError("full")), "OverflowError: full")

    def test_a_full_graphics_card_is_said_with_what_to_do(self):
        """[GEN-257] "OutOfMemoryError: CUDA out of memory. Tried to allocate…" was all that a batch of pictures said."""
        from nyxdiffusion.jobs import Queue, worded

        class OutOfMemoryError(RuntimeError):
            pass

        size = "The graphics card ran out of memory. Try a smaller size, a smaller batch size or a lighter model."
        tiles = "The graphics card ran out of memory. Turn on Tiled Hires fix, or choose a smaller Upscale by."
        rest = "The graphics card ran out of memory. Close other programs that use it, or choose a lighter model."
        raw = "CUDA out of memory. Tried to allocate 2.00 GiB. GPU 0 has a total capacity of 15.92 GiB"
        for error in (OutOfMemoryError(raw), OutOfMemoryError("Allocation on device 0 would exceed allowed memory."), RuntimeError(raw), RuntimeError("CUDA error: out of memory")):
            self.assertEqual([worded(error, kind) for kind in ("sheet", "go_on", "finish", "repaint", "")], [size, size, tiles, rest, rest], str(error))
        # The sentences said elsewhere stay as they are, and so does the computer's own memory.
        for other in ("The graphics card ran out of memory. Try a smaller resolution or a shorter video.",
                      "The speech engine stopped unexpectedly, perhaps out of memory. See the engine's log for details."):
            self.assertEqual(worded(RuntimeError(other), "sheet"), other)
        self.assertEqual(worded(MemoryError("Unable to allocate 2 GiB"), "sheet"), "MemoryError: Unable to allocate 2 GiB")

        def run(job):
            raise OutOfMemoryError(raw)

        queue = Queue(run)
        queue.submit("finish", {}, 1)
        deadline = time.time() + 60
        while queue.state()[0]["state"] != "failed" and time.time() < deadline:
            time.sleep(0.01)
        self.assertEqual(queue.state()[0]["error"], tiles)

    def test_a_damaged_model_file_is_named_and_what_to_do_is_said(self):
        """[GEN-011] The engine's own words were shown: a header too large, a whole path, a ckpt or pt."""
        from nyxdiffusion.jobs import worded

        said = "The file “a b.safetensors” is damaged or was not downloaded whole. Download it again."
        for end in ("corrupt or invalid. Make sure this is actually a safetensors file and not a ckpt or pt or other filetype.",
                    "corrupt/incomplete. Check the file size and make sure you have copied/downloaded it correctly."):
            for path in ("D:\\Models\\SDXL\\a b.safetensors", "/home/me/models/a b.safetensors"):
                self.assertEqual(worded(ValueError("Why.\n\nFile path: %s\n\nThe safetensors file is %s" % (path, end))), said)


def aio_call(table, method, path, query=None):
    """(status, JSON) of one request to an aiohttp application made of `table` (web.routes())."""
    import asyncio

    from aiohttp import web as aio
    from aiohttp.test_utils import TestClient, TestServer

    async def run():
        routes = aio.RouteTableDef()
        web.add_aiohttp(routes, table)
        app = aio.Application()
        app.add_routes(routes)
        async with TestClient(TestServer(app)) as client:
            answer = await client.request(method, path, params=query or {})
            return answer.status, await answer.json()

    return asyncio.run(run())


def aio_paths(attach):
    """The paths a tool's register_aiohttp adds."""
    from aiohttp import web as aio

    routes = aio.RouteTableDef()
    attach(routes)
    return set(route.path for route in routes)


class DiskTest(Temp):
    """What the page is told about deleting old drafts and about the data folder."""

    def small(self, works, sheet, seed=1):
        return works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat", "seed": seed}, sheet)

    def test_a_sheet_says_how_many_of_its_drafts_would_go(self):
        works = Works(FakeHost(), self.folder)
        pictures = [self.small(works, "s0", seed) for seed in range(4)]
        self.assertEqual(works.answer_library()[1]["sheets"][0]["deletable"], 4)
        # Picking one lowers the count, and the answer of the pick says so.
        status, body = works.answer_mark({"id": pictures[0]["id"], "picked": True})
        self.assertEqual((status, body["sheets"][0]["deletable"]), (200, 3))
        # So does something made from one.
        works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat"}, "s0", parent=pictures[1]["id"], kind="final")
        self.assertEqual(works.answer_library()[1]["sheets"][0]["deletable"], 2)
        self.assertEqual(works.answer_library()[1]["keep"], library_module.KEEP_SHEETS)
        # The count is exactly what the next sheets delete.
        for number in range(1, library_module.KEEP_SHEETS + 1):
            self.small(works, "s%d" % number)
        self.assertEqual([works.library.get(p["id"]) is None for p in pictures], [False, False, True, True])

    def test_a_pick_of_a_picture_just_deleted_is_not_an_error(self):
        works = Works(FakeHost(), self.folder)
        old = self.small(works, "old")
        for number in range(library_module.KEEP_SHEETS):
            self.small(works, "s%d" % number)
        status, body = works.answer_mark({"id": old["id"], "picked": True})
        self.assertEqual((status, body.get("cleared")), (200, True))
        self.assertNotIn("old", [sheet["id"] for sheet in body["sheets"]])
        # Any other unknown picture stays an error.
        self.assertEqual(works.answer_mark({"id": "nope", "picked": True})[0], 404)

    def test_statistics_says_what_is_on_disk(self):
        works = Works(FakeHost(), self.folder)
        self.small(works, "old")
        for number in range(library_module.KEEP_SHEETS):
            self.small(works, "s%d" % number)
        disk = works.answer_stats({web.CLIENT: "127.0.0.1"})[1]["disk"]
        images = os.path.join(self.folder, "images")
        on_disk = sum(os.path.getsize(os.path.join(images, name)) for name in os.listdir(images))
        self.assertEqual((disk["files"], disk["bytes"], disk["gone"]), (library_module.KEEP_SHEETS, on_disk, 1))
        self.assertEqual((disk["folder"], disk["keep"], disk["inside"]), (os.path.realpath(self.folder), library_module.KEEP_SHEETS, False))

    def test_the_folder_opens_only_for_this_machine(self):
        opened = []
        real = web.open_folder
        web.open_folder = opened.append
        try:
            works = Works(FakeHost(), self.folder)
            for client, allowed in (("127.0.0.1", True), ("::1", True), ("::ffff:127.0.0.1", True),
                                    ("192.168.1.20", False), ("", False), ("not an address", False)):
                self.assertEqual(works.answer_stats({web.CLIENT: client})[1]["disk"]["open"], allowed, client)
                self.assertEqual(works.answer_open_folder({web.CLIENT: client})[0], 200 if allowed else 403, client)
            # Nothing in the request names what is opened: only the data folder ever is.
            works.answer_open_folder({web.CLIENT: "127.0.0.1", "path": "C:\\Windows"})
            self.assertEqual(set(opened), {os.path.realpath(self.folder)})
        finally:
            web.open_folder = real

    def test_the_client_address_comes_from_the_server_not_the_request(self):
        # The test client is on this machine; a request that says it comes from elsewhere is not
        # believed, nor one from elsewhere that says it is here (the server's own address wins).
        # (/stats, which once showed it, is the app's server's now: any route that wants the
        # client's address is given it the same way.)
        table = [("GET", "/echo", "json", web.wants_client(lambda given: (200, {"client": given.get(web.CLIENT)})))]
        status, answer = aio_call(table, "GET", web.PREFIX + "/echo", {web.CLIENT: "192.168.1.20"})
        self.assertEqual((status, answer["client"]), (200, "127.0.0.1"))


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
        # Another NyxDiffusion on the same folder: the sheet, the pick and the settings are there.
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
        self.assertEqual((job["state"], job["error"]), ("failed", "no model"))


class ParametersTest(unittest.TestCase):
    def test_the_hosts_text_is_read(self):
        text = ("a cat, (window:1.2)\nsecond line\nNegative prompt: dog, blurry\nmore negative\n"
                "Steps: 25, Sampler: Euler a, Schedule type: Karras, CFG scale: 5.5, Seed: 501, Size: 896x1152, "
                "Model hash: 73e5270214, Model: nyx_v2.fp16, Lora hashes: \"a: 1, b: 2\", Version: f1.0")
        found = read_parameters(text)
        self.assertEqual(found["prompt"], "a cat, (window:1.2)\nsecond line")
        self.assertEqual(found["negative"], "dog, blurry\nmore negative")
        self.assertEqual((found["steps"], found["sampler"], found["scheduler"], found["cfg"], found["seed"]),
                         (25, "Euler a", "Karras", 5.5, 501))
        self.assertEqual((found["width"], found["height"], found["model"]), (896, 1152, "nyx_v2.fp16"))

    def test_a_text_of_another_form_is_the_prompt(self):
        self.assertEqual(read_parameters("just words\nand more"), {"prompt": "just words\nand more", "negative": ""})
        self.assertEqual(read_parameters(""), {"prompt": "", "negative": ""})

    def test_what_nyxdiffusion_writes_it_reads_back(self):
        params = {"prompt": "a cat", "negative": "dog", "steps": 20, "sampler": "Euler", "scheduler": "Karras", "cfg": 4.5,
                  "seed": 9, "model": "m"}
        found = read_parameters(describe(params, (640, 896)))
        for key, value in params.items():
            self.assertEqual(found[key], value)
        self.assertEqual((found["width"], found["height"]), (640, 896))


class SecondStepTest(Temp):
    def sheet(self, works, count=2, **more):
        request = dict({"prompt": "a cat", "count": count, "seed": 40, "width": 256, "height": 320}, **more)
        status, body = works.answer_sheet({"request": request})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        return works.answer_library()[1]["sheets"][0]["pictures"]

    def test_the_options_list_what_the_host_has(self):
        options = Works(FakeHost(), self.folder).answer_options()[1]
        self.assertEqual(options["models"], ["fake-a", "fake-b"])
        self.assertEqual(options["loras"], ["example_style", "example_character"])
        self.assertEqual(options["upscalers"], ["Lanczos", "Nearest"])
        self.assertEqual(options["finish"], dict({"scale": 1.5, "denoise": 0.4, "upscaler": "Lanczos", "detail": False}, steps=STEPS, own=[], hires_steps=0,
                                                 pose=False, tiles=False, enlarge_only=False))
        self.assertEqual(options["finishBase"], options["finish"])

    def test_a_model_the_host_has_is_kept_and_another_is_not(self):
        works = Works(FakeHost(), self.folder)
        self.assertEqual(works.clean({"model": "fake-b"})["model"], "fake-b")
        self.assertEqual(works.clean({"model": "elsewhere"})["model"], "")
        self.assertEqual(self.sheet(works, model="fake-b")[0]["params"]["model"], "fake-b")

    def test_more_like_this_keeps_the_seed_and_varies_it(self):
        works = Works(FakeHost(), self.folder)
        base = self.sheet(works)[1]
        status, body = works.answer_sheet({"like": {"id": base["id"], "strength": 0.3, "count": 3}})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        sheets = works.answer_library()[1]["sheets"]
        self.assertEqual(len(sheets), 2)
        made = sheets[0]["pictures"]
        self.assertEqual(sheets[0]["id"], body["sheet"])
        self.assertEqual([p["params"]["seed"] for p in made], [41, 41, 41])
        subseeds = [p["params"]["subseed"] for p in made]
        self.assertEqual(subseeds, [subseeds[0], subseeds[0] + 1, subseeds[0] + 2])
        self.assertEqual(set(p["parent"] for p in made), set([base["id"]]))
        self.assertEqual(made[0]["params"]["variation"], 0.3)
        self.assertEqual((made[0]["params"]["prompt"], made[0]["width"], made[0]["height"]), ("a cat", 256, 320))
        # The form's own request is not replaced by the one of the picture.
        self.assertEqual(works.settings()["count"], 2)

    def test_more_like_a_picture_with_a_variation_starts_from_its_noise(self):
        """[GEN-233] The likes started from the seed all pictures of the batch share: any of them gave the same likes."""
        works = Works(FakeHost(), self.folder)
        base = self.sheet(works)[1]

        def like(picture, strength):
            status, body = works.answer_sheet({"like": {"id": picture, "strength": strength, "count": 1}})
            self.assertEqual(status, 200, body)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            made = works.answer_library()[1]["sheets"][0]["pictures"][0]
            return made["id"], works.library.get(made["id"])["params"]
        first, one = like(base["id"], 0.3)
        self.assertNotIn("starts", one)
        second, two = like(first, 0.5)
        self.assertEqual((two["starts"], two["variation"]), ([[0.3, one["subseed"]]], 0.5))
        _, three = like(second, 0.2)
        self.assertEqual(three["starts"], [[0.3, one["subseed"]], [0.5, two["subseed"]]])
        from nyxdiffusion.library import describe
        self.assertIn("Variations before: %s at 0.3; %s at 0.5" % (one["subseed"], two["subseed"]), describe(three, (64, 64)))

    def test_more_like_this_says_what_it_goes_without(self):
        """[GEN-154] A VAE, a second checkpoint and a reference deleted since: made without them, and told."""
        works = Works(FakeHost(), self.folder)
        base = self.sheet(works)[1]
        params = works.library.get(base["id"])["params"]
        params.update(vae="vae/gone.safetensors", mix={"model": "sub/other.safetensors", "ratio": 0.5}, refs=[{"id": "0" * 32, "kind": "pose", "weight": 1}])
        told = works._goes_without(params, works.clean(params))
        self.assertEqual(told, {"lost": True, "without": ["gone.safetensors", "other.safetensors"]})
        self.assertEqual(works._goes_without({"refs": [], "vae": ""}, {}), {})
        # It comes with the job, and the pictures say nothing of it.
        get = works.library.get
        works.library.get = lambda picture_id: dict(get(picture_id), params=params) if picture_id == base["id"] else get(picture_id)
        status, body = works.answer_sheet({"like": {"id": base["id"], "count": 1}})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = [one for one in works.answer_jobs()[1]["jobs"] if one["id"] == body["job"]["id"]][0]
        self.assertEqual((job["state"], job["notes"]["lost"], job["notes"]["without"]), ("done", True, ["gone.safetensors", "other.safetensors"]))
        self.assertNotIn("without", get(job["pictures"][0])["params"])

    def made(self, works, body, answer="answer_sheet"):
        status, said = getattr(works, answer)(body)
        self.assertEqual(status, 200, said)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = [one for one in works.answer_jobs()[1]["jobs"] if one["id"] == said["job"]["id"]][0]
        self.assertEqual(job["state"], "done", job)
        return job, works.library.get(job["pictures"][0])["params"]

    def test_a_batch_says_what_it_goes_without(self):
        """[GEN-256] A VAE, a second checkpoint, a reference, a style and a sampler that are not here any more: the batch,
        the plot and the row of models are made without them, and say so; what was applied is what the picture tells."""
        works = Works(FakeHost(), self.folder)
        sampler, scheduler = works.host.samplers()[0], works.host.schedulers()[0]
        asked = {"prompt": "a cat", "seed": 3, "width": 64, "height": 64, "sampler": "No such", "scheduler": "Nor this", "vae": "vae/gone.safetensors",
                 "switch": {"model": "sub/other.safetensors", "at": 0.5}, "refs": [{"id": "0" * 32, "kind": "pose", "weight": 1}],
                 "cards": [{"source": "no-pack.csv", "name": "Old_Style"}]}
        told = {"lost": True, "without": ["gone.safetensors", "other.safetensors", "Old_Style"]}
        used = works.clean(asked)
        instead = [["sampler", "No such", used["sampler"]], ["scheduler", "Nor this", used["scheduler"]]]
        job, params = self.made(works, {"request": asked})
        self.assertEqual(job["notes"], dict(told, instead=instead))
        self.assertEqual(params["sampler"], used["sampler"])
        self.assertFalse({"lost", "without", "instead"} & set(params))
        job, _ = self.made(works, {"request": asked, "x": {"kind": "sampler", "values": [sampler]}}, "answer_matrix")
        self.assertEqual(job["notes"], dict(told, instead=instead[1:]))
        models = works.host.models()
        job, _ = self.made(works, {"request": asked, "of": [{"label": str(at), "model": (models * 2)[at]} for at in range(2)]}, "answer_beside")
        self.assertEqual(job["notes"], dict(told, instead=instead))
        # With everything here, and with nothing chosen, there is nothing to say.
        for plain in ({"sampler": sampler, "scheduler": scheduler, "vae": "", "refs": [], "cards": []}, {"sampler": "", "vae": None, "switch": None}):
            job, _ = self.made(works, {"request": dict({"prompt": "a cat", "seed": 3, "width": 64, "height": 64}, **plain)})
            self.assertEqual(job.get("notes") or {}, {})

    def test_a_prompt_too_long_is_refused_and_not_cut(self):
        """[GEN-256]"""
        works = Works(FakeHost(), self.folder)
        for key, name in (("prompt", "The prompt"), ("negative", "The negative prompt")):
            request = {"prompt": "a cat", "width": 64, "height": 64, key: "x" * 20001}
            for answer, more in (("answer_sheet", {}), ("answer_matrix", {"x": {"kind": "seed", "values": [1]}})):
                status, said = getattr(works, answer)(dict(more, request=request))
                self.assertEqual((status, said["error"]), (400, name + " is too long: 20001 characters with its styles, 20000 at most."), answer)
        self.assertEqual(works._request_of({"prompt": "x" * 20000})[1], "")

    def test_more_like_this_is_refused_for_what_cannot_be_varied(self):
        works = Works(FakeHost(), self.folder)
        self.assertEqual(works.answer_sheet({"like": {"id": "nope"}})[0], 404)
        buffer = io.BytesIO()
        Image.new("RGB", (64, 64)).save(buffer, "PNG")
        imported = works.answer_import(buffer.getvalue(), "x.png")[1]["picture"]
        self.assertEqual(works.answer_sheet({"like": {"id": imported["id"]}})[0], 400)
        out_of_range = works.clean_finish({"scale": 99, "denoise": -1, "upscaler": "No such"})
        self.assertEqual(out_of_range, dict({"scale": 4.0, "denoise": 0.05, "upscaler": "Lanczos", "detail": False}, steps=STEPS, **BY_HAND))

    def test_finishing_makes_a_final_that_stands_for_its_picture_in_the_tray(self):
        """[GEN-145] The finished version stands in the tray in the draft's place until the user takes it off;
        that it was chosen counts after that too, until it is rejected."""
        works = Works(FakeHost(), self.folder)
        first, second = self.sheet(works)
        works.answer_mark({"id": first["id"], "picked": True})
        status, body = works.answer_finish({"ids": [first["id"], "nope", first["id"]], "how": {"scale": 2, "denoise": 0.5,
                                                                                               "upscaler": "Nearest"}})
        self.assertEqual((status, body["job"]["total"]), (200, 1))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual((job["kind"], job["state"], job["done"]), ("finish", "done", 1))
        library = works.answer_library()[1]
        self.assertEqual(len(library["sheets"][0]["pictures"]), 2)       # the final is not a picture of the sheet
        self.assertEqual([(p["id"], p["final"], p["last"]) for p in library["tray"]], [(first["id"], job["pictures"][0], "finished")])
        shown = library["sheets"][0]["pictures"]
        self.assertEqual([(p["final"], p["last"], p["picked"], p["station"]) for p in shown],
                         [(job["pictures"][0], "finished", True, "fix"), ("", "", False, "pick")])
        self.assertEqual(works.answer_stats()[1]["picked"], 1)
        # What a version was made from is never thrown away by the pruning, picked or not.
        self.assertEqual(library["sheets"][0]["deletes"], [second["id"]])
        # Taken off the tray: done with. That it was chosen still counts, until it is rejected.
        works.answer_mark({"id": first["id"], "picked": False})
        self.assertEqual(works.answer_library()[1]["tray"], [])
        self.assertEqual(works.answer_stats()[1]["picked"], 1)
        works.answer_mark({"id": first["id"], "picked": True})
        self.assertEqual([(p["id"], p["final"]) for p in works.answer_library()[1]["tray"]], [(first["id"], job["pictures"][0])])
        works.answer_mark({"id": first["id"], "rejected": True})
        self.assertEqual(works.answer_stats()[1]["picked"], 0)
        final = works.library.get(job["pictures"][0])
        self.assertEqual((final["kind"], final["parent"], final["width"], final["height"]), ("final", first["id"], 512, 640))
        self.assertEqual(final["params"]["finish"], dict({"scale": 2.0, "denoise": 0.5, "upscaler": "Nearest", "detail": False}, steps=STEPS, **BY_HAND))
        self.assertEqual(works.finish_settings()["upscaler"], "Nearest")
        self.assertEqual(works.settings()["prompt"], "a cat")            # remembering one keeps the other
        # A final is not finished again, and nothing picked is an error.
        self.assertEqual(works.answer_finish({"ids": [final["id"]]})[0], 400)
        self.assertEqual(works.answer_finish({"ids": []})[0], 400)

    def test_hires_fix_again_starts_from_the_version_before_it(self):
        """[FIX-041] Other settings on a finished picture: from what the first Hires fix was made from, never on top
        of the enlarged one; both results stay versions, and the picture stays where it is."""
        host = FakeHost()
        works = Works(host, self.folder)
        first, second = self.sheet(works)
        real, seen = host.finish, []

        def finish(image, given, how):
            seen.append((image.size, how["scale"], given))
            return real(image, given, how)

        host.finish = finish

        def again(picture_id, scale=1.5, **more):
            status, answer = works.answer_finish(dict({"ids": [picture_id], "how": {"scale": scale, "denoise": 0.4, "upscaler": "Nearest"}, "again": True}, **more))
            self.assertEqual(status, 200)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            job = works.answer_jobs()[1]["jobs"][-1]
            self.assertEqual((job["state"], job["done"]), ("done", 1), job.get("error"))
            return works.library.get(job["pictures"][0]), job

        works.answer_finish({"ids": [first["id"]], "how": {"scale": 2, "denoise": 0.5, "upscaler": "Nearest"}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        works.answer_mark({"id": first["id"], "picked": True})
        size = (first["width"], first["height"])
        made, _job = again(first["id"])
        self.assertEqual((seen[-1][0], made["width"], made["from"]), (size, 384, first["id"]))
        library = works.library
        self.assertEqual([(one["made"], one["width"]) for one in library.versions(first["id"])[1]], [("draft", 256), ("finished", 512), ("finished", 384)])
        self.assertEqual([one["id"] for one in library.tray()], [first["id"]], "it stays in the tray")
        # Once more: still from the draft. And after a tool of Fix and lettering over the enlarged one too.
        top = made
        for marks in ({"repaint": {"seed": 1}}, {"fixed": "letter"}):
            top = library.add(Image.new("RGB", (384, 480)), dict(top["params"], **marks), top["sheet"], parent=first["id"], kind="final", made_from=top["id"])
        made, _job = again(first["id"], 1.25)
        self.assertEqual((seen[-1][0], made["from"]), (size, first["id"]))
        self.assertEqual(made["params"]["finish"]["scale"], 1.25)
        self.assertNotIn("repaint", made["params"])
        self.assertNotIn("fixed", made["params"])
        self.assertEqual(library.versions(first["id"])[1][-1]["made"], "finished")
        # Repaired before any Hires fix: from the repaired one, and its lettering is left out.
        fixed = library.add(Image.new("RGB", size), dict(second["params"], repaint={"seed": 1}, prompt="a cat mended"), second["sheet"], parent=second["id"],
                            kind="final", made_from=second["id"])
        library.add(Image.new("RGB", size), dict(fixed["params"], fixed="letter"), second["sheet"], parent=second["id"], kind="final", made_from=fixed["id"])
        made, job = again(second["id"])
        self.assertEqual((made["from"], seen[-1][2]["prompt"], made["params"]["prompt"]), (fixed["id"], "a cat mended", "a cat mended"))
        self.assertFalse((job.get("notes") or {}).get("moved"))
        # And once more it starts from the repaired one again.
        self.assertEqual(again(second["id"], 2)[0]["from"], fixed["id"])

    def test_hires_fix_of_a_cropped_picture_leaves_out_where_things_were(self):
        """[FIX-042] Cropped or outpainted, its regions and pose lie elsewhere: left out, and said."""
        host = FakeHost()
        works = Works(host, self.folder)
        first, second = self.sheet(works)
        real, seen = host.finish, []
        host.finish = lambda image, given, how: (seen.append(given), real(image, given, how))[1]
        for draft, regions in ((first, {"way": "columns", "shares": [1, 1], "prompts": ["a", "b"]}), (second, None)):
            works.library.add(Image.new("RGB", (200, 256)), dict(draft["params"], fixed="frame", regions=regions, refs=[{"kind": "pose", "id": "x"}] if regions else []),
                              draft["sheet"], parent=draft["id"], kind="final", made_from=draft["id"])
            works.answer_finish({"ids": [draft["id"]], "how": {"scale": 1.5, "denoise": 0.4, "upscaler": "Nearest"}, "again": True})
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            job = works.answer_jobs()[1]["jobs"][-1]
            self.assertEqual((job["state"], bool((job.get("notes") or {}).get("moved"))), ("done", bool(regions)))
            self.assertFalse(seen[-1].get("regions"))
            self.assertFalse(seen[-1].get("refs"))

    def test_hires_fix_waits_with_its_picture_and_says_when_one_is_gone(self):
        """[PLOT-011] [GEN-107] The clearing took a picture that waited for Hires fix, and the job ended as done
        with nothing made. It is left; one gone all the same is said, and the others are made."""
        host = FakeHost()
        works = Works(host, self.folder)
        first, second = self.sheet(works)
        real, held = host.finish, threading.Event()
        host.finish = lambda image, given, how: (held.wait(60), real(image, given, how))[1]
        how = {"scale": 1.5, "denoise": 0.4, "upscaler": "Nearest"}
        works.answer_finish({"ids": [first["id"]], "how": how})
        works.answer_finish({"ids": [second["id"], first["id"]], "how": how})
        for number in range(library_module.KEEP_SHEETS + 1):
            works.library.add(Image.new("RGB", (8, 8)), {"prompt": "x"}, "later %d" % number)
        self.assertTrue(works.library.path(second["id"]))
        os.remove(works.library.path(second["id"]))
        held.set()
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        jobs = works.answer_jobs()[1]["jobs"][-2:]
        self.assertEqual([(job["state"], job["error"], len(job["pictures"])) for job in jobs],
                         [("done", "", 1), ("failed", "The picture is gone from the library.", 1)])

    def test_a_picture_whose_finish_failed_or_was_given_up_stays_in_the_tray(self):
        """[GEN-015] Only what was finished stands as finished in the tray, picture by picture."""
        host = FakeHost()
        works = Works(host, self.folder)
        first, second = self.sheet(works)
        for one in (first, second):
            works.answer_mark({"id": one["id"], "picked": True})
        real, seen = host.finish, []

        def second_fails(image, given, how):
            seen.append(given["seed"])
            if len(seen) == 2:
                raise RuntimeError("out of memory")
            return real(image, given, how)

        host.finish = second_fails
        ask = {"ids": [first["id"], second["id"]], "how": {"scale": 1.5, "denoise": 0.4, "upscaler": "Nearest"}}
        works.answer_finish(ask)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([(p["id"], p["last"]) for p in works.answer_library()[1]["tray"]], [(first["id"], "finished"), (second["id"], "")])

        def given_up(image, given, how):
            for job in works.queue.state():
                if job["state"] == "running":
                    works.queue.cancel(job["id"])
            return real(image, given, how)

        host.finish = given_up
        works.answer_finish(dict(ask, ids=[second["id"]]))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([(p["id"], p["last"]) for p in works.answer_library()[1]["tray"]], [(first["id"], "finished"), (second["id"], "")])

    def test_a_picture_from_outside_is_taken_in_with_what_it_says(self):
        works = Works(FakeHost(), self.folder)
        extra = PngImagePlugin.PngInfo()
        extra.add_text("parameters", "a dog\nNegative prompt: cat\nSteps: 12, Sampler: Euler, Schedule type: Karras, "
                                     "CFG scale: 7, Seed: 77, Size: 512x768, Model: other")
        buffer = io.BytesIO()
        Image.new("RGB", (512, 768), (5, 6, 7)).save(buffer, "PNG", pnginfo=extra)
        status, body = works.answer_import(buffer.getvalue(), "dog.png")
        self.assertEqual((status, body["read"]), (200, True))
        request = body["request"]
        self.assertEqual((request["prompt"], request["negative"], request["steps"], request["sampler"], request["scheduler"]),
                         ("a dog", "cat", 12, "Euler", "Karras"))
        self.assertEqual((request["cfg"], request["seed"], request["width"], request["height"]), (7.0, 77, 512, 768))
        picture = body["picture"]
        self.assertEqual((picture["params"]["model"], picture["params"]["imported"]), ("other", "dog.png"))
        with Image.open(works.library.path(picture["id"])) as kept:
            self.assertTrue(kept.info["parameters"].startswith("a dog\n"))
        self.assertEqual(works.answer_library()[1]["sheets"][0]["pictures"][0]["id"], picture["id"])
        # It can be varied like any picture that says its seed.
        self.assertEqual(works.answer_sheet({"like": {"id": picture["id"], "count": 1}})[0], 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))

    def test_what_is_not_a_picture_is_refused(self):
        works = Works(FakeHost(), self.folder)
        self.assertEqual(works.answer_import(b"", "x")[0], 400)
        self.assertEqual(works.answer_import(b"not a picture at all", "x.png")[0], 400)
        plain = io.BytesIO()
        Image.new("RGB", (300, 200)).save(plain, "JPEG")
        status, body = works.answer_import(plain.getvalue(), "plain.jpg")
        self.assertEqual((status, body["read"], body["request"]["seed"]), (200, False, -1))
        with Image.open(works.library.path(body["picture"]["id"])) as kept:
            self.assertNotIn("parameters", kept.info)   # it said nothing, and nothing is made up for it
        self.assertEqual((body["request"]["width"], body["request"]["height"]), (304, 256))


class FixTest(Temp):
    def picked(self, works):
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        return picture

    def test_what_a_tool_made_is_kept_in_place_of_the_picture(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        fixed = Image.new("RGB", (256, 320), (200, 10, 10))
        fixed.info["parameters"] = "a cat\nSteps: 20, Seed: 5"
        asked = []

        def take(session):
            asked.append(session)
            return fixed if session == "s1" else None

        status, body = works.answer_keep({"session": "s1", "id": picture["id"], "tool": "anatomy"}, take)
        self.assertEqual((status, asked), (200, ["s1"]))
        final = body["picture"]
        self.assertEqual((final["kind"], final["parent"], final["params"]["fixed"], final["params"]["seed"]),
                         ("final", picture["id"], "anatomy", 5))
        self.assertEqual([(p["id"], p["final"], p["station"]) for p in body["tray"]], [(picture["id"], final["id"], "letter")])
        with Image.open(works.library.path(final["id"])) as kept:
            self.assertEqual((kept.getpixel((5, 5)), kept.info["parameters"]), ((200, 10, 10), "a cat\nSteps: 20, Seed: 5"))
        # Kept again: the newest one stands in the tray, the sheet still shows only the draft.
        status, again = works.answer_keep({"session": "s1", "id": picture["id"]}, take)
        self.assertEqual(again["tray"][0]["final"], again["picture"]["id"])
        self.assertEqual(len(works.answer_library()[1]["sheets"][0]["pictures"]), 1)

    def test_the_tray_says_what_was_done_to_a_picture_last(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        made = Image.new("RGB", (256, 320), (1, 2, 3))

        def last():
            return works.answer_library()[1]["tray"][0]["last"]

        def reached():
            return works.answer_library()[1]["tray"][0]["reached"]

        self.assertEqual((last(), reached()), ("", "draft"))
        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4, "upscaler": "Lanczos"}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual((last(), reached()), ("finished", "finished"))
        works.answer_keep({"session": "s", "id": picture["id"], "tool": "letter"}, lambda session: made)
        # Lettered after finishing: it had come as far as finished.
        self.assertEqual((last(), reached()), ("lettered", "finished"))
        works.answer_keep({"session": "s", "id": picture["id"], "tool": "anatomy"}, lambda session: made)
        self.assertEqual((last(), reached()), ("fixed", "fixed"))
        works.answer_keep({"session": "s", "id": picture["id"], "tool": "letter"}, lambda session: made)
        self.assertEqual((last(), reached()), ("lettered", "fixed"))
        # A repainted spot is a fix too.
        works.answer_repaint({"id": picture["id"], "prompt": "red balloon", "strength": 0.7, "count": 1, "seed": 3,
                              "strokes": self.STROKE})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        variant = works.answer_jobs()[1]["jobs"][-1]["pictures"][0]
        self.assertEqual(works.answer_promote({"id": picture["id"], "variant": variant})[0], 200)
        self.assertEqual(last(), "fixed")

    def test_redrawn_and_extended_pictures_count_as_fixed(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        made = Image.new("RGB", (256, 320), (1, 2, 3))

        def tray():
            entry = works.answer_library()[1]["tray"][0]
            return entry["last"], entry["reached"]

        def keep_variant(answer):
            self.assertEqual(answer[0], 200, answer[1])
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            variant = works.answer_jobs()[1]["jobs"][-1]["pictures"][0]
            self.assertEqual(works.answer_promote({"id": picture["id"], "variant": variant})[0], 200)

        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4, "upscaler": "Lanczos"}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(tray(), ("finished", "finished"))
        keep_variant(works.answer_redraw({"id": picture["id"], "prompt": "a dog at night", "count": 1, "seed": 3}))
        self.assertEqual(tray(), ("fixed", "fixed"))
        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4, "upscaler": "Lanczos"}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(tray(), ("finished", "finished"))
        keep_variant(works.answer_extend({"id": picture["id"], "sides": {"right": 64}, "count": 1, "seed": 4}))
        self.assertEqual(tray(), ("fixed", "fixed"))
        # Lettered after an extend: it had come as far as fixed.
        works.answer_keep({"session": "s", "id": picture["id"], "tool": "letter"}, lambda session: made)
        self.assertEqual(tray(), ("lettered", "fixed"))

    def test_keeping_is_refused_for_what_is_not_there(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        image = Image.new("RGB", (8, 8))
        self.assertEqual(works.answer_keep({"session": "gone", "id": picture["id"]}, lambda session: None)[0], 404)
        self.assertEqual(works.answer_keep({"session": "s", "id": "nope"}, lambda session: image)[0], 404)
        final = works.answer_keep({"session": "s", "id": picture["id"]}, lambda session: image)[1]["picture"]
        self.assertEqual(works.answer_keep({"session": "s", "id": final["id"]}, lambda session: image)[0], 404)

    def test_the_anatomy_tool_lives_under_the_name_of_nyxdiffusion(self):
        from nyxdiffusion import web

        anatomy = web.attach_anatomy(self.folder)
        paths = aio_paths(lambda routes: anatomy.register_aiohttp(routes, FakeHost().anatomy()))
        self.assertEqual(anatomy.PREFIX, "/nyxdiffusion/anatomy")
        self.assertEqual(anatomy.SETTINGS_FILE, os.path.join(self.folder, "anatomy-settings.json"))
        for path in ("/options", "/session", "/draft", "/run", "/run/state", "/pick", "/apply", "/undo", "/settings"):
            self.assertIn("/nyxdiffusion/anatomy" + path, paths)
        self.assertFalse(any(path.startswith("/anatomy_fix") for path in paths))
        # [ANATOMY-001] The words for the model go to it whole, the other settings within their bounds.
        web.attach_anatomy(self.folder)
        long = "one word, " * 500
        model = anatomy.clean_model({"prompt": long, "background": long, "negative": long, "steps": 100000})
        self.assertEqual([model[key] for key in ("prompt", "background", "negative")], [long] * 3)
        self.assertEqual(model["steps"], anatomy.short_model({"steps": 100000})["steps"])
        # The tool goes from a picture to a result with the fake model pass, and keeps its
        # settings in NyxDiffusion's folder.
        buffer = io.BytesIO()
        Image.new("RGB", (256, 256), (90, 90, 90)).save(buffer, "PNG")
        status, session = anatomy.answer_upload(buffer.getvalue(), "x.png")
        self.assertEqual(status, 200)
        self.assertEqual(anatomy.result_image(session["session"]).size, (256, 256))
        self.assertIsNone(anatomy.result_image("nope"))
        self.assertTrue(anatomy.answer_options(FakeHost().anatomy())[1]["canInpaint"])
        self.assertEqual(anatomy.answer_settings({})[0], 200)
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "anatomy-settings.json")))


    STROKE = [{"points": [[40, 40], [120, 40]], "width": 30}]

    def test_strokes_from_the_page_are_made_usable(self):
        given = [{"points": [[1, 2], [3, "x"], [5, 6, 7], [float("nan"), 1], [9, 9]], "width": 10},
                 {"points": [], "width": 10}, {"points": [[1, 1]], "width": True}, {"points": [[1, 1]]}, "nope",
                 {"points": [[10, 10]], "width": 0.5}, {"points": [[99999, 5]], "width": 9}]
        self.assertEqual(clean_strokes(given, 256, 320), [{"points": [[1.0, 2.0], [9.0, 9.0]], "width": 10.0},
                                                         {"points": [[10.0, 10.0]], "width": 2.0}])
        self.assertEqual(clean_strokes("nope", 256, 320), [])
        mask = stroke_mask((256, 320), clean_strokes(self.STROKE, 256, 320))
        self.assertEqual((mask.getpixel((80, 40)), mask.getpixel((80, 52)), mask.getpixel((80, 70)), mask.getpixel((30, 40))),
                         (255, 255, 0, 255))   # along the line, inside its width, outside it, the round end

    def test_repainting_gives_variants_and_one_is_chosen(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        status, body = works.answer_repaint({"id": picture["id"], "strokes": self.STROKE, "prompt": "a red ball",
                                             "strength": 1.0, "count": 3, "seed": 7})
        self.assertEqual((status, body["job"]["kind"], body["job"]["total"]), (200, "repaint", 3))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual((job["state"], job["done"], len(job["pictures"])), ("done", 3, 3))
        variants = [works.library.get(picture_id) for picture_id in job["pictures"]]
        self.assertEqual(set(v["kind"] for v in variants), set(["variant"]))
        self.assertEqual([v["params"]["repaint"]["seed"] for v in variants], [7, 8, 9])
        self.assertEqual(variants[0]["params"]["repaint"]["prompt"], "a red ball")
        # A variant is on no sheet and does not stand in the tray until it is chosen.
        library = works.answer_library()[1]
        self.assertEqual(len(library["sheets"][0]["pictures"]), 1)
        self.assertEqual(library["tray"][0]["final"], "")
        # Only the painted spot changed, and the three differ from each other.
        base = works.library.open(picture["id"])
        made = [works.library.open(v["id"]) for v in variants]
        self.assertEqual(made[0].getpixel((200, 200)), base.getpixel((200, 200)))
        self.assertNotEqual(made[0].getpixel((80, 40)), base.getpixel((80, 40)))
        self.assertNotEqual(made[0].getpixel((80, 40)), made[1].getpixel((80, 40)))
        files = [works.library.path(v["id"]) for v in variants]
        status, chosen = works.answer_promote({"id": picture["id"], "variant": variants[1]["id"]})
        self.assertEqual(status, 200)
        self.assertEqual([(p["final"], p["station"]) for p in chosen["tray"]], [(variants[1]["id"], "letter")])
        self.assertEqual(works.library.get(variants[1]["id"])["kind"], "final")
        self.assertEqual([os.path.isfile(path) for path in files], [False, True, False])   # the others are thrown away
        self.assertIsNone(works.library.get(variants[0]["id"]))
        self.assertEqual(works.answer_promote({"id": picture["id"], "variant": variants[0]["id"]})[0], 404)
        # The next repaint starts from the chosen one, and it survives a restart.
        self.assertEqual(works.library.latest(picture["id"]), variants[1]["id"])
        self.assertEqual(Works(FakeHost(), self.folder).answer_library()[1]["tray"][0]["final"], variants[1]["id"])

    def test_img2img_of_a_much_larger_picture_at_the_size_of_the_model(self):
        """[FIX-046] Asked for, a picture larger than its model draws is worked on at the model's size and brought
        back to its own; an ordinary one, and one asked for in full, are drawn as before."""
        host = FakeHost()
        works = Works(host, self.folder)
        real, seen = host.finish, []
        host.finish = lambda image, given, how: (seen.append(how["scale"]), real(image, given, how))[1]
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        draft = works.answer_library()[1]["sheets"][0]["pictures"][0]

        def redrawn(large, **body):
            works.library.add(Image.new("RGBA", large, (9, 9, 9, 128)), dict(draft["params"], fixed="edit"), draft["sheet"], parent=draft["id"], kind="final", made_from=draft["id"])
            self.assertEqual(works.answer_redraw(dict({"id": draft["id"], "prompt": "a dog", "seed": 3, "count": 1}, **body))[0], 200)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            job = works.answer_jobs()[1]["jobs"][-1]
            self.assertEqual(job["state"], "done", job["error"])
            made = works.library.get(job["pictures"][0])
            self.assertEqual((made["width"], made["height"]), large, "always the picture's own size")
            self.assertIsNotNone(works.library.alpha(made["id"]))
            return seen[-1], made["params"]["redraw"].get("size")

        usual = web.DEFAULTS
        scale, size = redrawn((3000, 4000), size="model")
        self.assertLess(abs(size[0] * size[1] / float(usual["width"] * usual["height"]) - 1), 0.02)
        self.assertLess(abs(size[0] / float(size[1]) - 0.75), 0.01)
        self.assertLess(scale, 1.0)
        for size, body in (((3000, 4000), {}), ((3000, 4000), {"size": "full"}), ((3000, 4000), {"size": "huge"}), ((512, 640), {"size": "model"})):
            self.assertEqual(redrawn(size, **body), (1.0, None))

    def test_a_row_of_merge_is_one_batch_on_one_seed(self):
        """[MODEL-088] Compare in Merge asks for one batch, a picture of each model on one seed, and is no part
        of the form; what cannot be made is refused whole."""
        host = FakeHost()
        works = Works(host, self.folder)
        a, b = host.models()[:2]
        works.answer_sheet({"request": {"prompt": "the form", "model": a, "count": 1, "width": 256, "height": 256}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        form = works._saved()
        row = [{"label": "A alone", "model": a}, {"label": "B alone", "model": b}]
        asked = {"prompt": "a cat", "count": 4, "batch": 2, "seed": -1, "width": 256, "height": 256}
        status, answer = works.answer_beside({"request": asked, "of": row})
        self.assertEqual(status, 200, answer)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        made = [record for record in works.library.records() if record["sheet"] == answer["sheet"]]
        self.assertEqual([(one["params"]["model"], one["params"]["compare"]) for one in made],
                         [(a, {"at": 0, "labels": ["A alone", "B alone"]}), (b, {"at": 1, "labels": ["A alone", "B alone"]})])
        self.assertEqual(set(one["params"]["seed"] for one in made), set([answer["seed"]]))
        self.assertGreaterEqual(answer["seed"], 0)
        self.assertEqual(works._saved(), form)
        for body in (None, {}, {"request": asked, "of": row[:1]}, {"request": asked, "of": row * 5}, {"request": asked, "of": ["a", "b"]},
                     {"request": dict(asked, prompt=" "), "of": row}, {"request": asked, "of": [row[0], dict(row[1], merge={"a": a, "b": b})]}):
            status, answer = works.answer_beside(body)
            self.assertEqual((status, bool(answer["error"])), (400, True), body)

    def test_the_loras_of_the_picture_go_on_in_inpaint_and_outpaint(self):
        """[FIX-045] What is drawn anew in a picture is drawn with its LoRAs, as they were written; one that is
        gone is left out and named; taking a thing away, and asked for without, nothing is added."""
        asked = []

        class Host(FakeHost):
            def repaint(self, image, mask, params, how):
                asked.append(how["prompt"])
                return FakeHost.repaint(self, image, mask, params, how)

        works = Works(Host(), self.folder)
        tags = "<lora:example_style:0@0,1@0.5>", "<lora:Example_Character:0.7:lbw=OUTALL>"

        def drawn(made_with, way, **body):
            works.answer_sheet({"request": {"prompt": made_with, "count": 1, "seed": 5, "width": 256, "height": 320}})
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
            works.answer_mark({"id": picture["id"], "picked": True})
            more = {"strokes": self.STROKE} if way == works.answer_repaint else {"sides": {"left": 64}}
            status, answer = way(dict(dict(more, id=picture["id"], count=1, seed=2), **body))
            self.assertEqual(status, 200, answer)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            job = works.answer_jobs()[1]["jobs"][-1]
            self.assertEqual(job["state"], "done", job["error"])
            params = works.library.get(job["pictures"][0])["params"]
            return asked[-1], params.get("repaint") or params.get("extend"), (job.get("notes") or {}).get("loras_gone")

        whole = "a cat, %s, %s" % tags
        for way in (works.answer_repaint, works.answer_extend):
            said, made, gone = drawn(whole, way, prompt="a red ball,", loras=True)
            self.assertEqual((said, gone), ("a red ball, %s %s" % tags, None))
            self.assertEqual((made["prompt"], made["loras"]), ("a red ball,", ["example_style", "Example_Character"]))
            # Asked for without, or by a page that does not know of it: as before.
            for body in ({"loras": False}, {}):
                said, made, gone = drawn(whole, way, prompt="a red ball", **body)
                self.assertEqual((said, "loras" in made, gone), ("a red ball", False, None))
            # A picture with none: the very same words, so the same seed gives the same picture.
            self.assertEqual(drawn("a cat", way, prompt="a red ball , ", loras=True)[0].strip(), "a red ball ,")
            # One written in the words stays as it is there, and is not put twice.
            self.assertEqual(drawn(whole, way, prompt="a ball <lora:EXAMPLE_style:0.2>", loras=True)[0], "a ball <lora:EXAMPLE_style:0.2>, %s" % tags[1])
            said, made, gone = drawn("a cat <lora:lost one:1> %s" % tags[1], way, prompt="a ball", loras=True)
            self.assertEqual((said, made["loras"], gone), ("a ball, %s" % tags[1], ["Example_Character"], ["lost one"]))
        # Outpaint with no words of its own has the picture's, its LoRAs in them once; the lost one is left out there too.
        said, made, gone = drawn("a cat <lora:lost one:1> %s" % tags[1], works.answer_extend, loras=True)
        self.assertEqual((said.replace("  ", " "), gone), ("a cat %s" % tags[1], ["lost one"]))
        # A thing taken away is drawn over with the words given alone.
        said, made, gone = drawn(whole, works.answer_repaint, prompt="a floor", take=True, strength=0.3, loras=True)
        self.assertEqual((said, "loras" in made), ("a floor", False))

    def test_a_spot_inside_a_region_starts_from_its_words(self):
        asked = []

        class Host(FakeHost):
            def repaint(self, image, mask, params, how):
                asked.append(dict(how))
                return FakeHost.repaint(self, image, mask, params, how)

        works = Works(Host(), self.folder)
        works.answer_sheet({"request": {"prompt": "2girls, park", "negative": "lowres", "count": 1, "seed": 5, "width": 256, "height": 320,
                                        "regions": {"prompts": ["red hair", "blue hair"], "negatives": ["blue hair", "red hair"],
                                                    "ratios": [1, 1]}}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        for strokes in ([{"points": [[200, 100], [230, 100]], "width": 20}], self.STROKE):   # right, then left
            works.answer_repaint({"id": picture["id"], "strokes": strokes, "prompt": "a ribbon", "count": 1, "seed": 2})
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([(how["prompt"], how["negative"], how["region"]) for how in asked],
                         [("a ribbon, blue hair", "lowres, red hair", 1), ("a ribbon, red hair", "lowres, blue hair", 0)])
        # A picture with no regions: the words as written, its own negative.
        plain = self.picked(works)
        works.answer_repaint({"id": plain["id"], "strokes": self.STROKE, "prompt": "a ribbon", "count": 1, "seed": 2})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual((asked[-1]["prompt"], "region" in asked[-1]), ("a ribbon", False))

    def test_regions_that_cannot_be_used_refuse_the_sheet_with_their_reason(self):
        works = Works(FakeHost(), self.folder)
        for regions, said in (({"layout": "grid", "prompts": ["a", "b", "c"]}, "A grid has four regions."),
                              ({"layout": "paint", "prompts": ["a", "b"], "map": "????"},
                               "The painted parts could not be read: paint them again.")):
            request = {"prompt": "2girls", "count": 1, "seed": 1, "width": 256, "height": 256, "regions": regions}
            for answer in (works.answer_sheet({"request": request}), works.answer_matrix({"request": request, "axes": []})):
                self.assertEqual(answer[0], 400, answer)
                self.assertEqual(answer[1]["error"], said)
        self.assertFalse(works.queue.busy())

    def test_soft_edges_are_asked_of_the_host_only_when_wanted(self):
        asked = []

        class Host(FakeHost):
            def repaint(self, image, mask, params, how):
                asked.append(dict(how))
                return FakeHost.repaint(self, image, mask, params, how)

        works = Works(Host(), self.folder)
        picture = self.picked(works)
        for soft in (None, True, "yes"):
            body = {"id": picture["id"], "strokes": self.STROKE, "prompt": "a red ball", "count": 1, "seed": 3}
            if soft is not None:
                body["soft"] = soft
            works.answer_repaint(body)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([(how.get("soft"), how.get("blur")) for how in asked], [(None, None), (True, 24), (None, None)])
        # As wide as asked, within its ends; asked without soft edges it does nothing.
        del asked[:]
        for soft, blur in ((True, 40), (True, 1), (True, 900), (True, "wide"), (False, 40)):
            works.answer_repaint({"id": picture["id"], "strokes": self.STROKE, "prompt": "a red ball", "count": 1, "seed": 3, "soft": soft, "blur": blur})
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([how.get("blur") for how in asked], [40, 4, 64, 24, None])

    def test_a_second_checkpoint_is_mixed_in_only_when_the_host_has_it(self):
        works = Works(FakeHost(), self.folder)
        clean = works.clean
        self.assertEqual(clean({"mix": {"model": "fake-b", "ratio": 0.3}})["mix"], {"model": "fake-b", "ratio": 0.3})
        self.assertEqual(clean({"mix": {"model": "fake-b"}})["mix"], {"model": "fake-b", "ratio": 0.5})
        self.assertEqual(clean({"mix": {"model": "fake-b", "ratio": 7}})["mix"]["ratio"], 0.95)
        self.assertEqual(clean({"mix": {"model": "fake-b", "ratio": True}})["mix"]["ratio"], 0.5)
        for wrong in ({"model": "nope"}, {"ratio": 0.4}, "fake-b", {"model": 3}):
            self.assertNotIn("mix", clean({"mix": wrong}), wrong)
        self.assertNotIn("mix", clean({"model": "fake-b", "mix": {"model": "fake-b"}}))   # itself: nothing to mix
        # It goes with the picture, so its finish mixes the same.
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320,
                                        "mix": {"model": "fake-b", "ratio": 0.25}}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        self.assertEqual(works.library.get(picture["id"])["params"]["mix"], {"model": "fake-b", "ratio": 0.25})

    def test_a_checkpoint_that_is_gone_is_said_and_never_replaced(self):
        """[GEN-010] A file deleted since it was chosen: refused by name, for a batch and for a plot."""
        works = Works(FakeHost(), self.folder)
        asked = {"prompt": "a cat", "count": 1, "seed": 5, "model": "gone.safetensors"}
        why = {"error": "The checkpoint “gone.safetensors” is no longer there. Choose another one."}
        self.assertEqual(works.answer_sheet({"request": asked}), (400, why))
        self.assertEqual(works.answer_matrix({"request": asked, "x": {"kind": "steps", "values": [10, 12]}}), (400, why))
        self.assertEqual(works.answer_jobs()[1]["jobs"], [])
        for model in ("", "fake-b"):
            self.assertEqual(works.answer_sheet({"request": dict(asked, model=model, width=256, height=256)})[0], 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))

    def test_going_on_with_a_second_checkpoint_alone_and_only_with_what_it_keeps(self):
        from nyxdiffusion.web import switch_conflict

        works = Works(FakeHost(), self.folder)
        clean = works.clean
        self.assertEqual(clean({"switch": {"model": "fake-b", "at": 0.6}})["switch"], {"model": "fake-b", "at": 0.6})
        self.assertEqual(clean({"switch": {"model": "fake-b"}})["switch"]["at"], 0.5)
        self.assertEqual(clean({"switch": {"model": "fake-b", "at": 0.99}})["switch"]["at"], 0.9)
        self.assertNotIn("switch", clean({"switch": {"model": "nope"}}))
        self.assertNotIn("switch", clean({"model": "fake-b", "switch": {"model": "fake-b"}}))
        base = {"switch": {"model": "fake-b", "at": 0.5}, "prompt": "a cat"}
        self.assertIsNone(switch_conflict(base))
        self.assertIsNone(switch_conflict({"prompt": "a cat <lora:Hero:0@0,1@1>"}))
        for extra, word in (({"regions": {"prompts": ["a", "b"]}}, "regions"), ({"sampling": {"apg": {}}}, "sampling"),
                            ({"mix": {"model": "fake-a", "ratio": 0.5}}, "mix"), ({"refs": [{"id": "x"}]}, "reference"),
                            ({"prompt": "a cat <lora:Hero:0@0,1@1>"}, "over steps")):
            self.assertIn(word, switch_conflict(dict(base, **extra)), extra)
        status, body = works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "switch": {"model": "fake-b"},
                                                       "sampling": {"apg": {}}}})
        self.assertEqual(status, 400)
        self.assertIn("sampling options", body["error"])
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320,
                                        "switch": {"model": "fake-b", "at": 0.4}}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        self.assertEqual(works.library.get(picture["id"])["params"]["switch"], {"model": "fake-b", "at": 0.4})

    def test_an_inpainting_model_is_followed_only_when_wanted_and_there(self):
        from nyxdiffusion.host import inpaint_controlnet

        self.assertEqual(inpaint_controlnet(["OpenPoseXL2.safetensors", "diffusion_pytorch_model_promax.safetensors"]),
                         "diffusion_pytorch_model_promax.safetensors")
        self.assertEqual(inpaint_controlnet(["union_promax.safetensors", "sdxl_inpaint_cn.safetensors"]), "union_promax.safetensors")
        self.assertEqual(inpaint_controlnet(["sdxl_inpaint_cn.safetensors"]), "")   # wants the spot given otherwise
        self.assertEqual(inpaint_controlnet(["OpenPoseXL2.safetensors", "None", "controlnet-union-sdxl.safetensors"]), "")
        asked = []

        class Host(FakeHost):
            model_file = "diffusion_pytorch_model_promax.safetensors"

            def inpaint_model(self):
                return self.model_file

            def repaint(self, image, mask, params, how):
                asked.append(dict(how))
                return FakeHost.repaint(self, image, mask, params, how)

        host = Host()
        works = Works(host, self.folder)
        picture = self.picked(works)
        self.assertEqual(works.answer_options()[1]["repaint"]["inpaintModel"], "diffusion_pytorch_model_promax.safetensors")
        for inpaint in (None, True, "yes"):
            body = {"id": picture["id"], "strokes": self.STROKE, "prompt": "a red ball", "count": 1, "seed": 3}
            if inpaint is not None:
                body["inpaint"] = inpaint
            self.assertEqual(works.answer_repaint(body)[0], 200)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([how.get("inpaint") for how in asked], [None, "diffusion_pytorch_model_promax.safetensors", None])
        # Asked for where the host has none: refused before anything is queued.
        host.model_file = ""
        status, body = works.answer_repaint({"id": picture["id"], "strokes": self.STROKE, "prompt": "x", "inpaint": True})
        self.assertEqual(status, 400)
        self.assertIn("inpainting ControlNet", body["error"])
        self.assertEqual(Works(FakeHost(), self.folder).answer_options()[1]["repaint"]["inpaintModel"], "")

    def test_a_folder_of_pictures_is_taken_in_as_one_sheet_and_finished(self):
        from PIL import PngImagePlugin

        from nyxdiffusion.web import CLIENT

        folder = os.path.join(self.folder, "outside")
        os.makedirs(folder)
        said = PngImagePlugin.PngInfo()
        said.add_text("parameters", "a red fox\nNegative prompt: blurry\nSteps: 12, Sampler: Euler a, CFG scale: 6, Seed: 42, Size: 64x48")
        Image.new("RGB", (64, 48), (200, 80, 20)).save(os.path.join(folder, "a.png"), pnginfo=said)
        Image.new("RGB", (40, 40), (20, 80, 200)).save(os.path.join(folder, "b.png"))
        with open(os.path.join(folder, "c.png"), "wb") as handle:
            handle.write(b"not a picture")
        with open(os.path.join(folder, "notes.txt"), "w") as handle:
            handle.write("left alone")
        works = Works(FakeHost(), self.folder)
        ask = lambda **body: works.answer_finish_folder(dict(body, how={"scale": 2.0, "detail": False}))  # noqa: E731
        self.assertEqual(ask(folder=folder, **{CLIENT: "203.0.113.5"})[0], 403)
        self.assertEqual(ask(folder=os.path.join(folder, "nope"), **{CLIENT: "127.0.0.1"})[0], 400)
        status, body = ask(folder=folder, prompt="a landscape", **{CLIENT: "127.0.0.1"})
        self.assertEqual((status, body["pictures"], body["skipped"]), (200, 2, ["c.png"]))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual((job["state"], len(job["pictures"])), ("done", 2), job["error"])
        sheet = [one for one in works.answer_library()[1]["sheets"] if one["id"] == body["sheet"]][0]
        taken = dict((p["params"]["imported"], p["params"]) for p in sheet["pictures"])
        self.assertEqual(sorted(taken), ["a.png", "b.png"])
        self.assertEqual((taken["a.png"]["prompt"], taken["a.png"]["steps"], taken["a.png"]["seed"]), ("a red fox", 12, 42))
        self.assertEqual(taken["b.png"]["prompt"], "a landscape")                 # it said none of its own
        finals = [works.library.get(found) for found in job["pictures"]]
        self.assertEqual(sorted(works.library.open(final["id"]).size for final in finals), [(80, 80), (128, 96)])

    def test_a_large_folder_is_taken_whole_in_parts_and_nothing_twice(self):
        """[FIX-106] A folder was taken up to 64 pictures, and a second go took the same 64 again: each answer says after
        which file the next part begins, and the parts together are the whole folder, each picture once."""
        from nyxdiffusion import web

        folder = os.path.join(self.folder, "outside")
        os.makedirs(folder)
        names = ["B1.png", "a1.png", "a2.png", "b2.png", "c.png", "z.png"]
        for name in names:
            Image.new("RGB", (16, 16), (200, 80, 20)).save(os.path.join(folder, name))
        for name in ("a2.png", "z.png"):
            with open(os.path.join(folder, name), "wb") as handle:
                handle.write(b"not a picture")
        most, web.MAX_FINISH = web.MAX_FINISH, 2
        self.addCleanup(setattr, web, "MAX_FINISH", most)
        works = Works(FakeHost(), self.folder)
        ask = lambda after: works.answer_finish_folder({"folder": folder, "how": {"scale": 2.0}, "after": after, web.CLIENT: "127.0.0.1"})  # noqa: E731
        taken, skipped, after, left = [], [], "", []
        for _ in range(len(names)):
            status, body = ask(after)
            self.assertEqual(status, 200)
            skipped += body["skipped"]
            left.append(body["left"])
            if after == "a2.png":  # the file it goes on after may be gone by then
                os.remove(os.path.join(folder, "b2.png"))
            taken += [p["params"]["imported"] for sheet in works.answer_library()[1]["sheets"] if sheet["id"] == body["sheet"] for p in sheet["pictures"]]
            after = body["next"]
            if not after:
                break
        self.assertEqual((sorted(taken), skipped, left), (["B1.png", "a1.png", "b2.png", "c.png"], ["a2.png", "z.png"], [4, 2, 0]))
        # A last part with nothing to read in it is no refusal of the whole folder.
        self.assertEqual([ask("c.png")[1][key] for key in ("job", "pictures", "skipped", "next")], [None, 0, ["z.png"], ""])
        self.assertTrue(wait_for(lambda: not works.queue.busy()))

    def test_enlarging_only_asks_the_host_for_no_model_pass(self):
        called = []

        class Host(FakeHost):
            def finish(self, image, params, how):
                called.append("finish")
                return FakeHost.finish(self, image, params, how)

            def enlarge(self, image, scale, upscaler):
                called.append(("enlarge", scale, upscaler))
                return FakeHost.enlarge(self, image, scale, upscaler)

        works = Works(Host(), self.folder)
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        status, _ = works.answer_finish({"ids": [picture["id"]], "how": {"enlarge_only": True, "scale": 2.0, "upscaler": "Nearest",
                                                                        "detail": False}})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual(job["state"], "done", job["error"])
        self.assertEqual(called, [("enlarge", 2.0, "Nearest")])
        final = works.library.get(job["pictures"][0])
        self.assertEqual((final["kind"], final["params"]["finish"]["enlarge_only"]), ("final", True))
        self.assertEqual(works.library.open(final["id"]).size, (512, 640))
        self.assertIs(works.clean_finish({"enlarge_only": "yes"})["enlarge_only"], False)

    def test_the_finishing_settings_are_kept_with_no_finish(self):
        works = Works(FakeHost(), self.folder)
        status, body = works.answer_finish_settings({"how": {"enlarge_only": True, "denoise": 0.3, "upscaler": "Nearest",
                                                             "own": ["denoise", "upscaler"]}})
        self.assertEqual(status, 200)
        self.assertEqual((body["finish"]["enlarge_only"], body["finish"]["denoise"]), (True, 0.3))
        self.assertEqual(works.answer_jobs()[1]["jobs"], [])                       # no job
        # A new start of the host reads them back.
        finish = Works(FakeHost(), self.folder).answer_options()[1]["finish"]
        self.assertEqual((finish["enlarge_only"], finish["denoise"], finish["upscaler"]), (True, 0.3, "Nearest"))
        # Cleaned as a finish cleans them.
        self.assertIs(works.answer_finish_settings({"how": {"enlarge_only": "yes"}})[1]["finish"]["enlarge_only"], False)
        self.assertEqual(works.answer_finish_settings(None)[0], 200)

    def test_redrawing_a_whole_picture_with_new_words_gives_variants(self):
        asked = []

        class Host(FakeHost):
            def finish(self, image, params, how):
                asked.append((dict(params), dict(how)))
                return FakeHost.finish(self, image, params, how)

        works = Works(Host(), self.folder)
        works.answer_sheet({"request": {"prompt": "a cat", "negative": "blurry", "count": 1, "seed": 5, "width": 256, "height": 320,
                                        "regions": {"prompts": ["a", "b"], "negatives": ["", ""], "ratios": [1, 1]}}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        self.assertEqual(works.answer_redraw({"id": picture["id"], "prompt": " "})[0], 400)
        self.assertEqual(works.answer_redraw({"id": "nope", "prompt": "a dog"})[0], 404)
        self.assertEqual(works.answer_redraw({"id": picture["id"], "prompt": "a dog <lora:X:1@soon>"})[0], 400)
        status, body = works.answer_redraw({"id": picture["id"], "prompt": "a dog", "strength": 0.6, "count": 2, "seed": 40})
        self.assertEqual((status, body["job"]["kind"], body["job"]["total"]), (200, "redraw", 2))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual((job["state"], len(job["pictures"])), ("done", 2), job["error"])
        self.assertEqual([params["seed"] for params, _ in asked], [40, 41])
        params, how = asked[0]
        self.assertEqual((params["prompt"], params["negative"]), ("a dog", "blurry"))      # its own negative kept
        self.assertNotIn("regions", params)                                                # their words are the old picture's
        self.assertEqual((how["scale"], how["denoise"], how["detail"]), (1.0, 0.6, False))
        variants = [works.library.get(found) for found in job["pictures"]]
        self.assertEqual(set(v["kind"] for v in variants), {"variant"})
        self.assertEqual(variants[1]["params"]["redraw"], {"prompt": "a dog", "strength": 0.6, "seed": 41})
        self.assertEqual(works.library.open(variants[0]["id"]).size, (256, 320))
        status, chosen = works.answer_promote({"id": picture["id"], "variant": variants[0]["id"]})
        self.assertEqual(status, 200)
        self.assertEqual(chosen["tray"][0]["final"], variants[0]["id"])
        self.assertEqual(works.answer_options()[1]["redraw"]["limits"]["strength"], [0.1, 1.0])

    def test_a_picture_redrawn_with_new_words_says_those(self):
        """[FIX-034] Its file told the words and the styles of the picture it was drawn over."""
        works = Works(FakeHost(), self.folder)
        cards = [{"name": "Torchlight", "category": "light", "title": "Torchlight", "prompt": "torchlight", "negative": ""}]
        first = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat, torchlight", "negative": "blurry", "seed": 5, "steps": 4, "drawn": [cards[0]],
                                                              "own": {"prompt": "a cat", "negative": "blurry"}, "cards": cards}, "s1")
        works.answer_mark({"id": first["id"], "picked": True})

        def redrawn(**asked):
            status, _ = works.answer_redraw(dict({"id": first["id"], "count": 1, "seed": 1}, **asked))
            self.assertEqual(status, 200)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            return works.library.get(works.answer_jobs()[1]["jobs"][-1]["pictures"][0])

        same = redrawn(prompt="a cat, torchlight")["params"]
        self.assertEqual((same["own"]["prompt"], same["cards"]), ("a cat", cards))
        for asked in ({"prompt": "a dog"}, {"prompt": "a cat"}, {"prompt": "a cat, torchlight", "negative": "dark"}):
            made = redrawn(**asked)
            self.assertEqual(made["params"]["prompt"], asked["prompt"])
            self.assertEqual([key for key in ("own", "cards", "drawn") if key in made["params"]], [], asked)
            with Image.open(works.library.path(made["id"])) as kept:
                self.assertNotIn("nyxdiffusion", kept.info)
        # The tray says the words of the newest version, where they are not the picture's own.
        self.assertNotIn("words", works.library.tray()[0])
        made = redrawn(prompt="a dog")
        self.assertEqual(works.answer_promote({"id": first["id"], "variant": made["id"]})[0], 200)
        self.assertEqual(works.library.tray()[0]["words"], "a dog")

    def test_a_run_of_one_tool_leaves_the_variants_of_the_others(self):
        """[FIX-035]"""
        works = Works(FakeHost(), self.folder)
        first = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat", "seed": 5, "steps": 4}, "s1")["id"]
        works.answer_mark({"id": first, "picked": True})
        stale = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "x"}, "s1", parent=first, kind="variant")["id"]

        def run(ask, **body):
            status, answer = ask(dict({"id": first, "count": 2}, **body))
            self.assertEqual(status, 200, answer)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            return works.answer_jobs()[1]["jobs"][-1]["pictures"]

        def there(ids):
            return [works.library.get(one) is not None for one in ids]

        inpaint = run(works.answer_repaint, strokes=[{"points": [[10, 10], [40, 40]], "width": 20}], prompt="a hat")
        self.assertEqual((there(inpaint), there([stale])), ([True, True], [False]))
        redraw = run(works.answer_redraw, prompt="a dog")
        extend = run(works.answer_extend, sides={"left": 64})
        self.assertEqual(there(inpaint + redraw + extend), [True] * 6)
        again = run(works.answer_redraw, prompt="a bird")
        self.assertEqual((there(inpaint + extend + again), there(redraw)), ([True] * 6, [False, False]))
        # While something else is being made only the tool's own go.
        unknown = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "x"}, "s1", parent=first, kind="variant")["id"]
        works.queue.busy = lambda: True
        self.assertEqual(sorted(works._former("extend", first)), sorted(extend))
        del works.queue.busy
        self.assertEqual(sorted(works._former("extend", first)), sorted(extend + [unknown]))
        # One of them kept: the rest go, whoever made them.
        self.assertEqual(works.answer_promote({"id": first, "variant": inpaint[1]})[0], 200)
        self.assertEqual(there(inpaint + again), [False, True, False, False])

    def test_the_variants_of_before_stay_until_a_new_one_is_made(self):
        """[FIX-058] They were deleted at the press: a job that failed, or was taken out of the queue, left
        neither the old ones nor new ones."""
        from nyxdiffusion.web import VARIANT_TOOLS

        held, wait = threading.Event(), threading.Event()
        state = {"fail": False, "hold": False}

        class Host(FakeHost):
            def _step(self):
                if state["hold"]:
                    held.set()
                    wait.wait(60)
                if state["fail"]:
                    raise RuntimeError("no memory")

            def repaint(self, *given):
                self._step()
                return FakeHost.repaint(self, *given)

            def finish(self, *given):
                self._step()
                return FakeHost.finish(self, *given)

            def edit(self, *given):
                self._step()
                return FakeHost.edit(self, *given)

        works = Works(Host(), self.folder)
        first = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat", "seed": 5, "steps": 4}, "s1")["id"]
        works.answer_mark({"id": first, "picked": True})
        works._fix_addons = {"a:one": {"label": "One", "settings": {}, "labels": {}, "words": False, "mask": False, "model": False,
                                       "run": lambda plane, spot, settings, ctx: works.host._step() or plane}}
        spot = [{"points": [[10, 10], [40, 40]], "width": 20}]
        ways = {"repaint": (works.answer_repaint, {"strokes": spot, "prompt": "a hat"}), "redraw": (works.answer_redraw, {"prompt": "a dog"}),
                "instruct": (works.answer_instruct, {"words": "make it night"}), "extend": (works.answer_extend, {"sides": {"left": 64}}),
                "addon_tool": (works.answer_fix_addon, {"tool": "a:one"})}
        self.assertEqual(set(ways), set(VARIANT_TOOLS))
        there = lambda ids: [works.library.get(one) is not None for one in ids]

        def press(kind):
            ask, body = ways[kind]
            status, answer = ask(dict({"id": first, "count": 2}, **body))
            self.assertEqual(status, 200, answer)
            return answer["job"]["id"]

        def ended(job):
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            return works.queue.get(job)

        for kind in VARIANT_TOOLS:
            with self.subTest(kind):
                old = list(ended(press(kind)).pictures)
                self.assertEqual(there(old), [True, True])
                state["fail"] = True
                self.assertEqual((ended(press(kind)).state, there(old)), ("failed", [True, True]))
                state["fail"] = False
                # One waits behind another tool's work and is taken out; then one is stopped before its first.
                state["hold"] = True
                other = press("redraw" if kind != "redraw" else "extend")
                self.assertTrue(held.wait(60))
                works.queue.cancel(press(kind))
                self.assertEqual(there(old), [True, True])
                works.queue.cancel(other)
                wait.set()
                ended(other)
                held.clear(), wait.clear()
                stopped = press(kind)
                self.assertTrue(held.wait(60))
                works.queue.cancel(stopped)
                state["hold"] = False
                wait.set()
                self.assertEqual((ended(stopped).pictures, there(old)), ([], [True, True]))
                held.clear(), wait.clear()
                # What is made at last takes their place.
                new = ended(press(kind)).pictures
                self.assertEqual((there(new), there(old)), ([True, True], [False, False]))

    def test_a_job_waiting_behind_another_leaves_what_that_one_made(self):
        """[FIX-058] The second of two presses does not take away what the first made and nobody has seen."""
        works = Works(FakeHost(), self.folder)
        first = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a cat", "seed": 5, "steps": 4}, "s1")["id"]
        works.answer_mark({"id": first, "picked": True})
        gate = threading.Event()
        run = works._run
        works.queue._run = lambda job: (gate.wait(60), run(job))
        old = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "x"}, "s1", parent=first, kind="variant")["id"]
        jobs = [works.answer_redraw({"id": first, "count": 1, "prompt": words})[1]["job"]["id"] for words in ("a dog", "a bird")]
        self.assertIsNotNone(works.library.get(old))
        gate.set()
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertIsNone(works.library.get(old))
        self.assertEqual([works.library.get(works.queue.get(job).pictures[0]) is not None for job in jobs], [True, True])

    def test_one_model_behind_three_tools_makes_variants_of_each(self):
        """[FIX-035] Change, Colorize and Relight ask the same edit model."""
        from nyxdiffusion.web import tool_of

        self.assertEqual(len({tool_of("instruct", {"tool": tool} if tool else {}) for tool in ("", "colour", "light")}), 3)
        self.assertNotEqual(tool_of("addon_tool", {"tool": "a:one"}), tool_of("addon_tool", {"tool": "a:two"}))

    def test_colour_hints_are_painted_on_the_spot_before_the_repaint(self):
        asked = []

        class Host(FakeHost):
            def repaint(self, image, mask, params, how):
                asked.append((image.copy(), mask.copy(), dict(how)))
                return image, ""

        works = Works(Host(), self.folder)
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        hint = {"points": [[40, 40], [80, 40]], "width": 10, "colour": "#FF0000"}
        self.assertEqual(works.answer_repaint({"id": picture["id"], "prompt": "a scarf",
                                               "colours": [dict(hint, colour="red"), dict(hint, colour="#12345")]})[0], 400)
        status, body = works.answer_repaint({"id": picture["id"], "prompt": "a red scarf", "colours": [hint], "count": 1,
                                             "strokes": [{"points": [[200, 300]], "width": 10}]})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        image, mask, how = asked[0]
        self.assertEqual(image.getpixel((60, 40)), (255, 0, 0))            # painted before the pass
        self.assertEqual((mask.getpixel((60, 40)), mask.getpixel((200, 300)), mask.getpixel((150, 150))), (255, 255, 0))
        variant = works.library.get(works.answer_jobs()[1]["jobs"][-1]["pictures"][0])
        self.assertEqual(variant["params"]["repaint"]["colours"], 1)
        self.assertNotEqual(works.library.open(picture["id"]).getpixel((60, 40)), (255, 0, 0))   # the picture itself is left

    def test_extending_the_canvas_draws_the_new_margins_and_a_seam(self):
        from nyxdiffusion import canvas

        asked = []

        class Host(FakeHost):
            def repaint(self, image, mask, params, how):
                asked.append((image.copy(), mask.copy(), dict(params), dict(how)))
                return FakeHost.repaint(self, image, mask, params, how)

        works = Works(Host(), self.folder)
        works.answer_sheet({"request": {"prompt": "a cat", "negative": "blurry", "count": 1, "seed": 5, "width": 256, "height": 320,
                                        "regions": {"prompts": ["a", "b"], "negatives": ["", ""], "ratios": [1, 1]}}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        self.assertEqual(works.answer_extend({"id": picture["id"], "sides": {"left": 3}})[0], 400)    # under 8: nothing
        self.assertEqual(works.answer_extend({"id": "nope", "sides": {"left": 64}})[0], 404)
        status, body = works.answer_extend({"id": picture["id"], "sides": {"right": 100, "left": 64}, "count": 2, "seed": 9})
        self.assertEqual((status, body["job"]["kind"], body["job"]["total"]), (200, "extend", 2))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual((job["state"], len(job["pictures"])), ("done", 2), job["error"])
        self.assertEqual(len(asked), 2 * 2)                                # a pass for each side that grew
        image, mask, params, how = asked[0]
        self.assertEqual(image.size, (256 + 64 + 96, 320))                 # 100 down to a multiple of 8
        self.assertEqual((how["prompt"], how["negative"], how["strength"]), ("a cat", "blurry", 1.0))   # its own words
        self.assertNotIn("regions", params)
        self.assertEqual((mask.getpixel((20, 200)), mask.getpixel((100, 200)), mask.getpixel((200, 200))), (255, 255, 0))
        right = asked[1][1]                                                # then the right margin, with the seam
        self.assertEqual((right.getpixel((400, 200)), right.getpixel((280, 200)), right.getpixel((200, 200))), (255, 255, 0))
        self.assertEqual(asked[1][3]["seed"], 1009)                        # a seed of its own
        variant = works.library.get(job["pictures"][1])
        self.assertEqual((variant["width"], variant["params"]["width"]), (416, 416))
        self.assertEqual(variant["params"]["extend"]["sides"], {"left": 64, "right": 96, "top": 0, "bottom": 0})
        self.assertEqual(variant["params"]["extend"]["seed"], 10)
        # A strip longer than the canvas's shorter side is cut into overlapping pieces.
        self.assertEqual(canvas.pieces(0, 1500, 1000), [(0, 1000), (872, 1500)])
        # What a pass drew fades into the picture over the overlap, and is whole at the canvas's own edge.
        blended = canvas.blend_in(Image.new("RGB", (400, 100), (255, 255, 255)), Image.new("RGB", (400, 100), (0, 0, 0)), (200, 0, 400, 100))
        self.assertEqual([blended.getpixel((x, 50))[0] for x in (190, 200, 200 + canvas.OVERLAP // 2, 200 + canvas.OVERLAP, 399)],
                         [255, 253, 126, 0, 0])
        self.assertEqual(len(canvas.extended(Image.new("RGB", (1600, 400)), {"left": 0, "right": 0, "top": 200, "bottom": 0})[1]), 4)
        # The sides are cut so that the result stays within the largest side.
        self.assertEqual(canvas.clean_sides({"left": 1024, "right": 1024, "top": 2000}, 3000, 2400),
                         {"left": 544, "right": 552, "top": 1024, "bottom": 0})
        self.assertEqual(canvas.clean_sides({"left": 1024}, 512, 300)["left"], 144)   # half the shorter side, to 8
        self.assertEqual(works.answer_options()[1]["extend"]["most"], canvas.MAX_EXTEND)

    def test_the_end_of_a_long_margin_is_drawn_with_the_picture_in_sight(self):
        """[FIX-055] Outpaint: the last piece of a margin cut in two saw a corner of the picture alone, and the
        model drew there what the words name once more. Every piece sees a square as large as the first one's."""
        from nyxdiffusion.tools.anatomy import passes

        seen = []

        class Host(FakeHost):
            def repaint(self, image, mask, params, how):
                import numpy as np

                box = passes.crop_box(np.asarray(mask) > 127, int(how.get("padding", 64)))
                seen.append((image.size, mask.getbbox(), how.get("padding", 64), box[2]))
                return FakeHost.repaint(self, image, mask, params, how)

        works = Works(Host(), self.folder)
        # (the picture, the sides, how many passes): portrait and landscape, each way; one pass when nothing is cut.
        for size, sides, passes_made in (((416, 608), {"right": 64}, 2), ((416, 608), {"left": 128}, 2), ((416, 608), {"left": 64, "right": 64}, 4),
                                         ((608, 416), {"top": 128}, 2), ((608, 416), {"bottom": 64}, 2), ((416, 608), {"top": 128}, 1),
                                         ((416, 608), {"right": 256}, 1), ((608, 416), {"left": 128}, 1), ((512, 512), {"bottom": 128}, 1)):
            with self.subTest(size=size, sides=sides):
                works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": size[0], "height": size[1]}})
                self.assertTrue(wait_for(lambda: not works.queue.busy()))
                picture = works.answer_library()[1]["sheets"][0]["pictures"][0]["id"]
                works.answer_mark({"id": picture, "picked": True})
                del seen[:]
                self.assertEqual(works.answer_extend({"id": picture, "sides": sides, "count": 1, "seed": 9})[0], 200)
                self.assertTrue(wait_for(lambda: not works.queue.busy()))
                self.assertEqual(works.answer_jobs()[1]["jobs"][-1]["state"], "done")
                self.assertEqual(len(seen), passes_made)
                for whole, box, padding, side in seen:
                    self.assertGreaterEqual(side, min(whole) - 1, box)
                    if max(box[2] - box[0], box[3] - box[1]) >= min(whole):
                        self.assertEqual(padding, 64)                      # a piece that is long enough is drawn as before

    def test_a_new_try_throws_the_unchosen_variants_away(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        works.answer_repaint({"id": picture["id"], "strokes": self.STROKE, "prompt": "x", "count": 2})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        first = works.answer_jobs()[1]["jobs"][-1]["pictures"]
        works.answer_repaint({"id": picture["id"], "strokes": self.STROKE, "prompt": "y", "count": 1})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([works.library.get(picture_id) for picture_id in first], [None, None])
        self.assertEqual(len(works.answer_jobs()[1]["jobs"][-1]["pictures"]), 1)

    def test_repainting_is_refused_without_a_spot_or_a_description(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        self.assertEqual(works.answer_repaint({"id": "nope", "strokes": self.STROKE, "prompt": "x"})[0], 404)
        self.assertEqual(works.answer_repaint({"id": picture["id"], "strokes": self.STROKE, "prompt": "  "})[0], 400)
        self.assertEqual(works.answer_repaint({"id": picture["id"], "strokes": [], "prompt": "x"})[0], 400)
        status, body = works.answer_repaint({"id": picture["id"], "strokes": self.STROKE, "prompt": "x", "count": 99,
                                             "strength": 7})
        self.assertEqual((status, body["job"]["total"]), (200, 64))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        variant = works.answer_jobs()[1]["jobs"][-1]["pictures"][0]
        self.assertEqual(works.library.get(variant)["params"]["repaint"]["strength"], 1.0)
        # A variant is not a picture to finish, to keep a tool's work for, or to repaint.
        self.assertEqual(works.answer_finish({"ids": [variant]})[0], 400)
        self.assertEqual(works.answer_repaint({"id": variant, "strokes": self.STROKE, "prompt": "x"})[0], 404)
        self.assertEqual(works.answer_promote({"id": "other", "variant": variant})[0], 404)

    def test_the_letter_station_lives_under_the_name_of_nyxdiffusion(self):
        from nyxdiffusion import web

        lettering = web.attach_lettering(self.folder)
        paths = aio_paths(lambda routes: web.add_aiohttp(routes, web.lettering_routes(lettering, Works(FakeHost(), self.folder))))
        self.assertEqual(lettering.SETTINGS_FILE, os.path.join(self.folder, "letter-settings.json"))
        for path in ("/options", "/settings", "/session", "/image/{id}/{which}", "/render"):
            self.assertIn("/nyxdiffusion/letter" + path, paths)
        # A font's file is the server's (fonts.rs): it names the fonts as this list does.
        self.assertNotIn("/nyxdiffusion/letter/font", paths)
        self.assertFalse(any(path.startswith("/comic_lettering") for path in paths))
        options = lettering.options_payload()
        self.assertIn("Comic Relief Bold", options["fonts"])
        # A picture goes in, is lettered, and what the tool holds for it comes out for keeping.
        buffer = io.BytesIO()
        plain = Image.new("RGB", (512, 640), (120, 150, 180))
        plain.save(buffer, "PNG")
        status, session = lettering.answer_upload(buffer.getvalue(), "x.png")
        self.assertEqual(status, 200)
        status, made = lettering.answer_render({"session": session["session"], "text": "Hello there", "settings": {}})
        self.assertEqual((status, made["empty"]), (200, False))
        lettered = lettering.result_image(session["session"])
        self.assertEqual(lettered.size, (512, 640))
        self.assertNotEqual(lettered.convert("RGB").tobytes(), plain.tobytes())
        self.assertIsNone(lettering.result_image("nope"))
        # Its settings are kept in NyxDiffusion's folder.
        self.assertEqual(lettering.answer_settings({"settings": {"font_size": 30}})[0], 200)
        self.assertTrue(os.path.isfile(os.path.join(self.folder, "letter-settings.json")))

    def test_a_comic_page_is_made_of_the_tray_and_kept_as_a_new_picture(self):
        from nyxdiffusion import web

        works = Works(FakeHost(), self.folder)
        lettering = web.attach_lettering(self.folder)
        by_path = dict(((method, path), handler) for method, path, _kind, handler in web.lettering_routes(lettering, works))
        first, second = self.picked(works), self.picked(works)
        # The page's list of pictures is the tray, each in its newest version with no lettering.
        lettered = works.answer_keep({"session": "s", "id": first["id"], "tool": "letter"},
                                     lambda session: Image.new("RGB", (256, 320), (200, 10, 10)))[1]["picture"]
        # The list, its thumbnails and the saved pages are the server's (lib.rs, letter_page_*);
        # Works.page_pictures and lettering.saved_pages stay as what the server is checked against.
        for moved in ("/letter/page/recent", "/letter/page/thumb", "/letter/page/saved"):
            self.assertNotIn(("GET", moved), by_path)
        listed = works.page_pictures()
        self.assertEqual(sorted(entry["path"] for entry in listed),
                         sorted(os.path.normpath(works.library.path(picture["id"])) for picture in (first, second)))
        self.assertNotIn(os.path.normpath(works.library.path(lettered["id"])), [entry["path"] for entry in listed])
        self.assertEqual(sorted(entry["id"] for entry in listed), sorted([first["id"], second["id"]]))
        # A comic page kept in the tray is not offered for a page.
        kept_page = works.library.add(Image.new("RGB", (64, 64)), {"width": 64, "height": 64, "prompt": "", "imported": "Book page 01",
                                                                    "fixed": "letter", "page": {"project": "Book", "number": 1}}, "pagesheet")
        works.library.mark(kept_page["id"], {"picked": True, "station": "done"})
        self.assertEqual(sorted(entry["id"] for entry in works.page_pictures()), sorted([first["id"], second["id"]]))
        works.library.mark(kept_page["id"], {"picked": False})
        # A page kept in its comic says where the pictures of its panels are, and those open again
        # when the engine has forgotten the page ([LETTER-010]); the page's own picture does not.
        opened = by_path[("POST", "/letter/page/open")]({"path": works.library.path(first["id"])})[1]
        doc = {"size": [600, 800], "layout": {"panel": "1"}, "panels": {"1": {"session": opened["session"]}}}
        page = lettering.answer_page_compose({"page": doc})[1]["session"]
        code, saved = by_path[("POST", "/letter/page/export")]({"session": page, "project": "Kept", "number": 1, "doc": doc})
        self.assertEqual((code, list(saved["kept"])), (200, ["1"]))
        self.assertEqual(by_path[("POST", "/letter/page/open")]({"path": saved["kept"]["1"]})[0], 200)
        self.assertEqual(by_path[("POST", "/letter/page/open")]({"path": saved["path"]})[0], 404)
        # [STORAGE-043] A page left open while the library was moved names its pictures by the old folder.
        for path in (works.library.path(first["id"]), saved["kept"]["1"]):
            for before in ("E:\\Old place\\Library\\", "/home/me/Library/"):
                said = before + os.path.relpath(path, self.folder).replace(os.sep, "\\" if "\\" in before else "/")
                code, again = by_path[("POST", "/letter/page/open")]({"path": said})
                self.assertEqual((code, again.get("path")), (200, os.path.normpath(path)), said)
        for path in ("E:\\Old\\images\\nothing.png", "E:\\Old\\images\\..\\..\\x.png", "/a/comic-pages/../../../x.png", "", None):
            self.assertEqual(by_path[("POST", "/letter/page/open")]({"path": path})[0], 404, path)
        # A page without a print size is kept as the tool writes it; one with it says it, and the
        # dots an inch its smallest picture comes to: as many as it has across its panel.
        with open(saved["edit"], encoding="utf-8") as handle:
            plain = json.load(handle)
        self.assertNotIn("print", plain["page"])
        self.assertNotIn("print_dpi", plain)
        page_panel = lettering.get_session(page)["page"]["panels"][0]
        with Image.open(saved["kept"]["1"]) as art:
            sides = art.size
        paper = {"trim": [48, 65], "bleed": 3, "dpi": 300}
        code, saved = by_path[("POST", "/letter/page/export")]({"session": page, "project": "Kept", "number": 1, "doc": dict(doc, **{"print": paper})})
        self.assertEqual(code, 200)
        with open(saved["edit"], encoding="utf-8") as handle:
            printed = json.load(handle)
        self.assertEqual(printed["page"]["print"], paper)
        self.assertEqual(printed["page"]["panels"], plain["page"]["panels"])
        panel = page_panel["rect"]
        self.assertAlmostEqual(printed["print_dpi"], 300 / max((panel[2] - panel[0]) / sides[0], (panel[3] - panel[1]) / sides[1]), delta=1)
        self.assertFalse(os.path.exists(saved["edit"] + ".part"))
        os.utime(saved["edit"], (1, 1))  # the list goes by whole seconds: older than the page saved below
        # Only these files open: nothing from elsewhere on the disk.
        outside = os.path.join(self.folder, "outside.png")
        Image.new("RGB", (64, 64)).save(outside)
        self.assertEqual(by_path[("POST", "/letter/page/open")]({"path": outside})[0], 404)
        opened = [by_path[("POST", "/letter/page/open")]({"path": entry["path"]})[1] for entry in listed]
        layout = {"split": "cols", "sizes": [1, 1], "children": [{"panel": "a"}, {"panel": "b"}]}
        status, page = by_path[("POST", "/letter/page/compose")]({"page": {"size": [800, 600], "layout": layout, "panels": {
            "a": {"session": opened[0]["session"]}, "b": {"session": opened[1]["session"]}}}})
        self.assertEqual(status, 200)
        self.assertEqual(by_path[("GET", "/letter/thumb/{id}")]({"id": page["session"]})[2], "image/jpeg")
        # Saved into the data folder, and listed there to be opened again.
        status, saved = by_path[("POST", "/letter/page/export")]({"session": page["session"], "project": "Book", "number": 2,
                                                                  "doc": {"size": [800, 600], "layout": layout, "panels": {}}})
        self.assertEqual(status, 200)
        self.assertEqual(os.path.dirname(saved["path"]), os.path.join(self.folder, "letter", "comic-pages", "Book"))
        self.assertEqual(lettering.saved_pages(os.path.join(self.folder, "letter"))[0]["number"], 2)
        # Kept, the page is a new picture of its own in the tray, done; the pictures it was made of stay as they were.
        status, kept = by_path[("POST", "/letter/page/keep")]({"session": page["session"], "name": "Book page 02"})
        self.assertEqual(status, 200)
        self.assertEqual((kept["picture"]["width"], kept["picture"]["height"]), (800, 600))
        entry = [one for one in kept["tray"] if one["id"] == kept["picture"]["id"]][0]
        self.assertEqual((entry["station"], entry["params"]["imported"]), ("done", "Book page 02"))
        self.assertNotIn(kept["picture"]["sheet"], (first["sheet"], second["sheet"]))
        self.assertEqual(len(kept["tray"]), 3)
        # Kept with where it is saved, the page is not offered for another page.
        status, again = by_path[("POST", "/letter/page/keep")]({"session": page["session"], "name": "Book page 02",
                                                                "page": {"project": "Book", "number": 2}})
        self.assertEqual(status, 200)
        listed = works.page_pictures()
        self.assertEqual(len(listed), 3)                               # the two pictures and the page kept before
        self.assertNotIn(again["picture"]["id"], [entry["id"] for entry in listed])
        self.assertEqual(again["picture"]["params"]["page"], {"project": "Book", "number": 2})
        self.assertNotIn("page", kept["picture"]["params"])           # kept with no page: a picture only
        named = by_path[("POST", "/letter/page/keep")]({"session": page["session"], "page": {"project": "My book!", "number": 7}})
        self.assertEqual(named[1]["picture"]["params"]["page"], {"project": "My_book", "number": 7})
        for wrong in (0, 1000, "3", True):
            status, refused = by_path[("POST", "/letter/page/keep")]({"session": page["session"], "page": {"project": "Book", "number": wrong}})
            self.assertEqual((status, refused["error"]), (400, "The page number is 1 to 999."))
        self.assertEqual(by_path[("POST", "/letter/page/keep")]({"session": "gone"})[0], 404)
        # Spec files name a path on the host's machine: read only from that machine.
        specs = by_path[("POST", "/letter/page/specs")]
        self.assertEqual(specs({"folder": self.folder, web.CLIENT: "192.168.1.20"})[0], 403)
        self.assertEqual(specs({"folder": self.folder, web.CLIENT: "127.0.0.1"})[0], 200)
        self.assertEqual(by_path[("POST", "/letter/page/import")]({"path": "x.txt", web.CLIENT: "10.0.0.2"})[0], 403)

    def test_a_lettered_picture_is_lettered_anew_from_the_clean_one(self):
        works = Works(FakeHost(), self.folder)
        picture = self.picked(works)
        self.assertEqual(works.answer_library()[1]["tray"][0]["clean"], picture["id"])
        image = Image.new("RGB", (256, 320), (10, 200, 10))
        fixed = works.answer_keep({"session": "s", "id": picture["id"], "tool": "text"}, lambda session: image)[1]
        self.assertEqual((fixed["tray"][0]["clean"], fixed["tray"][0]["station"]), (fixed["picture"]["id"], "letter"))
        lettered = works.answer_keep({"session": "s", "id": picture["id"], "tool": "letter"}, lambda session: image)[1]
        entry = lettered["tray"][0]
        # The lettered one is what the tray shows; the one before it is what is lettered again.
        self.assertEqual((entry["final"], entry["clean"], entry["station"]),
                         (lettered["picture"]["id"], fixed["picture"]["id"], "done"))

    def test_the_text_tool_lives_under_the_name_of_nyxdiffusion(self):
        from nyxdiffusion import web

        textfix = web.attach_textfix(self.folder)
        paths = aio_paths(lambda routes: textfix.register_aiohttp(routes, FakeHost().text()))
        self.assertEqual(textfix.PREFIX, "/nyxdiffusion/text")
        self.assertEqual(textfix.SETTINGS_FILE, os.path.join(self.folder, "text-settings.json"))
        self.assertEqual(textfix.PRESETS_FILE, os.path.join(self.folder, "text-presets.json"))
        for path in ("/options", "/session", "/pick", "/find", "/preview", "/blend", "/apply", "/undo", "/settings", "/font"):
            self.assertIn("/nyxdiffusion/text" + path, paths)
        self.assertFalse(any(path.startswith("/text_fix") for path in paths))
        # Its fonts are the ones that come with NyxDiffusion.
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        from nyxdiffusion.tools.textfix import fonts
        self.assertEqual(fonts.BUNDLED_DIR, os.path.join(root, "fonts", "bundled"))
        bundled = [path for path in fonts.list_fonts().values() if path.startswith(fonts.BUNDLED_DIR)]
        self.assertGreaterEqual(len(bundled), 10)
        options = textfix.answer_options(FakeHost().text())[1]
        self.assertEqual((options["host"], options["canBlend"]), ("fake", True))
        self.assertGreaterEqual(len(options["fonts"]), 10)
        # A picture goes in, and what the tool holds for it comes out for keeping.
        buffer = io.BytesIO()
        Image.new("RGB", (256, 256), (90, 90, 90)).save(buffer, "PNG")
        status, session = textfix.answer_upload(buffer.getvalue(), "x.png")
        self.assertEqual(status, 200)
        self.assertEqual(textfix.result_image(session["session"]).size, (256, 256))
        self.assertIsNone(textfix.result_image("nope"))

    def test_fix_026_a_new_search_leaves_the_lines_where_they_are(self):
        """[FIX-026] A line made of a found area holds its number: another search gives the number to no
        other area, and a pick gives the area that is found now."""
        from nyxdiffusion import web

        textfix = web.attach_textfix(self.folder)

        class Area(object):
            def __init__(self, x):
                self.x = x

            def contains(self, x, y):
                return self.x <= x < self.x + 50

        buffer = io.BytesIO()
        Image.new("RGB", (400, 100), (90, 90, 90)).save(buffer, "PNG")
        found = [[Area(0), Area(100)], [Area(200), Area(0), Area(300)], [Area(200)]]
        find = textfix.POSTS["/find"]
        with mock.patch.object(textfix, "find_text", lambda rgb: found.pop(0)), \
                mock.patch.object(textfix, "describe", lambda area: {"x": area.x}), \
                mock.patch.object(textfix, "reading_for", lambda rgb, area: ""):
            session = textfix.answer_upload(buffer.getvalue(), "x.png")[1]["session"]
            pick = lambda x: textfix.answer_pick({"session": session, "x": x, "y": 5})[1]
            self.assertEqual(pick(110), {"recipe": {"found": 1}, "selection": {"x": 100}, "reading": ""})
            self.assertEqual(pick(10)["recipe"], {"found": 0})
            answer = find({"session": session, "keep": [1]})[1]
            # The line at 100 keeps its number; the others are of the new search.
            self.assertEqual(answer, {"found": [{"x": 200}, {"x": 100}, {"x": 0}, {"x": 300}], "held": [1]})
            line = {"items": [{"recipe": {"found": 1}, "text": ""}, {"recipe": {"found": 0}, "text": ""}], "session": session}
            self.assertEqual(textfix.answer_resolve(line)[1]["selections"], [{"x": 100}, {"x": 200}])
            self.assertEqual(pick(210)["recipe"], {"found": 0})
            self.assertEqual(pick(10), {"recipe": {"found": 2}, "selection": {"x": 0}, "reading": ""})
            # Found again in the same place: the number is that area's, and holds nothing else.
            answer = find({"session": session, "keep": [0, "x", 99]})[1]
            self.assertEqual(answer, {"found": [{"x": 200}], "held": []})
        self.assertEqual(find({"session": "nope"})[0], 404)


if __name__ == "__main__":
    unittest.main()


class CardsTest(Temp):
    sheet = SecondStepTest.sheet

    def packs(self):
        """Two packs with a card of the same name and different content."""
        styles = os.path.join(self.folder, "styles")
        os.makedirs(styles)
        with io.open(os.path.join(styles, "one.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write("name,prompt,negative_prompt,description,category\n"
                         "SCENE_Park,\"park, trees, blue sky\",\"indoors\",A sunny park,SCENE\n"
                         "CLOTHES_Coat,\"red coat, (scarf:1.2)\",\"trees\",A coat,CLOTHES\n"
                         "BASE_Frame,\"masterpiece, {prompt}, absurdres\",\"\",Wraps the prompt,BASE\n"
                         "BASE_Anti,,\"blurry, indoors\",Negative only,BASE\n")
        with io.open(os.path.join(styles, "two.csv"), "w", encoding="utf-8-sig", newline="") as handle:
            handle.write("SCENE_Park,night park,,\nplain-name,rain,,\nlonely,fog\n")
        return styles

    def test_packs_are_read_by_the_rules_of_style_grid(self):
        works = Works(FakeHost(), self.folder, self.packs())
        packs = works.answer_cards()[1]
        self.assertEqual([(pack["source"], pack["count"]) for pack in packs["packs"]], [("one.csv", 4), ("two.csv", 3)])
        self.assertEqual(packs["packs"][0]["categories"][0], {"name": "BASE", "count": 2})
        # A pack with no header and no category column: the category is read from the name.
        found = works.answer_cards_find({"source": "two.csv"})[1]
        self.assertEqual(sorted((card["category"], card["title"]) for card in found["cards"]),
                         [("SCENE", "Park"), ("Two", "lonely"), ("plain", "name")])
        # The cards of an answer stand in groups, by pack and in a pack by category, by the
        # alphabet; a group is named once, with how many it has
        # and how many of those have no picture.
        grouped = works.answer_cards_find({})[1]
        self.assertEqual([(card["source"], card["name"]) for card in grouped["cards"][:4]],
                         [("one.csv", "BASE_Frame"), ("one.csv", "BASE_Anti"), ("one.csv", "CLOTHES_Coat"), ("one.csv", "SCENE_Park")])
        self.assertEqual(grouped["groups"][:3], [{"source": "one.csv", "category": "BASE", "count": 2, "without": 2},
                                                 {"source": "one.csv", "category": "CLOTHES", "count": 1, "without": 1},
                                                 {"source": "one.csv", "category": "SCENE", "count": 1, "without": 1}])
        self.assertEqual(sum(group["count"] for group in grouped["groups"]), grouped["total"])
        # The same name in two packs is two cards.
        self.assertEqual(works.cards.get("one.csv", "SCENE_Park")["prompt"], "park, trees, blue sky")
        self.assertEqual(works.cards.get("two.csv", "SCENE_Park")["prompt"], "night park")
        self.assertIsNone(works.cards.get("three.csv", "SCENE_Park"))
        search = works.answer_cards_find({"q": "sunny PARK"})[1]
        self.assertEqual([(card["source"], card["name"]) for card in search["cards"]], [("one.csv", "SCENE_Park")])
        self.assertEqual(works.answer_cards_find({"category": "SCENE"})[1]["total"], 2)

    def test_a_text_and_cards_give_one_prompt(self):
        works = Works(FakeHost(), self.folder, self.packs())
        picks = [{"source": "one.csv", "name": "SCENE_Park"}, {"source": "one.csv", "name": "CLOTHES_Coat"},
                 {"source": "gone.csv", "name": "x"}, {"source": "one.csv", "name": "SCENE_Park"}]
        made = works.answer_compose({"prompt": "1girl, scarf, Park", "negative": "blurry", "cards": picks})[1]
        # In order, each tag once; the weight of a tag said twice is the higher one.
        self.assertEqual(made["prompt"], "1girl, (scarf:1.2), Park, trees, blue sky, red coat")
        # "trees" is in the prompt, so it is not held against it.
        self.assertEqual((made["negative"], made["dropped"]), ("blurry, indoors", ["trees"]))
        self.assertEqual([card["name"] for card in made["used"]], ["SCENE_Park", "CLOTHES_Coat"])
        framed = works.answer_compose({"prompt": "1girl", "cards": [{"source": "one.csv", "name": "BASE_Frame"}]})[1]
        self.assertEqual(framed["prompt"], "masterpiece, 1girl, absurdres")
        # With no cards the texts stay as they were written.
        plain = works.answer_compose({"prompt": "a cat,  a cat", "negative": "a cat", "cards": []})[1]
        self.assertEqual((plain["prompt"], plain["negative"]), ("a cat,  a cat", "a cat"))

    def test_a_sheet_is_made_with_the_cards_and_names_them(self):
        works = Works(FakeHost(), self.folder, self.packs())
        picks = [{"source": "one.csv", "name": "SCENE_Park"}, {"source": "one.csv", "name": "BASE_Anti"}]
        pictures = self.sheet(works, prompt="1girl", negative="text", cards=picks)
        params = pictures[0]["params"]
        self.assertEqual((params["prompt"], params["negative"]), ("1girl, park, trees, blue sky", "text, indoors, blurry"))
        self.assertEqual(params["cards"], picks)
        # The form gets back the text as it was written, with the cards beside it.
        settings = works.settings()
        self.assertEqual((settings["prompt"], settings["negative"], settings["cards"]), ("1girl", "text", picks))
        # The picture says the whole prompt of itself.
        with Image.open(works.library.path(pictures[0]["id"])) as image:
            self.assertTrue(image.info["parameters"].startswith("1girl, park, trees, blue sky\nNegative prompt: text, indoors, blurry"))
        # More like it is made with that prompt as it is, not with the cards a second time.
        status, body = works.answer_sheet({"like": {"id": pictures[0]["id"], "strength": 0.3, "count": 1}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        like = works.answer_library()[1]["sheets"][0]["pictures"][0]["params"]
        self.assertEqual((status, like["prompt"], like["cards"]), (200, params["prompt"], picks))

    def test_cards_alone_are_enough_and_nothing_is_not(self):
        works = Works(FakeHost(), self.folder, self.packs())
        self.assertEqual(works.answer_sheet({"request": {"prompt": " ", "cards": []}})[0], 400)
        # A card that only holds things back says nothing of what to show.
        self.assertEqual(works.answer_sheet({"request": {"prompt": "", "cards": [{"source": "one.csv", "name": "BASE_Anti"}]}})[0], 400)
        pictures = self.sheet(works, prompt="", cards=[{"source": "two.csv", "name": "SCENE_Park"}])
        self.assertEqual(pictures[0]["params"]["prompt"], "night park")


class AxesTest(Temp):
    packs = CardsTest.packs

    def matrix(self, works, **body):
        request = dict({"prompt": "1girl", "seed": 7, "width": 256, "height": 320, "count": 5}, **body.pop("request", {}))
        status, answer = works.answer_matrix(dict(body, request=request))
        self.assertEqual(status, 200, answer)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        sheet = works.answer_library()[1]["sheets"][0]
        self.assertEqual(sheet["id"], answer["sheet"])
        return sheet["pictures"]

    def test_two_axes_give_every_pair_with_one_seed(self):
        works = Works(FakeHost(), self.folder, self.packs())
        pictures = self.matrix(works, x={"kind": "text", "values": "rain\n-\n\nRAIN\nsnow"}, y={"kind": "cfg", "values": ["4", 7.5, "x"]})
        self.assertEqual(len(pictures), 6)  # three texts by two settings, whatever "count" says
        first = pictures[0]["params"]["matrix"]
        self.assertEqual((first["xname"], first["xs"], first["yname"], first["ys"]), ("Text", ["rain", "\u2014", "snow"], "CFG", ["4", "7.5"]))
        seen = [(p["params"]["matrix"]["x"], p["params"]["matrix"]["y"], p["params"]["prompt"], p["params"]["cfg"], p["params"]["seed"])
                for p in pictures]
        self.assertEqual(seen, [(0, 0, "1girl, rain", 4.0, 7), (1, 0, "1girl", 4.0, 7), (2, 0, "1girl, snow", 4.0, 7),
                                (0, 1, "1girl, rain", 7.5, 7), (1, 1, "1girl", 7.5, 7), (2, 1, "1girl, snow", 7.5, 7)])

    def test_three_axes_give_a_plot_for_each_value_of_the_third(self):
        works = Works(FakeHost(), self.folder, self.packs())
        pictures = self.matrix(works, x={"kind": "steps", "values": "10\n20"}, y={"kind": "text", "values": "coat"},
                               z={"kind": "text", "values": "-\nrain\nsnow"})
        self.assertEqual(len(pictures), 6)
        first = pictures[0]["params"]["matrix"]
        self.assertEqual((first["zname"], first["zs"]), ("Text", [u"\u2014", "rain", "snow"]))
        self.assertEqual([(p["params"]["matrix"]["z"], p["params"]["matrix"]["x"], p["params"]["prompt"]) for p in pictures],
                         [(0, 0, "1girl, coat"), (0, 1, "1girl, coat"), (1, 0, "1girl, coat, rain"), (1, 1, "1girl, coat, rain"),
                          (2, 0, "1girl, coat, snow"), (2, 1, "1girl, coat, snow")])
        # What a place changes, for the page to put into the form.
        self.assertEqual(pictures[3]["params"]["matrix"]["set"], [{"steps": 20}, {"text": "coat"}, {"text": "rain"}])
        # A plot of two axes says nothing of a third; an empty axis between two is passed over.
        pictures = self.matrix(works, x={"kind": "steps", "values": "10"}, y=None, z={"kind": "cfg", "values": "3\n4"})
        self.assertNotIn("zs", pictures[0]["params"]["matrix"])
        self.assertEqual(pictures[0]["params"]["matrix"]["ys"], ["3", "4"])

    def test_prompt_s_r_scheduler_checkpoint_and_seed(self):
        works = Works(FakeHost(), self.folder, self.packs())
        # In the words of the styles and in the negative as well, as A1111 does.
        picks = [{"source": "two.csv", "name": "SCENE_Park"}]
        pictures = self.matrix(works, request={"prompt": "a cat at night", "negative": "night sky", "cards": picks},
                               x={"kind": "replace", "values": "night\nnoon\nNight\nnoon"})
        self.assertEqual([(p["params"]["prompt"], p["params"]["negative"], p["params"]["own"]["prompt"]) for p in pictures],
                         [("a cat at night, night park", "night sky", "a cat at night"), ("a cat at noon, noon park", "noon sky", "a cat at noon"),
                          ("a cat at Night, Night park", "Night sky", "a cat at Night")])
        self.assertEqual(pictures[0]["params"]["matrix"]["xname"], "Prompt S/R")
        names = works.host.schedulers()[:2]
        pictures = self.matrix(works, x={"kind": "scheduler", "values": names}, y={"kind": "model", "values": "fake-b\nfake-a\nfake-b"})
        self.assertEqual([(p["params"]["scheduler"], p["params"]["model"]) for p in pictures],
                         [(names[0], "fake-b"), (names[1], "fake-b"), (names[0], "fake-a"), (names[1], "fake-a")])
        pictures = self.matrix(works, x={"kind": "seed", "values": "5\n-1\n5\n99999999999999999999"})
        seeds = [p["params"]["seed"] for p in pictures]
        self.assertEqual((len(seeds), seeds[0], seeds[2]), (3, 5, 2 ** 64 - 1))
        self.assertEqual(pictures[1]["params"]["matrix"]["xs"][1], str(seeds[1]))
        # [GEN-093] Digit for digit, as text and as a number: a float would end in 9551488 and 616.
        pictures = self.matrix(works, x={"kind": "seed", "values": ["12345678901234567890", 18446744073709551557, " 9007199254740993 ", "9" * 5000]})
        self.assertEqual([p["params"]["seed"] for p in pictures], [12345678901234567890, 18446744073709551557, 9007199254740993])
        self.assertGreaterEqual(seeds[1], 0)

    def test_a_plot_whose_value_is_gone_is_refused_and_names_it(self):
        """[PLOT-005] A checkpoint, LoRA or style of an axis that was gone was left out in silence: the missing pictures went under the wrong headings, New seed made a smaller plot."""
        works = Works(FakeHost(), self.folder, self.packs())
        here, park, gone = works.host.models()[0], {"source": "one.csv", "name": "SCENE_Park"}, {"source": "one.csv", "name": "SCENE_Gone"}
        steps = {"kind": "steps", "values": "10\n20"}
        for name, axis, cards in (("gone.safetensors", {"kind": "model", "values": [here, "gone.safetensors"]}, []),
                                  ("Gone sampler", {"kind": "sampler", "values": "Euler\nGone sampler"}, []),
                                  ("Gone schedule", {"kind": "scheduler", "values": [works.host.schedulers()[0], "Gone schedule"]}, []),
                                  ("gone_lora", {"kind": "lora", "lora": "gone_lora", "values": "0.5\n1"}, []),
                                  ("gone option", {"kind": "sampling", "values": "-\ngone option"}, []),
                                  ("SCENE_Gone", {"kind": "cards", "category": "SCENE"}, [park, gone]),
                                  ("SCENE_Gone", {"kind": "without"}, [park, gone])):
            for more in ({}, {"sheet": "a" * 32, "places": [[1, 1, 0]]}):
                status, answer = works.answer_matrix(dict(more, request={"prompt": "1girl", "seed": 7, "cards": cards}, x=axis, y=steps))
                self.assertEqual(status, 400, (axis, more))
                self.assertIn("“%s”" % name, answer["error"])
        # A style that is gone and on no axis hinders only what is made into a plot that had it.
        ask = lambda **more: works.answer_matrix(dict(more, request={"prompt": "1girl", "seed": 7, "cards": [park, gone]}, x=steps))[0]  # noqa: E731
        self.assertEqual((ask(sheet="a" * 32, places=[[1, 0, 0]]), ask()), (400, 200))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))

    def test_the_pictures_a_plot_lacks_are_made_into_it(self):
        works = Works(FakeHost(), self.folder, self.packs())
        whole = {"x": {"kind": "steps", "values": "10\n20"}, "z": {"kind": "cfg", "values": "3\n4"}, "y": {"kind": "text", "values": "a\nb"}}
        request = {"prompt": "1girl", "seed": 7, "width": 256, "height": 320}
        status, answer = works.answer_matrix(dict(whole, request=request, sheet="a" * 32, places=[[1, 0, 1], [0, 1, 0]]))
        self.assertEqual((status, answer["sheet"], answer["seed"]), (200, "a" * 32, 7))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        status, answer = works.answer_matrix(dict(whole, request=request, sheet="a" * 32, places=[[0, 0, 0]]))
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        sheets = works.answer_library()[1]["sheets"]
        self.assertEqual([sheet["id"] for sheet in sheets], ["a" * 32])
        self.assertEqual(sorted((p["params"]["steps"], p["params"]["prompt"], p["params"]["cfg"]) for p in sheets[0]["pictures"]),
                         [(10, "1girl, a", 3.0), (10, "1girl, b", 3.0), (20, "1girl, a", 4.0)])
        for places in ([], [[9, 9, 9]], [["x"]], ["x"]):
            self.assertEqual(works.answer_matrix(dict(whole, request=request, sheet="a" * 32, places=places))[0], 400, places)
        # A name that is no sheet's: a plot of its own, whole.
        status, answer = works.answer_matrix(dict(whole, request=request, sheet="../x", places=[[0, 0, 0]]))
        self.assertEqual(status, 200)
        self.assertNotEqual(answer["sheet"], "../x")
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(len(works.answer_library()[1]["sheets"][0]["pictures"]), 8)

    def test_the_cards_of_a_category_take_turns(self):
        works = Works(FakeHost(), self.folder, self.packs())
        picks = [{"source": "one.csv", "name": "SCENE_Park"}, {"source": "one.csv", "name": "CLOTHES_Coat"},
                 {"source": "two.csv", "name": "SCENE_Park"}]
        pictures = self.matrix(works, request={"cards": picks}, x={"kind": "cards", "category": "SCENE"})
        self.assertEqual([p["params"]["matrix"]["xs"] for p in pictures][0], ["Park", "Park"])
        # The headings know their cards, by pack and name; the other axis is not a card axis.
        self.assertEqual(pictures[0]["params"]["matrix"]["xcards"], [picks[0], picks[2]])
        self.assertNotIn("ycards", pictures[0]["params"]["matrix"])
        # The coat is in both; each scene is in one.
        self.assertEqual([p["params"]["prompt"] for p in pictures],
                         ["1girl, park, trees, blue sky, red coat, (scarf:1.2)", "1girl, red coat, (scarf:1.2), night park"])
        self.assertEqual([p["params"]["cards"] for p in pictures], [picks[:2], picks[1:]])
        # The form keeps all the cards.
        self.assertEqual(works.settings()["cards"], picks)

    def test_each_card_left_out_in_turn(self):
        works = Works(FakeHost(), self.folder, self.packs())
        picks = [{"source": "one.csv", "name": "SCENE_Park"}, {"source": "one.csv", "name": "CLOTHES_Coat"}]
        pictures = self.matrix(works, request={"cards": picks}, x={"kind": "without"})
        matrix = pictures[0]["params"]["matrix"]
        self.assertEqual((matrix["xname"], matrix["xs"]), ("Styles left out", ["All styles", "Without Park", "Without Coat"]))
        self.assertEqual(matrix["xcards"], [None, picks[0], picks[1]])
        self.assertEqual([p["params"]["cards"] for p in pictures], [picks, picks[1:], picks[:1]])
        self.assertEqual([p["params"]["prompt"] for p in pictures],
                         ["1girl, park, trees, blue sky, red coat, (scarf:1.2)", "1girl, red coat, (scarf:1.2)", "1girl, park, trees, blue sky"])
        self.assertEqual(len(set(p["params"]["seed"] for p in pictures)), 1)
        # One card leaves nothing to compare.
        self.assertEqual(works.answer_matrix({"request": {"prompt": "a cat", "cards": picks[:1]}, "x": {"kind": "without"}})[0], 400)

    def test_the_emotions_of_one_character(self):
        works = Works(FakeHost(), self.folder, self.packs())
        pictures = self.matrix(works, x={"kind": "emotions", "values": "happy\nAngry\nhappy\nwistful"})
        matrix = pictures[0]["params"]["matrix"]
        self.assertEqual((matrix["xname"], matrix["xs"]), ("Emotion", ["happy", "Angry", "wistful"]))
        # A known emotion brings what draws it; another line goes in as written.
        self.assertEqual([p["params"]["prompt"] for p in pictures],
                         ["1girl, happy, smiling", "1girl, angry, furrowed brows, clenched teeth", "1girl, wistful"])
        self.assertEqual(len(set(p["params"]["seed"] for p in pictures)), 1)
        self.assertEqual(works.answer_options()[1]["axes"]["emotions"][:3], ["neutral", "happy", "laughing"])

    def test_a_lora_at_several_weights(self):
        from nyxdiffusion.axes import with_lora_weight

        self.assertEqual(with_lora_weight("1girl, <lora:example_style:0.8>, smile", "example_style", 0.3),
                         "1girl, <lora:example_style:0.3>, smile")
        self.assertEqual(with_lora_weight("1girl, <LoRA:Example_Style:0@0,1@1>", "example_style", 1), "1girl, <lora:example_style:1>")
        self.assertEqual(with_lora_weight("1girl,", "example_style", 0.5), "1girl, <lora:example_style:0.5>")
        works = Works(FakeHost(), self.folder, self.packs())
        pictures = self.matrix(works, x={"kind": "lora", "lora": "example_style", "values": "0\n0.5\n1\n1\nx\n9"})
        self.assertEqual(pictures[0]["params"]["matrix"]["xname"], "LoRA example_style")
        self.assertEqual(pictures[0]["params"]["matrix"]["xs"], ["0", "0.5", "1", "3"])
        self.assertEqual([p["params"]["prompt"] for p in pictures],
                         ["1girl, <lora:example_style:%s>" % weight for weight in ("0", "0.5", "1", "3")])
        self.assertEqual(len(set(p["params"]["seed"] for p in pictures)), 1)
        ask = lambda **body: works.answer_matrix(dict(body, request={"prompt": "a cat"}))[0]  # noqa: E731
        self.assertEqual(ask(x={"kind": "lora", "lora": "not_a_lora", "values": [0.5, 1]}), 400)
        self.assertEqual(ask(x={"kind": "lora", "lora": "example_style", "values": "x"}), 400)

    def test_a_lora_on_some_blocks_only(self):
        class BlocksHost(FakeHost):
            def lora_blocks(self):
                return True

        packs = self.packs()
        works = Works(BlocksHost(), self.folder, packs)
        request = {"prompt": "1girl, <lora:example_style:0.7>"}
        pictures = self.matrix(works, request=request, x={"kind": "lora_blocks", "lora": "example_style", "values": "all\nNOSTYLE\nstyle\nx\nSTYLE"})
        first = pictures[0]["params"]["matrix"]
        self.assertEqual((first["xname"], first["xs"]), ("Blocks of example_style", ["All of it", "Without its style", "Its style only"]))
        self.assertEqual([p["params"]["prompt"] for p in pictures],
                         ["1girl, <lora:example_style:0.7>", "1girl, <lora:example_style:0.7:lbw=NOSTYLE>", "1girl, <lora:example_style:0.7:lbw=STYLE>"])
        # With its weight on the other axis, each picture has both.
        pictures = self.matrix(works, request=request, x={"kind": "lora_blocks", "lora": "example_style", "values": "STYLE"},
                               y={"kind": "lora", "lora": "example_style", "values": "0.5\n1"})
        self.assertEqual([p["params"]["prompt"] for p in pictures],
                         ["1girl, <lora:example_style:0.5:lbw=STYLE>", "1girl, <lora:example_style:1:lbw=STYLE>"])
        # Block weights that cannot be read are refused before the sheet.
        status, body = works.answer_sheet({"request": {"prompt": "a cat, <lora:example_style:1:lbw=1,0>"}})
        self.assertEqual(status, 400)
        self.assertIn("12, 17, 20 or 26", body["error"])
        # A host that does not put them on itself leaves the tag to the A1111 family's extension
        # (its own presets too), and has no such axis.
        other = Works(FakeHost(), self.folder, packs)
        self.assertEqual(other.answer_sheet({"request": {"prompt": "a cat, <lora:example_style:1:lbw=MIDD>"}})[0], 200)
        self.assertTrue(wait_for(lambda: not other.queue.busy()))
        self.assertEqual(other.answer_matrix({"request": {"prompt": "a cat"}, "x": {"kind": "lora_blocks", "lora": "example_style", "values": "STYLE"}})[0], 400)

    def test_a_sampling_option_off_and_at_several_strengths(self):
        works = Works(FakeHost(), self.folder, self.packs())
        # One option's setting: "off", numbers kept in its limits, "on" as the request has it.
        request = {"sampling": {"pag": {"scale": 2}, "apg": True}}
        pictures = self.matrix(works, request=request, x={"kind": "sampling", "option": "pag", "values": "off\n1\n5\n5\n500\non\nx"})
        first = pictures[0]["params"]["matrix"]
        self.assertEqual((first["xname"], first["xs"]), ("PAG scale", ["off", "1", "5", "100", "on"]))
        options = [p["params"].get("sampling") for p in pictures]
        self.assertEqual([sorted(one) for one in options], [["apg"], ["apg", "pag"], ["apg", "pag"], ["apg", "pag"], ["apg", "pag"]])
        self.assertEqual([one["pag"]["scale"] for one in options[1:]], [1.0, 5.0, 100.0, 2.0])
        self.assertEqual(len(set(p["params"]["seed"] for p in pictures)), 1)
        # Options side by side, by key or label, each at the request's settings or its defaults;
        # "-" is the request as it is. An option with no number to vary goes off and on.
        status, answer = works.answer_matrix({"request": {"prompt": "1girl", "seed": 3, "sampling": {"freeu": {"b1": 1.1}}},
                                              "x": {"kind": "sampling", "values": ["-", "FreeU", "pag", "PAG"]},
                                              "y": {"kind": "sampling", "option": "tcfg", "values": "off\non\n3"}})
        self.assertEqual(status, 200, answer)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        sheet = [s for s in works.answer_library()[1]["sheets"] if s["id"] == answer["sheet"]][0]["pictures"]
        self.assertEqual((sheet[0]["params"]["matrix"]["xs"], sheet[0]["params"]["matrix"]["ys"]), (["—", "FreeU", "PAG"], ["off", "on"]))
        made = [(p["params"]["matrix"]["x"], p["params"]["matrix"]["y"], sorted(p["params"].get("sampling") or {})) for p in sheet]
        self.assertEqual(sorted(made), [(0, 0, ["freeu"]), (0, 1, ["freeu", "tcfg"]), (1, 0, ["freeu"]), (1, 1, ["freeu", "tcfg"]),
                                        (2, 0, ["freeu", "pag"]), (2, 1, ["freeu", "pag", "tcfg"])])
        self.assertEqual(set(p["params"]["sampling"]["freeu"]["b1"] for p in sheet), {1.1})
        # A picture the request turns nothing on in carries no sampling options at all.
        pictures = works.answer_matrix({"request": {"prompt": "1girl", "sampling": {"sag": True}},
                                        "x": {"kind": "sampling", "option": "sag", "values": "off\n0.5"}})
        self.assertEqual(pictures[0], 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        sheet = [s for s in works.answer_library()[1]["sheets"] if s["id"] == pictures[1]["sheet"]][0]["pictures"]
        self.assertEqual(sorted(("sampling" in p["params"], p["params"]["matrix"]["x"]) for p in sheet), [(False, 0), (True, 1)])
        # "off" on one axis wins over a setting of the same option on the other, whichever is x.
        for x, y in (("off\n0.5", "1\n2"), ("1\n2", "off\n0.5")):
            status, answer = works.answer_matrix({"request": {"prompt": "1girl"},
                                                  "x": {"kind": "sampling", "option": "sag", "values": x},
                                                  "y": {"kind": "sampling", "option": "sag", "setting": "blur_sigma", "values": y}})
            self.assertEqual(status, 200, answer)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            sheet = [s for s in works.answer_library()[1]["sheets"] if s["id"] == answer["sheet"]][0]["pictures"]
            off = [p for p in sheet if "off" in (p["params"]["matrix"]["xs"][p["params"]["matrix"]["x"]],
                                                  p["params"]["matrix"]["ys"][p["params"]["matrix"]["y"]])]
            self.assertEqual((len(off), [p["params"].get("sampling") for p in off]), (2, [None, None]))
        # What cannot be is refused: no such option or setting value, and an option that does not
        # go with the rest of a picture's request.
        ask = lambda **body: works.answer_matrix(dict(body, request=body.pop("request", {"prompt": "a cat"})))[0]  # noqa: E731
        self.assertEqual(ask(x={"kind": "sampling", "option": "nope", "values": "1"}), 400)
        self.assertEqual(ask(x={"kind": "sampling", "values": "nope\nx"}), 400)
        bounded = {"prompt": "a cat", "regions": {"prompts": ["red hair", "blonde hair"], "bound": 2.0}}
        self.assertEqual(ask(request=bounded, x={"kind": "sampling", "values": "-\npag"}), 400)
        self.assertEqual(ask(request=bounded, x={"kind": "sampling", "values": "-\napg"}), 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))

    def test_axes_that_cannot_be_are_refused(self):
        works = Works(FakeHost(), self.folder, self.packs())
        ask = lambda **body: works.answer_matrix(dict(body, request={"prompt": "a cat"}))[0]  # noqa: E731
        self.assertEqual(ask(), 400)
        self.assertEqual(ask(x={"kind": "text", "values": "\n \n"}), 400)
        self.assertEqual(ask(x={"kind": "sampler", "values": ["No such"]}), 400)
        self.assertEqual(ask(x={"kind": "cards", "category": "SCENE"}), 400)  # no cards of it in the request
        self.assertEqual(ask(x={"kind": "steps", "values": [10, 20]}, y={"kind": "steps", "values": [30]}), 400)
        # The first and the third axis are held against each other too.
        self.assertEqual(ask(x={"kind": "steps", "values": [10, 20]}, y={"kind": "cfg", "values": [3]}, z={"kind": "steps", "values": [30]}), 400)
        many = [str(n) for n in range(10, 61)]
        self.assertEqual(ask(x={"kind": "steps", "values": many}, y={"kind": "cfg", "values": [str(n) for n in range(2, 23)]}), 400)
        self.assertEqual(ask(x={"kind": "scheduler", "values": "No such"}), 400)
        self.assertEqual(ask(x={"kind": "model", "values": "No such"}), 400)
        self.assertEqual(ask(x={"kind": "seed", "values": "x"}), 400)
        # Prompt S/R: one value replaces nothing, and what it looks for has to be there.
        self.assertEqual(ask(x={"kind": "replace", "values": "cat"}), 400)
        self.assertEqual(ask(x={"kind": "replace", "values": "bird\ndog"}), 400)
        self.assertEqual(ask(x={"kind": "replace", "values": "cat\ndog"}, y={"kind": "replace", "values": "cat\nfox"}), 400)
        # One axis is enough, and it may be given as the second.
        self.assertEqual(ask(y={"kind": "sampler", "values": ["Euler", "Euler a", "Euler"]}), 200)
        # The checks of a plain sheet hold for every picture of it: a LoRA over the steps it
        # cannot read, and a second checkpoint with what does not go with it.
        sampler = {"kind": "sampler", "values": ["Euler", "Euler a"]}
        status, answer = works.answer_matrix({"x": sampler, "request": {"prompt": "a cat <lora:X:1@soon>"}})
        self.assertEqual(status, 400, answer)
        status, answer = works.answer_matrix({"x": sampler, "request": {"prompt": "a cat", "switch": {"model": "fake-b", "at": 0.5},
                                                                        "controls": [{"type": "depth"}]}})
        self.assertEqual(status, 200)  # the guide is not the host's, so cleaned out: nothing clashes
        text = {"kind": "text", "values": "a cat\na cat <lora:X:1@soon>"}
        self.assertEqual(works.answer_matrix({"x": text, "request": {"prompt": "a dog"}})[0], 400)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        pictures = works.answer_library()[1]["sheets"][0]["pictures"]
        self.assertEqual([p["params"]["sampler"] for p in pictures], ["Euler", "Euler a"])
        self.assertEqual(pictures[0]["params"]["matrix"]["ys"], [])

    def test_an_axis_takes_the_names_of_a1111(self):
        """[PLOT-014] The host's own names were the only ones taken: a list pasted from A1111 was refused whole."""
        class Comfy(FakeHost):
            def samplers(self):
                return ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_2m_sde"]

            def schedulers(self):
                return ["normal", "karras", "sgm_uniform"]

        works = Works(Comfy(), self.folder, self.packs())
        ask = lambda **body: works.answer_matrix(dict({"request": {"prompt": "a cat", "sampler": "euler", "scheduler": "normal"}}, **body))  # noqa: E731
        made = lambda: [(p["params"]["sampler"], p["params"]["scheduler"]) for p in works.answer_library()[1]["sheets"][0]["pictures"]]  # noqa: E731
        for axis, sets in (
                ({"kind": "sampler", "values": "Euler a\neuler A\nDPM++ 2M\ndpm++ 2m karras\nDPM++ 2M SDE SGM Uniform\neuler"},
                 [("euler_ancestral", "normal"), ("dpmpp_2m", "normal"), ("dpmpp_2m", "karras"), ("dpmpp_2m_sde", "sgm_uniform"), ("euler", "normal")]),
                ({"kind": "scheduler", "values": "Karras\nSGM Uniform\nSGMUniform"}, [("euler", "karras"), ("euler", "sgm_uniform")])):
            status, answer = ask(x=axis)
            self.assertEqual(status, 200, answer)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
            self.assertEqual(made(), sets)
        # A name nobody knows is said as it was written, half a name too.
        for kind, name in (("sampler", "Euler b"), ("sampler", "DPM++ 2M Karas"), ("sampler", "Karras"), ("scheduler", "DPM++ 2M Karras"), ("scheduler", "Euler a")):
            status, answer = ask(x={"kind": kind, "values": "euler\n%s" % name if kind == "sampler" else name})
            self.assertEqual(status, 400)
            self.assertIn("“%s”" % name, answer["error"])
        # Two axes that both change the schedule: refused, not one of them passed over.
        status, answer = ask(x={"kind": "sampler", "values": "euler\nDPM++ 2M Karras"}, y={"kind": "scheduler", "values": "normal"})
        self.assertEqual((status, "names a schedule type too" in answer["error"]), (400, True))
        self.assertEqual(ask(x={"kind": "sampler", "values": "euler\nDPM++ 2M"}, y={"kind": "scheduler", "values": "Normal"})[0], 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))


class RecipesTest(Temp):
    packs = CardsTest.packs
    sheet = SecondStepTest.sheet
    PICKS = [{"source": "one.csv", "name": "SCENE_Park"}, {"source": "one.csv", "name": "CLOTHES_Coat"}]

    def saved(self, works, **more):
        request = {"prompt": "1girl", "negative": "text", "cards": self.PICKS, "steps": 30, "cfg": 6.5, "sampler": "Euler",
                   "model": "fake-b", "width": 640, "height": 832, "count": 4}
        body = dict({"name": "  Park in a coat ", "note": "for autumn", "request": request,
                     "finish": {"scale": 2, "denoise": 0.3, "upscaler": "Nearest"}}, **more)
        status, answer = works.answer_recipe_save(body)
        self.assertEqual(status, 200)
        return answer["recipe"]

    def test_a_recipe_holds_the_way_and_gives_it_back(self):
        works = Works(FakeHost(), self.folder, self.packs())
        recipe = self.saved(works, axes={"x": {"kind": "cfg", "values": "3\n7"}, "y": {"kind": "lora", "values": "0\n0.8", "lora": "example_style"}})
        self.assertEqual((recipe["name"], recipe["note"]), ("Park in a coat", "for autumn"))
        # The cards are in it whole, so it does not need the packs.
        self.assertEqual(recipe["request"]["cards"][0]["prompt"], "park, trees, blue sky")
        self.assertEqual([entry["id"] for entry in works.answer_recipes()[1]["recipes"]], [recipe["id"]])
        status, use = works.answer_recipe_use({"id": recipe["id"]})
        request = use["request"]
        self.assertEqual((status, use["notes"]), (200, []))
        self.assertEqual((request["prompt"], request["cards"], request["steps"], request["cfg"], request["sampler"], request["model"]),
                         ("1girl", self.PICKS, 30, 6.5, "Euler", "fake-b"))
        self.assertEqual(use["finish"], dict({"scale": 2.0, "denoise": 0.3, "upscaler": "Nearest", "detail": False}, steps=STEPS, **BY_HAND))
        self.assertEqual(use["axes"]["x"], {"kind": "cfg", "values": "3\n7"})
        # A LoRA axis comes back with its LoRA.
        self.assertEqual(use["axes"]["y"], {"kind": "lora", "values": "0\n0.8", "lora": "example_style"})
        # A sampling axis with its option and setting, on the third axis.
        third = {"kind": "sampling", "values": "off\n2", "which": "one", "option": "pag", "setting": "scale"}
        again = self.saved(works, axes={"x": {"kind": "cfg", "values": "3", "option": "pag"}, "z": dict(third, other="x")})
        self.assertEqual(again["axes"], {"x": {"kind": "cfg", "values": "3"}, "z": third})
        # Using a recipe makes nothing and remembers nothing.
        self.assertEqual(works.answer_library()[1]["sheets"], [])
        self.assertEqual(works.settings()["prompt"], "")

    def test_a_recipe_works_where_its_packs_and_names_are_not(self):
        works = Works(FakeHost(), self.folder, self.packs())
        name, data = works.recipe_file(self.saved(works)["id"])
        self.assertEqual(name, "Park-in-a-coat.nyxd.json")
        given = json.loads(data.decode("utf-8"))
        self.assertNotIn("id", given)
        given["request"].update(model="elsewhere.safetensors [abc123]", sampler="DPM none")
        given["finish"]["upscaler"] = "R-ESRGAN 4x+"
        given["request"]["cards"][1]["prompt"] = "green coat"  # the same name, other words
        # Another install: one pack with a card of the same name and other content, none of the rest.
        other = os.path.join(self.folder, "other")
        os.makedirs(os.path.join(other, "styles"))
        with io.open(os.path.join(other, "styles", "one.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write("name,prompt,negative_prompt\nSCENE_Park,\"park, trees, blue sky\",\"indoors\"\nCLOTHES_Coat,red coat,\n")
        there = Works(FakeHost(), other, os.path.join(other, "styles"))
        status, answer = there.answer_recipe_import(json.dumps(given).encode("utf-8"))
        self.assertEqual(status, 200)
        use = there.answer_recipe_use({"id": answer["recipe"]["id"]})[1]
        request = use["request"]
        # The card that is the same stays a card; the other one is written into the prompt.
        self.assertEqual(request["cards"], [{"source": "one.csv", "name": "SCENE_Park"}])
        self.assertEqual((request["prompt"], request["negative"]), ("1girl, green coat", "text, trees"))
        self.assertEqual((request["model"], request["sampler"], use["finish"]["upscaler"]), ("", "Euler a", "Lanczos"))
        self.assertEqual(len(use["notes"]), 4)
        self.assertIn("Coat", use["notes"][0])

    def test_a_recipe_keeps_the_rest_of_the_request(self):
        works = Works(FakeHost(), self.folder, self.packs())
        card = works.references.add(Image.new("RGB", (32, 48), (1, 2, 3)), "dancer")["id"]
        regions = {"across": True, "ratios": [1, 1], "prompts": ["a girl, red hair", "a girl, blue hair"], "negatives": ["", ""]}
        guide = {"ref": card, "type": "depth", "preprocessor": "fake_depth", "model": "fake-depth", "weight": 0.7}
        extras = {"regions": regions, "sampling": {"hypertile": True}, "mix": {"model": "fake-b", "ratio": 0.3},
                  "switch": {"model": "fake-b", "at": 0.6}, "controls": [guide], "refs": [{"id": card, "kind": "pose", "weight": 0.8}]}
        status, answer = works.answer_recipe_save({"name": "Two girls", "request": dict({"prompt": "two girls", "model": "fake-a"}, **extras)})
        self.assertEqual(status, 200)
        kept = answer["recipe"]["request"]
        self.assertEqual(kept["regions"]["prompts"], regions["prompts"])
        self.assertEqual((kept["controls"][0]["card"], kept["refs"][0]["card"]), ("dancer", "dancer"))
        self.assertEqual((kept["mix"], kept["switch"]), ({"model": "fake-b", "ratio": 0.3}, {"model": "fake-b", "at": 0.6}))
        use = works.answer_recipe_use({"id": answer["recipe"]["id"]})[1]
        request = use["request"]
        self.assertEqual(request["regions"]["prompts"], regions["prompts"])
        self.assertIn("hypertile", request["sampling"])
        self.assertEqual((request["mix"]["model"], request["switch"]["model"]), ("fake-b", "fake-b"))
        self.assertEqual((request["controls"][0]["weight"], request["refs"][0]["weight"]), (0.7, 0.8))
        self.assertTrue(any("regions of the frame (2)" in note for note in use["notes"]), use["notes"])
        self.assertTrue(any("ControlNet in use: 1" in note for note in use["notes"]), use["notes"])
        # Another install, which has the same checkpoints but not the card: the guide and the
        # reference are left out, by the card's name; the rest is used.
        name, data = works.recipe_file(answer["recipe"]["id"])
        there = Works(FakeHost(), os.path.join(self.folder, "other"))
        imported = there.answer_recipe_import(data)[1]["recipe"]
        use = there.answer_recipe_use({"id": imported["id"]})[1]
        self.assertEqual((use["request"].get("controls", []), use["request"].get("refs", [])), ([], []))
        self.assertEqual(use["request"]["regions"]["prompts"], regions["prompts"])
        self.assertTrue(any(note.startswith("ControlNet left out") and "dancer" in note for note in use["notes"]), use["notes"])
        self.assertTrue(any(note.startswith("Reference images left out") for note in use["notes"]), use["notes"])
        # A recipe from a picture keeps them too: what the picture was made with.
        picture = works.library.add(Image.new("RGB", (64, 64)), works.clean(dict({"prompt": "two girls", "seed": 3}, **extras)), "sheet-x")
        recipe = works.answer_recipe_from({"id": picture["id"]})[1]["recipe"]
        self.assertEqual(recipe["request"]["regions"]["prompts"], regions["prompts"])
        self.assertEqual(recipe["request"]["controls"][0]["card"], "dancer")

    def test_what_is_no_recipe_is_refused(self):
        works = Works(FakeHost(), self.folder)
        for data in (b"", b"not json", b"[1, 2]", b'{"kind": "something else"}', b"x" * (600 * 1024)):
            self.assertEqual(works.answer_recipe_import(data)[0], 400)
        self.assertEqual(works.answer_recipe_use({"id": "../../settings"})[0], 404)
        self.assertIsNone(works.recipe_file("0" * 32))
        self.assertEqual(works.answer_recipe_delete({"id": "nope"})[0], 404)
        # A file with more in it than a recipe has keeps only what a recipe has.
        status, answer = works.answer_recipe_import(json.dumps({"kind": "nyxdiffusion-recipe", "name": 5, "run": "rm -rf",
                                                                "request": {"steps": "many", "cards": "none", "evil": 1}}).encode("utf-8"))
        self.assertEqual((status, answer["recipe"]["name"]), (200, "Recipe"))
        self.assertEqual(sorted(answer["recipe"]["request"]), ["cards", "negative", "prompt"])
        self.assertNotIn("run", answer["recipe"])

    def test_a_recipe_is_renamed_and_deleted(self):
        works = Works(FakeHost(), self.folder, self.packs())
        recipe = self.saved(works)
        listed = works.answer_recipe_rename({"id": recipe["id"], "name": "Autumn", "note": ""})[1]["recipes"]
        self.assertEqual([(entry["id"], entry["name"], entry["note"]) for entry in listed], [(recipe["id"], "Autumn", "")])
        self.assertEqual(works.answer_recipe_delete({"id": recipe["id"]})[1]["recipes"], [])

    def test_the_cards_of_a_region_reach_that_region_only(self):
        # (What a region's tokens draw is drawn by the app's server: test_expand_rust.py.)
        works = Works(FakeHost(), self.folder, self.packs())
        regions = {"prompts": ["red hair", "blue hair"], "negatives": ["", "short hair"], "ratios": [1, 1],
                   "cards": [[{"source": "one.csv", "name": "CLOTHES_Coat"}, {"source": "one.csv", "name": "nope"}], []]}
        pictures = self.sheet(works, prompt="2girls", count=3, regions=regions)
        for picture in pictures:
            given = picture["params"]["regions"]
            # The coat is in the first part's words, and its negative in the first part's negative.
            self.assertEqual(given["prompts"][0], "red hair, red coat, (scarf:1.2)")
            self.assertEqual(given["negatives"][0], "trees")
            self.assertNotIn("coat", given["prompts"][1] + picture["params"]["prompt"])
            self.assertEqual(given["cards"], [[{"source": "one.csv", "name": "CLOTHES_Coat"}], []])
            # The words as written are kept; the second part, with no cards, is as written.
            self.assertEqual(given["own"], {"prompts": ["red hair", "blue hair"], "negatives": ["", "short hair"]})
            self.assertEqual((given["prompts"][1], given["negatives"][1]), ("blue hair", "short hair"))
        # The form and recipes get the parts' words as written and their cards apart.
        recipe = works.answer_recipe_from({"id": pictures[0]["id"]})[1]["recipe"]
        kept = recipe["request"]["regions"]
        self.assertEqual(kept["prompts"], ["red hair", "blue hair"])
        self.assertEqual([[card["prompt"] for card in part] for part in kept["cards"]], [["red coat, (scarf:1.2)"], []])
        use = works.answer_recipe_use({"id": recipe["id"]})[1]
        self.assertEqual(use["request"]["regions"]["cards"], [[{"source": "one.csv", "name": "CLOTHES_Coat"}], []])
        self.assertEqual(use["request"]["regions"]["prompts"], ["red hair", "blue hair"])
        # X/Y plot puts the parts' cards in as well.
        status, answer = works.answer_matrix({"request": {"prompt": "2girls", "seed": 3, "regions": regions},
                                              "x": {"kind": "cfg", "values": "3\n7"}})
        self.assertEqual(status, 200, answer)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        made = [picture for sheet in works.answer_library()[1]["sheets"] if sheet["id"] == answer["sheet"] for picture in sheet["pictures"]]
        self.assertEqual(len(made), 2)
        self.assertTrue(all(picture["params"]["regions"]["prompts"][0] == "red hair, red coat, (scarf:1.2)" for picture in made))

    def test_a_recipe_keeps_a_painted_map_of_regions(self):
        import base64
        from PIL import Image

        works = Works(FakeHost(), self.folder, self.packs())
        image = Image.new("L", (512, 512), 0)
        for number, box in enumerate([(0, 0, 256, 512), (256, 0, 512, 256), (256, 256, 512, 512)]):
            image.paste(number + 1, box)
        buffer = io.BytesIO()
        image.save(buffer, "PNG")
        painted = base64.b64encode(buffer.getvalue()).decode("ascii")
        regions = {"layout": "paint", "prompts": ["a", "b", "c"], "map": painted}
        status, saved = works.answer_recipe_save({"name": "Painted", "request": {"prompt": "3girls", "regions": regions}})
        self.assertEqual(status, 200)
        kept = saved["recipe"]["request"]["regions"]
        self.assertEqual((kept["layout"], kept["map"]), ("paint", painted))
        self.assertEqual(works.answer_recipe_use({"id": saved["recipe"]["id"]})[1]["request"]["regions"]["map"], painted)

    def test_a_recipe_of_a_picture_has_its_words_its_cards_and_its_seed(self):
        works = Works(FakeHost(), self.folder, self.packs())
        pictures = self.sheet(works, prompt="1girl", cards=self.PICKS, steps=22)
        works.answer_mark({"id": pictures[1]["id"], "picked": True})
        works.answer_finish({"ids": [pictures[1]["id"]], "how": {"scale": 2, "denoise": 0.5, "upscaler": "Nearest"}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        recipe = works.answer_recipe_from({"id": pictures[1]["id"]})[1]["recipe"]
        self.assertEqual((recipe["name"], recipe["request"]["prompt"], recipe["request"]["seed"], recipe["request"]["steps"]),
                         ("Seed 41", "1girl", 41, 22))
        self.assertEqual([card["name"] for card in recipe["request"]["cards"]], ["SCENE_Park", "CLOTHES_Coat"])
        # A recipe keeps the values, not where they came from: given back, they count as set by hand.
        self.assertEqual(recipe["finish"], dict({"scale": 2.0, "denoise": 0.5, "upscaler": "Nearest", "detail": False}, steps=STEPS))
        # A picture that does not have its words apart gives its whole prompt, and no cards twice.
        works.answer_sheet({"like": {"id": pictures[0]["id"], "strength": 0.3, "count": 1}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        like = works.answer_library()[1]["sheets"][0]["pictures"][0]
        plain = works.answer_recipe_from({"id": like["id"], "name": "Like"})[1]["recipe"]
        self.assertEqual((plain["request"]["prompt"], plain["request"]["cards"]), (pictures[0]["params"]["prompt"], []))
        self.assertNotIn("finish", plain)
        self.assertEqual(works.answer_recipe_from({"id": "nope"})[0], 404)

    def test_statistics_count_what_was_made_and_what_was_picked(self):
        works = Works(FakeHost(), self.folder, self.packs())
        first = self.sheet(works, count=3, prompt="1girl", cards=self.PICKS, sampler="Euler")
        second = self.sheet(works, count=2, prompt="1girl", cards=self.PICKS[:1], sampler="Euler a")
        works.answer_mark({"id": first[0]["id"], "picked": True})
        works.answer_mark({"id": second[0]["id"], "picked": True})
        works.answer_mark({"id": second[1]["id"], "rejected": True})
        works.answer_finish({"ids": [first[0]["id"]], "how": {}})  # a finished picture is not a second choice
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        stats = works.answer_stats()[1]
        self.assertEqual((stats["pictures"], stats["picked"], stats["rejected"]), (5, 2, 1))
        cards = dict((card["name"], (card["title"], card["category"], card["made"], card["picked"], card["rejected"])) for card in stats["cards"])
        self.assertEqual(cards, {"SCENE_Park": ("Park", "SCENE", 5, 2, 1), "CLOTHES_Coat": ("Coat", "CLOTHES", 3, 1, 0)})
        self.assertEqual(stats["cards"][0]["name"], "SCENE_Park")  # the most picked first
        samplers = dict((row["value"], (row["made"], row["picked"])) for row in stats["settings"]["sampler"])
        self.assertEqual(samplers, {"Euler": (3, 1), "Euler a": (2, 1)})
        self.assertEqual(stats["settings"]["size"][0]["value"], "256x320")


class ReferencesTest(Temp):
    sheet = SecondStepTest.sheet

    def card(self, works, color=(200, 30, 30), name="pose.png"):
        buffer = io.BytesIO()
        Image.new("RGB", (300, 400), color).save(buffer, "PNG")
        status, answer = works.answer_reference_add(buffer.getvalue(), name)
        self.assertEqual(status, 200)
        return answer["card"]

    def test_a_reference_card_is_kept_listed_and_deleted(self):
        works = Works(FakeHost(), self.folder)
        card = self.card(works, name="C:\\somewhere\\a pose.png")
        self.assertEqual((card["name"], card["width"], card["height"]), ("a pose", 300, 400))
        listed = works.answer_references()[1]
        self.assertEqual([entry["id"] for entry in listed["cards"]], [card["id"]])
        self.assertEqual([way["kind"] for way in listed["ways"]], ["pose", "character", "style", "face"])
        self.assertEqual(works.reference_file(card["id"], "thumb")[1], "image/jpeg")
        self.assertIsNone(works.reference_file("../index", "full"))
        # It is there after a restart.
        again = Works(FakeHost(), self.folder)
        self.assertEqual([entry["id"] for entry in again.answer_references()[1]["cards"]], [card["id"]])
        self.assertEqual(again.answer_reference_delete({"id": card["id"]})[1]["cards"], [])
        self.assertEqual(again.answer_reference_delete({"id": card["id"]})[0], 404)
        self.assertEqual(works.answer_reference_add(b"not a picture", "x.png")[0], 400)

    def test_a_request_names_its_references_and_the_host_gets_the_pictures(self):
        works = Works(FakeHost(), self.folder)
        card = self.card(works)
        refs = [{"id": card["id"], "kind": "pose", "weight": 5}, {"id": card["id"], "kind": "style"}, {"id": "nope", "kind": "pose"},
                {"id": card["id"], "kind": "flavour"}]
        cleaned = works.clean({"refs": refs})["refs"]
        self.assertEqual(cleaned, [{"id": card["id"], "kind": "pose", "weight": 2.0}])  # each card once, the weight in its limits
        plain = self.sheet(works, count=1, seed=3)[0]
        made = self.sheet(works, count=1, seed=3, refs=refs)[0]
        # The picture names the card; the picture of the card itself is not written into the index.
        self.assertEqual(made["params"]["refs"], cleaned)
        self.assertFalse([key for key in made["params"] if key.startswith("_")])
        json.dumps(works.library.records())
        # The fake host shows what it was given in a corner: red where the plain one has none.
        corner = lambda picture: works.library.open(picture["id"]).getpixel((40, 300))  # noqa: E731
        self.assertEqual(corner(made), (200, 30, 30))
        self.assertNotEqual(corner(plain), (200, 30, 30))
        self.assertEqual(works.settings()["refs"], cleaned)
        # More like it follows the same card; a card deleted since is simply not followed.
        works.answer_sheet({"like": {"id": made["id"], "strength": 0.3, "count": 1}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        like = works.answer_library()[1]["sheets"][0]["pictures"][0]
        self.assertEqual((like["params"]["refs"], corner(like)), (cleaned, (200, 30, 30)))
        works.answer_reference_delete({"id": card["id"]})
        self.assertEqual(works.clean({"refs": refs})["refs"], [])

    def test_references_that_take_turns_are_dealt_out_over_the_batch(self):
        works = Works(FakeHost(), self.folder)
        cards = [self.card(works)["id"] for _ in range(3)]
        fixed = {"id": cards[0], "kind": "pose", "weight": 1.0}
        turns = [{"id": one, "kind": "character", "weight": 1.0, "turn": True, "start": 0.3} for one in cards[1:]]
        cleaned = works.clean({"refs": [fixed] + turns})["refs"]
        self.assertEqual(cleaned, [fixed] + turns)
        # Neither belongs to a pose, and a start is kept in its limits.
        self.assertEqual(works.clean({"refs": [dict(fixed, turn=True, start=0.5)]})["refs"], [fixed])
        for given, kept in ((5, 0.9), (-1, None), (0, None), (True, None), ("0.3", None), (0.123, 0.12)):
            self.assertEqual(works.clean({"refs": [dict(turns[0], start=given)]})["refs"][0].get("start"), kept, given)
        made = sorted(self.sheet(works, count=3, seed=7, refs=[fixed] + turns), key=lambda one: one["params"]["seed"])
        self.assertEqual([one["params"]["seed"] for one in made], [7, 8, 9])
        self.assertEqual([[pick["id"] for pick in one["params"]["refs"]] for one in made],
                         [[cards[0], cards[1]], [cards[0], cards[2]], [cards[0], cards[1]]])

    def test_references_that_take_turns_where_the_words_draw(self):
        """[GEN-096] The pictures of a batch whose words draw something are made each by itself: every one
        followed all the references that take turns, and Anima, which follows one, made nothing."""
        works = Works(FakeHost(), self.folder)
        ids = [self.card(works)["id"] for _ in range(3)]
        refs = [{"id": ids[0], "kind": "pose", "weight": 1.0}] + [{"id": one, "kind": "character", "weight": 1.0, "turn": True} for one in ids[1:]]
        followed = []
        works.host.generate = lambda request, count, on_image, stopped: followed.append([pick["id"] for pick in request["refs"]])
        cell = dict(works.clean({"prompt": "a cat"}), refs=refs)
        job = mock.Mock(stop=False, notes={}, total=3)
        cells = [dict(cell, seed=seed) for seed in (7, 8, 9)]
        works._make_sheet(job, {"cells": cells}, None)
        self.assertEqual(followed, [[ids[0], ids[1]], [ids[0], ids[2]], [ids[0], ids[1]]])
        # The pictures of a plot differ by its axes alone: all follow the same one.
        del followed[:]
        works._make_sheet(job, {"cells": [dict(one, matrix={"x": at}) for at, one in enumerate(cells)]}, None)
        self.assertEqual(followed, [[ids[0], ids[1]]] * 3)

    def test_a_face_reference_is_the_chosen_face_and_never_a_guess(self):
        """[GEN-070] The host gets the face cut out of the card; none or several stop the batch
        before anything is drawn, with the card's name, unless the request says which."""
        works = Works(FakeHost(), self.folder)
        card = self.card(works)  # 300 x 400
        two = [[0.0, 0.0, 0.5, 0.5], [0.5, 0.5, 1.0, 1.0]]
        asked = []
        works.host.generate = lambda request, count, on_image, stopped: asked.append(request["_references"])

        def made(faces, **pick):
            del asked[:]
            works._face_detectors = lambda: ["face.pt"]
            with mock.patch("nyxdiffusion.segment.face_boxes", lambda *_: faces):
                job = works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 3, "refs": [dict({"id": card["id"], "kind": "face"}, **pick)]}})[1]["job"]
                self.assertTrue(wait_for(lambda: not works.queue.busy()))
            return next(one for one in works.answer_jobs()[1]["jobs"] if one["id"] == job["id"])

        self.assertEqual(made(two[:1])["state"], "done")
        self.assertEqual([(one["kind"], one["image"].size) for one in asked[0]], [("face", (150, 200))])
        for faces, words in ((two, "There are 2 faces"), ([], "No face")):
            job = made(faces)
            self.assertEqual((job["state"], asked), ("failed", []))
            self.assertIn(words, job["error"])
            self.assertIn(card["name"], job["error"])
        self.assertEqual(made(two, box=[0.5, 0.5, 1, 1])["state"], "done")
        self.assertEqual(asked[0][0]["image"].size, (150, 200))
        made([], box=[0, 0, 1, 1])  # the whole picture, by the user's word
        self.assertEqual(asked[0][0]["image"].size, (300, 400))
        # The part goes with the picture's record; it is a face's alone, and one that is a part.
        clean = lambda **pick: works.clean({"refs": [dict({"id": card["id"]}, **pick)]})["refs"][0]  # noqa: E731
        self.assertEqual(clean(kind="face", box=[0.5, 0.5, 2, 1])["box"], [0.5, 0.5, 1.0, 1.0])
        self.assertNotIn("box", clean(kind="character", box=[0, 0, 1, 1]))
        self.assertNotIn("box", clean(kind="face", box=[0.5, 0.5, 0.5, 1]))

    def test_a_host_that_cannot_follow_a_kind_is_not_asked_to(self):
        class PoseOnly(FakeHost):
            def references(self, model=None):
                return [{"kind": "pose", "with": "x"}]

        works = Works(PoseOnly(), self.folder)
        card = self.card(works)
        self.assertEqual(works.clean({"refs": [{"id": card["id"], "kind": "style"}]})["refs"], [])
        self.assertEqual(len(works.clean({"refs": [{"id": card["id"], "kind": "pose"}]})["refs"]), 1)
        self.assertEqual(Works(Host(), os.path.join(self.folder, "bare")).answer_references()[1]["ways"], [])

    def test_a_picture_of_the_library_becomes_a_reference_card(self):
        works = Works(FakeHost(), self.folder)
        picture = self.sheet(works, count=1)[0]
        status, answer = works.answer_reference_from({"id": picture["id"]})
        self.assertEqual((status, answer["card"]["name"], answer["card"]["width"]), (200, "Seed 40", 256))
        self.assertEqual(works.answer_reference_from({"id": "nope"})[0], 404)


class DetailTest(Temp):
    FILES = [os.path.join("m", name) for name in ("hand_yolov8s.pt", "face_yolov8m.pt", "ntd11_anime_segm.pt", "person_yolov8n-seg.pt", "notes.txt")]

    def test_the_chain_takes_the_detectors_there_are_in_its_own_order(self):
        from nyxdiffusion import detail

        steps = detail.plan(self.FILES)
        self.assertEqual([(step["name"], os.path.basename(step["model"])) for step in steps],
                         [("parts", "ntd11_anime_segm.pt"), ("face", "face_yolov8m.pt"), ("hands", "hand_yolov8s.pt")])
        self.assertEqual([step["name"] for step in detail.plan(self.FILES[:1])], ["hands"])
        self.assertEqual(detail.plan([]), [])
        self.assertEqual(detail.plan([r"C:\m\face.txt"]), [])   # not a detector file

    def test_a_detector_that_outlines_gives_the_outline_and_one_that_frames_gives_the_frame(self):
        import sys
        import types

        import numpy as np

        from nyxdiffusion import detail

        class Numbers(object):
            def __init__(self, values):
                self.values = values

            def tolist(self):
                return self.values

        class Result(object):
            def __init__(self, outlines):
                self.boxes = types.SimpleNamespace(conf=Numbers([0.4, 0.9]), xyxy=Numbers([[2, 2, 10, 10], [20, 30, 40, 60]]))
                self.masks = types.SimpleNamespace(xy=outlines) if outlines is not None else None

        asked = []

        class YOLO(object):
            def __init__(self, path):
                self.path = path

            def __call__(self, image, conf=0.25, verbose=True):
                asked.append((self.path, conf, image.mode))
                triangle = np.array([[20.0, 30.0], [40.0, 30.0], [30.0, 60.0]])
                return [Result([np.zeros((0, 2)), triangle] if "segm" in self.path else None)]

        saved = sys.modules.get("ultralytics")
        sys.modules["ultralytics"] = types.SimpleNamespace(YOLO=YOLO)
        detail._loaded.clear()
        self.addCleanup(lambda: (sys.modules.pop("ultralytics") if saved is None else sys.modules.__setitem__("ultralytics", saved),
                                 detail._loaded.clear()))
        picture = Image.new("RGBA", (64, 64))
        framed = detail.find(picture, "face_bbox.pt", 0.3)
        self.assertEqual([(score, mask.getbbox()) for score, mask in framed], [(0.9, (20, 30, 41, 61)), (0.4, (2, 2, 11, 11))])   # the surest first
        outlined = detail.find(picture, "parts_segm.pt", 0.8)
        self.assertEqual(len(outlined), 1)                       # an outline with no points is no place
        score, mask = outlined[0]
        self.assertEqual((score, mask.size, mask.getpixel((30, 40)), mask.getpixel((22, 58))), (0.9, (64, 64), 255, 0))   # the triangle, not its frame
        self.assertEqual(asked, [("face_bbox.pt", 0.3, "RGB"), ("parts_segm.pt", 0.8, "RGB")])

    def test_a_step_can_be_turned_off_and_its_numbers_set_by_hand(self):
        from nyxdiffusion import detail

        # Only what was set by hand is kept: the rest keeps following where the steps come from.
        self.assertEqual(detail.clean_steps(None), {})
        set_by_hand = detail.clean_steps({"face": {"on": False}, "hands": {"confidence": 0.7, "strength": 9, "more": 1},
                                          "parts": {"confidence": True, "strength": "x"}, "tail": {"on": True}})
        self.assertEqual(set_by_hand, {"face": {"on": False},                                     # what is no number is not taken
                                       "hands": {"confidence": 0.7, "strength": 1.0},              # within its limits
                                       "tail": {"on": True}})                                      # kept; it names no step and does nothing
        steps = detail.plan(self.FILES, set_by_hand)
        self.assertEqual([(step["name"], step["confidence"], step["strength"]) for step in steps],
                         [("parts", 0.8, 0.3), ("hands", 0.7, 1.0)])
        # With every step turned off there is nothing to do, and finishing says so.
        works = self.detailing()
        off = dict((name, {"on": False}) for name in ("parts", "face", "hands"))
        self.assertFalse(works.clean_finish({"detail": True, "steps": off})["detail"])
        self.assertTrue(works.clean_finish({"detail": True, "steps": {"face": {"on": False}}})["detail"])
        self.assertEqual(works.answer_jobs()[1]["model"], "fake-a")   # the loaded checkpoint goes along with the jobs

    def test_each_place_found_is_repainted_with_the_words_of_the_picture(self):
        from nyxdiffusion import detail

        picture = Image.new("RGB", (64, 64), (0, 0, 0))
        looked, painted = [], []

        def finder(image, model, confidence):
            looked.append((os.path.basename(model), confidence, image.getpixel((0, 0))))
            places = []
            for n in range(4):   # four places, the surest first
                mask = Image.new("L", image.size, 0)
                mask.paste(255, (10 * n, 10, 10 * n + 4, 14))
                places.append((0.9 - 0.1 * n, mask))
            return places

        def repaint(image, mask, params, how):
            painted.append((how["prompt"], how["strength"], how["seed"], mask.getbbox()))
            out = image.copy()
            out.paste((len(painted), 0, 0), (0, 0, 2, 2))
            return out, ""

        out, report = detail.run(picture, {"prompt": "a cat", "seed": 100}, repaint, detail.plan(self.FILES), finder=finder)
        self.assertEqual(report, [{"name": "parts", "model": "ntd11_anime_segm.pt", "found": 4, "done": 4},
                                  {"name": "face", "model": "face_yolov8m.pt", "found": 4, "done": 4},
                                  {"name": "hands", "model": "hand_yolov8s.pt", "found": 2, "done": 2}])   # hands: two at most
        # Every step looks at the picture as the steps before it left it.
        self.assertEqual([one[2][0] for one in looked], [0, 4, 8])
        self.assertEqual([one[1] for one in looked], [0.8, 0.3, 0.5])
        self.assertEqual(len(painted), 10)
        self.assertEqual({one[0] for one in painted}, {"a cat"})
        self.assertEqual([one[1] for one in painted], [0.3] * 8 + [0.4] * 2)
        self.assertEqual([one[2] for one in painted], list(range(101, 111)))   # a seed of its own for each place
        # The place is grown before it is repainted: by 4 pixels for a face, by 8 for a hand.
        self.assertEqual((painted[0][3], painted[8][3]), ((0, 6, 8, 18), (0, 2, 12, 22)))
        self.assertEqual(out.getpixel((0, 0)), (10, 0, 0))
        # Told to stop, it ends after the place being done.
        painted[:] = []
        stop = detail.run(picture, {"prompt": "a cat"}, repaint, detail.plan(self.FILES), finder=finder, stopped=lambda: len(painted) >= 3)[1]
        self.assertEqual([entry["done"] for entry in stop], [3])

    def detailing(self, finder=None, files=None):
        """Works on a host that has detectors, with a finder in place of the real one."""
        from nyxdiffusion import detail

        class Detailed(FakeHost):
            def detectors(inner):
                return self.FILES if files is None else files

        def box(image, model, confidence):
            mask = Image.new("L", image.size, 0)
            mask.paste(255, (20, 20, 60, 60))
            return [(0.9, mask)]

        saved = (detail.find, detail.available)
        detail.find, detail.available = finder or box, lambda: True
        # detail.run takes its finder as a default argument: hand the stand-in over the same way.
        run = detail.run
        detail.run = lambda *given, **named: run(*given, **dict(named, finder=detail.find))
        self.addCleanup(lambda: (setattr(detail, "find", saved[0]), setattr(detail, "available", saved[1]), setattr(detail, "run", run)))
        return Works(Detailed(), self.folder)

    def picked(self, works):
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        return picture

    def test_finishing_goes_over_the_details_where_the_host_has_detectors(self):
        works = self.detailing()
        options = works.answer_options()[1]
        self.assertEqual([step["name"] for step in options["detail"]], ["parts", "face", "hands"])
        self.assertTrue(options["finish"]["detail"])
        picture = self.picked(works)
        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual((job["state"], job["error"]), ("done", ""))
        final = works.library.get(job["pictures"][0])
        self.assertEqual([(entry["name"], entry["found"], entry["done"]) for entry in final["params"]["detailed"]],
                         [("parts", 1, 1), ("face", 1, 1), ("hands", 1, 1)])
        self.assertTrue(final["params"]["finish"]["detail"])
        # Turned off, the picture is finished and nothing more.
        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4, "detail": False}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        plain = works.library.get(works.answer_jobs()[1]["jobs"][-1]["pictures"][0])
        self.assertNotIn("detailed", plain["params"])
        self.assertFalse(works.finish_settings()["detail"])   # and that is remembered

    def test_a_host_with_no_detectors_only_finishes(self):
        works = Works(FakeHost(), self.folder)
        self.assertEqual(works.answer_options()[1]["detail"], [])
        self.assertFalse(works.clean_finish({"detail": True})["detail"])

    def test_a_detector_that_fails_does_not_cost_the_finished_picture(self):
        def broken(image, model, confidence):
            raise RuntimeError("the detector file is damaged")

        works = self.detailing(finder=broken)
        picture = self.picked(works)
        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertIn("the detector file is damaged", job["error"])
        entry = works.answer_library()[1]["tray"][0]
        self.assertTrue(entry["final"])
        kept = works.library.get(entry["final"])
        self.assertEqual((kept["width"], kept["params"]["finish"]["detail"]), (384, False))
        self.assertNotIn("detailed", kept["params"])


class StyleAdapterTest(unittest.TestCase):
    def test_the_adapter_for_the_noobai_line_comes_before_the_standard_ones(self):
        from nyxdiffusion.references import style_adapter

        models = ["OpenPoseXL2 [f4251cb4]", "ip-adapter-plus_sdxl_vit-h [bc449f62]", "ip-adapter_sdxl [af81326a]",
                  "ip-adapter_sdxl_vit-h [68f9f08d]", "noobIPAMARK1_mark1 [13579d81]", "styleIpadapterFor_v10 [ffe4ce87]",
                  "ip-adapter-plus-face_sdxl_vit-h [0]", "ip-adapter_sd15 [1]"]
        self.assertEqual(style_adapter(models, ["G", "H"]), {"model": "noobIPAMARK1_mark1 [13579d81]", "encoder": "G"})
        self.assertEqual(style_adapter(["NOOB-IPA-MARK1 [x]"], ["G"]), {"model": "NOOB-IPA-MARK1 [x]", "encoder": "G"})
        # Without the encoder it reads, an adapter is passed over for one that can be used.
        self.assertEqual(style_adapter(models, ["H"]), {"model": "ip-adapter_sdxl_vit-h [68f9f08d]", "encoder": "H"})
        # The plain standard adapter before the "plus" one, which brings more of the picture along.
        self.assertEqual(style_adapter(models[:4], ["G", "H"]), {"model": "ip-adapter_sdxl [af81326a]", "encoder": "G"})
        self.assertEqual(style_adapter(models[:2], ["H"]), {"model": "ip-adapter-plus_sdxl_vit-h [bc449f62]", "encoder": "H"})
        # Not for a style: adapters for faces, for SD 1.5, and one that needs a preprocessor of its own.
        self.assertIsNone(style_adapter(["ip-adapter-plus-face_sdxl_vit-h [0]", "ip-adapter_sd15 [1]", "styleIpadapterFor_v10 [2]"], ["G", "H"]))
        self.assertIsNone(style_adapter(models, []))
        self.assertIsNone(style_adapter([], ["G", "H"]))


class TwoHostsTest(Temp):
    """reForge and ComfyUI can load NyxDiffusion from one folder and keep one library."""

    def picture(self, color=(10, 20, 30)):
        return Image.new("RGB", (64, 64), color)

    def test_what_one_host_writes_the_other_sees_and_keeps(self):
        one, two = Library(self.folder), Library(self.folder)
        first = one.add(self.picture(), {"prompt": "a"}, "s1")
        self.assertEqual([record["id"] for record in two.records()], [first["id"]])
        # Each writes in turn; neither undoes the other.
        second = two.add(self.picture(), {"prompt": "b"}, "s1")
        one.mark(first["id"], {"picked": True})
        two.mark(second["id"], {"rejected": True})
        for library in (one, two, Library(self.folder)):
            marks = dict((record["id"], (record["picked"], record["rejected"])) for record in library.records())
            self.assertEqual(marks, {first["id"]: (True, False), second["id"]: (False, True)})
        self.assertFalse(os.path.exists(one.index_file + ".lock"))

    def test_a_lock_left_by_a_program_that_died_is_taken_over(self):
        from nyxdiffusion import shared

        library = Library(self.folder)
        with io.open(library.index_file + ".lock", "w") as handle:
            handle.write(u"")
        old = time.time() - shared.STALE - 5
        os.utime(library.index_file + ".lock", (old, old))
        started = time.time()
        library.add(self.picture(), {"prompt": "a"}, "s1")
        self.assertLess(time.time() - started, shared.PATIENCE, "not waited for")
        self.assertEqual(len(Library(self.folder).records()), 1)

    @unittest.skipIf(os.name == "nt", "there the open file itself says that its program lives")
    def test_a_lock_just_left_by_a_program_that_died_holds_nobody_up(self):
        """[STORAGE-051] It was waited out, fifteen seconds, longer than a write waits: the first ones after the
        next start were refused. One that a program holds is still waited for, however old."""
        from unittest import mock

        from nyxdiffusion import shared

        os.makedirs(self.folder, exist_ok=True)
        path = os.path.join(self.folder, "settings.json")
        script = "import os, sys; sys.path.insert(0, %r); from nyxdiffusion import shared; shared.Guard(sys.argv[1], lambda: None).__enter__(); os._exit(0)" % sys.path[0]
        self.assertEqual(subprocess.run([sys.executable, "-c", script, path]).returncode, 0)
        self.assertTrue(os.path.exists(path + ".lock"), "it was left behind")
        guard, other = shared.Guard(path, lambda: None), shared.Guard(path, lambda: None)
        started = time.time()
        with guard:
            guard.sure()
            self.assertLess(time.time() - started, shared.PATIENCE, "not waited for")
            os.utime(path + ".lock", (1, 1))
            with mock.patch.object(shared, "PATIENCE", 0.3), other:
                self.assertRaises(shared.Busy, other.sure)
        self.assertFalse(os.path.exists(path + ".lock"))

    @unittest.skipUnless(os.name == "nt", "a file deleted while open is a Windows matter")
    def test_a_lock_refused_twice_apart_is_still_waited_for(self):
        """[STORAGE-002] Under load the lock is seen being taken away more than once while it is
        waited for: the two moments do not add up to a folder that cannot be written to."""
        from unittest import mock

        from nyxdiffusion import shared

        os.makedirs(self.folder, exist_ok=True)
        path = os.path.join(self.folder, "settings.json")
        open(path + ".lock", "w").close()
        guard = shared.Guard(path, lambda: None)
        real, started, refused = os.open, time.time(), []

        def opened(name, *rest, **more):
            if name == path + ".lock":
                if not refused or (len(refused) == 1 and time.time() - started > shared.DENIED + 0.2):
                    refused.append(1)
                    raise PermissionError(13, "being taken away")
                if len(refused) == 2:
                    os.remove(name)
                    refused.append(1)
            return real(name, *rest, **more)
        with mock.patch.object(shared.os, "open", opened):
            held = guard._take()
        self.assertIsNotNone(held)
        os.close(held)  # the lock file stays open while it is held
        os.remove(path + ".lock")

    @unittest.skipUnless(os.name == "nt", "a file deleted while open is a Windows matter")
    def test_a_lock_being_taken_away_is_waited_for(self):
        """On Windows a lock file another program is just taking away cannot be made for that
        moment (access denied): the Guard waits for it instead of going on without the lock."""
        from nyxdiffusion import shared

        lock = os.path.join(self.folder, "looks.json.lock")
        guard = shared.Guard(os.path.join(self.folder, "looks.json"), lambda: None)

        def deleting():
            # As when one program deletes the lock while another still has it open to read its
            # age: the name stays, marked for deletion, until the last handle is closed.
            going = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_TEMPORARY)
            os.close(os.open(lock, os.O_RDWR | os.O_TEMPORARY))
            return going

        going = deleting()
        with self.assertRaises(PermissionError):
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
        threading.Timer(0.2, os.close, (going,)).start()
        started = time.time()
        with guard:
            self.assertTrue(guard._held, "taken once the other let go")
            self.assertTrue(os.path.exists(lock))
        self.assertGreaterEqual(time.time() - started, 0.15)
        self.assertFalse(os.path.exists(lock))
        # One that stays in the way longer is given up on after DENIED, not after PATIENCE.
        going = deleting()
        started = time.time()
        try:
            with guard:
                self.assertFalse(guard._held)
        finally:
            os.close(going)
        self.assertTrue(shared.DENIED <= time.time() - started < 3.0)

    def test_many_threads_of_two_hosts_lose_nothing(self):
        one, two = Library(self.folder), Library(self.folder)

        def work(library, count):
            for _ in range(count):
                library.add(self.picture(), {"prompt": "x"}, "s")

        threads = [threading.Thread(target=work, args=(library, 6)) for library in (one, two, one, two)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(len(Library(self.folder).records()), 24)

    def test_reference_cards_are_shared_too(self):
        from nyxdiffusion.references import References

        folder = os.path.join(self.folder, "references")
        one, two = References(folder), References(folder)
        card = one.add(self.picture(), "pose")
        self.assertEqual([entry["id"] for entry in two.list()], [card["id"]])
        self.assertTrue(two.delete(card["id"]))
        self.assertEqual(one.list(), [])


class RouteTableTest(Temp):
    def table(self):
        from nyxdiffusion import web

        works = Works(FakeHost(), self.folder)
        return web, works, web.routes(works, {})

    def test_every_route_is_of_a_known_kind_and_said_once(self):
        web, works, table = self.table()
        table += web.lettering_routes(web.attach_lettering(self.folder), works)
        self.assertEqual(set(kind for _method, _path, kind, _handler in table), set(["json", "bytes", "picture"]))   # files are the server's
        seen = [(method, path) for method, path, _kind, _handler in table]
        self.assertEqual(len(seen), len(set(seen)))
        for method, path, _kind, handler in table:
            self.assertIn(method, ("GET", "POST"))
            self.assertTrue(path.startswith("/") and callable(handler))

    def test_the_table_goes_to_aiohttp_whole(self):
        web, works, table = self.table()
        from aiohttp import web as aio

        routes = aio.RouteTableDef()
        web.add_aiohttp(routes, table)
        self.assertEqual(set((route.method, route.path) for route in routes),
                         set((method, "/nyxdiffusion" + path) for method, path, _kind, _handler in table))

    def test_the_engine_answers_only_the_server_with_its_key(self):
        import asyncio

        from aiohttp.test_utils import TestClient, TestServer

        from nyxdiffusion import web
        from nyxdiffusion.engine import WORKER_KEY_HEADER, application

        kept = web.DATA_DIR
        web.DATA_DIR = self.folder
        os.environ["NYXD_WORKER_KEY"] = "k" * 64
        try:
            app = application(FakeHost())
        finally:
            web.DATA_DIR = kept
        self.assertNotIn("NYXD_WORKER_KEY", os.environ, "no process the engine starts is given the key")

        async def run():
            async with TestClient(TestServer(app)) as client:
                said = []
                for headers in ({}, {WORKER_KEY_HEADER: "wrong"}, {WORKER_KEY_HEADER: "k" * 64}):
                    answer = await client.get("/nyxdiffusion/worker/jobs/live", headers=headers)
                    said.append(answer.status)
                return said

        self.assertEqual(asyncio.run(run()), [403, 403, 200])

    def test_the_engine_takes_its_jobs_from_the_server_it_is_given(self):
        from nyxdiffusion import jobs, web
        from nyxdiffusion.engine import application

        kept = web.DATA_DIR
        web.DATA_DIR = self.folder
        os.environ["NYXD_WORKER_KEY"] = "k" * 64
        os.environ["NYXD_SERVER"] = "http://127.0.0.1:9"
        try:
            application(FakeHost())
            # Its queue asks the server for work from the start: the jobs an engine that stopped
            # left waiting are taken at once.
            import gc
            started = [one for one in gc.get_objects() if type(one) is jobs.ServerQueue]
            self.assertTrue(started and all(one._worker is not None for one in started))
            for one in started:
                one.close()
            self.assertEqual(jobs.SERVER, ("http://127.0.0.1:9", "k" * 64))
            self.assertNotIn("NYXD_SERVER", os.environ, "no process the engine starts is given it")
            made = jobs.make_queue(lambda job: None)
            self.assertIsInstance(made, jobs.ServerQueue)
            made.close()
        finally:
            web.DATA_DIR = kept
            jobs.SERVER = None
            os.environ.pop("NYXD_SERVER", None)
        self.assertIsInstance(jobs.make_queue(lambda job: None), jobs.Queue)

    def test_a_get_is_answered_from_its_query_and_a_file_by_its_parts(self):
        web, works, table = self.table()
        by_path = dict(((method, path), handler) for method, path, _kind, handler in table)
        self.assertEqual(by_path[("GET", "/options")]({})[1]["host"], "fake")
        # The server's now (feat/rust-letter): the card pictures' settings, the reference cards'
        # list, a checkpoint's blocks, and a picture edited in another program.
        for moved in (("GET", "/cards/pictures/settings"), ("GET", "/references"), ("GET", "/merge/blocks"), ("POST", "/edits/editors"),
                      ("POST", "/edits/open"), ("GET", "/edits/state"), ("POST", "/edits/take"), ("POST", "/adjust/folder")):
            self.assertNotIn(moved, by_path)
        # A reference card's pictures and deleting one are the server's (references.rs).
        self.assertNotIn(("GET", "/reference/{id}/{size}"), by_path)
        self.assertNotIn(("POST", "/references/delete"), by_path)
        # The library's own questions are the app's server's, not the engine's.
        for path in ("/library", "/mark", "/picture/versions", "/library/search", "/stats", "/image/{id}/{size}", "/library/{id}/video"):
            self.assertNotIn(path, [one for _method, one in by_path])
        # So is the job line: the engine answers the server's two questions about its jobs.
        for path in ("/jobs", "/jobs/cancel"):
            self.assertNotIn(path, [one for _method, one in by_path])
        self.assertIn(("GET", "/worker/jobs/live"), by_path)
        self.assertIn(("POST", "/worker/jobs/stop"), by_path)
        # So is the list of tags offered while typing; reading tags off a picture stays.
        self.assertNotIn(("GET", "/tags/list"), by_path)
        self.assertIn(("POST", "/tags"), by_path)
        # So are reading Civitai, downloads from it and draft posts on it.
        for method, path in (("GET", "/civitai/key"), ("POST", "/civitai/key"), ("GET", "/civitai/search"), ("GET", "/civitai/model"),
                             ("POST", "/civitai/installed")):
            self.assertNotIn((method, path), by_path)
        for method, path in (("POST", "/civitai/download"), ("GET", "/civitai/downloads"), ("POST", "/civitai/downloads/cancel")):
            self.assertNotIn((method, path), by_path)
        for method, path in (("POST", "/civitai/post/preview"), ("POST", "/civitai/post")):
            self.assertNotIn((method, path), by_path)
        # So is reading the cards (tests/test_cards_read_rust.py).
        for path in ("/cards", "/cards/find", "/cards/picture", "/cards/made-with", "/cards/pictures/about", "/cards/compose"):
            self.assertNotIn(path, [one for _method, one in by_path])
        self.assertEqual(by_path[("POST", "/fix/keep")]({"tool": "none"})[0], 400)
        # Taking a picture in and choosing a variant are the server's (tests/test_import_rust.py).
        for method, path in (("POST", "/import"), ("POST", "/fix/promote"), ("POST", "/references/add"), ("POST", "/references/from"),
                             ("POST", "/cards/picture/choose"), ("POST", "/picture/read"),
                             ("POST", "/collage"), ("GET", "/mockups"), ("GET", "/mockups/thumb"), ("POST", "/mockup"),
                             ("POST", "/pose/save"), ("POST", "/adjust/luts/add"), ("POST", "/adjust/colours/file"),
                             ("POST", "/adjust/preview"), ("POST", "/adjust/keep"), ("POST", "/adjust/auto-levels"),
                             ("POST", "/adjust/neutral"), ("POST", "/adjust/colours"), ("POST", "/adjust/every"),
                             ("POST", "/adjust/take-back")):
            self.assertNotIn((method, path), by_path)


class ComfyPartsTest(Temp):
    """The parts of the ComfyUI host that need no ComfyUI."""

    def test_lora_tags_are_taken_out_of_a_prompt(self):
        from nyxdiffusion.comfy import split_loras

        text, tags = split_loras("1girl, <lora:Style One:0.8>, park, <lora:detail>, <LORA:style one:0.2>, trees <lora:x:abc:1>")
        self.assertEqual(text, "1girl, park, trees")
        self.assertEqual(tags, [("Style One", 0.8), ("detail", 1.0), ("style one", 0.2), ("x", 1.0)])
        self.assertEqual(split_loras("<lora:only:1>"), ("", [("only", 1.0)]))
        self.assertEqual(split_loras("a cat, (window:1.2)\nsecond line"), ("a cat, (window:1.2)\nsecond line", []))
        self.assertEqual(split_loras(None), ("", []))

    def test_a_lora_is_called_by_its_file_without_folder_and_ending(self):
        from nyxdiffusion.comfy import finish_size, lora_name

        self.assertEqual(lora_name("styles\\nyx\\Flat Color v2.safetensors"), "Flat Color v2")
        self.assertEqual(lora_name("a/b/c.d.pt"), "c.d")
        self.assertEqual(finish_size(896, 1152, 1.5), (1344, 1728))
        self.assertEqual(finish_size(100, 100, 1.03), (104, 104))

    def test_outside_comfyui_the_host_has_nothing_and_says_so(self):
        from nyxdiffusion.comfy import ComfyHost

        host = ComfyHost()
        self.assertEqual((host.model(), host.models(), host.loras(), host.samplers(), host.defaults()), ("", [], [], [], {}))
        self.assertEqual(host.upscalers(), ["Lanczos", "Bicubic", "Nearest"])
        works = Works(host, self.folder)
        self.assertEqual(works.answer_options()[1]["host"], "comfyui")
        self.assertIs(works.answer_options()[1]["processor"], False)
        self.assertEqual(works.answer_references()[1]["ways"], [])

    def test_a_host_names_the_values_a_request_starts_with(self):
        class Named(FakeHost):
            def samplers(self):
                return ["euler", "euler_ancestral"]

            def schedulers(self):
                return ["normal", "karras"]

            def defaults(self):
                return {"sampler": "euler_ancestral", "scheduler": "karras"}

        request = Works(Named(), self.folder).clean({})
        self.assertEqual((request["sampler"], request["scheduler"]), ("euler_ancestral", "karras"))
        # What another host called its sampler is not known here: this host's own is used.
        self.assertEqual(Works(Named(), self.folder).clean({"sampler": "Euler a"})["sampler"], "euler_ancestral")

    def test_the_blocks_of_a_model_are_counted_by_the_header_of_its_file(self):
        from nyxdiffusion import comfy

        names = ["net.blocks.%d.cross_attn.q_proj.weight" % place for place in range(28)]
        inside = ["net.llm_adapter.blocks.%d.cross_attn.q_proj.weight" % place for place in range(60)]
        base = dict((name, {"shape": [1]}) for name in names + inside)
        deeper = dict(base, **{"net.blocks.39.mlp.layer1.weight": {"shape": [1]}})
        bare = {"blocks.3.adaln_ip.1.weight": {"shape": [1]}}
        self.assertEqual([comfy.depth_of(one) for one in (base, deeper, bare, {})], [28, 40, 4, 0])
        self.assertEqual(comfy.ANIMA_DEPTH, 28)

    def test_a_checkpoint_is_counted_by_its_file_whichever_host_names_it(self):
        from nyxdiffusion import recipes

        def made(model, sampler, picked=False):
            return {"kind": "draft", "picked": picked, "rejected": False, "width": 8, "height": 8,
                    "params": {"model": model, "sampler": sampler}}

        records = [made("sd\\nyx.safetensors [0123abcd]", "Euler a", picked=True), made("nyx.safetensors", "euler_ancestral"),
                   made("sd/nyx.safetensors", "Euler a"), made("other.safetensors", "Euler a")]
        counted = recipes.statistics(records, lambda source, name: None)["settings"]
        self.assertEqual([(row["value"], row["made"], row["picked"]) for row in counted["model"]],
                         [("nyx.safetensors", 3, 1), ("other.safetensors", 1, 0)])
        # With no table of names, a sampler is counted as the picture has it.
        self.assertEqual(sorted((row["value"], row["made"]) for row in counted["sampler"]), [("Euler a", 3), ("euler_ancestral", 1)])

    def test_names_of_the_two_hosts_are_one_value_by_the_a1111_hosts_own_lists(self):
        from nyxdiffusion import recipes

        names = recipes.same_names(
            [("Euler a", "sample_euler_ancestral"), ("Euler", "sample_euler"), ("DPM++ 2M SDE", "sample_dpmpp_2m_sde"),
             ("DPM++ 2M SDE Heun", "sample_dpmpp_2m_sde"), ("Restart", object()), ("euler_cfg_pp", "sample_euler_cfg_pp")],
            [("Automatic", "automatic"), ("Karras", "karras"), ("SGM Uniform", "sgm_uniform")])
        # A function two labels share is left out; so is what is not a k-diffusion function,
        # and a name that is the same on both hosts needs no entry.
        self.assertEqual(names["sampler"], {"euler_ancestral": "Euler a", "euler": "Euler"})
        self.assertEqual(names["scheduler"], {"automatic": "Automatic", "karras": "Karras", "sgm_uniform": "SGM Uniform"})

        def made(sampler, scheduler, picked=False):
            return {"kind": "draft", "picked": picked, "rejected": False, "width": 8, "height": 8,
                    "params": {"sampler": sampler, "scheduler": scheduler}}

        records = [made("Euler a", "Karras", picked=True), made("euler_ancestral", "karras"), made("dpmpp_2m_sde", "beta"),
                   made("res_multistep", "simple")]
        counted = recipes.statistics(records, lambda source, name: None, names)["settings"]
        self.assertEqual([(row["value"], row["made"], row["picked"]) for row in counted["sampler"]],
                         [("Euler a", 2, 1), ("dpmpp_2m_sde", 1, 0), ("res_multistep", 1, 0)])
        self.assertEqual([(row["value"], row["made"]) for row in counted["scheduler"]], [("Karras", 2), ("beta", 1), ("simple", 1)])

    def test_a_recipe_of_the_other_host_keeps_its_sampler_under_the_name_of_this_one(self):
        class Comfy(FakeHost):
            def samplers(self):
                return ["euler", "euler_ancestral", "res_multistep"]

            def schedulers(self):
                return ["simple", "karras"]

            def defaults(self):
                return {"sampler": "euler", "scheduler": "simple"}


        def used(works, sampler, scheduler):
            recipe = works.recipes.save({"kind": recipes_kind(), "name": "r", "note": "",
                                         "request": {"prompt": "a", "cards": [], "sampler": sampler, "scheduler": scheduler}})
            answer = works.answer_recipe_use({"id": recipe["id"]})[1]
            return answer["request"]["sampler"], answer["request"]["scheduler"], answer["notes"]

        def recipes_kind():
            from nyxdiffusion import recipes
            return recipes.MARK

        # Without the table a name of the other host is only replaced, as before.
        sampler, scheduler, notes = used(Works(Comfy(), self.folder), "Euler a", "Karras")
        self.assertEqual((sampler, scheduler), ("euler", "simple"))
        self.assertTrue(any("is not here" in note for note in notes))
        # A library made on a host of the A1111 family has the table: its names are taken.
        with io.open(os.path.join(self.folder, "names.json"), "w", encoding="utf-8") as handle:
            json.dump({"sampler": {"euler_ancestral": "Euler a", "euler": "Euler"}, "scheduler": {"karras": "Karras"}}, handle)
        sampler, scheduler, notes = used(Works(Comfy(), self.folder), "Euler a", "Karras")
        self.assertEqual((sampler, scheduler), ("euler_ancestral", "karras"))
        self.assertEqual(notes, ["The sampler Euler a is called euler_ancestral here.", "The schedule Karras is called karras here."])

    def test_the_name_table_is_read_from_the_library(self):
        self.assertEqual(Works(FakeHost(), self.folder).names(), {})  # no table: nothing is known to be the same
        with io.open(os.path.join(self.folder, "names.json"), "w", encoding="utf-8") as handle:
            json.dump({"sampler": {"euler_ancestral": "Euler a"}, "scheduler": {"karras": "Karras"}, "other": 1}, handle)
        self.assertEqual(Works(FakeHost(), self.folder).names(), {"sampler": {"euler_ancestral": "Euler a"}, "scheduler": {"karras": "Karras"}})

    def test_a_card_no_pack_has_is_counted_under_a_readable_name(self):
        from nyxdiffusion import recipes

        records = [{"kind": "draft", "picked": False, "rejected": False, "width": 8, "height": 8,
                    "params": {"cards": [{"source": "gone.csv", "name": "CAMERA_Full_Body"}, {"source": "gone.csv", "name": "plain"},
                                         {"source": "here.csv", "name": "MOOD_Calm"}]}}]
        known = {("here.csv", "MOOD_Calm"): {"title": "Calm", "category": "MOOD"}}
        counted = recipes.statistics(records, lambda source, name: known.get((source, name)))["cards"]
        self.assertEqual(sorted((row["title"], row["category"]) for row in counted), [("Calm", "MOOD"), ("Full Body", "CAMERA"), ("plain", "")])

    def test_a_model_loaded_in_parts_is_told_by_the_header_of_its_file(self):
        import json
        import struct

        from nyxdiffusion import comfy

        def model_file(name, tensors, tail=b"\0" * 64):
            header = json.dumps(dict((tensor, {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]}) for tensor in tensors)).encode("utf-8")
            path = os.path.join(self.folder, name)
            with open(path, "wb") as handle:
                handle.write(struct.pack("<Q", len(header)) + header + tail)
            return path

        anima = model_file("a.safetensors", ["blocks.0.mlp.layer1.weight", "llm_adapter.blocks.0.cross_attn.q_proj.weight"])
        prefixed = model_file("b.safetensors", ["model.diffusion_model.llm_adapter.blocks.0.cross_attn.q_proj.weight"])
        other = model_file("c.safetensors", ["blocks.0.mlp.layer1.weight", "patch_embedding.weight"])
        self.assertEqual((comfy.family_of(anima), comfy.family_of(prefixed), comfy.family_of(other)), ("anima", "anima", None))
        # What can be a checkpoint of the SD family: a file with the first layer of an SD UNet.
        from nyxdiffusion import shared

        whole = model_file("sd.safetensors", ["model.diffusion_model.input_blocks.0.0.weight", "first_stage_model.decoder.conv_in.weight"])
        old_kind = os.path.join(self.folder, "old.ckpt")
        with open(old_kind, "wb") as handle:
            handle.write(b"x")
        self.assertEqual([shared.is_checkpoint(path) for path in (whole, anima, other, old_kind)], [True, False, False, True])
        # Not such a file, a broken one, one that is not there: no family, and no error.
        broken = os.path.join(self.folder, "d.safetensors")
        with open(broken, "wb") as handle:
            handle.write(b"\xff" * 40)
        with open(os.path.join(self.folder, "e.ckpt"), "wb") as handle:
            handle.write(b"x")
        self.assertEqual([comfy.family_of(path) for path in (broken, os.path.join(self.folder, "e.ckpt"), os.path.join(self.folder, "none.safetensors"))],
                         [None, None, None])
        # The values such a model is made for are those of ComfyUI's own workflow for it.
        self.assertEqual(comfy.FAMILIES["anima"]["defaults"], {"steps": 30, "cfg": 4.5, "sampler": "euler", "scheduler": "simple", "width": 1024, "height": 1024})
        # A family may be told by the size of a tensor too: the same tensors, another model.
        def header(**shapes):
            return dict((name.replace("__", "."), {"shape": shape}) for name, shape in shapes.items())

        zimage = {"cap_embedder.1.weight": {"shape": [3840, 2560]}, "noise_refiner.0.attention.k_norm.weight": {"shape": [128]},
                  "cap_pad_token": {"shape": [1, 3840]}}
        # Ming-Image: Z-Image's tensors without its pad tokens; an edit model of Z-Image (dec_net) is Z-Image.
        ming = dict((name, about) for name, about in zimage.items() if name != "cap_pad_token")
        zimage_edit = dict(ming, **{"dec_net.cond_embed.weight": {"shape": [3840, 64]}})
        self.assertEqual([comfy.told_by(one) for one in (ming, zimage_edit)], ["mingimage", "zimage"])
        lumina = {"cap_embedder.1.weight": {"shape": [2304, 2304]}, "noise_refiner.0.attention.k_norm.weight": {"shape": [96]}}
        klein4 = {"double_stream_modulation_img.lin.weight": {"shape": [18432, 3072]}, "txt_in.weight": {"shape": [3072, 7680]}}
        klein9 = {"double_stream_modulation_img.lin.weight": {"shape": [24576, 4096]}, "txt_in.weight": {"shape": [4096, 12288]}}
        klein_other = {"double_stream_modulation_img.lin.weight": {"shape": [24576, 4096]}, "txt_in.weight": {"shape": [4096, 15360]}}
        self.assertEqual([comfy.told_by(one) for one in (zimage, lumina, klein4, klein9, klein_other, {})], ["zimage", None, "flux2klein", "flux2klein", None, None])
        # Klein 9B reads Qwen3 8B, 4B Qwen3 4B; a header with no such tensor is taken for 4B.
        self.assertEqual([comfy.parts_of("flux2klein", one)["encoder"] for one in (klein4, klein9, {}, {"model.diffusion_model.txt_in.weight": {"shape": [4096, 12288]}},
                                                                                     {"txt_in.weight": {"shape": [12288]}}, {"txt_in.weight": "odd"}, {"not_txt_in.weight": {"shape": [1, 12288]}})],
                         [("qwen_3_4b",), ("qwen_3_8b",), ("qwen_3_4b",), ("qwen_3_8b",), ("qwen_3_4b",), ("qwen_3_4b",), ("qwen_3_4b",)])
        nine = comfy.parts_of("flux2klein", klein9)
        self.assertEqual(dict(nine, encoder=None), dict(comfy.FAMILIES["flux2klein"], encoder=None))
        self.assertEqual(comfy.FAMILIES["flux2klein"]["encoder"], ("qwen_3_4b",))   # the family's own is left as it is
        self.assertIs(comfy.parts_of("zimage", klein9), comfy.FAMILIES["zimage"])
        self.assertEqual(comfy.part_named(["qwen_3_4b.safetensors", "qwen_3_8b_fp8mixed.safetensors"], nine["encoder"]), "qwen_3_8b_fp8mixed.safetensors")
        # The host puts a model together with the parts its own header asks for.
        import threading

        host = object.__new__(comfy.ComfyHost)
        host._lock, host._loaded, host._merge, host._checkpoint = threading.Lock(), None, None, ""
        host.family = lambda name: "flux2klein"
        host._header_of = lambda name: {"k9.safetensors": klein9}.get(name, klein4)
        host.gguf = lambda: "gguf"
        asked = []
        host._assembled = lambda name, parts, gguf: asked.append((name, parts["encoder"], gguf)) or ("model", "clip", "vae")
        host._skipped = lambda clip: clip
        host._chosen_vae = lambda name, model, vae: vae
        saved = sys.modules.get("nodes")
        import types
        sys.modules["nodes"] = types.ModuleType("nodes")
        self.addCleanup(lambda: sys.modules.pop("nodes", None) if saved is None else sys.modules.__setitem__("nodes", saved))
        self.assertEqual(host._models("k9.safetensors"), ("model", "clip", "vae"))
        host._models("k4.safetensors")
        self.assertEqual(asked, [("k9.safetensors", ("qwen_3_8b",), "gguf"), ("k4.safetensors", ("qwen_3_4b",), "gguf")])
        # What a name says of a model: a distilled one and a base one are made for other values.
        self.assertEqual((comfy.made_for("z_image_turbo_bf16.safetensors", "zimage")["steps"], comfy.made_for("z_image_bf16.safetensors", "zimage")["steps"]), (8, 25))
        self.assertEqual((comfy.made_for("flux-2-klein-4b.safetensors", "flux2klein")["cfg"], comfy.made_for("sub\flux-2-klein-base-4b.safetensors", "flux2klein")["cfg"]), (1.0, 5.0))
        # The parts beside a model: a short word is the whole name, a longer one a part of it.
        vaes = ["qwen_image_vae.safetensors", "sdxl_vae.safetensors", "ae.safetensors", "flux2-vae.safetensors", "wan\video_vae.safetensors"]
        self.assertEqual([comfy.part_named(vaes, words) for words in (("ae", "flux_vae"), ("flux2-vae",), ("qwen_image_vae",), ("nothing",))],
                         ["ae.safetensors", "flux2-vae.safetensors", "qwen_image_vae.safetensors", None])
        self.assertIsNone(comfy.part_named(["sdxl_vae.safetensors"], ("ae",)))   # "ae" is no part of "vae"
        # TRELLIS.2's DINOv3 (ViT-L) and Direct3D-V3's (ViT-H) side by side: each finds its own,
        # though H comes first by name; neither takes the other when its own is missing.
        from nyxdiffusion import mesh as meshes

        dinos = ["dino_v3_vit_h_bf16.safetensors", "dino_v3_vit_l.safetensors"]
        self.assertEqual((comfy.part_named(dinos, meshes.FAMILIES["trellis2"]["encoder"]), comfy.part_named(dinos, meshes.REFINE["encoder"])),
                         ("dino_v3_vit_l.safetensors", "dino_v3_vit_h_bf16.safetensors"))
        self.assertIsNone(comfy.part_named(dinos[:1], meshes.FAMILIES["trellis2"]["encoder"]))
        self.assertIsNone(comfy.part_named(dinos[1:], meshes.REFINE["encoder"]))
        del header
        # Outside ComfyUI there are no such models, and a host that has none says so to the page.
        host = comfy.ComfyHost()
        self.assertEqual((host.model_defaults(), host.family("a.safetensors"), host.family(None)), ({}, None, None))
        self.assertEqual(Works(FakeHost(), self.folder).answer_options()[1]["modelDefaults"], {})

    def test_a_figure_counts_when_enough_of_its_body_is_found_for_sure(self):
        from nyxdiffusion.comfy import seen_clearly

        def person(*sure):
            points = []
            for value in sure:
                points.extend([10.0, 20.0, value])
            return {"pose_keypoints_2d": points}

        clear = person(0.9, 0.8, 0.9, 0.7, 0.9, 0.6, 0.2, 0.1)
        guessed = person(0.9, 0.2, 0.1, 0.05, 0.0, 0.1, 0.2, 0.1)   # the whole picture taken for a figure, with no one in it
        self.assertTrue(seen_clearly([{"people": [clear]}]))
        self.assertTrue(seen_clearly([{"people": [guessed, clear]}]))
        self.assertFalse(seen_clearly([{"people": [guessed]}]))
        self.assertEqual([seen_clearly(nothing) for nothing in ([], None, [{"people": []}], [{}], ["x"], [{"people": [{}]}])], [False] * 6)

    def test_a_pass_over_a_picture_runs_the_share_of_steps_its_strength_is(self):
        from nyxdiffusion.comfy import steps_for

        self.assertEqual((steps_for(25, 1.0), steps_for(25, 0.4), steps_for(28, 0.3)), (25, 10, 8))
        self.assertEqual((steps_for(4, 0.05), steps_for(0, 0.5)), (1, 1))   # never none at all

    def test_the_tools_of_fix_hand_their_passes_to_the_one_masked_pass(self):
        import numpy as np
        from PIL import Image

        from nyxdiffusion.comfy import ComfyHost
        from nyxdiffusion.tools.anatomy import passes

        calls = []

        class Stub(ComfyHost):
            def samplers(self):
                return ["euler", "euler_ancestral"]

            def schedulers(self):
                return ["normal", "karras"]

            def _run(self, work):
                return work()

            def _masked(self, image, area, prompt, negative, strength, seed, settings, resolution, padding, blur=6.0,
                        levels=None, guide=None, checkpoint=None, turbo=None, looks=None, mix=None, turns=0):
                calls.append(dict(turns=turns, prompt=prompt, negative=negative, strength=strength, seed=seed, settings=settings,
                                  resolution=resolution, padding=padding, blur=blur, levels=levels, guide=guide,
                                  checkpoint=checkpoint, looks=looks, pixels=int(area.sum())))
                out = image.copy()
                out[area] = 255
                return out

        host = Stub()
        picture = Image.new("RGB", (64, 48), (10, 20, 30))
        mask = Image.new("L", (64, 48), 0)
        mask.paste(255, (8, 8, 24, 20))

        # Repaint: the spot's own words, the picture's negative, settings and checkpoint.
        made, _ = host.repaint(picture, mask, {"negative": "blurry", "sampler": "Euler a", "scheduler": "karras",
                                               "steps": 20, "cfg": 6, "model": "a.safetensors"},
                               {"prompt": "red balloon", "strength": 0.7, "seed": 5})
        self.assertEqual(made.size, picture.size)
        self.assertEqual(made.getpixel((10, 10)), (255, 255, 255))
        self.assertEqual(made.getpixel((40, 40)), (10, 20, 30))
        call = calls.pop()
        self.assertEqual((call["prompt"], call["negative"], call["strength"], call["seed"], call["pixels"]),
                         ("red balloon", "blurry", 0.7, 5, 16 * 12))
        # A sampler of the A1111 family gives way to this host's own; a schedule it has is kept.
        self.assertEqual(call["settings"], {"steps": 20, "cfg": 6.0, "sampler": "euler_ancestral", "scheduler": "karras"})
        self.assertEqual((call["resolution"], call["padding"], call["blur"], call["checkpoint"]), (1024, 64, 8.0, "a.safetensors"))
        self.assertEqual((call["looks"], call["turns"]), (None, 0))
        with self.assertRaises(RuntimeError):
            host.repaint(picture, Image.new("L", (64, 48), 0), {}, {"prompt": "x", "strength": 0.5, "seed": 1})

        # Made to fit what is around it, by the turns of its family; the step caches of the picture are
        # left out then, its other options kept. Another family's is refused.
        from nyxdiffusion import around

        family, turns = sorted(around.TURNS.items())[0]
        host._checkpoint_for = lambda wanted: wanted
        host.family = lambda name: {"a.safetensors": family}.get(name)
        host._check_sampling = lambda params: None
        asked = {"prompt": "red balloon", "strength": 0.7, "seed": 5, "around": True}
        options = {"easycache": {"threshold": 0.2}, "rescale": {"multiplier": 0.7}}
        host.repaint(picture, mask, {"model": "a.safetensors", "sampling": options}, asked)
        call = calls.pop()
        self.assertEqual((call["turns"], call["guide"], call["settings"]["sampling"]), (turns, None, {"rescale": {"multiplier": 0.7}}))
        with self.assertRaises(RuntimeError) as raised:
            host.repaint(picture, mask, {"model": "b.safetensors"}, asked)
        self.assertIn("Fit what is around does not work with this checkpoint", str(raised.exception))
        self.assertEqual(calls, [])

        # Anatomy: the tool's own settings, its strength map and its guide.
        tool = host.anatomy()
        self.assertTrue(tool.can_inpaint())
        # The sampler this host starts with comes first: the tool's page takes the first of the
        # list when it has none of the name it knows.
        self.assertEqual((tool.name, tool.samplers()), ("comfyui", ["euler_ancestral", "euler"]))
        self.assertEqual(host.text().samplers(), ["euler_ancestral", "euler"])
        rgb = np.zeros((48, 64, 3), np.uint8)
        area = np.zeros((48, 64), bool)
        area[4:10, 4:10] = True
        levels = np.where(area, 0.5, 0.0).astype(np.float32)
        model = {"sampler": "euler", "steps": 28, "cfg": 5.0, "resolution": 768, "padding": 120, "blur": 6, "levels": levels}
        guide = passes.Guide(np.zeros((48, 64, 3), np.uint8), "depth", 0.7, 0.5, "promax.safetensors")
        out = tool.inpaint(rgb, area, "hand", "bad", 0.45, 9, model, guide=guide)
        self.assertEqual(out.shape, rgb.shape)
        call = calls.pop()
        self.assertEqual((call["prompt"], call["strength"], call["seed"], call["resolution"], call["padding"], call["blur"]),
                         ("hand", 0.45, 9, 768, 120, 6.0))
        self.assertEqual(call["settings"]["sampler"], "euler")
        self.assertIs(call["levels"], levels)
        self.assertEqual((call["guide"]["model"], call["guide"]["kind"], call["guide"]["weight"], call["guide"]["end"]),
                         ("promax.safetensors", "depth", 0.7, 0.5))
        self.assertIsNone(call["checkpoint"])   # nothing is known of the picture: the one used last
        tool.inpaint(rgb, area, "hand", "bad", 0.45, 9, dict(model, params={"model": "a.safetensors", "scheduler": "karras", "lent": True}))
        call = calls.pop()
        self.assertEqual((call["checkpoint"], call["settings"]["scheduler"]), ("a.safetensors", "karras"))
        with self.assertRaisesRegex(RuntimeError, "gone"):
            tool.inpaint(rgb, area, "hand", "bad", 0.45, 9, dict(model, params={"refused": "gone"}))
        with self.assertRaises(RuntimeError):   # a guide with no model named must not pass for one
            tool.inpaint(rgb, area, "hand", "bad", 0.45, 9, model, guide=passes.Guide(rgb, "depth"))

        # Text: the mask of the selection, an edge as soft as the letters are tall, the guide by edges.
        words = host.text()
        self.assertTrue(words.can_blend())
        box = np.array([[16, 16], [44, 16], [44, 28], [16, 28]], np.float32)

        class Line(object):   # what the pass reads of a text tool's selection
            def outline_points(self):
                return box

            def letters_area(self):
                return box

            def letters_height(self):
                return 10.0

            def height(self):
                return 12.0

        selection = Line()
        blended = words.blend(picture, selection, {"prompt": "shirt", "negative": "", "strength": 0.3, "steps": 24,
                                                    "cfg": 5.0, "sampler": "Euler a", "resolution": 1024, "padding": 64,
                                                    "seed": 3, "guide": "canny.safetensors", "guideWeight": 0.6})
        self.assertEqual(blended.size, picture.size)
        call = calls.pop()
        self.assertEqual((call["prompt"], call["strength"], call["seed"], call["resolution"], call["padding"]),
                         ("shirt", 0.3, 3, 1024, 64))
        self.assertEqual(call["blur"], float(max(2, round(0.3 * selection.height()))))
        self.assertGreater(call["pixels"], 0)
        self.assertEqual((call["guide"]["model"], call["guide"]["kind"], call["guide"]["image"]), ("canny.safetensors", "outline", None))

    def test_the_one_being_made_may_look_at_the_references_and_they_stay_as_they_are(self):
        try:
            import torch
        except ImportError:
            self.skipTest("torch is not installed here")
        from PIL import Image

        from nyxdiffusion.comfy import ComfyHost

        class Sampling(object):
            def percent_to_sigma(self, percent):
                return 10.0 * (1.0 - percent)   # falls from 10 to 0 over the steps

        class Model(object):
            patch = None

            def clone(self):
                return Model()

            def get_model_object(self, name):
                return Sampling()

            def set_model_attn1_patch(self, patch):
                self.patch = patch

        class Vae(object):
            def encode(self, pixels):
                return torch.full([1, 4, pixels.shape[1] // 8, pixels.shape[2] // 8], float(pixels.mean()))

        host = ComfyHost()
        looks = [{"kind": "character", "weight": 1.0, "image": Image.new("RGB", (40, 90), (255, 255, 255))},
                 {"kind": "character", "weight": 0.5, "image": Image.new("RGB", (90, 40), (0, 0, 0))}]
        own = {"samples": torch.zeros([1, 4, 8, 8])}
        model, latent = host._like(Model(), Vae(), looks, own, 64, 64)
        # The references stand before the picture, each cut to its shape, and are not repainted.
        self.assertEqual(list(latent["samples"].shape), [3, 4, 8, 8])
        self.assertEqual([float(latent["samples"][n].mean()) for n in range(3)], [1.0, 0.0, 0.0])
        self.assertEqual([float(latent["noise_mask"][n].mean()) for n in range(3)], [0.0, 0.0, 1.0])

        # Two halves of a batch, the positive and the negative: 3 pictures each, 5 tokens, 2 wide.
        q = torch.arange(6 * 5 * 2, dtype=torch.float32).reshape(6, 5, 2)
        k = -q
        early = model.patch(q, k, k, {"sigmas": torch.tensor([9.0])})[1]
        self.assertEqual(list(early.shape), [6, 15, 2])
        for half in (0, 3):
            self.assertTrue(torch.equal(early[half + 2, :5], k[half + 2]))          # its own keys
            self.assertTrue(torch.equal(early[half + 2, 5:10], q[half]))            # the first reference
            self.assertTrue(torch.equal(early[half + 2, 10:], q[half + 1]))         # the second
            self.assertTrue(torch.equal(early[half, 5:10], k[half]))                # a reference looks at itself alone
        # A pass over a picture does the last part of the steps: a weight of 0.5 is the half of those.
        partly = host._like(Model(), Vae(), looks, own, 64, 64, denoise=0.4)[0].patch
        self.assertTrue(torch.equal(partly(q, k, k, {"sigmas": torch.tensor([3.5])})[1][2, 10:], q[1]))
        self.assertTrue(torch.equal(partly(q, k, k, {"sigmas": torch.tensor([1.5])})[1][2, 10:], k[2]))
        # Past the half of the steps the reference of weight 0.5 is no longer followed.
        late = model.patch(q, k, k, {"sigmas": torch.tensor([3.0])})[1]
        self.assertTrue(torch.equal(late[2, 5:10], q[0]))
        self.assertTrue(torch.equal(late[2, 10:], k[2]))
        # [GEN-073] One with a start is not looked at before that share of the steps; a pass over a
        # picture, whose frame is there already, follows it from its beginning.
        later = [dict(looks[0], start=0.2)]
        two = torch.arange(4 * 5 * 2, dtype=torch.float32).reshape(4, 5, 2)
        for denoise, sigma, followed in ((1.0, 9.0, False), (1.0, 8.0, True), (1.0, 1.0, True), (0.95, 9.4, True)):
            patch = host._like(Model(), Vae(), later, own, 64, 64, denoise=denoise)[0].patch
            seen = patch(two, -two, -two, {"sigmas": torch.tensor([sigma])})[1][1, 5:10]
            self.assertTrue(torch.equal(seen, two[0] if followed else -two[1]), (denoise, sigma))

    def test_animas_reference_with_a_start_is_handed_over_from_there_on(self):
        """[GEN-073] Before it the model runs as it would without the adapter; a pass over a picture
        follows from its beginning."""
        try:
            import torch
        except ImportError:
            self.skipTest("torch is not installed here")
        from unittest import mock
        from PIL import Image

        from nyxdiffusion.comfy import ComfyHost
        from nyxdiffusion.tools import animaip

        class Model(object):
            def __init__(self):
                self.model_options = {}

            def get_model_object(self, name):
                return type("Sampling", (), {"percent_to_sigma": staticmethod(lambda percent: 1.0 - percent)})()

            def set_model_unet_function_wrapper(self, wrapper):
                self.model_options["model_function_wrapper"] = wrapper

        class Apply(object):
            def apply(self, model, adapter, shown, strength):
                made = Model()
                made.set_model_unet_function_wrapper(lambda run, given: "followed")
                return (made,)

        host = ComfyHost()
        host._adapter = ("ip", "adapter")
        host._anima_adapter = lambda: ("ip", "reader")
        nodes = type(sys)("nodes")
        nodes.AnimaIPAdapterApply = Apply
        look = {"kind": "character", "weight": 1.0, "image": Image.new("RGB", (8, 8))}
        ask = lambda made, sigma: made.model_options["model_function_wrapper"](  # noqa: E731
            lambda *given, **more: "plain", {"input": 0, "timestep": torch.tensor([sigma]), "c": {}})
        with mock.patch.object(animaip, "nodes", nodes, create=True), mock.patch.dict(sys.modules, {"nyxdiffusion.tools.animaip.nodes": nodes}):
            late = host._like_anima(Model(), [dict(look, start=0.2)])
            self.assertEqual([ask(late, sigma) for sigma in (1.0, 0.9, 0.8, 0.1)], ["plain", "plain", "followed", "followed"])
            self.assertEqual(ask(host._like_anima(Model(), [look]), 1.0), "followed")
            self.assertEqual(ask(host._like_anima(Model(), [dict(look, start=0.2)], again=True), 1.0), "followed")
            before = Model()
            before.set_model_unet_function_wrapper(lambda run, given: "another's")
            self.assertEqual(ask(host._like_anima(before, [dict(look, start=0.2)]), 1.0), "another's")

    def test_a_mix_of_two_noises_is_still_noise(self):
        try:
            import torch
        except ImportError:
            self.skipTest("torch is not installed here")
        from nyxdiffusion.comfy import _slerp

        generator = torch.Generator().manual_seed(1)
        first = torch.randn([1, 4, 32, 32], generator=generator)
        second = torch.randn([1, 4, 32, 32], generator=generator)
        self.assertTrue(torch.equal(_slerp(first, first, 0.3), first))
        self.assertTrue(torch.allclose(_slerp(first, second, 0.0), first, atol=1e-5))
        self.assertTrue(torch.allclose(_slerp(first, second, 1.0), second, atol=1e-5))
        half = _slerp(first, second, 0.5)
        self.assertEqual(half.shape, first.shape)
        self.assertAlmostEqual(float(half.std()), 1.0, delta=0.08)          # a straight mix would give about 0.7
        self.assertLess(float((0.5 * first + 0.5 * second).std()), 0.8)
