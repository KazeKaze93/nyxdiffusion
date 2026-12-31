"""A LoRA whose strength changes over the steps: <lora:NAME:0@0,1@0.5> in the words.

The weight of a tag is a list of WEIGHT@WHEN, WHEN being the share of the steps (0 the first,
1 the last) or, above 1, a step's number. Between them the weight goes in a straight line;
before the first and after the last it stays. The same way of writing as the sd-webui-loractl
extension of the A1111 family, so a prompt written for it means the same here.

Only the model's part changes over the steps. The text encoder is run once, before the steps,
so it gets the LoRA at the highest weight of the list: a LoRA that comes in late still has
its words understood. The host loads it for the text encoder alone, as <lora:NAME:TE:0> on
the A1111 family; the model's part is added while the model runs, by forward hooks on the
layers the LoRA touches (the differences of nyxdiffusion.masked_lora, for the whole frame),
times the weight of the step the call is in. Nothing is merged into the model's weights.

Either weight of a tag with two (nyxdiffusion.lora_names) may be such a list.

Which step a call is in comes from the run's list of noise levels (transformer_options
"sample_sigmas", which both hosts' samplers of the ComfyUI kind give), else from the host
(its own count of the steps). Plain torch, nothing of a host.
"""
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from .lora_names import LORA_TAG as TAG
from .lora_names import Weight, said, split_loras
from .masked_lora import module_at

Schedule = List[Tuple[float, float]]   # (when, 0..1 of the steps; weight), by when
POINT = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*@\s*(\d+(?:\.\d+)?)\s*$")


def schedule_of(spec, steps):
    # type: (str, int) -> Optional[Schedule]
    """The list a tag's weight gives, or None when the weight is a plain one (no "@").
    A list that cannot be read is an error that says what is wrong."""
    if "@" not in (spec or ""):
        return None
    made = []
    for part in spec.split(","):
        found = POINT.match(part)
        if found is None:
            raise ValueError("Write LoRA weight changes as WEIGHT@WHEN, e.g. 0@0,1@0.5. %r is invalid." % part.strip())
        weight, when = float(found.group(1)), float(found.group(2))
        if when > 1.0:
            # A step's number: step 1 is the first.
            when = (when - 1.0) / max(1, int(steps) - 1)
        made.append((min(1.0, when), weight))
    made.sort(key=lambda point: point[0])
    return made


def weight_at(schedule, when):
    # type: (Schedule, float) -> float
    """The weight at a share of the steps: in a straight line between the points."""
    if when <= schedule[0][0]:
        return schedule[0][1]
    for (start, low), (end, high) in zip(schedule, schedule[1:]):
        if when <= end:
            if end <= start:
                return high
            return low + (high - low) * (when - start) / (end - start)
    return schedule[-1][1]


def split(text, steps):
    # type: (str, int) -> Tuple[str, List[Tuple[str, Schedule]]]
    """The words as the host is to see them, and the LoRAs over the steps as (name, list).
    Each such tag becomes <lora:NAME:TE:0>, TE the highest weight of its list: the host puts
    the LoRA on the text encoder alone."""
    found = []  # type: List[Tuple[str, Schedule]]

    def take(match):
        name, told = match.group(1).strip(), said(match.group(2))
        schedule, words = schedule_of(told.unet, steps), _highest(told.te, steps)
        if not name or (schedule is None and "@" not in told.te):
            return match.group(0)
        if schedule is None:  # the text encoder's alone changes: it runs once
            return _plain(match, words, told.unet)
        found.append((name, schedule))
        return _plain(match, words, "0")

    return TAG.sub(take, text or ""), found


def apart(text, steps):
    # type: (str, int) -> Tuple[List[Tuple[str, Weight]], List[Tuple[str, Schedule, Weight]]]
    """The LoRA tags of the words, one named twice there twice: the plain ones as (name, weight), and those over
    the steps as (name, list, weight), the weight being what split() leaves of the tag."""
    plain, over = [], []
    for match in TAG.finditer(text or ""):
        words, found = split(match.group(0), steps)
        for name, weight in split_loras(words)[1]:
            if found:
                over.append((name, found[0][1], weight))
            else:
                plain.append((name, weight))
    return plain, over


def flat(text, steps):
    # type: (str, int) -> str
    """The words with each LoRA over the steps at its highest weight, for a pass that does not
    change it over the steps, or for a part of the words that cannot."""
    def take(match):
        told = said(match.group(2))
        if "@" not in told.te + told.unet:
            return match.group(0)
        return _plain(match, _highest(told.te, steps), _highest(told.unet, steps))

    return TAG.sub(take, text or "")


def _highest(spec, steps):
    # type: (str, int) -> str
    """A weight as written, or the highest one of its list."""
    schedule = schedule_of(spec, steps)
    return spec if schedule is None else _number(max(weight for _, weight in schedule))


