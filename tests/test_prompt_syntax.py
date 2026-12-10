"""nyxdiffusion.prompt_syntax: the A1111 family's prompt syntax on the engine.

The schedules and weights are the examples of AUTOMATIC1111's own prompt_parser doctests.
"""
import unittest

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
        self.assertEqual(tokens[:5], [1, 5, 6, 7, 2])
        self.assertEqual(mults[:5], [1.0, 1.0, 1.0, 1.5, 1.0])

    def test_break_starts_a_chunk(self):
        made = self.cut([["x", 1.0], ["BREAK", -1], ["y", 1.0]], [[5], [], [6]])
        self.assertEqual([tokens[1] for tokens, _ in made], [5, 6])

    def test_a_full_chunk_moves_back_to_a_near_comma(self):
        words = [5] * 70 + [self.COMMA] + [6] * 10
        made = self.cut([["w", 1.0]], [words])
        self.assertEqual(len(made), 2)
        self.assertEqual(made[0][0][71], self.COMMA)          # the comma ends the first chunk
        self.assertEqual(made[1][0][1:11], [6] * 10)            # the words after it begin the next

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
        self.assertEqual(ps.levels(0.0, 0.4, sigmas, last=True), None)   # a finish takes the last text
        self.assertEqual(ps.levels(0.4, 1.0, sigmas, last=True), (None, None))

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


if __name__ == "__main__":
    unittest.main()
