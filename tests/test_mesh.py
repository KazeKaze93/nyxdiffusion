"""3D: the families, the request, the picture as the model sees it, the meshes in the library and
the routes (nyxdiffusion/mesh.py)."""
import json
import os
import shutil
import struct
import sys
import tempfile
import time
import unittest
from unittest import mock

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import mesh  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

# The tensors that tell Hunyuan 3D 2.1 in a checkpoint, as ComfyUI's model detection reads them.
HUNYUAN21 = ["model.diffusion_model.t_embedder.mlp.2.weight", "model.diffusion_model.blocks.0.attn1.k_norm.weight",
             "model.diffusion_model.x_embedder.weight", "first_stage_model.decoder.weight"]


def read_glb(path):
    with open(path, "rb") as handle:
        magic, version, length = struct.unpack("<III", handle.read(12))
        size, _kind = struct.unpack("<II", handle.read(8))
        document = json.loads(handle.read(size).decode("utf-8"))
    return magic, version, length, document


class FamiliesTest(unittest.TestCase):
    def test_hunyuan_21_is_told_by_its_tensors_and_not_taken_for_direct3d(self):
        self.assertEqual(mesh.family_of_names(HUNYUAN21, checkpoint=True), "hunyuan3d21")
        self.assertIsNone(mesh.family_of_names(HUNYUAN21))
        # Direct3D v3 has the same tensors and one of its own: ComfyUI reads it as Direct3D.
        self.assertIsNone(mesh.family_of_names(HUNYUAN21 + ["model.diffusion_model.decoder.res_blocks.0.compact_proj.weight"], checkpoint=True))
        self.assertIsNone(mesh.family_of_names(["model.diffusion_model.input_blocks.0.0.weight"], checkpoint=True))

    def test_trellis2_is_told_by_its_tensors_and_not_taken_for_pixal3d(self):
        trellis = ["img2shape.t_embedder.mlp.0.weight", "shape2txt.t_embedder.mlp.0.weight", "structure_model.blocks.0.attn.weight"]
        self.assertEqual(mesh.family_of_names(trellis), "trellis2")
        self.assertIsNone(mesh.family_of_names(trellis, checkpoint=True))
        self.assertEqual(mesh.family_of_names(trellis + ["img2shape.blocks.0.cross_attn.proj_linear.weight"]), "pixal3d")

    def test_pixal3d_for_several_views_is_told_by_its_name(self):
        """[MESH-010] Both files have the same tensors: one asks for a picture, the other for the sides of the object too."""
        pixal = ["model.img2shape.t_embedder.mlp.0.weight", "model.shape2txt.t_embedder.mlp.0.weight", "model.img2shape.blocks.0.cross_attn.proj_linear.weight"]
        for name, family in (("pixal3d_int8_convrot.safetensors", "pixal3d"), ("3d/pixal3d_multiview_int8_convrot.safetensors", "pixal3d_views"),
                             ("Pixal3D-Multi-View.safetensors", "pixal3d_views"), ("multiview/pixal3d.safetensors", "pixal3d")):
            self.assertEqual((mesh.family_of(name, pixal), mesh.family_of(name, pixal, checkpoint=True)), (family, None), name)
        self.assertEqual(mesh.family_of("trellis_multiview.safetensors", pixal[:2]), "trellis2")
        # The sides are for the model that takes them; those not given are not in the request.
        body = {"image": "a", "left": "b", "right": "", "back": None}
        self.assertEqual([mesh.clean(body, "pixal3d_views").get(side) for side in mesh.VIEWS], ["b", None, None])
        self.assertFalse(set(mesh.VIEWS) & set(mesh.clean(body, "pixal3d")))
        self.assertIn("Left side: b", mesh.describe(mesh.clean(body, "pixal3d_views")))
        self.assertIn("Camera angle: 31.5", mesh.describe(dict(mesh.clean(body, "pixal3d"), angle=31.5)))
        shown = mesh.options({"a": "pixal3d", "b": "pixal3d_views"}, True)["families"]
        self.assertEqual((shown["pixal3d"]["views"], shown["pixal3d_views"]["views"]), ([], ["left", "back", "right"]))


