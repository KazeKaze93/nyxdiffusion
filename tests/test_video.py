"""Video: the families, the request, the films in the library and the routes (nyxdiffusion/video.py)."""
import json
import os
import shutil
import sys
import tempfile
import types
import time
import unittest
from unittest import mock

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import audio, video  # noqa: E402
from nyxdiffusion.host import FakeHost  # noqa: E402
from nyxdiffusion.jobs import Job  # noqa: E402
from nyxdiffusion.library import Library  # noqa: E402
from nyxdiffusion.web import Works  # noqa: E402

# The tensors of a MiniMax H3 file that tell it, as ComfyUI's model detection reads them.
H3 = ["model.diffusion_model.video_patch_proj.weight", "model.diffusion_model.condition_proj.weight",
      "model.diffusion_model.audio_patch_proj.weight", "model.diffusion_model.blocks.0.attn.qkv.weight"]


def wan(width, channels, **more):
    """The header of a Wan model: its width, the channels its patches take, tensors besides."""
    shapes = {"patch_embedding.weight": [width, channels, 1, 2, 2], "head.modulation": [1, 2, width], "blocks.0.self_attn.q.weight": [width, width]}
    return dict((name.replace("__", "."), {"shape": shape}) for name, shape in dict(shapes, **more).items())


class WrittenFilmTest(unittest.TestCase):
    def test_a_film_is_written_at_the_rate_asked(self):
        import av

        with tempfile.TemporaryDirectory() as folder:
            for fps in (8, 30):
                path = os.path.join(folder, "%d.mp4" % fps)
                video.write_film([Image.new("RGB", (64, 64), (at * 10, 0, 0)) for at in range(12)], fps, path)
                with av.open(path) as film:
                    stream = film.streams.video[0]
                    self.assertEqual((float(stream.average_rate), sum(1 for _ in film.decode(stream))), (fps, 12))


class FilmHost(FakeHost):
    """A host with one video model that writes a few bytes as its film."""

    def __init__(self, fast=""):
        FakeHost.__init__(self)
        self.fast = fast
        self.asked = []
        self.pairs = []

    def video_models(self):
        return {"h3.safetensors": "minimax_h3"}

    def video_fast(self, family):
        return self.fast

    def make_video(self, request, first, last, path, stopped):
        self.asked.append((dict(request), first is not None, last is not None))
        self.pairs.append(tuple(picture.getpixel((0, 0)) if picture is not None else None for picture in (first, last)))
        with open(path, "wb") as handle:
            handle.write(b"film of seed %d" % request["seed"])
        return {"cover": Image.new("RGB", (request["width"], request["height"]), (40, 60, 80)), "lora": self.fast,
                "frames": request["frames"], "sound": True}


class FamiliesTest(unittest.TestCase):
    def test_minimax_h3_is_told_by_its_tensors(self):
        self.assertEqual(video.family_of_names(H3), "minimax_h3")
        # The image model of the same name has no sound stream: not a video model.
        self.assertIsNone(video.family_of_names([name for name in H3 if "audio" not in name]))
        self.assertIsNone(video.family_of_names(["model.diffusion_model.input_blocks.0.0.weight"]))

    def test_wan_and_ltx_are_told_by_their_tensors_and_shapes(self):
        def wan(channels):
            return {"patch_embedding.weight": {"shape": [1536, channels, 1, 2, 2]}, "head.modulation": {"shape": [1, 2, 1536]},
                    "blocks.0.self_attn.q.weight": {"shape": [1536, 1536]}}

        self.assertEqual(video.family_of_names(wan(16)), "wan_t2v")
        self.assertEqual(video.family_of_names(wan(48)), "wan22_5b")
        # Wan's picture-to-video 14B needs a CLIP vision model besides: not offered.
        self.assertIsNone(video.family_of_names(wan(36)))
        # Names alone cannot tell the Wan families apart.
        self.assertIsNone(video.family_of_names(list(wan(16))))
        # Wan 2.2 S2V: 16 channels in as Wan 2.1, told by its audio encoder (as ComfyUI tells it).
        s2v = dict(wan(16), **{"casual_audio_encoder.encoder.final_linear.weight": {"shape": [5120, 5120]}})
        self.assertEqual(video.family_of_names(s2v), "wan_s2v")
        self.assertEqual(video.family_of_names(dict((("model.diffusion_model." + name), one) for name, one in s2v.items())), "wan_s2v")
        self.assertIsNone(video.family_of_names(s2v, checkpoint=True))
        ltx = {"model.diffusion_model.patchify_proj.weight": {"shape": [2048, 128]},
               "model.diffusion_model.adaln_single.linear.weight": {"shape": [12288, 2048]}, "vae.decoder.conv_in.weight": {"shape": [1]}}
        self.assertEqual(video.family_of_names(ltx, checkpoint=True), "ltxv")
        self.assertIsNone(video.family_of_names(ltx))
        self.assertIsNone(video.family_of_names(dict(ltx, **{"model.diffusion_model.audio_patchify_proj.weight": {"shape": [1]}}), checkpoint=True))
        self.assertIsNone(video.family_of_names(H3, checkpoint=True))

    def test_each_family_has_the_frame_grid_of_its_workflow(self):
        # The lengths of ComfyUI's templates: Wan 2.1 at 16 a second, Wan 2.2 5B and LTX at 24.
        self.assertEqual(video.frames_for("wan_t2v", 5), 81)
        self.assertEqual(video.frames_for("wan22_5b", 5), 121)
        self.assertEqual(video.frames_for("ltxv", 4), 97)
        self.assertEqual((video.frames_for("wan_t2v", 0.1), video.frames_for("ltxv", 0.1)), (5, 9))
        for family in ("wan_t2v", "wan22_5b", "ltxv"):
            step, plus = video.FAMILIES[family]["grid"]
            for seconds in (1, 2.5, 6, 15):
                self.assertEqual(video.frames_for(family, seconds) % step, plus % step)

    def test_a_film_starts_on_a_picture_only_where_the_model_takes_one(self):
        asked = {"prompt": "x", "first": "abc", "last": "def"}
        self.assertEqual((video.clean(asked, "wan_t2v")["first"], video.clean(asked, "wan_t2v")["last"]), ("", ""))
        self.assertEqual((video.clean(asked, "wan22_5b")["first"], video.clean(asked, "wan22_5b")["last"]), ("abc", ""))
        self.assertEqual((video.clean(asked, "minimax_h3")["first"], video.clean(asked, "minimax_h3")["last"]), ("abc", "def"))
        shown = video.options({"a.safetensors": "wan_t2v", "b.safetensors": "ltxv"}, {})["families"]
        self.assertEqual((shown["wan_t2v"]["firstFrame"], shown["ltxv"]["firstFrame"]), (False, True))
        self.assertEqual((shown["wan_t2v"]["fast"], shown["wan_t2v"]["defaults"]["steps"]), ("", 30))

    def test_wan_animate_is_told_by_its_metadata(self):
        animate = {"__metadata__": {"config": '{"transformer": {"model_type": "animate2"}}'},
                   "patch_embedding.weight": {"shape": [5120, 36, 1, 2, 2]}, "head.modulation": {"shape": [1, 2, 5120]},
                   "img_emb.proj.0.weight": {"shape": [1280]}}
        self.assertEqual(video.family_of_names(animate), "wan_animate2")
        # Without the metadata it is a Wan 2.1 image-to-video file.
        plain = dict((key, value) for key, value in animate.items() if key != "__metadata__")
        self.assertEqual(video.family_of_names(plain), "wan_i2v")
        # A model type no family knows is not heeded: the tensors tell.
        other = dict(animate, __metadata__={"config": '{"transformer": {"model_type": "s2v"}}'})
        self.assertEqual(video.family_of_names(other), "wan_i2v")
        broken = dict(animate, __metadata__={"config": "not json"})
        self.assertEqual(video.family_of_names(broken), "wan_i2v")
        # A Wan 2.1 text-to-video file is still that, metadata or not; one saying animate2 is not.
        t2v = {"patch_embedding.weight": {"shape": [1536, 16, 1, 2, 2]}, "head.modulation": {"shape": [1]}}
        self.assertEqual(video.family_of_names(t2v), "wan_t2v")
        self.assertEqual(video.family_of_names(dict(t2v, __metadata__={"config": '{"transformer": {"model_type": "t2v"}}'})), "wan_t2v")
        self.assertIsNone(video.family_of_names(dict(t2v, __metadata__={"config": '{"transformer": {"model_type": "animate2"}}'})))

    def test_wan_image_to_video_and_its_kin_are_told_apart(self):
        i2v = {"patch_embedding.weight": {"shape": [5120, 36, 1, 2, 2]}, "head.modulation": {"shape": [1]}, "img_emb.proj.0.weight": {"shape": [1280]}}
        self.assertEqual(video.family_of_names(i2v), "wan_i2v")
        # Wan 2.1 first-last-frame (img_emb.emb_pos) is a family of its own; a file without CLIP
        # vision features is neither.
        flf = dict(i2v, **{"img_emb.emb_pos": {"shape": [1, 514, 1280]}})
        self.assertEqual(video.family_of_names(flf), "wan_flf2v")
        self.assertIsNone(video.family_of_names(dict(flf, **{"patch_embedding.weight": {"shape": [5120, 20, 1, 2, 2]}})))
        self.assertIsNone(video.family_of_names(dict((key, value) for key, value in i2v.items() if key != "img_emb.proj.0.weight")))
        self.assertEqual(video.family_of_names(dict(i2v, **{"patch_embedding.weight": {"shape": [5120, 16, 1, 2, 2]}})), "wan_t2v")
        self.assertIsNone(video.family_of_names(dict(i2v, **{"patch_embedding.weight": {"shape": [5120, 20, 1, 2, 2]}})))

    def test_wan_models_not_made_with_yet_are_not_taken_for_another(self):
        """[VIDEO-034] Wan VACE was offered as Wan 2.1 from words."""
        vace = {"vace_patch_embedding__weight": [5120, 96, 1, 2, 2]}
        humo = {"audio_proj__audio_proj_glob_1__layer__bias": [512]}
        self.assertIsNone(video.family_of_names(wan(1536, 16, **humo)))
        self.assertIsNone(video.family_of_names(dict(("model.diffusion_model." + name, one) for name, one in wan(5120, 16, **humo).items())))
        for name, header, called in (
                ("humo_17B_fp16.safetensors", wan(5120, 16, **humo), "HuMo"),
                ("wan2.1_vace_14B_fp16.safetensors", wan(5120, 16, **vace), ""),
                ("wan2.2_vace_high_noise_14B.safetensors", wan(5120, 16, **vace), "Wan 2.2 VACE"),
                ("Wan2.2-Fun-A14B-InP_high_noise.safetensors", wan(5120, 36), "Wan 2.2 Fun"),
                ("wan2.2_fun_control_high_noise_14B.safetensors", wan(5120, 52, ref_conv__weight=[5120, 16, 2, 2]), "Wan Fun Control"),
                ("wan2.1_fun_control_1.3B.safetensors", wan(1536, 48), "Wan Fun Control"),
                # With the fast LoRA in it already: 20 steps at CFG 3.5 would burn it.
                ("wan2.2_i2v_A14b_high_noise_scaled_lightx2v_4step.safetensors", wan(5120, 36), "Wan 2.2 14B, 4 steps"),
                # Made with today, whatever a name has in it.
                ("wan2.1_t2v_14B_fp16.safetensors", wan(5120, 16), ""),
                ("wan2.1_t2v_14B_highres.safetensors", wan(5120, 16), ""),
                ("wan2.1_t2v_1.3B_high_noise.safetensors", wan(1536, 16), ""),
                ("wan2.2_ti2v_5B_fp16.safetensors", wan(3072, 48), ""),
                ("wan2.1_t2v_14B_lightx2v_4steps.safetensors", wan(5120, 16), ""),
                ("wan2.2_t2v_high_noise_14B_fp16.safetensors", wan(5120, 16), ""),
                ("wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors", wan(5120, 36), ""),
                ("wan2.1_i2v_480p_14B_fp16.safetensors", wan(5120, 36, img_emb__proj__0__weight=[1280]), ""),
                ("high_noise.safetensors", {"blocks.0.weight": {"shape": [1]}}, "")):
            self.assertEqual(video.not_yet(name, header), called, name)

    def test_ltx2_and_hunyuan_video_are_named(self):
        """[VIDEO-044] Their files were in no list, and the page said nothing of them."""
        def header(**shapes):
            return dict(("model.diffusion_model." + name.replace("__", "."), {"shape": shape}) for name, shape in shapes.items())

        ltx = dict(patchify_proj__weight=[4096, 128], audio_patchify_proj__weight=[2048, 128], adaln_single__linear__weight=[36864, 4096])
        refiner = "txt_in__individual_token_refiner__blocks__0__norm1__weight"
        for called, shapes in (
                ("LTX-2", ltx),
                ("HunyuanVideo", {refiner: [3072], "img_in__proj__weight": [3072, 16, 1, 2, 2]}),
                ("HunyuanVideo 1.5 whose name says neither t2v nor i2v", {refiner: [2048], "img_in__proj__weight": [2048, 65, 1, 1, 1], "vision_in__proj__0__weight": [1152]}),
                ("HunyuanVideo 1.5 super-resolution", {refiner: [2048], "img_in__proj__weight": [2048, 98, 1, 1, 1], "vision_in__proj__0__weight": [1152]}),
                # A picture model of the same make, the LTX-Video made with here, a LoRA for LTX-2.
                ("", {refiner: [3584], "img_in__proj__weight": [3584, 64, 1, 1]}),
                ("", dict(patchify_proj__weight=[2048, 128], adaln_single__linear__weight=[12288, 2048])),
                ("", dict(audio_patchify_proj__lora_A__weight=[32, 128], adaln_single__linear__lora_A__weight=[32, 4096]))):
            self.assertEqual(video.not_yet("any.safetensors", header(**shapes)), called, shapes)
            plain = dict((name.split("model.diffusion_model.")[1], one) for name, one in header(**shapes).items())
            self.assertEqual(video.not_yet("any.safetensors", plain), called, shapes)
            if called:
                self.assertIsNone(video.family_of_names(header(**shapes)))
                self.assertIsNone(video.family_of_names(header(**shapes), checkpoint=True))

    def test_ltx25_is_told_and_its_full_model_only_by_its_name(self):
        """[VIDEO-050] The distilled LTX-2.5 is made with; the full one has the same tensors, and is named."""
        header = dict((name, {"shape": shape}) for name, shape in (
            ("model.diffusion_model.patchify_proj.weight", [4096, 128]), ("model.diffusion_model.audio_patchify_proj.weight", [2048, 128]),
            ("model.diffusion_model.adaln_single.linear.weight", [36864, 4096]), ("model.diffusion_model.keyframes_abs_pos_embedding", [1, 4096])))
        self.assertEqual(video.family_of_names(header), "ltx25")
        for name, called in (("ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", ""), ("mine.safetensors", ""), ("devils.safetensors", ""),
                             ("ltx-2.5-22b-dev-transformer-bf16.safetensors", "LTX-2.5 dev"), ("ltx-2.5-DEV_distilled.safetensors", "")):
            self.assertEqual(video.not_yet(name, header), called, name)
        del header["model.diffusion_model.keyframes_abs_pos_embedding"]
        self.assertIsNone(video.family_of_names(header))

    def test_ltx23_is_told_from_the_ltx_before_and_after_it(self):
        """[VIDEO-149] The model alone, and the checkpoint Lightricks give with all inside; both kinds of file by any name."""
        header = dict(("model.diffusion_model." + name, {"shape": shape}) for name, shape in (
            ("patchify_proj.weight", [4096, 128]), ("audio_patchify_proj.weight", [2048, 128]), ("adaln_single.linear.weight", [36864, 4096]),
            ("prompt_adaln_single.linear.weight", [8192, 4096])))
        self.assertEqual((video.family_of_names(header), video.family_of_names(header, checkpoint=True)), ("ltx23", None))
        plain = dict((name.replace("model.diffusion_model.", ""), about) for name, about in header.items())  # a GGUF
        self.assertEqual(video.family_of_names(plain), "ltx23")
        whole = dict(header, **{"text_embedding_projection.video_aggregate_embed.weight": {"shape": [4096, 188160]}, "vae.decoder.conv_in.conv.weight": {"shape": [1024, 128, 3, 3, 3]}})
        self.assertEqual(video.family_of_names(whole, checkpoint=True), "ltx23_full")
        for name in ("ltx-2.3-22b-dev-fp8.safetensors", "mine.safetensors"):
            self.assertEqual((video.not_yet(name, header), video.not_yet(name, whole)), ("", ""), name)
        self.assertEqual(video.family_of_names(dict(header, **{"model.diffusion_model.keyframes_abs_pos_embedding": {"shape": [1, 4096]}})), "ltx25")
        self.assertEqual([video.is_ltx_dev(name) for name in ("ltx-2.3-22b-dev-fp8.safetensors", "ltx-2.3-22b-distilled-1.1.safetensors", "dev_distilled.gguf", "device.gguf")],
                         [True, False, False, False])

    def test_a_model_not_made_with_yet_is_named_and_refused(self):
        """[VIDEO-034] The page is told what it is, and asking for it says why."""
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)

        class Later(FakeHost):
            films_later = {"humo_17B.safetensors": "HuMo", "wan2.2_t2v_high_noise_14B.safetensors": "Wan 2.2 14B, high noise",
                           "wan_renamed.safetensors": "Wan 2.2 14B"}

        works = Works(Later(), root)
        self.assertEqual(works.answer_options()[1]["video"]["later"], [
            {"name": "humo_17B.safetensors", "is": "HuMo"},
            {"name": "wan2.2_t2v_high_noise_14B.safetensors", "is": "Wan 2.2 14B, high noise", "missing": "wan2.2_t2v_low_noise_14B.safetensors"},
            {"name": "wan_renamed.safetensors", "is": "Wan 2.2 14B"}])
        for name, said in (
                ("humo_17B.safetensors", "The model humo_17B.safetensors is a HuMo model: such models are not supported yet."),
                ("wan2.2_t2v_high_noise_14B.safetensors", "The other one is missing: wan2.2_t2v_low_noise_14B.safetensors."),
                ("wan_renamed.safetensors", "its name does not say which")):
            status, body = works.answer_video({"prompt": "x", "model": name})
            self.assertEqual(status, 400)
            self.assertIn(said, body["error"])

    def test_the_two_files_of_wan22_are_one_model(self):
        """[VIDEO-035] A half is told by its name, a pair by names that differ in the half alone."""
        t2v, i2v = wan(5120, 16), wan(5120, 36)
        for name, header, family, half in (
                ("wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors", t2v, "wan22_t2v", "high"),
                ("wan2.2_i2v_low_noise_14B_fp16.safetensors", i2v, "wan22_i2v", "low"),
                ("Wan2_2-T2V-A14B-LOW_fp8.safetensors", t2v, "wan22_t2v", "low"),
                ("Wan22/HighNoise/model.safetensors", t2v, "wan22_t2v", "high"),
                ("renamed.safetensors", i2v, "wan22_i2v", ""),  # a picture's half, of which nobody knows
                ("wan2.2_high_low_merge.safetensors", i2v, "wan22_i2v", ""),
                ("wan2.1_t2v_14B_highres.safetensors", t2v, "", ""),
                ("wan2.1_t2v_14B_high.safetensors", t2v, "", ""),
                ("wan2.1_t2v_1.3B_high_noise.safetensors", wan(1536, 16), "", "high"),
                ("wan2.1_i2v_high_noise.safetensors", wan(5120, 36, img_emb__proj__0__weight=[1280]), "", "high"),
                ("wan2.2_s2v_high_noise.safetensors", wan(5120, 16, casual_audio_encoder__encoder__final_linear__weight=[1]), "", "high"),
                ("wan2.2_vace_high_noise.safetensors", wan(5120, 16, vace_patch_embedding__weight=[1]), "", "high"),
                ("high_noise.safetensors", {"blocks.0.weight": {"shape": [1]}}, "", "high")):
            self.assertEqual((video.half_family(name, header), video.half_of(name)), (family, half), name)
        for name, other, called in (
                ("wan2.2_t2v_high_noise_14B_fp8.safetensors", "wan2.2_t2v_low_noise_14B_fp8.safetensors", "wan2.2_t2v_14B_fp8 (high + low noise)"),
                ("Wan2_2-I2V-A14B-HIGH_fp8.safetensors", "Wan2_2-I2V-A14B-LOW_fp8.safetensors", "Wan2_2-I2V-A14B-fp8 (high + low noise)"),
                ("wan\\high_noise\\High Noise-x.safetensors", "wan\\low_noise\\Low Noise-x.safetensors", "wan/x (high + low noise)"),
                ("high_noise.safetensors", "low_noise.safetensors", "Wan 2.2 (high + low noise)")):
            self.assertEqual((video.other_half(name), video.pair_name(name)), (other, called))
        self.assertEqual(video.other_half("renamed.safetensors"), "")

        high, low = "a_high_noise_fp8.safetensors", "a_low_noise_fp8.safetensors"
        self.assertEqual(video.paired([low, high]), ({"a_fp8 (high + low noise)": (high, low)}, []))
        # Another precision, or no half in the name, is not taken for the mate.
        self.assertEqual(video.paired([high, "a_low_noise_fp16.safetensors", "a.safetensors"]),
                         ({}, ["a.safetensors", high, "a_low_noise_fp16.safetensors"]))
        # Two pairs of one name stay two.
        pairs, alone = video.paired([high, low, "a_fp8_high_noise.safetensors", "a_fp8_low_noise.safetensors"])
        self.assertEqual((len(pairs), alone), (2, []))

    def test_wan22_samples_as_its_templates_do(self):
        made = video.clean({"prompt": "x", "voice": "v", "first": "a", "sampling": {"easycache": {}}}, "wan22_t2v")
        self.assertEqual((made["steps"], made["frames"], made["fps"], made["width"], made["height"], made["first"]), (20, 81, 16, 640, 640, ""))
        made = video.clean({"prompt": "x", "first": "a", "last": "b", "between": ["c"]}, "wan22_i2v")
        self.assertEqual((made["first"], made["last"], made["between"]), ("a", "b", ["c"]))

        def asked(family, ends, fast):
            parts = video.sampling_of({"family": family, "fast": fast}, ends)
            return parts["sampler"], parts["scheduler"], parts["cfg"], parts["shift"], video.switched(parts["defaults"]["fast_steps" if fast else "steps"], parts["switch"])

        self.assertEqual(asked("wan22_t2v", False, False), ("euler", "simple", 3.5, 5.0, 10))
        self.assertEqual(asked("wan22_t2v", False, True), ("euler", "simple", 1.0, 5.0, 2))
        self.assertEqual(asked("wan22_i2v", False, False), ("euler", "simple", 3.5, 5.0, 10))
        self.assertEqual(asked("wan22_i2v", True, False), ("euler", "simple", 4.0, 8.0, 10))
        self.assertEqual(asked("wan22_i2v", True, True), ("euler", "simple", 1.0, 5.0, 2))
        self.assertEqual([video.switched(steps, 0.5) for steps in (1, 2, 3, 5, 30)], [1, 1, 2, 2, 15])
        family = video.options({"a": "wan22_i2v"}, {})["families"]["wan22_i2v"]
        self.assertEqual((family["firstFrame"], family["lastFrame"], family["pictureNeeded"], family["talk"]), (True, True, True, False))

    def test_wan_first_last_frame_takes_both_pictures(self):
        made = video.clean({"prompt": "x", "first": "a", "last": "b", "between": ["c"], "voice": "v", "motion_from": "m"}, "wan_flf2v")
        self.assertEqual((made["first"], made["last"], made["between"], made["voice"], made["motion_from"]), ("a", "b", ["c"], "", ""))
        self.assertEqual((made["steps"], made["fps"], made["width"], made["height"], made["frames"]), (20, 16, 1344, 768, 49))
        parts = video.FAMILIES["wan_flf2v"]
        self.assertEqual((parts["sampler"], parts["scheduler"], parts["cfg"], parts["shift"]), ("uni_pc", "simple", 3.0, 8.0))
        family = video.options({"a": "wan_flf2v"}, {})["families"]["wan_flf2v"]
        self.assertEqual((family["firstFrame"], family["lastFrame"], family["talk"], family["fast"]), (True, True, False, ""))

    def test_a_film_as_long_as_its_voice(self):
        made = video.clean({"prompt": "x", "voice": "v", "first": "a", "seconds": 3}, "wan_i2v")
        self.assertEqual((made["voice"], made["fps"], made["steps"]), ("v", 16, 20))
        self.assertEqual(video.clean({"prompt": "x", "voice": "v"}, "wan_t2v")["voice"], "")
        self.assertEqual(video.clean({"prompt": "x", "fast": True}, "wan_i2v")["steps"], 6)
        video.fit_to_voice(made, 4.0)  # 100 frames at 25: 97 on the grid
        self.assertEqual((made["fps"], made["frames"], made["seconds"]), (25, 97, 3.88))
        video.fit_to_voice(made, 0.1)
        self.assertEqual(made["frames"], 5)
        video.fit_to_voice(made, -3)
        self.assertEqual(made["frames"], 5)
        video.fit_to_voice(made, 600)  # no longer than a request may be
        self.assertEqual((made["frames"], made["seconds"]), (373, 14.92))
        self.assertTrue(video.options({"a": "wan_i2v"}, {}, (), ["wan_i2v"])["families"]["wan_i2v"]["talk"])
        self.assertFalse(video.options({"a": "wan_i2v"}, {})["families"]["wan_i2v"]["talk"])
        self.assertFalse(video.options({"a": "minimax_h3"}, {}, (), ["minimax_h3"])["families"]["minimax_h3"]["talk"])
        self.assertIn("Voice: v", video.describe(dict(made, prompt="x")))

    def test_two_voices_are_asked_on_a_model_that_has_them(self):
        made = video.clean({"prompt": "x", "voice": "v", "voice2": "w", "first_side": "right", "first": "a"}, "wan_i2v")
        self.assertEqual((made["voice2"], made["first_side"]), ("w", "right"))
        # Only after a first voice; the left unless "right"; none on a family without two speakers.
        self.assertEqual(video.clean({"prompt": "x", "voice2": "w"}, "wan_i2v")["voice2"], "")
        for side in ("RIGHT", "", None, 1):
            self.assertEqual(video.clean({"prompt": "x", "voice": "v", "first_side": side}, "wan_i2v")["first_side"], "left")
        self.assertEqual(video.clean({"prompt": "x", "voice": "v", "voice2": "w"}, "wan_t2v")["voice2"], "")
        self.assertEqual(video.FAMILIES["wan_i2v"]["talk"], ("infinitetalk_single", "infinitetalk"))
        self.assertEqual(video.FAMILIES["wan_i2v"]["talk_two"], ("infinitetalk_multi",))
        self.assertIn("Second voice: w, the first speaker on the right", video.describe(dict(made, prompt="x")))
        self.assertNotIn("Second voice", video.describe(dict(made, prompt="x", voice2="")))
        # Two speakers only where one can speak at all, and the multi model is here.
        family = video.options({"a": "wan_i2v"}, {}, (), ["wan_i2v"], (), ["wan_i2v"])["families"]["wan_i2v"]
        self.assertEqual((family["talk"], family["talkTwo"]), (True, True))
        self.assertFalse(video.options({"a": "wan_i2v"}, {}, (), [], (), ["wan_i2v"])["families"]["wan_i2v"]["talkTwo"])
        self.assertFalse(video.options({"a": "wan_i2v"}, {}, (), ["wan_i2v"])["families"]["wan_i2v"]["talkTwo"])
        self.assertFalse(video.options({"a": "minimax_h3"}, {}, (), ["minimax_h3"], (), ["minimax_h3"])["families"]["minimax_h3"]["talkTwo"])

    def test_wan_s2v_needs_a_voice_and_speaks_it_at_16_frames(self):
        made = video.clean({"prompt": "x", "voice": "v", "voice2": "w", "first": "a"}, "wan_s2v")
        self.assertEqual((made["voice"], made["voice2"], made["steps"], made["width"], made["height"]), ("v", "", 20, 640, 640))
        self.assertEqual(video.clean({"prompt": "x", "fast": True}, "wan_s2v")["steps"], 4)
        video.fit_to_voice(made, 5.0)
        self.assertEqual((made["fps"], made["frames"], made["seconds"]), (16, 77, 4.81))
        family = video.options({"s": "wan_s2v"}, {}, (), ["wan_s2v"])["families"]["wan_s2v"]
        self.assertEqual((family["talk"], family["voiceNeeded"], family["talkFps"], family["talkTwo"]), (True, True, 16, False))
        self.assertFalse(video.options({"s": "wan_s2v"}, {})["families"]["wan_s2v"]["talk"])
        family = video.options({"a": "wan_i2v"}, {}, (), ["wan_i2v"])["families"]["wan_i2v"]
        self.assertEqual((family["voiceNeeded"], family["talkFps"]), (False, 25))
        self.assertEqual(video.options({"a": "minimax_h3"}, {})["families"]["minimax_h3"]["talkFps"], 24)
        self.assertEqual(video.FAMILIES["wan_s2v"]["fast"], ("lightx2v", "t2v", "high_noise"))
        self.assertEqual(video.FAMILIES["wan_s2v"]["fast_sampling"], {"cfg": 1.0, "shift": 8.0})
        # Those of its authors (wan_s2v_14B.py); the template's are 6 and 8, kept for the fast LoRA alone.
        self.assertEqual((video.FAMILIES["wan_s2v"]["cfg"], video.FAMILIES["wan_s2v"]["shift"]), (4.5, 3.0))

    def test_a_film_moved_as_another_takes_its_rate_and_length(self):
        made = video.clean({"prompt": "x", "motion_from": "dance", "first": "a", "seconds": 5}, "wan_animate2")
        self.assertEqual((made["motion_from"], made["steps"], made["width"], made["height"]), ("dance", 10, 480, 864))
        self.assertEqual(video.clean({"prompt": "x", "motion_from": "dance"}, "minimax_h3")["motion_from"], "")
        video.fit_to_motion(made, 73, 24.0)  # 5 s asked, the film is 73 frames at 24
        self.assertEqual((made["frames"], made["fps"], made["seconds"]), (73, 24, 3.04))
        made = video.clean({"prompt": "x", "motion_from": "dance", "seconds": 2}, "wan_animate2")
        video.fit_to_motion(made, 500, 30)
        self.assertEqual((made["frames"], made["fps"], made["seconds"]), (57, 30, 1.9))
        video.fit_to_motion(made, 3, 24)  # shorter than one piece: at least 5
        self.assertEqual(made["frames"], 5)
        made = video.clean({"prompt": "x", "seconds": 1}, "wan_animate2")
        video.fit_to_motion(made, 100, 23.976)
        self.assertEqual((made["frames"], made["fps"]), (21, 23.976))
        self.assertTrue(video.options({"a.safetensors": "wan_animate2"}, {})["families"]["wan_animate2"]["motion"])
        self.assertFalse(video.options({"a.safetensors": "minimax_h3"}, {})["families"]["minimax_h3"]["motion"])

    def test_frames_on_the_grid_of_the_model(self):
        # 17k + 5 frames at 24 a second, rounded up, as ComfyUI's workflow does: 5 s is 124.
        self.assertEqual(video.frames_for("minimax_h3", 5), 124)
        self.assertEqual(video.frames_for("minimax_h3", 0.1), 5)
        for seconds in (1, 2, 3.3, 7.5, 15):
            frames = video.frames_for("minimax_h3", seconds)
            self.assertEqual(frames % 17, 5)
            self.assertGreaterEqual(frames, round(seconds * 24))
            self.assertLess(frames - round(seconds * 24), 17)


