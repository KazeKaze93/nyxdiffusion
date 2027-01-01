"""GGUF models: diffusion models stored quantized (Q8_0, Q4_K and the like) in .gguf files.

- The header of a .gguf file is read here, in plain Python (header()): the names and shapes of
  its tensors tell the family of the model the same way the header of a .safetensors file does
  (comfy.FAMILIES). Nothing else of the file is read.
- Loading one needs city96's ComfyUI-GGUF (Apache-2.0) and the gguf package. ComfyUI's own
  installed copy is used when it has one (its node UnetLoaderGGUF); NyxDiffusion's own engine
  installs it when asked for, into <engine folder>/gguf: the package with uv, the node pack at
  COMMIT from GitHub (Gguf.install()).
- A GGUF model is put together like the other models loaded in parts: its text encoder and VAE
  are the family's files beside it.

Nothing here is imported by the A1111 family at import time; header() is plain Python.
"""

import hashlib
import importlib.util
import io
import os
import shutil
import struct
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile

from . import civitai, shared

try:
    from typing import Any, Callable, Dict, List, Optional  # noqa: F401
except ImportError:  # pragma: no cover
    pass

PACKAGE = {"gguf==0.19.0": ["70bcd10edfe697fb2dad6e40af2234b9d8ece9a41a99761405121ebda1c3c1cd"]}
COMMIT = "6ea2651e7df66d7585f6ffee804b20e92fb38b8a"  # city96/ComfyUI-GGUF, 2026-01-12
PACK_URL = "https://codeload.github.com/city96/ComfyUI-GGUF/zip/" + COMMIT
# The sha256 of its files, by digest_of: GitHub packs the zip anew when asked, and may pack it another way.
PACK_SHA256 = "253524784d571b44f93cfa4401fc29b132399172f4b83f32aaba03bc04ab094b"
DOWNLOAD = "1 MB"
LOADER = "UnetLoaderGGUF"
MODULE = "nyxdiffusion_gguf"  # the name the engine's own copy of the node pack is imported as
ORIGINAL_SHAPE = "comfy.gguf.orig_shape."  # what ComfyUI-GGUF writes for a tensor it reshaped
# The sizes of GGUF's value types, by their number (gguf's GGUFValueType); 8 is a string, 9 an array.
_FORMATS = {0: "B", 1: "b", 2: "H", 3: "h", 4: "I", 5: "i", 6: "f", 7: "?", 10: "Q", 11: "q", 12: "d"}
# What the pack at COMMIT does not know by itself, as it names one: the architecture a file gives, and
# the tensors that tell it in a file that gives none (those of stable-diffusion.cpp).
TAUGHT = {"moss_image": ("shared_block_modulation.weight", "layers.0.proj.ffn_up_gate.weight"),
          "flux3": ("content_mode_blocks.image.0.attn_out.weight", "single_stream_modulations.txt.lin.weight"),
          "ernie_image": ("layers.0.mlp.linear_fc2.weight", "layers.0.self_attention.to_q.weight")}
KINDS = ("diffusion_models", "unet", "checkpoints")  # the folders .gguf models are looked for in
MOST_VALUES = 64 * 1024 * 1024  # a header that says more than this is not read


class _Header(object):
    def __init__(self, handle):
        self.handle = handle

    def take(self, form):
        size = struct.calcsize("<" + form)
        data = self.handle.read(size)
        if len(data) != size:
            raise ValueError("the file ends inside its header")
        return struct.unpack("<" + form, data)

    def text(self):
        length, = self.take("Q")
        if length > MOST_VALUES:
            raise ValueError("a name too long")
        return self.handle.read(length).decode("utf-8", "replace")

    def value(self, kind):
        if kind == 8:
            return self.text()
        if kind == 9:
            inner, count = self.take("IQ")
            if count > MOST_VALUES:
                raise ValueError("an array too long")
            return [self.value(inner) for _ in range(count)]
        if kind not in _FORMATS:
            raise ValueError("a value of an unknown kind")
        return self.take(_FORMATS[kind])[0]


