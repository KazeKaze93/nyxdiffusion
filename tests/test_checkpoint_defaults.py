"""A checkpoint's own defaults (model_notes "defaults"): given to the page under the host's name
for it, and followed in finishing where nothing was set by hand."""
import json
import os
import shutil
import struct
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import model_notes  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def safetensors(path, metadata):
    header = json.dumps({"__metadata__": metadata}).encode("utf-8")
    with open(path, "wb") as target:
        target.write(struct.pack("<Q", len(header)) + header)


def wait_for(done, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if done():
            return True
        time.sleep(0.02)
    return False


class CheckpointDefaultsTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        checkpoints = os.path.join(self.root, "checkpoints")
        os.makedirs(os.path.join(checkpoints, "sd"))
        safetensors(os.path.join(checkpoints, "sd", "mine.safetensors"), {})
        safetensors(os.path.join(checkpoints, "other.safetensors"), {})
        finished = self.finished = []

        class Host(FakeHost):
            def models(self):
                # reForge's way of naming them: a folder, a back slash and a hash.
                return ["sd\\mine.safetensors [abc123]", "other.safetensors"]

            def model(self):
                return "sd\\mine.safetensors [abc123]"

            def model_folders(self):
                return {"checkpoints": [checkpoints]}

            def finish(self, image, params, how):
                finished.append(dict(how))
                return FakeHost.finish(self, image, params, how)

        self.works = Works(Host(), os.path.join(self.root, "data"))

    def test_finishing_fields_are_kept_in_a_checkpoints_defaults(self):
        made = model_notes.clean_defaults({"scale": 9, "denoise": 0.333, "upscaler": " Nearest ", "steps": 30})
        self.assertEqual(made, {"scale": 4.0, "denoise": 0.33, "upscaler": "Nearest", "steps": 30})

    def test_the_parts_chosen_for_a_model_are_kept_whole(self):
        """[MODEL-203] A name with its folders is not cut: a name cut short is another file."""
        long = "/".join(["a folder with a long name"] * 5) + "/gemma.safetensors"
        self.assertEqual(model_notes.clean_defaults({"encoders": [" %s " % long, "", 3, "b", "c", "d", "e"], "vae": long}), {"encoders": [long, "b", "c", "d"], "vae": long})
        self.assertEqual(model_notes.clean_defaults({"encoders": "gemma", "vae": " "}), {})

    def test_the_page_gets_them_under_the_hosts_name_and_finishing_follows_them(self):
        status, _ = self.works.answer_model_note({"kind": "checkpoints", "file": "sd/mine.safetensors",
                                                  "defaults": {"steps": 28, "scale": 1.75, "denoise": 0.3, "upscaler": "Nearest"}})
        self.assertEqual(status, 200)
        found = self.works.answer_options()[1]["checkpointDefaults"]
        self.assertEqual(list(found), ["sd\\mine.safetensors [abc123]"])
        self.assertEqual(found["sd\\mine.safetensors [abc123]"]["steps"], 28)
        self.works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        picture = self.works.answer_library()[1]["sheets"][0]["pictures"][0]
        self.assertEqual(picture["params"]["model"], "sd\\mine.safetensors [abc123]")
        # Nothing set by hand: the checkpoint's own way.
        self.works.answer_finish({"ids": [picture["id"]], "how": {"own": [], "detail": False}})
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        self.assertEqual((self.finished[-1]["scale"], self.finished[-1]["denoise"], self.finished[-1]["upscaler"]), (1.75, 0.3, "Nearest"))
        job = self.works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual(self.works.library.get(job["pictures"][0])["params"]["finish"]["scale"], 1.75)
        # The scale set by hand wins; the rest still follows the checkpoint.
        self.works.answer_finish({"ids": [picture["id"]], "how": {"own": ["scale"], "scale": 2.5, "detail": False}})
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        self.assertEqual((self.finished[-1]["scale"], self.finished[-1]["denoise"]), (2.5, 0.3))
        # A checkpoint with no defaults of its own is finished as before.
        self.assertEqual(self.works.finish_for({"scale": 1.5, "own": []}, "other.safetensors"), {"scale": 1.5, "own": []})

    def test_a_checkpoints_line_is_set_in_its_defaults_and_given_to_the_page(self):
        self.assertEqual(model_notes.clean_defaults({"line": "NoobAI", "steps": 20}), {"line": "NoobAI", "steps": 20})
        # A family of one's own is any name, cut to its length; an empty one is none.
        self.assertEqual(model_notes.clean_defaults({"line": "  Something "}), {"line": "Something"})
        self.assertEqual(model_notes.clean_defaults({"line": "x" * 50}), {"line": "x" * 40})
        self.assertEqual(model_notes.clean_defaults({"line": "  "}), {})
        self.assertEqual(self.works.answer_options()[1]["checkpointLines"], {})
        self.works.answer_model_note({"kind": "checkpoints", "file": "sd/mine.safetensors", "defaults": {"line": "NoobAI"}})
        options = self.works.answer_options()[1]
        self.assertEqual(options["checkpointLines"], {"sd\mine.safetensors [abc123]": "NoobAI"})
        self.assertEqual(options["checkpointDefaults"], {"sd\mine.safetensors [abc123]": {"line": "NoobAI"}})
        # Where the note sets none, the checkpoint's files may: Civitai's base model in its sidecar.
        with open(os.path.join(self.root, "checkpoints", "other.json"), "w", encoding="utf-8") as target:
            json.dump({"baseModel": "Pony"}, target)
        self.assertEqual(self.works.checkpoint_lines()["other.safetensors"], "Pony")

    def test_the_page_gets_the_other_names_a_lora_is_called_by(self):
        models = os.path.join(self.root, "models")
        os.makedirs(os.path.join(models, "loras", "styles"))
        safetensors(os.path.join(models, "loras", "styles", "ink_v2.safetensors"), {"ss_output_name": "training_1234"})
        safetensors(os.path.join(models, "loras", "plain.safetensors"), {"ss_output_name": "plain"})
        safetensors(os.path.join(models, "loras", "bare.safetensors"), {})
        works = Works(FakeHost(models=models), os.path.join(self.root, "data2"))
        options = works.answer_options()[1]
        self.assertEqual(options["loras"], ["bare", "ink_v2", "plain"])
        # Only an alias that differs from the file's name, to that name.
        self.assertEqual(options["loraAliases"], {"training_1234": "ink_v2"})
        # Without a folder of models, none.
        self.assertEqual(Works(FakeHost(), os.path.join(self.root, "data3")).answer_options()[1]["loraAliases"], {})


if __name__ == "__main__":
    unittest.main()
