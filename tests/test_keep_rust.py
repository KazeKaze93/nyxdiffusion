"""The pictures the engine makes are kept by the app's server when the engine runs under the app
(POST /worker/pictures/keep and /worker/pictures/carried, feat/rust-expand), as the engine on its
own keeps them (Library.add, add_video/add_sound/add_mesh, carried_on).

Two data folders: on A the engine keeps its pictures itself; on B it hands them to nyxd-serve,
which keeps them in the same folder (as under the app). The same things are kept on both, and
the records, the PNG's pixels and words, the small JPEG's pixels, the files beside a film, a
sound or a mesh, and the sheets thrown away must come out the same. PNG bytes are not compared:
the server's zlib is not Pillow's. Corners: alpha (RGBA and LA), grey, palette, 1x1, odd sizes,
no prompt, words past Latin-1, cards and regions (NyxDiffusion's own text), finals and variants
with what they were made from, a kind that is none, many sheets. Then what must be refused.
"""
import io
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_host_facts import Engine  # noqa: E402

from nyxdiffusion import jobs, library as library_module, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from keeping import keeps_the_newest  # noqa: E402

KEY = "k" * 32
PACK = u"﻿name,prompt,negative_prompt\r\nHAIR_Red,red hair,blue hair\r\nSCENE_Park,park,indoors\r\n"


def noisy(size, mode="RGB", seed=1):
    """A picture with some of everything in it, the same for the same seed."""
    import random

    rng = random.Random(seed)
    image = Image.new("RGB", size)
    image.putdata([(rng.randrange(256), (x * 7) % 256, (y * 5) % 256) for y in range(size[1]) for x in range(size[0])])
    if mode == "RGBA":
        image = image.convert("RGBA")
        image.putalpha(Image.linear_gradient("L").resize(size))
    elif mode != "RGB":
        image = image.convert(mode)
    return image


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-keep-")
        self.styles = os.path.join(self.root, "styles")
        os.makedirs(self.styles)
        with io.open(os.path.join(self.styles, "one.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write(PACK)
        keeps_the_newest(os.path.join(self.root, "a"))
        self.alone = web.Works(FakeHost(), os.path.join(self.root, "a"), self.styles)
        self.folder = os.path.join(self.root, "b")
        keeps_the_newest(self.folder)
        self.works = web.Works(FakeHost(), self.folder, self.styles)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.folder, "--code", REPO, "--styles", self.styles],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.05)
        else:
            self.fail("nyxd-serve did not start")
        self.queue = jobs.ServerQueue("http://127.0.0.1:%d" % self.port, KEY, self.works._run)
        self.works.queue = self.queue
        self.works.library.keeper = self.queue.hand

        def not_here(*_args, **_kwargs):
            raise AssertionError("the engine wrote a picture itself under the server")

        self.works.library._write = not_here   # on B only the server writes pictures
        self.ids = {}   # B's ids to A's, in the order they were made

    def tearDown(self):
        self.queue.close()
        self.process.kill()
        self.process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        self.alone.library.close()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    # ------------------------------------------------------------ the same on both

    def both(self, call):
        """call(library, ids) on A and on B, `ids` turning an A id into the same one there."""
        made_a = call(self.alone.library, lambda one: one)
        back = dict((a, b) for b, a in self.ids.items())
        made_b = call(self.works.library, lambda one: back.get(one, one))
        if isinstance(made_a, dict) and isinstance(made_b, dict) and "id" in made_a:
            self.ids[made_b["id"]] = made_a["id"]
        return made_a, made_b

    def plain(self, record):
        """A record as A would have it: B's ids turned into A's, no time."""
        if record is None:
            return None
        made = dict((key, value) for key, value in record.items() if key != "created")
        for key in ("id", "parent", "from"):
            if made.get(key):
                made[key] = self.ids.get(made[key], made[key])
        return made

    def same_records(self, where):
        a = [dict((key, value) for key, value in record.items() if key != "created") for record in self.alone.library.records()]
        b = [self.plain(record) for record in self.works.library.records()]
        self.assertEqual(json.dumps(b, sort_keys=True), json.dumps(a, sort_keys=True), where)
        for one in self.works.library.records():
            self.same_files(self.ids[one["id"]], one["id"], where)

    def same_files(self, id_a, id_b, where):
        images_a, images_b = self.alone.library.images, self.works.library.images
        for ending in (".png", "-thumb.jpg"):
            path_a, path_b = os.path.join(images_a, id_a + ending), os.path.join(images_b, id_b + ending)
            self.assertEqual(os.path.exists(path_a), os.path.exists(path_b), (where, ending))
            if not os.path.exists(path_a):
                continue
            with Image.open(path_a) as a, Image.open(path_b) as b:
                self.assertEqual((a.mode, a.size), (b.mode, b.size), (where, ending))
                self.assertEqual(a.tobytes(), b.tobytes(), (where, ending))
                if ending == ".png":
                    self.assertEqual(dict(a.text), dict(b.text), where)
        for ending in (".mp4", ".flac", ".glb", ".early"):
            path_a, path_b = os.path.join(images_a, id_a + ending), os.path.join(images_b, id_b + ending)
            self.assertEqual(os.path.exists(path_a), os.path.exists(path_b), (where, ending))
            if os.path.exists(path_a):
                with io.open(path_a, "rb") as a, io.open(path_b, "rb") as b:
                    self.assertEqual(a.read(), b.read(), (where, ending))

    def add(self, image, params, sheet, infotext="", parent=None, kind="draft", made_from=None):
        made_a, made_b = self.both(lambda library, ids: library.add(image, params, sheet, infotext, parent=ids(parent) if parent else parent,
                                                                    kind=kind, made_from=ids(made_from) if made_from else made_from))
        self.assertEqual(json.dumps(self.plain(made_b), sort_keys=True),
                         json.dumps(dict((k, v) for k, v in made_a.items() if k != "created"), sort_keys=True), (params, kind))
        return made_a

    def raw(self, path, data, key=KEY):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method="POST")
        if key:
            request.add_header("x-nyxd-worker-key", key)
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8") or "{}")


