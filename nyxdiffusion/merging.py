"""The Merge station's recipes: two or three checkpoints of one kind made into one, by a share
for the whole model or for each block of its UNet, with LoRAs baked in; and a LoRA taken out of
the difference of two checkpoints.

A recipe (request["merge"], and what is saved):
    {"a": the first checkpoint, "b": the second ("" to bake LoRAs into the first alone),
     "c": the third (add difference only) or "",
     "method": "sum" (A·(1 − r) + B·r) or "difference" (A + (B − C)·r),
     "ratio": r for the whole model, 0..1,
     "blocks": {"BASE": r, "IN00": r, ..., "M00": r, "OUT00": r, ...}, each one given in place of
               the ratio for that block (the A1111 family's names of the blocks),
     "clip": the share of the text encoder taken the same way, 0..1,
     "loras": [{"name": a LoRA's name, "weight": -2..2}, ...] baked into the result, each with
              "made": "2B" or "2.9B" where the user says which Anima it was made for}

Into an Anima model LoRAs are baked and nothing else: two of them are not mixed. Its file holds
the drawing model alone, or the text encoder and the VAE too; those stay as they are.

The model is put together by the host when the pass runs (nothing is written until it is saved);
this file only checks a recipe, tells a weight's block, and writes the note kept beside a file.
Plain Python, nothing of a host.
"""
import json
import os
import re
from typing import Any, Dict, List, Optional

from . import anima_blocks, model_index

METHODS = ("sum", "difference")
MOST_LORAS = 8
LORA_WEIGHT = (-2.0, 2.0)
RANKS = (4, 256)
RANK = 32
MOST_NAME = 80
# A file's name: letters, digits and a few signs, no folder.
NAME = re.compile(r"^[^\\/:*?\"<>|\x00-\x1f]{1,80}$")
# Names Windows keeps for its devices, with any ending.
DEVICES = re.compile(r"^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)", re.I)
SUBFOLDER = "NyxDiffusion"
# The precisions a checkpoint is saved in: torch's name of each, and its bytes a number.
PRECISIONS = {"fp16": ("float16", 2), "bf16": ("bfloat16", 2), "fp32": ("float32", 4)}
MOST_FOLDERS = 200
# The empty weights that mark a checkpoint as a v-prediction one, as ComfyUI and the A1111 family read them.
V_KEYS = {"v_pred", "edm_vpred.sigma_max"}
# The precisions of a file LoRAs can be baked into, as its header names them; the rest are packed.
PLAIN = ("f16", "bf16", "f32", "f64")
# What the drawing model's weights are called in a file: ComfyUI's name, Anima's own, and without any.
DRAWING = ("model.diffusion_model.", "net.", "diffusion_model.")
WORDS = re.compile(r"^(lora_te\d?_|text_encoders?\.|text_encoder_\d\.|te\d?_|clip_[lg]\.)")
BLOCK = re.compile(r"^(?:model\.)?(?:diffusion_model\.)?(input_blocks|middle_block|output_blocks)\.(\d+)\.")


class Refused(ValueError):
    """A recipe that cannot be made: its sentence is shown as it is."""


def block_of(key):
    # type: (str) -> str
    """The block a weight of the UNet belongs to, as the A1111 family's mergers name them: IN00…,
    M00, OUT00…; BASE for the rest (the time and class embeddings, the last layers)."""
    found = BLOCK.match(key)
    if not found:
        return "BASE"
    if found.group(1) == "middle_block":
        return "M00"
    return "%s%02d" % ("IN" if found.group(1) == "input_blocks" else "OUT", int(found.group(2)))


def _order(block):
    # type: (str) -> tuple
    if block == "BASE":
        return (0, 0)
    head = 1 if block.startswith("IN") else 2 if block == "M00" else 3
    return (head, int(re.sub(r"\D", "", block) or 0))


