"""Recipes handed from one person to another: two servers with their own data folders and models,
and a stand-in Civitai. A file is made on one side (recipe_handout.rs), opened on the other
(recipes.rs answer_read), its model files told by their sha256 (recipe_files.rs), looked up and
downloaded by it, and used under the names they have there (using.rs)."""
import base64
import hashlib
import io
import json
import os
import shutil
import struct
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, PngImagePlugin  # noqa: E402

from test_civitai_read_rust import CivitaiRig, Stand, ok  # noqa: E402
from test_host_facts import Engine  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

from nyxdiffusion import lora_names, recipes, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

SECRET = "Secretname"  # stands for a user's name, in every path and name that must not go out


def tensors(seed, size=2000):
    """A small .safetensors of its own contents."""
    head = b'{"__metadata__":{}}'
    return struct.pack("<Q", len(head)) + head + bytes((seed * 7 + n * seed) % 251 for n in range(size))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def picture(colour=(90, 140, 200), size=(1400, 900), kind="PNG", **more):
    made = Image.new("RGB", size, colour)
    made.paste((250, 220, 120), (size[0] // 3, size[1] // 3, size[0] // 2, size[1] // 2))
    into = io.BytesIO()
    made.save(into, kind, **more)
    return into.getvalue()


class Side(object):
    """One person's computer: its folders of models, its data and its server."""

    def __init__(self, rig, name):
        self.rig, self.root = rig, os.path.join(rig.root, SECRET + "-" + name)
        self.kinds = {}
        for kind in ("checkpoints", "loras", "embeddings", "vae", "controlnet", "upscale_models"):
            self.kinds[kind] = os.path.join(self.root, "models", kind)
            os.makedirs(self.kinds[kind])
        self.data = os.path.join(self.root, "data")
        os.makedirs(self.data)
        side = self

        class Models(FakeHost):
            def listed(self, kind, stems=False):
                found = []
                for here, _folders, names in os.walk(side.kinds[kind]):
                    for name in names:
                        if name.endswith((".safetensors", ".pth")):
                            found.append(os.path.relpath(os.path.join(here, name), side.kinds[kind]))
                return sorted(lora_names.named(sorted(found))) if stems else sorted(found)

            def models(self):
                return self.listed("checkpoints")

            def model(self):
                return (self.models() or [""])[0]

            def loras(self):
                return self.listed("loras", stems=True)

            def lora_files(self):
                return lora_names.shared(lora_names.named(self.listed("loras")))

            def vaes(self):
                return self.listed("vae")

            def upscalers(self):
                return ["Lanczos"] + self.listed("upscale_models")

            def control_types(self):
                return {"depth": {"preprocessors": [], "models": self.listed("controlnet"), "modes": ["balanced"]}}

            def model_folders(self):
                return dict((kind, [side.kinds[kind]]) for kind in ("checkpoints", "loras", "embeddings"))

            def part_folders(self):
                return {"vae": [side.kinds["vae"]]}

            def kit_folders(self):
                return {"controlnet": [side.kinds["controlnet"]], "upscale_models": [side.kinds["upscale_models"]]}

        self.works = web.Works(Models(), os.path.join(self.root, "engine"))
        self.engine = Engine(self.works, "the-key")
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = None

    def start(self):
        engine, folder = self.rig.engine, self.rig.server_folder
        self.rig.engine, self.rig.server_folder = self.engine, self.data
        self.port = self.rig.serve({})
        self.rig.engine, self.rig.server_folder = engine, folder
        return self

    def put(self, kind, name, data):
        path = os.path.join(self.kinds[kind], *name.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as handle:
            handle.write(data)
        return path

    def raw(self, method, path, data=None):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method,
                                         headers={"Origin": "http://127.0.0.1:%d" % self.port})
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, answer.read(), answer.headers
        except urllib.error.HTTPError as error:
            return error.code, error.read(), error.headers

    def ask(self, path, body=None, raw=None):
        data = raw if raw is not None else json.dumps(body).encode("utf-8") if body is not None else None
        status, answer, _headers = self.raw("GET" if data is None else "POST", path, data)
        return status, json.loads(answer.decode("utf-8"))

    def keep(self, **more):
        """A recipe kept as the page keeps it."""
        given = {"kind": recipes.MARK, "name": "Lighthouse", "note": "low sun", "created": 5, "request": {"prompt": "a lighthouse", "seed": 7}}
        given.update(more)
        made = recipes.Recipes(os.path.join(self.data, "recipes")).save(given)
        return made["id"]

    def files(self, recipe=None, wait=True, **more):
        """The state of a recipe's files, once none is being read."""
        body = dict({"recipe": recipe} if isinstance(recipe, dict) else {"id": recipe}, **more)
        end = time.time() + 60
        while True:
            status, answer = self.ask("/recipes/files", body)
            assert status == 200, answer
            if not wait or not any(row["state"] == "reading" for row in answer["files"]):
                return dict(((row["kind"], row["name"]), row) for row in answer["files"])
            assert time.time() < end, answer
            time.sleep(0.03)

    def hand_out(self, recipe_id, **more):
        end = time.time() + 60
        while True:
            status, answer = self.ask("/recipes/handout", dict({"id": recipe_id, "save": True}, **more))
            assert status == 200, answer
            if answer.get("token"):
                status, data, headers = self.raw("GET", "/recipes/handout/" + answer["token"])
                assert status == 200
                return data, answer, headers
            assert time.time() < end, answer
            time.sleep(0.03)

    def reference(self, data, name):
        """A picture kept as a reference card, as the page keeps one."""
        from nyxdiffusion.references import References
        made = References(os.path.join(self.data, "references")).add(Image.open(io.BytesIO(data)), name)
        return made["id"]

    def end(self):
        self.engine.shutdown()
        self.engine.server_close()
        self.works.library.close()


class ShareTest(CivitaiRig):
    def setUp(self):
        CivitaiRig.setUp(self)
        self.sides = []

    def tearDown(self):
        for side in self.sides:
            side.end()
        CivitaiRig.tearDown(self)

    def side(self, name):
        self.sides.append(Side(self, name))
        return self.sides[-1]

    def tree(self, side):
        return sorted(os.path.join(here, name) for here, _folders, names in os.walk(side.data) for name in names
                      if not name.endswith((".lock", ".tmp")) and "recipes" in here or "references" in here)

    def test_opening_keeps_and_sends_nothing(self):
        """[RECIPE-004] A recipe file dropped on the page was kept at once: reading it writes nothing and asks nobody."""
        side = self.side("b").start()
        given = {"kind": recipes.MARK, "version": 2, "name": "From afar", "created": 9, "request": {"prompt": "a mill <lora:mist:0.6>", "model": "mill.safetensors"},
                 "example": {"type": "image/webp", "data": base64.b64encode(picture()).decode()},
                 "files": [{"kind": "checkpoint", "name": "mill.safetensors", "size": 5, "sha256": "ab" * 32, "page": {"site": "civitai", "model": 1, "version": 2}}]}
        before = self.tree(side)
        status, read = side.ask("/recipes/read", raw=json.dumps(given).encode())
        self.assertEqual((status, read["recipe"]["name"], read["newer"], read["broken"]), (200, "From afar", None, False))
        self.assertEqual((read["example"]["width"], read["example"]["height"]), (1024, 658))
        self.assertTrue(read["example"]["picture"].startswith("data:image/webp;base64,"))
        self.assertEqual([row["state"] for row in side.files(read["recipe"]).values()], ["missing", "missing"])
        self.assertEqual((self.tree(side), side.ask("/recipes")[1]["recipes"], Stand.seen), (before, [], []))
        # Kept when asked, its example beside it and not in the list; the same file again is the same recipe.
        status, kept = side.ask("/recipes/import", raw=json.dumps(given).encode())
        self.assertEqual((status, len(kept["recipes"]), kept["recipe"]["example"]), (200, 1, {"width": 1024, "height": 658}))
        status, webp, headers = side.raw("GET", "/recipes/%s/example" % kept["recipe"]["id"])
        self.assertEqual((status, headers["Content-Type"], webp[:4]), (200, "image/webp", b"RIFF"))
        self.assertEqual(len(side.ask("/recipes/import", raw=json.dumps(given).encode())[1]["recipes"]), 1)
        side.ask("/recipes/copy", {"id": kept["recipe"]["id"], "name": "Copy"})
        self.assertEqual(len(self.tree(side)), len(before) + 4)
        for one in side.ask("/recipes")[1]["recipes"]:
            side.ask("/recipes/delete", {"id": one["id"]})
        self.assertEqual(self.tree(side), before)

    def test_a_file_is_known_by_its_hash(self):
        """[RECIPE-005] A file that is here under another name was missing; one of the same name and other contents passed for the right one [RECIPE-006]."""
        a, b = self.side("a"), self.side("b")
        base, mist, vae, depth, sharp = tensors(1), tensors(2), tensors(3), tensors(4), tensors(5)
        a.put("checkpoints", "sd/%s/mill.safetensors" % SECRET, base)
        a.put("loras", "%s/mist.safetensors" % SECRET, mist)
        a.put("vae", "soft.safetensors", vae)
        a.put("controlnet", "depth.safetensors", depth)
        a.put("upscale_models", "sharp.pth", sharp)
        b.put("checkpoints", "aa.safetensors", tensors(9, 900))
        b.put("checkpoints", "old/renamed.safetensors", base)
        b.put("loras", "weather/fog_v2.safetensors", mist)
        b.put("vae", "sub/soft.safetensors", vae)
        b.put("controlnet", "depth.safetensors", tensors(6))         # the same name and size, another file
        b.put("upscale_models", "sharp.pth", tensors(7, 3000))        # the same name, another size
        a.start(), b.start()
        recipe_id = a.keep(request={"prompt": "a mill <lora:mist:0.6>", "negative": "<lora:mist:0.2>", "model": "sd\\%s\\mill.safetensors" % SECRET,
                                    "vae": "soft.safetensors", "regions": {"layout": "bands", "prompts": ["sky <lora:mist:1>", "sea"], "negatives": ["", ""]},
                                    "controls": [{"type": "depth", "ref": "ab" * 16, "model": "depth.safetensors", "preprocessor": "none", "weight": 0.6}]},
                           finish={"scale": 2, "upscaler": "sharp.pth"}, axes={"x": {"kind": "model", "values": "sd\\%s\\mill.safetensors" % SECRET}})
        data, _answer, _headers = a.hand_out(recipe_id)
        given = json.loads(data.decode())
        self.assertEqual([(one["kind"], one["name"], one["sha256"]) for one in given["files"]],
                         [("checkpoint", "mill.safetensors", sha(base)), ("lora", "mist.safetensors", sha(mist)), ("vae", "soft.safetensors", sha(vae)),
                          ("controlnet", "depth.safetensors", sha(depth)), ("upscaler", "sharp.pth", sha(sharp))])
        read = b.ask("/recipes/read", raw=data)[1]["recipe"]
        first = b.files(read)
        # What a size alone tells is told at once; what could be the file waits to be asked for.
        self.assertEqual(first["upscaler", "sharp.pth"]["state"], "other")
        self.assertEqual((first["checkpoint", "mill.safetensors"]["state"], first["checkpoint", "mill.safetensors"]["unread"]), ("missing", 1))
        self.assertEqual(first["controlnet", "depth.safetensors"]["state"], "unread")
        found = b.files(read, read=True)
        self.assertEqual([(row["state"], row.get("as")) for row in found.values()],
                         [("here", "old/renamed.safetensors"), ("here", "weather/fog_v2.safetensors"), ("here", None), ("other", None), ("other", None)])
        kept = b.ask("/recipes/import", raw=data)[1]["recipe"]["id"]
        status, used = b.ask("/recipes/use", {"id": kept})
        request = used["request"]
        self.assertEqual((status, request["model"], request["prompt"], request["negative"]),
                         (200, os.path.join("old", "renamed.safetensors"), "a mill <lora:fog_v2:0.6>", "<lora:fog_v2:0.2>"))
        self.assertEqual((request["vae"], request["regions"]["prompts"][0]), (os.path.join("sub", "soft.safetensors"), "sky <lora:fog_v2:1>"))
        self.assertEqual(used["axes"]["x"]["values"], os.path.join("old", "renamed.safetensors"))
        self.assertFalse(request.get("controls"))
        self.assertNotEqual(used["finish"]["upscaler"], "sharp.pth")
        self.assertTrue(any("here is another one: depth.safetensors" in note for note in used["notes"]), used["notes"])
        # The one here taken all the same: by its name from now on.
        b.ask("/recipes/model", {"id": kept, "accept": [{"kind": "upscaler", "name": "sharp.pth"}]})
        self.assertEqual(b.ask("/recipes/use", {"id": kept})[1]["finish"]["upscaler"], "sharp.pth")
        # A checkpoint of the same name that is another file is not used.
        b.put("checkpoints", "mill.safetensors", tensors(8, 1234))
        os.remove(os.path.join(b.kinds["checkpoints"], "old", "renamed.safetensors"))
        time.sleep(0.1)
        used = b.ask("/recipes/use", {"id": kept})[1]
        self.assertFalse(used["request"].get("model"), used)

    def test_two_loras_of_one_file_name(self):
        """[RECIPE-028] The second LoRA of a file name went out as the first: its hash was the other file's, and at
        the receiver the first one was put in."""
        a, b = self.side("a"), self.side("b")
        first, second = tensors(2), tensors(3, 700)
        a.put("loras", "look/ink.safetensors", first)
        a.put("loras", "%s/ink.safetensors" % SECRET, second)
        b.put("loras", "old/ink.safetensors", second)
        b.put("loras", "aa/ink.safetensors", first)
        a.start(), b.start()
        name = next(name for name, file in a.works.host.lora_files().items() if file.startswith(SECRET))
        other = "look/ink" if name == "ink" else "ink"
        for words, files, taken in (
                ("a mill <lora:%s:0.6>" % name, [("ink.safetensors", sha(second))], "a mill <lora:old/ink:0.6>"),
                ("a mill <lora:%s:0.4>" % other, [("ink.safetensors", sha(first))], "a mill <lora:ink:0.4>"),
                # Both: a number tells them apart, not a folder of this computer.
                ("a mill <lora:%s:0.6> <lora:%s:0.4>" % (name, other), None, "a mill <lora:old/ink:0.6> <lora:ink:0.4>")):
            kept = a.keep(request={"prompt": words, "negative": ""}, axes={"x": {"kind": "lora", "values": "0, 1", "lora": name}})
            used = a.ask("/recipes/use", {"id": kept})[1]
            self.assertEqual((used["request"]["prompt"], used["axes"]["x"]["lora"]), (words, name))  # here it is as it was
            data = a.hand_out(kept)[0]
            self.assertNotIn(SECRET.lower().encode(), data.lower())
            given = json.loads(data.decode())["files"]
            if files:
                self.assertEqual([(one["name"], one["sha256"]) for one in given], files)
            else:
                self.assertEqual((sorted(one["name"] for one in given), sorted(one["sha256"] for one in given)),
                                 (["ink 2.safetensors", "ink.safetensors"], sorted([sha(first), sha(second)])))
            read = b.ask("/recipes/read", raw=data)[1]["recipe"]
            self.assertEqual(set(row["state"] for row in b.files(read, read=True).values()), {"here"})
            there = b.ask("/recipes/import", raw=data)[1]["recipe"]["id"]
            self.assertEqual(b.ask("/recipes/use", {"id": there})[1]["request"]["prompt"], taken)

    def test_random_categories_are_named_before_the_file_is_saved(self):
        """[RECIPE-029] The styles of a random category stay in the packs here, and nobody was told."""
        a = self.side("a").start()
        kept = a.keep(request={"prompt": "a mill, {sg:Scene@my_pack}, {sgd:light:Dusk,-Noon}, {a|b}", "negative": "{SG:scene@my_pack}", "seed": 4,
                               "cards": [{"name": "SKY_Any", "source": "p.csv", "prompt": "{sg:clouds}", "negative": ""}],
                               "regions": {"layout": "bands", "prompts": ["{sg:boats}", "sea"], "negatives": ["", ""]}},
                      axes={"x": {"kind": "text", "values": "-\n{sg:birds}"}})
        random = lambda **more: a.ask("/recipes/handout", dict({"id": kept}, **more))[1]["random"]  # noqa: E731
        self.assertEqual(sorted(random()), ["birds", "boats", "clouds", "light", "scene@my_pack"])
        self.assertEqual(random(parts=["seed"]), [])
        plain = a.keep(request={"prompt": "a mill {a|b}", "negative": ""})
        self.assertEqual(a.ask("/recipes/handout", {"id": plain})[1]["random"], [])

    def test_wildcard_lists_are_named_before_the_file_is_saved(self):
        """[RECIPE-032] The files of its wildcard lists stay here too, and nobody was told."""
        a = self.side("a").start()
        kept = a.keep(request={"prompt": "a mill, __Sky/day__, {2$$__trees__}, __trees__", "negative": "__bad*__", "seed": 4})
        lists = lambda **more: a.ask("/recipes/handout", dict({"id": kept}, **more))[1]["lists"]  # noqa: E731
        self.assertEqual(sorted(lists()), ["__Sky/day__", "__bad*__", "__trees__"])
        self.assertEqual(lists(parts=["seed"]), [])

    def test_nothing_of_this_computer_goes_out(self):
        """[RECIPE-007] The names of the user's folders went out in a recipe's file."""
        a = self.side("a")
        a.put("checkpoints", "%s/mill.safetensors" % SECRET, tensors(1))
        a.put("loras", "%s/mist.safetensors" % SECRET, tensors(2))
        a.start()
        card = a.reference(picture(size=(300, 200)), SECRET + "'s face")
        words = PngImagePlugin.PngInfo()
        words.add_text("parameters", SECRET + " prompt")
        exif = Image.Exif()
        exif[0x013B] = SECRET
        example = a.ask("/recipes/example", raw=picture(pnginfo=words, exif=exif))[1]
        long = "C:\\Users\\%s\\models\\" % SECRET
        recipe_id = a.keep(name=u"Маяк на закате", request={"seed": 7,
            "prompt": "a mill <lora:%smist:0.6> <lora:%s/mist.safetensors:0.3>" % (long, SECRET), "model": SECRET + "\\mill.safetensors", "vae": long + "soft.safetensors",
            "mix": {"model": SECRET + "/mill.safetensors", "ratio": 0.5, "path": long}, "switch": {"model": long + "x.safetensors", "at": 0.5},
            "cards": [{"name": "Ink", "source": long + "pack.csv", "prompt": "ink <lora:%smist:1>" % long, "negative": ""}],
            "regions": {"layout": "bands", "prompts": ["<lora:%smist:1>" % long, "b"], "negatives": ["", ""], "own": {"x": SECRET},
                        "cards": [[{"name": "Ink", "source": "/home/%s/p.csv" % SECRET, "prompt": "<lora:%smist:1>" % long}], []]},
            "sampling": {"tool": {"file": long + "t.pt"}},
            "controls": [{"type": "depth", "ref": card, "mask": card, "card": SECRET, "model": SECRET + "\\depth.safetensors", "preprocessor": "none"}],
            "refs": [{"id": card, "kind": "face", "card": SECRET, "weight": 1}]},
            finish={"upscaler": long + "sharp.pth", "scale": 2},
            axes={"x": {"kind": "model", "values": "%s\\mill.safetensors, %sx.safetensors" % (SECRET, long)}, "y": {"kind": "lora", "values": "0, 1", "lora": long + "mist"},
                  "z": {"kind": "text", "values": "<lora:%smist:1>" % long}})
        data, answer, headers = a.hand_out(recipe_id, example={"token": example["token"]}, inputs=[{"for": "refs", "at": 0}, {"for": "controls", "at": 0}])
        given = json.loads(data.decode())
        inside = [data] + [base64.b64decode(one["data"]) for one in given["inputs"] + [given["example"]]]
        for part in inside:
            for word in (SECRET, "Users", "/home", card, recipe_id, "addon", "\\\\"):
                self.assertNotIn(word.lower().encode(), part.lower(), word)
        self.assertEqual([(one["for"], one["at"]) for one in given["inputs"]], [("controls", 0), ("masks", 0), ("refs", 0)])
        opened = Image.open(io.BytesIO(inside[-1]))
        self.assertEqual((opened.format, max(opened.size), dict(opened.getexif()), len(inside[-1]) <= 200 * 1024), ("WEBP", 1024, {}, True))
        self.assertFalse(set(opened.info) - {"loop", "background", "timestamp", "duration"})
        self.assertIn('filename="mayak-na-zakate.nyxd.json"', headers["Content-Disposition"])
        self.assertEqual(answer["size"], len(data))
        self.assertEqual(given["request"]["prompt"], "a mill <lora:mist:0.6> <lora:mist:0.3>")
        # The recipe that is kept stays as it was; the plain file of it says no more.
        self.assertEqual(a.ask("/recipes")[1]["recipes"][0]["request"]["model"], SECRET + "\\mill.safetensors")
        self.assertNotIn(SECRET.lower().encode(), a.raw("GET", "/recipes/%s/file" % recipe_id)[1].lower())
        # Only the parts chosen, none for none; the note goes into the kept recipe too.
        for parts, holds in (([], []), (["prompt", "seed"], ["prompt", "seed"])):
            less = json.loads(a.hand_out(recipe_id, parts=parts, note="new words")[0].decode())
            self.assertEqual(sorted(key for key, value in less["request"].items() if value), sorted(holds + (["regions"] if parts else [])))
            self.assertFalse({"finish", "axes", "example", "inputs"} & set(less))
        self.assertEqual(a.ask("/recipes")[1]["recipes"][0]["note"], "new words")

    def test_the_pictures_it_was_made_from(self):
        """[RECIPE-008] A reference or a map goes along only when it is ticked, and is then followed on the other side."""
        a, b = self.side("a").start(), self.side("b")
        a.put("controlnet", "depth.safetensors", tensors(4))
        b.put("controlnet", "depth.safetensors", tensors(4))
        b.start()
        map_, face = a.reference(picture((10, 10, 10), (640, 480)), "A map"), a.reference(picture((200, 90, 90), (500, 400)), "A friend")
        recipe_id = a.keep(request={"prompt": "x", "controls": [{"type": "depth", "ref": map_, "model": "depth.safetensors", "preprocessor": "none"}],
                                    "refs": [{"id": face, "kind": "style", "weight": 0.8}]})
        plain, answer, _headers = a.hand_out(recipe_id)
        self.assertEqual([(one["for"], one["what"], one["chosen"]) for one in answer["inputs"]], [("controls", "depth", False), ("refs", "style", False)])
        self.assertNotIn("inputs", json.loads(plain.decode()))
        data = a.hand_out(recipe_id, inputs=[{"for": "controls", "at": 0}, {"for": "refs", "at": 0}])[0]
        read = b.ask("/recipes/read", raw=data)[1]
        self.assertEqual([one["for"] for one in read["inputs"]], ["controls", "refs"])
        self.assertFalse(os.path.exists(os.path.join(b.data, "references")))
        b.files(read["recipe"], read=True)
        kept = b.ask("/recipes/import", raw=data)[1]["recipe"]["id"]
        self.assertFalse(b.ask("/recipes/use", {"id": kept, "parts": ["prompt"]})[1]["request"].get("refs"))
        used = [b.ask("/recipes/use", {"id": kept})[1]["request"] for _ in range(2)]
        self.assertEqual((used[0]["refs"][0]["kind"], used[0]["controls"][0]["model"]), ("style", "depth.safetensors"))
        self.assertEqual((used[0]["refs"][0]["id"], used[0]["controls"][0]["ref"]), (used[1]["refs"][0]["id"], used[1]["controls"][0]["ref"]))
        with open(os.path.join(b.data, "references", used[0]["controls"][0]["ref"] + ".png"), "rb") as handle:
            self.assertEqual(Image.open(handle).convert("RGB").getpixel((5, 5)), (10, 10, 10))
        # Handed on from there, without having been used: the pictures it carries go along too.
        again = json.loads(b.hand_out(kept, inputs=[{"for": "controls", "at": 0}])[0].decode())
        self.assertEqual([one["for"] for one in again["inputs"]], ["controls"])

    def test_hostile_files(self):
        """[RECIPE-009] Too large, a picture that unpacks to a gigabyte, an SVG, addresses, folders, wrong kinds, deep nesting."""
        side = self.side("b").start()

        def bomb(width, height):
            def chunk(kind, data):
                return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
            return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\0" * 10000)) + chunk(b"IEND", b"")

        def opened(**more):
            given = {"kind": recipes.MARK, "version": 2, "name": "x", "request": {"prompt": "x", "model": "a.safetensors"}}
            given.update(more)
            status, answer = side.ask("/recipes/read", raw=json.dumps(given).encode())
            self.assertEqual(status, 200, answer)
            return answer

        def coded(data):
            return base64.b64encode(data).decode()

        for data in (coded(bomb(30000, 30000)), coded(bomb(2000, 1500)), coded(b"<svg xmlns='http://www.w3.org/2000/svg' onload='x'/>"), coded(picture())[:4001], "%%%", 5, None,
                     coded(picture(kind="GIF")), coded(picture()[:3000]), coded(b"\xff\xd8\xff" + b"\0" * 50), coded(b"RIFF\0\0\0\0WEBPVP8 ")):
            answer = opened(example={"type": "image/png", "data": data}, inputs=[{"for": "refs", "at": 0, "data": data}])
            self.assertEqual((answer["broken"], answer["example"], answer["inputs"], answer["lost"]), (True, None, [], 1), str(data)[:40])
        files = [{"kind": "checkpoint", "name": "..\\..\\evil.safetensors", "page": {"site": "civitai", "model": "1); x", "version": 2}, "sha256": "zz"},
                 {"kind": "lora", "name": "a", "page": {"site": "evil.example", "url": "https://evil.example/x"}},
                 {"kind": "vae", "name": "v", "page": {"site": "huggingface", "repo": "../../x", "file": "a"}}, {"kind": "vae", "name": "..", "page": 5}, "x", None]
        read = opened(files=files)
        self.assertEqual(read["recipe"]["files"], [{"kind": "checkpoint", "name": "evil.safetensors"}, {"kind": "lora", "name": "a"}, {"kind": "vae", "name": "v"}])
        self.assertNotIn("evil.example", json.dumps(read))
        self.assertEqual(len(opened(files=[{"kind": "lora", "name": "n%d" % n} for n in range(10000)])["recipe"]["files"]), 64)
        for wrong in ({"files": {}, "example": [], "inputs": "x"}, {"request": [], "finish": 5, "axes": []}, {"request": {"mix": {"model": 5}, "controls": {"0": {}}, "refs": [5]}}):
            opened(**wrong)
        deep = b'{"kind":"%s","request":{"regions":%s}}' % (recipes.MARK.encode(), b"[" * 100000 + b"]" * 100000)
        for raw, why in ((b"x" * (5 << 20), "too large"), (json.dumps({"kind": recipes.MARK, "note": "x" * (4 << 20)}).encode(), "too large"), (deep, "not a recipe"), (b"{}", "not a recipe")):
            for path in ("/recipes/read", "/recipes/import"):
                status, answer = side.ask(path, raw=raw)
                self.assertEqual((status, why in answer["error"]), (400, True), answer)
        self.assertEqual((side.ask("/recipes")[1]["recipes"], Stand.seen), ([], []))

    def test_files_of_other_versions(self):
        """[RECIPE-010] Files of before open as they did; one of a newer version says what of it was not read."""
        side = self.side("b")
        side.put("checkpoints", "mill.safetensors", tensors(1))
        side.start()
        for mark in (recipes.MARK, recipes.OLD_MARK):
            answer = side.ask("/recipes/read", raw=json.dumps({"kind": mark, "version": 1, "name": "Old", "request": {"prompt": "x", "model": "sd\\mill.safetensors"}}).encode())[1]
            row = side.files(answer["recipe"])["checkpoint", "mill.safetensors"]
            self.assertEqual((answer["newer"], row["state"], row["byName"], row["sha256"]), (None, "here", True, ""))
        for request, finish, version in (({"steps": 20}, {"scale": 2}, 2), ({"guidance": 3.5}, {}, 3), ({"asWritten": True}, {}, 3), ({"variation": 0.3, "subseed": 5}, {}, 3), ({}, {"hires_steps": 12}, 3)):
            # [RECIPE-035] With a setting a program of before does not have, the version says so: that program then names it.
            given = {"kind": recipes.MARK, "version": 2, "name": "x", "request": dict(request, prompt="x"), "finish": finish}
            answer = side.ask("/recipes/read", raw=json.dumps(given).encode())[1]
            self.assertEqual((answer["recipe"]["version"], recipes.clean(given)["version"], answer["newer"]), (version, version, None), request)
        newer = {"kind": recipes.MARK, "version": 4, "name": "New", "colour": 1, "x" * 90: 1, "request": {"prompt": "x", "flow": {}}, "finish": {"scale": 2, "twice": True}}
        answer = side.ask("/recipes/read", raw=json.dumps(newer).encode())[1]
        self.assertEqual((answer["newer"], answer["recipe"]["request"]["prompt"]), (["colour", "x" * 60, "request.flow", "finish.twice"], "x"))

    # ------------------------------------------------------------ Civitai

    def version(self, content, number=12, name="Mist.safetensors", **more):
        file = {"id": 121, "name": name, "sizeKB": len(content) / 1024.0, "type": "Model", "hashes": {"SHA256": sha(content).upper()},
                "pickleScanResult": "Success", "virusScanResult": "Success", "downloadUrl": self.place() + "/api/download/models/121"}
        file.update(more)
        other = {"id": 120, "name": "Main.safetensors", "sizeKB": 1, "type": "Model", "primary": True, "hashes": {"SHA256": "cd" * 32},
                 "pickleScanResult": "Success", "virusScanResult": "Success", "downloadUrl": self.place() + "/api/download/models/120"}
        return {"id": number, "modelId": 7, "name": "v2", "baseModel": "SDXL", "model": {"name": "Mist", "type": "LORA"}, "files": [other, file], "images": []}

    def place(self):
        return "http://127.0.0.1:%d" % self.stand.server_address[1]

    def test_downloaded_by_its_hash(self):
        """[RECIPE-011] The recipe's own file is downloaded, not the version's main one; one that failed the scan is not."""
        side, mist, gone = self.side("b").start(), tensors(2), "ef" * 32
        Stand.script[("GET", "/api/v1/model-versions/by-hash/" + sha(mist))] = ok(self.version(mist))
        Stand.script[("GET", "/api/v1/model-versions/12")] = ok(self.version(mist))
        Stand.script[("GET", "/api/download/models/121")] = (200, {"Content-Type": "application/octet-stream"}, mist)
        status, answer = side.ask("/recipes/find", {"hashes": [sha(mist), gone, "../me", 5]})
        self.assertEqual((status, answer["found"]), (200, {sha(mist): {"model": 7, "version": 12, "name": "Mist v2", "file": 121, "size": len(mist), "safe": True}}))
        # Hashes alone are sent, and only good ones.
        self.assertEqual(sorted(path for _method, path, _auth, body, _accept in Stand.seen), sorted("/api/v1/model-versions/by-hash/" + one for one in (sha(mist), gone)))
        self.assertEqual(side.ask("/civitai/download", {"version": 12, "file": 121, "sha256": gone})[0], 400)
        self.assertEqual(side.ask("/civitai/download", {"version": 12, "file": 121, "sha256": sha(mist)})[0], 200)
        end = time.time() + 60
        while side.ask("/civitai/downloads")[1]["jobs"][-1]["state"] in ("waiting", "running"):
            self.assertLess(time.time(), end)
            time.sleep(0.02)
        recipe = {"kind": recipes.MARK, "request": {"prompt": "<lora:mist_old:1>"}, "files": [{"kind": "lora", "name": "mist_old.safetensors", "size": len(mist), "sha256": sha(mist)}]}
        row = side.files(recipe, read=True, again=True)["lora", "mist_old.safetensors"]
        self.assertEqual((row["state"], row["as"]), ("here", "Mist.safetensors"))
        Stand.script[("GET", "/api/v1/model-versions/12")] = ok(self.version(tensors(3), virusScanResult="Danger"))
        Stand.script[("GET", "/api/v1/model-versions/by-hash/" + sha(tensors(3)))] = ok(self.version(tensors(3), virusScanResult="Danger"))
        self.assertFalse(side.ask("/recipes/find", {"hashes": [sha(tensors(3))]})[1]["found"][sha(tensors(3))]["safe"])
        status, answer = side.ask("/civitai/download", {"version": 12, "file": 121, "sha256": sha(tensors(3))})
        self.assertEqual((status, "scan" in answer["error"]), (400, True), answer)

    def test_a_lora_that_is_not_here_is_left_out(self):
        """[RECIPE-021] The tag of a LoRA that is not here stayed in the prompt, and the generation failed on it."""
        side = self.side("b")
        side.put("checkpoints", "mill.safetensors", tensors(1))
        side.put("loras", "fog.safetensors", tensors(2))
        side.start()
        words = "a mill <lora:fog:0.4> <lora:gone:0.6>"
        kept = side.keep(request={"prompt": words, "negative": "<lora:gone:0.2> blur", "model": "mill.safetensors",
                                  "regions": {"layout": "bands", "prompts": ["sky <lora:gone:1>", "sea"], "negatives": ["", ""]}})
        status, used = side.ask("/recipes/use", {"id": kept})
        request = used["request"]
        self.assertEqual((status, request["prompt"].split(), request["negative"].split(), request["regions"]["prompts"][0].split()),
                         (200, ["a", "mill", "<lora:fog:0.4>"], ["blur"], ["sky"]))
        self.assertEqual([note for note in used["notes"] if "gone" in note], ["The LoRA gone is not here: left out."])
        # The recipe keeps it for the day the file is here, and says nothing of words that are not taken.
        self.assertEqual(side.ask("/recipes")[1]["recipes"][0]["request"]["prompt"], words)
        self.assertFalse([note for note in side.ask("/recipes/use", {"id": kept, "parts": ["settings"]})[1]["notes"] if "gone" in note])

    def test_a_missing_add_on_is_named(self):
        """[ADDON-028] A sampling option of an add-on that is not here was left out, and nothing on the recipe said so."""
        side = self.side("b")
        side.put("checkpoints", "mill.safetensors", tensors(1))
        side.start()
        request = {"prompt": "a mill", "model": "mill.safetensors", "sampling": {"far-kit:glow": {"s": 1}, "far-kit:dim": True, "pag": {}}}
        look = {"steps": [{"op": "addon:print-kit:posterise", "levels": 3}, {"op": "grain", "amount": 10}]}
        kept = side.keep(request=request)
        for rows in (side.ask("/recipes")[1]["recipes"][0]["needs"], side.ask("/recipes/files", {"id": kept})[1]["files"]):
            self.assertEqual([(row["kind"], row["name"], row["state"]) for row in rows], [("checkpoint", "mill.safetensors", "here"), ("addon", "far-kit", "missing")])
        status, answer = side.ask("/recipes/files", {"recipe": {"kind": recipes.MARK, "version": 2, "name": "x", "request": dict(request, cards=[]), "look": look}})
        self.assertEqual(status, 200, answer)
        rows = answer["files"]
        self.assertEqual([row["name"] for row in rows if row["kind"] == "addon"], ["far-kit", "print-kit"])

    def test_a_file_goes_without_hashes_that_are_not_known(self):
        """[RECIPE-022] "Go without the hashes", then Save: the file was never made."""
        side = self.side("a")
        with open(side.put("checkpoints", "large.safetensors", b""), "r+b") as handle:
            handle.truncate(3 << 30)
        side.start()
        kept = side.keep(request={"prompt": "a mill", "model": "large.safetensors"})
        self.assertNotIn("token", side.ask("/recipes/handout", {"id": kept, "save": True})[1])
        status, answer = side.ask("/recipes/handout", {"id": kept, "save": True, "stop": True})
        self.assertEqual((status, "token" in answer), (200, True), answer)
        made = json.loads(side.raw("GET", "/recipes/handout/" + answer["token"])[1].decode())
        self.assertEqual([(one["name"], one.get("sha256")) for one in made["files"]], [("large.safetensors", None)])

    def test_downloaded_beside_another_of_its_name(self):
        """[RECIPE-024] The recipe's file was refused where another file had its name, with no way on."""
        side, mist = self.side("b"), tensors(2)
        path = side.put("loras", "Mist.safetensors", tensors(3))
        side.start()
        Stand.script[("GET", "/api/v1/model-versions/12")] = ok(self.version(mist))
        Stand.script[("GET", "/api/download/models/121")] = (200, {"Content-Type": "application/octet-stream"}, mist)
        self.assertEqual(side.ask("/civitai/download", {"version": 12, "file": 121})[0], 400)  # by itself it is refused as before
        status, answer = side.ask("/civitai/download", {"version": 12, "file": 121, "sha256": sha(mist)})
        self.assertEqual(status, 200, answer)
        end = time.time() + 60
        while side.ask("/civitai/downloads")[1]["jobs"][-1]["state"] in ("waiting", "running"):
            self.assertLess(time.time(), end)
            time.sleep(0.02)
        with open(path, "rb") as handle:
            self.assertEqual(handle.read(), tensors(3))
        recipe = {"kind": recipes.MARK, "request": {"prompt": "<lora:Mist:1>"}, "files": [{"kind": "lora", "name": "Mist.safetensors", "size": len(mist), "sha256": sha(mist)}]}
        row = side.files(recipe, read=True, again=True)["lora", "Mist.safetensors"]
        self.assertEqual((row["state"], row["as"]), ("here", "Mist_2.safetensors"))

    def test_the_one_chosen_is_the_one_used(self):
        """[RECIPE-025] A checkpoint of the same name chosen in place of the missing one was still held against the old hash and not used."""
        side = self.side("b")
        side.put("checkpoints", "aa.safetensors", tensors(9))
        side.put("checkpoints", "sub/mill.safetensors", tensors(8))
        side.start()
        kept = side.keep(request={"prompt": "a mill", "model": "mill.safetensors"}, files=[{"kind": "checkpoint", "name": "mill.safetensors", "size": 5, "sha256": "ab" * 32}])
        self.assertFalse(side.ask("/recipes/use", {"id": kept})[1]["request"].get("model"))
        mine = os.path.join("sub", "mill.safetensors")
        self.assertEqual(side.ask("/recipes/model", {"id": kept, "from": "mill.safetensors", "to": mine})[0], 200)
        used = side.ask("/recipes/use", {"id": kept})[1]
        self.assertEqual((used["request"]["model"], [note for note in used["notes"] if "mill" in note]), (mine, []))

    def test_civitai_away(self):
        """[RECIPE-013] Civitai away or asking to wait is said, and the rest goes on."""
        side = self.side("b").start()
        for status in (503, 429):
            Stand.script[("GET", "*")] = (status, {}, {"error": "x"})
            found, answer = side.ask("/recipes/find", {"hashes": ["ab" * 32]})
            self.assertEqual((found, bool(answer["error"])), (502, True), answer)
        self.assertEqual(side.ask("/recipes")[0], 200)

    def test_reading_large_files_can_be_stopped(self):
        """[RECIPE-012] How far a large checkpoint is read is said; closing the window lets go of it."""
        side = self.side("b")
        path = side.put("checkpoints", "large.safetensors", b"")
        with open(path, "r+b") as handle:
            handle.truncate(3 << 30)
        side.start()
        recipe = {"kind": recipes.MARK, "request": {"model": "large.safetensors"}, "files": [{"kind": "checkpoint", "name": "large.safetensors", "size": 3 << 30, "sha256": "ab" * 32}]}
        self.assertEqual(side.files(recipe)["checkpoint", "large.safetensors"]["state"], "unread")
        end = time.time() + 60
        while True:
            row = side.files(recipe, wait=False, read=True)["checkpoint", "large.safetensors"]
            if row.get("done"):
                break
            self.assertLess(time.time(), end)
        self.assertEqual((row["state"], row["total"], row["at"], row["of"]), ("reading", 3 << 30, 1, 1))
        row = side.files(recipe, wait=False, stop=True)["checkpoint", "large.safetensors"]
        self.assertEqual(row["state"], "unread")
        time.sleep(0.3)
        self.assertFalse(os.path.exists(os.path.join(side.data, "model-hashes.json")))


if __name__ == "__main__":
    unittest.main()
