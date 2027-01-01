"""launch.py, NyxDiffusion without its window: what it fetches is checked and never leaves half a
server behind, what it starts ends with it; and the archive app/scripts/pack-server.mjs makes for
it. Nothing comes from the network, and the server and the engine are small stand-ins."""
import contextlib
import functools
import http.server
import io
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import threading
import time
import unittest
import zipfile
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import launch  # noqa: E402

NODE = shutil.which("node")
# Answers as the engine does, and writes down what it was started with.
ENGINE = """
import http.server, json, os, sys
port = int(sys.argv[sys.argv.index('--port') + 1])
data = sys.argv[sys.argv.index('--data') + 1]
if os.path.exists(os.path.join(data, 'break')):
    sys.exit(7)
with open(os.path.join(data, 'engine.json'), 'w') as handle:
    json.dump({'args': sys.argv[1:], 'pid': os.getpid(), 'env': dict(os.environ)}, handle)
class Answer(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.headers.get('x-nyxd-worker-key') == os.environ['NYXD_WORKER_KEY'] else 403)
        self.end_headers()
    def log_message(self, *_):
        pass
http.server.HTTPServer(('127.0.0.1', port), Answer).serve_forever()
"""
SERVER = """
import json, os, sys, time
with open(os.path.join(sys.argv[sys.argv.index('--data') + 1], 'server.json'), 'w') as handle:
    json.dump({'args': sys.argv[1:], 'pid': os.getpid(), 'env': dict(os.environ)}, handle)
time.sleep(600)
"""


def alive(pid):
    if os.name == "nt":
        return str(pid) in subprocess.run(["tasklist", "/FI", "PID eq %d" % pid, "/NH"], capture_output=True, text=True, errors="replace").stdout
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


