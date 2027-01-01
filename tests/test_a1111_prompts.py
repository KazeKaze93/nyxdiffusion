"""The A1111 family's prompt read as that family reads it: a LoRA's two weights and its ranks, lyco,
embeddings among weights and BREAK, AND."""
import os
import subprocess
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(REPO, "app", "core")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

from core_script import skip_without_a_package  # noqa: E402
from nyxdiffusion import axes, comfy as engine, lora_names, lora_steps, masked_lora, prompt_syntax, video  # noqa: E402

try:
    import torch
except ImportError:
    torch = None


def read(text):
    return [(name, getattr(weight, "te", None), float(weight), getattr(weight, "rank", None)) for name, weight in lora_names.split_loras(text)[1]]


class TagTest(unittest.TestCase):
    def test_the_two_weights_and_the_ranks(self):
        """[GEN-177] <lora:name:0:1> put the LoRA on at 0, and named weights at 1."""
        for rest, te, unet, rank in ((":0:1", 0, 1, None), (":0.8", 0.8, 0.8, None), ("", 1, 1, None), (":te=0:unet=0.7", 0, 0.7, None), (":0.5:unet=1", 0.5, 1, None),
                                     (":te=0.3", 0.3, 0.3, None), (":1:0.5:16", 1, 0.5, 16), (":0.8:dyn=4", 0.8, 0.8, 4), (": 0.5 : -0.2 ", 0.5, -0.2, None),
                                     (":0.6:lbw=OUTALL", 0.6, 0.6, None), ("::0.4", 1, 0.4, None), (":nan", 1, 1, None), (":TE=0:UNET=1", 0, 1, None)):
            self.assertEqual(read("a <lora:ink%s> b" % rest), [("ink", te, unet, rank)], rest)

    def test_lyco_is_a_lora_and_a_hypernetwork_is_no_word(self):
        """[GEN-178] <lyco:...> and <hypernet:...> were drawn as words."""
        self.assertEqual(lora_names.split_loras("a cat, <lyco:ink:0.5>, <hypernet:old:1>, sun"), ("a cat, sun", [("ink", 0.5)]))

    def test_what_is_not_used_is_said(self):
        """[GEN-179] A part of a tag that is not used was dropped without a word."""
        self.assertEqual(lora_names.unread("a <lora:ink:0.5:1:8:lbw=OUTALL>, <lora:fog:0@0,1@0.5>, (x:1.2)"), [])
        said = lora_names.unread("<lora:ink:o.5>, <lora:fog:1:1:1:9:start=0.2>, <lora:INK:1>, <hypernet:old:1>, <lora:sun:1:dyn=many>")
        self.assertEqual(len(said), 6)
        for one in ("o.5", "start=0.2", " 9 ", "INK is in the prompt more than once: its weights add up", "old", "dyn=many"):
            self.assertTrue(any(one in sentence for sentence in said), one)

    def test_a_plot_changes_the_models_weight(self):
        """[GEN-180] An axis over a LoRA's weight took its text encoder's own along, or left <lyco:...> beside a second tag."""
        for text, made in (("a <lora:ink:0:1>", "a <lora:ink:0:0.4>"), ("a <lyco:ink:1>", "a <lora:ink:0.4>"), ("a <lora:ink:te=0.2:unet=1:dyn=8:lbw=OUTALL>", "a <lora:ink:0.2:0.4:dyn=8:lbw=OUTALL>"),
                           ("a <lora:ink:0.8>", "a <lora:ink:0.4>"), ("a", "a, <lora:ink:0.4>")):
            self.assertEqual(axes.with_lora_weight(text, "ink", 0.4), made, text)

    def test_either_weight_may_go_over_the_steps(self):
        """[GEN-181] The model's weight over the steps beside a text encoder's own."""
        text, over = lora_steps.split("a <lora:ink:0.3:0@0,1@0.5>", 20)
        self.assertEqual((read(text), over), ([("ink", 0.3, 0, None)], [("ink", [(0.0, 0.0), (0.5, 1.0)])]))
        self.assertEqual(read(lora_steps.flat("a <lora:ink:0.3:0@0,1@0.5>", 20)), [("ink", 0.3, 1, None)])
        text, over = lora_steps.split("a <lora:ink:0@0,1@0.5>", 20)
        self.assertEqual((read(text), len(over)), ([("ink", 1, 0, None)], 1))


    def test_one_named_twice_is_put_on_twice(self):
        """[GEN-205] Of a LoRA named twice the first tag alone was used."""
        self.assertEqual(read("a <lora:ink:0.5>, <lora:INK:0.3:1>"), [("ink", 0.5, 0.5, None), ("INK", 0.3, 1, None)])
        plain, over = lora_steps.apart("<lora:ink:0.5:lbw=OUTALL> <lora:ink:0.2:0@0,1@1> <lora:fog:1>", 20)
        self.assertEqual(([(name, float(weight), weight.blocks) for name, weight in plain], [(name, schedule, weight.te) for name, schedule, weight in over]),
                         ([("ink", 0.5, "OUTALL"), ("fog", 1, "")], [("ink", [(0.0, 0.0), (1.0, 1.0)], 0.2)]))
        places = video.lora_places(lora_names.split_loras("<lora:ink:0.5><lora:ink:0.3>")[1], ["ink"])
        self.assertEqual([(one["name"], one["weight"]) for one in places], [("ink", 0.8)])
        # An axis over its weight is the whole of its weight.
        self.assertEqual(lora_names.split_loras(axes.with_lora_weight("a, <lora:ink:0.5>, b, <lora:ink:0.3>", "ink", 0.9)), ("a, b", [("ink", 0.9)]))

    def test_commas_of_a_prompt_without_loras_stay(self):
        """[GEN-206] The commas of a prompt were cut though no LoRA tag had stood between them: other tokens than in AUTOMATIC1111."""
        for text in (", a cat,, sun ,", "a, , b", "a,\n,b"):
            self.assertEqual(lora_names.split_loras(text), (text, []))
            self.assertEqual(masked_lora.split_tags(text), (text, []))
        self.assertEqual(lora_names.split_loras("a cat, <lora:ink:1>, sun,"), ("a cat, sun", [("ink", 1)]))

    def test_one_is_found_by_the_name_it_was_trained_under(self):
        """[GEN-207] "Alias from file": the tag of a LoRA whose file was called otherwise since stopped the picture."""
        read_, names = [], {"ink.safetensors": "Ink_Train", "fog.safetensors": "both", "sun.safetensors": "both", "sea.safetensors": "ink", "sky.safetensors": ""}
        with tempfile.TemporaryDirectory() as folder:
            paths = {}
            for file in names:
                paths[file[:-12]] = os.path.join(folder, file)
                open(paths[file[:-12]], "w").close()
            go = threading.Event()  # a quick disk had read them all before the first answer
            aliases = lora_names.Aliases(lambda path: go.wait(60) and read_.append(path) or names[os.path.basename(path)])
            self.assertEqual(aliases.now(paths), {})  # read meanwhile, not waited for
            go.set()
            self.assertEqual((aliases.all(paths), len(read_)), ({"Ink_Train": "ink"}, 5))
            self.assertEqual((aliases.now(paths), len(read_)), ({"Ink_Train": "ink"}, 5))
        find = lambda name: lora_names.file_of(name, list(names), lambda: {"Ink_Train": "ink"})
        self.assertEqual([find(name) for name in ("ink_train", "sea", "gone")], ["ink.safetensors", "sea.safetensors", None])


