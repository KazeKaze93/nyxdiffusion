"""Sheets varied along axes: not sixteen chance seeds, but, say, four coats by three lights.

An axis is one thing of the request given several values. Every picture of such a sheet has the
same seed and the same everything else, so what differs between two of them is what the axes
say and nothing more.
"""
import random
import re
from typing import Any, Callable, Dict, List, Optional

from . import file_read, lora_blocks, lora_names, sampling
from .cards import named
from .words import join as join_words

MAX_VALUES = 100   # on one axis
MAX_CELLS = 1000   # pictures of one sheet
MAX_FRAGMENT = 600
NOTHING = "-"     # a text value that adds nothing: the picture to compare the others with
KINDS = ("text", "replace", "cards", "without", "emotions", "seed", "cfg", "guidance", "steps", "sampler", "scheduler", "model", "lora", "lora_blocks", "sampling")
NAMES = {"text": "Text", "replace": "Prompt S/R", "emotions": "Emotion", "seed": "Seed", "cfg": "CFG", "guidance": "Distilled CFG", "steps": "Steps", "sampler": "Sampler",
         "scheduler": "Schedule type", "model": "Checkpoint"}
# Two axes may both be of these: each has its own words to add or to change.
TWICE = ("text", "replace")
# The emotions of one character, a column each: a sheet for a visual novel or stickers. Each
# name is put into the words with what draws it, in words that tag-trained and sentence-trained
# models both read; a line that is no name here goes in as it is written.
EMOTIONS = (
    ("neutral", "neutral expression, closed mouth"),
    ("happy", "happy, smiling"),
    ("laughing", "laughing, open mouth, closed eyes"),
    ("sad", "sad, frowning, looking down"),
    ("crying", "crying, tears"),
    ("angry", "angry, furrowed brows, clenched teeth"),
    ("surprised", "surprised, wide eyes, open mouth"),
    ("scared", "scared, wide eyes, trembling"),
    ("embarrassed", "embarrassed, blushing, looking away"),
    ("smug", "smug, smirk, half-closed eyes"),
    ("thinking", "thinking, hand on own chin, looking up"),
    ("sleepy", "sleepy, half-closed eyes, yawning"),
)
LORA_WEIGHTS = (-2.0, 3.0)   # the weights a LoRA axis may try
OFF, ON = "off", "on"         # values of a sampling option's axis that turn it off, or on as it is


def _number_settings(option):
    # type: (str) -> List[str]
    """The settings of a sampling option that are numbers, in the order the option has them."""
    return [key for key, limits in sampling.settings_of(option).items()
            if isinstance(limits[0], (int, float)) and not isinstance(limits[0], bool)]


def _option_named(raw):
    # type: (Any) -> Optional[str]
    """The sampling option a value names, by its key or its label in any case."""
    text = str(raw).strip().lower() if isinstance(raw, str) else ""
    for name in sampling.order():
        if text in (name, sampling._label(name).lower()):
            return name
    return None


def _sampling_axis(given):
    # type: (Dict[str, Any]) -> Optional[Dict[str, Any]]
    """A sampling axis (see clean_axis), or None when it has no value to speak of."""
    values = []  # type: List[Dict[str, Any]]
    seen = set()

    def add(key, label, change):
        if key not in seen and len(values) < MAX_VALUES:
            seen.add(key)
            values.append({"label": label, "sampling": change})

    option = given.get("option")
    if option is None:
        # The options side by side, each at the request's own settings or its defaults.
        for raw in _values(given.get("values")):
            if isinstance(raw, str) and raw.strip() == NOTHING:
                add("", "—", None)
            else:
                name = _option_named(raw)
                if name is not None:
                    add(name, sampling._label(name), {"option": name, "on": True})
        return {"kind": "sampling", "name": "Sampling option", "values": values} if values else None
    if not isinstance(option, str) or not sampling.known(option):
        return None
    numbers = _number_settings(option)
    setting = given.get("setting") if given.get("setting") in numbers else (numbers[0] if numbers else None)
    label = sampling._label(option)
    for raw in _values(given.get("values")):
        word = raw.strip().lower() if isinstance(raw, str) else None
        if word in (OFF, NOTHING):
            add(OFF, OFF, {"option": option, "on": False})
        elif word == ON:
            add(ON, ON, {"option": option, "on": True})
        elif setting is not None:
            number = _number(raw)
            if number is None:
                continue
            default, low, high = sampling.settings_of(option)[setting]
            number = sampling._setting(number, default, low, high)
            add(number, "%g" % number, {"option": option, "on": True, "settings": {setting: number}})
    if not values:
        return None
    axis = {"kind": "sampling", "name": label + (" " + setting.replace("_", " ") if setting else ""), "values": values,
            "option": option}
    if setting:
        axis["setting"] = setting
    return axis


