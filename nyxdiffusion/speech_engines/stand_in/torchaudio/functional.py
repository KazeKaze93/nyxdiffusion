"""resample(), as torchaudio's: a windowed sinc (Hann), the same numbers to 1e-5."""

import math

import torch


def resample(waveform, orig_freq, new_freq, lowpass_filter_width=6, rolloff=0.99, **_):
    divisor = math.gcd(int(orig_freq), int(new_freq))
    old, new = int(orig_freq) // divisor, int(new_freq) // divisor
    if old == new:
        return waveform
    base = min(old, new) * rolloff
    width = math.ceil(lowpass_filter_width * old / base)
    at = torch.arange(-width, width + old, dtype=torch.float64)[None, None] / old
    at = (torch.arange(0, -new, -1, dtype=torch.float64)[:, None, None] / new + at) * base
    at = at.clamp(-lowpass_filter_width, lowpass_filter_width)
    window = torch.cos(at * math.pi / lowpass_filter_width / 2) ** 2
    kernel = (torch.sinc(at) * window * base / old).to(waveform)
    shape = waveform.shape
    flat = torch.nn.functional.pad(waveform.reshape(-1, shape[-1]), (width, width + old))
    made = torch.nn.functional.conv1d(flat[:, None], kernel, stride=old).transpose(1, 2).reshape(flat.shape[0], -1)
    return made[:, :math.ceil(new * shape[-1] / old)].reshape(shape[:-1] + (-1,))
