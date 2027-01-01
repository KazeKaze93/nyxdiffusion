"""Speech engines whose own code wants other packages than NyxDiffusion's Python has: each is run in
a process of its own by the same Python, so torch is not kept twice. What it lacks are the wheels
of its set (fetched and checked with its weights, kits.json), unpacked once
into <engine folder>/speech/<engine>, and the few functions of the large libraries written small
(speech_engines/stand_in).

The process (speech_engines/run.py) is told a line of JSON for each piece of a text and answers
with lines; the sound comes as a file of plain numbers. It lives until another kind of work needs
the graphics card (let_go) or NyxDiffusion ends: its input closes then. Stopping ends it at once."""

import json
import os
import queue
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import zipfile
from typing import Any, Callable, Dict, List, Optional

from .speech import evened, listened, pieces

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "speech_engines")
MARK = "unpacked.txt"
PACKED = (".whl", ".zip", ".tar.gz")
HEARD = 24000          # the rate a sample is handed on with
HEARING = 16000        # the rate a sound is handed on with to one that writes down what is said
HEARS = 1800           # the most seconds of it
LOADING = 900          # the most seconds an engine may say nothing: a cold disk, the first run on a card


def unpacked(packages, site):
    # type: (str, str) -> str
    """The folder of the files of the wheels and other archives, unpacked anew when they are not those it was made of."""
    wheels = sorted(name for name in os.listdir(packages) if name.endswith(PACKED)) if os.path.isdir(packages) else []
    told = "\n".join("%s %d" % (name, os.path.getsize(os.path.join(packages, name))) for name in wheels)
    mark = os.path.join(site, MARK)
    try:
        with open(mark, encoding="utf-8") as opened:
            if opened.read() == told:
                return site
    except OSError:
        pass
    fresh = site + ".new"
    for old in (fresh, site):
        if os.path.isdir(old):
            shutil.rmtree(old)
    os.makedirs(fresh)
    for name in wheels:
        path = os.path.join(packages, name)  # either way no file gets outside the folder
        if name.endswith(".tar.gz"):
            with tarfile.open(path) as archive:
                archive.extractall(fresh, filter="data")
        else:
            with zipfile.ZipFile(path) as archive:
                archive.extractall(fresh)
    with open(os.path.join(fresh, MARK), "w", encoding="utf-8", newline="") as opened:
        opened.write(told)
    os.rename(fresh, site)
    return site


