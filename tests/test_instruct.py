"""Editing with words (Fix's Change tool): /fix/instruct in nyxdiffusion/web.py with the fake host,
and ComfyHost.edit() with ComfyUI's parts stubbed: the picture read as the edit model's reference."""
import io
import os
import shutil
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from nyxdiffusion import comfy  # noqa: E402
from nyxdiffusion.host import FakeHost, Host  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402


def wait_for(condition, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.02)
    return False


class Asked(FakeHost):
    """The fake host, telling what it was asked to edit; its answer at another size when `odd`."""

    def __init__(self, models=None, odd=False, relights=(), backgrounds=()):
        FakeHost.__init__(self)
        self.backgrounds = list(backgrounds)
        self.figures = []
        self.asked = []
        self.lit = []
        self.editors = ["fake-edit.safetensors", "other-edit.safetensors"] if models is None else models
        self.relights = list(relights)
        self.odd = odd

    def edit_models(self):
        return list(self.editors)

    def relight_models(self):
        return list(self.relights)

    def relight_backgrounds(self):
        return list(self.backgrounds)

    def background_models(self):
        return ["birefnet.safetensors"] if self.backgrounds else []

    def figure_mask(self, image, model):
        self.figures.append((image.getpixel((0, 0)), model))
        return Image.new("L", image.size, 200)

    def relight(self, image, original, words, how, background=None):
        seen = dict(how)
        if seen.get("figure") is not None:
            seen["figure"] = seen["figure"].getpixel((0, 0))
        self.lit.append((image.getpixel((0, 0)), original.getpixel((0, 0)), words, seen))
        self.background = None if background is None else (background.size, background.getpixel((0, 0)))
        return FakeHost.relight(self, image, original, words, how, background)

    def edit(self, image, words, how, references=None):
        self.asked.append((image.size, image.getpixel((0, 0)), words, dict(how)))
        self.others = [(one.size, one.getpixel((0, 0))) for one in references or []]
        out, info = FakeHost.edit(self, image, words, how, references)
        return (out.resize((50, 70)) if self.odd else out), info


class InstructRouteTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="nyxdiffusion-instruct-")

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def works(self, host):
        works = Works(host, self.folder)
        works.answer_sheet({"request": {"prompt": "a cat", "negative": "blurry", "count": 1, "seed": 5, "width": 256, "height": 320}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        picture = works.answer_library()[1]["sheets"][0]["pictures"][0]
        works.answer_mark({"id": picture["id"], "picked": True})
        return works, picture

    def done(self, works, answer):
        self.assertEqual(answer[0], 200, answer[1])
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual(job["state"], "done", job["error"])
        return job

    def test_variants_made_by_the_edit_model_and_one_kept(self):
        host = Asked()
        works, picture = self.works(host)
        status, body = works.answer_instruct({"id": picture["id"], "words": "  make it night  ", "model": "other-edit.safetensors", "count": 2, "seed": 40})
        self.assertEqual((status, body["job"]["kind"], body["job"]["total"]), (200, "instruct", 2))
        job = self.done(works, (status, body))
        self.assertEqual(len(job["pictures"]), 2)
        # The words trimmed; one seed after another; the picture itself, at its own size.
        self.assertEqual([(size, words, how) for size, _, words, how in host.asked],
                         [((256, 320), "make it night", {"words": "make it night", "model": "other-edit.safetensors", "seed": 40}),
                          ((256, 320), "make it night", {"words": "make it night", "model": "other-edit.safetensors", "seed": 41})])
        variants = [works.library.get(found) for found in job["pictures"]]
        self.assertEqual([v["kind"] for v in variants], ["variant", "variant"])
        self.assertEqual([v["parent"] for v in variants], [picture["id"], picture["id"]])
        self.assertEqual(variants[1]["params"]["instruct"], {"words": "make it night", "model": "other-edit.safetensors", "seed": 41})
        # What the picture was made with goes on beside the mark.
        self.assertEqual((variants[0]["params"]["prompt"], variants[0]["params"]["negative"]), ("a cat", "blurry"))
        status, chosen = works.answer_promote({"id": picture["id"], "variant": variants[0]["id"]})
        self.assertEqual(status, 200)
        entry = chosen["tray"][0]
        self.assertEqual((entry["final"], entry["last"], entry["reached"]), (variants[0]["id"], "fixed", "fixed"))

    SIZE = (256, 320)

    def cut(self, draw):
        """A picture taken in with a figure on clear ground, picked; the edit model gives back `draw` of what it was given."""
        host = Asked(relights=["iclight_sd15_fc.safetensors", "iclight_sd15_fbc.safetensors"], backgrounds=["iclight_sd15_fbc.safetensors"])
        host.edit = lambda image, words, how, references=None: (draw(image.copy()), "")
        host.relight = lambda image, original, words, how, background=None: (draw(image.copy()), "")
        works = Works(host, self.folder)
        image = Image.new("RGBA", self.SIZE, (0, 0, 0, 0))
        image.paste((200, 90, 40, 255), (80, 120, 180, 320))
        data = io.BytesIO()
        image.save(data, "PNG")
        picture = works.answer_import(data.getvalue())[1]["picture"]
        works.answer_mark({"id": picture["id"], "picked": True})
        return works, picture["id"], image.getchannel("A")

    def noisy(self, image, shift=(9, 7, 11), spread=8):
        """As a model gives plain ground back: moved a little, and with noise."""
        levels = np.asarray(image).astype(float) + np.random.default_rng(3).normal(shift, spread, self.SIZE[::-1] + (3,))
        return Image.fromarray(levels.clip(0, 255).astype(np.uint8))

    def changed(self, draw, **more):
        works, id, alpha = self.cut(draw)
        job = self.done(works, works.answer_instruct(dict({"id": id, "words": "x", "count": 1, "seed": 3}, **more)))
        with Image.open(works.library.path(job["pictures"][0])) as made:
            return job["notes"].get("opaque"), made.copy(), alpha

    def test_change_keeps_the_outline_of_what_is_cut_out(self):
        """[COLOUR-002] Change gave an opaque picture of one cut out. Nothing drawn outside: the outline stays."""
        def coat(image):
            image.paste((30, 60, 190), (80, 180, 180, 320))
            return image

        def wider(image):  # a pass moves the edge by a pixel or two
            image.paste((200, 90, 40), (78, 118, 182, 320))
            return image
        for name, draw, more in (("a colour inside", coat, {}), ("noise on the ground", self.noisy, {}), ("both", lambda image: self.noisy(coat(image)), {}),
                                 ("the edge moved", wider, {}), ("new light", coat, {"model": "iclight_sd15_fc.safetensors"})):
            with self.subTest(name):
                opaque, made, alpha = self.changed(draw, **more)
                self.assertEqual((opaque, made.mode), (None, "RGBA"))
                self.assertEqual(made.getchannel("A").tobytes(), alpha.tobytes())

    def test_what_change_draws_outside_is_seen(self):
        """[COLOUR-011] In the old outline a hat or a background asked for in words was drawn and not seen: the
        picture comes back whole, and the job says so."""
        def hat(image):
            image.paste((90, 60, 30), (90, 80, 170, 120))
            return image

        def beach(image):
            ground = Image.new("RGB", image.size, (120, 170, 210))
            ground.paste(image.crop((80, 120, 180, 320)), (80, 120))
            return ground
        for name, draw, spot, more in (("a hat", hat, (130, 90), {}), ("a hat, and noise", lambda image: self.noisy(hat(image), spread=3), None, {}),
                                       ("a background", beach, (10, 10), {}), ("light with a ground of its own", beach, (10, 10), {"model": "iclight_sd15_fc.safetensors"})):
            with self.subTest(name):
                opaque, made, _ = self.changed(draw, **more)
                self.assertEqual((opaque, made.mode), (1, "RGB"))
                if spot:
                    self.assertGreater(sum(made.getpixel(spot)), 150)

    def test_light_by_a_background_is_opaque_and_needs_no_word(self):
        """[COLOUR-002] The background is the one the user put behind."""
        works, id, _ = self.cut(lambda image: image)
        room = works.library.add(Image.new("RGB", (64, 80), (10, 80, 160)), {"prompt": "a room"}, works.library.get(id)["sheet"], "")["id"]
        job = self.done(works, works.answer_instruct({"id": id, "words": "sun", "model": "iclight_sd15_fbc.safetensors", "count": 1, "seed": 3, "references": [room]}))
        self.assertNotIn("opaque", job["notes"])
        with Image.open(works.library.path(job["pictures"][0])) as made:
            self.assertEqual(made.mode, "RGB")

    def test_text_fix_and_anatomy_keep_what_is_cut_out(self):
        """[COLOUR-002] Both work on colours alone, and their result was kept with no alpha at all.
        [COLOUR-011] A longer finger or a bubble beside the old outline is seen, the ground around it is not."""
        works, id, alpha = self.cut(lambda image: image)
        given = works.library.open(id)

        def kept(image, tool="anatomy"):
            status, body = works.answer_keep({"id": id, "session": "s", "tool": tool, "from": id}, lambda _: image)
            self.assertEqual(status, 200)
            with Image.open(works.library.path(body["picture"]["id"])) as made:
                self.assertEqual(made.mode, "RGBA")
                return made.copy()
        inside = given.copy()
        inside.paste((30, 60, 190), (100, 200, 120, 220))
        for tool in ("textfix", "anatomy"):
            self.assertEqual(kept(inside, tool).getchannel("A").tobytes(), alpha.tobytes())
        # A finger over the edge, its edge soft, in a spot whose ground the pass moved a little.
        finger = given.copy()
        finger.paste(tuple(int(level) for level in (6, 5, 7)), (180, 180, 240, 240))
        finger.paste((60, 30, 15), (180, 199, 221, 211))
        finger.paste((200, 90, 40), (180, 200, 220, 210))
        finger.info["parameters"] = "a hand"
        made = kept(finger)
        self.assertEqual(made.info["parameters"], "a hand")
        right = alpha.copy()
        right.paste(255, (180, 199, 221, 211))
        self.assertEqual(made.getchannel("A").tobytes(), right.tobytes())
        self.assertEqual(made.getpixel((210, 205))[:3], (200, 90, 40))
        # A tool that answers with an alpha of its own (Letter: words outside the shape) has the last word.
        own = kept(Image.new("RGBA", self.SIZE, (9, 80, 20, 200)), "lettered")
        self.assertEqual(own.getchannel("A").getextrema(), (200, 200))
        # An opaque picture stays plain.
        whole, picture = self.works(Asked())
        status, body = whole.answer_keep({"id": picture["id"], "session": "s", "tool": "anatomy", "from": picture["id"]}, lambda _: Image.new("RGB", (256, 320)))
        with Image.open(whole.library.path(body["picture"]["id"])) as made:
            self.assertEqual(made.mode, "RGB")

    def test_the_newest_version_is_edited_and_the_answer_fitted_to_it(self):
        host = Asked(odd=True)
        works, picture = self.works(host)
        works.answer_finish({"ids": [picture["id"]], "how": {"scale": 1.5, "denoise": 0.4, "upscaler": "Lanczos"}})
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = self.done(works, works.answer_instruct({"id": picture["id"], "words": "a red coat", "count": 1, "seed": 3}))
        self.assertEqual(host.asked[0][0], (384, 480))                    # the finished version
        self.assertEqual(host.asked[0][3]["model"], "fake-edit.safetensors")  # the first model, none asked for
        self.assertEqual(works.library.open(job["pictures"][0]).size, (384, 480))
        # A variant of the picture as the tray holds it (its draft), made from the finished version.
        self.assertEqual(works.library.get(job["pictures"][0])["parent"], picture["id"])

    def test_counts_and_seeds_kept_in_bounds(self):
        host = Asked()
        works, picture = self.works(host)
        for given, total in [(0, 1), (99, 64), (3.6, 4), (True, 1), ("2", 1), (float("nan"), 1), (None, 1)]:
            status, body = works.answer_instruct({"id": picture["id"], "words": "x", "count": given, "seed": 1})
            self.assertEqual((status, body["job"]["total"]), (200, total), given)
            self.assertTrue(wait_for(lambda: not works.queue.busy()))
        host.asked[:] = []
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": -1}))
        self.assertTrue(0 <= host.asked[0][3]["seed"] < 2 ** 31)
        host.asked[:] = []
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": 2 ** 70}))
        self.assertEqual(host.asked[0][3]["seed"], 2 ** 64 - 1)

    def test_a_new_try_throws_the_unkept_variants_away(self):
        works, picture = self.works(Asked())
        first = self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 2, "seed": 1}))["pictures"]
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "y", "count": 1, "seed": 1}))
        self.assertEqual([works.library.get(one) for one in first], [None, None])

    def test_refused(self):
        works, picture = self.works(Asked())
        for body, answer in [
            ({"id": "nope", "words": "x"}, (404, {"error": "That picture is not in the library."})),
            ({"words": "x"}, (404, {"error": "That picture is not in the library."})),
            ({"id": picture["id"], "words": "  "}, (400, {"error": "Write what to change."})),
            ({"id": picture["id"]}, (400, {"error": "Write what to change."})),
            ({"id": picture["id"], "words": 5}, (400, {"error": "Write what to change."})),
            ({"id": picture["id"], "words": "x", "model": "gone.safetensors"}, (400, {"error": "That edit model is not on disk: pick another."})),
        ]:
            self.assertEqual(works.answer_instruct(body), answer, body)
        self.assertEqual(works.answer_instruct(None)[0], 404)
        # A model given as something other than a name: the first one.
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "model": 7, "count": 1}))
        bare, picture = self.works(Asked(models=[]))
        self.assertEqual(bare.answer_instruct({"id": picture["id"], "words": "x"}),
                         (400, {"error": "No edit model is on disk: put FLUX.2 Klein, FLUX.3 Klein, Ideogram 4.6, Qwen-Image-Edit or FLUX.1 Kontext into the folder of diffusion models."}))
        self.assertEqual(bare.answer_jobs()[1]["jobs"][-1]["kind"], "sheet")  # nothing was asked for

    def test_the_person_in_the_clothes_of_one_picture_and_the_pose_of_another(self):
        # [CHANGE-003] A pass for each, the pose first; the picture of the pose itself is never shown to the model.
        host = Asked(relights=["iclight_sd15_fc.safetensors"])
        host.poses = [{"people": [{"pose_keypoints_2d": [value for number in range(18) for value in
                                                     (0.3 + 0.02 * number, 0.12 if number in (0, 14, 15, 16, 17) else 0.2 + 0.03 * number, 1.0)]}],
                       "canvas_width": 256, "canvas_height": 320}]
        works, picture = self.works(host)
        record = works.library.get(picture["id"])
        coat = works.library.add(Image.new("RGB", (256, 320), (10, 10, 200)), {"prompt": "a coat"}, record["sheet"], "")["id"]
        runner = works.library.add(Image.new("RGB", (300, 200), (10, 200, 10)), {"prompt": "a runner"}, record["sheet"], "")["id"]
        shown = []
        edit = host.edit

        def seen(image, words, how, references=None):
            shown.append((words, [(one.size, len(one.getcolors(1 << 20)), one.getpixel((0, 0))) for one in references or []]))
            return edit(image, words, how, references)

        host.edit = seen
        asked = {"id": picture["id"], "words": "without the hat", "count": 1, "seed": 9}
        job = self.done(works, works.answer_instruct(dict(asked, outfit={"clothes": coat, "pose": runner})))
        self.assertEqual([words.split(":")[0] for words, _ in shown],
                         ["Change the pose of the person in image 1 to match the pose in image 2. Keep the character, clothes, art style and background.",
                          "Change only the clothes of the person in image 1"])
        self.assertTrue(shown[1][0].endswith(" without the hat") and "hat" not in shown[0][0])
        size, colours, corner = shown[0][1][0]
        self.assertEqual((size, corner), ((256, 320), (0, 0, 0)))
        self.assertGreater(colours, 10)
        # The clothes from the chin of their wearer down, not with the head: the hair and the face came along with it.
        self.assertEqual([(size[0], size[1], corner) for size, _, corner in shown[1][1]], [(256, 264, (10, 10, 200))])
        self.assertEqual(works.library.get(job["pictures"][0])["params"]["instruct"]["outfit"], {"clothes": coat, "pose": runner})
        # A ready pose, with no words; the pose alone is one pass.
        del shown[:]
        card = works.answer_pose_save({"figures": [{"body": [[0.3 + 0.02 * n, 0.1 + 0.04 * n] for n in range(18)]}], "width": 256, "height": 320})[1]["card"]["id"]
        self.done(works, works.answer_instruct({"id": picture["id"], "count": 1, "outfit": {"pose_ref": card}}))
        self.assertEqual(len(shown), 1)
        # Nobody in the picture: said, not drawn as it comes.
        host.poses = [{"people": [], "canvas_width": 256, "canvas_height": 320}]
        works.answer_instruct(dict(asked, outfit={"pose": runner}))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual((job["state"], "No person was found" in job["error"]), ("failed", True))
        for given, status in (({}, 400), ({"clothes": "gone"}, 404), ({"pose_ref": "gone"}, 404), ({"clothes": picture["id"]}, 400)):
            self.assertEqual(works.answer_instruct(dict(asked, outfit=given))[0], status, given)
        self.assertEqual(works.answer_instruct(dict(asked, outfit={"clothes": coat}, model="iclight_sd15_fc.safetensors"))[0], 400)

    def test_other_pictures_are_read_beside_the_picture(self):
        host = Asked(relights=["iclight_sd15_fc.safetensors"])
        works, picture = self.works(host)
        record = works.library.get(picture["id"])
        room = works.library.add(Image.new("RGB", (300, 200), (10, 200, 10)), {"prompt": "a room"}, record["sheet"], "")["id"]
        coat = works.library.add(Image.new("RGB", (100, 100), (10, 10, 200)), {"prompt": "a coat"}, record["sheet"], "")["id"]
        asked = {"id": picture["id"], "words": "put her in the room of picture 2", "count": 1, "seed": 9}
        job = self.done(works, works.answer_instruct(dict(asked, references=[room, coat, room, 5, ""])))
        # Each once, in order, as they are; the ids kept with the variant.
        self.assertEqual(host.others, [((300, 200), (10, 200, 10)), ((100, 100), (10, 10, 200))])
        self.assertEqual(host.asked[-1][3], {"words": "put her in the room of picture 2", "model": "fake-edit.safetensors", "seed": 9,
                                             "references": [room, coat]})
        self.assertEqual(works.library.get(job["pictures"][0])["params"]["instruct"]["references"], [room, coat])
        # The fake host shows them small along the bottom of its answer.
        made = works.library.open(job["pictures"][0])
        self.assertEqual((made.getpixel((2, made.height - 2)), made.getpixel((64 + 2, made.height - 2))), ((10, 200, 10), (10, 10, 200)))
        # Without them: none given, nothing kept.
        self.done(works, works.answer_instruct(dict(asked, references="nope")))
        self.assertEqual((host.others, "references" in host.asked[-1][3]), ([], False))
        # The newest version of another picture is read.
        newer = works.library.add(Image.new("RGB", (300, 200), (200, 200, 10)), {"prompt": "a room"}, record["sheet"], "", parent=room,
                                  kind="final", made_from=room)["id"]
        self.done(works, works.answer_instruct(dict(asked, references=[room])))
        self.assertEqual((host.others, host.asked[-1][3]["references"]), ([((300, 200), (200, 200, 10))], [newer]))
        for references, answer in [
            ([room, coat, "third"], (400, {"error": "Change accepts up to 2 extra pictures."})),
            (["gone"], (404, {"error": "One of the other pictures is not in the library any more."})),
            ([picture["id"]], (400, {"error": "A picture cannot also be one of its own references."})),
        ]:
            self.assertEqual(works.answer_instruct(dict(asked, references=references)), answer, references)
        self.assertEqual(works.answer_instruct(dict(asked, references=[room], model="iclight_sd15_fc.safetensors")),
                         (400, {"error": "Only an edit model reads other pictures: IC-Light lights the picture alone. Remove them or pick an edit model."}))
        # Gone after it was asked for: the job fails.
        host.delay = 0.3
        works.answer_sheet({"request": {"prompt": "busy", "count": 1, "seed": 1, "width": 64, "height": 64}})
        status, answer = works.answer_instruct(dict(asked, references=[coat]))
        self.assertEqual(status, 200)
        os.remove(works.library.path(coat))
        self.assertTrue(wait_for(lambda: not works.queue.busy()))
        job = works.answer_jobs()[1]["jobs"][-1]
        self.assertEqual(job["state"], "failed")
        self.assertIn("One of the other pictures is gone", job["error"])

    def test_each_variant_with_words_of_its_own(self):
        host = Asked()
        works, picture = self.works(host)
        views = ["Show the same character from the front.", "  Show the same character from behind.  ", "", 5]
        job = self.done(works, works.answer_instruct({"id": picture["id"], "words": "ignored", "each": views, "count": 7, "seed": 10}))
        # As many variants as words, blanks left out, each told its own, seed after seed.
        self.assertEqual(len(job["pictures"]), 2)
        self.assertEqual([(words, how["seed"]) for _, _, words, how in host.asked],
                         [("Show the same character from the front.", 10), ("Show the same character from behind.", 11)])
        self.assertEqual(works.library.get(job["pictures"][1])["params"]["instruct"]["words"], "Show the same character from behind.")
        # No words at all, or too many: said.
        self.assertEqual(works.answer_instruct({"id": picture["id"], "each": ["", " "]}), (400, {"error": "Write what to change."}))
        self.assertEqual(works.answer_instruct({"id": picture["id"], "each": ["x"] * 65}), (400, {"error": "Change makes at most 64 variants at once."}))
        # Not a list: the words and the count as before.
        host.asked[:] = []
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "y", "each": "z", "count": 1, "seed": 1}))
        self.assertEqual([words for _, _, words, _ in host.asked], ["y"])

    def test_options_say_which_models_there_are(self):
        works, _ = self.works(Asked())
        self.assertEqual(works.answer_options()[1]["instruct"],
                         {"count": 1, "limits": {"count": [1, 64]}, "models": ["fake-edit.safetensors", "other-edit.safetensors"], "relights": [],
                          "backgrounds": [], "references": 2})
        works, _ = self.works(Asked(relights=["iclight_sd15_fc.safetensors", "iclight_sd15_fbc.safetensors"], backgrounds=["iclight_sd15_fbc.safetensors"]))
        self.assertEqual(works.answer_options()[1]["instruct"]["relights"], ["iclight_sd15_fc.safetensors", "iclight_sd15_fbc.safetensors"])
        self.assertEqual(works.answer_options()[1]["instruct"]["backgrounds"], ["iclight_sd15_fbc.safetensors"])

    def test_ic_light_lit_by_a_background(self):
        fbc = "iclight_sd15_fbc.safetensors"
        host = Asked(relights=["iclight_sd15_fc.safetensors", fbc], backgrounds=[fbc])
        works, picture = self.works(host)
        before = works.library.open(picture["id"]).getpixel((0, 0))
        record = works.library.get(picture["id"])
        room = works.library.add(Image.new("RGB", (300, 200), (10, 80, 160)), {"prompt": "a room"}, record["sheet"], "")["id"]
        newer = works.library.add(Image.new("RGB", (300, 200), (20, 90, 170)), {"prompt": "a room"}, record["sheet"], "", parent=room,
                                  kind="final", made_from=room)["id"]
        self.lit_version(works, picture)
        job = self.done(works, works.answer_instruct({"id": picture["id"], "words": "lit by the room", "model": fbc, "count": 1, "seed": 3,
                                                      "references": [room]}))
        # The picture before the light, its figure cut out by the host's model, the room's newest version.
        self.assertEqual(host.figures, [(before, "birefnet.safetensors")])
        self.assertEqual(host.lit[0][1], before)
        self.assertEqual((host.lit[0][3]["figure"], host.lit[0][3]["references"]), (200, [newer]))
        self.assertEqual(host.background, ((300, 200), (20, 90, 170)))
        self.assertEqual(host.asked, [])
        self.assertEqual(works.library.get(job["pictures"][0])["params"]["instruct"],
                         {"words": "lit by the room", "model": fbc, "seed": 3, "references": [newer]})
        # Without a background, or with two: said; the IC-Light that reads the picture alone takes none.
        for references in ([], [room, room + "x"]):
            self.assertEqual(works.answer_instruct({"id": picture["id"], "words": "x", "model": fbc, "references": references})[1]["error"],
                             "This IC-Light lights the picture by a background: pick one other picture as the background." if len(references) != 2
                             else "One of the other pictures is not in the library any more.")
        self.assertEqual(works.answer_instruct({"id": picture["id"], "words": "x", "model": fbc}),
                         (400, {"error": "This IC-Light lights the picture by a background: pick one other picture as the background."}))
        self.assertEqual(works.answer_instruct({"id": picture["id"], "words": "x", "model": "iclight_sd15_fc.safetensors", "references": [room]}),
                         (400, {"error": "Only an edit model reads other pictures: IC-Light lights the picture alone. Remove them or pick an edit model."}))
        # A host with no figure model: all of the picture is the figure (no mask).
        host.backgrounds_off = True
        host.background_models = lambda: []
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "model": fbc, "count": 1, "seed": 1, "references": [room]}))
        self.assertIsNone(host.lit[-1][3]["figure"])

    def lit_version(self, works, picture, light=True):
        """A version as Light keeps it (the Rust server's /relight/keep): lit, its light made from
        the picture."""
        record = works.library.get(picture["id"])
        params = dict(record["params"], model="dream-sd15.safetensors", prompt="a cat <lora:style:0.8>, sitting")
        if light:
            params["relight"] = {"from": picture["id"], "light": {"angle": 90}}
        return works.library.add(Image.new("RGB", (256, 320), (250, 200, 0)), params, record["sheet"], "", parent=picture["id"], kind="final",
                                 made_from=picture["id"])

    def test_ic_light_reads_the_picture_before_the_light(self):
        host = Asked(relights=["iclight_sd15_fc.safetensors"])
        works, picture = self.works(host)
        before = works.library.open(picture["id"]).getpixel((0, 0))
        lit = self.lit_version(works, picture)
        job = self.done(works, works.answer_instruct({"id": picture["id"], "words": "warm light from the left", "model": "iclight_sd15_fc.safetensors",
                                                      "count": 2, "seed": 9}))
        self.assertEqual(host.asked, [])   # not the edit models' way
        self.assertEqual(host.lit, [((250, 200, 0), before, "warm light from the left",
                                     {"words": "warm light from the left", "model": "iclight_sd15_fc.safetensors", "seed": seed,
                                      "prompt": "a cat <lora:style:0.8>, sitting", "checkpoint": "dream-sd15.safetensors", "light": {"angle": 90}})
                                    for seed in (9, 10)])
        variants = [works.library.get(one) for one in job["pictures"]]
        self.assertEqual([(one["kind"], one["parent"]) for one in variants], [("variant", picture["id"])] * 2)
        self.assertEqual(variants[0]["params"]["instruct"], {"words": "warm light from the left", "model": "iclight_sd15_fc.safetensors", "seed": 9})
        self.assertNotEqual(lit["id"], picture["id"])

    def test_ic_light_is_told_the_words_as_the_page_sent_them(self):
        # The page sends IC-Light the light alone (the Rust server's relight::short_words).
        host = Asked(relights=["iclight_sd15_fc.safetensors"])
        works, picture = self.works(host)
        self.lit_version(works, picture)
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "soft, blue light coming from below", "model": "iclight_sd15_fc.safetensors",
                                                "count": 1, "seed": 1}))
        self.assertEqual(host.lit[0][2], "soft, blue light coming from below")

    def test_ic_light_on_a_picture_light_did_not_make_reads_it_itself(self):
        host = Asked(models=[], relights=["iclight_sd15_fc.safetensors"])
        works, picture = self.works(host)
        self.lit_version(works, picture, light=False)
        # With no edit model, IC-Light is the one asked for when none is named.
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": 1}))
        self.assertEqual(host.lit[0][:2], ((250, 200, 0), (250, 200, 0)))
        # A light made from a version gone from the library: the picture itself too.
        record = works.library.get(works.library.latest(picture["id"]))
        record["params"]["relight"] = {"from": "gone"}
        host.lit[:] = []
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": 1}))
        self.assertEqual(host.lit[0][:2], ((250, 200, 0), (250, 200, 0)))
        for odd in ("not a light", {"from": 5}, {"from": ""}):
            record["params"]["relight"] = odd
            host.lit[:] = []
            self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": 1}))
            self.assertEqual(host.lit[0][:2], ((250, 200, 0), (250, 200, 0)), odd)

    def test_an_edit_model_named_like_nothing_known_is_refused_with_ic_light_there(self):
        works, picture = self.works(Asked(models=["fake-edit.safetensors"], relights=["iclight_sd15_fc.safetensors"]))
        self.assertEqual(works.answer_instruct({"id": picture["id"], "words": "x", "model": "gone.safetensors"}),
                         (400, {"error": "That edit model is not on disk: pick another."}))
        # The edit model is the first when none is named, IC-Light after it.
        host = works.host
        self.done(works, works.answer_instruct({"id": picture["id"], "words": "x", "count": 1, "seed": 1}))
        self.assertEqual((len(host.asked), host.lit), (1, []))

    def test_the_hosts_own_answers(self):
        self.assertEqual(Host().relight_models(), [])
        with self.assertRaises(RuntimeError) as raised:
            Host().relight(Image.new("RGB", (8, 8)), Image.new("RGB", (8, 8)), "x", {"model": "m", "seed": 1})
        self.assertEqual(str(raised.exception), "IC-Light runs on NyxDiffusion's own engine.")
        out, info = FakeHost().relight(Image.new("RGB", (40, 30), (200, 0, 0)), Image.new("RGB", (20, 15), (0, 0, 200)), "warm", {"model": "m", "seed": 1})
        self.assertEqual((out.size, info, out.getpixel((39, 29))), ((40, 30), "", (100, 0, 100)))
        self.assertEqual(FakeHost().relight_models(), ["iclight_sd15_fbc.safetensors", "iclight_sd15_fc.safetensors"])
        self.assertEqual((Host().relight_backgrounds(), FakeHost().relight_backgrounds()), ([], ["iclight_sd15_fbc.safetensors"]))
        # The fake's background: the figure (its mask) on it.
        out, _ = FakeHost().relight(Image.new("RGB", (40, 30)), Image.new("RGB", (20, 15), (0, 0, 200)), "x", {"figure": Image.new("L", (4, 3), 0)},
                                    background=Image.new("RGB", (10, 10), (0, 200, 0)))
        self.assertEqual(out.getpixel((39, 29)), (0, 200, 0))
        out, _ = FakeHost().relight(Image.new("RGB", (40, 30)), Image.new("RGB", (20, 15), (0, 0, 200)), "x", {}, background=Image.new("RGB", (10, 10)))
        self.assertEqual(out.getpixel((39, 29)), (0, 0, 200))
        self.assertEqual(Host().edit_models(), [])
        with self.assertRaises(RuntimeError) as raised:
            Host().edit(Image.new("RGB", (8, 8)), "x", {"model": "m", "seed": 1})
        self.assertEqual(str(raised.exception), "Editing with a prompt runs on NyxDiffusion's own engine.")
        fake = FakeHost()
        self.assertEqual(fake.edit_models(), ["fake-edit.safetensors"])
        out, info = fake.edit(Image.new("RGB", (40, 30), (0, 0, 0)), "night", {"model": "m", "seed": 1})
        self.assertEqual((out.size, info), ((40, 30), ""))


