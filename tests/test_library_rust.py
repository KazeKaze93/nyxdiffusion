"""The app's server (app/server, library.rs and cards.rs) answers the library's questions as the
engine's own code does (library.py, library_search.py, recipes.statistics, cards.py).

Each test builds a library with the engine's Library, rich in corners (pictures thrown away,
versions of every kind, variants, films, sounds, meshes, a picture shown early, cards of no
pack, odd text), starts nyxd-serve on a copy of it, and puts the same questions to both: the
answers must be the same JSON. Marks are made on both copies alike. Needs cargo: nyxd-serve is
built if it is not up to date.
"""
import contextlib
import io
import json
import os
import shutil
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import KEEP_SHEETS, Library  # noqa: E402
from keeping import keeps_the_newest  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(REPO, "app", "server")
BINARY = os.path.join(SERVER, "target", "debug", "nyxd-serve" + (".exe" if os.name == "nt" else ""))


def cargo():
    found = shutil.which("cargo") or os.path.join(os.path.expanduser("~"), ".cargo", "bin", "cargo" + (".exe" if os.name == "nt" else ""))
    return found


def setUpModule():
    subprocess.run([cargo(), "build", "--quiet", "--bin", "nyxd-serve"], cwd=SERVER, check=True)


def free_port():
    with socket.socket() as one:
        one.bind(("127.0.0.1", 0))
        return one.getsockname()[1]


def without_an_engine(test, folder, path):
    """What a server whose engine is away says to `path`, (status, body); a server that ends or never
    answers is a failure of the test, not a pass."""
    port = free_port()
    alone = subprocess.Popen([BINARY, "--port", str(port), "--worker", str(free_port()), "--data", folder, "--code", REPO],
                             env=dict(os.environ, NYXD_WORKER_KEY="the-key"), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        end = time.monotonic() + 60
        while time.monotonic() < end:
            test.assertIsNone(alone.poll(), "nyxd-serve ended before it answered")
            try:
                with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion%s" % (port, path), timeout=60) as answer:
                    return answer.status, json.loads(answer.read())
            except urllib.error.HTTPError as error:
                return error.code, json.loads(error.read())
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)
        test.fail("nyxd-serve gave no answer to %s" % path)
    finally:
        alone.kill()
        alone.wait()


class StillHost(FakeHost):
    """The fake host, which does not carry on the picture shown early: the engine's copy stays
    as the server's."""

    def can_stop_early(self):
        return False


def picture(colour=(80, 90, 100), size=(40, 48)):
    return Image.new("RGB", size, colour)


PACK = (u"﻿name,prompt,negative_prompt,description,category\r\n"
        u"\"STYLE_Ink_Wash\",\"ink\",\"\",\"\",\"Looks\"\r\n"
        u"\"light_soft_glow\",\"glow\",\"\",\"\",\"\"\r\n"
        u"\"Plain\",\"plain\",\"\",\"\",\"\"\r\n"
        u"\"STYLE_Ink_Wash\",\"a second row of one name\",\"\",\"\",\"Other\"\r\n")


