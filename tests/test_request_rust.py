"""The app's server checks a request as the engine does: request.rs's clean() and clean_finish()
are held to Works.clean and Works.clean_finish on thousands of generated requests, against
hosts of several kinds, with the facts the engine itself gives the server (Works.host_facts);
the regions' painted maps, the Merge station's recipes and the constants too.
"""
import base64
import io
import json
import os
import random
import struct
import subprocess
import sys
import tempfile
import types
import unittest
import zlib
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_adjust_rust import CHECK  # noqa: E402
from test_adjust_rust import setUpModule as build_check  # noqa: E402

from nyxdiffusion import cards, controls, detail, merging, references, regions, sampling, web  # noqa: E402


def setUpModule():
    build_check()


def run(mode, lines):
    done = subprocess.run([CHECK, mode], input="".join(json.dumps(line) + "\n" for line in lines).encode("utf-8"),
                          stdout=subprocess.PIPE, check=True)
    return [json.loads(line) for line in done.stdout.decode("utf-8").splitlines()]


def same(value):
    """A value as json.dumps writes it: order, ints and floats told apart."""
    return json.dumps(value, ensure_ascii=False)


# ------------------------------------------------------------ hosts

ADDED = {
    "pack:sharp": {"label": "Sharp", "module": "nodes_sharp", "kind": "Sharp", "labels": {}, "models": "any", "place": "model", "addon": "pack",
                   "settings": {"amount": (0.5, 0.0, 2.0), "steps": (3, 1, 10), "mode": ("soft", ["soft", "hard", 1], None),
                                "on": (True, None, None)}},
    "pack:late": {"label": "Late", "module": "nodes_late", "kind": "Late", "labels": {}, "models": "unet", "place": "guidance", "addon": "pack",
                  "settings": {"share": (0.25, 0.0, 1.0)}},
    "other:a": {"label": "A", "module": "nodes_a", "kind": "A", "labels": {}, "models": "dit", "place": "model", "addon": "other",
                "settings": {}},
}

CONTROL_TYPES = {
    "pose": {"preprocessors": ["dw_openpose_full", "openpose"], "models": ["control_openpose.safetensors", "xinsir_union_promax.safetensors"],
             "modes": ["balanced", "prompt", "picture"],
             "settings": {"dw_openpose_full": [{"name": "detect_hand", "label": "Hands", "min": 0, "max": 1, "default": 1, "integer": True}]}},
    "edges": {"preprocessors": ["canny"], "models": ["control_canny.safetensors"], "modes": [],
              "settings": {"canny": [{"name": "low", "label": "Low", "min": 1, "max": 255, "default": 100, "integer": True},
                                     {"name": "high", "label": "High", "min": 1.5, "max": 255.5, "default": 200, "integer": False},
                                     {"name": "low", "label": "Again", "min": 0, "max": 10, "default": 1, "integer": 0}]}},
    "depth": {"preprocessors": [], "models": ["control_depth.safetensors"]},
    "tile": {},
    "qr": {"preprocessors": [], "models": ["control_v1p_sd15_qrcode_monster_v2.safetensors"], "modes": ["balanced"]},
}

MODELS = ["a.safetensors", "sub\\b [abcd1234]", u"ё модель.safetensors", "c.safetensors"]

HOSTS = {
    "rich": {
        "model": "a.safetensors", "models": MODELS, "loras": ["lora_one", "sub/lora two", u"лора"], "vaes": ["sdxl_vae.safetensors", "other.pt"],
        "samplers": ["euler", "euler_ancestral", "dpmpp_2m", "Euler a"], "schedulers": ["normal", "karras", "Automatic"],
        "upscalers": ["4x-UltraSharp", "Latent", "None"], "defaults": {"sampler": "euler_ancestral", "scheduler": "karras"},
        "batches": True, "transparent": True, "merges": True, "can_detail": True,
        "detectors": ["C:\\m\\face_yolov8s.pt", "D:/x/Hand_yolov8s.ONNX", "ntd11_anime_nsfw.pt", "person.txt", "C:face2.pt"],
        "controls": CONTROL_TYPES, "added": ADDED,
        "references": {"": [{"kind": "pose"}, {"kind": "character"}, {"kind": "face"}], "a.safetensors": [{"kind": "pose"}, {"kind": "style"}],
                       "sub\\b [abcd1234]": [{"kind": "character"}], u"ё модель.safetensors": [], "c.safetensors": [{"kind": "pose"}, {"kind": "character"}, {"kind": "style"}]},
    },
    "bare": {
        "model": "", "models": [], "loras": [], "vaes": [], "samplers": [], "schedulers": [], "upscalers": [], "defaults": {},
        "batches": False, "transparent": False, "merges": False, "can_detail": False, "detectors": ["face.pt"], "controls": {},
        "added": {}, "references": {"": []},
    },
    # A host whose own defaults add keys and are not on its lists, with detectors for one step only.
    "odd": {
        "model": "c.safetensors", "models": ["c.safetensors", "d.safetensors"], "loras": ["x"], "vaes": ["v"], "samplers": ["ddim"],
        "schedulers": ["simple"], "upscalers": ["Lanczos"],
        "defaults": {"sampler": "Euler a", "scheduler": "bogus", "batch": 3, "width": 1003.0, "steps": 30, "extra": [1, 2], "model": "c.safetensors"},
        "batches": True, "transparent": False, "merges": True, "can_detail": True, "detectors": ["models/hands.pt"],
        "controls": {"edges": CONTROL_TYPES["edges"]}, "added": {"pack:late": ADDED["pack:late"]},
        "references": {"": [{"kind": "style"}], "c.safetensors": [{"kind": "style"}, {"kind": "face"}], "d.safetensors": [{"kind": "pose"}]},
    },
    # Detectors on disk but nothing to read them with.
    "nodetail": {
        "model": "", "models": ["m"], "loras": [], "vaes": [], "samplers": ["euler"], "schedulers": ["normal"], "upscalers": ["U"],
        "defaults": {"sampler": "euler", "scheduler": "normal"}, "batches": False, "transparent": True, "merges": False, "can_detail": False,
        "detectors": ["face.pt", "hand.pt"], "controls": {}, "added": {}, "references": {"": [{"kind": "pose"}], "m": [{"kind": "pose"}]},
    },
}


