"""LUTs (nyxdiffusion/luts.py): reading .cube files, applying them, keeping them. Every file is
written here from numpy; there are no fixtures on disk."""
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402

from nyxdiffusion import luts  # noqa: E402
from nyxdiffusion.luts import Luts, Refused, apply_lut, prepare, read_cube  # noqa: E402


def grid(n, transform):
    """A 3D table [b][g][r] of transform(rgb)."""
    axis = np.linspace(0.0, 1.0, n, dtype=np.float32)
    blue, green, red = np.meshgrid(axis, axis, axis, indexing="ij")
    return transform(np.stack([red, green, blue], axis=-1)).astype(np.float32)


def identity(rgb):
    return rgb


def mild(rgb):
    level = rgb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    warm = np.array([1.0, 0.55, 0.2], dtype=np.float32)
    teal = np.array([0.0, 0.45, 0.55], dtype=np.float32)
    t = level[..., None]
    return np.clip(rgb + t * (warm - rgb) * 0.35 + (1 - t) * (teal - rgb) * 0.35, 0, 1) ** np.float32(1.1)


def cube(table, title="Test grade", head="", kind="3d"):
    """The bytes of a .cube file of a table, CRLF, with comments and a blank line."""
    lines = ["# written by a test"]
    if title is not None:
        lines.append('TITLE "%s"' % title)
    lines.append("LUT_%s_SIZE %d" % ("3D" if kind == "3d" else "1D", table.shape[0]))
    if head:
        lines.append(head)
    lines.append("")
    lines.extend("%.6f %.6f %.6f" % tuple(row) for row in table.reshape(-1, 3))
    return ("\r\n".join(lines) + "\r\n").encode("utf-8")


def exact(points, table):
    return luts._trilinear(points, table)


def picture(seed=0, size=(96, 128)):
    return np.random.RandomState(seed).rand(size[0], size[1], 3).astype(np.float32)


class ReadingTest(unittest.TestCase):
    def test_a_3d_table_reads_back_with_its_title_or_its_file_name(self):
        table = grid(17, identity)
        read = read_cube(cube(table), "x.cube")
        self.assertEqual((read["name"], read["kind"], read["size"]), ("Test grade", "3d", 17))
        np.testing.assert_allclose(read["table"], table, atol=1e-6)
        self.assertEqual(read_cube(cube(table, title=None), "Film look.CUBE")["name"], "Film look")
        self.assertEqual(read_cube(cube(table, title=None), "")["name"], "LUT")
        # A quoted title may hold a "#".
        self.assertEqual(read_cube(cube(table, title="No. #5"), "")["name"], "No. #5")

    def test_red_changes_fastest(self):
        # Output (r, 0, 0): a pure red stays red; a misread order would turn it blue.
        table = grid(5, lambda rgb: np.stack([rgb[..., 0], rgb[..., 0] * 0, rgb[..., 0] * 0], axis=-1))
        out = apply_lut(np.array([[[1.0, 0.0, 0.0]]], dtype=np.float32), prepare(read_cube(cube(table))), 1.0)
        np.testing.assert_allclose(out[0, 0], [1.0, 0.0, 0.0], atol=1e-4)
        out = apply_lut(np.array([[[0.0, 0.0, 1.0]]], dtype=np.float32), prepare(read_cube(cube(table))), 1.0)
        np.testing.assert_allclose(out[0, 0], [0.0, 0.0, 0.0], atol=1e-4)

    def test_other_keywords_are_skipped(self):
        read = read_cube(cube(grid(2, identity), head="LUT_IN_VIDEO_RANGE\r\nSOME_KEYWORD 1 2"), "")
        self.assertEqual(read["size"], 2)


class ApplyingTest(unittest.TestCase):
    def test_identity_gives_the_picture_back(self):
        # Within a tenth of a level: cv2.remap places a pixel to 1/32 of a 65-point cell.
        image = picture()
        for n in (2, 17, 33):
            out = apply_lut(image, prepare(read_cube(cube(grid(n, identity)))), 1.0)
            self.assertLess(float(np.abs(out - image).max()), 0.1 / 255, n)

    def test_a_small_table_is_within_a_tenth_of_a_level_of_exact_trilinear(self):
        table = grid(17, mild)
        image = picture(1, (256, 256))
        out = apply_lut(image, prepare(read_cube(cube(table))), 1.0)
        read = read_cube(cube(table))["table"]
        self.assertLess(float(np.abs(out - exact(image, read)).max()), 0.1 / 255)

    def test_strength_mixes(self):
        image = picture(2)
        prepared = prepare(read_cube(cube(grid(17, mild))))
        full = apply_lut(image, prepared, 1.0)
        np.testing.assert_allclose(apply_lut(image, prepared, 0.5), (image + full) / 2, atol=1e-5)

    def test_the_domain_scales_the_input(self):
        image = picture(3) * 0.9
        for head in ("DOMAIN_MIN 0 0 0\r\nDOMAIN_MAX 2 2 2", "LUT_3D_INPUT_RANGE 0 2"):
            out = apply_lut(image, prepare(read_cube(cube(grid(9, identity), head=head))), 1.0)
            np.testing.assert_allclose(out, image / 2, atol=0.1 / 255)

    def test_1d_tables(self):
        image = picture(4)
        curve = np.linspace(0, 1, 1024, dtype=np.float32) ** 2
        out = apply_lut(image, prepare(read_cube(cube(np.stack([curve] * 3, axis=-1), kind="1d"))), 1.0)
        self.assertLess(float(np.abs(out - image ** 2).max()), 0.1 / 255)
        long = np.linspace(0, 1, 65536, dtype=np.float32) ** 2
        prepared = prepare(read_cube(cube(np.stack([long] * 3, axis=-1), kind="1d")))
        self.assertEqual(prepared["n"], luts.MAX_1D_WORKING)
        self.assertLess(float(np.abs(apply_lut(image, prepared, 1.0) - image ** 2).max()), 0.1 / 255)


