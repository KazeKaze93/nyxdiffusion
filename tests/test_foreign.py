"""Settings from pictures of other programs (nyxdiffusion.foreign) and from the keys of the A1111
family's line that were only shown: what is read, what is taken, and what is said to be left out."""
import os
import shutil
import sys
import tempfile
import time
import unittest

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import foreign_files as made  # noqa: E402
from nyxdiffusion import file_read, foreign, library  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def others(found):
    return dict((entry["key"], entry["value"]) for entry in found["other"])


class Line(unittest.TestCase):
    def read(self, more="", **rest):
        return file_read.read(made.png({"parameters": made.a1111(more, **rest)}))

    def test_the_noise_the_picture_was_drawn_with(self):
        """[GEN-193] RNG and ENSD were shown among the rest and not taken; a picture that names neither was
        drawn on the card, which only the version tells."""
        self.assertEqual(self.read("RNG: CPU")["settings"]["noise"], {"source": "CPU", "ensd": 0})
        self.assertEqual(self.read("RNG: NV, ENSD: 31337")["settings"]["noise"], {"source": "NV", "ensd": 31337})
        for version in ("v1.10.1", "f2.0.1v1.10.1-previous-1", "v2.0.0-93-ga7a34df1", "neo"):
            self.assertEqual(self.read(version=version)["settings"]["noise"], {"source": "GPU", "ensd": 0}, version)
        for version in ("ComfyUI", "2.1"):  # not known who drew it: not guessed
            self.assertNotIn("noise", self.read(version=version)["settings"], version)
        self.assertEqual(others(self.read("RNG: TPU"))["RNG"], "TPU")

    def test_a_variation_and_a_second_pass(self):
        """[GEN-194] The variation seed, the steps and size of Hires fix, and the strength of a picture from another one."""
        settings = self.read("Variation seed: 99, Variation seed strength: 0.2")["settings"]
        self.assertEqual((settings["variation"], settings["subseed"]), (0.2, 99))
        found = self.read("Denoising strength: 0.4, Hires upscale: 1.5, Hires steps: 12, Hires upscaler: 4x_Example")
        self.assertEqual(found["settings"]["hires"], {"scale": 1.5, "denoise": 0.4, "upscaler": "4x_Example", "steps": 12})
        self.assertEqual(set(others(found)), {"Model hash", "Version"})
        # Without steps of its own it runs as many as the first pass.
        self.assertEqual(self.read("Denoising strength: 0.4, Hires upscale: 2, Hires upscaler: Latent")["settings"]["hires"]["steps"], 20)
        self.assertEqual(self.read("Denoising strength: 0.4, Hires resize: 1024x1152")["settings"]["hires"]["scale"], 2.0)
        self.assertEqual(self.read("Denoising strength: 0.45")["settings"]["denoise"], 0.45)

    def test_settings_of_reforge(self):
        """[GEN-200] The two settings of reForge this program has as sampling options, found in every picture of a real folder."""
        found = self.read("Discard penultimate sigma: True, Skip Early CFG: 0.1")
        self.assertEqual(found["settings"]["options"], {"discardsigma": True, "skipcfg": {"share": 0.1}})
        self.assertNotIn("Skip Early CFG", others(found))
        self.assertEqual(foreign.options_of(found["settings"])["a1111noise"], {"source": "GPU", "ensd": 0})
        self.assertNotIn("options", self.read("Discard penultimate sigma: False, Skip Early CFG: 0")["settings"])

    def test_the_schedule_that_was_not_named(self):
        """[GEN-212] "Automatic", and a line of before 1.9 without a schedule, left the schedule of the page; DPM++ 3M SDE drops a step unsaid."""
        def of(label):
            return file_read.read(next(data for name, data, _ in made.files() if name == label))["settings"]
        self.assertEqual([of(label).get("scheduler") for label in ("automatic", "automatic DDIM", "before 1.9", "before 1.9, Karras", "3M SDE")], ["Normal", "DDIM", "Normal", None, "Karras"])
        self.assertEqual([of(label).get("options") for label in ("automatic", "3M SDE")], [None, {"discardsigma": True}])

    def test_a_line_in_another_order(self):
        """[GEN-209] A last line that does not begin with Steps went into the prompt whole."""
        found = file_read.read(made.png({"parameters": made.TURNED}))
        self.assertEqual((found["words"], found["negative"]), ("a harbour at dawn", "blurry"))
        self.assertEqual([found["settings"].get(key) for key in ("steps", "sampler", "cfg", "seed", "width")], [20, "Euler a", 6.5, 7, 512])
        # Weights read as keys too: reForge takes such a line for settings, here it stays words.
        for words in ("a harbour\n(red hat:1.2), (blue sky:1.1), (old town:1.3)", "a harbour, seed: 5"):
            self.assertEqual(file_read.read(made.png({"parameters": words}))["words"], words)

    def test_a_long_text_is_read_at_once(self):
        """[GEN-215] Looking for settings in a last line that has none took the square of its length: an hour for 1 MiB."""
        begun = time.time()
        found = file_read.read(made.png({"parameters": "a" * 60000}))
        self.assertEqual(len(found["words"]), 60000)
        self.assertLess(time.time() - begun, 30)

    def test_no_text_takes_the_square_of_its_length(self):
        """[GEN-216] A stranger's picture could hold the reading for an hour: a line of settings with a long key that never
        ends, a value of open quotes, LoRAs begun and never ended."""
        for text in ("w\nSteps: 1, " + "x" * 100000, "w\nSteps: 1, " + " -" * 50000, "w\nSteps: 1, Sampler: " + "\"" * 100000,
                     "<lora:" * 16000 + "\nSteps: 1, Seed: 2", "<lora:a" * 14000):
            with self.subTest(text[:20]):
                begun = time.time()
                file_read.read(made.png({"parameters": text}))
                self.assertLess(time.time() - begun, 30)
        # What is read has not changed.
        found = file_read.read(made.png({"parameters": "<lora:a:0.5>, <lora:b\nSteps: 1, a b-c: \"x, y: 1\", Seed: 2"}))
        self.assertEqual(([lora["name"] for lora in found["loras"]], found["settings"]["seed"], others(found)), (["a"], 2, {"a b-c": "x, y: 1"}))

    def test_junk_beside_a_graph(self):
        """[GEN-210] A text of no program in "parameters" hid the ComfyUI graph beside it."""
        found = file_read.read(made.png({"parameters": "junk", "prompt": made.COMFY}))
        self.assertEqual((found["format"], found["words"], found["settings"]["seed"]), ("comfyui", "a harbour at dawn", 7))
        self.assertEqual(others(found)["parameters"], "junk")

    def test_written_and_read_again(self):
        """[GEN-195] A picture made here with a variation and the family's noise says both, in its keys."""
        params = {"prompt": "a", "steps": 20, "seed": 7, "variation": 0.2, "subseed": 99, "sampling": {"a1111noise": {"source": "CPU", "ensd": 5}}}
        settings = file_read.read(made.png({"parameters": library.describe(params, (64, 80))}))["settings"]
        self.assertEqual((settings["variation"], settings["subseed"], settings["noise"]), (0.2, 99, {"source": "CPU", "ensd": 5}))
        self.assertNotIn("RNG", library.describe({"prompt": "a", "steps": 20}, (64, 80)))