class Host(object):
    """A host whose lists are those of a spec in HOSTS."""

    def __init__(self, spec):
        self.spec = spec

    def model(self):
        return self.spec["model"]

    def models(self):
        return list(self.spec["models"])

    def loras(self):
        return list(self.spec["loras"])

    def lora_aliases(self):
        # Host's own default: the request cleaner does not read the aliases.
        return {}

    def lora_files(self):
        # Host's own default: no two LoRAs of these hosts share a file's name.
        return {}

    def vaes(self):
        return list(self.spec["vaes"])

    def samplers(self):
        return list(self.spec["samplers"])

    def schedulers(self):
        return list(self.spec["schedulers"])

    def upscalers(self):
        return list(self.spec["upscalers"])

    def usual_upscaler(self):
        # The last, so that a server that takes the first of the list is found out.
        return self.spec["upscalers"][-1] if self.spec["upscalers"] else ""

    def defaults(self):
        return dict(self.spec["defaults"])

    def card_memory(self):
        return 0

    def system_memory(self):
        return 0

    def batches(self):
        return self.spec["batches"]

    def transparent(self):
        return self.spec["transparent"]

    def merges(self):
        return self.spec["merges"]

    def detectors(self):
        return list(self.spec["detectors"])

    def references(self, model):
        return list(self.spec["references"].get(model or "", []))

    def control_types(self):
        return self.spec["controls"]


CARDS = {("styles_a.csv", "Style_A"), ("styles_a.csv", "Style_B"), ("styles_b.csv", "Style_A"), ("pack/x.csv", u"Тёмный"),
         ("5", "True"), ("1.5", "x"), ("[1]", "y"), ("1e+16", "z"), ("{'a': 1}", "w"), ("", "Nameless"), ("styles_a.csv", "")}
CARD_LIST = sorted(CARDS)
REFS = {"0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "not-a-hex-id"}
REF_LIST = sorted(REFS)


class Engine(object):
    """Works.clean, Works.clean_finish and Works.host_facts on a host of HOSTS, with the cards
    of CARDS and the reference cards of REFS."""

    def __init__(self, name):
        self.spec = HOSTS[name]
        works = types.SimpleNamespace(host=Host(self.spec), folder=tempfile.gettempdir())
        works._control_types = lambda: web.Works._control_types(works)
        works.detail_plan = lambda settings=None: web.Works.detail_plan(works, settings)
        packs = types.SimpleNamespace(get=lambda source, name: {} if (source, name) in CARDS else None)
        works.cards = types.SimpleNamespace(clean=lambda given: cards.Cards.clean(packs, given))
        kept = types.SimpleNamespace(has=lambda card: card in REFS)
        works.references = types.SimpleNamespace(clean=lambda given, kinds: references.References.clean(kept, given, kinds),
                                                 path=lambda card: "kept" if card in REFS else None)
        self.works = works

    def __enter__(self):
        self._added = dict(sampling.ADDED)
        sampling.set_added(self.spec["added"])
        self._detail = mock.patch.object(detail, "available", lambda: self.spec["can_detail"])
        self._detail.start()
        return self

    def __exit__(self, *args):
        self._detail.stop()
        sampling.set_added(self._added)

    def facts(self):
        return json.loads(json.dumps(web.Works.host_facts(self.works)))

    def clean(self, given):
        return web.Works.clean(self.works, given)

    def finish(self, given):
        return web.Works.clean_finish(self.works, given)


# ------------------------------------------------------------ painted maps

def chunk(kind, body):
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)


def raw_png(width, height, depth, colour, rows, interlace=False, palette=None, cut=0, bad_ihdr=False):
    """A PNG written by hand: rows are each row's values (unpacked); `interlace` writes Adam7
    (8-bit only)."""
    def packed(values):
        if depth == 8:
            return bytes(values)
        per = 8 // depth
        out = bytearray()
        for at in range(0, len(values), per):
            byte = 0
            for n, value in enumerate(values[at:at + per]):
                byte |= value << (8 - depth * (n + 1))
            out.append(byte)
        return bytes(out)

    if interlace:
        data = b""
        for x0, y0, dx, dy in ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)):
            xs = list(range(x0, width, dx))
            if not xs:
                continue
            for y in range(y0, height, dy):
                data += b"\x00" + packed([rows[y][x] for x in xs])
    else:
        data = b"".join(b"\x00" + packed(row) for row in rows)
    ihdr = struct.pack(">IIBBBBB", width, height, depth, colour, 0, 0, 1 if interlace else 0)
    head = chunk(b"IHDR", ihdr)
    if bad_ihdr:
        head = head[:-1] + bytes([head[-1] ^ 1])
    made = b"\x89PNG\r\n\x1a\n" + head
    if palette is not None:
        made += chunk(b"PLTE", palette)
    made += chunk(b"IDAT", zlib.compress(data)) + chunk(b"IEND", b"")
    return made[:len(made) - cut] if cut else made


