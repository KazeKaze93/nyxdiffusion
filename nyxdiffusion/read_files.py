"""The model files read from the disk into memory, each as it was then: what is kept there is known by its name
alone, and a file of that name may have been deleted and another put in its place since. On Windows the file of
a loaded model cannot be written over, but it can be deleted or renamed away."""
import os
import threading
from typing import Any, Callable, Dict, List, Optional, Tuple

_LOCK = threading.Lock()
_READ = {}  # type: Dict[str, Tuple[int, int]]  # path: what it was when it was read


def state_of(path):
    # type: (str) -> Optional[Tuple[int, int]]
    """(changed, size) of a file; None for one that is not there."""
    try:
        about = os.stat(path)
    except (OSError, TypeError, ValueError):
        return None
    return about.st_mtime_ns, about.st_size


def note(path):
    # type: (Any) -> None
    """This file is about to be read: told before, so that one replaced meanwhile counts as changed."""
    now = state_of(path)
    if now is not None:
        with _LOCK:
            _READ[os.path.abspath(path)] = now


def changed(kept=lambda path: True):
    # type: (Callable[[str], bool]) -> List[str]
    """The files read, of those `kept` says stay in memory, that are others on the disk now. One that is gone is
    not among them: a disk may be away for a moment, and there is nothing to read in its place."""
    with _LOCK:
        read = dict(_READ)
    return [path for path, was in read.items() if kept(path) and state_of(path) not in (None, was)]


def forget():
    # type: () -> None
    """Nothing of what was read is in memory any more."""
    with _LOCK:
        _READ.clear()
