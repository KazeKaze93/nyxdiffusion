"""The page's server side: the routes, and what stands behind them.

Everything a route does is a plain function that returns (status, body), so the tests can
call it directly. register_aiohttp() adds the routes to the engine's aiohttp application.
"""
import base64
import binascii
import contextlib
import copy
import hashlib
import io
import json
import ntpath
import os
import random
import re
import shutil
import sys
import threading
import time
import traceback
import uuid
from collections import OrderedDict
from typing import Any, Callable, Dict, List, Optional, Tuple

from PIL import Image, ImageChops, ImageOps

from . import adjust, axes, brought, canvas, captioner, collage, comic_pages, edits, fill, segment, luts, mockups, civitai, civitai_post, controls, portrait, describe, model_index, model_notes, pose_edit, pose_regions, recipes, setups, speech_apart, region_check, regions, sampling, tag_list, tagger, tiled, tipo, wildcards
from .words import join as join_words
from .model_index import ModelIndex
from .model_notes import ModelNotes
from .card_pictures import CardPictures, StyleGrid
from .addons import STOPPED as ADDON_STOPPED, Addons, NeedsTrust as AddonNeedsTrust, Refused as AddonRefused, load_code as addons_load_code, looks_in as addons_looks_in, node_fits as addons_node_fits
from .cards import PAGE as CARDS_PAGE, PLACEHOLDER, Cards, csv_files
from .host import Host
from . import jobs as jobs_module
from .jobs import Job, ServerQueue, make_queue
from .live import Live
from .lora_steps import problem as lora_steps_problem
from .references import MAX_BYTES as MAX_REFERENCE, References, dealt
from . import audio, batching, checkpoint_names, detail, file_read, foreign, lora_blocks, lora_names, merging, mesh, outfit, seeds, stages, subtitles, video
from .shared import Guard, Unread, read_kept, settled, shown
from .library import ADJUSTED, FIX_MARKS, LETTERED, WATCHED, Library, clean_strokes, kept_sheets, medium_of, pinned_sheet, read_parameters
from .library import describe as a1111_text

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PREFIX = "/nyxdiffusion"
# Where the pictures and the rest are kept. NYXDIFFUSION_DATA names another folder: two hosts
# given the same one keep one library, with no need to link the extension folder into both.
DATA_DIR = os.environ.get("NYXDIFFUSION_DATA") or os.environ.get("NYXXWORKS_DATA") or os.path.join(BASE_DIR, "data")
STYLES_DIR = os.path.join(BASE_DIR, "styles")   # packs of cards put here by hand

DEFAULTS = {
    "prompt": "", "negative": "", "width": 896, "height": 1152, "steps": 25, "cfg": 5.0, "sampler": "Euler a",
    "scheduler": "Automatic", "seed": -1, "count": 1, "model": "",
    # The layer of the text encoder the words are taken from, counted from the last (A1111's
    # "Clip skip"); 0: the model's own (SD 1.5: the last; SDXL and its line: the one before).
    "clipSkip": 0,
    # The VAE file the picture is made with in place of the checkpoint's own; "": its own.
    "vae": "",
}
# The size of a picture for the checkpoints made for a smaller one than DEFAULTS', by the base
# their file says: at SDXL's they draw a second body.
# How many pictures a row of the Merge station has at most.
BESIDE = 8
SMALL_SIZES = {"SD 1.5": {"width": 512, "height": 768}, "SD 2": {"width": 768, "height": 768}}
# What the author of a checkpoint advises where that is not DEFAULTS, by the file's published name: a
# Lightning or a merge of the same name wants other values. A sampler and a schedule by each host's name.
_REALVIS = {"steps": 30, "sampler": ("DPM++ SDE", "dpmpp_sde"), "scheduler": ("Karras", "karras")}  # type: Dict[str, Any]
ADVISED = {"realvisxl_v5.0_fp16.safetensors": _REALVIS, "realvisxl_v5.0_fp32.safetensors": _REALVIS}
LIMITS = {
    "width": (256, 2048), "height": (256, 2048), "steps": (1, 150), "cfg": (1.0, 30.0), "seed": (-1, seeds.MOST),
    "count": (1, 64), "clipSkip": (0, 12),
    # Pictures made together in one pass of the model, where the host can (nyxdiffusion.batching).
    "batch": (1, 8),
}
# How the model is sampled, set beside the CFG (absent: as the model file has it): "shift" for
# the flow models that take one (comfy.SHIFTS), "prediction" for an SD 1.x or SDXL checkpoint
# whose file does not say it is v-pred (eps, v, or v with zero terminal SNR), "guidance" for the
# models with a guidance of their own (comfy.GUIDED: FLUX.1 dev).
SHIFT_LIMITS = (0.01, 20.0)
GUIDANCE_LIMITS = (0.1, 30.0)
PREDICTIONS = ("eps", "v", "vz")
# Finishing a picked picture: enlarge it, then go over it with the model.
# "detail": after that, go over the faces, the hands and the like (detail.py), where the host has detectors.
# "steps": what was set by hand for the steps of detailing (detail.clean_steps).
FINISH = {"scale": 1.5, "denoise": 0.4, "upscaler": "", "detail": True, "steps": {}, "hires_steps": 0}
FINISH_LIMITS = {"scale": (1.0, 4.0), "denoise": (0.05, 1.0)}
# Card pictures (card_pictures.py) are made at these sizes, then cut to 384 x 512; SD 1.5 smaller.
CARD_PICTURE_SIZE = (768, 1024)
CARD_PICTURE_SMALL = (512, 704)
MAX_CARD_PICTURES = 5000   # cards in one run
MAX_CARDS_ABOUT = 500      # cards asked about at once
# The share of a second checkpoint mixed into the model for one pass (request["mix"]).
MIX_LIMITS = (0.05, 0.95)
# The share of the steps after which a sheet's pass goes on with a second checkpoint (request["switch"]).
SWITCH_LIMITS = (0.1, 0.9)

# The page's words for the sampling options' settings (sampling.OPTIONS keys them as the nodes do).
SAMPLING_SETTING_LABELS = {
    "hypertile": {"tile_size": "Tile size", "swap_size": "Swap size", "max_depth": "Max depth", "scale_depth": "Scale depth"},
    "freeu": {"b1": "b1", "b2": "b2", "s1": "s1", "s2": "s2"},
    "fresca": {"scale_low": "Low", "scale_high": "High", "freq_cutoff": "Cut-off"},
    "sag": {"scale": "Scale", "blur_sigma": "Blur"},
    "pag": {"scale": "Scale"},
    "apg": {"eta": "Eta", "norm_threshold": "Norm threshold", "momentum": "Momentum"},
    "tcfg": {},
    "deepshrink": {"block_number": "Block", "downscale_factor": "Downscale factor", "start_percent": "Start", "end_percent": "End",
                   "downscale_after_skip": "Downscale after skip", "downscale_method": "Down method", "upscale_method": "Up method"},
    "perpneg": {"neg_scale": "Negative scale"},
    "slg": {"scale": "Scale", "block": "Block", "count": "Count", "start_percent": "Start", "end_percent": "End"},
    "detail": {"amount": "Amount", "start": "Start", "end": "End", "bias": "Bias", "exponent": "Exponent",
               "start_offset": "Start offset", "end_offset": "End offset", "fade": "Fade", "smooth": "Smooth",
               "cfg_scale_override": "CFG (0: the pass's)"},
    "easycache": {"reuse_threshold": "Threshold", "start_percent": "Start", "end_percent": "End"},
    "lazycache": {"reuse_threshold": "Threshold", "start_percent": "Start", "end_percent": "End"},
    "cutoff": {"weight": "Weight", "strong": "Strongly"},
    "rescalecfg": {"multiplier": "Multiplier"},
    "dynthres": {"mimic_scale": "Mimic CFG", "threshold_percentile": "Percentile", "mimic_mode": "Mimic schedule",
                 "mimic_scale_min": "Mimic minimum", "cfg_mode": "CFG schedule", "cfg_scale_min": "CFG minimum",
                 "sched_val": "Schedule value", "separate_feature_channels": "Channels apart",
                 "scaling_startpoint": "Scale from", "variability_measure": "Measure", "interpolate_phi": "Mix"},
    "autocfg": {"hard": "Hard", "top_k": "Top share", "reference": "Reference CFG (0: pass CFG)"},
    "skimmed": {"skimming_cfg": "Skimming CFG", "full_skim_negative": "Skim the negative fully", "flipping_off": "No flipping filter",
                "start_percent": "Start", "end_percent": "End", "flip_percent": "Flip at"},
    "nag": {"nag_scale": "Scale", "nag_alpha": "Alpha", "nag_tau": "Tau", "start_percent": "Start", "end_percent": "End"},
    "skipcfg": {"share": "Share of the steps"},
    "latecfg": {"share": "Share of the steps"},
    "deepcache": {"every": "A whole pass every", "depth": "Blocks worked out"},
    "spectrum": {"weight": "Follow the curve", "degree": "Curve degree", "ridge": "Smoothing", "window": "A pass every",
                 "growth": "Window growth", "warmup": "First steps worked out", "stop": "Worked out after"},
    "discardsigma": {},
    "a1111noise": {"source": "Drawn on (RNG)", "ensd": "ENSD"},
}


def sampling_table():
    # type: () -> List[Dict[str, Any]]
    """The sampling options as the page lists them, in the order they go on the model: each
    with its label, the models it works on ("unet", "dit" or "any"), what it cannot go with ("bound": bounded
    regions; "regions": any regions; regionLora: a LoRA in a region) and its settings with
    the defaults and limits sampling.clean() holds them to."""
    table = []  # type: List[Dict[str, Any]]
    for name in sampling.order():
        added = sampling.ADDED.get(name)
        if added is not None:
            settings, models, words = added["settings"], added["models"], added.get("labels") or {}
        else:
            _, _, settings, unet = sampling.OPTIONS[name]
            models = "dit" if name in sampling.DIT_ONLY or name in sampling.FAMILY_ONLY else ("unet" if unet else "any")
            words = SAMPLING_SETTING_LABELS.get(name, {})
        entry = {"name": name, "label": sampling._label(name), "models": models, "settings": []}  # type: Dict[str, Any]
        if added is not None:
            entry["addon"] = added["addon"]
        if name in sampling.FAMILY_ONLY:
            entry["families"] = list(sampling.FAMILY_ONLY[name])
        if name in sampling.SELF_ATTENTION:
            entry["clash"] = "bound"
        elif name == "perpneg":
            entry["clash"] = "regions"
        if name == "hypertile":
            entry["regionLora"] = True
        for key, (default, low, high) in settings.items():
            setting = {"key": key, "label": words.get(key, key.replace("_", " ").capitalize()), "default": default}  # type: Dict[str, Any]
            if isinstance(default, bool):
                setting["kind"] = "bool"
            elif isinstance(default, str):
                setting.update(kind="choice", choices=list(low or []))
            else:
                setting.update(kind="number", min=low, max=high, whole=isinstance(default, int))
            entry["settings"].append(setting)
        table.append(entry)
    return table


ADDON_TOOL_PREFIX = "addon:"


class AddonToolSaid(RuntimeError):
    """What a tool of Fix of an add-on did wrong, in the app's own words: said as it is."""


def addon_fields(entry):
    # type: (Dict[str, Any]) -> List[Dict[str, Any]]
    """The settings of a step of Adjust or a tool of Fix of an add-on, as the page draws them:
    [{"key", "label", "default", "kind" (number, bool or choice), and "min", "max", "whole" or
    "choices"}]."""
    fields = []
    for key, (default, low, high) in entry["settings"].items():
        field = {"key": key, "label": entry["labels"][key], "default": default}  # type: Dict[str, Any]
        if isinstance(default, bool):
            field["kind"] = "bool"
        elif isinstance(default, str):
            field.update(kind="choice", choices=low)
        else:
            field.update(kind="number", min=low, max=high, whole=isinstance(default, int))
        fields.append(field)
    return fields


# The jobs whose pictures are variants of one picture, to be chosen from.
VARIANT_TOOLS = ("repaint", "redraw", "instruct", "extend", "addon_tool")


def tool_of(kind, request):
    # type: (str, Dict[str, Any]) -> Tuple[str, str]
    """The tool of Fix a job of variants is of: an edit model works for Change, Colorize and Relight,
    each add-on's tool is one of its own."""
    return kind, str(request.get("tool") or "")


def carried(params):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """A version's params as a tool other than Adjust carries them into what it makes: without
    Adjust's grade, which is of that version alone. Adjust opens a version as a grade of another
    by these marks (adjust_source())."""
    if "adjust" not in params and params.get("fixed") != ADJUSTED:
        return params
    return dict((key, value) for key, value in params.items()
                if key != "adjust" and not (key == "fixed" and value == ADJUSTED))


def regions_as_written(given):
    # type: (Any) -> Any
    """A picture's regions with each part's words as they were written, before its cards were
    put into them, for the form and for recipes. Regions that do not have their words apart
    (a picture made like another) have the cards' words in them already: no cards twice."""
    if not isinstance(given, dict):
        return given
    if not isinstance(given.get("own"), dict):
        return dict((key, value) for key, value in given.items() if key != "cards")
    own = given["own"]
    made = dict((key, value) for key, value in given.items() if key != "own")
    for key in ("prompts", "negatives"):
        if isinstance(own.get(key), list):
            made[key] = own[key]
    return made


def too_long(words):
    # type: (Any) -> str
    """Why words (a form, or what was put together of it) cannot be used: they are never cut short unsaid."""
    for key, said in (("prompt", "The prompt is too long: %d characters with its styles, %d at most."),
                      ("negative", "The negative prompt is too long: %d characters with its styles, %d at most.")):
        text = words.get(key) if isinstance(words, dict) else None
        if isinstance(text, str) and len(text) > MAX_TEXT:
            return said % (len(text), MAX_TEXT)
    return ""


def switch_conflict(request):
    # type: (Dict[str, Any]) -> Optional[str]
    """Why a request cannot go on with a second checkpoint part-way, or None. What NyxDiffusion
    puts on the model for a pass (regions, sampling options, a mix, a LoRA over the steps, the
    references) is on the first checkpoint only: the second would draw without it."""
    if not request.get("switch"):
        return None
    from . import lora_steps

    named = [("regions", "regions"), ("sampling", "sampling options"), ("mix", "a checkpoint mix"), ("refs", "reference pictures"),
             ("controls", "ControlNet units")]
    for key, what in named:
        if request.get(key):
            return "A second checkpoint cannot use %s when continuing a pass. They apply only to the first." % what
    try:
        if lora_steps.split(str(request.get("prompt") or ""), int(request.get("steps") or 25))[1]:
            return "Continuing with a second checkpoint cannot use a LoRA whose weight changes over steps."
    except ValueError:
        return None  # lora_steps_problem() says what is wrong with it
    return None
FINISH_OWN = ("upscaler", "scale", "denoise")  # what of finishing can be set by hand over the host's own
# Repainting a spot by a description: how strongly the model goes over it, and how many tries.
REPAINT = {"strength": 0.75, "count": 1}
# Soft edges in Repaint: how wide the edge over which the repaint fades into the picture is,
# in pixels; without soft edges it is the host's usual 8.
SOFT_EDGE = 24
# Why a finish did not follow the character reference its picture was made with (how["look_not"]).
LOOK_TILES = "Tiled Hires fix cannot follow a character reference: each tile would take the whole of it."
LOOK_MODEL = "This checkpoint cannot follow a character reference."
LOOK_GONE = "The character reference is not here any more."
# The widest soft edge the page may ask for.
MOST_EDGE = 64
REPAINT_LIMITS = {"strength": (0.2, 1.0), "count": (1, 64)}
# Taking a thing away: the spot filled from around it, then a light pass over it (0: the fill
# alone, one picture, no model).
TAKE = {"strength": 0.3}
# A face put on from another picture: the words of the pass when none are given, and its strength.
FACE_WORDS = "face, portrait"
FACE = {"strength": 0.8}


# What of a picture's settings is its checkpoint's: another one a repair is made with takes its own.
OF_THE_CHECKPOINT = ("steps", "cfg", "guidance", "sampler", "scheduler", "vae", "shift", "prediction", "merge", "mix", "switch",
                     "clipSkip", "sampling", "turbo")


def face_words(prompt):
    # type: (str) -> str
    """The words of a face put on when none are given: who is in the picture and its quality
    tags, from the picture's own words, then FACE_WORDS. The rest of them would hold the old
    face (its eye colour, its hair) against the new one; with no one named, the model draws
    steam or dirt on the cheeks instead of a face."""
    kept = []
    for piece in prompt.split(","):
        tag = piece.strip()
        if tag.lower() in tipo.QUALITY or (tag.lower() in tipo.SPECIAL and tag.lower() != "no humans"):
            kept.append(tag)
    return ", ".join(kept + [FACE_WORDS])
TAKE_LIMITS = {"strength": (0.0, 0.8)}
# Redrawing a whole picture with new words (image to image): how much may change, how many tries.
REDRAW = {"strength": 0.5, "count": 1}
REDRAW_LIMITS = {"strength": (0.1, 1.0), "count": (1, 64)}
# Editing with words (an edit model, FLUX.2 Klein): how many tries.
INSTRUCT = {"count": 1}
# Other pictures Change may read beside the picture ("put her in the room of picture 2"):
# Qwen-Image-Edit's encoder reads three pictures in all.
EDIT_REFERENCES = 2
INSTRUCT_LIMITS = {"count": (1, 64)}
# Extending the canvas: how much of the new margins' start (the picture's stretched edge) is
# drawn over, and how many tries.
EXTEND = {"strength": 1.0, "count": 1}
EXTEND_LIMITS = {"strength": (0.5, 1.0), "count": (1, 64)}
# The most variants an add-on tool makes at once, as for every tool.
ADDON_TOOL_MOST = 64
VARIATION = (0.02, 1.0)   # how different "more like this" may be
VARIATION_DEFAULT = 0.25
MAX_TEXT = 20000
COPIES = 8               # the smaller copies Adjust's preview keeps
COMIC_PAGE = "A comic page is adjusted panel by panel: adjust its pictures, then open the page again."
MAX_FINISH = 64           # pictures taken from a folder by one request: the page asks for the next ones until it has all
MAX_IMPORT = 64 * 1024 * 1024
FOLDER_PICTURES = (".png", ".jpg", ".jpeg", ".webp")  # what a folder to finish is taken from
# Why a film cannot follow another one in a way of video.FOLLOWED here: the preprocessor's files.
FOLLOW_LACKS = {
    "pose": "Following a pose needs the DWPose files yolox_l.onnx and dw-ll_ucoco_384_bs5.torchscript.pt in the engine's preprocessors folder. Without them, follow the outlines.",
    "depth": "Following the depth needs a Depth Anything V2 file in the engine's preprocessors folder. Without it, follow the outlines.",
}
CARD_FAVOURITES = "card-favourites.json"  # in the data folder: [[source, name], ...]
# The key a route that needs to know who asks finds the client's address under. It is set by
# the framework glue after the query or the body is read, over anything sent with that name.
CLIENT = "\u0000client"


def model_folders_of(host):
    # type: (Any) -> Dict[str, List[str]]
    """The folders each kind of model is kept in, as the host says them, for the server's index
    of them (app/server/src/models.rs); none for a host that cannot say."""
    try:
        found = host.model_folders() or {}
    except Exception:
        found = {}
    return dict((kind, [str(folder) for folder in (found.get(kind) or [])]) for kind in model_index.KINDS)


def part_folders_of(host):
    # type: (Any) -> Dict[str, List[str]]
    """The folders of the parts of a model loaded in parts, for downloads into them (hf.rs)."""
    from .host import PART_KINDS

    try:
        found = host.part_folders() or {}
    except Exception:
        found = {}
    return dict((kind, [str(folder) for folder in (found.get(kind) or [])]) for kind in PART_KINDS)


def kit_folders_of(host, data_dir):
    # type: (Any, str) -> Dict[str, List[str]]
    """The folders the optional tools read their models from, the one to download into first, for
    the server's installer of them (app/server/src/kits.rs): the host's own kinds, the ones beside
    its model folders (LaMa, SAM, the tagger), the text tool's own, and the checkpoints' for the
    models offered to one who has none."""
    from .host import KIT_KINDS
    from .tools.textfix import neural

    try:
        found = host.kit_folders() or {}
    except Exception:
        found = {}
    made = dict((kind, [str(folder) for folder in (found.get(kind) or [])]) for kind in KIT_KINDS)
    made["textfix"] = [neural.model_dir()]
    made.update(part_folders_of(host))
    listed = model_folders_of(host)
    for kind in ("checkpoints", "loras"):
        made[kind] = listed.get(kind) or []
    for kind, reader in (("inpaint", fill), ("sams", segment), ("taggers", tagger)):
        made[kind] = reader.folders_of(listed, data_dir)
        # Several names beside each model folder: the one that is there goes before the usual name,
        # the places themselves stay in the host's order.
        places = [os.path.dirname(folder) for folder in made[kind]]
        made[kind].sort(key=lambda folder: (places.index(os.path.dirname(folder)), not os.path.isdir(folder)))
    return made


def is_loopback(address):
    # type: (str) -> bool
    """Whether a client address is this machine itself (127.0.0.0/8, ::1, ::ffff:127.x)."""
    import ipaddress
    try:
        found = ipaddress.ip_address(str(address or "").split("%")[0])
    except ValueError:
        return False
    mapped = getattr(found, "ipv4_mapped", None)
    return bool((mapped or found).is_loopback)


def open_folder(path):
    # type: (str) -> None
    """Open a folder in the file manager of the machine this runs on."""
    import subprocess
    import sys
    if os.name == "nt":
        os.startfile(path)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])


def wants_client(handler):
    """Mark a route's handler as one that is given the client's address under CLIENT."""
    def route(given):
        return handler(given)
    route.wants_client = True  # type: ignore[attr-defined]
    return route


class Works(object):
    """One NyxDiffusion: its host, its library and its queue."""

    def __init__(self, host, folder=None, styles=None):
        # type: (Host, Optional[str], Optional[str]) -> None
        self.host = host
        self.host.parts_chosen = self.checkpoint_defaults  # a text encoder or a VAE chosen for a model only the core knows
        self.folder = folder or DATA_DIR
        self._folders_lock, self._folders_stamp = threading.Lock(), 0  # connect_folders
        self._folders, self._folders_there, self._folders_next = {}, set(), 0.0
        styles = styles or STYLES_DIR
        # Add-ons: folders of data (packs, LUTs, fonts, presets, recipes) switched on (addons.py).
        # The add-ons are the app's server's (addon_store.rs): it tells this engine when they
        # change (answer_worker_addons_changed) and asks why one could not be loaded.
        self.addons = Addons(os.path.join(self.folder, "addons"), clean=jobs_module.SERVER is None)
        self.templates = mockups.Templates(self.addons.mockup_folders)
        # The packs of NyxDiffusion's own folder come before the host's, the add-ons' after.
        self.cards = Cards(lambda: csv_files(styles) + list(host.style_files()) + self.addons.card_files())
        self.library = Library(self.folder, prune=jobs_module.SERVER is None)
        self.library.card_of = self.cards.get
        # A picture per card for Compose's tiles: chosen, made for it, or Style Grid's (card_pictures.py).
        self.card_pictures = CardPictures(os.path.join(self.folder, "card_pictures"), StyleGrid(host.stylegrid))
        # Wildcard lists for __name__ in the words: the user's folder first, then the add-ons'.
        self.wildcard_folder = os.path.join(self.folder, "wildcards")
        # Pictures edited in another program (edits.py). The server answers the routes and watches
        # the folder (edits.rs); the engine never watches it, or a save would come back twice.
        self.edits = edits.Edits(os.path.join(self.folder, "edits"), self._bring_edit)
        self.recipes = recipes.Recipes(os.path.join(self.folder, "recipes"), lambda: self.addons.files("recipes"))
        # How the page is laid out (setups.py): the setup in use and the saved ones.
        self.setups = setups.Setups(self.folder, lambda: self.addons.files("setups"))
        self.references = References(os.path.join(self.folder, "references"))
        # The host's checkpoints, LoRAs and embeddings, as files beside them say (model_index.py).
        self.model_index = ModelIndex(self._listed_folders, os.path.join(self.folder, "models-index.json"))
        # NyxDiffusion's own notes on them: favourites, weight, chosen trigger words (model_notes.py).
        self.model_notes = ModelNotes(os.path.join(self.folder, "model-notes.json"))
        # Civitai: search, downloads into the host's folders, lookups by hash (civitai.py).
        self.civitai_key = civitai.Key(os.path.join(self.folder, "civitai-key.json"))
        self.civitai = civitai.Client(self.civitai_key.get)
        # A downloaded model is offered at once: the host lists its folders again when one is in.
        self.downloads = civitai.Downloads(self.civitai, host.model_folders, refreshed=host.refresh_models)
        # Drafts on Civitai through its MCP server (civitai_post.py): a client for each sending.
        self.civitai_mcp = lambda: civitai_post.Mcp(self.civitai_key.get)
        # How the picture being made looks, for the page's tile (live.py).
        self.live = host.live = Live()
        self._making = threading.local()  # the job of this thread, for how long its pictures take
        self.library.clock = self._took
        self.queue = make_queue(self._run, host.progress, host.interrupt, host.steps, host.stage)
        # Under the app the server keeps the pictures made (their PNG, small JPEG and row); the
        # engine on its own keeps them itself.
        if isinstance(self.queue, ServerQueue):
            self.library.keeper = self.queue.hand
        else:
            self.library.needed = self.queue.in_use
        # Adjust: looks of their own, and the smaller copies a preview is worked out on.
        self.looks = adjust.Looks(os.path.join(self.folder, "looks.json"), self._addon_looks)
        # LUTs taken in (.cube files): a LUT step names one by id and is looked up here.
        self.luts = luts.Luts(os.path.join(self.folder, "luts"), lambda: self.addons.files("luts"), clean=False)
        self.addons.changed.append(self.luts.forget)
        # The sampling options of the add-ons that are on, loaded now and whenever one is switched.
        self.addons.changed.append(self.load_addon_sampling)
        self.stopped_addons = self._leave_out_the_broken()
        self.started_as = os.urandom(8).hex()  # this start of the engine, for a page that says a thing of it once
        self.load_addon_sampling()
        self._left_out = ""
        adjust.use_luts(self.luts)
        self._copies = OrderedDict()  # type: OrderedDict
        # The variants each tool of Fix made of a picture, since the start: {picture: {tool: [the ids of a job]}}.
        self._variants = OrderedDict()  # type: OrderedDict
        self._copies_lock = threading.Lock()
        self._settings_file = os.path.join(self.folder, "settings.json")
        # The app's server writes the way of finishing into it too (settings.rs): both take
        # settings.json.lock while they read and write it.
        self._settings_guard = Guard(self._settings_file, lambda: None)
        self._lock = threading.Lock()
        # Sheet pictures still shown as they were half-way (the app was closed before they were
        # carried on) are carried on now, behind whatever is asked for.
        self._go_on_later(self.library.early())

    # ------------------------------------------------------------ the request

    def clean(self, given):
        # type: (Any) -> Dict[str, Any]
        """A request with every value usable: numbers in their limits, a sampler and a
        scheduler the host has. Sizes are multiples of 8."""
        given = given if isinstance(given, dict) else {}
        request = dict(DEFAULTS, **self.host.defaults())
        for key in ("prompt", "negative"):
            if isinstance(given.get(key), str):
                request[key] = given[key][:MAX_TEXT]
        for key, (low, high) in LIMITS.items():
            value = given.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                continue
            value = max(low, min(high, value))
            request[key] = float(value) if key == "cfg" else int(round(value))
        for key in ("width", "height"):
            request[key] = max(LIMITS[key][0], int(round(request[key] / 8.0)) * 8)
        # One picture at a time is said by leaving it out, and so on a host that makes no other way.
        if request.get("batch", 1) <= 1 or not self.host.batches():
            request.pop("batch", None)
        for key, names in (("sampler", self.host.samplers()), ("scheduler", self.host.schedulers())):
            if isinstance(given.get(key), str) and given[key] in names:
                request[key] = given[key]
            elif request[key] not in names:
                request[key] = names[0] if names else ""
        # "" is the checkpoint the host has loaded; a name the host does not have is taken as that.
        if isinstance(given.get("model"), str) and given["model"] in self.host.models():
            request["model"] = given["model"]
        # A VAE the host does not have is the checkpoint's own.
        request["vae"] = given["vae"] if isinstance(given.get("vae"), str) and given["vae"] in self.host.vaes() else ""
        # A transparent background (LayerDiffuse, SDXL), where the host has its files.
        if given.get("transparent") is True and self.host.transparent():
            request["transparent"] = True
        # The prompt as it is written: no caption is made of it (Ideogram 4).
        if given.get("asWritten") is True:
            request["asWritten"] = True
        # A picture that tiles: its edges wrap round, or its left and right only for a 360°
        # panorama ("across"). The engine checks the checkpoint.
        if given.get("seamless") is True or given.get("seamless") == "across":
            request["seamless"] = given["seamless"]
        shift = given.get("shift")
        if isinstance(shift, (int, float)) and not isinstance(shift, bool) and shift == shift and shift > 0:
            request["shift"] = float(max(SHIFT_LIMITS[0], min(SHIFT_LIMITS[1], shift)))
        guidance = given.get("guidance")
        if isinstance(guidance, (int, float)) and not isinstance(guidance, bool) and guidance == guidance and guidance > 0:
            request["guidance"] = float(max(GUIDANCE_LIMITS[0], min(GUIDANCE_LIMITS[1], guidance)))
        # A second noise mixed into the seed's, as A1111's variation seed: its strength, and its seed (-1: random).
        variation, other = given.get("variation"), given.get("subseed")
        if isinstance(variation, (int, float)) and not isinstance(variation, bool) and 0 < variation < float("inf") \
                and isinstance(other, int) and not isinstance(other, bool):
            request["variation"] = max(0.001, round(min(1.0, float(variation)), 3))
            request["subseed"] = max(-1, min(seeds.MOST, other))
        if given.get("prediction") in PREDICTIONS:
            request["prediction"] = given["prediction"]
        # The recipe the form was set from: its pictures are shown on the recipe's card.
        if isinstance(given.get("recipe"), str) and re.match(r"^[0-9a-f]{32}\Z", given["recipe"]):
            request["recipe"] = given["recipe"]
        # The cards the request is put together from; those no pack has any more are left out.
        request["cards"] = self.cards.clean(given.get("cards"))
        # The reference cards to follow, each in a way this host can.
        request["refs"] = self.references.clean(given.get("refs"), [way["kind"] for way in self.host.references(request.get("model"))])
        # ControlNet units (nyxdiffusion.controls): in any way the host's ControlNet can.
        found = controls.clean(given.get("controls"), self._control_types(), lambda card: self.references.path(card) is not None)
        if found:
            request["controls"] = found
        # Regions of the frame with words of their own: bands, a 2 × 2 grid or painted parts,
        # each part with cards of its own, cleaned as the request's are.
        found = regions.clean(given.get("regions"), self.cards.clean)
        if found is not None:
            request["regions"] = found
        # Options of the host's own extensions (sampling.py); all off unless asked for.
        options = sampling.clean(given.get("sampling"))
        if options is not None:
            request["sampling"] = options
        # A second checkpoint mixed into the model for this pass only, nothing saved:
        # {"model": its name, "ratio": its share}. Left out when the host has no such model.
        mix = given.get("mix")
        if isinstance(mix, dict) and isinstance(mix.get("model"), str) and mix["model"] in self.host.models() \
                and mix["model"] != request.get("model"):
            ratio = mix.get("ratio")
            if isinstance(ratio, bool) or not isinstance(ratio, (int, float)) or ratio != ratio:
                ratio = 0.5
            request["mix"] = {"model": mix["model"], "ratio": round(max(MIX_LIMITS[0], min(MIX_LIMITS[1], float(ratio))), 3)}
        # A second checkpoint the sheet's pass goes on with from a share of its steps, as the
        # A1111 family's refiner: {"model": its name, "at": the share}. Left out as "mix" is.
        switch = given.get("switch")
        if isinstance(switch, dict) and isinstance(switch.get("model"), str) and switch["model"] in self.host.models() \
                and switch["model"] != request.get("model"):
            at = switch.get("at")
            if isinstance(at, bool) or not isinstance(at, (int, float)) or at != at:
                at = 0.5
            request["switch"] = {"model": switch["model"], "at": round(max(SWITCH_LIMITS[0], min(SWITCH_LIMITS[1], float(at))), 3)}
        # Checkpoints merged for this pass, nothing saved (the Merge station's trial sheet; a
        # picture made so is finished on the same merge): nyxdiffusion.merging's recipe, its first
        # checkpoint the request's. Left out where the host cannot merge or the recipe is wrong
        # (answer_sheet says why first).
        merge = given.get("merge")
        if isinstance(merge, dict) and self.host.merges():
            try:
                recipe = merging.clean(merge, self.host.models(), self.host.loras())
            except merging.Refused:
                recipe = None
            if recipe is not None:
                request["merge"] = recipe
                request["model"] = recipe["a"]
                request.pop("mix", None)
                request.pop("switch", None)
        return request

    def clean_finish(self, given):
        # type: (Any) -> Dict[str, Any]
        """How pictures are finished. The enlarging (upscaler, scale, strength) is what was set
        by hand in the page, the keys named in "own"; what was not set by hand is FINISH."""
        given = given if isinstance(given, dict) else {}
        # The page says which values were set by hand. A way of finishing that does not say it
        # (a recipe, a call made without the page) means every value it gives.
        if isinstance(given.get("own"), list):
            own = [key for key in FINISH_OWN if key in given["own"]]
        else:
            own = [key for key in FINISH_OWN if key in given]
        how = dict(FINISH)
        for key, (low, high) in FINISH_LIMITS.items():
            value = given.get(key) if key in own else None
            if not isinstance(value, bool) and isinstance(value, (int, float)) and value == value:
                how[key] = round(max(low, min(high, float(value))), 3)
        names = self.host.upscalers()
        wanted = given.get("upscaler") if "upscaler" in own else None
        how["upscaler"] = wanted if isinstance(wanted, str) and wanted in names else self.host.usual_upscaler()
        how["own"] = own
        # Detailing is on unless it was turned off, and off where there is nothing to do it with.
        # The picture's pose reference followed in finishing too, as the host's hires option
        # does; off unless asked for. A character or style reference is in the picture already.
        how["pose"] = given.get("pose") is True
        # A tiled finish (tiled.py): the model goes over a large picture in tiles of its own
        # size. Off unless asked for; it changes nothing where the picture is one tile.
        how["tiles"] = given.get("tiles") is True
        # Enlarging only: the upscaler alone, no pass of the model over the picture (detailing,
        # when on, still goes over the parts it finds). Off unless asked for.
        how["enlarge_only"] = given.get("enlarge_only") is True
        # A1111's Hires steps: so many are run, all of them, at any strength. 0: the share of the
        # picture's own steps that the strength is.
        steps = given.get("hires_steps")
        how["hires_steps"] = max(0, min(LIMITS["steps"][1], steps)) if isinstance(steps, int) and not isinstance(steps, bool) else 0
        how["steps"] = detail.clean_steps(given.get("steps"))
        how["detail"] = given.get("detail") is not False and bool(self.detail_plan(how["steps"]))
        return how

    def checkpoint_defaults(self):
        # type: () -> Dict[str, Dict[str, Any]]
        """The user's own defaults of each checkpoint (model_notes "defaults"), under the name
        the host gives the checkpoint."""
        return dict((name, dict(mine["defaults"])) for name, (_, mine) in self._checkpoints_by_name().items()
                    if mine.get("defaults"))

    def checkpoint_lines(self):
        # type: () -> Dict[str, str]
        """The line of models each checkpoint belongs to (NoobAI, Pony...), under the name the
        host gives it: the one set in its own defaults, else what its files say; none where
        neither says."""
        made = {}
        for name, (entry, mine) in self._checkpoints_by_name().items():
            line = (mine.get("defaults") or {}).get("line") or entry.get("line") or ""
            if line:
                made[name] = line
        return made

    def _listed_folders(self):
        # type: () -> Dict[str, List[str]]
        """The folders the index lists each kind from. Checkpoints are listed from the diffusion
        models' folders too: Anima, FLUX, Z-Image and the like are kept there."""
        found = model_folders_of(self.host)
        found["checkpoints"] = found["checkpoints"] + part_folders_of(self.host)["diffusion_models"]
        return found

    def _models_shown(self, kind, query=""):
        # type: (str, str) -> List[Dict[str, Any]]
        """The index's models of a kind, without the files of the diffusion models' folders the
        host makes no pictures with (a video model, a part of another tool)."""
        entries = self.model_index.list(kind, query)
        if kind != "checkpoints":
            return entries
        own = model_folders_of(self.host)["checkpoints"]
        offered = set(str(name).replace("\\", "/").lower() for name in self.host.models())
        return [entry for entry in entries if entry["file"].lower() in offered
                or any(os.path.isfile(os.path.join(folder, entry["file"])) for folder in own)]

    def _checkpoints_by_name(self):
        # type: () -> Dict[str, Tuple[Dict[str, Any], Dict[str, Any]]]
        """{the host's name of a checkpoint: (its index entry, its note)}. The host's name and
        the index's file are matched by their path without the host's [hash], else by the
        file's name alone."""
        try:
            entries = self.model_index.list("checkpoints")
        except Exception:
            return {}
        by_path = {}
        for entry in entries:
            mine = self.model_notes.find("checkpoints", entry["file"], entry.get("sha256") or "", entry.get("size") or 0)
            # Of one name in two folders the first is the one that is loaded.
            by_path.setdefault(entry["file"].replace("\\", "/").lower(), (entry, mine))
        if not by_path:
            return {}
        by_name = {}
        for path, found in by_path.items():
            by_name.setdefault(path.rsplit("/", 1)[-1], found)
        made = {}
        for name in self.host.models():
            path = re.sub(r"\s*\[[0-9a-fA-F]+\]\s*$", "", str(name)).replace("\\", "/").lower()
            found = by_path.get(path) or by_name.get(path.rsplit("/", 1)[-1])
            if found:
                made[name] = found
        return made

    def finish_for(self, how, model):
        # type: (Dict[str, Any], Any) -> Dict[str, Any]
        """How a picture made with `model` is finished: what was set by hand as it was, the rest
        from that checkpoint's own defaults where it has them (scale, denoise, upscaler)."""
        mine = self.checkpoint_defaults().get(str(model or "")) or {}
        if not mine:
            return how
        made = dict(how)
        for key, (low, high) in FINISH_LIMITS.items():
            if key not in how.get("own", []) and isinstance(mine.get(key), (int, float)):
                made[key] = round(max(low, min(high, float(mine[key]))), 3)
        if "upscaler" not in how.get("own", []) and mine.get("upscaler") in self.host.upscalers():
            made["upscaler"] = mine["upscaler"]
        return made

    def _tagger(self):
        """The tagger on disk (nyxdiffusion.tagger), kept once found; None where there is none."""
        try:
            folder = tagger.find(tagger.folders_of(self.host.model_folders(), self.folder))
        except Exception:
            folder = None
        if folder is None:
            return None
        kept = getattr(self, "_tagger_kept", None)
        if kept is None or kept.folder != folder:
            kept = self._tagger_kept = tagger.Tagger(folder)
        return kept

    def _tag_lists(self):
        """(the tag lists, the tagger's list or None, the data folder's tags folder)."""
        found = self._tagger()
        listed = os.path.join(found.folder, "selected_tags.csv") if found is not None else None
        if not hasattr(self, "_tag_list"):
            self._tag_list = tag_list.TagList()
        return self._tag_list, listed, os.path.join(self.folder, "tags")

    def _lama(self):
        """LaMa when its file is on disk (nyxdiffusion.fill), else None; kept once found."""
        try:
            path = fill.find_lama(fill.folders_of(self.host.model_folders(), self.folder))
        except Exception:
            path = ""
        kept = getattr(self, "_lama_kept", None)
        if not path:
            self._lama_kept = None
        elif kept is None or kept.path != path:
            self._lama_kept = fill.Lama(path, self.host.make_room)
        return self._lama_kept

    def anatomy_filler(self):
        """LaMa for what the anatomy tool erases, as its fill(rgb, hole) -> rgb; None without its file."""
        lama = self._lama()
        if lama is None:
            return None
        import numpy as np

        # On the engine's turn: a generation is not to lose the card under it.
        turn = getattr(self.host, "_run", None) or (lambda work: work())

        def filled(rgb, hole):
            picture, spot = Image.fromarray(rgb), Image.fromarray(hole.astype(np.uint8) * 255)
            return np.asarray(turn(lambda: lama.fill(picture, spot)))

        return filled

    def _tipo(self):
        """The TIPO models on disk (nyxdiffusion.tipo), the smallest first; each kept once found."""
        try:
            folders = tipo.find(tipo.folders_of(self.host.model_folders(), self.folder))
        except Exception:
            folders = []
        kept = getattr(self, "_tipo_kept", {})
        self._tipo_kept = dict((folder, kept.get(folder) or tipo.Tipo(folder)) for folder in folders)
        return list(self._tipo_kept.values())

    def answer_write_out(self, body):
        """Short words written out by TIPO: body {"words", "width", "height", "seed",
        "negative": whose tags are not added}. Answers {"text": the words with TIPO's after them,
        "added", "model"}."""
        body = body or {}
        words = str(body.get("words") or "")
        found = self._tipo()
        if not found:
            return 404, {"error": "No TIPO model is on disk: put TIPO-100M or TIPO-200M's folder (config.json, its "
                                  ".safetensors and tokenizer.model) into a TIPO folder beside the models."}
        if not words.strip():
            return 400, {"error": "Write a short prompt first: TIPO expands it."}
        try:
            width, height = int(body.get("width") or 1024), int(body.get("height") or 1024)
            seed = int(body.get("seed") if body.get("seed") is not None else -1)
        except (TypeError, ValueError):
            return 400, {"error": "The size and the seed are whole numbers."}
        if seed < 0:
            seed = random.randrange(2 ** 31 - 1)
        seed = min(seed, seeds.MOST)
        lists, listed, folder = self._tag_lists()
        chosen = next((one for one in found if one.name == body.get("model")), found[0])
        try:
            made = chosen.expand(words, width, height, seed, lists.categories(listed, folder), str(body.get("negative") or ""))
        except Exception as error:
            return 500, {"error": "%s could not write the words out: %s" % (chosen.name, str(error) or type(error).__name__)}
        made["seed"] = seed
        return 200, made

    def answer_tag_list(self):
        """The booru tags offered while the words are typed (nyxdiffusion.tag_list): the
        tagger's own list and the lists in the data folder's "tags" folder."""
        lists, listed, folder = self._tag_lists()
        made = lists.get(listed, folder)
        made["folder"] = os.path.join(self.folder, "tags")
        return 200, made

    def _captioners(self):
        """The captioners on disk (nyxdiffusion.captioner), Florence-2 first; each kept once
        found, its model loaded at its first picture."""
        try:
            folders = captioner.find(captioner.folders_of(self.host.model_folders(), self.folder))
        except Exception:
            folders = []
        kept = getattr(self, "_captioners_kept", {})
        self._captioners_kept = dict((folder, kept.get(folder) or captioner.Captioner(folder, self.host.make_room, self.queue.busy))
                                     for folder in folders)
        return list(self._captioners_kept.values())

    def answer_describe(self, data, query):
        """A picture described in sentences: the picture in the body (one dropped on the page),
        or query["id"], a picture of the library. query["captioner"]: which, by name; the first
        found when it is not given or not found."""
        query = query or {}
        found = self._captioners()
        if not found:
            return 404, {"error": "No picture description model on disk: put a Florence-2, Qwen-VL or JoyCaption model "
                                  "folder (config.json and .safetensors) in Captioners beside the models."}
        chosen = next((one for one in found if one.name == query.get("captioner")), found[0])
        image = None
        if data:
            if len(data) > MAX_IMPORT:
                return 400, {"error": "That file is too large."}
            try:
                image = brought.brought(data)
            except Exception:
                return 400, {"error": "That file is not a picture."}
        elif query.get("id"):
            image = self.library.open(str(query["id"]))
        if image is None:
            return 400, {"error": "Give a picture to describe."}
        try:
            return 200, chosen.describe(image)
        except Exception as error:
            return 500, {"error": "%s could not describe the picture: %s" % (chosen.name, str(error) or type(error).__name__)}

    def region_check(self, image, params):
        """Whether each region's character is where its region is (nyxdiffusion.region_check),
        read by the tagger; None where there is no tagger. A check that fails says so and the
        picture is kept as it is."""
        found = self._tagger()
        if found is None:
            return None
        try:
            return region_check.check(image, str(params.get("prompt") or ""), params["regions"],
                                      lambda part: found.seen(part, region_check.GENERAL), found.vocabulary(), self._faces(image))
        except Exception as error:
            return {"error": str(error) or type(error).__name__}

    def _faces(self, image):
        """The face boxes the host's face detector finds in a picture, or None where it has none
        or finds none (the check then reads each region's part of the frame)."""
        try:
            if not detail.available():
                return None
            path = next((one for one in self.host.detectors() if "face" in os.path.basename(one).lower()), None)
            if path is None:
                return None
            boxes = [mask.getbbox() for _, mask in detail.find(image, path, 0.3)]
            return [box for box in boxes if box] or None
        except Exception:
            return None

    def answer_tags(self, data, query):
        """Booru tags read off a picture: the picture in the body (one dropped on the page), or
        query["id"], a picture of the library. query["general"], ["character"]: the thresholds."""
        query = query or {}
        found = self._tagger()
        if found is None:
            return 404, {"error": "No tagger is on disk: put a WD tagger's folder (model.onnx and selected_tags.csv) "
                                  "into a Taggers folder beside the models."}
        image = None
        if data:
            if len(data) > MAX_IMPORT:
                return 400, {"error": "That file is too large."}
            try:
                image = brought.brought(data)
            except Exception:
                return 400, {"error": "That file is not a picture."}
        elif query.get("id"):
            image = self.library.open(str(query["id"]))
        if image is None:
            return 400, {"error": "Give a picture to read the tags of."}

        def threshold(key, default):
            try:
                return max(0.05, min(0.99, float(query.get(key))))
            except (TypeError, ValueError):
                return default

        return 200, found.tags(image, threshold("general", tagger.GENERAL), threshold("character", tagger.CHARACTER))

    def _segmenter(self):
        """The SAM model on disk (nyxdiffusion.segment), SAM 2 first, or None; kept once found."""
        try:
            found = segment.find(segment.folders_of(self.host.model_folders(), self.folder))
        except Exception:
            found = []
        kept = getattr(self, "_segmenter_kept", None)
        if not found:
            self._segmenter_kept = None
        elif kept is None or kept.folder != found[0]:
            self._segmenter_kept = segment.Segmenter(found[0], self.host.make_room)
        return self._segmenter_kept

    def _finds(self):
        """What a mask can be found of: "face", "hand", "body" by the host's detectors, and
        "figure" and "background" by its background removal model."""
        try:
            found = segment.finds(self.host.detectors()) if detail.available() else []
        except Exception:
            found = []
        return found + (["figure", "background"] if self._background_model() else [])

    def _colour_models(self):
        try:
            return list(self.host.colour_models())
        except Exception:
            return []

    def _background_model(self):
        """The background removal model to use: the first by name, the lite ones last."""
        try:
            models = list(self.host.background_models())
        except Exception:
            models = []
        models.sort(key=lambda name: ("lite" in name.lower(), name.lower()))
        return models[0] if models else ""

    def _figure(self, image):
        """The figure of a picture as a grey mask, or None when the host has no model for it."""
        model = self._background_model()
        return (self.host.figure_mask(image, model), model) if model else (None, "")

    def answer_collage(self, body):
        """Pictures laid on a canvas made into a picture of their own (nyxdiffusion.collage): a
        new sheet of one, picked, its words those of the pieces, its settings those of the first
        piece. Answers with the picture and the tray; the page opens it in Redraw."""
        try:
            asked = collage.clean(body)
        except collage.Refused as error:
            return 400, {"error": str(error)}
        records = []

        def open_picture(picture_id):
            source = self.library.latest(picture_id)
            record = self.library.get(source) if source else None
            if record is not None:
                records.append(record)
            return self.library.open(source) if record is not None else None

        has_model = bool(self._background_model())
        try:
            made = collage.compose(asked, open_picture, (lambda image: self._figure(image)[0]) if has_model else None)
        except collage.Refused as error:
            return 404, {"error": str(error)}
        # The background picture is opened first, when there is one; the pieces after it.
        behind = records[0] if "id" in asked["background"] else None
        pieces = records[1:] if behind is not None else records
        params = dict(carried(pieces[0]["params"]))
        # What was this piece's own and not the collage's: its own words and cards, its regions,
        # what was done to it.
        for key in ("own", "drawn", "repaint", "redraw", "instruct", "extend", "addon_tool", "repair", "fixed", "regions", "imported", "like", "references", "controls"):
            params.pop(key, None)
        words = collage.words_of([str(record["params"].get("prompt") or "") for record in pieces],
                                 str(behind["params"].get("prompt") or "") if behind is not None else "")
        params.update(prompt=words[:MAX_TEXT], width=asked["width"], height=asked["height"], collage=len(asked["pieces"]))
        record = self.library.add(made, params, uuid.uuid4().hex)
        self.library.mark(record["id"], {"picked": True})
        return 200, {"picture": self.library.get(record["id"]), "tray": self.library.tray(),
                     "cut": has_model}

    # The longest side the depth reader is shown a picture at: finer is slower, not better.
    DEPTH_SIDE = 1024

    def answer_worker_depth(self, body):
        """For the app's server, which keeps a depth map beside each picture for Adjust's depth
        of field (app/server/src/grade.rs): the depth of the picture body["id"] by the host's first
        depth reader, near bright, as a grey PNG of the picture's size in base64, and the reader's
        name. "map" None when the host has no depth reader on disk: nothing is downloaded."""
        picture_id = (body or {}).get("id") if isinstance(body, dict) else None
        image = self.library.open(picture_id) if isinstance(picture_id, str) and picture_id else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        readers = self.host.depth_readers()
        if not readers:
            return 200, {"map": None, "by": ""}
        image = image.convert("RGB")
        side = min(self.DEPTH_SIDE, min(image.size))
        made = self.host.preprocess(image, "depth", readers[0], side).convert("L")
        if made.size != image.size:
            made = made.resize(image.size, Image.BICUBIC)
        buffer = io.BytesIO()
        made.save(buffer, "PNG")
        return 200, {"map": base64.b64encode(buffer.getvalue()).decode("ascii"), "by": readers[0]}

    def answer_worker_colour(self, body):
        """For the app's server (Fix's Colour): the picture body["id"] coloured by the host's
        colouring model body["model"] (its first when none is named), as a PNG in base64 of the
        picture's size, and the model's name. "picture" None when the host has none on disk, and
        with it "error" when the model could not colour it (always 200: the server reads the
        sentence)."""
        picture_id = (body or {}).get("id") if isinstance(body, dict) else None
        image = self.library.open(picture_id) if isinstance(picture_id, str) and picture_id else None
        if image is None:
            return 200, {"picture": None, "by": "", "error": "That picture is not in the library."}
        try:
            models = list(self.host.colour_models())
        except Exception:
            models = []
        if not models:
            return 200, {"picture": None, "by": ""}
        model = body.get("model") or models[0]
        if model not in models:
            return 200, {"picture": None, "by": "", "error": "There is no such colouring model."}
        try:
            made = self.host.colourised(image.convert("RGB"), model)
        except RuntimeError as error:
            return 200, {"picture": None, "by": "", "error": str(error)}
        if made.size != image.size:
            made = made.resize(image.size, Image.BICUBIC)
        buffer = io.BytesIO()
        made.convert("RGB").save(buffer, "PNG")
        return 200, {"picture": base64.b64encode(buffer.getvalue()).decode("ascii"), "by": model}

    def answer_worker_figure(self, body):
        """For the app's server, which lays a collage: the figure of each picture body["ids"]
        names, as a grey PNG in base64, and in "model" whether the host has a background
        removal model at all. A picture that is gone is left out."""
        has_model = bool(self._background_model())
        masks = {}  # type: Dict[str, str]
        ids = (body or {}).get("ids") if isinstance(body, dict) else None
        for picture_id in ids if has_model and isinstance(ids, list) else []:
            image = self.library.open(str(picture_id)) if isinstance(picture_id, str) else None
            if image is None:
                continue
            mask = self._figure(image)[0]
            if mask is not None:
                buffer = io.BytesIO()
                mask.convert("L").save(buffer, "PNG")
                masks[picture_id] = base64.b64encode(buffer.getvalue()).decode("ascii")
        return 200, {"model": has_model, "masks": masks}

    def answer_worker_subject(self, body):
        """For the app's server, which fits a frame to a ratio (app/server/src/frame.rs): the box
        of the subject of the picture body["id"], in its pixels [x0, y0, x1, y1], and what found
        it: the surest body the host's detectors find ("body"), else the figure of its background
        removal model ("figure"), else the surest face widened to the shoulders ("face"). None and
        "" when there is nothing to find it with, or nothing is found."""
        picture_id = (body or {}).get("id") if isinstance(body, dict) else None
        image = self.library.open(picture_id) if isinstance(picture_id, str) and picture_id else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        detecting = detail.available()
        found = self._surest_box(image, "body") if detecting else None
        if found is not None:
            return 200, {"box": found, "by": "body"}
        found = self._figure_box(image)
        if found is not None:
            return 200, {"box": found, "by": "figure"}
        found = self._surest_box(image, "face") if detecting else None
        if found is not None:
            # A face is the top of the subject: shoulders and chest under it.
            x0, y0, x1, y1 = found
            side = max(x1 - x0, y1 - y0)
            return 200, {"box": [max(0, x0 - side), y0, min(image.width, x1 + side), min(image.height, y1 + 2 * side)], "by": "face"}
        return 200, {"box": None, "by": ""}

    def _surest_box(self, image, what):
        """The box of the surest thing the host's detectors for "body" or "face" find, or None."""
        best = None
        for path in segment.detectors_for(self.host.detectors(), what):
            for score, mask in detail.find(image, path, 0.3):
                box = mask.convert("L").resize(image.size).getbbox()
                if box and (best is None or score > best[0]):
                    best = (score, box)
        return list(best[1]) if best is not None else None

    def _figure_box(self, image):
        """The box of the figure the background removal model finds, or None."""
        mask = self._figure(image)[0]
        if mask is None:
            return None
        box = mask.convert("L").resize(image.size).point(lambda value: 255 if value > 127 else 0).getbbox()
        return list(box) if box else None

    def answer_cutout(self, body):
        """The newest version of a picture with its background taken away: a PNG with alpha,
        by the host's background removal model (body["id"])."""
        body = body or {}
        source = self.library.latest(str(body.get("id") or ""))
        image = self.library.open(source) if source else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        mask, model = self._figure(image)
        if mask is None:
            return 404, {"error": "No background removal model is on disk: put BiRefNet (such as birefnet.safetensors "
                                  "from Comfy-Org/BiRefNet) into the background_removal folder of the models."}
        made = image.convert("RGB")
        made.putalpha(mask.resize(made.size))
        buffer = io.BytesIO()
        made.save(buffer, "PNG")
        return 200, buffer.getvalue(), "image/png"

    # ------------------------------------------------------------ the Merge station

    def model_problem(self, request):
        # type: (Any) -> str
        """Why a request's checkpoint cannot be used: its file is gone since it was chosen. Another
        one is never taken in its place unsaid. "" when it can, none is named, or a merge makes it."""
        name = request.get("model") if isinstance(request, dict) and not request.get("merge") else ""
        if not isinstance(name, str) or not name or name in self.host.models():
            return ""
        return "The checkpoint “%s” is no longer there. Choose another one." % name

    def merge_problem(self, given):
        # type: (Any) -> str
        """Why a merge recipe of a request cannot be made; "" when it can or there is none."""
        if given is None:
            return ""
        if not self.host.merges():
            return "This engine cannot merge checkpoints: merge them in ComfyUI or the app."
        try:
            merging.clean(given, self.host.models(), self.host.loras())
        except merging.Refused as error:
            return str(error)
        return ""

    def answer_merge_blocks(self, query=None):
        """The blocks of a checkpoint's UNet that take shares of their own: {"blocks": [...]};
        [] for a checkpoint merged as a whole."""
        name = str((query or {}).get("model") or "")
        if name not in self.host.models():
            return 404, {"error": "That checkpoint is not here."}
        return 200, {"blocks": self.host.merge_blocks(name) if self.host.merges() else []}

    def _new_file(self, kind, name, near, asked=None):
        # type: (str, str, str, Any) -> Tuple[str, str]
        """(the name, as the host lists it, of a file the Merge station is to write in the models
        folder of the checkpoint `near`; its folder there); Refused when one of that name is there."""
        root = os.path.dirname(self.host.merge_path(kind, name, near, ""))
        if not root:
            raise merging.Refused("This engine cannot merge checkpoints: merge them in ComfyUI or the app.")
        folder = merging.clean_folder(asked, root)
        path = self.host.merge_path(kind, name, near, folder)
        listed = os.sep.join((folder.split("/") if folder else []) + [name + ".safetensors"])
        if merging.taken(path) or self._merging(kind, listed):
            raise merging.Refused("There is a file named %s.safetensors in that folder already: give another name." % name)
        return listed, folder

    def _merging(self, kind, listed):
        # type: (str, str) -> bool
        """Whether a merge or an extraction that waits or runs is to write that file."""
        kinds = {"checkpoints": "merge_save", "loras": "lora_extract"}
        going = [self.queue.get(one["id"]) for one in self.queue.state() if one["kind"] == kinds[kind] and one["state"] in ("waiting", "running")]
        return any(job is not None and job.request["file"].lower() == listed.lower() for job in going)

    def answer_merge_about(self, body):
        """What is known before a merge or an extraction is written: {"models": [names], "kind":
        "checkpoints" or "loras", "name", "folder", "loras": [names]}. Each model's file (its size, its precision and
        about how large a LoRA out of it would be at each rank), the folder it goes to, the folders
        it could go to, the free space there, whether the name is taken, and the LoRAs whose layers
        of the text encoder are left out."""
        body = body or {}
        if not self.host.merges():
            return 200, {"files": {}, "folder": "", "folders": [], "free": None, "taken": False}
        listed = self.host.models()
        models = [name for name in (body.get("models") if isinstance(body.get("models"), list) else []) if name in listed][:3]
        files = {}
        for name in models:
            path = self.host.merge_source(name)
            if path:
                files[name] = merging.about_file(path, (4, 8, 16, 32, 64, 128, 256))
        kind = "loras" if body.get("kind") == "loras" else "checkpoints"
        try:
            name = merging.clean_name(body.get("name"))
        except merging.Refused:
            name = ""
        folder, folders, free, asked = "", [], None, ""
        try:
            root = os.path.dirname(self.host.merge_path(kind, name or "x", models[0] if models else "", ""))
            folders = merging.folders_in(root)
            asked = body.get("folder") if body.get("folder") in folders else merging.SUBFOLDER
            folder = os.path.join(root, *(asked.split("/") if asked else []))
            there = folder
            # The folder is made with the first merge: its disk is that of the one above.
            while there and not os.path.isdir(there) and os.path.dirname(there) != there:
                there = os.path.dirname(there)
            free = shutil.disk_usage(there).free if there else None
        except (OSError, RuntimeError):
            pass
        loras = [name for name in (body.get("loras") if isinstance(body.get("loras"), list) else []) if name in self.host.loras()][:merging.MOST_LORAS]
        return 200, {"files": files, "folder": folder, "folders": folders, "free": free,
                     "words": self.host.merge_words(models[0], loras) if models and loras else [],
                     "taken": bool(name and folder and (merging.taken(os.path.join(folder, name + ".safetensors")) or
                                                   self._merging(kind, os.sep.join((asked.split("/") if asked else []) + [name + ".safetensors"]))))}

    def answer_merge_save(self, body):
        """Save a merge as a checkpoint: {"merge": recipe, "name", "folder" (of the models folder;
        NyxDiffusion when not said), "precision"}. A job; its note says the file."""
        body = body or {}
        why = self.merge_problem(body.get("merge") if body.get("merge") is not None else {})
        if why:
            return 400, {"error": why}
        try:
            recipe = merging.clean(body["merge"], self.host.models(), self.host.loras())
            name = merging.clean_name(body.get("name"))
            precision = merging.clean_precision(body.get("precision"))
            listed, folder = self._new_file("checkpoints", name, recipe["a"], body.get("folder"))
        except merging.Refused as error:
            return 400, {"error": str(error)}
        job = self.queue.submit("merge_save", {"merge": recipe, "name": name, "folder": folder, "precision": precision, "file": listed, "label": "Saving %s" % name}, 1)
        return 200, {"job": job, "file": listed}

    def answer_merge_extract(self, body):
        """Take a LoRA out of two checkpoints: {"tuned", "base", "rank", "name", "folder"}. A job."""
        body = body or {}
        if not self.host.merges():
            return 400, {"error": "This engine cannot extract a LoRA: do it in ComfyUI or the app."}
        models = self.host.models()
        tuned, base = body.get("tuned"), body.get("base")
        try:
            for value, label in ((tuned, "the checkpoint that was trained on"), (base, "the checkpoint it was trained from")):
                if not isinstance(value, str) or not value:
                    raise merging.Refused("Choose %s." % label)
                if value not in models:
                    raise merging.Refused("The checkpoint %s is not here." % value)
            if tuned == base:
                raise merging.Refused("Choose two different checkpoints.")
            rank = merging.clean_rank(body.get("rank"))
            name = merging.clean_name(body.get("name"))
            listed, folder = self._new_file("loras", name, tuned, body.get("folder"))
        except merging.Refused as error:
            return 400, {"error": str(error)}
        job = self.queue.submit("lora_extract", {"tuned": tuned, "base": base, "rank": rank, "name": name, "folder": folder, "file": listed, "label": "Extracting %s" % name}, 1)
        return 200, {"job": job, "file": listed}

    def _run_merge(self, job):
        request = job.request
        stopped = lambda: job.stop  # noqa: E731
        if job.kind == "merge_save":
            path = self.host.save_merge(request["merge"], request["name"], stopped, request["folder"], request["precision"])
            note = merging.note(request["merge"], {})
            kind = "checkpoints"
        else:
            path = self.host.extract_lora(request["tuned"], request["base"], request["rank"], request["name"], stopped, request["folder"])
            note = merging.extracted_note(request["tuned"], request["base"], request["rank"])
            kind = "loras"
        with open(path[:-len(".safetensors")] + ".json", "w", encoding="utf-8") as out:
            json.dump(note, out, indent=2, ensure_ascii=False)
        job.notes = {"file": request["file"], "kind": kind}
        job.done = job.total

    def answer_mockups(self, query=None):
        """The templates of mock-ups: the app's own and those of the add-ons that are on."""
        return 200, {"templates": self.templates.list()}

    def mockup_thumb(self, query):
        """A small picture of a template (query "id"), or None."""
        found = self.templates.get(str((query or {}).get("id") or ""))
        if found is None:
            return None
        buffer = io.BytesIO()
        mockups.thumb(found[0]).save(buffer, "JPEG", quality=85)
        return "template.jpg", buffer.getvalue(), "image/jpeg"

    def answer_mockup(self, body):
        """The newest version of a picture put on a template (body["id"], body["template"]): a
        PNG as large as the template, the picture in its place with its perspective and light."""
        body = body or {}
        source = self.library.latest(str(body.get("id") or ""))
        image = self.library.open(source) if source else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        found = self.templates.get(str(body.get("template") or ""))
        if found is None:
            return 404, {"error": "That template is not here: its add-on may be off."}
        template, corners, light, mask = found
        try:
            made = mockups.place(image, template, corners, light, mask)
        except mockups.Refused as error:
            return 400, {"error": str(error)}
        buffer = io.BytesIO()
        made.save(buffer, "PNG")
        return 200, buffer.getvalue(), "image/png"

    def answer_mask(self, body):
        """A mask of a thing on the newest version of a picked picture: body["id"], and either
        body["points"] [{x, y, on}] clicked on it (SAM, when on disk) or body["find"] "face",
        "hand" or "body" (the host's detectors). Answers {"mask": a PNG data URL, white on the
        thing, "score" (SAM's) or "found" (how many the detectors found), "model"}."""
        body = body or {}
        source = self.library.latest(str(body.get("id") or ""))
        record = self.library.get(source) if source else None
        image = self.library.open(source) if record is not None else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        what = body.get("find")
        if what is not None:
            if what not in self._finds():
                return 400, {"error": "The engine has no detector for that."}
            if what in ("figure", "background"):
                mask, model = self._figure(image)
                if what == "background":
                    mask = ImageOps.invert(mask)
                found = 1 if mask.point(lambda value: 255 if value > 127 else 0).getbbox() else 0
                return 200, {"mask": segment.to_data_url(mask) if found else "", "found": found, "model": model}
            paths = segment.detectors_for(self.host.detectors(), str(what))
            mask, count = segment.found_mask(image, paths, detail.find)
            if not count:
                return 200, {"mask": "", "found": 0, "model": ""}
            return 200, {"mask": segment.to_data_url(mask), "found": count, "model": os.path.basename(paths[0])}
        points = []
        for point in body.get("points") if isinstance(body.get("points"), list) else []:
            if not isinstance(point, dict):
                continue
            x, y = point.get("x"), point.get("y")
            if isinstance(x, bool) or isinstance(y, bool) or not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
                continue
            if 0 <= x <= record["width"] and 0 <= y <= record["height"]:
                points.append((float(x), float(y), point.get("on") is not False))
        if not points or not any(on for _, _, on in points):
            return 400, {"error": "Click on the thing first."}
        found = self._segmenter()
        if found is None:
            return 404, {"error": "No SAM model is on disk: put a SAM or SAM 2 folder in transformers' layout "
                                  "(such as facebook/sam2.1-hiera-small) into a sams folder beside the models."}
        mask, score = found.mask(image, source, points[:32])
        return 200, {"mask": segment.to_data_url(mask), "score": score, "model": found.name}

    def answer_places(self, body, opened=None):
        # type: (Any, Any) -> Tuple[int, Dict[str, Any]]
        """The hands and faces of the newest version of a picked picture (body["id"]), each by itself, for
        a spot painted on one: {"places": segment.places()}. `opened`: the picture as Anatomy has it
        open, in place of the library's. None of them where the engine has no detector for them."""
        source = self.library.latest(str((body or {}).get("id") or ""))
        image = opened if opened is not None else self.library.open(source) if source else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        if not set(self._finds()) & {"hand", "face"}:
            return 200, {"places": []}
        return 200, {"places": segment.places(image, self.host.detectors(), detail.find)}

    def _inpaint_model(self):
        # type: () -> str
        """The host's inpainting ControlNet (Host.inpaint_model()), or "" where it has none."""
        try:
            return str(self.host.inpaint_model() or "")
        except Exception:
            return ""

    def _asked_checkpoint(self, body):
        # type: (Dict[str, Any]) -> Tuple[str, str]
        """(the checkpoint a repair is asked with, "") for body["model"], "" for the picture's own; or
        ("", why it cannot be)."""
        name = body.get("model")
        if not isinstance(name, str) or not name.strip():
            return "", ""
        found = self._host_checkpoint(name)
        return (found, "") if found else ("", "The checkpoint %s is not here: choose another for this repair." % recipes.model_file(name))

    def _made_for(self, model):
        # type: (Any) -> str
        """What a model is of, for its LoRAs: its family or its base ("SDXL"); "" where that is not known."""
        name = str(model or self.host.model() or "")
        return self._family_of(name) or str((self._checkpoints_by_name().get(name) or ({}, {}))[0].get("base") or "")

    def _lent(self, record, model):
        # type: (Dict[str, Any], str) -> Dict[str, Any]
        """The record of a picture for a pass with another checkpoint than its own: its words, with the
        settings that checkpoint is made for (the user's own for it first) in place of the picture's."""
        params = dict((key, value) for key, value in record["params"].items() if key not in OF_THE_CHECKPOINT)
        usual = dict(DEFAULTS, **self.usual_values(model))
        usual.update((key, value) for key, value in (self.checkpoint_defaults().get(model) or {}).items() if value not in (None, ""))
        params.update((key, usual[key]) for key in ("steps", "cfg", "guidance", "sampler", "scheduler") if usual.get(key) is not None)
        return dict(record, params=dict(params, model=model))

    def repair_params(self, given):
        # type: (Dict[str, Any]) -> Dict[str, Any]
        """What the Anatomy tool's passes over given["picture"] are drawn with beside the tool's own
        settings: the checkpoint of the picture, or given["checkpoint"] for this repair alone ("lent"),
        with what belongs to it. "loras": the tags of the picture's LoRAs, put on by the pass itself, so
        that they go on once whatever words the tool gives it. "refused": why it cannot be."""
        source = self.library.latest(str(given.get("picture") or ""))
        record = self.library.get(source) if source else None
        if record is None:
            return {}
        other, why = self._asked_checkpoint({"model": given.get("checkpoint")})
        if why:
            return {"refused": why}
        own = self._checkpoint_of(record["params"]).name or ""
        lent = bool(other) and other != own
        params = self._lent(record, other)["params"] if lent else record["params"]
        kept = dict((key, params[key]) for key in ("scheduler", "guidance", "clipSkip", "vae", "shift", "prediction", "merge", "mix", "sampling") if key in params)
        tags = ""
        # The LoRAs the picture was made with; they do not go on a model of another kind. The page says which are left out.
        kinds = [self._made_for(own), self._made_for(other)] if lent else []
        if given.get("loras") is True and not (all(kinds) and len(set(kinds)) > 1):
            tags = self._with_its_loras("", record, None)[0]
        return dict(kept, model=other if lent else own, lent=lent, **({"loras": tags} if tags else {}))

    def _fit_ways(self):
        # type: () -> Dict[str, str]
        """How a spot can be made to fit what is around it with each checkpoint (Host.fit_way)."""
        return dict((name, self.host.fit_way(name)[0]) for name in self.host.models())

    def _fit_way(self, record):
        # type: (Dict[str, Any]) -> Tuple[str, str]
        """Host.fit_way() of the checkpoint a picture is gone over with: its own, or the one in
        use where its own is gone (_with_checkpoint)."""
        return self.host.fit_way(self._checkpoint_of(record["params"]).name or self.host.model())

    def _fitted(self, how, record):
        # type: (Dict[str, Any], Dict[str, Any]) -> Dict[str, Any]
        """`how` of a masked pass told to fit the spot into what is around it."""
        way, why = self._fit_way(record)
        if way == "control":
            return dict(how, inpaint=self._inpaint_model())
        if way == "turns":
            return dict(how, around=True)
        raise RuntimeError(why)

    def detail_plan(self, settings=None):
        # type: (Any) -> List[Dict[str, Any]]
        """The steps of detailing this host can do now: none without detectors or ultralytics.
        They are detail.CHAIN. settings: what was set by hand for them; a step turned off is
        left out."""
        try:
            if not detail.available():
                return []
            return detail.plan(self.host.detectors(), settings, [])
        except Exception:
            return []

    def connect_folders(self):
        """The model folders of other programs the user connected (`model-folders.json`, written by
        the server's transfer.rs: {program: {kind: [folder, ...]}}), told to the host when the file
        has changed, or when one of them came or went with its disk."""
        path = os.path.join(self.folder, "model-folders.json")
        try:
            stamp = os.stat(path).st_mtime_ns
        except OSError:
            stamp = 0
        with self._folders_lock:
            began = time.monotonic()
            same = stamp == self._folders_stamp
            if same and began < self._folders_next:
                return
            folders = self._folders
            if not same:
                folders = {}  # type: Dict[str, List[str]]
                try:
                    if stamp:
                        with open(path, encoding="utf-8") as handle:
                            kept = json.load(handle)
                        for kinds in kept.values():
                            for kind, listed in kinds.items():
                                folders.setdefault(str(kind), []).extend(str(folder) for folder in listed)
                except (OSError, ValueError, AttributeError, TypeError):
                    return  # half written or not ours: what is connected stays
            there = set((kind, folder) for kind, listed in folders.items() for folder in listed if os.path.isdir(folder))
            # A disk of the network that is away is long in saying so: not asked at every step.
            self._folders_next = time.monotonic() + 20 * (time.monotonic() - began)
            if same and there == self._folders_there:
                return
            self.host.connect_folders(folders)
            self._folders, self._folders_there, self._folders_stamp = folders, there, stamp

    def host_facts(self):
        # type: () -> Dict[str, Any]
        """What the app's server needs to know of this host to check a request as clean() and
        clean_finish() do (app/server/src/host.rs): its lists, what it can do, and "rev", a
        hash of all of it that changes whenever any of it does.

        "references" has the ways of following a reference picture for each model, and under ""
        for the one loaded; "sampling" the add-ons' sampling options (sampling.added_facts);
        "samplingOptions" every sampling option in the order they go on, built in or added, each
        {"name", "settings": [[setting, default, lowest, highest], ...]} (sampling.clean)."""
        models = list(self.host.models())
        references = {"": list(self.host.references(None))}
        for name in models:
            references[name] = list(self.host.references(name))
        try:
            can_detail = bool(detail.available())
        except Exception:
            can_detail = False
        # "loraAliases": other names the host takes for a LoRA ({alias: name}), for reading a picture's file.
        facts = {"model": self.host.model(), "models": models, "loras": list(self.host.loras()), "loraAliases": dict(self.host.lora_aliases()),
                 # Those whose file's name several files have, each to its file (lora_names.py).
                 "loraFiles": dict(self.host.lora_files()),
                 "vaes": list(self.host.vaes()),
                 "samplers": list(self.host.samplers()), "schedulers": list(self.host.schedulers()), "upscalers": list(self.host.upscalers()),
                 "upscaler": self.host.usual_upscaler(), "defaults": dict(self.host.defaults()), "batches": bool(self.host.batches()), "transparent": bool(self.host.transparent()),
                 "merges": bool(self.host.merges()), "detail": can_detail, "detectors": list(self.host.detectors()) if can_detail else [],
                 "controls": self._control_types(), "references": references, "sampling": sampling.added_facts(),
                 # The ways for a model the host does not list (asked by name all the same): the
                 # host takes such a name for a checkpoint.
                 "unlistedReferences": list(self.host.references("\x00")),
                 # Where each kind of model is kept, for the server's index of them (models.rs).
                 "modelFolders": model_folders_of(self.host), "partFolders": part_folders_of(self.host),
                 "kitFolders": kit_folders_of(self.host, self.folder), "cardMemory": int(self.host.card_memory()), "systemMemory": int(self.host.system_memory()),
                 "samplingOptions": [{"name": name, "settings": [[key] + list(limits) for key, limits in sampling.settings_of(name).items()]}
                                     for name in sampling.order()]}
        facts["rev"] = hashlib.md5(json.dumps(facts, sort_keys=True, default=str).encode("utf-8")).hexdigest()
        return facts

    def answer_host_facts(self, query=None):
        """The host's facts for the app's server; only {"rev", "same": true} when they are still
        those of query["rev"]."""
        self.connect_folders()
        facts = self.host_facts()
        if (query or {}).get("rev") == facts["rev"]:
            return 200, {"rev": facts["rev"], "same": True}
        return 200, facts

    def _saved(self):
        saved = read_kept(self._settings_file)
        return saved if isinstance(saved, dict) else {}

    def settings(self):
        """The request of the last sheet, cleaned: what the form starts with. Before the first
        sheet, the values the model the host starts with is made for."""
        saved = shown(self._saved) or {}
        saved.pop("merge", None)  # settings.json written before a trial was left out of it
        if "steps" not in saved:
            saved = dict(self.usual_values(self.host.model()), **saved)
        return self.clean(saved)

    def usual_sizes(self):
        # type: () -> Dict[str, Dict[str, Any]]
        """What differs from DEFAULTS for a checkpoint of no family of its own, under the name the host
        gives each: the size of those made for a smaller picture than SDXL's, and what an author advises."""
        offered = {"sampler": self.host.samplers(), "scheduler": self.host.schedulers()}
        made = {}
        for name, (entry, _) in self._checkpoints_by_name().items():
            values = dict(SMALL_SIZES.get(entry.get("base") or "", {}))  # type: Dict[str, Any]
            for key, value in ADVISED.get(os.path.basename(str(entry.get("file") or "").replace("\\", "/")).lower(), {}).items():
                found = [one for one in value if one in offered[key]][:1] if key in offered else [value]
                if found:
                    values[key] = found[0]
            if values:
                made[name] = values
        return made

    def usual_values(self, model):
        # type: (str) -> Dict[str, Any]
        """What of a request a model is made for, where that is not DEFAULTS."""
        family = self.host.model_defaults().get(model)
        if family:
            return dict((key, value) for key, value in family.items() if key != "family")
        return self.usual_sizes().get(model, {})

    def finish_settings(self):
        """How the last pictures were finished, cleaned."""
        return self.clean_finish((shown(self._saved) or {}).get("finish"))

    def _remember(self, request=None, finish=None):
        # type: (Any, Any) -> bool
        """Keep the last request or the last way of finishing; the other one stays as it was. Whether it is kept: a
        job asked for with them begins all the same."""
        with self._settings_guard:
            try:
                saved = self._saved()
            except Unread:
                return False  # what is in it stays
            kept = saved.get("finish")
            if request is not None:
                saved = dict(request)
                if kept is not None:
                    saved["finish"] = kept
            if finish is not None:
                saved["finish"] = dict(finish)
            try:
                self._settings_guard.sure()
                temp = self._settings_file + ".tmp"
                with io.open(temp, "w", encoding="utf-8") as handle:
                    handle.write(json.dumps(saved, ensure_ascii=False, indent=2))
                    settled(handle)
                os.replace(temp, self._settings_file)
            except (IOError, OSError) as error:
                print("NyxDiffusion: the last settings could not be saved: %s" % error, flush=True)
                return False
        return True

    # ------------------------------------------------------------ jobs

    def _run(self, job):
        # type: (Job) -> None
        self.live.open(job.id, lambda: len(job.pictures), job.kind in ("sheet", "like", "matrix", "finish"))
        # A paused job lets another run inside it: its own time goes on where it stopped.
        if job.kind in VARIANT_TOOLS:
            self._note_variants(job)
        above, drew = getattr(self._making, "job", None), self.host.drawing
        began = time.time()
        self._making.job = {"since": began, "share": 0.0, "left": 0,
                            "batch": self._at_once(job), "total": job.total}
        self.host.drawing = job.kind != "audio"
        try:
            if self.host.drawing and not self.host.rest(stopped=lambda: job.stop):
                return  # cancelled while it waited for speech to be written down
            with stages.job():
                self._run_kind(job)
        finally:
            unscaled = self.host.loras_unscaled()
            if unscaled:
                job.notes["loras_unscaled"] = unscaled
            self.host.drawing = drew
            self._making.job = above
            if above is not None:
                above["since"] += time.time() - began
            self.live.close()

    def _note_variants(self, job):
        # type: (Job) -> None
        """The list this job puts its variants in is remembered as its tool's (_former)."""
        tools = self._variants.setdefault(job.request["picture"], {})
        self._variants.move_to_end(job.request["picture"])
        tools.setdefault(tool_of(job.kind, job.request), []).append(job.pictures)
        while len(self._variants) > 200:
            self._variants.popitem(last=False)

    def _former(self, kind, picture_id, request=None):
        # type: (str, str, Optional[Dict[str, Any]]) -> List[str]
        """The variants of the picture that make way for the new ones of a tool, as they are at the
        press: those the tool made before and that were not chosen. Those of the other tools stay: they
        may still be chosen from there. What no tool is known to have made (before a restart) goes too,
        unless a job is just making some."""
        tools = dict(self._variants.get(picture_id, {}))
        mine = set(one for made in tools.pop(tool_of(kind, request or {}), []) for one in made)
        others = set(one for lists in tools.values() for made in lists for one in made)
        busy = self.queue.busy()
        return [one for one in self.library.variants_of(picture_id) if (one in mine if busy else one not in others)]

    def _keep_variant(self, job, image, params, sheet, infotext):
        # type: (Job, Image.Image, Dict[str, Any], str, str) -> None
        """A variant a tool made, kept. With the first of a job the ones of before go (_former), not
        sooner: a job taken out of the queue, or one that fails, leaves them."""
        request = job.request
        variant = self.library.add(image, params, sheet, infotext, parent=request["picture"], kind="variant", made_from=request["source"])
        job.pictures.append(variant["id"])
        if len(job.pictures) == 1:
            self.library.drop_variants(request["picture"], request.get("former") or [])
        job.done += 1

    def _family_of(self, model):
        # type: (Any) -> Optional[str]
        """The family of a model loaded in parts, or of the one in use where none is named."""
        return (self.host.model_defaults().get(model or self.host.model() or "") or {}).get("family")

    def _at_once(self, job):
        # type: (Job) -> int
        """How many pictures of this job are made in one pass."""
        request = job.request
        if job.kind not in ("sheet", "like") or request.get("cells") is not None or request.get("refs") \
                or batching.why_not(request, family=self._family_of(request.get("model"))):
            return 1
        return batching.size(request)

    def _took(self):
        # type: () -> Optional[float]
        """How many seconds the picture being kept took: since the one before it in its job (or
        the job's start, loading the model included). Those of one batch are made at once: each
        has an equal share. None outside a job: a picture taken in was not made here."""
        making = getattr(self._making, "job", None)
        if making is None:
            return None
        now = time.time()
        if making["left"] > 0:
            making["left"] -= 1
        else:
            many = max(1, min(making["batch"], making["total"]))
            making["share"] = (now - making["since"]) / many
            making["left"] = many - 1
            making["total"] -= many
        making["since"] = now
        return round(max(0.1, making["share"]), 1)

    def _run_kind(self, job):
        # type: (Job) -> None
        if job.request.get(WATCHED):
            with self.host.aside():
                return self._run_kind_of(job)
        return self._run_kind_of(job)

    def _run_kind_of(self, job):
        # type: (Job) -> None
        if job.kind == "finish":
            return self._run_finish(job)
        if job.kind == "repaint":
            try:
                return self._run_repaint(job)
            finally:
                self._turbo_after(job)
        if job.kind == "redraw":
            return self._run_redraw(job)
        if job.kind == "instruct":
            return self._run_instruct(job)
        if job.kind == "extend":
            try:
                return self._run_extend(job)
            finally:
                self._turbo_after(job)
        if job.kind == "adjust":
            return self._run_adjust(job)
        if job.kind == "addon_tool":
            return self._run_addon_tool(job)
        if job.kind == "card_pictures":
            return self._run_card_pictures(job)
        if job.kind == "go_on":
            return self._run_go_on(job)
        if job.kind == "prepare":
            return self._run_prepare(job)
        if job.kind in ("merge_save", "lora_extract"):
            return self._run_merge(job)
        if job.kind == "turbo":
            return self._run_turbo(job)
        if job.kind == "turbo_install":
            self.host.install_turbo(lambda line: print("turbo:", line, flush=True), lambda: job.stop)
            job.done = job.total
            return None
        if job.kind == "video":
            return self._run_video(job)
        if job.kind == "video_upscale":
            return self._run_video_upscale(job)
        if job.kind == "video_smooth":
            return self._run_video_smooth(job)
        if job.kind == "portrait":
            return self._run_portrait(job)
        if job.kind == "audio":
            return self._run_audio(job)
        if job.kind == "mesh":
            return self._run_mesh(job)
        if job.kind == "gguf_install":
            self.host.install_gguf(lambda line: print("gguf:", line, flush=True), lambda: job.stop)
            job.done = job.total
            return None
        request = job.request
        early = []  # type: List[str]

        def on_image(image, params, infotext):
            state = params.get("_early")
            # What starts with _ was for the host only (the reference pictures themselves).
            params = dict((key, value) for key, value in params.items() if not key.startswith("_"))
            params.pop("early", None)
            if params.get("unread"):
                job.notes["unread"] = list(dict.fromkeys(job.notes.get("unread", []) + params["unread"]))
            if params.get("regions") and state is None:
                found = self.region_check(image, params)
                if found is not None:
                    params["region_check"] = found
            record = self.library.add(image, params, request["sheet"], infotext, parent=request.get("parent"))
            if state is not None:
                self.library.keep_early(record["id"], state)
                early.append(record["id"])
            job.pictures.append(record["id"])
            job.done += 1

        try:
            self._make_sheet(job, request, on_image)
        finally:
            # Pictures shown half-way are carried on next, behind whatever is asked for meanwhile;
            # also those of a sheet that was stopped. The whole ones get their finish ready.
            self._go_on_later(early)
            self._prepare_later([picture_id for picture_id in job.pictures if picture_id not in early])
            self._turbo_later(request)

    def _make_sheet(self, job, request, on_image):
        # type: (Job, Dict[str, Any], Callable[..., None]) -> None
        """The pictures of a sheet, a sheet like a picture or a sheet with axes."""
        told = dict((key, request[key]) for key in ("gone", "alike", "other", "lost", "without", "instead") if request.get(key))
        if told:
            job.notes.update(told)
            request = dict((key, value) for key, value in request.items() if key not in told)

        if request.get("cells") is not None:
            # X/Y plot, or one whose words draw cards, variants or wildcard lists: one
            # picture for each cell, each with a request of its own. The server drew what each
            # draws when the job was asked for (app/server/src/wildcards.rs).
            failed = []  # type: List[Exception]
            for number, cell in enumerate(request["cells"]):
                if job.stop:
                    return
                if cell.get("refs"):
                    # As in a batch: one of those that take turns; the same one in all of a plot.
                    cell = dict(cell, refs=dealt(cell["refs"], 0 if cell.get("matrix") else number))
                try:
                    self.host.generate(self._with_references(cell, job), 1, on_image, lambda: job.stop)
                except Exception as error:  # one that fails leaves the others to be made
                    if job.stop:
                        return
                    traceback.print_exc()
                    failed.append(error)
                    # The page counts them to know which place is being made.
                    job.notes["failed"] = len(failed)
            if failed:
                raise failed[0]
            return
        if any(pick.get("turn") for pick in request.get("refs") or []):
            # References that take turns: each picture is a request of its own, with the seed it
            # would have had in the batch.
            seed = "seed" if request.get("variation") is None else "subseed"
            for number in range(job.total):
                if job.stop:
                    return
                own = dict(request, refs=dealt(request["refs"], number))
                own[seed] = seeds.after(request[seed], number)
                self.host.generate(self._with_references(own, job), 1, on_image, lambda: job.stop)
            return
        self.host.generate(self._with_references(request, job), job.total, on_image, lambda: job.stop)

    # ------------------------------------------------------------ pictures shown half-way

    def _go_on_later(self, ids):
        # type: (List[str]) -> None
        """A job that carries these pictures on (shown half-way, library.early()), yielding to
        every job asked for meanwhile."""
        if ids and self.host.can_stop_early():
            self.queue.submit("go_on", {"ids": list(ids)}, len(ids))

    def _carry_on(self, picture_id, stopped):
        # type: (str, Callable[[], bool]) -> bool
        """Make a picture shown half-way whole before anything is done with it: carried on by the
        host from where it stopped, the same pixels one run gives. True when it is whole (or no
        such picture), False when stopped() gave it up."""
        record = self.library.get(picture_id)
        if record is None or not record.get("early"):
            return True
        state = self.library.early_state(picture_id)
        if state is None:
            # What it needed to go on is lost: it stays as it looked half-way.
            self.library.carried_on(picture_id)
            return True
        if not self.host.can_stop_early():
            raise RuntimeError("This picture is still halfway through generation; open it where it was made "
                               "(NyxDiffusion's engine or ComfyUI) to resume.")
        given = dict(record["params"])
        wanted = str(given.get("model") or "")
        found = self._host_checkpoint(wanted) if wanted else ""
        if found is None and self.host.models():
            # Another model would not go on from there: it stays half-way until its own is back.
            raise RuntimeError("The checkpoint %s of this half-way picture is not here any more: put it back to finish the picture." % recipes.model_file(wanted))
        image = self.host.go_on(self._with_references(dict(given, model=found) if found else given), state, stopped)
        if image is None:
            return False
        self.library.carried_on(picture_id, image)
        return True

    def _run_go_on(self, job):
        # type: (Job) -> None
        """Carry on pictures shown half-way, one at a time: the picked ones first, and every job
        asked for meanwhile before each."""
        waiting = list(job.request["ids"])
        failed = []  # type: List[str]
        whole = []  # type: List[str]
        while waiting:
            self.queue.let_others_go(job)
            if job.stop:
                return
            records = [self.library.get(picture_id) for picture_id in waiting]
            picked = [record["id"] for record in records if record and record.get("picked")]
            picture_id = picked[0] if picked else waiting[0]
            waiting.remove(picture_id)
            try:
                if not self._carry_on(picture_id, lambda: job.stop):
                    return
            except Exception as error:  # one that fails leaves the others to be carried on
                failed.append(str(error) or type(error).__name__)
            else:
                whole.append(picture_id)
            job.done += 1
        self._prepare_later(whole)
        if failed:
            raise RuntimeError(failed[0])

    def _turbo_after(self, job):
        # type: (Job) -> None
        """After a repaint or Extend with turbo asked for: the engine of the picture's sheet,
        built behind whatever is asked for meanwhile."""
        record = self.library.get(job.request["source"]) if job.request.get("turbo") else None
        if record is not None:
            self._turbo_later(dict(record["params"], turbo=True))

    def _turbo_later(self, request):
        # type: (Dict[str, Any]) -> None
        """After a sheet, finish or repaint with turbo asked for: a job that builds the engine for its set when
        there is none, behind whatever is asked for meanwhile. Once for each set."""
        if not request.get("turbo") or not self.host.can_turbo():
            return
        try:
            state = self.host.turbo_for(request)
        except Exception:
            traceback.print_exc()
            return
        if state["state"] != "build":
            return
        for job in self.queue.state():
            if job["kind"] == "turbo" and job["state"] in ("waiting", "running", "paused"):
                return  # one at a time: the next sheet asks again
        self.queue.submit("turbo", {"request": dict((key, value) for key, value in request.items() if not key.startswith("_"))}, 1)

    def _run_turbo(self, job):
        # type: (Job) -> None
        self.queue.let_others_go(job)
        if job.stop:
            return
        self.host.build_turbo(job.request["request"], lambda: job.stop)
        job.done = 1

    def answer_turbo(self, _body=None):
        """Turbo for the page: whether the host has it, whether it is installed, the engines
        kept; with body["request"], what it does for a sheet of that request."""
        state = dict(self.host.turbo_state())
        given = (_body or {}).get("request") if isinstance(_body, dict) else None
        if isinstance(given, dict) and state.get("can"):
            request = self.clean(given)
            composed = self.cards.compose(request["prompt"], request["negative"], request["cards"])
            request["prompt"], request["negative"] = composed["prompt"], composed["negative"]
            for key in ("regions", "controls", "references", "refs", "mix", "switch"):
                if given.get(key):
                    request[key] = given[key]
            try:
                state["for"] = self.host.turbo_for(request)
            except Exception as error:
                state["for"] = {"state": "off", "why": str(error) or type(error).__name__}
        return 200, state

    def answer_turbo_install(self, _body=None):
        state = self.host.turbo_state()
        if not state.get("can"):
            return 400, {"error": state.get("why") or "TensorRT works only in NyxDiffusion's engine."}
        if state.get("installed"):
            return 200, {"installed": True}
        return 200, {"job": self.queue.submit("turbo_install", {}, 1)}

    def answer_gguf_install(self, _body=None):
        """Install the GGUF loader (nyxdiffusion.gguf_models) in NyxDiffusion's own engine."""
        state = self.host.gguf_state()
        if not state.get("can"):
            return 400, {"error": "GGUF models are loaded by ComfyUI-GGUF: install it in ComfyUI."}
        if state.get("installed"):
            return 200, {"installed": True}
        return 200, {"job": self.queue.submit("gguf_install", {}, 1)}

    def _prepare_later(self, ids):
        # type: (List[str]) -> None
        """A job that gets the finish of these pictures ready (Host.prepare_finish) the way the
        last pictures were finished, yielding to every job asked for meanwhile."""
        if ids and self.host.can_prepare():
            self.queue.submit("prepare", {"ids": list(ids)}, len(ids))

    def _run_prepare(self, job):
        # type: (Job) -> None
        """Get the finish of a sheet's pictures ready while they are looked at: the picked ones
        first. A picture still half-way, gone, or finished by enlarging alone is passed over; one
        that fails is passed over too, its finish works it out again."""
        waiting = list(job.request["ids"])
        while waiting:
            self.queue.let_others_go(job)
            if job.stop:
                return
            records = [self.library.get(picture_id) for picture_id in waiting]
            picked = [record["id"] for record in records if record and record.get("picked")]
            picture_id = picked[0] if picked else waiting[0]
            waiting.remove(picture_id)
            record = self.library.get(picture_id)
            image = self.library.open(picture_id) if record is not None and not record.get("early") else None
            if image is not None:
                how = self.finish_for(self.finish_settings(), record["params"].get("model"))
                try:
                    with stages.giving_way(lambda: job.stop or self.queue.others_wait(job)):
                        self.host.prepare_finish(image, record["params"], how)
                except stages.GaveWay:  # begun again after what was asked for
                    waiting.insert(0, picture_id)
                    continue
                except Exception:  # never more than time lost: the finish does it itself
                    traceback.print_exc()
            job.done += 1

    def wildcards_told(self):
        # type: () -> Dict[str, Any]
        """The wildcard lists for __name__ in the words, by name with their number of entries, the folder
        the user puts their own .txt lists in, and what of it is not read."""
        left_out = {"large": [], "more": 0}  # type: Dict[str, Any]
        lists = dict((name, len(entries)) for name, entries in sorted(self.wildcard_lists(left_out).items()))
        return {"folder": self.wildcard_folder, "lists": lists, "large": left_out["large"], "more": left_out["more"],
                "mostFiles": wildcards.MAX_LIST_FILES, "mostMB": wildcards.MAX_LIST_BYTES >> 20}

    def wildcard_lists(self, left_out=None):
        # type: (Optional[Dict[str, Any]]) -> Dict[str, List[str]]
        """{name: entries} of the wildcard lists: <data>/wildcards and its folders, then the
        add-ons' (named by the file alone)."""
        extra = [(path, os.path.splitext(os.path.basename(path))[0]) for path, _, _ in self.addons.files("wildcards")]
        return wildcards.read_lists(self.wildcard_folder, extra, left_out)

    def _composed_regions(self, request):
        # type: (Dict[str, Any]) -> None
        """Each region's words and negative put together with the cards of its part, as the
        request's own are with its cards; what the parts had as written goes into the regions'
        "own" ({"prompts", "negatives"}). Nothing changes when no part has cards."""
        given = request.get("regions")
        if not given or not given.get("cards"):
            return
        made = dict(given, own={"prompts": list(given["prompts"]), "negatives": list(given["negatives"])})
        prompts, negatives = [], []
        for number, text in enumerate(given["prompts"]):
            composed = self.cards.compose(text, given["negatives"][number], given["cards"][number])
            prompts.append(composed["prompt"][:MAX_TEXT])
            negatives.append(composed["negative"][:MAX_TEXT])
        made["prompts"], made["negatives"] = prompts, negatives
        request["regions"] = made

    def _with_references(self, request, job=None):
        # type: (Dict[str, Any], Optional[Job]) -> Dict[str, Any]
        """The request with the pictures of its reference cards opened for the host, in
        "_references". A card deleted since the request was made is not followed, which the job's
        notes say ("lost")."""
        opened = []
        lost = False
        for pick in request.get("refs") or []:
            image = self.references.open(pick["id"])
            if image is None:
                lost = True
                continue
            if pick["kind"] == "face":
                image = segment.one_face(image, self.references.name_of(pick["id"]), pick.get("box"), self._face_detectors(), detail.find)
            one = {"kind": pick["kind"], "weight": pick["weight"], "image": image, "start": pick.get("start") or 0.0}
            # A pose set by hand: its figures fitted to the frame, and its skeleton drawn at the
            # frame's size, which the hosts follow as it is, with no pose read from it.
            pose = self.references.pose_of(pick["id"]) if pick["kind"] == "pose" else None
            if pose is not None:
                size = (int(request.get("width") or pose["width"]), int(request.get("height") or pose["height"]))
                one["pose"] = pose_edit.fit(pose["figures"], (pose["width"], pose["height"]), size)
                one["image"] = pose_edit.draw(one["pose"], size[0], size[1])
            opened.append(one)
        # The ControlNet units' cards too, in "_controls": a unit whose card is gone is not followed.
        units = []
        for unit in request.get("controls") or []:
            image = self.references.open(unit["ref"])
            if image is not None:
                # A mask card (white where the unit acts) goes along as a picture of its own.
                mask = self.references.open(unit["mask"]) if unit.get("mask") else None
                lost = lost or (mask is None and bool(unit.get("mask")))
                units.append(dict(unit, image=image, mask_image=mask) if mask is not None else dict(unit, image=image))
            else:
                lost = True
        if lost and job is not None:
            job.notes["lost"] = True
        if units:
            request = dict(request, _controls=units)
        return dict(request, _references=opened) if opened else request

    def _control_types(self):
        # type: () -> Dict[str, Any]
        """What each type of ControlNet unit has on the host (Host.control_types()), {} where
        it has none."""
        try:
            found = self.host.control_types() or {}
        except Exception:
            found = {}
        return dict((kind, found[kind]) for kind in controls.TYPES if kind in found)

    def _control_bases(self):
        # type: () -> Dict[str, str]
        try:
            return self.host.control_bases() or {}
        except Exception:
            return {}

    def _control_without(self):
        # type: () -> Dict[str, List[str]]
        try:
            return self.host.control_without() or {}
        except Exception:
            return {}

    @staticmethod
    def _frame_of(body):
        # type: (Dict[str, Any]) -> Tuple[int, int]
        """The frame's "width" and "height" of a body, within LIMITS, in steps of 8."""
        size = []
        for key in ("width", "height"):
            value = body.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                value = LIMITS[key][0]
            size.append(max(LIMITS[key][0], int(round(max(LIMITS[key][0], min(LIMITS[key][1], value)) / 8.0)) * 8))
        return size[0], size[1]

    def answer_pose_read(self, body):
        """The figures of a Pose reference, to set its pose by hand: body["ref"], the card,
        and the frame's "width" and "height". A card that is a pose set by hand gives its own
        figures fitted to the frame; a picture is fitted to the frame and read by the host's
        pose estimator. Answers {figures, width, height} (nyxdiffusion.pose_edit), with "note"
        when the host can read no pose: the figures can still be set from nothing."""
        body = body or {}
        card_id = str(body.get("ref") or "")
        image = self.references.open(card_id)
        if image is None:
            return 404, {"error": "That reference image is not here any more."}
        width, height = self._frame_of(body)
        pose = self.references.pose_of(card_id)
        if pose is not None:
            return 200, {"figures": pose_edit.fit(pose["figures"], (pose["width"], pose["height"]), (width, height)),
                         "width": width, "height": height}
        from PIL import ImageOps

        fitted = ImageOps.fit(image.convert("RGB"), (width, height), Image.LANCZOS)
        resolution = pose_regions.resolution_of(width, height)
        try:
            frames = self.host.pose_points(fitted, resolution)
        except RuntimeError as error:
            return 200, {"figures": [], "width": width, "height": height, "note": str(error)}
        made = {"figures": pose_edit.read(frames, width, height, resolution), "width": width, "height": height}
        if not made["figures"]:
            made["note"] = ("No figure found in the cropped area. Add a figure and set its pose, or match the frame to "
                            "the picture's shape.")
        return 200, made

    def answer_pose_save(self, body):
        """Keep a pose set by hand as a reference card of its own: body["figures"] in shares
        of a frame of "width" × "height", and the card's "name". Its picture is the skeleton."""
        body = body or {}
        try:
            figures = pose_edit.clean(body.get("figures"))
        except ValueError as error:
            return 400, {"error": str(error)}
        width, height = self._frame_of(body)
        card = self.references.add(pose_edit.draw(figures, width, height), str(body.get("name") or "Pose set by hand"),
                                   pose={"figures": figures, "width": width, "height": height})
        return 200, {"card": card, "cards": self.references.list()}

    def answer_regions_from_pose(self, body):
        """Regions made from the figures of a Pose reference: body["ref"], the reference card,
        and the frame's "width" and "height". The card is fitted to the frame as a Pose
        reference is, and read by the host's pose estimator (a pose set by hand is not read:
        its own figures are fitted); answers {map, figures, skeleton} and maybe "note"
        (pose_regions.build), or 400 with the sentence for the page."""
        body = body or {}
        card_id = str(body.get("ref") or "")
        image = self.references.open(card_id)
        if image is None:
            return 404, {"error": "That reference image is not here any more."}
        width, height = self._frame_of(body)
        pose = self.references.pose_of(card_id)
        if pose is not None:
            try:
                return 200, pose_edit.regions(pose["figures"], (pose["width"], pose["height"]), width, height)
            except ValueError as error:
                return 400, {"error": str(error)}
        from PIL import ImageOps

        fitted = ImageOps.fit(image.convert("RGB"), (width, height), Image.LANCZOS)
        resolution = pose_regions.resolution_of(width, height)
        try:
            frames = self.host.pose_points(fitted, resolution)
        except RuntimeError as error:
            return 400, {"error": str(error)}
        try:
            return 200, pose_regions.build(frames, width, height, resolution)
        except ValueError as error:
            return 400, {"error": str(error)}

    def answer_control_preview(self, parts):
        """What the model is shown of a card by a type's preprocessor, before a sheet: the
        query's "ref", "type", "preprocessor" and "resolution". None when any is not one the
        host has, or the host cannot make it; (400, {"error"}) when it says why it found nothing."""
        kind, preprocessor = str(parts.get("type") or ""), str(parts.get("preprocessor") or "")
        offered = self._control_types().get(kind) or {}
        if preprocessor not in (offered.get("preprocessors") or []):
            return None
        image = self.references.open(str(parts.get("ref") or ""))
        if image is None:
            return None
        try:
            resolution = int(parts.get("resolution") or 0)
        except (TypeError, ValueError):
            resolution = 0
        try:
            asked = json.loads(parts.get("settings") or "{}")
        except ValueError:
            asked = {}
        settings = controls.clean_settings(asked, (offered.get("settings") or {}).get(preprocessor) or [])
        try:
            made = self.host.preprocess(image, kind, preprocessor, max(0, min(controls.LIMITS["resolution"][1], resolution)), settings)
        except RuntimeError as error:
            return 400, {"error": str(error)}
        if made is None:
            return None
        buffer = io.BytesIO()
        made.convert("RGB").save(buffer, "PNG")
        return "preview.png", buffer.getvalue()

    def _run_finish(self, job):
        # type: (Job) -> None
        finished = []  # type: List[Dict[str, Any]]
        try:
            self._finish_each(job, finished)
        finally:
            # The engine of the pictures' sheet (it takes their finish too), built behind
            # whatever is asked for meanwhile.
            if finished:
                self._turbo_later(finished[0])

    def _finish_each(self, job, finished):
        # type: (Job, List[Dict[str, Any]]) -> None
        asked = job.request["how"]
        failed = []  # type: List[Exception]
        for picture_id in job.request["ids"]:
            try:
                if job.stop or not self._carry_on(picture_id, lambda: job.stop):
                    return
                # Made again: from the version the first Hires fix was made from, or the newest.
                source = (job.request.get("sources") or {}).get(picture_id) or picture_id
                record = self.library.get(source)
                image = self.library.open(source)
                if record is not None and source != picture_id:
                    record = self._as_source(record, job)
                if record is None or image is None:
                    raise RuntimeError("The picture is gone from the library.")
                self.live.begin(1, source=picture_id, interrupt=self.host.interrupt)
                try:
                    self._finish_one(job, picture_id, record, image, asked, finished, source)
                except Exception:
                    # Left out while it ran: its pass was stopped, which the host says as an error.
                    if not self.live.end():
                        raise
                finally:
                    self.live.end()
            except Exception as error:  # one that fails leaves the others to be finished
                if job.stop:
                    return
                traceback.print_exc()
                failed.append(error)
        if failed:
            raise failed[0]

    def _finish_source(self, picture_id):
        # type: (str) -> str
        """The version Hires fix made again starts from: what the first Hires fix below the newest version was
        made from, so that an enlarged picture is never enlarged once more; with none below it, the newest
        version itself. Never one with lettering on it."""
        found = self.library.versions(picture_id)
        if found is None:
            return picture_id
        known = dict((one["id"], one) for one in found[1])
        here, source = found[1][-1], ""
        while here["made"] != "draft":
            if here["made"] == "finished":
                source = here["from"]
            here = known[here["from"]]
        here = known[source] if source else found[1][-1]
        while here["made"] == "lettered":
            here = known[here["from"]]
        return here["id"]

    def _as_source(self, record, job):
        # type: (Dict[str, Any], Job) -> Dict[str, Any]
        """A version Hires fix is made from: without the marks of the tool that made it, which are not of what
        is made of it. Cropped or outpainted, its regions and its pose lie elsewhere: they are left out, and
        the job says so."""
        params = dict((key, value) for key, value in record["params"].items() if key not in FIX_MARKS and key not in ("fixed", "adjust", "finish", "detailed"))
        found = self.library.versions(record["id"])
        known = dict((one["id"], one) for one in found[1]) if found else {}
        here, moved = known.get(record["id"]), False
        while here is not None and here["made"] != "draft":
            moved = moved or here["tool"] in ("frame", "extend")
            here = known.get(here["from"])
        if moved:
            posed = [one for key in ("refs", "controls") for one in params.get(key) or [] if (one.get("kind") or one.get("type")) == "pose"]
            if params.get("regions") or posed:
                job.notes["moved"] = True
                params["regions"] = None
            for key in ("refs", "controls"):
                if params.get(key):
                    params[key] = [one for one in params[key] if one not in posed]
        return dict(record, params=params)

    def _finish_one(self, job, picture_id, record, image, asked, finished, source=""):
        # type: (Job, str, Dict[str, Any], Image.Image, Dict[str, Any], List[Dict[str, Any]], str) -> None
        """One picture of a finish, made from its version `source` (the picture itself). Nothing is kept of one given up or left out (live.py)."""
        source = source or picture_id
        if not asked.get("enlarge_only"):
            record = self._with_checkpoint(job, record)
        given = record["params"]
        if not isinstance(given.get("seed"), int) or given["seed"] < 0:
            # A picture from outside that says none: settled here, so its record tells it.
            record = dict(record, params=dict(given, seed=random.randrange(0, 2 ** 31)))
            given = record["params"]
        # What was not set by hand follows the picture's checkpoint's own defaults.
        how = dict(self.finish_for(asked, given.get("model")))
        looks, not_followed = self._looks_of(given, job)
        if how.get("pose"):
            poses = [pick for pick in given.get("refs") or [] if pick.get("kind") == "pose"]
            # Pose guides too, each as it was in the request: its card, reader, model,
            # weight, steps, mode, settings and mask. Guides of other kinds are not used
            # again, as character and style references are not.
            guides = [unit for unit in given.get("controls") or [] if unit.get("type") == "pose"]
            given = self._with_references(dict(given, refs=poses, controls=guides), job)
            if (poses or guides) and not given.get("_references") and not given.get("_controls"):
                how["pose"] = False  # their cards are gone: the record does not say it was kept
        if how.get("enlarge_only"):
            alpha = self.library.alpha(source)
            if alpha is not None:
                image = brought.filled(image, alpha)
            out, infotext = self.host.enlarge(image, how["scale"], how.get("upscaler") or ""), ""
        else:
            if how.get("tiles"):
                why = tiled.conflict(given)
                if why:
                    # Never refused, never skipped: this one is finished the plain way, the
                    # others of the run go on in tiles, and its record says why.
                    how = dict(how, tiles=False, tiles_not=why)
                    job.notes["plain"] = int(job.notes.get("plain", 0)) + 1
                    reasons = job.notes.setdefault("why", [])
                    if why not in reasons:
                        reasons.append(why)
            given = dict(given, turbo=True) if job.request.get("turbo") else dict((key, value) for key, value in given.items() if key != "turbo")
            if looks and how.get("tiles"):
                not_followed = LOOK_TILES
            elif looks:
                # The character it was made to follow is followed in this pass too.
                given["_references"] = list(given.get("_references") or []) + looks
                how["look"] = True
            if not_followed:
                how["look_not"] = not_followed
            self.live.stage("hires")
            with stages.doing("hires"):
                out, infotext = self.host.finish(image, given, how)
            if how.get("look_not"):
                how.pop("look", None)  # the host may have had to go without it
            if job.request.get("turbo") and not how.get("tiles"):
                finished.append(dict((key, value) for key, value in given.items() if not key.startswith("_")))
        if job.stop or self.live.dropped():
            return  # given up half-way: not kept
        params = dict(record["params"], finish=how)
        if how.get("detail") and self._family_of(record["params"].get("model")) != "other":  # not tried with a model only the core knows
            try:
                # With turbo the repaints of detailing run on the sheet's engine too.
                sheet = dict(record["params"], turbo=True) if job.request.get("turbo") else record["params"]
                with stages.doing("detail"):
                    out, params["detailed"] = detail.run(out, sheet, self.host.repaint, self.detail_plan(how.get("steps")),
                                                         stopped=lambda: job.stop or bool(self.live.dropped()),
                                                         on_step=lambda name: self.live.stage("detail", name),
                                                         looks=(lambda: self._face_looks(looks)) if looks else None)
            except Exception as error:
                if job.stop or self.live.dropped():
                    return
                # The finished picture is not lost to a detector that failed: it is kept
                # as it is, and the job says what went wrong.
                self.library.add(self._as_clear(out, source), dict(params, finish=dict(how, detail=False)), record["sheet"], infotext,
                                 parent=picture_id, kind="final", made_from=source)
                self.library.mark(picture_id, {"station": "fix"})
                if jobs_module.out_of_memory(error):
                    raise RuntimeError("The picture is finished, but the graphics card ran out of memory while going over its details. Close other programs that use it, then try again.") from error
                raise RuntimeError("The picture is finished, but going over its details failed: %s" % (str(error) or type(error).__name__))
        if job.stop or self.live.end():
            return
        final = self.library.add(self._as_clear(out, source), params, record["sheet"], infotext, parent=picture_id, kind="final", made_from=source)
        # A finished picture goes on to the next station. Made again it is being tried: it stays where it is.
        if not job.request.get("sources"):
            self.library.finished(picture_id)
        job.pictures.append(final["id"])
        job.done += 1

    def _looks_of(self, given, job):
        # type: (Dict[str, Any], Job) -> Tuple[List[Dict[str, Any]], str]
        """The character and face references a picture was made with, opened to be followed again when it
        is gone over, and "" or why they are not (kept in its record as how["look_not"])."""
        picks = [pick for pick in given.get("refs") or [] if pick.get("kind") in ("character", "face")]
        if not picks:
            return [], ""
        ways = [way["kind"] for way in self.host.references(given.get("model"))]
        picks = [pick for pick in picks if pick["kind"] in ways]
        if not picks:
            return [], LOOK_MODEL
        opened = self._with_references({"refs": picks}, job).get("_references") or []
        return opened, "" if opened else LOOK_GONE

    def _face_detectors(self):
        # type: () -> List[str]
        return segment.detectors_for(self.host.detectors(), "face") if detail.available() else []

    def _face_looks(self, looks):
        # type: (List[Dict[str, Any]]) -> List[Dict[str, Any]]
        """References for going over a face: the largest face of each, or the whole of one on
        which none is found, as the picture itself was made from it."""
        paths = self._face_detectors()
        made = []
        for one in looks:
            if one["kind"] == "face":
                made.append(one)
                continue
            found = segment.face_boxes(one["image"], paths, detail.find)
            made.append(dict(one, image=segment.boxed(one["image"], found[0]) if found else one["image"]))
        return made

    def answer_reference_faces(self, given):
        """The faces on a reference card, ?ref=: {"faces": [[x0, y0, x1, y1], ...], the largest
        first, as shares of the picture's sides, "detector": whether there is one to find them}."""
        image = self.references.open(str((given or {}).get("ref") or ""))
        if image is None:
            return 404, {"error": "That reference image is not here any more."}
        paths = self._face_detectors()
        return 200, {"faces": segment.face_boxes(image, paths, detail.find), "detector": bool(paths)}

    def _with_checkpoint(self, job, record):
        # type: (Job, Dict[str, Any]) -> Dict[str, Any]
        """The record of a picture gone over again, with its checkpoint by the name it has here now.
        One that is gone: the one in use, or the one kept with the watched folder for its pictures,
        which the job's notes say ("gone") and the new version's record tells. The notes also say
        when several here have its name ("alike"), or when the one here is another file ("other")."""
        wanted = str(record["params"].get("model") or "")
        meant = self._checkpoint_of(record["params"])
        found = meant.name if wanted else ""
        job.notes.update(checkpoint_names.said(wanted, meant))
        if found is None and self.host.models():
            found = self._host_checkpoint(str(job.request.get("model") or "")) if job.request.get(WATCHED) else None
            found = found or self.host.model()
            job.notes["gone"] = recipes.model_file(wanted)
        if not found:
            return record
        # By its name here it is certain: the hash of the file it came with is not needed any more.
        params = dict((key, value) for key, value in record["params"].items() if key != checkpoint_names.HASH)
        return dict(record, params=dict(params, model=found))

    def _as_clear(self, out, picture_id, sides=None):
        # type: (Image.Image, str, Optional[Dict[str, int]]) -> Image.Image
        """A picture made from another, as clear as that one: a picture made with a transparent
        background stays so, its alpha enlarged. With `sides` (Extend) what was added is opaque."""
        alpha = self.library.alpha(picture_id)
        if alpha is not None:
            out = out.convert("RGB")
            if sides:
                larger = Image.new("L", out.size, 255)
                larger.paste(alpha, (sides["left"], sides["top"]))
                alpha = larger
            out.putalpha(alpha.resize(out.size, Image.LANCZOS))
        return out

    # ------------------------------------------------------------ answers

    def answer_options(self):
        self.connect_folders()
        host = self.host
        # A host of the A1111 family leaves its name table for the other host; the page has it
        # too, to show a sampler under the same name as the statistics do.
        names = self.names()
        samplers, schedulers, upscalers = host.samplers(), host.schedulers(), host.upscalers()
        plan = self.detail_plan()
        return 200, {"names": names, "host": host.name,
                     # Whether the models run on the processor: the page says so beside the model.
                     "processor": host.on_processor(),
                     # How the page is laid out (setups.py): None for the usual layout.
                     "setup": self.setups.current(),
                     "video": self.video_options(),
                     "audio": audio.options(self.host.audio_models(), self.host.hears_words()),
                     "mesh": mesh.options(self.host.mesh_models(), bool(self._background_model()), self.host.mesh_refines()),
                     "model": host.model(), "models": host.models(), "loras": host.loras(),
                     # Other names of LoRAs the host takes in a prompt: {alias: name}.
                     "loraAliases": host.lora_aliases(),
                     # Those whose file's name several files have, each to its file.
                     "loraFiles": host.lora_files(),
                     # What the A1111 family calls the samplers and schedules of this host: {"sampler": {its name: this host's}, "scheduler": ...}.
                     "otherNames": dict((key, self._other_names(key)) for key in ("sampler", "scheduler")),
                     "samplers": samplers, "schedulers": schedulers, "upscalers": upscalers, "vaes": host.vaes(), "transparent": host.transparent(),
                     # A LoRA on some blocks only: whether this host can, and the presets, in the page's words.
                     "loraBlocks": {"can": host.lora_blocks(), "presets": [{"value": value, "label": lora_blocks.label(value)} for value in lora_blocks.all_presets()]},
                     # The Merge station: whether this host merges, and the ranks of a LoRA taken out.
                     # Several pictures in one pass: whether this host can, how many at most, the samplers tried.
                     "batch": {"can": host.batches(), "most": batching.MOST, "alone": list(batching.ALONE), "samplers": [name for name in batching.SAMPLERS if name in host.samplers()]},
                     # GGUF models: whether this host loads them, and those found that wait for the loader.
                     "gguf": host.gguf_state(),
                     "merge": {"can": host.merges(), "ranks": list(merging.RANKS), "rank": merging.RANK, "loraWeights": list(merging.LORA_WEIGHT),
                               "mostLoras": merging.MOST_LORAS, "folder": merging.SUBFOLDER},
                     # The samplers a sheet can be shown at half of its steps with; none where the host cannot.
                     "early": host.early_samplers() if host.can_stop_early() else [],
                     "modelDefaults": host.model_defaults(),
                     # The models only ComfyUI's core knows, what each is, and the parts found or chosen for it.
                     "otherModels": host.other_models(), "textEncoders": host.text_encoders(),
                     # The size for the checkpoints made for smaller pictures than SDXL's.
                     "usualSizes": self.usual_sizes(),
                     # The shift of the flow families that take one, the families with a guidance of their own, and whether a checkpoint's prediction can be set.
                     "sampledAs": host.sample_settings(),
                     # The sampling options, their settings and limits (sampling_table).
                     "sampling": sampling_table(),
                     # The steps of Adjust the add-ons that are on give, with their settings.
                     "adjustAddons": self.adjust_addons_table(),
                     "fixAddons": self.fix_addons_table(),
                     # The add-ons this start left out, as the last one ended while loading them.
                     "stoppedAddons": self.stopped_addons,
                     "startedAs": self.started_as,
                     "wildcards": self.wildcards_told(),
                     # The user's own defaults of each checkpoint, for the form when one is picked.
                     "checkpointDefaults": self.checkpoint_defaults(),
                     # The line of models each checkpoint belongs to, where its note or its files say it.
                     "checkpointLines": self.checkpoint_lines(),
                     # The tagger that reads booru tags off a picture (/tags), "" where none is on disk.
                     "tagger": getattr(self._tagger(), "name", ""),
                     # The captioners that describe a picture in sentences (/describe), the first
                     # the one used unless another is asked for; [] where none is on disk.
                     "captioners": [one.name for one in self._captioners()],
                     # The DDColor files Fix's Colour colours a photo with, the general one first.
                     "colour_models": self._colour_models(),
                     # The TIPO models that write short words out (/words/write-out), the smallest
                     # first and used unless another is asked for; [] where none is on disk.
                     "tipo": [one.name for one in self._tipo()],
                     # What each setting and each value of these lists means, in plain words.
                     "descriptions": describe.catalog(samplers, schedulers, upscalers,
                                                      [os.path.basename(step["model"]) for step in plan]),
                     "defaults": self.clean({}), "settings": self.settings(), "finish": self.finish_settings(),
                     "finishBase": self.clean_finish({}),
                     "limits": dict((key, list(value)) for key, value in dict(LIMITS, guidance=GUIDANCE_LIMITS).items()),
                     "variation": {"min": VARIATION[0], "max": VARIATION[1], "default": VARIATION_DEFAULT},
                     "detail": [{"name": step["name"], "model": os.path.basename(step["model"]), "confidence": step["confidence"],
                                 "strength": step["strength"], "most": step["top"] or detail.MAX_PLACES, "limits": dict((key, list(value)) for key, value in detail.STEP_LIMITS.items())}
                                for step in plan],
                     # ControlNet units: what each type has on this host, and the limits of a unit.
                     "controls": {"types": self._control_types(), "bases": self._control_bases(), "without": self._control_without(),
                                 "families": dict(controls.FAMILY_BASES), "max": controls.MAX_IN_REQUEST, "defaults": dict(controls.DEFAULTS), "starts": controls.STARTS,
                                  "limits": dict((key, list(value)) for key, value in controls.LIMITS.items())},
                     "repaint": dict(REPAINT, limits=dict((key, list(value)) for key, value in REPAINT_LIMITS.items()),
                                     inpaintModel=self._inpaint_model(), fits=self._fit_ways(),
                                     face={"can": self.host.faces(), "strength": FACE["strength"]},
                                     mask={"sam": segment.as_dict(self._segmenter())["name"], "finds": self._finds(),
                                           "cutout": self._background_model()},
                                     take=dict(TAKE, limits=dict((key, list(value)) for key, value in TAKE_LIMITS.items()),
                                               lama=os.path.basename(getattr(self._lama(), "path", "") or ""))),
                     "redraw": dict(REDRAW, limits=dict((key, list(value)) for key, value in REDRAW_LIMITS.items())),
                     "instruct": dict(INSTRUCT, limits=dict((key, list(value)) for key, value in INSTRUCT_LIMITS.items()),
                                      models=self.host.edit_models(), relights=self.host.relight_models(),
                                      backgrounds=self.host.relight_backgrounds(), references=EDIT_REFERENCES),
                     "extend": dict(EXTEND, limits=dict((key, list(value)) for key, value in EXTEND_LIMITS.items()),
                                    most=canvas.MAX_EXTEND, side=canvas.MAX_SIDE),
                     "axes": {"values": axes.MAX_VALUES, "cells": axes.MAX_CELLS, "emotions": [name for name, _words in axes.EMOTIONS]}}

    def answer_sheet(self, body):
        """Ask for a sheet of pictures. A seed of -1 is settled here, so the sheet can be made again.

        With body["like"] = {"id", "strength", "count", "batch"} the sheet is of pictures like that one:
        its prompt and settings, its seed, and a variation seed for each. Where it had variations itself, they
        come first: request["starts"], [[strength, variation seed], ...], mixed into the seed's noise in that order."""
        body = body or {}
        like = body.get("like") if isinstance(body.get("like"), dict) else None
        if like is not None:
            base = self.library.get(str(like.get("id") or ""))
            if base is None:
                return 404, {"error": "That picture is not in the library."}
            wanted = str(base["params"].get("model") or "")
            meant = self._checkpoint_of(base["params"])
            here = meant.name if wanted else ""
            # Batch size as the form has them now, not as the picture was made.
            request = self.clean(dict(base["params"], model=here or "", count=like.get("count", 1), batch=like.get("batch", 1)))
            if request["seed"] < 0:
                return 400, {"error": "That picture does not say what seed it was made with."}
            strength = like.get("strength")
            if isinstance(strength, bool) or not isinstance(strength, (int, float)) or strength != strength:
                strength = VARIATION_DEFAULT
            # A picture with a variation of its own: the likes start from its noise, not from that of its seed.
            starts = [list(pair) for pair in base["params"].get("starts") or []]
            if request.get("variation") and request.get("subseed", -1) >= 0:
                starts.append([request["variation"], request["subseed"]])
            if starts:
                request["starts"] = starts
            request["variation"] = round(max(VARIATION[0], min(VARIATION[1], float(strength))), 3)
            request["subseed"] = random.randrange(0, 2 ** 31)
            request["parent"] = base["id"]
            if here is None and self.host.models():
                request["gone"] = recipes.model_file(wanted)  # made with the one in use, which the job's notes say
            request.update(checkpoint_names.said(wanted, meant))
            request.update(self._goes_without(base["params"], request))
        else:
            request, why = self._request_of(body.get("request"))
            if why:
                return 400, {"error": why}
            request.update(self._goes_without(body["request"], request))
        why = lora_steps_problem(request) or self.blocks_problem(request.get("prompt", "")) or switch_conflict(request)
        if why:
            return 400, {"error": why}
        count = request.pop("count")
        # Shown at about half of its steps, each picture carried on afterwards (or as soon as it
        # is worked with), where the host can.
        if body.get("early") is True and self.host.can_stop_early():
            request["early"] = True
        # Turbo (nyxdiffusion.turbo): its engine when this set has one; after the sheet it is
        # built when it has none.
        self.host.want_turbo(body.get("turbo") is True)
        if body.get("turbo") is True and self.host.can_turbo():
            request["turbo"] = True
        request["sheet"] = uuid.uuid4().hex
        return 200, {"job": self.queue.submit("like" if like is not None else "sheet", request, count),
                     "sheet": request["sheet"]}

    def _goes_without(self, params, request):
        # type: (Dict[str, Any], Dict[str, Any]) -> Dict[str, Any]
        """What was asked for, or a picture was made with, and the request goes without, for the job's notes: "lost",
        a reference or a ControlNet picture deleted since; "without", its VAE, its second checkpoint and its
        styles by name; "instead", a sampler and a schedule type that are not here, each with the one taken for it."""
        told = {}  # type: Dict[str, Any]
        cards = [pick.get(name) for key, name in (("refs", "id"), ("controls", "ref")) for pick in params.get(key) or [] if isinstance(pick, dict)]
        if any(card and self.references.path(card) is None for card in cards):
            told["lost"] = True
        gone = [str(params["vae"])] if params.get("vae") and not request.get("vae") else []
        gone += [str(params[key]["model"]) for key in ("mix", "switch")
                 if isinstance(params.get(key), dict) and params[key].get("model") and params[key]["model"] not in self.host.models()]
        gone = [recipes.model_file(name) for name in gone]
        gone += [str(pick["name"]) for pick in params.get("cards") or [] if isinstance(pick, dict) and pick.get("name")
                 and self.cards.get(str(pick.get("source") or ""), str(pick["name"])) is None]
        if gone:
            told["without"] = gone
        instead = [[key, params[key], str(request.get(key) or "")] for key in ("sampler", "scheduler")
                   if isinstance(params.get(key), str) and params[key] and params[key] != request.get(key)]
        if instead:
            told["instead"] = instead
        return told

    def _request_of(self, given, remember=True):
        # type: (Any, bool) -> Tuple[Dict[str, Any], str]
        """The form of a plain sheet as its pictures are made with it, its words and cards put together and
        its seed settled; or why it cannot be used."""
        # Regions that cannot be used are refused with the reason, not left out unsaid.
        why = regions.problem((given or {}).get("regions") if isinstance(given, dict) else None)
        why = why or self.merge_problem((given or {}).get("merge") if isinstance(given, dict) else None) or self.model_problem(given)
        if why:
            return {}, why
        request = self.clean(given)
        composed = self.cards.compose(request["prompt"], request["negative"], request["cards"])
        why = too_long(given) or too_long(composed)
        if why:
            return {}, why
        if not composed["prompt"].strip():
            return {}, "Write a prompt or choose styles."
        # What is remembered for the form is the text as written and the cards beside it;
        # what the pictures are made with, and what they say of themselves, is the two put
        # together. The cards stay named on each picture.
        if remember and "merge" not in request:  # a trial of the Merge station never becomes the form
            self._remember(request=request)
        request["own"] = {"prompt": request["prompt"], "negative": request["negative"]}
        request["prompt"], request["negative"] = composed["prompt"], composed["negative"]
        self._composed_regions(request)
        if request["seed"] < 0:
            request["seed"] = random.randrange(0, 2 ** 31)
        if request.get("subseed", 0) < 0:
            request["subseed"] = random.randrange(0, 2 ** 31)
        return request, ""

    def answer_beside(self, body):
        """A row of the Merge station: body["request"] made once with each of body["of"], a list of
        {"label", "model", "merge"}, on one seed. One batch, each picture with its place in the row
        in "compare" ({"at", "labels"})."""
        body = body or {}
        of = body.get("of")
        if not isinstance(of, list) or not 1 < len(of) <= BESIDE or not all(isinstance(one, dict) for one in of):
            return 400, {"error": "A comparison is of 2 to %d models." % BESIDE}
        given = body.get("request") if isinstance(body.get("request"), dict) else {}
        labels = [str(one.get("label") or "")[:200] for one in of]
        sheet, cells, seed = uuid.uuid4().hex, [], given.get("seed")
        for at, one in enumerate(of):
            asked = dict((key, value) for key, value in given.items() if key != "merge")
            asked.update(model=one.get("model"), seed=seed, count=1, batch=1)
            if one.get("merge") is not None:
                asked["merge"] = one["merge"]
            cell, why = self._request_of(asked, remember=False)
            why = why or lora_steps_problem(cell) or self.blocks_problem(cell.get("prompt", "")) or switch_conflict(cell)
            if why:
                return 400, {"error": why}
            seed = cell["seed"]
            cell.pop("count")
            cells.append(dict(cell, sheet=sheet, compare={"at": at, "labels": labels}))
        return 200, {"job": self.queue.submit("matrix", dict(self._goes_without(given, cells[0]), sheet=sheet, cells=cells), len(cells)), "sheet": sheet, "seed": seed}

    def blocks_problem(self, prompt):
        # type: (str) -> str
        """Why a LoRA's block weights in the words cannot be used; "" when they can. Only on a host
        that puts them on itself: on the A1111 family the sd-webui-lora-block-weight extension
        reads its own tags (its own presets too), or nothing does."""
        return lora_blocks.problem(prompt) if self.host.lora_blocks() else ""

    def answer_matrix(self, body):
        """Ask for a sheet varied along axes: body["request"] as for a plain sheet, body["x"]
        body["y"] and body["z"] the axes (see axes.clean_axis); "y" and "z" may be left out.
        Every picture has the seed of the request; how many there are is what the axes give, not
        "count". body["sheet"] with body["places"], a list of [x, y, z]: only those pictures, into
        that sheet (the ones a run that was stopped or failed left out)."""
        body = body or {}
        why = regions.problem((body.get("request") or {}).get("regions") if isinstance(body.get("request"), dict) else None)
        if why:
            return 400, {"error": why}
        why = self.model_problem(body.get("request")) or too_long(body.get("request"))
        if why:
            return 400, {"error": why}
        request = self.clean(body.get("request"))
        limits, samplers = dict(LIMITS, guidance=GUIDANCE_LIMITS), self.host.samplers()

        def card_of(pick):
            return self.cards.get(pick["source"], pick["name"])

        given_request = body.get("request") if isinstance(body.get("request"), dict) else {}
        picks = given_request.get("cards")
        for given in (body.get("x"), body.get("y"), body.get("z")):
            missing = axes.gone(given, picks, card_of, self.host.loras(), samplers, self.host.schedulers(), self.host.models(), self._here_name)
            if missing:
                return 400, {"error": "An axis of this plot needs “%s”, which is not here any more. Bring it back, or make a plot without it." % missing}
        if isinstance(body.get("sheet"), str) and isinstance(picks, list):
            # Made into a plot whose other pictures have this style.
            missing = next((pick["name"] for pick in picks if axes.card_gone(pick, card_of)), "")
            if missing:
                return 400, {"error": "The style “%s” of this plot is not here any more. Bring its pack back, or make a new plot." % missing}
        # A LoRA's blocks are an axis only where this host puts a LoRA on some blocks itself.
        x, y, z = [axes.clean_axis(given, request, card_of, limits, samplers, self.host.loras(), self.host.schedulers(), self.host.models(), self._here_name)
                if self.host.lora_blocks() or not isinstance(given, dict) or given.get("kind") != "lora_blocks" else None
                for given in (body.get("x"), body.get("y"), body.get("z"))]
        x, y, z = ([axis for axis in (x, y, z) if axis is not None] + [None, None, None])[:3]
        if x is None:
            return 400, {"error": "Give an axis at least one value."}
        used = [axis for axis in (x, y, z) if axis is not None]
        if any(axes.same(axis, other) for number, axis in enumerate(used) for other in used[number + 1:]):
            return 400, {"error": "Two axes use the same setting. Change one."}
        if any(axis["kind"] == "scheduler" for axis in used):
            families, own = self.host.model_defaults(), self.host.sample_settings().get("ownSchedule") or ()
            models = next(([value["model"] for value in axis["values"]] for axis in used if axis["kind"] == "model"), [request.get("model") or self.host.model()])
            if all((families.get(name) or {}).get("family") in own for name in models):
                return 400, {"error": "This model has a schedule of its own: every picture of a Schedule type axis would be the same. Change the axis."}
        both = axes.schedule_twice(used)
        if both:
            return 400, {"error": "The sampler “%s” names a schedule type too, and another axis changes it. Take one of them out." % both}
        total = 1
        for axis in used:
            total *= len(axis["values"])
        if total > axes.MAX_CELLS:
            return 400, {"error": "That is %d pictures; an X/Y/Z plot has %d at most." % (total, axes.MAX_CELLS)}
        self._remember(request=request)
        self._composed_regions(request)
        if request["seed"] < 0:
            request["seed"] = random.randrange(0, 2 ** 31)
        if request.get("subseed", 0) < 0:
            request["subseed"] = random.randrange(0, 2 ** 31)
        request.pop("count")
        request["sheet"] = uuid.uuid4().hex
        # Whether what Prompt S/R looks for is there at all, as A1111 checks it.
        for axis in used:
            if axis["kind"] == "replace":
                plain = axes.cells(request, axis, None, card_of, self.cards.compose)[0]
                if axis["values"][0]["replace"][0] not in plain["prompt"] + "\n" + plain["negative"]:
                    return 400, {"error": "Prompt S/R did not find “%s” in the prompt or the negative prompt." % axis["values"][0]["label"]}
        cells = axes.cells(request, x, y, card_of, self.cards.compose, z)
        places = body.get("places")
        if isinstance(places, list) and isinstance(body.get("sheet"), str) and re.match(r"^[0-9a-f]{32}$", body["sheet"]):
            wanted = [tuple(place) for place in places if isinstance(place, list) and all(isinstance(at, int) for at in place)]
            cells = [dict(cell, sheet=body["sheet"]) for cell in cells
                     if (cell["matrix"]["x"], cell["matrix"]["y"], cell["matrix"].get("z", 0)) in wanted]
            if not cells:
                return 400, {"error": "There is nothing left to make on this plot."}
            request["sheet"] = body["sheet"]
        if any(not cell["prompt"].strip() for cell in cells):
            return 400, {"error": "Write a prompt or choose styles."}
        # The same checks as a plain sheet's, for every picture: an axis changes the words or the
        # steps a LoRA over the steps is read against, or turn on a sampling option.
        for cell in cells:
            why = lora_steps_problem(cell) or self.blocks_problem(cell.get("prompt", "")) or switch_conflict(cell) or sampling.conflict(cell)
            if why:
                return 400, {"error": why}
        told = self._goes_without(given_request, request)
        # What an axis gives is not asked of the form.
        told["instead"] = [one for one in told.get("instead", []) if one[0] not in [axis["kind"] for axis in used]]
        return 200, {"job": self.queue.submit("matrix", dict(told, sheet=request["sheet"], cells=cells), len(cells)),
                     "sheet": request["sheet"], "seed": request["seed"]}

    # ------------------------------------------------------------ reference cards

    def answer_references(self, query=None):
        """The reference cards, and the ways this host can follow one with the model
        query["model"] (the loaded one when none is named)."""
        model = (query or {}).get("model") if isinstance(query, dict) else None
        return 200, {"cards": self.references.list(), "ways": self.host.references(model if isinstance(model, str) else None)}

    def answer_reference_add(self, data, name=""):
        """Keep a picture from outside as a reference card: the bytes of the file."""
        if not data:
            return 400, {"error": "no image"}
        if len(data) > MAX_REFERENCE:
            return 400, {"error": "That file is too large."}
        try:
            image = brought.brought(data)
        except Exception:
            return 400, {"error": "That file is not a picture."}
        card = self.references.add(image, os.path.splitext(ntpath.basename(str(name or "")))[0])
        return 200, {"card": card, "cards": self.references.list()}

    def answer_reference_from(self, body):
        """Keep a picture of the library as a reference card: body["id"]. One already kept is
        given again, not copied."""
        record = self.library.get(str((body or {}).get("id") or ""))
        card = self.references.of_picture(record["id"]) if record is not None else None
        if card is not None:
            return 200, {"card": card, "cards": self.references.list()}
        image = self.library.open(record["id"]) if record is not None else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        alpha = self.library.alpha(record["id"])
        if alpha is not None:
            image.putalpha(alpha)
        params = record["params"]
        liked = "subseed" in params and not {"own", "imported"} & set(params)  # library.rs told_seed
        seed = params["subseed"] if liked else params.get("seed", "")
        card = self.references.add(image, "Seed %s" % seed if seed != "" else "", source=record["id"])
        return 200, {"card": card, "cards": self.references.list()}

    def answer_reference_delete(self, body):
        if not self.references.delete(str((body or {}).get("id") or "")):
            return 404, {"error": "There is no such reference image."}
        return 200, {"cards": self.references.list()}

    def answer_models(self, query=None):
        """The host's models of a kind (query["kind"]: checkpoints, loras, embeddings), with what
        the files beside them say; query["q"] keeps those that hold every word of it.

        Checkpoints and LoRAs carry "use" (recipes.model_use): how many pictures of the
        sheets were made with them, how many of those were picked, and when one last was.
        query["sort"]: "used", "picked", "last" (last used), "recent" (the file's date), else by
        folder and name."""
        query = query if isinstance(query, dict) else {}
        kind = str(query.get("kind") or "loras")
        if kind not in model_index.KINDS:
            return 400, {"error": "There is no such kind of model: %s." % kind}
        use = recipes.model_use(self.library.records()).get(kind) if kind in ("checkpoints", "loras") else None
        found = []
        for entry in self._models_shown(kind, str(query.get("q") or "")):
            entry = dict(entry, mine=self.model_notes.find(kind, entry["file"], entry.get("sha256") or "", entry.get("size") or 0))
            if use is not None:
                key = recipes.lora_key(entry["name"]) if kind == "loras" else recipes.model_file(entry["file"]).lower()
                entry["use"] = dict(use.get(key) or {"used": 0, "picked": 0, "last": 0})
            found.append(entry)
        if str(query.get("favourites") or "") in ("1", "true"):
            found = [entry for entry in found if entry["mine"].get("favourite")]
        order = {"used": lambda entry: (-entry["use"]["used"], -entry["use"]["picked"]),
                 "picked": lambda entry: (-entry["use"]["picked"], -entry["use"]["used"]),
                 "last": lambda entry: -entry["use"]["last"],
                 "recent": lambda entry: -entry.get("modified", 0)}.get(str(query.get("sort") or ""))
        if order is not None and (use is not None or query.get("sort") == "recent"):
            found.sort(key=order)  # stable: the same count stays in folder and name order
        return 200, {"kind": kind, "models": found}

    def answer_model_note(self, body):
        """Change NyxDiffusion's own note on a model: body {"kind", "file", and any of "favourite",
        "weight", "triggers", "note", "defaults"}, None taking one away. The model must be one
        the index has."""
        body = body if isinstance(body, dict) else {}
        kind, file = str(body.get("kind") or ""), str(body.get("file") or "")
        if kind not in model_index.KINDS:
            return 400, {"error": "There is no such kind of model: %s." % kind}
        entry = next((one for one in self._models_shown(kind) if one["file"] == file), None)
        if entry is None:
            return 404, {"error": "There is no such model here."}
        note = self.model_notes.change(kind, file, dict((field, body[field]) for field in model_notes.FIELDS if field in body),
                                       entry.get("sha256") or "", entry.get("size") or 0)
        return 200, {"kind": kind, "file": file, "mine": note}

    # ------------------------------------------------------------ Civitai

    @staticmethod
    def _civitai(work):
        """An answer from Civitai, or the reason there is none."""
        try:
            return 200, work()
        except (AttributeError, TypeError, KeyError, IndexError):
            # Civitai answered with something not of the shape its API has.
            return 502, {"error": civitai.UNREADABLE}
        except LookupError as error:
            return 404, {"error": str(error)}
        except (ValueError, FileExistsError) as error:
            return 400, {"error": str(error)}
        except RuntimeError as error:
            return 502, {"error": str(error)}

    def answer_civitai_key(self, query=None):
        return 200, self.civitai_key.shown()

    def answer_civitai_key_set(self, body):
        body = body if isinstance(body, dict) else {}
        try:
            return 200, self.civitai_key.set(str(body.get("key") or ""))
        except ValueError as error:
            return 400, {"error": str(error)}

    def answer_civitai_post_preview(self, body):
        """What a draft on Civitai would be (civitai_post.draft): the pictures as they would be
        sent, the title, text and tags, whether the words go along, and a token of it all."""
        return self._civitai(lambda: civitai_post.draft(self.library, civitai_post.clean(body))[0])

    def answer_civitai_post(self, body):
        """Make the draft that was shown: body as for the preview, with its token. Only ever a
        draft; publishing is done on Civitai's site."""
        token = str((body or {}).get("token") or "") if isinstance(body, dict) else ""
        return self._civitai(lambda: civitai_post.send(self.civitai_mcp(), self.library, civitai_post.clean(body), token))
    def answer_civitai_search(self, query=None):
        """Civitai's models by the page's filters; "link" in place of them opens that model."""
        query = query if isinstance(query, dict) else {}
        link = civitai.link_of(query.get("link") or query.get("query") or "")
        if link:
            return self._civitai(lambda: {"items": [civitai.summary(self.civitai.get("/models/%d" % link["model"]))], "next": None, "link": link})
        return self._civitai(lambda: self.civitai.search(query))

    def answer_civitai_model(self, query=None):
        query = query if isinstance(query, dict) else {}
        link = civitai.link_of(query.get("link") or "")
        model_id = link["model"] if link else query.get("id")
        if not str(model_id or "").isdecimal():
            return 400, {"error": "Which model? Give its id or its link."}
        return self._civitai(lambda: dict(self.civitai.model(int(model_id)), chosen=(link or {}).get("version")))

    def answer_civitai_download(self, body):
        body = body if isinstance(body, dict) else {}
        if not str(body.get("version") or "").isdecimal():
            return 400, {"error": "Which version? Give its id."}
        file_id = body.get("file")
        return self._civitai(lambda: self.downloads.add(int(str(body["version"])), int(str(file_id)) if str(file_id or "").isdecimal() else None,
                                                        str(body.get("folder") or "")))

    def answer_civitai_downloads(self, query=None):
        return 200, {"jobs": self.downloads.list()}

    def answer_civitai_cancel(self, body):
        body = body if isinstance(body, dict) else {}
        return 200, {"cancelled": self.downloads.cancel(str(body.get("id") or ""))}

    def answer_civitai_installed(self, body):
        """The installed models of a kind that Civitai knows by their sha256, and which of them
        have a newer version. Sends those sha256 to Civitai: only when the page asks."""
        body = body if isinstance(body, dict) else {}
        kind = str(body.get("kind") or "loras")
        if kind not in model_index.KINDS:
            return 400, {"error": "There is no such kind of model: %s." % kind}
        return self._civitai(lambda: {"kind": kind, "models": civitai.lookup_installed(self.civitai, self.model_index.list(kind))})

    def model_picture(self, kind, file):
        # type: (str, str) -> Optional[Tuple[str, str, str]]
        path = self.model_index.picture(kind, file)
        if path is None:
            return None
        ending = os.path.splitext(path)[1].lower()
        # A preview can be swapped for a new one under the same name: kept for an hour only.
        return path, model_index.PICTURE_TYPES.get(ending, "application/octet-stream"), "max-age=3600"

    def reference_file(self, card_id, size):
        # type: (str, str) -> Optional[Tuple[str, str]]
        path = self.references.path(card_id, thumb=(size == "thumb"))
        if path is None or not os.path.isfile(path):
            return None
        return path, "image/jpeg" if size == "thumb" else "image/png"

    # ------------------------------------------------------------ recipes and statistics

    @staticmethod
    def _recipe_extras_notes(given, request):
        # type: (Dict[str, Any], Dict[str, Any]) -> List[str]
        """What became of a recipe's regions, sampling options, checkpoints mixed in or switched
        to, guides and references on this host: what is in the request, and what was left out."""
        notes = []  # type: List[str]
        short = recipes.model_file
        regions_given = given.get("regions") if isinstance(given.get("regions"), dict) else {}
        if regions_given:
            parts = len(request["regions"]["prompts"]) if request.get("regions") else 0
            notes.append("The regions of the frame (%d) are in use." % parts if parts
                         else "The recipe's regions could not be used here.")
        if given.get("sampling"):
            kept = sorted(request.get("sampling") or {})
            dropped = sorted(key for key in given["sampling"] if key not in kept) if isinstance(given["sampling"], dict) else []
            if kept:
                notes.append("Sampling options in use: %s." % ", ".join(kept))
            if dropped:
                missing = [key for key in dropped if ":" in key]
                if missing:
                    notes.append("Sampling options omitted because their add-ons aren't installed: %s." % ", ".join(missing))
                if len(missing) < len(dropped):
                    notes.append("Sampling options left out: %s." % ", ".join(key for key in dropped if ":" not in key))
        for key, kept_text, gone_text in (("mix", "The checkpoint %s is mixed in.", "The checkpoint %s to mix in is not here: left out."),
                                          ("switch", "The last steps go on with %s.", "The second checkpoint %s is not here: left out.")):
            other = given.get(key)
            if isinstance(other, dict) and other.get("model"):
                notes.append((kept_text if request.get(key) else gone_text) % short(str(other["model"])))
        for key, ident, label in (("refs", "id", "Reference images"), ("controls", "ref", "ControlNet")):
            asked = given.get(key) if isinstance(given.get(key), list) else []
            if not asked:
                continue
            got = [one.get(ident) for one in request.get(key) or []]
            gone = [str(one.get("card") or "a picture") for one in asked if isinstance(one, dict) and one.get(ident) not in got]
            if got:
                notes.append("%s in use: %d." % (label, len(got)))
            if gone:
                notes.append("%s left out, their picture or model is not here: %s." % (label, ", ".join(gone)))
        return notes

    def _recipe_request(self, request):
        # type: (Dict[str, Any]) -> Dict[str, Any]
        """A cleaned request as a recipe holds it: the cards whole, and the checkpoint by its
        name also when it is simply the one that is loaded."""
        kept = dict((key, request[key]) for key in ("prompt", "negative") + recipes.NUMBERS + recipes.NAMES + recipes.SET if key in request)
        kept["model"] = request.get("model") or self.host.model()
        kept["cards"] = [dict(card, **({"written": True} if pick.get("written") else {})) for pick, card in
                         ((pick, self.cards.get(pick["source"], pick["name"])) for pick in request.get("cards") or []) if card]
        # The rest of the request; guides and references with the name of their card, which is
        # what is said of them where the card is not.
        names = dict((card["id"], card.get("name") or "") for card in self.references.list())
        for key in recipes.EXTRAS:
            value = request.get(key)
            if not value:
                continue
            if key == "refs":
                value = [dict(pick, card=names.get(pick["id"], "")) for pick in value]
            elif key == "controls":
                value = [dict(unit, card=names.get(unit["ref"], "")) for unit in value]
            elif key == "regions" and value.get("cards"):
                # Each part's cards whole, as the request's own are.
                value = dict(value, cards=[[card for card in (self.cards.get(pick["source"], pick["name"]) for pick in picks) if card]
                                           for picks in value["cards"]])
            kept[key] = value
        return kept

    # ------------------------------------------------------------ setups
    def answer_setup(self, _body=None):
        return 200, {"setup": self.setups.current()}

    def answer_setup_set(self, body):
        """Use a setup: body["setup"], or None for the usual layout."""
        done, setup = self.setups.set_current((body or {}).get("setup"))
        if not done:
            return 400, {"error": "That is not a layout."}
        return 200, {"setup": setup}

    def answer_setups(self, _body=None):
        return 200, {"setups": self.setups.list()}

    def answer_setup_save(self, body):
        """Keep a setup: body["setup"] with its name and note."""
        saved = self.setups.save((body or {}).get("setup"))
        if saved is None:
            return 400, {"error": "That is not a layout."}
        return 200, {"saved": saved, "setups": self.setups.list()}

    def answer_setup_use(self, body):
        """Use a saved setup: body["id"]."""
        setup = self.setups.get(str((body or {}).get("id") or ""))
        if setup is None:
            return 404, {"error": "There is no such layout."}
        setup.pop("id", None)
        setup.pop("addon", None)
        return self.answer_setup_set({"setup": setup})

    def answer_setup_rename(self, body):
        body = body or {}
        setup = self.setups.get(str(body.get("id") or ""))
        if setup is None:
            return 404, {"error": "There is no such layout."}
        for key in ("name", "note"):
            if isinstance(body.get(key), str):
                setup[key] = body[key]
        self.setups.save(setup, setup["id"])
        return 200, {"setups": self.setups.list()}

    def answer_setup_delete(self, body):
        setup_id = str((body or {}).get("id") or "")
        if not self.setups.delete(setup_id):
            setup = self.setups.get(setup_id)
            if setup is not None and setup.get("addon"):
                return 400, {"error": "This layout comes with the add-on “%s”: switch the add-on off to remove it." % setup["addon"]}
            return 404, {"error": "There is no such layout."}
        return 200, {"setups": self.setups.list()}

    def answer_setup_import(self, data):
        """Take a setup file in: the bytes of the file. It is kept, not used."""
        if not data or len(data) > setups.MAX_FILE:
            return 400, {"error": "That file is not a layout." if not data else "That file is too large for a layout."}
        try:
            given = json.loads(data.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError):
            return 400, {"error": "That file is not a layout."}
        saved = self.setups.save(given)
        if saved is None:
            return 400, {"error": "That file is not a layout."}
        return 200, {"saved": saved, "setups": self.setups.list()}

    def setup_file(self, setup_id):
        # type: (str) -> Optional[Tuple[str, bytes]]
        """(file name, bytes) of a saved setup to hand out, or None."""
        setup = self.setups.get(setup_id)
        if setup is None:
            return None
        setup.pop("id", None)
        setup.pop("addon", None)
        return setups.file_name(setup), json.dumps(setup, ensure_ascii=False, indent=2).encode("utf-8")

    def answer_recipes(self, _body=None):
        return 200, {"recipes": self.recipes.list()}

    def answer_recipe_save(self, body):
        """Keep the way of working the page has now as a recipe: body["name"], body["note"],
        body["request"], body["finish"], and body["axes"] as the Compare station's form holds
        them ({"x": {"kind", "values"}, "y": ...}) or nothing."""
        body = body or {}
        recipe = {"kind": recipes.MARK, "name": body.get("name"), "note": body.get("note"),
                  "request": self._recipe_request(self.clean(body.get("request"))),
                  "finish": self.clean_finish(body.get("finish")), "axes": body.get("axes")}
        saved = self.recipes.save(recipe)
        return 200, {"recipe": saved, "recipes": self.recipes.list()}

    def answer_recipe_from(self, body):
        """A recipe of how a picture of a sheet was made: body["id"], body["name"]. Its own
        words and its cards when the picture has them apart, else its whole prompt; its
        settings and its seed; and how it was finished, when it was."""
        body = body or {}
        shown = str(body.get("id") or "")
        record = self.library.get(shown)
        if record is not None and record.get("kind", "draft") != "draft":
            record = self.library.get(record.get("parent") or "")
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        params = record["params"]
        own = params.get("own") if isinstance(params.get("own"), dict) else None
        given = dict(params, width=record["width"], height=record["height"], count=self.settings()["count"])
        if own is not None:
            given.update(prompt=own.get("prompt"), negative=own.get("negative"))
        else:
            given["cards"] = []  # the prompt of the picture has the cards' words in it already
        given["regions"] = regions_as_written(params.get("regions"))
        recipe = {"kind": recipes.MARK, "name": body.get("name") or "Seed %s" % params.get("seed", ""),
                  "note": body.get("note")}
        meant = self._checkpoint_of(params)
        certain = meant.alike == 1 and not meant.other
        recipe["request"] = self._recipe_request(self.clean(dict(given, model=meant.name) if certain else given))
        if params.get("model") and not certain:
            # As written: it is said when the recipe is used.
            recipe["request"]["model"] = checkpoint_names.with_hash(str(params["model"]), str(params.get(checkpoint_names.HASH) or ""))
        final = self.library.finished_as(shown, record["id"])
        if final is not None:
            recipe["finish"] = self.clean_finish(final["params"].get("finish"))
        # The grade of its newest version without lettering, when Adjust made that one.
        clean = next((picture["clean"] for picture in self.library.tray() if picture["id"] == record["id"]), "")
        graded = self.library.get(clean) if clean else None
        if graded and graded["params"].get("fixed") == ADJUSTED and isinstance(graded["params"].get("adjust"), dict):
            recipe["look"] = graded["params"]["adjust"].get("stack")
        saved = self.recipes.save(recipe)
        return 200, {"recipe": saved, "recipes": self.recipes.list()}

    def _recipe_cards(self, prompt, negative, cards, loose):
        # type: (str, str, Any, List[str]) -> Tuple[str, str, List[Dict[str, str]]]
        """A recipe's cards made ready for this host: the words and the picks. A card this host
        does not have, or has with other words, has its words written into the texts, so the
        prompt is the one the recipe was written for; its name is added to `loose`."""
        picks = []
        for card in cards if isinstance(cards, list) else []:
            if not isinstance(card, dict) or not isinstance(card.get("name"), str):
                continue
            mine = self.cards.get(card.get("source") or "", card["name"])
            if mine is not None and (mine["prompt"], mine["negative"]) == (card.get("prompt"), card.get("negative")):
                picks.append(dict({"source": card["source"], "name": card["name"]}, **({"written": True} if card.get("written") is True else {})))
                continue
            loose.append(card.get("title") or card["name"])
            if card.get("written") is True:  # its words are in the texts, and stay there as the user's own
                continue
            for field in ("prompt", "negative"):
                piece, current = str(card.get(field) or ""), (prompt if field == "prompt" else negative)
                merged = piece.replace(PLACEHOLDER, current) if PLACEHOLDER in piece else join_words([current, piece])
                if field == "prompt":
                    prompt = merged
                else:
                    negative = merged
        return prompt, negative, picks

    def answer_recipe_use(self, body):
        """A recipe made ready for this host: body["id"]. Answers with the request and the way
        of finishing for the forms, the axes as they were kept, and in "notes" what of the
        recipe this host does not have and what was done about it. Nothing is changed or made."""
        recipe = self.recipes.get(str((body or {}).get("id") or ""))
        if recipe is None:
            return 404, {"error": "There is no such recipe."}
        notes = []
        given = dict(recipe["request"])
        loose = []
        prompt, negative, picks = self._recipe_cards(given.get("prompt", ""), given.get("negative", ""), given.get("cards"), loose)
        parts = given.get("regions")
        if isinstance(parts, dict) and isinstance(parts.get("cards"), list) and isinstance(parts.get("prompts"), list):
            # Each part's cards the same way, into that part's words.
            negatives = parts.get("negatives")
            parts = dict(parts, prompts=list(parts["prompts"]), negatives=list(negatives) if isinstance(negatives, list) else [])
            parts["negatives"] += [""] * (len(parts["prompts"]) - len(parts["negatives"]))
            chosen = []
            for number, cards in enumerate(parts["cards"][:len(parts["prompts"])]):
                parts["prompts"][number], parts["negatives"][number], mine = self._recipe_cards(
                    str(parts["prompts"][number] or ""), str(parts["negatives"][number] or ""), cards, loose)
                chosen.append(mine)
            parts["cards"] = chosen
            given["regions"] = parts
        if loose:
            notes.append("Texts of styles missing from your packs were added directly to the prompt: %s." % ", ".join(loose))
        given.update(prompt=prompt, negative=negative, cards=picks)
        wanted = given.get("model") or ""
        short = recipes.model_file
        meant = self._checkpoint_of({"model": wanted})
        match = meant.name
        if checkpoint_names.note(wanted, meant):
            notes.append(checkpoint_names.note(wanted, meant))
        if wanted and match is None and short(wanted) != short(self.host.model()):
            notes.append("The checkpoint %s is not here: the one that is loaded is used." % short(wanted))
        given["model"] = "" if match is None or match == self.host.model() else match
        # A checkpoint mixed in or switched to is found by its name the same way.
        for key in ("mix", "switch"):
            other = given.get(key)
            if isinstance(other, dict) and isinstance(other.get("model"), str):
                found = self._host_checkpoint(other["model"])
                given[key] = dict(other, model=found or other["model"])
        # A sampler or a schedule the other kind of host calls by another name is the same one
        # here, under this host's name, when the table of names knows the pair (names()).
        table = self.names()
        for key, label, have in (("sampler", "sampler", self.host.samplers()), ("scheduler", "schedule", self.host.schedulers())):
            wanted = given.get(key)
            if not isinstance(wanted, str) or not wanted or wanted in have:
                continue
            pairs = table.get(key) or {}
            # From ComfyUI's name to the A1111 family's, or the other way round.
            mine = next((name for name in [pairs.get(wanted)] + [other for other, same in pairs.items() if same == wanted]
                         if name and name in have), None)
            if mine is not None:
                notes.append("The %s %s is called %s here." % (label, wanted, mine))
                given[key] = mine
        request = self.clean(given)
        for key, label in (("sampler", "sampler"), ("scheduler", "schedule")):
            if given.get(key) and request[key] != given[key]:
                notes.append("The %s %s is not here: %s is used." % (label, given[key], request[key] or "the host's own"))
        if given.get("vae") and not request.get("vae"):
            notes.append("The VAE %s is not here: the checkpoint's own is used." % given["vae"])
        notes.extend(self._recipe_extras_notes(given, request))
        if isinstance(recipe.get("look"), dict):
            # The look goes into Adjust's Looks; it is not put on anything by itself.
            name = self.looks.take_in(recipe.get("name") or "Recipe", recipe["look"])
            if name:
                notes.append("Its preset is in Adjust’s presets: %s." % name)
                notes.extend(self._missing_luts(recipe["look"]))
        finish = None
        if "finish" in recipe:
            finish = self.clean_finish(recipe["finish"])
            if recipe["finish"].get("upscaler") and finish["upscaler"] != recipe["finish"]["upscaler"]:
                notes.append("The upscaler %s is not here: %s is used." % (recipe["finish"]["upscaler"], finish["upscaler"] or "none"))
        return 200, {"recipe": recipe, "request": request, "finish": finish, "axes": recipe.get("axes"), "notes": notes}

    def answer_recipe_import(self, data):
        """Take a recipe file in: the bytes of the file."""
        if not data or len(data) > recipes.MAX_FILE:
            return 400, {"error": "That file is not a recipe." if not data else "That file is too large for a recipe."}
        try:
            given = json.loads(data.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError):
            return 400, {"error": "That file is not a recipe."}
        # Its pictures are read by the app's server alone (shared_pictures.rs).
        saved = self.recipes.save(dict(given, from_file=hashlib.sha256(data).hexdigest())) if isinstance(given, dict) else None
        if saved is None:
            return 400, {"error": "That file is not a recipe."}
        return 200, {"recipe": saved, "recipes": self.recipes.list()}

    def answer_recipe_rename(self, body):
        body = body or {}
        recipe = self.recipes.get(str(body.get("id") or ""))
        if recipe is None:
            return 404, {"error": "There is no such recipe."}
        for key in ("name", "note"):
            if isinstance(body.get(key), str):
                recipe[key] = body[key]
        self.recipes.change(recipe, recipe["id"])
        return 200, {"recipes": self.recipes.list()}

    def answer_recipe_delete(self, body):
        recipe_id = str((body or {}).get("id") or "")
        if not self.recipes.delete(recipe_id):
            recipe = self.recipes.get(recipe_id)
            if recipe is not None and recipe.get("addon"):
                return 400, {"error": "This recipe comes with the add-on “%s”: switch the add-on off to remove it." % recipe["addon"]}
            return 404, {"error": "There is no such recipe."}
        return 200, {"recipes": self.recipes.list()}

    def recipe_file(self, recipe_id):
        # type: (str) -> Optional[Tuple[str, bytes]]
        """(file name, bytes) of a recipe to hand out, or None."""
        recipe = self.recipes.get(recipe_id)
        if recipe is None:
            return None
        recipe.pop("id", None)
        return recipes.file_name(recipe), json.dumps(recipe, ensure_ascii=False, indent=2).encode("utf-8")

    def names(self):
        # type: () -> Dict[str, Dict[str, str]]
        """Which names of ComfyUI are a sampler or a schedule the A1111 family calls otherwise
        (recipes.same_names), read from names.json of the data folder: a library made on a host
        of the A1111 family has it. With no file, nothing is known to be the same and every
        name is counted as it is."""
        path = os.path.join(self.folder, "names.json")
        kept = {}  # type: Dict[str, Dict[str, str]]
        try:
            with io.open(path, encoding="utf-8") as handle:
                read = json.load(handle)
            if isinstance(read, dict):
                kept = dict((key, dict((str(name), str(label)) for name, label in read[key].items()))
                            for key in ("sampler", "scheduler") if isinstance(read.get(key), dict))
        except (OSError, ValueError):
            kept = {}
        return kept

    def answer_library_search(self, body=None):
        """The pictures of the sheets that match body's words, card, model, lora, since, until
        and mark, a page at a time (nyxdiffusion.library_search)."""
        from . import library_search

        pictures = [record for record in self.library.records() if medium_of(record) == "picture"]
        return 200, library_search.search(pictures, body or {}, self.cards.get)

    def answer_stats(self, query=None):
        """What is picked and what never is: see recipes.statistics(). With it, in "disk", what
        the data folder holds (see disk())."""
        answer = recipes.statistics(self.library.records(), self.cards.get, self.names())
        answer["disk"] = self.disk(str((query or {}).get(CLIENT) or ""))
        return 200, answer

    def disk(self, client=""):
        # type: (str) -> Dict[str, Any]
        """What the data folder holds, counted now: the pictures (full files counted, thumbnails
        only in the size), the folder, how many drafts the pruning has thrown away, and whether
        the folder can be opened for this client (may_open())."""
        files, size = 0, 0
        for folder in (self.library.images, self.references.folder):
            try:
                names = os.listdir(folder)
            except OSError:
                continue
            for name in names:
                lower = name.lower()
                if not lower.endswith((".png", ".jpg")):
                    continue
                try:
                    size += os.path.getsize(os.path.join(folder, name))
                except OSError:
                    continue
                if lower.endswith(".png"):
                    files += 1
        folder = os.path.realpath(self.folder)
        inside = folder.startswith(os.path.realpath(BASE_DIR) + os.sep)
        return {"files": files, "bytes": size, "folder": folder, "gone": self.library.gone_count(),
                "keep": kept_sheets(self.folder) or 0, "inside": inside, "open": self.may_open(client)}

    def may_open(self, client):
        # type: (str) -> bool
        """Whether the data folder may be opened on this machine for a request from `client`:
        only from that machine itself."""
        return is_loopback(client)

    # ------------------------------------------------------------ Edit in another program

    def _bring_edit(self, draft_id, from_id, image):
        # type: (str, str, Any) -> Optional[str]
        """A picture edited elsewhere, taken in as the newest version of its picture: its id, or
        None when that picture is no longer in the library."""
        record = self.library.get(draft_id)
        if record is None or record.get("kind", "draft") != "draft":
            return None
        # The words of the version it was made from, as they are: an editor leaves none in its file.
        path, words = self.library.path(from_id) or self.library.path(draft_id), ""
        if path and os.path.isfile(path):
            with Image.open(path) as source:
                words = source.info.get("parameters") if isinstance(source.info.get("parameters"), str) else ""
        final = self.library.add(image, dict(carried(record["params"]), fixed="edit"), record["sheet"], words,
                                 parent=draft_id, kind="final", made_from=from_id)
        return final["id"]

    def _version(self, version_id):
        # type: (str) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]
        """(the version, its picture's draft) for a version's id, or (None, None)."""
        record = self.library.get(version_id)
        if record is None or record.get("kind", "draft") not in ("draft", "final"):
            return None, None
        draft = record if record.get("kind", "draft") == "draft" else self.library.get(str(record.get("parent") or ""))
        return (record, draft) if draft is not None else (None, None)

    def answer_editors(self, body):
        """The editors installed, when the page is on this machine: {"local", "editors", "chosen",
        "folder"}. From another machine there are none: a file is taken back by a drop."""
        local = self.may_open(str((body or {}).get(CLIENT) or ""))
        found = edits.editors() if local else []
        chosen = self.edits.editor if any(one["id"] == self.edits.editor for one in found) else (found[0]["id"] if found else "")
        return 200, {"local": local, "editors": [{"id": one["id"], "name": one["name"]} for one in found], "chosen": chosen,
                     "folder": os.path.realpath(self.edits.folder) if local else ""}

    def answer_edit_open(self, body):
        """Open a version in another program: body {"id": the version, "editor": its id}. The
        version is saved into the folder of edits, the editor remembered and started; what is
        saved there comes back as a new version. Only from the machine the host runs on."""
        body = body or {}
        if not self.may_open(str(body.get(CLIENT) or "")):
            return 403, {"error": "Another program can be opened only on the computer running the engine. Download the "
                                  "picture and drop the edited file onto it."}
        record, draft = self._version(str(body.get("id") or ""))
        if record is None or draft is None:
            return 404, {"error": "That picture is not in the library."}
        found = edits.editors()
        editor = next((one for one in found if one["id"] == str(body.get("editor") or "")), None) or             next((one for one in found if one["id"] == self.edits.editor), found[0])
        image = self.library.open(record["id"])
        if image is None:
            return 404, {"error": "That picture's file is gone."}
        params = draft.get("params") or {}
        title = str(params.get("imported") or "seed-%s" % params.get("seed", ""))
        path = self.edits.save(image, draft["id"], record["id"], title)
        self.edits.choose(editor["id"])
        try:
            edits.launch(editor, path)
        except Exception as error:
            return 500, {"error": "%s could not be started: %s" % (editor["name"], str(error) or type(error).__name__)}
        return 200, {"file": os.path.basename(path), "editor": editor["name"], "draft": draft["id"]}

    def answer_edits_state(self, query):
        """How many edits came back so far, and the newest of a picture: query["id"] its draft.
        The page asks while a picture is out in another program."""
        draft = str((query or {}).get("id") or "")
        return 200, {"changes": self.edits.changes, "newest": self.edits.last.get(draft, "")}

    def answer_edit_take(self, data, query):
        """A file edited elsewhere, dropped on a picture: taken in as its newest version.
        query["id"]: the version it was made from (the one shown)."""
        record, draft = self._version(str((query or {}).get("id") or ""))
        if record is None or draft is None:
            return 404, {"error": "That picture is not in the library."}
        if not data or len(data) > MAX_IMPORT:
            return 400, {"error": "That file is empty or too large."}
        try:
            image = brought.brought(data)
        except Exception:
            return 400, {"error": "That file is not a picture."}
        new_id = self._bring_edit(draft["id"], record["id"], image)
        if new_id is None:
            return 404, {"error": "That picture is not in the library."}
        return 200, {"picture": self.library.get(new_id), "tray": self.library.tray()}

    def answer_open_folder(self, body):
        """Open the data folder, and only it, on the host's machine. Nothing in the request names
        a path; the rules of may_open() are checked here again."""
        if not self.may_open(str((body or {}).get(CLIENT) or "")):
            return 403, {"error": "The folder can be opened only on the machine running the engine."}
        try:
            open_folder(os.path.realpath(self.folder))
        except Exception:
            return 500, {"error": "The folder could not be opened."}
        return 200, {}

    def answer_cards(self, _body=None):
        """The packs of cards with their categories."""
        packs = self.cards.packs()
        return 200, {"packs": packs, "total": sum(pack["count"] for pack in packs)}

    def answer_cards_find(self, query):
        """Cards of a pack and a category that match a search: query["source"], ["category"],
        ["q"], ["offset"]; each may be left out."""
        query = query or {}
        try:
            offset = int(query.get("offset") or 0)
        except (TypeError, ValueError):
            offset = 0
        liked = shown(self._card_favourites) or set()
        if str(query.get("favourites") or "") in ("1", "true"):
            # The favourites alone: every one that matches, on one page.
            found = self.cards.find(str(query.get("source") or ""), str(query.get("category") or ""),
                                    str(query.get("q") or "")[:200], 0, limit=None)
            cards = [card for card in found["cards"] if (card["source"], card["name"]) in liked]
            found = {"total": len(cards), "offset": 0, "groups": [], "cards": cards}
            pictures = self.card_pictures.about_all([(card["source"], card["name"]) for card in cards], self._pack_paths())
        else:
            # Every card of the answer is looked at for its picture: each group says how many
            # of its cards have none, whatever part of it this page holds.
            found = self.cards.find(str(query.get("source") or ""), str(query.get("category") or ""),
                                    str(query.get("q") or "")[:200], 0, limit=None)
            pictures = self.card_pictures.about_all([(card["source"], card["name"]) for card in found["cards"]], self._pack_paths())
            without = {}  # type: Dict[Tuple[str, str], int]
            for card, about in zip(found["cards"], pictures):
                if not about["picture"]:
                    key = (card["source"], card["category"])
                    without[key] = without.get(key, 0) + 1
            for group in found["groups"]:
                group["without"] = without.get((group["source"], group["category"]), 0)
            offset = max(0, offset)
            found = dict(found, offset=offset, cards=found["cards"][offset:offset + CARDS_PAGE])
            pictures = pictures[offset:offset + CARDS_PAGE]
        for card, about in zip(found["cards"], pictures):
            card["favourite"] = (card["source"], card["name"]) in liked
            card.update(about)
        return 200, found

    def _pack_paths(self):
        """path_of(source) for one answer: each pack's full path looked up once."""
        known = {}  # type: Dict[str, str]

        def path_of(source):
            if source not in known:
                known[source] = self.cards.path(source)
            return known[source]
        return path_of

    # ------------------------------------------------------------ card pictures

    def _card_of(self, body):
        body = body or {}
        source, name = str(body.get("source") or ""), str(body.get("name") or "")
        return (source, name) if self.cards.get(source, name) else None

    def card_picture_file(self, parts):
        # type: (Dict[str, Any]) -> Optional[Tuple[str, str]]
        """(path, media type) of the picture a card shows, or None. "v" in the query only makes
        the address change when the picture does."""
        card = self._card_of(parts)
        if card is None:
            return None
        _, found = self.card_pictures.shown(card[0], card[1], self.cards.path(card[0]))
        if not found or not os.path.isfile(found):
            return None
        kind = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif"}
        return found, kind.get(os.path.splitext(found)[1].lower(), "image/webp")

    def _card_shows(self, source, name):
        return dict(self.card_pictures.about(source, name, self.cards.path(source)), source=source, name=name)

    def answer_card_made_with(self, query):
        card = self._card_of(query)
        if card is None:
            return 404, {"error": "There is no such style."}
        return 200, {"pictures": self.library.made_with(card[0], card[1])}

    def answer_card_picture_choose(self, body):
        """A picture of the library as a card's own: body["picture"] is its id. Only a picture
        made with that card may be."""
        card = self._card_of(body)
        if card is None:
            return 404, {"error": "There is no such style."}
        picture_id = str((body or {}).get("picture") or "")
        record = self.library.get(picture_id)
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        # A finished or fixed version was made with the cards of the draft it comes from.
        made, seen = [], record
        while seen is not None and not made:
            made = [one for one in (seen.get("params") or {}).get("cards") or [] if isinstance(one, dict)]
            seen = self.library.get(seen["parent"]) if seen.get("parent") and seen.get("parent") != seen["id"] else None
        if not any((one.get("source"), one.get("name")) == card for one in made):
            return 400, {"error": "That picture was not made with this style."}
        image = self.library.open(picture_id)
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        made_at = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(record.get("created") or time.time()))
        self.card_pictures.put(card[0], card[1], "chosen", image, {"from": picture_id, "made": made_at}, undoable=True)
        return 200, {"card": self._card_shows(*card)}

    def answer_card_picture_use_stylegrid(self, body):
        card = self._card_of(body)
        if card is None:
            return 404, {"error": "There is no such style."}
        if not self.card_pictures.about(card[0], card[1], self.cards.path(card[0]))["stylegrid"]:
            return 400, {"error": "Style Grid has no picture of this style."}
        removed = self.card_pictures.use_stylegrid(card[0], card[1])
        return 200, {"removed": removed, "card": self._card_shows(*card)}

    def answer_card_pictures_about(self, body):
        """The pictures of many cards at once, for the places that know a card only by its
        source and name (chips, the large view, Compare, Recipes, Statistics): body["cards"],
        at most MAX_CARDS_ABOUT. Answers them in the same order, each {source, name, title,
        category, picture, pv}; a card no longer in any pack has no picture and its name as
        its title."""
        body = body or {}
        asked = []
        for pick in body.get("cards") if isinstance(body.get("cards"), list) else []:
            if isinstance(pick, dict):
                asked.append((str(pick.get("source") or ""), str(pick.get("name") or "")))
            if len(asked) >= MAX_CARDS_ABOUT:
                break
        found = [self.cards.get(source, name) for source, name in asked]
        here = [card for card, one in zip(asked, found) if one is not None]
        pictures = iter(self.card_pictures.about_all(here, self._pack_paths()))
        answer = []
        for (source, name), one in zip(asked, found):
            if one is None:
                answer.append({"source": source, "name": name, "title": name, "category": "", "picture": "", "pv": 0})
                continue
            about = next(pictures)
            answer.append({"source": source, "name": name, "title": one.get("title") or name,
                           "category": one.get("category") or "", "picture": about["picture"], "pv": about["pv"]})
        return 200, {"cards": answer}

    def answer_card_picture_hide(self, body, hidden=True):
        """Hide Style Grid's picture of a card (body {source, name}), or show it again: the
        card is a name tile meanwhile. Undo takes it back. Style Grid's folder is not touched."""
        card = self._card_of(body)
        if card is None:
            return 404, {"error": "There is no such style."}
        if hidden and not self.card_pictures.about(card[0], card[1], self.cards.path(card[0]))["stylegrid"]:
            return 400, {"error": "Style Grid has no picture of this style."}
        self.card_pictures.hide(card[0], card[1], hidden)
        return 200, {"card": self._card_shows(*card)}

    def answer_card_picture_show(self, body):
        return self.answer_card_picture_hide(body, False)

    def answer_card_picture_remove(self, body):
        card = self._card_of(body)
        if card is None:
            return 404, {"error": "There is no such style."}
        removed = self.card_pictures.remove(card[0], card[1], self.cards.path(card[0]))
        if removed is None:
            return 400, {"error": "This style has no preview made in NyxDiffusion to remove."}
        return 200, {"removed": removed, "card": self._card_shows(*card)}

    def answer_card_picture_undo(self, _body=None):
        put = self.card_pictures.undo()
        if put is None:
            return 400, {"error": "There is nothing to put back."}
        return 200, {"put": put["kinds"], "card": self._card_shows(put["source"], put["name"])}

    def _card_picture_size(self, model):
        # type: (str) -> Tuple[int, int]
        """The size card pictures are made at: smaller for an SD 1.5 checkpoint."""
        found = self._checkpoints_by_name().get(model or self.host.model())
        return CARD_PICTURE_SMALL if found and found[0].get("base") == "SD 1.5" else CARD_PICTURE_SIZE

    def _host_checkpoint(self, name):
        # type: (str) -> Optional[str]
        """The host's own name of a checkpoint kept by name: the same name, else the same file
        (an A1111-family host writes the hash after a checkpoint once it has loaded it). None
        when the host has no such file."""
        return self._checkpoint_of({"model": name}).name

    def _checkpoint_of(self, params):
        # type: (Dict[str, Any]) -> checkpoint_names.Found
        """The checkpoint a picture names, by its name and the hash A1111 wrote beside it."""
        return checkpoint_names.find(checkpoint_names.wanted(str(params.get("model") or ""), str(params.get(checkpoint_names.HASH) or "")),
                                     str(params.get(checkpoint_names.HASH) or ""), self.host.models(), self._checkpoint_shas())

    def _checkpoint_shas(self):
        # type: () -> Callable[[str], str]
        """_checkpoint_sha() for the checkpoints of one question: what the server knows is read once."""
        kept = []  # type: List[Dict[str, Any]]

        def sha_of(name):
            # type: (str) -> str
            if not kept:
                try:
                    with open(os.path.join(self.folder, "model-hashes.json"), encoding="utf-8") as source:
                        kept.append(dict(json.load(source)["files"]))
                except Exception:  # none yet, or being written: then only a .json beside the model says it
                    kept.append({})
            return self._checkpoint_sha(name, kept[0])
        return sha_of

    def _checkpoint_sha(self, name, known):
        # type: (str, Dict[str, Any]) -> str
        """The sha256 of a checkpoint where it is known: worked out by the server for the file as
        it is now (hashes.rs), or said by the .json beside it. "": not known; nothing is read for it."""
        path = self.host.merge_source(name)
        if not path or not os.path.isfile(path):
            return ""
        real = os.path.realpath(path)
        about = os.stat(real)
        row = known.get(real)
        if isinstance(row, dict) and row.get("stamp") == [about.st_size, str(about.st_mtime_ns)]:
            return str(row.get("sha256") or "")
        side = model_index._sidecar(os.path.splitext(path)[0])
        return str(side.get("sha256") or "").lower()

    def answer_card_pictures_settings(self, query=None):
        """{base, negative, seconds}, and with query["model"] the size pictures would be made at
        and the seconds last measured for one picture of that size (0: not yet)."""
        settings = self.card_pictures.settings()
        kept = settings["model"]
        # The size follows the model asked about (the dialog's choice), else the kept one.
        width, height = self._card_picture_size(str((query or {}).get("model") or "") or (kept["checkpoint"] if kept else ""))
        settings["missing"] = bool(kept) and self._host_checkpoint(kept["checkpoint"]) is None
        settings.update(width=width, height=height, each=settings["seconds"].get("%dx%d" % (width, height), 0))
        return 200, settings

    def answer_card_pictures_make(self, body):
        """Make a picture for each of body["cards"]: each card alone in body["base"] and
        body["negative"], with the model and sampling of body["request"], one body["seed"] for
        all. The base words are kept as the next defaults. Answers the job."""
        body = body or {}
        cards, seen = [], set()
        for pick in body.get("cards") if isinstance(body.get("cards"), list) else []:
            if not isinstance(pick, dict):
                continue
            key = (str(pick.get("source") or ""), str(pick.get("name") or ""))
            if key in seen or self.cards.get(*key) is None:
                continue
            seen.add(key)
            cards.append({"source": key[0], "name": key[1]})
            if len(cards) >= MAX_CARD_PICTURES:
                break
        if not cards:
            return 400, {"error": "There are no styles to make previews for."}
        # The model and sampling card pictures are made with: body["model"], kept for the next
        # runs; else the kept one; else the request's (a run before any was kept).
        model = body.get("model") if isinstance(body.get("model"), dict) else self.card_pictures.settings()["model"]
        if model is None:
            given = body.get("request") if isinstance(body.get("request"), dict) else {}
            model = {"checkpoint": given.get("model"), "sampler": given.get("sampler"), "scheduler": given.get("scheduler"),
                     "steps": given.get("steps"), "cfg": given.get("cfg")}
        wanted = str(model.get("checkpoint") or "") or self.host.model()
        checkpoint = self._host_checkpoint(wanted)
        if checkpoint is None:
            return 409, {"error": "%s is not here any more: choose another model for style previews." % recipes.model_file(wanted)}
        # Only the model and sampling: none of the request's cards, regions or references.
        request = self.clean({"model": checkpoint, "sampler": model.get("sampler"), "scheduler": model.get("scheduler"),
                              "steps": model.get("steps"), "cfg": model.get("cfg")})
        self.card_pictures.set_model({"checkpoint": request["model"] or checkpoint, "sampler": request["sampler"],
                                      "scheduler": request["scheduler"], "steps": request["steps"], "cfg": request["cfg"]})
        base = str(body.get("base") if isinstance(body.get("base"), str) else self.card_pictures.settings()["base"])[:MAX_TEXT]
        negative = str(body.get("negative") if isinstance(body.get("negative"), str) else self.card_pictures.settings()["negative"])[:MAX_TEXT]
        self.card_pictures.set_defaults(base, negative)
        seed = body.get("seed")
        if isinstance(seed, bool) or not isinstance(seed, (int, float)) or seed != seed or seed < 0:
            seed = random.randrange(0, 2 ** 31)
        request["width"], request["height"] = self._card_picture_size(request.get("model") or "")
        request.update(seed=int(min(seed, LIMITS["seed"][1])), base=base, negative=negative, cards=cards, count=1,
                       label="Card pictures · %s" % str(body.get("label") or body.get("category") or "")[:80]
                       if (body.get("label") or body.get("category")) else "Card pictures",
                       current="")
        request.pop("refs", None)
        return 200, {"job": self.queue.submit("card_pictures", request, len(cards))}

    def _run_card_pictures(self, job):
        # type: (Job) -> None
        """Make the pictures of a card_pictures job, one card at a time: what is made is kept
        as the card's "made" picture; nothing goes into the library."""
        request = job.request
        size = "%dx%d" % (request["width"], request["height"])
        failed = []  # type: List[Exception]
        for index, card in enumerate(request["cards"]):
            if index:
                # Sheets asked meanwhile are made between two cards.
                self.queue.let_others_go(job)
            if job.stop:
                return
            found = self.cards.get(card["source"], card["name"])
            if found is None:
                job.done += 1
                continue
            request["current"] = found["title"]
            request["current_category"] = found.get("category") or ""
            composed = self.cards.compose(request["base"], request["negative"], [card])
            one = dict(request, prompt=composed["prompt"][:MAX_TEXT], negative=composed["negative"][:MAX_TEXT], cards=[])
            for key in ("base", "label", "current", "current_category", "count", "each"):
                one.pop(key, None)
            made = []
            started = time.time()
            try:
                self.host.generate(one, 1, lambda image, params, infotext: made.append(image), lambda: job.stop)
            except Exception as error:  # a card whose words cannot be used leaves the others to be made
                if job.stop:
                    return
                traceback.print_exc()
                failed.append(error)
                continue
            if made and not job.stop:
                self.card_pictures.put(card["source"], card["name"], "made", made[0],
                                       {"model": one.get("model") or self.host.model(), "seed": one["seed"], "base": request["base"],
                                        "negative": request["negative"], "width": one["width"], "height": one["height"]})
                took = time.time() - started
                self.card_pictures.measured(size, took)
                # The run's own mean time per picture, for the page to say how long is left.
                request["each"] = round((request.get("each", 0) * job.done + took) / (job.done + 1), 2)
                job.done += 1
        request["current"] = ""
        request["current_category"] = ""
        if failed:
            raise failed[0]

    def _card_favourites(self):
        """The favourite cards, as a set of (source, name): a card is its file and its name."""
        kept = read_kept(os.path.join(self.folder, CARD_FAVOURITES))
        return set((str(one[0]), str(one[1])) for one in (kept if isinstance(kept, list) else []) if isinstance(one, list) and len(one) == 2)

    def answer_card_favourite(self, body):
        """Mark a card a favourite or not: body {"source", "name", "favourite"}."""
        body = body or {}
        key = (str(body.get("source") or ""), str(body.get("name") or ""))
        if self.cards.get(*key) is None:
            return 404, {"error": "There is no such style."}
        with self._lock:
            liked = self._card_favourites()
            if body.get("favourite") is True:
                liked.add(key)
            else:
                liked.discard(key)
            path = os.path.join(self.folder, CARD_FAVOURITES)
            with io.open(path + ".tmp", "w", encoding="utf-8") as handle:
                handle.write(json.dumps(sorted([list(one) for one in liked]), ensure_ascii=False))
            os.replace(path + ".tmp", path)
        return 200, {"source": key[0], "name": key[1], "favourite": key in liked}

    def answer_compose(self, body):
        """What a text and cards give together, to show before a sheet is asked for:
        body["prompt"], body["negative"], body["cards"]."""
        body = body or {}
        text = body.get("prompt") if isinstance(body.get("prompt"), str) else ""
        negative = body.get("negative") if isinstance(body.get("negative"), str) else ""
        return 200, self.cards.compose(text[:MAX_TEXT], negative[:MAX_TEXT], body.get("cards"))

    def answer_finish(self, body):
        """Finish pictures from the pictures themselves: body["ids"], body["how"]. With body["again"] pictures
        that were finished or fixed already, each from the version _finish_source() names."""
        body = body or {}
        ids = []
        for picture_id in body.get("ids") if isinstance(body.get("ids"), list) else []:
            record = self.library.get(str(picture_id))
            if record is not None and record.get("kind", "draft") == "draft" and record["id"] not in ids:
                ids.append(record["id"])
        if not ids:
            return 400, {"error": "Pick the pictures for Hires fix first."}
        how = self.clean_finish(body.get("how"))
        told = {} if self._remember(finish=how) else {"unkept": True}
        asked = {"ids": ids, "how": how}  # type: Dict[str, Any]
        if body.get("again") is True:
            asked["sources"] = dict((picture_id, self._finish_source(picture_id)) for picture_id in ids)
        # Turbo (nyxdiffusion.turbo) for the finish's size: used when built, built after it when not.
        self.host.want_turbo(body.get("turbo") is True)
        if body.get("turbo") is True and self.host.can_turbo():
            asked["turbo"] = True
        return 200, dict(told, job=self.queue.submit("finish", asked, len(ids)))

    def answer_finish_settings(self, body):
        """Keep how pictures are finished, as the finishing panel has it now: body["how"],
        cleaned as a finish cleans it. No job: the next finish and the next start read it back."""
        how = self.clean_finish((body or {}).get("how"))
        if not self._remember(finish=how):
            return 500, {"error": "The Hires fix settings could not be saved."}
        return 200, {"finish": how}

    def _take_folder(self, body, refused_here, words=""):
        # type: (Dict[str, Any], str, str) -> Tuple[Optional[Tuple[int, Dict[str, Any]]], str, List[str], Dict[str, Any]]
        """Take the next MAX_FINISH pictures of body["folder"] on the host's machine, those after the file body["after"],
        into the library as one sheet: (a refusal or None, the sheet, the new pictures' ids, what the answer says: "skipped",
        the files not taken, "next", the file to go on after, "" at the end, and "left", how many come after it).
        refused_here is the sentence for a request from another machine."""
        if not is_loopback(str(body.get(CLIENT) or "")):
            return (403, {"error": refused_here}), "", [], {}
        folder = str(body.get("folder") or "").strip().strip('"')
        if not folder or not os.path.isdir(folder):
            return (400, {"error": "There is no such folder."}), "", [], {}
        names = sorted((name for name in os.listdir(folder) if name.lower().endswith(FOLDER_PICTURES)
                        and os.path.isfile(os.path.join(folder, name))), key=lambda name: (name.lower(), name))
        if not names:
            return (400, {"error": "That folder has no pictures."}), "", [], {}
        after = str(body.get("after") or "")
        if after:  # by its place in the order: the file itself may be gone by now
            names = [name for name in names if (name.lower(), name) > (after.lower(), after)]
        sheet, ids, skipped = uuid.uuid4().hex, [], []  # type: str, List[str], List[str]
        for name in names[:MAX_FINISH]:
            path = os.path.join(folder, name)
            try:
                data = b""
                if os.path.getsize(path) <= MAX_IMPORT:
                    with open(path, "rb") as handle:
                        data = handle.read()
            except OSError:  # held by another program, or gone meanwhile
                data = b""
            status, made = self.answer_import(data, name, sheet=sheet, words=words)
            if status == 200:
                ids.append(made["picture"]["id"])
            else:
                skipped.append(name)
        left = max(0, len(names) - MAX_FINISH)
        if not ids and not left and not after:
            return (400, {"error": "None of that folder's pictures could be read.", "skipped": skipped}), "", [], {}
        return None, sheet, ids, {"skipped": skipped, "left": left, "next": names[MAX_FINISH - 1] if left else ""}

    def answer_finish_folder(self, body):
        """Finish every picture of a folder on the host's machine: body["folder"], body["how"] as
        for answer_finish, body["prompt"] the words for a picture that says none of its own.
        They are taken into the library as one batch, each with what its file says of how it was
        made, and finished in one job; a large folder by several requests (_take_folder). Only from the machine itself: the request names a path."""
        body = body or {}
        words = body.get("prompt") if isinstance(body.get("prompt"), str) else ""
        refused, sheet, ids, rest = self._take_folder(body, "A folder can be put through Hires fix only on the computer running the engine.", words)
        if refused:
            return refused
        how = self.clean_finish(body.get("how"))
        self._remember(finish=how)
        job = self.queue.submit("finish", {"ids": ids, "how": how}, len(ids)) if ids else None
        return 200, dict(rest, job=job, sheet=sheet, pictures=len(ids))

    def answer_import(self, data, name="", sheet=None, words=""):
        """Take a picture from outside into the library as a sheet of one (or into `sheet`), and
        read out of it how it was made; `words` stand for a picture that says none. Answers with
        the picture and with the request its parameters give."""
        if not data:
            return 400, {"error": "no image"}
        if len(data) > MAX_IMPORT:
            return 400, {"error": "That file is too large."}
        try:
            image = Image.open(io.BytesIO(data))
            image.load()
            text, _, info, other_program = file_read.texts_of(image)
            prompt = info.get("prompt")
            image = brought.put_right(image)
        except Exception:
            return 400, {"error": "That file is not a picture."}
        found, tags, graph = {}, [], False  # type: Dict[str, Any], List[str], bool
        other = []  # type: List[Dict[str, str]]
        if other_program is not None:  # SwarmUI, Fooocus, InvokeAI, NovelAI
            found, tags = file_read.params_of_read(other_program, self._here_name, MAX_TEXT)
            other, graph = other_program["other"], True
        elif text.strip():
            found = read_parameters(text, other)
            line = foreign.a1111(found, other)
            tags = file_read.params_of_read({"words": None, "negative": None, "settings": {}, "loras": line["loras"] or []}, self._here_name, MAX_TEXT)[1]
            options = foreign.options_of(found)
            if options:
                found["sampling"] = options
        if other:
            if checkpoint_names.hash_in(other):
                found[checkpoint_names.HASH] = checkpoint_names.hash_in(other)
        if other_program is None and not text.strip() and isinstance(prompt, str):  # ComfyUI's graph
            found, tags = file_read.params_of_graph(prompt, self._here_name, MAX_TEXT)
            graph = bool(found or tags)
        # The sampler and the schedule by this host's names; one it does not have stays as written.
        unknown = []
        for key, here in zip(("sampler", "scheduler"), file_read.names_here(self._here_name, found.get("sampler"), found.get("scheduler"))):
            if here is not None:
                found[key] = here
            elif found.get(key):
                unknown.append(found[key])
        found.setdefault("width", image.width)
        found.setdefault("height", image.height)
        if words.strip() and not str(found.get("prompt") or "").strip():
            found["prompt"] = words[:MAX_TEXT]
        said = found.get("prompt") or ""
        tags = [tag for tag in tags if tag.lower() not in said.lower()]
        if tags:
            found["prompt"] = ", ".join(([said] if said else []) + tags)
        if graph:
            # Written into the kept picture as the A1111 family writes it: only what the file says.
            text = a1111_text(found, (image.width, image.height))
        request = self.clean(dict(found, count=self.settings()["count"]))
        if "seed" not in found:
            request["seed"] = -1
        params = dict((key, request[key]) for key in request if key != "count")
        # What the file does not say is not known: the request's own values would look true.
        for key in ("steps", "cfg", "sampler", "scheduler", "seed"):
            if found.get(key) in (None, ""):
                del params[key]
            elif found[key] in unknown:
                params[key] = found[key]
        params["model"] = str(found.get("model") or "")
        if found.get(checkpoint_names.HASH):
            params[checkpoint_names.HASH] = found[checkpoint_names.HASH]
        params["imported"] = str(name or "")[:200]
        record = self.library.add(image, params, sheet or uuid.uuid4().hex, text)
        answer = {"picture": record, "request": request, "read": bool(found.get("prompt") or "steps" in found)}
        return 200, dict(answer, unknown=unknown) if unknown else answer

    def _other_names(self, key):
        # type: (str) -> Dict[str, str]
        """The names the other kind of host has for this host's samplers or schedules, each to this host's."""
        pairs = dict(file_read.KNOWN_NAMES.get(key) or {})
        pairs.update(self.names().get(key) or {})
        found = dict((name, self._here_name(key, name)) for pair in pairs.items() for name in pair)
        return dict((name, here) for name, here in found.items() if here and here != name)

    def _here_lora(self, name):
        # type: (str) -> Optional[str]
        """This host's name of the LoRA a tag names, None when it is not here."""
        return lora_names.find(name, self.host.loras(), self.host.lora_files(), self.host.lora_aliases())

    def _here_name(self, key, wanted):
        # type: (str, Any) -> Optional[str]
        """This host's name of a sampler ("sampler") or a schedule ("scheduler") named `wanted`:
        the same name, or the one the other kind of host calls it by (names()); None when this
        host has no such one. "lora": what a prompt calls a LoRA's file (lora_names.called)."""
        if key == "lora":
            return lora_names.called(wanted, self.host.loras(), self.host.lora_files())
        have = self.host.samplers() if key == "sampler" else self.host.schedulers()
        if not isinstance(wanted, str) or not wanted:
            return None
        if wanted in have:
            return wanted
        pairs = dict(file_read.KNOWN_NAMES.get(key) or {})
        pairs.update(self.names().get(key) or {})
        def folded(name):
            # type: (str) -> str
            return name.replace(" ", "").lower()

        # Last, written otherwise: "SGMUniform", "Euler A".
        return next((name for name in [pairs.get(wanted)] + [other for other, same in pairs.items() if same == wanted]
                     + [name for name in have if folded(name) == folded(wanted)] + [other for other, same in pairs.items() if folded(same) == folded(wanted)]
                     if name and name in have), None)

    def answer_picture_read(self, data, name=""):
        """What a picture file says of how it was made (file_read.read), judged against this
        host, and "take": its values for the request in this host's terms, only those that can
        be taken. Nothing is written anywhere."""
        if not data:
            return 400, {"error": "no image"}
        if len(data) > MAX_IMPORT:
            return 400, {"error": "That file is too large."}
        try:
            found = file_read.read(data)
        except ValueError as error:
            return 400, {"error": str(error)}
        found["name"] = str(name or "")[:200]
        settings = found["settings"]
        def short(name):
            # type: (Any) -> str
            """A model by its file, without the ending: the A1111 family's text writes none."""
            return re.sub(r"\.(safetensors|ckpt|pt|pth|sft|gguf)$", "", recipes.model_file(name), flags=re.IGNORECASE)
        models = self.host.models()
        wanted = checkpoint_names.wanted(settings.get("model") or "", checkpoint_names.hash_in(found["other"]))
        meant = checkpoint_names.Found(None, 0, False)
        if isinstance(wanted, str) and wanted:
            meant = checkpoint_names.find(wanted, checkpoint_names.hash_in(found["other"]), models, self._checkpoint_shas())
            if meant.name is None:  # the same name with another ending
                meant = checkpoint_names.find(short(wanted), "", models, self._checkpoint_shas())
        match = meant.name
        sampler, scheduler = file_read.names_here(self._here_name, settings.get("sampler"), settings.get("scheduler"))
        about = {"here": match is not None, "name": short(settings["model"]) if settings.get("model") else wanted}  # type: Dict[str, Any]
        if meant.alike > 1:
            about["alike"] = meant.alike
        if meant.other:
            about["other"] = True
        found["host"] = {"model": about,
                         "sampler": sampler is not None, "scheduler": scheduler is not None}
        # A LoRA is here when this host has a file of that name, or takes it as an alias.
        known = set(short(name).lower() for name in self.host.loras()) | set(alias.lower() for alias in self.host.lora_aliases())
        for lora in found["loras"]:
            here = self._here_name("lora", lora.pop("file", lora["name"]))
            if here is not None and "/" in here:
                lora["name"] = here  # one of several of that file name
            several = short(lora["name"]).lower() in (short(name).lower() for name in self.host.lora_files())
            lora["here"] = self._here_lora(lora["name"]) is not None or lora["name"].lower() in known or (short(lora["name"]).lower() in known and not several)
        for card in found["cards"]:
            mine = self.cards.get(str(card.get("source") or ""), card["name"])
            card["here"] = mine is not None
            card["title"] = (mine or {}).get("title") or card.get("title") or card["name"]
        take = {}  # type: Dict[str, Any]
        if found["format"] == "nyxdiffusion":
            # The words as written and the cards apart; a card not here is written into the
            # words, as a recipe does.
            loose = []  # type: List[str]
            prompt, negative, picks = self._recipe_cards(found["own_words"] or "", found["own_negative"] or "", found["cards"], loose)
            take.update(prompt=prompt, negative=negative, cards=picks)
            parts = found.get("regions")
            if isinstance(parts, dict) and isinstance(parts.get("prompts"), list):
                parts = dict(parts, prompts=list(parts["prompts"]), negatives=list(parts.get("negatives") or []))
                parts["negatives"] += [""] * (len(parts["prompts"]) - len(parts["negatives"]))
                if isinstance(parts.get("cards"), list):
                    chosen = []
                    for number, cards in enumerate(parts["cards"][:len(parts["prompts"])]):
                        parts["prompts"][number], parts["negatives"][number], mine = self._recipe_cards(
                            str(parts["prompts"][number] or ""), str(parts["negatives"][number] or ""), cards, loose)
                        chosen.append(mine)
                    parts["cards"] = chosen
                take["regions"] = self.clean({"regions": parts}).get("regions")
            found["loose"] = loose
        else:
            if found["words"] is not None:
                take["prompt"] = found["words"][:MAX_TEXT]
            if found["negative"] is not None:
                take["negative"] = found["negative"][:MAX_TEXT]
        for key in ("width", "height", "steps", "cfg", "guidance", "seed", "clipSkip", "variation", "subseed"):
            if isinstance(settings.get(key), (int, float)) and not isinstance(settings.get(key), bool):
                take[key] = settings[key]
        if sampler is not None:
            take["sampler"] = sampler
        if scheduler is not None:
            take["scheduler"] = scheduler
        if match is not None:
            take["model"] = match
        if isinstance(settings.get("vae"), str) and settings["vae"]:
            # Written with or without its extension; taken when this host has that file.
            stem = os.path.splitext(settings["vae"])[0].lower()
            vae = next((name for name in self.host.vaes() if os.path.splitext(os.path.basename(name))[0].lower() == stem), None)
            if vae is not None:
                take["vae"] = vae
        options = foreign.options_of(settings)
        if options:
            take["sampling"] = options
        hires = settings.get("hires")
        if hires:
            upscaler = foreign.upscaler_here(hires["upscaler"], self.host.upscalers())
            found["host"]["upscaler"] = upscaler is not None
            own = ["scale", "denoise"] + (["upscaler"] if upscaler is not None else [])
            how = self.clean_finish(dict(hires, upscaler=upscaler, own=own, hires_steps=hires["steps"], steps={}))
            found["take_finish"] = dict((key, how[key]) for key in own + ["hires_steps", "own"])
        if take:
            # In the request's own terms and limits; only the keys the file gave.
            cleaned = self.clean(dict(take, cards=take.get("cards") or []))
            take = dict((key, cleaned[key]) for key in take if key in cleaned)
        found["take"] = take
        return 200, found

    def answer_jobs(self, _body=None):
        # The checkpoint the host has loaded goes along: a job may have changed it. In the app the
        # server answers /jobs (app/server/src/jobs.rs) from its line and answer_worker_live.
        return 200, {"jobs": self.queue.state(), "model": self.host.model()}

    def answer_live(self, query=None):
        """How the picture being made looks now (live.py); only {"seq"} when nothing changed since
        the `seen` one."""
        try:
            seen = int((query or {}).get("seen", -1))
        except (TypeError, ValueError):
            seen = -1
        return 200, self.live.told(seen)

    def answer_live_skip(self, body):
        """Leave out one picture being made and go on with the rest of its job: `unit` and `place`
        as /live gave them. {"skipped": false} when it was too late."""
        unit, place = body.get("unit"), body.get("place")
        if type(unit) is not int or type(place) is not int:
            return 400, {"error": "Which picture to skip is given by its unit and place."}
        job = self.queue.get(self.live.skip(unit, place))
        if job is None:
            return 200, {"skipped": False}
        job.total = max(0, job.total - 1)
        job.notes["skipped"] = int(job.notes.get("skipped", 0)) + 1
        return 200, {"skipped": True}

    def answer_worker_live(self, _body=None):
        """For the app's server: the jobs this engine runs now, as they are, and the loaded checkpoint."""
        return 200, {"jobs": self.queue.live(), "model": self.host.model()}

    def answer_worker_model(self, body):
        """For the app's server: what a model file that has just come is, by its header."""
        from . import what_model

        body = body if isinstance(body, dict) else {}
        return 200, what_model.what(str(body.get("path") or ""), str(body.get("kind") or ""))

    def answer_worker_let_go(self, body):
        """For the app's server: these model files are about to be deleted."""
        given = body.get("paths") if isinstance(body, dict) else None
        paths = [one for one in given if isinstance(one, str) and one] if isinstance(given, list) else []
        return 200, {"free": self.host.let_go_of(paths) if paths else True, "process": os.getpid()}

    def answer_worker_addons_changed(self, _body=None):
        """For the app's server: an add-on was switched, added or removed: load again what the
        add-ons give (their sampling options and code, LUTs, fonts)."""
        self.addons._tell()
        return 200, {"failed": dict(self.addons.failed)}

    def answer_worker_addons_failed(self, _query=None):
        """For the app's server: why each add-on that is on could not be loaded."""
        return 200, {"failed": dict(self.addons.failed)}

    def answer_worker_stop(self, body):
        """For the app's server: a job this engine runs was cancelled on the page."""
        body = body if isinstance(body, dict) else {}
        return 200, {"job": self.queue.stop(str(body.get("job") or ""), body.get("interrupt") is True)}

    # ------------------------------------------------------------ the Video station

    def video_options(self):
        # type: () -> Dict[str, Any]
        models = self.host.video_models()
        return video.options(models, dict((family, self.host.video_fast(family)) for family in set(models.values())),
                             self.host.video_upscalers(), [family for family in set(models.values()) if self.host.video_talk(family)],
                             self.host.video_smoothers(), [family for family in set(models.values()) if self.host.video_talk_two(family)],
                             self._video_later(), self.host.video_lines(), video.lora_halves(self.host.loras(), self.host.lora_files()),
                             self.host.film_follows())

    def _video_later(self):
        # type: () -> Dict[str, str]
        return getattr(self.host, "video_later", dict)()

    def answer_video(self, body):
        """Ask for a sheet of films: the request of the Video station (video.clean), each film with
        the next seed. A first and a last frame are pictures of the library, by id."""
        body = body or {}
        models = self.host.video_models()
        name = str(body.get("model") or "")
        gone = video.why_gone(name, self._video_later()) if name and name not in models else ""
        if gone:
            return 400, {"error": gone}
        if not models:
            return 400, {"error": "There is no video model here: put one in the diffusion_models folder."}
        if name not in models:
            return 400, {"error": "There is no video model named %s here." % name}
        request = video.clean(body, models[name])
        if not lora_names.split_loras(request["prompt"])[0]:
            return 400, {"error": "Write what the video should show."}
        for key in ("first", "last"):
            if request[key] and self.library.path(request[key]) is None:
                return 400, {"error": "The picture to start on is not in the library any more." if key == "first"
                             else "The picture to end on is not in the library any more."}
        if any(self.library.path(one) is None for one in request["between"]):
            return 400, {"error": "A picture to pass through is not in the library any more."}
        if request["after"] and self.library.video_path(request["after"]) is None:
            return 400, {"error": "The video to continue is no longer in the library."}
        if video.FAMILIES[request["family"]].get("picture_needed") and not (request["first"] or request["last"] or request["after"]):
            return 400, {"error": "This model makes a video from a picture: choose a first or a last frame."}
        wrong = self._video_loras(request) or self._video_lacks(request) or self._fit_motion(request) or self._fit_voice(request)
        if wrong:
            return 400, {"error": wrong}
        if request["fast"] and not self.host.video_fast(request["family"]):
            request["fast"] = False
            request["steps"] = video.FAMILIES[request["family"]]["defaults"]["steps"]
        request["sheet"] = uuid.uuid4().hex
        request["label"] = "Video"
        count = request.pop("count")
        # With keyframes, each film is made as one stretch from each picture to the next.
        return 200, {"job": self.queue.submit("video", request, count * (len(request["between"]) + 1)), "sheet": request["sheet"]}

    def _video_loras(self, request):
        # type: (Dict[str, Any]) -> str
        """What stops a film with the LoRAs of its prompt, before the job waits for its turn; ""."""
        return video.lora_problem(request["prompt"], self.host.loras(), self.host.lora_files(), self.host.lora_aliases())

    def _video_lacks(self, request):
        # type: (Dict[str, Any]) -> str
        """The file the model of a request needs beside it and has not, said before the job waits
        for its turn; "" when all are here."""
        return self.host.video_missing(request["model"], bool(request["first"] or request["last"] or request["after"]))

    def _fit_motion(self, request):
        # type: (Dict[str, Any]) -> str
        """For a family that takes its motion from a film (Wan Animate): the film checked and the
        request made at its rate and no longer than it; for one that may follow a film (Wan VACE), made
        no longer than it. The error, or "" when all is well."""
        if request.get("follow"):
            record = self.library.get(request["motion_from"])
            if record is None or self.library.video_path(request["motion_from"]) is None:
                return "The video to follow is no longer in the library."
            if request["follow"] not in self.host.film_follows():
                return FOLLOW_LACKS.get(request["follow"], "This way of following a video is not available here.")
            video.fit_to_followed(request, float((record.get("video") or {}).get("seconds") or 0))
        if request.get("reference") and self.library.path(request["reference"]) is None:
            return "The reference picture is no longer in the library."
        if not video.FAMILIES[request["family"]].get("motion"):
            return ""
        if not request["motion_from"]:
            return "Choose a video to copy the motion from."
        record = self.library.get(request["motion_from"])
        if record is None or self.library.video_path(request["motion_from"]) is None:
            return "The source video for motion is no longer in the library."
        about = record.get("video") or {}
        video.fit_to_motion(request, int(about.get("frames") or 1), float(about.get("fps") or request["fps"]))
        if not request["first"] and not request["after"]:
            return "Choose a picture to animate. Its character follows the video's motion."
        return ""

    def _voice_of(self, voice_id):
        # type: (str) -> Tuple[Optional[str], float]
        """(the sound file, its seconds) of a voice: a sound of the library, or a film with its
        sound; (None, 0) for anything else."""
        record = self.library.get(voice_id) if voice_id else None
        if record is None:
            return None, 0.0
        heard = self.library.sound_path(voice_id)
        if heard:
            return heard, float((record.get("audio") or {}).get("seconds") or 0)
        about = record.get("video") or {}
        film = self.library.video_path(voice_id)
        if film and about.get("sound"):
            return film, float(about.get("seconds") or 0)
        return None, 0.0

    def _words_of(self, request):
        # type: (Dict[str, Any]) -> str
        """For speech in the voice of a sample by an engine that wants to know what is said in it:
        the words put into the request, those of a sample said here being known. The error, or ""."""
        parts = audio.FAMILIES[request["family"]]
        need = parts.get("words")
        if not request.get("sample") and audio.needs_sample(request["family"]):
            return "This engine speaks in the voice of a sample: choose one."
        if audio.unspoken(request):
            if parts.get("tongues"):
                return "The chosen voice speaks another language than the text: choose another voice."
            return "This engine does not speak the language of the text: choose another model."
        if not request.get("sample") or not need:
            return ""
        about = (self.library.get(request["sample"]) or {}).get("params") or {}
        seconds = self._voice_of(request["sample"])[1]
        if not request.get("words") and audio.FAMILIES.get(about.get("family"), {}).get("speech") and about.get("prompt"):
            request["words"] = " ".join(str(about["prompt"]).split())[:audio.MAX_WORDS]
        if seconds > audio.WORDS_SECONDS:
            request.pop("words", None)  # they are of the whole sample, and only its beginning is listened to
            if need == "must":
                return "This engine takes a voice sample of %d seconds at most: choose a shorter one." % audio.WORDS_SECONDS
        if need == "must" and not request.get("words"):
            return "Write what is said in the voice sample: this engine needs its words."
        return ""

    def _fit_voice(self, request):
        # type: (Dict[str, Any]) -> str
        """For a request with a voice (InfiniteTalk): the voice checked and the request made as
        long as it, at the talking rate. The error, or "" when all is well."""
        driven = bool(video.FAMILIES[request["family"]].get("sound_driven"))
        if driven and not request.get("voice"):
            return "Wan S2V animates the picture to match a voice: choose a voice."
        if not request.get("voice"):
            return ""
        if not self.host.video_talk(request["family"]):
            if driven:
                return "Wan S2V needs the audio encoder wav2vec2_large_english in the audio_encoders folder."
            return ("No model is installed to make a video speak: put InfiniteTalk (wan2.1_infiniteTalk_single) in the "
                    "model_patches folder and a wav2vec2 audio encoder in audio_encoders.")
        heard, seconds = self._voice_of(request["voice"])
        if heard is None:
            return "The voice is no longer in the library: choose a sound or a video with sound."
        if not request["first"] and not request["after"]:
            return "Choose the picture that speaks."
        if request.get("voice2"):
            if not self.host.video_talk_two(request["family"]):
                return ("There is no model here to make two people speak: put InfiniteTalk multi (wan2.1_infiniteTalk_multi) in the "
                        "model_patches folder and a wav2vec2 audio encoder in audio_encoders.")
            second, more = self._voice_of(request["voice2"])
            if second is None:
                return "The second voice is no longer in the library: choose a sound or a video with sound."
            seconds += more
        video.fit_to_voice(request, seconds)
        return ""

    def _run_video(self, job):
        # type: (Job) -> None
        request = job.request
        # The pictures in order: first, those passed through, last; a stretch from each to the next.
        ids = [request["first"]] + list(request.get("between") or []) + [request["last"]]
        pictures = []
        for one in ids:
            path = self.library.path(one) if one else None
            if one and path is None:
                # Deleted since it was asked for. Another film would come of it, after a long render.
                raise RuntimeError("The picture to start on is not in the library any more." if one == request["first"] else
                                   "The picture to end on is not in the library any more." if one == request["last"] else
                                   "A picture to pass through is not in the library any more.")
            pictures.append(Image.open(path).convert("RGB") if path else None)
        # Carried on from a film: its last frame is the first picture (a time past its end).
        carried = self.library.video_path(request["after"]) if request.get("after") else None
        if request.get("after") and carried is None:
            raise RuntimeError("The video to continue is no longer in the library.")
        if carried:
            pictures[0] = self.host.video_frame(carried, 1e9).convert("RGB")
        size = (request["width"], request["height"])
        pictures[0] = video.cropped(pictures[0], size, request.get("first_crop"))
        pictures[-1] = video.cropped(pictures[-1], size, request.get("last_crop"))
        # Wan Animate: the film whose motion the picture takes, given to the host as a file.
        # Of Wan VACE: the film that is followed, and a picture of what is to be seen.
        motion = self.library.video_path(request["motion_from"]) if request.get("motion_from") else None
        if request.get("motion_from") and motion is None:
            raise RuntimeError("The video to follow is no longer in the library." if request.get("follow") else "The source video for motion is no longer in the library.")
        reference = self.library.path(request["reference"]) if request.get("reference") else None
        if request.get("reference") and reference is None:
            raise RuntimeError("The reference picture is no longer in the library.")
        more = {"reference": Image.open(reference).convert("RGB")} if reference else {}  # type: Dict[str, Any]
        voice = self._voice_of(request["voice"])[0] if request.get("voice") else None
        if request.get("voice") and voice is None:
            raise RuntimeError("The voice is no longer in the library: choose a sound or a video with sound.")
        if voice and request.get("voice2"):
            second = self._voice_of(request["voice2"])[0]
            if second is None:
                raise RuntimeError("The second voice is no longer in the library: choose a sound or a video with sound.")
            voice = [voice, second]
        stretches = len(ids) - 1
        for number in range(job.total):
            if job.stop:
                return
            film_number, part = divmod(number, stretches)
            params = dict((key, value) for key, value in request.items() if key not in ("sheet", "label", "parent", "between"))
            params["seed"] = seeds.after(request["seed"], film_number)
            if stretches > 1:
                params["first"], params["last"] = ids[part], ids[part + 1]
                params["keys"] = {"film": film_number, "part": part, "of": stretches}
                if part:
                    params["after"] = ""  # only the first stretch starts where the film carried on ends
                    params.pop("first_crop", None)
                if part < stretches - 1:
                    params.pop("last_crop", None)
            film = os.path.join(self.library.images, "%s.making.mp4" % uuid.uuid4().hex)
            told = dict(params, prompt=video.words_of(params), loras=lora_names.split_loras(params["prompt"])[1])
            started = time.time()
            try:
                if motion:
                    made = self.host.make_video(told, pictures[part], pictures[part + 1], film, lambda: job.stop, motion=motion, **more)
                elif voice:
                    made = self.host.make_video(told, pictures[part], pictures[part + 1], film, lambda: job.stop, voice=voice)
                else:
                    made = self.host.make_video(told, pictures[part], pictures[part + 1], film, lambda: job.stop, **more)
                if made is None or job.stop:
                    return
                params["took"] = round(time.time() - started, 1)  # what the page says before the next one like it
                params["frames"] = made["frames"]
                if made.get("lora"):
                    params["lora"] = made["lora"]
                if made.get("loras"):
                    params["loras_on"] = made["loras"]
                for key in ("skipped", "files", "unseen", "helper_lora"):
                    if key in made:
                        params[key] = made[key]
                about = {"frames": made["frames"], "fps": params["fps"], "seconds": video.seconds_of(made["frames"], params["fps"]),
                         "sound": made.get("sound")}
                record = self.library.add_video(film, made["cover"], params, request["sheet"], about, video.describe(params),
                                                kind="final" if request.get("parent") else "draft", parent=request.get("parent"))
            finally:
                if os.path.exists(film):
                    os.remove(film)
            job.pictures.append(record["id"])
            job.done += 1

    def answer_videos(self, _body=None):
        """The sheets of films, newest first (Library.sheets with films)."""
        return 200, {"sheets": self.library.sheets(medium="film"), "keep": kept_sheets(self.folder) or 0}

    def answer_video_finish(self, body):
        """A film made again as it was asked, with the full steps of its model, without the fast
        LoRA and with no step skipped: its finished version (kind "final"), kept beside it."""
        record = self.library.get(str((body or {}).get("id") or ""))
        if record is None or not record.get("video") or record.get("kind", "draft") != "draft":
            return 404, {"error": "That video is not in the library."}
        models = self.host.video_models()
        params = record["params"]
        if params.get("model") not in models:
            gone = video.why_gone(str(params.get("model") or ""), self._video_later())
            return 400, {"error": gone or "The video model %s is not here any more." % params.get("model")}
        asked = dict(params, fast=False, count=1, steps=None, sampling=None)
        asked.pop("lora", None)
        if "loras_on" not in params:
            # Made when a LoRA in the prompt of a video did nothing: its finished version has none either.
            asked["prompt"] = video.words_of({"prompt": params.get("prompt")})
        request = video.clean(asked, models[params["model"]], seed=int(params.get("seed") or 0))
        if isinstance(params.get("keys"), dict):
            request["keys"] = params["keys"]  # a stretch of a film through keyframes stays one
        # Another film would come of it without them, after a long render.
        for key in ("first", "last"):
            if request[key] and self.library.path(request[key]) is None:
                return 400, {"error": "The picture to start on is not in the library any more." if key == "first"
                             else "The picture to end on is not in the library any more."}
        if request["after"] and self.library.video_path(request["after"]) is None:
            return 400, {"error": "The video to continue is no longer in the library."}
        wrong = self._video_loras(request) or self._video_lacks(request) or self._fit_motion(request) or self._fit_voice(request)
        if wrong:
            return 400, {"error": wrong}
        request["parent"] = record["id"]
        request["sheet"] = record["sheet"]
        request["label"] = "Finishing a film"
        request.pop("count")
        return 200, {"job": self.queue.submit("video", request, 1)}

    def answer_video_frame(self, body):
        """A frame of a film taken out as a picture of its own, picked and ready for Fix: body is
        {"id", "at"}, the film and the second the frame is shown at."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        path = self.library.video_path(picture_id)
        if path is None:
            return 404, {"error": "That video is not in the library."}
        at = body.get("at")
        at = float(at) if isinstance(at, (int, float)) and not isinstance(at, bool) and at == at else 0.0
        frame = self.host.video_frame(path, max(0.0, at))
        film = self.library.get(picture_id) or {}
        params = dict((key, value) for key, value in (film.get("params") or {}).items()
                      if key in ("prompt", "model", "seed", "width", "height"))
        # Its LoRAs are of the video model: a picture gone over by another cannot have them.
        params["prompt"] = video.words_of({"prompt": params.get("prompt")})
        params["frame_of"] = {"id": film.get("parent") or picture_id, "at": round(at, 3)}
        record = self.library.add(frame, params, uuid.uuid4().hex, video.describe(dict(film.get("params") or {})))
        record = self.library.mark(record["id"], {"picked": True}) or record
        return 200, {"picture": record}

    # ------------------------------------------------------------ the Audio station

    def answer_audio(self, body):
        """Ask for a sheet of sounds: the request of the Audio station (audio.clean), each sound
        with the next seed."""
        body = body or {}
        models = self.host.audio_models()
        name = str(body.get("model") or "")
        if not models:
            return 400, {"error": "There is no audio model here: put one in the diffusion_models or checkpoints folder."}
        if name not in models:
            return 400, {"error": "There is no audio model named %s here." % name}
        request = audio.clean(body, models[name])
        if audio.FAMILIES[models[name]].get("apart") and request["seed"] > audio.MOST_APART:
            return 400, {"error": "This model takes seeds up to %d." % audio.MOST_APART}
        if not request["prompt"].strip():
            return 400, {"error": "Write what the sound should be."}
        if audio.FAMILIES[models[name]].get("speech"):
            if len(str(body.get("prompt"))) > audio.MAX_SPEECH:
                return 400, {"error": "The text is longer than %d characters: divide it." % audio.MAX_SPEECH}
            if not re.search(r"\w", request["prompt"]):
                return 400, {"error": "There is nothing to say in this text."}
            if request.get("sample") and self._voice_of(request["sample"])[0] is None:
                return 400, {"error": "The voice sample is no longer in the library."}
            wrong = self._words_of(request)
            if wrong:
                return 400, {"error": wrong}
        elif len(str(body.get("prompt"))) > audio.MAX_TEXT:
            return 400, {"error": "The description is longer than %d characters: shorten it." % audio.MAX_TEXT}
        elif audio.FAMILIES[models[name]]["lyrics"] and len(str(body.get("lyrics") or "")) > audio.MAX_TEXT:
            return 400, {"error": "The words of the song are longer than %d characters: shorten them." % audio.MAX_TEXT}
        elif audio.unspoken(request):
            return 400, {"error": "This model understands English and Chinese only: describe the sound in one of them."}
        request["sheet"] = uuid.uuid4().hex
        request["label"] = "Sound"
        count = request.pop("count")
        return 200, {"job": self.queue.submit("audio", request, count), "sheet": request["sheet"]}

    def answer_words(self, body):
        """What is said in a sound or a film of the library, body {"id"}: {"text", "language",
        "lines": [{"from", "to", "text"}]}, the lines as subtitles (subtitles.py), in its seconds.
        "upTo": the seconds listened to, of one that is longer."""
        if not self.host.hears_words():
            return 400, {"error": "Nothing here can write down speech: install it in Settings › Optional models › Audio."}
        path, seconds = self._voice_of(str((body or {}).get("id") or ""))
        if path is None:
            return 400, {"error": "This video has no sound, or it is no longer in the library."}
        try:
            heard = self.host.words_in(path)
        except RuntimeError as error:
            return 400, {"error": str(error)}
        found = subtitles.lines(heard["text"], heard["words"])
        if not found:
            return 400, {"error": "Nothing is said in this sound."}
        answer = {"text": " ".join(heard["text"].split()), "language": heard["language"], "lines": found}
        if seconds > speech_apart.HEARS:
            answer["upTo"] = speech_apart.HEARS
        return 200, answer

    def _run_audio(self, job):
        # type: (Job) -> None
        request = job.request
        for number in range(job.total):
            if job.stop:
                return
            params = dict((key, value) for key, value in request.items() if key not in ("sheet", "label", "parent"))
            params["seed"] = seeds.after(request["seed"], number)
            sound = os.path.join(self.library.images, "%s.making.flac" % uuid.uuid4().hex)
            try:
                sample = self._voice_of(params["sample"])[0] if params.get("sample") else None
                if params.get("sample") and sample is None:
                    raise RuntimeError("The voice sample is no longer in the library.")
                made = self.host.make_sound(params, sound, lambda: job.stop, sample=sample)
                if made is None or job.stop:
                    return
                if made.get("unended"):
                    params["unended"] = int(made["unended"])
                record = self.library.add_sound(sound, made["cover"], params, request["sheet"], made, audio.describe(params),
                                                kind="final" if request.get("parent") else "draft", parent=request.get("parent"))
            finally:
                if os.path.exists(sound):
                    os.remove(sound)
            job.pictures.append(record["id"])
            job.done += 1

    # ------------------------------------------------------------ 3D

    def answer_mesh(self, body):
        """Ask for a sheet of meshes from a picture of the library, any version of it: the
        request of mesh.clean, each mesh with the next seed."""
        body = body or {}
        models = self.host.mesh_models()
        name = str(body.get("model") or "")
        if not models:
            return 400, {"error": "There is no 3D model here: put one in the checkpoints or diffusion_models folder."}
        if name not in models:
            return 400, {"error": "There is no 3D model named %s here." % name}
        request = mesh.clean(body, models[name], refines=self.host.mesh_refines())
        if not request["image"] or self.library.path(request["image"]) is None:
            return 400, {"error": "The picture to make a 3D model of is not in the library any more."}
        if any(request.get(side) and self.library.path(request[side]) is None for side in mesh.VIEWS):
            return 400, {"error": "A picture of another side of the object is not in the library any more: choose it again."}
        request["sheet"] = uuid.uuid4().hex
        request["label"] = "3D model"
        count = request.pop("count")
        return 200, {"job": self.queue.submit("mesh", request, count), "sheet": request["sheet"]}

    def _run_mesh(self, job):
        # type: (Job) -> None
        request = job.request
        image = self.library.open(request["image"])
        if image is None:
            raise RuntimeError("The picture to make a 3D model of is not in the library any more.")
        def ready(picture):
            cut = self._figure(picture)[0] if request.get("cut") else None
            return cut, mesh.prepare(picture, cut, family=request["family"])

        mask, seen = ready(image)
        views = {}
        for side in mesh.VIEWS:
            if request.get(side):
                other = self.library.open(request[side])
                if other is None:
                    raise RuntimeError("A picture of another side of the object is not in the library any more: choose it again.")
                views[side] = ready(other)[1]
        for number in range(job.total):
            if job.stop:
                return
            params = dict((key, value) for key, value in request.items() if key not in ("sheet", "label"))
            params["seed"] = seeds.after(request["seed"], number)
            made = os.path.join(self.library.images, "%s.making.glb" % uuid.uuid4().hex)
            try:
                shape = self.host.make_mesh(params, seen, made, lambda: job.stop, figure=(image, mask), views=views)
                if shape is None or job.stop:
                    return
                if shape.get("angle"):
                    params["angle"] = shape["angle"]
                record = self.library.add_mesh(made, shape["cover"], params, request["sheet"], shape, mesh.describe(params))
            finally:
                if os.path.exists(made):
                    os.remove(made)
            job.pictures.append(record["id"])
            job.done += 1

    def answer_meshes(self, _body=None):
        """The sheets of meshes, newest first (Library.sheets of the medium "mesh")."""
        return 200, {"sheets": self.library.sheets(medium="mesh"), "keep": kept_sheets(self.folder) or 0}

    def mesh_file(self, picture_id):
        """(file, type, caching) of a mesh of the library, for the viewer; None when there is none."""
        path = self.library.mesh_path(str(picture_id or ""))
        return (path, "model/gltf-binary", "no-cache") if path else None

    def answer_sounds(self, _body=None):
        """The sheets of sounds, newest first (Library.sheets of the medium "sound")."""
        return 200, {"sheets": self.library.sheets(medium="sound"), "keep": kept_sheets(self.folder) or 0}

    def sound_file(self, picture_id):
        """(file, type, caching) of a sound of the library, for its player; None when there is none."""
        path = self.library.sound_path(str(picture_id or ""))
        return (path, "audio/flac", "no-cache") if path else None

    def answer_video_sound(self, body):
        """A film with a sound of the Audio station in place of its own: body is {"id", "sound"}.
        Kept as a new film on the same sheet, its pictures the same."""
        body = body or {}
        film_id, sound_id = str(body.get("id") or ""), str(body.get("sound") or "")
        film, sound = self.library.video_path(film_id), self.library.sound_path(sound_id)
        if film is None:
            return 404, {"error": "That video is not in the library."}
        if sound is None:
            return 404, {"error": "That sound is not in the library."}
        record = self.library.get(film_id) or {}
        params = dict(record.get("params") or {}, sound_of=sound_id)
        made = os.path.join(self.library.images, "%s.making.mp4" % uuid.uuid4().hex)
        try:
            video.with_sound(film, sound, made)
            cover = Image.open(self.library.path(film_id)).convert("RGB")
            about = dict(record.get("video") or {}, sound=True)
            added = self.library.add_video(made, cover, params, record.get("sheet") or uuid.uuid4().hex, about, video.describe(params))
        finally:
            if os.path.exists(made):
                os.remove(made)
        return 200, {"film": added}

    def answer_video_upscale(self, body):
        """A film enlarged by a video upscaler (SeedVR2, or RelayVSR at the one scale its
        file knows), steady from frame to frame: body is {"id", "scale", "model"}. Kept as a new film on the same sheet, with its sound."""
        body = body or {}
        film_id = str(body.get("id") or "")
        record = self.library.get(film_id)
        if record is None or self.library.video_path(film_id) is None:
            return 404, {"error": "That video is not in the library."}
        models = self.host.video_upscalers()
        if not models:
            return 400, {"error": "There is no model to enlarge films with here: put SeedVR2 or RelayVSR in the diffusion models folder, with its VAE."}
        name = str(body.get("model") or "")
        if name not in models:
            name = video.in_order(models)[0]
        about = record.get("video") or {}
        size, factor = (int(record.get("width") or 0), int(record.get("height") or 0)), models[name]
        width, height, scale = video.enlarged_by_own(*size, factor) if factor else video.enlarged_size(*size, body.get("scale"))
        params = record.get("params") or {}
        request = {"film": film_id, "model": name, "factor": factor, "scale": scale, "width": width, "height": height,
                   "fps": about.get("fps") or params.get("fps") or 24, "seed": int(params.get("seed") or 0),
                   "sheet": record.get("sheet") or uuid.uuid4().hex, "label": "Enlarging a film"}
        return 200, {"job": self.queue.submit("video_upscale", request, 1), "sheet": request["sheet"]}

    def _run_video_upscale(self, job):
        # type: (Job) -> None
        request = job.request
        source = self.library.video_path(request["film"])
        record = self.library.get(request["film"])
        if source is None or record is None:
            raise RuntimeError("That video is not in the library.")
        made = os.path.join(self.library.images, "%s.making.mp4" % uuid.uuid4().hex)
        try:
            done = self.host.upscale_video(request, source, made, lambda: job.stop)
            if done is None or job.stop:
                return
            # The params stay those the film was made with (Finish makes it again at that size);
            # the enlarged size is the record's own.
            params = dict(record.get("params") or {},
                          enlarged={"from": request["film"], "scale": request["scale"], "model": request["model"]})
            about = dict(record.get("video") or {}, frames=done["frames"], sound=bool(done.get("sound")))
            about["seconds"] = video.seconds_of(done["frames"], about.get("fps") or request["fps"])
            added = self.library.add_video(made, done["cover"], params, request["sheet"], about, video.describe(params))
        finally:
            if os.path.exists(made):
                os.remove(made)
        job.pictures.append(added["id"])
        job.done += 1

    def answer_video_smooth(self, body):
        """Frames put between a film's frames (RIFE, FILM): body is {"id", "times", "slow",
        "model"}. As long as it was and smoother, or `slow`: as many times slower. Kept as a new
        film on the same sheet."""
        body = body or {}
        film_id = str(body.get("id") or "")
        record = self.library.get(film_id)
        if record is None or self.library.video_path(film_id) is None:
            return 404, {"error": "That video is not in the library."}
        models = self.host.video_smoothers()
        if not models:
            return 400, {"error": "No frame interpolation model is installed: put RIFE or FILM in the frame interpolation folder."}
        name = str(body.get("model") or "")
        if name not in models:
            name = sorted(models, key=str.lower)[0]
        about = record.get("video") or {}
        params = record.get("params") or {}
        times = video.smoothed_times(body.get("times"), int(about.get("frames") or params.get("frames") or 1))
        if not times:
            return 400, {"error": "That video is too long for frame interpolation: %d frames at most." % video.MOST_SMOOTHED}
        request = {"film": film_id, "model": name, "times": times, "slow": body.get("slow") is True,
                   "fps": about.get("fps") or params.get("fps") or 24,
                   "sheet": record.get("sheet") or uuid.uuid4().hex, "label": "Putting frames between frames"}
        return 200, {"job": self.queue.submit("video_smooth", request, 1), "sheet": request["sheet"]}

    def _run_video_smooth(self, job):
        # type: (Job) -> None
        request = job.request
        source = self.library.video_path(request["film"])
        record = self.library.get(request["film"])
        if source is None or record is None:
            raise RuntimeError("That video is not in the library.")
        made = os.path.join(self.library.images, "%s.making.mp4" % uuid.uuid4().hex)
        try:
            done = self.host.smooth_video(request, source, made, lambda: job.stop)
            if done is None or job.stop:
                return
            params = dict(record.get("params") or {},
                          smoothed={"from": request["film"], "times": request["times"], "slow": request["slow"], "model": request["model"]})
            fps = done.get("fps") or request["fps"]
            about = dict(record.get("video") or {}, frames=done["frames"], fps=fps, sound=bool(done.get("sound")))
            about["seconds"] = video.seconds_of(done["frames"], fps)
            added = self.library.add_video(made, done["cover"], params, request["sheet"], about, video.describe(params))
        finally:
            if os.path.exists(made):
                os.remove(made)
        job.pictures.append(added["id"])
        job.done += 1

    # ------------------------------------------------------------ Fix's Face (nyxdiffusion.portrait)

    def answer_about(self, _query=None):
        """What the engine runs on, for Settings, Diagnostics (Host.about); nothing of the user's."""
        return 200, dict(self.host.about(), python="%d.%d.%d" % sys.version_info[:3])

    def answer_portrait_state(self, _query=None):
        """Whether a face can be moved here: {"missing": what is still needed, in words, or ""}."""
        return 200, {"missing": self.host.portrait_missing()}

    def answer_portrait(self, body):
        """The face of a picture moved as the face of a film moves: body is {"id", "source",
        "film", "strength", "sound"} (portrait.clean). Kept as a film on a sheet of its own; the
        Video station shows it."""
        request = portrait.clean(body)
        if self.library.get(request["source"]) is None or not self.library.path(request["source"]):
            return 404, {"error": "That picture is not in the library."}
        if self.library.get(request["film"]) is None or self.library.video_path(request["film"]) is None:
            return 404, {"error": "Choose a face video."}
        missing = self.host.portrait_missing()
        if missing:
            return 400, {"error": missing}
        request.update(sheet=uuid.uuid4().hex, label="Moving the face")
        return 200, {"job": self.queue.submit("portrait", request, 1), "sheet": request["sheet"]}

    def _run_portrait(self, job):
        # type: (Job) -> None
        request = job.request
        picture = self.library.path(request["source"])
        film = self.library.video_path(request["film"])
        if not picture or film is None:
            raise RuntimeError("That picture or video is not in the library.")
        made = os.path.join(self.library.images, "%s.making.mp4" % uuid.uuid4().hex)
        try:
            done = self.host.portrait_video(request, picture, film, made, lambda: job.stop)
            if done is None or job.stop:
                return
            params = {"prompt": "", "width": done["cover"].width, "height": done["cover"].height,
                      "portrait": {"picture": request["id"], "source": request["source"], "film": request["film"],
                                   "strength": request["strength"]}}
            about = {"frames": done["frames"], "fps": done["fps"], "sound": bool(done.get("sound")),
                     "seconds": video.seconds_of(done["frames"], done["fps"])}
            added = self.library.add_video(made, done["cover"], params, request["sheet"], about)
        finally:
            if os.path.exists(made):
                os.remove(made)
        job.pictures.append(added["id"])
        job.done += 1

    def video_file(self, picture_id):
        """(file, type, caching) of a film of the library, for its player; None when there is none.
        Both servers answer a Range header from a file, so the player can seek."""
        path = self.library.video_path(str(picture_id or ""))
        return (path, "video/mp4", "no-cache") if path else None

    def answer_cancel(self, body):
        job = self.queue.cancel(str((body or {}).get("job") or ""))
        if job is None:
            return 404, {"error": "There is no such job."}
        return 200, {"job": job}

    def answer_library(self, _body=None):
        sheets, pinned = self.library.sheets(), pinned_sheet(self.folder)
        return 200, {"sheets": sheets, "tray": self.library.tray(), "keep": kept_sheets(self.folder) or 0,
                     "pinned": pinned if any(sheet["id"] == pinned for sheet in sheets) else ""}

    def answer_mark(self, body):
        """Pick or reject a picture. The answer brings the sheets again: picking changes how many
        drafts of a sheet the pruning would throw away. A picture the pruning has just thrown away
        is not an error: the answer says "cleared", and the page says so calmly."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        record = self.library.mark(picture_id, body)
        if record is None:
            if self.library.cleared(picture_id):
                return 200, {"cleared": True, "sheets": self.library.sheets(), "tray": self.library.tray()}
            return 404, {"error": "That picture is not in the library."}
        return 200, {"picture": record, "sheets": self.library.sheets(), "tray": self.library.tray()}

    def answer_keep(self, body, take):
        """Keep what a tool made of a picture: body["session"] is the tool's own name for its
        work, body["id"] the picked picture it was opened for. take(session) gives the tool's
        result as an image, or None. The result stands in the tray for that picture, like a
        finished one, and the picture goes on to the next station: to Letter after a tool of
        Fix, and past the last built station after Letter."""
        body = body or {}
        record = self.library.get(str(body.get("id") or ""))
        if record is None or record.get("kind", "draft") != "draft":
            return 404, {"error": "That picture is not in the library."}
        image = take(str(body.get("session") or ""))
        if image is None:
            return 404, {"error": "The tool no longer has that picture. Open it again."}
        info = image.info if isinstance(getattr(image, "info", None), dict) else {}
        text = info.get("parameters") if isinstance(info.get("parameters"), str) else ""
        tool = str(body.get("tool") or "tool")[:40]
        # What the tool was opened on, as the page says; the library checks it (Library.add).
        made = dict(carried(record["params"]), fixed=tool)
        made.pop("repair", None)
        other = self._asked_checkpoint(body)[0]
        if other and other != self._checkpoint_of(record["params"]).name:
            made["repair"] = {"model": other}  # what it was drawn with; the picture's own settings stay as they were
        source = str(body.get("from") or "")
        if image.mode == "RGB":  # Letter keeps the alpha itself; the other tools work on the colours alone
            own = source if source in [one["id"] for one in (self.library.versions(record["id"]) or ("", []))[1]] else record["id"]
            alpha, given = self.library.alpha(own), self.library.open(own)
            if alpha is not None and given is not None and given.size == image.size:
                # A longer finger or a bubble may stand where the picture was clear: it is seen too.
                info = image.info
                image = image.copy()
                image.putalpha(brought.with_drawn(image, given, alpha))
                image.info.update(info)
            else:
                image = self._as_clear(image, own)
        final = self.library.add(image, made, record["sheet"], text,
                                 parent=record["id"], kind="final", made_from=source)
        self.library.mark(record["id"], {"station": "done" if tool == LETTERED else "letter"})
        return 200, {"picture": final, "tray": self.library.tray()}

    def page_pictures(self):
        # type: () -> List[Dict[str, Any]]
        """The picked pictures for the panels of a comic page, newest first, in the shape of the
        Letter tool's list of recent outputs: each in its newest version with no lettering, with
        its id in the tray. A comic page kept from Letter is not put into a page."""
        found = []
        for record in self.library.tray():
            params = record["params"]
            if params.get("page"):
                continue
            path = self.library.path(record["clean"])
            if os.path.isfile(path):
                found.append({"id": record["id"], "path": os.path.normpath(path),
                              "name": params.get("imported") or "seed %s" % params.get("seed", ""),
                              "folder": "Tray", "mtime": int(os.path.getmtime(path))})
        return sorted(found, key=lambda entry: -entry["mtime"])[:60]

    def answer_keep_page(self, body, take):
        """Keep a lettered comic page: body["session"] is the Letter tool's page. A page is a new
        picture made of others, not a version of one: it is taken in as a sheet of one, picked,
        and stands in the tray as done.

        body["page"]: where the page is saved, {"project", "number"}, kept in params["page"] so
        the tray can open it again as a page; the project named as the tool's export names its
        folder. With none, the page is kept as a picture only."""
        body = body or {}
        saved = None
        if isinstance(body.get("page"), dict):
            from .tools.lettering.web import _slug
            number = body["page"].get("number")
            if isinstance(number, bool) or not isinstance(number, int) or not 1 <= number <= 999:
                return 400, {"error": "The page number is 1 to 999."}
            project = body["page"].get("project")
            saved = {"project": _slug(project if isinstance(project, str) else "", "comic"), "number": number}
        image = take(str(body.get("session") or ""))
        if image is None:
            return 404, {"error": "The tool no longer has that page. Open it again."}
        name = str(body.get("name") or "comic page")[:200]
        params = {"width": image.width, "height": image.height, "prompt": "", "imported": name, "fixed": LETTERED}
        if saved:
            params["page"] = saved
        record = self.library.add(image.convert("RGB"), params, uuid.uuid4().hex)
        self.library.mark(record["id"], {"picked": True, "station": "done"})
        return 200, {"picture": self.library.get(record["id"]), "tray": self.library.tray()}

    def answer_repaint(self, body):
        """Repaint a spot of a picked picture by a description: body["id"] the picked picture,
        body["strokes"] the brush strokes over the spot, in the pixels of its newest version,
        body["prompt"] what should be there. Makes body["count"] variants; none of them
        stands in the tray until one is chosen (answer_promote).

        body["colours"]: colour hints, strokes with a "colour" "#rrggbb", painted on the picture
        before the pass and repainted with the spot; the strength says how much of them stays.

        body["take"]: the thing in the spot is taken away: the spot filled from around it (LaMa
        when on disk, else OpenCV), then gone over lightly with body["prompt"] (what is behind it,
        may be empty) at a strength of 0 to 0.8; at 0 the fill alone, one picture. No colours.

        body["model"]: another checkpoint than the picture's own for this repair alone, with the
        settings it is made for (_lent); the version keeps its name in repaint["model"]."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        source = self.library.latest(picture_id)
        record = self.library.get(source) if source else None
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        take = body.get("take") is True
        prompt = body.get("prompt") if isinstance(body.get("prompt"), str) else ""
        # A face put on from a reference card: the face found on it, followed inside the spot.
        face = body.get("face") if isinstance(body.get("face"), str) and body.get("face") else None
        if face is not None and (take or not self.host.faces()):
            return 400, {"error": "A face cannot be put on here." if not take else "Remove an object or swap a face, one at a time."}
        if face is not None and self.references.path(face) is None:
            return 404, {"error": "That reference picture is gone."}
        if face is not None and not prompt.strip():
            prompt = face_words(str(record["params"].get("prompt") or ""))
        if not prompt.strip() and not take:
            return 400, {"error": "Write what should be there."}
        strokes = clean_strokes(body.get("strokes"), record["width"], record["height"])
        colours = [] if take else canvas.clean_colours(body.get("colours"), record["width"], record["height"])
        # A mask made by a click or by the detectors (POST /fix/mask), sent back as it was given.
        drawn = segment.from_data_url(body.get("mask"), (record["width"], record["height"]))
        if not strokes and not colours and drawn is None:
            return 400, {"error": "Paint over the thing to take away first." if take else "Paint over the spot first."}

        def number(key, default, low, high, whole=False):
            value = body.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                value = default
            value = max(low, min(high, value))
            return int(round(value)) if whole else round(float(value), 3)

        seed = number("seed", -1, -1, seeds.MOST, whole=True)
        request = {"picture": picture_id, "source": source, "strokes": strokes, "colours": colours, "prompt": prompt[:MAX_TEXT],
                   "strength": (number("strength", TAKE["strength"], *TAKE_LIMITS["strength"]) if take
                                else number("strength", REPAINT["strength"], *REPAINT_LIMITS["strength"])),
                   "seed": seed if seed >= 0 else random.randrange(0, 2 ** 31),
                   # Soft edges: the repaint fades into the picture over a wide edge (the host's
                   # soft inpainting, ComfyUI's Differential Diffusion). Off unless asked for.
                   "soft": body.get("soft") is True,
                   "blur": number("blur", SOFT_EDGE, 4, MOST_EDGE, whole=True),
                   # The spot drawn to fit what is around it (Host.fit_way): an inpainting
                   # ControlNet followed too, or the two matched at each step. Off unless asked for.
                   "inpaint": body.get("inpaint") is True}
        if body.get("hand") is True and not take and face is None:
            request["hand"] = True  # more of the picture shown around it (anatomy.passes.hand_room)
        # Turbo (nyxdiffusion.turbo): the engine of the picture's sheet, used when built, built after when not.
        self.host.want_turbo(body.get("turbo") is True)
        if body.get("turbo") is True and self.host.can_turbo():
            request["turbo"] = True
        other, why = self._asked_checkpoint(body)
        if why:
            return 400, {"error": why}
        if other and other != self._checkpoint_of(record["params"]).name:
            request["model"] = other
            record = self._lent(record, other)
        if request["inpaint"] and self._fit_way(record)[0] not in ("control", "turns"):
            return 400, {"error": self._fit_way(record)[1]}
        request["former"] = self._former("repaint", picture_id, request)
        count = number("count", REPAINT["count"], *REPAINT_LIMITS["count"], whole=True)
        if drawn is not None:
            request["mask"] = body["mask"]
        if face is not None:
            request["face"] = face
            box = segment.clean_box(body.get("face_box"))
            if box:
                request["face_box"] = box
        if body.get("loras") is True and not take:
            request["loras"] = True  # the LoRAs the picture was made with go on in the spot
        if take:
            request["take"] = True
            if not request["strength"]:
                count = 1  # the fill alone is the same each time
        return 200, {"job": self.queue.submit("repaint", request, count)}

    def _with_its_loras(self, words, record, job):
        # type: (str, Dict[str, Any], Optional[Job]) -> Tuple[str, List[str]]
        """The words of a spot or of a larger frame with the LoRAs the picture was made with, and their names; the
        job says which are not here any more."""
        here = [os.path.splitext(os.path.basename(name.replace("\\", "/")))[0] for name in self.host.loras()] + list(self.host.loras()) + list(self.host.lora_aliases())
        here += [match.group(1).strip() for match in lora_blocks.TAG.finditer(str(record["params"].get("prompt") or "")) if self._here_lora(match.group(1))]
        words, used, gone = lora_blocks.carried_on(words, str(record["params"].get("prompt") or ""), here)
        if gone and job is not None:
            job.notes["loras_gone"] = gone
        return words, used

    def _run_repaint(self, job):
        # type: (Job) -> None
        request = job.request
        if not self._carry_on(request["source"], lambda: job.stop):
            return
        record = self.library.get(request["source"])
        image = self.library.open(request["source"])
        if record is None or image is None:
            raise RuntimeError("The picture is gone from the library.")
        own, other = record, str(request.get("model") or "")
        if other:
            if other not in self.host.models():
                raise RuntimeError("The checkpoint %s is not here: choose another for this repair." % recipes.model_file(other))
            record = self._lent(record, other)
        else:
            own = record = self._with_checkpoint(job, record)
        colours = request.get("colours") or []
        prepared = canvas.prepared_repaint(request.get("prepared"), image)
        if prepared is not None:
            # Made by the app's server when the job was asked for (fix_prep.rs).
            mask, image = prepared
        else:
            mask = canvas.spot_with_colours(image.size, request["strokes"], colours)
            drawn = segment.from_data_url(request.get("mask"), image.size)
            if drawn is not None:
                mask = ImageChops.lighter(mask, drawn)
            if colours:
                image = canvas.paint_colours(image, colours)
        took = ""
        if request.get("take"):
            image, took = fill.fill(image, mask, self._lama())
            if not request["strength"]:
                if job.stop:
                    return
                done = {"take": took, "strength": 0}
                self._keep_variant(job, self._as_clear(image, request["source"]), dict(carried(own["params"]), repaint=done), record["sheet"], "")
                return
        # A spot inside a region of a picture made with regions starts from that region's words
        # and its negative, as detailing does: what is drawn there is that character's. A thing
        # taken away is not that character's: the spot is gone over with the words given alone.
        given = None if took else record["params"].get("regions")
        region = regions.owner_of(mask, given) if given else -1
        prompt, negative = request["prompt"], str(record["params"].get("negative") or "")
        if region >= 0:
            prompt, negative = regions.words_for(given, region, request["prompt"], negative)
        said, loras = prompt, []  # type: str, List[str]
        if request.get("loras") and not took:
            kinds = [self._made_for(one["params"].get("model")) for one in (own, record)]
            if other and all(kinds) and kinds[0] != kinds[1]:
                left = lora_blocks.carried_on("", str(own["params"].get("prompt") or ""), ())[2]
                if left:
                    job.notes["loras_other"] = left  # they do not go on a model of another kind
            else:
                prompt, loras = self._with_its_loras(prompt, record, job)
        # The checkpoint of this repair alone does not become the one in use.
        beside = self.host.aside if other else contextlib.nullcontext
        looks = None
        if request.get("face"):
            donor = self.references.open(request["face"])
            if donor is None:
                raise RuntimeError("The reference picture of the face is gone.")
            looks = [{"image": segment.one_face(donor, self.references.name_of(request["face"]), request.get("face_box"),
                                                self._face_detectors(), detail.find), "weight": 1.0}]
        for index in range(job.total):
            if job.stop:
                return
            how = {"prompt": prompt, "negative": negative, "strength": request["strength"], "seed": seeds.after(request["seed"], index)}
            if region >= 0:
                how["region"] = region
            if request.get("soft"):
                how.update(soft=True, blur=request.get("blur") or SOFT_EDGE)
            if took:
                how["padding"] = fill.context_padding(mask)
            if request.get("hand"):
                from .tools.anatomy import passes

                how["padding"] = passes.hand_room(image.size)
            if request.get("inpaint"):
                how = self._fitted(how, record)
            sheet = dict(record["params"], turbo=True) if request.get("turbo") else record["params"]
            with beside():
                out, infotext = self.host.repaint(image, mask, sheet, dict(how, looks=looks) if looks else how)
            if job.stop:
                return  # given up half-way: not kept
            done = dict(how, colours=len(colours)) if colours else dict(how, take=took) if took else how
            if looks:
                done = dict(done, face=request["face"])
            if loras:
                done = dict(done, prompt=said, loras=loras)  # the words as they were given, and what they were drawn with
            if other:  # what it was drawn with; the picture's own settings stay as they were
                done = dict(done, model=other, **dict((key, record["params"][key]) for key in ("steps", "cfg", "sampler", "scheduler") if key in record["params"]))
            self._keep_variant(job, self._as_clear(out, request["source"]), dict(carried(own["params"]), repaint=done), record["sheet"], infotext)

    def answer_redraw(self, body):
        """Redraw a whole picked picture with new words: body["id"], body["prompt"] (and
        "negative", else the picture's own), body["strength"] how much of it may change,
        body["count"] variants from body["seed"] on. It is the host's finish at the picture's
        own size with those words (image to image); the variants stand as Repaint's do until one
        is chosen (answer_promote). With body["size"] "model" a picture larger than its model draws is
        worked on at about the model's size, and the result brought back to the picture's."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        source = self.library.latest(picture_id)
        record = self.library.get(source) if source else None
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        prompt = body.get("prompt") if isinstance(body.get("prompt"), str) else ""
        if not prompt.strip():
            return 400, {"error": "Write what the picture should show."}

        def number(key, default, low, high, whole=False):
            value = body.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                value = default
            value = max(low, min(high, value))
            return int(round(value)) if whole else round(float(value), 3)

        seed = number("seed", -1, -1, seeds.MOST, whole=True)
        negative = body.get("negative") if isinstance(body.get("negative"), str) else str(record["params"].get("negative") or "")
        request = {"picture": picture_id, "source": source, "prompt": prompt[:MAX_TEXT], "negative": negative[:MAX_TEXT],
                   "strength": number("strength", REDRAW["strength"], *REDRAW_LIMITS["strength"]),
                   "seed": seed if seed >= 0 else random.randrange(0, 2 ** 31)}
        if body.get("size") == "model":
            request["size"] = "model"
        why = lora_steps_problem({"prompt": request["prompt"], "negative": request["negative"], "steps": record["params"].get("steps")})
        if why:
            return 400, {"error": why}
        request["former"] = self._former("redraw", picture_id, request)
        count = number("count", REDRAW["count"], *REDRAW_LIMITS["count"], whole=True)
        return 200, {"job": self.queue.submit("redraw", request, count)}

    def _run_redraw(self, job):
        # type: (Job) -> None
        request = job.request
        if not self._carry_on(request["source"], lambda: job.stop):
            return
        record = self.library.get(request["source"])
        image = self.library.open(request["source"])
        if record is None or image is None:
            raise RuntimeError("The picture is gone from the library.")
        record = self._with_checkpoint(job, record)
        # The picture's settings with the new words. Its regions are left out: their words are
        # of the old picture. What else it was made with (sampling options, a mix) goes on.
        given = dict((key, value) for key, value in carried(record["params"]).items() if key not in ("regions", "refs", "controls"))
        if (request["prompt"], request["negative"]) != (str(given.get("prompt") or ""), str(given.get("negative") or "")):
            # The words as they were written and the styles beside them are the old picture's: its file
            # and the form would tell them in place of the new ones.
            for key in ("own", "cards", "drawn"):
                given.pop(key, None)
        how = {"scale": 1.0, "denoise": request["strength"], "upscaler": "Lanczos", "detail": False, "pose": False, "tiles": False}
        if request.get("size") == "model":
            usual = dict(DEFAULTS, **self.usual_values(str(given.get("model") or "")))
            how["scale"] = min(1.0, (float(usual["width"] * usual["height"]) / (image.width * image.height)) ** 0.5)
        for index in range(job.total):
            if job.stop:
                return
            params = dict(given, prompt=request["prompt"], negative=request["negative"], seed=seeds.after(request["seed"], index))
            params.pop("variation", None)
            params.pop("subseed", None)
            params.pop("starts", None)
            out, infotext = self.host.finish(image, params, how)
            if job.stop:
                return  # given up half-way: not kept
            done = {"prompt": request["prompt"], "strength": request["strength"], "seed": params["seed"]}
            if how["scale"] < 1.0:
                done["size"] = list(out.size)  # what it was drawn at
            if out.size != image.size:
                out = out.resize(image.size, Image.LANCZOS)
            self._keep_variant(job, self._as_clear(out, request["source"]), dict(params, redraw=done), record["sheet"], infotext)

    def answer_instruct(self, body):
        """Change a picked picture as words say, with an edit model: body["id"], body["words"]
        ("make it night"), body["model"] (one of host.edit_models(); the first when not given),
        body["count"] variants from body["seed"] on, body["references"] up to EDIT_REFERENCES other
        pictures of the library the model reads beside it (picture 2 and 3 of the words);
        body["each"] words of their own for each variant, as many variants as there are (the
        views of a character sheet, whose words the app's server gives); body["outfit"] instead of
        words and references: {"clothes": a picture, "pose": a picture, or "pose_ref": a reference
        card}, the person put into those clothes and that pose (nyxdiffusion.outfit), the words
        then what else is wanted. The
        whole picture is drawn anew by the model with the picture as its reference; the variants
        stand as Repaint's do until one is chosen (answer_promote)."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        source = self.library.latest(picture_id)
        if source is None or self.library.get(source) is None:
            return 404, {"error": "That picture is not in the library."}
        words = body.get("words") if isinstance(body.get("words"), str) else ""
        each = body.get("each") if isinstance(body.get("each"), list) else []
        each = [one.strip()[:MAX_TEXT] for one in each if isinstance(one, str) and one.strip()]
        if len(each) > INSTRUCT_LIMITS["count"][1]:
            return 400, {"error": "Change makes at most %d variants at once." % INSTRUCT_LIMITS["count"][1]}
        if each:
            words = each[0]
        dressed = self._outfit_of(body.get("outfit"))
        if isinstance(dressed, tuple):
            return dressed
        if not words.strip() and not dressed:
            return 400, {"error": "Write what to change."}
        models = self.host.edit_models()
        known = models + [one for one in self.host.relight_models() if one not in models]
        if not known:
            return 400, {"error": "No edit model is on disk: put FLUX.2 Klein, FLUX.3 Klein, Ideogram 4.6, Qwen-Image-Edit or FLUX.1 Kontext into the folder of diffusion models."}
        model = body.get("model") if isinstance(body.get("model"), str) and body.get("model") else known[0]
        if model not in known:
            return 400, {"error": "That edit model is not on disk: pick another."}

        def whole(key, default, low, high):
            value = body.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                value = default
            return int(round(max(low, min(high, value))))

        seed = whole("seed", -1, -1, seeds.MOST)
        given = body.get("references") if isinstance(body.get("references"), list) else []
        references = []
        for one in given:
            if isinstance(one, str) and one and one not in references:
                references.append(one)
        if len(references) > EDIT_REFERENCES:
            return 400, {"error": "Change accepts up to %d extra pictures." % EDIT_REFERENCES}
        found = [self.library.latest(one) for one in references]
        if any(one is None or self.library.get(one) is None for one in found):
            return 404, {"error": "One of the other pictures is not in the library any more."}
        if source in found:
            return 400, {"error": "A picture cannot also be one of its own references."}
        if dressed and model not in models:
            return 400, {"error": "Only an edit model changes clothes and pose: IC-Light lights the picture alone. Pick an edit model."}
        if dressed and source in dressed.values():
            return 400, {"error": "A picture cannot also be one of its own references."}
        if dressed:
            each, found = [], []
        lit_by = model in self.host.relight_backgrounds() and model not in models
        if lit_by and len(found) != 1:
            return 400, {"error": "This IC-Light lights the picture by a background: pick one other picture as the background."}
        if found and model not in models and not lit_by:
            return 400, {"error": "Only an edit model reads other pictures: IC-Light lights the picture alone. Remove them or pick an edit model."}
        request = {"picture": picture_id, "source": source, "words": words.strip()[:MAX_TEXT], "model": model,
                   "seed": seed if seed >= 0 else random.randrange(0, 2 ** 31), "relight": model not in models,
                   "references": found}
        if each:
            request["each"] = each
        if dressed:
            request["outfit"] = dressed
        if body.get("tool") in ("colour", "light"):
            request["tool"] = body["tool"]
        request["former"] = self._former("instruct", picture_id, request)
        count = len(each) if each else whole("count", INSTRUCT["count"], *INSTRUCT_LIMITS["count"])
        return 200, {"job": self.queue.submit("instruct", request, count)}

    def _outfit_of(self, asked):
        """answer_instruct's "outfit" checked: {} when there is none, or the answer that refuses it."""
        if not isinstance(asked, dict):
            return {}
        made = {}
        for key in ("clothes", "pose"):
            one = asked.get(key)
            if isinstance(one, str) and one:
                found = self.library.latest(one)
                if found is None or self.library.get(found) is None:
                    return 404, {"error": "One of the other pictures is not in the library any more."}
                made[key] = found
        card = asked.get("pose_ref")
        if isinstance(card, str) and card and "pose" not in made:
            if self.references.open(card) is None:
                return 404, {"error": "That reference image is not here any more."}
            made["pose_ref"] = card
        return made or (400, {"error": "Choose a picture for the clothes, for the pose or for both."})

    def _skeleton_for(self, dressed, size, model):
        """The skeleton an edit model is shown for a pose: that of a card set by hand or of a ready
        pose, or the one read from the picture, whole in a frame of `size`."""
        from PIL import ImageOps

        width, height = size
        pose = self.references.pose_of(dressed["pose_ref"]) if dressed.get("pose_ref") else None
        if pose is not None:
            figures = pose_edit.fit(pose["figures"], (pose["width"], pose["height"]), size)
        else:
            image = self.references.open(dressed["pose_ref"]) if dressed.get("pose_ref") else self.library.open(dressed["pose"])
            if image is None:
                raise RuntimeError("One of the other pictures is gone from the library.")
            resolution = pose_regions.resolution_of(width, height)
            fitted = ImageOps.pad(image.convert("RGB"), size, Image.LANCZOS, color=(127, 127, 127))
            figures = pose_edit.read(self.host.pose_points(fitted, resolution), width, height, resolution)
        figure = outfit.largest(figures)
        if figure is None:
            raise RuntimeError("No person was found in the picture the pose is taken from. Take another picture, or a ready pose.")
        if self.host.plain_pose(model):
            return outfit.stick_figure(figure, width, height)
        return pose_edit.draw([figure], width, height, pose_edit.STICK)

    def _without_head(self, image):
        """A picture of clothes from the chin of its wearer down (outfit.below_the_head); as it is
        where nobody wears them or this host reads no pose."""
        width, height = image.size
        resolution = pose_regions.resolution_of(width, height)
        try:
            figure = outfit.largest(pose_edit.read(self.host.pose_points(image, resolution), width, height, resolution))
        except RuntimeError:
            return image
        top = outfit.below_the_head(figure) if figure is not None else 0.0
        return image.crop((0, int(round(top * height)), width, height)) if top else image

    def _run_instruct(self, job):
        # type: (Job) -> None
        request = job.request
        if not self._carry_on(request["source"], lambda: job.stop):
            return
        record = self.library.get(request["source"])
        image = self.library.open(request["source"])
        if record is None or image is None:
            raise RuntimeError("The picture is gone from the library.")
        before, asked = image, {}
        if request.get("relight"):
            # IC-Light reads the picture as it was before Light lit it (the version the light was
            # made from, when Light made it), with the picture's own words and checkpoint.
            made = (record["params"].get("relight") or {}) if isinstance(record["params"].get("relight"), dict) else {}
            earlier = self.library.open(made["from"]) if isinstance(made.get("from"), str) and made.get("from") else None
            before = earlier if earlier is not None else image
            asked = {"prompt": str(record["params"].get("prompt") or ""), "checkpoint": str(record["params"].get("model") or "")}
            if isinstance(made.get("light"), dict):
                asked["light"] = made["light"]
                if made["light"].get("painted"):
                    painted = self._painted_map(made["light"], before.size)
                    if painted is not None:
                        asked["painted"] = painted
        others = []
        for one in request.get("references") or []:
            other = self.library.open(one)
            if other is None:
                raise RuntimeError("One of the other pictures is gone from the library.")
            others.append(other)
        dressed, shown = request.get("outfit") or {}, {}
        if dressed.get("pose") or dressed.get("pose_ref"):
            shown["pose"] = self._skeleton_for(dressed, image.size, request["model"])
        if dressed.get("clothes"):
            shown["clothes"] = self.library.open(dressed["clothes"])
            if shown["clothes"] is None:
                raise RuntimeError("One of the other pictures is gone from the library.")
            shown["clothes"] = self._without_head(shown["clothes"].convert("RGB"))
        for index in range(job.total):
            if job.stop:
                return
            said = request["each"][index] if request.get("each") else request["words"]
            how = {"words": said, "model": request["model"], "seed": seeds.after(request["seed"], index)}
            if others:
                how["references"] = list(request["references"])
            if dressed:
                how["outfit"] = dict(dressed)
                out, infotext = image, ""
                for one in outfit.passes(dressed, said):
                    if job.stop:
                        return
                    out, infotext = self.host.edit(out, one["words"], how, [shown[one["by"]]])
                    if out.size != image.size:
                        out = out.resize(image.size, Image.LANCZOS)
            elif request.get("relight") and others:
                # Lit by a background: the figure of the picture before the light, cut out.
                if "figure" not in asked:
                    asked["figure"] = self._figure(before)[0]
                out, infotext = self.host.relight(image, before, said, dict(how, **asked), background=others[0])
            elif request.get("relight"):
                out, infotext = self.host.relight(image, before, said, dict(how, **asked))
            else:
                out, infotext = self.host.edit(image, said, how, others)
            if job.stop:
                return  # given up half-way: not kept
            if out.size != image.size:
                out = out.resize(image.size, Image.LANCZOS)
            alpha = self.library.alpha(request["source"])
            if alpha is not None and not (request.get("relight") and others):  # with a background put behind it nothing is clear any more
                if brought.drawn_outside(out, image, alpha):
                    job.notes["opaque"] = int(job.notes.get("opaque", 0)) + 1  # in the old outline it would not be seen
                else:
                    out = self._as_clear(out, request["source"])
            self._keep_variant(job, out, dict(carried(record["params"]), instruct=how), record["sheet"], infotext)

    def _painted_map(self, light, size):
        """The light a light's painted strokes lay, as the app's server draws it (POST
        /worker/relight/painted), at `size` brought to at most 1024 on the long side: a PIL
        picture, or None when it could not (the engine on its own has no server to ask)."""
        scale = min(1.0, 1024.0 / max(size))
        width, height = max(1, int(round(size[0] * scale))), max(1, int(round(size[1] * scale)))
        try:
            answer = self.queue.ask("POST", "/worker/relight/painted", {"light": light, "width": width, "height": height}, timeout=120.0)
            with Image.open(io.BytesIO(base64.b64decode(answer["map"]))) as opened:
                return opened.convert("RGB")
        except Exception:
            return None

    def answer_extend(self, body):
        """Extend a picked picture's canvas: body["id"], body["sides"] {"left", "right", "top",
        "bottom"} in pixels (canvas.clean_sides), body["prompt"] what the larger frame shows
        (the picture's own words when empty), body["strength"], body["count"] variants from
        body["seed"] on, body["inpaint"] to follow the host's inpainting ControlNet. The new
        margins are drawn by the host's masked pass (Host.repaint); the variants are larger than
        the picture and stand as Repaint's do until one is chosen (answer_promote)."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        source = self.library.latest(picture_id)
        record = self.library.get(source) if source else None
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        sides = canvas.clean_sides(body.get("sides"), record["width"], record["height"])
        if not any(sides.values()):
            return 400, {"error": "Choose how far to extend a side."}
        prompt = body.get("prompt") if isinstance(body.get("prompt"), str) else ""
        prompt = prompt.strip() and prompt or str(record["params"].get("prompt") or "")
        if not prompt.strip():
            return 400, {"error": "Write what the larger frame should show."}

        def number(key, default, low, high, whole=False):
            value = body.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                value = default
            value = max(low, min(high, value))
            return int(round(value)) if whole else round(float(value), 3)

        seed = number("seed", -1, -1, seeds.MOST, whole=True)
        request = {"picture": picture_id, "source": source, "sides": sides, "prompt": prompt[:MAX_TEXT],
                   "strength": number("strength", EXTEND["strength"], *EXTEND_LIMITS["strength"]),
                   "seed": seed if seed >= 0 else random.randrange(0, 2 ** 31),
                   "inpaint": body.get("inpaint") is True}
        if body.get("loras") is True:
            request["loras"] = True  # with words of its own too the picture's LoRAs go on
        # Turbo (nyxdiffusion.turbo): the engine of the picture's sheet, used when built, built after when not.
        self.host.want_turbo(body.get("turbo") is True)
        if body.get("turbo") is True and self.host.can_turbo():
            request["turbo"] = True
        if request["inpaint"] and self._fit_way(record)[0] not in ("control", "turns"):
            return 400, {"error": self._fit_way(record)[1]}
        request["former"] = self._former("extend", picture_id, request)
        count = number("count", EXTEND["count"], *EXTEND_LIMITS["count"], whole=True)
        return 200, {"job": self.queue.submit("extend", request, count)}

    def _run_extend(self, job):
        # type: (Job) -> None
        request = job.request
        if not self._carry_on(request["source"], lambda: job.stop):
            return
        record = self.library.get(request["source"])
        image = self.library.open(request["source"])
        if record is None or image is None:
            raise RuntimeError("The picture is gone from the library.")
        record = self._with_checkpoint(job, record)
        # Made by the app's server when the job was asked for (fix_prep.rs), else here.
        larger, spots = canvas.prepared_extend(request.get("prepared"), image, request["sides"]) or canvas.extended(image, request["sides"])
        # Its regions are left out, as Redraw leaves them: they were laid over the smaller frame.
        params = dict((key, value) for key, value in carried(record["params"]).items() if key != "regions")
        sheet = dict(params, turbo=True) if request.get("turbo") else params
        prompt, loras = self._with_its_loras(request["prompt"], record, job) if request.get("loras") else (request["prompt"], [])
        for index in range(job.total):
            if job.stop:
                return
            how = {"prompt": prompt, "negative": str(params.get("negative") or ""),
                   "strength": request["strength"], "seed": seeds.after(request["seed"], index)}
            if request.get("inpaint"):
                how = self._fitted(how, record)
            # One pass a spot, each on what the one before drew, with a seed of its own.
            out, infotext = larger, ""
            for number, spot in enumerate(spots):
                drawn, infotext = self.host.repaint(out, canvas.spot_mask(out.size, spot), sheet, dict(how, seed=seeds.after(how["seed"], 1000 * number), padding=canvas.sight(out.size, spot)))
                out = canvas.blend_in(out, drawn, spot)
                if job.stop:
                    return  # given up half-way: not kept
            self._keep_variant(job, self._as_clear(out, request["source"], request["sides"]), dict(params, width=out.width, height=out.height, extend=dict(how, sides=request["sides"], **({"prompt": request["prompt"], "loras": loras} if loras else {}))), record["sheet"], infotext)

    def answer_versions(self, query):
        """The versions of a picture, query["id"] its draft or any version of it, in the order
        they were made (Library.versions): {"draft", "versions"}."""
        found = self.library.versions(str((query or {}).get("id") or ""))
        if found is None:
            return 404, {"error": "That picture is not in the library."}
        return 200, {"draft": found[0], "versions": found[1]}

    def answer_promote(self, body):
        """A variant of a tool chosen: body["variant"] becomes the newest version of the
        picked picture body["id"], and the picture goes on to the next station."""
        body = body or {}
        picture_id = str(body.get("id") or "")
        final = self.library.promote(str(body.get("variant") or ""), picture_id)
        if final is None:
            return 404, {"error": "That variant is no longer there. Make the variants again."}
        self.library.mark(picture_id, {"station": "letter"})
        return 200, {"picture": final, "tray": self.library.tray()}

    # ------------------------------------------------------------ Adjust

    def adjust_source(self, version_id):
        # type: (str) -> Tuple[str, Optional[Dict[str, Any]]]
        """What a version is adjusted from: the version it was graded from, with that grade,
        when it was made by Adjust and that version is still there; else itself, with none."""
        record = self.library.get(version_id)
        made = record["params"].get("adjust") if record else None
        if record and record["params"].get("fixed") == ADJUSTED and isinstance(made, dict):
            source = str(made.get("from") or "")
            if source and self.library.get(source) is not None:
                return source, made.get("stack")
        return version_id, None

    def _copy(self, source, long_side, cleaning=None):
        # type: (str, int, Optional[List[Dict[str, Any]]]) -> Optional[Tuple[Image.Image, Tuple[int, int], Any]]
        """(a copy of a version at most long_side on its longer side, its full size, its seed),
        kept among the last COPIES: a drag sends many previews of one picture. cleaning is a
        checked stack's steps below adjust.CLEAN_END: they go on the full picture before it is
        shrunk, so only a drag of one of them pays the full-size cost."""
        cleaning = cleaning or []
        key = (source, long_side, json.dumps(cleaning, sort_keys=True))
        with self._copies_lock:
            if key in self._copies:
                self._copies.move_to_end(key)
                return self._copies[key]
        record = self.library.get(source)
        image = self.library.open(source)
        if record is None or image is None:
            return None
        full = image.size
        if cleaning:
            image = adjust.cleaned(image, {"v": 1, "steps": cleaning, "parts": []})
        if max(full) > long_side:
            image.thumbnail((long_side, long_side), Image.LANCZOS)
        found = (image, full, adjust.grain_seed(record))
        with self._copies_lock:
            self._copies[key] = found
            while len(self._copies) > COPIES:
                self._copies.popitem(last=False)
        return found

    @staticmethod
    def _cleaning(stack):
        # type: (Dict[str, Any]) -> List[Dict[str, Any]]
        """A checked stack's steps that clean the source (slots below adjust.CLEAN_END)."""
        return [step for step in stack["steps"] if adjust.OPS[step["op"]].slot < adjust.CLEAN_END]

    def answer_adjust_preview(self, body):
        """The picture of body["source"] (a library version) with body["stack"] on it, at
        body["long"] (400 to 1600) on its longer side, as a JPEG."""
        body = body or {}
        long_side = body.get("long")
        if isinstance(long_side, bool) or not isinstance(long_side, (int, float)) or long_side != long_side:
            long_side = 1200
        try:
            stack = adjust.clean_stack(body.get("stack"))
        except adjust.Refused as error:
            return 400, {"error": str(error)}
        found = self._copy(str(body.get("source") or ""), int(max(400, min(1600, long_side))), self._cleaning(stack))
        if found is None:
            return 404, {"error": "That picture is not in the library."}
        image, full, seed = found
        try:
            made = adjust.render(image, stack, seed, full_size=full)
        except adjust.Refused as error:
            return 400, {"error": str(error)}
        out = io.BytesIO()
        # Colour at full resolution (4:4:4): halved colour would soften fringes the Keep has.
        made.save(out, "JPEG", quality=92, subsampling=0)
        return 200, out.getvalue(), "image/jpeg"

    def _adjust_target(self, body):
        # type: (Dict[str, Any]) -> Tuple[Optional[Tuple[int, Dict[str, Any]]], Optional[Dict[str, Any]], str]
        """(a refusal or None, the tray picture body["id"], the version body["source"] of it)."""
        record = self.library.get(str(body.get("id") or ""))
        if record is None or record.get("kind", "draft") != "draft":
            return (404, {"error": "That picture is not in the library."}), None, ""
        if record["params"].get("page"):
            return (400, {"error": COMIC_PAGE}), None, ""
        source = str(body.get("source") or "")
        version = self.library.get(source)
        if version is None or not (source == record["id"] or (version.get("kind") == "final" and version.get("parent") == record["id"])):
            return (400, {"error": "That version is not of this picture."}), None, ""
        return None, record, source

    def _graded_from(self, record, source):
        # type: (Dict[str, Any], str) -> bool
        """Whether the picture stands with a grade kept on its version `source`, which "nothing
        changed" then takes off again."""
        kept = next((entry.get("adjusted") for entry in self.library.tray() if entry["id"] == record["id"]), None)
        if not kept or kept["from"] != source:
            return False
        try:
            return not adjust.changes_nothing(adjust.clean_stack(kept["stack"]))
        except adjust.Refused:
            return False

    def _graded(self, record, source, stack, look=""):
        # type: (Dict[str, Any], str, Dict[str, Any], str) -> Optional[Dict[str, Any]]
        """A new version of a tray picture: its version `source` with a checked stack on it at
        full size. None when the version is gone."""
        version = self.library.get(source)
        path = self.library.path(source)
        if version is None or path is None or not os.path.isfile(path):
            return None
        with Image.open(path) as found:
            text = found.info.get("parameters") if isinstance(found.info.get("parameters"), str) else ""
            image = found.convert("RGB")
        made = adjust.render(adjust.cleaned(image, stack), stack, adjust.grain_seed(version))
        graded = {"from": source, "stack": stack}
        if look:
            graded["look"] = look  # the look's name, for the list of versions
        params = dict(carried(version["params"]), fixed=ADJUSTED, adjust=graded)
        return self.library.add(made, params, record["sheet"], text, parent=record["id"], kind="final", made_from=source)

    def answer_adjust_keep(self, body):
        """Keep a grade: body["stack"] on body["source"], a version of the tray picture
        body["id"], at full size, as a new version of that picture."""
        body = body or {}
        refused, record, source = self._adjust_target(body)
        if refused:
            return refused
        try:
            stack = adjust.clean_stack(body.get("stack"))
        except adjust.Refused as error:
            return 400, {"error": str(error)}
        if adjust.changes_nothing(stack) and not self._graded_from(record, source):
            return 400, {"error": "Nothing has changed yet."}
        missing = adjust.lut_missing(stack)
        if missing:
            return 400, {"error": missing}
        look = body.get("look") if isinstance(body.get("look"), str) else ""
        try:
            final = self._graded(record, source, stack, look[:40])
        except adjust.Refused as error:  # a step of an add-on that failed
            return 400, {"error": str(error)}
        if final is None:
            return 404, {"error": "That picture is not in the library."}
        self.library.mark(record["id"], {"station": "letter"})
        return 200, {"picture": final, "tray": self.library.tray()}

    def answer_adjust_auto_levels(self, body):
        """Levels per channel of body["source"] that clip 0.1 % at each end."""
        image = self.library.open(str((body or {}).get("source") or ""))
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        return 200, {"channels": adjust.auto_levels(image)}

    def answer_adjust_neutral(self, body):
        """The temperature and tint that make the patch at body["x"], body["y"] (0 to 1) of
        body["source"] grey, read after body["stack"]'s steps before white balance."""
        body = body or {}
        try:
            stack = adjust.clean_stack(body.get("stack") or adjust.empty())
        except adjust.Refused as error:
            return 400, {"error": str(error)}
        found = self._copy(str(body.get("source") or ""), 1600, self._cleaning(stack))
        if found is None:
            return 404, {"error": "That picture is not in the library."}
        where = [body.get(key) for key in ("x", "y")]
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or not 0 <= v <= 1 for v in where):
            return 400, {"error": "Pick a point of the picture."}
        image, full, seed = found
        try:
            temperature, tint = adjust.neutral_at(image, stack, seed, where[0], where[1], full_size=full)
        except adjust.Refused as error:
            return 400, {"error": str(error)}
        return 200, {"temperature": temperature, "tint": tint}

    def _looks_answer(self, change, extra=None):
        try:
            got = change()
        except adjust.Refused as error:
            return 400, {"error": str(error)}
        answer = self.answer_looks()[1]
        if extra:
            answer[extra] = got
        return 200, answer

    def _leave_out_the_broken(self):
        # type: () -> List[str]
        """After a start that ended while an add-on's code was being loaded: that add-on is
        switched off, and not loaded now even when that fails. Its name, for the page to say."""
        self._left_out = addon_id = self.addons.after_broken_start()
        if not addon_id:
            return []
        name = self.addons._name(addon_id)
        try:
            if isinstance(self.queue, ServerQueue):  # the app's server keeps the add-ons
                self.queue.ask("POST", "/worker/addons/stopped", {"id": addon_id})
            else:
                self.addons.put_off(addon_id)
        except Exception:
            traceback.print_exc()
        return [name]

    def _addon_code(self, path, addon_id, wanted="patch"):
        with self.addons.loading(addon_id):
            return addons_load_code(path, addon_id, wanted)

    def load_addon_sampling(self):
        """Put the sampling options of the add-ons that are on into sampling.ADDED: a core node
        only when this ComfyUI has it and it fits (addons.node_fits), code only when it is
        trusted as it is now. What cannot be loaded is said in the add-on's "failed"."""
        added, failed = {}, {}  # type: Dict[str, Dict[str, Any]], Dict[str, str]
        for entry in self.addons.sampling():
            addon_id = entry["addon"]
            if addon_id == self._left_out:
                continue
            if entry.get("error"):
                failed[addon_id] = entry["error"]
                continue
            if entry.get("code") and not entry["trusted"]:
                failed[addon_id] = "Its code changed after you trusted it. Turn it off and on again to trust the new version."
                continue
            problems = []
            for option in entry["options"]:
                item = {"label": option["label"], "settings": option["settings"], "labels": option["labels"],
                        "models": option["models"], "place": option["place"], "addon": entry["label"],
                        "description": option["description"], "use": option["use"]}  # type: Dict[str, Any]
                if "node" in option:
                    why = addons_node_fits(option, self.host.node_inputs(*option["node"]))
                    if why:
                        problems.append(why)
                        continue
                    item["module"], item["kind"] = option["node"]
                else:
                    try:
                        if option["place"] in sampling.PASS:
                            item["run"] = self._addon_code(option["code"], addon_id, option["place"])
                        else:
                            item["patch"] = self._addon_code(option["code"], addon_id)
                    except Exception as error:
                        problems.append("Its code sampling/%s could not be loaded: %s" % (os.path.basename(option["code"]), error))
                        continue
                added[addon_id + ":" + option["name"]] = item
            if problems:
                failed[addon_id] = " ".join(problems)
        sampling.set_added(added)
        for addon_id, why in list(self._load_addon_adjust().items()) + list(self._load_addon_fix().items()):
            failed[addon_id] = (failed[addon_id] + " " + why) if failed.get(addon_id) else why
        for addon_id in self.addons.stopped():
            failed[addon_id] = ADDON_STOPPED
        self.addons.failed = failed

    def _load_addon_adjust(self):
        # type: () -> Dict[str, str]
        """Put the steps of Adjust of the add-ons that are on into adjust.OPS, code only when it
        is trusted as it is now; say why the others could not be loaded."""
        added, failed, table = {}, {}, []  # type: Dict[str, Dict[str, Any]], Dict[str, str], List[Dict[str, Any]]
        for entry in self.addons.adjust():
            addon_id = entry["addon"]
            if addon_id == self._left_out:
                continue
            if entry.get("error"):
                failed[addon_id] = entry["error"]
                continue
            if not entry["trusted"]:
                failed[addon_id] = "Its code changed after you trusted it. Turn it off and on again to trust the new version."
                continue
            problems = []
            for step in entry["steps"]:
                try:
                    code = self._addon_code(step["code"], addon_id, "apply")
                except Exception as error:
                    problems.append("Its code adjust/%s could not be loaded: %s" % (os.path.basename(step["code"]), error))
                    continue
                added[addon_id + ":" + step["name"]] = dict(step, apply=code)
                table.append({"op": adjust.ADDED_PREFIX + addon_id + ":" + step["name"], "label": step["label"],
                              "description": step["description"], "addon": entry["label"], "fields": addon_fields(step)})
            if problems:
                failed[addon_id] = " ".join(problems)
        adjust.set_added(added)
        self._adjust_addons = table
        return failed

    def _load_addon_fix(self):
        # type: () -> Dict[str, str]
        """Load the tools of Fix of the add-ons that are on, code only when it is trusted as it
        is now; say why the others could not be loaded."""
        loaded, failed, table = {}, {}, []  # type: Dict[str, Dict[str, Any]], Dict[str, str], List[Dict[str, Any]]
        for entry in self.addons.fix():
            addon_id = entry["addon"]
            if addon_id == self._left_out:
                continue
            if entry.get("error"):
                failed[addon_id] = entry["error"]
                continue
            if not entry["trusted"]:
                failed[addon_id] = "Its code changed after you trusted it. Turn it off and on again to trust the new version."
                continue
            problems = []
            for tool in entry["steps"]:
                try:
                    code = self._addon_code(tool["code"], addon_id, "run")
                except Exception as error:
                    problems.append("Its code fix/%s could not be loaded: %s" % (os.path.basename(tool["code"]), error))
                    continue
                key = ADDON_TOOL_PREFIX + addon_id + ":" + tool["name"]
                loaded[key] = dict(tool, run=code)
                table.append({"tool": key, "label": tool["label"], "description": tool["description"], "addon": entry["label"],
                              "icon": tool["icon"], "mask": tool["mask"], "words": tool["words"], "model": tool["model"],
                              "fields": addon_fields(tool)})
            if problems:
                failed[addon_id] = " ".join(problems)
        self._fix_addons = loaded
        self._fix_addons_table = table
        return failed

    def fix_addons_table(self):
        # type: () -> List[Dict[str, Any]]
        """The tools of Fix of the add-ons, as the page shows them: {"tool" ("addon:<id>:<name>"),
        "label", "description", "addon" (its name), "icon", "mask", "words", "model", "fields"
        (as adjust_addons_table's)}."""
        return list(getattr(self, "_fix_addons_table", []))

    def answer_fix_addon(self, body):
        """A tool of Fix from an add-on on a picked picture: body["id"], body["tool"]
        ("addon:<id>:<name>"), body["settings"], body["words"] (when the tool asks for words),
        body["strokes"] and body["mask"] (the spot, when it takes one, as Repaint has them),
        body["count"] (1 to 4) pictures from body["seed"] on. What it makes are variants, as
        Repaint's are, until one is chosen (answer_promote)."""
        body = body if isinstance(body, dict) else {}
        picture_id = str(body.get("id") or "")
        source = self.library.latest(picture_id)
        record = self.library.get(source) if source else None
        if record is None:
            return 404, {"error": "That picture is not in the library."}
        tool = getattr(self, "_fix_addons", {}).get(str(body.get("tool") or ""))
        if tool is None:
            return 404, {"error": "That tool of an add-on is not here any more: switch the add-on on again."}
        given = body.get("settings")
        try:
            settings = adjust._clean_added(tool["label"], tool["settings"], tool["labels"])(given if isinstance(given, dict) else {})
        except adjust.Refused as error:
            return 400, {"error": str(error)}
        words = body.get("words") if tool["words"] and isinstance(body.get("words"), str) else ""
        strokes = clean_strokes(body.get("strokes"), record["width"], record["height"]) if tool["mask"] else []
        drawn = segment.from_data_url(body.get("mask"), (record["width"], record["height"])) if tool["mask"] else None
        if tool["mask"] and not strokes and drawn is None:
            return 400, {"error": "Paint over the spot first."}

        def whole(key, default, low, high):
            value = body.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                value = default
            return int(round(max(low, min(high, value))))

        seed = whole("seed", -1, -1, seeds.MOST)
        request = {"picture": picture_id, "source": source, "tool": body["tool"], "label": tool["label"], "settings": settings,
                   "words": words[:MAX_TEXT], "strokes": strokes, "seed": seed if seed >= 0 else random.randrange(0, 2 ** 31)}
        if drawn is not None:
            request["mask"] = body["mask"]
        request["former"] = self._former("addon_tool", picture_id, request)
        return 200, {"job": self.queue.submit("addon_tool", request, whole("count", 1, 1, ADDON_TOOL_MOST))}

    def _run_addon_tool(self, job):
        # type: (Job) -> None
        import numpy as np

        request = job.request
        if not self._carry_on(request["source"], lambda: job.stop):
            return
        record = self.library.get(request["source"])
        image = self.library.open(request["source"])
        if record is None or image is None:
            raise RuntimeError("The picture is gone from the library.")
        record = self._with_checkpoint(job, record)
        tool = getattr(self, "_fix_addons", {}).get(request["tool"])
        if tool is None:
            raise RuntimeError("That tool of an add-on is not here any more: switch the add-on on again.")
        rgb = image.convert("RGB")
        spot = None
        if tool["mask"]:
            area = canvas.spot_with_colours(rgb.size, request["strokes"], [])
            drawn = segment.from_data_url(request.get("mask"), rgb.size)
            if drawn is not None:
                area = ImageChops.lighter(area, drawn)
            spot = np.asarray(area.convert("L")) > 127
        plane = np.asarray(rgb, dtype=np.float32) / 255.0
        label = tool["label"]

        def picture_of(given):
            made = np.asarray(given) if given is not None else None
            if made is None or made.shape != plane.shape:
                raise AddonToolSaid("%s (of an add-on) gave back no picture of the same size." % label)
            made = np.clip(np.nan_to_num(made.astype(np.float32)), 0.0, 1.0)
            return Image.fromarray((made * 255.0 + 0.5).astype(np.uint8), "RGB")

        for index in range(job.total):
            if job.stop:
                return
            seed = seeds.after(request["seed"], index)
            ctx = {"seed": seed, "words": request["words"], "index": index, "stopped": lambda: bool(job.stop)}  # type: Dict[str, Any]
            if tool["model"]:
                def repaint(given, area, words, strength, seed=None, _seed=seed):
                    # The host's pass over the white of `area`, as Repaint makes it, with the
                    # picture's own negative and settings.
                    picture = picture_of(given)
                    where = np.asarray(area, dtype=bool)
                    if where.shape != plane.shape[:2]:
                        raise AddonToolSaid("%s (of an add-on) asked to repaint a spot not of the picture's size." % label)
                    how = {"prompt": str(words), "negative": str(record["params"].get("negative") or ""),
                           "strength": max(0.0, min(1.0, float(strength))), "seed": int(_seed if seed is None else seed)}
                    out, _ = self.host.repaint(picture, Image.fromarray(where.astype(np.uint8) * 255, "L"), record["params"], how)
                    return np.asarray(out.convert("RGB"), dtype=np.float32) / 255.0
                ctx["repaint"] = repaint
            try:
                made = tool["run"](plane.copy(), None if spot is None else spot.copy(), dict(request["settings"]), ctx)
            except AddonToolSaid:
                raise
            except Exception as error:
                if job.stop:
                    return
                raise RuntimeError("%s (of an add-on) failed: %s" % (label, error))
            out = picture_of(made)
            if job.stop:
                return  # given up half-way: not kept
            done = {"tool": request["tool"], "label": label, "settings": request["settings"], "seed": seed}
            if request["words"]:
                done["words"] = request["words"]
            self._keep_variant(job, self._as_clear(out, request["source"]), dict(carried(record["params"]), addon_tool=done), record["sheet"], "")

    def adjust_addons_table(self):
        # type: () -> List[Dict[str, Any]]
        """The steps of Adjust of the add-ons, as the page shows them: {"op", "label",
        "description", "addon" (its name), "fields": [{"key", "label", "kind" (number, bool or
        choice), "default", and "min", "max", "whole" or "choices"}]}."""
        return list(getattr(self, "_adjust_addons", []))

    def answer_worker_adjust_addon(self, body):
        """For the app's server, which draws Adjust's own steps: the steps of add-ons put on a
        float picture after them. body: "plane" (float32 RGB, little-endian, base64), "w", "h",
        "steps" (checked by the server), "seed", "full" ([w, h]), "scale". Answers the plane
        the same way, or "error" with the sentence (always 200: the server reads it)."""
        import numpy as np

        body = body if isinstance(body, dict) else {}
        try:
            width, height = int(body.get("w")), int(body.get("h"))
            data = base64.b64decode(str(body.get("plane") or ""), validate=True)
            plane = np.frombuffer(data, dtype="<f4").reshape(height, width, 3).astype(np.float32)
        except (TypeError, ValueError, binascii.Error):
            return 200, {"error": "The picture for the steps of add-ons could not be read."}
        steps = body.get("steps")
        if not isinstance(steps, list) or not all(isinstance(step, dict) and str(step.get("op", "")).startswith(adjust.ADDED_PREFIX) for step in steps):
            return 200, {"error": "The steps of add-ons could not be read."}
        for step in steps:
            if step["op"] not in adjust.OPS:
                return 200, {"error": "A step of an add-on is not here any more: switch the add-on on again."}
        try:
            stack = adjust.clean_stack({"steps": steps})
            full = body.get("full") if isinstance(body.get("full"), list) and len(body["full"]) == 2 else [width, height]
            ctx = {"seed": body.get("seed") if isinstance(body.get("seed"), int) else 0, "full": (int(full[0]), int(full[1])),
                   "scale": float(body.get("scale") or 1.0)}
            made = adjust.apply(plane, stack, ctx)
        except (adjust.Refused, TypeError, ValueError) as error:
            return 200, {"error": str(error)}
        out = np.ascontiguousarray(made, dtype="<f4")
        return 200, {"plane": base64.b64encode(out.tobytes()).decode("ascii")}

    def _addon_looks(self):
        # type: () -> List[Tuple[Any, str]]
        """The looks of the add-ons that are on, as given, each with its add-on's name."""
        return [(look, label) for path, _addon_id, label in self.addons.files("looks") for look in addons_looks_in(path)]

    # ------------------------------------------------------------ add-ons

    def answer_addons(self, _query=None):
        return 200, {"addons": self.addons.list()}

    def answer_addon_stage(self, data):
        """A .zip of an add-on: unpacked and checked, waiting for answer_addon_confirm."""
        try:
            return 200, self.addons.stage(data or b"")
        except AddonRefused as error:
            return 400, {"error": str(error)}

    def answer_addon_confirm(self, body):
        body = body or {}
        try:
            about = self.addons.confirm(str(body.get("token") or ""), body.get("trust") is True)
        except AddonNeedsTrust as error:
            return 409, {"error": str(error), "trust": True}
        except AddonRefused as error:
            return 400, {"error": str(error)}
        return 200, {"addon": dict((key, value) for key, value in about.items() if key != "former"), "addons": self.addons.list(), "former": about["former"]}

    def answer_addon_cancel(self, body):
        self.addons.cancel(str((body or {}).get("token") or ""))
        return 200, {"addons": self.addons.list()}

    def answer_addon_switch(self, body):
        body = body or {}
        try:
            self.addons.switch(str(body.get("id") or ""), body.get("on") is True, body.get("trust") is True)
        except AddonNeedsTrust as error:
            return 409, {"error": str(error), "trust": True}
        except AddonRefused as error:
            return 400, {"error": str(error)}
        return 200, {"addons": self.addons.list()}

    def answer_addon_remove(self, body):
        try:
            gone = self.addons.remove(str((body or {}).get("id") or ""))
        except AddonRefused as error:
            return 400, {"error": str(error)}
        return 200, {"gone": gone, "addons": self.addons.list()}

    def answer_addons_folder(self, body):
        """Open the folder of the add-ons on the host's machine, as answer_open_folder does the
        data folder: nothing in the request names a path."""
        if not self.may_open(str((body or {}).get(CLIENT) or "")):
            return 403, {"error": "The folder can be opened only on the machine running the engine."}
        try:
            os.makedirs(self.addons.folder, exist_ok=True)
            open_folder(os.path.realpath(self.addons.folder))
        except Exception:
            return 500, {"error": "The folder could not be opened."}
        return 200, {}

    def addon_cover_picture(self, addon_id):
        # type: (str) -> Optional[Tuple[str, bytes, str]]
        """(name, bytes, media type) of an add-on's cover, or None."""
        path = self.addons.cover(addon_id)
        if path is None:
            return None
        kind = {".png": "image/png", ".webp": "image/webp"}.get(os.path.splitext(path)[1].lower(), "image/jpeg")
        with open(path, "rb") as handle:
            return os.path.basename(path), handle.read(), kind

    def answer_looks(self, _body=None):
        return 200, {"looks": self.looks.list(), "unusable": self.looks.unusable(), "damaged": self.looks.damaged()}

    def answer_look_save(self, body):
        body = body or {}
        return self._looks_answer(lambda: self.looks.save(body.get("name"), body.get("stack")))

    def answer_look_rename(self, body):
        body = body or {}
        return self._looks_answer(lambda: self.looks.rename(body.get("name"), body.get("to")))

    def answer_look_delete(self, body):
        return self._looks_answer(lambda: self.looks.delete((body or {}).get("name")), "deleted")

    def answer_look_restore(self, body):
        return self._looks_answer(lambda: self.looks.restore((body or {}).get("look")))

    # ------------------------------------------------------------ LUTs

    def _missing_luts(self, stack):
        # type: (Any) -> List[str]
        """A note for each LUT a look uses that is not here."""
        try:
            stack = adjust.clean_stack(stack)
        except adjust.Refused:
            return []
        notes = []
        for step in stack["steps"]:
            if step["op"] == "lut" and step["lut"] and self.luts.find(step["lut"]) is None:
                notes.append("Its preset uses the missing LUT “%s”. Import its .cube file under Colour."
                             % (step["name"] or step["lut"]))
        return notes

    def answer_luts(self, _query=None):
        return 200, {"luts": self.luts.list()}

    def answer_colours(self, body):
        """The colours of a picture in the library (body["id"], its newest version) as Adjust's
        colour_match step takes them: {"name", "mean", "spread"}."""
        picture_id = str((body or {}).get("id") or "")
        source = self.library.latest(picture_id)
        record = self.library.get(source) if source else None
        image = self.library.open(source) if record is not None else None
        if image is None:
            return 404, {"error": "That picture is not in the library."}
        name = "seed %s" % record["params"].get("seed", "") if "seed" in record["params"] else "a picture"
        return 200, dict(adjust.colour_stats(image), name=name)

    def answer_colours_file(self, data, name=""):
        """The colours of a picture file, as answer_colours gives them; nothing is kept."""
        if not data:
            return 400, {"error": "no image"}
        if len(data) > MAX_IMPORT:
            return 400, {"error": "That file is too large."}
        try:
            image = brought.brought(data)
        except Exception:
            return 400, {"error": "That file is not a picture."}
        return 200, dict(adjust.colour_stats(image), name=str(name or "a picture")[:adjust.MAX_NAME * 2])

    def answer_lut_add(self, data, name=""):
        """Take a .cube file in: its bytes; name is the file's name."""
        try:
            entry, already = self.luts.add(data or b"", os.path.basename(str(name or "")))
        except luts.Refused as error:
            return 400, {"error": str(error)}
        return 200, {"lut": entry, "already": already, "luts": self.luts.list()}

    def answer_lut_delete(self, body):
        lut_id = str((body or {}).get("id") or "")
        if self.luts.find(lut_id) is None:
            return 404, {"error": "There is no such LUT."}
        user = self.looks.using(lut_id)
        if user is not None:
            return 400, {"error": "The preset “%s” uses this LUT: change or delete the preset first." % user}
        try:
            entry = self.luts.delete(lut_id)
        except luts.Refused as error:
            return 404, {"error": str(error)}
        return 200, {"deleted": entry, "luts": self.luts.list()}

    def answer_lut_restore(self, body):
        try:
            entry = self.luts.restore(str((body or {}).get("id") or ""))
        except luts.Refused as error:
            return 404, {"error": str(error)}
        return 200, {"lut": entry, "luts": self.luts.list()}

    @staticmethod
    def _look_to_put(look):
        # type: (Any) -> Tuple[Optional[Tuple[int, Dict[str, Any]]], str, Dict[str, Any]]
        """(a refusal or None, the name, the checked stack without brush parts) of a look to put
        on many pictures: a brush was painted on one picture."""
        if not isinstance(look, dict):
            return (400, {"error": "Choose a preset first."}), "", {}
        try:
            name = adjust.Looks.name(look.get("name"))
            stack = adjust.without_brushes(adjust.clean_stack(look.get("stack")))
        except adjust.Refused as error:
            return (400, {"error": str(error)}), "", {}
        if adjust.changes_nothing(stack):
            return (400, {"error": "Nothing has changed yet."}), "", {}
        missing = adjust.lut_missing(stack)
        if missing:
            return (400, {"error": missing}), "", {}
        return None, name, stack

    def answer_adjust_folder(self, body):
        """Put a look, body["look"] {"name", "stack"}, on every picture of body["folder"] on the
        host's machine: they are taken into the library as one batch, as /finish/folder does,
        and each gets a new version with the look, in one job of kind "adjust" (taken back as
        every picture in work). The originals are only read. The look is checked first, so a
        refused one reads nothing."""
        body = body or {}
        refused, name, stack = self._look_to_put(body.get("look"))
        if refused:
            return refused
        refused, sheet, ids, rest = self._take_folder(body, "A preset can be applied to a folder only on the computer running the engine.")
        if refused:
            return refused
        label = "Putting the preset %s on %d picture%s of a folder" % (name, len(ids), "" if len(ids) == 1 else "s")
        job = self.queue.submit("adjust", {"look": name, "stack": stack, "pictures": [[picture, picture] for picture in ids],
                                           "label": label}, len(ids)) if ids else None
        return 200, dict(rest, job=job, sheet=sheet, pictures=len(ids))

    def answer_adjust_every(self, body):
        """Put a look, body["look"] {"name", "stack"}, on every picture in work but kept comic
        pages, as a job of kind "adjust": each picture gets a new version graded from its newest
        version without lettering, or from what that one was graded from."""
        refused, name, stack = self._look_to_put((body or {}).get("look"))
        if refused:
            return refused
        pictures = [[record["id"], self.adjust_source(record["clean"])[0]]
                    for record in self.library.tray() if not record["params"].get("page")]
        if not pictures:
            return 400, {"error": "There are no pictures in the tray."}
        label = "Putting the preset %s on %d picture%s" % (name, len(pictures), "" if len(pictures) == 1 else "s")
        return 200, {"job": self.queue.submit("adjust", {"look": name, "stack": stack, "pictures": pictures, "label": label},
                                              len(pictures))}

    def _run_adjust(self, job):
        # type: (Job) -> None
        failed = []  # type: List[Exception]
        for picture_id, source in job.request["pictures"]:
            try:
                if not self._adjust_one(job, picture_id, source):
                    return
            except Exception as error:  # one that fails leaves the others to be graded
                if job.stop:
                    return
                traceback.print_exc()
                failed.append(error)
        if failed:
            raise failed[0]

    def _adjust_one(self, job, picture_id, source):
        # type: (Job, str, str) -> bool
        """One picture of _run_adjust; False when the job was stopped."""
        if job.stop or not self._carry_on(source, lambda: job.stop):
            return False
        if isinstance(self.queue, jobs_module.ServerQueue):
            # The app's server grades the picture (POST /worker/adjust/grade) and marks it.
            answer = self.queue.ask("POST", "/worker/adjust/grade", {
                "id": picture_id, "source": source, "stack": job.request["stack"],
                "look": job.request.get("look") or ""}, timeout=3600.0)
            if answer.get("error"):  # a step of an add-on that failed: the job says why
                raise RuntimeError(answer["error"])
            final = answer.get("picture")
        else:
            record = self.library.get(picture_id)
            try:
                final = self._graded(record, source, job.request["stack"], job.request.get("look") or "") if record else None
            except adjust.Refused as error:
                raise RuntimeError(str(error))
            if final is not None:
                self.library.mark(picture_id, {"station": "letter"})
        if final is not None:
            job.pictures.append(final["id"])
        job.done += 1
        return True

    def answer_adjust_take_back(self, body):
        """Take back what a job of putting a look on every picture made: each version only while
        it is still the newest of its picture. The others are left, and counted."""
        job = self.queue.get(str((body or {}).get("job") or ""))
        if job is None or job.kind != "adjust":
            return 404, {"error": "There is no such job."}
        taken = left = 0
        for version_id in list(job.pictures):
            record = self.library.get(version_id)
            if record is None:
                continue
            if self.library.take_back(version_id, record.get("parent") or ""):
                taken += 1
                job.pictures.remove(version_id)
                self.queue.changed(job)
            else:
                left += 1
        return 200, {"taken": taken, "left": left, "tray": self.library.tray()}

    def image_file(self, picture_id, size):
        # type: (str, str) -> Optional[Tuple[str, str]]
        """(path, media type) of a picture, or None."""
        path = self.library.path(picture_id, thumb=(size == "thumb"))
        if path is None or not os.path.isfile(path):
            return None
        record = self.library.get(picture_id)
        if record is not None and record.get("early"):
            # Shown half-way: the same address gives the whole picture soon, so it is not kept.
            return path, "image/jpeg" if size == "thumb" else "image/png", "no-store"
        return path, "image/jpeg" if size == "thumb" else "image/png"


def routes(works, tools):
    """Everything NyxDiffusion answers, as a list of (method, path, kind, handler), free of any
    web framework: the A1111 family serves them through FastAPI, ComfyUI through aiohttp.

    kind says what the handler takes and gives:
      "json"      handler(given) -> (status, body). `given` is the JSON body of a POST, or the
                  query of a GET, as a dict.
      "made"      as "json", but a body of bytes is answered as they are, of the media type in
                  a third value: a picture worked out for the request (Adjust's preview).
      "bytes"     handler(data, query) -> (status, body), for a POST whose body is a file.
      "file"      handler(parts) -> (path, media type) or None; `parts` are the {named} parts
                  of the path and the query. What it serves never changes, so the browser may
                  keep it for good; a third value in the answer is another Cache-Control.
      "picture"   handler(parts) -> (name, PNG bytes) or None: a picture that does change; a
                  third value in the answer is another media type. (status, body) as "json"
                  when it can say why there is none.
    (Files to save, setups' and recipes', are handed out by the app's server.)
    tools: the tools' own web modules by name, for keeping what one of them made."""
    def keep(body):
        tool = tools.get(str(body.get("tool") or ""))
        if tool is None:
            return 400, {"error": "There is no such tool."}
        return works.answer_keep(body, tool.result_image)

    def places(body):
        session = body.get("session") and tools["anatomy"].get_session(str(body["session"]))
        return works.answer_places(body, session.image if session else None)

    # The setups (/setup, /setups and what is done to them) are the app's server's too
    # (setups.rs), held to Works.answer_setup* by tests/test_setups_rust.py. So are Adjust's
    # looks (/adjust/looks and save, rename, delete, restore: looks.rs), held to
    # Works.answer_look* by tests/test_looks_rust.py; LUTs and the pictures stay here. Kept
    # recipes are listed, renamed, deleted, taken in and handed out there too (recipes.rs, held
    # to Works.answer_recipe* by tests/test_recipes_rust.py), and made there from the page's
    # request or from a picture (save, from: making.rs, held to answer_recipe_save and
    # answer_recipe_from by tests/test_recipes_making_rust.py), and made ready for this host
    # (use: using.rs, held to answer_recipe_use by tests/test_recipes_use_rust.py).
    # Keeping the way of finishing (/finish/settings) is the server's (settings.rs), checked as
    # clean_finish checks it (request.rs) and held to answer_finish_settings by
    # tests/test_settings_rust.py; it shares settings.json with _remember under one lock.
    # The library's own questions are the app's server's (app/server, library.rs): /library,
    # /mark, /picture/versions, /library/search, /stats, /image/{id}/{size} and a record's film,
    # sound or mesh. The Works methods that answered them stay: tests/test_library_rust.py holds
    # the server to their answers.
    # The models' list and their previews are the server's (models.rs): /models and
    # /models/{kind}/picture, from the folders host_facts gives it ("modelFolders"), held to
    # Works.answer_models and Works.model_picture by tests/test_models_read_rust.py; so is
    # /models/note (tests/test_models_notes_rust.py), the engine reading the notes again.
    # Reading Civitai is the server's (civitai.rs): the key, /civitai/search, /civitai/model and
    # /civitai/installed, held to the Works methods of the same names by
    # tests/test_civitai_read_rust.py; so are downloads (/civitai/download, /civitai/downloads,
    # /civitai/downloads/cancel; tests/test_civitai_downloads_rust.py), and so are draft posts
    # (/civitai/post/preview, /civitai/post; tests/test_civitai_post_rust.py).
    # The tags offered while the words are typed (/tags/list) are the server's (tags.rs), held
    # to Works.answer_tag_list by tests/test_tag_list_rust.py; reading tags off a picture
    # (/tags) stays here.
    # Reading the cards is the server's too (cards.rs, card_pictures.rs, card_answers.rs,
    # composing.rs): /cards, /cards/find, /cards/picture, /cards/made-with,
    # /cards/pictures/about and /cards/compose, held to the Works methods that answered them by
    # tests/test_cards_read_rust.py. So are marking favourites and hiding, showing, removing,
    # going back to Style Grid's and undoing (held by tests/test_cards_write_rust.py); choosing
    # a library picture for a card, making card pictures and their settings stay here.
    found = [
        ("GET", "/options", "json", lambda query: works.answer_options()),
        ("GET", "/turbo", "json", works.answer_turbo),
        # For the app's server only (it answers /host/facts itself, from what it asked here).
        ("GET", "/host/facts", "json", works.answer_host_facts),
        # The job line is the app's server's (app/server/src/jobs.rs, tests/test_jobs_rust.py):
        # it asks here what the jobs being run have made, and tells a cancelled one to stop.
        ("GET", "/worker/jobs/live", "json", works.answer_worker_live),
        ("GET", "/live", "json", works.answer_live),
        ("POST", "/live/skip", "json", works.answer_live_skip),
        ("GET", "/controls/preview", "picture", works.answer_control_preview),
        ("GET", "/references/faces", "json", works.answer_reference_faces),
        ("POST", "/tags", "bytes", works.answer_tags),
        ("POST", "/describe", "bytes", works.answer_describe),
        ("POST", "/words/write-out", "json", works.answer_write_out),
        ("POST", "/fix/keep", "json", keep),
        ("GET", "/worker/addons/failed", "json", works.answer_worker_addons_failed),
        ("POST", "/worker/models/what", "json", works.answer_worker_model),
        ("POST", "/worker/models/let-go", "json", works.answer_worker_let_go),
        ("POST", "/worker/addons/changed", "json", works.answer_worker_addons_changed),
        ("POST", "/finish/folder", "json", wants_client(works.answer_finish_folder)),
        ("POST", "/video", "json", works.answer_video),
        ("POST", "/video/finish", "json", works.answer_video_finish),
        ("POST", "/video/frame", "json", works.answer_video_frame),
        ("POST", "/video/sound", "json", works.answer_video_sound),
        ("POST", "/video/upscale", "json", works.answer_video_upscale),
        ("POST", "/video/smooth", "json", works.answer_video_smooth),
        ("GET", "/about", "json", works.answer_about),
        ("GET", "/portrait", "json", works.answer_portrait_state),
        ("POST", "/portrait", "json", works.answer_portrait),
        ("POST", "/audio", "json", works.answer_audio),
        ("POST", "/audio/words", "json", works.answer_words),
        ("POST", "/mesh", "json", works.answer_mesh),
    ]
    for path, function in (("/sheet", works.answer_sheet), ("/worker/jobs/stop", works.answer_worker_stop),
                           ("/turbo/for", works.answer_turbo), ("/turbo/install", works.answer_turbo_install), ("/gguf/install", works.answer_gguf_install),
                           ("/finish", works.answer_finish),
                           ("/fix/repaint", works.answer_repaint), ("/fix/addon", works.answer_fix_addon), ("/fix/mask", works.answer_mask), ("/fix/places", places), ("/fix/cutout", works.answer_cutout), ("/worker/figure", works.answer_worker_figure), ("/worker/depth", works.answer_worker_depth), ("/worker/colour", works.answer_worker_colour), ("/worker/adjust/addon", works.answer_worker_adjust_addon), ("/worker/subject", works.answer_worker_subject), ("/merge/about", works.answer_merge_about), ("/merge/save", works.answer_merge_save), ("/merge/extract", works.answer_merge_extract), ("/fix/redraw", works.answer_redraw), ("/fix/instruct", works.answer_instruct), ("/fix/extend", works.answer_extend),
                           ("/matrix", works.answer_matrix), ("/matrix/beside", works.answer_beside),
                           ("/cards/pictures/make", works.answer_card_pictures_make),
                           ("/regions/from-pose", works.answer_regions_from_pose),
                           ("/pose/read", works.answer_pose_read)):
        found.append(("POST", path, "json", function))
    return found


def keep_more(path, kept, size, session, look=None):
    """What the tool does not know of a page, written into the file that opens it again: its print
    size, with the dots an inch its smallest picture comes to there (the tool knows pixels
    alone), the letters no font has, which its picture is without, and the look it was made with
    (`look`: fonts, colours, moods), so that it opens as it was made. A font is kept by its name
    even when it is not here: it may come back. A page with none of these keeps the file the tool
    wrote."""
    from .letter_fonts import left_out

    lost = left_out(kept.get("lettering") or {})
    look = dict((key, value) for key, value in (look if isinstance(look, dict) else {}).items() if isinstance(value, (str, int, float, bool)))
    if not isinstance(size, dict) and not lost and not look:
        return
    if look:
        kept.setdefault("lettering", {})["settings"] = look
    if lost:
        kept["left_out"] = lost
    if isinstance(size, dict):
        kept["page"]["print"] = size
        grown = [entry["upscale"] for entry in ((session or {}).get("page") or {}).get("panels", []) if entry.get("upscale")]
        if grown and isinstance(size.get("dpi"), (int, float)):
            kept["print_dpi"] = round(size["dpi"] / max(grown), 1)
    beside = path + ".part"
    with open(beside, "w", encoding="utf-8") as handle:
        json.dump(kept, handle, ensure_ascii=False, indent=1)
    os.replace(beside, path)


def lettering_routes(lettering, works):
    """The routes of the Letter station, in the same form as routes(), each answered by the
    tool's own function. No /ui, /save or /session/last: those are the tool's own page.

    A comic page takes its pictures from the tray: the tool's list of the host's newest outputs
    is answered with the picked pictures instead (Works.page_pictures()), and only files of the
    library may be opened or shown from it. Pages are written into letter/comic-pages of the
    data folder and opened again from there. Reading spec files names a path on the host's
    machine, so it is allowed only from that machine."""
    pages_root = os.path.join(works.folder, "letter")

    def folders():
        # The pictures a comic keeps of its pages too: a page left open is built of them again after a restart.
        comics = os.path.join(pages_root, "comic-pages")
        names = os.listdir(comics) if os.path.isdir(comics) else []
        return [works.library.images] + [os.path.join(comics, name, "_edit", "sources") for name in names]

    def of_now(path):
        """A picture of the library by its path of now: a page left open names it by the folder the
        library was in before it was moved."""
        parts = str(path or "").replace("\\", "/").split("/")
        found = [os.path.join(works.library.images, parts[-1])] if parts[-2:-1] == ["images"] else []
        if "comic-pages" in parts:
            last = len(parts) - 1 - parts[::-1].index("comic-pages")
            found.append(os.path.join(pages_root, *parts[last:]))
        return next((one for one in found if os.path.isfile(one)), path)

    def export(body):
        """The page written beside and put in its place whole (nyxdiffusion.comic_pages)."""
        def finish(path, kept):
            lettered = body.get("lettering") if isinstance(body.get("lettering"), dict) else {}
            keep_more(path, kept, body["doc"].get("print"), lettering.get_session(str(body.get("session") or "")), lettered.get("settings"))

        return comic_pages.export(lettering, body or {}, pages_root, finish)

    def thumb(parts):
        session = lettering.get_session(parts["id"])
        return None if session is None else ("thumb.jpg", lettering.session_thumb(session), "image/jpeg")

    def here_only(answer):
        def route(given):
            if not is_loopback(str(given.get(CLIENT) or "")):
                return 403, {"error": "Spec files can be read only on the machine running the engine."}
            return answer(dict((key, value) for key, value in given.items() if key != CLIENT))
        return wants_client(route)

    def upload(data, query):
        return lettering.answer_upload(data, query.get("name", ""), query.get("tray", "") == "1")

    def image(parts):
        session = lettering.get_session(parts["id"])
        if session is None or parts["which"] not in ("original", "result"):
            return None
        return "image.png", lettering.session_png(session, parts["which"])

    return [
        ("GET", "/letter/options", "json", lambda query: (200, lettering.options_payload())),
        ("GET", "/letter/image/{id}/{which}", "picture", image),
        ("GET", "/letter/thumb/{id}", "picture", thumb),
        ("POST", "/letter/settings", "json", lettering.answer_settings),
        ("POST", "/letter/session", "bytes", upload),
        ("POST", "/letter/render", "json", lettering.answer_render),
        ("POST", "/letter/page/compose", "json", lettering.answer_page_compose),
        ("POST", "/letter/page/place", "json", lettering.answer_page_place),
        ("POST", "/letter/page/export", "json", export),
        ("POST", "/letter/page/load", "json", lambda body: comic_pages.load(lettering, body or {}, pages_root)),
        ("POST", "/letter/page/specs", "json", here_only(lambda body: lettering.answer_page_specs(body.get("folder", "")))),
        ("POST", "/letter/page/import", "json", here_only(lettering.answer_page_import)),
        ("POST", "/letter/page/open", "json", lambda body: lettering.answer_page_open(dict(body, path=of_now(body.get("path"))), folders())),
        ("POST", "/letter/page/keep", "json", lambda body: works.answer_keep_page(body, lettering.result_image)),
    ]


FOREVER = "max-age=31536000, immutable"
NOT_HERE = (404, {"error": "There is no such thing here."})


def add_aiohttp(table, found):
    """Add routes of the form routes() gives to an aiohttp route table."""
    import asyncio

    from aiohttp import web as aio

    def reply(answer):
        return aio.json_response(answer[1], status=answer[0], headers={"Cache-Control": "no-store"})

    async def threaded(function, *args):
        return await asyncio.get_running_loop().run_in_executor(None, function, *args)

    def make(method, kind, handler):
        async def route(request):
            parts = dict(request.match_info)
            query = dict(request.query)
            if kind in ("json", "made"):
                given = query
                if method == "POST":
                    if kind == "json" and request.path.endswith("/worker/adjust/addon"):
                        # A whole picture in floats, from the app's server alone: 16 bytes a pixel.
                        request = request.clone(client_max_size=16 * 8192 * 8192 + 1024 * 1024)
                    try:
                        given = await request.json()
                    except Exception:
                        given = None
                    given = given if isinstance(given, dict) else {}
                if getattr(handler, "wants_client", False):
                    given = dict(given, **{CLIENT: request.remote or ""})
                answer = await threaded(handler, given)
                if isinstance(answer[1], bytes):
                    return aio.Response(body=answer[1], status=answer[0], content_type=answer[2], headers={"Cache-Control": "no-store"})
                return reply(answer)
            if kind == "bytes":
                data = await request.read()
                return reply(await threaded(handler, data, query))
            answer = await threaded(handler, dict(query, **parts))
            if answer is None:
                return reply(NOT_HERE)
            if isinstance(answer[0], int):
                return reply(answer)
            return aio.Response(body=answer[1], content_type=answer[2] if len(answer) > 2 else "image/png", headers={"Cache-Control": "no-store"})
        return route

    for method, path, kind, handler in found:
        (table.get if method == "GET" else table.post)(PREFIX + path)(make(method, kind, handler))


def register_aiohttp(table, host):
    """Add NyxDiffusion's routes to an aiohttp route table. Returns the Works. The page, its
    files, the themes and the translations are the app's server's (app/server)."""
    works = Works(host)

    lettering = attach_lettering(works.folder)
    anatomy, textfix = attach_anatomy(works.folder, works.repair_params), attach_textfix(works.folder)
    hook_addon_fonts(works.addons)
    drawing = host.anatomy() or anatomy.Host()
    drawing.filler = works.anatomy_filler
    anatomy.register_aiohttp(table, drawing)
    textfix.register_aiohttp(table, host.text() or textfix.Host())
    tools = {"anatomy": anatomy, "text": textfix, "letter": lettering}
    add_aiohttp(table, routes(works, tools) + lettering_routes(lettering, works))
    return works


def attach_lettering(folder):
    """Point the Letter station's tool at NyxDiffusion's folders: its settings in the data folder,
    its fonts in fonts/ of NyxDiffusion. Returns the tool's web module.

    The copy of sd-comic-lettering is not edited. Its own register() writes its routes under
    its own address, where an installed sd-comic-lettering has them already, so it is not
    called: the routes are in lettering_routes(), each answered by the tool's own function.
    The tool needs no model, so it asks nothing of the host."""
    from . import letter_fonts
    from .tools.lettering import fonts
    from .tools.lettering import web as lettering

    lettering.SETTINGS_FILE = os.path.join(folder, "letter-settings.json")
    lettering.BASE_DIR = BASE_DIR
    fonts.FONTS_DIR = os.path.join(BASE_DIR, "fonts")
    fonts.BUNDLED_DIR = os.path.join(fonts.FONTS_DIR, "bundled")
    letter_fonts.attach()
    os.makedirs(folder, exist_ok=True)
    return lettering


_FONT_ADDONS = {"addons": None, "stamp": None, "fonts": {}}  # type: Dict[str, Any]


def fetched_font_folders(data):
    # type: (str) -> List[str]
    """The families fetched from Google's fonts by the app's server (app/server/src/fontsource.rs):
    each folder of <data>/fonts, in name order."""
    root = os.path.join(data, "fonts")
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return []
    return [os.path.join(root, name) for name in names if os.path.isdir(os.path.join(root, name))]


def addon_fonts():
    # type: () -> Dict[str, str]
    """Display name -> path of the fonts of the add-ons that are on, then of the families fetched
    into <data>/fonts, scanned again when one of their font folders changes."""
    from .tools.lettering import fonts

    addons = _FONT_ADDONS["addons"]
    folders = addons.font_folders() if addons is not None else []
    if addons is not None:
        folders = folders + fetched_font_folders(os.path.dirname(addons.folder))
    stamp = tuple((folder, os.path.getmtime(folder)) for folder in folders if os.path.isdir(folder))
    if stamp != _FONT_ADDONS["stamp"]:
        found = {}  # type: Dict[str, str]
        for folder, _ in stamp:
            fonts._scan(folder, found)
        _FONT_ADDONS["stamp"], _FONT_ADDONS["fonts"] = stamp, found
    return _FONT_ADDONS["fonts"]


def _with_addon_fonts(listing):
    # type: (Dict[str, str]) -> Dict[str, str]
    """The fonts a tool found, then those of the add-ons under names it has not."""
    merged = dict(listing)
    for name, path in addon_fonts().items():
        merged.setdefault(name, path)
    return merged


def hook_addon_fonts(addons):
    """Let Letter and the text tool draw with the fonts of the add-ons that are on. Their copies
    are not edited: as with their folders (attach_lettering, attach_textfix), module values are
    set. Letter's list_fonts() asks its cached scan by a name looked up when it is called, so
    that scan is wrapped; the text tool's list_fonts was imported by name into its web module,
    so it is wrapped there and in its own module. Each is wrapped once."""
    from .tools.lettering import fonts as letter_fonts
    from .tools.textfix import fonts as text_fonts
    from .tools.textfix import web as text_web

    _FONT_ADDONS["addons"], _FONT_ADDONS["stamp"] = addons, None
    if not getattr(letter_fonts._list_fonts_cached, "with_addons", False):
        scan = letter_fonts._list_fonts_cached

        def letter_scan(stamp):
            return _with_addon_fonts(scan(stamp))
        letter_scan.with_addons = True  # type: ignore[attr-defined]
        letter_fonts._list_fonts_cached = letter_scan
    if not getattr(text_fonts.list_fonts, "with_addons", False):
        listing = text_fonts.list_fonts

        def text_list():
            return _with_addon_fonts(listing())
        text_list.with_addons = True  # type: ignore[attr-defined]
        text_fonts.list_fonts = text_list
        text_web.list_fonts = text_list


def attach_textfix(folder):
    """Point the text tool at NyxDiffusion's own address and folders: its settings and presets in
    the data folder, its fonts in fonts/ of NyxDiffusion. As with the anatomy tool, the copy of
    sd-text-fix is not edited; these are module values set before its routes are made by its
    own register() or register_aiohttp(). Returns the tool's web module."""
    from .tools.textfix import fonts
    from .tools.textfix import web as textfix

    textfix.PREFIX = PREFIX + "/text"
    textfix.SETTINGS_FILE = os.path.join(folder, "text-settings.json")
    textfix.PRESETS_FILE = os.path.join(folder, "text-presets.json")
    textfix.BASE_DIR = BASE_DIR
    fonts.FONTS_DIR = os.path.join(BASE_DIR, "fonts")
    fonts.BUNDLED_DIR = os.path.join(fonts.FONTS_DIR, "bundled")
    textfix.POSTS["/find"] = lambda body: find_text_again(textfix, body)
    os.makedirs(folder, exist_ok=True)
    return textfix


def find_text_again(textfix, body):
    # type: (Any, Any) -> Tuple[int, Dict[str, Any]]
    """Look for text on the picture once more (the text tool's /find). A line made of a found area is
    kept as the area's number, so the numbers in `keep` go on meaning what they did, and the new areas
    take the others. `held`: the numbers that are no area of the new search, which no click finds."""
    session, failure = textfix._session_of(body)
    if failure:
        return failure

    def held_area(area):
        area = copy.copy(area)
        area.contains = lambda x, y: False
        return area

    keep = body.get("keep")
    with session.lock:
        before = session.found or []
        kept = sorted({number for number in (keep if isinstance(keep, list) else [])
                       if isinstance(number, int) and 0 <= number < len(before)})
        session.found = None
        new = [(area, textfix.describe(area)) for area in session.find()]
        areas, held = {}, []  # type: Dict[int, Any], List[int]
        for number in kept:
            looks = textfix.describe(before[number])
            same = next((index for index, (_, other) in enumerate(new) if other == looks), None)
            areas[number] = held_area(before[number]) if same is None else new.pop(same)[0]
            if same is None:
                held.append(number)
        number = 0
        while new or number < max(areas, default=-1):
            if number not in areas:
                # With no new area left, the numbers below a kept one stand for nothing.
                empty = not new
                areas[number] = held_area(before[kept[-1]]) if empty else new.pop(0)[0]
                if empty:
                    held.append(number)
            number += 1
        session.found = [areas[number] for number in sorted(areas)]
        session.picked = {}
        found = [textfix.describe(area) for area in session.found]
    return 200, {"found": found, "held": sorted(held)}


def attach_anatomy(folder, repair_params=None):
    """Point the anatomy tool at NyxDiffusion's own address and data folder. The tool is a copy of
    sd-anatomy-fix that is not edited: its address and its settings file are module values,
    set here before its routes are made, so it never shares them with an installed
    sd-anatomy-fix. repair_params: Works.repair_params, how the picture a run is of was made,
    which the tool does not know. Returns the tool's web module."""
    from .tools.anatomy import web as anatomy

    anatomy.PREFIX = PREFIX + "/anatomy"
    anatomy.SETTINGS_FILE = os.path.join(folder, "anatomy-settings.json")
    anatomy.BASE_DIR = BASE_DIR
    anatomy.MODEL_DEFAULTS["count"] = 1  # as every tool here
    # The tool cuts what is written for the model at 4000 characters. Its settings are cleaned as
    # it does, the words are then put back whole.
    if not hasattr(anatomy, "short_model"):
        anatomy.short_model = anatomy.clean_model

        def whole_model(given):
            given = given if isinstance(given, dict) else {}
            whole = dict(anatomy.short_model(given), **{key: str(given.get(key) or "") for key in ("prompt", "background", "negative")})
            if given.get("picture") and anatomy.repair_params:
                whole["params"] = anatomy.repair_params(given)
            return whole

        anatomy.clean_model = whole_model
    anatomy.repair_params = repair_params
    os.makedirs(folder, exist_ok=True)
    return anatomy
