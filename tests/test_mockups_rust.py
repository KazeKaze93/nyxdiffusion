"""Mock-ups on the app's server (app/server, mockups.rs and addon_store::read_template) against
the engine's own (mockups.py, Works.answer_mockups, mockup_thumb, answer_mockup).

A library of pictures of every shape (wide, tall, a single pixel, a line one pixel thin) and an
add-on rich in odd templates (skewed, dark, without light, masked by a smaller or a grey or a
16-bit picture, concave, too small, corners outside or the wrong way round, NaN in the file,
broken or missing pictures, names of every kind) is copied, and the same questions go to the
engine on one copy and to nyxd-serve on the other: the same list, thumbnails the same to the
byte, placings the same to the pixel. The app's own four templates are shipped as PNGs drawn by
mockups.OWN (app/server/assets/mockups): they must still be what OWN draws.
"""
import hashlib
import io
import json
import os
import re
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

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, PACK, REPO, free_port, setUpModule as build_server  # noqa: E402
from test_host_facts import Host  # noqa: E402

from nyxdiffusion import mockups, web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

ASSETS = os.path.join(REPO, "app", "server", "assets", "mockups")
# Templates whose place the server bends (the engine lays them flat): not compared to the pixel.
BENT = ("mug", "mock-pack/bent", "mock-pack/folds")
BASE = {}


