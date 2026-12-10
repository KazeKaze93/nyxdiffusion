"""A check after a sheet with regions: is each region's character where its region is?

Each region's part of the picture (regions.spans) is read by the booru tagger
(nyxdiffusion/tagger.py). A region's own words are its tags that the tagger knows and that no other
region and not the base words have: what tells its character apart (hair, eyes, clothes). The
region holds when at least HOLDS of its own words are found in its part and none of another
region's: one that shows the neighbour's hair or clothes has taken some of the neighbour's
look.

Where faces are found (the host's face detector), each is given to the region its middle is in,
and the figure below it is read: a character standing at a border is read whole, wherever the
border falls; a figure stops halfway to a face that reaches into it, so two characters standing
close are not read with each other's look. Without faces, each region's part of the frame is
read, cut a little inside its region so a neighbour at the border is not taken for a leak.

Plain Python; the tagger is given.
"""
import re
from typing import Any, Callable, Dict, List, Sequence, Set

from .words import is_sentences

from . import regions

HOLDS = 0.5
GENERAL = 0.3    # the tagger's threshold for a part: a part is small, its tags less sure
INSET = 0.04     # of the frame: a part is cut this far inside its region at a border with another
FIGURE_WIDE = 1.6  # of a face's width, to each side of its middle: the figure below it
FIGURE_LONG = 5.0  # of a face's width, down from its top


def words_of(text, known):
    # type: (str, Set[str]) -> Set[str]
    """The booru tags a prompt names, as the tagger writes them with spaces: weights,
    brackets, LoRA tags and BREAK left out, and only tags the tagger knows."""
    text = re.sub(r"<[^>]*>", " ", str(text or ""))
    sentences = is_sentences(text)
    found = set()
    for part in re.split(r"[,\n]|\bBREAK\b", text):
        # Escaped brackets are the tag's own ("smile \(expression\)"); the others are weights.
        word = part.replace("\\(", "\x01").replace("\\)", "\x02")
        word = re.sub(r"[()\[\]{}]", "", re.sub(r":\s*-?[\d.]+\s*[)\]]*\s*$", "", word))
        word = word.replace("\x01", "(").replace("\x02", ")").strip().lower().replace("_", " ")
        if word and word in known:
            found.add(word)
        elif sentences and len(word.split()) >= 2:
            # A clause of a sentence: the tags named inside it, the longest first.
            found.update(_named_in(word, known))
    return found


def _named_in(clause, known, longest=4):
    # type: (str, Set[str], int) -> Set[str]
    """The tags the tagger knows named inside a clause, as runs of up to `longest` words; a
    word in a longer tag found is not taken again on its own."""
    tokens = re.findall(r"[a-z0-9']+", clause)
    taken = [False] * len(tokens)
    found = set()
    for size in range(min(longest, len(tokens)), 0, -1):
        for start in range(len(tokens) - size + 1):
            if any(taken[start:start + size]):
                continue
            run = " ".join(tokens[start:start + size])
            if run in known:
                found.add(run)
                for place in range(start, start + size):
                    taken[place] = True
    return found


def boxes(width, height, given):
    # type: (int, int, Dict[str, Any]) -> List[Any]
    """Each region's part of a picture as a PIL box, a little inside the region where it borders another."""
    if (given.get("layout") or "bands") != "bands":
        # A grid's cells and painted parts: the bounding box of each part's mask.
        made = []
        for part in regions.hard_masks(given, width, height):
            found = part.nonzero()
            if not found.shape[0]:
                made.append((0, 0, 1, 1))
                continue
            top, left = [int(value) for value in found.min(0).values]
            bottom, right = [int(value) + 1 for value in found.max(0).values]
            made.append((left, top, right, bottom))
        return made
    made = []
    for start, end in regions.spans(given.get("ratios") or []):
        if given.get("across", True):
            left, right = (start + INSET if start > 0 else 0.0), (end - INSET if end < 1.0 - 1e-6 else 1.0)
            made.append((int(left * width), 0, max(int(left * width) + 1, int(right * width)), height))
        else:
            top, bottom = (start + INSET if start > 0 else 0.0), (end - INSET if end < 1.0 - 1e-6 else 1.0)
            made.append((0, int(top * height), width, max(int(top * height) + 1, int(bottom * height))))
    return made


