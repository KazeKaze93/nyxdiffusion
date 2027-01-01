"""The job line is kept by the app's server (app/server/src/jobs.rs); the engine takes its jobs
from there (jobs.ServerQueue). Every scenario here is played twice, on the engine's own Queue
and through the server, and the page's view of the line (GET /jobs) must be the same as
Queue.state(), job by job: order, KEEP, cancelling waiting, running and paused jobs, yielding
jobs letting others go first, failures, progress, the extras some kinds describe.
"""
import socket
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
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, free_port, setUpModule  # noqa: E402,F401

from nyxdiffusion import jobs  # noqa: E402

KEY = "the-key"
NO_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def wait_until(test, what="", seconds=60):
    until = time.time() + seconds
    while time.time() < until:
        if test():
            return
        time.sleep(0.02)
    raise AssertionError("waited in vain: " + what)


class Runs(object):
    """The run of every job: a step at a time, each step let through by the test when the job
    is held; yielding kinds let the others go first between steps; one may fail, one may not
    listen to stop."""

    def __init__(self):
        self.queue = None
        self.order = []
        self.held = {}  # label -> Semaphore
        self.part = 0.0
        self.steps = (0, 0)
        self.interrupts = 0

    def hold(self, label):
        self.held[label] = threading.Semaphore(0)

    def let(self, label, steps=1):
        for _ in range(steps):
            self.held[label].release()

    def run(self, job):
        label = job.request["label"]
        self.order.append(label)
        if job.request.get("exit"):
            raise SystemExit(3)
        if job.request.get("fail"):
            raise ValueError("broken " + label)
        for step in range(job.total):
            if job.kind in jobs.YIELDING:
                self.queue.let_others_go(job)
            if job.stop and not job.request.get("deaf"):
                return
            job.request["current"] = "%s step %d" % (label, step)
            held = self.held.get(label)
            if held is not None:
                while not held.acquire(timeout=0.02):
                    if job.stop and not job.request.get("deaf"):
                        return
            job.done += 1
            job.pictures.append("%s-%d" % (label, step))
        job.request["current"] = ""

    def progress(self):
        return self.part

    def counted(self):
        return self.steps

    def interrupt(self):
        self.interrupts += 1


class Local(object):
    """The engine's own line."""

    def __init__(self):
        self.runs = Runs()
        self.queue = jobs.Queue(self.runs.run, self.runs.progress, self.runs.interrupt, self.runs.counted)
        self.runs.queue = self.queue

    def submit(self, kind, request, total):
        return self.queue.submit(kind, request, total)

    def cancel(self, job_id):
        found = self.queue.cancel(job_id)
        return (404, {"error": "There is no such job."}) if found is None else (200, {"job": found})

    def jobs(self):
        return self.queue.state()

    def close(self):
        pass


class Engine(http.server.ThreadingHTTPServer):
    """The two routes the server asks the engine, over the engine's ServerQueue, as web.py has them."""
    daemon_threads = True

    def __init__(self, side):
        self.side = side
        self.stops = []  # (job, interrupt) as the server told them
        self.slow = 0.0
        self.model = "one.safetensors"
        http.server.ThreadingHTTPServer.__init__(self, ("127.0.0.1", 0), EngineHandler)

    def handle_error(self, request, client_address):
        pass  # the server gave up on a slow answer: that is what the test is about


class EngineHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("x-nyxd-worker-key") != KEY:
            return self.answer(403, {})
        time.sleep(self.server.slow)
        if self.path == "/nyxdiffusion/worker/jobs/live":
            queue = getattr(self.server.side, "queue", None)
            return self.answer(200, {"jobs": queue.live() if queue else [], "model": self.server.model})
        self.answer(404, {})

    def do_POST(self):
        if self.headers.get("x-nyxd-worker-key") != KEY:
            return self.answer(403, {})
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.path == "/nyxdiffusion/worker/jobs/stop":
            self.server.stops.append((body.get("job"), body.get("interrupt")))
            return self.answer(200, {"job": self.server.side.queue.stop(body.get("job"), body.get("interrupt") is True)})
        self.answer(404, {})


