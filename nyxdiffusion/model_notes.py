"""NyxDiffusion's own notes on the host's models: what the user marks and sets for a checkpoint, a
LoRA or an embedding, kept in NyxDiffusion's data folder. The host's files are only read.

A note is keyed by the model's kind and its file as the index gives it (model_index.py:
"loras/character/Name.safetensors"). It keeps the file's sha256 when the index knows it, so a
note follows its file to another folder.

What a note can hold:
- favourite: true or false;
- weight: the weight to put a LoRA in with (-2 to 2);
- triggers: the trigger words chosen to go in with it, a list of short texts;
- note: the user's own words;
- defaults: for a checkpoint, the settings a sheet starts with: steps, cfg, sampler,
  scheduler, width, height; how its pictures are finished where that is not set by hand:
  scale, denoise, upscaler; and the line of models it belongs to (line: NoobAI, Pony...), for
  a checkpoint whose file does not say it.
"""
import json
import os
from typing import Any, Dict, Optional

from .shared import Guard, read_kept, settled

KINDS = ("checkpoints", "loras", "embeddings")
WEIGHT = (-2.0, 2.0)
MOST_TRIGGERS = 50
MOST_TRIGGER = 200
MOST_NOTE = 2000
MOST_NAME = 80
MOST_ENCODERS = 4  # HiDream reads its prompt with four
MOST_FILE = 500    # a file with the folders it is in: a name cut short is another file
MOST_LINE = 40
DEFAULT_LIMITS = {"steps": (1, 150), "cfg": (1.0, 30.0), "guidance": (0.1, 30.0), "width": (256, 2048), "height": (256, 2048),
                  "scale": (1.0, 4.0), "denoise": (0.05, 1.0)}
FIELDS = ("favourite", "weight", "triggers", "note", "defaults")


def key_of(kind, file):
    # type: (str, str) -> str
    return "%s/%s" % (kind, str(file).replace("\\", "/"))


def _number(value):
    return None if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value else value


def clean_defaults(given):
    # type: (Any) -> Dict[str, Any]
    """A checkpoint's own starting settings, each only when usable; sizes are multiples of 8."""
    if not isinstance(given, dict):
        return {}
    made = {}  # type: Dict[str, Any]
    for key, (low, high) in DEFAULT_LIMITS.items():
        value = _number(given.get(key))
        if value is None:
            continue
        value = max(low, min(high, value))
        if key in ("cfg", "guidance", "scale", "denoise"):
            made[key] = round(float(value), 2)
        elif key in ("width", "height"):
            made[key] = max(low, int(round(value / 8.0)) * 8)
        else:
            made[key] = int(round(value))
    for key in ("sampler", "scheduler", "upscaler"):
        if isinstance(given.get(key), str) and given[key].strip():
            made[key] = given[key].strip()[:MOST_NAME]
    # The parts of a model only ComfyUI's core knows, where they were chosen by hand.
    if isinstance(given.get("vae"), str) and given["vae"].strip():
        made["vae"] = given["vae"].strip()[:MOST_FILE]
    named = given.get("encoders") if isinstance(given.get("encoders"), list) else []
    encoders = [name.strip()[:MOST_FILE] for name in named if isinstance(name, str) and name.strip()][:MOST_ENCODERS]
    if encoders:
        made["encoders"] = encoders
    # A family of checkpoints is any name: the user may write one of their own.
    line = given.get("line")
    if isinstance(line, str) and line.strip():
        made["line"] = line.strip()[:MOST_LINE]
    return made


def clean_change(given):
    # type: (Any) -> Dict[str, Any]
    """What a change sets, checked: {field: value}, where None takes the field away."""
    if not isinstance(given, dict):
        return {}
    made = {}  # type: Dict[str, Any]
    if "favourite" in given:
        made["favourite"] = given["favourite"] is True or None
    if "weight" in given:
        value = _number(given["weight"])
        made["weight"] = None if value is None else round(max(WEIGHT[0], min(WEIGHT[1], float(value))), 2)
    if "triggers" in given:
        found = given["triggers"] if isinstance(given["triggers"], list) else []
        words = []
        for word in found:
            if isinstance(word, str) and word.strip() and word.strip()[:MOST_TRIGGER] not in words:
                words.append(word.strip()[:MOST_TRIGGER])
        # An empty list is a choice too: none of its words go in.
        made["triggers"] = words[:MOST_TRIGGERS] if isinstance(given["triggers"], list) else None
    if "note" in given:
        text = given["note"] if isinstance(given["note"], str) else ""
        made["note"] = text.strip()[:MOST_NOTE] or None
    if "defaults" in given:
        made["defaults"] = clean_defaults(given["defaults"]) or None
    return made


