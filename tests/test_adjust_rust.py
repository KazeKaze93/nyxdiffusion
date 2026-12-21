"""The app's server checks Adjust's stacks (app/server/src/adjust.rs) as the engine does
(adjust.clean_stack, adjust.without_brushes): the same stack back, key for key and number for
number (5 is not 5.0), or the same sentence.

Thousands of stacks are made from a seeded generator: every step with values inside, on and
outside its limits, wrong types, extra keys, steps twice or unknown, parts with every kind of
mask (brush maps good and broken), versions, too many steps or parts. One run uses a fixed seed;
another a new one each time, printed when something differs.
"""
import base64
import io
import json
import os
import random
import subprocess
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_library_rust import SERVER, cargo  # noqa: E402
from nyxdiffusion import adjust  # noqa: E402

CHECK = os.path.join(SERVER, "target", "debug", "nyxd-check" + (".exe" if os.name == "nt" else ""))


def setUpModule():
    subprocess.run([cargo(), "build", "--quiet", "--bin", "nyxd-check"], cwd=SERVER, check=True)


def png(size=(8, 6), mode="L", fmt="PNG"):
    out = io.BytesIO()
    Image.new(mode, size, (10, 20, 30)[:len(Image.getmodebands(mode) * "x")] if Image.getmodebands(mode) > 1 else 1).save(out, fmt)
    return out.getvalue()


def b64(data):
    return base64.b64encode(data).decode("ascii")


GOOD_PNG = png()
MAPS = [
    "", None, b64(GOOD_PNG), "data:image/png;base64," + b64(GOOD_PNG), b64(png((1024, 4))), b64(png((1025, 4))),
    b64(png((4, 4), "RGB")), b64(png((4, 4), "RGBA")), b64(png((4, 4), "I;16")), b64(png((4, 4), "P")), b64(png((4, 4), "1")),
    b64(png((4, 4), "RGB", "JPEG")), b64(png((4, 4), "RGB", "BMP")), b64(GOOD_PNG[:-20]), b64(GOOD_PNG[:30]),
    b64(GOOD_PNG)[:-1], b64(GOOD_PNG) + "=", " " + b64(GOOD_PNG), b64(GOOD_PNG).replace("A", "А", 1), "QUJD", "QUJ=",
    "data:,", ",", "a,b,c", 5, False, True, [b64(GOOD_PNG)], {"map": 1},
    b64(GOOD_PNG[:-8] + b"\x00\x00\x00\x00" + GOOD_PNG[-4:]),  # its last chunk's checksum broken
]

# Every step's settings and the values worth trying for each.
INTS = [0, 1, -1, 50, 99, 100, 101, -100, -101, 150, 151, 253, 254, 255, 256, 359, 360, 2, 3, 35, 36, 80, 10**20]
FLOATS = [0.0, -0.0, 0.5, 1.5, 2.5, 99.5, 100.4, 100.5, -100.5, 0.1, 0.09999, 9.99, 9.995, 1.005, 2.675, 0.125, 0.12345,
          0.99995, 1.0, 3.0, 3.0001, 0.49999, 1e-7, 1e300, -1e300, 255.0, 255.01, 0.25, 0.5000000001]
ODD = [None, True, False, "5", "", [], {}, [1, 2], {"a": 1}]
SCALARS = {
    "denoise": ("luminance", "colour"), "jpeg": ("amount",), "white_balance": ("temperature", "tint"), "haze": ("amount",),
    "saturation": ("saturation", "vibrance"), "clarity": ("amount",), "sharpen": ("amount", "radius", "edges"),
    "fine_detail": ("amount",), "bloom": ("amount", "threshold", "spread"), "glow": ("strength", "reach", "hue", "colour", "x", "y"),
    "vignette": ("amount", "midpoint", "roundness", "feather"), "aberration": ("amount",), "grain": ("amount", "size", "colour"),
    "line_art": ("amount", "detail", "width", "clean", "tones", "size"),
}
OPS = sorted(adjust.OPS)
CHANNELS = ["all", "r", "g", "b", "x", "R"]
RANGES = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta", "pink", "Red"]


