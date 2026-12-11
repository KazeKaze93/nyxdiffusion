"""A picture described in sentences, for words a model with a language encoder reads: a captioner
beside the tagger (nyxdiffusion/tagger.py), run with transformers' own model classes.

The model is used only when it is already on disk: a folder holding a transformers model
(config.json and its weights) under a "Captioners" folder beside the host's model folders (the
real folder, past any link) or under NyxDiffusion's own data folder. Nothing is ever downloaded,
and no code that comes with a model is run: a family transformers does not have itself is not
taken. Families taken:

- florence2: Microsoft's Florence-2 (the transformers port, florence-community/Florence-2-*),
  its "more detailed caption" task: small and quick, also on the CPU;
- qwen2_5_vl, qwen3_vl: Qwen's vision-language models, asked for a paragraph to make the
  picture from: longer and closer, best on the graphics card;
- llava: JoyCaption (fancyfeast/llama-joycaption-*-hf-llava), a LLaVA made for captions, asked
  in the words it was taught (JOY_ASK), with its own system message: it also names what a
  general model will not, and it is larger (8B).

On the graphics card when there is one, the model fits it and nothing else is being made
(`busy` says so): the host is first asked to make room for it, and after the caption the model
goes back to the computer's memory, so the host's models have the card again. Else on the CPU,
which for an 8B model takes minutes.
"""
import json
import os
import threading
from typing import Any, Callable, List, Optional, Sequence

FOLDER = "Captioners"
FAMILIES = ("florence2", "qwen2_5_vl", "qwen3_vl", "llava")
FLORENCE_TASK = "<MORE_DETAILED_CAPTION>"
ASK = ("Describe this picture in one paragraph, as a prompt to make it with an image model: who or what is in it, "
       "what they look like and wear, what they do, where they are, the light, the colours and the style of the picture. "
       "Plain sentences, no lists, no introduction.")
JOY_SYSTEM = "You are a helpful image captioner."
JOY_ASK = "Write a long descriptive caption for this image in a formal tone."
MOST_TOKENS = 320
FITS = 1.2  # a model goes to the graphics card when the card holds this many times its size


def folders_of(model_folders, data_dir):
    # type: (Any, str) -> List[str]
    """Where captioners may be: "Captioners" beside each of the host's model folders, by their
    real path, and in the data folder."""
    found = []
    for paths in (model_folders or {}).values():
        for path in paths or []:
            beside = os.path.join(os.path.dirname(os.path.realpath(path)), FOLDER)
            if beside not in found:
                found.append(beside)
    found.append(os.path.join(data_dir, "captioners"))
    return found


def family_of(folder):
    # type: (str) -> Optional[str]
    """The family of a model folder when it is one taken here, else None."""
    try:
        with open(os.path.join(folder, "config.json"), encoding="utf-8") as handle:
            config = json.load(handle)
    except (IOError, OSError, ValueError):
        return None
    kind = str(config.get("model_type") or "")
    has_weights = any(name.endswith(".safetensors") for name in os.listdir(folder))
    return kind if kind in FAMILIES and has_weights else None


def find(folders):
    # type: (Sequence[str]) -> List[str]
    """Every captioner folder found, Florence-2 first (the quickest), then by name."""
    found = []
    for root in folders:
        if not os.path.isdir(root):
            continue
        for name in sorted(os.listdir(root), key=str.lower):
            folder = os.path.join(root, name)
            if os.path.isdir(folder) and family_of(folder):
                found.append(folder)
    found.sort(key=lambda folder: (family_of(folder) != "florence2", os.path.basename(folder).lower()))
    return found


def cleaned(text):
    # type: (str) -> str
    """A caption as words: one paragraph, no line breaks, no wrapping quotes."""
    text = " ".join(str(text or "").split())
    if len(text) > 1 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    return text


