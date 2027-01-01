import io
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import textwrap
import types
import unittest
import zipfile
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core_script import skip_without_a_package  # noqa: E402
from nyxdiffusion import comfy, gguf_models, gguf_weights, shared, turbo  # noqa: E402

try:
    import torch
except ImportError:  # pragma: no cover
    torch = None

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(REPO, "app", "core")


def text(value):
    data = value.encode("utf-8")
    return struct.pack("<Q", len(data)) + data


def gguf_file(path, tensors, metadata=()):
    """A .gguf file with these tensors ([(name, torch shape)]) and keys; no data after the header."""
    body = b"GGUF" + struct.pack("<IQQ", 3, len(tensors), len(metadata))
    for key, value in metadata:
        body += text(key)
        if isinstance(value, str):
            body += struct.pack("<I", 8) + text(value)
        elif isinstance(value, list):
            body += struct.pack("<IIQ", 9, 4, len(value)) + b"".join(struct.pack("<I", one) for one in value)
        else:
            body += struct.pack("<II", 4, value)
    for name, shape in tensors:
        body += text(name) + struct.pack("<I", len(shape)) + struct.pack("<%dQ" % len(shape), *reversed(shape))
        body += struct.pack("<IQ", 8, 0)
    with open(path, "wb") as handle:
        handle.write(body)


class HeaderTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_the_header_gives_names_and_shapes_in_torchs_order(self):
        path = os.path.join(self.folder, "klein.gguf")
        gguf_file(path, [("double_stream_modulation_img.lin.weight", [18432, 3072]), ("txt_in.weight", [3072, 7680]),
                         ("img_in.weight", [3072, 128])],
                  [("general.architecture", "flux"), ("general.file_type", 7),
                   ("comfy.gguf.orig_shape.img_in.weight", [3072, 64, 2])])
        found = gguf_models.header(path)
        self.assertEqual(found["txt_in.weight"]["shape"], [3072, 7680])
        self.assertEqual(found["img_in.weight"]["shape"], [3072, 64, 2])  # the shape before ComfyUI-GGUF reshaped it
        self.assertEqual(found["__metadata__"], {"general.architecture": "flux", "general.file_type": 7})
        # The family is told the same way as by a .safetensors header.
        self.assertEqual(comfy.told_by(found), "flux2klein")
        self.assertEqual(shared.tensors_of(path), found)

    def test_a_zimage_gguf_is_a_zimage(self):
        path = os.path.join(self.folder, "z.gguf")
        gguf_file(path, [("cap_embedder.1.weight", [3840, 2560]), ("noise_refiner.0.attention.k_norm.weight", [128]), ("cap_pad_token", [1, 3840])],
                  [("general.architecture", "lumina2")])
        self.assertEqual(comfy.family_of(path), "zimage")

    def test_a_file_that_is_not_a_gguf_one_says_nothing(self):
        broken = os.path.join(self.folder, "broken.gguf")
        with open(broken, "wb") as handle:
            handle.write(b"GGUF" + struct.pack("<IQQ", 3, 5, 0) + b"\x01")
        other = os.path.join(self.folder, "other.gguf")
        with open(other, "wb") as handle:
            handle.write(b"PK\x03\x04 not a model")
        for path in (broken, other, os.path.join(self.folder, "gone.gguf")):
            self.assertEqual(gguf_models.header(path), {}, path)
            self.assertIsNone(comfy.family_of(path))


