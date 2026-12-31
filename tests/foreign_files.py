"""Pictures as SwarmUI, Fooocus, InvokeAI, NovelAI and the A1111 family write them, for the tests of
reading them in both the engine and the server. SWARM_REAL is the text of a real picture of SwarmUI
(docs/images/models/sdxl.jpg of its repository); the others are built by the programs' sources."""
import io
import json
import os
import sys

from PIL import Image, PngImagePlugin

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import foreign  # noqa: E402

SWARM_REAL = json.dumps({"sui_image_params": {
    "prompt": "wide shot, photo of a cat", "model": "OfficialStableDiffusion/sd_xl_base_1.0", "images": 3, "seed": 1, "steps": 20, "cfgscale": 4.5,
    "aspectratio": "1:1", "width": 1024, "height": 1024, "imageformat": "JPG90", "automaticvae": True, "negativeprompt": "", "swarm_version": "0.9.3.1"}}, indent=2)


def swarm(**more):
    given = {"prompt": "a harbour at dawn", "negativeprompt": "blurry", "model": "xl/harbour_xl.safetensors", "seed": 18446744073709551615, "steps": 24, "cfgscale": 6.5,
             "aspectratio": "Custom", "width": 832, "height": 1216, "sampler": "euler_ancestral", "scheduler": "karras", "swarm_version": "0.9.6.4"}
    return json.dumps({"sui_image_params": dict(given, **more), "sui_extra_data": {"date": "2026-01-01", "generation_time": "1.00s"}})


def fooocus(**more):
    given = {"adm_guidance": "(1.5, 0.8, 0.3)", "base_model": "harbour_xl", "base_model_hash": "0123456789", "clip_skip": 2, "full_negative_prompt": ["blurry", "ugly"],
             "full_prompt": ["a harbour at dawn", "cinematic still a harbour at dawn"], "guidance_scale": 4, "lora_combined_1": "Ink : 0.5", "loras": [["Ink", 0.5, "abcdef"]],
             "metadata_scheme": "fooocus", "negative_prompt": "blurry", "performance": "Speed", "prompt": "a harbour at dawn", "prompt_expansion": "", "refiner_model": "None",
             "refiner_switch": 0.5, "resolution": "(896, 1152)", "sampler": "dpmpp_2m_sde_gpu", "scheduler": "karras", "seed": "1234567890123456789", "sharpness": 2,
             "steps": 30, "styles": "['Fooocus V2']", "vae": "Default (model)", "version": "Fooocus v2.5.5"}
    return json.dumps(dict(given, **more))


FOOOCUS_LINE = ("a harbour at dawn\nNegative prompt: blurry\nSteps: 30, Sampler: DPM++ 2M SDE, Seed: 12345, Size: 896x1152, CFG scale: 4, Sharpness: 2, "
                "ADM Guidance: \"(1.5, 0.8, 0.3)\", Base model: harbour_xl, Model hash: 0123456789, Performance: Speed, Scheduler: karras, VAE: Default (model), "
                "Raw prompt: a harbour at dawn, Lora hashes: \"Ink: abcdef\", Lora weights: \"Ink: 0.5, Glow: -1\", Metadata Scheme: a1111, Version: Fooocus v2.5.5")


def invoke(**more):
    given = {"generation_mode": "sdxl_txt2img", "positive_prompt": "a (harbour at dawn)1.3, boats++", "negative_prompt": "blurry-", "positive_style_prompt": "", "negative_style_prompt": "",
             "width": 832, "height": 1216, "seed": 4294967295, "rand_device": "cpu", "cfg_scale": 6.5, "cfg_rescale_multiplier": 0, "steps": 24, "scheduler": "dpmpp_2m_k",
             "model": {"key": "k", "hash": "blake3:1", "name": "harbour_xl", "base": "sdxl", "type": "main"}, "loras": [{"model": {"key": "l", "name": "Ink", "base": "sdxl", "type": "lora"}, "weight": 0.75}],
             "app_version": "5.6.0"}
    return json.dumps(dict(given, **more))


