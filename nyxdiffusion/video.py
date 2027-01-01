"""Video: a request of the Video station, made into a short film by a video model of ComfyUI's
core, the same way as ComfyUI's own workflows for that model make it.

What is here does not need ComfyUI: the families of video models and how each is told, the
request as the page sends it and as it is kept, and the frame counts each model takes. The
pass itself is ComfyHost.make_video (comfy.py); the film is kept in the library beside a
picture of its first frame (Library.add_video).

A family:
  graph      which of ComfyUI's workflows it is made by (ComfyHost._made_video)
  tell       tensors whose presence tells the family, by the header of the file alone
             (ComfyUI's model detection looks at the same ones); "without", tensors that must
             not be there; "channels", what the second side of a tensor must be ({name: count})
  checkpoint the model is a checkpoint (in the checkpoints folder, its VAE inside), not a
             diffusion model
  encoder, vae, audio_vae
             parts of the names of the files to load beside it, the likeliest first
  clip_type  what ComfyUI's CLIPLoader is told for that encoder
  fast       parts of the name of a LoRA that makes it in few steps, used for drafts when it
             is there (nothing is downloaded); None: the family has none
  fps        the frames a second it makes; "grid" (step, plus): it takes step * k + plus frames
  first_frame, last_frame
             whether a film may start, and end, on a picture
  kind       of HunyuanVideo 1.5: what tells its families apart (hunyuan_kind)
  width      how wide its patches are, where two sizes of a model are families of their own
  follows    whether a film may follow another one, in one of the ways of FOLLOWED
  reference  whether it takes a picture of what is to be seen in the film
  cache      whether a film may be made with a step cache (CACHE): the families it was measured on
  pair       the model is two files (Wan 2.2 14B): one for the noisy steps, one for the rest, told
             by half_of() and put together by paired(); its fast LoRA is two files the same way
  switch     of a pair: the share of the steps the first file makes
  fast_sampling, last_sampling
             what the sampling has instead with the fast LoRA, and with a picture to end on
  cfg, shift, negative
             the guidance, the shift of its sampling (ModelSamplingSD3), the negative prompt
             of ComfyUI's workflow; no negative: guided by the prompt alone (CFG 1)
  defaults   the request's values for it: steps without and with the fast LoRA, the length
             and the size
"""
import json
import math
import os
import random
import re
from fractions import Fraction
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Tuple

from . import films_in, lora_names, model_index, sampling, seeds

# All the numbers are those of ComfyUI's own workflow for the model (its templates).
# The negative prompt of ComfyUI's Wan workflows, as Wan's own authors wrote it.
WAN_NEGATIVE = ("色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，"
                "残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，"
                "三条腿，背景人很多，倒着走")

