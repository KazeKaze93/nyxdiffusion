"""The app's server answers what moved from the engine on feat/rust-letter as the engine's own
code did: the reference cards' list (GET /references), the card pictures' settings (GET
/cards/pictures/settings), a checkpoint's blocks (GET /merge/blocks), a look put on a folder
(POST /adjust/folder), a picture edited in another program (/edits/*), and Letter's glue: the
tray list, its thumbnails, the saved pages and the font files (/letter/page/recent, thumb,
saved, /letter/font).

The data folder is built, copied, and the same questions are put to the engine's Works on one
copy and to nyxd-serve on the other, with a small stand-in engine (test_host_facts.Engine)
answering the server's questions for the host's facts. Corners are put in on purpose: models
named with the host's [hash], files only in a second folder, broken headers, digits past ASCII,
broken index files, pictures whose files are gone, paths that climb out, fonts of every kind.
"""
import io
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from test_library_rust import BINARY, REPO, free_port, lowered, setUpModule  # noqa: E402,F401
from test_host_facts import Engine, Host  # noqa: E402

from nyxdiffusion import edits as edits_module  # noqa: E402
from nyxdiffusion import comic_pages, merging, web  # noqa: E402
from nyxdiffusion.addons import Addons  # noqa: E402
from nyxdiffusion.references import References  # noqa: E402

KEY = "k" * 32
NOT_HERE = (404, {"error": "There is no such thing here."})
LOCAL = {web.CLIENT: "127.0.0.1"}
LOOK = {"name": "Warm", "stack": {"v": 1, "steps": [{"op": "clarity", "amount": 25}]}}


def safetensors(path, keys, meta=None):
    """A small .safetensors file with these tensor names (one F16 each) and that metadata."""
    header, offset = {}, 0
    for key in keys:
        header[key] = {"dtype": "F16", "shape": [1], "data_offsets": [offset, offset + 2]}
        offset += 2
    if meta:
        header["__metadata__"] = meta
    raw = json.dumps(header).encode("utf-8")
    with io.open(path, "wb") as handle:
        handle.write(struct.pack("<Q", len(raw)) + raw + b"\0" * offset)


def png(color, size=(64, 48), mode="RGB"):
    out = io.BytesIO()
    Image.new(mode, size, color).save(out, "PNG")
    return out.getvalue()


class MergingHost(Host):
    """The stand-in host, with a folder of checkpoints of its own and merges as ComfyUI does:
    a checkpoint's blocks read from the first of its checkpoint folders that has it."""

    def __init__(self, folders, merges=True):
        Host.__init__(self)
        self.folders, self.can_merge = folders, merges
        self.listed = []

    def models(self):
        return list(self.listed)

    def model_folders(self):
        return {"checkpoints": list(self.folders), "loras": [], "embeddings": []}

    def merges(self):
        return self.can_merge

    def merge_blocks(self, name):
        for folder in self.folders:
            path = os.path.join(folder, name)
            if os.path.isfile(path):
                return merging.blocks_of(path)
        return []


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-letter-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.process = self.engine = self.works = None
        self.code = REPO
        self.env = {}

    def tearDown(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
        if self.engine is not None:
            self.engine.shutdown()
            self.engine.server_close()
        if self.works is not None:
            self.works.library.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def build(self, host=None):
        """A Works on the engine's folder to put things in before the copy; closed after."""
        works = web.Works(host or Host(), self.engine_folder)
        return works

    def start(self, host=None):
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(host or Host(), self.engine_folder)
        self.works.edits.start = lambda: None   # the engine never watches; the test looks itself
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.server_folder, "--code", self.code],
                                        env=dict(os.environ, NYXD_WORKER_KEY=KEY, **self.env),
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def raw(self, method, path, data=None):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        if method == "POST":
            request.add_header("Origin", "http://127.0.0.1:%d" % self.port)
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, lowered(answer.headers), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, lowered(error.headers), error.read()

    def left_nothing(self, folder):
        """What an answer was written into is gone, a moment after the answer at the latest."""
        end = time.monotonic() + 60
        while os.listdir(folder) and time.monotonic() < end:
            time.sleep(0.02)
        self.assertEqual(os.listdir(folder), [])

    def get(self, path):
        status, _headers, body = self.raw("GET", path)
        return status, json.loads(body.decode("utf-8"))

    def post(self, path, body):
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        status, _headers, answer = self.raw("POST", path, data)
        return status, json.loads(answer.decode("utf-8"))

    def same(self, server, engine, where):
        """Equal as JSON text: every key, in the same order."""
        self.assertEqual(json.dumps(server, ensure_ascii=False), json.dumps(list(engine) if isinstance(engine, tuple) else engine,
                                                                          ensure_ascii=False), where)


# ---------------------------------------------------------------- references, settings, blocks

class ReferencesTest(Both):
    def test_the_cards_and_the_ways_for_every_model_asked(self):
        references = References(os.path.join(self.engine_folder, "references"))
        for n, name in enumerate(["one", u"Тушь", ""]):
            references.add(Image.new("RGB", (40 + n, 30), (n * 60, 90, 160)), name)
        host = Host()
        host.more_models.append("anima-like")
        self.start(host)
        questions = [{}, {"model": ""}, {"model": "fake-a"}, {"model": "anima-like"}, {"model": "not listed"},
                     {"model": "\x00"}, {"model": "fake-a [0123abcd]"}]
        for query in questions:
            status, answer = self.get("/references?" + urllib.parse.urlencode(query))
            self.same([status, answer], self.works.answer_references(query), query)
        # A key said twice: the first is taken, as the engine's routes take it.
        status, answer = self.get("/references?model=anima-like&model=fake-a")
        self.same([status, answer], self.works.answer_references({"model": "anima-like"}), "twice")

    def test_no_cards_and_a_broken_index(self):
        os.makedirs(os.path.join(self.engine_folder, "references"))
        with io.open(os.path.join(self.engine_folder, "references", "index.json"), "wb") as handle:
            handle.write(b"{not json")
        self.start()
        self.same(list(self.get("/references")), self.works.answer_references({}), "broken index")


class CardPictureSettingsTest(Both):
    def index(self, data=None, raw=None):
        folder = os.path.join(self.engine_folder, "card_pictures")
        os.makedirs(folder, exist_ok=True)
        with io.open(os.path.join(folder, "card_pictures.json"), "wb") as handle:
            handle.write(raw if raw is not None else json.dumps(data).encode("utf-8"))

    def host_with_models(self):
        """Checkpoints in a folder: an SD 1.5 one and another; the host lists one with its [hash]."""
        folder = os.path.join(self.root, "models", "Stable-diffusion")
        os.makedirs(os.path.join(folder, "sub"))
        safetensors(os.path.join(folder, "old15.safetensors"), ["cond_stage_model.transformer.text_model.x"],
                    {"modelspec.architecture": "stable-diffusion-v1"})
        safetensors(os.path.join(folder, "sub", "xl.safetensors"), ["conditioner.embedders.1.model.x"],
                    {"modelspec.architecture": "stable-diffusion-xl-v1-base"})
        host = MergingHost([folder])
        host.listed = ["old15.safetensors [abc123]", "sub\\xl.safetensors", "gone.safetensors"]
        return host

    def ask_all(self, queries):
        for query in queries:
            status, answer = self.get("/cards/pictures/settings?" + urllib.parse.urlencode(query))
            self.same([status, answer], self.works.answer_card_pictures_settings(query), query)

    def test_no_index_yet(self):
        self.start(self.host_with_models())
        self.ask_all([{}, {"model": "old15.safetensors [abc123]"}, {"model": "sub\\xl.safetensors"}, {"model": "unknown"}])

    def test_kept_models_and_seconds_of_every_kind(self):
        cases = [
            {"base": "b", "negative": "n", "kept": True, "model": {"checkpoint": "old15.safetensors", "steps": 20},
             "seconds": {"512x704": 3.5, "768x1024": 7, "x": "slow", "1x1": True}},
            {"kept": "yes", "model": {"checkpoint": "gone.safetensors"}, "seconds": []},
            {"model": {"checkpoint": "elsewhere/old15.safetensors [ffff]"}, "seconds": {"512x704": 1e308}},
            {"model": {"checkpoint": 5}, "base": 7},
            {"model": {"checkpoint": ""}},
            [],
        ]
        for n, data in enumerate(cases):
            with self.subTest(n=n):
                self.setUp()
                try:
                    self.index(data)
                    self.start(self.host_with_models())
                    self.ask_all([{}, {"model": "old15.safetensors [abc123]"}, {"model": "sub\\xl.safetensors"}, {"model": "nope"}])
                finally:
                    self.tearDown()

    def test_a_broken_index_file(self):
        self.index(raw=b"\xff\xfe broken")
        self.start(self.host_with_models())
        self.ask_all([{}, {"model": "old15.safetensors [abc123]"}])


