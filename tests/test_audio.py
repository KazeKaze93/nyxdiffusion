"""Audio: the families, the request, the sounds in the library and the routes (nyxdiffusion/audio.py)."""
import os
import shutil
import sys
import tempfile
import time
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import audio  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import KEEP_SHEETS, Library  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

# The tensors that tell each family, as ComfyUI's model detection reads them.
ACE15 = ["encoder.lyric_encoder.layers.0.input_layernorm.weight", "decoder.layers.0.self_attn_norm.weight", "decoder.proj_in.1.weight"]
FLASH = ["model.diffusion_model.embeddings.hk_music_token_pair_proj.weight", "model.diffusion_model.layers.23.refiner_key",
         "text_encoders.lm.embed_tokens.weight", "vae.output_conv.weight"]
STABLE_AUDIO = ["model.model.transformer.rotary_pos_emb.inv_freq", "model.model.to_global_embed.0.weight",
                "pretransform.model.decoder.layers.0.weight"]


class FamiliesTest(unittest.TestCase):
    def test_each_family_is_told_by_its_tensors_and_where_it_is(self):
        self.assertEqual(audio.family_of_names(ACE15), "ace_step15")
        self.assertEqual(audio.family_of_names(STABLE_AUDIO, checkpoint=True), "stable_audio")
        self.assertEqual(audio.family_of_names(FLASH, checkpoint=True), "ace_music_flash")
        self.assertIsNone(audio.family_of_names(FLASH))
        # Both of its tensors are needed: either alone is some other model.
        self.assertIsNone(audio.family_of_names(FLASH[:1] + FLASH[2:], checkpoint=True))
        self.assertIsNone(audio.family_of_names(FLASH[1:], checkpoint=True))
        # Stable Audio is a checkpoint, ACE-Step a diffusion model: each is looked for in its own folder.
        self.assertIsNone(audio.family_of_names(STABLE_AUDIO))
        self.assertIsNone(audio.family_of_names(ACE15, checkpoint=True))
        self.assertIsNone(audio.family_of_names(["model.diffusion_model.input_blocks.0.0.weight"]))


class RequestTest(unittest.TestCase):
    def test_a_song_is_brought_into_range_and_sung_without_words_when_there_are_none(self):
        made = audio.clean({"prompt": "lo-fi piano", "model": "a", "seconds": 999, "count": 500, "bpm": 9, "key": "H major",
                            "language": "ru", "meter": "3", "lyrics": "  "}, "ace_step15", seed=5)
        self.assertEqual((made["seconds"], made["count"], made["bpm"], made["seed"]), (240.0, audio.MAX_COUNT, 40, 5))
        self.assertEqual((made["key"], made["language"], made["meter"]), ("C major", "ru", "3"))
        self.assertEqual(made["lyrics"], "[Instrumental]")
        self.assertEqual(made["steps"], 8)

    def test_a_sound_has_no_song_settings(self):
        made = audio.clean({"prompt": "rain on a tin roof", "seconds": 0.2, "lyrics": "la la"}, "stable_audio", seed=1)
        self.assertEqual((made["seconds"], made["steps"]), (1.0, 50))
        for key in ("lyrics", "bpm", "key", "language", "meter"):
            self.assertNotIn(key, made)
        self.assertEqual(audio.clean({"seconds": 60}, "stable_audio")["seconds"], 47.0)

    def test_a_flash_song_plans_its_own_tune_and_is_instrumental_without_words(self):
        made = audio.clean({"prompt": "j-rock, 172 bpm", "seconds": 9999, "lyrics": " \n ", "bpm": 90, "key": "E minor",
                            "language": "ja", "meter": "3"}, "ace_music_flash", seed=7)
        self.assertEqual((made["seconds"], made["steps"], made["lyrics"]), (600.0, 15, ""))
        for key in ("bpm", "key", "language", "meter"):
            self.assertNotIn(key, made)
        self.assertEqual(audio.clean({"seconds": 1}, "ace_music_flash")["seconds"], 10.0)
        self.assertEqual(audio.clean({"lyrics": "[verse]\nhi"}, "ace_music_flash")["lyrics"], "[verse]\nhi")
        self.assertEqual(audio.clean({}, "ace_music_flash")["seconds"], 60.0)

    def test_describe_has_the_words_of_the_song(self):
        made = audio.clean({"prompt": "folk", "lyrics": "[verse]\nhello", "seed": 3}, "ace_step15")
        text = audio.describe(dict(made, model="ace.safetensors"))
        self.assertTrue(text.startswith("folk\n\n[verse]\nhello\n"))
        self.assertIn("Seed: 3", text)
        self.assertIn("Key: C major", text)


