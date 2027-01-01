"""What a picture file says about how it was made, read without taking it in.

Three kinds of text are read:
- the A1111 family's text ("parameters"): in a PNG's text, or in a JPEG's or WebP's EXIF
  UserComment, every key of its last line kept;
- a ComfyUI graph (the PNG text "prompt", the graph as run), read from the one sampler that
  starts from an empty picture, when there is exactly one;
- NyxDiffusion's own chunk ("nyxdiffusion"), written beside "parameters": the words as written, the
  cards apart and the regions.

Nothing here knows the host: what of it is on this host is judged by the caller (web.py).
Reading never writes anything.
"""
import io
import json
import re
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image

from . import foreign, seeds
from .library import is_parameters, read_parameters
from .lora_names import LORA_TAG, weight_of

CHUNK = "nyxdiffusion"
# The same chunk under the name the program had before (NyxxWorks): read, never written.
OLD_CHUNK = "nyxxworks"
CHUNK_VERSION = 1

EXIF_IFD = 0x8769
USER_COMMENT = 0x9286

SAMPLERS = ("KSampler", "KSamplerAdvanced")
# ComfyUI's names of the samplers and schedules the A1111 family calls otherwise, for a host
# that has no table of its own yet (Works.names() is written by an A1111-family host only):
# {"sampler": {ComfyUI's name: the A1111 name}, "scheduler": {...}}. The host's own table wins.
KNOWN_NAMES = {
    "sampler": {
        "euler": "Euler", "euler_ancestral": "Euler a", "heun": "Heun", "dpm_2": "DPM2",
        "dpm_2_ancestral": "DPM2 a", "lms": "LMS", "dpm_fast": "DPM fast", "dpm_adaptive": "DPM adaptive",
        "dpmpp_2s_ancestral": "DPM++ 2S a", "dpmpp_sde": "DPM++ SDE", "dpmpp_2m": "DPM++ 2M",
        "dpmpp_2m_sde": "DPM++ 2M SDE", "dpmpp_2m_sde_heun": "DPM++ 2M SDE Heun", "dpmpp_3m_sde": "DPM++ 3M SDE", "ddim": "DDIM", "uni_pc": "UniPC",
        "lcm": "LCM", "restart": "Restart",
        # reForge's own, which NyxDiffusion's engine adds (nyxdiffusion/reforge_samplers.py)
        "euler_a2": "Euler A2", "euler_dy": "Euler Dy", "euler_smea_dy": "Euler SMEA Dy", "euler_negative": "Euler Negative",
        "euler_dy_negative": "Euler Negative Dy", "kohaku_lonyu_yog": "Kohaku_LoNyu_Yog", "dpmpp_2m_dy": "DPM++ 2M DY",
        "dpmpp_3m_dy": "DPM++ 3M DY", "dpmpp_3m_sde_dy": "DPM++ 3M SDE DY", "euler_dy_cfg_pp": "Euler DY CFG++",
        "euler_smea_dy_cfg_pp": "Euler SMEA DY CFG++", "euler_ancestral_dy_cfg_pp": "Euler A DY CFG++",
        "dpmpp_2m_dy_cfg_pp": "DPM++ 2M DY CFG++", "dpmpp_sde_cfg_pp": "DPM++ SDE CFG++", "dpmpp_3m_sde_cfg_pp": "DPM++ 3M SDE CFG++",
        "dpmpp_sde_classic": "DPM++ SDE Classic",
    },
    "scheduler": {
        "normal": "Normal", "karras": "Karras", "exponential": "Exponential", "sgm_uniform": "SGM Uniform",
        "simple": "Simple", "ddim_uniform": "DDIM", "beta": "Beta", "kl_optimal": "KL Optimal",
        "align_your_steps": "Align Your Steps",
        "polyexponential": "Polyexponential", "sinusoidal_sf": "Sinusoidal SF", "invcosinusoidal_sf": "Invcosinusoidal SF",
        "react_cosinusoidal_dynsf": "React Cosinusoidal DynSF", "cosine": "Cosine", "cosexpblend": "Cosine-exponential Blend",
        "phi": "Phi", "laplace": "Laplace", "karras_dynamic": "Karras Dynamic", "turbo": "Turbo",
        "align_your_steps_32": "Align Your Steps 32", "linear_quadratic": "Linear Quadratic",
    },
}  # type: Dict[str, Dict[str, str]]


