"""Speech (nyxdiffusion/voxcpm.py) without its weights: how a text is cut, which folder is the model's,
what is made of a text of several pieces, how a sample is read."""
import json
import os
import shutil
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    import torch

    from nyxdiffusion import audio, speech, voxcpm
except ImportError:
    torch = None


@unittest.skipIf(torch is None, "needs torch")
class PiecesTest(unittest.TestCase):
    def cut(self, text, most=300):
        return [part for part, _pause in speech.pieces(text, most)]

    def test_sentences_stay_whole_and_nothing_is_lost(self):
        text = "One two three. Four five six! Seven eight, nine ten? \u00abEleven.\u00bb Twelve."
        for most in (12, 20, 40, 300):
            parts = self.cut(text, most)
            self.assertEqual(" ".join(parts), text, most)
            self.assertTrue(all(len(part) <= most for part in parts), parts)
        self.assertEqual(self.cut(text, 20)[0], "One two three.")

    def test_chinese_has_no_spaces_put_into_it(self):
        text = "\u4eca\u5929\u5929\u6c14\u5f88\u597d\u3002\u6211\u4eec\u53bb\u6d77\u8fb9\u3002"
        self.assertEqual("".join(self.cut(text, 8)), text)
        self.assertEqual(self.cut(text), [text])

    def test_a_word_longer_than_a_piece_is_cut_and_signs_alone_are_left_out(self):
        self.assertEqual("".join(self.cut("a" * 700)), "a" * 700)
        self.assertEqual(self.cut("* * *\n\n---\nHello.\n"), ["Hello."])
        self.assertEqual(self.cut("?!"), [])

    def test_a_paragraph_ends_with_a_longer_pause(self):
        self.assertEqual([pause for _part, pause in speech.pieces("One.\nTwo. Three.", 5)][0], speech.PARAGRAPH)

    def test_AUDIO_004_every_piece_is_as_loud_and_has_no_long_silence(self):
        """[AUDIO-004] The model says a text at -10 or at -48 dB and may stay silent after it."""
        rate = 48000
        at = torch.arange(rate) / rate
        levels = []
        for loud in (0.9, 0.05, 0.006):
            tone = torch.sin(at * 2764.6) * loud
            made = speech.evened(torch.cat((torch.zeros(rate), tone, torch.zeros(2 * rate))), rate)
            self.assertAlmostEqual(made.shape[0] / rate, 1.2, delta=0.05)
            levels.append(float(made[rate // 4:rate].pow(2).mean().sqrt()))
        for level in levels:
            self.assertAlmostEqual(level, speech.LOUD, delta=0.01)
        # Nothing at all stays nothing, and a peak does not go over the top.
        self.assertEqual(float(speech.evened(torch.zeros(rate), rate).abs().max()), 0)
        click = torch.sin(at * 2764.6) * 0.01
        click[rate // 2] = 0.9
        self.assertLessEqual(float(speech.evened(click, rate).abs().max()), 0.96)

    def test_the_voice_cannot_close_its_own_brackets(self):
        self.assertEqual(voxcpm.told("old (very)\n man", "Hi"), "(old very man)Hi")
        self.assertEqual(voxcpm.told(" () ", "Hi"), "Hi")


@unittest.skipIf(torch is None, "needs torch")
class SayTest(unittest.TestCase):
    """Speaker.say with networks that only count."""

    def speaker(self, ends=lambda call: True):
        calls = self.calls = []

        class Voice(object):
            def say(self, tokens, sample, most, steps, cfg, stopped):
                calls.append(sample)
                if stopped():
                    return None, False
                return torch.full((10, 4, 64), float(len(calls))), ends(len(calls))

        class Codec(object):
            rate = 48000

            def decode(self, latents):
                return torch.sin(torch.arange(latents.shape[-1] * 1920) / 17.0) * 0.01

        made = voxcpm.Speaker.__new__(voxcpm.Speaker)
        torch.nn.Module.__init__(made)
        made.voice, made.codec, made.tokens = Voice(), Codec(), lambda text: list(text)
        return made

    TEXT = "One. " + "a" * 299 + ".\nThree."

    def test_AUDIO_005_the_share_said_grows_to_the_whole(self):
        """[AUDIO-005] The progress of a text stood at nothing until its end."""
        shares = []
        made = self.speaker().say(self.TEXT, "", None, 1, 10, 2.0, lambda: False, shares.append)
        self.assertEqual(len(shares), len(speech.pieces(self.TEXT)))
        self.assertGreater(shares[0], 0)
        self.assertEqual((shares, shares[-1]), (sorted(shares), 1.0))
        self.assertEqual(made["unended"], 0)
        # The first piece gives its voice to the rest.
        self.assertIsNone(self.calls[0])
        self.assertTrue(all(float(sample[0, 0, 0]) == 1.0 for sample in self.calls[1:]))

    def test_a_piece_that_does_not_end_is_said_again_and_counted(self):
        self.assertEqual(self.speaker(lambda call: call == 2).say("One.", "", None, 1, 10, 2.0, lambda: False)["unended"], 0)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.speaker(lambda call: False).say("One.", "", None, 1, 10, 2.0, lambda: False)["unended"], 1)
        self.assertEqual(len(self.calls), voxcpm.TRIES)

    def test_a_stop_gives_nothing(self):
        self.assertIsNone(self.speaker().say(self.TEXT, "", None, 1, 10, 2.0, lambda: True))


@unittest.skipIf(torch is None, "needs torch")
class FilesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def test_the_folder_is_the_second_models_and_whole(self):
        inner = os.path.join(self.root, "mine")
        os.makedirs(inner)
        for name in voxcpm.FILES:
            self.assertIsNone(voxcpm.folder_in([os.path.join(self.root, "nothing"), self.root]))
            with open(os.path.join(inner, name), "w") as opened:
                opened.write(json.dumps({"architecture": "voxcpm2"}))
        self.assertEqual(voxcpm.folder_in([self.root]), inner)
        self.assertEqual(voxcpm.folder_in([inner]), inner)
        with open(os.path.join(inner, "config.json"), "w") as opened:
            opened.write(json.dumps({"architecture": "voxcpm"}))
        self.assertIsNone(voxcpm.folder_in([self.root]))

    def test_a_sample_is_one_channel_at_the_rate_asked_and_not_too_long(self):
        path = os.path.join(self.root, "a.flac")

        def written(seconds, loud):
            at = np.arange(int(44100 * seconds)) / 44100.0
            audio.write_sound(np.stack([np.sin(at * 2764.6) * loud] * 2), 44100, path)

        written(2, 0.5)
        wave = speech.listened(path, 16000)
        self.assertEqual(wave.dim(), 1)
        self.assertAlmostEqual(wave.shape[0] / 16000.0, 2, delta=0.01)
        self.assertAlmostEqual(float(wave[4000:8000].abs().max()), 0.5, delta=0.02)
        written(speech.SAMPLE_SECONDS + 5, 0.5)
        self.assertEqual(speech.listened(path, 16000).shape[0], speech.SAMPLE_SECONDS * 16000)
        for seconds, loud in ((0.5, 0.5), (3, 0)):
            written(seconds, loud)
            with self.assertRaisesRegex(RuntimeError, "too short or silent"):
                speech.listened(path, 16000)


if __name__ == "__main__":
    unittest.main()
