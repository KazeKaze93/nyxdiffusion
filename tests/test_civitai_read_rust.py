"""The app's server reads Civitai as the engine did (app/server/src/civitai.rs): the key,
GET /civitai/search, GET /civitai/model and POST /civitai/installed answer as the Works methods
of the same names. Both talk to one stand-in Civitai, scripted per case; what each answers and
every request each sends (path and query, the key header, the body) are held to be the same:
filters, paging, pasted links, odd and wrong-shaped answers, refusals, redirects, a key from
the file or the environment, installed models looked up in batches.
"""
import gzip
import http.server
import io
import json
import os
import shutil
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

from test_host_facts import Engine, Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401

from nyxdiffusion import civitai, web  # noqa: E402

KEY = "the-key"


class Stand(http.server.BaseHTTPRequestHandler):
    """Civitai as a case scripts it: script[(method, path)] is (status, headers, body) or a
    function of the handler giving one; anything else is a 404."""

    script = {}
    seen = []
    asked_first = []

    def log_message(self, *_args):
        pass

    def answer(self, method):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        path = self.path.partition("?")[0]
        Stand.seen.append((method, self.path, self.headers.get("Authorization"), body, self.headers.get("Accept")))
        found = Stand.script.get((method, path)) or Stand.script.get((method, "*"))
        if callable(found):
            found = found(self)
            if found == "written":   # the function answered itself (a slow or broken file)
                return
        status, headers, data = found or (404, {}, {"error": "no"})
        data = data if isinstance(data, bytes) else json.dumps(data).encode("utf-8")
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_HEAD(self):  # noqa: N802
        """Asked before a download whether it is given: yes, unless the script says otherwise."""
        said = Stand.script.get(("HEAD", self.path), (200, {}, b""))
        Stand.asked_first.append((self.path, self.headers.get("Authorization")))
        self.send_response(said[0])
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):  # noqa: N802
        self.answer("GET")

    def do_POST(self):  # noqa: N802
        self.answer("POST")


def ok(body):
    return (200, {"Content-Type": "application/json"}, body)


def model(number=7, **more):
    made = {"id": number, "name": "Watercolor Look", "type": "LORA", "nsfw": False, "creator": {"username": "maker"},
            "tags": ["style", "soft"], "stats": {"downloadCount": 3},
            "modelVersions": [{"id": 12, "baseModel": "Illustrious", "images": [{"url": "http://pictures/one.png"}]}],
            "description": "<p>Soft &amp; light</p>"}
    made.update(more)
    return made


def version(number=12, **more):
    made = {"id": number, "modelId": 7, "name": "v%d" % number, "baseModel": "Illustrious", "trainedWords": ["look style", "soft"],
            "description": "<p>Version <b>notes</b></p><br>two",
            "files": [{"id": number * 10, "name": "Look v%d.safetensors" % number, "sizeKB": 1536.5, "type": "Model", "primary": True,
                       "metadata": {"format": "SafeTensor"}, "hashes": {"SHA256": "AB" * 32}, "pickleScanResult": "Success",
                       "virusScanResult": "Success", "downloadUrl": "http://files/%d" % number}],
            "images": [{"url": "http://pictures/one.png", "width": 832, "height": 1216, "type": "image", "nsfwLevel": 1,
                        "meta": {"prompt": "a fox, look style", "negativePrompt": "worst", "steps": 28, "cfgScale": 5.5,
                                 "sampler": "Euler a", "seed": 42, "Size": "832x1216", "Schedule type": "Karras", "clipSkip": 2}},
                       {"url": "http://pictures/clip.mp4", "type": "video"}]}
    made.update(more)
    return made


def mirror(case, handler=Stand):
    """The stand-in once more, at 127.0.0.2: another host than those a key may go to, which Windows
    and Linux reach with no setup. Its "host:port"."""
    try:
        there = http.server.ThreadingHTTPServer(("127.0.0.2", 0), handler)
    except OSError:
        raise unittest.SkipTest("127.0.0.2 is not reached here")
    threading.Thread(target=there.serve_forever, daemon=True).start()
    case.addCleanup(there.server_close)
    case.addCleanup(there.shutdown)
    return "127.0.0.2:%d" % there.server_address[1]


class ReadsHost(Host):
    def __init__(self, folders):
        Host.__init__(self)
        self.folders = folders

    def model_folders(self):
        return self.folders


