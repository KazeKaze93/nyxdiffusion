"""The app's server lists the host's models as the engine did (app/server/src/models.rs): GET
/models and GET /models/{kind}/picture answer as Works.answer_models and Works.model_picture.
Both read one set of model folders (headers of every kind, sidecars, previews, a linked folder,
a folder given twice and one that is not there), from the folders the engine's host facts
give, and two copies of one data folder (the notes on the models, a library of pictures made
with them, the cache of what was read). The cache file is one format: what one program wrote
the other reads without reading a header again.
"""
import io
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_host_facts import Engine, Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, setUpModule, without_an_engine  # noqa: E402,F401

from nyxdiffusion import model_index, web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

KEY = "the-key"
SHA = "ab" * 32


def safetensors(header, raw=None):
    """A .safetensors file's bytes: the header's length, the header, a few bytes of tensors."""
    data = raw if raw is not None else json.dumps(header, ensure_ascii=False).encode("utf-8")
    return struct.pack("<Q", len(data)) + data + b"\0" * 16


def tensors(*names, meta=None):
    header = dict((name, {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]}) for name in names)
    if meta is not None:
        header["__metadata__"] = meta
    return header


def wide(name, shape):
    return {name: {"dtype": "F16", "shape": shape, "data_offsets": [0, 2]}}


FREQUENCY = json.dumps({"10_set": {" red hair ": 3, "smile": 2.9, "solo": True, "": 9, "odd": "x"},
                        "5_other": {"smile": 1, "blue sky": 3, "zeta": 4}, "bad": [1, 2]})

