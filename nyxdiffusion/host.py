"""What NyxDiffusion asks of the program it runs in.

The core knows nothing of A1111 or ComfyUI. Each host gives one object of this kind; the
A1111 family's is in scripts/nyxdiffusion_script.py.
"""
import colorsys
import contextlib
import json
import math
import os
import random
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter

from . import films_in, seeds, stages
from .live import Frame, Live

# The parts a model loaded in parts is made of, by the host's folder for each.
PART_KINDS = ("diffusion_models", "text_encoders", "vae")
# The host's kinds of folder the optional tools' models go to (kit_folders).
KIT_KINDS = ("colorization", "liveportrait", "ultralytics_bbox", "background_removal", "controlnet", "layer_model", "voxcpm", "speech",
             "upscale_models", "clip_vision", "latent_upscale_models", "model_patches", "geometry_estimation")


def inpaint_controlnet(names):
    # type: (List[str]) -> str
    """Of a host's ControlNet files, the one to repaint a spot with: xinsir's union ProMax
    ("promax" in its name), whose repaint type does it; a union model without ProMax has
    none. Other inpainting ControlNets want the spot given in other ways and are not taken.
    "" when there is none."""
    found = sorted((name for name in names if name and "promax" in name.lower()), key=str.lower)
    return found[0] if found else ""


def _running_on():
    # type: () -> Dict[str, Any]
    """{"torch", "cuda", "card", "memory", "free"}: the memory in bytes; on the processor "card" is
    "" and there is no memory to speak of."""
    import torch
    found = {"torch": str(torch.__version__), "cuda": str(torch.version.cuda or ""), "card": "", "memory": 0, "free": 0}
    if torch.cuda.is_available():
        free, whole = torch.cuda.mem_get_info()
        found.update(card=str(torch.cuda.get_device_name()), memory=int(whole), free=int(free))
    return found


NO_INPAINT_MODEL = ("The engine has no inpainting ControlNet (union ProMax, promax in its name): turn "
                    "Fit what is around off.")


