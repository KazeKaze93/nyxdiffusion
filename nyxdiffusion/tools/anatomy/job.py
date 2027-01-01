"""Everything the user set up in the editor, turned into what the model pass needs.

The editor sends a plain description (a dict, as JSON):

    {
      "mask":    [{"points": [[x, y], ...], "width": 30, "erase": false}, ...],
      "paint":   "mend",
      "bones":   [{"points": [[x, y], ...], "width": 22, "preset": "finger"}, ...],
      "creases": [{"points": [[x, y], ...], "width": 22}, ...],
      "donors":  [{"source": [[x, y], ...], "from": [[x, y], [x, y]],
                   "to": [[x, y], [x, y]], "mirror": false}, ...],
      "eyes":    [{"inner": [x, y], "outer": [x, y], "iris": [x, y], "radius": 12,
                   "redraw": true, "cover": 0.45, "lower": 0.25}, ...],
      "gaze":    [0, 0],
      "mouths":  [{"left": [x, y], "right": [x, y], "upper": [x, y], "lower": [x, y],
                   "top": 0.45, "bottom": 0, "gaps": 0}, ...],
      "models":  [{"kind": "hand", "line": [[x, y], [x, y]], "thumb": "left", "pose": "open",
                   "curl": [0, 0, 0, 0, 0], "spread": 1, "yaw": 0, "pitch": 0}, ...],
      "guide":   {"kind": "depth", "weight": 0.6, "end": 0.6, "model": ""},
      "look":    {"outline": 0, "shading": 0.6, "surface": 0.5, "depth": 0.5, "lash": 0.3,
                  "color": null},
      "levels":  {"drawn": 0.5, "erased": 0.3, "behind": 0.6, "mended": 0.75, "split": 0.45, "copy": 0.35,
                  "edge": 0.45, "eye": 0.5, "teeth": 0.45}
    }

mask     brush strokes over the bad area; an "erase" stroke takes a part away again
paint    what the mask means where nothing is drawn or copied into it: "mend" repaints what is
         there with the user's prompt, "erase" takes it away and paints the background. Under
         bones, a 3D hand or a copy the mask always makes room for them. A job without it was
         made before 0.3.0, when the mask alone always erased, and still does
bones    strokes from base to tip; the fingers are drawn along them
creases  dividing lines over fused fingers
donors   a good fragment outlined as a polygon ("source"), carried from the line "from"
         onto the line "to"
eyes     eyes set by their corners and iris. Those with "redraw" are drawn from the
         Template, in the colors of the first eye without it (the healthy one), or each in
         its own colors when every eye is redrawn. Two eyes are ranked by their symmetry
gaze     where the redrawn irises look, in iris radii (x, y), all moved together
mouths   open mouths set by their corners and a point on each lip's inner edge; their
         teeth are drawn from the Template
models   3D hands and feet (model3d.py), placed by a line from the wrist to the middle
         fingertip (heel to the second toe), posed, turned; drawn as the draft and, with a
         guide, as its depth, skeleton or outline
guide    a ControlNet guide drawn from the same marks (guide.py): depth, skeleton or
         outline; null or no "kind" for none. "model" names the host's ControlNet model

`build` gives the draft, the strength map, what was erased, and what Variants needs to
rank the results: tip count with bones, symmetry with two eyes, likeness of the copies
to their fragment with donors. It is all the host needs; nothing here knows about the host.
"""
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from . import bones as B
from . import donor as D
from . import eye as EY
from . import guide as GU
from . import model3d as M3
from . import passes as P
from . import split as SP
from . import teeth as TE
from . import variants as V
from .common import polygon_mask
from .erase import erase

# "erased" is over a fill, not over what was there: at 0.6 the model drew fingers back into it, at 0.9 bushes and lamps.
# "behind" is for bones or a 3D hand drawn over a painted place, both painted in one pass: at 0.5 the fill stayed
# there as a blot, at 0.7 the hand wandered off or grew a finger.
LEVELS = {"drawn": 0.5, "erased": 0.3, "behind": 0.6, "mended": 0.75, "split": 0.45, "copy": 0.35, "edge": 0.45,
          "eye": 0.5, "teeth": 0.45}
LOOK = {"outline": 0.0, "shading": 0.6, "surface": 0.5, "depth": 0.5, "lash": 0.3, "color": None}