def blocks_of(path):
    # type: (str) -> List[str]
    """The blocks of the UNet of a checkpoint file, in order; [] when its header cannot be read
    or it has no UNet of that kind (models of other families are merged as a whole)."""
    _, shapes = model_index.read_safetensors_shapes(path)
    found = set(block_of(key) for key in shapes if key.startswith("model.diffusion_model."))
    if not any(block != "BASE" for block in found):
        return []
    return sorted(found, key=_order)


def drawing_name(names):
    # type: (Any) -> str
    """What stands before the names of the drawing model's weights in a file; "" for nothing."""
    names = list(names)
    return next((head for head in DRAWING if any(name.startswith(head) for name in names)), "")


def beside_drawing(names):
    # type: (Any) -> List[str]
    """The tensors of a whole checkpoint that are not of its drawing model: its text encoder, its VAE."""
    head = drawing_name(names)
    return [name for name in names if head and not name.startswith(head)]


def reads_words(path):
    # type: (str) -> bool
    """Whether a LoRA's file changes the text encoder too."""
    return any(WORDS.match(name) for name in model_index.read_safetensors_shapes(path)[1])


def about_file(path, ranks=()):
    # type: (str, Any) -> Dict[str, Any]
    """What is said of a checkpoint before a merge: its size, the precision most of its UNet is
    kept in ("" when its header cannot be read), whether it is marked as a v-prediction model
    (None when that cannot be read), and about how large a LoRA taken out of it at
    each rank of `ranks` would be ({rank: bytes}: both halves of each layer at half precision)."""
    kinds = {}  # type: Dict[str, int]
    sizes = dict((rank, 0) for rank in ranks)
    names = set()
    found = list(model_index.read_safetensors_kinds(path))
    head = drawing_name(key for key, _, _ in found)
    for key, kind, shape in found:
        names.add(key)
        unet = key.startswith(head)
        if unet:
            kinds[kind] = kinds.get(kind, 0) + _count(shape)
        if (unet or key.startswith(("conditioner.", "cond_stage_model."))) and len(shape) >= 2 and key.endswith(".weight"):
            inside = _count(shape[1:])
            for rank in sizes:
                sizes[rank] += min(rank, shape[0], inside) * (shape[0] + inside) * 2
    try:
        size = os.path.getsize(path)
    except OSError:
        size = 0
    return {"size": size, "precision": max(sorted(kinds), key=lambda kind: kinds[kind]).lower() if kinds else "",
            "v": bool(names & V_KEYS) if names else None,
            "loraSizes": dict((str(rank), value) for rank, value in sizes.items() if value)}


def _count(shape):
    # type: (Any) -> int
    total = 1
    for side in shape:
        total *= int(side)
    return total


def ratio_of(key, recipe):
    # type: (str, Dict[str, Any]) -> float
    """The share of B (and C) for one weight of the UNet."""
    return float(recipe["blocks"].get(block_of(key), recipe["ratio"]))


def _share(value, label, default=None):
    # type: (Any, str, Optional[float]) -> float
    if value is None and default is not None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or not 0.0 <= value <= 1.0:
        raise Refused("%s is a share from 0 to 1." % label)
    return round(float(value), 4)


