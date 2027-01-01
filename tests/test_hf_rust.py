"""Hugging Face Hub as a second source of models (app/server/src/hf.rs), against a stand-in Hub:
GET/POST /hf/key, GET /hf/search, GET /hf/model and POST /hf/download, whose files go through
the download line Civitai's go through (GET /civitai/downloads).

Held: what is asked of the Hub and what is not (nothing for a request refused on its face),
the token only on the Hub's own host and never on the file store it redirects to, pages by the
Link header, the model files of a listing and where each likely goes, gated repositories, files
checked by sha256 or by size, split files, refusals, a break gone on from, and the folders of
the parts of a model (diffusion models, text encoders, VAEs) from the host's facts.
"""
import hashlib
import json
import os
import shutil
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import CivitaiRig, Stand, mirror, ok  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

CONTENT = bytes(range(256)) * 400
SHA = hashlib.sha256(CONTENT).hexdigest()
SMALL = b'{"tiny": true}' * 10
REV = "0123456789abcdef0123456789abcdef01234567"
TOKEN = "hf_" + "a1B2" * 9
GATED = "This model needs access: request it on its Hugging Face page, then give NyxDiffusion your token."


def listing(**more):
    made = {"id": "maker/look", "sha": REV, "gated": False, "pipeline_tag": "text-to-image", "downloads": 9, "likes": 2,
            "tags": ["diffusers", "lora", "region:us", "license:openrail"], "cardData": {"license": "creativeml-openrail-m"},
            "siblings": [{"rfilename": "README.md", "size": 10},
                         {"rfilename": "look.safetensors", "size": len(CONTENT), "lfs": {"sha256": SHA.upper(), "size": len(CONTENT)}},
                         {"rfilename": "vae/diffusion_pytorch_model.safetensors", "size": len(SMALL)},
                         {"rfilename": "model-00001-of-00002.safetensors", "size": 5, "lfs": {"sha256": "ab" * 32}},
                         {"rfilename": "../evil.safetensors", "size": 5},
                         {"rfilename": 7}]}
    made.update(more)
    return made


