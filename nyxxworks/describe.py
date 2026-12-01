"""What the choices of the page mean, in plain words: one line on what a setting or a value
does, and one on when to use it. The page shows these; both hosts get the same words.

Hosts name their samplers, schedules and upscalers in their own ways (reForge: "DPM++ 2M SDE",
ComfyUI: "dpmpp_2m_sde"), and reForge alone has 80 samplers. So a value is looked up by a
normalised name; a sampler the catalog does not name is described from the parts of its name
("SDE", "CFG++", "Turbo"...); anything else gets a plain "not described" line. Every entry says
where its words came from: "named", "parts" or "unknown".

What is "not measured here" is a property of the method or of what a model was trained for,
not something compared on this install. Plain Python, nothing of a host.
"""
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

Entry = Dict[str, str]


def _entry(summary, use="", source="named"):
    # type: (str, str, str) -> Entry
    made = {"summary": summary, "source": source}
    if use:
        made["use"] = use
    return made


# ------------------------------------------------------------ settings of the page

FIELDS = {
    "model": ("The model that draws: its look, what it knows and which words it understands.",
              "Change it for another style or subject; the form then takes that model's own defaults."),
    "lora": ("A small add-on that teaches the model a character, a style or a concept: <lora:name:weight> in the words.",
             "Weight 0.6 to 1.0 is usual; above 1 it overcooks the picture, below 0.5 it is only a hint."),
    "sampler": ("How the noise is turned into a picture, step by step.", ""),
    "scheduler": ("How the steps are spaced, from much noise to none.", ""),
    "steps": ("How many times the model goes over the picture.",
              "More is finer and slower; past about 30 most samplers stop gaining. Few-step models want 4 to 8."),
    "cfg": ("How closely the picture follows the words.",
            "Low (3 to 5) is softer and more natural; high (7 to 10) follows harder and burns colours. CFG++ samplers want about 1 to 2."),
    "size": ("The picture's size. Models draw best near the size they were trained at (SDXL: about one megapixel).",
             "Far above it you get doubled bodies and extra limbs: draw near it and enlarge in finishing."),
    "seed": ("The starting noise: the same seed with the same settings gives the same picture.",
             "Keep it to compare settings; change it for a new picture."),
    "variation": ("Pictures close to a chosen one: its seed with a second noise mixed in.",
                  "Low changes small things (hands, folds); high makes a new picture of the same idea."),
    "count": ("How many pictures a sheet makes.", ""),
    "upscaler": ("What makes the picture bigger before the model goes over it.", ""),
    "scale": ("How much bigger the picture gets in finishing.",
              "1.5 is safe; 2 and up wants a lower strength, or new faces grow in the background."),
    "denoise": ("How much the model may redraw while going over the enlarged picture.",
                "0.25 to 0.35 sharpens and keeps everything; 0.4 to 0.5 adds small detail; above 0.55 faces and hands change."),
    "details": ("After enlarging, each part a detector finds (faces, hands) is redrawn large and put back.", ""),
    "confidence": ("How certain a detector must be before a part counts.",
                   "Lower finds more, false ones too; higher misses small or turned faces."),
    "top": ("Only the surest finds are redrawn.", "Two for hands keeps a third 'hand' in the background alone."),
    "grow": ("Widens each found part by some pixels.", "More blends the redraw better; too much takes in the surroundings."),
    "detail_strength": ("How much each found part may change.",
                        "0.3 cleans up; 0.4 to 0.5 redraws a broken hand; higher may give a different face."),
    "reference_weight": ("How strongly a reference picture leads.", "Lower lets the words lead."),
    "regions": ("Parts of the frame with words of their own, for several characters in one picture.",
                "What both share (scene, camera, what they do together) goes in the base words."),
    "region_negative": ("What one character must not have.", "Against leaks of the other's colour or hair."),
    "region_strength": ("How firmly a region holds against the base words inside it.", "Raise it when a region's look washes out; 0 is usually right."),
    "region_bound": ("Keeps the regions' pictures apart in the early steps.", "Off by default: when strong it made panels and extra people."),
    "region_lora": ("A <lora:name:weight> in a region's words acts in that region only.",
                    "Some of it still reaches the neighbour, about a third less than on the whole frame."),
    "repaint_strength": ("How much of the painted spot is redrawn.", "1.0 keeps nothing of what was there."),
    "repaint_variants": ("How many versions of the spot to choose from.", ""),
}

REFERENCES = {
    "pose": ("The figure's pose from a picture, as a skeleton; clothes, face and style come from the words.",
             "1.0 holds the pose; 0.5 lets it bend. Goes together with regions."),
    "character": ("The look of the person in the picture.", "Higher keeps more of the look and drifts from the words."),
    "style": ("The picture's colours and drawing style.", "0.5 to 0.8 is usual; 1.0 can carry over things from the picture."),
}

