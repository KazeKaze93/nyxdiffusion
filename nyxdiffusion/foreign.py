"""How other programs write down how a picture was made: SwarmUI, Fooocus, InvokeAI and NovelAI, and
the keys of the A1111 family's line past the plain ones. Each is read by what its own source writes
(SwarmUI's T2IParamInput.GenFullMetadataObject, Fooocus' modules/meta_parser.py, InvokeAI's
CoreMetadataInvocation, NovelAI's novelai-image-metadata) into the words, settings and LoRAs
file_read.py gives. app/server/src/foreign.rs is the same reading: the two are changed together.

What has no setting here goes to "other", under the name the program gives it: said, not used.
Settings past those of the A1111 line: "variation" and "subseed"; "noise", {"source", "ensd"}, how the
A1111 family drew the noise; "options", the sampling options here that are settings of reForge; "hires", {"scale", "denoise", "upscaler", "steps"}; "denoise", the
strength of a picture made from another one, which the file does not hold.
"notes": what the page says beside them, by name: "two_texts", "compel"."""
import gzip
import json
import re
import zlib
from typing import Any, Dict, List, Optional, Tuple

# The most a hidden text may be once unpacked.
MAX_HIDDEN = 8 * 1024 * 1024
WHOLE = re.compile(r"^-?[0-9]{1,20}$")
REAL = re.compile(r"^-?[0-9]{1,20}(\.[0-9]{1,20})?$")
SIZE = re.compile(r"^\(?\s*([0-9]{1,5})\s*[x,]\s*([0-9]{1,5})\s*\)?\Z")
# The versions A1111, Forge and reForge write: "v1.10.1", "f2.0.1v1.10.1-previous-…", "v2.0.0-93-g…", "neo".
A1111_VERSION = re.compile(r"^([fv][0-9]+\.[0-9]|neo)")
SEED_MOST = 2 ** 64 - 1


def whole(value):
    # type: (Any) -> Optional[int]
    """A whole number, written as one or as text."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if -2 ** 63 <= value < 2 ** 64 else None
    if isinstance(value, float):
        return int(value) if value == value and abs(value) < 2 ** 53 and value == int(value) else None
    return whole(int(value)) if isinstance(value, str) and WHOLE.match(value.strip()) else None


def real(value):
    # type: (Any) -> Optional[float]
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if value == value and abs(value) < 1e30 else None
    return float(value) if isinstance(value, str) and REAL.match(value.strip()) else None


def shown(value):
    # type: (Any) -> str
    """A value as the window shows it."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (list, tuple)):
        return ", ".join(shown(one) for one in value)
    if isinstance(value, dict):
        for key in ("name", "model_name", "image_name"):
            if isinstance(value.get(key), str):
                return value[key]
        return ", ".join("%s: %s" % (key, shown(one)) for key, one in value.items())
    return str(value)


def _file(name):
    # type: (str) -> Tuple[str, str]
    """(the name of a file without its folder and .safetensors, the whole of it)."""
    path = name.replace("\\", "/")
    return re.sub(r"\.safetensors$", "", path.split("/")[-1]), path


def _lora(name, weight, te=None):
    # type: (str, Optional[float], Optional[float]) -> Dict[str, Any]
    short, path = _file(name)
    made = {"name": short, "weight": 1.0 if weight is None else weight}  # type: Dict[str, Any]
    if te is not None and te != made["weight"]:
        made["te"] = te
    if "/" in path:
        made["file"] = path  # its folder tells two of one name apart
    return made


# --------------------------------------------------------------------- weights in the words

def _number(value):
    # type: (float) -> str
    return ("%.3f" % value).rstrip("0").rstrip(".")


def _written(parts, weight=1.0):
    # type: (List[Any], float) -> str
    """Parts of a text as this program reads them: a letter run, or (parts, weight)."""
    while len(parts) == 1 and not isinstance(parts[0], str):  # {{a}}: one weight, not two
        weight *= parts[0][1]
        parts = parts[0][0]
    text = "".join(part if isinstance(part, str) else _written(*part) for part in parts)
    if _number(weight) == "1" or not text.strip():
        return text
    return "(%s:%s)" % (text, _number(weight))