class LoaderTest(unittest.TestCase):
    def test_without_a_loader_a_gguf_model_says_what_it_needs(self):
        loader = gguf_models.Gguf()
        self.assertIsNone(loader.loader())
        self.assertFalse(loader.installed())
        self.assertFalse(loader.can_install())
        with self.assertRaises(RuntimeError) as said:
            loader.load("klein.gguf")
        self.assertIn("GGUF loader", str(said.exception))
        with self.assertRaises(RuntimeError) as said:
            loader.install(lambda line: None, lambda: False)
        self.assertIn("ComfyUI-GGUF", str(said.exception))
        self.assertTrue(gguf_models.Gguf("D:/engine/gguf").can_install())

    def test_the_node_pack_is_unpacked_from_its_top_folder(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("ComfyUI-GGUF-6ea2651/__init__.py", "x = 1\n")
            archive.writestr("ComfyUI-GGUF-6ea2651/tools/convert.py", "y = 2\n")
            archive.writestr("ComfyUI-GGUF-6ea2651/../escape.py", "z = 3\n")
        folder = tempfile.mkdtemp()
        try:
            target = os.path.join(folder, "pack")
            gguf_models.Gguf._unpack(data.getvalue(), target)
            self.assertTrue(os.path.isfile(os.path.join(target, "__init__.py")))
            self.assertTrue(os.path.isfile(os.path.join(target, "tools", "convert.py")))
            self.assertFalse(os.path.exists(os.path.join(folder, "escape.py")))
        finally:
            shutil.rmtree(folder, ignore_errors=True)


class CheckedTest(unittest.TestCase):
    """[KITS-026] What is downloaded is held to its sha256: the loader's code, and the packages asked of uv."""

    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)

    @staticmethod
    def packed(files, top="ComfyUI-GGUF-1", how=zipfile.ZIP_STORED):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w", how) as archive:
            for name, words in files:
                archive.writestr(top + "/" + name, words)
        return data.getvalue()

    def test_a_loader_that_is_not_the_published_one_is_not_installed(self):
        gguf = gguf_models.Gguf(self.folder)
        opener = mock.Mock()
        opener.open.return_value.read.return_value = self.packed([("__init__.py", "x = 1\n")])
        with mock.patch.object(gguf, "_install_package"), mock.patch.object(gguf_models.urllib.request, "build_opener", return_value=opener):
            with self.assertRaisesRegex(RuntimeError, "its sha256 differs"):
                gguf.install(lambda text: None, lambda: False)
        self.assertEqual(os.listdir(self.folder), [])

    def test_the_digest_is_of_the_files_and_not_of_their_packing(self):
        files = [("__init__.py", "x = 1\n"), ("tools/convert.py", "y = 2\n")]
        known = gguf_models.digest_of(self.packed(files))
        self.assertEqual(gguf_models.digest_of(self.packed(files[::-1], "another-top", zipfile.ZIP_DEFLATED)), known)
        for other in (files[:1], files + [("more.py", "")], [files[0], ("tools/convert.py", "y = 3\n")], [files[0], ("tools/other.py", "y = 2\n")]):
            self.assertNotEqual(gguf_models.digest_of(self.packed(other)), known)

    def test_every_package_is_asked_for_by_its_sha256(self):
        ways = [(gguf_models, lambda one: one._install_package(os.path.join(self.folder, "new"), self.folder, lambda text: None, lambda: False), gguf_models.Gguf)]
        for wanted in turbo.PACKAGES.values():
            ways.append((turbo, lambda one, wanted=wanted: mock.patch.object(one, "wanted", return_value=wanted).__enter__() and one.install(lambda text: None, lambda: False), turbo.Turbo))
        for module, install, made in ways:
            for uv in (sys.executable, None):
                asked = []

                def started(command, **_):
                    with open(command[command.index("-r") + 1], encoding="utf-8") as file:
                        asked.append((command, file.read().splitlines()))
                    raise OSError("far enough")

                one = made(self.folder)
                one.uv = uv
                with mock.patch.object(module.subprocess, "Popen", started), self.assertRaisesRegex(OSError, "far enough"):
                    install(one)
                command, lines = asked[0]
                self.assertIn("--require-hashes", command)
                self.assertIn("--no-build-isolation", command)
                self.assertFalse([part for part in command if "==" in part], "nothing beside the list")
                self.assertTrue(lines)
                for line in lines:
                    self.assertRegex(line, r"^[\w-]+==[\w.+]+( --hash=sha256:[0-9a-f]{64})+$")


class StateTest(unittest.TestCase):
    def test_the_page_is_told_which_gguf_models_wait_for_the_loader(self):
        host = object.__new__(comfy.ComfyHost)
        host._gguf = gguf_models.Gguf("D:/engine/gguf")
        host._gguf_families = lambda: {"klein-Q8_0.gguf": "flux2klein"}
        self.assertEqual(host.gguf_state(), {"can": True, "installed": False, "download": gguf_models.DOWNLOAD,
                                             "waiting": ["klein-Q8_0.gguf"], "waiting_video": []})
        host._gguf = gguf_models.Gguf()  # the ComfyUI extension: ComfyUI-GGUF is ComfyUI's to install
        self.assertFalse(host.gguf_state()["can"])

        class Ready(gguf_models.Gguf):
            def loader(self):
                return object

        host._gguf = Ready()
        self.assertEqual(host.gguf_state(), {"can": True, "installed": True, "download": gguf_models.DOWNLOAD})