class SeenTest(unittest.TestCase):
    def test_the_sides_reach_the_node_by_their_names(self):
        """[MESH-013] Several views failed at once: the call of a node took no names. Those not given stay out, one picture goes with its angle."""
        from nyxdiffusion import comfy

        asked = []

        def node(name):
            def execute(*given, **named):
                asked.append((name, given, named))
                return ["with", "without", "more"]
            return mock.Mock(PREPARE_CLASS_CLONE=lambda _hidden: mock.Mock(execute=execute))

        extras = mock.MagicMock()
        for name in ("Trellis2Conditioning", "Pixal3DConditioning", "Pixal3DMultiViewConditioning"):
            setattr(extras.nodes_trellis2, name, node(name))
        host = object.__new__(comfy.ComfyHost)
        with mock.patch.dict(sys.modules, {"comfy_extras": extras, "comfy_extras.nodes_trellis2": extras.nodes_trellis2}), mock.patch.object(comfy, "_files", lambda _kind: []):
            for family, views in (("pixal3d_views", {"left": "L", "back": "B"}), ("pixal3d_views", {}), ("pixal3d", {}), ("trellis2", {})):
                self.assertEqual(host._seen_in_3d(family, {"encoder": "eye"}, "front", views), (["with", "without"], None))
        self.assertEqual(asked, [("Pixal3DMultiViewConditioning", ("eye", 20.0), {"front": "front", "left": "L", "back": "B"}), ("Pixal3DMultiViewConditioning", ("eye", 20.0), {"front": "front"}),
                                 ("Pixal3DConditioning", ("eye", "front", 49.13), {}), ("Trellis2Conditioning", ("eye", "front"), {})])


class RefineTest(unittest.TestCase):
    def test_a_direct3d_stage_is_told_by_both_its_tensors_and_is_no_family(self):
        stage = ["decoder.res_blocks.0.compact_proj.weight", "decoder.input_proj.weight", "blocks.0.attn.qkv.weight"]
        self.assertTrue(mesh.is_refiner(stage))
        self.assertTrue(mesh.is_refiner(["model.diffusion_model." + name for name in stage]))
        self.assertFalse(mesh.is_refiner(stage[:1] + stage[2:]))
        self.assertFalse(mesh.is_refiner(stage[1:]))
        self.assertIsNone(mesh.family_of_names(stage))

    def test_the_stages_are_found_by_their_number_and_reach_only_as_far_as_none_is_missing(self):
        names = ["direct3d_v3_1536_int8.safetensors", "direct3d_v3_1.1_512_int8_convrot.safetensors", "direct3d_v3_512_fp16.safetensors",
                 "direct3d_v3_1024_fp16.safetensors", "direct3d_v3_1_1_1024_bf16.safetensors"]
        # 1.1 first, whether written 1.1 or 1_1; a stage with no 1.1 takes the first version.
        self.assertEqual(mesh.refine_stages(names), {512: "direct3d_v3_1.1_512_int8_convrot.safetensors",
                                                     1024: "direct3d_v3_1_1_1024_bf16.safetensors",
                                                     1536: "direct3d_v3_1536_int8.safetensors"})
        # Without 1024 the cascade stops at 512; without 512 it cannot start.
        self.assertEqual(mesh.refine_stages([names[1], names[0]]), {512: names[1]})
        self.assertEqual(mesh.refine_stages([names[0], names[3]]), {})
        # A number inside another is not a stage: 15120 is neither 512 nor 1512.
        self.assertEqual(mesh.refine_stages(["d3d_15120.safetensors"]), {})
        self.assertEqual(mesh.refine_stages([]), {})

    def test_a_finer_shape_is_asked_only_to_a_stage_there_is(self):
        there = {512: "a", 1024: "b"}
        self.assertEqual(mesh.clean({"refine": 1024}, "hunyuan3d21", refines=there)["refine"], 1024)
        self.assertEqual(mesh.clean({"refine": 1536}, "hunyuan3d21", refines=there)["refine"], 0)
        self.assertEqual(mesh.clean({"refine": "512"}, "hunyuan3d21", refines=there)["refine"], 0)
        self.assertEqual(mesh.clean({"refine": True}, "hunyuan3d21", refines={1: "x"})["refine"], 0)
        self.assertEqual(mesh.clean({"refine": 512}, "trellis2")["refine"], 0)
        self.assertEqual(mesh.clean({}, "hunyuan3d21", refines=there)["refine"], 0)
        made = mesh.clean({"refine": 512}, "hunyuan3d21", refines=there)
        self.assertIn("Finer shape: 512", mesh.describe(made))
        self.assertNotIn("Finer shape", mesh.describe(dict(made, refine=0)))

    def test_options_say_the_stages(self):
        self.assertEqual(mesh.options({}, False, {1536: "c", 512: "a", 1024: "b"})["refines"], [512, 1024, 1536])
        self.assertEqual(mesh.options({}, False)["refines"], [])