def with_sampling(options, change):
    # type: (Optional[Dict[str, Any]], Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]
    """A request's sampling options with one value of a sampling axis worked in, usable, or None
    when none is on. An option turned on keeps the request's own settings for it, else its
    defaults; a value of a setting changes that setting alone."""
    options = dict(options or {})
    if change:
        name = change["option"]
        if change.get("on"):
            options[name] = dict(options.get(name) or {}, **(change.get("settings") or {}))
        else:
            options.pop(name, None)
    return sampling.clean(options)


def with_lora_weight(text, name, weight):
    # type: (str, str, float) -> str
    """The words with the LoRA `name` at `weight`: its tag's weight changed where the words
    have it (a weight over the steps too; the model's alone where the text encoder has one of its
    own, lora_names.with_weight), its block weights kept; else the tag added at the end. Of a LoRA named
    twice the other tags go, for their weights would add up."""
    pattern = re.compile(r"<(?:lora|lyco):%s((?::[^:>]*)*)>" % re.escape(name), re.IGNORECASE)

    def tag(match):
        return "<lora:%s%s>" % (name, lora_names.with_weight(match.group(1) if match else "", weight))

    if pattern.search(text or ""):
        first = pattern.search(text).start()
        return pattern.sub(lambda match: tag(match) if match.start() == first else "", text)
    return join_words([text or "", tag(None)])


def _values(given):
    # type: (Any) -> List[Any]
    """The values as given: a list, or a text with one value on each line."""
    if isinstance(given, str):
        return given.replace("\r", "").split("\n")
    return list(given) if isinstance(given, list) else []


def _number(value):
    # type: (Any) -> Optional[float]
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if value == value else None
    try:
        number = float(str(value).strip().replace(",", "."))
    except ValueError:
        return None
    return number if number == number and abs(number) != float("inf") else None


def _seed(value):
    # type: (Any) -> Optional[int]
    """A seed as given, digit for digit: a float has only the first sixteen of them."""
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    if isinstance(value, str) and re.match(r"^\s*[+-]?[0-9]{1,30}\s*$", value):
        return int(value)
    number = _number(value)
    return None if number is None or abs(number) == float("inf") else int(number)


def same(axis, other):
    # type: (Dict[str, Any], Dict[str, Any]) -> bool
    """Two axes that would change the same thing."""
    if (axis["kind"], axis["name"]) != (other["kind"], other["name"]):
        return False
    if axis["kind"] == "replace":
        return axis["values"][0]["replace"][0] == other["values"][0]["replace"][0]
    return axis["kind"] not in TWICE


def setting(kind, raw, samplers, schedulers, here=None):
    # type: (str, Any, Any, Any, Optional[Callable[[str, str], Optional[str]]]) -> Optional[Dict[str, str]]
    """What a value of a sampler or a schedule axis sets, None for a name this host does not have.
    here(key, name) is this host's name for one the A1111 family uses (Works._here_name). A sampler
    may name its schedule too ("DPM++ 2M Karras"); a schedule axis takes schedules alone."""
    have = {"sampler": samplers, "scheduler": schedulers}
    named = here or (lambda key, name: name if name in have[key] else None)
    name = raw.strip() if isinstance(raw, str) else ""
    if not name:
        return None
    if kind == "scheduler":
        only = named(kind, name)
        return {kind: only} if only else None
    sampler, schedule = file_read.names_here(named, name, None)
    if not sampler:
        return None
    return {"sampler": sampler, "scheduler": schedule} if schedule else {"sampler": sampler}