def handed(header, pixels=b""):
    head = json.dumps(header).encode("utf-8")
    return struct.pack("<I", len(head)) + head + pixels


class KeepTest(Both):
    def test_pictures_of_every_kind_are_kept_as_the_engine_keeps_them(self):
        params = {"prompt": "a cat, {sg:hair}", "negative": "blur", "steps": 20, "cfg": 5.0, "seed": 7, "width": 64, "height": 48,
                  "sampler": "Euler a", "cards": [{"source": "one.csv", "name": "HAIR_Red"}, {"source": "one.csv", "name": "nope"}],
                  "own": {"prompt": "a cat", "negative": ""},
                  "regions": {"prompts": ["a", "b"], "negatives": ["", ""], "ratios": [1, 1], "cards": [[{"source": "one.csv", "name": "SCENE_Park"}], []]}}
        sheet = "s" * 32
        first = self.add(noisy((64, 48)), params, sheet)
        self.add(noisy((64, 48), "RGBA", 2), dict(params, seed=8), sheet)
        self.add(noisy((30, 20), "LA", 3), dict(params, seed=9), sheet, "host words: Ünïcödé")
        self.add(noisy((31, 17), "L", 4), {"prompt": ""}, sheet)                              # no prompt: no words at all
        self.add(noisy((5, 9), "P", 5), {"prompt": "   "}, sheet, "")
        self.add(noisy((1, 1)), {"prompt": "одна точка", "seed": 1}, sheet)                   # words past Latin-1: iTXt
        self.add(noisy((3, 101)), {"prompt": "thin"}, sheet, "Steps: 1, Size: 3x101")
        final = self.add(noisy((96, 72)), dict(params, finish={"scale": 1.5}), sheet, parent=first["id"], kind="final", made_from=first["id"])
        self.assertEqual(final["from"], first["id"])
        self.add(noisy((64, 48), seed=11), dict(params, repaint={}), sheet, parent=first["id"], kind="variant", made_from=final["id"])
        self.add(noisy((64, 48), seed=12), dict(params, repaint={}), sheet, parent=first["id"], kind="variant", made_from="nothing")
        self.add(noisy((64, 48), seed=13), params, sheet, parent=first["id"], kind="final", made_from=None)
        self.add(noisy((64, 48), seed=14), params, sheet, kind="no such kind")
        self.same_records("every kind")

    def test_old_sheets_are_thrown_away_alike(self):
        kept = []
        for number in range(library_module.KEEP_SHEETS + 3):
            kept.append(self.add(noisy((16, 16), seed=number), {"prompt": "sheet %d" % number}, "%032x" % number))
            if number == 1:
                self.both(lambda library, ids: library.mark(ids(kept[0]["id"]), {"picked": True}))
        self.same_records("many sheets")
        gone = [record for record in self.works.library.records() if record.get("gone")]
        self.assertEqual(len(gone), 2)    # the oldest three less the one picked

    def test_a_picture_taken_off_the_tray_is_not_cleared_with_the_old_drafts(self):
        """[SAFE-053] Picked and then taken off the tray, a picture was deleted with its old batch. It stays until it is rejected."""
        kept = [self.add(noisy((8, 8), seed=n), {"prompt": "one %d" % n}, "%032x" % n) for n in range(3)]
        for at, marks in ((0, ({"picked": True}, {"picked": False})), (1, ({"picked": True}, {"picked": False}, {"rejected": True}))):
            for mark in marks:
                self.both(lambda library, ids: library.mark(ids(kept[at]["id"]), mark))
        for n in range(3, 20):
            self.add(noisy((8, 8), seed=n), {"prompt": "one %d" % n}, "%032x" % n)
        self.same_records("taken off the tray")
        gone = [at for at in range(3) if not os.path.isfile(os.path.join(self.alone.library.images, kept[at]["id"] + ".png"))]
        self.assertEqual(gone, [1, 2])

    def test_the_seconds_a_picture_took_are_kept_and_added_up(self):
        seconds = [2.5, None, 4.0]
        for library in (self.alone.library, self.works.library):
            library.clock = lambda taking=list(seconds): taking.pop(0) if taking else 1.25
        first = self.add(noisy((40, 30)), {"prompt": "timed", "seed": 3}, "t" * 32)
        untimed = self.add(noisy((40, 30)), {"prompt": "taken in"}, "t" * 32)
        self.assertEqual((first["took"], "took" in untimed), (2.5, False))
        self.both(lambda library, ids: library.keep_early(ids(first["id"]), b"state"))
        carried, _ = self.both(lambda library, ids: library.carried_on(ids(first["id"]), noisy((40, 30), seed=9)))
        self.assertEqual(carried["took"], 6.5)
        final = self.add(noisy((60, 45)), {"prompt": "timed", "finish": {"scale": 1.5}}, "t" * 32, parent=first["id"], kind="final", made_from=first["id"])
        self.assertEqual(final["took"], 1.25)
        self.same_records("timed")
        # Each version says its own time (GET /library/versions), alike on both.
        _draft, there = self.alone.library.versions(first["id"])
        self.assertEqual([one.get("took") for one in there], [6.5, 1.25])
        back = dict((a, b) for b, a in self.ids.items())
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/picture/versions?id=%s" % (self.port, back[first["id"]]), timeout=60) as answer:
            told = json.loads(answer.read().decode("utf-8"))["versions"]
        self.assertEqual([one.get("took") for one in told], [6.5, 1.25])

    def test_what_a_watched_folder_brings_in_stands_outside_the_kept_batches(self):
        usual = library_module.KEEP_SHEETS
        for n in range(1, usual + 1):
            self.add(noisy((8, 8), seed=n), {"prompt": "mine %d" % n}, "%032x" % n)
        for n in range(1, usual + 4):
            self.add(noisy((8, 8), seed=100 + n), {"prompt": "from the folder", "imported": True, "watched": True}, "%032x" % (100 + n))
        self.same_records("the folder's batches")
        # None of the user's own is pushed out by them, and none of theirs goes.
        self.assertEqual([record["id"] for record in self.works.library.records() if record.get("gone")], [])
        self.assertEqual([one["id"] for one in self.works.library.sheets()], ["%032x" % n for n in range(usual, 0, -1)])
        # One more of the user's own throws away the oldest of the user's own alone.
        self.add(noisy((8, 8), seed=99), {"prompt": "mine"}, "%032x" % 99)
        self.same_records("one more of the user's own")
        self.assertEqual([record["params"]["prompt"] for record in self.works.library.records() if record.get("gone")], ["mine 1"])

    def test_as_many_batches_are_kept_as_the_user_chose(self):
        """[STORAGE-003] Settings, Storage: the number stands in storage.json, which both read."""
        def rule(text):
            for folder in (self.alone.library.folder, self.folder):
                with io.open(os.path.join(folder, "storage.json"), "w", encoding="utf-8") as handle:
                    handle.write(text)

        usual = library_module.KEEP_SHEETS
        number = [0]

        def sheets(count):
            for _ in range(count):
                number[0] += 1
                self.add(noisy((8, 8), seed=number[0]), {"prompt": "sheet %d" % number[0]}, "%032x" % number[0])
            self.same_records("after %d" % number[0])
            return sum(1 for record in self.works.library.records() if record.get("gone"))

        rule('{"batches": 0}')
        self.assertEqual(sheets(usual + 2), 0)       # every one is kept
        rule("{ broken")
        self.assertEqual(sheets(1), 0)               # a file that cannot be read deletes nothing
        self.assertEqual(self.raw("/storage/keep", b'{"batches": 5}', key="")[0], 400)
        self.assertEqual(self.raw("/storage/keep", json.dumps({"batches": usual + 2}).encode(), key=""), (200, {"keep": usual + 2}))
        shutil.copyfile(os.path.join(self.folder, "storage.json"), os.path.join(self.alone.library.folder, "storage.json"))
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/storage" % self.port, timeout=60) as answer:
            told = json.loads(answer.read().decode("utf-8"))
        self.assertEqual(told["keep"], usual + 2)
        self.assertEqual([(one["batches"], one["drafts"]) for one in told["choices"]], [(usual, 3), (50, 0), (200, 0), (0, 0)])
        self.assertGreater(told["choices"][0]["bytes"], 0)
        self.assertEqual(sheets(1), 2)
        os.remove(os.path.join(self.folder, "storage.json"))
        os.remove(os.path.join(self.alone.library.folder, "storage.json"))
        self.assertEqual(sheets(3), 2)               # nor does one that is lost
        rule('{"batches": %d}' % usual)
        self.assertEqual(sheets(1), 8)

    def test_films_sounds_and_meshes_are_kept_with_their_files(self):
        def making(library, ending, data):
            path = os.path.join(library.images, "%s.making.%s" % ("%032x" % len(data), ending))
            with io.open(path, "wb") as handle:
                handle.write(data)
            return path

        first = self.add(noisy((32, 18)), {"prompt": "a still"}, "f" * 32)
        cover = noisy((32, 18), seed=3)
        about = {"frames": 25, "fps": 16.0, "seconds": 1.5625, "sound": False}
        self.both(lambda library, ids: library.add_video(making(library, "mp4", b"film bytes"), cover, {"prompt": "a film"}, "f" * 32, about,
                                                         "Film words", kind="final", parent=ids(first["id"])))
        self.both(lambda library, ids: library.add_sound(making(library, "flac", b"sound!"), cover, {"prompt": "a sound"}, "g" * 32,
                                                         {"seconds": 2.0, "rate": 44100, "channels": 2}, "Sound words"))
        self.both(lambda library, ids: library.add_mesh(making(library, "glb", b"a mesh"), cover, {"prompt": ""}, "h" * 32,
                                                        {"vertices": 8, "faces": 12}))
        self.same_records("beside")
        self.assertEqual([name for name in os.listdir(self.works.library.images) if ".making." in name], [])

    def test_films_sounds_and_models_are_never_thrown_away_by_themselves(self):
        """[LIB-015] Their stations have nothing to mark one as kept with: past the kept batches they all stay."""
        def making(library, ending):
            path = os.path.join(library.images, "%s.making.%s" % (uuid.uuid4().hex, ending))
            with io.open(path, "wb") as handle:
                handle.write(b"x")
            return path

        cover = noisy((8, 8))
        for n in range(library_module.KEEP_SHEETS + 2):
            for letter, ending, add in (("a", "glb", lambda library, file: library.add_mesh(file, cover, {"prompt": ""}, letter + "%031x" % n, {"vertices": 8, "faces": 12})),
                                        ("b", "flac", lambda library, file: library.add_sound(file, cover, {"prompt": ""}, letter + "%031x" % n, {"seconds": 1})),
                                        ("c", "mp4", lambda library, file: library.add_video(file, cover, {"prompt": ""}, letter + "%031x" % n, {"frames": 1}))):
                self.both(lambda library, ids: add(library, making(library, ending)))
        self.same_records("many of each")
        for library in (self.alone.library, self.works.library):
            self.assertEqual([record["id"] for record in library.records() if record.get("gone")], [])
            for medium in ("mesh", "sound", "film"):
                self.assertEqual({(sheet["deletable"], tuple(sheet["deletes"])) for sheet in library.sheets(medium=medium)}, {(0, ())})

    def test_a_picture_shown_half_way_is_carried_on_alike(self):
        made = self.add(noisy((40, 30)), {"prompt": "early", "seed": 3}, "e" * 32, "Host words")
        self.both(lambda library, ids: library.keep_early(ids(made["id"]), b"state"))
        carried = self.both(lambda library, ids: library.carried_on(ids(made["id"]), noisy((80, 60), "RGBA", 9)))
        self.assertEqual(self.plain(carried[1]), dict((k, v) for k, v in carried[0].items() if k != "created"))
        self.assertNotIn("early", carried[1])
        self.same_records("carried on")
        # Lost: no picture, it only stops being early (the engine's own way, both sides).
        other = self.add(noisy((10, 10)), {"prompt": "early two"}, "e" * 32)
        self.both(lambda library, ids: library.keep_early(ids(other["id"]), b"x"))
        self.both(lambda library, ids: library.carried_on(ids(other["id"])))
        self.same_records("lost state")
        self.assertIsNone(self.works.library.carried_on("0" * 32, noisy((4, 4))))

    def test_a_sheet_made_under_the_server_is_kept_by_it(self):
        status, answer = self.works.answer_sheet({"request": {"prompt": "a cat, {red|blue}", "seed": 5, "count": 3, "width": 64, "height": 64}})
        self.assertEqual(status, 200, answer)
        end = time.time() + 60
        while time.time() < end:
            sheets = self.works.answer_library()[1]["sheets"]
            if sheets and len(sheets[0]["pictures"]) == 3:
                break
            time.sleep(0.05)
        pictures = self.works.answer_library()[1]["sheets"][0]["pictures"]
        self.assertEqual(len(pictures), 3)
        for picture in pictures:
            with Image.open(os.path.join(self.works.library.images, picture["id"] + ".png")) as image:
                self.assertIn("Seed: %d" % picture["params"]["seed"], image.text["parameters"])
            self.assertTrue(os.path.exists(os.path.join(self.works.library.images, picture["id"] + "-thumb.jpg")))

    def test_the_server_png_is_as_small_as_pillows(self):
        # Rows filtered one by one as Pillow filters them: a fixed filter makes a third more.
        import numpy as np

        from PIL import ImageFilter

        # Like a photograph: soft shapes of every size, a little grain.
        rng = np.random.default_rng(3)
        image = Image.fromarray(rng.integers(0, 256, (640, 768, 3), dtype=np.uint8), "RGB").filter(ImageFilter.GaussianBlur(6))
        image = Image.blend(image, Image.fromarray(rng.integers(0, 256, (640, 768, 3), dtype=np.uint8), "RGB").filter(ImageFilter.GaussianBlur(1)), 0.15)
        made = self.add(image, {"prompt": "sizes"}, "s1")
        on_b = [b for b, a in self.ids.items() if a == made["id"]]
        sizes = [os.path.getsize(os.path.join(library.images, one + ".png")) for library, one in ((self.alone.library, made["id"]), (self.works.library, on_b[0]))]
        self.assertLess(abs(sizes[1] - sizes[0]) / float(sizes[0]), 0.05 if os.name == "nt" else 0.08, sizes)  # Pillow for Linux packs a little tighter

    def test_the_engine_under_the_app_hands_its_pictures_to_the_server(self):
        saved = jobs.SERVER
        jobs.SERVER = ("http://127.0.0.1:%d" % self.port, KEY)
        works = None
        try:
            works = web.Works(FakeHost(), os.path.join(self.root, "c"), self.styles)
            self.assertIsInstance(works.queue, jobs.ServerQueue)
            self.assertEqual(works.library.keeper, works.queue.hand)
        finally:
            jobs.SERVER = saved
            if works is not None:
                works.queue.close()
                works.library.close()
        # [PLOT-011] An engine that starts clears nothing under the app: a job of the server's line may wait with it.
        keeps_the_newest(os.path.join(self.root, "e"))
        old = library_module.Library(os.path.join(self.root, "e"))
        old.needed = lambda: set(["oldest"])
        oldest = [old.add(Image.new("RGB", (8, 8)), {"prompt": "x"}, "oldest" if not number else "s%d" % number)["id"] for number in range(library_module.KEEP_SHEETS + 1)][0]
        old.close()
        for server, there in ((("http://127.0.0.1:%d" % self.port, KEY), True), (None, False)):
            jobs.SERVER = server
            try:
                works = web.Works(FakeHost(), os.path.join(self.root, "e"), self.styles)
                self.assertEqual(works.library.get(oldest) is not None, there)
            finally:
                jobs.SERVER = saved
                if server:
                    works.queue.close()
                works.library.close()
        alone = web.Works(FakeHost(), os.path.join(self.root, "d"), self.styles)
        try:
            self.assertIsNone(alone.library.keeper)
        finally:
            alone.library.close()


