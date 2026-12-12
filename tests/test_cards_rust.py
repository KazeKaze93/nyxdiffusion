"""The app's server reads the cards of the packs and the reference cards of the data folder as
the engine reads them: cards.rs's whole card is held to Cards.get, references.rs to References
(the cards kept and what each is called, as _recipe_request names them), and the server's check
of a request with both (request::clean_here) to Works.clean with the engine's own Cards and
References, on folders of every kind: packs of odd rows and odd files, the same pack name in
several folders, add-ons on, off and removed, and reference indexes that cannot be read.
"""
import io
import json
import os
import random
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_request_rust import Engine, Maker, HOSTS, run, same  # noqa: E402
from test_request_rust import setUpModule as build_check  # noqa: E402

from nyxdiffusion import comfy, references  # noqa: E402
from nyxdiffusion.addons import Addons  # noqa: E402
from nyxdiffusion.cards import Cards, csv_files  # noqa: E402


def setUpModule():
    build_check()


HEX = ["0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
       "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]

# Packs: (folder, file name) -> bytes. Folders: styles, grid, imports, addon <id>.
HEADER = u"name,prompt,negative_prompt,description,category\r\n"
PACKS = {
    ("styles", "plain.csv"): (u"﻿" + HEADER + u'"STYLE_Ink_Wash","ink, {prompt}","blur","An ink look","Looks"\r\n'
                              u'"light_soft_glow","glow","","",""\r\n"Plain","plain","","",""\r\n'
                              u'"STYLE_Ink_Wash","a second row of one name","","","Other"\r\n').encode("utf-8"),
    ("styles", "no_header.csv"): u"Solo_Card,solo words\nmood-calm-sea,sea,,calm\n".encode("utf-8"),
    ("styles", "lf_only.csv"): (HEADER.replace(u"\r\n", u"\n") + u'"Multi_Line","one\ntwo","",""\n"  Padded_Name  ","  padded  "\n').encode("utf-8"),
    # Blank rows, rows of spaces, short and long rows, odd whitespace Python strips.
    ("styles", "odd_rows.csv"): (HEADER + u"\r\n , , ,\r\nShort\r\nLong_Row,a,b,c,Cat,extra,more\r\n"
                                 u"　Wide_Space　,x\r\n\x1fUnit_Sep\x1f,y\r\n\xa0Nbsp\xa0,z\r\n"
                                 u"Tab_Name\t,\tt\t\r\n").encode("utf-8"),
    ("styles", "quotes.csv"): (HEADER + u'"Quoted_""Name""","say ""hi""","",""\r\n'
                               u'"Comma_Name","a, b, c","x, y","d, e"\r\n').encode("utf-8"),
    ("styles", "unicode.csv"): (HEADER + u'"Тёмный_Лес","лес","","","Пейзаж"\r\n"emoji_\U0001f600","smile"\r\n').encode("utf-8"),
    ("styles", "empty.csv"): b"",
    ("styles", "header_only.csv"): HEADER.encode("utf-8"),
    ("styles", "not_utf8.csv"): b"name,prompt\r\nBad_\xff\xfe,x\r\n",
    ("styles", "Upper.CSV"): u"Upper_Card,u\r\n".encode("utf-8"),
    ("styles", "notes.txt"): u"Not_A_Pack,x\r\n".encode("utf-8"),
    ("styles", ".hidden.csv"): u"Hidden_Card,h\r\n".encode("utf-8"),
    # Style Grid: a pack of a name the styles folder has (the styles one is used), one only
    # here, and in imports one of a name the grid has in another case (the grid's is used).
    ("grid", "plain.csv"): u"Shadowed_Card,s\r\n".encode("utf-8"),
    ("grid", "grid_only.csv"): (HEADER + u'"Grid_Card","g","","",""\r\n').encode("utf-8"),
    ("imports", "GRID_ONLY.csv"): u"Import_Shadowed,i\r\n".encode("utf-8"),
    ("imports", "imported.csv"): u"Import_Card,i\r\n".encode("utf-8"),
    # Add-ons: one on, one off, one removed.
    ("addon on-pack", "plain.csv"): u"Addon_Card,a\r\nSTYLE_Ink_Wash,the add-on's own\r\n".encode("utf-8"),
    ("addon on-pack", "second.csv"): u"Addon_Second,b\r\n".encode("utf-8"),
    ("addon off-pack", "off.csv"): u"Off_Card,o\r\n".encode("utf-8"),
    ("addon gone-pack", "gone.csv"): u"Gone_Card,g\r\n".encode("utf-8"),
}

# Reference indexes, each with the pictures there are on disk.
INDEXES = {
    "none": (None, []),
    "not json": (b"{not json", HEX),
    "bom": (b"\xef\xbb\xbf" + json.dumps({"cards": [{"id": HEX[0], "name": "x"}]}).encode("utf-8"), HEX),
    "not utf-8": (b'{"cards": [{"id": "' + HEX[0].encode() + b'", "name": "\xff"}]}', HEX),
    "a list": (json.dumps([{"id": HEX[0]}]).encode("utf-8"), HEX),
    "cards null": (json.dumps({"cards": None}).encode("utf-8"), HEX),
    "cards a number": (json.dumps({"cards": 5}).encode("utf-8"), HEX),
    "cards a string": (json.dumps({"cards": HEX[0]}).encode("utf-8"), HEX),
    "cards an object": (json.dumps({"cards": {HEX[0]: {"id": HEX[0]}}}).encode("utf-8"), HEX),
    "no cards": (json.dumps({"version": 1}).encode("utf-8"), HEX),
    "mixed": (json.dumps({"cards": [
        {"id": HEX[0], "name": "First", "kind": "pose", "created": 1},
        {"id": HEX[1], "name": None, "created": 3},
        {"id": HEX[2], "name": 0},
        {"id": HEX[3], "name": u"Тёмная"},
        {"id": HEX[0].upper(), "name": "upper"},
        {"id": HEX[1] + "\n", "name": "newline"},
        {"id": "0123", "name": "short"},
        {"id": 5, "name": "number"},
        {"name": "no id"},
        "a string", 5, None, [HEX[0]],
        {"id": HEX[2], "name": "again: the later wins", "created": 9},
    ]}).encode("utf-8"), HEX[:3]),  # HEX[3] has no picture
    "names of every kind": (json.dumps({"cards": [
        {"id": HEX[0], "name": ""}, {"id": HEX[1], "name": ["a"]}, {"id": HEX[2], "name": {"a": 1}},
        {"id": HEX[3], "name": 1.5}]}).encode("utf-8"), HEX),
    "names false and true": (json.dumps({"cards": [
        {"id": HEX[0], "name": False}, {"id": HEX[1], "name": True}, {"id": HEX[2], "name": []},
        {"id": HEX[3]}]}).encode("utf-8"), HEX),
}


class Folders(object):
    """A data folder, a styles folder and a Style Grid folder with PACKS and one index."""

    def __init__(self, index_name, packs=PACKS):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-cards-")
        self.data = os.path.join(self.root, "data")
        self.styles = os.path.join(self.root, "styles")
        self.grid = os.path.join(self.root, "grid")
        for folder in (self.styles, os.path.join(self.grid, "imports"), os.path.join(self.data, "addons")):
            os.makedirs(folder)
        for (where, name), data in packs.items():
            if where.startswith("addon "):
                addon_id = where.split(" ", 1)[1]
                folder = os.path.join(self.data, "addons", addon_id)
                if not os.path.isdir(folder):
                    os.makedirs(os.path.join(folder, "cards"))
                    with io.open(os.path.join(folder, "nyxdiffusion-addon.json"), "w", encoding="utf-8") as handle:
                        json.dump({"id": addon_id, "api": 1, "name": addon_id.title()}, handle)
                folder = os.path.join(folder, "cards")
            else:
                folder = {"styles": self.styles, "grid": self.grid, "imports": os.path.join(self.grid, "imports")}[where]
            with open(os.path.join(folder, name), "wb") as handle:
                handle.write(data)
        with io.open(os.path.join(self.data, "addons.json"), "w", encoding="utf-8") as handle:
            json.dump({"on": ["on-pack", "gone-pack"], "remove": ["gone-pack"], "trusted": {}}, handle)
        index, pictures = INDEXES[index_name]
        refs = os.path.join(self.data, "references")
        os.makedirs(refs)
        if index is not None:
            with open(os.path.join(refs, "index.json"), "wb") as handle:
                handle.write(index)
        for card_id in pictures:
            with open(os.path.join(refs, card_id + ".png"), "wb") as handle:
                handle.write(b"\x89PNG\r\n\x1a\n")

    def close(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def engine_cards(self):
        """The cards as Works reads them: the styles folder, the host's packs (the ComfyUI host's
        Style Grid folder) and the add-ons' packs."""
        addons = Addons(os.path.join(self.data, "addons"))
        with mock.patch.object(comfy, "STYLE_GRID", self.grid):
            grid = comfy.ComfyHost.style_files(None)
        return Cards(lambda: csv_files(self.styles) + grid + addons.card_files())

    def server(self, lines):
        """nyxd-check folders on these folders."""
        for line in lines:
            line.update(data=self.data, styles=self.styles, style_grid=self.grid)
        return run("folders", lines)


def every_key(cards):
    """The keys of every card the engine has, and some it has not."""
    cards._load()
    keys = [list(key) for key in sorted(cards._index)]
    return keys + [["plain.csv", "Shadowed_Card"], ["GRID_ONLY.csv", "Import_Shadowed"], ["off.csv", "Off_Card"],
                   ["gone-pack/gone.csv", "Gone_Card"], ["notes.txt", "Not_A_Pack"], ["plain.csv", "style_ink_wash"],
                   ["plain.csv", "STYLE_Ink_Wash "], ["", ""], ["not_utf8.csv", "Bad_"], ["off-pack/off.csv", "Off_Card"]]


class CardsTest(unittest.TestCase):
    def test_every_card_as_the_engine_has_it(self):
        folders = Folders("none")
        try:
            cards = folders.engine_cards()
            keys = every_key(cards)
            answer = folders.server([{"keys": keys, "given": {}, "facts": {}}])[0]
            for key, card in zip(keys, answer["cards"]):
                self.assertEqual(same(card), same(cards.get(key[0], key[1])), "card %r" % (key,))
            found = set(tuple(key) for key, card in zip(keys, answer["cards"]) if card)
            # What is read and what is not, named.
            for key in [("plain.csv", "STYLE_Ink_Wash"), ("no_header.csv", "Solo_Card"), ("lf_only.csv", "Multi_Line"),
                        ("lf_only.csv", "Padded_Name"), ("odd_rows.csv", "Short"), ("odd_rows.csv", "Wide_Space"),
                        ("odd_rows.csv", "Unit_Sep"), ("odd_rows.csv", "Nbsp"), ("quotes.csv", 'Quoted_"Name"'),
                        ("unicode.csv", u"Тёмный_Лес"), ("Upper.CSV", "Upper_Card"), ("grid_only.csv", "Grid_Card"),
                        ("imported.csv", "Import_Card"), ("on-pack/plain.csv", "STYLE_Ink_Wash"), ("on-pack/second.csv", "Addon_Second"),
                        (".hidden.csv", "Hidden_Card")]:
                self.assertIn(key, found)
            for key in [("plain.csv", "Shadowed_Card"), ("GRID_ONLY.csv", "Import_Shadowed"), ("off-pack/off.csv", "Off_Card"),
                        ("gone-pack/gone.csv", "Gone_Card"), ("not_utf8.csv", "Bad_")]:
                self.assertNotIn(key, found)
            ink = answer["cards"][keys.index(["plain.csv", "STYLE_Ink_Wash"])]
            self.assertEqual((ink["prompt"], ink["negative"], ink["description"]), ("ink, {prompt}", "blur", "An ink look"))
        finally:
            folders.close()

    def test_a_pack_changed_on_disk_is_read_again(self):
        folders = Folders("none")
        try:
            with open(os.path.join(folders.styles, "plain.csv"), "wb") as handle:
                handle.write(u"STYLE_Ink_Wash,new words\r\n".encode("utf-8"))
            cards = folders.engine_cards()
            answer = folders.server([{"keys": [["plain.csv", "STYLE_Ink_Wash"], ["plain.csv", "Plain"]], "given": {}, "facts": {}}])[0]
            self.assertEqual(answer["cards"][0]["prompt"], "new words")
            self.assertEqual(same(answer["cards"][0]), same(cards.get("plain.csv", "STYLE_Ink_Wash")))
            self.assertIsNone(answer["cards"][1])
        finally:
            folders.close()

    def test_no_folders_at_all(self):
        answer = run("folders", [{"keys": [["plain.csv", "Plain"]], "given": {}, "facts": {}, "data": os.path.join(tempfile.gettempdir(), "nyxd-nothing-here")}])[0]
        self.assertEqual(answer["cards"], [None])
        self.assertEqual(answer["refs"], [])
        self.assertEqual(answer["names"], {})


class ReferencesTest(unittest.TestCase):
    def test_every_index_as_the_engine_reads_it(self):
        for name in INDEXES:
            folders = Folders(name, packs={})
            try:
                kept = references.References(os.path.join(folders.data, "references"))
                answer = folders.server([{"keys": [], "given": {}, "facts": {}}])[0]
                # The cards in the order of the index, each id where it first was, the later
                # card of one id in its place.
                self.assertEqual(same(answer["refs"]), same(list(kept._cards.values())), name)
                self.assertEqual(sorted(card["id"] for card in answer["refs"]), sorted(card["id"] for card in kept.list()), name)
                # What each is called, as _recipe_request names them.
                names = dict((card["id"], card.get("name") or "") for card in kept.list())
                self.assertEqual(json.dumps(answer["names"], sort_keys=True), json.dumps(names, sort_keys=True), name)
            finally:
                folders.close()

    def test_what_is_kept_named(self):
        folders = Folders("mixed", packs={})
        try:
            answer = folders.server([{"keys": [], "given": {}, "facts": {}}])[0]
            self.assertEqual([card["id"] for card in answer["refs"]], HEX[:3])
            self.assertEqual(answer["names"], {HEX[0]: "First", HEX[1]: "", HEX[2]: "again: the later wins"})
        finally:
            folders.close()


class CleanTest(unittest.TestCase):
    """The server's check of a request with the cards and references it has is the engine's."""

    def check(self, host, index, count, seed):
        folders = Folders(index)
        try:
            with Engine(host) as engine:
                facts = engine.facts()
                engine.works.cards = folders.engine_cards()
                engine.works.references = references.References(os.path.join(folders.data, "references"))
                engine.works.cards._load()
                listed = [list(key) for key in sorted(engine.works.cards._index)][:30]
                maker = Maker(seed, HOSTS[host])
                asked = []
                rng = random.Random(seed)
                for _ in range(count):
                    given = maker.request(facts)
                    if isinstance(given, dict):
                        # Cards and references of these folders, beside the generator's own.
                        if rng.random() < 0.7:
                            given["cards"] = [{"source": source, "name": name} for source, name in rng.sample(listed, rng.randint(0, 6))] + \
                                ([{"source": "plain.csv", "name": "Shadowed_Card"}, {"source": "off-pack/off.csv", "name": "Off_Card"}]
                                 if rng.random() < 0.3 else [])
                        if rng.random() < 0.5:
                            given["refs"] = [{"id": rng.choice(HEX + ["missing", HEX[0].upper()]), "kind": rng.choice(["pose", "character", "style"])}
                                             for _ in range(rng.randint(0, 4))]
                        if rng.random() < 0.3 and isinstance(given.get("controls"), list):
                            for unit in given["controls"]:
                                if isinstance(unit, dict):
                                    unit["ref"] = rng.choice(HEX + ["missing"])
                    asked.append(given)
                answers = folders.server([{"keys": [], "given": given, "facts": facts} for given in asked])
                for given, answer in zip(asked, answers):
                    self.assertEqual(same(answer["ok"]), same(engine.clean(given)), "clean of %s" % same(given)[:2000])
        finally:
            folders.close()

    def test_rich_host_with_references(self):
        self.check("rich", "mixed", 400, 11)

    def test_rich_host_without_an_index(self):
        self.check("rich", "none", 200, 12)

    def test_bare_host(self):
        self.check("bare", "mixed", 200, 13)

    def test_index_that_cannot_be_read(self):
        self.check("odd", "not json", 200, 14)


if __name__ == "__main__":
    unittest.main()