class Served(object):
    """The line in the app's server, the engine taking its jobs from it."""

    def __init__(self):
        self.runs = Runs()
        self.root = tempfile.mkdtemp(prefix="nyxd-jobs-")
        self.engine = Engine(self)
        threading.Thread(target=self.engine.serve_forever, daemon=True).start()
        self.port = free_port()
        env = dict(os.environ, NYXD_WORKER_KEY=KEY)
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.engine.server_address[1]),
                                         "--data", self.root], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        wait_until(self.up, "the server")
        self.queue = jobs.ServerQueue("http://127.0.0.1:%d" % self.port, KEY, self.runs.run, self.runs.progress, self.runs.interrupt, self.runs.counted)
        self.runs.queue = self.queue

    def up(self):
        try:
            self.ask("GET", "/jobs")
            return True
        except Exception:
            return False

    def ask(self, method, path, body=None, headers=None):
        data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode("utf-8"))
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method,
                                         headers=dict({"Content-Type": "application/json", "Origin": "http://127.0.0.1:%d" % self.port}, **(headers or {})))
        try:
            with NO_PROXY.open(request, timeout=30) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8") or "{}")

    def submit(self, kind, request, total):
        return self.queue.submit(kind, request, total)

    def cancel(self, job_id):
        return self.ask("POST", "/jobs/cancel", {"job": job_id})

    def jobs(self):
        status, answer = self.ask("GET", "/jobs")
        assert status == 200, answer
        return answer["jobs"]

    def close(self):
        self.queue.close()
        self.process.kill()
        self.process.wait()
        self.engine.shutdown()
        self.engine.server_close()
        shutil.rmtree(self.root, ignore_errors=True)


def plain(found):
    """A description with its id put by the job's label, which both sides share.

    What the server alone adds for the list of the queue (its own tests are in jobs.rs) is left out."""
    found = dict(found)
    for own in ("id", "words", "tries", "width", "height", "passed"):
        found.pop(own, None)
    return found


