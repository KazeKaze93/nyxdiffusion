"""A short prompt written out into a whole one by TIPO, KBlueLeaf's small prompt models, when one
is on disk: more booru tags after tags, the sentences carried on after sentences.

Written anew from the format TIPO was trained on, as KBlueLeaf's KGen (Apache-2.0) writes it:
meta lines (meta, rating, artist, characters, copyrights, quality, aspect_ratio), a target line
with the length and the task as the model's own tokens, then the content the model goes on
with. Only TIPO's first family is taken (TIPO-100M, TIPO-200M, TIPO-500M and their fine-tunes):
Llama models transformers loads itself. The later ones need code that comes with the model, or
llama.cpp, and are not taken. Nothing is downloaded.

The words the user wrote stay as they are: what TIPO adds comes after them. The tags are put
into TIPO's categories by the tag lists NyxDiffusion has (nyxdiffusion/tag_list.py: the
tagger's list, tagcomplete's lists in the data folder) and the short lists here.
"""
import json
import os
import re
import threading
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .pieces import Pieces
from .words import is_sentences, join as join_words

FOLDERS = ("TIPO", "PromptExpansion")
TASK_TOKEN = "<|tag_to_long|>"
LENGTH = "long"
MOST_TAGS = 54          # tags in all after the model's, at "long" (KGen's TARGET_TIPO_MAX)
SAMPLING = {"temperature": 0.5, "top_p": 0.95, "top_k": 80, "min_p": 0.1, "repetition_penalty": 1.17}
MOST_TOKENS = 512

SPECIAL = set(["1girl", "2girls", "3girls", "4girls", "5girls", "6+girls", "multiple girls",
               "1boy", "2boys", "3boys", "4boys", "5boys", "6+boys", "multiple boys", "male focus",
               "1other", "2others", "3others", "4others", "5others", "6+others", "multiple others", "no humans"])
QUALITY = set(["masterpiece", "best quality", "great quality", "high quality", "good quality", "normal quality",
               "low quality", "worse quality", "worst quality", "amazing quality", "very aesthetic", "aesthetic",
               "displeasing", "very displeasing"])
RATING = set(["safe", "sensitive", "nsfw", "explicit", "general", "questionable", "sfw"])
# tagcomplete's Danbooru categories (and the tagger's: 4 a character, 0 the rest).
CATEGORY = {1: "artist", 3: "copyrights", 4: "characters", 5: "meta"}
META_ORDER = ("meta", "rating", "artist", "characters", "copyrights", "quality")

_LINE = re.compile(r"\n([^:\n]+):(.*(?:\n(?![^:\n]+:).*)*)")


def folders_of(model_folders, data_dir):
    # type: (Any, str) -> List[str]
    """Where TIPO models may be: "TIPO" or "PromptExpansion" beside each of the host's model
    folders, by their real path, and "tipo" in the data folder."""
    found = []  # type: List[str]
    for paths in (model_folders or {}).values():
        for path in paths or []:
            for name in FOLDERS:
                beside = os.path.join(os.path.dirname(os.path.realpath(path)), name)
                if beside not in found:
                    found.append(beside)
    found.append(os.path.join(data_dir, "tipo"))
    return found


def is_tipo(folder):
    # type: (str) -> bool
    """A folder with a Llama model, its weights, a SentencePiece tokenizer and TIPO's tokens."""
    try:
        with open(os.path.join(folder, "config.json"), encoding="utf-8") as handle:
            if json.load(handle).get("model_type") != "llama":
                return False
        names = os.listdir(folder)
    except (IOError, OSError, ValueError):
        return False
    if not any(name.endswith(".safetensors") for name in names) or "tokenizer.model" not in names:
        return False
    for name in ("added_tokens.json", "tokenizer_config.json"):
        try:
            with open(os.path.join(folder, name), encoding="utf-8") as handle:
                if TASK_TOKEN in handle.read():
                    return True
        except (IOError, OSError):
            continue
    return False


def find(folders):
    # type: (Sequence[str]) -> List[str]
    """Every TIPO folder found, the smallest first (the quickest on the CPU)."""
    found = []
    for root in folders:
        if not os.path.isdir(root):
            continue
        for name in sorted(os.listdir(root), key=str.lower):
            folder = os.path.join(root, name)
            if os.path.isdir(folder) and is_tipo(folder) and folder not in found:
                found.append(folder)

    def size(folder):
        return sum(os.path.getsize(os.path.join(folder, name)) for name in os.listdir(folder) if name.endswith(".safetensors"))

    return sorted(found, key=lambda folder: (size(folder), os.path.basename(folder).lower()))


def _plain(tag):
    # type: (str) -> str
    """A tag without the escapes of its brackets and backslashes: a backslash of its own stays."""
    return re.sub(r"\\([\\()])", r"\1", str(tag))


