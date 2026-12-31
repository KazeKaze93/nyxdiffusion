"""Ideogram 4: a second model for the pass without words, a schedule of its own, and the caption it reads.

Its guidance is made of two models: the one with the words, and one trained to draw without any ("unconditional"
in its name; the two files have the same tensors). So there is no negative prompt to give. The words are a JSON
caption: caption() makes one of a plain prompt, and one that is written by hand goes in as it is."""
import json
import math
import os
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from . import stages

FAMILY = "ideogram4"
# The families whose text encoder writes a caption of a prompt in plain words.
NEXT = "ideogram46"  # Ideogram 4.6: one model without CFG, which also changes a picture
CAPTIONED = (FAMILY, NEXT)
KEY = "sampler_calc_cond_batch_function"
# The last share of the noise is drawn with less guidance, as its template: 3 where the whole has 7.
LATE = (0.7, 3.0 / 7.0)


def is_second(name):
    # type: (str) -> bool
    """Whether a file of the family is the model for the pass without words, which its name alone says."""
    return "uncond" in os.path.basename(str(name).replace("\\", "/")).lower()


def second_for(name, files):
    # type: (str, Sequence[str]) -> Optional[str]
    """The model without words that goes with `name`: the one packed the same way when there are several."""
    def words(one):
        plain = os.path.splitext(os.path.basename(one.replace("\\", "/")).lower())
        return set(plain[0].replace("-", "_").split("_")) | {plain[1]}

    mine = words(name)
    found = sorted((one for one in files if is_second(one)), key=lambda one: (-len(words(one) & mine), one.lower()))
    return found[0] if found else None


def numbers(steps):
    # type: (int) -> Tuple[float, float]
    """(mean, spread) of the schedule for so many steps, as the three ways of its makers: 12, 20 and 48 steps."""
    return (0.5, 1.75) if steps <= 14 else (0.0, 1.5) if steps >= 40 else (0.0, 1.75)


def sigmas_46(asked, run, width, height, discard):
    # type: (int, int, int, int, bool) -> Any
    """The same for Ideogram 4.6, whose makers give one way for all steps."""
    return sigmas(asked, run, width, height, discard, (1.25, 2.25), 0.25)


def sigmas(asked, run, width, height, discard, given=None, share=0.5):
    # type: (int, int, int, int, bool, Optional[Tuple[float, float]], float) -> Any
    """The sigmas of a pass: the Ideogram4Scheduler node's for `asked` steps at the size drawn, the last `run` of
    them where a pass over an existing picture runs fewer; with Discard penultimate sigma as flux2_sigmas."""
    import torch
    from comfy_extras.nodes_ideogram4 import ideogram4_sigmas

    more = 1 if discard else 0
    mean, spread = given or numbers(int(asked))
    made = ideogram4_sigmas(max(1, int(asked)) + more, int(width), int(height), mean, spread, share)
    if run + more < len(made) - 1:
        made = made[-(run + more + 1):]
    if discard and len(made) > 2:
        made = torch.cat([made[:-2], made[-1:]])
    return made


class Second(object):
    """The model without words beside the one with them: loaded when a pass has a guidance, and asked in the
    negative's place. load(): its ModelPatcher."""

    def __init__(self, load):
        # type: (Callable[[], Any]) -> None
        self.load = load
        self.held = None  # type: Optional[Tuple[Any, Any, Any]]

    def __deepcopy__(self, memo):
        return self  # a clone of the model shares it

    def calc(self, args):
        import comfy.samplers

        conds, options = args["conds"], args["model_options"]
        if len(conds) != 2 or conds[1] is None or self.held is None:
            return comfy.samplers.calc_cond_batch(args["model"], conds, args["input"], args["sigma"], options)
        words = comfy.samplers.calc_cond_batch(args["model"], [conds[0], None], args["input"], args["sigma"], options)[0]
        inner, empty, patcher = self.held
        # Its own options: the patches of a pass (regions, a LoRA's steps) are the other model's.
        own = dict(patcher.model_options, transformer_options=dict(
            patcher.model_options.get("transformer_options") or {},
            sample_sigmas=(options.get("transformer_options") or {}).get("sample_sigmas")))
        return [words, comfy.samplers.calc_cond_batch(inner, [empty, None], args["input"], args["sigma"], own)[0]]

    def around(self, executor, noise, latent_image, sampler, sigmas, denoise_mask=None, callback=None, disable_pbar=False, seed=None, **named):
        """ComfyUI's OUTER_SAMPLE wrapper: the second model on the card for the run (as its DualModelGuider)."""
        import comfy.sampler_helpers
        import comfy.samplers

        def go():
            return executor(noise, latent_image, sampler, sigmas, denoise_mask, callback, disable_pbar, seed, **named)

        if math.isclose(float(executor.class_obj.cfg), 1.0):
            return go()
        patcher = self.load()
        conds = {"negative": comfy.sampler_helpers.convert_cond([[None, {}]])}
        inner, conds, loaded = comfy.sampler_helpers.prepare_sampling(patcher, noise.shape, conds, patcher.model_options)
        patcher.pre_run()
        try:
            device = patcher.load_device
            empty = comfy.samplers.process_conds(inner, noise.to(device), conds, device, None, None, seed)["negative"]
            self.held = (inner, empty, patcher)
            return go()
        finally:
            self.held = None
            patcher.cleanup()
            comfy.sampler_helpers.cleanup_models(conds, loaded)

    def apply(self, model):
        import comfy.patcher_extension

        patched = model.clone()
        patched.set_model_sampler_calc_cond_batch_function(self.calc)
        patched.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.OUTER_SAMPLE, "nyxdiffusion_second", self.around)
        patched.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.PREDICT_NOISE, "nyxdiffusion_late", late(
            float(patched.get_model_object("model_sampling").percent_to_sigma(LATE[0]))))
        return patched