def header(path):
    # type: (str) -> Dict[str, Any]
    """What a .gguf file says it holds, {tensor name: {"shape": [...]}} with the shapes in
    torch's order (GGUF writes them the other way round), plus "__metadata__" with its keys.
    Empty for a file that is not a GGUF one, a broken one, or one that is not there."""
    try:
        with open(path, "rb") as handle:
            if handle.read(4) != b"GGUF":
                return {}
            read = _Header(handle)
            version, = read.take("I")
            if version < 2:
                return {}
            tensors, keys = read.take("QQ")
            if tensors > MOST_VALUES or keys > MOST_VALUES:
                return {}
            metadata = {}  # type: Dict[str, Any]
            for _ in range(keys):
                key = read.text()
                kind, = read.take("I")
                metadata[key] = read.value(kind)
            found = {}  # type: Dict[str, Any]
            for _ in range(tensors):
                name = read.text()
                dimensions, = read.take("I")
                if dimensions > 8:
                    return {}
                shape = list(reversed(read.take("%dQ" % dimensions)))
                read.take("IQ")  # its type and where its data starts
                original = metadata.get(ORIGINAL_SHAPE + name)
                found[name] = {"shape": [int(side) for side in original] if isinstance(original, list) else shape}
    except (OSError, ValueError, struct.error):
        return {}
    found["__metadata__"] = dict((key, value) for key, value in metadata.items()
                                 if not key.startswith(ORIGINAL_SHAPE) and not isinstance(value, list))
    return found


def files():
    # type: () -> List[str]
    """The .gguf files of ComfyUI's diffusion model folders (its "unet" folders too) and of its
    checkpoint folders, where Forge keeps them, named the way ComfyUI names the files it lists."""
    try:
        import folder_paths
    except ImportError:
        return []
    found = set()
    for kind in KINDS:
        try:
            folders = folder_paths.get_folder_paths(kind)
        except Exception:
            continue
        for folder in folders:
            if not os.path.isdir(folder):
                continue
            names = folder_paths.recursive_search(folder, excluded_dir_names=[".git"])[0]
            found.update(name for name in names if name.lower().endswith(".gguf"))
    return sorted(found, key=str.lower)


def path_of(name):
    # type: (str) -> Optional[str]
    try:
        import folder_paths
    except ImportError:
        return None
    for kind in KINDS:
        try:
            found = folder_paths.get_full_path(kind, name)
        except Exception:
            found = None
        if found:
            return found
    return None


class _Told(object):
    """folder_paths as it is, but for the place of one file."""

    def __init__(self, folders, name, path):
        self._folders, self._name, self._path = folders, name, path

    def __getattr__(self, name):
        return getattr(self._folders, name)

    def get_full_path(self, kind, name):
        return self._path if name == self._name else self._folders.get_full_path(kind, name)


def _telling(read, metadata):
    """The pack's reader of a file, giving this metadata beside what the file says."""
    def reading(*args, **kwargs):
        state, extra = read(*args, **kwargs)
        return state, dict(extra, metadata=dict(extra.get("metadata") or {}, **metadata))

    return reading


