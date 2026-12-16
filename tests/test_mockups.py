"""Mock-ups: a picture placed on a template with its perspective and light (nyxdiffusion/mockups.py)."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, ImageDraw  # noqa: E402

from nyxdiffusion import mockups  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

RED, GREEN, BLUE, YELLOW = (220, 30, 30), (30, 200, 60), (30, 60, 220), (230, 210, 40)


def quarters(size=(200, 300)):
    """A picture of four colours: red top left, green top right, blue bottom left, yellow bottom right."""
    width, height = size
    image = Image.new("RGB", size)
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, width // 2 - 1, height // 2 - 1), fill=RED)
    draw.rectangle((width // 2, 0, width, height // 2 - 1), fill=GREEN)
    draw.rectangle((0, height // 2, width // 2 - 1, height), fill=BLUE)
    draw.rectangle((width // 2, height // 2, width, height), fill=YELLOW)
    return image


def png(image):
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


def near(one, other, by=12):
    return all(abs(a - b) <= by for a, b in zip(one, other))


class PlaceTest(unittest.TestCase):
    def test_the_picture_goes_into_the_place_in_perspective(self):
        template = Image.new("RGB", (400, 400), (255, 255, 255))
        corners = [(100.0, 50.0), (300.0, 90.0), (300.0, 310.0), (100.0, 350.0)]
        made = mockups.place(quarters(), template, corners, light=0)
        self.assertEqual(made.size, (400, 400))
        self.assertTrue(near(made.getpixel((140, 130)), RED))
        self.assertTrue(near(made.getpixel((260, 140)), GREEN))
        self.assertTrue(near(made.getpixel((140, 270)), BLUE))
        self.assertTrue(near(made.getpixel((260, 260)), YELLOW))
        self.assertEqual(made.getpixel((20, 20)), (255, 255, 255))           # outside: the template
        self.assertEqual(made.getpixel((200, 60)), (255, 255, 255))          # above the slanting top edge

    def test_the_middle_is_cut_to_the_shape_of_the_place(self):
        self.assertAlmostEqual(mockups.aspect([(0, 0), (200, 0), (200, 100), (0, 100)]), 2.0)
        self.assertEqual(mockups.cover(Image.new("RGB", (300, 300)), 2.0).size, (300, 150))
        self.assertEqual(mockups.cover(Image.new("RGB", (300, 300)), 0.5).size, (150, 300))

    def test_the_light_of_the_place_is_laid_over_the_picture(self):
        template = Image.new("RGB", (200, 200), (0, 0, 0))
        ImageDraw.Draw(template).rectangle((0, 0, 99, 199), fill=(250, 250, 250))
        ImageDraw.Draw(template).rectangle((100, 0, 199, 199), fill=(125, 125, 125))   # the right half in shade
        white = Image.new("RGB", (100, 100), (200, 200, 200))
        corners = [(0.0, 0.0), (200.0, 0.0), (200.0, 200.0), (0.0, 200.0)]
        lit = mockups.place(white, template, corners, light=1)
        self.assertTrue(near(lit.getpixel((50, 100)), (200, 200, 200), 4))
        self.assertTrue(near(lit.getpixel((150, 100)), (100, 100, 100), 4))
        half = mockups.place(white, template, corners, light=0.5)
        self.assertTrue(near(half.getpixel((150, 100)), (150, 150, 150), 4))
        flat = mockups.place(white, template, corners, light=0)
        self.assertEqual(flat.getpixel((150, 100)), (200, 200, 200))

    def test_a_mask_of_the_template_hides_part_of_the_place(self):
        template = Image.new("RGB", (100, 100), (255, 255, 255))
        mask = Image.new("L", (100, 100), 255)
        ImageDraw.Draw(mask).rectangle((0, 0, 49, 99), fill=0)
        made = mockups.place(Image.new("RGB", (50, 50), RED), template, [(0, 0), (100, 0), (100, 100), (0, 100)], 0, mask)
        self.assertEqual((made.getpixel((20, 50)), made.getpixel((80, 50))), ((255, 255, 255), RED))

    def test_the_apps_own_templates_are_drawn(self):
        listed = mockups.Templates(lambda: []).list()
        self.assertEqual([one["id"] for one in listed], ["poster", "framed", "phone", "book", "mug"])
        for one in listed:
            picture, corners, light, mask = mockups.Templates(lambda: []).get(one["id"])
            self.assertEqual(picture.size, (one["width"], one["height"]))
            self.assertGreater(mockups._area(corners), 100000)       # clockwise, and large
            # The place is drawn light, so the picture keeps its colours there.
            middle = (int(sum(x for x, _ in corners) / 4), int(sum(y for _, y in corners) / 4))
            self.assertGreater(min(picture.getpixel(middle)), 220)
        self.assertIsNone(mockups.Templates(lambda: []).get("nothing"))


class TemplateFilesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)

    def write(self, name, given, picture=True):
        if picture:
            Image.new("RGB", (300, 200), (240, 240, 240)).save(os.path.join(self.folder, name + ".png"))
        with open(os.path.join(self.folder, name + ".json"), "w") as handle:
            handle.write(given if isinstance(given, str) else json.dumps(given))
        return os.path.join(self.folder, name + ".json")

    def test_a_template_is_read_and_checked(self):
        read = mockups.read_template(self.write("card", {"name": "A card", "corners": [[20, 20], [280, 30], [270, 180], [30, 170]], "light": 0.6}))
        self.assertEqual((read["name"], read["light"], read["mask"]), ("A card", 0.6, None))
        self.assertEqual((read["curve"], read["bow"], read["displace"], read["depth"]), (0.0, 0.0, None, 12.0))
        bent = mockups.read_template(self.write("mug", {"corners": [[20, 20], [280, 20], [280, 180], [20, 180]], "curve": 90, "bow": 0.1, "depth": 30}))
        self.assertEqual((bent["curve"], bent["bow"], bent["depth"]), (90.0, 0.1, 30.0))
        self.assertTrue(read["picture"].endswith("card.png"))
        for given, why in (({"corners": [[0, 0], [10, 0]]}, "four"),
                           ({"corners": [[0, 0], [400, 0], [300, 200], [0, 200]]}, "outside"),
                           ({"corners": [[0, 0], [0, 200], [300, 200], [300, 0]]}, "order"),
                           ({"corners": [[0, 0], [300, 0], [300, 200], [0, 200]], "light": 2}, "light"),
                           ({"corners": [[0, 0], [300, 0], [300, 200], [0, 200]], "mask": "../x.png"}, "mask"),
                           ("not json", "read")):
            with self.assertRaises(mockups.Refused) as caught:
                mockups.read_template(self.write("bad", given))
            self.assertIn(why, str(caught.exception))
        with self.assertRaises(mockups.Refused) as caught:
            mockups.read_template(self.write("alone", {"corners": [[0, 0], [300, 0], [300, 200], [0, 200]]}, picture=False))
        self.assertIn("no picture", str(caught.exception))


class MockupRoutesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.works = Works(FakeHost(), self.folder)
        self.picture = self.works.library.add(quarters(), {"prompt": "a thing", "seed": 1}, "sheet")

    def addon(self, template):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("nyxdiffusion-addon.json", json.dumps({"id": "desk-things", "name": "Desk things", "version": "1.0",
                                                                  "author": "Someone", "api": 1}))
            archive.writestr("mockups/card.json", json.dumps(template))
            archive.writestr("mockups/card.png", png(Image.new("RGB", (300, 200), (240, 240, 240))))
        status, answer = self.works.answer_addon_stage(data.getvalue())
        return status, answer

    def test_a_picture_is_put_on_a_template(self):
        templates = self.works.answer_mockups()[1]["templates"]
        self.assertEqual(len(templates), 5)
        status, data, kind = self.works.answer_mockup({"id": self.picture["id"], "template": "phone"})
        self.assertEqual((status, kind), (200, "image/png"))
        self.assertEqual(Image.open(io.BytesIO(data)).size, (1600, 1200))
        name, thumb, kind = self.works.mockup_thumb({"id": "book"})
        self.assertEqual((kind, max(Image.open(io.BytesIO(thumb)).size)), ("image/jpeg", mockups.THUMB))
        self.assertIsNone(self.works.mockup_thumb({"id": "nothing"}))
        self.assertEqual(self.works.answer_mockup({"id": "gone", "template": "phone"})[0], 404)
        self.assertEqual(self.works.answer_mockup({"id": self.picture["id"], "template": "nothing"})[0], 404)

    def test_templates_come_in_addons(self):
        status, answer = self.addon({"name": "Card on a desk", "corners": [[20, 20], [280, 30], [270, 180], [30, 170]]})
        self.assertEqual(status, 200, answer)
        self.assertEqual(answer["addon"]["contents"]["mockups"], 1)
        self.assertEqual(self.works.answer_addon_confirm({"token": answer["token"]})[0], 200)
        templates = self.works.answer_mockups()[1]["templates"]
        self.assertEqual(templates[-1], {"id": "desk-things/card", "name": "Card on a desk", "width": 300, "height": 200, "from": "desk-things"})
        status, data, _ = self.works.answer_mockup({"id": self.picture["id"], "template": "desk-things/card"})
        self.assertEqual(Image.open(io.BytesIO(data)).size, (300, 200))
        self.works.answer_addon_switch({"id": "desk-things", "on": False})
        self.assertEqual(len(self.works.answer_mockups()[1]["templates"]), 5)
        self.assertEqual(self.works.answer_mockup({"id": self.picture["id"], "template": "desk-things/card"})[0], 404)

    def test_an_addon_with_a_broken_template_is_refused(self):
        status, answer = self.addon({"corners": [[0, 0], [10, 0]]})
        self.assertEqual(status, 400)
        self.assertIn("mockups/card.json", answer["error"])


if __name__ == "__main__":
    unittest.main()