class EditSizeTest(unittest.TestCase):
    def test_about_a_million_pixels_in_steps_of_16(self):
        self.assertEqual(comfy.edit_size(1024, 1024), (1024, 1024))
        self.assertEqual(comfy.edit_size(512, 512), (1024, 1024))
        self.assertEqual(comfy.edit_size(512, 640), (912, 1152))
        self.assertEqual(comfy.edit_size(2048, 1152), (1360, 768))
        # A thin strip keeps at least 256 on its short side.
        self.assertEqual(comfy.edit_size(4000, 100), (6480, 256))
        for width, height in [(333, 777), (1, 1), (5000, 3000)]:
            made = comfy.edit_size(width, height)
            self.assertEqual((made[0] % 16, made[1] % 16), (0, 0))
            self.assertLess(abs(made[0] * made[1] / float(comfy.EDIT_AREA) - 1.0), 0.06, made) if min(made) > 256 else None


class ComfyEditTest(unittest.TestCase):
    """ComfyHost.edit() with ComfyUI's parts stubbed: what reaches the sampler."""

    def setUp(self):
        import torch

        self.torch = torch
        self.seen = {}
        seen = self.seen
        helpers = types.ModuleType("node_helpers")

        def conditioning_set_values(conditioning, values, append=False):
            seen.setdefault("set", []).append((conditioning, values, append))
            return [conditioning, values]

        helpers.conditioning_set_values = conditioning_set_values
        self.saved = sys.modules.get("node_helpers")
        sys.modules["node_helpers"] = helpers

        class Vae(object):
            def encode(self, pixels):
                seen.setdefault("all", []).append(tuple(pixels.shape))
                if len(seen["all"]) == 1:
                    seen["encoded"] = tuple(pixels.shape)
                    return "reference"
                return "reference%d" % len(seen["all"])

        host = object.__new__(comfy.ComfyHost)
        host._checkpoint = ""
        host._in_parts = lambda: {"flux-2-klein-4b.safetensors": "flux2klein", "z.safetensors": "zimage", "klein-base.safetensors": "flux2klein"}
        host._edit_only = lambda: {}
        host.family = lambda name: host._in_parts().get(name)
        host._for_pass = lambda params: seen.__setitem__("pass", params) or seen.__setitem__("all", [])
        host._settings = lambda sampler, scheduler, steps, cfg: {"steps": steps, "cfg": cfg, "sampler": sampler, "scheduler": scheduler}
        host._conditioning = lambda name, words, negative, steps, change: (seen.__setitem__("words", (name, words, negative, steps)) or "model", Vae(), "positive", "negative")

        def sample(model, positive, negative, latent, settings, seed, **rest):
            seen["sample"] = (model, positive, negative, tuple(latent["samples"].shape), settings, seed, rest)
            return "samples"

        host._sample = sample
        host._picture = lambda vae, samples: Image.new("RGB", seen["encoded"][2:0:-1], (9, 9, 9))
        host._run = lambda work: work()
        self.host = host

    def tearDown(self):
        if self.saved is None:
            sys.modules.pop("node_helpers", None)
        else:
            sys.modules["node_helpers"] = self.saved

    def test_edit_models_are_those_of_an_edit_family(self):
        self.assertEqual(self.host.edit_models(), ["flux-2-klein-4b.safetensors", "klein-base.safetensors"])
        # And those that only edit, among them by name.
        self.host._edit_only = lambda: {"Qwen-Edit.safetensors": "qwen_image_edit", "flux-2-klein-4b.safetensors": "qwen_image_edit"}
        self.assertEqual(self.host.edit_models(), ["flux-2-klein-4b.safetensors", "klein-base.safetensors", "Qwen-Edit.safetensors"])

    def test_the_picture_is_the_reference_of_both_texts(self):
        out, info = self.host.edit(Image.new("RGB", (512, 640), (200, 10, 10)), "make it night", {"model": "flux-2-klein-4b.safetensors", "seed": 77})
        self.assertEqual((out.size, info), ((512, 640), ""))
        self.assertEqual(self.seen["pass"], {})
        self.assertEqual(self.seen["words"], ("flux-2-klein-4b.safetensors", "make it night", "", 4))
        self.assertEqual(self.seen["encoded"], (1, 1152, 912, 3))
        self.assertEqual(self.seen["set"], [("positive", {"reference_latents": ["reference"]}, True),
                                            ("negative", {"reference_latents": ["reference"]}, True)])
        model, positive, negative, shape, settings, seed, rest = self.seen["sample"]
        self.assertEqual((model, positive, negative, shape, seed, rest),
                         ("model", ["positive", {"reference_latents": ["reference"]}], ["negative", {"reference_latents": ["reference"]}],
                          (1, 4, 144, 114), 77, {}))
        self.assertEqual(settings, {"steps": 4, "cfg": 1.0, "sampler": "euler", "scheduler": "simple"})
        # The base model, by its name: its own steps and CFG.
        self.host.edit(Image.new("RGB", (64, 64)), "x", {"model": "klein-base.safetensors", "seed": 1})
        self.assertEqual(self.seen["sample"][4], {"steps": 20, "cfg": 5.0, "sampler": "euler", "scheduler": "simple"})

    def test_other_pictures_are_more_references_after_it(self):
        others = [Image.new("RGB", (300, 300)), Image.new("RGB", (2000, 1000))]
        out, _ = self.host.edit(Image.new("RGB", (512, 640)), "put her in the room of picture 2", {"model": "flux-2-klein-4b.safetensors", "seed": 1}, others)
        self.assertEqual(out.size, (512, 640))
        # Each at about a million pixels of its own shape; the result at the picture's size.
        self.assertEqual(self.seen["all"], [(1, 1152, 912, 3), (1, 1024, 1024, 3), (1, 720, 1456, 3)])
        wanted = {"reference_latents": ["reference", "reference2", "reference3"]}
        self.assertEqual(self.seen["set"], [("positive", wanted, True), ("negative", wanted, True)])
        self.assertEqual(self.seen["sample"][3], (1, 4, 144, 114))

    def test_a_drawing_reads_its_reference_pictures_beside_the_words(self):
        """[GEN-071] FLUX.2 Klein and Qwen-Image 2.1 in Generate follow a reference the way Change
        reads one, and are told that it is the person, not the picture to change."""
        torch, host = self.torch, self.host
        del host.__dict__["_conditioning"]
        host._in_parts = lambda: {"flux-2-klein-4b.safetensors": "flux2klein", "z.safetensors": "zimage", "qwen.safetensors": "qwenimage21"}
        host._checkpoint_for = lambda name: name
        host._shift = host._prediction = None
        encoded = []

        class Vae(object):
            def encode(self, pixels):
                encoded.append(tuple(pixels.shape))
                return "read %d" % len(encoded)

        vae = Vae()
        host._models = lambda name: ("model", "clip", vae)
        host._mixed = lambda model, mix: model
        said = []
        host._worded = lambda model, clip, prompt, negative, steps, *_: said.append(prompt) or (model, ("positive", "negative"))
        host._with_loras = lambda model, clip, tags, blocks=None: (model, "%s with %d" % (clip, len(tags)))
        face = {"kind": "face", "weight": 1.0, "image": Image.new("RGB", (300, 300))}
        whole = {"kind": "character", "weight": 1.0, "image": Image.new("RGB", (512, 640))}
        with mock.patch.object(comfy, "sampled_as", lambda model, *_: model):
            out = host._conditioning("flux-2-klein-4b.safetensors", "in a cafe", "blurry", looks=[face])
            self.assertEqual(said, ["in a cafe The person is the one in the reference image."])
            self.assertEqual(encoded, [(1, 1024, 1024, 3)])
            self.assertEqual(out[2:], (["positive", {"reference_latents": ["read 1"]}], ["negative", {"reference_latents": ["read 1"]}]))
            # [GEN-073] With a start the words alone lead up to it, and the picture is read after it.
            led = host._conditioning("flux-2-klein-4b.safetensors", "in a cafe", "", looks=[dict(face, start=0.2)])[2]
            self.assertEqual(led, ["positive", {"start_percent": 0.0, "end_percent": 0.19},
                                   ["positive", {"reference_latents": ["read 2"]}], {"start_percent": 0.19, "end_percent": 1.0}])
            del encoded[1:]
            host._conditioning("flux-2-klein-4b.safetensors", "in a cafe", "", looks=[face, whole])
            self.assertTrue(said[-1].endswith("The person is the one in the reference images."))
            self.assertEqual(encoded[1:], [(1, 1024, 1024, 3), (1, 1152, 912, 3)])
            # With no reference, and with a model that follows them elsewhere, the words are as they were.
            for name, looks in (("flux-2-klein-4b.safetensors", None), ("z.safetensors", [face])):
                self.assertEqual(host._conditioning(name, "in a cafe", "", looks=looks)[2:], ("positive", "negative"))
                self.assertEqual(said[-1], "in a cafe")
            asked = []
            with mock.patch.dict(sys.modules, {"comfy_extras": types.SimpleNamespace(nodes_qwen=types.SimpleNamespace(TextEncodeQwenImage21="node")),
                                               "comfy_extras.nodes_qwen": types.ModuleType("nodes_qwen")}), \
                    mock.patch.object(comfy, "_v3", lambda node, *given: asked.append(given) or ("seen", "unseen", "its own start")):
                out = host._conditioning("qwen.safetensors", "in a cafe <lora:ink:1>", "blurry", looks=[face])
            clip, words, negative, given, resolution, pictures = asked[0]
            self.assertEqual((clip, words, negative, resolution), ("clip with 1", "in a cafe  The person is the one in the reference image.", "blurry", 1024))
            self.assertIs(given, vae)
            self.assertEqual([(name, tuple(one.shape)) for name, one in pictures.items()], [("image_1", (1, 300, 300, 3))])
            self.assertEqual(out[2:], ("seen", "unseen"))
        self.assertTrue(torch)

    def test_a_picture_at_the_working_size_is_not_resized(self):
        out, _ = self.host.edit(Image.new("RGB", (1024, 1024)), "x", {"model": "flux-2-klein-4b.safetensors", "seed": 1})
        self.assertEqual((out.size, out.getpixel((0, 0))), ((1024, 1024), (9, 9, 9)))

    def test_a_model_that_is_not_an_edit_model_is_refused(self):
        for name in ("z.safetensors", "gone.safetensors", None):
            with self.assertRaises(RuntimeError) as raised:
                self.host.edit(Image.new("RGB", (64, 64)), "x", {"model": name, "seed": 1})
            self.assertEqual(str(raised.exception), "That edit model is not on disk any more: pick another.")
        self.assertNotIn("sample", self.seen)


