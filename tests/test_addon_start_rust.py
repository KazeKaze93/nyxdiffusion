"""The program started with an add-on that is on and has code in sampling/: the engine and the app's
server as two processes, as the app starts them, and what the server asks the engine for first."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401

from nyxdiffusion import addons  # noqa: E402

CODE = ("def patch(model, settings, ctx):\n    return model\n"
        "def prompt(words, settings, ctx):\n    return words\n")


class StartTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-addon-start-")
        self.data = os.path.join(self.root, "data")
        place = os.path.join(self.data, "addons", "coded")
        os.makedirs(os.path.join(place, "sampling"))
        os.makedirs(os.path.join(self.root, "styles"))
        os.makedirs(os.path.join(self.root, "models", "checkpoints"))
        setting = {"amount": {"default": 1.0, "min": 0.0, "max": 2.0}}
        for name, text in {"nyxdiffusion-addon.json": json.dumps({"id": "coded", "name": "Coded", "api": 1, "permissions": ["code"]}),
                           "sampling/code.py": CODE,
                           "sampling/model.json": json.dumps({"name": "model", "code": "code.py", "settings": setting}),
                           "sampling/words.json": json.dumps({"name": "words", "code": "code.py", "place": "prompt"})}.items():
            with open(os.path.join(place, *name.split("/")), "w", encoding="utf-8", newline="\n") as handle:
                handle.write(text)
        with open(os.path.join(self.data, "addons.json"), "w", encoding="utf-8") as handle:
            json.dump({"version": 1, "on": ["coded"], "trusted": {"coded": addons.code_hash(place)}}, handle)
        self.port, worker = free_port(), free_port()
        env = dict(os.environ, NYXD_WORKER_KEY="k" * 32, NYXD_SERVER="http://127.0.0.1:%d" % self.port)
        quiet = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
        self.started = [
            subprocess.Popen([sys.executable, "-B", "-m", "nyxdiffusion", str(worker), self.data, os.path.join(self.root, "styles"),
                              os.path.join(self.root, "models")], cwd=REPO, env=env, **quiet),
            subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(worker), "--data", self.data, "--code", REPO], env=env, **quiet)]

    def tearDown(self):
        for process in self.started:
            process.kill()
            process.wait()
        shutil.rmtree(self.root, ignore_errors=True)

    def ask(self, path):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), timeout=30) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8") or "null")
        except OSError:
            return 0, None

    def test_addon_013_code_in_sampling_does_not_break_the_next_start(self):
        """[ADDON-013] The functions of the add-on's code went into what the engine tells the
        server, no JSON holds them, and the lists of models and kits, recipes and the taking in of
        files answered "The engine did not answer."."""
        end = time.time() + 90
        while time.time() < end and self.ask("/options")[0] != 200:
            time.sleep(0.2)
        status, options = self.ask("/options")
        self.assertEqual(status, 200, options)
        self.assertEqual([one["name"] for one in options["sampling"] if one.get("addon")], ["coded:model", "coded:words"])
        for path in ("/kits", "/models?kind=checkpoints", "/recipes"):
            status, answer = self.ask(path)
            self.assertEqual(status, 200, "%s: %s" % (path, answer))


if __name__ == "__main__":
    unittest.main()