DEEPEST = 60  # brackets in brackets; a deeper one is a letter
BRACKET = {"(": "\\(", ")": "\\)", "[": "\\[", "]": "\\]"}
NUMBERED = re.compile(r"-?[0-9]{1,6}(\.[0-9]{1,6})?::")


def nai_words(text):
    # type: (str) -> str
    """NovelAI's weights as (words:weight): {a} is 1.05 times stronger, [a] as much weaker,
    1.3::a:: by the number, up to the next :: ; round brackets are letters there."""
    groups = [("", [], 1.0)]  # type: List[Tuple[str, List[Any], float]]

    def close():
        _, parts, weight = groups.pop()
        groups[-1][1].append((parts, weight))

    at = 0
    while at < len(text):
        letter = text[at]
        numbered = NUMBERED.match(text, at) if letter in "-0123456789" and (at == 0 or text[at - 1] not in "0123456789.") else None
        if numbered or text.startswith("::", at):
            if any(kind == "::" for kind, _, _ in groups):
                while groups[-1][0] != "::":
                    close()
                close()
            elif not numbered:
                groups[-1][1].append("::")
            if numbered and len(groups) <= DEEPEST:
                groups.append(("::", [], float(numbered.group(0)[:-2])))
            at += len(numbered.group(0)) if numbered else 2
            continue
        if letter in "{[" and len(groups) <= DEEPEST:
            groups.append((letter, [], 1.05 if letter == "{" else 1 / 1.05))
        elif letter in "}]" and groups[-1][0] == ("{" if letter == "}" else "["):
            close()
        else:
            groups[-1][1].append(BRACKET.get(letter, letter))
        at += 1
    while len(groups) > 1:
        close()
    return _written(groups[0][1] + [""])


COMPEL_CALL = re.compile(r"\)\s*\.(and|blend|swap)\(|\"\s*\)?\s*\.(swap|blend|and)\(")
COMPEL_WEIGHT = re.compile(r"\+{1,20}|-{1,20}(?=[\s,.)]|$)|[0-9]{1,6}(?:\.[0-9]{1,6})?(?=[\s,.)]|$)")
COMPEL_WORD = re.compile(r"(\+{1,20}|-{1,20})(?=[\s,)]|$)")


def _compel_weight(sign):
    # type: (str) -> float
    return 1.1 ** len(sign) if sign[0] == "+" else 0.9 ** len(sign) if sign[0] == "-" else float(sign)


def compel_words(text):
    # type: (str) -> Tuple[str, bool]
    """InvokeAI's weights as (words:weight), and whether all of it could be: word++ and (some words)1.3.
    Brackets without a weight only group there. .and(), .blend() and .swap() are left as written."""
    text = re.sub(r"<([^<>\s:]{1,200})>", r"embedding:\1", text)  # its own way to name an embedding
    if COMPEL_CALL.search(text):
        return text, False
    groups = [[]]  # type: List[List[Any]]
    at, word = 0, 0  # word: where in the open group the last word begins
    while at < len(text):
        letter = text[at]
        if letter == "\\" and at + 1 < len(text):
            groups[-1].append(text[at:at + 2])
            at += 2
            continue
        if letter == "(" and len(groups) <= DEEPEST:
            groups.append([])
            at, word = at + 1, 0
            continue
        if letter == ")" and len(groups) > 1:
            parts = groups.pop()
            said = COMPEL_WEIGHT.match(text, at + 1)
            groups[-1].append((parts + [""], _compel_weight(said.group(0)) if said else 1.0))
            at = said.end() if said else at + 1
            word = len(groups[-1])
            continue
        said = COMPEL_WORD.match(text, at) if letter in "+-" and len(groups[-1]) > word else None
        if said:
            taken = groups[-1][word:]
            del groups[-1][word:]
            groups[-1].append((taken + [""], _compel_weight(said.group(0))))
            at, word = said.end(), len(groups[-1])
            continue
        groups[-1].append(BRACKET.get(letter, letter))
        at += 1
        if letter.isspace() or letter == ",":
            word = len(groups[-1])
    while len(groups) > 1:  # a bracket never closed is a letter
        parts = groups.pop()
        groups[-1].extend(["\\("] + parts)
    return _written(groups[0] + [""]), True


# --------------------------------------------------------------------- the programs

