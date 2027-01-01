"""The app's server downloads from Civitai as the engine did (app/server/src/downloads.rs):
POST /civitai/download, GET /civitai/downloads and POST /civitai/downloads/cancel give the
same jobs as the Works methods of the same names, and leave the same files behind.

Each case runs on the engine, the files are taken away again, then it runs on the server. Held
the same: the answer to the asking, each job as it ends (all but its id), every request to the
stand-in Civitai, and every file in the host's folders, byte for byte (the model, its sidecar
.json, its preview). Cases: which file of a version, subfolders and odd names, refusals before
a download starts, failures while it runs, previews, a sidecar that is there, the key,
cancelling.

Breaks are the server's own (the engine starts over): the rest asked for with a Range, a store
without Ranges, a rest from another place, breaks that keep bringing more, a file that keeps
breaking kept and gone on from when asked again, what an earlier download left (used, not
used, whole, of another file), and a cancel between tries.
"""
import io
import json
import os
import struct
import sys
import time
import unittest
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import CivitaiRig, Stand, ok  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

from nyxdiffusion import civitai  # noqa: E402

CONTENT = b"\x08\x00\x00\x00\x00\x00\x00\x00{}      " + bytes(range(256)) * 300
SHA = __import__("hashlib").sha256(CONTENT).hexdigest()


