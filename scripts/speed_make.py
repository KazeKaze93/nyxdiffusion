"""A made-up library of N pictures for scripts/speed_check.py: one in ten deleted by itself and one in a
hundred in the bin, as in a library long in use.

    python scripts/speed_make.py FOLDER N          FOLDER must not be there yet; 100 000 take about a minute
"""
import io
import json
import os
import random
import sqlite3
import sys
import time
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from PIL import Image, PngImagePlugin  # noqa: E402

from nyxdiffusion.library import COLUMNS, Library, _row  # noqa: E402

WORDS = "lamp harbour forest portrait street dragon winter glass garden train moon cat river tower coat".split()


def make(folder, count):
    data = os.path.join(folder, "data")
    images = os.path.join(data, "images")
    os.makedirs(folder)
    for name in ("styles", "models", "bin"):
        os.makedirs(os.path.join(folder, name))
    Library(data).close()
    draw = random.Random(7)
    info = PngImagePlugin.PngInfo()
    info.add_text("parameters", "a red lamp\nSteps: 20, Sampler: Euler, CFG scale: 7, Seed: 5, Size: 64x64, Model: m1")
    png, small = io.BytesIO(), io.BytesIO()
    Image.effect_noise((64, 64), 40).convert("RGB").save(png, "PNG", pnginfo=info)
    Image.new("RGB", (32, 32), (90, 120, 150)).save(small, "JPEG")
    now, rows = time.time(), []
    for at in range(count):
        picture = uuid.UUID(int=draw.getrandbits(128)).hex
        params = {"prompt": "%s, soft light, detailed background, %d <lora:style_%d:0.7>%s" % (", ".join(draw.sample(WORDS, 6)), at, at % 40, "" if at % 997 else ", zeppelin"),
                  "negative": "blurry, lowres, watermark", "seed": at, "steps": 20 + at % 10, "cfg": 5 + at % 3, "sampler": ("Euler", "Euler a", "DPM++ 2M")[at % 3],
                  "scheduler": "Automatic", "model": "model_%d.safetensors" % (at % 25), "width": 832, "height": 1216, "cards": [{"source": "pack", "name": "Style_%d" % (at % 200)}]}
        record = {"id": picture, "sheet": "%032x" % (at // 4), "created": now - 9e6 + at * 80, "width": 832, "height": 1216, "params": params, "picked": at % 50 == 0,
                  "rejected": at % 60 == 1, "station": "pick", "kind": "draft", "parent": ""}
        if at % 10 == 3:
            record["gone"] = True
            if at % 100 == 3:
                record["binned"] = {"picked": False, "early": None}
        else:
            with open(os.path.join(images, picture + ".png"), "wb") as handle:
                handle.write(png.getvalue() + b"\0" * draw.randrange(900))  # of many sizes
            with open(os.path.join(images, picture + "-thumb.jpg"), "wb") as handle:
                handle.write(small.getvalue())
        rows.append(_row(record, at + 1, at + 1))
    db = sqlite3.connect(os.path.join(data, "library.db"))
    db.executemany("INSERT INTO records (%s) VALUES (%s)" % (COLUMNS, ",".join("?" * 13)), rows)
    db.execute("UPDATE counter SET rev = ?", (count,))
    db.commit()
    db.close()
    with io.open(os.path.join(data, "storage.json"), "w", encoding="utf-8") as handle:
        handle.write(json.dumps({"batches": 0}))  # no draft goes by itself while it is measured


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    make(sys.argv[1], int(sys.argv[2]))
    print("made", sys.argv[2])