class VideoTest(unittest.TestCase):
    WAN = [("patch_embedding.weight", (5120, 16, 1, 2, 2)), ("head.modulation", (1, 2, 5120)), ("text_embedding.0.weight", (5120, 4096))]

    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        gguf_file(os.path.join(self.root, "Wan2.1_VACE-Q4.gguf"), self.WAN + [("vace_patch_embedding.weight", (5120, 96, 1, 2, 2))])
        for half in ("High", "Low"):
            gguf_file(os.path.join(self.root, "Wan2.2-T2V-A14B-%sNoise-Q4.gguf" % half), self.WAN)
        with open(os.path.join(self.root, "broken.gguf"), "wb") as out:
            out.write(b"GGUF")
        paths = types.ModuleType("folder_paths")
        paths.get_full_path = lambda _kind, name: os.path.join(self.root, name)
        for patch in (mock.patch.dict(sys.modules, folder_paths=paths), mock.patch.object(comfy, "_files", lambda _kind: []),
                      mock.patch.object(gguf_models, "files", lambda: sorted(os.listdir(self.root))), mock.patch.object(gguf_models, "path_of", lambda name: os.path.join(self.root, name))):
            patch.start()
            self.addCleanup(patch.stop)
        self.host = object.__new__(comfy.ComfyHost)
        self.host._gguf_families = dict



    def test_video_models_are_found_as_ggufs_too(self):
        """[VIDEO-171] With the loader they are models of Video, a pair among them; without it the page is told which wait for it."""
        loaded = []
        self.host._gguf = types.SimpleNamespace(installed=lambda: True, can_install=lambda: True, load=lambda name: loaded.append(name) or name)
        found, later, pairs = self.host._video_files()
        self.assertEqual(sorted(found.values()), ["wan22_t2v", "wan_vace"])
        self.assertEqual((found["Wan2.1_VACE-Q4.gguf"], later), ("wan_vace", {}))
        self.assertNotIn("waiting_video", self.host.gguf_state())
        halves = comfy._Halves(list(pairs.values())[0], self.host._gguf)
        with mock.patch.dict(sys.modules, {name: mock.MagicMock() for name in ("comfy", "comfy.model_management", "nodes", "torch")}):
            sys.modules["comfy"].model_management.get_free_memory = lambda *_: 1 << 40
            halves.half(0), halves.half(1), halves.half(0)
        self.assertEqual(loaded, ["Wan2.2-T2V-A14B-HighNoise-Q4.gguf", "Wan2.2-T2V-A14B-LowNoise-Q4.gguf"])

        self.host._gguf = types.SimpleNamespace(installed=lambda: False, can_install=lambda: True)
        self.assertEqual(self.host.video_models(), {})
        self.assertEqual(self.host.gguf_state()["waiting_video"], sorted(found, key=str.lower))


class WayTest(unittest.TestCase):
    """Which memory a GGUF model is loaded under."""

    def setUp(self):
        class Node(object):
            def load_unet(self, name):
                return ("the older patcher's " + name,)

        Node.__module__ = "a_pack.nodes"
        self.module = types.ModuleType("a_pack.nodes")
        self.module.folder_paths = types.SimpleNamespace(get_full_path=lambda kind, name: "D:/models/" + name)
        self.gguf = gguf_models.Gguf()
        self.gguf._loader = Node
        for one in (mock.patch.dict(sys.modules, {"a_pack.nodes": self.module}),
                    mock.patch.object(gguf_models, "path_of", lambda name: "D:/models/" + name)):
            one.start()
            self.addCleanup(one.stop)

    def test_the_cores_own_memory_where_it_runs(self):
        """[MODEL-149] Under the older patcher each step unpacked every layer again and waited for each copy."""
        asked = []
        with mock.patch.object(gguf_weights, "can", lambda: True), \
                mock.patch.object(gguf_weights, "load", lambda path, pack, again, said: asked.append((path, pack, again(), said)) or "the core's"):
            self.assertEqual(self.gguf.load("klein.gguf"), "the core's")
        # The core asks for the older way for what its dynamic memory does not do: it is at hand.
        self.assertEqual(asked, [("D:/models/klein.gguf", "a_pack", "the older patcher's klein.gguf", None)])

    def test_the_older_patcher_where_it_does_not(self):
        with mock.patch.object(gguf_weights, "can", lambda: False):
            self.assertEqual(self.gguf.load("klein.gguf"), "the older patcher's klein.gguf")

    def test_what_the_file_does_not_say_goes_with_it(self):
        """[MODEL-152] Some GGUF files of MiniMax H3 Image lack the steps it was distilled for: the core got no model of them."""
        said, asked = {"config": "steps"}, []
        with mock.patch.object(gguf_weights, "can", lambda: True), \
                mock.patch.object(gguf_weights, "load", lambda path, pack, again, said: asked.append(said)):
            self.gguf.load("h3.gguf", said)
        self.assertEqual(asked, [said])
        read = self.module.gguf_sd_loader = lambda path: ({"a": 1}, {"arch": "hyvid", "metadata": {"own": "kept"}})
        self.gguf._loader.load_unet = lambda node, name: (self.module.gguf_sd_loader(name),)
        with mock.patch.object(gguf_weights, "can", lambda: False):
            self.assertEqual(self.gguf.load("h3.gguf", said), ({"a": 1}, {"arch": "hyvid", "metadata": {"own": "kept", "config": "steps"}}))
        self.assertIs(self.module.gguf_sd_loader, read, "the next model is read as it is")


