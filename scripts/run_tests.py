"""Run the Python tests (tests/test_*.py) module by module in parallel processes.

    python scripts/run_tests.py [--workers N] [--all-here] [pattern ...]

Each module runs in its own `python -m unittest` process, so modules with their own servers and
folders never share state. Prints each module that fails with its output, then one summary line
("Ran N tests in S s" and OK or FAILED, as unittest prints them); the exit code is 1 when any
module failed or erred. A module that has not ended after --limit seconds is stopped with all it started and
fails. What was skipped is said too, and why: without torch or the core much of the suite is, and
--all-here, for a computer that has them, makes each test skipped for want of them a failure.
"""
import argparse
import concurrent.futures
import os
import re
import signal
import subprocess
import sys
import time

TESTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tests")


# The reasons of a skip on a computer without what the program itself is installed with.
LACKS = re.compile(r"\btorch\b|\bcore\b|in this Python|PyAV|onnxruntime|node is not here", re.I)


def reasons(output):
    """Why tests of a module were skipped, as `unittest -v` says it: one for each."""
    return [said[1:-1] for said in re.findall(r"(?:^|\.\.\. )skipped ('.*'|\".*\")$", output, re.M)]


def stop(process):
    """The process with all it started: a venv's python.exe on Windows only starts the real one."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(process.pid)], capture_output=True)
    else:
        os.killpg(process.pid, signal.SIGKILL)


def run(module, limit):
    started = time.time()
    # The repository on the path, as a whole discover run has it once any module put it there.
    env = dict(os.environ, PYTHONPATH=os.pathsep.join(filter(None, [os.path.dirname(TESTS), os.environ.get("PYTHONPATH", "")])))
    process = subprocess.Popen([sys.executable, "-m", "unittest", "-v", module], cwd=TESTS, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               text=True, encoding="utf-8", errors="replace", start_new_session=os.name != "nt")
    try:
        output, code = process.communicate(timeout=limit)[0], process.returncode
    except subprocess.TimeoutExpired:
        stop(process)
        output, code = process.communicate()[0] + "\nNOT ENDED after %d s: stopped in the test named last." % limit, 1
    found = re.search(r"^Ran (\d+) tests?", output, re.M)
    return module, code, int(found.group(1)) if found else 0, reasons(output), time.time() - started, output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=min(8, os.cpu_count() or 2))
    parser.add_argument("--all-here", action="store_true")
    parser.add_argument("--limit", type=int, default=900, help="seconds a module may take")
    parser.add_argument("patterns", nargs="*")
    given = parser.parse_args()
    modules = sorted(name[:-3] for name in os.listdir(TESTS) if name.startswith("test_") and name.endswith(".py"))
    if given.patterns:
        modules = [one for one in modules if any(pattern in one for pattern in given.patterns)]
    started = time.time()
    failed, total, left = [], 0, {}
    with concurrent.futures.ThreadPoolExecutor(given.workers) as pool:
        for module, code, count, skipped, seconds, output in pool.map(lambda module: run(module, given.limit), modules):
            total += count
            if skipped:
                left[module] = skipped
                lacking = [one for one in skipped if given.all_here and LACKS.search(one)]
                if lacking:
                    failed.append("%s skipped: %s" % (module, "; ".join(sorted(set(lacking)))))
            if code != 0:
                failed.append(module)
                print("=" * 70 + "\nFAILED %s (%.0f s)\n%s" % (module, seconds, output.rstrip()[-6000:]), flush=True)
    print("Skipped %d%s" % (sum(map(len, left.values())), "".join("\n  %s: %s" % (module, "; ".join(sorted(set(why)))) for module, why in left.items())))
    print("Ran %d tests in %.1fs" % (total, time.time() - started))
    print("FAILED (%s)" % ", ".join(failed) if failed else "OK")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
