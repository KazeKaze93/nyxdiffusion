"""The optional tools' models installed by one button (app/server/src/kits.rs), against a stand-in
Hub: GET /kits, POST /kits/install, POST /kits/folder, with a list of kits of the test's own
(NYXD_KITS) and the folders the engine's facts name ("kitFolders").

Held: what is here by name and by size, only the missing files asked for at their fixed revision,
files checked by sha256 or size, a shared file fetched once, a failed file asked for again, a
wrong file on disk never written over, a kit with no folder refused before anything is fetched,
and the folders the engine names for each kind.
"""
import hashlib
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import CivitaiRig, Stand  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import KIT_KINDS, FakeHost  # noqa: E402
from nyxdiffusion.tools.textfix import neural  # noqa: E402

LARGE = bytes(range(256)) * 4000  # over the size that tells a file under another name
SMALL = b'{"tiny": true}'
REV = "0123456789abcdef0123456789abcdef01234567"


def file_of(path, folder, content, **more):
    made = {"repo": "maker/look", "rev": REV, "path": path, "folder": folder, "size": len(content)}
    if len(content) > 1000:
        made["sha256"] = hashlib.sha256(content).hexdigest()
    made.update(more)
    return made


KITS = [{"id": "colour", "name": "Colours", "license": "MIT", "files": [
            file_of("in/big file.pth", "colorization", LARGE, name="colours.pth"), file_of("config.json", "sams/one", SMALL)]},
        {"id": "face", "name": "Faces", "license": "Apache-2.0", "files": [file_of("config.json", "sams/one", SMALL), file_of("b.json", "sams", SMALL)]},
        {"id": "edit", "name": "Edit", "license": "MIT", "files": [file_of("config.json", "sams", SMALL, name="other.json"), file_of("x.json", "nowhere", SMALL)]}]
BIG = "/maker/look/resolve/%s/in/big%%20file.pth" % REV
CONFIG = "/maker/look/resolve/%s/config.json" % REV


