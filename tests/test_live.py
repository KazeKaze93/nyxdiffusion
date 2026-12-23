"""The live picture of the work (nyxdiffusion/live.py): the frames of the steps, the spot a
detailer is on, one picture left out while the rest of its job goes on, and the steps kept by
the app's server for the page to run back through (app/server/src/paths.rs)."""
import base64
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

try:
    import torch
except ImportError:
    torch = None

from nyxdiffusion import detail, live, tiled  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

import test_keep_rust as keep_rust  # noqa: E402
from test_keep_rust import setUpModule  # noqa: E402,F401


def wait_for(done, timeout=20.0):
    end = time.time() + timeout
    while time.time() < end:
        if done():
            return True
        time.sleep(0.01)
    return False


def flat(*colours):
    """A frame of one flat picture for each colour."""
    return live.Frame(lambda: [Image.new("RGB", (6, 8), colour) for colour in colours])


def shown(url):
    """The middle pixel of a frame as the page is sent it."""
    head, data = url.split(",", 1)
    assert head == "data:image/jpeg;base64"
    picture = Image.open(io.BytesIO(base64.b64decode(data)))
    return picture.getpixel((picture.width // 2, picture.height // 2))


def near(one, other, by=6):
    return all(abs(a - b) <= by for a, b in zip(one, other))


class LiveTest(unittest.TestCase):
    def setUp(self):
        self.live = live.Live()
        self.made = []

    def start(self, count=1, **more):
        self.live.open("job", lambda: len(self.made))
        self.live.begin(count, **more)
        return self.live.told()

    def test_nothing_is_said_with_no_job(self):
        self.live.begin(2)
        self.live.step(1, 4, flat("red"))
        self.live.box(0, 0, 1, 1, 2, 2)
        self.assertEqual(self.live.told()["job"], "")
        self.assertFalse(self.live.wants())
        self.assertEqual(self.live.path(0), (b"", 0))
        self.assertEqual(self.live.end(), set())
        self.live.close()  # one too many does nothing

    def test_the_newest_frame_is_told_once(self):
        first = self.start(2)
        self.assertEqual((first["job"], first["at"], first["count"], first["frames"], first["steps"]), ("job", 0, 2, [], 0))
        self.live.step(1, 4, flat("red", "blue"))
        self.live.step(2, 4, flat((0, 200, 0), "white"))
        told = self.live.told(first["seq"])
        self.assertEqual((told["step"], told["steps"], len(told["frames"])), (2, 4, 2))
        self.assertTrue(near(shown(told["frames"][0]), (0, 200, 0)) and near(shown(told["frames"][1]), (255, 255, 255)))
        self.assertEqual(self.live.told(told["seq"]), {"seq": told["seq"]})
        # The number of its first picture is how many the job has made.
        self.live.end()
        self.made += ["a", "b"]
        self.live.begin(1)
        told = self.live.told(told["seq"])
        self.assertEqual((told["at"], told["unit"], told["frames"]), (2, first["unit"] + 1, []))

    def test_a_frame_still_on_its_way_is_asked_for_again(self):
        self.start()
        ready = []
        self.live.step(1, 2, flat("red"))
        self.live.step(2, 2, live.Frame(lambda: [Image.new("RGB", (4, 4), "blue")], ready=lambda: bool(ready)))
        told = self.live.told()
        self.assertTrue(near(shown(told["frames"][0]), (254, 0, 0)))
        self.assertEqual((told["step"], told["seq"]), (2, -1))
        ready.append(1)
        told = self.live.told(told["seq"])
        self.assertTrue(near(shown(told["frames"][0]), (0, 0, 254)))
        self.assertGreater(told["seq"], 0)

    def test_a_pass_of_another_thread_is_no_part_of_it(self):
        first = self.start()
        wanted = []

        def tool():
            wanted.append(self.live.wants())
            self.live.step(3, 4, flat("red"))
            self.live.box(0, 0, 1, 1, 2, 2)
            self.live.begin(5)
        other = threading.Thread(target=tool)
        other.start()
        other.join()
        self.assertEqual(wanted, [False])
        self.assertEqual(self.live.told(first["seq"]), {"seq": first["seq"]})
        self.assertTrue(self.live.wants())

    def test_only_this_work_can_be_skipped_and_the_pass_stops_when_nothing_of_it_is_wanted(self):
        stopped = []
        first = self.start(2, interrupt=lambda: stopped.append(1))
        for unit, place in ((first["unit"] - 1, 0), (first["unit"] + 1, 0), (first["unit"], 2), (first["unit"], -1)):
            self.assertEqual(self.live.skip(unit, place), "")
        self.assertEqual(self.live.skip(first["unit"], 1), "job")
        self.assertEqual((self.live.told()["dropped"], stopped), ([1], []))
        self.assertEqual(self.live.skip(first["unit"], 1), "", "a second press leaves out nothing more")
        self.assertEqual(self.live.skip(first["unit"], 0), "job")
        self.assertEqual(stopped, [1])
        self.assertEqual(self.live.end(), {0, 1})
        # Made: too late.
        self.live.begin(1, interrupt=lambda: stopped.append(1))
        unit = self.live.told()["unit"]
        self.assertEqual(self.live.dropped(), set())
        self.live.end()
        self.assertEqual((self.live.skip(unit, 0), stopped), ("", [1]))

    def test_a_job_whose_pictures_have_no_tile_is_not_skipped(self):
        self.live.open("cards", skips=False)
        self.live.begin(1)
        self.assertEqual(self.live.skip(self.live.told()["unit"], 0), "")

    def test_a_job_let_go_first_leaves_the_paused_one_as_it_was(self):
        self.live.open("cards", lambda: 7, skips=False)
        self.live.open("sheet", lambda: 0)
        self.live.begin(1)
        self.assertEqual(self.live.told()["job"], "sheet")
        self.live.close()
        self.live.begin(1)
        told = self.live.told()
        self.assertEqual((told["job"], told["at"]), ("cards", 7))

    def test_a_finish_says_its_spot_and_shows_no_frames(self):
        self.start(source="picture")
        self.assertFalse(self.live.wants(), "its first frames would only blur a sharp picture")
        self.live.stage("detail", "face")
        self.live.box(100, 50, 200, 100, 400, 200)
        told = self.live.told()
        self.assertEqual((told["source"], told["stage"], told["name"], told["box"]), ("picture", "detail", "face", [0.25, 0.25, 0.5, 0.5]))
        self.live.stage("detail", "hands")
        self.assertIsNone(self.live.told()["box"], "the next detailer has found nothing yet")

    def test_the_path_is_one_strip_of_every_step(self):
        self.start(2)
        for number, pair in enumerate((("red", "black"), ("white", "blue"), ("lime", "red"))):
            self.live.step(number + 1, 3, flat(*pair))
        self.live.end()
        strip, count = self.live.path(1)
        picture = Image.open(io.BytesIO(strip)).convert("RGB")
        self.assertEqual((count, picture.size), (3, (18, 8)))
        self.assertTrue(near(picture.getpixel((2, 4)), (0, 0, 0), 30) and near(picture.getpixel((9, 4)), (0, 0, 255), 30))
        self.assertEqual(self.live.path(2), (b"", 0))
        # Many steps: some of them, the first and the last among them.
        self.assertEqual(live.spread(3, 5), [0, 1, 2])
        self.assertEqual(live.spread(48, 48), list(range(48)))
        for count in (49, 97, 150):
            places = live.spread(count, 48)
            self.assertEqual((len(places), places[0], places[-1]), (48, 0, count - 1))
            self.assertEqual(places, sorted(set(places)))


@unittest.skipIf(torch is None, "needs torch")
class LatentTest(unittest.TestCase):
    class Format(object):
        latent_rgb_factors = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.0, 0.0, 0.0]]
        latent_rgb_factors_bias = [0.0, 0.0, 1.0]

    def frame(self, x0, count=1, form=Format):
        return live.of_latent(x0, form, count)

    def test_the_colours_are_the_familys_own(self):
        x0 = torch.zeros(2, 4, 5, 3)
        x0[1, 0] = 1.0     # red as far as it goes
        x0[1, 1] = -1.0    # green not at all
        x0[1, 1, 0, 2] = float("nan")
        made = self.frame(x0).pictures()          # the last of the batch: references stand before it
        self.assertEqual((len(made), made[0].size, made[0].getpixel((0, 0))), (1, (3, 5), (255, 0, 255)))
        self.assertEqual(made[0].getpixel((2, 0)), (0, 0, 0), "a broken number is black, not an error")
        both = self.frame(x0, 2).pictures()
        self.assertEqual([one.getpixel((0, 1)) for one in both], [(127, 127, 255), (255, 0, 255)])

    def test_films_latents_and_large_ones(self):
        self.assertEqual(self.frame(torch.zeros(1, 4, 1, 6, 9)).pictures()[0].size, (9, 6))
        self.assertEqual(self.frame(torch.zeros(1, 4, 256, 100)).pictures()[0].size, (100, 256))
        self.assertEqual(self.frame(torch.zeros(1, 4, 257, 100)).pictures()[0].size, (50, 128))

        class Packed(self.Format):
            latent_rgb_factors_bias = None
            latent_rgb_factors_reshape = staticmethod(lambda x: x.reshape(x.shape[0], 4, x.shape[2] * 2, x.shape[3] * 2))
        self.assertEqual(self.frame(torch.zeros(1, 16, 4, 5), form=Packed).pictures()[0].size, (10, 8))

    def test_a_family_with_no_factors_shows_none(self):
        class Plain(object):
            latent_rgb_factors = None
        self.assertIsNone(self.frame(torch.zeros(1, 4, 4, 4), form=Plain))
        self.assertIsNone(self.frame(torch.zeros(1, 16, 4, 4)), "the factors are of another latent")

    @unittest.skipUnless(torch is not None and torch.cuda.is_available(), "needs a graphics card")
    def test_the_card_is_not_waited_for(self):
        frame = self.frame(torch.ones(1, 4, 8, 8, device="cuda", dtype=torch.float16))
        self.assertEqual(frame.pictures()[0].getpixel((3, 3)), (255, 255, 255))
        self.assertTrue(frame.ready())


class SkipTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-live-")
        self.host = FakeHost(delay=0.4)
        self.works = Works(self.host, self.folder)

    def tearDown(self):
        wait_for(lambda: not self.works.queue.busy())
        self.works.library.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    def told(self, fits):
        """What /live says once it `fits`."""
        found = []

        def look():
            now = self.works.answer_live({"seen": "-1"})[1]
            if now.get("job") and fits(now):
                found.append(now)
            return bool(found)
        self.assertTrue(wait_for(look))
        return found[0]

    def sheet(self, count=3, **more):
        status, body = self.works.answer_sheet({"request": dict({"prompt": "x", "count": count, "seed": 40, "width": 256, "height": 320}, **more)})
        self.assertEqual(status, 200)
        return body["job"]["id"]

    def finished(self):
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        return self.works.answer_jobs()[1]["jobs"][-1]

    def test_one_picture_of_a_sheet_is_left_out(self):
        job_id = self.sheet()
        now = self.told(lambda one: one["at"] == 1 and one["frames"])
        self.assertEqual((now["job"], now["count"], now["steps"]), (job_id, 1, 4))
        self.assertEqual(self.works.answer_live_skip({"unit": now["unit"], "place": 0}), (200, {"skipped": True}))
        self.assertEqual(self.works.answer_live_skip({"unit": now["unit"], "place": 0}), (200, {"skipped": False}))
        job = self.finished()
        self.assertEqual((job["state"], job["done"], job["total"], job["notes"], job["error"]), ("done", 2, 2, {"skipped": 1}, ""))
        pictures = self.works.answer_library()[1]["sheets"][0]["pictures"]
        self.assertEqual(sorted(one["params"]["seed"] for one in pictures), [40, 42])
        self.assertFalse([key for one in pictures for key in one["params"] if key.startswith("_")])
        self.assertEqual(self.works.answer_live()[1]["job"], "")

    def test_a_skip_that_says_nothing_of_use_is_refused(self):
        for body in ({}, {"unit": 1}, {"unit": "1", "place": 0}, {"unit": True, "place": 0}, {"unit": 1, "place": 0.0}):
            self.assertEqual(self.works.answer_live_skip(body)[0], 400, body)
        self.assertEqual(self.works.answer_live_skip({"unit": 1, "place": 0}), (200, {"skipped": False}))
        self.assertIn("seq", self.works.answer_live({"seen": "soon"})[1])

    def test_the_only_picture_left_out_ends_the_job(self):
        self.sheet(1)
        now = self.told(lambda one: True)
        self.works.answer_live_skip({"unit": now["unit"], "place": 0})
        job = self.finished()
        self.assertEqual((job["state"], job["done"], job["total"], job["progress"]), ("done", 0, 0, 1.0))

    def test_one_picture_of_a_finish_is_left_out_while_its_details_are_made(self):
        self.left_out_in_details(stops=True)

    def test_and_when_the_pass_was_over_before_it_could_be_stopped(self):
        self.left_out_in_details(stops=False)

    def left_out_in_details(self, stops):
        self.host.delay = 0.0
        self.sheet(2)
        self.finished()
        ids = [one["id"] for one in self.works.answer_library()[1]["sheets"][0]["pictures"]]
        self.host.delay = 0.3
        spot = Image.new("L", (256, 320), 0)
        spot.paste(255, (64, 80, 128, 160))
        plan = [{"name": "face", "model": "f.pt", "confidence": 0.3, "strength": 0.3, "top": 0, "grow": 0}]
        asked = []
        repaint = self.host.repaint

        def painted(image, mask, params, how):
            asked.append(self.works.live.told()["source"])
            made = repaint(image, mask, params, how)
            if stops and self.works.live.dropped():
                raise RuntimeError("The pass was stopped.")  # what an interrupted pass says
            return made
        self.host.repaint = painted
        with mock.patch.object(detail, "find", lambda image, model, confidence: [(0.9, spot), (0.8, spot)]), \
                mock.patch.object(detail.run, "__defaults__", (lambda image, model, confidence: [(0.9, spot), (0.8, spot)],) + detail.run.__defaults__[1:]), \
                mock.patch.object(self.works, "detail_plan", lambda steps=None: plan):
            status, _ = self.works.answer_finish({"ids": ids, "how": {"scale": 1.0, "denoise": 0.3, "detail": True}})
            self.assertEqual(status, 200)
            now = self.told(lambda one: one["stage"] == "detail")
            self.assertEqual((now["source"], now["name"]), (ids[0], "face"))
            self.assertEqual(self.works.answer_live_skip({"unit": now["unit"], "place": 0})[1], {"skipped": True})
            job = self.finished()
        self.assertEqual((job["state"], job["done"], job["total"], job["error"]), ("done", 1, 1, ""))
        self.assertEqual(asked, [ids[0], ids[1], ids[1]], "its second place was not gone over")
        self.assertEqual(self.works.library.get(job["pictures"][0])["parent"], ids[1])

    def test_a_finish_that_fails_by_itself_still_fails(self):
        self.host.delay = 0.0
        self.sheet(1)
        self.finished()
        picture = self.works.answer_library()[1]["sheets"][0]["pictures"][0]["id"]

        def broken(image, params, how):
            raise RuntimeError("no memory")
        self.host.finish = broken
        with mock.patch("traceback.print_exc"):
            self.works.answer_finish({"ids": [picture], "how": {"scale": 1.0, "denoise": 0.3}})
            job = self.finished()
        self.assertEqual((job["state"], job["error"]), ("failed", "RuntimeError: no memory"))


