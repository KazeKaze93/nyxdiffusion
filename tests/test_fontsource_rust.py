"""Fonts of Fontsource's catalogue (app/server/src/fontsource.rs), against a stand-in Fontsource
and a stand-in of Google's fonts repository: GET /fonts/catalog and POST /fonts/download, whose
files go through the download line (GET /civitai/downloads) into <data>/fonts/<family>/.

Held: the catalogue filtered by words, kind and script, kept and capped, odd entries left out;
a family's files named by its METADATA.pb in its licence's folder, fetched with the licence's
text beside them; a font that is not Google's put together of its cuts, under any licence; a licence whose
text cannot be fetched, said; refusals that ask nothing; a family there already; a family partly there; a
fetched font in Letter's list on the server and in the engine's.
"""
import io
import os
import shutil
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import CivitaiRig, Stand, ok  # noqa: E402
from test_library_rust import REPO, setUpModule  # noqa: E402,F401

from nyxdiffusion import web  # noqa: E402

AGENT = "NyxDiffusion (+https://github.com/KazeKaze93/nyxdiffusion)"
WHICH = "Which font? Give its Fontsource id."
# A font not bundled and not among Letter's known system fonts, so a fetched one is what is found.
FONT = next((path for path in (os.path.join(os.environ.get("WINDIR", "C:/Windows"), "Fonts", "arial.ttf"),
                               "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/Library/Fonts/Arial.ttf") if os.path.isfile(path)), None)
FONT_BYTES = open(FONT, "rb").read() if FONT else b"\x00\x01\x00\x00" + b"\x00" * 60
# Has Latin, Cyrillic and letters with marks, made of parts.
CUT_OF = os.path.join(REPO, "fonts", "bundled", "PTSans-Regular.ttf")
LICENCE = b"SIL OPEN FONT LICENSE Version 1.1\n"


def entry(font_id, family, category="display", subsets=("latin",), licence="OFL-1.1", **more):
    made = {"id": font_id, "family": family, "subsets": list(subsets), "weights": [400], "styles": ["normal"], "defSubset": "latin",
            "variable": False, "lastModified": "2025-09-08", "category": category, "license": licence, "type": "google"}
    made.update(more)
    return made


CATALOGUE = [entry("bangers", "Bangers"), entry("comic-neue", "Comic Neue", "handwriting", ("latin", "cyrillic")),
             entry("roboto-slab", "Roboto Slab", "serif", ("latin", "cyrillic", "greek"), licence="Apache-2.0"),
             entry("gpl-font", "Gpl Font", licence="GPL-3.0", subsets=("cyrillic", "extra", "latin"), type="other"),
             entry("Bad Id", "Bad"), entry("no-family", ""), {"id": "no-licence", "family": "No Licence"}, "not an object"]


