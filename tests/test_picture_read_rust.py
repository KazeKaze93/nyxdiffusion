"""Reading a picture's file (POST /picture/read) on the app's server (app/server, picture_read.rs
with png_read.rs and pictures::open) against the engine's own (file_read.read and
Works.answer_picture_read).

One host is set up for both (models, LoRAs with an alias, VAEs, samplers and schedules, a names
table, a pack of cards); the engine's Works answers with its Python, nyxd-serve gets the host's
facts from the engine (test_host_facts.Engine) and answers with its Rust. Every file below goes to
both, and the whole answer must be the same JSON: the status, what was found and "take".

The files: PNG with tEXt, zTXt and iTXt (plain and compressed), A1111 parameters, ComfyUI
graphs (prompt and workflow), NyxDiffusion's own chunk new and old, texts before and after the
picture's data, the last of a key winning; JPEG and WebP with an EXIF UserComment in UTF-16 of
both byte orders, ASCII, undefined and no charset, in the Exif IFD and in IFD0; WebP with XMP;
MPO, GIF, BMP, TIFF. And the broken ones: checksums wrong before and after the data, chunks cut
short or of a length past the file, broken and unknown compression, invalid UTF-8, text past
Pillow's limits (1 MiB a compressed chunk, 64 MiB in all), files cut at every part, junk, an
empty body and a file past the 64 MiB limit.

Known differences from the troubles log (feat/rust-rest) are asserted as the server's documented
behaviour, each with its note: a seed past i64 and a NaN CFG in
the A1111 line. One difference not in the log is marked as an expected failure (a JPEG cut short).
"""
import io
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zlib

import numpy as np
from PIL import Image, PngImagePlugin

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_library_rust import BINARY, PACK, REPO, free_port, setUpModule as build_server  # noqa: E402
from test_host_facts import Engine  # noqa: E402

import foreign_files  # noqa: E402
from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

KEY = "k" * 32
STATE = {}
MAX_READ = 64 * 1024 * 1024
MIB = 1024 * 1024


class Host(FakeHost):
    def samplers(self):
        return ["Euler a", "DPM++ 2M", "euler", "Mine"]

    def schedulers(self):
        return ["Karras", "normal"]

    def vaes(self):
        return ["sdxl_vae.safetensors", "sub/other.pt"]


def safetensors(path, meta):
    header = json.dumps({"__metadata__": meta}).encode()
    with open(path, "wb") as out:
        out.write(struct.pack("<Q", len(header)) + header)


def setUpModule():
    build_server()
    root = tempfile.mkdtemp(prefix="nyxdiffusion-picture-read-")
    STATE["root"] = root
    try:
        engine_folder, server_folder, styles, models = [os.path.join(root, n) for n in ("engine", "server", "styles", "models")]
        for kind in ("checkpoints", "loras", "embeddings"):
            os.makedirs(os.path.join(models, kind))
        safetensors(os.path.join(models, "loras", "inkline.safetensors"), {"ss_output_name": "InkStyleV2"})
        safetensors(os.path.join(models, "loras", "Glow.safetensors"), {})
        for folder in ("a", "b"):
            os.makedirs(os.path.join(models, "loras", folder))
            safetensors(os.path.join(models, "loras", folder, "twin.safetensors"), {})
        os.makedirs(styles)
        os.makedirs(engine_folder)
        with io.open(os.path.join(styles, "pack.csv"), "w", encoding="utf-8", newline="") as out:
            out.write(PACK)
        with open(os.path.join(engine_folder, "names.json"), "w") as out:
            json.dump({"sampler": {"euler_ancestral": "Euler a", "my_sampler": "Mine"}, "scheduler": {"karras": "Karras"}}, out)
        shutil.copytree(engine_folder, server_folder)
        works = web.Works(Host(models=models), engine_folder, styles)
        STATE["works"] = works
        worker = Engine(works, KEY)
        STATE["worker"] = worker
        threading.Thread(target=worker.serve_forever, daemon=True).start()
        port = free_port()
        STATE["process"] = subprocess.Popen(
            [BINARY, "--port", str(port), "--worker", str(worker.server_address[1]), "--data", server_folder, "--code", REPO, "--styles", styles],
            env=dict(os.environ, NYXD_WORKER_KEY=KEY), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        STATE["port"] = port
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.05)
    except BaseException:
        tearDownModule()
        raise


def tearDownModule():
    process = STATE.pop("process", None)
    if process is not None:
        process.kill()
        process.wait()
    worker = STATE.pop("worker", None)
    if worker is not None:
        worker.shutdown()
        worker.server_close()
    works = STATE.pop("works", None)
    if works is not None:
        works.library.close()
    shutil.rmtree(STATE.pop("root", ""), ignore_errors=True)


# ------------------------------------------------------------------------------ files to read

RNG = np.random.default_rng(2)
IMG = Image.fromarray(RNG.integers(0, 256, (24, 32, 3), dtype=np.uint8))


def saved(img, fmt, **options):
    out = io.BytesIO()
    img.save(out, fmt, **options)
    return out.getvalue()


def png(**texts):
    info = PngImagePlugin.PngInfo()
    for key, value in texts.items():
        info.add_text(key, value)
    return saved(IMG, "PNG", pnginfo=info)