def parts_rows(width, height, counts):
    """Rows where part n+1 has counts[n] pixels, the rest ground (0), filled in reading order."""
    flat = []
    for number, count in enumerate(counts, 1):
        flat += [number] * count
    flat += [0] * (width * height - len(flat))
    return [flat[y * width:(y + 1) * width] for y in range(height)]


def pil_png(image, **options):
    out = io.BytesIO()
    image.save(out, "PNG", **options)
    return out.getvalue()


def b64(data):
    return base64.b64encode(data).decode("ascii")


def painted(width, height, counts, mode="L", **options):
    image = Image.new(mode, (width, height), 0)
    if mode == "P":
        image.putpalette([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0] * 3)
    image.putdata([value for row in parts_rows(width, height, counts) for value in row])
    return pil_png(image, **options)


def noise(width, height):
    return pil_png(Image.frombytes("L", (width, height), random.Random(7).randbytes(width * height)))


HALVES = [50 * 100, 50 * 100]
MAP_CASES = {
    "halves L": b64(painted(100, 100, HALVES)),
    "three L": b64(painted(90, 30, [900, 900, 900])),
    "four L": b64(painted(40, 40, [400, 400, 400, 400])),
    "part 2 below the least": b64(painted(100, 100, [5000, 49])),
    "part 2 on the least": b64(painted(100, 100, [5000, 50])),
    "part 1 none": b64(painted(10, 10, [0, 50])),
    "P 8 bits": b64(painted(20, 10, [100, 100], "P")),
    "P 4 bits": b64(painted(20, 10, [100, 100], "P", bits=4)),
    "P 2 bits": b64(painted(20, 10, [100, 100], "P", bits=2)),
    "P with transparency": b64(painted(20, 10, [100, 100], "P", transparency=0)),
    "L 4 bits by hand": b64(raw_png(16, 4, 4, 0, parts_rows(16, 4, [32, 32]))),
    "L 4 bits, values 17 apart": b64(raw_png(16, 4, 4, 0, [[min(x, 15) for x in range(16)]] * 4)),
    "L 2 bits by hand": b64(raw_png(16, 4, 2, 0, parts_rows(16, 4, [32, 32]))),
    "L 1 bit (mode 1)": b64(raw_png(16, 4, 1, 0, parts_rows(16, 4, [32]))),
    "P 1 bit by hand": b64(raw_png(16, 4, 1, 3, [[1] * 16] * 4, palette=b"\x00\x00\x00\xff\xff\xff")),
    "interlaced L": b64(raw_png(13, 11, 8, 0, parts_rows(13, 11, [70, 73]), interlace=True)),
    "interlaced tiny": b64(raw_png(1, 1, 8, 0, [[1]], interlace=True)),
    "cut in the data": b64(raw_png(100, 100, 8, 0, parts_rows(100, 100, HALVES), cut=40)),
    "no end chunk": b64(raw_png(10, 10, 8, 0, parts_rows(10, 10, [50, 50]), cut=12)),
    "header checksum broken": b64(raw_png(10, 10, 8, 0, parts_rows(10, 10, [50, 50]), bad_ihdr=True)),
    "LA": b64(pil_png(Image.new("LA", (10, 10), (1, 255)))),
    "RGB": b64(pil_png(Image.new("RGB", (10, 10), (1, 2, 1)))),
    "I;16": b64(pil_png(Image.new("I;16", (10, 10), 1))),
    "side 2048": b64(painted(2048, 2, [2048, 2048])),
    "side 2049": b64(painted(2049, 2, [2049, 2049])),
    "over 512 KiB": b64(noise(800, 700)),
    "JPEG": b64(pil_png(Image.new("L", (4, 4), 1)).replace(b"PNG", b"JPG", 1)),
    "data URL": "data:image/png;base64," + b64(painted(10, 10, [50, 50])),
    "padding missing": b64(painted(10, 10, [50, 50])).rstrip("="),
    "space in it": " " + b64(painted(10, 10, [50, 50])),
    "newline at its end": b64(painted(10, 10, [50, 50])) + "\n",
    "not base64": "@@@@",
    "empty": "",
    "a number": 5,
    "a list": [b64(painted(10, 10, [50, 50]))],
}


# ------------------------------------------------------------ requests

INTS = [0, 1, -1, 2, 7, 8, 12, 13, 25, 64, 65, 150, 151, 255, 256, 260, 264, 268, 1000, 1004, 2047, 2048, 2049, 2052,
        4294967295, 4294967296, -2, 2 ** 63 - 1, -2 ** 63, 2 ** 64 - 1, 2 ** 70]
FLOATS = [0.0, -0.0, 0.5, 1.5, 2.5, 3.5, 0.05, 0.049, 0.95, 0.951, 0.1, 0.9, 0.12345, 0.00005, 0.00015, 0.0005, 1.0005, 1.00049,
          0.125, 0.375, 1.25, 4.0, 4.5, 5.5, 29.99999, 30.000001, 255.5, 259.99, 260.0, 1e-07, 1e16, -1e16, 1e300, 1.7976931348623157e308]
ODD = [None, True, False, "5", "", [], {}, [1], {"a": 1}]


