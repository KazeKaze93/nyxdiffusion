"""Search over the library: the pictures of the sheets, by their words, cards, checkpoint,
LoRAs, date and marks.

What is searched is every picture of a sheet the library has a record of (nyxdiffusion.library).
One still on disk is found as itself: a draft of a sheet still shown, or one kept for good (it
was picked, or something was made from it). A draft the pruning threw away has no picture any
more: it is only counted ("gone"), so the page can say that more matched.

A picture stands for what was made of it: "final" is the newest version finished, fixed
or lettered from it, as in the tray. Plain Python: every host has it.
"""
import re

try:
    from typing import Any, Dict, Iterable, List, Optional, Tuple  # noqa: F401
except ImportError:  # pragma: no cover
    pass

from .recipes import model_file

PAGE = 60       # pictures in one answer
MOST = 200      # the most one answer may hold
MARKS = ("", "picked", "rejected", "unmarked")
LORA = re.compile(r"<(?:lora|lyco):([^:>]+)", re.IGNORECASE)


def loras_of(prompt):
    # type: (Any) -> List[str]
    """The LoRAs a prompt's <lora:NAME:...> tags name, by the file alone, each once."""
    found = []  # type: List[str]
    for name in LORA.findall(prompt if isinstance(prompt, str) else ""):
        name = name.replace("\\", "/").rsplit("/", 1)[-1].strip()
        if name and name.lower() not in [one.lower() for one in found]:
            found.append(name)
    return found


def _cards_of(params):
    # type: (Dict[str, Any]) -> List[Tuple[str, str]]
    return [(str(card.get("source") or ""), str(card["name"])) for card in params.get("cards") or []
            if isinstance(card, dict) and card.get("name")]


def clean(query):
    # type: (Any) -> Dict[str, Any]
    """A query as the page sends it, checked: words, card {source, name}, model, lora, since and
    until (seconds since 1970), mark (one of MARKS), offset and limit."""
    query = query if isinstance(query, dict) else {}

    def number(key):
        try:
            value = float(query.get(key))
        except (TypeError, ValueError):
            return None
        return value if value > 0 else None

    card = query.get("card") if isinstance(query.get("card"), dict) else {}
    try:
        offset = max(0, int(query.get("offset") or 0))
    except (TypeError, ValueError):
        offset = 0
    try:
        limit = min(MOST, max(1, int(query.get("limit") or PAGE)))
    except (TypeError, ValueError):
        limit = PAGE
    mark = query.get("mark") if query.get("mark") in MARKS else ""
    return {"words": str(query.get("words") or "").strip()[:500],
            "card": {"source": str(card.get("source") or ""), "name": str(card.get("name") or "")} if card.get("name") else None,
            "model": model_file(query["model"]) if query.get("model") else "",
            # Any of these: a family is asked for by its checkpoints.
            "models": [model_file(name).lower() for name in query["models"]] if isinstance(query.get("models"), list) else None,
            "lora": str(query.get("lora") or "").strip(),
            "since": number("since"), "until": number("until"), "mark": mark, "offset": offset, "limit": limit}


def _matches(record, query):
    # type: (Dict[str, Any], Dict[str, Any]) -> bool
    params = record.get("params") or {}
    if query["words"]:
        text = ("%s\n%s" % (params.get("prompt") or "", params.get("negative") or "")).lower()
        if not all(word in text for word in query["words"].lower().split()):
            return False
    if query["card"] and (query["card"]["source"], query["card"]["name"]) not in _cards_of(params):
        return False
    if query["models"] is not None and (not params.get("model") or model_file(params["model"]).lower() not in query["models"]):
        return False
    if query["model"] and model_file(params.get("model") or "").lower() != query["model"].lower():
        return False
    if query["lora"] and query["lora"].lower() not in [name.lower() for name in loras_of(params.get("prompt"))]:
        return False
    made = float(record.get("created") or 0)
    if query["since"] is not None and made < query["since"]:
        return False
    if query["until"] is not None and made >= query["until"]:
        return False
    mark = query["mark"]
    if mark == "picked" and not (record.get("picked") or record.get("chosen")):
        return False
    if mark == "rejected" and not record.get("rejected"):
        return False
    if mark == "unmarked" and (record.get("picked") or record.get("chosen") or record.get("rejected")):
        return False
    return True


def search(records, query, title_of=None):
    # type: (List[Dict[str, Any]], Any, Any) -> Dict[str, Any]
    """The pictures of the sheets that match a query, the newest first.

    records: the library's records in the order of making (Library.records()). title_of(source,
    name) gives a card's title and category, or None. The answer: "pictures" (one page of them,
    each its record with "final"), "total" (how many on disk match), "gone" (how many matched but
    were thrown away), and in "choices" what the filters can be set to: the checkpoints, LoRAs
    and cards of the pictures on disk, each with how many pictures have it."""
    query = clean(query)
    finals = {}  # type: Dict[str, str]
    for record in records:
        if record.get("kind") == "final" and record.get("parent") and not record.get("gone"):
            finals[record["parent"]] = record["id"]  # in the order of making: the newest wins
    drafts = [record for record in records if record.get("kind", "draft") == "draft"]
    kept = [record for record in drafts if not record.get("gone")]
    found = []  # type: List[Dict[str, Any]]
    gone = 0
    for record in drafts:
        if not _matches(record, query):
            continue
        if record.get("gone"):
            gone += not record.get("binned")  # deleted by the user: nothing to tell of
        else:
            found.append(record)
    found.sort(key=lambda record: -float(record.get("created") or 0))
    page = found[query["offset"]:query["offset"] + query["limit"]]
    return {"pictures": [dict(record, final=finals.get(record["id"], "")) for record in page],
            "total": len(found), "gone": gone, "offset": query["offset"], "choices": choices(kept, title_of)}


def choices(records, title_of=None):
    # type: (Iterable[Dict[str, Any]], Any) -> Dict[str, Any]
    """The checkpoints, LoRAs and cards of these pictures, the most used first, and the oldest
    and newest date."""
    models = {}  # type: Dict[str, int]
    loras = {}  # type: Dict[str, Any]
    cards = {}  # type: Dict[Tuple[str, str], int]
    first = last = None
    for record in records:
        params = record.get("params") or {}
        if params.get("model"):
            name = model_file(params["model"])
            models[name] = models.get(name, 0) + 1
        for name in loras_of(params.get("prompt")):
            entry = loras.setdefault(name.lower(), [name, 0])
            entry[1] += 1
        for key in _cards_of(params):
            cards[key] = cards.get(key, 0) + 1
        made = float(record.get("created") or 0)
        if made:
            first = made if first is None else min(first, made)
            last = made if last is None else max(last, made)

    def titled(key):
        known = title_of(key[0], key[1]) if title_of else None
        known = known if isinstance(known, dict) else {}
        return {"source": key[0], "name": key[1], "title": known.get("title") or key[1],
                "category": known.get("category") or "", "count": cards[key]}

    return {"models": [{"name": name, "count": count} for name, count in sorted(models.items(), key=lambda item: (-item[1], item[0].lower()))],
            "loras": [{"name": name, "count": count} for name, count in sorted(loras.values(), key=lambda item: (-item[1], item[0].lower()))],
            "cards": [titled(key) for key in sorted(cards, key=lambda key: (-cards[key], key[1].lower()))],
            "first": first, "last": last}