@unittest.skipIf(torch is None, "needs torch")
class LoaderTest(unittest.TestCase):
    def test_each_weight_reaches_its_model(self):
        """[GEN-182] The text encoder at its own weight, the model at the other."""
        put = []
        comfy = types.ModuleType("comfy")
        comfy.sd = types.ModuleType("comfy.sd")
        comfy.sd.load_lora_for_models = lambda model, clip, part, one, two: put.append((part, one, two)) or (model, clip)
        with mock.patch.dict(sys.modules, {"comfy": comfy, "comfy.sd": comfy.sd}), mock.patch.object(engine, "_files", lambda kind: ["ink.safetensors", "fog.safetensors"]), \
                mock.patch.object(engine.ComfyHost, "_lora_parts", staticmethod(lambda file, *more, **named: [file])):
            engine.ComfyHost._with_loras("m", "c", lora_names.split_loras("<lora:ink:0:1><lora:fog:1:0>")[1])
            engine.ComfyHost._with_loras("m", "c", lora_names.split_loras("<lora:fog:0>")[1])
        self.assertEqual(put, [("ink.safetensors", 1.0, 0.0), ("fog.safetensors", 0.0, 1.0)])

    def test_fewer_ranks_at_the_whole_layers_scale(self):
        """[GEN-183] dyn: the first ranks alone, at the scale all of them had."""
        for down_name, up_name in (("lora_down", "lora_up"), ("lora_A", "lora_B")):
            down, up = torch.randn(8, 5), torch.randn(6, 8)
            state = {"x.%s.weight" % down_name: down, "x.%s.weight" % up_name: up, "x.alpha": torch.tensor(4.0), "y.diff": torch.ones(2)}
            made = lora_names.fewer_ranks(state, 3)
            less_down, less_up = made["x.%s.weight" % down_name], made["x.%s.weight" % up_name]
            scale = float(made["x.alpha"]) / less_down.shape[0]
            self.assertTrue(torch.allclose(scale * less_up @ less_down, 0.5 * up[:, :3] @ down[:3], atol=1e-6))
            self.assertIs(made["y.diff"], state["y.diff"])
            for rank in (None, 8, 99):
                self.assertIs(lora_names.fewer_ranks(state, rank)["x.%s.weight" % down_name], down)
        # A convolution with a middle layer has no ranks to drop one by one: it stays whole.
        state = {"x.lora_down.weight": torch.ones(8, 5, 1, 1), "x.lora_mid.weight": torch.ones(8, 8, 3, 3), "x.lora_up.weight": torch.ones(6, 8, 1, 1)}
        self.assertEqual(lora_names.fewer_ranks(state, 3)["x.lora_down.weight"].shape[0], 8)