def picture(width, height, rng, channels=3):
    yy, xx = np.mgrid[0:height, 0:width]
    planes = [(xx * 255 // max(1, width - 1)), (yy * 255 // max(1, height - 1)), ((xx * 3 + yy * 5) % 256)]
    if channels == 4:
        planes.append(np.full((height, width), 200))
    base = np.dstack(planes).astype(np.int32)
    return Image.fromarray(np.clip(base + rng.integers(-40, 40, (height, width, channels)), 0, 255).astype(np.uint8),
                           "RGB" if channels == 3 else "RGBA")


PICTURES = {"wide": (640, 300), "tall": (300, 700), "square": (256, 256), "tiny": (3, 2), "thin": (1, 400), "line": (400, 1),
            "one": (1, 1), "huge": (2600, 1100)}


def template(folder, stem, image, ending, given, raw=None):
    image.save(os.path.join(folder, stem + "." + ending), {"png": "PNG", "jpg": "JPEG", "jpeg": "JPEG", "webp": "WEBP", "PNG": "PNG"}[ending],
               **({"quality": 90} if ending in ("jpg", "jpeg") else {}))
    with io.open(os.path.join(folder, stem + ".json"), "wb") as handle:
        handle.write(raw if raw is not None else json.dumps(given, ensure_ascii=False).encode("utf-8"))


SQUARE = [[0, 0], [300, 0], [300, 300], [0, 300]]


def build_addons(root, rng):
    folder = os.path.join(root, "addons", "mock-pack", "mockups")
    os.makedirs(folder)
    with io.open(os.path.join(root, "addons", "mock-pack", "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
        json.dump({"id": "mock-pack", "api": 1, "name": "Mock pack"}, handle)
    off = os.path.join(root, "addons", "off-pack", "mockups")
    os.makedirs(off)
    with io.open(os.path.join(root, "addons", "off-pack", "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
        json.dump({"id": "off-pack", "api": 1, "name": "Off"}, handle)
    with io.open(os.path.join(root, "addons.json"), "w", encoding="utf-8") as handle:
        json.dump({"version": 1, "on": ["mock-pack"]}, handle)
    t = lambda *args, **more: template(folder, *args, **more)  # noqa: E731
    t("skew", picture(900, 700, rng), "png", {"name": "  Skewed sign  ", "corners": [[120.3, 80.7], [811.9, 140.2], [760.5, 655.5], [90.1, 600.4]], "light": 0.5})
    t("dark", picture(500, 400, rng).point(lambda v: v // 3), "jpg", {"corners": [[10, 10], [490, 10], [490, 390], [10, 390]], "light": 1})
    t("nolight", picture(400, 600, rng), "webp", {"corners": [[50, 50], [350, 80], [330, 560], [60, 520]], "light": 0})
    small = Image.new("L", (300, 200), 0)
    small.paste(255, (40, 30, 260, 170))
    small.save(os.path.join(folder, "mask-small.png"))
    t("masked", picture(600, 400, rng), "png", {"name": "Masked", "corners": [[100, 50], [500, 60], [520, 350], [80, 340]], "light": 0.25, "mask": "mask-small.png"})
    picture(700, 500, rng, 4).save(os.path.join(folder, "mask-rgba.png"))
    t("maskrgba", picture(700, 500, rng), "png", {"corners": [[0, 0], [700, 0], [700, 500], [0, 500]], "light": 0.75, "mask": "mask-rgba.png"})
    picture(320, 240, rng).convert("P", palette=Image.ADAPTIVE, colors=16).save(os.path.join(folder, "mask-palette.png"))
    t("maskpalette", picture(640, 480, rng), "png", {"corners": [[20, 20], [620, 30], [610, 460], [30, 450]], "mask": "mask-palette.png"})
    Image.new("L", (640, 480), 255).save(os.path.join(folder, "mask-white.jpeg"), "JPEG")
    t("maskjpeg", picture(640, 480, rng), "jpeg", {"corners": [[20, 20], [620, 30], [610, 460], [30, 450]], "mask": "mask-white.jpeg"})
    # A 16-bit grey mask, values past 255 on the left half (Pillow's convert("L") clips them).
    sixteen = np.zeros((300, 400), np.uint16)
    sixteen[:, :200] = 40000
    sixteen[:, 200:] = 180
    Image.fromarray(sixteen).save(os.path.join(folder, "mask-16.png"))
    t("mask16", picture(400, 300, rng), "png", {"corners": [[10, 10], [390, 10], [390, 290], [10, 290]], "mask": "mask-16.png"})
    t("thinplace", picture(600, 600, rng), "png", {"corners": [[10, 10], [590, 10], [590, 120], [10, 120]]})
    t("tallplace", picture(600, 600, rng), "png", {"corners": [[250, 5], [340, 5], [340, 595], [250, 595]], "light": 0.9})
    t("concave", picture(600, 600, rng), "png", {"corners": [[100, 100], [500, 100], [300, 300], [100, 500]], "light": 1.0})
    t("edges", picture(300, 300, rng), "png", {"corners": SQUARE, "light": 0.0001})
    t("greypicture", picture(400, 300, rng).convert("L"), "png", {"corners": [[10, 10], [390, 10], [390, 290], [10, 290]]})
    t("rgbapicture", picture(400, 300, rng, 4), "png", {"corners": [[10, 10], [390, 10], [390, 290], [10, 290]]})
    t("palettepicture", picture(400, 300, rng).convert("P", palette=Image.ADAPTIVE, colors=64), "png", {"corners": [[10, 10], [390, 10], [390, 290], [10, 290]]})
    t("Upper", picture(300, 300, rng), "png", {"corners": SQUARE, "name": 7})
    t("blankname", picture(300, 300, rng), "png", {"corners": SQUARE, "name": u" \u3000\t "})
    t("longname", picture(300, 300, rng), "png", {"corners": SQUARE, "name": u"\u0436" * 79 + u"\U0001F600" + "tail"})
    t("unicode", picture(300, 300, rng), "png", {"corners": SQUARE, "name": u"\u3000\u00c9tag\u00e8re \u2014 caf\u00e9\u00a0"})
    # Bent places and folds: read the same, laid by the server alone (BentTest).
    t("bent", picture(600, 500, rng), "png", {"name": "Bent", "corners": [[100, 60], [500, 60], [500, 440], [100, 440]], "curve": 100, "bow": 0.05})
    folds = Image.new("L", (600, 500), 128)
    folds.paste(230, (300, 0, 600, 500))
    folds.save(os.path.join(folder, "folds-map.png"))
    t("folds", picture(600, 500, rng), "png", {"corners": [[100, 60], [500, 60], [500, 440], [100, 440]], "displace": "folds-map.png", "depth": 20})
    t("curve-null", picture(300, 300, rng), "png", {"corners": SQUARE, "curve": None, "bow": None, "displace": None, "depth": None})
    t("curve-high", picture(300, 300, rng), "png", {"corners": SQUARE, "curve": 181})
    t("curve-bool", picture(300, 300, rng), "png", {"corners": SQUARE, "curve": True})
    t("bow-text", picture(300, 300, rng), "png", {"corners": SQUARE, "bow": "0.1"})
    t("bow-high", picture(300, 300, rng), "png", {"corners": SQUARE, "bow": 0.31})
    t("displace-missing", picture(300, 300, rng), "png", {"corners": SQUARE, "displace": "none.png"})
    t("displace-up", picture(300, 300, rng), "png", {"corners": SQUARE, "displace": "../folds-map.png"})
    t("depth-zero", picture(300, 300, rng), "png", {"corners": SQUARE, "displace": "folds-map.png", "depth": 0})
    t("depth-high", picture(300, 300, rng), "png", {"corners": SQUARE, "depth": 65})
    t("bom", picture(300, 300, rng), "png", None, raw=b"\xef\xbb\xbf" + json.dumps({"corners": SQUARE, "name": "With BOM"}).encode())
    # Not templates: each is left out of the list and cannot be used.
    t("bad-corners", picture(300, 300, rng), "png", {"corners": [[1, 1], [2, 2]]})
    t("three-numbers", picture(300, 300, rng), "png", {"corners": [[0, 0, 0], [300, 0], [300, 300], [0, 300]]})
    t("bool-corner", picture(300, 300, rng), "png", {"corners": [[False, 0], [300, 0], [300, 300], [0, 300]]})
    t("text-corner", picture(300, 300, rng), "png", {"corners": [["0", 0], [300, 0], [300, 300], [0, 300]]})
    t("outside", picture(300, 300, rng), "png", {"corners": [[0, 0], [400, 0], [300, 300], [0, 300]]})
    t("negative", picture(300, 300, rng), "png", {"corners": [[-1, 0], [300, 0], [300, 300], [0, 300]]})
    t("backwards", picture(300, 300, rng), "png", {"corners": [[0, 0], [0, 300], [300, 300], [300, 0]]})
    t("too-small", picture(300, 300, rng), "png", {"corners": [[0, 0], [63, 0], [63, 63], [0, 63]]})
    t("nan", picture(300, 300, rng), "png", None, raw=b'{"corners": [[NaN, 0], [300, 0], [300, 300], [0, 300]]}')
    t("light-high", picture(300, 300, rng), "png", {"corners": SQUARE, "light": 1.5})
    t("light-low", picture(300, 300, rng), "png", {"corners": SQUARE, "light": -0.1})
    t("light-bool", picture(300, 300, rng), "png", {"corners": SQUARE, "light": True})
    t("light-text", picture(300, 300, rng), "png", {"corners": SQUARE, "light": "0.5"})
    t("mask-up", picture(300, 300, rng), "png", {"corners": SQUARE, "mask": "../mask.png"})
    t("mask-sub", picture(300, 300, rng), "png", {"corners": SQUARE, "mask": "sub\\mask-small.png"})
    t("mask-missing", picture(300, 300, rng), "png", {"corners": SQUARE, "mask": "none.png"})
    t("mask-kind", picture(300, 300, rng), "png", {"corners": SQUARE, "mask": "mask-small.gif"})
    t("mask-number", picture(300, 300, rng), "png", {"corners": SQUARE, "mask": 5})
    t("list", picture(300, 300, rng), "png", [1, 2])
    t("large-file", picture(300, 300, rng), "png", {"corners": SQUARE, "pad": "x" * (64 * 1024)})
    t("too-wide", Image.new("RGB", (4097, 2), (9, 9, 9)), "png", {"corners": SQUARE})
    Image.new("L", (300, 200)).save(os.path.join(folder, "mask-small.gif"))
    with io.open(os.path.join(folder, "nopicture.json"), "w", encoding="utf-8") as handle:
        json.dump({"corners": SQUARE}, handle)
    with io.open(os.path.join(folder, "broken.json"), "w", encoding="utf-8") as handle:
        handle.write(u"{nope")
    with io.open(os.path.join(folder, "junkpicture.png"), "wb") as handle:
        handle.write(b"\x89PNG not really")
    with io.open(os.path.join(folder, "junkpicture.json"), "w", encoding="utf-8") as handle:
        json.dump({"corners": SQUARE}, handle)
    with io.open(os.path.join(folder, "notes.txt"), "w", encoding="utf-8") as handle:
        handle.write(u"not a template")
    template(off, "hidden", picture(300, 300, rng), "png", {"corners": SQUARE})


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-mockups-base-")
    folder, styles = os.path.join(root, "library"), os.path.join(root, "styles")
    os.makedirs(styles)
    with io.open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
        handle.write(PACK)
    rng = np.random.default_rng(9)
    library = Library(folder)
    ids = {}
    for name, (width, height) in PICTURES.items():
        record = library.add(picture(width, height, rng), {"prompt": name}, "%032x" % (len(ids) + 1))
        library.mark(record["id"], {"picked": True})
        ids[name] = record["id"]
    record = library.add(picture(120, 90, rng, 4), {"prompt": "alpha"}, "%032x" % 30)
    ids["alpha"] = record["id"]
    ids["final"] = library.add(picture(500, 200, rng), {"prompt": "f"}, "%032x" % 1, parent=ids["wide"], kind="final")["id"]
    ids["gone"] = library.add(picture(50, 50, rng), {"prompt": "gone"}, "%032x" % 40)["id"]
    library.close()
    os.remove(os.path.join(folder, "images", ids["gone"] + ".png"))
    build_addons(folder, rng)
    BASE.update(root=root, folder=folder, styles=styles, ids=ids)


def tearDownModule():
    shutil.rmtree(BASE["root"], ignore_errors=True)


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-mockups-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        shutil.copytree(BASE["folder"], self.engine_folder)
        shutil.copytree(BASE["folder"], self.server_folder)
        self.process = None
        self.works = web.Works(Host(), self.engine_folder, BASE["styles"])
        self.port = free_port()
        # Mock-ups need no worker: a port nothing answers on.
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO, "--styles", BASE["styles"]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def ask(self, method, path, body=None, raw=None):
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode("utf-8"))
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=300) as answer:
                return answer.status, answer.headers.get("Content-Type"), answer.headers.get("Cache-Control"), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.headers.get("Content-Type"), error.headers.get("Cache-Control"), error.read()

    def same_list(self, label="list"):
        want = self.works.answer_mockups({})
        status, kind, cache, data = self.ask("GET", "/mockups")
        self.assertEqual((status, cache), (want[0], "no-store"))
        self.assertEqual(json.loads(data.decode("utf-8")), json.loads(json.dumps(want[1])), label)
        return want[1]["templates"]

    def same_thumb(self, template_id):
        want = self.works.mockup_thumb({"id": template_id})
        status, kind, cache, data = self.ask("GET", "/mockups/thumb?" + urllib.parse.urlencode({"id": template_id}))
        if want is None:
            self.assertEqual((status, json.loads(data.decode("utf-8"))), web.NOT_HERE, template_id)
        else:
            self.assertEqual((status, kind, cache), (200, "image/jpeg", "no-store"), template_id)
            self.assertEqual(data, want[1], "the thumbnail of %s byte for byte" % template_id)

    def same_mockup(self, label, body=None, raw=None, expected=None):
        want = self.works.answer_mockup(body) if expected is None else expected
        status, kind, cache, data = self.ask("POST", "/mockup", body, raw)
        self.assertEqual(cache, "no-store", label)
        if want[0] != 200 or status != 200:
            self.assertEqual((status, json.loads(data.decode("utf-8"))), (want[0], want[1]), label)
            return None
        self.assertEqual(kind, "image/png", label)
        with Image.open(io.BytesIO(want[1])) as engine_image, Image.open(io.BytesIO(data)) as server_image:
            self.assertEqual((server_image.mode, server_image.size), (engine_image.mode, engine_image.size), label)
            wp, gp = np.asarray(engine_image).astype(int), np.asarray(server_image).astype(int)
        difference = np.abs(wp - gp)
        self.assertEqual(int(difference.max()), 0, "%s: %d pixels differ" % (label, int((difference.max(axis=2) > 0).sum())))
        return gp


class OwnTemplatesTest(unittest.TestCase):
    def test_the_shipped_pictures_are_what_own_draws(self):
        """The server's own templates (include_bytes! of assets/mockups) equal mockups.OWN's
        drawings to the pixel, and their corners in mockups.rs equal OWN's."""
        with io.open(os.path.join(REPO, "app", "server", "src", "mockups.rs"), encoding="utf-8") as handle:
            source = handle.read()
        self.assertEqual(sorted(os.listdir(ASSETS)), sorted(key + ".png" for key, _, _ in mockups.OWN))
        for key, name, draw in mockups.OWN:
            with self.subTest(key):
                drawn, corners = draw()
                with Image.open(os.path.join(ASSETS, key + ".png")) as shipped:
                    self.assertEqual(shipped.mode, "RGB")
                    self.assertEqual(shipped.size, drawn.size)
                    self.assertEqual(shipped.size, (1600, 1200))
                    self.assertTrue((np.asarray(shipped) == np.asarray(drawn.convert("RGB"))).all(), key)
                line = re.search(r'\("%s", "([^"]*)", include_bytes!\("\.\./assets/mockups/%s\.png"\), \[([^\]]*)\]\)' % (key, key), source)
                self.assertIsNotNone(line, key)
                self.assertEqual(line.group(1), name)
                numbers = [float(one) for one in re.findall(r"-?\d+(?:\.\d+)?", line.group(2))]
                self.assertEqual(numbers, [value for point in corners for value in point])
        # In the order offered.
        self.assertEqual(re.findall(r'\("(\w+)", "[^"]*", include_bytes!', source), [key for key, _, _ in mockups.OWN])


class MockupTest(Both):
    def test_list_and_thumbnails(self):
        listed = self.same_list()
        ids = [one["id"] for one in listed]
        self.assertEqual(ids[:5], ["poster", "framed", "phone", "book", "mug"])
        for wanted in ("mock-pack/skew", "mock-pack/Upper", "mock-pack/bom", "mock-pack/longname", "mock-pack/greypicture", "mock-pack/bent",
                       "mock-pack/folds", "mock-pack/curve-null"):
            self.assertIn(wanted, ids)
        for refused in ("mock-pack/bad-corners", "mock-pack/nan", "mock-pack/backwards", "mock-pack/large-file", "mock-pack/too-wide",
                        "mock-pack/junkpicture", "mock-pack/nopicture", "mock-pack/broken", "mock-pack/list", "off-pack/hidden",
                        "mock-pack/curve-high", "mock-pack/curve-bool", "mock-pack/bow-text", "mock-pack/bow-high", "mock-pack/displace-missing",
                        "mock-pack/displace-up", "mock-pack/depth-zero", "mock-pack/depth-high"):
            self.assertNotIn(refused, ids)
        names = dict((one["id"], one["name"]) for one in listed)
        self.assertEqual(names["mock-pack/Upper"], "Upper")
        self.assertEqual(names["mock-pack/blankname"], "blankname")
        self.assertEqual(names["mock-pack/skew"], "Skewed sign")
        self.assertEqual(len(names["mock-pack/longname"]), 80)
        others = ["nope", "", "mock-pack", "mock-pack/", "/skew", "mock-pack/broken", "mock-pack/nan", "off-pack/hidden", "MOCK-PACK/skew",
                  "mock-pack/SKEW", "mock-pack/../mock-pack/skew", "mock-pack/sub/skew", "mock-pack\\skew", "mock-pack/skew.json", "poster/x",
                  "Poster", " poster", "mock-pack/mask-small", "mock-pack/too-small"]
        for template_id in ids + others:
            with self.subTest(template_id):
                self.same_thumb(template_id)
        # No id at all in the query.
        status, _, _, data = self.ask("GET", "/mockups/thumb")
        self.assertEqual((status, json.loads(data.decode("utf-8"))), web.NOT_HERE)
        self.assertIsNone(self.works.mockup_thumb({}))

    def test_placings(self):
        ids = BASE["ids"]
        listed = [one["id"] for one in self.same_list()]
        cases = [(picture, template_id) for template_id in ("poster", "framed", "phone", "book") for picture in ("wide", "tall")]
        cases += [(picture, template_id) for template_id in listed[5:] if template_id not in BENT for picture in ("wide", "square")]
        cases += [("tiny", "poster"), ("one", "framed"), ("thin", "mock-pack/skew"), ("thin", "poster"), ("thin", "mock-pack/thinplace"),
                  ("line", "mock-pack/tallplace"), ("line", "phone"), ("one", "mock-pack/concave"), ("huge", "book"),
                  ("tiny", "mock-pack/edges")]
        for name, template_id in cases:
            with self.subTest((name, template_id)):
                self.same_mockup("%s on %s" % (name, template_id), {"id": ids[name], "template": template_id})
        # [EDIT-003] A picture with a clear background: the server lets the template show through it,
        # which the plain placing does not.
        status, _, _, data = self.ask("POST", "/mockup", {"id": ids["alpha"], "template": "mock-pack/masked"})
        self.assertEqual(status, 200)
        self.assertNotEqual(hashlib.sha1(data).hexdigest(), hashlib.sha1(self.works.answer_mockup({"id": ids["alpha"], "template": "mock-pack/masked"})[1]).hexdigest())
        # The newest version of a picture is placed: the finished one of "wide".
        newest = self.same_mockup("newest", {"id": ids["wide"], "template": "framed"})
        self.assertIsNotNone(newest)

    def test_bent_places_on_the_server(self):
        """The mug, a bent place and a map of folds: the server's picture is the template with
        the picture on its place, bent (not what the flat placing gives), and nothing past it."""
        ids = BASE["ids"]
        for template_id, flat_id in (("mug", None), ("mock-pack/bent", None), ("mock-pack/folds", None)):
            with self.subTest(template_id):
                status, kind, _, data = self.ask("POST", "/mockup", {"id": ids["wide"], "template": template_id})
                self.assertEqual((status, kind), (200, "image/png"))
                flat = self.works.answer_mockup({"id": ids["wide"], "template": template_id})
                self.assertEqual(flat[0], 200)
                with Image.open(io.BytesIO(data)) as bent, Image.open(io.BytesIO(flat[1])) as laid:
                    self.assertEqual(bent.size, laid.size)
                    difference = np.abs(np.asarray(bent).astype(int) - np.asarray(laid).astype(int)).max(axis=2)
                self.assertGreater(int((difference > 30).sum()), 1000, template_id)
        # Bent and folded: away from the place, the template is as it was.
        status, _, _, data = self.ask("POST", "/mockup", {"id": ids["wide"], "template": "mock-pack/bent"})
        with Image.open(io.BytesIO(data)) as bent:
            with Image.open(os.path.join(self.server_folder, "addons", "mock-pack", "mockups", "bent.png")) as base:
                self.assertEqual(bent.getpixel((20, 20)), base.convert("RGB").getpixel((20, 20)))
                self.assertEqual(bent.getpixel((580, 480)), base.convert("RGB").getpixel((580, 480)))

    def test_refusals(self):
        ids = BASE["ids"]
        cases = [
            ("unknown template", {"id": ids["wide"], "template": "nope"}), ("no template", {"id": ids["wide"]}),
            ("template not text", {"id": ids["wide"], "template": ["poster"]}), ("template of an add-on off", {"id": ids["wide"], "template": "off-pack/hidden"}),
            ("bad corners", {"id": ids["wide"], "template": "mock-pack/bad-corners"}), ("NaN corners", {"id": ids["wide"], "template": "mock-pack/nan"}),
            ("backwards", {"id": ids["wide"], "template": "mock-pack/backwards"}), ("broken", {"id": ids["wide"], "template": "mock-pack/broken"}),
            ("no picture beside", {"id": ids["wide"], "template": "mock-pack/nopicture"}), ("junk picture", {"id": ids["wide"], "template": "mock-pack/junkpicture"}),
            ("mask up", {"id": ids["wide"], "template": "mock-pack/mask-up"}), ("mask in a folder", {"id": ids["wide"], "template": "mock-pack/mask-sub"}),
            ("mask missing", {"id": ids["wide"], "template": "mock-pack/mask-missing"}), ("mask a gif", {"id": ids["wide"], "template": "mock-pack/mask-kind"}),
            ("light high", {"id": ids["wide"], "template": "mock-pack/light-high"}), ("light bool", {"id": ids["wide"], "template": "mock-pack/light-bool"}),
            ("path out", {"id": ids["wide"], "template": "mock-pack/../off-pack/mockups/hidden"}),
            ("gone picture", {"id": ids["gone"], "template": "poster"}), ("unknown picture", {"id": "nope", "template": "poster"}),
            ("a final's own id", {"id": ids["final"], "template": "poster"}), ("no id", {"template": "poster"}),
            ("id a number", {"id": 5, "template": "poster"}), ("id a list", {"id": [ids["wide"]], "template": "poster"}),
            ("both missing", {}),
        ]
        for label, body in cases:
            with self.subTest(label):
                self.same_mockup(label, body)
        # The engine's HTTP layer reads a body that is not an object as {}; so does the server.
        empty = self.works.answer_mockup({})
        self.assertEqual(empty, (404, {"error": "That picture is not in the library."}))
        for raw in (b"[1]", b"junk", b"", b"null", b'"poster"'):
            with self.subTest(raw):
                self.same_mockup(repr(raw), raw=raw, expected=empty)
        # Known accepted difference (troubles log, "JSON with NaN or Infinity"): the engine reads
        # NaN and would place the picture; serde refuses the body, which is then {}.
        nan = ('{"id": "%s", "template": "poster", "x": NaN}' % ids["wide"]).encode()
        self.assertEqual(self.works.answer_mockup(json.loads(nan))[0], 200)
        self.same_mockup("NaN", raw=nan, expected=empty)

    def test_addons_on_and_off(self):
        """Turning an add-on on or off changes the templates of both alike."""
        ids = BASE["ids"]
        for on in (["mock-pack", "off-pack"], ["off-pack"], [], ["mock-pack", "gone-pack"]):
            with self.subTest(on):
                for folder in (self.engine_folder, self.server_folder):
                    with io.open(os.path.join(folder, "addons.json"), "w", encoding="utf-8") as handle:
                        json.dump({"version": 1, "on": on}, handle)
                listed = [one["id"] for one in self.same_list(repr(on))]
                self.assertEqual("off-pack/hidden" in listed, "off-pack" in on)
                self.assertEqual("mock-pack/skew" in listed, "mock-pack" in on)
                for template_id in ("off-pack/hidden", "mock-pack/skew"):
                    self.same_thumb(template_id)
                    self.same_mockup(template_id, {"id": ids["square"], "template": template_id})
        # No addons.json at all: no add-on is on.
        for folder in (self.engine_folder, self.server_folder):
            os.remove(os.path.join(folder, "addons.json"))
        self.assertEqual([one["id"] for one in self.same_list("no addons.json")], ["poster", "framed", "phone", "book", "mug"])

    def test_a_template_changed_on_disk(self):
        """A template file written after the start is read anew by both."""
        ids = BASE["ids"]
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "addons", "mock-pack", "mockups", "skew.json"), "w", encoding="utf-8") as handle:
                json.dump({"name": "Changed", "corners": [[0, 0], [900, 0], [900, 700], [0, 700]], "light": 0.3}, handle)
            os.remove(os.path.join(folder, "addons", "mock-pack", "mockups", "dark.json"))
        listed = self.same_list("changed")
        self.assertIn({"id": "mock-pack/skew", "name": "Changed", "width": 900, "height": 700, "from": "mock-pack"}, listed)
        self.assertNotIn("mock-pack/dark", [one["id"] for one in listed])
        self.same_mockup("changed", {"id": ids["tall"], "template": "mock-pack/skew"})
        self.same_mockup("removed", {"id": ids["tall"], "template": "mock-pack/dark"})


if __name__ == "__main__":
    unittest.main()
