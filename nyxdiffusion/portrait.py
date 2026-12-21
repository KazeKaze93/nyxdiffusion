"""A face of a picture moved as a face in a film moves: its expressions, eyes, mouth and the turns
of the head (LivePortrait, KwaiVGI, MIT; the networks in nyxdiffusion/liveportrait as kijai's
ComfyUI-LivePortraitKJ has them, LICENSE-liveportrait.txt).

LivePortrait finds faces with InsightFace, whose models are for research only. Here the face is
found by the host's own face detector (the YOLO file the detail chain uses, which knows drawn
faces too), and its 203 points by LivePortrait's own landmark model (landmark.onnx, MIT).

The files go into the models' `liveportrait` folder (`LivePortrait` in Stability Matrix's
layout), as kijai's nodes keep them: FILES, from Kijai/LivePortrait_safetensors. Nothing is
downloaded.

How: the face of the picture is cut out square (512), its look and its points read once; the
film's face is cut out the same way, once, from its first frame; for each frame the change of
the film's face since its first frame (head turn, expression, shift, size) is put on the
picture's face, LivePortrait's stitching keeps the face's edge where it was, and the face drawn
at 512 is put back into the picture through a soft mask."""

import os
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

FILES = ("appearance_feature_extractor.safetensors", "motion_extractor.safetensors", "warping_module.safetensors",
         "spade_generator.safetensors", "stitching_retargeting_module.safetensors", "landmark.onnx")
WHERE = "Kijai/LivePortrait_safetensors"

# The networks' sizes, as LivePortrait's models.yaml has them.
PARAMS = {
    "appearance": {"image_channel": 3, "block_expansion": 64, "num_down_blocks": 2, "max_features": 512,
                   "reshape_channel": 32, "reshape_depth": 16, "num_resblocks": 6},
    "motion": {"num_kp": 21, "backbone": "convnextv2_tiny"},
    "warping": {"num_kp": 21, "block_expansion": 64, "max_features": 512, "num_down_blocks": 2, "reshape_channel": 32,
                "estimate_occlusion_map": True,
                "dense_motion_params": {"block_expansion": 32, "max_features": 1024, "num_blocks": 5, "reshape_depth": 16,
                                        "compress": 4}},
    "spade": {"upscale": 2, "block_expansion": 64, "max_features": 512, "num_down_blocks": 2},
    "stitching": {"input_size": 126, "hidden_sizes": [128, 128, 64], "output_size": 65},
}

FACE = 512           # the face is cut out and drawn at this size
SEEN = 256           # and read by the networks at this one
POINTS_SIZE = 224    # the landmark model's own size
CROP_SCALE = 2.3     # how much around the face the cut takes (kijai's default)
CROP_UP = -0.125     # and how far up it moves
MOST_SECONDS = 60
MOST_FPS = 60
STRENGTHS = (0.25, 2.0)


def missing(folder):
    # type: (Optional[str]) -> List[str]
    """The files of FILES not in `folder` (all of them with no folder)."""
    if not folder:
        return list(FILES)
    return [name for name in FILES if not os.path.isfile(os.path.join(folder, name))]


def clean(body):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """What the page asks for, made safe: the picture (`id`, `source`, its version), the film
    (`film`, a film of the library), how strongly the expressions are taken (`strength`, 1 as the
    film has them) and whether the film's sound comes along (`sound`)."""
    body = body or {}
    try:
        strength = float(body.get("strength", 1.0))
    except (TypeError, ValueError):
        strength = 1.0
    if strength != strength:  # NaN
        strength = 1.0
    low, high = STRENGTHS
    return {"id": str(body.get("id") or ""), "source": str(body.get("source") or body.get("id") or ""),
            "film": str(body.get("film") or ""), "strength": round(min(high, max(low, strength)), 2),
            "sound": body.get("sound") is not False}


def most_frames(fps):
    # type: (float) -> int
    """The frames taken of a film at `fps`: MOST_SECONDS of it."""
    return int(MOST_SECONDS * min(MOST_FPS, max(1.0, float(fps or 0) or 24.0)))


def square_around(box, size, grow=1.4):
    # type: (Sequence[float], int, float) -> np.ndarray
    """The 2×3 transform that cuts a square `size` wide out of a picture around a face's box
    (x0, y0, x1, y1), its longer side `grow` times as large, centred on it."""
    x0, y0, x1, y1 = [float(value) for value in box]
    side = max(x1 - x0, y1 - y0, 1.0) * grow
    centre_x, centre_y = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    scale = size / side
    return np.array([[scale, 0.0, (side / 2.0 - centre_x) * scale],
                     [0.0, scale, (side / 2.0 - centre_y) * scale]], dtype=np.float32)


def inverse(matrix):
    # type: (np.ndarray) -> np.ndarray
    """The 3×3 inverse of a 2×3 (or 3×3) transform."""
    full = np.vstack([np.asarray(matrix, dtype=np.float64)[:2], [0.0, 0.0, 1.0]])
    return np.linalg.inv(full)