class Maker(object):
    def __init__(self, seed):
        self.rng = random.Random(seed)

    def chance(self, share):
        return self.rng.random() < share

    def pick(self, items):
        return self.rng.choice(items)

    def value(self):
        roll = self.rng.random()
        if roll < 0.45:
            return self.pick(INTS)
        if roll < 0.8:
            return self.pick(FLOATS)
        if roll < 0.9:
            return round(self.rng.uniform(-120, 300), self.rng.randint(0, 6))
        return self.pick(ODD)

    def point(self):
        if self.chance(0.85):
            return [self.pick([0, 1, 0.5, 0.25, 0.12345, 0.99995, 1.0001, -0.1, 0.33333333]) for _ in range(2)]
        return self.pick([[0.5], [0.1, 0.2, 0.3], "0,0", None, [True, 0.5], [0.5, None]])

    def settings(self, name):
        given = {}
        if name in SCALARS:
            for key in SCALARS[name]:
                if self.chance(0.6):
                    given[key] = self.value()
        elif name == "levels":
            given["channels"] = dict((self.pick(CHANNELS), dict((key, self.value()) for key in ("black", "gamma", "white", "out_black", "out_white")
                                                                 if self.chance(0.5))) for _ in range(self.rng.randint(0, 3)))
            if self.chance(0.1):
                given["channels"] = self.pick(ODD)
        elif name == "curve":
            channels = {}
            for _ in range(self.rng.randint(0, 3)):
                count = self.pick([2, 3, 5, 16, 17, 1, 0])
                xs = sorted(self.rng.uniform(0, 255) for _ in range(count)) if self.chance(0.8) else [self.value() for _ in range(count)]
                channels[self.pick(CHANNELS)] = [[round(x, self.rng.randint(0, 4)) if isinstance(x, float) else x, self.value() if self.chance(0.2) else round(self.rng.uniform(0, 255), 3)]
                                                 for x in xs]
                if self.chance(0.05):
                    channels["all"] = self.pick([[[0, 0], [0, 255]], [[0, 0], [255, 255, 1]], "points", [[0, 0], (255, 255)]])
            given["channels"] = channels
        elif name == "hsl":
            given["ranges"] = dict((self.pick(RANGES), dict((key, self.value()) for key in ("hue", "saturation", "lightness", "x")
                                                             if self.chance(0.45 if key != "x" else 0.03))) for _ in range(self.rng.randint(0, 3)))
        elif name == "split_toning":
            for key in ("shadows", "highlights"):
                if self.chance(0.6):
                    given[key] = dict((one, self.value()) for one in ("hue", "amount") if self.chance(0.6)) if self.chance(0.9) else self.pick(ODD)
            if self.chance(0.5):
                given["balance"] = self.value()
        elif name == "depth_of_field":
            for key in ("amount", "zone"):
                if self.chance(0.6):
                    given[key] = self.value()
            if self.chance(0.5):
                given["source"] = self.pick(["depth", "gradient", "Depth", "", None, 1, "lens"])
            if self.chance(0.4):
                given["near"] = self.pick([True, False, 1, 0, None, "yes"])
            for key in ("focus", "from", "to"):
                if self.chance(0.5):
                    given[key] = self.point()
            if self.chance(0.08):
                given["to"] = given.get("from", [0.5, 1.0])
        elif name == "halftone":
            for key in ("amount", "size", "angle"):
                if self.chance(0.6):
                    given[key] = self.value()
            if self.chance(0.5):
                given["mode"] = self.pick(["mono", "colour", "Mono", "color", "", None, 1])
            if self.chance(0.5):
                given["shape"] = self.pick(["dot", "line", "dots", "Family", None, 0])
        elif name == "gradient_map":
            if self.chance(0.6):
                given["amount"] = self.value()
            if self.chance(0.8):
                colours = ["#000000", "#FFFFFF", "#a1B2c3", "#12345", "#1234567", "123456", "#12345g", u"#\u00e9\u00e9\u00e9", "", None, 5]
                count = self.pick([2, 2, 3, 5, 1, 6, 0])
                places = sorted(self.rng.uniform(0, 100) for _ in range(count)) if self.chance(0.8) else [self.value() for _ in range(count)]
                given["stops"] = [[round(at, self.rng.randint(0, 3)) if isinstance(at, float) else at,
                                   self.pick(colours[:3]) if self.chance(0.85) else self.pick(colours)] if self.chance(0.95) else self.pick(ODD)
                                  for at in places]
                if self.chance(0.05):
                    given["stops"] = self.pick(ODD)
                if self.chance(0.05) and isinstance(given["stops"], list):
                    given["stops"] = list(reversed(given["stops"]))
        elif name == "colour_match":
            if self.chance(0.5):
                given["name"] = self.pick(["", "seed 7", "x" * 80, "x" * 81, u"кадр", 5, None])
            for key in ("mean", "spread"):
                if self.chance(0.6):
                    given[key] = [self.value() for _ in range(self.pick([3, 3, 3, 2, 4]))] if self.chance(0.85) else self.pick(ODD)
            for key in ("amount", "tone"):
                if self.chance(0.5):
                    given[key] = self.value()
        elif name == "lut":
            if self.chance(0.7):
                given["lut"] = self.pick(["", "0123456789abcdef", "0123456789abcdef\n", "0123456789ABCDEF", "0123456789abcde", "nope", 5, None])
            if self.chance(0.5):
                given["name"] = self.pick(["", "Video", "x" * 80, "x" * 81, 3, None])
            if self.chance(0.5):
                given["strength"] = self.value()
        if self.chance(0.04):
            given[self.pick(["extra", "Amount", "amount ", "op2"])] = 1
        return given

    def step(self, name=None):
        name = name or self.pick(OPS)
        step = dict(self.settings(name), op=name)
        if self.chance(0.2):
            step["on"] = self.pick([True, False, False, 1, 0, None, "true"])
        if self.chance(0.02):
            step["op"] = self.pick([None, 5, 1.0, "Grain", "", ["grain"], {"op": "grain"}, "unknown", True])
        if self.chance(0.01):
            return self.pick(ODD + ["step"])
        return step

    def mask(self):
        kind = self.pick(["brush", "gradient", "luminance", "luminance", "gradient", "brush", "depth", "depth", "other", None, 3])
        mask = {"kind": kind} if self.chance(0.97) else {}
        if self.chance(0.3):
            mask["invert"] = self.pick([True, False, 1, None])
        if kind == "brush":
            if self.chance(0.9):
                mask["map"] = self.pick(MAPS)
        elif kind == "gradient":
            for key in ("from", "to"):
                if self.chance(0.9):
                    mask[key] = self.point()
            if self.chance(0.1):
                mask["to"] = mask.get("from")
        else:
            for key in ("from", "to", "soft"):
                if self.chance(0.6):
                    mask[key] = self.value()
        if self.chance(0.04):
            mask[self.pick(["soft", "map", "size"])] = 1
        if self.chance(0.02):
            return self.pick(ODD)
        return mask

    def part(self):
        part = {"name": self.pick(["Face", "  Sky  ", "", "   ", "x" * 40, "x" * 41, " " + "y" * 40 + " ", u"Лицо",
                                   "　Face　", 7, None])}
        if self.chance(0.3):
            part["on"] = self.pick([True, False, 0, None])
        if self.chance(0.9):
            part["mask"] = self.mask()
        if self.chance(0.8):
            part["adjust"] = dict((key, self.value()) for key in adjust.PART_FIELDS + ("glow",) if self.chance(0.3 if key != "glow" else 0.02))
        if self.chance(0.03):
            part["extra"] = 1
        return part if self.chance(0.98) else self.pick(ODD)

    def stack(self):
        stack = {}
        if self.chance(0.15):
            # Up to the edge of u64: a whole number past it is read by the server as a float
            # (serde_json without arbitrary precision), and no version is ever that large.
            stack["v"] = self.pick([1, 0, -3, 2, 1.0, True, "1", None, 2**63, 2**64 - 1, -2**63])
        if self.chance(0.9):
            count = self.pick([0, 1, 2, 3, 5, 8, 19, 33])
            names = self.rng.sample(OPS, min(count, len(OPS))) if self.chance(0.8) else [self.pick(OPS) for _ in range(count)]
            stack["steps"] = [self.step(name) for name in names] + [self.step() for _ in range(max(0, count - len(OPS)))]
        if self.chance(0.5):
            stack["parts"] = [self.part() for _ in range(self.pick([0, 1, 2, 3, 8, 9]))]
        if self.chance(0.03):
            stack[self.pick(["layers", "V", "steps2"])] = []
        if self.chance(0.03):
            stack["steps"] = self.pick(ODD)
        if self.chance(0.02):
            return self.pick(ODD + [[stack]])
        return stack


