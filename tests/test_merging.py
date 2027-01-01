import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nyxdiffusion import library, merging, turbo  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = next((path for path in (os.path.join(REPO, "app", "core"), os.environ.get("NYXD_COMFY", "")) if path and os.path.isdir(os.path.join(path, "comfy"))), "")
MODELS = ["one.safetensors", "two.safetensors", "three.safetensors"]


def finished(works, job_id):
    """The job once the queue has done it."""
    for _ in range(200):
        job = works.queue.get(job_id)
        if job.state in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("the job did not end")


def header_file(folder, name, keys):
    """A .safetensors file of a header alone, with these tensor names."""
    header = dict((key, {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]}) for key in keys)
    data = json.dumps(header).encode("utf-8")
    path = os.path.join(folder, name)
    with open(path, "wb") as out:
        out.write(struct.pack("<Q", len(data)) + data + b"\0\0")
    return path


class RecipeTest(unittest.TestCase):
    def test_a_weights_block_is_named_as_the_a1111_family_names_it(self):
        for key, block in (("input_blocks.0.0.weight", "IN00"), ("model.diffusion_model.input_blocks.11.0.x", "IN11"),
                           ("diffusion_model.middle_block.2.x", "M00"), ("output_blocks.8.1.proj_out.weight", "OUT08"),
                           ("time_embed.0.weight", "BASE"), ("out.2.bias", "BASE"), ("label_emb.0.0.weight", "BASE")):
            self.assertEqual(merging.block_of(key), block, key)

    def test_the_blocks_of_a_file_in_order(self):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        keys = ["model.diffusion_model.%s" % key for key in ("output_blocks.10.0.w", "input_blocks.2.0.w", "middle_block.1.w", "time_embed.0.w", "output_blocks.2.0.w")]
        path = header_file(folder, "a.safetensors", keys + ["cond_stage_model.transformer.x", "first_stage_model.y"])
        self.assertEqual(merging.blocks_of(path), ["BASE", "IN02", "M00", "OUT02", "OUT10"])
        # A model of another kind, with no such blocks: merged as a whole.
        self.assertEqual(merging.blocks_of(header_file(folder, "b.safetensors", ["model.diffusion_model.blocks.0.w"])), [])
        self.assertEqual(merging.blocks_of(os.path.join(folder, "none.safetensors")), [])

    def test_a_recipe_is_cleaned(self):
        found = merging.clean({"a": "one.safetensors", "b": "two.safetensors", "c": "three.safetensors", "ratio": 0.3,
                               "blocks": {"IN04": 0, "OUT01": 1}, "clip": 0.25, "loras": [{"name": "style", "weight": 0.8}]}, MODELS, ["style"])
        self.assertEqual(found, {"a": "one.safetensors", "b": "two.safetensors", "c": "", "method": "sum", "ratio": 0.3,
                                 "blocks": {"IN04": 0.0, "OUT01": 1.0}, "clip": 0.25, "loras": [{"name": "style", "weight": 0.8}]})
        self.assertEqual(merging.ratio_of("input_blocks.4.1.x", found), 0.0)
        self.assertEqual(merging.ratio_of("input_blocks.5.1.x", found), 0.3)
        difference = merging.clean({"a": "one.safetensors", "b": "two.safetensors", "c": "three.safetensors", "method": "difference"}, MODELS)
        self.assertEqual((difference["c"], difference["ratio"], difference["clip"]), ("three.safetensors", 0.5, 0.0))
        # LoRAs baked into the first checkpoint alone.
        alone = merging.clean({"a": "one.safetensors", "loras": [{"name": "style"}]}, MODELS, ["style"])
        self.assertEqual((alone["b"], alone["loras"]), ("", [{"name": "style", "weight": 1.0}]))

    def test_a_recipe_that_cannot_be_made_is_refused_with_its_reason(self):
        good = {"a": "one.safetensors", "b": "two.safetensors"}
        for wrong, said in (({"method": "average"}, "weighted sum"), ({"b": ""}, "second"), ({"b": "gone.safetensors"}, "not here"),
                            ({"b": "one.safetensors"}, "different"), ({"method": "difference"}, "third"), ({"ratio": 1.5}, "share"),
                            ({"ratio": True}, "share"), ({"ratio": float("nan")}, "share"), ({"ratio": float("inf")}, "share"),
                            ({"a": 5}, "could not be read"), ({"blocks": [1]}, "could not be read"),
                            ({"blocks": dict(("IN%02d" % at, 0.5) for at in range(41))}, "could not be read"), ({"loras": "style"}, "At most"),
                            ({"loras": ["style"]}, "could not be read"), ({"loras": [{"name": "style", "weight": float("nan")}]}, "weight"), ({"blocks": {"IN99X": 0.5}}, "no block"), ({"blocks": {"OUT01": -0.1}}, "share"),
                            ({"clip": "half"}, "text encoder"), ({"loras": [{"name": "gone"}]}, "not here"),
                            ({"loras": [{"name": "style", "weight": 3}]}, "weight"), ({"loras": [{"name": "style"}] * 9}, "At most")):
            with self.assertRaises(merging.Refused) as caught:
                merging.clean(dict(good, **wrong), MODELS, ["style"])
            self.assertIn(said, str(caught.exception), wrong)
        with self.assertRaises(merging.Refused):
            merging.clean("one and two", MODELS)

    def test_names_and_ranks(self):
        self.assertEqual(merging.clean_name("  my merge.safetensors "), "my merge")
        for wrong in ("", "a/b", "a\\b", "con:", ".", None, "x" * 81, "con", "NUL", "Com1.v2", "lpt9", "a\nb", "end.", ".safetensors", 5, ["a"]):
            with self.assertRaises(merging.Refused):
                merging.clean_name(wrong)
        self.assertEqual(merging.clean_rank(None), merging.RANK)
        self.assertEqual(merging.clean_rank(64), 64)
        for wrong in (2, 512, 32.0, True):
            with self.assertRaises(merging.Refused):
                merging.clean_rank(wrong)

    def test_the_note_says_how_it_was_made(self):
        recipe = merging.clean({"a": "sub\\one.safetensors", "b": "two.safetensors", "ratio": 0.3, "blocks": {"IN00": 0}, "clip": 0.5,
                                "loras": [{"name": "style", "weight": 0.7}]}, ["sub\\one.safetensors", "two.safetensors"])
        said = merging.describe(recipe)
        for part in ("one at 70%", "two at 30%", "1 blocks", "text encoder at 50%", "style at 0.7"):
            self.assertIn(part, said)
        self.assertIn("the difference of two and three", merging.describe(
            merging.clean({"a": "one.safetensors", "b": "two.safetensors", "c": "three.safetensors", "method": "difference"}, MODELS)))
        note = merging.note(recipe, {})
        self.assertEqual((note["description"], note["nyxdiffusion"]["merge"]), (said, recipe))
        meta = merging.metadata(recipe)
        self.assertEqual(json.loads(meta["nyxdiffusion.merge"]), recipe)
        self.assertEqual(json.loads(meta["sd_merge_recipe"])["recipe"], recipe)
        self.assertEqual(merging.extracted_note("a.safetensors", "b.safetensors", 32)["nyxdiffusion"]["extracted"]["rank"], 32)

    def test_turbo_is_not_used_on_a_merge_not_saved(self):
        self.assertEqual(turbo.why_not({"width": 1024, "height": 1024, "merge": {"a": "x"}}), "Not on a merge that is not saved yet.")