class Host(object):
    name = "none"
    # Told how the work looks while it is made (nyxdiffusion.live); the core puts its own here.
    live = Live()

    def about(self):
        # type: () -> Dict[str, Any]
        """What the pictures are made with (_running_on)."""
        return _running_on()

    def on_processor(self):
        # type: () -> bool
        """Whether the models run on the processor, with no graphics card: minutes a picture."""
        return False

    def model(self):
        # type: () -> str
        """The checkpoint that is loaded now."""
        return ""

    @contextlib.contextmanager
    def aside(self):
        """For work the user did not start by hand (the watched folder): model() stays what it was,
        for them and for what they ask meanwhile, whatever checkpoint the work loads."""
        yield

    def models(self):
        # type: () -> List[str]
        """The checkpoints that can be loaded."""
        return []

    def loras(self):
        # type: () -> List[str]
        """The names a LoRA is called by in a prompt: <lora:NAME:1>."""
        return []

    def lora_aliases(self):
        # type: () -> Dict[str, str]
        """Other names the host also takes for a LoRA in a prompt, each to its name in loras():
        {alias: name}. Only the A1111 family has them (a LoRA's own `ss_output_name`)."""
        return {}

    def lora_files(self):
        # type: () -> Dict[str, str]
        """Of the names of loras(), those whose file's name several files have, each to its file from its
        folder (lora_names.shared): what tells two LoRAs of one file name apart."""
        return {}

    def refresh_models(self):
        # type: () -> None
        """List the model files on disk again, so that one just added (a download) is offered.
        Nothing to do where the host reads its folders anew each time (ComfyUI)."""

    def model_folders(self):
        # type: () -> Dict[str, List[str]]
        """Where the host keeps its models, for the index of them (model_index.py):
        {"checkpoints": [folder, ...], "loras": [...], "embeddings": [...]}."""
        return {}

    def part_folders(self):
        # type: () -> Dict[str, List[str]]
        """Where the parts of a model loaded in parts are kept, for downloads into them:
        {"diffusion_models": [folder, ...], "text_encoders": [...], "vae": [...]}."""
        return {}

    def kit_folders(self):
        # type: () -> Dict[str, List[str]]
        """Where the host reads the models of the optional tools from (the server's kits.rs), those
        that are kinds of folder of its own: {"colorization": [folder, ...], "liveportrait": [...],
        "ultralytics_bbox": [...], "background_removal": [...], "controlnet": [...], ...}. A folder
        need not be there yet."""
        return {}

    def connect_folders(self, folders):
        # type: (Dict[str, List[str]]) -> None
        """Folders of models of another program, by kind, read beside the host's own from now on;
        those connected before and not named any more are let go."""

    def card_memory(self):
        # type: () -> int
        """The bytes of the graphics card's memory, for what a model asks of it; 0: not known."""
        try:
            import comfy.model_management as memory
            device = memory.get_torch_device()
            return 0 if getattr(device, "type", "") == "cpu" else int(memory.get_total_memory(device))
        except Exception:
            return 0

    def system_memory(self):
        # type: () -> int
        """The bytes of the computer's own memory, for what a model asks of it; 0: not known."""
        try:
            import psutil
            return int(psutil.virtual_memory().total)
        except Exception:
            return 0

    def let_go_of(self, paths):
        # type: (List[str]) -> bool
        """These files are about to be deleted: nothing of them is kept in memory from now on, and the
        other models stay. False where the work going on may hold them still."""
        return True

    def make_room(self, size):
        # type: (int) -> None
        """Free this many bytes on the graphics card for a model of NyxDiffusion's own (the
        captioner), the host's models let go as its memory management does. ComfyUI and
        reForge (which took in ComfyUI's comfy package) share it; elsewhere nothing is done."""
        try:
            import comfy.model_management as memory
        except Exception:
            return
        try:
            memory.free_memory(int(size), memory.get_torch_device())
            memory.soft_empty_cache()
        except Exception:
            pass

    def samplers(self):
        # type: () -> List[str]
        return []

    def schedulers(self):
        # type: () -> List[str]
        return []

    def upscalers(self):
        # type: () -> List[str]
        """What a picture can be enlarged with before it is finished."""
        return []

    def usual_upscaler(self):
        # type: () -> str
        """The one of upscalers() a picture is enlarged with until another is chosen."""
        names = self.upscalers()
        return names[0] if names else ""

    def vaes(self):
        # type: () -> List[str]
        """The VAE files a request can use in place of the checkpoint's own."""
        return []

    def other_models(self):
        # type: () -> Dict[str, Dict[str, Any]]
        """The models only ComfyUI's core knows (nyxdiffusion.others), and what each is."""
        return {}

    def text_encoders(self):
        # type: () -> List[str]
        """The text encoder files a model only the core knows can be given."""
        return []

    # What the user chose for a model only the core knows: a function that gives {model: {"encoders", "vae"}}.
    parts_chosen = staticmethod(lambda: {})

    def model_defaults(self):
        # type: () -> Dict[str, Dict[str, Any]]
        """For the models that are not made for the usual values of a request: the values each
        of them is made for, as {model: {"steps", "cfg", "sampler", "scheduler", "width",
        "height", "family"}}. The page puts them into the form when such a model is picked."""
        return {}

    def node_inputs(self, module, kind):
        # type: (str, str) -> Optional[Dict[str, Any]]
        """What one of ComfyUI's core nodes (comfy_extras.<module>.<kind>) takes and gives, for a
        sampling option of an add-on: {"required": {...}, "optional": {...}, "outputs": [...]}
        as the node says, or None where there is no such node or no ComfyUI (the A1111 family:
        add-ons' sampling options are ComfyUI's)."""
        return None

    def faces(self):
        # type: () -> bool
        """Whether a face can be put on from another picture in a repaint: how["looks"] =
        [{"image", "weight"}], the face followed inside the spot as a character reference is."""
        return False

    def lora_blocks(self):
        # type: () -> bool
        """Whether a LoRA can be put on some blocks of the model only (<lora:NAME:W:lbw=VALUE>,
        nyxdiffusion.lora_blocks). The A1111 family reads such tags itself where its
        sd-webui-lora-block-weight extension is installed."""
        return False

    def batches(self):
        # type: () -> bool
        """Whether several pictures of a sheet can be made in one pass (request["batch"],
        nyxdiffusion.batching), each the picture of its seed alone."""
        return False

    def merges(self):
        # type: () -> bool
        """Whether checkpoints can be merged (the Merge station, nyxdiffusion.merging): a pass
        with request["merge"] runs on the merged model, save_merge() and extract_lora() write
        files. ComfyUI and the app; the A1111 family has mergers of its own."""
        return False

    def merge_blocks(self, name):
        # type: (str) -> List[str]
        """The blocks of a checkpoint's UNet that can be given shares of their own; [] for one
        merged as a whole."""
        return []

    def merge_source(self, name):
        # type: (str) -> str
        """The file of a checkpoint the host lists, "" when it is not found."""
        return ""

    def loras_unscaled(self):
        # type: () -> List[str]
        """The LoRAs read since this was last asked whose file gives a scale that could not be read."""
        return []

    def merge_words(self, name, loras):
        # type: (str, List[str]) -> List[str]
        """Those of `loras` whose layers of the text encoder are not baked into the checkpoint `name`."""
        return []

    def merge_path(self, kind, name, near, folder="NyxDiffusion"):
        # type: (str, str, str, str) -> str
        """Where a saved merge ("checkpoints") or a LoRA taken out ("loras") named so is written:
        in that folder of the models folder the checkpoint `near`, the one it is made from, is in."""
        return ""

    def save_merge(self, recipe, name, stopped, folder="NyxDiffusion", precision=""):
        # type: (Dict[str, Any], str, Any, str, str) -> str
        """Put the merge together and write it as NAME.safetensors in that folder of the
        checkpoints folder, in that precision ("": as it was put together); the path written."""
        raise RuntimeError("This engine cannot merge checkpoints.")

    def extract_lora(self, tuned, base, rank, name, stopped, folder="NyxDiffusion"):
        # type: (str, str, int, str, Any, str) -> str
        """Write the difference of two checkpoints as a LoRA of that rank (NAME.safetensors in
        that folder of the loras folder); the path written."""
        raise RuntimeError("This engine cannot extract a LoRA from two checkpoints.")

    def sample_settings(self):
        # type: () -> Dict[str, Any]
        """How a request may set the way the model is sampled, beside its CFG: {"shifts":
        {family: the shift ComfyUI gives it}, "prediction": whether an SD 1.x or SDXL checkpoint
        can be sampled as eps or v-pred whatever its file says, "guided": the families with a
        guidance of their own beside CFG, "ownSchedule": those that use no Schedule type, "noNegative": no
        negative prompt, "noWeights": no (word:1.3)}."""
        return {"shifts": {}, "prediction": False, "guided": [], "captioned": [], "ownSchedule": [], "noNegative": [], "noWeights": []}

    def transparent(self):
        # type: () -> bool
        """Whether a sheet can be made with a transparent background (LayerDiffuse on SDXL, its
        two files on disk: nyxdiffusion.layers). Such pictures come with an alpha channel."""
        return False

    def background_models(self):
        # type: () -> List[str]
        """The background removal models this host can run (BiRefNet in ComfyUI's core, its
        background_removal folder), by file name. None: no figure masks, no cut-outs."""
        return []

    def figure_mask(self, image, model):
        # type: (Image.Image, str) -> Optional[Image.Image]
        """The figure of a picture as a grey mask (white on the figure, soft at its edge), by one
        of background_models(); None where the host has no such model."""
        return None

    def colour_models(self):
        # type: () -> List[str]
        """The DDColor files this host can colour a black and white photo with (its
        colorization folder), the general one first. None: no Colour in Fix."""
        return []

    def colourised(self, image, model):
        # type: (Image.Image, str) -> Image.Image
        """A photo coloured by one of colour_models(): its own lightness, the model's colours."""
        raise RuntimeError("This engine cannot colour a photo.")

    def detectors(self):
        # type: () -> List[str]
        """The files of the detectors this host has, for detailing a finished picture (see
        detail.py): full paths. None: finishing ends with the model's pass over the picture."""
        return []

    def defaults(self):
        # type: () -> Dict[str, Any]
        """Values of a request this host starts with in place of the usual ones: a host that
        calls its samplers by other names says here which of them to begin with."""
        return {}

    def style_files(self):
        # type: () -> List[str]
        """The styles CSV files the host knows of: packs of cards, beside those in NyxDiffusion'
        own styles folder."""
        return []

    def stylegrid(self):
        # type: () -> Dict[str, Any]
        """Where Style Grid, when it is installed beside NyxDiffusion, keeps its thumbnails and how
        it names them (card_pictures.StyleGrid): {"folders": [thumbnail folders, first first],
        "roots": [[prefix, folder], ...] of its source ids, "bases": [folders its older keys
        are relative to]}. Empty when it is not there. Only read: never written to."""
        return {}

    def references(self, model=None):
        # type: (Any) -> List[Dict[str, str]]
        """The ways this host can follow a reference picture, as [{"kind", "with"}]: kind is
        "pose", "character", "face" or "style" (references.KINDS), "with" says in a few words what does
        it here. A kind that is not listed cannot be asked for.
        model: the model the pictures will be made with, where the ways depend on it; None or
        "" is the loaded one."""
        return []

    def generate(self, request, count, on_image, stopped):
        # type: (Dict[str, Any], int, Callable[[Image.Image, Dict[str, Any], str], None], Callable[[], bool]) -> None
        """Make `count` pictures for a request, one after another.

        request["_references"], when there, is [{"kind", "weight", "image"}]: pictures to
        follow, each in one of the ways of references(). Keys that start with _ are for the
        host only and are not part of how a picture is described.
 Each one is handed to
        on_image(image, params, infotext) as soon as it is made: params is the request as that
        picture was made, infotext the host's own description of it or "". Ends early when
        stopped() says so.

        Without request["variation"] the seeds count up from request["seed"]. With it (a
        strength, 0 to 1) every picture has the seed of the request and a variation seed of
        its own, counting up from request["subseed"]: pictures like the one of that seed, the
        more different the higher the strength.

        request["model"], when not empty, is the checkpoint to make them with."""
        raise NotImplementedError

    def can_stop_early(self):
        # type: () -> bool
        """Whether generate() can show a sheet at about half of its steps (request["early"]) and
        go_on() carry its pictures on later to the same pixels."""
        return False

    def early_samplers(self):
        # type: () -> List[str]
        """The samplers a sheet can be shown early with (can_stop_early)."""
        return []

    def go_on(self, params, state, stopped):
        # type: (Dict[str, Any], bytes, Callable[[], bool]) -> Optional[Image.Image]
        """Carry on a sheet picture shown early. With request["early"], generate() may hand a
        picture over as it looks half-way, with params["_early"]: bytes of the host's own making.
        go_on() takes the picture's params (references opened again) and those bytes and gives
        the picture one run would have made, or None when stopped() said so."""
        raise NotImplementedError

    def can_prepare(self):
        # type: () -> bool
        """Whether prepare_finish() works out anything ahead."""
        return False

    def can_turbo(self):
        # type: () -> bool
        """Whether this host has turbo (nyxdiffusion.turbo): NyxDiffusion's own engine only."""
        return False

    def video_models(self):
        # type: () -> Dict[str, str]
        """The video models this host can make films with, as {name: family} (nyxdiffusion.video).
        None on a host without ComfyUI's core."""
        return {}

    def video_later(self):
        # type: () -> Dict[str, str]
        """The video models here that this program cannot run yet, as {name: what it is}."""
        return {}

    def video_fast(self, family):
        # type: (str) -> str
        """The LoRA that makes a video model of this family in few steps, "" when there is none."""
        return ""

    def video_lines(self):
        # type: () -> Dict[str, str]
        """What the LoRAs of a video model are made for, {name: line}, of those whose family alone
        does not say it (video.line_of)."""
        return {}

    def video_talk(self, family):
        # type: (str) -> str
        """The model that makes a video model of this family speak a voice (InfiniteTalk), "" when
        there is none here (or no audio encoder for it)."""
        return ""

    def video_talk_two(self, family):
        # type: (str) -> str
        """The model that makes two people of this family's films speak, one voice each
        (InfiniteTalk multi), "" when there is none here (or no audio encoder for it)."""
        return ""

    def film_follows(self):
        # type: () -> List[str]
        """The ways (video.FOLLOWED) a film can follow another one on this host: those whose
        preprocessor is here with its files."""
        return []

    def make_video(self, request, first, last, path, stopped, motion=None, voice=None, reference=None):
        # type: (Dict[str, Any], Any, Any, str, Callable[[], bool], Optional[str], Optional[str], Any) -> Optional[Dict[str, Any]]
        """One film, written to `path` as an .mp4: {"cover", "lora", "loras", "frames", "sound"}; None
        when it was stopped. request["loras"]: the user's own LoRAs, [(name, weight)]. `motion` is the
        .mp4 whose motion a Wan Animate film takes; `voice` the sound file (.flac, or a film's
        .mp4) a talking film speaks; with request["follow"] `motion` is the film Wan VACE follows, and
        `reference` a picture (PIL) of what is to be seen in it."""
        raise RuntimeError("Videos are made only in ComfyUI and NyxDiffusion's own app.")

    def video_upscalers(self):
        # type: () -> Dict[str, int]
        """The models that enlarge films keeping them steady from frame to frame, as {name: factor}:
        0 for one that takes any scale (SeedVR2), else the only one it knows (RelayVSR); none on a
        host without ComfyUI's core."""
        return {}

    def upscale_video(self, request, source, path, stopped):
        # type: (Dict[str, Any], str, str, Callable[[], bool]) -> Optional[Dict[str, Any]]
        """The film at `source` enlarged to request's width and height by its model (request's
        "factor": the only one it knows, or 0), written to `path` as an .mp4 with the film's own sound: {"cover", "frames", "sound"}; None when it
        was stopped."""
        raise RuntimeError("Videos are enlarged only in ComfyUI and NyxDiffusion's own app.")

    def video_smoothers(self):
        # type: () -> List[str]
        """The models that put frames between a film's frames (RIFE, FILM); none on a host
        without ComfyUI's core."""
        return []

    def smooth_video(self, request, source, path, stopped):
        # type: (Dict[str, Any], str, str, Callable[[], bool]) -> Optional[Dict[str, Any]]
        """The film at `source` with request["times"] as many frames, made by request["model"]
        between each two, written to `path` as an .mp4: as long as it was (its rate as many
        times faster, its sound kept) or, with request["slow"], as many times slower at its own
        rate, with no sound. {"cover", "frames", "fps", "sound"}; None when it was stopped."""
        raise RuntimeError("Frame interpolation works only in ComfyUI and NyxDiffusion's own app.")

    def portrait_missing(self):
        # type: () -> str
        """What moving a face (nyxdiffusion.portrait) still needs on this host, in words; ""
        when it can run."""
        return "A face is moved only on ComfyUI and in NyxDiffusion's own app."

    def portrait_video(self, request, picture, film, path, stopped):
        # type: (Dict[str, Any], str, str, str, Callable[[], bool]) -> Optional[Dict[str, Any]]
        """The picture at `picture` with its face moved as the face of the film at `film`
        moves, request["strength"] times as strongly, written to `path` as an .mp4 at the film's
        rate, with the film's sound when request["sound"] and it has one. {"cover", "frames",
        "fps", "sound"}; None when it was stopped."""
        raise RuntimeError(self.portrait_missing())

    def video_frame(self, path, seconds):
        # type: (str, float) -> Image.Image
        """The frame of a film at `seconds`, as a picture."""
        from . import video

        return video.frame_at(path, seconds)

    def audio_models(self):
        # type: () -> Dict[str, str]
        """The audio models this host can make sounds with, as {name: family}
        (nyxdiffusion.audio). None on a host without ComfyUI's core."""
        return {}

    def make_sound(self, request, path, stopped, sample=None):
        # type: (Dict[str, Any], str, Callable[[], bool]) -> Optional[Dict[str, Any]]
        """One sound, written to `path` as a .flac: {"cover", "seconds", "rate", "channels"};
        None when it was stopped."""
        raise RuntimeError("Sounds can be made only with ComfyUI or NyxDiffusion's engine.")

    def hears_words(self):
        # type: () -> bool
        """Whether words_in() can write down what is said in a sound."""
        return False

    def words_in(self, path):
        # type: (str) -> Dict[str, Any]
        """What is said in a sound or a film: {"text", "language", "words": [[start, end, word]]}, in seconds."""
        raise RuntimeError("This engine cannot write down speech.")

    def mesh_models(self):
        # type: () -> Dict[str, str]
        """The 3D models this host can make meshes with, as {name: family} (nyxdiffusion.mesh).
        None on a host without ComfyUI's core."""
        return {}

    def mesh_refines(self):
        # type: () -> Dict[int, str]
        """The stages of Direct3D-V3 this host can make a mesh finer to, {stage: file}
        (nyxdiffusion.mesh.refine_stages); empty without them or its image encoder."""
        return {}

    def make_mesh(self, request, image, path, stopped, figure=None, views=None):
        # type: (Dict[str, Any], Image.Image, str, Callable[[], bool], Any) -> Optional[Dict[str, Any]]
        """One mesh from a picture, written to `path` as a .glb: {"cover", "vertices", "faces"};
        None when it was stopped. `figure`, (the picture, the mask of its figure or None), is what
        a finer shape (request["refine"]) looks at; `views` the other sides of the object by name."""
        raise RuntimeError("3D models are made only on ComfyUI and in NyxDiffusion's own app.")

    drawing = False  # whether a job other than of sounds is being made: it needs the card for itself

    def rest(self, wait=True, stopped=lambda: False):
        # type: (bool, Callable[[], bool]) -> bool
        """Other work is about to begin: what runs in a process of its own, speech, ends and gives
        its memory back, when what it does now is done (`wait`). False when that work was stopped first."""
        return True

    def want_turbo(self, on):
        # type: (bool) -> None
        """The turbo switch as the last request sent it: the tools with a page of their own
        (anatomy, text) follow it."""

    def turbo_state(self):
        # type: () -> Dict[str, Any]
        """Turbo as the page shows it: {"can", "installed", "download", "disk", "engines"}."""
        return {"can": False}

    def turbo_for(self, request):
        # type: (Dict[str, Any]) -> Dict[str, Any]
        """What turbo does for a sheet of this request: {"state": "ready" | "build" | "building"
        | "failed" | "off", "why": text}."""
        return {"state": "off", "why": "TensorRT works only in NyxDiffusion's engine."}

    def install_turbo(self, say, stopped):
        # type: (Callable[[str], None], Callable[[], bool]) -> None
        raise RuntimeError("TensorRT works only in NyxDiffusion's engine.")

    def gguf_state(self):
        # type: () -> Dict[str, Any]
        """GGUF models as the page shows them: {"can", "installed", "download", "waiting"}
        (nyxdiffusion.gguf_models). Hosts on ComfyUI only."""
        return {"can": False}

    def install_gguf(self, say, stopped):
        # type: (Callable[[str], None], Callable[[], bool]) -> None
        raise RuntimeError("GGUF models are loaded on ComfyUI only.")

    def build_turbo(self, request, stopped):
        # type: (Dict[str, Any], Callable[[], bool]) -> None
        raise RuntimeError("TensorRT works only in NyxDiffusion's engine.")

    def prepare_finish(self, image, params, how):
        # type: (Image.Image, Dict[str, Any], Dict[str, Any]) -> bool
        """Work out ahead, while nothing else runs, the part of finish(image, params, how) that
        does not depend on chance (the enlarging, and on ComfyUI the VAE), so that a finish asked
        for later starts from it and gives the same picture. True when it is ready."""
        return False

    def edit_models(self):
        # type: () -> List[str]
        """The models that change a picture as words say, reading the picture as their
        reference (FLUX.2 Klein); none here."""
        return []

    def edit(self, image, words, how, references=None):
        # type: (Image.Image, str, Dict[str, Any], Optional[List[Image.Image]]) -> Tuple[Image.Image, str]
        """The picture changed as `words` say by the edit model how["model"], from how["seed"],
        reading `references` (other pictures, picture 2 and on) beside it; at the picture's
        size. Returns (image, infotext)."""
        raise RuntimeError("Editing with a prompt runs on NyxDiffusion's own engine.")

    def plain_pose(self, model):
        # type: (str) -> bool
        """Whether an edit model is shown a pose as a plain thick figure (outfit.stick_figure), not as
        the thin skeleton OpenPose draws."""
        return False

    def relight_models(self):
        # type: () -> List[str]
        """The IC-Light files Light can finish with (an SD 1.5 checkpoint to put them on
        there); none here."""
        return []

    def relight_backgrounds(self):
        # type: () -> List[str]
        """Those of relight_models() that read a background beside the picture (IC-Light's
        "fbc"): the picture lit as that background lights it."""
        return []

    def relight(self, image, original, words, how, background=None):
        # type: (Image.Image, Image.Image, str, Dict[str, Any], Optional[Image.Image]) -> Tuple[Image.Image, str]
        """The lit picture made believable by the IC-Light file how["model"]: `original` is the
        picture before the light, the lit one the start; how["prompt"] and how["checkpoint"] the
        picture's own. With a file of relight_backgrounds(), `background` is the picture it is
        lit by and how["figure"] the figure's mask (a grey picture, None for all of it). At the
        picture's size. Returns (image, infotext)."""
        raise RuntimeError("IC-Light runs on NyxDiffusion's own engine.")

    def finish(self, image, params, how):
        # type: (Image.Image, Dict[str, Any], Dict[str, Any]) -> Tuple[Image.Image, str]
        """Finish a picture from the picture itself: enlarge it how["scale"] times with
        how["upscaler"] and go over it with the model at strength how["denoise"], with the
        prompt and settings it was made with. Returns (image, infotext)."""
        raise NotImplementedError

    def enlarge(self, image, scale, upscaler):
        # type: (Image.Image, float, str) -> Image.Image
        """The picture made `scale` times bigger (sides rounded to 8, as finish() does) by the
        host's upscaler of that name, with no pass of the model. Here: plain Lanczos."""
        size = (max(64, int(round(image.width * float(scale) / 8.0)) * 8), max(64, int(round(image.height * float(scale) / 8.0)) * 8))
        return image.convert("RGB").resize(size, Image.LANCZOS)

    def repaint(self, image, mask, params, how):
        # type: (Image.Image, Image.Image, Dict[str, Any], Dict[str, Any]) -> Tuple[Image.Image, str]
        """Repaint the white of `mask` in a picture so that it shows how["prompt"], as strongly
        as how["strength"] says (0 to 1), with the seed how["seed"]. The rest of the picture
        stays as it is; `params` is how the picture was made, for its negative prompt and its
        settings. Returns (image of the same size, infotext)."""
        raise NotImplementedError

    def control_types(self):
        # type: () -> Dict[str, Dict[str, List[str]]]
        """What each type of ControlNet unit (controls.TYPES) has here: {type: {"preprocessors":
        names, "models": names, "modes": controls.MODES it can do}}. A type left out cannot be
        asked for."""
        return {}

    def control_bases(self):
        # type: () -> Dict[str, str]
        """The base each ControlNet file is made for ("SD 1.5", "SDXL", "FLUX.1"), where it can be told."""
        return {}

    def control_without(self):
        # type: () -> Dict[str, List[str]]
        """What of a unit's settings a ControlNet file cannot do: {file: ["mask", "steps"]}."""
        return {}

    def preprocess(self, image, kind, preprocessor, resolution, settings=None):
        # type: (Image.Image, str, str, int, Any) -> Image.Image
        """What a preprocessor of a type makes of a picture, as the model would be shown it;
        resolution 0: the picture's own size; settings: its own ones set by hand."""
        raise NotImplementedError

    def depth_readers(self):
        # type: () -> List[str]
        """The depth preprocessors this host can run, the best first, whether or not it has a
        depth ControlNet: Adjust's depth of field needs the depth alone."""
        return list((self.control_types().get("depth") or {}).get("preprocessors") or [])

    def pose_points(self, image, resolution):
        # type: (Image.Image, int) -> Any
        """What the pose estimator the Pose reference uses on this host finds in a picture
        (already fitted to the frame), read at `resolution`: its OpenPose JSON, a list of
        {"people": [...], "canvas_width", "canvas_height"} (nyxdiffusion.pose_regions). Raises
        RuntimeError with the sentence the Pose reference gives when no pose can be read here."""
        raise RuntimeError("This engine cannot read a pose.")

    def inpaint_model(self):
        # type: () -> str
        """The ControlNet model Repaint can follow to fit a spot into what is around it
        (inpaint_controlnet() of the host's ControlNet files), or "" where there is none."""
        return ""

    def fit_way(self, model):
        # type: (Any) -> Tuple[str, str]
        """How a spot is drawn to fit what is around it with that checkpoint, and why it is not:
        ("control", ""): the inpainting ControlNet is followed; ("turns", ""): the spot and what
        is around it are matched at each step (nyxdiffusion.around); ("missing", why): with an
        inpainting ControlNet it would work; ("", why): not with this checkpoint."""
        return ("control", "") if self.inpaint_model() else ("missing", NO_INPAINT_MODEL)

    def progress(self):
        # type: () -> float
        """How far the picture being made has got, 0 to 1."""
        return 0.0

    def steps(self):
        # type: () -> Tuple[int, int]
        """The step the picture being made is on and how many there are; (0, 0) when not known."""
        return (0, 0)

    def stage(self):
        # type: () -> Tuple[str, Optional[float]]
        """What the job at work is doing and the share of it done, None where it is not counted (stages.py)."""
        return stages.now()

    def interrupt(self):
        # type: () -> None
        """Ask for the picture being made to be given up."""

    def anatomy(self):
        # type: () -> Any
        """What the anatomy tool needs of the host: an object of nyxdiffusion.tools.anatomy.web.Host
        that can run its masked model pass. None: the tool only draws drafts here."""
        return None

    def text(self):
        # type: () -> Any
        """What the text tool needs of the host: an object of nyxdiffusion.tools.textfix.web.Host
        that can run its blending pass. None: the tool only writes the new text here."""
        return None


