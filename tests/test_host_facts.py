"""The host's facts (Works.host_facts, GET /host/facts): what the app's server checks a request
against (app/server/src/host.rs). Their "rev" changes with any of them and with nothing else;
the server gives the engine's facts, keeps them while fresh, asks again by their rev, and gives
the last ones while the engine does not answer.
"""
import http.server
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

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401

from nyxdiffusion import detail, sampling, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402


class Host(FakeHost):
    """A fake host whose lists can be changed, and whose references depend on the model."""

    def __init__(self):
        FakeHost.__init__(self)
        self.more_models = []
        self.more_upscalers = []

    def models(self):
        return FakeHost.models(self) + self.more_models

    def upscalers(self):
        return FakeHost.upscalers(self) + self.more_upscalers

    def references(self, model=None):
        if model == "anima-like":
            return [{"kind": "pose", "with": "anima"}]
        return FakeHost.references(self, model)


class EngineSideTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-facts-")
        self.host = Host()
        self.works = web.Works(self.host, self.folder)
        self.added = dict(sampling.ADDED)

    def tearDown(self):
        sampling.ADDED.clear()
        sampling.ADDED.update(self.added)
        self.works.library.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_what_they_hold(self):
        facts = self.works.host_facts()
        self.assertEqual(sorted(facts), sorted(["model", "models", "loras", "loraAliases", "loraFiles", "vaes", "samplers", "schedulers", "upscalers", "upscaler", "defaults", "batches",
                                                "transparent", "merges", "detail", "detectors", "controls", "references", "sampling",
                                                "samplingOptions", "modelFolders", "partFolders", "kitFolders", "cardMemory", "systemMemory", "rev", "unlistedReferences"]))
        # The parts' folders always name each kind, empty where the host has none.
        self.assertEqual(sorted(facts["partFolders"]), ["diffusion_models", "text_encoders", "vae"])
        self.assertEqual(facts["models"], self.host.models())
        self.assertEqual(facts["samplers"], self.host.samplers())
        self.assertEqual(facts["controls"], self.works._control_types())
        # The ways of following a reference: for each model, and under "" for the loaded one.
        self.assertEqual(sorted(facts["references"]), sorted([""] + self.host.models()))
        self.assertEqual(facts["references"][""], self.host.references(None))
        # And for a model the host does not list, asked by name all the same (GET /references).
        self.assertEqual(facts["unlistedReferences"], self.host.references("\x00"))
        self.assertEqual(len(facts["rev"]), 32)
        # Every sampling option in the order they go on, each setting as [name, default, lowest, highest].
        self.assertEqual([option["name"] for option in facts["samplingOptions"]], sampling.order())
        freeu = next(option for option in facts["samplingOptions"] if option["name"] == "freeu")
        self.assertEqual(freeu["settings"][0], ["b1", 1.3, 0.0, 10.0])
        json.dumps(facts)  # all of it is JSON

    def test_what_the_engine_runs_on(self):
        status, about = self.works.answer_about()
        self.assertEqual((status, about["card"], about["torch"]), (200, "Fake Card 16", "2.9.0+cu130"))
        self.assertEqual(about["python"], "%d.%d.%d" % sys.version_info[:3])
        self.assertIsInstance(json.dumps(web.Host().about()), str)   # with torch or without it

    def test_the_rev_changes_with_any_fact_and_with_nothing_else(self):
        first = self.works.host_facts()
        self.assertEqual(self.works.host_facts(), first, "asked twice, the same")
        revs = [first["rev"]]
        self.host.more_models.append("anima-like")
        changed = self.works.host_facts()
        self.assertEqual(changed["references"]["anima-like"], [{"kind": "pose", "with": "anima"}])
        revs.append(changed["rev"])
        self.host.more_upscalers.append("4x")
        revs.append(self.works.host_facts()["rev"])
        sampling.ADDED["x-option"] = {"place": "model", "settings": {}, "models": "unet", "label": "X"}
        revs.append(self.works.host_facts()["rev"])
        self.assertEqual(len(set(revs)), len(revs), revs)
        # Put back as it was: the first rev again.
        sampling.ADDED.pop("x-option")
        self.host.more_upscalers.pop()
        self.host.more_models.pop()
        self.assertEqual(self.works.host_facts()["rev"], first["rev"])

    def test_without_detailing_there_are_no_detectors(self):
        real = detail.available
        try:
            detail.available = lambda: False
            facts = self.works.host_facts()
            self.assertEqual((facts["detail"], facts["detectors"]), (False, []))

            def broken():
                raise RuntimeError("no ultralytics")
            detail.available = broken
            self.assertEqual(self.works.host_facts()["detail"], False)
        finally:
            detail.available = real

    def test_the_answer_by_rev(self):
        facts = self.works.host_facts()
        self.assertEqual(self.works.answer_host_facts({"rev": facts["rev"]}), (200, {"rev": facts["rev"], "same": True}))
        for query in ({}, None, {"rev": ""}, {"rev": "0" * 32}, {"rev": facts["rev"].upper()}, {"rev": facts["rev"] + "\n"}):
            self.assertEqual(self.works.answer_host_facts(query), (200, facts), query)

    def test_the_route(self):
        found = [(method, path, kind) for method, path, kind, _ in web.routes(self.works, {})]
        self.assertIn(("GET", "/host/facts", "json"), found)


