"""The app's server makes drafts on Civitai as the engine did (app/server/src/posts.rs):
POST /civitai/post/preview and POST /civitai/post answer as the Works methods of the same
names. Both read one library and talk to one stand-in of Civitai's MCP server; what each
answers, every request each sends (headers and the JSON-RPC message) and the pictures each
uploads (size, pixels, the words in them, which chunks the PNG has) are held to be the same.

The PNG bytes are not: Pillow's deflate is not the server's. So each side's token is its own
(the page sends a token back to the server that gave it), and sizes are compared only as
"what was uploaded is what the preview said".
"""
import base64
import hashlib
import http.server
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image, PngImagePlugin  # noqa: E402

from test_library_rust import BINARY, REPO, free_port, setUpModule  # noqa: E402,F401
from test_civitai_read_rust import mirror  # noqa: E402
from nyxdiffusion import civitai, civitai_post, web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402

KEY = "abcdefgh12345678"
REACH = "Civitai's MCP server cannot be reached: "


# ------------------------------------------------------------------ PNGs made by hand

def chunk(kind, data, crc=None):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF if crc is None else crc)


def chunks_of(data):
    """[(kind, body)] of a PNG."""
    found, at = [], 8
    while at + 8 <= len(data):
        length = struct.unpack(">I", data[at:at + 4])[0]
        found.append((data[at + 4:at + 8], data[at + 8:at + 8 + length]))
        at += 12 + length
    return found


def png(chunks):
    return b"\x89PNG\r\n\x1a\n" + b"".join(chunk(kind, data) if not isinstance(data, tuple) else chunk(kind, *data) for kind, data in chunks)


def ihdr(width, height, bits, colour, interlace=0):
    return (b"IHDR", struct.pack(">IIBBBBB", width, height, bits, colour, 0, 0, interlace))


def pillow_png(image, *extra_before, after=()):
    """Pillow's PNG of an image, with chunks put in before its data and after it."""
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    found = chunks_of(buffer.getvalue())
    head = [one for one in found if one[0] not in (b"IDAT", b"IEND")]
    data = [one for one in found if one[0] == b"IDAT"]
    return png(head + list(extra_before) + data + list(after) + [(b"IEND", b"")])


def rows_png(width, height, bits, colour, rows, *extra, interlace=False):
    """A PNG from raw rows (bytes each, no filter byte); Adam7 when interlace."""
    if not interlace:
        raw = b"".join(b"\0" + row for row in rows)
    else:
        per_pixel = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[colour] * bits   # in bits

        def pixel(row, x):   # the bits of pixel x, as a string of 0 and 1
            return "".join(format(byte, "08b") for byte in row)[x * per_pixel:(x + 1) * per_pixel]
        raw = b""
        for x0, y0, dx, dy in ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)):
            for y in range(y0, height, dy):
                bits_of_row = "".join(pixel(rows[y], x) for x in range(x0, width, dx))
                if bits_of_row:
                    bits_of_row += "0" * (-len(bits_of_row) % 8)
                    raw += b"\0" + bytes(int(bits_of_row[at:at + 8], 2) for at in range(0, len(bits_of_row), 8))
    return png([ihdr(width, height, bits, colour, 1 if interlace else 0)] + list(extra) + [(b"IDAT", zlib.compress(raw)), (b"IEND", b"")])


def text(key, value):
    return (b"tEXt", key + b"\0" + value)


def ztext(key, value, method=0, raw=None):
    return (b"zTXt", key + b"\0" + bytes([method]) + (zlib.compress(value) if raw is None else raw))


def itext(key, value, compressed=False, language=b"", translated=b""):
    return (b"iTXt", key + b"\0" + bytes([1 if compressed else 0, 0]) + language + b"\0" + translated + b"\0"
            + (zlib.compress(value) if compressed else value))


def described(data):
    """What an uploaded picture is: its size, mode, pixels, words and chunks."""
    image = Image.open(io.BytesIO(data))
    image.load()
    kinds = []
    for kind, _ in chunks_of(data):
        if not (kinds and kinds[-1] == kind == b"IDAT"):
            kinds.append(kind)
    return {"size": image.size, "mode": image.mode, "pixels": hashlib.sha256(image.tobytes()).hexdigest(),
            "words": image.info.get("parameters"), "chunks": [kind.decode("ascii") for kind in kinds]}


# ------------------------------------------------------------------ the stand-in MCP server

def sse(number, result=None, **more):
    made = {"jsonrpc": "2.0", "id": number}
    made.update({"result": result} if not more else more)
    return (200, {"Content-Type": "text/event-stream"}, ("event: message\ndata: %s\n\n" % json.dumps(made)).encode("utf-8"))


