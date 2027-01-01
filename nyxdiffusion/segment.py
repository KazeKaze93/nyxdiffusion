"""A mask by a click on a thing: Segment Anything (SAM, SAM 2) in transformers' own classes, when
a model is on disk, and masks of the faces, hands and bodies the host's detectors find.

A SAM model is a folder in transformers' layout (config.json, model.safetensors and the
processor's .json files, as facebook/sam2.1-hiera-small or facebook/sam-vit-base are published)
in a "sams", "Sams", "sam2" or "SAM" folder beside the models, or in "sams" of the data folder. Nothing
is ever downloaded. Each picture's image embedding is kept for a few pictures, so the second
click on a picture costs only the small mask decoder."""
import base64
import io
import json
import os
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageChops, ImageFilter

FOLDERS = ("sams", "Sams", "sam2", "SAM")
KINDS = {"sam": "sam", "sam_hq": "sam", "sam2": "sam2", "sam2_video": "sam2"}
# Masks of the things the host's detectors find: which detector files are for each.
FINDS = (("face", ("face",)), ("hand", ("hand",)), ("body", ("person", "body")))
# Pictures whose embedding is kept.
KEPT = 4
# A mask from the page: at most this many bytes of PNG.
MOST_MASK = 8 * 1024 * 1024


def folders_of(model_folders, data_dir):
    # type: (Any, str) -> List[str]
    """Where SAM models may be: "sams", "Sams", "sam2" or "SAM" beside each of the host's model folders,
    by their real path, and "sams" in the data folder."""
    found = []  # type: List[str]
    for paths in (model_folders or {}).values():
        for path in paths or []:
            for name in FOLDERS:
                beside = os.path.join(os.path.dirname(os.path.realpath(path)), name)
                if beside not in found and not any(os.path.normcase(beside) == os.path.normcase(one) for one in found):
                    found.append(beside)
    found.append(os.path.join(data_dir, "sams"))
    return found


def kind_of(folder):
    # type: (str) -> str
    """"sam" or "sam2" for a model folder in transformers' layout, else ""."""
    try:
        with open(os.path.join(folder, "config.json"), encoding="utf-8") as handle:
            config = json.load(handle)
    except (IOError, OSError, ValueError):
        return ""
    if not isinstance(config, dict) or not any(name.endswith(".safetensors") or name.endswith(".bin") for name in os.listdir(folder)):
        return ""
    return KINDS.get(str(config.get("model_type") or ""), "")


def find(folders):
    # type: (Sequence[str]) -> List[str]
    """The SAM model folders in these folders (a folder may be one itself), SAM 2 first, then
    by name."""
    found = []  # type: List[Tuple[int, str, str]]
    for folder in folders:
        if not os.path.isdir(folder):
            continue
        for path in [folder] + sorted(os.path.join(folder, name) for name in os.listdir(folder)):
            kind = kind_of(path) if os.path.isdir(path) else ""
            if kind and path not in [one[2] for one in found]:
                found.append((0 if kind == "sam2" else 1, os.path.basename(path).lower(), path))
    return [path for _, _, path in sorted(found)]


class Segmenter(object):
    """One SAM model: loaded once, on the graphics card only while it works."""

    def __init__(self, folder, make_room=None):
        # type: (str, Any) -> None
        self.folder = folder
        self.kind = kind_of(folder)
        self.name = os.path.basename(folder.rstrip("\\/"))
        self.make_room = make_room
        self._model = None  # type: Any
        self._processor = None  # type: Any
        self._embeddings = OrderedDict()  # type: OrderedDict

    def _load(self):
        # type: () -> Tuple[Any, Any]
        if self._model is None:
            if self.kind == "sam2":
                from transformers import Sam2Model as Model, Sam2Processor as Processor
            else:
                from transformers import SamModel as Model, SamProcessor as Processor
            self._processor = Processor.from_pretrained(self.folder)
            self._model = Model.from_pretrained(self.folder).eval()
        return self._model, self._processor

    def _device(self):
        # type: () -> Any
        import torch

        try:
            import comfy.model_management as memory

            return memory.get_torch_device()
        except Exception:
            return torch.device("cuda" if torch.cuda.is_available() else "cpu")

    def mask(self, image, key, points):
        # type: (Image.Image, str, List[Tuple[float, float, bool]]) -> Tuple[Image.Image, float]
        """The mask of the thing at these points ((x, y, on): on is a point of the thing, off
        one of what is not), and how sure the model is of it (0 to 1)."""
        import torch

        if not points:
            raise ValueError("Click on the thing first.")
        model, processor = self._load()
        device = self._device()
        image = image.convert("RGB")
        given = [[[[float(x), float(y)] for x, y, _ in points]]]
        labels = [[[1 if on else 0 for _, _, on in points]]]
        inputs = processor(images=image, input_points=given, input_labels=labels, return_tensors="pt")
        if self.make_room is not None and getattr(device, "type", "") == "cuda":
            self.make_room(1024 ** 3)
        try:
            model.to(device)
            with torch.no_grad():
                keyed = "%s:%dx%d" % (key, image.width, image.height)
                kept = self._embeddings.get(keyed)
                if kept is None:
                    kept = model.get_image_embeddings(inputs["pixel_values"].to(device))
                    kept = [part.to("cpu") for part in kept] if isinstance(kept, (list, tuple)) else kept.to("cpu")
                    self._embeddings[keyed] = kept
                    while len(self._embeddings) > KEPT:
                        self._embeddings.popitem(last=False)
                else:
                    self._embeddings.move_to_end(keyed)
                embeddings = [part.to(device) for part in kept] if isinstance(kept, (list, tuple)) else kept.to(device)
                # One point: three guesses, the surest taken. More points say enough for one.
                several = len(points) == 1
                asked = dict((name, value.to(device)) for name, value in inputs.items()
                             if name in ("input_points", "input_labels"))
                out = model(image_embeddings=embeddings, multimask_output=several, **asked)
        finally:
            model.to("cpu")
        masks = processor.post_process_masks(out.pred_masks.cpu(), inputs["original_sizes"])[0][0]
        scores = out.iou_scores[0, 0].float().cpu()
        best = int(scores.argmax())
        made = Image.fromarray((masks[best].numpy() > 0).astype("uint8") * 255, "L")
        return made, round(float(scores[best]), 3)


