"""Danbooru's tags refreshed into the data folder's tags (app/server/src/danbooru.rs), against a
stand-in Danbooru: POST /tags/refresh, GET /tags/refresh, POST /tags/refresh/cancel, and the
list GET /tags/list then offers.

Held: the pages asked for (by count, 1000 a page, only the fields needed, a User-Agent of its
own), the end of the tags at a short page or at the number asked, aliases by id going down and
only those of a listed tag, the file written as tagcomplete writes one, a page that fails asked
again and then given up, the old list kept whole by a failure or a cancel, odd entries, the
number asked checked, one refresh at a time, and a folder that cannot be written.
"""
import os
import sys
import threading
import time
import unittest
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import CivitaiRig, Stand, ok  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

AGENT = "NyxDiffusion (+https://github.com/KazeKaze93/nyxdiffusion)"
NUMBER = "How many tags? A number from 1000 to 100000."
OLD = b"old_tag,0,5,\"\"\n"


def tag_page(page, size=1000, start=0):
    """Tags of a page, the most used first: tag_<n> with a count going down."""
    first = start + (page - 1) * 1000
    return [{"name": "tag_%d" % n, "post_count": 10 ** 7 - n, "category": n % 6} for n in range(first, first + size)]


def alias_page(top, size, to=lambda n: "tag_%d" % (n % 50)):
    return [{"id": top - n, "antecedent_name": "alias_%d" % (top - n), "consequent_name": to(top - n)} for n in range(size)]