class FakeHost(Host):
    """A host that draws instead of generating: for the tests and for running the page with
    no model. Each seed gives its own picture, the same every time; a variation moves the
    circles of its seed about, the further the higher the strength."""

    name = "fake"
    # What the fake pose estimator finds (pose_points): set by a test, nothing by default.
    poses = None  # type: Any

    def about(self):
        return {"torch": "2.9.0+cu130", "cuda": "13.0", "card": "Fake Card 16", "memory": 16 * 1024 ** 3, "free": 12 * 1024 ** 3}

    def __init__(self, delay=0.0, models=None):
        # type: (float, Optional[str]) -> None
        self.delay = delay
        self.interrupted = False
        # A folder with checkpoints/, loras/ and embeddings/ in it, for the model index; its
        # LoRAs are then the ones offered.
        self.models_folder = models

    def model(self):
        return "fake-a.safetensors" if self.models_folder else "fake-a"

    def models(self):
        # With a folder of models, named by their files as the A1111 family names them.
        return ["fake-a.safetensors", "fake-b.safetensors"] if self.models_folder else ["fake-a", "fake-b"]

    def loras(self):
        if self.models_folder:
            return sorted(self._named_loras(), key=str.lower)
        return ["example_style", "example_character"]

    def _named_loras(self):
        from . import lora_names

        root, found = os.path.join(self.models_folder, "loras"), []
        for folder, _, names in os.walk(root):
            found.extend(os.path.relpath(os.path.join(folder, name), root) for name in names if name.endswith(".safetensors"))
        return lora_names.named(sorted(found))

    def lora_files(self):
        from . import lora_names

        return lora_names.shared(self._named_loras()) if self.models_folder else {}

    def lora_aliases(self):
        # As the A1111 family: a LoRA's `ss_output_name`, where it differs from its file's name.
        if not self.models_folder:
            return {}
        from .model_index import read_safetensors

        found = {}  # type: Dict[str, str]
        for folder, _, names in os.walk(os.path.join(self.models_folder, "loras")):
            for name in names:
                if name.endswith(".safetensors"):
                    try:
                        alias = (read_safetensors(os.path.join(folder, name))[0] or {}).get("ss_output_name")
                    except Exception:
                        alias = None
                    if alias and alias != os.path.splitext(name)[0]:
                        found[alias] = os.path.splitext(name)[0]
        return found

    def model_folders(self):
        if not self.models_folder:
            return {}
        return dict((kind, [os.path.join(self.models_folder, kind)]) for kind in ("checkpoints", "loras", "embeddings"))

    def part_folders(self):
        if not self.models_folder:
            return {}
        return dict((kind, [os.path.join(self.models_folder, kind)]) for kind in PART_KINDS)

    def kit_folders(self):
        if not self.models_folder:
            return {}
        return dict((kind, [os.path.join(self.models_folder, kind)]) for kind in KIT_KINDS)

    def samplers(self):
        return ["Euler a", "Euler"]

    def schedulers(self):
        return ["Automatic", "Karras"]

    def upscalers(self):
        return ["Lanczos", "Nearest"]

    def vaes(self):
        return ["sdxl_vae.safetensors"]

    def sample_settings(self):
        # Its models are checkpoints, as an SD or SDXL one.
        return {"shifts": {}, "prediction": True, "guided": [], "captioned": [], "ownSchedule": [], "noNegative": [], "noWeights": []}

    def references(self, model=None):
        return [{"kind": "pose", "with": "fake"}, {"kind": "character", "with": "fake"}, {"kind": "style", "with": "fake"},
                {"kind": "face", "with": "fake"}]

    # A video model of the fake host: its films are a few frames of the picture of their seed,
    # the circles moving, or of the first picture blended into the last, without sound
    # (nyxdiffusion.video.write_film).
    films = True

    def video_models(self):
        return {"fake-video.safetensors": "minimax_h3", "fake-wan-animate.safetensors": "wan_animate2", "fake-scail.safetensors": "scail2",
                "fake-wan-i2v.safetensors": "wan_i2v", "fake-wan-flf2v.safetensors": "wan_flf2v",
                "fake-wan-s2v.safetensors": "wan_s2v", "fake-wan-t2v.safetensors": "wan_t2v", "fake-wan-vace.safetensors": "wan_vace",
                "fake-wan2.2_i2v_14B (high + low noise)": "wan22_i2v", "ltx-2.5-fake.safetensors": "ltx25"} if self.films else {}

    # Video models of the fake host that are not supported yet; a test may put some here.
    films_later = {}  # type: Dict[str, str]

    def video_later(self):
        return dict(self.films_later)

    # What a video model of the fake host lacks beside it, {name: sentence}; a test may put some here.
    films_missing = {}  # type: Dict[str, str]

    def video_missing(self, name, picture=True):
        return self.films_missing.get(name, "")

    def video_fast(self, family):
        from . import video

        return "fake-video-turbo.safetensors" if self.films and not video.FAMILIES[family].get("sigmas") else ""

    def video_talk(self, family):
        from . import video

        parts = video.FAMILIES[family]
        return "fake-infinitetalk.safetensors" if self.films and self.talks and (parts.get("talk") or parts.get("sound_driven")) else ""

    def video_talk_two(self, family):
        from . import video

        return "fake-infinitetalk-multi.safetensors" if self.films and self.talks_two and video.FAMILIES[family].get("talk_two") else ""

    # Whether the fake host has a model for two speakers; a test may take it away.
    talks_two = True

    # Whether the fake host has a model to speak with (InfiniteTalk); a test may take it away.
    talks = True

    # The ways a film can follow another on the fake host; a test may take some away.
    follows = ("pose", "depth", "lines", "film")

    def film_follows(self):
        return list(self.follows) if self.films else []

    def make_video(self, request, first, last, path, stopped, motion=None, voice=None, reference=None):
        from . import video

        made = self._fake_video(request, first if first is not None else reference, last, path, stopped, motion, voice)
        if made is not None and request.get("follow") == "pose":
            made["unseen"] = 1  # as if one frame had nobody in it
        if made is not None:
            places = video.lora_places(request.get("loras") or [], self.loras(), self.lora_files(), bool(video.FAMILIES[request["family"]].get("pair")), self.lora_aliases())
            made["loras"] = video.loras_told(places)
        return made

    def _fake_video(self, request, first, last, path, stopped, motion, voice):
        from . import video

        frames = []
        size = (max(64, int(request["width"]) // 8), max(64, int(request["height"]) // 8))
        if motion:
            # Wan Animate on the fake host: the motion film's frames, half the picture over them.
            with films_in.opened(motion) as film:
                for frame in film.decode(film.streams.video[0]):
                    if stopped():
                        return None
                    if len(frames) >= int(request["frames"]):
                        break
                    picture = frame.to_image().convert("RGB").resize(size)
                    frames.append(Image.blend(picture, first.convert("RGB").resize(size), 0.5) if first is not None else picture)
            video.write_film(frames, request["fps"], path)
            return {"cover": frames[0], "lora": "", "frames": len(frames), "sound": False}
        if voice:
            # Talking on the fake host: the picture, lighter where the voice is loud, with the voice.
            voices = voice if isinstance(voice, (list, tuple)) else [voice]
            voice = voices[0]
            loud = []
            with films_in.opened(voice) as heard:
                for frame in heard.decode(heard.streams.audio[0]):
                    loud.append(float(abs(frame.to_ndarray()).mean()))
            top = max(loud or [0.0]) or 1.0
            for step in range(6):
                if stopped():
                    return None
                level = loud[int(step * len(loud) / 6)] / top if loud else 0.0
                frames.append(Image.blend(first.convert("RGB").resize(size), Image.new("RGB", size, (255, 255, 255)), 0.5 * level))
            silent = path + ".silent.mp4"
            video.write_film(frames, request["fps"], silent)
            try:
                video.with_sound(silent, voice, path)
            finally:
                os.remove(silent)
            return {"cover": frames[0], "lora": self.video_fast(request["family"]) if request.get("fast") else "",
                    "frames": len(frames), "sound": True}
        for step in range(6):
            if stopped():
                return None
            if first is None:
                picture = self.draw(int(request["seed"]), size[0], size[1], seeds.after(request["seed"], 1), step / 6.0)
            elif last is None:
                picture = first.resize(size)
            else:
                picture = Image.blend(first.convert("RGB").resize(size), last.convert("RGB").resize(size), step / 5.0)
            frames.append(picture)
        if self.delay:
            time.sleep(self.delay)
        sounds = bool(video.FAMILIES[request["family"]].get("sigmas")) and request.get("sound") is not False
        video.write_film(frames, request["fps"], path + ".silent.mp4" if sounds else path)
        if sounds:  # LTX-2.5 on the fake host: a second of a tone
            import numpy as np
            from . import audio

            audio.write_sound(np.sin(np.arange(48000) * 440 * 2 * np.pi / 48000)[None].astype("float32") * 0.1, 48000, path + ".wav")
            video.with_sound(path + ".silent.mp4", path + ".wav", path)
            os.remove(path + ".silent.mp4")
            os.remove(path + ".wav")
        return {"cover": frames[0], "lora": self.video_fast(request["family"]) if request.get("fast") else "",
                # Its films say they are as long as asked, though they are 6 frames (the film editor's
                # tests count on it); a film from a first to a last picture says what it is.
                "frames": len(frames) if first is not None and last is not None else int(request["frames"]), "sound": sounds,
                **({"skipped": 7} if request.get("sampling") else {}),
                **({"files": ["fake-wan2.2_i2v_%s_noise_14B.safetensors" % half for half in ("high", "low")]}
                   if video.FAMILIES[request["family"]].get("pair") else {})}

    def video_upscalers(self):
        return {"fake-seedvr2.safetensors": 0, "fake-relayvsr-x4.safetensors": 4} if self.films else {}

    def upscale_video(self, request, source, path, stopped):
        # The fake host's enlarging: each frame resized, the sound left out.
        from . import video

        frames = []
        with films_in.opened(source) as film:
            for frame in film.decode(film.streams.video[0]):
                if stopped():
                    return None
                frames.append(frame.to_image().convert("RGB").resize((int(request["width"]), int(request["height"])), Image.LANCZOS))
        video.write_film(frames, request["fps"], path)
        return {"cover": frames[0], "frames": len(frames), "sound": False}

    def video_smoothers(self):
        return ["fake-rife.safetensors"] if self.films else []

    def portrait_missing(self):
        return "" if self.films else Host.portrait_missing(self)

    def portrait_video(self, request, picture, film, path, stopped):
        # The fake host's moved face: the picture nudged a little more each frame, one frame for
        # each of the film's (at most portrait.MOST_SECONDS of them); the film's sound kept when asked.
        from . import portrait, video

        source = Image.open(picture).convert("RGB")
        width, height = portrait.even(*source.size)
        source = source.crop((0, 0, width, height))
        with films_in.opened(film) as opened:
            stream = opened.streams.video[0]
            fps = float(stream.average_rate or 24)
            heard = bool(opened.streams.audio)
            count = sum(1 for _ in opened.decode(stream))
        count = min(count, portrait.most_frames(fps))
        frames = []
        for index in range(count):
            if stopped():
                return None
            shift = int(round(4 * float(request["strength"]) * math.sin(index / 3.0)))
            frames.append(source.transform(source.size, Image.AFFINE, (1, 0, shift, 0, 1, 0)))
        sound = bool(request.get("sound")) and heard
        quiet = path + ".pictures.mp4" if sound else path
        video.write_film(frames, max(1, int(round(fps))), quiet)
        if sound:
            video.with_sound(quiet, film, path)
            os.remove(quiet)
        return {"cover": frames[0], "frames": count, "fps": fps, "sound": sound}

    def smooth_video(self, request, source, path, stopped):
        # The fake host's frames between frames: each two blended; the sound left out.
        from . import video

        frames = []
        with films_in.opened(source) as film:
            for frame in film.decode(film.streams.video[0]):
                if stopped():
                    return None
                frames.append(frame.to_image().convert("RGB"))
        times = int(request["times"])
        made = [frames[0]]
        for before, after in zip(frames, frames[1:]):
            made.extend(Image.blend(before, after, step / float(times)) for step in range(1, times))
            made.append(after)
        fps = request["fps"] if request.get("slow") else request["fps"] * times
        video.write_film(made, fps, path)
        return {"cover": made[0], "frames": len(made), "fps": fps, "sound": False}

    # A 3D model of the fake host: its meshes are a box as tall as the seed says.
    shapes = True

    def mesh_models(self):
        return {"fake-3d.safetensors": "hunyuan3d21", "fake-pixal3d-multiview.safetensors": "pixal3d_views"} if self.shapes else {}

    def mesh_refines(self):
        return {512: "d3d_512.safetensors", 1024: "d3d_1024.safetensors"} if self.shapes else {}

    def make_mesh(self, request, image, path, stopped, figure=None, views=None):
        from . import mesh

        self.refined = (request.get("refine"), None if figure is None else (figure[0].size, figure[1] is not None))
        self.mesh_views = dict((side, one.size) for side, one in (views or {}).items())
        if stopped():
            return None
        if self.delay:
            time.sleep(self.delay)
        tall = 1.0 + int(request["seed"]) % 3
        corners = [[x, y * tall, z] for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)]
        sides = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]]
        mesh.write_glb(corners, sides, path)
        return {"cover": image.resize((96, 96)), "vertices": 8, "faces": 12}

    # Audio models of the fake host: a tone of its seed's pitch, a second long whatever was asked.
    sounds = True

    def audio_models(self):
        return {"fake-song.safetensors": "ace_step15", "fake-sounds.safetensors": "stable_audio",
                "flash-song.safetensors": "ace_music_flash", "VoxCPM2": "voxcpm2", "Supertonic 3": "supertonic3", "OmniVoice": "omnivoice",
                "KittenTTS 2 Mini": "kitten2_mini", "Chatterbox": "chatterbox", "PocketTTS": "pocket_tts", "MOSS-SoundEffect v2": "moss_soundeffect"} if self.sounds else {}

    def hears_words(self):
        return self.sounds

    def words_in(self, path):
        said = "The_ferry_leaves_at_nine._Bring_a_warm_coat.".replace("_", " ")
        return {"text": said, "language": "English",
                "words": [[0.02 * n, 0.02 * n + 0.018, word.strip(".")] for n, word in enumerate(said.split())]}

    def make_sound(self, request, path, stopped, sample=None):
        import numpy as np

        from . import audio

        if stopped():
            return None
        if self.delay:
            time.sleep(self.delay)
        self.voice_file = sample
        rate = 16000
        moments = np.arange(rate, dtype=np.float32) / rate
        tone = 0.4 * np.sin(2 * np.pi * (220 + int(request["seed"]) % 220) * moments)
        wave = np.stack([tone, tone * 0.5])
        audio.write_sound(wave, rate, path)
        made = {"cover": audio.waveform(wave, 256, 64), "seconds": 1.0, "rate": rate, "channels": 2}
        if "never ends" in request["prompt"]:
            made["unended"] = 1
        return made

    def control_types(self):
        return {"depth": {"preprocessors": ["fake_depth"], "models": ["fake-depth", "fake-union"], "modes": ["balanced", "prompt"],
                          "settings": {"fake_depth": [{"name": "near", "label": "Near", "min": 0, "max": 255, "default": 100, "integer": True}]}},
                "pose": {"preprocessors": ["fake_pose"], "models": ["fake-union"], "modes": ["balanced"]}}

    def control_bases(self):
        return {"fake-union": "SDXL"}

    colour_files = ["ddcolor_fake.pth"]

    def colour_models(self):
        return list(self.colour_files)

    def colourised(self, image, model):
        """The picture's greys toned brown (sepia) by the fake model; the name in `coloured_by`."""
        if model not in self.colour_files:
            raise RuntimeError("No such colouring model.")
        self.coloured_by = model
        grey = image.convert("L")
        return Image.merge("RGB", (grey.point(lambda v: min(255, v + 40)), grey.point(lambda v: min(255, v + 20)), grey))

    def pose_points(self, image, resolution):
        self.posed = (image.size, resolution)
        if self.poses is None:
            raise RuntimeError("The test engine cannot read poses.")
        return self.poses

    def preprocess(self, image, kind, preprocessor, resolution, settings=None):
        """The picture in gray, as bright as settings["near"] says (100 is as it is)."""
        gray = image.convert("L")
        near = (settings or {}).get("near", 100)
        return gray.point(lambda value: min(255, int(value * near / 100.0))).convert("RGB")

    # The steps a picture is shown in while it is made with a delay.
    shown_steps = 4

    def _drawn_live(self, picture):
        """The delay in steps, each showing the picture less blurred than the last; cut short when
        the picture is skipped."""
        small = picture.resize((max(1, picture.width // 8), max(1, picture.height // 8)))
        for step in range(self.shown_steps):
            if self.live.dropped():
                return
            time.sleep(self.delay / float(self.shown_steps))
            blurred = small.filter(ImageFilter.GaussianBlur((self.shown_steps - 1 - step) * 4))
            self.live.step(step + 1, self.shown_steps, Frame(lambda blurred=blurred: [blurred]))

    def generate(self, request, count, on_image, stopped):
        self.interrupted = False
        strength = request.get("variation")
        for index in range(count):
            if stopped() or self.interrupted:
                return
            self.live.begin(1, interrupt=self.interrupt)
            if self.delay:
                shown = dict(request)
                shown["seed" if strength is None else "subseed"] = seeds.after(request["seed" if strength is None else "subseed"], index)
                self._drawn_live(self._drawn_for(shown))
            if self.live.end():
                self.interrupted = False
                continue
            params = dict(request, model=request.get("model") or self.model())
            params.pop("early", None)
            from . import lora_names

            params.pop("unread", None)
            left_out = lora_names.unread(request.get("prompt"))
            if left_out:
                params["unread"] = left_out
            if strength is None:
                params["seed"] = seeds.after(request["seed"], index)
            else:
                params["subseed"] = seeds.after(request["subseed"], index)
            # The nodes of the pass add-ons bring that work without a model: the words, and the
            # picture as soon as it is made. The words they give are written along the bottom.
            from . import sampling

            ctx = {"seed": int(params["seed"]), "seeds": [int(params["seed"])], "width": int(params["width"]),
                   "height": int(params["height"]), "steps": request.get("steps") or 25, "cfg": request.get("cfg"),
                   "checkpoint": params["model"], "family": None}
            words = sampling.run_pass("prompt", request.get("sampling"), {"prompt": request.get("prompt", ""),
                                                                          "negative": request.get("negative", "")}, ctx)
            image = self._drawn_for(params)
            if words["prompt"] != request.get("prompt", ""):
                ImageDraw.Draw(image).text((8, image.height - 20), words["prompt"][:80], fill=(255, 255, 255))
            image = sampling.run_pass("picture", request.get("sampling"), image, dict(ctx, index=0))
            if request.get("early"):
                # Shown "half-way": blurred, with the seed to carry it on from.
                image = image.filter(ImageFilter.GaussianBlur(6))
                params["_early"] = json.dumps({"seed": params["seed"], "subseed": params.get("subseed")}).encode("utf-8")
            on_image(image, params, "")

    def can_stop_early(self):
        return True

    def early_samplers(self):
        return self.samplers()

    # Off unless a test turns it on: it adds a job after every sheet.
    preparing = False

    def can_prepare(self):
        return self.preparing

    def prepare_finish(self, image, params, how):
        self.prepared = getattr(self, "prepared", []) + [(params["seed"], how["scale"])]
        return True

    def go_on(self, params, state, stopped):
        self.went_on = getattr(self, "went_on", []) + [json.loads(state.decode("utf-8"))]
        if self.delay:
            time.sleep(self.delay)
        if stopped():
            return None
        return self._drawn_for(params)

    def _drawn_for(self, params):
        """The picture of params: its seed's, moved by its variation, with its references along
        the bottom and its ControlNet units named along the top."""
        strength = params.get("variation")
        if params.get("starts"):
            image = self.draw(int(params["seed"]) + sum(int(seed) for _share, seed in params["starts"]), int(params["width"]), int(params["height"]),
                              params["subseed"], float(strength))
        elif strength is None:
            image = self.draw(params["seed"], int(params["width"]), int(params["height"]))
        else:
            image = self.draw(int(params["seed"]), int(params["width"]), int(params["height"]),
                              params["subseed"], float(strength))
        # Each reference shows as a small copy of itself along the bottom, with its kind.
        for place, reference in enumerate(params.get("_references") or []):
            small = reference["image"].copy()
            small.thumbnail((image.width // 4, image.height // 4))
            left = 8 + place * (image.width // 4 + 8)
            image.paste(small, (left, image.height - small.height - 8))
            ImageDraw.Draw(image).text((left + 4, image.height - small.height - 4),
                                       "%s %.2f" % (reference["kind"], reference["weight"]), fill=(255, 255, 255))
        # Each ControlNet unit is named along the top, with its card's size.
        for place, unit in enumerate(params.get("_controls") or []):
            ImageDraw.Draw(image).text((8, 8 + 14 * place), "%s %s %dx%d" % (unit["type"], unit["model"], unit["image"].width,
                                                                             unit["image"].height), fill=(255, 255, 255))
        return image

    def finish(self, image, params, how):
        if self.delay:
            time.sleep(self.delay)
        size = (int(round(image.width * how["scale"] / 8.0)) * 8, int(round(image.height * how["scale"] / 8.0)) * 8)
        out = image.resize(size, Image.NEAREST if how.get("upscaler") == "Nearest" else Image.LANCZOS)
        ImageDraw.Draw(out).text((12, 28), "finished x%.2f at %.2f" % (how["scale"], how["denoise"]), fill=(255, 255, 255))
        return out, ""

    def edit_models(self):
        return ["fake-edit.safetensors"]

    def relight_models(self):
        return ["iclight_sd15_fbc.safetensors", "iclight_sd15_fc.safetensors"]

    def relight_backgrounds(self):
        return ["iclight_sd15_fbc.safetensors"]

    def relight(self, image, original, words, how, background=None):
        """The lit picture half under the original, the words written on it; with a background,
        the figure (its mask, or all of it) on the background instead."""
        if self.delay:
            time.sleep(self.delay)
        out = Image.blend(image.convert("RGB"), original.convert("RGB").resize(image.size), 0.5)
        if background is not None:
            mask = how.get("figure").convert("L").resize(image.size) if how.get("figure") is not None else Image.new("L", image.size, 255)
            out = Image.composite(original.convert("RGB").resize(image.size), background.convert("RGB").resize(image.size), mask)
        ImageDraw.Draw(out).text((8, 8), "IC-Light %s: %s" % (how.get("checkpoint") or "", words[:40]), fill=(255, 255, 255))
        return out, ""

    def edit(self, image, words, how, references=None):
        """The picture under a tint of the seed, the model and the words written on it; each
        other picture read beside it shown small along its bottom."""
        if self.delay:
            time.sleep(self.delay)
        tint = Image.new("RGB", image.size, _color(random.Random(int(how["seed"])), 0.7, 0.9))
        out = Image.blend(image.convert("RGB"), tint, 0.35)
        side = max(8, min(image.size) // 4)
        for place, other in enumerate(references or []):
            out.paste(other.convert("RGB").resize((side, side)), (place * side, image.height - side))
        ImageDraw.Draw(out).text((8, 8), "%s: %s" % (how["model"], words[:40]), fill=(255, 255, 255))
        return out, ""

    def repaint(self, image, mask, params, how):
        """The masked spot in a flat color of the seed, the more solid the higher the strength."""
        if self.delay:
            time.sleep(self.delay)
        flat = Image.new("RGB", image.size, _color(random.Random(int(how["seed"])), 0.7, 0.9))
        mixed = Image.blend(image, flat, max(0.0, min(1.0, float(how["strength"]))))
        return Image.composite(mixed, image, mask), ""

    def interrupt(self):
        self.interrupted = True

    def anatomy(self):
        """A model pass that only stirs the masked area a little, differently for each seed:
        enough to go through the tool from the marks to a kept picture with no model."""
        import numpy as np

        from .tools.anatomy import web as anatomy

        delay = self.delay

        class FakeAnatomy(anatomy.Host):
            name = "fake"

            def can_inpaint(self):
                return True

            def samplers(self):
                return ["Euler a", "Euler"]

            def inpaint(self, image, area, prompt, negative, strength, seed, model, guide=None):
                if delay:
                    time.sleep(delay)
                out = np.array(image, dtype=np.int16)
                stir = np.random.RandomState(int(seed) % (2 ** 31)).randint(-24, 25, size=(3,))
                out[area] = out[area] + stir
                return np.clip(out, 0, 255).astype(np.uint8)

        return FakeAnatomy()

    def text(self):
        """A blending pass that hands the picture back as it is: the new text is already
        written into it, so the tool can be gone through with no model."""
        from .tools.textfix import web as textfix

        delay = self.delay

        class FakeText(textfix.Host):
            name = "fake"

            def can_blend(self):
                return True

            def samplers(self):
                return ["Euler a", "Euler"]

            def blend(self, image, selection, model):
                if delay:
                    time.sleep(delay)
                return image

        return FakeText()

    @staticmethod
    def draw(seed, width, height, subseed=None, strength=0.0):
        rng = random.Random(seed)
        wobble = random.Random(subseed) if subseed is not None else None
        image = Image.new("RGB", (width, height), _color(rng, 0.35, 0.35))
        pen = ImageDraw.Draw(image)
        for _ in range(7):
            x, y, r = rng.random() * width, rng.random() * height, (0.06 + 0.16 * rng.random()) * min(width, height)
            color = _color(rng, 0.6, 0.85)
            if wobble is not None:
                x += (wobble.random() - 0.5) * strength * width
                y += (wobble.random() - 0.5) * strength * height
            pen.ellipse([x - r, y - r, x + r, y + r], fill=color)
        pen.text((12, 12), "seed %d" % seed + (" ~ %d" % subseed if subseed is not None else ""), fill=(255, 255, 255))
        return image


def _color(rng, saturation, value):
    return tuple(int(c * 255) for c in colorsys.hsv_to_rgb(rng.random(), saturation, value))