class Speaker(object):
    """One engine at work. `folder`: its files; `packages`: its wheels, unpacked to `site`."""

    def __init__(self, engine, folder, packages, site, device, native=None):
        # type: (str, str, str, str, str, Optional[Dict[str, Any]]) -> None
        self.family, self.rate, self.folder = engine, 0, folder
        self.lines = queue.Queue()  # type: Any
        roads = [unpacked(packages, site), os.path.join(HERE, "stand_in")]
        # Nothing is asked of the network: all it needs is in its folder.
        environment = dict(os.environ, PYTHONPATH=os.pathsep.join(roads), PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1",
                           HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", USE_HUB_KERNELS="0", HF_HUB_DISABLE_TELEMETRY="1")
        flags = 0x08000000 if os.name == "nt" else 0  # no console window
        self.process = subprocess.Popen([sys.executable, "-B", "-W", "ignore", os.path.join(HERE, "run.py"), engine, folder, device] + ([json.dumps(native)] if native else []),
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=environment, creationflags=flags)
        reader = threading.Thread(target=self._read, daemon=True)
        reader.start()

    def _read(self):
        for line in iter(self.process.stdout.readline, b""):
            self.lines.put(line)
        self.lines.put(None)

    def alive(self):
        return self.process.poll() is None

    def close(self):
        # type: () -> None
        if self.alive():
            self.process.kill()
        self.process.wait()
        for pipe in (self.process.stdin, self.process.stdout):
            try:
                pipe.close()
            except OSError:  # what was not said to it is lost with it
                pass

    def _answer(self, stopped):
        # type: (Callable[[], bool]) -> Optional[Dict[str, Any]]
        """Its next line; None when stopped, and it is ended then: no engine can be asked to stop."""
        waited = 0.0
        while True:
            if stopped():
                self.close()
                return None
            try:
                line = self.lines.get(timeout=0.2)
            except queue.Empty:
                waited += 0.2
                if waited > LOADING:
                    self.close()
                    raise RuntimeError("The speech engine did not answer for %d minutes and was ended." % (LOADING // 60))
                continue
            if line is None:
                self.close()
                raise RuntimeError("The speech engine stopped unexpectedly, perhaps out of memory. See the engine's log for details.")
            answer = json.loads(line.decode("utf-8"))
            if answer.get("error"):
                raise RuntimeError(answer["error"])
            return answer

    def ready(self, stopped):
        # type: (Callable[[], bool]) -> bool
        """Waits until the model is loaded; False when stopped."""
        if self.rate:
            return True
        try:
            answer = self._answer(stopped)
        except RuntimeError:
            self.close()
            raise
        if answer is None:
            return False
        self.rate = int(answer["rate"])
        return True

    def say(self, request, sample, stopped, said=lambda share: None):
        # type: (Dict[str, Any], Optional[str], Callable[[], bool], Callable[[float], None]) -> Optional[Dict[str, Any]]
        """A text said piece by piece; `sample` is a file. None when stopped."""
        import numpy as np
        import torch

        whole_text = bool(request.get("seconds"))  # a sound told in words, not a text said
        parts = [(request["prompt"], 0.0)] if whole_text else pieces(request["prompt"])
        waves, unended, whole, done = [], 0, sum(len(part) for part, _ in parts), 0  # type: List[Any], int, int, int
        with tempfile.TemporaryDirectory(prefix="nyxd-speech-") as scratch:
            out = os.path.join(scratch, "piece.f32")
            heard = ""
            if sample:
                heard = os.path.join(scratch, "sample.f32")  # its rate, then the sound (speech_engines/sound.py)
                np.concatenate([np.array([HEARD], dtype=np.float32), listened(sample, HEARD).numpy()]).astype(np.float32).tofile(heard)
            for number, (part, pause) in enumerate(parts):
                ask = {"text": part, "seed": (int(request["seed"]) + number * 7919) % 2 ** 31, "steps": request.get("steps") or 0, "sample": heard,
                       "words": request.get("words") or "", "voice": request.get("voice") or "", "speaker": request.get("speaker") or "",
                       "language": request.get("language") or "", "seconds": request.get("seconds") or 0, "out": out}
                try:
                    self.process.stdin.write((json.dumps(ask) + "\n").encode("utf-8"))
                    self.process.stdin.flush()
                except OSError:
                    pass  # it has ended: the answer says so
                answer = self._answer(stopped)
                if answer is None:
                    return None
                unended += int(bool(answer.get("unended")))
                self.rate = int(answer.get("rate") or self.rate)  # some know it only by their first sound
                wave = torch.from_numpy(np.fromfile(out, dtype=np.float32))
                if not wave.shape[0] or not bool(torch.isfinite(wave).all()):
                    raise RuntimeError("The speech engine gave no sound for this part: “%s”." % part[:60])
                waves.append(wave / max(1.0, float(wave.abs().max())) if whole_text else evened(wave, self.rate))
                if number < len(parts) - 1:
                    waves.append(torch.zeros(int(pause * self.rate)))
                done += len(part)
                said(done / float(whole))
        return {"wave": torch.cat(waves)[None], "unended": unended}

    def hear(self, path, stopped, language=""):
        # type: (str, Callable[[], bool], str) -> Optional[Dict[str, Any]]
        """What is said in a file, HEARS seconds of it at most: {"text", "language", "words"}. None when stopped."""
        import numpy as np

        with tempfile.TemporaryDirectory(prefix="nyxd-speech-") as scratch:
            heard = os.path.join(scratch, "heard.f32")
            try:
                wave = listened(path, HEARING, HEARS)
            except RuntimeError:
                raise RuntimeError("Nothing is said in this sound.")
            np.concatenate([np.array([HEARING], dtype=np.float32), wave.numpy()]).astype(np.float32).tofile(heard)
            self.process.stdin.write((json.dumps({"hear": heard, "seed": 0, "language": language}) + "\n").encode("utf-8"))
            self.process.stdin.flush()
            return self._answer(stopped)