def header(*names):
    return dict((name, {"dtype": "BF16", "shape": [1]}) for name in names)


QWEN = ("txt_norm.weight", "img_in.weight", "transformer_blocks.0.attn.to_q.weight")


class EditOnlyTest(unittest.TestCase):
    def test_qwen_image_edit_is_told_by_its_tensor_or_its_name(self):
        self.assertEqual(comfy.edit_only_of("qwen_image_edit_2511_int8_convrot.safetensors", header(*QWEN + ("__index_timestep_zero__",))),
                         "qwen_image_edit")
        # 2511 by its tensor whatever its name; under the prefix of a whole model too.
        self.assertEqual(comfy.edit_only_of("q.safetensors", header(*("model.diffusion_model." + one for one in QWEN + ("__index_timestep_zero__",)))),
                         "qwen_image_edit")
        # The earlier ones have Qwen-Image's tensors and say it by their name alone.
        self.assertEqual(comfy.edit_only_of("sub/Qwen_Image_EDIT_2509_fp8.safetensors", header(*QWEN)), "qwen_image_edit")
        self.assertEqual(comfy.edit_only_of("sub\\qwen-image-edit.safetensors", header(*QWEN)), "qwen_image_edit")
        self.assertIsNone(comfy.edit_only_of("qwen_image_2512.safetensors", header(*QWEN)))
        # The word in a folder's name is not the model's.
        self.assertIsNone(comfy.edit_only_of("edit/qwen_image.safetensors", header(*QWEN)))

    def test_flux_kontext_is_told_by_flux1_tensors_and_its_name(self):
        flux1 = ("double_blocks.0.img_attn.qkv.weight", "guidance_in.in_layer.weight", "txt_in.weight")
        self.assertEqual(comfy.edit_only_of("sub/FLUX1-dev-KONTEXT_fp8_scaled.safetensors", header(*flux1)), "flux_kontext")
        self.assertEqual(comfy.edit_only_of("k.safetensors", header(*("model.diffusion_model." + one for one in flux1))), None)
        self.assertEqual(comfy.edit_only_of("kontext.safetensors", header(*("model.diffusion_model." + one for one in flux1))), "flux_kontext")
        # FLUX.1 dev itself, schnell (no guidance), a FLUX.2 model, a folder's name: none.
        self.assertIsNone(comfy.edit_only_of("flux1-dev.safetensors", header(*flux1)))
        self.assertIsNone(comfy.edit_only_of("kontext-schnell.safetensors", header("double_blocks.0.img_attn.qkv.weight", "txt_in.weight")))
        self.assertIsNone(comfy.edit_only_of("kontext.safetensors", header(*flux1 + ("double_stream_modulation_img.lin.weight",))))
        self.assertIsNone(comfy.edit_only_of("guidance_in.in_layer.weight.safetensors", header("double_blocks.0.img_attn.qkv.weight")))
        self.assertIsNone(comfy.edit_only_of("kontext/flux1-dev.safetensors", header(*flux1)))
        self.assertIsNone(comfy.edit_only_of("kontext.safetensors", header("double_blocks.0.img_attn.qkv.weight", "guidance_in.in_layer.weight.x")))

    def test_other_models_are_not(self):
        layered = QWEN + ("__index_timestep_zero__", "time_text_embed.addition_t_embedding.weight")
        self.assertIsNone(comfy.edit_only_of("qwen_image_layered_edit.safetensors", header(*layered)))
        self.assertIsNone(comfy.edit_only_of("klein-edit.safetensors", header("double_stream_modulation_img.lin.weight", "txt_in.weight")))
        self.assertIsNone(comfy.edit_only_of("edit.safetensors", header("txt_norm.weight", "__index_timestep_zero__")))
        self.assertIsNone(comfy.edit_only_of("edit.safetensors", header("img_in.weight", "__index_timestep_zero__")))
        self.assertIsNone(comfy.edit_only_of("edit.safetensors", {}))
        # A name that only ends like one is not the tensor.
        self.assertIsNone(comfy.edit_only_of("edit.safetensors", header("not_txt_norm.weight", "img_in.weight")))

    def test_the_family_is_the_core_workflows(self):
        parts = comfy.EDIT_ONLY["qwen_image_edit"]
        self.assertEqual((parts["clip_type"], parts["vae"], parts["shift"], parts["defaults"]),
                         ("qwen_image", ("qwen_image_vae",), 3.1, {"steps": 20, "cfg": 4.0, "sampler": "euler", "scheduler": "simple"}))
        self.assertEqual(comfy.part_named(["qwen_3_8b.safetensors", "qwen_2.5_vl_7b_fp8_scaled.safetensors"], parts["encoder"]),
                         "qwen_2.5_vl_7b_fp8_scaled.safetensors")
        kontext = comfy.EDIT_ONLY["flux_kontext"]
        self.assertEqual((kontext["clip_type"], kontext["guidance"], kontext["defaults"]),
                         ("flux", 2.5, {"steps": 20, "cfg": 1.0, "sampler": "euler", "scheduler": "simple"}))
        files = ["t5xxl_fp8_e4m3fn_scaled.safetensors", "clip_l.safetensors", "umt5_xxl_fp8.safetensors"]
        self.assertEqual([comfy.part_named(files, words) for words in kontext["encoders"]], ["clip_l.safetensors", "t5xxl_fp8_e4m3fn_scaled.safetensors"])
        self.assertEqual(comfy.part_named(["flux2-vae.safetensors", "ae.safetensors"], kontext["vae"]), "ae.safetensors")
        # No drawing family is one that only edits.
        self.assertFalse(set(comfy.EDIT_ONLY) & set(comfy.FAMILIES))

    def test_the_parts_are_loaded_as_the_family_wants(self):
        import threading

        made = []

        class Loader(object):
            def __init__(self, kind):
                self.kind = kind

            def __getattr__(self, method):
                return lambda *rest: made.append((self.kind, method) + rest) or (self.kind,)

        nodes = types.ModuleType("nodes")
        for kind in ("VAELoader", "UNETLoader", "CLIPLoader", "DualCLIPLoader"):
            setattr(nodes, kind, (lambda kind: lambda: Loader(kind))(kind))
        saved = sys.modules.get("nodes")
        sys.modules["nodes"] = nodes
        self.addCleanup(lambda: sys.modules.pop("nodes", None) if saved is None else sys.modules.__setitem__("nodes", saved))
        files = {"text_encoders": ["clip_l.safetensors", "t5xxl_fp16.safetensors", "qwen_2.5_vl_7b_fp8_scaled.safetensors"],
                 "vae": ["ae.safetensors", "qwen_image_vae.safetensors"]}
        real = comfy._files
        comfy._files = lambda kind: files.get(kind, [])
        self.addCleanup(lambda: setattr(comfy, "_files", real))
        host = object.__new__(comfy.ComfyHost)
        host._lock, host._loaded, host._video, host._sound, host._mesh = threading.Lock(), ("old", 1, 2, 3), "v", "s", "m"
        self.assertEqual(host._edit_parts("kontext.safetensors", comfy.EDIT_ONLY["flux_kontext"]), ("UNETLoader", "DualCLIPLoader", "VAELoader"))
        self.assertEqual(made, [("UNETLoader", "load_unet", "kontext.safetensors", "default"),
                                ("DualCLIPLoader", "load_clip", "clip_l.safetensors", "t5xxl_fp16.safetensors", "flux", "default"), ("VAELoader", "load_vae", "ae.safetensors")])
        self.assertEqual((host._loaded[0], host._video, host._sound, host._mesh), ("kontext.safetensors", None, None, None))
        # Kept: the same one again loads nothing.
        del made[:]
        host._edit_parts("kontext.safetensors", comfy.EDIT_ONLY["flux_kontext"])
        self.assertEqual(made, [])
        host._edit_parts("qwen-edit.safetensors", comfy.EDIT_ONLY["qwen_image_edit"])
        self.assertEqual(made, [("UNETLoader", "load_unet", "qwen-edit.safetensors", "default"),
                                ("CLIPLoader", "load_clip", "qwen_2.5_vl_7b_fp8_scaled.safetensors", "qwen_image", "default"), ("VAELoader", "load_vae", "qwen_image_vae.safetensors")])
        files["text_encoders"] = ["t5xxl_fp16.safetensors"]
        with self.assertRaises(RuntimeError) as raised:
            host._edit_parts("kontext.safetensors", comfy.EDIT_ONLY["flux_kontext"])
        self.assertEqual(str(raised.exception), "The edit model kontext.safetensors needs a text encoder named clip_l or clip-l or vit-l-14, in the text_encoders folder.")