def schedule_twice(used):
    # type: (List[Dict[str, Any]]) -> str
    """The value of a sampler axis that sets the schedule another axis changes; "" for none."""
    if not any(axis["kind"] == "scheduler" for axis in used):
        return ""
    return next((value["label"] for axis in used if axis["kind"] == "sampler" for value in axis["values"] if "scheduler" in value), "")


def gone(given, picks, card_of, loras=(), samplers=(), schedulers=(), models=(), here=None):
    # type: (Any, Any, Callable[[Dict[str, str]], Optional[Dict[str, str]]], Any, Any, Any, Any, Any) -> str
    """What an axis as the page gave it names and this host no longer has: a checkpoint, a
    sampler, a schedule, a sampling option, a LoRA, a card of `picks` the axis goes over; "" for
    nothing. Left out in silence, the others would move up into its place on the plot."""
    if not isinstance(given, dict):
        return ""
    kind = given.get("kind")
    if kind in ("model", "sampler", "scheduler"):
        return next((raw.strip() for raw in _values(given.get("values")) if isinstance(raw, str) and raw.strip()
                     and (raw.strip() not in models if kind == "model" else setting(kind, raw, samplers, schedulers, here) is None)), "")
    if kind in ("lora", "lora_blocks"):
        name = given.get("lora")
        return name if isinstance(name, str) and name and name not in loras else ""
    if kind == "sampling":
        option = given.get("option")
        if option is not None:
            return option if isinstance(option, str) and option and not sampling.known(option) else ""
        return next((raw.strip() for raw in _values(given.get("values")) if isinstance(raw, str) and raw.strip() not in ("", NOTHING) and _option_named(raw) is None), "")
    if kind in ("cards", "without"):
        for pick in picks if isinstance(picks, list) else []:
            if card_gone(pick, card_of) and (kind == "without" or named(pick["name"], str(pick.get("source") or ""))[0].lower() == str(given.get("category") or "").lower()):
                return pick["name"]
    return ""


def card_gone(pick, card_of):
    # type: (Any, Callable[[Dict[str, str]], Optional[Dict[str, str]]]) -> bool
    """Whether a card of a request is in no pack any more."""
    return (isinstance(pick, dict) and isinstance(pick.get("name"), str) and isinstance(pick.get("source"), str)
            and card_of(pick) is None)