def detectors_for(detectors, what):
    # type: (Sequence[str], str) -> List[str]
    """The host's detector files for "face", "hand" or "body"."""
    from .detail import ENDINGS

    words = dict(FINDS).get(what, ())
    # Only detector files, as detailing takes them: not what a download left beside them.
    return [path for path in detectors if path.lower().endswith(ENDINGS) and any(word in os.path.basename(path).lower() for word in words)]


def finds(detectors):
    # type: (Sequence[str]) -> List[str]
    """What the host's detectors can find a mask of: "face", "hand", "body"."""
    return [what for what, _ in FINDS if detectors_for(detectors, what)]


def found_mask(image, paths, finder, confidence=0.3, grow=4):
    # type: (Image.Image, Sequence[str], Any, float, int) -> Tuple[Image.Image, int]
    """Everything these detectors find, as one mask grown a little, and how many were found.
    `finder` is detail.find."""
    mask = Image.new("L", image.size, 0)
    count = 0
    for path in paths:
        for _, one in finder(image, path, confidence):
            mask = ImageChops.lighter(mask, one.convert("L").resize(image.size))
            count += 1
    if count and grow:
        mask = mask.filter(ImageFilter.MaxFilter(2 * grow + 1))
    return mask, count


# Spare room around the box of a hand, of its longer side: a finger drawn a little longer or wider apart was cut straight at the edge.
HAND_SPARE = 0.2


def places(image, detectors, finder, confidence=0.3):
    # type: (Image.Image, Sequence[str], Any, float) -> List[Dict[str, Any]]
    """Every hand and face by itself, for a spot painted on one of them: {"what", "box" (left, top,
    right, bottom in pixels), "stroke" (a stroke of a brush over all of it, a hand with room to spare)}, the surest first.
    `finder` is detail.find."""
    found = []  # type: List[Dict[str, Any]]
    for what in ("hand", "face"):
        for path in detectors_for(detectors, what):
            for _, one in finder(image, path, confidence):
                box = one.convert("L").resize(image.size).getbbox()
                if box and not any(other["what"] == what and _shared(box, tuple(other["box"])) > 0.6 for other in found):
                    found.append({"what": what, "box": list(box), "stroke": whole_stroke(_spared(box, image.size) if what == "hand" else box)})
    return found


def _spared(box, size):
    # type: (Sequence[int], Sequence[int]) -> Tuple[int, int, int, int]
    spare = int(round(HAND_SPARE * max(box[2] - box[0], box[3] - box[1])))
    return max(0, box[0] - spare), max(0, box[1] - spare), min(size[0], box[2] + spare), min(size[1], box[3] + spare)


def whole_stroke(box):
    # type: (Sequence[int]) -> Dict[str, Any]
    """One stroke that covers a box and does not leave it: around its edge, then along its middle from edge to edge
    (a shorter one has round ends, and leaves specks beside them), a little wider than a third so that they overlap."""
    x0, y0, x1, y1 = box
    width = max(2, int(min(x1 - x0, y1 - y0) / 3.0) + 2)
    left, top, right, bottom = x0 + width / 2.0, y0 + width / 2.0, x1 - width / 2.0, y1 - width / 2.0
    across, down = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    middle = [[left, down], [right, down]] if x1 - x0 >= y1 - y0 else [[across, top], [across, bottom]]
    return {"points": [[left, top], [right, top], [right, bottom], [left, bottom], [left, top]] + middle, "width": width}


def _shared(one, other):
    # type: (Tuple[int, ...], Tuple[int, ...]) -> float
    """How much of the smaller of two boxes lies in the other (0 to 1)."""
    width = min(one[2], other[2]) - max(one[0], other[0])
    height = min(one[3], other[3]) - max(one[1], other[1])
    if width <= 0 or height <= 0:
        return 0.0
    least = min((box[2] - box[0]) * (box[3] - box[1]) for box in (one, other))
    return width * height / float(max(1, least))