class CivitaiRig(unittest.TestCase):
    """The stand-in Civitai, the engine and the server; no tests of its own."""

    @classmethod
    def setUpClass(cls):
        cls.stand = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Stand)
        threading.Thread(target=cls.stand.serve_forever, daemon=True).start()
        cls.base = "http://127.0.0.1:%d/api/v1" % cls.stand.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.stand.shutdown()
        cls.stand.server_close()

    def setUp(self):
        Stand.script, Stand.seen[:], Stand.asked_first[:] = {}, [], []
        self.old_key = os.environ.pop(civitai.KEY_ENV, None)
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-civitai-read-")
        self.loras = os.path.join(self.root, "models", "loras")
        os.makedirs(self.loras)
        self.folders = {"checkpoints": [], "loras": [self.loras], "embeddings": []}
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        for folder in (self.engine_folder, self.server_folder):
            os.makedirs(folder)
        self.works = web.Works(ReadsHost(self.folders), self.engine_folder)
        self.works.civitai.base, self.works.civitai.host = self.base, urllib.parse.urlsplit(self.base).netloc
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.processes = []
        self.port = self.serve({})

    def serve(self, more_env):
        port = free_port()
        env = dict(os.environ, NYXD_WORKER_KEY=KEY, NYXD_CIVITAI_API=self.base, NYXD_KEPT="0", NYXD_NO_BIN="1")
        env.update(more_env)
        process = subprocess.Popen([BINARY, "--port", str(port), "--worker", str(self.engine.server_address[1]),
                                    "--data", self.server_folder, "--code", REPO],
                                   env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.processes.append(process)
        end = time.time() + 60
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=1).close()
                return port
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def tearDown(self):
        for process in self.processes:
            process.kill()
            process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        self.works.library.close()
        if self.old_key is not None:
            os.environ[civitai.KEY_ENV] = self.old_key
        else:
            os.environ.pop(civitai.KEY_ENV, None)
        shutil.rmtree(self.root, ignore_errors=True)

    # ------------------------------------------------------------ helpers

    def ask(self, method, path, body=None, port=None):
        url = "http://127.0.0.1:%d/nyxdiffusion%s" % (port or self.port, path)
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request = urllib.request.Request(url, data=data, method=method, headers={"Origin": "http://127.0.0.1:%d" % (port or self.port)})
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8") or "{}")

    def requests(self):
        return [(method, path, auth, json.loads(body) if body else None, accept) for method, path, auth, body, accept in Stand.seen]

    def same(self, method, path, query_or_body, engine_answer, port=None, plain=lambda answer: answer, counted=lambda asked: True):
        """Asks the engine (its Works method) and the server one thing: the same answer and the
        same requests to Civitai, which the server sends several at once: in no order of theirs.
        After a refusal the engine asks no more, and the server's others are on their way. Gives
        the answer."""
        Stand.seen[:] = []
        expected = engine_answer(query_or_body)
        engine_asked = self.requests()
        Stand.seen[:] = []
        if method == "GET":
            query = urllib.parse.urlencode(query_or_body or {})
            status, answer = self.ask("GET", path + ("?" + query if query else ""), port=port)
        else:
            status, answer = self.ask("POST", path, query_or_body, port=port)
        server_asked = self.requests()
        label = "%s %s %r" % (method, path, query_or_body)
        if path == "/civitai/installed" and status == 200:
            self.assertIs(answer.pop("bin"), False)  # the server's own: whether an old file can be had back
        answer = plain(answer)
        said = [sorted((one for one in asked if counted(one)), key=repr) for asked in (server_asked, engine_asked)]
        if expected[0] == 502:
            said[0] = [one for one in said[0] if one in said[1]]
        self.assertEqual(said[0], said[1], label)
        if expected[0] == 502 and expected[1]["error"].startswith("Civitai cannot be reached: "):
            # The reason is the operating system's or the library's own words.
            self.assertEqual(status, 502, label)
            self.assertTrue(answer["error"].startswith("Civitai cannot be reached: "), (label, answer))
            return answer
        self.assertEqual((status, json.dumps(answer, sort_keys=False)), (expected[0], json.dumps(expected[1], sort_keys=False)), label)
        return answer

    def search(self, query):
        return self.same("GET", "/civitai/search", query, self.works.answer_civitai_search)

    def model(self, query):
        return self.same("GET", "/civitai/model", query, self.works.answer_civitai_model)

    def installed(self, body):
        """The server says more of each model than the engine did, and asks for the models a
        hundred at a time: those are held by test_updates_say_what_becomes_of_a_model."""
        def plain(answer):
            for row in answer.get("models") or []:
                row.pop("about"), row.pop("baseModel")
            return answer
        return self.same("POST", "/civitai/installed", body, self.works.answer_civitai_installed, plain=plain,
                         counted=lambda one: not one[1].startswith("/api/v1/models"))

    def keys(self, key):
        for folder in (self.engine_folder, self.server_folder):
            with io.open(os.path.join(folder, "civitai-key.json"), "w", encoding="utf-8") as handle:
                json.dump({"key": key}, handle)


