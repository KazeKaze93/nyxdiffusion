"""The app's server (app/server: importing.rs and library_promote in lib.rs, references.rs,
card_answers.rs) takes a picture in, chooses a variant and keeps reference cards and a card's own
picture as the engine's own code does (Works.answer_import, answer_promote,
answer_reference_add, answer_reference_from, answer_card_picture_choose of nyxdiffusion/web.py).

Each test builds a data folder with the engine's Library, copies it, asks the engine's Works on
one copy directly and nyxd-serve on the other over HTTP, and holds the answers (JSON, key for key
in the same order) and the files written (pictures to the pixel, thumbnails, records, indexes) to
each other. The server asks a small stand-in engine (test_host_facts.Engine) for the host's
facts. Where the troubles log lists a known, accepted difference, the server's own behaviour is
asserted, with a comment.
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
import urllib.parse
import urllib.request
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from PIL import Image, PngImagePlugin  # noqa: E402

from test_library_rust import BINARY, PACK, REPO, free_port, lowered, setUpModule  # noqa: E402,F401
from test_host_facts import Engine, Host  # noqa: E402

import foreign_files  # noqa: E402
from nyxdiffusion import card_pictures, web  # noqa: E402
from nyxdiffusion.library import KEEP_SHEETS, Library  # noqa: E402
from nyxdiffusion.references import References  # noqa: E402

KEY = "k" * 32
TOO_LARGE = 64 * 1024 * 1024 + 1  # web.MAX_IMPORT and references.MAX_BYTES, one byte over
# A second pack: "Plain" again (the same name in another file is another card) and a Unicode name.
OTHER_PACK = (u"\ufeffname,prompt,negative_prompt,description,category\r\n"
              u"\"Plain\",\"plain too\",\"\",\"\",\"\"\r\n"
              u"\"\u0422\u0443\u0448\u044c \u58a8\",\"ink\",\"\",\"\",\"Looks\"\r\n")
INK = {"source": "pack.csv", "name": "STYLE_Ink_Wash"}
PLAIN = {"source": "pack.csv", "name": "Plain"}
OTHER_PLAIN = {"source": "other.csv", "name": "Plain"}
UNICODE = {"source": "other.csv", "name": u"\u0422\u0443\u0448\u044c \u58a8"}
TRNS_NOTE = "known: the engine carries a source's tRNS through convert('RGB'), the server writes none"


def enc(image, kind, **options):
    out = io.BytesIO()
    image.save(out, kind, **options)
    return out.getvalue()


def chunk(kind, body):
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)


def png_by_hand(width, height, rows, before=(), after=(), colour=2):
    """A PNG written chunk by chunk: `before` and `after` the IDAT, rows filtered with none."""
    head = chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, colour, 0, 0, 0))
    data = zlib.compress(b"".join(b"\x00" + row for row in rows))
    return b"\x89PNG\r\n\x1a\n" + head + b"".join(before) + chunk(b"IDAT", data) + b"".join(after) + chunk(b"IEND", b"")


def bomb():
    """A grey PNG of more pixels than twice Pillow's MAX_IMAGE_PIXELS, a few hundred KB."""
    width = height = 13400
    squeeze = zlib.compressobj(9)
    row = b"\x00" * (width + 1)
    data = b"".join(squeeze.compress(row) for _ in range(height)) + squeeze.flush()
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)) + chunk(b"IDAT", data)
            + chunk(b"IEND", b""))


def text_info(**texts):
    info = PngImagePlugin.PngInfo()
    for key, value in texts.items():
        info.add_text(key, value)
    return info


def zipped(text):
    info = PngImagePlugin.PngInfo()
    info.add_text("parameters", text, zip=True)
    return info


A1111 = ("a red fox\nNegative prompt: blurry\nSteps: 30, Sampler: DPM++ 2M, Schedule type: Karras, CFG scale: 6.5, Seed: 1234, "
         "Size: 64x80, Model: dream, Clip skip: 2, Extra: \"a, b\"")


def records_of(folder):
    library = Library(folder)
    try:
        return dict((record["id"], dict(record)) for record in library._records.values())
    finally:
        library.close()


class Both(unittest.TestCase):
    """A data folder, a copy of it, the engine's Works on one and nyxd-serve on the other."""
    maxDiff = None

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-import-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        self.styles = os.path.join(self.root, "styles")
        os.makedirs(self.styles)
        with io.open(os.path.join(self.styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write(PACK)
        with io.open(os.path.join(self.styles, "other.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write(OTHER_PACK)
        self.process = None
        self.works = None
        self.engine = None
        self.rng = np.random.default_rng(7)

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if self.engine is not None:
            self.engine.shutdown()
            self.engine.server_close()
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def noise(self, width, height, channels=3):
        shape = (height, width, channels) if channels > 1 else (height, width)
        return self.rng.integers(0, 256, shape, dtype=np.uint8)

    def start(self):
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(Host(), self.engine_folder, self.styles)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]), "--data", self.server_folder,
                                         "--code", REPO, "--styles", self.styles], env=dict(os.environ, NYXD_WORKER_KEY=KEY),
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def ask(self, path, data, kind="application/json"):
        """(status, answer) of one POST to nyxd-serve; data is bytes or a body to send as JSON."""
        data = data if isinstance(data, bytes) else json.dumps(data).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method="POST")
        request.add_header("Content-Type", kind)
        request.add_header("Origin", "http://127.0.0.1:%d" % self.port)
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                self.assertEqual(lowered(answer.headers).get("cache-control"), "no-store", path)
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def same_json(self, server, engine, where):
        """Equal as JSON text: every key, in the same order."""
        self.assertEqual(json.dumps(list(server), ensure_ascii=False), json.dumps(list(engine), ensure_ascii=False), where)

    def same_picture(self, engine_path, server_path, where, trns=False):
        """The same mode, size and pixels, and the same info of the file. trns: the known
        tRNS difference applies (the engine's file has a transparent colour, the server's none)."""
        with Image.open(engine_path) as engine, Image.open(server_path) as server:
            self.assertEqual((server.mode, server.size), (engine.mode, engine.size), where)
            self.assertEqual(np.asarray(server).tobytes(), np.asarray(engine).tobytes(), where)
            engine_info, server_info = dict(engine.info), dict(server.info)
        if trns:
            # Known (troubles log, "The engine carries a source's tRNS into a library PNG").
            self.assertIn("transparency", engine_info, TRNS_NOTE + ": " + where)
            self.assertNotIn("transparency", server_info, TRNS_NOTE + ": " + where)
            engine_info.pop("transparency")
        self.assertEqual(server_info, engine_info, where)

    def leftovers(self, folder):
        """Lock and temporary files anywhere under a data folder."""
        found = []
        for place, _dirs, files in os.walk(folder):
            found += [os.path.join(place, name) for name in files if name.endswith((".lock", ".tmp"))]
        return found


