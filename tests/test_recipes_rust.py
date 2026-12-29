"""The app's server keeps recipes as the engine's own code does: recipes.rs's clean() is held to
recipes.clean on thousands of generated recipes, and its routes (list, rename, delete, import,
the file to hand out) to Works.answer_recipe* on two copies of one data folder.

What a recipe is made from (save, from) and making one ready for this host (use) stay with the
engine and are tested with it (test_core).
"""
import io
import json
import os
import random
import shutil
import subprocess
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_adjust_rust import CHECK, Maker  # noqa: E402
from test_adjust_rust import setUpModule as build_check  # noqa: E402
from test_library_rust import setUpModule as build_server  # noqa: E402
from test_looks_rust import BRUSH, Both, stack  # noqa: E402

from nyxdiffusion import recipes, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

MARK = recipes.MARK
# The version stands in one place for the test too: a release raises it.
with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app", "src-tauri", "tauri.conf.json"), encoding="utf-8") as _conf:
    VERSION = json.load(_conf)["version"]


def setUpModule():
    build_server()
    build_check()


# Text that json.dumps(ensure_ascii=True) writes longer than it is: each kind of escape.
ODD_TEXT = [u"é", u"\U0001F30A", "\x7f", "\x1f", "\n", '"', "\\", "/", "\t", "\b", "\f", u" ", "~", " ", u"퟿", u""]


# Letters with one escape in ten or so.
TEXT_POOL = ODD_TEXT + list("abcXYZ019 -_") * 12