class RequestTest(unittest.TestCase):
    def test_a_request_is_brought_into_range(self):
        made = mesh.clean({"image": "a", "model": "m", "steps": 0, "count": 900, "detail": 300, "faces": -5, "cut": False}, "hunyuan3d21", seed=4)
        self.assertEqual((made["steps"], made["count"], made["detail"], made["faces"], made["cut"], made["seed"]),
                         (1, mesh.MAX_COUNT, 256, 0, False, 4))
        made = mesh.clean({"detail": 512, "faces": 10 ** 9}, "hunyuan3d21")
        self.assertEqual((made["detail"], made["faces"], made["cut"], made["steps"]), (512, mesh.MOST_FACES, True, 30))
        self.assertIn("Faces: all", mesh.describe(dict(made, faces=0)))
        self.assertNotIn("texture", made)
        # TRELLIS.2 reads the shape at its own resolutions and paints it unless told not to.
        trellis = mesh.clean({"detail": 512}, "trellis2")
        self.assertEqual((trellis["detail"], trellis["texture"]), (1024, True))
        self.assertEqual(mesh.clean({"detail": 2048, "texture": False}, "trellis2")["texture"], False)

    def test_the_figure_is_centred_on_white_with_a_margin(self):
        picture = Image.new("RGB", (400, 200), (10, 120, 10))
        mask = Image.new("L", (400, 200), 0)
        ImageDraw.Draw(mask).rectangle([300, 50, 349, 149], fill=255)
        seen = mesh.prepare(picture, mask, side=200)
        self.assertEqual(seen.size, (200, 200))
        self.assertEqual(seen.getpixel((5, 5)), (255, 255, 255))
        self.assertEqual(seen.getpixel((100, 100)), (10, 120, 10))
        box = seen.point(lambda value: 255 if value < 200 else 0).convert("L").getbbox()
        # The figure, 50 by 100, takes 70% of the height, in the middle.
        self.assertEqual((box[1], box[3]), (30, 170))
        self.assertAlmostEqual((box[0] + box[2]) / 2.0, 100, delta=1)
        # Without a mask, the whole picture fills the square.
        whole = mesh.prepare(picture, None, side=200)
        self.assertEqual(whole.getpixel((100, 100)), (10, 120, 10))
        self.assertEqual(whole.getpixel((100, 10)), (255, 255, 255))
        # TRELLIS.2 wants the figure on black, as large as the square.
        dark = mesh.prepare(picture, mask, side=200, family="trellis2")
        self.assertEqual(dark.getpixel((5, 5)), (0, 0, 0))
        box = dark.point(lambda value: 255 if value > 60 else 0).convert("L").getbbox()
        self.assertEqual((box[1], box[3]), (0, 200))

    def test_a_glb_is_written(self):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        path = os.path.join(root, "a.glb")
        mesh.write_glb([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], path)
        magic, version, length, document = read_glb(path)
        self.assertEqual((magic, version, length), (0x46546C67, 2, os.path.getsize(path)))
        self.assertEqual(document["accessors"][0]["count"], 3)
        self.assertEqual(document["accessors"][0]["max"], [1.0, 1.0, 0.0])


