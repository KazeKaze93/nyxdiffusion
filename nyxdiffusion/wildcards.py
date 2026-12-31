"""Style Grid's {sg:...} and {sgd:...} tokens in a prompt, resolved to cards.

Taken from Style Grid (sd-webui-style-organizer, stylegrid/wildcards.py and stylegrid/deck.py),
so a prompt written for it means the same here; see SOURCES.md. Python 3.9, no host.

{sg:CATEGORY} is a card of that category drawn at random, the same for the same seed and
picture; {sg:CATEGORY:spec} draws from a slice: names (without the category's prefix) separated
by commas, "-name" leaving one out, "name*" every name that starts so. {sgd:...} draws as from
a deck over the pictures of a sheet: no card again before every card has come. A token whose
category no pack has is kept through three passes (it may be made by another token), then
left out. The negative takes the card each positive token drew.

Variants, {a|b}, and wildcard lists, __name__, as Dynamic Prompts writes them: see expand().

These are the rules; a sheet's pictures are drawn by the app's server when the sheet is asked for
(app/server/src/wildcards.rs, held to this module by tests/test_expand_rust.py). The engine itself
reads the lists here for GET /options.
"""
import fnmatch
import hashlib
import io
import os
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


def _pack_word(source):
    # type: (str) -> str
    low = (source or "").lower()
    return low[:-4] if low.endswith(".csv") else low


def candidates_of(category, by_category):
    # type: (str, Dict[str, List[Dict[str, Any]]]) -> Tuple[str, List[Dict[str, Any]]]
    """A token's category as (its category, the cards it draws from): {sg:hair@my_pack} draws
    from that one pack, {sg:hair} from all of them. A category whose own name has an @ is itself."""
    if category in by_category or "@" not in category:
        return category, by_category.get(category) or []
    bare, _, pack = category.rpartition("@")
    bare, pack = bare.strip(), _pack_word(pack.strip())
    return bare, [card for card in by_category.get(bare) or [] if _pack_word(card.get("source", "")) == pack]


def normalized(spec):
    # type: (Optional[str]) -> str
    if spec is None:
        return ""
    return SEPARATOR.join(sorted(part.strip() for part in spec.lower().split(SEPARATOR) if part.strip()))


def distinct(pool):
    # type: (Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]
    """Cards of one content once, the first kept, in the order they stand. A style that several
    packs have is drawn no oftener than one that a single pack has."""
    seen, unique = set(), []
    for entry in pool:
        key = (entry.get("prompt") or "", entry.get("negative_prompt") or "")
        if key not in seen:
            seen.add(key)
            unique.append(entry)
    return unique


def deck_pool(pool):
    # type: (Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]
    """The same, in the order of their content."""
    return sorted(distinct(pool), key=lambda entry: (entry.get("prompt") or "", entry.get("negative_prompt") or ""))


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
        raise ValueError("A deck needs styles and a draw count of 0 or more.")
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
            bare, candidates = candidates_of(category, by_category)
            if not candidates:
                return match.group(0)
            pool = slice_of(candidates, bare, spec) if spec else candidates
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
                card = picker.choice(distinct(pool))
            else:
                deck = deck_pool(pool)
                counter = index * totals[key[1:]] + draw
                card = deck[deck_position(len(deck), int(seed), "%s%s%s" % (category, DECK_ID_SEPARATOR, key[2]), counter)]
            picks.append((key, card))
            return card.get(field, "") or ""

        text = TOKEN_PATTERN.sub(replace, text)
    return TOKEN_PATTERN.sub("", text), picks


# ------------------------------------------------------------ variants and wildcard lists
#
# Dynamic Prompts' syntax (adieyal's dynamicprompts, MIT; see SOURCES.md), its random sampler:
# {a|b|c} one of them; {0.5::a|b} weighted (1 when not said); {2$$a|b|c} two of them, none
# twice, joined by ", "; {1-3$$...}, {-2$$...}, {2-$$...} a range of how many; {2$$ and $$a|b|c}
# joined by " and "; __name__ a line of the list name.txt, __folder/name__ in a folder, __colours*__
# and __people/**__ every list the pattern matches. A line and an option may hold variants and
# lists again. {sg:...} and {sgd:...} are Style Grid's tokens, left for resolve(); \{ and \} are
# braces as they are. A list no file has is left as written.

