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

from PIL import Image

from . import axes
from .cards import Cards, csv_files
from .host import Host
from .jobs import Job, Queue
from .library import LETTERED, Library, clean_strokes, read_parameters, stroke_mask

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTENSION = os.path.basename(BASE_DIR)
PREFIX = "/nyxxworks"
DATA_DIR = os.path.join(BASE_DIR, "data")
STYLES_DIR = os.path.join(BASE_DIR, "styles")   # packs of cards put here by hand

MISSING_PAGE = ("<html><body style='font-family:sans-serif;background:#111;color:#ddd;padding:2em'>"
                "<h3>NyxxWorks: the page is not built</h3><p>ui/dist/index.html is missing. Reinstall the "
                "extension, or build the page with <code>npm run build</code> in the ui folder.</p></body></html>")

DEFAULTS = {
    "prompt": "", "negative": "", "width": 896, "height": 1152, "steps": 25, "cfg": 5.0, "sampler": "Euler a",
    "scheduler": "Automatic", "seed": -1, "count": 8, "model": "",
}
LIMITS = {
    "width": (256, 2048), "height": (256, 2048), "steps": (1, 150), "cfg": (1.0, 30.0), "seed": (-1, 2 ** 32 - 1),
    "count": (1, 64),
}
# Finishing a picked picture: enlarge it, then go over it with the model.
FINISH = {"scale": 1.5, "denoise": 0.4, "upscaler": ""}
FINISH_LIMITS = {"scale": (1.0, 4.0), "denoise": (0.05, 1.0)}
# Repainting a spot by a description: how strongly the model goes over it, and how many tries.
REPAINT = {"strength": 0.75, "count": 4}
REPAINT_LIMITS = {"strength": (0.2, 1.0), "count": (1, 8)}
VARIATION = (0.02, 1.0)   # how different "more like this" may be
VARIATION_DEFAULT = 0.25
MAX_TEXT = 20000
MAX_FINISH = 64           # pictures finished by one job
MAX_IMPORT = 64 * 1024 * 1024


