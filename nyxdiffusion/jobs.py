"""The job queue: one thing at a time on the graphics card, the rest waiting in order.

A job is asked for by the page and done by a worker thread. The page asks how far it got
and may cancel it: a waiting job is simply dropped, a running one is told to stop and ends
after the picture being made.

A yielding job (a run of card pictures) lets the jobs asked meanwhile go first: between two of
its steps it calls Queue.let_others_go(), is "paused" while they run, and then goes on.

In the app the line is kept by the app's server (app/server/src/jobs.rs): ServerQueue has the
same methods, asks the server for the next job and tells it how each ended. Queue, the line in
this process, is for the engine run alone (tests, scripts).
"""
import errno
import json
import re
import threading
import time
import traceback
import urllib.error
import urllib.request
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple

KEEP = 30  # finished jobs remembered, for the page to show what happened
YIELDING = ("card_pictures", "go_on", "prepare", "turbo")  # kinds that let the jobs asked meanwhile go first
# The app's server that keeps the line, and the key it takes: (address, key), set by the engine
# from NYXD_SERVER before the routes are made; None runs the line in this process.
SERVER = None  # type: Optional[Tuple[str, str]]
WORKER_KEY_HEADER = "x-nyxd-worker-key"
# The server is on this machine: no proxy of the environment stands between.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


# A model file the engine could not read, as comfy.utils says it.
_DAMAGED = re.compile(r"File path: (.+?)\s*\n\s*The safetensors file is corrupt")


# The graphics card out of memory, as torch and the core say it: also in an error raised again with their words.
_MEMORY = re.compile(r"(?:torch\.)?(?:cuda\.)?(?:OutOfMemoryError\b|(?:CUDA|HIP|XPU|MPS backend|CUDA error:) out of memory|Allocation on device)", re.I)
# What can be done about it, by the kind of the job: only what its own station has.
_DRAWN = ("sheet", "like", "matrix", "go_on", "card_pictures")


def out_of_memory(error):
    # type: (BaseException) -> bool
    return type(error).__name__ == "OutOfMemoryError" or bool(_MEMORY.match(str(error)))


def _memory_said(kind):
    # type: (str) -> str
    if kind in _DRAWN:
        return "The graphics card ran out of memory. Try a smaller size, a smaller batch size or a lighter model."
    if kind == "finish":
        return "The graphics card ran out of memory. Turn on Tiled Hires fix, or choose a smaller Upscale by."
    return "The graphics card ran out of memory. Close other programs that use it, or choose a lighter model."


def worded(error, kind=""):
    # type: (BaseException, str) -> str
    """What the page is told of an error. A RuntimeError is raised here with a sentence for a person:
    that sentence alone, as the page translates it by its words. Any other kind is named, as its
    text alone often says little (KeyError: 'model'), and so is one with no text."""
    if isinstance(error, SystemExit):
        return "The code of an add-on or a library asked the engine to end. The engine goes on, this job does not."
    if out_of_memory(error):
        return _memory_said(kind)
    said = str(error)
    damaged = _DAMAGED.search(said)
    if damaged:
        return "The file “%s” is damaged or was not downloaded whole. Download it again." % re.split(r"[\\/]", damaged.group(1))[-1]
    return said if type(error) is RuntimeError and said else "%s: %s" % (type(error).__name__, said)


