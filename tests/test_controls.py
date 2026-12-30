"""ControlNet units in a request (nyxdiffusion/controls.py and the core's routes for them)."""
import io
import os
import shutil
import sys
import tempfile
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import controls  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works, switch_conflict  # noqa: E402

OFFERED = {"depth": {"preprocessors": ["depth_anything"], "models": ["depth-xl", "union-promax"], "modes": ["balanced", "prompt"]},
           "inpaint": {"preprocessors": [], "models": ["union-promax"], "modes": ["balanced"]}}


def wait_for(done, seconds=10.0):
    import time
    end = time.time() + seconds
    while time.time() < end:
        if done():
            return True
        time.sleep(0.02)
    return False


class CleanTest(unittest.TestCase):
    def test_only_what_the_host_has_is_kept_and_numbers_stay_in_their_limits(self):
        exists = lambda card: card == "card1"
        given = [{"ref": "card1", "type": "depth", "preprocessor": "depth_anything", "model": "depth-xl", "weight": 3,
                  "start": 0.5, "end": 0.2, "mode": "picture", "resolution": 99999},
                 {"ref": "card1", "type": "depth", "preprocessor": "none", "model": "union-promax", "mode": "prompt"},
                 {"ref": "card1", "type": "depth", "preprocessor": "midas", "model": "depth-xl"},      # not the host's
                 {"ref": "card1", "type": "depth", "model": "canny-xl"},                                # no such model
                 {"ref": "gone", "type": "depth", "model": "depth-xl"},                                 # no such card
                 {"ref": "card1", "type": "normal", "model": "depth-xl"},                               # type not offered
                 {"ref": "card1", "type": "teleport", "model": "depth-xl"}, "junk"]
        made = controls.clean(given, OFFERED, exists)
        self.assertEqual(len(made), 2)
        self.assertEqual(made[0], {"ref": "card1", "type": "depth", "preprocessor": "depth_anything", "model": "depth-xl",
                                   "weight": 2.0, "start": 0.0, "end": 1.0, "mode": "balanced", "resolution": 2048})
        self.assertEqual((made[1]["preprocessor"], made[1]["mode"], made[1]["weight"]), ("none", "prompt", 1.0))
        many = [{"ref": "card1", "type": "depth", "model": "depth-xl"}] * 9
        self.assertEqual(len(controls.clean(many, OFFERED, exists)), controls.MAX_IN_REQUEST)
        self.assertEqual(controls.clean("nope", OFFERED, exists), [])

    def test_models_of_a_type_by_their_names_and_union_models_for_all(self):
        names = ["None", "OpenPoseXL2.safetensors", "control-lora-canny-rank256.safetensors",
                 "diffusion_pytorch_model_promax.safetensors", "controlnet-union-sdxl.safetensors", "depth_xl.safetensors"]
        self.assertEqual(controls.models_for("pose", names), ["OpenPoseXL2.safetensors", "diffusion_pytorch_model_promax.safetensors",
                                                              "controlnet-union-sdxl.safetensors"])
        self.assertEqual(controls.models_for("inpaint", names), ["diffusion_pytorch_model_promax.safetensors"])   # repaint is ProMax's
        self.assertEqual(controls.models_for("recolor", names), [])                                                # no union kind
        self.assertIn("depth_xl.safetensors", controls.models_for("depth", names))
        # QR ControlNets by their names; never a union model (none has the kind), never another type's.
        qr = names + ["control_v1p_sd15_qrcode_monster_v2.safetensors", "illusion_diffusion_xl.safetensors", "QR_Code-pattern.safetensors",
                      "control_v11p_sd15_openpose_fp16.safetensors"]
        self.assertEqual(controls.models_for("qr", qr), ["control_v1p_sd15_qrcode_monster_v2.safetensors", "illusion_diffusion_xl.safetensors",
                                                         "QR_Code-pattern.safetensors"])
        self.assertNotIn("control_v1p_sd15_qrcode_monster_v2.safetensors", controls.models_for("pose", qr))
        self.assertIn("qr", controls.TYPES)
        self.assertIsNone(controls.UNION_OF["qr"])

    def test_one_kind_for_the_union_models_of_a_pass_where_only_one_can_be_told(self):
        unit = lambda kind, model: {"type": kind, "model": model}
        self.assertEqual(controls.union_kind([unit("depth", "union-promax"), unit("pose", "OpenPoseXL2")]), "depth")
        self.assertIsNone(controls.union_kind([unit("depth", "union-promax"), unit("pose", "union-promax")]))
        self.assertIsNone(controls.union_kind([unit("pose", "OpenPoseXL2")]))
        self.assertEqual(set(controls.UNION_OF), set(controls.TYPES))
        self.assertEqual(set(controls.MODEL_WORDS), set(controls.TYPES))


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.works = Works(FakeHost(), self.folder)
        buffer = io.BytesIO()
        Image.new("RGB", (64, 48), (200, 40, 40)).save(buffer, "PNG")
        self.card = self.works.answer_reference_add(buffer.getvalue(), "red.png")[1]["card"]["id"]

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_the_options_say_what_each_type_has_and_a_sheet_brings_the_cards_to_the_host(self):
        options = self.works.answer_options()[1]["controls"]
        self.assertEqual(sorted(options["types"]), ["depth", "pose"])
        self.assertEqual(options["max"], controls.MAX_IN_REQUEST)
        unit = {"ref": self.card, "type": "depth", "preprocessor": "fake_depth", "model": "fake-depth", "weight": 0.7}
        status, body = self.works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 3, "width": 256, "height": 320,
                                                            "controls": [unit]}})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        job = self.works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual(job["state"], "done", job["error"])
        record = self.works.library.get(job["pictures"][0])
        self.assertEqual(record["params"]["controls"][0]["weight"], 0.7)
        self.assertNotIn("_controls", record["params"])
        # The host was given the card's picture: the fake host writes its size on the sheet.
        self.assertNotEqual(self.works.library.open(job["pictures"][0]).getpixel((9, 10)), (0, 0, 0))

    def test_a_preview_of_what_the_model_is_shown(self):
        made = self.works.answer_control_preview({"ref": self.card, "type": "depth", "preprocessor": "fake_depth", "resolution": "512"})
        self.assertEqual(made[0], "preview.png")
        picture = Image.open(io.BytesIO(made[1]))
        self.assertEqual(picture.size, (64, 48))
        red, green, blue = picture.getpixel((5, 5))
        self.assertTrue(red == green == blue)                                   # the fake one's gray
        self.assertIsNone(self.works.answer_control_preview({"ref": self.card, "type": "depth", "preprocessor": "midas"}))
        self.assertIsNone(self.works.answer_control_preview({"ref": "gone", "type": "depth", "preprocessor": "fake_depth"}))

    def test_settings_and_a_mask_of_a_unit(self):
        self.assertEqual(controls.clean_settings({"near": 999, "far": 3, "x": "7"}, [{"name": "near", "min": 0, "max": 255, "integer": True},
                                                                                    {"name": "far", "min": 0.5, "max": 1.0}]),
                         {"near": 255, "far": 1.0})
        buffer = io.BytesIO()
        Image.new("L", (64, 48), 255).save(buffer, "PNG")
        mask = self.works.answer_reference_add(buffer.getvalue(), "mask.png")[1]["card"]["id"]
        unit = {"ref": self.card, "type": "depth", "preprocessor": "fake_depth", "model": "fake-depth",
                "settings": {"near": 50, "other": 1}, "mask": mask}
        made = controls.clean([unit, dict(unit, mask="gone")], self.works._control_types(), lambda card: card in (self.card, mask))
        self.assertEqual((made[0]["settings"], made[0]["mask"]), ({"near": 50}, mask))
        self.assertNotIn("mask", made[1])
        # The mask card goes to the host as a picture of its own.
        opened = self.works._with_references({"controls": made})["_controls"][0]
        self.assertEqual(opened["mask_image"].size, (64, 48))
        # A preview takes the settings: the fake preprocessor is darker at 50.
        bright = Image.open(io.BytesIO(self.works.answer_control_preview({"ref": self.card, "type": "depth", "preprocessor": "fake_depth"})[1]))
        dark = Image.open(io.BytesIO(self.works.answer_control_preview({"ref": self.card, "type": "depth", "preprocessor": "fake_depth",
                                                                         "settings": '{"near": 50}'})[1]))
        self.assertLess(dark.getpixel((5, 5))[0], bright.getpixel((5, 5))[0])

    def test_a_mask_weights_only_its_own_control_on_comfyui(self):
        try:
            import torch
        except ImportError:
            self.skipTest("needs torch")
        from nyxdiffusion.controls import masked_control

        class Net(object):
            def control_merge(self, control, control_prev, output_dtype):
                merged = dict((key, list(values)) for key, values in control.items())
                if control_prev is not None:
                    merged["input"] = merged["input"] + control_prev["input"]
                return merged

            def copy(self):
                return Net()

        mask = Image.new("L", (8, 4), 0)
        mask.paste(255, (4, 0, 8, 4))                                       # the right half
        net = masked_control(Net(), mask, 8, 4)
        own = {"input": [torch.ones(1, 2, 4, 8)], "middle": [None], "output": []}
        made = net.control_merge(own, {"input": [torch.ones(1, 2, 2, 4)]}, None)
        self.assertEqual(float(made["input"][0][0, 0, 0, 0]), 0.0)
        self.assertEqual(float(made["input"][0][0, 0, 0, 7]), 1.0)
        self.assertEqual(float(made["input"][1].min()), 1.0)                # the one before it: as it was
        again = net.copy().control_merge({"input": [torch.ones(1, 1, 2, 4)], "middle": [], "output": []}, None, None)
        self.assertEqual(float(again["input"][0][0, 0, 0, 0]), 0.0)         # its copies are masked too

    def test_units_do_not_go_with_a_second_checkpoint(self):
        self.assertIn("ControlNet", switch_conflict({"switch": {"model": "fake-b", "at": 0.5}, "controls": [{"type": "depth"}]}))


