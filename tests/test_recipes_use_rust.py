"""A recipe made ready for this host by the app's server (app/server/src/using.rs,
POST /recipes/use) answers as Works.answer_recipe_use does, notes word for word, and takes a
recipe's look into looks.json as Looks.take_in does. The engine and the server work on two copies
of one data folder: packs, reference cards, looks, LUTs (taken in and an add-on's .cube files),
names.json and recipes of every kind; the stub engine gives the server the engine's host facts.
The LUT ids of .cube files (luts.read_cube, content_id) are held apart on files of every kind.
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

from test_adjust_rust import CHECK  # noqa: E402
from test_host_facts import Engine, Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, setUpModule as build_serve  # noqa: E402
from test_adjust_rust import setUpModule as build_check  # noqa: E402
from test_settings_rust import post  # noqa: E402

from nyxdiffusion import adjust, luts, recipes, web  # noqa: E402

KEY = "the-key"
HEX = ["0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"]
PACK = (u"﻿name,prompt,negative_prompt,description,category\r\n"
        u"\"STYLE_Ink_Wash\",\"ink, {prompt}\",\"blur\",\"An ink look\",\"Looks\"\r\n"
        u"\"light_soft_glow\",\"glow\",\"\",\"\",\"\"\r\n"
        u"\"Тёмный_Лес\",\"лес.\",\"\",\"\",\"Пейзаж\"\r\n")
MINE = {"STYLE_Ink_Wash": ("ink, {prompt}", "blur", "Ink Wash"), "light_soft_glow": ("glow", "", "soft glow"),
        u"Тёмный_Лес": (u"лес.", "", u"Лес")}


def setUpModule():
    build_serve()
    build_check()


def cube(size=2, kind="3D", head="", body_format="%.6f %.6f %.6f", tail=""):
    rows = []
    if kind == "3D":
        for b in range(size):
            for g in range(size):
                for r in range(size):
                    rows.append(body_format % (r / (size - 1.0), g / (size - 1.0), b / (size - 1.0)))
    else:
        for i in range(size):
            value = i / (size - 1.0)
            rows.append(body_format % (value, value * 0.9, value * 0.8))
    return ("%sLUT_%s_SIZE %d\n%s\n%s" % (head, kind, size, "\n".join(rows), tail)).encode("utf-8")


# .cube files of an add-on: (file name, bytes). Each is read by both or refused by both.
CUBES = [
    ("plain.cube", cube()),
    ("titled.cube", cube(head='TITLE "Warm # glow"\n# a comment\n')),
    ("one_d.cube", cube(size=5, kind="1D")),
    ("domain.cube", cube(head="DOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 2\n")),
    ("range.cube", cube(head="LUT_3D_INPUT_RANGE 0.0 1.5\n")),
    ("bom crlf.cube", b"\xef\xbb\xbf" + cube().replace(b"\n", b"\r\n")),
    ("odd numbers.cube", cube(body_format="%.3e  %+.4f\t%.1f  # row", head="LUT_IN_VIDEO_RANGE\n")),
    ("underscores.cube", b"LUT_3D_SIZE 2\n" + b"\n".join(b"0 0 1_0" for _ in range(8))),
    ("size three.cube", cube(size=3)),
    ("size float.cube", cube().replace(b"LUT_3D_SIZE 2", b"LUT_3D_SIZE 2.0")),
    # Refused, by both.
    ("size inf.cube", cube().replace(b"LUT_3D_SIZE 2", b"LUT_3D_SIZE inf")),
    ("size half.cube", cube().replace(b"LUT_3D_SIZE 2", b"LUT_3D_SIZE 2.5")),
    ("size one.cube", cube().replace(b"LUT_3D_SIZE 2", b"LUT_3D_SIZE 1")),
    ("both sizes.cube", b"LUT_1D_SIZE 2\n" + cube()),
    ("no size.cube", b"0 0 0\n1 1 1\n"),
    ("rows short.cube", cube()[:-20]),
    ("a word.cube", cube().replace(b"1.000000 1.000000 1.000000", b"1 one 1")),
    ("nan.cube", cube().replace(b"1.000000 1.000000 1.000000", b"1 nan 1")),
    ("domain upside.cube", cube(head="DOMAIN_MIN 1 0 0\nDOMAIN_MAX 0 1 1\n")),
    ("not utf8.cube", b"LUT_3D_SIZE 2\n\xff\xfe\n"),
    ("empty.cube", b""),
    ("hex.cube", cube().replace(b"0.000000 0.000000 0.000000", b"0x0 0 0")),
    ("double underscore.cube", b"LUT_3D_SIZE 2\n" + b"\n".join(b"0 0 1__0" for _ in range(8))),
    ("leading underscore.cube", b"LUT_3D_SIZE 2\n" + b"\n".join(b"0 0 _1" for _ in range(8))),
    ("trailing underscore.cube", b"LUT_3D_SIZE 2\n" + b"\n".join(b"0 0 1_" for _ in range(8))),
    ("underscore exponent.cube", b"LUT_3D_SIZE 2\n" + b"\n".join(b"0 0 1e_1" for _ in range(8))),
    ("arabic digit.cube", b"LUT_3D_SIZE 2\n" + "\n".join(u"0 0 \u0661" for _ in range(8)).encode("utf-8")),
    ("size underscore.cube", cube().replace(b"LUT_3D_SIZE 2", b"LUT_3D_SIZE 0_2")),
]


def lut_id(data, name):
    try:
        return luts.content_id(luts.read_cube(data, name))
    except luts.Refused:
        return None


def stack(*steps):
    return {"steps": list(steps)}


def lut_step(lut, name=""):
    return {"op": "lut", "lut": lut, "name": name, "strength": 80}


class UseTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-use-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        self.styles = os.path.join(self.root, "styles")
        os.makedirs(self.styles)
        with io.open(os.path.join(self.styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write(PACK)
        folder = self.engine_folder
        os.makedirs(os.path.join(folder, "references"))
        with io.open(os.path.join(folder, "references", "index.json"), "w", encoding="utf-8") as handle:
            json.dump({"cards": [{"id": HEX[0], "name": "Pose one", "kind": "pose", "created": 1}]}, handle)
        Image.new("RGB", (8, 8)).save(os.path.join(folder, "references", HEX[0] + ".png"))
        with io.open(os.path.join(folder, "names.json"), "w", encoding="utf-8") as handle:
            json.dump({"sampler": {"euler_ancestral": "Euler a", "euler": "Euler", "dpmpp_2m": "DPM++ 2M"},
                       "scheduler": {"karras": "Karras", "simple": "Simple", "normal": "Automatic"}}, handle)
        # LUTs taken in: one with its table, one whose table is gone.
        os.makedirs(os.path.join(folder, "luts"))
        self.own_lut, self.gone_lut = "1111222233334444", "5555666677778888"
        with io.open(os.path.join(folder, "luts", "index.json"), "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "luts": [{"id": self.own_lut, "name": "Own", "kind": "3d", "size": 2, "created": 1},
                                              {"id": self.gone_lut, "name": "Gone", "kind": "3d", "size": 2, "created": 2}]}, handle)
        with open(os.path.join(folder, "luts", self.own_lut + ".npy"), "wb") as handle:
            handle.write(b"x")
        # An add-on that is on, with its .cube files and a recipe; one that is off.
        for addon_id, on in (("lut-pack", True), ("off-pack", False)):
            base = os.path.join(folder, "addons", addon_id)
            os.makedirs(os.path.join(base, "luts"))
            os.makedirs(os.path.join(base, "recipes"))
            with io.open(os.path.join(base, "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
                json.dump({"id": addon_id, "api": 1, "name": addon_id.title()}, handle)
            for name, data in (CUBES if on else [("off.cube", cube(size=4))]):
                with open(os.path.join(base, "luts", name), "wb") as handle:
                    handle.write(data)
            with io.open(os.path.join(base, "recipes", "its.json"), "w", encoding="utf-8") as handle:
                json.dump({"kind": recipes.MARK, "name": "From " + addon_id, "request": {"prompt": "an add-on's", "sampler": "euler"},
                           "look": stack(lut_step(lut_id(cube(), "plain.cube"), "Plain"))}, handle)
        with io.open(os.path.join(folder, "addons.json"), "w", encoding="utf-8") as handle:
            json.dump({"on": ["lut-pack"], "remove": [], "trusted": {}}, handle)
        self.off_lut = lut_id(cube(size=4), "off.cube")
        # Looks already kept: one equal to a recipe's, names a recipe will meet.
        with io.open(os.path.join(folder, "looks.json"), "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "looks": [{"name": "Equal", "stack": stack({"op": "haze", "amount": 30}), "created": 1},
                                               {"name": "Taken", "stack": stack({"op": "haze", "amount": 5}), "created": 2},
                                               {"name": "taken 2", "stack": stack({"op": "haze", "amount": 6}), "created": 3}]}, handle)
        self.ids = self.make_recipes(folder)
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

    # ------------------------------------------------------------ the recipes

    def make_recipes(self, folder):
        """Recipes of every kind, kept as the engine keeps them. Returns their ids by label."""
        kept = recipes.Recipes(os.path.join(folder, "recipes"))
        ink = {"source": "pack.csv", "name": "STYLE_Ink_Wash", "title": "Ink Wash", "category": "Looks", "prompt": "ink, {prompt}", "negative": "blur"}
        glow = {"source": "pack.csv", "name": "light_soft_glow", "title": "soft glow", "category": "LIGHT", "prompt": "glow", "negative": ""}
        changed = dict(glow, prompt="glow, changed")
        gone = {"source": "gone.csv", "name": "mood-calm-sea", "title": "", "category": "mood", "prompt": "calm sea.", "negative": "storm"}
        placeholder = {"source": "gone.csv", "name": "Frame", "title": "A frame", "prompt": "framed {prompt}, gold", "negative": ""}
        forest = {"source": "pack.csv", "name": u"Тёмный_Лес", "title": u"Лес", "category": u"Пейзаж", "prompt": u"лес.", "negative": ""}
        given = {
            "nothing": {"prompt": "a cat"},
            "cards here": {"prompt": "a cat", "negative": "dog", "cards": [ink, glow, forest]},
            "cards not here": {"prompt": "a cat!", "negative": "", "cards": [gone, changed, placeholder, dict(gone, title="Calm sea")]},
            "cards only": {"prompt": "", "negative": "", "cards": [gone, placeholder]},
            "sentence ends": {"prompt": u"Ends with an ellipsis…", "negative": "Done.\")", "cards": [gone]},
            "model loaded by name": {"prompt": "x", "model": "fake-a"},
            "model by file": {"prompt": "x", "model": "sd\\fake-b [0a1b2c3d]"},
            "model other": {"prompt": "x", "model": "fake-b"},
            "model missing": {"prompt": "x", "model": "sd\\missing.safetensors [ffff0000]"},
            "model missing like loaded": {"prompt": "x", "model": "other\\fake-a"},
            "model empty": {"prompt": "x", "model": ""},
            "samplers named otherwise": {"prompt": "x", "sampler": "euler_ancestral", "scheduler": "karras"},
            "samplers by label": {"prompt": "x", "sampler": "Euler a", "scheduler": "normal"},
            "samplers not here": {"prompt": "x", "sampler": "dpmpp_2m", "scheduler": "exponential"},
            "samplers empty": {"prompt": "x", "sampler": "", "scheduler": ""},
            "mix and switch": {"prompt": "x", "mix": {"model": "fake-b [00ff]", "share": 0.3}, "switch": {"model": "gone.safetensors", "at": 0.6}},
            "mix not a dict": {"prompt": "x", "mix": [1], "switch": {"at": 0.5}},
            "sampling": {"prompt": "x", "sampling": {"freeu": {"b1": 1.3}, "pack:sharp": {"amount": 1}, "nope": {}}},
            "sampling a list": {"prompt": "x", "sampling": [1, 2]},
            "refs and guides": {"prompt": "x", "refs": [{"id": HEX[0], "kind": "pose", "card": "Pose one"}, {"id": HEX[1], "kind": "style", "card": "Lost"},
                                                       {"id": HEX[1], "kind": "pose"}, "a string"],
                                "controls": [{"type": "pose", "ref": HEX[1], "model": "x", "card": ""}]},
            "regions": {"prompt": "x", "regions": {"layout": "columns", "prompts": ["a cat", "a dog."], "negatives": ["no"],
                                                    "cards": [[ink, gone], [placeholder], [glow]]}},
            "regions negatives a string": {"prompt": "x", "regions": {"layout": "rows", "prompts": ["a", "b"], "negatives": "ab", "cards": [[gone], []]}},
            "regions without cards": {"prompt": "x", "regions": {"layout": "rows", "prompts": ["a", "b"]}},
            "regions broken": {"prompt": "x", "regions": {"layout": "nope", "prompts": [5, None], "cards": [[], []]}},
            "numbers": {"prompt": "x", "width": 9000, "height": 64, "steps": 0, "cfg": 99, "seed": 1.5, "count": 0},
        }
        ids = {}
        for label, request in given.items():
            ids[label] = kept.save({"kind": recipes.MARK, "name": label, "request": request})["id"]
        finishes = {"finish upscaler here": {"upscaler": "Lanczos", "scale": 2}, "finish upscaler gone": {"upscaler": "4x-Gone", "scale": 1.5},
                    "finish empty": {}, "finish steps": {"steps": {"face": {"on": False}}, "tiles": True, "detail": True, "upscaler": ""}}
        for label, how in finishes.items():
            ids[label] = kept.save({"kind": recipes.MARK, "name": label, "request": {"prompt": "x"}, "finish": how,
                                    "axes": {"x": {"kind": "cfg", "values": "3, 5"}}})["id"]
        looks = {
            "look new": stack({"op": "haze", "amount": 12}),
            "look equal": stack({"op": "haze", "amount": 30}),
            "Taken": stack({"op": "haze", "amount": 40}),
            "TAKEN": stack({"op": "haze", "amount": 41}),
            # A look has one LUT step at most: one recipe each.
            "lut own": stack(lut_step(self.own_lut, "Own")),
            "lut gone": stack(lut_step(self.gone_lut, "Gone one"), {"op": "haze", "amount": 3}),
            "lut off": stack(lut_step(self.off_lut, "")),
            "lut plain": stack(lut_step(lut_id(CUBES[0][1], "x"), "Plain")),
            "lut underscores": stack(lut_step(lut_id(CUBES[7][1], "x"), "Underscores")),
            "lut domain": stack(lut_step(lut_id(CUBES[3][1], "x"), "")),
            "lut unknown": stack(lut_step("abcdefabcdefabcd", "")),
            "lut none": stack(lut_step("")),
            "lut switched off": stack(dict(lut_step("abcdefabcdefabce", "Off step"), on=False)),
            "n" * 80: stack({"op": "haze", "amount": 50}),
            "Recipe": stack({"op": "haze", "amount": 51}),
            "m" * 39 + " x": stack({"op": "haze", "amount": 52}),
            "m" * 39 + " y": stack({"op": "haze", "amount": 53}),
            "  ": stack({"op": "haze", "amount": 54}),
        }
        for label, look in looks.items():
            ids["look: " + label] = kept.save({"kind": recipes.MARK, "name": label, "request": {"prompt": "x"}, "look": look})["id"]
        return ids

    # ------------------------------------------------------------ the checks

    def looks(self, folder):
        with io.open(os.path.join(folder, "looks.json"), encoding="utf-8") as handle:
            return re.sub(r'"created": [0-9.e+-]+', '"created": 0', handle.read())

    def both(self, body):
        given = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        found = list(post(self.port, "/recipes/use", given))
        try:
            parsed = json.loads(given.decode("utf-8"))
        except ValueError:
            parsed = None
        expected = list(self.works.answer_recipe_use(parsed if isinstance(parsed, dict) else {}))
        for answer in (found, expected):
            # An add-on's recipe without a stamp is stamped when it is read.
            if isinstance(answer[1].get("recipe"), dict) and answer[1]["recipe"].get("addon"):
                answer[1]["recipe"].pop("created", None)
        self.assertEqual(json.dumps(list(found), ensure_ascii=False), json.dumps(list(expected), ensure_ascii=False), given[:300])
        self.assertEqual(self.looks(self.server_folder), self.looks(self.engine_folder), given[:300])
        return found

    def test_every_recipe_as_the_engine_makes_it_ready(self):
        for label, recipe_id in sorted(self.ids.items()):
            status, answer = self.both({"id": recipe_id})
            self.assertEqual(status, 200, label)
        # Used again: a look already kept is not kept twice.
        for label in ("look: look new", "look: Taken", "look: Recipe"):
            self.both({"id": self.ids[label]})
        # The add-ons' recipes.
        for recipe in self.works.recipes.list():
            if recipe.get("addon"):
                self.both({"id": recipe["id"]})

    def test_what_is_no_recipe(self):
        for body in ({}, {"id": ""}, {"id": "nope"}, {"id": None}, {"id": 5}, {"id": [self.ids["nothing"]]}, {"id": "../looks"}):
            self.both(body)
        for raw in (b"", b"[1]", b"null", b"not json"):
            self.both(raw)

    def test_notes_named(self):
        def notes(label):
            return post(self.port, "/recipes/use", json.dumps({"id": self.ids[label]}).encode())[1]["notes"]
        self.assertEqual(notes("cards here"), [])
        self.assertIn("Texts of styles missing from your packs were added directly to the prompt: mood-calm-sea, soft glow, A frame, Calm sea.", notes("cards not here"))
        self.assertIn("The checkpoint missing.safetensors is not here: the one that is loaded is used.", notes("model missing"))
        self.assertEqual(notes("model missing like loaded"), [])
        self.assertEqual(notes("samplers named otherwise"), ["The sampler euler_ancestral is called Euler a here.", "The schedule karras is called Karras here."])
        missing = "Its preset uses the missing LUT “%s”. Import its .cube file under Colour."
        for label, name in (("lut gone", "Gone one"), ("lut off", self.off_lut), ("lut unknown", "abcdefabcdefabcd"),
                            ("lut switched off", "Off step")):
            self.assertEqual(notes("look: " + label), ["Its preset is in Adjust’s presets: %s." % label, missing % name])
        for label in ("lut own", "lut plain", "lut underscores", "lut domain", "lut none"):
            self.assertEqual(notes("look: " + label), ["Its preset is in Adjust’s presets: %s." % label])
        self.assertEqual(notes("look: look equal"), ["Its preset is in Adjust’s presets: Equal."])
        self.assertEqual(notes("look: Taken"), ["Its preset is in Adjust’s presets: Taken 3."])
        self.assertEqual(notes("look: TAKEN"), ["Its preset is in Adjust’s presets: TAKEN 4."])
        # A look's name is cut to adjust.MAX_NAME; a taken long name loses room for " 2".
        self.assertEqual(notes("look: " + "n" * 80), ["Its preset is in Adjust’s presets: %s." % ("n" * adjust.MAX_NAME)])
        self.assertEqual(notes("look: " + "m" * 39 + " x"), ["Its preset is in Adjust’s presets: %s." % ("m" * 39)])
        self.assertEqual(notes("look: " + "m" * 39 + " y"), ["Its preset is in Adjust’s presets: %s 2." % ("m" * 38)])
        self.assertEqual(notes("look: " + "  "), ["Its preset is in Adjust’s presets: Recipe."])
        self.assertEqual(notes("look: Recipe"), ["Its preset is in Adjust’s presets: Recipe 2."])
        self.assertTrue([note for note in notes("finish upscaler gone") if note.startswith("The upscaler 4x-Gone is not here: ")])
        self.assertEqual(notes("finish upscaler here"), [])
        answer = post(self.port, "/recipes/use", json.dumps({"id": self.ids["cards not here"]}).encode())[1]
        # Each card's words after the prompt (after a sentence's end with a space), a {prompt}
        # card around it.
        self.assertEqual(answer["request"]["prompt"], "framed a cat! calm sea. glow, changed, gold, calm sea.")
        self.assertEqual(answer["request"]["negative"], "storm, storm")
        self.assertEqual(answer["request"]["cards"], [])

    def test_a_preset_comes_with_the_way_of_finishing_alone(self):
        """[RECIPE-033] Of a recipe taken in part the preset goes into Adjust only with `Hires fix`."""
        used = lambda parts: post(self.port, "/recipes/use", json.dumps({"id": self.ids["look: look new"], "parts": parts}).encode())[1]["notes"]
        self.assertEqual(used(["seed", "prompt"]), [])
        self.assertEqual(used(["finish"]), ["Its preset is in Adjust’s presets: look new."])

    def test_a_full_looks_file(self):
        full = [{"name": "Look %d" % number, "stack": stack({"op": "haze", "amount": number, "on": number == 30}), "created": number}
                for number in range(1, adjust.MAX_LOOKS + 1)]
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "looks.json"), "w", encoding="utf-8") as handle:
                json.dump({"version": 1, "looks": full}, handle)
        # No room: no note of a look, nothing written; an equal look is still found.
        status, answer = self.both({"id": self.ids["look: look new"]})
        self.assertEqual(answer["notes"], [])
        status, answer = self.both({"id": self.ids["look: look equal"]})
        self.assertEqual(answer["notes"], ["Its preset is in Adjust’s presets: Look 30."])

    def test_a_broken_looks_file(self):
        for raw in ("", "[]", "{\"looks\": 5}", "{\"looks\": [{\"name\": \"\"}, 7, {\"name\": \"Ok\", \"stack\": {\"steps\": []}}]}", "not json"):
            for folder in (self.engine_folder, self.server_folder):
                with io.open(os.path.join(folder, "looks.json"), "w", encoding="utf-8") as handle:
                    handle.write(raw)
            self.both({"id": self.ids["look: look new"]})

    def test_the_server_and_the_engine_take_looks_in_at_once(self):
        """Server and engine write one looks.json at the same time: no look is lost."""
        engine_looks = adjust.Looks(os.path.join(self.server_folder, "looks.json"))
        labels = [label for label in self.ids if label.startswith("look: lut") or label in ("look: look new", "look: Recipe")]
        errors = []

        def server():
            for label in labels:
                status, _answer = post(self.port, "/recipes/use", json.dumps({"id": self.ids[label]}).encode())
                if status != 200:
                    errors.append(status)

        def engine():
            for number in range(len(labels)):
                if engine_looks.take_in("Engine %d" % number, stack({"op": "haze", "amount": 70 + number})) is None:
                    errors.append(number)

        threads = [threading.Thread(target=server), threading.Thread(target=engine)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(120)
        self.assertEqual(errors, [])
        with io.open(os.path.join(self.server_folder, "looks.json"), encoding="utf-8") as handle:
            names = [look["name"] for look in json.load(handle)["looks"]]
        self.assertEqual(len(names), 3 + 2 * len(labels))
        self.assertEqual(len(set(name.casefold() for name in names)), len(names))

    def test_the_lut_ids_of_cube_files(self):
        lines = [{"data": list(data)} for _name, data in CUBES]
        done = subprocess.run([CHECK, "lut"], input="".join(json.dumps(line) + "\n" for line in lines).encode("utf-8"),
                              stdout=subprocess.PIPE, check=True)
        answers = [json.loads(line)["ok"] for line in done.stdout.decode("utf-8").splitlines()]
        expected = [lut_id(data, name) for name, data in CUBES]
        self.assertEqual(answers, expected)
        self.assertEqual(sum(1 for one in expected if one), 12)

    def test_without_the_engine_nothing_is_made(self):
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
            before = self.looks(self.server_folder)
            status, answer = post(port, "/recipes/use", json.dumps({"id": self.ids["look: look new"]}).encode())
            self.assertEqual(status, 502, answer)
            self.assertEqual(self.looks(self.server_folder), before)
        finally:
            alone.kill()
            alone.wait()

    def test_a_page_of_another_origin_is_refused(self):
        before = self.looks(self.server_folder)
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/recipes/use" % self.port,
                                         data=json.dumps({"id": self.ids["look: look new"]}).encode(),
                                         headers={"Origin": "http://evil.example", "Content-Type": "application/json"}, method="POST")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=30)
        self.assertEqual(caught.exception.code, 403)
        self.assertEqual(self.looks(self.server_folder), before)

    def test_the_engine_no_longer_answers_it(self):
        paths = [(route[0], route[1]) for route in web.routes(self.works, {})]
        self.assertNotIn(("POST", "/recipes/use"), paths)


if __name__ == "__main__":
    unittest.main()
