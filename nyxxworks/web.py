"""The page's server side: the routes, and what stands behind them.

Everything a route does is a plain function that returns (status, body), so both hosts can
share it and the tests can call it directly. register() adds the routes to the FastAPI app
of an A1111-family host.
"""
import io
import json
import os
import random
import re
import threading
import time
import uuid
from typing import Any, Dict, Optional, Tuple

from .host import Host
from .jobs import Job, Queue
from .library import Library

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTENSION = os.path.basename(BASE_DIR)
PREFIX = "/nyxxworks"
DATA_DIR = os.path.join(BASE_DIR, "data")

MISSING_PAGE = ("<html><body style='font-family:sans-serif;background:#111;color:#ddd;padding:2em'>"
                "<h3>NyxxWorks: the page is not built</h3><p>ui/dist/index.html is missing. Reinstall the "
                "extension, or build the page with <code>npm run build</code> in the ui folder.</p></body></html>")

DEFAULTS = {
    "prompt": "", "negative": "", "width": 896, "height": 1152, "steps": 25, "cfg": 5.0, "sampler": "Euler a",
    "scheduler": "Automatic", "seed": -1, "count": 8,
}
LIMITS = {
    "width": (256, 2048), "height": (256, 2048), "steps": (1, 150), "cfg": (1.0, 30.0), "seed": (-1, 2 ** 32 - 1),
    "count": (1, 64),
}
MAX_TEXT = 20000


class Works(object):
    """One NyxxWorks: its host, its library and its queue."""

    def __init__(self, host, folder=None):
        # type: (Host, Optional[str]) -> None
        self.host = host
        self.folder = folder or DATA_DIR
        self.library = Library(self.folder)
        self.queue = Queue(self._run, host.progress, host.interrupt)
        self._settings_file = os.path.join(self.folder, "settings.json")
        self._lock = threading.Lock()

    # ------------------------------------------------------------ the request

    def clean(self, given):
        # type: (Any) -> Dict[str, Any]
        """A request with every value usable: numbers in their limits, a sampler and a
        scheduler the host has. Sizes are multiples of 8."""
        given = given if isinstance(given, dict) else {}
        request = dict(DEFAULTS)
        for key in ("prompt", "negative"):
            if isinstance(given.get(key), str):
                request[key] = given[key][:MAX_TEXT]
        for key, (low, high) in LIMITS.items():
            value = given.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                continue
            value = max(low, min(high, value))
            request[key] = float(value) if key == "cfg" else int(round(value))
        for key in ("width", "height"):
            request[key] = max(LIMITS[key][0], int(round(request[key] / 8.0)) * 8)
        for key, names in (("sampler", self.host.samplers()), ("scheduler", self.host.schedulers())):
            if isinstance(given.get(key), str) and given[key] in names:
                request[key] = given[key]
            elif request[key] not in names:
                request[key] = names[0] if names else ""
        return request

    def settings(self):
        """The request of the last sheet, cleaned: what the form starts with."""
        try:
            with io.open(self._settings_file, encoding="utf-8") as handle:
                saved = json.load(handle)
        except (IOError, OSError, ValueError):
            saved = {}
        return self.clean(saved)

    def _remember(self, request):
        with self._lock:
            try:
                temp = self._settings_file + ".tmp"
                with io.open(temp, "w", encoding="utf-8") as handle:
                    handle.write(json.dumps(request, ensure_ascii=False, indent=2))
                os.replace(temp, self._settings_file)
            except (IOError, OSError):
                pass

    # ------------------------------------------------------------ jobs

    def _run(self, job):
        # type: (Job) -> None
        request = job.request

        def on_image(image, params, infotext):
            record = self.library.add(image, params, request["sheet"], infotext)
            job.pictures.append(record["id"])
            job.done += 1

        self.host.generate(request, job.total, on_image, lambda: job.stop)

    # ------------------------------------------------------------ answers

    def answer_options(self):
        return 200, {"host": self.host.name, "model": self.host.model(), "samplers": self.host.samplers(),
                     "schedulers": self.host.schedulers(), "defaults": self.clean({}), "settings": self.settings(),
                     "limits": dict((key, list(value)) for key, value in LIMITS.items())}

    def answer_sheet(self, body):
        """Ask for a sheet of pictures. A seed of -1 is settled here, so the sheet can be made again."""
        request = self.clean((body or {}).get("request"))
        if not request["prompt"].strip():
            return 400, {"error": "Write what the pictures should show."}
        self._remember(dict(request))
        if request["seed"] < 0:
            request["seed"] = random.randrange(0, 2 ** 31)
        count = request.pop("count")
        request["sheet"] = uuid.uuid4().hex
        return 200, {"job": self.queue.submit("sheet", request, count), "sheet": request["sheet"]}

    def answer_jobs(self, _body=None):
        return 200, {"jobs": self.queue.state()}

    def answer_cancel(self, body):
        job = self.queue.cancel(str((body or {}).get("job") or ""))
        if job is None:
            return 404, {"error": "There is no such job."}
        return 200, {"job": job}

    def answer_library(self, _body=None):
        return 200, {"sheets": self.library.sheets(), "tray": self.library.tray()}

    def answer_mark(self, body):
        body = body or {}
        record = self.library.mark(str(body.get("id") or ""), body)
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        return 200, {"picture": record, "tray": self.library.tray()}

    def image_file(self, picture_id, size):
        # type: (str, str) -> Optional[Tuple[str, str]]
        """(path, media type) of a picture, or None."""
        path = self.library.path(picture_id, thumb=(size == "thumb"))
        if path is None or not os.path.isfile(path):
            return None
        return path, "image/jpeg" if size == "thumb" else "image/png"


