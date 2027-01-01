"""Several sets of models fetched together (app/server/src/kits.rs: plan, install by "ids", stop,
forget, and the list of what was asked for), against the stand-in Hub of test_kits_rust.

Held: a file two sets share is counted and fetched once, what is here and what came before is left
out, the room on the disk is looked at before anything is fetched, one set that fails or is refused
does not hold up the others, a stop keeps what came, a server killed in the middle still knows what
was asked for, and giving a set up leaves the files another one waits for.
"""
import hashlib
import json
import os
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import test_kits_rust as base  # noqa: E402
from test_civitai_read_rust import CivitaiRig, Stand  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

LARGE, SMALL, REV = base.LARGE, base.SMALL, base.REV
OTHER = LARGE[::-1] + b"more"  # not of one size: a large file is known by its size
HALF = 300000
FACTS = {"architecture": "SDXL", "sizes": ["832 × 1216"], "loras": "SDXL", "card": "https://example.org/model"}
SETS = [{"id": "photo", "name": "Photo", "license": "MIT", "memory": 12, "facts": FACTS,
         "files": [base.file_of("enc.pth", "colorization", LARGE), base.file_of("photo.json", "sams", SMALL)]},
        {"id": "edit", "name": "Edit", "license": "MIT",
         "files": [base.file_of("enc.pth", "colorization", LARGE), base.file_of("edit.pth", "colorization", OTHER)]},
        {"id": "light", "name": "Light", "license": "MIT", "files": [base.file_of("light.json", "sams", SMALL)]},
        {"id": "lost", "name": "Lost", "license": "MIT", "files": [base.file_of("x.json", "nowhere", SMALL)]},
        {"id": "bare", "name": "Bare", "license": "MIT", "files": [base.file_of("bare.pth", "colorization", LARGE, sha256="")]},
        {"id": "huge", "name": "Huge", "license": "MIT", "files": [dict(base.file_of("huge.pth", "colorization", LARGE), size=10 ** 16)]}]


def at(name):
    return "/maker/look/resolve/%s/%s" % (REV, name)


