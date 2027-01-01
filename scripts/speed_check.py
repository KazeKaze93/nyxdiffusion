"""How fast the server answers on a library of 100 000 pictures, beside what it may take. Run by hand before a
release, on a computer with nothing else at work; no part of the tests, where a busy moment would fail it.

    python scripts/speed_make.py FOLDER 100000
    (cd app/server && cargo build --release --locked --bins)
    python scripts/speed_check.py FOLDER [--server PROGRAM] [--code FOLDER] [--times N]

--server and --code: another version's, such as its `..._server_windows-x64.zip` unpacked, to put the two side by
side. The limits are our own numbers with room, of the computer named
below: on another one compare two versions instead. A few pictures of the library are marked and deleted by each run.
"""
import argparse
import json
import os
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WINDOWS = os.name == "nt"
PORT, WORKER = 7981, 7982
# Half as much again as 0.2.1 took on 100 000 pictures on a Windows 11 computer, 2027-01-01, and no less than 60 ms:
# the clock of a short answer goes by steps of 15.
LIMITS = {
    "start, until the library answers": 4500, "memory, server": 1100, "memory, engine": 1250, "the newest pictures": 60, "the hundredth page": 60, "a common word": 200,
    "a rare word": 60, "one checkpoint": 75, "by the size of the file": 320, "all batches": 160, "statistics": 560, "after ten changes by the engine": 60, "mark one": 165, "delete one": 100,
}


class Measured(object):
    def __init__(self, folder, server, code, times):
        self.data, self.times, self.found = os.path.join(folder, "data"), times, []
        env = dict(os.environ, NYXD_WORKER_KEY="k" * 64, NYXD_SERVER="http://127.0.0.1:%d" % PORT, NYXD_BIN=os.path.join(folder, "bin"), PYTHONPATH=code)
        styles, models = os.path.join(folder, "styles"), os.path.join(folder, "models")
        self.log = tempfile.TemporaryFile()
        self.began = time.perf_counter()
        # The fake host: no model is loaded, and what is measured asks it nothing.
        self.engine = subprocess.Popen([sys.executable, "-B", "-m", "nyxdiffusion", str(WORKER), self.data, styles, models], cwd=code, env=env, stdout=self.log, stderr=self.log)
        self.server = subprocess.Popen([server, "--port", str(PORT), "--worker", str(WORKER), "--data", self.data, "--code", code, "--styles", styles], env=env, stdout=self.log, stderr=self.log)

    def close(self):
        for one in (self.server, self.engine):
            if WINDOWS:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(one.pid)], capture_output=True)
            one.kill()
            one.wait()
        self.log.close()

    def ask(self, path, body=None):
        """(milliseconds, answer)"""
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/%s" % (PORT, path), data=None if body is None else json.dumps(body).encode("utf-8"),
                                         headers={"Content-Type": "application/json"})
        began = time.perf_counter()
        with urllib.request.urlopen(request, timeout=300) as answer:
            read = answer.read()
        return (time.perf_counter() - began) * 1000, json.loads(read)

    def started(self):
        while True:
            for one in (self.server, self.engine):
                if one.poll() is not None:
                    self.log.seek(0)
                    sys.exit("a program ended by itself:\n" + self.log.read().decode("utf-8", "replace")[-3000:])
            try:
                self.ask("library")
                return self.keep("start, until the library answers", [(time.perf_counter() - self.began) * 1000], "ms")
            except OSError:
                time.sleep(0.02)

    def keep(self, name, values, unit="ms"):
        middle, limit = statistics.median(values), LIMITS.get(name)
        over = limit is not None and middle > limit
        self.found.append(over)
        print("%-36s %7.0f  worst %7.0f  limit %6s %s%s" % (name, middle, max(values), "-" if limit is None else limit, unit, "  OVER" if over else ""), flush=True)

    def many(self, name, path, body=None, before=None):
        """`body` may make a new one each time. The first answer, which fills what is kept between questions, is not counted."""
        values = []
        for _ in range(self.times + 1):
            if before:
                before()
            values.append(self.ask(path, body() if callable(body) else body)[0])
        self.keep(name, values[1:])

    def memory(self, process):
        """Megabytes of a process with what it started: a venv's python.exe only starts the real one."""
        if WINDOWS:
            said = subprocess.run(["powershell", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | ? { $_.ProcessId -eq %d -or $_.ParentProcessId -eq %d } | %% { $_.WorkingSetSize }"
                                   % (process.pid, process.pid)], capture_output=True, text=True).stdout.split()
            return max(map(int, said)) / 2 ** 20
        with open("/proc/%d/statm" % process.pid) as handle:
            return int(handle.read().split()[1]) * os.sysconf("SC_PAGE_SIZE") / 2 ** 20

    def run(self):
        self.started()
        self.keep("memory, server", [self.memory(self.server)], "MB")
        self.keep("memory, engine", [self.memory(self.engine)], "MB")
        search = "library/search"
        self.many("the newest pictures", search, {"limit": 60})
        self.many("the hundredth page", search, {"limit": 60, "offset": 6000})
        self.many("a common word", search, {"words": "lamp", "limit": 60})
        self.many("a rare word", search, {"words": "zeppelin", "limit": 60})
        self.many("one checkpoint", search, {"model": "model_3.safetensors", "limit": 60})
        self.many("by the size of the file", search, {"sort": "size", "limit": 60})
        self.many("all batches", "library")
        self.many("statistics", "stats")
        db = sqlite3.connect(os.path.join(self.data, "library.db"), timeout=30, isolation_level=None)
        ids = [row[0] for row in db.execute("SELECT id FROM records WHERE gone = 0 ORDER BY seq DESC LIMIT 400")]

        def ten():
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE counter SET rev = rev + 1")
            db.executemany("UPDATE records SET rev = (SELECT rev FROM counter) WHERE id = ?", [(one,) for one in ids[:10]])
            db.execute("COMMIT")

        self.many("after ten changes by the engine", "picture/versions?id=" + ids[0], before=ten)
        self.many("mark one", "mark", lambda: {"id": ids.pop(), "picked": True})
        self.many("delete one", "library/delete", lambda: {"ids": [ids.pop()], "sure": True, "forever": True})
        db.close()
        return any(self.found)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder")
    parser.add_argument("--server", default=os.path.join(ROOT, "app", "server", "target", "release", "nyxd-serve" + (".exe" if WINDOWS else "")))
    parser.add_argument("--code", default=ROOT)
    parser.add_argument("--times", type=int, default=15)
    given = parser.parse_args()
    measured = Measured(os.path.abspath(given.folder), os.path.abspath(given.server), os.path.abspath(given.code), given.times)
    try:
        over = measured.run()
    finally:
        measured.close()
    sys.exit("slower than it may be" if over else 0)
