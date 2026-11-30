"""Sheets varied along axes: not sixteen chance seeds, but, say, four coats by three lights.

An axis is one thing of the request given several values. Every picture of such a sheet has the
same seed and the same everything else, so what differs between two of them is what the axes
say and nothing more.
"""
from typing import Any, Callable, Dict, List, Optional

MAX_VALUES = 12   # on one axis
MAX_CELLS = 36    # pictures of one sheet
MAX_FRAGMENT = 600
NOTHING = "-"     # a text value that adds nothing: the picture to compare the others with
KINDS = ("text", "cards", "cfg", "steps", "sampler")
NAMES = {"text": "Text", "cfg": "CFG", "steps": "Steps", "sampler": "Sampler"}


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


def clean_axis(given, request, card_of, limits, samplers):
    # type: (Any, Dict[str, Any], Callable[[Dict[str, str]], Optional[Dict[str, str]]], Dict[str, Any], List[str]) -> Optional[Dict[str, Any]]
    """An axis as the page gave it, usable: {"kind", "name", "values": [{"label", ...}]}, or
    None when it has no value to speak of.

    given["kind"] is one of KINDS. "text": given["values"] are pieces added to the prompt, and
    "-" is a piece that adds nothing. "cards": given["category"] names a category, and the
    values are the cards of the request in it, one at a time instead of all together. "cfg",
    "steps", "sampler": given["values"] are the settings to try. A value said twice is one."""
    if not isinstance(given, dict) or given.get("kind") not in KINDS:
        return None
    kind = given["kind"]
    values = []  # type: List[Dict[str, Any]]
    seen = set()

    def add(key, value):
        if key not in seen and len(values) < MAX_VALUES:
            seen.add(key)
            values.append(value)

    if kind == "cards":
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
            elif kind == "sampler":
                if isinstance(raw, str) and raw.strip() in samplers:
                    add(raw.strip(), {"label": raw.strip(), "sampler": raw.strip()})
            else:
                number = _number(raw)
                if number is None:
                    continue
                low, high = limits[kind]
                number = max(low, min(high, number))
                number = int(round(number)) if kind == "steps" else round(number, 2)
                add(number, {"label": "%g" % number, kind: number})
    if not values or not name:
        return None
    axis = {"kind": kind, "name": name, "values": values}
    if kind == "cards":
        axis["category"] = name
    return axis


def cells(request, x, y, card_of, compose):
    # type: (Dict[str, Any], Dict[str, Any], Optional[Dict[str, Any]], Callable, Callable) -> List[Dict[str, Any]]
    """The requests of the pictures of a sheet with these axes, row after row. Each is the
    request with its place on the axes worked in, its prompt put together, and in "matrix"
    where it stands and what the axes are called.

    The cards of a category that is an axis are in a picture one at a time; the other cards
    are in every picture."""
    axes = [axis for axis in (x, y) if axis is not None]
    apart = set(axis["category"] for axis in axes if axis["kind"] == "cards")
    made = []
    for row, y_value in enumerate(y["values"] if y is not None else [None]):
        for column, x_value in enumerate(x["values"]):
            cell = dict(request)
            text = request["prompt"]
            here = [value for value in (x_value, y_value) if value is not None]
            turn = [value["card"] for value in here if "card" in value]
            picks = []
            for pick in request.get("cards") or []:
                card = card_of(pick)
                if card is None:
                    continue
                if card["category"] not in apart or pick in turn:
                    picks.append(pick)
            for value in here:
                if value.get("text"):
                    text = ", ".join(part for part in (text.strip().strip(",").strip(), value["text"]) if part)
                for key in ("cfg", "steps", "sampler"):
                    if key in value:
                        cell[key] = value[key]
            cell["own"] = {"prompt": text, "negative": request["negative"]}  # the words before the cards
            composed = compose(text, request["negative"], picks)
            cell["prompt"], cell["negative"], cell["cards"] = composed["prompt"], composed["negative"], picks
            cell["matrix"] = {"x": column, "y": row, "xname": x["name"], "xs": [value["label"] for value in x["values"]],
                              "yname": y["name"] if y is not None else "",
                              "ys": [value["label"] for value in y["values"]] if y is not None else []}
            made.append(cell)
    return made
