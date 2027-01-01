"""NyxDiffusion's own engine: ComfyUI's core as a library, NyxDiffusion's own server.

    python nyxdiffusion/engine.py --core FOLDER [--models-dir FOLDER] [--models-root FOLDER]
                                  [--model-folders FILE] [--data FOLDER] [--engine-dir FOLDER] [--styles FOLDER]
                                  [--style-grid FOLDER] [--port 8190] [--listen 127.0.0.1]
                                  [-- ARGS FOR THE CORE]

The core is a copy of ComfyUI kept at one version (the desktop app's Engine/comfyui): its
model loading and sampling, the nodes NyxDiffusion calls, nothing else. ComfyUI's server, its
queue, its page and its node packs are not started. NyxDiffusion's routes and page are served
here, by aiohttp, and its passes run on its own job queue (nyxdiffusion/jobs.py) through
ComfyHost: the same calls as ComfyUI's nodes make, so the same pictures.

The models: --models-dir names a folder laid out as ComfyUI's models/ (checkpoints, loras and
the rest), --models-root one laid out as Stability Matrix lays out its models; either or both,
those named in --model-folders (the app writes there where a WebUI of the A1111 family keeps its own),
and the folders an extra_model_paths.yaml in the engine folder lists.
The models of the preprocessors are kept in the engine folder (preprocessors), those of the text
tool too (textfix). Style packs put in by hand are in --styles, a copy of the ComfyUI Style
Grid's packs and thumbnails in --style-grid. Anything after -- goes to the core's own arguments
(--lowvram and the like).

Needs the app's own Python (app/python/python.lock): torch, aiohttp and the core's requirements.
"""
import argparse
import asyncio
import os
import sys
from typing import Dict, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))  # nyxdiffusion/
REPO = os.path.dirname(HERE)
DEFAULT_PORT = 8190
MAX_UPLOAD = 200 * 1024 * 1024  # pictures and masks sent by the page
# Extra nodes of the core that need ComfyUI's server, which the engine does not start.
SERVER_ONLY = ("nodes_replacements.py",)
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
    ("geometry_estimation", ("GeometryEstimation",)), ("colorization", ("Colorization",)),
    ("liveportrait", ("LivePortrait",)), ("voxcpm", ("VoxCPM",)), ("speech", ("Speech",)), ("layer_model", ("LayerModel", "layer_model")),
)


def parse(argv):
    # type: (List[str]) -> Tuple[argparse.Namespace, List[str]]
    """The engine's own arguments, and those after -- for the core."""
    given, more = list(argv), []  # type: List[str], List[str]
    if "--" in given:
        more = given[given.index("--") + 1:]
        given = given[:given.index("--")]
    parser = argparse.ArgumentParser(prog="nyxdiffusion-engine", description="NyxDiffusion's own engine.")
    parser.add_argument("--core", required=True, help="the copy of ComfyUI's core (the folder with comfy/ and nodes.py)")
    parser.add_argument("--models-dir", default="", help="a folder of models laid out as ComfyUI's models/")
    parser.add_argument("--models-root", default="", help="a folder of models laid out as Stability Matrix's")
    parser.add_argument("--model-folders", default="", help="more folders of models by kind, before the others: a file as ComfyUI's extra_model_paths.yaml")
    parser.add_argument("--styles", default="", help="the folder of packs of cards put in by hand")
    parser.add_argument("--style-grid", default="", help="a copy of the ComfyUI Style Grid's folder: its packs and thumbnails")
    parser.add_argument("--data", default="", help="the folder for pictures, recipes and the rest")
    parser.add_argument("--engine-dir", default="", help="the folder for the engine's own files (default: the data folder)")
    parser.add_argument("--uv", default="", help="the uv NyxDiffusion ships, for installing turbo and the GGUF loader")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--listen", default="127.0.0.1", help="the address to listen on; 0.0.0.0 for the network")
    return parser.parse_args(given), more


def models_file(engine_dir, root):
    # type: (str, str) -> str
    """An extra paths file for a folder of models laid out as Stability Matrix lays them out. These
    folders go before the core's own (is_default): what is downloaded goes to the first folder of
    its kind, and an update may replace the core's. So a kind with no folder yet is named too."""
    path = os.path.join(engine_dir, "models_paths.yaml")
    os.makedirs(engine_dir, exist_ok=True)
    lines = ["nyxdiffusion_models:", "  is_default: true"]
    for kind, folders in SM_LAYOUT:
        found = [os.path.join(root, folder).replace("\\", "/") for folder in folders if os.path.isdir(os.path.join(root, folder))]
        found = found or [os.path.join(root, folders[0]).replace("\\", "/")]
        lines.append("  %s: |-" % kind)
        # Each goes to the front of the list in turn: the last one written ends up first.
        lines += ["    %s" % folder for folder in reversed(found)]
    with open(path, "w", encoding="utf-8") as text:
        text.write("\n".join(lines) + "\n")
    return path