def clean_axis(given, request, card_of, limits, samplers, loras=(), schedulers=(), models=(), here=None):
    # type: (Any, Dict[str, Any], Callable[[Dict[str, str]], Optional[Dict[str, str]]], Dict[str, Any], List[str], Any, Any, Any, Any) -> Optional[Dict[str, Any]]
    """An axis as the page gave it, usable: {"kind", "name", "values": [{"label", ...}]}, or
    None when it has no value to speak of.

    given["kind"] is one of KINDS. "text": given["values"] are pieces added to the prompt, and
    "-" is a piece that adds nothing. "replace" (A1111's Prompt S/R): the first value is looked
    for in the prompt and the negative, and each value takes its place, the first one itself.
    "cards": given["category"] names a category, and the
    values are the cards of the request in it, one at a time instead of all together.
    "without": the request whole, then each of its cards left out in turn (as many as fit).
    "emotions": given["values"] name emotions (EMOTIONS, else words as written), each put into
    the words with what draws it. "seed" (below 0: a random one),
    "cfg", "guidance", "steps", "sampler", "scheduler", "model": given["values"] are the settings to try. "lora": given["lora"] names
    one of the host's `loras`, and given["values"] are its weights to try. "lora_blocks": the
    same LoRA on some blocks only, given["values"] the presets or lists of weights to try
    (nyxdiffusion.lora_blocks; "ALL" all of it). "sampling": with
    given["option"] (a key of sampling.OPTIONS), the values are that option's numeric setting
    given["setting"] (its first one when none is named), "off" and "on" (as the request has
    it, else its defaults); without it, the values name options (by key or label), each
    turned on beside the request's own, and "-" is the request as it is. A value said twice
    is one."""
    if not isinstance(given, dict) or given.get("kind") not in KINDS:
        return None
    kind = given["kind"]
    if kind == "sampling":
        return _sampling_axis(given)
    if kind == "lora":
        name = given.get("lora") if isinstance(given.get("lora"), str) else ""
        if name not in list(loras):
            return None
        values = []  # type: List[Dict[str, Any]]
        for raw in _values(given.get("values")):
            number = _number(raw)
            if number is None:
                continue
            number = round(max(LORA_WEIGHTS[0], min(LORA_WEIGHTS[1], number)), 2)
            if number not in [value["lora"][1] for value in values] and len(values) < MAX_VALUES:
                values.append({"label": "%g" % number, "lora": [name, number]})
        return {"kind": kind, "name": "LoRA " + name, "values": values} if values else None
    if kind == "lora_blocks":
        name = given.get("lora") if isinstance(given.get("lora"), str) else ""
        if name not in list(loras):
            return None
        values = []
        for raw in _values(given.get("values")):
            try:
                value = lora_blocks.clean(raw) if str(raw).strip() else ""
            except ValueError:
                continue
            if value and value not in [one["blocks"][1] for one in values] and len(values) < MAX_VALUES:
                values.append({"label": lora_blocks.label(value), "blocks": [name, value]})
        return {"kind": kind, "name": "Blocks of " + name, "values": values} if values else None
    values = []  # type: List[Dict[str, Any]]
    seen = set()

    def add(key, value):
        if key not in seen and len(values) < MAX_VALUES:
            seen.add(key)
            values.append(value)

    if kind == "without":
        add(None, {"label": "All styles"})
        for pick in request.get("cards") or []:
            card = card_of(pick)
            if card is not None:
                add((pick["source"], pick["name"]), {"label": "Without " + card["title"], "without": dict(pick)})
        name = "Styles left out" if len(values) > 2 else ""  # one card leaves nothing to compare
    elif kind == "cards":
        category = str(given.get("category") or "")
        for pick in request.get("cards") or []:
            card = card_of(pick)
            if card is not None and card["category"] == category:
                add((pick["source"], pick["name"]), {"label": card["title"], "card": dict(pick)})
        name = category
    else:
        name = NAMES[kind]
        for raw in _values(given.get("values")):
            if kind == "text":
                piece = str(raw).strip()[:MAX_FRAGMENT] if isinstance(raw, str) else ""
                if piece == NOTHING:
                    add("", {"label": "—", "text": ""})
                elif piece:
                    add(piece.lower(), {"label": piece, "text": piece})
            elif kind == "emotions":
                piece = str(raw).strip()[:MAX_FRAGMENT] if isinstance(raw, str) else ""
                if piece:
                    words = dict(EMOTIONS).get(piece.lower(), piece)
                    add(piece.lower(), {"label": piece, "text": words})
            elif kind == "replace":
                piece = str(raw).strip()[:MAX_FRAGMENT] if isinstance(raw, str) else ""
                if piece:
                    sought = values[0]["replace"][0] if values else piece
                    add(piece, {"label": piece, "replace": [sought, piece]})
            elif kind == "model":
                if isinstance(raw, str) and raw.strip() in models:
                    add(raw.strip(), {"label": raw.strip(), kind: raw.strip()})
            elif kind in ("sampler", "scheduler"):
                sets = setting(kind, raw, samplers, schedulers, here)
                if sets:
                    said = " ".join(sets[key] for key in ("sampler", "scheduler") if key in sets)
                    add(said, dict({"label": said}, **sets))
            elif kind == "seed":
                number = _seed(raw)
                if number is not None:
                    number = random.randrange(0, 2 ** 31) if number < 0 else min(number, limits["seed"][1])
                    add(number, {"label": "%d" % number, "seed": number})
            else:
                number = _number(raw)
                if number is None:
                    continue
                low, high = limits[kind]
                number = max(low, min(high, number))
                number = int(round(number)) if kind == "steps" else round(number, 2)
                add(number, {"label": "%g" % number, kind: number})
    if not values or not name or (kind == "replace" and len(values) < 2):
        return None
    axis = {"kind": kind, "name": name, "values": values}
    if kind == "cards":
        axis["category"] = name
    return axis


