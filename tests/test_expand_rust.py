"""The app's server draws what each picture of a sheet draws (app/server/src/wildcards.rs), as
the engine drew it before feat/rust-expand: Style Grid's {sg:...} and {sgd:...} tokens, Dynamic
Prompts' variants and wildcard lists, in a sheet's words, its negative and its regions', and in
each cell of a sheet with axes. The same seed must give the same cards and words as ever.

The rule is the engine's own nyxdiffusion/wildcards.py with the drawing Works did per picture
(engine_drawn below, as web.py had it). Jobs are put to nyxd-serve as the engine puts them
(POST /worker/jobs) and taken back (GET /worker/jobs/next); every cell must be the rule's, as JSON
text, key for key. Corners are put in on purpose: decks over many epochs, slices, globs and
excludes, unknown categories, a card whose words hold a token, upper case and Cyrillic
categories, counts and weights in other scripts' digits, escapes, unclosed and nested braces,
lists in folders, globbed, nested, looping, empty, too big, with a BOM, and an add-on's lists.
Then the whole way: the engine asks for a sheet, the server draws, the engine makes the cells.
"""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_host_facts import Engine  # noqa: E402

from nyxdiffusion import jobs, seeds, web, wildcards  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

KEY = "k" * 32

HEADER = u"name,prompt,negative_prompt,description,category\r\n"
PACKS = {
    "one.csv": HEADER + u'"HAIR_Red","red hair","blue hair","",""\r\n"HAIR_Blue","blue hair","red hair","",""\r\n'
                        u'"HAIR_BlueLong","long blue hair","","",""\r\n"HAIR_Green","green hair","",""\r\n'
                        u'"HAIR_Red","a second row of one name","","",""\r\n'
                        u'"HAIR_Twin","red hair","blue hair","",""\r\n'                       # the content of HAIR_Red again
                        u'"SCENE_Park","park, {sg:hair}","indoors","",""\r\n"SCENE_Night","night","day","",""\r\n'
                        u'"SCENE_Loop","{sg:scene:loop}","","",""\r\n'
                        u'"Лес_Тёмный","тёмный лес","","","Пейзаж"\r\n"Лес_Светлый","светлый лес","","","Пейзаж"\r\n',
    "two.csv": HEADER + u'"HAIR_Red","red hair from two","","",""\r\n"HAIR_Pink","pink hair","grey hair","",""\r\n'
                        u'"POSE_Sit","sitting","standing","",""\r\n',
}
LISTS = {
    "pets.txt": u"cat\ndog\nfox\n",
    "colours.txt": u"red\nblue\n{dark|light} green\n",
    "season.txt": u"summer\n__colours__ autumn\n",
    "people/africa.txt": u"Namibian\n",
    "people/asia.txt": u"Thai\n",
    "People/Europe.TXT": u"Danish\n",
    "people/far/north.txt": u"Sami\n",
    "loop.txt": u"again __loop__\n",
    "empty.txt": u"",
    "comments.txt": u"# only a note\n   \n",
    "bom.txt": u"﻿one\r\n# not this\r\n  two  \r\nthree four\r\n",
    "notes.md": u"not a list\n",
}
ADDON = {"wildcards/Animals.txt": u"owl\nbat\n", "wildcards/pets.txt": u"never: the data folder's pets come first\n"}