class Works(object):
    """One NyxxWorks: its host, its library and its queue."""

    def __init__(self, host, folder=None, styles=None):
        # type: (Host, Optional[str], Optional[str]) -> None
        self.host = host
        self.folder = folder or DATA_DIR
        styles = styles or STYLES_DIR
        # The packs of NyxxWorks' own folder come before the host's.
        self.cards = Cards(lambda: csv_files(styles) + list(host.style_files()))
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
        # "" is the checkpoint the host has loaded; a name the host does not have is taken as that.
        if isinstance(given.get("model"), str) and given["model"] in self.host.models():
            request["model"] = given["model"]
        # The cards the request is put together from; those no pack has any more are left out.
        request["cards"] = self.cards.clean(given.get("cards"))
        return request

    def clean_finish(self, given):
        # type: (Any) -> Dict[str, Any]
        given = given if isinstance(given, dict) else {}
        how = dict(FINISH)
        for key, (low, high) in FINISH_LIMITS.items():
            value = given.get(key)
            if not isinstance(value, bool) and isinstance(value, (int, float)) and value == value:
                how[key] = round(max(low, min(high, float(value))), 3)
        names = self.host.upscalers()
        how["upscaler"] = given["upscaler"] if isinstance(given.get("upscaler"), str) and given["upscaler"] in names \
            else (names[0] if names else "")
        return how

    def _saved(self):
        try:
            with io.open(self._settings_file, encoding="utf-8") as handle:
                saved = json.load(handle)
            return saved if isinstance(saved, dict) else {}
        except (IOError, OSError, ValueError):
            return {}

    def settings(self):
        """The request of the last sheet, cleaned: what the form starts with."""
        return self.clean(self._saved())

    def finish_settings(self):
        """How the last pictures were finished, cleaned."""
        return self.clean_finish(self._saved().get("finish"))

    def _remember(self, request=None, finish=None):
        """Keep the last request or the last way of finishing; the other one stays as it was."""
        with self._lock:
            saved = self._saved()
            kept = saved.get("finish")
            if request is not None:
                saved = dict(request)
                if kept is not None:
                    saved["finish"] = kept
            if finish is not None:
                saved["finish"] = dict(finish)
            try:
                temp = self._settings_file + ".tmp"
                with io.open(temp, "w", encoding="utf-8") as handle:
                    handle.write(json.dumps(saved, ensure_ascii=False, indent=2))
                os.replace(temp, self._settings_file)
            except (IOError, OSError):
                pass

    # ------------------------------------------------------------ jobs

    def _run(self, job):
        # type: (Job) -> None
        if job.kind == "finish":
            return self._run_finish(job)
        if job.kind == "repaint":
            return self._run_repaint(job)
        request = job.request

        def on_image(image, params, infotext):
            record = self.library.add(image, params, request["sheet"], infotext, parent=request.get("parent"))
            job.pictures.append(record["id"])
            job.done += 1

        if job.kind == "matrix":
            # A sheet with axes: one picture for each cell, each with a request of its own.
            for cell in request["cells"]:
                if job.stop:
                    return
                self.host.generate(cell, 1, on_image, lambda: job.stop)
            return
        self.host.generate(request, job.total, on_image, lambda: job.stop)

    def _run_finish(self, job):
        # type: (Job) -> None
        how = job.request["how"]
        for picture_id in job.request["ids"]:
            if job.stop:
                return
            record = self.library.get(picture_id)
            image = self.library.open(picture_id)
            if record is None or image is None:
                job.done += 1  # deleted since it was asked for: nothing to finish
                continue
            out, infotext = self.host.finish(image, record["params"], how)
            if job.stop:
                return  # given up half-way: not kept
            final = self.library.add(out, dict(record["params"], finish=how), record["sheet"], infotext,
                                     parent=picture_id, kind="final")
            # A finished picture goes on to the next station.
            self.library.mark(picture_id, {"station": "fix"})
            job.pictures.append(final["id"])
            job.done += 1

    # ------------------------------------------------------------ answers

    def answer_options(self):
        host = self.host
        return 200, {"host": host.name, "model": host.model(), "models": host.models(), "loras": host.loras(),
                     "samplers": host.samplers(), "schedulers": host.schedulers(), "upscalers": host.upscalers(),
                     "defaults": self.clean({}), "settings": self.settings(), "finish": self.finish_settings(),
                     "limits": dict((key, list(value)) for key, value in LIMITS.items()),
                     "variation": {"min": VARIATION[0], "max": VARIATION[1], "default": VARIATION_DEFAULT},
                     "repaint": dict(REPAINT, limits=dict((key, list(value)) for key, value in REPAINT_LIMITS.items())),
                     "axes": {"values": axes.MAX_VALUES, "cells": axes.MAX_CELLS}}

    def answer_sheet(self, body):
        """Ask for a sheet of pictures. A seed of -1 is settled here, so the sheet can be made again.

        With body["like"] = {"id", "strength", "count"} the sheet is of pictures like that one:
        its prompt and settings, its seed, and a variation seed for each."""
        body = body or {}
        like = body.get("like") if isinstance(body.get("like"), dict) else None
        if like is not None:
            base = self.library.get(str(like.get("id") or ""))
            if base is None:
                return 404, {"error": "That picture is not in the library."}
            request = self.clean(dict(base["params"], count=like.get("count", 8)))
            if request["seed"] < 0:
                return 400, {"error": "That picture does not say what seed it was made with."}
            strength = like.get("strength")
            if isinstance(strength, bool) or not isinstance(strength, (int, float)) or strength != strength:
                strength = VARIATION_DEFAULT
            request["variation"] = round(max(VARIATION[0], min(VARIATION[1], float(strength))), 3)
            request["subseed"] = random.randrange(0, 2 ** 31)
            request["parent"] = base["id"]
        else:
            request = self.clean(body.get("request"))
            composed = self.cards.compose(request["prompt"], request["negative"], request["cards"])
            if not composed["prompt"].strip():
                return 400, {"error": "Write what the pictures should show, or choose cards that say it."}
            # What is remembered for the form is the text as written and the cards beside it;
            # what the pictures are made with, and what they say of themselves, is the two put
            # together. The cards stay named on each picture.
            self._remember(request=request)
            request["prompt"], request["negative"] = composed["prompt"][:MAX_TEXT], composed["negative"][:MAX_TEXT]
            if request["seed"] < 0:
                request["seed"] = random.randrange(0, 2 ** 31)
        count = request.pop("count")
        request["sheet"] = uuid.uuid4().hex
        return 200, {"job": self.queue.submit("like" if like is not None else "sheet", request, count),
                     "sheet": request["sheet"]}

    def answer_matrix(self, body):
        """Ask for a sheet varied along axes: body["request"] as for a plain sheet, body["x"]
        and body["y"] the axes (see axes.clean_axis); "y" may be left out. Every picture has
        the seed of the request; how many there are is what the axes give, not "count"."""
        body = body or {}
        request = self.clean(body.get("request"))
        limits, samplers = LIMITS, self.host.samplers()

        def card_of(pick):
            return self.cards.get(pick["source"], pick["name"])

        x = axes.clean_axis(body.get("x"), request, card_of, limits, samplers)
        y = axes.clean_axis(body.get("y"), request, card_of, limits, samplers)
        if x is None and y is not None:
            x, y = y, None
        if x is None:
            return 400, {"error": "Give an axis at least one value."}
        if y is not None and (x["kind"], x["name"]) == (y["kind"], y["name"]):
            return 400, {"error": "The two axes are the same thing. Change one of them."}
        total = len(x["values"]) * (len(y["values"]) if y is not None else 1)
        if total > axes.MAX_CELLS:
            return 400, {"error": "That is %d pictures; a sheet with axes has %d at most." % (total, axes.MAX_CELLS)}
        self._remember(request=request)
        if request["seed"] < 0:
            request["seed"] = random.randrange(0, 2 ** 31)
        request.pop("count")
        request["sheet"] = uuid.uuid4().hex
        cells = axes.cells(request, x, y, card_of, self.cards.compose)
        if any(not cell["prompt"].strip() for cell in cells):
            return 400, {"error": "Write what the pictures should show, or choose cards that say it."}
        return 200, {"job": self.queue.submit("matrix", {"sheet": request["sheet"], "cells": cells}, len(cells)),
                     "sheet": request["sheet"]}

    def answer_cards(self, _body=None):
        """The packs of cards with their categories."""
        packs = self.cards.packs()
        return 200, {"packs": packs, "total": sum(pack["count"] for pack in packs)}

    def answer_cards_find(self, query):
        """Cards of a pack and a category that match a search: query["source"], ["category"],
        ["q"], ["offset"]; each may be left out."""
        query = query or {}
        try:
            offset = int(query.get("offset") or 0)
        except (TypeError, ValueError):
            offset = 0
        return 200, self.cards.find(str(query.get("source") or ""), str(query.get("category") or ""),
                                    str(query.get("q") or "")[:200], offset)

    def answer_compose(self, body):
        """What a text and cards give together, to show before a sheet is asked for:
        body["prompt"], body["negative"], body["cards"]."""
        body = body or {}
        text = body.get("prompt") if isinstance(body.get("prompt"), str) else ""
        negative = body.get("negative") if isinstance(body.get("negative"), str) else ""
        return 200, self.cards.compose(text[:MAX_TEXT], negative[:MAX_TEXT], body.get("cards"))

    def answer_finish(self, body):
        """Finish pictures from the pictures themselves: body["ids"], body["how"]."""
        body = body or {}
        ids = []
        for picture_id in body.get("ids") if isinstance(body.get("ids"), list) else []:
            record = self.library.get(str(picture_id))
            if record is not None and record.get("kind", "draft") == "draft" and record["id"] not in ids:
                ids.append(record["id"])
        if not ids:
            return 400, {"error": "Pick the pictures to finish first."}
        how = self.clean_finish(body.get("how"))
        self._remember(finish=how)
        return 200, {"job": self.queue.submit("finish", {"ids": ids[:MAX_FINISH], "how": how}, len(ids[:MAX_FINISH]))}

    def answer_import(self, data, name=""):
        """Take a picture from outside into the library as a sheet of one, and read out of it
        how it was made. Answers with the picture and with the request its parameters give."""
        if not data:
            return 400, {"error": "no image"}
        if len(data) > MAX_IMPORT:
            return 400, {"error": "That file is too large."}
        try:
            image = Image.open(io.BytesIO(data))
            image.load()
        except Exception:
            return 400, {"error": "That file is not a picture."}
        text = image.info.get("parameters") if isinstance(image.info, dict) else None
        found = read_parameters(text) if isinstance(text, str) and text.strip() else {}
        found.setdefault("width", image.width)
        found.setdefault("height", image.height)
        request = self.clean(dict(found, count=self.settings()["count"]))
        if "seed" not in found:
            request["seed"] = -1
        params = dict((key, request[key]) for key in request if key != "count")
        params["model"] = str(found.get("model") or "")
        params["imported"] = str(name or "")[:200]
        record = self.library.add(image, params, uuid.uuid4().hex, text if isinstance(text, str) else "")
        return 200, {"picture": record, "request": request, "read": bool(found.get("prompt") or "steps" in found)}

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

    def answer_keep(self, body, take):
        """Keep what a tool made of a picture: body["session"] is the tool's own name for its
        work, body["id"] the picked picture it was opened for. take(session) gives the tool's
        result as an image, or None. The result stands in the tray for that picture, like a
        finished one, and the picture goes on to the next station: to Letter after a tool of
        Fix, and past the last built station after Letter."""
        body = body or {}
        record = self.library.get(str(body.get("id") or ""))
        if record is None or record.get("kind", "draft") != "draft":
            return 404, {"error": "That picture is not in the library."}
        image = take(str(body.get("session") or ""))
        if image is None:
            return 404, {"error": "The tool no longer has that picture. Open it again."}
        info = image.info if isinstance(getattr(image, "info", None), dict) else {}
        text = info.get("parameters") if isinstance(info.get("parameters"), str) else ""
        tool = str(body.get("tool") or "tool")[:40]
        final = self.library.add(image, dict(record["params"], fixed=tool), record["sheet"], text,
                                 parent=record["id"], kind="final")
        self.library.mark(record["id"], {"station": "done" if tool == LETTERED else "letter"})
        return 200, {"picture": final, "tray": self.library.tray()}

    def answer_repaint(self, body):
        """Repaint a spot of a picked picture by a description: body["id"] the picked picture,
        body["strokes"] the brush strokes over the spot, in the pixels of its newest version,
        body["prompt"] what should be there. Makes body["count"] variants; none of them
        stands in the tray until one is chosen (answer_promote)."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        source = self.library.latest(picture_id)
        record = self.library.get(source) if source else None
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        prompt = body.get("prompt") if isinstance(body.get("prompt"), str) else ""
        if not prompt.strip():
            return 400, {"error": "Write what should be there."}
        strokes = clean_strokes(body.get("strokes"), record["width"], record["height"])
        if not strokes:
            return 400, {"error": "Paint over the spot first."}

        def number(key, default, low, high, whole=False):
            value = body.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                value = default
            value = max(low, min(high, value))
            return int(round(value)) if whole else round(float(value), 3)

        seed = number("seed", -1, -1, 2 ** 32 - 1, whole=True)
        request = {"picture": picture_id, "source": source, "strokes": strokes, "prompt": prompt[:MAX_TEXT],
                   "strength": number("strength", REPAINT["strength"], *REPAINT_LIMITS["strength"]),
                   "seed": seed if seed >= 0 else random.randrange(0, 2 ** 31)}
        # The variants of an earlier try that were not chosen make way for the new ones.
        self.library.drop_variants(picture_id)
        count = number("count", REPAINT["count"], *REPAINT_LIMITS["count"], whole=True)
        return 200, {"job": self.queue.submit("repaint", request, count)}

    def _run_repaint(self, job):
        # type: (Job) -> None
        request = job.request
        record = self.library.get(request["source"])
        image = self.library.open(request["source"])
        if record is None or image is None:
            raise RuntimeError("The picture is gone from the library.")
        mask = stroke_mask(image.size, request["strokes"])
        for index in range(job.total):
            if job.stop:
                return
            how = {"prompt": request["prompt"], "strength": request["strength"], "seed": request["seed"] + index}
            out, infotext = self.host.repaint(image, mask, record["params"], how)
            if job.stop:
                return  # given up half-way: not kept
            variant = self.library.add(out, dict(record["params"], repaint=how), record["sheet"], infotext,
                                       parent=request["picture"], kind="variant")
            job.pictures.append(variant["id"])
            job.done += 1

    def answer_promote(self, body):
        """A variant of a tool chosen: body["variant"] becomes the newest version of the
        picked picture body["id"], and the picture goes on to the next station."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        final = self.library.promote(str(body.get("variant") or ""), picture_id)
        if final is None:
            return 404, {"error": "That variant is no longer there. Make the variants again."}
        self.library.mark(picture_id, {"station": "letter"})
        return 200, {"picture": final, "tray": self.library.tray()}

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

    @app.get(PREFIX + "/cards")
    async def cards():
        return reply(await run_in_threadpool(works.answer_cards))

    @app.get(PREFIX + "/cards/find")
    async def cards_find(source: str = "", category: str = "", q: str = "", offset: int = 0):
        query = {"source": source, "category": category, "q": q, "offset": offset}
        return reply(await run_in_threadpool(works.answer_cards_find, query))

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
                           ("/mark", works.answer_mark), ("/finish", works.answer_finish),
                           ("/fix/repaint", works.answer_repaint), ("/fix/promote", works.answer_promote),
                           ("/cards/compose", works.answer_compose), ("/matrix", works.answer_matrix)):
        add_post(path, function)

    @app.post(PREFIX + "/import")
    async def take_in(request: Request, name: str = ""):
        data = await request.body()
        return reply(await run_in_threadpool(works.answer_import, data, name))

    tools = {"anatomy": attach_anatomy(app, host, works.folder), "text": attach_textfix(app, host, works.folder),
             "letter": attach_lettering(app, works.folder)}

    @app.post(PREFIX + "/fix/keep")
    async def keep(request: Request):
        body = await body_of(request)
        tool = tools.get(str(body.get("tool") or ""))
        if tool is None:
            return reply((400, {"error": "There is no such tool."}))
        return reply(await run_in_threadpool(works.answer_keep, body, tool.result_image))

    return works


