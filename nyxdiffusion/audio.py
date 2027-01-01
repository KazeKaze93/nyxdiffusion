"""Audio: a request of the Audio station, made into a sound by an audio model of ComfyUI's core,
the same way as ComfyUI's own workflow for that model makes it.

What is here does not need ComfyUI: the families of audio models and how each is told, the
request as the page sends it and as it is kept, the picture of a sound's waveform that stands
for it in the library, and the .flac it is written as. The pass itself is ComfyHost.make_sound
(comfy.py); the sound is kept in the library beside its waveform (Library.add_sound).

A family:
  graph      which of ComfyUI's workflows it is made by (ComfyHost._made_sound)
  tell       tensors whose presence tells the family, by the header of the file alone
             (ComfyUI's model detection looks at the same ones)
  checkpoint the model is a checkpoint (in the checkpoints folder, its VAE inside)
  without    a tensor of another family that has these too
  sings      the languages its authors name for the words, where they are few; others are not refused
  side       (a tensor, how long its first side is), where that tells one size of a model from another
  base       the family of its undistilled files, which their names tell
  whole      it comes as one file among the checkpoints too: the beginnings of the names of what
             is inside it then (its text encoders, its VAE), each of which has to be there
  encoders   for each text encoder it loads, parts of the names of its file, the likeliest first;
             none when they are inside the checkpoint
  clip_type  what ComfyUI's CLIP loader is told for them
  vae        parts of the names of its VAE file, when it is not inside the checkpoint
  speech     it says a text: the prompt is what is said. Its engine is the module of this package
             named by it (speech.py says what one has), its files are in a folder of their own
             of the kind `folder`, which is how ComfyHost.audio_models finds it, not `tell`
  name       what a speech engine is called on the page
  hears      whether speech can be said in the voice of a sound: the request's "sample"
  told       whether it is told in words how to speak: the request's "voice"
  voices     its ready voices, the usual one first: the request's "speaker"
  words      with a sample, whether what is said in it is of use ("may") or needed ("must"): the request's "words"
  traits     what a voice in words is made of, where the engine knows only these: one of each list at most
  apart      it runs in a process of its own (speech_apart.py): the files and folders that tell it is here;
             `within` is its folder in `folder`, where that is not called as the engine, `packages` the
             folder there of the wheels its code needs
  needs      it says nothing without a sample (else told by the rest: no voice in words, no ready voices)
  native, languages, named, tongues
             of the engines of audio.cpp (speech_cpp.py)
  card       whether it runs on the graphics card; else it does on the processor
  lyrics     it sings words given apart from the description (a song)
  tune       it is told the beats a minute, key, language and meter (else it plans them itself)
  instrumental
             the words that make a song of it without singing
  always_sings
             no words make it an instrumental: without them it sings some of its own
  seconds    the shortest and longest sound it makes
  sampler, scheduler, cfg, shift
             of ComfyUI's workflow; shift is ModelSamplingAuraFlow's
  defaults   the request's values for it
"""
import json
import os
import random
import re
from typing import Any, Dict, Iterable, List, Optional

from . import films_in, seeds, speech_cpp
from .speech_language import language_of, written

