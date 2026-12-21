import base64
import io
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import pose_regions, regions  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def person(centre, size=1.0, sure=1.0):
    """The 18 body points of a standing figure as a pose estimator gives them, as shares of
    the canvas: [x, y, how sure] each, in OpenPose's (COCO) order."""
    shape = [(0, 0.2), (0, 0.3), (-0.06, 0.3), (-0.08, 0.42), (-0.09, 0.52), (0.06, 0.3), (0.08, 0.42), (0.09, 0.52),
             (-0.04, 0.55), (-0.04, 0.72), (-0.04, 0.9), (0.04, 0.55), (0.04, 0.72), (0.04, 0.9),
             (-0.015, 0.19), (0.015, 0.19), (-0.03, 0.2), (0.03, 0.2)]
    values = []
    for dx, y in shape:
        values += [centre + dx * size, 0.2 + (y - 0.2) * size, sure]
    return {"pose_keypoints_2d": values, "face_keypoints_2d": None, "hand_left_keypoints_2d": None, "hand_right_keypoints_2d": None}


def frames(*people, **canvas):
    return [dict({"people": list(people), "canvas_width": 512, "canvas_height": 512}, **canvas)]


def painted(answer):
    return Image.open(io.BytesIO(base64.b64decode(answer["map"])))


class FiguresTest(unittest.TestCase):
    def test_two_figures_give_two_parts_from_left_to_right(self):
        # The right one first, as an estimator may give them.
        answer = pose_regions.build(frames(person(0.72), person(0.28)), 512, 512)
        self.assertEqual(answer["figures"], 2)
        self.assertNotIn("note", answer)
        image = painted(answer)
        self.assertEqual((image.size, image.mode), ((128, 128), "L"))
        # Each figure's neck is its own part; the ground far from both is no part.
        self.assertEqual(image.getpixel((int(0.28 * 128), int(0.3 * 128))), 1)
        self.assertEqual(image.getpixel((int(0.72 * 128), int(0.3 * 128))), 2)
        self.assertEqual(image.getpixel((0, 127)), 0)
        self.assertEqual(image.getpixel((64, 2)), 0)
        # The head reaches farther than the body: above the nose more is painted than past a wrist.
        column = [image.getpixel((int(0.28 * 128), y)) for y in range(128)]
        self.assertLess(column.index(1), int(0.2 * 128 - 0.12 * 128))
        # The map is one regions take.
        given = {"layout": "paint", "prompts": ["a", "b"], "map": answer["map"]}
        self.assertEqual(regions.problem(given), "")
        # The bones in white on a transparent ground, at half the frame.
        skeleton = Image.open(io.BytesIO(base64.b64decode(answer["skeleton"])))
        self.assertEqual((skeleton.size, skeleton.mode), ((256, 256), "RGBA"))
        self.assertEqual(skeleton.getpixel((0, 0))[3], 0)
        # Halfway from the neck to the right hip there is a bone.
        x, y = int(0.26 * 256), int(0.425 * 256)
        self.assertEqual(skeleton.crop((x - 2, y - 2, x + 3, y + 3)).getextrema(), ((0, 255), (0, 255), (0, 255), (0, 255)))

    def test_a_pixel_two_figures_claim_goes_to_the_nearer_bone(self):
        answer = pose_regions.build(frames(person(0.4), person(0.6)), 512, 512)
        image = painted(answer)
        # Between the two, each side goes to the figure on it.
        self.assertEqual(image.getpixel((int(0.47 * 128), int(0.5 * 128))), 1)
        self.assertEqual(image.getpixel((int(0.53 * 128), int(0.5 * 128))), 2)

    def test_fewer_than_two_figures_are_refused(self):
        with self.assertRaises(ValueError) as one:
            pose_regions.build(frames(person(0.5)), 512, 512)
        self.assertEqual(str(one.exception), "There is one figure in the pose: regions need two or more.")
        # Points the estimator is not sure of are no figure.
        for given in (frames(), frames(person(0.3, sure=0.1), person(0.7, sure=0.1))):
            with self.assertRaises(ValueError) as none:
                pose_regions.build(given, 512, 512)
            self.assertEqual(str(none.exception), "No figure was found in the pose.")

    def test_of_more_than_four_figures_the_four_largest_have_parts(self):
        people = [person(0.1, 0.5), person(0.3), person(0.5), person(0.7), person(0.9, 0.6)]
        answer = pose_regions.build(frames(*people, canvas_width=1024), 1024, 512)
        self.assertEqual((answer["figures"], answer["note"]), (4, "5 figures found: the four largest have parts."))
        image = painted(answer)
        # The smallest (on the left) has none; the rest go 1 to 4 from left to right.
        self.assertEqual(image.getpixel((int(0.1 * 256), int(0.3 * 128))), 0)
        self.assertEqual([image.getpixel((int(x * 256), int(0.3 * 128))) for x in (0.3, 0.5, 0.7, 0.9)], [1, 2, 3, 4])

    def test_points_are_placed_on_the_frame_through_the_padded_canvas(self):
        # A frame of 1000 × 768 is read at 768: 1000 wide, padded to 1024 on the right.
        found = pose_regions.figures(frames(person(0.25), canvas_width=1024, canvas_height=768), 1000, 768)
        self.assertEqual(pose_regions.resolution_of(1000, 768), 768)
        self.assertAlmostEqual(found[0]["body"][1][0], 256.0)
        self.assertAlmostEqual(found[0]["body"][1][1], 0.3 * 768)
        # Pixels of the canvas, as some estimators give them, land on the same place.
        pixels = person(0.25)
        pixels["pose_keypoints_2d"] = [value * (1024 if place % 3 == 0 else 768) if place % 3 != 2 else value
                                       for place, value in enumerate(pixels["pose_keypoints_2d"])]
        again = pose_regions.figures(frames(pixels, canvas_width=1024, canvas_height=768), 1000, 768)
        self.assertAlmostEqual(again[0]["body"][1][0], 256.0)
        # Read at another resolution than the frame's shorter side: scaled to the frame.
        half = pose_regions.figures(frames(person(0.25), canvas_width=512, canvas_height=384), 1000, 768, resolution=384)
        self.assertAlmostEqual(half[0]["body"][1][0], 0.25 * 512 * 2)


class RouteTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.host = FakeHost()
        self.works = Works(self.host, self.folder)
        buffer = io.BytesIO()
        Image.new("RGB", (64, 48), (200, 200, 200)).save(buffer, "PNG")
        self.card = self.works.answer_reference_add(buffer.getvalue(), "two people.png")[1]["card"]["id"]

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_the_route_reads_the_card_fitted_to_the_frame(self):
        self.host.poses = frames(person(0.3), person(0.7), canvas_width=768, canvas_height=1024)
        status, answer = self.works.answer_regions_from_pose({"ref": self.card, "width": 768, "height": 1024})
        self.assertEqual(status, 200, answer)
        self.assertEqual(self.host.posed, ((768, 1024), 768))
        self.assertEqual((answer["figures"], painted(answer).size), (2, (192, 256)))
        self.host.poses = frames(person(0.3))
        self.assertEqual(self.works.answer_regions_from_pose({"ref": self.card, "width": 768, "height": 1024}),
                         (400, {"error": "There is one figure in the pose: regions need two or more."}))
        # A host that reads no pose says so as the Pose reference does.
        self.host.poses = None
        self.assertEqual(self.works.answer_regions_from_pose({"ref": self.card, "width": 768, "height": 1024}),
                         (400, {"error": "The test engine cannot read poses."}))
        self.assertEqual(self.works.answer_regions_from_pose({"ref": "gone", "width": 768, "height": 1024})[0], 404)


if __name__ == "__main__":
    unittest.main()
