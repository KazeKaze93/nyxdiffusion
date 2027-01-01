"""The files behind the shelf of models (app/server/src/shelf.rs, model_folders.rs): whether they
changed, one or several deleted and brought back, one shown in its folder, and the folders added.

Held: a model goes with its sidecar and preview and comes back with them, what another model of the
same name has beside it stays, a loaded one, one of another program's folder and one the bin does
not take are asked of first, a waiting job keeps its model, and a folder is added and taken off
without a file of it touched.
"""
import io
import json
import os
import sys
import tempfile
import time
import shutil
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import CivitaiRig  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401
from test_transfer_rust import put, tree  # noqa: E402


class ShelfRig(CivitaiRig):
    def setUp(self):
        self.bin = tempfile.mkdtemp(prefix="nyxdiffusion-bin-")
        self.addCleanup(shutil.rmtree, self.bin, True)
        CivitaiRig.setUp(self)
        self.checkpoints = os.path.join(self.root, "models", "checkpoints")
        os.makedirs(self.checkpoints)
        self.folders["checkpoints"] = [self.checkpoints]
        self.works.folder = self.server_folder

    def serve(self, more_env):
        self.opened = os.path.join(self.root, "opened.txt")
        env = {"NYXD_OPENED_LOG": self.opened}
        if "NYXD_NO_BIN" not in more_env:
            env["NYXD_BIN"] = self.bin
        return CivitaiRig.serve(self, dict(env, **more_env))

    def lora(self, name, *beside):
        for ending in (".safetensors",) + beside:
            put(os.path.join(self.loras, name + ending), (name + ending).encode("utf-8"))

    def files(self):
        return sorted(os.path.relpath(path, self.loras).replace("\\", "/") for path in tree(self.loras))

    def delete(self, *files, **more):
        port = more.pop("port", None)
        return self.ask("POST", "/models/delete", dict({"kind": "loras", "files": list(files)}, **more), port=port)

    def listed(self, kind="loras"):
        return [one["file"] for one in self.ask("GET", "/models?kind=" + kind)[1]["models"]]


