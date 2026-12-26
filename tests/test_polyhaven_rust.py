"""HDRIs from Poly Haven for the 3D station (app/server/src/polyhaven.rs), against a stand-in
Poly Haven: GET /hdri/catalog, POST /hdri/download (through the download line, GET
/civitai/downloads), GET /hdri/list and GET /hdri/file.

Held: the list ordered by downloads, filtered by words and kind, kept and capped, odd entries
left out; a file's place from /files/<id>, its size checked, its name <id>_<size>.hdr; refusals
that ask nothing; a file there already; only such names listed and served.
"""
import os
import sys
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_civitai_read_rust import CivitaiRig, Stand, ok  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

AGENT = "NyxDiffusion (+https://github.com/KazeKaze93/nyxdiffusion)"
WHICH = "Which HDRI? Give its Poly Haven id."
SIZES = "Which size? 1k or 2k."
HDR_1K = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n" + bytes(range(8)) * 10
HDR_2K = HDR_1K * 3


def asset(name, downloads, categories=("outdoor",), tags=("sky",), **more):
    made = {"type": 0, "name": name, "categories": list(categories), "tags": list(tags), "download_count": downloads, "authors": {"A": "all"}}
    made.update(more)
    return made


ASSETS = {"parking": asset("Abandoned Parking", 50, ("outdoor", "urban"), ("concrete", "sunny")),
          "studio_small": asset("Studio Small", 900, ("indoor", "studio"), ("softbox",)),
          "night_sky": asset("Night Sky", 300, ("outdoor", "night", "skies"), ("stars", "Moon")),
          "Bad Id": asset("Bad", 1), "no_name": asset("", 5, ("outdoor",)), "odd": "not an object"}


