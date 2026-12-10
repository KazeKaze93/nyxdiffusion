"""Taking a thing away: the spot filled from around it (nyxdiffusion/fill.py), then Repaint's light pass."""
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, ImageDraw  # noqa: E402

from nyxdiffusion import fill  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return condition()


def ball(size=(256, 320)):
    """A red ball on a blue ground, and the mask over the ball."""
    image = Image.new("RGB", size, (60, 110, 200))
    ImageDraw.Draw(image).ellipse((90, 120, 170, 200), fill=(220, 30, 30))
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).ellipse((84, 114, 176, 206), fill=255)
    return image, mask


class FillTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def test_opencv_fills_the_spot_from_around_it_and_leaves_the_rest(self):
        image, mask = ball()
        out, way = fill.fill(image, mask)
        self.assertEqual(way, "opencv")
        red, green, blue = out.getpixel((130, 160))
        self.assertLess(abs(red - 60) + abs(green - 110) + abs(blue - 200), 30)   # the ball is gone
        self.assertEqual(out.getpixel((10, 10)), image.getpixel((10, 10)))         # far away nothing changes
        self.assertEqual(out.size, image.size)

    def test_lama_sees_the_spot_with_the_picture_around_it(self):
        _, mask = ball((2000, 1000))
        self.assertEqual(fill.box_of(mask), (20, 50, 241, 271))
        self.assertIsNone(fill.box_of(Image.new("L", (64, 64), 0)))

    def test_lama_is_found_beside_the_models_or_in_the_data_folder(self):
        models = os.path.join(self.root, "models", "checkpoints")
        os.makedirs(models)
        data = os.path.join(self.root, "data")
        folders = fill.folders_of({"checkpoints": [models]}, data)
        self.assertEqual(fill.find_lama(folders), "")
        inpaint = os.path.join(self.root, "models", "inpaint")
        os.makedirs(inpaint)
        open(os.path.join(inpaint, "MAT_Places512.pth"), "wb").close()    # not LaMa
        open(os.path.join(inpaint, "big-lama.pt"), "wb").close()
        self.assertEqual(fill.find_lama(folders), os.path.join(inpaint, "big-lama.pt"))

    def test_a_lama_model_is_called_with_the_picture_and_the_hole(self):
        image, mask = ball()
        seen = {}

        class Model(object):
            def eval(self):
                return self

            def to(self, device):
                return self

            def __call__(self, picture, hole):
                seen["shapes"] = (tuple(picture.shape), tuple(hole.shape))
                return picture * 0 + 0.5   # grey everywhere

        lama = fill.Lama("big-lama.pt")
        lama._model = Model()
        out, way = fill.fill(image, mask, lama)
        self.assertEqual(way, "lama")
        self.assertEqual(seen["shapes"][0][:2], (1, 3))
        self.assertEqual(seen["shapes"][1][:2], (1, 1))
        self.assertEqual(seen["shapes"][0][2:], seen["shapes"][1][2:])
        self.assertTrue(all(side % 8 == 0 for side in seen["shapes"][0][2:]))
        self.assertEqual(out.getpixel((130, 160)), (128, 128, 128))
        self.assertEqual(out.getpixel((10, 10)), image.getpixel((10, 10)))


class TakeAwayTest(unittest.TestCase):
    STROKE = [{"points": [[130, 160]], "width": 90}]

    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))
        image, _ = ball()
        self.picture = self.works.library.add(image, {"prompt": "a red ball", "negative": "blurry", "seed": 5}, "sheet")
        self.works.library.mark(self.picture["id"], {"picked": True})

    def variants(self, answer):
        self.assertEqual(answer[0], 200, answer[1])
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        job = self.works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual(job["state"], "done", job)
        return [self.works.library.get(made) for made in job["pictures"]]

    def test_needs_no_words_and_goes_over_the_filled_spot_lightly(self):
        passes = []
        original = FakeHost.repaint

        def repaint(host, image, mask, params, how):
            passes.append((image.getpixel((130, 160)), how))
            return original(host, image, mask, params, how)

        with mock.patch.object(FakeHost, "repaint", repaint):
            made = self.variants(self.works.answer_repaint({"id": self.picture["id"], "strokes": self.STROKE, "take": True,
                                                            "count": 2, "seed": 7, "colours": [{"points": [[5, 5]], "width": 9,
                                                                                               "colour": "#00ff00"}]}))
        self.assertEqual(len(made), 2)
        self.assertEqual([how["strength"] for _, how in passes], [0.3, 0.3])
        self.assertEqual([how["prompt"] for _, how in passes], ["", ""])
        self.assertEqual(passes[0][1]["negative"], "blurry")
        self.assertGreater(passes[0][0][2], 150)            # the pass starts from the fill, not from the ball
        self.assertEqual(made[0]["params"]["repaint"]["take"], "opencv")
        self.assertEqual(made[0]["kind"], "variant")

    def test_at_strength_0_the_fill_alone_is_one_picture_without_the_model(self):
        with mock.patch.object(FakeHost, "repaint", side_effect=AssertionError("no pass")):
            made = self.variants(self.works.answer_repaint({"id": self.picture["id"], "strokes": self.STROKE, "take": True,
                                                            "strength": 0, "count": 4}))
        self.assertEqual(len(made), 1)
        self.assertEqual(made[0]["params"]["repaint"], {"take": "opencv", "strength": 0})

    def test_the_strength_is_kept_low_and_a_spot_is_still_needed(self):
        self.assertEqual(self.works.answer_repaint({"id": self.picture["id"], "strokes": [], "take": True})[0], 400)
        self.assertEqual(self.works.answer_repaint({"id": self.picture["id"], "strokes": self.STROKE})[0], 400)   # Repaint needs words
        self.variants(self.works.answer_repaint({"id": self.picture["id"], "strokes": self.STROKE, "take": True, "strength": 1,
                                                 "count": 1}))
        self.assertEqual(self.works.answer_jobs()[1]["jobs"][-1]["total"], 1)
        made = self.works.library.get(self.works.answer_jobs()[1]["jobs"][-1]["pictures"][0])
        self.assertEqual(made["params"]["repaint"]["strength"], 0.8)

    def test_the_options_say_how_the_spot_is_filled(self):
        options = self.works.answer_options()[1]["repaint"]["take"]
        self.assertEqual((options["strength"], options["limits"]["strength"], options["lama"]), (0.3, [0.0, 0.8], ""))


if __name__ == "__main__":
    unittest.main()
