"""The speech models of audio.cpp (ShugoAI, Apache-2.0): one library of C++ for all of them, called
here through its C interface (audiocpp.h, 0.7). What a model is and wants is told by its entry in
nyxdiffusion/speech_cpp.py, `native`."""

import ctypes
import os
import sys

import numpy
from numbers_ru import spoken
from sound import sample

NAMES = {"win32": "audiocpp.dll", "darwin": "libaudiocpp.dylib"}
INTERFACE = (0, 7)  # major the same, minor at least
QUICKEST = 45.0  # signs a second: faster than anyone speaks, so not all of it was said


class ModelConfig(ctypes.Structure):
    _fields_ = [(name, ctypes.c_char_p) for name in ("family", "config", "weight", "spec")]


class BackendConfig(ctypes.Structure):
    _fields_ = [("backend", ctypes.c_char_p), ("device", ctypes.c_int), ("threads", ctypes.c_int)]


def told(text):
    return str(text).encode("utf-8")


class Library(object):
    """The library with its calls checked: a call that fails raises what the library says of it."""

    CHECKED = {
        "options_set": [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p],
        "registry_create": [ctypes.c_char_p, ctypes.c_void_p],
        "model_load": [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p],
        "session_create": [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p],
        "session_run": [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p],
        "request_set_text": [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p],
        "request_set_option": [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p],
        "request_set_voice_id": [ctypes.c_void_p, ctypes.c_char_p],
        "request_set_voice_audio": [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int],
        "request_set_audio": [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int],
        "result_audio": [ctypes.c_void_p] * 5,
        "result_text": [ctypes.c_void_p] * 3,
        "result_word": [ctypes.c_void_p, ctypes.c_size_t] + [ctypes.c_void_p] * 4,
    }

    def __init__(self, folder):
        if hasattr(os, "add_dll_directory"):
            os.add_dll_directory(folder)
        self.dll = ctypes.CDLL(os.path.join(folder, NAMES.get(sys.platform, "libaudiocpp.so")))
        self.dll.audiocpp_last_error.restype = ctypes.c_char_p
        self.dll.audiocpp_abi_version.restype = ctypes.c_uint32
        for name in ("options_create", "request_create"):
            getattr(self.dll, "audiocpp_" + name).restype = ctypes.c_void_p
        for name in ("options_free", "request_free", "result_free", "session_free"):
            made = getattr(self.dll, "audiocpp_" + name)
            made.restype, made.argtypes = None, [ctypes.c_void_p]
        for name, kinds in self.CHECKED.items():
            getattr(self.dll, "audiocpp_" + name).argtypes = kinds
        self.dll.audiocpp_result_word_count.argtypes, self.dll.audiocpp_result_word_count.restype = [ctypes.c_void_p], ctypes.c_size_t
        version = self.dll.audiocpp_abi_version()
        if version >> 16 != INTERFACE[0] or (version >> 8) & 0xFF < INTERFACE[1]:
            raise RuntimeError("This audio.cpp is of another version than NyxDiffusion knows.")

    def __call__(self, name, *asked):
        if getattr(self.dll, "audiocpp_" + name)(*asked) != 0:
            raise RuntimeError((self.dll.audiocpp_last_error() or b"audio.cpp failed").decode("utf-8", "replace"))

    def made(self, name, *asked):
        """The handle a call gives by its last argument."""
        handle = ctypes.c_void_p()
        self(name, *(asked + (ctypes.byref(handle),)))
        return handle

    def options(self, values):
        made = ctypes.c_void_p(self.dll.audiocpp_options_create())
        for key, value in (values or {}).items():
            self("options_set", made, told(key), told(value))
        return made