class FontsTest(CivitaiRig):

    def setUp(self):
        self.old_env = {name: os.environ.get(name) for name in ("NYXD_FONTSOURCE", "NYXD_GOOGLE_FONTS", "NYXD_FONT_SAMPLES", "NYXD_FONT_PACKAGES", "NYXD_FONT_LISTS")}
        place = "http://127.0.0.1:%d" % self.stand.server_address[1]
        os.environ["NYXD_FONTSOURCE"] = place
        os.environ["NYXD_GOOGLE_FONTS"] = place + "/repo"
        os.environ["NYXD_FONT_SAMPLES"] = place + "/samples"
        os.environ["NYXD_FONT_PACKAGES"] = place + "/packages"
        os.environ["NYXD_FONT_LISTS"] = place + "/lists"
        CivitaiRig.setUp(self)
        self.agents = []
        self.script(CATALOGUE)

    def tearDown(self):
        CivitaiRig.tearDown(self)
        for name, value in self.old_env.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    def script(self, catalogue):
        def seen(answer):
            def handler(handler):
                self.agents.append(handler.headers.get("User-Agent"))
                return answer
            return handler
        Stand.script[("GET", "/v1/fonts")] = seen(ok(catalogue))
        Stand.script[("GET", "/repo/ofl/bangers/METADATA.pb")] = seen((200, {}, b'name: "Bangers"\nfonts {\n  filename: "Bangers-Regular.ttf"\n}\n'))
        Stand.script[("GET", "/repo/ofl/bangers/OFL.txt")] = seen((200, {}, LICENCE))
        Stand.script[("GET", "/repo/ofl/bangers/Bangers-Regular.ttf")] = seen((200, {}, FONT_BYTES))
        Stand.script[("GET", "/repo/apache/robotoslab/METADATA.pb")] = seen((200, {}, b'fonts {\n  filename: "RobotoSlab[wght].ttf"\n}\n'))
        Stand.script[("GET", "/repo/apache/robotoslab/LICENSE.txt")] = seen((200, {}, b"Apache License\n"))
        Stand.script[("GET", "/repo/apache/robotoslab/RobotoSlab%5Bwght%5D.ttf")] = seen((200, {}, FONT_BYTES))

    def paths(self):
        return [path.partition("?")[0] for _method, path, *_rest in Stand.seen]

    def family(self, name):
        return os.path.join(self.server_folder, "fonts", name)

    def ended(self):
        end = time.time() + 30
        while any(job["state"] in ("waiting", "running") for job in self.ask("GET", "/civitai/downloads")[1]["jobs"]):
            self.assertLess(time.time(), end, "the downloads did not end")
            time.sleep(0.02)
        return self.ask("GET", "/civitai/downloads")[1]["jobs"]

    # ------------------------------------------------------------ the catalogue

    def test_the_catalogue(self):
        status, answer = self.ask("GET", "/fonts/catalog")
        self.assertEqual(status, 200)
        self.assertEqual([font["id"] for font in answer["fonts"]], ["bangers", "comic-neue", "roboto-slab", "gpl-font"])
        self.assertEqual(answer["total"], 4)
        self.assertEqual(answer["fonts"][1], {"id": "comic-neue", "family": "Comic Neue", "category": "handwriting", "subsets": ["latin", "cyrillic"],
                                              "weights": [400], "styles": ["normal"], "variable": False, "license": "OFL-1.1", "fetched": False, "licenceHere": False})
        self.assertEqual(answer["licences"], ["OFL-1.1", "Apache-2.0", "GPL-3.0"], "the most frequent first")
        self.assertEqual(self.paths(), ["/v1/fonts"])
        self.assertEqual(Stand.seen[0][1], "/v1/fonts", "Google's and the others")
        self.assertEqual(self.agents, [AGENT])

        cases = [("q=ROBO", ["roboto-slab"]), ("q=%20comic%20", ["comic-neue"]), ("q=nothing", []), ("q=slab%20%20roboto", ["roboto-slab"]), ("q=neue_comic", []), ("q=neue,comic", ["comic-neue"]), ("category=serif", ["roboto-slab"]),
                 ("licence=GPL-3.0", ["gpl-font"]), ("licence=OFL-1.1&q=neue", ["comic-neue"]), ("licence=MIT", []), ("licence=", ["bangers", "comic-neue", "roboto-slab", "gpl-font"]),
                 ("subset=cyrillic", ["comic-neue", "roboto-slab", "gpl-font"]), ("subset=greek&category=serif&q=slab", ["roboto-slab"]),
                 ("subset=cyrillic&category=display", ["gpl-font"]), ("category=", ["bangers", "comic-neue", "roboto-slab", "gpl-font"])]
        for query, ids in cases:
            status, answer = self.ask("GET", "/fonts/catalog?" + query)
            self.assertEqual((status, [font["id"] for font in answer["fonts"]], answer["total"]), (200, ids, len(ids)), query)
        self.assertEqual(self.paths(), ["/v1/fonts"], "the catalogue is kept, not asked for again")
        for wrong in ("icons", "Serif", "x"):
            self.assertEqual(self.ask("GET", "/fonts/catalog?category=" + wrong), (400, {"error": "That font type is not available."}))

    def test_a_long_catalogue_is_cut(self):
        self.script([entry("font-%d" % n, "Font %d" % n) for n in range(350)])
        status, answer = self.ask("GET", "/fonts/catalog")
        self.assertEqual((status, len(answer["fonts"]), answer["total"]), (200, 300, 350))

    def test_a_catalogue_that_cannot_be_read(self):
        for answer in ((200, {}, b"<html>"), ok({"fonts": []}), ok([]), ok(["only", "strings"])):
            Stand.script[("GET", "/v1/fonts")] = answer
            port = self.serve({})
            self.assertEqual(self.ask("GET", "/fonts/catalog", port=port), (502, {"error": "Fontsource's answer could not be read."}), answer)
        Stand.script[("GET", "/v1/fonts")] = (503, {}, b"")
        self.assertEqual(self.ask("GET", "/fonts/catalog", port=self.serve({})), (502, {"error": "Fontsource answered 503."}))

    def test_the_faces_a_family_really_has(self):
        self.script(CATALOGUE + [entry("gudea", "Gudea", weights=[400, 700], styles=["italic", "normal"])])
        Stand.script[("GET", "/v1/fonts/gudea")] = ok({"id": "gudea", "npmVersion": "6.0.0", "defSubset": "latin"})
        names = ["/files/gudea-latin-%s.woff2" % one for one in ("700-normal", "400-italic", "400-normal")] + ["/files/gudea-latin-ext-400-normal.woff2", "/LICENSE"]
        Stand.script[("GET", "/lists/gudea@6.0.0")] = ok({"files": [{"name": name, "size": 1} for name in names]})
        wanted = (200, {"cuts": [[400, "normal"], [400, "italic"], [700, "normal"]]})
        self.assertEqual(self.ask("GET", "/fonts/cuts?id=gudea"), wanted)
        asked = len(Stand.seen)
        self.assertEqual(self.ask("GET", "/fonts/cuts?id=gudea"), wanted)
        self.assertEqual(len(Stand.seen), asked, "kept, not asked for again")
        self.assertEqual(self.ask("GET", "/fonts/cuts?id=../x"), (400, {"error": WHICH}))
        self.assertEqual(self.ask("GET", "/fonts/cuts"), (400, {"error": WHICH}))
        self.assertEqual(self.ask("GET", "/fonts/cuts?id=nowhere"), (404, {"error": "Fontsource has no such font."}))
        self.assertEqual(self.ask("GET", "/fonts/cuts?id=bangers")[0], 404)

    def test_a_sample_in_the_weight_and_style_asked_for(self):
        self.script(CATALOGUE + [entry("gudea", "Gudea", weights=[400, 700], styles=["italic", "normal"])])
        for name in ("400-normal", "700-normal"):
            Stand.script[("GET", "/samples/gudea@latest/latin-%s.woff2" % name)] = (200, {}, b"wOF2" + name.encode())
        base = "http://127.0.0.1:%d/nyxdiffusion/fonts/sample?id=gudea&subset=latin" % self.port

        def sample(more=""):
            try:
                with urllib.request.urlopen(base + more, timeout=30) as answer:
                    return answer.status, answer.read()
            except urllib.error.HTTPError as error:
                return error.code, None

        self.assertEqual(sample(), (200, b"wOF2400-normal"))
        self.assertEqual(sample("&weight=700&style=normal"), (200, b"wOF2700-normal"))
        self.assertEqual(sample(), (200, b"wOF2400-normal"), "each kept under its own name")
        asked = len(Stand.seen)
        self.assertEqual(sample("&weight=700&style=normal"), (200, b"wOF2700-normal"))
        self.assertEqual(sample("&weight=900&style=normal"), (404, None), "a weight the catalogue has not")
        for wrong in ("&weight=700", "&style=italic", "&weight=x&style=normal", "&weight=700&style=../x"):
            self.assertEqual(sample(wrong), (400, None), wrong)
        self.assertEqual(len(Stand.seen), asked, "none of these is asked for")
        self.assertEqual(sample("&weight=700&style=italic"), (404, None), "in the catalogue, not among the files")

    def test_only_those_there_or_those_named(self):
        os.makedirs(os.path.join(self.server_folder, "fonts", "Bangers"))
        with open(os.path.join(self.server_folder, "fonts", "Bangers", "Bangers-Regular.ttf"), "wb") as file:
            file.write(FONT_BYTES)
        for query, ids in (("fetched=1", ["bangers"]), ("fetched=1&q=slab", []), ("ids=roboto-slab,bangers,gone", ["bangers", "roboto-slab"]), ("ids=", [])):
            status, answer = self.ask("GET", "/fonts/catalog?" + query)
            self.assertEqual((status, [font["id"] for font in answer["fonts"]]), (200, ids), query)

    def test_a_sample_of_a_font(self):
        self.script(CATALOGUE + [entry("only-bold", "Only Bold", weights=[700, 900], styles=["italic"])])
        cut = b"wOF2" + bytes(range(256))
        Stand.script[("GET", "/samples/comic-neue@latest/cyrillic-400-normal.woff2")] = (200, {}, cut)
        Stand.script[("GET", "/samples/only-bold@latest/latin-700-italic.woff2")] = (200, {}, cut)
        Stand.script[("GET", "/samples/bangers@latest/latin-400-normal.woff2")] = (200, {}, b"<html>no font</html>")
        port = self.serve({})
        def sample(query):
            try:
                with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/fonts/sample?%s" % (port, query), timeout=20) as answer:
                    return answer.status, answer.headers["Content-Type"], answer.read()
            except urllib.error.HTTPError as error:
                return error.code, "", b""
        self.assertEqual(sample("id=comic-neue&subset=cyrillic"), (200, "font/woff2", cut))
        self.assertEqual(sample("id=only-bold"), (200, "font/woff2", cut))
        # Kept: the second time nothing is asked for.
        before = len(Stand.seen)
        self.assertEqual(sample("id=comic-neue&subset=cyrillic")[0], 200)
        self.assertEqual(len(Stand.seen), before)
        # A script the font has not, a font there is not, ids that are paths: refused with nothing asked.
        for query, status in (("id=bangers&subset=cyrillic", 404), ("id=gone", 404), ("id=../x", 400), ("id=bangers&subset=..%2Fx", 400), ("", 400)):
            self.assertEqual(sample(query)[0], status, query)
        self.assertEqual(len(Stand.seen), before)
        # What came is no font: not shown and not kept.
        self.assertEqual(sample("id=bangers")[0], 502)
        self.assertEqual(sorted(os.listdir(os.path.join(self.server_folder, "cache", "font-samples"))), ["comic-neue.cyrillic.woff2", "only-bold.latin.woff2"])

    # ------------------------------------------------------------ fetching a family

    def test_a_family_fetched(self):
        status, answer = self.ask("POST", "/fonts/download", {"id": "bangers"})
        self.assertEqual(status, 200, answer)
        self.assertEqual((answer["family"], [job["file"] for job in answer["jobs"]]), ("Bangers", ["Bangers-Regular.ttf"]))
        self.assertEqual({(job["kind"], job["folder"], job["source"], job["name"], job["model"]) for job in answer["jobs"]},
                         {("fonts", self.family("Bangers"), "fonts", "Bangers", "bangers")})
        jobs = self.ended()
        self.assertEqual([job["state"] for job in jobs], ["done"])
        with open(os.path.join(self.family("Bangers"), "OFL.txt"), "rb") as handle:
            self.assertEqual(handle.read(), LICENCE)
        with open(os.path.join(self.family("Bangers"), "Bangers-Regular.ttf"), "rb") as handle:
            self.assertEqual(handle.read(), FONT_BYTES)
        self.assertEqual(self.paths(), ["/v1/fonts", "/repo/ofl/bangers/METADATA.pb", "/repo/ofl/bangers/OFL.txt", "/repo/ofl/bangers/Bangers-Regular.ttf"],
                         "the licence first")
        self.assertEqual(set(self.agents), {AGENT})
        self.assertEqual([seen[2] for seen in Stand.seen], [None] * 4, "no key goes anywhere")

        # Listed as fetched; asked again, refused with nothing asked.
        listed = next(font for font in self.ask("GET", "/fonts/catalog")[1]["fonts"] if font["id"] == "bangers")
        self.assertEqual((listed["fetched"], listed["licenceHere"]), (True, True))
        Stand.seen[:] = []
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "bangers"}), (400, {"error": "Bangers is there already."}))
        self.assertEqual(self.paths(), ["/repo/ofl/bangers/METADATA.pb"])

    def test_the_licence_says_the_folder(self):
        status, answer = self.ask("POST", "/fonts/download", {"id": "roboto-slab"})
        self.assertEqual(status, 200, answer)
        self.assertEqual([job["file"] for job in answer["jobs"]], ["RobotoSlab[wght].ttf"])
        self.assertEqual([job["state"] for job in self.ended()], ["done"])
        self.assertTrue(os.path.isfile(os.path.join(self.family("Roboto Slab"), "LICENSE.txt")))
        self.assertTrue(os.path.isfile(os.path.join(self.family("Roboto Slab"), "RobotoSlab[wght].ttf")))
        self.assertIn("/repo/apache/robotoslab/RobotoSlab%5Bwght%5D.ttf", self.paths())

    def test_a_family_partly_there(self):
        os.makedirs(self.family("Bangers"))
        with open(os.path.join(self.family("Bangers"), "OFL.txt"), "wb") as handle:
            handle.write(b"kept as it is")
        status, answer = self.ask("POST", "/fonts/download", {"id": "bangers"})
        self.assertEqual((status, [job["file"] for job in answer["jobs"]]), (200, ["Bangers-Regular.ttf"]))
        self.ended()
        with open(os.path.join(self.family("Bangers"), "OFL.txt"), "rb") as handle:
            self.assertEqual(handle.read(), b"kept as it is")

    def test_the_fonts_there_and_the_licence_not(self):
        # Only the licence is fetched; the font files are left as they are.
        os.makedirs(self.family("Bangers"))
        with open(os.path.join(self.family("Bangers"), "Bangers-Regular.ttf"), "wb") as handle:
            handle.write(b"kept as it is")
        status, answer = self.ask("POST", "/fonts/download", {"id": "bangers"})
        self.assertEqual((status, answer["jobs"]), (200, []))
        with open(os.path.join(self.family("Bangers"), "OFL.txt"), "rb") as handle:
            self.assertEqual(handle.read(), LICENCE)
        with open(os.path.join(self.family("Bangers"), "Bangers-Regular.ttf"), "rb") as handle:
            self.assertEqual(handle.read(), b"kept as it is")
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "bangers"}), (400, {"error": "Bangers is there already."}))

    # ------------------------------------------------------------ a font that is not Google's

    def cuts(self, texts, broken=None):
        """The GPL font as Fontsource gives it: a real font cut by script, one cut for each of `texts`."""
        from fontTools import subset
        from fontTools.ttLib import TTFont

        for script, text in texts.items():
            font = TTFont(CUT_OF)
            tool = subset.Subsetter(subset.Options(layout_features=["*"], hinting=True, notdef_outline=True))
            tool.populate(text=text)
            tool.subset(font)
            out = io.BytesIO()
            font.save(out)
            Stand.script[("GET", "/samples/gpl-font@1.0.0/%s-400-normal.ttf" % script)] = (200, {}, broken if broken is not None and script == "extra" else out.getvalue())
        Stand.script[("GET", "/v1/fonts/gpl-font")] = ok({"id": "gpl-font", "defSubset": "latin", "npmVersion": "1.0.0", "source": "https://fonts.example/gpl", "variants": {}})
        Stand.script[("GET", "/lists/gpl-font@1.0.0")] = ok({"files": [{"name": "/400.css"}] + [{"name": "/files/gpl-font-%s-400-normal.woff2" % script} for script in texts]})
        Stand.script[("GET", "/packages/gpl-font@1.0.0/LICENSE")] = (200, {}, b"GNU GENERAL PUBLIC LICENSE\n")

    TEXTS = {"cyrillic": "Съешь ёжик, Ж й", "extra": "ąéÉñ", "latin": "Hello, AVA fi 123"}

    def test_a_font_under_another_licence_comes_whole(self):
        """[FONT-002] Not refused for its licence; its cuts by script are one font."""
        from fontTools.pens.recordingPen import DecomposingRecordingPen
        from fontTools.ttLib import TTFont

        self.cuts(self.TEXTS)
        status, answer = self.ask("POST", "/fonts/download", {"id": "gpl-font"})
        self.assertEqual((status, [job["file"] for job in answer["jobs"]]), (200, ["GplFont-Regular.ttf"]), answer)
        self.assertEqual([(job["state"], job["error"]) for job in self.ended()], [("done", "")])
        self.assertEqual(sorted(os.listdir(self.family("Gpl Font"))), ["GplFont-Regular.ttf", "LICENSE.txt"])
        whole, was = TTFont(os.path.join(self.family("Gpl Font"), "GplFont-Regular.ttf"), checkChecksums=2), TTFont(CUT_OF)
        self.assertEqual(str(whole["name"].getDebugName(1)), str(was["name"].getDebugName(1)))

        def drawn(font, letter):
            glyphs, name = font.getGlyphSet(), font.getBestCmap()[ord(letter)]
            pen = DecomposingRecordingPen(glyphs)
            glyphs[name].draw(pen)
            return pen.value, font["hmtx"][name]
        letters = sorted(set("".join(self.TEXTS.values())))
        for letter in letters:
            self.assertEqual(drawn(whole, letter), drawn(was, letter), letter)
        self.assertEqual(sorted(whole.getBestCmap()), [ord(letter) for letter in letters])
        self.assertEqual(sorted(whole["cmap"].getcmap(3, 1).cmap), [ord(letter) for letter in letters], "for what reads the old table only")
        # Every table is read, not only those above.
        whole.ensureDecompiled()
        # The engine's drawing takes it, and Letter's list has it once.
        from PIL import Image, ImageDraw, ImageFont
        path = os.path.join(self.family("Gpl Font"), "GplFont-Regular.ttf")
        for text in ("Hello", "Съешь", "ąé"):
            pictures = []
            for file in (path, CUT_OF):
                pictures.append(Image.new("L", (300, 90)))
                ImageDraw.Draw(pictures[-1]).text((5, 5), text, 255, font=ImageFont.truetype(file, 40, layout_engine=ImageFont.Layout.BASIC))
            self.assertEqual(pictures[0].tobytes(), pictures[1].tobytes(), text)
            self.assertIsNotNone(pictures[0].getbbox())

    def test_a_licence_text_that_cannot_be_fetched_is_said(self):
        """[FONT-003] Nothing is taken without a word; asked again so, the font comes and is marked."""
        self.cuts(self.TEXTS)
        for font_id, path, family, licence in (("gpl-font", "/packages/gpl-font@1.0.0/LICENSE", "Gpl Font", "GPL-3.0"), ("bangers", "/repo/ofl/bangers/OFL.txt", "Bangers", "OFL-1.1")):
            for lost in ((404, {}, b""), (503, {}, b""), (200, {}, b" \n")):
                Stand.script[("GET", path)] = lost
                self.assertEqual(self.ask("POST", "/fonts/download", {"id": font_id}),
                                 (409, {"error": "The text of this font's licence (%s) could not be fetched, so the font was not installed." % licence, "unlicensed": True}))
                self.assertFalse(os.path.exists(self.family(family)))
            for odd in ("yes", 1, False):
                self.assertEqual(self.ask("POST", "/fonts/download", {"id": font_id, "unlicensed": odd})[0], 409)
            self.assertEqual(self.ask("POST", "/fonts/download", {"id": font_id, "unlicensed": True})[0], 200)
            self.assertEqual({job["state"] for job in self.ended()}, {"done"})
            listed = next(font for font in self.ask("GET", "/fonts/catalog")[1]["fonts"] if font["id"] == font_id)
            self.assertEqual((listed["fetched"], listed["licenceHere"]), (True, False))
            # Its text there again: the same press fetches it alone.
            Stand.script[("GET", path)] = (200, {}, LICENCE)
            self.assertEqual((lambda answer: (answer[0], answer[1].get("jobs")))(self.ask("POST", "/fonts/download", {"id": font_id})), (200, []))
            self.assertTrue(next(font for font in self.ask("GET", "/fonts/catalog")[1]["fonts"] if font["id"] == font_id)["licenceHere"])

    def test_cuts_that_do_not_make_a_font(self):
        self.cuts(self.TEXTS, broken=b"<html>")
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "gpl-font"})[0], 200)
        self.assertEqual([(job["state"], job["error"]) for job in self.ended()], [("failed", "This font's parts could not be put together.")])
        self.assertEqual(os.listdir(self.family("Gpl Font")), ["LICENSE.txt"], "no half of a font")
        Stand.script[("GET", "/samples/gpl-font@1.0.0/extra-400-normal.ttf")] = (404, {}, b"")
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "gpl-font"})[0], 200)
        self.assertEqual(self.ended()[-1]["error"], "Fontsource has no such thing.")
        self.assertFalse(next(font for font in self.ask("GET", "/fonts/catalog")[1]["fonts"] if font["id"] == "gpl-font")["fetched"])

    def test_a_font_without_truetype_files_is_said_before_anything_is_taken(self):
        self.cuts(self.TEXTS)
        Stand.script[("GET", "/samples/gpl-font@1.0.0/latin-400-normal.ttf")] = (404, {}, b"")
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "gpl-font"}),
                         (404, {"error": "Fontsource has no TrueType files of this font, so it cannot be installed from here. Its own site may have it: https://fonts.example/gpl."}))
        Stand.script[("GET", "/lists/gpl-font@1.0.0")] = ok({"files": []})
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "gpl-font"}), (404, {"error": "Fontsource has no files of this font."}))
        self.assertFalse(os.path.exists(self.family("Gpl Font")))
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"], [])

    def test_refusals(self):
        for body in ({}, {"id": ""}, {"id": "Roboto"}, {"id": "../x"}, {"id": "a/b"}, {"id": 7}, {"id": "x" * 101}, "odd"):
            self.assertEqual(self.ask("POST", "/fonts/download", body), (400, {"error": WHICH}), body)
        self.assertEqual(Stand.seen, [])
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "nowhere"}), (404, {"error": "Fontsource has no such font."}))
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "gpl-font"}), (404, {"error": "Fontsource has no files of this font."}))
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "comic-neue"}), (404, {"error": "This font's files are not in Google's fonts repository."}))
        for metadata in (b"", b'fonts {\n  filename: "../evil.ttf"\n}\n', b'  filename: "readme.md"\n'):
            Stand.script[("GET", "/repo/ofl/bangers/METADATA.pb")] = (200, {}, metadata)
            self.assertEqual(self.ask("POST", "/fonts/download", {"id": "bangers"}), (404, {"error": "This font's files are not in Google's fonts repository."}), metadata)
        Stand.script[("GET", "/repo/ofl/bangers/METADATA.pb")] = (500, {}, b"")
        self.assertEqual(self.ask("POST", "/fonts/download", {"id": "bangers"}), (502, {"error": "Google Fonts answered 500."}))
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"], [])
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "fonts")))

    @unittest.skipUnless(FONT, "no font file on this computer to fetch")
    def test_a_fetched_font_is_in_letters_list(self):
        from nyxdiffusion.tools.lettering import fonts as letter_fonts

        found = {}
        here = tempfile.mkdtemp(prefix="nyxdiffusion-font-")
        try:
            shutil.copy(FONT, os.path.join(here, "Bangers-Regular.ttf"))
            letter_fonts._scan(here, found)
        finally:
            shutil.rmtree(here, ignore_errors=True)
        (name,) = found
        self.assertEqual(self.ask("GET", "/letter/font?name=" + name.replace(" ", "%20"))[0], 404)
        self.ask("POST", "/fonts/download", {"id": "bangers"})
        self.ended()
        status, data = self.fetch("/letter/font?name=" + name.replace(" ", "%20"))
        self.assertEqual((status, data), (200, FONT_BYTES))

    def fetch(self, path):
        import urllib.error
        import urllib.request
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), timeout=30) as answer:
                return answer.status, answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()