def chunk(kind, body, crc=None):
    crc = zlib.crc32(kind + body) & 0xFFFFFFFF if crc is None else crc
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", crc)


def ztxt(key, value, method=0):
    return chunk(b"zTXt", key + b"\0" + bytes([method]) + zlib.compress(value))


def itxt(key, value, compressed=False, method=0, language=b"", translated=b""):
    body = zlib.compress(value) if compressed else value
    return chunk(b"iTXt", key + b"\0" + bytes([1 if compressed else 0, method]) + language + b"\0" + translated + b"\0" + body)


PLAIN = saved(IMG, "PNG")
IDAT_AT = PLAIN.index(b"IDAT") - 4
IEND_AT = PLAIN.index(b"IEND") - 4


def png_with(before=b"", after=b""):
    """The plain PNG with chunks put in before its picture's data and after it (before IEND)."""
    return PLAIN[:IDAT_AT] + before + PLAIN[IDAT_AT:IEND_AT] + after + PLAIN[IEND_AT:]


def exif_file(comment, fmt="JPEG", ifd0=False, img=IMG, **options):
    exif = Image.Exif()
    if ifd0:
        exif[0x9286] = comment
    else:
        exif.get_ifd(0x8769)[0x9286] = comment
    return saved(img, fmt, exif=exif.tobytes(), **options)


def jpeg_with_app1(body):
    """A JPEG with a hand-made APP1 segment right after SOI."""
    plain = saved(IMG, "JPEG", quality=90)
    return plain[:2] + b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body + plain[2:]


def unicode(text, order="le"):
    return b"UNICODE\0" + text.encode("utf-16-" + order)


A1111 = ("a girl <lora:InkStyleV2:0.7> <lora:glow> <lora:missing:x>, smile\nNegative prompt: bad\nSteps: 28, Sampler: euler_ancestral, "
         "Schedule type: karras, CFG scale: 6, Seed: 42, Size: 640x832, Model: fake-b, VAE: sdxl_vae, Clip skip: 2, Hires: \"a, b\", "
         "Odd key: 1, Size: 9x")