class Maker(object):
    def __init__(self, seed, spec):
        self.rng = random.Random(seed)
        self.spec = spec

    def chance(self, share):
        return self.rng.random() < share

    def pick(self, items):
        return self.rng.choice(items)

    def value(self):
        roll = self.rng.random()
        if roll < 0.4:
            return self.pick(INTS)
        if roll < 0.8:
            return self.pick(FLOATS)
        if roll < 0.9:
            return round(self.rng.uniform(-3, 3000), self.rng.randint(0, 6))
        return self.pick(ODD)

    def share(self):
        if self.chance(0.7):
            return self.pick([0, 1, 0.0, 1.0, 0.5, 0.05, 0.95, 0.1, 0.9, 0.049, 0.951, 0.12345, 0.99995, 0.33333, 1.0001, -0.0001, 0.00005])
        return self.value()

    def name_from(self, names, junk=("", "missing", "A.SAFETENSORS", 5, None, True, [])):
        if names and self.chance(0.7):
            return self.pick(names)
        return self.pick(list(junk))

    def text(self, limit):
        roll = self.rng.random()
        if roll < 0.1:
            return self.pick([None, 5, True, [], {"t": 1}])
        if roll < 0.25:
            # Near the limit, some letters outside the BMP: sliced by characters.
            return u"\U0001F30A" * self.pick([limit - 1, limit, limit + 1]) if self.chance(0.5) else "a" * (limit + self.rng.randint(-1, 1))
        return self.pick(["", "a cat", u"ё, кот\n", "x" * self.rng.randint(0, 40), "  spaced  "])

    def cards(self, most=45):
        if self.chance(0.1):
            return self.pick([None, "cards", 5, {"source": "styles_a.csv", "name": "Style_A"}])
        made = []
        for _ in range(self.pick([0, 1, 2, 3, 5, 41, most])):
            roll = self.rng.random()
            if roll < 0.55:
                source, name = self.pick(CARD_LIST)
                made.append({"source": source, "name": name})
                if self.chance(0.3):
                    made[-1]["written"] = self.pick([True, True, False, 1, "yes"])
            elif roll < 0.7:
                made.append({"source": self.pick([5, 1.5, [1], 1e16, {"a": 1}, 0, False, None, ""]),
                             "name": self.pick(["True", True, "x", "y", "z", "w", "Nameless", 0, "", None])})
            elif roll < 0.85:
                made.append({"source": "styles_a.csv", "name": self.pick(["Style_C", "style_a", "Style_A "])})
            else:
                made.append(self.pick(["Style_A", 5, None, ["styles_a.csv", "Style_A"]]))
        return made

    def refs(self, kinds):
        if self.chance(0.1):
            return self.pick([None, "refs", {"id": REF_LIST[0]}])
        made = []
        for _ in range(self.pick([0, 1, 2, 3, 4, 6])):
            pick = {"id": self.pick(REF_LIST + ["missing", 5, None, [REF_LIST[0]], {"a": 1}]) if self.chance(0.9) else REF_LIST[0],
                    "kind": self.pick(kinds + ["pose", "character", "style", "face", "Pose", None, 1])}
            if self.chance(0.5):
                pick["box"] = self.pick([[0.1, 0.2, 0.5, 0.6], [0, 0, 1, 1], [-1, 0.33335, 2, 0.7], [0.5, 0.5, 0.5, 0.9], [0.1, 0.2, 0.3],
                                         [0.1, True, 0.5, 0.6], ["0", 0, 1, 1], None, "box", {"0": 1}])
            if self.chance(0.7):
                pick["weight"] = self.pick([0, 0.05, 0.1, 0.105, 0.115, 0.125, 1, 1.005, 1.015, 2, 2.01, -1, True, None, "1", 1e300])
                pick["turn"] = self.pick([True, True, False, None, 1, "yes"])
                pick["start"] = self.pick([0, 0.3, 0.004, 0.005, 0.125, 0.9, 0.95, -1, True, None, "0.3", 1e300])
            made.append(pick if self.chance(0.95) else self.pick([REF_LIST[0], 5]))
        return made

    def control(self):
        kinds = list(self.spec["controls"]) + ["lines", "nope", 5, None]
        kind = self.pick(kinds)
        has = self.spec["controls"].get(kind, {}) if isinstance(kind, str) else {}
        unit = {"type": kind, "model": self.name_from(has.get("models") or [], ("", "control_x", None, 5)),
                "ref": self.pick(REF_LIST + ["missing", "", None, 5])}
        if self.chance(0.8):
            unit["preprocessor"] = self.name_from(has.get("preprocessors") or [], ("none", "", None, 0, "canny ", 5, "missing"))
        for key in ("weight", "start", "end", "resolution"):
            if self.chance(0.6):
                unit[key] = self.pick([0, 0.5, 1, 2, 2.5, 0.0005, 0.0015, 0.9995, -1, 2048, 2049, 512.5, 513.5, True, None, "1", 0.25, 0.75])
        if self.chance(0.5):
            unit["mode"] = self.pick(["balanced", "prompt", "picture", "Prompt", None, 1])
        if self.chance(0.5):
            good = {"detect_hand": self.value(), "low": self.value(), "high": self.value(), "other": 3}
            unit["settings"] = self.pick([None, [], "x", good, good, good])
            if isinstance(kind, str) and has.get("settings") and self.chance(0.5):
                unit["preprocessor"] = self.pick(sorted(has["settings"]))
        if self.chance(0.3):
            unit["mask"] = self.pick(REF_LIST + ["missing", "", 5, None])
        return unit if self.chance(0.95) else self.pick(["unit", 5, None])

    def regions(self):
        if self.chance(0.05):
            return self.pick([None, "regions", 5, [], {}])
        layout = self.pick(["bands", "grid", "paint", "paint", "Bands", None, 5])
        count = self.pick([0, 1, 2, 2, 3, 4, 4, 5])
        prompts = [self.pick(["a", "b", u"кот", "", "x" * 4001, u"\U0001F30A" * 4001]) for _ in range(count)]
        if self.chance(0.2) and prompts:
            prompts.insert(self.rng.randint(0, len(prompts)), self.pick([None, 5, ["a"]]))
        made = {"prompts": prompts if self.chance(0.95) else "a, b", "layout": layout}
        if self.chance(0.8):
            made["ratios"] = self.pick([[1, 1], [2, 1, 1], [0.3, 0.7], [0, 1], [-1, 2], [1, True], [0.05, 0.95, 0.5],
                                        [0.12345, 0.98765], [1, 2, 3, 4, 5], [], "1:1", None, [1e300, 1], [2.5, 1.5]])
        if self.chance(0.6):
            made["negatives"] = self.pick([[], ["n1"], ["n1", None, 5], ["x" * 4001, ""], "n", None])
        for key in ("strength", "bound", "until", "across"):
            if self.chance(0.5):
                made[key] = self.pick([0, 0.5, 1, 1.0005, 2, 2.5, 10, 11, -1, 0.4, True, False, None, "1", 0.0004, 0.0005, 0.0015])
        if layout == "paint" or self.chance(0.1):
            made["map"] = self.pick(list(MAP_CASES.values()))
        if self.chance(0.5):
            made["cards"] = self.pick([[self.cards(25) for _ in range(count + 1)], [[], self.cards()], "cards", [None, 5], []])
        return made

    def sampling(self, facts):
        if self.chance(0.1):
            return self.pick([None, [], "freeu", True, {}])
        made = {}
        for option in facts["samplingOptions"]:
            if not self.chance(0.2):
                continue
            roll = self.rng.random()
            if roll < 0.3:
                made[option["name"]] = self.pick([True, False, None, 1, "on", [], {}])
                continue
            settings = {}
            for key, usual, low, high in option["settings"]:
                if self.chance(0.6):
                    if isinstance(usual, bool):
                        settings[key] = self.pick([True, False, 1, 0, None, "true"])
                    elif isinstance(usual, str):
                        settings[key] = self.pick((low or []) + ["Bogus", None, 1, True, ""])
                    else:
                        settings[key] = self.value() if self.chance(0.5) else self.pick([low, high, usual, (low or 0) - 1, (high or 0) + 1])
            made[option["name"]] = settings
        if self.chance(0.2):
            made["unknown"] = True
        return made

    def merge(self):
        models = self.spec["models"]
        made = {}
        if len(models) >= 3 and self.chance(0.5):
            # Nearly right: three different checkpoints, the rest left to chance below.
            made = dict(zip(("a", "b", "c"), self.rng.sample(models, 3)), method=self.pick(["sum", "difference"]))
        else:
            if self.chance(0.9):
                made["method"] = self.pick(["sum", "sum", "difference", "Sum", None, 5, ""])
            for key in ("a", "b", "c"):
                if self.chance(0.85):
                    made[key] = self.name_from(models, ("", "missing.safetensors", None, 5, 0, [], True))
        if self.chance(0.4):
            made["blocks"] = self.pick([
                {"IN00": 0.5, "M00": 1, "OUT11": 0}, {"BASE": 0.25}, {"IN00\n": 0.5}, {"in00": 0.5}, {"IN0": 0.5},
                {u"IN\u0660\u0660": 0.5}, {"OUT99": 0.123456}, {"IN00": 1.0001}, {"IN00": -0.0}, {"IN00": True}, {"IN00": None},
                {"IN00": "0.5"}, dict(("IN%02d" % n, 0.5) for n in range(41)), dict(("IN%02d" % n, 0.5) for n in range(40)),
                [], "blocks", 5, None, {}])
        if self.chance(0.5):
            loras = self.spec["loras"] + ["missing lora"]
            made["loras"] = self.pick([
                [{"name": self.pick(loras), "weight": self.pick([1, -2, 2, 2.0001, -2.0001, 0.12345, True, None, "1"])}],
                [{"name": self.pick(loras), "made": self.pick(["2B", "2.9B", "", None, "3B", 2, ["2B"]])}],
                [{"name": self.pick(loras)}], [{"name": ""}], [{"weight": 1}], ["lora_one"], [{"name": 5}],
                [{"name": "lora_one"}] * 8, [{"name": "lora_one"}] * 9, [], {}, "lora_one", 5, None])
        for key in ("ratio", "clip"):
            if self.chance(0.5):
                made[key] = self.share()
        return made if self.chance(0.95) else self.pick([None, [], "merge", 5])

    def finish(self, given):
        if self.chance(0.5):
            given["own"] = self.pick([[], ["scale"], ["upscaler", "denoise"], ["scale", "denoise", "upscaler", "x"], [5, None], "scale", None,
                                      {"scale": 1}])
        for key in ("scale", "denoise"):
            if self.chance(0.5):
                given[key] = self.pick([1, 1.5, 4, 4.0005, 0.9999, 0.05, 0.0499, 1.0005, 2.0015, 0.12345, True, None, "2", 0])
        if self.chance(0.5):
            given["upscaler"] = self.name_from(self.spec["upscalers"], ("", "Missing", None, 5))
        for key in ("pose", "tiles", "enlarge_only", "detail"):
            if self.chance(0.3):
                given[key] = self.pick([True, False, 1, 0, "true", None])
        if self.chance(0.5):
            long = "x" * 60
            given["steps"] = self.pick([
                {"face": {"on": False}}, {"hands": {"on": False}, "face": {"on": False}, "parts": {"on": False}},
                {"face": {"confidence": 0.5, "strength": 0.3}}, {"face": {"confidence": 0.005, "strength": 1.2}},
                {"face": {"confidence": 0.125, "strength": 0.135}}, {"face": {"on": 1, "confidence": True}}, {"face": {}},
                {"face": "off"}, {long + "a": {"on": True}, long + "b": {"confidence": 0.2}}, {u"рука": {"on": False}},
                [], "steps", None, 5, {"face": {"on": False, "extra": 1}}])

    def request(self, facts):
        given = {}
        for key in ("prompt", "negative"):
            if self.chance(0.6):
                given[key] = self.text(web.MAX_TEXT)
        for key in web.LIMITS:
            if self.chance(0.4):
                given[key] = self.value()
        for key, names in (("sampler", self.spec["samplers"]), ("scheduler", self.spec["schedulers"]), ("model", self.spec["models"]),
                           ("vae", self.spec["vaes"])):
            if self.chance(0.5):
                given[key] = self.name_from(names)
        if self.chance(0.3):
            given["transparent"] = self.pick([True, False, 1, "true", None])
        if self.chance(0.3):
            given["seamless"] = self.pick([True, False, 1, "true", None, "across", "Across", "both"])
        if self.chance(0.3):
            given["shift"] = self.pick([3, 3.5, 0, -1, 0.001, 25, 20, True, "3", None, 1e308, 6.25])
            given["guidance"] = self.pick([3, 3.5, 0, -1, 0.001, 35, 30, True, "3", None, 1e308, 6.25])
        if self.chance(0.3):
            given["prediction"] = self.pick(["eps", "v", "vz", "V", "v_prediction", "", None, 1])
        if self.chance(0.3):
            given["recipe"] = self.pick(["0123456789abcdef0123456789abcdef", "0123456789ABCDEF0123456789ABCDEF", "abc", "", None, 5,
                                         "0123456789abcdef0123456789abcdef\n", "../0123456789abcdef0123456789abcd"])
        if self.chance(0.5):
            given["cards"] = self.cards()
        if self.chance(0.5):
            kinds = [way["kind"] for ways in self.spec["references"].values() for way in ways]
            given["refs"] = self.refs(kinds)
        if self.chance(0.4):
            given["controls"] = [self.control() for _ in range(self.pick([0, 1, 2, 4, 6]))] if self.chance(0.9) else self.pick([None, "c", {}])
        if self.chance(0.4):
            given["regions"] = self.regions()
        if self.chance(0.4):
            given["sampling"] = self.sampling(facts)
        for key, at in (("mix", "ratio"), ("switch", "at")):
            if self.chance(0.3):
                second = {"model": self.name_from(self.spec["models"])}
                if self.chance(0.7):
                    second[at] = self.share()
                given[key] = second if self.chance(0.9) else self.pick([None, "m", 5, []])
        if self.chance(0.3):
            given["merge"] = self.merge()
        self.finish(given)
        return given if self.chance(0.97) else self.pick([None, [], "request", 5, True])