def even(width, height):
    # type: (int, int) -> Tuple[int, int]
    """The size H.264 takes: both sides even (one pixel cut off an odd side)."""
    return width - width % 2, height - height % 2


def paste(picture, face, to_picture, mask):
    # type: (np.ndarray, np.ndarray, np.ndarray, np.ndarray) -> np.ndarray
    """The face drawn at FACE (float RGB 0..1) put back into the picture (uint8 RGB) through the
    soft mask (float 0..1, FACE square), both carried by the 3×3 `to_picture` transform."""
    import cv2

    height, width = picture.shape[:2]
    placed = cv2.warpAffine(face, to_picture[:2], (width, height), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0))
    softness = cv2.warpAffine(mask, to_picture[:2], (width, height), flags=cv2.INTER_LINEAR, borderValue=0)[..., None]
    mixed = softness * np.clip(placed, 0.0, 1.0) * 255.0 + (1.0 - softness) * picture.astype(np.float32)
    return np.clip(mixed + 0.5, 0, 255).astype(np.uint8)


class Points(object):
    """LivePortrait's landmark model (landmark.onnx): the 203 points of a face, on the CPU."""

    def __init__(self, path):
        import onnxruntime

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = 4
        self.session = onnxruntime.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])

    def _read(self, crop, to_picture):
        # type: (np.ndarray, np.ndarray) -> np.ndarray
        given = (crop.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]
        found = self.session.run(None, {"input": given})[2]
        points = np.asarray(found[0]).reshape(-1, 2) * POINTS_SIZE
        return points @ to_picture[:2, :2].T + to_picture[:2, 2]

    def of(self, rgb, box):
        # type: (np.ndarray, Sequence[float]) -> np.ndarray
        """The 203 points of the face in `box`, in the picture's pixels: read once in a square
        around the box, then again in the crop LivePortrait makes of those points."""
        import cv2

        from .liveportrait import crop

        cut = square_around(box, POINTS_SIZE)
        first = self._read(cv2.warpAffine(rgb, cut, (POINTS_SIZE, POINTS_SIZE), flags=cv2.INTER_LINEAR), inverse(cut))
        again, image = crop.crop_image(rgb, first, dsize=POINTS_SIZE, scale=1.5, vy_ratio=-0.1)
        return self._read(image, again["M_c2o"])


def face_crop(rgb, points):
    # type: (np.ndarray, np.ndarray) -> Tuple[np.ndarray, np.ndarray]
    """The face cut out at FACE as LivePortrait cuts it, and the 3×3 transform back."""
    from .liveportrait import crop

    found, image = crop.crop_image(rgb, points, dsize=FACE, scale=CROP_SCALE, vy_ratio=CROP_UP, vx_ratio=0.0, rotate=True)
    return image, found["M_c2o"]


class Networks(object):
    """LivePortrait's five networks, loaded from the folder's files onto `device`."""

    def __init__(self, folder, device, load):
        # type: (str, Any, Callable[[str], Dict[str, Any]]) -> None
        from .liveportrait.modules.appearance_feature_extractor import AppearanceFeatureExtractor
        from .liveportrait.modules.motion_extractor import MotionExtractor
        from .liveportrait.modules.spade_generator import SPADEDecoder
        from .liveportrait.modules.stitching_retargeting_network import StitchingRetargetingNetwork
        from .liveportrait.modules.warping_network import WarpingNetwork

        def ready(network, name):
            network.load_state_dict(load(os.path.join(folder, name)))
            return network.to(device).eval()

        self.device = device
        self.appearance = ready(AppearanceFeatureExtractor(**PARAMS["appearance"]), FILES[0])
        self.motion = ready(MotionExtractor(**PARAMS["motion"]), FILES[1])
        self.warping = ready(WarpingNetwork(**PARAMS["warping"]), FILES[2])
        self.spade = ready(SPADEDecoder(**PARAMS["spade"]), FILES[3])
        weights = load(os.path.join(folder, FILES[4]))
        prefix = "retarget_shoulder_module."
        stitching = StitchingRetargetingNetwork(**PARAMS["stitching"])
        stitching.load_state_dict({key[len(prefix):]: value for key, value in weights.items() if key.startswith(prefix)})
        self.stitching = stitching.to(device).eval()
        self.points = Points(os.path.join(folder, FILES[5]))

    def _autocast(self):
        import contextlib

        import torch

        if getattr(self.device, "type", str(self.device)) == "cuda":
            return torch.autocast("cuda", dtype=torch.float16)
        return contextlib.nullcontext()

    def tensor(self, face):
        # type: (np.ndarray) -> Any
        """A face (uint8 RGB, any size) as the networks read it: 1×3×SEEN×SEEN, 0..1."""
        import cv2
        import torch

        if face.shape[0] != SEEN or face.shape[1] != SEEN:
            face = cv2.resize(face, (SEEN, SEEN), interpolation=cv2.INTER_AREA)
        return torch.from_numpy(face.astype(np.float32) / 255.0).permute(2, 0, 1)[None].to(self.device)

    def keypoints(self, image):
        # type: (Any) -> Dict[str, Any]
        """Head pose (degrees), shift, expression, size and the face's own points."""
        from .liveportrait.camera import headpose_pred_to_degree

        with self._autocast():
            found = self.motion(image)
        found = {key: value.float() for key, value in found.items()}
        count = found["kp"].shape[0]
        for key in ("pitch", "yaw", "roll"):
            found[key] = headpose_pred_to_degree(found[key])[:, None]
        found["kp"] = found["kp"].reshape(count, -1, 3)
        found["exp"] = found["exp"].reshape(count, -1, 3)
        return found

    def look(self, image):
        with self._autocast():
            return self.appearance(image).float()

    def stitch(self, source, driven):
        import torch

        count, points = source.shape[:2]
        delta = self.stitching(torch.cat([source.view(count, -1), driven.view(count, -1)], dim=1))
        moved = driven.clone()
        moved += delta[..., :3 * points].reshape(count, points, 3)
        moved[..., :2] += delta[..., 3 * points:3 * points + 2].reshape(count, 1, 2)
        return moved

    def draw(self, look, source, driven):
        # type: (Any, Any, Any) -> np.ndarray
        """The face at FACE with the points moved, as float RGB 0..1 (FACE×FACE×3)."""
        with self._autocast():
            warped = self.warping(look, kp_source=source, kp_driving=driven)
            out = self.spade(feature=warped["out"])
        return out[0].float().clamp(0, 1).permute(1, 2, 0).cpu().numpy()