class AndTest(unittest.TestCase):
    def test_the_parts_of_an_and(self):
        """[GEN-184] AND was a word of the picture."""
        for text, made in (("a cat AND a dog", [("a cat ", 1), (" a dog", 1)]), ("a :1.2 AND b: 0.5 AND c:-1", [("a", 1.2), (" b", 0.5), (" c", -1)]),
                           ("a cat, 16:9", [("a cat, 16:9", 1)]), ("SAND and BAND", [("SAND and BAND", 1)]), ("(a:1.3) AND b", [("(a:1.3) ", 1), (" b", 1)]), ("", [("", 1)])):
            self.assertEqual(prompt_syntax.subprompts(text), made, text)

    def test_with_regions_it_is_refused(self):
        """[GEN-185] AND together with regions is said not to work, on the models where AND means something."""
        host = engine.ComfyHost.__new__(engine.ComfyHost)
        host._checkpoint_for = lambda name: "m"
        request = {"prompt": "a", "regions": {"prompts": ["b AND c", "d"], "negatives": []}}
        host.family = lambda name: None
        with self.assertRaisesRegex(RuntimeError, "AND in the prompt"):
            host._check_sampling(request)
        for family, asked in (("anima", request), (None, dict(request, regions={"prompts": ["b and c", "d"]}))):
            host.family = lambda name: family
            try:
                host._check_sampling(asked)
            except RuntimeError as problem:
                self.assertNotIn("AND in the prompt", str(problem))
            except Exception:  # noqa: BLE001 - what it asks of a host after that is not here
                pass


