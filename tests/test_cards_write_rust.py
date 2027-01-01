"""The app's server changes the cards as the engine did (app/server/src/card_answers.rs,
card_pictures.rs): POST /cards/favourite and /cards/picture/hide, /show, /remove,
/use-style-grid and /undo answer as the Works methods that answered them, and leave the same
files behind (card-favourites.json, card_pictures/card_pictures.json, the pictures, the step
Undo takes back in card_pictures/.removed). The engine, which still keeps a chosen or a made
picture in that index, and the server share it under one lock file.
"""
import io
import json
import os
import shutil
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from held_lock import hold  # noqa: E402
from test_cards_read_rust import Folders, GridHost, post  # noqa: E402
from test_library_rust import setUpModule  # noqa: E402,F401

from nyxdiffusion import card_pictures, web  # noqa: E402

ENGINE = {
    "/cards/favourite": "answer_card_favourite",
    "/cards/picture/hide": "answer_card_picture_hide",
    "/cards/picture/show": "answer_card_picture_show",
    "/cards/picture/remove": "answer_card_picture_remove",
    "/cards/picture/use-style-grid": "answer_card_picture_use_stylegrid",
    "/cards/picture/undo": "answer_card_picture_undo",
}


def card(source, name, **more):
    return dict(more, source=source, name=name)


