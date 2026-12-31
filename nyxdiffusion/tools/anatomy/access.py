"""Who asks: the host's own login, and whether a request comes from the page on this computer."""
import re

FORWARDED = ("x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip", "cf-connecting-ip")
WITH_FOLDER = ("path", "folder", "output", "edit")  # what an answer names a file or a folder in
QUOTED = re.compile(r"""(['"])(?:[A-Za-z]:|[\\/])[^'"]*[\\/]([^'"\\/]*)\1""")  # a path as an OSError tells it


def _name(host):
    host = str(host or "").strip().lower()
    if host.startswith("["):
        return host[1:].split("]")[0]
    return host.split(":")[0] if host.count(":") < 2 else host


def is_local(name):
    # type: (object) -> bool
    name = _name(name)
    name = name[7:] if name.startswith("::ffff:") else name
    return name in ("localhost", "::1") or re.match(r"^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$", name) is not None


def from_here(client, headers):
    """Whether a request comes from this computer and from the host's own page: not through a tunnel
    or a proxy, not under a foreign name, not from another site open in the same browser."""
    host = headers.get("host") or ""
    if not is_local(client) or not is_local(host) or any(headers.get(name) for name in FORWARDED):
        return False
    origin = headers.get("origin")
    if origin and origin.split("://")[-1].lower() != host.lower():
        return False
    return headers.get("sec-fetch-site") not in ("cross-site", "same-site")


def bare(value, key=""):
    """An answer for somebody elsewhere: files by their names, without the folders of this computer."""
    if isinstance(value, dict):
        return {name: bare(inner, name) for name, inner in value.items()}
    if isinstance(value, (list, tuple)):
        return [bare(inner, key) for inner in value]
    if not isinstance(value, str):
        return value
    if key in WITH_FOLDER or key == "files":
        return re.split(r"[\\/]", value)[-1]
    return QUOTED.sub(r"\1\2\1", value) if key in ("error", "warning", "warnings") else value


def logged_in(app, cookies):
    """Whether the host lets this request in. Gradio asks its login (--gradio-auth) on its own
    addresses only, so the editor's ask for the same cookie."""
    if getattr(app, "auth", None) is None:
        return True
    tokens = getattr(app, "tokens", None) or {}
    names = [name for name in cookies if name.startswith("access-token")]
    return any(tokens.get(cookies[name]) is not None for name in names)


def guarded(app):
    """A router for the editor's addresses that answers only those the host has let in."""
    from fastapi import APIRouter
    from fastapi.responses import JSONResponse
    from fastapi.routing import APIRoute

    class Route(APIRoute):
        def get_route_handler(self):
            answer = super().get_route_handler()

            async def asked(request):
                if not logged_in(app, request.cookies):
                    return JSONResponse({"error": "Log in to the WebUI first."}, status_code=401)
                return await answer(request)

            return asked

    return APIRouter(route_class=Route)
