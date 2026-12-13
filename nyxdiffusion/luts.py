"""LUTs taken in for Adjust: reading a .cube file, keeping the tables, applying one.

A .cube file (Adobe's and Resolve's text format) holds a 3D table (LUT_3D_SIZE n: n^3 rows of
R G B, red changing fastest) or a 1D one (LUT_1D_SIZE n: n rows, one curve per colour), with an
optional domain (DOMAIN_MIN / DOMAIN_MAX, or Resolve's LUT_*_INPUT_RANGE). The input is the
picture's own sRGB values, 0..1: no colour-space conversion is done.

A LUT is kept once, in a folder of NyxDiffusion's data: index.json and <id>.npy, the table as read.
Its id is its content's (a hash), so the same file taken in on another machine has the same id
and a look naming it finds it there. A stack names a LUT by id; the table is never in a stack.

Applying goes through cv2.remap (two bilinear remaps over the blue slices, mixed by the blue's
fraction): about 8x faster than numpy gathers. remap places a pixel to 1/32 of a cell, so a 3D
table smaller than WORKING is first resampled to it by its own trilinear interpolation, which is
the same function; at 65 the step is 1/8 of a level.

numpy, OpenCV only. Nothing of a host.
"""
import hashlib
import io
import json
import os
import re
import threading
import time
from collections import OrderedDict
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np

MAX_FILE = 64 * 1024 * 1024     # bytes of a .cube file
MAX_3D = 129                    # LUT_3D_SIZE 2..129 (129^3 x 3 float32 = 26 MB)
MAX_1D = 65536                  # LUT_1D_SIZE 2..65536
MAX_LUTS = 200
MAX_NAME = 80
WORKING = 65                    # 3D tables below this are resampled to it for applying
MAX_1D_WORKING = 4096           # 1D tables above this are resampled to it (remap keeps under 32767)
PREPARED = 4                    # prepared tables kept, the last used
ID = re.compile(r"^[0-9a-f]{16}$")
INDEX = "index.json"
DELETED = ".npy.deleted"


class Refused(ValueError):
    """A LUT file or request that cannot be used; the message is the sentence the page shows."""


def is_id(value):
    # type: (Any) -> bool
    return isinstance(value, str) and ID.match(value) is not None


# ------------------------------------------------------------ reading

def _three(words, what):
    # type: (List[str], str) -> List[float]
    try:
        values = [float(word) for word in words]
    except ValueError:
        raise Refused(what)
    if len(values) != 3 or not all(np.isfinite(values)):
        raise Refused(what)
    return values