class RefusalsTest(unittest.TestCase):
    def refused(self, data, sentence):
        with self.assertRaises(Refused) as caught:
            read_cube(data, "x.cube")
        self.assertEqual(str(caught.exception), sentence)

    def test_each_refusal_is_its_sentence(self):
        good = cube(grid(2, identity)).decode()
        self.refused(b"", "no file")
        with mock.patch.object(luts, "MAX_FILE", 10):
            self.refused(cube(grid(2, identity)), "That file is too large.")
        self.refused(b"\xff\xfe\x00bad", "That file is not a .cube LUT.")
        self.refused(b"TITLE \"x\"\r\n0 0 0\r\n", "That file is not a .cube LUT: it has no LUT_3D_SIZE or LUT_1D_SIZE line.")
        self.refused(b"LUT_1D_SIZE 2\r\nLUT_3D_SIZE 2\r\n", "A .cube with both a 1D and a 3D table is not read: export it as one 3D table.")
        self.refused(b"LUT_3D_SIZE 200\r\n", "LUT_3D_SIZE is 2 to 129.")
        self.refused(b"LUT_3D_SIZE 2.5\r\n", "LUT_3D_SIZE is 2 to 129.")
        self.refused(b"LUT_1D_SIZE 1\r\n", "LUT_1D_SIZE is 2 to 65536.")
        self.refused(good.replace("LUT_3D_SIZE 2", "LUT_3D_SIZE 2\r\nDOMAIN_MIN 0 0").encode(), "DOMAIN_MIN and DOMAIN_MAX are three numbers each.")
        self.refused(good.replace("LUT_3D_SIZE 2", "LUT_3D_SIZE 2\r\nDOMAIN_MAX 1 0 1").encode(), "DOMAIN_MIN must be below DOMAIN_MAX on each colour.")
        lines = good.split("\r\n")
        bad_at = lines.index("1.000000 0.000000 0.000000")
        lines[bad_at] = "0.1 0.2 abc"
        self.refused("\r\n".join(lines).encode(), "Line %d of the LUT is not three numbers." % (bad_at + 1))
        lines[bad_at] = "0.1 0.2 nan"
        self.refused("\r\n".join(lines).encode(), "Line %d of the LUT is not three numbers." % (bad_at + 1))
        short = "\r\n".join(good.rstrip("\r\n").split("\r\n")[:-1]) + "\r\n"
        self.refused(short.encode(), "The LUT has 7 rows of colour where its size needs 8.")


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-luts-")
        self.store = Luts(os.path.join(self.folder, "luts"))

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_add_twice_is_one_lut_and_delete_and_restore(self):
        data = cube(grid(17, mild), title="Warm")
        entry, already = self.store.add(data, "warm.cube")
        self.assertFalse(already)
        again, already = self.store.add(cube(grid(17, mild), title="Other name"), "x.cube")
        self.assertTrue(already)
        self.assertEqual((again["id"], again["name"]), (entry["id"], "Warm"))
        self.assertEqual([lut["id"] for lut in self.store.list()], [entry["id"]])
        self.assertIsNotNone(self.store.get(entry["id"]))
        self.assertEqual(self.store.delete(entry["id"])["name"], "Warm")
        self.assertEqual(self.store.list(), [])
        self.assertIsNone(self.store.get(entry["id"]))
        self.assertEqual(self.store.restore(entry["id"])["id"], entry["id"])
        self.assertIsNotNone(self.store.get(entry["id"]))
        with self.assertRaises(Refused):
            self.store.restore(entry["id"])
        with self.assertRaises(Refused):
            self.store.delete("0123456789abcdef")

    def test_the_id_is_the_content_s(self):
        first = self.store.add(cube(grid(9, mild)), "a.cube")[0]["id"]
        other = Luts(os.path.join(self.folder, "elsewhere"))
        self.assertEqual(other.add(cube(grid(9, mild), title="Renamed"), "b.cube")[0]["id"], first)

    def test_an_id_is_never_a_path(self):
        for bad in ("../x", "..\\index", "0123456789ABCDEF", "", None):
            self.assertIsNone(self.store.get(bad))
            self.assertIsNone(self.store.find(bad))
            with self.assertRaises(Refused):
                self.store.delete(bad)

    def test_a_deleted_table_left_over_is_removed_on_start(self):
        entry = self.store.add(cube(grid(5, mild)), "a.cube")[0]
        self.store.delete(entry["id"])
        folder = os.path.join(self.folder, "luts")
        self.assertTrue(any(name.endswith(luts.DELETED) for name in os.listdir(folder)))
        Luts(folder)
        self.assertFalse(any(name.endswith(luts.DELETED) for name in os.listdir(folder)))

    def test_too_many(self):
        with mock.patch.object(luts, "MAX_LUTS", 2):
            self.store.add(cube(grid(3, identity)), "a.cube")
            self.store.add(cube(grid(4, identity)), "b.cube")
            with self.assertRaises(Refused) as caught:
                self.store.add(cube(grid(5, identity)), "c.cube")
        self.assertEqual(str(caught.exception), "There are 2 LUTs: delete one first.")


if __name__ == "__main__":
    unittest.main()
