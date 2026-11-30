"""One index file kept by more than one program.

NyxxWorks can be loaded by two hosts at once from the same folder (reForge and ComfyUI, linked
to one copy), and both then keep the same library. Each holds the index in memory, so without
care the one that writes last would undo what the other wrote.

A Guard is used as `with guard:` around every reading and every change of such an index. It
lets one thread of one program in at a time, and before that it has the index read again when
the file has changed since this program last read or wrote it.
"""
import os
import threading
import time
from typing import Any, Callable

STALE = 15.0     # seconds after which a lock left behind by a program that died is taken over
PATIENCE = 10.0  # seconds to wait for another program before going on regardless


class Guard(object):
    def __init__(self, path, reload):
        # type: (str, Callable[[], None]) -> None
        """path: the index file. reload(): read it into memory again."""
        self.path = path
        self._lock_file = path + ".lock"
        self._reload = reload
        self._thread = threading.RLock()
        self._depth = 0
        self._stamp = None  # type: Any

    def _now(self):
        try:
            found = os.stat(self.path)
            return found.st_mtime_ns, found.st_size
        except OSError:
            return None

    def _take(self):
        end = time.time() + PATIENCE
        while True:
            try:
                os.close(os.open(self._lock_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
                return True
            except FileExistsError:
                try:
                    if time.time() - os.path.getmtime(self._lock_file) > STALE:
                        os.remove(self._lock_file)
                        continue
                except OSError:
                    continue  # gone meanwhile: try again at once
            except OSError:
                return False  # the folder cannot be written to: nothing to guard with
            if time.time() > end:
                return False  # better to go on than to hang the page
            time.sleep(0.01)

    def __enter__(self):
        self._thread.acquire()
        self._depth += 1
        if self._depth == 1:
            self._held = self._take()
            stamp = self._now()
            if stamp != self._stamp:
                self._reload()
                self._stamp = stamp
        return self

    def __exit__(self, *_error):
        self._depth -= 1
        if self._depth == 0 and self._held:
            try:
                os.remove(self._lock_file)
            except OSError:
                pass
        self._thread.release()
        return False

    def saved(self):
        """The index was just written by this program: what is in memory is what is on disk."""
        self._stamp = self._now()
