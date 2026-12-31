"""Reading what a picture file says (nyxdiffusion.file_read and POST /picture/read): the A1111
text in PNG and EXIF, ComfyUI graphs by the empty-picture rule, NyxDiffusion's own chunk, and a
route that writes nothing."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

from PIL import Image, PngImagePlugin

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import file_read  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

TEXT = ("1girl, solo, raincoat, <lora:example_style:0.6>, <lora:far_away:1>\n"
        "Negative prompt: lowres, bad anatomy\n"
        "Steps: 25, Sampler: Euler a, Schedule type: Karras, CFG scale: 5, Seed: 1234, Size: 896x1152, "
        "Model hash: 0123abcd, Model: fake-b, Denoising strength: 0.4, Hires upscale: 1.5, "
        "Hires upscaler: 4x_Example, Lora hashes: \"example_style: 1a2b, far_away: 3c4d\", "
        "ADetailer model: face_yolov8s.pt, Version: f2.0")
OTHER_KEYS = ["Model hash", "Lora hashes", "ADetailer model", "Version"]

PACK = ('"name","prompt","negative_prompt","description","category"\r\n'
        '"Outfit_Raincoat","yellow raincoat, hood","","","OUTFIT"\r\n'
        '"Lighting_Neon","neon lights","daylight","","LIGHTING"\r\n')


def png(info=None, size=(64, 80)):
    extra = PngImagePlugin.PngInfo()
    for key, value in (info or {}).items():
        extra.add_text(key, value)
    buffer = io.BytesIO()
    Image.new("RGB", size, (40, 60, 90)).save(buffer, "PNG", pnginfo=extra)
    return buffer.getvalue()


def with_comment(kind, comment, size=(64, 80)):
    """A JPEG or WebP whose EXIF UserComment is `comment` (bytes, charset prefix included)."""
    exif = Image.Exif()
    exif[file_read.EXIF_IFD] = {file_read.USER_COMMENT: comment}
    buffer = io.BytesIO()
    Image.new("RGB", size, (40, 60, 90)).save(buffer, kind, exif=exif.tobytes())
    return buffer.getvalue()


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def simple_graph():
    return {
        "4": node("CheckpointLoaderSimple", ckpt_name="sdxl/fake-b.safetensors"),
        "10": node("LoraLoader", model=["4", 0], clip=["4", 1], lora_name="styles/example_style.safetensors", strength_model=0.7, strength_clip=0.7),
        "11": node("LoraLoader", model=["10", 0], clip=["10", 1], lora_name="gone_lora.safetensors", strength_model=1.0, strength_clip=1.0),
        "5": node("EmptyLatentImage", width=832, height=1216, batch_size=1),
        "6": node("CLIPTextEncode", clip=["11", 1], text="1girl, raincoat"),
        "12": node("CLIPTextEncode", clip=["11", 1], text="night city"),
        "13": node("ConditioningCombine", conditioning_1=["6", 0], conditioning_2=["12", 0]),
        "7": node("CLIPTextEncode", clip=["11", 1], text="lowres"),
        "3": node("KSampler", model=["11", 0], positive=["13", 0], negative=["7", 0], latent_image=["5", 0],
                  seed=99, steps=20, cfg=4.5, sampler_name="euler_ancestral", scheduler="karras", denoise=1.0),
        "8": node("VAEDecode", samples=["3", 0], vae=["4", 2]),
    }


class ReadTest(unittest.TestCase):
    def test_1_an_a1111_png_gives_words_settings_and_the_other_keys(self):
        found = file_read.read(png({"parameters": TEXT}))
        self.assertEqual((found["format"], found["container"]), ("a1111", "png"))
        self.assertTrue(found["words"].startswith("1girl, solo, raincoat"))
        self.assertEqual(found["negative"], "lowres, bad anatomy")
        self.assertEqual(found["settings"], {"width": 896, "height": 1152, "steps": 25, "sampler": "Euler a", "scheduler": "Karras",
                                             "cfg": 5.0, "seed": 1234, "model": "fake-b", "noise": {"source": "GPU", "ensd": 0},
                                             "hires": {"scale": 1.5, "denoise": 0.4, "upscaler": "4x_Example", "steps": 25}})
        self.assertEqual([entry["key"] for entry in found["other"]], OTHER_KEYS)
        self.assertEqual(found["other"][1]["value"], "example_style: 1a2b, far_away: 3c4d")
        self.assertEqual([lora["name"] for lora in found["loras"]], ["example_style", "far_away"])
        self.assertEqual(found["raw"], TEXT)

    def test_2_the_same_text_in_jpeg_and_webp_exif(self):
        first = file_read.read(png({"parameters": TEXT}))
        for kind, comment, how in (("JPEG", b"UNICODE\x00" + TEXT.encode("utf-16-be"), "UNICODE big-endian"),
                                   ("JPEG", b"UNICODE\x00" + TEXT.encode("utf-16-le"), "UNICODE little-endian"),
                                   ("WEBP", b"UNICODE\x00" + TEXT.encode("utf-16-be"), "UNICODE big-endian"),
                                   ("JPEG", b"ASCII\x00\x00\x00" + TEXT.encode("ascii"), "ASCII")):
            found = file_read.read(with_comment(kind, comment))
            self.assertEqual((found["format"], found["container"], found["exif"]), ("a1111", kind.lower(), how))
            for key in ("words", "negative", "settings", "other", "loras"):
                self.assertEqual(found[key], first[key], (kind, how, key))

    def test_3_a_simple_comfyui_graph_with_loras_and_a_combine(self):
        found = file_read.read(png({"prompt": json.dumps(simple_graph()), "workflow": "{}"}))
        self.assertEqual(found["format"], "comfyui")
        self.assertEqual(found["comfy"], {"samplers": 1, "read_from": "3 · KSampler", "why": None})
        self.assertEqual(found["words"], "1girl, raincoat, night city")
        self.assertEqual(found["negative"], "lowres")
        self.assertEqual(found["settings"], {"steps": 20, "cfg": 4.5, "sampler": "euler_ancestral", "scheduler": "karras", "seed": 99,
                                             "width": 832, "height": 1216, "model": "sdxl/fake-b.safetensors"})
        self.assertEqual(found["loras"], [{"name": "example_style", "weight": 0.7, "file": "styles/example_style.safetensors"}, {"name": "gone_lora", "weight": 1.0}])

    def test_4_base_upscale_and_face_passes_read_from_the_first(self):
        graph = simple_graph()
        graph.update({
            "20": node("LatentUpscaleBy", samples=["3", 0], upscale_method="nearest-exact", scale_by=1.5),
            "21": node("KSampler", model=["4", 0], positive=["6", 0], negative=["7", 0], latent_image=["20", 0],
                       seed=5, steps=10, cfg=5, sampler_name="euler", scheduler="normal", denoise=0.4),
            "22": node("VAEEncode", pixels=["8", 0], vae=["4", 2]),
            "23": node("KSamplerAdvanced", model=["4", 0], positive=["6", 0], negative=["7", 0], latent_image=["22", 0],
                       noise_seed=6, steps=8, cfg=5, sampler_name="euler", scheduler="normal"),
        })
        found = file_read.read(png({"prompt": json.dumps(graph)}))
        self.assertEqual(found["comfy"], {"samplers": 3, "read_from": "3 · KSampler", "why": None})
        self.assertEqual((found["settings"]["steps"], found["settings"]["seed"]), (20, 99))

    def test_5_two_samplers_from_an_empty_picture_cannot_be_told(self):
        graph = simple_graph()
        graph["30"] = node("EmptyLatentImage", width=512, height=512, batch_size=1)
        graph["31"] = node("KSampler", model=["4", 0], positive=["6", 0], negative=["7", 0], latent_image=["30", 0],
                           seed=1, steps=10, cfg=5, sampler_name="euler", scheduler="normal", denoise=1.0)
        found = file_read.read(png({"prompt": json.dumps(graph)}))
        self.assertEqual((found["words"], found["negative"], found["settings"]), (None, None, {}))
        self.assertEqual(found["comfy"]["why"], "2 samplers start from an empty picture, so which one made it cannot be told")
        graph = {"1": node("KSampler", latent_image=["2", 0]), "2": node("VAEEncode", pixels=["3", 0])}
        self.assertEqual(file_read.read(png({"prompt": json.dumps(graph)}))["comfy"]["why"], "no sampler starts from an empty picture")

    def test_6_words_from_a_node_that_is_not_plain_text(self):
        graph = simple_graph()
        graph["40"] = node("Context (rgthree)", base_ctx=["41", 0])
        graph["6"] = node("CLIPTextEncode", clip=["11", 1], text=["40", 1])
        found = file_read.read(png({"prompt": json.dumps(graph)}))
        self.assertIsNone(found["words"])
        self.assertEqual(found["negative"], "lowres")
        self.assertEqual(found["comfy"]["why"], "they come from a node that is not plain text (Context (rgthree))")
        self.assertEqual(found["settings"]["steps"], 20)
        # A graph that throws while it is walked says so, never more.
        broken = file_read.read(png({"prompt": json.dumps({"1": node("KSampler", latent_image="x"), "2": "not a node"})}))
        self.assertEqual(broken["format"], "comfyui")
        self.assertIsNotNone(broken["comfy"]["why"])

    def test_7_the_chunk_written_before_the_rename_is_still_read(self):
        kept = json.dumps({"v": 1, "words": "a park", "negative": "blurry"})
        found = file_read.read(png({"parameters": TEXT, "nyxxworks": kept}))
        self.assertEqual((found["format"], found["own_words"], found["own_negative"]), ("nyxdiffusion", "a park", "blurry"))

    def test_8_a_picture_with_no_text(self):
        found = file_read.read(png())
        self.assertEqual((found["format"], found["words"], found["settings"], found["raw"]), ("none", None, {}, None))
        with self.assertRaises(ValueError):
            file_read.read(b"not a picture")


def tree(folder):
    """Every file under a folder with its size and time, and every folder's time."""
    found = []
    for root, folders, files in os.walk(folder):
        found.append((os.path.relpath(root, folder), os.stat(root).st_mtime_ns))
        for name in files:
            path = os.path.join(root, name)
            found.append((os.path.relpath(path, folder), os.path.getsize(path), os.stat(path).st_mtime_ns))
    return sorted(found)


class RouteTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-read-")
        self.data = os.path.join(self.root, "data")
        self.styles = os.path.join(self.root, "styles")
        os.makedirs(self.styles)
        with io.open(os.path.join(self.styles, "demo.csv"), "w", encoding="utf-8-sig", newline="") as handle:
            handle.write(PACK)
        self.works = Works(FakeHost(), self.data, styles=self.styles)

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_a1111_against_this_host(self):
        status, found = self.works.answer_picture_read(png({"parameters": TEXT}), "a.png")
        self.assertEqual(status, 200)
        self.assertEqual(found["host"], {"model": {"here": True, "name": "fake-b"}, "sampler": True, "scheduler": True, "upscaler": False})
        self.assertEqual([(lora["name"], lora["here"]) for lora in found["loras"]], [("example_style", True), ("far_away", False)])
        take = found["take"]
        self.assertEqual((take["steps"], take["cfg"], take["seed"], take["sampler"], take["scheduler"], take["model"]),
                         (25, 5.0, 1234, "Euler a", "Karras", "fake-b"))
        self.assertEqual((take["width"], take["height"]), (896, 1152))
        self.assertTrue(take["prompt"].startswith("1girl"))
        self.assertNotIn("cards", take)
        # A model and a sampler this host does not have are not taken.
        text = TEXT.replace("Model: fake-b", "Model: elsewhere").replace("Sampler: Euler a", "Sampler: Nowhere a")
        found = self.works.answer_picture_read(png({"parameters": text}))[1]
        self.assertEqual((found["host"]["model"], found["host"]["sampler"]), ({"here": False, "name": "elsewhere"}, False))
        self.assertNotIn("model", found["take"])
        self.assertNotIn("sampler", found["take"])
        self.assertEqual(self.works.answer_picture_read(b"nope")[0], 400)

    def test_a1111_text_on_a_comfyui_host(self):
        # ComfyUI lists a model with its ending and calls samplers otherwise; with no table of
        # names of its own yet, the known pairs still say Euler a is euler_ancestral.
        class Comfy(FakeHost):
            def models(self):
                return ["fake-b.safetensors"]

            def samplers(self):
                return ["euler", "euler_ancestral"]

            def schedulers(self):
                return ["normal", "karras"]

            def names(self):
                return {}

        works = Works(Comfy(), os.path.join(self.root, "comfy"), styles=self.styles)
        found = works.answer_picture_read(png({"parameters": TEXT}))[1]
        self.assertEqual(found["host"], {"model": {"here": True, "name": "fake-b"}, "sampler": True, "scheduler": True, "upscaler": False})
        self.assertEqual((found["take"]["model"], found["take"]["sampler"], found["take"]["scheduler"]),
                         ("fake-b.safetensors", "euler_ancestral", "karras"))

    def test_7_a_nyxdiffusion_picture_names_its_words_and_cards(self):
        library = Library(os.path.join(self.root, "elsewhere"))
        library.card_of = self.works.cards.get
        params = {"prompt": "a park, yellow raincoat, hood", "negative": "blurry", "own": {"prompt": "a park", "negative": "blurry"},
                  "cards": [{"source": "demo.csv", "name": "Outfit_Raincoat"}, {"source": "demo.csv", "name": "Lighting_Gone"}],
                  "steps": 20, "seed": 3, "model": "fake-a"}
        # The card no pack has now was in one when the picture was made: its words go along.
        library.card_of = lambda source, name: ({"title": "Gone", "prompt": "old light", "negative": ""} if name == "Lighting_Gone"
                                                else self.works.cards.get(source, name))
        record = library.add(Image.new("RGB", (64, 80)), params, "sheet")
        with io.open(library.path(record["id"]), "rb") as handle:
            data = handle.read()
        status, found = self.works.answer_picture_read(data)
        self.assertEqual((status, found["format"]), (200, "nyxdiffusion"))
        self.assertEqual(found["own_words"], "a park")
        self.assertEqual([(card["name"], card["here"], card["title"]) for card in found["cards"]],
                         [("Outfit_Raincoat", True, "Raincoat"), ("Lighting_Gone", False, "Gone")])
        self.assertEqual(found["take"]["cards"], [{"source": "demo.csv", "name": "Outfit_Raincoat"}])
        self.assertEqual(found["take"]["prompt"], "a park, old light")
        self.assertEqual(found["loose"], ["Gone"])
        # Other tools still read the A1111 text: the full words.
        self.assertTrue(found["words"].startswith("a park, yellow raincoat"))

    def test_9_reading_writes_nothing(self):
        self.works.answer_import(png({"parameters": TEXT}), "first.png")
        before = tree(self.root)
        for data in (png({"parameters": TEXT}), png({"prompt": json.dumps(simple_graph())}), png(), b"junk"):
            self.works.answer_picture_read(data, "x.png")
        self.assertEqual(tree(self.root), before)


if __name__ == "__main__":
    unittest.main()