class MergeBlocksTest(Both):
    UNET = ["model.diffusion_model.input_blocks.0.0.weight", "model.diffusion_model.input_blocks.11.1.weight",
            "model.diffusion_model.middle_block.1.weight", "model.diffusion_model.output_blocks.2.0.weight",
            "model.diffusion_model.out.2.weight", "model.diffusion_model.time_embed.0.weight", "first_stage_model.x"]

    def folders(self):
        first, second = os.path.join(self.root, "a"), os.path.join(self.root, "b")
        os.makedirs(first)
        os.makedirs(os.path.join(second, "sub"))
        safetensors(os.path.join(first, "unet.safetensors"), self.UNET)
        # In the second folder only, and one of the same name there that the first hides.
        safetensors(os.path.join(second, "sub", "deep.safetensors"), self.UNET[2:4])
        safetensors(os.path.join(second, "unet.safetensors"), ["model.diffusion_model.input_blocks.5.x"])
        # Digits past ASCII (Python's \d reads them), numbers past any integer type, zeros.
        safetensors(os.path.join(first, "odd.safetensors"), [
            u"model.diffusion_model.input_blocks.٣.x", u"model.diffusion_model.output_blocks.\U0001d7d7\U0001d7ce.x",
            "model.diffusion_model.input_blocks.000.x", "model.diffusion_model.output_blocks.123456789012345678901234567890.x",
            "model.diffusion_model.output_blocks.99999999999999999999999999999.x", "model.diffusion_model.input_blocks.7.x"])
        safetensors(os.path.join(first, "base-only.safetensors"), ["model.diffusion_model.time_embed.0.weight", "x"])
        safetensors(os.path.join(first, "no-unet.safetensors"), ["transformer.blocks.0.x"])
        with io.open(os.path.join(first, "broken.safetensors"), "wb") as handle:
            handle.write(b"\x10\x00\x00\x00\x00\x00\x00\x00{not json at all")
        os.makedirs(os.path.join(first, "a-folder.safetensors"))
        return [first, second]

    def test_every_checkpoint_and_corner(self):
        host = MergingHost(self.folders())
        host.listed = ["unet.safetensors", "sub\\deep.safetensors", "odd.safetensors", "base-only.safetensors",
                       "no-unet.safetensors", "broken.safetensors", "a-folder.safetensors", "missing.safetensors"]
        self.start(host)
        for name in host.listed + ["not listed", "", "UNET.safetensors"]:
            status, answer = self.get("/merge/blocks?" + urllib.parse.urlencode({"model": name}))
            self.same([status, answer], self.works.answer_merge_blocks({"model": name}), name)
        self.same(list(self.get("/merge/blocks")), self.works.answer_merge_blocks({}), "no model")

    def test_a_host_that_does_not_merge(self):
        host = MergingHost(self.folders(), merges=False)
        host.listed = ["unet.safetensors"]
        self.start(host)
        for name in ("unet.safetensors", "other"):
            self.same(list(self.get("/merge/blocks?model=" + urllib.parse.quote(name))), self.works.answer_merge_blocks({"model": name}), name)


# ---------------------------------------------------------------- a look on a folder

class AdjustFolderTest(Both):
    def setUp(self):
        Both.setUp(self)
        self.pictures = os.path.join(self.root, "pictures")
        os.makedirs(self.pictures)

    def start_capturing(self):
        self.build().library.close()   # the engine makes the library; the server opens it
        self.start()
        self.submitted = []
        self.works.queue.submit = lambda kind, request, count: self.submitted.append((kind, request, count)) or {"id": "job"}

    def records(self, works_or_folder):
        """The library's pictures, without what is made anew each time (ids, times, sheets)."""
        if isinstance(works_or_folder, str):
            works = web.Works(Host(), works_or_folder)
            try:
                return self.records(works)
            finally:
                works.library.close()
        found = []
        for sheet in works_or_folder.answer_library()[1]["sheets"]:
            for picture in sheet["pictures"]:
                found.append((picture["params"], picture["width"], picture["height"], picture.get("kind")))
        return sorted(found, key=lambda one: json.dumps(one, sort_keys=True))

    def next_job(self):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/worker/jobs/next" % self.port)
        request.add_header("x-nyxd-worker-key", KEY)
        with urllib.request.urlopen(request, timeout=60) as answer:
            return json.loads(answer.read().decode("utf-8"))["job"]

    def names_of(self, folder, pictures):
        """The files a job's pictures were taken in from, in the job's order."""
        if folder is None:
            return [self.works.library.get(source)["params"]["imported"] for source, _graded in pictures]
        works = web.Works(Host(), folder)
        try:
            return [works.library.get(source)["params"]["imported"] for source, _graded in pictures]
        finally:
            works.library.close()

    def test_refusals_say_the_same(self):
        empty = os.path.join(self.root, "empty")
        os.makedirs(empty)
        with io.open(os.path.join(empty, "notes.txt"), "w") as handle:
            handle.write("x")
        broken = os.path.join(self.root, "broken")
        os.makedirs(broken)
        with io.open(os.path.join(broken, "a.png"), "wb") as handle:
            handle.write(b"not a png")
        os.makedirs(os.path.join(broken, "folder.png"))
        self.start_capturing()
        cases = [{}, {"look": LOOK}, {"look": LOOK, "folder": ""}, {"look": LOOK, "folder": "   "},
                 {"look": LOOK, "folder": os.path.join(self.root, "nope")}, {"look": LOOK, "folder": empty},
                 {"look": LOOK, "folder": broken}, {"look": {"name": "x"}, "folder": self.pictures},
                 {"look": {"name": "", "stack": {"v": 1, "steps": []}}, "folder": self.pictures},
                 {"look": "Warm", "folder": self.pictures}, {"folder": self.pictures},
                 {"look": {"name": "Bad", "stack": {"v": 1, "steps": [{"kind": "exposure"}]}}, "folder": self.pictures}]
        for body in cases:
            status, answer = self.post("/adjust/folder", body)
            self.same([status, answer], self.works.answer_adjust_folder(dict(body, **LOCAL)), body)
        self.assertEqual(self.submitted, [])

    def test_a_folder_taken_in_and_its_job(self):
        # "Z.png" goes last by the engine's order (lower case) and first by bytes.
        for name, data in [("b.png", png((10, 200, 30))), ("Z.png", png((40, 40, 40))), ("A.JPG", None), ("c.webp", None), ("skip.txt", b"x"),
                           ("bad.jpeg", b"\xff\xd8 nope"), (u"фото.PNG", png((1, 2, 3), (8, 8), "RGBA"))]:
            path = os.path.join(self.pictures, name)
            if data is None:
                Image.new("RGB", (30, 20), (200, 100, 50)).save(path, "JPEG" if name.endswith("JPG") else "WEBP")
            else:
                with io.open(path, "wb") as handle:
                    handle.write(data)
        self.start_capturing()
        for folder in (self.pictures, '"%s"' % self.pictures, "  %s  " % self.pictures):
            status, answer = self.post("/adjust/folder", {"look": LOOK, "folder": folder})
            engine_status, engine = self.works.answer_adjust_folder({"look": LOOK, "folder": folder, web.CLIENT: "127.0.0.1"})
            self.assertEqual((status, engine_status), (200, 200), folder)
            self.assertEqual(sorted(answer), ["job", "left", "next", "pictures", "sheet", "skipped"])
            self.assertEqual((answer["pictures"], answer["skipped"]), (engine["pictures"], engine["skipped"]), folder)
            self.assertEqual(len(answer["sheet"]), 32)
            kind, request, count = self.submitted.pop()
            self.assertEqual((answer["job"]["kind"], answer["job"]["total"]), (kind, count))
            self.assertEqual(answer["job"]["label"], request["label"])
            # The pictures in the job in the order of the folder's files, as the engine has them.
            handed = self.next_job()
            self.assertEqual(handed["request"]["look"], request["look"])
            self.assertEqual(handed["request"]["stack"], request["stack"])
            self.assertEqual(self.names_of(self.server_folder, handed["request"]["pictures"]),
                             self.names_of(None, request["pictures"]), folder)
        self.assertEqual(self.records(self.server_folder), self.records(self.works))

    def test_a_large_folder_goes_on_where_the_last_part_ended(self):
        """[FIX-106] The preset on a folder takes the next pictures, as Hires fix does, never the same ones again."""
        names = ["%s%03d.png" % ("aB"[n % 2], n) for n in range(67)]
        for name in names:
            with io.open(os.path.join(self.pictures, name), "wb") as handle:
                handle.write(png((10, 200, 30), (4, 4)))
        self.start_capturing()
        after, parts = "", []
        while True:
            body = {"look": LOOK, "folder": self.pictures, "after": after}
            status, answer = self.post("/adjust/folder", body)
            engine_status, engine = self.works.answer_adjust_folder(dict(body, **LOCAL))
            self.assertEqual((status, engine_status), (200, 200))
            self.assertEqual([answer[key] for key in ("pictures", "skipped", "next", "left")],
                             [engine[key] for key in ("pictures", "skipped", "next", "left")])
            parts.append((answer["pictures"], answer["next"], answer["left"]))
            after = answer["next"]
            if not after:
                break
        self.assertEqual(parts, [(64, sorted(names, key=str.lower)[63], 3), (3, "", 0)])


