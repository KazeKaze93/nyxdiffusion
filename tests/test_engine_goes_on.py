"""Runs of several pictures: one that cannot be made leaves the others to be made, one that is
stopped is not said to have failed; and passes over a picture that keep how it was made."""
import os
import shutil
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion import comfy as engine, detail, prompt_syntax  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.jobs import Job, Queue  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


class Host(FakeHost):
    """Fails on the words "bad"; `on_finish` is called in each finish."""
    on_finish = None

    def finish(self, image, params, how):
        if self.on_finish:
            self.on_finish()
        if "bad" in str(params.get("prompt")):
            raise RuntimeError("These words cannot be used.")
        return FakeHost.finish(self, image, params, how)

    def generate(self, request, count, on_image, stopped):
        if "bad" in request["prompt"]:
            raise RuntimeError("These words cannot be used.")
        return FakeHost.generate(self, request, count, on_image, stopped)


class RunsTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.host = Host()
        self.works = Works(self.host, folder=os.path.join(self.root, "works"))

    def picture(self, prompt, alpha=None):
        image = Image.new("RGB", (64, 96), (200, 200, 200))
        if alpha is not None:
            image.putalpha(alpha)
        return self.works.library.add(image, dict(self.works.clean({"prompt": prompt}), seed=3), "sheet-1")["id"]

    def finals(self):
        return [record for record in self.works.library.records() if record.get("kind") == "final"]

    def job(self, ids, detail=False):
        # As with a detector here, whether this computer has one or not.
        return Job("finish", {"ids": ids, "how": dict(self.works.clean_finish({}), detail=detail)}, len(ids))

    def test_one_picture_that_fails_leaves_the_others_to_be_finished(self):
        """[GEN-028]"""
        job = self.job([self.picture("one"), self.picture("bad"), self.picture("three")])
        with self.assertRaisesRegex(RuntimeError, "These words cannot be used"):
            self.works._run_finish(job)
        self.assertEqual(sorted(one["params"]["prompt"] for one in self.finals()), ["one", "three"])

    def test_a_job_stopped_half_way_is_cancelled_not_failed(self):
        """[GEN-029] The pass that is cut short is said by the engine as an error."""
        job = Job("finish", {}, 2)

        def run(job):
            job.stop = True
            raise RuntimeError("interrupted")

        Queue(run)._do(job)
        self.assertEqual((job.state, job.error), ("cancelled", ""))

    def test_stopped_while_going_over_the_details_nothing_is_kept(self):
        """[GEN-029]"""
        job = self.job([self.picture("one")], detail=True)

        def stopped(*_args, **_more):
            job.stop = True
            raise RuntimeError("interrupted")

        with mock.patch.object(detail, "run", stopped):
            self.works._run_finish(job)
        self.assertEqual(self.finals(), [])

    def test_a_picture_kept_without_its_details_stays_clear(self):
        """[GEN-030] The background of a picture made transparent is not lost with the details."""
        job = self.job([self.picture("one", alpha=Image.new("L", (64, 96), 0))], detail=True)
        with mock.patch.object(detail, "run", side_effect=RuntimeError("no detector")):
            with self.assertRaisesRegex(RuntimeError, "no detector"):
                self.works._run_finish(job)
        self.assertEqual(len(self.finals()), 1)
        alpha = self.works.library.alpha(self.finals()[0]["id"])
        self.assertIsNotNone(alpha)
        self.assertEqual(alpha.getextrema(), (0, 0))

    def test_a_checkpoint_that_is_gone_is_said(self):
        """[GEN-038] The Hires fix of a picture whose checkpoint was moved or deleted took the one in use, and no word of it."""
        here = self.works.host.models()[0]
        for wanted, used, gone in (("elsewhere/" + here, here, None), ("deleted long ago.safetensors", self.works.host.model(), "deleted long ago")):
            one = self.picture("one")
            record = dict(self.works.library.get(one), params=dict(self.works.library.get(one)["params"], model=wanted))
            job = self.job([one])
            seen = []
            real, known = self.works.host.finish, self.works.library.get
            with mock.patch.object(self.works.library, "get", lambda picture_id: record if picture_id == one else known(picture_id)), \
                    mock.patch.object(self.works.host, "finish", lambda image, given, how: seen.append(given["model"]) or real(image, given, how)):
                self.works._run_finish(job)
            self.assertEqual(seen, [used])
            self.assertEqual([made["params"]["model"] for made in self.finals() if made["parent"] == one], [used])
            self.assertIn(gone or "", job.notes.get("gone", ""))
            self.assertEqual("gone" in job.notes, gone is not None)

    def test_one_card_that_fails_leaves_the_others_their_previews(self):
        """[GEN-031]"""
        titles = {"a": "a", "b": "bad", "c": "c"}
        cards = types.SimpleNamespace(get=lambda source, name: {"title": titles[name]},
                                      compose=lambda base, negative, picks: {"prompt": titles[picks[0]["name"]], "negative": ""})
        kept = []
        pictures = types.SimpleNamespace(put=lambda source, name, *rest: kept.append(name), measured=lambda *_: None)
        request = dict(self.works.clean({}), width=64, height=64, seed=1, base="", negative="", cards=[{"source": "s", "name": one} for one in "abc"])
        with mock.patch.object(self.works, "cards", cards), mock.patch.object(self.works, "card_pictures", pictures):
            with self.assertRaisesRegex(RuntimeError, "These words cannot be used"):
                self.works._run_card_pictures(Job("card_pictures", request, 3))
        self.assertEqual(kept, ["a", "c"])


