"""A mask by a click on a thing or by the detectors (nyxdiffusion/segment.py, POST /fix/mask) and its use in Repaint."""
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, ImageDraw  # noqa: E402

from nyxdiffusion import canvas, detail, segment  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return condition()


def model_folder(root, name, model_type, weights="model.safetensors"):
    folder = os.path.join(root, name)
    os.makedirs(folder)
    with open(os.path.join(folder, "config.json"), "w") as handle:
        json.dump({"model_type": model_type}, handle)
    open(os.path.join(folder, weights), "wb").close()
    return folder


def square(size, box):
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rectangle(box, fill=255)
    return mask


class SegmentTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def test_sam_models_are_found_beside_the_models_sam_2_first(self):
        checkpoints = os.path.join(self.root, "models", "checkpoints")
        os.makedirs(checkpoints)
        sams = os.path.join(self.root, "models", "sams")
        os.makedirs(sams)
        vit = model_folder(sams, "sam-vit-base", "sam")
        small = model_folder(sams, "sam2.1-hiera-small", "sam2_video")
        model_folder(sams, "not-sam", "clip")
        open(os.path.join(sams, "sam_vit_b_01ec64.pth"), "wb").close()   # the original format is not read
        os.makedirs(os.path.join(sams, "empty"))
        folders = segment.folders_of({"checkpoints": [checkpoints]}, os.path.join(self.root, "data"))
        self.assertEqual(segment.find(folders), [small, vit])
        self.assertEqual(segment.kind_of(small), "sam2")
        self.assertEqual(segment.Segmenter(vit).name, "sam-vit-base")

    def test_a_mask_goes_to_the_page_and_back_as_it_was(self):
        mask = square((64, 48), (10, 10, 30, 20))
        url = segment.to_data_url(mask)
        self.assertTrue(url.startswith("data:image/png;base64,"))
        back = segment.from_data_url(url, (64, 48))
        self.assertEqual(back.getbbox(), (10, 10, 31, 21))
        self.assertEqual(segment.from_data_url(url, (128, 96)).size, (128, 96))   # another size: made to fit
        for wrong in (None, "", "data:image/jpeg;base64,AAAA", "data:image/png;base64,???", "data:image/png;base64,AAAA",
                      segment.to_data_url(Image.new("L", (8, 8), 0))):       # an empty mask is none
            self.assertIsNone(segment.from_data_url(wrong, (64, 48)))

    def test_the_detectors_say_what_they_can_find(self):
        paths = ["/m/face_yolov8n.pt", "/m/hand_yolov8s.pt", "/m/person_yolov8m-seg.pt", "/m/ntd11_anime.pt", "/m/.cache/face_yolov8m.pt.metadata"]
        self.assertEqual(segment.finds(paths), ["face", "hand", "body"])
        self.assertEqual(segment.finds(paths[:1]), ["face"])
        self.assertEqual(segment.detectors_for(paths, "body"), ["/m/person_yolov8m-seg.pt"])

        def finder(image, path, confidence):
            return [(0.9, square(image.size, (5, 5, 10, 10))), (0.5, square(image.size, (40, 30, 50, 40)))]

        mask, count = segment.found_mask(Image.new("RGB", (64, 48)), ["/m/face.pt"], finder, grow=2)
        self.assertEqual((count, mask.getbbox()), (2, (3, 3, 53, 43)))


class MaskRouteTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))
        self.picture = self.works.library.add(Image.new("RGB", (256, 320), (60, 110, 200)), {"prompt": "a cat", "seed": 5}, "sheet")
        self.works.library.mark(self.picture["id"], {"picked": True})

    def test_a_click_needs_a_model_and_a_point_on_the_picture(self):
        ask = self.works.answer_mask
        self.assertEqual(ask({"id": "nope", "points": [{"x": 1, "y": 1}]})[0], 404)
        self.assertEqual(ask({"id": self.picture["id"], "points": []})[0], 400)
        self.assertEqual(ask({"id": self.picture["id"], "points": [{"x": 999, "y": 1}, {"x": "1", "y": 2}]})[0], 400)
        self.assertEqual(ask({"id": self.picture["id"], "points": [{"x": 5, "y": 5, "on": False}]})[0], 400)
        status, said = ask({"id": self.picture["id"], "points": [{"x": 5, "y": 5}]})
        self.assertEqual(status, 404)
        self.assertIn("SAM", said["error"])

    def test_a_click_is_given_to_sam_with_the_newest_version(self):
        seen = {}

        class Segmenter(object):
            name, folder = "sam2.1-hiera-small", "x"

            def mask(self, image, key, points):
                seen.update(size=image.size, key=key, points=points)
                return square(image.size, (20, 20, 60, 60)), 0.97

        with mock.patch.object(Works, "_segmenter", lambda works: Segmenter()):
            status, made = self.works.answer_mask({"id": self.picture["id"], "points": [{"x": 40, "y": 40}, {"x": 10, "y": 10, "on": False}]})
        self.assertEqual(status, 200)
        self.assertEqual((made["score"], made["model"]), (0.97, "sam2.1-hiera-small"))
        self.assertEqual(seen["points"], [(40.0, 40.0, True), (10.0, 10.0, False)])
        self.assertEqual(seen["key"], self.picture["id"])
        self.assertEqual(segment.from_data_url(made["mask"], (256, 320)).getbbox(), (20, 20, 61, 61))

    def test_the_detectors_make_a_mask_of_every_face(self):
        def finder(image, path, confidence):
            return [(0.8, square(image.size, (100, 100, 140, 150)))] if "face" in path else []

        with mock.patch.object(FakeHost, "detectors", lambda host: ["/m/face_yolov8n.pt"]), \
                mock.patch.object(detail, "available", lambda: True), mock.patch.object(detail, "find", finder):
            self.assertEqual(self.works.answer_options()[1]["repaint"]["mask"], {"sam": "", "finds": ["face"], "cutout": ""})
            status, made = self.works.answer_mask({"id": self.picture["id"], "find": "face"})
            self.assertEqual((status, made["found"], made["model"]), (200, 1, "face_yolov8n.pt"))
            self.assertEqual(self.works.answer_mask({"id": self.picture["id"], "find": "hand"})[0], 400)

    def test_each_hand_and_face_is_told_by_itself(self):
        """[FIX-065] A spot on a part of a hand was mended as it was, though the whole hand comes out right more often."""
        def finder(image, path, confidence):
            if "face" in path:
                return [(0.9, square(image.size, (100, 20, 140, 60)))]
            return [(0.8, square(image.size, (10, 100, 69, 219))), (0.7, square(image.size, (150, 200, 180, 230)))]

        with mock.patch.object(FakeHost, "detectors", lambda host: ["/m/hand_a.pt", "/m/hand_b.pt", "/m/face_a.pt"]), \
                mock.patch.object(detail, "available", lambda: True), mock.patch.object(detail, "find", finder):
            status, made = self.works.answer_places({"id": self.picture["id"]})
            self.assertEqual((status, [(one["what"], one["box"]) for one in made["places"]]),
                             (200, [("hand", [10, 100, 70, 220]), ("hand", [150, 200, 181, 231]), ("face", [100, 20, 141, 61])]))
            # [FIX-081] A finger drawn longer than before was cut at the edge of the box: room to spare, inside the picture.
            painted = [canvas.spot_with_colours((256, 320), [one["stroke"]], []).getbbox() for one in made["places"]]
            for one, other in zip(painted, [(0, 76, 94, 244), (144, 194, 187, 237), (100, 20, 141, 61)]):
                self.assertTrue(all(abs(a - b) <= 2 for a, b in zip(one, other)), (one, other))
            other = Image.new("RGB", (300, 300))
            self.assertEqual(len(self.works.answer_places({}, other)[1]["places"]), 3)
        self.assertEqual(self.works.answer_places({"id": self.picture["id"]}), (200, {"places": []}))   # no detector
        self.assertEqual(self.works.answer_places({"id": "nope"})[0], 404)

    def test_the_whole_of_a_thing_is_one_stroke_that_covers_it(self):
        """[FIX-065]"""
        for box in ((10, 100, 70, 220), (20, 30, 220, 110), (40, 40, 90, 90)):
            stroke = segment.whole_stroke(box)
            mask = canvas.spot_with_colours((256, 320), [stroke], [])
            left, top, right, bottom = mask.getbbox()
            self.assertTrue(all(abs(one - other) <= 2 for one, other in zip((left, top, right, bottom), box)), (box, mask.getbbox()))
            area = (box[2] - box[0]) * (box[3] - box[1])
            self.assertGreater(sum(mask.histogram()[128:]) / area, 0.95, box)

    def test_the_stroke_over_a_whole_thing_leaves_no_hole_in_it(self):
        """[FIX-087] Four specks beside the middle of a hand were never painted: a scrap of the old one stayed in every variant."""
        for wide in range(24, 260, 7):
            for high in (24, 61, 97, 130, 182, 233, 307):
                box = (20, 15, 20 + wide, 15 + high)
                mask = canvas.spot_with_colours((300, 340), [segment.whole_stroke(box)], []).convert("L").point(lambda value: 255 if value > 127 else 0)
                round_about = mask.copy()
                ImageDraw.floodfill(round_about, (0, 0), 255)   # what is left black is shut in by the paint
                self.assertEqual(round_about.getextrema()[0], 255, box)

    def test_the_figure_and_the_background_and_a_cut_out(self):
        def figure_mask(host, image, model):
            return square(image.size, (60, 40, 200, 300)) if model == "birefnet.safetensors" else None

        with mock.patch.object(FakeHost, "background_models", lambda host: ["birefnet_lite.safetensors", "birefnet.safetensors"]),                 mock.patch.object(FakeHost, "figure_mask", figure_mask), mock.patch.object(detail, "available", lambda: False):
            options = self.works.answer_options()[1]["repaint"]["mask"]
            self.assertEqual((options["finds"], options["cutout"]), (["figure", "background"], "birefnet.safetensors"))   # the lite one last
            status, made = self.works.answer_mask({"id": self.picture["id"], "find": "figure"})
            self.assertEqual((status, made["found"], made["model"]), (200, 1, "birefnet.safetensors"))
            self.assertEqual(segment.from_data_url(made["mask"], (256, 320)).getbbox(), (60, 40, 201, 301))
            background = segment.from_data_url(self.works.answer_mask({"id": self.picture["id"], "find": "background"})[1]["mask"], (256, 320))
            self.assertEqual((background.getpixel((10, 10)), background.getpixel((100, 100))), (255, 0))
            status, data, kind = self.works.answer_cutout({"id": self.picture["id"]})
        self.assertEqual((status, kind), (200, "image/png"))
        cut = Image.open(io.BytesIO(data))
        self.assertEqual((cut.mode, cut.size, cut.getpixel((10, 10))[3], cut.getpixel((100, 100))[3]), ("RGBA", (256, 320), 0, 255))
        status, said = self.works.answer_cutout({"id": self.picture["id"]})   # no model now
        self.assertEqual(status, 404)
        self.assertIn("BiRefNet", said["error"])
        self.assertEqual(self.works.answer_mask({"id": self.picture["id"], "find": "figure"})[0], 400)

    def test_a_long_area_is_worked_on_as_a_rectangle(self):
        import numpy as np
        from nyxdiffusion.tools.anatomy import passes

        image = np.zeros((1152, 896, 3), np.uint8)
        tall = np.zeros((1152, 896), bool)
        tall[:, :300] = True                            # the picture's full height: no square inside it holds that
        piece, mask, box = passes.crop(image, tall, 1024, 48)
        self.assertEqual((box, piece.shape[:2], mask.shape), ((0, 0, 348, 1152), (1024, 312), (1024, 312)))
        small = np.zeros((1152, 896), bool)
        small[500:600, 400:500] = True                  # a square, as before
        piece, mask, box = passes.crop(image, small, 1024, 48)
        self.assertEqual((box[2], box[3], piece.shape[:2]), (box[2], box[2], (1024, 1024)))
        image[:] = 10
        back = passes.paste(image, np.full((1024, 312, 3), 200, np.uint8), tall, (0, 0, 348, 1152), 1.0)
        self.assertEqual((back[600, 100, 0], back[600, 600, 0]), (200, 10))

    def test_repaint_takes_a_mask_alone_and_changes_only_it(self):
        mask = segment.to_data_url(square((256, 320), (20, 20, 60, 60)))
        status, said = self.works.answer_repaint({"id": self.picture["id"], "prompt": "a red ball", "strength": 1, "count": 1, "seed": 2,
                                                  "mask": mask})
        self.assertEqual(status, 200, said)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        made = self.works.library.open(self.works.answer_jobs()[1]["jobs"][-1]["pictures"][0])
        self.assertNotEqual(made.getpixel((40, 40)), (60, 110, 200))
        self.assertEqual(made.getpixel((200, 300)), (60, 110, 200))
        self.assertEqual(self.works.answer_repaint({"id": self.picture["id"], "prompt": "x", "mask": "data:image/png;base64,AAAA"})[0], 400)


