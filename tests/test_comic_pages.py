"""The pages of a comic on the disk: a new one never takes the place of another, and a save that
fails half-way leaves the good copy as it was (nyxdiffusion.comic_pages)."""

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nyxdiffusion import comic_pages, web  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402
from test_core import FakeHost  # noqa: E402


def png(colour):
    held = io.BytesIO()
    Image.new("RGB", (64, 80), colour).save(held, "PNG")
    return held.getvalue()


class ComicPagesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.open(self.folder)

    def open(self, folder):
        self.folder = folder
        self.lettering = web.attach_lettering(self.folder)
        works = Works(FakeHost(), self.folder)
        self.routes = dict(((method, path), handler) for method, path, _kind, handler in web.lettering_routes(self.lettering, works))
        self.comics = os.path.join(self.folder, "letter", "comic-pages")

    def page(self, colour):
        """A page of one panel in this colour, as the station sends it to be saved."""
        art = self.routes[("POST", "/letter/session")](png(colour), {"name": "art"})[1]["session"]
        doc = {"size": [300, 400], "layout": {"panel": "1"}, "panels": {"1": {"session": art}}}
        made = self.lettering.answer_page_compose({"page": doc})[1]["session"]
        return {"session": made, "number": 1, "doc": doc, "lettering": {"pins": {}, "regions": []}}

    def save(self, page, project, **more):
        return self.routes[("POST", "/letter/page/export")](dict(page, project=project, **more))

    def files(self, comic="Book"):
        """Every file of a comic with what is in it."""
        found = {}
        for folder, _folders, names in os.walk(os.path.join(self.comics, comic)):
            for name in names:
                with open(os.path.join(folder, name), "rb") as handle:
                    found[os.path.relpath(os.path.join(folder, name), self.comics).replace("\\", "/")] = handle.read()
        return found

    def test_a_page_made_anew_while_the_old_one_is_encoded_is_the_one_shown(self):
        """[LETTER-055] After a start the page is made without its pictures, then with them: the
        first, asked for in between, was kept for the second, and its panels stood empty."""
        for which in ("original", "thumb"):
            with self.subTest(which):
                full = self.page("red")
                empty = {"page": dict(full["doc"], panels={})}
                made = self.lettering.answer_page_compose(empty)[1]["session"]
                session = self.lettering.get_session(made)
                read = self.lettering.session_thumb if which == "thumb" else lambda one: self.lettering.session_png(one, "original")
                name, encode = ("thumbnail_jpeg", self.lettering.thumbnail_jpeg) if which == "thumb" else ("save", Image.Image.save)
                where = self.lettering if which == "thumb" else Image.Image
                turned = []

                def between(image, *args, **more):
                    if not turned:
                        turned.append(True)
                        self.lettering.answer_page_compose({"page": full["doc"], "session": made})
                    return encode(image, *args, **more)

                with mock.patch.object(where, name, between):
                    read(session)
                self.assertTrue(turned)
                shown = Image.open(io.BytesIO(read(session))).convert("RGB")
                red, green, _blue = shown.getpixel((shown.width // 2, shown.height // 2))
                self.assertGreater(red - green, 150)
                # Nothing changes: it is encoded once.
                self.assertIs(read(session), read(session))

    def test_a_result_drawn_anew_while_the_old_one_is_encoded_is_the_one_shown(self):
        """[FIX-057] The same in Text and Anatomy: the result before stood under the new one's number."""
        from nyxdiffusion.tools.anatomy import web as anatomy
        from nyxdiffusion.tools.textfix import web as text

        for tool in (text, anatomy):
            with self.subTest(tool.__name__):
                session = tool.Session(Image.new("RGB", (64, 80), "white"), "x")
                session.result = Image.new("RGB", (64, 80), "blue")
                encode, turned = Image.Image.save, []

                def between(image, *args, **more):
                    if not turned:
                        turned.append(True)
                        session.result = Image.new("RGB", (64, 80), "red")
                        session.png.pop("result", None)
                    return encode(image, *args, **more)

                with mock.patch.object(Image.Image, "save", between):
                    tool.session_png(session, "result")
                shown = Image.open(io.BytesIO(tool.session_png(session, "result"))).convert("RGB")
                self.assertEqual(shown.getpixel((30, 30)), (255, 0, 0))
                self.assertIs(tool.session_png(session, "result"), tool.session_png(session, "result"))

    def test_a_new_page_takes_no_others_place_whatever_the_case(self):
        """[LETTER-029] "book" beside "Book" wrote over its page 1, with no copy kept."""
        self.assertEqual(self.save(self.page("red"), "Book", fresh=True)[0], 200)
        good = self.files()
        code, saved = self.save(self.page("blue"), "book", fresh=True)
        self.assertEqual(code, 200)
        now = self.files()
        self.assertEqual({name: now[name] for name in good}, good)
        self.assertEqual((os.listdir(self.comics), saved["project"], saved["number"], saved["replaced"]), (["Book"], "Book", 2, False))
        self.assertEqual(os.path.normpath(saved["path"]), os.path.normpath(os.path.join(self.comics, "Book", "page_02.png")))
        with open(saved["edit"], encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["page"]["number"], 2)
        self.assertTrue(os.path.isfile(saved["kept"]["1"]))

    def test_a_page_keeps_the_look_it_was_made_with(self):
        """[LETTER-037] The file of a page had no font, colour or mood: it opened in those of the day."""
        page = self.page("red")
        look = {"font": "A font that is gone", "sfx_color": "#ff0000", "spill": False, "sfx_size": 9.5, "odd": ["x"]}
        page["lettering"] = {"pins": {}, "regions": [], "settings": look}
        self.assertEqual(self.save(page, "Book", fresh=True)[0], 200)
        load = self.routes[("POST", "/letter/page/load")]
        kept = {"font": "A font that is gone", "sfx_color": "#ff0000", "spill": False, "sfx_size": 9.5}
        self.assertEqual(load({"project": "Book", "number": 1})[1]["lettering"]["settings"], kept)
        for given in (None, "red", {}):
            page["lettering"]["settings"] = given
            self.assertEqual(self.save(page, "Book")[0], 200)
            self.assertNotIn("settings", load({"project": "Book", "number": 1})[1]["lettering"])

    def test_a_new_page_goes_after_the_last_and_a_known_one_is_replaced(self):
        for colour, number in (("red", 1), ("green", 2), ("blue", 3)):
            self.assertEqual(self.save(self.page(colour), "Book", fresh=True)[1]["number"], number)
        os.remove(os.path.join(self.comics, "Book", "_edit", "page_03.json"))  # its picture alone is a page too
        self.assertEqual(self.save(self.page("white"), "Book", fresh=True, number=3)[1]["number"], 4)
        code, again = self.save(self.page("black"), "Book", number=2)
        self.assertEqual((code, again["number"], again["replaced"]), (200, 2, True))
        with Image.open(again["path"]) as drawn:
            self.assertEqual(drawn.convert("RGB").getpixel((150, 200)), (0, 0, 0))
        self.assertEqual(self.save(self.page("red"), "Book", fresh=True, number=999)[1]["number"], 999)
        self.assertEqual(self.save(self.page("red"), "Book", fresh=True, number=999), (400, {"error": "A comic holds up to 999 pages."}))

    def test_another_copy_under_the_number_is_not_written_over(self):
        """[LETTER-051] Pages were moved in a second window: the first saved its page over another one."""
        for colour in ("red", "green"):
            self.save(self.page(colour), "Book", fresh=True)
        load = self.routes[("POST", "/letter/page/load")]
        stamps = [load({"project": "Book", "number": number})[1]["stamp"] for number in (1, 2)]
        self.assertNotEqual(*stamps)
        good = self.files()
        code, saved = self.save(self.page("blue"), "Book", number=2, over=stamps[0])
        self.assertEqual((code, saved["number"], saved["stayed"], saved["replaced"]), (200, 3, True, False))
        now = self.files()
        self.assertEqual({name: now[name] for name in good}, good)
        self.assertEqual(saved["stamp"], load({"project": "Book", "number": 3})[1]["stamp"])
        # Its own copy is replaced, again and again.
        for colour in ("white", "black"):
            code, saved = self.save(self.page(colour), "Book", number=3, over=saved["stamp"])
            self.assertEqual((code, saved["number"], saved["stayed"], saved["replaced"]), (200, 3, False, True))
        # Nothing under the number, or a page that does not say what it was opened from: as asked.
        self.assertEqual(self.save(self.page("red"), "Book", number=7, over=stamps[0])[1]["number"], 7)
        self.assertEqual(self.save(self.page("red"), "Book", number=1)[1]["number"], 1)
        self.assertNotIn("stamp", load({"project": "Book", "number": 99})[1])

    def test_a_save_that_was_not_answered_is_the_pages_own(self):
        """[LETTER-059] The page was loaded anew before the answer: its own copy was taken for
        another window's, and it was saved a second time as a new page."""
        load = self.routes[("POST", "/letter/page/load")]
        code, first = self.save(self.page("red"), "Book", fresh=True, mark="a")
        self.assertEqual((code, first["number"]), (200, 1))
        # The first save of a page: it still asks for a new place.
        code, again = self.save(self.page("green"), "Book", fresh=True, mark="a", sent="a")
        self.assertEqual((code, again["number"], again["stayed"], again["replaced"]), (200, 1, False, True))
        # A save of a page known by an older stamp.
        self.save(self.page("blue"), "Book", over=again["stamp"], mark="b")
        code, own = self.save(self.page("white"), "Book", over=again["stamp"], mark="b", sent="b")
        self.assertEqual((code, own["number"], own["stayed"]), (200, 1, False))
        self.assertEqual(own["stamp"], load({"project": "Book", "number": 1})[1]["stamp"])
        # Another window's copy has another mark, and one without any is nobody's own.
        for theirs in ({"mark": "c"}, {}):
            self.save(self.page("black"), "Book", **theirs)
            good = self.files()
            code, saved = self.save(self.page("red"), "Book", over=own["stamp"], mark="b", sent="b")
            self.assertEqual((code, saved["stayed"], saved["replaced"]), (200, True, False), theirs)
            now = self.files()
            self.assertEqual({name: now[name] for name in good}, good)

    def test_a_save_that_fails_leaves_the_good_copy(self):
        """[LETTER-030] The page was written straight over the good one: a full disk left it cut off."""
        self.assertEqual(self.save(self.page("red"), "Book", fresh=True)[0], 200)
        good = self.files()
        next_page = self.page("blue")
        drawn = Image.Image.save

        def cut_picture(image, to, *args, **kwargs):
            if isinstance(to, str) and os.path.basename(to) == "page_01.png":
                with open(to, "wb") as handle:
                    handle.write(b"\x89PNG half")
                raise OSError(28, "No space left on device")
            return drawn(image, to, *args, **kwargs)

        with mock.patch.object(Image.Image, "save", cut_picture):
            code, answer = self.save(next_page, "Book")
        self.assertEqual(code, 500)
        self.assertIn("No space left", answer["error"])
        self.assertEqual(self.files(), good)

        def cut_words(data, *args, **kwargs):
            raise OSError(28, "No space left on device")

        with mock.patch.object(self.lettering.json, "dumps", cut_words):  # the file is open and empty by then
            self.assertEqual(self.save(next_page, "Book")[0], 500)
        self.assertEqual({name: held for name, held in self.files().items() if name in good}, good)
        # And with room again it is saved, with nothing left beside.
        code, saved = self.save(next_page, "Book")
        self.assertEqual((code, saved["replaced"]), (200, True))
        self.assertEqual(os.listdir(os.path.join(self.folder, "letter")), ["comic-pages"])
        self.assertEqual(self.routes[("POST", "/letter/page/load")]({"project": "Book", "number": 1})[0], 200)

    def test_what_a_save_cut_off_left_is_in_no_ones_way(self):
        left = os.path.join(self.folder, "letter", "comic-saving", "comic-pages", "Other")
        os.makedirs(left)
        with open(os.path.join(left, "page_01.png"), "wb") as handle:
            handle.write(b"half")
        self.assertEqual(self.save(self.page("red"), "Book", fresh=True)[0], 200)
        self.assertEqual(sorted(os.listdir(self.comics)), ["Book"])
        self.assertFalse(os.path.exists(os.path.join(self.folder, "letter", "comic-saving")))

    def test_a_picture_the_comic_has_is_not_written_again(self):
        page = self.page("red")
        _code, first = self.save(page, "Book", fresh=True)
        before = os.stat(first["kept"]["1"]).st_mtime_ns
        self.assertEqual(self.save(page, "Book")[1]["kept"], first["kept"])
        self.assertEqual(os.stat(first["kept"]["1"]).st_mtime_ns, before)

    def test_a_file_held_by_a_reader_for_a_moment_is_waited_for(self):
        self.assertEqual(self.save(self.page("red"), "Book", fresh=True)[0], 200)
        theirs, tries = os.replace, []

        def held(source, place):
            tries.append(place)
            if len(tries) < 4 and place.endswith("page_01.png"):
                raise PermissionError(13, "in use")
            return theirs(source, place)

        with mock.patch("nyxdiffusion.comic_pages.os.replace", held):
            self.assertEqual(self.save(self.page("blue"), "Book")[0], 200)

    def test_the_files_for_a_developer_go_with_the_page(self):
        code, saved = self.save(self.page("red"), "Book", fresh=True, debug=True)
        self.assertEqual(code, 200)
        self.assertGreater(len(saved["files"]), 2)
        for path in saved["files"]:
            self.assertTrue(os.path.isfile(path), path)
        report = [path for path in saved["files"] if path.endswith(".report.json")][0]
        with open(report, encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["file"], saved["path"])

    # ------------------------------------------------------------ two programs, and one that stops

    def colour(self, number, comic="Book"):
        """What a page reads as, and what it opens as: their colours are to be the same."""
        opened = self.routes[("POST", "/letter/page/load")]({"project": comic, "number": number})[1]["page"]["panels"]["1"]
        with Image.open(os.path.join(self.comics, comic, "page_%02d.png" % number)) as drawn:
            shown = drawn.convert("RGB").getpixel((150, 200))
        with Image.open(os.path.join(self.comics, comic, "_edit", opened["source"]) if "source" in opened else opened["path"]) as source:
            self.assertEqual(shown, source.convert("RGB").getpixel((30, 30)))
        return shown

    def swapped(self):
        """The server puts page 2 before page 1, as Comic::arrange does."""
        comic = os.path.join(self.comics, "Book")
        for folder, ending in ((comic, "png"), (os.path.join(comic, "_edit"), "json")):
            one, two, aside = (os.path.join(folder, name % ending) for name in ("page_01.%s", "page_02.%s", "~page.%s"))
            os.rename(one, aside)
            os.rename(two, one)
            os.rename(aside, two)

    def while_drawn(self, work):
        """`work` happens once, after a page is drawn and before it is put in its place."""
        drawn, done = self.lettering.answer_page_export, []

        def export(*args):
            answer = drawn(*args)
            if not done:
                done.append(True)
                work()
            return answer

        return mock.patch.object(self.lettering, "answer_page_export", export)

    def test_pages_that_change_places_while_one_is_drawn_are_not_written_over(self):
        """[SAFE-001] The page was looked at before it was drawn: another one moved under its number meanwhile and was lost."""
        for colour in ("red", "lime"):
            self.save(self.page(colour), "Book", fresh=True)
        opened = self.routes[("POST", "/letter/page/load")]({"project": "Book", "number": 1})[1]["stamp"]
        with self.while_drawn(self.swapped):
            code, saved = self.save(self.page("blue"), "Book", over=opened)
        self.assertEqual((code, saved["stayed"], saved["number"]), (200, True, 3))
        self.assertEqual([self.colour(number) for number in (1, 2, 3)], [(0, 255, 0), (255, 0, 0), (0, 0, 255)])

    def test_a_number_taken_while_a_new_page_is_drawn_is_not_written_over(self):
        """[SAFE-001] Two new pages at once, and a copy the server makes, chose one number."""
        self.save(self.page("red"), "Book", fresh=True)

        def copied():
            comic = os.path.join(self.comics, "Book")
            for name in ("page_%02d.png", os.path.join("_edit", "page_%02d.json")):
                shutil.copyfile(os.path.join(comic, name % 1), os.path.join(comic, name % 2))

        with self.while_drawn(copied):
            self.assertEqual(self.save(self.page("blue"), "Book", fresh=True)[1]["number"], 3)
        self.assertEqual([self.colour(number) for number in (1, 2, 3)], [(255, 0, 0), (255, 0, 0), (0, 0, 255)])

    def test_a_page_waits_for_the_server_and_says_when_it_cannot(self):
        """[SAFE-001] The two programs had a lock each."""
        self.save(self.page("red"), "Book", fresh=True)
        good = self.files()
        letter = os.path.join(self.folder, "letter")
        theirs = comic_pages._guard(letter)
        with mock.patch("nyxdiffusion.shared.PATIENCE", 0.3), theirs:
            code, answer = self.save(self.page("blue"), "Book")
        self.assertEqual((code, self.files()), (500, good))
        self.assertIn("busy", answer["error"])
        # Pages half-way to their places: nothing comes in between.
        with open(os.path.join(letter, "comics-moving.json"), "w", encoding="utf-8") as handle:
            json.dump({"moves": [["comic-pages/Book/page_01.png", "comic-pages/Book/page_02.png"]]}, handle)
        picture = os.path.join(self.comics, "Book", "page_01.png")
        os.rename(picture, os.path.join(self.comics, "Book", "~page_01.png"))
        self.assertEqual(self.save(self.page("blue"), "Book")[0], 500)
        os.rename(os.path.join(self.comics, "Book", "~page_01.png"), picture)
        self.assertEqual(self.files(), good)
        self.assertEqual(self.save(self.page("blue"), "Book")[0], 200)

    def test_a_save_refused_half_way_leaves_page_and_picture_of_one_kind(self):
        """[SAFE-008] The picture was held by a viewer: what opens the page was the new one already."""
        self.save(self.page("red"), "Book", fresh=True, debug=True)
        good, put = self.files(), comic_pages._put
        for held in ("page_01.png", "page_01.json", "page_01.report.json"):
            with self.subTest(held):
                def refused(source, place):
                    if os.path.basename(place) == held and "comic-saving" not in place and "before" not in source:
                        raise PermissionError(13, "in use")
                    put(source, place)

                with mock.patch.object(comic_pages, "_put", refused):
                    self.assertEqual(self.save(self.page("blue"), "Book", debug=True)[0], 500)
                self.assertEqual({name: now for name, now in self.files().items() if name in good}, good)
                self.assertEqual(self.colour(1), (255, 0, 0))
        self.assertEqual(os.listdir(os.path.join(self.folder, "letter")), ["comic-pages"])

    def test_a_save_that_can_go_neither_on_nor_back_is_finished_later(self):
        """[SAFE-008]"""
        self.save(self.page("red"), "Book", fresh=True)
        put, tries = comic_pages._put, []

        def refused(source, place):
            tries.append(place)
            if len(tries) > 2:
                raise PermissionError(13, "in use")
            put(source, place)

        with mock.patch.object(comic_pages, "_put", refused):
            self.assertEqual(self.save(self.page("blue"), "Book")[0], 500)
        self.assertEqual(self.colour(1), (0, 0, 255))
        self.assertEqual(self.save(self.page("white"), "Book")[0], 200)
        self.assertEqual(self.colour(1), (255, 255, 255))

    def test_a_program_stopped_while_it_saves_leaves_one_page_whole(self):
        """[SAFE-008] Killed at every step: the page of before or the new one, never a half of each."""
        script = (
            "import sys, os; sys.path[:0] = [%r, %r]\n"
            "import test_comic_pages as t; from nyxdiffusion import comic_pages as c\n"
            "case = t.ComicPagesTest(); case.open(sys.argv[1]); page = case.page('blue'); steps = [0]\n"
            "real = os.replace\n"
            "def one(*a):\n"
            "    steps[0] += 1\n"
            "    if steps[0] == int(sys.argv[2]): os._exit(77)\n"
            "    real(*a)\n"
            "c.os.replace = one\n"
            "sys.exit(0 if case.save(page, 'Book')[0] == 200 else 1)\n"
        ) % (os.path.dirname(os.path.abspath(__file__)), os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
        self.save(self.page("red"), "Book", fresh=True)

        def stop(step):
            folder = tempfile.mkdtemp()
            self.addCleanup(shutil.rmtree, folder, True)
            shutil.copytree(os.path.join(self.folder, "letter"), os.path.join(folder, "letter"))
            return folder, subprocess.run([sys.executable, "-c", script, folder, str(step)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

        with ThreadPoolExecutor(4) as pool:
            ended = list(pool.map(stop, range(1, 6)))
        self.assertEqual([done.returncode for _folder, done in ended], [77, 77, 77, 77, 0], ended[-1][1].stdout.decode())
        for step, (folder, _done) in enumerate(ended, 1):
            with self.subTest(step):
                self.open(folder)
                self.assertEqual(self.colour(1), (255, 0, 0) if step == 1 else (0, 0, 255))
                self.assertEqual(self.save(self.page("white"), "Book")[0], 200)
                self.assertEqual(self.colour(1), (255, 255, 255))
                self.assertEqual(os.listdir(os.path.join(folder, "letter")), ["comic-pages"])


if __name__ == "__main__":
    unittest.main()