FAMILIES = {
    # Stable Audio 3: sounds and music from a description, 44.1 kHz stereo; Medium up to 380 s, the small
    # ones (one for music, one for sounds, alike but for their names) up to 120 s. As ComfyUI's templates:
    # lcm/simple, 8 steps without guidance, or 50 with CFG 7 for the Base files, which only their names
    # tell (family_of). Told before Stable Audio Open, whose tensors it has too.
    "stable_audio3": {"graph": "stable_audio3", "tell": [("to_global_embed.0.weight", "transformer.global_cond_embedder.0.weight")], "side": ("to_global_embed.0.weight", 1536),
                      "checkpoint": True, "base": "stable_audio3_base", "encoders": [("t5gemma_b_b_ul2", "t5gemma")], "clip_type": "stable_audio",
                      "lyrics": False, "seconds": (1.0, 380.0), "sampler": "lcm", "scheduler": "simple", "cfg": 1.0,
                      "defaults": {"steps": 8, "seconds": 60.0}},
    "stable_audio3_small": {"graph": "stable_audio3", "tell": [("to_global_embed.0.weight", "transformer.global_cond_embedder.0.weight")], "side": ("to_global_embed.0.weight", 1024),
                            "checkpoint": True, "base": "stable_audio3_small_base", "encoders": [("t5gemma_b_b_ul2", "t5gemma")], "clip_type": "stable_audio",
                            "lyrics": False, "seconds": (1.0, 120.0), "sampler": "lcm", "scheduler": "simple", "cfg": 1.0,
                            "defaults": {"steps": 8, "seconds": 10.0}},
    # Stable Audio Open 1.0: sounds, ambience and short music from a description, up to 47 s.
    "stable_audio": {"graph": "stable_audio", "tell": [("transformer.rotary_pos_emb.inv_freq", "to_global_embed.0.weight")], "without": "transformer.global_cond_embedder.0.weight",
                     "checkpoint": True, "encoders": [("t5-base", "t5_base")], "clip_type": "stable_audio",
                     "lyrics": False, "seconds": (1.0, 47.0), "sampler": "dpmpp_3m_sde_gpu", "scheduler": "exponential", "cfg": 4.98,
                     "defaults": {"steps": 50, "seconds": 10.0}},
    # ACE-Step 1.5 (turbo, XL turbo): songs with their words, or instrumentals, up to minutes. Its base and
    # SFT files, told by their names alone, are not distilled: 50 steps with CFG 7 (the authors' card and INFERENCE.md).
    "ace_step15": {"graph": "ace_step15", "base": "ace_step15_base", "base_named": r"base|sft", "tell": [("encoder.lyric_encoder.layers.0.input_layernorm.weight", "decoder.layers.0.self_attn_norm.weight")],
                   "encoders": [("qwen_0.6b_ace15",), ("qwen_1.7b_ace15", "qwen_4b_ace15")], "clip_type": "ace", "vae": ("ace_1.5_vae", "ace15_vae"),
                   "whole": ("text_encoders.", "vae."),  # ace_step_1.5_turbo_aio, the one ComfyUI's guide puts first
                   "lyrics": True, "tune": True, "instrumental": "[Instrumental]", "seconds": (10.0, 240.0),
                   "sampler": "euler", "scheduler": "simple", "cfg": 1.0, "shift": 3.0,
                   "defaults": {"steps": 8, "seconds": 60.0, "bpm": 120, "key": "C major", "language": "en", "meter": "4"}},
    # ACE Music V1 Flash: a song up to ten minutes; its own language model writes a plan (tempo,
    # key, meter, language) and a score from the description and the words first. One
    # checkpoint, its text encoders and VAE inside. The length asked is a ceiling: the song may
    # end sooner. Empty words make an instrumental.
    "ace_music_flash": {"graph": "ace_music_flash", "tell": [("embeddings.hk_music_token_pair_proj.weight", "layers.23.refiner_key")],
                        "checkpoint": True, "encoders": [], "lyrics": True, "tune": False, "instrumental": "",
                        "seconds": (10.0, 600.0), "sampler": "ab3", "scheduler": "simple", "cfg": 1.0,
                        "defaults": {"steps": 15, "seconds": 60.0}},
    # MiniMax Music 3: a song from a description and its words, 44.1 kHz stereo. Its text
    # encoder, a language model, writes the song first and may end it before the length asked. As
    # ComfyUI's template: euler/simple, 30 steps, CFG 1.7 for both. Empty words make an instrumental.
    "minimax_music3": {"graph": "minimax_music3", "tell": [("cond_layer_logits", "latent_conditioners.0.weight", "diffusion_transformer.transformer.project_in.weight")],
                       "encoders": [("minimax_music3_text_encoder",)], "clip_type": "minimax", "vae": ("minimax_music3_dav",),
                       "lyrics": True, "tune": False, "instrumental": "[Instrumental]", "seconds": (10.0, 300.0), "sampler": "euler", "scheduler": "simple", "cfg": 1.7,
                       "defaults": {"steps": 30, "seconds": 60.0}},
    # YuE2 (3B): a song from its style and words, 48 kHz stereo; it writes a score with melody and chords
    # first, as its authors do by default, and may end the song before the length asked. One checkpoint
    # with all inside; dpm_2/sgm_uniform, 32 steps, no guidance, as ComfyUI's template. Asked for an
    # instrumental in five ways and seeds it sang each time, words of its own or a vocalise.
    "yue2": {"graph": "yue2", "tell": [("vae2llm.weight", "llm2vae.weight", "latent_pos_embed.pe")], "checkpoint": True, "encoders": [],
             "lyrics": True, "tune": False, "instrumental": "[Instrumental]", "always_sings": True, "sings": ["en", "zh"], "seconds": (10.0, 360.0), "sampler": "dpm_2", "scheduler": "sgm_uniform", "cfg": 1.0,
             "defaults": {"steps": 32, "seconds": 60.0}},
    # VoxCPM2: a text said aloud, in a voice told in words or taken from a sample, 48 kHz, as long
    # as the text.
    "voxcpm2": {"tell": [], "speech": "voxcpm", "name": "VoxCPM2", "folder": "voxcpm", "hears": True, "told": True, "voices": [], "card": True,
                "lyrics": False, "seconds": (0.0, 0.0), "cfg": 2.0, "defaults": {"steps": 10, "seconds": 0.0}},
    # OmniVoice: over 600 languages, 24 kHz, in the voice of a sample whose words are known, one
    # made of a few traits, or any.
    "omnivoice": {"tell": [], "speech": "omnivoice", "name": "OmniVoice", "folder": "speech", "hears": True, "words": "must", "told": True,
                  "traits": [["female", "male"], ["child", "teenager", "young adult", "middle-aged", "elderly"],
                             ["very low pitch", "low pitch", "moderate pitch", "high pitch", "very high pitch"], ["whisper"],
                             ["american accent", "australian accent", "british accent", "canadian accent", "chinese accent", "indian accent",
                              "japanese accent", "korean accent", "portuguese accent", "russian accent"]],
                  "voices": [], "card": True, "apart": ["model.safetensors", "audio_tokenizer/model.safetensors", "tokenizer.json"], "packages": "omnivoice/packages",
                  "lyrics": False, "seconds": (0.0, 0.0), "defaults": {"steps": 32, "seconds": 0.0}},
    # Qwen3-TTS: ten languages, 24 kHz; one build has ready voices told in words how to speak,
    # one takes the voice of a sample.
    "qwen3tts": {"tell": [], "speech": "qwen3tts", "name": "Qwen3-TTS", "folder": "speech", "hears": False, "told": True,
                 "voices": ["Ryan", "Aiden", "Vivian", "Serena", "Uncle_Fu", "Dylan", "Eric", "Ono_Anna", "Sohee"],
                 "card": True, "apart": ["model.safetensors", "speech_tokenizer/model.safetensors"], "packages": "qwen3-tts-packages", "within": "qwen3-tts-voices",
                 "lyrics": False, "seconds": (0.0, 0.0), "defaults": {"steps": 0, "seconds": 0.0}},
    "qwen3tts_sample": {"tell": [], "speech": "qwen3tts", "name": "Qwen3-TTS (voice sample)", "folder": "speech", "hears": True, "words": "may", "told": False,
                        "voices": [], "card": True, "apart": ["model.safetensors", "speech_tokenizer/model.safetensors"], "packages": "qwen3-tts-packages",
                        "within": "qwen3-tts-sample", "lyrics": False, "seconds": (0.0, 0.0), "defaults": {"steps": 0, "seconds": 0.0}},
    # Supertonic 3: 31 languages in ten ready voices, 44.1 kHz, on the processor.
    "supertonic3": {"tell": [], "speech": "supertonic", "name": "Supertonic 3", "folder": "speech", "hears": False, "told": False,
                    "voices": ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"], "card": False,
                    "lyrics": False, "seconds": (0.0, 0.0), "defaults": {"steps": 8, "seconds": 0.0}},
}  # type: Dict[str, Dict[str, Any]]
for _family in ("stable_audio3", "stable_audio3_small", "ace_step15"):
    FAMILIES[FAMILIES[_family]["base"]] = dict((key, value) for key, value in dict(
        FAMILIES[_family], tell=[], cfg=7.0, defaults=dict(FAMILIES[_family]["defaults"], steps=50)).items() if key not in ("base", "base_named"))