class SpeechTest(unittest.TestCase):
    def test_a_text_has_a_voice_and_no_length_or_song(self):
        made = audio.clean({"prompt": "Good evening.", "model": "VoxCPM2", "seconds": 20, "lyrics": "la", "voice": " warm \n and  slow ",
                            "sample": "abc", "count": 2}, "voxcpm2", seed=3)
        self.assertEqual(made, {"prompt": "Good evening.", "model": "VoxCPM2", "family": "voxcpm2", "voice": "warm and slow",
                                "sample": "abc", "steps": 10, "seed": 3, "count": 2})
        plain = audio.clean({"prompt": "Good evening.", "voice": " "}, "voxcpm2", seed=3)
        self.assertNotIn("voice", plain)
        self.assertNotIn("sample", plain)
        self.assertIn('Voice: "old, warm", Voice sample: abc', audio.describe(dict(made, voice="old, warm")))

    def test_an_engine_is_asked_only_for_what_it_can(self):
        """[AUDIO-006] A ready voice where there are some; no sample or words where they are not listened to."""
        body = {"prompt": "Good evening.", "voice": "warm", "sample": "abc", "speaker": "M3"}
        made = audio.clean(body, "supertonic3", seed=3)
        self.assertEqual((made["speaker"], made["steps"]), ("M3", 8))
        self.assertFalse({"voice", "sample"} & set(made))
        self.assertIn("Speaker: M3", audio.describe(made))
        self.assertEqual(audio.clean(dict(body, speaker="nobody"), "supertonic3", seed=3)["speaker"], "F1")
        self.assertNotIn("speaker", audio.clean(body, "voxcpm2", seed=3))
        for family, parts in audio.FAMILIES.items():
            if parts.get("speech"):
                self.assertTrue(set(parts) >= {"name", "folder", "hears", "told", "voices", "card"}, family)
                self.assertTrue(parts["hears"] or parts["told"] or parts["voices"], family)

    def test_no_file_of_another_model_is_taken_for_speech(self):
        self.assertIsNone(audio.family_of_names([]))
        self.assertIsNone(audio.family_of_names([], checkpoint=True))