def face_boxes(image, paths, finder, confidence=0.3, margin=0.2):
    # type: (Image.Image, Sequence[str], Any, float, float) -> List[List[float]]
    """The faces these detectors find on a picture, the largest first, each as a square with
    `margin` of its size around it (hair and chin in it): [x0, y0, x1, y1] as shares of the
    picture's sides. A face two detectors find is there once. `finder` is detail.find."""
    found = []  # type: List[Tuple[float, Tuple[int, int, int, int]]]
    for path in paths:
        for score, mask in finder(image, path, confidence):
            box = mask.convert("L").resize(image.size).getbbox()
            if box:
                found.append((score, box))
    kept = []  # type: List[Tuple[int, int, int, int]]
    for _, box in sorted(found, key=lambda one: -one[0]):
        if all(_shared(box, other) < 0.6 for other in kept):
            kept.append(box)
    squares = []
    for x0, y0, x1, y1 in sorted(kept, key=lambda box: -(box[2] - box[0]) * (box[3] - box[1])):
        side = min(int(max(x1 - x0, y1 - y0) * (1 + 2 * margin)), image.width, image.height)
        left = int(min(max((x0 + x1) / 2.0 - side / 2.0, 0), image.width - side))
        top = int(min(max((y0 + y1) / 2.0 - side / 2.0, 0), image.height - side))
        squares.append([round(left / float(image.width), 4), round(top / float(image.height), 4),
                        round((left + side) / float(image.width), 4), round((top + side) / float(image.height), 4)])
    return squares


NO_DETECTOR = ("There is no face detector here to find the face on “%s”: install Find faces in Settings › Optional models, "
               "or use the whole picture.")
NO_FACE = "No face was found on “%s”: choose another picture, or use the whole picture."
SEVERAL_FACES = "There are %d faces on “%s”: choose one of them."


def one_face(image, name, box, paths, finder):
    # type: (Image.Image, str, Optional[List[float]], Sequence[str], Any) -> Image.Image
    """The face to follow of a reference picture: the part `box` names (all of it: the whole
    picture), or the one face found on it. RuntimeError with what to do where there is none or
    there are several: nothing else is ever taken for the face in silence."""
    if box:
        return boxed(image, box)
    if not paths:
        raise RuntimeError(NO_DETECTOR % name)
    found = face_boxes(image, paths, finder)
    if not found:
        raise RuntimeError(NO_FACE % name)
    if len(found) > 1:
        raise RuntimeError(SEVERAL_FACES % (len(found), name))
    return boxed(image, found[0])


def clean_box(given):
    # type: (Any) -> Optional[List[float]]
    """A part of a picture as [x0, y0, x1, y1], shares of its sides from 0 to 1; None for
    anything else, and for a part of nothing."""
    if not isinstance(given, (list, tuple)) or len(given) != 4:
        return None
    if any(isinstance(value, bool) or not isinstance(value, (int, float)) or value != value for value in given):
        return None
    x0, y0, x1, y1 = (round(max(0.0, min(1.0, float(value))), 4) for value in given)
    return [x0, y0, x1, y1] if x1 - x0 >= 0.005 and y1 - y0 >= 0.005 else None


def boxed(image, box):
    # type: (Image.Image, Sequence[float]) -> Image.Image
    """The part of a picture a box of clean_box() names."""
    x0, y0 = int(round(box[0] * image.width)), int(round(box[1] * image.height))
    x1, y1 = int(round(box[2] * image.width)), int(round(box[3] * image.height))
    return image.convert("RGB").crop((x0, y0, max(x0 + 1, x1), max(y0 + 1, y1)))


def to_data_url(mask):
    # type: (Image.Image) -> str
    buffer = io.BytesIO()
    mask.convert("L").save(buffer, "PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def from_data_url(given, size):
    # type: (Any, Tuple[int, int]) -> Optional[Image.Image]
    """A mask the page sent back (a PNG data URL), at the picture's size, white where it is
    on; None when there is none or it cannot be read."""
    if not isinstance(given, str) or not given.startswith("data:image/png;base64,"):
        return None
    try:
        data = base64.b64decode(given.split(",", 1)[1], validate=True)
    except (ValueError, TypeError):
        return None
    if len(data) > MOST_MASK:
        return None
    try:
        mask = Image.open(io.BytesIO(data))
        mask.load()
    except Exception:
        return None
    mask = mask.convert("L")
    if mask.size != tuple(size):
        mask = mask.resize(size, Image.NEAREST)
    mask = mask.point(lambda value: 255 if value > 127 else 0)
    return mask if mask.getbbox() else None


def as_dict(segmenter):
    # type: (Optional[Segmenter]) -> Dict[str, str]
    return {"name": segmenter.name, "kind": segmenter.kind} if segmenter is not None else {"name": "", "kind": ""}