def _set(values):
    # type: (List[Dict[str, Any]]) -> List[Dict[str, Any]]
    """What the values of a picture's place change, for the page to put into the form."""
    return [{key: value[key] for key in value if key != "label"} for value in values]


def cells(request, x, y, card_of, compose, z=None):
    # type: (Dict[str, Any], Dict[str, Any], Optional[Dict[str, Any]], Callable, Callable, Optional[Dict[str, Any]]) -> List[Dict[str, Any]]
    """The requests of the pictures of a sheet with these axes, row after row. Each is the
    request with its place on the axes worked in, its prompt put together, and in "matrix"
    where it stands, what the axes are called and, in "set", what each axis changed. With a
    third axis there is such a sheet for each of its values, one after the other.

    The cards of a category that is an axis are in a picture one at a time; the other cards
    are in every picture."""
    axes = [axis for axis in (x, y, z) if axis is not None]
    apart = set(axis["category"] for axis in axes if axis["kind"] == "cards")
    made = []
    for deep, z_value in enumerate(z["values"] if z is not None else [None]):
        for row, y_value in enumerate(y["values"] if y is not None else [None]):
            for column, x_value in enumerate(x["values"]):
                cell = dict(request)
                text = request["prompt"]
                here = [value for value in (x_value, y_value, z_value) if value is not None]
                turn = [value["card"] for value in here if "card" in value]
                out = [value["without"] for value in here if "without" in value]
                picks = []
                for pick in request.get("cards") or []:
                    card = card_of(pick)
                    if card is None or pick in out:
                        continue
                    if card["category"] not in apart or pick in turn:
                        picks.append(pick)
                for value in here:
                    if value.get("text"):
                        text = join_words([text, value["text"]])
                    for key in ("seed", "cfg", "guidance", "steps", "sampler", "scheduler", "model"):
                        if key in value:
                            cell[key] = value[key]
                # A value that turns an option off wins over one of the other axis that sets it: an
                # "off" column of a scale axis by a block axis stays off.
                for value in sorted((value for value in here if value.get("sampling")), key=lambda value: not value["sampling"]["on"]):
                    options = with_sampling(cell.get("sampling"), value["sampling"])
                    if options:
                        cell["sampling"] = options
                    else:
                        cell.pop("sampling", None)
                composed = compose(text, request["negative"], picks)
                cell["prompt"], cell["negative"], cell["cards"] = composed["prompt"], composed["negative"], picks
                own = {"prompt": text, "negative": request["negative"]}  # the words before the cards
                for sought, put in [value["replace"] for value in here if "replace" in value]:
                    for words in (cell, own):
                        for key in ("prompt", "negative"):
                            words[key] = words[key].replace(sought, put)
                cell["own"] = own
                # A LoRA's weight, in the words put together: its tag may come from a card.
                for value in here:
                    if "lora" in value:
                        cell["prompt"] = with_lora_weight(cell["prompt"], value["lora"][0], value["lora"][1])
                # Its blocks after its weight: a weight's value writes the tag anew.
                for value in here:
                    if "blocks" in value:
                        cell["prompt"] = lora_blocks.with_blocks(cell["prompt"], value["blocks"][0], "" if value["blocks"][1] == "ALL" else value["blocks"][1])
                cell["matrix"] = {"x": column, "y": row, "xname": x["name"], "xs": [value["label"] for value in x["values"]],
                                  "yname": y["name"] if y is not None else "",
                                  "ys": [value["label"] for value in y["values"]] if y is not None else [],
                                  "set": _set(here)}
                if z is not None:
                    cell["matrix"].update(z=deep, zname=z["name"], zs=[value["label"] for value in z["values"]])
                # A card axis names its cards too, for the page to show their pictures in the headings
                # (None for the value that adds nothing). Sheets made before this have none.
                for which, axis in (("xcards", x), ("ycards", y), ("zcards", z)):
                    if axis is not None and axis["kind"] in ("cards", "without"):
                        key = "card" if axis["kind"] == "cards" else "without"
                        cell["matrix"][which] = [{"source": value[key]["source"], "name": value[key]["name"]}
                                                 if key in value else None for value in axis["values"]]
                made.append(cell)
    return made