def attach_lettering(app, folder):
    """Add the routes of the Letter station under NyxxWorks' own address and point the tool at
    NyxxWorks' folders: its settings in the data folder, its fonts in fonts/ of NyxxWorks.

    The copy of sd-comic-lettering is not edited. Its own register() writes its routes under
    its own address, where an installed sd-comic-lettering has them already, so it is not
    called: the routes are made here, each answered by the tool's own function. The tool needs
    no model, so it asks nothing of the host. Returns the tool's web module."""
    from fastapi import Request
    from fastapi.responses import FileResponse, JSONResponse, Response
    from starlette.concurrency import run_in_threadpool

    from .tools.lettering import fonts
    from .tools.lettering import web as lettering

    prefix = PREFIX + "/letter"
    lettering.SETTINGS_FILE = os.path.join(folder, "letter-settings.json")
    lettering.BASE_DIR = BASE_DIR
    fonts.FONTS_DIR = os.path.join(BASE_DIR, "fonts")
    fonts.BUNDLED_DIR = os.path.join(fonts.FONTS_DIR, "bundled")
    os.makedirs(folder, exist_ok=True)

    def reply(answer):
        return JSONResponse(answer[1], status_code=answer[0], headers={"Cache-Control": "no-store"})

    async def body_of(request):
        try:
            body = await request.json()
        except Exception:
            body = None
        return body if isinstance(body, dict) else {}

    @app.get(prefix + "/options")
    async def options():
        return reply((200, await run_in_threadpool(lettering.options_payload)))

    @app.get(prefix + "/font")
    async def font(name: str = ""):
        path = lettering.list_fonts().get(name)
        if not path or not os.path.isfile(path):
            return reply((404, {"error": "unknown font"}))
        return FileResponse(path, headers={"Cache-Control": "max-age=86400"})

    @app.post(prefix + "/settings")
    async def settings(request: Request):
        return reply(await run_in_threadpool(lettering.answer_settings, await body_of(request)))

    @app.post(prefix + "/session")
    async def upload(request: Request, name: str = ""):
        data = await request.body()
        return reply(await run_in_threadpool(lettering.answer_upload, data, name))

    @app.get(prefix + "/image/{session_id}/{which}")
    async def image_bytes(session_id: str, which: str):
        session = lettering.get_session(session_id)
        if session is None or which not in ("original", "result"):
            return reply((404, {"error": "unknown image"}))
        data = await run_in_threadpool(lettering.session_png, session, which)
        return Response(data, media_type="image/png", headers={"Cache-Control": "no-store"})

    @app.post(prefix + "/render")
    async def render(request: Request):
        return reply(await run_in_threadpool(lettering.answer_render, await body_of(request)))

    return lettering


