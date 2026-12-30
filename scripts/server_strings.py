"""The fixed sentences the server says to the page (errors, notes of jobs and tools, what a setting
does), read from the Python sources, written to nyxdiffusion/locales/server.json for translation.

The page translates them as they arrive (ui/src/lib/i18n.ts): a sentence that is exactly one of
these, or one of these with its values in place of `{0}`, `{1}`… (written `%s`, `%d`, `%r`,
`%.1f`, `{}` or `{name}` in the sources). A sentence built from pieces is not found, and stays in
English. Run it after changing what the server says, then `node scripts/strings.mjs` in ui/.

    python scripts/server_strings.py"""

import ast
import io
import json
import os
import re
import sys
from typing import List, Set

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCES = os.path.join(ROOT, "nyxdiffusion")
OUT = os.path.join(SOURCES, "locales", "server.json")

# A sentence for a person: a capital, a space, and the end of a sentence.
SENTENCE = re.compile(r"^[A-Z][A-Za-z’']*[ ,].*[.:!?)…]$", re.S)
PRINTF = re.compile(r"%(?:\([a-z_]+\))?[-+#0]*\d*(?:\.\d+)?[sdirfgx]")
FORMAT = re.compile(r"\{[a-z_0-9]*(?:![rs])?(?::[^{}]*)?\}")
# Not for a person: paths, code, log lines.
# Texts that are data, not said to a person: markers read from a picture's settings, the keys
# of another program's settings, what is asked of a model. Translated, they would break.
DATA = {
    "Made with NyxDiffusion.",
    "NyxDiffusion (+https://github.com/KazeKaze93/nyxdiffusion)",
    "Negative prompt:",
    "LoRAs baked in:",
    "The person is the one in the reference image.",
    "The person is the one in the reference images.",
    "Create a new picture with the person from the first image.",
    "Create a new picture with the person from the reference images.",
    "Mask erosion (-) / dilation (+)",
    "Mask only the top k (0 to disable)",
    "Method to filter top k masks by (confidence or area)",
    "You are a helpful image captioner.",
    "Write a long descriptive caption for this image in a formal tone.",
}
# Copied code of others: its log lines are not the page's.
VENDORED = ("preprocess",)
# Words told to a model, not to a person.
TOLD = ("outfit.py",)
# SQL said to the library's database, not to a person.
SQL = re.compile(r"^(SELECT|INSERT|UPDATE|DELETE|PRAGMA|CREATE|DROP|ALTER|WITH|VACUUM) ")
CODE = re.compile(r"(?<!:)[\\/]{2}|\w+\(\)|<[a-z]+>|\btraceback\b|^\[|=\s*%|\w+\.\w+\(", re.I)


def _docstrings(tree):
    # type: (ast.AST) -> Set[int]
    found = set()  # type: Set[int]
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                found.add(id(first.value))
    return found


def placeholders(text):
    # type: (str) -> str
    """The sentence as the page knows it: each value of the source a `{n}`, in order."""
    count = [0]

    def one(_match):
        made = "{%d}" % count[0]
        count[0] += 1
        return made

    if "%" in text and PRINTF.search(text):
        text = PRINTF.sub(one, text).replace("%%", "%")
    elif FORMAT.search(text):
        text = FORMAT.sub(one, text)
    return text


# What the app's server says: any sentence given as a value there (`"error": "…"`, `format!("…")`,
# `refuse("…".into())`, `const NO: &str = "…"`, `|_| "…"`, one on a line of its own), whatever carries
# it to the page. A line marked `// told to a model` holds words for a model (ui/scripts/strings.mjs
# leaves it out too).
RUST_SENTENCE = re.compile(r'(?:^|=|\(|,|=>|:|\{|\||return)\s*"((?:[^"\\\n]|\\.)*)"', re.M)
# Words of the server told to a model, not to a person.
RUST_TOLD = ("character_sheet.rs",)
# Sentences of one source said about several sites. Each site gets its own: a pattern that opens
# with a value would also catch the user's own words ("She answered softly.").
RUST_SITES = {"civitai.rs": ("Civitai", "Hugging Face", "ModelScope")}


def rust_errors():
    # type: () -> Set[str]
    """The errors only the app's server says: the engine never had them."""
    found = set()  # type: Set[str]
    folder = os.path.join(ROOT, "app", "server", "src")
    paths = [os.path.join(place, name) for place, _names, files in os.walk(folder) for name in files]
    for path in sorted(paths):
        name = os.path.basename(path)
        if name.endswith(".rs"):
            with io.open(path, encoding="utf-8") as handle:
                source = handle.read().split("#[cfg(test)]")[0]
            source = "\n".join(line for line in source.split("\n") if "// told to a model" not in line)
            for text in RUST_SENTENCE.findall(source):
                text = text.replace('\\"', '"')
                if text.startswith("{name} ") and name in RUST_SITES and text.endswith(".") and not text.endswith((" refused.", " 416.")):
                    found.update(placeholders(re.sub(r"\{\w+\}", "%s", text.replace("{name}", site))) for site in RUST_SITES[name])
                    continue
                if name in RUST_TOLD and not text.startswith("A character sheet"):
                    continue
                if 12 <= len(text) <= 1200 and SENTENCE.match(text) and "\\" not in text and text not in DATA and not CODE.search(text) and not SQL.match(text):
                    # Rust may name the value inside the braces.
                    found.add(placeholders(re.sub(r"\{[\w:.]*\}", "%s", text)))
    return found


def sentences():
    # type: () -> List[str]
    found = set()  # type: Set[str]
    for folder, _names, files in os.walk(SOURCES):
        if os.path.relpath(folder, SOURCES).replace(os.sep, "/").split("/")[0] in VENDORED:
            continue
        for name in files:
            if not name.endswith(".py") or name in TOLD:
                continue
            with io.open(os.path.join(folder, name), encoding="utf-8-sig") as handle:
                tree = ast.parse(handle.read())
            docs = _docstrings(tree)
            for node in ast.walk(tree):
                if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docs:
                    text = node.value.strip()
                    if text in DATA or text.startswith("Describe this picture"):
                        continue
                    if 12 <= len(text) <= 1200 and SENTENCE.match(text) and not CODE.search(text) and not SQL.match(text) and "\n" not in text:
                        found.add(placeholders(text))
    return sorted(found | rust_errors(), key=lambda one: one.lower())


def main():
    # type: () -> int
    listed = sentences()
    with io.open(OUT, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(listed, ensure_ascii=False, indent=1) + "\n")
    print("%d sentences of the server: %s" % (len(listed), os.path.relpath(OUT, ROOT)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