def clean(given, models, loras=None):
    # type: (Any, List[str], Optional[List[str]]) -> Dict[str, Any]
    """A recipe checked against the host's checkpoints (and LoRAs); Refused with the reason."""
    if not isinstance(given, dict):
        raise Refused("The recipe of the merge could not be read.")
    method = given.get("method", "sum")
    if method not in METHODS:
        raise Refused("A merge uses a weighted sum or adds a model difference.")
    asked_loras = given.get("loras") or []
    names = {}
    for key, label in (("a", "first"), ("b", "second"), ("c", "third")):
        name = given.get(key) or ""
        if key == "c" and method == "sum":
            name = ""
        if not isinstance(name, str):
            raise Refused("The %s checkpoint could not be read." % label)
        alone = key == "b" and method == "sum" and not name and isinstance(asked_loras, list) and len(asked_loras) > 0
        if (key != "c" or method == "difference") and not alone:
            if not name:
                raise Refused("Choose the %s checkpoint." % label)
            if name not in models:
                raise Refused("The checkpoint %s is not here." % name)
        names[key] = name
    if len(set(name for name in names.values() if name)) < len([name for name in names.values() if name]):
        raise Refused("Choose different checkpoints.")
    blocks = given.get("blocks") or {}
    if not isinstance(blocks, dict) or len(blocks) > 40:
        raise Refused("The block weights could not be read.")
    kept_blocks = {}
    for block, value in blocks.items():
        if not isinstance(block, str) or not re.match(r"^(BASE|M00|IN\d\d|OUT\d\d)$", block):
            raise Refused("There is no block %s." % block)
        kept_blocks[block] = _share(value, "The share of %s" % block)
    found_loras = []
    asked = given.get("loras") or []
    if not isinstance(asked, list) or len(asked) > MOST_LORAS:
        raise Refused("At most %d LoRAs are baked in at once." % MOST_LORAS)
    for one in asked:
        if not isinstance(one, dict) or not isinstance(one.get("name"), str) or not one["name"]:
            raise Refused("A LoRA to bake in could not be read.")
        if loras is not None and one["name"] not in loras:
            raise Refused("The LoRA %s is not here." % one["name"])
        weight = one.get("weight", 1.0)
        if isinstance(weight, bool) or not isinstance(weight, (int, float)) or weight != weight \
                or not LORA_WEIGHT[0] <= weight <= LORA_WEIGHT[1]:
            raise Refused("A LoRA's weight is from %g to %g." % LORA_WEIGHT)
        kept = {"name": one["name"], "weight": round(float(weight), 3)}
        if one.get("made") not in (None, ""):
            if not isinstance(one["made"], str) or one["made"] not in anima_blocks.CHOICES:
                raise Refused("A LoRA is made for Anima 2B or 2.9B.")
            kept["made"] = one["made"]
        found_loras.append(kept)
    return {"a": names["a"], "b": names["b"], "c": names["c"], "method": method,
            "ratio": _share(given.get("ratio"), "The share", 0.5), "blocks": kept_blocks,
            "clip": _share(given.get("clip"), "The share of the text encoder", 0.0), "loras": found_loras}


def clean_name(given):
    # type: (Any) -> str
    """A file name for a saved model, without its extension; Refused when it cannot be one."""
    name = given.strip() if isinstance(given, str) else ""
    if name.lower().endswith(".safetensors"):
        name = name[:-len(".safetensors")].strip()
    if not name or not NAME.match(name) or name.strip(". ") != name or DEVICES.match(name):
        raise Refused("Name the new file using letters, digits, spaces, - and _. No folder path.")
    return name


def taken(path):
    # type: (str) -> bool
    """Whether a model of that name is there: with another ending too, for the two would have one
    description and one preview between them."""
    stem = os.path.splitext(path)[0]
    return any(os.path.exists(stem + ending) for ending in model_index.EXTENSIONS)


def put(part, path):
    # type: (str, str) -> None
    """The written file to its name, never over one that came there meanwhile."""
    if os.path.exists(path):
        raise RuntimeError("A file named %s is there already: nothing was written over it. Give another name." % os.path.basename(path))
    os.replace(part, path)


def clean_precision(given):
    # type: (Any) -> str
    """The precision asked for, "" for that the merge was put together in."""
    if given in (None, ""):
        return ""
    if not isinstance(given, str) or given not in PRECISIONS:
        raise Refused("A checkpoint is saved as fp16, bf16 or fp32.")
    return given