def novelai(**more):
    given = {"prompt": "{{harbour}}, [boats], 1.3::dawn::, lamp (old)", "steps": 28, "height": 1216, "width": 832, "scale": 5.0, "uncond_scale": 0.0, "cfg_rescale": 0.0,
             "seed": 3735928559, "n_samples": 1, "noise_schedule": "karras", "sampler": "k_euler_ancestral", "uc": "blurry", "request_type": "PromptGenerateRequest", "signed_hash": "x"}
    return {"Title": "NovelAI generated image", "Description": given["prompt"], "Software": "NovelAI", "Source": "NovelAI Diffusion V3 1234", "Generation time": "4.2",
            "Comment": json.dumps(dict(given, **more))}


def a1111(more="", version="v1.10.1", steps=20):
    return ("a harbour at dawn\nNegative prompt: blurry\nSteps: %d, Sampler: Euler a, Schedule type: Karras, CFG scale: 6.5, Seed: 7, Size: 512x768, Model hash: 0123456789, "
            "Model: harbour_xl%s, Version: %s" % (steps, ", " + more if more else "", version))


def png(info=None, size=(64, 80), mode="RGB"):
    made, buffer = PngImagePlugin.PngInfo(), io.BytesIO()
    for key, value in (info or {}).items():
        made.add_itxt(key, value)
    Image.new(mode, size, (40, 60, 90, 255)[:len(mode)]).save(buffer, "PNG", pnginfo=made)
    return buffer.getvalue()


def jpeg(text):
    exif, buffer = Image.Exif(), io.BytesIO()
    exif.get_ifd(0x8769)[0x9286] = b"UNICODE\0" + text.encode("utf-16-le")
    Image.new("RGB", (64, 80), (40, 60, 90)).save(buffer, "JPEG", exif=exif.tobytes())
    return buffer.getvalue()


def hidden(text, size=(120, 90), broken=0):
    buffer = io.BytesIO()
    image = foreign.hide(Image.new("RGB", size, (40, 60, 90)), text)
    if broken:
        image = image.copy()
        pixels = image.load()
        for y in range(broken, broken + 20):
            pixels[8, y] = pixels[8, y][:3] + (pixels[8, y][3] ^ 1,)
    image.save(buffer, "PNG")
    return buffer.getvalue()


