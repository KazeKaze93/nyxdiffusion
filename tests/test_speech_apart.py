"""Speech engines in a process of their own (nyxdiffusion/speech_apart.py, speech_engines/): the
packages, the talk with the process, its ends, what stands in for the large libraries, numbers in
words. The engine here is a fake one; the real ones are run by hand (docs of the checks)."""
import io
import os
import shutil
import sys
import tarfile
import tempfile
import time
import types
import unittest
import zipfile

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

try:
    import torch

    from nyxdiffusion import audio, speech_apart
except ImportError:
    torch = None

ENGINES = os.path.join(ROOT, "nyxdiffusion", "speech_engines")
FAKE = '''
import os, sys, time
import numpy
import torch
import fake_package
print("a library that talks")
sys.stdin.read()  # what a library may do with the input: it must be nothing, not what is told

class Engine(object):
    rate = 8000
    def __init__(self, folder, device):
        if device == "none": raise ValueError("no such  device")
        self.folder = folder
    def say(self, ask):
        if "wait" in ask["text"]: time.sleep(60)
        if "crash" in ask["text"]: os._exit(3)
        if "wrong" in ask["text"]: raise ValueError("cannot say it")
        if "silent" in ask["text"]: return numpy.zeros(0)
        self.unended = "endless" in ask["text"]
        self.seen = ask
        loud = fake_package.LOUD if not ask["sample"] else float(numpy.fromfile(ask["sample"], dtype=numpy.float32)[0]) / 1e6
        return (loud * torch.rand(4000) - loud / 2).numpy()
'''