class PartFoldersTest(unittest.TestCase):
    def test_each_kind_named_whatever_the_host_says(self):
        class Says:
            def part_folders(self):
                return {"vae": ["x", 3], "other": ["y"], "text_encoders": None}

        class Fails:
            def part_folders(self):
                raise RuntimeError("no")

        self.assertEqual(web.part_folders_of(Says()), {"diffusion_models": [], "text_encoders": [], "vae": ["x", "3"]})
        empty = {"diffusion_models": [], "text_encoders": [], "vae": []}
        self.assertEqual(web.part_folders_of(Fails()), empty)
        self.assertEqual(web.part_folders_of(FakeHost()), empty, "a host with no models folder")
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(web.part_folders_of(FakeHost(models=folder)),
                             dict((kind, [os.path.join(folder, kind)]) for kind in ("diffusion_models", "text_encoders", "vae")))


class Engine(http.server.ThreadingHTTPServer):
    """The engine's /host/facts and what a model file is, answered by Works, refusing a request without the key."""

    def __init__(self, works, key):
        self.works, self.key, self.asked, self.down = works, key, [], False
        http.server.ThreadingHTTPServer.__init__(self, ("127.0.0.1", 0), Handler)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):  # noqa: N802
        engine = self.server
        url = urllib.parse.urlsplit(self.path)
        engine.asked.append((self.headers.get("x-nyxd-worker-key"), url.path, url.query))
        if engine.down:
            status, body = 500, {"error": "broken"}
        elif self.headers.get("x-nyxd-worker-key") != engine.key:
            status, body = 403, {"error": "no key"}
        elif url.path != "/nyxdiffusion/host/facts":
            status, body = 404, {"error": "no"}
        else:
            status, body = engine.works.answer_host_facts(dict(urllib.parse.parse_qsl(url.query)))
        self.say(status, body)

    def do_POST(self):  # noqa: N802
        given = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.path == "/nyxdiffusion/worker/models/what" and self.headers.get("x-nyxd-worker-key") == self.server.key and not self.server.down:
            self.say(*self.server.works.answer_worker_model(given))
        elif self.path == "/nyxdiffusion/worker/models/let-go" and self.headers.get("x-nyxd-worker-key") == self.server.key and not self.server.down:
            self.say(*self.server.works.answer_worker_let_go(given))
        else:
            self.say(404, {"error": "no"})

    def say(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class ServerSideTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-facts-server-")
        self.host = Host()
        self.works = web.Works(self.host, os.path.join(self.folder, "engine"))
        self.engine = Engine(self.works, "the-key")
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        environment = dict(os.environ, NYXD_WORKER_KEY="the-key")
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", os.path.join(self.folder, "server"), "--code", REPO],
                                        env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=1).close()
                break
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)

    def tearDown(self):
        self.process.kill()
        self.process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        self.works.library.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    def facts(self):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/host/facts" % self.port, timeout=60) as answer:
                return answer.status, answer.headers.get("Cache-Control"), json.loads(answer.read())
        except urllib.error.HTTPError as error:
            return error.code, error.headers.get("Cache-Control"), json.loads(error.read())

    def test_the_server_gives_the_engines_facts_and_follows_them(self):
        status, cache, facts = self.facts()
        self.assertEqual((status, cache, facts), (200, "no-store", self.works.host_facts()))
        self.assertEqual(self.engine.asked, [("the-key", "/nyxdiffusion/host/facts", "rev=")])
        # Fresh: not asked again.
        for _ in range(5):
            self.assertEqual(self.facts()[2], facts)
        self.assertEqual(len(self.engine.asked), 1)
        # Stale and unchanged: asked by the rev, the same facts.
        time.sleep(2.2)
        self.assertEqual(self.facts()[2], facts)
        self.assertEqual(self.engine.asked[-1], ("the-key", "/nyxdiffusion/host/facts", "rev=" + facts["rev"]))
        # A model dropped into a folder: seen once the facts are stale.
        self.host.more_models.append("anima-like")
        self.assertEqual(self.facts()[2], facts, "fresh: still the facts kept")
        time.sleep(2.2)
        changed = self.facts()[2]
        self.assertIn("anima-like", changed["models"])
        self.assertEqual(changed, self.works.host_facts())
        # The engine broken: the last facts.
        self.engine.down = True
        time.sleep(2.2)
        self.assertEqual(self.facts()[:2], (200, "no-store"))
        self.assertEqual(self.facts()[2], changed)

    def test_an_engine_that_never_answered(self):
        self.engine.down = True
        status, _cache, answer = self.facts()
        self.assertEqual((status, answer), (502, {"error": "The engine did not answer."}))

    def test_a_wrong_key_is_no_answer(self):
        self.engine.key = "another"
        self.assertEqual(self.facts()[0], 502)


if __name__ == "__main__":
    unittest.main()
