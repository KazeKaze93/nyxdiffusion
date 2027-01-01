"""The rule of keeping of a library that deletes old drafts: Settings, Storage, `The 12 newest batches`. Without one, as in
a new library, every draft is kept."""

import io
import json
import os

from nyxdiffusion.library import KEEP_SHEETS


def keeps_the_newest(folder, batches=KEEP_SHEETS):
    os.makedirs(folder, exist_ok=True)
    with io.open(os.path.join(folder, "storage.json"), "w", encoding="utf-8") as handle:
        handle.write(json.dumps({"batches": batches}))