FILES = {
    # Checkpoints: a header that says it, a title with spaces, two previews (the first wins).
    "checkpoints/One.safetensors": safetensors(tensors("model.diffusion_model.x", meta={
        "modelspec.architecture": "stable-diffusion-xl-v1-base", "modelspec.title": "  Nyx One  "})),
    "checkpoints/One.json": json.dumps({"description": "  a model  ", "activation text": "", "preferred weight": "0.8",
                                        "sha256": SHA.upper(), "modelId": 5, "modelVersionId": "12", "baseModel": "Illustrious XL"}),
    "checkpoints/One.preview.png": "picture",
    "checkpoints/One.png": "picture",
    # Only the tensors' names say it; the line from the header's model name; ending in capitals.
    "checkpoints/sub/Two.SAFETENSORS": safetensors(tensors("conditioner.embedders.1.model.x", meta={"ss_sd_model_name": "noobaiXL_v1"})),
    "checkpoints/sub/deeper/Pony mix.ckpt": b"no header at all",
    "checkpoints/sub/deeper/Pony mix.jpg": "picture",
    # Headers that are no header: none at all, too long, cut short, not JSON, a list, not UTF-8.
    "checkpoints/Тёмная модель.safetensors": struct.pack("<Q", 0) + b"{}",
    "checkpoints/big.safetensors": struct.pack("<Q", 33 * 1024 * 1024) + b"{}",
    "checkpoints/short.safetensors": b"abc",
    "checkpoints/cut.safetensors": struct.pack("<Q", 100) + b'{"a": 1}',
    "checkpoints/words.sft": safetensors(None, b"not json"),
    "checkpoints/list.safetensors": safetensors(None, b"[1, 2]"),
    "checkpoints/latin.safetensors": safetensors(None, b'{"\xff": 1}'),
    # One name, two files: the one listed first in the folder first.
    "checkpoints/a.safetensors": safetensors(tensors("cond_stage_model.transformer.x")),
    "checkpoints/a.ckpt": b"x",
    "checkpoints/.safetensors": safetensors(tensors("cond_stage_model.model.x")),
    "checkpoints/readme.txt": "not a model",
    # [MODEL-263] ACE-Step 1.5 in one file, a model of sound.
    "checkpoints/ace_step_all.safetensors": safetensors(tensors("model.diffusion_model.decoder.condition_embedder.weight")),
    # A folder named as a preview: the next ending is the picture.
    "checkpoints/framed.safetensors": safetensors(tensors()),
    "checkpoints/framed.jpg": "picture",
    # LoRAs: training tags (ties, floats, true, empty tags), a weight of 0, true as a version.
    "loras/style.safetensors": safetensors(tensors("lora_unet_x", meta={
        "ss_base_model_version": "sdxl_base_v1-0", "ss_output_name": "Style Out", "ss_tag_frequency": FREQUENCY,
        "ss_sd_model_name": "illustriousXL"})),
    "loras/style.json": json.dumps({"preferred weight": 0, "modelVersionId": True, "activation text": " trig word ", "notes": 5}),
    "loras/style.webp": "picture",
    "loras/flux one.safetensors": safetensors(tensors("double_blocks.0.img_attn", "single_blocks.1.linear")),
    "loras/flux one.json": json.dumps({"sha256": "CD" * 32}),
    "loras/flux two.safetensors": safetensors(tensors("x.double_stream_modulation_img.lin", "single_blocks.1.x")),
    "loras/z.safetensors": safetensors(tensors("layers.0.cap_embedder.x")),
    "loras/anima_char.safetensors": safetensors(tensors("lora_unet_blocks_3_cross_attn_q", meta={"ss_v2": "True"})),
    "loras/values.safetensors": safetensors(tensors(meta={"ss_v2": True, "modelspec.title": 5, "ss_output_name": None,
                                                          "ss_tag_frequency": {"a": {"b": 1}}, "nested": [1, {"x": None}]})),
    "loras/values.json": u"﻿" + json.dumps({"preferred weight": 1}),
    "loras/pony_style.safetensors": safetensors(tensors("lora_te1_x")),
    "loras/pony_style.json": "[1, 2]",
    "loras/weights/one.safetensors": safetensors(tensors("lora_te_x")),
    "loras/weights/one.json": json.dumps({"preferred weight": "1_5", "modelVersionId": u"١٢", "modelId": "7"}),
    "loras/weights/two.safetensors": safetensors(tensors("lora_te_x")),
    "loras/weights/two.json": json.dumps({"preferred weight": " -0.5 ", "modelVersionId": "12a", "baseModel": "Pony"}),
    "loras/weights/three.safetensors": safetensors(tensors("lora_te_x")),
    "loras/weights/three.json": json.dumps({"preferred weight": [1], "modelVersionId": 12.0, "sha256": None}),
    "loras/weights/four.safetensors": safetensors(tensors("lora_te_x")),
    "loras/weights/four.json": json.dumps({"preferred weight": True, "modelVersionId": u"²", "description": ["a", 1]}),
    "loras/weights/five.safetensors": safetensors(tensors("lora_te_x")),
    "loras/weights/five.json": "{broken",
    "loras/weights/six.safetensors": safetensors(tensors("lora_te_x")),
    "loras/weights/six.json": json.dumps({"preferred weight": "0.0", "modelVersionId": 0}),
    # LoRAs of video models: the line is the model, by the width of its layers.
    "loras/film/h3.safetensors": safetensors(wide("diffusion_model.blocks.0.attn.qkv_proj.lora_A.weight", [16, 5376])),
    "loras/film/wan14.safetensors": safetensors(wide("lora_unet_blocks_0_cross_attn_k.lora_down.weight", [16, 5120])),
    "loras/film/wan5 pony.safetensors": safetensors(wide("blocks.0.self_attn.v.lora_down.weight", [16, 3072])),
    "loras/film/wan1.safetensors": safetensors(wide("blocks.0.self_attn.q.lora_A.default.weight", [16, 1536])),
    "loras/film/unknown.safetensors": safetensors(wide("blocks.0.self_attn.q.lora_B.weight", [5120, 16])),
    "loras/film/ltx2.safetensors": safetensors(wide("diffusion_model.transformer_blocks.0.attn1.to_k.lora_A.weight", [16, 4096])),
    "loras/film/ltx.safetensors": safetensors(wide("transformer.transformer_blocks.0.attn1.to_k.lora_A.weight", [16, 2048])),
    "loras/film/broken shape.safetensors": safetensors({"blocks.0.self_attn.q.lora_A.weight": {"dtype": "F16", "shape": "wide", "data_offsets": [0, 2]}}),
    # A LoRA folder elsewhere, reached through a link and given again as a folder of its own.
    "elsewhere/deep/linked lora.safetensors": safetensors(tensors("lora_unet_down_blocks_0_x")),
    "elsewhere/deep/linked lora.preview.jpeg": "picture",
    # Embeddings: no line for them.
    "embeddings/emb.pt": b"x",
    "embeddings/noob emb.safetensors": safetensors(tensors("clip_g", meta={"ss_sd_model_name": "noob"})),
    "embeddings/noob emb.png": "picture",
}


