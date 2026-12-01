"""Style Grid's {sg:...} and {sgd:...} tokens in a prompt, resolved to cards.

Taken from Style Grid (sd-webui-style-organizer, stylegrid/wildcards.py and stylegrid/deck.py),
so a prompt written for it means the same here; see SOURCES.md. Python 3.9, no host.

{sg:CATEGORY} is a card of that category drawn at random, the same for the same seed and
picture; {sg:CATEGORY:spec} draws from a slice: names (without the category's prefix) separated
by commas, "-name" leaving one out, "name*" every name that starts so. {sgd:...} draws as from
a deck over the pictures of a sheet: no card again before every card has come. A token whose
category no pack has is kept through three passes (it may be made by another token), then
left out. The negative takes the card each positive token drew.
"""
import hashlib
import random
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

TOKEN_SG = "sg"
TOKEN_SGD = "sgd"
TOKEN_PATTERN = re.compile(r"\{(sgd?):([^}]+)\}", re.IGNORECASE)
SEPARATOR = ","
DECK_ID_SEPARATOR = "|"
PASSES = 3

Pick = Tuple[Tuple[str, str, str], Dict[str, Any]]   # (kind, category, spec), the card


def has_tokens(text):
    # type: (Any) -> bool
    return bool(TOKEN_PATTERN.search(str(text or "")))


def parse(inner):
    # type: (str) -> Tuple[str, Optional[str]]
    """(category, spec) of a token's inside: split at the first ":"."""
    left, sep, right = inner.partition(":")
    category = left.strip().lower()
    return (category, (right.strip() or None)) if sep else (category, None)


def normalized(spec):
    # type: (Optional[str]) -> str
    if spec is None:
        return ""
    return SEPARATOR.join(sorted(part.strip() for part in spec.lower().split(SEPARATOR) if part.strip()))


def deck_pool(pool):
    # type: (Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]
    """Cards of one content once, the first kept, in the order of that content."""
    seen, unique = set(), []
    for entry in pool:
        key = (entry.get("prompt") or "", entry.get("negative_prompt") or "")
        if key not in seen:
            seen.add(key)
            unique.append(entry)
    unique.sort(key=lambda entry: (entry.get("prompt") or "", entry.get("negative_prompt") or ""))
    return unique


def _matches(name, pattern, glob):
    name, pattern = (name or "").lower(), pattern.lower()
    return name.startswith(pattern) if glob else name == pattern


def slice_of(candidates, category, spec):
    # type: (Sequence[Dict[str, Any]], str, Optional[str]) -> List[Dict[str, Any]]
    """The candidates a spec keeps: the union of its includes (all when it has none), less
    its excludes. Names are compared as CATEGORY_name, case aside."""
    if not spec:
        return list(candidates)
    includes, excludes = [], []
    for raw in spec.split(SEPARATOR):
        entry = raw.strip()
        if not entry:
            continue
        leave = entry.startswith("-")
        body = entry[1:].strip() if leave else entry
        if not body:
            continue
        glob = body.endswith("*")
        pattern = "%s_%s" % (category.upper(), body[:-1] if glob else body)
        (excludes if leave else includes).append((pattern, glob))
    if includes:
        chosen, seen = [], set()
        for card in candidates:
            if any(_matches(card.get("name", ""), pattern, glob) for pattern, glob in includes) and id(card) not in seen:
                seen.add(id(card))
                chosen.append(card)
    else:
        chosen = list(candidates)
    return [card for card in chosen if not any(_matches(card.get("name", ""), pattern, glob) for pattern, glob in excludes)]


def _epoch_seed(base_seed, deck_id, epoch):
    material = ("%s\x1f%s\x1f%s" % (base_seed, deck_id, epoch)).encode("utf-8")
    return int.from_bytes(hashlib.sha256(material).digest()[:16], "big")


def _shuffled(count, rng):
    order = list(range(count))
    for index in range(count - 1, 0, -1):
        other = int(rng.random() * (index + 1))
        order[index], order[other] = order[other], order[index]
    return order


def deck_position(count, base_seed, deck_id, index):
    # type: (int, int, str, int) -> int
    """The place in a deck of `count` for draw `index`: each run of `count` draws is a
    permutation, and a run never starts with the card the last one ended with."""
    if count <= 0 or index < 0:
        raise ValueError("A deck needs cards and a draw from 0 on.")
    if count == 1:
        return 0
    epoch, offset = index // count, index % count
    previous, current = None, []  # type: Optional[List[int]], List[int]
    for one in range(epoch + 1):
        current = _shuffled(count, random.Random(_epoch_seed(base_seed, deck_id, one)))
        if one > 0 and previous is not None and current[0] == previous[-1]:
            current[0], current[1] = current[1], current[0]
        previous = current
    return current[offset]


def dice(seed, index):
    # type: (int, int) -> random.Random
    """The draws of one picture: a fixed seed draws the same cards again."""
    return random.Random("%s%s%s" % (seed, DECK_ID_SEPARATOR, index))


def resolve(text, by_category, field="prompt", seed=0, index=0, paired=()):
    # type: (str, Dict[str, List[Dict[str, Any]]], str, int, int, Sequence[Pick]) -> Tuple[str, List[Pick]]
    """The text with its tokens replaced by `field` of the cards drawn, and the picks in the
    order of the tokens. `paired`: the positive's picks, which the negative's tokens take."""
    picker = dice(seed, index)
    queues = {}  # type: Dict[Tuple[str, str, str], List[Dict[str, Any]]]
    for key, card in paired:
        queues.setdefault(key, []).append(card)
    seen = {}  # type: Dict[Tuple[str, str, str], int]
    picks = []  # type: List[Pick]
    for _ in range(PASSES):
        if not TOKEN_PATTERN.search(text):
            return text, picks
        totals = {}  # type: Dict[Tuple[str, str], int]
        for match in TOKEN_PATTERN.finditer(text):
            if match.group(1).lower() == TOKEN_SGD:
                category, spec = parse(match.group(2))
                totals[(category, normalized(spec))] = totals.get((category, normalized(spec)), 0) + 1
        running = {}  # type: Dict[Tuple[str, str], int]

        def replace(match):
            kind = match.group(1).lower()
            category, spec = parse(match.group(2))
            candidates = by_category.get(category)
            if not candidates:
                return match.group(0)
            pool = slice_of(candidates, category, spec) if spec else candidates
            if spec and not pool:
                return ""
            key = (kind, category, normalized(spec))
            draw = 0
            if kind == TOKEN_SGD:
                draw = running.get(key[1:], 0)
                running[key[1:]] = draw + 1
            number = seen.get(key, 0)
            seen[key] = number + 1
            queue = queues.get(key, [])
            if number < len(queue):
                card = queue[number]
            elif kind == TOKEN_SG:
                card = picker.choice(pool)
            else:
                deck = deck_pool(pool)
                counter = index * totals[key[1:]] + draw
                card = deck[deck_position(len(deck), int(seed), "%s%s%s" % (category, DECK_ID_SEPARATOR, key[2]), counter)]
            picks.append((key, card))
            return card.get(field, "") or ""

        text = TOKEN_PATTERN.sub(replace, text)
    return TOKEN_PATTERN.sub("", text), picks
