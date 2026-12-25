"""The speech models that audio.cpp runs (one library of C++ and one file of weights each), as
families of audio.py. They share the engine speech_engines/engine_audiocpp.py, which is handed
`native`:
  family    what audio.cpp calls the model
  file      its weights, or the folder of them, within the model's folder
  numbers   Russian numbers are put into words for it first: it reads the figures wrongly
  espeak    it has its text put into sounds by eSpeak NG; what it calls its options by
  form      how it wants a piece of a text written
  card      it wants the graphics card by its name
  task_told, task_sample
            what it calls to speak in a voice in words, and in that of a sample (else "clon")
  seconds, steps
            what it calls the length and the steps, where they are told
  beside    session options that name files of the model's folder
  options   told with every text; `wordless`: with a sample whose words are not known
  tells     the language is told to it: what it calls those it does not call by their codes

Of a family besides (audio.py):
  languages  those it speaks well, by a trial of each kind of writing; the usual one first
  named      the language is told to it, so it can be chosen on the page
  told       "alone": a voice in words and one of a sample do not go together
  tongues    the language of each ready voice, where a voice speaks one
"""

from typing import Any, Dict, List, Optional

PACKAGES = "audiocpp"

_KOKORO = {"en": "af_heart af_alloy af_aoede af_bella af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky "
                 "am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck bf_alice bf_emma bf_isabella bf_lily "
                 "bm_daniel bm_fable bm_george bm_lewis",
           "es": "ef_dora em_alex", "fr": "ff_siwis", "hi": "hf_alpha hf_beta hm_omega hm_psi", "it": "if_sara im_nicola", "pt": "pf_dora pm_alex",
           "zh": "zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang"}
_KITTEN = {"en": "Eleanor Martha Serena Iris Grace Edith Diana Otis Vincent Max Danny", "de": "Lena Greta Jonas Felix",
           "es": "Lucia Carmen Javier Diego", "it": "Giulia Chiara Marco Luca", "pt": "Beatriz Camila Rafael Thiago",
           "ru": "Anastasia Natasha Dmitri Ivan", "hi": "Priya Ananya Arjun Vikram", "da": "Freja Mads Rasmus", "fi": "Aino Helmi Eero Juho Ville",
           "fr": "Camille Chloe Manon Louis Antoine Julien Mathis Etienne", "ko": "Seoyeon Minjun Jihoon", "nl": "Sanne Fenna Daan Bram Joris",
           "sv": "Astrid Elsa Oskar", "sw": "Zawadi Neema Baraka Juma", "tr": "Elif Zeynep"}

# The voices of the full Kitten TTS 2 that speak a language of their own; the rest speak English.
_KITTEN_FULL = {
    "en": "Bella Jasper Luna Bruno Rosie Hugo Kiki Leo Matthew Elliot Willow Dolores Victor Dante Alfred Saoirse Claire Raven Marcus Herbert Diana "
          "Laurence Maeve Walter Edith Miles Grace Reginald Iris Frank Serena Julian Eleanor Otis Vincent Martha Sable Victoria AirportAnnouncer "
          "AudiobookNarratorFemale BoredTeenager CalmHostageNegotiator FairytaleNarratorWhimsical GrandmaBedtimeStory GriefEulogy LittleGirlExplaining "
          "NervousFirstDate NewsAnchorFemale PilotCabinAnnouncement SarcasticCoworker SchoolboyPresentation WeatherPresenterCheerful",
    "ru": "Russian RussianBabushka RussianFairyTale RussianHockeyCheer RussianLiteratureTeacher RussianSpaceControl RussianTaxiDriver",
    "de": "German GermanKidBirthday GermanKneipe GermanProfessor GermanTrainAnnouncement",
    "fr": "French FrenchDocumentary FrenchGrandmereRecette FrenchTeacher FrenchWaiter",
    "es": "Spanish SpanishAbuela SpanishBreakupSad SpanishChildCuento SpanishNews SpanishTango",
    "it": "Italian ItalianChildSchool ItalianFashionDesigner ItalianFootballFan ItalianGondolier ItalianNonnaKitchen ItalianOperaTenor",
    "pt": "Portuguese PortugueseBeach PortugueseBusiness PortugueseFado PortugueseGrandpaFarm PortugueseKidFutebol PortugueseNewsAnchor",
    "ko": "KoreanGrandpaAdvice KoreanKdramaConfession KoreanNewsAnchor"}
