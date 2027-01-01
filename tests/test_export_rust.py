"""Export (app/server/src/export.rs and its routes in lib.rs).

Held through nyxd-serve: each format written and read back by Pillow and by NyxDiffusion's own
reader (PNG words, the EXIF UserComment of JPEG and WebP as A1111 writes it, or none), WebP
lossless to the pixel with its alpha; sizes made smaller only, the ratio kept; a watermark of text
in each of the nine places at three sizes on pictures of odd sizes, its margin, its opacity, a
picture watermark with alpha; file names from their pattern, clashes and characters no system
takes; a zip of many, one file alone, a folder written; cancelling; the watermark pictures kept
and let go; the preview; every refusal; and the library's files left as they were.
"""
import hashlib
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zipfile

import numpy as np
from PIL import Image, JpegImagePlugin

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, PACK, REPO, free_port, setUpModule as build_server  # noqa: E402

from nyxdiffusion import file_read  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

BASE = {}
WORDS = u"a lighthouse on a rock, café\nNegative prompt: blur\nSteps: 20, Sampler: Euler a, CFG scale: 5, Seed: 7, Size: 301x199"
FIELDS = ("place", "margin", "size", "opacity")
PLACES = ["top-left", "top", "top-right", "left", "centre", "right", "bottom-left", "bottom", "bottom-right"]


