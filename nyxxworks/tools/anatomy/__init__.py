"""Anatomy Fix: drafts drawn by hand-placed tools, blended in by the model.

The core takes and returns RGB uint8 arrays and knows nothing about the host.
"""
from .bones import PRESETS, Bone, blend_mask, draft  # noqa: F401