def _made(name):
    # type: (str) -> Dict[str, Any]
    return {"format": name, "words": None, "negative": None, "settings": {}, "loras": [], "other": [], "notes": []}


def _put(settings, key, value):
    # type: (Dict[str, Any], str, Any) -> None
    if value is not None and value != "":
        settings[key] = value


def _seed(value):
    # type: (Any) -> Optional[int]
    found = whole(value)
    return found if found is not None and 0 <= found <= SEED_MOST else None


def _text(value):
    # type: (Any) -> Optional[str]
    return value.strip() if isinstance(value, str) else None


def _rest(found, given, used):
    # type: (Dict[str, Any], Dict[str, Any], Any) -> None
    for key, value in given.items():
        if key not in used and value is not None and shown(value) != "":
            found["other"].append({"key": key, "value": shown(value)})


def _listed(value):
    # type: (Any) -> List[Any]
    if isinstance(value, str):
        return [part.strip() for part in value.split(",")] if value.strip() else []
    return value if isinstance(value, list) else []


# SwarmUI's words for one part of the pass or of the picture, not for all of it.
SWARM_PART = re.compile(r"<(segment|object|region|clear|refiner|base|video|videoswap|extend|edit)[:>]")


def swarm(given, size):
    # type: (Dict[str, Any], Tuple[int, int]) -> Dict[str, Any]
    found = _made("swarmui")
    settings = found["settings"]
    used = {"prompt", "negativeprompt"}

    def take(key):
        used.add(key)
        return given.get(key)

    words = _text(given.get("prompt")) or ""
    part = SWARM_PART.search(words)
    if part:
        found["other"].append({"key": "prompt", "value": words[part.start():]})
        words = words[:part.start()].strip()
    found["words"], found["negative"] = words, _text(given.get("negativeprompt")) or ""
    raw = SIZE.match(given["rawresolution"]) if isinstance(given.get("rawresolution"), str) else None
    sided = whole(given.get("sidelength")) is not None and str(given.get("aspectratio") or "Custom") != "Custom"
    width, height = whole(given.get("width")), whole(given.get("height"))
    if raw:
        used.add("rawresolution")
        width, height = int(raw.group(1)), int(raw.group(2))
    elif sided or width is None or height is None:
        # Worked out by its own table of shapes: the picture says it, unless it was enlarged since.
        width, height = size if (real(given.get("refinerupscale")) or 1.0) == 1.0 else (None, None)
    if width and height:
        used.update(("width", "height"))
        settings.update(width=width, height=height)
    _put(settings, "steps", whole(take("steps")))
    _put(settings, "cfg", real(take("cfgscale")))
    _put(settings, "guidance", real(take("fluxguidancescale")))
    _put(settings, "seed", _seed(take("seed")))
    _put(settings, "sampler", _text(take("sampler")))
    _put(settings, "scheduler", _text(take("scheduler")))
    _put(settings, "model", _text(take("model")))
    if _text(given.get("vae")) not in (None, "", "None", "Automatic"):
        settings["vae"] = _file(_text(take("vae")) or "")[1].split("/")[-1]
    stop = whole(given.get("clipstopatlayer"))
    if stop:
        used.add("clipstopatlayer")
        settings["clipSkip"] = abs(stop)
    strength, other = real(given.get("variationseedstrength")), _seed(given.get("variationseed"))
    if strength and other is not None:
        used.update(("variationseed", "variationseedstrength"))
        settings.update(variation=strength, subseed=other)
    _put(settings, "denoise", real(take("initimagecreativity")))
    scale, share = real(given.get("refinerupscale")), real(given.get("refinercontrolpercentage"))
    if scale and scale > 1 and share and _text(given.get("refinermodel")) in (None, "", "(Use Base)"):
        method = _text(given.get("refinerupscalemethod")) or ""
        used.update(("refinerupscale", "refinercontrolpercentage", "refinerupscalemethod", "refinermodel"))
        settings["hires"] = {"scale": scale, "denoise": share, "upscaler": re.sub(r"^(model|pixel)-", "", method), "steps": 0}
    names, weights, tencs = (_listed(given.get(key)) for key in ("loras", "loraweights", "loratencweights"))
    places = [whole(one) or 0 for one in _listed(given.get("lorasectionconfinement"))]
    if not any(place > 0 for place in places):  # one for a part of the picture stays with what is not used
        used.update(("loras", "loraweights", "loratencweights", "lorasectionconfinement"))
        for number, name in enumerate(names):
            if isinstance(name, str) and name:
                weight = real(weights[number]) if number < len(weights) else None
                found["loras"].append(_lora(name, weight, real(tencs[number]) if number < len(tencs) else None))
    _rest(found, given, used)
    return found


