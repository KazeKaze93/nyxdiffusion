"""Turbo: the UNet of a checkpoint built into a TensorRT engine, in NyxDiffusion's own engine.

What it is for: many pictures with one set of checkpoint, LoRAs and size (a series, a pack).
Each set is built once (about two minutes on an RTX 5080) and kept on disk (about 5 GB for an
SDXL UNet, the newest KEEP of them); a step of the model then takes about 45% less time. The
picture is the one the model gives otherwise to within a few levels of 255.

- The packages (torch-tensorrt, TensorRT) are not in NyxDiffusion's own Python: they are
  installed when asked for, into <engine folder>/turbo/site, at the versions PACKAGES names for
  the torch the engine runs on (install()).
- The engine is built from the UNet as ComfyUI has it loaded, with the prompt's LoRAs already
  put into its weights (force_full_load): built before that, the LoRAs would be lost.
- One engine has a batch of one or two (with and without the prompt) and 77 to 308 tokens.
  Whatever else (regions, ControlNet, a pose, options that change the UNet's inside, a bigger
  batch) is run as without turbo; why_not() says it for a request.

Nothing here is imported by the A1111 family, nor by the ComfyUI extension.
"""

import gc
import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time

try:
    from typing import Any, Callable, Dict, List, Optional, Tuple  # noqa: F401
except ImportError:  # pragma: no cover
    pass

from . import lora_blocks, shared
from .jobs import worded

# torch-tensorrt and TensorRT for each torch the engine may run on: (torch "major.minor", CUDA).
PACKAGES = {
    ("2.14", "13.0"): {
        "indexes": ["https://download.pytorch.org/whl/cu130", "https://pypi.nvidia.com"],
        # Each with the sha256 of its files for Python 3.12 on Windows and Linux, as its index names them.
        "packages": {
            "torch_tensorrt==2.14.0+cu130": ["01f337c1ca94a8b13291d9d6e2ad2631f3ad3a0c00c83261ca116855c0940a05",
                                             "4eb7a8178054995e2df054f34197b9d44f605bbbb5f4cb662f3764f480f4c512"],
            "tensorrt==11.1.0.106": ["18ee99dc9cb0b2c14d12a68e1a062a79699c05a684ae564390130a1293af059a"],
            "tensorrt_cu13==11.1.0.106": ["7511c9fa102306c5841a3a261a18a99eab3a5e4bf2e1f64a34f3331475f8e804"],
            "tensorrt_cu13_libs==11.1.0.106": ["b727cb67d272d0b6d8eedba560a9ab6f5edc06057e82bafe7952a58c611488c7",
                                               "eeb8bb436c80976d920db56c7ef27b8dd07c3203619a2c1ef18fe042525b6d6d"],
            "tensorrt_cu13_bindings==11.1.0.106": ["42864885cfc87f904ee30eb817a3aa8062608a6b5b0cb3cea72feb557d83c047",
                                                   "c02e93843a7bbe0b1cba15fb1fa01424d240f9037326e66d21628a2f1fcf2bf2"],
            "dllist==2.0.0": ["cd307b1a91bc46fae084f8c817d79be7e34951b149a2fd69004772e03573bfb3"],
        },
        "download": "1.8 GB",
        "disk": "2.3 GB",
    },
}
KEEP = 2  # built engines kept on disk, the newest
TOKENS = (77, 308)  # the prompt lengths one engine takes
REACH = 2.0  # one engine takes its sheet's size and up to this many times it: the finishes too
SQUARE = 128  # a latent side every engine takes too: the 1024 square a spot is repainted at
STEP = 32  # sizes an engine takes, in pixels: a latent in steps of 4, which the UNet halves twice
# Sampling options that work on what the model gives (the guidance), not inside the UNet: turbo
# goes on with them. Every other option changes the UNet's inside.
WITH_TURBO = ("fresca", "apg", "tcfg", "perpneg", "skipcfg", "latecfg", "discardsigma", "a1111noise")


def packages(torch_version, cuda):
    # type: (str, Optional[str]) -> Optional[Dict[str, Any]]
    """What to install for this torch ("2.14.1+cu130") and CUDA ("13.0"), or None."""
    minor = ".".join(str(torch_version).split("+")[0].split(".")[:2])
    return PACKAGES.get((minor, str(cuda or "")))