def late(low):
    # type: (float) -> Callable[..., Any]
    """The guidance lowered in the last share of the noise (below the sigma `low`), never under 1."""
    def wrapper(executor, x, timestep, *args, **named):
        guider = executor.class_obj
        if float(timestep.flatten()[0]) > low or guider.cfg <= 1.0:
            return executor(x, timestep, *args, **named)
        asked = guider.cfg
        guider.cfg = max(1.0, asked * LATE[1])
        try:
            return executor(x, timestep, *args, **named)
        finally:
            guider.cfg = asked

    return wrapper


def is_caption(text):
    # type: (str) -> bool
    """Whether a prompt is one JSON object."""
    text = str(text or "").strip()
    if not (text.startswith("{") and text.endswith("}")):
        return False
    try:
        return isinstance(json.loads(text), dict)
    except ValueError:
        return False


def bare(text, below=True):
    # type: (str, bool) -> str
    """Words without their weights, "(cat:1.2)" as "cat": in a caption they would be lettering. Words with a weight
    below 0 are to be kept out of the picture: they go with it, or stay as written without `below`."""
    def word(found):
        words, weight = found.groups()
        # "(7:30)" and "(16:9)" are a time and a shape.
        if re.search(r"\d\s*$", words) and "." not in weight:
            return found.group(0)
        return words if not weight.startswith("-") else "" if below else found.group(0)

    before = None
    while text != before:
        before, text = text, re.sub(r"\(([^()]*):\s*(-?\d*\.?\d+)\s*\)", word, text)
    return text


# Of a region, left free on each side of its box. Boxes that touch split the picture into panels, and with 0.08 there
# were frames round them and people twice: tried on two seeds and a grid of four.
MARGIN = 0.03
# Three and more in a row with free space between them come out as so many framed panels, whatever the words say:
# there the boxes reach into one another by this share of a region.
REACH = 0.12


def boxes(shapes, family=FAMILY):
    # type: (Any, str) -> List[List[int]]
    """The box of each region, as captions give one: top, left, bottom, right in thousandths of the frame. `shapes`:
    a tensor (regions, height, width), true where the region is. One that is nowhere has the whole frame. For
    Ideogram 4.6 a box goes up to the edge of the frame, where it would paint the free space as a strip, and the cells
    of a grid reach into one another."""
    found, spans = [], []
    for shape in shapes:
        sides = []
        for along in (shape.any(1), shape.any(0)):
            places = along.nonzero().flatten().tolist() or [0, len(along) - 1]
            first, last = places[0] / float(len(along)), (places[-1] + 1) / float(len(along))
            sides.append((first, last))
        spans.append(sides)
    for sides in spans:
        box = []
        for axis in (0, 1):
            first, last = sides[axis]
            row = sum(1 for other in spans if other[1 - axis] == sides[1 - axis]) > 2 and last - first < 1
            grid = family == NEXT and all(end - start < 1 for start, end in sides)
            free = (last - first) * (-REACH if row or grid else MARGIN)
            low, high = (0.0 if family == NEXT and first <= 0 else free), (0.0 if family == NEXT and last >= 1 else free)
            box.append((max(0, int(round((first + low) * 1000))), min(1000, int(round((last - high) * 1000)))))
        found.append([box[0][0], box[1][0], box[0][1], box[1][1]])
    return found