FAMILIES.update(speech_cpp.FAMILIES)
MOST_APART = 2 ** 32 - 1  # the largest seed of those with an engine of their own ("apart")
HEARING = "hearing"  # the name of the one that writes down what is said (speech_cpp.HEARING)

MAX_COUNT = 64           # sounds of one sheet
MAX_TEXT = 4000          # of a description and of the words of a song
MAX_SPEECH = 10000       # characters said in one go: about ten minutes
MAX_VOICE = 500
WORDS_SECONDS = 30    # the longest sample whose words are of use: all of it is listened to (speech.SAMPLE_SECONDS)
MAX_WORDS = 2000      # what is said in a voice sample
# What ACE-Step's text encoder takes besides the words (TextEncodeAceStepAudio1.5).
KEYS = ["%s %s" % (root, quality) for quality in ("major", "minor")
        for root in ("C", "C#", "Db", "D", "D#", "Eb", "E", "F", "F#", "Gb", "G", "G#", "Ab", "A", "A#", "Bb", "B")]
METERS = ["2", "3", "4", "6"]
LANGUAGES = ["ar", "az", "bg", "bn", "ca", "cs", "da", "de", "el", "en", "es", "fa", "fi", "fr", "he", "hi", "hr", "ht", "hu", "id", "is",
             "it", "ja", "ko", "la", "lt", "ms", "ne", "nl", "no", "pa", "pl", "pt", "ro", "ru", "sa", "sk", "sr", "sv", "sw", "ta", "te",
             "th", "tl", "tr", "uk", "ur", "vi", "yue", "zh", "unknown"]


