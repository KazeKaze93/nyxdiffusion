"""The model files read from the disk into memory, each as it was then: what is kept there is known by its name
alone, and a file of that name may have been deleted and another put in its place since. On Windows the file of
a loaded model cannot be written over, nor does the Recycle Bin take it, but it can be deleted or renamed away.

The weights stay a map of their file for as long as they are in memory: each keeps the path it came from
(`mapped`), so that what holds a file can be found and let go of before the file is deleted (`holds`)."""
import os
import threading
import types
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


MARK = "_nyx_file"  # on the storage of a tensor: the path of the file it is a map of


def place(path):
    # type: (Any) -> str
    """A path as it is compared: one file has one."""
    return os.path.normcase(os.path.realpath(os.fspath(path)))


def mapped(path, state):
    # type: (Any, Any) -> None
    """These tensors were read from the file: {name: tensor}."""
    if not isinstance(state, dict):
        return
    where = place(path)
    for tensor in state.values():
        try:
            setattr(tensor.untyped_storage(), MARK, where)
        except (AttributeError, NotImplementedError, RuntimeError):  # no tensor, or one without a storage of its own
            continue


_SHARED = (type, types.ModuleType, types.FrameType, threading.Thread, str, bytes, int, float)


def holds(thing, paths, but=()):
    # type: (Any, Any, Any) -> bool
    """Whether anything within reach of `thing` is a map of one of these files (place()). What classes, modules
    and the things in `but` lead to is everybody's, not its own."""
    import gc

    import torch

    seen, left = {id(one) for one in but}, [thing]
    while left:
        one = left.pop()
        if id(one) in seen or isinstance(one, _SHARED):
            continue
        seen.add(id(one))
        if isinstance(one, torch.Tensor):
            try:
                if getattr(one.untyped_storage(), MARK, None) in paths:
                    return True
            except (NotImplementedError, RuntimeError):
                pass
        if isinstance(one, types.FunctionType):  # its globals are the module's
            left.extend(one.__closure__ or ())
            left.extend(one.__defaults__ or ())
            continue
        left.extend(gc.get_referents(one))
    return False


def forget():
    # type: () -> None
    """Nothing of what was read is in memory any more."""
    with _LOCK:
        _READ.clear()