class Gguf(object):
    """The GGUF loader: ComfyUI's own copy of ComfyUI-GGUF, else the one installed into
    `folder` (the engine sets it; the ComfyUI extension never does: there ComfyUI's own is
    used, or none)."""

    def __init__(self, folder="", uv=""):
        # type: (str, str) -> None
        self.folder = folder
        self.uv = uv
        self._lock = threading.Lock()
        self._loader = None  # type: Any

    def site(self):
        return os.path.join(self.folder, "site")

    def pack(self):
        return os.path.join(self.folder, "ComfyUI-GGUF")

    def can_install(self):
        return bool(self.folder)

    def loader(self):
        # type: () -> Any
        """ComfyUI-GGUF's UnetLoaderGGUF class, or None when there is none to use."""
        if self._loader is not None:
            return self._loader
        try:
            import nodes

            found = nodes.NODE_CLASS_MAPPINGS.get(LOADER)
        except Exception:
            found = None
        if found is None and self.folder and os.path.isfile(os.path.join(self.pack(), "__init__.py")):
            with self._lock:
                found = self._import_own()
        self._loader = found
        return found

    def _import_own(self):
        # type: () -> Any
        site = self.site()
        if os.path.isdir(site) and site not in sys.path:
            sys.path.append(site)
        module = sys.modules.get(MODULE)
        if module is None:
            spec = importlib.util.spec_from_file_location(MODULE, os.path.join(self.pack(), "__init__.py"),
                                                          submodule_search_locations=[self.pack()])
            module = importlib.util.module_from_spec(spec)
            sys.modules[MODULE] = module
            try:
                spec.loader.exec_module(module)
                _teach(module)
            except Exception:
                sys.modules.pop(MODULE, None)
                raise
        return getattr(module, "NODE_CLASS_MAPPINGS", {}).get(LOADER)

    def installed(self):
        # type: () -> bool
        try:
            return self.loader() is not None
        except Exception:
            return False

    def load(self, name, metadata=None):
        # type: (str, Optional[Dict[str, str]]) -> Any
        """The model of a .gguf file: read by ComfyUI-GGUF, its weights moved by the core (gguf_weights).
        `metadata`: what the core must know of it and its file does not say (comfy.H3IMAGE_CONFIG)."""
        loader = self.loader()
        if loader is None:
            raise RuntimeError("The model %s is a GGUF one: it needs the GGUF loader, installed from the form." % name)
        path = path_of(name)
        module = sys.modules.get(getattr(loader, "__module__", ""))
        from . import gguf_weights

        if path is not None and module is not None and gguf_weights.can():
            return gguf_weights.load(path, module.__name__.rpartition(".")[0], lambda: self._load_the_old_way(loader, module, name, path, metadata), metadata)
        return self._load_the_old_way(loader, module, name, path, metadata)

    def _load_the_old_way(self, loader, module, name, path, metadata=None):
        # type: (Any, Any, str, Optional[str], Optional[Dict[str, str]]) -> Any
        """By ComfyUI-GGUF's own node, under ComfyUI's older patcher: a card the core's dynamic memory does not know."""
        folders = getattr(module, "folder_paths", None)
        read = getattr(module, "gguf_sd_loader", None)
        if metadata and read is not None:
            with self._lock:
                module.gguf_sd_loader = _telling(read, metadata)
                try:
                    return self._load_from(loader, module, folders, name, path)
                finally:
                    module.gguf_sd_loader = read
        with self._lock:
            return self._load_from(loader, module, folders, name, path)

    @staticmethod
    def _load_from(loader, module, folders, name, path):
        if folders is None or path is None or folders.get_full_path("unet", name):
            return loader().load_unet(name)[0]
        # In a checkpoint folder: the pack asks for a file of the "unet" folders alone, so it is told this one.
        module.folder_paths = _Told(folders, name, path)
        try:
            return loader().load_unet(name)[0]
        finally:
            module.folder_paths = folders

    def install(self, say, stopped):
        # type: (Callable[[str], None], Callable[[], bool]) -> None
        """Install the gguf package and ComfyUI-GGUF into the folder. A stopped install leaves
        nothing half there."""
        if not self.folder:
            raise RuntimeError("The GGUF loader is installed in NyxDiffusion's own engine only: in ComfyUI, install ComfyUI-GGUF.")
        os.makedirs(self.folder, exist_ok=True)
        fresh_site, fresh_pack = self.site() + ".new", self.pack() + ".new"
        for one in (fresh_site, fresh_pack):
            shutil.rmtree(one, ignore_errors=True)
        scratch = os.path.join(self.folder, "tmp")
        os.makedirs(scratch, exist_ok=True)
        try:
            self._install_package(fresh_site, scratch, say, stopped)
            if stopped():
                return
            say("Downloading ComfyUI-GGUF %s" % COMMIT[:7])
            data = urllib.request.build_opener(civitai.KeepsEncryption).open(PACK_URL, timeout=60).read()
            if digest_of(data) != PACK_SHA256:
                raise RuntimeError("The downloaded file differs from the one GitHub lists (its sha256 differs); it was not saved.")
            self._unpack(data, fresh_pack)
            if stopped():
                return
            for fresh, final in ((fresh_site, self.site()), (fresh_pack, self.pack())):
                shutil.rmtree(final, ignore_errors=True)
                os.rename(fresh, final)
        finally:
            for one in (fresh_site, fresh_pack, scratch):
                shutil.rmtree(one, ignore_errors=True)
        self._loader = None
        if not self.installed():
            raise RuntimeError("The GGUF loader was installed but does not load: see the engine's log for details.")

    def _install_package(self, target, scratch, say, stopped):
        asked = shared.checked(scratch, PACKAGE)
        if self.uv and os.path.isfile(self.uv):
            command = [self.uv, "pip", "install", "--no-config", "--python", sys.executable, "--target", target, "--no-deps"] + asked
            environment = dict(os.environ, UV_CACHE_DIR=os.path.join(self.folder, "cache"), UV_NO_PROGRESS="1")
        else:
            command = [sys.executable, "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--target", target,
                       "--no-deps", "--progress-bar", "off"] + asked
            environment = dict(os.environ)
        environment.pop("VIRTUAL_ENV", None)
        environment.update(TMP=scratch, TEMP=scratch, TMPDIR=scratch, PIP_NO_CACHE_DIR="1")
        flags = 0x08000000 if os.name == "nt" else 0  # no console window
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                   env=environment, creationflags=flags)
        stopper = threading.Thread(target=_stop_when, args=(process, stopped))
        stopper.daemon = True
        stopper.start()
        for line in iter(process.stdout.readline, b""):
            text = line.decode("utf-8", "replace").rstrip()
            if text:
                say(text)
        code = process.wait()
        if code != 0 and not stopped():
            raise RuntimeError("Installation of gguf stopped (%s). See the engine log for details." % code)

    @staticmethod
    def _unpack(data, target):
        # type: (bytes, str) -> None
        """The files of GitHub's zip of the node pack (all under one top folder) into target."""
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for name, entry in _entries(archive):
                path = os.path.join(target, *name.split("/"))
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with archive.open(entry) as source, open(path, "wb") as copy:
                    shutil.copyfileobj(source, copy)
        if not os.path.isfile(os.path.join(target, "__init__.py")):
            raise RuntimeError("The ComfyUI-GGUF download has no __init__.py.")


