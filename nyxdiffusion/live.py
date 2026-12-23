"""The live picture of the work: what the model's guess of the clean picture looks like at each
step, the spot a detailer is on, and the leaving out of the one picture being made.

A piece of work is what "Skip this one" leaves out: the pictures of one pass of a sheet, or one
picture being finished (its hires pass and its details). The host tells of it from the thread
the job runs on; a tool's own pass on another thread is no part of it. The frames come from the
latent itself through the model family's own factors, so no model is run for them, and they are
copied from the card without waiting for it: the pass costs the same.

A frame is small (the latent's own size): the page draws it over the tile. The frames of a
finished picture go to the app's server as one strip (path()), kept in its memory until the app
closes (app/server/src/paths.rs).
"""
import base64
import io
import threading
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from PIL import Image

LONG_SIDE = 256      # a frame's longer side at most; a larger latent is made smaller on the card
MOST_FRAMES = 48     # frames of a path at most, spread evenly over the steps
QUALITY = 82


class Frame(object):
    """The guess at one step for every picture of the pass. `ready` says whether the copy from
    the card is over, `wait` waits for it; `pictures` gives them as PIL pictures."""

    def __init__(self, pictures, ready=lambda: True, wait=lambda: None):
        # type: (Callable[[], List[Image.Image]], Callable[[], bool], Callable[[], None]) -> None
        self._pictures = pictures
        self.ready = ready
        self._wait = wait
        self._made = None  # type: Optional[List[Image.Image]]

    def pictures(self):
        # type: () -> List[Image.Image]
        if self._made is None:
            self._wait()
            self._made = self._pictures()
        return self._made


