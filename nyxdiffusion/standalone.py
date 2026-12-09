"""NyxDiffusion on its own: ComfyUI runs as the engine only, and its address opens NyxDiffusion.

    python nyxdiffusion/standalone.py [--comfyui FOLDER] [--port 8190] [--listen 127.0.0.1]
                                   [--nodes NAME ...] [--no-browser] [-- ARGS FOR COMFYUI]

ComfyUI is started with its own Python (its venv, or the portable build's python_embeded)
with NyxDiffusion's page in place of its own (--front-end-root ui/dist): there is no node graph,
and the page at / is NyxDiffusion. ComfyUI loads only NyxDiffusion and the node packs NyxDiffusion
uses that it has (KNOWN_PACKS), so the other node packs of that install take no part; its
models, its extra_model_paths.yaml and its settings are the ones it always has. Pictures go
to NyxDiffusion's own data folder, the same one it has inside ComfyUI.

Where ComfyUI is: --comfyui, else NYXDIFFUSION_COMFYUI, else the one used last time (kept in
data/standalone.json), else a ComfyUI folder beside this one or a few levels up (Stability
Matrix keeps its packages side by side). Runs on any Python 3.9 or newer: nothing here
imports more than the standard library.
"""
import argparse
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the repository
DATA_DIR = os.environ.get("NYXDIFFUSION_DATA") or os.environ.get("NYXXWORKS_DATA") or os.path.join(HERE, "data")
REMEMBERED = "standalone.json"
DEFAULT_PORT = 8190
# Node packs NyxDiffusion uses on ComfyUI, by folder name in lower case: the preprocessors of its
# guides, and the detectors of going over details after finishing.
KNOWN_PACKS = ("comfyui_controlnet_aux", "comfyui-impact-pack", "comfyui-impact-subpack")


def is_comfyui(folder):
    # type: (str) -> bool
    return bool(folder) and os.path.isfile(os.path.join(folder, "main.py")) and os.path.isdir(os.path.join(folder, "comfy"))


def remembered(data_dir):
    # type: (str) -> str
    try:
        with open(os.path.join(data_dir, REMEMBERED), encoding="utf-8") as text:
            return str(json.load(text).get("comfyui") or "")
    except (OSError, ValueError, AttributeError):
        return ""


def remember(data_dir, folder):
    # type: (str, str) -> None
    try:
        os.makedirs(data_dir, exist_ok=True)
        with open(os.path.join(data_dir, REMEMBERED), "w", encoding="utf-8") as text:
            json.dump({"comfyui": folder}, text, indent=1)
    except OSError:
        pass  # only a convenience


def nearby(start):
    # type: (str) -> list
    """ComfyUI folders beside the repository or a few levels up, nearest first."""
    found = []
    folder = start
    for _ in range(4):
        folder = os.path.dirname(folder)
        for name in ("ComfyUI", "comfyui", "ComfyUI_windows_portable"):
            for candidate in (os.path.join(folder, name), os.path.join(folder, name, "ComfyUI")):
                if is_comfyui(candidate) and candidate not in found:
                    found.append(candidate)
    return found


def find_comfyui(given, data_dir, environ=None, start=HERE):
    # type: (str, str, dict, str) -> str
    """The ComfyUI folder to run, or "" when none is found."""
    environ = os.environ if environ is None else environ
    for folder in (given, environ.get("NYXDIFFUSION_COMFYUI", "") or environ.get("NYXXWORKS_COMFYUI", ""), remembered(data_dir)):
        if folder:
            folder = os.path.abspath(os.path.expanduser(folder))
            if is_comfyui(folder):
                return folder
            if given and folder == os.path.abspath(os.path.expanduser(given)):
                return ""  # asked for that one: no guessing past it
    found = nearby(start)
    return found[0] if found else ""


def find_python(comfyui):
    # type: (str) -> str
    """ComfyUI's own Python: its venv, the portable build's, else the one running this."""
    candidates = []
    for venv in ("venv", ".venv"):
        candidates += [os.path.join(comfyui, venv, "Scripts", "python.exe"), os.path.join(comfyui, venv, "bin", "python")]
    candidates.append(os.path.join(os.path.dirname(comfyui), "python_embeded", "python.exe"))
    for path in candidates:
        if os.path.isfile(path):
            return path
    return sys.executable


