"""How the tests wait: for what they need to see, never for a time a fast machine would take.

A minute is the end of a wait for what never comes, not a measure of the work: a runner of GitHub with the other
tests beside it takes ten times as long as the machine a test was written on."""

import time


def wait_for(condition, seconds=60.0):
    """Whether it came true. Looked at once more at the end: the last pause may have been a long one."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if condition():
            return True
        time.sleep(0.02)
    return bool(condition())