def fooocus(given, size):
    # type: (Dict[str, Any], Tuple[int, int]) -> Dict[str, Any]
    found = _made("fooocus")
    settings = found["settings"]
    used = {"full_prompt", "full_negative_prompt", "steps", "guidance_scale", "seed", "sampler", "scheduler", "base_model", "base_model_hash", "clip_skip", "resolution", "loras", "metadata_scheme"}
    for side, whole_of, typed in (("words", "full_prompt", "prompt"), ("negative", "full_negative_prompt", "negative_prompt")):
        # What the model was given: the words as typed with those of its styles.
        parts = [one for one in given.get(whole_of) or [] if isinstance(one, str) and one.strip()] if isinstance(given.get(whole_of), list) else []
        found[side] = ", ".join(parts) or _text(given.get(typed)) or ""
        if found[side] == (_text(given.get(typed)) or ""):
            used.add(typed)
    raw = SIZE.match(given["resolution"]) if isinstance(given.get("resolution"), str) else None
    if raw:
        settings.update(width=int(raw.group(1)), height=int(raw.group(2)))
    _put(settings, "steps", whole(given.get("steps")))
    _put(settings, "cfg", real(given.get("guidance_scale")))
    _put(settings, "seed", _seed(given.get("seed")))
    _put(settings, "sampler", _text(given.get("sampler")))
    _put(settings, "scheduler", _text(given.get("scheduler")))
    _put(settings, "model", _text(given.get("base_model")))
    _put(settings, "clipSkip", whole(given.get("clip_skip")))
    if _text(given.get("vae")) not in (None, "", "Default (model)"):
        used.add("vae")
        settings["vae"] = _text(given["vae"])
    code = _text(given.get("base_model_hash"))
    if code:
        found["other"].append({"key": "Model hash", "value": code})
    combined = re.compile(r"^lora_combined_[0-9]+$")
    for one in given.get("loras") or [] if isinstance(given.get("loras"), list) else []:
        if isinstance(one, list) and len(one) > 1 and isinstance(one[0], str) and one[0] not in ("", "None"):
            found["loras"].append(_lora(one[0], real(one[1])))
    for key, value in given.items():
        if combined.match(key):
            used.add(key)
            name, _, weight = str(value).rpartition(" : ")
            if not given.get("loras") and name and name != "None":
                found["loras"].append(_lora(name, real(weight)))
    _rest(found, given, used)
    return found


# InvokeAI's schedulers that are named otherwise; "_k" at the end is Karras' schedule.
INVOKE_SAMPLERS = {"euler_a": "euler_ancestral", "kdpm_2": "dpm_2", "kdpm_2_a": "dpm_2_ancestral", "unipc": "uni_pc"}


def _invoke_name(value):
    # type: (Any) -> Optional[str]
    """A model's name: {"name"} now, {"model_name"} before InvokeAI 4."""
    if isinstance(value, dict):
        return _text(value.get("name")) or _text(value.get("model_name")) or None
    return _text(value) or None


