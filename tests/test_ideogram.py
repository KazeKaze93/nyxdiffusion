"""Ideogram 4: told by its header, its second model found and asked in the negative's place, its guidance
lowered at the end, and a JSON caption left as it is written."""
import contextlib
import os
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, ideogram, model_index, prompt_syntax  # noqa: E402

try:
    import torch
except ImportError:  # pragma: no cover
    torch = None

MODEL = {"embed_image_indicator.weight": [2, 4608], "final_layer.linear.weight": [128, 4608], "llm_cond_proj.weight": [4608, 53248],
         "input_proj.weight": [4608, 128], "layers.0.attention.qkv.weight": [13824, 4608], "layers.0.attention.o.weight": [4608, 4608]}


def header(shapes):
    return dict((name, {"dtype": "BF16", "shape": shape}) for name, shape in shapes.items())


class ToldTest(unittest.TestCase):
    def test_told_by_its_header(self):
        """[MODEL-215] Plain and with a prefix; 4.6 has another schedule and one model, so it is one of its own."""
        self.assertEqual(comfy.told_by(header(MODEL)), "ideogram4")
        self.assertEqual(comfy.told_by(header(dict(("model.diffusion_model." + name, shape) for name, shape in MODEL.items()))), "ideogram4")
        self.assertEqual(comfy.told_by(header(dict(MODEL, **{"ref_latent_proj.weight": [4608, 128]}))), "ideogram46")

    def test_the_second_model_is_not_offered(self):
        with mock.patch.object(comfy, "family_of", lambda path: "ideogram4"):
            self.assertEqual(comfy.drawing_family("a/ideogram4_int8.safetensors", "p"), "ideogram4")
            self.assertIsNone(comfy.drawing_family("unconditional/ideogram4_unconditional_int8.safetensors", "p"))
            self.assertEqual(comfy.drawing_family("unconditional/ideogram4_int8.safetensors", "p"), "ideogram4", "the folder does not say")

    def test_the_second_model_packed_the_same_way_comes_first(self):
        files = ["ideogram4_fp8_scaled.safetensors", "ideogram4_unconditional_fp8_scaled.safetensors", "sub\\ideogram4_unconditional_int8_convrot.safetensors",
                 "ideogram-4-uncond-Q4_K_M.gguf"]
        self.assertEqual(ideogram.second_for("ideogram4_int8_convrot.safetensors", files), files[2])
        self.assertEqual(ideogram.second_for("ideogram4_fp8_scaled.safetensors", files), files[1])
        self.assertEqual(ideogram.second_for("ideogram-4-Q8_0.gguf", files), files[3])
        self.assertEqual(ideogram.second_for("mine.safetensors", files[3:]), files[3], "any is better than none")
        self.assertIsNone(ideogram.second_for("ideogram4_fp8_scaled.safetensors", files[:1]))

    def test_its_loras(self):
        """[MODEL-216] By their layers, and by what they say of themselves; Z-Image's are not."""
        for name in ("diffusion_model.layers.0.attention.o.lora_A.weight", "lora_unet_layers_3_attention_o.lora_down.weight", "diffusion_model.layers.0.adaln_modulation.lora_B.weight"):
            self.assertEqual(model_index.base_by_tensors([name]), "Ideogram 4", name)
        for name in ("diffusion_model.layers.0.attention.out.lora_A.weight", "layers.0.adaLN_modulation.1.weight", "layers.0.feed_forward.w1.weight"):
            self.assertNotEqual(model_index.base_by_tensors([name]), "Ideogram 4", name)


