import io
import os
import shutil
import struct
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import comfy, gguf_models, shared  # noqa: E402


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


class StateTest(unittest.TestCase):
    def test_the_page_is_told_which_gguf_models_wait_for_the_loader(self):
        host = object.__new__(comfy.ComfyHost)
        host._gguf = gguf_models.Gguf("D:/engine/gguf")
        host._gguf_families = lambda: {"klein-Q8_0.gguf": "flux2klein"}
        self.assertEqual(host.gguf_state(), {"can": True, "installed": False, "download": gguf_models.DOWNLOAD,
                                             "waiting": ["klein-Q8_0.gguf"]})
        host._gguf = gguf_models.Gguf()  # the ComfyUI extension: ComfyUI-GGUF is ComfyUI's to install
        self.assertFalse(host.gguf_state()["can"])

        class Ready(gguf_models.Gguf):
            def loader(self):
                return object

        host._gguf = Ready()
        self.assertEqual(host.gguf_state(), {"can": True, "installed": True, "download": gguf_models.DOWNLOAD})


if __name__ == "__main__":
    unittest.main()
