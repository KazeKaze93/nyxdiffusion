"""nyxdiffusion.prompt_syntax: the A1111 family's prompt syntax on the engine.

The schedules and weights are the examples of AUTOMATIC1111's own prompt_parser doctests.
"""
import sys
import unittest
from unittest import mock

from nyxdiffusion import prompt_syntax as ps


def g(prompt, steps=10):
    return [[end, text] for end, text in ps.schedule(prompt, steps)]


class ScheduleTest(unittest.TestCase):
    def test_the_a1111_examples(self):
        self.assertEqual(g("test"), [[10, "test"]])
        self.assertEqual(g("a [b:3]"), [[3, "a "], [10, "a b"]])
        self.assertEqual(g("a [b: 3]"), [[3, "a "], [10, "a b"]])
        self.assertEqual(g("a [[[b]]:2]"), [[2, "a "], [10, "a [[b]]"]])
        self.assertEqual(g("[(a:2):3]"), [[3, ""], [10, "(a:2)"]])
        self.assertEqual(g("a [b : c : 1] d"), [[1, "a b  d"], [10, "a  c  d"]])
        self.assertEqual(g("a[b:[c:d:2]:1]e"), [[1, "abe"], [2, "ace"], [10, "ade"]])
        self.assertEqual(g("a [unbalanced"), [[10, "a [unbalanced"]])
        self.assertEqual(g("a [b:.5] c"), [[5, "a  c"], [10, "a b c"]])
        self.assertEqual(g("((a][:b:c [d:3]"), [[3, "((a][:b:c "], [10, "((a][:b:c d"]])
        self.assertEqual(g("[a|(b:1.1)]"), [[n, "a" if n % 2 else "(b:1.1)"] for n in range(1, 11)])
        self.assertEqual(g("[fe|]male"), [[n, "female" if n % 2 else "male"] for n in range(1, 11)])
        self.assertEqual(g("[fe|||]male"), [[n, "female" if n % 4 == 1 else "male"] for n in range(1, 11)])

    def test_a_share_is_cut_to_whole_steps_and_a_whole_number_is_a_step(self):
        for when, end in (("0.5", 3), ("0.333", 2), ("0.999", 6), ("1", 1), ("3", 3)):
            self.assertEqual(g("[a:b:%s]" % when, 7), [[end, "a"], [7, "b"]], when)
        self.assertEqual(g("[a:b:1.0]", 7), [[7, "a"]])                     # all the steps, not step 1
        self.assertEqual(g("[a:b:0.1]", 7), [[7, "b"]])                     # not one whole step
        self.assertEqual(g("[a:b:9]", 7), [[7, "a"]])

    def test_the_second_pass_of_hires_fix(self):
        """[GEN-204] AUTOMATIC1111's own two examples, and a step's number: it goes on from the first pass's."""
        for prompt, made in (("a [b:.5] c", [[10, "a b c"]]), ("a [b:1.5] c", [[5, "a  c"], [10, "a b c"]]), ("[a:b:13]", [[3, "a"], [10, "b"]]),
                             ("[a:b:10]", [[10, "b"]]), ("[a:b:3]", [[10, "b"]]), ("[a::1.5]", [[5, "a"], [10, ""]])):
            self.assertEqual([[end, text] for end, text in ps.schedule(prompt, 10, 10)], made, prompt)
        self.assertEqual(ps.ranges("[a:b:1.5]", 20, 4), [("a", 0.0, 0.75), ("b", 0.75, 1.0)])

    def test_words_outside_the_grammar_are_one_text(self):
        self.assertEqual(g("a | b"), [[10, "a | b"]])
        self.assertEqual(g("a \\"), [[10, "a \\"]])
        self.assertEqual(g("1girl, :d, :), \\(artist\\)"), [[10, "1girl, :d, :), \\(artist\\)"]])

    def test_ranges_are_shares_of_the_steps(self):
        # The A1111 family uses a text while the step, counted from 0, is at most its end.
        self.assertEqual(ps.ranges("a [b:c:0.5]", 20), [("a b", 0.0, 0.55), ("a c", 0.55, 1.0)])
        self.assertEqual(ps.ranges("plain", 20), [("plain", 0.0, 1.0)])
        # Step 0 takes the first text too, and the schedule's last one is never reached.
        self.assertEqual(ps.ranges("[x|y]", 4), [("x", 0.0, 0.5), ("y", 0.5, 0.75), ("x", 0.75, 1.0)])


