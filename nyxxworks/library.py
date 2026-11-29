"""The pictures NyxxWorks keeps, on disk.

Every picture made is a record in one index file and a PNG beside it, with a small JPEG for
the sheet. The index is what the page shows after a restart: the sheets, what was picked and
rejected, and which station each picked picture is at. A PNG carries its generation
parameters the way the A1111 family writes them, so any picture can be taken back into work.
"""
import io
import json
import os
import threading
import time
import uuid
from collections import OrderedDict
from typing import Any, Dict, List, Optional

from PIL import Image, PngImagePlugin

THUMB_SIDE = 448           # the longer side of a sheet picture
STATIONS = ("pick", "fix", "letter", "done")
MARKS = {"picked": bool, "rejected": bool, "station": str}


class Library(object):
    def __init__(self, folder):
        # type: (str) -> None
        self.folder = folder
        self.images = os.path.join(folder, "images")
        self.index_file = os.path.join(folder, "index.json")
        self._lock = threading.Lock()
        self._records = OrderedDict()  # type: OrderedDict
        os.makedirs(self.images, exist_ok=True)
        self._load()

    # ------------------------------------------------------------ the index

    def _load(self):
        try:
            with io.open(self.index_file, encoding="utf-8") as handle:
                saved = json.load(handle)
        except (IOError, OSError, ValueError):
            return
        for record in saved.get("records", []) if isinstance(saved, dict) else []:
            # A record whose picture is gone is dropped: there is nothing to show for it.
            if isinstance(record, dict) and record.get("id") and os.path.isfile(self._file(record["id"], False)):
                self._records[record["id"]] = record

    def _save(self):
        """Write the index beside itself and swap it in, so a crash leaves the old one whole."""
        temp = self.index_file + ".tmp"
        with io.open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"version": 1, "records": list(self._records.values())}, ensure_ascii=False))
        os.replace(temp, self.index_file)

    def _file(self, picture_id, thumb):
        return os.path.join(self.images, "%s%s" % (picture_id, "-thumb.jpg" if thumb else ".png"))

    # ------------------------------------------------------------ pictures

    def add(self, image, params, sheet, infotext=""):
        # type: (Image.Image, Dict[str, Any], str, str) -> Dict[str, Any]
        """Keep a picture just made. `params` is what it was asked for; `infotext` is the host's
        own description of how it was made, written into the PNG when there is one."""
        picture_id = uuid.uuid4().hex
        image = image.convert("RGB")
        extra = PngImagePlugin.PngInfo()
        extra.add_text("parameters", infotext or describe(params, image.size))
        image.save(self._file(picture_id, False), "PNG", pnginfo=extra)
        thumb = image.copy()
        thumb.thumbnail((THUMB_SIDE, THUMB_SIDE), Image.LANCZOS)
        thumb.save(self._file(picture_id, True), "JPEG", quality=88)
        record = {"id": picture_id, "sheet": sheet, "created": time.time(), "width": image.width, "height": image.height,
                  "params": dict(params), "picked": False, "rejected": False, "station": "pick"}
        with self._lock:
            self._records[picture_id] = record
            self._save()
        return dict(record)

    def get(self, picture_id):
        # type: (str) -> Optional[Dict[str, Any]]
        with self._lock:
            record = self._records.get(picture_id)
            return dict(record) if record else None

    def path(self, picture_id, thumb=False):
        # type: (str, bool) -> Optional[str]
        """The file of a picture, or None for an id that is not in the library. The id is looked
        up, never joined into a path as it came."""
        with self._lock:
            if picture_id not in self._records:
                return None
        return self._file(picture_id, thumb)

    def mark(self, picture_id, changes):
        # type: (str, Dict[str, Any]) -> Optional[Dict[str, Any]]
        """Pick or reject a picture, or move it to a station. A picked picture is not rejected
        and the other way round."""
        with self._lock:
            record = self._records.get(picture_id)
            if record is None:
                return None
            for key, kind in MARKS.items():
                if key in changes and isinstance(changes[key], kind):
                    if key == "station" and changes[key] not in STATIONS:
                        continue
                    record[key] = changes[key]
            if changes.get("picked") is True:
                record["rejected"] = False
            if changes.get("rejected") is True:
                record["picked"] = False
            self._save()
            return dict(record)

    def sheets(self, limit=12):
        # type: (int) -> List[Dict[str, Any]]
        """The latest sheets, newest first, each with its pictures in the order they were made."""
        with self._lock:
            records = [dict(record) for record in self._records.values()]
        grouped = OrderedDict()  # type: OrderedDict
        for record in records:
            grouped.setdefault(record["sheet"], []).append(record)
        latest = sorted(grouped.items(), key=lambda item: -item[1][0]["created"])[:max(1, int(limit))]
        return [{"id": sheet, "created": pictures[0]["created"], "pictures": pictures} for sheet, pictures in latest]

    def tray(self):
        # type: () -> List[Dict[str, Any]]
        """The picked pictures, in the order they were made."""
        with self._lock:
            return [dict(record) for record in self._records.values() if record["picked"]]


def describe(params, size):
    """The generation parameters as the A1111 family writes them into a PNG."""
    parts = [("Steps", params.get("steps")), ("Sampler", params.get("sampler")), ("Schedule type", params.get("scheduler")),
             ("CFG scale", params.get("cfg")), ("Seed", params.get("seed")), ("Size", "%dx%d" % tuple(size)),
             ("Model", params.get("model"))]
    line = ", ".join("%s: %s" % (name, value) for name, value in parts if value not in (None, ""))
    text = str(params.get("prompt") or "")
    if params.get("negative"):
        text += "\nNegative prompt: %s" % params["negative"]
    return "%s\n%s" % (text, line)
