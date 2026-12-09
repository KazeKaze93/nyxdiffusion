"""Pictures of the library posted to Civitai as a draft, through Civitai's own MCP server
(https://mcp.civitai.com/mcp, github.com/civitai/civitai-mcp-server): its public REST API has
no upload.

- Only a draft is ever made: create_post is always called with publish false, and
  publish_post is not called at all. Publishing is done on Civitai's own site.
- Nothing is sent unasked. prepare() says what would go (the pictures, their sizes, the
  title, the text, the tags, whether the words they were made with go along in the PNG) and
  gives a token of it; send() takes the same request with that token, works the draft out
  again and refuses when it is not what was shown.
- The words a picture was made with are in its PNG ("parameters"), and Civitai reads them
  from there. They go only when asked for ("words": true); otherwise the picture is sent
  without them.
- The API key is sent only as a header and only to the MCP server's own host.

Plain Python and the standard library; the network is reached through one function, so the
tests run against a stand-in server.
"""
import base64
import hashlib
import io
import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

from PIL import Image, PngImagePlugin

MCP = "https://mcp.civitai.com/mcp"
AGENT = "NyxDiffusion"
PROTOCOL = "2025-03-26"
TIMEOUT = 120
MOST_PICTURES = 20                 # a post on Civitai takes up to 20
MOST_BYTES = 10 * 1024 * 1024      # upload_image takes up to 10 MB a picture
MOST_TITLE = 200
MOST_DETAIL = 5000
MOST_TAGS = 10


def _open(request, timeout=TIMEOUT):
    return urllib.request.urlopen(request, timeout=timeout)


class Mcp(object):
    """A client of an MCP server over Streamable HTTP: JSON-RPC by POST, each answer either
    JSON or a stream of events. key: a function giving the key; opener: what opens a urllib
    request (a stand-in's in the tests)."""

    def __init__(self, key, url=MCP, opener=None):
        # type: (Callable[[], str], str, Optional[Callable[..., Any]]) -> None
        self.key = key
        self.url = url
        self.opener = opener or _open
        self.session = None  # type: Optional[str]
        self.number = 0

    def _post(self, message):
        # type: (Dict[str, Any]) -> Any
        made = urllib.request.Request(self.url, data=json.dumps(message).encode("utf-8"),
                                      headers={"User-Agent": AGENT, "Content-Type": "application/json",
                                               "Accept": "application/json, text/event-stream"})
        key = self.key()
        if not key:
            raise RuntimeError("Posting to Civitai needs an API key.")
        # Not sent on when the server redirects elsewhere.
        made.add_unredirected_header("Authorization", "Bearer %s" % key)
        if self.session:
            made.add_header("Mcp-Session-Id", self.session)
        try:
            with self.opener(made) as answer:
                session = answer.headers.get("Mcp-Session-Id")
                if session:
                    self.session = session
                kind = answer.headers.get("Content-Type", "")
                body = answer.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            error.close()
            if error.code in (401, 403):
                raise RuntimeError("Civitai did not take the API key for posting (it needs one that may write media).")
            raise RuntimeError("Civitai's MCP server answered %s." % error.code)
        except urllib.error.URLError as error:
            raise RuntimeError("Civitai's MCP server cannot be reached: %s." % getattr(error, "reason", error))
        if "id" not in message:
            return None   # a notification has no answer
        if "text/event-stream" in kind:
            found = None
            for line in body.splitlines():
                if line.startswith("data:"):
                    event = json.loads(line[5:].strip() or "null")
                    if isinstance(event, dict) and event.get("id") == message["id"]:
                        found = event
            if found is None:
                raise RuntimeError("Civitai's MCP server gave no answer.")
            return found
        return json.loads(body or "null")

    def _ask(self, method, params):
        # type: (str, Dict[str, Any]) -> Any
        self.number += 1
        answer = self._post({"jsonrpc": "2.0", "id": self.number, "method": method, "params": params})
        if not isinstance(answer, dict):
            raise RuntimeError("Civitai's MCP server gave no answer.")
        if answer.get("error"):
            raise RuntimeError("Civitai: %s" % (answer["error"].get("message") or answer["error"]))
        return answer.get("result")

    def start(self):
        # type: () -> None
        if self.session is not None or self.number:
            return
        self._ask("initialize", {"protocolVersion": PROTOCOL, "capabilities": {},
                                 "clientInfo": {"name": AGENT, "version": "1"}})
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def tool(self, name, arguments):
        # type: (str, Dict[str, Any]) -> Dict[str, Any]
        """A tool's structured answer; its text when it has none. An answer the tool marks as
        an error is raised with its text."""
        self.start()
        result = self._ask("tools/call", {"name": name, "arguments": arguments}) or {}
        text = " ".join(str(part.get("text") or "") for part in result.get("content") or [] if isinstance(part, dict)).strip()
        if result.get("isError"):
            raise RuntimeError("Civitai: %s" % (text or "the %s tool failed." % name))
        made = dict(result.get("structuredContent") or {})
        made.setdefault("text", text)
        return made


