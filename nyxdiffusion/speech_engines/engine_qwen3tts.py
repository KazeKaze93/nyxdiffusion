"""Qwen3-TTS (Alibaba Qwen) on NyxDiffusion's torch: on an NVIDIA card by faster-qwen3-tts, elsewhere
by the package itself. The builds of it differ in what they are told: a ready voice, or the voice
of a sample."""

import re

import torch
from numbers_ru import spoken
from sound import sample

SECOND = 12.5  # tokens in a second of sound
MOST = 1400    # tokens of a piece, a sample and the text fitting in beside them
# The languages told by their letters alone; the rest the model hears by itself.
LETTERS = (("Japanese", "[\u3040-\u30ff]"), ("Korean", "[\uac00-\ud7af]"), ("Chinese", "[\u4e00-\u9fff]"), ("Russian", "[\u0400-\u04ff]"))


def told_by_letters(text):
    return next((name for name, letters in LETTERS if re.search(letters, text)), "Auto")


class Engine(object):
    def __init__(self, folder, device):
        self.fast = device.startswith("cuda")
        if self.fast:
            from faster_qwen3_tts import FasterQwen3TTS

            self.model = FasterQwen3TTS.from_pretrained(folder, device=device, dtype=torch.bfloat16, local_files_only=True)
            self.whole = self.model.model
        else:
            from qwen_tts import Qwen3TTSModel

            self.model = self.whole = Qwen3TTSModel.from_pretrained(folder, device_map=device, dtype=torch.float32, attn_implementation="sdpa")
        self.rate, self.unended = 24000, False
        self.heard = (None, None)

    def voice(self, path, words):
        """The voice of a sample, listened to once for all the pieces of a text."""
        if self.heard[0] != (path, words):
            made = self.whole.create_voice_clone_prompt(ref_audio=sample(path), ref_text=words or None, x_vector_only_mode=not words)
            self.heard = ((path, words), made)
        return self.heard[1]

    def say(self, ask):
        language = told_by_letters(ask["text"])
        text = spoken(ask["text"]) if language == "Russian" else ask["text"]
        # The model may not find its end: then it is cut.
        most = min(MOST, int(SECOND * (8 + len(text) * 0.35)))
        if ask["sample"]:
            # Words in another language than the text's spoil its reading: the voice alone is taken then.
            words = ask["words"] if told_by_letters(ask["words"]) == language else ""
            made, self.rate = self.model.generate_voice_clone(text, language=language, voice_clone_prompt=self.voice(ask["sample"], words),
                                                              max_new_tokens=most)
        else:
            made, self.rate = self.model.generate_custom_voice(text, speaker=ask["speaker"], language=language, instruct=ask["voice"] or None,
                                                               max_new_tokens=most)
        self.unended = len(made[0]) >= (most - 2) / SECOND * self.rate
        return made[0]