class PassesTest(unittest.TestCase):
    """ComfyHost.generate(): what is left out of a pass of several."""

    def make(self, drops, count=5, batch=2, too_many=None):
        """The seeds made; drops: {seed: seeds to leave out while it is being made}."""
        from test_batching import PassesTest as Batches

        host, passes = Batches().host()
        host.live = live.Live()
        host.live.open("job")
        stops = []
        host.interrupt = lambda: stops.append(1)
        told = host._made

        def made(request, params, references, family, batch=None, **more):
            seeds = [one["seed"] for one in batch] if batch else [params["seed"]]
            unit = host.live.told()["unit"]
            for seed in seeds:
                for other in drops.get(seed, []):
                    if other in seeds:
                        host.live.skip(unit, seeds.index(other))
            if too_many and len(seeds) > too_many:
                raise RuntimeError("CUDA out of memory. Tried to allocate 2.00 GiB")
            if len(host.live.dropped()) == len(seeds):
                return None  # the pass was stopped
            return told(request, params, references, family, batch=batch, **more)
        host._made = made
        kept = []
        host.generate({"prompt": "x", "negative": "", "sampler": "euler", "seed": 10, "batch": batch}, count,
                      lambda image, params, infotext: kept.append((params["seed"], params["_place"])), lambda: False)
        return kept, len(stops)

    def test_the_others_of_the_pass_are_kept_at_their_places(self):
        self.assertEqual(self.make({10: [10]}), ([(11, 1), (12, 0), (13, 1), (14, 0)], 0))
        self.assertEqual(self.make({}), ([(10, 0), (11, 1), (12, 0), (13, 1), (14, 0)], 0))

    def test_a_pass_with_nothing_wanted_is_stopped_and_the_next_goes_on(self):
        self.assertEqual(self.make({12: [12, 13]}), ([(10, 0), (11, 1), (14, 0)], 1))
        self.assertEqual(self.make({14: [14]}), ([(10, 0), (11, 1), (12, 0), (13, 1)], 1))

    def test_what_was_left_out_of_a_pass_with_no_memory_stays_out(self):
        with self.assertLogs(level="WARNING"), mock.patch("nyxdiffusion.comfy._free_memory"):
            self.assertEqual(self.make({10: [11]}, count=4, batch=4, too_many=2)[0], [(10, 0), (12, 1), (13, 0)])

    def test_a_pass_stopped_by_a_cancel_ends_the_run(self):
        from test_batching import PassesTest as Batches

        host, _ = Batches().host()
        host._on_queue = lambda run, stopped: None
        made = []
        host.generate({"prompt": "x", "negative": "", "sampler": "euler", "seed": 10}, 3, lambda *all_of_it: made.append(1), lambda: False)
        self.assertEqual(made, [])