class RefusedTest(Both):
    def test_what_is_not_a_picture_or_not_the_engine_is_refused(self):
        good = {"width": 2, "height": 1, "alpha": False, "params": {"prompt": "x"}, "sheet": "s"}
        pixels = b"\x01\x02\x03\x04\x05\x06"
        self.assertEqual(self.raw("/worker/pictures/keep", handed(good, pixels))[0], 200)
        self.assertIn(self.raw("/worker/pictures/keep", handed(good, pixels), key="")[0], (401, 403))
        self.assertIn(self.raw("/worker/pictures/keep", handed(good, pixels), key="w" * 32)[0], (401, 403))
        bad = [b"", b"\x01\x00", struct.pack("<I", 999) + b"{}", handed(good, pixels[:-1]), handed(good, pixels + b"\x00"),
               handed(dict(good, alpha=True), pixels), handed(dict(good, width=0), b""), handed(dict(good, width=-2), pixels),
               handed(dict(good, width=2.0), pixels), handed(dict(good, width="2"), pixels), handed(dict(good, height=True), pixels),
               handed(dict(good, width=9000, height=9000), b""), handed(dict(good, params="x"), pixels),
               handed(dict((k, v) for k, v in good.items() if k != "params"), pixels), struct.pack("<I", 4) + b"[1] " + pixels,
               handed(dict(good, beside={"key": "video", "file": "../x.mp4"}), pixels), handed(dict(good, beside={"key": "nope", "file": "a"}), pixels),
               handed(dict(good, beside="video"), pixels)]
        for number, body in enumerate(bad):
            status, answer = self.raw("/worker/pictures/keep", body)
            self.assertEqual(status, 400, (number, answer))
        # A file beside it that is not one the engine is making, or of another ending.
        images = self.works.library.images
        with io.open(os.path.join(images, "%s.making.flac" % ("a" * 32)), "wb") as handle:
            handle.write(b"x")
        for beside in ({"key": "video", "file": "%s.making.flac" % ("a" * 32)}, {"key": "audio", "file": "%s.making.flac" % ("b" * 32)},
                       {"key": "audio", "file": "%s.making.FLAC" % ("a" * 32)}, {"key": "audio", "file": os.path.join(images, "%s.making.flac" % ("a" * 32))}):
            self.assertEqual(self.raw("/worker/pictures/keep", handed(dict(good, beside=beside), pixels))[0], 400, beside)
        self.assertTrue(os.path.exists(os.path.join(images, "%s.making.flac" % ("a" * 32))))
        # A name that only begins as the engine's own.
        for name in ("%s.making.flac.bak" % ("c" * 32), "%s.making.flac.x.flac" % ("c" * 32), "x%s.making.flac" % ("c" * 32)):
            with io.open(os.path.join(images, name), "wb") as handle:
                handle.write(b"x")
            self.assertEqual(self.raw("/worker/pictures/keep", handed(dict(good, beside={"key": "audio", "file": name}), pixels))[0], 400, name)
        # The sides: 65535 at most.
        self.assertEqual(self.raw("/worker/pictures/keep", handed(dict(good, width=65535, height=1), b"\x07" * 65535 * 3))[0], 200)
        self.assertEqual(self.raw("/worker/pictures/keep", handed(dict(good, width=65536, height=1), b"\x07" * 65536 * 3))[0], 400)
        self.assertEqual(self.raw("/worker/pictures/keep", handed(dict(good, width=1, height=65536), b"\x07" * 65536 * 3))[0], 400)
        # Carried on: a picture not there is no picture; a broken body is refused.
        self.assertEqual(self.raw("/worker/pictures/carried", handed(dict(good, id="0" * 32), pixels)), (200, {"record": None}))
        self.assertEqual(self.raw("/worker/pictures/carried", handed(dict(good, id="0" * 32), pixels[:3]))[0], 400)
        # Odd words are kept as words: a kind that is none is a draft, a sheet that is no text is "".
        status, answer = self.raw("/worker/pictures/keep", handed(dict(good, kind=5, sheet=None, parent=["x"]), pixels))
        self.assertEqual((status, answer["record"]["kind"], answer["record"]["sheet"], answer["record"]["parent"]), (200, "draft", "", ""))


if __name__ == "__main__":
    unittest.main()
