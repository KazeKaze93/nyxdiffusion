"""NyxDiffusion on its own: ComfyUI runs as the engine only, and its address opens NyxDiffusion.

    python nyxdiffusion/standalone.py [--comfyui FOLDER] [--port 8190] [--listen 127.0.0.1]
                                   [--nodes NAME ...] [--no-browser] [--data FOLDER]
                                   [--engine-dir FOLDER] [--models-root FOLDER]
                                   [-- ARGS FOR COMFYUI]

ComfyUI is started with its own Python (its venv, or the portable build's python_embeded)
with NyxDiffusion's page in place of its own (--front-end-root ui/dist): there is no node graph,
and the page at / is NyxDiffusion. ComfyUI loads only NyxDiffusion and the node packs NyxDiffusion
uses that it has (KNOWN_PACKS), so the other node packs of that install take no part; its
models, its extra_model_paths.yaml and its settings are the ones it always has; --models-root
adds a folder laid out as Stability Matrix lays out its shared models. Pictures go to
NyxDiffusion's own data folder (--data, else the one it has inside ComfyUI).

ComfyUI finds NyxDiffusion as a node pack through a folder of its own (--engine-dir, else the
data folder) that holds one link, "nyxdiffusion", to this repository: nothing is copied into
ComfyUI, and no other folder beside the repository is looked at. The desktop app runs this with
--no-browser and its own folders.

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
# ComfyUI-GGUF loads GGUF models where ComfyUI has it (else NyxDiffusion installs its own copy).
KNOWN_PACKS = ("comfyui_controlnet_aux", "comfyui-impact-pack", "comfyui-impact-subpack", "comfyui-gguf")
# The name ComfyUI knows NyxDiffusion's node pack by: the link in the engine folder. Not
# "nyxdiffusion": ComfyUI loads the packs it is told to by folder name, so a NyxDiffusion of that
# name in ComfyUI's own custom_nodes would be loaded too, and a pass would go to the wrong copy.
NODE_NAME = "nyxdiffusion_app"
OLD_NODE_NAMES = ("nyxdiffusion",)  # links of that name an earlier version left in the engine folder
# Stability Matrix's shared model folders, by ComfyUI's name for each kind (as Stability Matrix
# writes them into ComfyUI's extra_model_paths.yaml).
SM_LAYOUT = (
    ("checkpoints", ("StableDiffusion",)), ("diffusers", ("Diffusers",)), ("loras", ("Lora", "LyCORIS")),
    ("clip", ("TextEncoders",)), ("text_encoders", ("TextEncoders",)), ("clip_vision", ("ClipVision",)),
    ("embeddings", ("Embeddings",)), ("vae", ("VAE",)), ("vae_approx", ("ApproxVAE",)),
    ("controlnet", ("ControlNet", "T2IAdapter")), ("gligen", ("GLIGEN",)),
    ("upscale_models", ("ESRGAN", "RealESRGAN", "SwinIR")), ("hypernetworks", ("Hypernetwork",)),
    ("latent_upscale_models", ("LatentUpscaleModels",)), ("ipadapter", ("IpAdapter", "IpAdapters15", "IpAdaptersXl")),
    ("prompt_expansion", ("PromptExpansion",)), ("ultralytics", ("Ultralytics",)),
    ("ultralytics_bbox", ("Ultralytics/bbox",)), ("ultralytics_segm", ("Ultralytics/segm",)), ("sams", ("Sams",)),
    ("diffusion_models", ("DiffusionModels",)), ("style_models", ("StyleModels",)),
    ("audio_encoders", ("AudioEncoders",)), ("model_patches", ("ModelPatches",)),
    ("background_removal", ("BackgroundRemoval",)), ("frame_interpolation", ("FrameInterpolation",)),
    ("geometry_estimation", ("GeometryEstimation",)),
)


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


def _same_folder(one, two):
    # type: (str, str) -> bool
    return os.path.normcase(os.path.abspath(one)) == os.path.normcase(os.path.abspath(two))


def link_nodes(engine_dir, repo=HERE):
    # type: (str, str) -> str
    """The folder that holds NyxDiffusion for ComfyUI: one link, NODE_NAME, to the repository
    (a junction on Windows, which needs no rights; a symbolic link elsewhere). A link that
    points somewhere else is made anew. Returns the folder."""
    nodes = os.path.join(engine_dir, "nodes")
    os.makedirs(nodes, exist_ok=True)
    for old in OLD_NODE_NAMES:
        stale = os.path.join(nodes, old)
        if os.path.lexists(stale) and (os.path.islink(stale) or _is_junction(stale)):
            os.rmdir(stale) if os.name == "nt" else os.unlink(stale)
    link = os.path.join(nodes, NODE_NAME)
    if os.path.lexists(link):
        try:
            if _same_folder(os.path.realpath(link), repo):
                return nodes
        except OSError:
            pass
        if os.path.islink(link) or _is_junction(link):
            os.rmdir(link) if os.name == "nt" else os.unlink(link)
        else:
            raise OSError("%s is a folder of its own, not a link: move it away" % link)
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(os.path.abspath(repo), link)
    else:
        os.symlink(os.path.abspath(repo), link)
    return nodes


def _is_junction(path):
    # type: (str) -> bool
    isjunction = getattr(os.path, "isjunction", None)  # Python 3.12 and later
    if isjunction is not None:
        return isjunction(path)
    try:
        return bool(os.readlink(path))
    except (OSError, ValueError, AttributeError):
        return False


def paths_file(engine_dir, repo=HERE):
    # type: (str, str) -> str
    """An extra paths file that gives ComfyUI the engine folder's link to NyxDiffusion as a node
    folder, so it is loaded where it is, with nothing copied into ComfyUI."""
    path = os.path.join(engine_dir, "standalone_paths.yaml")
    nodes = link_nodes(engine_dir, repo)
    with open(path, "w", encoding="utf-8") as text:
        text.write("nyxdiffusion:\n  custom_nodes: |-\n    %s\n" % nodes.replace("\\", "/"))
    return path


def models_file(engine_dir, root):
    # type: (str, str) -> str
    """An extra paths file for a folder of models laid out as Stability Matrix lays them out.
    Kinds whose folder is not there are left out."""
    path = os.path.join(engine_dir, "models_paths.yaml")
    os.makedirs(engine_dir, exist_ok=True)
    lines = ["nyxdiffusion_models:"]
    for kind, folders in SM_LAYOUT:
        found = [os.path.join(root, folder).replace("\\", "/") for folder in folders if os.path.isdir(os.path.join(root, folder))]
        if found:
            lines.append("  %s: |-" % kind)
            lines += ["    %s" % folder for folder in found]
    with open(path, "w", encoding="utf-8") as text:
        text.write("\n".join(lines) + "\n")
    return path


def command(python, comfyui, port, listen, nodes, extra_paths, repo=HERE, more=()):
    # type: (str, str, int, str, list, object, str, tuple) -> list
    """ComfyUI's command line. extra_paths is one paths file or a list of them."""
    extra = [extra_paths] if isinstance(extra_paths, str) else list(extra_paths)
    return ([python, os.path.join(comfyui, "main.py"),
             "--port", str(port), "--listen", listen,
             "--front-end-root", os.path.join(repo, "ui", "dist"),
             "--extra-model-paths-config"] + extra
            + ["--disable-all-custom-nodes", "--whitelist-custom-nodes", NODE_NAME] + list(nodes)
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
    parser.add_argument("--data", default="", help="the folder for pictures, recipes and the rest")
    parser.add_argument("--engine-dir", default="", help="the folder for what ComfyUI is given (default: the data folder)")
    parser.add_argument("--models-root", default="", help="a folder of models laid out as Stability Matrix's")
    args = parser.parse_args(given)

    data_dir = os.path.abspath(args.data) if args.data else DATA_DIR
    engine_dir = os.path.abspath(args.engine_dir) if args.engine_dir else data_dir
    comfyui = find_comfyui(args.comfyui, data_dir)
    if not comfyui:
        print("NyxDiffusion: no ComfyUI found. Name its folder (the one with main.py): --comfyui FOLDER", file=sys.stderr)
        return 2
    remember(data_dir, comfyui)
    python = find_python(comfyui)
    nodes = packs(comfyui, tuple(args.nodes))
    extra = [paths_file(engine_dir)]
    if args.models_root:
        extra.append(models_file(engine_dir, os.path.abspath(args.models_root)))
    argv_ = command(python, comfyui, args.port, args.listen, nodes, extra, more=tuple(more))
    url = address(args.listen, args.port)
    print("NyxDiffusion: ComfyUI %s with %s" % (comfyui, python))
    print("NyxDiffusion: node packs beside it: %s" % (", ".join(nodes) or "none"))
    print("NyxDiffusion: %s (Ctrl+C here stops it)" % url)
    environ = dict(os.environ, NYXDIFFUSION_STANDALONE="1", NYXDIFFUSION_DATA=data_dir)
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