def search_path(path, core, repo=REPO, here=HERE):
    # type: (List[str], str, str, str) -> List[str]
    """sys.path for the engine: the core first, then the repository. The folder of this file
    goes: run as a script it would stand first, and its comfy.py would hide the core's comfy."""
    def same(one, two):
        return os.path.normcase(os.path.abspath(one or ".")) == os.path.normcase(os.path.abspath(two))

    kept = [one for one in path if not same(one, here) and not same(one, core) and not same(one, repo)]
    return [os.path.abspath(core), os.path.abspath(repo)] + kept


def moved_models(folders, own, theirs):
    # type: (Dict[str, Tuple[List[str], set]], str, str) -> Dict[str, Tuple[List[str], set]]
    """ComfyUI's table of model folders with those inside the core's models/ moved to the same
    place in another models/ folder. Folders elsewhere stay as they are."""
    own_key = os.path.normcase(os.path.abspath(own))
    moved = {}
    for kind, (paths, extensions) in folders.items():
        changed = []
        for path in paths:
            key = os.path.normcase(os.path.abspath(path))
            if key == own_key or key.startswith(own_key + os.sep):
                path = os.path.join(theirs, os.path.relpath(os.path.abspath(path), os.path.abspath(own)))
                path = os.path.normpath(path)
            changed.append(path)
        moved[kind] = (changed, extensions)
    return moved


def colour_folder(folder_paths):
    """NyxDiffusion's own kinds of model folder, which ComfyUI has not: `colorization`, for the
    DDColor files Fix's Colour uses (nyxdiffusion.colour, whose SUFFIXES these are: this file
    runs as a script, without its package), under the models' folder."""
    folder_paths.folder_names_and_paths.setdefault(
        "colorization", ([os.path.join(folder_paths.models_dir, "colorization")], {".pth", ".pt", ".safetensors"}))
    # LivePortrait's files (nyxdiffusion.portrait), in a folder of their own as kijai's nodes keep them.
    folder_paths.folder_names_and_paths.setdefault(
        "liveportrait", ([os.path.join(folder_paths.models_dir, "liveportrait")], {".safetensors", ".onnx"}))
    # VoxCPM2's files (nyxdiffusion.voxcpm), in a folder of their own as the nodes for it keep them.
    folder_paths.folder_names_and_paths.setdefault(
        "voxcpm", ([os.path.join(folder_paths.models_dir, "voxcpm")], {".safetensors", ".pth", ".json"}))
    # The other speech engines (nyxdiffusion.audio), each in a folder of its own in it.
    folder_paths.folder_names_and_paths.setdefault(
        "speech", ([os.path.join(folder_paths.models_dir, "speech")], {".onnx", ".safetensors", ".json", ".gguf"}))


def comfy_dirs(engine_dir):
    # type: (str) -> Dict[str, str]
    """Where the core keeps what it writes: none of it is NyxDiffusion's library."""
    base = os.path.join(engine_dir, "comfy")
    return {name: os.path.join(base, name) for name in ("output", "input", "temp", "user")}


def prepare_memory():
    """What ComfyUI's main.py does about the graphics card's memory, in its order: the CUDA
    allocator and dynamic VRAM (comfy_aimdo) before torch is imported, the dynamic model
    patcher after. Without it the same pass is slower and its numbers differ a little (a LoRA
    is put on the weights another way), so the pictures would not be ComfyUI's."""
    import logging

    from comfy.cli_args import args, enables_dynamic_vram

    if "torch" in sys.modules:
        raise RuntimeError("torch was imported before the engine set up the graphics card's memory")
    import cuda_malloc  # noqa: F401  sets PYTORCH_CUDA_ALLOC_CONF, as on ComfyUI

    if os.name == "nt" and args.cuda_device is None and args.default_device is None and os.environ.get("CUDA_VISIBLE_DEVICES") is None:
        os.environ["CUDA_VISIBLE_DEVICES"] = "0"  # ComfyUI's single GPU on Windows
    import comfy_aimdo.control

    if enables_dynamic_vram():
        headroom = None if args.reserve_vram is None else int(args.reserve_vram * 1024 ** 3)
        comfy_aimdo.control.init(simple_vram_headroom=headroom, nvml_pressure=not args.disable_nvml_pressure)
    if os.name == "nt":
        os.environ["MIMALLOC_PURGE_DELAY"] = "0"

    import comfy.memory_management
    import comfy.model_management
    import comfy.model_patcher

    mm = comfy.model_management
    supported = mm.is_nvidia() or (mm.is_amd() and mm.rocm_version >= (7, 14))
    if args.enable_dynamic_vram or (enables_dynamic_vram() and supported):
        if not args.enable_dynamic_vram and mm.torch_version_numeric < (2, 8):
            return
        try:
            ready = comfy_aimdo.control.init_devices((d.index, int(args.vram_headroom * 1024 ** 3)) for d in mm.get_all_torch_devices())
        except TypeError:
            ready = comfy_aimdo.control.init_devices(d.index for d in mm.get_all_torch_devices())
        if ready:
            comfy_aimdo.control.set_log_info()
            comfy.model_patcher.CoreModelPatcher = comfy.model_patcher.ModelPatcherDynamic
            comfy.memory_management.aimdo_enabled = True
            logging.info("DynamicVRAM support detected and enabled")


