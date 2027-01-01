import glob
import io
import os
import re
import sys
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from waiting import wait_for  # noqa: E402

SHORT = re.compile(r"\b(?:end|until|deadline) = time\.(?:time|monotonic)\(\) \+ ([0-9.]+)|\.(?:wait|join)\((?:timeout=)?([0-9.]+)\)|def (?:wait_for|until|wait_until)\(.*seconds=([0-9.]+)")


class WaitingTest(unittest.TestCase):
    def test_a_wait_ends_by_what_is_waited_for(self):
        """[REL-010] Tests that gave a fast machine's seconds to a runner of GitHub failed there on nothing. A wait of
        less than a minute says on its line why it is one."""
        short = []
        for path in sorted(glob.glob(os.path.join(HERE, "*.py"))):
            with io.open(path, encoding="utf-8") as handle:
                for number, line in enumerate(handle, 1):
                    for found in SHORT.finditer(line):
                        seconds = float(next(one for one in found.groups() if one))
                        if 2 < seconds < 60 and "#" not in line:
                            short.append("%s:%d: %s" % (os.path.basename(path), number, line.strip()))
        self.assertEqual(short, [])

    def test_what_comes_late_is_seen_and_what_never_comes_is_told(self):
        come = threading.Event()
        threading.Timer(0.3, come.set).start()
        self.assertTrue(wait_for(come.is_set))
        began = time.monotonic()
        self.assertFalse(wait_for(lambda: False, 0.1))
        self.assertLess(time.monotonic() - began, 30)


if __name__ == "__main__":
    unittest.main()