class AttentionTest(unittest.TestCase):
    def test_the_a1111_examples(self):
        def a(text):
            return [[piece, round(weight, 6)] for piece, weight in ps.parse_attention(text)]

        self.assertEqual(a("normal text"), [["normal text", 1.0]])
        self.assertEqual(a("an (important) word"), [["an ", 1.0], ["important", 1.1], [" word", 1.0]])
        self.assertEqual(a("(unbalanced"), [["unbalanced", 1.1]])
        self.assertEqual(a("\\(literal\\]"), [["(literal]", 1.0]])
        self.assertEqual(a("(unnecessary)(parens)"), [["unnecessaryparens", 1.1]])
        self.assertEqual(a("a (((house:1.3)) [on] a (hill:0.5), sun, (((sky)))."),
                         [["a ", 1.0], ["house", 1.573], [" ", 1.1], ["on", 1.0], [" a ", 1.1], ["hill", 0.55],
                          [", sun, ", 1.1], ["sky", 1.4641], [".", 1.1]])
        self.assertEqual(a("a BREAK b"), [["a", 1.0], ["BREAK", -1], ["b", 1.0]])
        self.assertEqual(a("(hello world, a poem, :x2.5)"), [["hello world, a poem, ", 1.0], ["hello world, a poem, ", 1.5]])


class ChunkTest(unittest.TestCase):
    START, END, COMMA = 1, 2, 9

    def cut(self, parsed, tokenized):
        return ps.chunks(parsed, tokenized, self.START, self.END, self.COMMA)

    def test_one_chunk_is_77_with_its_multipliers(self):
        made = self.cut([["x", 1.0], ["y", 1.5]], [[5, 6], [7]])
        self.assertEqual(len(made), 1)
        tokens, mults = made[0]
        self.assertEqual(len(tokens), 77)
        self.assertEqual(tokens, [self.START, 5, 6, 7] + [self.END] * 73)
        self.assertEqual(mults, [1.0, 1.0, 1.0, 1.5] + [1.0] * 73)

    def test_break_starts_a_chunk(self):
        made = self.cut([["x", 1.0], ["BREAK", -1], ["y", 1.0]], [[5], [], [6]])
        self.assertEqual([tokens[1] for tokens, _ in made], [5, 6])

    def test_a_full_chunk_moves_back_to_a_near_comma(self):
        # Each token its own number and each word its own weight: they go on in their order, with their weights.
        # 20 tokens back is near, 21 is not.
        for back in (1, 19, 20):
            before, after = list(range(100, 176 - back)), list(range(200, 200 + back + 3))
            half = back // 2
            made = self.cut([["a", 1.2], ["b", 1.5], ["c", 0.7]], [before[:-1] + [self.COMMA], after[:half], after[half:]])
            weights = [1.5] * half + [0.7] * (len(after) - half)
            moved = back - 1
            self.assertEqual(len(made), 2, back)
            self.assertEqual(made[0][0], [self.START] + before[:-1] + [self.COMMA] + [self.END] * (moved + 1), back)
            self.assertEqual(made[0][1], [1.0] + [1.2] * len(before) + [1.0] * (moved + 1), back)
            self.assertEqual(made[1][0], [self.START] + after + [self.END] * (76 - len(after)), back)
            self.assertEqual(made[1][1], [1.0] + weights + [1.0] * (76 - len(after)), back)
        before, after = list(range(100, 154)) + [self.COMMA], list(range(200, 230))
        made = self.cut([["a", 1.2], ["b", 1.5]], [before, after])
        self.assertEqual(made[0][0][1:76], before + after[:20])
        self.assertEqual(made[1][0][1:11], after[20:])

    def test_a_far_comma_does_not_move_anything(self):
        words = [self.COMMA] + [5] * 80
        made = self.cut([["w", 1.0]], [words])
        self.assertEqual(made[0][0][1:77].count(5), 74)


