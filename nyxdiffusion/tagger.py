"""Booru tags read off a picture, for its words: a WD tagger (SmilingWolf's, ONNX) run on the CPU.

The model is used only when it is already on disk: a folder holding model.onnx and
selected_tags.csv, under a "Taggers" folder beside the host's model folders (the real folder,
past any link) or under NyxDiffusion's own data folder. Nothing is ever downloaded here.

A picture is made square on white, brought to the model's size, in BGR, 0..255, as the tagger's
own code does. Each tag has a probability; general tags are kept from GENERAL up, characters
from CHARACTER up, and the rating is the likeliest of the four.
"""
import csv
import io
import os
import threading
from typing import Any, Dict, List, Optional, Sequence, Tuple

GENERAL = 0.35
CHARACTER = 0.85
MOST_TAGS = 60
FOLDER = "Taggers"
RATINGS = 9      # selected_tags.csv's category numbers
GENERALS = 0
CHARACTERS = 4
# Tags that are faces drawn with underscores, kept as they are written.
KAOMOJI = {"0_0", "(o)_(o)", "+_+", "+_-", "._.", "<o>_<o>", "<|>_<|>", "=_=", ">_<", "3_3", "6_9", ">_o", "@_@", "^_^",
           "o_o", "u_u", "x_x", "|_|", "||_||"}


def folders_of(model_folders, data_dir):
    # type: (Dict[str, List[str]], str) -> List[str]
    """Where taggers may be: "Taggers" beside each of the host's model folders, by their real
    path, and in the data folder."""
    found = []
    for paths in (model_folders or {}).values():
        for path in paths or []:
            beside = os.path.join(os.path.dirname(os.path.realpath(path)), FOLDER)
            if beside not in found:
                found.append(beside)
    found.append(os.path.join(data_dir, "taggers"))
    return found


def find(folders):
    # type: (Sequence[str]) -> Optional[str]
    """The first tagger folder (one with model.onnx and selected_tags.csv), or None."""
    for root in folders:
        if not os.path.isdir(root):
            continue
        for name in sorted(os.listdir(root), key=str.lower):
            folder = os.path.join(root, name)
            if os.path.isfile(os.path.join(folder, "model.onnx")) and os.path.isfile(os.path.join(folder, "selected_tags.csv")):
                return folder
    return None


def read_tags(path):
    # type: (str) -> List[Tuple[str, int]]
    """(name, category) of each of the model's outputs, in order."""
    with io.open(path, encoding="utf-8") as handle:
        return [(row["name"], int(row["category"])) for row in csv.DictReader(handle)]


def prepared(image, size):
    # type: (Any, int) -> Any
    """A picture as the model takes it: square on white, size x size, BGR float32, a batch of one."""
    import numpy as np
    from PIL import Image

    picture = image.convert("RGBA")
    flat = Image.new("RGBA", picture.size, (255, 255, 255, 255))
    flat.alpha_composite(picture)
    picture = flat.convert("RGB")
    side = max(picture.size)
    square = Image.new("RGB", (side, side), (255, 255, 255))
    square.paste(picture, ((side - picture.width) // 2, (side - picture.height) // 2))
    square = square.resize((size, size), Image.BICUBIC)
    return np.asarray(square, dtype=np.float32)[:, :, ::-1][None].copy()


def spoken(name):
    # type: (str) -> str
    """A tag as words go: underscores as spaces, but a kaomoji kept; brackets escaped, as the
    A1111 family's prompts read them as weights, and a backslash, which would escape what follows it."""
    text = name if name in KAOMOJI else name.replace("_", " ")
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def chosen(scores, names, general=GENERAL, character=CHARACTER):
    # type: (Sequence[float], Sequence[Tuple[str, int]], float, float) -> Dict[str, Any]
    """What the probabilities say: {"rating", "characters", "general": [[tag, score]], "words"}."""
    ratings, characters, generals = [], [], []
    for (name, category), score in zip(names, scores):
        score = float(score)
        if category == RATINGS:
            ratings.append((score, name))
        elif category == CHARACTERS and score >= character:
            characters.append((score, name))
        elif category == GENERALS and score >= general:
            generals.append((score, name))
    characters.sort(reverse=True)
    generals.sort(reverse=True)
    generals = generals[:MOST_TAGS]
    words = [spoken(name) for _, name in characters] + [spoken(name) for _, name in generals]
    return {"rating": max(ratings)[1] if ratings else "",
            "characters": [[name, round(score, 3)] for score, name in characters],
            "general": [[name, round(score, 3)] for score, name in generals],
            "words": ", ".join(words)}


class Tagger(object):
    """One tagger folder; its model is loaded at the first picture and kept."""

    def __init__(self, folder):
        # type: (str) -> None
        self.folder = folder
        self.name = os.path.basename(folder)
        self._session = None  # type: Any
        self._names = None  # type: Optional[List[Tuple[str, int]]]
        self._lock = threading.Lock()

    def _load(self):
        import onnxruntime

        if self._session is None:
            # The CPU alone: the card is the host's, for its passes.
            self._session = onnxruntime.InferenceSession(os.path.join(self.folder, "model.onnx"), providers=["CPUExecutionProvider"])
            self._names = read_tags(os.path.join(self.folder, "selected_tags.csv"))
        return self._session

    def vocabulary(self):
        # type: () -> set
        """Every general and character tag the model knows, written with spaces."""
        with self._lock:
            self._load()
        return set(name.replace("_", " ") for name, category in self._names or [] if category in (GENERALS, CHARACTERS))

    def seen(self, image, general=GENERAL):
        # type: (Any, float) -> set
        """The general and character tags a picture shows, written with spaces."""
        made = self.tags(image, general=general)
        return set(name.replace("_", " ") for name, _ in made["general"] + made["characters"])

    def tags(self, image, general=GENERAL, character=CHARACTER):
        # type: (Any, float, float) -> Dict[str, Any]
        with self._lock:
            session = self._load()
            given = session.get_inputs()[0]
            size = int(given.shape[1]) if isinstance(given.shape[1], int) else 448
            scores = session.run(None, {given.name: prepared(image, size)})[0][0]
        return dict(chosen(scores, self._names or [], general, character), tagger=self.name)