class RequestTest(unittest.TestCase):
    def test_which_part_of_a_picture_is_kept(self):
        from PIL import Image

        made = video.clean({"prompt": "x", "first": "a", "last": "b", "first_crop": [0.2, 7], "last_crop": [True, 1]}, "minimax_h3")
        self.assertEqual((made["first_crop"], "last_crop" in made), ([0.2, 1.0], False))
        self.assertNotIn("first_crop", video.clean({"prompt": "x", "first_crop": [0, 0]}, "minimax_h3"))  # no picture to cut
        wide = Image.new("RGB", (400, 100), (255, 0, 0))
        wide.paste((0, 0, 255), (300, 0, 400, 100))
        for at, colour in (([0, 0.5], (255, 0, 0)), ([1, 0.5], (0, 0, 255))):
            cut = video.cropped(wide, (64, 64), at)
            self.assertEqual((cut.size, cut.getpixel((50, 50))), ((100, 100), colour))
        tall = video.cropped(Image.new("RGB", (100, 400)), (200, 100), [0.5, 1])
        self.assertEqual(tall.size, (100, 50))
        self.assertIs(video.cropped(wide, (64, 64), None), wide)
        self.assertIsNone(video.cropped(None, (64, 64), [0, 0]))

    def test_the_sound_and_the_spoken_words(self):
        asked = {"prompt": "a boat", "sound_words": " waves ", "speech": "Land ahoy"}
        made = video.clean(asked, "minimax_h3")
        self.assertIs(made["sound"], True)
        self.assertEqual(video.words_of(made), 'a boat\nSound: waves\nSpoken words: "Land ahoy"')
        silent = video.clean(dict(asked, sound=False), "minimax_h3")
        self.assertEqual((silent["sound"], video.words_of(silent)), (False, "a boat"))
        quiet = video.clean(asked, "wan_flf2v")  # a family that makes no sound is not told of any
        self.assertEqual(("sound" in quiet, video.words_of(quiet)), (False, "a boat"))

    def test_ltx25_keeps_its_own_sizes_and_steps(self):
        """[VIDEO-051] Halved first, so each side is a multiple of 64; the steps are those of its schedule."""
        for _label, width, height in video.FAMILIES["ltx25"]["sizes"]:
            made = video.clean({"prompt": "x", "width": width, "height": height}, "ltx25")
            self.assertEqual((made["width"], made["height"], width % 64, height % 64), (width, height, 0, 0))
        odd = video.clean({"prompt": "x", "width": 864, "height": 480, "steps": 50, "seconds": 5}, "ltx25")
        self.assertEqual((odd["width"] % 64, odd["height"] % 64, odd["steps"], odd["frames"], odd["fps"], odd["sound"]), (0, 0, 11, 121, 24, True))
        if video.FAMILIES["ltx25"].get("last_frame"):
            self.assertEqual(video.clean({"prompt": "x", "last": "z", "steps": 50}, "ltx25")["steps"], 8)
        shown = video.options({"a": "ltx25", "b": "wan_t2v"}, {})
        self.assertEqual(shown["families"]["ltx25"]["sizes"][0], {"label": "landscape", "width": 1280, "height": 704})
        self.assertNotIn("sizes", shown["families"]["wan_t2v"])

    def test_a_request_is_brought_into_range(self):
        made = video.clean({"prompt": "a boat at dawn", "model": "h3.safetensors", "width": 1000, "height": 9999,
                            "seconds": 40, "steps": 0, "count": 500, "seed": -1, "last": "x"}, "minimax_h3", seed=7)
        self.assertEqual((made["width"], made["height"]), (992, 2048))
        self.assertEqual(made["seconds"], 15.0)
        self.assertEqual(made["frames"], video.frames_for("minimax_h3", 15))
        self.assertEqual(made["steps"], 1)
        self.assertEqual(made["count"], video.MAX_COUNT)
        self.assertEqual(made["seed"], 7)
        self.assertEqual(made["last"], "x")
        self.assertEqual(made["fps"], 24)

    def test_keyframes_are_kept_only_between_a_first_and_a_last(self):
        both = {"prompt": "x", "first": "a", "last": "z"}
        self.assertEqual(video.clean(dict(both, between=["b", "c"]), "minimax_h3")["between"], ["b", "c"])
        # At most four; what is not a name left out; not a list, none.
        self.assertEqual(video.clean(dict(both, between=["b", "", 3, None, "c", "d", "e", "f", "g"]), "minimax_h3")["between"], ["b", "c", "d", "e"])
        self.assertEqual(video.MAX_BETWEEN, 4)
        for given in ("b", {"b": 1}, None, 5):
            self.assertEqual(video.clean(dict(both, between=given), "minimax_h3")["between"], [], given)
        # Without a first or a last picture, or on a model that takes no last picture, none.
        self.assertEqual(video.clean({"prompt": "x", "first": "a", "between": ["b"]}, "minimax_h3")["between"], [])
        self.assertEqual(video.clean({"prompt": "x", "last": "z", "between": ["b"]}, "minimax_h3")["between"], [])
        self.assertEqual(video.clean(dict(both, between=["b"]), "wan22_5b")["between"], [])
        self.assertEqual(video.clean(both, "minimax_h3")["between"], [])
        self.assertEqual(video.options({}, {})["between"], 4)

    def test_a_film_carried_on_starts_on_no_picture_beside_it(self):
        made = video.clean({"prompt": "x", "after": "film", "first": "a", "last": "z", "between": ["b"]}, "minimax_h3")
        self.assertEqual((made["after"], made["first"], made["last"], made["between"]), ("film", "", "z", ["b"]))
        self.assertEqual(video.clean({"prompt": "x", "after": "film"}, "wan22_5b")["after"], "film")
        made = video.clean({"prompt": "x", "after": "film", "first": "a"}, "wan_t2v")
        self.assertEqual((made["after"], made["first"]), ("", ""))
        self.assertEqual(video.clean({"prompt": "x", "first": "a"}, "minimax_h3")["after"], "")
        self.assertEqual(video.clean({"prompt": "x", "after": "film", "between": ["b"]}, "minimax_h3")["between"], [])

    def test_enlarged_sizes(self):
        self.assertEqual(video.enlarged_size(768, 768, 2), (1536, 1536, 2.0))
        self.assertEqual(video.enlarged_size(864, 480, 1.5), (1296, 720, 1.5))
        # Brought into 1.5 to 4; not a number is 2.
        self.assertEqual(video.enlarged_size(100, 100, 9), (400, 400, 4.0))
        self.assertEqual(video.enlarged_size(100, 100, 1), (150, 150, 1.5))
        for wrong in (None, "3", True, float("nan")):
            self.assertEqual(video.enlarged_size(100, 100, wrong), (200, 200, 2.0), wrong)
        # The longest side at most 3840, each side even.
        self.assertEqual(video.enlarged_size(1344, 768, 4), (3840, 2194, 2.857))
        self.assertEqual(video.enlarged_size(2000, 1000, 2), (3840, 1920, 1.92))
        width, height, _ = video.enlarged_size(333, 201, 1.5)
        self.assertEqual((width % 2, height % 2), (0, 0))
        self.assertEqual(video.enlarged_size(101, 99, 3), (304, 296, 3.0))
        self.assertEqual(video.ENLARGE_STEPS, (1.5, 2.0, 3.0, 4.0))

    def test_times_as_many_frames(self):
        self.assertEqual(video.SMOOTH_STEPS, (2, 3, 4))
        self.assertEqual([video.smoothed_times(times, 121) for times in (2, 3, 4)], [2, 3, 4])
        # Brought into 2 to 4; not a number is 2.
        self.assertEqual((video.smoothed_times(9, 10), video.smoothed_times(1, 10), video.smoothed_times(2.6, 10)), (4, 2, 3))
        for wrong in (None, "3", True, float("nan")):
            self.assertEqual(video.smoothed_times(wrong, 10), 2, wrong)
        # Lowered while the film would pass 1500 frames: (frames - 1) * times + 1.
        self.assertEqual(video.MOST_SMOOTHED, 1500)
        self.assertEqual(video.smoothed_times(4, 375), 4)
        self.assertEqual(video.smoothed_times(4, 376), 3)
        self.assertEqual(video.smoothed_times(4, 750), 2)
        self.assertEqual(video.smoothed_times(4, 751), 0)
        self.assertEqual((video.smoothed_times(4, 1), video.smoothed_times(4, 0)), (4, 4))
        text = video.describe({"prompt": "a boat", "smoothed": {"from": "a", "times": 3, "slow": False, "model": "rife.safetensors"}})
        self.assertTrue(text.endswith("Smoothed: x3 frames by rife.safetensors"), text)
        text = video.describe({"prompt": "a boat", "smoothed": {"from": "a", "times": 2, "slow": True, "model": "film.safetensors"}})
        self.assertTrue(text.endswith("Slow motion: x2 frames by film.safetensors"), text)
        self.assertNotIn("Smoothed", video.describe({"prompt": "a boat", "smoothed": "x"}))

    def test_seedvr2_is_told_by_its_tensors(self):
        for end in ("blocks.31.mlp.all.proj_in_gate.weight", "blocks.35.mlp.all.proj_in_gate.weight", "blocks.35.mlp.vid.proj_out.weight"):
            self.assertTrue(video.is_upscaler(["blocks.0.attn.weight", "model.diffusion_model." + end]), end)
        self.assertFalse(video.is_upscaler(["blocks.30.mlp.all.proj_in_gate.weight", "blocks.35.mlp.vid.proj_out.bias"]))
        self.assertFalse(video.is_upscaler(H3))
        self.assertFalse(video.is_upscaler([]))

    def relay(self, width, **more):
        return dict({"patch_embedding.weight": {"shape": [3072, 48, 1, 2, 2]}, "head.modulation": {"shape": [1, 2, 3072]},
                     "lq_proj_in.conv1.weight": {"shape": [768, width, 1, 1]}}, **more)

    def test_relayvsr_is_told_with_its_one_factor(self):
        """[VIDEO-140] RelayVSR has the tensors of Wan 2.2 5B besides its own: it enlarges films by one factor and makes none."""
        for width, factor in ((192, 2), (768, 4)):
            header = self.relay(width)
            self.assertEqual(video.upscaler_factor(header), factor)
            self.assertEqual(video.upscaler_factor(dict(("model.diffusion_model." + name, about) for name, about in header.items())), factor)
            self.assertIsNone(video.family_of_names(header))
            self.assertEqual(video.not_yet("relayvsr_x2.safetensors", header), "")
        plain = self.relay(192)
        del plain["lq_proj_in.conv1.weight"]
        self.assertEqual((video.upscaler_factor(plain), video.family_of_names(plain)), (0, "wan22_5b"))
        self.assertEqual([video.upscaler_factor(one) for one in ({}, {"lq_proj_in.conv1.weight": {"shape": []}}, {"lq_proj_in.conv1.weight": "x"})], [0, 0, 0])

    def test_relayvsr_decoder_is_told_by_its_metadata(self):
        """[VIDEO-141] The decoders of x2 and x4 have the same tensors: the metadata says which it is, never the name."""
        made = {"lr_encoder.layers.0.weight": {"shape": [64, 3, 3, 3]}, "__metadata__": {"config": '{"upscale_factor": 2}'}}
        self.assertEqual([video.is_relay_decoder(made, factor) for factor in (2, 4)], [True, False])
        for wrong in ({}, {"config": "{}"}, {"config": "no json"}, {"config": "[]"}, {"config": '{"upscale_factor": null}'}, None):
            self.assertFalse(video.is_relay_decoder(dict(made, __metadata__=wrong), 2), wrong)
        self.assertFalse(video.is_relay_decoder({"__metadata__": made["__metadata__"]}, 2))

    def test_sizes_of_a_model_with_one_factor(self):
        """[VIDEO-142] Never past the longest side: a larger film is made smaller first, by whole pixels of the small one."""
        self.assertEqual(video.enlarged_by_own(768, 768, 2), (1536, 1536, 2.0))
        self.assertEqual(video.enlarged_by_own(333, 201, 2), (666, 402, 2.0))
        self.assertEqual(video.enlarged_by_own(960, 540, 4), (3840, 2160, 4.0))
        self.assertEqual(video.enlarged_by_own(1920, 1088, 2), (3840, 2176, 2.0))
        self.assertEqual(video.enlarged_by_own(1344, 768, 4), (3840, 2192, 2.857))
        for size in ((5000, 10), (1, 1), (0, 0), (4097, 4095)):
            for factor in (2, 4):
                width, height, scale = video.enlarged_by_own(*size, factor)
                self.assertTrue(0 < width <= 3840 and 0 < height <= 3840 and not width % factor and not height % factor, (size, width, height))
                self.assertLessEqual(scale, factor)

    def test_defaults_of_the_family_and_of_the_fast_lora(self):
        usual = video.clean({"prompt": "x"}, "minimax_h3", seed=1)
        self.assertEqual((usual["width"], usual["height"], usual["seconds"], usual["steps"]), (1344, 768, 5.0, 20))
        self.assertFalse(usual["fast"])
        self.assertEqual(video.clean({"prompt": "x", "fast": True}, "minimax_h3")["steps"], 8)
        # Not a number is the default, also a bool.
        self.assertEqual(video.clean({"prompt": "x", "seconds": True, "steps": "9"}, "minimax_h3")["steps"], 20)

    def test_options_name_the_models_and_their_families(self):
        made = video.options({"b.safetensors": "minimax_h3", "A.safetensors": "minimax_h3"}, {"minimax_h3": "turbo.safetensors"})
        self.assertEqual([one["name"] for one in made["models"]], ["A.safetensors", "b.safetensors"])
        self.assertEqual(made["families"]["minimax_h3"]["fast"], "turbo.safetensors")
        self.assertTrue(made["families"]["minimax_h3"]["sound"])
        # The page counts the length that will be made with it, as frames_for does.
        self.assertEqual(made["families"]["minimax_h3"]["grid"], [17, 5])
        self.assertTrue(all(size["width"] % 32 == 0 and size["height"] % 32 == 0 for size in made["sizes"]))
        self.assertEqual(video.options({}, {})["models"], [])
        self.assertEqual(video.options({}, {})["upscalers"], [])
        made = video.options({}, {}, {"b.safetensors": 0, "A.safetensors": 0, "a-relay.safetensors": 2})
        self.assertEqual((made["upscalers"], made["enlarge"]), (["A.safetensors", "b.safetensors", "a-relay.safetensors"], [1.5, 2.0, 3.0, 4.0]))
        self.assertEqual(made["enlarge_own"], {"a-relay.safetensors": [2.0]})
        self.assertEqual((made["smoothers"], made["smooth"]), ([], [2, 3, 4]))
        made = video.options({}, {}, (), (), ["rife.safetensors", "Film.safetensors"])
        self.assertEqual(made["smoothers"], ["Film.safetensors", "rife.safetensors"])

    def test_a_step_cache_only_where_it_was_measured_and_there_are_steps_to_skip(self):
        asked = {"prompt": "x", "sampling": {"easycache": {"reuse_threshold": 0.1}, "sag": True, "deepcache": True}}
        kept = video.clean(asked, "wan_t2v")["sampling"]
        self.assertEqual(list(kept), ["easycache"])  # nothing else of what a picture takes
        self.assertEqual(kept["easycache"]["reuse_threshold"], 0.1)
        # Brought into range, and off when it is not asked for or not an option at all.
        self.assertEqual(video.clean(dict(asked, sampling={"easycache": {"reuse_threshold": -4}}), "wan_t2v")["sampling"]["easycache"]["reuse_threshold"], 0.05)
        self.assertEqual(video.clean(dict(asked, sampling={"easycache": {"reuse_threshold": 0.9}}), "wan_t2v")["sampling"]["easycache"]["reuse_threshold"], 0.2)
        self.assertEqual(video.clean(dict(asked, sampling={"easycache": True}), "wan_t2v")["sampling"]["easycache"]["reuse_threshold"], 0.1)
        for given in (None, {}, [], "easycache", {"easycache": False}):
            self.assertNotIn("sampling", video.clean(dict(asked, sampling=given), "wan_t2v"), given)
        # Not beside a fast LoRA, nor on a family of few steps or one it was not tried on.
        self.assertNotIn("sampling", video.clean(dict(asked, fast=True), "wan_t2v"))
        # MiniMax H3 was, and is left out: coloured specks at its usual size.
        for family in ("minimax_h3", "wan_animate2", "wan_s2v", "wan_i2v"):
            self.assertNotIn("sampling", video.clean(asked, family), family)
        made = video.options({"a": "wan_t2v", "b": "wan_animate2"}, {})
        self.assertEqual([made["families"][name]["cache"] for name in ("wan_t2v", "wan_animate2")], [True, False])
        least, most, usual = made["cache"]
        self.assertTrue(least <= usual <= most)

    def test_the_steps_skipped_are_written_down(self):
        film = {"prompt": "a boat", "steps": 20, "sampling": {"easycache": {"reuse_threshold": 0.2}}, "skipped": 0}
        self.assertTrue(video.describe(film).endswith(", EasyCache: 0.2, 0 steps skipped"), video.describe(film))
        self.assertNotIn("EasyCache", video.describe({"prompt": "a boat", "steps": 20}))

    def test_described_as_the_a1111_family_writes_it(self):
        text = video.describe({"prompt": "a boat", "steps": 8, "seed": 3, "width": 864, "height": 480, "model": "h3",
                               "frames": 56, "fps": 24, "seconds": 2.33, "fast": True, "lora": "turbo"})
        self.assertTrue(text.startswith("a boat\nSteps: 8, Seed: 3, Size: 864x480, Model: h3"))
        self.assertIn("Frames: 56, FPS: 24", text)
        self.assertIn("Fast LoRA: turbo", text)
        self.assertNotIn("Stretch", text)
        text = video.describe({"prompt": "a boat", "steps": 8, "keys": {"film": 0, "part": 1, "of": 3}})
        self.assertTrue(text.endswith(", Stretch: 2 of 3"), text)
        text = video.describe({"prompt": "a boat", "steps": 8, "enlarged": {"from": "a", "scale": 2.0, "model": "seedvr2.safetensors"}})
        self.assertTrue(text.endswith(", Enlarged: x2.0 by seedvr2.safetensors"), text)


