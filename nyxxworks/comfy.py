"""ComfyUI as the host.

What this module asks of ComfyUI it imports inside the functions that need it, so the module
itself can be imported anywhere (the tests do).

ComfyUI makes pictures by running graphs from its queue, on a thread of its own. NyxxWorks
does not build a graph for each thing it does. It puts one node into the queue, RunNode, and
that node runs a function of this module when its turn comes. So a pass of NyxxWorks waits
its turn among the user's own workflows, runs on the thread ComfyUI keeps for the model, and
is made of the same calls ComfyUI's own nodes are made of.

Built so far: sheets (with axes and "more like this") and finishing. The tools of Fix and the
reference cards are not built for ComfyUI yet.
"""
import json
import os
import re
import threading
import time
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple

from .host import Host

NOT_YET = "This is not built for ComfyUI yet: there NyxxWorks makes sheets and finishes pictures, and Letter works."
PIXEL_UPSCALERS = ["Lanczos", "Bicubic", "Nearest"]
NODE = "NyxxWorksRun"
LORA_TAG = re.compile(r"<lora:([^:>]+)(?::([^:>]*))?(?::[^>]*)?>", re.IGNORECASE)

# What waits for its turn in ComfyUI's queue: the token a queued RunNode carries -> what to run.
PENDING = {}  # type: Dict[str, Callable[[], None]]


def _files(kind):
    # type: (str) -> List[str]
    try:
        import folder_paths
        return list(folder_paths.get_filename_list(kind))
    except Exception:
        return []


def lora_name(file_name):
    # type: (str) -> str
    """What a LoRA file is called by in a prompt: the file without its folder and ending."""
    return os.path.splitext(os.path.basename(file_name.replace("\\", "/")))[0]


def split_loras(prompt):
    # type: (str) -> Tuple[str, List[Tuple[str, float]]]
    """A prompt with the <lora:NAME:WEIGHT> tags of the A1111 family taken out of it, and the
    tags as (name, weight), each name once. ComfyUI does not read such tags; the host loads
    the LoRAs they name. A tag with no weight, or one that is no number, counts as 1."""
    found = []  # type: List[Tuple[str, float]]

    def take(match):
        name = match.group(1).strip()
        try:
            weight = float(match.group(2)) if match.group(2) not in (None, "") else 1.0
        except ValueError:
            weight = 1.0
        if name and name.lower() not in [known.lower() for known, _ in found]:
            found.append((name, weight))
        return ""

    text = LORA_TAG.sub(take, prompt or "")
    # The commas the tags stood between are left behind: one comma between two tags is enough.
    text = re.sub(r"[ \t]*,(?:[ \t]*,)+", ",", text)
    text = re.sub(r"^[\s,]+|[\s,]+$", "", text)
    return text, found


def finish_size(width, height, scale):
    # type: (int, int, float) -> Tuple[int, int]
    """The size a picture is finished at: enlarged, each side a multiple of 8."""
    return max(64, int(round(width * scale / 8.0)) * 8), max(64, int(round(height * scale / 8.0)) * 8)


