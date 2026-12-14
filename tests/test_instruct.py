"""Editing with words (Fix's Change tool): /fix/instruct in nyxdiffusion/web.py with the fake host,
and ComfyHost.edit() with ComfyUI's parts stubbed: the picture read as the edit model's reference."""
import os
import shutil
import sys
import tempfile
import time
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import comfy  # noqa: E402
from nyxdiffusion.host import FakeHost, Host  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return False


class Asked(FakeHost):
    """The fake host, telling what it was asked to edit; its answer at another size when `odd`."""

    def __init__(self, models=None, odd=False):
        FakeHost.__init__(self)
        self.asked = []
        self.editors = ["fake-edit.safetensors", "other-edit.safetensors"] if models is None else models
        self.odd = odd

    def edit_models(self):
        return list(self.editors)

    def edit(self, image, words, how):
        self.asked.append((image.size, image.getpixel((0, 0)), words, dict(how)))
        out, info = FakeHost.edit(self, image, words, how)
        return (out.resize((50, 70)) if self.odd else out), info


class InstructRouteTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-instruct-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def works(self, host):
        works = Works(host, self.folder)
        works.answer_sheet({"request": {"prompt": "a cat", "negative": "blurry", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        return works, picture

    def done(self, works, answer):
        self.assertEqual(answer[0], 200, answer[1])
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual(job["state"], "done", job["error"])
        return job

    def test_variants_made_by_the_edit_model_and_one_kept(self):
        host = Asked()
        works, picture = self.works(host)
        status, body = works.answer_instruct({"id": picture["id"], "words": "  make it night  ", "model": "other-edit.safetensors", "count": 2, "seed": 40})
        self.assertEqual((status, body["job"]["kind"], body["job"]["total"]), (200, "instruct", 2))
        job = self.done(works, (status, body))
        self.assertEqual(len(job["pictures"]), 2)
        # The words trimmed; one seed after another; the picture itself, at its own size.
        self.assertEqual([(size, words, how) for size, _, words, how in host.asked],
                         [((256, 320), "make it night", {"words": "make it night", "model": "other-edit.safetensors", "seed": 40}),
                          ((256, 320), "make it night", {"words": "make it night", "model": "other-edit.safetensors", "seed": 41})])
        variants = [works.library.get(found) for found in job["pictures"]]
        self.assertEqual([v["kind"] for v in variants], ["variant", "variant"])
        self.assertEqual([v["parent"] for v in variants], [picture["id"], picture["id"]])
        self.assertEqual(variants[1]["params"]["instruct"], {"words": "make it night", "model": "other-edit.safetensors", "seed": 41})
        # What the picture was made with goes on beside the mark.
        self.assertEqual((variants[0]["params"]["prompt"], variants[0]["params"]["negative"]), ("a cat", "blurry"))
        status, chosen = works.answer_promote({"id": picture["id"], "variant": variants[0]["id"]})
        self.assertEqual(status, 200)
        entry = chosen["tray"][0]
        self.assertEqual((entry["final"], entry["last"], entry["reached"]), (variants[0]["id"], "fixed", "fixed"))

    def test_the_newest_version_is_edited_and_the_answer_fitted_to_it(self):
        host = Asked(odd=True)
        works, picture = self.works(host)
        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4, "upscaler": "Lanczos"}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = self.done(works, works.answer_instruct({"id": picture["id"], "words": "a red coat", "count": 1, "seed": 3}))
        self.assertEqual(host.asked[0][0], (384, 480))                    # the finished version
        self.assertEqual(host.asked[0][3]["model"], "fake-edit.safetensors")  # the first model, none asked for
        self.assertEqual(works.library.open(job["pictures"][0]).size, (384, 480))
        # A variant of the picture as the tray holds it (its draft), made from the finished version.
        self.assertEqual(works.library.get(job["pictures"][0])["parent"], picture["id"])

    def test_counts_and_seeds_kept_in_bounds(self):
        host = Asked()
        works, picture = self.works(host)
        for given, total in [(0, 1), (99, 8), (3.6, 4), (True, 4), ("2", 4), (float("nan"), 4), (None, 4)]:
            status, body = works.answer_instruct({"id": picture["id"], "words": "x", "count": given, "seed": 1})
            self.assertEqual((status, body["job"]["total"]), (200, total), given)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
        host.asked[:] = []
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": -1}))
        self.assertTrue(0 <= host.asked[0][3]["seed"] < 2 ** 31)
        host.asked[:] = []
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": 2 ** 40}))
        self.assertEqual(host.asked[0][3]["seed"], 2 ** 32 - 1)

    def test_a_new_try_throws_the_unkept_variants_away(self):
        works, picture = self.works(Asked())
        first = self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 2, "seed": 1}))["pictures"]
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "y", "count": 1, "seed": 1}))
        self.assertEqual([works.library.get(one) for one in first], [None, None])

    def test_refused(self):
        works, picture = self.works(Asked())
        for body, answer in [
            ({"id": "nope", "words": "x"}, (404, {"error": "That picture is not in the library."})),
            ({"words": "x"}, (404, {"error": "That picture is not in the library."})),
            ({"id": picture["id"], "words": "  "}, (400, {"error": "Write what to change."})),
            ({"id": picture["id"]}, (400, {"error": "Write what to change."})),
            ({"id": picture["id"], "words": 5}, (400, {"error": "Write what to change."})),
            ({"id": picture["id"], "words": "x", "model": "gone.safetensors"}, (400, {"error": "That edit model is not on disk: pick another."})),
        ]:
            self.assertEqual(works.answer_instruct(body), answer, body)
        self.assertEqual(works.answer_instruct(None)[0], 404)
        # A model given as something other than a name: the first one.
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "model": 7, "count": 1}))
        bare, picture = self.works(Asked(models=[]))
        self.assertEqual(bare.answer_instruct({"id": picture["id"], "words": "x"}),
                         (400, {"error": "No edit model is on disk: put FLUX.2 Klein into the folder of diffusion models."}))
        self.assertEqual(bare.answer_jobs()[1]["jobs"][-1]["kind"], "sheet")  # nothing was asked for

    def test_options_say_which_models_there_are(self):
        works, _ = self.works(Asked())
        self.assertEqual(works.answer_options()[1]["instruct"],
                         {"count": 4, "limits": {"count": [1, 8]}, "models": ["fake-edit.safetensors", "other-edit.safetensors"]})

    def test_the_hosts_own_answers(self):
        self.assertEqual(Host().edit_models(), [])
        with self.assertRaises(RuntimeError) as raised:
            Host().edit(Image.new("RGB", (8, 8)), "x", {"model": "m", "seed": 1})
        self.assertEqual(str(raised.exception), "Editing with words runs on NyxDiffusion's own engine.")
        fake = FakeHost()
        self.assertEqual(fake.edit_models(), ["fake-edit.safetensors"])
        out, info = fake.edit(Image.new("RGB", (40, 30), (0, 0, 0)), "night", {"model": "m", "seed": 1})
        self.assertEqual((out.size, info), ((40, 30), ""))