class ImportTest(Both):
    def build(self):
        """Sheets enough that each new one throws the oldest away, and two picked pictures
        with variants of a tool each."""
        library = Library(self.engine_folder)
        base = {"prompt": "p", "steps": 20, "cfg": 5.0, "seed": 1, "width": 40, "height": 48}
        for number in range(KEEP_SHEETS):
            library.add(Image.new("RGB", (40, 48), (number, 2, 3)), dict(base, seed=number), "%032x" % (number + 1))
            time.sleep(0.01)
        ids = {}
        ids["a"] = library.add(Image.new("RGB", (40, 48)), dict(base, prompt="parent a"), "%032x" % 99)["id"]
        ids["b"] = library.add(Image.new("RGB", (40, 48), (9, 9, 9)), dict(base, prompt="parent b"), "%032x" % 99)["id"]
        library.mark(ids["a"], {"picked": True})
        library.mark(ids["b"], {"picked": True})
        for parent in ("a", "b"):
            ids[parent + "v"] = [library.add(Image.new("RGB", (40, 48), (value, 0, 0)), dict(base, fixed="anatomy"), "x", parent=ids[parent],
                                             kind="variant")["id"] for value in range(3)]
        ids["final"] = library.add(Image.new("RGB", (40, 48), (1, 1, 1)), dict(base, fixed="repaint"), "x", parent=ids["a"], kind="final")["id"]
        library.close()
        with io.open(os.path.join(self.engine_folder, "settings.json"), "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"prompt": "last", "count": 3}))
        return ids

    def import_cases(self):
        noise = self.noise
        palette = Image.fromarray(noise(50, 30)).convert("P")
        palette.info["transparency"] = 5
        rgb_trns = Image.fromarray(noise(20, 10))
        rgb_trns.info["transparency"] = (1, 2, 3)
        grey_trns = Image.fromarray(noise(20, 10, 1), "L")
        grey_trns.info["transparency"] = 7
        la = Image.fromarray(np.dstack([noise(33, 21, 1), noise(33, 21, 1)]), "LA")
        itxt = PngImagePlugin.PngInfo()
        itxt.add_itxt("parameters", u"\u043b\u0438\u0441\u0430 \U0001f98a\nSteps: 9, Seed: 4, Size: 5x6", lang="ru", tkey=u"\u043f")
        rows = [bytes(noise(6, 1).tobytes()) for _ in range(4)]
        after = png_by_hand(6, 4, rows, after=[chunk(b"tEXt", b"parameters\x00late words\nSteps: 7, Seed: 3")])
        whole = enc(Image.fromarray(noise(64, 64)), "PNG")
        broken_crc = bytearray(png_by_hand(6, 4, rows, before=[chunk(b"tEXt", b"parameters\x00words")]))
        broken_crc[33 + 8 + len(b"parameters\x00words")] ^= 0xFF  # the text chunk's checksum
        gif_frames = [Image.fromarray(noise(16, 16)).convert("P") for _ in range(2)]
        animated = io.BytesIO()
        gif_frames[0].save(animated, "GIF", save_all=True, append_images=gif_frames[1:])
        cmyk = Image.fromarray(noise(40, 30, 4), "CMYK")
        return [
            # (label, bytes, query, trns): trns, the known tRNS difference of the troubles log applies.
            ("a1111", enc(Image.fromarray(noise(64, 80)), "PNG", pnginfo=text_info(parameters=A1111)), {"name": "fox.png"}, False),
            ("utf words, name of 300", enc(Image.fromarray(noise(30, 20)), "PNG",
                                           pnginfo=text_info(parameters=u"\u043b\u0438\u0441\u0430 \u0432 \u043b\u0435\u0441\u0443\nSteps: 12, Seed: 9, Size: 3x4")),
             {"name": "x" * 300}, False),
            ("itxt words", enc(Image.fromarray(noise(12, 9)), "PNG", pnginfo=itxt), {}, False),
            ("ztxt words", enc(Image.fromarray(noise(12, 9)), "PNG", pnginfo=zipped("words\nSteps: 11, Seed: 5")), {}, False),
            ("only a prompt", enc(Image.fromarray(noise(8, 8)), "PNG", pnginfo=text_info(parameters="just words")), {}, False),
            ("only a negative", enc(Image.fromarray(noise(8, 8)), "PNG", pnginfo=text_info(parameters="Negative prompt: ugly")), {}, False),
            ("blank words", enc(Image.fromarray(noise(8, 8)), "PNG", pnginfo=text_info(parameters="  \n\t ")), {}, False),
            ("another text key", enc(Image.fromarray(noise(8, 8)), "PNG", pnginfo=text_info(Comment="Steps: 3, Seed: 2")), {}, False),
            ("no text", enc(Image.fromarray(noise(9, 7)), "PNG"), {"name": "C:\\photos\\holiday.png"}, False),
            ("words after the picture data", after, {}, False),
            ("1x1", enc(Image.new("RGB", (1, 1), (200, 10, 30)), "PNG"), {}, False),
            ("1x1 rgba", enc(Image.new("RGBA", (1, 1), (200, 10, 30, 0)), "PNG"), {}, False),
            ("rgba", enc(Image.fromarray(noise(700, 500, 4), "RGBA"), "PNG"), {}, False),
            ("palette with trns", enc(palette, "PNG"), {}, True),
            ("palette", enc(Image.fromarray(noise(50, 30)).convert("P"), "PNG"), {}, False),
            ("rgb with trns", enc(rgb_trns, "PNG"), {}, True),
            ("grey with trns", enc(grey_trns, "PNG"), {}, True),
            ("la", enc(la, "PNG"), {}, False),
            ("16 bit", enc(Image.fromarray(noise(40, 30, 1).astype(np.uint16) * 257), "PNG"), {}, False),
            ("grey long", enc(Image.fromarray(noise(500, 2, 1), "L"), "PNG"), {}, False),
            ("jpeg into a sheet", enc(Image.fromarray(noise(1200, 900)), "JPEG", quality=90), {"sheet": "%032x" % 99}, False),
            ("grey jpeg", enc(Image.fromarray(noise(31, 17, 1), "L"), "JPEG"), {}, False),
            ("progressive jpeg", enc(Image.fromarray(noise(45, 33)), "JPEG", progressive=True, quality=70), {}, False),
            ("cmyk jpeg", enc(cmyk, "JPEG", quality=95), {}, False),
            ("webp lossless rgba", enc(Image.fromarray(noise(90, 60, 4), "RGBA"), "WEBP", lossless=True), {}, False),
            ("webp lossy", enc(Image.fromarray(noise(40, 30)), "WEBP", quality=80), {}, False),
            ("gif", enc(Image.fromarray(noise(40, 40)).convert("P"), "GIF"), {}, False),
            ("animated gif", animated.getvalue(), {}, False),
            ("bmp, a sheet not hex", enc(Image.fromarray(noise(37, 19)), "BMP"), {"sheet": "NOTHEX"}, False),
            ("tiff", enc(Image.fromarray(noise(21, 13)), "TIFF"), {}, False),
            ("sheet in capitals", enc(Image.fromarray(noise(5, 5)), "PNG"), {"sheet": "%032X" % 0xABCDEF}, False),
            ("sheet of 33", enc(Image.fromarray(noise(5, 5)), "PNG"), {"sheet": "a" * 33}, False),
            ("name with a path", enc(Image.fromarray(noise(5, 5)), "PNG"), {"name": "../../etc/passwd"}, False),
            ("unicode name", enc(Image.fromarray(noise(5, 5)), "PNG"), {"name": u"\u0444\u043e\u0442\u043e \u5199\u771f \U0001f98a.png"}, False),
            ("junk", b"not a picture at all", {}, False),
            ("empty", b"", {}, False),
            ("png signature alone", b"\x89PNG\r\n\x1a\n", {}, False),
            ("jpeg start alone", b"\xff\xd8\xff", {}, False),
            ("png cut short", whole[:len(whole) // 2], {}, False),
            ("png with a broken checksum", bytes(broken_crc), {}, False),
            ("more pixels than Pillow opens", bomb(), {}, False),
            ("too large", b"\x89PNG\r\n\x1a\n" + b"\x00" * (TOO_LARGE - 8), {}, False),
        ]

    def import_both(self, data, query):
        sheet = query.get("sheet", "")
        given = sheet if (len(sheet) == 32 and all(c in "0123456789abcdef" for c in sheet)) else None
        engine = self.works.answer_import(data, query.get("name", ""), given)
        server = self.ask("/import?" + urllib.parse.urlencode(query), data, "application/octet-stream")
        return engine, server, given

    def plain(self, answer, sheet_given):
        """An import's answer with what is made new each time (id, time, a new sheet) blanked,
        and the record's params in sorted order: the server writes "refs" elsewhere among them
        (test_params_in_the_engines_order holds that apart)."""
        answer = json.loads(json.dumps(answer))
        if isinstance(answer, dict) and "picture" in answer:
            answer["picture"]["id"] = ""
            answer["picture"]["created"] = 0
            answer["picture"]["params"] = dict(sorted(answer["picture"]["params"].items()))
            if not sheet_given:
                answer["picture"]["sheet"] = ""
        return answer

    def test_pictures_taken_in(self):
        self.build()
        self.start()
        for label, data, query, trns in self.import_cases():
            with self.subTest(label):
                engine, server, given = self.import_both(data, query)
                self.same_json([server[0], self.plain(server[1], given)], [engine[0], self.plain(engine[1], given)], label)
                if engine[0] != 200:
                    continue
                if not given:
                    self.assertRegex(server[1]["picture"]["sheet"], "^[0-9a-f]{32}$")
                    self.assertNotEqual(server[1]["picture"]["sheet"], engine[1]["picture"]["sheet"])
                for end in (".png", "-thumb.jpg"):
                    self.same_picture(os.path.join(self.engine_folder, "images", engine[1]["picture"]["id"] + end),
                                      os.path.join(self.server_folder, "images", server[1]["picture"]["id"] + end), label + end,
                                      trns=trns and end == ".png")
        # The sheets thrown away are the same, their files gone, the records the same.
        engine_records, server_records = records_of(self.engine_folder), records_of(self.server_folder)
        self.assertEqual(len(server_records), len(engine_records))
        for key, record in engine_records.items():
            if key in server_records:
                self.assertEqual(server_records[key], record, key)
        gone = lambda records: sorted(one["params"].get("seed") for one in records.values() if one.get("gone"))  # noqa: E731
        self.assertEqual(gone(server_records), gone(engine_records))
        self.assertTrue(gone(server_records), "imports threw old sheets away")
        gone_ids = set(key for key, one in server_records.items() if one.get("gone"))
        self.assertEqual([name for name in os.listdir(os.path.join(self.server_folder, "images")) if name.split(".")[0].split("-")[0] in gone_ids], [])
        # The imports, in the order made, hold the same records.
        newest = lambda records: [self.plain({"picture": one}, False)["picture"]  # noqa: E731
                                  for one in sorted(records.values(), key=lambda one: one["created"]) if one["params"].get("imported") is not None]
        self.assertEqual(newest(server_records), newest(engine_records))
        self.assertEqual(self.leftovers(self.server_folder), [])

    # ------------------------------------------------- pictures of other programs (the first release)

    def comfy_named(self):
        """Both sides on a host that names its samplers and schedules as ComfyUI does, as the program's own."""
        self.works.host.samplers = lambda: ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_2m_sde_heun", "ddim"]
        self.works.host.schedulers = lambda: ["simple", "karras", "exponential", "sgm_uniform", "normal"]

    def taken_in(self, label, data, **query):
        """What both sides answer for one picture, held to each other; and the texts of the kept files."""
        engine, server, given = self.import_both(data, dict({"name": "a.jpg"}, **query))
        self.same_json([server[0], self.plain(server[1], given)], [engine[0], self.plain(engine[1], given)], label)
        self.assertEqual(server[0], 200, label)
        kept = []
        for folder, side in ((self.engine_folder, engine), (self.server_folder, server)):
            with Image.open(os.path.join(folder, "images", side[1]["picture"]["id"] + ".png")) as image:
                kept.append(image.info.get("parameters"))
        self.assertEqual(kept[0], kept[1], label)
        return server[1], kept[1]

    def test_a_jpeg_and_a_webp_with_their_words(self):
        """[LIB-010] A JPEG or WebP of A1111 or Forge keeps the prompt, the model, the settings and the text of its EXIF."""
        self.build()
        self.start()
        self.comfy_named()
        words = u"a harbour, \u043b\u043e\u0434\u043a\u0438\nNegative prompt: blurry\nSteps: 31, Sampler: Euler a, Schedule type: Karras, CFG scale: 4.5, Seed: 77, Size: 40x30, Model: harbour_xl"
        exif = Image.Exif()
        exif.get_ifd(0x8769)[0x9286] = b"UNICODE\x00" + words.encode("utf-16-be")
        picture = Image.fromarray(self.noise(40, 30))
        for kind in ("JPEG", "WEBP"):
            with self.subTest(kind):
                answer, kept = self.taken_in(kind, enc(picture, kind, exif=exif))
                params = answer["picture"]["params"]
                self.assertEqual({key: params.get(key) for key in ("prompt", "negative", "steps", "sampler", "scheduler", "cfg", "seed", "model")},
                                 {"prompt": u"a harbour, \u043b\u043e\u0434\u043a\u0438", "negative": "blurry", "steps": 31, "sampler": "euler_ancestral",
                                  "scheduler": "karras", "cfg": 4.5, "seed": 77, "model": "harbour_xl"})
                self.assertEqual(kept, words)
                self.assertTrue(answer["read"])

    def test_what_a_file_does_not_say_is_not_made_up(self):
        """[LIB-011] No steps, CFG, sampler, schedule or seed in the record of a picture whose file says none."""
        self.build()
        self.start()
        said = {"steps", "cfg", "sampler", "scheduler", "seed"}
        for label, texts, there in (("nothing", {}, set()), ("words alone", {"parameters": "just words"}, set()),
                                    ("two of them", {"parameters": "w\nSteps: 9, Seed: 4"}, {"steps", "seed"})):
            with self.subTest(label):
                answer, _ = self.taken_in(label, enc(Image.fromarray(self.noise(8, 8)), "PNG", pnginfo=text_info(**texts)))
                self.assertEqual(said & set(answer["picture"]["params"]), there)
                # The form's request is whole all the same.
                self.assertEqual(said - set(answer["request"]), set())

    def test_the_names_of_a1111(self):
        """[LIB-012] A sampler and a schedule by the names of A1111 and Forge become the engine's own, in one name
        too; one that is not known stays as it is written and is told."""
        self.build()
        self.start()
        self.comfy_named()
        for line, sampler, scheduler, unknown in (
                ("Sampler: DPM++ 2M, Schedule type: Karras", "dpmpp_2m", "karras", None),
                ("Sampler: DPM++ 2M Karras", "dpmpp_2m", "karras", None),
                ("Sampler: DPM++ 2M SDE Exponential", "dpmpp_2m_sde", "exponential", None),
                ("Sampler: DPM++ 2M SDE Heun Karras", "dpmpp_2m_sde_heun", "karras", None),
                ("Sampler: DPM++ 2M SDE SGMUniform", "dpmpp_2m_sde", "sgm_uniform", None),
                ("Sampler: DPM++ 2M Karras, Schedule type: SGM Uniform", "dpmpp_2m", "sgm_uniform", None),
                ("Sampler: Euler a", "euler_ancestral", None, None),
                ("Sampler: euler_ancestral, Schedule type: simple", "euler_ancestral", "simple", None),
                ("Sampler: DDIM", "ddim", None, None),
                ("Sampler: Own Thing Karras", "Own Thing Karras", None, ["Own Thing Karras"]),
                ("Sampler: Euler, Schedule type: Automatic", "euler", "normal", None),  # A1111's name of even steps of time
                ("Sampler: Euler, Schedule type: Own Thing", "euler", "Own Thing", ["Own Thing"])):
            with self.subTest(line):
                data = enc(Image.fromarray(self.noise(8, 8)), "PNG", pnginfo=text_info(parameters="w\nSteps: 9, %s, Seed: 4" % line))
                answer, kept = self.taken_in(line, data)
                params = answer["picture"]["params"]
                self.assertEqual((params.get("sampler"), params.get("scheduler"), answer.get("unknown")), (sampler, scheduler, unknown))
                self.assertIn(line, kept)  # the file's own text is kept as it was
                read = [self.works.answer_picture_read(data, "a.png")[1], self.ask("/picture/read?name=a.png", data, "application/octet-stream")[1]]
                self.assertEqual(read[0], read[1])
                here = lambda name: None if name in (unknown or []) else name  # noqa: E731
                self.assertEqual((read[1]["take"].get("sampler"), read[1]["take"].get("scheduler")), (here(sampler), here(scheduler)))

    def test_a_graph_with_nan(self):
        """[LIB-013] ComfyUI writes `"is_changed": [NaN]` into the graphs it saves: such a picture keeps its words."""
        self.build()
        self.start()
        graph = self.comfy_cases()[0][1]
        text = json.dumps(dict(graph, **{"7": dict(graph["7"], is_changed=[float("nan"), float("inf"), -float("inf")])}))
        self.assertIn("[NaN, Infinity, -Infinity]", text)
        text = text.replace("a harbour at dawn", 'NaN, a \\"harbour\\" at -Infinity')
        answer, _ = self.taken_in("nan", enc(Image.fromarray(self.noise(8, 8)), "PNG", pnginfo=text_info(prompt=text)))
        self.assertTrue(answer["picture"]["params"]["prompt"].startswith('NaN, a "harbour" at -Infinity'))
        self.assertEqual(answer["picture"]["params"]["steps"], 24)

    def test_adding_pictures_throws_no_draft_away(self):
        """[LIB-014] However many pictures are added one by one, no draft made here is deleted; the batches made here are
        counted without them, and one added is not deleted by later generations."""
        self.build()
        library = Library(self.engine_folder)
        for number in range(KEEP_SHEETS):
            library.add(Image.new("RGB", (8, 8), (number, 0, 0)), {"prompt": "made", "seed": number}, "made%02d" % number)
        library.close()
        self.start()
        gone = lambda: [sorted(record["params"].get("seed", 0) for record in records_of(folder).values() if record.get("gone") and record["params"].get("prompt") == "made")  # noqa: E731
                        for folder in (self.engine_folder, self.server_folder)]
        before = gone()
        added = [self.taken_in("added %d" % number, enc(Image.fromarray(self.noise(8, 8)), "PNG"))[0]["picture"]["id"] for number in range(KEEP_SHEETS + 2)]
        self.assertEqual(gone(), before)
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/library" % self.port, timeout=60) as answer:
            engine, server = self.works.library.sheets(), json.loads(answer.read().decode("utf-8"))["sheets"]
        for sheets in (engine, server):
            made = [sheet["id"] for sheet in sheets if not sheet.get("taken")]
            self.assertEqual(made, ["made%02d" % number for number in reversed(range(KEEP_SHEETS))])
            taken = [sheet for sheet in sheets if sheet.get("taken")]
            self.assertEqual((len(taken), {sheet["deletable"] for sheet in taken}), (KEEP_SHEETS, {0}))
        # A generation deletes the oldest made here, and none of those added.
        self.works.library.add(Image.new("RGB", (8, 8)), {"prompt": "made", "seed": 99}, "next")
        self.assertEqual(gone()[0], sorted(before[0] + [0]))
        left = records_of(self.engine_folder)
        self.assertEqual([one for one in left if left[one].get("gone") and "imported" in left[one]["params"] and left[one]["params"]["imported"] == "a.jpg"], [])
        self.assertEqual(len(added), KEEP_SHEETS + 2)

    def comfy_cases(self):
        """(label, graph, words said, negative, settings said, model, whether it is read)."""
        lora = lambda name, weight, of: {"class_type": "LoraLoader", "inputs": {"lora_name": name, "strength_model": weight, "strength_clip": 1, "model": [of, 0], "clip": [of, 1]}}  # noqa: E731
        text = lambda words: {"class_type": "CLIPTextEncode", "inputs": {"text": words, "clip": ["3", 1]}}  # noqa: E731
        sampler = lambda **more: {"class_type": "KSampler", "inputs": dict({"seed": 7, "steps": 24, "cfg": 6.5, "sampler_name": "euler_ancestral", "scheduler": "karras",  # noqa: E731
                                                                            "denoise": 1, "model": ["3", 0], "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0]}, **more)}
        plain = {"1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sub\\harbour_xl.safetensors"}}, "2": lora("looks/Glow.safetensors", 0.8, "1"),
                 "3": lora("Ink.safetensors", 1, "2"), "4": text("a harbour at dawn, лодки"), "5": text("blurry"),
                 "6": {"class_type": "EmptyLatentImage", "inputs": {"width": 832, "height": 1216, "batch_size": 1}}, "7": sampler(),
                 "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["1", 2]}}}
        words, tags = "a harbour at dawn, лодки", "<lora:Glow:1:0.8>, <lora:Ink:1>"
        settings = {"steps": 24, "cfg": 6.5, "seed": 7, "width": 832, "height": 1216, "sampler": "Euler a", "scheduler": "Karras"}
        model = "sub\\harbour_xl.safetensors"
        with_ = lambda **more: dict(plain, **{key[1:]: value for key, value in more.items()})  # noqa: E731
        again = {str(n): {"class_type": "ConditioningCombine", "inputs": {"a": [str(n + 1), 0], "b": [str(n + 1), 0]}} for n in range(100, 119)}
        # As today's workflows of Flux, Krea and Qwen are built: the noise, the guider, the sampler and the sigmas apart.
        flux = {"1": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux1-dev.safetensors"}}, "2": {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": "Glow.safetensors", "strength_model": 0.8, "model": ["1", 0]}},
                "4": {"class_type": "FluxGuidance", "inputs": {"guidance": 3.5, "conditioning": ["9", 0]}}, "9": {"class_type": "CLIPTextEncodeFlux", "inputs": {"clip_l": "A quiet harbour.", "t5xxl": "A quiet harbour.", "guidance": 3.5}},
                "6": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 832, "height": 1216}}, "21": {"class_type": "RandomNoise", "inputs": {"noise_seed": 12345678901234567891}},
                "22": {"class_type": "BasicGuider", "inputs": {"model": ["2", 0], "conditioning": ["4", 0]}}, "23": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
                "24": {"class_type": "BasicScheduler", "inputs": {"model": ["2", 0], "scheduler": "karras", "steps": 24, "denoise": 1}},
                "25": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["21", 0], "guider": ["22", 0], "sampler": ["23", 0], "sigmas": ["24", 0], "latent_image": ["6", 0]}}}
        parts = lambda **more: dict(flux, **{key[1:]: value for key, value in more.items()})  # noqa: E731
        # The switches, boxes and joined texts of ComfyUI's own templates.
        switched = lambda on: parts(  # noqa: E731
            _41={"class_type": "PrimitiveBoolean", "inputs": {"value": on}}, _42={"class_type": "ComfySwitchNode", "inputs": {"switch": ["41", 0], "on_false": ["1", 0], "on_true": ["2", 0]}},
            _43={"class_type": "PrimitiveInt", "inputs": {"value": 20}}, _44={"class_type": "PrimitiveInt", "inputs": {"value": 8}}, _46={"class_type": "ComfySwitchNode", "inputs": {"switch": ["41", 0], "on_false": ["43", 0], "on_true": ["44", 0]}},
            _45={"class_type": "StringConcatenate", "inputs": {"string_a": ["47", 0], "string_b": "at dusk", "delimiter": ", "}}, _47={"class_type": "PreviewAny", "inputs": {"source": ["48", 0]}},
            _48={"class_type": "PrimitiveStringMultiline", "inputs": {"value": "A quiet harbour."}}, _9={"class_type": "CLIPTextEncode", "inputs": {"text": ["45", 0]}},
            _22={"class_type": "BasicGuider", "inputs": {"model": ["42", 0], "conditioning": ["4", 0]}}, _24={"class_type": "Flux2Scheduler", "inputs": {"steps": ["46", 0], "width": 832, "height": 1216}})
        told = {"cfg": 1, "seed": 12345678901234567891, "sampler": "Euler", "width": 832, "height": 1216}
        second = with_(_9={"class_type": "LatentUpscaleBy", "inputs": {"samples": ["7", 0], "scale_by": 2}}, _10=sampler(seed=8, steps=9, cfg=2, latent_image=["9", 0]))
        return [
            ("plain", plain, words + ", " + tags, "blurry", settings, model, True),
            ("a seed as ComfyUI rolls it", with_(_7=sampler(seed=873214569871234)), words + ", " + tags, "blurry", dict(settings, seed=873214569871234), model, True),
            ("the largest seed", with_(_7=sampler(seed=2 ** 64 - 1)), words + ", " + tags, "blurry", dict(settings, seed=2 ** 64 - 1), model, True),
            ("past the largest seed", with_(_7=sampler(seed=2 ** 64)), words + ", " + tags, "blurry", dict(settings, seed=None), model, True),
            ("Flux in parts", parts(), "A quiet harbour., <lora:Glow:0:0.8>", "", dict(settings, cfg=1, seed=12345678901234567891, sampler="Euler"), "flux1-dev.safetensors", True),
            ("Qwen in parts, its numbers in boxes", parts(_22={"class_type": "CFGGuider", "inputs": {"model": ["2", 0], "positive": ["9", 0], "negative": ["5", 0], "cfg": ["31", 0]}},
                                                          _5=text("blurry"), _31={"class_type": "PrimitiveFloat", "inputs": {"value": 2.5}}, _21={"class_type": "RandomNoise", "inputs": {"noise_seed": ["32", 0]}},
                                                          _32={"class_type": "PrimitiveInt", "inputs": {"value": 9007199254740993}},
                                                          _6={"class_type": "EmptySD3LatentImage", "inputs": {"width": ["33", 0], "height": 1216}}, _33={"class_type": "PrimitiveInt", "inputs": {"value": 832}}),
             "A quiet harbour., <lora:Glow:0:0.8>", "blurry", dict(settings, cfg=2.5, seed=9007199254740993, sampler="Euler"), "flux1-dev.safetensors", True),
            ("Flux.2 as its template has it: a switch for the fast LoRA", switched(False), "A quiet harbour., at dusk", "", dict(told, steps=20), "flux1-dev.safetensors", True),
            ("the switch the other way", switched(True), "A quiet harbour., at dusk, <lora:Glow:0:0.8>", "", dict(told, steps=8), "flux1-dev.safetensors", True),
            ("a switch nobody can tell", dict(switched(True), **{"41": {"class_type": "OddTest", "inputs": {}}}), "A quiet harbour., at dusk", "", told, "", True),
            ("switches in a circle", dict(switched(True), **{"42": {"class_type": "ComfySwitchNode", "inputs": {"switch": True, "on_true": ["42", 0]}}, "45": {"class_type": "StringConcatenate", "inputs": {"string_a": ["45", 0], "string_b": ["45", 0]}}}),
             "", "", dict(told, steps=8), "", True),
            ("an edit of Qwen, a picture beside the words", dict(switched(False), **{"4": {"class_type": "FluxKontextMultiReferenceLatentMethod", "inputs": {"conditioning": ["9", 0]}}, "9": {"class_type": "TextEncodeQwenImageEditPlus", "inputs": {"prompt": ["45", 0], "image1": ["70", 0]}}}),
             "A quiet harbour., at dusk", "", dict(told, steps=20), "flux1-dev.safetensors", True),
            ("parts nobody knows", parts(_21={"class_type": "DisableNoise", "inputs": {}}, _22={"class_type": "OddGuider", "inputs": {"model": ["2", 0], "cond": ["9", 0]}},
                                         _23={"class_type": "OddSampler", "inputs": {"sampler_name": "euler"}}, _24={"class_type": "ManualSigmas", "inputs": {"steps": 5}}),
             "<lora:Glow:0:0.8>", "", {"width": 832, "height": 1216, "seed": None}, "flux1-dev.safetensors", True),
            ("parts that go in a circle", parts(_21=["21", 0], _22={"class_type": "BasicGuider", "inputs": {"model": ["22", 0], "conditioning": ["22", 0]}}, _23=None), "", "",
             dict(cfg=1, steps=24, width=832, height=1216, seed=None), "", True),
            ("a second pass", second, words + ", " + tags, "blurry", settings, model, True),
            ("the tag is in the words", with_(_4=text("ship <LORA:glow:1:0.8>")), "ship <LORA:glow:1:0.8>, <lora:Ink:1>", "blurry", settings, model, True),
            ("words of another node", with_(_4=text(["11", 0]), _11={"class_type": "Wildcards", "inputs": {}}), tags, "blurry", settings, model, True),
            ("Flux", {"1": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux1-dev.safetensors"}}, "2": {"class_type": "ModelSamplingFlux", "inputs": {"model": ["1", 0]}},
                      "4": {"class_type": "FluxGuidance", "inputs": {"guidance": 3.5, "conditioning": ["9", 0]}}, "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["9", 0]}},
                      "9": text(["11", 0]), "11": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": "A quiet harbour."}},
                      "6": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 832, "height": 1216}}, "7": sampler(cfg=1, model=["2", 0])},
             "A quiet harbour.", "", dict(settings, cfg=1), "flux1-dev.safetensors", True),
            ("two pictures in one graph", with_(_10=sampler(seed=8)), "", "", {}, "", False),
            ("no graph", [], "", "", {}, "", False),
            ("odd values", with_(_7=sampler(seed="x", steps=True, cfg=None, sampler_name=["1", 0], scheduler=5), _6={"class_type": "EmptyLatentImage", "inputs": {"width": -5, "height": "a"}},
                                 _2=lora("a:b>c.safetensors", 1, "1"), _3=lora("Ink.safetensors", "0.5", "2")),
             words + ", <lora:Ink:1>", "blurry", {}, model, True),
            ("a million ways to the words", with_(_4=again["100"], _119=text("sea"), **{"_" + key: value for key, value in again.items()}), tags, "blurry", settings, model, True),
            ("a thousand samplers", with_(**{"_%d" % n: sampler() for n in range(200, 1200)}), "", "", {}, "", False),
        ]

    def test_pictures_of_other_programs(self):
        """[GEN-199] SwarmUI's, Fooocus', InvokeAI's and NovelAI's, and the longer lines of the A1111 family."""
        self.build()
        self.start()
        for label, data, _ in foreign_files.files():
            if label.startswith("words of"):
                continue  # test_picture_read_rust reads them all
            with self.subTest(label):
                engine, server, given = self.import_both(data, {"name": label})
                self.same_json([server[0], self.plain(server[1], given)], [engine[0], self.plain(engine[1], given)], label)
                kept = []
                for folder, answer in ((self.engine_folder, engine[1]), (self.server_folder, server[1])):
                    with Image.open(os.path.join(folder, "images", answer["picture"]["id"] + ".png")) as image:
                        kept.append(image.info.get("parameters"))
                self.assertEqual(kept[0], kept[1], label)

    def test_pictures_of_comfyui(self):
        """[GEN-085] [GEN-094] The words, LoRAs, model and settings a ComfyUI graph says come in with its
        picture, and only those are written into the kept file."""
        self.build()
        self.start()
        started = time.time()
        for number, (label, graph, words, negative, settings, model, read) in enumerate(self.comfy_cases()):
            with self.subTest(label):
                data = enc(Image.fromarray(self.noise(40, 24)), "PNG", pnginfo=text_info(prompt=json.dumps(graph), workflow="{}"))
                engine, server, given = self.import_both(data, {"name": "ComfyUI_%05d_.png" % number})
                self.same_json([server[0], self.plain(server[1], given)], [engine[0], self.plain(engine[1], given)], label)
                self.assertEqual(server[0], 200)
                params, request = server[1]["picture"]["params"], server[1]["request"]
                self.assertEqual((params["prompt"], params["negative"], params["model"], server[1]["read"]), (words, negative, model, read))
                for key, value in settings.items():
                    self.assertEqual(params.get(key), value, key)
                if not settings:
                    self.assertEqual({"steps", "cfg", "sampler", "scheduler", "seed"} & set(params), set(), "[LIB-011]")
                self.assertEqual(request["seed"], params.get("seed", -1), "[GEN-093]")
                for folder, answer in ((self.engine_folder, engine[1]), (self.server_folder, server[1])):
                    with Image.open(os.path.join(folder, "images", answer["picture"]["id"] + ".png")) as kept:
                        said = kept.info.get("parameters", "")
                    self.assertEqual("Steps:" in said, "steps" in settings, said)
                    self.assertEqual("Seed:" in said, settings.get("seed") is not None, said)
                    self.assertTrue(said.startswith(words), said)
                    self.assertEqual("Model: " + model in said, bool(model), said)
        self.assertLess(time.time() - started, 40, "a graph made to be slow holds nobody")

    def test_a_comfyui_graph_beside_a1111_words(self):
        """[GEN-085] The A1111 words win where a file has both; a graph too long is no graph."""
        self.build()
        self.start()
        graph = json.dumps(self.comfy_cases()[0][1])
        info = text_info(parameters=A1111, prompt=graph)
        for label, info, model in (("both", info, None), ("9 MB", text_info(prompt=graph[:-1] + ", \"z\": \"" + "x" * (9 * 1024 * 1024) + "\"}"), ""),
                                   ("deep", text_info(prompt="[" * 100000), "")):
            with self.subTest(label):
                engine, server, given = self.import_both(enc(Image.fromarray(self.noise(8, 8)), "PNG", pnginfo=info), {"name": "b.png"})
                self.same_json([server[0], self.plain(server[1], given)], [engine[0], self.plain(engine[1], given)], label)
                self.assertNotIn("harbour", server[1]["picture"]["params"]["prompt"])
                if model is not None:
                    self.assertEqual(server[1]["picture"]["params"]["model"], model)

    def test_params_in_the_engines_order(self):
        """The record's params keep the engine's key order: taking "count" out of the cleaned
        request must shift the keys after it (Map::shift_remove), not swap the last key into its
        place (Map::remove is a swap_remove with preserve_order)."""
        self.build()
        self.start()
        data = enc(Image.fromarray(self.noise(8, 8)), "PNG", pnginfo=text_info(parameters=A1111))
        engine, server, _ = self.import_both(data, {"name": "a.png"})
        self.assertEqual(list(server[1]["picture"]["params"]), list(engine[1]["picture"]["params"]))

    def test_known_differences_in_the_words(self):
        """The A1111 line with a seed past 64 bits, which is none, and a NaN CFG: known (troubles
        log, "Huge numbers in the A1111 line"). The server leaves a NaN CFG out, so the cleaner's
        default applies; the rest is the engine's."""
        self.build()
        self.start()
        words = "a cat\nSteps: 12, CFG scale: nan, Seed: 99999999999999999999, Size: 8x8"
        data = enc(Image.fromarray(self.noise(8, 8)), "PNG", pnginfo=text_info(parameters=words))
        engine, server, _ = self.import_both(data, {})
        self.assertEqual(server[0], 200)
        self.assertEqual(engine[0], 200)
        request = server[1]["request"]
        self.assertEqual(request["prompt"], "a cat")
        self.assertEqual(request["steps"], 12)
        self.assertEqual(request["cfg"], self.works.clean({})["cfg"], "a NaN CFG is left out: the default")
        self.assertEqual(request["seed"], -1)
        for key in set(request) - {"cfg"}:
            self.assertEqual(request[key], engine[1]["request"][key], key)

    def test_choosing_a_variant(self):
        ids = self.build()
        self.start()

        def both(body, raw=None):
            engine = self.works.answer_promote(json.loads(json.dumps(body)))
            server = self.ask("/fix/promote", raw if raw is not None else body)
            self.same_json(server, engine, repr(body if raw is None else raw))
            return server

        for body in [{"id": ids["a"], "variant": ids["bv"][0]},           # a variant of another parent
                     {"id": ids["a"], "variant": ids["a"]},               # the picture itself
                     {"id": ids["a"], "variant": ids["final"]},           # a version, not a variant
                     {"id": ids["bv"][0], "variant": ids["bv"][0]},
                     {"id": "", "variant": ids["av"][0]},                 # no picture named
                     {"id": ids["a"]}, {"variant": ids["av"][0]}, {},
                     {"id": 5, "variant": 7}, {"id": None, "variant": None}, {"id": [ids["a"]], "variant": [ids["av"][0]]},
                     {"id": ids["a"], "variant": "0" * 32}, {"id": ids["a"], "variant": "../" + ids["av"][0]}]:
            self.assertEqual(both(body)[0], 404, body)
        # A body that is no JSON object is read as an empty one, as the engine read a POST.
        for raw in (b"not json", b"[1]", b"", b"null"):
            self.assertEqual(both({}, raw)[0], 404, raw)
        chosen = both({"id": ids["a"], "variant": ids["av"][1]})
        self.assertEqual(chosen[0], 200)
        self.assertEqual(chosen[1]["picture"]["kind"], "final")
        # The other variants went with the choice; the one chosen is no longer a variant.
        for variant in (ids["av"][0], ids["av"][2], ids["av"][1]):
            self.assertEqual(both({"id": ids["a"], "variant": variant})[0], 404, variant)
        # The other picture's variants are untouched, and can still be chosen.
        self.assertEqual(both({"id": ids["b"], "variant": ids["bv"][2]})[0], 200)
        engine_records, server_records = records_of(self.engine_folder), records_of(self.server_folder)
        self.assertEqual(server_records, engine_records)
        self.assertEqual(server_records[ids["a"]]["station"], "letter")
        self.assertEqual(server_records[ids["b"]]["station"], "letter")
        for folder in (self.engine_folder, self.server_folder):
            left = sorted(name for name in os.listdir(os.path.join(folder, "images"))
                          if name.startswith(tuple(ids["av"][:1] + ids["av"][2:] + ids["bv"][:2])))
            self.assertEqual(left, [], folder)
            self.assertTrue(os.path.isfile(os.path.join(folder, "images", ids["av"][1] + ".png")))
        self.assertEqual(self.leftovers(self.server_folder), [])


