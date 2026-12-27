"""The app's server (app/server, references.rs: file, delete, listed) hands out a reference card's
pictures and deletes a card as the engine's own code did (references.References with
Works.reference_file and Works.answer_reference_delete).

Cards are taken in with the engine's References, the index is then edited by hand into corners
(cards whose picture is gone, ids not of the engine's making, one id twice, times of every kind
or none, names past ASCII, a pose), the data folder is copied, and the same questions are put to
the engine on one copy and to nyxd-serve on the other: the same files and JSON back, and the
same references/ folder after, byte for byte. Taking a picture in (/references/add) and the
cards' list are held to the engine elsewhere (test_cards_rust.py).
"""
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from test_library_rust import BINARY, REPO, free_port, lowered, setUpModule  # noqa: E402,F401

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.references import References  # noqa: E402

FOREVER = "max-age=31536000, immutable"
NOT_HERE = (404, {"error": "There is no such thing here."})
NO_CARD = (404, {"error": "There is no such reference image."})
POSE = {"figures": [{"points": [[0.25, 0.5], [1e-07, 0.333333333333]]}], "width": 512, "height": 768}


def take_in(folder, names):
    """Cards taken in as the engine takes them, of pictures of several sizes: their ids."""
    references = References(os.path.join(folder, "references"))
    ids = []
    for n, name in enumerate(names):
        image = Image.new("RGB", ((40, 30), (400, 300), (12, 900), (2100, 50))[n % 4], (n * 40 % 255, 90, 160))
        ids.append(references.add(image, name, POSE if n == 1 else None)["id"])
    return ids


def index_of(folder):
    with io.open(os.path.join(folder, "references", "index.json"), encoding="utf-8") as handle:
        return json.load(handle)["cards"]


def write_index(folder, cards=None, raw=None):
    with io.open(os.path.join(folder, "references", "index.json"), "wb") as handle:
        handle.write(raw if raw is not None else json.dumps({"version": 1, "cards": cards}, ensure_ascii=False).encode("utf-8"))