# ---------------------------------------------------------------- a picture edited elsewhere

class EditsTest(Both):
    def setUp(self):
        Both.setUp(self)
        self.opened_log = os.path.join(self.root, "opened.log")
        self.env = {"NYXD_OPENED_LOG": self.opened_log}

    def patch_launch(self, launch):
        kept = edits_module.launch
        edits_module.launch = launch
        self.addCleanup(setattr, edits_module, "launch", kept)

    def made(self):
        """A draft and a final of it in the library, and a comic page: their ids."""
        works = self.build()
        try:
            draft = works.library.add(Image.new("RGB", (40, 30), (20, 40, 60)), {"prompt": "a cat", "seed": 5, "width": 40,
                                                                                   "height": 30}, "s1")
            final = works.library.add(Image.new("RGB", (40, 30), (90, 40, 60)), {"prompt": "a cat", "seed": 5, "width": 40,
                                                                                   "height": 30, "fixed": "adjust"}, "s1",
                                      parent=draft["id"], kind="final", made_from=draft["id"])
            imported = works.library.add(Image.new("RGB", (16, 16), (1, 2, 3)), {"prompt": "", "imported": u"My фото!.png",
                                                                                  "width": 16, "height": 16}, "s2")
            return draft["id"], final["id"], imported["id"]
        finally:
            works.library.close()

    def test_editors_open_state_and_take(self):
        draft, final, imported = self.made()
        self.start()
        opened = []
        self.patch_launch(lambda editor, path: opened.append((editor["id"], path)))
        status, editors = self.post("/edits/editors", {})
        engine = self.works.answer_editors(dict(LOCAL))
        self.assertEqual(status, 200)
        self.assertEqual(editors["folder"], os.path.realpath(os.path.join(self.server_folder, "edits")))
        engine[1]["folder"] = editors["folder"]
        self.same([status, editors], engine, "editors")
        # Opening: by id, an editor asked by id or not, unknown pictures, gone files.
        for body in [{"id": draft}, {"id": final, "editor": "system"}, {"id": imported, "editor": "no-such"}, {"id": "nope"}, {}]:
            status, answer = self.post("/edits/open", body)
            self.same([status, answer], self.works.answer_edit_open(dict(body, **LOCAL)), body)
        self.assertEqual(sorted(os.listdir(os.path.join(self.server_folder, "edits"))),
                         sorted(os.listdir(os.path.join(self.engine_folder, "edits"))))
        with io.open(self.opened_log, encoding="utf-8") as handle:
            logged = [line.split("\t") for line in handle.read().splitlines()]
        self.assertEqual([(ident, os.path.basename(path)) for ident, path in logged],
                         [(ident, os.path.basename(path)) for ident, path in opened])
        for name in os.listdir(os.path.join(self.engine_folder, "edits")):
            if name.endswith(".png"):
                with Image.open(os.path.join(self.engine_folder, "edits", name)) as one, \
                        Image.open(os.path.join(self.server_folder, "edits", name)) as other:
                    self.assertEqual((one.mode, one.size, one.tobytes()), (other.mode, other.size, other.tobytes()), name)
        with io.open(os.path.join(self.server_folder, "edits", "edits.json"), encoding="utf-8") as handle:
            server_state = json.load(handle)
        with io.open(os.path.join(self.engine_folder, "edits", "edits.json"), encoding="utf-8") as handle:
            engine_state = json.load(handle)
        for state in (server_state, engine_state):
            for entry in state["files"].values():
                self.assertEqual([type(part) for part in entry.pop("stamp")], [float, float])
        self.assertEqual(server_state, engine_state)
        # The state before anything came back.
        for query in ({"id": draft}, {"id": "x"}, {}):
            self.same(list(self.get("/edits/state?" + urllib.parse.urlencode(query))), self.works.answer_edits_state(query), query)
        # A file dropped on a version: taken in as the newest version of its picture.
        for version, data in [(final, png((200, 10, 10), (40, 30))), (draft, png((5, 5, 5, 128), (12, 9), "RGBA")),
                              ("nope", png((1, 1, 1))), (draft, b""), (draft, b"not a picture"), (imported, png((9, 9, 9)))]:
            status, answer = self.post("/edits/take?id=" + urllib.parse.quote(version), data)
            engine_status, engine_answer = self.works.answer_edit_take(data, {"id": version})
            self.assertEqual(status, engine_status, version)
            if status != 200:
                self.assertEqual(answer, engine_answer, version)
                continue
            for key in ("params", "kind", "width", "height", "station"):
                self.assertEqual(answer["picture"].get(key), engine_answer["picture"].get(key), (version, key))
            self.assertEqual(len(answer["tray"]), len(engine_answer["tray"]))

    def test_a_save_in_the_editor_comes_back(self):
        draft, final, _imported = self.made()
        self.start()
        self.patch_launch(lambda editor, path: None)
        status, opened = self.post("/edits/open", {"id": final, "editor": "system"})
        self.assertEqual(status, 200)
        self.works.answer_edit_open({"id": final, "editor": "system", web.CLIENT: "127.0.0.1"})
        name = opened["file"]
        time.sleep(1.2)
        for folder in (self.server_folder, self.engine_folder):
            Image.new("RGBA", (40, 30), (250, 0, 0, 200)).save(os.path.join(folder, "edits", name), "PNG")
        end = time.time() + 60
        state = {"changes": 0}
        while time.time() < end and not state["changes"]:
            time.sleep(0.3)
            state = self.get("/edits/state?id=" + draft)[1]
        self.assertEqual(state["changes"], 1)
        made = self.works.edits.look(time.time() + 5)
        self.assertEqual(len(made), 1)
        self.assertEqual(self.works.answer_edits_state({"id": draft})[1]["changes"], 1)
        server = self.post("/edits/take?id=nope", b"")  # the server still answers while it watches
        self.assertEqual(server[0], 404)
        self.works.library.close()
        engine_records = web.Works(Host(), self.engine_folder)
        try:
            engine_new = engine_records.library.get(made[0])
        finally:
            engine_records.library.close()
        server_records = web.Works(Host(), self.server_folder)
        try:
            server_new = server_records.library.get(state["newest"])
        finally:
            server_records.library.close()
        self.works = None
        for key in ("params", "kind", "width", "height", "parent", "from"):
            self.assertEqual(server_new.get(key), engine_new.get(key), key)
        self.assertEqual(server_new["from"], final)
        # A second save is one more version, made from the first that came back.
        time.sleep(1.2)
        Image.new("RGB", (40, 30), (0, 250, 0)).save(os.path.join(self.server_folder, "edits", name), "PNG")
        end = time.time() + 60
        while time.time() < end and state["changes"] < 2:
            time.sleep(0.3)
            state = self.get("/edits/state?id=" + draft)[1]
        self.assertEqual(state["changes"], 2)
        server_records = web.Works(Host(), self.server_folder)
        try:
            self.assertEqual(server_records.library.get(state["newest"])["from"], server_new["id"])
        finally:
            server_records.library.close()


