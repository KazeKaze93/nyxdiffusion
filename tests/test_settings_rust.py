"""The way of finishing kept in settings.json (POST /finish/settings) is the app's server's
(app/server/src/settings.rs): it answers and writes the file as Works.answer_finish_settings
does, byte for byte, on files of every kind; and it shares the file with the engine, which
writes the last request into it (Works._remember), under settings.json.lock, so neither puts
back what the other has just changed.

The one way the two read a file differently: NaN or Infinity, which Python's json reads and
the server does not. Neither writes them (a cleaned request and a cleaned way of finishing have
none), so only a file changed by hand has them; the server then takes it as empty, as it takes
any file it cannot read.
"""
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest import mock

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from held_lock import hold  # noqa: E402
from test_host_facts import Engine, Host  # noqa: E402
from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_request_rust import Maker, HOSTS  # noqa: E402

from nyxdiffusion import web  # noqa: E402

KEY = "the-key"

# What settings.json may hold when the way of finishing is kept.
FILES = {
    "none": None,
    "empty": b"",
    "a list": b"[1, 2]",
    "a number": b"5",
    "with a BOM": u"﻿{\"prompt\": \"a cat\"}".encode("utf-8"),
    "not UTF-8": b"{\"prompt\": \"\xff\"}",
    "broken": b"{\"prompt\": ",
    "an empty object": b"{}",
    "a request": json.dumps({"prompt": u"кот, \U0001F30A", "negative": "", "width": 896, "cfg": 5.0, "seed": -1,
                             "sampling": {"freeu": {"b1": 1.3}}, "cards": [], "refs": []}, ensure_ascii=False, indent=2).encode("utf-8"),
    "finish first": json.dumps({"finish": {"scale": 2.0}, "prompt": "a", "steps": 25}, indent=2).encode("utf-8"),
    "numbers Python writes its own way": json.dumps({"a": [1e-07, 1e16, -0.0, 123456789012345.6, 2 ** 63, 0.1 + 0.2],
                                                    "finish": None, "b": {}}).encode("utf-8"),
    "written on one line": b'{"prompt":"x","finish":{"own":[]}}',
    "with CRLF": b'{\r\n  "prompt": "x"\r\n}',
    "keys twice": b'{"prompt": "first", "prompt": "second"}',
    "escapes": json.dumps({"prompt": "\"quoted\" \\ \t\n\x01   /"}).encode("utf-8"),
}


def post(port, path, data, origin=True):
    headers = {"Content-Type": "application/json"}
    if origin:
        headers["Origin"] = "http://127.0.0.1:%d" % port
    request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (port, path), data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=60) as answer:
            return answer.status, json.loads(answer.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read() or b"null")


def read(folder):
    try:
        with open(os.path.join(folder, "settings.json"), "rb") as handle:
            return handle.read()
    except FileNotFoundError:
        return None


def steady(folder):
    """The file while another program may be putting a new one in its place (Windows refuses
    to open a file being replaced)."""
    for _ in range(200):
        try:
            return read(folder)
        except PermissionError:
            time.sleep(0.005)
    return read(folder)


def put(folder, data):
    path = os.path.join(folder, "settings.json")
    if data is None:
        if os.path.exists(path):
            os.remove(path)
        return
    with open(path, "wb") as handle:
        handle.write(data)


class SettingsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-settings-")
        self.host = Host()
        # The engine the server asks, and a twin with the same host that answers as the engine did.
        self.served = os.path.join(self.folder, "served")
        self.works = web.Works(self.host, self.served)
        self.twin_folder = os.path.join(self.folder, "twin")
        self.twin = web.Works(self.host, self.twin_folder)
        self.engine = Engine(self.works, KEY)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        self.process = self.start(self.engine.server_address[1])

    def start(self, worker):
        process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(worker), "--data", self.served, "--code", REPO],
                                   env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 60
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=1).close()
                break
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)
        return process

    def tearDown(self):
        self.process.kill()
        self.process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        self.works.library.close()
        self.twin.library.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    def both(self, body, data=None):
        """POST /finish/settings to the server and answer_finish_settings to the twin, from the same file."""
        given = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        for folder in (self.served, self.twin_folder):
            put(folder, data)
        found = post(self.port, "/finish/settings", given)
        try:
            parsed = json.loads(given)
        except ValueError:
            parsed = None
        expected = self.twin.answer_finish_settings(parsed if isinstance(parsed, dict) else {})
        return found, expected

    def test_the_server_keeps_it_as_the_engine_did(self):
        maker = Maker(5, HOSTS["rich"])
        cases = 0
        for label, data in FILES.items():
            for _ in range(12):
                body = {}
                maker.finish(body)
                found, expected = self.both({"how": body} if maker.chance(0.9) else body, data)
                self.assertEqual(found, expected, label)
                self.assertEqual(read(self.served), read(self.twin_folder), "%s: %r" % (label, body))
                cases += 1
        self.assertEqual(cases, 12 * len(FILES))

    def test_a_file_held_for_a_moment_is_read_again(self):
        """[REL-011] `steady` was to try again, and `read` took the refusal for no file."""
        put(self.served, b"{}")
        opened, tries = open, []

        def held(*given, **named):
            tries.append(given)
            if len(tries) < 3:
                raise PermissionError("held")
            return opened(*given, **named)
        with mock.patch("builtins.open", held):
            self.assertEqual(steady(self.served), b"{}")
        self.assertEqual(len(tries), 3)

    def test_what_could_not_be_kept_is_said(self):
        """[SAFE-058] It was answered as kept, and the next start had the settings of before. A Hires fix begins all
        the same, and its answer says so."""
        for folder in (self.served, self.twin_folder):
            put(folder, FILES["a request"])
            os.mkdir(os.path.join(folder, "settings.json.tmp"))
        status, answer = post(self.port, "/finish/settings", b'{"how": {"own": ["scale"], "scale": 3}}')
        self.assertEqual((status, answer), (500, {"error": "The Hires fix settings could not be saved."}))
        self.assertEqual(self.twin.answer_finish_settings({"how": {"own": ["scale"], "scale": 3}}), (status, answer))
        self.assertEqual(read(self.served), FILES["a request"])
        picture = self.works.library.add(Image.new("RGB", (64, 64)), {}, "sheet")["id"]
        self.works.queue.submit = lambda kind, request, total: {"id": "j"}
        self.assertEqual(self.works.answer_finish({"ids": [picture], "how": {"scale": 2}}), (200, {"job": {"id": "j"}, "unkept": True}))
        os.rmdir(os.path.join(self.served, "settings.json.tmp"))
        self.assertEqual(self.works.answer_finish({"ids": [picture], "how": {"scale": 2}}), (200, {"job": {"id": "j"}}))

    def test_bodies_that_are_no_object(self):
        for body in (b"", b"not json", b"[1]", b"null", b"5", b'{"how": 5}', b'{"how": null}', b'{"how": [1]}', b'{"how": "scale"}',
                     u'{"how": {"own": ["scale"], "scale": 2}, "how": {"scale": 3}}'.encode("utf-8")):
            found, expected = self.both(body, FILES["a request"])
            self.assertEqual(found, expected, body)
            self.assertEqual(read(self.served), read(self.twin_folder), body)

    def test_what_is_kept_is_what_the_engine_reads_back(self):
        put(self.served, FILES["a request"])
        status, answer = post(self.port, "/finish/settings", json.dumps({"how": {"own": ["scale", "upscaler"], "scale": 2.25,
                                                                                 "upscaler": "Nearest", "tiles": True}}).encode())
        self.assertEqual(status, 200)
        self.assertEqual(self.works.finish_settings(), answer["finish"])
        self.assertEqual((answer["finish"]["scale"], answer["finish"]["upscaler"], answer["finish"]["tiles"]), (2.25, "Nearest", True))
        # The request was let be.
        self.assertEqual(self.works.settings(), self.works.clean(json.loads(FILES["a request"])))
        self.assertFalse(os.path.exists(os.path.join(self.served, "settings.json.lock")))

    def test_the_engine_no_longer_answers_it(self):
        self.assertNotIn("/finish/settings", [path for _method, path, _kind, _function in web.routes(self.works, {})])

    def test_a_page_of_another_origin_is_refused(self):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/finish/settings" % self.port, data=b'{"how": {}}',
                                         headers={"Origin": "http://example.com"}, method="POST")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=60)
        self.assertEqual(caught.exception.code, 403)
        self.assertIsNone(read(self.served))

    def test_without_the_engine_nothing_is_kept(self):
        """The way of finishing is checked against the host's lists: with no engine to give them
        it is not kept, and the file is let be."""
        self.process.kill()
        self.process.wait()
        self.process = self.start(free_port())
        put(self.served, FILES["a request"])
        status, answer = post(self.port, "/finish/settings", b'{"how": {"scale": 2}}')
        self.assertEqual((status, answer), (502, {"error": "The engine did not answer."}))
        self.assertEqual(read(self.served), FILES["a request"])

    def test_a_lock_held_is_waited_for(self):
        """While another program holds settings.json.lock, the server waits, then writes."""
        put(self.served, FILES["a request"])
        lock = os.path.join(self.served, "settings.json.lock")
        let_go = hold(lock)
        done = []
        thread = threading.Thread(target=lambda: done.append(post(self.port, "/finish/settings", b'{"how": {"scale": 3, "own": ["scale"]}}')))
        thread.start()
        time.sleep(1.0)
        self.assertEqual(done, [])
        self.assertEqual(read(self.served), FILES["a request"])
        let_go()
        thread.join(60)
        self.assertEqual(done[0][0], 200)
        self.assertEqual(json.loads(read(self.served))["finish"]["scale"], 3.0)

    def test_the_engine_waits_for_the_servers_lock_too(self):
        lock = os.path.join(self.served, "settings.json.lock")
        let_go = hold(lock)
        thread = threading.Thread(target=lambda: self.works._remember(request={"prompt": "late"}))
        thread.start()
        time.sleep(1.0)
        self.assertIsNone(read(self.served))
        let_go()
        thread.join(60)
        self.assertEqual(json.loads(read(self.served)), {"prompt": "late"})

    def test_a_sheet_and_the_finishing_panel_at_once(self):
        """The engine keeps requests the whole time the server keeps ways of finishing: at the
        end the file has the last of each. Without the shared lock the engine puts back a way of
        finishing it read before the server's last one."""
        scales = [round(1.0 + n * 0.03, 2) for n in range(40)]
        # A slow engine: between its read of the file and its write a while goes by, inside the lock.
        read_saved = self.works._saved

        def slowly():
            saved = read_saved()
            time.sleep(0.02)
            return saved
        self.works._saved = slowly
        stop, made = threading.Event(), []

        def requests():
            while not stop.is_set():
                self.works._remember(request={"prompt": "request %d" % len(made), "steps": len(made)})
                made.append(1)
                # Both ask for the lock every 10 ms and neither has a place in a queue: writing with no
                # pause the engine kept the server out for up to 5 s, and on a busy computer for longer
                # than the 10 s after which it goes on without the lock.
                time.sleep(0.03)

        engine = threading.Thread(target=requests)
        engine.start()
        try:
            for scale in scales:
                status, answer = post(self.port, "/finish/settings", json.dumps({"how": {"own": ["scale"], "scale": scale}}).encode())
                self.assertEqual((status, answer["finish"]["scale"]), (200, scale))
                # The engine writes a few requests more: each keeps this way of finishing.
                at = len(made)
                while len(made) < at + 3:
                    time.sleep(0.002)
                self.assertEqual(json.loads(steady(self.served))["finish"]["scale"], scale)
        finally:
            stop.set()
            engine.join(60)
        kept = json.loads(read(self.served))
        self.assertGreater(len(made), len(scales))
        self.assertEqual((kept["prompt"], kept["steps"]), ("request %d" % (len(made) - 1), len(made) - 1))
        self.assertEqual(kept["finish"]["scale"], scales[-1])
        self.assertFalse(os.path.exists(os.path.join(self.served, "settings.json.lock")))

if __name__ == "__main__":
    unittest.main()