def read_cube(data, file_name=""):
    # type: (bytes, str) -> Dict[str, Any]
    """A .cube file read: {"name", "kind": "3d" | "1d", "size", "domain": [[r, g, b], [r, g, b]],
    "table": float32 array}. 3D tables are (n, n, n, 3), indexed [blue][green][red], as the file
    lists them with red changing fastest; 1D tables are (n, 3). Refused with a sentence."""
    if not data:
        raise Refused("no file")
    if len(data) > MAX_FILE:
        raise Refused("That file is too large.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise Refused("That file is not a .cube LUT.")
    lines = text.splitlines()
    title = None
    sizes = {}  # type: Dict[str, Any]
    low, high = [0.0, 0.0, 0.0], [1.0, 1.0, 1.0]
    start = len(lines)
    for number, line in enumerate(lines):
        words = line.split("#", 1)[0].split()
        if not words:
            continue
        head = words[0]
        if not head[0].isalpha():
            start = number
            break
        if head == "TITLE":
            # The title is quoted and may hold a "#"; unquoted, a "#" starts a comment.
            rest = line.strip()[len("TITLE"):].strip()
            quoted = re.match(r'^"(.*)"', rest)
            title = quoted.group(1) if quoted else rest.split("#", 1)[0].strip().strip('"')
        elif head in ("LUT_3D_SIZE", "LUT_1D_SIZE"):
            kind = "3d" if head == "LUT_3D_SIZE" else "1d"
            limit = MAX_3D if kind == "3d" else MAX_1D
            sentence = "%s is 2 to %d." % (head, limit)
            try:
                value = float(words[1]) if len(words) == 2 else float("nan")
            except ValueError:
                raise Refused(sentence)
            if not (np.isfinite(value) and value == int(value) and 2 <= value <= limit):
                raise Refused(sentence)
            sizes[kind] = int(value)
        elif head in ("DOMAIN_MIN", "DOMAIN_MAX"):
            values = _three(words[1:], "DOMAIN_MIN and DOMAIN_MAX are three numbers each.")
            if head == "DOMAIN_MIN":
                low = values
            else:
                high = values
        elif head in ("LUT_3D_INPUT_RANGE", "LUT_1D_INPUT_RANGE"):
            try:
                pair = [float(word) for word in words[1:]]
            except ValueError:
                pair = []
            if len(pair) != 2 or not all(np.isfinite(pair)):
                raise Refused("DOMAIN_MIN and DOMAIN_MAX are three numbers each.")
            low, high = [pair[0]] * 3, [pair[1]] * 3
        # any other keyword (LUT_IN_VIDEO_RANGE, ...) is skipped
    if not sizes:
        raise Refused("That file is not a .cube LUT: it has no LUT_3D_SIZE or LUT_1D_SIZE line.")
    if len(sizes) == 2:
        raise Refused("A .cube with both a 1D and a 3D table is not read: export it as one 3D table.")
    if not all(a < b for a, b in zip(low, high)):
        raise Refused("DOMAIN_MIN must be below DOMAIN_MAX on each colour.")
    kind, size = next(iter(sizes.items()))
    body = [line.split("#", 1)[0] for line in lines[start:]]
    values = None
    try:
        values = np.array(" ".join(body).split(), dtype=np.float64)
    except ValueError:
        values = None
    if values is None or values.size % 3 or not np.isfinite(values).all():
        for offset, line in enumerate(body):
            words = line.split()
            if words:
                _three(words, "Line %d of the LUT is not three numbers." % (start + offset + 1))
        raise Refused("That file is not a .cube LUT.")  # not reached: some line was bad
    rows = values.size // 3
    needed = size ** 3 if kind == "3d" else size
    if rows != needed:
        raise Refused("The LUT has %d rows of colour where its size needs %d." % (rows, needed))
    table = values.astype(np.float32).reshape((size, size, size, 3) if kind == "3d" else (size, 3))
    name = (title if title is not None else re.sub(r"\.cube$", "", os.path.basename(file_name or ""), flags=re.I)).strip()
    return {"name": name[:MAX_NAME].strip() or "LUT", "kind": kind, "size": size,
            "domain": [[float(v) for v in low], [float(v) for v in high]], "table": np.ascontiguousarray(table)}


def content_id(entry):
    # type: (Dict[str, Any]) -> str
    digest = hashlib.sha256()
    digest.update(("%s %d " % (entry["kind"], entry["size"])).encode("ascii"))
    digest.update(np.asarray(entry["domain"], dtype=np.float64).tobytes())
    digest.update(np.ascontiguousarray(entry["table"], dtype=np.float32).tobytes())
    return digest.hexdigest()[:16]


# ------------------------------------------------------------ applying

def _trilinear(points, table):
    # type: (np.ndarray, np.ndarray) -> np.ndarray
    """Exact trilinear interpolation of points (..., 3) in 0..1 on a [b][g][r] table."""
    n = table.shape[0]
    x = np.clip(points, 0.0, 1.0) * (n - 1)
    i = np.minimum(x.astype(np.int64), n - 2)
    f = (x - i).astype(np.float32)
    flat = table.reshape(-1, 3)
    base = i[..., 2] * n * n + i[..., 1] * n + i[..., 0]
    fr, fg, fb = f[..., 0:1], f[..., 1:2], f[..., 2:3]

    def at(db, dg, dr):
        return flat[base + db * n * n + dg * n + dr]
    c00 = at(0, 0, 0) * (1 - fr) + at(0, 0, 1) * fr
    c01 = at(0, 1, 0) * (1 - fr) + at(0, 1, 1) * fr
    c10 = at(1, 0, 0) * (1 - fr) + at(1, 0, 1) * fr
    c11 = at(1, 1, 0) * (1 - fr) + at(1, 1, 1) * fr
    return (c00 * (1 - fg) + c01 * fg) * (1 - fb) + (c10 * (1 - fg) + c11 * fg) * fb


def prepare(entry):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """What applying needs, made once per LUT: 3D, the table at WORKING points (resampled by its
    own trilinear interpolation when smaller) laid out as a float32 picture n x n^2 x 3 (rows
    green, columns blue * n + red); 1D, a 1 x N float32 texture per colour."""
    table = np.asarray(entry["table"], dtype=np.float32)
    domain = np.asarray(entry["domain"], dtype=np.float32)
    if entry["kind"] == "3d":
        if table.shape[0] < WORKING:
            grid = np.linspace(0.0, 1.0, WORKING, dtype=np.float32)
            blue, green, red = np.meshgrid(grid, grid, grid, indexing="ij")
            table = _trilinear(np.stack([red, green, blue], axis=-1), table).astype(np.float32)
        n = table.shape[0]
        texture = np.ascontiguousarray(table.transpose(1, 0, 2, 3).reshape(n, n * n, 3))
        return {"kind": "3d", "n": n, "texture": texture, "low": domain[0], "span": domain[1] - domain[0]}
    if table.shape[0] > MAX_1D_WORKING:
        old = np.linspace(0.0, 1.0, table.shape[0])
        new = np.linspace(0.0, 1.0, MAX_1D_WORKING)
        table = np.stack([np.interp(new, old, table[:, c]) for c in range(3)], axis=-1).astype(np.float32)
    textures = [np.ascontiguousarray(table[:, c].reshape(1, -1)) for c in range(3)]
    return {"kind": "1d", "n": table.shape[0], "textures": textures, "low": domain[0], "span": domain[1] - domain[0]}


def apply_lut(image, prepared, strength):
    # type: (np.ndarray, Dict[str, Any], float) -> np.ndarray
    """A float RGB picture through the LUT, mixed with itself by strength (0..1). Values out of
    0..1 that the LUT gives are left: render clips once at its end."""
    x = np.clip((image - prepared["low"]) / prepared["span"], 0.0, 1.0).astype(np.float32)
    n = prepared["n"]
    x *= np.float32(n - 1)
    if prepared["kind"] == "3d":
        blue = x[..., 2]
        b0 = np.minimum(blue.astype(np.int32), n - 2)
        fb = (blue - b0)[..., None]
        map_x = np.ascontiguousarray(b0 * n + x[..., 0], dtype=np.float32)
        map_y = np.ascontiguousarray(x[..., 1])
        texture = prepared["texture"]
        lo = cv2.remap(texture, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        hi = cv2.remap(texture, map_x + np.float32(n), map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        out = lo + (hi - lo) * fb
    else:
        zeros = np.zeros(x.shape[:2], dtype=np.float32)
        out = np.stack([cv2.remap(prepared["textures"][c], np.ascontiguousarray(x[..., c]), zeros,
                                  cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) for c in range(3)], axis=-1)
    if strength >= 1.0:
        return out
    return image + (out - image) * np.float32(strength)


# ------------------------------------------------------------ keeping

class Luts(object):
    """The LUTs taken in, in one folder: index.json ({"version": 1, "luts": [entry without its
    table]}) and <id>.npy, the table as read. Entries: {"id", "name", "kind", "size", "domain",
    "created"}.

    extra() gives the .cube files of the add-ons that are on, as (path, add-on id, add-on name):
    their LUTs are listed and used as well, with "addon" (the add-on's name), and cannot be
    deleted here. A LUT that is here and in an add-on is the one here."""

    def __init__(self, folder, extra=None, clean=True):
        # type: (str, Optional[Callable[[], List[Tuple[str, str, str]]]], bool) -> None
        """clean: remove the tables deleted before. Not in the app, whose server deletes LUTs
        and keeps them to put back (app/server/src/luts.rs)."""
        self.folder = folder
        self._extra = extra or (lambda: [])
        self._cubes = {}  # type: Dict[str, Tuple[Any, Dict[str, Any]]]
        self._lock = threading.Lock()
        self._prepared = OrderedDict()  # type: OrderedDict
        self._deleted = {}  # type: Dict[str, Dict[str, Any]]
        try:
            for name in os.listdir(folder) if clean else []:
                if name.endswith(DELETED):
                    os.remove(os.path.join(folder, name))
        except OSError:
            pass

    def _path(self, lut_id, suffix=".npy"):
        # type: (str, str) -> Optional[str]
        """The file of a LUT; None for an id that is not one of ours. An id is never joined to a
        path unless it is 16 hex digits."""
        return os.path.join(self.folder, lut_id + suffix) if is_id(lut_id) else None

    def _read(self):
        # type: () -> List[Dict[str, Any]]
        try:
            with io.open(os.path.join(self.folder, INDEX), encoding="utf-8") as handle:
                saved = json.load(handle)
        except (IOError, OSError, ValueError):
            return []
        found = []
        for entry in saved.get("luts", []) if isinstance(saved, dict) else []:
            # An entry without what a LUT is shown with (an index edited by hand) is left out.
            if isinstance(entry, dict) and is_id(entry.get("id")) and os.path.isfile(self._path(entry["id"]) or "") \
                    and isinstance(entry.get("name"), str) and all(key in entry for key in ("kind", "size", "created")):
                found.append(entry)
        return found

    def _write(self, entries):
        # type: (List[Dict[str, Any]]) -> None
        os.makedirs(self.folder, exist_ok=True)
        path = os.path.join(self.folder, INDEX)
        temp = path + ".tmp"
        with io.open(temp, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"version": 1, "luts": entries}, ensure_ascii=False))
        os.replace(temp, path)

    @staticmethod
    def _shown(entry):
        # type: (Dict[str, Any]) -> Dict[str, Any]
        shown = dict((key, entry[key]) for key in ("id", "name", "kind", "size", "created"))
        if entry.get("addon"):
            shown["addon"] = entry["addon"]
        return shown

    def _added(self):
        # type: () -> List[Dict[str, Any]]
        """The LUTs of the add-ons that are on, each read once while its file stays the same:
        entries with their table, and "addon". A file that cannot be read is left out."""
        found = []
        for path, _addon_id, label in self._extra():
            try:
                stamp = (os.path.getmtime(path), os.path.getsize(path))
            except OSError:
                continue
            cached = self._cubes.get(path)
            if cached is None or cached[0] != stamp:
                try:
                    with open(path, "rb") as handle:
                        read = read_cube(handle.read(), os.path.basename(path))
                except (Refused, IOError, OSError):
                    continue
                cached = (stamp, dict(read, id=content_id(read), created=0.0))
                self._cubes[path] = cached
            found.append(dict(cached[1], addon=label))
        return found

    def _all(self):
        # type: () -> List[Dict[str, Any]]
        """The entries here, then those of the add-ons that are not here already."""
        entries = self._read()
        ids = set(entry["id"] for entry in entries)
        for entry in self._added():
            if entry["id"] not in ids:
                ids.add(entry["id"])
                entries.append(entry)
        return entries

    def list(self):
        # type: () -> List[Dict[str, Any]]
        with self._lock:
            entries = self._all()
        return [self._shown(entry) for entry in sorted(entries, key=lambda entry: entry["name"].casefold())]

    def forget(self):
        # type: () -> None
        """Drop the LUTs prepared so far: an add-on was switched on or off."""
        with self._lock:
            self._prepared.clear()

    def find(self, lut_id):
        # type: (str) -> Optional[Dict[str, Any]]
        if not is_id(lut_id):
            return None
        with self._lock:
            entry = next((entry for entry in self._all() if entry["id"] == lut_id), None)
        return self._shown(entry) if entry else None

    def add(self, data, file_name=""):
        # type: (bytes, str) -> Tuple[Dict[str, Any], bool]
        """Take a .cube file in. Returns (its entry, whether it was here already: then the entry
        is the one here, with the name it has here)."""
        read = read_cube(data, file_name)
        lut_id = content_id(read)
        with self._lock:
            entries = self._read()
            same = next((entry for entry in entries if entry["id"] == lut_id), None)
            if same is not None:
                return self._shown(same), True
            if len(entries) >= MAX_LUTS:
                raise Refused("There are %d LUTs: delete one first." % MAX_LUTS)
            os.makedirs(self.folder, exist_ok=True)
            path = self._path(lut_id)
            temp = path + ".tmp"
            with open(temp, "wb") as handle:
                np.save(handle, read["table"])
            os.replace(temp, path)
            entry = {"id": lut_id, "name": read["name"], "kind": read["kind"], "size": read["size"],
                     "domain": read["domain"], "created": time.time()}
            self._write(entries + [entry])
        return self._shown(entry), False

    def get(self, lut_id):
        # type: (str) -> Optional[Dict[str, Any]]
        """The LUT prepared for applying, or None when it is not here."""
        if not is_id(lut_id):
            return None
        with self._lock:
            if lut_id in self._prepared:
                self._prepared.move_to_end(lut_id)
                return self._prepared[lut_id]
            entry = next((entry for entry in self._all() if entry["id"] == lut_id), None)
            if entry is None:
                return None
            if "table" in entry:  # an add-on's, read from its .cube
                prepared = prepare(entry)
            else:
                try:
                    table = np.load(self._path(lut_id), allow_pickle=False)
                except (IOError, OSError, ValueError):
                    return None
                prepared = prepare(dict(entry, table=table))
            self._prepared[lut_id] = prepared
            while len(self._prepared) > PREPARED:
                self._prepared.popitem(last=False)
            return prepared

    def delete(self, lut_id):
        # type: (str) -> Dict[str, Any]
        """Take a LUT out; its table is kept aside for restore() until the process ends."""
        with self._lock:
            entries = self._read()
            entry = next((entry for entry in entries if is_id(lut_id) and entry["id"] == lut_id), None)
            if entry is None:
                added = next((other for other in self._added() if other["id"] == lut_id), None)
                if added is not None:
                    raise Refused("This LUT comes with the add-on “%s”: switch the add-on off to take it away." % added["addon"])
                raise Refused("There is no such LUT.")
            os.replace(self._path(lut_id), self._path(lut_id, DELETED))
            self._write([other for other in entries if other is not entry])
            self._prepared.pop(lut_id, None)
            self._deleted[lut_id] = entry
        return self._shown(entry)

    def restore(self, lut_id):
        # type: (str) -> Dict[str, Any]
        with self._lock:
            entry = self._deleted.get(lut_id) if is_id(lut_id) else None
            if entry is None or not os.path.isfile(self._path(lut_id, DELETED)):
                raise Refused("There is no such LUT.")
            entries = self._read()
            os.replace(self._path(lut_id, DELETED), self._path(lut_id))
            if not any(other["id"] == lut_id for other in entries):
                self._write(entries + [entry])
            del self._deleted[lut_id]
        return self._shown(entry)

