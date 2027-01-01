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

from test_civitai_read_rust import CivitaiRig, Stand, mirror  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import KIT_KINDS, FakeHost  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402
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
        {"id": "face", "name": "Faces", "license": "Own", "license_url": "https://example.org/licence", "files": [file_of("config.json", "sams/one", SMALL), file_of("b.json", "sams", SMALL)]},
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
        end = time.time() + 60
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
        self.assertEqual((kit["licenseUrl"], self.kit("face")["licenseUrl"]), ("", "https://example.org/licence"))
        self.assertEqual(kit["files"][0], {"name": "colours.pth", "size": len(LARGE), "here": False, "folder": self.colours, "own": False, "users": [], "theirs": False, "shared": False, "path": "",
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

    def test_a_locked_file_of_a_set_is_said_before_the_first_byte(self):
        """[MODEL-265] The open files of a set came, gigabytes of them, and only then its locked one was refused."""
        kits = json.loads(json.dumps(KITS))
        kits[0]["files"][1].update(repo="maker/locked", folder="colorization")
        with open(os.environ["NYXD_KITS"], "w", encoding="utf-8") as handle:
            json.dump(kits, handle)
        CivitaiRig.tearDown(self)
        CivitaiRig.setUp(self)
        self.works.host.kit_folders = lambda: {"colorization": [self.colours]}
        self.script()
        locked = "/maker/locked/resolve/%s/config.json" % REV
        page = "http://127.0.0.1:%d/maker/locked" % self.stand.server_address[1]
        Stand.script[("HEAD", locked)] = (401, {}, b"")
        for body in ({"id": "colour"}, {"ids": ["colour"]}):
            status, answer = self.ask("POST", "/kits/install", body)
            self.assertEqual((status, answer.get("needs")), (502, {"site": "huggingface", "why": "key", "page": page, "name": "Colours"}), answer)
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"], [])
        self.assertEqual(Stand.seen, [], "not one file was asked for")
        # A token is there, and the terms are not accepted: another word, and the page of that model.
        token = "hf_" + "a1B2" * 9
        self.assertEqual(self.ask("POST", "/hf/key", {"key": token})[0], 200)
        Stand.script[("HEAD", locked)] = (403, {}, b"")
        status, answer = self.ask("POST", "/kits/install", {"id": "colour"})
        self.assertEqual((status, answer["needs"]["why"], answer["needs"]["page"]), (502, "access", page))
        self.assertIn("accept the terms", answer["error"])
        Stand.script[("HEAD", locked)] = (401, {}, b"")
        self.assertEqual(self.ask("POST", "/kits/install", {"id": "colour"})[1]["needs"]["why"], "refused")
        # Let in: the whole set comes.
        del Stand.script[("HEAD", locked)]
        Stand.script[("GET", locked)] = (200, {}, SMALL)
        self.assertEqual(self.ask("POST", "/kits/install", {"id": "colour"})[0], 200)
        self.assertEqual([job["state"] for job in self.ended()], ["done", "done"])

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

    def test_kits_020_another_model_of_the_same_size_is_not_taken_for_it(self):
        """[KITS-020] Models trained from one model have one size: one of them under its own name passed for the set."""
        half = len(LARGE) // 2
        kits = json.loads(json.dumps(KITS))
        kits[0]["files"][0]["middle"] = hashlib.sha256(LARGE[half:half + 65536]).hexdigest()
        with open(os.environ["NYXD_KITS"], "w", encoding="utf-8") as handle:
            json.dump(kits, handle)
        CivitaiRig.tearDown(self)
        CivitaiRig.setUp(self)
        self.models = os.path.join(self.root, "models")
        self.colours = os.path.join(self.models, "colorization")
        self.works.host.kit_folders = lambda: {"colorization": [self.colours]}
        os.makedirs(self.colours)
        other = os.path.join(self.colours, "another.pth")
        with open(other, "wb") as handle:
            handle.write(LARGE[:half] + b"x" * (len(LARGE) - half))
        self.assertFalse(self.kit("colour")["files"][0]["here"])
        with open(os.path.join(self.colours, "renamed.pth"), "wb") as handle:
            handle.write(LARGE)
        file = self.kit("colour")["files"][0]
        self.assertEqual((file["here"], os.path.basename(file["path"])), (True, "renamed.pth"))

    def test_a_shared_file_on_its_way_is_not_asked_for_twice(self):
        import threading
        go = threading.Event()

        def slow(_handler):
            go.wait(60)
            return 200, {}, SMALL
        self.script(config=slow)
        try:
            self.assertEqual(len(self.ask("POST", "/kits/install", {"id": "colour"})[1]["jobs"]), 2)
            self.assertEqual([job["file"] for job in self.ask("POST", "/kits/install", {"id": "face"})[1]["jobs"]], ["b.json"])
            self.assertEqual(self.ask("POST", "/kits/install", {"id": "face"})[1]["jobs"].count(None), 0)
        finally:
            go.set()
        self.assertEqual([(job["file"], job["state"]) for job in sorted(self.ended(), key=lambda job: job["file"])],
                         [("b.json", "done"), ("colours.pth", "done"), ("config.json", "done")])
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
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "colour", "paths": [big["path"]]}), (200, {"ask": {"forever": [os.path.realpath(big["path"])], "bytes": len(LARGE)}}))
        self.assertTrue(os.path.isfile(big["path"]), "no bin here: asked first")
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "colour", "paths": [big["path"]], "forever": True}),
                         (200, {"deleted": 1, "bytes": len(LARGE), "binned": False, "left": [], "undo": ""}))
        self.assertFalse(os.path.exists(big["path"]))
        self.assertTrue(self.kit("face")["ready"])
        # The first set is not whole any more: the file is the second one's alone, and goes with it.
        face = self.kit("face")
        self.assertEqual([file["users"] for file in face["files"]], [[], []])
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "face", "paths": [file["path"] for file in face["files"]], "forever": True})[1]["deleted"], 2)

    def added(self):
        """A ComfyUI that has the large file under its published name, added in Settings."""
        theirs = os.path.realpath(os.path.join(self.root, "ComfyUI", "colorization"))
        os.makedirs(theirs)
        with open(os.path.join(theirs, "colours.pth"), "wb") as handle:
            handle.write(LARGE)
        self.works.host.kit_folders = lambda: {"colorization": [self.colours, theirs]}
        with open(os.path.join(self.server_folder, "model-folders.json"), "w", encoding="utf-8") as handle:
            json.dump({os.path.dirname(theirs): {"colorization": [theirs]}}, handle)
        return os.path.join(theirs, "colours.pth")

    def test_kits_015_a_file_of_another_program_is_never_deleted_with_a_set(self):
        """[KITS-015] A set found in an added ComfyUI was deleted there for good."""
        self.script()
        theirs = self.added()
        self.ask("POST", "/kits/install", {"id": "colour"})
        self.ended()
        big, small = self.kit("colour")["files"]
        self.assertEqual((big["path"], big["theirs"], small["theirs"]), (theirs, True, False))
        for paths in ([big["path"]], [big["path"], small["path"]]):
            self.assertEqual(self.ask("POST", "/kits/remove", {"id": "colour", "paths": paths, "forever": True})[0], 409)
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "colour", "paths": [small["path"]], "forever": True})[1]["deleted"], 1)
        self.assertTrue(os.path.isfile(theirs))
        # Nor by the row of the sets in Storage, which does not count it either.
        self.ask("POST", "/kits/install", {"id": "colour"})
        self.ended()
        Library(self.server_folder).close()
        port = self.serve({})
        tools = next(part for part in self.ask("GET", "/storage", port=port)[1]["parts"] if part["id"] == "tools")
        self.assertEqual((tools["files"], tools["bytes"]), (1, len(SMALL)))
        self.assertEqual(self.ask("POST", "/storage/delete", {"id": "tools", "files": tools["files"], "stamp": tools["stamp"]}, port=port)[0], 200)
        self.assertEqual((os.path.isfile(theirs), os.path.exists(small["path"])), (True, False))

    def test_kits_016_a_broken_file_of_another_program_stays_and_a_whole_one_comes_to_the_main_folder(self):
        """[KITS-016] `Download again` deleted it in the ComfyUI, which was left without it."""
        self.script()
        theirs = self.added()
        with open(theirs, "r+b") as handle:
            handle.write(b"spoilt")
        self.assertEqual(self.checked("colour")["colours.pth"], "broken")
        self.assertEqual(self.ask("POST", "/kits/mend", {"id": "colour"}), (200, {"deleted": 0, "bytes": 0}))
        self.assertTrue(os.path.isfile(theirs))
        # Known after the program was started anew too.
        port = self.serve({})
        kit = next(one for one in self.ask("GET", "/kits", port=port)[1]["kits"] if one["id"] == "colour")
        self.assertEqual((kit["files"][0]["here"], kit["ready"]), (False, False))
        self.assertIn("colours.pth", [job["file"] for job in self.ask("POST", "/kits/install", {"id": "colour"})[1]["jobs"]])
        self.ended()
        big = self.kit("colour")["files"][0]
        self.assertEqual((big["path"], big["theirs"], os.path.isfile(theirs)), (os.path.join(self.colours, "colours.pth"), False, True))
        self.assertEqual(self.checked("colour")["colours.pth"], "whole")
        # Mended by its own program, it counts again.
        os.remove(big["path"])
        with open(theirs, "wb") as handle:
            handle.write(LARGE)
        os.utime(theirs, (1, 1))
        self.assertEqual(self.kit("colour")["files"][0]["path"], theirs)

    def test_kits_017_a_set_goes_into_the_bin_and_comes_back(self):
        """[KITS-017] It was deleted for good, with no Undo."""
        self.script()
        bin_folder = os.path.join(self.root, "bin")
        port = self.serve({"NYXD_BIN": bin_folder, "NYXD_BIN_ROOM": str(len(LARGE) * 2)})
        self.ask("POST", "/kits/install", {"id": "colour"}, port=port)
        end = time.time() + 60
        while not next(one for one in self.ask("GET", "/kits", port=port)[1]["kits"] if one["id"] == "colour")["ready"]:
            self.assertLess(time.time(), end)
            time.sleep(0.05)
        files = [file["path"] for file in next(one for one in self.ask("GET", "/kits", port=port)[1]["kits"] if one["id"] == "colour")["files"]]
        status, gone = self.ask("POST", "/kits/remove", {"id": "colour", "paths": files}, port=port)
        self.assertEqual((status, gone["deleted"], gone["binned"]), (200, 2, True), gone)
        self.assertEqual((sorted(os.listdir(bin_folder)), [os.path.exists(one) for one in files]), (["colours.pth", "config.json"], [False, False]))
        self.assertEqual(self.ask("POST", "/models/restore", {"undo": gone["undo"]}, port=port), (200, {}))
        self.assertEqual([os.path.isfile(one) for one in files], [True, True])

    def test_its_folder_is_made_and_opened(self):
        self.assertFalse(os.path.isdir(self.colours))
        self.assertEqual(self.ask("POST", "/kits/folder", {"id": "colour"}), (200, {}))
        with open(self.opened, encoding="utf-8") as handle:
            self.assertEqual(os.path.normcase(handle.read().strip()), os.path.normcase(os.path.realpath(self.colours)))

    # ------------------------------------------------------------ ModelScope, the second source

    THERE = "/models/maker/look/resolve/master/in/big%20file.pth"
    THERE_CONFIG = "/models/maker/look/resolve/master/config.json"

    def mirrored(self, hub="http://127.0.0.1:1", web=True):
        """A server whose Hub is away (or `hub`), with ModelScope at 127.0.0.2 and one set that is
        there: a large file, a small one and a package of PyPI's."""
        here = "http://127.0.0.1:%d" % self.stand.server_address[1]
        files = [file_of("in/big file.pth", "colorization", LARGE, name="colours.pth"),
                 file_of("config.json", "sams/one", SMALL, sha256=hashlib.sha256(SMALL).hexdigest())]
        if web:
            files.append({"url": here + "/pypi/pack.whl", "path": "pack.whl", "folder": "sams", "size": len(SMALL), "sha256": hashlib.sha256(SMALL).hexdigest()})
        with open(os.environ["NYXD_KITS"], "w", encoding="utf-8") as handle:
            json.dump([dict(KITS[0], mirror=True, files=files), KITS[1]], handle)
        self.modelscope = mirror(self)
        Stand.script[("GET", "/pypi/pack.whl")] = (200, {}, SMALL)
        Stand.script[("GET", self.THERE)] = (302, {"Location": "/store/big?sign=1"}, b"")
        Stand.script[("GET", "/store/big")] = (200, {}, LARGE)
        Stand.script[("GET", self.THERE_CONFIG)] = (200, {}, SMALL)
        self.port = self.serve({"NYXD_HF": hub, "NYXD_MODELSCOPE": "http://" + self.modelscope, "HF_TOKEN": "hf_" + "a1B2" * 9, "CIVITAI_API_KEY": "abcdef0123456789"})
        Stand.seen[:] = []

    def colours_there(self):
        made = {}
        for name in os.listdir(self.colours) if os.path.isdir(self.colours) else []:
            with open(os.path.join(self.colours, name), "rb") as handle:
                made[name] = handle.read()
        return made

    def fetched(self, body):
        """The jobs of this one request, once they have ended, by their file."""
        status, answer = self.ask("POST", "/kits/install", body)
        self.assertEqual(status, 200, answer)
        ids = [job["id"] for job in answer["jobs"]]
        return {job["file"]: job for job in self.ended() if job["id"] in ids}

    def test_modelscope_is_asked_only_when_told(self):
        """[KITS-003] The Hub is away: the job says so, and nobody else is asked until the page is told to."""
        self.mirrored()
        self.assertEqual([kit["mirror"] for kit in self.ask("GET", "/kits")[1]["kits"]], [True, False])
        jobs = self.fetched({"id": "colour"})
        self.assertEqual((jobs["colours.pth"]["state"], jobs["colours.pth"].get("unreached"), jobs["colours.pth"]["source"]), ("failed", True, "huggingface"))
        self.assertEqual([path for _method, path, *_ in Stand.seen], ["/pypi/pack.whl"])
        Stand.seen[:] = []
        jobs = self.fetched({"id": "colour", "from": "modelscope"})
        self.assertEqual({name: (job["state"], job["source"], job["from"]) for name, job in jobs.items()},
                         {"colours.pth": ("done", "modelscope", "modelscope"), "config.json": ("done", "modelscope", "modelscope")})
        self.assertEqual(self.colours_there(), {"colours.pth": LARGE})
        self.assertTrue(self.kit("colour")["ready"])
        self.assertEqual(sorted(path for _method, path, *_ in Stand.seen), sorted([self.THERE, "/store/big?sign=1", self.THERE_CONFIG]))
        self.assertEqual([one for one in Stand.seen if one[2]], [], "no key goes there, neither the Hub's nor Civitai's")

    def test_a_package_of_a_mirrored_set_keeps_its_own_source(self):
        """[KITS-003]"""
        self.mirrored()
        jobs = self.fetched({"id": "colour", "from": "modelscope"})
        self.assertEqual((jobs["pack.whl"]["state"], jobs["pack.whl"]["source"], jobs["pack.whl"]["from"]), ("done", "pypi", "modelscope"))
        self.assertIn("/pypi/pack.whl", [path for _method, path, *_ in Stand.seen])

    def test_a_source_that_cannot_be_is_refused(self):
        """[KITS-003] A set that is not there, or a site nobody named: nothing is asked."""
        self.mirrored()
        self.assertEqual(self.ask("POST", "/kits/install", {"id": "face", "from": "modelscope"}), (400, {"error": "These models are not on ModelScope."}))
        for other in ("huggingface.co", "https://evil.org", 5):
            self.assertEqual(self.ask("POST", "/kits/install", {"id": "colour", "from": other}), (400, {"error": "There is no such source of models."}), other)
        self.assertEqual(Stand.seen, [])

    def test_modelscope_leads_nowhere_else(self):
        """[KITS-003] A redirect to a site that is not its own is not followed."""
        self.mirrored(web=False)
        for place in ("http://127.0.0.1:%d/store/big" % self.stand.server_address[1], "https://modelscope.cn.evil.invalid/x"):
            Stand.script[("GET", self.THERE)] = (302, {"Location": place}, b"")
            Stand.seen[:] = []
            job = self.fetched({"id": "colour", "from": "modelscope"})["colours.pth"]
            self.assertEqual((job["state"], job["error"]), ("failed", "The download from ModelScope led to another site; it was not followed."))
            self.assertNotIn("/store/big", [path for _method, path, *_ in Stand.seen])
            self.assertEqual(self.colours_there(), {})

    def test_what_came_from_the_hub_is_gone_on_from(self):
        """[KITS-003] Half of a file from one site, the rest from the other: one whole file."""
        self.mirrored(web=False)
        os.makedirs(self.colours)
        with open(os.path.join(self.colours, "colours.pth.part"), "wb") as handle:
            handle.write(LARGE[:70000])
        job = self.fetched({"id": "colour"})["colours.pth"]
        self.assertEqual((job["state"], job.get("unreached")), ("failed", True))
        self.assertEqual(self.colours_there(), {"colours.pth.part": LARGE[:70000]}, "kept")
        ranges = []

        def rest(handler):
            ranges.append(handler.headers.get("Range"))
            return (206, {"Content-Range": "bytes 70000-%d/%d" % (len(LARGE) - 1, len(LARGE)), "x-linked-etag": '"%s"' % hashlib.sha256(LARGE).hexdigest()}, LARGE[70000:])
        Stand.script[("GET", "/store/big")] = rest
        job = self.fetched({"id": "colour", "from": "modelscope"})["colours.pth"]
        self.assertEqual((job["state"], job["error"]), ("done", ""))
        self.assertEqual((ranges, self.colours_there()), (["bytes=70000-"], {"colours.pth": LARGE}))

    def test_the_rest_of_a_file_with_a_200(self):
        """[MODEL-035] ModelScope gives the rest of a small file with a 200 and its Content-Range:
        it is added to what came. A 200 with the whole file starts it over."""
        whole = {"in": False}

        def rest(handler):
            start = int(handler.headers["Range"][6:-1])
            if whole["in"]:
                return (200, {"Content-Range": "bytes 0-%d/%d" % (len(LARGE) - 1, len(LARGE))}, LARGE)
            return (200, {"Content-Range": "bytes %d-%d/%d" % (start, len(LARGE) - 1, len(LARGE))}, LARGE[start:])
        for whole["in"] in (False, True):
            self.script(big=rest)
            os.makedirs(self.colours, exist_ok=True)
            with open(os.path.join(self.colours, "colours.pth.part"), "wb") as handle:
                handle.write(LARGE[:5000])
            job = self.fetched({"id": "colour"})["colours.pth"]
            self.assertEqual((job["state"], job["error"], job["size"]), ("done", "", len(LARGE)), whole)
            self.assertEqual(self.colours_there(), {"colours.pth": LARGE})
            os.remove(os.path.join(self.colours, "colours.pth"))

    def test_another_file_from_modelscope_is_not_kept(self):
        """[KITS-003] Of the same size, found by its sha256; said by the site beforehand, not even read."""
        self.mirrored(web=False)
        wrong = "The file from ModelScope is not the published one (its sha256 differs); it was not saved."
        other = LARGE[:-1] + b"x"
        Stand.script[("GET", "/store/big")] = (200, {}, other)
        job = self.fetched({"id": "colour", "from": "modelscope"})["colours.pth"]
        self.assertEqual((job["state"], job["error"], self.colours_there()), ("failed", wrong, {}))
        Stand.script[("GET", "/store/big")] = (200, {"x-linked-etag": hashlib.sha256(other).hexdigest()}, other)
        job = self.fetched({"id": "colour", "from": "modelscope"})["colours.pth"]
        self.assertEqual((job["state"], job["error"], job["done"], self.colours_there()), ("failed", wrong, 0, {}))
        # What came of the right one stays: the Hub may give the rest another day.
        with open(os.path.join(self.colours, "colours.pth.part"), "wb") as handle:
            handle.write(LARGE[:5000])
        job = self.fetched({"id": "colour", "from": "modelscope"})["colours.pth"]
        self.assertEqual((job["state"], self.colours_there()), ("failed", {"colours.pth.part": LARGE[:5000]}))

    def test_only_a_site_that_gave_no_answer_is_said_to_be_away(self):
        """[KITS-003] A refusal, a limit or a wrong file is not what another source is for."""
        self.mirrored(hub="http://127.0.0.1:%d" % self.stand.server_address[1], web=False)
        for answer, away in (((503, {}, b""), True), ((403, {}, b""), None), ((404, {}, b""), None), ((429, {}, b""), None), ((200, {}, LARGE[:-1] + b"x"), None)):
            self.script(big=answer)
            job = self.fetched({"id": "colour"})["colours.pth"]
            self.assertEqual((job["state"], job.get("unreached")), ("failed", away), answer[0])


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
        # [KITS-014] The set of 3D brings the cut of the background with it, the same file as the set of cut-outs.
        shape, cut = kits["mesh-picture"]["files"]
        self.assertEqual((shape["folder"], shape["size"]), ("checkpoints", 7365943290))
        self.assertEqual(cut, kits["cutout"]["files"][0])
        self.assertTrue(kits["mesh-picture"]["license_url"].startswith("https://"))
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


