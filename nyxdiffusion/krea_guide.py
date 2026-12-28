"""A guide picture for a LoRA of Krea 2 that was taught with its guide apart: the guide's tokens
see one another and nothing else, while the picture drawn and its words see them.

ComfyUI's own way of reading a reference with Krea 2 puts its tokens into the one row with the
rest, where they see the noise of the picture drawn as well. Under a LoRA taught apart (the pose
LoRA's own workflow has "kv_cache" on) that breaks the picture into dark blots.

Seeing nothing that changes over the steps, the guide is the same at each of them: it is run
through the blocks once, at a time of 0, and the keys and values it left in each block are added
to those of the picture at every step. The method is OminiControl2's (Tan et al., 2025); the code
goes through the patch points ComfyUI gives, with no change to the model."""


class Guide(object):
    """One picture's guide, on a model of its own (a clone): put_on() and nothing else."""

    def __init__(self):
        self.kept = []       # (keys, values) of the guide, by block
        self.kept_for = None  # the batch and the guide they were made for
        self.reading = False  # the guide's own run through the blocks

    def put_on(self, model):
        import comfy.patcher_extension as extension

        # The patch stands on the model and not on the call: with one there ComfyUI plans no memory
        # for a row of tokens that is always the same.
        model.set_model_attn1_patch(self.attend)
        model.add_wrapper_with_key(extension.WrappersMP.DIFFUSION_MODEL, "nyxdiffusion_krea_guide", self.step)
        model.add_wrapper_with_key(extension.WrappersMP.OUTER_SAMPLE, "nyxdiffusion_krea_guide", self.run)
        return model

    def forget(self):
        self.kept, self.kept_for = [], None

    def run(self, executor, *args, **kwargs):
        """A whole sampling: what was kept goes from the card after it, also after a stop."""
        self.forget()
        try:
            return executor(*args, **kwargs)
        finally:
            self.forget()

    def attend(self, q, k, v, pe=None, extra_options=None, **rest):
        """In each block's attention: the guide's keys and values taken down, or added."""
        if not self.reading and not self.kept:
            return {}
        import torch
        from comfy.ldm.flux.math import apply_rope

        q, k = apply_rope(q, k, pe)
        if self.reading:
            self.kept.append((k, v))
        else:
            keys, values = self.kept[extra_options["block_index"]]
            k, v = torch.cat((k, keys.to(k)), dim=2), torch.cat((v, values.to(v)), dim=2)
        return {"q": q, "k": k, "v": v, "pe": None}  # their places are in them already

    def step(self, executor, x, timesteps, context, attention_mask=None, ref_latents=None, transformer_options={}, **kwargs):
        if not ref_latents:
            return executor(x, timesteps, context, attention_mask, ref_latents, transformer_options, **kwargs)
        batch = x.shape[0] * (x.shape[2] if x.ndim == 5 else 1)
        wanted = (batch, x.dtype, tuple(tuple(one.shape[1:]) for one in ref_latents))
        if self.kept_for != wanted:
            self.read(executor.class_obj, x, timesteps, ref_latents, batch, transformer_options)
            self.kept_for = wanted
        return executor(x, timesteps, context, attention_mask, None, transformer_options, **kwargs)

    def read(self, model, x, timesteps, guides, batch, transformer_options):
        """The guides alone through the blocks, at a time of 0: self.kept, filled by attend()."""
        import comfy.utils
        import torch
        from comfy.ldm.flux.layers import timestep_embedding

        tokens, places = [], []
        for number, guide in enumerate(guides, 1):
            if guide.ndim == 5:
                guide = guide.movedim(2, 1).flatten(0, 1)
            made, where = model.process_img(comfy.utils.repeat_to_batch_size(guide.to(x), batch), index=number)[:2]
            tokens.append(made)
            places.append(where)
        row = model.first(torch.cat(tokens, dim=1))
        still = torch.zeros(batch, device=x.device, dtype=timesteps.dtype)
        time = model.tproj(model.tmlp(timestep_embedding(still, model.tdim).unsqueeze(1).to(row.dtype)))
        turned = model.pe_embedder(torch.cat(places, dim=1))
        self.forget()
        self.reading = True
        try:
            for number, block in enumerate(model.blocks):
                row = block(row, time, turned, None, transformer_options=dict(
                    transformer_options, block_index=number, block_type="single", total_blocks=len(model.blocks)))
        except BaseException:
            self.forget()
            raise
        finally:
            self.reading = False