class Job(object):
    def __init__(self, kind, request, total):
        # type: (str, Dict[str, Any], int) -> None
        self.id = uuid.uuid4().hex
        self.kind = kind
        self.request = request
        self.total = int(total)
        self.done = 0
        self.state = "waiting"   # waiting, running, paused, done, failed, cancelled
        self.error = ""
        self.created = time.time()
        self.pictures = []       # type: List[str]  # ids of the pictures made so far
        self.stop = False
        # What the job has to say when it is done, besides its pictures: for a finish in tiles,
        # {"plain": n, "why": [...]}, the pictures finished the plain way and why.
        self.notes = {}  # type: Dict[str, Any]

    def describe(self, part=0.0, steps=(0, 0), stage=("", None)):
        # type: (float, Tuple[int, int], Tuple[str, Optional[float]]) -> Dict[str, Any]
        # Those that failed are behind it too; one left out is taken off the total.
        behind = self.done + int(self.notes.get("failed", 0))
        progress = 1.0 if self.state == "done" else (behind + max(0.0, min(1.0, part))) / max(1, self.total)
        # The step the picture being made is on, only while the host counts them.
        counted = {"step": int(steps[0]), "steps": int(steps[1])} if steps[1] else {}
        # What it is doing and how much of that is done (stages.py), while the host says it.
        doing = {"stage": stage[0]} if stage[0] else {}  # type: Dict[str, Any]
        if stage[0] and stage[1] is not None:
            doing["share"] = round(stage[1], 4)
        return {"id": self.id, "kind": self.kind, "state": self.state, "total": self.total, "done": self.done,
                "progress": round(min(1.0, progress), 4), "error": self.error, "pictures": list(self.pictures),
                "sheet": self.request.get("sheet", ""), "label": self.request.get("label", ""),
                "current": self.request.get("current", ""), "currentCategory": self.request.get("current_category", ""),
                "each": self.request.get("each", 0), "notes": dict(self.notes),
                # A finish says whether it goes over the pictures in tiles, for the page's job line.
                "tiles": self.kind == "finish" and bool((self.request.get("how") or {}).get("tiles")),
                # A run of card pictures names its cards, for the tiles to say which are waiting.
                "cards": list(self.request.get("cards") or []) if self.kind == "card_pictures" else [], **counted, **doing}


class Queue(object):
    def __init__(self, run, part=None, interrupt=None, steps=None, stage=None):
        # type: (Callable[[Job], None], Optional[Callable[[], float]], Optional[Callable[[], None]], Optional[Callable[[], Tuple[int, int]]], Optional[Callable[[], Tuple[str, Optional[float]]]]) -> None
        """run(job) does a job and raises on failure. part() tells how far the picture being
        made has got, 0 to 1; steps() the step it is on and of how many; stage() what is being done (stages.py). interrupt() asks the host to stop the picture being made."""
        self._run = run
        self._part = part or (lambda: 0.0)
        self._steps = steps or (lambda: (0, 0))
        self._stage = stage or (lambda: ("", None))
        self._interrupt = interrupt or (lambda: None)
        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        self._jobs = []      # type: List[Job]  # every job, oldest first
        self._worker = None  # type: Optional[threading.Thread]

    def submit(self, kind, request, total):
        # type: (str, Dict[str, Any], int) -> Dict[str, Any]
        job = Job(kind, request, total)
        with self._wake:
            self._jobs.append(job)
            finished = [entry for entry in self._jobs if entry.state in ("done", "failed", "cancelled")]
            for old in finished[:-KEEP]:
                self._jobs.remove(old)
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._work, name="nyxdiffusion-queue", daemon=True)
                self._worker.start()
            self._wake.notify()
        return job.describe()

    def cancel(self, job_id):
        # type: (str) -> Optional[Dict[str, Any]]
        with self._lock:
            job = next((entry for entry in self._jobs if entry.id == job_id), None)
            if job is None:
                return None
            if job.state == "waiting":
                job.state = "cancelled"
                return job.describe()
            if job.state == "paused":
                # It ends when the jobs it let go first are done, making nothing more.
                job.stop = True
                return job.describe()
            running = job.state == "running"
            if running:
                job.stop = True
        if running:
            self._interrupt()
        return job.describe()

    def get(self, job_id):
        # type: (str) -> Optional[Job]
        """A remembered job by its id, or None."""
        with self._lock:
            return next((entry for entry in self._jobs if entry.id == job_id), None)

    def state(self):
        # type: () -> List[Dict[str, Any]]
        """Every remembered job, oldest first."""
        with self._lock:
            jobs = list(self._jobs)
        part = self._part() if any(job.state == "running" for job in jobs) else 0.0
        steps = self._steps() if part else (0, 0)
        return [job.describe(part, steps, self._stage()) if job.state == "running" else job.describe() for job in jobs]

    def busy(self):
        with self._lock:
            return any(job.state in ("waiting", "running", "paused") for job in self._jobs)

    def in_use(self):
        """Every text the jobs that wait or run were asked for with: the ids of what they take are among them."""
        def texts(value):
            if isinstance(value, str):
                yield value
            elif isinstance(value, (dict, list, tuple)):
                for one in value.values() if isinstance(value, dict) else value:
                    for text in texts(one):
                        yield text
        with self._lock:
            return set(text for job in self._jobs if job.state in ("waiting", "running", "paused") for text in texts(job.request))

    def changed(self, job):
        # type: (Job) -> None
        """A finished job's pictures changed (a take-back): nothing to tell here."""

    def live(self):
        # type: () -> List[Dict[str, Any]]
        """The jobs being run now, as they are."""
        return [job for job in self.state() if job["state"] in ("running", "paused")]

    def stop(self, job_id, interrupt):
        # type: (str, bool) -> Optional[Dict[str, Any]]
        """The server's cancel of a job this process runs: told to stop, interrupted when running."""
        return self.cancel(job_id)

    def _next(self):
        """The oldest waiting job, marked as running; waits for one. None ends the worker."""
        with self._wake:
            idle = False
            while True:
                job = next((entry for entry in self._jobs if entry.state == "waiting"), None)
                if job is not None:
                    job.state = "running"
                    return job
                if idle:
                    # Nothing for a while: the thread ends. It says so under the lock, so a job
                    # submitted at this very moment starts a new thread and is not left waiting.
                    self._worker = None
                    return None
                idle = not self._wake.wait(timeout=30)

    def let_others_go(self, job):
        # type: (Job) -> bool
        """Called by a yielding job between two of its steps, on the worker thread: every job
        waiting that does not yield itself runs now, in its order, while this one is "paused".
        Returns whether any ran."""
        ran = False
        while True:
            with self._lock:
                other = None if job.stop else next(
                    (entry for entry in self._jobs if entry.state == "waiting" and entry.kind not in YIELDING), None)
                if other is None:
                    if job.state == "paused":
                        job.state = "running"
                    return ran
                job.state = "paused"
                other.state = "running"
            self._do(other)
            ran = True

    def others_wait(self, job):
        # type: (Job) -> bool
        """Whether a job waits that let_others_go would run first: asked in the middle of a long step."""
        with self._lock:
            return any(entry.state == "waiting" and entry.kind not in YIELDING for entry in self._jobs)

    def _do(self, job):
        try:
            self._run(job)
            job.state = "cancelled" if job.stop and job.done < job.total else "done"
        except (Exception, SystemExit) as error:  # a failed job must not take the queue down with it
            if job.stop:  # the pass that was cut short says so as an error
                job.state = "cancelled"
            else:
                traceback.print_exc()
                job.error = worded(error, job.kind)
                job.state = "failed"

    def _work(self):
        while True:
            job = self._next()
            if job is None:
                return
            self._do(job)