def invoke(given, size):
    # type: (Dict[str, Any], Tuple[int, int]) -> Dict[str, Any]
    found = _made("invokeai")
    settings = found["settings"]
    used = {"positive_prompt", "negative_prompt", "positive_style_prompt", "negative_style_prompt", "width", "height", "steps",
            "seed", "scheduler", "model", "vae", "loras", "strength", "guidance", "metadata_version"}
    for side, key, style in (("words", "positive_prompt", "positive_style_prompt"), ("negative", "negative_prompt", "negative_style_prompt")):
        words, two = _text(given.get(key)), _text(given.get(style)) or ""
        if words is None:
            continue
        words, all_of_it = compel_words(words)
        if not all_of_it and "compel" not in found["notes"]:
            found["notes"].append("compel")
        if two and two != _text(given.get(key)):
            words = ", ".join(part for part in (words, compel_words(two)[0]) if part)
            if "two_texts" not in found["notes"]:
                found["notes"].append("two_texts")
        found[side] = words
    for key in ("width", "height", "steps"):
        value = whole(given.get(key))
        if value and value > 0:
            settings[key] = value
    cfg = real(given.get("cfg_scale"))
    if cfg is not None:
        used.add("cfg_scale")
        settings["cfg"] = cfg
    _put(settings, "guidance", real(given.get("guidance")))
    _put(settings, "seed", _seed(given.get("seed")))
    sampler = _text(given.get("scheduler"))
    if sampler:
        karras = sampler.endswith("_k")
        name = sampler[:-2] if karras else sampler
        settings["sampler"] = INVOKE_SAMPLERS.get(name, name)
        if karras:  # else diffusers' own spacing, which no schedule here is for certain
            settings["scheduler"] = "karras"
    _put(settings, "model", _invoke_name(given.get("model")))
    _put(settings, "vae", _invoke_name(given.get("vae")))
    skip = whole(given.get("clip_skip"))
    if skip is not None and skip >= 0:
        used.add("clip_skip")
        if skip:
            settings["clipSkip"] = skip + 1  # how many are left out there, which one is read here
    _put(settings, "denoise", real(given.get("strength")))
    for one in given.get("loras") or [] if isinstance(given.get("loras"), list) else []:
        name = _invoke_name(one.get("model") or one.get("lora")) if isinstance(one, dict) else None
        if name:
            found["loras"].append(_lora(name, real(one.get("weight"))))
    _rest(found, given, used)
    return found


def novelai(texts, size):
    # type: (Dict[str, Any], Tuple[int, int]) -> Optional[Dict[str, Any]]
    given = _object(texts["Comment"]) if isinstance(texts.get("Comment"), str) else texts.get("Comment")
    if not isinstance(given, dict) or not ("uc" in given or "prompt" in given):
        return None
    found = _made("novelai")
    settings = found["settings"]
    used = {"prompt", "uc", "width", "height", "steps", "scale", "seed", "sampler", "noise_schedule", "strength", "v4_prompt", "v4_negative_prompt", "signed_hash", "n_samples"}

    def caption(key):
        block = given.get(key)
        block = block.get("caption") if isinstance(block, dict) else None
        return block if isinstance(block, dict) else {}

    for side, plain, block in (("words", "prompt", "v4_prompt"), ("negative", "uc", "v4_negative_prompt")):
        said = _text(given.get(plain))
        if said is None and side == "words":
            said = _text(texts.get("Description"))
        found[side] = nai_words(_text(caption(block).get("base_caption")) or said or "")
        chars = caption(block).get("char_captions")
        for number, one in enumerate(chars if isinstance(chars, list) else []):
            text = _text(one.get("char_caption")) if isinstance(one, dict) else None
            if text:
                found["other"].append({"key": "%s, character %d" % ("prompt" if side == "words" else "negative", number + 1), "value": nai_words(text)})
    for key in ("width", "height", "steps"):
        value = whole(given.get(key))
        if value and value > 0:
            settings[key] = value
    _put(settings, "cfg", real(given.get("scale")))
    _put(settings, "seed", _seed(given.get("seed")))
    sampler = _text(given.get("sampler"))
    if sampler:
        settings["sampler"] = re.sub(r"_v3$", "", re.sub(r"^k_", "", sampler))
    schedule = _text(given.get("noise_schedule"))
    if schedule:
        settings["scheduler"] = "normal" if schedule == "native" else schedule
    _put(settings, "model", _text(texts.get("Source")))
    _put(settings, "denoise", real(given.get("strength")))
    _rest(found, given, used)
    return found


def read(texts, text, size):
    # type: (Dict[str, Any], str, Tuple[int, int]) -> Optional[Dict[str, Any]]
    """What the texts of a file say when one of these programs wrote it, else None. `text`: the one the
    A1111 family's would be in (PNG "parameters", or the comment in the EXIF)."""
    try:
        return _read(texts, text, size)
    except RecursionError:  # lists in lists without end
        return None