class TogetherTest(CivitaiRig):
    tearDown, kit, ended, sams = base.KitsTest.tearDown, base.KitsTest.kit, base.KitsTest.ended, base.KitsTest.sams

    def setUp(self):
        base.KitsTest.setUp(self)
        with open(os.environ["NYXD_KITS"], "w", encoding="utf-8") as handle:
            json.dump(SETS, handle)
        self.go = threading.Event()
        self.ranges = []
        for name, content in (("enc.pth", LARGE), ("edit.pth", OTHER), ("photo.json", SMALL), ("light.json", SMALL)):
            Stand.script[("GET", at(name))] = (200, {}, content)
        self.addCleanup(self.go.set)

    def slow(self, name, content):
        """The first half at once, the rest when `go` is set; a Range is answered whole."""
        def answer(handler):
            asked = handler.headers.get("Range")
            self.ranges.append(asked)
            if asked:
                start = int(asked[6:-1])
                return 206, {"Content-Range": "bytes %d-%d/%d" % (start, len(content) - 1, len(content))}, content[start:]
            handler.send_response(200)
            handler.send_header("Content-Length", str(len(content)))
            handler.end_headers()
            try:
                handler.wfile.write(content[:HALF])
                handler.wfile.flush()
                self.go.wait(60)
                handler.wfile.write(content[HALF:])
            except OSError:
                pass  # the server hung up
            return "written"
        Stand.script[("GET", at(name))] = answer

    def ask_for(self, *ids):
        status, answer = self.ask("POST", "/kits/install", {"ids": list(ids)})
        self.assertEqual(status, 200, answer)
        return answer

    def plan(self, *ids):
        status, answer = self.ask("POST", "/kits/plan", {"ids": list(ids)})
        self.assertEqual(status, 200, answer)
        return answer

    def line(self):
        return self.ask("GET", "/civitai/downloads")[1]

    def job(self, name):
        return [job for job in self.line()["jobs"] if job["file"] == name][-1]

    def until(self, what, said):
        end = time.time() + 60
        while not what():
            self.assertLess(time.time(), end, said)
            time.sleep(0.02)

    def half_came(self, name):
        self.until(lambda: self.job(name)["done"] == HALF, "half of %s did not come" % name)

    def fetched(self, name):
        return [path for _method, path, *_ in Stand.seen].count(at(name))

    def test_kits_005_two_that_share_a_file_are_counted_and_fetched_as_one(self):
        """[KITS-005] The shared file once in the count, once on the line."""
        plan = self.plan("photo", "edit", "photo")
        whole = len(LARGE) + len(SMALL) + len(OTHER)
        self.assertEqual([plan[key] for key in ("size", "here", "shared", "coming", "missing")], [whole, 0, len(LARGE), 0, whole])
        self.assertEqual([(room["need"], room["short"]) for room in plan["rooms"]], [(whole, False)], "one disk")
        self.assertGreater(plan["rooms"][0]["free"], whole)
        self.assertEqual((Stand.seen, self.line()), ([], {"jobs": [], "wanted": []}), "counting asks for nothing")
        answer = self.ask_for("photo", "edit")
        self.assertEqual(([job["file"] for job in answer["jobs"]], answer["refused"]), (["enc.pth", "photo.json", "edit.pth"], []))
        self.assertEqual(self.line()["wanted"], ["photo", "edit"])
        self.ended()
        self.assertEqual(self.fetched("enc.pth"), 1)
        self.assertTrue(self.kit("photo")["ready"] and self.kit("edit")["ready"])
        self.assertEqual(self.line()["wanted"], [], "all of it came")
        plan = self.plan("photo", "edit", "light")
        self.assertEqual((plan["here"], plan["missing"]), (whole, len(SMALL)))

    def test_what_came_before_and_what_is_coming_are_left_out(self):
        os.makedirs(self.colours)
        with open(os.path.join(self.colours, "edit.pth.part"), "wb") as handle:
            handle.write(OTHER[:HALF])
        self.assertEqual(self.plan("edit")["missing"], len(LARGE) + len(OTHER) - HALF)
        self.slow("enc.pth", LARGE)
        self.ask_for("photo")
        self.half_came("enc.pth")
        self.until(lambda: self.job("photo.json")["state"] == "done", "the small one")
        plan = self.plan("edit")
        self.assertEqual((plan["coming"], plan["missing"]), (len(LARGE) - HALF, len(OTHER) - HALF))
        self.assertEqual(plan["rooms"][0]["need"], len(LARGE) + len(OTHER) - 2 * HALF, "what is on its way takes room too")

    def test_kits_006_no_room_is_said_before_anything_is_fetched(self):
        """[KITS-006]"""
        plan = self.plan("light", "huge")
        self.assertEqual([room["short"] for room in plan["rooms"]], [True])
        for body in ({"ids": ["light", "huge"]}, {"id": "huge"}):
            status, answer = self.ask("POST", "/kits/install", body)
            self.assertEqual(status, 400)
            self.assertRegex(answer["error"], r"^Not enough room on the disk of .+: 9313225\.8 GB needed, [0-9.]+ GB free\.$")
        self.assertEqual((Stand.seen, self.line()), ([], {"jobs": [], "wanted": []}))

    def test_kits_007_one_that_cannot_come_does_not_hold_up_the_others(self):
        """[KITS-007] Refused, or failed on the way: the rest is fetched, and it can be gone on with."""
        Stand.script[("GET", at("edit.pth"))] = (200, {}, OTHER[:-1] + b"x")
        answer = self.ask_for("lost", "edit", "light")
        self.assertEqual(answer["refused"], [{"id": "lost", "error": "The engine has no folder for x.json."}])
        states = dict((job["file"], job["state"]) for job in self.ended())
        self.assertEqual(states, {"enc.pth": "done", "edit.pth": "failed", "light.json": "done"})
        self.kit("light")
        self.assertEqual(self.line()["wanted"], ["edit", "light"], "the whole of it is counted until the last one is here")
        Stand.script[("GET", at("edit.pth"))] = (200, {}, OTHER)
        self.assertEqual([job["file"] for job in self.ask_for("edit")["jobs"]], ["edit.pth"])
        self.ended()
        self.assertTrue(self.kit("edit")["ready"])
        self.assertEqual(self.line()["wanted"], [])
        self.assertEqual(self.ask("POST", "/kits/install", {"ids": ["lost"]}), (400, {"error": "The engine has no folder for x.json."}))

    def test_kits_008_a_stop_keeps_what_came_and_it_goes_on(self):
        """[KITS-008] A stop is heard while the site is silent; the rest is asked for from there."""
        self.slow("enc.pth", LARGE)
        self.ask_for("photo")
        self.half_came("enc.pth")
        self.until(lambda: self.job("photo.json")["state"] == "done", "the small one")
        began = time.time()
        self.assertEqual(self.ask("POST", "/kits/stop", {"ids": ["photo"]})[0], 200)
        self.until(lambda: self.job("enc.pth")["state"] == "cancelled", "it did not stop")
        self.assertLess(time.time() - began, 30)
        self.assertTrue(self.job("enc.pth")["kept"])
        self.assertEqual(os.path.getsize(os.path.join(self.colours, "enc.pth.part")), HALF)
        self.assertEqual(self.line()["wanted"], ["photo"])
        self.assertEqual(self.plan("photo")["missing"], len(LARGE) - HALF)
        self.ask_for("photo")
        self.ended()
        self.assertEqual(self.ranges, [None, "bytes=%d-" % HALF])
        with open(os.path.join(self.colours, "enc.pth"), "rb") as handle:
            self.assertEqual(hashlib.sha256(handle.read()).digest(), hashlib.sha256(LARGE).digest())

    def part(self):
        path = os.path.join(self.colours, "bare.pth.part")
        if not os.path.exists(path):
            return None
        with open(path, "rb") as handle:
            return handle.read()

    def stop_bare_in_the_middle(self):
        self.slow("bare.pth", LARGE)
        self.ask_for("bare")
        self.half_came("bare.pth")
        self.assertEqual(self.ask("POST", "/kits/stop", {"ids": ["bare"]}), (200, {"stopped": 1}))
        self.until(lambda: self.job("bare.pth")["state"] == "cancelled", "the stop")

    def test_kits_012_a_file_with_no_sha256_is_gone_on_with_too(self):
        """[KITS-012] LTX-2.5 (21.5 GB) has none in the list, for its page hides them: a stop said
        that what came is kept, and deleted it. Its address names one revision, so the rest is of the same file."""
        self.stop_bare_in_the_middle()
        self.assertEqual((self.job("bare.pth").get("kept"), self.part()), (True, LARGE[:HALF]))
        self.assertEqual(self.plan("bare")["missing"], len(LARGE) - HALF)
        self.go.set()
        self.ask_for("bare")
        self.ended()
        self.assertEqual((self.job("bare.pth")["state"], self.ranges), ("done", [None, "bytes=%d-" % HALF]))
        with open(os.path.join(self.colours, "bare.pth"), "rb") as handle:
            self.assertEqual(handle.read(), LARGE)
        self.assertIsNone(self.part())

    def test_kits_012_after_the_program_was_closed(self):
        """[KITS-012] The part lay there and was cut to nothing at the next start."""
        self.slow("bare.pth", LARGE)
        self.ask_for("bare")
        self.half_came("bare.pth")
        for process in self.processes:
            process.kill()
            process.wait()
        self.go.set()
        self.port = self.serve({})
        self.ask_for("bare")
        self.ended()
        self.assertEqual((self.job("bare.pth")["state"], self.ranges), ("done", [None, "bytes=%d-" % HALF]))

    def test_kits_012_what_is_not_known_to_be_of_the_same_file_starts_over(self):
        """[KITS-012] A part that nothing says the origin of, one of another revision, and one longer than the file."""
        os.makedirs(self.colours, exist_ok=True)
        for before in (b"?" * HALF, LARGE + b"more"):
            with open(os.path.join(self.colours, "bare.pth.part"), "wb") as handle:
                handle.write(before)
            self.ranges[:] = []
            self.go.set()
            self.slow("bare.pth", LARGE)
            self.assertEqual(self.plan("bare")["missing"], len(LARGE))
            self.ask_for("bare")
            self.ended()
            self.assertEqual((self.job("bare.pth")["state"], self.ranges), ("done", [None]))
            os.remove(os.path.join(self.colours, "bare.pth"))
        self.go.clear()
        self.stop_bare_in_the_middle()
        newer = "f" * 40
        changed = json.loads(json.dumps(SETS).replace(REV, newer))
        with open(os.environ["NYXD_KITS"], "w", encoding="utf-8") as handle:
            json.dump(changed, handle)
        self.port = self.serve({})
        self.go.set()
        asked = []

        def whole(handler):
            asked.append(handler.headers.get("Range"))
            return 200, {}, LARGE
        Stand.script[("GET", at("bare.pth").replace(REV, newer))] = whole
        self.ask_for("bare")
        self.ended()
        self.assertEqual((self.job("bare.pth")["state"], asked), ("done", [None]))

    def test_kits_013_the_sha256_the_site_itself_names_is_held_to(self):
        """[KITS-013] The Hub names the sha256 of a file it hides in its listing when it hands the file out,
        on the answer that leads to the store."""
        for named, state in ((hashlib.sha256(LARGE).hexdigest(), "done"), (hashlib.sha256(OTHER).hexdigest(), "failed")):
            Stand.script[("GET", at("bare.pth"))] = (302, {"Location": "/cdn/bare", "X-Linked-ETag": '"%s"' % named}, b"")
            Stand.script[("GET", "/cdn/bare")] = (200, {}, LARGE)
            self.ask_for("bare")
            self.ended()
            job = self.job("bare.pth")
            self.assertEqual(job["state"], state, job)
            self.assertIsNone(self.part())
            if state == "done":
                os.remove(os.path.join(self.colours, "bare.pth"))
        self.assertIn("its sha256 differs", job["error"])

    def test_gone_on_with_in_the_moment_of_the_stop(self):
        self.slow("enc.pth", LARGE)
        self.ask_for("photo")
        self.half_came("enc.pth")
        for _turn in range(3):
            self.ask("POST", "/kits/stop", {"ids": ["photo"]})
            self.ask_for("photo")
        self.go.set()
        self.ended()
        self.assertTrue(self.kit("photo")["ready"], "whatever the moment, it comes")
        self.assertEqual(self.line()["wanted"], [])

    def test_kits_009_a_server_killed_in_the_middle_knows_what_was_asked_for(self):
        """[KITS-009] Nothing goes on by itself; asked for again it goes on from what came."""
        self.slow("enc.pth", LARGE)
        self.ask_for("photo", "light")
        self.half_came("enc.pth")
        self.until(lambda: self.job("light.json")["state"] == "done", "the small one")
        self.processes[-1].kill()
        self.processes[-1].wait()
        self.port = self.serve({})
        self.assertEqual(self.line(), {"jobs": [], "wanted": ["photo", "light"]})
        self.assertEqual((self.kit("photo")["ready"], self.kit("light")["ready"]), (False, True))
        self.assertEqual(self.ranges, [None], "not asked for by itself")
        self.assertEqual(self.plan("photo")["missing"], len(LARGE) - HALF)
        self.ask_for("photo")
        self.ended()
        self.assertEqual(self.ranges, [None, "bytes=%d-" % HALF])
        self.assertTrue(self.kit("photo")["ready"])
        self.assertEqual(self.line()["wanted"], [])

    def test_kits_010_a_set_given_up_leaves_what_another_one_waits_for(self):
        """[KITS-010] The shared file goes on, as the other set's; alone, it stops and its part goes."""
        self.slow("enc.pth", LARGE)
        self.slow("edit.pth", OTHER)
        self.ask_for("photo", "edit")
        self.half_came("enc.pth")
        self.ask("POST", "/kits/forget", {"ids": ["photo"]})
        self.assertEqual((self.line()["wanted"], self.job("enc.pth")["state"], self.job("enc.pth")["kit"]), (["edit"], "running", "edit"))
        self.half_came("edit.pth")
        self.ask("POST", "/kits/forget", {"ids": ["edit"]})
        self.assertEqual([job["state"] for job in self.ended() if job["file"] in ("enc.pth", "edit.pth")], ["cancelled"] * 2)
        self.assertEqual((os.listdir(self.colours), self.line()["wanted"]), ([], []))

    def test_what_was_stopped_and_given_up_leaves_no_part_and_nothing_of_others(self):
        self.slow("enc.pth", LARGE)
        self.ask_for("photo")
        self.half_came("enc.pth")
        self.ask("POST", "/kits/stop", {"ids": ["photo"]})
        self.until(lambda: self.job("enc.pth")["state"] == "cancelled", "it did not stop")
        mine = os.path.join(self.colours, "edit.pth.part")
        with open(mine, "wb") as handle:
            handle.write(b"another program's")
        self.ask("POST", "/kits/forget", {"ids": ["photo", "edit"]})
        self.assertEqual(os.listdir(self.colours), ["edit.pth.part"], "edit was never asked for: that part is not ours")

    def test_a_whole_set_deleted_while_another_comes_is_not_wanted_again(self):
        self.slow("enc.pth", LARGE)
        self.ask_for("light", "photo")
        self.until(lambda: self.job("light.json")["state"] == "done", "the small one")
        path = self.kit("light")["files"][0]["path"]
        self.assertEqual(self.line()["wanted"], ["light", "photo"])
        self.assertEqual(self.ask("POST", "/kits/remove", {"id": "light", "paths": [path], "forever": True})[1]["deleted"], 1)
        self.assertEqual(self.line()["wanted"], ["photo"])

    def test_a_damaged_list_and_what_is_refused(self):
        with open(os.path.join(self.server_folder, "kits-wanted.json"), "w", encoding="utf-8") as handle:
            handle.write("{broken")
        self.assertEqual(self.line(), {"jobs": [], "wanted": []})
        for path in ("/kits/plan", "/kits/install", "/kits/stop", "/kits/forget"):
            for ids in ([], "photo", None, ["photo", "no such"], [5]):
                self.assertEqual(self.ask("POST", path, {"ids": ids}), (404, {"error": "There is no such set of models."}), (path, ids))
        self.assertEqual(Stand.seen, [])
        self.ask_for("light")
        self.ended()
        self.assertTrue(self.kit("light")["ready"])

    def test_the_facts_of_a_model_are_told_and_only_where_they_are_known(self):
        self.assertEqual((self.kit("photo")["facts"], self.kit("photo")["memory"], self.kit("edit")["facts"]), (FACTS, 12, None))


if __name__ == "__main__":
    unittest.main()