class LaunchCase(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-launch-")
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.engine_dir = os.path.join(self.folder, "Engine")
        self.number = launch.version()

    def write(self, name, text):
        path = os.path.join(self.folder, *name.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        return path

    def archive(self, name=None, entries=None):
        """An archive as a release has it, with a server that is only a file."""
        path = os.path.join(self.folder, "served", "v%s" % self.number, name or launch.archive_name(self.number))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        entries = entries or {os.path.basename(launch.server_in("")): "program", "nyxdiffusion/engine.py": ENGINE}
        if path.endswith(".zip"):
            with zipfile.ZipFile(path, "w") as made:
                for one, text in entries.items():
                    made.writestr(one, text)
        else:
            with tarfile.open(path, "w:gz") as made:
                for one, text in entries.items():
                    info = tarfile.TarInfo(one)
                    info.size, info.mode = len(text.encode()), 0o755
                    made.addfile(info, io.BytesIO(text.encode()))
        return path


class FetchTest(LaunchCase):
    def setUp(self):
        super().setUp()
        served = os.path.join(self.folder, "served")
        os.makedirs(served)

        class Quiet(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *_):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=served))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        change = mock.patch.object(launch, "RELEASES", "http://127.0.0.1:%d" % server.server_port)
        change.start()
        self.addCleanup(change.stop)
        self.path = self.archive()

    def sums(self, wrong=False):
        made = "0" * 64 if wrong else launch.sum_of(self.path)
        self.write("served/v%s/SHA256SUMS" % self.number, "%s  latest.json\n%s  %s\n" % ("1" * 64, made, os.path.basename(self.path)))

    def fetch(self, given=""):
        with contextlib.redirect_stdout(io.StringIO()):
            return launch.fetched(self.engine_dir, given)

    def servers(self):
        folder = os.path.join(self.engine_dir, "server")
        return sorted(os.listdir(folder)) if os.path.isdir(folder) else []

    def test_the_server_of_this_version_is_fetched_once(self):
        self.sums()
        folder = self.fetch()
        self.assertTrue(launch.is_whole(folder))
        self.assertEqual(self.servers(), [self.number])
        # Nothing is asked for again: the release may be gone.
        shutil.rmtree(os.path.join(self.folder, "served"))
        self.assertEqual(self.fetch(), folder)

    def test_the_server_before_goes_only_when_the_new_one_is_whole(self):
        old = self.write("Engine/server/0.0.1/whole", "0.0.1")
        self.sums(wrong=True)
        with self.assertRaisesRegex(launch.Trouble, "not the file of the release"):
            self.fetch()
        self.assertTrue(os.path.isfile(old))
        self.assertEqual(self.servers(), ["0.0.1"])
        self.sums()
        self.fetch()
        self.assertEqual(self.servers(), [self.number])

    def files(self, folder):
        found = {}
        for where, _, names in os.walk(folder):
            for name in names:
                with open(os.path.join(where, name), "rb") as handle:
                    found[os.path.relpath(os.path.join(where, name), folder)] = handle.read()
        return found

    def test_the_copy_that_runs_stays_whole(self):
        """[LAUNCH-002] --from with the version that runs deleted its files up to the program that
        is held, and the page and the engine were gone from under it."""
        folder = self.fetch(self.path)
        program = launch.server_in(folder)
        windows = os.name == "nt"
        shutil.copyfile(os.path.join(os.environ["SystemRoot"], "System32", "cmd.exe") if windows else "/bin/sh", program)
        os.chmod(program, 0o755)
        before = self.files(folder)
        # Its input stays open, so it waits.
        running = subprocess.Popen([program, "/c", "pause"] if windows else [program, "-c", "read x"], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
        try:
            with self.assertRaises(launch.Trouble) as told:
                self.fetch(self.path)
            self.assertIn("is NyxDiffusion running from it?", str(told.exception))
            self.assertIsNone(running.poll())
            self.assertEqual(self.files(folder), before)
            self.assertEqual(os.listdir(os.path.dirname(folder)), [self.number], "nothing is left beside it")
        finally:
            running.kill()
            running.communicate()
        self.assertEqual(self.fetch(self.path), folder)
        self.assertNotEqual(self.files(folder), before, "stopped, it is replaced")
        self.assertEqual(os.listdir(os.path.dirname(folder)), [self.number])

    def test_the_old_copy_comes_back_when_the_new_one_cannot_take_its_place(self):
        """[LAUNCH-002] Also when the start stopped between the two."""
        folder = self.fetch(self.path)
        before, rename = self.files(folder), os.rename

        def refuses(one, other):
            if one.endswith(".new"):
                raise PermissionError("held")
            rename(one, other)

        with mock.patch.object(launch.os, "rename", refuses), self.assertRaises(launch.Trouble):
            self.fetch(self.path)
        self.assertEqual(self.files(folder), before)
        os.rename(folder, folder + ".old")
        os.remove(self.path)
        self.assertEqual(self.fetch(), folder, "nothing is asked of the net")
        self.assertEqual(self.files(folder), before)

    def test_a_server_unpacked_halfway_is_fetched_anew(self):
        self.write("Engine/server/%s/nyxdiffusion/engine.py" % self.number, "half")
        self.write("Engine/server/%s.new/rest" % self.number, "half")
        self.sums()
        self.assertTrue(launch.is_whole(self.fetch()))
        self.assertEqual(self.servers(), [self.number])

    def test_a_release_without_the_server_is_said(self):
        with self.assertRaisesRegex(launch.Trouble, "is not there"):
            self.fetch()
        self.write("served/v%s/SHA256SUMS" % self.number, "%s  other.exe\n" % ("1" * 64))
        with self.assertRaisesRegex(launch.Trouble, "does not name"):
            self.fetch()
        self.assertEqual(self.servers(), [])

    def test_a_file_of_ones_own_is_taken(self):
        self.assertTrue(launch.is_whole(self.fetch(self.path)))
        with self.assertRaisesRegex(launch.Trouble, "could not be unpacked"):
            self.fetch(self.write("broken.zip" if os.name == "nt" else "broken.tar.gz", "not an archive"))
        # The one that was there stays.
        self.assertEqual(self.servers(), [self.number])

    def test_an_archive_of_something_else_is_refused(self):
        self.path = self.archive(entries={"readme.txt": "x"})
        self.sums()
        with self.assertRaisesRegex(launch.Trouble, "no server in it"):
            self.fetch()
        self.assertEqual(self.servers(), [])


class RunTest(LaunchCase):
    def setUp(self):
        super().setUp()
        self.data = os.path.join(self.folder, "a library")
        os.makedirs(self.data)
        self.write("code/nyxdiffusion/engine.py", ENGINE)
        self.write("code/server.py", SERVER)
        with socket.socket() as one:
            one.bind(("127.0.0.1", 0))
            self.port = one.getsockname()[1]
        # launch.run with a Python script in the server's place.
        self.script = self.write("start.py", textwrap.dedent("""
            import os, sys
            sys.path.insert(0, %r)
            import launch
            real = launch.commands
            def commands(code, args, more, worker):
                server, engine = real(code, args, more, worker)
                return [sys.executable, os.path.join(code, 'server.py')] + server[1:], engine
            launch.commands = commands
            launch.PAUSES = (0.1, 0.1, 0.1)
            launch.fetched = lambda *_: %r
            launch.for_processor = lambda: '--card' not in sys.argv
            sys.exit(launch.main([one for one in sys.argv[1:] if one != '--card']))
        """) % (ROOT, os.path.join(self.folder, "code")))

    def start(self, *more):
        environment = dict(os.environ, HF_TOKEN="secret", UV_BUILD_CONSTRAINT="x", PYTHONPATH=self.folder)
        process = subprocess.Popen([sys.executable, self.script, "--port", str(self.port), "--data", self.data, "--engine-dir", self.engine_dir,
                                    "--models-root", os.path.join(self.folder, "Models"), *more], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=environment)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return process

    def ready(self, process):
        lines = []
        for line in process.stdout:
            lines.append(line)
            if "is ready" in line:
                return line.strip()
        self.fail("".join(lines))

    def seen(self, name):
        # Written while it is read, when the engine starts again.
        for _ in range(50):
            try:
                with open(os.path.join(self.data, name + ".json"), encoding="utf-8") as handle:
                    return json.load(handle)
            except ValueError:
                time.sleep(0.05)
        self.fail(name)

    def gone(self, *pids):
        until = time.monotonic() + 20
        while time.monotonic() < until and any(alive(one) for one in pids):
            time.sleep(0.2)
        return not any(alive(one) for one in pids)

    def test_the_address_is_said_when_the_engine_answers(self):
        process = self.start("--card", "--lowvram")
        # Stability Matrix looks for this line.
        self.assertEqual(self.ready(process), "NyxDiffusion is ready: http://127.0.0.1:%d/" % self.port)
        engine, server = self.seen("engine"), self.seen("server")
        self.assertEqual(engine["args"][-2:], ["--", "--lowvram"])
        self.assertIn(os.path.join(self.folder, "Models"), engine["args"])
        self.assertEqual(engine["env"]["NYXD_SERVER"], "http://127.0.0.1:%d" % self.port)
        self.assertEqual(server["env"]["NYXD_WORKER_KEY"], engine["env"]["NYXD_WORKER_KEY"])
        self.assertEqual(server["args"][server["args"].index("--worker") + 1], engine["args"][engine["args"].index("--port") + 1])
        for one in (engine, server):
            self.assertNotIn("UV_BUILD_CONSTRAINT", one["env"])
            self.assertNotIn("PYTHONPATH", one["env"])
        self.assertIn("HF_TOKEN", server["env"])
        self.assertNotIn("HF_TOKEN", engine["env"])

    def test_nothing_is_left_when_it_is_killed(self):
        process = self.start()
        self.ready(process)
        self.assertEqual(self.seen("engine")["args"][-2:], launch.ON_PROCESSOR)
        pids = self.seen("engine")["pid"], self.seen("server")["pid"]
        self.assertTrue(all(alive(one) for one in pids))
        process.kill()
        self.assertTrue(self.gone(*pids))

    def test_an_engine_that_stops_ends_the_server_and_is_said(self):
        self.write("a library/break", "")
        process = self.start()
        text = process.communicate(timeout=60)[0]
        self.assertEqual(process.returncode, 1)
        self.assertIn("The engine stopped (exit code 7) while starting", text)
        if os.path.exists(os.path.join(self.data, "server.json")):
            self.assertTrue(self.gone(self.seen("server")["pid"]))

    def test_an_engine_that_crashes_is_started_again_three_times(self):
        process = self.start()
        self.ready(process)
        server, before, said = self.seen("server")["pid"], 0, []
        for one in range(4):
            until = time.monotonic() + 30
            while self.seen("engine")["pid"] == before and time.monotonic() < until:
                time.sleep(0.1)
            if one:
                for line in process.stdout:
                    said.append(line)
                    if "answers again" in line:
                        break
            before = self.seen("engine")["pid"]
            self.assertTrue(alive(server))
            os.kill(before, signal.SIGTERM)
        said.append(process.communicate(timeout=60)[0])
        said = "".join(said)
        self.assertEqual(process.returncode, 1)
        self.assertEqual(said.count("Started again in"), 3, said)
        self.assertIn("4 times in a row", said)
        # The page is opened at the first start alone.
        self.assertNotIn("is ready", said)
        self.assertTrue(self.gone(server))

    def test_launch_001_a_connection_to_itself_is_no_answer(self):
        """[LAUNCH-001] While nobody listens on the engine's port, a check of it may get that very
        port for its own end and reads its own request back: launch.py ended with BadStatusLine."""
        with socket.create_server(("127.0.0.1", 0)) as echo:
            def back():
                one = echo.accept()[0]
                with one:
                    one.sendall(one.recv(4096))

            threading.Thread(target=back, daemon=True).start()
            self.assertFalse(launch.answers(echo.getsockname()[1], "key"))
        for _ in range(50):
            # Below what Windows (49152) and Linux (32768) give to outgoing connections.
            self.assertLess(launch.free_port(), 32768)

    def test_what_is_not_known_goes_to_the_core(self):
        args, more = launch.parse(["--lowvram", "--port", "8300", "--reserve-vram", "2", "--", "--port"])
        self.assertEqual(args.port, 8300)
        self.assertEqual(more, ["--lowvram", "--reserve-vram", "2", "--port"])

    def test_a_long_run_counts_the_tries_anew(self):
        self.assertEqual([launch.again(one, 5) for one in range(4)], [1, 2, 3, None])
        self.assertEqual(launch.again(3, launch.RAN_LONG), 1)

    def test_a_port_in_use_is_said_and_not_changed(self):
        with socket.socket() as one:
            one.bind(("127.0.0.1", self.port))
            one.listen()
            process = self.start()
            self.assertIn("Port %d is in use" % self.port, process.communicate(timeout=60)[0])
        self.assertEqual(process.returncode, 1)
        self.assertFalse(os.path.exists(os.path.join(self.data, "engine.json")))


@unittest.skipUnless(NODE, "node is not here")
class PackTest(LaunchCase):
    def setUp(self):
        super().setUp()
        for name in ("app/src-tauri/tauri.conf.json", "app/src-tauri/tauri.linux.conf.json", "app/scripts/pack-server.mjs"):
            with open(os.path.join(ROOT, name), encoding="utf-8") as handle:
                self.write(name, handle.read())
        end = ".exe" if os.name == "nt" else ""
        for name in ["nyxdiffusion/engine.py", "nyxdiffusion/locales/ru.json", "nyxdiffusion/__pycache__/engine.pyc", "ui/dist/index.html", "ui/dist/assets/index.js",
                     "fonts/one.ttf", "styles/README.txt", "LICENSE", "SOURCES.md", "app/core/nodes.py", "app/uv/uv" + end, "app/uv-licenses/LICENSE-MIT",
                     "app/ffmpeg/bin/ffmpeg" + end, "app/python/python.lock", "app/python/python-cpu.lock", "app/python/python-linux.lock", "app/python/python-cpu-linux.lock",
                     "app/server/target/release/nyxd-serve" + end]:
            self.write(name, name)

    def pack(self):
        done = subprocess.run([NODE, os.path.join(self.folder, "app", "scripts", "pack-server.mjs")], capture_output=True, text=True, timeout=120)
        return done.returncode, done.stdout + done.stderr

    def test_what_is_packed_is_what_launch_takes(self):
        code, said = self.pack()
        self.assertEqual(code, 0, said)
        out = os.path.join(self.folder, "app", "src-tauri", "target", "release", "bundle", "server")
        self.assertEqual(os.listdir(out), [launch.archive_name(self.number)])
        with contextlib.redirect_stdout(io.StringIO()):
            folder = launch.fetched(self.engine_dir, os.path.join(out, launch.archive_name(self.number)))
        self.assertTrue(launch.is_whole(folder))
        self.assertFalse(os.path.exists(os.path.join(folder, "nyxdiffusion", "__pycache__")))
        args, _ = launch.parse([])
        for command in launch.commands(folder, args, [], 1):
            for one in command[1:]:
                if one.startswith(folder):
                    self.assertTrue(os.path.exists(one), one)

    def test_a_part_that_is_missing_stops_it(self):
        for name in ("ui/dist/index.html", "app/core/nodes.py"):
            with self.subTest(name):
                os.remove(os.path.join(self.folder, name))
                code, said = self.pack()
                self.assertEqual(code, 1)
                self.assertIn(re.sub("^app/", "", name), said)
                self.write(name, name)


if __name__ == "__main__":
    unittest.main()