def make_queue(run, part=None, interrupt=None, steps=None, stage=None):
    """The line the engine uses: the app's server's when SERVER is set, else its own."""
    if SERVER:
        made = ServerQueue(SERVER[0], SERVER[1], run, part, interrupt, steps, stage)
        made.start()  # the jobs left waiting by an engine that stopped are taken at once
        return made
    return Queue(run, part, interrupt, steps, stage)


def _reach(request, timeout):
    # type: (urllib.request.Request, float) -> Dict[str, Any]
    """The JSON answer of the app's server. On a machine with no strength left a connection may not be
    made in its time: nothing was sent then, and it is tried again, as a batch would fail for it."""
    for left in (2, 1, 0):
        try:
            with _OPENER.open(request, timeout=timeout) as answer:
                return json.loads(answer.read().decode("utf-8"))
        except urllib.error.URLError as error:
            if not left or isinstance(error, urllib.error.HTTPError) or getattr(error.reason, "errno", None) != errno.ETIMEDOUT and getattr(error.reason, "winerror", None) != 10060:
                raise
    raise AssertionError("not reached")


def _to_server(described):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """A job's description without its list of cards: the server has that from the request, and with
    thousands of them the description was larger than it takes."""
    return dict((key, value) for key, value in described.items() if key != "cards")


