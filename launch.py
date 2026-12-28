"""NyxDiffusion without its window: the page in a browser, from a copy of the repository.

    python launch.py [--port 8290] [--data FOLDER] [--models-root FOLDER | --models-dir FOLDER]
                     [--engine-dir FOLDER] [--cpu] [ARGS FOR THE CORE]
    python launch.py --fetch      only fetches the server of this version, or says it is there

The server is a Rust program and the page is built, so neither is in the repository: they come in
an archive of the release of this version (app/scripts/pack-server.mjs makes it), which is checked
against the release's SHA256SUMS and unpacked into Engine/server/VERSION. --from FILE takes an
archive that is on the disk already. The Python that runs this file runs the engine too, so it
needs the packages of app/python: python.lock, or python-cpu.lock without an NVIDIA card (on Linux
python-linux.lock and python-cpu-linux.lock).

The pictures and settings are in Library/ of this folder, the models in models/, unless other
folders are given; --models-root is one laid out as Stability Matrix lays out its models.
The page keeps its look by its address, so the port is the same each time: a port in use is an
error, not a reason to take another.
"""
import argparse
import hashlib
import http.client
import importlib.metadata
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
WINDOWS = os.name == "nt"
RELEASES = "https://github.com/KazeKaze93/nyxdiffusion/releases/download"
PORT = 8290  # not the desktop program's 8190: both may run
STARTING = 15 * 60  # seconds the engine has to answer
# As the desktop program does it (engine.rs): the pauses before an engine that stopped after it was
# ready is started again, one for each try; a run of ten minutes counts the tries anew.
PAUSES = (2, 8, 30)
RAN_LONG = 10 * 60
# The line a program that starts this one waits for (Stability Matrix does): kept as it is.
READY = "NyxDiffusion is ready: http://127.0.0.1:%d/"
# As the desktop program runs the engine without a card (ON_PROCESSOR in engine.rs).
ON_PROCESSOR = ["--cpu", "--use-pytorch-cross-attention"]

KEYS = ("CIVITAI_API_KEY", "HF_TOKEN")


class Trouble(Exception):
    """Said to the user as it is, without a traceback."""


def say(text):
    print("NyxDiffusion: %s" % text, flush=True)


def version():
    with open(os.path.join(HERE, "app", "src-tauri", "tauri.conf.json"), encoding="utf-8") as handle:
        return json.load(handle)["version"]


def archive_name(number):
    return "NyxDiffusion_%s_server_%s" % (number, "windows-x64.zip" if WINDOWS else "linux-x64.tar.gz")


def server_in(folder):
    return os.path.join(folder, "nyxd-serve.exe" if WINDOWS else "nyxd-serve")


def is_whole(folder):
    # The mark is written last, before the folder gets its name.
    return os.path.isfile(os.path.join(folder, "whole")) and os.path.isfile(server_in(folder))


# The archive


def opened(address):
    try:
        return urllib.request.urlopen(urllib.request.Request(address, headers={"User-Agent": "NyxDiffusion"}), timeout=60)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise Trouble("%s is not there: this version has no release, or its release has no server." % address)
        raise Trouble("%s answered %s." % (address, error.code))
    except (OSError, ValueError) as error:
        raise Trouble("%s could not be reached: %s" % (address, error))


def sum_of(path):
    made = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            made.update(block)
    return made.hexdigest()


def wanted_sum(sums, name):
    for line in sums.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1].lstrip("*") == name:
            return parts[0].lower()
    raise Trouble("The release's SHA256SUMS does not name %s." % name)


