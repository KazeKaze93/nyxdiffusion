"""Another checkpoint than the picture's own for one repair (Inpaint)."""
import shutil
import sys
import tempfile
import time
import unittest
from contextlib import contextmanager
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nyxdiffusion.host import FakeHost
from nyxdiffusion.library import describe
from nyxdiffusion.web import Works

STROKE = [{"points": [[40, 40], [120, 40]], "width": 30}]
OWN = {"prompt": "a hill <lora:example_style:0.8>", "negative": "lowres", "model": "fake-a", "steps": 41, "cfg": 9.5, "sampler": "euler",
       "scheduler": "karras", "vae": "old.vae", "clipSkip": 2, "seed": 5}


class PaintedPlaceTest(unittest.TestCase):
    def passes(self, **job):
        """What reaches the model from Anatomy for a hand painted over: prompt, negative, strength and picture of each pass."""
        import numpy as np

        from nyxdiffusion.tools.anatomy import job as anatomy

        seen = []

        def inpaint(image, area, prompt, negative, strength, *rest, **more):
            seen.append((prompt, negative, round(float(strength), 2), np.array_equal(image, picture)))
            return image

        picture = np.random.default_rng(1).integers(0, 255, (256, 256, 3), dtype=np.uint8)
        build = anatomy.build(picture, dict({"mask": STROKE}, **job))
        model = {"prompt": "an open hand", "negative": "lowres", "background": "a wall", "seed": 1, "count": 1}
        anatomy.run(picture, build, inpaint, **model)
        return seen

    def test_a_painted_hand_is_mended_by_the_words(self):
        """[FIX-067] A place painted over and nothing placed on it: the prompt reaches the model, the picture is not
        wiped first, and nothing against hands is put into the negative. Erasing is asked for by name."""
        self.assertEqual(self.passes(paint="mend"), [("an open hand", "lowres", 0.75, True)])
        (prompt, negative, _, kept), = self.passes(paint="erase")
        self.assertNotIn("an open hand", prompt)
        self.assertIn("a wall", prompt)
        self.assertIn("hand", negative)
        self.assertFalse(kept, "what was there is taken away first")


    def test_what_is_erased_is_filled_with_lama_when_it_is_here(self):
        """[FIX-067] Erased in Anatomy: LaMa fills the place, as Remove it does; without its file the tool's own fill."""
        import numpy as np

        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        works = Works(FakeHost(), root)
        works._lama = lambda: None
        self.assertIsNone(works.anatomy_filler())

        class Lama:
            def fill(self, image, mask):
                self.asked = (image.size, mask.getpixel((2, 1)), mask.getpixel((0, 0)))
                return Image.new("RGB", image.size, (7, 7, 7))

        lama = Lama()
        works._lama = lambda: lama
        hole = np.zeros((40, 60), bool)
        hole[1, 2] = True
        made = works.anatomy_filler()(np.zeros((40, 60, 3), np.uint8), hole)
        self.assertEqual((made.shape, tuple(made[0, 0])), ((40, 60, 3), (7, 7, 7)))
        self.assertEqual(lama.asked, ((60, 40), 255, 0))

    def test_the_3d_hand_spreads_and_the_place_behind_it_is_painted(self):
        """[FIX-070] A wider Spread moved the fingertips together, and the room around a 3D hand or bones stayed a flat blot."""
        import numpy as np

        from nyxdiffusion.tools.anatomy import job, model3d

        line = [[150, 250], [150, 60]]

        def tips(kind, thumb, spread):
            ends = {part: b[0] for _a, b, _ra, _rb, part in model3d.Model(kind, line, thumb, None, spread).parts()
                    if part.startswith(("finger", "toe"))}
            return np.array([ends[name] for name in sorted(ends)]) * (1 if thumb == "left" else -1)

        for kind in ("hand", "foot"):
            for thumb in ("left", "right"):
                self.assertTrue((np.diff(tips(kind, thumb, 1.8)) > np.diff(tips(kind, thumb, 0))).all(), (kind, thumb))

        mask = [{"points": [[60, 150], [240, 150]], "width": 150}]
        picture = np.full((300, 300, 3), 120, np.uint8)
        for part in ({"models": [{"kind": "hand", "line": line}]}, {"bones": [{"points": [[150, 250], [150, 120]], "width": 20}]}):
            first = job.build(picture, dict(part, mask=mask, paint="mend")).plan()[0]
            self.assertEqual((first.role, first.strength), ("whole", job.LEVELS["behind"]), "one picture: the part and what is behind it")
        self.assertGreater(job.LEVELS["behind"], job.LEVELS["erased"])

    def test_a_3d_hand_over_a_long_sleeve_takes_the_palm(self):
        """[FIX-100] A 3D hand laid from the cuff of a long sleeve came out grey as the sweater, as if gloved."""
        import numpy as np

        from nyxdiffusion.tools.anatomy import model3d

        skins = {"light": (240, 200, 188), "dark": (110, 70, 52), "tan": (198, 142, 112)}
        grey, leaves = (184, 188, 204), (235, 150, 12)

        def drawn(wrist, palm):
            picture = np.full((320, 300, 3), leaves, np.uint8)
            picture[60:250, 90:210] = palm
            picture[235:] = wrist
            whole = np.zeros((320, 300), bool)
            whole[40:280, 60:240] = True
            hand = model3d.hand_from_dict({"kind": "hand", "line": [[150, 255], [150, 70]], "thumb": "left", "pose": "open"})
            out, made = model3d.draft(picture, [hand], whole)
            tone = np.median(out[made["silhouette"]], axis=0)
            return tone / tone.sum()

        def near(tone, color):
            return float(np.abs(tone - np.array(color) / sum(color)).max()) < 0.02

        for name, skin in skins.items():
            with self.subTest(name):
                self.assertTrue(near(drawn(grey, skin), skin), "the sleeve at the wrist, the skin in the palm")
                self.assertTrue(near(drawn(skin, leaves), skin), "no hand there yet: the arm tells")
        self.assertTrue(near(drawn(grey, (60, 70, 160)), grey), "a glove is no skin: as before, the wrist")

    def test_under_a_3d_hand_the_old_hand_goes_and_what_is_beside_it_stays(self):
        """[FIX-103] The page paints the whole place of a hand, a box: the sleeve and the leaves in it were erased too, and
        Anima made a second hand, a bag or a lantern of the blot that was left."""
        import cv2
        import numpy as np

        from nyxdiffusion.tools.anatomy import job, web

        leaves = np.kron(np.random.default_rng(3).integers(40, 120, (80, 75, 1), np.uint8), np.ones((4, 4, 1), np.uint8)) * np.array([2, 1, 0], np.uint8)
        place = {"points": [[110, 150], [190, 150]], "width": 200, "found": True}
        hand = {"kind": "hand", "line": [[190, 262], [215, 110]], "thumb": "left", "pose": "open"}
        fan = [{"points": [[x, 165], [x + lean, 90]], "width": 16, "preset": "finger"} for x, lean in ((125, -15), (145, -5), (165, 5), (185, 15))]

        def drawn(skin, *strokes, **parts):
            picture = leaves.copy()
            cv2.rectangle(picture, (100, 240), (200, 319), (188, 190, 204), -1)  # the sleeve
            old = np.zeros(picture.shape[:2], np.uint8)
            cv2.circle(old, (150, 190), 42, 1, -1)
            for x, y in ((90, 130), (125, 85), (150, 75), (175, 85)):
                cv2.line(old, (150, 180), (x, y), 1, 14)
            picture[old > 0] = (40, 20, 30)
            picture[cv2.erode(old, np.ones((5, 5), np.uint8)) > 0] = skin
            made = job.build(picture, web.clean_job(dict({"mask": list(strokes), "paint": "mend"}, **(parts or {"models": [hand]}))))
            return picture, old > 0, made

        # [FIX-104] Bones over the old hand too: a grey thing came beside it, of the sleeve that was erased with it.
        for skin, parts in ((skin, parts) for skin in ((240, 200, 188), (198, 142, 112), (110, 70, 52)) for parts in ({"models": [hand]}, {"bones": fan})):
            with self.subTest(skin, parts=list(parts)):
                picture, old, made = drawn(skin, place, **parts)
                room = job.paint_mask(picture.shape, [place])
                self.assertTrue(made.mask[old & room].all(), "the whole of the old hand is taken away, its outline too")
                self.assertLess(made.mask.sum(), 0.6 * room.sum())
                left = room & ~made.mask & (made.levels <= 0.02)
                self.assertGreater(left.sum(), 0.2 * room.sum())
                self.assertTrue((made.draft[left] == picture[left]).all(), "the leaves and the sleeve are the picture's own")
        # What the user painted is taken whole, and so is a place where no hand is told by its color.
        mine = {"points": [[60, 60], [90, 60]], "width": 30}
        picture, _, made = drawn((240, 200, 188), mine, place)
        self.assertTrue(made.mask[job.paint_mask(picture.shape, [mine])].all())
        picture, _, made = drawn((240, 200, 188), dict(place, found=False))
        self.assertTrue((made.mask == job.paint_mask(picture.shape, [place])).all())
        bare = job.build(leaves, web.clean_job({"mask": [place], "paint": "mend", "models": [dict(hand, line=[[20, 300], [20, 200]])], "look": {"color": [240, 200, 188]}}))
        self.assertTrue((bare.mask == job.paint_mask(leaves.shape, [place])).all())

    def test_a_drawn_hand_gets_the_skin_and_the_run_a_background_with_texture(self):
        """[FIX-071] With the wrist painted over the 3D hand came out in the color of the sleeve; the room around it was a smooth blot."""
        import numpy as np

        from nyxdiffusion.tools.anatomy import job
        from nyxdiffusion.tools.anatomy.patch import patch_fill

        picture = np.full((320, 300, 3), (60, 120, 60), np.uint8)
        picture[60:, 120:180] = (214, 160, 128)
        picture[270:, 60:240] = (200, 210, 220)
        made = job.build(picture, {"mask": [{"points": [[150, 85], [150, 227]], "width": 90}], "paint": "mend",
                                   "models": [{"kind": "hand", "line": [[150, 260], [150, 90]]}]})
        shown = made.draft[170:200, 140:160].astype(float).mean(axis=(0, 1))
        self.assertGreater(shown[0], shown[1] + 20)

        leaves = np.kron(np.random.default_rng(3).integers(60, 200, (75, 75, 3), np.uint8), np.ones((4, 4, 1), np.uint8))
        hole = np.zeros((300, 300), bool)
        hole[110:190, 80:220] = True
        filled = patch_fill(leaves, hole)
        self.assertGreater(filled[130:170, 110:190].std(), 0.7 * leaves[130:170, 110:190].std())
        self.assertTrue((filled[~hole] == leaves[~hole]).all())


class RepairCheckpointTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.asked, self.beside = [], []
        test = self

        class Host(FakeHost):
            defaults = {"fake-b": {"family": "klein", "steps": 4, "cfg": 1.0, "sampler": "res_multistep", "scheduler": "simple"}}
            ways = {"fake-a": ("control", ""), "fake-b": ("", "Not with this one.")}

            def model_defaults(self):
                return self.defaults

            def fit_way(self, model):
                return self.ways[model]

            @contextmanager
            def aside(self):
                test.beside.append("in")
                try:
                    yield
                finally:
                    test.beside.append("out")

            def repaint(self, image, mask, params, how):
                test.asked.append((dict(params), dict(how), list(test.beside)))
                return FakeHost.repaint(self, image, mask, params, how)

        self.works = Works(Host(), self.root)
        self.picture = self.works.library.add(Image.new("RGB", (256, 256), (90, 120, 160)), dict(OWN), "s1")["id"]

    def repair(self, **body):
        status, answer = self.works.answer_repaint(dict({"id": self.picture, "strokes": STROKE, "prompt": "a tree", "count": 1, "seed": 3}, **body))
        self.assertEqual(status, 200, answer)
        job = self.works.queue.get(answer["job"]["id"])
        end = time.time() + 10
        while job.state not in ("done", "error", "stopped") and time.time() < end:
            time.sleep(0.02)
        self.assertEqual(job.state, "done", job.error)
        return job, self.works.library.get(job.pictures[0])["params"]

    def test_the_repair_is_drawn_with_the_chosen_one_and_its_own_settings(self):
        """[FIX-064] A picture of a checkpoint weak at hands could be repaired only by that same checkpoint."""
        job, kept = self.repair(model="fake-b")
        params, how, beside = self.asked[0]
        self.assertEqual([params.get(key) for key in ("model", "steps", "cfg", "sampler", "scheduler")], ["fake-b", 4, 1.0, "res_multistep", "simple"])
        self.assertEqual((params["negative"], how["prompt"]), ("lowres", "a tree"))
        self.assertFalse(params.get("vae") or params.get("clipSkip"))
        self.assertEqual((beside, self.beside), (["in"], ["in", "out"]))   # it does not become the one in use
        # The version says what it was drawn with, and is still a picture of its own checkpoint.
        self.assertEqual([kept["repaint"].get(key) for key in ("model", "steps", "cfg", "sampler", "scheduler")], ["fake-b", 4, 1.0, "res_multistep", "simple"])
        self.assertEqual([kept.get(key) for key in ("model", "steps", "cfg", "sampler", "vae")], ["fake-a", 41, 9.5, "euler", "old.vae"])
        self.assertIn("Model: fake-a", describe(kept, (256, 256)))
        self.assertIn("Inpaint checkpoint: fake-b", describe(kept, (256, 256)))

    def test_a_hand_is_shown_with_more_of_the_picture_around_it(self):
        """[FIX-080] With little around it the model drew a small person in place of a hand, or a hand of another color."""
        _, kept = self.repair(hand=True)
        self.assertEqual((self.asked[-1][1].get("padding"), kept["repaint"].get("padding")), (49, 49))  # 192 of a picture of 1024
        for other in ({}, {"hand": "yes"}, {"hand": True, "take": True}):
            self.repair(**other)
            self.assertNotEqual(self.asked[-1][1].get("padding"), 49, other)

        # The same room in Anatomy, for this run alone: it is not one of the settings kept.
        import numpy as np

        from nyxdiffusion.tools.anatomy import web as anatomy
        from nyxdiffusion.tools.anatomy.passes import context_padding, hand_room

        seen = []

        class Tool(anatomy.Host):
            def can_inpaint(self):
                return True

            def inpaint(self, image, area, prompt, negative, strength, seed, model, guide=None):
                seen.append((model["padding"], context_padding(area, hand_room(area.shape, 48)), context_padding(area, 48)))
                return image

        session = anatomy.Session(Image.fromarray(np.full((1024, 1024, 3), 120, np.uint8)))
        with anatomy._lock:
            anatomy._sessions[session.id] = session
        self.addCleanup(anatomy._sessions.pop, session.id, None)
        stroke = [{"points": [[400, 400], [700, 400]], "width": 200}]
        for hand in (True, False):
            status, answer = anatomy.answer_run({"session": session.id, "job": {"mask": stroke, "paint": "mend"}, "model": {"prompt": "a hand", "count": 1, "hand": hand}}, Tool())
            self.assertEqual(status, 200, answer)
            end = time.time() + 20
            while not session.run.done and time.time() < end:
                time.sleep(0.02)
            self.assertIsNone(session.run.error)
        self.assertEqual([padding for padding, _, _ in seen], [195, 48])
        self.assertNotIn("hand", anatomy.clean_model({"hand": True}))

    def test_the_picture_s_own_is_as_before(self):
        for body in ({}, {"model": ""}, {"model": None}, {"model": "fake-a"}):
            _, kept = self.repair(**body)
            params = self.asked[-1][0]
            self.assertEqual([params.get(key) for key in ("model", "steps", "cfg", "vae")], ["fake-a", 41, 9.5, "old.vae"], body)
            self.assertNotIn("model", kept["repaint"], body)
            self.assertNotIn("Inpaint checkpoint", describe(kept, (256, 256)))
        self.assertEqual(self.beside, [])

    def test_one_that_is_not_here_is_refused_by_name(self):
        status, answer = self.works.answer_repaint({"id": self.picture, "strokes": STROKE, "prompt": "a tree", "model": "folder/gone.safetensors"})
        self.assertEqual(status, 400)
        self.assertIn("gone", answer["error"])
        self.assertEqual(self.asked, [])

    def test_fitting_is_asked_of_the_chosen_one(self):
        answer = self.works.answer_repaint({"id": self.picture, "strokes": STROKE, "prompt": "a tree", "inpaint": True, "model": "fake-b"})
        self.assertEqual(answer, (400, {"error": "Not with this one."}))

    def test_loras_of_the_picture_stay_out_of_another_kind_and_are_named(self):
        job, kept = self.repair(model="fake-b", loras=True)
        self.assertEqual(self.asked[-1][1]["prompt"], "a tree") if job.notes.get("loras_other") else self.assertIn("example_style", self.asked[-1][1]["prompt"])
        kinds = {"fake-a": "SDXL", "fake-b": "klein"}
        self.works._made_for = lambda name: kinds.get(name, "")
        job, kept = self.repair(model="fake-b", loras=True)
        self.assertEqual((self.asked[-1][1]["prompt"], job.notes.get("loras_other"), "loras" in kept["repaint"]), ("a tree", ["example_style"], False))
        kinds["fake-b"] = "SDXL"
        job, kept = self.repair(model="fake-b", loras=True)
        self.assertEqual((self.asked[-1][1]["prompt"], job.notes.get("loras_other")), ("a tree, <lora:example_style:0.8>", None))

    def test_anatomy_draws_with_the_picture_s_checkpoint_or_the_chosen_one(self):
        """[FIX-066] Anatomy drew with whichever checkpoint was used last, with one schedule for every family."""
        given = self.works.repair_params
        own = given({"picture": self.picture})
        self.assertEqual(own, {"model": "fake-a", "lent": False, "scheduler": "karras", "vae": "old.vae", "clipSkip": 2})
        self.assertEqual(given({"picture": self.picture, "checkpoint": "fake-a"}), own)
        self.assertEqual(given({"picture": self.picture, "checkpoint": "fake-b"}), {"model": "fake-b", "lent": True, "scheduler": "simple"})
        self.assertIn("gone", given({"picture": self.picture, "checkpoint": "gone.safetensors"})["refused"])
        self.assertEqual(given({"picture": "nope"}), {})
        # The tool hands it to the pass, and does not keep it among its settings.
        from nyxdiffusion.web import attach_anatomy
        anatomy = attach_anatomy(self.root, given)
        self.addCleanup(attach_anatomy, self.root)
        self.assertEqual(anatomy.clean_model({"picture": self.picture, "checkpoint": "fake-b", "steps": 4})["params"]["model"], "fake-b")
        self.assertNotIn("params", anatomy.clean_model({"steps": 4}))
        # The LoRAs of the picture go on, unless switched off or the checkpoint is of another kind.
        self.works.host.loras = lambda: ["example_style"]
        kinds = {"fake-a": "SDXL 1.0", "fake-b": "Flux.2 Klein"}
        self.works._made_for = lambda name: kinds.get(name, "")
        tag = "<lora:example_style:0.8>"

        def words(**more):
            made = anatomy.clean_model(dict({"picture": self.picture, "prompt": "a hand", "loras": True}, **more))
            return made["prompt"], made["background"], made["params"].get("loras", "")
        self.assertEqual(words(), ("a hand", "", tag))
        self.assertEqual(words(loras=False), ("a hand", "", ""))
        self.assertEqual(words(checkpoint="fake-b"), ("a hand", "", ""))

    def test_a_hand_on_anima_is_made_to_fit_in_anatomy(self):
        """[FIX-102] Anima painted a background of its own behind a hand, which ended in an edge: the turns of `Fit what
        is around` were not there in Anatomy."""
        import numpy as np

        from nyxdiffusion import around, comfy
        from nyxdiffusion.tools.anatomy import web as anatomy

        seen = []

        class Engine(comfy.ComfyHost):
            kind = "anima"

            def __init__(self):
                pass

            def family(self, name):
                return self.kind

            def _checkpoint_for(self, name):
                return name or "a"

            def _settings(self, *given):
                return {"steps": 4}

            def _check_sampling(self, *given):
                pass

            def _for_pass(self, params):
                pass

            def _turbo_sheet_for(self, *given):
                return None

            def _run(self, work):
                return work()

            def _masked(self, image, *given, **more):
                seen.append((more["turns"], given[5].get("sampling")))
                return image

        engine = Engine()
        session = anatomy.Session(Image.fromarray(np.full((512, 512, 3), 120, np.uint8)))
        with anatomy._lock:
            anatomy._sessions[session.id] = session
        self.addCleanup(anatomy._sessions.pop, session.id, None)
        cache = sorted(comfy.sampling.CACHES)[0]
        given = anatomy.clean_model

        def run(kind, **model):
            engine.kind = kind
            tool = engine.anatomy()
            own = tool.inpaint
            tool.inpaint = lambda *all, **more: own(*(all[:6] + (dict(all[6], params={"sampling": {cache: {}, "other": {}}}),)), **more)
            status, answer = anatomy.answer_run({"session": session.id, "job": {"mask": [{"points": [[200, 200], [300, 200]], "width": 90}], "paint": "mend"},
                                                 "model": dict({"prompt": "a hand", "count": 1}, **model)}, tool)
            self.assertEqual(status, 200, answer)
            end = time.time() + 20
            while not session.run.done and time.time() < end:
                time.sleep(0.02)
            self.assertIsNone(session.run.error)
            return seen[-1]
        self.assertEqual(run("anima", fit=True), (around.TURNS["anima"], {"other": {}}))
        # Not asked for, or another family: as before, with all that was asked of the sampling.
        for kind, model in (("anima", {}), ("anima", {"fit": "yes"}), ("krea2", {"fit": True}), (None, {"fit": True})):
            self.assertEqual(run(kind, **model), (0, {cache: {}, "other": {}}), (kind, model))
        self.assertNotIn("fit", given({"fit": True}))

    def test_the_loras_go_once_on_a_drawn_hand_over_a_painted_place(self):
        """[FIX-073] A 3D hand laid over a painted place: the LoRAs of the picture stood twice in the words, at twice
        their weight, and stand-in words of a background came in with them."""
        from nyxdiffusion.tools.anatomy import job, passes
        from nyxdiffusion.web import attach_anatomy
        import numpy as np

        anatomy = attach_anatomy(self.root, self.works.repair_params)
        self.addCleanup(attach_anatomy, self.root)
        self.works.host.loras = lambda: ["example_style"]
        picture = np.full((320, 300, 3), 120, np.uint8)
        build = job.build(picture, {"mask": [{"points": [[150, 85], [150, 227]], "width": 90}], "paint": "mend",
                                    "models": [{"kind": "hand", "line": [[150, 260], [150, 90]]}]})

        def drawn(**more):
            model = anatomy.clean_model(dict({"picture": self.picture, "prompt": "a hand", "loras": True}, **more))
            seen = []

            def inpaint(image, area, prompt, *rest, **named):
                seen.append(comfy.with_loras_of(prompt, model["params"]))
                return image
            job.run(picture, build, inpaint, count=1, seed=1, prompt=model["prompt"], background=model["background"], negative="")
            return seen
        from nyxdiffusion import comfy
        self.assertEqual([one.role for one in build.plan()], ["whole"])
        self.assertEqual(drawn(), ["a hand, <lora:example_style:0.8>"])
        self.assertEqual(drawn(background="a wall"), ["a hand, a wall, <lora:example_style:0.8>"])
        self.assertEqual(drawn(prompt="a hand <lora:example_style:0.5>"), ["a hand <lora:example_style:0.5>"])
        self.assertNotIn(passes.PLAIN_BACKGROUND, " ".join(drawn()))

    def test_the_engine_puts_them_on(self):
        """[FIX-073] the pass itself takes them from what the tool hands over, with the picture's sampling options."""
        import numpy as np
        from nyxdiffusion import comfy

        host, seen = comfy.ComfyHost(), []
        host._run = lambda work: work()
        host._checkpoint_for = lambda name=None: name or "x"
        host._settings = lambda *given: {}
        host._check_sampling = lambda request: seen.append(request["prompt"])
        host._for_pass = lambda params: None
        host._masked = lambda image, area, prompt, negative, strength, seed, settings, *rest, **more: seen.append((prompt, settings.get("sampling")))
        params = {"model": "x", "loras": "<lora:a:0.8>", "sampling": {"freeu": {"b1": 1.1}}}
        host.anatomy().inpaint(np.zeros((8, 8, 3), np.uint8), None, "a hand", "", 0.5, 1, {"params": params, "resolution": 512, "padding": 8, "blur": 4})
        self.assertEqual(seen, ["a hand, <lora:a:0.8>", ("a hand, <lora:a:0.8>", params["sampling"])])

    def test_a_level_of_the_old_erasing_is_not_carried_over(self):
        """[FIX-074] "Large area: erase fully" of 0.1.2 stayed in the settings: what was filled in was drawn over from nothing."""
        import json
        from nyxdiffusion.web import attach_anatomy

        anatomy = attach_anatomy(self.root)
        for levels, wanted in (({"erased": 1.0, "drawn": 0.4}, 0.3), ({"erased": 0.9}, 0.3), ({"erased": 1.0, "mended": 0.75}, 1.0), ({}, 0.3)):
            Path(anatomy.SETTINGS_FILE).write_text(json.dumps({"levels": levels}), encoding="utf-8")
            loaded = anatomy.load_settings()["levels"]
            self.assertEqual(loaded["erased"], wanted, levels)
            self.assertEqual(loaded["drawn"], levels.get("drawn", 0.5))

    def test_the_steps_and_cfg_of_the_page_reach_the_pass(self):
        """[FIX-075] The page offers 1 to 150 steps and CFG 1 to 30; the tool made 4 of 2 steps and 15 of CFG 20 without a word."""
        from nyxdiffusion.web import attach_anatomy

        anatomy = attach_anatomy(self.root)
        for steps, cfg in ((2, 1.0), (150, 30.0), (28, 0.5)):
            made = anatomy.clean_model({"steps": steps, "cfg": cfg})
            self.assertEqual((made["steps"], made["cfg"]), (steps, cfg))

    def test_passes_over_passes_do_not_darken(self):
        """[FIX-095] What the model gave was cut to 8 bits, not rounded: half a level darker with each pass,
        and the soft edge of a mended place darker where nothing had changed at all."""
        import types
        from unittest import mock

        import numpy as np
        import torch

        from nyxdiffusion import comfy
        from nyxdiffusion.tools.anatomy import passes

        rng = np.random.RandomState(1)
        first = rng.randint(20, 236, size=(64, 64, 3)).astype(np.uint8)

        def model(image):
            """A model that changes nothing but by a part of a level either way."""
            exact = np.asarray(image).astype(np.float32) + rng.uniform(-0.45, 0.45, size=(64, 64, 3)).astype(np.float32)
            return torch.from_numpy(exact / 255.0)[None]

        vae = types.SimpleNamespace(decode=model)
        upscaler = types.SimpleNamespace(ImageUpscaleWithModel=None, UpscaleModelLoader=None)
        with mock.patch.dict(sys.modules, {"comfy_extras": types.ModuleType("comfy_extras"), "comfy_extras.nodes_upscale_model": upscaler}), \
                mock.patch.dict(comfy._UPSCALER, {"name": "x.pth", "model": None}), \
                mock.patch.object(comfy, "_upscale_half", lambda _model, pixels: model(pixels[0].numpy() * 255.0)):
            for name, run in (("decoded", lambda image: comfy.ComfyHost._picture(vae, image)),
                              ("enlarged", lambda image: comfy.ComfyHost._larger(image, 64, 64, "x.pth"))):
                image = Image.fromarray(first)
                for _ in range(8):
                    image = run(image)
                with self.subTest(name):
                    self.assertTrue(np.array_equal(np.asarray(image), first))
        # The VAE of Qwen Image and Anima is half a level too bright by itself: cut, it comes out even.
        wan = type("WanVAE", (), {"__module__": "comfy.ldm.wan.vae"})()
        bright = types.SimpleNamespace(first_stage_model=wan, decode=lambda image: model(image) + 0.5 / 255.0)
        image = Image.fromarray(first)
        for _ in range(8):
            image = comfy.ComfyHost._picture(bright, image)
        self.assertTrue(np.array_equal(np.asarray(image), first))
        area = np.zeros((64, 64), bool)
        area[20:44, 20:44] = True
        made = first
        for _ in range(8):
            made = passes.paste(made, made, area, (0, 0, 64, 64), 6.0)
        self.assertTrue(np.array_equal(made, first))

    def test_two_repairs_at_once_leave_the_checkpoint_in_use(self):
        """[MODEL-248] Two repairs with checkpoints of their own at once: the one chosen in Generate was lost."""
        from nyxdiffusion import comfy

        host = comfy.ComfyHost()
        host.models = lambda: ["first", "mine", "a", "b"]
        host._checkpoint = "mine"
        one, two = host.aside(), host.aside()
        one.__enter__()
        host._checkpoint = "a"
        two.__enter__()
        host._checkpoint = "b"
        self.assertEqual(host.model(), "mine")
        one.__exit__(None, None, None)
        self.assertEqual(host.model(), "mine")
        two.__exit__(None, None, None)
        self.assertEqual((host.model(), host._checkpoint, host._aside), ("mine", "mine", None))
        with host.aside():
            host._checkpoint = "a"
            with host.aside():
                host._checkpoint = "b"
            self.assertEqual(host.model(), "mine")
        self.assertEqual(host.model(), "mine")

    def test_a_version_of_anatomy_says_its_checkpoint(self):
        """[FIX-066] and the version kept says so."""
        def keep(**more):
            made = self.works.answer_keep(dict({"session": "s", "id": self.picture, "tool": "anatomy"}, **more), lambda session: Image.new("RGB", (256, 256)))
            return made[1]["picture"]["params"]
        kept = keep(model="fake-b")
        self.assertEqual((kept["repair"], kept["model"], kept["steps"]), ({"model": "fake-b"}, "fake-a", 41))
        self.assertIn("Anatomy checkpoint: fake-b", describe(kept, (256, 256)))
        for more in ({}, {"model": "fake-a"}):
            self.assertNotIn("repair", keep(**more))


if __name__ == "__main__":
    unittest.main()
