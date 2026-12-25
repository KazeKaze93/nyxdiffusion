"""Stands for soxr: transformers asks for it wherever it sees a librosa."""

__version__ = "0"


def resample(x, in_rate, out_rate, **_):
    from librosa import resample as made

    return made(x, orig_sr=in_rate, target_sr=out_rate)