def figure(face, width, height):
    # type: (Any, int, int) -> Any
    """The box of the figure a face belongs to, guessed from the face: wider than it, from a
    little above it far down, inside the picture. Hair, eyes and clothes are in it."""
    x0, y0, x1, y1 = face
    side = max(1.0, float(x1 - x0))
    middle = (x0 + x1) / 2.0
    return (int(max(0, middle - FIGURE_WIDE * side)), int(max(0, y0 - 0.5 * side)),
            int(min(width, middle + FIGURE_WIDE * side)), int(min(height, y0 + FIGURE_LONG * side)))


def owner(point, width, height, given):
    # type: (Any, int, int, Dict[str, Any]) -> int
    """The region a point of the picture lies in."""
    if (given.get("layout") or "bands") != "bands":
        x, y = min(width - 1, max(0, int(point[0]))), min(height - 1, max(0, int(point[1])))
        for number, part in enumerate(regions.hard_masks(given, width, height)):
            if bool(part[y, x]):
                return number
        return -1
    share = point[0] / float(width) if given.get("across", True) else point[1] / float(height)
    for number, (start, end) in enumerate(regions.spans(given.get("ratios") or [])):
        if start <= share < end or (number == len(given.get("ratios") or []) - 1 and share >= end):
            return number
    return -1


def parts(image, given, faces):
    # type: (Any, Dict[str, Any], Any) -> List[List[Any]]
    """For each region, the boxes to read: the figures of the faces found in it (by the face's
    middle), or, with no faces given, the region's own part of the frame."""
    if faces is None:
        return [[box] for box in boxes(image.width, image.height, given)]
    made = [[] for _ in given.get("prompts") or []]  # type: List[List[Any]]
    for face, box in zip(faces, figures(faces, image.width, image.height)):
        number = owner(((face[0] + face[2]) / 2.0, (face[1] + face[3]) / 2.0), image.width, image.height, given)
        if 0 <= number < len(made):
            made[number].append(box)
    return made


def figures(faces, width, height):
    # type: (Sequence[Any], int, int) -> List[Any]
    """The figure of each face (figure()), kept clear of the others: where another face reaches
    into a figure, the figure stops halfway between the two faces' middles, across the way they lie
    apart (side by side, or one above the other). Two characters standing close would otherwise
    each be read with the other's hair and clothes, and neither would hold."""
    middles = [((face[0] + face[2]) / 2.0, (face[1] + face[3]) / 2.0) for face in faces]
    made = []
    for face, (x, y) in zip(faces, middles):
        box = list(figure(face, width, height))
        for other, (ox, oy) in zip(faces, middles):
            # Only a face that reaches into this figure is in the way.
            if other is face or other[0] >= box[2] or other[2] <= box[0] or other[1] >= box[3] or other[3] <= box[1]:
                continue
            # The axis they lie apart along: the one where their middles are further apart.
            axis, mine, theirs = (0, x, ox) if abs(ox - x) >= abs(oy - y) else (1, y, oy)
            half = int((mine + theirs) / 2.0)
            if theirs < mine:
                box[axis] = max(box[axis], half)
            elif theirs > mine:
                box[axis + 2] = min(box[axis + 2], half)
        made.append(tuple(box))
    return made


def check(image, prompt, given, read, known, faces=None):
    # type: (Any, str, Dict[str, Any], Callable[[Any], Set[str]], Set[str], Any) -> Dict[str, Any]
    """The check of one picture: {"holds": every region holds, "by": "faces" or "regions",
    "regions": [{"own", "found", "others", "share", "figures", "holds"}]}. read(part) gives the
    tags a part shows, written with spaces. faces: the face boxes found in the picture, each
    read as the figure below it in the region its middle is in; a region with none holds not.
    None: each region's own part of the frame is read instead."""
    base = words_of(prompt, known)
    each = [words_of(text, known) - base for text in given.get("prompts") or []]
    own = [words - set().union(*(other for index, other in enumerate(each) if index != number)) for number, words in enumerate(each)]
    made = []
    for number, found in enumerate(parts(image, given, faces)):
        seen = set()  # type: Set[str]
        for box in found:
            seen |= read(image.crop(box))
        mine = sorted(own[number] & seen)
        theirs = sorted(set().union(*(words for index, words in enumerate(own) if index != number)) & seen)
        share = len(mine) / float(len(own[number])) if own[number] else None
        holds = share is not None and share >= HOLDS and not theirs and bool(found)
        made.append({"own": sorted(own[number]), "found": mine, "others": theirs, "figures": len(found),
                     "share": None if share is None else round(share, 2), "holds": holds})
    told = [one for one in made if one["share"] is not None]
    return {"holds": bool(told) and all(one["holds"] for one in told), "by": "regions" if faces is None else "faces",
            "regions": made}