def chunk_of(params, card_of=None):
    # type: (Dict[str, Any], Any) -> Optional[str]
    """NyxDiffusion's own text for a picture made with `params`: its words and negative as written,
    its cards apart, with their words (so another NyxDiffusion without the pack can still write
    them out, as a recipe does), and its regions as written. None for a picture with none of
    these (taken in from outside). card_of(source, name) gives a card of the packs, or None."""

    def whole(card):
        # type: (Dict[str, Any]) -> Dict[str, Any]
        kept = {"source": str(card.get("source") or ""), "name": str(card["name"])}
        found = card_of(kept["source"], kept["name"]) if card_of is not None else None
        if isinstance(found, dict):
            kept.update(title=found.get("title") or kept["name"], prompt=found.get("prompt") or "",
                        negative=found.get("negative") or "")
        if card.get("written") is True:
            kept["written"] = True
        return kept

    own = params.get("own") if isinstance(params.get("own"), dict) else None
    cards = [card for card in params.get("cards") or [] if isinstance(card, dict) and card.get("name")]
    regions = params.get("regions") if isinstance(params.get("regions"), dict) else None
    from .library import second_pass

    hires = second_pass(params) if str(params.get("prompt") or "").strip() else None
    if own is None and not cards and regions is None and hires is None:
        return None
    words = own.get("prompt") if own is not None else params.get("prompt")
    negative = own.get("negative") if own is not None else params.get("negative")
    if regions is not None:
        from .web import regions_as_written  # the form's own reading of a picture's regions

        regions = regions_as_written(regions)
        if isinstance(regions.get("cards"), list):
            regions = dict(regions, cards=[[whole(card) for card in part if isinstance(card, dict) and card.get("name")]
                                           if isinstance(part, list) else [] for part in regions["cards"]])
    kept = {"v": CHUNK_VERSION, "words": str(words or ""), "negative": str(negative or ""),
            "cards": [whole(card) for card in cards],
            "regions": regions}
    if hires is not None:
        # The A1111 words tell how many were run; this, what was chosen: 0 is a share of the picture's own by the strength.
        kept["hires_steps"] = int(hires.get("hires_steps") or 0)
    return json.dumps(kept, ensure_ascii=False)


def user_comment(image):
    # type: (Image.Image) -> Tuple[str, str]
    """The text of a JPEG's or WebP's EXIF UserComment and how it was written ("" when none):
    an 8-byte charset first, UNICODE as UTF-16 (the byte order told by the bytes) or ASCII."""
    try:
        exif = image.getexif()
        found = exif.get_ifd(EXIF_IFD).get(USER_COMMENT)
        if found is None:
            found = exif.get(USER_COMMENT)
    except Exception:
        return "", ""
    if isinstance(found, str):
        return found, "text"
    if not isinstance(found, (bytes, bytearray)) or not found:
        return "", ""
    head, body = bytes(found[:8]), bytes(found[8:])
    if head.startswith(b"UNICODE"):
        if not body:
            return "", "UNICODE"
        # The byte order is not written: the zero byte of a Latin letter tells it.
        big = body[0] == 0
        codec = "utf-16-be" if big else "utf-16-le"
        return body.decode(codec, "replace").rstrip("\x00"), "UNICODE " + ("big-endian" if big else "little-endian")
    if head.startswith(b"ASCII"):
        return body.decode("ascii", "replace").rstrip("\x00"), "ASCII"
    if head.strip(b"\x00") == b"":
        return body.decode("utf-8", "replace").rstrip("\x00"), "undefined"
    return bytes(found).decode("utf-8", "replace").rstrip("\x00"), "no charset"


def written_text(image):
    # type: (Image.Image) -> Tuple[str, str]
    """The A1111 family's text of an opened file, a PNG's or the one in the EXIF of a JPEG or a WebP,
    and how the EXIF was written ("" for a text that is not from there)."""
    info = image.info if isinstance(image.info, dict) else {}
    text = info.get("parameters")
    if isinstance(text, str) and text:
        return text, ""
    return user_comment(image) if str(image.format or "").lower() in ("jpeg", "webp", "mpo") else ("", "")