def family_of(name, header, checkpoint=False):
    # type: (str, Any, bool) -> Optional[str]
    """family_of_names() for a file, whose name alone tells some: the Base of a family that has one."""
    family = family_of_names(header, checkpoint)
    base = FAMILIES[family].get("base") if family else None
    called = re.split(r"[\\/]", name)[-1].lower()
    # One that says turbo too is distilled: a merge of the two, or a base with the turbo's LoRA in it.
    return base if base and "turbo" not in called and re.search(r"(^|[ _.-])(%s)([ _.-]|$)" % FAMILIES[family].get("base_named", "base"), called) else family


def family_of_names(names, checkpoint=False):
    # type: (Any, bool) -> Optional[str]
    """The audio family of a model by the names of its tensors (the header of its file), or None.
    With checkpoint, only the families whose models are checkpoints or come as one too, whole;
    else only those of a model by itself."""
    present = set(names)
    for family, parts in FAMILIES.items():
        if not parts["tell"]:
            continue
        whole = parts.get("whole") if checkpoint else None
        if bool(parts.get("checkpoint")) != checkpoint and not whole:
            continue
        if whole and not all(any(name.startswith(one) for name in present) for one in whole):
            continue
        if parts.get("without") and any(name.endswith("." + parts["without"]) for name in present):
            continue
        one, wide = parts.get("side") or ("", 0)  # how wide it is, where its sizes are families of their own
        if one and not any((about or {}).get("shape", [0])[0] == wide for name, about in (names.items() if isinstance(names, dict) else ()) if name.endswith("." + one)):
            continue
        for needed in parts["tell"]:
            if all(any(name == one or name.endswith("." + one) for name in present) for one in needed):
                return family
    return None


