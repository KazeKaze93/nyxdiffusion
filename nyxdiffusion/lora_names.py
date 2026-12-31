"""What a LoRA file is called by in a prompt, <lora:NAME:WEIGHT>.

Its file's name without folder and ending, as in the A1111 family. Where several files of the
folders share one, the first keeps it, so that words written before mean the file they always
meant, and each of the others is called by its folder too: <lora:style/ink:1>, <lora:./ink:1> for
one in no folder. app/server/src/lora_names.rs finds a name the same way.

After the name a tag says what AUTOMATIC1111, Forge and reForge read there (reForge's
extra_networks_lora.py), in this order or by name:

    <lora:NAME:0.8>             the text encoder and the model at 0.8
    <lora:NAME:0:1>             the text encoder at 0, the model at 1; also te=0, unet=1
    <lora:NAME:1:1:16>          16 of the LoRA's ranks alone; also dyn=16. AUTOMATIC1111 does so; Forge
                                and reForge read it and change nothing
    <lyco:NAME:0.8>             the same as lora

Here also lbw= (nyxdiffusion.lora_blocks) and a weight over the steps (nyxdiffusion.lora_steps).
What else stands in a tag is not used, and is said (unread()).
"""
import math
import os
import re
from typing import Any, Dict, Iterable, List, Mapping, NamedTuple, Optional, Tuple

# The name, and all that is after it with the colon before each part.
LORA_TAG = re.compile(r"<(?:lora|lyco):([^:>]+)((?::[^:>]*)*)>", re.IGNORECASE)
# The A1111 family's other tag of a network: there are no hypernetworks here.
HYPERNET = re.compile(r"<hypernet:([^:>]*)[^>]*>", re.IGNORECASE)


class Weight(float):
    """What a LoRA weighs on the model, a plain number; .te what it weighs on the text encoder, .rank how many of
    its ranks are used (None: all)."""

    te = 1.0
    rank = None  # type: Optional[int]

    def __new__(cls, model, te=None, rank=None):
        # type: (float, Optional[float], Optional[int]) -> Weight
        made = float.__new__(cls, model)
        made.te = float(model if te is None else te)
        made.rank = rank
        return made


class Said(NamedTuple):
    """The parts of a tag after its name, as written; "" for one that is not there."""
    te: str
    unet: str
    rank: str
    unread: List[str]


def said(rest):
    # type: (Optional[str]) -> Said
    """What a tag says after its name (LORA_TAG's second group)."""
    placed, named_, unread_ = [], {}, []  # type: List[str], Dict[str, str], List[str]
    for part in (rest or "").split(":")[1:]:
        key, equals, value = part.partition("=")
        key = key.strip().lower()
        if not equals:
            placed.append(part.strip())
        elif key in ("te", "unet", "dyn"):
            named_[key] = value.strip()
        elif key != "lbw":
            unread_.append(part.strip())
    placed += [""] * (3 - len(placed))
    te = named_.get("te", placed[0])
    return Said(te, named_.get("unet", placed[1]) or te, named_.get("dyn", placed[2]), unread_ + placed[3:])


def number(text):
    # type: (str) -> Optional[float]
    """A weight as written; None for one that is no number."""
    try:
        value = float(text)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _rank(text):
    # type: (str) -> Optional[int]
    return int(text) if re.match(r"^\d+$", text) and int(text) > 0 else None


def weight_of(rest):
    # type: (Optional[str]) -> Weight
    """What a tag weighs. None written, or one that is no number, counts as 1."""
    told = said(rest)
    te, unet = [1.0 if number(one) is None else number(one) for one in (told.te, told.unet)]
    return Weight(unet, te, _rank(told.rank))


def with_weight(rest, weight):
    # type: (Optional[str], float) -> str
    """What is after a tag's name with another weight: the model's alone where the tag gives the text encoder one of
    its own, else both. The ranks and the blocks stay; a weight over the steps goes."""
    told = said(rest)
    own = told.te != told.unet and number(told.te) is not None
    blocks = [part.strip() for part in (rest or "").split(":")[1:] if re.match(r"\s*lbw\s*=", part, re.IGNORECASE)]
    return ":" + ":".join(([told.te] if own else []) + ["%g" % weight] + (["dyn=" + told.rank] if told.rank else []) + blocks)


def fewer_ranks(state, rank):
    # type: (Dict[str, Any], Optional[int]) -> Dict[str, Any]
    """A LoRA file's tensors with the first `rank` ranks of each layer alone, at the scale the whole layer had
    (AUTOMATIC1111's dyn_dim)."""
    if not rank:
        return state
    made = dict(state)
    for down_name, up_name in (("lora_down", "lora_up"), ("lora_A", "lora_B")):
        for key, down in state.items():
            up_key = key.replace("." + down_name + ".", "." + up_name + ".")
            up = state.get(up_key) if up_key != key else None
            if up is None or down.shape[0] <= rank or up.shape[1] != down.shape[0] \
                    or key.replace("." + down_name + ".", ".lora_mid.") in state:  # a middle layer: whole, as there
                continue
            made[key], made[up_key] = down[:rank], up[:, :rank]
            alpha = key.split("." + down_name + ".", 1)[0] + ".alpha"
            if alpha in state:
                made[alpha] = state[alpha] * (rank / float(down.shape[0]))
    return made