def packs(comfyui, wanted=()):
    # type: (str, tuple) -> list
    """The folder names of ComfyUI's node packs to load beside NyxDiffusion: those of KNOWN_PACKS
    it has, and any named with --nodes."""
    try:
        names = os.listdir(os.path.join(comfyui, "custom_nodes"))
    except OSError:
        names = []
    wanted_lower = set(name.lower() for name in wanted)
    return sorted(name for name in names
                  if name.lower() in KNOWN_PACKS or name.lower() in wanted_lower)


def paths_file(data_dir, repo=HERE):
    # type: (str, str) -> str
    """An extra paths file that adds the folder NyxDiffusion lies in to ComfyUI's node folders,
    so it is loaded where it is, with nothing copied or linked into ComfyUI."""
    path = os.path.join(data_dir, "standalone_paths.yaml")
    os.makedirs(data_dir, exist_ok=True)
    with open(path, "w", encoding="utf-8") as text:
        text.write("nyxdiffusion:\n  custom_nodes: |-\n    %s\n" % os.path.dirname(repo).replace("\\", "/"))
    return path


def command(python, comfyui, port, listen, nodes, extra_paths, repo=HERE, more=()):
    # type: (str, str, int, str, list, str, str, tuple) -> list
    return ([python, os.path.join(comfyui, "main.py"),
             "--port", str(port), "--listen", listen,
             "--front-end-root", os.path.join(repo, "ui", "dist"),
             "--extra-model-paths-config", extra_paths,
             "--disable-all-custom-nodes", "--whitelist-custom-nodes", os.path.basename(repo)] + list(nodes)
            + ["--disable-auto-launch"] + list(more))


def address(listen, port):
    # type: (str, int) -> str
    host = "127.0.0.1" if listen in ("0.0.0.0", "::", "") else listen
    return "http://%s:%d/" % ("[%s]" % host if ":" in host else host, port)


def open_when_ready(url, process, timeout=600.0):
    """Open the page in the browser once NyxDiffusion answers, unless ComfyUI ended first."""
    began = time.time()
    while process.poll() is None and time.time() - began < timeout:
        try:
            with urllib.request.urlopen(url + "nyxdiffusion/options", timeout=5) as answer:
                if answer.status == 200:
                    webbrowser.open(url)
                    return
        except Exception:
            pass
        time.sleep(1.0)


def main(argv=None):
    given = list(sys.argv[1:] if argv is None else argv)
    more = []
    if "--" in given:
        more = given[given.index("--") + 1:]
        given = given[:given.index("--")]
    parser = argparse.ArgumentParser(prog="nyxdiffusion", description="NyxDiffusion on its own, with ComfyUI as the engine.")
    parser.add_argument("--comfyui", default="", help="the ComfyUI folder (the one with main.py)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--listen", default="127.0.0.1", help="the address to listen on; 0.0.0.0 for the network")
    parser.add_argument("--nodes", nargs="*", default=[], help="more node packs of that ComfyUI to load, by folder name")
    parser.add_argument("--no-browser", action="store_true", help="do not open the page")
    args = parser.parse_args(given)

    comfyui = find_comfyui(args.comfyui, DATA_DIR)
    if not comfyui:
        print("NyxDiffusion: no ComfyUI found. Name its folder (the one with main.py): --comfyui FOLDER", file=sys.stderr)
        return 2
    remember(DATA_DIR, comfyui)
    python = find_python(comfyui)
    nodes = packs(comfyui, tuple(args.nodes))
    argv_ = command(python, comfyui, args.port, args.listen, nodes, paths_file(DATA_DIR), more=tuple(more))
    url = address(args.listen, args.port)
    print("NyxDiffusion: ComfyUI %s with %s" % (comfyui, python))
    print("NyxDiffusion: node packs beside it: %s" % (", ".join(nodes) or "none"))
    print("NyxDiffusion: %s (Ctrl+C here stops it)" % url)
    environ = dict(os.environ, NYXDIFFUSION_STANDALONE="1")
    process = subprocess.Popen(argv_, cwd=comfyui, env=environ)
    if not args.no_browser:
        threading.Thread(target=open_when_ready, args=(url, process), daemon=True).start()
    try:
        return process.wait()
    except KeyboardInterrupt:
        process.terminate()
        try:
            return process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            process.kill()
            return 1


if __name__ == "__main__":
    sys.exit(main())
