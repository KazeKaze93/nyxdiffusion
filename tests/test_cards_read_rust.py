"""The app's server reads the cards as the engine does (app/server/src/cards.rs,
card_pictures.rs, card_answers.rs, composing.rs): GET /cards, /cards/find, /cards/picture,
/cards/made-with and POST /cards/pictures/about, /cards/compose answer as the Works methods
that answered them. Both read one styles folder and one Style Grid folder (packs, imports,
thumbnails of every generation of its keys) and two copies of one data folder (card pictures
chosen, made, hidden or broken, favourites, a library of pictures made with cards).
"""
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_host_facts import Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401

from nyxdiffusion import card_pictures, comfy, web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402
from nyxdiffusion.tools.stylegrid.prompt_ops import dedup_prompt, drop_shared_tags  # noqa: E402
from nyxdiffusion.words import is_sentences  # noqa: E402

HEADER = u"\ufeffname,prompt,negative_prompt,description,category\r\n"
STYLES = {
    "pack.csv": HEADER + u'"STYLE_Ink_Wash","ink, {prompt}","blur, ink","An ink look","Looks"\r\n'
                         u'"light_soft_glow","glow, (soft:1.2)","","Glow at dusk",""\r\n'
                         u'"Тёмный_Лес","лес. Тёмный лес","","","Пейзаж"\r\n'
                         u'"mood-calm-sea","calm sea","storm","",""\r\n'
                         u'"Plain","plain","","",""\r\n'
                         u'"light_hard","hard light, BREAK, rim","glow","",""\r\n'
                         u'"Weighted","(glow:1.5), glow, (dim:0.8)","(glow:0.9)","",""\r\n',
    "other.csv": HEADER + u'"STYLE_Ink_Wash","another ink","","","Looks"\r\n"Plain","other plain","","",""\r\n',
    "big.csv": HEADER + u"".join(u'"Card_%03d","words %d","","%s",""\r\n' % (n, n, u"даль" if n % 7 == 0 else "") for n in range(260)),
    "empty.csv": u"",
    # Categories of one size: by name in lower case ("apple" before "Banana"), not as written.
    "ties.csv": HEADER + u'"B_One","b","","","Banana"\r\n"A_One","a","","","apple"\r\n"C_One","c","","","cherry"\r\n'
                         u'"C_Two","c","","","cherry"\r\n"D_One","d","","","Ärger"\r\n',
}
GRID = {
    "grid.csv": HEADER + u'"Grid_Card","grid","","",""\r\n"Grid_Two","two","","",""\r\n"Old_Key","old","","",""\r\n',
    "imports/imported.csv": HEADER + u'"Import_Card","imp","","",""\r\n',
}
KEEP = {"chosen": "2026-01-02T03:04:05", "made": "2026-02-03T04:05:06"}


def md5(text):
    return hashlib.md5(text.encode("utf-8")).hexdigest()


def get(port, path):
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion%s" % (port, path), timeout=30) as answer:
            return answer.status, answer.headers, answer.read()
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read()


def post(port, path, body):
    request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (port, path), data=body,
                                     headers={"Content-Type": "application/json", "Origin": "http://127.0.0.1:%d" % port}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=30) as answer:
            return answer.status, json.loads(answer.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read().decode("utf-8"))


class GridHost(Host):
    """The fake host with the ComfyUI host's Style Grid folder."""

    def style_files(self):
        return comfy.ComfyHost.style_files(None)

    def stylegrid(self):
        return comfy.ComfyHost.stylegrid(None)