class EditsWaitTest(EditsTest):
    def test_a_file_still_being_written_is_left_alone(self):
        draft, final, _imported = self.made()
        self.start()
        self.patch_launch(lambda editor, path: None)
        status, opened = self.post("/edits/open", {"id": final, "editor": "system"})
        self.assertEqual(status, 200)
        path = os.path.join(self.server_folder, "edits", opened["file"])
        # An editor writing for five seconds: the file changes every fifth of a second.
        end = time.time() + 5  # no wait: how long it writes
        n = 0
        while time.time() < end:
            Image.new("RGB", (40, 30), (n % 250, 0, 0)).save(path, "PNG")
            now = time.time()
            os.utime(path, (now, now))
            n += 1
            time.sleep(0.2)
        self.assertEqual(self.get("/edits/state?id=" + draft)[1]["changes"], 0)
        # The engine's reference leaves it alone too, looked at half a second after a change.
        self.works.answer_edit_open({"id": final, "editor": "system", web.CLIENT: "127.0.0.1"})
        engine_path = os.path.join(self.engine_folder, "edits", opened["file"])
        Image.new("RGB", (40, 30), (1, 2, 3)).save(engine_path, "PNG")
        self.assertEqual(self.works.edits.look(os.stat(engine_path).st_mtime + 0.5), [])
        # Left alone, it comes back.
        end = time.time() + 60
        while time.time() < end and not self.get("/edits/state?id=" + draft)[1]["changes"]:
            time.sleep(0.3)
        self.assertEqual(self.get("/edits/state?id=" + draft)[1]["changes"], 1)

    def test_a_state_that_names_no_draft_brings_nothing(self):
        draft, final, _imported = self.made()
        folder = os.path.join(self.engine_folder, "edits")
        os.makedirs(folder)
        # Edited by hand or left by an older run: the "draft" of an entry is a final, or gone.
        files = {"a.png": {"draft": final, "from": final, "stamp": [0.0, 0.0]},
                 "b.png": {"draft": "0" * 32, "from": final, "stamp": [0.0, 0.0]}}
        for name in files:
            Image.new("RGB", (40, 30), (7, 8, 9)).save(os.path.join(folder, name), "PNG")
            os.utime(os.path.join(folder, name), (time.time() - 60, time.time() - 60))
        with io.open(os.path.join(folder, "edits.json"), "w", encoding="utf-8") as handle:
            json.dump({"editor": "", "files": files}, handle, indent=1)
        self.start()
        time.sleep(5)   # two looks of the server's watcher at least
        self.assertEqual(self.get("/edits/state?id=" + final)[1], {"changes": 0, "newest": ""})
        self.assertEqual(self.works.edits.look(time.time()), [])
        with io.open(os.path.join(self.server_folder, "edits", "edits.json"), encoding="utf-8") as handle:
            server = json.load(handle)
        with io.open(os.path.join(self.engine_folder, "edits", "edits.json"), encoding="utf-8") as handle:
            engine = json.load(handle)
        self.assertEqual(server, engine)


# ---------------------------------------------------------------- Letter's glue

