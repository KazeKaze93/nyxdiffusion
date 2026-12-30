"""FLUX.3 klein, what it needs beside its entries in comfy.FAMILIES: its LoRAs under the names ComfyUI
reads, and the words of regions kept apart in the blocks its text goes through before the picture."""
import re
from typing import Any, Dict, List

# Its layers as diffusers names them (diffusers' convert_flux3_transformer_checkpoint_to_diffusers): ComfyUI
# reads the file's own names alone and passes over these, which most of the published LoRAs have.
STARTS = ("base_model.model.", "transformer.", "diffusion_model.")
LAYERS = [(re.compile(pattern), name) for pattern, name in [
    (r"^mode_blocks\.", "content_mode_blocks."),
    (r"^single_transformer_blocks\.", "single_blocks."),
    (r"^x_embedders\.", "emb_in."),
    (r"^context_embedder\.", "txt_in."),
    (r"^timestep_embedder\.linear_1\.", "time_in.in_layer."),
    (r"^timestep_embedder\.linear_2\.", "time_in.out_layer."),
    (r"^target_timestep_embedder\.linear_1\.", "ref_time_in.in_layer."),
    (r"^target_timestep_embedder\.linear_2\.", "ref_time_in.out_layer."),
    (r"^norm_out\.linear\.", "final_layer.image.adaLN_modulation.1."),
    (r"^proj_out\.", "final_layer.image.linear."),
    (r"^((?:early|single)_stream_modulations\.\w+)\.linear\.", r"\1.lin."),
    (r"(blocks\.(?:\w+\.)?\d+)\.attn\.to_([qkv])\.", r"\1.\2_proj."),
    (r"(blocks\.(?:\w+\.)?\d+)\.attn\.to_out\.0\.", r"\1.attn_out."),
    (r"(blocks\.(?:\w+\.)?\d+)\.ff\.linear_(in|out)\.", r"\1.mlp_\2."),
]]
# A layer only this model has: what a file of its LoRA is told by, whoever wrote it.
OWN = re.compile(r"(^|[._])(content_mode_blocks|txt_mode_blocks|mode_blocks[._]image(_cond)?)[._]\d|(^|[._])(early|single)_stream_modulations[._]"
                 r"|(^|[._])single_blocks[._]\d+[._]((q|k|v)_proj|qkv|attn_out|mlp_(in|out))[._]|(^|[._])single_transformer_blocks[._]\d+[._]ff[._]linear_(in|out)[._]")
UP = re.compile(r"\.(lora_up|lora_B|lora\.up)(\.default)?\.weight$")
FUSED = re.compile(r"^(diffusion_model\..*blocks\.(?:\w+\.)?\d+)\.qkv\.")


def usual_names(state):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """A LoRA of FLUX.3 with the names of diffusers under those ComfyUI reads; any other file as it is.
    What it changes in q, k and v as one layer stands apart, as it fits a file that has them so or not."""
    if not any(OWN.search(name) for name in state):
        return state
    made = {}
    for name, tensor in state.items():
        bare = name
        for start in STARTS:
            if bare.startswith(start):
                bare = bare[len(start):]
        own = bare
        for pattern, wanted in LAYERS:
            own = pattern.sub(wanted, own)
        if name.startswith(("lora_unet_", "lycoris_")):
            made[name] = tensor
            continue
        if own.startswith("final_layer.image.adaLN_modulation.") and own != bare and UP.search(own):
            scale, shift = tensor.chunk(2, 0)  # diffusers has the two the other way round
            tensor = _joined(shift, scale)
        own = "diffusion_model." + own.replace(".default.weight", ".weight")
        fused = FUSED.match(own)
        if fused and (UP.search(own) or ".lora" in own or own.endswith(".alpha")):
            parts = tensor.chunk(3, 0) if UP.search(own) else (tensor,) * 3
            for letter, part in zip("qkv", parts):
                made["%s.%s_proj.%s" % (fused.group(1), letter, own[fused.end():])] = part
            continue
        made[own] = tensor
    return made


def _joined(*parts):
    import torch

    return torch.cat(parts, 0)


def needs_a_sampler(state):
    # type: (Dict[str, Any]) -> bool
    """Whether a LoRA is one of Parallel Decoding Distillation, which has a last layer for each step of a
    schedule of its own: without the node made for it only noise comes out."""
    return any(name == "pdd.heads" or (name.endswith("proj_out.weight") and len(getattr(tensor, "shape", ())) == 3) for name, tensor in state.items())


class ApartWords(object):
    """The text of a pass with regions goes through five blocks of its own before it meets the picture, where
    each word sees all the others: here the base's words and each region's go through them alone.
    `known`: (the joined conditioning, the lengths of its parts), for each one of the pass."""

    def __init__(self, known):
        # type: (List[Any]) -> None
        self.known = known

    def lengths(self, row):
        import torch

        for whole, lengths in self.known:
            if whole.shape[1] == row.shape[0] and torch.equal(whole[0].to(row), row):
                return tuple(length for length in lengths if length)
        return (int(row.shape[0]),)

    def apply(self, patcher):
        model = patcher.model.diffusion_model
        inner = model.preprocess_conds

        def apart(context, ref_latents=None, vec_target=None, transformer_options={}):
            import torch

            each = [self.lengths(row) for row in context]
            if all(len(lengths) == 1 for lengths in each):
                return inner(context, ref_latents, vec_target, transformer_options)
            refs, rows = None, []
            for number, lengths in enumerate(each):
                pieces = []
                for part in context[number:number + 1].split(lengths, 1):
                    words, seen = inner(part, None if pieces or not ref_latents else [one[number:number + 1] if one.shape[0] == len(each) else one for one in ref_latents],
                                        vec_target, transformer_options)
                    pieces.append(words)
                    if seen is not None:
                        refs = seen if refs is None else torch.cat([refs, seen])
                rows.append(torch.cat(pieces, 1))
            return torch.cat(rows), refs

        patcher.add_object_patch("diffusion_model.preprocess_conds", apart)