def _entries(archive):
    # type: (zipfile.ZipFile) -> List[Tuple[str, zipfile.ZipInfo]]
    """The files under the one top folder of GitHub's zip, by their names in it."""
    named = [("/".join(entry.filename.replace("\\", "/").split("/")[1:]), entry) for entry in archive.infolist()]
    return [(name, entry) for name, entry in named if name and not name.endswith("/") and ".." not in name.split("/")]


def digest_of(data):
    # type: (bytes) -> str
    """One sha256 for what is in GitHub's zip: of a line for each file, its name and its own sha256."""
    whole = hashlib.sha256()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for name, entry in sorted(_entries(archive), key=lambda one: one[0]):
            whole.update(("%s\0%s\n" % (name, hashlib.sha256(archive.read(entry)).hexdigest())).encode("utf-8"))
    return whole.hexdigest()


def _teach(pack):
    # type: (Any) -> None
    """The architectures of TAUGHT told to the imported pack, in memory: its files stay as they came."""
    known = sys.modules[pack.__name__ + ".loader"].IMG_ARCH_LIST
    convert = importlib.import_module(pack.__name__ + ".tools.convert")
    for arch, tensors in TAUGHT.items():
        if arch not in known:
            known.add(arch)
            convert.arch_list.append(type("Taught", (convert.ModelTemplate,), {"arch": arch, "keys_detect": [tensors]}))


def _stop_when(process, stopped):
    while process.poll() is None:
        if stopped():
            process.kill()
            return
        time.sleep(0.5)