class CaptionTest(unittest.TestCase):
    def test_what_is_a_caption(self):
        for text in ('{"high_level_description":"a [fox:0.5]"}', ' \n{"a": {"b": [1, 2]}}\n'):
            self.assertTrue(ideogram.is_caption(text))
        for text in ("", None, "a fox", "{a|b}", '{"a": 1', '[{"a": 1}]', '{"a": 1} and more', '"a"', "{}x"):
            self.assertFalse(ideogram.is_caption(text), text)

    def test_a_caption_is_not_read_as_prompt_syntax(self):
        """[MODEL-214] [a:b:0.5], BREAK and brackets in it are its own; other words are still scheduled."""
        seen = []
        nodes = types.ModuleType("nodes")
        nodes.CLIPTextEncode = lambda: types.SimpleNamespace(encode=lambda clip, text: (seen.append(text) or [["c", {}]],))
        with mock.patch.object(prompt_syntax, "_clip_parts", lambda clip: None), mock.patch.dict(sys.modules, {"nodes": nodes}):
            clip = types.SimpleNamespace()
            caption = '{"high_level_description":"a [fox:wolf:0.5] BREAK (x:1.2)\\nsays \\"hi\\""}'
            prompt_syntax.encode(clip, " " + caption + "\n", 20)
            self.assertEqual(seen, [caption])
            del seen[:]
            prompt_syntax.encode(clip, "a [fox:wolf:0.5]", 20)
            self.assertEqual(seen, ["a fox", "a wolf"])


GOOD = {"high_level_description": "A fox.", "compositional_deconstruction": {"background": "A wood.", "elements": [
    {"type": "text", "desc": "white", "text": "ЛЕС", "bbox": [1, 2, 3, 4]}, {"type": "obj", "desc": "a fox"}, {"type": "other", "desc": "x"}, "junk"]}}