def ui_html(base=None):
    """The built page, with its relative asset addresses turned into addresses of the host.
    A fresh ?v= on each call keeps the browser from showing an old build."""
    with io.open(os.path.join(BASE_DIR, "ui", "dist", "index.html"), encoding="utf-8") as handle:
        html = handle.read()
    base = base or "/file=extensions/%s/ui/dist" % EXTENSION
    stamp = str(int(time.time()))

    def swap(match):
        return "%s=%s%s/%s?v=%s%s" % (match.group("attr"), match.group("q"), base, match.group("path")[2:],
                                       stamp, match.group("q"))

    return re.sub(r'(?P<attr>\b(?:src|href))=(?P<q>["\'])(?P<path>\./[^"\']+)(?P=q)', swap, html)


def register(app, host):
    """Add the routes to the FastAPI app of an A1111-family host. Returns the Works."""
    from fastapi import Request
    from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
    from starlette.concurrency import run_in_threadpool

    works = Works(host)

    def reply(answer):
        return JSONResponse(answer[1], status_code=answer[0], headers={"Cache-Control": "no-store"})

    async def body_of(request):
        try:
            body = await request.json()
        except Exception:
            body = None
        return body if isinstance(body, dict) else {}

    @app.get(PREFIX + "/ui")
    async def page():
        try:
            return HTMLResponse(ui_html(), headers={"Cache-Control": "no-store"})
        except (IOError, OSError):
            return HTMLResponse(MISSING_PAGE, status_code=500)

    @app.get(PREFIX + "/options")
    async def options():
        return reply(await run_in_threadpool(works.answer_options))

    @app.get(PREFIX + "/jobs")
    async def jobs():
        return reply(works.answer_jobs())

    @app.get(PREFIX + "/library")
    async def library():
        return reply(await run_in_threadpool(works.answer_library))

    @app.get(PREFIX + "/image/{picture_id}/{size}")
    async def image(picture_id: str, size: str):
        found = works.image_file(picture_id, size) if size in ("thumb", "full") else None
        if found is None:
            return reply((404, {"error": "unknown picture"}))
        # A picture never changes once made, so the browser may keep it.
        return FileResponse(found[0], media_type=found[1], headers={"Cache-Control": "max-age=31536000, immutable"})

    def add_post(path, function):
        async def route(request: Request):
            body = await body_of(request)
            return reply(await run_in_threadpool(function, body))
        app.add_api_route(PREFIX + path, route, methods=["POST"])

    for path, function in (("/sheet", works.answer_sheet), ("/jobs/cancel", works.answer_cancel),
                           ("/mark", works.answer_mark)):
        add_post(path, function)
    return works