class ServerQueue(object):
    """Queue's methods over the line the app's server keeps. One thread takes the jobs from the
    server one at a time and runs them; the jobs it holds are kept here, as Job objects the
    runs change, and their descriptions go to the server when asked and when they end."""

    def __init__(self, address, key, run, part=None, interrupt=None, steps=None, stage=None):
        # type: (str, str, Callable[[Job], None], Optional[Callable[[], float]], Optional[Callable[[], None]], Optional[Callable[[], Tuple[int, int]]]) -> None
        self._address = address.rstrip("/") + "/nyxdiffusion"
        self._key = key
        self._run = run
        self._part = part or (lambda: 0.0)
        self._steps = steps or (lambda: (0, 0))
        self._stage = stage or (lambda: ("", None))
        self._interrupt = interrupt or (lambda: None)
        self._lock = threading.Lock()
        self._held = []      # type: List[Job]  # taken and not ended, the oldest first
        self._ended = []     # type: List[Job]  # ended here, for get() (a take-back)
        self._untold = []    # type: List[Job]  # ended here, and the server has not heard of it yet
        self._refused = []   # type: List[str]  # ids of those whose end the server would not take
        self._asks = 0       # the number of the last question for work
        self._closed = False
        self._worker = None  # type: Optional[threading.Thread]
        # This engine's run: a new one tells the server the last engine stopped, and the jobs
        # it held fail there.
        self.session = uuid.uuid4().hex

    def start(self):
        """The thread that takes the jobs, from the first job asked on."""
        with self._lock:
            if self._worker is None and not self._closed:
                self._worker = threading.Thread(target=self._work, name="nyxdiffusion-queue", daemon=True)
                self._worker.start()

    def close(self):
        self._closed = True

    def _ask(self, method, path, body=None, timeout=30.0, headers=None):
        # type: (str, str, Any, float, Optional[Dict[str, str]]) -> Dict[str, Any]
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(self._address + path, data=data, method=method, headers=headers or {})
        if data is not None:
            request.add_header("Content-Type", "application/json")
        if self._key:
            request.add_header(WORKER_KEY_HEADER, self._key)
        request.add_header("x-nyxd-engine", self.session)
        return _reach(request, timeout)

    def ask(self, method, path, body=None, timeout=30.0):
        # type: (str, str, Any, float) -> Dict[str, Any]
        """A request of this engine's to the app's server: its JSON answer."""
        return self._ask(method, path, body, timeout)

    def hand(self, path, data, timeout=120.0):
        # type: (str, bytes, float) -> Dict[str, Any]
        """Bytes of this engine's to the app's server (a picture handed over): its JSON answer."""
        request = urllib.request.Request(self._address + path, data=data, method="POST")
        request.add_header("Content-Type", "application/octet-stream")
        if self._key:
            request.add_header(WORKER_KEY_HEADER, self._key)
        request.add_header("x-nyxd-engine", self.session)
        return _reach(request, timeout)

    def submit(self, kind, request, total):
        # type: (str, Dict[str, Any], int) -> Dict[str, Any]
        self.start()
        return self._ask("POST", "/worker/jobs", {"kind": kind, "request": request, "total": int(total)})["job"]

    def cancel(self, job_id):
        # type: (str) -> Optional[Dict[str, Any]]
        try:
            return self._ask("POST", "/jobs/cancel", {"job": job_id})["job"]
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            raise

    def get(self, job_id):
        # type: (str) -> Optional[Job]
        """A job this engine ran or runs, by its id, or None."""
        with self._lock:
            return next((entry for entry in self._held + self._ended if entry.id == job_id), None)

    def state(self):
        # type: () -> List[Dict[str, Any]]
        return self._ask("GET", "/worker/jobs")["jobs"]

    def busy(self):
        with self._lock:
            if self._held:
                return True
        try:
            return bool(self._ask("GET", "/worker/jobs", timeout=5.0)["busy"])
        except Exception:
            return False

    def changed(self, job):
        # type: (Job) -> None
        self._say(job)

    def live(self):
        # type: () -> List[Dict[str, Any]]
        with self._lock:
            held = list(self._held)
        part = self._part() if any(job.state == "running" for job in held) else 0.0
        steps = self._steps() if part else (0, 0)
        return [_to_server(job.describe(part, steps, self._stage()) if job.state == "running" else job.describe()) for job in held]

    def stop(self, job_id, interrupt):
        # type: (str, bool) -> Optional[Dict[str, Any]]
        with self._lock:
            job = next((entry for entry in self._held if entry.id == job_id), None)
            if job is None:
                return None
            job.stop = True
        if interrupt and job.state == "running":
            self._interrupt()
        return job.describe()

    def _take(self, given):
        # type: (Dict[str, Any]) -> Job
        job = Job(given["kind"], given["request"], given["total"])
        job.id = given["id"]
        job.state = "running"
        with self._lock:
            self._held.append(job)
        return job

    def _say(self, job):
        # type: (Job) -> None
        """The job's description to the server: a few tries, as a run's end must not be lost. Not heard
        by then, it is said again before the next question for work."""
        for attempt in range(5):
            if self._told(job):
                return
            time.sleep(0.5 * (attempt + 1))
        with self._lock:
            if job not in self._untold:
                self._untold.append(job)

    def _told(self, job):
        # type: (Job) -> bool
        """Whether the server has answered: nothing more is to be said then. Refused for good (too large, most
        likely), the job is ended there in few words: untold it would stand as running for ever."""
        told = _to_server(job.describe())
        few = {"id": job.id, "kind": job.kind, "state": "failed", "total": job.total, "done": job.done, "progress": told["progress"],
               "sheet": told["sheet"], "label": told["label"], "pictures": told["pictures"][:500], "notes": {},
               "error": "The app did not take the engine's report on this job. What was made is in the library."}
        for said in (told, few):
            try:
                self._ask("POST", "/worker/jobs/%s/said" % job.id, {"job": said})
                return True
            except urllib.error.HTTPError as error:
                if error.code == 404:  # the server no longer remembers it
                    return True
                if error.code >= 500:  # in trouble for now
                    return False
                print("NyxDiffusion: the server refused the end of the job %s: %s" % (job.id, error), flush=True)
            except Exception:
                return False
        with self._lock:
            self._refused.append(job.id)  # named as in these hands, so that it is not made again
        return True

    def _ask_for_work(self, method, path, body=None, timeout=30.0):
        # type: (str, str, Any, float) -> Dict[str, Any]
        """The server's answer with the next job. The question names every job in these hands, those
        whose end the server has not heard of among them: a job it gave that is not named never came
        (its answer was lost), and waits again. Numbered, as a question late on its way knows nothing
        of the jobs given since. No question while an end cannot be told: the answer may take 25
        seconds, and the page would show that job as running all the while."""
        with self._lock:
            untold = list(self._untold)
        told = [job for job in untold if self._told(job)]
        with self._lock:
            self._untold = [job for job in self._untold if job not in told]
            here = ",".join([job.id for job in self._held] + self._refused[-50:])
            if self._untold:
                raise ConnectionError("the server did not hear how a job ended")
        self._asks += 1
        return self._ask(method, path, body, timeout, {"x-nyxd-ask": str(self._asks), "x-nyxd-held": here})

    def _do(self, job):
        # type: (Job) -> None
        try:
            self._run(job)
            job.state = "cancelled" if job.stop and job.done < job.total else "done"
        except (Exception, SystemExit) as error:  # a failed job must not take the queue down with it
            if job.stop:  # the pass that was cut short says so as an error
                job.state = "cancelled"
            else:
                traceback.print_exc()
                job.error = worded(error, job.kind)
                job.state = "failed"
        with self._lock:
            if job in self._held:
                self._held.remove(job)
            self._ended.append(job)
            del self._ended[:-KEEP]
        self._say(job)

    def let_others_go(self, job):
        # type: (Job) -> bool
        """Called by a yielding job between two of its steps: the server names each job asked
        meanwhile that goes first, and it runs here while this one is "paused"."""
        ran = False
        while True:
            try:
                answer = self._ask_for_work("POST", "/worker/jobs/%s/yield" % job.id, {})
            except Exception:
                return ran  # no word from the server: this one goes on
            if answer.get("stop"):
                job.stop = True
            other = answer.get("job")
            if not other:
                if job.state == "paused":
                    job.state = "running"
                return ran
            job.state = "paused"
            self._do(self._take(other))
            ran = True

    def others_wait(self, job):
        # type: (Job) -> bool
        """Queue.others_wait. No word from the server: the step goes on."""
        try:
            jobs = self._ask("GET", "/worker/jobs", timeout=5.0)["jobs"]
        except Exception:
            return False
        return any(entry.get("state") == "waiting" and entry.get("kind") not in YIELDING for entry in jobs)

    def _work(self):
        while not self._closed:
            try:
                given = self._ask_for_work("GET", "/worker/jobs/next", timeout=40.0).get("job")
            except Exception:
                time.sleep(1.0)
                continue
            if given and not self._closed:
                self._do(self._take(given))