class BaseTest(unittest.TestCase):
    """[CN-010] The base a ControlNet file is made for, read from its header, and said before a pass."""

    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)

    def file(self, name, tensors):
        import json
        import struct
        header = json.dumps(dict((key, {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}) for key, shape in tensors.items())).encode("utf-8")
        path = os.path.join(self.folder, name)
        with open(path, "wb") as out:
            out.write(struct.pack("<Q", len(header)) + header)
        return path

    def test_each_base_by_the_width_of_its_words(self):
        from nyxdiffusion.model_index import control_base
        block = "input_blocks.4.1.transformer_blocks.0.attn2.to_k."
        for name, tensors, base in (("one", {"control_model." + block + "weight": [320, 768]}, "SD 1.5"), ("two", {block + "weight": [320, 1024]}, "SD 2"),
                                    ("xl", {"down_blocks.1.attentions.0.transformer_blocks.0.attn2.to_k.weight": [640, 2048]}, "SDXL"),
                                    ("control-lora", {block + "up": [640, 256], block + "down": [256, 2048]}, "SDXL"),
                                    ("flux", {"double_blocks.0.img_attn.qkv.weight": [9216, 3072]}, ""), ("odd", {block + "weight": [320, 999]}, "")):
            self.assertEqual(control_base(self.file(name + ".safetensors", tensors)), base, name)
        self.assertEqual(control_base(os.path.join(self.folder, "none.safetensors")), "")
        self.assertEqual(control_base(self.file("old.pth", {block + "weight": [320, 768]})), "")

    def test_another_base_is_refused_in_words_before_the_model_is_read(self):
        import torch
        from nyxdiffusion import comfy
        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._checkpoint = "xl.safetensors"
        host.family = lambda name: ""
        host.control_bases = lambda: {"sub/pose15.safetensors": "SD 1.5"}
        words = [[torch.zeros(1, 77, 2048), {}]]
        unit = {"model": "sub/pose15.safetensors", "mode": "balanced"}
        with unittest.mock.patch.dict(sys.modules, {"nodes": unittest.mock.MagicMock()}):
            with self.assertRaisesRegex(RuntimeError, r"pose15\.safetensors is made for SD 1\.5, and the checkpoint is SDXL"):
                host._controlled(None, words, words, None, [unit], 64, 64)
            self.assertEqual(host._controlled(None, words, words, None, [], 64, 64), (None, words, words))

    def test_the_options_carry_them(self):
        works = Works(FakeHost(), self.folder)
        self.addCleanup(works.close) if hasattr(works, "close") else None
        self.assertEqual(works.answer_options()[1]["controls"]["bases"], {"fake-union": "SDXL"})