CK = {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "dir\\fake-a.safetensors"}}
LORA1 = {"class_type": "LoraLoader", "inputs": {"lora_name": "sub\\inkline.safetensors", "strength_model": 0.8, "model": ["1", 0]}}
LORA2 = {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": "Glow.safetensors", "model": ["2", 0]}}
POS = {"class_type": "CLIPTextEncode", "inputs": {"text": "sky"}}
SDXL = {"class_type": "CLIPTextEncodeSDXL", "inputs": {"text_g": "a", "text_l": "a", "text": "b"}}
NEG = {"class_type": "CLIPTextEncode", "inputs": {"text": ["9", 0]}}
NINE = {"class_type": "WildcardNode", "inputs": {}}
EMPTY = {"class_type": "EmptyLatentImage", "inputs": {"width": 512, "height": 768}}


def ks(**changed):
    return {"class_type": "KSampler", "inputs": dict({"seed": 5, "steps": 20, "cfg": 7.5, "sampler_name": "euler_ancestral", "scheduler": "karras",
                                                      "model": ["3", 0], "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0]}, **changed)}


GRAPHS = {
    # The graphs of the first comparison (read_cmp).
    "one": {"1": CK, "2": LORA1, "3": LORA2, "4": POS, "5": NEG, "6": EMPTY, "7": ks(), "9": NINE},
    "two": {"1": CK, "3": CK, "4": POS, "5": POS, "6": EMPTY, "7": ks(), "8": ks()},
    "none": {"1": CK, "3": CK, "4": POS, "5": POS, "7": ks(latent_image=["1", 0])},
    "combine": {"1": CK, "3": CK, "4": {"class_type": "ConditioningCombine", "inputs": {"b": ["10", 0], "a": ["11", 0]}}, "10": POS, "11": SDXL,
                "5": {"class_type": "ConditioningSetArea", "inputs": {"conditioning": ["10", 0]}},
                "6": {"class_type": "LatentPass", "inputs": {"samples": ["12", 0]}}, "12": EMPTY,
                "7": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise_seed": 77, "model": ["3", 0], "positive": ["4", 0], "negative": ["5", 0],
                                                                        "latent_image": ["6", 0]}}},
    "unet": {"3": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux.sft"}}, "4": POS,
             "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["4", 0]}}, "6": EMPTY, "7": ks(seed=True)},
    "cycle": {"3": {"class_type": "LoraLoader", "inputs": {"lora_name": "x", "model": ["3", 0]}}, "4": POS, "5": POS, "6": EMPTY, "7": ks()},
    # More corners.
    "empty": {},
    "advanced": {"1": CK, "3": CK, "4": POS, "5": POS, "6": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 1024, "height": 1024.0}},
                 "7": {"class_type": "KSamplerAdvanced", "inputs": {"noise_seed": 2 ** 40, "steps": "30", "cfg": 4, "sampler_name": "dpmpp_2m",
                                                                    "scheduler": "sgm_uniform", "model": ["3", 0], "positive": ["4", 0],
                                                                    "negative": ["5", 0], "latent_image": ["6", 0]}}},
    "gguf and odd lora": {"3": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": "m.gguf"}},
                          "8": {"class_type": "LoraLoader", "inputs": {"lora_name": "a/b\\Glow.safetensors", "strength_model": "0.5", "model": ["3", 0]}},
                          "4": POS, "5": POS, "6": EMPTY, "7": ks(model=["8", 0], sampler_name="my_sampler", scheduler="exponential", cfg=None)},
    "concat and text links": {"1": CK, "3": CK, "4": {"class_type": "ConditioningConcat", "inputs": {"conditioning_to": ["10", 0], "conditioning_from": ["11", 0]}},
                              "10": POS, "11": {"class_type": "CLIPTextEncode", "inputs": {"text": ["12", 0]}}, "12": {"class_type": "StringNode", "inputs": {}},
                              "5": {"class_type": "ConditioningSetTimestepRange", "inputs": {"conditioning": ["99", 0]}}, "6": EMPTY, "7": ks()},
    "upscaled latent": {"1": CK, "3": CK, "4": POS, "5": POS, "6": {"class_type": "LatentUpscale", "inputs": {"samples": ["12", 0]}}, "12": EMPTY, "7": ks()},
    "two links into latent": {"1": CK, "3": CK, "4": POS, "5": POS, "6": {"class_type": "LatentBlend", "inputs": {"a": ["12", 0], "b": ["13", 0]}},
                              "12": EMPTY, "13": EMPTY, "7": ks()},
    "bad nodes": {"1": "not a node", "2": None, "3": CK, "4": POS, "5": POS, "6": EMPTY, "7": ks(), "8": {"class_type": 5}, "9": {"inputs": []}},
    "unicode words": {"1": CK, "3": CK, "4": {"class_type": "CLIPTextEncode", "inputs": {"text": "лиса, 狐, été \U0001F98A"}}, "5": POS, "6": EMPTY,
                      "7": ks(seed=-1, steps=True, cfg=1e308)},
    "deep words": dict({"1": CK, "3": CK, "5": POS, "6": EMPTY, "7": ks(positive=["c0", 0])},
                       **{"c%d" % i: {"class_type": "ConditioningSetArea", "inputs": {"conditioning": ["c%d" % (i + 1), 0]}} for i in range(25)},
                       **{"c25": POS}),
}

OWN = json.dumps({"v": 1, "words": "own words", "negative": "own neg", "cards": [
    {"source": "pack.csv", "name": "Plain", "prompt": "plain", "negative": ""},
    {"source": "pack.csv", "name": "light_soft_glow", "prompt": "other", "negative": "", "title": "Glow"},
    {"source": "x.csv", "name": "Gone", "prompt": "{prompt}, gone", "title": ""}, {"name": 5}],
    "regions": {"prompts": ["left", "right"], "negatives": ["n"],
                "cards": [[{"source": "pack.csv", "name": "Plain", "prompt": "plain", "negative": ""}], [{"source": "y", "name": "Lost", "prompt": "lost"}]],
                "mode": "columns"}})


def own(**kept):
    return json.dumps(dict({"v": 1}, **kept))


def mpo():
    out = io.BytesIO()
    IMG.save(out, "MPO", save_all=True, append_images=[IMG])
    return out.getvalue()


def broken_crc(data, kind):
    """`data` with the checksum of its first `kind` chunk wrong."""
    at = data.index(kind) - 4
    length = struct.unpack(">I", data[at:at + 4])[0]
    end = at + 8 + length
    return data[:end] + bytes([data[end] ^ 0xFF]) + data[end + 1:]


def cases():
    jpeg_plain = saved(IMG, "JPEG", quality=90)
    webp_plain = saved(IMG, "WEBP", quality=80)
    bmp_plain = saved(IMG, "BMP")
    gif_plain = saved(IMG.convert("P"), "GIF")
    a1111_after = png_with(after=chunk(b"tEXt", b"parameters\0" + A1111.encode("latin-1")))
    return [
        # ------------------------------------------------------------ from the first comparison
        ("a1111", png(parameters=A1111)), ("plain words", png(parameters="just words")), ("blank", png(parameters="  ")), ("none", png()),
        ("own", png(parameters=A1111, nyxdiffusion=OWN)), ("own old", png(nyxxworks=OWN)), ("own bad", png(nyxdiffusion="{bad")),
        ("own list", png(nyxdiffusion="[1]")), ("graph bad", png(prompt="{not json")), ("graph list", png(prompt="[]")),
        *[("graph " + k, png(prompt=json.dumps(v))) for k, v in GRAPHS.items()],
        ("exif unicode le", exif_file(unicode("Steps: 3, Seed: 1\nx"))), ("exif unicode be", exif_file(unicode("лиса\nSteps: 4", "be"))),
        ("exif unicode odd", exif_file(b"UNICODE\0a\0b")), ("exif ascii", exif_file(b"ASCII\0\0\0caf\xe9\0\0")),
        ("exif undefined", exif_file(b"\0" * 8 + "ü words".encode())), ("exif nocharset", exif_file(b"JIS\0\0\0\0\0hello")),
        ("exif ifd0", exif_file(b"ASCII\0\0\0zero", ifd0=True)), ("exif text type", exif_file("as text", ifd0=True)),
        ("webp exif", exif_file(unicode("w\nSteps: 9"), fmt="WEBP")), ("mpo", mpo()), ("gif", gif_plain), ("junk", b"nope"), ("empty", b""),
        # ----------------------------------------------------------------------- PNG text kinds
        ("png itxt", saved(IMG, "PNG", pnginfo=info_with(("itxt", "parameters", A1111)))),
        ("png itxt zipped", saved(IMG, "PNG", pnginfo=info_with(("itxt zip", "parameters", A1111)))),
        ("png ztxt", saved(IMG, "PNG", pnginfo=info_with(("ztxt", "parameters", A1111)))),
        ("png itxt unicode", png(parameters="лиса и 狐 \U0001F98A <lora:Glow:0.3>\nSteps: 5, Seed: 7")),
        ("png text latin-1", png(parameters="caf\xe9 \xd7 \xff\nSteps: 6")),
        ("png two parameters, last wins", png_with(before=chunk(b"tEXt", b"parameters\0first") + chunk(b"tEXt", b"parameters\0second\nSteps: 2"))),
        ("png parameters after the data", a1111_after),
        ("png parameters before and after", png_with(before=chunk(b"tEXt", b"parameters\0before"), after=chunk(b"tEXt", b"parameters\0after\nSteps: 9"))),
        ("png text without NUL", png_with(before=chunk(b"tEXt", b"parameters"))),
        ("png text empty key", png_with(before=chunk(b"tEXt", b"\0parameters"))),
        ("png text empty", png_with(before=chunk(b"tEXt", b""))),
        ("png ztxt broken zlib", png_with(before=chunk(b"zTXt", b"parameters\0\0" + b"not zlib at all"))),
        ("png ztxt cut stream", png_with(before=chunk(b"zTXt", b"parameters\0\0" + zlib.compress(A1111.encode() * 20)[:60]))),
        ("png ztxt unknown method", png_with(before=ztxt(b"parameters", b"words", method=1))),
        ("png ztxt no method byte", png_with(before=chunk(b"zTXt", b"parameters\0"))),
        ("png itxt broken zlib", png_with(before=chunk(b"iTXt", b"parameters\0\1\0\0\0garbage"))),
        ("png itxt unknown method", png_with(before=itxt(b"parameters", b"words", compressed=True, method=2))),
        ("png itxt invalid utf-8", png_with(before=itxt(b"parameters", b"caf\xe9 words"))),
        ("png itxt invalid language", png_with(before=itxt(b"parameters", b"words", language=b"\xff\xfe"))),
        ("png itxt short", png_with(before=chunk(b"iTXt", b"parameters\0\0"))),
        ("png itxt no translated", png_with(before=chunk(b"iTXt", b"parameters\0\0\0en\0words"))),
        ("png itxt language and translated", png_with(before=itxt(b"parameters", "лиса\nSteps: 3".encode(), language=b"ru", translated="лиса".encode()))),
        ("png comfy prompt and workflow", png(prompt=json.dumps(GRAPHS["one"]), workflow=json.dumps({"nodes": [], "links": []}))),
        ("png workflow only", png(workflow=json.dumps({"nodes": [{"id": 1, "type": "KSampler"}]}))),
        ("png prompt as string", png(prompt=json.dumps("a string"))), ("png prompt as number", png(prompt="5")),
        ("png prompt and parameters", png(parameters=A1111, prompt=json.dumps(GRAPHS["one"]))),
        ("png own and graph", png(prompt=json.dumps(GRAPHS["one"]), nyxdiffusion=OWN)),
        ("png own empty, old one there", png(nyxdiffusion="", nyxxworks=OWN)),
        ("png own null", png(nyxdiffusion="null")),
        ("png own odd regions", png(nyxdiffusion=own(words=5, negative=None, cards="x", regions={"prompts": "x"}))),
        ("png own regions no cards", png(nyxdiffusion=own(words="w", regions={"prompts": ["a", "b", "c"], "negatives": None, "mode": "rows"}))),
        ("png own regions more cards than prompts", png(nyxdiffusion=own(words="w", regions={
            "prompts": ["a"], "cards": [[{"source": "pack.csv", "name": "Plain"}], [{"source": "pack.csv", "name": "Plain"}]]}))),
        ("png own card of a name in two rows", png(nyxdiffusion=own(words="w", cards=[{"source": "pack.csv", "name": "STYLE_Ink_Wash"}]))),
        ("png own regions list", png(nyxdiffusion=own(words="w", regions=[1, 2]))),
        ("png eXIf ignored", png_with(before=chunk(b"eXIf", Image.Exif().tobytes()))),
        # ---------------------------------------------------------------------- A1111 corners
        ("a1111 negative only", png(parameters="Negative prompt: only bad")),
        ("a1111 settings only", png(parameters="Steps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1, Size: 512x512")),
        ("a1111 multi-line", png(parameters="line one\nline two\n\nNegative prompt: n1\nn2\nSteps: 20, Seed: 3, Model: fake-a.safetensors")),
        ("a1111 no settings line", png(parameters="words\nmore words")),
        ("a1111 garbage values", png(parameters="w\nSteps: x, CFG scale: y, Seed: z, Size: axb, Clip skip: -, Model: , VAE: none")),
        ("a1111 known names", png(parameters="w\nSteps: 20, Sampler: DPM++ 2M, Schedule type: normal, Model: dir/fake-a, VAE: other.pt")),
        ("a1111 loras", png(parameters="<lora:inkline:1.5> <LORA:Glow> <lora::1> <lora:a:b:c> <lora:inkline:2> <lora: spaced :0.1>")),
        ("a1111 cr lf", png(parameters="words\r\nNegative prompt: n\r\nSteps: 4, Seed: 9")),
        ("a1111 huge prompt", png(parameters="word, " * 400000 + "\nSteps: 20, Seed: 1")),
        ("a1111 negative seed and float steps", png(parameters="w\nSteps: 20.5, Seed: -1, CFG scale: 1e3, Size: 0x0")),
        # ----------------------------------------------------------------- PNG damage and limits
        ("png bad crc before the data", broken_crc(png(parameters=A1111), b"tEXt")),
        ("png bad crc after the data", broken_crc(a1111_after, b"tEXt")),
        ("png bad crc in IHDR", broken_crc(PLAIN, b"IHDR")),
        ("png bad crc in IDAT", broken_crc(PLAIN, b"IDAT")),
        ("png bad crc in IEND", broken_crc(PLAIN, b"IEND")),
        ("png chunk longer than the file before the data", PLAIN[:IDAT_AT] + struct.pack(">I", 10 ** 6) + b"tEXtparameters\0x"),
        ("png chunk longer than the file after the data", PLAIN[:IEND_AT] + struct.pack(">I", 10 ** 6) + b"tEXtparameters\0x"),
        ("png bad chunk name before the data", png_with(before=chunk(b"t#Xt", b"parameters\0x"))),
        ("png bad chunk name after the data", png_with(after=chunk(b"t#Xt", b"parameters\0x") + chunk(b"tEXt", b"parameters\0late"))),
        ("png unknown chunk", png_with(before=chunk(b"abCd", b"whatever"), after=chunk(b"zzZz", b""))),
        ("png cut in the signature", PLAIN[:5]), ("png signature only", PLAIN[:8]), ("png cut in IHDR", PLAIN[:20]),
        ("png head only", PLAIN[:33]), ("png cut in IDAT", PLAIN[:IDAT_AT + 40]), ("png without IEND", PLAIN[:IEND_AT]),
        ("png cut in a text after the data", a1111_after[:IEND_AT + 30]), ("png junk after IEND", png(parameters=A1111) + b"junk" * 100),
        ("png ztxt just under 1 MiB", png_with(before=ztxt(b"parameters", b"a" * (MIB - 1)))),
        ("png ztxt of 1 MiB", png_with(before=ztxt(b"parameters", b"a" * MIB))),
        ("png ztxt past 1 MiB", png_with(before=ztxt(b"parameters", b"a" * (MIB + 1)))),
        ("png itxt zipped past 1 MiB", png_with(before=itxt(b"parameters", b"a" * (MIB + 1), compressed=True))),
        ("png text of 3 MiB uncompressed", png_with(before=chunk(b"tEXt", b"parameters\0" + b"b" * (3 * MIB)))),
        ("png texts of 64 MiB in all", png_with(before=b"".join(ztxt(b"k%d" % i, b"c" * MIB) for i in range(64)))),
        ("png texts past 64 MiB in all", png_with(before=b"".join(ztxt(b"k%d" % i, b"c" * MIB) for i in range(64)) + chunk(b"tEXt", b"k\0x"))),
        # -------------------------------------------------------------- other pictures of PNG
        ("png grey", saved(IMG.convert("L"), "PNG", pnginfo=info_with(("text", "parameters", "grey\nSteps: 1")))),
        ("png rgba", saved(IMG.convert("RGBA"), "PNG")), ("png palette", saved(IMG.convert("P"), "PNG")),
        ("png 16-bit", saved(Image.fromarray(RNG.integers(0, 65536, (5, 7), dtype=np.uint16)), "PNG")),
        ("png 1x1", saved(Image.new("RGB", (1, 1), (9, 9, 9)), "PNG", pnginfo=info_with(("text", "parameters", "tiny")))),
        ("png 4000x1", saved(Image.new("L", (4000, 1), 7), "PNG")),
        # ------------------------------------------------------------------------ JPEG corners
        ("jpeg plain", jpeg_plain), ("jpeg grey", saved(IMG.convert("L"), "JPEG")),
        ("jpeg progressive exif", exif_file(unicode("p\nSteps: 2"), progressive=True)),
        ("jpeg cmyk", saved(IMG.convert("CMYK"), "JPEG")),
        ("jpeg exif without comment", saved(IMG, "JPEG", exif=exif_without_comment())),
        ("jpeg unicode empty", exif_file(b"UNICODE\0")), ("jpeg unicode bom", exif_file(b"UNICODE\0\xff\xfe" + "bom\nSteps: 3".encode("utf-16-le"))),
        ("jpeg unicode lone surrogate", exif_file(b"UNICODE\0a\0\x00\xd8b\0")), ("jpeg unicode trailing zeros", exif_file(unicode("z\0\0\0"))),
        ("jpeg ascii a1111", exif_file(b"ASCII\0\0\0" + A1111.encode())), ("jpeg undefined invalid utf-8", exif_file(b"\0" * 8 + b"\xff\xfe\xc3 ok")),
        ("jpeg short comment", exif_file(b"UNI")), ("jpeg comment of zeros", exif_file(b"\0" * 12)),
        ("jpeg comment of 60 KB", exif_file(unicode("long " * 6000 + "\nSteps: 7"))),
        ("jpeg ifd0 and exif ifd", jpeg_two_comments()),
        ("jpeg COM with words", saved(IMG, "JPEG", comment=b"parameters: not read\nSteps: 3")),
        ("jpeg damaged exif", jpeg_with_app1(b"Exif\0\0" + b"\x00" * 3 + b"junk")),
        ("jpeg exif with a wrong byte order", jpeg_with_app1(b"Exif\0\0XX*\0\x08\0\0\0")),
        ("jpeg soi only", b"\xff\xd8"), ("jpeg head only", jpeg_plain[:200]),
        # ------------------------------------------------------------------------ WebP corners
        ("webp plain", webp_plain), ("webp lossless exif", exif_file(unicode("ll\nSteps: 8"), fmt="WEBP", lossless=True)),
        ("webp xmp only", saved(IMG, "WEBP", xmp=b"<x:xmpmeta xmlns:x='adobe:ns:meta/'><parameters>xmp words</parameters></x:xmpmeta>")),
        ("webp exif and xmp", exif_file(b"ASCII\0\0\0exif words\nSteps: 4", fmt="WEBP", xmp=b"<x:xmpmeta xmlns:x='adobe:ns:meta/'/>")),
        ("webp rgba exif", exif_file(unicode("alpha"), fmt="WEBP", img=IMG.convert("RGBA"), lossless=True)),
        ("webp animated", saved(IMG, "WEBP", save_all=True, append_images=[IMG.rotate(90, expand=False)], duration=50)),
        ("webp cut", webp_plain[:len(webp_plain) // 2]), ("webp riff junk", b"RIFF\x10\0\0\0WEBPjunkjunk"),
        # -------------------------------------------------------------------- GIF, BMP, TIFF
        ("gif animated", saved(IMG.convert("P"), "GIF", save_all=True, append_images=[IMG.rotate(180).convert("P")])),
        ("gif comment", saved(IMG.convert("P"), "GIF", comment=b"parameters\nSteps: 1")),
        ("gif transparency", saved(IMG.convert("P"), "GIF", transparency=0)), ("gif cut", gif_plain[:len(gif_plain) // 2]),
        ("bmp", bmp_plain), ("bmp 32", saved(IMG.convert("RGBA"), "BMP")), ("bmp grey", saved(IMG.convert("L"), "BMP")),
        ("bmp cut", bmp_plain[:len(bmp_plain) // 2]), ("tiff", saved(IMG, "TIFF")),
        # ------------------------------------------------------------------------------- junk
        ("zeros", bytes(100)), ("text", b"Steps: 20, Seed: 1"), ("json", json.dumps({"parameters": A1111}).encode()),
        ("html", b"<!DOCTYPE html><html></html>"), ("bmp magic only", b"BM"), ("gif magic only", b"GIF89a"),
        ("random bytes", np.random.default_rng(99).integers(0, 256, 5000, dtype=np.uint8).tobytes()),
    ]


def info_with(*entries):
    info = PngImagePlugin.PngInfo()
    for how, key, value in entries:
        if how == "itxt":
            info.add_itxt(key, value)
        elif how == "itxt zip":
            info.add_itxt(key, value, zip=True)
        elif how == "ztxt":
            info.add_text(key, value, zip=True)
        else:
            info.add_text(key, value)
    return info


def exif_without_comment():
    exif = Image.Exif()
    exif[0x010E] = "an image description"
    exif.get_ifd(0x8769)[0x9003] = "2026:01:01 00:00:00"
    return exif.tobytes()


def jpeg_two_comments():
    exif = Image.Exif()
    exif[0x9286] = b"ASCII\0\0\0from ifd0"
    exif.get_ifd(0x8769)[0x9286] = b"ASCII\0\0\0from the exif ifd\nSteps: 6"
    return saved(IMG, "JPEG", exif=exif.tobytes())


class PictureRead(unittest.TestCase):
    maxDiff = None

    @property
    def works(self):
        return STATE["works"]

    def ask(self, data, name=None):
        query = "" if name is None else "?" + urllib.parse.urlencode({"name": name})
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/picture/read%s" % (STATE["port"], query), data=data, method="POST")
        request.add_header("Content-Type", "application/octet-stream")
        request.add_header("Origin", "http://127.0.0.1:%d" % STATE["port"])
        try:
            with urllib.request.urlopen(request, timeout=300) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def both(self, data, name=None):
        status, found = self.works.answer_picture_read(data, name or "")
        return (status, json.loads(json.dumps(found))), self.ask(data, name)

    def same(self, label, data, name=None):
        engine, server = self.both(data, name)
        if engine != server and isinstance(engine[1], dict) and isinstance(server[1], dict):
            apart = dict((k, (engine[1].get(k), server[1].get(k))) for k in set(engine[1]) | set(server[1]) if engine[1].get(k) != server[1].get(k))
            self.fail("%s: engine %d, server %d, apart: %s" % (label, engine[0], server[0], json.dumps(apart, ensure_ascii=False)[:1500]))
        self.assertEqual(server, engine, label)
        return engine

    def test_every_file(self):
        """Each file to both, under a name of its own: the same answer."""
        seen = {"format": set(), "container": set(), "status": set()}
        for label, data in cases():
            with self.subTest(label):
                status, found = self.same(label, data, "file-" + label)
                seen["status"].add(status)
                if status == 200:
                    seen["format"].add(found["format"])
                    seen["container"].add(found["container"])
        for label, data, _ in foreign_files.files():  # [GEN-196] and what other programs write
            with self.subTest(label):
                self.same(label, data, "file-" + label)
        # The cases reach every kind of answer.
        self.assertEqual(seen["format"], {"none", "a1111", "comfyui", "nyxdiffusion"})
        self.assertEqual(seen["container"], {"png", "jpeg", "webp", "mpo", "gif", "bmp", "tiff"})
        self.assertEqual(seen["status"], {200, 400})

    def test_some_answers_as_they_should_be(self):
        """Not only the same on both: a few answers checked for what they must say, so a fault
        shared by the two does not pass unseen."""
        status, found = self.same("a1111", png(parameters=A1111), "a.png")
        self.assertEqual((status, found["format"], found["words"].split(",")[0]), (200, "a1111", "a girl <lora:InkStyleV2:0.7> <lora:glow> <lora:missing:x>"))
        self.assertEqual([(lora["name"], lora["here"]) for lora in found["loras"]], [("InkStyleV2", True), ("glow", True), ("missing", False)])
        self.assertEqual(found["take"]["seed"], 42)
        self.assertEqual(found["take"]["sampler"], "Euler a")
        status, found = self.same("last wins", png_with(before=chunk(b"tEXt", b"parameters\0first") + chunk(b"tEXt", b"parameters\0second")))
        self.assertEqual(found["words"], "second")
        status, found = self.same("after wins", png_with(before=chunk(b"tEXt", b"parameters\0before"), after=chunk(b"tEXt", b"parameters\0after")))
        self.assertEqual(found["words"], "after")
        status, found = self.same("unicode be", exif_file(unicode("fox\nSteps: 4", "be")))
        self.assertEqual((found["exif"], found["words"], found["settings"]), ("UNICODE big-endian", "fox", {"steps": 4}))
        # The byte order is told by a zero first byte: Cyrillic in big-endian starts with 0x04,
        # so both read it as little-endian (garbled, the same on both).
        status, found = self.same("cyrillic be", exif_file(unicode("лиса\nSteps: 4", "be")))
        self.assertEqual(found["exif"], "UNICODE little-endian")
        status, found = self.same("graph one", png(prompt=json.dumps(GRAPHS["one"])))
        self.assertEqual(found["comfy"]["read_from"], "7 · KSampler")
        self.assertEqual(self.same("past 1 MiB", png_with(before=ztxt(b"parameters", b"a" * (MIB + 1)))), (400, {"error": "That file is not a picture."}))
        self.assertEqual(self.same("huge prompt", png(parameters="w" * 50000))[1]["take"]["prompt"], "w" * 20000)

    def test_two_loras_of_one_file_name(self):
        """[MODEL-107] A graph names the file with its folder: the second one was read as the first."""
        for said, name, here in (("a\\twin.safetensors", "twin", True), ("b\\twin.safetensors", "b/twin", True), ("c/twin.safetensors", "c/twin", False),
                                 ("old/Glow.safetensors", "Glow", True)):
            lora = {"class_type": "LoraLoader", "inputs": {"lora_name": said, "strength_model": 0.8, "model": ["1", 0]}}
            graph = dict(GRAPHS["one"], **{"2": lora})
            found = self.same(said, png(prompt=json.dumps(graph)))[1]
            self.assertIn((name, here), [(one["name"], one["here"]) for one in found["loras"]], said)
            self.assertFalse(any("file" in one for one in found["loras"]))
        found = self.same("tag", png(parameters="a fox <lora:b/twin:0.7> <lora:c/twin:0.7>\nSteps: 4"))[1]
        self.assertEqual([(one["name"], one["here"]) for one in found["loras"]], [("b/twin", True), ("c/twin", False)])

    def test_names(self):
        """The name from the query: none, empty, Unicode, cut at 200 characters, odd characters."""
        data = png(parameters="w\nSteps: 1")
        for name in (None, "", "лиса.png", "x" * 300, "狐" * 250, "a/b\\c?d&e=f#g", " spaced  "):
            with self.subTest(name=name):
                engine, server = self.both(data, name)
                self.assertEqual(server, engine)
                self.assertEqual(server[1]["name"], (name or "")[:200])

    def test_size_limit(self):
        """64 MiB is read (a PNG with zeros after its end); one byte more is refused as too
        large before anything is read."""
        data = png(parameters="w\nSteps: 1")
        at_limit = data + bytes(MAX_READ - len(data))
        self.assertEqual(len(at_limit), MAX_READ)
        status, found = self.same("at the limit", at_limit, "big")
        self.assertEqual((status, found["format"]), (200, "a1111"))
        del at_limit
        self.assertEqual(self.same("past the limit", data + bytes(MAX_READ + 1 - len(data)), "big"), (400, {"error": "That file is too large."}))

    def test_empty_body(self):
        self.assertEqual(self.same("empty", b"", "x"), (400, {"error": "no image"}))
        self.assertEqual(self.same("empty, no name", b""), (400, {"error": "no image"}))

    # ------------------------------------------------- known differences (the troubles log)

    def test_graph_with_nan(self):
        """[LIB-013] NaN and Infinity, which ComfyUI itself writes ("is_changed": [NaN]), are read as null on
        both sides: the rest of the graph is read, a CFG of NaN is not known."""
        graph = json.dumps(GRAPHS["one"]).replace('"cfg": 7.5', '"is_changed": [NaN, -Infinity], "cfg": NaN')
        status, found = self.same("nan", png(prompt=graph))
        self.assertEqual((status, found["format"], found["raw"], found["comfy"]["read_from"]), (200, "comfyui", graph, "7 \u00b7 KSampler"))
        self.assertNotIn("cfg", found["settings"])
        self.assertIn("steps", found["settings"])

    def test_own_chunk_with_infinity(self):
        """[LIB-013] The same for NyxDiffusion's own chunk."""
        mine = '{"v": 1, "words": "own", "negative": "", "cards": [], "regions": null, "x": Infinity}'
        self.assertEqual(self.same("own", png(parameters="w\nSteps: 2", nyxdiffusion=mine))[1]["own_words"], "own")

    def test_the_largest_seeds(self):
        """[GEN-093] A seed is read digit for digit up to 2^64 - 1; a longer number is no seed."""
        for seed in (2 ** 53 + 1, 2 ** 63 - 1, 2 ** 63, 2 ** 64 - 1):
            for said in (str(seed), "+%d" % seed, "0%d" % seed):
                self.assertEqual(self.same(said, png(parameters="w\nSteps: 2, Seed: " + said))[1]["take"]["seed"], seed)
        for said in (str(2 ** 64), str(2 ** 70), "9" * 400):
            self.assertNotIn("seed", self.same(said, png(parameters="w\nSteps: 2, Seed: " + said))[1]["settings"])
        self.assertEqual(self.same("-1", png(parameters="w\nSteps: 2, Seed: -1"))[1]["take"]["seed"], -1)

    def test_nan_cfg(self):
        """Troubles log: a NaN CFG is left out by the server, so the cleaner's default applies;
        the engine kept NaN in what it found."""
        engine, server = self.both(png(parameters="w\nSteps: 2, CFG scale: nan, Seed: 3"))
        self.assertEqual((engine[0], server[0]), (200, 200))
        self.assertNotIn("cfg", server[1]["settings"])
        self.assertEqual(server[1]["settings"]["seed"], 3)
        self.assertEqual(server[1]["take"].get("seed"), engine[1]["take"].get("seed"))

    # --------------------------------------------------------- found here, not in the log

    def test_deep_json_within_serdes_limit(self):
        """JSON nested 100 levels in a graph's input and in the own chunk: read the same."""
        graph = dict(GRAPHS["one"], **{"9": {"class_type": "X", "inputs": {"deep": json.loads("[" * 100 + "]" * 100)}}})
        self.same("deep graph", png(prompt=json.dumps(graph)))
        self.same("deep own", png(parameters="a", nyxdiffusion='{"v": 1, "words": "w", "x": %s}' % ("[" * 100 + "]" * 100)))

    def test_deep_json_past_serdes_limit(self):
        """A known difference (troubles log, "JSON nested past 128 levels"): serde_json stops at
        128 levels of nesting, Python's json reads about 1000. A graph with one input nested 127
        levels deep (130 in all) is read by the engine; the server says its graph could not be
        read, and still answers. 100 levels are read alike."""
        shallow = dict(GRAPHS["one"], **{"9": {"class_type": "X", "inputs": {"deep": json.loads("[" * 100 + "]" * 100)}}})
        self.same("graph 100 deep", png(prompt=json.dumps(shallow)))
        graph = dict(GRAPHS["one"], **{"9": {"class_type": "X", "inputs": {"deep": json.loads("[" * 127 + "]" * 127)}}})
        engine, server = self.both(png(prompt=json.dumps(graph)))
        self.assertEqual((engine[0], server[0]), (200, 200))
        self.assertNotEqual(server, engine)

    def test_jpeg_cut_short(self):
        """A JPEG cut inside its scan data, or only without its end marker, is "not a picture"
        to both: Pillow says "image file is truncated", the server walks the file's markers to
        its end marker (pictures::jpeg_whole) before libjpeg would make one up."""
        jpeg = exif_file(unicode("cut\nSteps: 3"))
        for cut in (len(jpeg) // 2, len(jpeg) - 10, len(jpeg) - 2, len(jpeg) - 1):
            self.same("jpeg cut at %d of %d" % (cut, len(jpeg)), jpeg[:cut])
        # Junk after the end marker is still a picture to both.
        self.same("jpeg with a tail", jpeg + b"tail" * 10)
        # Restart markers in the scan (0xFFD0..D7) are not its end; a file of markers with an
        # end and no scan is not a picture.
        out = io.BytesIO()
        Image.effect_noise((64, 48), 60).convert("RGB").save(out, "JPEG", quality=80, restart_marker_blocks=1)
        restarted = out.getvalue()
        self.assertIn(b"\xff\xd3", restarted[restarted.index(b"\xff\xda"):])
        self.assertEqual(self.same("jpeg with restart markers", restarted)[0], 200)
        self.same("jpeg cut inside its restarts", restarted[:len(restarted) * 2 // 3])
        self.same("jpeg with no scan", restarted[:restarted.index(b"\xff\xda")] + b"\xff\xd9")

if __name__ == "__main__":
    unittest.main()