def texts_of(image):
    # type: (Image.Image) -> Tuple[str, str, Dict[str, Any], Optional[Dict[str, Any]]]
    """All the texts of an opened file: the A1111 family's and how it was written (written_text), every
    text by its name, and what another program wrote (nyxdiffusion.foreign), None for none. Where the
    file has none that is read, the one hidden in its alpha. A text that is not of that family gives way to
    a ComfyUI graph that says how the picture was made."""
    info = image.info if isinstance(image.info, dict) else {}
    text, how = written_text(image)
    found = foreign.read(info, text, image.size)
    if found is None and not text.strip() and not any(isinstance(info.get(key), str) for key in ("prompt", CHUNK, OLD_CHUNK)):
        info = foreign.hidden(image)
        text, how = str(info.get("parameters") or ""), ""
        found = foreign.read(info, text, image.size)
    if found is None and text.strip() and not is_parameters(text) and isinstance(info.get("prompt"), str) and _tells(info["prompt"]):
        return "", "", info, None
    return text, how, info, found


def _tells(prompt):
    # type: (str) -> bool
    """Whether a ComfyUI graph says how its picture was made."""
    graph = _graph_of(prompt)
    if not isinstance(graph, dict):
        return False
    try:
        read = read_graph(graph)
    except Exception:
        return False
    return bool(read.get("words") or read.get("settings"))


def names_here(named, sampler, scheduler):
    # type: (Any, Any, Any) -> Tuple[Optional[str], Optional[str]]
    """This host's names (`named`: Works._here_name) of the sampler and the schedule a file says, None
    for one it does not have. The A1111 family before 1.9 wrote both in one name ("DPM++ 2M
    Karras"): it is cut where both parts are known."""
    one, other = named("sampler", sampler), named("scheduler", scheduler)
    if one is None and isinstance(sampler, str):
        for at in (at for at, letter in enumerate(sampler) if letter == " "):
            front, end = named("sampler", sampler[:at]), named("scheduler", sampler[at + 1:])
            if front is not None and end is not None:
                return front, other if scheduler else end
    return one, other


def _json(text):
    # type: (str) -> Any
    """JSON as Python writes it, NaN and Infinity read as None: ComfyUI saves "is_changed": [NaN] in
    the graph of a node that always runs anew."""
    return json.loads(text, parse_constant=lambda _name: None)


def loras_in(words):
    # type: (str) -> List[Dict[str, Any]]
    """The LoRAs named in words as <lora:name:weight>, in order, each once."""
    found, seen = [], set()
    words = words or ""
    # Nothing after the last ">" can be a tag: many begun and none ended would take the square of their number.
    for name, rest in LORA_TAG.findall(words[:words.rfind(">") + 1]):
        name = name.strip()
        if not name or name in seen:
            continue
        seen.add(name)
        weight = weight_of(rest)
        found.append(dict({"name": name, "weight": float(weight)}, **({"te": weight.te} if weight.te != weight else {})))
    return found


def _link(value):
    # type: (Any) -> Optional[str]
    """The node a graph input comes from: ["12", 0] gives "12"."""
    if isinstance(value, list) and len(value) == 2 and isinstance(value[0], (str, int)):
        return str(value[0])
    return None


def _is_sampler(kind):
    # type: (str) -> bool
    return kind in SAMPLERS or kind.startswith("SamplerCustom")


def _empty_start(graph, node_id):
    # type: (Dict[str, Any], str) -> Optional[str]
    """The empty latent a sampler's latent comes from, followed back through nodes that only
    pass one latent on; None when it comes from anything else (an upscaled or encoded one)."""
    seen = set()
    while node_id is not None and node_id not in seen:
        seen.add(node_id)
        node = graph.get(node_id)
        if not isinstance(node, dict):
            return None
        kind = str(node.get("class_type") or "")
        if re.match(r"^Empty.*Latent", kind):
            return node_id
        if "Upscale" in kind or "Encode" in kind or _is_sampler(kind):
            return None
        links = [_link(value) for value in (node.get("inputs") or {}).values()]
        links = [link for link in links if link is not None]
        if len(links) != 1:
            return None
        node_id = links[0]
    return None


# A graph longer than this (bytes), or of more samplers, is not read; and how much looking for the
# words of one side may cost: a node 100, each input and letter 1 (picture_read.rs says why).
MAX_GRAPH = 8 * 1024 * 1024
MAX_SAMPLERS = 100
MAX_WORDS_COST = 1000000
# The words of an encoder: one text, or one for each of its models (SDXL, Flux, SD 3).
TEXTS = ("text", "text_g", "text_l", "clip_l", "clip_g", "t5xxl")