SAMPLING = {
    "deepshrink": ("Draws the layout smaller in the early steps, then at full size: a picture above the model's size gets one body, not two.",
                   "Sheets above about one megapixel on SDXL. UNet models only."),
    "hypertile": ("Self-attention over tiles of the picture: faster at large sizes.",
                  "Softer, with less detail at the sheet stage: meant for finishing. UNet models only."),
    "freeu": ("Weighs the model's inner layers anew: stronger colour and contrast, bolder shapes.", "Can oversaturate. UNet models only."),
    "fresca": ("Scales the guidance's fine and coarse parts apart: a little more fine detail.", "Mild. Any model."),
    "sag": ("Self-attention guidance: cleaner shapes, fewer smudges.", "Slower: an extra pass. UNet models only."),
    "pag": ("Perturbed-attention guidance: firmer structure and form.", "Slower; changes the picture a lot. UNet models only."),
    "apg": ("CFG without the burn: a higher CFG keeps calm colours.", "Paler at the same CFG. Any model."),
    "tcfg": ("Aligns the negative with the positive: cleaner results from the negative words.", "Mild. Any model."),
    "perpneg": ("Takes out the part of the negative that runs along the prompt: the negative words hold back what they name, not what the prompt asks for.",
                "When a negative word also removes something wanted. Slower: an extra pass. Not with regions."),
}

AXES = {
    "text": ("The same picture with different words.", ""),
    "cards": ("Each card of a category in turn.", ""),
    "cfg": ("How closely to follow the words, side by side.", ""),
    "steps": ("Where more steps stop helping.", ""),
    "sampler": ("Samplers side by side on the same seed.", ""),
}

# ------------------------------------------------------------ samplers

# Keys are normalised names (see _key()).
SAMPLERS = {
    "euler": ("Simple and steady: the picture settles and stops changing with more steps.", "A baseline; quick tests."),
    "euler a": ("Adds fresh noise at every step, so it never settles: softer, more varied, changes with the step count.",
                "Anime and illustration."),
    "dpm++ 2m": ("Settles in 20 to 30 steps, sharp and clean.", "Most work, with Karras."),
    "dpm++ 2m sde": ("Like DPM++ 2M with fresh noise mixed in: more texture and detail, a little less predictable.",
                     "Detailed work; Karras or Exponential, 25 to 40 steps."),
    "dpm++ sde": ("Fresh noise and two model calls per step: detailed, about twice as slow.", "Detail when time does not matter."),
    "dpm++ 3m sde": ("Remembers three past steps: can be very detailed, needs 30 steps or more.", "With Exponential."),
    "dpm++ 2s a": ("Adds fresh noise, two model calls per step.", "Like Euler a with more detail; slower."),
    "heun": ("Accurate, two model calls per step: about twice as slow as Euler.", "When Euler leaves small faults."),
    "ddim": ("The old one: steady and fast at few steps.", "Image to image and repaint, where it keeps what is there."),
    "unipc": ("Good pictures in few steps.", "10 to 20 steps."),
    "unipc bh2": ("UniPC with another update rule: close to UniPC, sometimes better at very few steps.", "10 to 20 steps."),
    "lcm": ("Only for LCM models and the LCM LoRA.", "4 to 8 steps, CFG 1 to 2; on other models it gives mush."),
    "restart": ("Goes back a little in noise now and then and redraws.", "Quality at a higher cost."),
    "dpm adaptive": ("Picks its own number of steps and ignores the steps setting.", "Rarely; slow."),
    "lms": ("An older solver; can leave colour faults at few steps.", "Mostly kept for old recipes."),
    "dpm2": ("An older solver, two model calls per step.", "Mostly kept for old recipes."),
    "dpm2 a": ("An older solver with fresh noise, two model calls per step.", "Mostly kept for old recipes."),
    "dpm fast": ("An older fast solver; rough at usual step counts.", "Rarely."),
    "plms": ("An older solver from the first Stable Diffusion.", "Mostly kept for old recipes."),
    "custom sampler": ("The sampler set up in the host's own Custom Sampler settings.", "Change those settings in the host."),
}

# Parts of a sampler's name, in the order they are said: (pattern on the normalised name, words).
PARTS = [
    (r"cfg\+\+", "Guidance done differently: use CFG about 1 to 2, not 5 to 7, or the picture burns."),
    (r"\bturbo\b", "For few-step models (Turbo, Lightning, Hyper): 4 to 8 steps."),
    (r"\brf\b", "For flow models (FLUX, SD3 and their kind)."),
    (r"\b(a|ancestral)\b", "Adds fresh noise each step: varied, never fully settles, changes with the step count."),
    (r"\bsde\b", "Some fresh noise mixed in: more texture and detail, less repeatable."),
    (r"\b(dy|smea)\b", "Made against faults at large sizes, by its authors' account (not measured here)."),
    (r"\bcomfy\b", "ComfyUI's version of the method: results close to the other one."),
]