# ------------------------------------------------------------ the tests

class RequestTest(unittest.TestCase):
    def check_host(self, name, count, seed):
        with Engine(name) as engine:
            facts = engine.facts()
            maker = Maker(seed, HOSTS[name])
            asked = [maker.request(facts) for _ in range(count)]
            lines = [{"given": given, "facts": facts, "cards": CARD_LIST, "refs": REF_LIST} for given in asked]
            answers = run("request", lines)
            self.assertEqual(len(answers), count)
            for given, answer in zip(asked, answers):
                expected = engine.clean(given)
                self.assertEqual(same(answer["ok"]), same(expected), "clean of %s on %s" % (same(given)[:2000], name))
                self.assertEqual(same(answer["finish"]), same(engine.finish(given)), "finish of %s on %s" % (same(given)[:2000], name))
                problem = regions.problem(given.get("regions")) if isinstance(given, dict) else ""
                self.assertEqual(answer["problem"], problem, "problem of %s" % same(given)[:2000])

    def test_rich_host(self):
        self.check_host("rich", 4000, 11)

    def test_bare_host(self):
        self.check_host("bare", 1500, 12)

    def test_odd_host(self):
        self.check_host("odd", 2000, 13)

    def test_host_without_detail(self):
        self.check_host("nodetail", 1000, 14)

    def one(self, name, given):
        with Engine(name) as engine:
            facts = engine.facts()
            answer = run("request", [{"given": given, "facts": facts, "cards": CARD_LIST, "refs": REF_LIST}])[0]
            self.assertEqual(same(answer["ok"]), same(engine.clean(given)))
            self.assertEqual(same(answer["finish"]), same(engine.finish(given)))
            return answer

    def test_corners_named(self):
        """The corners the generator could miss, each said once, with what comes of them."""
        answer = self.one("rich", {"width": 260, "height": 268, "batch": 1, "cfg": 7})
        self.assertEqual((answer["ok"]["width"], answer["ok"]["height"], answer["ok"]["cfg"]), (256, 272, 7.0))  # 32.5 → 32, 33.5 → 34
        self.assertNotIn("batch", answer["ok"])
        self.assertEqual(self.one("rich", {"batch": 3})["ok"]["batch"], 3)
        self.assertNotIn("batch", self.one("nodetail", {"batch": 3})["ok"])  # a host that cannot make several at once
        for given, seed in ((2 ** 64 - 1, 2 ** 64 - 1), (2 ** 53 + 1, 2 ** 53 + 1), (2 ** 63, 2 ** 63), (2 ** 70, 2 ** 64 - 1), (1e19, 10 ** 19), (4294967296, 4294967296)):
            self.assertEqual(self.one("rich", {"seed": given})["ok"]["seed"], seed, "[GEN-093]")
        self.assertEqual(self.one("rich", {"seed": -2 ** 63})["ok"]["seed"], -1)
        # [GEN-261] The variation's seed above the largest is the largest, and the variation stays.
        answer = self.one("rich", {"variation": 0.4, "subseed": 2 ** 64})["ok"]
        self.assertEqual((answer.get("variation"), answer.get("subseed")), (0.4, 2 ** 64 - 1))
        odd = self.one("odd", {})["ok"]
        self.assertEqual((odd["sampler"], odd["scheduler"], odd["width"], odd["extra"]), ("ddim", "simple", 1000, [1, 2]))
        self.assertEqual(odd["batch"], 3)  # the host's own default kept
        # A merge takes the model and drops a mix and a switch.
        merged = self.one("rich", {"model": "c.safetensors", "mix": {"model": "a.safetensors"}, "switch": {"model": "a.safetensors"},
                                    "merge": {"a": "a.safetensors", "b": "c.safetensors"}})["ok"]
        self.assertEqual((merged["model"], "mix" in merged, "switch" in merged), ("a.safetensors", False, False))
        # A mix of the model itself is no mix.
        self.assertNotIn("mix", self.one("rich", {"model": "a.safetensors", "mix": {"model": "a.safetensors"}})["ok"])
        # A reference id that is a list was a crash of the engine; now it is left out, as anything not an id.
        self.assertEqual(self.one("rich", {"refs": [{"id": ["x"], "kind": "pose"}, {"id": REF_LIST[0], "kind": "pose"}]})["ok"]["refs"],
                         [{"id": REF_LIST[0], "kind": "pose", "weight": 1.0}])
        # Two steps' names cut to one at 60 letters: the second wins, in the first's place.
        steps = self.one("rich", {"steps": {"x" * 61: {"on": False}, "y": {"on": True}, "x" * 62: {"confidence": 0.5}}})["finish"]["steps"]
        self.assertEqual(list(steps), ["x" * 60, "y"])
        self.assertEqual(steps["x" * 60], {"confidence": 0.5})
        # Detailing: on with a detector for a step, off once every step it has is turned off.
        self.assertTrue(self.one("odd", {})["finish"]["detail"])
        self.assertFalse(self.one("odd", {"steps": {"hands": {"on": False}}})["finish"]["detail"])
        self.assertFalse(self.one("nodetail", {})["finish"]["detail"])  # detectors, nothing to read them with

    def test_facts_without_sampling_options(self):
        """Facts of an engine from before samplingOptions: every sampling option is left out,
        the rest is checked as ever."""
        with Engine("rich") as engine:
            facts = engine.facts()
        del facts["samplingOptions"]
        answer = run("request", [{"given": {"sampling": {"freeu": True}, "steps": 30}, "facts": facts, "cards": [], "refs": []}])[0]
        self.assertNotIn("sampling", answer["ok"])
        self.assertEqual(answer["ok"]["steps"], 30)

    def test_facts_hold_every_sampling_option(self):
        with Engine("rich") as engine:
            facts = engine.facts()
            names = [option["name"] for option in facts["samplingOptions"]]
            self.assertEqual(names, sampling.order())
            self.assertIn("pack:sharp", names)
            self.assertLess(names.index("pack:sharp"), names.index("sag"))
            self.assertLess(names.index("pack:late"), names.index("perpneg"))
        for option in facts["samplingOptions"]:
            self.assertEqual([one[0] for one in option["settings"]], list(sampling.settings_of(option["name"])) if option["name"] in sampling.OPTIONS else
                             list(ADDED[option["name"]]["settings"]))