def _same(note, sha256, size):
    # type: (Dict[str, Any], str, int) -> bool
    """Whether a note is of this very file, as far as can be told: by the sha256, else by the size."""
    if note.get("sha256") and sha256:
        return note["sha256"] == sha256.lower()
    return not (note.get("size") and size) or note["size"] == size


def _place(notes, kind, file, sha256, size):
    # type: (Dict[str, Dict[str, Any]], str, str, str, int) -> Optional[str]
    """The key the note of a model is kept under, None when it has none."""
    key = key_of(kind, file)
    for name in [key] + [name for name in notes if name.startswith(key + "#")]:
        if name in notes and _same(notes[name], sha256, size):
            return name
    if sha256:
        return next((name for name, note in notes.items() if name.startswith(kind + "/") and note.get("sha256") == sha256.lower()), None)
    return None


class ModelNotes(object):
    """The notes, in one JSON file."""

    def __init__(self, path):
        # type: (str) -> None
        self.path = path
        # The app's server changes the notes too (app/server/src/models.rs): they are read again
        # whenever the file changed, so a sheet starts from a checkpoint's defaults as they are
        # now, and both write under one lock file.
        self._lock = Guard(path, self._reload)
        self._notes = None  # type: Optional[Dict[str, Dict[str, Any]]]

    def _reload(self):
        self._notes = None

    def _load(self):
        if self._notes is None:
            self._notes = {}
            found = read_kept(self.path)
            if isinstance(found, dict) and isinstance(found.get("notes"), dict):
                self._notes = dict((key, value) for key, value in found["notes"].items() if isinstance(value, dict))
        return self._notes

    def _save(self):
        self._lock.sure()
        os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
        temporary = self.path + ".tmp"
        with open(temporary, "w", encoding="utf-8") as target:
            json.dump({"notes": self._notes}, target, ensure_ascii=False, indent=1)
            settled(target)
        os.replace(temporary, self.path)
        self._lock.saved()

    def all(self):
        # type: () -> Dict[str, Dict[str, Any]]
        with self._lock:
            return dict((key, dict(value)) for key, value in self._load().items())

    def find(self, kind, file, sha256="", size=0):
        # type: (str, str, str, int) -> Dict[str, Any]
        """The note of a model, by its file, else by its sha256 (a file that was moved); {}. That
        of another model that had the name before is not its own."""
        notes = self.all()
        found = notes.get(_place(notes, kind, file, sha256, size) or "")
        return dict((field, found[field]) for field in FIELDS if field in found) if found else {}

    def change(self, kind, file, given, sha256="", size=0):
        # type: (str, str, Any, str, int) -> Dict[str, Any]
        """Set what given says on a model's note and give the note back. A note with nothing
        left in it is taken away."""
        if kind not in KINDS or not str(file or "").strip():
            raise ValueError("A note is for a model of a kind: checkpoints, loras or embeddings.")
        change = clean_change(given)
        with self._lock:
            notes = self._load()
            key = key_of(kind, file)
            old = _place(notes, kind, file, sha256, size)
            if old != key:
                if key in notes:
                    # Another model had this name: its note waits aside for it to come back.
                    was = notes.pop(key)
                    notes["%s#%s" % (key, was.get("sha256") or was.get("size"))] = was
                if old is not None:
                    # The note of the same file under its old place moves with it.
                    notes[key] = notes.pop(old)
            note = dict(notes.get(key) or {})
            for field, value in change.items():
                if value is None:
                    note.pop(field, None)
                else:
                    note[field] = value
            if sha256:
                note["sha256"] = sha256.lower()
            if size:
                note["size"] = size
            else:
                note.pop("size", None)
            if any(field in note for field in FIELDS):
                notes[key] = note
            else:
                notes.pop(key, None)
            self._save()
            return dict((field, note[field]) for field in FIELDS if field in note)
