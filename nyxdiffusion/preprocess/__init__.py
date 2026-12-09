"""The ControlNet preprocessors of the own engine, copied from comfyui_controlnet_aux.

What is here, and only that: DWPose (poses), Lineart standard, Anime lineart, Depth Anything V2
and Tile. node_wrappers/ and src/ are that pack's own files (Apache-2.0, LICENSE.txt), changed
in one place: their download helpers (src/custom_controlnet_aux/util.py) refuse to download.
ComfyUI's own Canny is the core's (comfy_extras).

register() adds a node to the core's table under the name the pack gives it, so nyxdiffusion.comfy
finds it as it finds the pack's node inside ComfyUI. A node whose model files are not on disk is
not added, and a choice of model files keeps only those that are: nothing is ever downloaded.
Imported by the own engine only (nyxdiffusion/engine.py), never inside ComfyUI, where the pack
itself has these names.
"""
import os
import sys
from typing import Dict, List

HERE = os.path.dirname(os.path.abspath(__file__))
# The pack's own folder of models, inside a ComfyUI install, where it downloads them to.
PACK = "comfyui_controlnet_aux"
DWPOSE = (("yzd-v/DWPose", "yolox_l.onnx"), ("hr16/DWPose-TorchScript-BatchSize5", "dw-ll_ucoco_384_bs5.torchscript.pt"))
ANIME = ("lllyasviel/Annotators", "netG.pth")


def model_folder(custom_nodes):
    # type: (List[str]) -> str
    """The pack's ckpts folder in the first of these custom_nodes folders that has it, or ""."""
    for root in custom_nodes:
        folder = os.path.join(root, PACK, "ckpts")
        if os.path.isdir(folder):
            return folder
    return ""


def has(ckpts, repo, name):
    # type: (str, str, str) -> bool
    return bool(ckpts) and os.path.isfile(os.path.join(ckpts, *repo.split("/"), name))


def register(mappings, ckpts):
    # type: (Dict[str, object], str) -> List[str]
    """Add the copied nodes whose models are on disk to mappings. Returns the names added."""
    os.environ["AUX_ANNOTATOR_CKPTS_PATH"] = ckpts or os.path.join(HERE, "ckpts")
    os.environ.setdefault("AUX_USE_SYMLINKS", "False")
    src = os.path.join(HERE, "src")
    if src not in sys.path:
        sys.path.insert(0, src)  # the pack's sources import themselves as custom_controlnet_aux
    from .node_wrappers import depth_anything_v2, dwpose, lineart_anime, lineart_standard, tile

    added = {}  # type: Dict[str, object]
    added.update(lineart_standard.NODE_CLASS_MAPPINGS)
    added.update(tile.NODE_CLASS_MAPPINGS)
    if all(has(ckpts, repo, name) for repo, name in DWPOSE):
        added["DWPreprocessor"] = dwpose.NODE_CLASS_MAPPINGS["DWPreprocessor"]
    if has(ckpts, *ANIME):
        added.update(lineart_anime.NODE_CLASS_MAPPINGS)
    depth = _depth_on_disk(depth_anything_v2.NODE_CLASS_MAPPINGS["DepthAnythingV2Preprocessor"], ckpts)
    if depth is not None:
        added["DepthAnythingV2Preprocessor"] = depth
    mappings.update(added)
    return sorted(added)


def _depth_on_disk(node, ckpts):
    """Depth Anything V2 with the choice of its model files cut to those on disk, the pack's
    default when it is one of them, else the first; None when there is none."""
    from custom_controlnet_aux.util import DEPTH_ANYTHING_V2_MODEL_NAME_DICT as REPOS

    inputs = node.INPUT_TYPES()
    group = "required" if "ckpt_name" in (inputs.get("required") or {}) else "optional"
    spec = inputs[group]["ckpt_name"]
    present = [name for name in spec[0] if has(ckpts, REPOS.get(name, ""), name)]
    if not present:
        return None
    default = spec[1].get("default") if len(spec) > 1 else None
    chosen = default if default in present else present[0]

    class OnDisk(node):
        @classmethod
        def INPUT_TYPES(cls):
            made = node.INPUT_TYPES()
            made[group]["ckpt_name"] = (present, dict(spec[1] if len(spec) > 1 else {}, default=chosen))
            return made

    OnDisk.__name__ = node.__name__
    return OnDisk