class HubTest(CivitaiRig):
    def setUp(self):
        self.old = {name: os.environ.pop(name, None) for name in ("NYXD_HF", "HF_TOKEN")}
        os.environ["NYXD_HF"] = "http://127.0.0.1:%d" % self.stand.server_address[1]
        self.parts = None
        CivitaiRig.setUp(self)
        self.parts = os.path.join(self.root, "models", "diffusion_models")
        os.makedirs(self.parts)
        self.works.host.part_folders = lambda: {"diffusion_models": [self.parts], "text_encoders": [], "vae": []}

    def tearDown(self):
        CivitaiRig.tearDown(self)
        for name, value in self.old.items():
            os.environ.pop(name, None)
            if value is not None:
                os.environ[name] = value

    def script(self, info=None, file_answer=None, small_answer=None):
        Stand.script[("GET", "/api/models/maker/look")] = ok(info or listing())
        Stand.script[("GET", "/maker/look/resolve/%s/look.safetensors" % REV)] = (302, {"Location": "/cdn/look"}, b"")
        Stand.script[("GET", "/cdn/look")] = file_answer or (200, {}, CONTENT)
        Stand.script[("GET", "/maker/look/resolve/%s/vae/diffusion_pytorch_model.safetensors" % REV)] = small_answer or (200, {}, SMALL)

    def asked(self):
        return [(method, path, auth) for method, path, auth, _body, _accept in Stand.seen]

    def finished(self, answer):
        status, job = answer
        self.assertEqual(status, 200, job)
        end = time.time() + 60
        while True:
            jobs = [one for one in self.ask("GET", "/civitai/downloads")[1]["jobs"] if one["id"] == job["id"]]
            if jobs[0]["state"] not in ("waiting", "running"):
                return jobs[0]
            self.assertLess(time.time(), end, "the download did not end")
            time.sleep(0.02)

    def on_disk(self, folder):
        found = {}
        for here, _folders, names in os.walk(folder):
            for name in names:
                with open(os.path.join(here, name), "rb") as handle:
                    found[os.path.relpath(os.path.join(here, name), folder).replace("\\", "/")] = handle.read()
        return found

    def test_a_file_goes_where_its_header_says(self):
        """[MODEL-074] A model in parts taken for a checkpoint goes to the folder it is read from, one that does
        not run is named, and nothing is written over; what says nothing stays where it was asked to go."""
        def made(*tensors):
            header = json.dumps(dict((one, {"dtype": "F16", "shape": [1], "data_offsets": [0, 0]}) for one in tensors)).encode()
            return len(header).to_bytes(8, "little") + header
        whole = os.path.join(self.root, "models", "whole")
        os.makedirs(whole)
        folders = self.works.host.model_folders
        self.works.host.model_folders = lambda: dict(folders(), checkpoints=[whole])
        anima, mochi = made("llm_adapter.blocks.0.cross_attn.q_proj.weight"), made("t5_yproj.weight", "blocks.0.attn.qkv_x.weight")
        files = {"first.safetensors": anima, "second.safetensors": mochi, "third.safetensors": made("nobody.knows"), "there.safetensors": anima}
        Stand.script[("GET", "/api/models/maker/look")] = ok(listing(siblings=[{"rfilename": name, "size": len(data)} for name, data in files.items()]))
        for name, data in files.items():
            Stand.script[("GET", "/maker/look/resolve/%s/%s" % (REV, name))] = (200, {}, data)
        with open(os.path.join(self.parts, "there.safetensors"), "wb") as handle:
            handle.write(b"mine")

        def take(name):
            job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": name, "kind": "checkpoints"}))
            self.assertEqual(job["state"], "done", job)
            return job["kind"], job.get("takenFor"), job.get("unfit"), os.path.relpath(job["path"], os.path.join(self.root, "models")).replace("\\", "/")
        self.assertEqual(take("first.safetensors"), ("diffusion_models", "checkpoints", None, "diffusion_models/first.safetensors"))
        self.assertEqual(take("second.safetensors"), ("diffusion_models", "checkpoints", "Mochi", "diffusion_models/second.safetensors"))
        self.assertEqual(take("third.safetensors"), ("checkpoints", None, None, "whole/third.safetensors"))
        self.assertEqual(take("there.safetensors"), ("checkpoints", None, None, "whole/there.safetensors"))
        self.assertEqual(self.on_disk(self.parts), {"first.safetensors": anima, "second.safetensors": mochi, "there.safetensors": b"mine"})
        self.assertEqual(sorted(self.on_disk(whole)), ["there.safetensors", "third.safetensors"])

    def test_a_download_never_goes_into_a_folder_of_another_program(self):
        """[MODEL-104] The main folder had no folder for that kind of model: the file went into the ComfyUI that was added."""
        self.script()
        main, theirs = os.path.join(self.root, "models"), os.path.join(self.root, "ComfyUI", "models")
        os.makedirs(os.path.join(theirs, "text_encoders"))
        os.makedirs(os.path.join(theirs, "unet"))
        os.rmdir(self.parts)
        # As the engine names them: its own first, there or not, then the added ones.
        parts = {"diffusion_models": [os.path.join(main, "unet"), self.parts, os.path.join(theirs, "unet")],
                 "text_encoders": [os.path.join(main, "text_encoders"), os.path.join(theirs, "text_encoders")], "vae": [os.path.join(theirs, "vae")]}
        self.folders["checkpoints"] = [os.path.join(main, "checkpoints")]
        self.works.host.part_folders = lambda: parts
        added = {theirs: dict((kind, [listed[-1]]) for kind, listed in parts.items())}
        with open(os.path.join(self.server_folder, "model-folders.json"), "w", encoding="utf-8") as handle:
            json.dump(added, handle)
        for kind in ("text_encoders", "diffusion_models"):
            job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": kind}))
            self.assertEqual((job["state"], job["folder"]), ("done", os.path.join(main, kind)), job)
        self.assertEqual((self.on_disk(theirs), sorted(os.listdir(main))), ({}, ["diffusion_models", "loras", "text_encoders"]))
        # The one that is there already is taken, whatever its name.
        shutil.rmtree(self.parts)
        os.makedirs(os.path.join(main, "unet"))
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "diffusion_models"}))
        self.assertEqual(job["folder"], os.path.join(main, "unet"))
        self.assertEqual(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "vae"}),
                         (400, {"error": "The engine has no folder for vae."}), "only another program has one")
        # The added one made the main folder since: it is no other program's any more.
        self.folders["checkpoints"] = [os.path.join(theirs, "checkpoints")]
        self.port = self.serve({})
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "text_encoders"}))
        self.assertEqual(job["folder"], os.path.join(theirs, "text_encoders"))

    # ------------------------------------------------------------ the token

    def test_the_token_is_kept_shown_by_its_end_and_taken_away(self):
        self.assertEqual(self.ask("GET", "/hf/key"), (200, {"set": False, "from": "", "end": ""}))
        for wrong in ["abc", "hf_short", "hf_" + "a" * 7, "xx_" + "a" * 20, "hf_" + "a b" * 5, "hf_" + "a" * 201]:
            self.assertEqual(self.ask("POST", "/hf/key", {"key": wrong}),
                             (400, {"error": "That does not look like a Hugging Face token: it starts with hf_."}), wrong)
        status, kept = self.ask("POST", "/hf/key", {"key": "  %s  " % TOKEN})
        plain = kept.pop("plain", False)
        self.assertEqual((status, kept), (200, {"set": True, "from": "file", "end": TOKEN[-4:]}))
        with open(os.path.join(self.server_folder, "hf-token.json"), encoding="utf-8") as handle:
            text = handle.read()
        # [SAFE-039] Closed by the system; as plain text only where it has no store, and that is said.
        self.assertEqual(TOKEN in text, plain, text)
        self.assertFalse(plain and os.name == "nt", text)
        self.assertEqual(self.ask("POST", "/hf/key", {"key": ""}), (200, {"set": False, "from": "", "end": ""}))
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "hf-token.json")))
        self.assertEqual(self.ask("POST", "/hf/key", {}), (200, {"set": False, "from": "", "end": ""}), "nothing to take away")
        port = self.serve({"HF_TOKEN": TOKEN})
        self.assertEqual(self.ask("GET", "/hf/key", port=port), (200, {"set": True, "from": "environment", "end": TOKEN[-4:]}))
        self.assertEqual([path for _method, path, *_rest in Stand.seen], ["/api/whoami-v2"], "only whose the token is, and only of one of the right form")

    def test_a_token_of_an_older_version_is_taken_over_at_the_start(self):
        """[SAFE-039] And one that cannot be read here is named to the page, the environment's works past it."""
        path = os.path.join(self.server_folder, "hf-token.json")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write('{"key": "%s"}' % TOKEN)
        port = self.serve({})
        self.assertEqual(self.ask("GET", "/hf/key", port=port)[1]["end"], TOKEN[-4:])
        if os.name == "nt":
            until = time.time() + 60
            while time.time() < until and TOKEN in open(path, encoding="utf-8").read():
                time.sleep(0.05)
            self.assertNotIn(TOKEN, open(path, encoding="utf-8").read())
            self.assertEqual(self.ask("GET", "/hf/key", port=port), (200, {"set": True, "from": "file", "end": TOKEN[-4:]}))
        self.assertEqual(self.ask("GET", "/keys/lost", port=port), (200, {"lost": []}))
        # [SAFE-041] Sealed for somebody else.
        with open(path, "w", encoding="utf-8") as handle:
            handle.write('{"sealed": "AQAAANCMnd8BFdERjHoAwE/Cl+sBAAAA"}')
        self.assertEqual(self.ask("GET", "/hf/key", port=port), (200, {"set": False, "from": "", "end": "", "lost": True}))
        self.assertEqual(self.ask("GET", "/keys/lost", port=port), (200, {"lost": ["huggingface"]}))
        told = self.serve({"HF_TOKEN": TOKEN})
        self.assertEqual(self.ask("GET", "/hf/key", port=told), (200, {"set": True, "from": "environment", "end": TOKEN[-4:], "lost": True}))
        self.assertEqual(self.ask("GET", "/keys/lost", port=told), (200, {"lost": []}))
        self.assertEqual(self.ask("POST", "/hf/key", {"key": ""}, port=port), (200, {"set": False, "from": "", "end": ""}))

    def test_a_token_the_hub_refuses_is_not_kept(self):
        """[MODEL-022] As a Civitai key."""
        other = "hf_" + "z9Y8" * 9
        Stand.script[("GET", "/api/whoami-v2")] = lambda handler: ok({"name": "maker"}) if handler.headers.get("Authorization") == "Bearer " + TOKEN else (401, {}, b"")
        self.assertEqual(self.ask("POST", "/hf/key", {"key": other}), (400, {"error": "Hugging Face did not accept this token. Copy all of it, or make a new one."}))
        self.assertEqual(self.ask("GET", "/hf/account"), (200, {"known": False, "name": ""}))
        self.assertEqual(self.ask("POST", "/hf/key", {"key": TOKEN})[0], 200)
        self.assertEqual(self.ask("GET", "/hf/account"), (200, {"known": True, "name": "maker"}))

    def test_the_filters_of_the_hub(self):
        """[MODEL-022] Its own purposes, libraries and licences; a tag that would change the query is refused."""
        Stand.script[("GET", "/api/models-tags-by-type")] = ok({"pipeline_tag": [{"id": "text-to-image", "label": "Text-to-Image", "subType": "cv"}, {"id": "a&b"}, 5],
                                                               "library": [{"id": "diffusers", "label": "Diffusers"}], "license": [{"id": "license:mit", "label": "mit"}]})
        self.assertEqual(self.ask("GET", "/hf/filters"), (200, {"purposes": [{"id": "text-to-image", "label": "Text-to-Image", "group": "cv"}],
                                                                "libraries": [{"id": "diffusers", "label": "Diffusers", "group": ""}],
                                                                "licenses": [{"id": "license:mit", "label": "mit", "group": ""}]}))
        Stand.script[("GET", "/api/models")] = ok([])
        Stand.seen[:] = []
        self.assertEqual(self.ask("GET", "/hf/search?purpose=depth-estimation&tags=license:mit,base_model:a/b")[0], 200)
        self.assertIn("pipeline_tag=depth-estimation", Stand.seen[0][1])
        self.assertIn("filter=license%3Amit&filter=base_model%3Aa%2Fb", Stand.seen[0][1])
        for wrong in ("tags=a%26b", "tags=a,b,c,d,e,f", "purpose=a%26b"):
            self.assertEqual(self.ask("GET", "/hf/search?" + wrong)[0], 400, wrong)

    def test_a_tile_shows_an_example_and_what_it_is_for(self):
        """[MODEL-023] The first picture of the repository's page, from the web only."""
        def one(name, **more):
            return dict({"id": "m/" + name}, **more)
        Stand.script[("GET", "/api/models")] = ok([
            one("a", widgetData=[{"text": "x"}, {"output": {"url": "https://cdn.huggingface.co/x.mp4"}}, {"output": {"url": "https://cdn.huggingface.co/a.PNG?x=1"}}],
                baseModels={"relation": "adapter", "models": [{"id": "black/FLUX"}]}),
            one("b", widgetData=[{"output": {"url": "images/b.jpg"}}], tags=["not-for-all-audiences"]),
            one("c", cardData={"thumbnail": "http://plain/c.png"}), one("d", cardData={"thumbnail": "https://image.civitai.com/d.webp"}, widgetData="x")])
        made = self.ask("GET", "/hf/search?purpose=text-to-image")[1]["models"]
        self.assertEqual([(item["picture"], item["adult"], item["baseModel"]) for item in made],
                         [("https://cdn.huggingface.co/a.PNG?x=1", False, "black/FLUX"), ("https://huggingface.co/m/b/resolve/main/images/b.jpg", True, ""),
                          ("", False, ""), ("https://image.civitai.com/d.webp", False, "")])

    def test_a_picture_on_another_site_is_a_link(self):
        """[PRIVACY-004] A card's picture was loaded by itself from whatever site the card named."""
        def one(name, *urls, **more):
            return dict({"id": "m/" + name, "widgetData": [{"output": {"url": url}} for url in urls]}, **more)
        other = "https://pictures.example/a.png"
        cards = [one("a", other), one("b", other, "b.jpg"), one("c", cardData={"thumbnail": other}), one("d", "https://huggingface.co.example/a.png"),
                 one("e", "https://huggingface.co@pictures.example/a.png"), one("f", "![a](%s)" % other, '<img src="%s">' % other, '<video poster="%s">' % other),
                 one("g", "//pictures.example/a.png"), one("h", "https://cdn-uploads.huggingface.co/production/a.png")]
        Stand.script[("GET", "/api/models")] = ok(cards)
        own = "https://huggingface.co/m/%s/resolve/main/%s"
        made = dict((item["id"][2:], item["picture"]) for item in self.ask("GET", "/hf/search")[1]["models"])
        self.assertNotIn("://pictures.example", made.pop("f"), "markdown and HTML are no address")
        self.assertEqual(made, {"a": "", "b": own % ("b", "b.jpg"), "c": "", "d": "", "e": "", "g": own % ("g", "pictures.example/a.png"),
                                "h": "https://cdn-uploads.huggingface.co/production/a.png"})
        for card, elsewhere in ((cards[0], other), (cards[1], other), (cards[2], other), (cards[7], "")):
            self.script(listing(**{"widgetData": card["widgetData"], "cardData": card.get("cardData", {})}))
            self.assertEqual(self.ask("GET", "/hf/model?id=maker/look")[1]["elsewhere"], elsewhere, card["id"])

    def test_a_controlnet_goes_to_its_own_folder(self):
        """[MODEL-022] The folder of a tool's models is made when it is not there yet."""
        folder = os.path.join(self.root, "kits", "controlnet")
        self.works.host.kit_folders = lambda: {"controlnet": [folder]}
        self.script(listing(tags=["controlnet"]))
        self.assertEqual(self.ask("GET", "/hf/model?id=maker/look")[1]["files"][0]["kind"], "controlnet")
        port = self.serve({})
        status, job = self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "controlnet"}, port=port)
        self.assertEqual((status, job["folder"]), (200, folder), job)

    def test_a_file_that_is_here_is_said_so(self):
        """[MODEL-023] A file in the folder it would go to, of the size the Hub lists."""
        self.script(listing(tags=[], siblings=[{"rfilename": "unet/a.safetensors", "size": 4}, {"rfilename": "unet/b.safetensors", "size": 4}, {"rfilename": "unet/c.safetensors", "size": 4}]))
        for name, data in (("a", b"1234"), ("b", b"12")):
            with open(os.path.join(self.parts, name + ".safetensors"), "wb") as handle:
                handle.write(data)
        made = self.ask("GET", "/hf/model?id=maker/look")[1]
        self.assertEqual([bool(file["here"]) for file in made["files"]], [True, False, False], made["files"])
        self.assertEqual((made["memory"], made["picture"]), (0, ""))
        # A picture among its files, where the page has no example; not a logo, nor one of many megabytes.
        self.script(listing(siblings=[{"rfilename": name, "size": size} for name, size in (("logo.png", 50000), ("big.png", 9000000), ("a/one two.jpg", 50000), ("x.png", 50000))]))
        self.assertEqual(self.ask("GET", "/hf/model?id=maker/look")[1]["picture"], "https://huggingface.co/maker/look/resolve/main/a/one%20two.jpg")

    def test_the_token_never_goes_to_another_address(self):
        """[MODEL-034] Another address set in place of the Hub's gets every question, and no token:
        not the kept one, not the environment's, not one just typed."""
        self.script()
        Stand.script[("GET", "/api/models")] = ok([])
        Stand.script[("GET", "/api/models-tags-by-type")] = ok({})
        Stand.script[("GET", "/api/whoami-v2")] = (401, {}, b"")
        there = {"NYXD_HF": "http://" + mirror(self)}
        not_checked = (502, {"error": "The token was not checked: it goes only to Hugging Face, and another address is set."})
        port = self.serve(there)
        self.assertEqual(self.ask("POST", "/hf/key", {"key": TOKEN}, port=port)[0], 200, "a good token is not refused for it")
        for port in (port, self.serve(dict(there, HF_TOKEN=TOKEN))):
            for path in ("/hf/search?q=look", "/hf/filters", "/hf/model?id=maker/look"):
                self.assertEqual(self.ask("GET", path, port=port)[0], 200, path)
            self.assertEqual(self.ask("GET", "/hf/account", port=port), not_checked)
            status, job = self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}, port=port)
            self.assertEqual(status, 200, job)
            end = time.time() + 60
            while self.ask("GET", "/civitai/downloads", port=port)[1]["jobs"][0]["state"] in ("waiting", "running"):
                self.assertLess(time.time(), end, "the download did not end")
                time.sleep(0.02)
            self.assertEqual(self.on_disk(self.loras), {"look.safetensors": CONTENT})
            os.remove(os.path.join(self.loras, "look.safetensors"))
            os.remove(os.path.join(self.server_folder, "hf-token.json")) if os.path.exists(os.path.join(self.server_folder, "hf-token.json")) else None
        self.assertGreater(len(Stand.seen), 10)
        self.assertEqual([one for one in self.asked() if one[2]], [])

    def test_a_gated_model_is_not_asked_of_another_address(self):
        """[MODEL-034] It would be refused there for want of the token: said before it starts."""
        self.script(info=listing(gated="manual"))
        port = self.serve({"NYXD_HF": "http://" + mirror(self), "HF_TOKEN": TOKEN})
        self.assertEqual(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}, port=port),
                         (400, {"error": "This model needs your token, and the token goes only to Hugging Face. It cannot be fetched from another address."}))
        self.assertFalse(any("/resolve/" in path for _method, path, _auth in self.asked()))

    # ------------------------------------------------------------ search

    def test_a_search_asks_with_its_filters_and_reads_the_page(self):
        items = [{"id": "maker/look", "downloads": 9, "likes": 2, "pipeline_tag": "text-to-image", "gated": "manual",
                  "tags": ["lora", "region:us", "endpoints_compatible"] + ["t%d" % n for n in range(20)], "lastModified": "2026-12-01"},
                 {"id": "bad id/x"}, {"id": 5}, "text", {"id": "plain", "downloads": "many"}]
        link = '<http://hub/api/models?sort=likes&cursor=eyJ0Ijo%3D>; rel="next"'
        Stand.script[("GET", "/api/models")] = (200, {"Content-Type": "application/json", "Link": link}, items)
        status, answer = self.ask("GET", "/hf/search?q=flux%20dev%26x%3D1&purpose=text-to-image&type=lora&sort=likes")
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["next"], "eyJ0Ijo%3D")
        self.assertEqual(answer["models"][0], {"id": "maker/look", "downloads": 9, "likes": 2, "pipeline": "text-to-image",
                                               "tags": ["lora"] + ["t%d" % n for n in range(9)], "gated": True, "updated": "2026-12-01", "picture": "", "adult": False, "baseModel": ""})
        self.assertEqual(answer["models"][1], {"id": "plain", "downloads": 0, "likes": 0, "pipeline": "", "tags": [], "gated": False, "updated": "",
                                               "picture": "", "adult": False, "baseModel": ""})
        self.assertEqual(len(answer["models"]), 2, "the ones without a usable id are left out")
        path = Stand.seen[0][1]
        self.assertIn("search=flux%20dev%26x%3D1", path, "the words cannot add to the query")
        for part in ["sort=likes", "direction=-1", "limit=30", "filter=lora", "expand%5B%5D=gated"]:
            self.assertIn(part, path)
        self.assertIsNone(Stand.seen[0][2], "no token, no Authorization")
        Stand.seen[:] = []
        Stand.script[("GET", "/api/models")] = ok([])
        self.assertEqual(self.ask("GET", "/hf/search?cursor=eyJ0Ijo%253D&purpose=text-to-image&format=gguf"), (200, {"models": [], "next": None}))
        self.assertIn("cursor=eyJ0Ijo%3D", Stand.seen[0][1])
        self.assertIn("filter=gguf", Stand.seen[0][1])
        self.assertIn("sort=downloads", Stand.seen[0][1], "the default order")
        Stand.seen[:] = []
        self.ask("GET", "/hf/search?all=1")
        self.assertEqual(len(Stand.seen), 1, "all of the Hub is one question")
        self.assertNotIn("pipeline_tag", Stand.seen[0][1].replace("expand%5B%5D=pipeline_tag", ""))

    def test_without_a_purpose_only_what_runs_here_is_asked_for_in_parts(self):
        link = '<http://hub/api/models?cursor=abc>; rel="next"'
        item = {"id": "maker/look", "downloads": 9, "pipeline_tag": "text-to-image"}
        Stand.script[("GET", "/api/models")] = (200, {"Content-Type": "application/json", "Link": link},
                                                [{"id": "small/one", "downloads": 3}, item, {"id": "big/one", "downloads": 70}])
        status, answer = self.ask("GET", "/hf/search?q=look&type=lora")
        self.assertEqual(status, 200, answer)
        self.assertEqual([one["id"] for one in answer["models"]], ["big/one", "maker/look", "small/one"], "each once, in the order asked for")
        paths = [path for _method, path, *_rest in Stand.seen]
        self.assertEqual(len(paths), 7)
        purposes = ["text-to-image", "image-to-image", "text-to-video", "image-to-video", "text-to-audio", "image-to-3d"]
        for part in ["&pipeline_tag=%s&" % one for one in purposes] + ["&filter=diffusion-single-file&"]:
            self.assertEqual(len([path for path in paths if part in path]), 1, part)
        for path in paths:
            self.assertIn("search=look", path)
            self.assertIn("&filter=lora&", path)
            self.assertIn("limit=10", path)
        self.assertEqual(answer["next"], ",".join(["abc"] * 7))
        # Parts that have ended are left alone; the last page has no next.
        Stand.seen[:] = []
        Stand.script[("GET", "/api/models")] = ok([])
        self.assertEqual(self.ask("GET", "/hf/search?cursor=,,abc,,,,def"), (200, {"models": [], "next": None}))
        self.assertEqual(sorted("cursor=abc" in path for _m, path, *_r in Stand.seen), [False, True])
        self.assertTrue(any("text-to-video" in path and "cursor=abc" in path for _m, path, *_r in Stand.seen))

    def test_a_search_refused_on_its_face_asks_nothing(self):
        for query, why in [("purpose=a:b", "That search filter is not available."), ("type=nsfw", "That search filter is not available."),
                           ("format=nsfw", "That search filter is not available."), ("cursor=a,b", "That page cannot be asked for."), ("sort=random", "That sort order is not available."),
                           ("purpose=text-to-image&cursor=a%26b%3Dc", "That page cannot be asked for."), ("purpose=text-to-image&cursor=" + "a" * 1001, "That page cannot be asked for.")]:
            self.assertEqual(self.ask("GET", "/hf/search?" + query), (400, {"error": why}), query)
        self.assertEqual(Stand.seen, [])

    def test_what_the_hub_answers_wrongly_is_said_plainly(self):
        for answer, want in [(ok({"not": "a list"}), (502, {"error": "Hugging Face's answer could not be read."})),
                             ((200, {}, b"<html>"), (502, {"error": "Hugging Face's answer could not be read."})),
                             ((429, {}, b""), (502, {"error": "Hugging Face is limiting requests. Try again in a minute."})),
                             ((500, {}, b""), (502, {"error": "Hugging Face answered 500."}))]:
            Stand.script[("GET", "/api/models")] = answer
            self.assertEqual(self.ask("GET", "/hf/search"), want, answer)
        port = self.serve({"NYXD_HF": "http://127.0.0.1:1"})
        status, answer = self.ask("GET", "/hf/search", port=port)
        self.assertEqual(status, 502)
        self.assertTrue(answer["error"].startswith("Hugging Face cannot be reached: "), answer)

    # ------------------------------------------------------------ a model

    def test_a_models_files_and_where_each_goes(self):
        self.script()
        status, answer = self.ask("GET", "/hf/model?id=maker/look")
        self.assertEqual(status, 200, answer)
        self.assertEqual({key: answer[key] for key in ("id", "rev", "gated", "pipeline", "tags", "license", "downloads", "likes", "token")},
                         {"id": "maker/look", "rev": REV, "gated": False, "pipeline": "text-to-image", "tags": ["diffusers", "lora"],
                          "license": "creativeml-openrail-m", "downloads": 9, "likes": 2, "token": False})
        self.assertEqual(answer["files"], [
            {"path": "look.safetensors", "size": len(CONTENT), "sha256": SHA, "kind": "loras", "split": False, "here": ""},
            {"path": "vae/diffusion_pytorch_model.safetensors", "size": len(SMALL), "sha256": "", "kind": "vae", "split": False, "here": ""},
            {"path": "model-00001-of-00002.safetensors", "size": 5, "sha256": "ab" * 32, "kind": "loras", "split": True, "here": ""}])
        self.assertEqual(Stand.seen[0][1], "/api/models/maker/look?blobs=true")
        Stand.script[("GET", "/api/models/maker/look")] = ok(listing(cardData=None, sha="main; rm", siblings="x"))
        status, answer = self.ask("GET", "/hf/model?id=maker/look")
        self.assertEqual((answer["license"], answer["rev"], answer["files"]), ("openrail", "main", []), "license from the tags, no usable sha")

    def test_a_model_that_writes_text_is_said_to_be_one(self):
        for pipeline, language in (("text-generation", True), ("image-text-to-text", True), ("text-to-image", False), (None, False), (5, False)):
            Stand.script[("GET", "/api/models/maker/look")] = ok(listing(pipeline_tag=pipeline, tags=["gguf"], siblings=[{"rfilename": "chat-Q4.gguf", "size": 5}]))
            answer = self.ask("GET", "/hf/model?id=maker/look")[1]
            self.assertEqual((answer["language"], answer["files"][0]["kind"]), (language, "" if language else "diffusion_models"), pipeline)

    def test_a_model_asked_wrongly_or_not_there(self):
        for bad in ["", "a/b/c", "../x", "a%20b/c", "a/b%3Fx%3D1"]:
            self.assertEqual(self.ask("GET", "/hf/model?id=" + bad), (400, {"error": "That is not the name of a model on Hugging Face (owner/name)."}), bad)
        self.assertEqual(Stand.seen, [])
        self.assertEqual(self.ask("GET", "/hf/model?id=maker/none"), (404, {"error": "Hugging Face has no such thing."}))
        Stand.script[("GET", "/api/models/maker/look")] = ok(["a list"])
        self.assertEqual(self.ask("GET", "/hf/model?id=maker/look"), (502, {"error": "Hugging Face's answer could not be read."}))

    # ------------------------------------------------------------ downloads

    def test_a_file_comes_checked_by_its_sha256_and_the_token_stays_on_the_hub(self):
        self.script()
        self.ask("POST", "/hf/key", {"key": TOKEN})
        Stand.seen[:] = []
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras", "folder": "hub/../x"}))
        self.assertEqual((job["state"], job["error"], job["source"], job["file"], job["kind"], job["model"], job["size"], job["done"]),
                         ("done", "", "huggingface", "look.safetensors", "loras", "maker/look", len(CONTENT), len(CONTENT)))
        self.assertEqual(self.on_disk(self.loras), {"hub/x/look.safetensors": CONTENT}, "no sidecar, no preview")
        self.assertEqual(self.asked(), [("GET", "/api/models/maker/look?blobs=true", "Bearer " + TOKEN),
                                        ("GET", "/maker/look/resolve/%s/look.safetensors" % REV, "Bearer " + TOKEN),
                                        ("GET", "/cdn/look", None)])

    def test_a_small_file_is_checked_by_its_size(self):
        self.script()
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "vae/diffusion_pytorch_model.safetensors", "kind": "loras"}))
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(self.on_disk(self.loras), {"look-diffusion_pytorch_model.safetensors": SMALL}, "the repository's name before a plain name")
        os.remove(os.path.join(self.loras, "look-diffusion_pytorch_model.safetensors"))
        self.script(small_answer=(200, {}, SMALL + b"!"))
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "vae/diffusion_pytorch_model.safetensors", "kind": "loras"}))
        self.assertEqual((job["state"], job["error"]), ("failed", "The download is not the size Hugging Face lists; it was not saved."))
        self.assertEqual(self.on_disk(self.loras), {}, "nothing left, no .part")

    def test_a_file_that_is_not_the_one_listed_is_not_kept(self):
        self.script(file_answer=(200, {}, CONTENT[:-1] + b"x"))
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}))
        self.assertEqual((job["state"], job["error"]),
                         ("failed", "The downloaded file differs from the one Hugging Face lists (its sha256 differs); it was not saved."))
        self.assertEqual(self.on_disk(self.loras), {})

    def test_a_break_is_gone_on_from(self):
        tries = []

        def file(handler):
            tries.append(handler.headers.get("Range"))
            if len(tries) == 1:
                handler.send_response(200)
                handler.send_header("Content-Length", str(len(CONTENT)))
                handler.end_headers()
                handler.wfile.write(CONTENT[:40000])
                handler.wfile.flush()
                handler.connection.close()
                return "written"
            start = int(handler.headers["Range"][6:-1])
            return (206, {"Content-Range": "bytes %d-%d/%d" % (start, len(CONTENT) - 1, len(CONTENT))}, CONTENT[start:])
        self.script(file_answer=file)
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}))
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(tries, [None, "bytes=40000-"])
        self.assertEqual(self.on_disk(self.loras), {"look.safetensors": CONTENT})

    def test_model_051_no_room_is_said_before_the_first_byte(self):
        """[MODEL-051] Only sets were held against the free room."""
        info = listing()
        info["siblings"][1]["size"] = 10 ** 16
        self.script(info=info)
        status, answer = self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"})
        self.assertEqual(status, 400, answer)
        self.assertRegex(answer["error"], r"^Not enough room on the disk of .+: 9313225\.8 GB needed, [0-9.]+ GB free\.$")
        self.assertFalse([path for _method, path, _auth in self.asked() if "/resolve/" in path])
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"], [])

    def test_model_054_a_folder_with_a_dot_keeps_its_name(self):
        """[MODEL-054] What stood after the last dot was cut to 12 signs, as if it were an ending."""
        self.script()
        os.makedirs(os.path.join(self.loras, "Flux.1 dev characters"))
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras", "folder": "Flux.1 dev characters/new v0.1 of my own"}))
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(os.listdir(self.loras), ["Flux.1 dev characters"])
        self.assertEqual(os.listdir(os.path.join(self.loras, "Flux.1 dev characters")), ["new v0.1 of my own"])

    def test_gated_models(self):
        self.script(info=listing(gated="manual"))
        self.assertEqual(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}),
                         (400, {"error": GATED, "needs": {"site": "huggingface", "why": "key", "page": "%s/maker/look" % os.environ["NYXD_HF"], "name": "maker/look"}}))
        self.assertEqual([path for _method, path, _auth in self.asked()], ["/api/models/maker/look?blobs=true"], "the file is not asked for")
        self.ask("POST", "/hf/key", {"key": TOKEN})
        Stand.script[("GET", "/maker/look/resolve/%s/look.safetensors" % REV)] = (401, {"X-Error-Code": "GatedRepo"}, b"")
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}))
        self.assertEqual((job["state"], job["needs"]["why"]), ("failed", "refused"), "a refusal that comes only with the file itself")
        Stand.script[("GET", "/maker/look/resolve/%s/look.safetensors" % REV)] = (403, {}, b"")
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}))
        self.assertEqual((job["state"], job["needs"]["why"]), ("failed", "access"))
        self.assertIn("accept the terms", job["error"])
        self.assertEqual(self.on_disk(self.loras), {})

    def test_a_download_refused_before_it_starts(self):
        self.script()
        body = {"id": "maker/look", "path": "look.safetensors", "kind": "loras"}
        for change, want in [({"id": "a/b/c"}, (400, "That is not the name of a model on Hugging Face (owner/name).")),
                             ({"path": "../look.safetensors"}, (400, "Which file? Give its path in the repository.")),
                             ({"path": ""}, (400, "Which file? Give its path in the repository.")),
                             ({"kind": "upscalers"}, (400, "Where does it go? Choose checkpoints, LoRAs, embeddings, diffusion models, text encoders, image encoders or VAEs.")),
                             ({"kind": None}, (400, "Where does it go? Choose checkpoints, LoRAs, embeddings, diffusion models, text encoders, image encoders or VAEs.")),
                             ({"path": "README.md"}, (400, "NyxDiffusion downloads model files only (.safetensors, .gguf, .ckpt, .pt, .pth, .bin).")),
                             ({"path": "model-00001-of-00002.safetensors"},
                              (400, "This file is one part of a split model; NyxDiffusion requires models in one file."))]:
            given = dict(body, **change)
            self.assertEqual(self.ask("POST", "/hf/download", given), (want[0], {"error": want[1]}), change)
        self.assertEqual(Stand.seen, [], "none of them asks the Hub")
        self.assertEqual(self.ask("POST", "/hf/download", dict(body, path="other.safetensors")),
                         (404, {"error": "Hugging Face's listing of this model has no such file."}))
        self.assertEqual(self.ask("POST", "/hf/download", dict(body, kind="checkpoints")), (400, {"error": "The engine has no folder for checkpoints."}))
        self.assertEqual(self.ask("POST", "/hf/download", dict(body, kind="vae")), (400, {"error": "The engine has no folder for vae."}))
        with open(os.path.join(self.loras, "look.safetensors"), "wb") as handle:
            handle.write(b"mine")
        self.assertEqual(self.ask("POST", "/hf/download", body),
                         (400, {"error": "The folder has look.safetensors already; NyxDiffusion does not write over a file."}))
        with open(os.path.join(self.loras, "look.safetensors"), "rb") as handle:
            self.assertEqual(handle.read(), b"mine")
        self.assertFalse(any("/resolve/" in path for _method, path, _auth in self.asked()))

    def test_parts_of_a_model_go_to_their_own_folders(self):
        self.script()
        job = self.finished(self.ask("POST", "/hf/download", {"id": "maker/look", "path": "look.safetensors", "kind": "diffusion_models"}))
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(self.on_disk(self.parts), {"look.safetensors": CONTENT})
        self.assertEqual(self.on_disk(self.loras), {})


if __name__ == "__main__":
    unittest.main()
