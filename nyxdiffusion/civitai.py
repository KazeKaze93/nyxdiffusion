"""Civitai, NyxDiffusion's own way: search and read models, download them into the host's own
folders, and look up what is installed by hash. Civitai's public API, version 1.

- The API key is taken from the environment (CIVITAI_API_KEY) or from NyxDiffusion's data folder.
  It is sent only as a header and only to Civitai's own host, never in a URL; on a redirect
  to another host (the file store) it is not sent at all. Only its last four characters are
  ever shown.
- A download goes into a ".part" file, is checked against the sha256 Civitai gives, and only
  then gets its name. A file that is there already is never written over. Beside it go a
  preview picture and a sidecar .json in the form the host's LoRA page and the model index
  (model_index.py) read.
- Looking up by hash sends the sha256 of the files the index knows to Civitai, in batches.

Plain Python and the standard library; the network is reached through one function, so the
tests run against a stand-in server.
"""
import hashlib
import http.client
import json
import math
import ntpath
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Callable, Dict, List, Optional

API = "https://civitai.com/api/v1"
AGENT = "NyxDiffusion"
KEY_ENV = "CIVITAI_API_KEY"
TIMEOUT = 30
CHUNK = 1024 * 1024
MOST_PAGE = 100
MOST_BATCH = 100

# Civitai's model types to the host's folders (model_index.KINDS).
UNREADABLE = "Civitai's answer could not be read."
UNREACHABLE = "Civitai cannot be reached: %s."
UNWRITTEN = "The file could not be written: %s."
KINDS = {"Checkpoint": "checkpoints", "LORA": "loras", "LoCon": "loras", "DoRA": "loras", "TextualInversion": "embeddings",
         "Controlnet": "controlnet", "Upscaler": "upscale_models", "Detection": "ultralytics_bbox", "VAE": "vae",
         "TextEncoder": "text_encoders", "CLIP": "text_encoders", "UNet": "diffusion_models", "CLIPVision": "clip_vision"}
# The types of a version's files and the folders for them (_file_kind).
FILES = {"VAE": "vae", "Text Encoder": "text_encoders", "Diffusion Model": "diffusion_models", "Enhancement LoRA": "loras",
         "CLIPVision": "clip_vision"}
SORTS = ("Hot", "Highest Rated", "Most Downloaded", "Most Liked", "Most Discussed", "Most Collected", "Most Images", "Newest", "Oldest",
         "Recently Added")
FORMATS = ("SafeTensor", "GGUF", "Diffusers", "PickleTensor", "ONNX")
PERIODS = ("AllTime", "Year", "Month", "Week", "Day")


def _kind(named):
    # type: (Any) -> Optional[str]
    """The host's folder for one of Civitai's types; "other" for one nothing here reads."""
    found = KINDS.get(named or "")
    return "other" if found is None and named and isinstance(named, str) else found


def _file_kind(given, own):
    # type: (Any, Optional[str]) -> Optional[str]
    """Where a file of a version goes; `own`: the version's kind. What is no model goes to the user's Downloads."""
    if not isinstance(given, str) or given in ("", "Model", "Pruned Model"):
        return own
    return FILES.get(given, "other")


# ------------------------------------------------------------ the key

class Key(object):
    """The API key: from a file in the data folder, else from the environment. The app's server keeps
    its own closed by the system (app/server/src/vault.rs): such a file is as one without a key here."""

    def __init__(self, path):
        # type: (str) -> None
        self.path = path

    def get(self):
        # type: () -> str
        return self.own() or os.environ.get(KEY_ENV, "").strip()

    def own(self):
        # type: () -> str
        try:
            with open(self.path, encoding="utf-8") as source:
                return str(json.load(source).get("key") or "").strip()
        except Exception:
            return ""

    def shown(self):
        # type: () -> Dict[str, Any]
        """What may be shown of it: whether there is one, where from, its last four characters."""
        found = self.get()
        return {"set": bool(found), "from": "file" if self.own() else ("environment" if found else ""),
                "end": found[-4:] if len(found) > 8 else ""}

    def set(self, key):
        # type: (str) -> Dict[str, Any]
        """Keep a key in the data folder; an empty one takes it away."""
        key = str(key or "").strip()
        if key and not re.match(r"^[A-Za-z0-9_\-]{8,200}$", key):
            raise ValueError("That does not look like a Civitai API key.")
        if key:
            os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
            with open(self.path, "w", encoding="utf-8") as target:
                json.dump({"key": key}, target)
        elif os.path.exists(self.path):
            os.remove(self.path)
        return self.shown()


