"""What an A1111-family host has saved as the defaults of its txt2img page, read for finishing.

The host keeps the values its page starts with in ui-config.json, under keys of the form
"txt2img/<label of the field>/value". The hires fix and the tabs of the ADetailer extension
are kept there too: these are what a person has set up as their way of enlarging a picture and
of going over faces and hands, and finishing starts from them (Host.finish_defaults(),
Host.detail_tabs()). Only reading; nothing of the host is imported, so this is plain to test.
"""
import io
import json
from typing import Any, Dict, List

SAME = ("use same sampler", "use same scheduler", "use same")


def read(path):
    # type: (str) -> Dict[str, Any]
    """The saved defaults of a host page, or {} when they cannot be read."""
    try:
        with io.open(path, encoding="utf-8") as handle:
            found = json.load(handle)
        return found if isinstance(found, dict) else {}
    except (IOError, OSError, ValueError):
        return {}


def _value(ui, label):
    # type: (Dict[str, Any], str) -> Any
    return ui.get("txt2img/%s/value" % label)


def _number(value):
    # type: (Any) -> Any
    """A number as the page keeps it (a number, or a string of one), else None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return None


def _chosen(value):
    # type: (Any) -> str
    """A sampler or schedule picked in the page, or "" for "use the same as the first pass"."""
    text = str(value or "").strip()
    return "" if not text or text.lower() in SAME else text


def finish_defaults(ui):
    # type: (Dict[str, Any]) -> Dict[str, Any]
    """The hires fix of the txt2img page: {"upscaler", "scale", "denoise", "steps", "cfg",
    "sampler", "scheduler"}, each only when it is saved and makes sense. Hires steps of 0 mean
    "as many as the first pass", which finishing already does: they are left out."""
    found = {}  # type: Dict[str, Any]
    upscaler = str(_value(ui, "Upscaler") or "").strip()
    if upscaler:
        found["upscaler"] = upscaler
    for key, label in (("scale", "Upscale by"), ("denoise", "Denoising strength"), ("cfg", "Hires CFG Scale")):
        number = _number(_value(ui, label))
        if number is not None and number > 0:
            found[key] = float(number)
    steps = _number(_value(ui, "Hires steps"))
    if steps is not None and int(steps) > 0:
        found["steps"] = int(steps)
    for key, label in (("sampler", "Hires sampling method"), ("scheduler", "Hires schedule type")):
        chosen = _chosen(_value(ui, label))
        if chosen:
            found[key] = chosen
    return found


def _suffix(index):
    # type: (int) -> str
    """How ADetailer tells its tabs apart in the labels: "", " 2nd", " 3rd", " 4th", ..."""
    if index == 0:
        return ""
    number = index + 1
    ending = "th" if 10 <= number % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(number % 10, "th")
    return " %d%s" % (number, ending)


def detail_tabs(ui, most=4):
    # type: (Dict[str, Any], int) -> List[Dict[str, Any]]
    """The tabs of ADetailer as saved for txt2img, in their order, the ones with a detector
    chosen. Each says what Host.detail_tabs() describes. `most`: how many tabs ADetailer shows
    (its setting ad_max_models)."""
    tabs = []
    for index in range(max(1, int(most or 1))):
        end = _suffix(index)

        def get(label, end=end):
            return _value(ui, label + end)

        detector = str(get("ADetailer detector") or "").strip()
        if not detector or detector.lower() == "none":
            continue
        tab = {"detector": detector}  # type: Dict[str, Any]
        for key, label, fallback in (("confidence", "Detection model confidence threshold", 0.3),
                                     ("top", "Mask only the top k (0 to disable)", 0),
                                     ("grow", "Mask erosion (-) / dilation (+)", 4),
                                     ("blur", "Inpaint mask blur", 4),
                                     ("strength", "Inpaint denoising strength", 0.4),
                                     ("padding", "Inpaint only masked padding, pixels", 32)):
            number = _number(get(label))
            tab[key] = number if number is not None else fallback
        for key in ("top", "grow", "blur", "padding"):
            tab[key] = max(0, int(tab[key]))
        tab["confidence"] = round(min(0.95, max(0.05, float(tab["confidence"]))), 2)
        tab["strength"] = round(min(1.0, max(0.05, float(tab["strength"]))), 2)
        tab["by"] = "area" if "area" in str(get("Method to filter top k masks by (confidence or area)") or "").lower() else "confidence"
        width, height = _number(get("inpaint width")), _number(get("inpaint height"))
        tab["size"] = [int(width), int(height)] if get("Use separate width/height") is True and width and height else "picture"
        if get("Use separate steps") is True and _number(get("ADetailer steps")):
            tab["steps"] = int(_number(get("ADetailer steps")))
        if get("Use separate CFG scale") is True and _number(get("ADetailer CFG scale")):
            tab["cfg"] = float(_number(get("ADetailer CFG scale")))
        if get("Use separate sampler") is True:
            sampler, scheduler = _chosen(get("ADetailer sampler")), _chosen(get("ADetailer scheduler"))
            if sampler:
                tab["sampler"] = sampler
            if scheduler:
                tab["scheduler"] = scheduler
        for key, label in (("prompt", "ad_prompt"), ("negative", "ad_negative_prompt")):
            text = str(get(label) or "").strip()
            if text:
                tab[key] = text
        tabs.append(tab)
    return tabs
