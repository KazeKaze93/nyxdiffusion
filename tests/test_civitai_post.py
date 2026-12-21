"""Drafts on Civitai (nyxdiffusion/civitai_post.py) against a stand-in MCP server: no real network."""
import base64
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import civitai, civitai_post  # noqa: E402


def civitai_post_key_env():
    return civitai.KEY_ENV
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class Answer(object):
    def __init__(self, body, kind, headers=None):
        self.body = body.encode("utf-8")
        self.headers = dict({"Content-Type": kind}, **(headers or {}))

    def read(self):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class Stand(object):
    """Civitai's MCP server as far as NyxDiffusion uses it. Answers tool calls as events
    (text/event-stream), the rest as JSON."""

    def __init__(self, fail=None):
        self.calls = []        # (method, params, Authorization, Mcp-Session-Id)
        self.uploaded = []     # the bytes of each upload
        self.fail = fail

    def __call__(self, request, timeout=None):
        message = json.loads(request.data.decode("utf-8"))
        headers = dict((key.lower(), value) for key, value in request.header_items())
        self.calls.append((message.get("method"), message.get("params"), headers.get("authorization"), headers.get("mcp-session-id")))
        if "id" not in message:
            return Answer("", "application/json")
        if message["method"] == "initialize":
            return Answer(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": {"protocolVersion": civitai_post.PROTOCOL}}),
                          "application/json", {"Mcp-Session-Id": "s-1"})
        name, arguments = message["params"]["name"], message["params"]["arguments"]
        if self.fail == name:
            result = {"content": [{"type": "text", "text": "Account is muted"}], "isError": True}
        elif name == "upload_image":
            self.uploaded.append(base64.b64decode(arguments["data"]))
            result = {"content": [{"type": "text", "text": "u-%d\nUploaded image." % len(self.uploaded)}],
                      "structuredContent": {"uuid": "u-%d" % len(self.uploaded), "width": 8, "height": 6}}
        else:
            result = {"content": [{"type": "text", "text": "Post created (draft)."}],
                      "structuredContent": {"ok": True, "id": 555, "published": arguments.get("publish")}}
        event = json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result})
        return Answer("event: message\ndata: %s\n\n" % event, "text/event-stream")