class DeleteTest(ShelfRig):
    def test_model_061_a_model_goes_with_what_is_its_own_and_comes_back(self):
        """[MODEL-061]"""
        self.lora("sub/ink", ".json", ".preview.png")
        self.lora("other")
        before = tree(self.loras)
        self.ask("POST", "/models/note", {"kind": "loras", "file": "sub/ink.safetensors", "note": "mine"})
        status, gone = self.delete("sub/ink.safetensors")
        self.assertEqual((status, gone["deleted"], gone["left"], gone["binned"]), (200, ["sub/ink.safetensors"], [], True), gone)
        self.assertEqual((self.files(), self.listed()), (["other.safetensors"], ["other.safetensors"]))
        self.assertEqual(sorted(os.listdir(self.bin)), ["ink.json", "ink.preview.png", "ink.safetensors"])
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": gone["undo"]}), (200, {}))
        self.assertEqual(tree(self.loras), before)
        found = [one for one in self.ask("GET", "/models?kind=loras")[1]["models"] if one["name"] == "ink"]
        self.assertEqual(found[0]["mine"], {"note": "mine"})
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": gone["undo"]})[0], 404, "once")

    def test_model_062_what_two_models_share_stays_until_both_go(self):
        """[MODEL-062]"""
        self.lora("ink", ".json", ".ckpt")
        self.assertEqual(self.delete("ink.safetensors")[0], 200)
        self.assertEqual(self.files(), ["ink.ckpt", "ink.json"])
        self.lora("ink")
        self.assertEqual(self.delete("ink.safetensors", "ink.ckpt")[1]["deleted"], ["ink.safetensors", "ink.ckpt"])
        self.assertEqual(self.files(), [])

    def test_model_063_nothing_is_brought_back_over_another_file(self):
        """[MODEL-063]"""
        self.lora("ink", ".json")
        undo = self.delete("ink.safetensors")[1]["undo"]
        put(os.path.join(self.loras, "ink.safetensors"), b"newer")
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": undo})[0], 409)
        with io.open(os.path.join(self.loras, "ink.safetensors"), "rb") as handle:
            self.assertEqual(handle.read(), b"newer")
        # Out of the way again, it still can be.
        os.remove(os.path.join(self.loras, "ink.safetensors"))
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": undo})[0], 200)

    def test_model_064_a_loaded_one_and_one_of_another_program_are_asked_of(self):
        """[MODEL-064]"""
        there = tempfile.mkdtemp(prefix="nyxdiffusion-theirs-")
        self.addCleanup(shutil.rmtree, there, True)
        theirs = os.path.realpath(there)
        self.folders["checkpoints"].append(theirs)
        put(os.path.join(theirs, "theirs.safetensors"))
        put(os.path.join(self.checkpoints, "one.safetensors"))
        self.works.host.model = lambda: "one.safetensors"
        for file, ask in (("one.safetensors", {"loaded": ["one.safetensors"], "folders": [], "sets": []}), ("theirs.safetensors", {"loaded": [], "folders": [theirs], "sets": []})):
            self.assertEqual(self.delete(file, kind="checkpoints"), (200, {"ask": ask}))
            self.assertIn(file, self.listed("checkpoints"))
            self.assertEqual(self.delete(file, kind="checkpoints", sure=True)[1]["deleted"], [file])
        self.assertEqual(self.listed("checkpoints"), [])

    def test_a_file_the_shelf_does_not_list_is_deleted_by_its_path(self):
        """[MODEL-273] A VAE or an upscaler that came from the Catalog could be deleted nowhere."""
        vae = os.path.join(self.root, "models", "vae")
        os.makedirs(vae)
        self.works.host.part_folders = lambda: {"vae": [vae]}
        own, other = os.path.join(vae, "mine.safetensors"), os.path.join(self.root, "elsewhere.safetensors")
        put(own)
        put(other)
        words = os.path.join(vae, "words.txt")
        put(words)
        for path in (other, words, os.path.join(vae, "..", "..", "elsewhere.safetensors")):
            self.assertEqual(self.delete(path, kind="vae", sure=True)[0], 404, path)
        gone = self.delete(own, kind="vae")[1]
        self.assertEqual((gone["deleted"], os.path.exists(own), os.path.exists(other), os.path.exists(words)), ([own], False, True, True))
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": gone["undo"]})[0], 200)
        self.assertTrue(os.path.exists(own))

    def test_the_engine_lets_go_of_a_model_before_it_is_deleted(self):
        """[MODEL-274] A model that had been used could not be deleted: its weights were a map of the file, and Windows
        puts no such file into its bin. The stand-in bin took it, so no test saw that."""
        asked = []
        self.works.host.let_go_of = lambda paths: asked.append((list(paths), [os.path.exists(path) for path in paths])) or True
        self.lora("ink")
        path = os.path.join(os.path.realpath(self.loras), "ink.safetensors")
        self.assertEqual(self.delete("ink.safetensors")[1]["deleted"], ["ink.safetensors"])
        self.assertEqual(asked, [([path], [True])])

    def test_model_065_without_a_bin_it_is_asked_apart_and_there_is_no_undo(self):
        """[MODEL-065]"""
        port = self.serve({"NYXD_NO_BIN": "1"})
        self.lora("ink", ".json")
        for more in ({}, {"sure": True}, {"forever": 1}):
            status, answer = self.delete("ink.safetensors", port=port, **more)
            self.assertEqual((status, answer), (200, {"ask": {"forever": ["ink.safetensors"], "bytes": 15}}), more)
        self.assertEqual(len(self.files()), 2)
        answer = self.delete("ink.safetensors", port=port, forever=True)[1]
        self.assertEqual((answer["binned"], answer["undo"], self.files()), (False, "", []))

    @unittest.skipUnless(os.name == "nt", "a file in use can be deleted here")
    def test_model_066_a_file_in_use_stays_whole_and_is_named(self):
        """[MODEL-066]"""
        self.lora("held", ".json")
        self.lora("free")
        with io.open(os.path.join(self.loras, "held.safetensors"), "rb"):
            status, answer = self.delete("held.safetensors")
            self.assertEqual(status, 409)
            # [MODEL-272] The program that holds it is named; here that is the engine's own process, this one.
            self.assertIn("the work in progress still uses the file", answer["error"])
            answer = self.delete("held.safetensors", "free.safetensors")[1]
        self.assertEqual((answer["deleted"], answer["left"]), (["free.safetensors"], ["held.safetensors"]))
        self.assertEqual(answer["by"], ["NyxDiffusion"])
        self.assertEqual(self.files(), ["held.json", "held.safetensors"])

    def test_model_067_only_a_listed_file_and_never_a_path(self):
        """[MODEL-067]"""
        self.lora("ink")
        outside = put(os.path.join(self.root, "secret.safetensors"))
        for body in ({"kind": "loras", "files": ["../../secret.safetensors", outside, "nothing.safetensors", 5, None]}, {"kind": "loras"},
                     {"kind": "vae", "files": ["ink.safetensors"]}, {"files": ["ink.safetensors"]}, {}):
            self.assertEqual(self.ask("POST", "/models/delete", body)[0], 404, body)
            self.assertEqual(self.ask("POST", "/models/reveal", dict(body, file=(body.get("files") or [""])[0]))[0], 404, body)
        for undo in ("", "..", None, 5, "0" * 32):
            self.assertEqual(self.ask("POST", "/models/restore", {"undo": undo})[0], 404)
        self.assertTrue(os.path.isfile(outside))
        self.assertEqual(self.ask("POST", "/models/reveal", {"kind": "loras", "file": "ink.safetensors"}), (200, {}))
        with io.open(self.opened, encoding="utf-8") as handle:
            self.assertEqual(os.path.basename(handle.read().strip()), "ink.safetensors" if os.name == "nt" else "loras")


    def test_model_102_of_one_name_in_two_folders_the_one_in_use_is_shown_and_deleted(self):
        """[MODEL-102] Two tiles had one name, and deleting that of the ComfyUI deleted the file of the main folder."""
        there = tempfile.mkdtemp(prefix="nyxdiffusion-theirs-")
        self.addCleanup(shutil.rmtree, there, True)
        theirs = os.path.realpath(there)
        self.lora("sub/ink")
        other = put(os.path.join(theirs, "sub", "Ink.safetensors" if os.name == "nt" else "ink.safetensors"), b"another one of that name")
        put(os.path.join(theirs, "own.safetensors"))
        self.folders["loras"].append(theirs)
        connected = {theirs: {"loras": [theirs]}}
        put(os.path.join(self.server_folder, "model-folders.json"), json.dumps(connected).encode())
        found = dict((one["file"], one) for one in self.ask("GET", "/models?kind=loras")[1]["models"])
        ours = os.path.join(os.path.realpath(self.loras), "sub", "ink.safetensors")
        self.assertEqual((sorted(found), found["sub/ink.safetensors"]["path"]), (["own.safetensors", "sub/ink.safetensors"], ours))
        self.assertEqual(self.ask("GET", "/models/folders")[1]["added"], [{"folder": theirs, "there": True, "kinds": [{"kind": "loras", "models": 2}], "hidden": 1}])
        # A page that showed the other one: nothing goes, not even what it was right about.
        before = tree(self.loras), tree(theirs)
        own = found["own.safetensors"]["path"]
        for more in ({}, {"sure": True}, {"sure": True, "forever": True}):
            status, answer = self.delete("own.safetensors", "sub/ink.safetensors", paths={"sub/ink.safetensors": other, "own.safetensors": own}, **more)
            self.assertEqual((status, answer), (409, {"error": "The files have changed since they were shown. Look at the list again."}))
        self.assertEqual(self.ask("POST", "/models/reveal", {"kind": "loras", "file": "sub/ink.safetensors", "path": other})[0], 404)
        self.assertEqual(self.ask("POST", "/models/reveal", {"kind": "loras", "file": "sub/ink.safetensors", "path": ours})[0], 200)
        self.assertEqual((tree(self.loras), tree(theirs)), before)
        gone = self.delete("sub/ink.safetensors", paths={"sub/ink.safetensors": ours})[1]
        self.assertEqual((gone["deleted"], os.path.exists(ours), os.path.exists(other)), (["sub/ink.safetensors"], False, True))
        # Now the engine loads the other one: it is shown, and asked of as another program's.
        left = [one["path"] for one in self.ask("GET", "/models?kind=loras")[1]["models"] if one["name"].lower() == "ink"]
        self.assertEqual(left, [other])
        name = os.path.relpath(other, theirs).replace("\\", "/")
        self.assertEqual(self.delete(name, paths={name: other})[1]["ask"]["folders"], [os.path.dirname(other)])
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": gone["undo"]})[0], 200)
        self.assertEqual((tree(self.loras), tree(theirs)), before)

    def test_model_103_the_bin_has_room_for_all_of_them_or_it_is_asked(self):
        """[MODEL-103] Each fitted alone, and the first were thrown out for good while the page said they were in the bin."""
        port = self.serve({"NYXD_BIN_ROOM": "50"})
        for name in ("a", "b", "c", "d"):
            put(os.path.join(self.loras, name + ".safetensors"), b"x" * 20)
        names = ["a.safetensors", "b.safetensors", "c.safetensors"]
        self.assertEqual(self.delete(*names, port=port), (200, {"ask": {"forever": names[2:], "bytes": 20}}))
        self.assertEqual(len(self.files()), 4)
        # One after another too, while the first can still be undone.
        first = self.delete(names[0], port=port)[1]
        self.assertTrue(first["binned"])
        self.assertTrue(self.delete(names[1], port=port)[1]["binned"])
        self.assertEqual(self.delete(names[2], port=port)[1]["ask"]["forever"], [names[2]])
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": first["undo"]}, port=port)[0], 200)
        self.assertTrue(self.delete(names[2], port=port)[1]["binned"], "there is room again")
        # Emptied by the user, it takes them again.
        for name in os.listdir(self.bin):
            os.remove(os.path.join(self.bin, name))
        self.assertTrue(self.delete(names[0], port=port)[1]["binned"])
        # Said yes to: the one it has no room for goes for good, the other into the bin.
        self.lora("small")
        answer = self.delete("d.safetensors", "small.safetensors", port=port, forever=True)[1]
        self.assertEqual((answer["deleted"], answer["binned"]), (["d.safetensors", "small.safetensors"], False))
        self.assertEqual([os.path.exists(os.path.join(self.bin, name)) for name in ("d.safetensors", "small.safetensors")], [True, False])
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": answer["undo"]}, port=port)[0], 200)
        self.assertIn("d.safetensors", self.files())
        put(os.path.join(self.loras, "big.safetensors"), b"x" * 60)
        answer = self.delete("big.safetensors", port=port, forever=True)[1]
        self.assertEqual((answer["binned"], answer["undo"]), (False, ""))