class RunNode(object):
    """The one node NyxxWorks puts into ComfyUI's queue. It is not for workflows: it runs what
    NyxxWorks is waiting to have run, named by a token, and gives nothing back to the graph."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"token": ("STRING", {"default": "", "multiline": False})}}

    RETURN_TYPES = ()
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "NyxxWorks"
    DESCRIPTION = "Used by the NyxxWorks page to run its passes in ComfyUI's queue. Not for workflows."

    @classmethod
    def IS_CHANGED(cls, token):
        return float("nan")  # never the same twice: nothing of it is kept from an earlier run

    def run(self, token):
        work = PENDING.pop(token, None)
        if work is not None:
            work()  # keeps its own result and its own errors: see ComfyHost._on_queue
        return {}


NODE_CLASS_MAPPINGS = {NODE: RunNode}
NODE_DISPLAY_NAME_MAPPINGS = {NODE: "NyxxWorks (internal)"}


class ComfyHost(Host):
    name = "comfyui"

    def __init__(self):
        self._checkpoint = ""       # the one used last: what "the loaded one" means in ComfyUI
        self._loaded = None         # type: Any  # (name, model, clip, vae) of that checkpoint
        self._part = 0.0            # how far the picture being made has got
        self._lock = threading.Lock()

    # ------------------------------------------------------------ what ComfyUI has

    def model(self):
        """ComfyUI has no checkpoint that is "the loaded one": each workflow names its own.
        Here it is the one NyxxWorks used last, and before that the first there is."""
        names = self.models()
        if self._checkpoint in names:
            return self._checkpoint
        return names[0] if names else ""

    def models(self):
        return sorted(_files("checkpoints"), key=str.lower)

    def loras(self):
        return sorted(set(lora_name(name) for name in _files("loras")), key=str.lower)

    def samplers(self):
        try:
            import comfy.samplers
            return list(comfy.samplers.KSampler.SAMPLERS)
        except Exception:
            return []

    def schedulers(self):
        try:
            import comfy.samplers
            return list(comfy.samplers.KSampler.SCHEDULERS)
        except Exception:
            return []

    def defaults(self):
        """ComfyUI calls its samplers and schedules by other names than the A1111 family."""
        wanted = {"sampler": "euler_ancestral", "scheduler": "karras"}
        have = {"sampler": self.samplers(), "scheduler": self.schedulers()}
        return dict((key, value) for key, value in wanted.items() if value in have[key])

    def upscalers(self):
        return PIXEL_UPSCALERS + sorted(_files("upscale_models"), key=str.lower)

    def style_files(self):
        """The packs of the ComfyUI Style Grid, when it is installed beside NyxxWorks: its own
        packs and the ones taken in, not its samples. ComfyUI itself has no styles file."""
        try:
            import folder_paths
            roots = folder_paths.get_folder_paths("custom_nodes")
        except Exception:
            return []
        found = []
        for root in roots:
            for part in ("data", "imports"):
                folder = os.path.join(root, "sd-comfyui-style-organizer", part)
                if os.path.isdir(folder):
                    found.extend(os.path.join(folder, name) for name in sorted(os.listdir(folder))
                                 if name.lower().endswith(".csv"))
        return found

    def progress(self):
        return self._part

    def interrupt(self):
        try:
            import nodes
            nodes.interrupt_processing()
        except Exception:
            pass

    # ------------------------------------------------------------ ComfyUI's queue

    @staticmethod
    def _server(path, body=None):
        """Ask ComfyUI's own server, as its page does: the same on every version of ComfyUI,
        which the insides of its queue are not."""
        import urllib.error
        import urllib.request

        from server import PromptServer

        server = PromptServer.instance
        address = getattr(server, "address", None) or "127.0.0.1"
        if address in ("0.0.0.0", "::", ""):
            address = "127.0.0.1"
        if ":" in address:
            address = "[%s]" % address
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request("http://%s:%s%s" % (address, getattr(server, "port", 8188), path), data=data,
                                         headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=30) as answer:
                text = answer.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            raise RuntimeError("ComfyUI did not take the job: %s" % error.read().decode("utf-8", "replace")[:400])
        return json.loads(text) if text.strip() else {}

    def _queued(self, prompt_id):
        """Is the job still in ComfyUI's queue, waiting or running?"""
        try:
            state = self._server("/queue")
        except Exception:
            return True  # not known: go on waiting
        return any(len(entry) > 1 and entry[1] == prompt_id
                   for entry in (state.get("queue_running") or []) + (state.get("queue_pending") or []))

    def _on_queue(self, work, stopped):
        # type: (Callable[[], Any], Callable[[], bool]) -> Any
        """Have work() run when its turn comes in ComfyUI's queue, on ComfyUI's own thread, and
        give back what it gives. None when it was given up: stopped() said so while it waited,
        or ComfyUI was told to stop while it ran. An error of work() is raised here."""
        token = uuid.uuid4().hex
        done = threading.Event()
        box = {}  # type: Dict[str, Any]

        def call():
            box["started"] = True
            try:
                box["value"] = work()
            except BaseException as error:  # also ComfyUI's own "stop": it is no Exception
                box["error"] = error
            finally:
                done.set()

        PENDING[token] = call
        try:
            answer = self._server("/prompt", {"prompt": {"1": {"class_type": NODE, "inputs": {"token": token}}},
                                              "client_id": "nyxxworks"})
            prompt_id = answer.get("prompt_id")
            waited = 0
            while not done.wait(1.0):
                if box.get("started"):
                    continue
                waited += 1
                if stopped():
                    self._server("/queue", {"delete": [prompt_id]})
                    return None
                if waited % 5 == 0 and not self._queued(prompt_id) and not box.get("started") and not done.is_set():
                    raise RuntimeError("The job was taken out of ComfyUI's queue before its turn came.")
        finally:
            PENDING.pop(token, None)
        error = box.get("error")
        if error is not None:
            if type(error).__name__ == "InterruptProcessingException":
                return None
            if isinstance(error, Exception):
                raise error
            raise RuntimeError("%s: %s" % (type(error).__name__, error))
        return box.get("value")

    # ------------------------------------------------------------ the parts of a pass
    # Everything below this line runs on ComfyUI's own thread, inside _on_queue.

    def _models(self, name):
        """(model, clip, vae) of a checkpoint. The one used last stays loaded, as the output of
        a loader node stays cached in a workflow."""
        import nodes

        with self._lock:
            loaded = self._loaded
        if loaded is None or loaded[0] != name:
            self._loaded = None  # let go of the other one before this one is loaded
            model, clip, vae = nodes.CheckpointLoaderSimple().load_checkpoint(name)[:3]
            loaded = (name, model, clip, vae)
            with self._lock:
                self._loaded, self._checkpoint = loaded, name
        return loaded[1], loaded[2], loaded[3]

    def _checkpoint_for(self, wanted):
        # type: (Any) -> str
        """The checkpoint to use: the one asked for when ComfyUI has it, else the current one."""
        names = self.models()
        if isinstance(wanted, str) and wanted in names:
            return wanted
        current = self.model()
        if not current:
            raise RuntimeError("ComfyUI has no checkpoints: put one into its models/checkpoints folder.")
        return current

    @staticmethod
    def _with_loras(model, clip, tags):
        """The model and the text encoder with the LoRAs of the prompt's tags on them."""
        import nodes

        if not tags:
            return model, clip
        by_name = {}
        for file_name in _files("loras"):
            by_name.setdefault(lora_name(file_name).lower(), file_name)
        for name, weight in tags:
            file_name = by_name.get(name.lower())
            if file_name is None:
                raise RuntimeError("The LoRA %s is not in ComfyUI's loras folder." % name)
            model, clip = nodes.LoraLoader().load_lora(model, clip, file_name, weight, weight)
        return model, clip

    def _conditioning(self, request_model, prompt, negative):
        """(model, vae, positive, negative) for a prompt of the A1111 family's kind: its LoRA
        tags taken out and loaded, the rest encoded."""
        import nodes

        model, clip, vae = self._models(self._checkpoint_for(request_model))
        text, tags = split_loras(prompt)
        model, clip = self._with_loras(model, clip, tags)
        encode = nodes.CLIPTextEncode().encode
        return model, vae, encode(clip, text)[0], encode(clip, split_loras(negative)[0])[0]

    def _sample(self, model, positive, negative, latent, request, seed, denoise=1.0, subseed=None, strength=0.0):
        """What ComfyUI's own KSampler does, with two additions: how far it has got is kept for
        the page, and the noise can be a mix of the noises of two seeds, which is how a picture
        "like" the one of a seed is made."""
        import comfy.sample
        import comfy.utils
        import latent_preview

        latent_image = comfy.sample.fix_empty_latent_channels(model, latent["samples"])
        noise = comfy.sample.prepare_noise(latent_image, int(seed))
        if subseed is not None and strength > 0:
            noise = _slerp(noise, comfy.sample.prepare_noise(latent_image, int(subseed)), float(strength))
        steps = int(request["steps"])
        shown = latent_preview.prepare_callback(model, steps)

        def callback(step, x0, x, total_steps):
            self._part = min(1.0, (step + 1) / float(max(1, total_steps)))
            shown(step, x0, x, total_steps)

        self._part = 0.0
        return comfy.sample.sample(model, noise, steps, float(request["cfg"]), request["sampler"], request["scheduler"],
                                   positive, negative, latent_image, denoise=float(denoise), noise_mask=latent.get("noise_mask"),
                                   callback=callback, disable_pbar=not comfy.utils.PROGRESS_BAR_ENABLED, seed=int(seed))

    @staticmethod
    def _picture(vae, samples):
        """The picture of what was sampled."""
        import numpy as np
        from PIL import Image

        decoded = vae.decode(samples)
        if decoded.dim() == 5:  # some VAEs give a batch of frames
            decoded = decoded.reshape(-1, *decoded.shape[-3:])
        pixels = (decoded[0, :, :, :3].detach().float().cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
        return Image.fromarray(pixels)

    @staticmethod
    def _enlarged(image, width, height, upscaler):
        """The picture at another size, by one of PIL's ways or through an upscale model."""
        import numpy as np
        import torch
        from PIL import Image

        ways = {"Lanczos": Image.LANCZOS, "Bicubic": Image.BICUBIC, "Nearest": Image.NEAREST}
        if upscaler in ways or not upscaler:
            return image.resize((width, height), ways.get(upscaler, Image.LANCZOS))
        from comfy_extras.nodes_upscale_model import ImageUpscaleWithModel, UpscaleModelLoader

        def result(node, *args):
            # Newer ComfyUI has these as schema nodes (execute), older as plain ones.
            if hasattr(node, "execute"):
                out = node.execute(*args)
                return getattr(out, "result", out)[0]
            return getattr(node(), node.FUNCTION)(*args)[0]

        pixels = torch.from_numpy(np.asarray(image.convert("RGB")).astype(np.float32) / 255.0)[None]
        larger = result(ImageUpscaleWithModel, result(UpscaleModelLoader, upscaler), pixels)
        array = (larger[0].detach().float().cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
        # The model enlarges by its own factor; the size asked for is reached from there.
        return Image.fromarray(array).resize((width, height), Image.LANCZOS)

    # ------------------------------------------------------------ what the core asks for

    def generate(self, request, count, on_image, stopped):
        if request.get("_references"):
            raise RuntimeError("Reference pictures are not built for ComfyUI yet: take them out of the request.")
        variation = request.get("variation")
        for index in range(count):
            if stopped():
                return
            params = dict(request)
            if variation is None:
                params["seed"] = int(request["seed"]) + index
            else:
                params["subseed"] = int(request["subseed"]) + index

            def work(params=params):
                import torch

                model, vae, positive, negative = self._conditioning(request.get("model"), request["prompt"], request["negative"])
                latent = {"samples": torch.zeros([1, 4, int(request["height"]) // 8, int(request["width"]) // 8])}
                samples = self._sample(model, positive, negative, latent, request, params["seed"],
                                       subseed=params.get("subseed"), strength=float(variation or 0.0))
                return self._picture(vae, samples), self._checkpoint

            made = self._on_queue(work, stopped)
            if made is None or stopped():
                return  # a picture given up half-way is not a picture
            params["model"] = made[1]
            on_image(made[0], params, "")

    def finish(self, image, params, how):
        """Enlarge the picture with the chosen upscaler, then go over the whole of it with the
        model, starting from the enlarged picture, with the prompt and settings it was made with."""
        width, height = finish_size(image.width, image.height, float(how["scale"]))
        seed = params.get("seed")
        request = {"steps": params.get("steps") or 25, "cfg": params.get("cfg") or 5.0,
                   "sampler": params.get("sampler") if params.get("sampler") in self.samplers() else self.defaults().get("sampler", "euler"),
                   "scheduler": params.get("scheduler") if params.get("scheduler") in self.schedulers() else self.defaults().get("scheduler", "normal")}

        def work():
            import numpy as np
            import torch

            model, vae, positive, negative = self._conditioning(params.get("model"), str(params.get("prompt") or ""),
                                                                str(params.get("negative") or ""))
            enlarged = self._enlarged(image, width, height, how.get("upscaler") or "")
            pixels = torch.from_numpy(np.asarray(enlarged.convert("RGB")).astype(np.float32) / 255.0)[None]
            latent = {"samples": vae.encode(pixels[:, :, :, :3])}
            samples = self._sample(model, positive, negative, latent, request,
                                   seed if isinstance(seed, int) and seed >= 0 else int(time.time()) % (2 ** 31),
                                   denoise=float(how["denoise"]))
            return self._picture(vae, samples)

        made = self._on_queue(work, lambda: False)
        if made is None:
            raise RuntimeError("ComfyUI was told to stop while the picture was being finished.")
        return made, ""

    def repaint(self, image, mask, params, how):
        raise RuntimeError(NOT_YET)


def _slerp(first, second, amount):
    """Between two noises, along the sphere they lie on: a mix that is still noise, which a
    straight mix of the two would not be."""
    import torch

    a, b = first.flatten().double(), second.flatten().double()
    cosine = torch.clamp(torch.dot(a / a.norm(), b / b.norm()), -1.0, 1.0)
    angle = torch.acos(cosine)
    if float(angle.abs()) < 1e-6:
        return first
    sine = torch.sin(angle)
    mixed = (torch.sin((1.0 - amount) * angle) / sine) * a + (torch.sin(amount * angle) / sine) * b
    return mixed.reshape(first.shape).to(first.dtype)
