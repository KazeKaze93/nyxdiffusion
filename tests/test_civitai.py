"""Civitai (nyxdiffusion/civitai.py) against a stand-in server: no real network."""
import hashlib
import http.server
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import civitai  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

CONTENT = b"tensors of a made-up model" * 1000
SHA = hashlib.sha256(CONTENT).hexdigest()
PNG = io.BytesIO()
Image.new("RGB", (4, 4), (10, 200, 10)).save(PNG, "PNG")


class Stand(http.server.BaseHTTPRequestHandler):
    seen = []          # (path, Authorization header)
    slow = False

    def log_message(self, *args):
        pass

    def reply(self, body, kind="application/json", status=200, extra=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def version(self, number, sha=SHA):
        base = "http://%s" % self.headers["Host"]
        return {"id": number, "modelId": 7, "name": "v%d" % number, "baseModel": "Illustrious", "trainedWords": ["look style", "soft"],
                "description": "<p>Version <b>notes</b></p>",
                "model": {"id": 7, "name": "Watercolor Look", "type": "LORA"},
                "files": [{"id": number * 10, "name": "Watercolor Look v%d.safetensors" % number, "sizeKB": len(CONTENT) / 1024.0,
                           "type": "Model", "primary": True, "hashes": {"SHA256": sha.upper()}, "pickleScanResult": "Success",
                           "virusScanResult": "Success", "downloadUrl": base + "/api/download/models/%d" % number}],
                "images": [{"url": base + "/pictures/one.png", "width": 4, "height": 4, "type": "image",
                            "meta": {"prompt": "1girl, look style", "negativePrompt": "worst", "steps": 28, "cfgScale": 5,
                                     "sampler": "Euler a", "seed": 42, "Size": "832x1216", "Schedule type": "Karras"}}]}

    def do_GET(self):
        Stand.seen.append((self.path, self.headers.get("Authorization")))
        path, _, query = self.path.partition("?")
        params = urllib.parse.parse_qs(query)
        if path == "/api/v1/models":
            cursor = (params.get("cursor") or [""])[0]
            items = [] if cursor == "2" else [{"id": 7, "name": "Watercolor Look", "type": "LORA", "nsfw": False,
                                               "creator": {"username": "maker"}, "tags": ["style"],
                                               "modelVersions": [self.version(12)]}]
            return self.reply({"items": items, "metadata": {"nextCursor": "2" if cursor != "2" else "2"}})
        if path == "/api/v1/models/7":
            return self.reply({"id": 7, "name": "Watercolor Look", "type": "LORA", "description": "<p>Soft &amp; light</p>",
                               "modelVersions": [{"id": 12}, {"id": 11}]})
        if path.startswith("/api/v1/model-versions/"):
            number = int(path.rsplit("/", 1)[1])
            return self.reply(self.version(number, sha=SHA if number != 13 else "0" * 64))
        if path.startswith("/api/download/models/"):
            number = int(path.rsplit("/", 1)[1])
            if number in (14, 15, 16):
                return self.reply(b"", status={14: 401, 15: 404, 16: 500}[number])
            return self.reply(b"", status=302, extra={"Location": "/files/model.bin" if number != 17 else "/files/broken.bin"})
        if path == "/files/broken.bin":
            # Says more than it sends, then the connection is gone.
            self.send_response(200)
            self.send_header("Content-Length", str(len(CONTENT) * 4))
            self.end_headers()
            self.wfile.write(CONTENT)
            self.close_connection = True
            return
        if path == "/files/model.bin":
            if Stand.slow:
                time.sleep(0.5)
            return self.reply(CONTENT, "application/octet-stream")
        if path == "/pictures/one.png":
            return self.reply(PNG.getvalue(), "image/png")
        return self.reply({"error": "no"}, status=404)

    def do_POST(self):
        Stand.seen.append((self.path, self.headers.get("Authorization")))
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/api/v1/model-versions/by-hash":
            return self.reply([self.version(11)] if SHA in [one.lower() for one in body] else [])
        return self.reply({"error": "no"}, status=404)


class CivitaiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Stand)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = "http://127.0.0.1:%d/api/v1" % cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        Stand.seen[:] = []
        Stand.slow = False
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.loras = os.path.join(self.root, "Lora")
        os.makedirs(self.loras)
        self.client = civitai.Client(lambda: "secretkey1234", base=self.base)

    def wait(self, downloads):
        for _ in range(200):
            if all(job["state"] not in ("waiting", "running") for job in downloads.list()):
                return downloads.list()
            time.sleep(0.05)
        self.fail("the download did not end")

    def test_the_key(self):
        key = civitai.Key(os.path.join(self.root, "data", "civitai-key.json"))
        old = os.environ.pop(civitai.KEY_ENV, None)
        self.addCleanup(lambda: os.environ.__setitem__(civitai.KEY_ENV, old) if old is not None else os.environ.pop(civitai.KEY_ENV, None))
        self.assertEqual(key.shown(), {"set": False, "from": "", "end": ""})
        self.assertEqual(key.set("abcdef0123456789"), {"set": True, "from": "file", "end": "6789"})
        self.assertEqual(key.get(), "abcdef0123456789")
        os.environ[civitai.KEY_ENV] = "environment0000key"
        self.assertEqual((key.get(), key.shown()["from"]), ("abcdef0123456789", "file"), "the program's own goes first")
        key.set("")
        self.assertEqual(key.get(), "environment0000key")
        self.assertEqual(key.shown()["from"], "environment")
        del os.environ[civitai.KEY_ENV]
        with self.assertRaises(ValueError):
            key.set("not a key; rm -rf")
        self.assertEqual(key.set(""), {"set": False, "from": "", "end": ""})

    def test_search_and_paging_that_ends(self):
        first = self.client.search({"query": "watercolor", "types": "LORA,Upscaler", "sort": "Newest", "nsfw": False, "limit": "5"})
        self.assertEqual([item["name"] for item in first["items"]], ["Watercolor Look"])
        self.assertEqual((first["items"][0]["kind"], first["items"][0]["creator"], first["next"]), ("loras", "maker", "2"))
        sent = urllib.parse.parse_qs(Stand.seen[-1][0].partition("?")[2])
        self.assertEqual((sent["types"], sent["sort"], sent["nsfw"], sent["limit"]), (["LORA", "Upscaler"], ["Newest"], ["false"], ["5"]))
        self.assertNotIn("secretkey1234", Stand.seen[-1][0])                   # never in the address
        self.assertEqual(Stand.seen[-1][1], "Bearer secretkey1234")              # only as a header
        self.assertIsNone(self.client.search({"cursor": "2"})["next"])           # no items: the end

    def test_too_many_requests_is_said_plainly(self):
        def busy(request, timeout=None):
            raise urllib.error.HTTPError(request.full_url, 429, "Too Many Requests", {}, io.BytesIO(b""))

        with self.assertRaisesRegex(RuntimeError, "Try again in a minute"):
            civitai.Client(opener=busy).search({})

    def test_search_filters_as_the_page_sends_them(self):
        # A GET query: every value a string, lists as one comma-separated text.
        for given, wanted in (("true", ["true"]), ("false", ["false"]), ("True", ["true"]), ("0", ["false"])):
            self.client.search({"nsfw": given})
            sent = urllib.parse.parse_qs(Stand.seen[-1][0].partition("?")[2])
            self.assertEqual(sent.get("nsfw"), wanted, given)
        self.client.search({"nsfw": "", "types": "LORA,LoCon,DoRA,Poses", "baseModels": "Illustrious"})
        sent = urllib.parse.parse_qs(Stand.seen[-1][0].partition("?")[2])
        self.assertNotIn("nsfw", sent)
        self.assertEqual((sent["types"], sent["baseModels"]), (["LORA", "LoCon", "DoRA", "Poses"], ["Illustrious"]))
        # Two families: a request for each.
        before = len(Stand.seen)
        self.client.search({"baseModels": "Illustrious,NoobAI"})
        self.assertEqual([urllib.parse.parse_qs(one[0].partition("?")[2])["baseModels"] for one in Stand.seen[before:]], [["Illustrious"], ["NoobAI"]])

    def test_a_link_and_a_models_page(self):
        self.assertEqual(civitai.link_of("https://civitai.com/models/7/watercolor?modelVersionId=12"), {"model": 7, "version": 12})
        self.assertIsNone(civitai.link_of("https://example.com/models/7"))
        model = self.client.model(7)
        self.assertEqual((model["description"], [version["id"] for version in model["versions"]]), ("Soft & light", [12, 11]))
        version = model["versions"][0]
        self.assertEqual((version["triggers"], version["description"]), (["look style", "soft"], "Version notes"))
        self.assertEqual(version["pictures"][0]["settings"], {"prompt": "1girl, look style", "negative": "worst", "steps": 28, "cfg": 5,
                                                              "seed": 42, "sampler": "Euler a", "scheduler": "Karras",
                                                              "width": 832, "height": 1216})

    def test_a_download_into_the_hosts_folder(self):
        downloads = civitai.Downloads(self.client, lambda: {"loras": [self.loras]})
        job = downloads.add(12, subfolder="style/../new")
        self.assertEqual((job["file"], job["kind"], job["state"]), ("Watercolor Look v12.safetensors", "loras", "waiting"))
        done = self.wait(downloads)[0]
        self.assertEqual(done["state"], "done", done["error"])
        target = os.path.join(self.loras, "style", "new", "Watercolor Look v12.safetensors")
        self.assertEqual(done["path"], target)
        with open(target, "rb") as source:
            self.assertEqual(source.read(), CONTENT)
        self.assertFalse(os.path.exists(target + ".part"))
        with open(target[:-len(".safetensors")] + ".json", encoding="utf-8") as source:
            side = json.load(source)
        self.assertEqual((side["activation text"], side["modelVersionId"], side["sha256"]), ("look style, soft", 12, SHA.upper()))
        self.assertIn("baseModel", side)
        self.assertTrue(os.path.exists(target[:-len(".safetensors")] + ".preview.png"))
        # The key went to Civitai's own address, not on after the redirect to the file.
        auth = dict((path, header) for path, header in Stand.seen)
        self.assertEqual(auth["/api/download/models/12"], "Bearer secretkey1234")
        self.assertIsNone(auth["/files/model.bin"])
        # A file that is there is not written over.
        with self.assertRaises(FileExistsError):
            civitai.Downloads(self.client, lambda: {"loras": [os.path.join(self.loras, "style", "new")]}).add(12)

    def test_a_file_that_is_not_the_one_listed_is_not_kept(self):
        downloads = civitai.Downloads(self.client, lambda: {"loras": [self.loras]})
        downloads.add(13)
        done = self.wait(downloads)[0]
        self.assertEqual(done["state"], "failed")
        self.assertIn("sha256", done["error"])
        self.assertEqual(os.listdir(self.loras), [])

    def test_a_download_can_be_cancelled(self):
        Stand.slow = True
        downloads = civitai.Downloads(self.client, lambda: {"loras": [self.loras]})
        first = downloads.add(12)
        second = downloads.add(11)
        self.assertTrue(downloads.cancel(second["id"]))
        states = dict((job["id"], job["state"]) for job in self.wait(downloads))
        self.assertEqual((states[first["id"]], states[second["id"]]), ("done", "cancelled"))
        self.assertFalse(downloads.cancel("nothing"))

    def test_refused_downloads(self):
        with self.assertRaises(ValueError):
            civitai.Downloads(self.client, lambda: {}).add(12)          # no folder for LoRAs

        class Elsewhere(civitai.Client):
            def version(self, number):
                made = civitai.Client.version(self, number)
                made["files"][0]["url"] = "https://elsewhere.example/file"
                return made

        with self.assertRaises(ValueError):
            civitai.Downloads(Elsewhere(base=self.base), lambda: {"loras": [self.loras]}).add(12)

    def test_a_download_refused_or_broken_off_is_said_plainly(self):
        downloads = civitai.Downloads(self.client, lambda: {"loras": [self.loras]})
        for number in (14, 15, 16, 17):
            downloads.add(number)
        errors = [job["error"] for job in self.wait(downloads)]
        self.assertEqual(errors[:3], ["Civitai asks for an API key for this.", "Civitai has no such thing.", "Civitai answered 500."])
        self.assertTrue(errors[3].startswith("Civitai cannot be reached: "), errors[3])
        self.assertEqual(os.listdir(self.loras), [], "no .part is left")

    def test_a_download_cut_short_is_not_kept_even_without_a_sha256(self):
        class Unlisted(civitai.Client):
            def version(self, number):
                made = civitai.Client.version(self, number)
                made["files"][0]["sha256"] = ""
                return made

        downloads = civitai.Downloads(Unlisted(base=self.base), lambda: {"loras": [self.loras]})
        downloads.add(17)
        done = self.wait(downloads)[0]
        self.assertEqual((done["state"], done["error"]), ("failed", "Civitai cannot be reached: the download broke off."))
        self.assertEqual(os.listdir(self.loras), [])

    def test_a_preview_is_only_fetched_from_the_web(self):
        secret = os.path.join(self.root, "secret.png")
        with open(secret, "wb") as handle:
            handle.write(PNG.getvalue())

        class Local(civitai.Client):
            def version(self, number):
                made = civitai.Client.version(self, number)
                made["pictures"][0]["url"] = "file:///" + secret.replace("\\", "/")
                return made

        downloads = civitai.Downloads(Local(base=self.base), lambda: {"loras": [self.loras]})
        downloads.add(12)
        self.assertEqual(self.wait(downloads)[0]["state"], "done")
        self.assertEqual(sorted(os.listdir(self.loras)), ["Watercolor Look v12.json", "Watercolor Look v12.safetensors"])

    def test_a_folder_that_cannot_be_written(self):
        with open(os.path.join(self.loras, "blocker"), "w") as handle:
            handle.write("a file where a folder would go")
        downloads = civitai.Downloads(self.client, lambda: {"loras": [self.loras]})
        downloads.add(12, subfolder="blocker")
        done = self.wait(downloads)[0]
        self.assertEqual(done["state"], "failed")
        self.assertTrue(done["error"].startswith("The file could not be written: "), done["error"])

    def test_a_file_that_is_no_web_address_is_refused(self):
        port = self.server.server_address[1]
        for url in ("ftp://127.0.0.1:%d/file" % port, "//127.0.0.1:%d/file" % port, "http://[127.0.0.1:%d/file" % port, None, 5):
            class Odd(civitai.Client):
                def version(self, number):
                    made = civitai.Client.version(self, number)
                    made["files"][0]["url"] = url
                    return made

            with self.assertRaises(ValueError) as caught:
                civitai.Downloads(Odd(base=self.base), lambda: {"loras": [self.loras]}).add(12)
            self.assertEqual(str(caught.exception), "The file is not on Civitai's own server.", url)

    def test_installed_models_by_hash(self):
        found = civitai.lookup_installed(self.client, [{"file": "style/Look.safetensors", "kind": "loras", "sha256": SHA},
                                                       {"file": "other.safetensors", "kind": "loras", "sha256": "1" * 64},
                                                       {"file": "nohash.safetensors", "kind": "loras", "sha256": ""}])
        self.assertEqual(found, [{"file": "style/Look.safetensors", "kind": "loras", "model": 7, "version": 11, "name": "v11",
                                  "latest": 12, "update": True}])

    def test_safe_names(self):
        self.assertEqual(civitai.safe_name("../../evil.safetensors"), "evil.safetensors")
        self.assertEqual(civitai.safe_name('a<b>c:d"e|f?g*.pt'), "a_b_c_d_e_f_g_.pt")
        self.assertEqual(civitai.safe_name("CON.safetensors"), "_CON.safetensors")
        self.assertEqual(civitai.safe_name("  .  "), "model")

    def test_through_the_routes(self):
        loras = self.loras

        refreshed = []

        class Host(FakeHost):
            def model_folders(self):
                return {"loras": [loras]}

            def refresh_models(self):
                refreshed.append(True)

        works = Works(Host(), folder=os.path.join(self.root, "works"))
        works.civitai.base, works.civitai.host = self.base, urllib.parse.urlsplit(self.base).netloc
        status, answer = works.answer_civitai_search({"query": "https://civitai.com/models/7?modelVersionId=12"})
        self.assertEqual((status, answer["link"], answer["items"][0]["id"]), (200, {"model": 7, "version": 12}, 7))
        status, answer = works.answer_civitai_model({"id": "7"})
        self.assertEqual((status, len(answer["versions"])), (200, 2))
        self.assertEqual(works.answer_civitai_model({"id": "seven"})[0], 400)
        self.assertEqual(works.answer_civitai_download({"version": "x"})[0], 400)
        status, job = works.answer_civitai_download({"version": 12})
        self.assertEqual(status, 200)
        self.wait(works.downloads)
        self.assertEqual(works.answer_civitai_downloads()[1]["jobs"][0]["state"], "done")
        self.assertEqual(refreshed, [True])                                          # the host lists its models anew
        self.assertEqual(works.answer_civitai_download({"version": 12})[0], 400)    # it is there now
        works.civitai.base = "http://127.0.0.1:1/api/v1"                             # nothing listens there
        self.assertEqual(works.answer_civitai_search({"query": "x"})[0], 502)