def quiet_onnx():
    """ONNX Runtime's official builds tell Windows' telemetry of their work unless told not to."""
    try:
        import onnxruntime

        onnxruntime.disable_telemetry_events()
    except Exception as error:  # noqa: BLE001 - the engine goes without it, as its tools do
        print("NyxDiffusion: ONNX Runtime was not asked to be quiet (%s)" % error)


def setup_core(args, more):
    # type: (argparse.Namespace, List[str]) -> None
    """Import ComfyUI's core with its arguments, and tell it where models and files are."""
    sys.path[:] = search_path(sys.path, args.core)
    import nyxdiffusion  # noqa: F401  before the core: what the libraries it loads may not do is read by them once

    sys.argv = [sys.argv[0]] + list(more)
    import comfy.options

    comfy.options.enable_args_parsing()
    from app.logger import setup_logger
    from comfy.cli_args import args as core_args, get_console_log_level

    # The core's own log lines (models loaded, memory), as ComfyUI writes them: engine.log has them.
    # Its detail log goes to the engine folder, not to the folder the engine is started in.
    os.makedirs(args.engine_dir, exist_ok=True)
    setup_logger(log_level=get_console_log_level(core_args.verbose), use_stdout=core_args.log_stdout,
                 file_outputs=[("DETAIL", os.path.join(args.engine_dir, "comfyui_detail.log"))])
    prepare_memory()
    import folder_paths
    import utils.extra_config

    colour_folder(folder_paths)
    if args.models_dir:
        theirs = os.path.abspath(args.models_dir)
        folder_paths.folder_names_and_paths.update(moved_models(folder_paths.folder_names_and_paths, folder_paths.models_dir, theirs))
        folder_paths.models_dir = theirs
    if args.models_root:
        utils.extra_config.load_extra_path_config(models_file(args.engine_dir, os.path.abspath(args.models_root)))
    if args.model_folders:
        utils.extra_config.load_extra_path_config(args.model_folders)
    # Other folders of models, as ComfyUI lists them: the app copies a ComfyUI's own file here
    # once, as a ComfyUI of Stability Matrix keeps its models elsewhere and says so only there.
    more = os.path.join(args.engine_dir, "extra_model_paths.yaml")
    if os.path.isfile(more):
        utils.extra_config.load_extra_path_config(more)
    places = comfy_dirs(args.engine_dir)
    for folder in places.values():
        os.makedirs(folder, exist_ok=True)
    folder_paths.set_output_directory(places["output"])
    folder_paths.set_input_directory(places["input"])
    folder_paths.set_temp_directory(places["temp"])
    folder_paths.set_user_directory(places["user"])

    import nodes

    from nyxdiffusion import films_in

    films_in.guard()  # what the core opens as a film is a film, not a list of other files
    # ComfyUI's own extra nodes (comfy_extras): some are looked up by name (Canny, the schedules).
    # The core's own report of a failed one ends in "pip install": said here in its place.
    import logging

    async def extras():
        await nodes.init_public_apis()
        return await nodes.init_builtin_extra_nodes()

    level = logging.getLogger().level
    logging.getLogger().setLevel(logging.ERROR)
    try:
        failed = asyncio.run(extras())
    finally:
        logging.getLogger().setLevel(level)
    failed = [name for name in failed or [] if name not in SERVER_ONLY]
    if failed:
        print("NyxDiffusion: the core could not load %s" % ", ".join(failed))

    # The ControlNet preprocessors, copied (nyxdiffusion/preprocess), with their models in the
    # engine folder.
    from nyxdiffusion import preprocess

    ckpts = os.path.join(args.engine_dir, "preprocessors")
    os.makedirs(ckpts, exist_ok=True)
    quiet_onnx()
    added = preprocess.register(nodes.NODE_CLASS_MAPPINGS, ckpts)
    print("NyxDiffusion: preprocessors %s (models in %s)" % (", ".join(added), ckpts or "no folder"))
    # reForge's samplers and schedules the core does not have (nyxdiffusion/reforge_samplers).
    from nyxdiffusion import reforge_samplers

    reforge_samplers.install()
    # ComfyUI's cuDNN policy, put back after imports that may change it (as its main.py does).
    import comfy.model_management

    comfy.model_management.set_cudnn_benchmark()


