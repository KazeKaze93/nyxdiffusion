"""Reference cards: pictures the model is asked to follow.

A reference card is a picture kept beside the library, to be put into a request in one of
three ways: for its pose, for how its character looks, or for its style. How a host follows
each of them is the host's matter (host.references()); the core keeps the pictures and says
which of them a request has.
"""
import io
import json
import os
import re
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

from PIL import Image

from .segment import clean_box
from .shared import Guard, read_kept, settled

KINDS = ("pose", "character", "style", "face")
MAX_IN_REQUEST = 3
MAX_SIDE = 2048            # a larger picture is made smaller when it is taken in
THUMB_SIDE = 320
WEIGHT = (0.1, 2.0)
START_MOST = 0.9  # a character may be left out of this share of the steps at most, from the first
MAX_BYTES = 64 * 1024 * 1024
MAX_NAME = 80

# The image encoders an IP-Adapter model reads a picture through, as Forge and reForge name
# their preprocessors and the files those read (and fetch, when they are missing).
ENCODERS = {"G": ("CLIP-ViT-bigG (IPAdapter)", "CLIP-ViT-bigG.safetensors"),
            "H": ("CLIP-ViT-H (IPAdapter)", "CLIP-ViT-H-14.safetensors")}


def style_adapter(models, usable):
    # type: (List[str], Any) -> Optional[Dict[str, str]]
    """The IP-Adapter model to follow a style with on an SDXL checkpoint, of the model names
    a host has, as {"model", "encoder"}; None when none of them will do.

    usable: the keys of ENCODERS whose preprocessor and encoder file the host has.

    An adapter trained for the NoobAI line comes first: the checkpoints NyxDiffusion is used with
    are of that line, and on them the standard adapters give color casts and stripes instead
    of the style (tried on reForge). The standard ones follow, for a plain SDXL checkpoint.
    Not taken: adapters for faces, and adapters that need a preprocessor of their own."""
    found = []
    for name in models:
        low = name.lower()
        if "noob" in low and "ipa" in low.replace("-", "").replace("_", ""):
            found.append((0, name, "G"))                      # NOOB-IPA-MARK1: trained with CLIP-ViT-bigG
        elif "ip-adapter" in low and "sdxl" in low and "face" not in low:
            encoder = "H" if "vit-h" in low else "G"
            found.append((2 if "plus" in low else 1, name, encoder))
    for _, name, encoder in sorted(found, key=lambda one: (one[0], one[1].lower())):
        if encoder in usable:
            return {"model": name, "encoder": encoder}
    return None


def dealt(picks, number):
    # type: (List[Dict[str, Any]], int) -> List[Dict[str, Any]]
    """The references of the picture `number` of a batch: all those for every picture, and one of
    those that take turns."""
    turns = [pick for pick in picks if pick.get("turn")]
    mine = turns[number % len(turns)] if turns else None
    return [pick for pick in picks if not pick.get("turn") or pick is mine]


