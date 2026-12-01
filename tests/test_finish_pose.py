"""A picture's pose reference kept in finishing (how["pose"]), as the host's hires option does."""
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxxworks.host import FakeHost  # noqa: E402
from nyxxworks.jobs import Job  # noqa: E402
from nyxxworks.web import Works  # noqa: E402


class Host(FakeHost):
    def __init__(self):
        FakeHost.__init__(self)
        self.given = []

    def references(self, model=None):
        return [{"kind": "pose", "with": "a skeleton"}, {"kind": "character", "with": "a look"}]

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
        self.assertNotIn("_references", params)

    def test_the_pose_alone_is_handed_to_the_host(self):
        how, params = self.finish({"pose": True})
        self.assertIs(how["pose"], True)
        self.assertEqual([(one["kind"], one["weight"]) for one in params["_references"]], [("pose", 0.8)])
        self.assertEqual(params["_references"][0]["image"].size, (32, 48))
        # What is kept with the finished picture has no opened pictures in it.
        final = [record for record in self.works.library.records() if record.get("kind") == "final"][-1]
        self.assertNotIn("_references", final["params"])
        self.assertIs(final["params"]["finish"]["pose"], True)

    def test_a_picture_without_a_pose_reference_finishes_as_before(self):
        params = dict(self.record["params"], refs=[pick for pick in self.record["params"]["refs"] if pick["kind"] != "pose"])
        self.record = self.works.library.add(Image.new("RGB", (64, 96), (200, 200, 200)), params, "sheet-2")
        _, given = self.finish({"pose": True})
        self.assertNotIn("_references", given)


if __name__ == "__main__":
    unittest.main()
