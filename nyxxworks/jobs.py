"""The job queue: one thing at a time on the graphics card, the rest waiting in order.

A job is asked for by the page and done by a worker thread. The page asks how far it got
and may cancel it: a waiting job is simply dropped, a running one is told to stop and ends
after the picture being made.
"""
import threading
import time
import traceback
import uuid
from typing import Any, Callable, Dict, List, Optional

KEEP = 30  # finished jobs remembered, for the page to show what happened


class Job(object):
    def __init__(self, kind, request, total):
        # type: (str, Dict[str, Any], int) -> None
        self.id = uuid.uuid4().hex
        self.kind = kind
        self.request = request
        self.total = int(total)
        self.done = 0
        self.state = "waiting"   # waiting, running, done, failed, cancelled
        self.error = ""
        self.created = time.time()
        self.pictures = []       # type: List[str]  # ids of the pictures made so far
        self.stop = False

    def describe(self, part=0.0):
        # type: (float) -> Dict[str, Any]
        progress = 1.0 if self.state == "done" else (self.done + max(0.0, min(1.0, part))) / max(1, self.total)
        return {"id": self.id, "kind": self.kind, "state": self.state, "total": self.total, "done": self.done,
                "progress": round(min(1.0, progress), 4), "error": self.error, "pictures": list(self.pictures),
                "sheet": self.request.get("sheet", ""), "label": self.request.get("label", ""),
                "current": self.request.get("current", ""),
                # A run of card pictures names its cards, for the tiles to say which are waiting.
                "cards": list(self.request.get("cards") or []) if self.kind == "card_pictures" else []}


class Queue(object):
    def __init__(self, run, part=None, interrupt=None):
        # type: (Callable[[Job], None], Optional[Callable[[], float]], Optional[Callable[[], None]]) -> None
        """run(job) does a job and raises on failure. part() tells how far the picture being
        made has got, 0 to 1. interrupt() asks the host to stop the picture being made."""
        self._run = run
        self._part = part or (lambda: 0.0)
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
                self._worker = threading.Thread(target=self._work, name="nyxxworks-queue", daemon=True)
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
        return [job.describe(part if job.state == "running" else 0.0) for job in jobs]

    def busy(self):
        with self._lock:
            return any(job.state in ("waiting", "running") for job in self._jobs)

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

    def _work(self):
        while True:
            job = self._next()
            if job is None:
                return
            try:
                self._run(job)
                job.state = "cancelled" if job.stop and job.done < job.total else "done"
            except Exception as error:  # a failed job must not take the queue down with it
                traceback.print_exc()
                job.error = "%s: %s" % (type(error).__name__, error)
                job.state = "failed"