SCRIPT = r"""
import os, sys, tempfile
sys.argv = [sys.argv[0], "--cpu"]
sys.path[:0] = [%r, %r]
import comfy.options
comfy.options.enable_args_parsing()  # or --cpu is not read
import torch
import folder_paths
from safetensors.torch import save_file
import comfy.model_base, comfy.model_patcher, comfy.sample, comfy.sdxl_clip, comfy.sd1_clip, comfy.supported_models
from nyxdiffusion import prompt_syntax

folder = tempfile.mkdtemp()
os.makedirs(os.path.join(folder, "sub"))
def vectors(count, width, first):
    return torch.arange(first, first + count).float()[:, None].repeat(1, width)
save_file({"clip_l": vectors(3, 768, 100), "clip_g": vectors(3, 1280, 200)}, os.path.join(folder, "blurfix.safetensors"))
save_file({"clip_l": vectors(2, 768, 300), "clip_g": vectors(2, 1280, 400)}, os.path.join(folder, "blurfix two.safetensors"))
save_file({"clip_l": vectors(74, 768, 0), "clip_g": vectors(74, 1280, 0)}, os.path.join(folder, "sub", "longone.safetensors"))
save_file({"emb_params": vectors(2, 768, 500)}, os.path.join(folder, "oldkind.safetensors"))
folder_paths.folder_names_and_paths["embeddings"] = ([folder], {".safetensors"})
folder_paths.filename_list_cache.clear()

class Encoder(object):
    def encode_token_weights(self, pairs):
        return (torch.ones(1, sum(len(one) for one in pairs), 4), None)

# What the text encoder is handed, by the program's own encode(): ids, an embedding's vector as "<its number>".
class Clip(object):
    def __init__(self, tokenizer, keys):
        self.tokenizer, self.cond_stage_model, self.seen, self.weights = tokenizer, type("M", (), {})(), [], []
        for key in keys:
            setattr(self.cond_stage_model, "clip_" + key, Encoder())
        self.keys = keys

    def tokenize(self, text):
        return self.tokenizer.tokenize_with_weights(text)

    def encode_from_tokens_scheduled(self, tokens):
        self.seen.append(tokens)
        out = getattr(self.cond_stage_model, "clip_" + self.keys[0]).encode_token_weights(tokens[self.keys[0]])[0]
        self.weights.append(out[0, :, 0])
        return [[out, {}]]

xl = lambda: Clip(comfy.sdxl_clip.SDXLTokenizer(embedding_directory=folder), ["l", "g"])
sd = lambda: Clip(comfy.sd1_clip.SD1Tokenizer(embedding_directory=folder), ["l"])

def told(clip, text):
    said = []
    prompt_syntax.encode(clip, text, 10, said=said)
    rows = []
    for key in clip.keys:
        tokenizer = getattr(clip.tokenizer, "clip_" + key)
        names = tokenizer.inv_vocab
        chunks = []
        for chunk in clip.seen[-1][key]:
            words = ["<%%d>" %% int(one[0][0]) if torch.is_tensor(one[0]) else names[one[0]].replace("</w>", "") for one in chunk]
            words = [word for word in words if word not in ("<|startoftext|>", "<|endoftext|>", "!")]
            chunks.append(" ".join(words) if len(words) < 20 else "%%d %%s..%%s" %% (len(words), words[0], words[-1]))
        rows.append(" / ".join(chunks))
    levels = sorted(set(round(float(one / clip.weights[-1][0]), 1) for one in clip.weights[-1]))
    print("==", " | ".join(rows), levels, said)

told(xl(), "a cat, (embedding:blurfix:1.3), sun BREAK rain")
told(xl(), "a cat, blurfix, sun")
told(xl(), "a cat, (blurfix two:0.5)")
told(xl(), "a cat, embedding:blurfix, sun")
told(xl(), "[embedding:blurfix:cat:0.5] sun")
told(xl(), "a cat, longone")
told(xl(), "a cat, embedding:sub\\longone.")
told(xl(), "a cat, oldkind, embedding:oldkind, embedding:gone")
told(sd(), "a cat, (oldkind:1.2), blurfix")
for clip in (xl(), sd()):
    parts = [[extra.get(prompt_syntax.AND_KEY) for _, extra in prompt_syntax.encode(clip, "a cat AND sun:0.5", 10, composed=composed)] for composed in (True, False)]
    print("PARTS", parts, len(clip.seen))

# AND, through ComfyUI's own sampling on a small UNet: one step of euler from the first level to 0 gives what the
# guidance made of the parts.
torch.manual_seed(0)
config = comfy.supported_models.SD15({"image_size": 32, "in_channels": 4, "out_channels": 4, "model_channels": 32, "num_res_blocks": [1, 1],
    "channel_mult": [1, 2], "transformer_depth": [1, 1], "transformer_depth_output": [1, 1, 1, 1], "transformer_depth_middle": 1, "num_heads": 2,
    "context_dim": 16, "use_spatial_transformer": True, "legacy": False, "use_linear_in_transformer": False, "adm_in_channels": None,
    "use_temporal_attention": False, "dtype": torch.float32})
inner = comfy.model_base.BaseModel(config, device=torch.device("cpu"))
for one in inner.parameters():
    torch.nn.init.normal_(one, std=0.05)
model = comfy.model_patcher.ModelPatcher(inner.eval(), torch.device("cpu"), torch.device("cpu"))
latent = torch.zeros(1, 4, 16, 16)
noise = comfy.sample.prepare_noise(latent, 5)
words = dict((name, torch.randn(1, 77, 16) * 100) for name in "abcn")

def made(parts, cfg, negative="n", steps=1):
    positive = [[words[name], dict({} if weight is None else {prompt_syntax.AND_KEY: (number, weight)}, **more)] for number, (name, weight, more) in enumerate(parts)]
    negative = [[words[negative], {}]]
    with torch.inference_mode():
        return comfy.sample.sample(prompt_syntax.with_steps(model, positive, negative), noise, steps, cfg, "euler", "simple", positive, negative, latent, seed=5, disable_pbar=True)

one = dict((name, made([(name, None, {})], 1.0)) for name in "abcn")
apart = float((one["a"] - one["n"]).abs().max())
assert apart > 1e-3 * float(one["n"].abs().max()), "the small model does not hear its words"
def close(found, wanted):
    return int(float((found - wanted).abs().max()) < 0.02 * apart)
def wanted(cfg, **weights):
    return one["n"] + cfg * sum(weight * (one[name] - one["n"]) for name, weight in weights.items())
print("AND", close(made([("a", 1.0, {}), ("b", 1.0, {})], 5.0), wanted(5.0, a=1, b=1)),
      close(made([("a", 1.0, {}), ("b", 0.3, {}), ("c", 0.5, {})], 5.0), wanted(5.0, a=1, b=0.3, c=0.5)),
      close(made([("a", 1.0, {}), ("b", -1.0, {})], 5.0), wanted(5.0, a=1, b=-1)),
      close(made([("a", 1.0, {}), ("b", 0.0, {})], 5.0), wanted(5.0, a=1)),
      close(made([("a", 0.0, {}), ("b", 0.0, {})], 5.0), one["n"]),
      close(made([("a", -0.5, {}), ("b", -1.0, {})], 5.0), wanted(5.0, a=-0.5, b=-1)),
      close(made([("a", 0.7, {}), ("b", 0.8, {})], 1.0), wanted(1.0, a=0.7, b=0.8)))

# Which words each call of the model hears. The negative hears its own.
import comfy.samplers
def heard(text, sampler, steps, hires=None, parts=False):
    calls, found = prompt_syntax.calls_of(sampler), []
    marked = lambda text: [[words[one], {prompt_syntax.STEPS_KEY: (start, stop)}] for one, start, stop in prompt_syntax.ranges(text, steps * calls, None if hires is None else hires * calls)]
    positive, negative = marked(text), [[words["n"], {}]]
    run = hires or steps
    def wrapper(apply, args):
        for row, kind in enumerate(args["cond_or_uncond"]):
            if kind == 0:
                found.append(next(name for name in "abc" if torch.allclose(args["c"]["c_crossattn"][row], words[name])))
        return apply(args["input"], args["timestep"], **args["c"])
    own = model.clone()
    own.set_model_unet_function_wrapper(wrapper)
    sigmas = comfy.samplers.KSampler(own, steps=run, device=torch.device("cpu"), sampler=sampler, scheduler="simple", denoise=1.0 if hires is None else 0.4).sigmas
    ready = prompt_syntax.with_steps(own, positive, negative, full_sigmas=sigmas, calls=calls)
    with torch.inference_mode():
        for piece in ((sigmas[:3], sigmas[2:]) if parts else (sigmas,)):
            comfy.sample.sample_custom(ready, noise, 5.0, comfy.samplers.sampler_object(sampler), piece, positive, negative, latent, disable_pbar=True, seed=5)
    return "".join(found)
print("CALLS", heard("[a|b]", "euler", 4), heard("[a|b]", "heun", 4), heard("[a:b:2]", "heun", 4), heard("[a:b:0.5]", "heun", 4), heard("[a:b:2]", "dpmpp_sde", 4),
      heard("[a|b]", "heun", 4, parts=True))
print("HIRES", heard("[a|b]", "euler", 8, 4), heard("[a:b:1.5]", "euler", 8, 4), heard("[a:b:0.5]", "euler", 8, 4), heard("[a:b:9]", "euler", 8, 4), heard("[a:b:9]", "heun", 8, 4))
"""