class ReferencesTest(Both):
    def build(self):
        library = Library(self.engine_folder)
        base = {"prompt": "p", "steps": 20, "cfg": 5.0, "width": 40, "height": 48}
        noise = self.noise
        ids = {}
        ids["pruned"] = library.add(Image.fromarray(noise(20, 20)), dict(base, seed=1), "%032x" % 1000)["id"]
        for number in range(KEEP_SHEETS):  # the first sheet is thrown away
            library.add(Image.new("RGB", (8, 8), (number, 0, 0)), dict(base, seed=number), "%032x" % (number + 1))
        ids["big"] = library.add(Image.fromarray(noise(1900, 2600)), dict(base, seed=7, cards=[INK]), "s1")["id"]
        ids["sub"] = library.add(Image.fromarray(noise(200, 300)), dict(base, seed=3, subseed=11, cards=[UNICODE, OTHER_PLAIN]), "s1")["id"]
        ids["noseed"] = library.add(Image.fromarray(noise(500, 90)), dict(base), "s1")["id"]
        ids["final"] = library.add(Image.fromarray(noise(384, 512)), dict(base, fixed="repaint"), "x", parent=ids["big"], kind="final",
                                   made_from=ids["big"])["id"]
        ids["variant"] = library.add(Image.fromarray(noise(30, 40)), dict(base, fixed="hands"), "x", parent=ids["final"], kind="variant")["id"]
        ids["seed0"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=0), "s2")["id"]
        ids["seed float"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=1.5), "s2")["id"]
        ids["seed text"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=u"\u0441\u0438\u0434"), "s2")["id"]
        ids["seed true"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=True), "s2")["id"]
        ids["seed -1"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=-1), "s2")["id"]
        ids["seed huge"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=2 ** 62 + 3), "s2")["id"]
        ids["subseed null"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=4, subseed=None), "s2")["id"]
        ids["subseed empty"] = library.add(Image.fromarray(noise(10, 12)), dict(base, seed=4, subseed=""), "s2")["id"]
        ids["rgba"] = library.add(Image.fromarray(noise(2049, 3, 4), "RGBA"), dict(base, seed=8), "s2")["id"]
        ids["exact"] = library.add(Image.fromarray(noise(2048, 16)), dict(base, seed=9), "s2")["id"]
        library.close()
        self.assertTrue(records_of(self.engine_folder)[ids["pruned"]].get("gone"))
        return ids

    def card_both(self, engine, server, where, trns=False):
        """Answers of a card kept: the same but for the card's id and time; the cards listed in
        the same order; its picture and thumbnail the same to the pixel."""
        self.assertEqual(server[0], engine[0], where)
        if engine[0] != 200:
            self.same_json(server, engine, where)
            return
        bare = lambda card: dict((k, v) for k, v in card.items() if k not in ("id", "created"))  # noqa: E731
        self.assertEqual(json.dumps(bare(server[1]["card"])), json.dumps(bare(engine[1]["card"])), where)
        self.assertEqual(list(server[1]), ["card", "cards"], where)
        self.assertEqual(list(server[1]["card"]), list(engine[1]["card"]), where)
        self.assertEqual([bare(card) for card in server[1]["cards"]], [bare(card) for card in engine[1]["cards"]], where)
        self.assertEqual(server[1]["cards"][0]["id"], server[1]["card"]["id"], "the newest first: " + where)
        for end in (".png", "-thumb.jpg"):
            self.same_picture(os.path.join(self.engine_folder, "references", engine[1]["card"]["id"] + end),
                              os.path.join(self.server_folder, "references", server[1]["card"]["id"] + end), where + end,
                              trns=trns and end == ".png")

    def same_index(self):
        """references/index.json alike but for ids and times, and the engine reads the
        server's cards as its own."""
        def index(folder):
            with io.open(os.path.join(folder, "references", "index.json"), encoding="utf-8") as handle:
                saved = json.load(handle)
            return [dict((k, v) for k, v in card.items() if k not in ("id", "created")) for card in saved["cards"]]
        self.assertEqual(index(self.server_folder), index(self.engine_folder))
        read = References(os.path.join(self.server_folder, "references")).list()
        self.assertEqual(len(read), len(self.works.references.list()))
        self.assertEqual(sorted(os.listdir(os.path.join(self.server_folder, "references"))),
                         sorted(["index.json"] + [card["id"] + end for card in read for end in (".png", "-thumb.jpg")]))
        self.assertEqual(self.leftovers(self.server_folder), [])

    def test_adding_from_a_file(self):
        self.build()
        self.start()
        noise = self.noise
        palette = Image.fromarray(noise(25, 25)).convert("P")
        palette.info["transparency"] = 3
        cases = [
            # (label, bytes, name, trns): trns, the known tRNS difference applies to the card's PNG too.
            ("jpeg wider than the most", enc(Image.fromarray(noise(3000, 900)), "JPEG", quality=92), "C:\\photos\\holiday.jpeg", False),
            ("png rgba, path and long name", enc(Image.fromarray(noise(30, 40, 4), "RGBA"), "PNG"), "dir/" + "n" * 120 + ".png", False),
            ("no name", enc(Image.fromarray(noise(10, 10)), "PNG"), "", False),
            ("posix path", enc(Image.fromarray(noise(3, 4)), "PNG"), "/home/me/pics/cat.final.webp", False),
            ("only an ending", enc(Image.fromarray(noise(3, 4)), "PNG"), ".png", False),
            ("folder alone", enc(Image.fromarray(noise(3, 4)), "PNG"), "some/dir/", False),
            ("trailing dot", enc(Image.fromarray(noise(3, 4)), "PNG"), "name.", False),
            ("unicode name", enc(Image.fromarray(noise(3, 4)), "PNG"), u"\u0444\u043e\u0442\u043e \u5199\u771f \U0001f98a.png", False),
            ("name of 80", enc(Image.fromarray(noise(3, 4)), "PNG"), "b" * 80 + ".png", False),
            ("name of 81", enc(Image.fromarray(noise(3, 4)), "PNG"), "c" * 81, False),
            ("1x1", enc(Image.new("RGB", (1, 1), (3, 4, 5)), "PNG"), "dot", False),
            ("2048 square", enc(Image.fromarray(noise(2048, 2048)), "PNG"), "edge", False),
            ("2049 by 1", enc(Image.fromarray(noise(2049, 1)), "PNG"), "line", False),
            ("1 by 3000", enc(Image.fromarray(noise(1, 3000, 1), "L"), "PNG"), "column", False),
            ("la", enc(Image.fromarray(np.dstack([noise(9, 7, 1), noise(9, 7, 1)]), "LA"), "PNG"), "la", False),
            ("palette with trns", enc(palette, "PNG"), "palette", True),
            ("16 bit", enc(Image.fromarray(noise(12, 9, 1).astype(np.uint16) * 257), "PNG"), "deep", False),
            ("cmyk jpeg", enc(Image.fromarray(noise(20, 14, 4), "CMYK"), "JPEG", quality=95), "cmyk", False),
            ("webp", enc(Image.fromarray(noise(40, 30, 4), "RGBA"), "WEBP", lossless=True), "webp", False),
            ("gif", enc(Image.fromarray(noise(20, 20)).convert("P"), "GIF"), "gif", False),
            ("bmp", enc(Image.fromarray(noise(13, 7)), "BMP"), "bmp", False),
            ("junk", b"xx", "a", False),
            ("empty", b"", "a", False),
            ("png cut short", enc(Image.fromarray(noise(64, 64)), "PNG")[:300], "cut", False),
            ("more pixels than Pillow opens", bomb(), "bomb", False),
            ("too large", b"\xff\xd8" + b"\x00" * (TOO_LARGE - 2), "big", False),
        ]
        for label, data, name, trns in cases:
            with self.subTest(label):
                engine = self.works.answer_reference_add(data, name)
                server = self.ask("/references/add?" + urllib.parse.urlencode({"name": name}), data, "application/octet-stream")
                self.card_both(engine, server, label, trns)
        self.same_index()

    def test_adding_from_the_library(self):
        ids = self.build()
        self.start()
        for label in ("big", "sub", "noseed", "final", "variant", "seed0", "seed float", "seed text", "seed true", "seed -1", "seed huge",
                      "subseed null", "subseed empty", "rgba", "exact", "pruned"):
            with self.subTest(label):
                body = {"id": ids[label]}
                self.card_both(self.works.answer_reference_from(body), self.ask("/references/from", body), label)
        # [GEN-072] A picture kept already is not copied again; its card deleted, it is.
        for data, works in ((self.engine_folder, self.works.answer_reference_from), (self.server_folder, lambda body: self.ask("/references/from", body))):
            first, again = (json.loads(json.dumps(works({"id": ids["big"]})[1])) for _ in range(2))
            self.assertEqual((again["card"]["id"], again["card"]["from"], len(again["cards"])), (first["card"]["id"], ids["big"], len(first["cards"])))
        for label, body in [("unknown", {"id": "0" * 32}), ("empty id", {"id": ""}), ("no id", {}), ("number", {"id": 5}),
                            ("list", {"id": [ids["big"]]}), ("path", {"id": "../" + ids["big"]})]:
            with self.subTest(label):
                engine = self.works.answer_reference_from(body)
                self.assertEqual(engine[0], 404)
                self.same_json(self.ask("/references/from", body), engine, label)
        for raw in (b"junk", b"[1]", b""):
            with self.subTest(raw):
                self.same_json(self.ask("/references/from", raw), self.works.answer_reference_from({}), repr(raw))
        self.same_index()


