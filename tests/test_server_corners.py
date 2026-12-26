"""Corners of the server's own tools: a picture shown half-way is not worked on, clear parts of a
picture where the result has none, large watermarks, names of an export with a picture that is gone,
and a whole picture handed to the engine for the steps of add-ons."""
import io
import json
import os
import sys
import unittest
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import test_frame_rust as frame  # noqa: E402
from test_keep_rust import handed  # noqa: E402

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402

setUpModule, tearDownModule = frame.setUpModule, frame.tearDownModule


class CornersTest(unittest.TestCase):
    setUp, tearDown = frame.FrameTest.setUp, frame.FrameTest.tearDown

    def ask(self, path, body=None):
        data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data)
        request.add_header("Content-Type", "application/json")
        request.add_header("x-nyxd-worker-key", frame.KEY)
        try:
            with urllib.request.urlopen(request, timeout=300) as answer:
                status, kind, said = answer.status, answer.headers.get("Content-Type"), answer.read()
        except urllib.error.HTTPError as error:
            status, kind, said = error.code, error.headers.get("Content-Type"), error.read()
        if str(kind).startswith("image/"):
            with Image.open(io.BytesIO(said)) as image:
                image.load()
                return status, image.copy()
        return status, json.loads(said) if "json" in str(kind) else said.decode("utf-8", "replace")

    def test_a_picture_shown_half_way_is_not_worked_on(self):
        """[EDIT-007] Keep made a finished version of the half-way pixels, and the depth map worked out
        from them stayed for the whole picture."""
        one = frame.BASE["ids"]["small"]
        library = Library(self.folder)
        library.keep_early(one, b"state")
        library.close()
        asked = {"id": one, "source": one, "frame": {"flip": True}}
        status, said = self.ask("/frame/keep", asked)
        self.assertEqual(status, 400, said)
        self.assertIn("half-way", said["error"])
        depth = os.path.join(self.folder, "images", one + ".depth.png")
        Image.new("L", (40, 30)).save(depth)
        status, said = self.ask("/worker/pictures/carried", handed({"id": one, "width": 40, "height": 30, "alpha": False, "params": {}}, bytes(40 * 30 * 3)))
        self.assertEqual((status, bool(said["record"])), (200, True), said)
        self.assertFalse(os.path.exists(depth))
        self.assertNotEqual(self.ask("/frame/keep", asked)[1].get("error", ""), "This picture is shown half-way: it can be worked on once it is whole.")

    def test_clear_parts_are_white_or_clear(self):
        """[EDIT-008] The colours hidden under the clear parts of a cut-out came back."""
        one = frame.BASE["ids"]["alpha"]  # 120 x 90, clear from the middle on
        plain = {"v": 1, "steps": [{"op": "grain", "amount": 1}], "parts": []}
        status, seen = self.ask("/adjust/preview", {"source": one, "stack": plain})
        self.assertEqual((status, seen.size), (200, (120, 90)))
        self.assertGreater(np.asarray(seen.convert("RGB"))[:, 80:].min(), 235)
        self.assertLess(np.asarray(seen.convert("RGB"))[:20, :20].min(), 100)
        still = {"cut": [{"how": "brush", "width": 10, "points": [[0.2, 0.2], [0.25, 0.25]]}], "pins": [[0.2, 0.2]], "to": [[0.22, 0.2]]}
        status, seen = self.ask("/warp/preview", {"id": one, "source": one, "warp": still})
        self.assertEqual(status, 200, seen)
        self.assertEqual((status, seen.mode), (200, "RGBA"))
        self.assertEqual(seen.getpixel((110, 80))[3], 0)
        status, said = self.ask("/references/from", {"id": one})
        self.assertEqual(status, 200, said)
        status, seen = self.ask("/reference/%s/full" % said["card"]["id"])
        self.assertEqual((status, seen.convert("RGB").getpixel((110, 80))), (200, (255, 255, 255)))
        film = dict(still, poses=[[[0.2, 0.2]], [[0.25, 0.2]]], seconds=2, fps=24, size=720)
        film.pop("to")
        status, said = self.ask("/warp/film/keep", {"id": one, "source": one, "warp": film})
        self.assertEqual(status, 200, said)
        with Image.open(os.path.join(self.folder, "images", said["picture"]["id"] + ".png")) as cover:
            self.assertEqual(cover.convert("RGB").getpixel((110, 80)), (255, 255, 255))

    def test_a_collage_says_whether_its_pieces_were_cut_out(self):
        """[EDIT-009] Without a model for it the pieces kept their backgrounds, and nothing was said."""
        piece = {"id": frame.BASE["ids"]["wide"], "x": 64, "y": 64, "width": 60, "cut": True, "flip": False}
        status, said = self.ask("/collage", {"width": 128, "height": 128, "background": {"colour": "#ffffff"}, "pieces": [piece]})
        self.assertEqual((status, said.get("cut")), (200, False), said)

    def test_a_watermark_above_two_megabytes(self):
        """[EXPORT-007]"""
        made = io.BytesIO()
        Image.fromarray(np.random.default_rng(1).integers(0, 255, (1000, 1000, 3), np.uint8)).save(made, "PNG")
        self.assertGreater(len(made.getvalue()), 2 * 1024 * 1024)
        self.assertEqual(self.ask("/export/marks?name=large", made.getvalue())[0], 200)
        status, said = self.ask("/export/marks?name=larger", bytes(21 * 1024 * 1024))
        self.assertEqual((status, bool(said["error"])), (400, True))

    def test_the_names_of_an_export_with_a_picture_that_is_gone(self):
        """[EXPORT-008] One deleted picture took the names of all away, though the export goes on."""
        status, said = self.ask("/export/names", {"ids": [frame.BASE["ids"]["wide"], "f" * 32], "settings": {"names": "{seed}"}})
        self.assertEqual((status, said.get("names", [""])[0]), (200, "7.png"), said)


class LargePlaneTest(unittest.TestCase):
    def test_a_whole_picture_in_floats_is_taken(self):
        """[ADDON-005] Keep with a step of an add-on failed on a picture above 13 megapixels: its floats
        are more than a body from the page may be."""
        import asyncio

        from aiohttp import web as aio
        from aiohttp.test_utils import TestClient, TestServer

        found = [("POST", path, "json", lambda given: (200, {"size": len(given.get("plane", ""))})) for path in ("/worker/adjust/addon", "/other")]

        async def ask():
            routes = aio.RouteTableDef()
            web.add_aiohttp(routes, found)
            app = aio.Application(client_max_size=1000)
            app.add_routes(routes)
            async with TestClient(TestServer(app)) as client:
                return [(await (await client.post("/nyxdiffusion" + one[1], json={"plane": "x" * 5000})).json())["size"] for one in found]

        self.assertEqual(asyncio.run(ask()), [5000, 0])


if __name__ == "__main__":
    unittest.main()