class RecipeMaker(Maker):
    def text(self, longest):
        roll = self.rng.random()
        if roll < 0.1:
            return self.pick([None, 5, True, [], {"a": 1}])
        if roll < 0.2:
            return self.pick(["", "   ", " 　padded\x1f ", u"фото"])
        size = self.pick([1, 5, longest - 1, longest, longest + 1, longest * 2]) if self.chance(0.5) else self.rng.randint(0, 30)
        return "".join(self.rng.choices(TEXT_POOL, k=max(0, size)))

    def number(self):
        return self.pick([0, 0.0, -0.0, 1, 512, 1.5, 1e-07, 1e16, 123456789012345.6, -3, 2 ** 63, 7.0, True, False, None, "5", [1]])

    def json_value(self, size):
        """A value of about `size` characters as json.dumps writes it."""
        kind = self.pick(["text", "list", "dict", "numbers"])
        if kind == "text":
            return {"t": "".join(self.pick(ODD_TEXT + ["a", "b"]) for _ in range(size // 4))}
        if kind == "numbers":
            return [self.pick([1, 1.5, 1e-07, -0.0, 1e16, True, None]) for _ in range(size // 5)]
        if kind == "list":
            return [{"k": "v" * 3} for _ in range(size // 14)]
        return dict(("k%d" % n, "x") for n in range(size // 11))

    def extra(self, key):
        limit = recipes.MAX_REGIONS if key == "regions" else recipes.MAX_EXTRA
        roll = self.rng.random()
        if roll < 0.15:
            return self.pick([[], {}, "text", 5, None, True])
        if roll < 0.35:
            # Close to the limit: just under, on or just over it.
            made = sized(limit + self.rng.randint(-3, 3), self.pick(ODD_TEXT + ["a"]))
        else:
            made = self.json_value(self.rng.randint(4, 300))
        # Of the kind each extra has, mostly.
        if self.chance(0.2):
            return made
        if key in ("controls", "refs"):
            return [one for one in (made if isinstance(made, list) else [made]) if isinstance(one, dict)]
        if not isinstance(made, dict):
            made = {"n": made}
        if key in ("mix", "switch"):
            made["model"] = self.text(recipes.MAX_FIELD) if self.chance(0.3) else "b.safetensors"
        return made

    def card(self):
        if self.chance(0.1):
            return self.pick([None, "card", 5, {"name": ""}, {"name": 5}, {"title": "no name"}])
        card = {"name": self.text(30) if self.chance(0.3) else "Card_%d" % self.rng.randint(0, 99)}
        for key in recipes.CARD_TEXT[2:] + ("source", "extra"):
            if self.chance(0.5):
                card[key] = self.text(recipes.MAX_TEXT if key in ("prompt", "negative") else recipes.MAX_FIELD)
        if self.chance(0.4):
            card["written"] = self.pick([True, True, False, 1, None])
        return card

    def recipe(self):
        if self.chance(0.02):
            return self.pick([None, [], "recipe", 5, {"kind": "other"}, {"kind": None}, {}])
        given = {"kind": self.pick([MARK, MARK, MARK, recipes.OLD_MARK, "nyxdiffusion-setup"])}
        for key, longest in (("name", recipes.MAX_NAME), ("note", recipes.MAX_NOTE)):
            if self.chance(0.8):
                given[key] = self.text(longest)
        if self.chance(0.7):
            given["created"] = self.number()
        if self.chance(0.9):
            request = {}
            for key in ("prompt", "negative"):
                if self.chance(0.7):
                    request[key] = self.text(recipes.MAX_TEXT)
            for key in recipes.NUMBERS:
                if self.chance(0.4):
                    request[key] = self.number()
            for key in recipes.NAMES:
                if self.chance(0.4):
                    request[key] = self.text(recipes.MAX_FIELD)
            for key in recipes.SET:
                if self.chance(0.4):
                    request[key] = self.pick([self.text(recipes.MAX_FIELD), self.number(), True, False, None, "", 2])
            if self.chance(0.6):
                request["cards"] = [self.card() for _ in range(self.pick([0, 1, 3, 7]))] if self.chance(0.9) else "cards"
            for key in recipes.EXTRAS:
                if self.chance(0.3):
                    request[key] = self.extra(key)
            if self.chance(0.05):
                request["unknown"] = 1
            given["request"] = request if self.chance(0.95) else self.pick(["text", [], None])
        if self.chance(0.4):
            given["look"] = self.stack() if self.chance(0.9) else self.pick(["look", [], None])
        if self.chance(0.4):
            finish = {}
            for key in ("scale", "denoise"):
                if self.chance(0.6):
                    finish[key] = self.number()
            if self.chance(0.5):
                finish["upscaler"] = self.text(recipes.MAX_FIELD)
            for key in ("detail", "tiles", "enlarge_only", "pose"):
                if self.chance(0.5):
                    finish[key] = self.pick([True, False, 1, 0, None, "true"])
            if self.chance(0.6):
                finish["steps"] = dict((self.pick(["face", "hands", "x" * 59, "y" * 61, "y" * 62, u"лицо"]),
                                        self.pick([{"on": self.pick([True, False, 1]), "confidence": self.value(), "strength": self.value()},
                                                   {"confidence": self.pick([0.049, 0.05, 0.955, 0.125, 1e-07, 0.5])}, {}, "on", None]))
                                       for _ in range(self.rng.randint(0, 4))) if self.chance(0.9) else "steps"
            given["finish"] = finish if self.chance(0.95) else self.pick(["finish", [], None])
        if self.chance(0.3):
            axes = {}
            for key in ("x", "y", "z"):
                if self.chance(0.6):
                    axes[key] = self.pick([
                        {"kind": "cfg", "values": self.text(8000)}, {"kind": "lora", "values": "0, 1", "lora": self.text(recipes.MAX_FIELD)},
                        {"kind": "sampling", "values": "off", "which": "one", "option": self.text(recipes.MAX_FIELD), "setting": 5},
                        {"kind": "lora_blocks", "values": "ALL", "lora": "x"}, {"kind": "LoRA", "lora": "x"}, {"kind": self.text(recipes.MAX_FIELD), "values": 5}, {"kind": 5}, {"values": "1"}, "axis"])
            given["axes"] = axes if self.chance(0.95) else "axes"
        if self.chance(0.05):
            given[self.pick(["id", "addon", "run", "version"])] = self.pick(["x", 9, None])
        if self.chance(0.4):
            given["files"] = [self.file() for _ in range(self.pick([0, 1, 4, 70]))] if self.chance(0.95) else self.pick(["files", {}, None])
        if self.chance(0.2):
            given["example"] = self.pick([{"width": self.whole(), "height": self.whole(), "adult": self.pick([True, False, 1]), "data": "AAAA"}, "x", [], {}])
        if self.chance(0.2):
            given["inputs"] = [self.pick([{"for": self.pick(["controls", "refs", "masks", "x", 5]), "at": self.whole(), "data": "AAAA"}, None, 5]) for _ in range(self.pick([1, 3, 12]))]
        if self.chance(0.1):
            given["app"] = self.text(40)
        if self.chance(0.1):
            given["from_file"] = self.sha()
        return given

    def whole(self):
        return self.pick([0, 1, 7, 63, 64, 512, 4096, 4097, 2 ** 53, 2 ** 53 + 1, 2 ** 64, -1, 5.0, True, None, "5"])

    def sha(self):
        return self.pick(["ab" * 32, "AB" * 32, "ab" * 31, "zz" * 32, "ab" * 32 + "\n", 5, None, u"\u212a" * 64])

    def file(self):
        if self.chance(0.1):
            return self.pick([None, 5, [], "x", {"kind": 5, "name": "a"}, {"kind": "checkpoint"}])
        return {"kind": self.pick(["checkpoint", "lora", "vae", "controlnet", "upscaler", "other"]),
                "name": self.pick(["a.safetensors", "C:\\Users\\me\\a.safetensors", "sub/b.pt", "..", "C:x", "x/", "\n", u"\u0444.pt", self.text(recipes.MAX_FIELD)]),
                "size": self.whole(), "sha256": self.sha(),
                "page": self.pick([None, "http://x", {"site": "civitai", "model": self.whole(), "version": self.whole()}, {"site": "x"},
                                   {"site": "huggingface", "repo": self.pick(["a/b", "a", "../b", "a/b/c", "a/b\n", 5]), "file": self.pick(["x.pt", "s/x y.pt", "../x", "/x", "s//x", 5])}])}


def untimed(value):
    """The value with the time of every recipe made just now left out."""
    if isinstance(value, dict):
        return dict((key, 0 if key == "created" and value.get("kind") == MARK else untimed(one)) for key, one in value.items())
    if isinstance(value, list):
        return [untimed(one) for one in value]
    return value


def sized(length, piece):
    """{"t": text} that json.dumps writes `length` characters long, the text made of `piece`
    as far as it goes and of "a" after."""
    room = length - len(json.dumps({"t": ""}))
    step = len(json.dumps(piece)) - 2
    count = max(0, room // step)
    value = {"t": piece * count + "a" * max(0, room - count * step)}
    assert len(json.dumps(value)) == length, (piece, length)
    return value


def engine_clean(given):
    recipe = recipes.clean(given)
    return {"none": True} if recipe is None else {"ok": recipe}


def server_clean(given_list):
    lines = "\n".join(json.dumps(one, allow_nan=False) for one in given_list) + "\n"
    done = subprocess.run([CHECK, "recipe"], input=lines.encode("utf-8"), stdout=subprocess.PIPE, check=True)
    return [json.loads(line) for line in done.stdout.decode("utf-8").split("\n") if line]


def timed(given):
    """Whether a recipe keeps the time it was given (else it is given the time it is read)."""
    created = given.get("created") if isinstance(given, dict) else None
    return isinstance(created, (int, float)) and not isinstance(created, bool) and bool(created)


class CleanTest(unittest.TestCase):
    def compare(self, seed, count):
        maker = RecipeMaker(seed)
        given_list = [maker.recipe() for _ in range(count)]
        kinds = {"ok": 0, "none": 0, "extras": 0, "look": 0}
        for given, mine in zip(given_list, server_clean(given_list)):
            theirs = engine_clean(given)
            kinds["ok" if "ok" in theirs else "none"] += 1
            kinds["extras"] += len([key for key in recipes.EXTRAS if key in (theirs.get("ok") or {}).get("request", {})])
            kinds["look"] += "look" in (theirs.get("ok") or {})
            if not timed(given):
                mine, theirs = untimed(mine), untimed(theirs)
            self.assertEqual(json.dumps(mine, ensure_ascii=False), json.dumps(theirs, ensure_ascii=False),
                             "seed %s, recipe %s" % (seed, json.dumps(given)[:1500]))
        return kinds

    def test_a_recipe_keeps_all_that_was_set(self):
        """[RECIPE-003] Clip skip, the VAE, transparency, seamless tiles and how it is finished were left out of a recipe."""
        request = {"prompt": "a", "clipSkip": 2, "vae": "soft.safetensors", "transparent": True, "seamless": "across"}
        finish = {"scale": 2, "enlarge_only": True, "pose": True, "tiles": True}
        kept = recipes.clean({"kind": MARK, "name": "n", "request": request, "finish": finish})
        for key in ("clipSkip", "vae", "transparent", "seamless"):
            self.assertEqual(kept["request"].get(key), request[key], key)
        for key in ("enlarge_only", "pose", "tiles"):
            self.assertTrue(kept["finish"].get(key), key)
        # What was not set is not there: a recipe of before stays as it was.
        plain = recipes.clean({"kind": MARK, "name": "n", "request": {"prompt": "a", "clipSkip": 0, "vae": "", "transparent": False}, "finish": {"scale": 2}})
        self.assertEqual([key for key in recipes.SET if key in plain["request"]], [])
        self.assertEqual([key for key in ("enlarge_only", "pose") if key in plain["finish"]], [])

    def test_a_fixed_seed(self):
        kinds = self.compare(20261212, 3000)
        self.assertGreater(kinds["ok"], 2000, kinds)
        self.assertGreater(kinds["none"], 100, kinds)
        self.assertGreater(kinds["extras"], 1000, kinds)
        self.assertGreater(kinds["look"], 80, kinds)  # most generated stacks are refused

    def test_a_new_seed(self):
        self.compare(int(time.time() * 1000) % 1000000007, 1000)

    def test_extras_at_their_limit(self):
        """An extra is kept up to exactly its limit of json.dumps's characters: each kind of
        escape counted as json.dumps counts it."""
        given_list = []
        for piece in ODD_TEXT + ["a"]:
            for key, limit in (("sampling", recipes.MAX_EXTRA), ("regions", recipes.MAX_REGIONS)):
                for extra in (-1, 0, 1):
                    given_list.append({"kind": MARK, "created": 1, "request": {key: sized(limit + extra, piece)}})
        found = server_clean(given_list)
        kept = 0
        for given, mine in zip(given_list, found):
            self.assertEqual(json.dumps(mine), json.dumps(engine_clean(given)))
            kept += len(mine["ok"]["request"]) > 3
        # Kept at the limit and under it, left out past it.
        self.assertEqual(kept, len(given_list) * 2 // 3)


def recipe(name, created, **more):
    given = {"kind": MARK, "name": name, "note": "", "created": created, "request": {"prompt": "a cat", "seed": 7, "cfg": 5.0}}
    given.update(more)
    return given


def addon(folder, addon_id, name, on, files):
    place = os.path.join(folder, "addons", addon_id)
    os.makedirs(os.path.join(place, "recipes"))
    with io.open(os.path.join(place, "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
        json.dump({"id": addon_id, "api": 1, "name": name, "version": "1.0"}, handle)
    for file_name, given in files.items():
        with io.open(os.path.join(place, "recipes", file_name), "wb") as handle:
            handle.write(given if isinstance(given, bytes) else json.dumps(given).encode("utf-8"))
    state = os.path.join(folder, "addons.json")
    listed = []
    if os.path.exists(state):
        with io.open(state, encoding="utf-8") as handle:
            listed = json.load(handle)["on"]
    with io.open(state, "w", encoding="utf-8") as handle:
        json.dump({"version": 1, "on": listed + ([addon_id] if on else [])}, handle)


def build(folder):
    kept = recipes.Recipes(os.path.join(folder, "recipes"))
    ids = {}
    ids["old"] = kept.save(recipe("Old one", 100))["id"]
    ids["new"] = kept.save(recipe(u"  Newest фото \U0001F30A ", 300.5, note="n" * 700, look=stack(5, [BRUSH]),
                                  finish={"scale": 1.5, "steps": {"face": {"confidence": 0.3}}}, axes={"x": {"kind": "cfg", "values": "4, 5"}}))["id"]
    ids["same"] = kept.save(recipe("Same time A", 200))["id"]
    ids["same2"] = kept.save(recipe("Same time B", 200))["id"]
    ids["float"] = kept.save(recipe("Floats", 150, request={"cfg": 1e-07, "seed": 2 ** 63, "width": 1e16, "sampling": {"x": -0.0}}))["id"]
    for name, data in (("notes.txt", b"x"), ("abc.json", json.dumps(recipe("short id", 1)).encode()),
                       ("0" * 32 + ".json.tmp", b"{}"), ("f" * 32 + ".json", b"{broken"),
                       ("e" * 32 + ".json", json.dumps(recipe("too big", 5, note="x" * (recipes.MAX_FILE + 10))).encode()),
                       ("d" * 32 + ".json", json.dumps({"kind": "nyxdiffusion-setup"}).encode()),
                       ("c" * 32 + ".json", b"\xef\xbb\xbf" + json.dumps(recipe("with a BOM", 50)).encode()),
                       ("b" * 32 + ".json", json.dumps(recipe("old mark", 60, kind=recipes.OLD_MARK, run="x")).encode()),
                       ("a" * 32 + ".json", json.dumps(recipe("zero time", 0)).encode("utf-8")),
                       ("9" * 32 + ".json", b"\xff\xfe{}"),
                       # Upper case: not an id (on Windows, also not the same file as any here).
                       ("C0" * 16 + ".json", json.dumps(recipe("upper case id", 70)).encode())):
        with io.open(os.path.join(folder, "recipes", name), "wb") as handle:
            handle.write(data)
    addon(folder, "pack-one", "Pack One", True, {"Wide.json": recipe("Wide", 10), "broken.json": b"[", "z.txt": b"no",
                                                 "bom.json": b"\xef\xbb\xbf" + json.dumps(recipe("BOM", 1)).encode()})
    addon(folder, "pack-two", u"Pack “Two”", True, {"wide.json": recipe("Wide too", 400)})
    addon(folder, "pack-off", "Pack Off", False, {"hidden.json": recipe("Hidden", 999)})
    return ids


def without_pictures(answer):
    """A recipe answer of the server without what only the server adds: each listed recipe's
    `pictures` (ids of pictures made from it, from the library), checked to be a list of ids."""
    if isinstance(answer, dict) and isinstance(answer.get("recipes"), list):
        for recipe in answer["recipes"]:
            if isinstance(recipe, dict):
                pictures = recipe.pop("pictures")
                needs = recipe.pop("needs", [])  # which of its files are here (recipe_files.rs), when the engine answers
                assert isinstance(needs, list) and all(one["state"] in ("here", "unread", "other", "missing", "reading") for one in needs), needs
                assert isinstance(pictures, list) and len(pictures) <= 4 and all(isinstance(one, str) for one in pictures), pictures
    return answer


class RoutesTest(Both):
    def files(self, folder):
        found = {}
        place = os.path.join(folder, "recipes")
        for name in sorted(os.listdir(place)) if os.path.isdir(place) else []:
            with io.open(os.path.join(place, name), "rb") as handle:
                found[name] = handle.read()
        return found

    def same(self, expected, method, path, body=None, raw=None, any_time=False, made=None):
        status, headers, data = self.ask(method, path, body, raw)
        answer = json.loads(data.decode("utf-8"))
        mine = (answer.get("recipe") or {}).get("id") if isinstance(answer, dict) else None
        if made and mine:
            os.replace(os.path.join(self.server_folder, "recipes", mine + ".json"), os.path.join(self.server_folder, "recipes", made + ".json"))
            answer = json.loads(json.dumps(answer).replace(mine, made))
            answer["recipes"] = json.loads(self.ask("GET", "/recipes")[2])["recipes"]
        answer = without_pictures(answer)
        timeless = untimed if any_time else (lambda value: value)
        where = "%s %s %r" % (method, path, body if raw is None else raw[:80])
        self.assertEqual(json.dumps(timeless([status, answer]), ensure_ascii=False), json.dumps(timeless(list(expected)), ensure_ascii=False), where)
        self.assertEqual(headers.get("cache-control"), "no-store")
        server, engine = self.files(self.server_folder), self.files(self.engine_folder)
        self.assertEqual(sorted(server), sorted(engine), where)
        for name, data in engine.items():
            try:
                theirs, mine = json.loads(data.decode("utf-8")), json.loads(server[name].decode("utf-8"))
            except ValueError:
                theirs = mine = None
            if any_time and isinstance(theirs, dict) and theirs.get("created") != mine.get("created"):
                # Given the time it was written: the same but for that, and the engine's copied
                # over so that what follows compares byte for byte again.
                self.assertEqual(untimed(mine), untimed(theirs), "%s after %s" % (name, where))
                shutil.copyfile(os.path.join(self.engine_folder, "recipes", name), os.path.join(self.server_folder, "recipes", name))
            else:
                self.assertEqual(server[name], data, "%s byte for byte after %s" % (name, where))
        return answer

    def recipe_ids(self):
        return [one["id"] for one in self.works.answer_recipes()[1]["recipes"]]

    def test_listing_and_files(self):
        ids = build(self.engine_folder)
        self.start()
        listed = self.same(self.works.answer_recipes(), "GET", "/recipes", any_time=True)["recipes"]
        names = [one["name"] for one in listed if one["name"] != "zero time"]
        names[1:3] = sorted(names[1:3])  # two of one time: in the order of their files' names
        self.assertEqual(names, [u"Newest фото \U0001F30A", "Same time A", "Same time B", "Floats", "Old one", "old mark",
                                 "Wide", "Wide too"])
        self.assertEqual(next(one for one in listed if one["id"] == ids["new"])["look"]["parts"], [])  # its brush part taken out
        for recipe_id in self.recipe_ids() + ["c" * 32, "f" * 32, "nope", "0" * 32, "C0" * 16]:
            if recipe_id == "a" * 32:
                continue  # given the time it is read: its file differs by that alone
            status, headers, data = self.ask("GET", "/recipes/%s/file" % recipe_id)
            kept = self.works.recipes.get(recipe_id)
            if kept is None:
                self.assertEqual(status, 404, recipe_id)
                continue
            # What goes out is a recipe of its own (recipe_handout.rs): no id, no add-on; the rest as it is kept.
            given = json.loads(data.decode("utf-8"))
            self.assertEqual((status, given.pop("app")), (200, VERSION), recipe_id)
            self.assertEqual(given, dict((key, value) for key, value in kept.items() if key not in ("id", "addon")), recipe_id)
            self.assertRegex(headers.get("content-disposition"), r'^attachment; filename="[a-z0-9_-]+\.nyxd\.json"$')
            self.assertEqual(headers.get("content-type"), "application/json")

    def test_renaming(self):
        ids = build(self.engine_folder)
        self.start()
        wide = next(one["id"] for one in self.works.answer_recipes()[1]["recipes"] if one["name"] == "Wide")
        for body in [{"id": ids["old"], "name": "Renamed", "note": "a note"}, {"id": ids["old"], "name": "  ", "note": 5},
                     {"id": ids["new"], "name": "x" * 90}, {"id": ids["float"], "note": u"\U0001F30A" * 700}, {"id": wide, "name": "Mine now"},
                     {"id": wide, "name": "Again"}, {"id": "b" * 32, "name": "From the old mark"}, {"id": "f" * 32, "name": "Broken"},
                     {"id": "nope", "name": "x"}, {"id": None, "name": "x"}, {"id": 5}, {"id": True}, {}, {"id": ids["same"] + "\n"},
                     {"id": "C0" * 16, "name": "x"}]:
            self.same(self.works.answer_recipe_rename(body), "POST", "/recipes/rename", body, any_time=True)
        for raw in (b"not json", b"[1]", b"", b"null"):
            self.same(self.works.answer_recipe_rename({}), "POST", "/recipes/rename", raw=raw, any_time=True)

    def test_deleting(self):
        ids = build(self.engine_folder)
        self.start()
        listed = self.works.answer_recipes()[1]["recipes"]
        wide = next(one["id"] for one in listed if one["name"] == "Wide too")
        hidden_like = next(one["id"] for one in listed if one["name"] == "Wide")
        for body in [{"id": ids["old"]}, {"id": ids["old"]}, {"id": "f" * 32}, {"id": "e" * 32}, {"id": wide}, {"id": "nope"}, {"id": None},
                     {"id": 5}, {}, {"id": "C0" * 16}, {"id": ids["same"] + "\n"}]:
            self.same(self.works.answer_recipe_delete(body), "POST", "/recipes/delete", body, any_time=True)
        # An add-on's recipe kept here under its id after a rename: that copy is deleted, the
        # add-on's own is shown again.
        self.works.answer_recipe_rename({"id": hidden_like, "name": "Copy"})
        self.ask("POST", "/recipes/rename", {"id": hidden_like, "name": "Copy"})
        self.same(self.works.answer_recipe_delete({"id": hidden_like}), "POST", "/recipes/delete", {"id": hidden_like}, any_time=True)
        self.same(self.works.answer_recipe_delete({"id": hidden_like}), "POST", "/recipes/delete", {"id": hidden_like}, any_time=True)

    def test_importing(self):
        build(self.engine_folder)
        self.start()
        good = json.dumps(recipe("Taken in", 42, run="rm -rf")).encode("utf-8")
        for raw in (good, b"\xef\xbb\xbf" + good, b"\xef\xbb\xbf\xef\xbb\xbf" + good, json.dumps(recipe("Old", 43, kind=recipes.OLD_MARK)).encode(),
                    b"", b" ", b"[1]", b"null", b"{}", b"{", b"\xff", json.dumps({"kind": "nyxdiffusion-setup"}).encode(),
                    json.dumps(recipe("Big", 44, note="x" * recipes.MAX_FILE)).encode(), json.dumps(recipe(u"ф", 45)).encode("utf-16"),
                    b"\n\t " + good + b"\r\n", json.dumps(recipe("No time", None)).encode(),
                    json.dumps(recipe("Just at the limit", 46)).encode().ljust(recipes.MAX_FILE),
                    json.dumps(recipe("Past the limit", 47)).encode().ljust(recipes.MAX_FILE + 1)):
            expected = self.works.answer_recipe_import(raw)
            made = (expected[1].get("recipe") or {}).get("id")
            self.same(expected, "POST", "/recipes/import", raw=raw, any_time=True, made=made)


class RouteTableTest(unittest.TestCase):
    def test_the_engine_keeps_only_what_needs_it(self):
        works = web.Works(FakeHost(), __import__("tempfile").mkdtemp(prefix="nyxdiffusion-recipe-routes-"))
        try:
            paths = [(route[0], route[1]) for route in web.routes(works, {})]
            # Saving, making from a picture and using are the server's too (making.rs, using.rs;
            # tests/test_recipes_making_rust.py, tests/test_recipes_use_rust.py).
            for gone in (("GET", "/recipes"), ("POST", "/recipes/rename"), ("POST", "/recipes/delete"), ("POST", "/recipes/import"),
                         ("GET", "/recipes/{id}/file"), ("POST", "/recipes/save"), ("POST", "/recipes/from"), ("POST", "/recipes/use")):
                self.assertNotIn(gone, paths)
            self.assertFalse([path for _method, path in paths if path.startswith("/recipes")])
        finally:
            works.library.close()
            shutil.rmtree(works.folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