class LetterTest(Both):
    def tray(self):
        """Picked pictures: plain, imported, a kept comic page, one whose clean file is gone,
        and one not picked. Their ids."""
        works = self.build()
        try:
            ids = []
            for n, params in enumerate([{"seed": 5}, {"imported": u"фото.png"}, {"seed": ""},
                                        {"page": {"project": "Book", "number": 1}}, {"seed": 9}, {"imported": ""}, {}]):
                made = works.library.add(Image.new("RGB", (60 + n, 40), (n * 30, 50, 90)),
                                         dict({"prompt": "p", "width": 60 + n, "height": 40}, **params), "s%d" % n)
                works.library.mark(made["id"], {"picked": n != 6})
                os.utime(works.library.path(made["id"]), (1700000000 + n * 7, 1700000000 + n * 7))
                ids.append(made["id"])
            os.remove(works.library.path(ids[4]))
            return ids
        finally:
            works.library.close()

    def test_the_tray_list(self):
        self.tray()
        self.start()
        status, answer = self.get("/letter/page/recent")
        engine = self.works.page_pictures()
        server_text = json.dumps(answer["images"], ensure_ascii=False).replace(json.dumps(self.server_folder)[1:-1], "<data>")
        engine_text = json.dumps(engine, ensure_ascii=False).replace(json.dumps(self.engine_folder)[1:-1], "<data>")
        self.assertEqual(status, 200)
        self.assertEqual(server_text, engine_text)
        self.assertEqual(len(answer["images"]), 4)

    def test_thumbnails_only_of_the_library(self):
        ids = self.tray()
        images = os.path.join(self.engine_folder, "images")
        with io.open(os.path.join(images, "broken.png"), "wb") as handle:
            handle.write(b"no picture")
        Image.new("RGB", (900, 300), (10, 20, 30)).save(os.path.join(images, "WIDE.PNG"))
        Image.new("RGBA", (50, 700), (200, 20, 30, 40)).save(os.path.join(images, "tall.webp"))
        os.makedirs(os.path.join(images, "dir.png"))
        Image.new("RGB", (8, 8)).save(os.path.join(self.root, "outside.png"))
        # A folder beside the library's whose name starts as its does: not inside it.
        os.makedirs(images + "-x")
        Image.new("RGB", (8, 8)).save(os.path.join(images + "-x", "near.png"))
        self.start()
        lettering = web.attach_lettering(self.engine_folder)
        folders = [self.works.library.images]
        engine_images = self.works.library.images

        def server_path(path):
            return path.replace(self.engine_folder, self.server_folder)

        names = [ids[0] + ".png", ids[1] + ".png", "WIDE.PNG", "tall.webp"]
        for name in names:
            path = os.path.join(engine_images, name)
            status, headers, body = self.raw("GET", "/letter/page/thumb?path=" + urllib.parse.quote(server_path(path)))
            self.assertEqual((status, headers.get("content-type")), (200, "image/jpeg"), name)
            expected = lettering.output_thumb(folders, path)
            with Image.open(io.BytesIO(body)) as server, Image.open(io.BytesIO(expected)) as engine:
                self.assertEqual((server.mode, server.size), (engine.mode, engine.size), name)
                difference = np.abs(np.asarray(server, dtype=int) - np.asarray(engine, dtype=int))
                self.assertLessEqual(difference.max(), 8, name)
        refused = ["", os.path.join(self.root, "outside.png"), os.path.join(engine_images, "..", "..", "outside.png"),
                   os.path.join(engine_images, "missing.png"), os.path.join(engine_images, "dir.png"),
                   os.path.join(engine_images, "notes.txt"), engine_images, "images/" + ids[0] + ".png",
                   os.path.join(engine_images + "-x", "near.png")]
        for path in refused:
            status, _headers, body = self.raw("GET", "/letter/page/thumb?path=" + urllib.parse.quote(server_path(path)))
            self.assertIsNone(lettering.output_thumb(folders, path), path)
            self.assertEqual((status, json.loads(body.decode("utf-8"))), NOT_HERE, path)
        self.assertEqual(self.raw("GET", "/letter/page/thumb")[0], 404)
        # A file of the library that is no picture: the engine's thumbnail fails, and so does the server's.
        status, _headers, _body = self.raw("GET", "/letter/page/thumb?path=" + urllib.parse.quote(server_path(os.path.join(engine_images, "broken.png"))))
        self.assertEqual(status, 500)
        with self.assertRaises(Exception):
            lettering.output_thumb(folders, os.path.join(engine_images, "broken.png"))

    def test_saved_pages(self):
        base = os.path.join(self.engine_folder, "letter", "comic-pages")
        layout = [("Book", "page_01.json", 10), ("Book", "page_7.json", 30), ("Book", "page_x.json", 5),
                  ("Book", "page_02.json.bak", 6), (u"Книга", "page_003.json", 20),
                  ("Other", "page_0.json", 40), ("Other", u"page_٣.json", 50)]
        for project, name, age in layout:
            folder = os.path.join(base, project, "_edit")
            os.makedirs(folder, exist_ok=True)
            path = os.path.join(folder, name)
            with io.open(path, "w") as handle:
                handle.write("{}")
            os.utime(path, (1700000000 + age, 1700000000 + age))
        os.makedirs(os.path.join(base, "NoEdit"))
        os.makedirs(os.path.join(base, "Book", "_edit", "page_09.json"))
        with io.open(os.path.join(base, "loose.txt"), "w") as handle:
            handle.write("x")
        self.start()
        lettering = web.attach_lettering(self.engine_folder)
        status, answer = self.get("/letter/page/saved")
        self.assertEqual(status, 200)
        self.same([dict((key, value) for key, value in page.items() if key not in ("stands", "drawn")) for page in answer["pages"]], lettering.saved_pages(os.path.join(self.engine_folder, "letter")), "saved")

    def test_a_whole_comic_is_renamed_copied_deleted_and_brought_back(self):
        """[LETTER-039] Only its pages could be; the pictures kept from them follow the comic."""
        works = web.Works(Host(), self.engine_folder)
        kept = {}
        for project, number in (("Book", 1), ("Book", 2), ("Other", 1), ("comic", 1)):
            folder = os.path.join(self.engine_folder, "letter", "comic-pages", project, "_edit")
            os.makedirs(os.path.join(folder, "sources"), exist_ok=True)
            page = {"page": {"panels": {}}, "lettering": {"pins": {}, "regions": []}} if project == "comic" else {"page": {"panels": {"1": {"source": "sources/a.png"}}}}
            with io.open(os.path.join(folder, "page_%02d.json" % number), "w") as handle:
                json.dump(page, handle)
            with io.open(os.path.join(folder, "sources", "a.png"), "wb") as handle:
                handle.write(png((9, 9, 9)))
            with io.open(os.path.join(folder, "..", "page_%02d.png" % number), "wb") as handle:
                handle.write(png((number * 60, 0, 0)))
            if project != "comic":
                answer = works.answer_keep_page({"session": "s", "page": {"project": project, "number": number}}, lambda _id: Image.new("RGB", (30, 40)))
                kept[(project, number)] = answer[1]["picture"]["id"]
        works.library.close()
        bin_folder = os.path.join(self.root, "bin")
        self.env = {"NYXD_BIN": bin_folder}
        self.start()
        comics = os.path.join(self.server_folder, "letter", "comic-pages")

        def links():
            tray = dict((entry["id"], entry["params"]["page"]) for entry in self.get("/library")[1]["tray"])
            return [(tray[kept[key]]["project"], tray[kept[key]]["number"]) for key in (("Book", 1), ("Book", 2), ("Other", 1))]

        def files():
            return sorted(os.path.relpath(os.path.join(at, name), comics).replace("\\", "/") for at, _folders, names in os.walk(comics) for name in names)

        ask = lambda what, project, **body: self.post("/letter/comic/" + what, dict({"project": project}, **body))
        self.assertEqual(ask("rename", "Book", name="other"), (409, {"error": "There is already a comic of that name."}))
        self.assertEqual(ask("rename", "Book", name="book"), (200, {"project": "book"}))
        self.assertIn("book", os.listdir(comics))
        self.assertEqual(ask("rename", "book", name="My book"), (200, {"project": "My_book"}))
        self.assertEqual(links(), [("My_book", 1), ("My_book", 2), ("Other", 1)])
        self.assertEqual(ask("rename", "Book", name="X")[0], 404)
        self.assertEqual(ask("copy", "My_book"), (200, {"project": "My_book_copy"}))
        self.assertEqual(links()[0], ("My_book", 1))

        before = files()
        status, gone = ask("bin", "My_book")
        self.assertEqual((status, gone["binned"], os.path.isdir(os.path.join(comics, "My_book"))), (200, True, False))
        self.assertTrue(os.path.isfile(os.path.join(bin_folder, "My_book", "_edit", "page_02.json")))
        self.assertEqual(links(), [("My_book", None), ("My_book", None), ("Other", 1)])
        self.assertEqual(ask("unbin", "", undo=gone["undo"]), (200, {"project": "My_book"}))
        self.assertEqual((files(), links()), (before, [("My_book", 1), ("My_book", 2), ("Other", 1)]))
        self.assertEqual(ask("unbin", "", undo=gone["undo"])[0], 404)
        for bad in ("", "../../x", "0" * 32):
            self.assertEqual(ask("unbin", "", undo=bad)[0], 404)

        # Its name taken meanwhile: it comes back beside the other.
        shutil.rmtree(bin_folder)
        undo = ask("bin", "Other")[1]["undo"]
        self.assertEqual(ask("rename", "My_book_copy", name="OTHER"), (200, {"project": "OTHER"}))
        self.assertEqual(ask("unbin", "", undo=undo), (200, {"project": "Other_2"}))
        self.assertEqual(links()[2], ("Other_2", 1))
        # A file another program holds: whole again, and said.
        if os.name == "nt":
            held = os.path.join(comics, "My_book", "page_01.png")
            with open(held, "rb"):
                before = files()
                self.assertEqual(ask("rename", "My_book", name="Held")[0], 409)
                self.assertEqual(ask("bin", "My_book")[0], 409)
                self.assertEqual((files(), links()[0]), (before, ("My_book", 1)))
        # The first try with nothing on its page goes by itself, a comic with something stays.
        self.assertEqual(ask("tidy", "My_book"), (200, {"gone": False}))
        self.assertEqual(ask("tidy", "comic"), (200, {"gone": True}))
        self.assertFalse(os.path.isdir(os.path.join(comics, "comic")))

    def test_a_comic_the_bin_does_not_take_goes_only_when_told(self):
        """[LETTER-056] Each page fits the bin, all together do not: Windows deletes the folder for good, and
        nothing was asked."""
        folder = os.path.join(self.engine_folder, "letter", "comic-pages", "Book")
        os.makedirs(os.path.join(folder, "_edit"))
        for number in (1, 2, 3):
            with io.open(os.path.join(folder, "_edit", "page_%02d.json" % number), "w") as handle:
                handle.write("{}")
            with io.open(os.path.join(folder, "page_%02d.png" % number), "wb") as handle:
                handle.write(b"x" * 1000)
        works = web.Works(Host(), self.engine_folder)
        works.library.add(Image.new("RGB", (30, 40)), {"prompt": "a jug"}, "%032x" % 1)
        works.library.close()
        bin_folder = os.path.join(self.root, "bin")
        self.env = {"NYXD_BIN": bin_folder, "NYXD_BIN_ROOM": "2500"}
        self.start()
        folder = os.path.join(self.server_folder, "letter", "comic-pages", "Book")
        ask = lambda what, **body: self.post("/letter/comic/" + what, dict({"project": "Book"}, **body))
        for body in ({}, {"forever": False}, {"forever": "yes"}):
            self.assertEqual(ask("bin", **body), (200, {"ask": {"forever": True}}))
        self.assertEqual((len(os.listdir(folder)), os.path.exists(bin_folder)), (4, False))
        status, gone = ask("bin", forever=True)
        self.assertEqual(status, 200, gone)
        self.assertEqual((status, gone["binned"], os.path.isdir(folder), os.path.exists(bin_folder)), (200, False, False, False))
        self.assertEqual(ask("unbin", undo=gone["undo"]), (200, {"project": "Book"}))
        self.assertEqual(len(os.listdir(folder)), 4)
        # No such comic: nothing to ask about.
        self.assertEqual(self.post("/letter/comic/bin", {"project": "None"})[0], 404)

    def test_a_name_whose_comic_has_a_deleted_page_the_bin_does_not_take(self):
        """[LETTER-061] A comic of no pages made room for its name, its deleted page gone for good unasked."""
        root = os.path.join(self.engine_folder, "letter", "comic-pages")
        for project, size in (("Book", 10), ("Heavy", 5000), ("Light", 10)):
            os.makedirs(os.path.join(root, project, "_edit"))
            with io.open(os.path.join(root, project, "_edit", "page_01.json"), "w") as handle:
                handle.write("{}")
            with io.open(os.path.join(root, project, "page_01.png"), "wb") as handle:
                handle.write(b"x" * size)
        self.env = {"NYXD_BIN": os.path.join(self.root, "bin"), "NYXD_BIN_ROOM": "2500"}
        web.Works(Host(), self.engine_folder).library.close()
        self.start()
        root = os.path.join(self.server_folder, "letter", "comic-pages")
        for project in ("Heavy", "Light"):
            self.assertEqual(self.post("/letter/comic/delete", {"project": project, "number": 1})[0], 200)
        status, refused = self.post("/letter/comic/rename", {"project": "Book", "name": "heavy"})
        self.assertEqual((status, "deleted page" in refused["error"]), (409, True), refused)
        self.assertEqual(self.post("/letter/comic/restore", {"project": "Heavy"})[0], 200)
        self.assertEqual(os.path.getsize(os.path.join(root, "Heavy", "page_01.png")), 5000)
        self.assertEqual(self.post("/letter/comic/rename", {"project": "Book", "name": "Light"}), (200, {"project": "Light"}))
        self.assertTrue(os.path.isdir(os.path.join(self.root, "bin", "Light")))

    def test_a_page_is_deleted_only_while_it_is_the_one_seen(self):
        """[LETTER-060] The comic was changed in another window: `Delete` took the page that has the number now."""
        folder = os.path.join(self.engine_folder, "letter", "comic-pages", "Book")
        os.makedirs(os.path.join(folder, "_edit"))
        for number in (1, 2):
            with io.open(os.path.join(folder, "_edit", "page_%02d.json" % number), "w") as handle:
                handle.write(str(number))
            time.sleep(0.05)
        web.Works(Host(), self.engine_folder).library.close()
        self.start()
        folder = os.path.join(self.server_folder, "letter", "comic-pages", "Book")
        seen = lambda: dict((page["number"], page["stands"]) for page in self.get("/letter/page/saved")[1]["pages"])
        ask = lambda what, **body: self.post("/letter/comic/" + what, dict({"project": "Book"}, **body))
        was = seen()
        self.assertEqual(ask("arrange", order=[2, 1])[0], 200)
        self.assertEqual(seen(), {1: was[2], 2: was[1]})  # a move keeps it
        self.assertEqual(ask("delete", number=1, seen=was[1])[0], 409)
        self.assertEqual(len(seen()), 2)
        self.assertEqual(ask("delete", number=1, seen=was[2])[0], 200)
        with io.open(os.path.join(folder, "_edit", "page_01.json")) as handle:
            self.assertEqual(handle.read(), "1")
        self.assertEqual(ask("delete", number=9, seen=was[2])[0], 404)
        self.assertEqual(ask("delete", number=1)[0], 200)

    def test_what_is_lettered_on_a_picture_is_kept_beside_it(self):
        """[LETTER-034] It was in the browser alone, of the last forty pictures."""
        works = web.Works(Host(), self.engine_folder)
        picture = works.library.add(Image.new("RGB", (30, 40)), {"prompt": "a jug"}, "%032x" % 1)["id"]
        works.library.close()
        self.start()
        beside = os.path.join(self.server_folder, "images", picture + ".letter.json")
        ask = lambda: self.get("/letter/kept?id=" + picture)
        kept = {"at": 5, "text": u"Привет ♥", "regions": [{"id": "a"}] * 3, "pins": {}}
        self.assertEqual(ask(), (200, {"kept": None, "damaged": False}))
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 5, "kept": kept}), (200, {}))
        self.assertEqual(ask(), (200, {"kept": kept, "damaged": False}))
        # What a browser held for long is older, and changes nothing.
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 4, "kept": dict(kept, at=4)}), (200, {}))
        self.assertEqual(ask()[1]["kept"]["at"], 5)
        # [LETTER-052] A second window knows none of it: its newer one is refused, and so is taking it away.
        others = (409, {"error": "This picture was lettered in another window meanwhile."})
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 8, "kept": dict(kept, at=8), "mine": [0, 8]}), others)
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 8, "kept": None, "mine": []}), others)
        self.assertEqual(ask(), (200, {"kept": kept, "damaged": False}))
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 5.5, "kept": dict(kept, at=5.5), "mine": [5, 5.5]}), (200, {}))
        # Its files are the picture's: pruned, deleted, brought back and moved with it.
        self.assertIn(os.path.basename(beside), [os.path.basename(path) for path in self.works.library._files_of(picture)])
        with io.open(beside, "w") as handle:
            handle.write("{\"at\": 9, ")
        self.assertEqual(ask(), (200, {"kept": None, "damaged": True}))
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 6, "kept": dict(kept, at=6)}), (200, {}))
        self.assertEqual(ask()[1]["kept"]["at"], 6)
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 7, "kept": None}), (200, {}))
        self.assertFalse(os.path.exists(beside))
        # Of no picture, and nothing to keep; a name that climbs out is no picture.
        for name in ("0" * 32, "../" + picture, ""):
            self.assertEqual(self.post("/letter/kept", {"id": name, "at": 1, "kept": kept})[0], 404)
            self.assertEqual(self.get("/letter/kept?id=" + urllib.parse.quote(name))[0], 404)
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 1})[0], 400)
        self.assertEqual(self.post("/letter/kept", {"id": picture, "at": 1, "kept": "x"})[0], 400)

    def test_the_pages_of_a_comic_move_and_the_pictures_kept_from_them_follow(self):
        works = web.Works(Host(), self.engine_folder)
        root = os.path.join(self.engine_folder, "letter")
        kept = {}
        for project, number in (("Book", 1), ("Book", 2), ("Book", 3), ("Other", 1)):
            folder = os.path.join(root, "comic-pages", project)
            os.makedirs(os.path.join(folder, "_edit"), exist_ok=True)
            with io.open(os.path.join(folder, "_edit", "page_%02d.json" % number), "w") as handle:
                handle.write("{}")
            with io.open(os.path.join(folder, "page_%02d.png" % number), "wb") as handle:
                handle.write(png((number * 60, 0, 0)))
            answer = works.answer_keep_page({"session": "s", "page": {"project": project, "number": number}}, lambda _id: Image.new("RGB", (30, 40)))
            kept[(project, number)] = answer[1]["picture"]["id"]
        works.library.close()
        self.start()

        def links():
            tray = dict((entry["id"], entry["params"]["page"]) for entry in self.get("/library")[1]["tray"])
            return [tray[kept[key]]["number"] for key in (("Book", 1), ("Book", 2), ("Book", 3), ("Other", 1))]

        def red(number):
            status, headers, body = self.raw("GET", "/letter/comic/thumb?project=Book&number=%d" % number)
            self.assertEqual((status, headers["content-type"]), (200, "image/jpeg"))
            return round(Image.open(io.BytesIO(body)).convert("RGB").getpixel((5, 5))[0] / 60.0)

        ask = lambda what, **body: self.post("/letter/comic/" + what, dict({"project": "Book"}, **body))
        self.assertEqual(ask("arrange", order=[3, 1, 2]), (200, {"number": None, "moved": [[1, 2], [2, 3], [3, 1]]}))
        self.assertEqual((links(), [red(n) for n in (1, 2, 3)]), ([2, 3, 1, 1], [3, 1, 2]))
        self.assertEqual(ask("duplicate", number=1), (200, {"number": 2, "moved": [[2, 3], [3, 4]]}))
        self.assertEqual((links(), [red(n) for n in (1, 2, 3, 4)]), ([3, 4, 1, 1], [3, 3, 1, 2]))
        self.assertEqual(ask("delete", number=3), (200, {"number": None, "moved": [[4, 3]]}))
        self.assertEqual((links(), [red(n) for n in (1, 2, 3)]), ([None, 3, 1, 1], [3, 3, 2]))
        self.assertEqual(ask("restore"), (200, {"number": 3, "moved": [[3, 4]]}))
        self.assertEqual((links(), [red(n) for n in (1, 2, 3, 4)]), ([3, 4, 1, 1], [3, 3, 1, 2]))
        # [SAFE-001] No page moves while the engine puts one in its place.
        engine = comic_pages._guard(os.path.join(self.server_folder, "letter"))
        engine.__enter__()
        letting = threading.Timer(0.6, engine._held and os.close, (engine._held,))
        started = time.time()
        letting.start()
        self.assertEqual(ask("arrange", order=[1, 2, 4, 3])[0], 200)
        self.assertGreater(time.time() - started, 0.5)
        engine._held = None
        engine.__exit__()
        self.assertEqual(ask("arrange", order=[1, 2, 4, 3])[0], 200)
        self.assertEqual(os.listdir(os.path.join(self.server_folder, "letter")), ["comic-pages"])
        # Refused, and nothing moved.
        for what, body, status in (("arrange", {"order": [1, 2]}, 409), ("arrange", {"order": "x"}, 409), ("arrange", {}, 409), ("duplicate", {"number": 9}, 404),
                                   ("delete", {"number": "1"}, 404), ("restore", {}, 404), ("burn", {}, 404), ("delete", {"number": 1, "project": "../Book/x"}, 404)):
            self.assertEqual(ask(what, **body)[0], status, (what, body))
        self.assertEqual((links(), [red(n) for n in (1, 2, 3, 4)]), ([3, 4, 1, 1], [3, 3, 1, 2]))
        for path, status in (("thumb?project=Book&number=9", 404), ("thumb?project=Book&number=x", 404), ("export?project=None&as=pdf", 404), ("export?project=Book&as=exe", 400)):
            self.assertEqual(self.raw("GET", "/letter/comic/" + path)[0], status, path)
        status, headers, body = self.raw("GET", "/letter/comic/export?project=Book&as=pdf")
        self.assertEqual((status, headers["content-type"], body[:5]), (200, "application/pdf", b"%PDF-"))
        # The pages themselves, one after another, and nothing of it kept in the program's folder.
        kept_here = os.path.join(self.server_folder, "tmp", "exports")
        status, headers, body = self.raw("GET", "/letter/comic/export?project=Book&as=cbz")
        self.assertEqual((status, headers["content-type"], headers["content-disposition"]), (200, "application/vnd.comicbook+zip", 'attachment; filename="comic.cbz"'))
        self.assertEqual(int(headers["content-length"]), len(body))
        pages = os.path.join(self.server_folder, "letter", "comic-pages", "Book")
        with zipfile.ZipFile(io.BytesIO(body)) as packed:
            self.assertIsNone(packed.testzip())
            self.assertEqual(packed.namelist(), ["page_%03d.png" % at for at in (1, 2, 3, 4)])
            for at, name in enumerate(packed.namelist(), 1):
                with io.open(os.path.join(pages, "page_%02d.png" % at), "rb") as page:
                    self.assertEqual(packed.read(name), page.read(), name)
        self.left_nothing(kept_here)
        # For a printer: only pages with a print size, all with one, and the small pictures named.
        ask = "/letter/comic/export?project=Book&as=print"
        status, _headers, body = self.raw("GET", ask)
        self.assertEqual((status, "1, 2, 3, 4" in json.loads(body)["error"]), (400, True), body)
        paper = {"trim": [50, 50], "bleed": 3, "dpi": 72}
        side = round(56 / 25.4 * 72)
        folder = os.path.join(self.server_folder, "letter", "comic-pages", "Book")
        for number in (1, 2, 3, 4):
            with io.open(os.path.join(folder, "_edit", "page_%02d.json" % number), "w") as handle:
                json.dump(dict({"page": {"size": [side, side], "print": paper}}, **({"print_dpi": 41.4} if number == 3 else {})), handle)
            Image.new("RGB", (side, side), (number * 60, 0, 0)).save(os.path.join(folder, "page_%02d.png" % number))
        status, headers, body = self.raw("GET", ask)
        self.assertEqual(status, 200, body[:300])
        self.assertEqual((status, headers["content-type"], headers["x-nyxd-small"]), (200, "application/pdf", "3:41"))
        self.assertEqual((body.count(b"/TrimBox"), body.count(b"/BleedBox"), body.count(b"/ICCBased")), (4, 4, 4))
        # Slices for reading by scrolling: one width for all, none higher than asked, nothing lost.
        ask = "export?project=Book&as=slices&width=320&height=400"
        status, headers, body = self.raw("GET", "/letter/comic/" + ask)
        self.assertEqual((status, headers["content-type"]), (200, "application/zip"))
        with zipfile.ZipFile(io.BytesIO(body)) as packed:
            names = packed.namelist()
            sizes = [Image.open(io.BytesIO(packed.read(name))).size for name in names]
        self.assertEqual((names[0], str(len(names))), ("slice_001.jpg", headers["x-nyxd-slices"]))
        self.assertEqual(set(width for width, _ in sizes), {320})
        self.assertLessEqual(max(height for _, height in sizes), 400)
        plain = sum(height for _, height in sizes)
        status, headers, body = self.raw("GET", "/letter/comic/" + ask + "&space=50&colour=%23000000&format=png")
        with zipfile.ZipFile(io.BytesIO(body)) as packed:
            self.assertEqual(packed.namelist()[0], "slice_001.png")
            self.assertEqual(sum(Image.open(io.BytesIO(packed.read(name))).size[1] for name in packed.namelist()), plain + 50 * 3)
        for wrong in ("width=319", "width=x", "height=9000", "space=-1", "colour=red", "format=gif"):
            self.assertEqual(self.raw("GET", "/letter/comic/export?project=Book&as=slices&" + wrong)[0], 400, wrong)
        self.left_nothing(kept_here)
        # [LETTER-069] A page that is not there stops it after the first ones were written: nothing of them stays.
        os.rename(os.path.join(pages, "page_03.png"), os.path.join(pages, "aside.png"))
        os.mkdir(os.path.join(pages, "page_03.png"))
        for what in ("zip", "cbz", "slices"):
            self.assertEqual(self.raw("GET", "/letter/comic/export?project=Book&as=" + what)[0], 500, what)
            self.left_nothing(kept_here)
        os.rmdir(os.path.join(pages, "page_03.png"))
        os.rename(os.path.join(pages, "aside.png"), os.path.join(pages, "page_03.png"))
        # A large one broken off by who asked for it.
        with io.open(os.path.join(pages, "page_02.png"), "ab") as handle:
            handle.write(os.urandom(60 * 1024 * 1024))
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/letter/comic/export?project=Book&as=zip" % self.port) as answer:
            self.assertEqual(len(answer.read(1000)), 1000)
            self.assertEqual(len(os.listdir(kept_here)), 1)
        self.left_nothing(kept_here)
        # A picture for a panel, by its id.
        status, found = self.get("/letter/page/picture?id=" + kept[("Other", 1)])
        self.assertEqual((status, os.path.isfile(found["path"])), (200, True))
        self.assertEqual(self.get("/letter/page/picture?id=nothing")[0], 404)

    def test_no_saved_pages_yet(self):
        self.start()
        lettering = web.attach_lettering(self.engine_folder)
        self.same(list(self.get("/letter/page/saved")), [200, {"pages": lettering.saved_pages(os.path.join(self.engine_folder, "letter"))}], "none")