class ComfyEditOnlyTest(unittest.TestCase):
    """ComfyHost.edit() with a model that only edits, ComfyUI's nodes stubbed."""

    def setUp(self):
        import torch

        seen = self.seen = {"calls": []}

        def node(name, made):
            class Node(object):
                @classmethod
                def PREPARE_CLASS_CLONE(cls, hidden):
                    return cls

                @classmethod
                def execute(cls, *inputs):
                    seen["calls"].append((name,) + inputs)
                    return (made(*inputs),)
            return Node

        qwen = types.ModuleType("comfy_extras.nodes_qwen")
        qwen.TextEncodeQwenImageEditPlus = node("encode", lambda clip, words, vae, *pictures: "cond:" + words)
        cfg = types.ModuleType("comfy_extras.nodes_cfg")
        cfg.CFGNorm = node("norm", lambda model, strength: model + "+norm")
        advanced = types.ModuleType("comfy_extras.nodes_model_advanced")

        class Aura(object):
            def patch_aura(self, model, shift):
                seen["calls"].append(("shift", model, shift))
                return (model + "+shift",)

        advanced.ModelSamplingAuraFlow = Aura
        extras = types.ModuleType("comfy_extras")
        extras.nodes_qwen, extras.nodes_cfg, extras.nodes_model_advanced = qwen, cfg, advanced
        self.saved = dict((name, sys.modules.get(name)) for name in ("comfy_extras", "comfy_extras.nodes_qwen", "comfy_extras.nodes_cfg",
                                                                      "comfy_extras.nodes_model_advanced"))
        sys.modules.update({"comfy_extras": extras, "comfy_extras.nodes_qwen": qwen, "comfy_extras.nodes_cfg": cfg,
                            "comfy_extras.nodes_model_advanced": advanced})

        class Vae(object):
            def encode(self, pixels):
                seen["encoded"] = tuple(pixels.shape)
                return "start"

        host = object.__new__(comfy.ComfyHost)
        host._checkpoint = ""
        host._in_parts = lambda: {"flux-2-klein-4b.safetensors": "flux2klein"}
        host.family = lambda name: host._in_parts().get(name)
        host._edit_only = lambda: {"qwen_image_edit_2511.safetensors": "qwen_image_edit"}
        host._edit_parts = lambda name, parts: seen.__setitem__("parts", (name, parts)) or ("model", "clip", Vae())
        host._for_pass = lambda params: seen.__setitem__("pass", params)
        host._settings = lambda sampler, scheduler, steps, cfg: {"steps": steps, "cfg": cfg, "sampler": sampler, "scheduler": scheduler}
        host._conditioning = lambda *rest: self.fail("a model that only edits has no drawing conditioning")

        def sample(model, positive, negative, latent, settings, seed, **rest):
            seen["sample"] = (model, positive, negative, latent, settings, seed, rest)
            return "samples"

        host._sample = sample
        host._picture = lambda vae, samples: Image.new("RGB", seen["encoded"][2:0:-1], (9, 9, 9))
        host._run = lambda work: work()
        self.host = host
        self.torch = torch

    def tearDown(self):
        for name, module in self.saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module

    def test_as_the_core_workflow_does_it(self):
        out, info = self.host.edit(Image.new("RGB", (512, 640), (200, 10, 10)), "make it night",
                                   {"model": "qwen_image_edit_2511.safetensors", "seed": 77})
        self.assertEqual((out.size, info), ((512, 640), ""))
        self.assertEqual(self.seen["pass"], {})
        self.assertEqual(self.seen["parts"], ("qwen_image_edit_2511.safetensors", comfy.EDIT_ONLY["qwen_image_edit"]))
        calls = self.seen["calls"]
        self.assertEqual([call[0] for call in calls], ["encode", "encode", "shift", "norm"])
        # The words and an empty negative, each with the picture at about a million pixels.
        self.assertEqual([(call[1], call[2]) for call in calls[:2]], [("clip", "make it night"), ("clip", "")])
        for call in calls[:2]:
            self.assertEqual(tuple(call[4].shape), (1, 1152, 912, 3))
            self.assertAlmostEqual(float(call[4][0, 0, 0, 0]), 200 / 255.0, places=3)
        self.assertEqual(calls[2], ("shift", "model", 3.1))
        self.assertEqual(calls[3], ("norm", "model+shift", 1.0))
        model, positive, negative, latent, settings, seed, rest = self.seen["sample"]
        self.assertEqual((model, positive, negative, latent, seed, rest), ("model+shift+norm", "cond:make it night", "cond:", {"samples": "start"}, 77, {}))
        self.assertEqual(settings, {"steps": 20, "cfg": 4.0, "sampler": "euler", "scheduler": "simple"})
        self.assertEqual(self.seen["encoded"], (1, 1152, 912, 3))

    def test_qwen_reads_other_pictures_as_image2_and_image3(self):
        picture = Image.new("RGB", (512, 640), (200, 10, 10))
        self.host.edit(picture, "x", {"model": "qwen_image_edit_2511.safetensors", "seed": 1}, [Image.new("RGB", (300, 300), (1, 2, 3))])
        for call in self.seen["calls"][:2]:
            self.assertEqual(len(call), 7)
            self.assertEqual((tuple(call[4].shape), tuple(call[5].shape), call[6]), ((1, 1152, 912, 3), (1, 1024, 1024, 3), None))
            self.assertAlmostEqual(float(call[5][0, 0, 0, 2]), 3 / 255.0, places=3)
        self.seen["calls"][:] = []
        self.host.edit(picture, "x", {"model": "qwen_image_edit_2511.safetensors", "seed": 1},
                       [Image.new("RGB", (300, 300)), Image.new("RGB", (100, 400))])
        self.assertEqual(tuple(self.seen["calls"][0][6].shape), (1, 2048, 512, 3))
        # None: the picture alone, the other two empty.
        self.seen["calls"][:] = []
        self.host.edit(picture, "x", {"model": "qwen_image_edit_2511.safetensors", "seed": 1})
        self.assertEqual(self.seen["calls"][0][5:], (None, None))
        # The start is the picture itself.
        self.assertEqual(self.seen["encoded"], (1, 1152, 912, 3))

    def test_the_sampling_does_not_follow_the_drawing_model_meanwhile(self):
        self.host._checkpoint = "flux-2-klein-4b.safetensors"
        for loaded, family in [(None, "flux2klein"), (("flux-2-klein-4b.safetensors", 1, 2, 3), "flux2klein"),
                               (("qwen_image_edit_2511.safetensors", 1, 2, 3), None)]:
            self.host._loaded = loaded
            self.assertEqual(self.host._drawing_family(), family, loaded)

    def test_kontext_as_comfyuis_example_does_it(self):
        helpers = types.ModuleType("node_helpers")
        helpers.conditioning_set_values = lambda conditioning, values, append=False: conditioning + [(values, append)]
        nodes = types.ModuleType("nodes")

        class Encode(object):
            def encode(self, clip, words):
                return ([(clip, words)],)

        class Zero(object):
            def zero_out(self, conditioning):
                return (["zero"] + conditioning,)

        nodes.CLIPTextEncode, nodes.ConditioningZeroOut = Encode, Zero
        saved = dict((name, sys.modules.get(name)) for name in ("node_helpers", "nodes"))
        sys.modules.update({"node_helpers": helpers, "nodes": nodes})

        def back():
            for name, module in saved.items():
                if module is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = module
        self.addCleanup(back)
        self.host._edit_only = lambda: {"flux1-dev-kontext.safetensors": "flux_kontext"}
        out, info = self.host.edit(Image.new("RGB", (2048, 1152)), "make it night", {"model": "flux1-dev-kontext.safetensors", "seed": 5})
        self.assertEqual((out.size, info), ((2048, 1152), ""))
        self.assertEqual(self.seen["parts"], ("flux1-dev-kontext.safetensors", comfy.EDIT_ONLY["flux_kontext"]))
        self.assertEqual(self.seen["calls"], [])   # none of Qwen's nodes
        self.assertEqual(self.seen["encoded"], (1, 768, 1360, 3))
        model, positive, negative, latent, settings, seed, rest = self.seen["sample"]
        wanted = [("clip", "make it night"), ({"reference_latents": ["start"]}, True), ({"guidance": 2.5}, False)]
        self.assertEqual((model, positive, negative, latent, seed, rest), ("model", wanted, ["zero"] + wanted, {"samples": "start"}, 5, {}))
        self.assertEqual(settings, {"steps": 20, "cfg": 1.0, "sampler": "euler", "scheduler": "simple"})
        # Other pictures: more references after the picture, each encoded at its own shape.
        out, _ = self.host.edit(Image.new("RGB", (2048, 1152)), "x", {"model": "flux1-dev-kontext.safetensors", "seed": 5},
                                [Image.new("RGB", (300, 300))])
        self.assertEqual(out.size, (2048, 1152))
        self.assertEqual(self.seen["sample"][1][1], ({"reference_latents": ["start", "start"]}, True))
        self.assertEqual(self.seen["encoded"], (1, 1024, 1024, 3))
        self.assertEqual(self.seen["sample"][3], {"samples": "start"})

    def test_a_drawing_edit_model_still_goes_its_own_way(self):
        self.host._conditioning = lambda *rest, **_: (_ for _ in ()).throw(RuntimeError("drawing way"))
        saved = sys.modules.get("node_helpers")
        sys.modules["node_helpers"] = types.ModuleType("node_helpers")
        self.addCleanup(lambda: sys.modules.pop("node_helpers", None) if saved is None else sys.modules.__setitem__("node_helpers", saved))
        with self.assertRaises(RuntimeError) as raised:
            self.host.edit(Image.new("RGB", (64, 64)), "x", {"model": "flux-2-klein-4b.safetensors", "seed": 1})
        self.assertEqual(str(raised.exception), "drawing way")
        self.assertNotIn("parts", self.seen)