def _text(value, most):
    # type: (Any, int) -> str
    return str(value or "").strip()[:most] if isinstance(value, str) else ""


def clean(body):
    # type: (Any) -> Dict[str, Any]
    """A request for a draft as the page sends it: ids of pictures in the library, title,
    detail, tags, words (bool), token. Anything else is left out."""
    body = body if isinstance(body, dict) else {}
    ids = []  # type: List[str]
    for given in body.get("ids") if isinstance(body.get("ids"), list) else []:
        if isinstance(given, str) and given and given not in ids:
            ids.append(given[:64])
    tags = []  # type: List[str]
    for given in body.get("tags") if isinstance(body.get("tags"), list) else []:
        tag = _text(given, 60)
        if tag and tag.lower() not in [known.lower() for known in tags]:
            tags.append(tag)
    return {"ids": ids, "title": _text(body.get("title"), MOST_TITLE), "detail": _text(body.get("detail"), MOST_DETAIL),
            "tags": tags[:MOST_TAGS], "words": body.get("words") is True}


def picture_bytes(path, words):
    # type: (str, bool) -> Tuple[bytes, int, int, str]
    """The picture as it is sent: its PNG with the words it was made with (as Civitai reads
    them), or a PNG with nothing but the picture. (bytes, width, height, words sent)."""
    image = Image.open(path)
    image.load()
    said = str(image.info.get("parameters") or "") if words else ""
    extra = None
    if said:
        extra = PngImagePlugin.PngInfo()
        extra.add_text("parameters", said)
    buffer = io.BytesIO()
    image.convert("RGB").save(buffer, "PNG", pnginfo=extra)
    return buffer.getvalue(), image.width, image.height, said


def draft(library, request):
    # type: (Any, Dict[str, Any]) -> Tuple[Dict[str, Any], List[bytes]]
    """What a draft would be: (what the page is shown, with its token; the pictures' bytes).
    Raises ValueError when it cannot be made."""
    if not request["ids"]:
        raise ValueError("Choose the pictures to post.")
    if len(request["ids"]) > MOST_PICTURES:
        raise ValueError("A post on Civitai takes up to %d pictures." % MOST_PICTURES)
    shown, sent, digest = [], [], hashlib.sha256()
    for picture_id in request["ids"]:
        record = library.get(picture_id)
        if record is None:
            raise ValueError("A chosen picture is no longer in the library.")
        data, width, height, said = picture_bytes(library.path(picture_id), request["words"])
        if len(data) > MOST_BYTES:
            raise ValueError("A picture is over the 10 MB Civitai takes (%d x %d)." % (width, height))
        sent.append(data)
        digest.update(hashlib.sha256(data).digest())
        shown.append({"id": picture_id, "width": width, "height": height, "bytes": len(data), "words": said})
    for part in (request["title"], request["detail"], "\n".join(request["tags"]), "words" if request["words"] else ""):
        digest.update(b"\0" + part.encode("utf-8"))
    return ({"pictures": shown, "title": request["title"], "detail": request["detail"], "tags": request["tags"],
             "words": request["words"], "draft": True, "to": MCP, "token": digest.hexdigest()}, sent)


def send(client, library, request, token):
    # type: (Mcp, Any, Dict[str, Any], str) -> Dict[str, Any]
    """Upload the pictures and make the draft, when the draft is the one shown with `token`.
    {"id", "url", "pictures"}."""
    shown, sent = draft(library, request)
    if not token or token != shown["token"]:
        raise ValueError("The draft is not the one shown: look at it again before sending.")
    images = []
    for picture, data in zip(shown["pictures"], sent):
        uploaded = client.tool("upload_image", {"data": base64.b64encode(data).decode("ascii")})
        uuid = uploaded.get("uuid") or (uploaded.get("text") or "").split("\n")[0].strip()
        if not uuid:
            raise RuntimeError("Civitai gave no id for an uploaded picture.")
        images.append({"uuid": uuid, "width": picture["width"], "height": picture["height"]})
    arguments = {"images": images, "publish": False}   # a draft, always
    if request["title"]:
        arguments["title"] = request["title"]
    if request["detail"]:
        arguments["detail"] = request["detail"]
    if request["tags"]:
        arguments["tags"] = request["tags"]
    made = client.tool("create_post", arguments)
    if not made.get("id"):
        raise RuntimeError("Civitai made no post: %s" % (made.get("text") or "no answer"))
    return {"id": made["id"], "url": "https://civitai.com/posts/%s" % made["id"], "pictures": len(images),
            "published": bool(made.get("published"))}