class WritingTest(unittest.TestCase):
    """[MODEL-220] A prompt in plain words is written out by the text encoder; what it cannot write stays as it was."""

    def test_what_is_taken_of_an_answer(self):
        import json

        made = ideogram.read_caption("Here it is:\n```json\n%s\n``` {" % json.dumps(GOOD))
        self.assertEqual(made, '{"high_level_description":"A fox.","compositional_deconstruction":{"background":"A wood.","elements":'
                               '[{"type":"text","text":"ЛЕС","desc":"white"},{"type":"obj","desc":"a fox"}]}}')
        self.assertTrue(ideogram.is_caption(made))
        style = {"art_style": "cartoon", "medium": "", "aesthetics": "warm", "lighting": 3, "photo": "x"}
        self.assertIn('"A fox.","style_description":{"aesthetics":"warm","art_style":"cartoon"},"comp', ideogram.read_caption(json.dumps(dict(GOOD, style_description=style))))
        self.assertEqual(ideogram.read_caption(json.dumps(dict(GOOD, style_description="warm"))), made)
        cut = json.dumps(GOOD)[:60]
        for answer in ("", None, "I cannot help with that.", cut, "[]", '{"a": 1}', json.dumps(dict(GOOD, high_level_description="")),
                       json.dumps(dict(GOOD, compositional_deconstruction={"elements": []})), json.dumps(dict(GOOD, compositional_deconstruction=[1]))):
            self.assertIsNone(ideogram.read_caption(answer), answer)

    def test_a_spot_painted_anew(self):
        """The new thing and its lettering stay, with the box of the spot; the encoder sees the piece and nothing is kept."""
        import json

        many = dict(GOOD, compositional_deconstruction={"background": "A wood.", "elements": [
            {"type": "obj", "desc": "a sign"}, {"type": "obj", "desc": "a dog that is there"}, {"type": "text", "text": "OPEN", "desc": "white"}]})
        made = ideogram.in_spot(ideogram.read_caption(json.dumps(many)), (10, 20, 30, 40))
        self.assertIn('"elements":[{"type":"obj","bbox":[10,20,30,40],"desc":"a sign"},{"type":"text","bbox":[10,20,30,40],"text":"OPEN","desc":"white"}]', made)
        self.assertIsNone(ideogram.in_spot(None, (0, 0, 1000, 1000)))
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._captions, host._spot, asked = {}, ("piece", [1, 2, 3, 4], False), []
        host.family = lambda name: ideogram.NEXT if name == "next" else ideogram.FAMILY
        with mock.patch.object(ideogram, "write_caption", lambda clip, words, spot=None: asked.append((words, spot)) or '{"a":1}'):
            self.assertEqual(host._captioned("m", None, "a (sign:1.2) <lora:arc:0.8>", 20), '{"a":1} <lora:arc:0.8>')
        self.assertEqual(asked, [("a sign", ("piece", [1, 2, 3, 4]))])
        self.assertIsNone(host.caption_of("m", "a (sign:1.2)"))
        with mock.patch.object(ideogram, "write_caption", lambda clip, words, spot=None: asked.append(spot) or '{"a":1}'):
            host._captioned("next", None, "a sign", 20)
            host._spot = ("piece", [0, 0, 1000, 200], True)
            host._captioned("m", None, "a wood", 20)
            self.assertEqual(len(asked), 3, "4, and a spot inside the picture, go by the piece")
            made = json.loads(host._captioned("next", None, "a (misty:1.2) wood", 20))
        self.assertEqual(len(asked), 3, "a whole side on 4.6: the place alone, nothing is asked")
        self.assertEqual(made["compositional_deconstruction"], {"background": "a misty wood", "elements": [{"type": "obj", "desc": "a misty wood"}]})

    def host(self, answers):
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._captions = {}
        self.asked = []
        self.enterContext(mock.patch.object(ideogram, "write_caption", lambda clip, words, family="": self.asked.append(words) or answers.get(words)))
        host.family = lambda name: ideogram.FAMILY
        return host

    def test_weights_are_no_words(self):
        for given, said in (("a (cat:1.2), (a (red:0.8) hat:1.1)", "a cat, a red hat"), ("at (12:30) (sharp)", "at (12:30) (sharp)"), ("in (16:9), (red 2:1.2)", "in (16:9), red 2"), ("a hat, (rain:-1)", "a hat, "), ("a (small) dog", "a (small) dog"), ("", "")):
            self.assertEqual(ideogram.bare(given), said)

    def test_written_once_and_its_tags_kept(self):
        host = self.host({"a fox": '{"a":1}'})
        self.assertEqual(host._captioned("m", None, "a fox <lora:arc:0.8>", 20), '{"a":1} <lora:arc:0.8>')
        self.assertEqual(host._captioned("m", None, "a fox", 20), '{"a":1}')
        self.assertEqual(self.asked, ["a fox"])
        self.assertEqual(host.caption_of("m", "a fox <lora:arc:0.8>"), '{"a":1}')
        self.assertIsNone(host.caption_of("m", "another"))

    def test_what_stays_as_it_is(self):
        host = self.host({})
        for prompt in ("", "<lora:arc:1>", '{"high_level_description":"x"}', "a [fox:wolf:0.5]"):
            self.assertEqual(host._captioned("m", None, prompt, 20), prompt)
        self.assertEqual(self.asked, [])
        self.assertEqual(host._captioned("m", None, "refused", 20), "refused", "no caption: the words themselves")
        self.assertIsNone(host.caption_of("m", "refused"))

    def test_a_negative_prompt_and_weights_are_said_to_be_left_out(self):
        """[MODEL-250] Ideogram 4 is steered away by a second model without words: a negative prompt is not read, and the picture says so."""
        host = self.host({"a cat": '{"a":1}'})
        stop = RuntimeError("far enough")
        host._checkpoint_for, host._models = lambda name: "m", lambda name: ("model", "clip", "vae")
        host.guidance_of, host._mixed = lambda *_: None, lambda model, mix: model
        host._shift, host._prediction = 0.0, ""
        for family, negative, said in ((ideogram.FAMILY, "rain <lora:x:1>", 2), (ideogram.FAMILY, " <lora:x:1>", 1), (ideogram.NEXT, "rain", 1)):
            host.family, host._unread = lambda name, family=family: family, []
            with mock.patch.object(comfy, "sampled_as", lambda model, *_: model), mock.patch.object(ideogram, "Second", lambda _: types.SimpleNamespace(apply=lambda model: model)), \
                    mock.patch.object(host, "_worded", side_effect=stop), self.assertRaises(RuntimeError):
                host._conditioning("m", "a (cat:1.3)", negative)
            self.assertEqual(len(host._unread), said, (family, host._unread))
            self.assertIn("This model does not read weights: (word:1.3) was read as word.", host._unread)
        self.assertEqual(self.asked, ["a cat"])

    def test_the_switch(self):
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        for given, on in ((True, True), (False, False), (None, False), ("yes", False)):
            host._for_pass({"asWritten": given})
            self.assertIs(host._as_written, on)


