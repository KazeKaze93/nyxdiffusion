"""TIPO writing short words out (nyxdiffusion/tipo.py), its tokenizer (nyxdiffusion/pieces.py)
and /words/write-out. The model itself is not run here: a stand-in writes its text."""
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import pieces, tipo  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def _varint(value):
    made = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        made.append(byte | (0x80 if value else 0))
        if not value:
            return bytes(made)


def _field(number, kind, payload):
    if kind == 0:
        return _varint(number << 3) + _varint(payload)
    if kind == 5:
        return _varint(number << 3 | 5) + payload
    return _varint(number << 3 | 2) + _varint(len(payload)) + payload


def spm_model(entries):
    """A SentencePiece model file: (piece, score, type) each."""
    data = b""
    for piece, score, sort in entries:
        inner = _field(1, 2, piece.encode("utf-8")) + _field(2, 5, struct.pack("<f", score)) + _field(3, 0, sort)
        data += _field(1, 2, inner)
    return data + _field(2, 2, _field(3, 0, 2))     # a trainer_spec, not read


class PiecesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        entries = [("<unk>", 0.0, 2), ("<s>", 0.0, 3), ("</s>", 0.0, 3)]
        entries += [("<0x%02X>" % byte, 0.0, 6) for byte in range(256)]
        for piece, score in (("▁", -1.0), ("a", -2.0), ("b", -2.0), ("t", -2.0), ("g", -2.0), (":", -2.0),
                             ("▁t", -3.0), ("ag", -4.0), ("▁tag", -0.5), ("ta", -9.0)):
            entries.append((piece, score, 1))
        with open(os.path.join(self.root, "tokenizer.model"), "wb") as handle:
            handle.write(spm_model(entries))
        with open(os.path.join(self.root, "added_tokens.json"), "w", encoding="utf-8") as handle:
            json.dump({"<|long|>": 900}, handle)
        self.tokens = pieces.Pieces(self.root)

    def test_the_model_file_is_read(self):
        read = pieces.read_model(os.path.join(self.root, "tokenizer.model"))
        self.assertEqual(read[1], ("<s>", 0.0, 3))
        self.assertEqual(read[3 + 256 + 8], ("▁tag", -0.5, 1))

    def test_the_best_pairs_are_joined_first_and_other_characters_are_bytes(self):
        ids = self.tokens.encode("tag:\n<|long|>tag")
        names = [self.tokens.names[index] for index in ids]
        # "▁t"+"ag" is not a piece; ▁tag is reached through ▁t, ag (scores -3, -4) then joined.
        self.assertEqual(names, ["<s>", "▁tag", ":", "<0x0A>", "<|long|>", "t", "ag"])
        self.assertEqual(self.tokens.decode(ids[1:]), "tag:\n<|long|>tag")
        self.assertEqual(self.tokens.decode(self.tokens.encode("é", bos=False)), "é")


