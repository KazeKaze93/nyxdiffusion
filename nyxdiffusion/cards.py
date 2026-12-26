"""Cards: the styles of the CSV packs, as the pieces a request is put together from.

A pack is a styles CSV of the A1111 family: name, prompt, negative_prompt, and in the packs of
Style Grid also description and category. A card is one row. It is known by its pack and its
name together, never by its name alone: the same name can be in several packs with different
content.

The packs are only read. The rules for reading a row and for putting prompts together are
those of Style Grid, so a request made of cards here gives the prompt it would give there.
"""
import csv
import io
import os
import threading
from collections import OrderedDict
from typing import Any, Callable, Dict, List, Optional, Tuple

from .tools.stylegrid.prompt_ops import dedup_prompt, drop_shared_tags
from .words import is_sentences, join as join_words

MAX_CARDS = 200      # in one request
PAGE = 200          # cards in one answer of find()
PLACEHOLDER = "{prompt}"


def csv_files(folder):
    # type: (str) -> List[str]
    """The CSV files of a folder, by name."""
    if not folder or not os.path.isdir(folder):
        return []
    return [os.path.join(folder, name) for name in sorted(os.listdir(folder)) if name.lower().endswith(".csv")]


def read_pack(path, source=None):
    # type: (str, Optional[str]) -> List[Dict[str, str]]
    """The cards of one CSV, in its order. A file that cannot be read gives none. source is the
    pack's name: the file's name unless given (an add-on's pack is <add-on>/<file name>)."""
    source = source or os.path.basename(path)
    cards = []
    try:
        with io.open(path, "r", encoding="utf-8-sig", newline="") as handle:
            header = False
            for row in csv.reader(handle):
                if not row or all(cell.strip() == "" for cell in row):
                    continue
                if not header:
                    header = True
                    if row[0].strip().lower() == "name":
                        continue
                cell = lambda index: row[index].strip() if len(row) > index else ""  # noqa: E731
                if cell(0):
                    category, title = _category(cell(0), cell(4), source)
                    cards.append({"source": source, "name": cell(0), "title": title, "category": category,
                                  "description": cell(3), "prompt": cell(1), "negative": cell(2)})
    except Exception:
        return []
    return cards


def named(name, source=""):
    # type: (str, str) -> Tuple[str, str]
    """(category, title) of a card by its name alone, the way a pack without a category column
    is read: for a card that is named on a picture and that no pack of this host has now."""
    return _category(name, "", source)


def _category(name, explicit, source):
    # type: (str, str, str) -> Tuple[str, str]
    """(category, title) of a card: the category the pack names, or the part of the name
    before its first _ or -, or the name of the file."""
    if explicit:
        return explicit, (name.split("_", 1)[1].replace("_", " ") if "_" in name else name)
    if "_" in name:
        before, rest = name.split("_", 1)
        return before.upper(), rest.replace("_", " ")
    if "-" in name:
        before, rest = name.split("-", 1)
        return before, rest.replace("-", " ")
    base = os.path.splitext(source)[0].strip()
    return (base[0].upper() + base[1:]) if base else "OTHER", name


def _join(parts):
    # After a sentence with a space, else with ", " (nyxdiffusion.words).
    return join_words(parts)