class Programs(unittest.TestCase):
    def test_every_program_is_known(self):
        """[GEN-196] SwarmUI's and Fooocus' JSON was read as the words, InvokeAI and NovelAI said nothing."""
        for label, data, program in made.files():
            if program is not None:
                self.assertEqual(file_read.read(data)["format"], program, label)

    def one(self, label):
        return file_read.read(next(data for name, data, _ in made.files() if name == label))

    def test_swarmui(self):
        found = self.one("swarm real")
        self.assertEqual((found["words"], found["negative"], found["exif"]), ("wide shot, photo of a cat", "", "UNICODE little-endian"))
        self.assertEqual(found["settings"], {"width": 1024, "height": 1024, "steps": 20, "cfg": 4.5, "seed": 1, "model": "OfficialStableDiffusion/sd_xl_base_1.0"})
        found = self.one("swarm refined")
        self.assertEqual(found["settings"]["hires"], {"scale": 1.5, "denoise": 0.4, "upscaler": "4x_Example.pth", "steps": 0})
        self.assertEqual(found["settings"]["seed"], 2 ** 64 - 1)
        self.assertNotIn("hires", self.one("swarm another refiner")["settings"])
        self.assertEqual(self.one("swarm loras")["loras"], [{"name": "Glow", "weight": 0.8, "te": 0.5, "file": "looks/Glow"}, {"name": "Ink", "weight": 1.0}])
        part = self.one("swarm lora of a part")
        self.assertEqual((part["loras"], others(part)["loras"]), ([], "Glow"))
        part = self.one("swarm a part")
        self.assertEqual((part["words"], others(part)["prompt"]), ("a harbour", "<segment:face,0.5> a face"))
        self.assertEqual(self.one("swarm by shape")["settings"]["width"], 64)
        self.assertNotIn("width", self.one("swarm by shape, enlarged")["settings"])

    def test_fooocus(self):
        for label in ("fooocus", "fooocus as jpeg"):
            found = self.one(label)
            self.assertEqual(found["words"], "a harbour at dawn, cinematic still a harbour at dawn")
            self.assertEqual(found["negative"], "blurry, ugly")
            self.assertEqual(found["settings"], {"width": 896, "height": 1152, "steps": 30, "cfg": 4.0, "seed": 1234567890123456789, "sampler": "dpmpp_2m_sde_gpu",
                                                 "scheduler": "karras", "model": "harbour_xl", "clipSkip": 2})
            self.assertEqual(found["loras"], [{"name": "Ink", "weight": 0.5}])
            self.assertEqual(others(found)["performance"], "Speed")
        found = self.one("fooocus line")
        self.assertEqual((found["loras"], found["settings"]["scheduler"]), ([{"name": "Ink", "weight": 0.5}, {"name": "Glow", "weight": -1.0}], "karras"))
        self.assertNotIn("noise", found["settings"])

    def test_invokeai(self):
        found = self.one("invoke")
        self.assertEqual((found["words"], found["negative"], found["notes"]), ("a (harbour at dawn:1.3), (boats:1.21)", "(blurry:0.9)", []))
        self.assertEqual((found["settings"]["sampler"], found["settings"]["scheduler"], found["settings"]["model"]), ("dpmpp_2m", "karras", "harbour_xl"))
        self.assertEqual(found["loras"], [{"name": "Ink", "weight": 0.75}])
        found = self.one("invoke two texts")
        self.assertTrue(found["words"].endswith(", oil painting"))
        self.assertEqual((found["notes"], found["settings"]["clipSkip"], found["settings"]["sampler"]), (["two_texts"], 2, "euler_ancestral"))
        self.assertNotIn("scheduler", found["settings"])  # diffusers' own spacing: not guessed
        found = self.one("invoke three")
        self.assertEqual((found["words"], found["notes"], found["settings"]["model"]), ('("a", "b").blend(1, 2)', ["compel"], "old_model"))

    def test_novelai(self):
        for label in ("nai", "nai hidden", "nai hidden as text"):
            found = self.one(label)
            self.assertEqual(found["words"], "(harbour:1.103), (boats:0.952), (dawn:1.3), lamp \\(old\\)", label)
            self.assertEqual((found["settings"]["sampler"], found["settings"]["scheduler"], found["settings"]["cfg"], found["settings"]["seed"]), ("euler_ancestral", "karras", 5.0, 3735928559))
            self.assertTrue(found["raw"].startswith("{"))
        found = self.one("nai 4")
        self.assertEqual((found["words"], others(found)["prompt, character 1"], others(found)["negative, character 1"]), ("(harbour:1.2)", "girl, (hat:1.05)", "boy"))

    def test_the_words_hold_together(self):
        for text in made.WORDS:
            for read in (foreign.nai_words(text), foreign.compel_words(text)[0]):
                self.assertIsInstance(read, str)
        self.assertEqual(foreign.nai_words("3::a 2::b:: c"), "(a :3)(b:2) c")
        self.assertEqual(foreign.nai_words("{open"), "(open:1.05)")
        self.assertEqual(foreign.compel_words("a-b c--, (a (b)++ c)1.2")[0], "a-b (c:0.81), (a (b:1.21) c:1.2)")
        self.assertEqual(foreign.compel_words("<my-emb>, (x)")[0], "embedding:my-emb, x")

    def test_a_graph_with_two_texts_and_a_clip_weight(self):
        """[GEN-197] The two texts of SDXL were joined and it was not said; the CLIP's weight of a LoRA was lost."""
        graph = {"1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "a.safetensors"}},
                 "2": {"class_type": "LoraLoader", "inputs": {"lora_name": "Ink.safetensors", "strength_model": 0.8, "strength_clip": 0.5, "model": ["1", 0], "clip": ["1", 1]}},
                 "3": {"class_type": "CLIPTextEncodeSDXL", "inputs": {"text_g": "a harbour", "text_l": "oil painting"}}, "4": {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
                 "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 64, "height": 64}},
                 "6": {"class_type": "KSampler", "inputs": {"seed": 1, "model": ["2", 0], "positive": ["3", 0], "negative": ["4", 0], "latent_image": ["5", 0]}}}
        found = file_read.read(made.png({"prompt": __import__("json").dumps(graph)}))
        self.assertEqual((found["words"], found["notes"], found["loras"]), ("a harbour, oil painting", ["two_texts"], [{"name": "Ink", "weight": 0.8, "te": 0.5}]))
        self.assertEqual(file_read.params_of_graph(__import__("json").dumps(graph), lambda *_: None, 1000)[1], ["<lora:Ink:0.5:0.8>"])
        graph["3"]["inputs"]["text_l"] = "a harbour"
        self.assertEqual(file_read.read(made.png({"prompt": __import__("json").dumps(graph)}))["notes"], [])


class Noise(unittest.TestCase):
    def test_a_variation_of_a_latent_with_frames(self):
        """[GEN-213] The latent of Anima has frames before its rows: a variation drawn as A1111 does was no number, the picture black."""
        import torch

        from nyxdiffusion import a1111_noise
        flat = a1111_noise.Drawn({"source": "CPU"}, [7], [9], 0.3, device=torch.device("cpu")).first(torch.zeros(1, 16, 24, 16))
        framed = a1111_noise.Drawn({"source": "CPU"}, [7], [9], 0.3, device=torch.device("cpu")).first(torch.zeros(1, 16, 1, 24, 16))
        self.assertFalse(bool(framed.isnan().any()))
        self.assertTrue(torch.equal(flat, framed[:, :, 0]))


class Taken(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), self.root)

    def test_into_the_request(self):
        """[GEN-198] What was read goes into the request in this host's terms; what is not here is said."""
        text = made.a1111("Variation seed: 99, Variation seed strength: 0.2, RNG: CPU, ENSD: 31337, Denoising strength: 0.4, Hires upscale: 1.5, Hires steps: 12, Hires upscaler: Lanczos")
        found = self.works.answer_picture_read(made.png({"parameters": text}))[1]
        self.assertEqual((found["take"]["variation"], found["take"]["subseed"]), (0.2, 99))
        self.assertEqual(found["take"]["sampling"], {"a1111noise": {"source": "CPU", "ensd": 31337}})
        self.assertEqual(found["take_finish"], {"scale": 1.5, "denoise": 0.4, "upscaler": "Lanczos", "hires_steps": 12, "own": ["upscaler", "scale", "denoise"]})
        self.assertTrue(found["host"]["upscaler"])
        found = self.works.answer_picture_read(made.png({"parameters": text.replace("Lanczos", "Latent")}))[1]
        self.assertFalse(found["host"]["upscaler"])
        self.assertNotIn("upscaler", found["take_finish"])

    def test_a_model_by_its_hash_alone(self):
        """[GEN-211] A file with a Model hash and no name of the model: the checkpoint here with that hash is taken."""
        host = FakeHost()
        name = host.models()[0]
        self.works.host = host
        self.works._checkpoint_shas = lambda: lambda one: "0123456789" + "0" * 54 if one == name else "f" * 64
        data = made.png({"parameters": made.a1111().replace(", Model: harbour_xl", "")})
        found = self.works.answer_picture_read(data)[1]
        self.assertEqual((found["host"]["model"]["here"], found["take"].get("model")), (True, name))
        found = self.works.answer_picture_read(made.png({"parameters": made.a1111().replace(", Model: harbour_xl", "").replace("0123456789", "aaaaaaaaaa")}))[1]
        self.assertEqual(found["host"]["model"], {"here": False, "name": "[aaaaaaaaaa]"})
        record = self.works.answer_import(data, "x.png")[1]["picture"]
        self.assertEqual(self.works._host_checkpoint(record["params"]["model"]), None)
        self.assertEqual(self.works._checkpoint_of(record["params"]).name, name)

    def test_into_the_library(self):
        """[GEN-199] A picture of another program comes in with its words and settings, written into the kept file the A1111 way."""
        for label, words in (("swarm loras", "a harbour at dawn, <lora:Glow:0.5:0.8>, <lora:Ink:1>"), ("invoke", "a (harbour at dawn:1.3), (boats:1.21), <lora:Ink:0.75>"),
                             ("fooocus line", "a harbour at dawn, <lora:Ink:0.5>, <lora:Glow:-1>"), ("nai", "(harbour:1.103), (boats:0.952), (dawn:1.3), lamp \\(old\\)")):
            data = next(data for name, data, _ in made.files() if name == label)
            answer = self.works.answer_import(data, "x.png")[1]
            self.assertEqual((answer["request"]["prompt"], answer["read"]), (words, True), label)
            with Image.open(self.works.library.path(answer["picture"]["id"])) as kept:
                self.assertTrue(kept.info["parameters"].startswith("a harbour" if label == "fooocus line" else words), label)
        # The noise and the variation of an A1111 picture come in with it.
        data = made.png({"parameters": made.a1111("Variation seed: 99, Variation seed strength: 0.2, RNG: CPU, ENSD: 31337")})
        request = self.works.answer_import(data, "x.png")[1]["request"]
        self.assertEqual((request["sampling"], request["variation"], request["subseed"]), ({"a1111noise": {"source": "CPU", "ensd": 31337}}, 0.2, 99))

    def test_a_request_with_a_variation(self):
        clean = self.works.clean
        self.assertEqual([clean({"variation": 0.25, "subseed": 5}).get(key) for key in ("variation", "subseed")], [0.25, 5])
        self.assertEqual([clean({"variation": 7, "subseed": -4}).get(key) for key in ("variation", "subseed")], [1.0, -1])
        for odd in ({"variation": 0, "subseed": 5}, {"variation": 0.2}, {"variation": True, "subseed": 5}, {"variation": 0.2, "subseed": 1.5}, {"variation": float("nan"), "subseed": 1}):
            self.assertNotIn("variation", clean(odd), odd)
        request, why = self.works._request_of({"prompt": "a", "variation": 0.2, "subseed": -1})
        self.assertGreaterEqual(request["subseed"], 0, why)


if __name__ == "__main__":
    unittest.main()