class StepsTest(unittest.TestCase):
    def test_levels_fall_between_the_steps(self):
        sigmas = [10.0, 8.0, 6.0, 4.0, 2.0, 0.0]
        self.assertEqual(ps.levels(0.0, 0.4, sigmas), (None, 7.0))       # steps 0 and 1 (10, 8)
        self.assertEqual(ps.levels(0.4, 1.0, sigmas), (7.0, None))
        self.assertEqual(ps.levels(0.0, 0.05, sigmas), None)             # no whole step
        self.assertEqual(ps.levels(0.55, 1.0, sigmas), (5.0, None))      # to the nearest step
        self.assertEqual(ps.levels(0.0, 0.55, sigmas), (None, 5.0))

    def test_the_wrapper_marks_the_conds_of_the_run(self):
        class Guider(object):
            model_options = {"transformer_options": {}}
            conds = {"positive": [{"cross_attn": "a", ps.STEPS_KEY: (0.0, 0.5)}, {"cross_attn": "b", ps.STEPS_KEY: (0.5, 1.0)}],
                     "negative": [{"cross_attn": "n"}]}

        class Executor(object):
            class_obj = Guider()

            def __call__(self, *args, **kwargs):
                return self.class_obj.conds

        made = ps.place_steps(Executor(), None, None, None, [4.0, 3.0, 2.0, 1.0, 0.0])
        self.assertEqual(made["positive"][0]["timestep_end"], 2.5)
        self.assertNotIn("timestep_start", made["positive"][0])
        self.assertEqual(made["positive"][1]["timestep_start"], 2.5)
        self.assertEqual(made["negative"], [{"cross_attn": "n"}])

    def test_two_checkpoints_on_one_schedule_change_the_words_at_the_step_of_the_whole(self):
        """The second part runs the last steps of the schedule: its words are placed on the whole of it."""
        whole = [6.0, 5.0, 4.0, 3.0, 2.0, 1.0, 0.0]

        def texts(sigmas, options):
            class Guider(object):
                model_options = {"transformer_options": options}
                conds = {"positive": [{"text": text, ps.STEPS_KEY: (start, stop)} for text, start, stop in ps.ranges("[a:b:3]", 6)]}

            class Executor(object):
                class_obj = Guider()

                def __call__(self, *args, **kwargs):
                    return self.class_obj.conds["positive"]

            # As the core reads them: used from timestep_start down to timestep_end.
            made = ps.place_steps(Executor(), None, None, None, sigmas)
            return ["".join(one["text"] for one in made if one.get("timestep_end", -1.0) < sigma <= one.get("timestep_start", 99.0)) for sigma in sigmas[:-1]]

        self.assertEqual(texts(whole, {}), ["a", "a", "a", "a", "b", "b"])
        full = {ps.FULL_SIGMAS_KEY: whole}
        self.assertEqual(texts(whole[:3], full) + texts(whole[2:], full), ["a", "a", "a", "a", "b", "b"])

    def test_a_share_of_its_own_beside_the_steps_holds_too(self):
        """[GEN-083] A reference read from a share on, with words that change over the steps: the
        core takes the share in place of the steps, and both texts led at once."""
        def cond(steps, *share):
            return {ps.STEPS_KEY: steps, "start_percent": share[0], "end_percent": share[1]}

        class Guider(object):
            model_options = {"transformer_options": {}}
            conds = {"positive": [cond((0.0, 0.5), 0.0, 0.25), cond((0.5, 1.0), 0.0, 0.25), cond((0.0, 0.5), 0.25, 1.0), cond((0.5, 1.0), 0.25, 1.0)]}

            class model_patcher(object):
                @staticmethod
                def get_model_object(name):
                    return type("S", (), {"percent_to_sigma": staticmethod(lambda share: 4.0 * (1.0 - share))})

        class Executor(object):
            class_obj = Guider()

            def __call__(self, *args, **kwargs):
                return self.class_obj.conds

        made = ps.place_steps(Executor(), None, None, None, [4.0, 3.0, 2.0, 1.0, 0.0])["positive"]
        self.assertFalse(any("start_percent" in one or "end_percent" in one for one in made))
        self.assertEqual([(one.get("timestep_start"), one.get("timestep_end")) for one in made], [(None, 3.0), (3.0, 2.5), (2.5, None)])