def engine(stack):
    try:
        clean = adjust.clean_stack(stack)
    except adjust.Refused as error:
        return {"refused": str(error)}
    return {"ok": clean, "plain": adjust.without_brushes(clean)}


def server(stacks):
    lines = "\n".join(json.dumps(stack, allow_nan=False) for stack in stacks) + "\n"
    done = subprocess.run([CHECK, "stack"], input=lines.encode("utf-8"), stdout=subprocess.PIPE, check=True)
    return [json.loads(line) for line in done.stdout.decode("utf-8").split("\n") if line]


class CleanStackTest(unittest.TestCase):
    def compare(self, seed, count):
        maker = Maker(seed)
        stacks = [maker.stack() for _ in range(count)]
        answers = server(stacks)
        self.assertEqual(len(answers), len(stacks))
        kinds = {"ok": 0, "refused": 0}
        for stack, mine in zip(stacks, answers):
            theirs = engine(stack)
            kinds["ok" if "ok" in theirs else "refused"] += 1
            # As text: 5 and 5.0 differ, and so does the order of keys.
            self.assertEqual(json.dumps(mine, ensure_ascii=False), json.dumps(theirs, ensure_ascii=False),
                             "seed %s, stack %s" % (seed, json.dumps(stack)[:1500]))
        return kinds

    def test_a_fixed_seed(self):
        kinds = self.compare(20261212, 6000)
        # The generator reaches both answers often enough to be worth it.
        self.assertGreater(kinds["ok"], 600, kinds)
        self.assertGreater(kinds["refused"], 2000, kinds)

    def test_a_new_seed(self):
        seed = int(time.time() * 1000) % 1000000007
        self.compare(seed, 2000)

    def test_each_step_alone_and_full(self):
        """Every step on its own, left empty and with every value of its settings in turn."""
        stacks = []
        for name in OPS:
            stacks.append({"steps": [{"op": name}]})
            for key in SCALARS.get(name, ()):
                for value in INTS + FLOATS + ODD:
                    stacks.append({"steps": [{"op": name, key: value}]})
        for kind in ("brush", "gradient", "luminance"):
            for value in MAPS if kind == "brush" else INTS + FLOATS + ODD:
                key = "map" if kind == "brush" else "soft"
                stacks.append({"parts": [{"name": "P", "mask": {"kind": kind, key: value}}]})
        answers = server(stacks)
        for stack, mine in zip(stacks, answers):
            self.assertEqual(json.dumps(mine, ensure_ascii=False), json.dumps(engine(stack), ensure_ascii=False), json.dumps(stack)[:400])

    def test_a_line_that_is_not_json(self):
        done = subprocess.run([CHECK, "stack"], input=b'{"v": NaN}\n{\n[1]\n', stdout=subprocess.PIPE, check=True)
        self.assertEqual([json.loads(line) for line in done.stdout.decode().splitlines()],
                         [{"unread": True}, {"unread": True}, {"refused": "The changes could not be read."}])


if __name__ == "__main__":
    unittest.main()