@unittest.skipIf(torch is None, "torch is not here")
class ApartTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        engines = os.path.join(self.root, "engines")
        os.makedirs(engines)
        shutil.copy(os.path.join(ENGINES, "run.py"), engines)
        with open(os.path.join(engines, "engine_fake.py"), "w") as out:
            out.write(FAKE)
        usual = speech_apart.HERE
        speech_apart.HERE = engines
        self.addCleanup(setattr, speech_apart, "HERE", usual)
        self.packages, self.site = os.path.join(self.root, "packages"), os.path.join(self.root, "site")
        os.makedirs(self.packages)
        self.wheel("1", "LOUD = 0.5")

    def wheel(self, version, text):
        for old in os.listdir(self.packages):
            os.remove(os.path.join(self.packages, old))
        with zipfile.ZipFile(os.path.join(self.packages, "fake_package-%s-py3-none-any.whl" % version), "w") as out:
            out.writestr("fake_package.py", text)

    def speaker(self, device="cpu"):
        made = speech_apart.Speaker("fake", self.root, self.packages, self.site, device)
        self.addCleanup(made.close)
        return made

    def ask(self, text, **more):
        return dict({"prompt": text, "seed": 5, "steps": 4}, **more)

    def test_the_packages_are_unpacked_once_and_anew_when_they_change(self):
        speech_apart.unpacked(self.packages, self.site)
        mine = os.path.join(self.site, "kept.txt")
        open(mine, "w").close()
        speech_apart.unpacked(self.packages, self.site)
        self.assertTrue(os.path.isfile(mine), "nothing is done twice")
        self.wheel("2", "LOUD = 0.25")
        speech_apart.unpacked(self.packages, self.site)
        self.assertFalse(os.path.isfile(mine))
        with open(os.path.join(self.site, "fake_package.py")) as opened:
            self.assertEqual(opened.read(), "LOUD = 0.25")
        self.assertEqual([name for name in os.listdir(self.root) if name.endswith(".new")], [])

    def test_an_archive_of_any_kind_is_unpacked(self):
        """[AUDIO-010] A wheel, a .zip and a .tar.gz side by side; one that would write outside is refused."""
        with zipfile.ZipFile(os.path.join(self.packages, "library.zip"), "w") as archive:
            archive.writestr("libs/audiocpp.dll", "a")
        about = tarfile.TarInfo("lib/libs/libaudiocpp.so")
        about.size = 1
        with tarfile.open(os.path.join(self.packages, "library.tar.gz"), "w:gz") as archive:
            archive.addfile(about, io.BytesIO(b"b"))
        speech_apart.unpacked(self.packages, self.site)
        for name in ("fake_package.py", os.path.join("libs", "audiocpp.dll"), os.path.join("lib", "libs", "libaudiocpp.so")):
            self.assertTrue(os.path.isfile(os.path.join(self.site, name)), name)
        about = tarfile.TarInfo("../outside.txt")
        with tarfile.open(os.path.join(self.packages, "bad.tar.gz"), "w:gz") as archive:
            archive.addfile(about, io.BytesIO(b""))
        with self.assertRaises(tarfile.TarError):
            speech_apart.unpacked(self.packages, self.site)
        self.assertFalse(os.path.exists(os.path.join(self.root, "outside.txt")))

    def test_a_text_is_said_in_pieces_the_same_by_its_seed(self):
        speaker, shares = self.speaker(), []
        self.assertTrue(speaker.ready(lambda: False))
        self.assertEqual(speaker.rate, 8000)
        text = "One two three four five. " * 30
        first = speaker.say(self.ask(text), None, lambda: False, shares.append)
        self.assertGreater(len(shares), 1)
        self.assertAlmostEqual(shares[-1], 1.0)
        self.assertEqual((first["wave"].shape[0], first["unended"]), (1, 0))
        self.assertTrue(torch.equal(first["wave"], speaker.say(self.ask(text), None, lambda: False)["wave"]))
        self.assertFalse(torch.equal(first["wave"], speaker.say(self.ask(text, seed=6), None, lambda: False)["wave"]))
        self.assertEqual(speaker.say(self.ask("An endless one."), None, lambda: False)["unended"], 1)

    def test_what_goes_wrong_is_said_and_the_engine_goes_on_where_it_can(self):
        speaker = self.speaker()
        self.assertTrue(speaker.ready(lambda: False))
        for text, told in (("wrong", "cannot say it"), ("silent", "no sound for this part: “silent”")):
            with self.assertRaisesRegex(RuntimeError, told):
                speaker.say(self.ask(text), None, lambda: False)
            self.assertTrue(speaker.alive())
        self.assertIsNotNone(speaker.say(self.ask("Well."), None, lambda: False))
        with self.assertRaisesRegex(RuntimeError, "stopped unexpectedly"):
            speaker.say(self.ask("crash"), None, lambda: False)
        self.assertFalse(speaker.alive())
        broken = self.speaker("none")
        with self.assertRaisesRegex(RuntimeError, "^no such device$"):
            broken.ready(lambda: False)
        self.assertFalse(broken.alive())

    def test_stopping_ends_it_at_once(self):
        speaker = self.speaker()
        self.assertTrue(speaker.ready(lambda: False))
        began = time.time()
        self.assertIsNone(speaker.say(self.ask("wait"), None, lambda: time.time() - began > 0.5))
        self.assertLess(time.time() - began, 10)
        self.assertFalse(speaker.alive())
        self.assertFalse(self.speaker().ready(lambda: True))

    def test_it_ends_with_the_one_that_started_it(self):
        speaker = self.speaker()
        self.assertTrue(speaker.ready(lambda: False))
        speaker.process.stdin.close()
        self.assertEqual(speaker.process.wait(timeout=10), 0)

    def test_every_engine_of_the_list_has_its_file_and_its_packages(self):
        for family, parts in audio.FAMILIES.items():
            if not parts.get("apart"):
                continue
            self.assertTrue(os.path.isfile(os.path.join(ENGINES, "engine_%s.py" % (parts.get("engine") or parts["speech"]))), family)
            folder = os.path.join(self.root, "speech-" + family)
            for name in parts["apart"]:
                self.assertIsNone(audio.folder_of(family, [folder]))
                path = os.path.join(folder, parts.get("within") or family, *name.split("/"))
                os.makedirs(os.path.dirname(path), exist_ok=True)
                open(path, "w").close()
            self.assertIsNone(audio.folder_of(family, [folder]), "its packages are missing")
            packages = os.path.join(folder, *parts["packages"].split("/"))
            os.makedirs(packages, exist_ok=True)
            self.assertIsNone(audio.folder_of(family, [folder]), "there is not one of them")
            open(os.path.join(packages, "one.whl"), "w").close()
            open(os.path.join(packages, "two.zip.part"), "w").close()
            self.assertIsNone(audio.folder_of(family, [folder]), "one is on its way")
            os.remove(os.path.join(packages, "two.zip.part"))
            self.assertEqual(audio.folder_of(family, ["nowhere", folder]), folder)

    def test_a_kit_brings_what_each_engine_of_audio_cpp_looks_for(self):
        """[AUDIO-016] Its weights in the folder it looks into, and the library for each system; the languages
        and the voices of each agree."""
        import json

        from nyxdiffusion import speech_cpp

        with io.open(os.path.join(ROOT, "app", "server", "src", "kits.json"), encoding="utf-8") as handle:
            kits = [kit for kit in json.load(handle) if any(one["folder"].startswith("speech") for one in kit["files"])]
        brought = {}
        for kit in kits:
            for one in kit["files"]:
                brought.setdefault("%s/%s" % (one["folder"], one["path"].split("/")[-1]), set()).add(kit["id"])
        with_library = {kit["id"] for kit in kits
                        if {one.get("os") for one in kit["files"] if one["folder"] == "speech/audiocpp"} >= {"windows", "linux", "macos"}}
        for family, parts in list(speech_cpp.FAMILIES.items()) + [("hearing", speech_cpp.HEARING)]:
            for name in parts["apart"]:
                kit = brought.get("speech/%s/%s" % (parts["within"], name))
                self.assertTrue(kit, "%s: no kit brings %s" % (family, name))
                self.assertTrue(kit & with_library, family)
            self.assertLessEqual(set(parts["tongues"].values()), set(parts["languages"]), family)
            self.assertEqual(len(parts["voices"]), len(set(parts["voices"])), family)
            if parts.get("words"):
                self.assertTrue(parts["hears"], family)


OWN = ("librosa", "torchaudio", "num2words", "numbers_ru", "sound", "engine_audiocpp")