class ModelsHost(Host):
    def __init__(self, folders):
        Host.__init__(self)
        self.folders = folders

    def model_folders(self):
        return self.folders


class ModelFolders(unittest.TestCase):
    """The model folders, the two data folders, the engine and the server (no tests of its own:
    tests/test_models_notes_rust.py builds on it too)."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-models-read-")
        self.models = os.path.join(self.root, "models")
        for name, content in FILES.items():
            path = os.path.join(self.models, *name.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            if content == "picture":
                Image.new("RGB", (6, 8), (len(name), 20, 30)).save(path, {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}[os.path.splitext(path)[1]])
            else:
                with open(path, "wb") as handle:
                    handle.write(content if isinstance(content, bytes) else content.encode("utf-8"))
        os.makedirs(os.path.join(self.models, "checkpoints", "framed.png"))
        self.link(os.path.join(self.models, "loras", "linked"), os.path.join(self.models, "elsewhere"))
        # Reached twice inside the LoRAs' folder: by "again" first.
        self.link(os.path.join(self.models, "loras", "again"), os.path.join(self.models, "loras", "weights"))
        folder = lambda *parts: os.path.join(self.models, *parts)  # noqa: E731
        self.folders = {"checkpoints": [folder("checkpoints"), folder("checkpoints") + os.sep, folder("missing")],
                        "loras": [folder("loras"), folder("elsewhere"), folder("loras", "weights")],
                        "embeddings": [folder("embeddings")]}
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.make_data(self.engine_folder)
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(ModelsHost(self.folders), self.engine_folder)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.start()

    def link(self, at, target):
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(target, at)
        else:
            os.symlink(target, at)

    def start(self):
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.server_folder, "--code", REPO],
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

    def make_data(self, folder):
        notes = {"loras/style.safetensors": {"favourite": True, "weight": 0.7, "extra": 1},
                 "checkpoints/old place/One.safetensors": {"sha256": SHA, "note": "moved", "favourite": True},
                 "loras/weights/one.safetensors": {"favourite": False, "triggers": ["a"]},
                 "embeddings/emb.pt": {"note": "e", "defaults": {"steps": 3}},
                 "loras/broken": "a string"}
        with io.open(os.path.join(folder, "model-notes.json"), "w", encoding="utf-8") as handle:
            json.dump({"notes": notes}, handle)
        library = Library(folder)
        try:
            made = []
            for params, kind in [
                ({"model": "sd\\One.safetensors [0123abcd]", "prompt": "<lora:style:0.8> <LORA:Weights/One.safetensors> x"}, "draft"),
                ({"model": "One.safetensors", "mix": {"model": "a.safetensors"}, "switch": {"model": "Two.SAFETENSORS"},
                  "prompt": "<lora:style> <lora:flux one:0> <lora:z: 0.0 > <lora:anima_char:1e-400> <lora:two:x>"}, "draft"),
                ({"model": "", "regions": {"prompts": ["<lora:pony_style:1>", 5, None]}, "prompt": 7}, "draft"),
                ({"model": "One.safetensors", "prompt": "<lora:style>"}, "final"),
                ({"model": "One.safetensors", "prompt": "<lora:style>", "imported": {}}, "draft"),
                ({"model": 5, "mix": "x", "regions": "y", "prompt": "<lora:five:1:0.5> <lora:open"}, "draft"),
            ]:
                made.append(library.add(Image.new("RGB", (8, 8)), params, "sheet", kind=kind)["id"])
                time.sleep(0.01)
            library.mark(made[1], {"picked": True})
            gone = library.add(Image.new("RGB", (8, 8)), {"model": "zeta.ckpt", "prompt": "<lora:linked lora>"}, "sheet")["id"]
            library._records[gone]["gone"] = True
            library._touch(gone)
            with library._lock:
                library._save()
        finally:
            library.close()

    # ------------------------------------------------------------ the checks

    def get(self, path):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), timeout=60) as answer:
                return answer.status, answer.headers, answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.headers, error.read()

    def same(self, query):
        expected = self.works.answer_models(dict(query))
        status, _headers, body = self.get("/models?" + urllib.parse.urlencode(query))
        self.assertEqual(status, expected[0], query)
        told = json.loads(body.decode("utf-8"))
        for entry in told.get("models", []):  # the server's own: where the file lies
            self.assertTrue(entry.pop("path").replace("\\", "/").endswith("/" + entry["file"]), entry)
        self.assertEqual(json.dumps(told, ensure_ascii=False),
                         json.dumps(expected[1], ensure_ascii=False), query)
        return expected[1]

    def cache(self, folder):
        with open(os.path.join(folder, "models-index.json"), "rb") as handle:
            return handle.read()


class ModelsTest(ModelFolders):
    def test_checkpoints_of_the_diffusion_models_folder_are_listed(self):
        """[MODEL-001] Anima, FLUX, Z-Image: files of diffusion_models the host makes pictures with."""
        parts = os.path.join(self.models, "diffusion_models")
        for name in ("anima/Anima one.safetensors", "flux.safetensors", "wan video.safetensors"):
            path = os.path.join(parts, *name.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as handle:
                handle.write(safetensors(tensors("double_blocks.0.img_attn", "single_blocks.1.linear")))
        self.works.host.part_folders = lambda: {"diffusion_models": [parts]}
        self.works.host.more_models = ["anima\\Anima one.safetensors", "flux.safetensors"]
        time.sleep(2.2)  # the facts the server keeps are fresh for 2 seconds
        self.same({"kind": "checkpoints"})   # the server takes the newer facts after this answer
        files = [entry["file"] for entry in self.same({"kind": "checkpoints"})["models"]]
        self.assertIn("anima/Anima one.safetensors", files)
        self.assertIn("flux.safetensors", files)
        self.assertNotIn("wan video.safetensors", files)   # makes no pictures here
        self.assertIn("words.sft", files)                  # one of the checkpoints' own folder stays
        self.assertEqual([entry["file"] for entry in self.same({"kind": "checkpoints", "q": "anima one"})["models"]], ["anima/Anima one.safetensors"])

    def test_every_kind_is_listed_as_the_engine_lists_it(self):
        for kind in ("checkpoints", "loras", "embeddings"):
            found = self.same({"kind": kind})
            self.assertTrue(found["models"], kind)
        loras = self.same({})  # loras when no kind is asked
        self.assertEqual(loras["kind"], "loras")
        by_name = dict((entry["name"], entry) for entry in loras["models"])
        self.assertEqual(by_name["style"]["tags"][:3], ["zeta", "blue sky", "red hair"])
        self.assertEqual(by_name["style"]["use"]["used"], 2)
        self.assertEqual(by_name["style"]["mine"], {"favourite": True, "weight": 0.7})
        self.assertIn("again/one.safetensors", [entry["file"] for entry in loras["models"]])
        self.assertIn("linked/deep/linked lora.safetensors", [entry["file"] for entry in loras["models"]])
        checkpoints = self.same({"kind": "checkpoints"})
        one = next(entry for entry in checkpoints["models"] if entry["name"] == "One")
        self.assertEqual((one["mine"], one["use"]["used"], one["use"]["picked"]), ({"favourite": True, "note": "moved"}, 2, 1))
        self.assertEqual(next(entry for entry in checkpoints["models"] if entry["name"] == "ace_step_all")["base"], "Audio")
        # Both caches are the same file to the byte.
        self.assertEqual(self.cache(self.server_folder), self.cache(self.engine_folder))
        for kind in ("wrong", "Loras", "../x"):
            self.same({"kind": kind})

    def test_searches_sorts_and_favourites(self):
        for kind in ("checkpoints", "loras", "embeddings"):
            for query in ({"q": "red"}, {"q": "Blue  SKY"}, {"q": "trig word"}, {"q": "nyx one"}, {"q": "noob"}, {"q": u"тёмная"},
                          {"q": "a model"}, {"q": "zzz"}, {"q": "  "}, {"sort": "used"}, {"sort": "picked"}, {"sort": "last"},
                          {"sort": "recent"}, {"sort": "other"}, {"favourites": "1"}, {"favourites": "true"}, {"favourites": "yes"},
                          {"favourites": "1", "sort": "used", "q": "o"}):
                self.same(dict(query, kind=kind))

    def test_a_model_is_found_in_the_other_layout_too(self):
        """[MODEL-017] Words typed in the Russian layout, or with a comma, found no model."""
        ask = lambda words: [entry["file"] for entry in json.loads(self.get("/models?kind=loras&q=" + urllib.request.quote(words))[2].decode("utf-8"))["models"]]
        self.assertIn("flux one.safetensors", ask("flux one"))
        self.assertEqual(ask("one, flux"), ask("flux one"))
        self.assertEqual(ask(u"\u0430\u0434\u0433\u0447 \u0449\u0442\u0443"), ask("flux one"))

    def test_previews_are_given_from_the_kinds_folders_only(self):
        for kind, file in (("checkpoints", "One.safetensors"), ("checkpoints", "sub/deeper/Pony mix.ckpt"), ("checkpoints", "framed.safetensors"),
                           ("loras", "style.safetensors"), ("loras", "linked/deep/linked lora.safetensors"), ("embeddings", "noob emb.safetensors"),
                           ("checkpoints", "sub\\deeper\\Pony mix.ckpt"), ("checkpoints", "a.safetensors"), ("checkpoints", "One.json"),
                           ("checkpoints", "One.png"), ("checkpoints", "../loras/style.safetensors"), ("loras", "./style.safetensors"),
                           ("loras", "/style.safetensors"), ("loras", "C:style.safetensors"), ("loras", os.path.join(self.models, "loras", "style.safetensors")),
                           ("loras", "linked//deep/linked lora.safetensors"), ("loras", ""), ("wrong", "style.safetensors"), ("loras", "gone.safetensors")):
            expected = self.works.model_picture(kind, file)
            status, headers, body = self.get("/models/%s/picture?%s" % (urllib.parse.quote(kind), urllib.parse.urlencode({"file": file})))
            if expected is None:
                self.assertEqual(status, 404, (kind, file))
                continue
            self.assertEqual(status, 200, (kind, file))
            with open(expected[0], "rb") as handle:
                self.assertEqual(body, handle.read(), (kind, file))
            self.assertEqual((headers["Content-Type"], headers["Cache-Control"]), (expected[1], expected[2]), (kind, file))
        self.assertEqual(self.get("/models/loras/picture")[0], 404)

    def preview(self, kind, file, data):
        address = "http://127.0.0.1:%d/nyxdiffusion/models/%s/preview?%s" % (self.port, kind, urllib.parse.urlencode({"file": file}))
        asked = urllib.request.Request(address, data=data, headers={"Origin": "http://127.0.0.1:%d" % self.port}, method="POST")
        try:
            with urllib.request.urlopen(asked, timeout=60) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def test_a_preview_is_kept_for_a_model_that_has_none(self):
        def picture(width, height, kind="PNG"):
            out = io.BytesIO()
            Image.new("RGB", (width, height), (200, 30, 30)).save(out, kind)
            return out.getvalue()

        def entry(name):
            return next(one for one in json.loads(self.get("/models?kind=loras")[2].decode("utf-8"))["models"] if one["name"] == name)

        bare = entry("z")
        self.assertFalse(bare["picture"])
        # Not a picture, no such model, and a name that leads out of the folder: nothing kept.
        for file, data, code in ((bare["file"], b"text", 400), (bare["file"], b"", 400), ("nothing.safetensors", picture(8, 8), 404),
                                 ("../checkpoints/One.safetensors", picture(8, 8), 404)):
            self.assertEqual(self.preview("loras", file, data)[0], code, (file, code))
        self.assertFalse(entry("z")["picture"])
        self.assertEqual(self.preview("nothing", bare["file"], picture(8, 8))[0], 404)

        # Kept beside the model, 1024 at most on its longer side; listed and given from then on.
        self.assertEqual(self.preview("loras", bare["file"], picture(3000, 1500, "JPEG"))[0], 200)
        self.assertTrue(entry("z")["picture"])
        status, headers, body = self.get("/models/loras/picture?%s" % urllib.parse.urlencode({"file": bare["file"]}))
        self.assertEqual((status, Image.open(io.BytesIO(body)).size), (200, (1024, 512)))
        # The one there is never written over, whoever put it there.
        for file in (bare["file"], "style.safetensors"):
            before = self.get("/models/loras/picture?%s" % urllib.parse.urlencode({"file": file}))[2]
            status, answer = self.preview("loras", file, picture(8, 8))
            self.assertEqual((status, answer), (409, {"error": "That model already has a preview."}))
            self.assertEqual(self.get("/models/loras/picture?%s" % urllib.parse.urlencode({"file": file}))[2], before)

    def test_the_cache_is_one_file_for_both(self):
        # What the engine wrote is the server's: no header is read again, the file is not written.
        self.same({"kind": "loras"})
        shutil.copy(os.path.join(self.engine_folder, "models-index.json"), os.path.join(self.server_folder, "models-index.json"))
        before = os.stat(os.path.join(self.server_folder, "models-index.json")).st_mtime_ns
        time.sleep(0.05)
        self.same({"kind": "loras"})
        self.assertEqual(os.stat(os.path.join(self.server_folder, "models-index.json")).st_mtime_ns, before, "kept as it was")
        # A file changed, its sidecar changed, a preview added: read again by both, alike.
        style = os.path.join(self.models, "loras", "style.json")
        with open(style, "w", encoding="utf-8") as handle:
            json.dump({"preferred weight": 0.9, "activation text": "new words"}, handle)
        os.utime(style, (time.time() + 5, time.time() + 5))
        Image.new("RGB", (4, 4)).save(os.path.join(self.models, "loras", "z.png"))
        with open(os.path.join(self.models, "loras", "z.safetensors"), "ab") as handle:
            handle.write(b"more")
        found = self.same({"kind": "loras"})
        self.assertEqual(next(entry for entry in found["models"] if entry["name"] == "style")["triggers"], "new words")
        self.assertTrue(next(entry for entry in found["models"] if entry["name"] == "z")["picture"])
        self.assertEqual(self.cache(self.server_folder), self.cache(self.engine_folder))
        # A cache of another version, a broken one, one with no files: read again whole.
        for text in ('{"version": 2, "files": {}}', "{broken", '{"version": 3}', '[]', '{"version": true, "files": {}}', ""):
            for folder in (self.engine_folder, self.server_folder):
                with io.open(os.path.join(folder, "models-index.json"), "w", encoding="utf-8") as handle:
                    handle.write(text)
            self.works.model_index._cache = None
            self.same({"kind": "checkpoints"})
            self.assertEqual(self.cache(self.server_folder), self.cache(self.engine_folder), text)

    def test_the_engine_and_the_server_keep_one_cache(self):
        # One data folder: each reads what the other wrote, neither writes the other's entries away.
        engine = web.Works(ModelsHost(self.folders), self.server_folder)
        try:
            self.get("/models?kind=checkpoints")
            first = self.cache(self.server_folder)
            engine.answer_models({"kind": "loras"})
            both = json.loads(self.cache(self.server_folder).decode("utf-8"))["files"]
            self.assertTrue(any(key.startswith("checkpoints|") for key in both), "the server's entries kept")
            self.assertTrue(any(key.startswith("loras|") for key in both))
            self.assertNotEqual(first, self.cache(self.server_folder))
            self.get("/models?kind=embeddings")
            engine.answer_models({"kind": "checkpoints"})
            kinds = set(key.split("|")[0] for key in json.loads(self.cache(self.server_folder).decode("utf-8"))["files"])
            self.assertEqual(kinds, {"checkpoints", "loras", "embeddings"})
        finally:
            engine.library.close()

    def test_the_engine_and_the_server_know_the_same_names(self):
        """[MODEL-263] They keep one cache: what only one of them knows is said wrongly by both, the other first."""
        with open(os.path.join(REPO, "app", "server", "src", "models.rs"), encoding="utf-8") as source:
            text = source.read()
        table = text[text.index("fn base_by_tensors("):]
        table = table[:table.index("\n}")]
        self.assertEqual(re.findall(r'^\s*\(r"(.*)", "([^"]+)"\),$', table, re.M), [tuple(one) for one in model_index.BY_TENSORS])
        self.assertIn("const CACHE_VERSION: f64 = %d.0;" % model_index.CACHE_VERSION, text)

    def test_folders_follow_the_hosts_facts(self):
        self.same({"kind": "loras"})
        self.works.host.folders = dict(self.folders, loras=[os.path.join(self.models, "elsewhere")])
        time.sleep(2.2)  # the facts the server keeps are fresh for 2 seconds
        found = self.same({"kind": "loras"})
        self.assertEqual([entry["file"] for entry in found["models"]], ["deep/linked lora.safetensors"])
        # [MODEL-102] Of one name in two folders the host loads the first, and both lists have that one alone.
        elsewhere = os.path.join(self.models, "elsewhere")
        self.works.host.folders = dict(self.folders, loras=[elsewhere] + self.folders["loras"])
        again = os.path.join(self.folders["loras"][0], "deep", "linked lora.safetensors")
        os.makedirs(os.path.dirname(again), exist_ok=True)
        with open(again, "wb") as handle:
            handle.write(safetensors(tensors("a", "b", "c")))
        time.sleep(2.2)
        files = [(entry["file"], entry["size"]) for entry in self.same({"kind": "loras"})["models"] if entry["file"] == "deep/linked lora.safetensors"]
        self.assertEqual(files, [("deep/linked lora.safetensors", found["models"][0]["size"])])
        self.assertNotEqual(os.path.getsize(again), files[0][1])
        self.works.host.folders = {}
        time.sleep(2.2)
        self.assertEqual(self.same({"kind": "loras"})["models"], [])

    def test_a_second_lora_of_one_name_copied_in_just_now(self):
        """[MODEL-107] The shelf read the new file at once and its name from facts up to 2 seconds old: both were called
        by the short name, and the second one put the first in."""
        folder = self.folders["loras"][0]
        host = self.works.host
        for name in ("twin_a", "twin_b"):
            self.get("/host/facts")  # young facts, without the file that comes now
            os.makedirs(os.path.join(folder, name))
            with open(os.path.join(folder, name, "twin.safetensors"), "wb") as handle:
                handle.write(safetensors(tensors("a", "b")))
            files = {"twin": "twin_a/twin.safetensors"}
            if name == "twin_b":
                files["twin_b/twin"] = "twin_b/twin.safetensors"
                host.lora_files = lambda: dict(files)
            host.loras = lambda: sorted(files)
            end = time.time() + 1.5  # the word of the new file from the watch of the folder comes a moment later
            while True:
                listed = json.loads(self.get("/models?kind=loras")[2].decode("utf-8"))["models"]
                found = dict((entry["file"], entry["name"]) for entry in listed if "twin" in entry["file"])
                if name + "/twin.safetensors" in found or time.time() > end:
                    break
                time.sleep(0.02)
            self.assertEqual(found, dict((file, called) for called, file in files.items()))

    def test_broken_notes_and_no_notes(self):
        for text in ("", "{", "[]", '{"notes": []}', '{"notes": {"loras/style.safetensors": 5}}'):
            for folder in (self.engine_folder, self.server_folder):
                with io.open(os.path.join(folder, "model-notes.json"), "w", encoding="utf-8") as handle:
                    handle.write(text)
            # The engine reads its notes once: a new Works reads them as they are now.
            self.works.model_notes._notes = None
            self.same({"kind": "loras"})
            self.same({"kind": "loras", "favourites": "1"})

    def test_without_an_engine_there_is_no_list(self):
        self.engine.down = True
        self.assertEqual(without_an_engine(self, self.server_folder, "/models?kind=loras"), (502, {"error": "The engine did not answer."}))

    def test_the_engine_no_longer_answers_them(self):
        asked = set((method, path) for method, path, _kind, _handler in web.routes(self.works, None))
        self.assertNotIn(("GET", "/models"), asked)
        self.assertNotIn(("GET", "/models/{kind}/picture"), asked)
        self.assertNotIn(("POST", "/models/note"), asked)
        facts = self.works.host_facts()
        self.assertEqual(sorted(facts["modelFolders"]), ["checkpoints", "embeddings", "loras"])
        self.assertEqual(facts["modelFolders"]["loras"], self.folders["loras"])


if __name__ == "__main__":
    unittest.main()