def espeak(prefix):
    """Where eSpeak NG and its words are, for a model that has its text put into sounds by it: they
    come as the package espeakng-loader. `prefix`: what the model calls its options by; '' for the
    one that reads the surroundings alone."""
    for road in sys.path:
        folder = os.path.join(road, "espeakng_loader")
        if os.path.isdir(folder):
            library = next(os.path.join(folder, name) for name in os.listdir(folder) if name.endswith((".dll", ".so", ".dylib")))
            words = os.path.join(folder, "espeak-ng-data")
            os.environ.update(AUDIOCPP_ESPEAK_LIBRARY=library, AUDIOCPP_ESPEAK_DATA=words)
            return {prefix + "espeak_library_path": library, prefix + "espeak_data_path": words} if prefix else {}
    raise RuntimeError("The package espeakng-loader is not here.")


def library_folder():
    """Where the unpacked library is, among the roads its packages came by."""
    for road in sys.path:
        for within in ("libs", os.path.join("lib", "libs"), ""):
            folder = os.path.join(road, within)
            if os.path.isfile(os.path.join(folder, NAMES.get(sys.platform, "libaudiocpp.so"))):
                return folder
    raise RuntimeError("The library of audio.cpp is not here.")


def quiet_cuts(wave, rate, most=28.0, least=18.0):
    """[(start, end)] of the pieces of a long sound, none over `most` seconds, each cut at the quietest
    twentieth of a second after `least`: a word is not cut in two."""
    cuts, start, frame = [], 0, max(1, rate // 20)
    while wave.shape[0] - start > most * rate:
        near = wave[start + int(least * rate):start + int(most * rate)]
        near = near[:near.shape[0] // frame * frame].reshape(-1, frame)
        end = start + int(least * rate) + int((near ** 2).mean(axis=1).argmin()) * frame + frame // 2
        cuts.append((start, end))
        start = end
    return cuts + [(start, wave.shape[0])]


class Engine(object):
    def __init__(self, folder, device, native):
        self.native = native
        # Before the library is loaded: it reads the surroundings it was started in.
        self.wants = dict(native.get("session") or {}, **(espeak(native["espeak"]) if "espeak" in native else {}))
        self.wants.update((key, os.path.join(folder, *name.split("/"))) for key, name in (native.get("beside") or {}).items())
        self.library = Library(library_folder())
        self.registry = self.library.made("registry_create", None)
        config = ModelConfig(told(native["family"]), None, None, None)
        self.model = self.library.made("model_load", self.registry, told(os.path.join(folder, *native["file"].split("/"))), ctypes.byref(config),
                                       self.library.options(native.get("load")))
        # "best" is the graphics card where there is one it can use, whoever made it; a few models want it by name.
        card = (b"metal" if sys.platform == "darwin" else b"vulkan") if native.get("card") else b"best"
        self.where = BackendConfig(b"cpu" if device == "cpu" else card, 0, max(1, min(8, (os.cpu_count() or 4) // 2)))
        self.sessions = {}
        self.rate, self.unended = 24000, False

    def session(self, task):
        if task not in self.sessions:
            self.sessions[task] = self.library.made("session_create", self.model, told(task), b"offline", ctypes.byref(self.where),
                                                    self.library.options(self.wants))
        return self.sessions[task]

    def say(self, ask):
        """A piece said; one cut off at its beginning is said again with another seed, twice at most."""
        for again in range(3):
            try:
                wave = self.said(dict(ask, seed=(ask["seed"] + again * 104729) % 2 ** 31))
            except RuntimeError as error:
                if "produced no audio" not in str(error) or again == 2:
                    raise
                continue
            # A sound effect is as long as was asked, not as its words.
            self.unended = "seconds" not in self.native and wave.shape[0] * QUICKEST < len(ask["text"]) * self.rate
            if not self.unended:
                break
        return wave

    def hear(self, ask):
        """What is said in a sound: {"text", "language", "words": [[start, end, word]]}, the times in seconds."""
        library = self.library
        wave, rate = sample(ask["hear"])
        heard = numpy.ascontiguousarray(wave, dtype=numpy.float32).reshape(-1)
        text, language, words = [], "", []
        for start, end in quiet_cuts(heard, rate):
            one = self.heard(heard[start:end], rate, ask.get("language"))
            text.append(one["text"].strip())
            language = language or one["language"]
            words += [[start / float(rate) + begins, start / float(rate) + ends, word] for begins, ends, word in one["words"]]
        return {"text": " ".join(one for one in text if one), "language": language, "words": words}

    def heard(self, heard, rate, language):
        library = self.library
        heard = numpy.ascontiguousarray(heard)
        request, result = ctypes.c_void_p(library.dll.audiocpp_request_create()), None
        try:
            library("request_set_audio", request, heard.ctypes.data, heard.shape[0], rate, 1)
            for key, value in dict(self.native.get("options") or {}, **({"language": language} if language else {})).items():
                library("request_set_option", request, told(key), told(value))
            result = library.made("session_run", self.session(self.native["task"]), request)
            text, language = ctypes.c_char_p(), ctypes.c_char_p()
            library("result_text", result, ctypes.byref(text), ctypes.byref(language))
            words = []
            for number in range(library.dll.audiocpp_result_word_count(result)):
                word, start, end, sure = ctypes.c_char_p(), ctypes.c_int64(), ctypes.c_int64(), ctypes.c_float()
                library("result_word", result, number, ctypes.byref(word), ctypes.byref(start), ctypes.byref(end), ctypes.byref(sure))
                words.append([start.value / float(rate), end.value / float(rate), (word.value or b"").decode("utf-8", "replace")])
            return {"text": (text.value or b"").decode("utf-8", "replace"), "language": (language.value or b"").decode("utf-8", "replace"), "words": words}
        finally:
            library.dll.audiocpp_request_free(request)
            library.dll.audiocpp_result_free(result)

    def said(self, ask):
        native, library = self.native, self.library
        options = dict(native.get("options") or {}, seed=ask["seed"])
        options.update((native[key], ask[key]) for key in ("seconds", "steps") if key in native and ask.get(key))
        text = spoken(ask["text"]) if native.get("numbers") else ask["text"]
        text = native["form"] % " ".join(text.split()) if "form" in native else text
        request = ctypes.c_void_p(library.dll.audiocpp_request_create())
        result = None
        try:
            library("request_set_text", request, told(text), told(native["tells"].get(ask["language"], ask["language"]) if "tells" in native else ""))
            if ask["speaker"]:
                library("request_set_voice_id", request, told(ask["speaker"]))
            heard = None
            if ask["sample"]:
                wave, rate = sample(ask["sample"])
                heard = numpy.ascontiguousarray(wave, dtype=numpy.float32).reshape(-1)
                library("request_set_voice_audio", request, heard.ctypes.data, heard.shape[0], rate, 1)
                if ask["words"]:
                    options["reference_text"] = ask["words"]
                else:
                    options.update(native.get("wordless") or {})
            if ask["voice"]:
                options.update(instruct=ask["voice"])
            for key, value in options.items():
                library("request_set_option", request, told(key), told(value))
            task = native.get("task") or "tts"
            if ask["sample"]:
                task = native.get("task_sample") or "clon"
            elif ask["voice"]:
                task = native.get("task_told") or task
            used = task in self.sessions
            try:
                result = library.made("session_run", self.session(task), request)
            except RuntimeError:
                if not used:
                    raise
                # What some models take into their preparation (the sample, its words, the seed) may
                # not change within a session: another one is made for it, the model stays loaded.
                library.dll.audiocpp_session_free(self.sessions.pop(task))
                result = library.made("session_run", self.session(task), request)
            samples, frames, rate, channels = ctypes.POINTER(ctypes.c_float)(), ctypes.c_size_t(), ctypes.c_int(), ctypes.c_int()
            library("result_audio", result, ctypes.byref(samples), ctypes.byref(frames), ctypes.byref(rate), ctypes.byref(channels))
            self.rate = rate.value
            made = numpy.ctypeslib.as_array(samples, (frames.value * channels.value,)).copy()
            return made.reshape(-1, channels.value).mean(axis=1)
        finally:
            library.dll.audiocpp_request_free(request)
            library.dll.audiocpp_result_free(result)
