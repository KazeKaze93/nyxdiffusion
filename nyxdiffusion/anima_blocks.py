"""LoRAs of Anima 2B on Anima 2.9B.

Anima as it was published has 28 blocks. The 2.9B models trained further from it have 40: the 28,
in their order, with a new one put in at each of the places of ADDED (a copy of the block before
it, trained on). A LoRA names the blocks by number, so one made for 28 lands on other blocks of
the 40 than those it was taught on, and the picture washes out. Here its numbers are changed to
where its blocks stand; the new blocks get nothing. The file is not touched.

A LoRA says nowhere for how many blocks it was made, so that is told from what there is (made_for).
One taught on 2.9B may touch a few blocks alone: that all its numbers are under 28 is no proof.
What cannot be told is left as it is written, and the user can say it in the words:
<lora:NAME:1:lbw=2B> or lbw=2.9B (nyxdiffusion.lora_blocks).

Plain Python, nothing of a host. The server tells the same for the page (models.rs, anima_blocks).
"""
import re
from typing import Any, Dict, Iterable, Optional

FIRST, DEEP = 28, 40
ADDED = (2, 5, 8, 11, 14, 17, 21, 24, 27, 30, 33, 36)
PLACES = tuple(number for number in range(DEEP) if number not in ADDED)
CHOICES = {"2B": FIRST, "2.9B": DEEP}

# The names ComfyUI reads a LoRA of Anima by: "diffusion_model.blocks.3.mlp…" and kohya's
# "lora_unet_blocks_3_mlp…". The blocks of the text adapter have "llm_adapter" before them.
BLOCK = re.compile(r"^(diffusion_model\.|lora_unet_)blocks([._])(\d+)([._])")
SAYS_DEEP = re.compile(r"(^|[^0-9])2[._ ]?9[ _-]?b(v[0-9]|[^a-z0-9]|$)")
SAYS_FIRST = re.compile(r"(^|[^0-9.,])2[ _-]?b(v[0-9]|[^a-z0-9]|$)|anima.{0,12}(base|preview)")


def _named(text):
    # type: (Any) -> int
    text = str(text or "").lower()
    return DEEP if SAYS_DEEP.search(text) else FIRST if SAYS_FIRST.search(text) else 0


def made_for(names, meta=None, called=""):
    # type: (Iterable[str], Optional[Dict[str, Any]], str) -> Optional[int]
    """For how many blocks the LoRA with these tensors was made; 0 when that cannot be told, None
    when it changes no block. By a block only a deeper model has; else by the model it was taught
    on, where its file names it; else by its touching each of the 28; else by its own name."""
    found = set(int(one.group(3)) for one in map(BLOCK.match, names) if one)
    if not found:
        return None
    if max(found) >= FIRST:
        return max(DEEP, max(found) + 1)
    meta = meta or {}
    taught = _named(meta.get("ss_sd_model_name"))
    if taught:
        return taught
    if len(found) == FIRST:
        return FIRST
    return next((said for said in map(_named, (meta.get("modelspec.title"), meta.get("ss_output_name"), called)) if said), 0)


def placed(state, blocks, meta=None, called="", choice=""):
    # type: (Dict[str, Any], int, Optional[Dict[str, Any]], str, str) -> Dict[str, Any]
    """The tensors of a LoRA by the names they have to be put on an Anima of `blocks` blocks: the
    very `state`, but for a LoRA for 28 on a model of 40. `choice`: what the user says it is for."""
    if blocks != DEEP:
        return state
    if any(int(one.group(3)) >= FIRST for one in map(BLOCK.match, state) if one):
        return state  # it names blocks 2B does not have, whatever is said of it
    told = made_for(state, meta, called)
    if told is None or CHOICES.get(choice, told) != FIRST:
        return state
    return dict((BLOCK.sub(lambda one: "%sblocks%s%d%s" % (one.group(1), one.group(2), PLACES[int(one.group(3))], one.group(4)), key), value)
                for key, value in state.items())