FAMILIES = {
    # MiniMax H3: video with its sound in one pass; a first and a last frame may be given.
    "minimax_h3": {"graph": "minimax_h3", "tell": [("video_patch_proj.weight", "condition_proj.weight", "audio_patch_proj.weight")],
                   # Not by "minimax_h3" first: the prompt expander of MiniMax H3 Image has it in its name too.
                   "encoder": ("qwen3vl_32b_minimax", "minimax_h3"), "clip_type": "minimax",
                   "vae": ("minimax_h3_video_vae",), "audio_vae": ("minimax_h3_audio_vae",),
                   "fast": ("minimax_h3", "turbo"), "fast_not": ("h3_image", "h3-image"), "fps": 24, "grid": (17, 5), "sound": True, "first_frame": True, "last_frame": True,
                   "sampler": "res_multistep", "scheduler": "simple",
                   "defaults": {"steps": 20, "fast_steps": 8, "seconds": 5.0, "width": 1344, "height": 768}},
    # Wan 2.1 (1.3B and 14B) and the like that make a film from words alone: 16 channels in.
    "wan_t2v": {"graph": "wan", "tell": [("patch_embedding.weight", "head.modulation")], "channels": {"patch_embedding.weight": 16},
                "without": ("casual_audio_encoder.encoder.final_linear.weight", "vace_patch_embedding.weight"),
                "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae"),
                "fast": None, "fps": 16, "grid": (4, 1), "first_frame": False, "last_frame": False, "cache": True,
                "sampler": "uni_pc", "scheduler": "simple", "cfg": 6.0, "shift": 8.0, "negative": WAN_NEGATIVE,
                "defaults": {"steps": 30, "fast_steps": 30, "seconds": 5.0, "width": 864, "height": 480}},
    # Wan VACE 2.1, 14B and 1.3B: from words, from a picture to start or end on, with a reference
    # picture of what is to be seen, or following another film (FOLLOWED). As ComfyUI's templates
    # video_wan_vace_14B_v2v, _ref2v and video_wan_vace_flf2v: uni_pc/simple, 20 steps,
    # 16 frames a second, but with the CFG and the shift of its authors: at the templates' 6 and 8 the
    # films come out nearly black. That LoRA is for the 14B alone, and so, in truth, is the reference.
    "wan_vace": {"graph": "wan_vace", "tell": [("patch_embedding.weight", "head.modulation", "vace_patch_embedding.weight")],
                 "channels": {"patch_embedding.weight": 16}, "width": 5120, "side": 16, "follows": True, "reference": True,
                 "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
                 "fast": ("lightx2v", "t2v", "14b"), "fast_not": ("wan2.2", "wan22"), "fast_sampling": {"cfg": 1.0, "shift": 8.0},
                 "fps": 16, "grid": (4, 1), "first_frame": True, "last_frame": True,
                 "sampler": "uni_pc", "scheduler": "simple", "cfg": 5.0, "shift": 16.0, "negative": WAN_NEGATIVE,
                 "defaults": {"steps": 20, "fast_steps": 6, "seconds": 5.0, "width": 864, "height": 480}},
    "wan_vace_small": {"graph": "wan_vace", "tell": [("patch_embedding.weight", "head.modulation", "vace_patch_embedding.weight")],
                       "channels": {"patch_embedding.weight": 16}, "width": 1536, "side": 16, "follows": True, "reference": True, "reference_weak": True,
                       "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
                       "fast": None, "fps": 16, "grid": (4, 1), "first_frame": True, "last_frame": True,
                       "sampler": "uni_pc", "scheduler": "simple", "cfg": 5.0, "shift": 16.0, "negative": WAN_NEGATIVE,
                       "defaults": {"steps": 20, "fast_steps": 20, "seconds": 5.0, "width": 864, "height": 480}},
    # HunyuanVideo 1.5 (8.3B): from words, from a picture, and from a picture in 8 steps (step
    # distilled). The three have the same tensors; hunyuan_kind tells them, and file_sampling the
    # guidance and the shift of each file. As ComfyUI's templates video_hunyuan_video_1.5_720p_t2v
    # and _i2v: euler/simple, 20 steps, CFG 6, 24 frames a second. A file distilled of its guidance has
    # the 50 steps its authors say it "must use ... to generate correct results".
    "hunyuan15_t2v": {"graph": "hunyuan15", "tell": [], "kind": "t2v", "side": 16,
                      "encoder": ("qwen_2.5_vl_7b",), "encoder2": ("byt5_small_glyphxl",), "clip_type": "hunyuan_video_15", "vae": ("hunyuanvideo15_vae",),
                      # lightx2v's LoRA was made at 480p for 4 steps, with a shift of 9.
                      "fast": ("hunyuanvideo1.5", "t2v", "lightx2v"), "fast_sampling": {"cfg": 1.0, "shift": 9.0},
                      "fps": 24, "grid": (4, 1), "first_frame": False, "last_frame": False,
                      "sampler": "euler", "scheduler": "simple", "cfg": 6.0, "shift": 7.0, "negative": "",
                      "defaults": {"steps": 20, "fast_steps": 4, "seconds": 5.0, "width": 864, "height": 480}},
    # Distilled of its guidance: half the time a step. The LoRA was not made for it and burns its colours, at any weight.
    "hunyuan15_t2v_cfg": {"graph": "hunyuan15", "tell": [], "kind": "t2v_cfg", "side": 16,
                          "encoder": ("qwen_2.5_vl_7b",), "encoder2": ("byt5_small_glyphxl",), "clip_type": "hunyuan_video_15", "vae": ("hunyuanvideo15_vae",),
                          "fast": None, "fps": 24, "grid": (4, 1), "first_frame": False, "last_frame": False,
                          "sampler": "euler", "scheduler": "simple", "cfg": 1.0, "shift": 7.0, "negative": "",
                          "defaults": {"steps": 50, "fast_steps": 50, "seconds": 5.0, "width": 864, "height": 480}},
    "hunyuan15_i2v": {"graph": "hunyuan15", "tell": [], "kind": "i2v", "side": 16,
                      "encoder": ("qwen_2.5_vl_7b",), "encoder2": ("byt5_small_glyphxl",), "clip_type": "hunyuan_video_15", "vae": ("hunyuanvideo15_vae",),
                      "clip_vision": ("sigclip_vision_patch14_384",), "fast": None, "fps": 24, "grid": (4, 1),
                      "first_frame": True, "last_frame": False, "picture_needed": True,
                      "sampler": "euler", "scheduler": "simple", "cfg": 6.0, "shift": 7.0, "negative": "",
                      "defaults": {"steps": 20, "fast_steps": 20, "seconds": 5.0, "width": 864, "height": 480}},
    "hunyuan15_i2v_cfg": {"graph": "hunyuan15", "tell": [], "kind": "i2v_cfg", "side": 16,
                          "encoder": ("qwen_2.5_vl_7b",), "encoder2": ("byt5_small_glyphxl",), "clip_type": "hunyuan_video_15", "vae": ("hunyuanvideo15_vae",),
                          "clip_vision": ("sigclip_vision_patch14_384",), "fast": None, "fps": 24, "grid": (4, 1),
                          "first_frame": True, "last_frame": False, "picture_needed": True,
                          "sampler": "euler", "scheduler": "simple", "cfg": 1.0, "shift": 7.0, "negative": "",
                          "defaults": {"steps": 50, "fast_steps": 50, "seconds": 5.0, "width": 864, "height": 480}},
    "hunyuan15_i2v_step": {"graph": "hunyuan15", "tell": [], "kind": "i2v_step", "side": 16,
                           "encoder": ("qwen_2.5_vl_7b",), "encoder2": ("byt5_small_glyphxl",), "clip_type": "hunyuan_video_15", "vae": ("hunyuanvideo15_vae",),
                           "clip_vision": ("sigclip_vision_patch14_384",), "fast": None, "fps": 24, "grid": (4, 1),
                           "first_frame": True, "last_frame": False, "picture_needed": True,
                           "sampler": "euler", "scheduler": "simple", "cfg": 1.0, "shift": 7.0, "negative": "",
                           "defaults": {"steps": 8, "fast_steps": 8, "seconds": 5.0, "width": 864, "height": 480}},
    # Wan 2.2 5B: words, or a picture to start on; 48 channels in, its own VAE.
    "wan22_5b": {"graph": "wan22", "tell": [("patch_embedding.weight", "head.modulation")], "channels": {"patch_embedding.weight": 48},
                 "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan2.2_vae", "wan_2.2_vae"),
                 "fast": None, "fps": 24, "grid": (4, 1), "first_frame": True, "last_frame": False,
                 "sampler": "uni_pc", "scheduler": "simple", "cfg": 5.0, "shift": 8.0, "negative": WAN_NEGATIVE,
                 "defaults": {"steps": 20, "fast_steps": 20, "seconds": 5.0, "width": 1344, "height": 768}},
    # Wan Animate 2: a character (the picture to start on) moved as the people of another film
    # move, its faces and hands too; a Wan 2.1 14B i2v file told apart by its metadata alone.
    # As ComfyUI's blueprint "Motion Transfer (Wan Animate 2 Distilled)": LCM, 10 steps, CFG 1.
    "wan_animate2": {"graph": "wan_animate2", "tell": [("patch_embedding.weight", "head.modulation", "img_emb.proj.0.weight")],
                     "model_type": "animate2", "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan",
                     "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"), "clip_vision": ("clip_vision_h",),
                     "fast": None, "fps": 16, "grid": (4, 1), "first_frame": True, "last_frame": False, "motion": True,
                     "sampler": "lcm", "scheduler": "simple", "cfg": 1.0, "shift": 5.0, "negative": WAN_NEGATIVE,
                     "defaults": {"steps": 10, "fast_steps": 10, "seconds": 5.0, "width": 480, "height": 864}},
    # SCAIL-2 (Wan 2.1 14B): a picture's character moved as somebody in a film moves, or put into the
    # film in their place. As ComfyUI's template "video_wan21_scail2_character_replacement": pieces of
    # 81 frames that share 5, euler/simple, shift 5, 40 steps with CFG 5, or 6 without it with lightx2v's
    # Wan 2.1 i2v LoRA at 0.8; SAM 3.1 finds who is who, the DPO LoRA goes on where it is on disk.
    "scail2": {"graph": "scail2", "tell": [("patch_embedding_mask.weight", "patch_embedding_pose.weight", "img_emb.proj.0.weight")], "side": 32,
               "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
               "clip_vision": ("clip_vision_h",), "tracker": ("sam3.1",), "always_lora": ("scail_2_dpo",),
               "fast": ("lightx2v", "i2v"), "fast_not": ("wan2.2", "wan22"), "fast_sampling": {"cfg": 1.0}, "fast_weight": 0.8,
               "fps": 16, "grid": (4, 1), "first_frame": True, "last_frame": False, "motion": True, "replaces": True,
               "sampler": "euler", "scheduler": "simple", "cfg": 5.0, "shift": 5.0, "negative": "",
               "defaults": {"steps": 40, "fast_steps": 6, "seconds": 5.0, "width": 480, "height": 864}},
    # Wan 2.1 image to video (14B, 480p or 720p): 36 channels in and CLIP vision features of the
    # picture. With a voice it talks: InfiniteTalk (a model patch) moves the lips, face and body
    # to the voice, at 25 frames a second as ComfyUI's template "video_wan2_1_infinitetalk" runs
    # it (lightx2v's LoRA, euler/normal, 6 steps, CFG 1), the film as long as the voice. With a
    # second voice two people speak, one after the other, each on its half of the picture
    # (InfiniteTalk multi, a mask for each speaker), the film as long as both voices.
    "wan_i2v": {"graph": "wan_i2v", "tell": [("patch_embedding.weight", "head.modulation", "img_emb.proj.0.weight")],
                "channels": {"patch_embedding.weight": 36}, "without": ("img_emb.emb_pos",),
                "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
                "clip_vision": ("clip_vision_h",), "talk": ("infinitetalk_single", "infinitetalk"), "talk_two": ("infinitetalk_multi",),
                # InfiniteTalk hears with the base Chinese wav2vec2 (13 layers), Wan S2V with the large one (25).
                "audio_encoder": ("chinese", "wav2vec2"),
                "fast": ("lightx2v", "i2v"), "fast_sampling": {"sampler": "euler", "scheduler": "normal", "cfg": 1.0},
                "fps": 16, "talk_fps": 25, "grid": (4, 1), "first_frame": True, "last_frame": False,
                "sampler": "uni_pc", "scheduler": "simple", "cfg": 5.0, "shift": 5.0, "negative": WAN_NEGATIVE,
                "defaults": {"steps": 20, "fast_steps": 6, "seconds": 5.0, "width": 864, "height": 480}},
    # Wan 2.1 first-last-frame (14B, 720p): from one picture to another, CLIP vision features of
    # both (img_emb.emb_pos tells it from image to video). As ComfyUI's template
    # wan2.1_flf2v_720_f16: uni_pc/simple, 20 steps, CFG 3, shift 8, 16 frames a second.
    "wan_flf2v": {"graph": "wan_flf2v", "tell": [("patch_embedding.weight", "head.modulation", "img_emb.emb_pos")],
                  "channels": {"patch_embedding.weight": 36},
                  "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
                  "clip_vision": ("clip_vision_h",), "fast": None, "fps": 16, "grid": (4, 1), "first_frame": True, "last_frame": True,
                  "sampler": "uni_pc", "scheduler": "simple", "cfg": 3.0, "shift": 8.0, "negative": WAN_NEGATIVE,
                  "defaults": {"steps": 20, "fast_steps": 20, "seconds": 3.0, "width": 1344, "height": 768}},
    # Wan 2.2 S2V (14B): a picture moved by a voice, its lips, face and body, the film as long as
    # the voice; its own audio encoder in the file, a wav2vec2 one beside it. As ComfyUI's
    # template "video_wan2_2_14B_s2v": pieces of 77 frames, each going on from the film so far,
    # uni_pc/simple, 20 steps, 16 frames a second; CFG 4.5 and shift 3 are its authors' (wan_s2v_14B.py),
    # the template has 6 and 8. With lightx2v's Wan 2.2 t2v LoRA (high noise) 4 steps at CFG 1 and the template's shift.
    "wan_s2v": {"graph": "wan_s2v", "tell": [("patch_embedding.weight", "head.modulation", "casual_audio_encoder.encoder.final_linear.weight")],
                "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
                "sound_driven": True, "audio_encoder": ("wav2vec2_large", "large_english"),
                "fast": ("lightx2v", "t2v", "high_noise"), "fast_sampling": {"cfg": 1.0, "shift": 8.0},
                "fps": 16, "talk_fps": 16, "grid": (4, 1), "first_frame": True, "last_frame": False,
                "sampler": "uni_pc", "scheduler": "simple", "cfg": 4.5, "shift": 3.0, "negative": WAN_NEGATIVE,
                "defaults": {"steps": 20, "fast_steps": 4, "seconds": 5.0, "width": 640, "height": 640}},
    # Wan 2.2 14B: two files, the high noise one for the first half of the steps and the low noise
    # one for the rest. As ComfyUI's templates video_wan2_2_14B_t2v, _i2v and _flf2v: euler/simple,
    # 20 steps, CFG 3.5, shift 5 (4 and 8 with a picture to end on); with lightx2v's pair of LoRAs
    # 4 steps at CFG 1, shift 5.
    "wan22_t2v": {"graph": "wan", "tell": [], "pair": True, "switch": 0.5,
                  "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
                  "fast": ("lightx2v", "t2v"), "fast_sampling": {"cfg": 1.0},
                  "fps": 16, "grid": (4, 1), "first_frame": False, "last_frame": False,
                  "sampler": "euler", "scheduler": "simple", "cfg": 3.5, "shift": 5.0, "negative": WAN_NEGATIVE,
                  "defaults": {"steps": 20, "fast_steps": 4, "seconds": 5.0, "width": 640, "height": 640}},
    "wan22_i2v": {"graph": "wan22_i2v", "tell": [], "pair": True, "switch": 0.5,
                  "encoder": ("umt5_xxl", "umt5"), "clip_type": "wan", "vae": ("wan_2.1_vae", "wan2.1_vae", "wan2_1_vae"),
                  "fast": ("lightx2v", "i2v"), "fast_sampling": {"cfg": 1.0, "shift": 5.0}, "last_sampling": {"cfg": 4.0, "shift": 8.0},
                  "fps": 16, "grid": (4, 1), "first_frame": True, "last_frame": True, "picture_needed": True,
                  "sampler": "euler", "scheduler": "simple", "cfg": 3.5, "shift": 5.0, "negative": WAN_NEGATIVE,
                  "defaults": {"steps": 20, "fast_steps": 4, "seconds": 5.0, "width": 640, "height": 640}},
    # LTX-Video (0.9.x): a checkpoint with its VAE inside, the T5 encoder beside it.
    "ltxv": {"graph": "ltxv", "tell": [("patchify_proj.weight", "adaln_single.linear.weight")], "without": ("audio_patchify_proj.weight",),
             "checkpoint": True, "encoder": ("t5xxl", "t5_xxl"), "clip_type": "ltxv",
             "fast": None, "fps": 24, "condition_fps": 25.0, "grid": (8, 1), "first_frame": True, "last_frame": False,
             "sampler": "euler", "cfg": 3.0,
             "negative": "low quality, worst quality, deformed, distorted, disfigured, motion smear, motion artifacts, fused fingers, bad anatomy, weird hand, ugly",
             "defaults": {"steps": 30, "fast_steps": 30, "seconds": 4.0, "width": 864, "height": 480}},
    # Its distilled files (0.9.6 to 0.9.8), told by their names alone: no guidance, and the 8 steps they were
    # distilled for, as the authors' configs/ltxv-*-distilled.yaml; the second pass at twice the size is not made here.
    "ltxv_distilled": {"graph": "ltxv", "tell": [], "checkpoint": True, "encoder": ("t5xxl", "t5_xxl"), "clip_type": "ltxv",
                       "fast": None, "fps": 24, "condition_fps": 25.0, "grid": (8, 1), "first_frame": True, "last_frame": False,
                       "sampler": "euler", "cfg": 1.0, "negative": "",
                       "sigmas": (1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0),
                       "defaults": {"steps": 8, "fast_steps": 8, "seconds": 4.0, "width": 864, "height": 480}},
    # LTX-2.5 (22B, distilled): the film with its sound, made at half the size, enlarged as a latent
    # and gone over once more. As ComfyUI's template video_ltx2_5_i2v: euler_ancestral at CFG 1 on
    # these very sigmas. With a picture to end on, as the blueprint "First & Last Frame to Video
    # (LTX-2.5)": one pass at the full size. Both sides are halved first, so each is a multiple of 64.
    "ltx25": {"graph": "ltx25", "tell": [("audio_patchify_proj.weight", "keyframes_abs_pos_embedding", "adaln_single.linear.weight")],
              "encoder": ("gemma4-12b-with-proj-ltx",), "clip_type": "ltxv", "vae": ("ltx-2.5-video-vae-bf16", "ltx-2.5-video-vae"),
              "audio_vae": ("ltx-2.5-audio-vae",), "latent_upscaler": ("ltx-2.5-latent-spatial",),
              "fast": None, "fps": 24, "grid": (8, 1), "sound": True, "first_frame": True, "last_frame": True, "sampler": "euler_ancestral",
              "sigmas": (1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0), "sigmas_large": (0.85, 0.725, 0.4219, 0.0),
              # GB of Windows' limit (nyxdiffusion.commit) the usual film was made within; at 22 there was none.
              "commit": 26,
              "side": 64, "sizes": (("landscape", 1280, 704), ("portrait", 704, 1280), ("square", 960, 960),
                                    ("small landscape", 960, 512), ("small portrait", 512, 960), ("large landscape", 1920, 1088)),
              "defaults": {"steps": 11, "fast_steps": 11, "seconds": 5.0, "width": 1280, "height": 704}},
}  # type: Dict[str, Dict[str, Any]]
# LTX-2.3 (22B): made as LTX-2.5 is, on the same sigmas, with Gemma 3 and a projection of its own
# before it. As ComfyUI's templates video_ltx2_3_t2v, _i2v and _flf2v: plain euler at CFG 1; the full
# model (dev) is run with the distilled LoRA at half strength, never without.
FAMILIES["ltx23"] = dict(
    FAMILIES["ltx25"], tell=[("audio_patchify_proj.weight", "prompt_adaln_single.linear.weight", "adaln_single.linear.weight")],
    without=("keyframes_abs_pos_embedding",), encoder=("gemma_3_12b", "gemma-3-12b"),
    encoder2=("ltx-2.3_text_projection", "ltx-2.3-22b-distilled_embeddings_connectors", "ltx-2.3-22b-dev_embeddings_connectors"),
    vae=("ltx23_video_vae", "ltx-2.3-22b-distilled_video_vae", "ltx-2.3-22b-dev_video_vae"),
    audio_vae=("ltx23_audio_vae", "ltx-2.3-22b-distilled_audio_vae", "ltx-2.3-22b-dev_audio_vae"),
    latent_upscaler=("ltx-2.3-spatial-upscaler-x2",), dev_lora=("ltx-2.3-22b-distilled", "ltx_2.3_22b_distilled"), sampler="euler")