def _raw(graph, value):
    # type: (Dict[str, Any], Any) -> Tuple[str, Dict[str, Any]]
    """The node an input is joined to: its class and its inputs, ("", {}) for none."""
    node = graph.get(_link(value))
    if not isinstance(node, dict):
        return "", {}
    inputs = node.get("inputs")
    return str(node.get("class_type") or ""), inputs if isinstance(inputs, dict) else {}


def _said(graph, value, left=None):
    # type: (Dict[str, Any], Any, Optional[List[int]]) -> Any
    """An input as written, or as ComfyUI's own boxes, switches and joined texts before it say;
    the link to the node that says something else. `left`: how many nodes and letters more."""
    left = [100, 200000] if left is None else left
    while True:
        kind, inputs = _raw(graph, value)
        left[0] -= 1
        if left[0] < 0:
            return value
        if kind.startswith("Primitive"):
            value = inputs.get("value")
        elif kind == "ComfySwitchNode":
            on = _said(graph, inputs.get("switch"), left)
            if not isinstance(on, bool):
                return value
            value = inputs.get("on_true" if on else "on_false")
        elif kind == "PreviewAny":
            source = _said(graph, inputs.get("source"), left)
            return source if isinstance(source, str) or _link(source) is not None else value
        elif kind == "StringConcatenate":
            parts = [_said(graph, inputs.get(key, ""), left) for key in ("string_a", "string_b", "delimiter")]
            if not all(isinstance(part, str) for part in parts):
                return value
            letters = sum(len(part) for part in parts)
            if letters > left[1]:
                return value
            left[1] -= letters
            return parts[2].join(parts[:2])
        else:
            return value


def _node(graph, value):
    # type: (Dict[str, Any], Any) -> Tuple[str, Dict[str, Any]]
    """The node an input comes from, past the switches."""
    return _raw(graph, _said(graph, value))


def _sampled(graph, node):
    # type: (Dict[str, Any], Dict[str, Any]) -> Dict[str, Any]
    """The inputs of a sampler as KSampler has them. SamplerCustom and SamplerCustomAdvanced have
    theirs in nodes of their own: the noise, the guider, the sampler and the sigmas."""
    inputs = node.get("inputs") if isinstance(node.get("inputs"), dict) else {}
    made = dict(inputs)
    if str(node.get("class_type") or "").startswith("SamplerCustom"):
        kind, noise = _node(graph, inputs.get("noise"))
        if kind == "RandomNoise":
            made["noise_seed"] = noise.get("noise_seed")
        kind, guider = _node(graph, inputs.get("guider"))
        if kind:
            made["model"] = guider.get("model")
        if kind in ("CFGGuider", "DualModelGuider"):
            made.update((key, guider.get(key)) for key in ("positive", "negative", "cfg"))
        elif kind == "BasicGuider":  # the words alone, as a CFG of 1 has them
            made.update(positive=guider.get("conditioning"), cfg=1)
        kind, sampler = _node(graph, inputs.get("sampler"))
        if kind == "KSamplerSelect":
            made["sampler_name"] = sampler.get("sampler_name")
        kind, sigmas = _node(graph, inputs.get("sigmas"))
        if kind.endswith("Scheduler"):
            made.update((key, sigmas.get(key)) for key in ("steps", "scheduler"))
    for key in ("steps", "cfg", "sampler_name", "scheduler", "seed", "noise_seed", "model", "positive", "negative"):
        if key in made:
            made[key] = _said(graph, made[key])
    return made