def folder_of(family, folders):
    # type: (str, Iterable[str]) -> Optional[str]
    """The folder of the kind that has the files of an engine that runs apart and its packages, or
    None; also while one of the packages is still on its way (its .part is there)."""
    parts = speech_cpp.HEARING if family == HEARING else FAMILIES[family]
    for folder in folders:
        inner = os.path.join(folder, parts.get("within") or family)
        packages = os.path.join(folder, *parts["packages"].split("/"))
        if not all(os.path.exists(os.path.join(inner, *name.split("/"))) for name in parts["apart"]):
            continue
        here = os.listdir(packages) if os.path.isdir(packages) else []
        if any(name.endswith((".whl", ".zip", ".tar.gz")) for name in here) and not any(name.endswith(".part") for name in here):
            return folder
    return None


def clean(body, family, seed=None):
    # type: (Any, str, Optional[int]) -> Dict[str, Any]
    """The request of a sheet of sounds as it is made and kept, from what the page sent; each
    value is checked and brought into its range, a missing one taken from the family's defaults."""
    body = body if isinstance(body, dict) else {}
    parts = FAMILIES[family]
    defaults = parts["defaults"]

    def number(key, low, high, usual, kind=float):
        value = body.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            value = usual
        return kind(max(low, min(high, value)))

    def choice(key, options, usual):
        value = str(body.get(key) or "")
        return value if value in options else usual

    given_seed = body.get("seed")
    if isinstance(given_seed, bool) or not isinstance(given_seed, int) or given_seed < 0:
        given_seed = random.randrange(0, 2 ** 31) if seed is None else seed
    given_seed = min(given_seed, seeds.MOST)
    low, high = parts["seconds"]
    if parts.get("speech"):
        sample = str(body.get("sample") or "") if parts["hears"] else ""
        voice = " ".join(str(body.get("voice") or "").split())[:MAX_VOICE] if parts["told"] else ""
        if parts.get("traits"):
            # Only what the engine knows, one of each kind, and nothing beside a sample.
            told = [] if sample else [one.strip().lower() for one in voice.split(",")]
            voice = ", ".join(one for one in (next((one for one in kind if one in told), "") for kind in parts["traits"]) if one)
        request = {"prompt": str(body.get("prompt") or "")[:MAX_SPEECH], "model": str(body.get("model") or ""), "family": family,
                   "voice": voice, "sample": sample,
                   "words": " ".join(str(body.get("words") or "").split())[:MAX_WORDS] if sample and parts.get("words") else "",
                   "speaker": choice("speaker", parts["voices"], parts["voices"][0]) if parts["voices"] else "",
                   "language": choice("language", parts["languages"], "") if parts.get("named") else "",
                   "steps": number("steps", 1, 200, defaults["steps"], int) if defaults["steps"] else 0, "seed": int(given_seed),
                   "count": number("count", 1, MAX_COUNT, 1, int)}
        if parts.get("hears") and sample:
            request["speaker"] = ""  # the sample's voice is taken
            if parts["told"] == "alone":
                request["voice"] = ""
        return dict((key, value) for key, value in request.items() if key not in ("voice", "sample", "words", "speaker", "language", "steps") or value)
    request = {
        "prompt": str(body.get("prompt") or "")[:MAX_TEXT],
        "model": str(body.get("model") or ""),
        "family": family,
        "seconds": round(number("seconds", low, high, defaults["seconds"]), 1),
        "steps": number("steps", 1, 200, defaults["steps"], int),
        "seed": int(given_seed),
        "count": number("count", 1, MAX_COUNT, 1, int),
    }
    if parts["lyrics"]:
        lyrics = str(body.get("lyrics") or "")[:MAX_TEXT]
        request["lyrics"] = lyrics if lyrics.strip() else parts["instrumental"]
    if parts.get("tune"):
        request.update({"bpm": number("bpm", 40, 240, defaults["bpm"], int),
                        "key": choice("key", KEYS, defaults["key"]),
                        "language": choice("language", LANGUAGES, defaults["language"]),
                        "meter": choice("meter", METERS, defaults["meter"])})
    return request