def _read(texts, text, size):
    # type: (Dict[str, Any], str, Tuple[int, int]) -> Optional[Dict[str, Any]]
    found, raw = None, text
    if text.lstrip().startswith("{"):
        given = _object(text)
        if given is not None and isinstance(given.get("sui_image_params"), dict):
            found = swarm(given["sui_image_params"], size)
        elif given is not None and "base_model" in given and ("guidance_scale" in given or "full_prompt" in given):
            found = fooocus(given, size)
    elif not text.strip():
        invoked = texts.get("invokeai_metadata")
        given = _object(invoked) if isinstance(invoked, str) else None
        if given is not None:
            found, raw = invoke(given, size), invoked
        elif str(texts.get("Software") or "").strip() == "NovelAI":
            found = novelai(texts, size)
            raw = str(texts.get("hidden") or texts.get("Comment"))
    if found is not None:
        found["raw"] = raw
    return found


def _object(text):
    # type: (str) -> Optional[Dict[str, Any]]
    try:
        found = json.loads(text, parse_constant=lambda _name: None) if len(text) <= MAX_HIDDEN else None
    except (ValueError, RecursionError):
        return None
    return found if isinstance(found, dict) else None


# --------------------------------------------------------------------- the A1111 family's line

def a1111(params, other):
    # type: (Dict[str, Any], List[Dict[str, str]]) -> Dict[str, Any]
    """The rest of the A1111 family's line: `params` as read_parameters gives them, with what of
    `other` has a setting here put in and taken out of `other`. {"format", "loras"}: Fooocus writes
    such a line too, its LoRAs beside the words."""
    line = {}  # type: Dict[str, str]
    for entry in other:
        line.setdefault(entry["key"], entry["value"])
    used = set()
    version = line.get("Version", "")
    if version.startswith("Fooocus"):
        loras = []
        if line.get("Scheduler") and not params.get("scheduler"):
            params["scheduler"] = line["Scheduler"]
            used.add("Scheduler")
        for part in line.get("Lora weights", "").split(", "):
            name, _, weight = part.rpartition(": ")
            if name:
                loras.append(_lora(name, real(weight)))
        used.add("Lora weights")
        other[:] = [entry for entry in other if entry["key"] not in used]
        return {"format": "fooocus", "loras": loras}
    strength, seed = real(line.get("Variation seed strength")), _seed(line.get("Variation seed"))
    if strength and seed is not None:
        params.update(variation=strength, subseed=seed)
        used.update(("Variation seed", "Variation seed strength"))
    ensd = whole(line.get("ENSD"))
    source = line.get("RNG", "GPU")
    if source in ("GPU", "CPU", "NV") and ("RNG" in line or ensd is not None or A1111_VERSION.match(version)):
        # Where the noise was drawn is written only when it is not the card.
        params["noise"] = {"source": source, "ensd": ensd or 0}
        used.update(("RNG", "ENSD"))
    # Automatic is written where the sampler has no schedule of its own, and before 1.9 nothing was: even steps
    # of time, which is Normal here, and DDIM's own for DDIM.
    sampler = str(params.get("sampler") or "")
    if params.get("scheduler") == "Automatic" or (not params.get("scheduler") and re.match(r"^v1\.[0-8](\.|-|$)", version)
                                                  and sampler and not sampler.endswith((" Karras", " Exponential"))):
        params["scheduler"] = "DDIM" if sampler.startswith("DDIM") else "Normal"
    options = {}  # type: Dict[str, Any]
    if sampler.startswith("DPM++ 3M SDE") and A1111_VERSION.match(version):
        options["discardsigma"] = True  # it does that for this sampler unasked and unsaid
    if line.get("Discard penultimate sigma") == "True":
        options["discardsigma"] = True
        used.add("Discard penultimate sigma")
    share = real(line.get("Skip Early CFG"))
    if share and share > 0:
        options["skipcfg"] = {"share": share}
        used.add("Skip Early CFG")
    if options:
        params["options"] = options
    denoise = real(line.get("Denoising strength"))
    scale = real(line.get("Hires upscale"))
    to = SIZE.match(line.get("Hires resize", ""))
    if scale is None and to and params.get("width") and params.get("height"):
        # One side left at 0 follows the other; both given, the picture covers them and is cut.
        scale = round(max(int(to.group(1)) / float(params["width"]), int(to.group(2)) / float(params["height"])), 3)
    if scale and denoise is not None:
        # Its own steps, or as many as the first pass: all of them, at any strength.
        steps = whole(line.get("Hires steps")) or params.get("steps") or 0
        params["hires"] = {"scale": scale, "denoise": denoise, "upscaler": line.get("Hires upscaler", ""), "steps": steps}
        used.update(("Hires upscale", "Hires resize", "Hires steps", "Hires upscaler", "Denoising strength"))
    elif denoise is not None:
        params["denoise"] = denoise
        used.add("Denoising strength")
    other[:] = [entry for entry in other if entry["key"] not in used]
    return {"format": "a1111", "loras": None}