def folders_in(root):
    # type: (str) -> List[str]
    """The folders a file may go to: NyxDiffusion, the root itself ("") and the folders in it,
    three deep, each with `/` between its parts."""
    found = []  # type: List[str]
    for path, inside, _ in os.walk(root):
        inside[:] = sorted((name for name in inside if not name.startswith(".")), key=str.lower)
        below = os.path.relpath(path, root).replace(os.sep, "/")
        if below == ".":
            continue
        if below.count("/") >= 2:
            inside[:] = []
        found.append(below)
        if len(found) >= MOST_FOLDERS:
            break
    return [SUBFOLDER, ""] + sorted((one for one in found if one != SUBFOLDER), key=str.lower)


def clean_folder(given, root):
    # type: (Any, str) -> str
    """A folder of `folders_in(root)`; NyxDiffusion when none is asked for."""
    if given is None:
        return SUBFOLDER
    if not isinstance(given, str) or given not in folders_in(root):
        raise Refused("There is no such folder among those of the models.")
    return given


def in_precision(tensors, precision):
    # type: (Dict[str, Any], str) -> Dict[str, Any]
    """The numbers of a checkpoint in another precision; its VAE stays as it is, for in half
    precision that of SDXL gives black pictures. A weight ComfyUI mixes only as it is written (its
    lazy ones) is mixed by the first .to(), whatever it was asked for, so the kind is asked after.
    Those already of that kind are left to be mixed while the file is written."""
    if not precision:
        return tensors
    import torch

    kind = getattr(torch, PRECISIONS[precision][0])
    wide = (torch.float16, torch.bfloat16, torch.float32, torch.float64)
    return dict((key, value.to("cpu").to(kind) if value.dtype in wide and value.dtype != kind and value.numel() and not key.startswith("first_stage_model.") else value)
                for key, value in tensors.items())


def as_drawn(model, precision=""):
    # type: (Any, str) -> Any
    """A clone of ComfyUI's model that gives its weights for a file with the numbers it draws with.
    ComfyUI itself mixes them for a file in fp16, whatever the model is kept in: the smallest numbers
    of a bf16 model are lost, a file in fp32 has no more in it than the model had, and a layer small
    enough to be mixed as the model was loaded is mixed a second time. In another `precision` than the
    model's they are mixed in full and rounded once."""
    import torch

    from comfy import lora, model_patcher

    asked = getattr(torch, PRECISIONS[precision][0]) if precision else None
    wide = (torch.float16, torch.bfloat16, torch.float32, torch.float64)
    made = model.clone()
    usual = made.patch_weight_to_device

    def weight_of(key, device_to=None, inplace_update=False, return_weight=False, force_cast=False):
        weight, set_func, convert_func = model_patcher.get_key_weight(made.model, key)
        if not return_weight or key not in made.patches or set_func is not None or convert_func is not None or type(weight).__name__ == "QuantizedTensor" or weight.dtype not in wide:
            return usual(key, device_to, inplace_update, return_weight, force_cast)
        before = made.backup.get(key)  # mixed already, as the model was loaded: this is what it was
        kind = asked or weight.dtype
        if kind != weight.dtype:
            mixing = torch.float32
        elif before is not None:
            return weight
        elif made.is_dynamic():
            mixing = getattr(made.model, "manual_cast_dtype", None) or weight.dtype
        else:
            return usual(key, device_to, inplace_update, return_weight, force_cast)
        plain = (weight if before is None else before.weight).to(device=device_to, dtype=mixing, copy=True)
        return lora.calculate_weight(made.patches[key], plain, key, intermediate_dtype=mixing).to(kind)

    made.patch_weight_to_device = weight_of
    return made


def mixed_encoder(clip, precision=""):
    # type: (Any, str) -> Any
    """The text encoder with its weights mixed before ComfyUI puts them under a checkpoint's names:
    for SDXL it joins and turns some, which its lazy weights do not bear (an error, or the weight
    from before the merge)."""
    clip = clip.clone()
    if hasattr(clip, "patcher"):
        clip.patcher = as_drawn(clip.patcher, precision)
    plain = clip.state_dict_for_saving
    clip.state_dict_for_saving = lambda: dict((key, value.to("cpu") if hasattr(value, "to") else value) for key, value in plain().items())
    return clip