class FilmLorasTest(unittest.TestCase):
    """The user's own LoRAs of a film: tags in its prompt, as in a picture's."""

    def test_the_halves_of_a_pair_by_their_names(self):
        """[VIDEO-087]"""
        names = ["ink_high_noise", "ink_low_noise", "FogHigh", "FogLow", "rain-H", "rain-L", "sea_HN", "sea_LN", "Wan2.2_mist_low", "a_high_noise_b",
                 "high quality", "Wan2.2 high quality", "highlands", "slow", "shallow_h", "plain", "castle_high", "wan22-both high low"]
        halves = video.lora_halves(names)
        for high, low in (("ink_high_noise", "ink_low_noise"), ("FogHigh", "FogLow"), ("rain-H", "rain-L"), ("sea_HN", "sea_LN")):
            self.assertEqual((halves.pop(high), halves.pop(low)), ({"half": "high", "other": low}, {"half": "low", "other": high}))
        # Alone: the word is a half's only with "noise" beside it, or beside "Wan 2.2".
        self.assertEqual(halves, {"Wan2.2_mist_low": {"half": "low", "missing": "Wan2.2_mist_high"}, "a_high_noise_b": {"half": "high", "missing": "a_low_noise_b"}})
        # Two files of one name in two folders: told by the folder.
        files = {"ink": "wan high_noise\\ink.safetensors", "wan low_noise/ink": "wan low_noise\\ink.safetensors"}
        self.assertEqual(video.lora_halves(list(files), files), {"ink": {"half": "high", "other": "wan low_noise/ink"}, "wan low_noise/ink": {"half": "low", "other": "ink"}})
        self.assertEqual(video.lora_halves([]), {})

    def test_halves_trained_for_different_times_are_a_pair(self):
        """[VIDEO-176] horror_high_20 and horror_low_30 were no pair: the high one went on both halves, and nothing said so."""
        self.assertEqual(video.lora_halves(["horror_high_20", "horror_low_30"]),
                         {"horror_high_20": {"half": "high", "other": "horror_low_30"}, "horror_low_30": {"half": "low", "other": "horror_high_20"}})
        self.assertEqual(video.lora_halves(["Ink_high_noise-e40", "Ink_low_noise-e65"])["Ink_high_noise-e40"], {"half": "high", "other": "Ink_low_noise-e65"})
        # Several of one half: which goes with which is not known, so only the same number is a pair.
        self.assertEqual(video.lora_halves(["fog_high_10", "fog_high_20", "fog_low_20"]),
                         {"fog_high_20": {"half": "high", "other": "fog_low_20"}, "fog_low_20": {"half": "low", "other": "fog_high_20"}})
        self.assertEqual(video.lora_halves(["fog_high_10", "fog_high_20", "fog_low_30"]), {})
        # Another version is another LoRA, and other names stay apart.
        self.assertEqual(video.lora_halves(["sea_high_v1", "sea_low_v2", "rain_high_3", "snow_low_4", "high quality 2", "low quality 3"]), {})

    def test_where_each_goes(self):
        """[VIDEO-087] One of a pair brings the other; a lone half goes on its own; the rest on both."""
        names = ["ink_high_noise", "ink_low_noise", "fog_low_noise", "plain"]

        def on(tags, pair=True):
            return [(one["on"], one["weight"]) for one in video.lora_places(tags, names, {}, pair)]

        self.assertEqual(on([("ink_high_noise", 0.8)]), [(["ink_high_noise", "ink_low_noise"], 0.8)])
        self.assertEqual(on([("INK_low_noise", 0.8)]), [(["ink_high_noise", "ink_low_noise"], 0.8)])
        # Both named: each on its own half with its own weight.
        self.assertEqual(on([("ink_low_noise", 0.5), ("ink_high_noise", 1.0)]), [([None, "ink_low_noise"], 0.5), (["ink_high_noise", None], 1.0)])
        self.assertEqual(on([("fog_low_noise", 1.0), ("plain", -1.0), ("gone", 1.0)]), [([None, "fog_low_noise"], 1.0), (["plain", "plain"], -1.0), ([], 1.0)])
        # A model of one file has no halves.
        self.assertEqual(on([("ink_high_noise", 0.8)], False), [(["ink_high_noise"], 0.8)])
        told = video.loras_told(video.lora_places([("ink_high_noise", 0.8), ("fog_low_noise", 1.0), ("plain", 0.0)], names, {}, True), {"ink_high_noise": (3, 4), "ink_low_noise": (4, 4)})
        self.assertEqual(told, [{"name": "ink_high_noise", "weight": 0.8, "files": ["ink_high_noise", "ink_low_noise"], "layers": [7, 8]},
                                {"name": "fog_low_noise", "weight": 1.0, "files": ["fog_low_noise"], "half": "low", "missing": "fog_high_noise"},
                                {"name": "plain", "weight": 0.0, "files": ["plain"]}])
        lines = video.describe({"prompt": "x", "loras_on": told})
        self.assertIn("LoRA files of ink_high_noise: ink_high_noise + ink_low_noise, LoRA layers of ink_high_noise: 7 of 8, LoRA half of fog_low_noise: low noise only", lines)
        self.assertNotIn("of plain", lines)

    def test_what_a_video_does_not_take_is_said(self):
        """[VIDEO-088]"""
        names = ["ink", "fog"]
        for prompt in ("a boat", "", "a boat <lora:ink>", "<lora:INK:-0.5> <lora:fog:10>", "<lora:ink:0>", "<lora:ink:>"):
            self.assertEqual(video.lora_problem(prompt, names), "", prompt)
        for prompt, says in (("<lora:ink:1> <lora:rain:1>", "The LoRA rain is not here"), ("<lora:ink:1@0.5,0@1>", "changes over the steps"),
                             ("<lora:ink:1:lbw=MIDD>", "has weights by block"), ("<lora:ink:11>", "is not a number from -10 to 10: 11."),
                             ("<lora:ink:nan>", ": nan."), ("<lora:ink:lots>", ": lots.")):
            self.assertIn(says, video.lora_problem(prompt, names), prompt)

    def test_the_model_reads_the_words_without_the_tags(self):
        """[VIDEO-089] Without a tag they stay letter for letter: the same film as ever."""
        self.assertEqual(video.words_of({"prompt": "a boat ,  at sea \n"}), "a boat ,  at sea \n")
        self.assertNotIn("<", video.words_of({"prompt": "a boat <lora:ink:0.8>, at sea", "sound_words": "waves"}))
        self.assertIn("Sound: waves", video.words_of({"prompt": "a boat <lora:ink:0.8>, at sea", "sound_words": "waves"}))
        # Cut at the most a prompt holds, the tags after the cut are kept, one on it is not cut in two.
        kept = video.clean({"prompt": "x" * (video.MAX_TEXT - 3) + "<lora:ink:0.5> more <lora:fog:1>"}, "minimax_h3")["prompt"]
        self.assertEqual(kept, "x" * (video.MAX_TEXT - 3) + ", <lora:ink:0.5>, <lora:fog:1>")

    def test_the_page_is_told_what_fits_each_model(self):
        """[VIDEO-090]"""
        said = video.options({"h3": "minimax_h3", "w": "wan_t2v", "p": "wan22_i2v"}, {}, lines={"w": "Wan 1.3B"}, halves={"a": {"half": "high"}})
        self.assertEqual(dict((one["name"], one["line"]) for one in said["models"]), {"h3": "MiniMax H3", "w": "Wan 1.3B", "p": "Wan 14B"})
        self.assertEqual((said["loraHalves"], said["families"]["wan22_i2v"]["pair"], said["families"]["minimax_h3"]["pair"]), ({"a": {"half": "high"}}, True, False))
        for width, line in ((5120, "Wan 14B"), (1536, "Wan 1.3B"), (99, "")):
            self.assertEqual(video.line_of("wan_t2v", wan(width, 16)), line)
        for family in video.FAMILIES:
            self.assertTrue(family == "wan_t2v" or video.line_of(family), family)


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.library = Library(os.path.join(self.root, "lib"))

    def film(self, text=b"mp4"):
        path = os.path.join(self.root, "made.mp4")
        with open(path, "wb") as handle:
            handle.write(text)
        return path

    def test_a_film_is_kept_beside_its_first_frame_and_goes_with_it(self):
        record = self.library.add_video(self.film(), Image.new("RGB", (64, 32)), {"prompt": "x", "seed": 1}, "s1",
                                        {"frames": 124, "fps": 24, "seconds": 5.17, "sound": True}, "x\nSteps: 8")
        self.assertEqual(record["video"], {"frames": 124, "fps": 24.0, "seconds": 5.17, "sound": True})
        path = self.library.video_path(record["id"])
        self.assertTrue(path and path.endswith(record["id"] + ".mp4"))
        self.assertFalse(os.path.exists(os.path.join(self.root, "made.mp4")), "the film is moved in, not copied")
        self.assertEqual((record["width"], record["height"]), (64, 32))
        # A picture is no film.
        picture = self.library.add(Image.new("RGB", (8, 8)), {"prompt": "y"}, "s1")
        self.assertIsNone(self.library.video_path(picture["id"]))
        self.assertIsNone(self.library.video_path("../" + record["id"]))
        with self.library._lock:
            self.library._drop([record["id"]])
            with self.library._lock:
                self.library._save()
        self.assertFalse(os.path.exists(path))

    def test_an_old_sheet_of_films_stays(self):
        """[LIB-015] A film can not be marked as kept on its station, so none is deleted by itself."""
        first = self.library.add_video(self.film(), Image.new("RGB", (8, 8)), {"prompt": "x"}, "old", {"frames": 5, "fps": 24})
        path = self.library.video_path(first["id"])
        # Sheets of pictures do not push films off: each keeps its own newest sheets.
        for number in range(12):
            time.sleep(0.002)
            self.library.add(Image.new("RGB", (8, 8)), {"prompt": "y"}, "pictures-%d" % number)
        self.assertEqual(self.library.video_path(first["id"]), path)
        for number in range(12):
            time.sleep(0.002)
            self.library.add_video(self.film(), Image.new("RGB", (8, 8)), {"prompt": "z"}, "films-%d" % number, {"frames": 5, "fps": 24})
        self.assertEqual(self.library.video_path(first["id"]), path)
        self.assertTrue(os.path.exists(path))
        self.assertEqual(len(self.library.sheets()), 12)