def options_of(settings):
    # type: (Dict[str, Any]) -> Optional[Dict[str, Any]]
    """The sampling options of a request for what a file says of the noise and of reForge's settings."""
    options = dict(settings.get("options") or {})
    if settings.get("noise"):
        options["a1111noise"] = settings["noise"]
    return options or None


# A1111's names of the upscalers it brings, and their files'.
UPSCALERS = {"none": "lanczos", "r-esrgan 4x+": "realesrgan_x4plus", "r-esrgan 4x+ anime6b": "realesrgan_x4plus_anime_6b",
             "r-esrgan 2x+": "realesrgan_x2plus"}


def upscaler_here(wanted, names):
    # type: (str, List[str]) -> Optional[str]
    """This host's name of the upscaler a file says, None for one it does not have (those of the latent)."""
    def short(name):
        return re.sub(r"\.(safetensors|pth|pt|bin)$", "", name.replace("\\", "/").split("/")[-1].lower())

    wanted = short(wanted)
    return next((name for name in names if wanted and short(name) in (wanted, UPSCALERS.get(wanted))), None)


# --------------------------------------------------------------------- hidden in the picture

HIDDEN = (b"stealth_pngcomp", b"stealth_pnginfo")


def hidden(image):
    # type: (Any) -> Dict[str, Any]
    """The text hidden in the lowest bits of a picture's alpha, down its columns, as NovelAI writes it
    and the A1111 extension sd_webui_stealth_pnginfo does: it outlives a site that takes the file's
    own texts off. {} for none; NovelAI's texts, or {"parameters": the A1111 family's}."""
    import numpy as np

    if image.mode not in ("RGBA", "LA") or image.width * image.height < 8 * 32:
        return {}
    alpha = np.asarray(image)[..., -1].T.reshape(-1) & 1

    def taken(at, count):
        return np.packbits(alpha[at * 8:(at + count) * 8]).tobytes()

    kind, length = taken(0, 15), taken(15, 4)
    if kind not in HIDDEN or len(length) < 4:
        return {}
    size = int.from_bytes(length, "big") // 8
    if size > min(MAX_HIDDEN, len(alpha) // 8 - 19):
        return {}
    body = taken(19, size)
    try:
        if kind == HIDDEN[0]:
            unpacking = zlib.decompressobj(16 + zlib.MAX_WBITS)
            body = unpacking.decompress(body, MAX_HIDDEN)
            if not unpacking.eof:  # cut off, or longer than anybody's
                return {}
        text = body.decode("utf-8")
    except (ValueError, zlib.error):
        return {}
    found = _object(text) if text.lstrip().startswith("{") else None
    if found is not None and "Comment" in found:
        return dict(found, Software="NovelAI", hidden=text)
    return {"parameters": text}


def hide(image, text):
    # type: (Any, str) -> Any
    """The picture with `text` hidden in it so; for tests."""
    import numpy as np
    from PIL import Image

    body = gzip.compress(text.encode("utf-8"))
    whole_of = HIDDEN[0] + (len(body) * 8).to_bytes(4, "big") + body
    pixels = np.asarray(image.convert("RGBA")).copy()
    bits = np.unpackbits(np.frombuffer(whole_of, np.uint8))
    alpha = pixels[..., 3].T.reshape(-1).copy()
    alpha[:len(bits)] = (alpha[:len(bits)] & 254) | bits
    pixels[..., 3] = alpha.reshape(pixels.shape[1], pixels.shape[0]).T
    return Image.fromarray(pixels, "RGBA")