# The same as Lightricks give it: a checkpoint with the VAEs and the projection inside.
FAMILIES["ltx23_full"] = dict(
    ((key, value) for key, value in FAMILIES["ltx23"].items() if key not in ("encoder2", "vae", "audio_vae")), checkpoint=True,
    tell=[FAMILIES["ltx23"]["tell"][0] + ("text_embedding_projection.video_aggregate_embed.weight",)])

# The step cache a film may be made with (nyxdiffusion.sampling), and the thresholds the page offers,
# with the one it starts with. Measured on Wan 2.1 1.3B, 30 steps, six films: 0.1 is 1.6 times as fast
# with clean pictures, 0.2 blurs here and there, 0.3 breaks hands and faces. MiniMax H3 has none: at
# 0.1 it skips next to nothing, at 0.2 coloured specks and ripples come at its usual size.
CACHE = "easycache"
CACHE_THRESHOLDS = (0.05, 0.2, 0.1)
SECONDS = (1.0, 15.0)    # the length a request may ask for
MAX_COUNT = 64           # films of one sheet, as many as pictures
MAX_BETWEEN = 4          # pictures a film passes through between its first and its last
ENLARGE = (1.5, 4.0)     # how many times larger a film is made by a video upscaler
ENLARGE_STEPS = (1.5, 2.0, 3.0, 4.0)
LONGEST_ENLARGED = 3840  # the longest side of an enlarged film, in pixels
# Frames put between frames (RIFE or FILM, ComfyUI's FrameInterpolate): the times as many frames
# offered, and the most frames a film so made may have (they are held in memory at once).
SMOOTH_STEPS = (2, 3, 4)
MOST_SMOOTHED = 1500
MAX_TEXT = 4000
MAX_WHO = 200  # letters of who in the film is meant (SCAIL-2)
# How a film follows another one (Wan VACE): what is read from each of its frames and given to the
# model; "film" gives the frames as they are, for one that is a control film already.
FOLLOWED = ("pose", "depth", "lines", "film")
MOST_WEIGHT = 10         # of a LoRA, either way
# What the LoRAs of each family are made for, as the index of the models says it.
LORA_LINES = {"minimax_h3": "MiniMax H3", "wan22_5b": "Wan 2.2 5B", "ltxv": "LTX-Video", "ltxv_distilled": "LTX-Video", "ltx25": "LTX-2", "ltx23": "LTX-2", "ltx23_full": "LTX-2",
              "hunyuan15_t2v": "HunyuanVideo 1.5", "hunyuan15_t2v_cfg": "HunyuanVideo 1.5", "hunyuan15_i2v": "HunyuanVideo 1.5", "hunyuan15_i2v_cfg": "HunyuanVideo 1.5", "hunyuan15_i2v_step": "HunyuanVideo 1.5",
              "wan_vace": "Wan 14B", "wan_vace_small": "Wan 1.3B", "wan_animate2": "Wan 14B", "scail2": "Wan 14B", "wan_i2v": "Wan 14B", "wan_flf2v": "Wan 14B", "wan_s2v": "Wan 14B", "wan22_t2v": "Wan 14B", "wan22_i2v": "Wan 14B"}
# The sizes offered, as ComfyUI's templates name them: (label, width, height). Each is a
# multiple of 32 on both sides, which every family here takes.
SIZES = [
    ("768p landscape", 1344, 768),
    ("768p portrait", 768, 1344),
    ("768p square", 1024, 1024),
    ("480p landscape", 864, 480),
    ("480p portrait", 480, 864),
    ("480p square", 640, 640),
]


# Wan models of a kind of their own, told as ComfyUI's model_detection tells them: a tensor of
# theirs, and the name they are called by. Not made here yet; without this list each would pass
# for the family whose tensors it has besides, and make noise or another film than asked.
WAN_NOT_YET = [
    ("control_adapter.conv.weight", "Wan Camera Control"),
    ("audio_proj.audio_proj_glob_1.layer.bias", "HuMo"),
    ("face_adapter.fuser_blocks.0.k_norm.weight", "Wan Animate"),
    ("patch_embedding_mask.weight", ""),  # SCAIL-2, made here, has the tensor of the line below too
    ("patch_embedding_pose.weight", "SCAIL"),
    ("patch_embedding_global.weight", "WanDancer"),
]
# RelayVSR is a Wan 2.2 5B too by the rest of its tensors, and enlarges films (upscaler_factor).
RELAY = "lq_proj_in.conv1.weight"
# Wan 2.2 14B is two files, one for the noisy steps and one for the rest. Their headers are those
# of a Wan 2.1 14B file, tensor for tensor: only the name of the file says which it is.
HALF = re.compile(r"(?<![a-z])(high|low)([ _.-]*noise)", re.IGNORECASE)
HALF_WORD = re.compile(r"(?<![a-z])(high|low)()(?![a-z])", re.IGNORECASE)
WAN22 = re.compile(r"wan[ _.-]*(?:video)?[ _.-]*v?2[ _.-]?2(?!\d)", re.IGNORECASE)
WAN_FUN = re.compile(r"(?<![a-z])fun(?![a-z])", re.IGNORECASE)
WAN_FAST = re.compile(r"lightx2v|lightning|(?<!\d)4[ _.-]?steps?(?![a-z])", re.IGNORECASE)
WAN_14B = 5120
WAN_5B = 3072
WAN22_CALLED = "Wan 2.2 14B"
LTX_DEV = re.compile(r"(?<![a-z])dev(?![a-z])", re.IGNORECASE)