class NegPipTest(unittest.TestCase):
    def test_targets_are_sd_webui_negpips(self):
        self.assertEqual(ps.negative_targets("1girl, (red hair:-1), (hat: -0.5 ), (x:1.2), (a:-.5)"),
                         [("red hair", -1.0), ("hat", -0.5)])
        self.assertEqual(ps.NEGATIVE_WEIGHT.sub("", "1girl, (red hair:-1), smile"), "1girl, , smile")
        self.assertTrue(ps.has_negative_weights("(x:-2)"))
        self.assertFalse(ps.has_negative_weights("(x:2), [y]"))

    def test_keys_as_they_are_values_turned_over(self):
        import torch

        context = torch.arange(6, dtype=torch.float32).reshape(1, 2, 3)
        rows = torch.ones(1, 1, 3)
        made = ps._side_by_side({"cross_attn": context, ps.NEGPIP_KEY: rows})
        self.assertEqual(tuple(made["cross_attn"].shape), (1, 6, 3))
        self.assertTrue(torch.equal(made["cross_attn_controlnet"], context))
        _, keys, values = ps.negpip_attn2(None, made["cross_attn"], made["cross_attn"], {})
        self.assertTrue(torch.equal(keys, torch.cat([context, rows], 1)))
        self.assertTrue(torch.equal(values, torch.cat([context, -rows], 1)))
        # A conditioning without tags reads back as it was, and a joined batch stays paired.
        plain = ps._side_by_side({"cross_attn": context})["cross_attn"]
        _, keys, values = ps.negpip_attn2(None, plain.repeat(1, 2, 1), plain.repeat(1, 2, 1), {})
        self.assertTrue(torch.equal(keys, context.repeat(1, 2, 1)) and torch.equal(values, context.repeat(1, 2, 1)))

    def test_a_tag_over_some_steps_keeps_every_span(self):
        # Once the tag is taken out both texts are the same: each span still gets its own
        # conditioning, the tag's rows only on the first.
        calls = []
        saved = (ps._clip_parts, ps._encode_a1111, ps._negpip_rows)
        ps._clip_parts = lambda clip: [("l", None, None)]
        ps._encode_a1111 = lambda clip, parts, text, means=None, record=None: calls.append(text) or [["tensor", {}]]
        ps._negpip_rows = lambda clip, parts, tags: "rows of %s" % tags[0][0]
        try:
            made = ps.encode(None, "a girl, [(hat:-1)::0.5]", 20)
        finally:
            ps._clip_parts, ps._encode_a1111, ps._negpip_rows = saved
        self.assertEqual(len(made), 2)
        self.assertEqual(made[0][1][ps.NEGPIP_KEY], "rows of hat")
        self.assertNotIn(ps.NEGPIP_KEY, made[1][1])
        self.assertEqual([one[1][ps.STEPS_KEY] for one in made], [(0.0, 0.55), (0.55, 1.0)])


class WeightsOfOthersTest(unittest.TestCase):
    """[MODEL-252] A model whose encoder takes no weights gets the words without the brackets and the number, and the picture says so."""

    def read(self, text, reads=False, tokenizer="", **more):
        import types

        clip = types.SimpleNamespace(tokenize=lambda words: {"l": [[(1, 1.5 if reads else 1.0), (2, 1.0)]]}, tokenizer=type(tokenizer or "Other", (), {})())
        given, said = [], []

        class Encode(object):
            def encode(self, _, words):
                given.append(words)
                return ([["t", {}]],)

        with mock.patch.dict(sys.modules, {"nodes": types.SimpleNamespace(CLIPTextEncode=Encode)}), mock.patch.object(ps, "_clip_parts", lambda _: None):
            ps.encode(clip, text, 20, said=said, **more)
        return given, said

    def test_what_the_model_reads(self):
        given, said = self.read("a cat, (red (scarf:1.4) here:0.8), a (small) dog at (7:30)")
        self.assertEqual(given, ["a cat, red scarf here, a (small) dog at (7:30)"])
        self.assertEqual(said, ["This model does not read weights: (word:1.3) was read as word."])
        given, said = self.read("a cat, (rain:-1)")
        self.assertEqual((given, len(said)), (["a cat,"], 1), "what is to be kept out is not asked for")
        self.assertIn("rain", said[0])

    def test_what_stays_as_it_is(self):
        for text, reads in (("a (cat:1.3)", True), ("a (small) cat", False), ('{"a": "(cat:1.3)"}', False)):
            self.assertEqual(self.read(text, reads), ([text], []))

    def test_words_over_the_steps(self):
        self.assertEqual(self.read("a [(cat:1.3):dog:0.5]")[0], ["a cat", "a dog"])

    def test_with_pictures_the_words_are_one(self):
        """[MODEL-253] Words an encoder reads together with the reference pictures: the ones of the first step, said."""
        import types

        clip, said = types.SimpleNamespace(tokenize=lambda words: {"l": [[(1, 1.0)]]}), []
        self.assertEqual(ps.still("a [cat:dog:0.5] BREAK (red:1.2)", 20, clip, said), "a cat red")
        self.assertEqual(len(said), 1)
        self.assertEqual(ps.still("a cat", 20, clip, said), "a cat")
        self.assertEqual(len(said), 1)


