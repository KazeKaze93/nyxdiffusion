"""Runs of several pictures: one that cannot be made leaves the others to be made, one that is
stopped is not said to have failed; and passes over a picture that keep how it was made."""
import os
import shutil
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from nyxdiffusion import comfy as engine, detail, prompt_syntax, web  # noqa: E402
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

    def test_the_cells_that_failed_are_counted_as_they_fail(self):
        """[PLOT-015] The page shows the picture being made at the first place without one but for these."""
        cells = [dict(self.works.clean({"prompt": prompt, "width": 256, "height": 256}), seed=3) for prompt in ("one", "bad", "three", "bad too", "five")]
        job, seen = Job("matrix", {"sheet": "sheet-2", "cells": cells}, len(cells)), []
        generate = self.host.generate

        def watched(*given):
            seen.append(job.describe()["notes"].get("failed", 0))
            return generate(*given)

        with mock.patch.object(self.host, "generate", watched):
            with self.assertRaisesRegex(RuntimeError, "These words cannot be used"):
                self.works._run_kind(job)
        self.assertEqual((seen, job.notes["failed"], job.done), ([0, 0, 1, 1, 2], 2, 3))

    def test_the_page_is_told_how_many_places_a_step_of_the_details_takes(self):
        """[GEN-119] Two hands at most, six of the others: what the options say is what detail.run keeps."""
        found = [(1.0, Image.new("L", (64, 64), 255))] * 9
        with mock.patch.object(detail, "available", lambda: True), mock.patch.object(self.host, "detectors", lambda: ["face_x.pt", "hand_x.pt"]):
            said = dict((step["name"], step["most"]) for step in self.works.answer_options()[1]["detail"])
            steps = self.works.detail_plan()
        self.assertEqual(said, {"face": 6, "hands": 2})
        for step in steps:
            _, report = detail.run(Image.new("RGB", (64, 64)), {}, lambda image, *_more: (image, {}), [step], lambda *_given: found)
            self.assertEqual(report[0]["found"], said[step["name"]])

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


    def test_one_cell_that_fails_leaves_the_others_to_be_made(self):
        """[GEN-039] An X/Y/Z plot, or a sheet whose words draw something: one bad cell ended it."""
        cells = [dict(self.works.clean({"prompt": one, "width": 64, "height": 64}), seed=1) for one in ("one", "bad", "three")]
        made = []
        with self.assertRaisesRegex(RuntimeError, "These words cannot be used"):
            self.works._make_sheet(Job("matrix", {}, 3), {"cells": cells}, lambda image, params, text: made.append(params["prompt"]))
        self.assertEqual(made, ["one", "three"])

    def test_one_picture_a_preset_cannot_be_put_on_leaves_the_others(self):
        """[GEN-040]"""
        ids = [self.picture(one) for one in ("one", "two", "three")]
        graded = []

        def one(record, source, stack, look):
            if source == ids[1]:
                raise RuntimeError("no depth")
            graded.append(source)

        with mock.patch.object(self.works, "_graded", one):
            with self.assertRaisesRegex(RuntimeError, "no depth"):
                self.works._run_adjust(Job("adjust", {"pictures": [[one, one] for one in ids], "stack": {}}, 3))
        self.assertEqual(graded, [ids[0], ids[2]])

    def clear(self):
        alpha = Image.new("L", (64, 96), 0)
        alpha.paste(255, (0, 0, 32, 96))
        return self.picture("one", alpha=alpha)

    def test_what_is_made_over_a_clear_picture_stays_clear(self):
        """[GEN-041] Repaint, Redraw and Extend made the background of a cut-out opaque."""
        one = self.clear()
        base = {"picture": one, "source": one, "prompt": "a", "negative": "", "strength": 0.5, "seed": 1}
        strokes = [{"points": [[0.5, 0.5]], "size": 0.2}]
        jobs = (("repaint", self.works._run_repaint, dict(base, strokes=strokes), (64, 96), 0),
                ("redraw", self.works._run_redraw, base, (64, 96), 0),
                ("extend", self.works._run_extend, dict(base, sides={"left": 0, "right": 64, "top": 0, "bottom": 0}), (128, 96), 0))
        for kind, run, request, size, right in jobs:
            job = Job(kind, request, 1)
            with mock.patch("nyxdiffusion.canvas.spot_with_colours", lambda size, *_: Image.new("L", size, 255)), \
                    mock.patch("nyxdiffusion.canvas.extended", lambda image, sides: (Image.new("RGB", (128, 96)), [])):
                run(job)
            alpha = self.works.library.alpha(job.pictures[0])
            self.assertIsNotNone(alpha, kind)
            self.assertEqual((alpha.size, alpha.getpixel((5, 5)), alpha.getpixel((60, 5))), (size, 255, right), kind)
            if kind == "extend":
                self.assertEqual(alpha.getpixel((100, 5)), 255, "what was added is there")

    def test_every_pass_over_a_picture_says_that_its_checkpoint_is_gone(self):
        """[GEN-042] Only Hires fix said so; the others used the one in use and wrote down the old one."""
        one = self.picture("one")
        self.works.library._records[one]["params"]["model"] = "deleted long ago.safetensors"
        request = {"picture": one, "source": one, "prompt": "a", "negative": "", "strength": 0.5, "seed": 1}
        job = Job("redraw", request, 1)
        self.works._run_redraw(job)
        self.assertEqual(job.notes.get("gone"), "deleted long ago.safetensors")
        self.assertEqual(self.works.library.get(job.pictures[0])["params"]["model"], self.works.host.model())
        status, said = self.works.answer_sheet({"like": {"id": one, "count": 1}})
        self.assertEqual(status, 200)
        for _ in range(200):
            if not self.works.queue.busy():
                break
            time.sleep(0.02)
        job = self.works.queue.get(said["job"]["id"])
        self.assertEqual((job.notes.get("gone"), len(job.pictures)), ("deleted long ago.safetensors", 1))
        self.assertNotIn("gone", self.works.library.get(job.pictures[0])["params"])

    def test_a_card_deleted_meanwhile_is_said(self):
        """[GEN-043] It was left out in silence, and the Hires fix written down as keeping the pose."""
        one = self.picture("one")
        self.works.library._records[one]["params"]["refs"] = [{"id": "0" * 32, "kind": "pose", "weight": 1.0}]
        job = self.job([one])
        with mock.patch.object(self.works, "finish_for", lambda asked, model: {"scale": 2.0, "denoise": 0.3, "pose": True}):
            self.works._run_finish(job)
        self.assertTrue(job.notes.get("lost"))
        self.assertFalse(self.finals()[0]["params"]["finish"]["pose"])

    def test_every_picked_picture_is_finished(self):
        """[GEN-044] Those past the 64th were left out unsaid."""
        ids = [self.picture("one") for _ in range(65)]
        with mock.patch.object(self.works.queue, "submit", lambda kind, request, total: (len(request["ids"]), total)):
            self.assertEqual(self.works.answer_finish({"ids": ids, "how": {}})[1]["job"], (65, 65))

    def test_a_folder_with_a_file_that_is_held_and_a_photo_on_its_side(self):
        """[GEN-045] A file another program held ended it; a phone's photo was taken in lying down."""
        folder = os.path.join(self.root, "photos")
        os.makedirs(folder)
        turned = Image.Exif()
        turned[0x0112] = 6
        Image.new("RGB", (96, 64), (9, 9, 9)).save(os.path.join(folder, "a.jpg"), exif=turned)
        Image.new("RGB", (64, 64)).save(os.path.join(folder, "held.png"))
        real = open

        def opened(path, *rest, **more):
            if str(path).endswith("held.png"):
                raise PermissionError("held")
            return real(path, *rest, **more)

        with mock.patch("builtins.open", opened):
            refused, _sheet, ids, after = self.works._take_folder({"folder": folder, web.CLIENT: "127.0.0.1"}, "no")
        self.assertIsNone(refused)
        self.assertEqual((len(ids), after), (1, {"skipped": ["held.png"], "left": 0, "next": ""}))
        self.assertEqual(self.works.library.open(ids[0]).size, (64, 96))

    def test_the_seed_of_a_picture_that_says_none_is_written_down(self):
        """[GEN-046]"""
        one = self.picture("one")
        self.works.library._records[one]["params"]["seed"] = -1
        seen = []
        real = self.host.finish
        with mock.patch.object(self.host, "finish", lambda image, given, how: seen.append(given["seed"]) or real(image, given, how)):
            self.works._run_finish(self.job([one]))
        self.assertGreaterEqual(seen[0], 0)
        self.assertEqual(self.finals()[0]["params"]["seed"], seen[0])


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
            host._video_fast = lambda family: (("fast.safetensors",), kind)
            given = modules(utils__load_torch_file=lambda path, safe_load: path,
                            sd__load_lora_for_models=lambda model, clip, weights, one, two: (model + "+" + weights, clip))
            # The one in the loras folder goes on by ComfyUI's own node.
            loader = types.SimpleNamespace(load_lora_model_only=lambda model, name, strength: (model + "+loras/" + name,))
            given["nodes"].LoraLoaderModelOnly = lambda: loader
            with mock.patch.dict(sys.modules, given):
                self.assertEqual(host._fast("model", "wan_s2v"), ("model+%s/fast.safetensors" % kind, "fast.safetensors"))
        host._video_fast = lambda family: ((), "")
        self.assertEqual(host._fast("model", "wan_s2v"), ("model", ""))

    def test_the_second_checkpoint_reads_the_words_as_the_first_does(self):
        """[GEN-033] Clip skip, and the LoRAs on their blocks."""
        host = self.host()
        host._switch_to = ("second", "model", "clip")
        host.family = lambda name: None
        host._skipped = lambda clip: clip + " skipped"
        seen = []
        host._with_loras = lambda model, clip, tags, blocks=None: seen.append((clip, tags, blocks)) or (model, clip)
        with mock.patch.dict(sys.modules, modules()), mock.patch.object(prompt_syntax, "encode", lambda clip, text, steps, cutoff=None, **_: (clip, text)):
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
        host._conditioning = lambda *_, **__: ("model", "vae", "positive", "negative")

        class Mixed(Exception):
            pass

        def mixed(*given, **_):
            raise Mixed(given[0], given[4])

        host._conditioning = mixed
        host._checkpoint_for = lambda name: "one"
        with mock.patch.dict(sys.modules, modules()):
            with self.assertRaises(Mixed) as told:
                host.repaint(Image.new("RGB", (64, 64)), Image.new("L", (64, 64), 255), {"mix": {"model": "b", "ratio": 0.5}},
                             {"prompt": "a", "strength": 0.5, "seed": 1})
        self.assertEqual(told.exception.args, (None, {"model": "b", "ratio": 0.5}))

    def test_a_repaint_changes_its_words_at_its_own_steps(self):
        """[GEN-160] The words were laid over the steps of a whole picture, of which a repaint runs a share:
        [a:b:3] changed after step 1 of 10, and [a|b] lost most of its turns."""
        from nyxdiffusion import prompt_syntax as ps

        class Asked(Exception):
            pass

        def steps(request, strength):
            host = self.host()
            host._run = lambda work: work()
            host._for_pass = lambda params: None
            host._settings = lambda *_: request
            host.family = lambda name: None
            host._checkpoint_for = lambda name: "one"

            def words(*given, **_):
                raise Asked(given[3])

            host._conditioning = words
            with mock.patch.dict(sys.modules, modules()):
                with self.assertRaises(Asked) as told:
                    host.repaint(Image.new("RGB", (64, 64)), Image.new("L", (64, 64), 255), {}, {"prompt": "a", "strength": strength, "seed": 1})
            return told.exception.args[0]

        self.assertEqual([steps({"steps": 25}, 0.4), steps({"steps": 25}, 1.0), steps({}, 0.4), steps({"steps": 2}, 0.1)], [10, 25, 10, 1])
        run = steps({"steps": 25}, 0.4)
        self.assertEqual(engine.steps_for(25, 0.4), run)
        schedule = [float(run - number) for number in range(run + 1)]
        for prompt, wanted in (("[a:b:3]", "aaaabbbbbb"), ("[a|b]", "aababababa")):
            placed = [(text, ps.levels(start, stop, schedule)) for text, start, stop in ps.ranges(prompt, run)]
            seen = "".join(text for sigma in schedule[:-1] for text, found in placed
                           if found and (found[1] is None or found[1] < sigma) and (found[0] is None or sigma <= found[0]))
            self.assertEqual(seen, wanted)

    def test_the_words_of_a_new_light_change_at_the_steps_of_each_pass(self):
        """[GEN-161] The words of both passes were laid over all 25 steps, of which the first runs 22 and the second 12."""
        import torch

        class Clip:
            pass

        helpers = types.ModuleType("node_helpers")
        helpers.conditioning_set_values = lambda words, values: words
        vae = mock.MagicMock()
        vae.encode = lambda pixels: torch.zeros(1, 4, pixels.shape[1] // 8, pixels.shape[2] // 8)
        vae.decode = lambda latent: torch.zeros(1, latent["samples"].shape[2] * 8, latent["samples"].shape[3] * 8, 3)
        model = mock.MagicMock()
        model.model.latent_format.process_in = lambda latent: latent
        picture = Image.new("RGB", (64, 64), "gray")
        for background, wanted in ((None, [(22, 0.9), (12, 0.5)]), (picture, [(25, 1.0), (12, 0.5)])):
            host, seen = self.host(), []
            host.relight_models = lambda: ["ic.safetensors"]
            host._sd15_checkpoints = lambda: ["one"]
            host._run = lambda work: work()
            host._for_pass = lambda params: None
            host._settings = lambda sampler, scheduler, steps, cfg: {"steps": steps}
            host._relight_parts = lambda base, name: (model, Clip(), vae)

            def sample(_model, positive, negative, latent, settings, seed, denoise=1.0):
                self.assertEqual((positive[0], negative[0]), ("[a:b:3], soft, best quality", engine.ICLIGHT["negative"]))
                self.assertEqual(positive[1], negative[1])
                seen.append((positive[1], denoise))
                return latent

            host._sample = sample
            with mock.patch.dict(sys.modules, dict(modules(), node_helpers=helpers)), \
                    mock.patch.object(prompt_syntax, "encode", lambda clip, text, steps, cutoff=None: (text, steps)):
                host.relight(picture, picture, "soft", {"model": "ic.safetensors", "prompt": "[a:b:3]", "seed": 1}, background)
            self.assertEqual(seen, wanted)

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

    def finishing(self, family=None):
        host = self.host()
        host._run = lambda work: work()
        host._for_pass = lambda params: None
        host._checkpoint_for = lambda name: "one"
        host._settings = lambda *_: {"steps": 20}
        host._check_sampling = host._check_mix = lambda *_: None
        host.family = lambda name: family
        host.live = types.SimpleNamespace(box=None)
        host._conditioning = lambda *_, **__: ("model", "vae", "p", "n")
        host._regional = lambda model, positive, negative, *_, **__: (model, positive, negative)
        host._sampling_helpers = lambda: {}
        host._turbo_on = lambda model, *_: model
        host._start_of_finish = lambda *_: "own"
        host._picture = lambda vae, samples: samples
        return host

    def test_a_finish_follows_the_character_and_goes_on_without_it_where_memory_ends(self):
        """[GEN-068]"""
        look = {"kind": "character", "weight": 1.0, "image": Image.new("RGB", (8, 8))}
        image, seen = Image.new("RGB", (64, 64)), []
        with mock.patch.object(engine.sampling, "apply", lambda model, *_, **__: model), mock.patch.object(engine, "_free_memory", lambda: None):
            host = self.finishing()
            host._like = lambda model, vae, looks, latent, width, height, denoise: ("following", {"samples": (len(looks), width, denoise)})
            host._sample = lambda model, positive, negative, latent, *_, **__: seen.append((model, latent["samples"])) or ["reference", "picture"]
            how = {"scale": 2, "denoise": 0.4}
            self.assertEqual(host.finish(image, {"_references": [look]}, how)[0], ["picture"])
            self.assertEqual(seen, [("following", (1, 128, 0.4))])
            self.assertNotIn("look_not", how)

            def short(model, positive, negative, latent, *_, **__):
                if model == "following":
                    raise RuntimeError("CUDA out of memory")
                return ["picture"]

            host._sample = short
            self.assertEqual(host.finish(image, {"_references": [look]}, how)[0], ["picture"])
            self.assertIn("Not enough VRAM", how["look_not"])
            # Anima's adapter is in the loaded model itself: taken out, whatever happens.
            host, done = self.finishing("anima"), []
            host._like_anima = lambda model, looks, again=False: done.append("on" if again else "from its start") or model
            host._unlike_anima = lambda model: done.append("off")
            host._sample = lambda *_, **__: 1 / 0
            with self.assertRaises(ZeroDivisionError):
                host.finish(image, {"_references": [look]}, {"scale": 2, "denoise": 0.4})
            self.assertEqual(done, ["on", "off"])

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
        host._conditioning = lambda *_, **__: ("model", "vae", "p", "n")
        host._mixed = lambda model, mix: model
        host._regional = lambda model, positive, negative, *_, **__: (model, positive, negative)
        host._sampling_helpers = lambda: {}
        host._turbo_on = lambda model, *_: model
        host._start_of_finish = lambda *_: "latent"
        host._picture = lambda vae, samples: samples
        seen = []
        host._sample = lambda model, positive, negative, latent, request, *_, **__: seen.append(request)
        with mock.patch.object(engine.sampling, "apply", lambda model, *_, **__: model):
            host.finish(Image.new("RGB", (64, 64)), {"sampling": {"discardsigma": {}}}, {"scale": 2, "denoise": 0.4})
        self.assertIn("discardsigma", seen[0].get("sampling") or {})


    def test_a_mix_comes_before_the_loras(self):
        """[GEN-047] Mixed in after them, a second checkpoint thinned every LoRA out by its share."""
        host = self.host()
        host._shift, host._prediction = 0.0, ""
        host.family = lambda name: None
        host._checkpoint_for = lambda name: "one"
        host._models = lambda name: ("model", "clip", "vae")
        host._mixed = lambda model, mix: model + "+mix" if mix else model
        host._with_loras = lambda model, clip, tags, blocks=None: (model + "+lora", clip)
        with mock.patch.object(engine, "sampled_as", lambda model, *_: model), \
                mock.patch.object(prompt_syntax, "encode", lambda *_, **__: None):
            self.assertEqual(host._conditioning("one", "a <lora:x:1>", "", 20, {"model": "b"})[0], "model+mix+lora")

    def test_regions_read_their_words_with_the_loras_on_their_blocks(self):
        """[GEN-059] The weights of the blocks were left out for the words of the regions."""
        host = self.host()
        host.family = lambda name: None
        host._checkpoint_for = lambda name: "one"
        host._models = lambda name: ("model", "clip", "vae")
        seen = []

        def with_loras(model, clip, tags, blocks=None):
            seen.append(blocks)
            raise KeyError("enough")

        host._with_loras = with_loras
        prompt = "a <lora:x:1:lbw=1,0,0,0,1,1,1,1,1,1,1,1>"
        self.assertRaises(KeyError, host._regional, "model", [], [], {"regions": {"parts": []}, "prompt": prompt, "steps": 20}, 64, 64)
        self.assertEqual(list(seen[0] or {}), ["x"])

    def test_a_pass_sets_what_it_is_made_with_in_its_own_turn(self):
        """[GEN-048] Set before its turn, it took the VAE and Clip skip from the pass still running."""
        host = self.host()
        turns = []
        host._for_pass = lambda params: turns.append("set")
        host._checkpoint_for = lambda name: "one"
        host._checkpoint = "one"
        host._settings = lambda *_: {"steps": 20}
        host._check_sampling = host._check_mix = lambda *_: None
        host.family = lambda name: None
        host.edit_models = lambda: ["edit"]
        host._edit_only = lambda: {}
        picture, spot = Image.new("RGB", (64, 64)), Image.new("L", (64, 64), 255)

        class Turn(Exception):
            pass

        def run(work):
            self.assertEqual(turns, [])
            raise Turn()

        host._run = run
        with mock.patch.object(engine, "made_for", lambda *_: {"sampler": "", "scheduler": "", "steps": 1, "cfg": 1}):
            for call in (lambda: host.finish(picture, {}, {"scale": 1, "denoise": 0.5}),
                         lambda: host.repaint(picture, spot, {}, {"prompt": "a", "strength": 0.5, "seed": 1}),
                         lambda: host.edit(picture, "a", {"model": "edit", "seed": 1})):
                self.assertRaises(Turn, call)

    def test_changing_a_picture_does_not_change_the_checkpoint(self):
        """[GEN-049] After Change with a model that draws too, the form at "loaded now" drew with that one."""
        host = self.host()
        host._checkpoint = "mine"
        host._for_pass = lambda params: None
        host._settings = lambda *_: {"steps": 1}
        host.family = lambda name: "qwenimage21"
        host.edit_models = lambda: ["edit"]
        host._edit_only = lambda: {}
        host._run = lambda work: work()
        host._picture = lambda *_: Image.new("RGB", (64, 64))

        def pass_over(*_):
            host._checkpoint = "edit"
            return ("vae", "samples")

        host._qwen21_edit = pass_over
        with mock.patch.object(engine, "made_for", lambda *_: {"sampler": "", "scheduler": "", "steps": 1, "cfg": 1}), \
                mock.patch.dict(sys.modules, {"node_helpers": types.ModuleType("node_helpers")}):
            host.edit(Image.new("RGB", (64, 64)), "a", {"model": "edit", "seed": 1})
        self.assertEqual(host._checkpoint, "mine")

    def test_sizes_fit_the_cells_of_the_model(self):
        """[GEN-050] FLUX.2 Klein and Qwen-Image 2.1 have cells of 16 pixels: a side between two was cut."""
        from nyxdiffusion.tools.anatomy import passes

        self.assertEqual(engine.finish_size(832, 1216, 1.3, engine.size_step("flux2klein")), (1088, 1584))
        self.assertEqual(engine.finish_size(832, 1216, 1.3, engine.size_step(None)), (1080, 1584))
        area = np.zeros((1200, 500), bool)
        area[10:1190, 100:300] = True
        piece = passes.crop(np.zeros((1200, 500, 3), np.uint8), area, 1024, 48, step=16)[0]
        self.assertEqual((piece.shape[0] % 16, piece.shape[1] % 16), (0, 0))

    def test_a_repaint_has_the_sampling_options_of_the_picture(self):
        """[GEN-051]"""
        host = self.host()
        host._run = lambda work: work()
        host._for_pass = host._check_sampling = lambda params: None
        host._settings = lambda *_: {}
        seen = []
        host._masked = lambda image, area, prompt, negative, strength, seed, settings, *_, **__: seen.append(settings.get("sampling")) or image
        host.repaint(Image.new("RGB", (64, 64)), Image.new("L", (64, 64), 255), {"sampling": {"cfg_rescale": {}}}, {"prompt": "a", "strength": 0.5, "seed": 1})
        self.assertEqual(seen, [{"cfg_rescale": {}}])

    def test_the_second_models_are_let_go_for_another_station(self):
        """[GEN-052] A checkpoint mixed in once stayed in memory beside the video model."""
        host = self.host()
        host._mixed_with, host._switch_to, host._merge_parts = ("b", 1), ("c", 1, 1), {"d": 1}
        host._let_go_of_seconds()
        self.assertEqual((host._mixed_with, host._switch_to, host._merge_parts), (None, None, {}))

    def test_animas_adapter_is_taken_out_when_the_pass_does_not_begin(self):
        """[GEN-053] A failure between putting it on and the sampling left it in every later picture."""
        host = self.host()
        host._for_pass = lambda params: None
        host._checkpoint_for = lambda name: "one"
        host.family = lambda name: "anima"
        host._mixed = lambda model, mix: model
        host._conditioning = lambda *_, **__: ("model", "vae", "p", "n")
        host._regional = lambda model, positive, negative, *_, **__: (model, positive, negative)
        host._sampling_helpers = lambda: {}
        done = []
        host._like_anima = lambda model, looks, again=False: done.append("on") or model
        host._unlike_anima = lambda model: done.append("off")

        def broken(*_):
            raise RuntimeError("no turbo")

        host._turbo_on = host._layered = broken
        request = {"prompt": "a", "negative": "", "width": 64, "height": 64, "seed": 1, "steps": 1}
        with mock.patch.object(engine.sampling, "apply", lambda model, *_, **__: model):
            for more in ({}, {"transparent": True}):
                with self.assertRaisesRegex(RuntimeError, "no turbo"):
                    host._made(dict(request, **more), dict(request, **more), [{"kind": "character"}], "anima")
        self.assertEqual(done, ["on", "off"] * 2)

    def test_tiles_take_a_latent_with_a_place_for_frames(self):
        """[GEN-054] Anima's latent has five dimensions: its Hires fix in tiles always failed. And a pose
        unit of ControlNet cannot go in tiles, which was not said."""
        import torch

        from nyxdiffusion import tiled

        latent = torch.rand(1, 16, 1, 192, 160)
        self.assertTrue(torch.allclose(tiled.Tiles().run(lambda x, t, **c: x, latent, 0, {}), latent, atol=1e-5))
        self.assertIn("Keep the pose", tiled.conflict({"_controls": [{"type": "pose"}]}))

    def test_a_film_keeps_its_rate(self):
        """[VIDEO-030] Written at a whole rate, its pictures ran away from its sound."""
        from fractions import Fraction

        from nyxdiffusion import video

        self.assertEqual([video.rate_of(one) for one in (24, 12.5, 24000 / 1001.0, 0.2)], [24, Fraction(25, 2), Fraction(24000, 1001), 1])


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