class MergingHost(FakeHost):
    def __init__(self, folder):
        FakeHost.__init__(self)
        self.folder = folder
        self.saved = []

    def models(self):
        return list(MODELS)

    def merges(self):
        return True

    def merge_blocks(self, name):
        return ["BASE", "IN00", "M00", "OUT00"]

    def merge_source(self, name):
        path = os.path.join(self.folder, "models", name)
        return path if os.path.isfile(path) else ""

    def merge_path(self, kind, name, near, folder=merging.SUBFOLDER):
        return os.path.join(self.folder, kind, *(folder.split("/") if folder else []), name + ".safetensors")

    def save_merge(self, recipe, name, stopped, folder=merging.SUBFOLDER, precision=""):
        path = self.merge_path("checkpoints", name, recipe["a"], folder)
        self.precision = precision
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "wb").close()
        self.saved.append((recipe, name))
        return path

    def extract_lora(self, tuned, base, rank, name, stopped, folder=merging.SUBFOLDER):
        path = self.merge_path("loras", name, tuned, folder)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "wb").close()
        return path


class MergeRoutesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)

    def works(self, host):
        return Works(host, os.path.join(self.folder, "data"))

    def test_a_host_that_cannot_merge_says_so(self):
        works = self.works(FakeHost())
        status, said = works.answer_sheet({"request": {"prompt": "a lake", "merge": {"a": "fake-a", "b": "fake-b"}}})
        self.assertEqual(status, 400)
        self.assertIn("cannot merge", said["error"])
        self.assertEqual(works.answer_merge_save({"merge": {"a": "fake-a", "b": "fake-b"}, "name": "x"})[0], 400)
        self.assertEqual(works.answer_merge_extract({"tuned": "fake-a", "base": "fake-b", "name": "x"})[0], 400)
        self.assertNotIn("merge", works.clean({"prompt": "a lake", "merge": {"a": "fake-a", "b": "fake-b"}}))
        self.assertFalse(works.answer_options()[1]["merge"]["can"])

    def test_a_trial_sheet_carries_the_recipe_on_its_first_checkpoint(self):
        works = self.works(MergingHost(self.folder))
        request = works.clean({"prompt": "a lake", "model": "three.safetensors", "mix": {"model": "two.safetensors", "ratio": 0.5},
                               "merge": {"a": "one.safetensors", "b": "two.safetensors", "ratio": 0.4}})
        self.assertEqual((request["model"], request["merge"]["ratio"]), ("one.safetensors", 0.4))
        self.assertNotIn("mix", request)
        status, said = works.answer_sheet({"request": {"prompt": "a lake", "merge": {"a": "one.safetensors", "b": "one.safetensors"}}})
        self.assertEqual((status, said["error"]), (400, "Choose different checkpoints."))
        status, said = works.answer_sheet({"request": {"prompt": "a lake", "merge": {"a": "one.safetensors", "b": "two.safetensors"}}})
        self.assertEqual(status, 200)
        self.assertEqual(finished(works, said["job"]["id"]).request["merge"]["b"], "two.safetensors")
        self.assertEqual(works.answer_merge_blocks({"model": "one.safetensors"}), (200, {"blocks": ["BASE", "IN00", "M00", "OUT00"]}))
        self.assertEqual(works.answer_merge_blocks({"model": "gone.safetensors"})[0], 404)

    def test_model_043_a_trial_never_becomes_the_form(self):
        # [MODEL-043] The merge that was tried stayed in settings.json, and every batch after a restart was made on it.
        works = self.works(MergingHost(self.folder))
        works.answer_sheet({"request": {"prompt": "a lake", "model": "three.safetensors", "steps": 11}})
        status, said = works.answer_sheet({"request": {"prompt": "a trial", "merge": {"a": "one.safetensors", "b": "two.safetensors"}}})
        self.assertEqual(status, 200)
        self.assertIn("merge", finished(works, said["job"]["id"]).request)
        settings = self.works(MergingHost(self.folder)).answer_options()[1]["settings"]
        self.assertNotIn("merge", settings)
        self.assertEqual((settings["model"], settings["prompt"], settings["steps"]), ("three.safetensors", "a lake", 11))
        # One that an older version wrote is let go of as it is read.
        path = os.path.join(self.folder, "data", "settings.json")
        with open(path, encoding="utf-8") as source:
            kept = json.load(source)
        kept.update(merge={"a": "one.safetensors", "b": "two.safetensors"}, model="three.safetensors")
        with open(path, "w", encoding="utf-8") as out:
            json.dump(kept, out)
        settings = self.works(MergingHost(self.folder)).settings()
        self.assertNotIn("merge", settings)
        self.assertEqual(settings["model"], "three.safetensors")

    def test_model_044_a_picture_says_the_merge_it_was_made_on(self):
        # [MODEL-044] The text of the picture named the first checkpoint alone.
        host = MergingHost(self.folder)
        host.loras = lambda: ["fake-lora"]
        works = self.works(host)
        status, said = works.answer_sheet({"request": {"prompt": "a lake", "count": 1, "merge": {
            "a": "one.safetensors", "b": "two.safetensors", "ratio": 0.3, "clip": 0.5, "loras": [{"name": "fake-lora", "weight": 0.7}]}}})
        self.assertEqual(status, 200, said)
        job = finished(works, said["job"]["id"])
        record = works.library.get(job.pictures[0] if isinstance(job.pictures[0], str) else job.pictures[0]["id"])
        text = library.describe(record["params"], (64, 64))
        other = []
        self.assertEqual(library.read_parameters(text, other)["model"], "one.safetensors")
        self.assertEqual(other, [{"key": "Merge", "value": "one 70% + two 30%; Text encoder: 50%; LoRAs baked in: fake-lora 0.7"}])
        self.assertNotIn("Merge", library.describe({"prompt": "a lake", "model": "one.safetensors"}, (64, 64)))
        recipe = merging.clean({"a": "one.safetensors", "b": "two.safetensors", "c": "three.safetensors", "method": "difference", "blocks": {"M00": 1}}, MODELS)
        self.assertEqual(merging.short(recipe), "one + 50% (two - three); By blocks")

    def test_model_045_a_v_prediction_checkpoint_is_told_from_the_others(self):
        # [MODEL-045] An eps and a v-pred checkpoint of one kind were merged without a word.
        folder = os.path.join(self.folder, "models")
        os.makedirs(folder)
        header_file(folder, "one.safetensors", ["model.diffusion_model.out.b.weight"])
        header_file(folder, "two.safetensors", ["model.diffusion_model.out.b.weight", "v_pred"])
        with open(os.path.join(folder, "three.safetensors"), "wb") as out:
            out.write(b"no header")
        files = self.works(MergingHost(self.folder)).answer_merge_about({"models": MODELS})[1]["files"]
        self.assertEqual([files[name].get("v") for name in MODELS], [False, True, None])

    def test_what_is_known_before_it_is_written(self):
        os.makedirs(os.path.join(self.folder, "models"))
        header = {"__metadata__": {"x": "y"},
                  "model.diffusion_model.input_blocks.1.a.weight": {"dtype": "F16", "shape": [320, 640], "data_offsets": [0, 0]},
                  "model.diffusion_model.out.b.weight": {"dtype": "F16", "shape": [4, 320, 3, 3], "data_offsets": [0, 0]},
                  "model.diffusion_model.out.b.bias": {"dtype": "F32", "shape": [4], "data_offsets": [0, 0]},
                  "first_stage_model.x.weight": {"dtype": "F32", "shape": [9000, 9000], "data_offsets": [0, 0]}}
        data = json.dumps(header).encode("utf-8")
        with open(os.path.join(self.folder, "models", "one.safetensors"), "wb") as out:
            out.write(struct.pack("<Q", len(data)) + data)
        with open(os.path.join(self.folder, "models", "two.safetensors"), "wb") as out:
            out.write(b"no header")
        works = self.works(MergingHost(self.folder))
        status, said = works.answer_merge_about({"models": ["one.safetensors", "two.safetensors", "gone.safetensors", 5], "name": "mine"})
        self.assertEqual(status, 200)
        one = said["files"]["one.safetensors"]
        self.assertEqual((one["size"], one["precision"]), (len(data) + 8, "f16"))
        # Both halves of each layer, never of more ranks than the layer has; not the VAE's.
        self.assertEqual(one["loraSizes"]["32"], (32 * (320 + 640) + 4 * (4 + 2880)) * 2)
        self.assertEqual(said["files"]["two.safetensors"], {"size": 9, "precision": "", "v": None, "loraSizes": {}})
        self.assertEqual(sorted(said["files"]), ["one.safetensors", "two.safetensors"])
        self.assertEqual(said["folder"], os.path.join(self.folder, "checkpoints", merging.SUBFOLDER))
        self.assertGreater(said["free"], 0)
        self.assertFalse(said["taken"])
        os.makedirs(said["folder"])
        open(os.path.join(said["folder"], "mine.safetensors"), "wb").close()
        self.assertTrue(works.answer_merge_about({"models": ["one.safetensors"], "name": "mine"})[1]["taken"])
        self.assertFalse(works.answer_merge_about({"models": ["one.safetensors"], "name": "a/b"})[1]["taken"])
        self.assertIn("loras", works.answer_merge_about({"kind": "loras", "models": "one"})[1]["folder"])
        self.assertEqual(self.works(FakeHost()).answer_merge_about({})[1], {"files": {}, "folder": "", "folders": [], "free": None, "taken": False})

    def test_a_merge_is_saved_with_its_note_and_never_over_another_file(self):
        host = MergingHost(self.folder)
        works = self.works(host)
        self.assertEqual(works.answer_merge_save({"merge": {"a": "one.safetensors", "b": "two.safetensors"}, "name": "a/b"})[0], 400)
        status, said = works.answer_merge_save({"merge": {"a": "one.safetensors", "b": "two.safetensors", "ratio": 0.3}, "name": "mine"})
        self.assertEqual((status, said["file"]), (200, merging.SUBFOLDER + os.sep + "mine.safetensors"))
        job = finished(works, said["job"]["id"])
        self.assertEqual((job.state, job.error), ("done", ""))
        self.assertEqual(job.notes, {"file": merging.SUBFOLDER + os.sep + "mine.safetensors", "kind": "checkpoints"})
        with open(os.path.join(self.folder, "checkpoints", merging.SUBFOLDER, "mine.json"), encoding="utf-8") as source:
            note = json.load(source)
        self.assertIn("one at 70% and two at 30%", note["description"])
        status, said = works.answer_merge_save({"merge": {"a": "one.safetensors", "b": "two.safetensors"}, "name": "mine"})
        self.assertEqual(status, 400)
        self.assertIn("already", said["error"])

    def test_model_026_nothing_that_is_there_or_on_its_way_is_written_over(self):
        """[MODEL-026] Two merges of one name could wait side by side, and the second took the file
        of the first; one beside `mine.ckpt` took its description."""
        host = MergingHost(self.folder)
        works = self.works(host)
        going, wait = threading.Event(), threading.Event()
        save = host.save_merge

        def slow(*given):
            going.set()
            wait.wait(60)
            return save(*given)

        host.save_merge = slow
        self.addCleanup(wait.set)
        body = {"merge": {"a": "one.safetensors", "b": "two.safetensors"}, "name": "mine"}
        first = works.answer_merge_save(body)[1]
        self.assertTrue(going.wait(60))
        for name in ("mine", "MINE") if os.name == "nt" else ("mine",):
            status, said = works.answer_merge_save(dict(body, name=name))
            self.assertEqual(status, 400, name)
            self.assertIn("already", said["error"])
            self.assertTrue(works.answer_merge_about({"name": name})[1]["taken"])
        second = works.answer_merge_save(dict(body, name="other"))[1]
        # A LoRA of that name is a file of its own.
        third = works.answer_merge_extract({"tuned": "one.safetensors", "base": "two.safetensors", "name": "mine"})
        self.assertEqual(third[0], 200)
        works.queue.cancel(second["job"]["id"])
        # The one given up leaves its name free.
        fourth = works.answer_merge_save(dict(body, name="other"))
        self.assertEqual(fourth[0], 200)
        wait.set()
        self.assertEqual([finished(works, one["job"]["id"]).state for one in (first, second, third[1], fourth[1])], ["done", "cancelled", "done", "done"])
        there = os.path.join(self.folder, "checkpoints", merging.SUBFOLDER)
        with open(os.path.join(there, "theirs.ckpt"), "wb"), open(os.path.join(there, "theirs.json"), "w") as note:
            note.write("{}")
        self.assertIn("already", works.answer_merge_save(dict(body, name="theirs"))[1]["error"])
        with open(os.path.join(there, "theirs.json")) as note:
            self.assertEqual(note.read(), "{}")

    def test_model_026_a_file_that_came_while_the_merge_was_made_stays(self):
        """[MODEL-026] The name was looked at when the merge was asked for, not when it was written."""
        part, path = os.path.join(self.folder, "new.safetensors.part"), os.path.join(self.folder, "new.safetensors")
        for file, words in ((part, "merge"), (path, "theirs")):
            with open(file, "w") as out:
                out.write(words)
        with self.assertRaises(RuntimeError) as caught:
            merging.put(part, path)
        self.assertIn("already", str(caught.exception))
        with open(path) as source:
            self.assertEqual(source.read(), "theirs")
        os.remove(path)
        merging.put(part, path)
        with open(path) as source:
            self.assertEqual(source.read(), "merge")

    def test_a_merge_that_fails_or_is_stopped_leaves_no_note(self):
        host = MergingHost(self.folder)
        works = self.works(host)

        def fails(*_given):
            raise RuntimeError("No room.")

        host.save_merge = fails
        job = finished(works, works.answer_merge_save({"merge": {"a": "one.safetensors", "b": "two.safetensors"}, "name": "mine"})[1]["job"]["id"])
        self.assertEqual((job.state, job.error, job.notes), ("failed", "No room.", {}))
        self.assertFalse(os.path.exists(os.path.join(self.folder, "checkpoints", merging.SUBFOLDER, "mine.json")))

    def test_a_merge_goes_to_a_folder_of_the_models_and_in_a_precision(self):
        host = MergingHost(self.folder)
        works = self.works(host)
        os.makedirs(os.path.join(self.folder, "checkpoints", "SDXL", "mine", "deep", "deeper"))
        os.makedirs(os.path.join(self.folder, "checkpoints", ".cache"))
        said = works.answer_merge_about({"models": [], "name": "x", "folder": "SDXL/mine"})[1]
        self.assertEqual(said["folders"], [merging.SUBFOLDER, "", "SDXL", "SDXL/mine", "SDXL/mine/deep"])
        self.assertEqual(said["folder"], os.path.join(self.folder, "checkpoints", "SDXL", "mine"))
        recipe = {"a": "one.safetensors", "b": "two.safetensors"}
        for wrong in ("..", "SDXL/../..", "C:/x", "nowhere", 5):
            self.assertEqual(works.answer_merge_save({"merge": recipe, "name": "x", "folder": wrong})[0], 400, wrong)
        self.assertEqual(works.answer_merge_save({"merge": recipe, "name": "x", "precision": "int3"})[0], 400)
        status, answer = works.answer_merge_save({"merge": recipe, "name": "x", "folder": "SDXL/mine", "precision": "fp16"})
        self.assertEqual((status, answer["file"]), (200, os.sep.join(["SDXL", "mine", "x.safetensors"])))
        self.assertEqual(finished(works, answer["job"]["id"]).notes["file"], answer["file"])
        self.assertEqual(host.precision, "fp16")
        self.assertTrue(os.path.exists(os.path.join(self.folder, "checkpoints", "SDXL", "mine", "x.json")))
        status, answer = works.answer_merge_save({"merge": recipe, "name": "y", "folder": ""})
        self.assertEqual((status, answer["file"]), (200, "y.safetensors"))

    def test_the_numbers_in_a_precision_all_but_the_vae(self):
        try:
            import torch
        except ImportError:
            self.skipTest("torch is not here")
        given = {"model.diffusion_model.a": torch.ones(2, dtype=torch.float32), "first_stage_model.a": torch.ones(2, dtype=torch.float32),
                 "v_pred": torch.tensor([]), "ids": torch.ones(2, dtype=torch.int64)}
        made = merging.in_precision(given, "fp16")
        self.assertEqual([made[key].dtype for key in given], [torch.float16, torch.float32, torch.float32, torch.int64])
        self.assertIs(merging.in_precision(given, ""), given)

    def test_model_024_weights_mixed_as_they_are_written_are_mixed_and_in_the_precision(self):
        """[MODEL-024] ComfyUI's lazy weights: .to() mixes them whatever it is asked for, and everything
        else is done to the weight from before the merge. Saving a merged SDXL failed on them."""
        try:
            import torch
        except ImportError:
            self.skipTest("torch is not here")

        class Lazy(torch.nn.Parameter):
            def __new__(cls, tensor):
                return super().__new__(cls, tensor)

            @property
            def device(self):
                return ("comfy-lazy-caster", 0)

            def to(self, *args, **kwargs):
                return self.detach().as_subclass(torch.Tensor) + 1

        class Clip:
            def clone(self):
                return Clip()

            def state_dict_for_saving(self):
                return {"a": Lazy(torch.ones(2, 3)), "words": "as they are"}

        made = merging.in_precision({"a": Lazy(torch.ones(2)), "b": Lazy(torch.ones(2, dtype=torch.float16))}, "fp16")
        self.assertEqual((made["a"].dtype, made["a"].tolist()), (torch.float16, [2, 2]))
        self.assertIsInstance(made["b"], Lazy)  # of that kind already: mixed while the file is written
        clip = Clip()
        said = merging.mixed_encoder(clip).state_dict_for_saving()
        self.assertEqual((said["a"].transpose(0, 1).tolist(), said["words"]), ([[2, 2]] * 3, "as they are"))
        self.assertEqual(said["a"].device, torch.device("cpu"))
        self.assertIsInstance(clip.state_dict_for_saving()["a"], Lazy)  # the encoder in use is not touched

    @unittest.skipUnless(CORE, "needs ComfyUI's core")
    def test_model_247_the_file_has_the_numbers_it_is_drawn_with(self):
        """[MODEL-247] What the core gives for a file: mixed in fp16 the smallest numbers were lost, a file in
        fp32 had no more in it than the model, and a layer mixed as the model was loaded was mixed twice."""
        code = """
            import sys
            sys.argv = ["x", "--cpu"]
            sys.path[:0] = [%r, %r]
            import comfy.options; comfy.options.enable_args_parsing()
            import torch, collections, comfy.lora, comfy.model_management, comfy.model_patcher, comfy.ops
            from nyxdiffusion import merging
            comfy.model_management.lora_compute_dtype = lambda device: torch.float16  # as on a card
            cpu, bf16 = torch.device("cpu"), torch.bfloat16
            class Whole(torch.nn.Module):
                def __init__(self):
                    super().__init__()
                    self.a = comfy.ops.manual_cast.Linear(8, 8, bias=False, dtype=bf16)
                    self.b = comfy.ops.manual_cast.Linear(8, 8, bias=False, dtype=bf16)
            class Dynamic(comfy.model_patcher.ModelPatcher):
                def is_dynamic(self):
                    return True
            torch.manual_seed(1)
            was, up, down = torch.randn(8, 8).to(bf16), torch.randn(8, 2).to(bf16) * 0.01, torch.randn(2, 8).to(bf16)
            was[0] = 1.2345e-7; up[0] = 0
            def model(kind):
                whole = Whole()
                whole.a.weight.data, whole.b.weight.data = was.clone(), was.clone()
                made = kind(whole, cpu, cpu)
                made.add_patches({k: v for k, v in comfy.lora.load_lora({"x.lora_A.weight": down, "x.lora_B.weight": up}, {"x": "a.weight"}).items()})
                made.add_patches({"b.weight": ("diff", (torch.ones(8, 8),))})
                return made
            def loaded(made):  # a small layer: ComfyUI mixes it as the model is loaded
                made.backup["b.weight"] = collections.namedtuple("Dimension", ["weight", "inplace_update"])(was.clone(), False)
                made.model.b.weight.data = (was.float() + 1).to(bf16)
                return made
            def file(made):
                return {k: v.to("cpu") for k, v in made.model_state_dict_for_saving().items()}
            full = was.float() + up.float() @ down.float()
            plain = loaded(model(Dynamic))
            core, same, wide = file(plain), file(merging.as_drawn(plain)), file(merging.as_drawn(plain, "fp32"))
            drawn = comfy.model_patcher.LowVramPatch("a.weight", plain.patches)(was.clone())
            b = was.float() + 1
            print("CORE", torch.equal(core["a.weight"][0], was[0]), torch.allclose(core["b.weight"].float(), b, atol=0.02))
            print("OURS", torch.equal(same["a.weight"], drawn), torch.equal(same["a.weight"][0], was[0]), torch.equal(same["b.weight"], b.to(bf16)), same["a.weight"].dtype)
            print("WIDE", torch.equal(wide["a.weight"], full), torch.equal(wide["b.weight"], b), wide["a.weight"].dtype)
            still = model(comfy.model_patcher.ModelPatcher)
            print("STILL", torch.equal(file(still)["a.weight"], file(merging.as_drawn(still))["a.weight"]), torch.equal(plain.model.a.weight, was))
        """ % (CORE, REPO)
        done = subprocess.run([sys.executable, "-c", textwrap.dedent(code)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=300)
        said = dict(line.split(" ", 1) for line in done.stdout.splitlines() if line.split(" ")[0] in ("CORE", "OURS", "WIDE", "STILL"))
        self.assertEqual(said, {"CORE": "False False", "OURS": "True True True torch.bfloat16", "WIDE": "True True torch.float32", "STILL": "True True"}, done.stderr[-3000:])

    def test_a_lora_is_taken_out_of_two_different_checkpoints(self):
        works = self.works(MergingHost(self.folder))
        for body, said in (({"base": "two.safetensors", "name": "x"}, "trained on"), ({"tuned": "one.safetensors", "base": "one.safetensors", "name": "x"}, "different"),
                           ({"tuned": "one.safetensors", "base": "gone.safetensors", "name": "x"}, "not here"),
                           ({"tuned": "one.safetensors", "base": "two.safetensors", "rank": 1000, "name": "x"}, "rank")):
            status, answer = works.answer_merge_extract(body)
            self.assertEqual(status, 400)
            self.assertIn(said, answer["error"])
        status, said = works.answer_merge_extract({"tuned": "one.safetensors", "base": "two.safetensors", "rank": 64, "name": "learned"})
        self.assertEqual(status, 200)
        job = finished(works, said["job"]["id"])
        self.assertEqual((job.state, job.notes["kind"]), ("done", "loras"))
        with open(os.path.join(self.folder, "loras", merging.SUBFOLDER, "learned.json"), encoding="utf-8") as source:
            self.assertEqual(json.load(source)["nyxdiffusion"]["extracted"], {"tuned": "one.safetensors", "base": "two.safetensors", "rank": 64})


if __name__ == "__main__":
    unittest.main()
