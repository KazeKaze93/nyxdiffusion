"""A lock file held as a program that lives holds it, for the tests of who waits for whom. A file alone is one
left behind by a program that died: outside Windows it is taken over at once (shared._alive, lockfile.rs)."""
import os

from nyxdiffusion import shared


def hold(path):
    """The lock of that path, held here; what is given back lets go of it, as shared.Guard does."""
    held = shared._made(path)

    def let_go():
        # On Windows an open file cannot be deleted; elsewhere it goes while it is held.
        for step in (lambda: os.close(held), lambda: os.remove(path))[::1 if os.name == "nt" else -1]:
            step()

    return let_go