WILDCARD = re.compile(r"__([A-Za-z0-9_\-./*]+?)__")
_COUNT = re.compile(r"^\s*(\d*)\s*(-?)\s*(\d*)\s*\$\$")
_WEIGHT = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*::")
_STYLE_GRID = re.compile(r"^\{sgd?:", re.IGNORECASE)
DEPTH = 20
LIST_FILE = ".txt"
MAX_LIST_FILES = 50000
MAX_LIST_BYTES = 32 * 1024 * 1024
_read = {}  # type: Dict[str, Tuple[Tuple[int, int], List[str]]]


def has_variants(text):
    # type: (Any) -> bool
    """Whether the words have a variant or a wildcard list to draw."""
    text = str(text or "")
    for at, char in enumerate(text):
        if char == "{" and (at == 0 or text[at - 1] != "\\") and not _STYLE_GRID.match(text[at:]):
            return True
    return bool(WILDCARD.search(text))


def lines_of(data):
    # type: (str) -> List[str]
    """A list file's entries: its lines, without empty ones and those starting with #."""
    found = []
    for line in data.splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            found.append(line)
    return found


def read_lists(folder, extra=(), left_out=None):
    # type: (Optional[str], Sequence[Tuple[str, str]], Optional[Dict[str, Any]]) -> Dict[str, List[str]]
    """{name: entries} of the .txt lists in `folder` and its folders (named by their path in
    it, "/" between, lower case) and of `extra` (path, name) pairs; a name found twice keeps
    the first. A file that did not change is not read again. `left_out` is told what is not read: "large" the
    names of the lists over MAX_LIST_BYTES, "more" how many files there are past MAX_LIST_FILES."""
    global _read
    kept = {}  # type: Dict[str, Tuple[Tuple[int, int], List[str]]]
    large = []  # type: List[str]
    found = {}  # type: Dict[str, List[str]]
    paths = []  # type: List[Tuple[str, str]]
    if folder and os.path.isdir(folder):
        for root, dirs, files in os.walk(folder):
            dirs.sort(key=str.lower)
            for name in sorted(files, key=str.lower):
                if name.lower().endswith(LIST_FILE):
                    path = os.path.join(root, name)
                    relative = os.path.relpath(path, folder).replace(os.sep, "/")
                    paths.append((path, relative[:-len(LIST_FILE)]))
    paths.extend(extra)
    for path, name in paths[:MAX_LIST_FILES]:
        key = name.lower()
        if key in found or os.path.islink(path):
            continue
        try:
            about = os.stat(path)
            if about.st_size > MAX_LIST_BYTES:
                large.append(key)
                continue
            stamp = (about.st_mtime_ns, about.st_size)
            known = _read.get(path)
            if known is None or known[0] != stamp:
                with io.open(path, encoding="utf-8-sig", errors="replace") as handle:
                    known = (stamp, lines_of(handle.read()))
            kept[path] = known
            found[key] = known[1]
        except (IOError, OSError):
            continue
    _read = kept
    if left_out is not None:
        left_out["large"] = [name for name in large if name not in found]
        left_out["more"] = max(0, len(paths) - MAX_LIST_FILES)
    return found


def list_entries(name, lists):
    # type: (str, Dict[str, List[str]]) -> Optional[List[str]]
    """The entries a __name__ draws from: its list, or with * every list the pattern matches;
    None when none does."""
    key = name.lower()
    if "*" not in key:
        return lists.get(key)
    matched = [one for one in sorted(lists) if fnmatch.fnmatchcase(one, key)]
    if not matched:
        return None
    return [entry for one in matched for entry in lists[one]]