COMFY = json.dumps({
    "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "harbour_xl.safetensors"}},
    "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "a harbour at dawn", "clip": ["1", 1]}}, "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry", "clip": ["1", 1]}},
    "4": {"class_type": "EmptyLatentImage", "inputs": {"width": 512, "height": 768, "batch_size": 1}},
    "5": {"class_type": "KSampler", "inputs": {"seed": 7, "steps": 20, "cfg": 6.5, "sampler_name": "euler", "scheduler": "karras", "denoise": 1.0, "model": ["1", 0], "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["4", 0]}},
    "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}}, "7": {"class_type": "SaveImage", "inputs": {"images": ["6", 0], "filename_prefix": "x"}}})
TURNED = "a harbour at dawn\nNegative prompt: blurry\nSampler: Euler a, Schedule type: Karras, Steps: 20, CFG scale: 6.5, Seed: 7, Size: 512x768"

WORDS = [  # NovelAI's or InvokeAI's own signs, whole, broken and nested
    "{{{a}}} b, [c], 1.5::d::, {e}:: f (g)", "-1::snow::, a", "{open", "3::a 2::b:: c", "a::b", "20::", "}{", "{" * 80 + "x" + "}" * 80, "1.2.3::a::", "0.5::{a::b}", "лодки {море}", "\\(a\\) {b}",
    "a cat++ on (red mat)1.3, (group), dog-", "a-b c--, (a (b)++ c)1.2", "x (open", "a) b", '("a","b").and()', "(a).blend(1, 2)", "<my-emb>, (x)", "<a b> <c:d>", "well-known (thing)+", "C++ code",
    "(a)1.3abc", "(a)1.", "(a)1234567", "(a)1.1234567", "(a)++++++++++++++++++++++++", "a" + "+" * 25 + ", b", "(a)-b", "(a)--", "((a))1.5", "()1.5", "( )2", "\\", "a\\(b\\)++", "(" * 80 + "x" + ")" * 80,
    "", " ", "(a+ b)0.5 c", "(a)1.05,", "море+ (лодки)1.2",
]


def files():
    """(label, the file, the program it is read as)."""
    made = [
        ("swarm real", jpeg(SWARM_REAL), "swarmui"), ("swarm", png({"parameters": swarm()}), "swarmui"),
        ("swarm refined", png({"parameters": swarm(refinerupscale=1.5, refinercontrolpercentage=0.4, refinerupscalemethod="model-4x_Example.pth", refinermodel="(Use Base)")}), "swarmui"),
        ("swarm another refiner", png({"parameters": swarm(refinerupscale=1.5, refinercontrolpercentage=0.4, refinermodel="other")}), "swarmui"),
        ("swarm by shape", png({"parameters": swarm(aspectratio="1:1", sidelength=768)}), "swarmui"), ("swarm by shape, enlarged", png({"parameters": swarm(aspectratio="1:1", sidelength=768, refinerupscale=2)}), "swarmui"),
        ("swarm raw size", png({"parameters": swarm(rawresolution="640x960")}), "swarmui"),
        ("swarm loras", png({"parameters": swarm(loras=["looks/Glow", "Ink"], loraweights=["0.8", "1"], loratencweights=["0.5", "1"])}), "swarmui"),
        ("swarm loras as text", png({"parameters": swarm(loras="Glow, Ink", loraweights="0.8")}), "swarmui"),
        ("swarm lora of a part", png({"parameters": swarm(loras=["Glow"], loraweights=["0.8"], lorasectionconfinement=["5"])}), "swarmui"),
        ("swarm a part", png({"parameters": swarm(prompt="a harbour <segment:face,0.5> a face")}), "swarmui"),
        ("swarm the rest", png({"parameters": swarm(variationseed=9, variationseedstrength=0.25, clipstopatlayer=-2, vae="x/sdxl_vae.safetensors", initimagecreativity=0.6, fluxguidancescale=3.5, presets=[1, True, None, {"a": 1.5}])}), "swarmui"),
        ("swarm odd", png({"parameters": swarm(prompt=5, seed=-1, steps="x", width=None, cfgscale=True, model={"a": 1}, loras=7, clipstopatlayer="0")}), "swarmui"),
        ("fooocus", png({"parameters": fooocus(), "fooocus_scheme": "fooocus"}), "fooocus"), ("fooocus as jpeg", jpeg(fooocus()), "fooocus"),
        ("fooocus old", png({"parameters": fooocus(loras=[], vae="sdxl_vae.safetensors", lora_combined_2="None : 1", lora_combined_3="Glow : -1.5")}), "fooocus"),
        ("fooocus odd", png({"parameters": fooocus(full_prompt=7, loras=[[1, 2], ["x"], "a", ["None", 1]], resolution=[1, 2], clip_skip=None, base_model=3)}), "fooocus"),
        ("fooocus line", png({"parameters": FOOOCUS_LINE}), "fooocus"),
        ("invoke", png({"invokeai_metadata": invoke()}), "invokeai"),
        ("invoke two texts", png({"invokeai_metadata": invoke(positive_style_prompt="oil painting", scheduler="euler_a", clip_skip=1, strength=0.7, vae={"name": "sdxl_vae"}, guidance=3.5)}), "invokeai"),
        ("invoke three", png({"invokeai_metadata": invoke(positive_prompt='("a", "b").blend(1, 2)', model={"model_name": "old_model", "base_model": "sdxl"}, loras=[{"lora": {"model_name": "Ink"}, "weight": "0.5"}, {"model": {}}, 5])}), "invokeai"),
        ("invoke odd", png({"invokeai_metadata": '{"steps": -4, "seed": NaN, "width": 8.0, "loras": {}, "clip_skip": -1, "a": [[]]}'}), "invokeai"),
        ("nai", png(novelai()), "novelai"), ("nai old schedule", png(novelai(noise_schedule="native", sampler="ddim_v3")), "novelai"),
        ("nai 4", png(novelai(v4_prompt={"caption": {"base_caption": "1.2::harbour::", "char_captions": [{"char_caption": "girl, {hat}", "centers": []}, {"char_caption": ""}, 5]}},
                              v4_negative_prompt={"caption": {"base_caption": "", "char_captions": [{"char_caption": "boy"}]}}, strength=0.5)), "novelai"),
        ("nai odd", png(dict(novelai(), Comment='{"uc": 1, "v4_prompt": [], "steps": true}')), "novelai"),
        ("nai hidden", hidden(json.dumps(dict(novelai(), Comment=json.loads(novelai()["Comment"])))), "novelai"), ("nai hidden as text", hidden(json.dumps(novelai())), "novelai"),
        ("a1111 hidden", hidden(a1111("RNG: CPU")), "a1111"), ("hidden text broken", hidden(a1111(), broken=60), None), ("too small", png(mode="RGBA", size=(8, 8)), "none"),
        ("not NovelAI's", png({"Comment": novelai()["Comment"]}), "none"), ("NovelAI without a comment", png({"Software": "NovelAI", "Comment": "x"}), "none"),
        ("a list", png({"parameters": "[1]"}), "a1111"), ("another object", png({"parameters": '{"a": 1}'}), "a1111"), ("swarm cut", png({"parameters": swarm()[:200]}), "a1111"),
        ("another order", png({"parameters": TURNED}), "a1111"), ("weights on the last line", png({"parameters": "a harbour\n(red hat:1.2), (blue sky:1.1), (old town:1.3)"}), "a1111"),
        ("keys in the negative", png({"parameters": "a harbour\nNegative prompt: Seed: 5, Steps: 3, Size: 4"}), "a1111"),
        ("a hash and no name", png({"parameters": a1111().replace(", Model: harbour_xl", "")}), "a1111"),
        ("junk beside a graph", png({"parameters": "junk", "prompt": COMFY}), "comfyui"), ("words beside a graph that says nothing", png({"parameters": "a harbour", "prompt": '{"1": {"class_type": "Note", "inputs": {}}}'}), "a1111"),
        ("automatic", png({"parameters": a1111().replace("Karras", "Automatic")}), "a1111"), ("automatic DDIM", png({"parameters": a1111().replace("Karras", "Automatic").replace("Euler a", "DDIM")}), "a1111"),
        ("before 1.9", png({"parameters": a1111("", "v1.8.0").replace("Schedule type: Karras, ", "")}), "a1111"), ("before 1.9, Karras", png({"parameters": a1111("", "v1.8.0").replace("Schedule type: Karras, ", "").replace("Euler a", "DPM++ 2M Karras")}), "a1111"),
        ("3M SDE", png({"parameters": a1111().replace("Euler a", "DPM++ 3M SDE")}), "a1111"),
        ("junk beside no graph", png({"parameters": "junk", "prompt": "x"}), "a1111"), ("a line beside a graph", png({"parameters": a1111(), "prompt": COMFY}), "a1111"),
    ]
    lines = {
        "plain": "", "cpu": "RNG: CPU", "nv, ensd": "RNG: NV, ENSD: 31337", "another rng": "RNG: TPU", "variation": "Variation seed: 99, Variation seed strength: 0.2", "variation of nothing": "Variation seed: 99, Variation seed strength: 0",
        "img2img": "Denoising strength: 0.45", "hires": "Denoising strength: 0.4, Hires upscale: 1.5, Hires steps: 12, Hires upscaler: 4x_Example", "hires, its steps": "Denoising strength: 0.4, Hires upscale: 2, Hires upscaler: Latent",
        "hires to a size": "Denoising strength: 0.4, Hires resize: 1024x1152, Hires upscaler: None", "reForge": "Discard penultimate sigma: True, Skip Early CFG: 0.1", "reForge, off": "Discard penultimate sigma: False, Skip Early CFG: 0", "hires alone": "Hires upscale: 2", "junk": "ENSD: x, Hires upscale: 1.x, Denoising strength: -, Variation seed strength: 1, Hires resize: 5",
    }
    made += [("a1111 " + label, png({"parameters": a1111(line)}), "a1111") for label, line in lines.items()]
    made += [("version " + version, png({"parameters": a1111("", version)}), "a1111") for version in ("f2.0.1v1.10.1-previous-1", "v2.0.0-93-ga7a34df1", "neo", "ComfyUI", "2.1")]
    made += [("words of nai %d" % number, png(novelai(prompt=words)), "novelai") for number, words in enumerate(WORDS)]
    made += [("words of invoke %d" % number, png({"invokeai_metadata": invoke(positive_prompt=words)}), "invokeai") for number, words in enumerate(WORDS)]
    return made