def _halves_said(name):
    # type: (str) -> List[Any]
    """Where a file's name says which half of a Wan 2.2 pair it is."""
    return list(HALF.finditer(name)) or (list(HALF_WORD.finditer(name)) if WAN22.search(name) else [])


def half_of(name):
    # type: (str) -> str
    """"high" or "low", the half of a Wan 2.2 pair a file is by its name; "" where the name does
    not say, or says both."""
    said = set(one.group(1).lower() for one in _halves_said(name))
    return said.pop() if len(said) == 1 else ""


def other_half(name):
    # type: (str) -> str
    """The name of the file that makes a pair with this one, "" for a file that is no half."""
    if not half_of(name):
        return ""

    def swapped(one):
        word = "low" if one.group(1).lower() == "high" else "high"
        return (word.upper() if one.group(1).isupper() else word.capitalize() if one.group(1)[0].isupper() else word) + one.group(2)

    return (HALF if HALF.search(name) else HALF_WORD).sub(swapped, name)


def pair_name(name):
    # type: (str) -> str
    """What the pair a file belongs to is called: the file's name without its half."""
    stem, _ending = os.path.splitext(name)
    folders = []
    for part in re.split(r"[\\/]", (HALF if HALF.search(stem) else HALF_WORD).sub("\0", stem)):
        part = re.sub(r"([ _.-]*)\0([ _.-]*)", lambda one: (one.group(1) or one.group(2))[:1], part).strip(" _.-")
        if part:
            folders.append(part)
    return "%s (high + low noise)" % ("/".join(folders) or "Wan 2.2")


def paired(names):
    # type: (Iterable[str]) -> Tuple[Dict[str, Tuple[str, str]], List[str]]
    """({what the pair is called: (the high noise file, the low noise one)}, the files left
    without the other half). Two files are a pair when only the half differs in their names."""
    here = dict((name.replace("\\", "/").lower(), name) for name in names)
    pairs, alone = {}, []  # type: Dict[str, Tuple[str, str]], List[str]
    for key, name in sorted(here.items()):
        other = here.get(other_half(key))
        if other is None:
            alone.append(name)
        elif half_of(name) == "high":
            called = pair_name(name)
            pairs[called if called not in pairs else name] = (name, other)
    return pairs, alone


# A LoRA for Wan 2.2 14B is mostly two files too, named more freely than the models: StyleHigh and
# StyleLow, style-H and style-L, style_HN and style_LN. Such a name says a half only where the file
# with the other word is here as well; HALF does alone, and so does HALF_WORD beside "Wan 2.2".
LORA_HALVES = (HALF, HALF_WORD, re.compile(r"(?<=[a-z0-9])(High|Low)()(?![a-z])"), re.compile(r"(?<![A-Za-z])(HN|LN|H|L)()(?![A-Za-z])", re.IGNORECASE))
# "Wan2.2 high quality": no half.
HIGH_WHAT = re.compile(r"(high|low)[ _.-]*(quality|res|def|detail|contrast|speed|poly|key|angle|light|motion|vram)", re.IGNORECASE)
# How long a file was trained, at the end of its name: the halves of a pair may differ in it.
TRAINED = re.compile(r"[ _.-]+(?:e|ep|epoch|steps?)?[ _.-]*\d+(?=(?:\.safetensors)?$)", re.IGNORECASE)
OTHER_WORD = {"high": "low", "low": "high", "h": "l", "l": "h", "hn": "ln", "ln": "hn"}


def lora_halves(names, files=None):
    # type: (Iterable[str], Optional[Mapping[str, str]]) -> Dict[str, Dict[str, str]]
    """Of the names LoRAs are called by, those of one half of a pair for Wan 2.2 14B: {name: {"half":
    "high" or "low", "other": the name of the other file, "missing": what it would be called when it is
    not here}}. `files`: lora_names.shared(), the paths of those that share a file's name. Halves trained
    for different times (style_high_20, style_low_30) are a pair where there is one of each alone."""
    names = list(names)
    paths = dict((name, (files or {}).get(name, name).replace("\\", "/")) for name in names)
    here = dict((path.lower(), name) for name, path in paths.items())
    alike = {}  # type: Dict[str, List[str]]
    for path, name in here.items():
        alike.setdefault(TRAINED.sub("", path), []).append(name)

    def swapped(one):
        word = OTHER_WORD[one.group(1).lower()]
        return (word.upper() if one.group(1).isupper() else word.capitalize() if one.group(1)[0].isupper() else word) + one.group(2)

    found = {}
    for name, path in paths.items():
        for way in LORA_HALVES:
            said = set(one.group(1).lower()[0] for one in way.finditer(path))
            if len(said) != 1:
                continue
            missing = way.sub(swapped, path)
            other = here.get(missing.lower())
            if other is None and not HIGH_WHAT.search(path) and len(alike[TRAINED.sub("", path.lower())]) == 1:
                near = alike.get(TRAINED.sub("", missing.lower()), [])
                other = near[0] if len(near) == 1 else None
            if other is None and way is not HALF and not (way is HALF_WORD and WAN22.search(path) and not HIGH_WHAT.search(path)):
                continue
            about = {"half": "high" if said.pop() == "h" else "low"}
            found[name] = dict(about, other=other) if other is not None else dict(about, missing=missing.rsplit("/", 1)[-1])
            break
    return found


def lora_places(tags, names, files=None, pair=False, aliases=None):
    # type: (Iterable[Tuple[str, float]], Iterable[str], Optional[Mapping[str, str]], bool, Optional[Mapping[str, str]]) -> List[Dict[str, Any]]
    """Where the LoRAs of a film's words go: [{"name", "weight", "on"}] in the order of the tags, "on"
    the name of the LoRA for each file of the model, None for a file it does not touch. On a model of
    two files (`pair`) one of a pair brings the other half with it, at the same weight, unless the
    words name that one too; one whose other half is not here goes on its own half alone; one that
    does not say a half goes on both. One named twice has its weights added up. A name that is not here has
    "on": []. aliases: lora_names.Aliases."""
    names, files = list(names), files or {}
    halves = lora_halves(names, files) if pair else {}
    called = [(lora_names.find(name, names, files, aliases), name, weight) for name, weight in tags]
    asked = set(name for name, _written, _weight in called if name)
    places, seen = [], {}  # type: List[Dict[str, Any]], Dict[str, Dict[str, Any]]
    for name, written, weight in called:
        if name in seen:
            seen[name]["weight"] = round(float(seen[name]["weight"]) + float(weight), 4)
            continue
        place = {"name": name or written, "weight": weight, "on": []}  # type: Dict[str, Any]
        places.append(place)
        if name is None:
            continue
        seen[name] = place
        half = halves.get(name)
        if half:
            other = half.get("other")
            other = None if other in asked else other
            place["half"] = half["half"]
            if half.get("missing"):
                place["missing"] = half["missing"]
            place["on"] = [name, other] if half["half"] == "high" else [other, name]
        else:
            place["on"] = [name] * (2 if pair else 1)
    return places


def loras_told(places, layers=None):
    # type: (Iterable[Dict[str, Any]], Optional[Mapping[str, Tuple[int, int]]]) -> List[Dict[str, Any]]
    """What a film keeps of its LoRAs, from lora_places(): their weights and files, the half one went
    on alone, and {file: (layers that fit, layers it has)} of those that did not fit whole."""
    told = []
    for place in places:
        on = [one for one in place["on"] if one]
        about = {"name": place["name"], "weight": place["weight"], "files": sorted(set(on), key=on.index)}
        if None in place["on"]:
            about["half"] = place["half"]
            if place.get("missing"):
                about["missing"] = place["missing"]
        found = [(layers or {}).get(one) for one in about["files"]]
        fit, of = sum(one[0] for one in found if one), sum(one[1] for one in found if one)
        if fit < of:
            about["layers"] = [fit, of]
        told.append(about)
    return told


def lora_problem(prompt, names, files=None, aliases=None):
    # type: (str, Iterable[str], Optional[Mapping[str, str]], Optional[Mapping[str, str]]) -> str
    """Why no film can be made with the LoRAs of a prompt, for the page; "" for nothing: one that is
    not here, a weight that changes over the steps or by block, a weight that is no number."""
    names = list(names)
    for tag in lora_names.LORA_TAG.finditer(prompt or ""):
        name, told = tag.group(1).strip(), lora_names.said(tag.group(2))
        weight = told.unet  # a film's LoRAs are put on the model alone
        if lora_names.find(name, names, files or {}, aliases) is None:
            return "The LoRA %s is not here: put it in the loras folder, or take it out of the prompt." % name
        if "@" in weight + told.te:
            return "The weight of the LoRA %s changes over the steps: a video takes one weight for the whole of it." % name
        if re.search(r":\s*lbw\s*=", tag.group(0), re.IGNORECASE):
            return "The LoRA %s has weights by block: a video takes one weight for all of it." % name
        try:
            fine = not weight or abs(float(weight)) <= MOST_WEIGHT  # not for nan
        except ValueError:
            fine = False
        if not fine:
            return "The weight of the LoRA %s is not a number from -%d to %d: %s." % (name, MOST_WEIGHT, MOST_WEIGHT, weight)
    return ""