def _closing(text, at):
    # type: (str, int) -> int
    """Where the brace opened at `at` closes, -1 when it does not."""
    depth = 0
    index = at
    while index < len(text):
        char = text[index]
        if char == "\\":
            index += 2
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return index
        index += 1
    return -1


def _split_options(body):
    # type: (str) -> List[str]
    """A variant's options: its body cut at each | outside inner braces."""
    options, depth, start, index = [], 0, 0, 0
    while index < len(body):
        char = body[index]
        if char == "\\":
            index += 2
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
        elif char == "|" and depth == 0:
            options.append(body[start:index])
            start = index + 1
        index += 1
    options.append(body[start:])
    return options


def _variant(body, lists, rng, depth):
    # type: (str, Dict[str, List[str]], random.Random, int) -> str
    low, high, joiner = 1, 1, ", "
    count = _COUNT.match(body)
    if count and (count.group(1) or count.group(3) or count.group(2)):
        body = body[count.end():]
        if count.group(2):
            low = int(count.group(1)) if count.group(1) else 1
            high = int(count.group(3)) if count.group(3) else -1
        else:
            low = high = int(count.group(1) or count.group(3))
        cut = body.find("$$")
        if cut >= 0 and "|" not in body[:cut] and "{" not in body[:cut]:
            joiner, body = body[:cut], body[cut + 2:]
    options = _split_options(body)
    if len(options) == 1:
        alone = WILDCARD.fullmatch(options[0].strip())
        entries = list_entries(alone.group(1), lists) if alone else None
        if entries is not None:
            options = entries
    weighted = []
    for option in options:
        weight = _WEIGHT.match(option)
        weighted.append((float(weight.group(1)), option[weight.end():]) if weight else (1.0, option))
    if high < 0:
        high = len(weighted)
    low, high = max(0, min(low, len(weighted))), max(0, min(high, len(weighted)))
    many = rng.randint(min(low, high), high) if high else 0
    chosen = []
    pool = [one for one in weighted if one[0] > 0]
    for _ in range(min(many, len(pool))):
        total = sum(weight for weight, _ in pool)
        point = rng.random() * total
        for number, (weight, option) in enumerate(pool):
            point -= weight
            if point < 0 or number == len(pool) - 1:
                chosen.append(option)
                del pool[number]
                break
    return joiner.join(_expand(option, lists, rng, depth + 1).strip() for option in chosen)


def _expand(text, lists, rng, depth):
    # type: (str, Dict[str, List[str]], random.Random, int) -> str
    if depth > DEPTH:
        return text
    out = []
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\\" and index + 1 < len(text) and text[index + 1] in "{}":
            out.append(text[index:index + 2])
            index += 2
            continue
        if char == "{":
            end = _closing(text, index)
            if end < 0:
                out.append(text[index:])
                break
            if _STYLE_GRID.match(text[index:]):
                out.append(text[index:end + 1])
            else:
                out.append(_variant(text[index + 1:end], lists, rng, depth))
            index = end + 1
            continue
        found = WILDCARD.match(text, index) if char == "_" else None
        if found:
            entries = list_entries(found.group(1), lists)
            if entries:
                out.append(_expand(rng.choice(entries), lists, rng, depth + 1))
            else:
                out.append(found.group(0))
            index = found.end()
            continue
        out.append(char)
        index += 1
    return "".join(out)


def expand(text, lists, seed=0, index=0, salt=""):
    # type: (str, Dict[str, List[str]], int, int, str) -> str
    """The words with their variants and wildcard lists drawn, the same for the same seed,
    picture and salt (the prompt and the negative draw apart); \\{ and \\} become braces."""
    rng = random.Random("%s%s%s%svariants%s" % (seed, DECK_ID_SEPARATOR, index, DECK_ID_SEPARATOR, salt))
    made = _expand(str(text or ""), lists, rng, 0)
    return made.replace("\\{", "{").replace("\\}", "}")