class Cards(object):
    """The cards of every pack found. `files` gives the paths of the CSVs each time it is asked,
    each a path or (path, source); they are read again only when one of them has changed."""

    def __init__(self, files):
        # type: (Callable[[], List[str]]) -> None
        self._files = files
        self._lock = threading.Lock()
        self._stamp = None  # type: Any
        self._packs = OrderedDict()  # type: OrderedDict
        self._index = {}  # type: Dict[Tuple[str, str], Dict[str, str]]
        self._paths = {}  # type: Dict[str, str]

    def _load(self):
        paths = []
        seen = set()
        for given in self._files():
            path, source = given if isinstance(given, tuple) else (given, os.path.basename(given))
            key = os.path.normcase(os.path.abspath(path))
            if key not in seen and os.path.isfile(path):
                seen.add(key)
                paths.append((path, source))
        stamp = tuple((path, source, os.path.getmtime(path), os.path.getsize(path)) for path, source in paths)
        with self._lock:
            if stamp == self._stamp:
                return
            packs = OrderedDict()  # type: OrderedDict
            index = {}  # type: Dict[Tuple[str, str], Dict[str, str]]
            where = {}  # type: Dict[str, str]
            for path, source in paths:
                if source in packs:
                    continue  # two files of one name: the first found is the pack of that name
                cards = []
                for card in read_pack(path, source):
                    key = (source, card["name"])
                    if key not in index:  # a name twice in one pack: the first row is the card
                        index[key] = card
                        cards.append(card)
                if cards:
                    packs[source] = cards
                    where[source] = os.path.abspath(path)
            self._packs, self._index, self._paths, self._stamp = packs, index, where, stamp

    def packs(self):
        # type: () -> List[Dict[str, Any]]
        """The packs with their categories, each with how many cards it has."""
        self._load()
        listing = []
        for source, cards in self._packs.items():
            counts = OrderedDict()  # type: OrderedDict
            for card in cards:
                counts[card["category"]] = counts.get(card["category"], 0) + 1
            categories = sorted(counts.items(), key=lambda item: (-item[1], item[0].lower()))
            listing.append({"source": source, "count": len(cards),
                            "categories": [{"name": name, "count": count} for name, count in categories]})
        return listing

    def by_category(self):
        # type: () -> Dict[str, List[Dict[str, str]]]
        """Every card of every pack by its category in lower case, as Style Grid's {sg:...}
        tokens draw from them (nyxdiffusion.wildcards): name, prompt, negative_prompt, source."""
        self._load()
        made = OrderedDict()  # type: OrderedDict
        for source, cards in self._packs.items():
            for card in cards:
                made.setdefault(card["category"].lower(), []).append(
                    {"name": card["name"], "prompt": card["prompt"], "negative_prompt": card["negative"], "source": source})
        return dict(made)

    def path(self, source):
        # type: (str) -> str
        """The full path of a pack, by its file name; "" for one not found."""
        self._load()
        return self._paths.get(source, "")

    def get(self, source, name):
        # type: (str, str) -> Optional[Dict[str, str]]
        self._load()
        card = self._index.get((source, name))
        return dict(card) if card else None

    def find(self, source="", category="", query="", offset=0, limit=PAGE):
        # type: (str, str, str, int, Optional[int]) -> Dict[str, Any]
        """The cards of a pack (of every pack for ""), of a category (of every one for ""),
        that have every word of the query in their title, name, description or prompt.

        They come in groups, by pack and in a pack by category; "groups" names each group of
        the whole answer with how many cards it has, whatever part of it this page holds."""
        self._load()
        words = [word for word in (query or "").lower().split() if word]
        found = []
        groups = []
        for pack, cards in self._packs.items():
            if source and pack != source:
                continue
            mine = []
            for card in cards:
                if category and card["category"] != category:
                    continue
                if words:
                    text = " ".join((card["title"], card["name"], card["description"], card["prompt"])).lower()
                    if not all(word in text for word in words):
                        continue
                mine.append(card)
            # In a pack the categories come by the alphabet, as the page's list of them. A card
            # keeps its place of the file among the cards of its category.
            mine.sort(key=lambda card: (card["category"].lower(), card["category"]))
            for card in mine:
                if groups and groups[-1]["source"] == pack and groups[-1]["category"] == card["category"]:
                    groups[-1]["count"] += 1
                else:
                    groups.append({"source": pack, "category": card["category"], "count": 1})
            found.extend(mine)
        offset = max(0, int(offset or 0))
        return {"total": len(found), "offset": offset, "groups": groups,
                "cards": [dict(card) for card in (found[offset:] if limit is None else found[offset:offset + limit])]}

    def clean(self, given):
        # type: (Any) -> List[Dict[str, Any]]
        """The cards of a request as [{"source", "name"}]: those that exist, each once, in the
        order given. "written": its words are in the texts already, the page put them there."""
        picks = []
        seen = set()
        for pick in given if isinstance(given, list) else []:
            if not isinstance(pick, dict):
                continue
            key = (str(pick.get("source") or ""), str(pick.get("name") or ""))
            if key in seen or self.get(*key) is None:
                continue
            seen.add(key)
            picks.append(dict({"source": key[0], "name": key[1]}, **({"written": True} if pick.get("written") is True else {})))
            if len(picks) >= MAX_CARDS:
                break
        return picks

    def compose(self, text, negative, picks):
        # type: (str, str, Any) -> Dict[str, Any]
        """The prompt and the negative prompt a text and cards give together.

        The cards come after the text, in their order; a card that has {prompt} in it takes
        what is before it into that place. Tags said twice are said once, and a negative tag
        that is also in the prompt is left out: it would cancel it; words written as sentences
        are left as they are. With no cards the texts are returned as they came."""
        picks = self.clean(picks)
        written = set((pick["source"], pick["name"]) for pick in picks if pick.get("written"))
        used = [self.get(pick["source"], pick["name"]) for pick in picks]
        used = [card for card in used if card]
        if not used:
            return {"prompt": text or "", "negative": negative or "", "dropped": [], "used": []}
        positive, against = text or "", negative or ""
        for card in used:
            if (card["source"], card["name"]) in written:
                continue
            for field in ("prompt", "negative"):
                piece = card[field]
                current = positive if field == "prompt" else against
                merged = piece.replace(PLACEHOLDER, current) if PLACEHOLDER in piece else _join([current, piece])
                if field == "prompt":
                    positive = merged
                else:
                    against = merged
        # Saying a tag once, and leaving a negative tag the prompt has out, take the words
        # apart at commas: words written as sentences are left as they are.
        dropped = []  # type: List[str]
        if not is_sentences(positive):
            positive = dedup_prompt(positive)
        if not is_sentences(against):
            against = dedup_prompt(against)
            if not is_sentences(positive):
                against, dropped = drop_shared_tags(against, positive)
        return {"prompt": positive, "negative": against, "dropped": dropped,
                "used": [dict((key, card[key]) for key in ("source", "name", "title", "category")) for card in used]}
