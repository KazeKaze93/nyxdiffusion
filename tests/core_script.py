"""A script of a test run on ComfyUI's core in a Python of its own, and what it means when that ends on a missing module."""
import re
import unittest

# What a Python at hand may go without: the test is then of another Python. Anything else that is not found,
# a module of the core above all, was renamed or taken away, and that is what the test is there to tell.
MAY_LACK = {"torch", "torchsde", "torchvision", "torchaudio", "av", "einops", "transformers", "safetensors", "scipy", "psutil", "kornia", "spandrel",
            "aiohttp", "yaml", "tqdm", "sentencepiece", "tokenizers", "alembic", "sqlalchemy", "pydantic"}


def skip_without_a_package(errors):
    """A skip where the script ended for want of a whole package named above."""
    found = re.findall(r"^ModuleNotFoundError: No module named '([^']+)'", errors, re.M)
    if found and found[-1] in MAY_LACK:
        raise unittest.SkipTest("no %s in this Python" % found[-1])