class EngineFontsTest(unittest.TestCase):
    """The engine draws with the fetched families too (web.addon_fonts)."""

    def setUp(self):
        self.data = tempfile.mkdtemp(prefix="nyxdiffusion-fonts-")
        self.was = dict(web._FONT_ADDONS)

    def tearDown(self):
        web._FONT_ADDONS.clear()
        web._FONT_ADDONS.update(self.was)
        shutil.rmtree(self.data, ignore_errors=True)

    def test_the_folders_of_fetched_families(self):
        self.assertEqual(web.fetched_font_folders(self.data), [])
        root = os.path.join(self.data, "fonts")
        for name in ("Zeta", "Alpha"):
            os.makedirs(os.path.join(root, name))
        with open(os.path.join(root, "a file.ttf"), "wb") as handle:
            handle.write(b"not a folder")
        self.assertEqual(web.fetched_font_folders(self.data), [os.path.join(root, "Alpha"), os.path.join(root, "Zeta")])

    @unittest.skipUnless(FONT, "no font file on this computer")
    def test_in_the_engines_list(self):
        class Addons(object):
            folder = os.path.join(self.data, "addons")

            def font_folders(self):
                return []
        web._FONT_ADDONS.update({"addons": Addons(), "stamp": None, "fonts": {}})
        self.assertEqual(web.addon_fonts(), {})
        family = os.path.join(self.data, "fonts", "Some Family")
        os.makedirs(family)
        shutil.copy(FONT, os.path.join(family, "Some-Regular.ttf"))
        listed = web.addon_fonts()
        self.assertEqual(list(listed.values()), [os.path.join(family, "Some-Regular.ttf")])
        web._FONT_ADDONS["addons"] = None
        self.assertEqual(web.addon_fonts(), {})


if __name__ == "__main__":
    unittest.main()
