"""The check after a sheet with regions (nyxdiffusion/region_check.py), with a stand-in tagger."""
import os
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import region_check  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

KNOWN = {"1girl", "2girls", "red hair", "blue hair", "green eyes", "smile", "school uniform", "standing", "maid"}
GIVEN = {"across": True, "ratios": [1.0, 1.0], "prompts": ["(red hair:1.2), green eyes, maid", "blue_hair, school uniform, smile"]}


def reader(left, right):
    """A stand-in tagger: one set of tags for a part on the left of the frame, one for the right."""
    return lambda part: left if part.info.get("side") == "left" else right


class Cut(object):
    """A picture whose parts say which side they were cut from."""

    def __init__(self, width, height):
        self.width, self.height = width, height

    def crop(self, box):
        part = Image.new("RGB", (8, 8))
        part.info["side"] = "left" if box[0] == 0 else "right"
        return part


class RegionCheckTest(unittest.TestCase):
    def test_the_words_of_a_prompt_the_tagger_knows(self):
        found = region_check.words_of("<lora:x:1>, (red_hair:1.3), [Green Eyes], ((maid)), BREAK smile, not a tag", KNOWN)
        self.assertEqual(found, {"red hair", "green eyes", "maid", "smile"})
        self.assertEqual(region_check.words_of("(smile \\(expression\\):1.1)", {"smile (expression)"}), {"smile (expression)"})

    def test_each_region_part_is_cut_a_little_inside_at_a_border(self):
        made = region_check.boxes(1000, 800, {"across": True, "ratios": [1, 3]})
        self.assertEqual(made, [(0, 0, 210, 800), (290, 0, 1000, 800)])
        self.assertEqual(region_check.boxes(100, 200, {"across": False, "ratios": [1, 1]})[1], (0, 108, 100, 200))

    def test_a_region_holds_with_its_own_words_and_not_the_neighbours(self):
        picture = Cut(1000, 800)
        good = region_check.check(picture, "2girls, standing, smile", GIVEN,
                                  reader({"red hair", "green eyes"}, {"blue hair", "school uniform"}), KNOWN)
        self.assertTrue(good["holds"])
        self.assertEqual(good["regions"][0]["own"], ["green eyes", "maid", "red hair"])   # smile is the base's
        self.assertEqual(good["regions"][1]["own"], ["blue hair", "school uniform"])
        self.assertEqual((good["regions"][0]["share"], good["regions"][1]["share"]), (0.67, 1.0))
        # The left one shows the neighbour's look: hair and clothes leaked.
        leaked = region_check.check(picture, "2girls", GIVEN, reader({"red hair", "blue hair", "school uniform"},
                                                                     {"blue hair", "school uniform"}), KNOWN)
        self.assertFalse(leaked["holds"])
        self.assertEqual((leaked["regions"][0]["found"], leaked["regions"][0]["others"]), (["red hair"], ["blue hair", "school uniform"]))
        # A region whose words the tagger knows none of is not told either way.
        quiet = region_check.check(picture, "", dict(GIVEN, prompts=["a knight", "blue hair"]),
                                   reader(set(), {"blue hair"}), KNOWN)
        self.assertEqual((quiet["regions"][0]["share"], quiet["holds"]), (None, True))


class FacesTest(unittest.TestCase):
    def test_each_face_is_read_as_its_figure_in_the_region_of_its_middle(self):
        class Picture(object):
            width, height = 1000, 800

            def crop(self, box):
                part = Image.new("RGB", (8, 8))
                part.info["box"] = box
                return part

        # Two faces; the second stands just right of the border, its figure reaching across it.
        faces = [(200, 100, 280, 180), (520, 120, 600, 200)]
        self.assertEqual(region_check.figure(faces[1], 1000, 800), (432, 80, 688, 520))
        self.assertEqual(region_check.parts(Picture(), GIVEN, faces), [[region_check.figure(faces[0], 1000, 800)],
                                                                      [region_check.figure(faces[1], 1000, 800)]])

        def read(part):
            # The right figure wears the left one's apron: a leak the region parts would cut off.
            return {"red hair", "green eyes", "maid"} if part.info["box"][0] < 300 else {"blue hair", "school uniform", "maid"}

        found = region_check.check(Picture(), "2girls", GIVEN, read, KNOWN, faces)
        self.assertEqual(found["by"], "faces")
        self.assertEqual([(one["holds"], one["others"], one["figures"]) for one in found["regions"]],
                         [(True, [], 1), (False, ["maid"], 1)])
        # A region with no face in it holds not: its character is not there.
        alone = region_check.check(Picture(), "2girls", GIVEN, read, KNOWN, [faces[0]])
        self.assertEqual([(one["holds"], one["figures"]) for one in alone["regions"]], [(True, 1), (False, 0)])

    def test_two_figures_standing_close_stop_halfway_between_their_faces(self):
        # As measured on nyx_v2 at 896 x 1152: faces about 150 px wide, their middles 247 px
        # apart. Each figure reached over the other face, and both were read with both looks.
        faces = [(243, 114, 395, 263), (495, 126, 638, 272)]
        self.assertEqual(region_check.figure(faces[0], 896, 1152), (75, 38, 562, 874))
        self.assertEqual(region_check.figures(faces, 896, 1152), [(75, 38, 442, 874), (442, 54, 795, 841)])
        # One above the other: the upper figure stops halfway down to the lower face.
        stacked = [(400, 100, 500, 200), (410, 500, 510, 600)]
        self.assertEqual(region_check.figures(stacked, 1000, 1200)[0], (290, 50, 610, 350))
        # Faces apart, each outside the other's figure: nothing is cut.
        apart = [(100, 100, 150, 150), (800, 100, 850, 150)]
        self.assertEqual(region_check.figures(apart, 1000, 800), [region_check.figure(face, 1000, 800) for face in apart])


class SheetTest(unittest.TestCase):
    def test_a_sheet_with_regions_carries_its_check(self):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        works = Works(FakeHost(), folder)

        class Stand(object):
            name = "stand-in"

            def vocabulary(self):
                return KNOWN

            def seen(self, part, general):
                return {"red hair", "green eyes", "maid"}

        works._tagger = lambda: Stand()
        works.answer_sheet({"request": {"prompt": "2girls", "count": 1, "seed": 3, "width": 256, "height": 320,
                                        "regions": dict(GIVEN, negatives=["", ""])}})
        end = time.time() + 60    # a machine busy with other work takes over ten seconds
        while works.queue.busy() and time.time() < end:
            time.sleep(0.02)
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        found = picture["params"]["region_check"]
        self.assertFalse(found["holds"])                                     # both parts show the first one
        self.assertEqual([one["holds"] for one in found["regions"]], [True, False])
        # Without a tagger, nothing is said.
        works._tagger = lambda: None
        self.assertIsNone(works.region_check(Image.new("RGB", (64, 64)), {"prompt": "", "regions": GIVEN}))


if __name__ == "__main__":
    unittest.main()