def _words(graph, node_id, left, depth=0, apart=None):
    # type: (Dict[str, Any], Optional[str], List[int], int, Optional[List[str]]) -> Tuple[Optional[str], Optional[str]]
    """The words a conditioning comes from: (text, None), or (None, the class of the node that
    is not plain text). `apart` is given the class of a node whose encoders had each a text of its own."""
    node = graph.get(node_id) if node_id is not None else None
    if not isinstance(node, dict) or depth > 20:
        return None, "nothing"
    kind = str(node.get("class_type") or "")
    inputs = node.get("inputs") or {}
    left[0] -= 100 + len(inputs)
    if left[0] < 0:
        return None, "nothing"
    if kind.startswith("CLIPTextEncode") or kind.startswith("TextEncode"):
        given = [inputs.get(key) for key in (TEXTS if kind.startswith("CLIP") else ("prompt",)) if key in inputs]
        texts = [_said(graph, text) for text in given]
        left[0] -= sum(len(text) for text in texts if isinstance(text, str))
        if left[0] < 0:
            return None, "nothing"
        if texts and all(isinstance(text, str) for text in texts):
            unique = []
            for text in texts:
                if text not in unique:
                    unique.append(text)
            unique = [text for text in unique if text]
            if apart is not None and len(unique) > 1:
                apart.append(kind)
            return ", ".join(unique), None
        bad = next((_link(text) or _link(first) for first, text in zip(given, texts) if not isinstance(text, str)), None)
        other = graph.get(bad) if bad is not None else None
        return None, str(other.get("class_type") if isinstance(other, dict) else kind)
    if kind.startswith("ConditioningCombine") or kind.startswith("ConditioningConcat"):
        parts = []
        for key in sorted(inputs):
            link = _link(_said(graph, inputs[key]))
            if link is None:
                continue
            text, why = _words(graph, link, left, depth + 1, apart)
            if text is None:
                return None, why
            parts.append(text)
        return ", ".join(part for part in parts if part), None
    # Nodes that only set a conditioning's area, strength or timing pass its words on.
    # Emptied: nothing is left of the words it came from (the negative of Flux and Z-Image).
    if kind == "ConditioningZeroOut":
        return "", None
    # So do those that lay a picture beside them.
    if kind.startswith("ConditioningSet") or kind in ("FluxGuidance", "ReferenceLatent", "FluxKontextMultiReferenceLatentMethod"):
        link = _link(_said(graph, inputs.get("conditioning")))
        if link is not None:
            return _words(graph, link, left, depth + 1, apart)
    return None, kind


def _guidance(graph, node_id):
    # type: (Dict[str, Any], Optional[str]) -> Any
    """The guidance of FLUX.1 the words go to a sampler with: the last FluxGuidance or CLIPTextEncodeFlux
    before it, through the nodes that pass one conditioning on."""
    for _ in range(20):
        node = graph.get(node_id) if node_id is not None else None
        if not isinstance(node, dict):
            break
        inputs = node.get("inputs") or {}
        if str(node.get("class_type") or "") in ("FluxGuidance", "CLIPTextEncodeFlux"):
            value = _said(graph, inputs.get("guidance"))
            return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None
        node_id = _link(_said(graph, inputs.get("conditioning")))
    return None


def _model(graph, node_id):
    # type: (Dict[str, Any], Optional[str]) -> Tuple[Optional[str], List[Dict[str, Any]]]
    """The checkpoint a sampler's model comes from, through LoRA loaders, and those LoRAs in
    order from the checkpoint out."""
    loras = []  # type: List[Dict[str, Any]]
    seen = set()
    while node_id is not None and node_id not in seen:
        seen.add(node_id)
        node = graph.get(node_id)
        if not isinstance(node, dict):
            break
        kind = str(node.get("class_type") or "")
        inputs = node.get("inputs") or {}
        if kind.startswith("CheckpointLoader") or kind in ("UNETLoader", "UnetLoaderGGUF"):
            name = _said(graph, inputs.get("ckpt_name") or inputs.get("unet_name"))
            return (str(name) if isinstance(name, str) else None), list(reversed(loras))
        if kind.startswith("LoraLoader"):
            name = _said(graph, inputs.get("lora_name"))
            if isinstance(name, str):
                weight = _said(graph, inputs.get("strength_model"))
                whole = name.replace("\\", "/")
                loras.append({"name": re.sub(r"\.safetensors$", "", whole.split("/")[-1]),
                              "weight": float(weight) if isinstance(weight, (int, float)) else 1.0})
                # The CLIP's weight is one of its own; a loader without a CLIP leaves it alone.
                clip = 0.0 if kind == "LoraLoaderModelOnly" else _said(graph, inputs.get("strength_clip", weight))
                if isinstance(clip, (int, float)) and not isinstance(clip, bool) and float(clip) != loras[-1]["weight"] and abs(clip) < 1e6:
                    loras[-1]["te"] = float(clip)
                if "/" in whole:
                    loras[-1]["file"] = whole  # its folder tells two of one name apart
        node_id = _link(_said(graph, inputs.get("model")))
    return None, list(reversed(loras))