class SoundFileTest(unittest.TestCase):
    def test_a_sound_is_written_as_flac_and_drawn(self):
        import av

        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        path = os.path.join(root, "a.flac")
        moments = np.arange(8000, dtype=np.float32) / 8000
        audio.write_sound(np.stack([np.sin(2 * np.pi * 300 * moments)] * 2), 8000, path)
        with av.open(path) as sound:
            stream = sound.streams.audio[0]
            self.assertEqual((stream.codec_context.name, stream.rate, stream.channels), ("flac", 8000, 2))
            self.assertAlmostEqual(float(sound.duration) / 1e6, 1.0, places=2)
        picture = audio.waveform(np.zeros((2, 100)), 200, 50)
        self.assertEqual(picture.size, (200, 50))

    def test_options_say_what_each_family_takes(self):
        shown = audio.options({"b.safetensors": "stable_audio", "a.safetensors": "ace_step15"})
        self.assertEqual([model["name"] for model in shown["models"]], ["a.safetensors", "b.safetensors"])
        self.assertEqual((shown["families"]["ace_step15"]["lyrics"], shown["families"]["stable_audio"]["seconds"]), (True, [1.0, 47.0]))
        self.assertEqual((shown["families"]["ace_step15"]["tune"], shown["families"]["stable_audio"]["tune"]), (True, False))
        flash = audio.options({"f.safetensors": "ace_music_flash"})["families"]["ace_music_flash"]
        self.assertEqual((flash["lyrics"], flash["tune"], flash["seconds"], flash["defaults"]), (True, False, [10.0, 600.0], {"steps": 15, "seconds": 60.0}))
        self.assertIn("E minor", shown["keys"])


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.library = Library(os.path.join(self.root, "lib"))

    def sound(self):
        path = os.path.join(self.root, "made.flac")
        with open(path, "wb") as handle:
            handle.write(b"flac")
        return path

    def test_pictures_films_and_sounds_keep_their_own_sheets(self):
        first = self.library.add_sound(self.sound(), Image.new("RGB", (8, 8)), {"prompt": "x"}, "old", {"seconds": 2, "rate": 44100, "channels": 2})
        path = self.library.sound_path(first["id"])
        self.assertEqual(first["audio"], {"seconds": 2.0, "rate": 44100, "channels": 2})
        self.assertTrue(path.endswith(".flac"))
        for number in range(KEEP_SHEETS):
            time.sleep(0.002)
            self.library.add(Image.new("RGB", (8, 8)), {"prompt": "y"}, "pictures-%d" % number)
        self.assertEqual(self.library.sound_path(first["id"]), path)
        self.assertEqual([sheet["id"] for sheet in self.library.sheets(medium="sound")], ["old"])
        self.assertNotIn("old", [sheet["id"] for sheet in self.library.sheets()])
        self.library.mark(first["id"], {"picked": True})
        self.assertEqual(self.library.tray(), [])
        for number in range(KEEP_SHEETS):
            time.sleep(0.002)
            self.library.add_sound(self.sound(), Image.new("RGB", (8, 8)), {"prompt": "z"}, "sounds-%d" % number, {"seconds": 1})
        # A picked sound survives as a picked picture does; one not picked goes with its sheet.
        self.assertEqual(self.library.sound_path(first["id"]), path)
        self.library.mark(first["id"], {"picked": False})
        self.library.add_sound(self.sound(), Image.new("RGB", (8, 8)), {"prompt": "z"}, "one-more", {"seconds": 1})
        self.assertIsNone(self.library.sound_path(first["id"]))
        self.assertFalse(os.path.exists(path))


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def works(self, host):
        return Works(host, os.path.join(self.root, "data"))

    def wait(self, works, job_id):
        for _ in range(200):
            job = works.queue.get(job_id)
            if job is not None and job.state in ("done", "failed", "cancelled"):
                return job
            time.sleep(0.02)
        self.fail("the job did not end")

    def test_a_sheet_of_sounds_is_made_and_kept_apart(self):
        works = self.works(FakeHost())
        self.assertEqual([model["family"] for model in works.answer_options()[1]["audio"]["models"]], ["chatterbox", "ace_step15", "stable_audio", "ace_music_flash", "kitten2_mini", "omnivoice", "pocket_tts", "supertonic3", "voxcpm2"])
        self.assertEqual(works.answer_audio({"model": "nothing", "prompt": "x"})[0], 400)
        self.assertEqual(works.answer_audio({"model": "fake-song.safetensors", "prompt": " "})[0], 400)
        status, answer = works.answer_audio({"model": "fake-song.safetensors", "prompt": "a calm folk song", "lyrics": "[verse]\nla",
                                             "count": 2, "seed": 9, "seconds": 30})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        sheets = works.answer_sounds()[1]["sheets"]
        self.assertEqual([sheet["id"] for sheet in sheets], [answer["sheet"]])
        sounds = sheets[0]["pictures"]
        self.assertEqual([sound["params"]["seed"] for sound in sounds], [9, 10])
        self.assertEqual(sounds[0]["params"]["lyrics"], "[verse]\nla")
        self.assertEqual(sounds[0]["audio"]["channels"], 2)
        found = works.sound_file(sounds[0]["id"])
        self.assertEqual(found[1], "audio/flac")
        self.assertTrue(os.path.isfile(found[0]))
        self.assertIsNone(works.sound_file("nothing"))
        # Not on Pick, not in the Library's search.
        self.assertEqual(works.library.sheets(), [])
        self.assertEqual(works.answer_library_search({})[1]["total"], 0)

    def said(self, works, **body):
        """One text said, waited for: its record."""
        status, answer = works.answer_audio(dict({"model": "VoxCPM2", "prompt": "Good evening."}, **body))
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        return next(sheet for sheet in works.answer_sounds()[1]["sheets"] if sheet["id"] == answer["sheet"])["pictures"][0]

    def test_a_text_is_said_in_the_voice_of_a_sound(self):
        host = FakeHost()
        works = self.works(host)
        first = self.said(works)
        self.assertIsNone(host.voice_file)
        self.assertNotIn("unended", first["params"])
        made = self.said(works, sample=first["id"], voice="cheerful", prompt="It never ends")
        self.assertEqual(host.voice_file, works.library.sound_path(first["id"]))
        self.assertEqual((made["params"]["sample"], made["params"]["voice"], made["params"]["unended"]), (first["id"], "cheerful", 1))

    def test_speech_that_cannot_be_said_is_refused_by_name(self):
        works = self.works(FakeHost())
        for body, word in (({"sample": "gone"}, "voice sample"), ({"prompt": "?! ..."}, "nothing to say"),
                           ({"prompt": "a" * (audio.MAX_SPEECH + 1)}, "longer than")):
            status, answer = works.answer_audio(dict({"model": "VoxCPM2", "prompt": "Good evening."}, **body))
            self.assertEqual(status, 400, body)
            self.assertIn(word, answer["error"])

    def test_an_engine_is_told_the_words_of_a_sample(self):
        """[AUDIO-007] Known for a sample said here, asked for with any other; a long one has none."""
        from unittest import mock

        works = self.works(FakeHost())
        first = self.said(works, prompt="The ferry leaves at nine.")
        made = self.said(works, model="OmniVoice", sample=first["id"])
        self.assertEqual(made["params"]["words"], "The ferry leaves at nine.")
        self.assertEqual(self.said(works, model="OmniVoice", sample=first["id"], words=" My \n words ")["params"]["words"], "My words")
        self.assertNotIn("words", self.said(works, sample=first["id"], words="none wanted")["params"])
        with mock.patch.object(works, "_voice_of", return_value=("a file", 31.0)):
            status, answer = works.answer_audio({"model": "OmniVoice", "prompt": "Well.", "sample": first["id"]})
            self.assertEqual((status, "30 seconds at most" in answer["error"]), (400, True))
            request = {"family": "qwen3tts_sample", "sample": first["id"], "words": "all of them"}
            self.assertEqual((works._words_of(request), "words" in request), ("", False))
        with mock.patch.object(works.library, "get", return_value=dict(first, params={"family": "stable_audio", "prompt": "a hum"})):
            self.assertIn("Write what is said", works._words_of({"family": "omnivoice", "sample": first["id"]}))
            self.assertEqual(works._words_of({"family": "omnivoice", "sample": first["id"], "words": "la"}), "")
            self.assertEqual(works._words_of({"family": "qwen3tts_sample", "sample": first["id"]}), "")
        self.assertIn("choose one", works._words_of({"family": "qwen3tts_sample"}))
        self.assertEqual([works._words_of({"family": family}) for family in ("omnivoice", "qwen3tts", "voxcpm2")], ["", "", ""])

    def test_the_language_goes_to_the_engines_that_are_told_it(self):
        """[AUDIO-008] Named, by the voice, or by the text; a text in letters the engine does not read is refused."""
        works = self.works(FakeHost())
        first = self.said(works)
        for body, language, known in (({"model": "Chatterbox", "sample": first["id"], "prompt": "Das ist der Abend und ich bin nicht müde."}, None, "de"),
                                      ({"model": "Chatterbox", "sample": first["id"], "language": "sv"}, "sv", "sv"),
                                      ({"model": "Chatterbox", "sample": first["id"], "language": "ru"}, None, "en"),
                                      ({"model": "KittenTTS 2 Mini", "speaker": "Natasha", "language": "de", "prompt": "Добрый вечер."}, None, "ru"),
                                      ({"model": "KittenTTS 2 Mini", "speaker": "Greta", "prompt": "Berlin"}, None, "de")):
            made = self.said(works, **body)["params"]
            self.assertEqual((made.get("language"), audio.tongue(made)), (language, known), body)
        for body, words in (({"model": "Chatterbox"}, "choose one"),
                            ({"model": "Chatterbox", "sample": first["id"], "prompt": "Добрый вечер."}, "choose another model"),
                            ({"model": "KittenTTS 2 Mini", "speaker": "Greta", "prompt": "Добрый вечер."}, "choose another voice"),
                            ({"model": "PocketTTS", "prompt": "你好。"}, "choose another model")):
            status, answer = works.answer_audio(dict({"prompt": "Good evening."}, **body))
            self.assertEqual((status, words in answer["error"]), (400, True), answer)
        # A ready voice gives way to a sample.
        self.assertEqual(self.said(works, model="PocketTTS", speaker="paul")["params"]["speaker"], "paul")
        self.assertNotIn("speaker", self.said(works, model="PocketTTS", speaker="paul", sample=first["id"])["params"])

    def test_a_language_is_guessed_by_the_text(self):
        """[AUDIO-009] By letters, short words and the letters only some languages have; else the usual one."""
        from nyxdiffusion.speech_language import language_of, written

        among = ["en", "ru", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "nl", "pl", "sv", "da", "fi", "tr", "hi", "ar", "el"]
        for text, code in (("Dr. Smith paid $49.99 on March 3rd.", "en"), ("Открой папку NyxDiffusion и запусти ComfyUI.", "ru"),
                           ("今天天气很好。", "zh"), ("今日は天気がいいので散歩したい。", "ja"), ("오늘은 날씨가 좋아요.", "ko"), ("Wir gehen heute an den Strand.", "de"),
                           ("Nous allons à la plage avec des amis.", "fr"), ("Mañana iremos a la playa con los amigos.", "es"),
                           ("Domani andremo al mare con gli amici.", "it"), ("Amanhã vamos à praia com os amigos.", "pt"), ("Morgen gaan we naar het strand.", "nl"),
                           ("Jutro pojedziemy nad morze z przyjaciółmi.", "pl"), ("I morgon åker vi till stranden med våra vänner.", "sv"),
                           ("Yarın arkadaşlarla sahile gideceğiz.", "tr"), ("आज मौसम अच्छा है।", "hi"), ("الطقس جميل اليوم.", "ar"), ("Αύριο θα πάμε στην παραλία.", "el"),
                           ("Huomenna menemme rannalle ja se on hyvä.", "fi"), ("2026", "en"), ("", "en")):
            self.assertEqual(language_of(text, among), code, text)
        self.assertEqual(language_of("Добрый вечер", ["en", "de"]), "en")
        self.assertEqual((written("Привіт, як її справи?"), written("Hello"), written("The word Да, said twice")), ("uk", None, None))

    def test_a_sound_is_put_on_a_film(self):
        import av

        works = self.works(FakeHost())
        _status, asked = works.answer_video({"prompt": "circles", "model": "fake-video.safetensors", "seconds": 1, "seed": 2,
                                             "width": 640, "height": 640})
        self.assertEqual(self.wait(works, asked["job"]["id"]).state, "done")
        _status, heard = works.answer_audio({"model": "fake-sounds.safetensors", "prompt": "a hum", "seed": 3})
        self.assertEqual(self.wait(works, heard["job"]["id"]).state, "done")
        film = works.answer_videos()[1]["sheets"][0]["pictures"][0]
        sound = works.answer_sounds()[1]["sheets"][0]["pictures"][0]
        self.assertEqual(works.answer_video_sound({"id": film["id"], "sound": "nothing"})[0], 404)
        self.assertEqual(works.answer_video_sound({"id": sound["id"], "sound": sound["id"]})[0], 404)
        status, answer = works.answer_video_sound({"id": film["id"], "sound": sound["id"]})
        self.assertEqual(status, 200)
        made = answer["film"]
        self.assertEqual((made["sheet"], made["params"]["sound_of"], made["video"]["sound"]), (film["sheet"], sound["id"], True))
        with av.open(works.library.video_path(made["id"])) as opened:
            self.assertEqual(sorted(stream.type for stream in opened.streams), ["audio", "video"])
        self.assertEqual(len(works.answer_videos()[1]["sheets"][0]["pictures"]), 2)

    def test_a_host_without_audio_models_says_so(self):
        host = FakeHost()
        host.sounds = False
        works = self.works(host)
        self.assertEqual(works.answer_options()[1]["audio"]["models"], [])
        self.assertEqual(works.answer_audio({"model": "x", "prompt": "y"})[0], 400)


if __name__ == "__main__":
    unittest.main()