class ChangeTest(unittest.TestCase):
    """[MODEL-223] Ideogram 4.6 reads what is to be changed in a picture as a caption of its own, written by the encoder that sees it."""

    def test_what_is_taken_of_an_answer(self):
        import json

        given = {"high_level_instruction": "Make it night.", "style_that_stay_the_same": "all", "content_that_stay_the_same": [{"desc": "the house", "type": "obj", "bbox": [1, 2]}, "x", {"type": "obj"}],
                 "content_change_instructions": [{"type": "obj", "description": "a dark sky"}]}
        made = ideogram.read_change(json.dumps({"target_canvas": "1:1", "instruction_caption": given}))
        self.assertEqual(made, '{"instruction_caption":{"high_level_instruction":"Make it night.","content_change_instructions":[{"type":"obj","desc":"a dark sky"}],'
                               '"content_that_stay_the_same":[{"type":"obj","desc":"the house"}],"style_change_instructions":[],"style_that_stay_the_same":[]}}')
        self.assertTrue(ideogram.is_caption(made))
        for answer in ("", None, "no", "[]", "{", '{"instruction_caption": "x"}', '{"instruction_caption": {}}', '{"instruction_caption": {"high_level_instruction": " "}}'):
            self.assertIsNone(ideogram.read_change(answer), answer)

    def test_the_pictures_go_to_the_encoder(self):
        from PIL import Image

        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._captions, asked = {}, []
        picture = Image.new("RGB", (64, 32))
        with mock.patch.object(ideogram, "write_change", lambda clip, words, pictures: asked.append((words, [tuple(one.shape) for one in pictures])) or '{"a":1}'):
            self.assertEqual(host._captioned("m", None, "make it (night:1.2) <lora:arc:0.8>", 12, [picture, picture]), '{"a":1} <lora:arc:0.8>')
            self.assertEqual(host._change_caption, '{"a":1}', "kept for the picture's data")
            self.assertEqual(host._captioned("m", None, '{"instruction_caption":{}}', 12, [picture]), '{"instruction_caption":{}}', "the user's own goes in as it is")
        self.assertEqual(asked, [("make it night", [(1, 32, 64, 3)] * 2)])
        self.assertIsNone(host.caption_of("m", "make it night"), "not taken for the caption of a drawing")
        with mock.patch.object(ideogram, "write_change", lambda *_: None):
            self.assertEqual(host._captioned("m", None, "make it night", 12, [picture]), "make it night")

    def test_each_model_is_asked_for_in_its_own_way(self):
        """4 is told to show the subject large, 4.6 frames well by itself; both prompts are whole after the replacing."""
        said = []
        clip = types.SimpleNamespace(tokenize=lambda words, system_prompt, **more: said.append(system_prompt), generate=lambda *_, **__: 0, decode=lambda _: "")
        for family in (ideogram.FAMILY, ideogram.NEXT):
            with mock.patch.object(ideogram.stages, "by_core", contextlib.nullcontext):
                self.assertIsNone(ideogram.write_caption(clip, "a fox", family=family))
        with mock.patch.object(ideogram.stages, "by_core", contextlib.nullcontext):
            self.assertIsNone(ideogram.write_caption(clip, "a fox", ("piece", [0, 0, 1, 1])))
        self.assertEqual([("filling most of the frame" in one, "style_description:" in one, "how much of the frame" in one) for one in said], [(True,) * 3, (False,) * 3, (True,) * 3])
        self.assertIn('"high_level_description":"...","style_description":{', said[0])
        self.assertIn("one entry alone", said[2])

    def test_a_reference_behind_a_caption_adds_no_words(self):
        """The sentence about the person would break the user's own JSON."""
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        said = []
        host._checkpoint_for = host.family = lambda name: ideogram.NEXT
        host._models = lambda name: (None, None, None)
        host._worded = lambda model, clip, prompt, *_: said.append(prompt) or 1 / 0
        host._mixed, host._shift, host._prediction = lambda model, mix: model, None, None
        with mock.patch.object(comfy, "sampled_as", lambda model, *_: model), mock.patch.object(ideogram, "write_change", lambda clip, words, pictures: said.append(words)):
            from PIL import Image

            for words in ('{"instruction_caption":{}}', "a park"):
                self.assertRaises(ZeroDivisionError, host._conditioning, "m", words, "", 12, None, [{"image": Image.new("RGB", (8, 8))}])
        self.assertEqual(said[0], '{"instruction_caption":{}}')
        self.assertIn("reference image", said[1])

    def test_the_size_it_works_at(self):
        for given in ((1000, 1000), (1920, 1080), (300, 2000)):
            self.assertEqual([side % 32 for side in comfy.edit_size(*given, step=32)], [0, 0])
        self.assertEqual(comfy.edit_size(1024, 1024, 32), (1024, 1024))
        self.assertIn("ideogram46", comfy.EDIT_FAMILIES)