# The key the app's server sends with every request it passes on (app/server, WORKER_KEY).
WORKER_KEY_HEADER = "x-nyxd-worker-key"


def application(host):
    """The aiohttp application: NyxDiffusion's routes. The page itself is served by the app's
    server (app/server), which passes on to this what it does not answer.

    With NYXD_WORKER_KEY in the environment, a request without that key is refused: a web page in
    a browser could find this port on 127.0.0.1 and go round the server, which refuses requests
    from other pages. The variable is taken out of the environment, so no process this one starts
    is given it."""
    import hmac

    from aiohttp import web as aio

    from nyxdiffusion import web

    key = os.environ.pop("NYXD_WORKER_KEY", "")
    # The app's server keeps the job line: the engine takes its jobs from there, with the same key.
    server = os.environ.pop("NYXD_SERVER", "")
    if server:
        from nyxdiffusion import jobs
        jobs.SERVER = (server, key)

    @aio.middleware
    async def only_the_server(request, handler):
        if key and not hmac.compare_digest(request.headers.get(WORKER_KEY_HEADER, ""), key):
            return aio.json_response({"error": "Only NyxDiffusion's own server may use the engine."}, status=403)
        return await handler(request)

    table = aio.RouteTableDef()
    web.register_aiohttp(table, host)
    app = aio.Application(client_max_size=MAX_UPLOAD, middlewares=[only_the_server])
    app.add_routes(table)
    return app


def address(listen, port):
    # type: (str, int) -> str
    shown = "127.0.0.1" if listen in ("0.0.0.0", "", "::") else listen
    return "http://%s:%d/" % ("[%s]" % shown if ":" in shown else shown, port)


def main(argv=None):
    # type: (Optional[List[str]]) -> int
    args, more = parse(sys.argv[1:] if argv is None else argv)
    args.core = os.path.abspath(args.core)
    if not os.path.isfile(os.path.join(args.core, "nodes.py")) or not os.path.isdir(os.path.join(args.core, "comfy")):
        print("NyxDiffusion: %s is not a copy of ComfyUI's core (no nodes.py and comfy/ in it)" % args.core, file=sys.stderr)
        return 2
    data_dir = os.path.abspath(args.data) if args.data else os.path.join(REPO, "data")
    args.engine_dir = os.path.abspath(args.engine_dir) if args.engine_dir else data_dir
    # Read when the web module is imported: set before it is.
    os.environ["NYXDIFFUSION_DATA"] = data_dir
    setup_core(args, more)

    from aiohttp import web as aio

    from nyxdiffusion import comfy as adapter

    adapter.ENGINE_DIR = args.engine_dir
    adapter.STYLE_GRID = os.path.abspath(args.style_grid) if args.style_grid else ""
    if args.styles:
        from nyxdiffusion import web

        web.STYLES_DIR = os.path.abspath(args.styles)
        os.makedirs(web.STYLES_DIR, exist_ok=True)
    host = adapter.ComfyHost()
    host.use_turbo(os.path.join(args.engine_dir, "turbo"), args.uv)
    host.use_gguf(os.path.join(args.engine_dir, "gguf"), args.uv)
    print("NyxDiffusion: own engine, core %s, Python %s" % (args.core, sys.executable))
    print("NyxDiffusion: models of %s" % (" and ".join(one for one in (args.models_dir, args.models_root) if one) or "the core's own folder"))
    print("NyxDiffusion: %s (Ctrl+C here stops it)" % address(args.listen, args.port), flush=True)
    try:
        aio.run_app(application(host), host=args.listen, port=args.port, print=None)
    finally:
        try:
            from comfy import model_management

            model_management.unload_all_models()
            host.rest(wait=False)
        except Exception:
            pass
    sys.stdout.flush()
    # ComfyUI's model objects complain when torch is torn down before them: leave without that.
    os._exit(0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