class FaceFromPictureTest(unittest.TestCase):
    """A face put on from a reference card, in Repaint (body["face"])."""

    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))
        self.picture = self.works.library.add(Image.new("RGB", (256, 320), (60, 110, 200)),
                                              {"prompt": "1girl, solo, black hair, blue eyes, masterpiece", "seed": 5}, "sheet")
        self.card = self.works.references.add(Image.new("RGB", (200, 240), (220, 90, 40)), "donor")
        self.mask = segment.to_data_url(square((256, 320), (60, 40, 180, 160)))

    def test_the_words_keep_who_is_there_and_drop_the_old_face(self):
        from nyxdiffusion.web import face_words

        self.assertEqual(face_words("1girl, solo, black hair, blue eyes, best quality"), "1girl, best quality, face, portrait")
        self.assertEqual(face_words("no humans, scenery"), "face, portrait")

    def test_the_faces_of_a_picture_are_told_as_squares_the_largest_first(self):
        image = Image.new("RGB", (400, 300))

        def finder(picture, path, confidence):
            # The second detector finds the large face again, a little off.
            return [(0.9, square(picture.size, (10, 10, 40, 40))), (0.4, square(picture.size, (200, 100, 260, 180)))][0 if path == "a.pt" else 1:]

        found = segment.face_boxes(image, ["a.pt", "b.pt"], finder, margin=0.25)
        self.assertEqual(len(found), 2)
        self.assertEqual(segment.boxed(image, found[0]).size, (121, 121))       # 81 tall, a quarter of it on each side
        self.assertLess(found[1][0], 0.05)
        # At the edge the square is moved in, never cut or empty.
        edge = segment.face_boxes(image, ["a.pt"], lambda *_: [(0.9, square(image.size, (360, 0, 400, 60)))])[0]
        self.assertEqual((edge[1], edge[2]), (0.0, 1.0))
        self.assertEqual(segment.face_boxes(image, ["a.pt"], lambda *_: []), [])

    def test_a_part_of_a_picture_given_by_hand_is_read_or_left(self):
        self.assertEqual(segment.clean_box([0, 0, 1, 1]), [0.0, 0.0, 1.0, 1.0])
        self.assertEqual(segment.clean_box([-1, 0.25, 0.5, 9]), [0.0, 0.25, 0.5, 1.0])
        for wrong in (None, "0", [0, 0, 1], [0, 0, 1, "1"], [0, 0, 1, True], [0, 0, 1, float("nan")], [0.5, 0, 0.5, 1], [0.6, 0, 0.4, 1]):
            self.assertIsNone(segment.clean_box(wrong), wrong)

    def test_no_face_or_several_is_said_and_never_the_whole_picture_taken(self):
        """[FIX-030] Another face used the whole picture in silence when it found no face on it."""
        found = []

        def finder(picture, path, confidence):
            return [(0.9, square(picture.size, box)) for box in found]

        seen = []
        with mock.patch.object(FakeHost, "faces", lambda host: True), \
                mock.patch.object(FakeHost, "repaint", lambda host, image, mask, params, how: seen.append(how["looks"][0]["image"].size) or (image, "")), \
                mock.patch.object(FakeHost, "detectors", lambda host: ["face_yolov8m.pt"]), \
                mock.patch.object(detail, "available", lambda: True), mock.patch.object(detail, "find", finder):
            body = {"id": self.picture["id"], "prompt": "", "face": self.card["id"], "mask": self.mask, "count": 1, "strength": 0.8}

            def run(**more):
                self.assertEqual(self.works.answer_repaint(dict(body, **more))[0], 200)
                self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
                return self.works.answer_jobs()[1]["jobs"][-1]

            self.assertIn("No face was found on “donor”", run()["error"])
            found[:] = [(20, 20, 60, 60), (120, 120, 180, 180)]
            self.assertIn("There are 2 faces on “donor”", run()["error"])
            self.assertEqual(seen, [])
            # One of them chosen, the whole picture by the user's own word, and the only one there is.
            boxes = self.works.answer_reference_faces({"ref": self.card["id"]})[1]
            self.assertEqual((len(boxes["faces"]), boxes["detector"]), (2, True))
            self.assertFalse(run(face_box=boxes["faces"][1]).get("error"))
            self.assertFalse(run(face_box=[0, 0, 1, 1]).get("error"))
            del found[1]
            self.assertFalse(run().get("error"))
            self.assertEqual(seen[1], (200, 240))
            self.assertTrue(all(size[0] == size[1] < 80 for size in (seen[0], seen[2])), seen)
        self.assertEqual(self.works.answer_reference_faces({"ref": "gone"})[0], 404)

    def test_a_host_that_cannot_says_so(self):
        body = {"id": self.picture["id"], "prompt": "", "face": self.card["id"], "mask": self.mask, "count": 1}
        self.assertEqual(self.works.answer_repaint(body)[0], 400)
        self.assertFalse(self.works.answer_options()[1]["repaint"]["face"]["can"])

    def test_the_face_goes_to_the_host_with_the_spot(self):
        seen = []

        def repaint(host, image, mask, params, how):
            seen.append(how)
            return image, ""

        with mock.patch.object(FakeHost, "faces", lambda host: True), mock.patch.object(FakeHost, "repaint", repaint):
            body = {"id": self.picture["id"], "prompt": "", "face": self.card["id"], "mask": self.mask, "count": 1, "strength": 0.8}
            # No detector here: said, and the whole card only when it is asked for.
            self.works.answer_repaint(body)
            self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
            self.assertIn("no face detector", self.works.answer_jobs()[1]["jobs"][-1]["error"])
            self.assertEqual(seen, [])
            body["face_box"] = [0, 0, 1, 1]
            status, said = self.works.answer_repaint(body)
            self.assertEqual(status, 200, said)
            self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
            self.assertEqual(self.works.answer_repaint(dict(body, face="gone"))[0], 404)
            self.assertEqual(self.works.answer_repaint(dict(body, take=True))[0], 400)
        self.assertEqual(seen[0]["prompt"], "1girl, masterpiece, face, portrait")
        self.assertEqual(seen[0]["looks"][0]["weight"], 1.0)
        self.assertEqual(seen[0]["looks"][0]["image"].size, (200, 240))
        made = self.works.library.get(self.works.answer_jobs()[1]["jobs"][-1]["pictures"][0])
        self.assertEqual(made["params"]["repaint"]["face"], self.card["id"])
        self.assertNotIn("looks", made["params"]["repaint"])


if __name__ == "__main__":
    unittest.main()