def with_regions(words, caption, prompts, places):
    # type: (str, Optional[str], Sequence[str], Sequence[Sequence[int]]) -> str
    """The caption of a picture whose parts have words of their own: each an object with its box, as the models were
    taught to lay a picture out. Of `caption`, the one written of the prompt's `words`, the place and the lettering
    stay and its own guesses at the subjects do not; a caption the user wrote stays whole."""
    own = is_caption(words)
    made = json.loads(words) if own else json.loads(caption) if caption and is_caption(caption) else {}
    parts = made.get("compositional_deconstruction")
    parts = dict(parts) if isinstance(parts, dict) else {}
    kept = [one for one in parts.get("elements") or [] if own or (isinstance(one, dict) and one.get("type") == "text")] if isinstance(parts.get("elements"), list) else []
    mine = [{"type": "obj", "bbox": list(place), "desc": text.strip()} for text, place in zip(prompts, places) if text.strip()]
    if not own:
        made["high_level_description"] = words or ", ".join(one["desc"] for one in mine)
    made["compositional_deconstruction"] = dict(parts, background=parts.get("background") or ("" if own else words), elements=mine + kept)
    return json.dumps(made, ensure_ascii=False, separators=(",", ":"))


# What the text encoder, a model that can also write, is told to make of a prompt in plain words. The two models
# were taught on such captions alone: a short prompt as it is often gives their own grey "blocked" picture, a
# harmless one too.
ASKED_NEXT = """You turn a request for a picture into one JSON object, the caption an image model reads. Answer with the JSON alone, on one line:
{"high_level_description":"...","compositional_deconstruction":{"background":"...","elements":[{"type":"obj","desc":"..."},{"type":"text","text":"...","desc":"..."}]}}
high_level_description: one or two sentences with the medium or style (photograph, watercolor, anime drawing, poster), the subject and the mood.
background: the place, the light and the air, without the subjects.
elements: one entry for each subject or thing of its own, from the most important on: how it looks, what it does, where it stands in the frame. Lettering is an entry of type text: its exact characters in "text", in the language of the request, the font, color and place in "desc". No lettering that was not asked for.
Everything the request says stays, with its colors, numbers, names and style, and nothing is changed into something else. Add only what a picture needs and the request leaves open. Write the descriptions in English."""  # Ideogram 4.6 frames a picture well by itself
# Ideogram 4 without more draws its subjects small and far away, and photographs a cartoon.
ASKED = ASKED_NEXT.replace('"...","compositional', '"...","style_description":{"aesthetics":"...","lighting":"...","medium":"...","art_style":"..."},"compositional').replace(
    "subject and the mood.",
    "subject and the mood. It begins with the shot and the medium the request asks for; where it names no shot, one that shows the subject large, "
    "filling most of the frame (close-up, upper body or full-length, a wide view for a landscape).\n"
    "style_description: a few words each for mood and colors, light, medium and style, as the request has them.").replace(
    "where it stands in the frame.", "where it stands in the frame and how much of the frame it fills.")
# The same for a spot that is painted anew: the encoder sees the piece it is cut out with. Of twelve such spots, three
# pictures and two seeds, all came out with it and the box of the spot; by the words alone half were grey refusals, stray
# lettering or a thing cut out and pasted in, and with the rest of the scene among the elements it was drawn twice.
ASKED_SPOT = ASKED + """
Here a picture exists already and is shown to you. The request names what is to be added to it. Write the caption of the picture as it will be then.
What is seen now, the place, the people and the things, goes into background, as it is, with its light; medium, lighting and style are those of the picture. elements has one entry alone: the new thing, as a natural part of the scene, and how it stands to what is around it."""
MOST = 1500  # tokens of a caption
CHANGE = ("high_level_instruction", "content_change_instructions", "content_that_stay_the_same", "style_change_instructions", "style_that_stay_the_same")
SPOT_FROM = 0.7  # the strength from which a spot is drawn anew more than touched up
STYLE = ("aesthetics", "lighting", "medium", "art_style")


def read_caption(answer):
    # type: (str) -> Optional[str]
    """The caption in what the text encoder answered, with its parts in the order the models know; None without one."""
    start = str(answer or "").find("{")
    try:
        found = json.JSONDecoder().raw_decode(answer[start:])[0] if start >= 0 else None
    except ValueError:
        return None
    parts = found.get("compositional_deconstruction") if isinstance(found, dict) else None
    if not isinstance(parts, dict) or not isinstance(parts.get("elements"), list) or not found.get("high_level_description"):
        return None
    elements = [dict((key, one[key]) for key in ("type", "text", "desc") if isinstance(one.get(key), str))
                for one in parts["elements"] if isinstance(one, dict) and one.get("type") in ("obj", "text")]
    if not elements:
        return None
    made = {"high_level_description": str(found["high_level_description"])}  # type: Dict[str, Any]
    style = found.get("style_description")
    style = dict((key, style[key]) for key in STYLE if isinstance(style.get(key), str) and style[key].strip()) if isinstance(style, dict) else {}
    if style:
        made["style_description"] = style
    made["compositional_deconstruction"] = {"background": str(parts.get("background") or ""), "elements": elements}
    return json.dumps(made, ensure_ascii=False, separators=(",", ":"))