def clean_rank(given):
    # type: (Any) -> int
    if given is None:
        return RANK
    if isinstance(given, bool) or not isinstance(given, int) or not RANKS[0] <= given <= RANKS[1]:
        raise Refused("The rank of the LoRA is from %d to %d." % RANKS)
    return given


def _short(name):
    # type: (str) -> str
    return re.sub(r"\.(safetensors|ckpt|sft)$", "", name.replace("\\", "/").rsplit("/", 1)[-1], flags=re.I)


def short(recipe):
    # type: (Dict[str, Any]) -> str
    """A merge in a few words, for the parameters text of a picture made on one that was not
    saved (ui/src/lib/merge.ts says the same)."""
    share = int(round(recipe["ratio"] * 100))
    a, b, c = _short(recipe["a"]), _short(recipe["b"]), _short(recipe["c"])
    said = [a if not recipe["b"] else "%s %d%% + %s %d%%" % (a, 100 - share, b, share) if recipe["method"] == "sum"
            else "%s + %d%% (%s - %s)" % (a, share, b, c)]
    if recipe["b"] and recipe["blocks"]:
        said.append("By blocks")
    if recipe["b"] and recipe["clip"]:
        said.append("Text encoder: %d%%" % int(round(recipe["clip"] * 100)))
    if recipe["loras"]:
        said.append("LoRAs baked in: " + ", ".join("%s %g" % (one["name"], one["weight"]) for one in recipe["loras"]))
    return "; ".join(said)


def describe(recipe):
    # type: (Dict[str, Any]) -> str
    """One sentence of how a merge was made, for the note beside its file and for the page."""
    share = int(round(recipe["ratio"] * 100))
    a, b, c = _short(recipe["a"]), _short(recipe["b"]), _short(recipe["c"])
    if not recipe["b"]:
        said = a
    elif recipe["method"] == "sum":
        said = "%s at %d%% and %s at %d%%" % (a, 100 - share, b, share)
    else:
        said = "%s with %d%% of the difference of %s and %s added" % (a, share, b, c)
    if recipe["blocks"]:
        said += ", other shares for %d blocks" % len(recipe["blocks"])
    if recipe["b"] and recipe["clip"]:
        said += ", the text encoder at %d%%" % int(round(recipe["clip"] * 100))
    elif recipe["b"]:
        said += ", the text encoder of %s" % a
    if recipe["loras"]:
        said += "; LoRAs baked in: " + ", ".join("%s at %g" % (one["name"], one["weight"]) for one in recipe["loras"])
    return "Made in NyxDiffusion's Merge: " + said + "."


def note(recipe, sources):
    # type: (Dict[str, Any], Dict[str, str]) -> Dict[str, Any]
    """The NAME.json written beside a saved checkpoint, in the shape the A1111 family's model
    pages read (description, notes), with the recipe and the files' sha256 kept for later."""
    return {"description": describe(recipe), "notes": describe(recipe),
            "nyxdiffusion": {"merge": recipe, "sources": sources}}


def metadata(recipe):
    # type: (Dict[str, Any]) -> Dict[str, str]
    """What goes into the safetensors header: the A1111 family's sd_merge_recipe and NyxDiffusion's."""
    return {"sd_merge_recipe": json.dumps({"type": "nyxdiffusion-merge", "description": describe(recipe), "recipe": recipe}),
            "nyxdiffusion.merge": json.dumps(recipe)}


def extracted_note(tuned, base, rank):
    # type: (str, str, int) -> Dict[str, Any]
    said = "Extracted in NyxDiffusion's Merge: the difference between %s and %s, rank %d." % (_short(tuned), _short(base), rank)
    return {"description": said, "notes": said, "preferred weight": 1.0,
            "nyxdiffusion": {"extracted": {"tuned": tuned, "base": base, "rank": rank}}}