def shaped(**shapes):
    return dict((name.replace("__", "."), {"dtype": "F16", "shape": shape}) for name, shape in shapes.items())


FC = {"conv_in.weight": {"shape": [320, 8, 3, 3]}, "down_blocks.0.attentions.0.transformer_blocks.0.attn2.to_k.weight": {"shape": [320, 768]}}
SD15 = {"model.diffusion_model.input_blocks.0.0.weight": {"shape": [320, 4, 3, 3]}, "cond_stage_model.transformer.text_model.final_layer_norm.weight": {"shape": [768]}}


class IcLightTest(unittest.TestCase):
    def test_its_file_and_an_sd15_checkpoint_are_told_by_their_headers(self):
        self.assertTrue(comfy.is_iclight(FC))
        fbc = dict(FC, **{"conv_in.weight": {"shape": [320, 12, 3, 3]}})
        sdxl_unet = dict(FC, **{"down_blocks.0.attentions.0.transformer_blocks.0.attn2.to_k.weight": {"shape": [320, 2048]}})
        for other in (fbc, sdxl_unet, {"conv_in.weight": FC["conv_in.weight"]}, {"x.conv_in.weight.y": {"shape": [320, 8, 3, 3]}}, {}, {"conv_in.weight": "odd"}):
            self.assertFalse(comfy.is_iclight(other), other)
        # The one that reads a background: 12 channels in, told apart from the one that does not.
        self.assertEqual((comfy.is_iclight(fbc, 12), comfy.is_iclight(FC, 12), comfy.is_iclight(sdxl_unet, 12)), (True, False, False))
        self.assertTrue(comfy.is_sd15(SD15))
        sdxl = {"model.diffusion_model.input_blocks.0.0.weight": {"shape": [320, 4, 3, 3]}, "conditioner.embedders.0.transformer.x": {"shape": [1]},
                "cond_stage_model.transformer.x": {"shape": [1]}}
        sd2 = {"model.diffusion_model.input_blocks.0.0.weight": {"shape": [320, 4, 3, 3]}, "cond_stage_model.model.transformer.x": {"shape": [1]}}
        inpaint = dict(SD15, **{"model.diffusion_model.input_blocks.0.0.weight": {"shape": [320, 9, 3, 3]}})
        for other in (sdxl, sd2, inpaint, {}, {"cond_stage_model.transformer.x": {"shape": [1]}}):
            self.assertFalse(comfy.is_sd15(other), other)

    def test_its_start_is_a_smooth_map_of_the_light(self):
        def at(picture, x, y):
            return picture.getpixel((int(x * (picture.width - 1)), int(y * (picture.height - 1))))

        left = comfy.light_map({"from": 180, "height": 0, "colour": "#ffffff", "strength": 100, "ambient": 0}, (64, 80))
        self.assertEqual(left.size, (64, 80))
        self.assertEqual(left.mode, "RGB")
        self.assertEqual((at(left, 0, 0.5), at(left, 1, 0.5)), ((255, 255, 255), (0, 0, 0)))
        self.assertEqual(at(left, 0.5, 0.0), at(left, 0.5, 1.0))   # the same from top to bottom
        above = comfy.light_map({"from": 90, "height": 0, "colour": "#ffffff", "strength": 100, "ambient": 0}, (64, 80))
        self.assertGreater(at(above, 0.5, 0)[0], 250)
        self.assertLess(at(above, 0.5, 1)[0], 5)
        # Straight in front: flat; little light around: the far side dark, more: lighter.
        front = comfy.light_map({"from": 180, "height": 90, "colour": "#ffffff", "strength": 100, "ambient": 0}, (64, 80))
        self.assertEqual(at(front, 0, 0.5), at(front, 1, 0.5))
        lit = comfy.light_map({"from": 180, "height": 0, "colour": "#ffffff", "strength": 100, "ambient": 100}, (64, 80))
        self.assertEqual(at(lit, 1, 0.5), (153, 153, 153))
        # Its colour, its strength.
        warm = comfy.light_map({"from": 180, "height": 0, "colour": "#ff8000", "strength": 0, "ambient": 0}, (64, 80))
        self.assertEqual(at(warm, 0, 0.5), (127, 64, 0))
        # Odd values: those it starts with (Light's START), or kept in bounds.
        odd = comfy.light_map({"from": "left", "height": True, "colour": "orange", "strength": float("nan"), "ambient": 500}, (8, 8))
        start = comfy.light_map({"from": 135, "height": 35, "colour": "#ffffff", "strength": 60, "ambient": 100}, (8, 8))
        self.assertEqual(list(odd.getdata()), list(start.getdata()))
        self.assertEqual(comfy.light_map({}, (0, -3)).size, (1, 1))
        # Other lights: lit from the left and from the right, both sides bright, the middle less.
        white = {"from": 180, "height": 0, "colour": "#ffffff", "strength": 100, "ambient": 0}
        both = np.asarray(comfy.light_map(dict(white, more=[{"from": 0, "height": 0, "colour": "#ffffff", "strength": 100}]), (64, 80))).astype(int)
        alone = np.asarray(left).astype(int)
        self.assertEqual(both[40, 0].tolist(), alone[40, 0].tolist())
        self.assertEqual(both[40, 63].tolist(), alone[40, 0].tolist())
        self.assertLess(both[40, 32, 0], both[40, 0, 0] - 50)
        # A blue other light from the right: blue on the right, the left the first light's.
        blue = np.asarray(comfy.light_map(dict(white, colour="#ff0000", more=[{"from": 0, "height": 0, "colour": "#0000ff", "strength": 100}]), (64, 80))).astype(int)
        self.assertEqual((blue[40, 63, 2] > 200, blue[40, 63, 0], blue[40, 0, 0] > 200, blue[40, 0, 2]), (True, 0, True, 0))
        # Only two others are read; what is not a light is passed over; none at all as before.
        many = dict(white, more=[{"from": 90, "height": 0}, "x", {"from": 270, "height": 0}, {"from": 0, "height": 0}])
        read = np.asarray(comfy.light_map(many, (64, 80))).astype(int)
        self.assertEqual(read.tolist(), np.asarray(comfy.light_map(dict(white, more=[{"from": 90, "height": 0}]), (64, 80))).astype(int).tolist())
        self.assertLess(read[40, 63, 0], read[40, 0, 0] - 50)
        self.assertEqual(np.asarray(comfy.light_map(dict(white, more="x"), (64, 80))).tolist(), alone.tolist())
        self.assertEqual(comfy.light_map({"colour": "#zzzzzz"}, (4, 4)).getpixel((0, 0)), comfy.light_map({}, (4, 4)).getpixel((0, 0)))

    def test_its_size_is_about_its_demos(self):
        self.assertEqual(comfy.relight_size(512, 640), (512, 640))
        self.assertEqual(comfy.relight_size(1024, 1280), (512, 640))
        self.assertEqual(comfy.relight_size(1344, 768), (768, 448))
        self.assertEqual(comfy.relight_size(1024, 1280, int(512 * 640 * 1.5 ** 2)), (768, 960))
        self.assertEqual(comfy.relight_size(4000, 100), (3648, 256))
        for width, height in [(333, 777), (1, 1), (5000, 3000)]:
            made = comfy.relight_size(width, height)
            self.assertEqual((made[0] % 64, made[1] % 64), (0, 0))
        self.assertEqual(comfy.ICLIGHT["steps"], 25)
        self.assertEqual((comfy.ICLIGHT["cfg"], comfy.ICLIGHT["sampler"], comfy.ICLIGHT["scheduler"], comfy.ICLIGHT["denoise"], comfy.ICLIGHT["finer_denoise"]),
                         (2.0, "dpmpp_2m_sde", "karras", 0.9, 0.5))

    def folders(self, files, headers):
        """ComfyUI's folders stubbed: `files` by kind, `headers` by file name."""
        paths = types.ModuleType("folder_paths")
        paths.get_full_path = lambda kind, name: "%s/%s" % (kind, name)
        saved = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = paths
        self.addCleanup(lambda: sys.modules.pop("folder_paths", None) if saved is None else sys.modules.__setitem__("folder_paths", saved))
        real_files, real_tensors = comfy._files, comfy.tensors_of
        comfy._files = lambda kind: list(files.get(kind, []))
        comfy.tensors_of = lambda path: headers.get(path.split("/", 1)[-1], {})
        self.addCleanup(lambda: (setattr(comfy, "_files", real_files), setattr(comfy, "tensors_of", real_tensors)))

    def test_its_files_are_listed_with_an_sd15_checkpoint_only(self):
        files = {"diffusion_models": ["iclight_sd15_fc.safetensors", "B-ic.safetensors", "flux.safetensors"],
                 "checkpoints": ["xl.safetensors", "dream.safetensors", "Anything.safetensors"]}
        headers = {"iclight_sd15_fc.safetensors": FC, "B-ic.safetensors": FC, "flux.safetensors": {"double_blocks.0.x": {"shape": [1]}},
                   "dream.safetensors": SD15, "Anything.safetensors": SD15, "xl.safetensors": {"conditioner.x": {"shape": [1]}}}
        self.folders(files, headers)
        host = object.__new__(comfy.ComfyHost)
        self.assertEqual(host._sd15_checkpoints(), ["Anything.safetensors", "dream.safetensors"])
        self.assertEqual(host.relight_models(), ["B-ic.safetensors", "iclight_sd15_fc.safetensors"])
        # The one that reads a background is listed too, and told apart.
        files["diffusion_models"].append("iclight_sd15_fbc.safetensors")
        headers["iclight_sd15_fbc.safetensors"] = dict(FC, **{"conv_in.weight": {"shape": [320, 12, 3, 3]}})
        self.assertEqual(host.relight_models(), ["B-ic.safetensors", "iclight_sd15_fbc.safetensors", "iclight_sd15_fc.safetensors"])
        self.assertEqual(host.relight_backgrounds(), ["iclight_sd15_fbc.safetensors"])
        files["checkpoints"] = ["xl.safetensors"]
        self.assertEqual((host.relight_models(), host.relight_backgrounds()), ([], []))

    def test_its_file_is_put_on_the_checkpoint_as_differences(self):
        import threading

        files = {}
        self.folders(files, {})
        made = []

        class Patcher(object):
            def __init__(self, patches=None):
                self.patches = patches or {}
                self.model = types.SimpleNamespace(model_config=types.SimpleNamespace(unet_config={"cfg": 1}))

            def clone(self):
                made.append("clone")
                return Patcher(dict(self.patches))

            def add_patches(self, patches, strength):
                made.append(("patches", strength))
                self.patches.update(patches)

        loader = types.SimpleNamespace(load_checkpoint=lambda name: made.append(("checkpoint", name)) or (Patcher(), "clip", "vae", "extra"))
        nodes = types.ModuleType("nodes")
        nodes.CheckpointLoaderSimple = lambda: loader
        utils = types.ModuleType("comfy.utils")
        utils.unet_to_diffusers = lambda config: {"conv_in.weight": "input_blocks.0.0.weight", "conv_in.bias": "input_blocks.0.0.bias"}
        utils.load_torch_file = lambda path: made.append(("file", path)) or {"conv_in.weight": "w", "conv_in.bias": "b", "unknown.weight": "u"}
        package = types.ModuleType("comfy")
        package.utils = utils
        saved = dict((name, sys.modules.get(name)) for name in ("nodes", "comfy", "comfy.utils"))
        sys.modules.update({"nodes": nodes, "comfy": package, "comfy.utils": utils})

        def back():
            for name, module in saved.items():
                if module is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = module
        self.addCleanup(back)
        host = object.__new__(comfy.ComfyHost)
        host._lock, host._loaded, host._video, host._sound, host._mesh = threading.Lock(), ("old", 1, 2, 3), "v", "s", "m"
        model, clip, vae = host._relight_parts("dream.safetensors", "ic.safetensors")
        self.assertEqual((clip, vae), ("clip", "vae"))
        self.assertEqual(model.patches, {"diffusion_model.input_blocks.0.0.weight": ("diff", ["w", {"pad_weight": True}]),
                                         "diffusion_model.input_blocks.0.0.bias": ("diff", ["b", {"pad_weight": False}])})
        self.assertEqual(made, [("checkpoint", "dream.safetensors"), ("file", "diffusion_models/ic.safetensors"), "clone", ("patches", 1.0)])
        self.assertEqual((host._loaded[0], host._video, host._sound, host._mesh), ("dream.safetensors + ic.safetensors", None, None, None))
        # Kept while the same pair is asked for; another checkpoint loads again.
        del made[:]
        host._relight_parts("dream.safetensors", "ic.safetensors")
        self.assertEqual(made, [])
        host._relight_parts("other.safetensors", "ic.safetensors")
        self.assertEqual(made[0], ("checkpoint", "other.safetensors"))
        # The sampling follows no drawing family meanwhile.
        host._checkpoint = "dream.safetensors"
        host.family = lambda name: "flux2klein"
        self.assertIsNone(host._drawing_family())