class DraftTest(unittest.TestCase):
    def setUp(self):
        self.saved_key = os.environ.pop(civitai_post_key_env(), None)
        self.folder = tempfile.mkdtemp()
        self.works = Works(FakeHost(), self.folder)
        self.works.civitai_key.set("abcdefgh12345678")
        self.stand = Stand()
        self.works.civitai_mcp = lambda: civitai_post.Mcp(self.works.civitai_key.get, url="http://stand/mcp", opener=self.stand)
        made = []
        for colour in ((200, 40, 40), (40, 40, 200)):
            picture = self.works.library.add(Image.new("RGB", (8, 6), colour), {"prompt": "a red kite, sky", "seed": 3}, "sheet")
            made.append(picture["id"])
        self.ids = made

    def tearDown(self):
        if self.saved_key is not None:
            os.environ[civitai_post_key_env()] = self.saved_key
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_the_preview_says_what_would_go_and_the_words_only_when_asked(self):
        status, shown = self.works.answer_civitai_post_preview({"ids": self.ids + [self.ids[0]], "title": "  Kites  ",
                                                                "tags": ["kite", "Kite", "sky"], "junk": 1})
        self.assertEqual(status, 200)
        self.assertEqual(([p["id"] for p in shown["pictures"]], shown["title"], shown["tags"]), (self.ids, "Kites", ["kite", "sky"]))
        self.assertEqual((shown["draft"], shown["words"], shown["pictures"][0]["words"]), (True, False, ""))
        with_words = self.works.answer_civitai_post_preview({"ids": self.ids, "title": "Kites", "tags": ["kite", "sky"], "words": True})[1]
        self.assertIn("a red kite", with_words["pictures"][0]["words"])
        self.assertNotEqual(with_words["token"], shown["token"])
        self.assertEqual(self.works.answer_civitai_post_preview({"ids": self.ids, "title": "Kites", "tags": ["kite", "sky"]})[1]["token"],
                         shown["token"])                                   # the same draft, the same token
        self.assertEqual(self.works.answer_civitai_post_preview({"ids": []})[0], 400)
        self.assertEqual(self.works.answer_civitai_post_preview({"ids": ["gone"]})[0], 400)
        self.assertEqual(self.works.answer_civitai_post_preview({"ids": ["x%d" % n for n in range(21)]})[0], 400)
        self.assertEqual(self.stand.calls, [])                             # a preview sends nothing

    def test_no_two_drafts_share_a_token(self):
        tokens = set()
        for change in ({"tags": ["kite", "sky"]}, {"tags": ["kite\nsky"]}, {"title": "a", "detail": "b\u0000c"},
                       {"title": "a\u0000b", "detail": "c"}, {"title": "words"}, {"words": True}, {"detail": "words"}):
            tokens.add(self.works.answer_civitai_post_preview(dict({"ids": self.ids}, **change))[1]["token"])
        self.assertEqual(len(tokens), 7)

    def test_only_the_draft_shown_is_sent_and_always_as_a_draft(self):
        request = {"ids": self.ids, "title": "Kites", "detail": "Two kites.", "tags": ["kite"]}
        token = self.works.answer_civitai_post_preview(request)[1]["token"]
        self.assertEqual(self.works.answer_civitai_post(dict(request))[0], 400)                       # no token
        self.assertEqual(self.works.answer_civitai_post(dict(request, title="Other", token=token))[0], 400)   # not what was shown
        self.assertEqual(self.stand.calls, [])
        status, made = self.works.answer_civitai_post(dict(request, token=token, publish=True))
        self.assertEqual(status, 200, made)
        self.assertEqual((made["id"], made["url"], made["pictures"], made["published"]), (555, "https://civitai.com/posts/555", 2, False))
        methods = [call[0] for call in self.stand.calls]
        self.assertEqual(methods, ["initialize", "notifications/initialized", "tools/call", "tools/call", "tools/call"])
        self.assertTrue(all(call[2] == "Bearer abcdefgh12345678" for call in self.stand.calls))
        self.assertEqual([call[3] for call in self.stand.calls[1:]], ["s-1"] * 4)   # the session goes on
        create = self.stand.calls[-1][1]
        self.assertEqual(create["name"], "create_post")
        self.assertEqual(create["arguments"], {"images": [{"uuid": "u-1", "width": 8, "height": 6}, {"uuid": "u-2", "width": 8, "height": 6}],
                                               "publish": False, "title": "Kites", "detail": "Two kites.", "tags": ["kite"]})
        # Sent without the words it was made with, as the preview said.
        sent = Image.open(io.BytesIO(self.stand.uploaded[0]))
        self.assertNotIn("parameters", sent.info)
        self.assertEqual(sent.getpixel((0, 0)), (200, 40, 40))

    def test_the_words_go_when_asked_and_a_refusal_is_said(self):
        request = {"ids": self.ids[:1], "words": True}
        token = self.works.answer_civitai_post_preview(request)[1]["token"]
        self.assertEqual(self.works.answer_civitai_post(dict(request, token=token))[0], 200)
        self.assertIn("a red kite", Image.open(io.BytesIO(self.stand.uploaded[0])).info["parameters"])
        self.stand.fail = "create_post"
        status, body = self.works.answer_civitai_post(dict(request, token=token))
        self.assertEqual((status, body["error"]), (502, "Civitai: Account is muted"))
        self.works.civitai_key.set("")
        self.assertEqual(self.works.answer_civitai_post(dict(request, token=token))[1]["error"], "Posting to Civitai needs an API key.")


class Odd(Stand):
    """The stand-in with one answer of its own for the tool calls: the bytes and their type."""

    def __init__(self, body, kind="text/event-stream", fails=None):
        Stand.__init__(self)
        self.body, self.kind, self.fails = body, kind, fails

    def __call__(self, request, timeout=None):
        message = json.loads(request.data.decode("utf-8"))
        if message.get("method") != "tools/call":
            return Stand.__call__(self, request, timeout)
        if self.fails is not None:
            failing = Answer("", self.kind)
            failing.read = lambda: (_ for _ in ()).throw(self.fails)
            return failing
        body = self.body(message["id"]) if callable(self.body) else self.body
        return Answer(body, self.kind)


def event(number, result=None, error=None):
    made = {"jsonrpc": "2.0", "id": number}
    if error is not None:
        made["error"] = error
    else:
        made["result"] = result
    return "data: %s\n\n" % json.dumps(made)