def kept_words(prompt):
    # type: (str) -> str
    """A prompt no longer than MAX_TEXT, with the LoRAs of what was cut off kept after it."""
    if len(prompt) <= MAX_TEXT:
        return prompt
    tags = [one for one in lora_names.LORA_TAG.finditer(prompt)]
    end = next((one.start() for one in tags if one.start() < MAX_TEXT < one.end()), MAX_TEXT)
    left = [one.group(0) for one in tags if one.start() >= end]
    return ", ".join([prompt[:end]] + left)


def line_of(family, header=None):
    # type: (str, Any) -> str
    """What the LoRAs for a model of this family are said to be made for (model_index.video_line);
    Wan 2.1 from words alone comes in two widths, told by the header."""
    if family == "wan_t2v" and header is not None:
        return model_index.video_line(dict((name.replace("model.diffusion_model.", ""), (about or {}).get("shape") or []) for name, about in header.items()))
    return LORA_LINES.get(family, "")


def is_sam3(header):
    # type: (Any) -> bool
    """Whether a file is SAM 3, which finds and follows things by words: a helper, no model that draws."""
    return isinstance(header, dict) and "detector.backbone.language_backbone.encoder.ln_final.weight" in header


def _wan_shape(header):
    # type: (Any) -> Tuple[Any, List[int]]
    """(what gives the shape of a tensor or None, that of the patches) of a Wan model's header;
    no patches for any other file."""
    shapes = header if isinstance(header, dict) else {}

    def shape(one):
        return next(((about or {}).get("shape") or [] for key, about in shapes.items() if key == one or key.endswith("." + one)), None)

    patches = shape("patch_embedding.weight")
    return shape, patches if patches and len(patches) > 1 and shape("head.modulation") is not None else []


def half_family(name, header):
    # type: (str, Any) -> str
    """The family of a file that is one of the two of Wan 2.2 14B, "" for any other: from a
    picture 36 channels without Wan 2.1's CLIP features, from words 16 and a name that says
    which half it is (without one it is a Wan 2.1)."""
    shape, patches = _wan_shape(header)
    if not patches or patches[0] != WAN_14B or patches[1] not in (16, 36) or not_yet(name, header):
        return ""
    if any(shape(one) is not None for one in ("img_emb.proj.0.weight", "casual_audio_encoder.encoder.final_linear.weight", "vace_patch_embedding.weight")):
        return ""
    if patches[1] == 36:
        return "wan22_i2v"
    return "wan22_t2v" if half_of(name) else ""


def _hunyuan_said(name, header):
    # type: (str, Any) -> str
    """What a file of HunyuanVideo 1.5 says of itself: its metadata, as ComfyUI's files have it
    ("hunyuanvideo1.5_480p_i2v_step_distilled"), else its name (a GGUF has no such metadata)."""
    told = str(((header.get("__metadata__") or {}) if isinstance(header, dict) else {}).get("model_type") or "")
    return (told if "hunyuan" in told.lower() else re.split(r"[\\/]", name)[-1]).lower()


def hunyuan_kind(name, header):
    # type: (str, Any) -> str
    """What a model of HunyuanVideo 1.5 makes a film from: "t2v", "t2v_cfg" (distilled of its
    guidance), "i2v", "i2v_cfg" or "i2v_step" (from a picture, in few steps); "" for any other file and for one that does not say it."""
    shape, _patches = _wan_shape(header)
    patches = shape("img_in.proj.weight")
    if not patches or len(patches) != 5 or patches[1] != 65 or shape("vision_in.proj.0.weight") is None:
        return ""
    said = _hunyuan_said(name, header)
    if "i2v" in said:
        return "i2v_step" if re.search(r"step[ _.-]*distil", said) else "i2v_cfg" if "distil" in said else "i2v"
    return "" if "t2v" not in said else "t2v_cfg" if "distil" in said else "t2v"


def family_of(name, header, checkpoint=False):
    # type: (str, Any, bool) -> Optional[str]
    """family_of_names(), and the families a file's name or metadata alone tells."""
    kind = "" if checkpoint else hunyuan_kind(name, header)
    family = "hunyuan15_%s" % kind if kind else family_of_names(header, checkpoint)
    return "ltxv_distilled" if family == "ltxv" and "distil" in re.split(r"[\\/]", name)[-1].lower() else family


def file_sampling(name, header):
    # type: (str, Any) -> Dict[str, float]
    """What a file is sampled with in place of its family's values: HunyuanVideo 1.5 without guidance
    where it is distilled of it, and with the shift its authors give for its size (the one of few steps has 7 at 480p too)."""
    kind = hunyuan_kind(name, header)
    if not kind:
        return {}
    said = _hunyuan_said(name, header)
    made = {"shift": 7.0 if kind == "i2v_step" else 5.0 if "480p" in said else 9.0 if kind.startswith("t2v") and "720p" in said else 7.0}
    if "distil" in said:
        made["cfg"] = 1.0
    return made


def _not_wan_yet(name, shape, header=None):
    # type: (str, Callable[[str], Any], Any) -> str
    """not_yet() for the video models that are no Wan: LTX with sound, and HunyuanVideo, whose
    patches have a time side where those of the picture model HunyuanImage have none."""
    if shape("audio_patchify_proj.weight") is not None and shape("adaln_single.linear.weight") is not None:
        if shape("keyframes_abs_pos_embedding") is None:
            return "" if shape("prompt_adaln_single.linear.weight") is not None else "LTX-2"
        # The full model has the tensors and the metadata of the distilled one: only its name says it.
        return "LTX-2.5 dev" if is_ltx_dev(name) else ""
    patches = shape("img_in.proj.weight")
    if shape("txt_in.individual_token_refiner.blocks.0.norm1.weight") is not None and patches and len(patches) == 5:
        if shape("vision_in.proj.0.weight") is None:
            return "HunyuanVideo"
        # 32 channels of the film to enlarge, twice, and a mask; 65 for the models that make one.
        if patches[1] == 98:
            return "HunyuanVideo 1.5 super-resolution"
        if shape("double_blocks.0.img_attn_q.weight") is not None:  # the queries, keys and values apart: the core reads them as one
            return "HunyuanVideo 1.5 in the layout of LightX2V"
        return "" if hunyuan_kind(name, header) else "HunyuanVideo 1.5 whose name says neither t2v nor i2v"
    return ""


def not_yet(name, header):
    # type: (str, Any) -> str
    """What a video model that is not made with here yet is called, by its file's name and header;
    "" for any other file."""
    shape, patches = _wan_shape(header)
    if not patches:
        return _not_wan_yet(name, shape, header)
    for tensor, called in WAN_NOT_YET:
        if shape(tensor) is not None:
            return called
    if shape("vace_patch_embedding.weight") is not None:
        # Wan 2.2's VACE is a pair with the very tensors of the 2.1: only the names say it.
        return "Wan 2.2 VACE" if half_of(name) or WAN22.search(name) else ""
    if shape("ref_conv.weight") is not None or (patches[1] in (48, 52) and patches[0] != WAN_5B):
        return "Wan Fun Control"
    if patches[0] != WAN_14B or shape("img_emb.proj.0.weight") is not None or shape("casual_audio_encoder.encoder.final_linear.weight") is not None:
        return ""
    if patches[1] == 36 and WAN_FUN.search(name):
        return "Wan 2.2 Fun"
    # A pair with a fast LoRA already in it: at the steps and the CFG of the plain one it is burnt.
    if (patches[1] == 36 or (patches[1] == 16 and half_of(name))) and WAN_FAST.search(name):
        return WAN22_CALLED + ", 4 steps"
    return ""


def is_ltx_dev(name):
    # type: (str) -> bool
    """Whether a file of LTX is the full model rather than the distilled one: only its name says it."""
    return bool(LTX_DEV.search(name)) and "distill" not in name.lower()


def half_called(name):
    # type: (str) -> str
    """What a file of Wan 2.2 14B that has no other half here is called."""
    half = half_of(name)
    return "%s, %s noise" % (WAN22_CALLED, half) if half else WAN22_CALLED


def why_not_yet(name, called):
    # type: (str, str) -> str
    """Why a model of not_yet(), or half a pair (half_called), makes no films, for the page."""
    if called == half_called(name) and half_of(name):
        return "The model %s is one of the two files of Wan 2.2 14B. The other one is missing: %s." % (name, other_half(name))
    if called == WAN22_CALLED:
        return "The model %s is one of the two files of Wan 2.2 14B, but its name does not say which: it needs high_noise or low_noise in it." % name
    return "The model %s is a %s model: such models are not supported yet." % (name, called)


def why_gone(name, later):
    # type: (str, Dict[str, str]) -> str
    """Why a video model asked for by name makes no films, from what else is here ({name: what it
    is}, video_later): the file itself is one of those, or the name is a pair's and one of its two
    files is left, so the other can be named. "" when nothing here says."""
    if name in later:
        return why_not_yet(name, later[name])
    left = next((one for one, called in sorted(later.items()) if half_of(one) and called == half_called(one) and pair_name(one) == name), None)
    return why_not_yet(left, later[left]) if left else ""


