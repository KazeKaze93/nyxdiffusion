"""The page without a host: `python -m nyxdiffusion [port] [data folder] [folder of card packs] [folder of models]`.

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

    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8199
    if len(sys.argv) > 2:
        web.DATA_DIR = os.path.abspath(sys.argv[2])
    if len(sys.argv) > 3:
        web.STYLES_DIR = os.path.abspath(sys.argv[3])
    app = FastAPI()
    # A folder of models (checkpoints/, loras/, embeddings/) for the model index, where given.
    web.register(app, FakeHost(delay=0.4, models=os.path.abspath(sys.argv[4]) if len(sys.argv) > 4 else None))

    print("NyxDiffusion with the fake host: http://127.0.0.1:%d%s/ui" % (port, web.PREFIX))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
