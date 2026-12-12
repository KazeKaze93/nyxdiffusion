"""The booru tags offered while the words are typed: the tagger's own list on disk
(selected_tags.csv beside its model, nyxdiffusion/tagger.py), and tag lists put into the data
folder's "tags" folder in the format of a1111-sd-webui-tagcomplete (name, category, count,
"aliases", no header), Danbooru's and e621's lists as that extension ships them. Read again only
when a file changes. Plain Python, nothing of a host.

GET /tags/list is the app's server's (app/server/src/tags.rs reads the same files the same
way; tests/test_tag_list_rust.py holds it to Works.answer_tag_list). The engine keeps this
copy for the categories its wildcards are expanded with.
"""
import csv
import io
import os
import threading
from typing import Any, Dict, List, Optional, Sequence, Tuple

RATINGS = 9      # the tagger's category of general, sensitive, questionable, explicit: not offered
MOST = 150000    # tags sent to the page at most, the most used first


def _number(text):
    # type: (Any) -> int
    try:
        return int(float(str(text).strip() or 0))
    except (ValueError, OverflowError):   # not a number, nan, or inf (1e400 too)
        return 0


def read_tagger(path):
    # type: (str) -> List[Tuple[str, int, int, str]]
    """(name, category, count, aliases) of a tagger's selected_tags.csv; a list without a
    count column counts each tag 0."""
    found = []
    with io.open(path, encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            name = (row.get("name") or "").strip()
            category = _number(row.get("category"))
            if name and category != RATINGS:
                found.append((name, category, _number(row.get("count")), ""))
    return found


def read_list(path):
    # type: (str) -> List[Tuple[str, int, int, str]]
    """(name, category, count, aliases) of a tagcomplete-format list; a header row, when
    there is one, is skipped as a row whose count is not a number."""
    found = []
    with io.open(path, encoding="utf-8-sig", errors="replace") as handle:
        for row in csv.reader(handle):
            if not row or not row[0].strip():
                continue
            if len(row) > 2 and not row[2].strip().lstrip("-").isdigit():
                continue
            name = row[0].strip()
            category = _number(row[1]) if len(row) > 1 else 0
            count = _number(row[2]) if len(row) > 2 else 0
            aliases = row[3].strip() if len(row) > 3 else ""
            found.append((name, category, count, aliases))
    return found


def merged(lists):
    # type: (Sequence[Sequence[Tuple[str, int, int, str]]]) -> List[List[Any]]
    """One list of [name, category, count, aliases], each name once (case aside) with its
    highest count and all its aliases, the most used first, at most MOST."""
    by_name = {}  # type: Dict[str, List[Any]]
    for entries in lists:
        for name, category, count, aliases in entries:
            key = name.lower()
            have = by_name.get(key)
            if have is None:
                by_name[key] = [name, category, count, aliases]
                continue
            if count > have[2]:
                have[1], have[2] = category, count
            if aliases:
                known = set(filter(None, have[3].split(",")))
                have[3] = ",".join([alias for alias in have[3].split(",") if alias] +
                                   [alias for alias in aliases.split(",") if alias and alias not in known])
    return sorted(by_name.values(), key=lambda entry: (-entry[2], entry[0].lower()))[:MOST]


class TagList(object):
    """The tags offered, kept until one of the files they come from changes."""

    def __init__(self):
        self._lock = threading.Lock()
        self._stamp = None  # type: Any
        self._tags = []  # type: List[List[Any]]
        self._categories = None  # type: Optional[Dict[str, int]]

    def get(self, tagger_list, folder):
        # type: (Optional[str], str) -> Dict[str, Any]
        """{"tags": [[name, category, count, aliases], ...], "sources": [file names]} from the
        tagger's list (a path, or None) and the .csv files of `folder`."""
        paths = [tagger_list] if tagger_list and os.path.isfile(tagger_list) else []
        if os.path.isdir(folder):
            paths += [os.path.join(folder, name) for name in sorted(os.listdir(folder), key=str.lower)
                      if name.lower().endswith(".csv") and os.path.isfile(os.path.join(folder, name))]
        stamp = tuple((path, os.path.getmtime(path), os.path.getsize(path)) for path in paths)
        with self._lock:
            if stamp != self._stamp:
                lists = []
                for path in paths:
                    try:
                        lists.append(read_tagger(path) if path == tagger_list else read_list(path))
                    except (IOError, OSError, ValueError, csv.Error):
                        continue
                self._tags = merged(lists)
                self._categories = None
                self._stamp = stamp
            return {"tags": self._tags, "sources": [os.path.basename(path) for path in paths]}

    def categories(self, tagger_list, folder):
        # type: (Optional[str], str) -> Dict[str, int]
        """Each tag's category, by the tag as compared (no case, underscores as spaces)."""
        tags = self.get(tagger_list, folder)["tags"]
        with self._lock:
            if self._categories is None:
                self._categories = dict((" ".join(name.replace("_", " ").split()).lower(), category) for name, category, _, _ in tags)
            return self._categories