WANTED = [
    "a cat , <100> <101> <102> , sun / rain | a cat , <200> <201> <202> , sun / rain [1.0, 1.3] []",
    "a cat , <100> <101> <102> , sun | a cat , <200> <201> <202> , sun [1.0] []",
    "a cat , <300> <301> | a cat , <400> <401> [0.5, 1.0] []",
    "a cat , <100> <101> <102> , sun | a cat , <200> <201> <202> , sun [1.0] []",
]


@unittest.skipUnless(torch is not None and os.path.isdir(os.path.join(CORE, "comfy")), "needs torch and the core")
class CoreTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # One thread: torch's own wait for each other by spinning, and beside a busy processor that took over 600 s for 4.
        env = {**os.environ, "OMP_NUM_THREADS": "1"}
        done = subprocess.run([sys.executable, "-c", SCRIPT % (CORE, REPO)], cwd=CORE, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
        if done.returncode:
            skip_without_a_package(done.stderr)
        cls.done = done
        cls.found = [line[3:] for line in done.stdout.splitlines() if line.startswith("== ")]

    def test_embeddings_among_weights_and_chunks(self):
        """[GEN-186] Beside an embedding the weights and BREAK were read ComfyUI's way, and one named by its file alone was words."""
        self.assertEqual(self.done.returncode, 0, self.done.stderr[-3000:])
        self.assertEqual(self.found[:4], WANTED)
        self.assertEqual(self.found[4], "cat sun | cat sun [1.0] []")

    def test_an_embedding_is_not_cut_in_two(self):
        """[GEN-187] Its vectors go to the next chunk together."""
        self.assertEqual(self.found[5], "a cat , / 74 <0>..<73> | a cat , / 74 <0>..<73> [1.0] []")
        self.assertEqual(self.found[6], "a cat , / 75 <0>... | a cat , / 75 <0>... [1.0] []")

    def test_one_that_does_not_fit_is_said(self):
        """[GEN-188] An embedding for another kind of model or none at all was dropped without a word."""
        self.assertIn("embedding oldkind is not here", self.found[7])
        self.assertIn("embedding gone is not here", self.found[7])
        self.assertNotIn("<500>", self.found[7])
        self.assertTrue(self.found[8].startswith("a cat , <500> <501> , blur"), self.found[8])

    def test_and_goes_towards_each_part_by_its_weight(self):
        """[GEN-189] negative + CFG x the sum of weight x (part - negative), as in AUTOMATIC1111."""
        self.assertIn("AND " + " ".join(["1"] * 7), self.done.stdout.splitlines(), self.done.stderr[-2000:])

    def test_the_words_of_an_sdxl_are_parted_at_and(self):
        """[GEN-229] On SDXL and SD 1.5 AND parts the prompt, each part encoded alone with its weight; in the negative it is a word."""
        self.assertEqual([line for line in self.done.stdout.splitlines() if line.startswith("PARTS")], ["PARTS [[(0, 1.0), (1, 0.5)], [None]] 3"] * 2, self.done.stderr[-2000:])

    def test_the_second_pass_of_hires_fix_has_steps_of_its_own(self):
        """[GEN-204] It went on the last text of the first pass: [a|b] stood still and [a:b:1.5] never changed."""
        self.assertIn("HIRES aaba aaab bbbb aabb bbbbbbb", self.done.stdout.splitlines(), self.done.stderr[-2000:])

    def test_a_sampler_that_asks_twice_a_step(self):
        """[GEN-208] The A1111 family counts the steps of a prompt by the calls of the model: on Heun [a:b:2] of 4 steps
        changes in the second of them, and [a|b] within each."""
        self.assertIn("CALLS aaba aababab aaabbbb aaaaabb aaabbbb aababab", self.done.stdout.splitlines(), self.done.stderr[-2000:])


if __name__ == "__main__":
    unittest.main()