class WeightTest(unittest.TestCase):
    def test_a_weight_that_is_no_number_is_said_in_words(self):
        """[GEN-032]"""
        self.assertEqual(prompt_syntax.parse_attention("(a:1.2)"), [["a", 1.2]])
        for words in ("(a:1.2.3)", "(a:.)"):
            with self.assertRaisesRegex(RuntimeError, "is not a number"):
                prompt_syntax.parse_attention(words)


def modules(**more):
    """Stand-ins for what the engine imports of ComfyUI."""
    comfy = types.ModuleType("comfy")
    comfy.sd, comfy.utils = types.ModuleType("comfy.sd"), types.ModuleType("comfy.utils")
    folder_paths, nodes = types.ModuleType("folder_paths"), types.ModuleType("nodes")
    folder_paths.get_full_path = lambda kind, name: kind + "/" + name
    found = {"comfy": comfy, "comfy.sd": comfy.sd, "comfy.utils": comfy.utils, "folder_paths": folder_paths, "nodes": nodes}
    for name, value in more.items():
        owner, key = name.split("__")
        setattr(found[owner if owner in found else "comfy." + owner], key, value)
    return found


class PassTest(unittest.TestCase):
    """How a pass is put together, without ComfyUI: what the host hands from part to part."""

    def host(self):
        host = engine.ComfyHost.__new__(engine.ComfyHost)
        host._clip_skip, host._cutoff = 2, None
        return host

    def test_the_fast_lora_is_put_on_whichever_folder_it_is_in(self):
        """[VIDEO-024] A film that speaks ran at the few steps of a LoRA it had not loaded."""
        for kind in ("loras", "diffusion_models"):
            host = self.host()
            host._video_fast = lambda family: ("fast.safetensors", kind)
            given = modules(utils__load_torch_file=lambda path, safe_load: path,
                            sd__load_lora_for_models=lambda model, clip, weights, one, two: (model + "+" + weights, clip))
            # The one in the loras folder goes on by ComfyUI's own node.
            loader = types.SimpleNamespace(load_lora_model_only=lambda model, name, strength: (model + "+loras/" + name,))
            given["nodes"].LoraLoaderModelOnly = lambda: loader
            with mock.patch.dict(sys.modules, given):
                self.assertEqual(host._fast("model", "wan"), ("model+%s/fast.safetensors" % kind, "fast.safetensors"))
        host._video_fast = lambda family: ("", "")
        self.assertEqual(host._fast("model", "wan"), ("model", ""))

    def test_the_second_checkpoint_reads_the_words_as_the_first_does(self):
        """[GEN-033] Clip skip, and the LoRAs on their blocks."""
        host = self.host()
        host._switch_to = ("second", "model", "clip")
        host.family = lambda name: None
        host._skipped = lambda clip: clip + " skipped"
        seen = []
        host._with_loras = lambda model, clip, tags, blocks=None: seen.append((clip, tags, blocks)) or (model, clip)
        with mock.patch.dict(sys.modules, modules()), mock.patch.object(prompt_syntax, "encode", lambda clip, text, steps, cutoff=None: (clip, text)):
            made = host._switched({"model": "second", "at": 0.5}, "a cat <lora:style:0.8:lbw=OUTALL>", "blurry", 20)
        self.assertEqual(seen[0][0], "clip skipped")
        self.assertEqual(seen[0][1], [("style", 0.8)])
        self.assertIn("style", seen[0][2])
        self.assertEqual((made["positive"], made["negative"]), (("clip skipped", "a cat"), ("clip skipped", "blurry")))

    def test_a_repaint_has_the_second_checkpoint_mixed_in(self):
        """[GEN-034]"""
        host = self.host()
        host._run = lambda work: work()
        host._for_pass = lambda params: None
        host._settings = lambda *_: {}
        host.family = lambda name: None
        host._conditioning = lambda *_: ("model", "vae", "positive", "negative")

        class Mixed(Exception):
            pass

        def mixed(model, mix):
            raise Mixed(model, mix)

        host._mixed = mixed
        with mock.patch.dict(sys.modules, modules()):
            with self.assertRaises(Mixed) as told:
                host.repaint(Image.new("RGB", (64, 64)), Image.new("L", (64, 64), 255), {"mix": {"model": "b", "ratio": 0.5}},
                             {"prompt": "a", "strength": 0.5, "seed": 1})
        self.assertEqual(told.exception.args, ("model", {"model": "b", "ratio": 0.5}))

    def test_a_finish_prepared_ahead_wraps_the_edges_of_a_tile(self):
        """[GEN-035]"""
        import torch

        conv = torch.nn.Conv2d(3, 3, 3, padding=1)
        host = self.host()
        host._run = lambda work: work()
        host._for_pass = lambda params: None
        host._checkpoint_for = lambda name: "one"
        host._models = lambda name: ("model", "clip", conv)
        seen = []
        host._start_of_finish = lambda *_: seen.append(conv.padding_mode)
        image = Image.new("RGB", (64, 64), (1, 2, 3))
        with mock.patch.object(engine, "_convolutions", lambda owner: [owner]):
            host.prepare_finish(image, {"seamless": True}, {"scale": 2})
            host.prepare_finish(image, {"seamless": True}, {"scale": 2, "tiles": True})
            host.prepare_finish(image, {}, {"scale": 2})
        self.assertEqual(seen, ["circular", "zeros", "zeros"])
        self.assertEqual(conv.padding_mode, "zeros")

    def test_a_finish_keeps_the_schedule_the_picture_was_made_with(self):
        """[GEN-036] "Discard penultimate sigma" was lost in the Hires fix."""
        host = self.host()
        host._run = lambda work: work()
        host._for_pass = lambda params: None
        host._checkpoint_for = lambda name: "one"
        host._settings = lambda *_: {"steps": 20}
        host._check_sampling = host._check_mix = lambda *_: None
        host.family = lambda name: None
        host.live = types.SimpleNamespace(box=None)
        host._conditioning = lambda *_: ("model", "vae", "p", "n")
        host._mixed = lambda model, mix: model
        host._regional = lambda model, positive, negative, *_: (model, positive, negative)
        host._sampling_helpers = lambda: {}
        host._turbo_on = lambda model, *_: model
        host._start_of_finish = lambda *_: "latent"
        host._picture = lambda vae, samples: samples
        seen = []
        host._sample = lambda model, positive, negative, latent, request, *_, **__: seen.append(request)
        with mock.patch.object(engine.sampling, "apply", lambda model, *_, **__: model):
            host.finish(Image.new("RGB", (64, 64)), {"sampling": {"discardsigma": {}}}, {"scale": 2, "denoise": 0.4})
        self.assertIn("discardsigma", seen[0].get("sampling") or {})


class BatchTest(unittest.TestCase):
    def test_a_picture_of_a_batch_is_the_picture_made_alone(self):
        """[GEN-037] Perp-Neg and Dynamic Thresholding took one measure of the whole batch."""
        import torch

        from nyxdiffusion import cfg_fixes, sampling

        torch.manual_seed(5)
        parts = [torch.randn(3, 4, 8, 8) * torch.tensor([1.0, 3.0, 0.2]).view(3, 1, 1, 1) for _ in range(4)]
        ways = [lambda *given: sampling.perp_neg(*given, 1.0, 7.0)]
        for measure in ("AD", "STD"):
            for apart in (True, False):
                settings = {"variability_measure": measure, "threshold_percentile": 0.95, "separate_feature_channels": apart,
                            "scaling_startpoint": "MEAN", "interpolate_phi": 0.9}
                ways.append(lambda x, cond, uncond, _empty, settings=settings: cfg_fixes.dyn_thresh(cond, uncond, 12.0, 7.0, settings))
        for way in ways:
            together = way(*parts)
            for at in range(3):
                self.assertTrue(torch.equal(together[at:at + 1], way(*(one[at:at + 1] for one in parts))))


if __name__ == "__main__":
    unittest.main()