def download(number, into):
    """The archive of this version in `into`, its sum checked."""
    name = archive_name(number)
    place = "%s/v%s" % (RELEASES, number)
    with opened("%s/SHA256SUMS" % place) as answer:
        wanted = wanted_sum(answer.read().decode("utf-8"), name)
    path = os.path.join(into, name)
    say("fetching %s" % name)
    try:
        with opened("%s/%s" % (place, name)) as answer, open(path, "wb") as handle:
            total, done, said = int(answer.headers.get("Content-Length") or 0), 0, 0
            for block in iter(lambda: answer.read(1 << 20), b""):
                handle.write(block)
                done += len(block)
                if total and done * 10 // total > said:
                    said = done * 10 // total
                    say("%d%% of %.0f MB" % (said * 10, total / 1048576))
    except OSError as error:
        raise Trouble("The download of %s broke off: %s" % (name, error))
    if sum_of(path) != wanted:
        raise Trouble("%s is not the file of the release (its sha256 is another), so it was thrown away. Try again." % name)
    return path


def unpack(path, into):
    try:
        if path.endswith(".zip"):
            with zipfile.ZipFile(path) as archive:
                archive.extractall(into)
        else:
            with tarfile.open(path) as archive:
                archive.extractall(into, filter="data")
    except (zipfile.BadZipFile, tarfile.TarError, EOFError, OSError) as error:
        raise Trouble("%s could not be unpacked: %s" % (os.path.basename(path), error))
    if not os.path.isfile(server_in(into)) or not os.path.isfile(os.path.join(into, "nyxdiffusion", "engine.py")):
        raise Trouble("%s has no server in it." % os.path.basename(path))


def replace(folder, fresh, aside):
    """The fresh folder in the place of another. The old one is taken aside whole and comes back
    when the fresh one cannot take its place; nothing is touched while a program runs from it."""
    if os.path.isfile(server_in(folder)):
        with open(server_in(folder), "r+b"):  # the system refuses this for a program that runs
            pass
    shutil.rmtree(aside, ignore_errors=True)
    if os.path.isdir(folder):
        os.rename(folder, aside)
    try:
        os.rename(fresh, folder)
    except OSError:
        if os.path.isdir(aside):
            os.rename(aside, folder)
        raise
    shutil.rmtree(aside, ignore_errors=True)


def fetched(engine_dir, given=""):
    """The folder with the server, the page and the engine's code of this version. The ones of
    other versions go once this one is whole; an attempt that failed leaves them."""
    number = version()
    servers = os.path.join(engine_dir, "server")
    folder = os.path.join(servers, number)
    aside = os.path.join(servers, "%s.old" % number)
    if not os.path.isdir(folder) and is_whole(aside):
        os.rename(aside, folder)  # it stopped between the two renames below
    if is_whole(folder) and not given:
        return folder
    fresh = os.path.join(servers, "%s.new" % number)
    shutil.rmtree(fresh, ignore_errors=True)
    os.makedirs(fresh)
    parts = os.path.join(servers, "download")
    os.makedirs(parts, exist_ok=True)
    try:
        unpack(os.path.abspath(given) if given else download(number, parts), fresh)
        with open(os.path.join(fresh, "whole"), "w", encoding="utf-8") as handle:
            handle.write(number)
        try:
            replace(folder, fresh, aside)
        except OSError as error:
            raise Trouble("%s could not be replaced (is NyxDiffusion running from it?): %s" % (folder, error))
    finally:
        shutil.rmtree(parts, ignore_errors=True)
        shutil.rmtree(fresh, ignore_errors=True)
    for name in os.listdir(servers):
        if name != number:
            shutil.rmtree(os.path.join(servers, name), ignore_errors=True)
    say("the server of %s is in %s" % (number, folder))
    return folder


# The two processes


