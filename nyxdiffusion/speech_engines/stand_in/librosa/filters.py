"""mel(), as librosa's: Slaney's scale and norm, the same numbers to 1e-8."""

import numpy as np

_LOG = np.log(6.4) / 27


def _mel(hertz):
    hertz = np.asarray(hertz, dtype=np.float64)
    return np.where(hertz < 1000, hertz * 3 / 200, 15 + np.log(np.maximum(hertz, 1e-9) / 1000) / _LOG)


def _hertz(mel):
    mel = np.asarray(mel, dtype=np.float64)
    return np.where(mel < 15, mel * 200 / 3, 1000 * np.exp(_LOG * (mel - 15)))


def mel(*, sr, n_fft, n_mels=128, fmin=0.0, fmax=None, **_):
    at = np.linspace(0, sr / 2, 1 + n_fft // 2)
    points = _hertz(np.linspace(_mel(fmin), _mel(fmax or sr / 2), n_mels + 2))
    wide = np.diff(points)
    ramps = points[:, None] - at[None]
    made = np.maximum(0, np.minimum(-ramps[:-2] / wide[:-1, None], ramps[2:] / wide[1:, None]))
    return (made * (2 / (points[2:] - points[:-2]))[:, None]).astype(np.float32)
