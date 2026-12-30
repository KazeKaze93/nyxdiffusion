"""3D: a picture made into a 3D model (a mesh) by a 3D model of ComfyUI's core, the same way as
ComfyUI's own workflow for that model makes it.

What is here does not need ComfyUI: the families of 3D models and how each is told, the request
as the page sends it and as it is kept, the picture as the model wants to see it (the figure
alone, centred on white), and a plain .glb writer for meshes made without ComfyUI (the tests).
The pass itself is ComfyHost.make_mesh (comfy.py); the mesh is kept in the library as a .glb
beside a picture of it (Library.add_mesh).

A family:
  graph      which of ComfyUI's workflows it is made by (ComfyHost._made_mesh)
  tell       tensors whose presence tells the family, by the header of the file alone
  untell     tensors whose presence says it is another model (ComfyUI's detection checks
             Direct3D v3 first, whose files have the tensors of Hunyuan 3D 2.1 too)
  checkpoint the model is a checkpoint (its image encoder and VAE inside)
  encoder, shape_vae, texture_vae
             for a model in parts, parts of the names of its image encoder (clip_vision) and
             of its VAEs, the likeliest first
  sampler, scheduler, cfg, shift, latent
             of ComfyUI's workflow; shift is ModelSamplingAuraFlow's, latent the length of
             EmptyLatentHunyuan3Dv2
  details    how fine it can read the shape out: Hunyuan's octree resolution, TRELLIS.2's
             resolution of the upsampled shape
  look       "pixels": its image encoder is asked as Pixal3D's is, with the `angle` of the camera in
             degrees across, which one of `camera` (geometry_estimation) reads off the picture
  views      the sides of the object it takes pictures of beside the front
  views_family
             the family of the files for several views, which their names tell
  texture    it paints the model with the colours of the picture
  background, margin
             the picture as its own preprocessing gives it: the colour behind the figure and
             the room around it
  defaults   the request's values for it
"""
import json
import random
import struct
from typing import Any, Dict, List, Optional

from . import seeds

FAMILIES = {
    # Hunyuan 3D 2.1: the shape of an object from one picture of it.
    "hunyuan3d21": {"graph": "hunyuan3d", "tell": [("t_embedder.mlp.2.weight", "blocks.0.attn1.k_norm.weight", "x_embedder.weight")],
                    "untell": ("decoder.res_blocks.0.compact_proj.weight",), "checkpoint": True,
                    "sampler": "euler", "scheduler": "normal", "cfg": 5.0, "shift": 1.0, "latent": 4096,
                    "details": [192, 256, 384, 512], "texture": False, "background": (255, 255, 255), "margin": 0.15,
                    "defaults": {"steps": 30, "detail": 256, "faces": 200000}},
    # TRELLIS.2: the shape and its colours (a baked texture) from one picture.
    "trellis2": {"graph": "trellis2", "tell": [("img2shape.t_embedder.mlp.0.weight", "shape2txt.t_embedder.mlp.0.weight")],
                 "untell": ("img2shape.blocks.0.cross_attn.proj_linear.weight",),  # Pixal3D, a model of its own
                 # DINOv3 ViT-L; Direct3D-V3's is ViT-H, of the same name but for one letter.
                 "encoder": ("dino_v3_vit_l", "dinov3_vitl", "dino_v3_l"), "shape_vae": ("trellis_2_shape_vae", "trellis2_shape_vae"),
                 "texture_vae": ("trellis_2_texture_vae", "trellis2_texture_vae"),
                 "details": [1024, 1536, 2048], "texture": True, "background": (0, 0, 0), "margin": 0.0,
                 # 1024 by default: on a 16 GB card two minutes a model, against eight at the
                 # template's 1536, and hardly a difference to see.
                 "defaults": {"steps": 12, "detail": 1024, "faces": 200000}},
    # Pixal3D: TRELLIS.2's stages and VAEs, but each voxel looks at the very pixels it is seen at, so
    # it follows the picture closer; the camera's angle is told (MoGe reads it off the picture). Its
    # image encoder is DINOv3 ViT-L with NAF beside it. The figure spans 1/1.1 of the square.
    "pixal3d": {"graph": "trellis2", "look": "pixels", "tell": [("img2shape.t_embedder.mlp.0.weight", "img2shape.blocks.0.cross_attn.proj_linear.weight")],
                "views_family": "pixal3d_views", "angle": 49.13, "camera": ("moge_2_vitl", "moge_3_vitl", "moge_1_vitl"),
                "encoder": ("dino_v3_l_naf", "dinov3_l_naf"), "shape_vae": ("trellis_2_shape_vae", "trellis2_shape_vae"),
                "texture_vae": ("trellis_2_texture_vae", "trellis2_texture_vae"),
                "details": [1024, 1536, 2048], "texture": True, "background": (0, 0, 0), "margin": 0.5 - 0.5 / 1.1,
                "defaults": {"steps": 12, "detail": 1024, "faces": 200000}},
}  # type: Dict[str, Dict[str, Any]]