class RefreshTest(CivitaiRig):

    def setUp(self):
        self.old_env = {name: os.environ.get(name) for name in ("NYXD_DANBOORU", "NYXD_DANBOORU_PAUSE")}
        os.environ["NYXD_DANBOORU"] = "http://127.0.0.1:%d" % self.stand.server_address[1]
        os.environ["NYXD_DANBOORU_PAUSE"] = "5"
        CivitaiRig.setUp(self)
        self.tags = os.path.join(self.server_folder, "tags")
        self.file = os.path.join(self.tags, "danbooru.csv")
        self.asked = []
        self.agents = set()

    def tearDown(self):
        CivitaiRig.tearDown(self)
        for name, value in self.old_env.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    # ------------------------------------------------------------ the stand-in

    def site(self, tags, aliases):
        """tags(page) and aliases(at) give a list, or (status, headers, body)."""
        def answer(of):
            def handler(handler):
                query = urllib.parse.parse_qs(urllib.parse.urlsplit(handler.path).query)
                self.asked.append((urllib.parse.urlsplit(handler.path).path, {key: values[0] for key, values in query.items()}))
                self.agents.add(handler.headers.get("User-Agent"))
                given = of(query)
                return given if isinstance(given, tuple) else ok(given)
            return handler
        Stand.script[("GET", "/tags.json")] = answer(lambda query: tags(int(query["page"][0])))
        Stand.script[("GET", "/tag_aliases.json")] = answer(lambda query: aliases(query["page"][0]))

    def old_list(self):
        os.makedirs(self.tags, exist_ok=True)
        with open(self.file, "wb") as handle:
            handle.write(OLD)

    def held(self):
        with open(self.file, "rb") as handle:
            return handle.read()

    def ended(self, within=30):
        end = time.time() + within
        while True:
            status, state = self.ask("GET", "/tags/refresh")
            self.assertEqual(status, 200)
            if state["state"] != "running":
                return state
            self.assertLess(time.time(), end, "the refresh did not end")
            time.sleep(0.02)

    def leftovers(self):
        return [name for name in os.listdir(self.tags) if name.endswith(".part")] if os.path.isdir(self.tags) else []

    # ------------------------------------------------------------ cases

    def test_before_any_refresh(self):
        status, state = self.ask("GET", "/tags/refresh")
        self.assertEqual(status, 200)
        self.assertEqual({key: state[key] for key in ("state", "phase", "pages", "tags", "aliases", "error", "updated")},
                         {"state": "idle", "phase": "", "pages": 0, "tags": 0, "aliases": 0, "error": "", "updated": None})
        self.assertTrue(state["file"].endswith(os.path.join("tags", "danbooru.csv")), state["file"])
        self.assertEqual(self.ask("POST", "/tags/refresh/cancel"), (200, {"cancelled": False}))
        self.assertEqual(Stand.seen, [])

    def test_a_whole_refresh(self):
        self.old_list()
        pages = {1: tag_page(1), 2: tag_page(2), 3: tag_page(3, size=500)}
        aliases = {"1": alias_page(9000, 1000), "b8001": alias_page(8000, 3, to=lambda n: {8000: "tag_7", 7999: "tag_7", 7998: "nowhere"}[n])
                   + [{"id": 7990, "antecedent_name": "alias_8000", "consequent_name": "tag_7"},       # the same alias again
                      {"id": 7989, "antecedent_name": "has,comma", "consequent_name": "tag_7"},
                      {"id": 7988, "antecedent_name": "two\nlines", "consequent_name": "tag_7"},
                      {"id": 7987, "consequent_name": "tag_7"}]}
        self.site(lambda page: pages.get(page, []), lambda at: aliases.get(at, []))
        status, started = self.ask("POST", "/tags/refresh", {"most": 3000})
        self.assertEqual(status, 200)
        self.assertEqual((started["state"], started["of"]), ("running", 3))
        state = self.ended()
        self.assertEqual((state["state"], state["error"], state["tags"], state["phase"]), ("done", "", 2500, ""))
        self.assertIsInstance(state["updated"], int)

        # What was asked: tags by count, page by page to the short one; aliases going down.
        self.assertEqual([path for path, _query in self.asked], ["/tags.json"] * 3 + ["/tag_aliases.json"] * 2)
        self.assertEqual([query["page"] for _path, query in self.asked], ["1", "2", "3", "1", "b8001"])
        self.assertEqual(self.asked[0][1], {"search[order]": "count", "search[hide_empty]": "yes", "limit": "1000", "page": "1",
                                            "only": "name,post_count,category"})
        self.assertEqual(self.asked[3][1], {"search[status]": "active", "limit": "1000", "page": "1",
                                            "only": "id,antecedent_name,consequent_name"})
        self.assertEqual(self.agents, {AGENT})

        lines = self.held().decode("utf-8").split("\n")
        self.assertEqual(lines[-1], "")
        self.assertEqual(len(lines) - 1, 2500)
        self.assertEqual(lines[1], "tag_1,1,9999999,\"%s\"" % ",".join("alias_%d" % n for n in range(9000, 8000, -1) if n % 50 == 1))
        self.assertEqual(lines[7], "tag_7,1,9999993,\"%s\"" % ",".join(
            ["alias_%d" % n for n in range(9000, 8000, -1) if n % 50 == 7] + ["alias_8000", "alias_7999"]))
        self.assertEqual(lines[60], "tag_60,0,9999940,\"\"")
        kept = sum(1 for n in range(9000, 8000, -1)) + 2
        self.assertEqual(state["aliases"], kept)
        self.assertEqual(self.leftovers(), [])

        # The list offered while typing has it at once.
        status, listed = self.ask("GET", "/tags/list")
        self.assertEqual(status, 200)
        self.assertIn("danbooru.csv", listed["sources"])
        by_name = {tag[0]: tag for tag in listed["tags"]}
        self.assertNotIn("old_tag", by_name)
        self.assertEqual(by_name["tag_7"][:3], ["tag_7", 1, 9999993])
        self.assertIn("alias_7999", by_name["tag_7"][3])

    def test_the_number_asked_ends_the_tags(self):
        self.site(lambda page: tag_page(page), lambda at: [])
        self.assertEqual(self.ask("POST", "/tags/refresh", {"most": 1500})[0], 200)
        state = self.ended()
        self.assertEqual((state["state"], state["tags"]), ("done", 1500))
        self.assertEqual([query["page"] for path, query in self.asked if path == "/tags.json"], ["1", "2"])
        self.assertEqual(len(self.held().decode("utf-8").splitlines()), 1500)

    def test_a_short_page_ends_the_tags_before_the_number_asked(self):
        # Fewer tags on the site than asked: the short page is the last one asked for.
        self.site(lambda page: tag_page(page, size=400) if page == 2 else tag_page(page), lambda at: [])
        self.assertEqual(self.ask("POST", "/tags/refresh", {"most": 5000})[0], 200)
        state = self.ended()
        self.assertEqual((state["state"], state["tags"]), ("done", 1400))
        self.assertEqual([query["page"] for path, query in self.asked if path == "/tags.json"], ["1", "2"])

    def test_the_number_asked_is_checked(self):
        for wrong in (999, 100001, 0, -1000, 1500.5, "5000", True, [3000], {"n": 3000}):
            self.assertEqual(self.ask("POST", "/tags/refresh", {"most": wrong}), (400, {"error": NUMBER}), wrong)
        self.assertEqual(Stand.seen, [])
        self.assertEqual(self.ask("GET", "/tags/refresh")[1]["state"], "idle")
        # Not given, or null: the most, in 100 pages.
        self.site(lambda page: tag_page(1, size=3), lambda at: [])
        for body in ({}, {"most": None}, "odd"):
            status, started = self.ask("POST", "/tags/refresh", body)
            self.assertEqual((status, started["of"]), (200, 100), body)
            self.assertEqual(self.ended()["state"], "done")
        for edge in (1000, 100000):
            self.assertEqual(self.ask("POST", "/tags/refresh", {"most": edge})[0], 200, edge)
            self.assertEqual(self.ended()["state"], "done")

    def test_odd_entries_are_left_out(self):
        page = [{"name": "good", "post_count": 9, "category": 0},
                {"name": "good", "post_count": 8, "category": 4},           # the same name again
                {"name": "", "post_count": 7, "category": 0},
                {"name": " spaced", "post_count": 7, "category": 0},
                {"name": "two\nlines", "post_count": 7, "category": 0},
                {"name": "no_count", "category": 0},
                {"name": "text_count", "post_count": "7", "category": 0},
                {"name": "no_category", "post_count": 7},
                {"name": 7, "post_count": 7, "category": 0},
                "not an object",
                {"name": "a,b", "post_count": 3, "category": 3},
                {"name": "say_\"hi\"", "post_count": 2, "category": 5}]
        self.site(lambda number: page if number == 1 else [], lambda at: [])
        self.ask("POST", "/tags/refresh", {"most": 1000})
        self.assertEqual(self.ended()["tags"], 3)
        self.assertEqual(self.held(), b'good,0,9,""\n"a,b",3,3,""\n"say_""hi""",5,2,""\n')
        names = [tag[0] for tag in self.ask("GET", "/tags/list")[1]["tags"]]
        self.assertEqual(names, ["good", "a,b", "say_\"hi\""])

    def test_a_page_that_fails_is_asked_again(self):
        tries = []

        def tags(page):
            tries.append(page)
            return (429, {}, b"slow down") if len(tries) == 1 else (tag_page(1, size=10) if page == 1 else [])
        self.site(tags, lambda at: [])
        self.ask("POST", "/tags/refresh", {"most": 1000})
        state = self.ended()
        self.assertEqual((state["state"], state["error"], state["tags"]), ("done", "", 10))
        self.assertEqual(tries, [1, 1])

    def test_given_up_after_three_tries_the_old_list_stays(self):
        self.old_list()
        for answer, said in (((500, {}, b"down"), "Danbooru answered 500."),
                             ((200, {}, b"<html>"), "Danbooru's answer could not be read."),
                             ((200, {}, b'{"success": false}'), "Danbooru's answer could not be read.")):
            self.asked[:] = []
            self.site(lambda page, answer=answer: answer, lambda at: [])
            self.ask("POST", "/tags/refresh", {"most": 1000})
            state = self.ended()
            self.assertEqual((state["state"], state["error"]), ("failed", said))
            self.assertEqual(len(self.asked), 4, "one try and three again")
            self.assertEqual(self.held(), OLD)
            self.assertEqual(self.leftovers(), [])

    def test_an_alias_page_that_fails_keeps_the_old_list(self):
        self.old_list()
        self.site(lambda page: tag_page(1, size=5) if page == 1 else [], lambda at: (503, {}, b""))
        self.ask("POST", "/tags/refresh", {"most": 1000})
        state = self.ended()
        self.assertEqual((state["state"], state["error"], state["tags"]), ("failed", "Danbooru answered 503.", 5))
        self.assertEqual(self.held(), OLD)

    def test_no_tags_at_all(self):
        self.site(lambda page: [], lambda at: [])
        self.ask("POST", "/tags/refresh", {"most": 1000})
        state = self.ended()
        self.assertEqual((state["state"], state["error"]), ("failed", "Danbooru gave no tags."))
        self.assertFalse(os.path.exists(self.file))
        self.assertEqual([path for path, _query in self.asked], ["/tags.json"])

    def test_aliases_that_do_not_go_lower_end(self):
        same = alias_page(5000, 1000)
        self.site(lambda page: tag_page(1, size=50) if page == 1 else [], lambda at: same)
        self.ask("POST", "/tags/refresh", {"most": 1000})
        self.assertEqual(self.ended()["state"], "done")
        self.assertEqual([query["page"] for path, query in self.asked if path == "/tag_aliases.json"], ["1", "b4001"])

    def test_one_at_a_time_and_cancelled(self):
        self.old_list()
        gate = threading.Event()

        def tags(page):
            gate.wait(10)
            return tag_page(page)
        self.site(tags, lambda at: [])
        self.assertEqual(self.ask("POST", "/tags/refresh", {"most": 5000})[0], 200)
        self.assertEqual(self.ask("POST", "/tags/refresh", {"most": 5000}), (400, {"error": "The tags are being refreshed already."}))
        self.assertEqual(self.ask("POST", "/tags/refresh/cancel"), (200, {"cancelled": True}))
        self.assertEqual(self.ask("POST", "/tags/refresh/cancel"), (200, {"cancelled": False}))
        gate.set()
        state = self.ended()
        self.assertEqual((state["state"], state["error"]), ("cancelled", ""))
        self.assertLessEqual(len(self.asked), 2, "pages went on after the cancel")
        self.assertEqual(self.held(), OLD)
        self.assertEqual(self.leftovers(), [])
        # And again, to the end.
        self.ask("POST", "/tags/refresh", {"most": 1000})
        self.assertEqual(self.ended()["state"], "done")
        self.assertNotEqual(self.held(), OLD)

    def test_a_folder_that_cannot_be_written(self):
        with open(self.tags, "w") as handle:
            handle.write("a file where the folder would go")
        self.site(lambda page: tag_page(1, size=3) if page == 1 else [], lambda at: [])
        self.ask("POST", "/tags/refresh", {"most": 1000})
        state = self.ended()
        self.assertEqual(state["state"], "failed")
        self.assertTrue(state["error"].startswith("The tag list could not be written: "), state["error"])


if __name__ == "__main__":
    unittest.main()