def read_graph(graph):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """What a ComfyUI graph as run says, by the empty-picture rule: {words, negative, settings,
    loras, comfy: {samplers, read_from, why}}."""
    found = {"words": None, "negative": None, "settings": {}, "loras": []}  # type: Dict[str, Any]
    samplers = [(node_id, node) for node_id, node in graph.items()
                if isinstance(node, dict) and _is_sampler(str(node.get("class_type") or ""))]
    if len(samplers) > MAX_SAMPLERS:
        found["comfy"] = {"samplers": len(samplers), "read_from": None, "why": "its graph could not be read"}
        return found
    first = []
    for node_id, node in samplers:
        start = _empty_start(graph, _link(_said(graph, (node.get("inputs") or {}).get("latent_image"))))
        if start is not None:
            first.append((node_id, node, start))
    comfy = {"samplers": len(samplers), "read_from": None, "why": None}  # type: Dict[str, Any]
    found["comfy"] = comfy
    if len(first) != 1:
        comfy["why"] = ("%d samplers start from an empty picture, so which one made it cannot be told" % len(first)
                        if first else "no sampler starts from an empty picture")
        return found
    node_id, node, start = first[0]
    kind = str(node.get("class_type") or "")
    comfy["read_from"] = "%s · %s" % (node_id, kind)
    inputs = _sampled(graph, node)
    empty = graph[start].get("inputs") or {}
    settings = {}  # type: Dict[str, Any]
    for key, name in (("steps", "steps"), ("cfg", "cfg"), ("sampler", "sampler_name"), ("scheduler", "scheduler")):
        if isinstance(inputs.get(name), (int, float, str)) and not isinstance(inputs.get(name), bool):
            settings[key] = inputs[name]
    seed = inputs.get("seed", inputs.get("noise_seed"))
    if isinstance(seed, int) and not isinstance(seed, bool):
        settings["seed"] = seed
    for key in ("width", "height"):
        side = _said(graph, empty.get(key))
        if isinstance(side, int):
            settings[key] = side
    model, loras = _model(graph, _link(inputs.get("model")))
    if model:
        settings["model"] = model
    guidance = _guidance(graph, _link(inputs.get("positive")))
    if guidance is not None:
        settings["guidance"] = guidance
    found["settings"] = settings
    found["loras"] = loras
    whys, apart = [], []  # type: List[str], List[str]
    for side, key in (("words", "positive"), ("negative", "negative")):
        text, why = _words(graph, _link(inputs.get(key)), [MAX_WORDS_COST], apart=apart)
        found[side] = text
        if text is None and why and why != "nothing":
            whys.append(why)
    if apart:
        found["notes"] = ["two_texts"]
    if whys:
        comfy["why"] = "they come from a node that is not plain text (%s)" % whys[0]
    return found


def _graph_of(text):
    # type: (str) -> Any
    """A ComfyUI graph as it stands in a file, None for one that cannot be read."""
    try:
        return _json(text) if len(text.encode("utf-8", "replace")) <= MAX_GRAPH else None
    except (ValueError, RecursionError):
        return None


def params_of_graph(text, named, longest):
    # type: (str, Any, int) -> Tuple[Dict[str, Any], List[str]]
    """What a ComfyUI graph says for certain, as read_parameters gives it: a key it does not say is
    not there. The sampler and the schedule by the names `named` has for them here, else as
    written; the LoRAs apart, as tags. `longest`: the most letters of a text."""
    graph = _graph_of(text)
    if not isinstance(graph, dict):
        return {}, []
    try:
        read = read_graph(graph)
    except Exception:
        return {}, []
    return params_of_read(read, named, longest)