def family_of_names(names, checkpoint=False):
    # type: (Any, bool) -> Optional[str]
    """The video family of a model by its tensors (the header of its file: their names, or
    {name: {"shape": [...]}} where the shapes tell families apart), or None. With checkpoint,
    only the families whose models are checkpoints; else only the others."""
    shapes = names if isinstance(names, dict) else {}
    present = set(names)
    own = next((called for one, called in [(RELAY, "RelayVSR")] + WAN_NOT_YET if any(name == one or name.endswith("." + one) for name in present)), "")
    if own:
        return None
    # A file may say what it is in its metadata (ComfyUI reads {"config": {"transformer": {"model_type"}}}).
    told = ""
    try:
        told = str(json.loads((shapes.get("__metadata__") or {}).get("config") or "{}").get("transformer", {}).get("model_type") or "")
    except (ValueError, AttributeError, TypeError):
        told = ""

    def found(one):
        return [name for name in present if name == one or name.endswith("." + one)]

    for family, parts in FAMILIES.items():
        if bool(parts.get("checkpoint")) != checkpoint or any(found(one) for one in parts.get("without", ())):
            continue
        # A family told by its metadata takes only files that say so; the others none that say so.
        known = told if any(one.get("model_type") == told for one in FAMILIES.values()) else ""
        if (parts.get("model_type") or "") != known:
            continue
        for needed in parts["tell"]:
            if not all(found(one) for one in needed):
                continue
            fits = True
            for one, count in (parts.get("channels") or {}).items():
                shape = [(shapes.get(name) or {}).get("shape") or [] for name in found(one)]
                fits = fits and any(len(side) > 1 and side[1] == count and parts.get("width", side[0]) == side[0] for side in shape)
            if fits:
                return family
    return None


def frames_for(family, seconds):
    # type: (str, float) -> int
    """The frames a film of so many seconds has with this family: MiniMax H3 takes 17k + 5 frames,
    Wan 4k + 1, LTX-Video 8k + 1 (the family's grid). ComfyUI's workflows round the seconds to
    frames and go up to the next such count, as is done here; a film has more than one frame."""
    parts = FAMILIES[family]
    step, plus = parts["grid"]
    frames = max(2, int(round(float(seconds) * parts["fps"])))
    while frames % step != plus % step:
        frames += 1
    return frames


def fitted_size(width, height, side=32):
    # type: (int, int, int) -> Tuple[int, int]
    """A size each side of which is a multiple of `side`, the nearest to the one given."""
    return (max(side, int(round(width / float(side))) * side), max(side, int(round(height / float(side))) * side))


def clean(body, family, seed=None):
    # type: (Any, str, Optional[int]) -> Dict[str, Any]
    """The request of a sheet of films as it is made and kept, from what the page sent; each value
    is checked and brought into its range, a missing one taken from the family's defaults."""
    body = body if isinstance(body, dict) else {}
    parts = FAMILIES[family]
    defaults = parts["defaults"]

    def number(key, low, high, usual, kind=float):
        value = body.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            value = usual
        return kind(max(low, min(high, value)))

    width, height = fitted_size(number("width", 256, 2048, defaults["width"], int), number("height", 256, 2048, defaults["height"], int),
                                parts.get("side", 32))
    fast = body.get("fast") is True
    steps = number("steps", 1, 100, defaults["fast_steps"] if fast else defaults["steps"], int)
    given_seed = body.get("seed")
    if isinstance(given_seed, bool) or not isinstance(given_seed, int) or given_seed < 0:
        given_seed = random.randrange(0, 2 ** 31) if seed is None else seed
    given_seed = min(given_seed, seeds.MOST)
    seconds = round(number("seconds", SECONDS[0], SECONDS[1], defaults["seconds"]), 2)
    request = {
        "prompt": kept_words(str(body.get("prompt") or "")),
        "model": str(body.get("model") or ""),
        "family": family,
        "width": width,
        "height": height,
        "seconds": seconds,
        "frames": frames_for(family, seconds),
        "fps": parts["fps"],
        "steps": steps,
        "fast": fast,
        "seed": int(given_seed),
        "count": number("count", 1, MAX_COUNT, 1, int),
        "first": str(body.get("first") or "") if parts.get("first_frame") else "",
        "last": str(body.get("last") or "") if parts.get("last_frame") else "",
        # A film carried on from the end of another (a film of the library, by id): its last
        # frame is the first picture, so a picture to start on is not taken beside it.
        "after": str(body.get("after") or "") if parts.get("first_frame") else "",
        # The film whose motion the character takes (Wan Animate), a film of the library by id.
        # Of a film that follows another (Wan VACE): that film.
        "motion_from": str(body.get("motion_from") or "") if parts.get("motion") or parts.get("follows") else "",
        # The voice the picture speaks or sings (InfiniteTalk): a sound or a film of the library.
        "voice": str(body.get("voice") or "") if parts.get("talk") or parts.get("sound_driven") else "",
        # A second voice, spoken after the first by the person on the other half of the picture;
        # first_side says on which half the first speaker is.
        "voice2": str(body.get("voice2") or "") if parts.get("talk_two") and body.get("voice") else "",
        "first_side": "right" if body.get("first_side") == "right" else "left",
    }
    # Which part of a picture of another shape is kept: 0 its left or top, 1 its right or bottom.
    for key in ("first_crop", "last_crop"):
        at = body.get(key)
        if (request[key[:-5]] and isinstance(at, (list, tuple)) and len(at) == 2
                and all(isinstance(one, (int, float)) and not isinstance(one, bool) and one == one for one in at)):
            request[key] = [round(max(0.0, min(1.0, float(one))), 3) for one in at]
    if parts.get("follows") and request["motion_from"]:
        request["follow"] = body["follow"] if body.get("follow") in FOLLOWED else FOLLOWED[0]
    if parts.get("replaces"):
        request["replace"] = body.get("replace") is True
        who = str(body.get("who") or "").strip()[:MAX_WHO]
        if who:
            request["who"] = who
    if parts.get("reference") and body.get("reference"):
        request["reference"] = str(body["reference"])
    if parts.get("sound"):
        request["sound"] = body.get("sound") is not False
        for key in ("sound_words", "speech"):
            said = str(body.get(key) or "").strip()[:MAX_TEXT] if request["sound"] else ""
            if said:
                request[key] = said
    cached = caching(family, dict(request, sampling=body.get("sampling")))
    if cached:
        request["sampling"] = cached
    if parts.get("sigmas"):  # the steps are those of its schedule, whatever is asked
        request["steps"] = len(parts["sigmas"]) - 1 + (len(parts["sigmas_large"]) - 1 if parts.get("sigmas_large") and not request["last"] else 0)
    if request["after"]:
        request["first"] = ""
    # Keyframes: pictures the film passes through, in order, between its first and its last; it
    # is made as one stretch from each to the next, joined afterwards.
    between = body.get("between")
    request["between"] = ([str(one) for one in between if isinstance(one, str) and one][:MAX_BETWEEN]
                          if isinstance(between, list) and (request["first"] or request["after"]) and request["last"] and not request.get("follow") else [])
    return request


def sampling_of(request, ends):
    # type: (Dict[str, Any], bool) -> Dict[str, Any]
    """A family as this request samples it: with its own values for a picture to end on (`ends`),
    and over them those of the fast LoRA, as its makers sample it."""
    parts = FAMILIES[request["family"]]
    made = dict(parts, **((parts.get("last_sampling") or {}) if ends else {}))
    return dict(made, **((parts.get("fast_sampling") or {}) if request.get("fast") else {}))


def switched(steps, share):
    # type: (int, float) -> int
    """After how many steps the second file of a pair goes on: a share of them, one at least."""
    return max(1, min(int(steps), int(round(steps * share))))


def caching(family, request):
    # type: (str, Dict[str, Any]) -> Dict[str, Any]
    """The step cache of a request as sampling.apply takes it, {} for none: ComfyUI's EasyCache, on
    the families it was tried on, and not beside a fast LoRA, whose few steps leave none to skip."""
    if not FAMILIES[family].get("cache") or request.get("fast"):
        return {}
    asked = request.get("sampling")
    kept = (sampling.clean(asked) or {}).get(CACHE)
    if not kept:
        return {}
    least, most, usual = CACHE_THRESHOLDS
    told = isinstance(asked[CACHE], dict) and "reuse_threshold" in asked[CACHE]
    return {CACHE: dict(kept, reuse_threshold=max(least, min(most, kept["reuse_threshold"])) if told else usual)}


def words_of(request):
    # type: (Dict[str, Any]) -> str
    """What the model is told: the prompt without the tags of its LoRAs, and after it what is heard
    and what is said, for the models that make the sound with the film and take one text for both."""
    words = [str(request.get("prompt") or "")]
    if lora_names.LORA_TAG.search(words[0]):  # else word for word as written
        words[0] = lora_names.split_loras(words[0])[0]
    if request.get("sound_words"):
        words.append("Sound: %s" % request["sound_words"])
    if request.get("speech"):
        words.append('Spoken words: "%s"' % request["speech"])
    return "\n".join(words)