class ComfyRelightTest(unittest.TestCase):
    """ComfyHost.relight() with ComfyUI's parts stubbed: two passes, the picture beside the noise."""

    def setUp(self):
        import torch

        seen = self.seen = {"encoded": [], "passes": []}
        helpers = types.ModuleType("node_helpers")
        helpers.conditioning_set_values = lambda conditioning, values, append=False: [conditioning, values]
        self.saved = sys.modules.get("node_helpers")
        sys.modules["node_helpers"] = helpers

        class Vae(object):
            def encode(self, pixels):
                seen["encoded"].append((tuple(pixels.shape), round(float(pixels[0, 0, 0, 0]), 3)))
                return "latent%d" % len(seen["encoded"])

        class Model(object):
            model = types.SimpleNamespace(latent_format=types.SimpleNamespace(process_in=lambda latent: "in:" + latent))

        host = object.__new__(comfy.ComfyHost)
        host.relight_models = lambda: ["ic.safetensors"]
        host._sd15_checkpoints = lambda: ["a15.safetensors", "dream.safetensors"]
        host._relight_parts = lambda base, name: seen.__setitem__("parts", (base, name)) or (Model(), "clip", Vae())
        host._for_pass = lambda params: seen.__setitem__("pass", params)
        host._settings = lambda sampler, scheduler, steps, cfg: {"steps": steps, "cfg": cfg, "sampler": sampler, "scheduler": scheduler}

        def sample(model, positive, negative, latent, settings, seed, **rest):
            seen["passes"].append((positive, negative, latent, settings, seed, rest))
            return "samples"

        host._sample = sample
        sizes = iter([(512, 640), (768, 960)])
        host._picture = lambda vae, samples: Image.new("RGB", next(sizes), (90, 90, 90))
        host._run = lambda work: work()
        self.host = host
        from nyxdiffusion import prompt_syntax

        self.real_encode = prompt_syntax.encode
        prompt_syntax.encode = lambda clip, text, steps, cutoff=None: ("enc", text, steps)

    def tearDown(self):
        from nyxdiffusion import prompt_syntax

        prompt_syntax.encode = self.real_encode
        if self.saved is None:
            sys.modules.pop("node_helpers", None)
        else:
            sys.modules["node_helpers"] = self.saved

    def test_as_its_demo_does_it(self):
        lit = Image.new("RGB", (1024, 1280), (255, 0, 0))
        before = Image.new("RGB", (1024, 1280), (0, 0, 255))
        out, info = self.host.relight(lit, before, "warm light from the left",
                                      {"model": "ic.safetensors", "seed": 7, "prompt": "a cat <lora:xl:0.8>, sitting", "checkpoint": "dream.safetensors"})
        self.assertEqual((out.size, info), ((1024, 1280), ""))
        self.assertEqual(self.seen["parts"], ("dream.safetensors", "ic.safetensors"))
        self.assertEqual(self.seen["pass"], {})
        # The words laid over the steps each pass runs, 22 and 12 of the 25.
        positive = [("enc", "a cat , sitting, warm light from the left, best quality", steps) for steps in (22, 12)]
        negative = [("enc", "lowres, bad anatomy, bad hands, cropped, worst quality", steps) for steps in (22, 12)]
        settings = {"steps": 25, "cfg": 2.0, "sampler": "dpmpp_2m_sde", "scheduler": "karras"}
        # The picture before the light beside the noise, the lit one (then the first pass) the start.
        self.assertEqual(self.seen["encoded"], [((1, 640, 512, 3), 0.0), ((1, 640, 512, 3), 1.0), ((1, 960, 768, 3), 0.0), ((1, 960, 768, 3), 0.353)])
        self.assertEqual(self.seen["passes"], [
            ([positive[0], {"noise_concat": "in:latent1"}], [negative[0], {"noise_concat": "in:latent1"}], {"samples": "latent2"}, settings, 7, {"denoise": 0.9}),
            ([positive[1], {"noise_concat": "in:latent3"}], [negative[1], {"noise_concat": "in:latent3"}], {"samples": "latent4"}, settings, 7, {"denoise": 0.5}),
        ])

    def test_the_light_map_is_the_start_when_light_set_it(self):
        lit = Image.new("RGB", (1024, 1280), (255, 0, 0))
        before = Image.new("RGB", (1024, 1280), (0, 0, 255))
        light = {"from": 180, "height": 0, "colour": "#00ff00", "strength": 100, "ambient": 0}
        self.host.relight(lit, before, "x", {"model": "ic.safetensors", "seed": 7, "light": light})
        # The picture before the light beside the noise; the start the map: green, bright at the left.
        self.assertEqual(self.seen["encoded"][:2], [((1, 640, 512, 3), 0.0), ((1, 640, 512, 3), 0.0)])
        self.assertEqual(len(self.seen["encoded"]), 4)
        self.host._picture = lambda vae, samples: Image.new("RGB", (512, 640))
        self.host.relight(lit, before, "x", {"model": "ic.safetensors", "seed": 7, "light": "not a light"})
        self.assertEqual(self.seen["encoded"][5], ((1, 640, 512, 3), 1.0))

    def test_the_painted_light_is_laid_on_the_light_map(self):
        lit = Image.new("RGB", (1024, 1280), (255, 0, 0))
        before = Image.new("RGB", (1024, 1280), (0, 0, 255))
        light = {"from": 180, "height": 0, "colour": "#00ff00", "strength": 100, "ambient": 0}
        sizes = iter([(512, 640), (768, 960)] * 3)
        self.host._picture = lambda vae, samples: Image.new("RGB", next(sizes))
        # A red painted map: the start's red, where the dial's light has none, comes from it.
        self.host.relight(lit, before, "x", {"model": "ic.safetensors", "seed": 7, "light": light, "painted": Image.new("RGB", (40, 50), (255, 0, 0))})
        self.assertEqual(self.seen["encoded"][1], ((1, 640, 512, 3), 1.0))
        # A blue one leaves the red of a red dial light as it was; with no light at all the map is not read.
        red = dict(light, colour="#ff0000")
        self.host.relight(lit, before, "x", {"model": "ic.safetensors", "seed": 7, "light": red, "painted": Image.new("RGB", (40, 50), (0, 0, 255))})
        self.assertEqual(self.seen["encoded"][5], ((1, 640, 512, 3), 1.0))
        self.host.relight(lit, before, "x", {"model": "ic.safetensors", "seed": 7, "painted": Image.new("RGB", (40, 50), (0, 0, 0))})
        self.assertEqual(self.seen["encoded"][9], ((1, 640, 512, 3), 1.0))

    def test_another_checkpoint_than_sd15_gives_way_to_the_first_sd15(self):
        for checkpoint in ("xl.safetensors", "", None):
            self.seen["passes"][:] = []
            sizes = iter([(512, 640), (768, 960)])
            self.host._picture = lambda vae, samples: Image.new("RGB", next(sizes))
            self.host.relight(Image.new("RGB", (64, 64)), Image.new("RGB", (64, 64)), "x", {"model": "ic.safetensors", "seed": 1, "checkpoint": checkpoint})
            self.assertEqual(self.seen["parts"][0], "a15.safetensors")
        # No words of the picture: the light's and IC-Light's own.
        self.assertEqual(self.seen["passes"][0][0][0][1], "x, best quality")

    def test_refused_without_its_file(self):
        self.host.relight_models = lambda: []
        with self.assertRaises(RuntimeError) as raised:
            self.host.relight(Image.new("RGB", (64, 64)), Image.new("RGB", (64, 64)), "x", {"model": "ic.safetensors", "seed": 1})
        self.assertEqual(str(raised.exception), "That IC-Light file is no longer on disk, or no SD 1.5 checkpoint is available.")
        self.assertNotIn("parts", self.seen)


if __name__ == "__main__":
    unittest.main()