class Both(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nyxdiffusion-references-")
        self.engine_folder = os.path.join(self.root, "engine")
        self.server_folder = os.path.join(self.root, "server")
        os.makedirs(self.engine_folder)
        self.process = None
        self.works = None
        # The engine that is not there: its port is held without listening, or a test beside this one takes it
        # and what is passed on to the engine waits for an answer that never comes.
        self.no_engine = socket.socket()
        self.no_engine.bind(("127.0.0.1", 0))

    def tearDown(self):
        self.stop()
        self.no_engine.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def stop(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
            self.process = None
        if self.works is not None:
            self.works.library.close()
            self.works = None

    def start(self):
        shutil.copytree(self.engine_folder, self.server_folder)
        self.works = web.Works(FakeHost(), self.engine_folder)
        self.port = free_port()
        self.process = subprocess.Popen([BINARY, "--port", str(self.port), "--worker", str(self.no_engine.getsockname()[1]), "--data", self.server_folder,
                                         "--code", REPO], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.time() + 20
        while time.time() < end:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("nyxd-serve did not start")

    def ask(self, method, path, body=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        request = urllib.request.Request("http://127.0.0.1:%d/nyxdiffusion%s" % (self.port, path), data=data, method=method)
        try:
            with urllib.request.urlopen(request, timeout=30) as answer:
                return answer.status, lowered(answer.headers), answer.read()
        except urllib.error.HTTPError as error:
            return error.code, lowered(error.headers), error.read()

    def files(self, folder):
        place = os.path.join(folder, "references")
        found = {}
        for name in sorted(os.listdir(place)) if os.path.isdir(place) else []:
            with io.open(os.path.join(place, name), "rb") as handle:
                found[name] = handle.read()
        return found

    def picture(self, card_id, size, path=None):
        """GET /reference/{id}/{size}: what the engine's route gave for it (the file, its type
        and FOREVER; or NOT_HERE). path: the path asked, when it is not made of card_id."""
        found = self.works.reference_file(card_id, size) if size in ("thumb", "full") else None
        status, headers, data = self.ask("GET", path or "/reference/%s/%s" % (urllib.parse.quote(card_id, safe=""), urllib.parse.quote(size, safe="")))
        where = path or "%s/%s" % (card_id, size)
        if found is None:
            self.assertEqual((status, json.loads(data.decode("utf-8"))), NOT_HERE, where)
            self.assertEqual(headers.get("cache-control"), "no-store", where)
            return None
        engine_path, kind = found
        with io.open(os.path.join(self.server_folder, "references", os.path.basename(engine_path)), "rb") as handle:
            expected = handle.read()
        with io.open(engine_path, "rb") as handle:
            self.assertEqual(handle.read(), expected, "the copies hold one picture")
        self.assertEqual((status, headers.get("content-type"), headers.get("cache-control")), (200, kind, FOREVER), where)
        self.assertEqual(data, expected, where)
        return data

    def qr_of(self, picture_id):
        status, _headers, data = self.ask("GET", "/picture/qr?id=" + urllib.parse.quote(picture_id))
        return status, json.loads(data.decode("utf-8"))

    def test_whether_the_qr_code_in_a_picture_reads(self):
        """The picture of a QR guide is read here: its text, or that none reads; one drawn round a
        shape that is no code has nothing to read."""
        from nyxdiffusion.library import Library

        take_in(self.engine_folder, ["a shape"])
        library = Library(self.engine_folder)
        grey = library.add(Image.new("RGB", (256, 256), (90, 120, 160)), {"prompt": "x"}, "s1")["id"]
        library.close()
        self.start()
        self.assertEqual(self.qr_of(grey), (200, {"text": None, "drawn": False}))
        self.assertEqual(self.qr_of("nope")[0], 404)
        self.assertEqual(self.qr_of("../index")[0], 404)
        status, _headers, data = self.ask("POST", "/references/qr", {"text": "https://example.com/nyx"})
        self.assertEqual(status, 200)
        code = max(index_of(self.server_folder), key=lambda card: card["name"].startswith("QR "))["id"]
        shape = next(card["id"] for card in index_of(self.server_folder) if card["id"] != code)
        self.stop()
        # The code itself as a picture, one it cannot be read in, one drawn round a shape, one whose card is gone.
        with Image.open(os.path.join(self.server_folder, "references", next(name for name in os.listdir(os.path.join(self.server_folder, "references"))
                                                                          if name.startswith(code) and "thumb" not in name))) as opened:
            card = opened.convert("RGB")
        shutil.rmtree(self.engine_folder)
        shutil.copytree(self.server_folder, self.engine_folder)
        shutil.rmtree(self.server_folder)
        library = Library(self.engine_folder)
        blank = Image.new("RGB", (256, 256), (90, 120, 160))
        guide = lambda ref: {"prompt": "x", "controls": [{"ref": ref, "type": "qr", "model": "m", "weight": 1.1}]}  # noqa: E731
        made = [library.add(image, guide(ref), "s2")["id"] for image, ref in ((card, code), (blank, code), (blank, shape), (blank, "gone"))]
        library.close()
        self.start()
        self.assertEqual([self.qr_of(one) for one in made],
                         [(200, {"text": "https://example.com/nyx", "drawn": True}), (200, {"text": None, "drawn": True}),
                          (200, {"text": None, "drawn": False}), (200, {"text": None, "drawn": True})])

    def delete(self, body, raw=None):
        """POST /references/delete: the engine's answer, and references/ the same after."""
        expected = self.works.answer_reference_delete(body if raw is None else {})
        status, headers, data = self.ask("POST", "/references/delete", body, raw)
        answer = json.loads(data.decode("utf-8"))
        where = "delete %r" % (body if raw is None else raw)
        self.assertEqual(json.dumps([status, answer], ensure_ascii=False), json.dumps(list(expected), ensure_ascii=False), where)
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(self.files(self.server_folder), self.files(self.engine_folder), "references/ after " + where)
        return answer


class PicturesTest(Both):
    def test_every_size_of_every_card(self):
        ids = take_in(self.engine_folder, ["one", u"Шаг ✓", "", "x" * 80])
        self.start()
        for card_id in ids:
            for size in ("thumb", "full"):
                data = self.picture(card_id, size)
                self.assertTrue(data.startswith(b"\xff\xd8" if size == "thumb" else b"\x89PNG"))
        # The size by name only, in its own case.
        for size in ("Thumb", "FULL", "big", "png", " full", "full ", "thumb.jpg", "-thumb", "..", "full%00"):
            self.picture(ids[0], size)
        # A request without a size, or with more parts, is not this route.
        for path in ("/reference/%s" % ids[0], "/reference/%s/full/more" % ids[0], "/reference//full"):
            status, _headers, data = self.ask("GET", path)
            self.assertIn(status, (404, 405, 502, 503), path)
            self.assertNotEqual(data[:4], b"\x89PNG", path)

    def test_ids_that_are_not_cards(self):
        ids = take_in(self.engine_folder, ["a", "b"])
        self.start()
        other = ("1" if ids[0][0] == "0" else "0") + ids[0][1:]
        for card_id in ("nope", other, ids[0].upper(), ids[0][:31], ids[0] + "0", ids[0] + ".png", ids[0] + "-thumb", " " + ids[0],
                        "index", "index.json", "../index", "..", ".", u"ид", ids[0] + "\x00"):
            for size in ("thumb", "full"):
                self.picture(card_id, size)

    def test_paths_that_reach_out(self):
        ids = take_in(self.engine_folder, ["a"])
        with io.open(os.path.join(self.engine_folder, "secret.png"), "wb") as handle:
            handle.write(b"\x89PNG not to be handed out")
        self.start()
        for path in ("/reference/..%2Fsecret/full", "/reference/..%5Csecret/full", "/reference/%2e%2e%2f%2e%2e%2fsecret/full",
                     "/reference/..%2F..%2Fsecret.png/full", "/reference/%s%%2F..%%2F..%%2Fsecret/full" % ids[0],
                     "/reference/C:%5Csecret/full", "/reference/%2Fsecret/full", "/reference/" + "..%2F" * 6 + "secret/thumb"):
            status, _headers, data = self.ask("GET", path)
            self.assertEqual((status, json.loads(data.decode("utf-8"))), NOT_HERE, path)
        # The engine refuses them alike: they are looked up, never joined into a path.
        for card_id in ("../secret", "..\\secret", "../../secret.png", "C:\\secret", "/secret"):
            self.assertIsNone(self.works.reference_file(card_id, "full"), card_id)

    def test_cards_whose_files_are_gone_or_whose_index_is_odd(self):
        ids = take_in(self.engine_folder, ["a", "b", "c", "d", "e"])
        cards = index_of(self.engine_folder)
        place = os.path.join(self.engine_folder, "references")
        os.remove(os.path.join(place, ids[0] + ".png"))         # no picture: not a card
        os.remove(os.path.join(place, ids[1] + "-thumb.jpg"))   # no small one: the full one only
        # A picture of an id the index does not hold, an id not of the engine's making with a
        # picture, one id twice (the later entry is the card).
        with io.open(os.path.join(place, "f" * 32 + ".png"), "wb") as handle:
            handle.write(b"\x89PNG stray")
        with io.open(os.path.join(place, "NOT-OURS.png"), "wb") as handle:
            handle.write(b"\x89PNG theirs")
        write_index(self.engine_folder, cards + [{"id": "NOT-OURS", "name": "x"}, dict(cards[2], name="twice"), "text", None, 5, {"name": "no id"},
                                                 {"id": 7}, {"id": [ids[3]]}])
        self.start()
        for card_id in ids + ["f" * 32, "NOT-OURS"]:
            for size in ("thumb", "full"):
                self.picture(card_id, size)

    def test_indexes_that_cannot_be_read(self):
        ids = take_in(self.engine_folder, ["a"])
        cards = index_of(self.engine_folder)
        for raw in (b"", b"{", b"[]", b"null", b'{"cards": 5}', b'{"cards": {"a": 1}}', b'{"cards": "ab"}',
                    b"\xef\xbb\xbf" + json.dumps({"cards": cards}).encode("utf-8"), json.dumps({"cards": cards}).encode("utf-16"),
                    b"\xff\xfe\xfd", None):
            if raw is None:
                os.remove(os.path.join(self.engine_folder, "references", "index.json"))
            else:
                write_index(self.engine_folder, raw=raw)
            self.start()
            for size in ("thumb", "full"):
                self.picture(ids[0], size)
            self.delete({"id": ids[0]})
            self.stop()
            shutil.rmtree(self.server_folder)

    def test_no_references_folder(self):
        self.start()
        self.picture("0" * 32, "full")
        self.delete({"id": "0" * 32})
        self.assertFalse(os.path.exists(os.path.join(self.server_folder, "references")))


class DeleteTest(Both):
    def test_deleting(self):
        ids = take_in(self.engine_folder, ["one", u"Шаг ✓ two", "three", "four", "five"])
        cards = index_of(self.engine_folder)
        # Times of every kind (the list is newest first, one with no number for a time last,
        # those of one time in the order of the index) and a junk entry, dropped on writing.
        times = [5.5, 5.5, "yesterday", None, -1]
        for card, made in zip(cards, times):
            if made is None:
                del card["created"]
            else:
                card["created"] = made
        write_index(self.engine_folder, cards + ["junk", {"id": "short"}])
        self.start()
        for body in [{"id": "nope"}, {"id": ids[0].upper()}, {"id": 5}, {"id": None}, {"id": [ids[0]]}, {"id": {"id": ids[0]}}, {"id": True},
                     {"id": 0}, {}, {"card": ids[0]}, {"id": "../index"}, {"id": ids[0] + " "}]:
            self.delete(body)
        for raw in (b"not json", b"[1]", b"", b"null", b"\xef\xbb\xbf{}"):
            self.delete(None, raw)
        # Each card in turn; then again (it is no more); the last one leaves an empty index.
        for card_id in [ids[2], ids[2], ids[0], ids[4], ids[1], ids[3], ids[3]]:
            answer = self.delete({"id": card_id})
            if "cards" in answer:
                self.assertNotIn(card_id, [one["id"] for one in answer["cards"]])
            for folder in (self.engine_folder, self.server_folder):
                self.assertFalse(os.path.exists(os.path.join(folder, "references", card_id + ".png")))
                self.assertFalse(os.path.exists(os.path.join(folder, "references", card_id + "-thumb.jpg")))
        self.assertEqual(index_of(self.server_folder), [])
        self.assertEqual(sorted(self.files(self.server_folder)), ["index.json"], "no lock or temporary file is left")

    def test_the_order_of_what_is_left(self):
        ids = take_in(self.engine_folder, ["a", "b", "c", "d", "e", "f", "g"])
        cards = index_of(self.engine_folder)
        for card, made in zip(cards, [10, 10.0, 0, True, -3.25, 1e-07, 7]):
            card["created"] = made
        write_index(self.engine_folder, cards)
        self.start()
        answer = self.delete({"id": ids[-1]})
        # Newest first; a time of True counts as none (last); 10 and 10.0 keep the index's order.
        self.assertEqual([one["id"] for one in answer["cards"]], [ids[0], ids[1], ids[5], ids[2], ids[3], ids[4]])

    def test_a_card_whose_small_picture_is_gone(self):
        ids = take_in(self.engine_folder, ["a", "b"])
        os.remove(os.path.join(self.engine_folder, "references", ids[0] + "-thumb.jpg"))
        self.start()
        self.delete({"id": ids[0]})
        self.delete({"id": ids[0]})

    def test_the_card_of_one_id_twice(self):
        ids = take_in(self.engine_folder, ["a", "b"])
        cards = index_of(self.engine_folder)
        write_index(self.engine_folder, [cards[0], cards[1], dict(cards[0], name="later")])
        self.start()
        self.delete({"id": ids[1]})
        self.assertEqual([(one["id"], one["name"]) for one in index_of(self.server_folder)], [(ids[0], "later")])

    def test_a_pose_and_names_past_ascii_are_written_back_as_they_were(self):
        take_in(self.engine_folder, [u"Шаг ✓", "pose", u"\U0001F30A wave", "tab\tand\nline \"quoted\" \\"])
        cards = index_of(self.engine_folder)
        cards[0]["extra"] = {"nested": [1, 2.5, 1e16, 1e-05, 0.1, -0.0, None, False, u"é"]}
        write_index(self.engine_folder, cards)
        self.start()
        self.delete({"id": cards[3]["id"]})
        self.assertEqual(index_of(self.server_folder)[1]["pose"], POSE)

    def test_whole_numbers_past_64_bits(self):
        """A known difference (troubles log, "Integers past u64"): a whole number past 64 bits in
        the index, edited by hand. Python keeps it whole when it writes the index back; the
        server reads it as f64 (serde_json without arbitrary_precision) and writes
        1.8446744073709552e+19. 2**64-1 is kept alike."""
        ids = take_in(self.engine_folder, ["a", "b", "c"])
        cards = index_of(self.engine_folder)
        cards[0]["width"] = 2 ** 64 - 1
        write_index(self.engine_folder, cards)
        self.start()
        self.delete({"id": ids[2]})
        cards = index_of(self.server_folder)
        cards[0]["width"] = 2 ** 64
        write_index(self.server_folder, cards)
        status, _headers, _data = self.ask("POST", "/references/delete", {"id": ids[1]})
        self.assertEqual(status, 200)
        with io.open(os.path.join(self.server_folder, "references", "index.json"), encoding="utf-8") as handle:
            self.assertIn("1.8446744073709552e+19", handle.read())

    def test_the_engines_lock_is_waited_for(self):
        """The server deletes under the engine's lock file on index.json: a lock held a moment
        is waited for, then the card goes."""
        ids = take_in(self.engine_folder, ["a"])
        self.start()
        lock = os.path.join(self.server_folder, "references", "index.json.lock")
        with io.open(lock, "wb"):
            pass
        threading.Timer(0.4, os.remove, [lock]).start()
        started = time.time()
        status, _headers, data = self.ask("POST", "/references/delete", {"id": ids[0]})
        self.assertEqual((status, json.loads(data.decode("utf-8"))), (200, {"cards": []}))
        self.assertGreater(time.time() - started, 0.3)
        self.assertFalse(os.path.exists(lock))


class RouteTest(unittest.TestCase):
    def test_the_engine_no_longer_answers_them(self):
        works = web.Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-references-routes-"))
        try:
            paths = [(route[0], route[1]) for route in web.routes(works, {})]
            for gone in (("GET", "/reference/{id}/{size}"), ("POST", "/references/delete")):
                self.assertNotIn(gone, paths)
        finally:
            works.library.close()
            shutil.rmtree(works.folder, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
