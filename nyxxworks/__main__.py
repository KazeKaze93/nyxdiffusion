"""The page without a host: `python -m nyxxworks [port] [data folder] [folder of card packs]`.

Starts a small server with the fake host, which draws pictures instead of generating them.
For working on the page and for trying the queue and the library with no model loaded. Needs
fastapi and uvicorn; the venv of any A1111-family host has them.
"""
import os
import sys

from . import web
from .host import FakeHost


def main():
    import uvicorn
    from fastapi import FastAPI
    from fastapi.responses import FileResponse, JSONResponse

    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8199
    if len(sys.argv) > 2:
        web.DATA_DIR = os.path.abspath(sys.argv[2])
    if len(sys.argv) > 3:
        web.STYLES_DIR = os.path.abspath(sys.argv[3])
    app = FastAPI()
    web.register(app, FakeHost(delay=0.4))

    @app.get("/file={path:path}")  # what the A1111 family serves ui/dist through
    async def files(path: str):
        prefix = "extensions/%s/" % web.EXTENSION
        full = os.path.realpath(os.path.join(web.BASE_DIR, path[len(prefix):]))
        inside = full.startswith(os.path.realpath(web.BASE_DIR) + os.sep)
        if not path.startswith(prefix) or not inside or not os.path.isfile(full):
            return JSONResponse({"error": "no such file"}, status_code=404)
        return FileResponse(full)

    print("NyxxWorks with the fake host: http://127.0.0.1:%d%s/ui" % (port, web.PREFIX))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