def cropped(picture, size, at):
    # type: (Any, Tuple[int, int], Any) -> Any
    """A picture (PIL) cut to the shape of `size` (width, height), the part kept told by `at`
    ([x, y], 0 to 1); as it is when nothing is told, so the engine cuts it round the middle."""
    if picture is None or not at:
        return picture
    width, height = picture.size
    shape = size[0] / float(size[1])
    if width / float(height) > shape:
        kept = (max(1, int(round(height * shape))), height)
    else:
        kept = (width, max(1, int(round(width / shape))))
    left, top = int(round((width - kept[0]) * at[0])), int(round((height - kept[1]) * at[1]))
    return picture.crop((left, top, left + kept[0], top + kept[1]))


def fit_to_motion(request, frames, fps):
    # type: (Dict[str, Any], int, float) -> None
    """A request whose motion comes from a film of `frames` at `fps`: made at the film's rate, as
    long as asked but no longer than the film, on the family's grid (4k + 1), at least 5 frames."""
    fps = float(fps) or float(request["fps"])
    wanted = min(int(round(float(request["seconds"]) * fps)), int(frames))
    count = max(5, ((max(1, wanted) - 1) // 4) * 4 + 1)
    request["fps"] = int(round(fps)) if abs(fps - round(fps)) < 1e-6 else fps
    request["frames"] = count
    request["seconds"] = round(count / fps, 2)


def pieces_of(total, piece, shared):
    # type: (int, int, int) -> List[int]
    """How long each piece of a film of `total` frames (4k + 1) is, when a piece has `piece` frames at
    most and all but the first begin with the last `shared` of the one before."""
    lengths, made = [], 0
    while made < total:
        length = min(piece, total - made + (shared if made else 0))
        lengths.append(length)
        made += length - (shared if made else 0)
    return lengths


def fit_to_followed(request, seconds):
    # type: (Dict[str, Any], float) -> None
    """A request that follows a film of `seconds` (Wan VACE): at the family's own rate, whatever that
    of the film, as long as asked but no longer than the film, on the grid (4k + 1), at least 5 frames."""
    fps = float(request["fps"])
    wanted = int(round(min(float(request["seconds"]), float(seconds)) * fps + 1))
    request["frames"] = max(5, ((max(1, wanted) - 1) // 4) * 4 + 1)
    request["seconds"] = round(request["frames"] / fps, 2)


def frames_at(path, fps, count, size):
    # type: (str, float, int, Tuple[int, int]) -> List[Any]
    """`count` pictures (PIL) of a film, `fps` of them a second whatever its own rate, each filled into
    `size` and cut round the middle; fewer when the film ends before. Read one by one: a long or a large
    film takes no memory."""
    from PIL import ImageOps

    taken = []  # type: List[Any]
    with films_in.opened(path) as film:
        start = None
        before = None
        for frame in film.decode(film.streams.video[0]):
            at = frame.time or 0.0
            start = at if start is None else start
            # Each moment is seen in the last frame that began by then, as a player shows it.
            while before is not None and len(taken) < count and len(taken) / float(fps) < at - start - 1e-6:
                taken.append(ImageOps.fit(before.to_image().convert("RGB"), size, 3))
            if len(taken) >= count:
                return taken
            before = frame
        length = float(film.streams.video[0].duration * film.streams.video[0].time_base) if film.streams.video[0].duration else 0.0
        while before is not None and len(taken) < count and len(taken) / float(fps) < max(length, (before.time or 0.0) - (start or 0.0) + 1e-3):
            taken.append(ImageOps.fit(before.to_image().convert("RGB"), size, 3))
    return taken


def fit_to_voice(request, seconds):
    # type: (Dict[str, Any], float) -> None
    """A request that speaks a voice of `seconds`: at the family's talking rate, as long as the
    voice (no longer than a request may be), on the grid (4k + 1), at least 5 frames."""
    fps = FAMILIES[request["family"]].get("talk_fps") or request["fps"]
    wanted = int(round(min(float(seconds), SECONDS[1]) * fps))
    count = max(5, ((max(1, wanted) - 1) // 4) * 4 + 1)
    request["fps"] = fps
    request["frames"] = count
    request["seconds"] = round(count / float(fps), 2)


def is_upscaler(names):
    # type: (Iterable[str]) -> bool
    """Whether the tensors of a diffusion model are SeedVR2's (3B or 7B), by the blocks ComfyUI's
    model detection tells it by."""
    ends = ("blocks.31.mlp.all.proj_in_gate.weight", "blocks.35.mlp.all.proj_in_gate.weight", "blocks.35.mlp.vid.proj_out.weight")
    return any(name.endswith(ends) for name in names)


def upscaler_factor(header):
    # type: (Dict[str, Any]) -> int
    """How many times larger RelayVSR makes a film: each of its models knows one factor, told by the
    width of the part that takes in the small frames. 0 for any other model."""
    for name, about in header.items():
        if (name == RELAY or name.endswith("." + RELAY)) and isinstance(about, dict):
            shape = about.get("shape") or []
            return math.isqrt(int(shape[1]) // 3) // 4 if len(shape) > 1 else 0
    return 0


def is_relay_decoder(header, factor):
    # type: (Dict[str, Any], int) -> bool
    """Whether a file is the decoder of RelayVSR for this factor. Those of ×2 and ×4 have the same
    tensors; only the metadata says which it is."""
    if not any(name.endswith("lr_encoder.layers.0.weight") for name in header):
        return False
    try:
        return int(json.loads((header.get("__metadata__") or {}).get("config") or "{}")["upscale_factor"]) == factor
    except (ValueError, KeyError, TypeError, AttributeError):
        return False


def enlarged_by_own(width, height, factor):
    # type: (int, int, int) -> Tuple[int, int, float]
    """(width, height, scale) of a film enlarged by a model that knows one factor alone. A film that
    would pass LONGEST_ENLARGED is made smaller first, so both sides stay a multiple of the factor."""
    scale = min(float(factor), LONGEST_ENLARGED / float(max(1, width, height)))
    given = [max(1, int(side * scale / factor + 1e-6)) for side in (width, height)]
    return given[0] * factor, given[1] * factor, round(scale, 3)


def enlarged_size(width, height, scale):
    # type: (int, int, float) -> Tuple[int, int, float]
    """(width, height, scale) of a film enlarged `scale` times: the scale brought into ENLARGE and
    lowered so the longest side stays within LONGEST_ENLARGED, each side even (H.264 needs it)."""
    if isinstance(scale, bool) or not isinstance(scale, (int, float)) or scale != scale:
        scale = 2.0
    scale = max(ENLARGE[0], min(ENLARGE[1], float(scale)))
    scale = min(scale, LONGEST_ENLARGED / float(max(1, width, height)))
    return max(2, int(round(width * scale / 2.0)) * 2), max(2, int(round(height * scale / 2.0)) * 2), round(scale, 3)


def factors_of(upscalers):
    # type: (Iterable[str]) -> Dict[str, int]
    """{name: the one factor it knows, 0 for any} of the models that enlarge films."""
    return dict(upscalers) if isinstance(upscalers, dict) else dict.fromkeys(upscalers, 0)


def in_order(upscalers):
    # type: (Iterable[str]) -> List[str]
    """The models that enlarge films by name, those that take any scale first: the first is used
    where none is asked for."""
    factors = factors_of(upscalers)
    return sorted(factors, key=lambda name: (bool(factors[name]), name.lower()))


def smoothed_times(times, frames):
    # type: (Any, int) -> int
    """How many times as many frames a film of `frames` frames is made: `times` brought into
    SMOOTH_STEPS (2 when it is not a number) and lowered while the film would pass
    MOST_SMOOTHED frames; 0 when even twice as many would."""
    if isinstance(times, bool) or not isinstance(times, (int, float)) or times != times:
        times = SMOOTH_STEPS[0]
    times = max(SMOOTH_STEPS[0], min(SMOOTH_STEPS[-1], int(round(times))))
    frames = max(1, int(frames))
    while times >= SMOOTH_STEPS[0] and (frames - 1) * times + 1 > MOST_SMOOTHED:
        times -= 1
    return times if times >= SMOOTH_STEPS[0] else 0


def describe(request):
    # type: (Dict[str, Any]) -> str
    """How a film was made, in the A1111 family's way of writing it: the prompt, then a line of
    settings. Kept in the PNG of its first frame."""
    settings = [("Steps", request.get("steps")), ("Seed", request.get("seed")),
                ("Size", "%sx%s" % (request.get("width"), request.get("height"))), ("Model", request.get("model")),
                ("Frames", request.get("frames")), ("FPS", request.get("fps")), ("Seconds", request.get("seconds"))]
    if request.get("fast"):
        settings.append(("Fast LoRA", request.get("lora") or "yes"))
    # What a tag of the prompt does not say: which files went on which half of a pair, and what did not fit.
    for one in request.get("loras_on") or []:
        if one.get("half"):
            settings.append(("LoRA half of %s" % one["name"], "%s noise only" % one["half"]))
        elif len(one["files"]) > 1:
            settings.append(("LoRA files of %s" % one["name"], " + ".join(one["files"])))
        if one.get("layers"):
            settings.append(("LoRA layers of %s" % one["name"], "%d of %d" % tuple(one["layers"])))
    cached = (request.get("sampling") or {}).get(CACHE)
    if cached:
        settings.append((sampling.LABELS[CACHE], "%s, %s steps skipped" % (cached.get("reuse_threshold"), request["skipped"]) if "skipped" in request
                         else cached.get("reuse_threshold")))
    enlarged = request.get("enlarged")
    if isinstance(enlarged, dict):
        settings.append(("Enlarged", "x%s by %s" % (enlarged.get("scale"), enlarged.get("model"))))
    smoothed = request.get("smoothed")
    if isinstance(smoothed, dict):
        settings.append(("Slow motion" if smoothed.get("slow") else "Smoothed", "x%s frames by %s" % (smoothed.get("times"), smoothed.get("model"))))
    if request.get("follow"):
        settings.append(("Follows", "%s of %s" % (request["follow"], request.get("motion_from"))))
    if "replace" in request:
        settings.append(("Character", "in the place of the person in %s" % request.get("motion_from") if request["replace"] else "moves as in %s" % request.get("motion_from")))
    if request.get("helper_lora"):
        settings.append(("LoRA of the model's makers", request["helper_lora"]))
    if request.get("who"):
        settings.append(("Who in the video", request["who"]))
    if request.get("unseen"):
        settings.append(("Frames with nobody seen", "%d of %d" % (request["unseen"], request.get("frames") or 0)))
    if request.get("reference"):
        settings.append(("Reference", request["reference"]))
    if request.get("voice"):
        settings.append(("Voice", request.get("voice")))
    if request.get("voice2"):
        settings.append(("Second voice", "%s, the first speaker on the %s" % (request.get("voice2"), request.get("first_side") or "left")))
    keys = request.get("keys")
    if isinstance(keys, dict):
        settings.append(("Stretch", "%s of %s" % (int(keys.get("part", 0)) + 1, keys.get("of"))))
    if request.get("files"):  # of a pair, whose name is not a file's
        settings.append(("Model files", " + ".join(request["files"])))
    line = ", ".join("%s: %s" % (key, value) for key, value in settings if value not in (None, ""))
    return "%s\n%s" % (str(request.get("prompt") or ""), line)


def seconds_of(frames, fps):
    # type: (int, float) -> float
    return round(frames / float(fps), 2) if fps else 0.0


def frame_at(path, seconds):
    # type: (str, float) -> Any
    """The frame of a film shown at `seconds` from its start (the last one past its end), as a
    PIL picture. Needs PyAV, which ComfyUI's Python and the A1111 family's have."""
    import av

    at = float(seconds)
    # From the whole picture before it, not from the beginning of the film. That place goes by the time
    # of decoding, so it can lie past the frame: then from an earlier one, and last from the beginning.
    for start in (at, at - 5, None):
        if start is not None and start <= 0:
            continue
        with films_in.opened(path) as film:
            stream = film.streams.video[0]
            if start is not None:
                if not stream.time_base:
                    continue
                try:
                    film.seek(int(start / stream.time_base), stream=stream, backward=True)
                except av.FFmpegError:
                    continue
            found = None
            for frame in film.decode(stream):
                if found is None and start is not None and (frame.time is None or frame.time > at + 1e-6):
                    break
                if found is not None and frame.time is not None and frame.time > at + 1e-6:
                    break
                found = frame
            if found is not None:
                return found.to_image().convert("RGB")
    raise RuntimeError("The video has no frames.")


# BT.709, as FFmpeg numbers it: the colours of every film, said in it as ComfyUI's core says them. Left
# to itself PyAV writes BT.601 and says nothing, and a player takes a film of 720 lines or more for BT.709.
BT709, SRGB_CURVE, LIMITED = 1, 13, 1


def film_stream(film, fps, size):
    # type: (Any, Any, Tuple[int, int]) -> Any
    """The H.264 pictures of a film being written with PyAV; each goes through film_frame first."""
    stream = film.add_stream("libx264", rate=fps)
    stream.width, stream.height = size
    stream.pix_fmt = "yuv420p"
    stream.codec_context.colorspace = stream.codec_context.color_primaries = BT709
    stream.codec_context.color_trc, stream.codec_context.color_range = SRGB_CURVE, LIMITED
    return stream


def film_frame(frame):
    # type: (Any) -> Any
    """An RGB frame of PyAV as film_stream takes it."""
    return frame.reformat(format="yuv420p", dst_colorspace=BT709, dst_color_range=LIMITED)


def write_film(pictures, fps, path):
    # type: (List[Any], int, str) -> None
    """Pictures (PIL, all of one size) written as an H.264 .mp4 without sound: the fake host's films."""
    import av

    with av.open(path, "w") as film:
        stream = film_stream(film, int(fps), pictures[0].size)
        for picture in pictures:
            for packet in stream.encode(film_frame(av.VideoFrame.from_image(picture.convert("RGB")))):
                film.mux(packet)
        for packet in stream.encode():
            film.mux(packet)


def sizes_of(listed):
    # type: (Iterable[Tuple[str, int, int]]) -> List[Dict[str, Any]]
    return [{"label": label, "width": width, "height": height} for label, width, height in listed]


def options(models, fast, upscalers=(), talking=(), smoothers=(), two_talking=(), later=None, lines=None, halves=None, follow=()):
    # type: (Dict[str, str], Dict[str, str], Iterable[str], Iterable[str], Iterable[str], Iterable[str], Optional[Dict[str, str]], Optional[Dict[str, str]], Optional[Dict[str, Dict[str, str]]]) -> Dict[str, Any]
    """What the page needs for the Video station: the video models there are ({name: family}),
    each family's settings, the LoRA that makes it fast where there is one ({family: name}) and
    the models that enlarge films; `talking`: the families that can speak a voice here;
    `smoothers`: the models that put frames between frames; `two_talking`: the families in which
    two people can speak here; `later`: the models not made here yet, {name: what it is};
    `lines`: what the LoRAs of a model are made for, where its family alone does not say (line_of);
    `halves`: lora_halves(); `follow`: the ways of FOLLOWED a film can follow another in here."""
    families = {}
    for family in sorted(set(models.values())):
        parts = FAMILIES[family]
        families[family] = {"fps": parts["fps"], "grid": list(parts["grid"]), "sound": bool(parts.get("sound")), "firstFrame": bool(parts.get("first_frame")),
                            "lastFrame": bool(parts.get("last_frame")), "motion": bool(parts.get("motion")), "replaces": bool(parts.get("replaces")),
                            "talk": bool(parts.get("talk") or parts.get("sound_driven")) and family in set(talking),
                            # Wan S2V makes nothing without a voice.
                            "voiceNeeded": bool(parts.get("sound_driven")), "talkFps": parts.get("talk_fps") or parts["fps"],
                            "talkTwo": bool(parts.get("talk_two")) and family in set(talking) and family in set(two_talking),
                            "follow": [one for one in FOLLOWED if one in follow] if parts.get("follows") else [],
                            "reference": bool(parts.get("reference")), "referenceWeak": bool(parts.get("reference_weak")),
                            "cache": bool(parts.get("cache")), "pictureNeeded": bool(parts.get("picture_needed")), "pair": bool(parts.get("pair")),
                            "defaults": dict(parts["defaults"]), "fast": fast.get(family, "")}
        if parts.get("sizes"):
            families[family]["sizes"] = sizes_of(parts["sizes"])
        if parts.get("sigmas") and parts.get("last_frame"):  # one pass alone: clean()
            families[family]["defaults"]["last_steps"] = len(parts["sigmas"]) - 1
    return {"models": [{"name": name, "family": family, "line": (lines or {}).get(name) or line_of(family)} for name, family in sorted(models.items(), key=lambda item: item[0].lower())],
            # "missing": the file a half of a pair needs beside it.
            "later": [dict({"name": name, "is": called}, **({"missing": other_half(name)} if half_of(name) and called == half_called(name) else {})) for name, called in sorted((later or {}).items(), key=lambda item: item[0].lower())],
            "loraHalves": halves or {},
            "families": families, "sizes": sizes_of(SIZES),
            "seconds": list(SECONDS), "most": MAX_COUNT, "between": MAX_BETWEEN,
            "upscalers": in_order(upscalers), "enlarge": list(ENLARGE_STEPS),
            "enlarge_own": dict((name, [float(factor)]) for name, factor in factors_of(upscalers).items() if factor),
            "smoothers": sorted(smoothers, key=str.lower), "smooth": list(SMOOTH_STEPS), "cache": list(CACHE_THRESHOLDS)}


def rate_of(fps):
    # type: (float) -> Fraction
    """The rate a film is written at: its own, 23.976 as 24000/1001. Rounded to a whole number the
    pictures would run away from the sound."""
    return max(Fraction(1), Fraction(fps).limit_denominator(1001))


def with_sound(film, sound, path):
    # type: (str, str, str) -> None
    """A film with a sound in place of its own: the pictures copied as they are, the sound
    (any file PyAV reads) as AAC, cut at the film's end. Written to `path` as an .mp4."""
    import av

    with films_in.opened(film) as source, films_in.opened(sound) as heard, av.open(path, "w") as out:
        pictures = source.streams.video[0]
        copied = out.add_stream_from_template(pictures)
        heard_stream = heard.streams.audio[0]
        # AAC ends at 96 kHz; the frames are made over to the stream's rate as they are written.
        voice = out.add_stream("aac", rate=heard_stream.rate if heard_stream.rate <= 96000 else 48000)
        voice.layout = "stereo" if heard_stream.channels >= 2 else "mono"
        length = float(pictures.duration * pictures.time_base) if pictures.duration else float(source.duration or 0) / 1e6
        for packet in source.demux(pictures):
            if packet.dts is None:
                continue
            packet.stream = copied
            out.mux(packet)
        # The samples counted: a frame without its time lets the encoder's run-in of 1024 samples
        # into the film, and the sound comes 21 to 43 ms late.
        written = 0
        for frame in heard.decode(heard_stream):
            if length and frame.time is not None and frame.time >= length:
                break
            frame.pts, frame.time_base = written, Fraction(1, frame.sample_rate)
            written += frame.samples
            for packet in voice.encode(frame):
                out.mux(packet)
        for packet in voice.encode():
            out.mux(packet)
