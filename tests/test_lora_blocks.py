import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nyxdiffusion import lora_blocks  # noqa: E402
from nyxdiffusion.axes import with_lora_weight  # noqa: E402


class BlockWeightsTest(unittest.TestCase):
    def test_presets_give_every_block_its_weight(self):
        style = lora_blocks.factors("style", "sdxl")
        self.assertEqual(len(style), 20)
        self.assertEqual((style["BASE"], style["IN04"], style["M00"], style["OUT02"]), (1.0, 0.0, 0.0, 1.0))
        nostyle = lora_blocks.factors("NoStyle", "sd15")
        self.assertEqual((nostyle["BASE"], nostyle["IN11"], nostyle["M00"], nostyle["OUT00"]), (1.0, 1.0, 1.0, 0.0))
        self.assertEqual(set(lora_blocks.factors("NONE", "sd15").values()), {0.0})

    def test_a_short_list_is_read_in_the_order_of_sd_webui_lora_block_weight(self):
        # SD 1.5, 17: BASE, IN01 IN02 IN04 IN05 IN07 IN08, M00, OUT03 … OUT11.
        found = lora_blocks.factors("1,0.1,0.2,0.4,0.5,0.7,0.8,0.9,1,1,1,1,1,1,1,1,0.3", "sd15")
        self.assertEqual((found["IN01"], found["IN04"], found["M00"], found["OUT11"]), (0.1, 0.4, 0.9, 0.3))
        # A block the list leaves out takes the weight of the one before it on its side.
        self.assertEqual((found["IN00"], found["IN03"], found["IN11"], found["OUT00"]), (0.1, 0.2, 0.8, 1.0))
        # SDXL, 12: BASE, IN04 IN05 IN07 IN08, M00, OUT00 … OUT05.
        sdxl = lora_blocks.factors("0,1,1,0.5,0.5,0,1,1,1,0,0,0", "sdxl")
        self.assertEqual((sdxl["BASE"], sdxl["IN00"], sdxl["IN08"], sdxl["OUT05"], sdxl["OUT08"]), (0.0, 1.0, 0.5, 0.0, 0.0))

    def test_what_cannot_be_read_is_refused_with_its_reason(self):
        with self.assertRaisesRegex(ValueError, "for SDXL LoRAs, not SD 1.5"):
            lora_blocks.factors(",".join(["1"] * 12), "sd15")
        with self.assertRaisesRegex(ValueError, "12, 17, 20 or 26"):
            lora_blocks.clean("1,0,1")
        with self.assertRaisesRegex(ValueError, "not a number"):
            lora_blocks.clean(",".join(["x"] * 12))
        with self.assertRaisesRegex(ValueError, "from -2 to 2"):
            lora_blocks.clean(",".join(["5"] * 12))
        self.assertEqual(lora_blocks.problem("a, <lora:x:1:lbw=nothing>"), "LoRA block weights must be a preset (ALL, INALL, NONE, NOSTYLE, OUTALL, STYLE) or 12, 17, 20 or 26 numbers. 'nothing' is invalid.")
        self.assertEqual(lora_blocks.problem("a, <lora:x:1:lbw=STYLE>, <lora:y:0.5>"), "")

    def test_the_tags_of_the_words(self):
        self.assertEqual(lora_blocks.of_prompt("a, <lora:Foo:0.8:lbw=style>, <lora:bar:1>, <lora:baz:1:lbw= 1, 0,0,0,0,0,0,0,0,0,0,0>"),
                         {"foo": "STYLE", "baz": "1,0,0,0,0,0,0,0,0,0,0,0"})

    def test_a_tag_gets_its_blocks_and_keeps_its_weight(self):
        self.assertEqual(lora_blocks.with_blocks("a, <lora:Foo:0.8>, b", "Foo", "nostyle"), "a, <lora:Foo:0.8:lbw=NOSTYLE>, b")
        self.assertEqual(lora_blocks.with_blocks("a, <lora:Foo:0.8:lbw=STYLE>", "Foo", ""), "a, <lora:Foo:0.8>")
        self.assertEqual(lora_blocks.with_blocks("a", "Foo", "STYLE"), "a, <lora:Foo:1:lbw=STYLE>")
        # A weight changed on an axis keeps the blocks.
        self.assertEqual(with_lora_weight("a, <lora:Foo:0.5:lbw=STYLE>", "Foo", 0.8), "a, <lora:Foo:0.8:lbw=STYLE>")


if __name__ == "__main__":
    unittest.main()