def unread(text):
    # type: (Optional[str]) -> List[str]
    """What of the network tags of a text is not used, in sentences for the page."""
    found, seen = [], set()  # type: List[str], set
    for tag in LORA_TAG.finditer(text or ""):
        name, told = tag.group(1).strip(), said(tag.group(2))
        for part in told.unread:
            found.append("The LoRA %s: %s in its tag is not used here." % (name, part))
        for part in (told.te, told.unet):
            if part and "@" not in part and number(part) is None:
                found.append("The LoRA %s: its weight %s is not a number, so 1 was used." % (name, part))
        if told.rank and _rank(told.rank) is None:
            found.append("The LoRA %s: %s in its tag is not used here." % (name, "dyn=" + told.rank))
        if name.lower() in seen:
            found.append("The LoRA %s is in the prompt more than once: the first one was used." % name)
        seen.add(name.lower())
    found += ["Hypernetworks do not work here: %s was left out." % (tag.group(1).strip() or "?") for tag in HYPERNET.finditer(text or "")]
    return list(dict.fromkeys(found))


def short(name):
    # type: (str) -> str
    """A file's name without its folder and ending."""
    return os.path.splitext(name.replace("\\", "/").rsplit("/", 1)[-1])[0]


def named(files):
    # type: (Iterable[str]) -> Dict[str, str]
    """{name: file} of the files, given from their folder in the order the host has them."""
    made, taken = {}, set()  # type: Dict[str, str], set
    for file in files:
        path = file.replace("\\", "/")
        whole = path if "/" in path else "./" + path
        name = next((one for one in (short(path), os.path.splitext(whole)[0], whole) if one.lower() not in taken), None)
        if name is not None:
            taken.add(name.lower())
            made[name] = file
    return made


def shared(table):
    # type: (Mapping[str, str]) -> Dict[str, str]
    """Of named(): those whose file's name another file has too, their files with "/" between."""
    count = {}  # type: Dict[str, int]
    for file in table.values():
        count[short(file).lower()] = count.get(short(file).lower(), 0) + 1
    return dict((name, file.replace("\\", "/")) for name, file in table.items() if count[short(file).lower()] > 1)


def find(name, names, files):
    # type: (str, Iterable[str], Mapping[str, str]) -> Optional[str]
    """The one of `names` that a tag's name means, None for none. `files`: shared(). A name with a
    folder is the file there, or the only one of that name wherever it lies now; never one of
    several that lies elsewhere."""
    wanted = name.strip().replace("\\", "/").lower()
    listed = list(names)  # type: List[str]
    found = next((one for one in listed if one.lower() == wanted), None)
    if found is not None or "/" not in wanted:
        return found
    path = wanted[2:] if wanted.startswith("./") else wanted
    for one, file in files.items():
        if path in (file.lower(), os.path.splitext(file.lower())[0]):
            return one
    last = path.rsplit("/", 1)[-1]
    alike = [one for one in listed if one.replace("\\", "/").rsplit("/", 1)[-1].lower() in (last, short(last))]
    return alike[0] if len(alike) == 1 else None


def called(file, names, files):
    # type: (str, Iterable[str], Mapping[str, str]) -> Optional[str]
    """What to write in a prompt for a file a graph names: this host's name of it; with its folder when it is not
    here and several others of its name are, for the short name would be one of those; else None."""
    found = find(file, names, files)
    if found is not None or "/" not in file.replace("\\", "/") or not any(short(one).lower() == short(file).lower() for one in files):
        return found
    return os.path.splitext(file.replace("\\", "/"))[0]


def file_of(name, files):
    # type: (str, Iterable[str]) -> Optional[str]
    """The file a tag's name means, of all the files of the folders."""
    table = named(files)
    found = find(name, table, dict((one, file.replace("\\", "/")) for one, file in table.items()))
    return table[found] if found is not None else None


def name_of(file, files):
    # type: (str, Iterable[str]) -> str
    """What a file of the folders is called by."""
    return next((name for name, one in named(files).items() if one == file), short(file))


def split_loras(prompt):
    # type: (str) -> Tuple[str, List[Tuple[str, Weight]]]
    """A prompt with the <lora:NAME:WEIGHT> tags of the A1111 family taken out of it, and the
    tags as (name, Weight), each name once. ComfyUI does not read such tags; the host loads
    the LoRAs they name. A tag with no weight, or one that is no number, counts as 1."""
    found = []  # type: List[Tuple[str, Weight]]

    def take(match):
        name = match.group(1).strip()
        if name and name.lower() not in [known.lower() for known, _ in found]:
            found.append((name, weight_of(match.group(2))))
        return ""

    text = HYPERNET.sub("", LORA_TAG.sub(take, prompt or ""))
    # The commas the tags stood between are left behind: one comma between two tags is enough.
    text = re.sub(r"[ \t]*,(?:[ \t]*,)+", ",", text)
    text = re.sub(r"^[\s,]+|[\s,]+$", "", text)
    return text, found
