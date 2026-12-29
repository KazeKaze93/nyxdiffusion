"""What a LoRA file is called by in a prompt, <lora:NAME:WEIGHT>.

Its file's name without folder and ending, as in the A1111 family. Where several files of the
folders share one, the first keeps it, so that words written before mean the file they always
meant, and each of the others is called by its folder too: <lora:style/ink:1>, <lora:./ink:1> for
one in no folder. app/server/src/lora_names.rs finds a name the same way.
"""
import os
import re
from typing import Dict, Iterable, List, Mapping, Optional, Tuple

LORA_TAG = re.compile(r"<lora:([^:>]+)(?::([^:>]*))?(?::[^>]*)?>", re.IGNORECASE)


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
    # type: (str) -> Tuple[str, List[Tuple[str, float]]]
    """A prompt with the <lora:NAME:WEIGHT> tags of the A1111 family taken out of it, and the
    tags as (name, weight), each name once. ComfyUI does not read such tags; the host loads
    the LoRAs they name. A tag with no weight, or one that is no number, counts as 1."""
    found = []  # type: List[Tuple[str, float]]

    def take(match):
        name = match.group(1).strip()
        try:
            weight = float(match.group(2)) if match.group(2) not in (None, "") else 1.0
        except ValueError:
            weight = 1.0
        if name and name.lower() not in [known.lower() for known, _ in found]:
            found.append((name, weight))
        return ""

    text = LORA_TAG.sub(take, prompt or "")
    # The commas the tags stood between are left behind: one comma between two tags is enough.
    text = re.sub(r"[ \t]*,(?:[ \t]*,)+", ",", text)
    text = re.sub(r"^[\s,]+|[\s,]+$", "", text)
    return text, found