class FontsTest(Both):
    """Every font the engine lists is the same file from the server, with the user's fonts
    folder put on the machine's own font folder (fonts of every kind and name table), the
    bundled fonts, and an add-on's fonts."""

    def test_every_name_the_engine_lists(self):
        from nyxdiffusion.tools.lettering import fonts
        system = os.path.join(os.environ.get("WINDIR", ""), "Fonts")
        if not os.path.isdir(system):
            self.skipTest("no system font folder here")
        code = os.path.join(self.root, "code")
        os.makedirs(code)
        subprocess.run(["cmd", "/c", "mklink", "/J", os.path.join(code, "fonts"), system], check=True, stdout=subprocess.DEVNULL)
        # An add-on that is on, with fonts: one of a name the others have, one of its own.
        addon_fonts = os.path.join(self.engine_folder, "addons", "my-fonts", "fonts")
        os.makedirs(addon_fonts)
        bundled = sorted(os.listdir(os.path.join(REPO, "fonts", "bundled")))
        shutil.copy(os.path.join(REPO, "fonts", "bundled", bundled[0]), os.path.join(addon_fonts, "a.ttf"))
        with io.open(os.path.join(addon_fonts, "z-broken.otf"), "wb") as handle:
            handle.write(b"OTTO not really")
        Addons(os.path.join(self.engine_folder, "addons"))._save({"version": 1, "on": ["my-fonts"], "remove": [], "trusted": {}})
        self.code = code
        self.start()
        kept = (fonts.FONTS_DIR, fonts.BUNDLED_DIR)
        try:
            fonts.FONTS_DIR, fonts.BUNDLED_DIR = os.path.join(code, "fonts"), os.path.join(code, "fonts", "bundled")
            web.hook_addon_fonts(Addons(os.path.join(self.engine_folder, "addons"), clean=False))
            listed = fonts.list_fonts()
        finally:
            fonts.FONTS_DIR, fonts.BUNDLED_DIR = kept
            web._FONT_ADDONS.update(addons=None, stamp=None, fonts={})
        self.assertGreater(len(listed), 50)
        for name, path in sorted(listed.items()):
            status, headers, body = self.raw("GET", "/letter/font?" + urllib.parse.urlencode({"name": name}))
            self.assertEqual(status, 200, name)
            self.assertEqual(headers.get("cache-control"), "max-age=86400", name)
            with io.open(path, "rb") as handle:
                self.assertEqual(body, handle.read(), (name, path))
        for name in ("", "No Such Font", "default", listed and sorted(listed)[0].lower()):
            if name in listed:
                continue
            status, _headers, body = self.raw("GET", "/letter/font?" + urllib.parse.urlencode({"name": name}))
            self.assertEqual((status, json.loads(body.decode("utf-8"))), NOT_HERE, name)