class KitsTest(CivitaiRig):
    def setUp(self):
        self.old = {name: os.environ.pop(name, None) for name in ("NYXD_HF", "NYXD_KITS", "NYXD_OPENED_LOG", "HF_TOKEN")}
        self.lists = tempfile.mkdtemp(prefix="nyxdiffusion-kits-")
        os.environ["NYXD_HF"] = "http://127.0.0.1:%d" % self.stand.server_address[1]
        os.environ["NYXD_KITS"] = os.path.join(self.lists, "kits.json")
        os.environ["NYXD_OPENED_LOG"] = self.opened = os.path.join(self.lists, "opened.txt")
        with open(os.environ["NYXD_KITS"], "w", encoding="utf-8") as handle:
            json.dump(KITS, handle)
        CivitaiRig.setUp(self)
        self.models = os.path.join(self.root, "models")
        self.colours = os.path.join(self.models, "colorization")
        self.works.host.kit_folders = lambda: {"colorization": [self.colours]}

    def tearDown(self):
        CivitaiRig.tearDown(self)
        for name, value in self.old.items():
            os.environ.pop(name, None)
            if value is not None:
                os.environ[name] = value
        import shutil
        shutil.rmtree(self.lists, ignore_errors=True)

    def script(self, big=None, config=None):
        Stand.script[("GET", BIG)] = big or (200, {}, LARGE)
        Stand.script[("GET", CONFIG)] = config or (200, {}, SMALL)
        Stand.script[("GET", "/maker/look/resolve/%s/b.json" % REV)] = (200, {}, SMALL)

    def kit(self, name):
        status, answer = self.ask("GET", "/kits")
        self.assertEqual(status, 200, answer)
        return next(kit for kit in answer["kits"] if kit["id"] == name)

    def ended(self):
        end = time.time() + 30
        while True:
            jobs = self.ask("GET", "/civitai/downloads")[1]["jobs"]
            if all(job["state"] not in ("waiting", "running") for job in jobs):
                return jobs
            self.assertLess(time.time(), end, "the downloads did not end")
            time.sleep(0.02)

    def sams(self):
        return web.kit_folders_of(self.works.host, self.works.folder)["sams"][0]

    def test_a_kit_is_listed_installed_and_then_ready(self):
        self.script()
        kit = self.kit("colour")
        self.assertEqual((kit["name"], kit["license"], kit["size"], kit["missing"], kit["ready"]),
                         ("Colours", "MIT", len(LARGE) + len(SMALL), len(LARGE) + len(SMALL), False))
        self.assertEqual(kit["files"][0], {"name": "colours.pth", "size": len(LARGE), "here": False, "folder": self.colours, "own": False, "users": [], "path": "",
                                           "page": "https://huggingface.co/maker/look/blob/%s/in/big file.pth" % REV})
        self.assertEqual(kit["files"][1]["folder"], os.path.join(self.sams(), "one"))
        self.assertEqual(Stand.seen, [], "the list asks nobody")
        status, answer = self.ask("POST", "/kits/install", {"id": "colour"})
        self.assertEqual(status, 200, answer)
        self.assertEqual([(job["file"], job["kind"], job["kit"], job["name"], job["size"]) for job in answer["jobs"]],
                         [("colours.pth", "kit", "colour", "Colours", len(LARGE)), ("config.json", "kit", "colour", "Colours", len(SMALL))])
        self.assertEqual([job["state"] for job in self.ended()], ["done", "done"])
        with open(os.path.join(self.colours, "colours.pth"), "rb") as handle:
            self.assertEqual(handle.read(), LARGE)
        self.assertEqual(sorted(path for _method, path, *_ in Stand.seen), sorted([BIG, CONFIG]))
        kit = self.kit("colour")
        self.assertEqual((kit["missing"], kit["ready"], [file["here"] for file in kit["files"]]), (0, True, [True, True]))
        self.assertEqual(kit["files"][0]["path"], os.path.join(self.colours, "colours.pth"))
        # Asked for once more: nothing to fetch.
        self.assertEqual(self.ask("POST", "/kits/install", {"id": "colour"}), (200, {"jobs": []}))

    def test_what_is_here_is_not_fetched_whatever_its_name(self):
        self.script()
        os.makedirs(os.path.join(self.colours, "mine"))
        with open(os.path.join(self.colours, "mine", "renamed.pth"), "wb") as handle:
            handle.write(LARGE)
        kit = self.kit("colour")
        self.assertEqual((kit["missing"], kit["files"][0]["here"]), (len(SMALL), True))
        status, answer = self.ask("POST", "/kits/install", {"id": "colour"})
        self.assertEqual([job["file"] for job in answer["jobs"]], ["config.json"])
        self.ended()
        # And a file two kits share is here for the other one too.
        self.assertEqual([file["here"] for file in self.kit("face")["files"]], [True, False])

    def test_a_shared_file_on_its_way_is_not_asked_for_twice(self):
        import threading
        go = threading.Event()

        def slow(_handler):
            go.wait(20)
            return 200, {}, SMALL
        self.script(config=slow)
        try:
            self.assertEqual(len(self.ask("POST", "/kits/install", {"id": "colour"})[1]["jobs"]), 2)
            self.assertEqual([job["file"] for job in self.ask("POST", "/kits/install", {"id": "face"})[1]["jobs"]], ["b.json"])
            self.assertEqual(self.ask("POST", "/kits/install", {"id": "face"})[1]["jobs"].count(None), 0)
        finally:
            go.set()
        self.assertTrue(all(job["state"] == "done" for job in self.ended()))
        self.assertEqual([path for _method, path, *_ in Stand.seen].count(CONFIG), 1)
        self.assertTrue(self.kit("face")["ready"])

    def test_a_wrong_file_is_not_kept_and_can_be_asked_for_again(self):
        self.script(big=(200, {}, LARGE[:-1] + b"x"), config=(200, {}, SMALL + b" "))
        self.ask("POST", "/kits/install", {"id": "colour"})
        self.assertEqual([job["state"] for job in self.ended()], ["failed", "failed"])
        self.assertEqual(os.listdir(self.colours), [], "neither the file nor a part of it")
        self.assertFalse(self.kit("colour")["ready"])
        self.script()
        self.assertEqual(len(self.ask("POST", "/kits/install", {"id": "colour"})[1]["jobs"]), 2)
        self.ended()
        self.assertTrue(self.kit("colour")["ready"])

    def test_another_file_of_that_name_is_never_written_over(self):
        self.script()
        os.makedirs(self.colours)
        mine = os.path.join(self.colours, "colours.pth")
        with open(mine, "wb") as handle:
            handle.write(b"mine")
        self.assertFalse(self.kit("colour")["files"][0]["here"])
        status, answer = self.ask("POST", "/kits/install", {"id": "colour"})
        self.assertEqual((status, answer), (400, {"error": "%s is there, but it is another file or not whole: move it away first." % mine}))
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"], [], "not one of them was fetched")
        with open(mine, "rb") as handle:
            self.assertEqual(handle.read(), b"mine")

    def test_what_is_refused(self):
        for wrong in ("", "nothing", 5, None, "../colour"):
            for path in ("/kits/install", "/kits/folder", "/kits/check", "/kits/remove", "/kits/mend"):
                self.assertEqual(self.ask("POST", path, {"id": wrong}), (404, {"error": "There is no such set of models."}), (path, wrong))
        # One file has no folder on this host: nothing is fetched at all.
        self.assertEqual(self.ask("POST", "/kits/install", {"id": "edit"}), (400, {"error": "The engine has no folder for x.json."}))
        self.assertEqual(Stand.seen, [])

    def checked(self, kit):
        status, answer = self.ask("POST", "/kits/check", {"id": kit})
        self.assertEqual(status, 200, answer)
        return dict((file["name"], file["state"]) for file in answer["files"])

    def test_a_file_spoilt_on_disk_is_found_and_fetched_anew(self):
        self.script()
        self.ask("POST", "/kits/install", {"id": "colour"})
        self.ended()
        self.assertEqual(self.checked("colour"), {"colours.pth": "whole", "config.json": "whole"})
        self.assertEqual(self.ask("POST", "/kits/mend", {"id": "colour"}), (200, {"deleted": 0, "bytes": 0}))
        path = os.path.join(self.colours, "colours.pth")
        with open(path, "r+b") as handle:
            handle.seek(5000)
            handle.write(b"spoilt")
        self.assertTrue(self.kit("colour")["ready"], "by its size it looks whole")
        self.assertEqual(self.checked("colour"), {"colours.pth": "broken", "config.json": "whole"})
        self.assertEqual(self.ask("POST", "/kits/mend", {"id": "colour"}), (200, {"deleted": 1, "bytes": len(LARGE)}))
        self.assertEqual([job["file"] for job in self.ask("POST", "/kits/install", {"id": "colour"})[1]["jobs"]], ["colours.pth"])
        self.ended()
        self.assertEqual(self.checked("colour"), {"colours.pth": "whole", "config.json": "whole"})

    def test_a_model_of_the_persons_own_is_never_deleted(self):
        self.script()
        os.makedirs(self.colours)
        mine = os.path.join(self.colours, "mine.pth")
        with open(mine, "wb") as handle:
            handle.write(LARGE[::-1])  # another model of the very same size
        kit = self.kit("colour")
        self.assertEqual((kit["files"][0]["here"], kit["files"][0]["own"]), (True, True))
        self.assertEqual(self.checked("colour"), {"colours.pth": "own"})
        self.assertEqual(self.ask("POST", "/kits/mend", {"id": "colour"}), (200, {"deleted": 0, "bytes": 0}))
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "colour", "paths": [mine]})[0], 409)
        self.assertTrue(os.path.isfile(mine))

    def test_a_set_is_deleted_but_not_what_another_one_uses(self):
        self.script()
        for kit in ("colour", "face"):
            self.ask("POST", "/kits/install", {"id": kit})
            self.ended()
        big, shared = self.kit("colour")["files"]
        self.assertEqual((big["users"], shared["users"]), ([], ["face"]))
        for paths in ([], [big["path"], shared["path"]], [shared["path"]], [os.environ["NYXD_KITS"]], "x", None):
            self.assertEqual(self.ask("POST", "/kits/remove", {"id": "colour", "paths": paths})[0], 409, paths)
        self.assertTrue(os.path.isfile(big["path"]) and os.path.isfile(shared["path"]))
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "colour", "paths": [big["path"]]}), (200, {"deleted": 1, "bytes": len(LARGE)}))
        self.assertFalse(os.path.exists(big["path"]))
        self.assertTrue(self.kit("face")["ready"])
        # The first set is not whole any more: the file is the second one's alone, and goes with it.
        face = self.kit("face")
        self.assertEqual([file["users"] for file in face["files"]], [[], []])
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "face", "paths": [file["path"] for file in face["files"]]})[0], 200)

    def test_its_folder_is_made_and_opened(self):
        self.assertFalse(os.path.isdir(self.colours))
        self.assertEqual(self.ask("POST", "/kits/folder", {"id": "colour"}), (200, {}))
        with open(self.opened, encoding="utf-8") as handle:
            self.assertEqual(os.path.normcase(handle.read().strip()), os.path.normcase(os.path.realpath(self.colours)))


