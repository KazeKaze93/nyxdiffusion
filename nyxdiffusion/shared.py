"""One index file kept by more than one program.

NyxDiffusion can be loaded by two hosts at once from the same folder (reForge and ComfyUI, linked
to one copy), and both then keep the same library. Each holds the index in memory, so without
care the one that writes last would undo what the other wrote.

A Guard is used as `with guard:` around every reading and every change of such an index. It
lets one thread of one program in at a time, and before that it has the index read again when
the file has changed since this program last read or wrote it.
"""
import contextlib
import json
import os
import threading
import time
from typing import Any, Callable, Optional

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None  # type: ignore

# Seconds after which a lock left behind by a program that died is taken over. On Windows one that
# lives keeps the file open and nobody can take it away, so the wait need not be long. Elsewhere it is
# told by the system's own lock on the file (_alive()), and this is for a disk that has none.
STALE = 2.0 if os.name == "nt" else 15.0
PATIENCE = 10.0  # seconds to wait for another program; what is read is then read without it, a write is refused (Guard.sure)
# On Windows a lock file another program is just taking away cannot be made for that moment
# (access denied): it is tried again for this long before the folder is taken as one that cannot
# be written to. Going on without the lock there lost writes (tests/test_looks_rust.py), and
# so did adding up refusals that came apart from each other during one long wait.
DENIED = 1.0
HELD = 2.0  # seconds to ask again for a file another program lets nobody read


def checked(folder, hashes):
    # type: (str, dict) -> list
    """What is asked of uv or pip to install these packages and no others: each held to the sha256 given for it,
    and one that comes as source built with the setuptools that are here, so that nothing else is fetched for it."""
    path = os.path.join(folder, "packages.txt")
    with open(path, "w", encoding="utf-8") as file:
        for name, known in hashes.items():
            file.write(" ".join([name] + ["--hash=sha256:" + one for one in known]) + "\n")
    return ["--require-hashes", "--no-build-isolation", "-r", path]


def read_kept(path):
    # type: (str) -> Any
    """A JSON file of the data folder that is written anew whole: what it holds, None where it is
    not there. One another program holds for a moment is asked for again (HELD), and is then
    Unread: who changes the file writes nothing then, or all that was in it would be gone. One
    that is damaged is kept beside as <name>.damaged (py::read_kept of the app's server does the
    same) before it is taken as empty: the next write would else take away what a person could
    still save from it. Without that copy it is Unread as well."""
    end = time.time() + HELD
    while True:
        try:
            with open(path, "rb") as handle:
                raw = handle.read()
            break
        except FileNotFoundError:
            return None
        except OSError:
            if time.time() > end:
                print("%s cannot be read now: another program holds it" % path, flush=True)
                raise Unread()
            time.sleep(0.02)
    try:
        return json.loads(raw.decode("utf-8-sig"))
    except ValueError:
        pass
    if raw:
        put_aside(path, raw)
    return None


def put_aside(path, raw=None):
    # type: (str, Optional[bytes]) -> str
    """A copy of a file that cannot be used beside it, as <name>.damaged, .damaged-2 and so on: those
    of earlier damages stay, and the same bytes are kept once. The name of the copy; Unread when it
    cannot be made."""
    try:
        if raw is None:
            with open(path, "rb") as handle:
                raw = handle.read()
        for number in range(1, 100):
            beside = path + ".damaged" + ("" if number == 1 else "-%d" % number)
            if os.path.isfile(beside):
                with open(beside, "rb") as handle:
                    if handle.read() == raw:
                        return os.path.basename(beside)
            elif not os.path.exists(beside):
                print("%s is damaged; it is kept beside as %s" % (path, os.path.basename(beside)), flush=True)
                try:
                    with open(beside, "xb") as handle:
                        handle.write(raw)
                except OSError:
                    with contextlib.suppress(OSError):
                        os.remove(beside)  # half of a copy is none
                    raise
                return os.path.basename(beside)
    except OSError as error:
        print("%s is damaged and could not be kept beside: %s" % (path, error), flush=True)
    raise Unread()


def shown(read, *given):
    """What `read` gives to show it, None while the file cannot be read. Never to write it again."""
    try:
        return read(*given)
    except Unread:
        return None


def settled(handle):
    """The file just written is on the disk, not only in the memory of the system: asked before it
    takes the place of the old one, or a power cut leaves an empty file and the old one gone."""
    handle.flush()
    os.fsync(handle.fileno())


class Busy(OSError):
    """A write refused because another program holds the file: nothing was changed, it can be asked again."""

    def __init__(self):
        OSError.__init__(self, "The library is busy: another program is changing it, or its folder cannot be written to. "
                               "Nothing was changed. Try again in a moment.")


class Unread(Busy):
    """A file that is there and that another program lets nobody read now: what is in it is not known, and it
    is not written over."""


def _own(path, handle):
    # type: (str, int) -> bool
    """Whether the lock file that is open here is still the one of that name."""
    try:
        return os.path.samestat(os.fstat(handle), os.stat(path))
    except OSError:
        return False


def _made(path):
    # type: (str) -> int
    """The lock file made, only if it is not there, and open while it is held: Windows then lets nobody take it
    away, elsewhere the system's lock on it goes when its program ends, however it ends (lockfile.rs has the same)."""
    handle = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    if fcntl is not None:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            taken = False
        except BlockingIOError:
            taken = True  # another looked at it before it was locked, and takes it for one left behind
        except OSError:
            taken = False  # a disk without such locks
        if taken or not _own(path, handle):
            os.close(handle)
            raise FileExistsError(path)
    return handle