class SoundPutToFilmTest(unittest.TestCase):
    def test_a_sound_of_more_than_aac_takes_is_put_to_a_film(self):
        """[VIDEO-195] 192 kHz, as a sound taken in may have: AAC ends at 96 kHz."""
        import av
        import numpy

        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        film, sound, both = (os.path.join(root, name) for name in ("film.mp4", "sound.flac", "both.mp4"))
        with av.open(film, "w") as out:
            stream = out.add_stream("libx264", rate=24)
            stream.width, stream.height, stream.pix_fmt = 64, 64, "yuv420p"
            for _number in range(48):
                for packet in stream.encode(av.VideoFrame.from_image(Image.new("RGB", (64, 64), "navy"))):
                    out.mux(packet)
            for packet in stream.encode():
                out.mux(packet)
        with av.open(sound, "w") as out:
            stream = out.add_stream("flac", rate=192000)
            stream.layout = "stereo"
            wave = (numpy.sin(numpy.arange(192000 * 2) * 2 * numpy.pi * 440 / 192000) * 12000).astype(numpy.int16)
            for start in range(0, len(wave), 4096):
                frame = av.AudioFrame.from_ndarray(numpy.repeat(wave[start:start + 4096], 2)[None], format="s16", layout="stereo")
                frame.rate = 192000
                for packet in stream.encode(frame):
                    out.mux(packet)
            for packet in stream.encode():
                out.mux(packet)
        video.with_sound(film, sound, both)
        with av.open(both) as made:
            heard = made.streams.audio[0]
            self.assertEqual(heard.rate, 48000)
            long = sum(frame.samples for frame in made.decode(heard)) / 48000.0
        self.assertAlmostEqual(long, 2.0, delta=0.1)

    def test_a_sound_is_put_under_a_video_in_step(self):
        """[VIDEO-202] The sound came 21 ms late at 48 kHz, 23 at 44.1 and 43 at 24: the encoder's run-in was left in it."""
        import av

        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        film, sound, both = (os.path.join(root, name) for name in ("film.mp4", "sound.flac", "both.mp4"))
        video.write_film([Image.new("RGB", (64, 64), (255,) * 3 if number == 24 else (0,) * 3) for number in range(48)], 24, film)
        for rate in (24000, 44100, 48000, 96000):
            wave = np.zeros((1, rate * 2), np.float32)
            wave[0, rate:rate + rate // 20] = 0.5 * np.sin(np.arange(rate // 20) * 2 * np.pi * 1000 / rate)
            audio.write_sound(wave, rate, sound)
            video.with_sound(film, sound, both)
            with av.open(both) as made:
                flash = next(frame.time for frame in made.decode(video=0) if frame.to_ndarray(format="gray").mean() > 120)
            with av.open(both) as made:
                beep = next(frame.time + int(np.argmax(np.abs(frame.to_ndarray()[0]) > 0.1)) / frame.sample_rate
                            for frame in made.decode(audio=0) if np.abs(frame.to_ndarray()[0]).max() > 0.1)
            self.assertLess(abs(beep - flash), 0.002, rate)

    def test_a_video_says_its_colours(self):
        """[VIDEO-200] LivePortrait's films were BT.601 and did not say so: red 230 20 20 was shown as 246 38 18."""
        import av

        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        path = os.path.join(root, "film.mp4")
        video.write_film([Image.new("RGB", (1280, 720), (230, 20, 20))] * 3, 24, path)
        with av.open(path) as film:
            about = film.streams.video[0].codec_context
            self.assertEqual([int(one) for one in (about.colorspace, about.color_primaries, about.color_trc, about.color_range)], [1, 1, 13, 1])
            frame = next(film.decode(video=0))
            shown = frame.reformat(format="rgb24", src_colorspace=1).to_ndarray()[360, 640]
        self.assertLessEqual(np.abs(shown.astype(int) - (230, 20, 20)).max(), 4, shown)


class FrameAtTest(unittest.TestCase):
    def test_a_frame_of_a_long_video_is_found_without_decoding_all_before_it(self):
        """[VIDEO-194] Each second of it is the frame a reading from the start finds, whatever the video is written like."""
        import av

        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        for name, options in (("plain", {"g": "24", "bf": "0"}), ("open", {"g": "24", "bf": "3", "x264-params": "open-gop=1"}), ("one", {"g": "9999", "keyint_min": "9999", "sc_threshold": "0"})):
            path = os.path.join(root, name + ".mp4")
            with av.open(path, "w") as film:
                stream = film.add_stream("libx264", rate=24, options=options)
                stream.width, stream.height, stream.pix_fmt = 64, 64, "yuv420p"
                for number in range(480):
                    shade = Image.new("RGB", (64, 64), (number % 24 * 10, number // 24 * 12, 128))
                    for packet in stream.encode(av.VideoFrame.from_image(shade)):
                        film.mux(packet)
                for packet in stream.encode():
                    film.mux(packet)
            with av.open(path) as film:
                every = [(frame.time, frame.to_image().convert("RGB").tobytes()) for frame in film.decode(video=0)]
            self.assertEqual(len(every), 480)
            for at in [0, -1, 0.02, 0.5, 1, 0.999, 23 / 24.0, 7.3, 19.95, 19.99, 60] + [number / 24.0 for number in range(230, 266)]:
                meant = [data for time, data in every if time <= at + 1e-6] or [every[0][1]]
                self.assertEqual(video.frame_at(path, at).tobytes(), meant[-1], "%s at %s" % (name, at))
        decoded = []

        class Counting:
            def __init__(self, film):
                self.film = film

            def __getattr__(self, name):
                return getattr(self.film, name)

            def __enter__(self):
                return self

            def __exit__(self, *_):
                self.film.close()

            def decode(self, *given):
                for frame in self.film.decode(*given):
                    decoded.append(frame.time)
                    yield frame

        real = av.open
        with mock.patch("av.open", lambda path, **more: Counting(real(path, **more))):
            video.frame_at(os.path.join(root, "plain.mp4"), 15)
        self.assertLess(len(decoded), 30)


class FakeHostTest(unittest.TestCase):
    def test_a_film_from_a_first_to_a_last_picture_blends_one_into_the_other(self):
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root, True)
        path = os.path.join(root, "film.mp4")
        request = video.clean({"prompt": "x", "seconds": 2, "width": 512, "height": 512}, "minimax_h3", seed=3)
        red, blue = Image.new("RGB", (32, 32), (220, 0, 0)), Image.new("RGB", (32, 32), (0, 0, 220))
        made = FakeHost().make_video(request, red, blue, path, lambda: False)
        # As long as it is (6 frames), from the first picture to the last.
        self.assertEqual(made["frames"], 6)
        start, end = video.frame_at(path, 0).getpixel((32, 32)), video.frame_at(path, 10).getpixel((32, 32))
        self.assertGreater(start[0], 180)
        self.assertLess(start[2], 40)
        self.assertGreater(end[2], 180)
        self.assertLess(end[0], 40)
        # A film from words, or from a first picture alone, says it is as long as asked.
        self.assertEqual(FakeHost().make_video(request, red, None, path, lambda: False)["frames"], request["frames"])
        self.assertEqual(FakeHost().make_video(request, None, None, path, lambda: False)["frames"], request["frames"])


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)

    def works(self, host):
        works = Works(host, os.path.join(self.root, "data"))
        return works

    def wait(self, works, job_id):
        for _ in range(200):
            job = works.queue.get(job_id)
            if job is not None and job.state in ("done", "failed", "cancelled"):
                return job
            time.sleep(0.02)
        self.fail("the job did not end")

    def test_a_film_of_the_pair_says_its_files(self):
        works = self.works(FakeHost())
        name = "fake-wan2.2_i2v_14B (high + low noise)"
        status, body = works.answer_video({"prompt": "x", "model": name})
        self.assertEqual((status, "from a picture" in body["error"]), (400, True))
        picture = works.library.add(Image.new("RGB", (64, 64), (200, 40, 40)), {"prompt": "p"}, "pictures")["id"]
        for key in ("first", "last"):
            status, body = works.answer_video({"prompt": "x", "model": name, key: picture})
            self.assertEqual(status, 200, body)
            film = works.library.get(self.wait(works, body["job"]["id"]).pictures[0])
            self.assertEqual(film["params"]["files"], ["fake-wan2.2_i2v_high_noise_14B.safetensors", "fake-wan2.2_i2v_low_noise_14B.safetensors"])
            self.assertIn("Model files: fake-wan2.2_i2v_high_noise_14B.safetensors + fake-wan2.2_i2v_low_noise_14B.safetensors",
                          video.describe(film["params"]))

    def test_a_host_without_video_models_says_so(self):
        host = FakeHost()
        host.films = False
        works = self.works(host)
        status, answer = works.answer_video({"prompt": "x", "model": "h3.safetensors"})
        self.assertEqual(status, 400)
        self.assertIn("no video model", answer["error"])
        self.assertEqual(works.video_options()["models"], [])

    def test_a_part_that_is_not_here_is_said_before_the_queue(self):
        """[VIDEO-045] It was found only when the job's turn came."""
        host = FilmHost(fast="turbo.safetensors")
        works = self.works(host)
        status, answer = works.answer_video({"prompt": "x", "model": "h3.safetensors", "fast": True})
        film = self.wait(works, answer["job"]["id"]).pictures[0]
        told = "The video model h3.safetensors needs a VAE named minimax_h3_video_vae, in the vae folder."
        asked = []
        host.video_missing = lambda name, picture=True: asked.append((name, picture)) or told
        picture = works.library.add(Image.new("RGB", (16, 16)), {"prompt": "p"}, "pictures")["id"]
        with mock.patch.object(works.queue, "submit") as submit:
            self.assertEqual(works.answer_video({"prompt": "x", "model": "h3.safetensors"}), (400, {"error": told}))
            self.assertEqual(works.answer_video({"prompt": "x", "model": "h3.safetensors", "last": picture}), (400, {"error": told}))
            self.assertEqual(works.answer_video_finish({"id": film}), (400, {"error": told}))
        submit.assert_not_called()
        self.assertEqual(asked, [("h3.safetensors", False), ("h3.safetensors", True), ("h3.safetensors", False)])

    def test_a_sheet_of_films_is_made_and_served(self):
        host = FilmHost(fast="minimax_h3_fl2v_turbo.safetensors")
        works = self.works(host)
        start = works.library.add(Image.new("RGB", (16, 16), (200, 10, 10)), {"prompt": "a red square"}, "pictures")
        self.assertEqual(works.answer_video({"prompt": " ", "model": "h3.safetensors"})[0], 400)
        self.assertEqual(works.answer_video({"prompt": "x", "model": "other.safetensors"})[0], 400)
        self.assertEqual(works.answer_video({"prompt": "x", "model": "h3.safetensors", "first": "gone"})[0], 400)
        status, answer = works.answer_video({"prompt": "the square turns", "model": "h3.safetensors", "count": 2, "seed": 10,
                                             "width": 640, "height": 640, "seconds": 2, "fast": True, "first": start["id"]})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        self.assertEqual(len(job.pictures), 2)
        self.assertEqual([asked[0]["seed"] for asked in host.asked], [10, 11])
        self.assertTrue(all(asked[1] and not asked[2] for asked in host.asked))
        record = works.library.get(job.pictures[1])
        self.assertEqual(record["params"]["lora"], "minimax_h3_fl2v_turbo.safetensors")
        self.assertEqual(record["params"]["steps"], 8)
        self.assertEqual(record["video"]["frames"], video.frames_for("minimax_h3", 2))
        self.assertEqual(record["sheet"], answer["sheet"])
        served = works.video_file(job.pictures[1])
        self.assertEqual(served[1], "video/mp4")
        with open(served[0], "rb") as handle:
            self.assertEqual(handle.read(), b"film of seed 11")
        self.assertIsNone(works.video_file(start["id"]))
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith(".making.mp4")])
        self.assertEqual(works.video_options()["families"]["minimax_h3"]["fast"], "minimax_h3_fl2v_turbo.safetensors")

    def test_a_picture_deleted_while_the_job_waits_stops_it(self):
        """[VIDEO-042] The film is not made without the picture it was asked with."""
        host = FilmHost()
        works = self.works(host)
        add = lambda: works.library.add(Image.new("RGB", (16, 16), (200, 10, 10)), {"prompt": "p"}, "pictures")["id"]  # noqa: E731
        for key, said in (("first", "to start on"), ("last", "to end on"), ("between", "to pass through"), ("after", "The video to continue")):
            asked = {"prompt": "x", "model": "h3.safetensors", "first": add(), "last": add()}
            if key == "between":
                asked["between"] = [add()]
            if key == "after":
                film = self.wait(works, works.answer_video({"prompt": "x", "model": "h3.safetensors"})[1]["job"]["id"])
                asked = {"prompt": "x", "model": "h3.safetensors", "after": film.pictures[0]}
            jobs = []
            with mock.patch.object(works.queue, "submit", side_effect=lambda kind, request, total: jobs.append(Job(kind, request, total)) or {"id": ""}):
                self.assertEqual(works.answer_video(asked)[0], 200)
            gone = asked[key][0] if key == "between" else asked[key]
            with works.library._lock:
                works.library._drop([gone])
            host.asked = []
            with self.assertRaises(RuntimeError) as raised:
                works._run_video(jobs[0])
            self.assertIn(said, str(raised.exception))
            self.assertEqual(host.asked, [])

    def test_films_have_sheets_of_their_own_and_are_finished_and_framed(self):
        works = self.works(FakeHost())
        works.library.add(Image.new("RGB", (16, 16)), {"prompt": "a picture"}, "pictures")
        status, answer = works.answer_video({"prompt": "circles drift", "model": "fake-video.safetensors", "count": 2,
                                             "seed": 4, "fast": True, "width": 640, "height": 640, "seconds": 1})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        # Pick has the pictures alone, the Video station the films alone; the tray no film.
        self.assertEqual([sheet["id"] for sheet in works.library.sheets()], ["pictures"])
        films = works.answer_videos()[1]["sheets"]
        self.assertEqual([sheet["id"] for sheet in films], [answer["sheet"]])
        self.assertEqual([film["finished"] for film in films[0]["pictures"]], ["", ""])
        draft = films[0]["pictures"][0]
        self.assertEqual(draft["params"]["lora"], "fake-video-turbo.safetensors")
        works.library.mark(draft["id"], {"picked": True})
        self.assertEqual(works.library.tray(), [])
        # Finished: the same seed, the full steps, no fast LoRA, kept beside the draft.
        status, finish = works.answer_video_finish({"id": draft["id"]})
        self.assertEqual(status, 200)
        job = self.wait(works, finish["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        final = works.library.get(job.pictures[0])
        self.assertEqual((final["kind"], final["parent"]), ("final", draft["id"]))
        self.assertEqual((final["params"]["seed"], final["params"]["steps"], final["params"]["fast"]), (4, 20, False))
        self.assertNotIn("lora", final["params"])
        self.assertEqual(works.answer_videos()[1]["sheets"][0]["pictures"][0]["finished"], final["id"])
        self.assertEqual(works.answer_video_finish({"id": final["id"]})[0], 404)
        self.assertEqual(works.answer_video_finish({"id": "nothing"})[0], 404)
        # A frame taken out: a picture of its own, picked, saying which film and when.
        status, framed = works.answer_video_frame({"id": final["id"], "at": 0.1})
        self.assertEqual(status, 200)
        picture = framed["picture"]
        self.assertTrue(picture["picked"])
        self.assertEqual(picture["params"]["frame_of"], {"id": draft["id"], "at": 0.1})
        self.assertEqual([one["id"] for one in works.library.tray()], [picture["id"]])
        self.assertEqual(works.answer_video_frame({"id": picture["id"]})[0], 404)

    def test_a_film_through_keyframes_is_made_stretch_by_stretch(self):
        host = FilmHost()
        works = self.works(host)
        colours = [(200, 0, 0), (0, 200, 0), (200, 200, 0), (0, 0, 200)]
        ids = [works.library.add(Image.new("RGB", (16, 16), colour), {"prompt": "a square"}, "pictures")["id"] for colour in colours]
        asked = {"prompt": "the square changes colour", "model": "h3.safetensors", "count": 2, "seed": 10, "seconds": 2,
                 "first": ids[0], "between": ids[1:3], "last": ids[3]}
        status, answer = works.answer_video(asked)
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        # Two films of three stretches each: from each picture to the next, a film's stretches with its seed.
        self.assertEqual(job.total, 6)
        self.assertEqual(len(job.pictures), 6)
        self.assertEqual([one[0]["seed"] for one in host.asked], [10, 10, 10, 11, 11, 11])
        self.assertEqual(host.pairs, [(colours[0], colours[1]), (colours[1], colours[2]), (colours[2], colours[3])] * 2)
        records = [works.library.get(one) for one in job.pictures]
        self.assertEqual([record["params"]["keys"] for record in records],
                         [{"film": film, "part": part, "of": 3} for film in (0, 1) for part in (0, 1, 2)])
        self.assertEqual([(record["params"]["first"], record["params"]["last"]) for record in records[:3]],
                         [(ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[3])])
        self.assertTrue(all("between" not in record["params"] for record in records))
        self.assertEqual({record["sheet"] for record in records}, {answer["sheet"]})
        self.assertEqual({record["kind"] for record in records}, {"draft"})
        # A stretch finished: still that stretch, from and to its own pictures.
        status, finish = works.answer_video_finish({"id": records[1]["id"]})
        self.assertEqual(status, 200)
        job = self.wait(works, finish["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        final = works.library.get(job.pictures[0])
        self.assertEqual(final["params"]["keys"], {"film": 0, "part": 1, "of": 3})
        self.assertEqual((final["params"]["first"], final["params"]["last"]), (ids[1], ids[2]))
        self.assertEqual(host.pairs[-1], (colours[1], colours[2]))
        # A picture to pass through that is gone is refused; with no last picture they are not asked.
        status, refused = works.answer_video(dict(asked, between=[ids[1], "gone"]))
        self.assertEqual((status, refused), (400, {"error": "A picture to pass through is not in the library any more."}))
        status, answer = works.answer_video(dict(asked, last="", count=1))
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.total, 1)
        record = works.library.get(job.pictures[0])
        self.assertNotIn("keys", record["params"])
        self.assertEqual((record["params"]["first"], record["params"]["last"]), (ids[0], ""))
        # One picture between: two stretches; none between: one film from the first to the last.
        for between, parts in (([ids[1]], 2), ([], 1)):
            host.pairs.clear()
            status, answer = works.answer_video(dict(asked, between=between, count=1))
            self.assertEqual(status, 200)
            job = self.wait(works, answer["job"]["id"])
            self.assertEqual(job.total, parts)
            records = [works.library.get(one) for one in job.pictures]
            if parts == 2:
                self.assertEqual([record["params"]["keys"] for record in records], [{"film": 0, "part": 0, "of": 2}, {"film": 0, "part": 1, "of": 2}])
                self.assertEqual(host.pairs, [(colours[0], colours[1]), (colours[1], colours[3])])
            else:
                self.assertNotIn("keys", records[0]["params"])
                self.assertEqual((records[0]["params"]["first"], records[0]["params"]["last"]), (ids[0], ids[3]))
                self.assertEqual(host.pairs, [(colours[0], colours[3])])

    def test_a_film_carried_on_from_the_end_of_another(self):
        host = FakeHost()
        works = self.works(host)
        red = works.library.add(Image.new("RGB", (64, 64), (220, 0, 0)), {"prompt": "red"}, "pictures")["id"]
        blue = works.library.add(Image.new("RGB", (64, 64), (0, 0, 220)), {"prompt": "blue"}, "pictures")["id"]
        green = works.library.add(Image.new("RGB", (64, 64), (0, 220, 0)), {"prompt": "green"}, "pictures")["id"]
        asked = {"prompt": "the colour changes", "model": "fake-video.safetensors", "count": 1, "seed": 3, "seconds": 1,
                 "width": 512, "height": 512}
        status, answer = works.answer_video(dict(asked, first=red, last=blue))
        job = self.wait(works, answer["job"]["id"])
        before = job.pictures[0]
        # Carried on: it starts on the last frame of the film before (blue), on a sheet of its own.
        status, answer = works.answer_video(dict(asked, after=before, first=green))
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        carried = works.library.get(job.pictures[0])
        self.assertEqual((carried["params"]["after"], carried["params"]["first"]), (before, ""))
        start = video.frame_at(works.video_file(carried["id"])[0], 0).getpixel((32, 32))
        self.assertGreater(start[2], 180)
        self.assertLess(start[0] + start[1], 60)
        self.assertNotEqual(carried["sheet"], works.library.get(before)["sheet"])
        # Through a picture to an end: only the first stretch starts where the film before ends.
        status, answer = works.answer_video(dict(asked, after=before, between=[green], last=red))
        job = self.wait(works, answer["job"]["id"])
        stretches = [works.library.get(one)["params"] for one in job.pictures]
        self.assertEqual([(one["after"], one["first"], one["last"]) for one in stretches], [(before, "", green), ("", green, red)])
        start = video.frame_at(works.video_file(job.pictures[1])[0], 0).getpixel((32, 32))
        self.assertGreater(start[1], 180)
        # Finished: from the same end again.
        status, finish = works.answer_video_finish({"id": carried["id"]})
        job = self.wait(works, finish["job"]["id"])
        final = works.library.get(job.pictures[0])
        self.assertEqual(final["params"]["after"], before)
        self.assertGreater(video.frame_at(works.video_file(final["id"])[0], 0).getpixel((32, 32))[2], 180)
        # A picture is not a film to carry on; nor is a film that is gone, and it is not finished without it:
        # another film would come of a long render ([VIDEO-029]).
        refused = (400, {"error": "The video to continue is no longer in the library."})
        self.assertEqual(works.answer_video(dict(asked, after=red)), refused)
        os.remove(works.library.video_path(before))
        self.assertEqual(works.answer_video(dict(asked, after=before)), refused)
        self.assertEqual(works.answer_video_finish({"id": carried["id"]}), refused)

    def test_a_picture_moved_as_the_people_of_a_film_move(self):
        works = self.works(FakeHost())
        red = works.library.add(Image.new("RGB", (64, 64), (220, 0, 0)), {"prompt": "red"}, "pictures")["id"]
        status, answer = works.answer_video({"prompt": "circles", "model": "fake-video.safetensors", "count": 1, "seed": 1, "seconds": 1})
        dance = self.wait(works, answer["job"]["id"]).pictures[0]
        asked = {"prompt": "a red figure dances", "model": "fake-wan-animate.safetensors", "count": 2, "seed": 4, "seconds": 5}
        # The film and the picture are needed, and must be there.
        self.assertEqual(works.answer_video(dict(asked, first=red)), (400, {"error": "Choose a video to copy the motion from."}))
        gone = (400, {"error": "The source video for motion is no longer in the library."})
        self.assertEqual(works.answer_video(dict(asked, first=red, motion_from="nothing")), gone)
        self.assertEqual(works.answer_video(dict(asked, first=red, motion_from=red)), gone)
        self.assertEqual(works.answer_video(dict(asked, motion_from=dance)),
                         (400, {"error": "Choose a picture to animate. Its character follows the video's motion."}))
        status, answer = works.answer_video(dict(asked, first=red, motion_from=dance))
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        films = [works.library.get(one) for one in job.pictures]
        # At the motion film's rate, as long as it (its 39 frames make 37 on Wan's grid), seed by seed.
        self.assertEqual([film["params"]["seed"] for film in films], [4, 5])
        film = films[0]
        self.assertEqual((film["params"]["motion_from"], film["params"]["first"], film["params"]["fps"]), (dance, red, 24))
        self.assertEqual((job.request["frames"], job.request["seconds"]), (37, 1.54))
        self.assertEqual((film["video"]["frames"], film["video"]["fps"]), (6, 24))  # the fake host makes 6
        frame = video.frame_at(works.video_file(film["id"])[0], 0).getpixel((10, 10))
        self.assertGreater(frame[0], 100)  # half the red picture over the motion film's frame
        # Finished: the same motion again.
        status, finish = works.answer_video_finish({"id": film["id"]})
        self.assertEqual(status, 200)
        final = works.library.get(self.wait(works, finish["job"]["id"]).pictures[0])
        self.assertEqual((final["params"]["motion_from"], final["params"]["fps"]), (dance, 24))
        # The motion film gone: finishing is refused, and a job already asked for fails.
        works.host.delay = 0.3
        works.answer_video({"prompt": "y", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        status, answer = works.answer_video(dict(asked, first=red, motion_from=dance, count=1))
        os.remove(works.library.video_path(dance))
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "failed")
        self.assertIn("source video for motion is no longer in the library", job.error)
        self.assertEqual(works.answer_video_finish({"id": film["id"]}), gone)

    def test_a_film_from_one_picture_to_another_on_wan(self):
        works = self.works(FakeHost())
        red = works.library.add(Image.new("RGB", (64, 64), (220, 0, 0)), {"prompt": "red"}, "pictures")["id"]
        blue = works.library.add(Image.new("RGB", (64, 64), (0, 0, 220)), {"prompt": "blue"}, "pictures")["id"]
        status, answer = works.answer_video({"prompt": "red turns blue", "model": "fake-wan-flf2v.safetensors", "count": 1, "seed": 2,
                                             "first": red, "last": blue, "seconds": 2})
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        film = works.library.get(job.pictures[0])
        self.assertEqual((film["params"]["first"], film["params"]["last"], film["params"]["family"]), (red, blue, "wan_flf2v"))
        start, end = (video.frame_at(works.video_file(film["id"])[0], at).getpixel((4, 4)) for at in (0, 10))
        self.assertGreater(start[0], start[2])
        self.assertGreater(end[2], end[0])

    def voice(self, works, seconds=2.0):
        """A sound of the library: a tone that grows louder, `seconds` long."""
        import math
        import struct
        import wave

        path = os.path.join(self.root, "voice.flac")
        rate = 16000
        with wave.open(path, "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(rate)
            count = int(seconds * rate)
            out.writeframes(b"".join(struct.pack("<h", int(30000 * (index / float(count)) * math.sin(index / 8.0))) for index in range(count)))
        return works.library.add_sound(path, Image.new("RGB", (8, 8)), {"prompt": "a voice"}, "sounds", {"seconds": seconds, "rate": rate, "channels": 1})["id"]

    def test_a_picture_speaks_a_voice(self):
        works = self.works(FakeHost())
        face = works.library.add(Image.new("RGB", (64, 64), (40, 40, 160)), {"prompt": "a face"}, "pictures")["id"]
        voice = self.voice(works, 2.0)
        asked = {"prompt": "she speaks", "model": "fake-wan-i2v.safetensors", "count": 2, "seed": 3, "seconds": 9, "first": face, "voice": voice, "fast": True}
        self.assertTrue(works.video_options()["families"]["wan_i2v"]["talk"])
        self.assertEqual(works.answer_video(dict(asked, first="")), (400, {"error": "Choose the picture that speaks."}))
        gone = (400, {"error": "The voice is no longer in the library: choose a sound or a video with sound."})
        self.assertEqual(works.answer_video(dict(asked, voice="nothing")), gone)
        self.assertEqual(works.answer_video(dict(asked, voice=face)), gone)  # a picture is no voice
        status, answer = works.answer_video(asked)
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        # As long as the voice at 25 a second (50 frames make 49), seed by seed, with the voice as its sound.
        self.assertEqual((job.request["fps"], job.request["frames"], job.request["seconds"]), (25, 49, 1.96))
        films = [works.library.get(one) for one in job.pictures]
        self.assertEqual([film["params"]["seed"] for film in films], [3, 4])
        film = films[0]
        self.assertEqual((film["params"]["voice"], film["video"]["sound"], film["video"]["fps"]), (voice, True, 25))
        import av

        with av.open(works.video_file(film["id"])[0]) as made:
            self.assertEqual(len(made.streams.audio), 1)
        # Louder at the end than at the start: the fake host lights the picture with the voice.
        first, last = (video.frame_at(works.video_file(film["id"])[0], at).getpixel((4, 4)) for at in (0, 0.2))
        self.assertGreater(last[0], first[0])
        # A film with its sound is a voice too; one without sound is not.
        status, plain = works.answer_video({"prompt": "c", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        silent = self.wait(works, plain["job"]["id"]).pictures[0]
        self.assertEqual(works.answer_video(dict(asked, voice=silent)), gone)
        status, sounded = works.answer_video_sound({"id": silent, "sound": voice})
        self.assertEqual(status, 200)
        status, answer = works.answer_video(dict(asked, voice=sounded["film"]["id"], count=1))
        self.assertEqual(status, 200, answer)
        self.assertEqual(self.wait(works, answer["job"]["id"]).state, "done")
        # Finished: the same voice again; the voice gone, finishing is refused and a job asked for fails.
        status, finish = works.answer_video_finish({"id": film["id"]})
        self.assertEqual(status, 200, finish)
        final = works.library.get(self.wait(works, finish["job"]["id"]).pictures[0])
        self.assertEqual((final["params"]["voice"], final["params"]["fps"]), (voice, 25))
        works.host.delay = 0.3
        works.answer_video({"prompt": "y", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        status, answer = works.answer_video(dict(asked, count=1))
        os.remove(works.library.sound_path(voice))
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "failed")
        self.assertIn("The voice is no longer in the library", job.error)
        self.assertEqual(works.answer_video_finish({"id": film["id"]}), gone)

    def test_two_people_speak_one_after_the_other(self):
        class Heard(FakeHost):
            voices = []

            def make_video(self, request, first, last, path, stopped, motion=None, voice=None):
                Heard.voices.append(voice)
                return FakeHost.make_video(self, request, first, last, path, stopped, motion=motion, voice=voice)

        host = Heard()
        works = self.works(host)
        face = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "two faces"}, "pictures")["id"]
        one, two = self.voice(works, 2.0), self.voice(works, 1.0)
        self.assertTrue(works.video_options()["families"]["wan_i2v"]["talkTwo"])
        asked = {"prompt": "they talk", "model": "fake-wan-i2v.safetensors", "count": 1, "seed": 3, "first": face, "voice": one, "voice2": two,
                 "first_side": "right"}
        status, answer = works.answer_video(asked)
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        # As long as both voices, one after the other: 75 frames at 25 make 73.
        self.assertEqual((job.request["frames"], job.request["voice2"], job.request["first_side"]), (73, two, "right"))
        self.assertEqual(Heard.voices[-1], [works.library.sound_path(one), works.library.sound_path(two)])
        film = works.library.get(job.pictures[0])
        self.assertEqual((film["params"]["voice2"], film["params"]["first_side"]), (two, "right"))
        # Finished: both voices again.
        status, finish = works.answer_video_finish({"id": film["id"]})
        self.assertEqual(status, 200, finish)
        self.wait(works, finish["job"]["id"])
        self.assertEqual(len(Heard.voices[-1]), 2)
        # One voice: a file, not a list.
        status, answer = works.answer_video(dict(asked, voice2=""))
        self.assertEqual(self.wait(works, answer["job"]["id"]).request["frames"], 49)
        self.assertEqual(Heard.voices[-1], works.library.sound_path(one))
        # The second voice gone, or no model for two: said.
        self.assertEqual(works.answer_video(dict(asked, voice2="nothing")),
                         (400, {"error": "The second voice is no longer in the library: choose a sound or a video with sound."}))
        host.talks_two = False
        self.assertFalse(works.video_options()["families"]["wan_i2v"]["talkTwo"])
        status, refused = works.answer_video(asked)
        self.assertEqual(status, 400)
        self.assertIn("no model here to make two people speak", refused["error"])
        # The second voice gone after it was asked for: the job fails.
        host.talks_two = True
        works.host.delay = 0.3
        works.answer_video({"prompt": "y", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        status, answer = works.answer_video(asked)
        os.remove(works.library.sound_path(two))
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "failed")
        self.assertIn("The second voice is no longer in the library", job.error)

    def test_wan_s2v_moves_a_picture_to_a_voice(self):
        host = FakeHost()
        works = self.works(host)
        face = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a face"}, "pictures")["id"]
        one = self.voice(works, 2.0)
        self.assertTrue(works.video_options()["families"]["wan_s2v"]["voiceNeeded"])
        asked = {"prompt": "she sings", "model": "fake-wan-s2v.safetensors", "count": 1, "seed": 3, "first": face, "voice": one}
        self.assertEqual(works.answer_video(dict(asked, voice="")), (400, {"error": "Wan S2V animates the picture to match a voice: choose a voice."}))
        self.assertEqual(works.answer_video(dict(asked, first="")), (400, {"error": "Choose the picture that speaks."}))
        status, answer = works.answer_video(asked)
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        # As long as the voice, at 16 frames a second: 32 frames make 29 on the grid.
        self.assertEqual((job.request["fps"], job.request["frames"], job.request["voice"]), (16, 29, one))
        host.talks = False
        self.assertFalse(works.video_options()["families"]["wan_s2v"]["talk"])
        self.assertEqual(works.answer_video(asked), (400, {"error": "Wan S2V needs the audio encoder wav2vec2_large_english in the audio_encoders folder."}))

    def test_a_voice_without_a_model_to_speak_with(self):
        host = FakeHost()
        host.talks = False
        works = self.works(host)
        face = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "a face"}, "pictures")["id"]
        self.assertFalse(works.video_options()["families"]["wan_i2v"]["talk"])
        status, answer = works.answer_video({"prompt": "x", "model": "fake-wan-i2v.safetensors", "first": face, "voice": self.voice(works)})
        self.assertEqual(status, 400)
        self.assertIn("No model is installed to make a video speak", answer["error"])
        # Without a voice the same model makes a film from the picture, at its own rate.
        status, answer = works.answer_video({"prompt": "x", "model": "fake-wan-i2v.safetensors", "first": face, "seconds": 2})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual((job.state, job.request["fps"], job.request["voice"]), ("done", 16, ""))

    def test_a_film_enlarged(self):
        host = FakeHost()
        works = self.works(host)
        self.assertEqual(works.video_options()["upscalers"], ["fake-seedvr2.safetensors", "fake-relayvsr-x4.safetensors"])
        red = works.library.add(Image.new("RGB", (64, 64), (220, 0, 0)), {"prompt": "red"}, "pictures")["id"]
        status, answer = works.answer_video({"prompt": "a red square", "model": "fake-video.safetensors", "count": 1, "seed": 9,
                                             "seconds": 1, "width": 512, "height": 384, "first": red, "fast": True})
        film = works.library.get(self.wait(works, answer["job"]["id"]).pictures[0])
        status, answer = works.answer_video_upscale({"id": film["id"], "scale": 3})
        self.assertEqual(status, 200)
        self.assertEqual(answer["sheet"], film["sheet"])
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        self.assertEqual((job.kind, job.total, job.request["label"]), ("video_upscale", 1, "Enlarging a film"))
        big = works.library.get(job.pictures[0])
        # Beside the film on its sheet, three times as large, with what it was made from.
        self.assertEqual(big["sheet"], film["sheet"])
        self.assertEqual((big["width"], big["height"]), (192, 192))
        self.assertEqual((big["params"]["width"], big["params"]["height"]), (512, 384))
        self.assertEqual(big["params"]["enlarged"], {"from": film["id"], "scale": 3.0, "model": "fake-seedvr2.safetensors"})
        self.assertEqual((big["params"]["seed"], big["params"]["prompt"], big["kind"]), (9, "a red square", "draft"))
        self.assertEqual((big["video"]["frames"], big["video"]["fps"], big["video"]["seconds"]), (6, 24, 0.25))
        self.assertFalse(big["video"]["sound"])
        frame = video.frame_at(works.video_file(big["id"])[0], 0)
        self.assertEqual(frame.size, (192, 192))
        self.assertGreater(frame.getpixel((96, 96))[0], 180)
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith(".making.mp4")])
        # A picture or nothing is not a film; a host without an upscaler says so; a scale out of range is brought in.
        self.assertEqual(works.answer_video_upscale({"id": red})[0], 404)
        self.assertEqual(works.answer_video_upscale({})[0], 404)
        status, answer = works.answer_video_upscale({"id": film["id"], "scale": 99, "model": "other.safetensors"})
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual((job.request["model"], job.request["seed"]), ("fake-seedvr2.safetensors", 9))
        self.assertEqual(works.library.get(job.pictures[0])["params"]["enlarged"]["scale"], 4.0)
        # A model that knows one factor alone makes it so, whatever was asked.
        status, answer = works.answer_video_upscale({"id": film["id"], "scale": 1.5, "model": "fake-relayvsr-x4.safetensors"})
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual((job.state, job.request["factor"], job.request["scale"]), ("done", 4, 4.0))
        larger = works.library.get(job.pictures[0])
        self.assertEqual((larger["width"], larger["height"], larger["params"]["enlarged"]["model"]), (256, 256, "fake-relayvsr-x4.safetensors"))
        host.films = False
        status, refused = works.answer_video_upscale({"id": film["id"]})
        self.assertEqual(status, 400)
        self.assertIn("SeedVR2", refused["error"])
        self.assertEqual(works.video_options()["upscalers"], [])

    def test_a_film_made_smoother_or_slowed(self):
        host = FakeHost()
        works = self.works(host)
        self.assertEqual(works.video_options()["smoothers"], ["fake-rife.safetensors"])
        status, answer = works.answer_video({"prompt": "a red square", "model": "fake-video.safetensors", "count": 1, "seed": 9,
                                             "seconds": 1, "width": 64, "height": 64})
        film = works.library.get(self.wait(works, answer["job"]["id"]).pictures[0])
        status, answer = works.answer_video_smooth({"id": film["id"], "times": 3})
        self.assertEqual(status, 200)
        self.assertEqual(answer["sheet"], film["sheet"])
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        self.assertEqual((job.kind, job.total, job.request["label"], job.request["slow"]), ("video_smooth", 1, "Putting frames between frames", False))
        smooth = works.library.get(job.pictures[0])
        # Six frames, two more between each two: 16, three times the rate, as long.
        self.assertEqual(smooth["sheet"], film["sheet"])
        self.assertEqual((smooth["width"], smooth["height"]), (64, 64))
        self.assertEqual(smooth["params"]["smoothed"], {"from": film["id"], "times": 3, "slow": False, "model": "fake-rife.safetensors"})
        self.assertEqual((smooth["params"]["seed"], smooth["params"]["prompt"]), (9, "a red square"))
        self.assertEqual((smooth["video"]["frames"], smooth["video"]["fps"], smooth["video"]["seconds"]), (16, 72, 0.22))
        self.assertIn("Smoothed: x3 frames by fake-rife.safetensors", smooth["about"] if "about" in smooth else video.describe(smooth["params"]))
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith(".making.mp4")])
        # Slowed: at the film's own rate, as many times longer.
        status, answer = works.answer_video_smooth({"id": film["id"], "times": 2, "slow": True, "model": "other.safetensors"})
        job = self.wait(works, answer["job"]["id"])
        slow = works.library.get(job.pictures[0])
        self.assertEqual((job.request["model"], job.request["slow"]), ("fake-rife.safetensors", True))
        self.assertEqual((slow["video"]["frames"], slow["video"]["fps"], slow["video"]["seconds"]), (11, 24, 0.46))
        self.assertTrue(slow["params"]["smoothed"]["slow"])
        # "slow" only when it is true; a picture or nothing is not a film; no model, it says so.
        status, answer = works.answer_video_smooth({"id": film["id"], "slow": "yes"})
        self.assertFalse(self.wait(works, answer["job"]["id"]).request["slow"])
        red = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "red"}, "pictures")["id"]
        self.assertEqual(works.answer_video_smooth({"id": red})[0], 404)
        self.assertEqual(works.answer_video_smooth(None)[0], 404)
        host.films = False
        status, refused = works.answer_video_smooth({"id": film["id"]})
        self.assertEqual(status, 400)
        self.assertIn("RIFE or FILM", refused["error"])
        self.assertEqual(works.video_options()["smoothers"], [])

    def test_a_film_too_long_to_smooth_is_refused(self):
        works = self.works(FakeHost())
        status, answer = works.answer_video({"prompt": "x", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        film = self.wait(works, answer["job"]["id"]).pictures[0]
        record = works.library.get(film)
        works.library.get = lambda one: dict(record, video=dict(record["video"], frames=900)) if one == film else None
        status, refused = works.answer_video_smooth({"id": film, "times": 4})
        self.assertEqual(status, 400)
        self.assertIn("1500 frames at most", refused["error"])

    def test_a_failed_smoothing_leaves_nothing_behind(self):
        class Breaks(FakeHost):
            def smooth_video(self, request, source, path, stopped):
                with open(path, "wb") as handle:
                    handle.write(b"half a film")
                raise RuntimeError("out of memory")

        works = self.works(Breaks())
        status, answer = works.answer_video({"prompt": "x", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        film = self.wait(works, answer["job"]["id"]).pictures[0]
        status, answer = works.answer_video_smooth({"id": film})
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual((job.state, job.error), ("failed", "out of memory"))
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith(".making.mp4")])
        self.assertEqual(len(works.answer_videos()[1]["sheets"][0]["pictures"]), 1)
        # A film gone before it is smoothed fails the job.
        works.host.smooth_video = FakeHost.smooth_video.__get__(works.host)
        # Another is made before it: else it may be smoothed already when its film goes.
        works.host.delay = 0.3
        works.answer_video({"prompt": "y", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        status, answer = works.answer_video_smooth({"id": film})
        os.remove(works.library.video_path(film))
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "failed")

    def test_a_failed_enlarging_leaves_nothing_behind(self):
        class Breaks(FakeHost):
            def upscale_video(self, request, source, path, stopped):
                with open(path, "wb") as handle:
                    handle.write(b"half a film")
                raise RuntimeError("out of memory")

        works = self.works(Breaks())
        status, answer = works.answer_video({"prompt": "x", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        film = self.wait(works, answer["job"]["id"]).pictures[0]
        status, answer = works.answer_video_upscale({"id": film})
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "failed")
        self.assertIn("out of memory", job.error)
        self.assertFalse([name for name in os.listdir(works.library.images) if name.endswith(".making.mp4")])
        self.assertEqual(len(works.answer_videos()[1]["sheets"][0]["pictures"]), 1)

    def test_a_film_gone_before_it_is_enlarged_fails_the_job(self):
        works = self.works(FakeHost())
        status, answer = works.answer_video({"prompt": "x", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        film = self.wait(works, answer["job"]["id"]).pictures[0]
        host = works.host
        host.delay = 0.3
        works.answer_video({"prompt": "y", "model": "fake-video.safetensors", "count": 1, "seconds": 1})
        status, answer = works.answer_video_upscale({"id": film})
        os.remove(works.library.video_path(film))
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "failed")
        self.assertIn("not in the library", job.error)

    def test_a_half_that_vanished_is_named_by_its_file(self):
        """[VIDEO-036] Asked for anew or made in full, a pair with one file left says which other one is missing."""
        host = FilmHost()
        pair, high, low = "sub/wan2.2_t2v_14B (high + low noise)", "sub\\wan2.2_t2v_high_noise_14B.safetensors", "sub\\wan2.2_t2v_low_noise_14B.safetensors"
        here = {pair: "wan22_t2v"}
        host.video_models, host.video_later = lambda: here, lambda: later
        later = {}
        works = self.works(host)
        status, answer = works.answer_video({"prompt": "x", "model": pair, "seed": 4})
        self.assertEqual(status, 200, answer)
        film = self.wait(works, answer["job"]["id"]).pictures[0]
        for left, missing, half in ((high, low, "high"), (low, high, "low")):
            here, later = {"h3.safetensors": "minimax_h3"}, {left: "Wan 2.2 14B, %s noise" % half, "humo.safetensors": "HuMo"}
            said = "The model %s is one of the two files of Wan 2.2 14B. The other one is missing: %s." % (left, missing)
            self.assertEqual(works.answer_video({"prompt": "x", "model": pair}), (400, {"error": said}))
            self.assertEqual(works.answer_video_finish({"id": film}), (400, {"error": said}))
        # Another pair's half does not explain this one; nor does a film model that is simply gone.
        later = {"wan2.2_i2v_high_noise_14B.safetensors": "Wan 2.2 14B, high noise"}
        self.assertEqual(works.answer_video_finish({"id": film}), (400, {"error": "The video model %s is not here any more." % pair}))
        self.assertEqual(works.answer_video({"prompt": "x", "model": pair}), (400, {"error": "There is no video model named %s here." % pair}))

    def test_a_film_with_a_step_cache_keeps_it_and_is_finished_without(self):
        host = FilmHost()
        plain = host.make_video
        host.video_models = lambda: {"t2v.safetensors": "wan_t2v"}
        host.make_video = lambda request, *rest: dict(plain(request, *rest), **({"skipped": 7} if request.get("sampling") else {}))
        works = self.works(host)
        status, answer = works.answer_video({"prompt": "x", "model": "t2v.safetensors", "seed": 4, "sampling": {"easycache": True}})
        self.assertEqual(status, 200)
        film = works.library.get(self.wait(works, answer["job"]["id"]).pictures[0])
        self.assertEqual((film["params"]["skipped"], film["params"]["sampling"]["easycache"]["reuse_threshold"]), (7, 0.1))
        status, answer = works.answer_video_finish({"id": film["id"]})
        self.assertEqual(status, 200)
        full = works.library.get(self.wait(works, answer["job"]["id"]).pictures[0])["params"]
        self.assertEqual((full["seed"], full["steps"]), (4, 30))
        self.assertNotIn("sampling", full)
        self.assertNotIn("skipped", full)

    def film_of(self, works, answered):
        status, answer = answered
        self.assertEqual(status, 200, answer)
        job = self.wait(works, answer["job"]["id"])
        self.assertEqual(job.state, "done", job.error)
        return works.library.get(job.pictures[0])

    def test_a_film_with_loras(self):
        """[VIDEO-091] They reach the host, are kept with the film and in its PNG, and are on it when it is made in full."""
        host = FakeHost()
        host.loras = lambda: ["ink_high_noise", "ink_low_noise", "fog"]
        works = self.works(host)
        asked, plain = [], host.make_video
        host.make_video = lambda request, *rest, **more: asked.append(dict(request)) or plain(request, *rest, **more)
        prompt = "a boat <lora:fog:0.5>, at sea <lora:ink_high_noise:0>"
        film = self.film_of(works, works.answer_video({"prompt": prompt, "model": "fake-video.safetensors", "seed": 4, "fast": True, "seconds": 1}))
        self.assertEqual(asked[0]["loras"], [("fog", 0.5), ("ink_high_noise", 0.0)])
        self.assertNotIn("<lora", asked[0]["prompt"])
        params = film["params"]
        self.assertEqual((params["prompt"], params["loras_on"]), (prompt, [{"name": "fog", "weight": 0.5, "files": ["fog"]}, {"name": "ink_high_noise", "weight": 0.0, "files": ["ink_high_noise"]}]))
        self.assertNotIn("loras", params)
        with Image.open(works.library.path(film["id"])) as cover:
            self.assertIn("<lora:fog:0.5>", cover.info["parameters"])
        full = self.film_of(works, works.answer_video_finish({"id": film["id"]}))
        self.assertEqual((full["params"]["prompt"], full["params"]["loras_on"], asked[1]["loras"], asked[1]["fast"]), (prompt, params["loras_on"], asked[0]["loras"], False))
        # The frame taken out for Fix: no LoRA of a video model goes on a model of pictures.
        framed = works.answer_video_frame({"id": film["id"], "at": 0})[1]["picture"]
        self.assertNotIn("<lora", framed["params"]["prompt"])
        # On a pair, one file brings the other.
        picture = works.library.add(Image.new("RGB", (64, 64)), {"prompt": "p"}, "pictures")["id"]
        pair = self.film_of(works, works.answer_video({"prompt": "x <lora:ink_low_noise:1>", "model": "fake-wan2.2_i2v_14B (high + low noise)", "first": picture, "seconds": 1}))
        self.assertEqual(pair["params"]["loras_on"], [{"name": "ink_low_noise", "weight": 1.0, "files": ["ink_high_noise", "ink_low_noise"]}])
        # Without a LoRA nothing is written of them.
        self.assertNotIn("loras_on", self.film_of(works, works.answer_video({"prompt": "x", "model": "fake-video.safetensors", "seconds": 1}))["params"])

    def test_a_lora_that_is_gone_stops_it_before_the_queue(self):
        """[VIDEO-092] For a new film and for one made in full; words that are only a tag are none."""
        host = FakeHost()
        host.loras = lambda: ["fog"]
        works = self.works(host)
        ask = lambda prompt: works.answer_video({"prompt": prompt, "model": "fake-video.safetensors", "fast": True, "seconds": 1})  # noqa: E731
        self.assertEqual(ask("x <lora:rain:1>"), (400, {"error": "The LoRA rain is not here: put it in the loras folder, or take it out of the prompt."}))
        self.assertEqual(ask("<lora:fog:1>"), (400, {"error": "Write what the video should show."}))
        film = self.film_of(works, ask("x <lora:fog:1>"))
        host.loras = lambda: []
        status, answer = works.answer_video_finish({"id": film["id"]})
        self.assertEqual((status, "The LoRA fog is not here" in answer["error"]), (400, True))

    def test_an_older_film_whose_lora_did_nothing_is_finished_without_it(self):
        """[VIDEO-093]"""
        works = self.works(FakeHost())
        film = self.film_of(works, works.answer_video({"prompt": "x", "model": "fake-video.safetensors", "fast": True, "seconds": 1}))
        with works.library._lock:
            works.library._records[film["id"]]["params"]["prompt"] = "a boat <lora:rain:1>"
        full = self.film_of(works, works.answer_video_finish({"id": film["id"]}))
        self.assertEqual(full["params"]["prompt"], "a boat")

    def test_fast_without_the_lora_is_the_usual_steps(self):
        host = FilmHost()
        works = self.works(host)
        status, answer = works.answer_video({"prompt": "x", "model": "h3.safetensors", "fast": True})
        self.assertEqual(status, 200)
        job = self.wait(works, answer["job"]["id"])
        record = works.library.get(job.pictures[0])
        self.assertFalse(record["params"]["fast"])
        self.assertEqual(record["params"]["steps"], 20)
        self.assertNotIn("lora", record["params"])


class ComfySmoothTest(unittest.TestCase):
    """ComfyHost.smooth_video() with ComfyUI's parts stubbed: its blueprint, the model kept."""

    def setUp(self):
        import threading
        import types

        import torch

        seen = self.seen = {"loaded": [], "run": [], "made": []}

        class Loader(object):
            @staticmethod
            def execute(name):
                seen["loaded"].append(name)
                return types.SimpleNamespace(result=("model:" + name,))

        class Interpolate(object):
            @staticmethod
            def execute(model, images, times):
                seen["run"].append((model, int(images.shape[0]), times))
                return types.SimpleNamespace(result=(torch.full(((int(images.shape[0]) - 1) * times + 1, 8, 8, 3), 0.5),))

        class Made(object):
            def __init__(self, images, rate, audio):
                seen["made"].append((int(images.shape[0]), rate, audio))

            def save_to(self, path):
                seen["path"] = path

        interp = types.ModuleType("comfy_extras.nodes_frame_interpolation")
        interp.FrameInterpolationModelLoader, interp.FrameInterpolate = Loader, Interpolate
        films = types.ModuleType("comfy_extras.nodes_video")
        films.CreateVideo = types.SimpleNamespace(execute=lambda images, rate, audio=None: types.SimpleNamespace(result=(Made(images, rate, audio),)))
        extras = types.ModuleType("comfy_extras")
        extras.nodes_frame_interpolation, extras.nodes_video = interp, films
        latest = types.ModuleType("comfy_api.latest")
        latest.InputImpl = types.SimpleNamespace(VideoFromFile=lambda path: types.SimpleNamespace(
            get_dimensions=lambda: (8, 8), get_frame_count=lambda: 6, get_components=lambda: types.SimpleNamespace(images=torch.zeros(6, 8, 8, 3), audio="sound", frame_rate=24)))
        api = types.ModuleType("comfy_api")
        api.latest = latest
        stubs = {"comfy_extras": extras, "comfy_extras.nodes_frame_interpolation": interp, "comfy_extras.nodes_video": films,
                 "comfy_api": api, "comfy_api.latest": latest}
        saved = dict((name, sys.modules.get(name)) for name in stubs)
        sys.modules.update(stubs)

        def back():
            for name, module in saved.items():
                if module is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = module
        self.addCleanup(back)
        from nyxdiffusion import comfy

        host = object.__new__(comfy.ComfyHost)
        host._lock, host._video, host._loaded, host._sound, host._mesh = threading.Lock(), None, "drawing", "s", "m"
        host._on_queue = lambda work, stopped: work()
        self.host = host

    def test_as_its_blueprint_does_it(self):
        done = self.host.smooth_video({"model": "film.safetensors", "times": 3}, "in.mp4", "out.mp4", lambda: False)
        self.assertEqual(self.seen["loaded"], ["film.safetensors"])
        self.assertEqual(self.seen["run"], [("model:film.safetensors", 6, 3)])
        # As long as it was: three times the rate, its sound kept.
        self.assertEqual(self.seen["made"], [(16, 72.0, "sound")])
        self.assertEqual((done["frames"], done["fps"], done["sound"], done["cover"].size), (16, 72.0, True, (8, 8)))
        self.assertEqual(done["cover"].getpixel((0, 0)), (128, 128, 128))
        self.assertEqual(self.seen["path"], "out.mp4")
        self.assertEqual((self.host._loaded, self.host._sound, self.host._mesh), (None, None, None))
        # Slowed: its own rate, no sound; the model kept loaded while the same is asked for.
        done = self.host.smooth_video({"model": "film.safetensors", "times": 2, "slow": True}, "in.mp4", "out.mp4", lambda: False)
        self.assertEqual(self.seen["made"][1], (11, 24.0, None))
        self.assertEqual((done["fps"], done["sound"]), (24.0, False))
        self.assertEqual(self.seen["loaded"], ["film.safetensors"])
        self.host.smooth_video({"model": "rife.safetensors", "times": 2}, "in.mp4", "out.mp4", lambda: False)
        self.assertEqual(self.seen["loaded"], ["film.safetensors", "rife.safetensors"])

    def test_its_models_are_the_folder_s_files(self):
        from nyxdiffusion import comfy

        real = comfy._files
        comfy._files = lambda kind: ["rife.safetensors", "Film.safetensors"] if kind == "frame_interpolation" else ["no"]
        self.addCleanup(setattr, comfy, "_files", real)
        self.assertEqual(self.host.video_smoothers(), ["Film.safetensors", "rife.safetensors"])

    def test_a_host_without_comfyui_s_core_has_none(self):
        from nyxdiffusion.host import Host

        host = object.__new__(Host)
        self.assertEqual(host.video_smoothers(), [])
        with self.assertRaises(RuntimeError):
            host.smooth_video({}, "in.mp4", "out.mp4", lambda: False)


class ComfyTalkTest(unittest.TestCase):
    """ComfyHost._talking_video() with ComfyUI's parts stubbed: one voice or two speakers."""

    def setUp(self):
        import threading
        import types

        import torch

        seen = self.seen = {"modes": [], "encoded": [], "made": [], "patches": [], "cfg": [], "shift": [], "loras": []}

        def ns(**parts):
            return types.SimpleNamespace(**parts)

        def module(name, **parts):
            made = types.ModuleType(name)
            made.__dict__.update(parts)
            return made

        class Guider(object):
            def __init__(self, model):
                pass

            def set_conds(self, *_):
                pass

            def set_cfg(self, cfg):
                seen["cfg"].append(cfg)

            def sample(self, noise, samples, sampler, sigmas, callback=None, disable_pbar=True, seed=0):
                return samples

        def talk(mode, model, patch, positive, negative, vae, width, height, length, encoded, context, start_image=None, previous_frames=None, audio_scale=1.0):
            seen["modes"].append((mode, encoded))
            return ns(result=(ns(get_model_object=lambda name: name), "p", "n", {"samples": torch.zeros(1, 1, 21, 2, 2)}, 0 if previous_frames is None else context))

        sounds = {"one.flac": {"waveform": torch.ones(1, 1, 48000), "sample_rate": 16000},
                  "two.flac": {"waveform": torch.full((1, 2, 8000), 0.5), "sample_rate": 8000}}
        stubs = {
            "comfy": module("comfy"),
            "comfy.model_management": module("comfy.model_management", throw_exception_if_processing_interrupted=lambda: None,
                                             intermediate_device=lambda: "cpu"),
            "comfy.samplers": module("comfy.samplers", sampler_object=lambda name: name, CFGGuider=Guider,
                                     calculate_sigmas=lambda sampling, scheduler, steps: torch.ones(steps + 1)),
            "comfy.utils": module("comfy.utils"),
            "nodes": module("nodes", CLIPTextEncode=lambda: ns(encode=lambda clip, text: (text,)),
                            LoraLoaderModelOnly=lambda: ns(load_lora_model_only=lambda model, name, strength: seen["loras"].append(name) or (model,)),
                            VAEDecode=lambda: ns(decode=lambda vae, latent: (torch.full((81, 8, 8, 3), 0.5),))),
            "comfy_api": module("comfy_api"),
            "comfy_api.latest": module("comfy_api.latest", InputImpl=ns(VideoFromFile=None)),
            "comfy_extras": module("comfy_extras"),
            "comfy_extras.nodes_audio_encoder": module("comfy_extras.nodes_audio_encoder",
                                                       AudioEncoderLoader=ns(execute=lambda name: ns(result=("hearing:" + name,))),
                                                       AudioEncoderEncode=ns(execute=lambda hearing, sound: seen["encoded"].append(sound) or ns(result=("enc%d" % len(seen["encoded"]),)))),
            "comfy_extras.nodes_model_advanced": module("comfy_extras.nodes_model_advanced",
                                                        ModelSamplingSD3=lambda: ns(patch=lambda model, shift: seen["shift"].append(shift) or (ns(get_model_object=lambda name: name),))),
            "comfy_extras.nodes_custom_sampler": module("comfy_extras.nodes_custom_sampler",
                                                        Noise_RandomNoise=lambda seed: ns(generate_noise=lambda latent: latent["samples"])),
            "comfy_extras.nodes_model_patch": module("comfy_extras.nodes_model_patch",
                                                     ModelPatchLoader=lambda: ns(load_model_patch=lambda name: seen["patches"].append(name) or ("patch:" + name,))),
            "comfy_extras.nodes_video": module("comfy_extras.nodes_video", CreateVideo=ns(
                execute=lambda frames, fps, audio=None: seen["made"].append((int(frames.shape[0]), fps, audio)) or ns(result=(ns(save_to=lambda path: None),)))),
            "comfy_extras.nodes_wan": module("comfy_extras.nodes_wan", WanInfiniteTalkToVideo=ns(execute=talk)),
            "comfy_extras.nodes_audio": module("comfy_extras.nodes_audio"),
        }
        from nyxdiffusion import audio

        real_sound = self.real_sound = audio.sound_in
        audio.sound_in = lambda path, seconds: (sounds[path]["waveform"][0].numpy(), sounds[path]["sample_rate"])
        self.addCleanup(setattr, audio, "sound_in", real_sound)
        for name in ("model_management", "samplers", "utils"):
            setattr(stubs["comfy"], name, stubs["comfy." + name])
        saved = dict((name, sys.modules.get(name)) for name in stubs)
        sys.modules.update(stubs)

        def back():
            for name, was in saved.items():
                if was is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = was
        self.addCleanup(back)
        from nyxdiffusion import comfy

        real = comfy._files
        comfy._files = lambda kind: {"model_patches": ["wan2.1_infiniteTalk_multi_fp16.safetensors", "wan2.1_infiniteTalk_single_fp16.safetensors"],
                                     "audio_encoders": ["wav2vec2_large_english_fp16.safetensors"],
                                     "loras": ["lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors",
                                               "wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors"]}.get(kind, [])
        self.addCleanup(setattr, comfy, "_files", real)
        host = object.__new__(comfy.ComfyHost)
        host._lock = threading.Lock()
        host._video_models = lambda name, family: ("model", "clip", "vae", None)
        self.host = host

    def asked(self, **more):
        request = {"family": "wan_i2v", "model": "i2v.safetensors", "prompt": "they talk", "width": 64, "height": 32, "frames": 73,
                   "fps": 25, "steps": 6, "seed": 1, "fast": False}
        request.update(more)
        return request

    def test_the_single_model_for_one_voice_the_multi_for_two(self):
        from PIL import Image

        self.assertEqual(self.host.video_talk("wan_i2v"), "wan2.1_infiniteTalk_single_fp16.safetensors")
        self.assertEqual(self.host.video_talk_two("wan_i2v"), "wan2.1_infiniteTalk_multi_fp16.safetensors")
        self.assertEqual(self.host.video_talk_two("minimax_h3"), "")
        face = Image.new("RGB", (64, 32))
        done = self.host._talking_video(self.asked(), face, "one.flac", "out.mp4")
        self.assertEqual(self.seen["patches"], ["wan2.1_infiniteTalk_single_fp16.safetensors"])
        self.assertEqual([mode for mode, _ in self.seen["modes"]], [{"mode": "single_speaker"}])
        self.assertEqual((done["frames"], done["sound"]), (73, True))
        # The sound cut to the film: 73 frames at 25 a second of the 16 kHz voice.
        self.assertEqual(self.seen["made"][0][2]["waveform"].shape, (1, 1, 46720))

    def test_the_voice_of_a_film_is_its_sound_alone(self):
        """[VIDEO-081] Every frame of a film chosen as the voice was read into memory: 22 GB for 30 s
        of 1920 x 1080. And no more of a long one is heard than the longest film to be made."""
        import av
        import numpy as np

        from nyxdiffusion import audio, video

        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        path = os.path.join(folder, "talk.mp4")
        with av.open(path, "w") as out:
            pictures = out.add_stream("libx264", rate=5)
            pictures.width, pictures.height, pictures.pix_fmt = 64, 64, "yuv420p"
            heard = out.add_stream("aac", rate=48000)
            heard.layout = "stereo"
            for index in range(100):
                frame = av.VideoFrame.from_ndarray(np.full((64, 64, 3), index, np.uint8), format="rgb24")
                out.mux(pictures.encode(frame))
            tone = (np.sin(np.arange(20 * 48000) * 440 * 2 * np.pi / 48000) * 0.25).astype(np.float32)
            frame = av.AudioFrame.from_ndarray(np.stack([tone, tone * 0]), format="fltp", layout="stereo")
            frame.sample_rate = 48000
            out.mux(heard.encode(frame))
            for stream in (pictures, heard):
                out.mux(stream.encode())
        audio.sound_in = self.real_sound
        read = []

        def whole(path):
            read.append(path)
            raise AssertionError("the whole film was read for its sound")
        sys.modules["comfy_api.latest"].InputImpl.VideoFromFile = whole
        sound = self.host._heard(path)
        self.assertEqual(read, [])
        self.assertEqual((sound["sample_rate"], tuple(sound["waveform"].shape)), (48000, (1, 2, int(video.SECONDS[1] + 1) * 48000)))
        self.assertAlmostEqual(float(sound["waveform"][0, 0, 48000:96000].abs().max()), 0.25, delta=0.02)
        self.assertLess(float(sound["waveform"][0, 1].abs().max()), 0.02)

        # Its first sounds are where they were, and a short sound is heard whole.
        short = os.path.join(folder, "short.flac")
        audio.write_sound(tone[:24000], 48000, short)
        wave, rate = audio.sound_in(short, 16)
        self.assertEqual((rate, wave.shape), (48000, (1, 24000)))
        self.assertLess(float(np.abs(wave[0] - tone[:24000]).max()), 1e-3)

    def test_a_voice_without_sound_is_said(self):
        """[VIDEO-082]"""
        from PIL import Image

        from nyxdiffusion import audio, video

        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        path = os.path.join(folder, "mute.mp4")
        video.write_film([Image.new("RGB", (64, 64))] * 5, 5, path)
        audio.sound_in = self.real_sound
        with self.assertRaises(RuntimeError) as raised:
            self.host._heard(path)
        self.assertIn("has no sound", str(raised.exception))

    def test_two_speakers_each_on_a_half(self):
        from PIL import Image

        face = Image.new("RGB", (64, 32))
        self.host._talking_video(self.asked(first_side="right", frames=200), face, ["one.flac", "two.flac"], "out.mp4")
        self.assertEqual(self.seen["patches"], ["wan2.1_infiniteTalk_multi_fp16.safetensors"])
        mode, first = self.seen["modes"][0]
        self.assertEqual((mode["mode"], mode["audio_encoder_output_2"], first), ("two_speakers", "enc2", "enc1"))
        # The first speaker on the right half, the second on the left.
        self.assertEqual(tuple(mode["mask_1"].shape), (1, 32, 64))
        self.assertEqual((float(mode["mask_1"][0, 0, 0]), float(mode["mask_1"][0, 0, 63])), (0.0, 1.0))
        self.assertEqual((float(mode["mask_2"][0, 0, 0]), float(mode["mask_2"][0, 0, 63])), (1.0, 0.0))
        self.assertEqual(float((mode["mask_1"] + mode["mask_2"]).min()), 1.0)
        # The film's sound: the first voice, then the second at the first one's rate (two channels, as the most).
        sound = self.seen["made"][0][2]
        self.assertEqual((sound["sample_rate"], tuple(sound["waveform"].shape)), (16000, (1, 2, 64000)))
        self.assertAlmostEqual(float(sound["waveform"][0, 0, 100]), 1.0)
        self.assertAlmostEqual(float(sound["waveform"][0, 1, 63000]), 0.5)
        self.host._talking_video(self.asked(), face, ["one.flac", "two.flac"], "out.mp4")
        mode = self.seen["modes"][-1][0]
        self.assertEqual((float(mode["mask_1"][0, 0, 0]), float(mode["mask_2"][0, 0, 0])), (1.0, 0.0))

    def test_wan_s2v_piece_after_piece(self):
        """[VIDEO-213] With the guidance and the shift of its authors; with the fast LoRA as the template has it."""
        import types

        import torch
        from PIL import Image

        def ns(**parts):
            return types.SimpleNamespace(**parts)

        calls, decoded = [], []

        def empty(length):
            return {"samples": torch.zeros(1, 16, (length - 1) // 4 + 1, 4, 8)}

        def first(positive, negative, vae, width, height, length, batch, ref_image=None, audio_encoder_output=None):
            calls.append(("first", length, (width, height), tuple(ref_image.shape), audio_encoder_output))
            return ns(result=("p", "n", empty(length)))

        def extend(positive, negative, vae, length, video_latent, ref_image=None, audio_encoder_output=None):
            calls.append(("extend", length, int(video_latent["samples"].shape[2]), tuple(ref_image.shape), audio_encoder_output))
            return ns(result=("p", "n", empty(length)))

        def decode(vae, latent):
            # Wan's VAE: the first latent frame makes one frame, each other four; frame k is k / 1000.
            count = 4 * int(latent["samples"].shape[2]) - 3
            decoded.append(int(latent["samples"].shape[2]))
            return (torch.arange(count, dtype=torch.float32)[:, None, None, None].expand(-1, 8, 8, 3) / 1000.0,)

        # make_video sends a Wan S2V request to _sound_video.
        routed = []
        self.host._on_queue = lambda work, stopped: work()
        real_sound = self.host._sound_video
        self.host._sound_video = lambda request, picture, heard, path: routed.append((request["family"], heard)) or "made"
        self.assertEqual(self.host.make_video(self.asked(family="wan_s2v"), None, None, "out.mp4", lambda: False, voice="one.flac"), "made")
        self.assertEqual(routed, [("wan_s2v", "one.flac")])
        self.host._sound_video = real_sound
        sys.modules["comfy_extras.nodes_wan"].WanSoundImageToVideo = ns(execute=first)
        sys.modules["comfy_extras.nodes_wan"].WanSoundImageToVideoExtend = ns(execute=extend)
        sys.modules["nodes"].VAEDecode = lambda: ns(decode=decode)
        self.assertEqual(self.host.video_talk("wan_s2v"), "wav2vec2_large_english_fp16.safetensors")
        # Each its own: the base Chinese one for InfiniteTalk, the large one for Wan S2V.
        from nyxdiffusion import comfy as engine

        files = engine._files
        engine._files = lambda kind: (["wav2vec2_large_english_fp16.safetensors", "zh_chinese_wav2vec2_base.safetensors"]
                                      if kind == "audio_encoders" else files(kind))
        self.assertEqual(engine.part_named(engine._files("audio_encoders"), video.FAMILIES["wan_i2v"]["audio_encoder"]),
                         "zh_chinese_wav2vec2_base.safetensors")
        self.assertEqual(self.host.video_talk("wan_s2v"), "wav2vec2_large_english_fp16.safetensors")
        engine._files = files
        face = Image.new("RGB", (64, 32))
        asked = self.asked(family="wan_s2v", model="s2v.safetensors", frames=81, fps=16, steps=20)
        done = self.host._sound_video(asked, face, "one.flac", "out.mp4")
        # 81 frames: two pieces of 77 (20 latent frames each), the second going on from the first.
        self.assertEqual(calls, [("first", 77, (64, 32), (1, 32, 64, 3), "enc1"), ("extend", 77, 20, (1, 32, 64, 3), "enc1")])
        # Decoded with the first latent frame put before (41), the first 3 frames dropped, cut to 81.
        self.assertEqual(decoded, [41])
        self.assertEqual((done["frames"], done["sound"], done["lora"]), (81, True, ""))
        self.assertAlmostEqual(float(done["cover"].getpixel((0, 0))[0]), round(0.003 * 255))
        frames, fps, sound = self.seen["made"][-1]
        self.assertEqual((frames, fps), (81, 16.0))
        # The voice (3 s) shorter than the film: kept whole; a shorter film cuts it (17 frames at 16 a second).
        self.assertEqual(tuple(sound["waveform"].shape), (1, 1, 48000))
        self.host._sound_video(dict(asked, frames=17), face, "one.flac", "out.mp4")
        self.assertEqual((self.seen["made"][-1][0], tuple(self.seen["made"][-1][2]["waveform"].shape)), (17, (1, 1, 17000)))
        self.seen["cfg"][:] = self.seen["cfg"][:2]
        self.assertEqual((self.seen["shift"], self.seen["cfg"]), ([3.0, 3.0], [4.5, 4.5]))
        # One piece is enough for 78 frames; fast: lightx2v's Wan 2.2 t2v LoRA at CFG 1.
        calls[:] = []
        self.host._sound_video(dict(asked, frames=78, fast=True, steps=4), face, "one.flac", "out.mp4")
        self.assertEqual([call[0] for call in calls], ["first"])
        self.assertEqual(self.seen["loras"], ["wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors"])
        self.assertEqual((self.seen["cfg"][-1], self.seen["shift"][-1]), (1.0, 8.0))
        # A voice at a rate AAC takes keeps it.
        self.host._sound_video(dict(asked, frames=78), face, "two.flac", "out.mp4")
        self.assertEqual(self.seen["made"][-1][2]["sample_rate"], 8000)
        with self.assertRaises(RuntimeError):
            self.host._sound_video(asked, face, None, "out.mp4")
        from nyxdiffusion import comfy

        self.assertEqual([comfy.s2v_pieces(frames, 77) for frames in (1, 78, 79, 158, 159, 241)], [1, 1, 2, 2, 3, 4])
        comfy._files = lambda kind: {}.get(kind, [])
        self.assertEqual(self.host.video_talk("wan_s2v"), "")
        with self.assertRaises(RuntimeError) as raised:
            self.host._sound_video(asked, face, "one.flac", "out.mp4")
        self.assertIn("wav2vec2_large_english", str(raised.exception))

    def test_without_the_multi_model_two_voices_are_refused(self):
        from PIL import Image

        from nyxdiffusion import comfy

        comfy._files = lambda kind: {"model_patches": ["wan2.1_infiniteTalk_single_fp16.safetensors"], "audio_encoders": ["wav2vec2.safetensors"]}.get(kind, [])
        with self.assertRaises(RuntimeError) as raised:
            self.host._talking_video(self.asked(), Image.new("RGB", (64, 32)), ["one.flac", "two.flac"], "out.mp4")
        self.assertIn("InfiniteTalk multi", str(raised.exception))

    def test_sounds_joined(self):
        import torch

        from nyxdiffusion.comfy import joined_sounds

        one = {"waveform": torch.ones(1, 2, 8000), "sample_rate": 8000}
        self.assertIs(joined_sounds([one]), one)
        made = joined_sounds([one, {"waveform": torch.zeros(1, 1, 16000), "sample_rate": 16000}])
        self.assertEqual((made["sample_rate"], tuple(made["waveform"].shape)), (8000, (1, 2, 16000)))
        self.assertEqual(float(made["waveform"][0, 1, 7999]), 1.0)
        self.assertEqual(float(made["waveform"][0, 0, 8000]), 0.0)
        # A rate AAC is not written at (a voice slowed by hand: 17199 Hz) is brought to 48 kHz, also alone.
        odd = joined_sounds([{"waveform": torch.ones(1, 1, 17199), "sample_rate": 17199}])
        self.assertEqual((odd["sample_rate"], tuple(odd["waveform"].shape)), (48000, (1, 1, 48000)))
        made = joined_sounds([{"waveform": torch.ones(1, 1, 17199), "sample_rate": 17199}, {"waveform": torch.ones(1, 1, 22050), "sample_rate": 22050}])
        self.assertEqual((made["sample_rate"], tuple(made["waveform"].shape)), (48000, (1, 1, 96000)))
        from nyxdiffusion.comfy import AAC_RATES

        self.assertEqual(len(AAC_RATES), 12)
        self.assertIn(44100, AAC_RATES)



class ComfyPairTest(unittest.TestCase):
    """ComfyHost._made_video() with a model of two files (Wan 2.2 14B), ComfyUI's parts stubbed."""

    def setUp(self):
        import types

        import torch

        ComfyTalkTest.setUp(self)
        from nyxdiffusion import comfy

        self.comfy = comfy
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, True)
        self.free, self.loaded, self.calls, self.nodes = 1 << 40, [], [], []
        self.stop_at = None

        def ns(**parts):
            return types.SimpleNamespace(**parts)

        class Model(object):
            def __init__(self, name):
                self.name = name

            def get_model_object(self, _name):
                return self.name

        test = self

        class Guider(object):
            def __init__(self, model):
                self.model = model

            def set_conds(self, *_):
                pass

            def set_cfg(self, cfg):
                self.cfg = cfg

            def sample(self, noise, samples, sampler, sigmas, denoise_mask=None, callback=None, disable_pbar=True, seed=0):
                for at in range(len(sigmas) - 1):
                    if test.stop_at is not None and len(test.calls) == test.stop_at:
                        raise RuntimeError("stopped")
                    callback(at)
                    test.parts.append(round(test.host._part, 3))
                test.calls.append((self.model.name, self.cfg, sampler, [float(one) for one in sigmas], float(noise.abs().max()), float(samples.max())))
                return samples + 1

        self.parts = []

        def shifted(model, shift):
            self.seen["shift"].append(shift)
            return (model,)

        def taken(which):
            def execute(positive, negative, vae, width, height, length, batch, start_image=None, end_image=None):
                self.nodes.append((which, start_image is not None, end_image is not None))
                return ns(result=("p", "n", {"samples": torch.zeros(1, 16, (length - 1) // 4 + 1, 4, 4)}))
            return ns(execute=execute)

        sys.modules["comfy.samplers"].CFGGuider = Guider
        sys.modules["comfy.samplers"].calculate_sigmas = lambda _sampling, _scheduler, steps: torch.linspace(1, 0, steps + 1)
        sys.modules["comfy.model_management"].get_free_memory = lambda _device: self.free
        sys.modules["comfy.model_management"].cleanup_models_gc = lambda: None
        sys.modules["comfy_extras.nodes_custom_sampler"].Noise_RandomNoise = lambda seed: ns(generate_noise=lambda latent: torch.ones_like(latent["samples"]) * 5)
        sys.modules["comfy_extras.nodes_model_advanced"].ModelSamplingSD3 = lambda: ns(patch=shifted)
        sys.modules["comfy_extras.nodes_wan"].WanImageToVideo = taken("start")
        sys.modules["comfy_extras.nodes_wan"].WanFirstLastFrameToVideo = taken("ends")
        nodes = sys.modules["nodes"]
        nodes.UNETLoader = lambda: ns(load_unet=lambda name, _kind: self.loaded.append(name) or (Model(name),))
        nodes.LoraLoaderModelOnly = lambda: ns(load_lora_model_only=lambda model, name, strength: (Model(model.name + "+" + name),))
        nodes.VAELoader = lambda: ns(load_vae=lambda name: (name,))
        nodes.CLIPLoader = lambda: ns(load_clip=lambda name, kind, device: (name,))
        sample = types.ModuleType("comfy.sample")
        sample.fix_empty_latent_channels = lambda _model, samples, *_: samples
        hunyuan = types.ModuleType("comfy_extras.nodes_hunyuan")
        hunyuan.EmptyHunyuanLatentVideo = ns(execute=lambda width, height, length, batch: ns(result=({"samples": torch.zeros(1, 16, (length - 1) // 4 + 1, 4, 4)},)))
        paths = types.ModuleType("folder_paths")
        paths.get_full_path = lambda kind, name: os.path.join(self.root, kind, name) if os.path.isfile(os.path.join(self.root, kind, name)) else None
        for name, one in (("comfy.sample", sample), ("comfy_extras.nodes_hunyuan", hunyuan), ("folder_paths", paths)):
            was = sys.modules.get(name)
            sys.modules[name] = one
            self.addCleanup(lambda name=name, was=was: sys.modules.pop(name, None) if was is None else sys.modules.__setitem__(name, was))
        sys.modules["comfy"].sample = sample
        comfy._files = lambda kind: sorted(os.listdir(os.path.join(self.root, kind))) if os.path.isdir(os.path.join(self.root, kind)) else []
        host = self.host = object.__new__(comfy.ComfyHost)
        import threading

        host._lock, host._video, host._part = threading.Lock(), None, 0.0
        host._gguf = ns(installed=lambda: False)
        host._let_go_of_seconds = lambda: None
        for kind, name in (("text_encoders", "umt5_xxl.safetensors"), ("vae", "wan_2.1_vae.safetensors")):
            self.put(kind, name, {})
        for half in ("high", "low"):
            self.put("diffusion_models", "wan2.2_t2v_%s_noise_14B.safetensors" % half, wan(5120, 16))
            self.put("diffusion_models", "wan2.2_i2v_%s_noise_14B.safetensors" % half, wan(5120, 36))

    T2V, I2V = "wan2.2_t2v_14B (high + low noise)", "wan2.2_i2v_14B (high + low noise)"

    def put(self, kind, name, header):
        os.makedirs(os.path.join(self.root, kind), exist_ok=True)
        about = json.dumps(header).encode("utf-8")
        with open(os.path.join(self.root, kind, name), "wb") as out:
            out.write(len(about).to_bytes(8, "little") + about)

    def made(self, model, first=None, last=None, **more):
        family = self.host.video_models()[model]
        request = dict(video.clean(dict({"prompt": "x", "model": model, "seconds": 1, "seed": 1}, **more), family))
        picture = lambda given: Image.new("RGB", (8, 8)) if given else None  # noqa: E731
        return self.host._made_video(request, picture(first), picture(last), os.path.join(self.root, "out.mp4"))

    def test_the_files_here_become_pairs_and_a_lone_half_is_named(self):
        """[VIDEO-035] The pair is one entry; a file without its mate, or of an unknown half, is none."""
        self.assertEqual(self.host.video_models(), {self.T2V: "wan22_t2v", self.I2V: "wan22_i2v"})
        self.assertEqual(self.host.video_later(), {})
        os.remove(os.path.join(self.root, "diffusion_models", "wan2.2_i2v_low_noise_14B.safetensors"))
        self.put("diffusion_models", "renamed.safetensors", wan(5120, 36))
        self.put("diffusion_models", "wan2.1_t2v_14B.safetensors", wan(5120, 16))
        self.assertEqual(self.host.video_models(), {self.T2V: "wan22_t2v", "wan2.1_t2v_14B.safetensors": "wan_t2v"})
        self.assertEqual(self.host.video_later(), {"wan2.2_i2v_high_noise_14B.safetensors": "Wan 2.2 14B, high noise", "renamed.safetensors": "Wan 2.2 14B"})

    def test_a_distilled_ltx_runs_the_steps_it_was_distilled_for(self):
        """[VIDEO-212] Its tensors are those of the full one and it ran as that, 30 steps with CFG 3: the authors have 8 set ones without guidance."""
        ltx = {"model.diffusion_model.patchify_proj.weight": {"shape": [2048, 128]}, "model.diffusion_model.adaln_single.linear.weight": {"shape": [12288, 2048]}}
        names = ("ltxv-2b-0.9.8-distilled-fp8.safetensors", "ltxv-2b-0.9.6-dev-04-25.safetensors")
        for name in names:
            self.put("checkpoints", name, ltx)
        self.put("text_encoders", "t5xxl_fp16.safetensors", {})
        self.assertEqual([self.host.video_models()[name] for name in names], ["ltxv_distilled", "ltxv"])
        self.assertEqual(video.family_of("distilled/ltxv-2b-dev.safetensors", ltx, checkpoint=True), "ltxv")
        self.assertEqual([video.clean({"prompt": "x", "steps": 30}, family)["steps"] for family in ("ltxv_distilled", "ltxv")], [8, 30])
        shown = video.options({"a": "ltxv_distilled"}, {})["families"]["ltxv_distilled"]
        self.assertEqual((shown["defaults"]["steps"], "last_steps" in shown["defaults"]), (8, False))
        import torch

        ns = types.SimpleNamespace
        lt = types.ModuleType("comfy_extras.nodes_lt")
        node = lambda made: ns(execute=lambda *_, **__: ns(result=made))  # noqa: E731
        lt.EmptyLTXVLatentVideo = node(({"samples": torch.zeros(1, 128, 4, 1, 2)},))
        lt.LTXVConditioning = node(("p", "n"))
        lt.LTXVScheduler = node((torch.linspace(1, 0, 31),))
        self.host._video_models = lambda name, _family: (ns(name=name), "clip", "vae", None)
        with mock.patch.dict(sys.modules, {"comfy_extras.nodes_lt": lt}):
            for name in names:
                self.stop_at = len(self.calls) + 1
                try:
                    self.made(name)
                except Exception:  # what comes after the sampling is not the matter here
                    pass
        self.assertEqual([(cfg, [round(one, 4) for one in sigmas][:9] if cfg == 1.0 else len(sigmas)) for _name, cfg, _sampler, sigmas, _noise, _begun in self.calls],
                         [(1.0, [1.0, 0.9937, 0.9875, 0.9812, 0.975, 0.9094, 0.725, 0.4219, 0.0]), (3.0, 31)])

    def test_each_part_beside_a_model_is_missed_by_name(self):
        """[VIDEO-045] The file and its folder, for one encoder, two, and what only some families need."""
        self.assertEqual(self.host.video_missing(self.T2V), "")
        self.assertEqual(self.host.video_missing("not here"), "")
        said = "The video model %s needs %s named %s, in the %s folder."
        more = dict(video.FAMILIES["wan22_t2v"], encoder2=("byt5",), audio_vae=("sound_vae",), latent_upscaler=("spatial",), clip_vision=("clip_vision_h",))
        with mock.patch.dict(video.FAMILIES, wan22_t2v=more):
            for kind, name, what, word in (("text_encoders", "byt5_small.safetensors", "a second text encoder", "byt5"),
                                           ("vae", "sound_vae.safetensors", "a VAE for its sound", "sound_vae"),
                                           ("latent_upscale_models", "x_spatial_x2.safetensors", "a latent upscaler", "spatial"),
                                           ("clip_vision", "clip_vision_h.safetensors", "a CLIP vision model", "clip_vision_h")):
                self.assertEqual(self.host.video_missing(self.T2V), said % (self.T2V, what, word, kind))
                self.put(kind, name, {})
            self.assertEqual(self.host.video_missing(self.T2V), "")
            os.remove(os.path.join(self.root, "clip_vision", "clip_vision_h.safetensors"))
            self.assertEqual(self.host.video_missing(self.T2V, picture=False), "")
            sys.modules["nodes"].DualCLIPLoader = lambda: types.SimpleNamespace(load_clip=lambda one, two, kind, device: ((one, two, kind),))
            self.assertEqual(self.host._video_models(self.T2V, "wan22_t2v")[1:], (("umt5_xxl.safetensors", "byt5_small.safetensors", "wan"), "wan_2.1_vae.safetensors", "sound_vae.safetensors"))
        os.remove(os.path.join(self.root, "text_encoders", "umt5_xxl.safetensors"))
        self.assertEqual(self.host.video_missing(self.T2V), said % (self.T2V, "a text encoder", "umt5_xxl or umt5", "text_encoders"))

    def test_a_card_out_of_memory_is_said_in_words(self):
        """[VIDEO-046] The page showed the error of torch. Any other error stays as it is."""
        self.host._on_queue = lambda work, stopped: work()
        for error, told in ((MemoryError("CUDA out of memory. Tried to allocate 2 GiB"), "^The graphics card ran out of memory. Try a smaller resolution or a shorter video.$"),
                            (ValueError("another"), "^another$")):
            self.host._made_video = mock.Mock(side_effect=error)
            with self.assertRaisesRegex(Exception, told):
                self.host.make_video({"family": "wan22_t2v"}, None, None, "x.mp4", lambda: False)

    def test_too_little_ram_for_the_model_is_said_in_words(self):
        """[VIDEO-058] The page showed "hostbuf_file_reader_read failed"; the model half read is let go of."""
        self.host._on_queue = lambda work, stopped: work()
        self.host._made_video = mock.Mock(side_effect=RuntimeError("hostbuf_file_reader_read failed"))
        self.host._video = ("the model",)
        with self.assertRaisesRegex(RuntimeError, "^Not enough RAM to load the model. Close other programs"):
            self.host.make_video({"family": "wan22_t2v"}, None, None, "x.mp4", lambda: False)
        self.assertIsNone(self.host._video)

    def test_two_legs_share_the_steps_and_one_progress(self):
        done = self.made(self.T2V, steps=6)
        high, low = self.calls
        self.assertEqual((high[0], low[0]), ("wan2.2_t2v_high_noise_14B.safetensors", "wan2.2_t2v_low_noise_14B.safetensors"))
        self.assertEqual((high[1], high[2], self.seen["shift"]), (3.5, "euler", [5.0, 5.0]))
        # The second goes on from the first's latent, at the noise it left, with none of its own.
        self.assertEqual((len(high[3]), len(low[3]), high[3][-1] == low[3][0], low[3][-1]), (4, 4, True, 0.0))
        self.assertEqual((high[4], low[4], high[5], low[5]), (5.0, 0.0, 0.0, 1.0))
        self.assertEqual(self.parts, [0.167, 0.333, 0.5, 0.667, 0.833, 1.0])
        self.assertEqual((done["files"], done["lora"], self.host._part), ([high[0], low[0]], "", 0.0))
        self.assertNotIn("skipped", done)
        # One step is the first file's whole; the second is not even read again.
        del self.calls[:], self.loaded[:]
        self.made(self.T2V, steps=1)
        self.assertEqual(([one[0] for one in self.calls], self.calls[0][3], self.loaded), (["wan2.2_t2v_high_noise_14B.safetensors"], [1.0, 0.0], []))

    def test_the_fast_loras_are_a_pair_too(self):
        lora = "wan2.2_%s_lightx2v_4steps_lora_%s%s_noise.safetensors"
        self.put("loras", lora % ("t2v", "v1.1_", "high"), {})
        self.assertEqual(self.host.video_fast("wan22_t2v"), "")  # one of two is none
        self.put("loras", lora % ("t2v", "v1.1_", "low"), {})
        self.put("loras", lora % ("t2v", "", "high"), {})
        self.put("loras", lora % ("t2v", "", "low"), {})
        both = [lora % ("t2v", "v1.1_", half) for half in ("high", "low")]
        self.assertEqual(self.host.video_fast("wan22_t2v"), " + ".join(both))
        self.assertEqual(self.host.video_fast("wan22_i2v"), "")
        done = self.made(self.T2V, fast=True)
        self.assertEqual([one[0] for one in self.calls], ["wan2.2_t2v_%s_noise_14B.safetensors+%s" % (half, name) for half, name in zip(("high", "low"), both)])
        self.assertEqual(([len(one[3]) for one in self.calls], self.calls[0][1], done["lora"]), ([3, 3], 1.0, " + ".join(both)))
        # A half of the 2.2 LoRA is not put on Wan 2.1, and still serves Wan S2V.
        for half in ("high", "low"):
            self.put("loras", lora % ("i2v", "", half), {})
        self.assertEqual(self.host.video_fast("wan_i2v"), "")
        self.assertIn("high_noise", self.host.video_fast("wan_s2v"))

    def test_whole_models_with_the_lora_inside_are_no_lora(self):
        for half in ("high", "low"):
            self.put("diffusion_models", "wan2.2_t2v_%s_noise_lightx2v_4step.safetensors" % half, wan(5120, 16))
        self.assertEqual(self.host.video_fast("wan22_t2v"), "")
        self.assertEqual(set(self.host.video_later().values()), {"Wan 2.2 14B, 4 steps"})
        for half in ("high", "low"):
            self.put("diffusion_models", "wan2.2_t2v_lightx2v_%s_noise.safetensors" % half, {"blocks.0.lora_down.weight": {"shape": [1]}})
        self.assertIn("wan2.2_t2v_lightx2v_high_noise.safetensors + ", self.host.video_fast("wan22_t2v"))

    def test_from_a_first_picture_a_last_one_or_both(self):
        for first, last, node, cfg, shift in ((True, False, ("start", True, False), 3.5, 5.0), (True, True, ("ends", True, True), 4.0, 8.0),
                                              (False, True, ("ends", False, True), 4.0, 8.0)):
            del self.nodes[:], self.calls[:], self.seen["shift"][:]
            self.made(self.I2V, first, last)
            self.assertEqual((self.nodes, self.calls[0][1], self.seen["shift"]), ([node], cfg, [shift, shift]))

    def test_the_halves_stay_loaded_only_where_they_fit(self):
        names = ["wan2.2_t2v_high_noise_14B.safetensors", "wan2.2_t2v_low_noise_14B.safetensors"]
        self.made(self.T2V)
        self.made(self.T2V)
        self.assertEqual(self.loaded, names)
        self.free = 0
        self.host._video = None
        del self.loaded[:]
        self.made(self.T2V)
        self.made(self.T2V)
        self.assertEqual(self.loaded, names * 2)

    def test_a_stop_in_the_second_leg_and_a_file_gone_end_cleanly(self):
        self.stop_at = 1
        with self.assertRaisesRegex(RuntimeError, "stopped"):
            self.made(self.T2V)
        self.assertEqual((len(self.calls), self.host._part), (1, 0.0))
        self.stop_at = None
        self.host._video = None
        family = self.host.video_models()
        os.remove(os.path.join(self.root, "diffusion_models", "wan2.2_t2v_low_noise_14B.safetensors"))
        self.host.video_models = lambda: family
        del self.calls[:]
        with self.assertRaisesRegex(RuntimeError, r"The other one is missing: wan2\.2_t2v_low_noise_14B\.safetensors\."):
            self.made(self.T2V)
        self.assertEqual(self.calls, [])  # said before the long first leg, not after it
        # Both gone: there is no file left to name the other by.
        os.remove(os.path.join(self.root, "diffusion_models", "wan2.2_t2v_high_noise_14B.safetensors"))
        with self.assertRaisesRegex(RuntimeError, "is not here any more"):
            self.made(self.T2V)

    def test_a_second_file_gone_during_the_first_leg_is_named(self):
        """[VIDEO-036]"""
        low = os.path.join(self.root, "diffusion_models", "wan2.2_t2v_low_noise_14B.safetensors")
        load = sys.modules["nodes"].UNETLoader().load_unet

        def loads(name, kind):
            if os.path.isfile(low):
                os.remove(low)
            return load(name, kind)

        sys.modules["nodes"].UNETLoader = lambda: types.SimpleNamespace(load_unet=loads)
        with self.assertRaisesRegex(RuntimeError, r"The model file wan2\.2_t2v_low_noise_14B\.safetensors is not here"):
            self.made(self.T2V)
        self.assertEqual((len(self.calls), self.host._part), (1, 0.0))

    WHOLE = {"blocks.0.q": [8, 8], "blocks.1.q": [8, 8]}

    def with_loras(self, **files):
        """LoRAs here, {name: {layer: shape}}, and models that note what is put on them."""
        test = self
        torch = sys.modules["torch"]

        class Weights(object):
            def __init__(self, name, on=()):
                self.name, self.on = name, list(on)
                self.model = types.SimpleNamespace(state_dict=lambda: dict(("diffusion_model.%s.weight" % layer, torch.zeros(*shape)) for layer, shape in test.WHOLE.items()))

            def clone(self):
                return Weights(self.name, self.on)

            def get_model_object(self, _name):
                return self.name

            def add_patches(self, patches, weight):
                self.on.append((sorted(patches), weight))
                self.name += "+%g" % weight

        sys.modules["nodes"].UNETLoader = lambda: types.SimpleNamespace(load_unet=lambda name, _kind: (Weights(name),))
        for name in files:
            self.put("loras", name + ".safetensors", {})

        def load(path, safe_load=True):
            layers = files[os.path.splitext(os.path.basename(path))[0]]
            state = {}
            for layer, (up, down) in layers.items():
                state["diffusion_model.%s.lora_B.weight" % layer], state["diffusion_model.%s.lora_A.weight" % layer] = torch.zeros(up, 2), torch.zeros(2, down)
            return state

        def read(state, key_map, log_missing=True):
            found = {}
            for key, target in key_map.items():
                if key + ".lora_B.weight" in state:
                    found[target] = types.SimpleNamespace(name="lora", weights=(state[key + ".lora_B.weight"], state[key + ".lora_A.weight"], None, None, None, None))
            return found

        keys = lambda _model, _map: dict(("diffusion_model.%s" % layer, "diffusion_model.%s.weight" % layer) for layer in self.WHOLE)  # noqa: E731
        paths = sys.modules["folder_paths"]
        paths.get_full_path_or_raise = lambda kind, name: paths.get_full_path(kind, name)
        for name, parts in (("comfy.lora", {"load_lora": read, "model_lora_keys_unet": keys}), ("comfy.lora_convert", {"convert_lora": lambda state: state}),
                            ("comfy.utils", {"load_torch_file": load})):
            was, made = sys.modules.get(name), types.ModuleType(name)
            for key in dir(was) if was is not None else ():
                if not key.startswith("__"):
                    setattr(made, key, getattr(was, key))
            for key, one in parts.items():
                setattr(made, key, one)
            sys.modules[name] = made
            setattr(sys.modules["comfy"], name.split(".")[1], made)
            self.addCleanup(lambda name=name, was=was: sys.modules.pop(name, None) if was is None else sys.modules.__setitem__(name, was))

    FITS = {"blocks.0.q": (8, 8), "blocks.1.q": (8, 8)}

    def test_each_half_gets_its_lora(self):
        """[VIDEO-094] The pair on its halves, a lone half on its own, the rest on both; weight 0 and none leave the model as it is."""
        self.with_loras(ink_high_noise=self.FITS, ink_low_noise=self.FITS, fog_low_noise=self.FITS, plain=self.FITS)
        high, low = "wan2.2_t2v_high_noise_14B.safetensors", "wan2.2_t2v_low_noise_14B.safetensors"
        for loras, names in (([("ink_low_noise", 0.8)], [high + "+0.8", low + "+0.8"]), ([("fog_low_noise", 0.5)], [high, low + "+0.5"]),
                             ([("plain", -1.0), ("ink_high_noise", 0.25)], [high + "+-1+0.25", low + "+-1+0.25"]),
                             ([("ink_high_noise", 1.0), ("ink_low_noise", 0.5)], [high + "+1", low + "+0.5"]),
                             ([("plain", 0.0)], [high, low]), ([], [high, low])):
            del self.calls[:]
            family = "wan22_t2v"
            request = dict(video.clean({"prompt": "x", "model": self.T2V, "seconds": 1, "seed": 1}, family), loras=loras)
            made = self.host._made_video(request, None, None, os.path.join(self.root, "out.mp4"))
            self.assertEqual([one[0] for one in self.calls], names, loras)
            self.assertEqual([one["name"] for one in made["loras"]], [name for name, _ in loras])
        # The model kept for the next film has none of them on it.
        del self.calls[:]
        self.made(self.T2V)
        self.assertEqual([one[0] for one in self.calls], [high, low])

    def test_a_lora_of_another_model_is_said_before_the_first_leg(self):
        """[VIDEO-095] ComfyUI leaves a layer of another size as it was and says it in the log alone."""
        wide = {"blocks.0.q": (4, 4), "blocks.1.q": (4, 4)}
        self.with_loras(ink_high_noise=self.FITS, ink_low_noise=wide, half=dict(self.FITS, **{"blocks.1.q": (4, 4)}), other={"input_blocks.0": (8, 8)})

        def film(*loras):
            request = dict(video.clean({"prompt": "x", "model": self.T2V, "seconds": 1, "seed": 1}, "wan22_t2v"), loras=list(loras))
            return self.host._made_video(request, None, None, os.path.join(self.root, "out.mp4"))

        for name, told in (("ink_high_noise", "ink_low_noise"), ("other", "other")):
            with self.assertRaisesRegex(RuntimeError, "^The LoRA %s fits no layer of this video model" % told):
                film((name, 1.0))
            self.assertEqual((self.calls, self.host._part), ([], 0.0))
        with self.assertRaisesRegex(RuntimeError, "^The LoRA gone is not in the loras folder any more"):
            film(("gone", 1.0))
        self.assertEqual(film(("half", 1.0))["loras"], [{"name": "half", "weight": 1.0, "files": ["half"], "layers": [1, 2]}])

    def test_a_lora_with_bare_names_of_layers_goes_on_too(self):
        """[VIDEO-102] DiffSynth writes Wan's layers without "diffusion_model."; ComfyUI put none of them on, in silence."""
        self.with_loras(bare=self.FITS)
        load = sys.modules["comfy.utils"].load_torch_file
        sys.modules["comfy.utils"].load_torch_file = lambda path, safe_load=True: dict((key.replace("diffusion_model.", ""), one) for key, one in load(path).items())
        request = dict(video.clean({"prompt": "x", "model": self.T2V, "seconds": 1, "seed": 1}, "wan22_t2v"), loras=[("bare", 1.0)])
        made = self.host._made_video(request, None, None, os.path.join(self.root, "out.mp4"))
        self.assertEqual(([one[0][-2:] for one in self.calls], made["loras"]), (["+1", "+1"], [{"name": "bare", "weight": 1.0, "files": ["bare"]}]))

    def test_the_fast_lora_among_ones_own_is_not_put_on_twice(self):
        """[VIDEO-096]"""
        self.with_loras(**{"wan2.2_t2v_lightx2v_4steps_lora_%s_noise" % half: self.FITS for half in ("high", "low")})
        name = "wan2.2_t2v_lightx2v_4steps_lora_high_noise"
        added = []
        sys.modules["nodes"].LoraLoaderModelOnly = lambda: types.SimpleNamespace(load_lora_model_only=lambda model, name, strength: (added.append(name) or model,))
        for weight, times in ((0.7, 0), (0.0, 2)):
            del added[:], self.calls[:]
            request = dict(video.clean({"prompt": "x", "model": self.T2V, "seconds": 1, "seed": 1, "fast": True}, "wan22_t2v"), loras=[(name, weight)])
            self.host._made_video(request, None, None, os.path.join(self.root, "out.mp4"))
            self.assertEqual((len(added), self.calls[0][0].endswith("+0.7")), (times, bool(weight)))

if __name__ == "__main__":
    unittest.main()


class ComfyLtxTest(unittest.TestCase):
    """ComfyHost._ltx_video() (LTX-2.5) with ComfyUI's parts stubbed: what is asked of which node."""

    NAME = "ltx-2.5-22b-distilled.safetensors"
    put = ComfyPairTest.put

    def setUp(self):
        import types

        import torch

        ComfyPairTest.setUp(self)
        ns = types.SimpleNamespace
        self.put("diffusion_models", self.NAME, dict((name, {"shape": shape}) for name, shape in (
            ("model.diffusion_model.patchify_proj.weight", [4096, 128]), ("model.diffusion_model.audio_patchify_proj.weight", [2048, 128]),
            ("model.diffusion_model.adaln_single.linear.weight", [36864, 4096]), ("model.diffusion_model.keyframes_abs_pos_embedding", [1, 4096]))))
        for kind, name in (("text_encoders", "gemma4-12b-with-proj-ltx-2.5-int8.safetensors"), ("text_encoders", "gemma4-12b-it.safetensors"),
                           ("vae", "ltx-2.5-video-vae-bf16.safetensors"), ("vae", "ltx-2.5-audio-vae-bf16.safetensors"),
                           ("latent_upscale_models", "ltx-2.5-latent-spatial-upscaler-x2.safetensors")):
            self.put(kind, name, {})
        log = self.log = []
        test = self

        def node(name, answer):
            def execute(*given):
                log.append((name,) + tuple(one for one in given if isinstance(one, (int, float, str))))
                return ns(result=answer(*given))
            return ns(execute=execute)

        class Guider(object):
            def sample(self, noise, samples, sampler, sigmas, denoise_mask=None, callback=None, disable_pbar=True, seed=0):
                for at in range(len(sigmas) - 1):
                    if test.stop_at is not None and len(test.parts) == test.stop_at:
                        raise RuntimeError("stopped")
                    callback(at)
                    test.parts.append(round(test.host._part, 3))
                log.append(("sample", seed, sampler, [round(float(one), 6) for one in sigmas]))
                return samples + 1

        def module(name, **parts):
            made = types.ModuleType(name)
            for key, one in parts.items():
                setattr(made, key, one)
            was = sys.modules.get(name)
            sys.modules[name] = made
            self.addCleanup(lambda: sys.modules.pop(name, None) if was is None else sys.modules.__setitem__(name, was))

        latent = lambda *_: ({"samples": torch.zeros(1, 4, 2, 2, 2)},)  # noqa: E731
        module("comfy_extras.nodes_lt", LTXVPreprocess=node("compress", lambda image, _much: (image,)), LTXVConditioning=node("rate", lambda p, n, _fps: (p, n)),
               EmptyLTXVLatentVideo=node("empty", latent), LTXVAddGuide=node("guide", lambda p, n, _vae, film, *_: (p, n, film)),
               LTXVImgToVideoInplace=node("start", lambda _vae, _image, film, _much: (film,)), LTXVConcatAVLatent=node("both", lambda film, _sound: (film,)),
               LTXVSeparateAVLatent=node("apart", lambda both: (both, both)), LTXVCropGuides=node("crop", lambda p, n, film: (p, n, film)),
               LTXVDualCFGGuider=node("guider", lambda *_: (Guider(),)))
        module("comfy_extras.nodes_lt_audio", LTXVEmptyLatentAudio=node("silence", latent), LTXVAudioVAEDecode=node("hear", lambda *_: ("the sound",)))
        module("comfy_extras.nodes_lt_upsampler", LTXVLatentUpsampler=node("larger", lambda film, _model, _vae: (film,)))
        sys.modules["comfy_extras.nodes_hunyuan"].LatentUpscaleModelLoader = node("upscaler", lambda name: (name,))
        module("comfy_extras.nodes_video", CreateVideo=ns(execute=lambda frames, fps, audio=None: ns(result=(ns(save_to=lambda path: log.append(("save", fps, audio))),))))
        sys.modules["comfy.samplers"].ksampler = lambda name, options: (name, options["eta"])
        sys.modules["comfy.model_management"].intermediate_device = lambda: "cpu"
        sys.modules["comfy.model_management"].throw_exception_if_processing_interrupted = lambda: None
        nodes = sys.modules["nodes"]
        nodes.CLIPTextEncode = lambda: ns(encode=lambda clip, words: (words,))
        nodes.VAEDecodeTiled = lambda: ns(decode=lambda vae, film, *how: log.append(("decode",) + how) or (torch.zeros(9, 8, 8, 3),))

    def film(self, first=None, last=None, **more):
        request = dict(video.clean(dict({"prompt": "x", "model": self.NAME, "seconds": 5, "seed": 7, "last": "z" if last else ""}, **more), "ltx25"))
        picture = lambda given: Image.new("RGB", (640, 352)) if given else None  # noqa: E731
        made = self.host._ltx_video(request, picture(first), picture(last), os.path.join(self.root, "out.mp4"))
        return made, [one for one in self.log if one[0] not in ("both", "apart", "guider")]

    SMALL = [1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0]
    LARGE = [0.85, 0.725, 0.4219, 0.0]

    def test_from_words_as_its_template_does(self):
        """[VIDEO-052] Half the size in 8 steps, the latent enlarged, 3 steps more, the sound of both."""
        self.assertEqual(self.host.video_models()[self.NAME], "ltx25")
        made, log = self.film()
        self.assertEqual(log, [("rate", "x", "", 24.0), ("silence", 121, 24, 1, "ltx-2.5-audio-vae-bf16.safetensors"), ("empty", 640, 352, 121, 1),
                               ("sample", 7, ("euler_ancestral", 1.0), self.SMALL), ("upscaler", "ltx-2.5-latent-spatial-upscaler-x2.safetensors"),
                               ("larger", "ltx-2.5-latent-spatial-upscaler-x2.safetensors", "ltx-2.5-video-vae-bf16.safetensors"),
                               ("sample", 8, ("euler_ancestral", 1.0), self.LARGE), ("decode", 512, 64, 64, 16),
                               ("hear", "ltx-2.5-audio-vae-bf16.safetensors"), ("save", 24.0, "the sound")])
        self.assertEqual((made["frames"], made["sound"], self.parts[0], self.parts[7], self.parts[-1], self.host._part), (9, True, round(1 / 11.0, 3), round(8 / 11.0, 3), 1.0, 0.0))

    def test_a_first_picture_holds_both_passes_and_silence_is_kept(self):
        """[VIDEO-053]"""
        made, log = self.film(first=True, sound=False)
        self.assertEqual([one[-1] for one in log if one[0] in ("compress", "start")], [18, 0.7, 1.0])
        self.assertEqual((made["sound"], [one[0] for one in log if one[0] == "hear"], log[-1]), (False, [], ("save", 24.0, None)))

    def test_a_lora_is_on_the_model_of_both_passes(self):
        """[VIDEO-094] LTX-2.5: put on once, for both; without one the model is the one that was loaded."""
        ComfyPairTest.with_loras(self, ink=ComfyPairTest.FITS)
        guided = []
        node = sys.modules["comfy_extras.nodes_lt"].LTXVDualCFGGuider
        was = node.execute
        node.execute = lambda model, *rest: guided.append(model.name) or was(model, *rest)
        for loras, name in (([("ink", 0.8)], self.NAME + "+0.8"), ([], self.NAME)):
            del guided[:]
            request = dict(video.clean({"prompt": "x", "model": self.NAME, "seconds": 5, "seed": 7}, "ltx25"), loras=loras)
            made = self.host._ltx_video(request, None, None, os.path.join(self.root, "out.mp4"))
            self.assertEqual((set(guided), len(made["loras"])), ({name}, len(loras)))

    WHOLE = ComfyPairTest.WHOLE

    def test_a_last_picture_takes_one_pass_at_the_full_size(self):
        """[VIDEO-054]"""
        if not video.FAMILIES["ltx25"].get("last_frame"):
            self.skipTest("LTX-2.5 ends on no picture here")
        _made, log = self.film(first=True, last=True)
        self.assertIn(("empty", 1280, 704, 121, 1), log)
        self.assertEqual([one[-2:] for one in log if one[0] == "guide"], [(0, 0.7), (-1, 0.7)])
        self.assertEqual([one for one in log if one[0] == "sample"], [("sample", 7, ("euler_ancestral", 0.0), self.SMALL)])
        self.assertEqual(([one[0] for one in log].count("crop"), [one for one in log if one[0] == "larger"]), (1, []))

    def ltx23(self, name):
        """A model of LTX-2.3 beside what it needs, and a film of it."""
        self.put("diffusion_models", name, dict(("model.diffusion_model." + one, {"shape": [1]}) for one in (
            "audio_patchify_proj.weight", "adaln_single.linear.weight", "prompt_adaln_single.linear.weight")))
        for where, one in (("text_encoders", "gemma_3_12B_it_fp4_mixed.safetensors"), ("text_encoders", "ltx-2.3_text_projection_bf16.safetensors"), ("vae", "LTX23_video_vae_bf16.safetensors"),
                           ("vae", "LTX23_audio_vae_bf16.safetensors"), ("latent_upscale_models", "ltx-2.3-spatial-upscaler-x2-1.1.safetensors")):
            self.put(where, one, {})
        sys.modules["nodes"].DualCLIPLoader = lambda: __import__("types").SimpleNamespace(load_clip=lambda *names: (names,))
        return self.host.video_models()[name]

    def test_ltx23_takes_plain_euler_and_its_own_files(self):
        """[VIDEO-150] As its template: the sigmas of LTX-2.5 with no noise put back in between."""
        name = "ltx-2.3-22b-distilled-1.1_transformer_only_int8_convrot.safetensors"
        self.assertEqual(self.ltx23(name), "ltx23")
        self.assertEqual(self.host.video_missing(name), "")
        request = dict(video.clean({"prompt": "x", "model": name, "seconds": 5, "seed": 7}, "ltx23"))
        self.host._ltx_video(request, None, None, os.path.join(self.root, "out.mp4"))
        self.assertEqual([one for one in self.log if one[0] in ("sample", "upscaler", "hear")],
                         [("sample", 7, ("euler_ancestral", 0.0), self.SMALL), ("upscaler", "ltx-2.3-spatial-upscaler-x2-1.1.safetensors"),
                          ("sample", 8, ("euler_ancestral", 0.0), self.LARGE), ("hear", "LTX23_audio_vae_bf16.safetensors")])

    def test_the_full_ltx23_needs_the_distilled_lora(self):
        """[VIDEO-151] Without it the few steps draw mud: what is missing is named; with it the LoRA goes on at half strength."""
        name = "ltx-2.3-22b-dev_transformer_only_int8_convrot.safetensors"
        self.assertEqual(self.ltx23(name), "ltx23")
        self.assertIn("a LoRA that lets it work in few steps, named ltx-2.3-22b-distilled or ltx_2.3_22b_distilled, in the loras folder", self.host.video_missing(name))
        self.put("loras", "ltx_2.3_22b_distilled_1.1_lora_dynamic.safetensors", {})
        self.assertEqual(self.host.video_missing(name), "")
        put = []
        sys.modules["nodes"].LoraLoaderModelOnly = lambda: __import__("types").SimpleNamespace(load_lora_model_only=lambda model, one, weight: put.append((model.name, one, weight)) or (model,))
        self.host._video_models(name, "ltx23")
        self.assertEqual(put, [(name, "ltx_2.3_22b_distilled_1.1_lora_dynamic.safetensors", 0.5)])

    def test_a_stopped_film_leaves_no_progress_behind(self):
        """[VIDEO-055] In the first pass, and in the second."""
        for at in (3, 9):
            self.parts, self.stop_at = [], at
            with self.assertRaises(RuntimeError):
                self.film()
            self.assertEqual((len(self.parts), self.host._part), (at, 0.0))
