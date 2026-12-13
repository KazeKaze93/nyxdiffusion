"""Reference pictures found on Openverse (app/server/src/openverse.rs), against a stand-in
Openverse and a stand-in picture site: GET /openverse/search and POST /openverse/take, whose card
is listed by GET /references with where it came from.

Held: what is asked (the words quoted, twenty a page, only pictures that may be changed, and
for "commercial" only those that may be sold, never mature ones), results whose licence or
marks do not fit left out, odd answers, refusals that ask nothing, and a picture taken: its
card, its attribution kept in it, its picture read from the provider's site.
"""
import io
import os
import sys
import unittest
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_civitai_read_rust import CivitaiRig, Stand, ok  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

AGENT = "NyxDiffusion (+https://github.com/KazeKaze93/nyxdiffusion)"
ID = "94f51e61-f870-47f7-bdec-49cd2eb5f173"
OTHER = "bf8a5968-c8cb-4e7c-85f7-766d759addd7"


def png(width=40, height=30):
    out = io.BytesIO()
    Image.new("RGB", (width, height), (200, 120, 40)).save(out, "PNG")
    return out.getvalue()


class OpenverseTest(CivitaiRig):

    def setUp(self):
        self.old = os.environ.get("NYXD_OPENVERSE")
        self.place = "http://127.0.0.1:%d" % self.stand.server_address[1]
        os.environ["NYXD_OPENVERSE"] = self.place
        CivitaiRig.setUp(self)
        self.agents = []
        self.queries = []
        self.picture = png()
        self.script()

    def tearDown(self):
        CivitaiRig.tearDown(self)
        if self.old is None:
            os.environ.pop("NYXD_OPENVERSE", None)
        else:
            os.environ["NYXD_OPENVERSE"] = self.old

    def result(self, image_id=ID, **more):
        made = {"id": image_id, "title": "Lighthouse", "creator": "Kenneth Moore", "creator_url": "https://www.flickr.com/photos/k",
                "license": "by", "license_version": "2.0", "license_url": "https://creativecommons.org/licenses/by/2.0/",
                "foreign_landing_url": "https://www.flickr.com/photos/k/1", "url": self.place + "/pictures/lighthouse.png",
                "thumbnail": self.place + "/v1/images/%s/thumb/" % image_id, "provider": "flickr", "mature": False, "width": 40, "height": 30,
                "attribution": "\"Lighthouse\" by Kenneth Moore is licensed under CC BY 2.0."}
        made.update(more)
        return made

    def script(self, results=None, about=None):
        def seen(answer, keep=False):
            def handler(handler):
                self.agents.append(handler.headers.get("User-Agent"))
                if keep:
                    self.queries.append(dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(handler.path).query)))
                return answer
            return handler
        results = [self.result()] if results is None else results
        Stand.script[("GET", "/v1/images/")] = seen(ok({"result_count": 240, "page_count": 120, "page_size": 20, "page": 1, "results": results}), keep=True)
        Stand.script[("GET", "/v1/images/%s/" % ID)] = seen(ok(about or self.result()))
        Stand.script[("GET", "/pictures/lighthouse.png")] = seen((200, {"Content-Type": "image/png"}, self.picture))

    def paths(self):
        return [path.partition("?")[0] for _method, path, *_rest in Stand.seen]

    # ------------------------------------------------------------ searching

    def test_the_search(self):
        status, answer = self.ask("GET", "/openverse/search?q=" + urllib.parse.quote("red lighthouse & sea"))
        self.assertEqual(status, 200, answer)
        self.assertEqual(self.queries, [{"q": "red lighthouse & sea", "page": "1", "page_size": "20", "license_type": "modification", "mature": "false"}])
        self.assertEqual(self.agents, [AGENT])
        self.assertEqual((answer["page"], answer["pages"], answer["count"]), (1, 50, 240))
        self.assertEqual(answer["pictures"], [{
            "id": ID, "title": "Lighthouse", "creator": "Kenneth Moore", "creatorUrl": "https://www.flickr.com/photos/k", "license": "by",
            "licenseVersion": "2.0", "licenseUrl": "https://creativecommons.org/licenses/by/2.0/", "landing": "https://www.flickr.com/photos/k/1",
            "attribution": "\"Lighthouse\" by Kenneth Moore is licensed under CC BY 2.0.", "provider": "flickr",
            "url": self.place + "/pictures/lighthouse.png", "thumbnail": self.place + "/v1/images/%s/thumb/" % ID, "width": 40, "height": 30}])
        self.assertEqual(self.ask("GET", "/openverse/search?q=sea&page=3&use=commercial")[0], 200)
        self.assertEqual(self.queries[-1], {"q": "sea", "page": "3", "page_size": "20", "license_type": "commercial,modification", "mature": "false"})

    def test_results_that_do_not_fit_are_left_out(self):
        fits = [self.result("%08d-0000-0000-0000-%012d" % (n, n), license=licence) for n, licence in enumerate(["cc0", "pdm", "by-sa", "BY"])]
        unfit = [self.result(OTHER, license="by-nd"), self.result(OTHER, license="by-nc"), self.result(OTHER, license="by-nc-sa"),
                 self.result(OTHER, mature=True), self.result("not-an-id"), self.result(OTHER, url="file:///etc/passwd"),
                 self.result(OTHER, url=None), {"id": OTHER}, "not an object", self.result(OTHER, creator_url="javascript:x", foreign_landing_url=7)]
        self.script(fits + unfit)
        status, answer = self.ask("GET", "/openverse/search?q=sea")
        self.assertEqual([one["license"] for one in answer["pictures"]], ["cc0", "pdm", "by-sa", "by", "by"])
        self.assertEqual((answer["pictures"][-1]["creatorUrl"], answer["pictures"][-1]["landing"]), ("", ""))

    def test_refusals_ask_nothing(self):
        for query, said in (("", "Say what to look for."), ("q=", "Say what to look for."), ("q=%20%20", "Say what to look for."),
                            ("q=" + "x" * 201, "Say what to look for."), ("q=sea&page=0", "That page cannot be asked for."),
                            ("q=sea&page=51", "That page cannot be asked for."), ("q=sea&page=two", "That page cannot be asked for."),
                            ("q=sea&page=-1", "That page cannot be asked for."), ("q=sea&use=sell", "That is not a use the search knows.")):
            self.assertEqual(self.ask("GET", "/openverse/search?" + query), (400, {"error": said}), query)
        self.assertEqual(Stand.seen, [])
        self.assertEqual(self.ask("GET", "/openverse/search?q=" + "x" * 200)[0], 200)

    def test_odd_answers(self):
        for answer, said in ((ok({"results": "no"}), (502, {"error": "Openverse's answer could not be read."})),
                             (ok([1]), (502, {"error": "Openverse's answer could not be read."})),
                             ((200, {}, b"<html>"), (502, {"error": "Openverse's answer could not be read."})),
                             ((429, {}, b""), (502, {"error": "Openverse asks for fewer requests just now: try again in a minute."})),
                             ((503, {}, b""), (502, {"error": "Openverse answered 503."}))):
            Stand.script[("GET", "/v1/images/")] = answer
            self.assertEqual(self.ask("GET", "/openverse/search?q=sea"), said, answer)
        Stand.script[("GET", "/v1/images/")] = ok({"results": [], "page_count": 0})
        self.assertEqual(self.ask("GET", "/openverse/search?q=sea"), (200, {"pictures": [], "page": 1, "pages": 0, "count": 0}))

    # ------------------------------------------------------------ taking one

    def test_a_picture_taken_as_a_reference_card(self):
        status, answer = self.ask("POST", "/openverse/take", {"id": ID.upper()})
        self.assertEqual(status, 200, answer)
        card = answer["card"]
        self.assertEqual((card["name"], card["width"], card["height"]), ("Lighthouse", 40, 30))
        self.assertEqual(card["source"], {"site": "Openverse", "id": ID, "title": "Lighthouse", "creator": "Kenneth Moore",
                                          "creatorUrl": "https://www.flickr.com/photos/k", "license": "by", "licenseVersion": "2.0",
                                          "licenseUrl": "https://creativecommons.org/licenses/by/2.0/", "landing": "https://www.flickr.com/photos/k/1",
                                          "attribution": "\"Lighthouse\" by Kenneth Moore is licensed under CC BY 2.0.", "provider": "flickr",
                                          "url": self.place + "/pictures/lighthouse.png", "width": 40, "height": 30})
        self.assertEqual(self.paths(), ["/v1/images/%s/" % ID, "/pictures/lighthouse.png"])
        self.assertEqual(set(self.agents), {AGENT})
        self.assertEqual(self.ask("GET", "/references")[1]["cards"][0]["source"], card["source"])
        folder = os.path.join(self.server_folder, "references")
        self.assertTrue(os.path.isfile(os.path.join(folder, card["id"] + ".png")))
        self.assertTrue(os.path.isfile(os.path.join(folder, card["id"] + "-thumb.jpg")))

    def test_pictures_that_are_not_taken(self):
        for body in ({}, {"id": ""}, {"id": "x"}, {"id": ID + "0"}, {"id": 7}, "odd"):
            self.assertEqual(self.ask("POST", "/openverse/take", body), (400, {"error": "Which picture? Give its Openverse id."}), body)
        self.assertEqual(Stand.seen, [])
        self.assertEqual(self.ask("POST", "/openverse/take", {"id": OTHER}), (404, {"error": "Openverse has no such picture."}))
        for about, said in ((self.result(license="by-nd"), (400, {"error": "This picture's licence does not let it be changed; it is not taken."})),
                            (self.result(license="by-nc"), (400, {"error": "This picture's licence does not let it be changed; it is not taken."})),
                            (self.result(mature=True), (400, {"error": "This picture is marked mature; it is not taken."})),
                            ({"detail": "odd"}, (502, {"error": "Openverse's answer could not be read."}))):
            Stand.seen[:] = []
            self.script(about=about)
            self.assertEqual(self.ask("POST", "/openverse/take", {"id": ID}), said, about)
            self.assertEqual(self.paths(), ["/v1/images/%s/" % ID], "the picture was fetched")
        self.script()
        self.picture = b"not a picture"
        self.script()
        self.assertEqual(self.ask("POST", "/openverse/take", {"id": ID}), (400, {"error": "That file is not a picture."}))
        Stand.script[("GET", "/pictures/lighthouse.png")] = (404, {}, b"")
        self.assertEqual(self.ask("POST", "/openverse/take", {"id": ID}), (404, {"error": "flickr has no such thing."}))
        self.assertEqual(self.ask("GET", "/references")[1]["cards"], [])


if __name__ == "__main__":
    unittest.main()