def why_not(request):
    # type: (Dict[str, Any]) -> Optional[str]
    """Why a picture of this request is made without turbo, or None when it can have it."""
    if int(request.get("width") or 0) % STEP or int(request.get("height") or 0) % STEP:
        return "Only for sizes in steps of %d pixels." % STEP
    if request.get("regions"):
        return "Not with regions."
    if request.get("_controls") or request.get("controls"):
        return "Not with ControlNet."
    if request.get("_references") or request.get("references") or request.get("refs"):
        return "Not with references."
    if request.get("mix"):
        return "Not with a second checkpoint mixed in."
    if request.get("merge"):
        return "Not on a merge that is not saved yet."
    if request.get("switch"):
        return "Not when continuing with a second checkpoint."
    other = [name for name in (request.get("sampling") or {}) if name not in WITH_TURBO]
    if other:
        from . import sampling

        return "Not with sampling option %s: it changes the model internally." % sampling._label(other[0])
    return None


def key(checkpoint_file, loras, width, height):
    # type: (str, List[Any], int, int) -> str
    """What one engine is for: the checkpoint's file as it is now, the LoRAs, (name, weight) or
    (name, weight, file), at their weights, on their blocks and their files as they are now too, and the size
    of the latent."""
    def lora(name, weight, file=None):
        try:
            blocks = lora_blocks.clean(weight.blocks) if getattr(weight, "blocks", None) else ""
        except ValueError:
            blocks = str(weight.blocks)  # refused when the picture is made
        # Only what is there: an engine of a LoRA with neither keeps the key it has.
        return [str(name).lower(), round(float(weight), 4)] + ([weight.rank] if getattr(weight, "rank", None) else []) \
            + (["lbw=" + blocks] if blocks not in ("", "ALL") else []) + (["file=%s" % file_id(file, True)] if file else [])

    def file_id(path, exact=False):
        # A checkpoint's by the second, as ever: the engines without a LoRA stay good.
        try:
            stat = os.stat(path)
            return [os.path.normcase(os.path.abspath(path)), stat.st_size, stat.st_mtime_ns if exact else int(stat.st_mtime)]
        except OSError:
            return [path]

    made = json.dumps([file_id(checkpoint_file), sorted((lora(*one) for one in loras), key=lambda one: (one[0], one[1], str(one[2:]))),
                       int(width) // 8, int(height) // 8])
    return hashlib.sha1(made.encode("utf-8")).hexdigest()[:20]


class Turbo(object):
    """The turbo of one engine folder: its packages, its engines on disk and the one in use."""

    def __init__(self, folder, uv=""):
        # type: (str, str) -> None
        self.folder = folder
        self.uv = uv
        self._lock = threading.Lock()
        self._loaded = None  # type: Any  # (key, module)
        self._building = set()  # type: Any
        self._failed = {}  # type: Dict[str, str]
        self._unread = {}  # type: Dict[str, str]  # a file that did not load, and why; "" once it was built anew

    # ------------------------------------------------------------ the packages

    def site(self):
        return os.path.join(self.folder, "site")

    def use_site(self):
        """The installed packages put on sys.path (after everything else), when there are any."""
        site = self.site()
        if os.path.isdir(site) and site not in sys.path:
            sys.path.append(site)

    def installed(self):
        # type: () -> bool
        self.use_site()
        try:
            import tensorrt  # noqa: F401
            import torch_tensorrt  # noqa: F401
        except Exception:
            return False
        return True

    def wanted(self):
        # type: () -> Optional[Dict[str, Any]]
        import torch

        return packages(torch.__version__, torch.version.cuda)

    def install(self, say, stopped):
        # type: (Callable[[str], None], Callable[[], bool]) -> None
        """Install the packages into the turbo folder: with the uv NyxDiffusion ships, else with
        the Python's pip. A stopped install leaves nothing half there."""
        wanted = self.wanted()
        if wanted is None:
            import torch

            raise RuntimeError("No TensorRT for torch %s is available here." % torch.__version__)
        fresh = self.site() + ".new"
        shutil.rmtree(fresh, ignore_errors=True)
        # What the installers unpack on the way stays in the turbo folder, not in the system's temp.
        scratch = os.path.join(self.folder, "tmp")
        os.makedirs(scratch, exist_ok=True)
        asked = shared.checked(scratch, wanted["packages"])
        indexes = []  # type: List[str]
        for one in wanted["indexes"]:
            indexes += ["--extra-index-url", one]
        if self.uv and os.path.isfile(self.uv):
            command = [self.uv, "pip", "install", "--no-config", "--python", sys.executable, "--target", fresh, "--no-deps",
                       "--index-strategy", "unsafe-best-match"] + indexes + asked
            environment = dict(os.environ, UV_CACHE_DIR=os.path.join(self.folder, "cache"), UV_NO_PROGRESS="1")
        else:
            command = [sys.executable, "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--target", fresh,
                       "--no-deps", "--progress-bar", "off"] + indexes + asked
            environment = dict(os.environ)
        environment.pop("VIRTUAL_ENV", None)
        environment.update(TMP=scratch, TEMP=scratch, TMPDIR=scratch, PIP_NO_CACHE_DIR="1")
        flags = 0x08000000 if os.name == "nt" else 0  # no console window
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                   env=environment, creationflags=flags)
        stopper = threading.Thread(target=self._stop_when, args=(process, stopped))
        stopper.daemon = True
        stopper.start()
        for line in iter(process.stdout.readline, b""):
            text = line.decode("utf-8", "replace").rstrip()
            if text:
                say(text)
        code = process.wait()
        if stopped():
            shutil.rmtree(fresh, ignore_errors=True)
            return
        if code != 0:
            shutil.rmtree(fresh, ignore_errors=True)
            raise RuntimeError("TensorRT installation stopped (%s). See the engine log for details." % code)
        shutil.rmtree(scratch, ignore_errors=True)
        shutil.rmtree(self.site(), ignore_errors=True)
        os.rename(fresh, self.site())
        self.use_site()

    @staticmethod
    def _stop_when(process, stopped):
        while process.poll() is None:
            if stopped():
                process.kill()
                return
            time.sleep(0.5)

    # ------------------------------------------------------------ the engines

    def engines(self):
        return os.path.join(self.folder, "engines")

    def _file(self, made_for):
        return os.path.join(self.engines(), made_for + ".trt")

    def covering(self, checkpoint_file, loras, latent):
        # type: (str, List[Any], Any) -> Optional[Dict[str, Any]]
        """A built engine for this checkpoint and these LoRAs that takes this latent, as
        {"key", "width", "height"} (the size of its sheet), or None."""
        rows, columns = int(latent[-2]), int(latent[-1])
        if rows % 4 or columns % 4:
            return None
        for one in self.kept():
            width, height = int(one.get("width") or 0), int(one.get("height") or 0)
            if not width or key(checkpoint_file, loras, width, height) != one["key"]:
                continue
            near, far = low((height // 8, width // 8)), reach((height // 8, width // 8))
            if near[0] <= rows <= far[0] and near[1] <= columns <= far[1]:
                return {"key": one["key"], "width": width, "height": height}
        return None

    def ready(self, made_for):
        # type: (str) -> bool
        if self._unread.get(made_for) or made_for in self._failed:
            return False
        try:
            return os.path.getsize(self._file(made_for)) > 0
        except OSError:
            return False

    def unread(self, made_for):
        # type: (str) -> str
        """Why its file could not be used, when it is to be built anew."""
        return self._unread.get(made_for, "")

    def _built(self, made_for):
        # type: (str) -> None
        self._failed.pop(made_for, None)
        if made_for in self._unread:
            self._unread[made_for] = ""

    def not_loaded(self, made_for, error):
        # type: (str, BaseException) -> None
        """Its file did not load: it is built anew once; no better after that, it has failed."""
        why = "The TensorRT engine %s could not be loaded. See the engine log for details." % os.path.basename(self._file(made_for))
        print("turbo: %s does not load: %s" % (self._file(made_for), worded(error)), flush=True)
        if made_for in self._unread:
            self._unread[made_for], self._failed[made_for] = "", why
        else:
            self._unread[made_for] = why

    def building(self, made_for):
        # type: (str) -> bool
        with self._lock:
            return made_for in self._building

    def failed(self, made_for):
        # type: (str) -> Optional[str]
        return self._failed.get(made_for)

    def kept(self):
        # type: () -> List[Dict[str, Any]]
        """The engines on disk, newest first: their key, what they are for and their size."""
        found = []
        folder = self.engines()
        for name in os.listdir(folder) if os.path.isdir(folder) else []:
            if not name.endswith(".trt"):
                continue
            path = os.path.join(folder, name)
            about = {}  # type: Dict[str, Any]
            try:
                with open(path[:-4] + ".json", encoding="utf-8") as file:
                    about = json.load(file)
            except (OSError, ValueError):
                pass
            if os.path.getsize(path):  # an empty one is no engine
                found.append(dict(about, key=name[:-4], bytes=os.path.getsize(path), time=os.path.getmtime(path)))
        return sorted(found, key=lambda one: -one["time"])

    def _prune(self):
        for one in self.kept()[KEEP:]:
            for ending in (".trt", ".json"):
                try:
                    os.remove(os.path.join(self.engines(), one["key"] + ending))
                except OSError:
                    pass

    def build(self, patcher, made_for, width, height, about):
        # type: (Any, str, int, int, Dict[str, Any]) -> None
        """Build the engine of this ModelPatcher (its LoRAs on it) for a latent of this size and
        keep it on disk. Runs on ComfyUI's thread: it takes the graphics card for a while."""
        import comfy.model_management as mm
        import torch
        import torch_tensorrt

        with self._lock:
            self._building.add(made_for)
        unet = program = None
        try:
            extra = sdxl_extra(patcher.model.diffusion_model)
            if not extra:
                raise RuntimeError("TensorRT works only with SDXL checkpoints.")
            dtype = patcher.model.get_dtype()
            device = mm.get_torch_device()
            # ComfyUI puts LoRAs on the weights as they are used (its dynamic VRAM), which an
            # engine cannot follow: it is built from a plain copy of the UNet with the LoRAs
            # put into its weights here, the same sums ComfyUI makes.
            mm.unload_all_models()
            mm.soft_empty_cache()
            unet = baked_unet(patcher, dtype, device)
            rows, columns = int(height) // 8, int(width) // 8
            far = reach((rows, columns))
            near = low((rows, columns))
            channels = int(getattr(unet, "in_channels", 4))
            context = int(getattr(unet, "context_dim", 2048) or 2048)

            class Core(torch.nn.Module):
                def __init__(self, inner):
                    super(Core, self).__init__()
                    self.inner = inner

                def forward(self, x, t, c, y):
                    return self.inner(x, t, c, y)

            def example(batch, tokens):
                return (torch.randn(batch, channels, rows, columns, device=device, dtype=dtype), torch.full((batch,), 500.0, device=device),
                        torch.randn(batch, tokens, context, device=device, dtype=dtype), torch.randn(batch, extra, device=device, dtype=dtype))

            batch = torch.export.Dim("batch", min=1, max=2)
            tokens = torch.export.Dim("tokens", min=TOKENS[0], max=TOKENS[1])
            high = 4 * torch.export.Dim("rows", min=near[0] // 4, max=far[0] // 4)
            wide = 4 * torch.export.Dim("columns", min=near[1] // 4, max=far[1] // 4)
            doubled(unet)
            with torch.no_grad():
                program = torch.export.export(Core(unet).eval(), example(2, TOKENS[0]),
                                              dynamic_shapes=({0: batch, 2: high, 3: wide}, {0: batch}, {0: batch, 1: tokens}, {0: batch}),
                                              strict=False)
                # Tuned for the sheet's size, where most steps are made.
                shapes = [((1, channels) + near, (2, channels, rows, columns), (2, channels) + far, dtype),
                          ((1,), (2,), (2,), torch.float32),
                          ((1, TOKENS[0], context), (2, TOKENS[0], context), (2, TOKENS[1], context), dtype),
                          ((1, extra), (2, extra), (2, extra), dtype)]
                specs = [torch_tensorrt.Input(min_shape=low, opt_shape=usual, max_shape=high, dtype=kind) for low, usual, high, kind in shapes]
                data = torch_tensorrt.dynamo.convert_exported_program_to_serialized_trt_engine(
                    program, arg_inputs=specs, enabled_precisions={dtype}, truncate_double=True,
                    timing_cache_path=os.path.join(self.folder, "timing_cache.bin"))
            unet = program = None
            freed(mm)
            os.makedirs(self.engines(), exist_ok=True)
            fresh = self._file(made_for) + ".new"
            with open(fresh, "wb") as file:
                file.write(bytes(data))
            with open(self._file(made_for)[:-4] + ".json", "w", encoding="utf-8") as file:
                json.dump(dict(about, dtype=str(dtype).replace("torch.", ""), width=int(width), height=int(height)), file)
            os.replace(fresh, self._file(made_for))
            self._built(made_for)
            self._prune()
        except Exception as error:
            self._failed[made_for] = worded(error)
            raise
        finally:
            if unet is not None:
                unet = program = None
                freed(mm)
            with self._lock:
                self._building.discard(made_for)

    def module(self, made_for):
        """The engine of this key as a torch module, loaded from disk once; the one loaded before
        is let go (an engine holds the UNet's weights on the graphics card)."""
        with self._lock:
            if self._loaded is not None and self._loaded[0] == made_for:
                return self._loaded[1]
            self._loaded = None
        import tensorrt
        from torch_tensorrt.dynamo.runtime import TorchTensorRTModule

        with open(self._file(made_for), "rb") as file:
            data = file.read()
        engine = tensorrt.Runtime(tensorrt.Logger(tensorrt.Logger.WARNING)).deserialize_cuda_engine(data)
        if engine is None:
            raise RuntimeError("the file is damaged, or of another version of TensorRT")
        names = [engine.get_tensor_name(index) for index in range(engine.num_io_tensors)]
        inputs = [name for name in names if engine.get_tensor_mode(name) == tensorrt.TensorIOMode.INPUT]
        outputs = [name for name in names if name not in inputs]
        del engine
        made = TorchTensorRTModule(serialized_engine=data, input_binding_names=inputs, output_binding_names=outputs)
        with self._lock:
            self._loaded = (made_for, made)
        return made

    def let_go(self):
        # type: () -> bool
        """Let the loaded engine go; True when there was one."""
        with self._lock:
            had, self._loaded = self._loaded is not None, None
        return had


def freed(mm):
    """The copy of the UNet and its export hold each other (doubled): left to Python's own time they kept 4.9 GB of
    the graphics card beside the engine for several pictures, and an upscaler went over into the computer's memory."""
    gc.collect()
    mm.soft_empty_cache()


def baked_unet(patcher, dtype, device):
    """A plain copy of the UNet of a ComfyUI ModelPatcher, on the graphics card, with the patcher's
    patches (its LoRAs) put into the weights: comfy.lora.calculate_weight, as ComfyUI does."""
    import comfy.lora
    import comfy.ops
    import torch

    model = patcher.model
    plain = type(model.diffusion_model)(**model.model_config.unet_config, device="meta", operations=comfy.ops.disable_weight_init)
    found = model.diffusion_model.state_dict()
    weights = {}
    for name, tensor in found.items():
        key = "diffusion_model." + name
        value = tensor.to(device)
        if key in patcher.patches:
            value = comfy.lora.calculate_weight(patcher.patches[key], value.to(torch.float32), key)
        weights[name] = value.to(dtype)
    plain.load_state_dict(weights, strict=True, assign=True)
    return plain.to(device=device).eval()


def sdxl_extra(unet):
    # type: (Any) -> int
    """The size of the extra conditioning (size and crop) an SDXL UNet takes beside the prompt;
    0 for any other model."""
    if type(unet).__name__ != "UNetModel" or getattr(unet, "num_classes", None) != "sequential":
        return 0
    try:
        return int(unet.label_emb[0][0].in_features)
    except (AttributeError, IndexError, TypeError):
        return 0


def doubled(unet):
    """ComfyUI's UNet sizes each upsample to its skip connection, a size the engine cannot take
    while it changes. With the latent in steps of 4 that size is twice the input: the plain copy
    upsamples by two (the same pixels)."""
    import torch.nn.functional as F

    for layer in unet.modules():
        if type(layer).__name__ != "Upsample" or getattr(layer, "dims", 2) != 2:
            continue

        def forward(x, output_shape=None, layer=layer):
            x = F.interpolate(x, scale_factor=2.0, mode="nearest")
            return layer.conv(x) if layer.use_conv else x

        layer.forward = forward


def low(latent):
    # type: (Any) -> Tuple[int, int]
    """The smallest latent an engine built for this sheet's latent takes: down to the square a
    spot is repainted at."""
    return min(int(latent[-2]), SQUARE), min(int(latent[-1]), SQUARE)


def reach(latent):
    # type: (Any) -> Tuple[int, int]
    """The largest latent an engine built for this sheet's latent takes."""
    return int(int(latent[-2]) * REACH), int(int(latent[-1]) * REACH)


def wrapper(module, dtype, latent):
    # type: (Any, Any, Any) -> Callable[..., Any]
    """A ComfyUI DIFFUSION_MODEL wrapper that runs the engine where it fits (from the sheet's
    latent size, or the repaint square when smaller, to REACH times it, a batch of one or two, 77 to 308 tokens, nothing patched
    inside the UNet) and the model itself everywhere else. .used counts the passes the engine made."""
    rows, columns = low(latent)
    far = reach(latent)

    def run(executor, x, timesteps, context, y=None, control=None, transformer_options=None, **kwargs):
        options = transformer_options or {}
        fits = (y is not None and control is None and rows <= x.shape[-2] <= far[0] and columns <= x.shape[-1] <= far[1]
                and x.shape[-2] % 4 == 0 and x.shape[-1] % 4 == 0
                and 1 <= x.shape[0] <= 2
                and TOKENS[0] <= context.shape[1] <= TOKENS[1] and not options.get("patches") and not options.get("patches_replace")
                and not kwargs)
        if not fits:
            return executor(x, timesteps, context, y, control, transformer_options, **kwargs)
        run.used += 1
        return module(x.to(dtype), timesteps.float(), context.to(dtype), y.to(dtype)).to(x.dtype)

    run.used = 0
    return run
