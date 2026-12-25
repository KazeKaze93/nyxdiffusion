"""What the engines share: the voice sample, as nyxdiffusion.speech.listened wrote it for them."""

import numpy


def sample(path):
    """The sound of a sample and its rate: one channel, float32, its rate first in the file."""
    whole = numpy.fromfile(path, dtype=numpy.float32)
    return whole[1:], int(whole[0])