_VOXTRAL = {"en": "casual_female casual_male cheerful_female neutral_female neutral_male", "de": "de_female de_male", "es": "es_female es_male",
            "fr": "fr_female fr_male", "hi": "hi_female hi_male", "it": "it_female it_male", "nl": "nl_female nl_male", "pt": "pt_female pt_male", "ar": "ar_male"}


def _family(name, within, file, native, languages, voices=None, **more):
    # type: (str, str, str, Dict[str, Any], str, Any, **Any) -> Dict[str, Any]
    tongues = {}  # type: Optional[Dict[str, str]]
    if isinstance(voices, dict):
        tongues = {voice: code for code, names in voices.items() for voice in names.split()}
        voices = list(tongues)
    entry = {"tell": [], "engine": "audiocpp", "speech": "audiocpp", "name": name, "folder": "speech", "hears": False, "told": False, "voices": voices or [],
             "card": True, "apart": [file] + more.pop("beside", []), "packages": PACKAGES, "within": within, "native": dict(native, file=file),
             "languages": languages.split(), "tongues": tongues, "lyrics": False, "seconds": (0.0, 0.0), "defaults": {"steps": 0, "seconds": 0.0}}
    entry.update(more)
    return entry


FAMILIES = {
    "kokoro": _family("Kokoro 82M", "kokoro", "kokoro-82m-multilingual-q8_0.gguf", {"family": "kokoro_tts", "espeak": ""},
                      "en es fr hi it pt zh", _KOKORO),
    "kitten2_mini": _family("KittenTTS 2 Mini", "kitten-tts-2-mini", "kitten-tts-2-mini-f32.gguf", {"family": "kitten_tts", "espeak": "kitten_tts.", "tells": {}},
                            "en de es it pt ru hi da fi fr ko nl sv sw tr", _KITTEN),
    "gigaedge": _family("GigaEdge", "gigaedge-tts", "gigaedge-tts-f32.gguf", {"family": "gigaedge_tts"}, "ru", ["voice_1", "voice_2"]),
    "pocket_tts": _family("PocketTTS", "pocket-tts", "pocket-tts-english-q8_0.gguf", {"family": "pocket_tts"}, "en",
                          ["alba", "anna", "azelma", "charles", "cosette", "eponine", "eve", "fantine", "george", "jane", "javert", "jean", "marius",
                           "mary", "michael", "paul", "vera"], hears=True, beside=["embeddings/alba.safetensors"]),
    "cosyvoice3": _family("CosyVoice 3", "cosyvoice3", "cosyvoice3-q8_0.gguf",
                          {"family": "cosyvoice3", "numbers": True, "wordless": {"template_name": "cross_lingual"}},
                          "zh en ja ko de es fr it ru", hears=True, words="may"),
    "chatterbox": _family("Chatterbox", "chatterbox", "chatterbox-q8_0.gguf", {"family": "chatterbox", "tells": {}},
                          "en ar da de el es fi fr hi it ko ms nl no pl pt sv sw tr zh", hears=True, named=True),
    "indextts25": _family("IndexTTS 2.5", "indextts-2.5", "index-tts2_5-q8_0.gguf", {"family": "index_tts2", "tells": {}}, "en zh ja es ar",
                          hears=True, named=True),
    "ming3": _family("Ming 3.0 TTS", "ming-3.0-tts", "ming-3.0-tts-0.5b-q8_0.gguf", {"family": "ming3_tts", "tells": {}, "task_told": "vdes"},
                     "en zh ja ko de fr es", hears=True, words="may", told="alone", named=True),
    # With no pace told it ends an English text at once in some voices.
    "zonos3": _family("Zonos 3 Mini", "zonos3-mini", "backbone-ptq.gguf",
                      {"family": "zonos3", "tells": {"en": "en_us", "fr": "fr_fr", "pt": "pt_br", "zh": "cmn"}, "options": {"speaking_rate_bps": 15}},
                      "en fr de es it pt ja zh ko", hears=True, named=True, beside=["spk-encoder.gguf", "zac-keep2.gguf"]),
    "vibevoice": _family("VibeVoice 1.5B", "vibevoice-1.5b", "vibevoice-1.5b-q8_0.gguf",
                         {"family": "vibevoice", "card": True, "form": "Speaker 1: %s", "task_sample": "tts"}, "en zh", hears=True),
    "dots_tts": _family("dots.tts", "dots-tts", "dots-tts-soar-q8_0.gguf", {"family": "dots_tts", "numbers": True}, "", hears=True, needs=False),
    "higgs3": _family("Higgs Audio v3", "higgs-audio-v3", "higgs-audio-v3-tts-4b-q8_0.gguf", {"family": "higgs_audio_tts"},
                      "en ru ar de el es fr hi it ja ko nl pl pt sv tr zh", hears=True, words="may"),
    "fish_s2": _family("Fish Audio S2 Pro", "fish-audio-s2-pro", "fish-audio-s2-pro-q8_0.gguf", {"family": "fish_audio", "numbers": True},
                       "en ru ar de es fr hi ja ko pl pt tr zh", hears=True, words="must"),
    "kitten2": _family("Kitten TTS 2", "kitten-tts-2", "kitten-tts2-20261021-q8_0.gguf", {"family": "kitten_tts2", "numbers": True},
                       "en ru de fr es it pt ko hi nl pl tr", _KITTEN_FULL, hears=True, words="must"),
    "voxtral": _family("Voxtral TTS", "voxtral-tts", "voxtral-4b-tts-2603-q8_0.gguf", {"family": "voxtral_tts"},
                       "en de es fr hi it nl pt ar", _VOXTRAL),
    "breeze2": _family("Breeze TTS 2", "breeze-tts-2", "breeze-tts-2-q8_0.gguf", {"family": "breeze_tts"}, "en zh",
                       hears=True, words="must", told="alone"),
    "moss_tts": _family("MOSS-TTS-Local 1.5", "moss-tts-local", "moss-tts-local-v1.5-q8_0.gguf",
                        {"family": "moss_tts_local", "numbers": True, "tells": {}, "options": {"max_tokens": 1024}},
                        "en ru ar de el es fr hi it ja ko nl pl pt sv tr zh", hears=True, named=True, needs=False),
    # Sounds by words, not speech. Its weights as they are packed (q8) give even noise on Vulkan, whatever is asked.
    "moss_soundeffect": _family("MOSS-SoundEffect v2", "moss-soundeffect-v2", "moss-soundeffect-v2-q8_0.gguf",
                                {"family": "moss_soundeffect", "task": "gen", "seconds": "duration_sec", "steps": "num_steps",
                                 "session": {"moss_soundeffect.weight_type": "f16"}},
                                "en zh", speech="", seconds=(1.0, 30.0), defaults={"steps": 50, "seconds": 10.0}),
}  # type: Dict[str, Dict[str, Any]]

# Writes down what is said, with the time of each word (subtitles.py); no family of sounds.
HEARING = _family("Qwen3-ASR 1.7B", "qwen3-asr", "qwen3-asr-1.7b-q8_0.gguf",
                  {"family": "qwen3_asr", "task": "asr", "beside": {"qwen3_asr.forced_aligner_path": "qwen3-forced-aligner-0.6b-q8_0.gguf"},
                   "options": {"return_timestamps": "true", "preserve_punctuation": "true", "audio_chunk_mode": "none"}}, "",
                  beside=["qwen3-forced-aligner-0.6b-q8_0.gguf"])