class References(object):
    def __init__(self, folder):
        # type: (str) -> None
        self.folder = folder
        self.index_file = os.path.join(folder, "index.json")
        self._cards = {}  # type: Dict[str, Dict[str, Any]]
        # Another host may keep the same cards: see shared.Guard.
        self._lock = Guard(self.index_file, self._load)
        if os.path.isdir(folder):
            with self._lock:
                pass

    def _load(self):
        cards = {}  # type: Dict[str, Dict[str, Any]]
        saved = read_kept(self.index_file)
        listed = saved.get("cards") if isinstance(saved, dict) else None
        for card in listed if isinstance(listed, list) else []:
            if isinstance(card, dict) and self._ours(card.get("id")) and os.path.isfile(self._file(card["id"], False)):
                cards[card["id"]] = card
        self._cards = cards

    @staticmethod
    def _ours(card_id):
        return isinstance(card_id, str) and re.match(r"^[0-9a-f]{32}$", card_id) is not None

    def _file(self, card_id, thumb):
        return os.path.join(self.folder, "%s%s" % (card_id, "-thumb.jpg" if thumb else ".png"))

    def _save(self):
        self._lock.sure()
        temp = self.index_file + ".tmp"
        with io.open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"version": 1, "cards": list(self._cards.values())}, ensure_ascii=False))
            settled(handle)
        os.replace(temp, self.index_file)
        self._lock.saved()

    def add(self, image, name="", pose=None, source=""):
        # type: (Image.Image, str, Optional[Dict[str, Any]], str) -> Dict[str, Any]
        """Keep a picture as a reference card. A very large one is made smaller: no host
        follows a reference at more than its own size. `pose`: a pose set by hand, {"figures",
        "width", "height"} (nyxdiffusion.pose_edit), whose skeleton the picture is. `source`: the picture of the
        library it is, kept as "from" (of_picture)."""
        if image.mode in ("RGBA", "LA"):
            # Its clear parts white, as the library shows them: what lies under them is not a picture.
            flat = Image.new("RGB", image.size, (255, 255, 255))
            flat.paste(image, (0, 0), image.getchannel("A"))
            image = flat
        image = image.convert("RGB")
        if max(image.size) > MAX_SIDE:
            image.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
        card_id = uuid.uuid4().hex
        card = {"id": card_id, "name": str(name or "")[:MAX_NAME], "width": image.width, "height": image.height,
                "created": time.time()}
        if pose is not None:
            card["pose"] = pose
        if source:
            card["from"] = source
        os.makedirs(self.folder, exist_ok=True)
        with self._lock:
            image.save(self._file(card_id, False), "PNG")
            thumb = image.copy()
            thumb.thumbnail((THUMB_SIDE, THUMB_SIDE), Image.LANCZOS)
            thumb.save(self._file(card_id, True), "JPEG", quality=88)
            self._cards[card_id] = card
            self._save()
        return dict(card)

    def list(self):
        # type: () -> List[Dict[str, Any]]
        """Every card, newest first; one with no time it was made (an index edited by hand) last."""
        def made(card):
            created = card.get("created")
            return -created if isinstance(created, (int, float)) and not isinstance(created, bool) else 0
        with self._lock:
            return sorted((dict(card) for card in self._cards.values()), key=made)

    def of_picture(self, picture_id):
        # type: (str) -> Optional[Dict[str, Any]]
        """The card kept of a picture of the library, the first one; None when there is none."""
        with self._lock:
            return next((dict(card) for card in self._cards.values() if picture_id and card.get("from") == picture_id), None)

    def has(self, card_id):
        with self._lock:
            return card_id in self._cards

    def path(self, card_id, thumb=False):
        # type: (str, bool) -> Optional[str]
        """The file of a card, or None for an id that is not one. The id is looked up, never
        joined into a path as it came."""
        with self._lock:
            if card_id not in self._cards:
                return None
        return self._file(card_id, thumb)

    def pose_of(self, card_id):
        # type: (str) -> Optional[Dict[str, Any]]
        """The pose set by hand a card is the skeleton of, or None for a picture."""
        with self._lock:
            pose = (self._cards.get(card_id) or {}).get("pose")
        return pose if isinstance(pose, dict) and isinstance(pose.get("figures"), list) else None

    def name_of(self, card_id):
        # type: (str) -> str
        with self._lock:
            return str((self._cards.get(card_id) or {}).get("name") or "")

    def open(self, card_id):
        # type: (str) -> Optional[Image.Image]
        path = self.path(card_id)
        if path is None or not os.path.isfile(path):
            return None
        with Image.open(path) as image:
            return image.convert("RGB")

    def delete(self, card_id):
        # type: (str) -> bool
        with self._lock:
            if self._cards.pop(card_id, None) is None:
                return False
            self._save()
            for thumb in (False, True):
                try:
                    os.remove(self._file(card_id, thumb))
                except OSError:
                    pass
        return True

    def clean(self, given, kinds):
        # type: (Any, List[str]) -> List[Dict[str, Any]]
        """The references of a request as [{"id", "kind", "weight"}]: cards that exist, in a
        way the host can follow, each card once, in the order given. A face has its "box" too
        (segment.clean_box), where one was chosen. A character may have "turn" (each picture of
        the batch follows one of those that say so, dealt()) and "start", the share of the steps
        it is followed from."""
        picks = []
        seen = set()
        for pick in given if isinstance(given, list) else []:
            if not isinstance(pick, dict):
                continue
            card_id, kind, weight = pick.get("id"), pick.get("kind"), pick.get("weight")
            # The type first: an id that is a list or an object cannot be looked up in `seen`.
            if not isinstance(card_id, str) or card_id in seen or kind not in kinds or not self.has(card_id):
                continue
            if isinstance(weight, bool) or not isinstance(weight, (int, float)) or weight != weight:
                weight = 1.0
            seen.add(card_id)
            picks.append({"id": card_id, "kind": kind, "weight": round(max(WEIGHT[0], min(WEIGHT[1], float(weight))), 2)})
            box = clean_box(pick.get("box")) if kind == "face" else None
            if box:
                picks[-1]["box"] = box
            if kind == "character":
                if pick.get("turn") is True:
                    picks[-1]["turn"] = True
                start = pick.get("start")
                if not isinstance(start, bool) and isinstance(start, (int, float)) and start == start:
                    start = round(max(0.0, min(START_MOST, float(start))), 2)
                    if start:
                        picks[-1]["start"] = start
            if len(picks) >= MAX_IN_REQUEST:
                break
        return picks