# Words that draw, each once with a negative that draws too; the seeds below go over each.
WORDS = [
    ("1girl, {sg:hair}", "lowres, {sg:hair}"),
    ("{sgd:hair}", "{sgd:hair}"),
    ("{sgd:hair}, {sgd:hair}, {sgd:hair:red,blue*}", ""),
    ("{sg:hair:Red,Blue} {sg:hair:-red} {sg:hair:B*} {sg:hair:-b*, -g*}", "{sg:hair:-red}"),
    ("a {sg:hair:Nope} b {sg:nothing} c", "{sg:nothing}"),
    ("{SGD:Hair : green , red }", "{sgd:hair:red,green}"),
    ("{sg:scene}", "{sg:scene}"),
    ("{sg:scene:loop}", ""),
    ("{sg:пейзаж} {sgd:ПЕЙЗАЖ}", ""),
    ("{sg:pose}, {sg:hair:pink}", "{sg:pose}"),
    ("a {red|blue} dress, {2$$a|b|c}, {1-3$$ and $$a|b|c|d}, {-2$$x|y|z}, {2-$$x|y|z}", "{lowres|blurry}"),
    ("{0.5::a|2::b|0::never}, {0::never|always}, {3$$a}, {$$a|b}, {5$$a|b}", ""),
    (u"{٣$$a|b|c|d} {١.٥::a|b} {२-$$x|y}", ""),
    ("\\{kept\\} {unclosed", "{a|{b|c}} {a|b|}"),
    ("__pets__, __PETS__, __people/*__, __people/far/*__, __nosuch__, __empty__", "__comments__"),
    ("{__pets__} {2$$__colours__} __season__ __loop__", "__bom__"),
    ("__animals__ __Animals__ a___b__ ___pets__ __pets___", ""),
    ("{sg:hair} __pets__ {red|{sg:scene}}", "{sg:hair} {lowres|blurry}"),
    ("{sg:hair:{a|b}} {sgd:hair:Red} {sgd:hair:red }", ""),
    ("no tokens at all", "but {one|two} here"),
    # A pack after an @: that pack alone. One that is not there draws nothing, as a category that is not.
    ("{sg:hair@one}, {SG: Hair @ TWO.CSV }, {sg:hair@none}, {sg:nothing@one}", "{sg:hair@one}"),
    ("{sgd:hair@one} {sgd:hair@one} {sgd:hair@two} {sgd:hair}", "{sgd:hair@two}"),
    ("{sg:hair@one:-red,-b*} {sg:hair@two:pink} {sg:hair@two:green} {sg:scene@one}", ""),
    (u"{\u017fg:hair} {sGd:hair} {sg:HAIR:BLUE*}", ""),
    ("{99999999999999999999999$$a|b} {1e5::a|b} {2$$ | $$a|b} {2$$, {x} $$a|b} {\x1c2\x1c$$a|b|c}", ""),
    ("{1-$$a|b|c} {3-1$$a|b|c} {0$$a|b} {0-0$$a|b} {-$$a|b}", "{  2  -  3  $$a|b|c|d}"),
    ("{|} {||} {a|} {} {{}} {\\{a|b\\}} \\", "{a\\|b|c}"),
]
FRAGMENTS = ["{sg:hair}", "{sgd:hair}", "{sg:scene}", "{sg:hair:b*}", "{sgd:hair:-red}", "{sg:pose}", "{sg:none}", "{red|blue}",
             "{2$$a|b|c}", "{1-2$$ and $$x|y|z}", "{3::p|q}", "__pets__", "__colours__", "__season__", "__people/*__", "{__pets__}",
             "\\{", "{", "}", "|", "__", "word", ", ", " "]
SEEDS = [0, 7, 50, 2 ** 31 - 1, 2 ** 40 + 3, 2 ** 53 + 1, 2 ** 64 - 2]


def has_tokens(request):
    """web.has_tokens as it was."""
    given = request.get("regions") or {}
    texts = [request.get("prompt"), request.get("negative")] + list(given.get("prompts") or []) + list(given.get("negatives") or [])
    return any(wildcards.has_tokens(text) or wildcards.has_variants(text) for text in texts)


def engine_drawn(works, request, seed, index):
    """Works._drawn as it was: the rule."""
    if not has_tokens(request):
        return request
    by_category = works.cards.by_category()
    lists = works.wildcard_lists()

    def draw(text, against):
        text = wildcards.expand(str(text or ""), lists, seed, index)
        against = wildcards.expand(str(against or ""), lists, seed, index, "negative")
        words, picks = wildcards.resolve(str(text or ""), by_category, "prompt", seed, index)
        negative, _ = wildcards.resolve(str(against or ""), by_category, "negative_prompt", seed, index, paired=picks)
        return words, negative, [{"category": wildcards.candidates_of(key[1], by_category)[0], "name": card["name"], "source": card["source"]} for key, card in picks]

    prompt, negative, drawn = draw(request.get("prompt"), request.get("negative"))
    made = dict(request, prompt=prompt, negative=negative)
    given = request.get("regions")
    if given:
        prompts, negatives = [], []
        for number, text in enumerate(given["prompts"]):
            words, against, picks = draw(text, given["negatives"][number])
            prompts.append(words)
            negatives.append(against)
            drawn.extend(dict(pick, region=number) for pick in picks)
        made["regions"] = dict(given, prompts=prompts, negatives=negatives)
    made["drawn"] = drawn
    return made