class JobsTest(unittest.TestCase):
    def sides(self):
        for side in (Local(), Served()):
            try:
                with self.subTest(side=type(side).__name__):
                    yield side
            finally:
                side.close()

    def play(self, scenario):
        """The scenario on both sides; what it gives back must be the same."""
        found = {}
        for side in (Local(), Served()):
            try:
                found[type(side).__name__] = scenario(side)
            finally:
                side.close()
        self.assertEqual(json.dumps(found["Served"], sort_keys=True, indent=1), json.dumps(found["Local"], sort_keys=True, indent=1))
        return found["Served"]

    @staticmethod
    def labels(side, state=None):
        return [(one["label"], one["state"]) for one in side.jobs() if state is None or one["state"] == state]

    @staticmethod
    def settled(side, count):
        wait_until(lambda: sum(one["state"] in ("done", "failed", "cancelled") for one in side.jobs()) >= count, "%d finished" % count)

    def test_jobs_run_oldest_first(self):
        def scenario(side):
            for label in ("A", "B", "C"):
                side.submit("sheet", {"label": label, "sheet": "s-" + label}, 2)
            self.settled(side, 3)
            return side.runs.order, [plain(one) for one in side.jobs()]
        order, found = self.play(scenario)
        self.assertEqual(order, ["A", "B", "C"])
        self.assertEqual([(one["state"], one["progress"], one["pictures"]) for one in found],
                         [("done", 1.0, ["A-0", "A-1"]), ("done", 1.0, ["B-0", "B-1"]), ("done", 1.0, ["C-0", "C-1"])])

    def test_thirty_finished_jobs_are_kept_never_a_waiting_one(self):
        def scenario(side):
            for number in range(32):
                side.submit("sheet", {"label": "j%d" % number}, 1)
                wait_until(lambda: ("j%d" % number, "done") in self.labels(side), "j%d done" % number)
            side.runs.hold("last")
            side.submit("sheet", {"label": "last"}, 1)
            wait_until(lambda: self.labels(side, "running") == [("last", "running")], "last running")
            seen = [one["label"] for one in side.jobs()]
            side.runs.let("last")
            self.settled(side, 31)
            return seen
        seen = self.play(scenario)
        self.assertEqual(seen, ["j%d" % number for number in range(2, 32)] + ["last"])

    def test_cancelling(self):
        def scenario(side):
            said = []
            for label in ("run", "wait", "deaf"):
                side.runs.hold(label)
            side.submit("sheet", {"label": "run"}, 3)
            side.submit("sheet", {"label": "wait"}, 2)
            wait_until(lambda: self.labels(side, "running") == [("run", "running")], "run running")
            ids = dict((one["label"], one["id"]) for one in side.jobs())
            # A waiting job: dropped at once, never run.
            status, answer = side.cancel(ids["wait"])
            said.append((status, plain(answer["job"])))
            # The running one: told to stop, the picture being made interrupted; it ends
            # cancelled with what it made.
            side.runs.let("run")
            wait_until(lambda: side.jobs()[0]["done"] == 1, "one step")
            status, answer = side.cancel(ids["run"])
            said.append((status, answer["job"]["state"], answer["job"]["done"]))
            self.settled(side, 2)
            # One that does not listen ends done all the same.
            side.submit("sheet", {"label": "deaf", "deaf": True}, 2)
            wait_until(lambda: ("deaf", "running") in self.labels(side), "deaf running")
            deaf = [one["id"] for one in side.jobs() if one["label"] == "deaf"][0]
            said.append(side.cancel(deaf)[0])
            side.runs.let("deaf", 2)
            self.settled(side, 3)
            # Gone, finished or never there: as the engine said.
            status, answer = side.cancel(ids["wait"])
            said.append((status, plain(answer["job"])))
            said.append(side.cancel("nothing"))
            said.append(side.cancel(""))
            return said, side.runs.order, side.runs.interrupts, [plain(one) for one in side.jobs()]
        said, order, interrupts, found = self.play(scenario)
        self.assertEqual(order, ["run", "deaf"])
        self.assertEqual(interrupts, 2)
        self.assertEqual([(one["label"], one["state"], one["done"]) for one in found],
                         [("run", "cancelled", 1), ("wait", "cancelled", 0), ("deaf", "done", 2)])
        self.assertEqual(said[-2:], [(404, {"error": "There is no such job."})] * 2)

    def test_the_server_interrupts_only_a_running_job(self):
        side = Served()
        try:
            side.runs.hold("cards")
            side.runs.hold("sheet")
            side.submit("card_pictures", {"label": "cards"}, 2)
            wait_until(lambda: self.labels(side, "running") == [("cards", "running")], "cards running")
            side.submit("sheet", {"label": "sheet"}, 1)
            side.runs.let("cards")
            wait_until(lambda: ("sheet", "running") in self.labels(side), "sheet running")
            ids = dict((one["label"], one["id"]) for one in side.jobs())
            side.cancel(ids["cards"])
            side.cancel(ids["sheet"])
            self.assertEqual(side.engine.stops, [(ids["cards"], False), (ids["sheet"], True)])
            self.settled(side, 2)
        finally:
            side.close()

    def lossy(self, side, lose):
        """The engine's questions reach the server; the answers lose(path, answer) names are lost on their way."""
        ask = side.queue._ask

        def asked(method, path, *more, **named):
            answer = ask(method, path, *more, **named)
            if lose(path, answer):
                raise ConnectionResetError("the answer was lost")
            return answer
        side.queue._ask = asked

    def test_a_job_whose_answer_was_lost_is_run_after_all(self):
        """[GEN-251] It stood as running for good: the server had given it, the engine never got it."""
        side = Served()
        try:
            lost = []

            def lose(path, answer):
                label = ((answer.get("job") or {}).get("request") or {}).get("label")
                if path.endswith(("/next", "/yield")) and label in ("first", "between") and label not in lost:
                    lost.append(label)
                    return True
                return False
            self.lossy(side, lose)
            side.submit("sheet", {"label": "first"}, 1)
            self.settled(side, 1)
            side.runs.hold("cards")
            side.submit("card_pictures", {"label": "cards"}, 3)
            wait_until(lambda: ("cards", "running") in self.labels(side), "cards running")
            side.submit("sheet", {"label": "between"}, 1)
            side.runs.let("cards", 3)
            self.settled(side, 3)
            self.assertEqual(lost, ["first", "between"])
            self.assertEqual(side.runs.order, ["first", "cards", "between"])
            self.assertEqual(self.labels(side), [("first", "done"), ("cards", "done"), ("between", "done")])
        finally:
            side.close()

    def test_a_job_whose_end_was_lost_is_not_made_twice(self):
        """[GEN-252] The server did not hear that it ended: it is told again, with what was made, and not run again."""
        side = Served()
        try:
            ask, away = side.queue._ask, [12]  # more than the tries of one end

            def asked(method, path, *more, **named):
                if path.endswith("/said") and away[0]:
                    away[0] -= 1
                    raise ConnectionResetError("not heard")
                return ask(method, path, *more, **named)
            side.queue._ask, sleep = asked, jobs.time.sleep
            jobs.time.sleep = lambda seconds: sleep(min(seconds, 0.05))
            try:
                side.submit("sheet", {"label": "one"}, 2)
                side.submit("sheet", {"label": "two"}, 1)
                self.settled(side, 2)
            finally:
                jobs.time.sleep = sleep
            self.assertEqual(side.runs.order, ["one", "two"])
            self.assertEqual([(one["label"], one["state"], one["pictures"]) for one in side.jobs()],
                             [("one", "done", ["one-0", "one-1"]), ("two", "done", ["two-0"])])
        finally:
            side.close()

    def test_a_long_list_of_cards_ends_as_a_short_one_does(self):
        """[GEN-262] Its end carried the whole list once more and was refused as too large: it stood as running for
        good, and the queue as busy."""
        side = Served()
        try:
            cards = [{"source": "styles_people.csv", "name": "ОДЕЖДА_Очень_длинное_имя_карточки_%05d_%s" % (n, "и" * 60)} for n in range(5000)]
            side.submit("card_pictures", {"label": "cards", "cards": cards}, 1)
            side.submit("sheet", {"label": "after"}, 1)
            self.settled(side, 2)
            found = side.jobs()
            self.assertEqual([(one["label"], one["state"], one["error"]) for one in found], [("cards", "done", ""), ("after", "done", "")])
            self.assertEqual((found[0]["cards"], found[0]["pictures"]), (cards, ["cards-0"]))
            self.assertEqual(side.runs.order, ["cards", "after"])
            self.assertFalse(side.queue.busy())
        finally:
            side.close()

    def test_an_end_the_server_will_not_take_ends_the_job_with_an_error(self):
        """[GEN-263] Whatever the description holds: refused for good it is told in few words, a server in trouble is
        told again, and nothing is made twice."""
        side = Served()
        try:
            ask, trouble = side.queue._ask, [2]

            def asked(method, path, body=None, *more, **named):
                said = (body or {}).get("job") or {}
                if path.endswith("/said") and said.get("label") == "troubled" and trouble[0]:
                    trouble[0] -= 1
                    raise urllib.error.HTTPError(path, 500, "trouble", {}, None)
                return ask(method, path, body, *more, **named)
            side.queue._ask = asked
            run = side.runs.run

            def much(job):
                run(job)
                if job.request["label"] == "much":
                    job.notes["why"] = ["x" * 1000] * 3000
            side.queue._run = much
            for label in ("much", "troubled", "after"):
                side.submit("sheet", {"label": label}, 1)
            self.settled(side, 3)
            found = side.jobs()
            self.assertEqual([(one["label"], one["state"]) for one in found], [("much", "failed"), ("troubled", "done"), ("after", "done")])
            self.assertIn("The app did not take", found[0]["error"])
            self.assertEqual((found[0]["done"], found[0]["total"], trouble), (1, 1, [0]))
            self.assertEqual(side.runs.order, ["much", "troubled", "after"])
            self.assertFalse(side.queue.busy())
        finally:
            side.close()

    def test_odd_cancel_bodies(self):
        side = Served()
        try:
            for body in (b"{broken", b"[]", b"null", {"job": 5}, {"job": None}, {}):
                self.assertEqual(side.ask("POST", "/jobs/cancel", body), (404, {"error": "There is no such job."}), body)
        finally:
            side.close()

    def test_a_yielding_job_lets_others_go_first(self):
        def scenario(side):
            seen = []
            for label in ("cards", "sheet", "cards two"):
                side.runs.hold(label)
            side.submit("card_pictures", {"label": "cards", "cards": [{"source": "a.csv", "name": "One"}]}, 3)
            wait_until(lambda: self.labels(side, "running") == [("cards", "running")], "cards running")
            side.submit("sheet", {"label": "sheet"}, 1)
            side.submit("card_pictures", {"label": "cards two"}, 1)
            side.runs.let("cards")
            # Between its steps the cards let the sheet go first, never the other yielding job.
            wait_until(lambda: ("sheet", "running") in self.labels(side), "sheet running")
            seen.append(self.labels(side))
            side.runs.let("sheet")
            wait_until(lambda: ("sheet", "done") in self.labels(side), "sheet done")
            wait_until(lambda: ("cards", "running") in self.labels(side), "cards again")
            seen.append(self.labels(side))
            # Cancelled while paused: it ends when the job it let go is done, making nothing more.
            side.submit("sheet", {"label": "late"}, 1)
            side.runs.hold("late")
            side.runs.let("cards")
            wait_until(lambda: ("late", "running") in self.labels(side), "late running")
            cards = [one["id"] for one in side.jobs() if one["label"] == "cards"][0]
            status, answer = side.cancel(cards)
            seen.append((status, answer["job"]["state"]))
            # Stopped, it lets nothing more go first: this one waits its turn.
            side.submit("sheet", {"label": "after"}, 1)
            side.runs.let("late")
            wait_until(lambda: ("cards", "cancelled") in self.labels(side), "cards cancelled")
            side.runs.let("cards two")
            self.settled(side, 5)
            return seen, side.runs.order, side.runs.interrupts, [plain(one) for one in side.jobs()]
        seen, order, interrupts, found = self.play(scenario)
        self.assertEqual(seen[0], [("cards", "paused"), ("sheet", "running"), ("cards two", "waiting")])
        self.assertEqual(seen[1], [("cards", "running"), ("sheet", "done"), ("cards two", "waiting")])
        self.assertEqual(seen[2], (200, "paused"))
        self.assertEqual(order, ["cards", "sheet", "late", "cards two", "after"])
        self.assertEqual(interrupts, 0)
        self.assertEqual([(one["label"], one["state"], one["done"]) for one in found],
                         [("cards", "cancelled", 2), ("sheet", "done", 1), ("cards two", "done", 1), ("late", "done", 1), ("after", "done", 1)])
        self.assertEqual(found[0]["cards"], [{"source": "a.csv", "name": "One"}])

    def test_a_failed_job_does_not_stop_the_line(self):
        def scenario(side):
            side.submit("sheet", {"label": "bad", "fail": True}, 2)
            side.submit("sheet", {"label": "good"}, 1)
            self.settled(side, 2)
            return [plain(one) for one in side.jobs()]
        found = self.play(scenario)
        self.assertEqual([(one["state"], one["error"]) for one in found], [("failed", "ValueError: broken bad"), ("done", "")])

    def test_code_that_asks_the_engine_to_end_does_not_stop_the_line(self):
        """[ADDON-011] sys.exit() in a tool of an add-on ended the thread that takes the jobs: every later one waited for ever."""
        def scenario(side):
            side.submit("sheet", {"label": "bad", "exit": True}, 1)
            side.submit("sheet", {"label": "good"}, 1)
            self.settled(side, 2)
            return [plain(one) for one in side.jobs()]
        found = self.play(scenario)
        self.assertEqual([one["state"] for one in found], ["failed", "done"])
        self.assertIn("asked the engine to end", found[0]["error"])

    def test_the_step_is_said_only_of_the_running_job_and_only_while_counted(self):
        def scenario(side):
            side.runs.hold("one")
            side.submit("sheet", {"label": "one"}, 1)
            side.submit("sheet", {"label": "two"}, 1)
            wait_until(lambda: self.labels(side, "running") == [("one", "running")], "one running")
            seen = []
            for part, steps in ((0.52, (13, 25)), (0.5, (0, 0)), (0.0, (13, 25))):
                side.runs.part, side.runs.steps = part, steps
                seen.append([(one.get("step"), one.get("steps")) for one in side.jobs()])
            side.runs.part, side.runs.steps = 0.52, (13, 25)
            side.runs.let("one")
            self.settled(side, 2)
            seen.append([(one.get("step"), one.get("steps")) for one in side.jobs()])
            return seen

        none = (None, None)
        self.assertEqual(self.play(scenario),
                         [[(13, 25), none], [none, none], [none, none], [none, none]])

    def test_progress_and_what_a_job_says(self):
        def scenario(side):
            seen = []
            side.runs.hold("finish")
            side.submit("finish", {"label": "finish", "how": {"tiles": True}, "sheet": "s1", "each": 1.5, "current_category": "Looks"}, 3)
            side.submit("finish", {"label": "plain", "how": {"tiles": 0}}, 1)
            side.submit("sheet", {"label": "other", "cards": ["x"], "how": {"tiles": True}}, 0)
            wait_until(lambda: self.labels(side, "running") == [("finish", "running")], "finish running")
            side.runs.let("finish")
            wait_until(lambda: side.jobs()[0]["done"] == 1, "one step")
            for part in (0.5, 1.7, -0.3, 1 / 3.0):
                side.runs.part = part
                seen.append(plain(side.jobs()[0]))
            side.runs.part = 0.0
            seen.append([plain(one) for one in side.jobs()[1:]])
            side.runs.let("finish", 2)
            self.settled(side, 3)
            seen.append([plain(one) for one in side.jobs()])
            return seen
        seen = self.play(scenario)
        self.assertEqual([one["progress"] for one in seen[:4]], [0.5, 0.6667, 0.3333, 0.4444])
        self.assertEqual((seen[0]["tiles"], seen[0]["current"], seen[0]["currentCategory"], seen[0]["each"]), (True, "finish step 1", "Looks", 1.5))
        self.assertEqual([(one["tiles"], one["cards"], one["progress"]) for one in seen[4]], [(False, [], 0.0), (False, [], 0.0)])

    def test_a_picture_that_failed_is_behind_the_job(self):
        """[PLOT-016] The share of a plot did not move past a cell that failed."""
        job = jobs.Job("sheet", {}, 4)
        job.state, job.done, job.notes = "running", 1, {"failed": 1}
        self.assertEqual(job.describe(0.5)["progress"], 0.625)

    def test_many_jobs_asked_at_once(self):
        def scenario(side):
            given = []
            threads = [threading.Thread(target=lambda number=number: given.append(side.submit("sheet", {"label": "n%02d" % number}, 1)))
                       for number in range(20)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(60)
            self.settled(side, 20)
            ids = [one["id"] for one in side.jobs()]
            return len(given), len(set(ids)), sorted(side.runs.order), sorted(one["label"] for one in side.jobs())
        count, unique, order, labels = self.play(scenario)
        self.assertEqual((count, unique), (20, 20))
        self.assertEqual(order, labels)

    def test_the_engines_own_questions(self):
        side = Served()
        try:
            side.runs.hold("one")
            side.submit("turbo", {"label": "one"}, 1)
            self.assertTrue(side.queue.busy())   # busy from the moment it waits
            # The engine takes it a moment later: waiting until then, not a failure.
            wait_until(lambda: [(one["kind"], one["state"]) for one in side.queue.state()] == [("turbo", "running")], "running")
            side.runs.let("one")
            wait_until(lambda: not side.queue.busy(), "not busy")
            # A take-back changes a finished job's pictures; the page sees it.
            job = side.queue.get(side.jobs()[0]["id"])
            job.pictures.remove("one-0")
            side.queue.changed(job)
            self.assertEqual(side.jobs()[0]["pictures"], [])
            self.assertIsNone(side.queue.get("nothing"))
            self.assertIsNone(side.queue.stop("nothing", True))
        finally:
            side.close()

    def test_an_engine_that_stops_leaves_its_jobs_failed_and_the_rest_waiting(self):
        """The engine stops mid-sheet and a new one starts: the sheet it held fails with why and
        keeps the pictures it had made; the sheets waiting are made by the new engine; the old
        one's late word changes nothing."""
        side = Served()
        old = side.queue
        try:
            side.runs.hold("held")
            side.runs.hold("cards")
            side.submit("card_pictures", {"label": "cards"}, 2)
            wait_until(lambda: self.labels(side, "running") == [("cards", "running")], "cards running")
            side.submit("sheet", {"label": "held"}, 3)
            side.submit("sheet", {"label": "waits"}, 1)
            side.runs.let("cards")
            wait_until(lambda: ("held", "running") in self.labels(side), "held running")
            side.runs.let("held")
            wait_until(lambda: [one for one in side.jobs() if one["label"] == "held"][0]["done"] == 1, "one picture")
            # The engine stops: it says nothing more. A new one starts and asks for work.
            old.close()
            new_runs = Runs()
            side.queue = jobs.ServerQueue("http://127.0.0.1:%d" % side.port, KEY, new_runs.run, new_runs.progress, new_runs.interrupt)
            new_runs.queue = side.queue
            self.assertNotEqual(side.queue.session, old.session)
            side.queue.start()
            wait_until(lambda: ("waits", "done") in self.labels(side), "the new engine made the waiting sheet")
            found = dict((one["label"], one) for one in side.jobs())
            self.assertEqual((found["cards"]["state"], found["cards"]["error"]), ("failed", "The engine stopped while this was being made."))
            self.assertEqual((found["held"]["state"], found["held"]["error"], found["held"]["done"], found["held"]["pictures"]),
                             ("failed", "The engine stopped while this was being made.", 1, ["held-0"]))
            self.assertEqual(new_runs.order, ["waits"])
            # The old engine's run ends after all and says so: it stays failed.
            side.runs.let("held", 2)
            side.runs.let("cards")
            wait_until(lambda: side.runs.order.count("held") == 1 and old.get([one["id"] for one in side.jobs() if one["label"] == "held"][0]).state != "running", "the old run ended")
            time.sleep(0.5)
            self.assertEqual([(one["label"], one["state"]) for one in side.jobs()], [("cards", "failed"), ("held", "failed"), ("waits", "done")])
        finally:
            old.close()
            side.close()

    def test_the_line_answers_while_the_engine_does_not(self):
        side = Served()
        try:
            side.submit("sheet", {"label": "one"}, 1)
            self.settled(side, 1)
            self.assertEqual(side.ask("GET", "/jobs")[1]["model"], "one.safetensors")
            side.engine.slow = 20.0
            side.engine.model = "two.safetensors"
            started = time.time()
            status, answer = side.ask("GET", "/jobs")
            self.assertLess(time.time() - started, 15)
            self.assertEqual((status, answer["model"], [one["state"] for one in answer["jobs"]]), (200, "one.safetensors", ["done"]))
        finally:
            side.engine.slow = 0.0
            side.close()

    def test_only_the_engine_may_use_the_worker_routes(self):
        def refused(side, method, path, body, headers):
            # A refusal does not wait for the body, and Windows may then drop the connection with
            # the answer still unread (seen under load): asked again, up to three times in all.
            for last in (False, False, True):
                try:
                    return side.ask(method, path, body, headers)[0]
                except ConnectionError:
                    if last:
                        raise

        side = Served()
        try:
            routes = [("GET", "/worker/jobs", None), ("POST", "/worker/jobs", {"kind": "sheet", "request": {}, "total": 1}),
                      ("GET", "/worker/jobs/next", None), ("POST", "/worker/jobs/x/yield", {}), ("POST", "/worker/jobs/x/said", {"job": {}})]
            for method, path, body in routes:
                for headers in ({}, {"x-nyxd-worker-key": "wrong"}, {"x-nyxd-worker-key": KEY + "x"}):
                    self.assertEqual(refused(side, method, path, body, headers), 403, (path, headers))
            self.assertEqual(side.jobs(), [])
            # With the key: odd bodies are refused, unknown jobs are not found.
            key = {"x-nyxd-worker-key": KEY}
            for body in ({"kind": "sheet"}, {"request": {}}, {"kind": 5, "request": {}}, {"kind": "sheet", "request": []}, b"{broken"):
                self.assertEqual(side.ask("POST", "/worker/jobs", body, key)[0], 400, body)
            self.assertEqual(side.ask("POST", "/worker/jobs/x/yield", {}, key)[0], 404)
            self.assertEqual(side.ask("POST", "/worker/jobs/x/said", {"job": {}}, key)[0], 404)
            self.assertEqual(side.ask("POST", "/worker/jobs/x/said", {"job": 5}, key)[0], 400)
            # A page of another site sees nothing and cancels nothing.
            for method, path in (("GET", "/jobs"), ("POST", "/jobs/cancel")):
                self.assertEqual(side.ask(method, path, {} if method == "POST" else None, {"Origin": "http://evil.example"})[0], 403)
            # Its answer arrives though the body comes after the headers: the server reads it first.
            for wait, size in ((0.0, 2), (0.2, 2), (0.0, 60000)):
                with socket.create_connection(("127.0.0.1", side.port), timeout=10) as line:
                    line.sendall(("POST /nyxdiffusion/jobs/cancel HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nOrigin: http://evil.example\r\nConnection: close\r\nContent-Length: %d\r\n\r\n" % (side.port, size)).encode())
                    line.settimeout(wait or 10)
                    if wait:
                        with self.assertRaises(socket.timeout):
                            line.recv(1)
                        line.settimeout(10)
                    line.sendall(b"x" * size)
                    self.assertIn(b" 403 ", line.recv(200), (wait, size))
        finally:
            side.close()


if __name__ == "__main__":
    unittest.main()