HEAD = """
import sys
sys.argv = [sys.argv[0], "--cpu"]
sys.path[:0] = [%r, %r]
import comfy.options
comfy.options.enable_args_parsing()  # or --cpu is not read
import torch
import comfy.memory_management as memory, comfy.model_patcher, comfy.ops
import comfy_aimdo.torch
from comfy.weight_adapter.lora import LoRAAdapter
from nyxdiffusion import gguf_weights

torch.manual_seed(0)
cpu = torch.device("cpu")
unpacked = []

def unpack(raw, kind, shape, dtype=None):  # a byte a value, in place of GGUF's formulas
    unpacked.append(kind)
    return ((raw.float() - 128) / 64).reshape(shape)

class Bytes(torch.Tensor):  # as ComfyUI-GGUF's tensor: packed bytes that know their type and shape
    def detach(self):  # a Parameter is made of what this gives
        made = super().detach()
        made.tensor_type, made.tensor_shape = self.tensor_type, self.tensor_shape
        return made

def packed(shape):
    made = torch.randint(0, 256, (shape[0] * shape[1],), dtype=torch.uint8).as_subclass(Bytes)
    made.tensor_type, made.tensor_shape = "Q", torch.Size(shape)
    return made

def lora(shape, key, strength):
    up, down = torch.randn(shape[0], 4), torch.randn(4, shape[1])
    return [(strength, LoRAAdapter(set(), (up, down, 4.0, None, None, None)), 1.0, None, None)]
"""