class EditSizeTest(unittest.TestCase):
    def test_about_a_million_pixels_in_steps_of_16(self):
        self.assertEqual(comfy.edit_size(1024, 1024), (1024, 1024))
        self.assertEqual(comfy.edit_size(512, 512), (1024, 1024))
        self.assertEqual(comfy.edit_size(512, 640), (912, 1152))
        self.assertEqual(comfy.edit_size(2048, 1152), (1360, 768))
        # A thin strip keeps at least 256 on its short side.
        self.assertEqual(comfy.edit_size(4000, 100), (6480, 256))
        for width, height in [(333, 777), (1, 1), (5000, 3000)]:
            made = comfy.edit_size(width, height)
            self.assertEqual((made[0] % 16, made[1] % 16), (0, 0))
            self.assertLess(abs(made[0] * made[1] / float(comfy.EDIT_AREA) - 1.0), 0.06, made) if min(made) > 256 else None


class ComfyEditTest(unittest.TestCase):
    """ComfyHost.edit() with ComfyUI's parts stubbed: what reaches the sampler."""

    def setUp(self):
        import torch

        self.torch = torch
        self.seen = {}
        seen = self.seen
        helpers = types.ModuleType("node_helpers")

        def conditioning_set_values(conditioning, values, append=False):
            seen.setdefault("set", []).append((conditioning, values, append))
            return [conditioning, values]

        helpers.conditioning_set_values = conditioning_set_values
        self.saved = sys.modules.get("node_helpers")
        sys.modules["node_helpers"] = helpers

        class Vae(object):
            def encode(self, pixels):
                seen["encoded"] = tuple(pixels.shape)
                return "reference"

        host = object.__new__(comfy.ComfyHost)
        host._in_parts = lambda: {"flux-2-klein-4b.safetensors": "flux2klein", "z.safetensors": "zimage", "klein-base.safetensors": "flux2klein"}
        host.family = lambda name: host._in_parts().get(name)
        host._for_pass = lambda params: seen.__setitem__("pass", params)
        host._settings = lambda sampler, scheduler, steps, cfg: {"steps": steps, "cfg": cfg, "sampler": sampler, "scheduler": scheduler}
        host._conditioning = lambda name, words, negative, steps: (seen.__setitem__("words", (name, words, negative, steps)) or "model", Vae(), "positive", "negative")

        def sample(model, positive, negative, latent, settings, seed, **rest):
            seen["sample"] = (model, positive, negative, tuple(latent["samples"].shape), settings, seed, rest)
            return "samples"

        host._sample = sample
        host._picture = lambda vae, samples: Image.new("RGB", seen["encoded"][2:0:-1], (9, 9, 9))
        host._run = lambda work: work()
        self.host = host

    def tearDown(self):
        if self.saved is None:
            sys.modules.pop("node_helpers", None)
        else:
            sys.modules["node_helpers"] = self.saved

    def test_edit_models_are_those_of_an_edit_family(self):
        self.assertEqual(self.host.edit_models(), ["flux-2-klein-4b.safetensors", "klein-base.safetensors"])

    def test_the_picture_is_the_reference_of_both_texts(self):
        out, info = self.host.edit(Image.new("RGB", (512, 640), (200, 10, 10)), "make it night", {"model": "flux-2-klein-4b.safetensors", "seed": 77})
        self.assertEqual((out.size, info), ((512, 640), ""))
        self.assertEqual(self.seen["pass"], {})
        self.assertEqual(self.seen["words"], ("flux-2-klein-4b.safetensors", "make it night", "", 4))
        self.assertEqual(self.seen["encoded"], (1, 1152, 912, 3))
        self.assertEqual(self.seen["set"], [("positive", {"reference_latents": ["reference"]}, True),
                                            ("negative", {"reference_latents": ["reference"]}, True)])
        model, positive, negative, shape, settings, seed, rest = self.seen["sample"]
        self.assertEqual((model, positive, negative, shape, seed, rest),
                         ("model", ["positive", {"reference_latents": ["reference"]}], ["negative", {"reference_latents": ["reference"]}],
                          (1, 4, 144, 114), 77, {}))
        self.assertEqual(settings, {"steps": 4, "cfg": 1.0, "sampler": "euler", "scheduler": "simple"})
        # The base model, by its name: its own steps and CFG.
        self.host.edit(Image.new("RGB", (64, 64)), "x", {"model": "klein-base.safetensors", "seed": 1})
        self.assertEqual(self.seen["sample"][4], {"steps": 20, "cfg": 5.0, "sampler": "euler", "scheduler": "simple"})

    def test_a_picture_at_the_working_size_is_not_resized(self):
        out, _ = self.host.edit(Image.new("RGB", (1024, 1024)), "x", {"model": "flux-2-klein-4b.safetensors", "seed": 1})
        self.assertEqual((out.size, out.getpixel((0, 0))), ((1024, 1024), (9, 9, 9)))

    def test_a_model_that_is_not_an_edit_model_is_refused(self):
        for name in ("z.safetensors", "gone.safetensors", None):
            with self.assertRaises(RuntimeError) as raised:
                self.host.edit(Image.new("RGB", (64, 64)), "x", {"model": name, "seed": 1})
            self.assertEqual(str(raised.exception), "That edit model is not on disk any more: pick another.")
        self.assertNotIn("sample", self.seen)


if __name__ == "__main__":
    unittest.main()
