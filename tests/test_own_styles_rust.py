"""The user's own styles, packs taken in from a file, a preview from a file and the pairs of chosen
styles a pack says do not go together (app/server/src/own_styles.rs, card_answers.rs, composing.rs).
The engine never had these: the answers and the files left behind are checked by themselves.
"""
import csv
import io
import json
import os
import sys
import unittest
import urllib.error
import urllib.parse
import urllib.request

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_cards_read_rust import Folders, post  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

HEAD = "name,prompt,negative_prompt,description,category\n"


class OwnStylesTest(Folders):
    def say(self, path, body):
        return post(self.port, path, json.dumps(body).encode("utf-8"))

    def send(self, path, raw, **query):
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s?%s" % (self.port, path, urllib.parse.urlencode(query)), data=raw, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=20) as answer:
                return answer.status, json.loads(answer.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def find(self, **query):
        with urllib.request.urlopen("http://127.0.0.1:%d/nyxdiffusion/cards/find?%s" % (self.port, urllib.parse.urlencode(query)), timeout=20) as answer:
            return json.loads(answer.read().decode("utf-8"))["cards"]

    def own(self):
        return os.path.join(self.styles, "my_styles.csv")

    def rows(self):
        with io.open(self.own(), encoding="utf-8", newline="") as handle:
            return list(csv.reader(handle))

    def read(self, name):
        with open(os.path.join(self.styles, name), "rb") as handle:
            return handle.read()

    def others(self):
        return {name: self.read(name) for name in os.listdir(self.styles) if not name.startswith("my_styles") and name.endswith(".csv")}

    def test_a_style_is_made_changed_deleted_and_put_back(self):
        """[STYLE-014] Own styles live in one pack; the others stay as they were, byte for byte."""
        before = self.others()
        status, made = self.say("/cards/own/save", {"title": "Мой, туман", "category": "weather mood", "prompt": 'fog, "thick"\nsecond line', "negative": "sun", "description": "d"})
        self.assertEqual(status, 200, made)
        name = made["card"]["name"]
        self.assertEqual((name, made["card"]["source"], made["card"]["category"], made["card"]["title"]), ("WEATHER-MOOD_Мой_туман", "my_styles.csv", "WEATHER-MOOD", "Мой туман"))
        self.assertEqual(self.rows()[1][1].replace("\r\n", "\n"), 'fog, "thick"\nsecond line')
        self.assertEqual([one["name"] for one in self.find(source="my_styles.csv", category="", q="")], [name])
        # The same name again, in other letters: refused, nothing written.
        self.assertEqual(self.say("/cards/own/save", {"title": "мой туман", "category": "WEATHER-MOOD", "prompt": "x"})[0], 409)
        self.assertEqual(self.say("/cards/own/save", {"title": "Two", "category": "WEATHER-MOOD", "prompt": "two"})[0], 200)
        # Changed: the name stays, whatever title is sent.
        status, changed = self.say("/cards/own/save", {"name": name, "title": "Other", "category": "Z", "prompt": "mist", "negative": "", "description": ""})
        self.assertEqual((status, changed["card"]["name"], changed["card"]["prompt"], changed["card"]["negative"]), (200, name, "mist", ""))
        self.assertTrue(os.path.isfile(self.own() + ".bak"))
        status, gone = self.say("/cards/own/delete", {"name": name})
        self.assertEqual((status, gone["at"]), (200, 1))
        self.assertEqual([row[0] for row in self.rows()], ["name", "WEATHER-MOOD_Two"])
        self.assertEqual(self.say("/cards/own/save", gone)[0], 200)
        self.assertEqual([row[0] for row in self.rows()], ["name", name, "WEATHER-MOOD_Two"])
        self.assertEqual(self.say("/cards/own/save", gone)[0], 409)
        self.assertEqual(self.others(), before)

    def test_what_is_refused_changes_nothing(self):
        for body in ({}, {"title": "A", "category": "B"}, {"title": "", "category": "B", "prompt": "x"}, {"title": "A", "category": " , ", "prompt": "x"},
                     {"title": 3, "category": ["B"], "prompt": "x"}):
            self.assertEqual(self.say("/cards/own/save", body)[0], 400, body)
        self.assertFalse(os.path.exists(self.own()))
        self.assertEqual(self.say("/cards/own/save", {"name": "NOPE_x", "prompt": "x"})[0], 404)
        self.assertEqual(self.say("/cards/own/delete", {"name": "NOPE_x"})[0], 404)
        # A file of that name that is no UTF-8 is left alone.
        with open(self.own(), "wb") as handle:
            handle.write(b"name,prompt\n\xff\xfe,x\n")
        self.assertEqual(self.say("/cards/own/save", {"title": "A", "category": "B", "prompt": "x"})[0], 409)
        with open(self.own(), "rb") as handle:
            self.assertEqual(handle.read(), b"name,prompt\n\xff\xfe,x\n")

    def test_columns_of_a_file_made_by_hand_are_kept(self):
        with io.open(self.own(), "w", encoding="utf-8-sig", newline="") as handle:
            handle.write("name,prompt,negative_prompt,description,category,mine\nA_One,one,,,A,keep\nA_Short,short\n")
        self.assertEqual(self.say("/cards/own/save", {"name": "A_One", "prompt": "uno"})[0], 200)
        self.assertEqual(self.say("/cards/own/save", {"name": "A_Short", "prompt": "s", "negative": "n"})[0], 200)
        self.assertEqual(self.rows(), [["name", "prompt", "negative_prompt", "description", "category", "mine"], ["A_One", "uno", "", "", "A", "keep"], ["A_Short", "s", "n", ""]])

    def test_a_pack_from_a_file(self):
        """[STYLE-015] A pack added stands beside the others, is never written over one, and can be put aside."""
        before = self.others()
        raw = (HEAD + "SKY_Red,red sky,,,SKY\nSKY_Blue,blue sky,,,SKY\n").encode("utf-8")
        self.assertEqual(self.send("/cards/packs/add", raw, name="../sky.csv"), (200, {"source": "sky.csv", "count": 2, "already": False}))
        with open(os.path.join(self.styles, "sky.csv"), "rb") as handle:
            self.assertEqual(handle.read(), raw)
        self.assertEqual(len(self.find(source="sky.csv", category="", q="")), 2)
        # The same bytes are there already; others under the same name get a number.
        self.assertEqual(self.send("/cards/packs/add", raw, name="again.csv"), (200, {"source": "sky.csv", "count": 2, "already": True}))
        self.assertEqual(self.send("/cards/packs/add", raw + b"SKY_Green,green,,,SKY\n", name="SKY.csv")[1]["source"], "SKY_2.csv")
        # The name of the own pack is kept for own styles.
        self.assertEqual(self.send("/cards/packs/add", raw + b"SKY_Grey,grey,,,SKY\n", name="my_styles.csv")[1]["source"], "my_styles_2.csv")
        for bad in (b"", b"name,prompt\n", b"a,b\n1,2\n", b"\x89PNG....", "name,prompt\nA,привет\n".encode("cp1251")):
            self.assertEqual(self.send("/cards/packs/add", bad, name="bad.csv")[0], 400, bad)
        self.assertEqual(self.say("/cards/packs/remove", {"source": "sky.csv"})[0], 200)
        self.assertTrue(os.path.isfile(os.path.join(self.styles, "removed", "sky.csv")))
        self.assertEqual(self.find(source="sky.csv", category="", q=""), [])
        # A pack that is Style Grid's, or none, is not touched.
        for source in ("grid.csv", "nothing.csv", "../x.csv", ""):
            self.assertEqual(self.say("/cards/packs/remove", {"source": source})[0], 404, source)
        now = {name: self.read(name) for name in before}
        self.assertEqual(now, before)

    def test_a_preview_from_a_file(self):
        """[STYLE-016] A picture file becomes the style's own preview, and Undo takes it off."""
        self.say("/cards/own/save", {"title": "Fog", "category": "SKY", "prompt": "fog"})
        kept = io.BytesIO()
        Image.new("RGB", (90, 120), (200, 40, 40)).save(kept, "PNG")
        status, answer = self.send("/cards/picture/file", kept.getvalue(), source="my_styles.csv", name="SKY_Fog")
        self.assertEqual((status, answer["card"]["picture"]), (200, "chosen"))
        self.assertEqual(self.send("/cards/picture/file", b"no picture", source="my_styles.csv", name="SKY_Fog")[0], 400)
        self.assertEqual(self.send("/cards/picture/file", kept.getvalue(), source="my_styles.csv", name="None")[0], 404)
        self.assertEqual(self.find(source="my_styles.csv", category="", q="")[0]["picture"], "chosen")
        self.assertEqual(self.say("/cards/picture/undo", {})[0], 200)
        self.assertFalse(self.find(source="my_styles.csv", category="", q="")[0].get("picture"))

    def test_styles_that_do_not_go_together(self):
        """[STYLE-017] Said for a whole name or a category with *, once a pair, and only when asked for."""
        rows = [("HAIR_Long", "Long. Conflicts: HAIR_Short (never); HAT_*."), ("HAIR_Short", "Conflicts: HAIR_Long."), ("HAT_Cap", ""), ("COAT_Red", "Combos: HAIR_Long.")]
        raw = HEAD + "".join('%s,%s,,"%s",\n' % (name, name.lower(), about) for name, about in rows)
        self.assertEqual(self.send("/cards/packs/add", raw.encode("utf-8"), name="pairs.csv")[0], 200)
        picks = [{"source": "pairs.csv", "name": name} for name, _about in rows]
        answer = self.say("/cards/compose", {"prompt": "", "cards": picks, "conflicts": True})[1]
        self.assertEqual([[one["name"] for one in pair] for pair in answer["conflicts"]], [["HAIR_Long", "HAIR_Short"], ["HAIR_Long", "HAT_Cap"]])
        self.assertNotIn("conflicts", self.say("/cards/compose", {"prompt": "", "cards": picks})[1])
        self.assertEqual(self.say("/cards/compose", {"prompt": "", "cards": picks[2:], "conflicts": True})[1]["conflicts"], [])


del Folders   # its own cases run in test_cards_read_rust

if __name__ == "__main__":
    unittest.main()
