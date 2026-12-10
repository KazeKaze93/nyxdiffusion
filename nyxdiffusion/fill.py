"""A spot filled from what is around it, before a light pass of the model takes the seams away:
the brush that takes a thing away (Repaint's "Take it away").

LaMa (big-lama, as lama-cleaner and comfyui-inpaint-nodes have it) when its file is on disk,
else OpenCV's own inpainting (Telea), which every host has. Nothing is ever downloaded."""
import glob
import os
from typing import Any, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageFilter

# Folders beside the host's model folders where LaMa may be (comfyui-inpaint-nodes keeps it in
# models/inpaint), and in the data folder.
FOLDERS = ("inpaint", "LaMa", "lama")
EXTENSIONS = (".pt", ".pth", ".ckpt", ".safetensors")
# LaMa sees the spot with this much of the picture around it, at most this many pixels long.
MARGIN = 0.5
LONGEST = 1024
# The fill goes into the picture over this soft edge, beyond the spot by as much.
EDGE = 6


def folders_of(model_folders, data_dir):
    # type: (Any, str) -> List[str]
    """Where LaMa may be: "inpaint", "LaMa" or "lama" beside each of the host's model folders,
    by their real path, and "lama" in the data folder."""
    found = []  # type: List[str]
    for paths in (model_folders or {}).values():
        for path in paths or []:
            for name in FOLDERS:
                beside = os.path.join(os.path.dirname(os.path.realpath(path)), name)
                if beside not in found:
                    found.append(beside)
    found.append(os.path.join(data_dir, "lama"))
    return found


def find_lama(folders):
    # type: (List[str]) -> str
    """The LaMa file of the first of these folders that has one ("lama" in its name), or ""."""
    for folder in folders:
        if not os.path.isdir(folder):
            continue
        hits = sorted(path for path in glob.glob(os.path.join(folder, "*"))
                      if os.path.isfile(path) and "lama" in os.path.basename(path).lower()
                      and os.path.splitext(path)[1].lower() in EXTENSIONS)
        if hits:
            return hits[0]
    return ""


def box_of(mask, margin=MARGIN):
    # type: (Image.Image, float) -> Optional[Tuple[int, int, int, int]]
    """The part of the picture LaMa sees: the spot's box grown by `margin` of its longer side
    (64 pixels at least) on each side, inside the picture; None for an empty spot."""
    box = mask.getbbox()
    if box is None:
        return None
    left, top, right, bottom = box
    grow = max(64, int(round(max(right - left, bottom - top) * margin)))
    return (max(0, left - grow), max(0, top - grow), min(mask.width, right + grow), min(mask.height, bottom + grow))


def context_padding(mask, square=512):
    # type: (Image.Image, int) -> int
    """How much of the picture around the spot the light pass sees: as much as the spot is
    long, and enough for a square of `square` pixels (128 at least). With Repaint's usual 64 a
    small spot is enlarged so far that the model draws a new thing into the empty place."""
    box = mask.getbbox()
    if box is None:
        return 64
    longer = max(box[2] - box[0], box[3] - box[1])
    return int(max(128, longer, (square - longer) // 2))


def opencv_fill(image, mask):
    # type: (Image.Image, Image.Image) -> Image.Image
    """The spot filled by OpenCV's Telea inpainting: smooth, with no new detail."""
    import cv2

    spot = (np.asarray(mask.convert("L")) > 127).astype(np.uint8) * 255
    spot = cv2.dilate(spot, np.ones((5, 5), np.uint8))
    size = cv2.countNonZero(spot)
    radius = int(max(3, min(15, (size ** 0.5) / 20)))
    filled = cv2.inpaint(np.asarray(image.convert("RGB"))[:, :, ::-1].copy(), spot, radius, cv2.INPAINT_TELEA)
    return Image.fromarray(filled[:, :, ::-1].copy())


class Lama(object):
    """LaMa loaded once and kept on the CPU between fills; on the graphics card only while it works."""

    def __init__(self, path, make_room=None):
        # type: (str, Any) -> None
        self.path = path
        self.make_room = make_room
        self._model = None  # type: Any

    def _load(self):
        # type: () -> Any
        import torch

        if self._model is None:
            try:
                # big-lama.pt is TorchScript, as lama-cleaner made it.
                model = torch.jit.load(self.path, map_location="cpu")
            except Exception:
                # Else a state dict that spandrel knows as LaMa.
                from spandrel import ModelLoader

                model = ModelLoader(device="cpu").load_from_file(self.path).model
            self._model = model.eval()
        return self._model

    def _device(self):
        # type: () -> Any
        import torch

        try:
            import comfy.model_management as memory

            return memory.get_torch_device()
        except Exception:
            return torch.device("cuda" if torch.cuda.is_available() else "cpu")

    def fill(self, image, mask):
        # type: (Image.Image, Image.Image) -> Image.Image
        import torch

        box = box_of(mask)
        if box is None:
            return image.copy()
        crop, spot = image.convert("RGB").crop(box), mask.convert("L").crop(box)
        scale = min(1.0, float(LONGEST) / max(crop.size))
        size = (max(8, int(round(crop.width * scale / 8.0)) * 8), max(8, int(round(crop.height * scale / 8.0)) * 8))
        seen = crop.resize(size, Image.LANCZOS)
        seen_spot = spot.resize(size, Image.NEAREST).filter(ImageFilter.MaxFilter(5))
        picture = torch.from_numpy(np.array(seen, dtype=np.float32) / 255.0).permute(2, 0, 1)[None]
        hole = torch.from_numpy((np.array(seen_spot) > 127).astype(np.float32))[None, None]
        model = self._load()
        device = self._device()
        if self.make_room is not None and getattr(device, "type", "") == "cuda":
            self.make_room(1024 ** 3)
        try:
            model.to(device)
            with torch.no_grad():
                out = model(picture.to(device), hole.to(device))
        finally:
            model.to("cpu")
        made = Image.fromarray((out[0].permute(1, 2, 0).clamp(0, 1).float().cpu().numpy() * 255).round().astype(np.uint8))
        result = image.convert("RGB").copy()
        result.paste(made.resize(crop.size, Image.LANCZOS), box[:2], soft_spot(spot))
        return result


def soft_spot(mask, edge=EDGE):
    # type: (Image.Image, int) -> Image.Image
    """The spot grown by `edge` and softened over as much, for pasting a fill in."""
    grown = mask.convert("L").filter(ImageFilter.MaxFilter(edge * 2 + 1))
    return grown.filter(ImageFilter.GaussianBlur(edge / 2.0))


def fill(image, mask, lama=None):
    # type: (Image.Image, Image.Image, Optional[Lama]) -> Tuple[Image.Image, str]
    """The picture with the spot filled from around it, and which way: "lama" or "opencv"."""
    if lama is not None:
        return lama.fill(image, mask), "lama"
    filled = opencv_fill(image, mask)
    # Only the spot changes, with the same soft edge as LaMa's.
    result = image.convert("RGB").copy()
    result.paste(filled, (0, 0), soft_spot(mask))
    return result, "opencv"