class FoldersTest(unittest.TestCase):
    ALL = sorted(list(KIT_KINDS) + ["checkpoints", "loras", "diffusion_models", "text_encoders", "vae", "inpaint", "sams", "taggers", "textfix"])

    def test_every_kind_is_named_whatever_the_host_says(self):
        class Fails(FakeHost):
            def kit_folders(self):
                raise RuntimeError("no")

        with tempfile.TemporaryDirectory() as data:
            for host in (FakeHost(), Fails()):
                found = web.kit_folders_of(host, data)
                self.assertEqual(sorted(found), self.ALL)
                self.assertEqual(found["colorization"], [])
                self.assertEqual(found["sams"], [os.path.join(data, "sams")], "the data folder's at least")
                self.assertEqual(found["textfix"], [neural.model_dir()])

    def test_the_folders_are_those_the_readers_look_in_one_that_is_there_first(self):
        from nyxdiffusion import fill, segment, tagger

        with tempfile.TemporaryDirectory() as root:
            root = os.path.realpath(root)
            data, models = os.path.join(root, "data"), os.path.join(root, "models")
            os.makedirs(os.path.join(models, "checkpoints"))
            host = FakeHost(models=models)
            found = web.kit_folders_of(host, data)
            self.assertEqual(found["colorization"], [os.path.join(models, "colorization")])
            for kind, reader in (("inpaint", fill), ("sams", segment), ("taggers", tagger)):
                self.assertEqual(sorted(found[kind]), sorted(reader.folders_of(host.model_folders(), data)), kind)
                self.assertTrue(found[kind][0].startswith(models), "beside the models, not in the data folder")
            # The first place wins even where the core has the folder and the user's does not yet.
            core = os.path.join(root, "core")
            os.makedirs(os.path.join(core, "sams"))
            host.model_folders = lambda: {"checkpoints": [os.path.join(models, "checkpoints"), os.path.join(core, "checkpoints")]}
            self.assertTrue(web.kit_folders_of(host, data)["sams"][0].startswith(models))
            # LaMa is kept in the folder of another program's name: that one is used.
            os.makedirs(os.path.join(models, "LaMa"))
            self.assertEqual(os.path.normcase(web.kit_folders_of(host, data)["inpaint"][0]), os.path.normcase(os.path.join(models, "LaMa")))

    def test_the_servers_list_agrees_with_what_the_tools_look_for(self):
        from nyxdiffusion import colour, fill, layers, portrait, segment, tagger

        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "app", "server", "src", "kits.json"), encoding="utf-8") as handle:
            kits = dict((kit["id"], kit) for kit in json.load(handle))
        names = dict((key, dict((file.get("name") or file["path"].split("/")[-1], file) for file in kit["files"])) for key, kit in kits.items())
        for kit in kits.values():
            for file in kit["files"]:
                self.assertIn(file["folder"].split("/")[0], self.ALL, file["path"])
        self.assertEqual(sorted(names["face"]), sorted(portrait.FILES + ("face_yolov8m.pt",)))
        self.assertEqual(sorted(names["transparent"]), sorted([layers.ATTN, layers.DECODER]))
        self.assertEqual(colour.ordered(list(names["colour"])), list(names["colour"]))
        for choice, needs in neural.NEEDS.items():
            self.assertEqual(dict((name, file["size"]) for name, file in names["text-" + choice].items()),
                             dict((neural.MODELS[need][0], neural.MODELS[need][1]) for need in needs), choice)
        with tempfile.TemporaryDirectory() as root:
            def put(kit):
                for name, file in names[kit].items():
                    folder = os.path.join(root, *file["folder"].split("/"))
                    os.makedirs(folder, exist_ok=True)
                    with open(os.path.join(folder, name), "w") as handle:
                        handle.write('{"model_type": "sam2_video"}' if name == "config.json" else "x")
            for kit in ("masks", "tags", "erase"):
                put(kit)
            self.assertEqual(segment.find([os.path.join(root, "sams")]), [os.path.join(root, "sams", "sam2.1-hiera-small")])
            self.assertEqual(tagger.find([os.path.join(root, "taggers")]), os.path.join(root, "taggers", "wd-swinv2-tagger-v3"))
            self.assertEqual(fill.find_lama([os.path.join(root, "inpaint")]), os.path.join(root, "inpaint", "big-lama.pt"))


if __name__ == "__main__":
    unittest.main()