def in_spot(caption, box):
    # type: (Optional[str], Sequence[int]) -> Optional[str]
    """The caption of a picture with a spot painted anew: the new thing alone among its elements, and its lettering,
    with the box of the spot (top, left, bottom, right in thousandths)."""
    if caption is None:
        return None
    made = json.loads(caption)
    parts = made["compositional_deconstruction"]
    kept = [one for place, one in enumerate(parts["elements"]) if not place or one["type"] == "text"]
    parts["elements"] = [dict({"type": one["type"], "bbox": [int(side) for side in box]}, **one) for one in kept]
    return json.dumps(made, ensure_ascii=False, separators=(",", ":"))


def of_place(words):
    # type: (str) -> str
    """The caption of what continues a picture beyond its edge: the place alone. With the rest of the picture told,
    Ideogram 4.6 draws its subjects once more in the margin."""
    return json.dumps({"high_level_description": words, "compositional_deconstruction": {"background": words, "elements": [{"type": "obj", "desc": words}]}},
                      ensure_ascii=False, separators=(",", ":"))


def _answered(clip, tokens):
    # type: (Any, Any) -> str
    """What the text encoder writes. It takes up to MOST tokens: Cancel is heard between them."""
    with stages.by_core():
        return clip.decode(clip.generate(tokens, do_sample=False, max_length=MOST)).strip()


def write_caption(clip, words, spot=None, family=FAMILY):
    # type: (Any, str, Any, str) -> Optional[str]
    """The caption the text encoder writes of a prompt in plain words, the same for the same words; None when it
    writes none (it declined, or the answer was cut). `spot`: (a picture as a tensor 1, height, width, 3 in 0..1,
    the box of the spot in it that the words are for)."""
    shown = {} if spot is None else {"images": [spot[0]]}
    tokens = clip.tokenize(words, system_prompt=ASKED_SPOT if spot is not None else ASKED_NEXT if family == NEXT else ASKED, min_length=1, **shown)
    made = read_caption(_answered(clip, tokens))
    return made if spot is None else in_spot(made, spot[1])


def read_change(answer):
    # type: (str) -> Optional[str]
    """The caption of a change in what the text encoder answered, its parts in the order the model knows; None without one."""
    start = str(answer or "").find("{")
    try:
        found = json.JSONDecoder().raw_decode(answer[start:])[0] if start >= 0 else None
    except ValueError:
        return None
    given = found.get("instruction_caption") if isinstance(found, dict) else None
    if not isinstance(given, dict) or not isinstance(given.get(CHANGE[0]), str) or not given[CHANGE[0]].strip():
        return None
    made = {CHANGE[0]: given[CHANGE[0]]}  # type: Dict[str, Any]
    for key in CHANGE[1:]:
        entries = [one for one in given[key] if isinstance(one, dict)] if isinstance(given.get(key), list) else []
        said = [(one.get("type"), one.get("desc") or one.get("description")) for one in entries]  # it writes either word
        made[key] = [dict([("type", kind)] if isinstance(kind, str) else [], desc=words) for kind, words in said if isinstance(words, str)]
    return json.dumps({"instruction_caption": made}, ensure_ascii=False, separators=(",", ":"))


def write_change(clip, words, pictures):
    # type: (Any, str, Sequence[Any]) -> Optional[str]
    """The caption of a change that Ideogram 4.6 reads: what the words want of `pictures` (tensors 1, height, width, 3;
    the first is the one that is changed), written by the text encoder, which sees them, as the makers ask it to."""
    from comfy_extras.nodes_ideogram4 import MAGIC_PROMPT_EDIT, magic_prompt_aspect_ratio, magic_prompt_reference

    shapes = "\n".join("  image %d: %s" % (place + 1, magic_prompt_aspect_ratio(one.shape[2], one.shape[1])) for place, one in enumerate(pictures))
    tokens = clip.tokenize("REFERENCE IMAGE ASPECT RATIOS:\n%s\n\nUSER PROMPT:\n%s" % (shapes, words), system_prompt=MAGIC_PROMPT_EDIT,
                           min_length=1, images=[magic_prompt_reference(one) for one in pictures])
    return read_change(_answered(clip, tokens))
