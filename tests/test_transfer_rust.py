"""What is brought over from a WebUI (app/server/src/transfer.rs): GET /transfer, POST
/transfer/look, /transfer/take, /transfer/disconnect, against a WebUI made here.

Held: packs, previews, presets and favourites come over once, nothing here is replaced, a second
time brings only what is new, the WebUI is left byte for byte as it was, the folders of models are
connected and not copied, links to folders already read are not listed twice, and they can be let go.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import types
import unittest
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import BINARY, KEY, REPO, CivitaiRig, free_port  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

from nyxdiffusion.comfy import ComfyHost  # noqa: E402

PACK = "name,prompt,negative_prompt\nBASE_One,one,\nBASE_Two,two,\n"


def put(path, content=b"x"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(content if isinstance(content, bytes) else content.encode("utf-8"))
    return path


def tree(folder):
    found = {}
    for here, _, names in os.walk(folder):
        for name in names:
            path = os.path.join(here, name)
            with open(path, "rb") as handle:
                found[path] = (hashlib.md5(handle.read()).hexdigest(), os.stat(path).st_mtime_ns)
    return found


class TransferTest(CivitaiRig):
    def setUp(self):
        self.appdata = os.environ.get("APPDATA")
        CivitaiRig.setUp(self)
        self.works.folder = self.server_folder
        self.connected = []
        self.works.host.connect_folders = self.connected.append
        self.webui = os.path.join(self.root, "Data", "Packages", "forge")
        self.ext = os.path.join(self.webui, "extensions", "grid-renamed")
        put(os.path.join(self.webui, "webui.py"))
        put(os.path.join(self.webui, "modules", "a.py"))
        put(os.path.join(self.ext, "scripts", "style_grid.py"))
        put(os.path.join(self.webui, "styles_a.csv"), PACK)
        put(os.path.join(self.webui, "log.csv"), "time,seed\n1,2\n")
        put(os.path.join(self.ext, "styles", "own.csv"), PACK.replace("BASE_", "OWN_"))
        put(os.path.join(self.ext, "data", "thumbnails", "aa.webp"), b"theirs")
        put(os.path.join(self.ext, "data", "thumbnails", "bb.webp"), b"bb")
        self.presets({"Mine": ["BASE_One", "BASE_Two"], "Lost": ["BASE_Gone"]})
        put(os.path.join(self.ext, "data", "favorites.json"), json.dumps({"items": ["webui/styles_a.csv\0BASE_One", "webui/gone.csv\0X"]}))
        put(os.path.join(self.webui, "ui-config.json"), json.dumps({"txt2img/Sampling method/value": "Euler", "txt2img/Sampling steps/value": 25, "txt2img/CFG Scale/value": 5.5,
                                                                    "txt2img/Width/value": None}))
        put(os.path.join(self.webui, "config.json"), json.dumps({"CLIP_stop_at_last_layers": 2, "secret_key": "no"}))
        put(os.path.join(self.webui, "models", "Stable-diffusion", "deep", "one.safetensors"))
        put(os.path.join(self.webui, "models", "Stable-diffusion", "note.txt"))
        put(os.path.join(self.webui, "embeddings", "bad.pt"))

    def tearDown(self):
        CivitaiRig.tearDown(self)
        if self.appdata is not None:
            os.environ["APPDATA"] = self.appdata

    def presets(self, given):
        put(os.path.join(self.ext, "data", "presets.json"), json.dumps(dict(
            (name, {"styles": [{"name": style, "source_file": "webui/styles_a.csv", "weight": 1.0} for style in styles], "wildcards": [], "note": "n"}) for name, styles in given.items())))

    def serve(self, more_env):
        # As the app starts it: with the folders for styles.
        self.grid, port = os.path.join(self.root, "grid"), free_port()
        appdata = os.path.join(self.root, "appdata")
        put(os.path.join(appdata, "StabilityMatrix", "library.json"), json.dumps({"LibraryPath": os.path.join(self.root, "Data")}))
        os.makedirs(self.grid, exist_ok=True)
        process = subprocess.Popen([BINARY, "--port", str(port), "--worker", str(self.engine.server_address[1]), "--data", self.server_folder, "--code", REPO,
                                    "--styles", os.path.join(self.root, "styles"), "--style-grid", self.grid],
                                   env=dict(os.environ, NYXD_WORKER_KEY=KEY, APPDATA=appdata), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.processes.append(process)
        end = time.time() + 20
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=1).close()
                return port
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def look(self):
        status, answer = self.ask("POST", "/transfer/look", {"folder": self.webui})
        self.assertEqual(status, 200, answer)
        return answer

    def take(self, *parts):
        return self.ask("POST", "/transfer/take", {"folder": self.webui, "parts": list(parts)})

    def test_all_of_it_comes_over_once_and_the_webui_stays_as_it_was(self):
        put(os.path.join(self.grid, "thumbnails", "aa.webp"), b"mine")
        before = tree(self.webui)
        self.assertEqual(self.ask("GET", "/transfer"), (200, {"found": [self.webui], "connected": []}))
        seen = self.look()
        self.assertEqual(seen["packs"], {"all": 2, "new": 2, "other": []}, "a CSV that is no pack is not one")
        self.assertEqual(seen["previews"], {"all": 2, "new": 1})
        self.assertEqual(seen["presets"], {"all": 2, "new": 2})
        self.assertEqual(seen["favourites"], {"all": 2, "new": 2})
        self.assertEqual((seen["models"]["all"], seen["models"]["new"], len(seen["models"]["folders"])), (2, 2, 2))
        self.assertEqual(seen["settings"], {"sampler": "Euler", "steps": 25, "cfg": 5.5, "clipSkip": 2})
        self.assertEqual(self.take("packs", "previews", "presets", "favourites", "models"),
                         (200, {"packs": 2, "previews": 1, "presets": 1, "favourites": 1, "models": 2, "leftOut": 2}))
        with open(os.path.join(self.grid, "thumbnails", "aa.webp"), "rb") as handle:
            self.assertEqual(handle.read(), b"mine", "a preview here is not replaced")
        self.assertEqual([preset["name"] for preset in self.ask("GET", "/cards/presets")[1]["presets"]], ["Mine"])
        # The engine is told the folders with its next answer.
        self.ask("GET", "/transfer/look")
        self.look()
        self.assertEqual(self.connected, [{"checkpoints": [os.path.join(self.webui, "models", "Stable-diffusion")], "embeddings": [os.path.join(self.webui, "embeddings")]}])
        self.assertEqual(self.ask("GET", "/transfer")[1]["connected"], [self.webui])
        self.assertEqual(tree(self.webui), before)

    def test_ui_057_a_preset_whose_pack_is_away_comes_back_by_undo(self):
        """[UI-057] A preset with a style no pack holds now, deleted, could not be had back."""
        put(os.path.join(self.server_folder, "card-presets.json"), json.dumps([{"name": "Old", "note": "n", "cards": [["gone.csv", "BASE_Gone"]], "created": "2026-01-01T00:00:00", "used": ""}]))
        status, gone = self.ask("POST", "/cards/presets/delete", {"name": "Old"})
        self.assertEqual(status, 200)
        body = dict(gone, replace=False)
        self.assertEqual(self.ask("POST", "/cards/presets/save", body)[0], 400, "a new one is of styles that are here")
        self.assertEqual(self.ask("POST", "/cards/presets/save", dict(body, back=True))[0], 200)
        kept = self.ask("GET", "/cards/presets")[1]["presets"]
        self.assertEqual([(one["name"], one["note"], [(card["name"], card["missing"]) for card in one["cards"]]) for one in kept], [("Old", "n", [("BASE_Gone", True)])])

    def test_presets_only_the_backups_hold_are_offered_apart(self):
        """[MOVE-002] Style Grid deletes a preset at one click; its copies still hold it."""
        data = os.path.join(self.ext, "data")
        one = lambda *styles: {"styles": [{"name": style, "source_file": "webui/styles_a.csv"} for style in styles]}
        put(os.path.join(data, "presets.json.bak"), json.dumps({"mine ": one("BASE_One"), "Newer": one("BASE_Two")}))
        put(os.path.join(data, "presets.json.bak.2"), "{broken")
        put(os.path.join(data, "backups", "20260101_1", "presets.json"), json.dumps({"Older": one("BASE_One")}))
        put(os.path.join(data, "backups", "20260301_1", "presets.json"), json.dumps({"Older": one("BASE_One", "BASE_Two"), "Newer": one("BASE_One"), "no preset": 1}))
        before = tree(self.webui)
        seen = self.look()
        self.assertEqual(seen["presets"], {"all": 2, "new": 2})
        self.assertEqual((seen["oldPresets"]["all"], seen["oldPresets"]["new"], sorted(seen["oldPresets"]["names"])), (2, 2, ["Newer", "Older"]))
        self.assertEqual(self.take("packs", "presets")[1]["presets"], 1)
        self.assertEqual(self.take("oldPresets"), (200, {"oldPresets": 2, "leftOut": 0}))
        kept = dict((preset["name"], [card["name"] for card in preset["cards"]]) for preset in self.ask("GET", "/cards/presets")[1]["presets"])
        self.assertEqual(kept, {"Mine": ["BASE_One", "BASE_Two"], "Newer": ["BASE_Two"], "Older": ["BASE_One", "BASE_Two"]}, "of two copies the newest")
        self.assertEqual(self.look()["oldPresets"]["new"], 0)
        self.assertEqual(tree(self.webui), before)

    def test_a_second_time_brings_only_what_is_new(self):
        self.take("packs", "presets", "favourites")
        self.assertEqual(self.take("packs", "presets", "favourites"), (200, {"packs": 0, "presets": 0, "favourites": 0, "leftOut": 2}))
        self.presets({"Mine": ["BASE_Two"], "Later": ["BASE_One"]})
        put(os.path.join(self.webui, "styles_a.csv"), PACK + "BASE_Three,three,\n")
        seen = self.look()
        self.assertEqual((seen["packs"], seen["presets"]), ({"all": 2, "new": 0, "other": ["styles_a.csv"]}, {"all": 2, "new": 1}))
        self.assertEqual(self.take("packs", "presets"), (200, {"packs": 0, "presets": 1, "leftOut": 0}))
        kept = dict((preset["name"], len(preset["cards"])) for preset in self.ask("GET", "/cards/presets")[1]["presets"])
        self.assertEqual(kept, {"Mine": 2, "Later": 1}, "the preset of that name here is as it was")
        with open(os.path.join(self.grid, "styles_a.csv"), encoding="utf-8") as handle:
            self.assertEqual(handle.read().count("three"), 0)

    @unittest.skipUnless(os.name == "nt", "a junction")
    def test_a_link_to_a_folder_read_already_is_not_connected(self):
        shared = os.path.join(self.root, "shared")
        put(os.path.join(shared, "two.safetensors"))
        self.folders["checkpoints"].append(shared)
        subprocess.run(["cmd", "/c", "mklink", "/J", os.path.join(self.webui, "models", "Stable-diffusion", "sm"), shared], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["cmd", "/c", "mklink", "/J", os.path.join(self.webui, "models", "Lora"), self.loras], check=True, stdout=subprocess.DEVNULL)
        put(os.path.join(self.loras, "l.safetensors"))
        os.remove(os.path.join(self.webui, "models", "Stable-diffusion", "deep", "one.safetensors"))
        self.assertEqual(self.look()["models"], {"all": 3, "new": 1, "folders": [os.path.join(self.webui, "embeddings")]})

    def test_the_models_are_let_go(self):
        self.take("models")
        self.look()
        self.assertEqual(self.ask("POST", "/transfer/disconnect", {"folder": self.webui}), (200, {}))
        self.look()
        self.assertEqual(self.connected[-1], {})
        self.assertEqual(self.ask("POST", "/transfer/disconnect", {"folder": self.webui})[0], 404)
        self.assertTrue(os.path.isfile(os.path.join(self.webui, "models", "Stable-diffusion", "deep", "one.safetensors")))

    def test_what_is_refused(self):
        for folder in ("", "forge", self.root, 5, None):
            for path in ("/transfer/look", "/transfer/take"):
                self.assertEqual(self.ask("POST", path, {"folder": folder, "parts": ["packs"]})[0], 400, (path, folder))
        for parts in ([], None, ["everything"], ["packs", 1, "x"]):
            self.assertEqual(self.ask("POST", "/transfer/take", {"folder": self.webui, "parts": parts})[0], 400, parts)
        self.assertEqual(os.listdir(self.grid), [])

    def test_a_broken_file_of_folders_leaves_the_engine_as_it_is(self):
        for text in ("{", "[]", '{"a": 5}', '{"a": {"loras": 5}}'):
            put(os.path.join(self.server_folder, "model-folders.json"), text)
            self.assertEqual(self.ask("GET", "/transfer")[0], 200, text)
            self.works.connect_folders()
        self.assertEqual(self.connected, [])


    def test_a_folder_comes_back_with_its_disk(self):
        """[MODEL-105] One that was away at the first look was never looked at again."""
        away = os.path.join(self.root, "disk", "loras")
        put(os.path.join(self.server_folder, "model-folders.json"), json.dumps({"disk": {"loras": [away]}}))
        asked = []
        self.works.host.connect_folders = lambda folders: asked.append(sorted(one for one in folders["loras"] if os.path.isdir(one)))
        for there, want in ((False, 1), (False, 1), (True, 2), (True, 2), (False, 3), (True, 4)):
            if there and not os.path.isdir(away):
                os.makedirs(away)
            elif not there and os.path.isdir(away):
                os.rmdir(away)
            self.works._folders_next = 0.0
            self.works.connect_folders()
            self.assertEqual((len(asked), asked[-1]), (want, [away] if there else []))
        # A look that took long is not repeated at once.
        os.rmdir(away)
        self.works._folders_next = time.monotonic() + 60
        self.works.connect_folders()
        self.assertEqual(len(asked), 4)


class ConnectTest(unittest.TestCase):
    def test_a_set_goes_to_the_main_folder_where_only_another_program_has_that_kind(self):
        """[KITS-018] The engine named the folder of the added ComfyUI alone, and sets were downloaded into it."""
        paths = types.ModuleType("folder_paths")
        paths.models_dir = "main"
        listed = {"colorization": ["theirs"], "controlnet": ["mine", "theirs"]}
        paths.get_folder_paths = lambda kind: listed[kind]
        old = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = paths
        try:
            host = ComfyHost.__new__(ComfyHost)
            host._connected = {("colorization", "theirs"), ("controlnet", "theirs")}
            found = host.kit_folders()
            self.assertEqual((found["colorization"], found["controlnet"]), ([os.path.join("main", "colorization"), "theirs"], ["mine", "theirs"]))
            self.assertEqual(found["ultralytics_bbox"], [os.path.join("main", "ultralytics", "bbox")])
            self.assertEqual(listed["colorization"], ["theirs"], "the engine's own list stays as it is")
        finally:
            if old is None:
                del sys.modules["folder_paths"]
            else:
                sys.modules["folder_paths"] = old

    def test_a_merge_is_never_saved_into_a_folder_of_another_program(self):
        """[MODEL-106] Made of a checkpoint of an added ComfyUI, it was written there."""
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        main, theirs = (os.path.join(root, one, "models") for one in ("main", "theirs"))
        for models in (main, theirs):
            for kind in ("checkpoints", "loras"):
                os.makedirs(os.path.join(models, kind))
        put(os.path.join(theirs, "checkpoints", "a.safetensors"))
        put(os.path.join(main, "checkpoints", "b.safetensors"))
        paths = types.ModuleType("folder_paths")
        paths.models_dir = os.path.join(root, "engine")
        paths.get_folder_paths = lambda kind: [os.path.join(models, kind) for models in (theirs, main)]
        paths.get_full_path = lambda kind, name: next((os.path.join(one, name) for one in paths.get_folder_paths(kind) if os.path.isfile(os.path.join(one, name))), None)
        old = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = paths
        try:
            host = ComfyHost.__new__(ComfyHost)
            host._connected = set((kind, os.path.join(theirs, kind)) for kind in ("checkpoints", "loras"))
            for kind in ("checkpoints", "loras"):
                for near in ("a.safetensors", "b.safetensors", ""):
                    self.assertEqual(host.merge_path(kind, "new", near, "made"), os.path.join(main, kind, "made", "new.safetensors"), (kind, near))
        finally:
            if old is None:
                del sys.modules["folder_paths"]
            else:
                sys.modules["folder_paths"] = old

    def test_the_engine_reads_the_folders_and_lets_only_those_go(self):
        here = os.path.dirname(os.path.abspath(__file__))
        paths = types.ModuleType("folder_paths")
        paths.folder_names_and_paths = {"loras": (["own"], set()), "vae": ([here], set())}
        paths.filename_list_cache = {"loras": 1, "vae": 1}
        paths.add_model_folder_path = lambda kind, folder: paths.folder_names_and_paths.setdefault(kind, ([], set()))[0].append(folder)
        old = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = paths
        try:
            host = ComfyHost.__new__(ComfyHost)
            host.connect_folders({"loras": [here, os.path.join(here, "nowhere")], "vae": [here]})
            self.assertEqual(paths.folder_names_and_paths["loras"][0], ["own", here])
            self.assertEqual(paths.folder_names_and_paths["vae"][0], [here])
            host.connect_folders({})
            self.assertEqual(paths.folder_names_and_paths["loras"][0], ["own"])
            self.assertEqual(paths.folder_names_and_paths["vae"][0], [here], "its own folder is not let go")
            self.assertEqual(paths.filename_list_cache, {"vae": 1})
        finally:
            if old is None:
                del sys.modules["folder_paths"]
            else:
                sys.modules["folder_paths"] = old


if __name__ == "__main__":
    unittest.main()