@unittest.skipIf(torch is None or not os.path.isdir(os.path.join(CORE, "comfy")), "needs torch and the core")
class WeightsTest(unittest.TestCase):
    """gguf_weights on the core's own functions, on the processor: the place on the card is a tensor."""

    def run_with_the_core(self, script):
        ran = subprocess.run([sys.executable, "-c", HEAD % (CORE, REPO) + textwrap.dedent(script)],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=REPO, timeout=300)
        errors = ran.stderr.decode("utf-8", "replace")
        if ran.returncode:
            skip_without_a_package(errors)
        self.assertEqual(ran.returncode, 0, errors + ran.stdout.decode("utf-8", "replace"))
        self.assertIn("all right", ran.stdout.decode())

    def test_a_layer_is_unpacked_once_where_it_fits_and_alike_everywhere(self):
        """[MODEL-150] The same numbers, LoRA and all, in the three cases: kept unpacked, kept packed, not kept."""
        self.run_with_the_core("""
            shape = (96, 64)
            layer = torch.nn.Linear(64, 96)
            layer.weight = torch.nn.Parameter(packed(shape).as_subclass(torch.Tensor), requires_grad=False)
            layer.gguf = gguf_weights.Packed(unpack, "Q", torch.Size(shape), torch.bfloat16)
            changes = {"weight": lora(shape, "weight", 0.7), "bias": [(0.5, ("diff", (torch.randn(96),)), 1.0, None, None)]}

            def gathered():
                like = [layer.weight, layer.bias]
                buffer = torch.zeros(memory.vram_aligned_size(like), dtype=torch.uint8)
                for part, one in zip(memory.interpret_gathered_like(like, buffer), like):
                    part.copy_(one)
                return buffer

            def steps(room, count=3):
                home = torch.zeros(max(room, 1), dtype=torch.uint8)
                comfy_aimdo.torch.aimdo_to_tensor = lambda place, device: home[:place[2]]
                layer._v, layer._v_signature = (None, 0, room), None
                del unpacked[:]
                made = []
                for _ in range(count):
                    signed = layer._v_signature is not None
                    layer._prefetch = {"resident": signed, "signature": 1 if room else None, "xfer_dest": None if signed else gathered()}
                    made.append(gguf_weights.resolve(layer, torch.bfloat16, cpu, torch.bfloat16, True))
                return made, len(unpacked)

            for with_lora in (False, True):
                for name in ("weight", "bias"):
                    patch = comfy.model_patcher.LowVramPatch(name, changes) if with_lora else None
                    if patch is not None:
                        patch.prepared_patches = changes[name]  # as the core leaves them when it has moved them
                    setattr(layer, name + "_lowvram_function", patch)
                small, large = memory.vram_aligned_size([layer.weight, layer.bias]), memory.vram_aligned_size(layer.gguf.places(layer.bias))
                assert small < large
                plain = unpack(layer.weight, "Q", shape).to(torch.bfloat16)
                kept, once = steps(large)
                tight, each = steps(small)
                loose, always = steps(0)
                assert (once, each, always) == (1, 3, 3), (once, each, always)
                first = kept[0]
                assert torch.equal(first[0], plain) == (not with_lora)
                assert torch.equal(first[1], layer.bias.to(torch.bfloat16)) == (not with_lora)
                for weight, bias in kept + tight + loose:
                    assert weight.dtype == bias.dtype == torch.bfloat16 and tuple(weight.shape) == shape
                    assert torch.equal(weight, first[0]) and torch.equal(bias, first[1])
            print("all right")
        """)

    def test_what_stays_packed(self):
        """[MODEL-151] The core reads the shape of a model's way in to count its channels: that one has to be the true one."""
        self.run_with_the_core("""
            model = torch.nn.Module()
            model.img_in, model.inner = torch.nn.Linear(128, 1024, bias=False), torch.nn.Linear(1024, 1100, bias=True)
            model.little, model.norm = torch.nn.Linear(16, 16, bias=False), torch.nn.LayerNorm(1024)
            model.plain = torch.nn.Linear(1024, 1024, bias=False)
            left = model.plain.weight
            for one, shape in ((model.img_in, (1024, 128)), (model.inner, (1100, 1024)), (model.little, (16, 16))):
                one.weight = torch.nn.Parameter(packed(shape), requires_grad=False)
            true = unpack(model.img_in.weight.as_subclass(torch.Tensor), "Q", (1024, 128)).to(torch.bfloat16)
            gguf_weights.settle_in(model, Bytes, unpack, torch.bfloat16)
            assert torch.equal(model.img_in.weight, true) and model.img_in.weight.shape == (1024, 128)
            assert model.little.weight.dtype == torch.bfloat16 and model.little.weight.shape == (16, 16)
            assert [name for name, one in model.named_modules() if getattr(one, "gguf", None)] == ["inner"]
            assert model.inner.weight.dtype == torch.uint8 and type(model.inner.weight.data) is torch.Tensor
            assert model.inner.gguf.shape == (1100, 1024) and model.plain.weight is left
            # A LoRA that changes the size of a layer: unpacked for good, as a file of another kind has it.
            model.inner._v = model.inner._v_signature = 1
            gguf_weights.unpack_for_good(model.inner)
            assert model.inner.weight.shape == (1100, 1024) and model.inner.gguf is None and "_v" not in model.inner.__dict__
            print("all right")
        """)

    def test_a_row_unpacked_while_reading(self):
        """[MODEL-180] The biases of a published file are BF16 rows, which ComfyUI-GGUF unpacks as it reads and gives
        as its own kind of tensor of no type: they were taken for packed bytes and the model did not load."""
        self.run_with_the_core("""
            import ctypes, os, tempfile, types
            import comfy_aimdo.model_mmap
            from unittest import mock

            row, block = torch.randn(32).to(torch.bfloat16), torch.randint(0, 256, (64,), dtype=torch.uint8)
            data = torch.cat([row.view(torch.uint8), block])
            held = ctypes.create_string_buffer(bytes(data.tolist()), len(data))

            class Map(object):  # the core's map of a file, over memory
                def __init__(self, path):
                    pass
                def get(self):
                    return ctypes.addressof(held)
                def get_file_handle(self):
                    return 0

            def loader(path):
                whole = block.clone().as_subclass(Bytes)
                whole.tensor_type, whole.tensor_shape = "Q", torch.Size((8, 8))
                raw = row.view(torch.uint8).clone().as_subclass(Bytes)
                raw.tensor_type, raw.tensor_shape = "BF16", torch.Size((32,))
                unpacked = raw.view(torch.bfloat16).float()  # of the pack's kind still
                unpacked.tensor_type, unpacked.tensor_shape = None, torch.Size((32,))
                assert type(unpacked) is Bytes
                return {"bias": unpacked, "weight": whole}, {"metadata": {"a": "b"}}

            def made(raw, tensor_type, tensor_shape):
                raw = raw.as_subclass(Bytes)
                raw.tensor_type, raw.tensor_shape = tensor_type, tensor_shape
                return raw

            entries = [types.SimpleNamespace(name="bias", data_offset=0, n_bytes=64), types.SimpleNamespace(name="weight", data_offset=64, n_bytes=64)]
            Bytes.__new__ = lambda cls, raw, tensor_type, tensor_shape: made(raw, tensor_type, tensor_shape)
            Bytes.__init__ = lambda self, *args, **kwargs: None
            handle, path = tempfile.mkstemp()
            os.write(handle, bytes(data.tolist()))
            os.close(handle)
            with mock.patch.object(comfy_aimdo.model_mmap, "ModelMMAP", Map):
                tensors, said = gguf_weights.read(path, lambda path: types.SimpleNamespace(tensors=entries), loader, Bytes, {"BF16": torch.bfloat16})
            assert type(tensors["bias"]) is torch.Tensor and torch.equal(tensors["bias"], row.float()), tensors["bias"]
            assert tensors["weight"].tensor_type == "Q" and torch.equal(tensors["weight"].as_subclass(torch.Tensor), block)
            assert said == {"a": "b"}
            os.remove(path)
            print("all right")
        """)

    def test_the_other_layers_are_the_cores(self):
        self.run_with_the_core("""
            asked = []
            comfy.ops.resolve_cast_module_with_vbar = lambda s, *rest, return_weights=True: asked.append(rest) or "the core's"
            gguf_weights.install()
            once = comfy.ops.resolve_cast_module_with_vbar
            gguf_weights.install()
            assert comfy.ops.resolve_cast_module_with_vbar is once
            gguf_weights.resolve = lambda s, dtype, device, bias_dtype, return_weights: ("ours", return_weights)
            layer = torch.nn.Linear(4, 4)
            assert once(layer, 1, 2, 3, 4, 5) == "the core's" and asked == [(1, 2, 3, 4, 5)]
            layer.gguf = object()
            assert once(layer, 1, 2, 3, 4, 5, return_weights=False) == ("ours", False)
            layer.gguf = None  # unpacked for good
            assert once(layer, 1, 2, 3, 4, 5) == "the core's"
            print("all right")
        """)

    def test_room_for_unpacked_weights_only_when_all_of_them_fit(self):
        self.run_with_the_core("""
            import comfy.model_management

            def load(room, given=()):
                model = torch.nn.Module()
                model.a, model.b, model.c = (torch.nn.Linear(1024, 1024, bias=False) for _ in range(3))
                for one in (model.a, model.b):
                    one.weight = torch.nn.Parameter(torch.zeros(1024 * 1024, dtype=torch.uint8), requires_grad=False)
                    one.gguf = gguf_weights.Packed(unpack, "Q", torch.Size((1024, 1024)), torch.bfloat16)
                taken = []
                comfy.model_management.maximum_vram_for_weights = lambda device=None: room
                comfy.model_patcher.ModelPatcherDynamic.load = lambda self, *args, **kwargs: None
                patcher = object.__new__(gguf_weights.patcher_class())
                patcher.model, patcher.patches, patcher.load_device = model, dict(given), cpu
                patcher._vbar_get = lambda create=False: type("Room", (), {"alloc": staticmethod(lambda size: taken.append(size) or ("place", size))})
                patcher.load()
                patcher.load()  # the next picture: the places are there
                return taken, model

            whole = 2 * 1024 * 1024
            taken, model = load(2 * whole)
            assert len(taken) == 2 and min(taken) >= whole and not hasattr(model.c, "_v"), taken
            taken, model = load(2 * whole - 1)
            assert taken == [] and not hasattr(model.a, "_v")
            print("all right")
        """)


if __name__ == "__main__":
    unittest.main()