# ------------------------------------------------------------ talking to Civitai

class KeepsEncryption(urllib.request.HTTPRedirectHandler):
    """A redirect from https to http is refused."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if req.type == "https" and not newurl.lower().startswith("https:"):
            raise urllib.error.URLError("it was sent on to an address without encryption (http)")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open(request, timeout=TIMEOUT):
    return urllib.request.build_opener(KeepsEncryption).open(request, timeout=timeout)


class Client(object):
    """Civitai's API. base: the API's address (a stand-in server's in the tests); key: a
    function giving the key; opener: what opens a urllib request."""

    def __init__(self, key=None, base=API, opener=None):
        # type: (Optional[Callable[[], str]], str, Optional[Callable[..., Any]]) -> None
        self.key = key or (lambda: "")
        self.base = base.rstrip("/")
        self.host = urllib.parse.urlsplit(self.base).netloc
        self.opener = opener or _open

    def request(self, url, data=None):
        # type: (str, Optional[bytes]) -> urllib.request.Request
        made = urllib.request.Request(url, data=data, headers={"User-Agent": AGENT, "Accept": "application/json"})
        if data is not None:
            made.add_header("Content-Type", "application/json")
        key = self.key()
        if key and urllib.parse.urlsplit(url).netloc == self.host:
            # Not sent on to another host when Civitai redirects (to its file store).
            made.add_unredirected_header("Authorization", "Bearer %s" % key)
        return made

    def get(self, path, params=None):
        # type: (str, Optional[Dict[str, Any]]) -> Any
        query = urllib.parse.urlencode([(key, value) for key, value in (params or {}).items() if value not in (None, "", [])], doseq=True)
        return self._json(self.request(self.base + path + ("?" + query if query else "")))

    def post(self, path, body):
        # type: (str, Any) -> Any
        return self._json(self.request(self.base + path, json.dumps(body).encode("utf-8")))

    def _json(self, request):
        try:
            with self.opener(request) as answer:
                data = answer.read()
        except urllib.error.HTTPError as error:
            error.close()   # its answer holds the connection open otherwise
            raise _refused(error.code)
        except urllib.error.URLError as error:
            raise RuntimeError(UNREACHABLE % getattr(error, "reason", error))
        except (OSError, http.client.HTTPException) as error:
            # A timeout or a dropped connection while the answer was being read.
            raise RuntimeError(UNREACHABLE % error)
        try:
            return json.loads(data.decode("utf-8"), parse_constant=_no_constant)
        except ValueError:
            raise RuntimeError(UNREADABLE)

    # -------------------------------------------------------- reading

    def search(self, given):
        # type: (Dict[str, Any]) -> Dict[str, Any]
        """Models by the page's filters: query, types, baseModels, sort, period, tag, username,
        nsfw, limit, cursor. The answer's "next" is None on the last page. Several base models are
        asked for one by one (together Civitai takes ten seconds over them) and laid in turn;
        "next" is then a JSON object, a cursor for each base that has more."""
        given = given if isinstance(given, dict) else {}
        types = [kind for kind in _list(given.get("types")) if re.match(r"[A-Za-z]{1,40}\Z", kind)] or None
        params = {
            "query": str(given.get("query") or "").strip()[:200] or None,
            "types": types,
            "baseModels": [str(base)[:60] for base in _list(given.get("baseModels"))][:10] or None,
            "sort": given.get("sort") if given.get("sort") in SORTS else None,
            "period": given.get("period") if given.get("period") in PERIODS else None,
            "tag": str(given.get("tag") or "").strip()[:80] or None,
            "username": str(given.get("username") or "").strip()[:80] or None,
            "nsfw": _yes_no(given.get("nsfw")),
            "fileFormats": [given["format"]] * 2 if given.get("format") in FORMATS else None,
            "limit": max(1, min(MOST_PAGE, int(given.get("limit") or 20))) if str(given.get("limit") or "20").isdecimal() else 20,
            "cursor": str(given.get("cursor") or "").strip()[:200] or None,
        }
        bases = list(dict.fromkeys(params["baseModels"] or []))
        if len(bases) < 2:
            items, nxt = self._page(dict(params, baseModels=bases or None))
            return {"items": items, "next": nxt}
        try:
            start = json.loads(str(given.get("cursor") or ""))
        except ValueError:
            start = None
        start = start if isinstance(start, dict) else None
        each = -(-params["limit"] // len(bases))
        pages, following = [], {}
        for base in bases:
            if start is not None and not isinstance(start.get(base), str):
                continue   # this base has ended
            items, nxt = self._page(dict(params, baseModels=[base], limit=each, cursor=start[base][:200] if start else None))
            pages.append(items)
            if nxt is not None:
                following[base] = nxt
        made, seen = [], []
        for place in range(max([len(page) for page in pages] or [0])):
            for page in pages:
                if place < len(page) and page[place]["id"] not in seen:
                    seen.append(page[place]["id"])
                    made.append(page[place])
        return {"items": made, "next": json.dumps(following, ensure_ascii=False, separators=(",", ":")) if following else None}

    def _page(self, params):
        # type: (Dict[str, Any]) -> Any
        found = self.get("/models", params)
        items = [summary(model) for model in (found.get("items") or []) if isinstance(model, dict)]
        cursor = str((found.get("metadata") or {}).get("nextCursor") or "")
        # Paging that always ends: no next page without items, or when the cursor does not move.
        nxt = cursor if items and cursor and cursor != params["cursor"] else None
        return items, nxt

    def model(self, model_id):
        # type: (int) -> Dict[str, Any]
        """A model with its versions; each version's pictures with the settings they were made with."""
        found = self.get("/models/%d" % int(model_id))
        made = summary(found)
        made["description"] = _text(found.get("description"))
        made["versions"] = []
        for version in found.get("modelVersions") or []:
            # The model's own answer has pictures without their settings; the version's has them.
            try:
                full = self.get("/model-versions/%d" % int(version["id"]))
            except Exception:
                full = version
            made["versions"].append(version_of(full, found))
        return made

    def version(self, version_id):
        # type: (int) -> Dict[str, Any]
        found = self.get("/model-versions/%d" % int(version_id))
        return version_of(found, found.get("model") or {})

    def by_hashes(self, hashes):
        # type: (List[str]) -> Dict[str, Dict[str, Any]]
        """What Civitai knows of files by their sha256, in batches: {hash: {"model", "version", "name"}}."""
        wanted = sorted(set(str(one).lower() for one in hashes if re.match(r"^[0-9a-fA-F]{64}$", str(one))))
        found = {}  # type: Dict[str, Dict[str, Any]]
        for start in range(0, len(wanted), MOST_BATCH):
            batch = wanted[start:start + MOST_BATCH]
            answer = self.post("/model-versions/by-hash", batch)
            for version in answer if isinstance(answer, list) else []:
                for file in version.get("files") or []:
                    sha = str((file.get("hashes") or {}).get("SHA256") or "").lower()
                    if sha in batch:
                        found[sha] = {"model": version.get("modelId"), "version": version.get("id"), "name": version.get("name"),
                                      "baseModel": version.get("baseModel")}
            if not any(isinstance(version, dict) and version.get("files") for version in answer or []):
                # An answer without files says only which versions: one by one for those.
                for sha in batch:
                    if sha not in found:
                        try:
                            version = self.get("/model-versions/by-hash/%s" % sha)
                            found[sha] = {"model": version.get("modelId"), "version": version.get("id"), "name": version.get("name"),
                                          "baseModel": version.get("baseModel")}
                        except LookupError:
                            pass
        return found


    def open(self, request, timeout=TIMEOUT):
        """An answer to read as it comes (a download), or the reason there is none, said as
        _json says it."""
        try:
            return self.opener(request, timeout=timeout)
        except urllib.error.HTTPError as error:
            error.close()
            raise _refused(error.code)
        except urllib.error.URLError as error:
            raise RuntimeError(UNREACHABLE % getattr(error, "reason", error))
        except (OSError, http.client.HTTPException, ValueError) as error:
            # ValueError: an address urllib cannot send.
            raise RuntimeError(UNREACHABLE % error)


def _refused(code):
    # type: (int) -> Exception
    """What Civitai's refusal is said as."""
    if code == 401:
        return RuntimeError("Civitai asks for an API key for this.")
    if code == 404:
        return LookupError("Civitai has no such thing.")
    if code == 429:
        return RuntimeError("Civitai is limiting requests. Try again in a minute.")
    return RuntimeError("Civitai answered %s." % code)


def _read(answer, size):
    """The next piece of an answer; a connection dropped or timed out is said as such."""
    try:
        return answer.read(size)
    except (OSError, http.client.HTTPException) as error:
        raise RuntimeError(UNREACHABLE % error)


def _whole(value):
    # type: (Any) -> int
    try:
        return int(value or 0)
    except ValueError:
        return 0


def _no_constant(name):
    """NaN and Infinity are not JSON: an answer with them is not read."""
    raise ValueError(name)


def _size(kb):
    # type: (Any) -> int
    """A file's size in bytes from Civitai's sizeKB; 0 where it says none that can be read."""
    try:
        return int(float(kb or 0) * 1024)
    except (TypeError, ValueError, OverflowError):
        return 0


def _yes_no(value):
    # type: (Any) -> Optional[str]
    """A yes or no as Civitai takes it, from JSON (true/false) or a GET query ("true"/"false",
    "1"/"0"); None for anything else, so the filter is left out."""
    if isinstance(value, bool):
        return "true" if value else "false"
    word = str(value or "").strip().lower()
    return "true" if word in ("true", "1") else ("false" if word in ("false", "0") else None)


def _list(value):
    if isinstance(value, list):
        return value
    return [part for part in str(value or "").split(",") if part.strip()]


def _text(html):
    # type: (Any) -> str
    """A description's HTML as plain text."""
    text = re.sub(r"<\s*(br|/p|/li|/h\d)\s*/?>", "\n", str(html or ""), flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    for name, char in (("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'"), ("&nbsp;", " ")):
        text = text.replace(name, char)
    return re.sub(r"\n{3,}", "\n\n", text).strip()[:20000]


def summary(model):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    versions = model.get("modelVersions") or []
    first = versions[0] if versions else {}
    shown = next((image for image in first.get("images") or [] if image.get("url")), {})
    return {"id": model.get("id"), "name": str(model.get("name") or ""), "type": model.get("type"),
            "kind": _kind(model.get("type")), "nsfw": bool(model.get("nsfw")),
            "creator": str((model.get("creator") or {}).get("username") or ""), "tags": list(model.get("tags") or [])[:20],
            "baseModel": first.get("baseModel"), "picture": shown.get("url") or "", "level": shown.get("nsfwLevel"),
            "stats": model.get("stats") or {},
            "latest": first.get("id")}


def version_of(version, model):
    # type: (Dict[str, Any], Dict[str, Any]) -> Dict[str, Any]
    files = []
    own = _kind(model.get("type"))
    for file in version.get("files") or []:
        files.append({"id": file.get("id"), "name": str(file.get("name") or ""), "size": _size(file.get("sizeKB")),
                      "type": file.get("type"), "kind": _file_kind(file.get("type"), own), "format": (file.get("metadata") or {}).get("format"),
                      "sha256": str((file.get("hashes") or {}).get("SHA256") or "").lower(), "primary": bool(file.get("primary")),
                      "url": file.get("downloadUrl"),
                      "safe": file.get("pickleScanResult") in (None, "Success") and file.get("virusScanResult") in (None, "Success")})
    pictures = []
    for image in version.get("images") or []:
        if image.get("type") not in (None, "image"):
            continue
        pictures.append({"url": image.get("url"), "width": image.get("width"), "height": image.get("height"),
                         "nsfwLevel": image.get("nsfwLevel"), "settings": settings_of(image.get("meta") or {})})
    return {"id": version.get("id"), "model": version.get("modelId") or model.get("id"), "name": str(version.get("name") or ""),
            "baseModel": version.get("baseModel"), "triggers": [str(word) for word in version.get("trainedWords") or []],
            "description": _text(version.get("description")), "files": files, "pictures": pictures,
            "kind": own, "modelName": str(model.get("name") or ""),
            "modelDescription": _text(model.get("description"))}


def settings_of(meta):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """A picture's settings as a request takes them; only what the picture says. The request is
    cleaned on its way in (Works.clean), so a sampler the host does not have falls away there."""
    made = {}  # type: Dict[str, Any]
    if isinstance(meta.get("prompt"), str):
        made["prompt"] = meta["prompt"]
    if isinstance(meta.get("negativePrompt"), str):
        made["negative"] = meta["negativePrompt"]
    for key, name in (("steps", "steps"), ("cfgScale", "cfg"), ("seed", "seed"), ("clipSkip", "clipSkip")):
        value = meta.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            made[name] = value
    # Forge's word for the guidance of FLUX.1; the site keeps what it does not know as text.
    try:
        said = float(meta["Distilled CFG Scale"])
        if math.isfinite(said):
            made["guidance"] = said
    except (KeyError, TypeError, ValueError):
        pass
    for key, name in (("sampler", "sampler"), ("Schedule type", "scheduler")):
        if isinstance(meta.get(key), str):
            made[name] = meta[key]
    size = re.match(r"^\s*(\d+)\s*x\s*(\d+)\s*$", str(meta.get("Size") or ""))
    if size:
        made["width"], made["height"] = int(size.group(1)), int(size.group(2))
    return made


# ------------------------------------------------------------ downloads

def safe_name(name):
    # type: (str) -> str
    """A file name with nothing that could leave its folder or trouble Windows."""
    stem, ending = os.path.splitext(_harmless(name))
    return _bounded(stem) + ending[:12]


def folder_name(name):
    # type: (str) -> str
    """A folder's name the same way: what stands after a dot in it is no ending."""
    return _bounded(_harmless(name))


def _harmless(name):
    # type: (str) -> str
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", ntpath.basename(str(name or ""))).strip(" .")


def _bounded(stem):
    # type: (str) -> str
    if stem.upper() in ("CON", "PRN", "AUX", "NUL") or re.match(r"^(COM|LPT)\d$", stem.upper()):
        stem = "_" + stem
    stem = stem[:150]
    # Names are counted in bytes elsewhere: 255 of them, with what is put after the stem.
    while os.name != "nt" and len(stem.encode("utf-8", "replace")) > 200:
        stem = stem[:-1]
    return stem or "model"


def sidecar(version):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """The .json beside a model, in the form the A1111 family's LoRA page writes."""
    words = ", ".join(version.get("triggers") or [])
    return {"description": version.get("description") or version.get("modelDescription") or "", "activation text": words,
            "sd version": "Other", "preferred weight": 0, "notes": "", "sha256": "",
            "modelId": version.get("model"), "modelVersionId": version.get("id"),
            # Civitai's base model (Pony, Illustrious...): the model index takes the line from it.
            "baseModel": version.get("baseModel") or ""}


class Downloads(object):
    """Downloads one at a time, in order, each a job the page follows."""

    def __init__(self, client, folders, refreshed=None):
        # type: (Client, Callable[[], Dict[str, List[str]]], Optional[Callable[[], None]]) -> None
        self.client = client
        self.folders = folders
        self.refreshed = refreshed or (lambda: None)
        self.jobs = []  # type: List[Dict[str, Any]]
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._thread = None  # type: Optional[threading.Thread]

    def add(self, version_id, file_id=None, subfolder=""):
        # type: (int, Optional[int], str) -> Dict[str, Any]
        version = self.client.version(int(version_id))
        kind = version.get("kind")
        if kind is None:
            raise ValueError("Civitai does not say what kind of model this is, so where it goes is not known.")
        if file_id:
            # The one that was asked for, whatever it is, and never another in its place.
            file = next((one for one in version["files"] if one["id"] == int(file_id)), None)
            if file is None:
                raise ValueError("Civitai no longer has this file under that version.")
        else:
            files = [one for one in version["files"] if one.get("type") == "Model"] or version["files"]
            file = next((one for one in files if one["primary"]), None) or (files[0] if files else None)
            if file is None:
                raise ValueError("This version has no file to download.")
        kind = file["kind"] or kind
        if not file["safe"]:
            raise ValueError("Civitai's scan of this file did not pass: it is not downloaded.")
        try:
            where = urllib.parse.urlsplit(str(file.get("url") or ""))
        except ValueError:
            where = None
        if where is None or where.scheme not in ("http", "https") or where.netloc != self.client.host:
            raise ValueError("The file is not on Civitai's own server.")
        roots = [folder for folder in (self.folders() or {}).get(kind) or [] if os.path.isdir(folder)]
        if not roots:
            raise ValueError("The engine has no folder for %s." % kind)
        folder = roots[0]
        parts = [folder_name(part) for part in str(subfolder or "").replace("\\", "/").split("/") if part.strip(" .")]
        if parts:
            folder = os.path.join(folder, *parts)
        job = {"id": uuid.uuid4().hex, "state": "waiting", "error": "", "version": version["id"], "model": version["model"],
               "name": version["modelName"] or version["name"], "file": safe_name(file["name"]), "kind": kind,
               "folder": folder, "size": file["size"], "done": 0, "path": "", "_file": file, "_version": version, "_stop": False}
        with self._lock:
            target = os.path.join(folder, job["file"])
            if os.path.exists(target) or any(one["state"] in ("waiting", "running") and os.path.join(one["folder"], one["file"]) == target
                                              for one in self.jobs):
                raise FileExistsError("The folder has %s already; NyxDiffusion does not write over a file." % job["file"])
            self.jobs.append(job)
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._work, name="nyxdiffusion-civitai", daemon=True)
                self._thread.start()
        self._wake.set()
        return shown(job)

    def cancel(self, job_id):
        # type: (str) -> bool
        with self._lock:
            for job in self.jobs:
                if job["id"] == job_id and job["state"] in ("waiting", "running"):
                    job["_stop"] = True
                    if job["state"] == "waiting":
                        job["state"] = "cancelled"
                    return True
        return False

    def list(self):
        # type: () -> List[Dict[str, Any]]
        with self._lock:
            return [shown(job) for job in self.jobs]

    def _work(self):
        while True:
            with self._lock:
                job = next((one for one in self.jobs if one["state"] == "waiting"), None)
                if job is not None:
                    job["state"] = "running"
            if job is None:
                self._wake.wait(60)
                self._wake.clear()
                with self._lock:
                    if not any(one["state"] == "waiting" for one in self.jobs):
                        self._thread = None
                        return
                continue
            try:
                self._download(job)
                job["state"] = "done"
                self.refreshed()
            except _Stopped:
                job["state"] = "cancelled"
            except Exception as error:
                job["state"] = "failed"
                job["error"] = str(error) or type(error).__name__

    def _download(self, job):
        file, version = job["_file"], job["_version"]
        target = os.path.join(job["folder"], job["file"])
        part = target + ".part"
        digest = hashlib.sha256()
        try:
            try:
                os.makedirs(job["folder"], exist_ok=True)
            except OSError as error:
                raise RuntimeError(UNWRITTEN % error)
            with self.client.open(self.client.request(file["url"]), timeout=120) as answer:
                try:
                    out = open(part, "wb")
                except OSError as error:
                    raise RuntimeError(UNWRITTEN % error)
                with out:
                    declared = _whole(answer.headers.get("Content-Length"))
                    job["size"] = declared or job["size"]
                    received = 0
                    while True:
                        if job["_stop"]:
                            raise _Stopped()
                        chunk = _read(answer, CHUNK)
                        if not chunk:
                            break
                        try:
                            out.write(chunk)
                        except OSError as error:
                            raise RuntimeError(UNWRITTEN % error)
                        digest.update(chunk)
                        received += len(chunk)
                        job["done"] += len(chunk)
                    if declared and received != declared:
                        # http.client gives an empty piece, not an error, when the connection
                        # closes before the length it said.
                        raise RuntimeError(UNREACHABLE % "the download broke off")
            if file["sha256"] and digest.hexdigest() != file["sha256"]:
                raise ValueError("The downloaded file differs from the one Civitai lists (its sha256 differs); it was not saved.")
            if os.path.exists(target):
                raise FileExistsError("%s appeared while it was downloading; NyxDiffusion does not write over a file." % job["file"])
            try:
                os.replace(part, target)
            except OSError as error:
                raise RuntimeError(UNWRITTEN % error)
        except BaseException:
            if os.path.exists(part):
                os.remove(part)
            raise
        job["path"] = target
        stem = os.path.splitext(target)[0]
        side = sidecar(version)
        side["sha256"] = digest.hexdigest().upper()
        if not os.path.exists(stem + ".json"):
            try:
                with open(stem + ".json", "w", encoding="utf-8") as out:
                    json.dump(side, out, ensure_ascii=False, indent=4)
            except OSError as error:
                raise RuntimeError(UNWRITTEN % error)
        self._preview(version, stem)

    def _preview(self, version, stem):
        picture = next((one for one in version.get("pictures") or [] if one.get("url")), None)
        if picture is None or any(os.path.exists(stem + ending) for ending in (".preview.png", ".preview.jpeg", ".preview.jpg", ".preview.webp")):
            return
        try:
            if urllib.parse.urlsplit(picture["url"]).scheme not in ("http", "https"):
                return   # urllib would read a file:// address from this computer
            with self.client.opener(urllib.request.Request(picture["url"], headers={"User-Agent": AGENT}), timeout=TIMEOUT) as answer:
                data = answer.read(20 * 1024 * 1024)
                kind = str(answer.headers.get("Content-Type") or "")
            ending = ".preview.png" if "png" in kind else ".preview.webp" if "webp" in kind else ".preview.jpeg"
            with open(stem + ending, "wb") as out:
                out.write(data)
        except Exception:
            pass   # a model without its preview is still the model


class _Stopped(Exception):
    pass


def shown(job):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    return dict((key, value) for key, value in job.items() if not key.startswith("_"))


# ------------------------------------------------------------ what is installed

def lookup_installed(client, entries):
    # type: (Client, List[Dict[str, Any]]) -> List[Dict[str, Any]]
    """The index's models Civitai knows by their sha256, with the newest version of each, so
    the page can say which have an update: [{"file", "model", "version", "latest", "update"}]."""
    by_hash = dict((entry["sha256"], entry) for entry in entries if entry.get("sha256"))
    found = client.by_hashes(list(by_hash))
    made, latest = [], {}  # type: List[Dict[str, Any]], Dict[Any, Any]
    for sha, known in sorted(found.items(), key=lambda item: by_hash[item[0]]["file"]):
        model_id = known.get("model")
        if model_id is not None and model_id not in latest:
            try:
                versions = client.get("/models/%d" % int(model_id)).get("modelVersions") or []
                latest[model_id] = versions[0].get("id") if versions else None
            except Exception:
                latest[model_id] = None
        newest = latest.get(model_id)
        made.append({"file": by_hash[sha]["file"], "kind": by_hash[sha]["kind"], "model": model_id, "version": known.get("version"),
                     "name": known.get("name"), "latest": newest, "update": bool(newest and newest != known.get("version"))})
    return made


def link_of(text):
    # type: (str) -> Optional[Dict[str, int]]
    """A pasted Civitai link as {"model", "version"?}, or None."""
    found = re.search(r"civitai\.(?:com|green)/models/(\d+)", str(text or ""))
    if not found:
        return None
    made = {"model": int(found.group(1))}
    version = re.search(r"modelVersionId=(\d+)", str(text))
    if version:
        made["version"] = int(version.group(1))
    return made