def params_of_read(read, named, longest):
    # type: (Dict[str, Any], Any, int) -> Tuple[Dict[str, Any], List[str]]
    """params_of_graph for what was read already: a graph, or another program's text (nyxdiffusion.foreign)."""
    found, tags = {}, []  # type: Dict[str, Any], List[str]
    for side, key in (("words", "prompt"), ("negative", "negative")):
        if read[side] is not None:
            found[key] = read[side].strip()[:longest]
    for key, value in read["settings"].items():
        whole = isinstance(value, int) and not isinstance(value, bool)
        if key in ("sampler", "scheduler") and isinstance(value, str):
            found[key] = named(key, value) or value
        elif key in ("model", "vae"):
            found[key] = value
        elif key in ("seed", "subseed") and whole and 0 <= value <= seeds.MOST:
            found[key] = value
        elif key in ("steps", "width", "height", "clipSkip") and whole and value > 0:
            found[key] = value
        elif key in ("cfg", "guidance", "variation") and isinstance(value, (int, float)) and 0 < value < float("inf"):
            found[key] = value
    length = 0
    for lora in read["loras"]:
        name = re.sub(r"\.(safetensors|ckpt|pt|pth|sft|gguf)$", "", lora["name"], flags=re.IGNORECASE)
        here = named("lora", lora["file"]) if "file" in lora else None
        name = here if here and "/" in here else name  # one of several of that file name
        if not name or re.search(r"[<>:]", name) or abs(lora["weight"]) == float("inf") or lora["weight"] != lora["weight"]:
            continue
        weights = [lora["te"], lora["weight"]] if "te" in lora else [lora["weight"]]  # the CLIP's, the model's
        tag = "<lora:%s:%s>" % (name, ":".join(("%.4f" % weight).rstrip("0").rstrip(".") for weight in weights))
        length += len(tag)
        if length > longest:
            break
        tags.append(tag)
    return found, tags


def read(data):
    # type: (bytes) -> Dict[str, Any]
    """Everything a picture file says of how it was made, without judging it against a host.
    Raises ValueError for bytes that are not a picture."""
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:
        raise ValueError("That file is not a picture.")
    info = image.info if isinstance(image.info, dict) else {}
    container = str(image.format or "").lower() or "png"
    found = {"format": "none", "container": container, "width": image.width, "height": image.height,
             "words": None, "negative": None, "settings": {}, "cards": [], "own_words": None, "own_negative": None,
             "regions": None, "loras": [], "other": [], "raw": None, "comfy": None, "exif": None, "notes": []}  # type: Dict[str, Any]
    text, how, info, other_program = texts_of(image)
    if text and how:
        found["exif"] = how
    if other_program is not None:
        found.update(other_program)
    elif text.strip():
        other = []  # type: List[Dict[str, str]]
        params = read_parameters(text, other)
        line = foreign.a1111(params, other)
        found.update(format=line["format"], words=params.get("prompt") or "", negative=params.get("negative") or "",
                     other=other, raw=text, loras=loras_in(params.get("prompt") or "") if line["loras"] is None else line["loras"])
        found["settings"] = dict((key, params[key]) for key in
                                 ("width", "height", "steps", "sampler", "scheduler", "cfg", "guidance", "seed", "model", "clipSkip", "vae",
                                  "variation", "subseed", "noise", "options", "hires", "denoise")
                                 if key in params)
    elif isinstance(info.get("prompt"), str):
        graph = _graph_of(info["prompt"])
        found["format"] = "comfyui"
        found["raw"] = info["prompt"]
        if isinstance(graph, dict):
            try:
                found.update(read_graph(graph))
            except Exception:
                found["comfy"] = {"samplers": 0, "read_from": None, "why": "its graph could not be read"}
        else:
            found["comfy"] = {"samplers": 0, "read_from": None, "why": "its graph could not be read"}
        beside = info.get("parameters")
        if isinstance(beside, str) and beside.strip():  # not used: shown
            found["other"] = list(found["other"]) + [{"key": "parameters", "value": beside}]
    mine = info.get(CHUNK) or info.get(OLD_CHUNK)
    if isinstance(mine, str):
        try:
            kept = _json(mine)
        except ValueError:
            kept = None
        if isinstance(kept, dict):
            found["format"] = "nyxdiffusion"
            found["own_words"] = str(kept.get("words") or "")
            found["own_negative"] = str(kept.get("negative") or "")
            found["cards"] = [card for card in kept.get("cards") or [] if isinstance(card, dict) and isinstance(card.get("name"), str)]
            found["regions"] = kept.get("regions") if isinstance(kept.get("regions"), dict) else None
            if isinstance(kept.get("hires_steps"), int) and found["settings"].get("hires"):
                found["settings"]["hires"]["steps"] = kept["hires_steps"]
    return found
