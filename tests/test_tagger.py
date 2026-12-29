"""Booru tags off a picture (nyxdiffusion/tagger.py and the core's /tags)."""
import io
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import tagger  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

ON_DISK = r"D:\SD\Models\Taggers"


class TaggerTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def test_a_tagger_is_found_beside_the_model_folders_or_in_the_data_folder(self):
        models = os.path.join(self.root, "Models")
        os.makedirs(os.path.join(models, "Lora"))
        folders = tagger.folders_of({"loras": [os.path.join(models, "Lora")], "checkpoints": []}, os.path.join(self.root, "data"))
        self.assertEqual(folders, [os.path.join(os.path.realpath(models), "Taggers"), os.path.join(self.root, "data", "taggers")])
        self.assertIsNone(tagger.find(folders))
        half = os.path.join(folders[0], "a-half")
        os.makedirs(half)
        open(os.path.join(half, "model.onnx"), "wb").close()               # no tags beside it: not a tagger
        self.assertIsNone(tagger.find(folders))
        whole = os.path.join(folders[1], "wd-test")
        os.makedirs(whole)
        for name in ("model.onnx", "selected_tags.csv"):
            open(os.path.join(whole, name), "wb").close()
        self.assertEqual(tagger.find(folders), whole)

    def test_the_tags_kept_and_how_they_are_written(self):
        names = [("general", 9), ("explicit", 9), ("1girl", 0), ("long_hair", 0), ("^_^", 0), ("smile_(expression)", 0),
                 ("faint_tag", 0), ("some_character", 4), ("weak_character", 4)]
        scores = [0.8, 0.1, 0.99, 0.6, 0.5, 0.4, 0.2, 0.9, 0.5]
        made = tagger.chosen(scores, names)
        self.assertEqual(made["rating"], "general")
        self.assertEqual(made["characters"], [["some_character", 0.9]])
        self.assertEqual([name for name, _ in made["general"]], ["1girl", "long_hair", "^_^", "smile_(expression)"])
        self.assertEqual(made["words"], "some character, 1girl, long hair, ^_^, smile \\(expression\\)")
        self.assertEqual(tagger.chosen(scores, names, general=0.55)["words"], "some character, 1girl, long hair")

    def test_a_backslash_of_a_tag_is_escaped(self):
        """[GEN-120] A single backslash is dropped as the words are read: the tag said something else."""
        self.assertEqual([tagger.spoken(name) for name in ("\\m/", "\\||/", "smile_(a)")], ["\\\\m/", "\\\\||/", "smile \\(a\\)"])

    def test_a_picture_is_made_square_on_white_in_bgr(self):
        picture = Image.new("RGBA", (40, 20), (255, 0, 0, 255))
        made = tagger.prepared(picture, 16)
        self.assertEqual(made.shape, (1, 16, 16, 3))
        self.assertEqual(list(made[0, 8, 8]), [0.0, 0.0, 255.0])            # red, as BGR
        self.assertEqual(list(made[0, 0, 8]), [255.0, 255.0, 255.0])        # the white above it

    def test_the_route_says_when_no_tagger_is_there_and_reads_a_picture(self):
        works = Works(FakeHost(), os.path.join(self.root, "data"))
        buffer = io.BytesIO()
        Image.new("RGB", (32, 32), (10, 200, 10)).save(buffer, "PNG")
        status, body = works.answer_tags(buffer.getvalue(), {})
        self.assertEqual(status, 404)
        self.assertIn("Taggers", body["error"])
        self.assertEqual(works.answer_options()[1]["tagger"], "")

        class Stand(object):
            name = "stand-in"

            def tags(self, image, general, character):
                return {"words": "1girl", "size": image.size, "general": general, "character": character}

        works._tagger = lambda: Stand()
        status, body = works.answer_tags(buffer.getvalue(), {"general": "0.5"})
        self.assertEqual((status, body["size"], body["general"], body["character"]), (200, (32, 32), 0.5, tagger.CHARACTER))
        self.assertEqual(works.answer_tags(b"not a picture", {})[0], 400)
        self.assertEqual(works.answer_tags(b"", {})[0], 400)

    @unittest.skipUnless(os.path.isdir(ON_DISK) and tagger.find([ON_DISK]), "no tagger on this machine")
    def test_the_tagger_on_disk_reads_a_picture(self):
        try:
            import onnxruntime  # noqa: F401
        except ImportError:
            self.skipTest("no onnxruntime")
        picture = Image.new("RGB", (300, 400), (255, 255, 255))
        made = tagger.Tagger(tagger.find([ON_DISK])).tags(picture)
        self.assertIn(made["rating"], ("general", "sensitive", "questionable", "explicit"))
        self.assertIsInstance(made["words"], str)


if __name__ == "__main__":
    unittest.main()