def engine_job(works, kind, request, total):
    """What the engine made of a job's request, as the server is to hand it over now."""
    if kind == "matrix":
        return dict(request, cells=[engine_drawn(works, cell, int(cell["seed"]), 0) for cell in request["cells"]])  # one draw for the whole plot
    if kind in ("sheet", "like") and has_tokens(request):
        seed = int(request["seed"])
        # With a variation it is the variation seed that counts up, as in a batch.
        counts = "seed" if request.get("variation") is None else "subseed"
        return dict(request, cells=[engine_drawn(works, dict(request, **{counts: seeds.after(int(request[counts]), index)}), seed, index) for index in range(total)])
    return request


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(text)


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-expand-")
        self.styles = os.path.join(self.root, "styles")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        for name, text in PACKS.items():
            write(os.path.join(self.styles, name), u"﻿" + text)
        for name, text in LISTS.items():
            write(os.path.join(self.engine_folder, "wildcards", name), text)
        # Too big a list is left out, as the engine leaves it.
        write(os.path.join(self.engine_folder, "wildcards", "huge.txt"), u"x\n" * (1024 * 1024 + 1))
        for name, text in ADDON.items():
            write(os.path.join(self.engine_folder, "addons", "extra-lists", name), text)
        write(os.path.join(self.engine_folder, "addons.json"), json.dumps({"on": ["extra-lists"]}))
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(FakeHost(), self.engine_folder, self.styles)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.server_folder, "--code", REPO, "--styles", self.styles],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def tearDown(self):
        self.process.kill()
        self.process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        if isinstance(self.works.queue, jobs.ServerQueue):
            self.works.queue.close()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def worker(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        request.add_header("x-nyxd-worker-key", KEY)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def handed(self, kind, request, total):
        """The request of a job as the engine gets it back from the server."""
        status, answer = self.worker("POST", "/worker/jobs", {"kind": kind, "request": request, "total": total})
        self.assertEqual(status, 200, answer)
        status, answer = self.worker("GET", "/worker/jobs/next")
        self.assertEqual((status, answer["job"]["id"], answer["job"]["kind"]), (200, answer["job"]["id"], kind))
        return answer["job"]["request"]

    def same(self, kind, request, total, where):
        made = self.handed(kind, request, total)
        self.assertEqual(json.dumps(made, ensure_ascii=False), json.dumps(engine_job(self.works, kind, request, total), ensure_ascii=False),
                         where)
        return made


def sheet(prompt, negative, seed, **more):
    return dict({"prompt": prompt, "negative": negative, "seed": seed, "width": 512, "height": 640, "cfg": 5.0, "sheet": "s" * 32,
                 "own": {"prompt": prompt, "negative": negative}}, **more)


class SheetTest(Both):
    def test_every_word_and_seed_draws_as_the_engine_drew(self):
        for prompt, negative in WORDS:
            for seed in SEEDS:
                # Seven pictures: past a deck of four, so its second run (and the seam rule) is met.
                made = self.same("sheet", sheet(prompt, negative, seed), 7, (prompt, negative, seed))
                if has_tokens(sheet(prompt, negative, seed)):
                    self.assertEqual([cell["seed"] for cell in made["cells"]], [seeds.after(seed, index) for index in range(7)])
                    self.assertTrue(all("{sg" not in cell["prompt"].lower() for cell in made["cells"]), prompt)
                else:
                    self.assertNotIn("cells", made)

    def test_words_put_together_at_random_draw_as_the_engine_drew(self):
        import random

        rng = random.Random(20261213)
        for case in range(300):
            prompt = "".join(rng.choice(FRAGMENTS) for _ in range(rng.randint(1, 8)))
            negative = "".join(rng.choice(FRAGMENTS) for _ in range(rng.randint(0, 3)))
            self.same("sheet", sheet(prompt, negative, rng.randrange(0, 2 ** 32)), rng.randint(1, 6), (case, prompt, negative))

    def test_regions_draw_each_part_and_list_its_cards(self):
        regions = {"prompts": ["red, {sg:hair}", "{sgd:hair} and __pets__", "plain"], "negatives": ["{sg:hair}", "", "{a|b}"],
                   "ratios": [1, 1, 1], "cards": [[], [], []]}
        for seed in SEEDS:
            made = self.same("sheet", sheet("2girls, {sg:scene}", "{sg:scene}", seed, regions=regions), 5, seed)
            regions_of = [[pick.get("region") for pick in cell["drawn"]] for cell in made["cells"]]
            # The sheet's own cards first (one, or two where the park's words draw hair), then each part's.
            self.assertTrue(all(numbers == sorted(numbers, key=lambda one: -1 if one is None else one) and None in numbers and 0 in numbers
                                and 1 in numbers and 2 not in numbers for numbers in regions_of), regions_of)
        # Only a region draws: the sheet is drawn all the same, its own words kept.
        made = self.same("sheet", sheet("2girls", "", 3, regions=dict(regions, prompts=["a", "{sg:hair}", "b"])), 3, "region only")
        self.assertEqual({cell["prompt"] for cell in made["cells"]}, {"2girls"})

    def test_a_sheet_like_a_picture_and_counts_at_the_edges(self):
        self.same("like", sheet("{sg:hair}", "", 9, parent="p" * 32, variation=0.4, subseed=12), 4, "like")
        # [GEN-232] Each picture had a composition of its own and all the same variation seed.
        made = self.same("sheet", sheet("a {red|blue} hat", "", 9, variation=0.4, subseed=12), 3, "a variation in the form")
        self.assertEqual([(cell["seed"], cell["subseed"]) for cell in made["cells"]], [(9, 12), (9, 13), (9, 14)])
        made = self.same("sheet", sheet("{sg:hair}", "", 9), 0, "no pictures")
        self.assertEqual(made["cells"], [])
        made = self.handed("sheet", sheet("{sg:hair}", "", 9), -3)
        self.assertEqual(made["cells"], [])
        self.same("sheet", sheet("{sg:hair}", "", 9), 40, "many pictures")
        # A seed given as a float is the int the engine read.
        self.same("sheet", sheet("{sg:hair}", "", 9.0), 2, "float seed")

    def test_jobs_of_other_kinds_and_words_that_draw_nothing_are_left_alone(self):
        plain = sheet("a cat, \\{not a variant\\}, {sg:", "", 4)
        self.assertEqual(self.handed("sheet", plain, 3), plain)
        for kind in ("finish", "repaint", "card_pictures", "video"):
            asked = sheet("{sg:hair} {a|b} __pets__", "", 4)
            self.assertEqual(self.handed(kind, asked, 2), asked, kind)

    def test_odd_requests_are_taken_and_drawn_as_far_as_they_go(self):
        # Words that are not text are the text Python makes of them; regions that are not what a
        # cleaned request has are left as they are.
        made = self.handed("sheet", {"prompt": 5, "negative": None, "seed": "x", "regions": {"prompts": "{a|b}"}}, 1)
        self.assertNotIn("cells", made)
        made = self.handed("sheet", {"prompt": "{sg:hair}", "seed": None, "regions": []}, 2)
        self.assertEqual([cell["seed"] for cell in made["cells"]], [0, 1])
        self.assertEqual(self.worker("POST", "/worker/jobs", {"kind": "sheet", "request": "not an object", "total": 1})[0], 400)


class MatrixTest(Both):
    def test_each_cell_draws_with_its_own_seed(self):
        cells = []
        for number, (prompt, negative) in enumerate(WORDS):
            cells.append(sheet(prompt, negative, SEEDS[number % len(SEEDS)], axes={"x": number}))
        made = self.same("matrix", {"sheet": "m" * 32, "cells": cells}, len(cells), "matrix")
        self.assertEqual([("drawn" in cell) for cell in made["cells"]], [has_tokens(cell) for cell in cells])

    def test_the_cells_of_a_plot_differ_by_their_axes_alone(self):
        """[PLOT-004] A random style, a variant or a list was drawn anew for every cell of a plot, so its columns differed by the draw as well."""
        cells = [sheet("{sg:hair}, 1girl", "", 11, matrix={"x": x, "y": y, "z": z, "xs": ["1", "2", "3"], "ys": ["a", "b"], "zs": ["i", "ii"]})
                 for z in range(2) for y in range(2) for x in range(3)]
        whole = self.same("matrix", {"sheet": "m" * 32, "cells": cells}, len(cells), "matrix")["cells"]
        some = self.same("matrix", {"sheet": "m" * 32, "cells": [cells[4], cells[11]]}, 2, "matrix")["cells"]
        self.assertEqual([cell["prompt"] for cell in some], [whole[4]["prompt"], whole[11]["prompt"]])
        self.assertEqual(len(set(cell["prompt"] for cell in whole)), 1)
        words, against = "{sg:hair}, {day|night|dawn} __pets__", "{fog|rain}"
        plot = lambda values: self.same("matrix", {"sheet": "m" * 32, "cells": [  # noqa: E731
            sheet(prompt, against, seed, matrix={"x": x, "y": 0, "xs": ["v"] * len(values), "ys": []}) for x, (prompt, seed) in enumerate(values)]}, len(values), "matrix")["cells"]
        # The first picture of a plain batch of that seed has the same words.
        plain = self.same("sheet", sheet(words, against, 11), 1, "sheet")["cells"][0]
        self.assertEqual(set((cell["prompt"], cell["negative"]) for cell in plot([(words, 11)] * 8)), {(plain["prompt"], plain["negative"])})
        # A Seed axis draws anew for each seed; an axis of words adds its own to the same draw.
        self.assertGreater(len(set(cell["prompt"] for cell in plot([(words, seed) for seed in range(12)]))), 3)
        self.assertEqual([cell["prompt"] for cell in plot([(words, 11), (words + ", harbour", 11)])], [plain["prompt"], plain["prompt"] + ", harbour"])

    def test_a_matrix_of_odd_cells(self):
        made = self.handed("matrix", {"sheet": "m" * 32, "cells": ["not a cell", {"prompt": "{sg:hair}"}, None]}, 3)
        self.assertEqual(made["cells"][0], "not a cell")
        self.assertEqual(made["cells"][2], None)
        self.assertEqual(made["cells"][1]["drawn"][0]["category"], "hair")
        self.assertNotIn("cells", self.handed("matrix", {"sheet": "m" * 32}, 0))


class WholeWayTest(Both):
    """The engine asks for the sheet, the server draws it, the engine makes the cells."""

    def make(self, request, count):
        self.works.queue = jobs.ServerQueue("http://127.0.0.1:%d" % self.port, KEY, self.works._run)
        status, answer = self.works.answer_sheet({"request": dict(request, count=count, width=256, height=320)})
        self.assertEqual(status, 200, answer)
        end = time.time() + 60
        while time.time() < end:
            sheets = self.works.answer_library()[1]["sheets"]
            if sheets and len(sheets[0]["pictures"]) == count:
                return sheets[0]["pictures"]
            time.sleep(0.05)
        self.fail("the sheet was not made")

    def test_each_picture_of_a_sheet_draws_its_own_cards(self):
        pictures = self.make({"prompt": "1girl, {sgd:hair}", "negative": "lowres, {sgd:hair}", "seed": 50}, 3)
        drawn_names = sorted(picture["params"]["drawn"][0]["name"] for picture in pictures)
        self.assertEqual(len(set(drawn_names)), 3)                                        # a deck: each once
        for picture in pictures:
            params = picture["params"]
            card = self.works.cards.get(params["drawn"][0]["source"], params["drawn"][0]["name"])
            self.assertEqual(params["prompt"], "1girl, " + card["prompt"])
            self.assertEqual(params["negative"], "lowres, " + card["negative"])
            self.assertEqual(params["own"]["prompt"], "1girl, {sgd:hair}")                # the words as written
            self.assertNotIn("cells", params)
        self.assertEqual(sorted(picture["params"]["seed"] for picture in pictures), [50, 51, 52])

    def test_each_picture_draws_its_own_variant_and_list_line(self):
        self.assertEqual(self.works.answer_options()[1]["wildcards"]["lists"]["pets"], 3)
        pictures = self.make({"prompt": "a __pets__, {red|blue|green} {sg:hair}", "negative": "{lowres|blurry}", "seed": 50}, 6)
        prompts = [picture["params"]["prompt"] for picture in pictures]
        self.assertTrue(all("{" not in one and "__" not in one and " hair" in one for one in prompts), prompts)
        self.assertGreater(len(set(prompts)), 1)
        self.assertEqual({picture["params"]["negative"] for picture in pictures} - {"lowres", "blurry"}, set())
        self.assertEqual(pictures[0]["params"]["own"]["prompt"], "a __pets__, {red|blue|green} {sg:hair}")

    def test_the_cards_and_tokens_of_a_region_reach_that_region_only(self):
        regions = {"prompts": ["red hair", "blue hair, {sg:scene:night}"], "negatives": ["", "short hair"], "ratios": [1, 1],
                   "cards": [[{"source": "two.csv", "name": "POSE_Sit"}, {"source": "two.csv", "name": "nope"}], []]}
        pictures = self.make({"prompt": "2girls", "seed": 3, "regions": regions}, 3)
        for picture in pictures:
            given = picture["params"]["regions"]
            self.assertEqual(given["prompts"], ["red hair, sitting", "blue hair, night"])
            # The part's negative has no token of its own: the night's card adds nothing to it.
            self.assertEqual(given["negatives"], ["standing", "short hair"])
            self.assertEqual(given["own"], {"prompts": ["red hair", "blue hair, {sg:scene:night}"], "negatives": ["", "short hair"]})
            self.assertEqual(picture["params"]["drawn"], [{"category": "scene", "name": "SCENE_Night", "source": "one.csv", "region": 1}])

    def test_a_sheet_that_draws_nothing_is_made_in_one_go(self):
        pictures = self.make({"prompt": "a cat", "seed": 5}, 3)
        self.assertEqual(sorted(picture["params"]["seed"] for picture in pictures), [5, 6, 7])
        self.assertTrue(all("drawn" not in picture["params"] for picture in pictures))


if __name__ == "__main__":
    unittest.main()
