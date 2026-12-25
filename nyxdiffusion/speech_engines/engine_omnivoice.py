"""OmniVoice (k2-fsa): the package's own model, on NyxDiffusion's torch."""

import numpy
import torch
from sound import sample


class Engine(object):
    def __init__(self, folder, device):
        from omnivoice import OmniVoice

        kind = torch.float16 if device.startswith("cuda") else torch.float32
        self.model = OmniVoice.from_pretrained(folder, device_map=device, dtype=kind)
        self.rate = int(self.model.sampling_rate)
        self.heard = (None, None)

    def voice(self, path, words):
        """The voice of a sample, listened to once for all the pieces of a text."""
        if self.heard[0] != (path, words):
            wave, rate = sample(path)
            self.heard = ((path, words), self.model.create_voice_clone_prompt((torch.from_numpy(wave), rate), words))
        return self.heard[1]

    def say(self, ask):
        told = {"voice_clone_prompt": self.voice(ask["sample"], ask["words"])} if ask["sample"] else {"instruct": ask["voice"] or None}
        # The text comes in pieces already: the model's own cutting is not wanted.
        made = self.model.generate(ask["text"], num_step=ask["steps"], audio_chunk_threshold=1e9, **told)
        return numpy.asarray(made[0])
