"""The versions of a picture (nyxdiffusion/library.py): what each was made from."""
import json
import os
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from PIL import Image  # noqa: E402

from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.library import KEEP_SHEETS, Library  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def picture(colour=(120, 120, 120), size=(32, 40)):
    return Image.new("RGB", size, colour)


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return False


class VersionsTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-library-")
        self.library = Library(self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def chain(self):
        """finish -> anatomy -> adjust -> letter on one draft."""
        add = self.library.add
        draft = add(picture(), {"prompt": "a lighthouse", "seed": 3}, "sheet")["id"]
        finished = add(picture(), {"seed": 3, "finish": {"scale": 1.5}}, "sheet", parent=draft, kind="final", made_from=draft)["id"]
        anatomy = add(picture(), {"seed": 3, "fixed": "anatomy"}, "sheet", parent=draft, kind="final", made_from=finished)["id"]
        adjusted = add(picture(), {"seed": 3, "fixed": "adjust", "adjust": {"from": anatomy, "stack": {}, "look": "Warm dusk"}},
                       "sheet", parent=draft, kind="final", made_from=anatomy)["id"]
        lettered = add(picture(), {"seed": 3, "fixed": "letter"}, "sheet", parent=draft, kind="final", made_from=adjusted)["id"]
        return draft, finished, anatomy, adjusted, lettered

    def listed(self, picture_id):
        draft, versions = self.library.versions(picture_id)
        return draft, [(entry["id"], entry["made"], entry["tool"], entry["look"], entry["from"]) for entry in versions]

    def test_a_chain_lists_each_version_with_what_made_it_and_its_source(self):
        draft, finished, anatomy, adjusted, lettered = self.chain()
        expected = [(draft, "draft", "", "", ""), (finished, "finished", "", "", draft), (anatomy, "fixed", "anatomy", "", finished),
                    (adjusted, "adjusted", "", "Warm dusk", anatomy), (lettered, "lettered", "", "", adjusted)]
        self.assertEqual(self.listed(draft), (draft, expected))
        # Asked by any version, the answer is the same.
        self.assertEqual(self.listed(adjusted), (draft, expected))
        self.assertIsNone(self.library.versions("nope"))

    def test_another_tool_after_inpaint_is_named_as_itself(self):
        """[FIX-052] A version carries the marks of what it was made from: cropped, adjusted or lettered after Inpaint
        it was named Inpaint, and the tray lost the lettering."""
        add = self.library.add
        draft = add(picture(), {"seed": 3}, "sheet")["id"]
        self.library.mark(draft, {"picked": True})
        mark = {"repaint": {"seed": 5}}
        inpainted = add(picture(), dict(mark, seed=3), "sheet", parent=draft, kind="final", made_from=draft)["id"]
        cropped = add(picture(), dict(mark, seed=3, fixed="frame"), "sheet", parent=draft, kind="final", made_from=inpainted)["id"]
        lettered = add(picture(), dict(mark, seed=3, fixed="letter"), "sheet", parent=draft, kind="final", made_from=cropped)["id"]
        self.assertEqual([entry[1:3] for entry in self.listed(draft)[1]], [("draft", ""), ("fixed", "repaint"), ("fixed", "frame"), ("lettered", "")])
        tray = self.library.tray()[0]
        self.assertEqual((tray["last"], tray["relettering"], tray["clean"]), ("lettered", False, cropped))
        self.assertEqual(self.library.sheets()[0]["pictures"][0]["last"], "lettered")
        # Inpainted over the lettering, with a mark of its own: Inpaint again.
        add(picture(), {"repaint": {"seed": 6}, "seed": 3, "fixed": "letter"}, "sheet", parent=draft, kind="final", made_from=lettered)
        self.assertEqual([entry[1:3] for entry in self.listed(draft)[1]][-1], ("fixed", "repaint"))
        self.assertEqual(self.library.tray()[0]["last"], "fixed")

    def test_a_version_taken_away_drops_out_and_what_was_made_from_it_falls_back(self):
        draft, finished, anatomy, adjusted, lettered = self.chain()
        # Taken back on another host, say: its record is gone from the index.
        with self.library._lock:
            self.library._drop([adjusted])
            with self.library._lock:
                self.library._save()
        _draft, versions = self.listed(draft)
        self.assertEqual([entry[0] for entry in versions], [draft, finished, anatomy, lettered])
        self.assertEqual(versions[-1][4], anatomy)

    def test_an_old_record_without_from_gets_the_newest_version_before_it(self):
        add = self.library.add
        draft = add(picture(), {"prompt": "a lighthouse"}, "sheet")["id"]
        first = add(picture(), {"finish": {}}, "sheet", parent=draft, kind="final")["id"]
        second = add(picture(), {"fixed": "anatomy"}, "sheet", parent=draft, kind="final")["id"]
        graded = add(picture(), {"fixed": "adjust", "adjust": {"from": first, "stack": {}}}, "sheet", parent=draft, kind="final")["id"]
        # As a library made before this change: no "from" at all.
        with self.library._lock:
            for record in self.library._records.values():
                record.pop("from", None)
            with self.library._lock:
                self.library._save()
        _draft, versions = self.listed(draft)
        self.assertEqual([(entry[0], entry[4]) for entry in versions], [(draft, ""), (first, draft), (second, first), (graded, first)])

    def test_a_source_of_another_draft_is_written_empty(self):
        add = self.library.add
        one = add(picture(), {"prompt": "one"}, "sheet")["id"]
        two = add(picture(), {"prompt": "two"}, "sheet")["id"]
        other = add(picture(), {"finish": {}}, "sheet", parent=two, kind="final", made_from=two)["id"]
        made = add(picture(), {"fixed": "anatomy"}, "sheet", parent=one, kind="final", made_from=other)
        self.assertEqual(made["from"], "")
        self.assertEqual(add(picture(), {"fixed": "text"}, "sheet", parent=one, kind="final", made_from="nope")["from"], "")
        # Listed, it falls back to the newest before it: the draft.
        self.assertEqual(self.listed(one)[1][1][4], one)

    def test_a_variant_is_listed_only_once_chosen_and_keeps_its_source(self):
        add = self.library.add
        draft = add(picture(), {"prompt": "a lighthouse"}, "sheet")["id"]
        finished = add(picture(), {"finish": {}}, "sheet", parent=draft, kind="final", made_from=draft)["id"]
        chosen = add(picture(), {"repaint": {"prompt": "a red door"}}, "sheet", parent=draft, kind="variant", made_from=finished)["id"]
        add(picture(), {"repaint": {"prompt": "a blue door"}}, "sheet", parent=draft, kind="variant", made_from=finished)
        self.assertEqual([entry[0] for entry in self.listed(draft)[1]], [draft, finished])
        self.assertIsNone(self.library.versions(chosen))
        self.library.promote(chosen, draft)
        self.assertEqual(self.listed(draft)[1][-1], (chosen, "fixed", "repaint", "", finished))

    def test_a_tool_of_fix_on_another_is_named_by_its_own_mark(self):
        add = self.library.add
        draft = add(picture(), {"prompt": "a lighthouse"}, "sheet")["id"]
        repainted = add(picture(), {"repaint": {"prompt": "a door"}}, "sheet", parent=draft, kind="final", made_from=draft)["id"]
        # An extended picture carries the repaint mark of what it was made from.
        extended = add(picture(size=(48, 40)), {"repaint": {"prompt": "a door"}, "extend": {"sides": ["left"]}}, "sheet",
                       parent=draft, kind="final", made_from=repainted)
        self.assertEqual(self.listed(draft)[1][-1][1:3], ("fixed", "extend"))
        self.assertEqual((self.library.versions(draft)[1][-1]["width"], extended["width"]), (48, 48))


class VersionsRouteTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-versions-")
        self.works = Works(FakeHost(), self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_keep_and_adjust_record_their_source_and_the_route_lists_them(self):
        works = self.works
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 5, "width": 64, "height": 80}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        draft = works.answer_library()[1]["sheets"][0]["pictures"][0]["id"]
        works.answer_mark({"id": draft, "picked": True})
        status, body = works.answer_keep({"session": "s", "id": draft, "tool": "anatomy", "from": draft}, lambda session: picture(size=(64, 80)))
        self.assertEqual(status, 200)
        fixed = body["picture"]["id"]
        self.assertEqual(body["picture"]["from"], draft)
        stack = {"v": 1, "steps": [{"op": "white_balance", "temperature": 30}]}
        status, body = works.answer_adjust_keep({"id": draft, "source": fixed, "stack": stack, "look": "Warm dusk"})
        self.assertEqual(status, 200)
        graded = body["picture"]["id"]
        # A Keep from an older page, with no source said.
        status, body = works.answer_keep({"session": "s", "id": draft, "tool": "letter"}, lambda session: picture(size=(64, 80)))
        lettered = body["picture"]["id"]
        self.assertEqual(body["picture"]["from"], "")
        status, answer = works.answer_versions({"id": lettered})
        self.assertEqual(status, 200)
        self.assertEqual(answer["draft"], draft)
        self.assertEqual([(entry["id"], entry["made"], entry["tool"], entry["look"], entry["from"]) for entry in answer["versions"]],
                         [(draft, "draft", "", "", ""), (fixed, "fixed", "anatomy", "", draft), (graded, "adjusted", "", "Warm dusk", fixed),
                          (lettered, "lettered", "", "", graded)])
        self.assertEqual(works.answer_versions({"id": "nope"}), (404, {"error": "That picture is not in the library."}))
        self.assertEqual(works.answer_versions({}), (404, {"error": "That picture is not in the library."}))


class TrialsTest(unittest.TestCase):
    def test_plots_and_comparisons_push_no_batch_of_generate_out(self):
        """[PLOT-009] They are kept apart, as many of them: neither kind deletes drafts of the other, and the
        places of those deleted are told."""
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        library = Library(folder)
        self.addCleanup(library.close)

        def add(sheet, **params):
            return library.add(Image.new("RGB", (8, 8)), dict(params, prompt="p"), sheet)["id"]

        batches = [add("b%d" % number) for number in range(KEEP_SHEETS)]
        for number in range(KEEP_SHEETS + 3):
            for place in range(2):
                add("t%d" % number, **({"compare": {"at": place, "labels": ["A", "B"]}} if number % 2 else {"matrix": {"x": place, "y": 0, "xs": ["1", "2"], "ys": []}}))
            if number == 1:
                library.mark(next(sheet for sheet in library.sheets() if sheet.get("trial"))["pictures"][0]["id"], {"picked": True})
        self.assertTrue(all(library.get(one) for one in batches), "no draft of Generate is gone")
        told = dict((sheet["id"], sheet) for sheet in library.sheets())
        self.assertEqual(set(told), set("b%d" % one for one in range(KEEP_SHEETS)) | set("t%d" % one for one in range(3, KEEP_SHEETS + 3)))
        self.assertEqual([told[one].get("trial") for one in ("b0", "t3", "t4")], [None, True, True])
        self.assertFalse(any("gone" in sheet for sheet in told.values()))
        # One of the row picked before is still there, out of the list; the other one is gone.
        self.assertEqual([(record["params"]["compare"]["at"], bool(record.get("gone"))) for record in library._records.values() if record["sheet"] == "t1"], [(0, False), (1, True)])
        add("more")
        self.assertIsNone(library.get(batches[0]))
        self.assertIsNotNone(library.get(batches[1]))
        self.assertEqual(sum(1 for sheet in library.sheets() if sheet.get("trial")), KEEP_SHEETS)
        # A pinned one stands with its deleted place told.
        with open(os.path.join(folder, "storage.json"), "w") as file:
            json.dump({"batches": KEEP_SHEETS, "pinned": "t1"}, file)
        self.assertEqual([(sheet["gone"], sheet["deletable"]) for sheet in library.sheets() if sheet["id"] == "t1"], [([[1, 0, 0]], 0)])


if __name__ == "__main__":
    unittest.main()
