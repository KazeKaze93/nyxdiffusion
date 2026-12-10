"""A SentencePiece BPE tokenizer in plain Python, for Llama-family models whose folder has only
tokenizer.model (TIPO, nyxdiffusion/tipo.py): no sentencepiece, protobuf or tokenizers package,
as the hosts do not all have them, and transformers' own conversion changes between versions.

The model file is read as the protobuf it is (ModelProto: its pieces with their scores and
types), by hand. Encoding is SentencePiece's BPE: spaces as "▁", the pair whose joined piece
scores highest joined first, until no pair is a piece; a character that is no piece is written
as its UTF-8 bytes (<0x..>, byte fallback). Added tokens (added_tokens.json) are matched as they
are, before that. As transformers' LlamaTokenizer writes text with legacy=False: "▁" before the
first piece of text only, not after an added token.
"""
import json
import os
import struct
from typing import Dict, List, Sequence, Tuple

SPACE = "▁"
NORMAL, UNKNOWN, CONTROL, USER_DEFINED, UNUSED, BYTE = 1, 2, 3, 4, 5, 6


def _varint(data, at):
    # type: (bytes, int) -> Tuple[int, int]
    value, shift = 0, 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, at
        shift += 7


def _fields(data):
    # type: (bytes) -> List[Tuple[int, int, object]]
    """(field number, wire type, value) of a protobuf message, the values not read further."""
    found = []
    at = 0
    while at < len(data):
        key, at = _varint(data, at)
        number, kind = key >> 3, key & 7
        if kind == 0:
            value, at = _varint(data, at)
        elif kind == 1:
            value, at = data[at:at + 8], at + 8
        elif kind == 2:
            size, at = _varint(data, at)
            value, at = data[at:at + size], at + size
        elif kind == 5:
            value, at = data[at:at + 4], at + 4
        else:
            raise ValueError("A protobuf wire type this reader does not know: %d" % kind)
        found.append((number, kind, value))
    return found


def read_model(path):
    # type: (str) -> List[Tuple[str, float, int]]
    """(piece, score, type) of each piece of a SentencePiece model file, in id order."""
    with open(path, "rb") as handle:
        data = handle.read()
    pieces = []
    for number, kind, value in _fields(data):
        if number != 1 or kind != 2:
            continue
        piece, score, sort = "", 0.0, NORMAL
        for inner, inner_kind, inner_value in _fields(value):  # type: ignore[arg-type]
            if inner == 1 and inner_kind == 2:
                piece = inner_value.decode("utf-8")  # type: ignore[union-attr]
            elif inner == 2 and inner_kind == 5:
                score = struct.unpack("<f", inner_value)[0]  # type: ignore[arg-type]
            elif inner == 3 and inner_kind == 0:
                sort = int(inner_value)  # type: ignore[arg-type]
        pieces.append((piece, score, sort))
    return pieces


class Pieces(object):
    """The tokenizer of one model folder: tokenizer.model and added_tokens.json."""

    def __init__(self, folder):
        # type: (str) -> None
        self.pieces = read_model(os.path.join(folder, "tokenizer.model"))
        self.ids = {}  # type: Dict[str, int]
        self.scores = {}  # type: Dict[str, float]
        self.bytes = {}  # type: Dict[int, int]
        for index, (piece, score, sort) in enumerate(self.pieces):
            if sort == BYTE:
                self.bytes[int(piece[3:5], 16)] = index
            elif sort in (NORMAL, USER_DEFINED):
                self.ids[piece] = index
                self.scores[piece] = score
        self.unknown = next((index for index, (_, _, sort) in enumerate(self.pieces) if sort == UNKNOWN), 0)
        self.bos = next((index for index, (piece, _, _) in enumerate(self.pieces) if piece == "<s>"), 1)
        self.eos = next((index for index, (piece, _, _) in enumerate(self.pieces) if piece == "</s>"), 2)
        self.added = {}  # type: Dict[str, int]
        path = os.path.join(folder, "added_tokens.json")
        if os.path.isfile(path):
            with open(path, encoding="utf-8") as handle:
                self.added = dict((str(text), int(index)) for text, index in json.load(handle).items())
        self.names = dict((index, piece) for index, (piece, _, _) in enumerate(self.pieces))
        self.names.update(dict((index, text) for text, index in self.added.items()))

    def _bpe(self, text):
        # type: (str) -> List[int]
        symbols = list(text)
        while len(symbols) > 1:
            best, where = None, -1
            for index in range(len(symbols) - 1):
                score = self.scores.get(symbols[index] + symbols[index + 1])
                if score is not None and (best is None or score > best):
                    best, where = score, index
            if where < 0:
                break
            symbols[where:where + 2] = [symbols[where] + symbols[where + 1]]
        ids = []
        for symbol in symbols:
            if symbol in self.ids:
                ids.append(self.ids[symbol])
            else:
                ids.extend(self.bytes.get(byte, self.unknown) for byte in symbol.encode("utf-8"))
        return ids

    def encode(self, text, bos=True):
        # type: (str, bool) -> List[int]
        """The ids of a text: <s> first, added tokens as they are, the rest by BPE."""
        ids = [self.bos] if bos else []
        rest, first = text, True
        names = sorted(self.added, key=len, reverse=True)
        while rest:
            found = min(((rest.find(name), name) for name in names if name in rest), default=None)
            chunk = rest if found is None else rest[:found[0]]
            if chunk:
                ids.extend(self._bpe((SPACE if first else "") + chunk.replace(" ", SPACE)))
            first = False
            if found is None:
                break
            ids.append(self.added[found[1]])
            rest = rest[found[0] + len(found[1]):]
        return ids

    def decode(self, ids):
        # type: (Sequence[int]) -> str
        """The text of ids, added and control tokens written out (<s>, </s>, <|long|>)."""
        made, pending = [], bytearray()
        for index in ids:
            piece = self.names.get(int(index), "")
            if piece.startswith("<0x") and len(piece) == 6 and self.pieces[int(index)][2] == BYTE:
                pending.append(int(piece[3:5], 16))
                continue
            if pending:
                made.append(pending.decode("utf-8", "replace"))
                pending = bytearray()
            made.append(piece)
        if pending:
            made.append(pending.decode("utf-8", "replace"))
        text = "".join(made).replace(SPACE, " ")
        return text[1:] if text.startswith(" ") else text