class CivitaiReadTest(CivitaiRig):
    # ------------------------------------------------------------ searching

    def test_filters_as_the_page_sends_them(self):
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model()], "metadata": {"nextCursor": "c2"}})
        made = self.search({"query": "  red fox & co  ", "types": "LORA,Checkpoint,Bad, ,LoCon", "baseModels": "Illustrious XL, ",
                            "sort": "Newest", "period": "Week", "tag": " style ", "username": "maker", "nsfw": " TRUE ",
                            "limit": "\u0665", "cursor": "c1"})
        self.assertEqual(made["next"], "c2")
        for query in ({}, {"limit": ""}, {"limit": "0"}, {"limit": "500"}, {"limit": "\u00b2"}, {"limit": "abc"},
                      {"limit": "99999999999999999999999"}, {"nsfw": "no"}, {"nsfw": "0"}, {"sort": "newest"}, {"period": "Year"},
                      {"query": "x" * 300, "tag": "t" * 100, "username": "\u00e9" * 90, "baseModels": ",".join("b%d" % n for n in range(15))},
                      {"types": "Bad"}, {"cursor": "c2"}, {"query": "a+b/c?d=e#f \u00fc"}):
            self.search(query)

    def test_paging_that_always_ends(self):
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model()], "metadata": {"nextCursor": "same"}})
        self.assertIsNone(self.search({"cursor": "same"})["next"])
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [], "metadata": {"nextCursor": "more"}})
        self.assertIsNone(self.search({})["next"])
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model()], "metadata": {"nextCursor": 5}})
        self.assertEqual(self.search({})["next"], "5")
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model()]})
        self.assertIsNone(self.search({})["next"])

    def test_several_bases_are_asked_for_apart_and_laid_in_turn(self):
        """[MODEL-019] Four families in one request took Civitai ten seconds; each by itself, at
        the same time, half a second."""
        pages = {("Pony", None): ([1, 2, 3], "p2"), ("Illustrious", None): ([4, 1], "i|2"), ("NoobAI", None): ([], "more"),
                 ("Pony", "p2"): ([5], "p2"), ("Illustrious", "i|2"): ([6, 7], "i3"), ("Illustrious", "i3"): ([8], None)}
        together, most, lock = [0], [0], threading.Lock()

        def answer(handler):
            asked = urllib.parse.parse_qs(handler.path.partition("?")[2])
            self.assertEqual(len(asked["baseModels"]), 1, "one family in a request")
            with lock:
                together[0] += 1
                most[0] = max(most[0], together[0])
            time.sleep(0.15)
            with lock:
                together[0] -= 1
            found, cursor = pages[(asked["baseModels"][0], asked.get("cursor", [None])[0])]
            return ok({"items": [model(number) for number in found], "metadata": {"nextCursor": cursor}})

        Stand.script[("GET", "/api/v1/models")] = answer
        query = {"baseModels": "Pony,Illustrious,NoobAI,Pony", "limit": "7"}
        first = self.search(query)
        self.assertEqual([one["id"] for one in first["items"]], [1, 4, 2, 3], "in turn, a model of two families once")
        self.assertEqual(json.loads(first["next"]), {"Pony": "p2", "Illustrious": "i|2"}, "a family that has ended is not asked again")
        self.assertEqual(most[0], 3, "at the same time")
        second = self.search(dict(query, cursor=first["next"]))
        self.assertEqual([one["id"] for one in second["items"]], [5, 6, 7])
        self.assertEqual(json.loads(second["next"]), {"Illustrious": "i3"}, "a cursor that does not move ends its family")
        third = self.search(dict(query, cursor=second["next"]))
        self.assertEqual(([one["id"] for one in third["items"]], third["next"]), ([8], None))
        for odd in ("{}", "[1]", "5", "{", '{"Pony": 5}'):
            self.search(dict(query, cursor=odd))
        Stand.script[("GET", "/api/v1/models")] = lambda handler: (429, {}, b"") if "Pony" in handler.path else ok({"items": [model()]})
        self.assertEqual(self.search(query)["error"], "Civitai is limiting requests. Try again in a minute.")

    def test_an_answer_is_given_again_for_a_while_and_a_refusal_is_not(self):
        """[MODEL-019] Going back to a search or to a model does not wait for Civitai."""
        port = self.serve({"NYXD_KEPT": "2"})
        Stand.script[("GET", "/api/v1/models")] = (429, {}, b"")
        self.assertEqual(self.ask("GET", "/civitai/search?query=fox", port=port)[0], 502)
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model()]})
        Stand.script[("GET", "/api/v1/models/7")] = ok(model())
        Stand.script[("GET", "/api/v1/model-versions/12")] = ok(version())
        Stand.seen[:] = []
        first = [self.ask("GET", path, port=port) for path in ("/civitai/search?query=fox", "/civitai/model?id=7")]
        self.assertEqual([status for status, _ in first], [200, 200])
        asked = len(Stand.seen)
        self.assertEqual([self.ask("GET", path, port=port) for path in ("/civitai/search?query=fox", "/civitai/model?id=7")], first)
        self.assertEqual(len(Stand.seen), asked, "nothing is asked again")
        self.ask("GET", "/civitai/search?query=foxes", port=port)
        self.assertEqual(len(Stand.seen), asked + 1)
        # Another key may be shown something else.
        self.keys("another-key-000")
        self.ask("GET", "/civitai/search?query=fox", port=port)
        self.assertEqual(len(Stand.seen), asked + 2)
        time.sleep(2.1)
        self.ask("GET", "/civitai/search?query=fox", port=port)
        self.assertEqual(len(Stand.seen), asked + 3)

    def test_a_gzipped_answer_is_read(self):
        """[MODEL-019] A page of models is 700 KB as it is and 150 KB gzipped."""
        wanted = []

        def zipped(handler, broken=False):
            wanted.append(handler.headers.get("Accept-Encoding"))
            data = gzip.compress(json.dumps({"items": [model()]}).encode("utf-8"))
            return (200, {"Content-Encoding": "gzip"}, data[:-12] if broken else data)

        Stand.script[("GET", "/api/v1/models")] = zipped
        status, made = self.ask("GET", "/civitai/search?query=x")
        self.assertEqual((status, [one["id"] for one in made["items"]], wanted), (200, [7], ["gzip"]))
        Stand.script[("GET", "/api/v1/models")] = lambda handler: zipped(handler, broken=True)
        self.assertEqual(self.ask("GET", "/civitai/search?query=x"), (502, {"error": civitai.UNREADABLE}))

    def test_a_pasted_link_opens_that_model(self):
        Stand.script[("GET", "/api/v1/models/7")] = ok(model())
        made = self.search({"query": "https://civitai.com/models/007/look?modelVersionId=12"})
        self.assertEqual(made["link"], {"model": 7, "version": 12})
        self.search({"link": "civitai.green/models/7", "query": "ignored"})
        self.search({"link": "", "query": "civitai.com/models/\u0667"})
        self.search({"query": "civitai.com/models/8"})   # Civitai has no such model

    def test_odd_answers_read_as_python_reads_them(self):
        odd = [model(), "not a model", 5, None, model(9, name=12, nsfw="yes", creator=None, tags="ab", stats=0, type="LoCon",
                                                       modelVersions=[]),
               model(10, id=10.5, modelVersions=[{"images": [{"url": ""}, {"url": None}, {"url": "u2"}, "never looked at"]}]),
               model(11, tags={"a": 1, "b": 2}, type=5, creator={"username": 0}),
               model(12, modelVersions=[{"images": "", "baseModel": None, "id": "12"}], stats=[1])]
        Stand.script[("GET", "/api/v1/models")] = ok({"items": odd, "metadata": {"nextCursor": None}})
        self.assertEqual(len(self.search({})["items"]), 5)
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model(tags=["t%d" % n for n in range(25)])]})
        self.assertEqual(len(self.search({})["items"][0]["tags"]), 20)
        for items in ({"a": model()}, "abc", [], None, 0):
            Stand.script[("GET", "/api/v1/models")] = ok({"items": items})
            self.assertEqual(self.search({})["items"], [])

    def test_answers_that_cannot_be_read(self):
        wrong = [[1, 2], {"items": 5}, {"items": True}, {"items": [{"modelVersions": "abc"}]}, {"items": [{"modelVersions": {"a": 1}}]},
                 {"items": [{"modelVersions": [5]}]}, {"items": [{"type": ["LORA"]}]}, {"items": [{"creator": "maker"}]},
                 {"items": [], "metadata": [1]}, {"items": [], "metadata": "m"}, {"items": [{"tags": 7}]},
                 {"items": [{"modelVersions": [{"images": [5]}]}]}, {"items": [{"modelVersions": [{"images": 3}]}]}]
        for answer in wrong:
            Stand.script[("GET", "/api/v1/models")] = ok(answer)
            self.assertEqual(self.search({})["error"], civitai.UNREADABLE, answer)
        for data in (b"<html>busy</html>", b"\xff\xfe", b'{"items": NaN}', b"\xef\xbb\xbf{}", b"", b'{"items": [] } x', b'{"items": [], "x": "\xff"}'):
            Stand.script[("GET", "/api/v1/models")] = (200, {}, data)
            self.assertEqual(self.search({})["error"], civitai.UNREADABLE, data)

    def test_refusals_and_redirects(self):
        for status, words in ((401, "Civitai asks for an API key for this."), (404, "Civitai has no such thing."),
                              (429, "Civitai is limiting requests. Try again in a minute."), (500, "Civitai answered 500."),
                              (418, "Civitai answered 418."), (304, "Civitai answered 304.")):
            Stand.script[("GET", "/api/v1/models")] = (status, {}, {"error": "x"})
            self.assertEqual(self.search({})["error"], words)
        self.keys("abcdef0123456789")
        # A redirect is followed, without the key.
        Stand.script[("GET", "/api/v1/models")] = (302, {"Location": "/api/v1/moved?x=1"}, b"")
        Stand.script[("GET", "/api/v1/moved")] = ok({"items": [model()]})
        self.search({"query": "fox"})
        Stand.script[("GET", "/api/v1/models")] = (307, {"Location": "moved"}, b"")
        self.search({})
        Stand.script[("GET", "/api/v1/models")] = (301, {"Location": "http://127.0.0.1:%d/api/v1/moved" % self.stand.server_address[1]}, b"")
        self.search({})
        # Without where to, to a place that is no web page, or round and round: refused.
        Stand.script[("GET", "/api/v1/models")] = (302, {}, b"")
        self.assertEqual(self.search({})["error"], "Civitai answered 302.")
        Stand.script[("GET", "/api/v1/models")] = (302, {"Location": "file:///etc/passwd"}, b"")
        self.assertEqual(self.search({})["error"], "Civitai answered 302.")
        Stand.script[("GET", "/api/v1/models")] = (302, {"Location": "/api/v1/again"}, b"")
        Stand.script[("GET", "/api/v1/again")] = lambda handler: (302, {"Location": "/api/v1/again%d" % len(Stand.seen)}, b"")
        Stand.script[("GET", "*")] = lambda handler: (302, {"Location": "/api/v1/again%d" % len(Stand.seen)}, b"")
        self.assertEqual(self.search({})["error"], "Civitai answered 302.")

    def test_nothing_listens(self):
        self.works.civitai.base = "http://127.0.0.1:1/api/v1"
        port = self.serve({"NYXD_CIVITAI_API": "http://127.0.0.1:1/api/v1"})
        self.same("GET", "/civitai/search", {"query": "x"}, self.works.answer_civitai_search, port=port)

    def test_the_key_from_the_file_and_from_the_environment(self):
        Stand.script[("GET", "/api/v1/models")] = ok({"items": []})
        self.search({})                                     # no key, no header
        self.keys("  fileKey0123456789  ")
        self.search({})
        self.assertEqual(Stand.seen[-1][2], "Bearer fileKey0123456789")
        os.environ[civitai.KEY_ENV] = " envKey0123456789 "
        port = self.serve({civitai.KEY_ENV: " envKey0123456789 "})
        self.same("GET", "/civitai/search", {}, self.works.answer_civitai_search, port=port)
        self.assertEqual(Stand.seen[-1][2], "Bearer fileKey0123456789", "the program's own key goes first")
        for folder in (self.engine_folder, self.server_folder):
            os.remove(os.path.join(folder, "civitai-key.json"))
        self.same("GET", "/civitai/search", {}, self.works.answer_civitai_search, port=port)
        self.assertEqual(Stand.seen[-1][2], "Bearer envKey0123456789")
        self.assertEqual(self.ask("GET", "/civitai/key", port=port), (200, self.works.answer_civitai_key()[1]))

    def test_the_key_never_goes_to_another_address(self):
        """[MODEL-034] Another address set in place of the API's gets the questions, and no key."""
        key = "abcdef0123456789"
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model()]})
        Stand.script[("GET", "/api/v1/me")] = (401, {}, b"")
        there = {"NYXD_CIVITAI_API": "http://%s/api/v1" % mirror(self)}
        port = self.serve(there)
        self.assertEqual(self.ask("POST", "/civitai/key", {"key": key}, port=port)[0], 200, "a good key is not refused for it")
        for port in (port, self.serve(dict(there, CIVITAI_API_KEY=key))):
            self.assertEqual(self.ask("GET", "/civitai/search?query=fox", port=port)[0], 200)
            self.assertEqual(self.ask("GET", "/civitai/account", port=port),
                             (502, {"error": "The key was not checked: it goes only to Civitai, and another address is set."}))
            if os.path.exists(os.path.join(self.server_folder, "civitai-key.json")):
                os.remove(os.path.join(self.server_folder, "civitai-key.json"))
        self.assertGreater(len(Stand.seen), 1)
        self.assertEqual([one for one in self.requests() if one[2]], [])

    def test_keeping_the_key(self):
        # How the server's own is kept (vault.rs) the engine does not know.
        def said(answer):
            return answer[0], {name: value for name, value in answer[1].items() if name not in ("plain", "lost")}

        def both(body):
            expected = self.works.answer_civitai_key_set(body)
            got = said(self.ask("POST", "/civitai/key", body))
            self.assertEqual(got, expected, body)
            self.assertEqual(said(self.ask("GET", "/civitai/key")), self.works.answer_civitai_key(), body)
            files = [os.path.join(folder, "civitai-key.json") for folder in (self.engine_folder, self.server_folder)]
            self.assertEqual([os.path.exists(path) for path in files], [os.path.exists(files[0])] * 2, body)

        self.assertEqual(self.ask("GET", "/civitai/key"), (200, {"set": False, "from": "", "end": ""}))
        for body in ({"key": "abcdef0123456789"}, {"key": "  spaced_key-0123  \n"}, {"key": "short"}, {"key": "not a key; rm -rf"},
                     {"key": 123456789}, {"key": "k" * 201}, {"key": "\u00e9" * 10}, {"key": None}, {}, {"key": "k" * 200}, {"key": ""}):
            both(body)
        for broken in (b"[1]", b"{\"key\": 123456789}", b"not json", b"\xef\xbb\xbf{\"key\": \"bommed0123456\"}"):
            for folder in (self.engine_folder, self.server_folder):
                with open(os.path.join(folder, "civitai-key.json"), "wb") as handle:
                    handle.write(broken)
            self.assertEqual(said(self.ask("GET", "/civitai/key")), self.works.answer_civitai_key(), broken)

    # ------------------------------------------------------------ a model's page

    def test_a_models_page_with_its_versions(self):
        Stand.script[("GET", "/api/v1/models/7")] = ok(model(modelVersions=[{"id": 12}, {"id": "11"}, {"id": "x"}, {"noid": 1},
                                                                            {"id": 13.9}, {"id": True}]))
        Stand.script[("GET", "/api/v1/model-versions/12")] = ok(version(12))
        Stand.script[("GET", "/api/v1/model-versions/13")] = ok(version(13, modelId=0, trainedWords=[None, 1.0, "w"], files=[
            {"sizeKB": "x"}, {"sizeKB": "1e400"}, {"sizeKB": True, "pickleScanResult": "Danger"}, {"sizeKB": " 2 ", "hashes": None},
            {"virusScanResult": None, "metadata": None, "name": 5}, {"sizeKB": 0.0009}, {"sizeKB": 1.9999}],
            images=[{"type": None, "meta": {"Size": " 512 x 768 \n", "cfgScale": True, "seed": 1.5}}, {"type": "image", "meta": None},
                    {"meta": {"Size": "512X768", "sampler": 5, "steps": "20"}}]))
        Stand.script[("GET", "/api/v1/model-versions/1")] = (500, {}, b"")
        made = self.model({"id": "7"})
        self.assertEqual(len(made["versions"]), 6)
        self.model({"link": "https://civitai.com/models/7?modelVersionId=13"})
        self.model({"link": "https://civitai.com/models/7", "id": "8"})
        self.model({"link": "not a link", "id": "\u0667"})
        for query in ({"id": "seven"}, {"id": "\u00b2"}, {}, {"id": ""}, {"link": "civitai.com/models/0"}, {"id": "0"}):
            self.model(query)

    def test_a_models_page_that_cannot_be_read(self):
        for found in ([1], model(modelVersions=["str"]), model(modelVersions=5), model(description=["x"]), "str"):
            Stand.script[("GET", "/api/v1/models/7")] = ok(found)
            self.model({"id": "7"})
        Stand.script[("GET", "/api/v1/models/7")] = ok(model(modelVersions=[{"id": 12}]))
        for answer in ([1], version(files=[5]), version(images=[{"meta": [1]}]), version(trainedWords=3), version(files=[{"metadata": 1}])):
            Stand.script[("GET", "/api/v1/model-versions/12")] = ok(answer)
            self.assertEqual(self.model({"id": "7"})["error"], civitai.UNREADABLE, answer)
        Stand.script[("GET", "/api/v1/model-versions/12")] = (404, {}, b"")
        self.assertEqual(len(self.model({"id": "7"})["versions"]), 1, "a version Civitai does not give is shown as the model has it")

    # ------------------------------------------------------------ installed models

    def lora(self, name, sha):
        path = os.path.join(self.loras, name + ".safetensors")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as handle:
            handle.write(b"\x08\x00\x00\x00\x00\x00\x00\x00{}      " + name.encode("utf-8"))
        if sha is not None:
            with open(os.path.join(self.loras, name + ".json"), "w", encoding="utf-8") as handle:
                json.dump({"sha256": sha}, handle)

    def test_installed_models_by_their_hashes(self):
        shas = dict(("m%d" % n, ("%064x" % (n + 1)).upper() if n % 2 else "%064x" % (n + 1)) for n in range(6))
        for name, sha in shas.items():
            self.lora(name, sha)
        # A model with no sidecar is the server's alone: it works out its hash (below).
        self.lora("sub/z_last", "f" * 64)
        # First by its file, though not by its hash; its version is 102.0, the model's newest 102.
        self.lora("a_first", "e" * 64)

        def by_hash(handler):
            asked = json.loads(Stand.seen[-1][3])
            made = []
            for sha in asked:
                number = int(sha, 16)
                if number in (1, 2, 3):
                    made.append({"id": 100 + number, "modelId": 7 if number < 3 else "8", "name": "v%d" % number, "baseModel": "Pony",
                                 "files": [{"hashes": {"SHA256": sha.upper()}}, {"hashes": None}]})
                elif sha == "f" * 64:
                    made.append({"id": 300, "modelId": None, "files": [{"hashes": {"SHA256": sha}}]})
                elif sha == "e" * 64:
                    made.append({"id": 102.0, "modelId": 7, "name": "first", "files": [{"hashes": {"SHA256": sha}}]})
            return ok(made)

        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = by_hash
        Stand.script[("GET", "/api/v1/models/7")] = ok(model(modelVersions=[{"id": 102}, {"id": 101}]))
        Stand.script[("GET", "/api/v1/models/8")] = (500, {}, b"")
        made = self.installed({"kind": "loras"})
        self.assertEqual([(row["file"], row["update"]) for row in made["models"]],
                         [("a_first.safetensors", False), ("m0.safetensors", True), ("m1.safetensors", False), ("m2.safetensors", False),
                          ("sub/z_last.safetensors", False)])
        self.installed({})
        for body in ({"kind": "bad"}, {"kind": 5}, {"kind": "Loras"}, {"kind": "checkpoints"}, {"kind": ""}):
            self.installed(body)

    def test_models_with_no_sidecar_are_found_by_the_hash_the_server_works_out(self):
        import hashlib
        self.lora("known", "a" * 64)
        self.lora("by hand", None)
        self.lora("sub/by hand too", None)
        path = os.path.join(self.loras, "by hand.safetensors")
        with open(path, "rb") as handle:
            sha = hashlib.sha256(handle.read()).hexdigest()
        with open(os.path.join(self.loras, "sub", "by hand too.safetensors"), "rb") as handle:
            sha_too = hashlib.sha256(handle.read()).hexdigest()
        sent = []

        def by_hash(handler):
            asked = json.loads(Stand.seen[-1][3])
            sent.append(sorted(asked))
            return ok([{"id": 500, "modelId": None, "name": "v", "files": [{"hashes": {"SHA256": sha.upper()}}]}] if sha in asked else [])

        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = by_hash
        # First: only the sidecar's hash goes; the two are being read.
        status, made = self.ask("POST", "/civitai/installed", {"kind": "loras"})
        self.assertEqual((status, made["models"], made["reading"]), (200, [], 2))
        self.assertEqual(sent, [["a" * 64]])
        end = time.time() + 60
        while "reading" in made:
            self.assertLess(time.time(), end, "the hashes were not worked out")
            time.sleep(0.05)
            status, made = self.ask("POST", "/civitai/installed", {"kind": "loras"})
        self.assertEqual(sent[-1], sorted(["a" * 64, sha, sha_too]))
        self.assertEqual([(row["file"], row["version"]) for row in made["models"]], [("by hand.safetensors", 500)])
        with open(os.path.join(self.server_folder, "model-hashes.json"), encoding="utf-8") as handle:
            kept = json.load(handle)
        self.assertEqual(sorted(entry["sha256"] for entry in kept["files"].values()), sorted([sha, sha_too]))
        # A new server reads them from the cache at once.
        port = self.serve({})
        status, made = self.ask("POST", "/civitai/installed", {"kind": "loras"}, port=port)
        self.assertNotIn("reading", made)
        self.assertEqual([row["file"] for row in made["models"]], ["by hand.safetensors"])
        # A file changed by hand is read again, and its new hash goes.
        with open(path, "ab") as handle:
            handle.write(b"more")
        with open(path, "rb") as handle:
            changed = hashlib.sha256(handle.read()).hexdigest()
        status, made = self.ask("POST", "/civitai/installed", {"kind": "loras"}, port=port)
        self.assertEqual((made["reading"], made["models"]), (1, []))
        while "reading" in made:
            self.assertLess(time.time(), end + 10)
            time.sleep(0.05)
            status, made = self.ask("POST", "/civitai/installed", {"kind": "loras"}, port=port)
        self.assertIn(changed, sent[-1])
        self.assertNotIn(sha, sent[-1])
        # Another kind with nothing to read says nothing of reading; an error neither.
        status, made = self.ask("POST", "/civitai/installed", {"kind": "embeddings"}, port=port)
        self.assertEqual((status, made), (200, {"kind": "embeddings", "models": [], "bin": False}))
        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = (429, {}, b"")
        os.remove(os.path.join(self.server_folder, "model-hashes.json"))
        port = self.serve({})
        status, made = self.ask("POST", "/civitai/installed", {"kind": "loras"}, port=port)
        self.assertEqual((status, made), (502, {"error": "Civitai is limiting requests. Try again in a minute."}))

    def test_updates_say_what_becomes_of_a_model(self):
        """[MODEL-020] A newer version can be of another family: the versions come with theirs,
        and all the models are asked for in one request."""
        for number in (1, 2, 3):
            self.lora("m%d" % number, "%064x" % number)

        def by_hash(handler):
            return ok([{"id": 100 + int(sha, 16), "modelId": int(sha, 16), "name": "v1", "baseModel": "Pony",
                        "files": [{"hashes": {"SHA256": sha}}]} for sha in json.loads(Stand.seen[-1][3])])

        new = {"id": 900, "name": "v2", "baseModel": "Illustrious", "publishedAt": "2026-12-20T10:00:00Z", "availability": "EarlyAccess",
               "files": [{"sizeKB": 1, "name": "x"}, {"sizeKB": 2, "name": "look v2.safetensors", "primary": True}],
               "images": [{"url": ""}, {"url": "http://pictures/2.png", "nsfwLevel": 4}]}
        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = by_hash
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model(1, modelVersions=[new, {"id": 101, "name": "v1", "baseModel": "Pony"}]),
                                                                model(2, modelVersions=[{"id": 102}])]})
        Stand.script[("GET", "/api/v1/models/3")] = ok(model(3, modelVersions=[{"id": 103}, {"noid": 1}]))
        Stand.seen[:] = []
        status, made = self.ask("POST", "/civitai/installed", {"kind": "loras"})
        self.assertEqual([(row["file"], row["update"], row["baseModel"]) for row in made["models"]],
                         [("m1.safetensors", True, "Pony"), ("m2.safetensors", False, "Pony"), ("m3.safetensors", False, "Pony")])
        asked = [urllib.parse.unquote(path) for method, path, _key, _body, _accept in Stand.seen if method == "GET"]
        self.assertEqual(asked, ["/api/v1/models?ids=1&ids=2&ids=3&limit=100&nsfw=true", "/api/v1/models/3"], "one that did not come is asked for by itself")
        about = made["models"][0]["about"]
        self.assertEqual((about["name"], about["type"]), ("Watercolor Look", "LORA"))
        self.assertEqual(about["versions"][0], {"id": 900, "name": "v2", "baseModel": "Illustrious", "published": "2026-12-20T10:00:00Z", "size": 2048,
                                                "file": "look v2.safetensors", "picture": "http://pictures/2.png", "level": 4, "early": True})
        self.assertEqual([one["id"] for one in made["models"][2]["about"]["versions"]], [103])

    def test_what_is_missing_beside_a_model_is_filled_in(self):
        """[MODEL-021] Previews and trigger words of models that were here before the program:
        put beside them where missing; what is there is never changed."""
        shas = dict((name, "%064x" % (at + 1)) for at, name in enumerate(("bare", "own", "whole", "unknown", "broken")))
        for name, sha in shas.items():
            self.lora(name, sha)
        side = os.path.join(self.loras, "%s.json")
        with open(side % "own", "w", encoding="utf-8") as handle:
            json.dump({"sha256": shas["own"], "activation text": "my words", "notes": "mine", "description": ""}, handle)
        with open(os.path.join(self.loras, "own.png"), "wb") as handle:
            handle.write(b"my picture")
        whole = {"sha256": shas["whole"], "activation text": "w", "description": "d", "modelId": 1, "modelVersionId": 2, "baseModel": "Pony"}
        with open(side % "whole", "w", encoding="utf-8") as handle:
            json.dump(whole, handle)
        with open(os.path.join(self.loras, "whole.preview.png"), "wb") as handle:
            handle.write(b"p")
        place = self.base.rsplit("/api", 1)[0]
        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = lambda handler: ok(
            [{"id": int(sha, 16) + 10, "modelId": 7, "files": [{"hashes": {"SHA256": sha}}]} for sha in json.loads(Stand.seen[-1][3]) if sha != shas["unknown"]])
        for number in (11, 12, 13):
            Stand.script[("GET", "/api/v1/model-versions/%d" % number)] = ok(version(number, images=[{"url": place + "/one.png", "type": "image"}]))
        Stand.script[("GET", "/api/v1/model-versions/15")] = (500, {}, b"")
        Stand.script[("GET", "/one.png")] = (200, {"Content-Type": "image/png"}, b"theirs")
        body = {"kind": "loras", "files": [name + ".safetensors" for name in shas] + ["../../x.safetensors", 5]}
        status, made = self.ask("POST", "/civitai/fill", body)
        self.assertEqual((status, sorted(made["filled"]), made["unknown"]), (200, ["bare.safetensors", "own.safetensors"], 1), made)
        self.assertEqual([one["file"] for one in made["failed"]], ["broken.safetensors"])
        with open(side % "own", encoding="utf-8") as handle:
            own = json.load(handle)
        self.assertEqual((own["activation text"], own["notes"], own["modelVersionId"], own["baseModel"]), ("my words", "mine", 12, "Illustrious"))
        self.assertIn("Version notes", own["description"])
        self.assertEqual(open(os.path.join(self.loras, "own.png"), "rb").read(), b"my picture")
        self.assertFalse(os.path.exists(os.path.join(self.loras, "own.preview.png")), "a preview of one's own is the preview")
        with open(side % "whole", encoding="utf-8") as handle:
            self.assertEqual(json.load(handle), whole)
        self.assertEqual(open(os.path.join(self.loras, "bare.preview.png"), "rb").read(), b"theirs")
        self.assertEqual(self.ask("POST", "/civitai/fill", dict(body, files=["bare.safetensors", "own.safetensors"]))[1]["filled"], [], "a second time nothing is missing")
        self.assertEqual(self.ask("POST", "/civitai/fill", {"kind": "vae"})[0], 400)

    def test_model_025_odd_sidecars_twins_and_files_not_read_yet(self):
        """[MODEL-025] Two files of one model were counted as unknown, and those whose sha256 is
        still being worked out were not spoken of at all."""
        same = "%064x" % 1
        for name in ("one", "two", "odd", "text", "marked"):
            self.lora(name, same)
        kept = {"odd": b"[1, 2]", "text": b"\xff\xfe\x00not json"}
        for name, data in kept.items():
            with open(os.path.join(self.loras, name + ".json"), "wb") as handle:
                handle.write(data)
        with open(os.path.join(self.loras, "marked.json"), "wb") as handle:
            handle.write(b"\xef\xbb\xbf" + json.dumps({"sha256": same, "notes": "\u043c\u043e\u0451", "activation text": "mine"}).encode("utf-8"))
        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = lambda handler: ok([{"id": 11, "modelId": 7, "files": [{"hashes": {"SHA256": same}}]}])
        Stand.script[("GET", "/api/v1/model-versions/11")] = ok(version(11, images=[]))
        body = {"kind": "loras", "files": [name + ".safetensors" for name in ("one", "two", "odd", "text", "marked")]}
        status, made = self.ask("POST", "/civitai/fill", body)
        self.assertEqual((status, sorted(made["filled"]), made["unknown"], made["failed"], made["reading"]),
                         (200, ["marked.safetensors", "one.safetensors", "two.safetensors"], 0, [], 2))
        with open(os.path.join(self.loras, "marked.json"), encoding="utf-8") as handle:
            marked = json.load(handle)
        self.assertEqual((marked["notes"], marked["activation text"], marked["modelVersionId"]), ("\u043c\u043e\u0451", "mine", 11))
        for name, data in kept.items():
            with open(os.path.join(self.loras, name + ".json"), "rb") as handle:
                self.assertEqual(handle.read(), data, "one that cannot be read is left as it is")
        # Nothing asked for, nothing sent.
        Stand.seen[:] = []
        for files in ([], None, "one.safetensors", ["gone.safetensors"], [5, None]):
            status, made = self.ask("POST", "/civitai/fill", dict(body, files=files))
            self.assertEqual((status, made["filled"], made["unknown"]), (200, [], 0), files)
        self.assertEqual(Stand.seen, [])
        # The preview cannot be had: the words come all the same, and the next try has the rest.
        self.lora("later", "%064x" % 2)
        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = lambda handler: ok([{"id": 12, "modelId": 7, "files": [{"hashes": {"SHA256": "%064x" % 2}}]}])
        place = self.base.rsplit("/api", 1)[0]
        Stand.script[("GET", "/api/v1/model-versions/12")] = ok(version(12, images=[{"url": place + "/later.png", "type": "image"}]))
        Stand.script[("GET", "/later.png")] = (500, {}, b"")
        later = dict(body, files=["later.safetensors"])
        self.ask("POST", "/civitai/fill", later)
        self.assertFalse(os.path.exists(os.path.join(self.loras, "later.preview.png")))
        Stand.script[("GET", "/later.png")] = (200, {"Content-Type": "image/png"}, b"theirs")
        self.assertEqual(self.ask("POST", "/civitai/fill", later)[1]["filled"], ["later.safetensors"])
        self.assertTrue(os.path.exists(os.path.join(self.loras, "later.preview.png")))

    def test_the_filters_of_the_site_and_whose_the_key_is(self):
        """[MODEL-022] The types and base models are Civitai's own list; a key is asked about before it is kept."""
        Stand.script[("GET", "/api/v1/models")] = ok({"items": []})
        self.search({"types": "Poses,LORA", "format": "GGUF", "sort": "Most Liked"})
        self.assertIn("fileFormats=GGUF&fileFormats=GGUF", Stand.seen[-1][1])
        self.search({"format": "Paper"})
        self.assertNotIn("fileFormats", Stand.seen[-1][1])
        Stand.script[("GET", "/api/v1/enums")] = ok({"ModelType": ["LORA", "Poses", 5, ""], "ActiveBaseModel": ["Pony", "Anima"]})
        self.assertEqual(self.ask("GET", "/civitai/enums"), (200, {"types": ["LORA", "Poses"], "bases": ["Pony", "Anima"]}))
        for odd in ({}, [], {"ModelType": ["LORA"]}):
            Stand.script[("GET", "/api/v1/enums")] = ok(odd)
            self.assertEqual(self.ask("GET", "/civitai/enums")[0], 502, odd)
        good, bad = "good-key-12345678", "bad-key-123456789"
        Stand.script[("GET", "/api/v1/me")] = lambda handler: ok({"id": 1, "username": "maker"}) if handler.headers.get("Authorization") == "Bearer " + good \
            else (401, {}, b"")
        self.assertEqual(self.ask("GET", "/civitai/account"), (200, {"known": False, "name": ""}))
        status, said = self.ask("POST", "/civitai/key", {"key": bad})
        self.assertEqual((status, said["error"]), (400, "Civitai did not accept this key. Copy all of it, or make a new one."))
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "civitai-key.json")), "a refused key is not kept")
        self.assertEqual(self.ask("POST", "/civitai/key", {"key": good})[0], 200)
        self.assertEqual(self.ask("GET", "/civitai/account"), (200, {"known": True, "name": "maker"}))
        # Refused, it does not take the place of the one that works.
        self.assertEqual(self.ask("POST", "/civitai/key", {"key": bad})[0], 400)
        self.assertEqual(self.ask("GET", "/civitai/account")[1]["known"], True)
        # While Civitai is away a key is kept as it is, and whose it is is not known.
        Stand.script[("GET", "/api/v1/me")] = (500, {}, b"")
        self.assertEqual(self.ask("POST", "/civitai/key", {"key": bad})[0], 200)
        self.assertEqual(self.ask("GET", "/civitai/account")[0], 502)

    def test_installed_when_civitai_names_versions_only(self):
        for n in range(150):
            self.lora("many/m%03d" % n, "%064x" % (n + 1))

        def by_hash(handler):
            return ok([{"id": 5}] if len(json.loads(Stand.seen[-1][3])) == 100 else {"a": 1})

        def one_by_one(handler):
            sha = handler.path.rsplit("/", 1)[1]
            number = int(sha, 16)
            if number % 50 == 0:
                return ok({"id": number, "modelId": 9, "name": "v"})
            if number == 7:
                return (429, {}, b"")
            return (404, {}, b"")

        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = by_hash
        Stand.script[("GET", "*")] = lambda handler: one_by_one(handler) if "/by-hash/" in handler.path else ok({"modelVersions": "x"})
        self.assertEqual(self.installed({"kind": "loras"})["error"], "Civitai is limiting requests. Try again in a minute.")
        Stand.script[("GET", "*")] = lambda handler: (one_by_one(handler) if int(handler.path.rsplit("/", 1)[1], 16) != 7 else (404, {}, b"")) \
            if "/by-hash/" in handler.path else ok({"modelVersions": [{"id": 50}]})
        made = self.installed({"kind": "loras"})
        self.assertEqual([row["file"] for row in made["models"]], ["many/m049.safetensors", "many/m099.safetensors", "many/m149.safetensors"])
        for answer in (5, True, [5], [{"files": 3}], [{"files": [{"hashes": "x"}]}]):
            Stand.script[("POST", "/api/v1/model-versions/by-hash")] = ok(answer)
            self.installed({"kind": "loras"})
        Stand.script[("POST", "/api/v1/model-versions/by-hash")] = ok([])
        Stand.script[("GET", "*")] = ok([1])
        self.installed({"kind": "loras"})

    def test_without_an_engine_the_installed_are_not_listed_but_civitai_is_read(self):
        self.engine.down = True
        port = self.serve({})
        Stand.script[("GET", "/api/v1/models")] = ok({"items": [model()]})
        self.assertIn(self.ask("POST", "/civitai/installed", {"kind": "loras"}, port=port)[0], (502, 503))
        self.assertEqual(self.ask("GET", "/civitai/search?query=x", port=port)[0], 200)

    def test_the_engine_no_longer_answers_them(self):
        asked = set((method, path) for method, path, _kind, _handler in web.routes(self.works, None))
        for route in (("GET", "/civitai/key"), ("POST", "/civitai/key"), ("GET", "/civitai/search"), ("GET", "/civitai/model"),
                      ("POST", "/civitai/installed")):
            self.assertNotIn(route, asked)
        self.assertNotIn(("POST", "/civitai/post"), asked)   # draft posts too (test_civitai_post_rust.py)


if __name__ == "__main__":
    unittest.main()