class MapTest(unittest.TestCase):
    def test_painted_maps(self):
        """Every map, for two to four parts and each layout: the same sentence, the same regions."""
        lines, asked = [], []
        for label, text in MAP_CASES.items():
            for count in (2, 3, 4):
                for layout in ("paint", "grid", "bands"):
                    given = {"regions": {"prompts": ["p%d" % n for n in range(count)], "layout": layout, "map": text}}
                    asked.append((label, given))
                    lines.append({"given": given, "facts": {}, "cards": [], "refs": []})
        answers = run("request", lines)
        for (label, given), answer in zip(asked, answers):
            self.assertEqual(answer["problem"], regions.problem(given["regions"]), label)
            self.assertEqual(same(answer["ok"].get("regions")), same(regions.clean(given["regions"])), label)

    def test_maps_read_as_meant(self):
        """What the cases are there for: they are read, or not, as their names say."""
        def problem(label, count=2):
            return regions.problem({"prompts": ["a"] * count, "layout": "paint", "map": MAP_CASES[label]})
        for label in ("halves L", "P 8 bits", "P 4 bits", "P 2 bits", "P with transparency", "interlaced L",
                      "part 2 on the least", "side 2048", "no end chunk"):
            self.assertEqual(problem(label), "", label)
        self.assertEqual(problem("part 2 below the least"), "Region 2 has nothing painted.")
        # 2 and 4 bits of grey are stretched to 0..255: 1 is read as 85 or 17, no part's number.
        self.assertEqual(problem("L 2 bits by hand"), "Region 1 has nothing painted.")
        self.assertEqual(problem("L 4 bits by hand"), "Region 1 has nothing painted.")
        for label in ("L 1 bit (mode 1)", "LA", "RGB", "I;16", "side 2049", "over 512 KiB", "JPEG", "data URL", "padding missing",
                      "space in it", "not base64", "cut in the data", "header checksum broken", "a number", "a list", "empty"):
            self.assertEqual(problem(label), "The painted parts could not be read: paint them again.", label)


