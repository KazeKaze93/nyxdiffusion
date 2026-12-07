"""Whether two models can be mixed (request["mix"]): both hosts mix with ComfyUI's
ModelMergeSimple, which only changes the first model's weights that the second has under the
same name, and of those only the ones of the same shape. Two models of different kinds give a
pass that is not what it says: an Anima model and an SDXL checkpoint share no weight at all, so
nothing is mixed; SD 1.5 and SDXL share some names, so a few weights are mixed and the rest not.
Such a mix is refused before the second model is loaded.

What a model file holds is read from its safetensors header only (model_index.read_safetensors),
the weights themselves are not loaded. Plain Python, nothing of a host.
"""
import os
from typing import Dict, Optional, Tuple

from . import model_index

# Of the first model's weights, the share the second must have under the same name and with the
# same shape for the two to be of one kind. Two checkpoints of one kind have all of them.
SAME_KIND = 0.95
# What a model's weights are called under, in a whole checkpoint and in a file of the model alone.
PREFIXES = ("model.diffusion_model.", "diffusion_model.", "net.")


def weights_of(path):
    # type: (str) -> Tuple[Dict[str, Tuple[int, ...]], str]
    """The diffusion model's weights of a file, {name without its prefix: shape}, and the kind
    of model it is ("SDXL", "Anima"...; "" when it cannot be told). ({}, "") for a file whose
    header cannot be read."""
    meta, header = model_index.read_safetensors_shapes(path)
    if not header:
        return {}, ""
    whole = any(name.startswith(PREFIXES[0]) for name in header)
    made = {}
    for name, shape in header.items():
        if whole and not name.startswith(PREFIXES[0]):
            continue  # a whole checkpoint's text encoders and VAE are not mixed
        for prefix in PREFIXES:
            if name.startswith(prefix):
                name = name[len(prefix):]
                break
        made[name] = shape
    return made, model_index.base_of(meta) or model_index.base_by_tensors(list(header))


def problem(first, second, first_family=None, second_family=None):
    # type: (str, str, Optional[str], Optional[str]) -> Optional[str]
    """Why the model at path `second` cannot be mixed into the one at `first`, or None. The
    families are the hosts' own (Anima, Z-Image...), None for a checkpoint: two that are known
    and differ are told apart without reading the files. A file whose header cannot be read is
    not refused: what it holds cannot be told."""
    first_name, second_name = _name(first), _name(second)
    if first_family and second_family and first_family != second_family:
        return _sentence(first_name, first_family, second_name, second_family)
    mine, my_kind = weights_of(first)
    theirs, their_kind = weights_of(second)
    if not mine or not theirs:
        return None
    same = sum(1 for name, shape in mine.items() if theirs.get(name) == shape)
    if same >= SAME_KIND * len(mine):
        return None
    return _sentence(first_name, my_kind or first_family or "", second_name, their_kind or second_family or "")


def _name(path):
    # type: (str) -> str
    return os.path.splitext(os.path.basename(str(path).replace("\\", "/")))[0]


def _sentence(first, first_kind, second, second_kind):
    # type: (str, str, str, str) -> str
    def said(name, kind):
        return "%s (%s)" % (name, kind) if kind else name

    return ("Mix in needs two models of one kind: %s cannot take the weights of %s. Choose a second model of the same kind."
            % (said(first, first_kind), said(second, second_kind)))