def png():
    """A 1x1 PNG."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)) + \
        chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00")) + chunk(b"IEND", b"")


PNG = png()


class DownloadsTest(CivitaiRig):
    def setUp(self):
        CivitaiRig.setUp(self)
        self.place = "http://127.0.0.1:%d" % self.stand.server_address[1]

    def serve(self, more_env):
        # A folder in the bin's place, so that what is taken away is seen there.
        self.bin = os.path.join(self.root, "bin")
        return CivitaiRig.serve(self, dict({} if "NYXD_NO_BIN" in more_env else {"NYXD_BIN": self.bin}, **more_env))

    # ------------------------------------------------------------ the stand-in

    def version(self, number=12, **more):
        made = {"id": number, "modelId": 7, "name": "v%d" % number, "baseModel": "Illustrious", "trainedWords": ["look style", "soft"],
                "description": "<p>Version <b>notes</b></p>", "model": {"name": "Watercolor Look", "type": "LORA", "description": "m"},
                "files": [{"id": number * 10, "name": "Watercolor Look v%d.safetensors" % number, "sizeKB": len(CONTENT) / 1024.0,
                           "type": "Model", "primary": True, "hashes": {"SHA256": SHA.upper()}, "pickleScanResult": "Success",
                           "virusScanResult": "Success", "downloadUrl": self.place + "/api/download/models/%d" % number}],
                "images": [{"url": self.place + "/pictures/one.png", "type": "image", "meta": {"prompt": "a fox"}}]}
        made.update(more)
        return made

    def script(self, number=12, file_answer=None, **more):
        Stand.script[("GET", "/api/v1/model-versions/%d" % number)] = ok(self.version(number, **more))
        Stand.script[("GET", "/api/download/models/%d" % number)] = (302, {"Location": "/files/model%d.bin" % number}, b"")
        Stand.script[("GET", "/files/model%d.bin" % number)] = file_answer or (200, {"Content-Type": "application/octet-stream"}, CONTENT)
        Stand.script[("GET", "/pictures/one.png")] = (200, {"Content-Type": "image/png"}, PNG)

    # ------------------------------------------------------------ both sides

    def files(self):
        found = {}
        for root in [folder for folders in self.folders.values() for folder in folders]:
            for here, _folders, names in os.walk(root):
                for name in names:
                    with open(os.path.join(here, name), "rb") as handle:
                        found[os.path.relpath(os.path.join(here, name), self.root).replace("\\", "/")] = handle.read()
        return found

    def clear(self, keep):
        for path in self.files():
            if path not in keep:
                os.remove(os.path.join(self.root, path))
        for root in [folder for folders in self.folders.values() for folder in folders]:
            for here, folders, _names in os.walk(root, topdown=False):
                for name in folders:
                    try:
                        os.rmdir(os.path.join(here, name))
                    except OSError:
                        pass

    def engine_round(self, bodies, during=None):
        start = len(self.works.downloads.list())
        answers = [self.works.answer_civitai_download(body) for body in bodies]
        if during:
            during(lambda job_id: self.works.answer_civitai_cancel({"id": job_id})[1], lambda: self.works.downloads.list()[start:])
        end = time.time() + 60
        while any(job["state"] in ("waiting", "running") for job in self.works.downloads.list()[start:]):
            self.assertLess(time.time(), end, "the engine's downloads did not end")
            time.sleep(0.02)
        return answers, self.works.downloads.list()[start:]

    def server_round(self, bodies, during=None, port=None):
        start = len(self.ask("GET", "/civitai/downloads", port=port)[1]["jobs"])
        answers = [self.ask("POST", "/civitai/download", body, port=port) for body in bodies]
        listed = lambda: self.ask("GET", "/civitai/downloads", port=port)[1]["jobs"][start:]  # noqa: E731
        if during:
            during(lambda job_id: self.ask("POST", "/civitai/downloads/cancel", {"id": job_id}, port=port)[1], listed)
        end = time.time() + 60
        while any(job["state"] in ("waiting", "running") for job in listed()):
            self.assertLess(time.time(), end, "the server's downloads did not end: %s" % listed())
            time.sleep(0.02)
        return answers, listed()

    def both(self, bodies, during=None, keep_progress=True):
        """The same downloads asked of each side in turn: everything they give is the same.
        Gives the server's answers, jobs and files."""
        before = self.files()
        Stand.seen[:] = []
        engine = self.engine_round(bodies, during)
        engine_asked, engine_files = self.requests(), self.files()
        self.clear(before)
        Stand.seen[:] = []
        server = self.server_round(bodies, during)
        server_asked, server_files = self.requests(), self.files()

        def plain(round_):
            answers, jobs = round_
            out = []
            for status, answer in answers:
                answer = dict(answer)
                answer.pop("id", None)
                answer.pop("needs", None)
                answer.pop("again", None)  # the server's own: how it is asked for again
                out.append((status, answer))
            listed = []
            for job in jobs:
                job = dict(job)
                job.pop("id")
                job.pop("again", None)
                job.pop("here", None)  # whether the file is still there
                job.pop("needs", None)  # the same: what the page asks the user for
                if not keep_progress:
                    job.pop("done")
                if job["error"].startswith((civitai.UNREACHABLE.split("%s")[0], civitai.UNWRITTEN.split("%s")[0])):
                    # The reason is the operating system's or the library's own words.
                    job["error"] = job["error"].split(":")[0]
                listed.append(job)
            return out, listed

        self.assertEqual(plain(server), plain(engine), bodies)
        if len(bodies) > 1:
            # Asking while a download runs: the two orders of requests interleave by timing.
            server_asked, engine_asked = sorted(server_asked, key=repr), sorted(engine_asked, key=repr)
        self.assertEqual(server_asked, engine_asked, bodies)
        self.assertEqual(sorted(server_files), sorted(engine_files), bodies)
        for path in engine_files:
            self.assertEqual(server_files[path], engine_files[path], path)
        return server[0], server[1], server_files

    # ------------------------------------------------------------ downloads that come

    def test_a_download_with_its_sidecar_and_preview(self):
        self.script(12)
        answers, jobs, files = self.both([{"version": 12}])
        self.assertEqual((answers[0][0], jobs[0]["state"], jobs[0]["error"]), (200, "done", ""))
        self.assertEqual(sorted(files), ["models/loras/Watercolor Look v12.json", "models/loras/Watercolor Look v12.preview.png",
                                         "models/loras/Watercolor Look v12.safetensors"])
        side = files["models/loras/Watercolor Look v12.json"]
        self.assertIn(b'"sha256": "%s"' % SHA.upper().encode(), side)
        self.assertEqual(side.count(b"\r\n") if os.name == "nt" else side.count(b"\n"), 10)

    def test_a_newer_version_takes_the_place_of_the_old_one(self):
        """[MODEL-020] The old file goes only once the new one is whole; what the user noted of it stays."""
        old = os.path.join(self.loras, "style", "Look v11.safetensors")
        os.makedirs(os.path.dirname(old))
        for ending, data in ((".safetensors", b"\x08\x00\x00\x00\x00\x00\x00\x00{}      old"), (".json", b'{"activation text": "old"}'), (".preview.png", PNG)):
            with open(old[:-len(".safetensors")] + ending, "wb") as handle:
                handle.write(data)
        note = {"kind": "loras", "file": "style/Look v11.safetensors"}
        self.assertEqual(self.ask("POST", "/models/note", dict(note, favourite=True, weight=0.6, note="with film grain", triggers=["old"]))[0], 200)
        # Another sha256 than the listed one: nothing is taken away.
        self.script(12, file_answer=(200, {}, CONTENT[:-1] + b"x"))
        _answers, jobs = self.server_round([{"version": 12, "replace": note}])
        self.assertEqual((jobs[0]["state"], os.path.isfile(old)), ("failed", True))
        self.script(12)
        _answers, jobs = self.server_round([{"version": 12, "folder": "elsewhere", "replace": note}])
        self.assertEqual((jobs[0]["state"], jobs[0]["error"]), ("done", ""))
        self.assertEqual(sorted(os.listdir(self.bin)), ["Look v11.json", "Look v11.preview.png", "Look v11.safetensors"])
        self.assertEqual(sorted(os.listdir(os.path.dirname(old))), ["Watercolor Look v12.json", "Watercolor Look v12.preview.png", "Watercolor Look v12.safetensors"])
        found = self.ask("GET", "/models?kind=loras")[1]["models"]
        self.assertEqual([(one["file"], one["mine"]) for one in found],
                         [("style/Watercolor Look v12.safetensors", {"favourite": True, "weight": 0.6, "note": "with film grain"})])
        # Of the same name as the one it replaces.
        self.script(13, files=[dict(self.version(13)["files"][0], name="Watercolor Look v12.safetensors", hashes={})], file_answer=(200, {}, b"newer"))
        _answers, jobs = self.server_round([{"version": 13, "replace": dict(note, file="style/Watercolor Look v12.safetensors")}])
        self.assertEqual((jobs[0]["state"], jobs[0]["error"]), ("done", ""))
        with open(os.path.join(os.path.dirname(old), "Watercolor Look v12.safetensors"), "rb") as handle:
            self.assertEqual(handle.read(), b"newer")
        self.assertEqual(self.ask("GET", "/models?kind=loras")[1]["models"][0]["mine"].get("note"), "with film grain")
        self.assertEqual(self.ask("POST", "/civitai/download", {"version": 12, "replace": dict(note, file="gone.safetensors")}), (404, {"error": "There is no such model here."}))

    def here(self, name, data=b"old", kind=None, words='{"activation text": "old"}'):
        """A model with its sidecar and preview, as an earlier download left them; the body that replaces it."""
        path = os.path.join(kind or self.loras, name)
        stem = os.path.splitext(path)[0]
        for file, content in ((path, data), (stem + ".json", words.encode("utf-8")), (stem + ".preview.png", b"old picture")):
            with open(file, "wb") as handle:
                handle.write(content)
        return {"kind": "loras", "file": name}

    def replaced(self, old, number=12, port=None):
        _answers, jobs = self.server_round([{"version": number, "replace": old}], port=port)
        return jobs[0]

    def named(self, name, number=12, **more):
        self.script(number, files=[dict(self.version(number)["files"][0], name=name, **more)])

    def side(self, stem):
        with open(os.path.join(self.loras, stem + ".json"), encoding="utf-8") as handle:
            words = json.load(handle)["activation text"]
        with open(os.path.join(self.loras, stem + ".preview.png"), "rb") as handle:
            return words, handle.read()

    def test_model_025_the_new_one_has_its_own_words_and_picture_whatever_it_is_called(self):
        """[MODEL-025] One of the same name with another ending took over the old words and picture,
        and they went to the bin with the old file."""
        old = self.here("Look.ckpt")
        self.named("Look.safetensors")
        job = self.replaced(old)
        self.assertEqual((job["state"], job["error"]), ("done", ""))
        self.assertEqual(sorted(os.listdir(self.loras)), ["Look.json", "Look.preview.png", "Look.safetensors"])
        self.assertEqual(self.side("Look"), ("look style, soft", PNG))
        # Of the same name altogether.
        job = self.replaced(self.here("Look.safetensors"))
        self.assertEqual((job["state"], self.side("Look")), ("done", ("look style, soft", PNG)))

    @unittest.skipUnless(os.name == "nt", "names differ by their letters' case elsewhere")
    def test_model_025_a_name_in_other_letters_is_the_same_file(self):
        """[MODEL-025] `look` against `Look`: it was refused as being there already."""
        self.named("LOOK.safetensors")
        job = self.replaced(self.here("look.safetensors"))
        self.assertEqual((job["state"], job["error"]), ("done", ""))
        self.assertEqual(sorted(os.listdir(self.loras)), ["LOOK.json", "LOOK.preview.png", "LOOK.safetensors"])
        # By itself it still does not write over one.
        self.named("look.safetensors")
        self.assertEqual(self.ask("POST", "/civitai/download", {"version": 12})[0], 400)

    @unittest.skipUnless(os.name == "nt", "a file in use can be deleted elsewhere")
    def test_model_025_one_that_is_in_use_stays_whole_and_the_download_is_not_lost(self):
        """[MODEL-025] A program holds the old file: its words and picture stay with it, and what
        came is kept: the next try does not download it again."""
        old = self.here("Look.safetensors")
        self.named("Look.safetensors")
        with open(os.path.join(self.loras, "Look.safetensors"), "rb"):
            job = self.replaced(old)
            self.assertEqual(job["state"], "failed")
            self.assertIn("Another program holds the old version", job["error"])
            self.assertIn("kept", job["error"])
            self.assertEqual(sorted(os.listdir(self.loras)), ["Look.json", "Look.preview.png", "Look.safetensors", "Look.safetensors.part"])
            self.assertEqual(self.side("Look"), ("old", b"old picture"))
        Stand.seen[:] = []
        self.assertEqual(self.replaced(old)["state"], "done")
        self.assertFalse(any("/files/" in one[1] for one in Stand.seen), "the file is not asked for again")
        self.assertEqual((sorted(os.listdir(self.loras)), self.side("Look")), (["Look.json", "Look.preview.png", "Look.safetensors"], ("look style, soft", PNG)))
        # Under another name the new one is here at once, and what could not go is said.
        old = self.here("Held.safetensors")
        self.named("Newer.safetensors")
        with open(os.path.join(self.loras, "Held.safetensors"), "rb"):
            job = self.replaced(old)
        self.assertRegex(job["error"], "The old version could not be removed: .*Held.safetensors is held by |another program holds it")
        self.assertEqual((self.side("Newer"), self.side("Held")), (("look style, soft", PNG), ("old", b"old picture")))

    def test_model_025_one_of_another_kind_does_not_take_its_place(self):
        """[MODEL-025] A checkpoint among the LoRAs, and the LoRA gone."""
        old = self.here("Look.safetensors")
        self.script(12, model={"type": "Checkpoint", "name": "n"})
        status, answer = self.ask("POST", "/civitai/download", {"version": 12, "replace": old})
        self.assertEqual((status, answer), (400, {"error": "This is another kind of model: it cannot take the place of the one that is here."}))
        self.assertEqual(sorted(os.listdir(self.loras)), ["Look.json", "Look.preview.png", "Look.safetensors"])

    def test_model_025_a_replacement_cancelled_or_whose_old_one_is_gone(self):
        old = self.here("Look.safetensors")
        self.script(12, file_answer=self.slow(pieces=40, content=CONTENT * 10), files=[dict(self.version(12)["files"][0], hashes={})])

        def during(cancel, listed):
            end = time.time() + 60
            while not listed()[0]["done"]:
                self.assertLess(time.time(), end)
                time.sleep(0.01)
            cancel(listed()[0]["id"])

        _answers, jobs = self.server_round([{"version": 12, "replace": old}], during)
        self.assertEqual((jobs[0]["state"], sorted(os.listdir(self.loras))), ("cancelled", ["Look.json", "Look.preview.png", "Look.safetensors"]))
        self.assertEqual(self.side("Look"), ("old", b"old picture"))

        def gone(cancel, listed):
            for name in os.listdir(self.loras):
                if not name.endswith(".part"):
                    os.remove(os.path.join(self.loras, name))

        _answers, jobs = self.server_round([{"version": 12, "replace": old}], gone)
        self.assertEqual((jobs[0]["state"], jobs[0]["error"]), ("done", ""))
        self.assertEqual(self.side("Watercolor Look v12")[0], "look style, soft")

    def test_model_025_old_words_do_not_stay_with_a_new_file_of_the_same_name(self):
        """[MODEL-025] The trigger words the user kept were the old version's."""
        old = self.here("Look.safetensors")
        self.assertEqual(self.ask("POST", "/models/note", dict(old, favourite=True, triggers=["old"]))[0], 200)
        self.named("Look.safetensors")
        self.assertEqual(self.replaced(old)["state"], "done")
        self.assertEqual(self.ask("GET", "/models?kind=loras")[1]["models"][0]["mine"], {"favourite": True})

    def test_model_025_a_job_says_how_to_ask_for_it_again(self):
        """[MODEL-025] `Try again` took the version's first file into the folder itself."""
        base = self.version(12)["files"][0]
        self.script(12, files=[base, dict(base, id=5, name="small.safetensors", primary=False)], file_answer=(500, {}, b""))
        _answers, jobs = self.server_round([{"version": 12, "file": 5, "folder": "style/new"}])
        self.assertEqual((jobs[0]["state"], jobs[0]["file"], jobs[0]["again"]), ("failed", "small.safetensors", {"file": 5, "folder": "style/new"}))

    def test_the_other_kinds_go_to_folders_of_their_own(self):
        """[MODEL-022] A ControlNet or an upscaler to the folder it is read from, made when it is
        not there; what nothing here reads to the user's Downloads, with nothing beside it."""
        kits = os.path.join(self.root, "kits")
        self.works.host.kit_folders = lambda: {"controlnet": [os.path.join(kits, "controlnet")], "upscale_models": [os.path.join(kits, "up")]}
        saved = os.path.join(self.root, "Saved")
        port = self.serve({"NYXD_DOWNLOADS": saved})
        for number, (kind, folder) in enumerate((("Controlnet", os.path.join(kits, "controlnet")), ("Upscaler", os.path.join(kits, "up")), ("Poses", saved),
                                                 ("NewKind", saved)), 50):
            self.script(number, model={"type": kind, "name": "n"})
            _answers, jobs = self.server_round([{"version": number, "folder": "sub" if folder == saved else ""}], port=port)
            self.assertEqual((jobs[0]["state"], jobs[0]["error"]), ("done", ""), kind)
            name = "Watercolor Look v%d.safetensors" % number
            self.assertTrue(os.path.isfile(os.path.join(folder, name)), kind)
            self.assertFalse(os.path.exists(os.path.join(folder, name[:-len("safetensors")] + "json")), kind)

    def test_subfolders_and_odd_names(self):
        self.script(12, files=[dict(self.version(12)["files"][0], name="../con.safetensors")])
        for folder in ("style/../new", "  ", "a\\b", "..", " . /x", "C:/abs", "aux/LPT1"):
            self.both([{"version": "12", "folder": folder}])
        self.script(13, files=[dict(self.version(13)["files"][0], name=None)], description="", model={"type": "LORA", "description": ""})
        self.both([{"version": 13, "folder": 5}])

    def test_which_file_of_a_version(self):
        base = self.version(12)["files"][0]
        files = [dict(base, id=1, type="Config", primary=True, name="config.yaml"), dict(base, id=2, primary=False, name="small.safetensors"),
                 dict(base, id=3, primary=True, name="main.safetensors"), dict(base, id=4, primary=False, name="other.safetensors")]
        self.script(12, files=files)
        for file_id in (None, "4", 4, "\u0662", 0, "0", "99", "x", 4.0, True):
            body = {"version": 12} if file_id is None else {"version": 12, "file": file_id}
            self.both([body])
        self.script(12, files=[dict(base, id=1, type="Pruned Model", name="only.pt", primary=False), dict(base, id=2, type="Archive", name="b.zip", primary=False)])
        self.both([{"version": 12}])

    def test_the_size_without_a_length(self):
        def unmeasured(handler):
            handler.send_response(200)
            handler.end_headers()
            handler.wfile.write(CONTENT)
            handler.close_connection = True
            return "written"

        self.script(12, file_answer=unmeasured, files=[dict(self.version(12)["files"][0], sizeKB=1.5)])
        _answers, jobs, _files = self.both([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["size"], jobs[0]["done"]), ("done", 1536, len(CONTENT)))

    def test_the_key_only_to_civitai(self):
        self.keys("abcdef0123456789")
        self.script(12)
        self.both([{"version": 12}])
        auth = [(path, header) for _method, path, header, _body, _accept in self.requests()]
        self.assertEqual(auth, [("/api/v1/model-versions/12", "Bearer abcdef0123456789"), ("/api/download/models/12", "Bearer abcdef0123456789"),
                                ("/files/model12.bin", None), ("/pictures/one.png", None)])

    def test_previews(self):
        for number, images, answer in (
                (12, [{"url": self.place + "/pictures/one.webp"}], (200, {"Content-Type": "image/webp"}, b"RIFF")),
                (13, [{"url": self.place + "/pictures/one.webp"}], (200, {}, b"jpeg?")),
                (14, [{"url": self.place + "/pictures/one.webp"}], (404, {}, b"")),
                (15, [{"type": "video", "url": "v"}, {"url": ""}, {"url": 5}, {"url": self.place + "/pictures/one.webp"}], (200, {}, b"x")),
                (16, [{"url": "file:///C:/Windows/win.ini"}], (200, {}, b"x")),
                (17, [{"url": "ftp://127.0.0.1/x.png"}], (200, {}, b"x")),
                (18, [], (200, {}, b"x"))):
            self.script(number, images=images)
            Stand.script[("GET", "/pictures/one.webp")] = answer
            self.both([{"version": number}])
        # A preview that is there already is not fetched again.
        self.script(19)
        with open(os.path.join(self.loras, "Watercolor Look v19.preview.jpg"), "wb") as handle:
            handle.write(b"mine")
        self.both([{"version": 19}])

    def test_an_address_with_a_fragment(self):
        self.script(12, files=[dict(self.version(12)["files"][0], downloadUrl=self.place + "/api/download/models/12#part")])
        _answers, jobs, _files = self.both([{"version": 12}])
        self.assertEqual(jobs[0]["state"], "done")

    def test_a_file_that_appears_while_downloading(self):
        self.script(12, file_answer=self.slow(pieces=40, content=CONTENT * 40), files=[dict(self.version(12)["files"][0], hashes={})])
        target = os.path.join(self.loras, "Watercolor Look v12.safetensors")

        def during(_cancel, listed):
            end = time.time() + 60
            while not (listed()[0]["state"] == "running" and listed()[0]["done"] > 0):
                self.assertLess(time.time(), end)
                time.sleep(0.01)
            with open(target, "wb") as handle:
                handle.write(b"theirs")

        _answers, jobs, files = self.both([{"version": 12}], during=during, keep_progress=False)
        self.assertEqual((jobs[0]["state"], jobs[0]["error"]),
                         ("failed", "Watercolor Look v12.safetensors appeared while it was downloading; NyxDiffusion does not write over a file."))
        self.assertEqual(files, {"models/loras/Watercolor Look v12.safetensors": b"theirs"})

    def test_a_sidecar_that_is_there_stays(self):
        self.script(12)
        with open(os.path.join(self.loras, "Watercolor Look v12.json"), "wb") as handle:
            handle.write(b'{"notes": "mine"}')
        _answers, _jobs, files = self.both([{"version": 12}])
        self.assertEqual(files["models/loras/Watercolor Look v12.json"], b'{"notes": "mine"}')

    def test_sidecars_of_odd_versions(self):
        self.folders["checkpoints"] = [self.loras]   # before the server first reads the host's facts
        self.script(12, trainedWords="ab", baseModel=None, description=None, model={"type": "LORA", "description": "<b>model</b> words",
                                                                                     "name": "\u00e9t\u00e9 \"q\""}, modelId=None)
        self.both([{"version": 12}])
        self.script(13, trainedWords=[None, 1.5, "w\u0001"], id=13.0, model={"type": "Checkpoint"})
        self.both([{"version": 13}])

    def test_the_first_folder_that_is_there(self):
        self.folders["loras"] = [os.path.join(self.root, "missing"), os.path.join(self.root, "file.txt"), self.loras]
        with open(os.path.join(self.root, "file.txt"), "w") as handle:
            handle.write("not a folder")
        self.script(12)
        _answers, jobs, _files = self.both([{"version": 12}])
        self.assertEqual(jobs[0]["folder"], self.loras)

    # ------------------------------------------------------------ refused before they start

    def test_refused_at_once(self):
        base = self.version(12)["files"][0]
        for number, more in ((22, {"model": {"type": None}}), (23, {"files": []}),
                             (24, {"files": [dict(base, pickleScanResult="Danger")]}), (25, {"files": [dict(base, virusScanResult="Pending")]}),
                             (26, {"files": [dict(base, downloadUrl="https://elsewhere.example/f")]}),
                             (27, {"files": [dict(base, downloadUrl="ftp://127.0.0.1:%d/f" % self.stand.server_address[1])]}),
                             (28, {"files": [dict(base, downloadUrl="//127.0.0.1:%d/f" % self.stand.server_address[1])]}),
                             (29, {"files": [dict(base, downloadUrl=None)]}), (30, {"files": [dict(base, downloadUrl=["x"])]}),
                             (31, {"model": {"type": "TextualInversion"}}),
                             (32, {"files": [dict(base, downloadUrl=" " + self.place + "/f\t")]})):
            self.script(number, **more)
            answers, jobs, _files = self.both([{"version": number}])
            if number != 32:
                self.assertEqual((answers[0][0], jobs), (400, []), number)
        for body in ({}, {"version": "\u00b2"}, {"version": 0}, {"version": "1.0"}, {"version": True}, {"version": [12]}, "not a dict", [1]):
            self.assertEqual(self.both([body])[0][0], (400, {"error": "Which version? Give its id."}), body)

    def test_a_version_civitai_does_not_give(self):
        Stand.script[("GET", "/api/v1/model-versions/40")] = (404, {}, b"")
        Stand.script[("GET", "/api/v1/model-versions/41")] = (500, {}, b"")
        Stand.script[("GET", "/api/v1/model-versions/42")] = ok([1])
        Stand.script[("GET", "/api/v1/model-versions/43")] = ok({"id": 43, "model": "x", "files": []})
        Stand.script[("GET", "/api/v1/model-versions/44")] = ok({"id": 44, "files": [5]})
        statuses = [self.both([{"version": number}])[0][0][0] for number in (40, 41, 42, 43, 44)]
        self.assertEqual(statuses, [404, 502, 502, 502, 502])

    def test_never_over_a_file(self):
        self.script(12)
        with open(os.path.join(self.loras, "Watercolor Look v12.safetensors"), "wb") as handle:
            handle.write(b"mine")
        answers, _jobs, files = self.both([{"version": 12}])
        self.assertEqual(answers[0], (400, {"error": "The folder has Watercolor Look v12.safetensors already; NyxDiffusion does not write over a file."}))
        self.assertEqual(files["models/loras/Watercolor Look v12.safetensors"], b"mine")
        # Nor twice at once: the second asking, while the first still runs, is refused.
        self.script(13, file_answer=self.slow())
        answers, _jobs, _files = self.both([{"version": 13}, {"version": 13}, {"version": 13, "folder": "other"}], keep_progress=False)
        self.assertEqual([status for status, _answer in answers], [200, 400, 200])

    # ------------------------------------------------------------ failures while they run

    def slow(self, pieces=20, content=CONTENT):
        def answer(handler):
            handler.send_response(200)
            handler.send_header("Content-Length", str(len(content)))
            handler.end_headers()
            step = len(content) // pieces + 1
            try:
                for at in range(0, len(content), step):
                    handler.wfile.write(content[at:at + step])
                    handler.wfile.flush()
                    time.sleep(0.05)
            except OSError:
                pass   # the download was cancelled
            return "written"
        return answer

    def test_a_model_is_deleted_while_another_is_downloaded(self):
        """[MODEL-277] A download that runs is no reason to refuse a deletion."""
        self.script(12, file_answer=self.slow())
        here = self.here("Old.safetensors")
        said = []

        def during(_cancel, listed):
            self.assertIn(listed()[0]["state"], ("waiting", "running"))
            said.append(self.ask("POST", "/models/delete", {"kind": "loras", "files": [here["file"]], "forever": True, "sure": True}))

        _answers, jobs = self.server_round([{"version": 12}], during)
        self.assertEqual((said[0][0], said[0][1].get("deleted"), jobs[0]["state"]), (200, ["Old.safetensors"], "done"))
        self.assertFalse(os.path.exists(os.path.join(self.loras, "Old.safetensors")))

    def test_failures_while_running(self):
        def broken(handler):
            handler.send_response(200)
            handler.send_header("Content-Length", str(len(CONTENT) * 2))
            handler.end_headers()
            handler.wfile.write(CONTENT)
            handler.close_connection = True
            return "written"

        cases = [(50, {"file_answer": (401, {}, b"")}), (51, {"file_answer": (404, {}, b"")}), (52, {"file_answer": (429, {}, b"")}),
                 (53, {"file_answer": (500, {}, b"")}),
                 (55, {"files": [dict(self.version(55)["files"][0], hashes={"SHA256": "0" * 64})]})]
        for number, more in cases:
            self.script(number, **more)
        Stand.script[("GET", "/api/download/models/57")] = (302, {}, b"")
        Stand.script[("GET", "/api/v1/model-versions/57")] = ok(self.version(57))
        Stand.script[("GET", "/api/download/models/58")] = (302, {"Location": "file:///C:/Windows/win.ini"}, b"")
        Stand.script[("GET", "/api/v1/model-versions/58")] = ok(self.version(58))
        _answers, jobs, files = self.both([{"version": number} for number in (50, 51, 52, 53, 55, 57, 58)])
        self.assertEqual([job["state"] for job in jobs], ["failed"] * 7)
        self.assertEqual([job["error"] for job in jobs][:4], ["Civitai asks for an API key for this.", "Civitai has no such thing.",
                                                             "Civitai is limiting requests. Try again in a minute.", "Civitai answered 500."])
        self.assertEqual(files, {}, "no .part and no model is left")

    # ------------------------------------------------------------ breaks: the server alone

    PART = "models/loras/Watercolor Look v12.safetensors.part"
    MODEL = "models/loras/Watercolor Look v12.safetensors"

    def store(self, asked, cuts=(), ranges=True, shift=0, whole=CONTENT):
        """A file store: its n-th answer breaks off after cuts[n] bytes of the file (none past the
        list), and a Range is answered from there (from `shift` further, to lie) when `ranges`.
        `asked` gets the Range of each request."""
        def answer(handler):
            given = handler.headers.get("Range")
            asked.append(given)
            start = int(given.split("=")[1].rstrip("-")) if given and ranges else 0
            if start >= len(whole):
                handler.send_response(416)
                handler.send_header("Content-Range", "bytes */%d" % len(whole))
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return "written"
            if given and ranges:
                handler.send_response(206)
                handler.send_header("Content-Range", "bytes %d-%d/%d" % (start + shift, len(whole) - 1, len(whole)))
            else:
                handler.send_response(200)
            handler.send_header("Content-Length", str(len(whole) - start - (shift if given and ranges else 0)))
            handler.end_headers()
            n = len(asked) - 1
            end = start + cuts[n] if n < len(cuts) and cuts[n] is not None else len(whole)
            try:
                handler.wfile.write(whole[start + shift if given and ranges else start:end])
                handler.wfile.flush()
            except OSError:
                pass
            handler.close_connection = True
            return "written"
        return answer

    def alone(self, bodies):
        jobs = self.server_round(bodies)[1]
        return jobs, self.files()

    def test_a_break_goes_on_from_where_it_broke(self):
        asked = []
        self.script(12, file_answer=self.store(asked, cuts=[5000]))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["error"], jobs[0]["done"], jobs[0]["size"]), ("done", "", len(CONTENT), len(CONTENT)))
        self.assertEqual(asked, [None, "bytes=5000-"])
        self.assertEqual(files[self.MODEL], CONTENT)
        self.assertNotIn(self.PART, files)

    def test_a_store_without_ranges_starts_over(self):
        asked = []
        self.script(12, file_answer=self.store(asked, cuts=[5000], ranges=False))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["done"]), ("done", len(CONTENT)))
        self.assertEqual(asked, [None, "bytes=5000-"])
        self.assertEqual(files[self.MODEL], CONTENT)

    def test_the_rest_from_another_place_is_not_kept(self):
        asked = []
        # Whole and well formed, but 10 bytes on: taken, it would make a file 10 bytes short.
        self.script(12, file_answer=self.store(asked, cuts=[5000], shift=10))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["error"]), ("failed", "Civitai gave the rest of the file from another place; it is not kept."))
        self.assertEqual(asked, [None, "bytes=5000-"], "refused at the first rest, not tried again")
        self.assertEqual(files, {})

    def test_breaks_that_keep_bringing_more_go_on_past_three(self):
        # Five breaks, each after more came: the tries are counted anew each time.
        asked = []
        self.script(12, file_answer=self.store(asked, cuts=[15000] * 5))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual(jobs[0]["state"], "done", jobs[0]["error"])
        self.assertEqual(asked, [None] + ["bytes=%d-" % at for at in (15000, 30000, 45000, 60000, 75000)])
        self.assertEqual(files[self.MODEL], CONTENT)

    def test_a_file_that_keeps_breaking_is_kept_and_goes_on_when_asked_again(self):
        asked = []
        self.script(12, file_answer=self.store(asked, cuts=[5000] * 9, ranges=False))
        began = time.time()
        jobs, files = self.alone([{"version": 12}])
        self.assertGreater(time.time() - began, 13, "three pauses: 1, 3 and 10 s")
        self.assertEqual(jobs[0]["state"], "failed")
        self.assertTrue(jobs[0]["error"].startswith("Civitai cannot be reached: "), jobs[0]["error"])
        self.assertTrue(jobs[0]["error"].endswith(" The downloaded part is kept: try again to resume."), jobs[0]["error"])
        self.assertEqual(asked, [None] + ["bytes=5000-"] * 3)
        self.assertEqual(files, {self.PART: CONTENT[:5000]})
        # Asked again, as after a restart: from the kept part on.
        asked[:] = []
        self.script(12, file_answer=self.store(asked))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["done"]), ("done", len(CONTENT)))
        self.assertEqual(asked, ["bytes=5000-"])
        self.assertEqual(files[self.MODEL], CONTENT)
        self.assertNotIn(self.PART, files)

    def test_a_file_with_no_sha256_that_keeps_breaking_is_not_kept(self):
        asked = []
        self.script(12, file_answer=self.store(asked, cuts=[5000] * 9, ranges=False), files=[dict(self.version(12)["files"][0], hashes={})])
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual(jobs[0]["state"], "failed")
        self.assertNotIn("kept", jobs[0]["error"])
        self.assertEqual(files, {})

    def leftover(self, data):
        os.makedirs(self.loras, exist_ok=True)
        with open(os.path.join(self.root, self.PART), "wb") as handle:
            handle.write(data)

    def test_what_an_earlier_download_left(self):
        # Used when the sha256 can check it: only the rest is asked for.
        asked = []
        self.leftover(CONTENT[:7000])
        self.script(12, file_answer=self.store(asked))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], asked), ("done", ["bytes=7000-"]))
        self.assertEqual(files[self.MODEL], CONTENT)
        self.clear({})
        # [MODEL-025] The whole file already: its sha256 says so, and nothing is asked for.
        asked[:] = []
        self.leftover(CONTENT)
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["size"], jobs[0]["done"], asked), ("done", len(CONTENT), len(CONTENT), []))
        self.assertEqual(files[self.MODEL], CONTENT)
        self.clear({})
        # Of another file: the sha256 tells, and nothing is kept.
        asked[:] = []
        self.leftover(b"x" * 7000)
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], asked), ("failed", ["bytes=7000-"]))
        self.assertIn("sha256", jobs[0]["error"])
        self.assertEqual(files, {})
        # Not used with no sha256 to check it: the file comes whole.
        asked[:] = []
        self.leftover(b"x" * 7000)
        self.script(12, file_answer=self.store(asked), files=[dict(self.version(12)["files"][0], hashes={})])
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], asked), ("done", [None]))
        self.assertEqual(files[self.MODEL], CONTENT)

    def refusing(self, asked, refusals, status):
        """A store that refuses its first answers with `status`, then gives the file."""
        given = self.store(asked)

        def answer(handler):
            if len(asked) >= refusals:
                return given(handler)
            asked.append(handler.headers.get("Range"))
            handler.send_response(status)
            handler.send_header("Content-Length", "0")
            handler.end_headers()
            return "written"
        return answer

    def test_model_033_what_came_stays_when_the_site_does_not_answer(self):
        # [MODEL-033] Four refusals: the first asking and the three after the pauses.
        for status in (503, 429):
            asked = []
            self.leftover(CONTENT[:7000])
            self.script(12, file_answer=self.refusing(asked, 4, status))
            jobs, files = self.alone([{"version": 12}])
            self.assertEqual((jobs[0]["state"], asked), ("failed", ["bytes=7000-"] * 4))
            self.assertTrue(jobs[0]["error"].endswith(" The downloaded part is kept: try again to resume."), jobs[0]["error"])
            self.assertEqual(files, {self.PART: CONTENT[:7000]})
        # It answers again: the rest alone is asked for.
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], asked[4:]), ("done", ["bytes=7000-"]))
        self.assertEqual(files[self.MODEL], CONTENT)

    def test_model_033_a_short_outage_after_a_break_is_waited_out(self):
        asked = []
        whole = self.store(asked, cuts=[5000])

        def answer(handler):
            if len(asked) in (1, 2):
                asked.append(handler.headers.get("Range"))
                handler.send_response(503)
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return "written"
            return whole(handler)
        self.script(12, file_answer=answer)
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["error"]), ("done", ""))
        self.assertEqual(asked, [None] + ["bytes=5000-"] * 3)
        self.assertEqual(files[self.MODEL], CONTENT)

    def test_model_033_a_refusal_ends_it_and_keeps_what_came(self):
        for status, said in ((401, "Civitai asks for an API key for this."), (403, "Civitai "), (404, "Civitai has no such thing.")):
            asked = []
            self.leftover(CONTENT[:7000])
            self.script(12, file_answer=self.refusing(asked, 9, status))
            jobs, files = self.alone([{"version": 12}])
            self.assertEqual((jobs[0]["state"], asked), ("failed", ["bytes=7000-"]), "not asked for again")
            self.assertTrue(jobs[0]["error"].startswith(said), jobs[0]["error"])
            self.assertEqual(files, {self.PART: CONTENT[:7000]})

    def test_a_locked_file_is_said_before_it_is_queued(self):
        """[MODEL-266] It waited its turn behind other downloads, and the key was asked for when that came. What came of a
        file that is refused midway stays, says what it needs, and goes on once the key is there."""
        self.script(12)
        locked = ("HEAD", "/api/download/models/12")
        Stand.script[locked] = (401, {}, b"")
        status, answer = self.ask("POST", "/civitai/download", {"version": 12})
        self.assertEqual((status, answer["error"]), (502, "Civitai asks for an API key for this."))
        self.assertEqual((answer["needs"]["site"], answer["needs"]["why"]), ("civitai", "key"))
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"], [])
        del Stand.script[locked]
        asked = []
        self.leftover(CONTENT[:7000])
        self.script(12, file_answer=self.refusing(asked, 9, 401))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], jobs[0]["needs"]["why"], files), ("failed", "key", {self.PART: CONTENT[:7000]}))
        asked = []
        self.script(12, file_answer=self.store(asked))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], asked, files[self.MODEL]), ("done", ["bytes=7000-"], CONTENT))

    def test_model_033_a_leftover_longer_than_the_file_starts_over_once(self):
        asked = []
        self.leftover(CONTENT + b"more")
        self.script(12, file_answer=self.store(asked))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], asked), ("done", ["bytes=%d-" % (len(CONTENT) + 4), None]))
        self.assertEqual(files[self.MODEL], CONTENT)

    def test_a_cancel_between_tries_leaves_nothing(self):
        asked = []
        self.script(12, file_answer=self.store(asked, cuts=[5000] * 9, ranges=False))
        jobs = self.ask("GET", "/civitai/downloads")[1]["jobs"]
        status, answer = self.ask("POST", "/civitai/download", {"version": 12})
        self.assertEqual(status, 200)
        end = time.time() + 60
        while len(asked) < 2:
            self.assertLess(time.time(), end)
            time.sleep(0.02)
        time.sleep(0.5)   # in the 3 s pause after the second break
        self.assertEqual(self.ask("POST", "/civitai/downloads/cancel", {"id": answer["id"]})[1], {"cancelled": True})
        cancelled = time.time()
        while self.ask("GET", "/civitai/downloads")[1]["jobs"][len(jobs)]["state"] == "running":
            self.assertLess(time.time(), cancelled + 2.5, "the pause is not waited out")
            time.sleep(0.02)
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"][len(jobs)]["state"], "cancelled")
        self.assertEqual(len(asked), 2, "no try after the cancel")
        self.assertEqual(self.files(), {})

    @unittest.skipUnless(os.name == "nt", "a lock holds up no writing elsewhere")
    def test_model_050_what_came_stays_when_the_rest_cannot_be_written(self):
        """[MODEL-050] A full disk threw away all that had come. A part of the file held by another program
        fails the writing as a full disk does."""
        import msvcrt
        import threading
        go, asked = threading.Event(), []
        self.addCleanup(go.set)

        def halves(handler):
            asked.append(handler.headers.get("Range"))
            handler.send_response(200)
            handler.send_header("Content-Length", str(len(CONTENT)))
            handler.end_headers()
            try:
                handler.wfile.write(CONTENT[:7000])
                handler.wfile.flush()
                go.wait(60)
                handler.wfile.write(CONTENT[7000:])
            except OSError:
                pass
            return "written"
        self.script(12, file_answer=halves)
        self.assertEqual(self.ask("POST", "/civitai/download", {"version": 12})[0], 200)
        job = lambda: self.ask("GET", "/civitai/downloads")[1]["jobs"][-1]  # noqa: E731
        end = time.time() + 60
        while job()["done"] < 7000:
            self.assertLess(time.time(), end)
            time.sleep(0.02)
        with open(os.path.join(self.root, self.PART), "r+b") as handle:
            handle.seek(7000)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, len(CONTENT))
            go.set()
            while job()["state"] == "running":
                self.assertLess(time.time(), end)
                time.sleep(0.02)
            handle.seek(7000)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, len(CONTENT))
        self.assertEqual(job()["state"], "failed")
        self.assertRegex(job()["error"], r"^The file could not be written: .+ The downloaded part is kept: try again to resume\.$")
        self.assertEqual(self.files(), {self.PART: CONTENT[:7000]})
        # One that cannot be read for a moment is not lost either.
        with open(os.path.join(self.root, self.PART), "r+b") as handle:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 100)
            jobs, _files = self.server_round([{"version": 12}])[1], None
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 100)
        self.assertEqual(jobs[0]["state"], "failed")
        self.assertIn("The downloaded part is kept", jobs[0]["error"])
        asked[:] = []
        self.script(12, file_answer=self.store(asked))
        jobs, files = self.alone([{"version": 12}])
        self.assertEqual((jobs[0]["state"], asked, files[self.MODEL]), ("done", ["bytes=7000-"], CONTENT))

    def test_model_051_no_room_is_said_before_the_first_byte(self):
        """[MODEL-051] A checkpoint larger than the free room was fetched until the disk was full."""
        self.script(12, files=[dict(self.version(12)["files"][0], sizeKB=10 ** 16 / 1024.0)])
        Stand.seen[:] = []
        status, answer = self.ask("POST", "/civitai/download", {"version": 12})
        self.assertEqual(status, 400, answer)
        self.assertRegex(answer["error"], r"^Not enough room on the disk of .+: 9313225\.8 GB needed, [0-9.]+ GB free\.$")
        self.assertFalse([one for one in Stand.seen if "/files/" in one[1] or "/download/" in one[1]])

    def test_model_056_a_part_of_another_version_of_the_same_name(self):
        """[MODEL-056] The rest of the new version was put after the old one's part: all of it was fetched,
        differed and was deleted."""
        other = CONTENT[::-1]
        asked = []
        one = dict(self.version(12)["files"][0], name="look.safetensors")
        self.script(12, file_answer=self.store(asked, cuts=[5000] * 9, ranges=False), files=[one])
        self.assertEqual(self.alone([{"version": 12}])[0][0]["state"], "failed")
        asked[:] = []
        self.script(13, file_answer=self.store(asked, whole=other), files=[dict(one, id=130, downloadUrl=self.place + "/api/download/models/13",
                                                                               hashes={"SHA256": __import__("hashlib").sha256(other).hexdigest()})])
        jobs, files = self.alone([{"version": 13}])
        self.assertEqual((jobs[0]["state"], jobs[0]["error"], asked), ("done", "", [None]))
        self.assertEqual(files["models/loras/look.safetensors"], other)

    # ------------------------------------------------------------ which file, and where it goes

    def of_a_checkpoint(self):
        """A checkpoint's version with what Civitai gives beside it, by its own names (a real answer of 2026-12-28)."""
        base = self.version(12)["files"][0]
        types = [("Model", "main.safetensors"), ("Pruned Model", "pruned.safetensors"), ("VAE", "its.vae.safetensors"), ("Text Encoder", "enc.safetensors"),
                 ("Diffusion Model", "unet.safetensors"), ("Enhancement LoRA", "fix.safetensors"), ("Config", "main.yaml"), ("Training Data", "set.zip"), ("Workflow", "flow.json")]
        files = [dict(base, id=n, type=kind, name=name, primary=n == 1) for n, (kind, name) in enumerate(types, 1)]
        self.script(12, files=files, model={"type": "Checkpoint", "name": "n"})
        return files

    def test_model_052_the_file_that_was_asked_for_comes_and_no_other(self):
        """[MODEL-052] A VAE, a pruned model or a config was answered with the main file, gigabytes of it."""
        self.of_a_checkpoint()
        place = lambda name: os.path.join(self.root, "models", name)  # noqa: E731
        for name in ("checkpoints", "vae", "text_encoders", "diffusion_models"):
            os.makedirs(place(name))
        self.folders["checkpoints"].append(place("checkpoints"))
        self.works.host.part_folders = lambda: {name: [place(name)] for name in ("vae", "text_encoders", "diffusion_models")}
        saved = os.path.join(self.root, "Saved")
        port = self.serve({"NYXD_DOWNLOADS": saved})
        want = {1: "checkpoints", 2: "checkpoints", 3: "vae", 4: "text_encoders", 5: "diffusion_models", 6: "loras", 7: "other", 8: "other", 9: "other"}
        names = {1: "main.safetensors", 2: "pruned.safetensors", 3: "its.vae.safetensors", 4: "enc.safetensors", 5: "unet.safetensors", 6: "fix.safetensors", 7: "main.yaml", 8: "set.zip", 9: "flow.json"}
        for number, kind in want.items():
            _answers, jobs = self.server_round([{"version": 12, "file": number}], port=port)
            self.assertEqual((jobs[0]["state"], jobs[0]["error"], jobs[0]["file"], jobs[0]["kind"]), ("done", "", names[number], kind))
            self.assertTrue(os.path.isfile(os.path.join(saved if kind == "other" else place(kind), names[number])), names[number])
        # One that is not there is said so; with no file named (Updates send 0) it is the main one.
        status, answer = self.ask("POST", "/civitai/download", {"version": 12, "file": 99}, port=port)
        self.assertEqual((status, answer), (400, {"error": "Civitai no longer has this file under that version."}))
        for body in ({"version": 12}, {"version": 12, "file": 0}):
            self.assertEqual(self.ask("POST", "/civitai/download", body, port=port), (400, {"error": "The folder has main.safetensors already; NyxDiffusion does not write over a file."}))

    def test_model_054_a_folder_with_a_dot_keeps_its_name(self):
        """[MODEL-054] What stood after the last dot was cut to 12 signs, and a second folder made."""
        os.makedirs(os.path.join(self.loras, "Illustrious v0.1 characters"))
        self.script(12)
        jobs, files = self.alone([{"version": 12, "folder": "Illustrious v0.1 characters"}])
        self.assertEqual(jobs[0]["state"], "done")
        self.assertIn("models/loras/Illustrious v0.1 characters/Watercolor Look v12.safetensors", files)
        self.assertEqual(os.listdir(self.loras), ["Illustrious v0.1 characters"])

    # ------------------------------------------------------------ the old one, and the bin

    def test_model_053_the_old_one_is_not_deleted_where_there_is_no_bin(self):
        """[MODEL-053] On Linux the old model was deleted for good, promised to the bin. It stays, and that is said."""
        port = self.serve({"NYXD_NO_BIN": "1"})
        self.named("Newer.safetensors")
        job = self.replaced(self.here("Look.safetensors"), port=port)
        self.assertEqual((job["state"], job["error"]), ("done", ""))
        self.assertEqual(job.get("stayed"), os.path.join(self.loras, "Look.safetensors"))
        self.assertEqual((self.side("Look"), self.side("Newer")), (("old", b"old picture"), ("look style, soft", PNG)))
        # Of the same name: it steps aside, with its words and picture.
        self.clear({})
        old = self.here("Look.safetensors")
        self.named("Look.safetensors")
        job = self.replaced(old, port=port)
        self.assertEqual((job["state"], job["error"], job.get("stayed")), ("done", "", os.path.join(self.loras, "Look (old).safetensors")))
        self.assertEqual((self.side("Look (old)"), self.side("Look")), (("old", b"old picture"), ("look style, soft", PNG)))
        with open(os.path.join(self.loras, "Look (old).safetensors"), "rb") as handle:
            self.assertEqual(handle.read(), b"old")
        # And a second one beside that.
        self.named("Look.safetensors", 13)
        self.assertEqual(self.replaced(old, 13, port=port)["stayed"], os.path.join(self.loras, "Look (old 2).safetensors"))
        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = ok([])
        self.assertEqual([self.ask("POST", "/civitai/installed", {"kind": "embeddings"}, port=one)[1]["bin"] for one in (port, self.port)], [False, True])

    def test_model_053_the_words_of_another_model_of_that_name_stay(self):
        """[MODEL-053] `Look.ckpt` beside `Look.safetensors` has the same sidecar and preview: they went with the first."""
        old = self.here("Look.safetensors")
        with open(os.path.join(self.loras, "Look.ckpt"), "wb") as handle:
            handle.write(b"another")
        self.named("Newer.safetensors")
        self.assertEqual(self.replaced(old)["state"], "done")
        self.assertEqual(sorted(os.listdir(self.loras)), ["Look.ckpt", "Look.json", "Look.preview.png", "Newer.json", "Newer.preview.png", "Newer.safetensors"])

    def test_a_folder_that_cannot_be_written(self):
        self.script(12)
        with open(os.path.join(self.loras, "blocker"), "w") as handle:
            handle.write("a file where a folder would go")
        _answers, jobs, _files = self.both([{"version": 12, "folder": "blocker"}])
        self.assertTrue(jobs[0]["error"].startswith("The file could not be written: "), jobs[0]["error"])

    # ------------------------------------------------------------ cancelling

    def test_cancelling(self):
        # Larger than the engine's 1 MB reads, which it does not stop in the middle of.
        big = CONTENT * 40
        # Two slow ones: the third waits on either side (the engine runs one, the server two).
        for number in (12, 14):
            self.script(number, file_answer=self.slow(pieces=40, content=big), files=[dict(self.version(number)["files"][0], hashes={})])
        self.script(13)

        def during(cancel, listed):
            jobs = listed()
            self.assertEqual(listed()[2]["state"], "waiting")
            self.assertEqual(cancel(jobs[2]["id"]), {"cancelled": True})       # waiting
            self.assertEqual(cancel(jobs[2]["id"]), {"cancelled": False})      # already
            end = time.time() + 60
            while not (listed()[0]["state"] == "running" and listed()[0]["done"] > 0):
                self.assertLess(time.time(), end)
                time.sleep(0.01)
            self.assertEqual(cancel(jobs[0]["id"]), {"cancelled": True})       # running
            self.assertEqual(cancel(jobs[1]["id"]), {"cancelled": True})       # running or waiting
            self.assertEqual(cancel("nothing"), {"cancelled": False})
            self.assertEqual(cancel(""), {"cancelled": False})

        # Each side on its own: the second job runs on the server and waits in the engine, so
        # what they ask of Civitai differs; what is left is the same.
        bodies = [{"version": 12}, {"version": 14}, {"version": 13}]
        for side in (self.engine_round, self.server_round):
            Stand.seen[:] = []
            _answers, jobs = side(bodies, during)
            self.assertEqual([job["state"] for job in jobs], ["cancelled", "cancelled", "cancelled"], side.__name__)
            self.assertEqual(self.files(), {}, side.__name__)
            self.assertNotIn("/files/model13.bin", [path for _method, path, *_rest in self.requests()], "a cancelled waiting job was fetched")
        self.assertEqual(self.ask("POST", "/civitai/downloads/cancel", "odd"), (200, {"cancelled": False}))

    # ------------------------------------------------------------ two at a time (the server only)

    def test_the_server_runs_two_at_a_time(self):
        """Two run at once and the rest wait their turn, in the order asked; a small file is not
        held behind a large one. The engine ran one at a time, so this is the server's alone."""
        big = CONTENT * 40
        for number in (21, 22, 23):
            self.script(number, file_answer=self.slow(pieces=20, content=big), files=[dict(self.version(number)["files"][0], hashes={})])
        self.script(24)
        listed = lambda: self.ask("GET", "/civitai/downloads")[1]["jobs"][start:]  # noqa: E731
        start = len(self.ask("GET", "/civitai/downloads")[1]["jobs"])
        for number in (21, 22, 23):
            self.assertEqual(self.ask("POST", "/civitai/download", {"version": number})[0], 200)
        seen = set()
        most = 0
        end = time.time() + 60
        while any(job["state"] in ("waiting", "running") for job in listed()):
            states = [job["state"] for job in listed()]
            running = states.count("running")
            most = max(most, running)
            seen.add(tuple(states))
            if states[:2] == ["running", "running"]:
                self.assertEqual(states[2], "waiting", "a third started while two ran")
            self.assertLess(time.time(), end)
            time.sleep(0.01)
        self.assertEqual(most, 2)
        self.assertIn(("running", "running", "waiting"), seen)
        self.assertEqual([job["state"] for job in listed()], ["done"] * 3)

        # A small file asked after a large one ends while the large one still runs.
        self.script(25, file_answer=self.slow(pieces=40, content=big), files=[dict(self.version(25)["files"][0], hashes={})])
        start = len(self.ask("GET", "/civitai/downloads")[1]["jobs"])
        self.assertEqual(self.ask("POST", "/civitai/download", {"version": 25})[0], 200)
        self.assertEqual(self.ask("POST", "/civitai/download", {"version": 24})[0], 200)
        end = time.time() + 60
        while listed()[1]["state"] != "done":
            self.assertNotIn(listed()[1]["state"], ("failed", "cancelled"))
            self.assertLess(time.time(), end)
            time.sleep(0.01)
        self.assertEqual(listed()[0]["state"], "running")
        while listed()[0]["state"] == "running":
            self.assertLess(time.time(), end)
            time.sleep(0.02)
        self.assertEqual(listed()[0]["state"], "done")

    # ------------------------------------------------------------ the engine

    def test_without_an_engine_no_download_starts_but_the_list_stays(self):
        self.engine.down = True
        port = self.serve({})
        self.script(12)
        Stand.seen[:] = []
        self.assertIn(self.ask("POST", "/civitai/download", {"version": 12}, port=port)[0], (502, 503))
        self.assertEqual(self.requests(), [])
        self.assertEqual(self.ask("GET", "/civitai/downloads", port=port), (200, {"jobs": [], "wanted": []}))


if __name__ == "__main__":
    unittest.main()