class LibraryTest(unittest.TestCase):
    def test_a_mesh_is_kept_apart_and_goes_with_its_sheet(self):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        library = Library(os.path.join(root, "lib"))
        made = os.path.join(root, "made.glb")
        with open(made, "wb") as handle:
            handle.write(b"glTF")
        record = library.add_mesh(made, Image.new("RGB", (8, 8)), {"seed": 1}, "shapes", {"vertices": 8, "faces": 12})
        self.assertEqual(record["mesh"], {"vertices": 8, "faces": 12})
        path = library.mesh_path(record["id"])
        self.assertTrue(path.endswith(".glb") and os.path.isfile(path))
        self.assertEqual([sheet["id"] for sheet in library.sheets(medium="mesh")], ["shapes"])
        self.assertEqual(library.sheets(), [])
        self.assertIsNone(library.sound_path(record["id"]))


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def wait(self, works, job_id):
        for _ in range(200):
            job = works.queue.get(job_id)
            if job is not None and job.state in ("done", "failed", "cancelled"):
                return job
            time.sleep(0.02)
        self.fail("the job did not end")

    def test_a_picture_is_made_into_meshes(self):
        works = Works(FakeHost(), os.path.join(self.root, "data"))
        shown = works.answer_options()[1]["mesh"]
        self.assertEqual([one["family"] for one in shown["models"]], ["hunyuan3d21", "pixal3d_views"])
        self.assertEqual((shown["families"]["hunyuan3d21"]["details"], shown["families"]["hunyuan3d21"]["texture"]), ([192, 256, 384, 512], False))
        picture = works.library.add(Image.new("RGB", (64, 64), (200, 30, 30)), {"prompt": "a red teapot"}, "pictures")
        self.assertEqual(works.answer_mesh({"model": "nothing", "image": picture["id"]})[0], 400)
        self.assertEqual(works.answer_mesh({"model": "fake-3d.safetensors", "image": "nothing"})[0], 400)
        self.assertEqual(shown["refines"], [512, 1024])
        status, answer = works.answer_mesh({"model": "fake-3d.safetensors", "image": picture["id"], "count": 2, "seed": 5, "cut": False,
                                            "refine": 1024})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        sheets = works.answer_meshes()[1]["sheets"]
        self.assertEqual([sheet["id"] for sheet in sheets], [answer["sheet"]])
        shapes = sheets[0]["pictures"]
        self.assertEqual([shape["params"]["seed"] for shape in shapes], [5, 6])
        # Made finer to the stage asked, looking at the picture itself (64 by 64), no mask as none was cut.
        self.assertEqual((shapes[0]["params"]["refine"], works.host.refined), (1024, (1024, ((64, 64), False))))
        self.assertEqual(shapes[0]["params"]["image"], picture["id"])
        self.assertEqual(shapes[0]["mesh"]["faces"], 12)
        found = works.mesh_file(shapes[0]["id"])
        self.assertEqual(found[1], "model/gltf-binary")
        self.assertEqual(read_glb(found[0])[0], 0x46546C67)
        self.assertIsNone(works.mesh_file(picture["id"]))
        # Not on Pick, not in the tray, not in the Library's search.
        self.assertEqual([sheet["id"] for sheet in works.library.sheets()], ["pictures"])
        self.assertEqual(works.answer_library_search({})[1]["total"], 1)

    def test_a_model_of_a_picture_that_was_fixed(self):
        """[MESH-003] The page sends the version on show: a finished one is taken, and the very one sent is used."""
        works = Works(FakeHost(), os.path.join(self.root, "data"))
        draft = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a vase"}, "pictures")
        final = works.library.add(Image.new("RGB", (96, 96)), {"prompt": "a vase"}, "pictures", parent=draft["id"], kind="final")
        for picture in (final, draft):
            status, answer = works.answer_mesh({"model": "fake-3d.safetensors", "image": picture["id"], "cut": False})
            self.assertEqual(status, 200, answer)
            job = self.wait(works, answer["job"]["id"])
            self.assertEqual(job.state, "done", job.error)
            self.assertEqual(works.library.get(job.pictures[0])["params"]["image"], picture["id"])

    def test_the_other_sides_of_the_object_reach_the_model(self):
        """[MESH-011] Each side is made ready as the front is; one gone from the library is named, not left out."""
        works = Works(FakeHost(), os.path.join(self.root, "data"))
        front, left = [works.library.add(Image.new("RGB", size), {"prompt": "a jester"}, "pictures")["id"] for size in ((64, 64), (40, 90))]
        body = {"model": "fake-pixal3d-multiview.safetensors", "image": front, "left": left, "cut": False}
        status, answer = works.answer_mesh(body)
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        self.assertEqual(works.host.mesh_views, {"left": (1024, 1024)})
        params = works.library.get(job.pictures[0])["params"]
        self.assertEqual((params["image"], params["left"], "back" in params), (front, left, False))
        status, answer = works.answer_mesh(dict(body, back="gone"))
        self.assertEqual((status, "another side" in answer["error"]), (400, True))
        # A model of one picture is not given them.
        status, answer = works.answer_mesh(dict(body, model="fake-3d.safetensors", back="gone"))
        self.assertEqual(status, 200)
        self.wait(works, answer["job"]["id"])
        self.assertEqual(works.host.mesh_views, {})

    def test_a_host_without_3d_models_says_so(self):
        host = FakeHost()
        host.shapes = False
        works = Works(host, os.path.join(self.root, "data"))
        self.assertEqual(works.answer_options()[1]["mesh"]["models"], [])
        self.assertEqual(works.answer_mesh({"model": "x", "image": "y"})[0], 400)


if __name__ == "__main__":
    unittest.main()