@unittest.skipIf(torch is None, "torch is not here")
class StandInTest(unittest.TestCase):
    def setUp(self):
        roads = [ENGINES, os.path.join(ENGINES, "stand_in")]
        kept = dict((name, module) for name, module in sys.modules.items() if name.split(".")[0] in OWN)

        def back():
            for name in [name for name in sys.modules if name.split(".")[0] in OWN]:
                del sys.modules[name]
            sys.modules.update(kept)
            for road in roads:
                sys.path.remove(road)

        for name in kept:
            del sys.modules[name]
        sys.path[:0] = roads
        self.addCleanup(back)

    def test_the_resampling_keeps_a_tone(self):
        from torchaudio.functional import resample

        at = torch.arange(24000) / 24000.0
        made = resample(torch.sin(2 * np.pi * 440 * at)[None], 24000, 16000)
        self.assertEqual(tuple(made.shape), (1, 16000))
        wanted = torch.sin(2 * np.pi * 440 * torch.arange(16000) / 16000.0)
        self.assertLess(float((made[0, 100:-100] - wanted[100:-100]).abs().max()), 2e-3)
        self.assertIs(resample(made, 16000, 16000), made)

    def test_the_mel_filters_are_librosas(self):
        from librosa.filters import mel

        made = mel(sr=24000, n_fft=1024, n_mels=128, fmin=0, fmax=12000)
        self.assertEqual((made.shape, made.dtype), ((128, 513), np.float32))
        # Taken from librosa 0.11 for the same request.
        self.assertAlmostEqual(float(made[0, 1]), KNOWN_MEL[0], places=6)
        self.assertAlmostEqual(float(made[64].max()), KNOWN_MEL[1], places=6)
        self.assertAlmostEqual(float(made.sum()), KNOWN_MEL[2], places=3)

    def test_russian_numbers_are_put_into_words(self):
        said = str.maketrans("0123456789", "abcdefghij")  # words have no digits in them

        def num2words(number, lang, to="cardinal", case="n", gender="m"):
            return ("<%s>" % number if to == "cardinal" else "<%s-%s%s>" % (number, case, gender)).translate(said)

        sys.modules["num2words"] = types.SimpleNamespace(num2words=num2words)
        from numbers_ru import spoken

        for text, wanted in (
            ("25 декабря 2026 года в 14:30", "<25-gn> декабря <2026-gm> года в <14> <30>"),
            ("в 2025 году", "в <2025-pm> году"),
            ("в 9:05 и в 7:00", "в <9> ноль <5> и в <7> ноль ноль"),
            ("1 500 рублей", "<1500> рублей"),
            ("21%, 2 %, 11%, 3,5%", "<21> процент, <2> процента, <11> процентов, <3.5> процента"),
            ("5 ₽ и 1 руб.", "<5> рублей и <1> рубль"),
            ("№5, 3,14", "номер <5>, <3.14>"),
            ("88005553535", " ".join("<%s>" % one for one in "88005553535")),
            ("без чисел", "без чисел"),
        ):
            self.assertEqual(spoken(text), wanted.translate(said))

    def test_a_piece_cut_off_at_its_beginning_is_said_again(self):
        """[AUDIO-011] audio.cpp: with another seed, twice at most, then it is told that it did not end."""
        import engine_audiocpp

        engine = engine_audiocpp.Engine.__new__(engine_audiocpp.Engine)
        engine.rate, engine.native, told = 100, {}, []

        def said(lengths):
            def one(ask):
                told.append(ask["seed"])
                length = lengths[len(told) - 1]
                if length is None:
                    raise RuntimeError("zonos3 produced no audio")
                return np.zeros(length)
            del told[:]
            engine.said = one
            wave = engine.say({"text": "x" * 45, "seed": 7})
            return len(wave), len(told), engine.unended

        self.assertEqual(said([100]), (100, 1, False))
        self.assertEqual(said([5, None, 120]), (120, 3, False))
        self.assertEqual(len(set(told)), 3)
        self.assertEqual(said([5, 6, 7]), (7, 3, True))
        with self.assertRaises(RuntimeError):
            said([5, 6, None])
        # A sound effect is as long as was asked.
        engine.native = {"seconds": "duration_sec"}
        self.assertEqual(said([5]), (5, 1, False))

    def test_a_long_sound_is_cut_where_it_is_quiet(self):
        """[AUDIO-015] None over 28 seconds, at a pause, nothing lost or said twice."""
        from engine_audiocpp import quiet_cuts

        wave = np.ones(100 * 70, dtype=np.float32)
        wave[2300:2330] = 0
        cuts = quiet_cuts(wave, 100)
        self.assertTrue(2300 <= cuts[0][1] < 2330, cuts)
        self.assertEqual((cuts[0][0], cuts[-1][1]), (0, 7000))
        self.assertTrue(all(one[1] == after[0] for one, after in zip(cuts, cuts[1:])))
        self.assertTrue(all(end - start <= 2800 for start, end in cuts))
        self.assertEqual(quiet_cuts(wave[:900], 100), [(0, 900)])


KNOWN_MEL = (0.03355042636394501, 0.01410350389778614, 5.459415435791016)

if __name__ == "__main__":
    unittest.main()
