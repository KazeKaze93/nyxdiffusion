"""Turbo (TensorRT) without TensorRT: what may use it, its keys, the wrapper's choice and the job
that builds an engine after a sheet. Plain Python, no host program needed.

    python -m unittest discover tests
"""
import json
import os
import shutil
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import lora_names, turbo  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402
from waiting import wait_for  # noqa: E402

SHEET = {"prompt": "a cat", "count": 2, "seed": 40, "width": 256, "height": 320}


class Fast(FakeHost):
    """The fake host with turbo: an engine is "built" by remembering its request."""

    def __init__(self):
        FakeHost.__init__(self)
        self.built = []
        self.asked = []

    def can_turbo(self):
        return True

    def turbo_state(self):
        return {"can": True, "installed": True, "download": "1 GB", "disk": "2 GB", "engines": []}

    def turbo_for(self, request):
        return {"state": "ready" if self.built else "build", "why": ""}

    def build_turbo(self, request, stopped):
        self.built.append(request)

    def want_turbo(self, on):
        self.wanted = on

    def generate(self, request, count, on_image, stopped):
        self.asked.append(request.get("turbo"))
        return FakeHost.generate(self, request, count, on_image, stopped)


class WhatMayUseItTest(unittest.TestCase):
    def test_a_plain_request_may(self):
        self.assertIsNone(turbo.why_not({"prompt": "a cat", "sampling": {"latecfg": {}, "discardsigma": {}, "skipcfg": {}}}))
        self.assertIsNone(turbo.why_not({"prompt": "a cat", "width": 896, "height": 1152}))

    def test_a_size_out_of_steps_of_32_may_not(self):
        self.assertTrue(turbo.why_not({"prompt": "a cat", "width": 900, "height": 1152}))

    def test_what_changes_the_unet_inside_may_not(self):
        for request in ({"regions": [{}]}, {"_controls": [{}]}, {"_references": [{}]}, {"mix": {"model": "b"}},
                        {"switch": {"model": "b"}}, {"sampling": {"freeu": {}}}, {"sampling": {"deepcache": {}}},
                        {"sampling": {"pag": {}}}, {"sampling": {"hypertile": {}}}, {"sampling": {"deepshrink": {}}}):
            self.assertTrue(turbo.why_not(request), request)

    def test_packages_for_the_torch_of_the_lock(self):
        self.assertEqual(turbo.packages("2.14.1+cu130", "13.0")["packages"].keys() & {"torch_tensorrt==2.14.0+cu130"}, {"torch_tensorrt==2.14.0+cu130"})
        self.assertIsNone(turbo.packages("2.13.0+cu128", "12.8"))


class WhatIsSaidOfItTest(unittest.TestCase):
    """What the page is told of a request (ComfyHost.turbo_for), installed or not."""

    def host(self, installed, family=None, header=None):
        from unittest import mock

        from nyxdiffusion import comfy

        host = comfy.ComfyHost.__new__(comfy.ComfyHost)
        host._turbo = mock.Mock()
        host._turbo.installed.return_value = installed
        for name in ("ready", "building", "failed"):
            getattr(host._turbo, name).return_value = False
        folders = mock.Mock()
        folders.get_full_path.return_value = "model.safetensors"
        for patch in (mock.patch.dict(sys.modules, {"folder_paths": folders}), mock.patch.object(host, "family", lambda name: family),
                      mock.patch.object(host, "_checkpoint_for", lambda name: "model.safetensors"),
                      mock.patch.object(comfy, "tensors_of", lambda path: header or {}), mock.patch.object(comfy, "is_sd15", lambda tensors: "sd15" in tensors)):
            patch.start()
            self.addCleanup(patch.stop)
        return host

    def test_a_model_it_does_not_work_with_is_said_before_it_is_installed(self):
        """[MODEL-258] the page offers no download for a model TensorRT does not work with."""
        request = {"prompt": "a cat", "width": 1024, "height": 1024}
        self.assertEqual(self.host(False).turbo_for(request)["state"], "install")
        self.assertEqual(self.host(True).turbo_for(request)["state"], "build")
        for installed in (False, True):
            for host in (self.host(installed, family="flux1"), self.host(installed, header={"sd15": {}})):
                said = host.turbo_for(request)
                self.assertEqual(said["state"], "off")
                self.assertIn("only with SDXL", said["why"])
        self.assertEqual(self.host(False).turbo_for(dict(request, regions=[{}]))["state"], "off")

    def test_nothing_is_built_where_it_is_not_installed(self):
        with self.assertRaisesRegex(RuntimeError, "not installed"):
            self.host(False).build_turbo({"prompt": "a cat", "width": 1024, "height": 1024}, lambda: False)


class KeyTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-test-")
        self.file = os.path.join(self.folder, "model.safetensors")
        with open(self.file, "wb") as file:
            file.write(b"0" * 10)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_the_copy_an_engine_is_built_from_leaves_the_card_with_the_build(self):
        """[GEN-254] The copy of the UNet stayed on the card for several pictures after the engine was built, 4.9 GB beside it."""
        import gc
        import types
        import weakref

        import torch

        class Upsample(torch.nn.Module):
            use_conv = False

        class UNet(torch.nn.Module):
            def __init__(self):
                super().__init__()
                self.up = Upsample()

        for broken in (False, True):
            with self.subTest(broken=broken):
                copy, left = [], []

                def baked(*_):
                    made = UNet()
                    copy.append(weakref.ref(made))
                    return made

                def convert(*_, **__):
                    if broken:
                        raise RuntimeError("no room")
                    return b"engine"

                def exported(core, *_, **__):
                    program = types.SimpleNamespace(core=core)
                    program.graph = types.SimpleNamespace(owner=program)  # a graph and its module know each other
                    return program

                mm = types.ModuleType("comfy.model_management")
                mm.get_torch_device = lambda: torch.device("cpu")
                mm.unload_all_models = lambda: None
                mm.soft_empty_cache = lambda: left.append(copy[0]() is not None if copy else None)
                comfy = types.ModuleType("comfy")
                comfy.model_management = mm
                trt = types.ModuleType("torch_tensorrt")
                trt.Input = lambda **_: None
                trt.dynamo = types.SimpleNamespace(convert_exported_program_to_serialized_trt_engine=convert)
                patcher = types.SimpleNamespace(model=types.SimpleNamespace(diffusion_model=None, get_dtype=lambda: torch.float32))
                folder = tempfile.mkdtemp()
                self.addCleanup(shutil.rmtree, folder, True)
                gc.disable()
                self.addCleanup(gc.enable)
                with mock.patch.dict(sys.modules, {"comfy": comfy, "comfy.model_management": mm, "torch_tensorrt": trt}), \
                        mock.patch.object(turbo, "sdxl_extra", lambda _: 8), mock.patch.object(turbo, "baked_unet", baked), \
                        mock.patch.object(torch.export, "export", exported):
                    made = turbo.Turbo(folder)
                    if broken:
                        with self.assertRaises(RuntimeError):
                            made.build(patcher, "a", 832, 1216, {})
                    else:
                        made.build(patcher, "a", 832, 1216, {})
                        self.assertTrue(made.ready("a"))
                        self.assertEqual(left[-1], False, "gone before the card's memory is given back")
                    self.assertFalse(made.building("a"))
                gc.enable()

    def test_the_same_set_has_the_same_key_whatever_the_order_of_its_loras(self):
        one = turbo.key(self.file, [("Ink", 0.8), ("Rain", 1.0)], 896, 1152)
        self.assertEqual(one, turbo.key(self.file, [("rain", 1), ("ink", 0.8)], 896, 1152))

    def test_a_lora_on_some_blocks_is_another_set(self):
        """[MODEL-249] The engine of a whole LoRA is not taken for one on some blocks; all of its blocks is the LoRA as it was."""
        plain = turbo.key(self.file, [("ink", 0.8)], 896, 1152)
        of = lambda blocks: turbo.key(self.file, [("ink", lora_names.Weight(0.8, blocks=blocks))], 896, 1152)
        self.assertEqual([of(None), of("all")], [plain, plain])
        self.assertNotEqual(of("OUTALL"), plain)
        self.assertEqual(of("OUTALL"), of(" outall "))
        self.assertNotEqual(of("OUTALL"), of("INALL"))
        self.assertNotEqual(of("no such"), plain)

    def test_a_lora_weight_a_size_or_a_changed_file_is_another_set(self):
        one = turbo.key(self.file, [("ink", 0.8)], 896, 1152)
        self.assertNotEqual(one, turbo.key(self.file, [("ink", 0.7)], 896, 1152))
        self.assertNotEqual(one, turbo.key(self.file, [("ink", 0.8)], 1152, 896))
        self.assertNotEqual(one, turbo.key(self.file, [], 896, 1152))
        with open(self.file, "wb") as file:
            file.write(b"0" * 11)
        self.assertNotEqual(one, turbo.key(self.file, [("ink", 0.8)], 896, 1152))

    def test_a_lora_whose_file_was_replaced_is_another_set(self):
        """[MODEL-264] A LoRA trained anew under its old name: the engine had the old one in it and went on drawing with it."""
        from nyxdiffusion import comfy

        lora = os.path.join(self.folder, "Ink.safetensors")
        with open(lora, "wb") as file:
            file.write(b"0" * 10)
        paths = types.SimpleNamespace(get_full_path=lambda kind, name: lora if kind == "loras" else self.file, get_filename_list=lambda kind: ["Ink.safetensors"])
        host = comfy.ComfyHost()
        host.can_turbo, host._checkpoint_for, host.family = (lambda: True), (lambda name=None: "a.safetensors"), (lambda name: "")
        asked = {"prompt": "a pier <lora:ink:0.8>", "width": 896, "height": 1152, "steps": 20}
        with mock.patch.dict(sys.modules, {"folder_paths": paths}):
            one, without = host._turbo_key(asked)[0], host._turbo_key(dict(asked, prompt="a pier"))[0]
            self.assertEqual(host._turbo_key(asked)[0], one)
            with open(lora, "wb") as file:
                file.write(b"1" * 11)
            self.assertNotEqual(host._turbo_key(asked)[0], one)
            os.utime(lora, (1, 1))
            dated = host._turbo_key(asked)[0]
            os.utime(lora, (9, 9))
            self.assertNotEqual(host._turbo_key(asked)[0], dated)  # of the same size
            self.assertEqual(host._turbo_key(dict(asked, prompt="a pier"))[0], without)
        self.assertEqual(without, turbo.key(self.file, [], 896, 1152))  # an engine without a LoRA is found as before

    def test_two_lora_files_of_one_name_are_two_sets(self):
        """[MODEL-278] Of one size and written in one second, in two folders: one was drawn with the other's engine."""
        of = lambda path: turbo.key(self.file, [("ink", 0.8, path)], 896, 1152)
        paths = [os.path.join(self.folder, folder, "Ink.safetensors") for folder in ("a", "b")]
        for path in paths:
            os.mkdir(os.path.dirname(path))
            with open(path, "wb") as file:
                file.write(b"0" * 10)
            os.utime(path, ns=(5 * 10 ** 9, 5 * 10 ** 9))
        one, other = map(of, paths)
        self.assertNotEqual(one, other)
        os.utime(paths[0], ns=(5 * 10 ** 9 + 1000, 5 * 10 ** 9 + 1000))
        self.assertNotEqual(of(paths[0]), one)  # trained anew within the same second

    def test_an_engine_that_cannot_be_used_is_built_anew(self):
        """[MODEL-279] An empty file counted as built, and one that would not load ended every picture with an error."""
        from nyxdiffusion import comfy

        made = turbo.Turbo(os.path.join(self.folder, "turbo"))
        os.makedirs(made.engines())
        open(made._file("a"), "wb").close()
        self.assertFalse(made.ready("a"))
        self.assertEqual(made.kept(), [])
        with open(made._file("a"), "wb") as file:
            file.write(b"half of it")
        self.assertTrue(made.ready("a"))

        trt = types.ModuleType("tensorrt")
        trt.Logger = mock.Mock()
        trt.Runtime = lambda _: types.SimpleNamespace(deserialize_cuda_engine=lambda data: None)  # as it does with a broken one
        runtime = types.ModuleType("torch_tensorrt.dynamo.runtime")
        runtime.TorchTensorRTModule = mock.Mock()
        management = types.ModuleType("comfy.model_management")
        management.soft_empty_cache = lambda: None
        core = types.ModuleType("comfy")
        core.model_management = management
        host = comfy.ComfyHost()
        host._turbo, made.installed = made, lambda: True
        host._turbo_key = lambda request: ("a", None)
        model = object()
        with mock.patch.dict(sys.modules, {"tensorrt": trt, "torch_tensorrt": types.ModuleType("torch_tensorrt"), "torch_tensorrt.dynamo": types.ModuleType("dynamo"),
                                           "torch_tensorrt.dynamo.runtime": runtime, "comfy": core, "comfy.model_management": management}):
            self.assertIs(host._turbo_on(model, {"turbo": True}, 896, 1152), model)  # the picture is made without it
            state = host.turbo_for({})
            self.assertEqual(state["state"], "build")
            self.assertIn("a.trt", state["why"])
            # Built anew and no better: that is said, and it is not built after every picture.
            made._built("a")
            self.assertEqual(host.turbo_for({})["state"], "ready")
            self.assertIs(host._turbo_on(model, {"turbo": True}, 896, 1152), model)
            self.assertEqual(host.turbo_for({})["state"], "failed")
            self.assertIn("a.trt", host.turbo_for({})["why"])

    def test_a_tool_finds_the_built_engine_of_its_checkpoint_and_loras_that_takes_its_square(self):
        made = turbo.Turbo(os.path.join(self.folder, "turbo"))
        os.makedirs(made.engines())
        for width, height, loras in ((896, 1152, [("ink", 0.8)]), (640, 640, [])):
            name = turbo.key(self.file, loras, width, height)
            with open(os.path.join(made.engines(), name + ".trt"), "wb") as file:
                file.write(b"engine")
            with open(os.path.join(made.engines(), name + ".json"), "w") as file:
                json.dump({"width": width, "height": height}, file)
        found = made.covering(self.file, [("ink", 0.8)], (128, 128))
        self.assertEqual(found, {"key": turbo.key(self.file, [("ink", 0.8)], 896, 1152), "width": 896, "height": 1152})
        self.assertIsNone(made.covering(self.file, [("ink", 0.7)], (128, 128)))  # other LoRAs
        self.assertIsNone(made.covering(self.file, [("ink", 0.8)], (64, 64)))  # a square too small for it
        self.assertIsNone(made.covering(self.file, [("ink", 0.8)], (126, 126)))  # not in steps of 4
        self.assertEqual(made.covering(self.file, [], (128, 128))["width"], 640)  # 80 to 160: no LoRAs