def attach_textfix(app, host, folder):
    """Add the routes of the text tool under NyxxWorks' own address and point the tool at
    NyxxWorks' folders: its settings and presets in the data folder, its fonts in fonts/ of
    NyxxWorks. As with the anatomy tool, the copy of sd-text-fix is not edited; these are
    module values set before its routes are made. Returns the tool's web module."""
    from .tools.textfix import fonts
    from .tools.textfix import web as textfix

    textfix.PREFIX = PREFIX + "/text"
    textfix.SETTINGS_FILE = os.path.join(folder, "text-settings.json")
    textfix.PRESETS_FILE = os.path.join(folder, "text-presets.json")
    textfix.BASE_DIR = BASE_DIR
    fonts.FONTS_DIR = os.path.join(BASE_DIR, "fonts")
    fonts.BUNDLED_DIR = os.path.join(fonts.FONTS_DIR, "bundled")
    os.makedirs(folder, exist_ok=True)
    textfix.register(app, host.text() or textfix.Host())
    return textfix


def attach_anatomy(app, host, folder):
    """Add the routes of the anatomy tool under NyxxWorks' own address and point the tool at
    NyxxWorks' data folder. The tool is a copy of sd-anatomy-fix that is not edited: its
    address and its settings file are module values, set here before its routes are made, so
    it never shares them with an installed sd-anatomy-fix. Returns the tool's web module."""
    from .tools.anatomy import web as anatomy

    anatomy.PREFIX = PREFIX + "/anatomy"
    anatomy.SETTINGS_FILE = os.path.join(folder, "anatomy-settings.json")
    anatomy.BASE_DIR = BASE_DIR
    os.makedirs(folder, exist_ok=True)
    anatomy.register(app, host.anatomy() or anatomy.Host())
    return anatomy
