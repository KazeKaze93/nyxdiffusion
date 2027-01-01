"""What the job at work is doing now, for the page to say while a pass has no steps to count yet:
"load" (a model read from disk or put on the card), "enlarge" (an upscale model at work), "hires",
"detail", and for a film "read" and "decode". Beside it the share done, only where it is counted
(tiles, steps, frames): never guessed.

Told from the thread the job runs on; what other threads load (a tagger, a tool's own pass) is not the
job's. A stage inside another gives way to it when it ends.
"""
import contextlib
import functools
import threading
import time
from typing import Any, Callable, Iterator, List, Optional, Tuple

_LOCK = threading.Lock()
_STAGES = []   # type: List[List[Any]]  # [name, share or None], the one going on now last
_THREAD = 0    # the thread of the job at work
_GIVES_WAY = None  # type: Optional[List[Any]]  # [asked, when it was put last], while work is done ahead

LOADERS = (("comfy.model_management", "load_models_gpu"), ("comfy.utils", "load_torch_file"), ("comfy.sd", "load_clip"),
           ("comfy.sd", "load_diffusion_model"), ("comfy.sd", "load_checkpoint_guess_config"))


def _mine():
    # type: () -> bool
    return _THREAD == threading.get_ident()


@contextlib.contextmanager
def job():
    # type: () -> Iterator[None]
    """A job runs on this thread; one it lets go first runs inside it and leaves its stages as they were."""
    global _STAGES, _THREAD
    with _LOCK:
        above = _STAGES, _THREAD
        _STAGES, _THREAD = [], threading.get_ident()
    try:
        yield
    finally:
        with _LOCK:
            _STAGES, _THREAD = above


@contextlib.contextmanager
def doing(name):
    # type: (str) -> Iterator[None]
    if not _mine():
        yield
        return
    mine = [name, None]
    with _LOCK:
        held = _STAGES
        held.append(mine)
    try:
        yield
    finally:
        with _LOCK:
            held.remove(mine)


class GaveWay(Exception):
    """What was worked out ahead was left where it stood: something asked for waits (giving_way)."""


@contextlib.contextmanager
def giving_way(asked):
    # type: (Callable[[], bool]) -> Iterator[None]
    """Work done ahead on this thread: between two of its tiles asked() is put, at most three times a second,
    and it ends there as GaveWay when something waits. Left alone, a slow enlarging held a batch for minutes."""
    global _GIVES_WAY
    above, _GIVES_WAY = _GIVES_WAY, [asked, 0.0]
    try:
        yield
    finally:
        _GIVES_WAY = above


def counted(done, total, *_given, **_named):
    # type: (float, float, *Any, **Any) -> None
    """How much of the stage going on is done; 0 of anything is not counted yet. Of the shape of
    ComfyUI's progress hook."""
    if not _mine():
        return
    if _GIVES_WAY is not None and time.monotonic() - _GIVES_WAY[1] > 0.33:
        _GIVES_WAY[1] = time.monotonic()
        if _GIVES_WAY[0]():
            raise GaveWay()
    with _LOCK:
        if _STAGES:
            _STAGES[-1][1] = min(1.0, float(done) / float(total)) if total and done > 0 else None


def now():
    # type: () -> Tuple[str, Optional[float]]
    with _LOCK:
        return (_STAGES[-1][0], _STAGES[-1][1]) if _STAGES else ("", None)


class Bar(object):
    """What ComfyUI's tiled work counts its tiles on (`pbar`)."""

    def __init__(self, total):
        # type: (int) -> None
        self.total, self.done = total, 0

    def update(self, value):
        # type: (int) -> None
        self.done += value
        counted(self.done, self.total)


@contextlib.contextmanager
def by_core():
    # type: () -> Iterator[None]
    """What ComfyUI's own nodes count goes to the stage, and a job told to stop stops there."""
    import comfy.model_management
    import comfy.utils

    def heard(*given, **named):
        comfy.model_management.throw_exception_if_processing_interrupted()
        counted(*given, **named)

    theirs = comfy.utils.PROGRESS_BAR_HOOK
    comfy.utils.set_progress_bar_global_hook(heard)
    try:
        yield
    finally:
        comfy.utils.set_progress_bar_global_hook(theirs)


def watch_loaders():
    # type: () -> None
    """ComfyUI's loaders say "load" while they work, whichever station asked for the model; the one that reads
    a file tells which (read_files)."""
    import importlib

    from . import read_files

    for module, name in LOADERS:
        try:
            held = importlib.import_module(module)
        except ImportError:
            continue
        loader = getattr(held, name, None)
        if loader is None or getattr(loader, "_nyx_stage", False):
            continue

        def told(*given, _loader=loader, _reads=name == "load_torch_file", **named):
            if _reads and (given or "ckpt" in named):
                read_files.note(given[0] if given else named["ckpt"])
            with doing("load"):
                made = _loader(*given, **named)
            if _reads and (given or "ckpt" in named):
                read_files.mapped(given[0] if given else named["ckpt"], made[0] if isinstance(made, tuple) else made)
            return made

        told = functools.wraps(loader)(told)
        told._nyx_stage = True  # type: ignore[attr-defined]
        setattr(held, name, told)