class Mcp(http.server.BaseHTTPRequestHandler):
    """Civitai's MCP server as far as NyxDiffusion uses it. script(message) answers a message
    its own way: (status, headers, bytes), "written" when it answered itself, or None for the
    usual answer."""
    seen = []
    sizes = []     # the bytes of each upload
    script = None
    uploads = 0

    def log_message(self, *_args):
        pass

    def do_POST(self):  # noqa: N802
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        message = json.loads(body.decode("utf-8"))
        shown = json.loads(json.dumps(message))
        if (shown.get("params") or {}).get("name") == "upload_image":
            data = base64.b64decode(message["params"]["arguments"]["data"])
            Mcp.sizes.append(len(data))
            shown["params"]["arguments"]["data"] = described(data)
        Mcp.seen.append({"path": self.path, "auth": self.headers.get("Authorization"), "session": self.headers.get("Mcp-Session-Id"),
                         "accept": self.headers.get("Accept"), "type": self.headers.get("Content-Type"),
                         "agent": self.headers.get("User-Agent"), "message": shown})
        answer = Mcp.script(message, self) if Mcp.script else None
        if answer == "written":
            return
        status, headers, data = answer or self.usual(message)
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    @staticmethod
    def usual(message):
        if "id" not in message:
            return 202, {}, b""
        if message["method"] == "initialize":
            return 200, {"Content-Type": "application/json", "Mcp-Session-Id": "s-1"}, json.dumps(
                {"jsonrpc": "2.0", "id": message["id"], "result": {"protocolVersion": civitai_post.PROTOCOL}}).encode("utf-8")
        name, arguments = message["params"]["name"], message["params"]["arguments"]
        if name == "upload_image":
            Mcp.uploads += 1
            return sse(message["id"], {"content": [{"type": "text", "text": "u-%d\nUploaded image." % Mcp.uploads}],
                                       "structuredContent": {"uuid": "u-%d" % Mcp.uploads}})
        return sse(message["id"], {"content": [{"type": "text", "text": "Post created (draft)."}],
                                   "structuredContent": {"ok": True, "id": 555, "published": arguments.get("publish")}})


def tool_answer(make):
    """A script answering every tool call with make(message), the rest as usual."""
    return lambda message, _handler: make(message) if message.get("method") == "tools/call" else None


# ------------------------------------------------------------------ the rig

class PostRig(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stand = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Mcp)
        threading.Thread(target=cls.stand.serve_forever, daemon=True).start()
        cls.url = "http://127.0.0.1:%d/mcp" % cls.stand.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.stand.shutdown()
        cls.stand.server_close()

    def setUp(self):
        Mcp.seen[:], Mcp.sizes[:], Mcp.script, Mcp.uploads = [], [], None, 0
        self.old_key = os.environ.pop(civitai.KEY_ENV, None)
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-post-")
        self.works = web.Works(FakeHost(), self.folder)
        # The server keeps its own closed by the system (vault.rs), which the engine does not read: one each.
        self.server_key = self.works.civitai_key
        self.works.civitai_key = civitai.Key(os.path.join(self.folder, "engine-key.json"))
        self.key(KEY)
        self.works.civitai_mcp = lambda: civitai_post.Mcp(self.works.civitai_key.get, url=self.url)
        self.ids = []
        for colour in ((200, 40, 40), (40, 40, 200), (30, 160, 60)):
            picture = self.works.library.add(Image.new("RGB", (8, 6), colour), {"prompt": "a red kite, sky", "seed": 3}, "sheet")
            self.ids.append(picture["id"])
        self.port = free_port()
        env = dict(os.environ, NYXD_WORKER_KEY="worker", NYXD_CIVITAI_MCP=self.address())
        env.pop(civitai.KEY_ENV, None)
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.folder, "--code", REPO],
                                        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=1).close()
                return
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def address(self):
        return self.url

    def tearDown(self):
        self.process.kill()
        self.process.wait()
        self.works.library.close()
        if self.old_key is not None:
            os.environ[civitai.KEY_ENV] = self.old_key
        shutil.rmtree(self.folder, ignore_errors=True)

    def key(self, key):
        self.works.civitai_key.set(key)
        self.server_key.set(key)   # as an older version kept it: the server reads that too

    def picture(self, data):
        """A picture of the library whose file holds these bytes."""
        made = self.works.library.add(Image.new("RGB", (4, 4), (9, 9, 9)), {"prompt": "x"}, "sheet")
        with open(self.works.library.path(made["id"]), "wb") as handle:
            handle.write(data)
        return made["id"]

    def ask(self, path, body):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=json.dumps(body).encode("utf-8"),
                                         method="POST", headers={"Origin": "http://127.0.0.1:%d" % self.port})
        try:
            with urllib.request.urlopen(request, timeout=120) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8") or "{}")

    def side(self, server, body, sending):
        Mcp.seen[:], Mcp.sizes[:], Mcp.uploads = [], [], 0
        if server:
            status, answer = self.ask("/civitai/post" if sending else "/civitai/post/preview", body)
        else:
            method = self.works.answer_civitai_post if sending else self.works.answer_civitai_post_preview
            status, answer = method(json.loads(json.dumps(body)))
        return status, answer, list(Mcp.seen), list(Mcp.sizes)

    def same_error(self, engine, server, label):
        if engine[0] == 502 and engine[1]["error"].startswith(REACH):
            # The reason is the operating system's or the library's own words.
            self.assertEqual(server[0], 502, label)
            self.assertTrue(server[1]["error"].startswith(REACH), (label, server))
        else:
            self.assertEqual(server[:2], engine[:2], label)

    def preview(self, body):
        """Both previews: the same, but for the token and the bytes. (engine, server) answers."""
        engine, server = self.side(False, body, False), self.side(True, body, False)
        label = repr(body)[:200]
        self.assertEqual((engine[2], server[2]), ([], []), label)   # a preview sends nothing
        if engine[0] != 200:
            self.same_error(engine, server, label)
            return engine[1], server[1]
        self.assertEqual(server[0], 200, (label, server[1]))

        def plain(shown):
            shown = dict(shown)
            self.assertRegex(shown.pop("token"), "^[0-9a-f]{64}$")
            shown["pictures"] = [dict(one, bytes=None) for one in shown["pictures"]]
            return shown
        self.assertEqual(json.dumps(plain(server[1])), json.dumps(plain(engine[1])), label)
        return engine[1], server[1]

    def post(self, body, token=True):
        """Both sendings, each with its own preview's token (or the token in body): the same
        answer and the same requests. The engine's (status, answer, requests)."""
        tokens = [None, None]
        if token:
            plain = dict(body)
            engine_shown, server_shown = self.preview(plain)
            tokens = [engine_shown.get("token"), server_shown.get("token")]
        engine = self.side(False, dict(body, token=tokens[0]) if token else body, True)
        server = self.side(True, dict(body, token=tokens[1]) if token else body, True)
        label = repr(body)[:200]
        self.same_error(engine, server, label)
        self.assertEqual(server[2], engine[2], label)
        if token and engine[0] == 200:
            # What each uploaded is what its own preview said.
            self.assertEqual(engine[3], [one["bytes"] for one in engine_shown["pictures"]], label)
            self.assertEqual(server[3], [one["bytes"] for one in server_shown["pictures"]], label)
        return engine