def end_with_this():
    """What is started from here ends with this process, however it ends: on Windows by a job this
    process is in itself. The handle is kept open on purpose. For Linux see `started`."""
    if not WINDOWS:
        return
    import ctypes
    from ctypes import wintypes

    class Basic(ctypes.Structure):
        _fields_ = [("a", ctypes.c_int64), ("b", ctypes.c_int64), ("flags", wintypes.DWORD), ("c", ctypes.c_size_t), ("d", ctypes.c_size_t),
                    ("e", wintypes.DWORD), ("f", ctypes.c_size_t), ("g", wintypes.DWORD), ("h", wintypes.DWORD)]

    class Limits(ctypes.Structure):
        _fields_ = [("basic", Basic), ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    job = kernel.CreateJobObjectW(None, None)
    limits = Limits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    extended = 9  # JobObjectExtendedLimitInformation
    if not job or not kernel.SetInformationJobObject(job, extended, ctypes.byref(limits), ctypes.sizeof(limits)) \
            or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        say("the engine may stay behind if this program is killed (error %d)" % ctypes.get_last_error())


def started(command, folder, environment):
    more = {}
    if sys.platform.startswith("linux"):
        import ctypes

        libc = ctypes.CDLL(None)
        # PR_SET_PDEATHSIG: SIGTERM when this process dies, as the desktop program does it.
        more = {"preexec_fn": lambda: libc.prctl(1, signal.SIGTERM), "start_new_session": True}
    return subprocess.Popen(command, cwd=folder, env=environment, stdin=subprocess.DEVNULL, **more)


def stop(processes):
    """Ends them with what they started; on Windows the job takes the rest when this one ends."""
    def told(process, how):
        try:
            if WINDOWS:
                process.terminate()
            else:
                os.killpg(process.pid, how)
        except OSError:
            pass

    for process in processes:
        told(process, signal.SIGTERM)
    until = time.monotonic() + 5
    for process in processes:
        try:
            process.wait(max(0.1, until - time.monotonic()))
        except subprocess.TimeoutExpired:
            process.kill()
    if not WINDOWS:
        for process in processes:
            told(process, signal.SIGKILL)


def clean(environment):
    """Without what would change which Python and packages the engine runs on, or where uv looks."""
    kept = {name: value for name, value in environment.items()
            if not name.upper().startswith(("PYTHON", "UV_")) and name.upper() not in ("VIRTUAL_ENV", "CONDA_PREFIX")}
    kept.update(PYTHONNOUSERSITE="1", PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
    return kept


def is_free(port):
    with socket.socket() as one:
        if not WINDOWS:
            one.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            one.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def free_port():
    """A port for the engine, never one of those the system gives to outgoing connections (from
    32768 on Linux, 49152 on Windows): asking such a port before the engine listens there can
    connect to itself, and then it is taken."""
    for _ in range(200):
        port = 20000 + secrets.randbelow(12000)
        if is_free(port):
            return port
    raise Trouble("No free port was found for the engine.")


def answers(port, key):
    asked = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/options" % port, headers={"x-nyxd-worker-key": key})
    try:
        # Never through a proxy of the system's.
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(asked, timeout=5) as answer:
            return answer.status == 200
    except (OSError, ValueError, http.client.HTTPException):
        return False


def for_processor():
    """Whether the torch that is installed runs on the processor alone; None without torch."""
    try:
        return importlib.metadata.version("torch").endswith("+cpu")
    except importlib.metadata.PackageNotFoundError:
        return None


def commands(code, args, more, worker):
    data = os.path.abspath(args.data)
    packs = ["--styles", os.path.join(data, "styles"), "--style-grid", os.path.join(data, "style_grid")]
    server = [server_in(code), "--port", str(args.port), "--worker", str(worker), "--data", data, "--code", code] + packs
    models = ["--models-root", os.path.abspath(args.models_root)] if args.models_root else ["--models-dir", os.path.abspath(args.models_dir)]
    engine = [sys.executable, "-u", os.path.join(code, "nyxdiffusion", "engine.py"), "--port", str(worker), "--data", data,
              "--engine-dir", os.path.abspath(args.engine_dir), "--uv", os.path.join(code, "uv", "uv.exe" if WINDOWS else "uv"),
              "--core", os.path.join(code, "core")] + models + packs
    return server, engine + (["--"] + more if more else [])


def again(tries, ran):
    """The tries counted with the next one after a run of `ran` seconds; None when there is none."""
    tries = 0 if ran >= RAN_LONG else tries
    return tries + 1 if tries < len(PAUSES) else None


def run(code, args, more):
    for folder in (args.data, args.engine_dir, args.models_root or args.models_dir):
        os.makedirs(folder, exist_ok=True)
    if not is_free(args.port):
        raise Trouble("Port %d is in use: NyxDiffusion runs already, or another program has it. Give another with --port." % args.port)
    worker, key = free_port(), secrets.token_hex(24)
    server, engine = commands(code, args, more, worker)
    environment = clean(os.environ)
    environment["NYXD_WORKER_KEY"] = key
    end_with_this()
    # Only the server asks Civitai and Hugging Face. It keeps the job line too; the engine takes its jobs from there.
    own = {name: value for name, value in environment.items() if name.upper() not in KEYS}
    own["NYXD_SERVER"] = "http://127.0.0.1:%d" % args.port
    processes = [started(server, code, environment)]
    try:
        tries = 0
        while True:
            processes[1:] = [started(engine, code, own)]
            began, since = time.monotonic(), None
            while processes[1].poll() is None:
                if processes[0].poll() is not None:
                    raise Trouble("The server stopped (exit code %s): the lines above say why." % processes[0].returncode)
                if since is None and answers(worker, key):
                    since = time.monotonic()
                    # Said at the first start alone: whoever waits for it opens the page then.
                    if not tries:
                        print(READY % args.port, flush=True)
                    else:
                        say("the engine answers again")
                elif since is None and time.monotonic() - began > STARTING:
                    raise Trouble("The engine did not answer in %d minutes." % (STARTING // 60))
                time.sleep(0.5)
            how = "The engine stopped (exit code %s)" % processes[1].returncode
            # A broken setup is not mended by trying again.
            if since is None:
                raise Trouble("%s while starting: the lines above say why." % how)
            tries = again(tries, time.monotonic() - since)
            if tries is None:
                raise Trouble("%s %d times in a row, so it is not started again." % (how, len(PAUSES) + 1))
            stop(processes[1:])  # what it had started goes with it
            pause = PAUSES[tries - 1]
            say("%s. Started again in %d s, try %d of %d." % (how, pause, tries, len(PAUSES)))
            time.sleep(pause)
    finally:
        stop(processes)


def parse(argv):
    given, after = list(argv), []
    if "--" in given:
        given, after = given[:given.index("--")], given[given.index("--") + 1:]
    parser = argparse.ArgumentParser(prog="launch.py", description="NyxDiffusion without its window: the page in a browser.",
                                     epilog="Anything else goes to ComfyUI's core: --lowvram, --reserve-vram 2 and the like.", allow_abbrev=False)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--data", default=os.path.join(HERE, "Library"), help="the folder for pictures and settings")
    parser.add_argument("--models-root", default="", help="a folder of models laid out as Stability Matrix's")
    parser.add_argument("--models-dir", default=os.path.join(HERE, "models"), help="a folder of models laid out as ComfyUI's models/")
    parser.add_argument("--engine-dir", default=os.path.join(HERE, "Engine"), help="the folder for the engine's own files")
    parser.add_argument("--cpu", action="store_true", help="run on the processor (so it is anyway with torch for the processor)")
    parser.add_argument("--fetch", action="store_true", help="only fetch the server of this version")
    parser.add_argument("--from", dest="given", default="", metavar="FILE", help="an archive of the server that is on the disk")
    args, more = parser.parse_known_args(given)
    return args, more + after


def main(argv=None):
    args, more = parse(sys.argv[1:] if argv is None else argv)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        code = fetched(os.path.abspath(args.engine_dir), args.given)
        if args.fetch:
            return 0
        processor = for_processor()
        if processor is None:
            raise Trouble("This Python (%s) has no torch: install the packages of app/python first." % sys.executable)
        if (args.cpu or processor) and "--cpu" not in more:
            more = ON_PROCESSOR + more
        run(code, args, more)
    except Trouble as trouble:
        print("NyxDiffusion: %s" % trouble, file=sys.stderr, flush=True)
        return 1
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