class CardPictureTest(Both):
    def build(self):
        library = Library(self.engine_folder)
        base = {"prompt": "p", "steps": 20, "cfg": 5.0, "width": 40, "height": 48}
        noise = self.noise
        ids = {}
        ids["pruned"] = library.add(Image.fromarray(noise(20, 20)), dict(base, cards=[PLAIN]), "%032x" % 1000)["id"]
        for number in range(KEEP_SHEETS):
            library.add(Image.new("RGB", (8, 8), (number, 0, 0)), dict(base, seed=number), "%032x" % (number + 1))
        ids["big"] = library.add(Image.fromarray(noise(1900, 2600)), dict(base, seed=7, cards=[INK]), "s1")["id"]
        ids["sub"] = library.add(Image.fromarray(noise(200, 300)), dict(base, seed=3, cards=[UNICODE, OTHER_PLAIN]), "s1")["id"]
        ids["final"] = library.add(Image.fromarray(noise(384, 512)), dict(base, fixed="repaint"), "x", parent=ids["big"], kind="final",
                                   made_from=ids["big"])["id"]
        ids["variant"] = library.add(Image.fromarray(noise(30, 40)), dict(base, fixed="hands"), "x", parent=ids["final"], kind="variant")["id"]
        ids["own cards"] = library.add(Image.fromarray(noise(30, 40)), dict(base, fixed="hands", cards=[PLAIN]), "x", parent=ids["big"],
                                       kind="final")["id"]
        ids["wide"] = library.add(Image.fromarray(noise(333, 100)), dict(base, cards=[INK, PLAIN, 5, "Plain", None]), "s2")["id"]
        ids["tall"] = library.add(Image.fromarray(noise(10, 900)), dict(base, cards=[PLAIN]), "s2")["id"]
        ids["exact"] = library.add(Image.fromarray(noise(300, 400)), dict(base, cards=[PLAIN]), "s2")["id"]
        ids["tiny"] = library.add(Image.new("RGB", (1, 1), (9, 8, 7)), dict(base, cards=[OTHER_PLAIN]), "s2")["id"]
        ids["rgba"] = library.add(Image.fromarray(noise(50, 60, 4), "RGBA"), dict(base, cards=[UNICODE]), "s2")["id"]
        ids["nocard"] = library.add(Image.fromarray(noise(60, 60)), dict(base, cards=[{"name": "STYLE_Ink_Wash"}]), "s2")["id"]
        ids["cards not a list"] = library.add(Image.fromarray(noise(6, 6)), dict(base, cards={"source": "pack.csv", "name": "Plain"}), "s2")["id"]
        ids["orphan"] = library.add(Image.fromarray(noise(6, 6)), dict(base, fixed="x"), "x", parent="f" * 32, kind="final")["id"]
        library.close()
        return ids

    def choose_both(self, body, raw=None):
        engine = self.works.answer_card_picture_choose(json.loads(json.dumps(body)))
        server = self.ask("/cards/picture/choose", raw if raw is not None else body)
        where = repr(body if raw is None else raw)
        self.assertEqual(server[0], engine[0], where)
        if engine[0] == 200:
            # "pv" is the shown file's time in whole seconds: each side's own file.
            key = card_pictures.key_of(engine[1]["card"]["source"], engine[1]["card"]["name"])
            for folder, answer in ((self.engine_folder, engine), (self.server_folder, server)):
                self.assertEqual(answer[1]["card"]["pv"], int(os.path.getmtime(os.path.join(folder, "card_pictures", key + ".chosen.webp"))), where)
                answer[1]["card"]["pv"] = 0
            with io.open(os.path.join(self.engine_folder, "card_pictures", key + ".chosen.webp"), "rb") as handle:
                made = handle.read()
            with io.open(os.path.join(self.server_folder, "card_pictures", key + ".chosen.webp"), "rb") as handle:
                self.assertEqual(handle.read(), made, "the WebP byte for byte: " + where)
        self.same_json(server, engine, where)
        return server

    def test_choosing_a_cards_picture(self):
        ids = self.build()
        self.start()
        for label, body, status in [
            ("a final: the draft's cards", dict(INK, picture=ids["final"]), 200),
            ("a variant of a final", dict(INK, picture=ids["variant"]), 200),
            ("a wide one", dict(INK, picture=ids["wide"]), 200),         # replaces the one chosen: Undo keeps it
            ("again, not made with", dict(INK, picture=ids["sub"]), 400),
            ("a version with cards of its own", dict(INK, picture=ids["own cards"]), 400),
            ("its own cards", dict(PLAIN, picture=ids["own cards"]), 200),
            ("not made with", dict(PLAIN, picture=ids["sub"]), 400),
            ("the same name in another pack", dict(OTHER_PLAIN, picture=ids["wide"]), 400),
            ("the other pack's own", dict(OTHER_PLAIN, picture=ids["sub"]), 200),
            ("unicode card", dict(UNICODE, picture=ids["rgba"]), 200),
            ("a card without a source", dict(INK, picture=ids["nocard"]), 400),
            ("cards that are no list", dict(PLAIN, picture=ids["cards not a list"]), 400),
            ("a parent not there", dict(PLAIN, picture=ids["orphan"]), 400),
            ("no such card", {"source": "pack.csv", "name": "Nope", "picture": ids["sub"]}, 404),
            ("no such pack", {"source": "nope.csv", "name": "Plain", "picture": ids["wide"]}, 404),
            ("a pack named by a path", {"source": "../styles/pack.csv", "name": "Plain", "picture": ids["wide"]}, 404),
            ("no card at all", {"picture": ids["wide"]}, 404),
            ("no picture", dict(PLAIN, picture="f" * 32), 404),
            ("no picture named", dict(PLAIN), 404),
            ("a picture thrown away", dict(PLAIN, picture=ids["pruned"]), 404),
            ("a picture by a number", dict(PLAIN, picture=5), 404),
            ("tall", dict(PLAIN, picture=ids["tall"]), 200),
            ("exactly 3:4", dict(PLAIN, picture=ids["exact"]), 200),
            ("1x1", dict(OTHER_PLAIN, picture=ids["tiny"]), 200),
            ("plain at last", dict(PLAIN, picture=ids["wide"]), 200),
        ]:
            with self.subTest(label):
                self.assertEqual(self.choose_both(body)[0], status, label)
        for raw in (b"junk", b"[1]", b""):
            with self.subTest(raw):
                self.choose_both({}, raw)

        def index(folder):
            """card_pictures.json but for the times things were written."""
            with io.open(os.path.join(folder, "card_pictures", "card_pictures.json"), encoding="utf-8") as handle:
                saved = json.load(handle)
            for entry in saved["cards"].values():
                for value in entry.values():
                    if isinstance(value, dict):
                        value.pop("at", None)
            return saved
        self.assertEqual(json.dumps(index(self.server_folder), ensure_ascii=False), json.dumps(index(self.engine_folder), ensure_ascii=False))
        # Undo's step and what it keeps aside, byte for byte.
        removed = [os.path.join(folder, "card_pictures", ".removed") for folder in (self.engine_folder, self.server_folder)]
        self.assertEqual(sorted(os.listdir(removed[1])), sorted(os.listdir(removed[0])))
        for name in os.listdir(removed[0]):
            with io.open(os.path.join(removed[0], name), "rb") as engine, io.open(os.path.join(removed[1], name), "rb") as server:
                if name.endswith(".json"):
                    # The step but for when each side wrote it (the two may fall in different seconds).
                    steps = [json.loads(side.read().decode("utf-8")) for side in (server, engine)]
                    for step in steps:
                        for entry in step if isinstance(step, list) else []:
                            if isinstance(entry.get("record"), dict):
                                entry["record"].pop("at", None)
                    self.assertEqual(steps[0], steps[1], name)
                else:
                    self.assertEqual(server.read(), engine.read(), name)
        self.assertEqual(sorted(os.listdir(os.path.join(self.server_folder, "card_pictures"))),
                         sorted(os.listdir(os.path.join(self.engine_folder, "card_pictures"))))
        self.assertEqual(self.leftovers(self.server_folder), [])

    def test_parents_in_a_ring(self):
        """Known (troubles log, "Choosing a card's picture walked the parents without end on a
        ring"): the engine's loop never ends on a damaged library whose parents form a ring, so
        it is not asked; the server stops at a record it has seen and refuses."""
        library = Library(self.engine_folder)
        base = {"prompt": "p", "width": 8, "height": 8}
        first = library.add(Image.new("RGB", (8, 8)), dict(base), "s")["id"]
        second = library.add(Image.new("RGB", (8, 8)), dict(base, fixed="x"), "x", parent=first, kind="final")["id"]
        with library._lock:
            library._records[first]["parent"] = second
            library._touch(first)
            with library._lock:
                library._save()
        library.close()
        self.start()
        started = time.time()
        self.assertEqual(self.ask("/cards/picture/choose", dict(PLAIN, picture=second)),
                         (400, {"error": "That picture was not made with this style."}))
        self.assertLess(time.time() - started, 10)


if __name__ == "__main__":
    unittest.main()
