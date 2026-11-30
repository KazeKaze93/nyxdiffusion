"""The neural search and reading: PaddleOCR's PP-OCR models in ONNX, run with onnxruntime.

Optional. Without the model files everything works as before, with the search by looks
(core.find_all). With them, the text is found by a DBNet detector, which also takes large,
heavy, faint and hand-written lettering, and the old letters are read, as a start for the
new text. Both hosts already ship onnxruntime and OpenCV: nothing is installed.

The models (Apache-2.0) are downloaded by the editor's button into the host's models folder.
"""
import os
import threading
import urllib.request
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from .core import Selection, _looks_like_text, _selection

# name: (file, address, size in bytes)
MODELS = {
    "det-light": ("det_v4_mobile.onnx",
                  "https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx", 4745517),
    "det-full": ("det_v5.onnx", "https://huggingface.co/monkt/paddleocr-onnx/resolve/main/detection/v5/det.onnx",
                 88030804),
    "rec": ("rec_en_v5.onnx", "https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/english/rec.onnx",
            7830888),
    "dict": ("rec_en_v5_dict.txt",
             "https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/english/dict.txt", 1416),
}
# What each choice of the editor needs.
NEEDS = {"light": ("det-light", "rec", "dict"), "full": ("det-full", "rec", "dict")}

_model_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "models")
_sessions = {}  # type: Dict[str, object]
_lock = threading.Lock()


def set_model_dir(path):
    global _model_dir
    _model_dir = path


def model_dir():
    return _model_dir


def path_of(name):
    return os.path.join(_model_dir, MODELS[name][0])


def present(name):
    path = path_of(name)
    return os.path.isfile(path) and os.path.getsize(path) == MODELS[name][2]


def ready(choice):
    # type: (str) -> bool
    return choice in NEEDS and all(present(name) for name in NEEDS[choice])


def available():
    """Whether onnxruntime can be imported here."""
    try:
        import onnxruntime  # noqa: F401
        return True
    except ImportError:
        return False


def _session(name):
    with _lock:
        if name not in _sessions:
            import onnxruntime as ort
            wanted = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in ort.get_available_providers()]
            options = ort.SessionOptions()
            options.log_severity_level = 3
            _sessions[name] = ort.InferenceSession(path_of(name), sess_options=options, providers=wanted)
        return _sessions[name]


# ---------------------------------------------------------------- downloading

DOWNLOAD = {"running": False, "done": 0, "total": 0, "current": "", "error": ""}


def download(choice):
    """Fetch the files a choice needs that are not here yet, one after the other, in a thread
    of its own. Each goes to a .part file first and keeps its name only when complete."""
    names = [name for name in NEEDS.get(choice, ()) if not present(name)]
    with _lock:
        if DOWNLOAD["running"]:
            return dict(DOWNLOAD)
        DOWNLOAD.update({"running": True, "done": 0, "total": sum(MODELS[n][2] for n in names), "current": "",
                         "error": ""})

    def run():
        try:
            os.makedirs(_model_dir, exist_ok=True)
            for name in names:
                file, address, size = MODELS[name]
                with _lock:
                    DOWNLOAD["current"] = file
                part = path_of(name) + ".part"
                request = urllib.request.Request(address, headers={"User-Agent": "sd-text-fix"})
                with urllib.request.urlopen(request, timeout=60) as response, open(part, "wb") as handle:
                    while True:
                        chunk = response.read(1 << 16)
                        if not chunk:
                            break
                        handle.write(chunk)
                        with _lock:
                            DOWNLOAD["done"] += len(chunk)
                if os.path.getsize(part) != size:
                    os.remove(part)
                    raise IOError("%s came in at a different size than expected" % file)
                os.replace(part, path_of(name))
        except Exception as error:
            with _lock:
                DOWNLOAD["error"] = str(error)
        finally:
            with _lock:
                DOWNLOAD["running"] = False
                DOWNLOAD["current"] = ""

    threading.Thread(target=run, name="text_fix_models", daemon=True).start()
    with _lock:
        return dict(DOWNLOAD)


def download_state():
    with _lock:
        return dict(DOWNLOAD)


