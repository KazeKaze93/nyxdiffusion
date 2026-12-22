"""Card pictures (nyxdiffusion.card_pictures): the store, Style Grid's thumbnails read only, the
routes, and the job that makes them."""
import hashlib
import io
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import card_pictures  # noqa: E402
from nyxdiffusion.card_pictures import CardPictures, StyleGrid, key_of  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.jobs import Queue  # noqa: E402
from nyxdiffusion import web as card_pictures_web  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

DEMO = ('"name","prompt","negative_prompt","description","category"\r\n'
        '"Lighting_Neon_Night","neon lights, night city","daylight","",""\r\n'
        '"Lighting_Golden_Hour","golden hour, warm light","","",""\r\n'
        '"Lighting_Candle","candlelight, {prompt}, dim room","","",""\r\n'
        '"Lighting_Overcast","overcast sky, soft light","","",""\r\n')
OTHER = ('"name","prompt","negative_prompt","description","category"\r\n'
         '"Lighting_Neon_Night","pink neon, rain","","",""\r\n')


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return False


def thumbnail(path, color):
    Image.new("RGB", (384, 512), color).save(path, "WEBP")


def snapshot(folder):
    return os.stat(folder).st_mtime_ns, sorted((name, os.path.getsize(os.path.join(folder, name))) for name in os.listdir(folder))


class StyleGridHost(FakeHost):
    """A fake host beside which Style Grid keeps its thumbnails in `thumbs`, its packs in `styles`."""

    def __init__(self, thumbs, styles):
        FakeHost.__init__(self)
        self.thumbs, self.styles = thumbs, styles

    def stylegrid(self):
        return {"folders": [self.thumbs], "roots": [["styles", self.styles]], "bases": [self.styles]}


class CardPicturesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-pictures-")
        self.data = os.path.join(self.root, "data")
        self.styles = os.path.join(self.root, "sg", "styles")      # Style Grid's packs
        self.thumbs = os.path.join(self.root, "sg", "thumbnails")  # and its thumbnails
        self.extra = os.path.join(self.root, "extra")               # another folder of packs
        for folder in (self.data, self.styles, self.thumbs, self.extra):
            os.makedirs(folder)
        with io.open(os.path.join(self.styles, "demo.csv"), "w", encoding="utf-8-sig", newline="") as handle:
            handle.write(DEMO)
        with io.open(os.path.join(self.extra, "other.csv"), "w", encoding="utf-8-sig", newline="") as handle:
            handle.write(OTHER)
        # Style Grid has pictures of 2 of the 4 demo cards: one by its key, one by the older name-only key.
        self.key_file = hashlib.md5("Lighting_Neon_Night::styles/demo.csv".encode("utf-8")).hexdigest() + ".webp"
        self.name_file = hashlib.md5("Lighting_Golden_Hour".encode("utf-8")).hexdigest() + ".webp"
        thumbnail(os.path.join(self.thumbs, self.key_file), (200, 30, 30))
        thumbnail(os.path.join(self.thumbs, self.name_file), (30, 200, 30))
        os.utime(self.thumbs, (1000000000, 1000000000))
        self.before = snapshot(self.thumbs)
        self.host = StyleGridHost(self.thumbs, self.styles)
        self.host.style_files = lambda: [os.path.join(self.styles, "demo.csv"), os.path.join(self.extra, "other.csv")]
        self.works = Works(self.host, self.data, styles=os.path.join(self.root, "none"))

    def tearDown(self):
        # 4. Style Grid's folder is never written: the same files, the same folder time.
        self.assertEqual(snapshot(self.thumbs), self.before)
        shutil.rmtree(self.root, ignore_errors=True)

    def picture_of(self, source, name):
        found = self.works.card_picture_file({"source": source, "name": name})
        return None if found is None else Image.open(found[0]).convert("RGB")

    def made(self, source, name, color):
        self.works.card_pictures.put(source, name, "made", Image.new("RGB", (768, 1024), color), {"model": "m", "seed": 1})

    def library_picture(self, cards):
        return self.works.library.add(Image.new("RGB", (640, 896), (90, 90, 160)),
                                      {"prompt": "x", "seed": 3, "cards": cards}, "s1")["id"]

    def test_the_same_name_in_two_packs_is_two_pictures(self):
        self.assertNotEqual(key_of("demo.csv", "Lighting_Neon_Night"), key_of("other.csv", "Lighting_Neon_Night"))
        self.made("other.csv", "Lighting_Neon_Night", (0, 0, 220))
        self.assertEqual(self.picture_of("demo.csv", "Lighting_Neon_Night").getpixel((10, 10))[0] > 150, True)
        self.assertEqual(self.picture_of("other.csv", "Lighting_Neon_Night").getpixel((10, 10))[2] > 150, True)

    def test_chosen_over_made_over_style_grid_and_removing(self):
        card = ("demo.csv", "Lighting_Neon_Night")
        self.made(card[0], card[1], (0, 0, 220))
        picture = self.library_picture([{"source": card[0], "name": card[1]}])
        self.assertEqual(self.works.answer_card_picture_choose({"source": card[0], "name": card[1], "picture": picture})[0], 200)
        shows = lambda: self.works.card_pictures.about(card[0], card[1], self.works.cards.path(card[0]))["picture"]  # noqa: E731
        self.assertEqual(shows(), "chosen")
        status, answer = self.works.answer_card_picture_remove({"source": card[0], "name": card[1]})
        self.assertEqual((status, answer["removed"], answer["card"]["picture"]), (200, "chosen", "made"))
        status, answer = self.works.answer_card_picture_remove({"source": card[0], "name": card[1]})
        self.assertEqual((status, answer["removed"], answer["card"]["picture"]), (200, "made", "stylegrid"))
        self.assertEqual(self.works.answer_card_picture_remove({"source": card[0], "name": card[1]})[0], 400)
        # Undo puts back the last removal only.
        self.assertEqual(self.works.answer_card_picture_undo()[1]["card"]["picture"], "made")
        self.assertEqual(self.works.answer_card_picture_undo()[0], 400)

    def test_style_grids_key_and_the_name_only_fallback(self):
        info = self.host.stylegrid()
        path = os.path.join(self.styles, "demo.csv")
        # Style Grid's thumbnail_hash_key: md5("<name>::<prefix>/<file name>"), the prefix of the folder.
        self.assertEqual(StyleGrid.stems("Lighting_Neon_Night", path, info)[0] + ".webp", self.key_file)
        self.assertEqual(StyleGrid.stems("Lighting_Golden_Hour", path, info)[-1] + ".webp", self.name_file)
        found = StyleGrid(self.host.stylegrid)
        self.assertEqual(os.path.basename(found.find("Lighting_Neon_Night", path)), self.key_file)
        self.assertEqual(os.path.basename(found.find("Lighting_Golden_Hour", path)), self.name_file)
        self.assertIsNone(found.find("Lighting_Candle", path))

    def test_a_webui_pack_in_the_copy_finds_the_webuis_thumbnails(self):
        # A pack copied from a WebUI's Style Grid lies in the copy's folder beside the ComfyUI
        # ones; its thumbnails keep the names the WebUI gave them: webui/ for packs of the
        # WebUI's own folder, styles/ for the extension's.
        from unittest import mock
        from nyxdiffusion import comfy
        grid = tempfile.mkdtemp(prefix="nyxdiffusion-grid-webui-")
        self.addCleanup(shutil.rmtree, grid, True)
        os.makedirs(os.path.join(grid, "thumbnails"))
        path = os.path.join(grid, "styles_a.csv")
        io.open(path, "w", encoding="utf-8").write(u"name,prompt\n")
        for card, prefix in (("Root", "webui"), ("Own", "styles"), ("Comfy", "data")):
            stem = hashlib.md5(("%s::%s/styles_a.csv" % (card, prefix)).encode("utf-8")).hexdigest()
            Image.new("RGB", (8, 8)).save(os.path.join(grid, "thumbnails", stem + ".webp"))
        with mock.patch.object(comfy, "STYLE_GRID", grid):
            info = comfy.ComfyHost.stylegrid(None)
        self.assertEqual(StyleGrid.suffixes(path, info)[:3], ["data/styles_a.csv", "webui/styles_a.csv", "styles/styles_a.csv"])
        found = StyleGrid(lambda: info)
        for card in ("Root", "Own", "Comfy"):
            self.assertIsNotNone(found.find(card, path), card)
        self.assertIsNone(found.find("Missing", path))

    def test_undo_after_choose_takes_back_the_choice(self):
        card = ("demo.csv", "Lighting_Candle")
        shows = lambda: self.works.card_pictures.about(card[0], card[1], self.works.cards.path(card[0]))["picture"]  # noqa: E731
        first = self.library_picture([{"source": card[0], "name": card[1]}])
        self.works.answer_card_picture_choose({"source": card[0], "name": card[1], "picture": first})
        self.assertEqual(shows(), "chosen")
        self.assertEqual(self.works.answer_card_picture_undo()[0], 200)
        self.assertEqual(shows(), "")
        # Over a chosen one, Undo brings the one before back.
        self.works.answer_card_picture_choose({"source": card[0], "name": card[1], "picture": first})
        before = self.picture_of(*card).getpixel((5, 5))
        second = self.works.library.add(Image.new("RGB", (640, 896), (220, 220, 20)), {"prompt": "x", "seed": 4, "cards": [{"source": card[0], "name": card[1]}]}, "s2")["id"]
        self.works.answer_card_picture_choose({"source": card[0], "name": card[1], "picture": second})
        self.assertNotEqual(self.picture_of(*card).getpixel((5, 5)), before)
        self.works.answer_card_picture_undo()
        self.assertEqual((shows(), self.picture_of(*card).getpixel((5, 5))), ("chosen", before))

    def test_choose_refuses_a_picture_made_without_the_card(self):
        picture = self.library_picture([{"source": "demo.csv", "name": "Lighting_Candle"}])
        status, answer = self.works.answer_card_picture_choose({"source": "demo.csv", "name": "Lighting_Overcast", "picture": picture})
        self.assertEqual((status, answer["error"]), (400, "That picture was not made with this style."))
        # The same name from another pack is not that card either.
        picture = self.library_picture([{"source": "other.csv", "name": "Lighting_Neon_Night"}])
        status, _ = self.works.answer_card_picture_choose({"source": "demo.csv", "name": "Lighting_Neon_Night", "picture": picture})
        self.assertEqual(status, 400)

    def test_a_picture_is_cut_from_its_middle_to_384_by_512(self):
        image = Image.new("RGB", (896, 1152), (255, 0, 0))
        # 896 x 1152 is wider than 3 : 4: a 3 : 4 frame of it is 864 wide, 16 px go from each side.
        image.paste((0, 255, 0), (16, 0, 880, 1152))
        fitted = card_pictures.fit(image)
        self.assertEqual(fitted.size, (384, 512))
        self.assertEqual(fitted.getpixel((0, 256)), (0, 255, 0))
        self.assertEqual(fitted.getpixel((383, 256)), (0, 255, 0))
        self.made("demo.csv", "Lighting_Candle", (5, 5, 5))
        self.assertEqual(self.picture_of("demo.csv", "Lighting_Candle").size, (384, 512))

    def test_undo_after_use_style_grid_puts_both_back(self):
        card = ("demo.csv", "Lighting_Neon_Night")
        self.made(card[0], card[1], (0, 0, 220))
        picture = self.library_picture([{"source": card[0], "name": card[1]}])
        self.works.answer_card_picture_choose({"source": card[0], "name": card[1], "picture": picture})
        status, answer = self.works.answer_card_picture_use_stylegrid({"source": card[0], "name": card[1]})
        self.assertEqual((status, answer["removed"], answer["card"]["picture"]), (200, ["chosen", "made"], "stylegrid"))
        status, answer = self.works.answer_card_picture_undo()
        self.assertEqual((status, answer["put"], answer["card"]["picture"]), (200, ["chosen", "made"], "chosen"))
        self.assertTrue(self.works.card_pictures.has(card[0], card[1], "made"))
        # A card Style Grid has no picture of is not offered it.
        self.assertEqual(self.works.answer_card_picture_use_stylegrid({"source": "demo.csv", "name": "Lighting_Candle"})[0], 400)

    def test_groups_count_the_cards_without_a_picture(self):
        found = self.works.answer_cards_find({"source": "demo.csv"})[1]
        self.assertEqual([(group["count"], group["without"]) for group in found["groups"]], [(4, 2)])
        by_name = dict((card["name"], card) for card in found["cards"])
        self.assertEqual(by_name["Lighting_Neon_Night"]["picture"], "stylegrid")
        self.assertEqual(by_name["Lighting_Golden_Hour"]["picture"], "stylegrid")
        self.assertEqual(by_name["Lighting_Candle"]["picture"], "")
        self.assertTrue(by_name["Lighting_Neon_Night"]["pv"] > 0)
        self.made("demo.csv", "Lighting_Candle", (5, 5, 5))
        found = self.works.answer_cards_find({"source": "demo.csv"})[1]
        self.assertEqual(found["groups"][0]["without"], 1)

    def test_made_with_puts_picked_first(self):
        card = {"source": "demo.csv", "name": "Lighting_Candle"}
        first = self.library_picture([card])
        second = self.library_picture([card, {"source": "demo.csv", "name": "Lighting_Overcast"}])
        self.library_picture([{"source": "other.csv", "name": "Lighting_Candle"}])
        self.works.library.mark(first, {"picked": True})
        found = self.works.answer_card_made_with(card)[1]["pictures"]
        self.assertEqual([one["id"] for one in found], [first, second])
        self.assertEqual(found[0]["picked"], True)

    def test_a_run_makes_a_picture_for_each_card_and_keeps_the_words(self):
        status, answer = self.works.answer_card_pictures_make({
            "cards": [{"source": "demo.csv", "name": "Lighting_Candle"}, {"source": "demo.csv", "name": "Lighting_Overcast"}],
            "base": "a lighthouse", "negative": "blurry", "seed": 7, "category": "LIGHTING", "request": {"steps": 4}})
        self.assertEqual(status, 200)
        job = answer["job"]
        self.assertEqual((job["total"], job["label"]), (2, "Card pictures · LIGHTING"))
        self.assertTrue(wait_for(lambda: self.works.queue.state()[-1]["state"] == "done"))
        self.assertTrue(self.works.card_pictures.has("demo.csv", "Lighting_Candle", "made"))
        self.assertTrue(self.works.card_pictures.has("demo.csv", "Lighting_Overcast", "made"))
        settings = self.works.answer_card_pictures_settings({})[1]
        self.assertEqual((settings["base"], settings["negative"], settings["width"], settings["height"]),
                         ("a lighthouse", "blurry", 768, 1024))
        self.assertIn("768x1024", settings["seconds"])
        # Nothing went into the library.
        self.assertEqual(self.works.library.records(), [])

    def test_about_answers_many_cards_in_their_order(self):
        cards = [{"source": "demo.csv", "name": "Lighting_Candle"}, {"source": "gone.csv", "name": "Old_Card"},
                 {"source": "demo.csv", "name": "Lighting_Neon_Night"}]
        status, answer = self.works.answer_card_pictures_about({"cards": cards})
        self.assertEqual(status, 200)
        self.assertEqual([(one["source"], one["name"], one["title"], one["picture"]) for one in answer["cards"]],
                         [("demo.csv", "Lighting_Candle", "Candle", ""), ("gone.csv", "Old_Card", "Old_Card", ""),
                          ("demo.csv", "Lighting_Neon_Night", "Neon Night", "stylegrid")])
        self.assertTrue(answer["cards"][2]["pv"] > 0)
        many = [{"source": "demo.csv", "name": "Lighting_Candle"}] * 600
        self.assertEqual(len(self.works.answer_card_pictures_about({"cards": many})[1]["cards"]), card_pictures_web.MAX_CARDS_ABOUT)

    def test_hiding_style_grids_picture(self):
        card = {"source": "demo.csv", "name": "Lighting_Neon_Night"}
        status, answer = self.works.answer_card_picture_hide(card)
        self.assertEqual((status, answer["card"]["picture"], answer["card"]["hidden"], answer["card"]["stylegrid"]), (200, "", True, True))
        self.assertEqual(self.works.answer_cards_find({"source": "demo.csv"})[1]["groups"][0]["without"], 3)
        # Undo shows it again; show after hide does too.
        self.assertEqual(self.works.answer_card_picture_undo()[1]["card"]["picture"], "stylegrid")
        self.works.answer_card_picture_hide(card)
        self.assertEqual(self.works.answer_card_picture_show(card)[1]["card"]["picture"], "stylegrid")
        # A made picture still shows on a hidden card; removing it leaves a name tile.
        self.works.answer_card_picture_hide(card)
        self.made(card["source"], card["name"], (0, 0, 220))
        self.assertEqual(self.works.card_pictures.about(card["source"], card["name"], self.works.cards.path("demo.csv"))["picture"], "made")
        self.assertEqual(self.works.answer_card_picture_remove(card)[1]["card"]["picture"], "")
        # A card Style Grid has no picture of has nothing to hide.
        self.assertEqual(self.works.answer_card_picture_hide({"source": "demo.csv", "name": "Lighting_Candle"})[0], 400)

    def test_the_kept_model_is_used_and_a_missing_one_refused(self):
        card = [{"source": "demo.csv", "name": "Lighting_Candle"}]
        model = {"checkpoint": "fake-b", "sampler": "Euler", "scheduler": "Automatic", "steps": 6, "cfg": 3}
        status, answer = self.works.answer_card_pictures_make({"cards": card, "model": model, "request": {"model": "fake-a", "steps": 30}})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        kept = self.works.answer_card_pictures_settings({"model": "fake-a"})[1]
        self.assertEqual((kept["model"]["checkpoint"], kept["model"]["steps"], kept["missing"]), ("fake-b", 6, False))
        # A run from a card's menu sends no model: the kept one is used, not the request's.
        self.works.answer_card_pictures_make({"cards": card, "request": {"model": "fake-a", "steps": 30}})
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        record = self.works.card_pictures._data["cards"][key_of("demo.csv", "Lighting_Candle")]["made"]
        self.assertEqual(record["model"], "fake-b")
        # A kept checkpoint the host no longer has.
        self.works.card_pictures.set_model(dict(model, checkpoint="gone"))
        self.assertTrue(self.works.answer_card_pictures_settings({})[1]["missing"])
        status, answer = self.works.answer_card_pictures_make({"cards": card})
        self.assertEqual((status, answer["error"]), (409, "gone is not here any more: choose another model for style previews."))
        # An A1111-family host writes the hash after a checkpoint once loaded: the same file still.
        titled = "sd\\fake-c.safetensors [0123abcd]"
        self.works.host.models = lambda: ["fake-a", titled]
        self.works.card_pictures.set_model(dict(model, checkpoint="fake-c.safetensors"))
        self.assertFalse(self.works.answer_card_pictures_settings({})[1]["missing"])
        self.assertEqual(self.works.answer_card_pictures_make({"cards": card})[0], 200)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        self.assertEqual(self.works.card_pictures.settings()["model"]["checkpoint"], titled)