def key_of(tag):
    # type: (str) -> str
    """A tag as compared: no case, underscores as spaces, escapes left out."""
    return " ".join(_plain(tag).replace("_", " ").split()).lower()


def spoken(tag):
    # type: (str) -> str
    """A tag as the words say it: underscores as spaces (a kaomoji's kept), brackets and backslashes escaped."""
    text = tag if re.match(r"^\W*_\W*$", tag) else tag.replace("_", " ")
    return re.sub(r"[\\()]", r"\\\g<0>", _plain(text)).strip()


_BRACKETS = re.compile(r"\(([^()\[\]]*)\)|\[([^()\[\]]*)\]")
_WEIGHT = re.compile(r":\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*$")


def _opened(text):
    # type: (str) -> Tuple[str, List[str]]
    """The words with no brackets, weights, tokens or wildcards, and those with a weight below
    zero, which are left out of them."""
    away = []  # type: List[str]

    def inner(match):
        round_, square = match.group(1), match.group(2)
        body = round_ if round_ is not None else square
        weight = _WEIGHT.search(body)
        if weight:
            body = body[:weight.start()]
        if round_ is not None:
            if weight and float(weight.group(1)) < 0:
                away.append(body)
                return " "
            return body
        # [from:to:when], [to:when], [from::when] and [a|b]: each of its parts.
        parts = body.split("|") if "|" in body else body.split(":") if weight else [body]
        return ", ".join(part.strip() for part in parts if part.strip())

    text = re.sub(r"<[^>]*>", " ", str(text or ""))
    before = None
    while before != text:       # a variant may stand in a variant: from the inside out
        before, text = text, re.sub(r"\{[^{}]*\}", " ", text)
    text = re.sub(r"__[^\s_,](?:[^,\n]*?[^\s_,])?__", " ", text)
    text = re.sub(r"\bBREAK\b", ",", text)
    text = text.replace("\\(", "\x01").replace("\\)", "\x02")
    before = None
    while before != text:
        before, text = text, _BRACKETS.sub(inner, text)
    # Brackets with no other half.
    text = re.sub(r":\s*-?[\d.]+\s*(?=[)\]])", "", text)
    text = re.sub(r"[()\[\]]", "", text)
    return text.replace("\x01", "(").replace("\x02", ")"), [words.replace("\x01", "(").replace("\x02", ")") for words in away]


def plain(text):
    # type: (str) -> str
    """The words as TIPO reads them: LoRA tags, {…} tokens and variants, __wildcards__, BREAK,
    weights and escapes left out, and the words with a weight below zero; the parts of [a:b:0.5]
    and [a|b] apart, the words themselves kept."""
    return _opened(text)[0]


def pushed_away(text):
    # type: (str) -> List[str]
    """The tags with a weight below zero: not wanted in the picture."""
    return [tag for words in _opened(text)[1] for tag in tags_of(words)]


def tags_of(text):
    # type: (str) -> List[str]
    """The tags of words written as tags, each once, in order."""
    found, seen = [], set()
    for piece in re.split(r"[,\n]", plain(text)):
        tag = " ".join(piece.split())
        if tag and key_of(tag) not in seen:
            seen.add(key_of(tag))
            found.append(tag)
    return found


def sorted_tags(tags, categories):
    # type: (Sequence[str], Dict[str, int]) -> Dict[str, List[str]]
    """Tags put into TIPO's categories: special, quality and rating by their lists here, the
    others by `categories` (a tag's key to its tag list category), the rest general."""
    made = dict((name, []) for name in ("special", "general", "quality", "rating") + META_ORDER)  # type: Dict[str, List[str]]
    for tag in tags:
        key = key_of(tag)
        if key in SPECIAL:
            made["special"].append(key)
        elif key in QUALITY:
            made["quality"].append(key)
        elif key in RATING:
            made["rating"].append(key)
        else:
            made[CATEGORY.get(categories.get(key, 0), "general")].append(key)
    return made


def prompt_of(meta, aspect, content, order, task=None, expand=True):
    # type: (Dict[str, List[str]], float, Dict[str, str], Sequence[str], Optional[str], bool) -> str
    """The text TIPO is given, as KGen's apply_tipo_prompt writes it."""
    text = ""
    for key in META_ORDER:
        if meta.get(key):
            text += "%s: %s\n" % (key, ", ".join(meta[key]))
    text += "aspect_ratio: %.1f\n" % aspect
    target = "<|%s|>" % LENGTH + (" <|%s|>" % task if task else "")
    text += "target: %s\n" % target
    for index, key in enumerate(order):
        if content.get(key, "").strip():
            text += "%s: %s\n" % (key, content[key])
        elif index < len(order) - 1:
            text += "%s: \n" % key
    return text.strip() if expand else text + "%s:" % order[-1]