def of_latent(x0, latent_format, count):
    # type: (Any, Any, int) -> Optional[Frame]
    """The last `count` pictures of a latent as colours, by the model family's own factors; None
    for a family that has none. The card is not waited for: the copy is asked for and goes on."""
    import torch

    factors = getattr(latent_format, "latent_rgb_factors", None)
    if factors is None:
        return None
    x0 = x0[-count:].detach()
    reshape = getattr(latent_format, "latent_rgb_factors_reshape", None)
    if reshape is not None:
        x0 = reshape(x0)
    if x0.ndim == 5:
        x0 = x0[:, :, 0]
    if x0.ndim != 4 or x0.shape[1] != len(factors):
        return None
    side = max(x0.shape[-2:])
    if side > LONG_SIDE:
        x0 = torch.nn.functional.avg_pool2d(x0, -(-side // LONG_SIDE))
    weight = torch.tensor(factors, dtype=x0.dtype).transpose(0, 1).to(x0.device, non_blocking=True)
    bias = getattr(latent_format, "latent_rgb_factors_bias", None)
    if bias is not None:
        bias = torch.tensor(bias, dtype=x0.dtype).to(x0.device, non_blocking=True)
    colours = torch.nn.functional.linear(x0.movedim(1, -1), weight, bias=bias)
    colours = ((colours + 1.0) / 2.0).nan_to_num(0.0).clamp(0, 1).mul(255).to(torch.uint8)

    def pictures(held):
        return [Image.fromarray(one.contiguous().numpy()) for one in held]

    if colours.device.type != "cuda":
        held = colours.cpu()
        return Frame(lambda: pictures(held))
    held = torch.empty(colours.shape, dtype=torch.uint8, pin_memory=True)
    held.copy_(colours, non_blocking=True)
    over = torch.cuda.Event()
    over.record()
    return Frame(lambda: pictures(held), over.query, over.synchronize)


def jpeg(picture):
    # type: (Image.Image) -> bytes
    held = io.BytesIO()
    picture.convert("RGB").save(held, "JPEG", quality=QUALITY)
    return held.getvalue()


def data_url(picture):
    # type: (Image.Image) -> str
    return "data:image/jpeg;base64," + base64.b64encode(jpeg(picture)).decode("ascii")


def spread(count, most):
    # type: (int, int) -> List[int]
    """At most `most` places of `count`, evenly spread, the first and the last among them."""
    if count <= most:
        return list(range(count))
    return [int(round(place * (count - 1) / float(most - 1))) for place in range(most)]


class Live(object):
    def __init__(self):
        self._lock = threading.RLock()
        # The jobs being run, a paused one below the one it let go: (id, how many pictures it has
        # made, whether one of its pictures may be skipped).
        self._jobs = []        # type: List[Tuple[str, Callable[[], int], bool]]
        self._thread = 0
        self._unit = 0         # counts the pieces of work: "skip" names the one it means
        self._seq = 0          # grows with every change, so the page is sent only news
        self._clear()

    def _clear(self):
        self._working = False
        self._at = 0
        self._count = 0
        self._source = ""
        self._dropped = set()  # type: Set[int]
        self._interrupt = None  # type: Optional[Callable[[], None]]
        self._stage = ""
        self._name = ""
        self._box = None       # type: Optional[List[float]]
        self._step = (0, 0)
        self._frames = []      # type: List[Frame]

    # ------------------------------------------------------------ told by the job and the host

    def open(self, job_id, made=lambda: 0, skips=True):
        # type: (str, Callable[[], int], bool) -> None
        """A job starts on this thread; one it lets go first opens inside it. made() says how
        many pictures it has so far."""
        with self._lock:
            self._jobs.append((job_id, made, skips))
            self._thread = threading.get_ident()
            self._news()

    def close(self):
        with self._lock:
            if self._jobs:
                self._jobs.pop()
            self._clear()
            self._news()

    def begin(self, count, source="", interrupt=None):
        # type: (int, str, Optional[Callable[[], None]]) -> None
        """A piece of work starts: the job's next `count` pictures, or the finish of the picture
        `source`. interrupt() stops its pass."""
        with self._lock:
            if not self._mine():
                return
            self._clear()
            self._unit += 1
            self._working = True
            self._count, self._at, self._source, self._interrupt = int(count), self._jobs[-1][1](), source, interrupt
            self._news()

    def dropped(self):
        # type: () -> Set[int]
        """The pictures of this piece of work left out so far, by their places in it."""
        with self._lock:
            return set(self._dropped)

    def end(self):
        # type: () -> Set[int]
        """The piece of work is made: what was left out of it. No skip is taken after this; the
        frames stay for path() until the next begin()."""
        with self._lock:
            self._working = False
            return set(self._dropped)

    def stage(self, stage, name=""):
        # type: (str, str) -> None
        """What a finish is doing: "hires" or "detail" with the detailer's name."""
        with self._lock:
            if self._mine() and self._working:
                self._stage, self._name, self._box, self._step = stage, name, None, (0, 0)
                self._news()

    def box(self, left, top, width, height, of_width, of_height):
        # type: (float, float, float, float, float, float) -> None
        """The spot of the picture the model is on, kept as shares of its sides."""
        with self._lock:
            if self._mine() and self._working:
                self._box = [round(left / float(of_width), 4), round(top / float(of_height), 4),
                             round(width / float(of_width), 4), round(height / float(of_height), 4)]
                self._news()

    def wants(self):
        # type: () -> bool
        """Whether the frames of the pass that runs on this thread are shown: those of a sheet's
        pictures. A finish starts from a sharp picture, and its frames would only blur it."""
        with self._lock:
            return self._mine() and self._working and not self._source

    def step(self, step, total, frame=None):
        # type: (int, int, Optional[Frame]) -> None
        with self._lock:
            if not (self._mine() and self._working):
                return
            self._step = (int(step), int(total))
            if frame is not None:
                self._frames.append(frame)
            self._news()

    # ------------------------------------------------------------ asked by the page

    def skip(self, unit, place):
        # type: (int, int) -> str
        """Leave out one picture of the piece of work `unit`: the id of its job, or "" when it is
        too late (that work is made, or the picture was left out already). The pass is stopped
        when nothing of it is wanted any more."""
        with self._lock:
            if not self._working or not self._jobs[-1][2] or unit != self._unit or not 0 <= place < self._count or place in self._dropped:
                return ""
            self._dropped.add(place)
            self._news()
            # Inside the lock: end() cannot pass between, so the stop is never the next pass's.
            if len(self._dropped) == self._count and self._interrupt is not None:
                self._interrupt()
            return self._jobs[-1][0]

    def told(self, seen=-1):
        # type: (int) -> Dict[str, Any]
        """How the work looks now; only {"seq"} when nothing changed since `seen`."""
        with self._lock:
            if seen == self._seq:
                return {"seq": self._seq}
            if not self._working:
                return {"seq": self._seq, "job": ""}
            frame = next((one for one in reversed(self._frames) if one.ready()), None)
            late = bool(self._frames) and frame is not self._frames[-1]
            dropped = sorted(self._dropped)
            # The newest frame still on its way from the card: asked for again at once.
            said = {"seq": -1 if late else self._seq, "job": self._jobs[-1][0], "unit": self._unit, "at": self._at,
                    "count": self._count, "source": self._source, "stage": self._stage, "name": self._name,
                    "box": self._box, "step": self._step[0], "steps": self._step[1], "dropped": dropped}
        # Outside the lock: the pass does not wait for a picture to be written.
        said["frames"] = [data_url(one) for one in frame.pictures()] if frame is not None else []
        return said

    def path(self, place):
        # type: (int) -> Tuple[bytes, int]
        """The frames of one picture side by side, the first step on the left, as a JPEG, and how
        many they are; (b"", 0) when there are none."""
        with self._lock:
            frames = [self._frames[number] for number in spread(len(self._frames), MOST_FRAMES)]
        pictures = [made[place] for made in (frame.pictures() for frame in frames) if place < len(made)]
        if not pictures:
            return b"", 0
        width, height = pictures[0].size
        strip = Image.new("RGB", (width * len(pictures), height))
        for number, picture in enumerate(pictures):
            strip.paste(picture, (width * number, 0))
        return jpeg(strip), len(pictures)

    # ------------------------------------------------------------ own

    def _mine(self):
        return bool(self._jobs) and self._thread == threading.get_ident()

    def _news(self):
        self._seq += 1