class Folders(unittest.TestCase):
    """The folders both read, the engine's Works on one copy of the data folder and nyxd-serve on
    the other (no tests of its own: tests/test_cards_write_rust.py builds on it too)."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-cards-read-")
        self.styles = os.path.join(self.root, "styles")
        self.grid = os.path.join(self.root, "grid")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        for folder in (self.styles, os.path.join(self.grid, "imports"), os.path.join(self.grid, "samples"),
                       os.path.join(self.grid, "thumbnails"), self.engine_folder):
            os.makedirs(folder)
        for folder, files in ((self.styles, STYLES), (self.grid, GRID)):
            for name, text in files.items():
                with io.open(os.path.join(folder, name), "w", encoding="utf-8", newline="") as handle:
                    handle.write(text)
        self.patch = mock.patch.object(comfy, "STYLE_GRID", self.grid)
        self.patch.start()
        self.make_thumbnails()
        self.make_data(self.engine_folder)
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(GridHost(), self.engine_folder, self.styles)
        self.port = free_port()
        self.start()

    def start(self):
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO, "--styles", self.styles, "--style-grid", self.grid],
                                        env=dict(os.environ, NYXD_WORKER_KEY="k"), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=1).close()
                return
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def tearDown(self):
        self.process.kill()
        self.process.wait()
        self.patch.stop()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    # ------------------------------------------------------------ the folders

    def thumbnail(self, stem, ext=".webp", colour=(10, 20, 30)):
        path = os.path.join(self.grid, "thumbnails", stem + ext)
        if ext.lower() in (".webp", ".png", ".jpg", ".jpeg", ".gif"):
            Image.new("RGB", (6, 8), colour).save(path, {".webp": "WEBP", ".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".gif": "GIF"}[ext.lower()])
        else:
            with open(path, "wb") as handle:
                handle.write(b"x")

    def make_thumbnails(self):
        grid_path = os.path.abspath(os.path.join(self.grid, "grid.csv"))
        self.assertTrue(os.path.isfile(grid_path))
        # The newest key ("name::data/grid.csv"), the older relative one and the oldest (name).
        self.thumbnail(md5("Grid_Card::data/grid.csv"))
        self.thumbnail(md5("Grid_Two::grid.csv"), ".PNG")
        self.thumbnail(md5("Old_Key"), ".jpg")
        self.thumbnail(md5("Import_Card::imports/imported.csv"), ".gif")
        # A pack outside Style Grid's folder: by its file's name, then by the card's name.
        self.thumbnail(md5("light_soft_glow::pack.csv"))
        self.thumbnail(md5("Plain"), ".jpeg")
        # Two files of one stem: the first listed is the one; a folder named as a picture; a
        # file of another kind.
        self.thumbnail(md5("mood-calm-sea::pack.csv"), ".png")
        self.thumbnail(md5("mood-calm-sea::pack.csv"), ".webp", (200, 0, 0))
        os.makedirs(os.path.join(self.grid, "thumbnails", md5("Weighted") + ".webp"))
        self.thumbnail(md5("light_hard"), ".txt")
        # Hidden, and of a card with its own pictures.
        self.thumbnail(md5("STYLE_Ink_Wash::pack.csv"))

    def make_data(self, folder):
        pictures = os.path.join(folder, "card_pictures")
        os.makedirs(pictures)
        entries = {}

        def keep(source, name, kind, record, file=True):
            key = card_pictures.key_of(source, name)
            entry = entries.setdefault(key, {"source": source, "name": name, "chosen": None, "made": None})
            entry[kind] = record
            if file:
                Image.new("RGB", (6, 8), (1, 2, 3)).save(os.path.join(pictures, "%s.%s.webp" % (key, kind)), "WEBP")
            return entry

        keep("pack.csv", "STYLE_Ink_Wash", "chosen", {"from": "x", "made": KEEP["chosen"], "at": "later"})
        keep("pack.csv", "STYLE_Ink_Wash", "made", {"model": "m.safetensors", "seed": 7, "at": KEEP["made"]})
        keep("pack.csv", "Plain", "made", {"model": None, "seed": None, "at": KEEP["made"]})
        keep("other.csv", "Plain", "chosen", {"made": KEEP["chosen"]}, file=False)  # its file is gone
        keep("big.csv", "Card_001", "made", True)  # a record that is no object
        keep("big.csv", "Card_002", "chosen", {"at": 5, "made": ""})
        entries[card_pictures.key_of("grid.csv", "Grid_Card")] = {"source": "grid.csv", "name": "Grid_Card", "hidden": True}
        entries[card_pictures.key_of("grid.csv", "Grid_Two")] = {"source": "grid.csv", "name": "Grid_Two", "hidden": 0}
        entries["not-a-card"] = "a string"
        with io.open(os.path.join(pictures, "card_pictures.json"), "w", encoding="utf-8") as handle:
            json.dump({"v": 1, "cards": entries}, handle)
        with io.open(os.path.join(folder, web.CARD_FAVOURITES), "w", encoding="utf-8") as handle:
            json.dump([["pack.csv", "Plain"], ["big.csv", "Card_007"], ["gone.csv", "Gone"], ["pack.csv"], "x", [1, 2],
                       ["grid.csv", "Grid_Card", "extra"], [u"pack.csv", u"Тёмный_Лес"]], handle)
        library = Library(folder)
        try:
            ink = {"source": "pack.csv", "name": "STYLE_Ink_Wash"}
            plain = {"source": "pack.csv", "name": "Plain"}
            made = {}
            for number, (cards, kind) in enumerate([([ink], "draft"), ([ink, plain], "draft"), ([plain], "draft"), ([ink], "final"),
                                                    ([ink, "a string", {"source": 5}], "draft"), ([{"name": "STYLE_Ink_Wash"}], "draft")]):
                params = {"prompt": "p%d" % number, "cards": cards}
                record = library.add(Image.new("RGB", (8, 8)), params, "sheet", kind=kind,
                                     parent=made.get(0) if kind == "final" else None)
                made[number] = record["id"]
            library.mark(made[1], {"picked": True})
            gone = library.add(Image.new("RGB", (8, 8)), {"prompt": "gone", "cards": [ink]}, "sheet")["id"]
            library._records[gone]["gone"] = True
            library._touch(gone)
            library._save()
            for number in range(26):
                library.add(Image.new("RGB", (8, 8)), {"prompt": "many", "cards": [{"source": "big.csv", "name": "Card_010"}]}, "many")
        finally:
            library.close()

    def same_json(self, found, expected, what):
        self.assertEqual(json.dumps(found, ensure_ascii=False), json.dumps(expected, ensure_ascii=False), what)


class CardsReadTest(Folders):
    # ------------------------------------------------------------ the checks

    def find(self, query):
        path = "/cards/find?" + urllib.parse.urlencode(query)
        status, _headers, data = get(self.port, path)
        self.assertEqual(status, 200, path)
        expected = self.works.answer_cards_find(dict(query))
        self.same_json([200, json.loads(data.decode("utf-8"))], list(expected), path)
        return json.loads(data.decode("utf-8"))

    def test_the_packs(self):
        status, _headers, data = get(self.port, "/cards")
        self.same_json([status, json.loads(data.decode("utf-8"))], list(self.works.answer_cards()), "/cards")

    def test_searches(self):
        sources = ["", "pack.csv", "big.csv", "grid.csv", "imported.csv", "nope.csv", "ties.csv"]
        categories = ["", "Looks", "LIGHT", "CARD", "light", "Пейзаж"]
        for source in sources:
            for category in categories:
                self.find({"source": source, "category": category})
        for words in ("ink", "INK", "  ", "glow dusk", u"ДАЛЬ", u"тёмный", "card_00", "words 2", "nothing at all", "x" * 300,
                      u"лес.", "{prompt}"):
            self.find({"q": words})
            self.find({"q": words, "favourites": "1"})
        for offset in ("0", "5", "199", "200", "259", "260", "9999", "-5", "", " 7 ", "1_0", "3.0", "abc", u"\u0663"):
            answer = self.find({"source": "big.csv", "offset": offset})
        self.assertEqual(answer["total"], 260)
        for flag in ("1", "true", "True", "yes", "0", ""):
            self.find({"favourites": flag})
        self.find({})
        # A card with a picture of each kind, named.
        found = dict(((card["source"], card["name"]), card) for card in self.find({"source": "pack.csv"})["cards"])
        self.assertEqual(found[("pack.csv", "STYLE_Ink_Wash")]["picture"], "chosen")
        self.assertEqual(found[("pack.csv", "STYLE_Ink_Wash")]["pictureAt"], KEEP["chosen"])
        self.assertEqual(found[("pack.csv", "Plain")]["picture"], "made")
        self.assertEqual(found[("pack.csv", "light_soft_glow")]["picture"], "stylegrid")
        self.assertEqual(found[("pack.csv", "Weighted")]["picture"], "stylegrid")  # a folder of that name
        self.assertEqual(found[("pack.csv", "light_hard")]["picture"], "")
        grid = dict((card["name"], card) for card in self.find({"source": "grid.csv"})["cards"])
        self.assertEqual((grid["Grid_Card"]["picture"], grid["Grid_Card"]["hidden"]), ("", True))
        self.assertEqual(grid["Grid_Two"]["picture"], "stylegrid")
        self.assertEqual(grid["Old_Key"]["picture"], "stylegrid")
        self.assertTrue(found[("pack.csv", "Plain")]["favourite"])

    def test_a_thumbnail_added_and_a_broken_index(self):
        self.find({"source": "pack.csv"})
        self.thumbnail(md5("light_hard::pack.csv"), ".png")
        time.sleep(1.1)  # a folder's listing is looked at again after a second
        found = self.find({"source": "pack.csv"})
        self.assertEqual(next(card for card in found["cards"] if card["name"] == "light_hard")["picture"], "stylegrid")
        for raw in ("", "[]", "{\"cards\": []}", "{\"cards\": {\"x\": 1}}", "not json"):
            for folder in (self.engine_folder, self.server_folder):
                with io.open(os.path.join(folder, "card_pictures", "card_pictures.json"), "w", encoding="utf-8") as handle:
                    handle.write(raw)
            self.find({"source": "pack.csv"})
        for raw in ("", "{}", "[[\"pack.csv\", \"Plain\"]]", "not json", "[[1, true]]"):
            for folder in (self.engine_folder, self.server_folder):
                with io.open(os.path.join(folder, web.CARD_FAVOURITES), "w", encoding="utf-8") as handle:
                    handle.write(raw)
            self.find({"favourites": "1"})

    def test_picture_files(self):
        asked = [("pack.csv", "STYLE_Ink_Wash"), ("pack.csv", "Plain"), ("pack.csv", "light_soft_glow"), ("pack.csv", "mood-calm-sea"),
                 ("grid.csv", "Grid_Two"), ("grid.csv", "Old_Key"), ("imported.csv", "Import_Card"), ("grid.csv", "Grid_Card"),
                 ("pack.csv", "Weighted"), ("pack.csv", "light_hard"), ("other.csv", "Plain"), ("nope.csv", "Plain"), ("", "")]
        for source, name in asked:
            status, headers, data = get(self.port, "/cards/picture?" + urllib.parse.urlencode({"source": source, "name": name, "v": 3}))
            expected = self.works.card_picture_file({"source": source, "name": name, "v": "3"})
            if expected is None:
                self.assertEqual(status, 404, (source, name))
                self.assertEqual(json.loads(data.decode("utf-8")), {"error": "There is no such thing here."})
                continue
            self.assertEqual((status, headers.get("Content-Type"), headers.get("Cache-Control")),
                             (200, expected[1], web.FOREVER), (source, name))
            with open(expected[0], "rb") as handle:
                self.assertEqual(data, handle.read(), (source, name))

    def test_made_with(self):
        for source, name in (("pack.csv", "STYLE_Ink_Wash"), ("pack.csv", "Plain"), ("big.csv", "Card_010"), ("pack.csv", "light_hard"),
                             ("nope.csv", "Plain"), ("", "STYLE_Ink_Wash")):
            status, _headers, data = get(self.port, "/cards/made-with?" + urllib.parse.urlencode({"source": source, "name": name}))
            self.same_json([status, json.loads(data.decode("utf-8"))], list(self.works.answer_card_made_with({"source": source, "name": name})),
                           (source, name))
        answer = self.works.answer_card_made_with({"source": "big.csv", "name": "Card_010"})[1]
        self.assertEqual(len(answer["pictures"]), 24)

    def test_pictures_of_many_cards(self):
        bodies = [{}, {"cards": None}, {"cards": "x"}, {"cards": []},
                  {"cards": [{"source": "pack.csv", "name": "STYLE_Ink_Wash"}, {"source": "gone.csv", "name": "Gone"}, "x", 5,
                             {"source": "grid.csv", "name": "Grid_Two"}, {"name": "Plain"}, {"source": 5, "name": None},
                             {"source": ["a"], "name": {"b": 1}}, {"source": "big.csv", "name": "Card_001"}]},
                  {"cards": [{"source": "big.csv", "name": "Card_%03d" % (n % 300)} for n in range(600)]},
                  {"cards": ["x"] * 499 + [{"source": "pack.csv", "name": "Plain"}, {"source": "pack.csv", "name": "Plain"}]}]
        for body in bodies:
            found = post(self.port, "/cards/pictures/about", json.dumps(body).encode("utf-8"))
            self.same_json(list(found), list(self.works.answer_card_pictures_about(body)), str(body)[:200])
        for raw in (b"", b"[1]", b"not json"):
            self.same_json(list(post(self.port, "/cards/pictures/about", raw)), list(self.works.answer_card_pictures_about({})), raw)

    def test_compose(self):
        ink = {"source": "pack.csv", "name": "STYLE_Ink_Wash"}
        glow = {"source": "pack.csv", "name": "light_soft_glow"}
        forest = {"source": "pack.csv", "name": u"Тёмный_Лес"}
        hard = {"source": "pack.csv", "name": "light_hard"}
        weighted = {"source": "pack.csv", "name": "Weighted"}
        sea = {"source": "pack.csv", "name": "mood-calm-sea"}
        texts = ["", "a cat", "a cat, glow, GLOW", "A cat sat on a mat by the sea.", "(glow:1.3), cat, <lora:x:0.7>", "cat, (glow:0.5)",
                 "one two three four five six", u"кот, лес", "cat, BREAK, dog", "storm, blur", "(unbalanced, cat", "cat:1.2",
                 u"(glow:\u0661.\u0665)", "(glow:12345678.5)", "(glow:0.00001)", "cat\n, dog"]
        negatives = ["", "blur", "glow, cat", "a long sentence of words here. Then more", "storm, storm, (blur:1.4)"]
        picks = [[], [ink], [glow, ink], [ink, ink, glow], [forest], [hard, glow, weighted], [sea, {"source": "nope.csv", "name": "x"}],
                 [weighted, glow], "x", None, [{"source": 5, "name": "Plain"}, "x", 5], [{"source": "pack.csv", "name": "Plain"}] * 50]
        for text in texts:
            for negative in negatives:
                for cards in picks:
                    body = {"prompt": text, "negative": negative, "cards": cards}
                    found = post(self.port, "/cards/compose", json.dumps(body).encode("utf-8"))
                    self.same_json(list(found), list(self.works.answer_compose(body)), json.dumps(body)[:200])
        for body in ({}, {"prompt": 5, "negative": None, "cards": [ink]}, {"prompt": "x" * 25000, "cards": [glow]}):
            found = post(self.port, "/cards/compose", json.dumps(body).encode("utf-8"))
            self.same_json(list(found), list(self.works.answer_compose(body)), "odd body")
        for raw in (b"", b"[]", b"nope"):
            self.same_json(list(post(self.port, "/cards/compose", raw)), list(self.works.answer_compose({})), raw)

    def test_tags_and_sentences_alone(self):
        """Saying a tag once and telling sentences, on texts of every kind, through compose with no
        cards' own words: a card whose words are empty leaves the text to them."""
        samples = ["a, a", "(a:1.2), (A:1.5), a", "(a:0.8), (a:1.5)", "(a:1.5), (a:0.8)", "(a:2), (a:2.0)", "(a:1.10), (a:1.1)",
                   "(a:999999.5), a", "(a:1000000), a", "(a:0.0001), (a:0.00009)", "a, (a:1e5)", "BREAK, break, Break", "(a), (a)",
                   "[a], [a]", "<lora:x:1>, <lora:X:1>", "(a:1.2:3), (a:1.2:3)", "(  a  :1.5), a", "a,,, ,a", "ß, SS, ss",
                   u"İ, i̇", u"ΣΑΣ, σας", u"(a:\u0661\u0662), a", "a.b, a. b", "Hello world. Bye", "x?! y", "ok (a:1.2). z",
                   "\u00a0a\u00a0, a", "\x1ca\x1c, a", "a\u2028b, c"]
        for prompt in samples:
            for other in ("", "a", "A, break", "(a:0.5)", "x"):
                body = {"prompt": prompt, "negative": other, "cards": [{"source": "pack.csv", "name": "mood-calm-sea"}]}
                found = post(self.port, "/cards/compose", json.dumps(body).encode("utf-8"))
                self.same_json(list(found), list(self.works.answer_compose(body)), repr(body))
        # The helpers themselves agree with what compose gives on plain tags.
        self.assertEqual(dedup_prompt("a, a"), "a")
        self.assertEqual(drop_shared_tags("a, b", "B"), ("a", ["b"]))
        self.assertTrue(is_sentences("Hello world. Bye"))

    def test_without_the_engine_and_from_another_page(self):
        # The engine is not running at all (the worker port is free): reading cards needs it not.
        status, _headers, _data = get(self.port, "/cards")
        self.assertEqual(status, 200)
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/cards/compose" % self.port, data=b"{}",
                                         headers={"Origin": "http://evil.example", "Content-Type": "application/json"}, method="POST")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=30)
        self.assertEqual(caught.exception.code, 403)

    def test_the_engine_no_longer_answers_them(self):
        paths = [(route[0], route[1]) for route in web.routes(self.works, {})]
        for gone in (("GET", "/cards"), ("GET", "/cards/find"), ("GET", "/cards/picture"), ("GET", "/cards/made-with"),
                     ("POST", "/cards/pictures/about"), ("POST", "/cards/compose"), ("POST", "/cards/picture/choose"),
                     ("GET", "/cards/pictures/settings")):   # feat/rust-letter (test_letter_rust.py)
            self.assertNotIn(gone, paths)
        for kept in (("POST", "/cards/pictures/make"),):
            self.assertIn(kept, paths)


if __name__ == "__main__":
    unittest.main()
