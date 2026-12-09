"""ComfyUI entry point. A1111 / Forge / reForge load scripts/ instead and never import this.

NyxDiffusion is a page of its own (ui/), not a set of nodes: this adds its routes to ComfyUI's
server, a way to open the page from ComfyUI's menu (comfy_web/), and the one node its passes
run through in ComfyUI's queue.

Nothing here may stop ComfyUI from starting: if anything fails, its console says so and
ComfyUI goes on without NyxDiffusion.
"""
import sys
import traceback

# The page script that adds "Open NyxDiffusion" to ComfyUI's menu. The page's own files are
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
        from .nyxdiffusion import comfy, web

        # One node, for NyxDiffusion's own use: what its passes run through in ComfyUI's queue.
        NODE_CLASS_MAPPINGS = dict(comfy.NODE_CLASS_MAPPINGS)
        NODE_DISPLAY_NAME_MAPPINGS = dict(comfy.NODE_DISPLAY_NAME_MAPPINGS)
        web.register_aiohttp(PromptServer.instance.routes, comfy.ComfyHost())
    except Exception:
        traceback.print_exc()
        print("NyxDiffusion: could not add its routes; ComfyUI goes on without it.", file=sys.stderr)

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