@unittest.skipIf(torch is None, "needs torch")
class SpotsTest(unittest.TestCase):
    def test_each_tile_is_told(self):
        told = []
        tiled.Tiles(on_tile=lambda *box: told.append(box)).run(lambda part, t, **c: part, torch.zeros(1, 4, 216, 168), 1.0, {})
        self.assertEqual(told, [(left, top, width, height, 168, 216) for top, left, height, width in tiled.boxes(216, 168, 128, 16)])

    def test_each_detailer_is_told_before_it_looks(self):
        said = []
        steps = [{"name": name, "model": name, "confidence": 0.5, "strength": 0.3, "top": 0, "grow": 0} for name in ("face", "hands")]
        detail.run(Image.new("RGB", (8, 8)), {}, None, steps, finder=lambda image, model, confidence: said.append("look " + model) or [],
                   on_step=said.append)
        self.assertEqual(said, ["face", "look face", "hands", "look hands"])


class PathTest(keep_rust.Both):
    """The steps of a picture, handed by the engine to nyxd-serve and read by the page."""

    def ask(self, path, data=None, key=None):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data)
        if data is not None:
            request.add_header("Content-Type", "application/octet-stream")
        if key:
            request.add_header("x-nyxd-worker-key", key)
        try:
            with urllib.request.urlopen(request, timeout=20) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def test_the_steps_of_a_sheets_pictures_are_kept_until_the_app_closes(self):
        self.works.host.delay = 0.05
        self.queue.submit("sheet", {"prompt": "x", "negative": "", "seed": 5, "width": 256, "height": 320, "sheet": "s", "count": 2,
                                    "cells": [{"prompt": "x", "negative": "", "seed": seed, "width": 256, "height": 320} for seed in (5, 6)]}, 2)
        self.assertTrue(wait_for(lambda: self.queue.state()[-1]["state"] == "done"), self.queue.state())
        strips = []
        for picture in self.queue.state()[-1]["pictures"]:
            status, path = self.ask("/live/path/" + picture)
            self.assertEqual((status, path["count"]), (200, 4))
            strip = Image.open(io.BytesIO(base64.b64decode(path["strip"].split(",", 1)[1])))
            self.assertEqual(strip.size, (4 * 32, 40))
            strips.append(path["strip"])
        self.assertNotEqual(strips[0], strips[1], "each picture has its own")
        self.assertEqual(self.ask("/live/path/" + "0" * 32), (200, {"count": 0, "strip": ""}))

    def test_only_the_engine_hands_steps_and_only_a_jpeg(self):
        jpeg = live.jpeg(Image.new("RGB", (8, 8)))
        self.assertEqual(self.ask("/worker/live/a?count=1", jpeg)[0], 403)
        for path, data in (("/worker/live/a?count=0", jpeg), ("/worker/live/a", jpeg), ("/worker/live/a?count=x", jpeg), ("/worker/live/a?count=1", b"<svg>")):
            self.assertEqual(self.ask(path, data, keep_rust.KEY)[0], 400, path)
        self.assertEqual(self.ask("/live/path/a")[1]["count"], 0)
        self.assertEqual(self.ask("/worker/live/a?count=1", jpeg, keep_rust.KEY), (200, {}))
        self.assertEqual(self.ask("/live/path/a")[1]["count"], 1)

    def test_a_picture_is_kept_when_its_steps_cannot_be(self):
        self.works.live.open("job")
        self.works.live.begin(1)
        self.works.live.step(1, 1, flat("red"))
        with mock.patch("traceback.print_exc"), mock.patch.object(self.queue, "hand", side_effect=OSError("gone")):
            self.works._keep_path("a", 0)
        self.assertEqual(self.ask("/live/path/a")[1]["count"], 0)
        self.works._keep_path("a", 0)
        self.assertEqual(self.ask("/live/path/a")[1]["count"], 1)


if __name__ == "__main__":
    unittest.main()