# Its multi-view file: the front and what there is of the other sides, drawn as from cameras standing
# round the object (20 degrees, as ComfyUI's template). The same tensors: its name alone tells it.
VIEWS = ("left", "back", "right")
FAMILIES["pixal3d_views"] = dict((key, value) for key, value in dict(FAMILIES["pixal3d"], tell=[], views=VIEWS, angle=20.0).items() if key not in ("views_family", "camera"))

# Direct3D-V3 (1.1 or the first): not a model that makes a mesh, but one that makes a mesh
# finer, given the picture it was made from. Three stages, each a model of its own (a file with
# 512, 1024 or 1536 in its name); a cascade starts at 512 and stops at the stage asked. As the
# core's example workflow (ComfyUI PR 18144): DINOv3 sees the picture, each stage is KSampler
# lcm, simple, 15 steps, CFG 1 with CFGOverride 4 from 10 to 90 %; then remeshed at 1536.
REFINE_STAGES = (512, 1024, 1536)
REFINE = {"encoder": ("dino_v3_vit_h", "dinov3_vith", "dino_v3_h"), "steps": 15, "sampler": "lcm", "scheduler": "simple", "cfg": 1.0,
          "guidance": (4.0, 0.1, 0.9), "remesh": 1536}
# The tensors that tell a Direct3D-V3 stage (ComfyUI's model detection checks the same).
REFINE_TELL = ("decoder.res_blocks.0.compact_proj.weight", "decoder.input_proj.weight")

MAX_COUNT = 64
TEXTURE = 2048  # the side of the textures baked (TRELLIS.2's template bakes 4096: four times the file)
# The most faces the mesh is brought down to (DecimateMesh); 0 keeps all.
MOST_FACES = 2000000


def family_of(name, header, checkpoint=False):
    # type: (str, Any, bool) -> Optional[str]
    """family_of_names() for a file, whose name alone tells a multi-view model from its like."""
    import re

    family = family_of_names(header, checkpoint)
    several = FAMILIES[family].get("views_family") if family else None
    return several if several and re.search(r"multi[ _.-]?view", re.split(r"[\\/]", name)[-1].lower()) else family


def family_of_names(names, checkpoint=False):
    # type: (Any, bool) -> Optional[str]
    """The 3D family of a model by the names of its tensors, or None. With checkpoint, only the
    families whose models are checkpoints; else only the others."""
    present = set(names)

    def has(one):
        return any(name == one or name.endswith("." + one) for name in present)

    for family, parts in FAMILIES.items():
        if bool(parts.get("checkpoint")) != checkpoint or any(has(one) for one in parts.get("untell", ())):
            continue
        for needed in parts["tell"]:
            if all(has(one) for one in needed):
                return family
    return None


def is_refiner(names):
    # type: (Any) -> bool
    """Whether the tensors of a file (the names in its header) are those of a Direct3D-V3 stage."""
    present = set(names)
    return all(any(name == one or name.endswith("." + one) for name in present) for one in REFINE_TELL)


def refine_stages(names):
    # type: (Any) -> Dict[int, str]
    """The file of each Direct3D-V3 stage among the names of the stage files there are: the
    stage by the number in its name; 1.1 before the first version, then the first name. Only the
    stages a cascade can reach: 512, then 1024, then 1536, none past a missing one."""
    import re

    found = {}  # type: Dict[int, str]
    for stage in REFINE_STAGES:
        named = [name for name in names if re.search(r"(?<!\d)%d(?!\d)" % stage, name)]
        if not named:
            break
        named.sort(key=lambda name: (not re.search(r"(?<!\d)1[._]1(?!\d)", name), name.lower()))
        found[stage] = named[0]
    return found


def clean(body, family, seed=None, refines=()):
    # type: (Any, str, Optional[int], Any) -> Dict[str, Any]
    """The request of a sheet of meshes as it is made and kept, from what the page sent;
    `refines` the stages of Direct3D-V3 there are (refine_stages), its "refine" one of them or 0."""
    body = body if isinstance(body, dict) else {}
    parts = FAMILIES[family]
    defaults = parts["defaults"]

    def number(key, low, high, usual):
        value = body.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            value = usual
        return int(max(low, min(high, value)))

    given_seed = body.get("seed")
    if isinstance(given_seed, bool) or not isinstance(given_seed, int) or given_seed < 0:
        given_seed = random.randrange(0, 2 ** 31) if seed is None else seed
    given_seed = min(given_seed, seeds.MOST)
    detail = body.get("detail")
    request = {
        "image": str(body.get("image") or ""),
        "model": str(body.get("model") or ""),
        "family": family,
        "steps": number("steps", 1, 200, defaults["steps"]),
        "seed": int(given_seed),
        "count": number("count", 1, MAX_COUNT, 1),
        "detail": detail if detail in parts["details"] else defaults["detail"],
        "faces": number("faces", 0, MOST_FACES, defaults["faces"]),
        "cut": body.get("cut", True) is not False,
        "refine": body.get("refine") if body.get("refine") in list(refines) and not isinstance(body.get("refine"), bool) else 0,
    }
    for side in parts.get("views") or ():
        if body.get(side):
            request[side] = str(body[side])
    if parts["texture"]:
        request["texture"] = body.get("texture", True) is not False
    return request