class FontNamesTest(Both):
    """Fonts whose name tables are made to reach every rule of FreeType's choice of a name: WWS
    names with and without the OS/2 WWS bit, typographic names, Macintosh and Unicode names
    only, English and other languages, characters past ASCII, no family at all."""

    CASES = [
        # (file, [(name id, platform, encoding, language, text)], fsSelection bit 8)
        ("wws-off.ttf", [(1, 3, 1, 0x409, "Plain One"), (2, 3, 1, 0x409, "Regular"), (16, 3, 1, 0x409, "Typo One"),
                         (17, 3, 1, 0x409, "Heavy"), (21, 3, 1, 0x409, "Wws One"), (22, 3, 1, 0x409, "Wide")], False),
        ("wws-on.ttf", [(1, 3, 1, 0x409, "Plain Two"), (2, 3, 1, 0x409, "Regular"), (16, 3, 1, 0x409, "Typo Two"),
                        (17, 3, 1, 0x409, "Heavy"), (21, 3, 1, 0x409, "Wws Two"), (22, 3, 1, 0x409, "Wide")], True),
        ("typo-only.ttf", [(1, 3, 1, 0x409, "Plain Three"), (2, 3, 1, 0x409, "Bold"), (16, 3, 1, 0x409, "Typo Three")], False),
        ("mac-only.ttf", [(1, 1, 0, 0, u"Mac Café"), (2, 1, 0, 0, "Italic")], False),
        ("mac-roman.ttf", [(1, 1, 0, 2, "Mac Roman"), (2, 1, 0, 2, "Regular")], False),
        ("past-ascii.ttf", [(1, 3, 1, 0x409, u"Café Шrift"), (2, 3, 1, 0x409, u"Fettß")], False),
        ("russian-only.ttf", [(1, 3, 1, 0x419, u"Шрифт Ru"), (2, 3, 1, 0x419, "Regular")], False),
        ("russian-and-mac.ttf", [(1, 3, 1, 0x419, u"Шрифт Two"), (1, 1, 0, 0, "Mac English"),
                                 (2, 3, 1, 0x419, "Regular")], False),
        ("english-and-mac.ttf", [(1, 3, 1, 0x409, "Win English"), (1, 1, 0, 3, "Mac Other"), (2, 3, 1, 0x409, "Regular")], False),
        ("uk-after-us.ttf", [(1, 3, 1, 0x409, "Us Name"), (1, 3, 1, 0x809, "Uk Name"), (2, 3, 1, 0x409, "Regular")], False),
        ("unicode-only.ttf", [(1, 0, 3, 0, "Unicode Only"), (2, 0, 3, 0, "Regular")], False),
        ("upper-regular.ttf", [(1, 3, 1, 0x409, "Upper Case"), (2, 3, 1, 0x409, "REGULAR")], False),
        ("no-family.ttf", [(2, 3, 1, 0x409, "Bold")], False),
        ("empty-style.ttf", [(1, 3, 1, 0x409, "Empty Style")], False),
    ]

    def make(self, folder):
        from fontTools.ttLib import TTFont
        base = os.path.join(REPO, "fonts", "bundled", sorted(os.listdir(os.path.join(REPO, "fonts", "bundled")))[0])
        for file, records, wws in self.CASES:
            font = TTFont(base)
            table = font["name"]
            table.names = [record for record in table.names if record.nameID not in (1, 2, 4, 6, 16, 17, 21, 22)]
            for name_id, platform, encoding, language, text in records:
                table.setName(text, name_id, platform, encoding, language)
            selection = font["OS/2"].fsSelection
            font["OS/2"].fsSelection = (selection | 256) if wws else (selection & ~256)
            font.save(os.path.join(folder, file))

    def test_each_name_as_the_engine_reads_it(self):
        from nyxdiffusion.tools.lettering import fonts
        code = os.path.join(self.root, "code")
        os.makedirs(os.path.join(code, "fonts"))
        self.make(os.path.join(code, "fonts"))
        self.code = code
        self.start()
        kept = (fonts.FONTS_DIR, fonts.BUNDLED_DIR)
        try:
            fonts.FONTS_DIR, fonts.BUNDLED_DIR = os.path.join(code, "fonts"), os.path.join(code, "fonts", "bundled")
            listed = fonts.list_fonts()
            named = dict((os.path.basename(path), name) for name, path in listed.items()
                         if os.path.dirname(path) == os.path.join(code, "fonts"))   # the system's own come after
        finally:
            fonts.FONTS_DIR, fonts.BUNDLED_DIR = kept
        self.assertEqual(sorted(named), sorted(case[0] for case in self.CASES))
        for file, name in sorted(named.items()):
            status, _headers, body = self.raw("GET", "/letter/font?" + urllib.parse.urlencode({"name": name}))
            self.assertEqual(status, 200, (file, name))
            with io.open(os.path.join(code, "fonts", file), "rb") as handle:
                self.assertEqual(body, handle.read(), (file, name))


if __name__ == "__main__":
    unittest.main()