@unittest.skipIf(torch is None, "torch is not here")
class RegionsTest(unittest.TestCase):
    """[MODEL-222] Parts of the frame are objects with boxes in the caption."""

    def test_the_boxes(self):
        from nyxdiffusion import regions

        def of(**given):
            return ideogram.boxes(regions.hard_masks(given, 100, 50))

        self.assertEqual(of(ratios=[1, 1], prompts=["a", "b"]), [[30, 15, 970, 485], [30, 515, 970, 985]])
        self.assertEqual(of(ratios=[1, 1], across=False, prompts=["a", "b"]), [[15, 30, 485, 970], [515, 30, 985, 970]])
        self.assertEqual(of(layout="grid", ratios=[0.5, 0.5], prompts=["a"] * 4)[3], [515, 515, 985, 985])
        row = ideogram.boxes(regions.hard_masks(dict(ratios=[1, 1, 1], prompts=["a", "b", "c"]), 120, 50))
        self.assertEqual(row, [[30, 0, 970, 373], [30, 293, 970, 707], [30, 627, 970, 1000]], "three in a row reach into one another: no panels")
        column = ideogram.boxes(regions.hard_masks(dict(ratios=[1, 1, 1], across=False, prompts=["a", "b", "c"]), 50, 120))
        self.assertEqual(column, [[box[1], box[0], box[3], box[2]] for box in row])
        import torch

        self.assertEqual(ideogram.boxes(torch.zeros(1, 10, 10, dtype=torch.bool)), [[30, 30, 970, 970]], "nowhere: the whole frame")

    def test_the_boxes_of_4_6(self):
        """Up to the edge of the frame, where free space came out as a strip; the cells of a grid reach into one another."""
        import torch

        from nyxdiffusion import regions

        def of(**given):
            return ideogram.boxes(regions.hard_masks(given, 100, 50), ideogram.NEXT)

        self.assertEqual(of(ratios=[1, 1], prompts=["a", "b"]), [[0, 0, 1000, 485], [0, 515, 1000, 1000]])
        self.assertEqual(of(layout="grid", ratios=[0.5, 0.5], prompts=["a"] * 4), [[0, 0, 560, 560], [0, 440, 560, 1000], [440, 0, 1000, 560], [440, 440, 1000, 1000]])
        self.assertEqual(ideogram.boxes(torch.zeros(1, 10, 10, dtype=torch.bool), ideogram.NEXT), [[0, 0, 1000, 1000]])

    def test_the_caption(self):
        import json

        written = '{"high_level_description":"Two women.","style_description":{"medium":"photograph"},"compositional_deconstruction":{"background":"A park.","elements":[{"type":"obj","desc":"a guess"},{"type":"text","text":"HI","desc":"red"}]}}'
        made = json.loads(ideogram.with_regions("two people, a sign HI", written, ["a woman ", "", "a man"], [[1, 2, 3, 4], [0, 0, 0, 0], [5, 6, 7, 8]]))
        self.assertEqual((made["high_level_description"], made["style_description"]), ("two people, a sign HI", {"medium": "photograph"}))
        parts = made["compositional_deconstruction"]
        self.assertEqual(parts["background"], "A park.")
        self.assertEqual(parts["elements"], [{"type": "obj", "bbox": [1, 2, 3, 4], "desc": "a woman"}, {"type": "obj", "bbox": [5, 6, 7, 8], "desc": "a man"},
                                             {"type": "text", "text": "HI", "desc": "red"}])
        own = json.loads(ideogram.with_regions(written, None, ["a cat"], [[1, 2, 3, 4]]))
        self.assertEqual((own["high_level_description"], len(own["compositional_deconstruction"]["elements"])), ("Two women.", 3), "the user's own stays whole")
        for words, caption in (("a park", None), ("", None), ('{"a":1}', None), ("a park", "no caption")):
            made = json.loads(ideogram.with_regions(words, caption, ["a cat", "a dog"], [[1, 2, 3, 4]] * 2))
            self.assertEqual(len(made["compositional_deconstruction"]["elements"]), 2)
        self.assertEqual(json.loads(ideogram.with_regions("", None, ["a cat", "a dog"], [[1, 2, 3, 4]] * 2))["high_level_description"], "a cat, a dog")

    def test_words_over_the_steps_are_refused(self):
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        given = {"ratios": [1, 1], "prompts": ["a [cat:dog:0.5]", "b"], "negatives": ["", ""]}
        with self.assertRaisesRegex(RuntimeError, "change over the steps"):
            host._laid_out("m", {"prompt": "a park", "regions": given, "steps": 20}, 512, 512)
        given["prompts"][0] = "a (cat:1.2)"
        self.assertIn('"desc":"a cat"', host._laid_out("m", {"prompt": "a park <lora:x:1>", "regions": given, "steps": 20}, 512, 512))


