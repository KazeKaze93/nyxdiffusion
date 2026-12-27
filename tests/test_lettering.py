"""Letter's engine: areas with a look of their own, soft edges, and items left out of the picture."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

from nyxdiffusion import letter_fonts  # noqa: E402
from nyxdiffusion.tools.lettering import core, fonts, web  # noqa: E402
from nyxdiffusion.tools.lettering.fonts import DEFAULT_FONT, list_fonts, missing_glyphs  # noqa: E402
from nyxdiffusion.web import keep_more  # noqa: E402

# As the app sets them (web.attach_lettering).
fonts.FONTS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "fonts")
fonts.BUNDLED_DIR = os.path.join(fonts.FONTS_DIR, "bundled")

GREY = (120, 130, 140)


def picture(width=400, height=300):
    return Image.new("RGB", (width, height), GREY)


def box(x0, y0, x1, y1):
    return [{"type": "polygon", "points": [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]}]


def area(**more):
    return dict({"id": "a", "kind": "text", "text": "Hi", "fill": "light", "shapes": box(100, 80, 300, 220)}, **more)


def lettered(regions, hidden=None, **more):
    scene = core.arrange(picture(), regions=regions, **more)
    scene["hidden"] = hidden or []
    return np.array(core.draw(picture(), scene)), scene


class OwnLook(unittest.TestCase):
    def test_a_fill_and_an_outline_of_its_own(self):
        plain, _ = lettered([area()])
        self.assertEqual(tuple(plain[90, 110]), (250, 250, 250))
        own, _ = lettered([area(body="#ff0000", line="#00ff00", line_width=4)])
        self.assertEqual(tuple(own[90, 110]), (255, 0, 0))
        self.assertEqual(tuple(own[150, 97]), (0, 255, 0))
        # The usual outline is 2 pixels here: four times that reaches 8 out, and no further.
        self.assertGreater(int(own[150, 93, 1]), 240)
        self.assertEqual(tuple(own[150, 89]), GREY)

    def test_no_outline_at_all(self):
        bare, _ = lettered([area(line_width=0)])
        self.assertEqual(tuple(bare[150, 97]), GREY)
        self.assertEqual(tuple(bare[90, 110]), (250, 250, 250))

    def test_the_letters_are_light_on_a_dark_fill_of_its_own_and_dark_on_a_light_one(self):
        dark, _ = lettered([area(body="#101010")])
        self.assertGreater(dark[90:210, 110:290].max(), 240)
        light, _ = lettered([area(fill="dark", body="#ffffff")])
        self.assertLess(light[90:210, 110:290].min(), 15)

    def test_ink_of_its_own_touches_no_other_area(self):
        out, _ = lettered([area(ink="#ff0000", shapes=box(10, 80, 190, 220)), area(id="b", shapes=box(210, 80, 390, 220))])
        reds = lambda part: int(((part[..., 0] > 200) & (part[..., 1] < 60)).sum())  # noqa: E731
        self.assertGreater(reds(out[80:220, 10:190]), 50)
        self.assertEqual(reds(out[80:220, 210:390]), 0)

    def test_ink_on_the_art_and_on_an_effect(self):
        for kind in ("text", "sfx"):
            out, _ = lettered([area(kind=kind, fill="none", ink="#00ff00")])
            greens = ((out[..., 1] > 200) & (out[..., 0] < 60)).sum()
            self.assertGreater(int(greens), 50, kind)

    def test_a_font_of_its_own_changes_only_that_area(self):
        other = next(name for name in list_fonts() if name != DEFAULT_FONT and not missing_glyphs(name, "HI"))
        two = [area(shapes=box(10, 80, 190, 220)), area(id="b", shapes=box(210, 80, 390, 220))]
        style = core.Style()
        style.font = DEFAULT_FONT
        before, _ = lettered(two, style=style)
        after, scene = lettered([dict(two[0], font=other), two[1]], style=style)
        self.assertTrue((before[:, :200] != after[:, :200]).any())
        self.assertTrue((before[:, 200:] == after[:, 200:]).all())
        self.assertEqual(scene["info"]["warnings"], [])

    def test_a_font_without_the_letters_gives_way_with_a_warning(self):
        letters = u"ПРИВЕТ"
        lacking = [name for name in list_fonts() if missing_glyphs(name, letters)]
        if not lacking:
            self.skipTest("every font here has Cyrillic")
        _, scene = lettered([area(text=letters, font=lacking[0])])
        self.assertEqual(scene["regions"][0]["font"], DEFAULT_FONT)
        self.assertIn(lacking[0], scene["info"]["warnings"][0])

    def test_nonsense_is_no_look(self):
        given = area(font="No such font", mood="no such mood", ink="red", body="#12", line=5, line_width="wide", soft=1)
        clean = core._regions([given])[0]
        for key in ("font", "mood", "ink", "body", "line", "line_width", "soft"):
            self.assertNotIn(key, clean)
        # An area on the art has no fill to color, a cover no letters.
        self.assertNotIn("body", core._regions([area(fill="none", body="#ffffff")])[0])
        self.assertNotIn("ink", core._regions([area(kind="censor", ink="#ffffff")])[0])


class SoftEdge(unittest.TestCase):
    def test_a_soft_cover_fades_at_its_edge_and_is_solid_in_the_middle(self):
        hard, _ = lettered([area(kind="censor", look="bar", text="")])
        soft, _ = lettered([area(kind="censor", look="bar", text="", soft=1)])
        self.assertEqual(tuple(hard[150, 105]), (0, 0, 0))
        self.assertGreater(int(soft[150, 105].min()), 80)
        self.assertLess(int(soft[150, 200].max()), 10)
        self.assertEqual(tuple(soft[150, 95]), GREY)

    def test_the_edge_of_the_picture_is_no_edge_of_the_area(self):
        soft, _ = lettered([area(kind="censor", look="bar", text="", soft=0.5, shapes=box(-10, -10, 410, 310))])
        self.assertLess(int(soft.max()), 5)


class FoundBefore(unittest.TestCase):
    def test_the_bubbles_are_told_before_anything_is_written(self):
        from PIL import ImageDraw
        image = Image.new("RGB", (600, 400), (70, 90, 120))
        pen = ImageDraw.Draw(image)
        pen.ellipse((60, 50, 250, 170), fill="white", outline="black", width=3)
        session = web.new_session(image)
        answer = web.render_session(session, "", "", "", False, {})
        self.assertTrue(answer["empty"])
        self.assertEqual(answer["items"], [])
        self.assertEqual(len(answer["bubbles"]), 1)
        self.assertEqual(answer["info"]["bubbles_found"], 1)
        # Nothing is drawn for it: the picture is the one that came.
        self.assertIsNone(session["result"])
        written = web.render_session(session, "Hi", "", "", False, {})
        self.assertEqual(written["bubbles"], answer["bubbles"])


class LeftOut(unittest.TestCase):
    def test_a_hidden_item_is_not_drawn_and_nothing_else_moves(self):
        given = dict(caption="Later that day", sfx="BOOM\nCRASH")
        everything, scene = lettered([], **given)
        without, again = lettered([], hidden=["sfx:0"], **given)
        self.assertEqual(scene["items"], again["items"])
        self.assertTrue((everything != without).any())
        x, y, (w, h) = scene["items"][1]["x"], scene["items"][1]["y"], scene["items"][1]["nominal"]
        self.assertEqual(scene["items"][1]["id"], "sfx:0")
        self.assertTrue((without[y:y + h, x:x + w] == GREY).all())
        nothing, _ = lettered([], hidden=["caption", "sfx:0", "sfx:1"], **given)
        self.assertTrue((nothing == GREY).all())

    def test_the_text_of_a_found_bubble_has_an_id_and_can_be_hidden(self):
        from PIL import ImageDraw
        drawn = picture()
        ImageDraw.Draw(drawn).ellipse((100, 60, 300, 200), fill=(255, 255, 255), outline=(0, 0, 0), width=3)
        scene = core.arrange(drawn, "Hello")
        self.assertEqual([item["id"] for item in scene["items"]], ["bubble:0"])
        self.assertTrue((np.array(core.draw(drawn, scene)) != np.array(drawn)).any())
        scene["hidden"] = ["bubble:0"]
        self.assertTrue((np.array(core.draw(drawn, scene)) == np.array(drawn)).all())

    def test_the_answer_takes_the_hidden_ids_and_shrugs_off_nonsense(self):
        session = web.new_session(picture(), "p")
        body = {"session": session["id"], "caption": "Later", "settings": {}, "hidden": ["caption", 7, None]}
        code, answer = web.answer_render(body)
        self.assertEqual((code, [item["id"] for item in answer["items"]]), (200, ["caption"]))
        self.assertTrue((np.array(session["result"].convert("RGB")) == GREY).all())
        self.assertEqual(web.answer_render(dict(body, hidden="caption"))[0], 200)
        self.assertTrue((np.array(session["result"].convert("RGB")) != GREY).any())

    def test_a_saved_page_keeps_names_locks_and_what_is_hidden(self):
        with tempfile.TemporaryDirectory() as root:
            flags = {"area:a": {"name": "Narrator", "locked": True}, "caption": {"hidden": True}}
            web.save_edit(root, "comic", 1, {"panels": {}}, {"pins": {}, "regions": [area()], "flags": flags})
            code, opened = web.answer_page_load({"project": "comic", "number": 1}, root)
            self.assertEqual((code, opened["lettering"]["flags"]), (200, flags))
            self.assertNotIn("texts", opened["lettering"])

    def test_a_saved_page_keeps_its_words_and_which_picture_is_in_a_panel(self):
        with tempfile.TemporaryDirectory() as root:
            session = web.new_session(picture(), "seed 5")
            fill = {"session": session["id"], "name": "seed 5", "picture": "abc", "zoom": 2}
            texts = {"text": u"Раз\nДва", "caption": "Later", "sfx": None, "more": "x"}
            web.save_edit(root, u"Моя книга", 3, {"panels": {"1": fill, "2": dict(fill, picture=7)}}, {"texts": texts})
            code, opened = web.answer_page_load({"project": u"Моя_книга", "number": 3}, root)
            self.assertEqual((code, opened["page"]["project"]), (200, u"Моя_книга"))
            self.assertEqual(opened["lettering"]["texts"], {"text": u"Раз\nДва", "caption": "Later", "sfx": ""})
            panels = opened["page"]["panels"]
            self.assertEqual((panels["1"]["picture"], panels["1"]["zoom"]), ("abc", 2))
            self.assertNotIn("picture", panels["2"])

    def test_a_comic_is_a_folder_named_in_any_alphabet_and_never_outside(self):
        for name, folder in (("My book!", "My_book"), (u"Книга 2", u"Книга_2"), ("../../up", "up"), ("  ", "comic"), (None, "comic"), ("x" * 90, "x" * 60)):
            self.assertEqual(web._slug(name, "comic"), folder)


class LentLetters(unittest.TestCase):
    """What the default font has not: drawn in a font that has it, left out and told when none has."""

    NOWHERE = "\U00013000"  # an Egyptian hieroglyph

    def setUp(self):
        letter_fonts.attach()
        if not any(os.path.isfile(os.path.join(folder, name)) for folder in fonts._system_dirs() for _, name in letter_fonts.MANY_LETTERS):
            self.skipTest("no font with Chinese letters here")

    def test_the_chinese_letters_are_drawn_and_no_boxes(self):
        """[LETTER-028]"""
        chinese, scene = lettered([area(text="中")])
        self.assertEqual(scene["info"]["warnings"], [])  # the default font was not chosen by anybody
        other, _ = lettered([area(text="国")])
        self.assertTrue((chinese != other).any(), "two letters look the same: boxes")

    def test_a_chosen_font_that_borrows_says_so_and_stays_for_its_own_letters(self):
        plain, _ = lettered([area(text="OK", font="Bangers")])
        _, scene = lettered([area(text="OK 中", font="Bangers")])
        self.assertEqual(scene["regions"][0]["font"], "Bangers")
        self.assertRegex(scene["info"]["warnings"][0], '^The font "Bangers" has no letters for 中: they are drawn in ".+"[.]$')
        font = letter_fonts.load_font("Bangers", 40)
        self.assertEqual(bytes(font.getmask("OK")), bytes(fonts.load_font("Bangers", 40).getmask("OK")))
        self.assertAlmostEqual(font.getlength("OK中"), font.getlength("OK") + font.getlength("中"), places=3)

    def test_a_letter_no_font_has_is_left_out_and_told_once(self):
        with_it, scene = lettered([area(text="Hi" + self.NOWHERE), area(id="b", text="Hi" + self.NOWHERE, font="Bangers", shapes=box(10, 10, 90, 60))])
        without, _ = lettered([area(text="Hi"), area(id="b", text="Hi", font="Bangers", shapes=box(10, 10, 90, 60))])
        self.assertTrue((with_it == without).all())
        self.assertEqual(scene["info"]["warnings"], [letter_fonts.LEFT_OUT % self.NOWHERE])
        lettered([area(text=self.NOWHERE)])  # nothing left of a text is no error

    def test_the_drawing_sits_where_the_anchor_says(self):
        font = letter_fonts.load_font(DEFAULT_FONT, 50)
        drawn = {}
        for anchor in ("ls", "ms", "rs", "la"):
            image = Image.new("L", (600, 300))
            ImageDraw.Draw(image).text((300, 150), "Hi 中", font=font, fill=255, anchor=anchor)
            drawn[anchor] = image.getbbox()
        width = font.getlength("Hi 中")
        self.assertLessEqual(abs(drawn["ls"][0] - drawn["ms"][0] - width / 2), 1)
        self.assertLessEqual(abs(drawn["ls"][0] - drawn["rs"][0] - width), 1)
        self.assertEqual(drawn["la"][1] - drawn["ls"][1], font.getmetrics()[0])

    def test_chinese_breaks_between_its_letters_and_not_before_a_stop(self):
        words = [word for word, _, _ in letter_fonts.parse_text("今天天气好，（我们）去Paris！ well-known", False)[0]]
        self.assertEqual(words, ["今", "天", "天", "气", "好，", "（我", "们）", "去", "Paris！", "well-", "known"])
        self.assertEqual([glued for _, _, glued in letter_fonts.parse_text("好 天气", False)[0]], [False, False, True])
        self.assertEqual(letter_fonts.parse_text("Привет, *мир*!", True), [[("ПРИВЕТ,", False, False), ("МИР!", True, False)]])

    def test_a_saved_page_knows_what_it_is_without(self):
        lettering = {"texts": {"text": "Hi", "caption": self.NOWHERE}, "regions": [{"id": "a", "text": "中\U00013001"}, {"id": "b", "text": "\U00013002"}],
                     "flags": {"b": {"hidden": True}}}
        self.assertEqual(letter_fonts.left_out(lettering), self.NOWHERE + "\U00013001")
        self.assertEqual(letter_fonts.left_out({"texts": None, "regions": ["?"], "flags": {"a": 1}}), "")
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "page_01.edit")
            keep_more(path, {"page": {}, "lettering": {"texts": {"text": "Hi"}}}, None, None)
            self.assertFalse(os.path.exists(path))
            keep_more(path, {"page": {}, "lettering": lettering}, None, None)
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(json.load(handle)["left_out"], self.NOWHERE + "\U00013001")


if __name__ == "__main__":
    unittest.main()
