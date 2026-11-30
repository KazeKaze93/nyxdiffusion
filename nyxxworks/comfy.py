"""ComfyUI as the host.

What this module asks of ComfyUI it imports inside the functions that need it, so the module
itself can be imported anywhere (the tests do).

So far the host only says what ComfyUI has: checkpoints, LoRAs, samplers, upscalers, packs of
cards. With that the page opens in ComfyUI and everything that needs no model works there:
the library, Compose, Letter, recipes, statistics. Making pictures is not built yet.
"""
import os
from typing import List

from .host import Host

NOT_YET = "Making pictures is not built for ComfyUI yet. The library, Compose, Letter, recipes and statistics work."
PIXEL_UPSCALERS = ["Lanczos", "Bicubic", "Nearest"]


def _files(kind):
    # type: (str) -> List[str]
    try:
        import folder_paths
        return list(folder_paths.get_filename_list(kind))
    except Exception:
        return []


class ComfyHost(Host):
    name = "comfyui"

    def model(self):
        # ComfyUI has no checkpoint that is "the loaded one": each workflow names its own.
        return ""

    def models(self):
        return sorted(_files("checkpoints"), key=str.lower)

    def loras(self):
        # By the name a LoRA is called by in a prompt, <lora:NAME:1>: the file without its
        # folder and ending, as in the A1111 family.
        names = set(os.path.splitext(os.path.basename(name.replace("\\", "/")))[0] for name in _files("loras"))
        return sorted(names, key=str.lower)

    def samplers(self):
        try:
            import comfy.samplers
            return list(comfy.samplers.KSampler.SAMPLERS)
        except Exception:
            return []

    def schedulers(self):
        try:
            import comfy.samplers
            return list(comfy.samplers.KSampler.SCHEDULERS)
        except Exception:
            return []

    def upscalers(self):
        return PIXEL_UPSCALERS + sorted(_files("upscale_models"), key=str.lower)

    def style_files(self):
        """The packs of the ComfyUI Style Grid, when it is installed beside NyxxWorks: its own
        packs and the ones taken in, not its samples. ComfyUI itself has no styles file."""
        try:
            import folder_paths
            roots = folder_paths.get_folder_paths("custom_nodes")
        except Exception:
            return []
        found = []
        for root in roots:
            for part in ("data", "imports"):
                folder = os.path.join(root, "sd-comfyui-style-organizer", part)
                if os.path.isdir(folder):
                    found.extend(os.path.join(folder, name) for name in sorted(os.listdir(folder))
                                 if name.lower().endswith(".csv"))
        return found

    def generate(self, request, count, on_image, stopped):
        raise RuntimeError(NOT_YET)

    def finish(self, image, params, how):
        raise RuntimeError(NOT_YET)

    def repaint(self, image, mask, params, how):
        raise RuntimeError(NOT_YET)