def paint_mask(shape, strokes):
    # type: (Tuple[int, ...], Sequence[Dict]) -> np.ndarray
    """A bool mask from brush strokes, in order: a stroke with "erase" takes away."""
    canvas = np.zeros(shape[:2], np.uint8)
    for stroke in strokes or []:
        pts = np.round(np.asarray(stroke.get("points") or [], np.float64).reshape(-1, 2)).astype(np.int32)
        if not len(pts):
            continue
        width = int(max(1, round(float(stroke.get("width", 20)))))
        value = 0 if stroke.get("erase") else 1
        if len(pts) == 1:
            cv2.circle(canvas, tuple(int(v) for v in pts[0]), max(1, width // 2), value, -1, cv2.LINE_8)
        else:
            cv2.polylines(canvas, [pts], False, value, width, cv2.LINE_8)
            for p in (pts[0], pts[-1]):
                cv2.circle(canvas, tuple(int(v) for v in p), max(1, width // 2), value, -1, cv2.LINE_8)
    return canvas > 0


class Built(object):
    """What `build` gives.

    draft     RGB uint8: the picture with every tool applied, as the model gets it
    levels    float32 0..1: how strongly the model may repaint each pixel
    erased    bool: what was painted over (it gets a background pass first)
    mended    bool: what was painted over to be mended (it gets a pass with the user's prompt)
    together  bool: a part drawn over a painted place, and that place (one pass for both), or None
    mask      bool: the user's brushed area
    bones     the Bone objects (for counting tips)
    skin      the hand's color, or None without bones
    width     the median finger width, or None without bones
    eyes      the Eye objects as the variants should show them (redrawn ones with the
              gaze applied), for the symmetry check
    """

    def __init__(self, draft, levels, erased, mask, bones, skin, width, eyes=None, donors=None, guide=None,
                 models=None, mended=None, back=None, together=None):
        self.draft = draft
        self.levels = levels
        self.erased = erased
        self.mask = mask
        self.bones = bones
        self.skin = skin
        self.width = width
        self.eyes = eyes or []
        self.donors = donors or []  # (source mask, from line, to line, mirror)
        self.guide = guide  # a passes.Guide, or None
        self.models = models or []  # model3d.Model
        self.mended = mended
        self.back = back  # the strength of the pass over what was erased
        self.together = together

    def plan(self):
        return P.plan(self.levels, self.erased, guide=self.guide, mended=self.mended, back=self.back,
                      together=self.together)

    def counting(self, source):
        # type: (np.ndarray) -> Optional[Dict]
        """What Variants needs to rank results: by tip count when there are bones, by the
        likeness of the two eyes when there are two; None when there is nothing to judge."""
        # Tips are counted on fingers and toes; an arm or a leg has one end and no count.
        fingers = [b for b in self.bones if b.preset != "limb"]
        if not fingers:
            if len(self.eyes) == 2:
                return {"kind": "symmetry", "eyes": self.eyes}
            if self.donors:
                return {"kind": "likeness", "donors": self.donors}
            return None
        area = V.area_for(source.shape, fingers, self.mask if self.mask.any() else None)
        return {
            "kind": "tips",
            "area": area,
            "skin": self.skin,
            "width": float(np.median([b.width for b in fingers])),
            "expected": V.expected_tips(fingers, area),
            "anchors": [b.points[0] for b in fingers],
            "background": V.background_colors(source, area, self.skin, float(np.median([b.width for b in fingers]))),
        }


class Variant(object):
    """One result of a run: the image, its seed, and how it was judged: the tip count, or
    how unlike its two eyes are (0 for twins). `score` orders the variants, lowest first."""

    def __init__(self, image, seed, tips=None, score=0.0, asymmetry=None):
        self.image = image
        self.seed = seed
        self.tips = tips
        self.score = score
        self.asymmetry = asymmetry


def run(source, built, inpaint, count=4, seed=1, prompt="", background="", negative="", stop=None):
    """Run the planned passes `count` times, with seeds seed, seed + 1, ...

    inpaint(image, area, prompt, negative, strength, seed[, guide=Guide]) -> image is the
    host's masked inpaint: RGB uint8 in, RGB uint8 out, `area` a bool mask, "only masked"
    done by the host or with passes.crop / passes.paste. A pass with a guide passes it as
    the keyword `guide`. One pass's result is the next pass's input.
    `background` is the prompt of a background pass (what lies behind the erased place);
    empty gives it a plain "background, scenery" prompt. (The main prompt there drew what it
    names, a whole person, into the erased spot; no prompt at all drew skin-colored blobs.)
    stop() -> bool is asked between variants, to end a run early.

    Returns the variants, the best judged first (tip count, or eye symmetry); with nothing
    to judge, in seed order.
    """
    plan = built.plan()
    counting = built.counting(source)
    out = []  # type: List[Variant]
    for n in range(int(count)):
        if stop is not None and stop():
            break
        image = built.draft
        this_seed = int(seed) + n
        for one in plan:
            text = P.prompt_for(one, prompt, background)
            if one.guide is not None:
                image = inpaint(image, one.area, text, P.negative_for(one, negative), one.strength, this_seed,
                                guide=one.guide)
            else:
                image = inpaint(image, one.area, text, P.negative_for(one, negative), one.strength, this_seed)
        variant = Variant(image, this_seed)
        if counting is not None and counting["kind"] == "symmetry":
            variant.asymmetry = EY.asymmetry(image, counting["eyes"][0], counting["eyes"][1])
            variant.score = variant.asymmetry
        elif counting is not None and counting["kind"] == "likeness":
            # How unlike the copies are to their fragments, on the average.
            variant.asymmetry = float(np.mean([D.unlikeness(image, *one) for one in counting["donors"]]))
            variant.score = variant.asymmetry
        elif counting is not None:
            found, _ = V.tips(image, counting["area"], counting["skin"], counting["width"],
                              background=counting["background"], anchors=counting["anchors"])
            variant.tips = len(found)
            variant.score = V.score(len(found), counting["expected"])
        out.append(variant)
    return sorted(out, key=lambda v: (v.score, v.seed))


def _bones(job):
    out = []
    for item in job.get("bones") or []:
        pts = item.get("points") or []
        if len(pts) < 2:
            continue
        out.append(B.Bone(pts, float(item.get("width", 20)), item.get("taper"), item.get("preset", "finger")))
    return out


def _creases(job):
    return [SP.Crease(c["points"], float(c.get("width", 20))) for c in job.get("creases") or []
            if len(c.get("points") or []) >= 2]


def _eyes(job):
    out = []
    for item in job.get("eyes") or []:
        try:
            eye = EY.Eye(item["inner"], item["outer"], item["iris"], float(item["radius"]),
                         float(item.get("cover", 0.45)), float(item.get("lower", 0.25)))
            eye.frame()
        except (KeyError, TypeError, ValueError):
            continue
        out.append((eye, bool(item.get("redraw", True))))
    return out


def _models(job):
    out = []
    for item in job.get("models") or []:
        try:
            out.append(M3.hand_from_dict(item))
        except (KeyError, TypeError, ValueError):
            continue
    return out


def _mouths(job):
    out = []
    for item in job.get("mouths") or []:
        try:
            mouth = TE.Mouth(item["left"], item["right"], item["upper"], item["lower"],
                             float(item.get("top", 0.45)), float(item.get("bottom", 0.0)), int(item.get("gaps", 0)))
            mouth.frame()
        except (KeyError, TypeError, ValueError):
            continue
        out.append(mouth)
    return out


def build(rgb, job):
    # type: (np.ndarray, Dict) -> Built
    look = dict(LOOK)
    look.update(job.get("look") or {})
    levels_of = dict(LEVELS)
    levels_of.update(job.get("levels") or {})
    color = tuple(int(v) for v in look["color"]) if look.get("color") else None

    shape = rgb.shape
    mask = paint_mask(shape, job.get("mask"))
    bones = _bones(job)
    creases = _creases(job)
    maps = []  # type: List[np.ndarray]
    image = rgb
    skin = None
    width = None
    models = _models(job)
    copies = [d for d in job.get("donors") or []
              if len(d.get("source") or []) >= 3 and len(d.get("from") or []) >= 2 and len(d.get("to") or []) >= 2]
    found = [stroke for stroke in job.get("mask") or [] if stroke.get("found")]
    if found and (models or any(bone.preset == "finger" for bone in bones)):
        # The place of a hand, painted whole by the page: under a drawn one the old hand goes, what is beside it stays.
        own = paint_mask(shape, [stroke for stroke in job["mask"] if not stroke.get("found")])
        place = paint_mask(shape, found) & mask
        color = color or tuple(int(v) for v in M3.skin_of_hand(rgb, models, place, mask, bones))
        mask = own | M3.old_hand(rgb, place, color)
    # Painted over with nothing to put there: what is there is mended, unless erasing was chosen.
    mend = job.get("paint") == "mend" and not (bones or models or copies)
    mended = mask.copy() if mend else np.zeros(shape[:2], bool)
    # A part drawn over a painted place is painted together with what is behind it. (A copy is not: it is
    # to stay as like its fragment as it can.)
    one = bool(mask.any() and (bones or models) and not copies)
    back = levels_of["behind" if one else "erased"]
    drawn = back if one else levels_of["drawn"]

    if bones:
        skin = tuple(int(v) for v in (color or B.hand_color(rgb, bones, mask if mask.any() else None)))
        width = float(np.median([b.width for b in bones]))
        # The old fingers make room for the new ones; the hand they grow out of stays, and is
        # only repainted with them, as lightly.
        palm = mask & B.palm_area(shape, bones)
        room = (mask & ~palm) if (mask & ~palm).any() else None
        image = B.draft(rgb, bones, room, color=skin, outline=float(look["outline"]),
                        shading=float(look["shading"]), surface=float(look["surface"]))
        maps.append(B.strength_map(shape, bones, room, drawn, back))
        level = np.zeros(shape[:2], np.float32)
        level[palm] = drawn
        maps.append(level)
        erased = B.erased_area(shape, bones, room) & ~palm
    elif mask.any() and not models and not mend:
        # Erase alone: the brushed area is painted over and handed to a background pass.
        image = erase(rgb, mask)
        level = np.zeros(shape[:2], np.float32)
        level[mask] = back
        maps.append(level)
        erased = mask.copy()
    else:
        erased = np.zeros(shape[:2], bool)

    rendered = None
    if models:
        use_mask = mask if mask.any() else None
        if bones:
            use_mask = None  # the bones' pass painted the mask over already
        image, rendered = M3.draft(image, models, use_mask, color, float(look["outline"]))
        width3d = float(np.median([m.width() for m in models]))
        r3 = int(max(2, round(0.35 * width3d)))
        near = cv2.dilate(rendered["silhouette"].astype(np.uint8),
                          cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r3 + 1,) * 2)) > 0
        level = np.zeros(shape[:2], np.float32)
        if mask.any() and not bones:
            level[mask] = back
        level[near] = drawn
        maps.append(cv2.GaussianBlur(level, (0, 0), max(1.0, 0.15 * width3d)))
        if not bones:
            erased = (mask & ~near) if mask.any() else np.zeros(shape[:2], bool)
        else:
            erased &= ~near
    together = (P.combine(*maps) > 0.02) if one else None

    eyes = _eyes(job)
    drawn_eyes = [e for e, redraw in eyes if redraw]
    if drawn_eyes:
        gaze = job.get("gaze") or [0, 0]
        moved = EY.gaze(drawn_eyes, float(gaze[0]), float(gaze[1]))
        healthy = [e for e, redraw in eyes if not redraw]
        for one, before in zip(moved, drawn_eyes):
            # The colors of the healthy eye, or the eye's own, from the picture as it was.
            colors = EY.colors_of(rgb, healthy[0] if healthy else before)
            image = EY.draw(image, [one], colors, lash=float(look["lash"]), shading=float(look["shading"]))
        maps.append(EY.strength_map(shape, moved, levels_of["eye"]))
        erased &= ~EY.area(shape, moved)
        mended &= ~EY.area(shape, moved)
        eyes = [(m, True) for m in moved] + [(e, False) for e, redraw in eyes if not redraw]

    mouths = _mouths(job)
    if mouths:
        image = TE.draw(image, mouths, None, shading=float(look["shading"]))
        maps.append(TE.strength_map(shape, mouths, levels_of["teeth"]))
        erased &= ~TE.area(shape, mouths)
        mended &= ~TE.area(shape, mouths)

    donors = []
    for item in copies:
        source_mask = polygon_mask(shape, item["source"])
        donors.append((source_mask, item["from"], item["to"], bool(item.get("mirror"))))
        image, alpha = D.place(image, source_mask, item["from"], item["to"],
                               bool(item.get("mirror")), source_image=rgb)
        maps.append(D.strength_map(alpha, levels_of["copy"], levels_of["edge"]))
        erased &= alpha < 0.1  # a copy is the subject, not background

    if creases:
        image = SP.split(image, creases, depth=float(look["depth"]), outline=float(look["outline"]), skin=skin)
        maps.append(SP.strength_map(shape, creases, levels_of["split"]))
        for crease in creases:
            erased &= ~SP.area(shape, crease, 0.6)
            mended &= ~SP.area(shape, crease, 0.6)

    if mended.any():
        level = np.zeros(shape[:2], np.float32)
        level[mended] = levels_of["mended"]
        maps.append(level)

    if together is not None:
        for area in ([EY.area(shape, [e for e, redraw in eyes if redraw])] if drawn_eyes else []) + (
                [TE.area(shape, mouths)] if mouths else []) + [SP.area(shape, c, 0.6) for c in creases]:
            together &= ~area

    levels = P.combine(*maps) if maps else np.zeros(shape[:2], np.float32)
    guide = None
    wanted = job.get("guide") or {}
    if wanted.get("kind") in GU.KINDS:
        drawn_eyes_now = [e for e, redraw in eyes if redraw]
        use_mask = mask if mask.any() else None
        hand = GU.hand_mask(rgb, bones, use_mask) if (bones and wanted["kind"] == "depth") else None
        picture = GU.render(wanted["kind"], shape, bones, drawn_eyes_now, mouths, picture=rgb,
                            keep=levels > 0.02, hand=hand, models=models, rendered=rendered)
        if picture is not None:
            guide = P.Guide(picture, wanted["kind"], float(wanted.get("weight", 0.6)),
                            float(wanted.get("end", 0.6)), str(wanted.get("model") or ""))
    return Built(image, levels, erased, mask, bones, skin, width, [e for e, _ in eyes], donors, guide, models,
                 mended, back, together)