def mask_template():
    # type: () -> np.ndarray
    """LivePortrait's soft mask of the face, FACE square, 0..1."""
    from PIL import Image

    with Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "liveportrait", "mask_template.png")) as mask:
        return np.asarray(mask.convert("L").resize((FACE, FACE)), dtype=np.float32) / 255.0


def animate(networks, picture, picture_box, frames, film_box, strength, write, stopped=lambda: False, step=lambda: None):
    # type: (Networks, Any, Sequence[float], Iterable[Any], Callable[[Any], Optional[Sequence[float]]], float, Callable[[np.ndarray], None], Callable[[], bool], Callable[[], None]) -> int
    """The picture (PIL) with its face (in `picture_box`) moved as the face of `frames` (PIL
    pictures of a film) moves: each frame of the picture handed to `write` (uint8 RGB).
    `film_box(frame)` finds the face of the film's first frame. `strength` scales the expression
    (1: as the film has it). The count of frames written; 0 when stopped."""
    import torch

    from .liveportrait.camera import get_rotation_matrix

    rgb = np.asarray(picture.convert("RGB"))
    face, to_picture = face_crop(rgb, networks.points.of(rgb, picture_box))
    mask = mask_template()
    written = 0
    with torch.no_grad():
        source_image = networks.tensor(face)
        source = networks.keypoints(source_image)
        look = networks.look(source_image)
        source_rotation = get_rotation_matrix(source["pitch"], source["yaw"], source["roll"])
        source_points = source["scale"][..., None] * (source["kp"] @ source_rotation + source["exp"])
        source_points[..., :2] += source["t"][:, None, :2]
        film_cut = first = first_rotation = None
        for frame in frames:
            if stopped():
                return 0
            frame_rgb = np.asarray(frame.convert("RGB"))
            if film_cut is None:
                box = film_box(frame)
                if box is None:
                    raise RuntimeError("No face was found in the video's first frame.")
                from .liveportrait import crop

                # One cut for the whole film, from its first frame: the head's moves stay in it.
                film_cut = crop.crop_image(frame_rgb, networks.points.of(frame_rgb, box), dsize=SEEN, scale=CROP_SCALE,
                                           vy_ratio=CROP_UP, vx_ratio=0.0, rotate=True)[0]["M_o2c"]
            import cv2

            driving = networks.keypoints(networks.tensor(cv2.warpAffine(frame_rgb, np.asarray(film_cut)[:2], (SEEN, SEEN),
                                                                         flags=cv2.INTER_LINEAR)))
            rotation = get_rotation_matrix(driving["pitch"], driving["yaw"], driving["roll"])
            if first is None:
                first, first_rotation = driving, rotation
            turned = (rotation @ first_rotation.permute(0, 2, 1)) @ source_rotation
            expression = (source["exp"] + (driving["exp"] - first["exp"])) * float(strength)
            scale = source["scale"] * (driving["scale"] / first["scale"])
            shift = source["t"] + (driving["t"] - first["t"])
            shift[..., 2] = 0
            driven = scale[..., None] * (source["kp"] @ turned + expression) + shift[:, None, :]
            driven = networks.stitch(source_points, driven)
            write(paste(rgb, networks.draw(look, source_points, driven), to_picture, mask))
            written += 1
            step()
    return written