def gradient(width, height):
    yy, xx = np.mgrid[0:height, 0:width]
    return np.dstack([xx * 255 // max(1, width - 1), yy * 255 // max(1, height - 1), (xx * 3 + yy * 5) % 256]).astype(np.uint8)


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-export-base-")
    folder, styles = os.path.join(root, "library"), os.path.join(root, "styles")
    os.makedirs(styles)
    with io.open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
        handle.write(PACK)
    library = Library(folder)
    ids, arrays = {}, {}
    specs = {"odd": (gradient(301, 199), 7), "tall": (gradient(199, 301), 8), "big": (gradient(1200, 800), 9),
             "grey": (np.full((240, 360, 3), 100, np.uint8), 7), "huge": (gradient(1024, 1024), 11)}
    for n, (name, (array, seed)) in enumerate(specs.items()):
        record = library.add(Image.fromarray(array), {"prompt": "a lighthouse", "seed": seed}, "%032x" % (n + 1), infotext=WORDS)
        ids[name], arrays[name] = record["id"], array
    rgba = np.dstack([gradient(160, 120), np.where(np.mgrid[0:120, 0:160][1] < 80, 255, 0).astype(np.uint8)])
    ids["alpha"] = library.add(Image.fromarray(rgba, "RGBA"), {"prompt": "cut out", "seed": 3}, "%032x" % 20, infotext=WORDS)["id"]
    arrays["alpha"] = rgba
    ids["bare"] = library.add(Image.fromarray(gradient(64, 64)), {"prompt": "no seed"}, "%032x" % 21)["id"]
    opened = {"prompt": "", "imported": u"Порт v1.2.JPG", "width": 64, "height": 64}
    ids["opened"] = library.add(Image.fromarray(gradient(64, 64)), opened, "%032x" % 22)["id"]
    version = dict((key, value) for key, value in opened.items() if key != "imported")
    ids["version"] = library.add(Image.fromarray(gradient(64, 64)), dict(version, fixed="adjust"), "%032x" % 22, parent=ids["opened"], kind="final", made_from=ids["opened"])["id"]
    library.close()
    BASE.update(root=root, folder=folder, styles=styles, ids=ids, arrays=arrays)


def tearDownModule():
    shutil.rmtree(BASE["root"], ignore_errors=True)


def changed_box(before, after):
    """The box (x0, y0, x1, y1) of the pixels that differ, or None."""
    differ = np.any(before.astype(int) != after.astype(int), axis=2)
    if not differ.any():
        return None
    ys, xs = np.nonzero(differ)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


class ExportTest(unittest.TestCase):

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-export-")
        self.data = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.data)
        self.opened = os.path.join(self.root, "opened.log")
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", "1", "--data", self.data, "--code", REPO, "--styles", BASE["styles"]],
                                        env=dict(os.environ, NYXD_OPENED_LOG=self.opened), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.05)
        else:
            self.fail("nyxd-serve did not start")
        self.before = self.hashes()

    def tearDown(self):
        # The library's pictures are only read.
        self.assertEqual(self.hashes(), self.before)
        self.process.kill()
        self.process.wait()
        shutil.rmtree(self.root, ignore_errors=True)

    def hashes(self):
        folder = os.path.join(self.data, "images")
        return dict((name, hashlib.sha1(open(os.path.join(folder, name), "rb").read()).hexdigest()) for name in sorted(os.listdir(folder)))

    # ------------------------------------------------------------ helpers

    def call(self, path, body=None, raw=False, method=None):
        data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method or ("POST" if data is not None else "GET"))
        if data is not None and not isinstance(body, bytes):
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                content = answer.read()
                return answer.status, (content, dict((k.lower(), v) for k, v in answer.headers.items())) if raw else json.loads(content)
        except urllib.error.HTTPError as error:
            content = error.read()
            return error.code, (content, dict((k.lower(), v) for k, v in error.headers.items())) if raw else json.loads(content)

    def start(self, names, settings, to="download", folder=None):
        body = {"ids": [BASE["ids"][name] for name in names], "settings": settings, "to": to}
        if folder is not None:
            body["folder"] = folder
        return self.call("/export/start", body)

    def finished(self, run_id, timeout=120):
        end = time.time() + timeout
        while time.time() < end:
            status, answer = self.call("/export/run/%s" % run_id)
            self.assertEqual(status, 200, answer)
            if answer["run"]["state"] != "running":
                return answer["run"]
            time.sleep(0.05)
        self.fail("the export did not end")

    def exported(self, names, settings):
        """The files of a download, by name."""
        status, answer = self.start(names, settings)
        self.assertEqual(status, 200, answer)
        run = self.finished(answer["run"]["id"])
        self.assertEqual(run["state"], "done", run)
        status, (content, headers) = self.call("/export/run/%s/file" % run["id"], raw=True)
        self.assertEqual(status, 200)
        if len(names) == 1:
            # The name whole: letters past ASCII and spaces came to the browser as underscores.
            self.assertTrue(headers["content-disposition"].startswith('attachment; filename="'))
            self.assertEqual(urllib.parse.unquote(headers["content-disposition"].split("filename*=UTF-8''")[1]), run["names"][0])
            return {run["names"][0]: content}, run
        self.assertEqual(headers["content-type"], "application/zip")
        with zipfile.ZipFile(io.BytesIO(content)) as packed:
            return dict((name, packed.read(name)) for name in packed.namelist()), run

    def one(self, name, settings):
        files, run = self.exported([name], settings)
        (only,) = files.values()
        return only, run

    def font(self):
        status, answer = self.call("/export/fonts")
        self.assertEqual(status, 200)
        self.assertIn("Bangers", answer["fonts"])
        return "Bangers"

    # ------------------------------------------------------------ formats

    def test_png_words_kept_or_taken_off(self):
        data, run = self.one("odd", {"words": True})
        self.assertEqual(run["names"], ["7.png"])
        image = Image.open(io.BytesIO(data))
        self.assertEqual(image.info["parameters"], WORDS)
        self.assertTrue(np.array_equal(np.asarray(image.convert("RGB")), BASE["arrays"]["odd"]))
        self.assertEqual(file_read.read(data)["raw"], WORDS)
        data, _ = self.one("odd", {"words": False})
        self.assertNotIn("parameters", Image.open(io.BytesIO(data)).info)
        self.assertEqual(file_read.read(data)["format"], "none")
        # Alpha is kept in a PNG.
        data, _ = self.one("alpha", {"words": False})
        self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(data))), BASE["arrays"]["alpha"]))

    def test_jpeg_with_exif_as_a1111_writes_it(self):
        data, run = self.one("odd", {"words": True, "format": "jpeg", "quality": 95})
        self.assertEqual(run["names"], ["7.jpg"])
        image = Image.open(io.BytesIO(data))
        self.assertEqual(image.format, "JPEG")
        comment = image.getexif().get_ifd(0x8769)[0x9286]
        self.assertEqual(comment, b"UNICODE\x00" + WORDS.encode("utf-16-be"))
        found = file_read.read(data)
        self.assertEqual((found["raw"], found["exif"]), (WORDS, "UNICODE big-endian"))
        self.assertLess(np.abs(np.asarray(image.convert("RGB")).astype(int) - BASE["arrays"]["odd"]).mean(), 3)
        smaller, _ = self.one("odd", {"words": True, "format": "jpeg", "quality": 60})
        self.assertLess(len(smaller), len(data))
        data, _ = self.one("odd", {"words": False, "format": "jpeg"})
        self.assertNotIn("exif", Image.open(io.BytesIO(data)).info)
        # Alpha goes on white.
        data, _ = self.one("alpha", {"words": False, "format": "jpeg", "quality": 100})
        clear = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))[:, 100:]
        self.assertGreater(clear.min(), 245)

    def test_a_jpeg_of_high_quality_keeps_its_colours_whole(self):
        """[COLOUR-008] Thin coloured lines went grey at quality 100 too: colours were kept at half the size."""
        for quality, whole in ((100, True), (95, True), (94, False), (92, False), (60, False)):
            with self.subTest(quality):
                data, _ = self.one("odd", {"words": False, "format": "jpeg", "quality": quality})
                self.assertEqual(JpegImagePlugin.get_sampling(Image.open(io.BytesIO(data))), 0 if whole else 2)

    def test_webp_lossless_and_lossy(self):
        data, run = self.one("alpha", {"words": True, "format": "webp", "lossless": True})
        self.assertEqual(run["names"], ["3.webp"])
        image = Image.open(io.BytesIO(data))
        self.assertEqual((image.format, image.mode), ("WEBP", "RGBA"))
        self.assertTrue(np.array_equal(np.asarray(image), BASE["arrays"]["alpha"]))
        self.assertEqual(image.getexif().get_ifd(0x8769)[0x9286], b"UNICODE\x00" + WORDS.encode("utf-16-be"))
        self.assertEqual(file_read.read(data)["raw"], WORDS)
        data, _ = self.one("odd", {"words": True, "format": "webp", "lossless": True})
        self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(data)).convert("RGB")), BASE["arrays"]["odd"]))
        lossy, _ = self.one("odd", {"words": False, "format": "webp", "quality": 80})
        image = Image.open(io.BytesIO(lossy))
        self.assertNotIn("exif", image.info)
        self.assertLess(np.abs(np.asarray(image.convert("RGB")).astype(int) - BASE["arrays"]["odd"]).mean(), 4)
        better, _ = self.one("odd", {"words": False, "format": "webp", "quality": 100})
        self.assertLess(len(lossy), len(better))

    def test_sizes_only_smaller(self):
        data, _ = self.one("big", {"words": False, "long_side": 600})
        image = Image.open(io.BytesIO(data))
        self.assertEqual(image.size, (600, 400))
        expected = Image.fromarray(BASE["arrays"]["big"]).resize((600, 400), Image.LANCZOS)
        self.assertLessEqual(np.abs(np.asarray(image).astype(int) - np.asarray(expected).astype(int)).max(), 1)
        data, _ = self.one("tall", {"words": False, "long_side": 512})
        self.assertEqual(Image.open(io.BytesIO(data)).size, (199, 301))
        data, _ = self.one("alpha", {"words": False, "long_side": 8192})
        self.assertEqual(Image.open(io.BytesIO(data)).size, (160, 120))

    # ------------------------------------------------------------ watermarks

    def test_text_in_each_place(self):
        font = self.font()
        before = BASE["arrays"]["grey"]
        for name in ("grey",):
            w, h = before.shape[1], before.shape[0]
            for size in (3, 8, 15):
                for index, place in enumerate(PLACES):
                    mark = {"kind": "text", "text": "Nyx", "font": font, "colour": "#ff2020", "edge": "outline", "place": place, "margin": 5, "size": size, "opacity": 100}
                    data, _ = self.one(name, {"words": False, "mark": mark})
                    box = changed_box(before, np.asarray(Image.open(io.BytesIO(data)).convert("RGB")))
                    self.assertIsNotNone(box, (size, place))
                    x0, y0, x1, y1 = box
                    margin = round(min(w, h) * 0.05)
                    col, row = index % 3, index // 3
                    centre = ((x0 + x1) / 2.0, (y0 + y1) / 2.0)
                    self.assertGreaterEqual(min(x0, y0), margin - 1, (size, place, box))
                    self.assertLessEqual(x1, w - margin + 1, (size, place, box))
                    self.assertLessEqual(y1, h - margin + 1, (size, place, box))
                    self.assertEqual(int(centre[0] * 3 // w), col, (size, place, box))
                    self.assertEqual(int(centre[1] * 3 // h), row, (size, place, box))
                    # Taller as asked: the font's height is the share of the short side.
                    self.assertLessEqual(y1 - y0, min(w, h) * size / 100.0 + 4, (size, place, box))
                    self.assertGreater(y1 - y0, min(w, h) * size / 100.0 * 0.4, (size, place, box))

    def test_odd_sizes_opacity_and_too_wide(self):
        font = self.font()
        mark = {"kind": "text", "text": "NyxDiffusion", "font": font, "colour": "#202020", "edge": "shadow", "place": "bottom-right", "margin": 2, "size": 10, "opacity": 0}
        data, _ = self.one("odd", {"words": False, "mark": mark})
        self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(data)).convert("RGB")), BASE["arrays"]["odd"]))
        full = np.asarray(Image.open(io.BytesIO(self.one("odd", {"words": False, "mark": dict(mark, opacity=100)})[0])).convert("RGB")).astype(int)
        half = np.asarray(Image.open(io.BytesIO(self.one("odd", {"words": False, "mark": dict(mark, opacity=50)})[0])).convert("RGB")).astype(int)
        orig = BASE["arrays"]["odd"].astype(int)
        self.assertGreater(np.abs(full - orig).sum(), np.abs(half - orig).sum() * 1.5)
        # Text far too wide for the picture is drawn smaller, inside the margins.
        long_text = dict(mark, text="W" * 80, size=40, opacity=100, place="centre")
        data, _ = self.one("tall", {"words": False, "mark": long_text})
        x0, y0, x1, y1 = changed_box(BASE["arrays"]["tall"], np.asarray(Image.open(io.BytesIO(data)).convert("RGB")))
        self.assertGreaterEqual(x0, 3)
        self.assertLessEqual(x1, 199 - 3)
        # Stamped after the picture is made smaller: the same share of the short side.
        data, _ = self.one("big", {"words": False, "long_side": 600, "mark": dict(mark, opacity=100, text="Nyx")})
        small = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))
        plain = np.asarray(Image.open(io.BytesIO(self.one("big", {"words": False, "long_side": 600})[0])).convert("RGB"))
        x0, y0, x1, y1 = changed_box(plain, small)
        self.assertLessEqual(y1 - y0, 400 * 0.1 + 6)

    def test_picture_mark_with_alpha(self):
        logo = np.zeros((40, 80, 4), np.uint8)
        logo[:, :40] = (0, 0, 255, 255)
        buffer = io.BytesIO()
        Image.fromarray(logo, "RGBA").save(buffer, "PNG")
        status, answer = self.call("/export/marks?name=My%20Logo!.png", buffer.getvalue())
        self.assertEqual((status, answer), (200, {"name": "My Logo", "marks": ["My Logo"]}))
        mark = {"kind": "picture", "picture": "My Logo", "place": "top-left", "margin": 0, "size": 20, "opacity": 100}
        data, _ = self.one("grey", {"words": False, "mark": mark})
        after = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))
        # 20 % of 240 high, twice as wide: its left half blue, its clear half leaves the grey
        # (but for Lanczos's ringing at the edge of the blue, a few pixels).
        x0, y0, x1, y1 = changed_box(BASE["arrays"]["grey"], after)
        self.assertEqual((x0, y0, y1), (0, 0, 48))
        self.assertTrue(48 <= x1 <= 52, x1)
        self.assertEqual(tuple(after[10, 10]), (0, 0, 255))
        self.assertEqual(tuple(after[10, 80]), (100, 100, 100))
        # On a picture with alpha, the mark makes clear pixels opaque where it lies.
        data, _ = self.one("alpha", {"words": False, "mark": dict(mark, place="top-right")})
        alpha = np.asarray(Image.open(io.BytesIO(data)))[..., 3]
        self.assertEqual(alpha[2, 120], 255)
        self.assertEqual(alpha[2, 150], 0)

    # ------------------------------------------------------------ names and places

    def test_names_zip_and_clashes(self):
        files, run = self.exported(["odd", "grey", "tall", "bare"], {"words": False, "names": "{seed}"})
        bare = BASE["ids"]["bare"]
        self.assertEqual(run["names"], ["7.png", "7-2.png", "8.png", bare + ".png"])
        self.assertEqual(sorted(files), sorted(run["names"]))
        self.assertEqual(Image.open(io.BytesIO(files["7-2.png"])).size, (360, 240))
        files, run = self.exported(["odd", "odd"], {"words": False, "names": "a/b:{n}?<{id}>"})
        self.assertEqual(run["names"], ["a_b_1__%s_.png" % BASE["ids"]["odd"], "a_b_2__%s_.png" % BASE["ids"]["odd"]])
        _, run = self.exported(["odd", "grey"], {"words": False, "names": "con"})
        self.assertEqual(run["names"], ["_con.png", "_con-2.png"])
        _, run = self.exported(["odd", "grey"], {"words": False, "names": "{date}"})
        self.assertRegex(run["names"][0], r"^\d{4}-\d\d-\d\d\.png$")

    def test_a_picture_opened_from_a_file_keeps_its_name(self):
        """[EXPORT-027] The name was lost at an export: {name} gives it, of the picture and of each of its versions. With no
        seed known of it the usual pattern says the name too, not the id."""
        files, run = self.exported(["opened", "version", "odd"], {"words": False, "names": "{name}"})
        self.assertEqual(run["names"], [u"Порт v1.2.png", u"Порт v1.2-2.png", "7.png"])
        _, run = self.exported(["opened"], {"words": False})
        self.assertEqual(run["names"], [u"Порт v1.2.png"])

    def test_a_folder_written_and_shown(self):
        target = os.path.join(self.root, "out")
        os.makedirs(target)
        open(os.path.join(target, "7.jpg"), "wb").write(b"mine")
        status, answer = self.start(["odd", "grey"], {"words": True, "format": "jpeg"}, "folder", target)
        self.assertEqual(status, 200, answer)
        run = self.finished(answer["run"]["id"])
        self.assertEqual((run["state"], run["names"], run["file"]), ("done", ["7-2.jpg", "7-3.jpg"], False))
        self.assertEqual(open(os.path.join(target, "7.jpg"), "rb").read(), b"mine")
        self.assertEqual(file_read.read(open(os.path.join(target, "7-3.jpg"), "rb").read())["raw"], WORDS)
        self.assertEqual(self.call("/export/run/%s/file" % run["id"], raw=True)[0], 404)
        self.assertEqual(self.call("/export/run/%s/show" % run["id"], {}), (200, {}))
        self.assertEqual(open(self.opened, encoding="utf-8").read().strip(), os.path.realpath(target))
        # No folder named: the library's exports of today, made.
        status, answer = self.start(["odd"], {"words": False}, "folder")
        run = self.finished(answer["run"]["id"])
        today = os.path.join(self.data, "exports", time.strftime("%Y-%m-%d"))
        self.assertEqual(os.listdir(today), ["7.png"])
        self.assertEqual(os.path.normcase(run["folder"]), os.path.normcase(os.path.realpath(today)) if run["folder"].startswith("\\\\") else os.path.normcase(today))
        # A download has no folder to show.
        _, download = self.exported(["odd"], {"words": False})
        self.assertEqual(self.call("/export/run/%s/show" % download["id"], {})[0], 404)
        self.assertEqual(self.start(["odd"], {"words": False}, "folder", "relative/path"), (400, {"error": "Give the folder's full path."}))
        blocked = os.path.join(self.root, "a-file")
        open(blocked, "wb").write(b"x")
        self.assertEqual(self.start(["odd"], {"words": False}, "folder", blocked), (400, {"error": "That folder cannot be written."}))

    def test_cancelled(self):
        status, answer = self.start(["huge"] * 200, {"words": False, "format": "webp", "lossless": True})
        self.assertEqual(status, 200, answer)
        run_id = answer["run"]["id"]
        self.assertEqual(self.call("/export/run/%s/cancel" % run_id, {}), (200, {}))
        run = self.finished(run_id)
        self.assertEqual(run["state"], "cancelled")
        self.assertLess(run["done"], 200)
        self.assertEqual(self.call("/export/run/%s/file" % run_id, raw=True)[0], 404)
        self.assertEqual(self.call("/export/run/%s/cancel" % run_id, {})[0], 404)
        self.assertEqual(os.listdir(os.path.join(self.data, "tmp", "exports")), [])

    # ------------------------------------------------------------ marks, preview, refusals

    def test_marks_kept_and_let_go(self):
        self.assertEqual(self.call("/export/marks"), (200, {"marks": []}))
        self.assertEqual(self.call("/export/marks?name=x.png", b"not a picture"), (400, {"error": "That is not a picture."}))
        buffer = io.BytesIO()
        Image.new("RGB", (10, 10), "red").save(buffer, "JPEG")
        for expected in ("logo", "logo-2"):
            self.assertEqual(self.call("/export/marks?name=..%2Flogo.jpg", buffer.getvalue())[1]["name"], expected)
        self.assertEqual(Image.open(os.path.join(self.data, "marks", "logo.png")).format, "PNG")
        self.assertEqual(self.call("/export/marks?name=", buffer.getvalue())[1]["name"], "mark")
        self.assertEqual(self.call("/export/marks/delete", {"name": "logo"}), (200, {"marks": ["logo-2", "mark"]}))
        for name in ("logo", "../server", ""):
            self.assertEqual(self.call("/export/marks/delete", {"name": name}), (400, {"error": "That watermark picture is not kept here."}))
        wide = io.BytesIO()
        Image.new("RGB", (4097, 4), "red").save(wide, "PNG")
        self.assertEqual(self.call("/export/marks?name=w", wide.getvalue()), (400, {"error": "A watermark picture is at most 4096 pixels a side."}))

    def test_preview(self):
        mark = {"kind": "text", "text": "Nyx", "font": self.font(), "place": "centre", "size": 20, "opacity": 100}
        status, (content, headers) = self.call("/export/preview", {"id": BASE["ids"]["big"], "settings": {"words": False, "long_side": 1000, "mark": mark}}, raw=True)
        self.assertEqual(status, 200)
        self.assertEqual(headers["x-nyxd-size"], "1000x667")
        image = Image.open(io.BytesIO(content))
        self.assertEqual(image.size, (768, 512))
        plain = Image.fromarray(BASE["arrays"]["big"]).resize((768, 512))
        self.assertIsNotNone(changed_box(np.asarray(plain), np.asarray(image.convert("RGB"))))
        status, (content, headers) = self.call("/export/preview", {"id": BASE["ids"]["alpha"], "settings": {"words": False}}, raw=True)
        self.assertEqual((status, headers["x-nyxd-size"]), (200, "160x120"))
        self.assertEqual(Image.open(io.BytesIO(content)).mode, "RGB")
        self.assertEqual(self.call("/export/preview", {"id": "0" * 32, "settings": {"words": False}}), (404, {"error": "That picture is not in the library."}))
        self.assertEqual(self.call("/export/preview", {"id": BASE["ids"]["big"], "settings": {}}), (400, {"error": "Say whether the generation settings go with the pictures."}))

    def test_an_answer_waits_for_the_body(self):
        """[SHELL-023] A request with nothing to say in its body is answered once the body has come:
        answered before, Windows breaks the connection and the answer is lost."""
        for path in ("/export/run/nope/cancel", "/export/run/nope/show", "/tags/refresh/cancel", "/cards/picture/undo"):
            with self.subTest(path), socket.create_connection(("127.0.0.1", self.port), timeout=10) as line:
                line.sendall(("POST /nyxdiffusion%s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nConnection: close\r\nContent-Length: 2\r\n\r\n" % (path, self.port)).encode())
                line.settimeout(0.3)
                with self.assertRaises(socket.timeout):
                    line.recv(1)
                line.settimeout(10)
                line.sendall(b"{}")
                self.assertIn(b"HTTP/1.1 ", line.recv(200))

    def test_refusals(self):
        said = lambda body: self.call("/export/start", body)  # noqa: E731
        odd = BASE["ids"]["odd"]
        for ids in ([], None, "x", [odd, 3], [odd] * 2001):
            self.assertEqual(said({"ids": ids, "settings": {"words": False}, "to": "download"}), (400, {"error": "Export 1 to 2000 pictures."}), str(ids)[:40])
        self.assertEqual(said({"ids": [odd], "settings": {"words": False}, "to": "mail"}), (400, {"error": "Download the export or save it to a folder."}))
        self.assertEqual(said({"ids": ["0" * 32], "settings": {"words": False}, "to": "download"}), (404, {"error": "That picture is not in the library."}))
        # [EXPORT-001] One that is gone by then is counted, and the others are exported.
        status, answer = said({"ids": [odd, "0" * 32, BASE["ids"]["tall"]], "settings": {"words": False}, "to": "download"})
        self.assertEqual((status, answer["run"]["total"]), (200, 3))
        ended = self.finished(answer["run"]["id"])
        self.assertEqual((ended["state"], ended["unread"], ended["names"]), ("done", 1, ["7.png", "8.png"]))
        status, (content, _) = self.call("/export/run/%s/file" % ended["id"], raw=True)
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(content)) as packed:
            self.assertIsNone(packed.testzip())
            self.assertEqual(packed.namelist(), ["7.png", "8.png"])
            for name, kept in (("7.png", "odd"), ("8.png", "tall")):
                self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(packed.read(name)))), BASE["arrays"][kept]), name)
        for settings, error in (
            (None, "Export settings must be an object."), ({}, "Say whether the generation settings go with the pictures."),
            ({"words": False, "format": "tiff"}, "Export as PNG, JPEG or WebP."), ({"words": False, "quality": 101}, "Quality is a whole number from 60 to 100."),
            ({"words": False, "long_side": 100}, "The long side is a whole number from 512 to 8192, or the original size."),
            ({"words": False, "mark": {"kind": "text", "text": "x", "font": "No Such Font"}}, "That font is not on this computer."),
            ({"words": False, "mark": {"kind": "picture", "picture": "gone"}}, "That watermark picture is not kept here."),
            ({"words": False, "mark": {"kind": "text", "text": "", "font": "Bangers"}}, "The watermark's text is 1 to 200 characters on one line."),
            ({"words": False, "names": "x" * 121}, "A file name pattern is 1 to 120 characters."),
        ):
            self.assertEqual(said({"ids": [odd], "settings": settings, "to": "download"}), (400, {"error": error}), settings)
        # At the edges: 2000 pictures and a text of 200 characters are taken, one more is not.
        status, answer = said({"ids": [odd] * 2000, "settings": {"words": False}, "to": "download"})
        self.assertEqual((status, answer["run"]["total"]), (200, 2000))
        self.assertEqual(self.call("/export/run/%s/cancel" % answer["run"]["id"], {}), (200, {}))
        self.assertEqual(self.finished(answer["run"]["id"])["state"], "cancelled")
        text = {"kind": "text", "font": "Bangers", "size": 2}
        self.assertEqual(said({"ids": [odd], "settings": {"words": False, "mark": dict(text, text="x" * 201)}, "to": "download"}),
                         (400, {"error": "The watermark's text is 1 to 200 characters on one line."}))
        status, (_, headers) = self.call("/export/preview", {"id": odd, "settings": {"words": False, "mark": dict(text, text="x" * 200)}}, raw=True)
        self.assertEqual((status, headers["x-nyxd-size"]), (200, "301x199"))
        self.assertEqual(self.call("/export/run/nope"), (404, {"error": "That export is not known."}))
        self.assertEqual(self.call("/export/run/nope/cancel", {}), (404, {"error": "That export is not running."}))
        self.assertEqual(self.call("/export/run/nope/file", raw=True)[0], 404)


if __name__ == "__main__":
    unittest.main()