def parsed(text):
    # type: (str) -> Dict[str, str]
    """The lines of what TIPO wrote, the first of each kind kept."""
    text = "\n" + re.sub(r"^(<s>\s*)+|(\s*</s>)+$", "", text.strip()).strip()
    found = {}  # type: Dict[str, str]
    for key, value in _LINE.findall(text):
        key = key.strip()
        if key not in found:
            found[key] = value.strip()
    return found


def new_tags(written, given, most=MOST_TAGS, unwanted=()):
    # type: (str, Sequence[str], int, Sequence[str]) -> List[str]
    """The tags TIPO wrote that the words do not have and that are not `unwanted`, as the words say them, so many that
    there are at most `most` in all (always a few)."""
    have = set(key_of(tag) for tag in list(given) + list(unwanted))
    found = []
    for piece in written.split(","):
        tag = piece.strip()
        if not tag or tag == "<|empty|>" or key_of(tag) in have:
            continue
        have.add(key_of(tag))
        found.append(spoken(tag))
    return found[:max(most - len(given), 6)]


def carried_on(written, given):
    # type: (str, str) -> str
    """What TIPO wrote after the sentences it was given: the sentences of its text that the
    given ones do not have."""
    written = " ".join(written.split())
    start = " ".join(given.split())
    if written.lower().startswith(start.lower()):
        rest = written[len(start):].strip()
    else:
        known = set(part.strip().lower() for part in re.split(r"(?<=[.!?])\s+", start) if part.strip())
        rest = " ".join(part for part in re.split(r"(?<=[.!?])\s+", written) if part.strip() and part.strip().lower() not in known)
    # TIPO writes its sentences in lower case: each begins with a capital here.
    return re.sub(r"(^|[.!?]\s+)([a-z])", lambda match: match.group(1) + match.group(2).upper(), rest)


def torch_float32():
    import torch

    return torch.float32


class Tipo(object):
    """One TIPO folder; the model is loaded at the first use and kept, on the CPU."""

    def __init__(self, folder):
        # type: (str) -> None
        self.folder = folder
        self.name = os.path.basename(folder)
        self._model = None  # type: Any
        self._tokenizer = None  # type: Any
        self._lock = threading.Lock()

    def _load(self):
        if self._model is None:
            import transformers

            # The tokenizer is NyxDiffusion's own (nyxdiffusion/pieces.py): transformers' needs
            # sentencepiece, which not every host has, and reads this model file differently
            # from one version to the next.
            self._tokenizer = Pieces(self.folder)
            self._model = transformers.LlamaForCausalLM.from_pretrained(self.folder, trust_remote_code=False,
                                                                       torch_dtype=torch_float32()).eval().to("cpu")
        return self._model

    def _write(self, prompt, seed):
        # type: (str, int) -> str
        import torch

        model = self._load()
        ids = torch.tensor([self._tokenizer.encode(prompt)], dtype=torch.long)
        torch.manual_seed(int(seed))
        with torch.inference_mode():
            made = model.generate(input_ids=ids, attention_mask=torch.ones_like(ids), do_sample=True, max_new_tokens=MOST_TOKENS,
                                  min_new_tokens=2, use_cache=True, eos_token_id=self._tokenizer.eos,
                                  pad_token_id=self._tokenizer.eos, **SAMPLING)
        return self._tokenizer.decode(made[0].tolist())

    def expand(self, words, width, height, seed, categories, negative=""):
        # type: (str, int, int, int, Dict[str, int], str) -> Dict[str, Any]
        """{"text": the words with TIPO's after them, "added": what was added, "model"}.
        Tags get more tags, none that stands in the negative prompt; sentences are carried on."""
        aspect = float(width) / float(height) if width and height else 1.0
        sentences = is_sentences(words)
        with self._lock:
            if sentences:
                given = " ".join(plain(words).split())
                # The model goes on with the last line, the sentences, then writes tags (not taken).
                prompt = prompt_of({}, aspect, {"long": given}, ("long", "tag"), "long_to_tag", expand=True)
                added = carried_on(parsed(self._write(prompt, seed)).get("long", ""), given)
                text = join_words([words, added]) if added else words
                return {"text": text, "added": added, "model": self.name}
            given_tags = tags_of(words)
            sort = sorted_tags(given_tags, categories)
            general = sort["special"] + sort["general"]
            prompt = prompt_of(sort, aspect, {"tag": ", ".join(general)}, ("tag",), None, expand=True)
            fresh = new_tags(parsed(self._write(prompt, seed)).get("tag", ""), given_tags, unwanted=pushed_away(words) + tags_of(negative))
            added = ", ".join(fresh)
            return {"text": join_words([words, added]) if added else words, "added": added, "model": self.name}