# ---------------------------------------------------------------- detection (DBNet)

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def _ordered(box):
    """Four points as top left, top right, bottom right, bottom left."""
    box = np.asarray(box, np.float64)
    left = box[np.argsort(box[:, 0])[:2]]
    right = box[np.argsort(box[:, 0])[2:]]
    tl, bl = left[np.argsort(left[:, 1])]
    tr, br = right[np.argsort(right[:, 1])]
    return np.array([tl, tr, br, bl])


def detect(rgb, choice="light", longest=1280):
    # type: (np.ndarray, str, int) -> List[Tuple[np.ndarray, float]]
    """The boxes of the lines of text: (four corners as text reads, score)."""
    height, width = rgb.shape[:2]
    scale = min(1.0, float(longest) / max(height, width))
    h32 = max(32, int(round(height * scale / 32.0)) * 32)
    w32 = max(32, int(round(width * scale / 32.0)) * 32)
    bgr = cv2.resize(np.ascontiguousarray(rgb[..., ::-1]), (w32, h32), interpolation=cv2.INTER_AREA)
    tensor = ((bgr.astype(np.float32) / 255.0 - MEAN) / STD).transpose(2, 0, 1)[None]
    session = _session("det-light" if choice == "light" else "det-full")
    prob = session.run(None, {session.get_inputs()[0].name: tensor})[0][0, 0]
    bitmap = (prob > 0.3).astype(np.uint8)
    contours, _ = cv2.findContours(bitmap, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    sx, sy = width / float(w32), height / float(h32)
    out = []
    for contour in contours[:1000]:
        if len(contour) < 4:
            continue
        (cx, cy), (rw, rh), angle = cv2.minAreaRect(contour)
        if min(rw, rh) < 3:
            continue
        region = np.zeros(prob.shape, np.uint8)
        cv2.fillPoly(region, [contour], 1)
        score = float(prob[region > 0].mean())
        if score < 0.6:
            continue
        # The detector marks the middle of the letters: grow the box back to the letters' size.
        grow = rw * rh * 1.6 / max(1.0, 2.0 * (rw + rh))
        box = cv2.boxPoints(((cx, cy), (rw + 2 * grow, rh + 2 * grow), angle))
        box[:, 0] = np.clip(box[:, 0] * sx, 0, width - 1)
        box[:, 1] = np.clip(box[:, 1] * sy, 0, height - 1)
        quad = _ordered(box)
        if quad[1, 0] - quad[0, 0] < 4 and quad[3, 1] - quad[0, 1] < 4:
            continue
        out.append((quad, score))
    return out


# ---------------------------------------------------------------- reading (CTC)

_chars = None  # type: Optional[List[str]]


def _characters():
    global _chars
    if _chars is None:
        with open(path_of("dict"), encoding="utf-8") as handle:
            lines = [line.rstrip("\r\n") for line in handle]
        while lines and lines[-1] == "":
            lines.pop()
        _chars = [""] + lines + [" "]  # 0 is CTC's blank; a space goes last
    return _chars


def _crop(rgb, quad):
    """The line straightened onto a strip, letters upright."""
    quad = np.asarray(quad, np.float32)
    w = int(round(max(np.linalg.norm(quad[0] - quad[1]), np.linalg.norm(quad[3] - quad[2]))))
    h = int(round(max(np.linalg.norm(quad[0] - quad[3]), np.linalg.norm(quad[1] - quad[2]))))
    w, h = max(w, 4), max(h, 4)
    matrix = cv2.getPerspectiveTransform(quad, np.float32([[0, 0], [w, 0], [w, h], [0, h]]))
    strip = cv2.warpPerspective(np.ascontiguousarray(rgb), matrix, (w, h), flags=cv2.INTER_CUBIC,
                                borderMode=cv2.BORDER_REPLICATE)
    if h >= 1.5 * w:
        strip = np.rot90(strip)
    return strip


def read(rgb, quads):
    # type: (np.ndarray, Sequence[np.ndarray]) -> List[Tuple[str, float]]
    """What each line says, and how sure the reader is (0..1)."""
    if not len(quads):
        return []
    chars = _characters()
    session = _session("rec")
    out = []
    for quad in quads:
        strip = _crop(rgb, quad)
        h, w = strip.shape[:2]
        width = int(min(48 * 40, max(16, np.ceil(48.0 * w / max(1, h)))))
        bgr = cv2.resize(np.ascontiguousarray(strip[..., ::-1]), (width, 48), interpolation=cv2.INTER_LINEAR)
        tensor = ((bgr.astype(np.float32) / 255.0 - 0.5) / 0.5).transpose(2, 0, 1)[None]
        probs = session.run(None, {session.get_inputs()[0].name: tensor})[0][0]
        best = probs.argmax(axis=1)
        sure = probs.max(axis=1)
        text, kept, last = [], [], -1
        for index, value in zip(best, sure):
            if index != last and index != 0 and index < len(chars):
                text.append(chars[index])
                kept.append(value)
            last = index
        out.append(("".join(text).strip(), float(np.mean(kept)) if kept else 0.0))
    return out


# ---------------------------------------------------------------- selections

def letters_in(rgb, quad):
    """The pixels of the letters inside a box: those whose color is far from the box's own
    surroundings. Returns (mask of the image's size, light) or None."""
    height, width = rgb.shape[:2]
    quad = np.asarray(quad, np.float64)
    tall = max(2.0, 0.5 * (np.linalg.norm(quad[0] - quad[3]) + np.linalg.norm(quad[1] - quad[2])))
    inside = np.zeros((height, width), np.uint8)
    cv2.fillPoly(inside, [np.round(quad).astype(np.int32)], 1)
    ring_width = int(max(2, round(0.25 * tall)))
    ring = cv2.dilate(inside, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * ring_width + 1,) * 2)) & (1 - inside)
    if inside.sum() < 16 or ring.sum() < 16:
        return None
    lab = cv2.cvtColor(np.ascontiguousarray(rgb), cv2.COLOR_RGB2LAB).astype(np.float32)
    # The surface: the ring around the box, and the commonest color inside it (the box is
    # mostly surface between the letters).
    surface = np.median(lab[ring > 0], axis=0)
    far = np.linalg.norm(lab - surface, axis=2)
    values = far[inside > 0]
    level, _ = cv2.threshold(np.clip(values, 0, 255).astype(np.uint8).reshape(-1, 1), 0, 255,
                             cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    letters = (far > max(float(level), 18.0)) & (inside > 0)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(letters.astype(np.uint8), connectivity=8)
    keep = np.zeros(count, bool)
    keep[1:] = stats[1:, cv2.CC_STAT_AREA] >= max(4, 0.002 * tall * tall)
    letters = keep[labels]
    if letters.sum() < 8:
        return None
    gray = lab[..., 0]
    light = bool(np.median(gray[letters]) > surface[0])
    return letters, light


def find(rgb, choice="light"):
    # type: (np.ndarray, str) -> List[Selection]
    """Every line of text the detector sees, top to bottom, with what each one says in
    `selection.reading`."""
    height, width = rgb.shape[:2]
    side = min(height, width)
    boxes = detect(rgb, choice)
    readings = read(rgb, [quad for quad, _ in boxes])
    out = []
    reads = ready(choice)
    for (quad, score), (text, sure) in zip(boxes, readings):
        if reads and not text:
            continue  # the reader makes out no letter at all: a speck, a button, a seam
        found = letters_in(rgb, quad)
        if found is None:
            continue
        selection = _selection(rgb, found[0], found[1])
        if not _looks_like_text(selection, side) and selection.width() < 1.2 * selection.height():
            continue
        selection.score = 100.0 * score
        selection.reading = text
        selection.sure = sure
        out.append(selection)
    out.sort(key=lambda item: (item.quad[:, 1].mean(), item.quad[:, 0].mean()))
    return out


def reading_of(rgb, selection):
    # type: (np.ndarray, Selection) -> Tuple[str, float]
    """What a selection made any other way says (a click, a block)."""
    quad = np.asarray(selection.quad, np.float64)
    tall = max(2.0, np.linalg.norm(quad[0] - quad[3]))
    grow = 0.12 * tall
    down = selection.down * grow
    along = selection.along * grow
    padded = np.array([quad[0] - down - along, quad[1] - down + along, quad[2] + down + along,
                       quad[3] + down - along])
    return read(rgb, [padded])[0]
