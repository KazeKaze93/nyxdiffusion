"""Audio: the families, the request, the sounds in the library and the routes (nyxdiffusion/audio.py)."""
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import audio  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.jobs import Job  # noqa: E402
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

    def test_ace_step_in_one_file_is_known_among_the_checkpoints(self):
        """[AUDIO-023] ace_step_1.5_turbo_aio: its text encoders and VAE are inside, and all have to be."""
        model = ["model.diffusion_model." + name for name in ACE15]
        inside = ["text_encoders.qwen3_06b.transformer.model.norm.weight", "vae.decoder.layers.0.weight_v"]
        self.assertEqual(audio.family_of_names(model + inside, checkpoint=True), "ace_step15")
        for lacking in (model, model + inside[:1], model + inside[1:]):
            self.assertIsNone(audio.family_of_names(lacking, checkpoint=True))


    def test_stable_audio_3_is_told_from_open_and_by_its_size(self):
        """[AUDIO-031] It has every tensor Open is told by: it passed for it, and would have made noise. A size not known is not guessed."""
        def header(wide):
            return dict([(name, {"shape": [wide, 768]}) for name in STABLE_AUDIO] + [("model.model.transformer.global_cond_embedder.0.weight", {"shape": [wide, wide]})])
        for name, wide, family in (("stable_audio_3_medium.safetensors", 1536, "stable_audio3"), ("sub/stable_audio_3_medium_base.safetensors", 1536, "stable_audio3_base"),
                                   ("Stable-Audio-3-Small-SFX.safetensors", 1024, "stable_audio3_small"), ("sa3 small music base.safetensors", 1024, "stable_audio3_small_base"),
                                   ("base/bassline.safetensors", 1024, "stable_audio3_small"), ("stable_audio_3_large.safetensors", 2048, None)):
            self.assertEqual((audio.family_of(name, header(wide), checkpoint=True), audio.family_of(name, header(wide))), (family, None), name)
        self.assertEqual(audio.family_of("stable_audio_open_base.safetensors", STABLE_AUDIO, checkpoint=True), "stable_audio")

    def test_the_base_of_stable_audio_3_is_guided(self):
        """[AUDIO-032] 8 steps without guidance for the distilled, 50 with CFG 7 for the Base; the length each was made for."""
        for family, steps, cfg, longest in (("stable_audio3", 8, 1.0, 380.0), ("stable_audio3_base", 50, 7.0, 380.0), ("stable_audio3_small", 8, 1.0, 120.0), ("stable_audio3_small_base", 50, 7.0, 120.0)):
            made = audio.clean({"prompt": "rain", "seconds": 9999, "lyrics": "la"}, family, seed=1)
            self.assertEqual((made["steps"], audio.FAMILIES[family]["cfg"], made["seconds"], "lyrics" in made), (steps, cfg, longest, False), family)


    def test_the_base_and_sft_of_ace_step_are_guided(self):
        """[AUDIO-052] They share the tensors of the turbo and passed for it: 8 steps without guidance, where their authors count on 50 with CFG 7."""
        for name, family in (("acestep_v1.5_base.safetensors", "ace_step15_base"), ("acestep_v1.5_xl_sft_bf16.safetensors", "ace_step15_base"), ("sub/acestep_v1.5_xl_base_bf16.safetensors", "ace_step15_base"),
                             ("acestep_v1.5_turbo.safetensors", "ace_step15"), ("acestep_v1.5_xl_sft_turbo_merge.safetensors", "ace_step15"), ("base/my song model.safetensors", "ace_step15")):
            self.assertEqual(audio.family_of(name, ACE15), family, name)
        made = audio.clean({"prompt": "folk", "lyrics": "la", "bpm": 90}, "ace_step15_base", seed=1)
        self.assertEqual((made["steps"], made["bpm"], made["lyrics"], audio.FAMILIES["ace_step15_base"]["cfg"], audio.FAMILIES["ace_step15_base"]["shift"]), (50, 90, "la", 7.0, 3.0))
        self.assertEqual((audio.clean({"prompt": "folk"}, "ace_step15")["steps"], audio.FAMILIES["ace_step15"]["cfg"]), (8, 1.0))
        shown = audio.options({"b.safetensors": "ace_step15_base"})["families"]["ace_step15_base"]
        self.assertEqual((shown["tune"], shown["lyrics"], shown["defaults"]["steps"]), (True, True, 50))

    def test_the_song_models_are_told_where_they_lie(self):
        """[AUDIO-033] MiniMax Music 3 is a diffusion model with parts beside it, YuE2 one checkpoint with all inside; a part of either is not a model."""
        minimax = ["cond_layer_logits", "latent_conditioners.0.weight", "diffusion_transformer.transformer.project_in.weight"]
        yue = ["model.diffusion_model." + name for name in ("vae2llm.weight", "llm2vae.weight", "latent_pos_embed.pe")]
        for names, checkpoint, family in ((minimax, False, "minimax_music3"), (yue, True, "yue2")):
            self.assertEqual((audio.family_of("x.safetensors", names, checkpoint), audio.family_of("x.safetensors", names, not checkpoint)), (family, None))
            for lacking in range(len(names)):
                self.assertIsNone(audio.family_of("x.safetensors", names[:lacking] + names[lacking + 1:], checkpoint))

    def test_a_sound_is_as_long_as_asked(self):
        """[AUDIO-034] From the length asked to the file: a latent counted for 2048 samples a step, a model of 4096."""
        import av
        import torch

        from nyxdiffusion import comfy

        family = next(name for name, parts in audio.FAMILIES.items() if parts.get("graph") == "stable_audio3")
        core, extras = mock.MagicMock(), mock.MagicMock()

        def empty(seconds, _count):
            return ({"samples": torch.zeros(1, 64, round(seconds * 44100 / 2048 / 2) * 2), "type": "audio", "downscale_ratio_temporal": 2048},)

        def fitted(_model, samples, _spacial=None, temporal=None):
            return samples if temporal is None else torch.zeros(1, 256, max(1, round(samples.shape[2] * temporal / 4096)))

        extras.nodes_audio.EmptyLatentAudio.execute = empty
        extras.nodes_audio.VAEDecodeAudio.execute = lambda _vae, made: ({"waveform": torch.zeros(1, 2, made["samples"].shape[2] * 4096), "sample_rate": 44100},)
        core.sample.fix_empty_latent_channels = fitted
        core.model_management.intermediate_device.return_value = "cpu"
        core.samplers.CFGGuider.return_value.sample.side_effect = lambda _noise, samples, *_, **__: samples
        core.samplers.calculate_sigmas().cpu().shape = (9,)
        host = object.__new__(comfy.ComfyHost)
        host._audio_models = lambda *_: (mock.MagicMock(),) * 3
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        path = os.path.join(folder, "made.flac")
        for seconds in (1.0, 7.3, 30.0):
            with mock.patch.dict(sys.modules, {"comfy": core, "comfy.sample": core.sample, "comfy.samplers": core.samplers, "comfy.model_management": core.model_management,
                                               "comfy_extras": extras, "comfy_extras.nodes_custom_sampler": extras.nodes_custom_sampler, "nodes": mock.MagicMock()}):
                made = host._made_sound({"family": family, "model": "x", "prompt": "rain", "seconds": seconds, "steps": 8, "seed": 1}, path)
            with av.open(path) as kept:
                rate = kept.streams.audio[0].rate
                written = sum(frame.samples for frame in kept.decode(audio=0)) / float(rate)
            # To the nearest step of the empty latent, two of its 2048 samples.
            self.assertAlmostEqual(written, seconds, delta=4096 / 44100)
            self.assertAlmostEqual(made["seconds"], written, delta=0.01)

    def test_the_count_of_an_empty_sound_reaches_the_core(self):
        """[AUDIO-034] The empty sound says for which model its length is counted; not passed on, a sound of Stable Audio 3 came out twice as long."""
        from nyxdiffusion import comfy

        for more, wanted in (({"downscale_ratio_temporal": 2048}, (None, 2048)), ({}, (None, None)), ({"downscale_ratio_spacial": 8}, (8, None))):
            seen, core, extras = [], mock.MagicMock(), mock.MagicMock()

            def fitted(_model, samples, spacial=None, temporal=None):
                seen.append((spacial, temporal))
                return samples

            core.sample.fix_empty_latent_channels = fitted
            with mock.patch.dict(sys.modules, {"comfy": core, "comfy.sample": core.sample, "comfy.samplers": core.samplers, "comfy.model_management": core.model_management,
                                               "comfy_extras": extras, "comfy_extras.nodes_custom_sampler": extras.nodes_custom_sampler}):
                core.samplers.calculate_sigmas().cpu().shape = (9,)
                made = object.__new__(comfy.ComfyHost)._sampled(mock.MagicMock(), [], [], dict({"samples": mock.MagicMock(), "type": "audio"}, **more), {"cfg": 1.0, "sampler": "lcm", "scheduler": "simple"}, 8, 1)
            self.assertEqual((seen, made["type"]), ([wanted], "audio"))

    def test_songs_without_words_and_in_other_languages(self):
        """[AUDIO-029] No words: an instrumental, told by its tag. Words and a style in a language not named by the authors are taken as they are."""
        for family, longest in (("minimax_music3", 300.0), ("yue2", 360.0)):
            self.assertEqual(audio.clean({"prompt": "folk", "lyrics": " \n"}, family)["lyrics"], "[Instrumental]")
            made = audio.clean({"prompt": "\u043d\u0430\u0440\u043e\u0434\u043d\u0430\u044f", "lyrics": "[verse]\n\u043b\u0430", "seconds": 9999, "bpm": 90}, family)
            self.assertEqual((made["lyrics"], made["seconds"], "bpm" in made, audio.unspoken(made)), ("[verse]\n\u043b\u0430", longest, False, False))
        shown = audio.options({"y": "yue2", "m": "minimax_music3"})["families"]
        self.assertEqual((shown["yue2"]["sings"], shown["minimax_music3"]["sings"], shown["yue2"]["speaks"]), (["en", "zh"], [], []))

    def test_only_the_model_that_sings_without_words_says_so(self):
        """[AUDIO-035] YuE2 asked for an instrumental sang words of its own each time, and the page promised one."""
        shown = audio.options({"y": "yue2", "m": "minimax_music3", "a": "ace_step15"})["families"]
        self.assertEqual([name for name, family in sorted(shown.items()) if family["alwaysSings"]], ["yue2"])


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
        # [AUDIO-051] Louder than a file can hold: quieter as a whole, its tops as they were. Of 1.3
        # 44 samples of 100 were flat. What fits is not touched.
        for peak, kept in ((1.3, 0.98), (1.0, 1.0), (0.5, 0.5)):
            wave = peak * np.sin(2 * np.pi * 300 * moments)
            audio.write_sound(wave, 8000, path)
            with av.open(path) as sound:
                heard = np.concatenate([frame.to_ndarray().ravel() for frame in sound.decode(audio=0)]) / 32767.0
            self.assertLess(np.abs(heard - wave / np.abs(wave).max() * kept).max(), 0.002, peak)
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
        # [LIB-015] A sound can not be marked as kept on its station, so none is deleted by itself.
        self.library.mark(first["id"], {"picked": False})
        self.library.add_sound(self.sound(), Image.new("RGB", (8, 8)), {"prompt": "z"}, "one-more", {"seconds": 1})
        self.assertEqual(self.library.sound_path(first["id"]), path)
        self.assertEqual({sheet["deletable"] for sheet in self.library.sheets(medium="sound")}, {0})