class StoreStartTest(unittest.TestCase):
    def test_what_was_kept_for_undo_goes_at_start(self):
        folder = tempfile.mkdtemp(prefix="nyxdiffusion-pictures-")
        try:
            store = CardPictures(folder)
            store.put("a.csv", "x", "made", Image.new("RGB", (100, 100)), {})
            store.remove("a.csv", "x")
            self.assertTrue(os.listdir(os.path.join(folder, ".removed")))
            self.assertIsNone(CardPictures(folder).undo())
            self.assertFalse(os.path.isdir(os.path.join(folder, ".removed")))
        finally:
            shutil.rmtree(folder, ignore_errors=True)


class YieldingRunTest(unittest.TestCase):
    """A run of card pictures lets sheets asked meanwhile go first (jobs.Queue.let_others_go)."""

    def setUp(self):
        self.log = []
        self.at = {}  # a run's step at which to ask for sheets: {step: [names]}
        self.queue = Queue(self.do_job)

    def do_job(self, job):
        if job.kind != "card_pictures":
            self.log.append(job.request["name"])
            job.done = job.total
            return
        for index in range(job.total):
            if index:
                self.queue.let_others_go(job)
            if job.stop:
                return
            for name in self.at.pop(index, []):
                self.queue.submit("sheet", {"name": name}, 1)
            time.sleep(0.01)
            self.log.append("card %d" % index)
            job.done += 1

    def wait(self):
        self.assertTrue(wait_for(lambda: not self.queue.busy()))

    def test_a_sheet_asked_at_card_3_goes_next(self):
        self.at = {2: ["sheet"]}
        run = self.queue.submit("card_pictures", {}, 10)
        self.wait()
        self.assertEqual(self.log[:4], ["card 0", "card 1", "card 2", "sheet"])
        self.assertEqual(self.log[4:], ["card %d" % index for index in range(3, 10)])
        self.assertEqual(self.queue.get(run["id"]).state, "done")

    def test_two_sheets_asked_during_one_card_both_go_first(self):
        self.at = {1: ["first", "second"]}
        self.queue.submit("card_pictures", {}, 4)
        self.wait()
        self.assertEqual(self.log, ["card 0", "card 1", "first", "second", "card 2", "card 3"])

    def test_stop_while_paused_makes_nothing_more(self):
        paused = threading.Event()
        go_on = threading.Event()
        run_id = []

        def run_one(job):
            if job.kind == "sheet":
                paused.set()
                go_on.wait(5)
                self.log.append("sheet")
                job.done = job.total
                return
            self.do_job(job)

        self.queue = Queue(run_one)
        self.at = {1: ["sheet"]}
        run_id.append(self.queue.submit("card_pictures", {}, 5)["id"])
        self.assertTrue(paused.wait(5))
        self.assertEqual(self.queue.get(run_id[0]).state, "paused")
        self.queue.cancel(run_id[0])
        go_on.set()
        self.wait()
        self.assertEqual(self.log, ["card 0", "card 1", "sheet"])
        self.assertEqual(self.queue.get(run_id[0]).state, "cancelled")

    def test_with_no_run_the_queue_is_first_in_first_out(self):
        for name in ("a", "b", "c"):
            self.queue.submit("sheet", {"name": name}, 1)
        self.wait()
        self.assertEqual(self.log, ["a", "b", "c"])


if __name__ == "__main__":
    unittest.main()
