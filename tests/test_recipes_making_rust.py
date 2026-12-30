"""Recipes made by the app's server (app/server/src/making.rs): POST /recipes/save, the way of
working the page has now, and POST /recipes/from, how a picture of the library was made, answer
and write their files as Works.answer_recipe_save and answer_recipe_from do. The engine and the
server work on two copies of one data folder (library, packs, reference cards, settings.json);
the stub engine gives the server the engine's host facts. Only a recipe's id and the time it was
made differ between the two.
"""
import io
import json
import os
import random
import re
import shutil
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

from PIL import Image  # noqa: E402

from test_host_facts import Engine, Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_request_rust import Maker, HOSTS  # noqa: E402
from test_settings_rust import post  # noqa: E402

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "the-key"
HEX = ["0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]
PACK = (u"﻿name,prompt,negative_prompt,description,category\r\n"
        u"\"STYLE_Ink_Wash\",\"ink, {prompt}\",\"blur\",\"An ink look\",\"Looks\"\r\n"
        u"\"light_soft_glow\",\"glow\",\"\",\"\",\"\"\r\n"
        u"\"Тёмный_Лес\",\"лес\",\"\",\"\",\"Пейзаж\"\r\n")
CARDS = [{"source": "pack.csv", "name": "STYLE_Ink_Wash"}, {"source": "pack.csv", "name": "light_soft_glow"},
         {"source": "pack.csv", "name": u"Тёмный_Лес"}]
GONE_CARD = {"source": "gone.csv", "name": "mood-calm-sea"}


def picture(colour=(80, 90, 100)):
    return Image.new("RGB", (40, 48), colour)


def build(folder):
    """A library with pictures of every kind a recipe is made from. Returns their ids."""
    library = Library(folder)
    ids = {}
    base = {"negative": "blurry", "steps": 20, "sampler": "Euler a", "scheduler": "Karras", "cfg": 5.0, "model": "fake-b"}
    # Words and cards apart (own), with regions written apart and cards per part.
    ids["own"] = library.add(picture(), dict(base, prompt="ink, a lighthouse, glow", seed=7,
                                             own={"prompt": "a lighthouse", "negative": "people"}, cards=CARDS[:2] + [GONE_CARD],
                                             regions={"layout": "columns", "prompts": ["ink, a cat", "a dog"], "negatives": ["", "x"],
                                                      "cards": [[CARDS[0]], [GONE_CARD]], "own": {"prompts": ["a cat", "a dog"], "negatives": ["", "y"]}},
                                             refs=[{"id": HEX[0], "kind": "pose", "weight": 0.8}, {"id": "missing", "kind": "style"}]),
                               "sheet-a")["id"]
    # The whole prompt only (made like another): no cards apart, regions without own.
    ids["plain"] = library.add(picture(), dict(base, prompt="a plain picture", seed=12345678901, cards=CARDS[:1],
                                               regions={"layout": "rows", "prompts": ["a", "b"], "cards": [[CARDS[0]], []]}), "sheet-a")["id"]
    # A seed of every kind, and none.
    ids["float seed"] = library.add(picture(), dict(base, prompt="p", seed=1.5), "sheet-b")["id"]
    ids["no seed"] = library.add(picture(), dict(base, prompt="p"), "sheet-b")["id"]
    ids["no model"] = library.add(picture(), {"prompt": u"кот \U0001F30A", "seed": -1}, "sheet-b")["id"]
    # Finished, then graded by Adjust (the newest clean version), then lettered.
    draft = ids["finished"] = library.add(picture(), dict(base, prompt="to finish", seed=3, own={"prompt": "to finish"}), "sheet-c")["id"]
    library.mark(draft, {"picked": True})
    final = library.add(picture(), dict(base, prompt="p", finish={"scale": 1.75, "upscaler": "Lanczos", "tiles": True, "own": ["scale"]}),
                        "x", parent=draft, kind="final", made_from=draft)["id"]
    ids["final"] = final
    graded = library.add(picture(), dict(base, prompt="p", fixed="adjust",
                                         adjust={"from": final, "look": "Warm", "stack": {"steps": [{"op": "haze", "amount": 20}]}}),
                         "x", parent=draft, kind="final", made_from=final)["id"]
    ids["graded"] = graded
    ids["lettered"] = library.add(picture(), dict(base, prompt="p", fixed="letter"), "x", parent=draft, kind="final", made_from=graded)["id"]
    # Finished twice: the later way counts. A final without a way of finishing is not one.
    twice = ids["twice"] = library.add(picture(), dict(base, prompt="twice", seed=4), "sheet-d")["id"]
    library.mark(twice, {"picked": True})
    library.add(picture(), dict(base, prompt="p", finish={"scale": 1.5}), "x", parent=twice, kind="final", made_from=twice)
    library.add(picture(), dict(base, prompt="p", finish={"scale": 2.5, "upscaler": "Gone upscaler"}), "x", parent=twice, kind="final", made_from=twice)
    ids["past"] = library.add(picture(), dict(base, prompt="p", fixed="repaint"), "x", parent=twice, kind="final", made_from=twice)["id"]
    # Graded, but the grade is no dict; and a grade not by Adjust.
    odd = ids["odd grade"] = library.add(picture(), dict(base, prompt="odd", seed=5), "sheet-e")["id"]
    library.mark(odd, {"picked": True})
    library.add(picture(), dict(base, prompt="p", fixed="adjust", adjust=[1, 2]), "x", parent=odd, kind="final", made_from=odd)
    other = ids["other grade"] = library.add(picture(), dict(base, prompt="other", seed=6), "sheet-e")["id"]
    library.mark(other, {"picked": True})
    library.add(picture(), dict(base, prompt="p", fixed="anatomy", adjust={"stack": {"steps": []}}), "x", parent=other, kind="final", made_from=other)
    # A variant (not a draft): its draft is the one the recipe is of.
    ids["variant"] = library.add(picture(), dict(base, prompt="p", fixed="anatomy"), "x", parent=ids["plain"], kind="variant")["id"]
    library.close()
    return ids


def without_stamps(value):
    """An answer without what is the server's or the engine's own: recipe ids and the times they
    were made."""
    if isinstance(value, dict):
        return dict((key, without_stamps(item)) for key, item in value.items() if key not in ("id", "created"))
    if isinstance(value, list):
        return [without_stamps(item) for item in value]
    return value


def without_pictures(answer):
    """A recipe answer of the server without what only the server adds: each listed recipe's
    `pictures` (ids of pictures made from it, from the library), checked to be a list of ids."""
    if isinstance(answer, dict) and isinstance(answer.get("recipes"), list):
        for recipe in answer["recipes"]:
            if isinstance(recipe, dict):
                pictures = recipe.pop("pictures")
                recipe.pop("needs", None)  # which of its files are here (recipe_files.rs)
                assert isinstance(pictures, list) and len(pictures) <= 4 and all(isinstance(one, str) for one in pictures), pictures
    return answer


def files(folder):
    """The recipe files of a data folder, oldest first, each with its time made taken out."""
    recipes = os.path.join(folder, "recipes")
    names = sorted(os.listdir(recipes)) if os.path.isdir(recipes) else []
    made = []
    for name in names:
        with open(os.path.join(recipes, name), "rb") as handle:
            data = handle.read().decode("utf-8")
        created = json.loads(data)["created"]
        made.append((created, re.sub(r'"created": [0-9.e+-]+', '"created": 0', data)))
    return [data for _, data in sorted(made)]


class MakingTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-making-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        self.styles = os.path.join(self.root, "styles")
        os.makedirs(self.styles)
        with io.open(os.path.join(self.styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write(PACK)
        self.ids = build(self.engine_folder)
        refs = os.path.join(self.engine_folder, "references")
        os.makedirs(refs)
        with io.open(os.path.join(refs, "index.json"), "w", encoding="utf-8") as handle:
            json.dump({"cards": [{"id": HEX[0], "name": "Pose one", "kind": "pose", "created": 1},
                                 {"id": HEX[1], "name": None, "created": 2}]}, handle)
        for card_id in HEX[:2]:
            picture().save(os.path.join(refs, card_id + ".png"))
        with io.open(os.path.join(self.engine_folder, "settings.json"), "w", encoding="utf-8") as handle:
            json.dump({"prompt": "last", "count": 3, "finish": {"scale": 2.0}}, handle)
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(Host(), self.engine_folder, self.styles)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.server_folder, "--code", REPO, "--styles", self.styles],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
        self.engine.shutdown()
        self.engine.server_close()
        self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def both(self, path, body, answer):
        given = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        status, found_answer = post(self.port, path, given)
        found = (status, without_pictures(found_answer))
        try:
            parsed = json.loads(given.decode("utf-8"))
        except ValueError:
            parsed = None
        expected = answer(parsed if isinstance(parsed, dict) else {})
        self.assertEqual(json.dumps(without_stamps(list(found)), ensure_ascii=False),
                         json.dumps(without_stamps(list(expected)), ensure_ascii=False), "%s %s" % (path, given[:1500]))
        self.assertEqual(files(self.server_folder), files(self.engine_folder), "files after %s %s" % (path, given[:300]))
        return found

    # ------------------------------------------------------------ save

    def requests(self, seed, count):
        """Requests of every kind: as the form sends them, odd, and the generator's own."""
        rng = random.Random(seed)
        maker = Maker(seed, HOSTS["rich"])
        facts = json.loads(json.dumps(self.works.host_facts()))
        made = []
        for number in range(count):
            if number % 3 == 0:
                made.append(maker.request(facts))
                continue
            given = {"prompt": rng.choice(["a cat", "", u"кот, \U0001F30A", "x" * 30000, 5, None]),
                     "negative": rng.choice(["blurry", "", None]),
                     "width": rng.choice([896, 1024, 63, 9000, "wide", None]), "height": rng.choice([1152, 512, -1]),
                     "steps": rng.choice([25, 0, 151, 2.5]), "cfg": rng.choice([5, 5.0, 31, "x"]), "seed": rng.choice([-1, 7, 2 ** 40, 1.5, None]),
                     "count": rng.choice([1, 4, 99, None]), "sampler": rng.choice(["Euler a", "Euler", "dpmpp", ""]),
                     "scheduler": rng.choice(["Karras", "nope"]), "model": rng.choice(["fake-a", "fake-b", "", "missing.safetensors", None]),
                     "cards": rng.sample(CARDS + [GONE_CARD, {"source": "pack.csv", "name": "nope"}, "STYLE_Ink_Wash", 5], rng.randint(0, 5))}
            if rng.random() < 0.6:
                given["refs"] = [{"id": rng.choice(HEX + ["missing"]), "kind": rng.choice(["pose", "character", "style", "nope"]),
                                  "weight": rng.choice([0.5, 1, 3])} for _ in range(rng.randint(0, 3))]
            if rng.random() < 0.4:
                given["regions"] = rng.choice([
                    {"layout": "columns", "prompts": ["a", "b"], "negatives": [""], "cards": [[CARDS[0]], [GONE_CARD, CARDS[2]]]},
                    {"layout": "rows", "prompts": ["a", "b", "c"]}, {"layout": "grid"}, "regions", None, {}])
            if rng.random() < 0.3:
                given["sampling"] = rng.choice([{"freeu": {"b1": 1.3}}, {"nope": {}}, [], None])
            if rng.random() < 0.3:
                given["mix"] = rng.choice([{"model": "fake-a", "share": 0.3}, {"model": "missing"}, None])
                given["switch"] = rng.choice([{"model": "fake-a", "at": 0.7}, {}, 5])
            if rng.random() < 0.3:
                given["controls"] = [{"type": "pose", "ref": rng.choice(HEX + ["missing"]), "model": "x"}]
            made.append(given)
        return made

    def test_saved_as_the_engine_saves_it(self):
        rng = random.Random(3)
        maker = Maker(3, HOSTS["rich"])
        for number, given in enumerate(self.requests(1, 60)):
            body = {"name": rng.choice(["My way", "", u"Мой рецепт", "n" * 200, None, 5, ["x"]]),
                    "note": rng.choice(["a note", "", None, "n" * 1000, 7]),
                    "request": given,
                    "finish": maker.finish(given if isinstance(given, dict) else {}) if number % 2 else rng.choice([None, {}, "x", {"scale": 9}]),
                    "axes": rng.choice([None, {"x": {"kind": "cfg", "values": [3, 5, 7]}}, {"x": {"kind": "seed", "values": []}, "y": 5}, "axes", []])}
            if number % 11 == 0:
                body.pop(rng.choice(["name", "note", "request", "finish", "axes"]))
            self.both("/recipes/save", body, self.works.answer_recipe_save)

    def test_bodies_that_are_no_object(self):
        for raw in (b"", b"not json", b"[1, 2]", b"null", b"5", b'"x"', b"{}", b'{"request": 5}', b'{"request": []}'):
            self.both("/recipes/save", raw, self.works.answer_recipe_save)

    def test_what_is_kept_names_what_it_used(self):
        status, answer = post(self.port, "/recipes/save", json.dumps({"name": "Kept", "request": {
            "prompt": "a cat", "model": "", "cards": [CARDS[0], GONE_CARD], "refs": [{"id": HEX[0], "kind": "pose"}, {"id": HEX[1], "kind": "pose"}]}}).encode())
        self.assertEqual(status, 200)
        request = answer["recipe"]["request"]
        # The loaded checkpoint by its name; the cards whole, the one no pack has left out; the
        # references with their card's name ("" for none).
        self.assertEqual(request["model"], self.works.host.model())
        self.assertEqual([card["name"] for card in request["cards"]], ["STYLE_Ink_Wash"])
        self.assertEqual(request["cards"][0]["prompt"], "ink, {prompt}")
        self.assertEqual([(ref["id"], ref["card"]) for ref in request["refs"]], [(HEX[0], "Pose one"), (HEX[1], "")])
        self.assertEqual(answer["recipes"][0]["name"], "Kept")

    # ------------------------------------------------------------ from

    def test_from_every_picture(self):
        names = [None, "", "Named", 5, u"Из картинки"]
        for number, (label, picture_id) in enumerate(sorted(self.ids.items())):
            body = {"id": picture_id, "name": names[number % len(names)], "note": "from %s" % label}
            self.both("/recipes/from", body, self.works.answer_recipe_from)

    def test_from_what_is_no_picture(self):
        for body in ({}, {"id": ""}, {"id": "nope"}, {"id": None}, {"id": 5}, {"id": [self.ids["own"]]}, {"id": "../library.db"}):
            self.both("/recipes/from", body, self.works.answer_recipe_from)
        for raw in (b"", b"[1]", b"null"):
            self.both("/recipes/from", raw, self.works.answer_recipe_from)

    def test_a_version_made_past_the_hires_fix_has_none_in_its_recipe(self):
        """[RECIPE-031] The picture itself was put on top again, and its recipe held the Hires fix of the version below."""
        twice = self.ids["twice"]
        status, made = post(self.port, "/picture/current", json.dumps({"id": twice}).encode())
        self.assertEqual((status, made["made"]), (200, True))
        of = lambda one: post(self.port, "/recipes/from", json.dumps({"id": one}).encode())[1]["recipe"].get("finish")  # noqa: E731
        self.assertIsNone(of(made["picture"]["id"]))
        self.assertEqual(of(self.ids["final"])["scale"], 1.75)
        self.assertEqual(of(self.ids["graded"])["scale"], 1.75)
        self.assertEqual(of(self.ids["lettered"])["scale"], 1.75)
        self.assertIsNone(of(self.ids["past"]))  # painted on the draft, after a Hires fix

    def test_from_names_what_it_found(self):
        status, answer = post(self.port, "/recipes/from", json.dumps({"id": self.ids["lettered"]}).encode())
        self.assertEqual(status, 200)
        recipe = answer["recipe"]
        # The draft's recipe: its own words, its seed in the name, the form's count, how it was
        # finished, the grade of its newest clean version.
        self.assertEqual((recipe["name"], recipe["request"]["prompt"], recipe["request"]["count"]), ("Seed 3", "to finish", 3))
        self.assertEqual(recipe["finish"]["scale"], 1.75)
        self.assertEqual([step["op"] for step in recipe["look"]["steps"]], ["haze"])
        status, answer = post(self.port, "/recipes/from", json.dumps({"id": self.ids["twice"]}).encode())
        self.assertEqual(answer["recipe"]["finish"]["scale"], 2.5)
        self.assertNotIn("look", answer["recipe"])
        status, answer = post(self.port, "/recipes/from", json.dumps({"id": self.ids["plain"]}).encode())
        self.assertEqual((answer["recipe"]["request"]["prompt"], answer["recipe"]["request"]["cards"]), ("a plain picture", []))
        self.assertNotIn("finish", answer["recipe"])
        status, answer = post(self.port, "/recipes/from", json.dumps({"id": "nope"}).encode())
        self.assertEqual((status, answer), (404, {"error": "That picture is not in the library."}))

    def test_without_the_engine_nothing_is_made(self):
        # A server whose engine never answered (no facts kept from before): 502, no file.
        port = free_port()
        alone = subprocess.Popen([BINARY, "--port", str(port), "--worker", str(free_port()), "--data", self.server_folder,
                                  "--code", REPO, "--styles", self.styles],
                                 env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            end = time.time() + 20
            while time.time() < end:
                try:
                    urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=1).close()
                    break
                except (urllib.error.URLError, OSError):
                    time.sleep(0.05)
            for path, body in (("/recipes/save", {"name": "x", "request": {"prompt": "a"}}), ("/recipes/from", {"id": self.ids["own"]})):
                status, answer = post(port, path, json.dumps(body).encode())
                self.assertEqual(status, 502, answer)
            self.assertEqual(files(self.server_folder), [])
        finally:
            alone.kill()
            alone.wait()

    def test_a_page_of_another_origin_is_refused(self):
        for path in ("/recipes/save", "/recipes/from"):
            request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=b"{}",
                                             headers={"Origin": "http://evil.example", "Content-Type": "application/json"}, method="POST")
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request, timeout=30)
            self.assertEqual(caught.exception.code, 403)
        self.assertEqual(files(self.server_folder), [])

    def test_the_engine_no_longer_answers_them(self):
        paths = [(route[0], route[1]) for route in web.routes(self.works, {})]
        self.assertNotIn(("POST", "/recipes/save"), paths)
        self.assertNotIn(("POST", "/recipes/from"), paths)
        self.assertNotIn(("POST", "/recipes/use"), paths)

if __name__ == "__main__":
    unittest.main()
