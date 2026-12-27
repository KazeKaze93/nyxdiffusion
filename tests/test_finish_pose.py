"""What of a picture's references is followed again in finishing: its pose when asked for
(how["pose"]), its character always."""
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from unittest import mock  # noqa: E402

from nyxdiffusion import detail  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.jobs import Job  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class Host(FakeHost):
    def __init__(self):
        FakeHost.__init__(self)
        self.given, self.repaints = [], []
        self.ways = ["pose", "character"]

    def detectors(self):
        return ["face_yolov8m.pt", "hand_yolov8s.pt"]

    def repaint(self, image, mask, params, how):
        self.repaints.append(how)
        return image, ""

    def references(self, model=None):
        return [{"kind": kind, "with": "a way"} for kind in self.ways]

    def finish(self, image, params, how):
        self.given.append(params)
        return FakeHost.finish(self, image, params, how)


class FinishPoseTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.host = Host()
        self.works = Works(self.host, folder=os.path.join(self.root, "works"))
        pose = self.works.references.add(Image.new("RGB", (32, 48), (1, 2, 3)), "pose")
        look = self.works.references.add(Image.new("RGB", (32, 48), (9, 9, 9)), "look")
        params = self.works.clean({"prompt": "two figures", "refs": [{"id": pose["id"], "kind": "pose", "weight": 0.8},
                                                                    {"id": look["id"], "kind": "character", "weight": 1.0}]})
        self.assertEqual([pick["kind"] for pick in params["refs"]], ["pose", "character"])
        self.record = self.works.library.add(Image.new("RGB", (64, 96), (200, 200, 200)), dict(params, seed=5), "sheet-1")

    def finish(self, given):
        how = self.works.clean_finish(dict(given, detail=False))
        job = Job("finish", {"ids": [self.record["id"]], "how": how}, 1)
        self.works._run_finish(job)
        return how, self.host.given[-1]

    def test_off_unless_asked_for(self):
        how, params = self.finish({})
        self.assertIs(how["pose"], False)
        self.assertEqual([one["kind"] for one in params["_references"]], ["character"])

    def last(self):
        return [record for record in self.works.library.records() if record.get("kind") == "final"][-1]["params"]["finish"]

    def test_the_character_is_followed_in_finishing_too(self):
        """[GEN-068] Hires fix handed over the pose alone: the character it was made to follow was lost."""
        _, params = self.finish({})
        self.assertEqual([(one["kind"], one["weight"], one["image"].size) for one in params["_references"]], [("character", 1.0, (32, 48))])
        self.assertIs(self.last()["look"], True)
        self.assertNotIn("look_not", self.last())
        # Where it cannot be, the picture is finished and says why.
        self.finish({"tiles": True})
        self.assertIn("Tiled Hires fix", self.last()["look_not"])
        self.assertIs(self.last()["tiles"], True)                 # the tiles asked for stay
        self.assertNotIn("look", self.last())
        self.host.ways = ["pose"]
        _, params = self.finish({})
        self.assertNotIn("_references", params)
        self.assertIn("This checkpoint cannot", self.last()["look_not"])
        self.host.ways = ["pose", "character"]
        for card in self.works.references.list():
            self.works.references.delete(card["id"])
        self.finish({})
        self.assertIn("not here any more", self.last()["look_not"])

    def test_going_over_a_face_follows_the_character_and_a_hand_does_not(self):
        """[GEN-069] ADetailer drew the face again from the words alone."""
        places = {"face_yolov8m.pt": [(8, 8, 24, 24)], "hand_yolov8s.pt": [(40, 60, 50, 70)]}

        def finder(image, path, confidence):
            found = []
            for box in places[path]:
                mask = Image.new("L", image.size, 0)
                mask.paste(255, box)
                found.append((0.9, mask))
            return found

        run = detail.run
        with mock.patch.object(detail, "find", finder), mock.patch.object(detail, "available", lambda: True), \
                mock.patch.object(detail, "run", lambda *given, **named: run(*given, **dict(named, finder=finder))):
            job = Job("finish", {"ids": [self.record["id"]], "how": self.works.clean_finish({})}, 1)
            self.works._run_finish(job)
            face, hand = self.host.repaints
            self.assertEqual([one["image"].size for one in face["looks"]], [(22, 22)])    # the face found on it, cut out
            self.assertIs(face["looks_own"], True)
            self.assertNotIn("looks", hand)
            done = [record for record in self.works.library.records() if record.get("kind") == "final"][-1]["params"]["detailed"]
            self.assertEqual([one.get("look") for one in done], [True, None])
            # In tiles the pass goes without it; the face, on a piece of its own, does not.
            del self.host.repaints[:]
            self.works._run_finish(Job("finish", {"ids": [self.record["id"]], "how": self.works.clean_finish({"tiles": True})}, 1))
            self.assertIn("looks", self.host.repaints[0])

    def test_the_pose_goes_along_when_it_is_asked_for(self):
        how, params = self.finish({"pose": True})
        self.assertIs(how["pose"], True)
        self.assertEqual([(one["kind"], one["weight"]) for one in params["_references"]], [("pose", 0.8), ("character", 1.0)])
        self.assertEqual(params["_references"][0]["image"].size, (32, 48))
        # What is kept with the finished picture has no opened pictures in it.
        final = [record for record in self.works.library.records() if record.get("kind") == "final"][-1]
        self.assertNotIn("_references", final["params"])
        self.assertIs(final["params"]["finish"]["pose"], True)

    def guided(self, units, refs=()):
        """A picture made with these guides (and references), as the sheet would keep it."""
        params = self.works.clean({"prompt": "a figure", "refs": list(refs), "controls": units})
        self.record = self.works.library.add(Image.new("RGB", (64, 96), (200, 200, 200)), dict(params, seed=7), "sheet-3")
        return params

    def cards(self):
        pose = self.works.references.add(Image.new("RGB", (40, 60), (5, 5, 5)), "skeleton")
        mask = self.works.references.add(Image.new("L", (40, 60), 255).convert("RGB"), "mask")
        return pose["id"], mask["id"]

    def test_a_pose_guide_is_used_again_with_all_its_settings(self):
        card, mask = self.cards()
        unit = {"ref": card, "type": "pose", "preprocessor": "fake_pose", "model": "fake-union", "weight": 0.7,
                "start": 0.1, "end": 0.8, "mask": mask}
        self.assertEqual(len(self.guided([unit])["controls"]), 1)
        _, given = self.finish({"pose": True})
        units = given["_controls"]
        self.assertEqual([(one["type"], one["preprocessor"], one["model"], one["weight"], one["start"], one["end"], one["mode"])
                          for one in units], [("pose", "fake_pose", "fake-union", 0.7, 0.1, 0.8, "balanced")])
        self.assertEqual(units[0]["image"].size, (40, 60))
        self.assertEqual(units[0]["mask_image"].size, (40, 60))           # the mask goes along
        self.assertNotIn("_references", given)                           # no reference was in the request
        final = [record for record in self.works.library.records() if record.get("kind") == "final"][-1]
        self.assertNotIn("_controls", final["params"])
        self.assertEqual(final["params"]["controls"][0]["type"], "pose")  # the picture keeps how it was made
        # With the switch off, no unit goes into the pass.
        _, given = self.finish({})
        self.assertNotIn("_controls", given)

    def test_a_pose_reference_and_a_pose_guide_go_together_and_other_guides_do_not(self):
        card, _ = self.cards()
        pose = {"ref": card, "type": "pose", "preprocessor": "fake_pose", "model": "fake-union"}
        depth = {"ref": card, "type": "depth", "preprocessor": "fake_depth", "model": "fake-depth"}
        self.guided([depth, pose], refs=[{"id": card, "kind": "pose", "weight": 0.9}])
        _, given = self.finish({"pose": True})
        self.assertEqual([one["kind"] for one in given["_references"]], ["pose"])
        self.assertEqual([one["type"] for one in given["_controls"]], ["pose"])
        # A depth guide alone: nothing is used again.
        self.guided([depth])
        _, given = self.finish({"pose": True})
        self.assertNotIn("_controls", given)
        self.assertNotIn("_references", given)

    def test_a_picture_without_a_pose_reference_finishes_as_before(self):
        params = dict(self.record["params"], refs=[])
        self.record = self.works.library.add(Image.new("RGB", (64, 96), (200, 200, 200)), params, "sheet-2")
        _, given = self.finish({"pose": True})
        self.assertNotIn("_references", given)


if __name__ == "__main__":
    unittest.main()