# The method a sampler's name starts with, for one built from parts.
METHODS = [
    ("dpm++ 3m", "DPM++ 3M: remembers three past steps."),
    ("dpm++ 2m", "DPM++ 2M: settles in 20 to 30 steps, sharp."),
    ("dpm++ 2s", "DPM++ 2S: two model calls per step."),
    ("dpm++", "DPM++."),
    ("euler", "Euler: simple and steady."),
    ("heun", "Heun: accurate, two model calls per step."),
]

EXPERIMENTAL = ("A newer or experimental solver, most aim at good pictures in fewer steps. Not compared here.",
                "Try it against Euler a on the same seed in Compare.")

# ------------------------------------------------------------ schedules

SCHEDULERS = {
    "automatic": ("The sampler's own choice.", "When unsure."),
    "karras": ("More steps near the end, where fine detail is drawn.", "Most samplers."),
    "exponential": ("Even steps on a log scale.", "SDE samplers."),
    "normal": ("Plainly even steps.", "A baseline."),
    "uniform": ("Evenly spaced steps over the whole range.", "A baseline."),
    "polyexponential": ("Between Karras and Exponential: more steps near the end, set by a curve.", "SDE samplers."),
    "simple": ("Plainly even steps (ComfyUI's simple).", "A baseline."),
    "sgm uniform": ("Even, as the newer models were trained.", "Turbo, Lightning and LCM models; ADetailer's own pass."),
    "beta": ("More steps at both the start and the end.", "Few steps; often a little cleaner than Karras."),
    "kl optimal": ("A newer spacing for few steps.", "Few steps."),
    "align your steps": ("Step lists tuned by NVIDIA for SD 1.5 and SDXL: good pictures in 10 to 25 steps.", "Speed at near-full quality."),
    "gits": ("A step list found from the shape of the sampling path (GITS): good pictures in 10 to 20 steps.", "Speed at near-full quality."),
    "ddim": ("For the DDIM sampler.", "With DDIM."),
    "ddim uniform": ("For the DDIM sampler.", "With DDIM."),
    "turbo": ("For SDXL Turbo.", "Turbo models."),
    "linear quadratic": ("Linear, then quadratic: made for some video models.", "Rarely for pictures."),
}

ALIGN = ("align your steps", "Step lists tuned by NVIDIA for SD 1.5 and SDXL: good pictures in 10 to 25 steps; this one is a variant of it.",
         "Speed at near-full quality.")

SCHEDULE_EXPERIMENTAL = ("An experimental spacing. Not compared here.", "Compare it against Karras on the same seed first.")

# ------------------------------------------------------------ upscalers and detectors

# (pattern on the normalised name, summary, use)
UPSCALERS = [
    (r"^lanczos$", "Plain resizing: fast, adds no detail; the model's pass has to do all of it.", ""),
    (r"^bicubic$", "Plain resizing, smoother than Lanczos.", ""),
    (r"^bilinear$", "Plain resizing, soft.", ""),
    (r"^nearest", "Blocky: only for pixel art.", ""),
    (r"^none$", "No enlarging before the model's pass.", ""),
    (r"latent", "Enlarges the model's own latent instead of the picture: needs a strength of about 0.5 or more.", ""),
    (r"yandere", "Trained on anime art: clean lines, flat colour kept.", "Anime and illustration."),
    (r"janai", "Anime illustration, adds fine detail; a large model, slow.", "Anime with fine detail."),
    (r"ultrasharp", "Sharp on anything, photo and drawing; can oversharpen lines.", "General use."),
    (r"anime ?6b", "Anime, light and fast; flatter than the bigger anime models.", "Quick anime enlarging."),
    (r"esrgan|realesrgan", "General and photos; smooths noise, can look waxy on drawings.", "Photos."),
    (r"swinir", "General, careful with detail; slow.", ""),
    (r"\bdat\b|dat2", "A large transformer upscaler: detailed, slow.", ""),
    (r"scunet", "Removes noise and compression faults rather than adding detail.", "Noisy or compressed pictures."),
    (r"ldsr", "A diffusion upscaler: detailed, very slow.", ""),
]

UPSCALER_UNKNOWN = ("An upscaler model. What it is best at depends on what it was trained on: its name often says (anime, photo).",
                    "Compare it on one picture before relying on it.")

DETECTORS = [
    (r"face", "Finds faces."),
    (r"hand", "Finds hands."),
    (r"person", "Finds whole people."),
    (r"segm|seg", "Finds parts of the body by their outline, not by a box."),
]

DETECTOR_UNKNOWN = "A detector model: it finds what it was trained on, which its name usually says."


# ------------------------------------------------------------ lookup

