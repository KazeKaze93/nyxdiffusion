"""Speech: a text said aloud by Supertonic 3 (Supertone; the code MIT, the weights OpenRAIL-M) in
31 languages, by one of ten ready voices. Its four networks are ONNX files and run on the
processor, faster than the speech lasts; the graphics card is not touched.

The way of the authors' own example (supertone-inc/supertonic, py/helper.py), written again. What
is different here: the seed decides the voice's noise, a sign the model does not know is left out
(the example hands it on as -1), nothing English is put into other languages, and a long text is
cut and made even as with every engine (speech.py). The language is not asked for: heard by a
recogniser in seven languages, the speech is as clear as with it named.

How: one network tells how long the text takes, one reads it, one draws the sound's latents out of
noise in a few steps, the last makes 44.1 kHz sound of them. The files (FILES, from WHERE) go into
a folder of their own in the models' `speech`. Nothing is downloaded here."""

import json
import os
import re
import unicodedata
from typing import Any, Callable, Dict, Iterable, List, Optional

import numpy as np
import torch

from .speech import evened, pieces

NAME = "Supertonic 3"
WHERE = "Supertone/supertonic-3"
VOICES = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]
NETWORKS = ("duration_predictor", "text_encoder", "vector_estimator", "vocoder")
FILES = tuple("onnx/%s.onnx" % name for name in NETWORKS) + ("onnx/tts.json", "onnx/unicode_indexer.json") + tuple(
    "voice_styles/%s.json" % name for name in VOICES)

PIECE, SHORT = 300, 120  # the most characters said in one go; Japanese and Korean say more with fewer
LANGUAGE = "na"      # the model hears the language by the text itself, as well as when it is named
SPEED = 1.05         # the authors' own pace

# Signs the model was not taught, by those it was.
SIGNS = {"–": "-", "‑": "-", "—": "-", "−": "-", "“": '"', "”": '"', "„": '"', "‘": "'", "’": "'", "´": "'", "`": "'", "…": "..."}


def folder_in(folders):
    # type: (Iterable[str]) -> Optional[str]
    """The first of the folders, or of the folders in them, with all the files of the model."""
    for folder in folders:
        inner = []
        if os.path.isdir(folder):
            inner = sorted(os.path.join(folder, name) for name in os.listdir(folder) if os.path.isdir(os.path.join(folder, name)))
        for one in [folder] + inner:
            if all(os.path.isfile(os.path.join(one, name)) for name in FILES):
                return one
    return None


def readable(text, known):
    # type: (str, Callable[[str], bool]) -> str
    """The text in signs the model knows: letters apart from their marks, as it was taught them, and
    a space in place of what it does not know."""
    text = "".join(SIGNS.get(one, one) for one in text)
    # Taken apart, the sign of a number would be the word "no".
    russian = re.search(r"[а-яА-Я]", text)
    text = re.sub(r"№\s*", "номер " if russian else "number ", text)
    text = re.sub(r"\s*₽", " рублей" if russian else " rubles", text)  # and this one it does not know
    text = "".join(one if known(one) else " " for one in unicodedata.normalize("NFKD", text))
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r" ([,.!?;:])", r"\1", text).strip()
    if text and re.search(r"\w[\u0300-\u036f]*$", text):  # a letter, with its mark apart
        text += "."  # the end of a sentence without its sign is swallowed
    return text


class Speaker(object):
    def __init__(self, folder):
        # type: (str) -> None
        import onnxruntime

        def told(name):
            with open(os.path.join(folder, *name.split("/")), encoding="utf-8") as opened:
                return json.load(opened)

        config = told("onnx/tts.json")
        self.signs = told("onnx/unicode_indexer.json")  # type: List[int]
        self.rate = int(config["ae"]["sample_rate"])
        self.step = int(config["ae"]["base_chunk_size"]) * int(config["ttl"]["chunk_compress_factor"])  # samples in one latent
        self.size = int(config["ttl"]["latent_dim"]) * int(config["ttl"]["chunk_compress_factor"])
        chosen = onnxruntime.SessionOptions()
        chosen.log_severity_level = 3
        self.length, self.reader, self.drawer, self.sound = [
            onnxruntime.InferenceSession(os.path.join(folder, "onnx", name + ".onnx"), chosen, providers=["CPUExecutionProvider"])
            for name in NETWORKS]
        self.voices = {}
        for name in VOICES:
            style = told("voice_styles/%s.json" % name)
            self.voices[name] = tuple(np.array(style[part]["data"], dtype=np.float32).reshape([1] + list(style[part]["dims"][1:]))
                                      for part in ("style_ttl", "style_dp"))

    def knows(self, sign):
        # type: (str) -> bool
        return ord(sign) < len(self.signs) and self.signs[ord(sign)] >= 0

    def _said(self, text, voice, steps, noise, stopped):
        """One piece, [samples]; None when it was stopped."""
        style, pace = self.voices[voice]
        tokens = np.array([[self.signs[ord(sign)] for sign in "<%s>%s</%s>" % (LANGUAGE, text, LANGUAGE)]], dtype=np.int64)
        words = np.ones((1, 1, tokens.shape[1]), dtype=np.float32)
        seconds = float(self.length.run(None, {"text_ids": tokens, "style_dp": pace, "text_mask": words})[0].reshape(-1)[0]) / SPEED
        read = self.reader.run(None, {"text_ids": tokens, "style_ttl": style, "text_mask": words})[0]
        count = max(1, -int(-seconds * self.rate // self.step))
        drawn = noise.standard_normal((1, self.size, count), dtype=np.float32)
        whole = np.ones((1, 1, count), dtype=np.float32)
        for step in range(steps):
            if stopped():
                return None
            drawn = self.drawer.run(None, {
                "noisy_latent": drawn, "text_emb": read, "style_ttl": style, "text_mask": words, "latent_mask": whole,
                "current_step": np.array([step], dtype=np.float32), "total_step": np.array([steps], dtype=np.float32)})[0]
        return self.sound.run(None, {"latent": drawn})[0].reshape(-1)[:max(1, int(seconds * self.rate))]

    def say(self, text, voice, seed, steps, stopped, said=lambda share: None):
        # type: (str, str, int, int, Callable[[], bool], Callable[[float], None]) -> Optional[Dict[str, Any]]
        """{"wave": [1, samples], "unended": 0} of the whole text; None when it was stopped. `said`
        hears after each piece what share of the text is said."""
        if voice not in self.voices:
            voice = VOICES[0]
        noise = np.random.default_rng(int(seed))
        parts = [(readable(part, self.knows), pause) for part, pause in pieces(text, SHORT if re.search(r"[\u3040-\u30ff\uac00-\ud7af]", text) else PIECE)]
        parts = [(part, pause) for part, pause in parts if re.search(r"\w", part)]
        if not parts:
            raise RuntimeError("The engine %s does not know the letters of this text: choose another one." % NAME)
        waves = []  # type: List[Any]
        whole, done = float(sum(len(part) for part, _pause in parts)), 0
        for index, (part, pause) in enumerate(parts):
            made = self._said(part, voice, steps, noise, stopped)
            if made is None:
                return None
            waves.append(evened(torch.from_numpy(made.copy()), self.rate))
            if index < len(parts) - 1:
                waves.append(torch.zeros(int(pause * self.rate)))
            done += len(part)
            said(done / whole)
        return {"wave": torch.cat(waves).unsqueeze(0), "unended": 0}
