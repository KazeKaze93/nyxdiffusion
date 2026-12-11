"""Words as tags or as sentences (nyxdiffusion/words.py), the places that take them apart at
commas, and the captioner beside the tagger (nyxdiffusion/captioner.py)."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import captioner, region_check, regions, words  # noqa: E402
from nyxdiffusion.cards import Cards  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

SENTENCES = "A woman in a red coat walks through the rain, holding an umbrella. The street is lit by neon signs."


class WordsTest(unittest.TestCase):
    def test_tags_and_sentences_are_told_apart(self):
        for text in ("1girl, red coat, rain, holding umbrella", "(red coat:1.2), <lora:x:1>, smile", "masterpiece, best quality", ""):
            self.assertFalse(words.is_sentences(text), text)
        for text in (SENTENCES, "masterpiece, a cat sitting on a windowsill at night", "a cat. a dog", "photo of a man."):
            self.assertTrue(words.is_sentences(text), text)

    def test_words_are_joined_after_a_sentence_with_a_space(self):
        self.assertEqual(words.join(["A woman walks.", "red coat", "", " rain, ", "It rains!", "x"]),
                         "A woman walks. red coat, rain, It rains! x")
        self.assertEqual(words.join(["1girl,", "smile"]), "1girl, smile")
        self.assertEqual(regions.words_for({"prompts": ["a red hat"]}, 0, "A woman stands.", "")[0], "A woman stands. a red hat")


class ComposeTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        path = os.path.join(self.root, "styles_test.csv")
        with open(path, "w", encoding="utf-8-sig", newline="") as handle:
            handle.write('"name","prompt","negative_prompt"\r\n"Look_Rain","rain, wet street","blurry, rain"\r\n')
        self.cards = Cards(lambda: [path])
        self.pick = [{"source": "styles_test.csv", "name": "Look_Rain"}]

    def test_tags_are_said_once_and_a_shared_negative_tag_is_left_out(self):
        made = self.cards.compose("1girl, rain", "lowres", self.pick)
        self.assertEqual(made["prompt"], "1girl, rain, wet street")
        self.assertEqual(made["negative"], "lowres, blurry")
        self.assertEqual(made["dropped"], ["rain"])

    def test_sentences_are_left_as_they_are(self):
        text = "A cat sits by the window, and a cat sits by the door, slowly, slowly."
        made = self.cards.compose(text, "", self.pick)
        self.assertEqual(made["prompt"], text + " rain, wet street")
        self.assertEqual(made["negative"], "blurry, rain")
        self.assertEqual(made["dropped"], [])


class RegionWordsTest(unittest.TestCase):
    def test_the_tags_named_inside_a_sentence(self):
        known = {"red hair", "hair", "green eyes", "maid", "smile"}
        found = region_check.words_of("A maid with long red hair and green eyes gives a warm smile to the camera.", known)
        self.assertEqual(found, {"maid", "red hair", "green eyes", "smile"})
        # Tags as tags: a piece the tagger does not know is not looked into.
        self.assertEqual(region_check.words_of("red hair maid, smile", known), {"smile"})


class CaptionerTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def model(self, where, name, kind, weights=True):
        folder = os.path.join(where, name)
        os.makedirs(folder)
        with open(os.path.join(folder, "config.json"), "w", encoding="utf-8") as handle:
            json.dump({"model_type": kind}, handle)
        if weights:
            open(os.path.join(folder, "model.safetensors"), "wb").close()
        return folder

    def test_captioners_are_found_beside_the_model_folders_florence_first(self):
        models = os.path.join(self.root, "Models")
        os.makedirs(os.path.join(models, "Lora"))
        folders = captioner.folders_of({"loras": [os.path.join(models, "Lora")]}, os.path.join(self.root, "data"))
        self.assertEqual(folders, [os.path.join(os.path.realpath(models), "Captioners"), os.path.join(self.root, "data", "captioners")])
        self.assertEqual(captioner.find(folders), [])
        qwen = self.model(folders[0], "A-Qwen", "qwen3_vl")
        self.model(folders[0], "No-Weights", "florence2", weights=False)
        self.model(folders[0], "Other", "blip")                     # a family not taken
        joy = self.model(folders[0], "B-JoyCaption", "llava")
        florence = self.model(folders[1], "Z-Florence", "florence2")
        self.assertEqual(captioner.find(folders), [florence, qwen, joy])

    def test_joycaption_is_asked_in_its_own_words(self):
        joy = captioner.chat_messages("llava", "picture")
        self.assertEqual(joy, [{"role": "system", "content": captioner.JOY_SYSTEM}, {"role": "user", "content": captioner.JOY_ASK}])
        qwen = captioner.chat_messages("qwen3_vl", "picture")
        self.assertEqual([one["role"] for one in qwen], ["user"])
        self.assertEqual(qwen[0]["content"][1]["text"], captioner.ASK)

    def test_a_model_larger_than_the_card_runs_on_the_cpu(self):
        import torch

        own = captioner.Captioner(self.model(os.path.join(self.root, "c"), "Joy", "llava"))
        card = mock.Mock(total_memory=16 * 2 ** 30)
        with mock.patch.object(torch.cuda, "is_available", return_value=True), \
                mock.patch.object(torch.cuda, "get_device_properties", return_value=card):
            with mock.patch.object(captioner.Captioner, "_size", return_value=17 * 2 ** 30):
                self.assertEqual(own._device(), "cpu")
            with mock.patch.object(captioner.Captioner, "_size", return_value=5 * 2 ** 30):
                self.assertEqual(own._device(), "cuda")
            own.busy = lambda: True
            self.assertEqual(own._device(), "cpu")

    def test_a_caption_is_one_paragraph(self):
        self.assertEqual(captioner.cleaned('  "A cat\n\non a  mat."  '), "A cat on a mat.")

    def test_the_route_says_when_no_captioner_is_there(self):
        works = Works(FakeHost(), os.path.join(self.root, "data"))
        buffer = io.BytesIO()
        Image.new("RGB", (8, 8)).save(buffer, "PNG")
        status, body = works.answer_describe(buffer.getvalue(), {})
        self.assertEqual(status, 404)
        self.assertIn("Captioners", body["error"])
        self.assertEqual(works.answer_options()[1]["captioners"], [])

    def test_the_route_reads_a_picture_with_the_captioner_asked_for(self):
        works = Works(FakeHost(), os.path.join(self.root, "data"))
        self.model(os.path.join(self.root, "data", "captioners"), "Florence", "florence2")
        self.model(os.path.join(self.root, "data", "captioners"), "Qwen", "qwen2_5_vl")
        seen = []
        fake = lambda own, image: seen.append((own.name, image.size)) or {"text": "x", "captioner": own.name}  # noqa: E731
        patcher = mock.patch.object(captioner.Captioner, "describe", fake)
        patcher.start()
        self.addCleanup(patcher.stop)
        buffer = io.BytesIO()
        Image.new("RGB", (8, 6)).save(buffer, "PNG")
        self.assertEqual(works.answer_describe(buffer.getvalue(), {"captioner": "Qwen"})[0], 200)
        self.assertEqual(works.answer_describe(buffer.getvalue(), {})[0], 200)
        self.assertEqual(seen, [("Qwen", (8, 6)), ("Florence", (8, 6))])
        self.assertEqual(works.answer_describe(b"not a picture", {})[0], 400)
        self.assertEqual(works.answer_options()[1]["captioners"], ["Florence", "Qwen"])


if __name__ == "__main__":
    unittest.main()
