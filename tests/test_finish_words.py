"""Hires fix in the words of a file: what the A1111 family reads, and what is read back here."""
import io
import json
import sys
import unittest
from pathlib import Path

from PIL import Image, PngImagePlugin

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nyxdiffusion import file_read
from nyxdiffusion.library import describe

MADE = {"prompt": "a cafe", "steps": 22, "cfg": 4.5, "seed": 7, "width": 832, "height": 1216,
        "finish": {"scale": 1.5, "denoise": 0.35, "upscaler": "up/4x-UltraSharpV2.safetensors", "hires_steps": 0, "enlarge_only": False}}


def read(params, size):
    """The settings read out of a file with the words of these params."""
    info = PngImagePlugin.PngInfo()
    info.add_text("parameters", describe(params, size))
    mine = file_read.chunk_of(params)
    if mine:
        info.add_text(file_read.CHUNK, mine)
    data = io.BytesIO()
    Image.new("RGB", (16, 16)).save(data, "PNG", pnginfo=info)
    return file_read.read(data.getvalue())


class FinishWordsTest(unittest.TestCase):
    def made(self, **finish):
        return dict(MADE, finish=dict(MADE["finish"], **finish))

    def test_hires_fix_is_told_as_the_a1111_family_tells_it(self):
        """[LIB-053]"""
        line = describe(MADE, (1248, 1824)).split("\n")[-1]
        self.assertIn("Size: 832x1216", line)
        # 22 steps at 0.35 are 8 run.
        self.assertIn("Denoising strength: 0.35, Hires upscale: 1.5, Hires steps: 8, Hires upscaler: 4x-UltraSharpV2", line)
        self.assertIn("Hires upscale: 2, Hires steps: 12, Hires upscaler: Lanczos", describe(self.made(scale=2.0, hires_steps=12, upscaler=""), (9, 9)))
        self.assertIn('Hires upscaler: "one, two"', describe(self.made(upscaler="one, two.pth"), (9, 9)))

    def test_an_enlarged_picture_had_no_second_pass(self):
        """[LIB-053]"""
        line = describe(self.made(enlarge_only=True), (1248, 1824))
        self.assertIn("Size: 832x1216", line)
        self.assertIn("Postprocess upscale by: 1.5, Postprocess upscaler: 4x-UltraSharpV2", line)
        self.assertNotIn("Hires", line)
        self.assertNotIn("Denoising", line)

    def test_what_is_read_back_is_what_was_chosen(self):
        """[LIB-053]"""
        for steps in (0, 12):
            settings = read(self.made(hires_steps=steps), (1248, 1824))["settings"]
            self.assertEqual((settings["width"], settings["height"]), (832, 1216))
            self.assertEqual(settings["hires"], {"scale": 1.5, "denoise": 0.35, "upscaler": "4x-UltraSharpV2", "steps": steps})

    def test_a_picture_without_it_and_an_older_file_are_read_as_before(self):
        """[LIB-053]"""
        plain = dict((key, value) for key, value in MADE.items() if key != "finish")
        self.assertIn("Size: 640x640", describe(plain, (640, 640)))
        self.assertIsNone(file_read.chunk_of(plain))
        self.assertNotIn("hires_steps", json.loads(file_read.chunk_of(dict(plain, own={"prompt": "a cafe", "negative": ""}))))
        older = read(dict(plain, own={"prompt": "a cafe", "negative": ""}), (1248, 1824))
        self.assertEqual((older["settings"]["width"], older["settings"]["height"]), (1248, 1824))
        self.assertNotIn("hires", older["settings"])


if __name__ == "__main__":
    unittest.main()