class RevisionTest(ShelfRig):
    def test_model_068_it_changes_with_the_files_alone(self):
        """[MODEL-068] A model copied in while the program is open was listed only after a restart of the page."""
        def rev():
            status, answer = self.ask("GET", "/models/rev")
            self.assertEqual(status, 200, answer)
            return answer["rev"]
        self.lora("ink")
        seen = [rev()]
        self.assertEqual(rev(), seen[0])
        self.works.host.model = lambda: "another.safetensors"
        self.assertEqual(rev(), seen[0], "what is loaded is no file")
        put(os.path.join(self.loras, "notes.txt"))
        self.assertEqual(rev(), seen[0])
        path = put(os.path.join(self.loras, "new", "late.safetensors"))
        for change in (lambda: None, lambda: put(path, b"grown"), lambda: put(path[:-12] + ".preview.png"), lambda: os.remove(path)):
            change()
            end = time.time() + 60
            while rev() in seen and time.time() < end:
                time.sleep(0.05)
            self.assertNotIn(rev(), seen[-1:])
            seen.append(rev())


class FoldersTest(ShelfRig):
    def setUp(self):
        ShelfRig.setUp(self)
        self.connected = []
        self.works.host.connect_folders = self.connected.append
        self.comfy = os.path.realpath(os.path.join(self.root, "ComfyUI"))
        for path in ("models/checkpoints/a.safetensors", "models/unet/b.gguf", "models/loras/deep/c.safetensors", "models/configs/x.bin"):
            put(os.path.join(self.comfy, *path.split("/")))
        self.models = os.path.join(self.comfy, "models")

    def test_model_069_a_folder_is_added_where_it_stands_and_taken_off(self):
        """[MODEL-069]"""
        before = tree(self.comfy)
        status, seen = self.ask("POST", "/models/folders/look", {"folder": self.comfy})
        self.assertEqual((status, seen["folder"], seen["layout"], seen["models"]), (200, self.models, "comfyui", 3))
        self.assertEqual(self.ask("POST", "/models/folders/add", {"folder": self.comfy}), (200, {"folder": self.models, "models": 3}))
        status, answer = self.ask("GET", "/models/folders")
        self.assertEqual(answer, {"folder": os.path.dirname(self.checkpoints), "added": [
            {"folder": self.models, "there": True, "kinds": [{"kind": "checkpoints", "models": 1}, {"kind": "diffusion_models", "models": 1}, {"kind": "loras", "models": 1}], "hidden": 0}]})
        self.assertEqual(self.connected[-1], {"checkpoints": [os.path.join(self.models, "checkpoints")], "diffusion_models": [os.path.join(self.models, "unet")],
                                              "loras": [os.path.join(self.models, "loras")]})
        self.assertEqual(self.ask("POST", "/transfer/disconnect", {"folder": self.models}), (200, {}))
        self.assertEqual(self.ask("GET", "/models/folders")[1]["added"], [])
        self.assertEqual(tree(self.comfy), before)

    def test_model_070_a_plain_folder_needs_its_kind_and_one_read_already_is_refused(self):
        """[MODEL-070]"""
        plain = os.path.join(self.root, "disk", "big")
        put(os.path.join(plain, "one.safetensors"))
        self.assertEqual(self.ask("POST", "/models/folders/look", {"folder": plain})[1], {"folder": plain, "layout": "", "kind": "", "models": 1, "kinds": []})
        for kind in ("", "configs", None, 5):
            self.assertEqual(self.ask("POST", "/models/folders/add", {"folder": plain, "kind": kind})[0], 400, kind)
        self.assertEqual(self.ask("POST", "/models/folders/add", {"folder": plain, "kind": "checkpoints"})[0], 200)
        for folder in (self.loras, os.path.join(self.root, "nowhere"), "loras", "", None):
            self.assertEqual(self.ask("POST", "/models/folders/add", {"folder": folder, "kind": "loras"})[0], 400, folder)
        # A disk that is away now stays in the list, and says so.
        shutil.rmtree(os.path.join(self.root, "disk"))
        self.assertEqual([(one["folder"], one["there"]) for one in self.ask("GET", "/models/folders")[1]["added"]], [(plain, False)])


if __name__ == "__main__":
    unittest.main()