def describe(request):
    # type: (Dict[str, Any]) -> str
    """How a mesh was made, as a line of settings, kept in the PNG of its picture."""
    settings = [("Steps", request.get("steps")), ("Seed", request.get("seed")), ("Model", request.get("model")),
                ("Detail", request.get("detail")), ("Faces", request.get("faces") or "all"),
                ("Background cut", "yes" if request.get("cut") else "no"),
                ("Finer shape", request.get("refine") or None),
                ("Texture", None if "texture" not in request else "yes" if request["texture"] else "no"),
                ("Camera angle", request.get("angle")),
                ("From picture", request.get("image"))] + [("%s side" % side.capitalize(), request.get(side)) for side in VIEWS]
    return ", ".join("%s: %s" % (key, value) for key, value in settings if value not in (None, ""))


def prepare(image, mask=None, side=1024, family="hunyuan3d21"):
    # type: (Any, Any, int, str) -> Any
    """The picture as the family's own preprocessing gives it: with a mask of the figure (white
    on it), the figure alone on the family's background, cropped to it, centred in a square with
    the family's margin around it; without one, the picture itself in the middle of a square."""
    from PIL import Image

    parts = FAMILIES[family]
    behind = tuple(parts["background"])
    picture = image.convert("RGB")
    if mask is not None:
        mask = mask.convert("L").resize(picture.size)
        box = mask.point(lambda value: 255 if value > 24 else 0).getbbox()
        if box:
            ground = Image.new("RGB", picture.size, behind)
            picture = Image.composite(picture, ground, mask).crop(box)
    longest = max(picture.size)
    inner = int(round(side * (1.0 - 2 * parts["margin"]))) if mask is not None else side
    scale = inner / float(longest)
    size = (max(1, int(round(picture.width * scale))), max(1, int(round(picture.height * scale))))
    square = Image.new("RGB", (side, side), behind)
    square.paste(picture.resize(size, Image.LANCZOS), ((side - size[0]) // 2, (side - size[1]) // 2))
    return square


def turned(yaw, pitch):
    # type: (float, float) -> List[List[float]]
    """The 3x3 matrix that turns a mesh `yaw` degrees about its upright axis (Y), then tips it
    `pitch` degrees towards the one looking (about X): points times its transpose."""
    import math

    y, p = math.radians(yaw), math.radians(pitch)
    about_y = [[math.cos(y), 0.0, math.sin(y)], [0.0, 1.0, 0.0], [-math.sin(y), 0.0, math.cos(y)]]
    about_x = [[1.0, 0.0, 0.0], [0.0, math.cos(p), -math.sin(p)], [0.0, math.sin(p), math.cos(p)]]
    return [[sum(about_x[row][k] * about_y[k][col] for k in range(3)) for col in range(3)] for row in range(3)]


def write_glb(vertices, faces, path):
    # type: (List[List[float]], List[List[int]], str) -> None
    """A plain mesh (no normals, no colours) written as a binary glTF: what the fake host makes."""
    import numpy as np

    points = np.asarray(vertices, dtype=np.float32).reshape(-1, 3)
    corners = np.asarray(faces, dtype=np.uint32).reshape(-1)
    blob = points.tobytes() + corners.tobytes()
    blob += b"\0" * (-len(blob) % 4)
    document = {
        "asset": {"version": "2.0", "generator": "NyxDiffusion"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
        "buffers": [{"byteLength": len(blob)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": points.nbytes, "target": 34962},
                        {"buffer": 0, "byteOffset": points.nbytes, "byteLength": corners.nbytes, "target": 34963}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": int(points.shape[0]), "type": "VEC3",
                       "min": points.min(axis=0).tolist(), "max": points.max(axis=0).tolist()},
                      {"bufferView": 1, "componentType": 5125, "count": int(corners.size), "type": "SCALAR"}],
    }
    text = json.dumps(document, separators=(",", ":")).encode("utf-8")
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as out:
        out.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(text) + 8 + len(blob)))
        out.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
        out.write(struct.pack("<II", len(blob), 0x004E4942) + blob)


def options(models, cuts, refines=()):
    # type: (Dict[str, str], bool, Any) -> Dict[str, Any]
    """What the page needs for 3D: the 3D models there are ({name: family}), each family's
    settings, whether the background of a picture can be cut away first, and the stages
    Direct3D-V3 can make a mesh finer to (none without it)."""
    return {"models": [{"name": name, "family": family} for name, family in sorted(models.items(), key=lambda item: item[0].lower())],
            "families": dict((family, {"defaults": dict(FAMILIES[family]["defaults"]), "details": list(FAMILIES[family]["details"]),
                                       "texture": bool(FAMILIES[family]["texture"]), "views": list(FAMILIES[family].get("views") or ())})
                             for family in sorted(set(models.values()))),
            "mostFaces": MOST_FACES, "most": MAX_COUNT, "cut": bool(cuts), "refines": sorted(refines)}