class FormatTest(unittest.TestCase):
    def test_the_prompt_as_tipo_was_taught_it(self):
        sort = tipo.sorted_tags(["1girl", "Hatsune_Miku", "vocaloid", "masterpiece", "safe", "absurdres", "smile"],
                                {"hatsune miku": 4, "vocaloid": 3, "absurdres": 5})
        self.assertEqual(sort["special"], ["1girl"])
        self.assertEqual(sort["characters"], ["hatsune miku"])
        text = tipo.prompt_of(sort, 896 / 1152.0, {"tag": ", ".join(sort["special"] + sort["general"])}, ("tag",))
        self.assertEqual(text, "meta: absurdres\nrating: safe\ncharacters: hatsune miku\ncopyrights: vocaloid\nquality: masterpiece\n"
                               "aspect_ratio: 0.8\ntarget: <|long|>\ntag: 1girl, smile")
        text = tipo.prompt_of({}, 1.0, {"long": "A cat."}, ("long", "tag"), "long_to_tag")
        self.assertEqual(text, "aspect_ratio: 1.0\ntarget: <|long|> <|long_to_tag|>\nlong: A cat.")

    def test_what_the_words_give_and_what_is_added(self):
        self.assertEqual(tipo.tags_of("<lora:x:0.8>, (red hair:1.2), smile \\(expression\\), {sg:light}, BREAK red hair"),
                         ["red hair", "smile (expression)"])
        written = tipo.parsed("<s> aspect_ratio: 0.8\ntarget: <|long|>\ntag: 1girl, red_hair, blue eyes, smile_(expression), ^_^\nlong: x</s>")
        self.assertEqual(written["tag"], "1girl, red_hair, blue eyes, smile_(expression), ^_^")
        self.assertEqual(tipo.new_tags(written["tag"], ["1girl", "red hair"]), ["blue eyes", "smile \\(expression\\)", "^_^"])
        self.assertEqual(tipo.carried_on("A cat sits. it purrs. the sun sets.", "A cat sits."), "It purrs. The sun sets.")


    def test_a_backslash_of_a_tag_stays(self):
        """[GEN-120] The backslash of a tag was taken for an escape and dropped."""
        self.assertEqual([tipo.spoken(tag) for tag in ("\\m/", "smile_(a)", "smile \\(a\\)", "\\\\m/")], ["\\\\m/", "smile \\(a\\)", "smile \\(a\\)", "\\\\m/"])
        self.assertEqual(tipo.new_tags("\\m/, 1girl", ["\\\\m/"]), ["1girl"])

    def test_gen_062_what_the_model_is_shown_of_weights_edits_and_wildcards(self):
        # [GEN-062] What is pushed away, taken in turns or drawn by lot is not what it reads.
        for words, tags in (
                ("smile, (sun hat:-2), hill", ["smile", "hill"]),
                ("smile, (sun hat, (red bow:1.2):-1.5), hill", ["smile", "hill"]),
                ("[cat:dog:0.5], hill", ["cat", "dog", "hill"]),
                ("[cat:0.5], [dog::0.7], [soft light]", ["cat", "dog", "soft light"]),
                ("[red|blue], ((hill))", ["red", "blue", "hill"]),
                ("{red|{blue|green}} dress, hill", ["dress", "hill"]),
                ("__hair__, __pack/eyes__, hill", ["hill"]),
                ("(red hat:1.3), (a, b:1.1), smile \\(expression\\), ^__^", ["red hat", "a", "b", "smile (expression)", "^__^"]),
                ("1:1 scale, :), hill", ["1:1 scale", ":", "hill"])):
            self.assertEqual(tipo.tags_of(words), tags, words)

    def test_gen_062_what_is_pushed_away_is_not_added(self):
        tool = tipo.Tipo("TIPO")
        written = "target: <|long|>\ntag: smile, sun hat, rain, blue_eyes, hill"
        with mock.patch.object(tipo.Tipo, "_write", lambda own, prompt, seed: written):
            made = tool.expand("smile, (sun hat:-2)", 1024, 1024, 1, {}, "(rain:1.3), lowres, (hill:-1)")
        self.assertEqual(made["added"], "blue eyes, hill")
        self.assertEqual(made["text"], "smile, (sun hat:-2), blue eyes, hill")


class RouteTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.works = Works(FakeHost(), os.path.join(self.root, "data"))

    def model(self, name, size):
        folder = os.path.join(self.works.folder, "tipo", name)
        os.makedirs(folder)
        with open(os.path.join(folder, "config.json"), "w", encoding="utf-8") as handle:
            json.dump({"model_type": "llama"}, handle)
        with open(os.path.join(folder, "model.safetensors"), "wb") as handle:
            handle.write(b"0" * size)
        open(os.path.join(folder, "tokenizer.model"), "wb").close()
        with open(os.path.join(folder, "added_tokens.json"), "w", encoding="utf-8") as handle:
            json.dump({"<|tag_to_long|>": 32005}, handle)

    def test_no_model_then_the_smallest_first(self):
        self.assertEqual(self.works.answer_write_out({"words": "1girl"})[0], 404)
        self.assertEqual(self.works.answer_options()[1]["tipo"], [])
        self.model("TIPO-big", 30)
        self.model("TIPO-small", 10)
        self.model("Not-TIPO", 5)
        os.remove(os.path.join(self.works.folder, "tipo", "Not-TIPO", "added_tokens.json"))
        self.assertEqual(self.works.answer_options()[1]["tipo"], ["TIPO-small", "TIPO-big"])

        seen = []
        written = "<s> target: <|long|>\ntag: 1girl, solo, blue eyes</s>"
        with mock.patch.object(tipo.Tipo, "_write", lambda own, prompt, seed: seen.append((own.name, prompt, seed)) or written):
            status, made = self.works.answer_write_out({"words": "1girl, <lora:x:1>", "width": 1024, "height": 512, "seed": 7})
            self.assertEqual(status, 200)
            self.assertEqual(made["text"], "1girl, <lora:x:1>, solo, blue eyes")
            self.assertEqual((made["added"], made["model"], made["seed"]), ("solo, blue eyes", "TIPO-small", 7))
            self.assertEqual(seen[0], ("TIPO-small", "aspect_ratio: 2.0\ntarget: <|long|>\ntag: 1girl", 7))
            made = self.works.answer_write_out({"words": "1girl", "negative": "blue eyes"})[1]
            self.assertEqual(made["added"], "solo")
            self.assertEqual(self.works.answer_write_out({"words": "1girl", "model": "TIPO-big"})[1]["model"], "TIPO-big")
        self.assertEqual(self.works.answer_write_out({"words": "  "})[0], 400)


if __name__ == "__main__":
    unittest.main()