class LanguageModelNegPipTest(unittest.TestCase):
    """NegPiP on Anima and Z-Image: one factor per text token, used in the attention."""

    def test_anima_weight_size_to_the_adapter_sign_to_the_values(self):
        import torch

        weights = torch.tensor([1.0, -1.0, -0.5, 1.0])
        made = ps._anima_values([["t", {"t5xxl_weights": weights, "t5xxl_ids": torch.zeros(4)}]])
        extra = made[0][1]
        self.assertEqual(extra["t5xxl_weights"].tolist(), [1.0, 1.0, 0.5, 1.0])
        self.assertEqual(extra[ps.VALUES_KEY].tolist(), [1.0, -ps.GAIN["anima"], -ps.GAIN["anima"], 1.0])
        plain = ps._anima_values([["t", {"t5xxl_weights": torch.ones(3)}]])
        self.assertNotIn(ps.VALUES_KEY, plain[0][1])

    def test_zimage_tag_goes_before_the_template_end(self):
        import sys
        import types

        import torch

        class Encode(object):
            def encode(self, clip, text):
                # The template's 3 + the words' 2 + the template's 5 tokens.
                return ([[torch.full((1, 10, 2), 7.0), {}]],)

        sys.modules["nodes"] = types.SimpleNamespace(CLIPTextEncode=Encode)
        try:
            text = torch.arange(24, dtype=torch.float32).reshape(1, 12, 2)
            made = ps._zimage_values(None, [[text, {"attention_mask": torch.ones(1, 12)}]], [("red hair", -1.0)])
        finally:
            del sys.modules["nodes"]
        tensor, extra = made[0]
        self.assertEqual(tuple(tensor.shape), (1, 14, 2))
        self.assertTrue(torch.equal(tensor[:, :7], text[:, :7]))
        self.assertTrue(torch.equal(tensor[:, 7:9], torch.full((1, 2, 2), 7.0)))
        self.assertTrue(torch.equal(tensor[:, 9:], text[:, 7:]))
        self.assertEqual(tuple(extra["attention_mask"].shape), (1, 14))
        self.assertEqual(extra[ps.VALUES_KEY].tolist(), [1.0] * 7 + [-ps.GAIN["zimage"]] * 2 + [1.0] * 5)

    def test_values_scale_the_first_text_tokens(self):
        import torch

        values = torch.tensor([[[-1.0], [2.0]]])
        v = torch.ones(1, 4, 3)
        out = ps.values_attn2(None, None, v, extra_options={ps.VALUES_KEY: values})["v"]
        self.assertEqual(out[0, :, 0].tolist(), [-1.0, 2.0, 1.0, 1.0])
        self.assertIs(ps.values_attn2(None, None, v, extra_options={})["v"], v)

    def test_zimage_attention_only_where_the_text_is(self):
        import torch

        seen = []
        override = ps._values_attention(None)

        def func(q, k, v, heads, mask=None, **kwargs):
            # Each query gets the sum of the values: (batch, queries, heads x dim).
            seen.append(v[0, 0, :, 0].tolist())
            return v.sum(2, keepdim=True).expand(-1, -1, q.shape[2], -1).transpose(1, 2).reshape(q.shape[0], q.shape[2], -1)

        options = {ps.VALUES_KEY: torch.tensor([[[-10.0]]]), ps.JOINT_KEY: (2, 3)}
        outs = []
        for length in (2, 5, 3):  # the text's refiner, text then picture, picture alone
            v = torch.ones(1, 1, length, 1)
            outs.append(override(func, v, v, v, 1, skip_reshape=True, transformer_options=options)[0, :, 0].tolist())
        # Text then picture: the picture's queries read the tag turned, the text's as it is.
        self.assertEqual(seen, [[1.0, 1.0], [-10.0, 1.0, 1.0, 1.0, 1.0], [1.0, 1.0, 1.0, 1.0, 1.0], [1.0, 1.0, 1.0]])
        self.assertEqual(outs, [[2.0, 2.0], [5.0, 5.0, -6.0, -6.0, -6.0], [3.0, 3.0, 3.0]])

    def test_zimage_token_counts_with_padding(self):
        import torch

        class Model(object):
            pad_tokens_multiple = 32
            patch_size = 2

        class Executor(object):
            class_obj = Model()

            def __call__(self, *args, **kwargs):
                return kwargs["transformer_options"][ps.JOINT_KEY]

        made = ps._values_to_options(Executor(), torch.zeros(1, 16, 128, 96), None, None,
                                     transformer_options={ps.JOINT_KEY: True},
                                     **{ps.VALUES_COND: torch.ones(1, 40, 1)})
        self.assertEqual(made, (64, 64 * 48))


