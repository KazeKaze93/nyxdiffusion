"""Adjust's routes (nyxdiffusion/web.py) with the fake host: preview, Keep, the grey picker, looks,
every picture in work and taking it back, the tray's relettering, and recipes carrying a look."""
import io
import os
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from nyxdiffusion import web  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

WARM = {"v": 1, "steps": [{"op": "white_balance", "temperature": 40}, {"op": "grain", "amount": 30}], "parts": []}
BRUSH = {"name": "Face", "mask": {"kind": "brush", "map": ""}, "adjust": {"brightness": 20}}
GRADIENT = {"name": "Sky", "mask": {"kind": "gradient", "from": [0.5, 0.0], "to": [0.5, 0.5]}, "adjust": {"brightness": -30}}


def warm_cube():
    """The bytes of a 9-point .cube: a warm grade (blue x 0.8), written here."""
    axis = np.linspace(0.0, 1.0, 9, dtype=np.float32)
    blue, green, red = np.meshgrid(axis, axis, axis, indexing="ij")
    table = np.stack([red, green, blue * 0.8], axis=-1)
    rows = "\n".join("%.6f %.6f %.6f" % tuple(row) for row in table.reshape(-1, 3))
    return ('TITLE "Warm"\nLUT_3D_SIZE 9\n' + rows + "\n").encode("ascii")


def read_bytes(path):
    with open(path, "rb") as handle:
        return handle.read()


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return False


class AdjustRoutesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-adjust-")
        self.works = Works(FakeHost(), self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def picked(self, seed=5):
        works = self.works
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": seed, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        return picture

    def tray(self, picture_id):
        return next(entry for entry in self.works.library.tray() if entry["id"] == picture_id)

    def pixels(self, version_id):
        with Image.open(self.works.library.path(version_id)) as image:
            return np.asarray(image.convert("RGB"), dtype=np.int16)

    def test_the_preview_is_a_jpeg_at_the_size_asked_and_refusals_are_sentences(self):
        picture = self.picked()
        status, data, kind = self.works.answer_adjust_preview({"source": picture["id"], "stack": WARM, "long": 400})
        self.assertEqual((status, kind), (200, "image/jpeg"))
        with Image.open(io.BytesIO(data)) as shown:
            self.assertEqual(shown.size, (256, 320))  # never enlarged
            from PIL import JpegImagePlugin
            self.assertEqual(JpegImagePlugin.get_sampling(shown), 0)  # colour at full resolution
        status, body = self.works.answer_adjust_preview({"source": picture["id"], "stack": {"v": 1, "steps": [{"op": "hald"}]}})
        self.assertEqual((status, body), (400, {"error": 'Adjust has no step called "hald".'}))
        broken = {"v": 1, "steps": [], "parts": [{"name": "P", "mask": {"kind": "brush", "map": "AAAA"}}]}
        self.assertEqual(self.works.answer_adjust_preview({"source": picture["id"], "stack": broken})[1]["error"],
                         "The painted mask could not be read: paint it again.")
        self.assertEqual(self.works.answer_adjust_preview({"source": "nope", "stack": WARM})[0], 404)
        # The copy is kept, a few of them at most.
        for long_side in range(400, 1600, 100):
            self.works.answer_adjust_preview({"source": picture["id"], "stack": WARM, "long": long_side})
        self.assertEqual(len(self.works._copies), web.COPIES)

    def test_keep_makes_a_new_version_and_adjusting_again_starts_from_what_it_was_made_from(self):
        picture = self.picked()
        self.assertEqual(self.works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": {"v": 1}})[1],
                         {"error": "Nothing has changed yet."})
        status, body = self.works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": WARM})
        self.assertEqual(status, 200, body)
        first = body["picture"]
        self.assertEqual((first["params"]["fixed"], first["params"]["adjust"]["from"]), ("adjust", picture["id"]))
        entry = self.tray(picture["id"])
        self.assertEqual((entry["final"], entry["clean"], entry["last"], entry["station"]), (first["id"], first["id"], "fixed", "letter"))
        # Opened again: from the version it was graded from, with that grade; the tray says so too.
        self.assertEqual(entry["adjusted"]["from"], picture["id"])
        source, stack = self.works.adjust_source(entry["clean"])
        self.assertEqual(source, picture["id"])
        self.assertEqual(stack["steps"][0]["temperature"], 40)
        # A second Keep of the same stack from there gives the same pixels: not graded twice.
        second = self.works.answer_adjust_keep({"id": picture["id"], "source": source, "stack": stack})[1]["picture"]
        np.testing.assert_array_equal(self.pixels(first["id"]), self.pixels(second["id"]))
        self.assertFalse(np.array_equal(self.pixels(picture["id"]), self.pixels(second["id"])))
        # A version not of this picture is refused.
        other = self.picked(seed=9)
        self.assertEqual(self.works.answer_adjust_keep({"id": picture["id"], "source": other["id"], "stack": WARM})[1],
                         {"error": "That version is not of this picture."})

    def test_a_kept_grade_goes_back_to_neutral(self):
        """[ADJUST-007] What the picture was before is kept as its newest version; twice there is nothing to take off."""
        picture = self.picked()
        self.works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": WARM})
        neutral = {"id": picture["id"], "source": picture["id"], "stack": {"v": 1}}
        status, body = self.works.answer_adjust_keep(neutral)
        self.assertEqual(status, 200, body)
        np.testing.assert_array_equal(self.pixels(picture["id"]), self.pixels(body["picture"]["id"]))
        entry = self.tray(picture["id"])
        self.assertEqual((entry["clean"], entry["adjusted"]["from"]), (body["picture"]["id"], picture["id"]))
        self.assertEqual(self.works.answer_adjust_keep(neutral), (400, {"error": "Nothing has changed yet."}))

    def test_a_version_another_tool_made_from_a_graded_one_is_not_taken_for_a_grade(self):
        picture = self.picked()
        self.works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": WARM})
        made = Image.new("RGB", (256, 320), (1, 2, 3))
        kept = self.works.answer_keep({"session": "s", "id": picture["id"], "tool": "anatomy"}, lambda session: made)[1]["picture"]
        self.assertNotIn("adjust", kept["params"])
        self.assertNotIn("adjusted", self.tray(picture["id"]))
        self.assertEqual(self.works.adjust_source(kept["id"]), (kept["id"], None))

    def test_a_lettered_picture_is_adjusted_without_its_lettering_and_waits_for_it(self):
        picture = self.picked()
        lettered = Image.new("RGB", (256, 320), (255, 255, 255))
        self.works.answer_keep({"session": "s", "id": picture["id"], "tool": "letter"}, lambda session: lettered)
        entry = self.tray(picture["id"])
        self.assertEqual((entry["last"], entry["clean"], entry["relettering"]), ("lettered", picture["id"], False))
        self.works.answer_adjust_keep({"id": picture["id"], "source": entry["clean"], "stack": WARM})
        entry = self.tray(picture["id"])
        self.assertEqual((entry["last"], entry["relettering"]), ("fixed", True))
        # Letter's Keep puts the lettering back.
        self.works.answer_keep({"session": "s", "id": picture["id"], "tool": "letter"}, lambda session: lettered)
        self.assertEqual(self.tray(picture["id"])["relettering"], False)

    def test_a_kept_comic_page_is_not_adjusted(self):
        page = Image.new("RGB", (200, 300), (240, 240, 240))
        body = self.works.answer_keep_page({"session": "p", "page": {"project": "comic", "number": 1}}, lambda session: page)[1]
        record = body["picture"]
        self.assertEqual(self.works.answer_adjust_keep({"id": record["id"], "source": record["id"], "stack": WARM})[1],
                         {"error": web.COMIC_PAGE})

    def test_auto_levels_and_the_grey_picker(self):
        picture = self.picked()
        status, body = self.works.answer_adjust_auto_levels({"source": picture["id"]})
        self.assertEqual(sorted(body["channels"]), ["b", "g", "r"])
        self.assertLess(body["channels"]["r"]["black"], body["channels"]["r"]["white"])
        status, body = self.works.answer_adjust_neutral({"source": picture["id"], "x": 0.5, "y": 0.5})
        if status == 200:
            self.assertTrue(-100 <= body["temperature"] <= 100 and -100 <= body["tint"] <= 100)
        else:
            self.assertEqual(body["error"], "Pick something grey, not black or white.")
        self.assertEqual(self.works.answer_adjust_neutral({"source": picture["id"], "x": 2, "y": 0})[0], 400)

    def test_looks_are_kept_by_name_without_their_brush_parts(self):
        stack = dict(WARM, parts=[BRUSH, GRADIENT])
        status, body = self.works.answer_look_save({"name": "Warm dusk", "stack": stack})
        self.assertEqual(status, 200, body)
        look = body["looks"][0]
        self.assertEqual((look["name"], [part["name"] for part in look["stack"]["parts"]]), ("Warm dusk", ["Sky"]))
        # The same name, case aside, replaces it.
        self.works.answer_look_save({"name": "warm DUSK", "stack": WARM})
        self.assertEqual([entry["name"] for entry in self.works.answer_looks()[1]["looks"]], ["warm DUSK"])
        self.works.answer_look_save({"name": "Cold", "stack": WARM})
        self.assertEqual(self.works.answer_look_rename({"name": "Cold", "to": "Warm dusk"})[1]["error"],
                         "There is a preset called “Warm dusk” already.")
        self.assertEqual(self.works.answer_look_rename({"name": "Cold", "to": "Blue hour"})[0], 200)
        status, body = self.works.answer_look_delete({"name": "Blue hour"})
        self.assertEqual([entry["name"] for entry in body["looks"]], ["warm DUSK"])
        body = self.works.answer_look_restore({"look": body["deleted"]})[1]
        self.assertEqual([entry["name"] for entry in body["looks"]], ["Blue hour", "warm DUSK"])
        self.assertEqual(self.works.answer_look_save({"name": "", "stack": WARM})[1]["error"], "A preset's name is 1 to 40 characters.")
        self.assertEqual(self.works.answer_look_save({"name": "x", "stack": {"v": 3}})[1]["error"],
                         "This preset was made by a newer NyxDiffusion.")
        # A hundred at most.
        for number in range(98):
            self.works.looks.save("Look %d" % number, WARM)
        self.assertEqual(self.works.answer_look_save({"name": "One more", "stack": WARM})[1]["error"],
                         "There are 100 presets: delete one first.")

    def test_a_look_on_every_picture_in_work_and_taken_back(self):
        first, second = self.picked(seed=5), self.picked(seed=6)
        # The second was graded before: it is graded again from what it was before.
        self.works.answer_adjust_keep({"id": second["id"], "source": second["id"], "stack": {"v": 1, "steps": [{"op": "clarity", "amount": 90}]}})
        page = Image.new("RGB", (200, 300), (240, 240, 240))
        self.works.answer_keep_page({"session": "p", "page": {"project": "comic", "number": 1}}, lambda session: page)
        status, body = self.works.answer_adjust_every({"look": {"name": "Warm dusk", "stack": WARM}})
        self.assertEqual(status, 200, body)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        job = next(entry for entry in self.works.answer_jobs()[1]["jobs"] if entry["id"] == body["job"]["id"])
        self.assertEqual((job["kind"], job["state"], job["label"], len(job["pictures"])),
                         ("adjust", "done", "Putting the preset Warm dusk on 2 pictures", 2))
        graded = self.works.library.get(self.tray(second["id"])["final"])
        self.assertEqual(graded["params"]["adjust"]["from"], second["id"])
        # The first is changed again since: it is left; the second is taken back.
        made = Image.new("RGB", (256, 320), (1, 2, 3))
        self.works.answer_keep({"session": "s", "id": first["id"], "tool": "anatomy"}, lambda session: made)
        status, body = self.works.answer_adjust_take_back({"job": job["id"]})
        self.assertEqual((status, body["taken"], body["left"]), (200, 1, 1))
        self.assertEqual(self.works.library.get(self.tray(second["id"])["final"])["params"]["adjust"]["stack"]["steps"][0]["op"], "clarity")
        self.assertEqual(self.works.answer_adjust_take_back({"job": "nope"})[0], 404)

    def test_a_recipe_carries_the_look_into_looks(self):
        picture = self.picked()
        self.works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": dict(WARM, parts=[BRUSH, GRADIENT])})
        status, body = self.works.answer_recipe_from({"id": picture["id"], "name": "Dusk cat"})
        self.assertEqual(status, 200, body)
        recipe = body["recipe"]
        self.assertEqual([part["name"] for part in recipe["look"]["parts"]], ["Sky"])
        # Used on a fresh session: the look is in Looks under the recipe's name, once.
        fresh = Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-adjust-fresh-", dir=self.folder))
        fresh.recipes.save(dict(recipe, id=None))
        recipe_id = fresh.recipes.list()[0]["id"]
        notes = fresh.answer_recipe_use({"id": recipe_id})[1]["notes"]
        self.assertIn("Its preset is in Adjust’s presets: Dusk cat.", notes)
        fresh.answer_recipe_use({"id": recipe_id})
        self.assertEqual([look["name"] for look in fresh.answer_looks()[1]["looks"]], ["Dusk cat"])
        # A look of that name that differs: the recipe's goes in as "Dusk cat 2".
        fresh.answer_look_save({"name": "Dusk cat", "stack": {"v": 1, "steps": [{"op": "clarity", "amount": 5}]}})
        self.assertIn("Its preset is in Adjust’s presets: Dusk cat 2.", fresh.answer_recipe_use({"id": recipe_id})[1]["notes"])

    def test_a_lut_is_taken_in_used_kept_and_deleted_with_undo(self):
        works = self.works
        status, body = works.answer_lut_add(warm_cube(), "warm.cube")
        self.assertEqual(status, 200, body)
        entry = body["lut"]
        self.assertEqual((entry["name"], entry["kind"], entry["size"], body["already"]), ("Warm", "3d", 9, False))
        self.assertEqual([lut["id"] for lut in works.answer_luts()[1]["luts"]], [entry["id"]])
        again = works.answer_lut_add(warm_cube(), "copy.cube")[1]
        self.assertEqual((again["lut"]["id"], again["already"], len(again["luts"])), (entry["id"], True, 1))
        self.assertEqual(works.answer_lut_add(b"TITLE \"x\"\n", "x.cube"),
                         (400, {"error": "That file is not a .cube LUT: it has no LUT_3D_SIZE or LUT_1D_SIZE line."}))
        # Used: the preview and Keep put it on.
        picture = self.picked()
        stack = {"v": 1, "steps": [{"op": "lut", "lut": entry["id"], "name": "Warm"}], "parts": []}
        self.assertEqual(works.answer_adjust_preview({"source": picture["id"], "stack": stack, "long": 400})[0], 200)
        status, body = works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": stack})
        self.assertEqual(status, 200, body)
        kept = self.pixels(body["picture"]["id"]).astype(np.float32)
        source = self.pixels(picture["id"]).astype(np.float32)
        self.assertLess(float(kept[..., 2].mean()), float(source[..., 2].mean()) - 5)  # blue x 0.8
        # A look uses it: it is not deleted; without the look it is, and Undo brings it back.
        works.answer_look_save({"name": "Dusk", "stack": stack})
        self.assertEqual(works.answer_lut_delete({"id": entry["id"]}),
                         (400, {"error": "The preset “Dusk” uses this LUT: change or delete the preset first."}))
        works.answer_look_delete({"name": "Dusk"})
        status, body = works.answer_lut_delete({"id": entry["id"]})
        self.assertEqual((status, body["deleted"]["id"], body["luts"]), (200, entry["id"], []))
        self.assertEqual(works.answer_lut_delete({"id": entry["id"]}), (404, {"error": "There is no such LUT."}))
        # Missing: Keep, every picture in work and the preview say which.
        sentence = "The LUT “Warm” is not here: import its .cube file again, or turn it off."
        self.assertEqual(works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": stack}), (400, {"error": sentence}))
        self.assertEqual(works.answer_adjust_every({"look": {"name": "Dusk", "stack": stack}}), (400, {"error": sentence}))
        self.assertEqual(works.answer_adjust_preview({"source": picture["id"], "stack": stack}), (400, {"error": sentence}))
        status, body = works.answer_lut_restore({"id": entry["id"]})
        self.assertEqual((status, [lut["id"] for lut in body["luts"]]), (200, [entry["id"]]))
        self.assertEqual(works.answer_lut_restore({"id": entry["id"]}), (404, {"error": "There is no such LUT."}))
        self.assertEqual(works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": stack})[0], 200)

    def test_a_recipe_whose_look_has_a_lut_not_here_says_so(self):
        picture = self.picked()
        entry = self.works.answer_lut_add(warm_cube(), "warm.cube")[1]["lut"]
        stack = {"v": 1, "steps": [{"op": "lut", "lut": entry["id"], "name": "Warm"}], "parts": []}
        self.works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": stack})
        recipe = self.works.answer_recipe_from({"id": picture["id"], "name": "Warm cat"})[1]["recipe"]
        fresh = Works(FakeHost(), tempfile.mkdtemp(prefix="nyxdiffusion-adjust-fresh-", dir=self.folder))
        fresh.recipes.save(dict(recipe, id=None))
        recipe_id = fresh.recipes.list()[0]["id"]
        note = "Its preset uses the missing LUT “Warm”. Import its .cube file under Colour."
        self.assertIn(note, fresh.answer_recipe_use({"id": recipe_id})[1]["notes"])
        # The same file taken in there has the same id: the note is gone.
        fresh.answer_lut_add(warm_cube(), "elsewhere.cube")
        self.assertNotIn(note, fresh.answer_recipe_use({"id": recipe_id})[1]["notes"])

    def test_cleaning_runs_on_the_full_picture_once_and_the_preview_matches_the_keep(self):
        works = self.works
        works.answer_sheet({"request": {"prompt": "a cat", "count": 1, "seed": 7, "width": 768, "height": 960}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        # Noise of its own pixels, so the cleaning has work to do.
        path = works.library.path(picture["id"])
        with Image.open(path) as found:
            plane = np.asarray(found.convert("RGB"), dtype=np.float32)
        noise = np.random.RandomState(3).normal(0.0, 8.0, plane.shape)
        Image.fromarray(np.clip(plane + noise, 0, 255).round().astype(np.uint8)).save(path, "PNG")
        clean = {"v": 1, "steps": [{"op": "denoise", "luminance": 60, "colour": 60}, {"op": "jpeg", "amount": 50}], "parts": []}
        calls = []
        real = web.adjust.cleaned

        def counted(image, stack):
            calls.append(image.size)
            return real(image, stack)
        web.adjust.cleaned = counted
        try:
            status, data, _ = works.answer_adjust_preview({"source": picture["id"], "stack": clean, "long": 400})
            self.assertEqual(status, 200)
            self.assertEqual(calls, [(768, 960)])  # on the full picture, not the copy
            # A later slider moved: the cleaned copy is reused.
            later = dict(clean, steps=clean["steps"] + [{"op": "white_balance", "temperature": 20}])
            works.answer_adjust_preview({"source": picture["id"], "stack": later, "long": 400})
            self.assertEqual(len(calls), 1)
            # A cleaning slider moved: cleaned again.
            stronger = dict(clean, steps=[{"op": "denoise", "luminance": 80, "colour": 60}, {"op": "jpeg", "amount": 50}])
            works.answer_adjust_preview({"source": picture["id"], "stack": stronger, "long": 400})
            self.assertEqual(len(calls), 2)
            # No cleaning step: the picture is never cleaned.
            works.answer_adjust_preview({"source": picture["id"], "stack": WARM, "long": 400})
            self.assertEqual(len(calls), 2)
        finally:
            web.adjust.cleaned = real
        status, body = works.answer_adjust_keep({"id": picture["id"], "source": picture["id"], "stack": clean})
        self.assertEqual(status, 200, body)
        with Image.open(works.library.path(body["picture"]["id"])) as kept:
            kept = kept.convert("RGB")
            kept.thumbnail((400, 400), Image.LANCZOS)
            kept = np.asarray(kept, dtype=np.float32)
        with Image.open(io.BytesIO(data)) as shown:
            shown = np.asarray(shown.convert("RGB"), dtype=np.float32)
        self.assertEqual(kept.shape, shown.shape)
        self.assertLess(float(np.abs(kept - shown).mean()), 2.0)
        noisy = Image.fromarray(np.clip(plane + noise, 0, 255).round().astype(np.uint8))
        noisy.thumbnail((400, 400), Image.LANCZOS)
        self.assertGreater(float(np.abs(np.asarray(noisy, dtype=np.float32) - kept).mean()), float(np.abs(kept - shown).mean()))

    def outside(self):
        """A folder of the host's machine: three pictures (one says how it was made), a text
        file and a file that only looks like a picture."""
        from PIL import PngImagePlugin
        folder = os.path.join(self.folder, "outside")
        os.makedirs(folder)
        for name, colour in (("b.png", (90, 120, 160)), ("a.png", (160, 120, 90)), ("c.png", (120, 160, 90))):
            info = PngImagePlugin.PngInfo()
            if name == "a.png":
                info.add_text("parameters", "a lighthouse\nSteps: 20, Sampler: Euler a, CFG scale: 5, Seed: 77, Size: 64x80")
            Image.new("RGB", (64, 80), colour).save(os.path.join(folder, name), pnginfo=info)
        with open(os.path.join(folder, "notes.txt"), "w") as handle:
            handle.write("not a picture")
        with open(os.path.join(folder, "broken.png"), "wb") as handle:
            handle.write(b"not a png")
        return folder

    def sheets(self):
        return len(self.works.answer_library()[1]["sheets"])

    def test_a_look_on_a_folder_from_another_machine_or_refused_reads_nothing(self):
        folder = self.outside()
        look = {"name": "Warm dusk", "stack": WARM}
        status, body = self.works.answer_adjust_folder({web.CLIENT: "192.168.1.5", "folder": folder, "look": look})
        self.assertEqual((status, body), (403, {"error": "A preset can be applied to a folder only on the computer running the engine."}))
        local = {web.CLIENT: "127.0.0.1", "folder": folder}
        self.assertEqual(self.works.answer_adjust_folder(dict(local, look={"name": "Plain", "stack": {"v": 1, "steps": []}})),
                         (400, {"error": "Nothing has changed yet."}))
        self.assertEqual(self.works.answer_adjust_folder(local), (400, {"error": "Choose a preset first."}))
        lut = {"name": "Dusk", "stack": {"v": 1, "steps": [{"op": "lut", "lut": "0123456789abcdef", "name": "Gone", "strength": 100}]}}
        self.assertEqual(self.works.answer_adjust_folder(dict(local, look=lut)),
                         (400, {"error": "The LUT “Gone” is not here: import its .cube file again, or turn it off."}))
        self.assertEqual(self.works.answer_adjust_folder({web.CLIENT: "127.0.0.1", "folder": folder + "-nope", "look": look}),
                         (400, {"error": "There is no such folder."}))
        empty = os.path.join(self.folder, "empty")
        os.makedirs(empty)
        self.assertEqual(self.works.answer_adjust_folder({web.CLIENT: "127.0.0.1", "folder": empty, "look": look}),
                         (400, {"error": "That folder has no pictures."}))
        self.assertEqual(self.sheets(), 0)

    def test_a_look_on_a_folder_makes_a_sheet_with_graded_versions_and_is_taken_back(self):
        folder = self.outside()
        before = dict((name, (read_bytes(os.path.join(folder, name)), os.path.getmtime(os.path.join(folder, name))))
                      for name in os.listdir(folder))
        stack = dict(WARM, parts=[BRUSH, GRADIENT])
        status, body = self.works.answer_adjust_folder({web.CLIENT: "127.0.0.1", "folder": folder, "look": {"name": "Warm dusk", "stack": stack}})
        self.assertEqual((status, body["pictures"], body["skipped"]), (200, 3, ["broken.png"]), body)
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))
        job = next(entry for entry in self.works.answer_jobs()[1]["jobs"] if entry["id"] == body["job"]["id"])
        self.assertEqual((job["kind"], job["state"], job["label"], len(job["pictures"])),
                         ("adjust", "done", "Putting the preset Warm dusk on 3 pictures of a folder", 3))
        sheet = self.works.answer_library()[1]["sheets"][0]
        self.assertEqual(sheet["id"], body["sheet"])
        self.assertEqual([picture["params"]["imported"] for picture in sheet["pictures"]], ["a.png", "b.png", "c.png"])
        drafts = [picture["id"] for picture in sheet["pictures"]]
        for version_id in job["pictures"]:
            version = self.works.library.get(version_id)
            self.assertEqual(version["params"]["fixed"], "adjust")
            self.assertIn(version["params"]["adjust"]["from"], drafts)
            self.assertEqual(version["parent"], version["params"]["adjust"]["from"])
            # The brush part was of one picture: it is left out; the gradient stays.
            self.assertEqual([part["mask"]["kind"] for part in version["params"]["adjust"]["stack"]["parts"]], ["gradient"])
        self.assertEqual(self.works.library.tray(), [])
        # The originals are only read.
        for name, (data, mtime) in before.items():
            self.assertEqual(read_bytes(os.path.join(folder, name)), data, name)
            self.assertEqual(os.path.getmtime(os.path.join(folder, name)), mtime, name)
        # Picked afterwards, a picture comes into work graded.
        self.works.answer_mark({"id": drafts[0], "picked": True})
        entry = self.tray(drafts[0])
        self.assertEqual(self.works.library.get(entry["clean"])["params"]["adjust"]["from"], drafts[0])
        self.assertEqual(entry["adjusted"]["from"], drafts[0])
        # Undo takes the versions back; the sheet stays.
        status, back = self.works.answer_adjust_take_back({"job": job["id"]})
        self.assertEqual((status, back["taken"], back["left"]), (200, 3, 0))
        self.assertEqual([picture["id"] for picture in self.works.answer_library()[1]["sheets"][0]["pictures"]], drafts)
        self.assertEqual(self.tray(drafts[0])["final"], "")

    def test_finishing_a_folder_is_as_it_was(self):
        folder = self.outside()
        status, body = self.works.answer_finish_folder({web.CLIENT: "192.168.1.5", "folder": folder})
        self.assertEqual((status, body), (403, {"error": "A folder can be put through Hires fix only on the computer running the engine."}))
        status, body = self.works.answer_finish_folder({web.CLIENT: "127.0.0.1", "folder": folder, "how": {"enlarge_only": True}})
        self.assertEqual((status, body["pictures"], body["skipped"]), (200, 3, ["broken.png"]), body)
        self.assertEqual(self.works.answer_library()[1]["sheets"][0]["id"], body["sheet"])
        self.works.answer_cancel({"job": body["job"]["id"]})
        self.assertTrue(wait_for(lambda: not self.works.queue.busy()))

    def test_the_routes_are_there(self):
        found = dict(((method, path), kind) for method, path, kind, _ in web.routes(self.works, {}))
        # The pictures of Adjust and its job of a look on many are the app's server's (app/server/src/grade.rs).
        for path in ("/adjust/preview", "/adjust/keep", "/adjust/auto-levels", "/adjust/neutral", "/adjust/colours",
                     "/adjust/colours/file", "/adjust/luts/add", "/adjust/every", "/adjust/take-back", "/adjust/folder"):
            self.assertNotIn(("POST", path), found)
        # Listing, deleting and putting back LUTs are the server's (app/server/src/luts.rs).
        for method, path in (("GET", "/adjust/luts"), ("POST", "/adjust/luts/delete"), ("POST", "/adjust/luts/restore")):
            self.assertNotIn((method, path), found)
        # A folder is still finished by the engine (a model runs).
        self.assertEqual(found[("POST", "/finish/folder")], "json")
        # The looks are the app's server's (tests/test_looks_rust.py).
        self.assertNotIn(("GET", "/adjust/looks"), found)


if __name__ == "__main__":
    unittest.main()
