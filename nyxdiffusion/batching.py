"""Several pictures of a sheet in one pass of the model (request["batch"], "Batch size").

The pictures of a pass are the pictures their seeds give alone: each has the starting noise of
its own seed and, on the steps that add noise (ancestral and SDE samplers), noise drawn from a
generator of its own seed, as the A1111 family does it. A pass is the same work as one picture
for the model, only wider, so it is quicker by what the card does at once; it takes memory
in proportion.

What a pass of several cannot hold goes one picture at a time, as before, and why_not() says
why: the words drawn for each picture, references (their pictures take the batch already),
guides, regions, turbo (its engine is built for one picture), transparent pictures, a model that
takes one picture only, and a sampler not tried in a batch. A batch shown half-way is carried on one picture at a time (comfy.state_of).

Plain Python, nothing of a host.
"""
import re
from typing import Any, Dict, List, Optional, Sequence

MOST = 8
# The samplers whose pictures in a batch are those of their seeds alone, tried in NyxDiffusion's
# own engine (SD 1.5, three pictures at once against one at a time, 512 pixels): the same
# pictures but for a few pixels, from the card adding up a batch in another order, which a
# sampler unsteady on few steps can carry into details. Left out, as they make other pictures in
# a batch: dpm_adaptive (its step follows the error of the whole batch) and reForge's "dy"
# samplers and kohaku_lonyu_yog. A sampler of an add-on goes one picture at a time.
SAMPLERS = (
    "euler", "euler_cfg_pp", "euler_ancestral", "euler_ancestral_cfg_pp", "heun", "heunpp2", "exp_heun_2_x0",
    "exp_heun_2_x0_sde", "dpm_2", "dpm_2_ancestral", "lms", "dpm_fast", "dpmpp_2s_ancestral", "dpmpp_2s_ancestral_cfg_pp",
    "dpmpp_sde", "dpmpp_sde_gpu", "dpmpp_2m", "dpmpp_2m_cfg_pp", "dpmpp_2m_sde", "dpmpp_2m_sde_gpu", "dpmpp_2m_sde_heun",
    "dpmpp_2m_sde_heun_gpu", "dpmpp_3m_sde", "dpmpp_3m_sde_gpu", "ddpm", "lcm", "ipndm", "ipndm_v", "deis", "cfgpp_ud10_ab",
    "res_multistep", "res_multistep_cfg_pp", "res_multistep_ancestral", "res_multistep_ancestral_cfg_pp",
    "gradient_estimation", "gradient_estimation_cfg_pp", "er_sde", "seeds_2", "seeds_3", "sa_solver", "sa_solver_pece",
    "ddim", "uni_pc", "uni_pc_bh2", "euler_a2", "dpmpp_sde_cfg_pp", "dpmpp_3m_sde_cfg_pp", "dpmpp_sde_classic", "restart",
)
# The families (comfy.FAMILIES) whose model takes one picture in a pass, whatever the card holds.
ALONE = ("h3image",)
DRAWN = re.compile(r"\{sgd?:|\{[^{}|]*\|[^{}]*\}|__[^_\s][^\s]*?__")


def size(request):
    # type: (Dict[str, Any]) -> int
    """The pictures at once a request asks for, 1 to MOST."""
    try:
        wanted = int(request.get("batch") or 1)
    except (TypeError, ValueError):
        wanted = 1
    return max(1, min(MOST, wanted))


def why_not(request, samplers=SAMPLERS, family=None):
    # type: (Dict[str, Any], Sequence[str], Optional[str]) -> str
    """Why the pictures of this request are made one at a time though it asks for more at once;
    "" when they can be made together. `family`: that of the model they are made with."""
    if size(request) <= 1:
        return ""
    if family in ALONE:
        return "This model makes one picture at a time."
    words = "%s %s" % (request.get("prompt") or "", request.get("negative") or "")
    if DRAWN.search(words):
        return "Text drawn for each picture (styles, variants, wildcards) gives each picture its own prompt."
    if request.get("_references") or request.get("references"):
        return "References work with one picture at a time."
    if request.get("_controls") or request.get("controls"):
        return "With ControlNet, pictures are made one at a time."
    if request.get("regions"):
        return "Regions work with one picture at a time."
    if request.get("turbo"):
        return "A TensorRT engine is built for one picture at a time."
    if request.get("transparent"):
        return "Transparent pictures are made one at a time."
    if request.get("sampler") not in samplers:
        return "This sampler works with one picture at a time."
    return ""


def passes(count, at_once):
    # type: (int, int) -> List[int]
    """How many pictures each pass makes: `count` in passes of `at_once`, the last one smaller."""
    count, at_once = max(0, int(count)), max(1, int(at_once))
    return [min(at_once, count - start) for start in range(0, count, at_once)]
