"""What NyxxWorks asks of the program it runs in.

The core knows nothing of A1111 or ComfyUI. Each host gives one object of this kind; the
A1111 family's is in scripts/nyxxworks_script.py.
"""
import colorsys
import random
import time
from typing import Any, Callable, Dict, List

from PIL import Image, ImageDraw


class Host(object):
    name = "none"

    def model(self):
        # type: () -> str
        """The checkpoint that is loaded now."""
        return ""

    def samplers(self):
        # type: () -> List[str]
        return []

    def schedulers(self):
        # type: () -> List[str]
        return []

    def generate(self, request, count, on_image, stopped):
        # type: (Dict[str, Any], int, Callable[[Image.Image, Dict[str, Any], str], None], Callable[[], bool]) -> None
        """Make `count` pictures for a request, one after another, seeds counting up from
        request["seed"]. Each one is handed to on_image(image, params, infotext) as soon as it
        is made: params is the request with the seed of that picture, infotext the host's own
        description of it or "". Ends early when stopped() says so."""
        raise NotImplementedError

    def progress(self):
        # type: () -> float
        """How far the picture being made has got, 0 to 1."""
        return 0.0

    def interrupt(self):
        # type: () -> None
        """Ask for the picture being made to be given up."""


class FakeHost(Host):
    """A host that draws instead of generating: for the tests and for running the page with
    no model. Each seed gives its own picture, the same every time."""

    name = "fake"

    def __init__(self, delay=0.0):
        self.delay = delay
        self.interrupted = False

    def model(self):
        return "no model (fake host)"

    def samplers(self):
        return ["Euler a", "Euler"]

    def schedulers(self):
        return ["Automatic", "Karras"]

    def generate(self, request, count, on_image, stopped):
        self.interrupted = False
        for index in range(count):
            if stopped() or self.interrupted:
                return
            if self.delay:
                time.sleep(self.delay)
            seed = int(request["seed"]) + index
            rng = random.Random(seed)
            width, height = int(request["width"]), int(request["height"])
            image = Image.new("RGB", (width, height), _color(rng, 0.35, 0.35))
            pen = ImageDraw.Draw(image)
            for _ in range(7):
                x, y, r = rng.random() * width, rng.random() * height, (0.06 + 0.16 * rng.random()) * min(width, height)
                pen.ellipse([x - r, y - r, x + r, y + r], fill=_color(rng, 0.6, 0.85))
            pen.text((12, 12), "seed %d" % seed, fill=(255, 255, 255))
            params = dict(request, seed=seed, model=self.model())
            on_image(image, params, "")

    def interrupt(self):
        self.interrupted = True


def _color(rng, saturation, value):
    return tuple(int(c * 255) for c in colorsys.hsv_to_rgb(rng.random(), saturation, value))