def _key(name):
    # type: (Any) -> str
    """A name as the catalog keys it: lower case, words apart, the hosts' spellings joined."""
    text = str(name or "").strip().lower()
    text = text.replace("_", " ").replace("-", " ")
    text = re.sub(r"\bdpmpp\b", "dpm++", text)
    text = re.sub(r"\bcfg ?pp\b", "cfg++", text)
    text = re.sub(r"\bancestral\b", "a", text)
    text = re.sub(r"\buni ?pc\b", "unipc", text)
    text = re.sub(r"\bdpm 2\b", "dpm2", text)
    text = re.sub(r"\bgpu\b", "", text)           # ComfyUI's noise on the GPU: the same method
    return re.sub(r"\s+", " ", text).strip()


CORE_PARTS = (r"\b(a|ancestral)\b", r"\bsde\b")   # parts that name a method of their own (Euler a, DPM++ 2M SDE)


def _without(key, words):
    # "cfg++" ends in no word character, so \b cannot close it: it is taken out apart.
    key = key.replace("cfg++", " ")
    return re.sub(r"\s+", " ", re.sub(r"\b(%s)\b" % "|".join(word for word in words if "+" not in word), "", key)).strip()


def sampler(name):
    # type: (Any) -> Entry
    key = _key(name)
    if key in SAMPLERS:
        return _entry(*SAMPLERS[key])
    parts = [(pattern, words) for pattern, words in PARTS if re.search(pattern, key)]
    if not parts:
        return _entry(*EXPERIMENTAL, source="unknown")
    extras = ["cfg\\+\\+", "turbo", "rf", "comfy", "dy", "smea", "dyn", "intern", "negative", "classic", "heun"]
    # The method with its noise kept (Euler A Turbo is Euler a, DPM++ SDE Classic is DPM++ SDE):
    # then what that method's line says is not said again.
    known = SAMPLERS.get(_without(key, extras))
    if known is not None:
        said = [words for pattern, words in parts if pattern not in CORE_PARTS]
        lead = known[0]
    else:
        said = [words for _, words in parts]
        bare = SAMPLERS.get(_without(key, extras + ["a", "sde"]))
        lead = bare[0] if bare and not any(re.search(pattern, key) for pattern in CORE_PARTS) else \
            next((words for start, words in METHODS if key.startswith(start)), "")
    return _entry(" ".join(text for text in [lead] + said if text), source="parts")


def scheduler(name):
    # type: (Any) -> Entry
    key = _key(name)
    if key in SCHEDULERS:
        return _entry(*SCHEDULERS[key])
    if key.startswith(ALIGN[0]):
        return _entry(ALIGN[1], ALIGN[2], source="parts")
    return _entry(*SCHEDULE_EXPERIMENTAL, source="unknown")


def upscaler(name):
    # type: (Any) -> Entry
    key = _key(name)
    for pattern, summary, use in UPSCALERS:
        if re.search(pattern, key):
            return _entry(summary, use, source="named")
    return _entry(*UPSCALER_UNKNOWN, source="unknown")


def detector(name):
    # type: (Any) -> Entry
    key = _key(name)
    for pattern, summary in DETECTORS:
        if re.search(pattern, key):
            return _entry(summary)
    return _entry(DETECTOR_UNKNOWN, source="unknown")


def _table(table):
    # type: (Dict[str, Tuple[str, str]]) -> Dict[str, Entry]
    return dict((key, _entry(*value)) for key, value in table.items())


def catalog(samplers=(), schedulers=(), upscalers=(), detectors=()):
    # type: (Iterable[str], Iterable[str], Iterable[str], Iterable[str]) -> Dict[str, Any]
    """Everything the page may describe, for this host's own lists: each list value under
    its own name as the host spells it."""
    return {
        "fields": _table(FIELDS),
        "references": _table(REFERENCES),
        "sampling": _table(SAMPLING),
        "axes": _table(AXES),
        "samplers": dict((name, sampler(name)) for name in samplers),
        "schedulers": dict((name, scheduler(name)) for name in schedulers),
        "upscalers": dict((name, upscaler(name)) for name in upscalers),
        "detectors": dict((name, detector(name)) for name in detectors),
    }


def unknown(found):
    # type: (Dict[str, Any]) -> List[str]
    """The list values the catalog could only say 'not described' of, as "list: name"."""
    return ["%s: %s" % (group, name) for group in ("samplers", "schedulers", "upscalers", "detectors")
            for name, entry in sorted((found.get(group) or {}).items()) if entry.get("source") == "unknown"]


def lookup(group, name):
    # type: (str, Any) -> Optional[Entry]
    """One value's description by its list, or None for a list the catalog does not know."""
    return {"samplers": sampler, "schedulers": scheduler, "upscalers": upscaler, "detectors": detector}.get(group, lambda _: None)(name)