class _Words(object):
    """A tokenizer of whole words and commas, ids from a fixed list, for Cutoff's tests."""
    start_token, end_token, pad_token, max_length, pad_with_end, tokens_start = 1, 2, 2, 77, True, 1

    def __init__(self):
        self.vocabulary = {",": 3, "_": 4}
        self.tokenizer = self

    def __call__(self, text):
        ids = []
        for word in text.replace(",", " , ").split():
            ids.append(self.vocabulary.setdefault(word, len(self.vocabulary) + 10))
        return {"input_ids": [1] + ids + [2]}


class CutoffTest(unittest.TestCase):
    def test_colours_found_once_as_written(self):
        self.assertEqual(ps.cutoff_targets("Blue hair, red shoes, blue eyes, reddish, goldfish"), ["Blue", "red", "blue"])
        self.assertEqual(ps.cutoff_targets("a cat"), [])

    def test_parts_as_sd_webui_cutoff_cuts_them(self):
        base, cut = ps._cutoff_parts("a girl, blue hair, red shoes", ["blue", "red"], lambda one: 1)
        self.assertEqual(base, ["a girl", " blue hair", " red shoes"])
        self.assertEqual(cut, ["a girl", "  _  hair", "  _  shoes"])

    def test_each_token_knows_its_part(self):
        parts = [("l", _Words(), None)]
        found = ps._token_parts(parts, "a girl, blue hair, red shoes")
        self.assertEqual(len(found), 77)
        self.assertEqual(found[:10], [-1, 0, 0, -1, 1, 1, -1, 2, 2, -1])

    def test_rows_moved_towards_the_text_without_the_others_colours(self):
        import torch

        tokenizer = _Words()
        parts = [("l", tokenizer, None)]
        text = "a girl, blue hair, red shoes"
        seen = []

        def fake(clip, parts, words, means=None, record=None):
            seen.append(words)
            value = 0.0 if words == text else float(len(seen))
            return [[torch.full((1, 77, 2), value), {}]]

        saved = ps._encode_a1111
        ps._encode_a1111 = fake
        try:
            made = ps._with_cutoff(None, parts, text, [[torch.zeros(1, 77, 2), {"pooled_output": "kept"}]], {"weight": 0.5, "strong": False})
        finally:
            ps._encode_a1111 = saved
        self.assertEqual(sorted(seen), sorted(["a girl, blue hair,  _  shoes", "a girl,  _  hair, red shoes"]))
        out = made[0][0][0, :, 0]
        self.assertEqual(made[0][1], {"pooled_output": "kept"})
        # "a girl" and the edges stay; "blue hair" halfway to the text without red, "red shoes"
        # halfway to the one without blue.
        hair = 0.5 * (seen.index("a girl, blue hair,  _  shoes") + 1)
        shoes = 0.5 * (seen.index("a girl,  _  hair, red shoes") + 1)
        self.assertEqual(out[:10].tolist(), [0, 0, 0, 0, hair, hair, 0, shoes, shoes, 0])

    def test_one_colour_changes_nothing(self):
        parts = [("l", _Words(), None)]
        given = [["tensor", {}]]
        self.assertIs(ps._with_cutoff(None, parts, "a girl, blue hair", given, {"weight": 0.5}), given)


if __name__ == "__main__":
    unittest.main()
