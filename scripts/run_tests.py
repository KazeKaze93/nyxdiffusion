"""Run the Python tests (tests/test_*.py) module by module in parallel processes.

    python scripts/run_tests.py [--workers N] [--most-skipped N] [pattern ...]

Each module runs in its own `python -m unittest` process, so modules with their own servers and
folders never share state. Prints each module that fails with its output, then one summary line
("Ran N tests in S s" and OK or FAILED, as unittest prints them); the exit code is 1 when any
module failed or erred. How many were skipped is said too: without torch or the core much of the suite
skips without a word, and --most-skipped makes more than that a failure.
"""
import argparse
import concurrent.futures
import os
import re
import subprocess
import sys
import time

TESTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tests")


def run(module):
    started = time.time()
    # The repository on the path, as a whole discover run has it once any module put it there.
    env = dict(os.environ, PYTHONPATH=os.pathsep.join(filter(None, [os.path.dirname(TESTS), os.environ.get("PYTHONPATH", "")])))
    done = subprocess.run([sys.executable, "-m", "unittest", module], cwd=TESTS, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    output = done.stdout + done.stderr
    found = re.search(r"^Ran (\d+) tests?", output, re.M)
    skipped = re.search(r"^(?:OK|FAILED) \(.*?skipped=(\d+)", output, re.M)
    return module, done.returncode, int(found.group(1)) if found else 0, int(skipped.group(1)) if skipped else 0, time.time() - started, output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=min(8, os.cpu_count() or 2))
    parser.add_argument("--most-skipped", type=int)
    parser.add_argument("patterns", nargs="*")
    given = parser.parse_args()
    modules = sorted(name[:-3] for name in os.listdir(TESTS) if name.startswith("test_") and name.endswith(".py"))
    if given.patterns:
        modules = [one for one in modules if any(pattern in one for pattern in given.patterns)]
    started = time.time()
    failed, total, left = [], 0, {}
    with concurrent.futures.ThreadPoolExecutor(given.workers) as pool:
        for module, code, count, skipped, seconds, output in pool.map(run, modules):
            total += count
            if skipped:
                left[module] = skipped
            if code != 0:
                failed.append(module)
                print("=" * 70 + "\nFAILED %s (%.0f s)\n%s" % (module, seconds, output.rstrip()[-6000:]), flush=True)
    print("Skipped %d%s" % (sum(left.values()), "".join(", %s %d" % one for one in left.items())))
    if given.most_skipped is not None and sum(left.values()) > given.most_skipped:
        failed.append("more than %d skipped" % given.most_skipped)
    print("Ran %d tests in %.1fs" % (total, time.time() - started))
    print("FAILED (%s)" % ", ".join(failed) if failed else "OK")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
