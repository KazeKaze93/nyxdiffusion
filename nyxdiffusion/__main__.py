"""The engine with the fake host: `python -m nyxdiffusion [port] [data folder] [folder of card packs] [folder of models]`.

Starts the engine's aiohttp application with the fake host, which draws pictures instead of
generating them: for working on the page and for the end-to-end tests, with no model and no
GPU. Needs aiohttp and Pillow. The page is the app's server's: run `nyxd-serve --worker PORT`
(app/server) in front of it, as ui/e2e/serve.mjs does.
"""
import os
import sys

from . import web
from .host import FakeHost


def main():
    from aiohttp import web as aio

    from .engine import application

    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8199
    if len(sys.argv) > 2:
        web.DATA_DIR = os.path.abspath(sys.argv[2])
    if len(sys.argv) > 3:
        web.STYLES_DIR = os.path.abspath(sys.argv[3])
    # A folder of models (checkpoints/, loras/, embeddings/) for the model index, where given.
    host = FakeHost(delay=0.4, models=os.path.abspath(sys.argv[4]) if len(sys.argv) > 4 else None)
    print("NyxDiffusion's engine with the fake host on port %d" % port, flush=True)
    aio.run_app(application(host), host="127.0.0.1", port=port, print=None)


if __name__ == "__main__":
    main()
