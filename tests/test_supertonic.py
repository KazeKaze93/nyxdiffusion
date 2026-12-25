"""Speech by Supertonic 3 (nyxdiffusion/supertonic.py) without its weights: the text as the model
reads it, the pieces, the seed, stopping, and which folder is the model's."""
import os
import shutil
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

try:
    import torch  # noqa: F401

    from nyxdiffusion import supertonic
except ImportError:
    supertonic = None

KNOWN = set("абвгдежзиклмнопрстуфхцчшщъыьэюяАБВ abcdefghijklmnopqrstuvwxyzHABCNOTL.,!?;:-'\"0123456789<>/") | {"\u0306", "\u0308", "\u0301"}


class Network(object):
    """Stands for a network: says what it was given, answers what `made` gives."""

    def __init__(self, made):
        self.made, self.given = made, []

    def run(self, _names, given):
        self.given.append(given)
        return [self.made(given)]


@unittest.skipIf(supertonic is None, "torch is not here")
class SupertonicTest(unittest.TestCase):
    def speaker(self):
        made = supertonic.Speaker.__new__(supertonic.Speaker)
        made.signs = [ord(sign) if chr(at) in KNOWN else -1 for at, sign in enumerate(map(chr, range(65536)))]
        made.rate, made.step, made.size = 1000, 100, 4
        made.length = Network(lambda given: np.array([given["text_ids"].shape[1] / 10.0 * supertonic.SPEED], dtype=np.float32))
        made.reader = Network(lambda given: np.zeros((1, 2, given["text_ids"].shape[1]), dtype=np.float32))
        made.drawer = Network(lambda given: given["noisy_latent"] * 0.9)
        made.sound = Network(lambda given: np.repeat(given["latent"][:, 0], 100, axis=1))
        made.voices = dict((name, (np.zeros((1, 1, 1), dtype=np.float32), np.zeros((1, 1, 1), dtype=np.float32))) for name in supertonic.VOICES)
        return made

    def read(self, text):
        return supertonic.readable(text, self.speaker().knows)

    def test_the_text_is_put_into_signs_the_model_knows(self):
        self.assertEqual(self.read("ёж"), "е\u0308ж.")  # as the model was taught it: the letter, then its mark
        self.assertEqual(self.read("дом \u2116 5!"), "дом номер 5!")
        self.assertEqual(self.read("house \u21165"), "house number 5.")
        self.assertEqual(self.read("билет 300 \u20bd"), "билет 300 рублеи\u0306.")
        self.assertEqual(self.read("a \U0001f600 b , c"), "a b, c.")
        self.assertEqual(self.read("\u4f60\u597d"), "")

    def test_no_sign_unknown_to_the_model_reaches_it(self):
        speaker = self.speaker()
        speaker.say("a \U0001f600 \u4f60 b", "M1", 1, 2, lambda: False)
        self.assertGreaterEqual(min(int(given["text_ids"].min()) for given in speaker.length.given), 0)

    def test_a_long_text_is_said_in_pieces_and_a_seed_says_it_the_same(self):
        shares, speaker = [], self.speaker()
        text = "One two three four. " * 40
        first = speaker.say(text, "M1", 7, 3, lambda: False, shares.append)["wave"]
        self.assertEqual(shares, sorted(shares))
        self.assertAlmostEqual(shares[-1], 1.0)
        self.assertGreater(len(shares), 1)
        self.assertEqual(len(speaker.drawer.given), 3 * len(shares))
        self.assertEqual(first.shape[0], 1)
        self.assertTrue(np.array_equal(first.numpy(), self.speaker().say(text, "M1", 7, 3, lambda: False)["wave"].numpy()))
        self.assertFalse(np.array_equal(first.numpy(), self.speaker().say(text, "M1", 8, 3, lambda: False)["wave"].numpy()))

    def test_it_stops_and_refuses_what_it_cannot_say(self):
        self.assertIsNone(self.speaker().say("One.", "M1", 1, 3, lambda: True))
        with self.assertRaisesRegex(RuntimeError, "does not know the letters"):
            self.speaker().say("\u4f60\u597d", "M1", 1, 3, lambda: False)

    def test_the_folder_is_the_one_with_every_file(self):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        inner = os.path.join(root, "supertonic-3")
        for name in supertonic.FILES:
            self.assertIsNone(supertonic.folder_in([os.path.join(root, "nothing"), root]))
            path = os.path.join(inner, *name.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").close()
        self.assertEqual(supertonic.folder_in([root]), inner)


if __name__ == "__main__":
    unittest.main()
