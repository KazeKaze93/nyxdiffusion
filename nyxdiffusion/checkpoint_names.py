"""Which checkpoint here a picture or a recipe means by a name.

A1111 writes the file's name without its ending and its folder, and beside it the first ten signs
of its sha256 ("Model: nyx, Model hash: 0123abcdef"). Files of one name in several folders are told
apart by that hash where the sha256 of the files here is known; else the first of them is taken and
the user is told. app/server/src/checkpoint_names.rs finds a name the same way.
"""
import re
from typing import Callable, List, NamedTuple, Optional, Tuple

HASH = "modelHash"  # where a picture's params keep what A1111 wrote as "Model hash"
ENDING = re.compile(r"\.(safetensors|ckpt|pt|pth|sft|gguf)$", re.IGNORECASE)
WRITTEN = re.compile(r"\s*\[([0-9a-f]+)\]$")  # "nyx.safetensors [0123abcdef]"
# Older versions wrote eight signs of another sum, which tells nothing here.
CODE = re.compile(r"^[0-9a-f]{10,64}$")

Found = NamedTuple("Found", [
    ("name", Optional[str]),  # the host's own name of it, None when it is not here
    ("alike", int),  # how many files here it may be
    ("other", bool),  # the hash says that the file of that name here is another one
])


def _path(name):
    # type: (str) -> str
    return WRITTEN.sub("", name).replace("\\", "/").lower()


def find(name, code, models, sha_of):
    # type: (str, Optional[str], List[str], Callable[[str], str]) -> Found
    """The one of `models` that `name` means. `code`: the hash written beside it. `sha_of`: the
    sha256 of a model by its name here, "" while it is not known."""
    if not name:
        return Found(None, 0, False)
    if name in models:
        return Found(name, 1, False)
    wanted = _path(name)
    bare = not ENDING.search(wanted)

    def at(model):
        # type: (str) -> str
        path = _path(model)
        return ENDING.sub("", path) if bare else path

    last = wanted.rsplit("/", 1)[-1]
    alike = [model for model in models if at(model).rsplit("/", 1)[-1] == last]
    if "/" in wanted:
        alike = [model for model in alike if ("/" + at(model)).endswith("/" + wanted)] or alike
    written = WRITTEN.search(name)
    code = (code or (written.group(1) if written else "")).strip().lower()
    if CODE.match(code):
        shas = dict((model, sha_of(model)) for model in models)
        same = next((model for model in alike + models if shas[model].startswith(code)), None)
        if same is not None:
            return Found(same, 1, False)
        unknown = [model for model in alike if not shas[model]]
        if alike and not unknown:
            return Found(alike[0], 1, True)
        alike = unknown
    return Found(alike[0] if alike else None, len(alike), False)


def with_hash(name, code):
    # type: (str, str) -> str
    """A name with its hash after it, as A1111 lists its checkpoints."""
    return name if not code or WRITTEN.search(name) else "%s [%s]" % (name, code)


def wanted(name, code):
    # type: (Any, str) -> Any
    """The name to look for: the one written, else the hash alone as find() takes it. Older versions' eight signs tell nothing."""
    return name or ("[%s]" % code.strip().lower() if re.match(r"^\s*[0-9a-fA-F]{10,64}\s*$", code or "") else "")


def hash_in(other):
    # type: (List[dict]) -> str
    """What A1111 wrote as "Model hash", of the keys read_parameters does not use."""
    return next((str(one["value"]).strip().lower() for one in other if one.get("key") == "Model hash"), "")


def said(name, found):
    # type: (str, Found) -> List[Tuple[str, List[str]]]
    """What a job has to say of a checkpoint that was not certain: (its note, [the name, the one used])."""
    kind = "alike" if found.alike > 1 else "other" if found.other else ""
    return [(kind, [_shown(name), found.name or ""])] if kind else []


def note(name, found):
    # type: (str, Found) -> str
    """What a recipe says of a checkpoint that was not certain."""
    if found.alike > 1:
        return "Several checkpoints here are called %s: %s is used." % (_shown(name), found.name)
    return "The checkpoint %s here is another file than the one the picture was made with." % found.name if found.other else ""


def _shown(name):
    # type: (str) -> str
    return WRITTEN.sub("", name).replace("\\", "/").rsplit("/", 1)[-1]