def needs_sample(family):
    # type: (str) -> bool
    """Whether the engine speaks only in the voice of a sample."""
    parts = FAMILIES[family]
    return bool(parts.get("needs", not parts["told"] and not parts["voices"]))


def tongue(request):
    # type: (Dict[str, Any]) -> str
    """The language a speech engine of audio.cpp is told for a request: the one chosen, that of the
    ready voice, or the likeliest by the text."""
    parts = FAMILIES[request["family"]]
    return request.get("language") or parts.get("tongues", {}).get(request.get("speaker")) or language_of(request["prompt"], parts.get("languages") or [])


def unspoken(request):
    # type: (Dict[str, Any]) -> bool
    """Whether the text is surely in a language the engine, or the ready voice, does not speak: by its letters."""
    parts = FAMILIES[request["family"]]
    voice = parts.get("tongues", {}).get(request.get("speaker"))
    code, known = written(request.get("prompt") or ""), [voice] if voice else parts.get("languages") or []
    if not known:
        return False
    # In Latin letters nothing is sure but for a voice that reads other ones; names are read by all.
    return code not in known if code else False


def describe(request):
    # type: (Dict[str, Any]) -> str
    """How a sound was made, in the A1111 family's way of writing it: the description, the words
    of a song after it, then a line of settings. Kept in the PNG of its waveform."""
    def quoted(value):
        return json.dumps(value, ensure_ascii=False) if value and re.search(r"[,:\n]", value) else value

    settings = [("Steps", request.get("steps")), ("Seed", request.get("seed")), ("Model", request.get("model")),
                ("Seconds", request.get("seconds")), ("BPM", request.get("bpm")), ("Key", request.get("key")),
                ("Language", request.get("language")), ("Meter", request.get("meter")),
                ("Speaker", request.get("speaker")), ("Voice", quoted(request.get("voice"))), ("Voice sample", request.get("sample"))]
    line = ", ".join("%s: %s" % (key, value) for key, value in settings if value not in (None, ""))
    words = str(request.get("prompt") or "")
    if request.get("lyrics"):
        words = "%s\n\n%s" % (words, request["lyrics"])
    return "%s\n%s" % (words, line)


def waveform(samples, width=1024, height=256):
    # type: (Any, int, int) -> Any
    """The picture of a sound that stands for it in the library: its loudness over time, the
    channels mixed, a bar as high as the loudest value of each column, around the middle.
    `samples` is an array [channels, samples] of values from -1 to 1."""
    import numpy as np
    from PIL import Image, ImageDraw

    mixed = np.asarray(samples, dtype=np.float32)
    mixed = mixed.mean(axis=0) if mixed.ndim > 1 else mixed
    picture = Image.new("RGB", (width, height), (24, 24, 28))
    draw = ImageDraw.Draw(picture)
    middle = height / 2.0
    draw.line([(0, middle), (width, middle)], fill=(60, 60, 68))
    if mixed.size:
        columns = np.array_split(mixed, width)
        peak = max(1e-6, float(np.abs(mixed).max()))
        for x, column in enumerate(columns):
            if column.size == 0:
                continue
            reach = float(np.abs(column).max()) / peak * (middle - 8)
            draw.line([(x, middle - reach), (x, middle + max(1.0, reach))], fill=(214, 214, 224))
    return picture


LOUDEST = 0.98  # the peak of a sound that was made louder than a file can hold


