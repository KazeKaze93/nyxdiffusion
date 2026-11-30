"""ComfyUI entry point. A1111 / Forge / reForge load scripts/ instead and never import this.

NyxxWorks is a page of its own (ui/), not a set of nodes: this adds its routes to ComfyUI's
server and a way to open the page from ComfyUI's menu (comfy_web/).

Nothing here may stop ComfyUI from starting: if anything fails, its console says so and
ComfyUI goes on without NyxxWorks.
"""
import sys
import traceback

# The page script that adds "Open NyxxWorks" to ComfyUI's menu. The page's own files are
# served by a route (see web.register_aiohttp), not from this folder.
WEB_DIRECTORY = "./comfy_web"
NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

try:
    from server import PromptServer
except ImportError:  # imported outside ComfyUI
    PromptServer = None

if PromptServer is not None and getattr(PromptServer, "instance", None) is not None:
    try:
        from .nyxxworks import web
        from .nyxxworks.comfy import ComfyHost

        web.register_aiohttp(PromptServer.instance.routes, ComfyHost())
    except Exception:
        traceback.print_exc()
        print("NyxxWorks: could not add its routes; ComfyUI goes on without it.", file=sys.stderr)

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