class StartersTest(CivitaiRig):
    """The program's own sets to start with, each fetched from a stand-in Hub with small files in place of the large."""
    SETS = {"anima": ("anima-turbo-v1.2b.safetensors", ""), "noobai": ("NoobAI-XL-v1.1.safetensors", "NoobAI"),
            "illustrious": ("Illustrious-XL-v2.0.safetensors", "Illustrious"), "pony": ("ponyDiffusionV6XL.safetensors", "Pony"),
            "realvis": ("RealVisXL_V5.0_fp16.safetensors", ""), "anime": ("animagine-xl-4.0-opt.safetensors", "Animagine")}

    def setUp(self):
        self.old = {name: os.environ.pop(name, None) for name in ("NYXD_HF", "NYXD_KITS", "HF_TOKEN")}
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(here, "app", "server", "src", "kits.json"), encoding="utf-8") as handle:
            self.kits = [kit for kit in json.load(handle) if kit["id"] in self.SETS or kit["id"] == "krea"]
        self.real = json.loads(json.dumps(self.kits))
        self.lists = tempfile.mkdtemp(prefix="nyxdiffusion-starters-")
        self.content = {}
        for kit in self.kits:
            for file in kit["files"]:
                made = (file["sha256"] * 400).encode()
                file.update(size=len(made), sha256=hashlib.sha256(made).hexdigest())
                file.pop("middle", None)
                file.pop("also", None)
                self.content["/%s/resolve/%s/%s" % (file["repo"], file["rev"], file["path"])] = made
        os.environ["NYXD_HF"] = "http://127.0.0.1:%d" % self.stand.server_address[1]
        os.environ["NYXD_KITS"] = os.path.join(self.lists, "kits.json")
        with open(os.environ["NYXD_KITS"], "w", encoding="utf-8") as handle:
            json.dump(self.kits, handle)
        CivitaiRig.setUp(self)
        for path, made in self.content.items():
            Stand.script[("GET", path)] = (200, {}, made)
        self.works.host.models_folder = os.path.join(self.root, "models")
        self.works.host.model_folders = lambda: {"checkpoints": [os.path.join(self.root, "models", "checkpoints")]}

    def tearDown(self):
        CivitaiRig.tearDown(self)
        for name, value in self.old.items():
            os.environ.pop(name, None)
            if value is not None:
                os.environ[name] = value
        import shutil
        shutil.rmtree(self.lists, ignore_errors=True)

    def install(self, name):
        status, answer = self.ask("POST", "/kits/install", {"id": name})
        self.assertEqual(status, 200, answer)
        end = time.time() + 60
        while any(job["state"] in ("waiting", "running") for job in self.ask("GET", "/civitai/downloads")[1]["jobs"]):
            self.assertLess(time.time(), end, "the downloads did not end")
            time.sleep(0.02)
        kit = next(kit for kit in self.ask("GET", "/kits")[1]["kits"] if kit["id"] == name)
        self.assertTrue(kit["ready"], name)
        return [job["file"] for job in answer["jobs"]], kit

    def test_kits_021_each_model_to_start_with_is_fetched_and_recognised(self):
        """[KITS-021] The popular models among the first ones: each comes by one press under a name that tells its family."""
        from nyxdiffusion import comfy, model_index
        for name, (model, line) in self.SETS.items():
            with self.subTest(name):
                files, _kit = self.install(name)
                self.assertIn(model, files)
                self.assertEqual(model_index.line_of({}, model), line)
        # The set of Anima is a turbo one: few steps and no guidance are filled in, and no others.
        made = comfy.made_for(self.SETS["anima"][0], "anima")
        self.assertEqual((made["steps"], made["cfg"], made["sampler"], made["width"]), (10, 1.0, "euler", 1024))
        self.assertEqual(comfy.made_for("anima-aesthetic-v1.1.safetensors", "anima")["steps"], 30)

    def test_what_anima_and_krea_share_comes_once(self):
        self.install("krea")
        files, _kit = self.install("anima")
        self.assertEqual(sorted(files), ["anima-turbo-v1.2b.safetensors", "qwen_3_06b_base.safetensors"])

    def test_each_is_pinned_and_says_its_licence(self):
        for kit in self.real:
            self.assertTrue(kit["license"] and (kit["id"] in ("anime", "krea") or kit["license_url"].startswith("https://")), kit["id"])
            for file in kit["files"]:
                self.assertRegex(file["rev"], "^[0-9a-f]{40}$")
                self.assertRegex(file["sha256"], "^[0-9a-f]{64}$")
        # The sizes of these are shared by others of their line: each is told from them by a piece of itself.
        for name in ("anima", "noobai", "illustrious", "pony", "realvis"):
            self.assertEqual(len([file for kit in self.real if kit["id"] == name for file in kit["files"] if len(file.get("middle", "")) == 64]), 1, name)


if __name__ == "__main__":
    unittest.main()
