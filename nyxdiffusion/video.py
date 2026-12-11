"""Video: a request of the Video station, made into a short film by a video model of ComfyUI's
core, the same way as ComfyUI's own workflows for that model make it.

What is here does not need ComfyUI: the families of video models and how each is told, the
request as the page sends it and as it is kept, and the frame counts each model takes. The
pass itself is ComfyHost.make_video (comfy.py); the film is kept in the library beside a
picture of its first frame (Library.add_video).

A family:
  tell       tensors whose presence tells the family, by the header of the file alone
             (ComfyUI's model detection looks at the same ones)
  encoder, vae, audio_vae
             parts of the names of the files to load beside it, the likeliest first
  clip_type  what ComfyUI's CLIPLoader is told for that encoder
  fast       parts of the name of a LoRA that makes it in few steps, used for drafts when it
             is there (nothing is downloaded)
  fps        the frames a second it makes
  defaults   the request's values for it: steps and CFG without and with the fast LoRA
"""
import random
from typing import Any, Dict, List, Optional, Tuple

# All the numbers are those of ComfyUI's own workflow for the model (its templates).
FAMILIES = {
    # MiniMax H3: video with its sound in one pass; a first and a last frame may be given.
    "minimax_h3": {"tell": [("video_patch_proj.weight", "condition_proj.weight", "audio_patch_proj.weight")],
                   "encoder": ("minimax_h3", "qwen3vl_32b_minimax"), "clip_type": "minimax",
                   "vae": ("minimax_h3_video_vae",), "audio_vae": ("minimax_h3_audio_vae",),
                   "fast": ("minimax_h3", "turbo"), "fps": 24, "sound": True, "last_frame": True,
                   "sampler": "res_multistep", "scheduler": "simple",
                   "defaults": {"steps": 20, "fast_steps": 8, "seconds": 5.0, "width": 1344, "height": 768}},
}  # type: Dict[str, Dict[str, Any]]

SECONDS = (1.0, 15.0)    # the length a request may ask for
MAX_COUNT = 8            # films of one sheet
MAX_TEXT = 4000
# The sizes offered, as ComfyUI's templates name them: (label, width, height). Each is a
# multiple of 32 on both sides, which every family here takes.
SIZES = [
    ("768p landscape", 1344, 768),
    ("768p portrait", 768, 1344),
    ("768p square", 1024, 1024),
    ("480p landscape", 864, 480),
    ("480p portrait", 480, 864),
    ("480p square", 640, 640),
]


def family_of_names(names):
    # type: (List[str]) -> Optional[str]
    """The video family of a model by the names of its tensors (the header of its file), or None."""
    present = set(names)
    for family, parts in FAMILIES.items():
        for needed in parts["tell"]:
            if all(any(name == one or name.endswith("." + one) for name in present) for one in needed):
                return family
    return None


def frames_for(family, seconds):
    # type: (str, float) -> int
    """The frames a film of so many seconds has with this family. MiniMax H3 takes 17k + 5 frames
    (at 24 a second), at least 5; ComfyUI's workflow rounds the seconds to frames and goes up to
    the next such count, as is done here."""
    fps = FAMILIES[family]["fps"]
    frames = max(5, int(round(float(seconds) * fps)))
    if family == "minimax_h3":
        while frames % 17 != 5:
            frames += 1
    return frames


def fitted_size(width, height, side=32):
    # type: (int, int, int) -> Tuple[int, int]
    """A size each side of which is a multiple of `side`, the nearest to the one given."""
    return (max(side, int(round(width / float(side))) * side), max(side, int(round(height / float(side))) * side))