def _plain(match, te, unet):
    # type: (Any, str, str) -> str
    """A tag with these two weights in place of its own, its ranks and blocks kept."""
    kept = [part.strip() for part in match.group(2).split(":")[1:] if re.match(r"\s*(lbw|dyn)\s*=", part, re.IGNORECASE)]
    return "<lora:%s:%s>" % (match.group(1).strip(), ":".join(([te or "1", unet or "1"] if te != unet else [te or "1"]) + kept))


def problem(request):
    # type: (Dict[str, Any]) -> Optional[str]
    """What is wrong with the LoRAs over the steps of a request, or None: a list that cannot be
    read, or one in a region's words, whose LoRAs act on that region alone
    (nyxdiffusion.masked_lora) and have no steps of their own."""
    steps = int(request.get("steps") or 25)
    try:
        split(str(request.get("prompt") or ""), steps)
        split(str(request.get("negative") or ""), steps)
    except ValueError as error:
        return str(error)
    given = request.get("regions") or {}
    for text in list(given.get("prompts") or []) + list(given.get("negatives") or []):
        try:
            if split(str(text), steps)[1]:
                return "A LoRA's weight over the steps works in the main prompt, not in a region's."
        except ValueError as error:
            return str(error)
    return None


def _number(value):
    # type: (float) -> str
    return ("%.4f" % value).rstrip("0").rstrip(".") or "0"


def share_of(sigma, sigmas):
    # type: (float, Sequence[float]) -> float
    """The share of the steps a call at noise level `sigma` is in, from the run's list of
    levels (from the most noise down to 0): step i of n is i / (n - 1), a level between two
    of the list (a second call within a step) belongs to the step it starts from."""
    levels = [float(level) for level in sigmas]
    count = len(levels) - 1   # steps
    if count < 2:
        return 0.0
    step = 0
    for index in range(count):
        if levels[index] >= float(sigma) * (1 - 1e-5):
            step = index
    return step / float(count - 1)


class OverSteps(object):
    """The model's part of the LoRAs over the steps of one pass.

    loras: for each, its differences by module path (masked_lora.deltas() at strength 1) and
    its list. share: given a call's (sigma, transformer_options), the share of the steps it is
    in, or None when it cannot be told."""

    def __init__(self, loras, share):
        # type: (Sequence[Tuple[Dict[str, Any], Schedule]], Callable[[Any, Dict[str, Any]], Optional[float]]) -> None
        self.loras = [(dict(found), list(schedule)) for found, schedule in loras]
        self.share = share
        self.by_path = {}  # type: Dict[str, List[Tuple[int, Any]]]
        for number, (found, _) in enumerate(self.loras):
            for path, delta in found.items():
                self.by_path.setdefault(path, []).append((number, delta))
        self.calls = {"model": 0, "layers": 0}
        self.weights = []  # type: List[List[float]]  # each call's weights, for a check after the pass

    def __deepcopy__(self, memo):
        # reForge's UnetPatcher.clone() deep-copies model_options, where this wrapper lives.
        return self

    def _hook(self, path, now):
        def hook(module, inputs, output):
            x = inputs[0]
            added = None
            for number, delta in self.by_path[path]:
                weight = now[number]
                if weight == 0.0:
                    continue
                term = delta(module, x).to(output.dtype) * weight
                added = term if added is None else added + term
            self.calls["layers"] += 1
            return output if added is None else output + added
        return hook

    def wrapper(self, root, previous=None):
        """A model function wrapper (ModelPatcher.set_model_unet_function_wrapper): the hooks
        are on the model for that call only, at that call's weights. `previous` is a wrapper
        that was there already."""
        def wrapped(apply_model, args):
            c = args.get("c") or {}
            options = c.get("transformer_options") or {}
            timestep = args["timestep"]
            sigma = float(timestep.flatten()[0]) if hasattr(timestep, "flatten") else float(timestep)
            share = self.share(sigma, options)
            if share is None:
                raise RuntimeError("The current step could not be detected, so a LoRA's weight over the steps cannot be set.")
            now = [weight_at(schedule, share) for _, schedule in self.loras]
            self.weights.append(now)
            handles = []
            try:
                for path in self.by_path:
                    handles.append(module_at(root, path).register_forward_hook(self._hook(path, now)))
                self.calls["model"] += 1
                if previous is not None:
                    return previous(apply_model, args)
                return apply_model(args["input"], timestep, **c)
            finally:
                for handle in handles:
                    handle.remove()
        return wrapped


def share_from_options(fallback=None):
    # type: (Optional[Callable[[], Optional[float]]]) -> Callable[[float, Dict[str, Any]], Optional[float]]
    """The share of the steps from the run's "sample_sigmas" in transformer_options, else from
    fallback() (the host's own count), else None."""
    def share(sigma, options):
        sigmas = options.get("sample_sigmas")
        if sigmas is not None and len(sigmas) > 1:
            return share_of(sigma, [float(level) for level in sigmas])
        return fallback() if fallback is not None else None
    return share