class HdriTest(CivitaiRig):

    def setUp(self):
        self.old = os.environ.get("NYXD_POLYHAVEN")
        self.place = "http://127.0.0.1:%d" % self.stand.server_address[1]
        os.environ["NYXD_POLYHAVEN"] = self.place
        CivitaiRig.setUp(self)
        self.agents = []
        self.hdri = os.path.join(self.server_folder, "hdri")
        self.script(ASSETS)

    def tearDown(self):
        CivitaiRig.tearDown(self)
        if self.old is None:
            os.environ.pop("NYXD_POLYHAVEN", None)
        else:
            os.environ["NYXD_POLYHAVEN"] = self.old

    def script(self, assets, files=None):
        def seen(answer):
            def handler(handler):
                self.agents.append(handler.headers.get("User-Agent"))
                return answer
            return handler
        Stand.script[("GET", "/assets")] = seen(ok(assets))
        Stand.script[("GET", "/files/parking")] = seen(ok(files or {
            "hdri": {"1k": {"hdr": {"size": len(HDR_1K), "md5": "x", "url": self.place + "/dl/parking_1k.hdr"}, "exr": {"size": 1, "url": "x"}},
                     "2k": {"hdr": {"size": len(HDR_2K), "md5": "x", "url": self.place + "/dl/parking_2k.hdr"}}},
            "tonemapped": {"size": 1, "url": "x"}}))
        Stand.script[("GET", "/dl/parking_1k.hdr")] = seen((200, {}, HDR_1K))
        Stand.script[("GET", "/dl/parking_2k.hdr")] = seen((200, {}, HDR_2K))

    def paths(self):
        return [path.partition("?")[0] for _method, path, *_rest in Stand.seen]

    def ended(self):
        end = time.time() + 30
        while any(job["state"] in ("waiting", "running") for job in self.ask("GET", "/civitai/downloads")[1]["jobs"]):
            self.assertLess(time.time(), end, "the downloads did not end")
            time.sleep(0.02)
        return self.ask("GET", "/civitai/downloads")[1]["jobs"]

    def fetch(self, path):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), timeout=30) as answer:
                return answer.status, answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    # ------------------------------------------------------------ the list

    def test_the_list(self):
        status, answer = self.ask("GET", "/hdri/catalog")
        self.assertEqual(status, 200)
        self.assertEqual([one["id"] for one in answer["hdris"]], ["studio_small", "night_sky", "parking", "no_name"])
        self.assertEqual(answer["total"], 4)
        self.assertEqual(answer["hdris"][1], {"id": "night_sky", "name": "Night Sky", "categories": ["outdoor", "night", "skies"],
                                              "tags": ["stars", "Moon"], "fetched": []})
        self.assertEqual(answer["hdris"][3]["name"], "no_name")
        self.assertEqual(Stand.seen[0][1], "/assets?t=hdris")
        self.assertEqual(self.agents, [AGENT])
        for query, ids in (("q=PARK", ["parking"]), ("q=moon", ["night_sky"]), ("q=%20soft", ["studio_small"]), ("q=none", []), ("q=moon%20night", ["night_sky"]),
                           ("category=outdoor", ["night_sky", "parking", "no_name"]), ("category=studio", ["studio_small"]),
                           ("category=night&q=stars", ["night_sky"]), ("category=urban&q=stars", [])):
            status, answer = self.ask("GET", "/hdri/catalog?" + query)
            self.assertEqual((status, [one["id"] for one in answer["hdris"]], answer["total"]), (200, ids, len(ids)), query)
        self.assertEqual(self.paths(), ["/assets"], "the list is kept")
        for wrong in ("Outdoor", "hdris", "x"):
            self.assertEqual(self.ask("GET", "/hdri/catalog?category=" + wrong), (400, {"error": "That is not a kind of HDRI the list has."}))

    def test_a_long_list_is_cut(self):
        self.script({"hdri_%03d" % n: asset("H %d" % n, n) for n in range(450)})
        status, answer = self.ask("GET", "/hdri/catalog")
        self.assertEqual((status, len(answer["hdris"]), answer["total"], answer["hdris"][0]["id"]), (200, 400, 450, "hdri_449"))

    def test_a_list_that_cannot_be_read(self):
        for answer in ((200, {}, b"<html>"), ok([]), ok({}), ok({"Bad Id": {}})):
            Stand.script[("GET", "/assets")] = answer
            self.assertEqual(self.ask("GET", "/hdri/catalog", port=self.serve({})), (502, {"error": "Poly Haven's answer could not be read."}), answer)

    # ------------------------------------------------------------ fetching

    def test_fetched_listed_and_served(self):
        status, job = self.ask("POST", "/hdri/download", {"id": "parking"})
        self.assertEqual(status, 200, job)
        self.assertEqual({key: job[key] for key in ("file", "kind", "source", "size", "remote", "name", "folder")},
                         {"file": "parking_1k.hdr", "kind": "hdris", "source": "polyhaven", "size": len(HDR_1K), "remote": "1k",
                          "name": "parking", "folder": self.hdri})
        self.assertEqual(self.ask("POST", "/hdri/download", {"id": "parking", "resolution": "2k"})[0], 200)
        self.assertEqual([job["state"] for job in self.ended()], ["done", "done"])
        # The first starts before the second is asked for: the order is the timing's.
        self.assertEqual(sorted(self.paths()), ["/dl/parking_1k.hdr", "/dl/parking_2k.hdr", "/files/parking", "/files/parking"])
        self.assertEqual(set(self.agents), {AGENT})
        self.assertEqual(self.ask("GET", "/hdri/list"), (200, {"hdris": [{"id": "parking", "resolution": "1k", "file": "parking_1k.hdr"},
                                                                        {"id": "parking", "resolution": "2k", "file": "parking_2k.hdr"}]}))
        self.assertEqual(self.fetch("/hdri/file?name=parking_2k.hdr"), (200, HDR_2K))
        parking = next(one for one in self.ask("GET", "/hdri/catalog")[1]["hdris"] if one["id"] == "parking")
        self.assertEqual(parking["fetched"], ["1k", "2k"])
        # There already: refused with nothing asked.
        Stand.seen[:] = []
        self.assertEqual(self.ask("POST", "/hdri/download", {"id": "parking", "resolution": "1k"}), (400, {"error": "parking_1k.hdr is there already."}))
        self.assertEqual(Stand.seen, [])

    def test_a_file_of_another_size_is_not_kept(self):
        self.script(ASSETS, {"hdri": {"1k": {"hdr": {"size": len(HDR_1K) + 1, "url": self.place + "/dl/parking_1k.hdr"}}}})
        self.ask("POST", "/hdri/download", {"id": "parking"})
        (job,) = self.ended()
        self.assertEqual((job["state"], job["error"]), ("failed", "The download is not the size Poly Haven lists; it was not saved."))
        self.assertEqual(os.listdir(self.hdri), [])
        self.assertEqual(self.ask("GET", "/hdri/list"), (200, {"hdris": []}))

    def test_refusals(self):
        for body in ({}, {"id": ""}, {"id": "Parking"}, {"id": "a/b"}, {"id": "../x"}, {"id": 7}, "odd"):
            self.assertEqual(self.ask("POST", "/hdri/download", body), (400, {"error": WHICH}), body)
        for size in ("4k", "1K", 1, "", ["1k"], True):
            self.assertEqual(self.ask("POST", "/hdri/download", {"id": "parking", "resolution": size}), (400, {"error": SIZES}), size)
        self.assertEqual(Stand.seen, [])
        self.assertEqual(self.ask("POST", "/hdri/download", {"id": "nowhere"}), (404, {"error": "Poly Haven has no such HDRI."}))
        for files, said in (({"tonemapped": {}}, (404, {"error": "Poly Haven has no such HDRI."})),
                            ({"hdri": {"1k": {"exr": {"size": 1, "url": "x"}}}}, (404, {"error": "Poly Haven has no 1k .hdr of this HDRI."})),
                            ({"hdri": {"1k": {"hdr": {"size": "big", "url": "http://x/y"}}}}, (404, {"error": "Poly Haven has no 1k .hdr of this HDRI."})),
                            ({"hdri": {"1k": {"hdr": {"size": 5, "url": "file:///etc/passwd"}}}}, (502, {"error": "Poly Haven's answer could not be read."}))):
            self.script(ASSETS, files)
            self.assertEqual(self.ask("POST", "/hdri/download", {"id": "parking"}), said, files)
        Stand.script[("GET", "/files/parking")] = (500, {}, b"")
        self.assertEqual(self.ask("POST", "/hdri/download", {"id": "parking"}), (502, {"error": "Poly Haven answered 500."}))
        self.assertEqual(self.ask("GET", "/civitai/downloads")[1]["jobs"], [])

    def test_only_its_own_names_are_listed_and_served(self):
        os.makedirs(os.path.join(self.hdri, "folder_1k.hdr"))
        for name in ("notes.txt", "Upper_1k.hdr", "sky_4k.hdr", "sky_1k.exr", "sky_1k.hdr.part", "sky_1k.hdr"):
            with open(os.path.join(self.hdri, name), "wb") as handle:
                handle.write(b"x")
        self.assertEqual(self.ask("GET", "/hdri/list"), (200, {"hdris": [{"id": "sky", "resolution": "1k", "file": "sky_1k.hdr"}]}))
        self.assertEqual(self.fetch("/hdri/file?name=sky_1k.hdr"), (200, b"x"))
        for name in ("notes.txt", "Upper_1k.hdr", "sky_4k.hdr", "folder_1k.hdr", "../hdri/sky_1k.hdr", "nothing_1k.hdr", ""):
            self.assertEqual(self.fetch("/hdri/file?name=" + name)[0], 404, name)


if __name__ == "__main__":
    unittest.main()