# ------------------------------------------------------------------ the cases

class ElsewhereTest(PostRig):
    def address(self):
        return "http://%s/mcp" % mirror(self, Mcp)

    def test_nothing_is_posted_to_another_address(self):
        """[MODEL-034] Neither the key nor the pictures."""
        body = {"ids": self.ids[:1], "title": "Kites"}
        token = self.ask("/civitai/post/preview", body)[1]["token"]
        self.assertEqual(self.ask("/civitai/post", dict(body, token=token)), (502, {"error": "Posting to Civitai works only with Civitai's own address."}))
        self.assertEqual(Mcp.seen, [])


class PreviewTest(PostRig):
    def test_what_a_request_becomes(self):
        long = "x" * 70
        for body in ({"ids": self.ids + [self.ids[0]], "title": "  Kites  ", "tags": ["kite", "Kite", "sky"], "junk": 1},
                     {"ids": self.ids, "words": True}, {"ids": self.ids, "words": 1}, {"ids": self.ids, "words": "true"},
                     {"ids": self.ids, "title": "T" * 250, "detail": "d " * 3000, "tags": ["t%d" % n for n in range(14)] + ["y" * 80]},
                     {"ids": self.ids[:1], "title": "Воздушные змеи", "detail": "  ", "tags": ["  ", "ΑΣ", "ας", 5, None]},
                     {"ids": self.ids[:1], "title": 5, "detail": ["x"], "tags": "kite"},
                     {"ids": [self.ids[0], 5, None, "", self.ids[1]]},
                     {"ids": [], "title": "x"}, {}, {"ids": "abc"}, {"ids": ["gone"]}, {"ids": [self.ids[0], "gone"]},
                     {"ids": ["x%d" % n for n in range(21)]}, {"ids": [long, long]}, {"ids": self.ids * 7},
                     [self.ids], "text", None, 5):
            self.preview(body)

    def test_the_token_is_of_the_whole_draft(self):
        base = {"ids": self.ids[:2], "title": "Kites", "detail": "Two.", "tags": ["kite", "sky"]}
        tokens = set()
        for change in ({}, {"words": True}, {"title": "Kites!"}, {"detail": "Two!"}, {"tags": ["sky", "kite"]}, {"tags": ["kite"]},
                       {"ids": self.ids[1::-1]}, {"ids": self.ids[:1]}, {"title": "", "detail": "Kites"},
                       {"tags": ["kit", "esky"]}, {"tags": ["kite\nsky"]}, {"title": "Kites", "detail": "", "tags": ["Two."]},
                       {"title": "Kites\u0000Two.", "detail": ""}, {"detail": "Two.\u0000kite\nsky", "tags": []}):
            engine, server = self.preview(dict(base, **change))
            tokens.add(server["token"])
        self.assertEqual(len(tokens), 14)                                  # each draft its own token
        # Pictures with no words in them: asking for the words is still another draft.
        bare = [self.picture(pillow_png(Image.new("RGB", (3, 3), (5, 6, 7))))]
        self.assertNotEqual(self.preview({"ids": bare})[1]["token"], self.preview({"ids": bare, "words": True})[1]["token"])
        # Not part of the draft: what is left out, and a tag given twice.
        self.assertEqual(self.preview(dict(base))[1]["token"], self.preview(dict(base, junk=1, tags=["kite", "sky", "Kite"]))[1]["token"])

    def test_pictures_of_every_kind(self):
        rgb = Image.new("RGB", (5, 3))
        rgb.putdata([(n * 17 % 256, n * 41 % 256, n * 73 % 256) for n in range(15)])
        rgba = rgb.convert("RGBA")
        rgba.putalpha(Image.new("L", (5, 3), 7))
        palette = rgb.convert("P", palette=Image.ADAPTIVE, colors=5)
        sixteen = Image.new("I;16", (4, 2))
        sixteen.putdata([0, 100, 255, 256, 1000, 65535, 3, 254])
        grey_rows = [bytes(range(n, n + 6)) for n in (0, 100, 249)]
        pictures = {
            "rgb": pillow_png(rgb), "rgba": pillow_png(rgba), "grey": pillow_png(rgb.convert("L")),
            "grey-alpha": pillow_png(rgb.convert("LA")), "one-bit": pillow_png(rgb.convert("1")), "palette": pillow_png(palette),
            "palette-transparent": pillow_png(palette, (b"tRNS", b"\x00\x80")),
            "grey-16": pillow_png(sixteen),
            "grey-2": rows_png(8, 2, 2, 0, [b"\x1b\xe4", b"\xff\x00"]),
            "grey-4": rows_png(4, 2, 4, 0, [b"\x01\x2f", b"\xf0\xa5"]),
            "palette-short": rows_png(4, 1, 8, 3, [b"\x00\x01\x02\x05"], (b"PLTE", b"\x10\x20\x30\x40\x50\x60")),
            "rgb-16": rows_png(2, 2, 16, 2, [b"\x12\x34\x56\x78\x9a\xbc\xff\xff\x00\x01\x80\x00", b"\x00" * 12]),
            "rgba-16": rows_png(1, 1, 16, 6, [b"\xaa\x00\xbb\x00\xcc\x00\x00\x00"]),
            "grey-alpha-16": rows_png(2, 1, 16, 4, [b"\x7f\xff\x00\x00\x01\x00\xff\xff"]),
            "grey-8-rows": rows_png(6, 3, 8, 0, grey_rows),
            "interlaced": rows_png(10, 9, 8, 2, [bytes((x * 25 + y * 7) % 256 for x in range(30)) for y in range(9)], interlace=True),
            "interlaced-grey-1": rows_png(9, 3, 1, 0, [b"\xa5\x80", b"\x5a\x00", b"\xff\x80"], interlace=True),
            "grey-transparent": rows_png(6, 3, 8, 0, grey_rows, (b"tRNS", b"\x00\x64")),
        }
        ids = {name: self.picture(data) for name, data in pictures.items()}
        for name, picture in ids.items():
            with self.subTest(name):
                self.preview({"ids": [picture], "words": True})
        readable = [picture for picture in ids.values() if self.works.answer_civitai_post_preview({"ids": [picture]})[0] == 200]
        self.assertEqual([name for name, picture in ids.items() if picture not in readable], [])   # every kind is read
        # Pillow carries a grey or RGB picture's transparent colour (tRNS) into what it sends; the
        # server sends opaque pixels only, as both do for an alpha channel. The same pixels.
        odd = ids.pop("grey-transparent")
        readable.remove(odd)
        uploads = []
        for server in (False, True):
            shown = self.side(server, {"ids": [odd]}, False)[1]
            sent = self.side(server, {"ids": [odd], "token": shown["token"]}, True)
            self.assertEqual(sent[0], 200, sent[1])
            uploads.append(sent[2][2]["message"]["params"]["arguments"]["data"])
        self.assertEqual((uploads[0]["chunks"], uploads[1]["chunks"]), (["IHDR", "tRNS", "IDAT", "IEND"], ["IHDR", "IDAT", "IEND"]))
        self.assertEqual(uploads[0]["pixels"], uploads[1]["pixels"])
        made = self.post({"ids": readable, "words": True, "title": "kinds"})
        self.assertEqual((made[0], len(made[2])), (200, 3 + len(readable)))

    def test_the_words_in_every_kind_of_text(self):
        image = Image.new("RGB", (3, 2), (10, 20, 30))
        cyrillic = "кот на крыше, ночь".encode("utf-8")
        big = b"a" * (1024 * 1024 + 1)
        cases = {
            "none": pillow_png(image),
            "text": pillow_png(image, text(b"parameters", b"a kite, sky\nSteps: 20")),
            "latin-1": pillow_png(image, text(b"parameters", b"caf\xe9 \xff")),
            "compressed": pillow_png(image, ztext(b"parameters", b"a compressed kite")),
            "international": pillow_png(image, itext(b"parameters", cyrillic)),
            "international-compressed": pillow_png(image, itext(b"parameters", cyrillic, compressed=True, language=b"ru", translated="п".encode("utf-8"))),
            "after-the-data": pillow_png(image, after=[text(b"parameters", b"written after")]),
            "last-wins": pillow_png(image, text(b"parameters", b"first"), itext(b"parameters", b"second"), after=[ztext(b"parameters", b"third")]),
            "other-keys": pillow_png(image, text(b"Parameters", b"no"), text(b"prompt", b"no"), text(b"parameters", b"yes")),
            "no-nul": pillow_png(image, (b"tEXt", b"parameters")),
            "no-nul-after-words": pillow_png(image, text(b"parameters", b"wiped"), (b"tEXt", b"parameters")),
            "empty-key": pillow_png(image, text(b"", b"x"), text(b"parameters", b"")),
            "unknown-method": pillow_png(image, ztext(b"parameters", b"x", method=1)),
            "broken-stream": pillow_png(image, text(b"parameters", b"kept"), ztext(b"parameters", b"", raw=b"\x78\x9c\xff\xff\xff")),
            "cut-stream": pillow_png(image, ztext(b"parameters", b"", raw=zlib.compress(b"the whole of it " * 20)[:-9])),
            "empty-stream": pillow_png(image, (b"zTXt", b"parameters\0\0")),
            "trailing-garbage": pillow_png(image, ztext(b"parameters", b"", raw=zlib.compress(b"tidy") + b"junk")),
            "too-large": pillow_png(image, ztext(b"parameters", big)),
            "too-large-international": pillow_png(image, itext(b"parameters", big, compressed=True)),
            "exactly-the-most": pillow_png(image, ztext(b"parameters", b"b" * (1024 * 1024))),
            "bad-utf-8": pillow_png(image, text(b"parameters", b"kept"), itext(b"parameters", b"\xff\xfe")),
            "bad-language": pillow_png(image, text(b"parameters", b"kept"), itext(b"parameters", b"x", language=b"\xff")),
            "international-odd-method": pillow_png(image, text(b"parameters", b"kept"), (b"iTXt", b"parameters\0\x01\x05\0\0x")),
            "international-short": pillow_png(image, text(b"parameters", b"kept"), (b"iTXt", b"parameters\0\x00"), (b"iTXt", b"parameters\0\0\0x")),
            "international-no-nul": pillow_png(image, text(b"parameters", b"kept"), (b"iTXt", b"parameters")),
            "bad-checksum-before": pillow_png(image, (b"tEXt", (b"parameters\0x", 1))),
            "bad-checksum-after": pillow_png(image, after=[(b"tEXt", (b"parameters\0after", 1))]),
            "unknown-chunk": pillow_png(image, (b"xyZw", b"stuff"), text(b"parameters", b"seen")),
            "bad-name-after": pillow_png(image, after=[(b"t!Xt", b"zz"), text(b"parameters", b"never read")]),
            "international-broken-stream": pillow_png(image, text(b"parameters", b"kept"), (b"iTXt", b"parameters\0\x01\x00\0\0\x78\x9c\xff\xff")),
            "international-cut-stream": pillow_png(image, (b"iTXt", b"parameters\0\x01\x00\0\0" + zlib.compress(b"cut short here " * 9)[:-7])),
            # 64 MB of text in all is more than Pillow takes; each chunk alone is under its 1 MB.
            "too-much-text": pillow_png(image, *[ztext(b"note", b"c" * (1024 * 1024)) for _ in range(64)] + [text(b"parameters", b"x")]),
            "just-enough-text": pillow_png(image, *[ztext(b"note", b"c" * (1024 * 1024)) for _ in range(63)] + [text(b"parameters", b"y" * 1000)]),
        }
        cut_after = pillow_png(image, text(b"parameters", b"before"))[:-12] + struct.pack(">I", 50) + b"tEXtparameters\0short"
        cases["cut-after-the-data"] = cut_after
        cases["head-cut-after"] = pillow_png(image, text(b"parameters", b"before"))[:-12] + b"\0\0"
        cases["no-end"] = pillow_png(image, text(b"parameters", b"no end"))[:-12]
        ids = {name: self.picture(data) for name, data in cases.items()}
        for name, picture in ids.items():
            for words in (True, False):
                with self.subTest(name, words=words):
                    self.preview({"ids": [picture], "words": words})
        readable = [picture for name, picture in ids.items() if self.works.answer_civitai_post_preview({"ids": [picture]})[0] == 200]
        self.assertGreater(len(readable), 15)
        for some in (readable[:20], readable[20:]):
            made = self.post({"ids": some, "words": True})
            self.assertEqual((made[0], len(made[2])), (200, 3 + len(some)))

    def test_pictures_that_cannot_be_read(self):
        image = Image.new("RGB", (3, 2), (10, 20, 30))
        whole = pillow_png(image)
        for data in (b"", b"not a picture", whole[:8], whole[:30], whole[:-20], b"\x89PNG\r\n\x1a\n" + chunk(b"IEND", b""),
                     whole.replace(b"IHDR", b"IH!R"), png([ihdr(0, 0, 8, 2), (b"IDAT", zlib.compress(b"")), (b"IEND", b"")]),
                     png([ihdr(2, 2, 8, 2), (b"IDAT", b"\x78\x9cnot deflate"), (b"IEND", b"")])):
            with self.subTest(data[:40]):
                self.preview({"ids": [self.ids[0], self.picture(data)]})
        # A file gone from under the library: the engine still holds its record from when it
        # opened, the server reads the records as the engine reads them when it starts, so it
        # knows the picture is gone.
        gone = self.picture(whole)
        os.remove(self.works.library.path(gone))
        self.assertEqual(self.works.answer_civitai_post_preview({"ids": [gone]}), (400, {"error": "A chosen picture cannot be read."}))
        self.assertEqual(self.ask("/civitai/post/preview", {"ids": [gone]}), (400, {"error": "A chosen picture is no longer in the library."}))

    def test_a_picture_of_too_many_pixels(self):
        # Over twice Pillow's MAX_IMAGE_PIXELS it does not open a picture (a decompression bomb),
        # even one whose data is all there.
        side = 13400
        rows = zlib.compress(b"".join(b"\0" + b"\0" * ((side + 7) // 8) for _ in range(side)), 9)
        bomb = png([ihdr(side, side, 1, 0), (b"IDAT", rows), (b"IEND", b"")])
        engine, server = self.preview({"ids": [self.picture(bomb)]})
        self.assertEqual(engine, {"error": "A chosen picture cannot be read."})

    def test_a_picture_over_the_most_bytes(self):
        noise = Image.frombytes("RGB", (1900, 1900), os.urandom(1900 * 1900 * 3))
        big = self.picture(pillow_png(noise))
        engine, server = self.preview({"ids": [self.ids[0], big]})
        self.assertEqual(engine, {"error": "A picture is over the 10 MB Civitai takes (1900 x 1900)."})
        small = Image.frombytes("RGB", (1700, 1700), os.urandom(1700 * 1700 * 3))
        engine, server = self.preview({"ids": [self.picture(pillow_png(small))]})
        self.assertEqual(len(server["pictures"]), 1)                       # under it both ways


class SendTest(PostRig):
    def test_only_the_draft_shown_is_sent_and_always_as_a_draft(self):
        request = {"ids": self.ids[:2], "title": "Kites", "detail": "Two kites.", "tags": ["kite"]}
        for body in (request, dict(request, token=""), dict(request, token="0" * 64), dict(request, token=5), dict(request, token=None)):
            self.assertEqual(self.post(body, token=False)[:3], (400, {"error": "The draft is not the one shown: look at it again before sending."}, []))
        engine = self.post(dict(request, publish=True))
        self.assertEqual(engine[:2], (200, {"id": 555, "url": "https://civitai.com/posts/555", "pictures": 2, "published": False}))
        self.assertEqual([one["message"].get("method") for one in engine[2]], ["initialize", "notifications/initialized", "tools/call", "tools/call", "tools/call"])
        self.assertEqual([one["session"] for one in engine[2]], [None, "s-1", "s-1", "s-1", "s-1"])
        self.assertEqual(engine[2][-1]["message"]["params"]["arguments"]["publish"], False)
        self.post(dict(request, words=True))
        self.post({"ids": self.ids[:1]})                                   # no title, detail or tags: none sent

    def test_a_token_from_another_draft_is_refused(self):
        token = self.preview({"ids": self.ids[:1]})
        status, answer = self.ask("/civitai/post", {"ids": self.ids[:2], "token": token[1]["token"]})
        self.assertEqual((status, answer), (400, {"error": "The draft is not the one shown: look at it again before sending."}))
        self.assertEqual(Mcp.seen, [])
        for body in ({"ids": []}, {"ids": ["gone"]}, {"ids": ["x%d" % n for n in range(21)]}):
            self.post(dict(body, token="t"), token=False)                 # the draft's own refusal first

    def test_no_key_no_request(self):
        self.key("")
        engine = self.post({"ids": self.ids[:1]})
        self.assertEqual((engine[0], engine[1], engine[2]), (502, {"error": "Posting to Civitai needs an API key."}, []))

    def test_refusals_of_the_server(self):
        for code in (401, 403, 404, 500, 301, 302, 307, 308):
            def refuse(message, _handler, code=code):
                return (code, {"Location": "/elsewhere", "Content-Type": "application/json"}, b"{}") if message.get("method") == "tools/call" else None
            Mcp.script = refuse
            engine = self.post({"ids": self.ids[:1]})
            self.assertEqual(engine[0], 502, code)
            self.assertEqual(len([one for one in engine[2] if one["path"] != "/mcp"]), 0, code)   # never followed

    def test_odd_answers(self):
        number = lambda message: message["id"]  # noqa: E731
        answers = [
            lambda m: (200, {"Content-Type": "application/json"}, b"<html>busy</html>"),
            lambda m: (200, {"Content-Type": "application/json"}, b'{"jsonrpc": "2.0", "id": %d, "result": NaN}' % number(m)),
            lambda m: (200, {"Content-Type": "application/json"}, b"[1, 2]"),
            lambda m: (200, {"Content-Type": "application/json"}, b""),
            lambda m: (200, {"Content-Type": "application/json"}, b"\xff\xfe"),
            lambda m: (200, {"Content-Type": "application/json; charset=utf-8"}, json.dumps({"id": number(m), "result": {"structuredContent": {"uuid": "j", "id": 9}}}).encode()),
            lambda m: (200, {"Content-Type": "Text/Event-Stream"}, sse(number(m), {})[2]),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b"data: {not json}\n\n"),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b"data: [NaN]\n\n"),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b"event: ping\n\n"),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b'data: {"id": 999, "result": {}}\n\n'),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b'data:{"id": %d.0, "result": {"structuredContent": {"uuid": "f", "id": 3}}}\r\n\r\n' % number(m)),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b'data: {"id": %d, "result": {"structuredContent": {"uuid": "a", "id": 1}}}\ndata: {"id": %d, "result": {"structuredContent": {"uuid": "b", "id": 2}}}\n' % (number(m), number(m))),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b'data: {"id": true, "result": {"structuredContent": {"uuid": "t", "id": 4}}}\n' if number(m) == 1 else sse(number(m), {"structuredContent": {"uuid": "n", "id": 4}})[2]),
            lambda m: (200, {"Content-Type": "text/event-stream"}, ('data: {"id": %d, "result": {"content": [{"text": "a b"}]}}\n' % number(m)).encode("utf-8")),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b'data: {"id": %d, "result": {}}\x0bdata: {"id": %d, "result": {"structuredContent": {"uuid": "v", "id": 8}}}\n' % (number(m), number(m))),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b"data:\n\n"),
            lambda m: (200, {"Content-Type": "text/event-stream"}, b'data:   \t{"id": %d, "result": {"structuredContent": {"uuid": "s", "id": 6}}}  \n' % number(m)),
            lambda m: sse(number(m), error="boom"), lambda m: sse(number(m), error={"code": 5}), lambda m: sse(number(m), error={"message": "muted"}),
            lambda m: sse(number(m), error={"message": ""}), lambda m: sse(number(m), error=[1, "a"]), lambda m: sse(number(m), error=0),
            lambda m: sse(number(m), error=""), lambda m: sse(number(m), error={}), lambda m: sse(number(m), error=7),
            lambda m: sse(number(m), None), lambda m: sse(number(m), "a string"), lambda m: sse(number(m), 5), lambda m: sse(number(m), [1]),
            lambda m: sse(number(m), 0), lambda m: sse(number(m), []), lambda m: sse(number(m), False),
            lambda m: sse(number(m), {"content": "abc", "isError": True}), lambda m: sse(number(m), {"isError": 1}),
            lambda m: sse(number(m), {"content": [{"text": "  muted  "}, "skip", {"text": None}, {"text": 5}, {"text": [1]}], "isError": True}),
            lambda m: sse(number(m), {"content": [{"text": "u-9\nUploaded"}], "structuredContent": "not a dict"}),
            lambda m: sse(number(m), {"content": [{"text": "  \n second"}]}),
            lambda m: sse(number(m), {"structuredContent": {"text": 5}}),
            lambda m: sse(number(m), {"structuredContent": {"text": 0, "uuid": "z", "id": 0}}),
            lambda m: sse(number(m), {"structuredContent": {"uuid": 0, "text": "line one \r\nline two"}}),
            lambda m: sse(number(m), {"structuredContent": {"uuid": 12, "id": "abc", "published": "yes"}}),
            lambda m: sse(number(m), {"structuredContent": {"uuid": [1], "id": 1.5, "published": 0}}),
            lambda m: sse(number(m), {"structuredContent": {"uuid": "q", "id": {"a": [1, "b"]}, "published": []}}),
            lambda m: sse(number(m), {"structuredContent": {"uuid": "q", "id": False, "text": {"x": "y"}}}),
            lambda m: sse(number(m), {"structuredContent": {"uuid": "q", "id": None}, "content": []}),
            lambda m: sse(number(m), {"structuredContent": {"uuid": "q", "id": True}}),
        ]
        for make in answers:
            Mcp.script = tool_answer(make)
            self.post({"ids": self.ids[:2], "title": "odd"})

    def test_odd_starts(self):
        def starts(make):
            return lambda message, _handler: make(message) if message.get("method") != "tools/call" else None
        for make in (lambda m: (200, {"Content-Type": "application/json"}, json.dumps({"id": m.get("id"), "result": {}}).encode()) if "id" in m else (500, {}, b""),
                     lambda m: (200, {"Content-Type": "text/event-stream", "Mcp-Session-Id": "s-9"}, sse(m["id"], {})[2]) if "id" in m else None,
                     lambda m: (200, {"Content-Type": "application/json", "Mcp-Session-Id": ""}, json.dumps({"id": m["id"], "result": {}}).encode()) if "id" in m else (200, {}, b"not even json"),
                     lambda m: sse(m["id"], error={"message": "no such protocol"}) if "id" in m else None,
                     lambda m: (401, {}, b"") if "id" in m else None,
                     lambda m: (403, {}, b"") if "id" not in m else None):
            Mcp.script = starts(make)
            self.post({"ids": self.ids[:1]})

    def test_a_connection_lost(self):
        def lost(message, handler):
            if message.get("method") != "tools/call":
                return None
            handler.send_response(200)
            handler.send_header("Content-Type", "text/event-stream")
            handler.send_header("Content-Length", "500")
            handler.end_headers()
            handler.wfile.write(b"data: {")
            handler.wfile.flush()
            handler.connection.shutdown(2)
            return "written"
        Mcp.script = lost
        engine = self.post({"ids": self.ids[:1]})
        self.assertEqual(engine[0], 502)
        self.assertTrue(engine[1]["error"].startswith(REACH), engine)

    def test_the_server_is_not_there(self):
        self.works.civitai_mcp = lambda: civitai_post.Mcp(self.works.civitai_key.get, url="http://127.0.0.1:%d/mcp" % free_port())
        self.process.kill()
        self.process.wait()
        env = dict(os.environ, NYXD_WORKER_KEY="worker", NYXD_CIVITAI_MCP=self.works.civitai_mcp().url)
        env.pop(civitai.KEY_ENV, None)
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.folder, "--code", REPO],
                                        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=1).close()
                break
            except (urllib.error.URLError, OSError):
                time.sleep(0.05)
        engine = self.post({"ids": self.ids[:1]})
        self.assertEqual(engine[0], 502)
        self.assertTrue(engine[1]["error"].startswith(REACH), engine)

    def test_the_key_from_the_environment(self):
        self.key("")
        os.environ[civitai.KEY_ENV] = "  envkey1234567890  "
        try:
            self.process.kill()
            self.process.wait()
            env = dict(os.environ, NYXD_WORKER_KEY="worker", NYXD_CIVITAI_MCP=self.url)
            self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(free_port()), "--data", self.folder, "--code", REPO],
                                            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            end = time.time() + 20
            while time.time() < end:
                try:
                    urllib.request.urlopen("http://127.0.0.1:%d/" % self.port, timeout=1).close()
                    break
                except (urllib.error.URLError, OSError):
                    time.sleep(0.05)
            engine = self.post({"ids": self.ids[:1]})
            self.assertEqual({one["auth"] for one in engine[2]}, {"Bearer envkey1234567890"})
        finally:
            os.environ.pop(civitai.KEY_ENV, None)


class RoutesTest(unittest.TestCase):
    def test_the_engine_no_longer_has_them(self):
        works = web.Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-post-routes-"))
        try:
            asked = [(method, path) for method, path, _, _ in web.routes(works, None)]
            self.assertNotIn(("POST", "/civitai/post"), asked)
            self.assertNotIn(("POST", "/civitai/post/preview"), asked)
            self.assertEqual([path for _, path in asked if path.startswith("/civitai")], [])
        finally:
            works.library.close()
            shutil.rmtree(works.folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