class CardsWriteTest(Folders):
    def ask(self, path, body):
        """The same change asked of the engine and of the server: their answers, then their
        folders, are the same."""
        given = body if isinstance(body, (bytes, bytearray)) else json.dumps(body).encode("utf-8")
        try:
            parsed = json.loads(given.decode("utf-8"))
        except ValueError:
            parsed = None
        expected = getattr(self.works, ENGINE[path])(parsed if isinstance(parsed, dict) else None)
        found = post(self.port, path, given)
        self.assertEqual(found[0], expected[0], "%s %r" % (path, body))
        self.same_json(found[1], expected[1], "%s %r" % (path, body))
        self.same_folders("%s %r" % (path, body))
        return found

    def files(self, folder):
        found = {}
        for top, _folders, names in os.walk(folder):
            for name in names:
                if name.endswith((".lock", ".tmp")) or name.startswith("library.db") or name.startswith("index"):
                    continue
                path = os.path.join(top, name)
                with open(path, "rb") as handle:
                    found[os.path.relpath(path, folder).replace("\\", "/")] = handle.read()
        return found

    def same_folders(self, what):
        engine, server = self.files(self.engine_folder), self.files(self.server_folder)
        self.assertEqual(sorted(server), sorted(engine), what)
        for name in engine:
            self.assertEqual(server[name], engine[name], "%s: %s" % (what, name))

    def index(self, folder):
        with io.open(os.path.join(folder, "card_pictures", "card_pictures.json"), encoding="utf-8") as handle:
            return json.load(handle)

    # ------------------------------------------------------------ favourites

    def test_favourites_are_kept_as_the_engine_kept_them(self):
        # The file the engine wrote is read with its broken entries left out, and written sorted.
        self.ask("/cards/favourite", card("pack.csv", "Weighted", favourite=True))
        self.ask("/cards/favourite", card("pack.csv", "Weighted", favourite=True))  # twice: once kept
        self.ask("/cards/favourite", card(u"pack.csv", u"Тёмный_Лес", favourite=False))
        self.ask("/cards/favourite", card("pack.csv", "Weighted", favourite=False))
        self.ask("/cards/favourite", card("pack.csv", "Weighted", favourite=False))  # not there: nothing
        self.ask("/cards/favourite", card("other.csv", "Plain", favourite=True))  # one name, two packs
        # Only true itself marks a favourite: "yes", 1 and a missing flag take it off.
        for flag in ("yes", 1, "true", None, [True]):
            self.ask("/cards/favourite", card("other.csv", "STYLE_Ink_Wash", favourite=True))
            self.ask("/cards/favourite", card("other.csv", "STYLE_Ink_Wash", favourite=flag))
        self.ask("/cards/favourite", {"source": "other.csv", "name": "STYLE_Ink_Wash"})
        # No such card: nothing written. A card named by numbers or nothing is none.
        for body in (card("gone.csv", "Gone", favourite=True), card("pack.csv", "plain", favourite=True),
                     card("pack.csv", 5, favourite=True), {"favourite": True}, {}, [], "x", None):
            self.ask("/cards/favourite", body)
        self.ask("/cards/favourite", b"{not json")
        with io.open(os.path.join(self.server_folder, web.CARD_FAVOURITES), encoding="utf-8") as handle:
            kept = json.load(handle)
        self.assertEqual(kept, sorted(kept), "kept sorted")
        self.assertIn(["other.csv", "Plain"], kept)
        self.assertNotIn(["pack.csv"], kept)

    def test_a_broken_or_missing_favourites_file_starts_again(self):
        for text in (u"", u"{", u'{"a": 1}', u"[1, 2]", u'[["a", "b", "c"]]', u"\ufeff[]"):
            for folder in (self.engine_folder, self.server_folder):
                with io.open(os.path.join(folder, web.CARD_FAVOURITES), "w", encoding="utf-8") as handle:
                    handle.write(text)
            self.ask("/cards/favourite", card("big.csv", "Card_100", favourite=True))
        for folder in (self.engine_folder, self.server_folder):
            os.remove(os.path.join(folder, web.CARD_FAVOURITES))
        self.ask("/cards/favourite", card("big.csv", "Card_101", favourite=False))
        self.ask("/cards/favourite", card("big.csv", "Card_101", favourite=True))

    # ------------------------------------------------------------ hiding and showing

    def test_style_grids_picture_is_hidden_and_shown(self):
        glow = card("pack.csv", "light_soft_glow")
        # Shown already, on the index as the engine left it (a broken entry in it): not written.
        self.ask("/cards/picture/show", glow)
        # Nor is an empty entry left for another card to be written with the next change.
        self.ask("/cards/picture/show", card("pack.csv", "Weighted"))
        self.ask("/cards/picture/hide", glow)
        self.ask("/cards/picture/hide", glow)  # hidden already: no step, nothing written
        self.ask("/cards/picture/undo", {})  # shown again
        self.ask("/cards/picture/undo", {})  # nothing left to put back
        self.ask("/cards/picture/show", glow)  # shown already
        self.ask("/cards/picture/hide", glow)
        self.ask("/cards/picture/show", glow)
        self.ask("/cards/picture/undo", {})  # hidden again
        # A card already hidden by the index, one marked hidden 0, a card's own pictures in front.
        self.ask("/cards/picture/show", card("grid.csv", "Grid_Card"))
        self.ask("/cards/picture/hide", card("grid.csv", "Grid_Two"))
        self.ask("/cards/picture/hide", card("pack.csv", "STYLE_Ink_Wash"))
        # Style Grid has no picture of it: refused; shown is let through as it hides nothing.
        for name in ("Weighted", "light_hard", "Тёмный_Лес"):
            self.ask("/cards/picture/hide", card("pack.csv", name))
            self.ask("/cards/picture/show", card("pack.csv", name))
        for body in (card("gone.csv", "x"), {}, [], None, card("pack.csv", None)):
            self.ask("/cards/picture/hide", body)
            self.ask("/cards/picture/show", body)

    # ------------------------------------------------------------ removing and undoing

    def test_own_pictures_are_removed_and_put_back(self):
        ink = card("pack.csv", "STYLE_Ink_Wash")
        self.ask("/cards/picture/remove", ink)  # chosen first
        self.ask("/cards/picture/remove", ink)  # then made: the chosen one cannot come back now
        self.ask("/cards/picture/remove", ink)  # nothing of its own left
        self.ask("/cards/picture/undo", {})  # made comes back
        self.ask("/cards/picture/undo", {})
        # Its record is no object; its file gone; a record with odd values.
        self.ask("/cards/picture/remove", card("big.csv", "Card_001"))
        self.ask("/cards/picture/undo", {})
        self.ask("/cards/picture/remove", card("other.csv", "Plain"))
        self.ask("/cards/picture/remove", card("big.csv", "Card_002"))
        self.ask("/cards/picture/undo", {})
        for body in (card("gone.csv", "x"), card("pack.csv", "Weighted"), {}, None):
            self.ask("/cards/picture/remove", body)
        # Hiding after a removal: the removed file is let go, Undo shows Style Grid's again.
        self.ask("/cards/picture/remove", card("pack.csv", "Plain"))
        self.ask("/cards/picture/hide", card("pack.csv", "light_soft_glow"))
        self.ask("/cards/picture/undo", {})
        self.ask("/cards/picture/undo", {})

    def test_style_grids_picture_is_used_instead(self):
        ink = card("pack.csv", "STYLE_Ink_Wash")
        self.ask("/cards/picture/use-style-grid", ink)  # chosen and made, one step
        self.ask("/cards/picture/use-style-grid", ink)  # nothing left: no step lost
        self.ask("/cards/picture/undo", {})  # both come back
        self.ask("/cards/picture/hide", ink)
        self.ask("/cards/picture/use-style-grid", ink)  # Style Grid's is hidden, still there
        self.ask("/cards/picture/undo", {})
        # No picture of Style Grid's: refused, its own pictures kept.
        self.ask("/cards/picture/use-style-grid", card("big.csv", "Card_002"))
        self.ask("/cards/picture/use-style-grid", card("pack.csv", "Plain"))  # oldest key, its made one
        self.ask("/cards/picture/use-style-grid", card("gone.csv", "x"))
        self.ask("/cards/picture/undo", {})
        self.ask("/cards/picture/undo", {})

    def test_steps_written_by_hand_or_broken(self):
        steps = os.path.join("card_pictures", ".removed", "step.json")
        for text in (u"", u"{", u"{}", u"[]", u"5", u'[{"kind": "made"}]', u'[{"kind": "nope", "key": "x"}]',
                     u'[{"key": "%s", "kind": "made", "source": "pack.csv", "name": "Plain", "record": {"at": "kept"}}]'
                     % card_pictures.key_of("pack.csv", "Plain"),
                     u'[{"hidden": 1, "source": "pack.csv", "name": "Weighted"}]',
                     u'[{"hidden": false, "kind": null, "source": "grid.csv", "name": "Grid_Card"}]',
                     u'[{"key": "%s", "kind": "made", "source": "big.csv", "name": "Card_001", "new": true}]'
                     % card_pictures.key_of("big.csv", "Card_001")):
            for folder in (self.engine_folder, self.server_folder):
                os.makedirs(os.path.join(folder, "card_pictures", ".removed"), exist_ok=True)
                with io.open(os.path.join(folder, steps), "w", encoding="utf-8") as handle:
                    handle.write(text)
            self.ask("/cards/picture/undo", {})

    def test_a_file_put_back_without_its_record_gets_the_time_now(self):
        plain = card("pack.csv", "Plain")
        post(self.port, "/cards/picture/remove", json.dumps(plain).encode("utf-8"))
        steps = os.path.join(self.server_folder, "card_pictures", ".removed", "step.json")
        with io.open(steps, encoding="utf-8") as handle:
            step = json.load(handle)
        step[0]["record"] = None
        with io.open(steps, "w", encoding="utf-8") as handle:
            json.dump(step, handle)
        status, answer = post(self.port, "/cards/picture/undo", b"{}")
        self.assertEqual((status, answer["put"]), (200, ["made"]))
        at = self.index(self.server_folder)["cards"][card_pictures.key_of("pack.csv", "Plain")]["made"]["at"]
        self.assertRegex(at, r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$")
        self.assertFalse(os.path.exists(os.path.dirname(steps)), "the step is gone once used")

    # ------------------------------------------------------------ one index, two programs

    def test_the_engine_and_the_server_share_one_index(self):
        # The engine keeps a library picture as a card's own on the server's folder; the server
        # takes it back with Undo, and the engine sees that at once.
        engine = web.Works(GridHost(), self.server_folder, self.styles)
        try:
            picture = engine.library.made_with("pack.csv", "Plain")[0]["id"]
            status, answer = engine.answer_card_picture_choose(card("pack.csv", "Plain", picture=picture))
            self.assertEqual((status, answer["card"]["picture"]), (200, "chosen"))
            status, answer = post(self.port, "/cards/picture/undo", b"{}")
            self.assertEqual((status, answer["put"], answer["card"]["picture"]), (200, ["chosen"], "made"))
            self.assertEqual(engine._card_shows("pack.csv", "Plain")["picture"], "made")
            # The server hides; the engine measures a run (a write of its own) and keeps the mark.
            post(self.port, "/cards/picture/hide", json.dumps(card("pack.csv", "light_soft_glow")).encode("utf-8"))
            engine.card_pictures.measured("512x512", 3.25)
            saved = self.index(self.server_folder)
            self.assertTrue(saved["cards"][card_pictures.key_of("pack.csv", "light_soft_glow")]["hidden"])
            self.assertEqual(saved["seconds"], {"512x512": 3.2})
            # The engine's own step (a chosen picture) is the one the server's Undo takes back.
            engine.answer_card_picture_choose(card("pack.csv", "Plain", picture=picture))
            status, answer = post(self.port, "/cards/picture/undo", b"{}")
            self.assertEqual(answer["put"], ["chosen"])
            self.assertEqual(engine.card_pictures.settings()["seconds"], {"512x512": 3.2})
        finally:
            engine.library.close()

    def test_the_server_waits_for_the_engines_lock(self):
        lock = os.path.join(self.server_folder, "card_pictures", "card_pictures.json.lock")
        let_go = hold(lock)
        said = []
        asking = threading.Thread(target=lambda: said.append(post(self.port, "/cards/picture/hide",
                                                                  json.dumps(card("pack.csv", "light_soft_glow")).encode("utf-8"))))
        asking.start()
        time.sleep(0.6)
        self.assertEqual(said, [], "held while the engine holds the index")
        self.assertNotIn(card_pictures.key_of("pack.csv", "light_soft_glow"), self.index(self.server_folder)["cards"])
        let_go()
        asking.join(60)
        self.assertEqual(said[0][0], 200)
        self.assertFalse(os.path.exists(lock), "let go after")

    def test_many_changes_at_once_lose_none(self):
        names = ["Card_%03d" % number for number in range(40)]
        threads = [threading.Thread(target=post, args=(self.port, "/cards/favourite",
                                                       json.dumps(card("big.csv", name, favourite=True)).encode("utf-8")))
                   for name in names]
        threads += [threading.Thread(target=post, args=(self.port, "/cards/picture/hide",
                                                        json.dumps(card("pack.csv", "light_soft_glow")).encode("utf-8")))
                    for _ in range(10)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        with io.open(os.path.join(self.server_folder, web.CARD_FAVOURITES), encoding="utf-8") as handle:
            kept = json.load(handle)
        for name in names:
            self.assertIn(["big.csv", name], kept)
        saved = self.index(self.server_folder)
        self.assertTrue(saved["cards"][card_pictures.key_of("pack.csv", "light_soft_glow")]["hidden"])
        self.assertEqual(len([key for key in saved["cards"]]), len(set(saved["cards"])))

    def test_the_engine_no_longer_answers_them(self):
        table = web.routes(self.works, None)
        asked = set((method, path) for method, path, _kind, _handler in table)
        for path in ENGINE:
            self.assertNotIn(("POST", path), asked)
        # Choosing a picture of the library is the server's too (tests/test_import_rust.py).
        self.assertNotIn(("POST", "/cards/picture/choose"), asked)
        self.assertIn(("POST", "/cards/pictures/make"), asked)

    def test_a_page_of_another_site_is_refused(self):
        import urllib.request
        import urllib.error
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion/cards/picture/hide" % self.port,
                                         data=json.dumps(card("pack.csv", "light_soft_glow")).encode("utf-8"),
                                         headers={"Content-Type": "application/json", "Origin": "http://evil.example"}, method="POST")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=60)
        self.assertEqual(caught.exception.code, 403)
        self.assertNotIn(card_pictures.key_of("pack.csv", "light_soft_glow"), self.index(self.server_folder)["cards"])


if __name__ == "__main__":
    unittest.main()