class GuidanceTest(unittest.TestCase):
    def test_the_guidance_is_lowered_at_the_end_only(self):
        """[MODEL-217] 3 for 7 in the last share, never under 1, and put back after each step, an error too."""
        seen = []
        guider = types.SimpleNamespace(cfg=7.0)

        class Runs(object):
            class_obj = guider

            def __call__(self, x, timestep, *args, **named):
                seen.append(round(guider.cfg, 3))
                if x == "bad":
                    raise ValueError(x)

        wrapper = ideogram.late(0.4)
        at = lambda value: types.SimpleNamespace(flatten=lambda: [value])
        wrapper(Runs(), "x", at(0.9))
        wrapper(Runs(), "x", at(0.4))
        self.assertRaises(ValueError, wrapper, Runs(), "bad", at(0.1))
        guider.cfg = 1.5
        wrapper(Runs(), "x", at(0.1))
        guider.cfg = 1.0
        wrapper(Runs(), "x", at(0.1))
        self.assertEqual(seen, [7.0, 3.0, 3.0, 1.0, 1.0])
        self.assertEqual(guider.cfg, 1.0)

    def test_steps_and_numbers(self):
        self.assertEqual([ideogram.numbers(steps) for steps in (8, 12, 20, 30, 48)], [(0.5, 1.75), (0.5, 1.75), (0.0, 1.75), (0.0, 1.75), (0.0, 1.5)])

    @unittest.skipUnless(torch, "torch is not here")
    def test_the_second_model_answers_for_the_negative(self):
        """[MODEL-217] Asked with its own options: the first one's patches (regions, a LoRA's steps) do not reach it."""
        calls = []
        samplers = types.ModuleType("comfy.samplers")
        samplers.calc_cond_batch = lambda model, conds, x, sigma, options: calls.append((model, conds, options)) or ["%s of %s" % (one, model) for one in conds]
        core = types.ModuleType("comfy")
        core.samplers = samplers
        with mock.patch.dict(sys.modules, {"comfy": core, "comfy.samplers": samplers}):
            second = ideogram.Second(lambda: None)
            args = {"model": "first", "conds": ["words", "negative"], "input": 0, "sigma": 0,
                    "model_options": {"transformer_options": {"optimized_attention_override": 1, "sample_sigmas": "s"}}}
            self.assertEqual(second.calc(args), ["words of first", "negative of first"], "none loaded (CFG 1)")
            second.held = ("other", "empty", types.SimpleNamespace(model_options={"transformer_options": {"own": 2}}))
            self.assertEqual(second.calc(args), ["words of first", "empty of other"])
            self.assertEqual(calls[-1][2]["transformer_options"], {"own": 2, "sample_sigmas": "s"})
            self.assertEqual(second.calc(dict(args, conds=["words", None])), ["words of first", "None of first"], "a step without a negative")


if __name__ == "__main__":
    unittest.main()
