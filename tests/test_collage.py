"""Collage: pictures of the tray laid on a canvas and made into a picture (nyxdiffusion/collage.py)."""
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, ImageDraw  # noqa: E402

from nyxdiffusion import collage  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

RED, BLUE, GREEN = (220, 30, 30), (30, 60, 220), (30, 200, 60)


def figure(colour, size=(100, 200)):
    """A picture of a block of colour on white: the block is its figure."""
    image = Image.new("RGB", size, (255, 255, 255))
    ImageDraw.Draw(image).rectangle((size[0] // 4, size[1] // 4, size[0] * 3 // 4 - 1, size[1] * 3 // 4 - 1), fill=colour)
    return image


def block_mask(image, model):
    """The figure of figure(): what is not white."""
    return image.convert("L").point(lambda v: 0 if v > 250 else 255)


class CollageTest(unittest.TestCase):
    def test_a_collage_is_checked(self):
        made = collage.clean({"width": 1000, "height": 700, "background": {"colour": "#ABCDEF"},
                              "pieces": [{"id": "a", "x": 10, "y": 20, "width": 300, "cut": True, "flip": "yes"}]})
        self.assertEqual((made["width"], made["height"], made["background"]), (1000, 704, {"colour": "#abcdef"}))
        self.assertEqual(made["pieces"][0], {"id": "a", "x": 10.0, "y": 20.0, "width": 300.0, "cut": True, "flip": False})
        self.assertEqual(collage.clean({"width": 512, "height": 512, "background": {"colour": "red"},
                                        "pieces": [{"id": "a", "x": 0, "y": 0, "width": 50}]})["background"], {"colour": "#ffffff"})
        for body, why in (({"width": 512, "height": 512, "pieces": []}, "first"),
                          ({"height": 512, "pieces": [{"id": "a"}]}, "width"),
                          ({"width": 512, "height": 512, "pieces": [{"id": "a", "x": 1}]}, "position"),
                          ({"width": 512, "height": 512, "pieces": [{"id": "a", "x": 1, "y": 1, "width": 9}] * 13}, "12")):
            with self.assertRaises(collage.Refused) as caught:
                collage.clean(body)
            self.assertIn(why, str(caught.exception))

    def test_pieces_go_where_they_are_put_the_last_on_top(self):
        pictures = {"r": figure(RED), "b": figure(BLUE)}
        asked = collage.clean({"width": 400, "height": 400, "background": {"colour": "#000000"}, "pieces": [
            {"id": "r", "x": 100, "y": 200, "width": 100, "cut": True},
            {"id": "b", "x": 140, "y": 200, "width": 100, "cut": True, "flip": True}]})
        made = collage.compose(asked, pictures.get, lambda image: block_mask(image, ""))
        self.assertEqual(made.size, (400, 400))
        self.assertEqual(made.getpixel((90, 200)), RED)        # the red one, where the blue one is not
        self.assertEqual(made.getpixel((140, 200)), BLUE)      # the blue one over it
        self.assertEqual(made.getpixel((300, 300)), (0, 0, 0))  # the background
        self.assertEqual(made.getpixel((100, 120)), (0, 0, 0))  # the white around the red one cut away
        whole = collage.compose(asked, pictures.get, None)   # no model: the pieces go on whole
        self.assertEqual(whole.getpixel((100, 120)), (255, 255, 255))
        with self.assertRaises(collage.Refused):
            collage.compose(asked, {"r": figure(RED)}.get, None)

    def test_a_picture_may_be_the_background(self):
        asked = collage.clean({"width": 200, "height": 100, "background": {"id": "g"}, "pieces": [{"id": "g", "x": 0, "y": 0, "width": 10}]})
        made = collage.compose(asked, {"g": Image.new("RGB", (300, 300), GREEN)}.get)
        self.assertEqual(made.getpixel((150, 60)), GREEN)

    def test_the_words_are_those_of_the_pieces_then_of_the_background(self):
        self.assertEqual(collage.words_of(["1girl, solo, red scarf, white background", "1girl, smile, simple background"],
                                          "scenery, park, no humans, best quality"),
                         "1girl, solo, red scarf, smile, scenery, park, best quality")
        self.assertEqual(collage.words_of(["a vase"], "scenery, no humans"), "a vase, scenery, no humans")


class CollageRouteTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))
        self.park = self.works.library.add(Image.new("RGB", (300, 200), GREEN), {"prompt": "scenery, park, no humans", "seed": 1,
                                                                                 "width": 300, "height": 200}, "sheet")
        self.girl = self.works.library.add(figure(RED), {"prompt": "1girl, red coat, white background", "seed": 2, "steps": 30,
                                                         "own": {"prompt": "{sg:Outfits:Red}"}, "width": 100, "height": 200}, "sheet2")

    def body(self, cut=True):
        return {"width": 600, "height": 400, "background": {"id": self.park["id"]},
                "pieces": [{"id": self.girl["id"], "x": 300, "y": 200, "width": 100, "cut": cut}]}

    def test_the_collage_is_a_new_picture_in_work(self):
        status, answer = self.works.answer_collage(self.body())
        self.assertEqual(status, 200, answer)
        self.assertFalse(answer["cut"])          # no background removal model here: the piece went on whole
        made = answer["picture"]
        self.assertEqual((made["width"], made["height"], made["params"]["collage"]), (600, 400, 1))
        self.assertEqual(made["params"]["prompt"], "1girl, red coat, scenery, park")
        self.assertEqual(made["params"]["steps"], 30)               # the settings of the first piece
        self.assertNotIn("own", made["params"])                    # not its own words: Redraw starts from the collage's
        self.assertIn(made["id"], [picture["id"] for picture in answer["tray"]])
        image = self.works.library.open(made["id"])
        self.assertEqual(image.getpixel((300, 200)), RED)
        self.assertEqual(image.getpixel((20, 20)), GREEN)
        self.assertEqual(image.getpixel((300, 110)), (255, 255, 255))

    def test_with_a_model_the_pieces_are_cut_out(self):
        with mock.patch.object(FakeHost, "background_models", lambda host: ["birefnet.safetensors"]), \
                mock.patch.object(FakeHost, "figure_mask", lambda host, image, model: block_mask(image, model)):
            status, answer = self.works.answer_collage(self.body())
        self.assertTrue(answer["cut"])
        self.assertEqual(self.works.library.open(answer["picture"]["id"]).getpixel((300, 110)), GREEN)

    def test_what_cannot_be_made_says_why(self):
        self.assertEqual(self.works.answer_collage({"width": 600, "height": 400, "pieces": []})[0], 400)
        gone = self.body()
        gone["pieces"][0]["id"] = "gone"
        self.assertEqual(self.works.answer_collage(gone)[0], 404)


if __name__ == "__main__":
    unittest.main()