def clean(body, family, seed=None):
    # type: (Any, str, Optional[int]) -> Dict[str, Any]
    """The request of a sheet of films as it is made and kept, from what the page sent; each value
    is checked and brought into its range, a missing one taken from the family's defaults."""
    body = body if isinstance(body, dict) else {}
    parts = FAMILIES[family]
    defaults = parts["defaults"]

    def number(key, low, high, usual, kind=float):
        value = body.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            value = usual
        return kind(max(low, min(high, value)))

    width, height = fitted_size(number("width", 256, 2048, defaults["width"], int), number("height", 256, 2048, defaults["height"], int))
    fast = body.get("fast") is True
    steps = number("steps", 1, 100, defaults["fast_steps"] if fast else defaults["steps"], int)
    given_seed = body.get("seed")
    if isinstance(given_seed, bool) or not isinstance(given_seed, int) or given_seed < 0:
        given_seed = random.randrange(0, 2 ** 31) if seed is None else seed
    seconds = round(number("seconds", SECONDS[0], SECONDS[1], defaults["seconds"]), 2)
    request = {
        "prompt": str(body.get("prompt") or "")[:MAX_TEXT],
        "model": str(body.get("model") or ""),
        "family": family,
        "width": width,
        "height": height,
        "seconds": seconds,
        "frames": frames_for(family, seconds),
        "fps": parts["fps"],
        "steps": steps,
        "fast": fast,
        "seed": int(given_seed),
        "count": number("count", 1, MAX_COUNT, 1, int),
        "first": str(body.get("first") or ""),
        "last": str(body.get("last") or "") if parts.get("last_frame") else "",
    }
    return request


def describe(request):
    # type: (Dict[str, Any]) -> str
    """How a film was made, in the A1111 family's way of writing it: the prompt, then a line of
    settings. Kept in the PNG of its first frame."""
    settings = [("Steps", request.get("steps")), ("Seed", request.get("seed")),
                ("Size", "%sx%s" % (request.get("width"), request.get("height"))), ("Model", request.get("model")),
                ("Frames", request.get("frames")), ("FPS", request.get("fps")), ("Seconds", request.get("seconds"))]
    if request.get("fast"):
        settings.append(("Fast LoRA", request.get("lora") or "yes"))
    line = ", ".join("%s: %s" % (key, value) for key, value in settings if value not in (None, ""))
    return "%s\n%s" % (str(request.get("prompt") or ""), line)


def seconds_of(frames, fps):
    # type: (int, float) -> float
    return round(frames / float(fps), 2) if fps else 0.0


def frame_at(path, seconds):
    # type: (str, float) -> Any
    """The frame of a film shown at `seconds` from its start (the last one past its end), as a
    PIL picture. Needs PyAV, which ComfyUI's Python and the A1111 family's have."""
    import av

    with av.open(path) as film:
        stream = film.streams.video[0]
        found = None
        for frame in film.decode(stream):
            if found is not None and frame.time is not None and frame.time > float(seconds) + 1e-6:
                break
            found = frame
        if found is None:
            raise RuntimeError("The film has no frames.")
        return found.to_image().convert("RGB")


def write_film(pictures, fps, path):
    # type: (List[Any], int, str) -> None
    """Pictures (PIL, all of one size) written as an H.264 .mp4 without sound: the fake host's films."""
    import av

    with av.open(path, "w") as film:
        stream = film.add_stream("libx264", rate=int(fps))
        stream.width, stream.height = pictures[0].size
        stream.pix_fmt = "yuv420p"
        for picture in pictures:
            for packet in stream.encode(av.VideoFrame.from_image(picture.convert("RGB"))):
                film.mux(packet)
        for packet in stream.encode():
            film.mux(packet)


def options(models, fast):
    # type: (Dict[str, str], Dict[str, str]) -> Dict[str, Any]
    """What the page needs for the Video station: the video models there are ({name: family}),
    each family's settings and the LoRA that makes it fast where there is one ({family: name})."""
    families = {}
    for family in sorted(set(models.values())):
        parts = FAMILIES[family]
        families[family] = {"fps": parts["fps"], "sound": bool(parts.get("sound")), "lastFrame": bool(parts.get("last_frame")),
                            "defaults": dict(parts["defaults"]), "fast": fast.get(family, "")}
    return {"models": [{"name": name, "family": family} for name, family in sorted(models.items(), key=lambda item: item[0].lower())],
            "families": families, "sizes": [{"label": label, "width": width, "height": height} for label, width, height in SIZES],
            "seconds": list(SECONDS), "most": MAX_COUNT}
