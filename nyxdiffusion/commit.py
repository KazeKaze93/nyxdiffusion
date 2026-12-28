"""The memory Windows can still give (its commit limit: the RAM and the page file together).

The core looks at the free RAM alone before it keeps more of a model's weights beside the card.
Windows counts otherwise: what a program holds on the graphics card is taken from the same limit,
gigabyte for gigabyte. A model of 35 GB could so take all there was while a good part of the RAM
was free, and then this engine and every other program were refused; the core's own library ends
the process when that happens. On other systems nothing here does anything."""

import contextlib
import math
import os
from typing import Any, Callable, Dict, Iterator, Optional, Tuple

GB = 1024 ** 3
# Left to Windows, to other programs and to the frames of a film, beside the core's own 2 GB.
KEPT = 4 * GB


def left():
    # type: () -> Optional[int]
    """Bytes Windows can still give; None on other systems."""
    if os.name != "nt":
        return None
    import ctypes

    class Status(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
            (name, ctypes.c_ulonglong) for name in ("ram", "ram_free", "limit", "limit_free", "virtual", "virtual_free", "extended")]

    now = Status()
    now.length = ctypes.sizeof(now)
    return int(now.limit_free) if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(now)) else None


def held():
    # type: () -> int
    """Bytes of the limit this process holds already: the next film goes on with them."""
    import psutil

    memory = psutil.Process().memory_info()
    return int(getattr(memory, "private", memory.rss))


def card_free():
    # type: () -> int
    """Bytes of the card still to be filled, which will be taken from the limit too."""
    import torch

    return int(torch.cuda.mem_get_info()[0]) if torch.cuda.is_available() else 0


def frames_of(request, usual):
    # type: (Dict[str, Any], Tuple[int, int, int]) -> int
    """Bytes a film's frames take beyond those of the usual film (width, height, frames), which its
    family's need was measured with: three colours of four bytes, and once more while they are written."""
    width, height, frames = usual
    return max(0, request["width"] * request["height"] * request["frames"] - width * height * frames) * 24


def pictures(width, height, frames):
    # type: (int, int, int) -> int
    """Bytes of a film's frames as the core holds them: three colours of four bytes."""
    return int(width) * int(height) * int(frames) * 12


def short_of(need):
    # type: (int) -> Optional[int]
    """How much there is for a model that needs `need` bytes, when that is less; else None."""
    room = left()
    if room is None:
        return None
    room += held()
    return room if room < need else None


def enough(need):
    # type: (int) -> None
    """Refuse, in words, a film that needs `need` bytes where Windows has less to give. Asked before
    anything is loaded: when Windows refuses the core, its library ends the engine."""
    room = short_of(need)
    if room is not None:
        raise RuntimeError("This video needs about %d GB of memory from Windows, the page file included, and %d GB are left. Close other programs or enlarge the page file, then try again." % (
            math.ceil(need / GB), room // GB))


@contextlib.contextmanager
def watched(system_memory, free_pins=None, more=0):
    # type: (Any, Optional[Callable[[int], int]], int) -> Iterator[None]
    """While it lasts the core is told of the smaller of the free RAM and what Windows can still
    give once the card is full, so it lets go of what is not in use (the text encoder first) in
    time. `more`: bytes to leave beside the usual. After it `free_pins` gives back what other programs would lack."""
    theirs = system_memory.virtual_memory_available

    def available():
        room = left()
        return theirs() if room is None else max(0, min(theirs(), room - KEPT - more - card_free()))

    system_memory.virtual_memory_available = available
    try:
        yield
    finally:
        system_memory.virtual_memory_available = theirs
        room = left()
        if free_pins is not None and room is not None and room < 2 * KEPT:
            free_pins(2 * KEPT - room)
