import io
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import pose_edit  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

from test_pose_regions import frames, person  # noqa: E402


def figure(centre, top=0.2):
    """A standing figure set by hand, in shares of the frame."""
    body = [[centre + value[0] - 0.5, top + value[1] - 0.2] for value in
            ([0.5, 0.2], [0.5, 0.3], [0.44, 0.3], [0.42, 0.42], [0.41, 0.52], [0.56, 0.3], [0.58, 0.42], [0.59, 0.52],
             [0.46, 0.55], [0.46, 0.72], [0.46, 0.9], [0.54, 0.55], [0.54, 0.72], [0.54, 0.9],
             [0.485, 0.19], [0.515, 0.19], [0.47, 0.2], [0.53, 0.2])]
    return {"body": body, "left": [], "right": [], "face": []}


class PoseTest(unittest.TestCase):
    def test_figures_are_cleaned(self):
        hand = [[0.4, 0.5]] * 21
        made = pose_edit.clean([
            {"body": [[0.5, 0.2], [0.5, 1.4], ["x", 0], None, [0.5, 0.3]], "left": hand[:3], "right": [None] * 21, "face": [[0.5, 0.2], [2, 2]]},
            {"body": [[0.1, 0.1]]},  # one point: no figure
            "nothing",
        ] + [figure(0.5)] * 5)
        self.assertEqual(len(made), 4)  # four figures at most
        first = made[0]
        self.assertEqual(first["body"][:5], [[0.5, 0.2], None, None, None, [0.5, 0.3]])
        self.assertEqual(len(first["body"]), 18)
        self.assertEqual((len(first["left"]), first["right"], first["face"]), (21, [], [[0.5, 0.2]]))
        with self.assertRaises(ValueError):
            pose_edit.clean([{"body": [[0.1, 0.1]]}])

    def test_what_an_estimator_found_is_read_in_shares_of_the_frame(self):
        one = person(0.25)
        one["hand_left_keypoints_2d"] = [0.2, 0.5, 0.9] * 2 + [0.2, 0.5, 0.1] * 19
        found = pose_edit.read(frames(one, person(0.75, sure=0.1), canvas_width=1024, canvas_height=768), 1000, 768)
        self.assertEqual(len(found), 1)  # the second is not sure enough to be a figure
        self.assertAlmostEqual(found[0]["body"][1][0], 0.25 * 1024 / 1000, places=4)
        self.assertAlmostEqual(found[0]["body"][1][1], 0.3, places=4)
        self.assertEqual(len(found[0]["left"]), 21)
        self.assertEqual(found[0]["left"][2:], [None] * 19)
        self.assertEqual((found[0]["right"], found[0]["face"]), ([], []))

    def test_figures_are_fitted_as_a_picture_is(self):
        # Set in a tall frame, used in a wide one: the middle of the tall frame is kept.
        made = pose_edit.fit([{"body": [[0.5, 0.5], [0.5, 0.05]] + [None] * 16, "left": [], "right": [], "face": [[0.25, 0.5]]}],
                             (512, 768), (768, 512))
        self.assertEqual(made[0]["body"][0], [0.5, 0.5])
        self.assertIsNone(made[0]["body"][1])  # above the part kept
        self.assertEqual(made[0]["face"], [[0.25, 0.5]])

    def test_the_skeleton_is_drawn_as_openpose_draws_it(self):
        picture = pose_edit.draw([figure(0.5)], 400, 600)
        self.assertEqual(picture.size, (400, 600))
        self.assertEqual(picture.getpixel((200, int(0.3 * 600))), pose_edit.COLOURS[1])  # the neck's point
        self.assertEqual(picture.getpixel((5, 5)), (0, 0, 0))
        # The bone from neck to right shoulder at 60 percent of its colour, half way along.
        self.assertEqual(picture.getpixel((int(0.47 * 400), int(0.3 * 600))), tuple(int(part * 0.6) for part in pose_edit.COLOURS[0]))

    def test_bones_are_wider_on_a_larger_picture(self):
        # [POSE-004] SDXL's ControlNets hardly saw bones 4 pixels wide on 832 x 1216.
        self.assertEqual([pose_edit.stick(*size) for size in ((256, 256), (400, 440), (512, 512), (832, 1216), (2048, 1024))], [4, 4, 5, 12, 20])
        picture = pose_edit.draw([figure(0.5)], 832, 1216)
        x, y = int(0.47 * 832), int(0.3 * 1216)
        self.assertNotEqual(picture.getpixel((x, y + 10)), (0, 0, 0))
        self.assertEqual(picture.getpixel((x, y + 14)), (0, 0, 0))


class PoseRouteTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.host = FakeHost()
        self.works = Works(self.host, self.folder)
        buffer = io.BytesIO()
        Image.new("RGB", (64, 96), (200, 200, 200)).save(buffer, "PNG")
        self.card = self.works.answer_reference_add(buffer.getvalue(), "standing.png")[1]["card"]["id"]

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_a_picture_is_read_and_a_pose_set_by_hand_is_kept(self):
        self.host.poses = frames(person(0.5), canvas_width=512, canvas_height=768)
        status, answer = self.works.answer_pose_read({"ref": self.card, "width": 512, "height": 768})
        self.assertEqual(status, 200, answer)
        self.assertEqual((len(answer["figures"]), answer["width"], answer["height"]), (1, 512, 768))
        # A host that reads no pose still lets one be set from nothing.
        self.host.poses = None
        status, nothing = self.works.answer_pose_read({"ref": self.card, "width": 512, "height": 768})
        self.assertEqual((status, nothing["figures"], nothing["note"]), (200, [], "The test engine cannot read poses."))
        self.assertEqual(self.works.answer_pose_save({"figures": [], "width": 512, "height": 768})[0], 400)

        status, kept = self.works.answer_pose_save({"figures": [figure(0.3), figure(0.7)], "width": 512, "height": 768, "name": "Two"})
        self.assertEqual(status, 200, kept)
        card = kept["card"]
        self.assertEqual((card["name"], card["width"], card["height"], len(card["pose"]["figures"])), ("Two", 512, 768, 2))
        self.assertEqual(self.works.references.open(card["id"]).getpixel((256, int(0.3 * 768))), (0, 0, 0))
        self.assertEqual(self.works.references.open(card["id"]).getpixel((int(0.3 * 512), int(0.3 * 768))), pose_edit.COLOURS[1])
        # Read again: its own figures, with no estimator.
        self.host.posed = None
        again = self.works.answer_pose_read({"ref": card["id"], "width": 512, "height": 768})[1]
        self.assertEqual(again["figures"], card["pose"]["figures"])
        # Its regions come from its figures too.
        status, parts = self.works.answer_regions_from_pose({"ref": card["id"], "width": 512, "height": 768})
        self.assertEqual((status, parts["figures"]), (200, 2))
        self.assertIsNone(self.host.posed)
        # A request with it hands the host the figures fitted to the frame and their skeleton at its size.
        opened = self.works._with_references({"width": 768, "height": 768, "refs": [{"id": card["id"], "kind": "pose", "weight": 0.8}]})
        reference = opened["_references"][0]
        self.assertEqual(reference["image"].size, (768, 768))
        self.assertEqual(len(reference["pose"]), 2)
        self.assertAlmostEqual(reference["pose"][0]["body"][1][0], 0.3, places=4)
        # The picture's own card is a picture, as before.
        plain = self.works._with_references({"width": 512, "height": 768, "refs": [{"id": self.card, "kind": "pose", "weight": 1.0}]})
        self.assertNotIn("pose", plain["_references"][0])


if __name__ == "__main__":
    unittest.main()