class Answer(object):
    """What an opener gives back: these bytes, or a failure while they are read."""

    def __init__(self, data=b"{}", fails=None):
        self.data, self.fails = data, fails

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self):
        if self.fails is not None:
            raise self.fails
        return self.data


class EncryptionTest(unittest.TestCase):
    def test_a_redirect_keeps_the_encryption(self):
        """[SAFE-034] What began over https ends over https."""
        follow = civitai.KeepsEncryption().redirect_request
        for asked, led, wanted in (("https://a.org/x", "https://b.org/y", True), ("http://a.org/x", "http://b.org/y", True), ("http://a.org/x", "https://b.org/y", True),
                                   ("https://a.org/x", "http://a.org/x", False), ("https://a.org/x", "http://127.0.0.1/x", False)):
            request = urllib.request.Request(asked)
            if wanted:
                self.assertEqual(follow(request, None, 302, "Found", {}, led).full_url, led)
            else:
                with self.assertRaises(urllib.error.URLError):
                    follow(request, None, 302, "Found", {}, led)


class UnreadableAnswersTest(unittest.TestCase):
    """Civitai's answer when it is not what its API gives: said as one plain 502, never a crash."""

    def works(self, answers):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        works = Works(FakeHost(), folder=root)
        asked = []

        def opener(request, timeout=None):
            asked.append(request.full_url)
            answer = answers(request.full_url)
            if isinstance(answer, Exception):
                raise answer
            return answer if isinstance(answer, Answer) else Answer(json.dumps(answer).encode("utf-8"))

        works.civitai.opener = opener
        return works, asked

    def test_an_answer_that_is_not_json(self):
        for data in (b"<html>busy</html>", b"\xff\xfe", b'{"items": NaN}', b'{"items": [Infinity]}', b"\xef\xbb\xbf{}", b""):
            works, _asked = self.works(lambda url: Answer(data))
            self.assertEqual(works.answer_civitai_search({"query": "x"}), (502, {"error": civitai.UNREADABLE}), data)

    def test_a_connection_lost_while_reading(self):
        import socket

        for failure in (socket.timeout("timed out"), ConnectionResetError("reset"), http_client_incomplete()):
            works, _asked = self.works(lambda url: Answer(fails=failure))
            status, answer = works.answer_civitai_search({"query": "x"})
            self.assertEqual(status, 502, failure)
            self.assertTrue(answer["error"].startswith("Civitai cannot be reached: "), answer)

    def test_answers_of_the_wrong_shape(self):
        for answer in ([1, 2], {"items": 5}, {"items": [{"modelVersions": "abc"}]}, {"items": [{"modelVersions": {"a": 1}}]},
                       {"items": [{"type": ["LORA"]}]}, {"items": [{"creator": "maker"}]}, {"items": [], "metadata": [1]},
                       {"items": [{"tags": 7}]}, {"items": [{"modelVersions": [{"images": [5]}]}]}):
            works, _asked = self.works(lambda url: answer)
            self.assertEqual(works.answer_civitai_search({"query": "x"}), (502, {"error": civitai.UNREADABLE}), answer)
        # What Python reads leniently stays read: a string of tags is its letters, an odd size is 0.
        works, _asked = self.works(lambda url: {"items": [{"id": 1, "tags": "ab", "stats": 0}]})
        self.assertEqual(works.answer_civitai_search({"query": "x"})[1]["items"][0]["tags"], ["a", "b"])
        works, _asked = self.works(lambda url: {"id": 7, "modelVersions": [{"id": 1}]} if url.endswith("/models/7") else
                                   {"id": 1, "files": [{"sizeKB": "lots"}, {"sizeKB": "1e400"}, {"sizeKB": [1]}, {"sizeKB": " 2 "}]})
        status, answer = works.answer_civitai_model({"id": "7"})
        self.assertEqual((status, [file["size"] for file in answer["versions"][0]["files"]]), (200, [0, 0, 0, 2048]))

    def test_digits_that_are_not_decimal_are_no_number(self):
        works, asked = self.works(lambda url: {"items": []})
        self.assertEqual(works.answer_civitai_search({"query": "x", "limit": "\u00b2"})[0], 200)
        self.assertIn("limit=20", asked[-1])
        works.answer_civitai_search({"query": "x", "limit": "\u0665"})
        self.assertIn("limit=5", asked[-1])
        self.assertEqual(works.answer_civitai_model({"id": "\u00b2"}), (400, {"error": "Which model? Give its id or its link."}))
        works, asked = self.works(lambda url: {"id": 3, "modelVersions": []})
        self.assertEqual(works.answer_civitai_model({"id": "\u0663"})[0], 200)
        self.assertTrue(asked[-1].endswith("/models/3"), asked)
        for body in ({"version": "\u00b2"}, {"version": "1.0"}, {"version": True}, {"version": 0}):
            self.assertEqual(works.answer_civitai_download(body), (400, {"error": "Which version? Give its id."}), body)
        works, asked = self.works(lambda url: LookupError("Civitai has no such thing.") and {"id": 3, "model": {"type": "Other"}, "files": []})
        self.assertEqual(works.answer_civitai_download({"version": "\u0663", "file": "\u00b2"})[0], 400)
        self.assertTrue(asked[-1].endswith("/model-versions/3"), asked)


def http_client_incomplete():
    import http.client
    return http.client.IncompleteRead(b"par")


if __name__ == "__main__":
    unittest.main()