def write_sound(samples, rate, path):
    # type: (Any, int, str) -> None
    """An array [channels, samples] of values from -1 to 1 written as a .flac. Music goes over at
    times: the whole piece is made quieter then, cut off at the top it rattles. Needs PyAV, which
    ComfyUI's Python and the A1111 family's have."""
    import av
    import numpy as np

    data = np.nan_to_num(np.asarray(samples, dtype=np.float32), nan=0.0, posinf=1.0, neginf=-1.0)
    peak = float(np.abs(data).max()) if data.size else 0.0
    if peak > 1.0:
        data = data * (LOUDEST / peak)
    if data.ndim == 1:
        data = data[None, :]
    data = data[:2]  # more channels than two are not made by any family here
    channels = int(data.shape[0])
    pcm = (data.T * 32767.0).round().astype(np.int16).reshape(1, -1)
    with av.open(path, "w", format="flac") as out:
        stream = out.add_stream("flac", rate=int(rate))
        stream.layout = "mono" if channels == 1 else "stereo"
        frame = av.AudioFrame.from_ndarray(pcm, format="s16", layout=stream.layout.name)
        frame.sample_rate = int(rate)
        for packet in stream.encode(frame):
            out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)


def sound_in(path, seconds):
    # type: (str, float) -> Tuple[Any, int]
    """The beginning of the sound of a file, `seconds` of it at most: (an array [channels, samples]
    of floats, its rate). Of a film the sound alone is read, no frame of it is decoded: 30 s of
    1920 x 1080 are 22 GB of pictures. Needs PyAV, as write_sound does."""
    import av
    import numpy as np

    with films_in.opened(path) as opened:
        # The last one there is a decoder for, as ComfyUI takes it: an iPhone writes a second one
        # nothing here can read, and its packets would end the process.
        stream = next((one for one in reversed(opened.streams.audio) if one.codec_context is not None), None)
        if stream is None:
            raise RuntimeError("The voice sample has no sound.")
        rate = int(stream.codec_context.sample_rate)
        most, found, length = int(seconds * rate), [], 0  # type: int, List[Any], int
        to = av.AudioResampler(format="fltp")
        for frame in opened.decode(stream):
            for one in to.resample(frame):
                wave = one.to_ndarray()
                if not found and frame.pts is not None and frame.pts < 0:  # what a coder puts before the beginning
                    wave = wave[:, int(-frame.pts * stream.time_base * rate):]
                    if not wave.shape[1]:
                        continue
                found.append(wave)
                length += wave.shape[1]
            if length >= most:
                break
    if not found:
        raise RuntimeError("The voice sample has no sound.")
    return np.concatenate(found, axis=1)[:, :most], rate


def options(models, hearing=False):
    # type: (Dict[str, str], bool) -> Dict[str, Any]
    """What the page needs for the Audio station: the audio models there are ({name: family})
    and each family's settings; `hearing`: whether what is said in a sound can be written down."""
    families = {}
    for family in sorted(set(models.values())):
        parts = FAMILIES[family]
        families[family] = {"speech": bool(parts.get("speech")), "hears": bool(parts.get("hears")), "told": parts.get("told") or False,
                            "words": parts.get("words") or "", "traits": list(parts.get("traits") or []), "needs": bool(parts.get("speech")) and needs_sample(family),
                            "speaks": list(parts.get("languages") or []), "named": bool(parts.get("named")), "tongues": dict(parts.get("tongues") or {}),
                            "voices": list(parts.get("voices") or []), "sings": list(parts.get("sings") or []), "alwaysSings": bool(parts.get("always_sings")), "lyrics": bool(parts["lyrics"]), "tune": bool(parts.get("tune")), "seconds": list(parts["seconds"]), "defaults": dict(parts["defaults"])}
    return {"models": [{"name": name, "family": family} for name, family in sorted(models.items(), key=lambda item: item[0].lower())],
            "families": families, "keys": KEYS, "meters": METERS, "languages": LANGUAGES, "most": MAX_COUNT, "hearing": hearing,
            "mostSpeech": MAX_SPEECH, "mostText": MAX_TEXT, "wordsSeconds": WORDS_SECONDS}