class HardenedTest(DraftTest):
    """What Civitai's MCP server or a picture may be that the draft did not expect: said as one
    plain refusal, never a crash or a parser's words."""

    def send_with(self, stand):
        self.works.civitai_mcp = lambda: civitai_post.Mcp(self.works.civitai_key.get, url="http://stand/mcp", opener=stand)
        request = {"ids": self.ids[:1]}
        token = self.works.answer_civitai_post_preview(request)[1]["token"]
        return self.works.answer_civitai_post(dict(request, token=token))

    def test_a_picture_that_cannot_be_read(self):
        with open(self.works.library.path(self.ids[0]), "wb") as handle:
            handle.write(b"not a picture")
        self.assertEqual(self.works.answer_civitai_post_preview({"ids": self.ids}), (400, {"error": "A chosen picture cannot be read."}))
        os.remove(self.works.library.path(self.ids[0]))
        self.assertEqual(self.works.answer_civitai_post_preview({"ids": self.ids})[1], {"error": "A chosen picture cannot be read."})

    def test_answers_that_cannot_be_read(self):
        for body, kind in (("<html>busy</html>", "application/json"), ('{"result": NaN, "id": 3}', "application/json"),
                           ("data: {not json}\n\n", "text/event-stream"), ("data: [NaN]\n\n", "text/event-stream")):
            self.assertEqual(self.send_with(Odd(body, kind)), (502, {"error": civitai_post.UNREADABLE}), body)
        for result in ("a string", 5, [1]):
            self.assertEqual(self.send_with(Odd(lambda number: event(number, result))), (502, {"error": civitai_post.UNREADABLE}), result)

    def test_odd_but_readable_answers(self):
        # An error that is a string is said as it is.
        self.assertEqual(self.send_with(Odd(lambda number: event(number, error="boom"))), (502, {"error": "Civitai: boom"}))
        self.assertEqual(self.send_with(Odd(lambda number: event(number, error={"code": 5}))), (502, {"error": "Civitai: {'code': 5}"}))
        # A structured answer that is not a dict: the text gives the id.
        made = self.send_with(Odd(lambda number: event(number, {"content": [{"text": "u-9\nUploaded"}, "skip", {"text": None}],
                                                                "structuredContent": "not a dict", "id": 1})))
        self.assertEqual(made, (502, {"error": "Civitai made no post: u-9\nUploaded"}))
        # Content that is not a list has no text.
        self.assertEqual(self.send_with(Odd(lambda number: event(number, {"content": "abc", "isError": True}))),
                         (502, {"error": "Civitai: the upload_image tool failed."}))
        self.assertEqual(self.send_with(Odd(lambda number: event(number, {"structuredContent": {"text": 5}}))),
                         (502, {"error": civitai_post.UNREADABLE}))

    def test_a_connection_lost_while_reading(self):
        import socket
        for failure in (ConnectionResetError("reset"), socket.timeout("timed out")):
            status, answer = self.send_with(Odd("", fails=failure))
            self.assertEqual(status, 502, failure)
            self.assertTrue(answer["error"].startswith("Civitai's MCP server cannot be reached: "), answer)

    def test_a_redirect_is_refused_not_followed(self):
        import http.server
        import threading
        seen = []

        class Moved(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):  # noqa: N802
                seen.append(("POST", self.path, self.headers.get("Authorization")))
                self.send_response(307)
                self.send_header("Location", "/elsewhere")
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self):  # noqa: N802
                seen.append(("GET", self.path, self.headers.get("Authorization")))
                self.send_response(200)
                self.end_headers()

        for code in (301, 302, 303, 307, 308):
            Moved.do_POST.__defaults__ = None
            server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Moved)

            def moved(handler, code=code):
                seen.append(("POST", handler.path, handler.headers.get("Authorization")))
                # Read the body before answering: closing on an unread body resets the connection
                # under load (WinError 10053) and the client sees no answer at all.
                handler.rfile.read(int(handler.headers.get("Content-Length") or 0))
                handler.send_response(code)
                handler.send_header("Location", "/elsewhere")
                handler.send_header("Content-Length", "0")
                handler.end_headers()

            Moved.do_POST = moved
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                seen[:] = []
                self.works.civitai_mcp = lambda: civitai_post.Mcp(self.works.civitai_key.get, url="http://127.0.0.1:%d/mcp" % server.server_address[1])
                request = {"ids": self.ids[:1]}
                token = self.works.answer_civitai_post_preview(request)[1]["token"]
                self.assertEqual(self.works.answer_civitai_post(dict(request, token=token)),
                                 (502, {"error": "Civitai's MCP server answered %d." % code}), code)
                self.assertEqual(seen, [("POST", "/mcp", "Bearer abcdefgh12345678")], code)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