class Shape(object):
    dtype = None

    def __init__(self, *shape):
        self.shape = tuple(shape)

    def to(self, _dtype):
        return self

    def float(self):
        return self


class WrapperTest(unittest.TestCase):
    """The wrapper runs the engine where it fits and the model itself everywhere else."""

    def setUp(self):
        self.engine_calls = []
        self.model_calls = []

        def engine(x, t, c, y):
            self.engine_calls.append(x.shape)
            return x

        def model(x, t, c, y, control, options, **kwargs):
            self.model_calls.append(x.shape)
            return x

        self.run = turbo.wrapper(engine, None, (144, 112))
        self.model = model

    def call(self, x, context=77, y=True, control=None, options=None, **kwargs):
        return self.run(self.model, x, Shape(x.shape[0]), Shape(x.shape[0], context, 2048), Shape(x.shape[0], 2816) if y else None,
                        control, options or {}, **kwargs)

    def test_with_and_without_the_prompt_and_a_long_prompt_run_the_engine(self):
        self.call(Shape(2, 4, 144, 112))
        self.call(Shape(1, 4, 144, 112))
        self.call(Shape(2, 4, 144, 112), context=231)
        self.call(Shape(1, 4, 216, 168))  # its finish at 1.5 times
        self.call(Shape(1, 4, 288, 224))  # and at twice
        self.call(Shape(2, 4, 128, 128))  # a spot repainted in its 1024 square
        self.assertEqual(len(self.engine_calls), 6)
        self.assertEqual(self.run.used, 6)
        self.assertEqual(self.model_calls, [])

    def test_anything_else_runs_the_model(self):
        self.call(Shape(2, 4, 124, 112))  # smaller than its sheet and the repaint square
        self.call(Shape(1, 4, 296, 224))  # more than twice its sheet
        self.call(Shape(1, 4, 218, 168))  # not in steps of 4
        self.call(Shape(3, 4, 144, 112))  # a bigger batch
        self.call(Shape(2, 4, 144, 112), context=385)  # a longer prompt
        self.call(Shape(2, 4, 144, 112), y=False)  # no size conditioning (not SDXL)
        self.call(Shape(2, 4, 144, 112), control={"output": []})  # ControlNet
        self.call(Shape(2, 4, 144, 112), options={"patches": {"output_block_patch": [1]}})  # FreeU and the like
        self.call(Shape(2, 4, 144, 112), options={"patches_replace": {"attn1": {}}})  # PAG and the like
        self.assertEqual(self.engine_calls, [])
        self.assertEqual(len(self.model_calls), 9)


class SheetTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-test-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_a_sheet_with_turbo_has_its_set_built_once_after_it(self):
        host = Fast()
        works = Works(host, self.folder)
        works.answer_sheet({"request": SHEET, "turbo": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(len(host.built), 1)
        self.assertEqual(host.built[0]["prompt"], "a cat")
        works.answer_sheet({"request": SHEET, "turbo": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(len(host.built), 1)  # built: not again
        self.assertEqual(host.asked, [True, True])
        self.assertTrue(host.wanted)
        works.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertFalse(host.wanted)  # the switch as the last request sent it, for the anatomy tool
        kinds = [job["kind"] for job in works.answer_jobs()[1]["jobs"]]
        self.assertEqual(kinds, ["sheet", "turbo", "sheet", "sheet"])

    def test_without_asking_nothing_is_built(self):
        host = Fast()
        works = Works(host, self.folder)
        works.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(host.built, [])
        self.assertEqual(host.asked, [None])

    def test_a_host_without_turbo_says_so_and_ignores_the_flag(self):
        works = Works(FakeHost(), self.folder)
        self.assertEqual(works.answer_turbo({})[1], {"can": False})
        self.assertEqual(works.answer_turbo_install({})[0], 400)
        works.answer_sheet({"request": SHEET, "turbo": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual([job["kind"] for job in works.answer_jobs()[1]["jobs"]], ["sheet"])

    def test_a_finish_with_turbo_uses_it_and_has_its_size_built_after(self):
        host = Fast()
        finished = []
        finish = host.finish

        def remembered(image, params, how):
            finished.append(params.get("turbo"))
            return finish(image, params, how)

        host.finish = remembered
        works = Works(host, self.folder)
        works.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        ids = [picture["id"] for picture in works.answer_library()[1]["sheets"][0]["pictures"]]
        works.answer_finish({"ids": ids[:1], "how": {"scale": 1.5, "detail": False}, "turbo": True})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(finished, [True])
        self.assertEqual([(one["width"], one["height"]) for one in host.built], [(SHEET["width"], SHEET["height"])])
        works.answer_finish({"ids": ids[1:], "how": {"scale": 1.5, "detail": False}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(finished, [True, None])
        self.assertEqual(len(host.built), 1)

    def test_a_repaint_with_turbo_uses_the_sheets_engine_and_has_it_built_after(self):
        host = Fast()
        asked = []
        repaint = host.repaint

        def remembered(image, mask, params, how):
            asked.append((params.get("turbo"), params.get("width")))
            return repaint(image, mask, params, how)

        host.repaint = remembered
        works = Works(host, self.folder)
        works.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]["id"]
        stroke = [{"points": [[40, 40], [120, 40]], "width": 30}]
        status, _ = works.answer_repaint({"id": picture, "strokes": stroke, "prompt": "a red ball", "count": 1, "seed": 2, "turbo": True})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(asked, [(True, SHEET["width"])])
        self.assertEqual([(one["width"], one["height"], one["prompt"]) for one in host.built], [(SHEET["width"], SHEET["height"], "a cat")])
        works.answer_repaint({"id": picture, "strokes": stroke, "prompt": "a red ball", "count": 1, "seed": 3})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(asked[-1], (None, SHEET["width"]))
        self.assertEqual(len(host.built), 1)

    def test_extend_with_turbo_uses_the_sheets_engine_and_has_it_built_after(self):
        host = Fast()
        asked = []
        repaint = host.repaint

        def remembered(image, mask, params, how):
            asked.append(params.get("turbo"))
            return repaint(image, mask, params, how)

        host.repaint = remembered
        works = Works(host, self.folder)
        works.answer_sheet({"request": SHEET})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]["id"]
        status, _ = works.answer_extend({"id": picture, "sides": {"right": 64, "left": 64}, "count": 1, "seed": 4, "turbo": True})
        self.assertEqual(status, 200)
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(asked, [True, True])  # a pass for each side
        self.assertEqual([(one["width"], one["height"]) for one in host.built], [(SHEET["width"], SHEET["height"])])
        job = works.answer_jobs()[1]["jobs"][-2]
        self.assertNotIn("turbo", works.library.get(job["pictures"][0])["params"])
        works.answer_extend({"id": picture, "sides": {"right": 64}, "count": 1, "seed": 5})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        self.assertEqual(asked[-1], None)
        self.assertEqual(len(host.built), 1)

    def test_the_page_is_told_what_turbo_does_for_a_request(self):
        works = Works(Fast(), self.folder)
        answer = works.answer_turbo({"request": SHEET})[1]
        self.assertTrue(answer["installed"])
        self.assertEqual(answer["for"], {"state": "build", "why": ""})


if __name__ == "__main__":
    unittest.main()