class PoseFinderTest(unittest.TestCase):
    """[CN-005] The preprocessors of a pose with a figure their finder of people does not know."""

    def made(self, answers):
        import numpy  # noqa: F401
        import torch
        from PIL import Image
        from nyxdiffusion import comfy
        asked = []

        class Node(object):
            FUNCTION = "estimate"

            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"image": ("IMAGE",)}, "optional": {"detect_body": (["enable", "disable"], {"default": "enable"}),
                                                                        "bbox_detector": (["yolox_l.onnx", "None"], {"default": "yolox_l.onnx"})}}

            def estimate(self, image, detect_body, bbox_detector):
                asked.append(bbox_detector)
                return {"ui": {}, "result": (torch.zeros_like(image) + len(asked) / 10.0, answers[bbox_detector])}

        mappings, comfy._node_mappings = comfy._node_mappings, lambda: {"DWPreprocessor": Node}
        try:
            return asked, comfy.ComfyHost._preprocessed("DWPreprocessor", Image.new("RGB", (16, 24)), 0)
        finally:
            comfy._node_mappings = mappings

    def person(self, sure, hand=0.0):
        return {"pose_keypoints_2d": [1.0, 1.0, sure] * 18, "hand_left_keypoints_2d": [1.0, 1.0, hand] * 21}

    def test_the_whole_picture_is_the_figure_when_nobody_was_found(self):
        found, nobody = [{"people": [self.person(0.9)]}], [{"people": []}]
        asked, _picture = self.made({"yolox_l.onnx": found, "None": nobody})
        self.assertEqual(asked, ["yolox_l.onnx"])
        asked, picture = self.made({"yolox_l.onnx": nobody, "None": found})
        self.assertEqual((asked, picture.getpixel((0, 0))[0]), (["yolox_l.onnx", "None"], 51))

    def test_nobody_at_all_is_said_and_a_hand_alone_is_enough(self):
        nobody = [{"people": []}]
        with self.assertRaises(RuntimeError) as told:
            self.made({"yolox_l.onnx": nobody, "None": [{"people": [self.person(0.1)]}]})
        self.assertIn("No person was detected", str(told.exception))
        asked, _picture = self.made({"yolox_l.onnx": nobody, "None": [{"people": [self.person(0.0, hand=0.8)]}]})
        self.assertEqual(len(asked), 2)


if __name__ == "__main__":
    unittest.main()