class SubtitlesTest(unittest.TestCase):
    """[AUDIO-014] nyxdiffusion/subtitles.py: words with times into lines."""

    def lines(self, text, words=None, pace=0.3):
        from nyxdiffusion import subtitles

        said = words or [[n * pace, n * pace + pace * 0.9, one] for n, one in enumerate(re.findall(r"[\w'-]+", text))]
        return subtitles.lines(text, said)

    def test_signs_and_figures_are_kept_and_a_pause_or_a_sentence_ends_a_line(self):
        made = self.lines("At 14:30, Dr. Smith came. He sat - and said: “No!” Then he left",
                          [[0, .2, "At"], [.2, .6, "14:30"], [.6, .8, "Dr"], [.8, 1, "Smith"], [1, 1.3, "came"], [1.4, 1.5, "He"], [1.5, 1.7, "sat"], [1.7, 1.8, "and"],
                           [1.8, 2, "said"], [2, 2.4, "No"], [4, 4.2, "Then"], [4.2, 4.3, "he"], [4.3, 4.6, "left"]])
        self.assertEqual([one["text"] for one in made], ["At 14:30, Dr. Smith came.", "He sat - and said: “No!”", "Then he left"])
        self.assertEqual((made[1]["from"], made[1]["to"], made[2]), (1.4, 2.7, {"from": 4, "to": 5.0, "text": "Then he left"}))

    def test_no_line_is_too_long_or_lies_over_the_next(self):
        text = "the long road went on and on over the hills, past the old mill and the empty farm where nobody had lived for years " * 4
        made = self.lines(text)
        self.assertTrue(all(len(one["text"]) <= 84 and one["to"] - one["from"] <= 6.5 for one in made), made)
        self.assertEqual(" ".join(one["text"] for one in made), text.strip())
        self.assertTrue(all(one["to"] <= after["from"] for one, after in zip(made, made[1:])))

    def test_a_long_sentence_is_parted_evenly_and_at_a_comma(self):
        made = self.lines("The lighthouse stood at the very edge of the cape, and in the evenings its light was seen for thirty miles. He came up twice.")
        self.assertEqual([one["text"] for one in made], ["The lighthouse stood at the very edge of the cape,", "and in the evenings its light was seen for thirty miles.", "He came up twice."])

    def test_a_quote_opened_goes_with_what_is_quoted(self):
        made = self.lines('It was torn. "Thank you for the light," he said.')
        self.assertEqual([one["text"] for one in made], ["It was torn.", '"Thank you for the light," he said.'])

    def test_signs_without_spaces_and_a_word_written_otherwise(self):
        made = self.lines("今天天气很好，我们去散步吧。" * 5, [[n * .2, n * .2 + .2, one] for n, one in enumerate("今天天气很好我们去散步吧" * 5)])
        self.assertEqual([one["text"] for one in made], ["今天天气很好，我们去散步吧。"] * 5)
        made = self.lines("It cost $5 today.", [[0, .2, "It"], [.2, .4, "cost"], [.4, .9, "five"], [.9, 1.2, "today"]])
        self.assertEqual([(one["text"], one["from"]) for one in made], [("It cost $5 today.", 0)])
        self.assertEqual(self.lines("", [[0, 1, "x"]]), [])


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
        self.assertEqual([model["family"] for model in works.answer_options()[1]["audio"]["models"]], ["chatterbox", "ace_step15", "stable_audio", "ace_music_flash", "kitten2_mini", "moss_soundeffect", "omnivoice", "pocket_tts", "supertonic3", "voxcpm2"])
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

    def test_an_engine_of_its_own_says_which_seeds_it_takes(self):
        """[GEN-093] Those that run apart cut a larger seed short: it is refused, not changed."""
        works = self.works(FakeHost())
        body = {"model": "OmniVoice", "prompt": "Good evening."}
        apart = [name for name, family in works.host.audio_models().items() if audio.FAMILIES[family].get("apart")]
        self.assertTrue(apart)
        for name in apart:
            self.assertEqual(works.answer_audio(dict(body, model=name, seed=2 ** 32)), (400, {"error": "This model takes seeds up to 4294967295."}))
            self.assertNotEqual(works.answer_audio(dict(body, model=name, seed=2 ** 32 - 1))[1].get("error"), "This model takes seeds up to 4294967295.")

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

    def test_a_voice_in_use_is_not_thrown_away_with_the_old_drafts(self):
        """[AUDIO-017] Twelve sheets later the sample was gone and the next text was refused; [LIB-015] now no
        sound goes by itself."""
        from nyxdiffusion.library import KEEP_SHEETS

        works = self.works(FakeHost())
        first, other = self.said(works), self.said(works)
        for _ in range(KEEP_SHEETS + 1):
            self.said(works, sample=first["id"])
        self.assertIsNotNone(works.library.sound_path(first["id"]))
        self.assertIsNotNone(works.library.sound_path(other["id"]))
        self.assertNotIn(first["id"], [one for sheet in works.answer_sounds()[1]["sheets"] for one in sheet["deletes"]])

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

    def test_a_job_that_starts_waits_for_what_is_being_listened_to(self):
        """[AUDIO-019] A picture asked for ended "Write down what is said" half-way, and the page blamed the memory."""
        from nyxdiffusion import comfy

        host = object.__new__(comfy.ComfyHost)
        host._turn = threading.RLock()
        listens, heard, done = threading.Event(), threading.Event(), []

        class Speaker(object):
            closed = False

            def close(self):
                done.append("closed after it was heard" if heard.is_set() else "killed")
                self.closed = True
        speaker = host._speaker = Speaker()

        def listen():
            with host._turn:  # as words_in holds it (_here)
                listens.set()
                time.sleep(0.3)
                if not speaker.closed:
                    heard.set()
        thread = threading.Thread(target=listen)
        thread.start()
        listens.wait(60)
        host.rest()
        thread.join(60)
        self.assertEqual(done, ["closed after it was heard"])
        self.assertIsNone(host._speaker)
        # The engine as it ends waits for nobody.
        speaker = host._speaker = Speaker()
        listens.clear(), heard.clear()
        thread = threading.Thread(target=listen)
        thread.start()
        listens.wait(60)
        host.rest(wait=False)
        thread.join(60)
        self.assertEqual(done[1:], ["killed"])

    def test_a_job_that_waits_for_what_is_listened_to_can_be_cancelled(self):
        """[AUDIO-050] Its Cancel took effect only when the listening had ended, up to half an hour later."""
        from nyxdiffusion import comfy

        host = object.__new__(comfy.ComfyHost)
        host._turn, host._speaker = threading.RLock(), None
        listens, over = threading.Event(), threading.Event()

        def listen():
            with host._turn:  # as words_in holds it (_here)
                listens.set()
                over.wait(180)  # longer than the waits for what it holds up
        listening = threading.Thread(target=listen)
        listening.start()
        self.addCleanup(listening.join, 5)
        self.addCleanup(over.set)
        self.assertTrue(listens.wait(60))
        works, ran = self.works(FakeHost()), []
        works.host.rest = host.rest  # a picture or a film waits before it begins, a sound at its own pass
        works._run_kind = lambda job: ran.append((job.kind, host._here(lambda: "made", lambda: job.stop)))
        for kind, wanted in (("sheet", []), ("audio", [("audio", None)])):
            ran[:] = []
            job = Job(kind, {}, 1)
            waiting = threading.Thread(target=works._run, args=(job,))
            waiting.start()
            waiting.join(0.5)
            self.assertTrue(waiting.is_alive(), kind)  # it does wait
            job.stop = True
            waiting.join(60)
            ended = not waiting.is_alive()
            if not ended:
                over.set()
                waiting.join(60)
            self.assertTrue(ended, kind)
            self.assertEqual(ran, wanted)
            self.assertFalse(over.is_set())

    def test_what_listened_in_the_middle_of_a_job_leaves_the_card_to_it(self):
        """[AUDIO-021] Asked between two pictures of a job, it stayed on the card beside the rest of them."""
        from nyxdiffusion import comfy

        closed = []

        class Speaker(object):
            def ready(self, stopped):
                pass

            def hear(self, path, stopped):
                return {"text": "Hello."}

            def close(self):
                closed.append(True)
        host = object.__new__(comfy.ComfyHost)
        host._turn, host._speaker = threading.RLock(), Speaker()
        host._speaker_of = lambda family: host._speaker
        host._on_queue = lambda work, stopped: work()
        self.assertEqual((host.words_in("a.wav"), closed), ({"text": "Hello."}, []))  # nothing is made: ready for the next one
        works, seen = self.works(FakeHost()), []
        works._run_kind = lambda job: seen.append(works.host.drawing)
        for kind in ("sheet", "audio", "video"):
            works._run(Job(kind, {}, 1))
        self.assertEqual((seen, works.host.drawing), ([True, False, True], False))
        host.drawing = True
        self.assertEqual((host.words_in("a.wav"), closed), ({"text": "Hello."}, [True]))
        self.assertIsNone(host._speaker)

    def test_words_too_long_for_a_song_are_refused(self):
        """[AUDIO-020] They were cut at 4000 characters in silence, in the middle of a word."""
        works = self.works(FakeHost())
        whole = "la " * 1333 + "l"
        self.assertEqual(len(whole), audio.MAX_TEXT)
        base = {"model": "fake-song.safetensors", "prompt": "a calm song", "lyrics": whole, "count": 1}
        status, answer = works.answer_audio(dict(base, lyrics=whole + "a"))
        self.assertEqual((status, answer), (400, {"error": "The words of the song are longer than 4000 characters: shorten them."}))
        status, answer = works.answer_audio(dict(base, prompt=whole + "a"))
        self.assertEqual((status, answer), (400, {"error": "The description is longer than 4000 characters: shorten it."}))
        # What is made with them is what was asked for, to the last letter.
        self.assertEqual(works.answer_audio(base)[0], 200)
        self.assertEqual(audio.clean(base, "ace_step15")["lyrics"], whole)
        self.assertEqual(audio.options({}, False)["mostText"], audio.MAX_TEXT)

    def test_what_is_said_is_written_down_as_subtitles(self):
        """[AUDIO-012] A line for a sentence, the times the sound's; refused where there is nothing to do it with, or nothing to hear."""
        host = FakeHost()
        works = self.works(host)
        first = self.said(works)
        status, answer = works.answer_words({"id": first["id"]})
        self.assertEqual((status, answer["language"]), (200, "English"))
        self.assertEqual([one["text"] for one in answer["lines"]], ["The ferry leaves at nine.", "Bring a warm coat."])
        self.assertEqual((answer["lines"][0]["from"], answer["lines"][0]["to"], answer["lines"][1]["from"]), (0.0, 0.1, 0.1))
        self.assertIn("no longer in the library", works.answer_words({"id": "gone"})[1]["error"])
        self.assertEqual(works.answer_words(None)[0], 400)
        self.assertNotIn("upTo", answer)
        # [AUDIO-040] Of a sound of more than half an hour only the beginning is listened to, and that is told.
        works._voice_of = lambda voice, own=works._voice_of: (own(voice)[0], 1801.0)
        self.assertEqual(works.answer_words({"id": first["id"]})[1]["upTo"], 1800)
        del works._voice_of
        host.words_in = lambda path: {"text": " ", "language": "", "words": []}
        self.assertIn("Nothing is said", works.answer_words({"id": first["id"]})[1]["error"])
        host.sounds = False
        self.assertIn("Optional models", works.answer_words({"id": first["id"]})[1]["error"])

    def test_a_sound_told_in_a_language_the_model_does_not_know_is_refused(self):
        """[AUDIO-013]"""
        works = self.works(FakeHost())
        status, answer = works.answer_audio({"model": "MOSS-SoundEffect v2", "prompt": "дождь по крыше"})
        self.assertEqual((status, "English and Chinese" in answer["error"]), (400, True))
        made = self.said(works, model="MOSS-SoundEffect v2", prompt="rain", seconds=99, steps=20)["params"]
        self.assertEqual((made["seconds"], made["steps"]), (30.0, 20))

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