def chat_messages(family, picture):
    # type: (str, Any) -> List[dict]
    """What a chat captioner is asked: JoyCaption in its own words after its system message,
    as plain texts (its chat template puts the picture's place into the first one), the others
    in ASK with the picture."""
    if family == "llava":
        return [{"role": "system", "content": JOY_SYSTEM}, {"role": "user", "content": JOY_ASK}]
    return [{"role": "user", "content": [{"type": "image", "image": picture}, {"type": "text", "text": ASK}]}]


class Captioner(object):
    """One captioner folder; its model is loaded at the first picture and kept in memory."""

    def __init__(self, folder, make_room=None, busy=None):
        # type: (str, Optional[Callable[[int], None]], Optional[Callable[[], bool]]) -> None
        self.folder = folder
        self.name = os.path.basename(folder)
        self.family = family_of(folder) or ""
        self.make_room = make_room
        self.busy = busy
        self._model = None  # type: Any
        self._processor = None  # type: Any
        self._lock = threading.Lock()

    def _load(self):
        if self._model is None:
            import transformers

            if self.family == "florence2":
                kind = transformers.Florence2ForConditionalGeneration
            else:
                kind = transformers.AutoModelForImageTextToText
            # Never the model's own code: only what transformers has itself.
            self._processor = transformers.AutoProcessor.from_pretrained(self.folder, trust_remote_code=False)
            self._model = kind.from_pretrained(self.folder, trust_remote_code=False, torch_dtype="auto").eval().to("cpu")
        return self._model

    def _size(self):
        # type: () -> int
        return sum(part.numel() * part.element_size() for part in self._model.parameters())

    def _device(self):
        import torch

        if not torch.cuda.is_available() or (self.busy is not None and self.busy()):
            return "cpu"
        if self._size() * FITS > torch.cuda.get_device_properties(0).total_memory:
            return "cpu"
        return "cuda"

    def describe(self, image):
        # type: (Any) -> dict
        """{"text": the picture in sentences, "captioner": its folder's name, "device"}."""
        import torch

        with self._lock:
            model = self._load()
            device = self._device()
            if device == "cuda" and self.make_room is not None:
                self.make_room(int(self._size() * 1.5))
            dtype = torch.bfloat16 if device == "cuda" else torch.float32
            model.to(device=device, dtype=dtype)
            try:
                picture = image.convert("RGB")
                with torch.inference_mode():
                    text = self._florence(picture, device, dtype) if self.family == "florence2" else self._chat(picture, device)
            finally:
                if device == "cuda":
                    model.to("cpu")
                    torch.cuda.empty_cache()
        return {"text": cleaned(text), "captioner": self.name, "device": device}

    def _florence(self, picture, device, dtype):
        inputs = self._processor(text=FLORENCE_TASK, images=picture, return_tensors="pt").to(device)
        inputs["pixel_values"] = inputs["pixel_values"].to(dtype)
        made = self._model.generate(**inputs, max_new_tokens=MOST_TOKENS, num_beams=3, do_sample=False)
        text = self._processor.batch_decode(made, skip_special_tokens=False)[0]
        parsed = self._processor.post_process_generation(text, task=FLORENCE_TASK, image_size=picture.size)
        return parsed.get(FLORENCE_TASK, text) if isinstance(parsed, dict) else text

    def _chat(self, picture, device):
        messages = chat_messages(self.family, picture)
        if self.family == "llava":
            text = self._processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
            inputs = self._processor(text=[text], images=[picture], return_tensors="pt").to(device)
            inputs["pixel_values"] = inputs["pixel_values"].to(self._model.dtype)
        else:
            inputs = self._processor.apply_chat_template(messages, tokenize=True, add_generation_prompt=True, return_dict=True,
                                                         return_tensors="pt").to(device)
        made = self._model.generate(**inputs, max_new_tokens=MOST_TOKENS, do_sample=False)
        return self._processor.batch_decode(made[:, inputs["input_ids"].shape[1]:], skip_special_tokens=True)[0]
