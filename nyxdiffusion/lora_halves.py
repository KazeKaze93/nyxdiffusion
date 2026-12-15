"""LoRA files that change one layer twice, under two names (as InvokeAI reads them since its fix
#10570 of 2026-12-14).

Merge tools that join the keys of two SDXL LoRAs without renaming them write files where one UNet
layer is changed under the Stability AI name (`lora_unet_input_blocks_…`) and again under the
diffusers one (`lora_unet_down_blocks_…`). ComfyUI's `comfy.lora.load_lora` keeps one change per
layer, so the last name read wins and the other half of the file is lost without a word. Here
such a file is split into parts that each name a layer once: every part is put on the model, so
the halves add up, which is the merge the file stands for. A copy that holds the very same
weights as the first (a 1x1 factor kept as a matrix in one and as a (out, in, 1, 1) tensor in the
other counts as the same) is dropped, so it does not act twice.

Nothing here imports ComfyUI: `key_map` is what `comfy.lora.model_lora_keys_unet` /
`model_lora_keys_clip` give ({the LoRA's name of a layer: the model's key, or (key, slice)}).
"""

from typing import Any, Dict, List


def module_of(key):
    # type: (str) -> str
    """The layer a key of a kohya-style file belongs to: what comes before its first dot."""
    return key.split(".", 1)[0]


def _flat(value):
    # type: (Any) -> Any
    """A 1x1 convolution factor as the matrix it is."""
    shape = tuple(getattr(value, "shape", ()))
    if len(shape) == 4 and shape[2:] == (1, 1):
        return value.reshape(shape[0], shape[1])
    return value


def _same(one, other):
    # type: (Dict[str, Any], Dict[str, Any]) -> bool
    """Two copies of a layer's tensors ({ending: tensor}) that hold the same weights."""
    if set(one) != set(other):
        return False
    for ending, value in one.items():
        left, right = _flat(value), _flat(other[ending])
        if tuple(getattr(left, "shape", ())) != tuple(getattr(right, "shape", ())):
            return False
        if hasattr(left, "equal"):
            if not left.equal(right):
                return False
        elif not (left == right).all():
            return False
    return True


def _target(found):
    # type: (Any) -> Any
    """A key_map value made hashable: a key, or (key, slice as a tuple)."""
    if isinstance(found, (list, tuple)):
        return tuple(tuple(part) if isinstance(part, (list, tuple)) else part for part in found)
    return found


def parts(state, key_map):
    # type: (Dict[str, Any], Dict[str, Any]) -> List[Dict[str, Any]]
    """The file `state` as parts that each change a layer of the model once. Nearly every file
    is one part, the very `state` given; a file that names a layer under two (or more) names
    gives one more part for each further copy, the same copies dropped."""
    by_module = {}  # type: Dict[str, Dict[str, Any]]
    for key, value in state.items():
        module = module_of(key)
        if module in key_map:
            by_module.setdefault(module, {})[key[len(module):]] = value
    names_of = {}  # type: Dict[Any, List[str]]
    for module in by_module:
        names_of.setdefault(_target(key_map[module]), []).append(module)
    doubled = [sorted(names) for names in names_of.values() if len(names) > 1]
    if not doubled:
        return [state]
    moved = {}  # type: Dict[str, int]  (a further copy: the part it goes to)
    dropped = set()
    for names in doubled:
        first, rest = names[0], names[1:]
        kept = [by_module[first]]
        for name in rest:
            if any(_same(by_module[name], one) for one in kept):
                dropped.add(name)
                continue
            kept.append(by_module[name])
            moved[name] = len(kept) - 1
    split = [{} for _ in range(1 + max(moved.values() or [0]))]  # type: List[Dict[str, Any]]
    for key, value in state.items():
        module = module_of(key)
        if module in dropped:
            continue
        split[moved.get(module, 0)][key] = value
    return [part for part in split if part]