class MergeTest(unittest.TestCase):
    def test_recipes(self):
        models, loras = HOSTS["rich"]["models"], HOSTS["rich"]["loras"]
        maker = Maker(21, HOSTS["rich"])
        asked = []
        for n in range(3000):
            asked.append((maker.merge(), models, loras if n % 4 else None))
        answers = run("merge", [{"given": given, "models": m, "loras": l} for given, m, l in asked])
        refused = 0
        for (given, m, l), answer in zip(asked, answers):
            try:
                expected = {"ok": merging.clean(given, m, l)}
            except merging.Refused as error:
                expected = {"refused": str(error)}
                refused += 1
            self.assertEqual(same(answer), same(expected), same(given))
        # Both ways out are taken often.
        self.assertGreater(refused, 500)
        self.assertGreater(len(asked) - refused, 300)

    def test_named_recipes(self):
        def answer(given, loras=None):
            return run("merge", [{"given": given, "models": MODELS, "loras": loras}])[0]
        self.assertEqual(answer({"a": MODELS[0], "b": MODELS[1], "blocks": {"IN00\n": 0.5}})["ok"]["blocks"], {"IN00\n": 0.5})
        self.assertEqual(answer({"a": MODELS[0], "b": MODELS[1], "blocks": {u"IN\u0660\u0660": 1}})["ok"]["blocks"], {u"IN\u0660\u0660": 1.0})
        self.assertEqual(answer({"a": MODELS[0], "loras": [{"name": "x"}]})["ok"]["b"], "")  # LoRAs baked into one checkpoint
        self.assertEqual(answer({"a": MODELS[0], "loras": [{"name": "x"}]}, ["y"])["refused"], "The LoRA x is not here.")
        self.assertEqual(answer({"a": MODELS[0], "b": MODELS[0]})["refused"], "Choose different checkpoints.")
        self.assertEqual(answer({"a": MODELS[0], "b": MODELS[1], "loras": [{"name": "x", "weight": 2.5}]})["refused"],
                         "A LoRA's weight is from -2 to 2.")