def _alive(path):
    # type: (str) -> Optional[bool]
    """Whether the program that made a lock file lives: False once the file was taken away here, None where it
    cannot be told and its age has to do."""
    if fcntl is None:
        return None
    try:
        handle = os.open(path, os.O_RDONLY)
    except OSError:
        return None
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if _own(path, handle):
            os.remove(path)
        return False
    except BlockingIOError:
        return True
    except OSError:
        return None
    finally:
        os.close(handle)


class Guard(object):
    def __init__(self, path, reload):
        # type: (str, Callable[[], None]) -> None
        """path: the index file. reload(): read it into memory again."""
        self.path = path
        self._lock_file = path + ".lock"
        self._reload = reload
        self._thread = threading.RLock()
        self._depth = 0
        self._held = None  # type: Any  # the lock file, open, while it is held
        self._nowhere = False  # there was no folder to make it in
        self._stamp = None  # type: Any
        self._unread = False  # the index is there and could not be read: what is in memory is not written over it

    def _now(self):
        try:
            found = os.stat(self.path)
            return found.st_mtime_ns, found.st_size
        except OSError:
            return None

    def _take(self):
        end = time.time() + PATIENCE
        denied, self._nowhere = None, False
        while True:
            try:
                return _made(self._lock_file)
            except FileExistsError:
                denied = None  # it can be made here: the next refusal is counted anew
                lives = _alive(self._lock_file)
                if lives is False and time.time() <= end:
                    continue
                try:
                    if lives is None and time.time() - os.path.getmtime(self._lock_file) > STALE:
                        os.remove(self._lock_file)
                        continue
                except FileNotFoundError:
                    continue  # gone meanwhile: try again at once
                except OSError:
                    pass  # its program lives and holds it: waited for
            except PermissionError:
                denied = time.time() if denied is None else denied
                if time.time() - denied > DENIED:
                    return None  # the folder cannot be written to: nothing to guard with
            except FileNotFoundError:
                self._nowhere = True
                return None
            except OSError:
                return None  # the folder cannot be written to: nothing to guard with
            if time.time() > end:
                return None  # the page is not to hang: it is read without the lock, a write is refused
            time.sleep(0.01)

    def __enter__(self):
        self._thread.acquire()
        self._depth += 1
        if self._depth == 1:
            self._held = self._take()
            try:
                stamp = self._now()
                if stamp != self._stamp or self._unread:
                    try:
                        self._reload()
                        self._stamp, self._unread = stamp, False
                    except Unread:  # reading goes on with what was known, a write is refused (sure)
                        self._unread = True
            except BaseException:
                # Not held after all: a failed read must not leave the lock to the next caller,
                # who would wait it out.
                self.__exit__()
                raise
        return self

    def __exit__(self, *_error):
        self._depth -= 1
        if self._depth == 0 and self._held is not None:
            held, self._held = self._held, None
            # Elsewhere than on Windows it may have been taken over: another's is not taken away. And there the
            # file goes before the lock on it, or the next one finds a file nobody holds.
            own = os.name == "nt" or _own(self._lock_file, held)
            if os.name == "nt":
                os.close(held)
            try:
                if own:
                    os.remove(self._lock_file)
            except OSError:
                pass
            if os.name != "nt":
                os.close(held)
        self._thread.release()
        return False

    def sure(self):
        """Asked before every write: without the lock another program's change would be lost."""
        if self._held is None and self._depth and self._nowhere:
            os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)  # the first thing kept there
            self._held = self._take()
        if self._held is None or self._unread:
            self.forget()
            raise Busy()

    def forget(self):
        """What is in memory is not what is on disk (a write failed): it is read again next time."""
        self._stamp = None

    def saved(self):
        """The index was just written by this program: what is in memory is what is on disk."""
        self._stamp = self._now()


# ---------------------------------------------------------------- model files

_headers = {}  # type: Dict[Any, Dict[str, Any]]  # the header of a file, by (path, changed, size)


def tensors_of(path):
    # type: (str) -> Dict[str, Any]
    """What a .safetensors or .gguf file says it holds, {tensor name: {"shape": [...], ...}},
    read from its header alone: a few hundred kilobytes at the start of a file of gigabytes.
    Empty for a file of another kind, a broken one, or one that is not there."""
    try:
        stat = os.stat(path)
    except OSError:
        return {}
    known = (path, stat.st_mtime, stat.st_size)
    if known not in _headers:
        found = {}
        if path.lower().endswith((".safetensors", ".sft")):
            try:
                with open(path, "rb") as handle:
                    length = int.from_bytes(handle.read(8), "little")
                    read = json.loads(handle.read(length).decode("utf-8")) if 0 < length < 200 * 1024 * 1024 else {}
                found = read if isinstance(read, dict) else {}
            except (OSError, ValueError, UnicodeDecodeError):
                found = {}
        elif path.lower().endswith(".gguf"):
            from . import gguf_models

            found = gguf_models.header(path)
        _headers[known] = found
    return _headers[known]


def is_checkpoint(path):
    # type: (str) -> bool
    """Can this file be a checkpoint of the SD family: a model with its text encoder and VAE in
    one file? A .safetensors file is one when it has the first layer of an SD UNet. A file
    whose header cannot be read (a .ckpt) is given the benefit of the doubt."""
    tensors = tensors_of(path)
    if not tensors:
        return not path.lower().endswith((".safetensors", ".sft"))
    return any(name.endswith("input_blocks.0.0.weight") for name in tensors)
