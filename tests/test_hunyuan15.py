"""Films of HunyuanVideo 1.5: its files told apart, and what each is sampled with."""
import os
import sys
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)

from nyxdiffusion import comfy, model_index, video, what_model  # noqa: E402

WORDS, WITHOUT, PICTURE, FEW, PICTURE_WITHOUT = "hunyuan15_t2v", "hunyuan15_t2v_cfg", "hunyuan15_i2v", "hunyuan15_i2v_step", "hunyuan15_i2v_cfg"


def header(said="", channels=65, prefix="", **more):
    made = {prefix + "img_in.proj.weight": {"shape": [2048, channels, 1, 1, 1]}, prefix + "vision_in.proj.0.weight": {"shape": [1152]},
            prefix + "txt_in.individual_token_refiner.blocks.0.norm1.weight": {"shape": [2048]}}
    if said:
        made["__metadata__"] = {"format": "pt", "model_type": said}
    return dict(made, **more)


class ToldTest(unittest.TestCase):
    def test_the_metadata_goes_before_the_name(self):
        """[VIDEO-161] The files share their tensors: words or picture is read from the metadata, else from the name."""
        for name, said, family in (("mine.safetensors", "hunyuanvideo1.5_480p_t2v_distilled", WITHOUT), ("mine.safetensors", "hunyuanvideo1.5_480p_t2v", WORDS), ("mine.safetensors", "hunyuanvideo1.5_720p_i2v", PICTURE),
                                   ("a_t2v.safetensors", "hunyuanvideo1.5_480p_i2v_step_distilled", FEW),
                                   ("hunyuanvideo1.5_720p_t2v-Q4_K_M.gguf", "", WORDS), ("sub/HunyuanVideo1.5_480p_I2V_step_distilled-Q8_0.gguf", "", FEW),
                                   ("t2v/hunyuanvideo1.5_480p_i2v_cfg_distilled.gguf", "", PICTURE_WITHOUT), ("mine.safetensors", "hunyuanvideo1.5_480p_i2v_distilled", PICTURE_WITHOUT), ("hy_i2v.safetensors", "something else", PICTURE)):
            for prefix in ("", "model.diffusion_model."):
                told = header(said, prefix=prefix)
                self.assertEqual((video.family_of(name, told), video.not_yet(name, told)), (family, ""), (name, said))
                self.assertIsNone(video.family_of(name, told, checkpoint=True))
            with mock.patch.object(what_model, "tensors_of", lambda _path: header(said)):
                self.assertEqual([what_model.what(name)[key] for key in ("kind", "runs")], ["diffusion_models", True], (name, said))

    def test_one_that_does_not_say_is_not_guessed(self):
        """[VIDEO-161] Neither in the metadata nor in the name: named, not offered; nor the super-resolution, whatever its name."""
        self.assertEqual((video.family_of("capybara.safetensors", header()), video.not_yet("capybara.safetensors", header())),
                         (None, "HunyuanVideo 1.5 whose name says neither t2v nor i2v"))
        larger = header("hunyuanvideo1.5_1080p_sr_distilled", channels=98)
        self.assertEqual((video.family_of("x_t2v.safetensors", larger), video.not_yet("x_t2v.safetensors", larger)), (None, "HunyuanVideo 1.5 super-resolution"))
        apart = header("", **{"double_blocks.0.img_attn_q.weight": {"shape": [2048, 2048]}})
        self.assertEqual(video.not_yet("hy1.5_t2v_480p_lightx2v_4step.safetensors", apart), "HunyuanVideo 1.5 in the layout of LightX2V")
        self.assertEqual(video.hunyuan_kind("x_t2v.safetensors", {"vision_in.proj.0.weight": {"shape": [1152]}}), "")
        self.assertEqual(video.file_sampling("x_t2v.safetensors", None), {})

    def test_each_file_has_its_guidance_and_shift(self):
        """[VIDEO-162] A distilled one burns with guidance; the shift goes by the size it was made for. As the table of the authors' card: the one of few steps has 7 at 480p."""
        for said, wanted in (("480p_t2v_distilled", {"shift": 5.0, "cfg": 1.0}), ("720p_t2v", {"shift": 9.0}), ("720p_t2v_distilled", {"shift": 9.0, "cfg": 1.0}), ("480p_i2v", {"shift": 5.0}),
                             ("720p_i2v_distilled", {"shift": 7.0, "cfg": 1.0}), ("480p_i2v_distilled", {"shift": 5.0, "cfg": 1.0}), ("480p_i2v_step_distilled", {"shift": 7.0, "cfg": 1.0})):
            self.assertEqual(video.file_sampling("any.safetensors", header("hunyuanvideo1.5_" + said)), wanted, said)
        self.assertEqual(video.file_sampling("wan.safetensors", {"patch_embedding.weight": {"shape": [5120, 16, 1, 2, 2]}}), {})

    def test_a_file_without_guidance_has_the_steps_it_must_have(self):
        """[VIDEO-211] The authors: "must use 50 steps to generate correct results"; the page is told the number."""
        shown = video.options({"a": WITHOUT, "b": PICTURE_WITHOUT, "c": PICTURE, "d": FEW}, {})["families"]
        self.assertEqual([shown[family]["defaults"]["steps"] for family in (WITHOUT, PICTURE_WITHOUT, PICTURE, FEW)], [50, 50, 20, 8])
        self.assertEqual((shown[PICTURE_WITHOUT]["pictureNeeded"], shown[PICTURE_WITHOUT]["firstFrame"], video.FAMILIES[PICTURE_WITHOUT]["cfg"]), (True, True, 1.0))

    def test_the_fast_lora_is_for_the_file_it_was_made_for(self):
        """[VIDEO-175] On a file distilled of its guidance the LoRA burnt the colours: no fast way is offered there."""
        self.assertTrue(video.FAMILIES[WORDS]["fast"])
        self.assertEqual([video.FAMILIES[family]["fast"] for family in (WITHOUT, PICTURE, FEW, PICTURE_WITHOUT)], [None] * 4)
        self.assertEqual(video.clean({"prompt": "x", "fast": True}, WORDS)["steps"], 4)
        host = object.__new__(comfy.ComfyHost)
        with mock.patch.object(comfy, "_files", lambda _kind: ["hunyuanvideo1.5_t2v_480p_lightx2v_4step_lora_rank_32_bf16.safetensors"]):
            self.assertEqual([bool(host.video_fast(family)) for family in (WORDS, WITHOUT)], [True, False])

    def test_what_a_request_keeps(self):
        """[VIDEO-162] From words no picture is taken, from a picture no last one; neither follows a film."""
        asked = {"prompt": "x", "first": "a", "last": "b", "between": ["c"], "reference": "r", "motion_from": "m", "follow": "depth", "seconds": 5}
        for family, first, steps in ((WORDS, None, 20), (WITHOUT, None, 50), (PICTURE, "a", 20), (PICTURE_WITHOUT, "a", 50), (FEW, "a", 8)):
            made = video.clean(asked, family)
            self.assertEqual((made.get("first") or None, made.get("last") or None, made.get("between") or [], made["steps"], made["frames"], made["fps"]), (first, None, [], steps, 121, 24), family)
            self.assertFalse({"follow", "reference"} & set(made))
        self.assertEqual([bool(video.FAMILIES[one].get("picture_needed")) for one in (WORDS, PICTURE, FEW)], [False, True, True])

    def test_its_loras_have_a_line(self):
        """[VIDEO-163] Told from those of FLUX.1 and of the first HunyuanVideo, whose blocks are 3072 wide."""
        for name in ("diffusion_model.double_blocks.0.img_attn.qkv.lora_down.weight", "double_blocks.7.txt_attn.q.lora_A.weight", "lora_unet_double_blocks_0_img_attn_qkv.lora_down.weight"):
            self.assertEqual((model_index.video_line({name: [32, 2048]}), model_index.video_line({name: [32, 3072]})), ("HunyuanVideo 1.5", ""), name)
        for family in (WORDS, PICTURE, FEW):
            self.assertEqual(video.LORA_LINES[family], "HunyuanVideo 1.5")


class EngineTest(unittest.TestCase):
    def test_the_engine_lists_them_by_name(self):
        """[VIDEO-161] The list the page shows asks the file's name too."""
        files = {"mine_t2v.gguf": header(), "mine.gguf": header()}
        host = object.__new__(comfy.ComfyHost)
        host._gguf = mock.Mock(installed=lambda: False)
        paths = mock.MagicMock()
        paths.get_filename_list = lambda kind: list(files) if kind == "diffusion_models" else []
        paths.get_full_path = lambda _kind, name: name
        with mock.patch.dict(sys.modules, {"folder_paths": paths}), mock.patch.object(comfy, "tensors_of", files.get):
            found, later, _pairs = host._video_files()
        self.assertEqual((found, later), ({"mine_t2v.gguf": WORDS}, {"mine.gguf": "HunyuanVideo 1.5 whose name says neither t2v nor i2v"}))


if __name__ == "__main__":
    unittest.main()