class ConstantsTest(unittest.TestCase):
    def test_constants_are_the_engines(self):
        found = run("constants", [{}])[0]["ok"]
        expected = {
            "MAX_TEXT": web.MAX_TEXT, "MIX_LIMITS": list(web.MIX_LIMITS), "SWITCH_LIMITS": list(web.SWITCH_LIMITS),
            "LIMITS": dict((key, list(limits)) for key, limits in web.LIMITS.items()), "DEFAULTS": web.DEFAULTS,
            "FINISH": web.FINISH, "FINISH_LIMITS": dict((key, list(limits)) for key, limits in web.FINISH_LIMITS.items()),
            "FINISH_OWN": list(web.FINISH_OWN), "SHIFT_LIMITS": list(web.SHIFT_LIMITS), "GUIDANCE_LIMITS": list(web.GUIDANCE_LIMITS), "PREDICTIONS": list(web.PREDICTIONS),
            "MAX_CARDS": cards.MAX_CARDS, "MAX_REFS": references.MAX_IN_REQUEST, "REF_WEIGHT": list(references.WEIGHT),
            "CONTROL_TYPES": list(controls.TYPES), "MAX_CONTROLS": controls.MAX_IN_REQUEST,
            "CONTROL_LIMITS": dict((key, list(limits)) for key, limits in controls.LIMITS.items()), "CONTROL_DEFAULTS": controls.DEFAULTS,
            "MOST_REGIONS": regions.MOST_REGIONS, "MAX_WORDS": regions.MAX_WORDS, "MOST_REGION_CARDS": regions.MOST_CARDS,
            "LAYOUTS": list(regions.LAYOUTS), "MAP_SIDE": regions.MAP_SIDE, "MAP_BYTES": regions.MAP_BYTES,
            "LEAST_PAINTED": regions.LEAST_PAINTED, "GRID_LIMITS": list(regions.GRID_LIMITS),
            "METHODS": list(merging.METHODS), "MOST_LORAS": merging.MOST_LORAS, "LORA_WEIGHT": list(merging.LORA_WEIGHT),
            "CHAIN": [{"name": step["name"], "match": list(step["match"])} for step in detail.CHAIN],
            "DETECTOR_ENDINGS": list(detail.ENDINGS),
            "STEP_LIMITS": dict((key, list(limits)) for key, limits in detail.STEP_LIMITS.items()),
        }
        for key in expected:
            self.assertEqual(same(found[key]) if key not in ("LIMITS", "DEFAULTS", "FINISH", "CONTROL_DEFAULTS") else found[key],
                             same(expected[key]) if key not in ("LIMITS", "DEFAULTS", "FINISH", "CONTROL_DEFAULTS") else expected[key], key)
        self.assertEqual(sorted(found), sorted(expected))
        # The order and kind of each default, as a request is written with them.
        self.assertEqual(same(found["DEFAULTS"]), same(web.DEFAULTS))
        self.assertEqual(same(found["FINISH"]), same(web.FINISH))


if __name__ == "__main__":
    unittest.main()