class Both(unittest.TestCase):
    """A library, a copy of it, the engine's Works on one and nyxd-serve on the other."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-rust-")
        self.engine_folder = os.path.join(self.root, "engine")
        keeps_the_newest(self.engine_folder)
        self.server_folder = os.path.join(self.root, "server")
        self.styles = os.path.join(self.root, "styles")
        os.makedirs(self.styles)
        with io.open(os.path.join(self.styles, "pack.csv"), "w", encoding="utf-8", newline="") as handle:
            handle.write(PACK)
        self.process = None
        self.works = None

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def start(self):
        """Copy the library built in engine_folder and start both on their copies."""
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(StillHost(), self.engine_folder, self.styles)
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO, "--styles", self.styles], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def stats(self):
        """The engine's statistics, its folder named as the server's copy."""
        status, answer = self.works.answer_stats({web.CLIENT: "127.0.0.1"})
        answer["disk"]["folder"] = os.path.realpath(self.server_folder)
        return status, answer

    def ask(self, method, path, body=None, raw=None):
        """(status, headers, bytes) of one request to nyxd-serve."""
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, lowered(answer.headers), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, lowered(error.headers), error.read()

    def same(self, expected, method, path, body=None, raw=None):
        status, headers, data = self.ask(method, path, body, raw)
        said = without_new(json.loads(data.decode("utf-8")), path)
        self.assertEqual((status, said), (expected[0], expected[1]), "%s %s %r" % (method, path, body))
        self.assertEqual(headers.get("cache-control"), "no-store")
        return json.loads(data.decode("utf-8"))


def without_new(answer, path):
    """The app's server says more than the engine's own code did (Library's filters and versions,
    Statistics' choices): that has tests of its own, here only what both say is compared."""
    if path == "/library/search":
        for picture in answer.get("pictures", []):
            picture.pop("made", None)
        for key in ("sources", "sizes", "samplers"):
            answer.get("choices", {}).pop(key, None)
    elif path == "/stats":
        for key in ("all", "days", "last"):
            answer.pop(key, None)
        for key in ("lora", "time"):
            answer.get("settings", {}).pop(key, None)
    return answer


def lowered(headers):
    """Headers by their names in lower case (HTTP's names have no case)."""
    return dict((name.lower(), value) for name, value in headers.items())


def build_rich(folder):
    """A library with something of every kind. Returns the ids worth asking about."""
    library = Library(folder)
    with io.open(os.path.join(folder, "names.json"), "w", encoding="utf-8") as handle:
        json.dump({"sampler": {"euler_ancestral": "Euler a"}, "scheduler": {"karras": "Karras"}, "other": {"x": "y"}}, handle)
    ids = {}
    base = {"negative": "blurry, lowres", "steps": 20, "sampler": "euler_ancestral", "scheduler": "karras", "width": 40, "height": 48}
    # The oldest sheets go past KEEP_SHEETS: their drafts are thrown away, one picked survives.
    for number in range(KEEP_SHEETS + 3):
        sheet = "sheet-%02d" % number
        for place in range(2):
            params = dict(base, prompt=u"sheet %d, Маяк на скале \U0001F30A, \"quoted\" <lora:sub\\Detail One:0.7> %s" % (number, "ab" if place else "cd"),
                          model="sd\\Model%d.safetensors [0a1b2c3d]" % (number % 3), cfg=5 if place else 5.0, seed=number * 10 + place,
                          cards=[{"source": "pack.csv", "name": "STYLE_Ink_Wash"}, {"source": "gone.csv", "name": "mood-calm-sea"},
                                 {"source": "", "name": "Unknown"}][: (number % 3) + 1])
            record = library.add(picture((number * 10 % 255, place * 90, 60)), params, sheet)
            ids.setdefault("drafts", []).append(record["id"])
            if number == 0 and place == 0:
                library.mark(record["id"], {"picked": True})  # survives the pruning
    drafts = ids["drafts"]
    newest = drafts[-6:]
    # Versions of every kind on one picked draft.
    draft = newest[0]
    library.mark(draft, {"picked": True, "station": "fix"})
    finished = library.add(picture(), dict(base, prompt="p", finish={"enlarge_only": False, "tiles": 4}), "x", parent=draft, kind="final", made_from=draft)["id"]
    repainted = library.add(picture(), dict(base, prompt="p", repaint={"mask": 1}, fixed="repaint"), "x", parent=draft, kind="final", made_from=finished)["id"]
    adjusted = library.add(picture(), dict(base, prompt="p", repaint={"mask": 1}, fixed="adjust", adjust={"from": finished, "look": "Warm", "stack": [1, 2]}),
                           "x", parent=draft, kind="final", made_from=repainted)["id"]
    lettered = library.add(picture(), dict(base, prompt="p", fixed="letter"), "x", parent=draft, kind="final", made_from=adjusted)["id"]
    # Lettered, then made again: relettering.
    second = newest[1]
    library.mark(second, {"picked": True})
    library.add(picture(), dict(base, prompt="p", fixed="letter"), "x", parent=second, kind="final", made_from=second)
    library.add(picture(), dict(base, prompt="p", fixed="anatomy"), "x", parent=second, kind="final", made_from=second)
    # Variants: one chosen, one left; another draft's variants never chosen.
    third = newest[2]
    library.mark(third, {"picked": True})
    chosen = library.add(picture(), dict(base, prompt="p", fixed="anatomy"), "x", parent=third, kind="variant")["id"]
    library.add(picture(), dict(base, prompt="p", fixed="anatomy"), "x", parent=third, kind="variant")
    library.promote(chosen, third)
    library.add(picture(), dict(base, prompt="p", fixed="x"), "x", parent=newest[3], kind="variant")
    library.mark(newest[4], {"rejected": True})
    # Picked, and off the tray after its Hires fix: still counted as chosen.
    done = drafts[-8]
    library.mark(done, {"picked": True})
    library.add(picture(), dict(base, prompt="p", finish={"enlarge_only": False}), "x", parent=done, kind="final", made_from=done)
    library.finished(done)
    library.mark(done, {"picked": False})
    ids["done"] = done
    # Redrawn, then changed with words by an edit model: the mark that is its own names the tool.
    fifth = newest[5]
    library.mark(fifth, {"picked": True})
    redraw = {"prompt": "p", "strength": 0.5, "seed": 1}
    redrawn = library.add(picture(), dict(base, prompt="p", redraw=redraw), "x", parent=fifth, kind="final", made_from=fifth)["id"]
    library.add(picture(), dict(base, prompt="p", redraw=redraw, instruct={"words": "night", "model": "k", "seed": 2}), "x",
                parent=fifth, kind="final", made_from=redrawn)
    # Shown early: its files are not kept by the page.
    early = library.add(picture(), dict(base, prompt="early one"), "sheet-early")["id"]
    library.keep_early(early, b"state")
    # Taken in from outside: not counted by Statistics.
    imported = library.add(picture(), {"prompt": "", "imported": True, "width": 40, "height": 48}, "sheet-import")["id"]
    # Plots and comparisons, counted apart: the oldest go past the limit, one of a plot is kept.
    for number in range(KEEP_SHEETS + 2):
        for place in range(2):
            where = {"compare": {"at": place, "labels": ["A", "B"]}} if number % 2 else {"matrix": {"x": place, "y": 1, "z": 2, "xs": ["1", "2"], "ys": ["3", "4"]}}
            record = library.add(picture(), dict(base, prompt="trial", **where), "trial-%02d" % number)
            if number == 0 and place == 0:
                library.mark(record["id"], {"picked": True})
    # Films, sounds, meshes, each with a finished version for one.
    media = {}
    for key, add, ending in (("video", library.add_video, ".mp4"), ("audio", library.add_sound, ".flac"), ("mesh", library.add_mesh, ".glb")):
        made = os.path.join(folder, "made" + ending)
        for turn in range(2):
            with io.open(made, "wb") as handle:
                handle.write(b"x" * (2000 + turn))
            about = {"frames": 9, "fps": 8, "seconds": 1.1, "sound": True, "rate": 44100, "channels": 2, "vertices": 8, "faces": 12}
            record = add(made, picture(), dict(base, prompt="%s %d" % (key, turn)), "sheet-" + key, about)
            media.setdefault(key, []).append(record["id"])
        with io.open(made, "wb") as handle:
            handle.write(b"y" * 100)
        add(made, picture(), dict(base, prompt="%s final" % key), "x", about, kind="final", parent=media[key][0])
    library.close()
    ids.update({"draft": draft, "finished": finished, "repainted": repainted, "adjusted": adjusted, "lettered": lettered,
                "second": second, "third": third, "fifth": fifth, "chosen": chosen, "early": early, "imported": imported, "media": media})
    return ids


SEARCHES = [
    {}, {"words": "маяк"}, {"words": "МАЯК скале"}, {"words": "ab"}, {"words": "cd sheet"}, {"words": "lowres"}, {"words": "\"quoted\""},
    {"words": "nothing-like-this"}, {"words": "   "}, {"words": u"\U0001F30A"}, {"words": "sheet 1"},
    {"card": {"source": "pack.csv", "name": "STYLE_Ink_Wash"}}, {"card": {"source": "gone.csv", "name": "mood-calm-sea"}}, {"card": {"name": ""}},
    {"model": "model1.SAFETENSORS"}, {"model": "other\\Model2.safetensors [ffff]"}, {"lora": "detail one"}, {"lora": "nope"},
    {"models": ["model1.SAFETENSORS", "sd\\Model2.safetensors [ffff]"]}, {"models": []}, {"models": ["gone"]}, {"models": ["model1.safetensors"], "model": "model2.safetensors"},
    {"since": "1"}, {"until": 1}, {"since": "x"}, {"mark": "picked"}, {"mark": "rejected"}, {"mark": "unmarked"}, {"mark": "bogus"},
    {"offset": 3, "limit": 2}, {"offset": "5"}, {"offset": 10 ** 6}, {"limit": 0}, {"limit": -4}, {"limit": "many"}, {"limit": 10 ** 6},
    {"words": "sheet", "mark": "picked", "model": "model0.safetensors", "offset": 0, "limit": 1},
]


class SameAnswersTest(Both):
    def test_a_rich_library(self):
        ids = build_rich(self.engine_folder)
        self.start()
        works = self.works
        self.same((200, works.answer_library()[1]), "GET", "/library")
        everything = [record["id"] for record in works.library.records()]
        for picture_id in everything + ["nope", "", "../library.db"]:
            self.same(works.answer_versions({"id": picture_id}), "GET", "/picture/versions?id=" + urllib.request.quote(picture_id))
        versions = works.answer_versions({"id": ids["fifth"]})[1]["versions"]
        self.assertEqual([(one.get("made"), one.get("tool")) for one in versions][-2:], [("fixed", "redraw"), ("fixed", "instruct")])
        stats = self.stats()
        self.same(stats, "GET", "/stats")
        self.assertGreater(stats[1]["disk"]["gone"], 0)
        for query in SEARCHES:
            self.same(works.answer_library_search(query), "POST", "/library/search", query)
        for raw in (b"not json", b"[1, 2]", b"", b"null"):
            self.same(works.answer_library_search({}), "POST", "/library/search", raw=raw)
        # Sheets of the other media are the engine's own (Library.sheets(medium=...)).
        for medium in ("film", "sound", "mesh"):
            self.assertTrue(works.library.sheets(medium=medium))

    def test_every_kept_film_and_sound_is_listed(self):
        """[VIDEO-028] Of films, sounds and 3D models older than the newest twelve batches the files stayed, and no list had them."""
        library = Library(self.engine_folder)
        about = {"frames": 9, "fps": 8, "seconds": 1.1, "sound": True, "rate": 44100, "channels": 2, "vertices": 8, "faces": 12}
        made = os.path.join(self.engine_folder, "made.bin")
        for add in (library.add_video, library.add_sound, library.add_mesh):
            for turn in range(15):
                with io.open(made, "wb") as handle:
                    handle.write(b"x" * (100 + turn))
                record = add(made, picture(), {"prompt": str(turn), "width": 40, "height": 48}, "%s-%d" % (add.__name__, turn), about)
                library.mark(record["id"], {"picked": True})  # a picked one is not pruned
        library.close()
        self.start()
        for path in ("/videos", "/sounds", "/meshes"):
            self.assertEqual(len(self.ask_for(path)["sheets"]), 15, path)

    def test_the_clearing_leaves_a_persons_work_and_what_the_queue_needs(self):
        """[PLOT-011] [PLOT-012] The oldest batch was cleared with the draft a waiting Hires fix was asked for, and
        with what a person had lettered; both programs keep the same."""
        library = Library(self.engine_folder)
        ids = {}
        for name in ("plain", "lettered", "damaged", "filmed", "film gone", "asked"):
            ids[name] = library.add(picture(), {"prompt": name}, "oldest")["id"]
        ids["filled"] = library.add(picture(), {"prompt": "x", "matrix": {"x": 0, "y": 0, "xs": ["1", "2"], "ys": []}}, "plot")["id"]
        for name, ending in (("lettered", ".letter.json"), ("damaged", ".letter-damaged.json")):
            with io.open(os.path.join(library.images, ids[name] + ending), "w") as handle:
                handle.write(u"{}")
        films = {}
        for name in ("filmed", "film gone"):
            made = os.path.join(self.engine_folder, "made.mp4")
            with io.open(made, "wb") as handle:
                handle.write(b"x" * 100)
            films[name] = library.add_video(made, picture(), {"prompt": "film", "first": ids[name]}, "films", {"frames": 9, "fps": 8, "seconds": 1.1})["id"]
        with library._lock:
            library._records[films["film gone"]]["gone"] = True
            library._touch(films["film gone"])
            with library._lock:
                library._save()
        for number in range(KEEP_SHEETS - 1):
            library.add(picture(), {"prompt": "x"}, "batch %d" % number)
            library.add(picture(), {"prompt": "x", "matrix": {"x": 0, "y": 0, "xs": ["1"], "ys": []}}, "plot %d" % number)
        library.close()
        self.start()
        self.same((200, self.works.answer_library()[1]), "GET", "/library")
        oldest = next(sheet for sheet in self.ask_for("/library")["sheets"] if sheet["id"] == "oldest")
        self.assertEqual(set(oldest["deletes"]), set(ids[one] for one in ("plain", "film gone", "asked")))

        def keep(sheet, **params):
            head = json.dumps({"width": 1, "height": 1, "alpha": False, "params": dict(params, prompt="new"), "sheet": sheet}).encode("utf-8")
            self.assertEqual(self.ask("POST", "/worker/pictures/keep", raw=struct.pack("<I", len(head)) + head + b"123")[0], 200)
            self.works.library.add(picture(), dict(params, prompt="new"), sheet)

        def left():
            there = lambda folder, one: os.path.isfile(os.path.join(folder, "images", ids[one] + ".png"))
            server = set(one for one in ids if there(self.server_folder, one))
            self.assertEqual(server, set(one for one in ids if there(self.engine_folder, one)))
            return server

        jobs = [self.ask_for("/worker/jobs", {"kind": kind, "request": request, "total": 1})["job"]["id"]
                for kind, request in (("finish", {"ids": [ids["asked"]], "how": {}}), ("matrix", {"sheet": "plot", "cells": []}))]
        self.works.library.needed = lambda: set([ids["asked"], "plot"])
        keep("new batch")
        keep("new plot", matrix={"x": 0, "y": 0, "xs": ["1"], "ys": []})
        self.assertEqual(left(), set(ids) - set(["plain", "film gone"]))
        for name in ("lettered", "damaged"):
            self.assertTrue(any(one.startswith(ids[name] + ".letter") for one in os.listdir(os.path.join(self.server_folder, "images"))), name)
        # Nothing waits with them any more: they go with the next ones.
        for job in jobs:
            self.ask_for("/jobs/cancel", {"job": job})
        self.works.library.needed = lambda: set()
        keep("newer batch")
        keep("newer plot", matrix={"x": 0, "y": 0, "xs": ["1"], "ys": []})
        self.assertEqual(left(), set(["lettered", "damaged", "filmed"]))

    def ask_for(self, path, body=None):
        return json.loads(self.ask("GET" if body is None else "POST", path, body)[2].decode("utf-8"))

    def test_what_only_the_app_asks(self):
        ids = build_rich(self.engine_folder)
        self.start()
        found = self.ask_for("/library/search", {"limit": 200})
        by_id = dict((one["id"], one) for one in found["pictures"])
        # The versions made of a picture, and the stage it is at.
        chain = ids["fifth"] if ids["fifth"] in by_id else next(one["id"] for one in found["pictures"] if one["made"])
        self.assertTrue(by_id[chain]["made"])
        stages = dict((stage, set(one["id"] for one in self.ask_for("/library/search", {"stage": stage, "limit": 200})["pictures"]))
                      for stage in ("draft", "finished", "fixed"))
        self.assertEqual(stages["draft"], set(one["id"] for one in found["pictures"] if not one["made"]))
        self.assertEqual(stages["finished"] | stages["fixed"], set(one["id"] for one in found["pictures"] if one["made"]))
        self.assertTrue(stages["finished"] and stages["fixed"])
        # Shapes and sources part the library without rest or overlap; an unknown one filters nothing.
        for key, values in (("shape", ("portrait", "landscape", "square")), ("source", ("sheet", "plot", "similar", "imported"))):
            totals = [self.ask_for("/library/search", {key: value})["total"] for value in values]
            self.assertEqual(sum(totals), found["total"], key)
        self.assertEqual(self.ask_for("/library/search", {"shape": "round"})["total"], found["total"])
        self.assertEqual(sum(one["count"] for one in found["choices"]["sources"]), found["total"])
        # A setting by the name the page shows, numbers by their worth.
        sampled = self.ask_for("/library/search", {"sampler": "Euler a"})["total"]
        self.assertEqual([one["count"] for one in found["choices"]["samplers"] if one["name"] == "Euler a"], [sampled])
        self.assertEqual(self.ask_for("/library/search", {"sampler": "euler_ancestral"})["total"], 0)
        five = self.ask_for("/library/search", {"cfg": "5"})["total"]
        self.assertGreater(five, 0)
        self.assertEqual(five, self.ask_for("/library/search", {"cfg": 5.0})["total"])
        one = next(one for one in found["pictures"] if one["params"].get("seed") is not None)
        seed = str(one["params"].get("subseed", one["params"].get("seed")))
        self.assertIn(one["id"], [x["id"] for x in self.ask_for("/library/search", {"seed": " %s " % seed})["pictures"]])
        self.assertEqual(self.ask_for("/library/search", {"seed": "no"})["total"], 0)
        # Orders: the same pictures, each in its own.
        every = set(by_id)
        for sort, key in (("newest", lambda one: -one["created"]), ("oldest", lambda one: one["created"]),
                          ("resolution", lambda one: -one["width"] * one["height"])):
            listed = self.ask_for("/library/search", {"sort": sort, "limit": 200})["pictures"]
            self.assertEqual(set(one["id"] for one in listed), every, sort)
            self.assertEqual([key(one) for one in listed], sorted(key(one) for one in listed), sort)
        for sort in ("model", "size", "edited"):
            self.assertEqual(set(one["id"] for one in self.ask_for("/library/search", {"sort": sort, "limit": 200})["pictures"]), every, sort)
        # Every id of a search, past its page, the newest version of a picked one.
        listed = self.ask_for("/library/search", {"ids": True, "limit": 1})
        self.assertEqual((listed["total"], len(listed["ids"])), (found["total"], found["total"]))
        self.assertEqual(listed["ids"], [one["final"] or one["id"] for one in found["pictures"]])

    def test_words_as_they_are_written_and_as_they_are_typed(self):
        """[UI-044] Words with a comma, brackets of a prompt, another case of ё or the other keyboard layout found nothing."""
        sheet = self.library_of([r"hatsune miku \(vocaloid\), long_hair", u"\u0442\u0451\u043c\u043d\u0430\u044f \u0451\u043b\u043a\u0430", "a fox"])
        self.start()
        cases = [("(vocaloid)", [0]), ("miku, hatsune,", [0]), ("long hair", [0]), ("LONG_HAIR", [0]), (u"\u0442\u0435\u043c\u043d\u0430\u044f \u0435\u043b\u043a\u0430", [1]),
                 (u"\u0430\u0449\u0447", [2]), ("tkrf", [1]), (" , ", [0, 1, 2]), ("fox miku", [])]
        for words, places in cases:
            _status, _headers, data = self.ask("POST", "/library/search", {"words": words})
            found = sorted(one["id"] for one in json.loads(data.decode("utf-8"))["pictures"])
            self.assertEqual(found, sorted(sheet[place] for place in places), words)

    def library_of(self, prompts):
        """A library of one picture for each prompt; their ids."""
        library = Library(self.engine_folder)
        ids = [library.add(picture((40, 90, 60)), {"prompt": prompt, "negative": "", "steps": 20, "width": 40, "height": 48}, "words")["id"] for prompt in prompts]
        library.close()
        return ids

    def test_statistics_count_pictures_alone(self):
        """[STATS-001] A film, a sound or a 3D model is no picture made: a row opened its pictures
        in the library and showed fewer than it had counted."""
        build_rich(self.engine_folder)
        self.start()
        made = [record for record in self.works.library.records()
                if record.get("kind", "draft") == "draft" and "imported" not in record["params"]]
        other = [record for record in made if record.get("video") or record.get("audio") or record.get("mesh")]
        self.assertTrue(other)
        whole = self.ask_for("/stats")
        self.assertEqual((whole["pictures"], whole["all"]["pictures"]), (len(made) - len(other), len(made) - len(other)))
        self.same(self.stats(), "GET", "/stats")

    def test_a_row_of_statistics_opens_just_what_it_counted(self):
        """[STATS-002] The library showed the imported pictures of the same value too."""
        build_rich(self.engine_folder)
        self.start()
        whole = self.ask_for("/stats")
        more = 0
        for key, rows in whole["settings"].items():
            for row in rows:
                asked = {key: str(row["value"]), "limit": 1}
                found = self.ask_for("/library/search", dict(asked, source="here"))
                self.assertEqual(found["total"] + found["gone"], row["made"], (key, row))
                every = self.ask_for("/library/search", asked)
                more += every["total"] + every["gone"] - row["made"]
        self.assertGreater(more, 0, "no imported picture shares a value: nothing was tried")

    def test_statistics_by_day_by_time_of_day_and_by_lora(self):
        """[STATS-003] Counted over all pictures, old and deleted ones too, by the clock of this computer;
        the last picked are only those still there, each by its newest version."""
        ids = build_rich(self.engine_folder)
        # Spread over two years, one at a minute to midnight and one a minute after it.
        edge = time.mktime((2026, 3, 9, 23, 59, 0, 0, 0, -1))
        db = sqlite3.connect(os.path.join(self.engine_folder, "library.db"))
        rows = db.execute("SELECT id, body FROM records ORDER BY seq").fetchall()
        for number, (key, body) in enumerate(rows):
            record = json.loads(body)
            record["created"] = edge + 60 * number if number < 2 else edge - 86400 * 7.3 * number
            db.execute("UPDATE records SET created = ?, body = ? WHERE id = ?", (record["created"], json.dumps(record), key))
        db.commit()
        db.close()
        self.start()
        counted = [record for record in self.works.library.records()
                   if record.get("kind", "draft") == "draft" and "imported" not in record["params"]
                   and not (record.get("video") or record.get("audio") or record.get("mesh"))]
        answer = self.ask_for("/stats")

        def tally(name_of):
            found = {}
            for record in counted:
                for name in name_of(record):
                    row = found.setdefault(name, [0, 0, 0])
                    row[0] += 1
                    row[1] += 1 if record.get("picked") or record.get("chosen") else 0
                    row[2] += 1 if record.get("rejected") else 0
            return found

        def numbers(row):
            return [row["made"], row["picked"], row["rejected"]]

        days = [row["day"] for row in answer["days"]]
        self.assertEqual(days, sorted(set(days)))
        self.assertIn("2026-03-09", days)
        self.assertIn("2026-03-10", days)
        self.assertEqual(dict((row["day"], numbers(row)) for row in answer["days"]),
                         tally(lambda record: [time.strftime("%Y-%m-%d", time.localtime(record["created"]))]))
        parts = ["night", "morning", "day", "evening"]
        self.assertEqual(dict((row["value"], numbers(row)) for row in answer["settings"]["time"]),
                         tally(lambda record: [parts[time.localtime(record["created"]).tm_hour // 6]]))
        loras = dict((row["value"], numbers(row)) for row in answer["settings"]["lora"])
        self.assertEqual(loras, tally(lambda record: ["Detail One"] if "Detail One" in record["params"]["prompt"] else []))
        self.assertTrue(loras)
        last = answer["last"]
        kept = [record for record in counted if (record.get("picked") or record.get("chosen")) and not record.get("gone")]
        kept.sort(key=lambda record: -record["created"])
        self.assertEqual([one["id"] for one in last], [record["id"] for record in kept][:8])
        self.assertEqual([one["final"] for one in last if one["id"] == ids["draft"]], [ids["lettered"]])
        # A part of it: a day alone, and a time of day as the library finds it.
        whole = answer["days"][-1]
        since = time.mktime(time.strptime(whole["day"], "%Y-%m-%d"))
        self.assertEqual(self.ask_for("/stats?since=%d&until=%d" % (since, since + 86400))["days"], [whole])
        self.assertEqual(self.ask_for("/library/search", {"time": "noon"})["total"], 0)

    def test_statistics_of_a_part(self):
        build_rich(self.engine_folder)
        self.start()
        whole = self.ask_for("/stats")
        self.assertEqual(whole["pictures"], whole["all"]["pictures"])
        models = [one["name"] for one in whole["all"]["models"]]
        parts = [self.ask_for("/stats?model=%s" % urllib.request.quote(name)) for name in models]
        self.assertEqual([part["pictures"] for part in parts], [one["count"] for one in whole["all"]["models"]])
        self.assertTrue(all([row["value"] for row in part["settings"]["model"]] == [name] for part, name in zip(parts, models)))
        # A family is asked for by its checkpoints, a name a line; none of them here is an empty answer.
        two = self.ask_for("/stats?models=%s" % urllib.request.quote("\n".join(models[:2])))
        self.assertEqual(two["pictures"], sum(one["count"] for one in whole["all"]["models"][:2]))
        self.assertEqual(self.ask_for("/stats?models=gone")["pictures"], 0)
        self.assertEqual(sum(self.ask_for("/stats?source=%s" % source)["pictures"] for source in whole["all"]["sources"]), whole["pictures"])
        future = self.ask_for("/stats?since=99999999999")
        self.assertEqual((future["pictures"], future["cards"], future["all"]["pictures"]), (0, [], whole["pictures"]))
        self.assertEqual(self.ask_for("/stats?since=nonsense&source=nowhere")["pictures"], whole["pictures"])

    def test_marks_made_on_both(self):
        ids = build_rich(self.engine_folder)
        self.start()
        works = self.works
        gone = next(record["id"] for record in works.library.records() if record.get("gone"))
        draft = ids["drafts"][-1]
        marks = [
            {"id": draft, "picked": True}, {"id": draft, "rejected": True}, {"id": draft, "station": "letter"},
            {"id": draft, "station": "nowhere"}, {"id": draft, "picked": "yes", "rejected": 1}, {"id": draft, "picked": True, "rejected": True},
            {"id": ids["finished"], "picked": True}, {"id": gone, "picked": True}, {"id": "nope", "picked": True}, {"id": None},
            {"id": ids["done"], "station": "letter"}, {"id": ids["done"], "picked": False}, {"id": ids["done"], "rejected": True}, {"picked": True}, {"id": ids["early"], "rejected": True, "extra": [1, 2]},
        ]
        for mark in marks:
            self.same(works.answer_mark(mark), "POST", "/mark", mark)
        self.same(works.answer_mark({}), "POST", "/mark", raw=b"{broken")
        self.same((200, works.answer_library()[1]), "GET", "/library")
        self.same(self.stats(), "GET", "/stats")
        self.same(works.answer_library_search({"mark": "rejected"}), "POST", "/library/search", {"mark": "rejected"})

    def test_many_marked_by_one_request(self):
        """[LIB-047] The tray was emptied picture by picture, and nothing else answered meanwhile."""
        ids = build_rich(self.engine_folder)
        self.start()
        gone = next(record["id"] for record in self.works.library.records() if record.get("gone"))
        tray = [one["id"] for one in self.ask_for("/library")["tray"]]
        self.assertGreater(len(tray), 2)
        off = self.ask_for("/mark", {"ids": tray + [tray[0], gone, "nope", None, 7], "picked": False})
        self.assertEqual((off["marked"], off["tray"]), (tray, []))
        self.assertEqual(self.ask_for("/library")["tray"], [])
        # On the disk too, for the engine beside it.
        with contextlib.closing(sqlite3.connect(os.path.join(self.server_folder, "library.db"))) as db:
            self.assertEqual(db.execute("SELECT id FROM records WHERE picked = 1 AND id IN (%s)" % ",".join("?" * len(tray)), tray).fetchall(), [])
        back = self.ask_for("/mark", {"ids": tray, "picked": True})
        self.assertEqual([one["id"] for one in back["tray"]], tray)
        self.assertEqual(back["sheets"], self.ask_for("/library")["sheets"])
        # Each as if it was marked alone.
        draft = ids["drafts"][-1]
        after = self.ask_for("/mark", {"ids": [draft], "rejected": True})
        one = next(one for sheet in after["sheets"] for one in sheet["pictures"] if one["id"] == draft)
        self.assertEqual((one["picked"], one["rejected"]), (False, True))
        self.assertEqual(self.ask_for("/mark", {"ids": [], "picked": True})["marked"], [])

    def test_an_older_version_on_top_again(self):
        """[FIX-037] The version chosen is the newest one again, as a copy of it: nothing is deleted."""
        ids = build_rich(self.engine_folder)
        self.start()
        draft = ids["draft"]

        def current(picture_id):
            status, _headers, data = self.ask("POST", "/picture/current", {"id": picture_id})
            return status, json.loads(data.decode("utf-8"))

        def seen():
            # Both read what the app wrote alike.
            library = Library(self.server_folder)
            try:
                said = json.loads(self.ask("GET", "/picture/versions?id=" + draft)[2].decode("utf-8"))["versions"]
                tray = [one for one in json.loads(self.ask("GET", "/library")[2].decode("utf-8"))["tray"] if one["id"] == draft][0]
                self.assertEqual(json.loads(json.dumps(library.versions(draft)[1])), said)
                self.assertEqual(json.loads(json.dumps([one for one in library.tray() if one["id"] == draft][0])), tray)
                return said, tray
            finally:
                library.close()

        first, before = seen()
        self.assertEqual([one["made"] for one in first], ["draft", "finished", "fixed", "adjusted", "lettered"])
        self.assertEqual((before["last"], before["clean"]), ("lettered", ids["adjusted"]))
        # The newest is left as it is.
        status, answer = current(ids["lettered"])
        self.assertEqual((status, answer["made"], answer["picture"]["id"]), (200, False, ids["lettered"]))
        was = first
        for name, made, last, reached in (("adjusted", "adjusted", "fixed", "fixed"), ("lettered", "lettered", "lettered", "fixed"),
                                          ("draft", "draft", "draft", "draft"), ("finished", "finished", "finished", "finished"),
                                          ("repainted", "fixed", "fixed", "fixed")):
            status, answer = current(ids[name])
            self.assertEqual((status, answer["made"]), (200, True), name)
            top = answer["picture"]["id"]
            versions, tray = seen()
            self.assertEqual([one["id"] for one in versions], [one["id"] for one in was] + [top], "nothing is deleted: " + name)
            self.assertEqual((versions[-1]["made"], versions[-1]["again"], versions[-1]["tool"]), (made, True, {one["id"]: one["tool"] for one in first}[ids[name]]))
            self.assertEqual((tray["final"], tray["last"], tray["reached"]), (top, last, reached), name)
            self.assertEqual(tray["clean"], ids["adjusted"] if name == "lettered" else top, name)
            self.assertEqual(tray.get("adjusted"), before["adjusted"] if name in ("adjusted", "lettered") else None, name)
            for ending in (".png", "-thumb.jpg"):
                with io.open(os.path.join(self.server_folder, "images", ids[name] + ending), "rb") as one, io.open(os.path.join(self.server_folder, "images", top + ending), "rb") as other:
                    self.assertEqual(one.read(), other.read())
            was = versions
        # A copy put on top again says what it was as well; the picture itself and a version not there, or not chosen, too.
        self.assertEqual(current([one["id"] for one in was if one.get("again")][2])[1]["picture"]["restored"]["made"], "draft")
        gone = next(record["id"] for record in self.works.library.records() if record.get("gone"))
        variant = next(record["id"] for record in self.works.library.records() if record.get("kind") == "variant")
        for odd in (gone, variant, "nope", "", None, 5):
            self.assertEqual(current(odd)[0], 404, odd)
        # A picture with no versions is its own newest.
        alone = ids["early"]
        self.assertEqual((current(alone)[0], current(alone)[1]["made"]), (200, False))

    def test_a_pinned_sheet_on_both(self):
        library = Library(self.engine_folder)
        for number in range(KEEP_SHEETS + 1):
            for _turn in range(2):
                library.add(picture(), {"prompt": "sheet %d" % number}, "s%d" % number)
            if number == 0:
                self.pin(self.engine_folder, "s0")
        library.close()
        self.start()
        answer = self.works.answer_library()[1]
        self.assertEqual((answer["pinned"], answer["sheets"][-1]["id"], len(answer["sheets"])), ("s0", "s0", KEEP_SHEETS + 1))
        self.same((200, answer), "GET", "/library")
        # Whatever stands in the file, both say the same.
        for odd in ("nope", None, 5, ["s2"], "s3"):
            for folder in (self.engine_folder, self.server_folder):
                self.pin(folder, odd)
            self.same((200, self.works.answer_library()[1]), "GET", "/library")

    @staticmethod
    def pin(folder, sheet):
        with io.open(os.path.join(folder, "storage.json"), "w", encoding="utf-8") as handle:
            json.dump({"batches": KEEP_SHEETS, "pinned": sheet}, handle)

    def test_an_empty_library(self):
        Library(self.engine_folder).close()
        self.start()
        self.same((200, self.works.answer_library()[1]), "GET", "/library")
        self.same(self.stats(), "GET", "/stats")
        self.same(self.works.answer_library_search({"words": "x"}), "POST", "/library/search", {"words": "x"})
        self.same(self.works.answer_versions({"id": "x"}), "GET", "/picture/versions?id=x")


class FilesTest(Both):
    def test_pictures_films_sounds_and_meshes(self):
        ids = build_rich(self.engine_folder)
        self.start()
        draft = ids["drafts"][-1]
        for size, kind, name in (("thumb", "image/jpeg", draft + "-thumb.jpg"), ("full", "image/png", draft + ".png")):
            status, headers, data = self.ask("GET", "/image/%s/%s" % (draft, size))
            self.assertEqual((status, headers.get("content-type"), headers.get("cache-control")), (200, kind, "max-age=31536000, immutable"))
            with io.open(os.path.join(self.server_folder, "images", name), "rb") as handle:
                self.assertEqual(data, handle.read())
        status, headers, _data = self.ask("GET", "/image/%s/full" % ids["early"])
        self.assertEqual((status, headers.get("cache-control")), (200, "no-store"), "shown early: not kept")
        # An id of the right shape that is not kept: its first character changed (replacing a
        # letter it may not have would leave it the same).
        first = ids["drafts"][0]
        other = ("1" if first[0] == "0" else "0") + first[1:]
        for path in ("/image/%s/huge" % draft, "/image/nope/full", "/image/..%%2Flibrary.db/full", "/image/%s/full" % other,
                     "/library/%s/video" % draft, "/library/%s/sound" % ids["media"]["video"][0], "/library/nope/mesh"):
            status, headers, data = self.ask("GET", path)
            self.assertEqual((status, json.loads(data.decode("utf-8"))), (404, {"error": "There is no such thing here."}), path)
        gone = next(record["id"] for record in self.works.library.records() if record.get("gone"))
        self.assertEqual(self.ask("GET", "/image/%s/thumb" % gone)[0], 404, "thrown away")
        for key, route, kind in (("video", "video", "video/mp4"), ("audio", "sound", "audio/flac"), ("mesh", "mesh", "model/gltf-binary")):
            made = self.works.library.records()
            film = ids["media"][key][1]
            status, headers, data = self.ask("GET", "/library/%s/%s" % (film, route))
            self.assertEqual((status, headers.get("content-type"), headers.get("cache-control"), len(data)), (200, kind, "no-cache", 2001))
            del made
        # A film is sought in: a range of it.
        film = ids["media"]["video"][1]
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/library/%s/video" % (self.port, film))
        request.add_header("Range", "bytes=10-19")
        with urllib.request.urlopen(request) as answer:
            self.assertEqual((answer.status, answer.headers.get("Content-Range"), len(answer.read())), (206, "bytes 10-19/2001", 10))
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/library/%s/video" % (self.port, film))
        request.add_header("Range", "bytes=5000-6000")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request)
        self.assertEqual(caught.exception.code, 416)
        # The record is there, its file is not.
        # The server lets go of a file a moment after its answer is sent: Windows refuses to
        # delete a file that is still open.
        end = time.time() + 60
        while True:
            try:
                os.remove(os.path.join(self.server_folder, "images", film + ".mp4"))
                break
            except PermissionError:
                if time.time() > end:
                    raise
                time.sleep(0.05)
        self.assertEqual(self.ask("GET", "/library/%s/video" % film)[0], 404)


class TogetherTest(Both):
    """The engine and the server on one library, as in the app."""

    def test_each_sees_what_the_other_wrote(self):
        Library(self.engine_folder).close()
        shutil.copytree(self.engine_folder, self.server_folder)
        library = Library(self.server_folder)
        try:
            self.port = free_port()
            self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                             "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            end = time.time() + 60
            while self.ask_ok() is False and time.time() < end:
                time.sleep(0.05)
            first = library.add(picture(), {"prompt": "first"}, "s1")["id"]
            answer = json.loads(self.ask("GET", "/library")[2])
            self.assertEqual([one["id"] for one in answer["sheets"][0]["pictures"]], [first])
            marked = json.loads(self.ask("POST", "/mark", {"id": first, "picked": True})[2])
            self.assertTrue(marked["picture"]["picked"])
            self.assertTrue(library.get(first)["picked"], "the engine reads the server's mark")
            self.assertFalse(os.path.exists(os.path.join(self.server_folder, "library.db.lock")))
            second = library.add(picture(), {"prompt": "second"}, "s1")["id"]
            library.mark(first, {"station": "fix"})
            answer = json.loads(self.ask("GET", "/library")[2])
            self.assertEqual([one["id"] for one in answer["sheets"][0]["pictures"]], [first, second])
            self.assertEqual(answer["tray"][0]["station"], "fix")
            found = json.loads(self.ask("POST", "/library/search", {"words": "secon"})[2])
            self.assertEqual([one["id"] for one in found["pictures"]], [second])
            # Many marks from the server and writes from the engine at once: none is lost.
            import threading

            def server_marks():
                for turn in range(15):
                    self.ask("POST", "/mark", {"id": second, "station": ("fix", "letter", "done")[turn % 3]})

            thread = threading.Thread(target=server_marks)
            thread.start()
            made = [library.add(picture(), {"prompt": "many %d" % turn}, "s1")["id"] for turn in range(15)]
            thread.join()
            self.assertEqual(library.get(second)["station"], "done")
            answer = json.loads(self.ask("GET", "/library")[2])
            self.assertEqual([one["id"] for one in answer["sheets"][0]["pictures"]], [first, second] + made)
        finally:
            library.close()

    def ask_ok(self):
        try:
            return self.ask("GET", "/library")[0] == 200
        except OSError:
            return False

    def test_a_damaged_database_is_put_aside_while_the_server_runs(self):
        library = Library(self.engine_folder)
        kept = library.add(picture(), {"prompt": "kept"}, "s1")["id"]
        library.close()
        shutil.rmtree(os.path.join(self.engine_folder, "backups"))
        Library(self.engine_folder).close()  # today's copy, now with the picture
        shutil.copytree(self.engine_folder, self.server_folder)
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while self.ask_ok() is False and time.time() < end:
            time.sleep(0.05)
        # Today's copy has the picture; the database is then damaged and holds a later one.
        library = Library(self.server_folder)
        later = library.add(picture(), {"prompt": "later"}, "s1")["id"]
        library.close()
        self.assertEqual(len(json.loads(self.ask("GET", "/library")[2])["sheets"][0]["pictures"]), 2)
        for end in ("-wal", "-shm"):
            if os.path.exists(os.path.join(self.server_folder, "library.db" + end)):
                os.remove(os.path.join(self.server_folder, "library.db" + end))
        with io.open(os.path.join(self.server_folder, "library.db"), "wb") as handle:
            handle.write(b"damaged " * 512)
        self.assertEqual(self.ask("GET", "/library")[0], 500, "a damaged file is said to be so")
        # The engine starts: the server does not hold the file, so it is put aside.
        library = Library(self.server_folder)
        try:
            self.assertEqual([record["id"] for record in library.records()], [kept])
        finally:
            library.close()
        self.assertTrue([name for name in os.listdir(self.server_folder) if ".damaged-" in name])
        answer = json.loads(self.ask("GET", "/library")[2])
        self.assertEqual([one["id"] for one in answer["sheets"][0]["pictures"]], [kept], "the copy, read whole: %s gone" % later)

    def test_before_the_engine_opened_it(self):
        os.makedirs(self.server_folder)
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        status = None
        while time.time() < end:
            try:
                status, headers, data = self.ask("GET", "/library")
                break
            except OSError:
                time.sleep(0.05)
        self.assertEqual(status, 503)
        self.assertIn("not open yet", json.loads(data)["error"])
        self.assertEqual(self.ask("POST", "/mark", {"id": "x", "picked": True})[0], 503)
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "library.db")), "the server never makes the library")
        # The engine opens it: the server answers from then on, without a restart.
        Library(self.server_folder).close()
        self.assertEqual(self.ask("GET", "/library")[0], 200)


if __name__ == "__main__":
    unittest.main()
