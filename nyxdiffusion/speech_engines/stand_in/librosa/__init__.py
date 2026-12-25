"""Stands for librosa in the process of a speech engine: the mel filters and the resampling."""

import torch
from torchaudio.functional import resample as _resample

from . import filters  # noqa: F401


def load(*_, **__):
    raise RuntimeError("The engine reads no files.")


def resample(y, orig_sr, target_sr, **_):
    return _resample(torch.from_numpy(y), orig_sr, target_sr).numpy()
