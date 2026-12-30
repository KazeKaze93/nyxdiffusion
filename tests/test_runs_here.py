"""What a model file is by its header (nyxdiffusion/what_model.py), and the page's table of the names
the sites use (ui/src/lib/runs.json), held to the families the engine itself has."""
import json
import os
import re
import struct
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)

from nyxdiffusion import audio, comfy, mesh, video  # noqa: E402
from nyxdiffusion.what_model import what  # noqa: E402

with open(os.path.join(HERE, "ui", "src", "lib", "runs.json"), encoding="utf-8") as source:
    TABLE = json.load(source)


def told(name):
    """As the page tells a family by a name (lib/runs.ts)."""
    plain = re.sub(r"[\s_.]+", "-", name.lower())
    return next((one["name"] for one in TABLE if re.search(one["hub"], plain)), "")


class RunsHere(unittest.TestCase):
    def file(self, tensors, name="model.safetensors"):
        folder = tempfile.mkdtemp()
        path = os.path.join(folder, name)
        self.addCleanup(lambda: (os.path.exists(path) and os.remove(path), os.rmdir(folder)))
        tensors = tensors if isinstance(tensors, dict) else dict((one, [1]) for one in tensors)
        header = json.dumps(dict((one, {"dtype": "F16", "shape": shape, "data_offsets": [0, 0]}) for one, shape in tensors.items())).encode()
        with open(path, "wb") as made:
            made.write(struct.pack("<Q", len(header)) + header)
        return path

    def test_the_table_has_every_family_of_the_engine(self):
        """[MODEL-071] A family the engine learns is not called one that does not run; its parts are the engine's."""
        own = dict(comfy.FAMILIES, **comfy.EDIT_ONLY)
        own.update(video.FAMILIES)
        own.update((name, one) for name, one in audio.FAMILIES.items() if one.get("graph"))
        own.update(mesh.FAMILIES)
        self.assertEqual({one["family"] for one in TABLE if one.get("family")}, set(own))
        for one in TABLE:
            self.assertFalse(one.get("family") and one.get("core"), one["name"])
            if not one.get("family"):
                self.assertNotIn("needs", one)
                continue
            parts = [own[one["family"]]] + list((own[one["family"]].get("by_width") or ("", {}))[1].values())
            known = []
            for part in parts:
                for key in ("encoder", "encoder2", "vae", "audio_vae", "clip_vision", "tracker", "shape_vae", "texture_vae"):
                    known += part.get(key) or ()
                for words in part.get("encoders") or ():
                    known += words
            asked = [name for names in one["needs"].values() for name in names]
            self.assertEqual([name for name in asked if name not in known], [], one["name"])
            self.assertEqual(bool(asked), bool(known), one["name"])

    def test_names_of_the_sites(self):
        """[MODEL-072] Names as people give them, the near ones apart."""
        for name, wanted in [
            ("black-forest-labs/FLUX.2-dev", "FLUX.2 dev"), ("black-forest-labs/FLUX.2-klein-9B", "FLUX.2 klein 9B"), ("flux2_klein_4b_fp8", "FLUX.2 klein"),
            ("black-forest-labs/FLUX.1-dev", "FLUX.1"), ("black-forest-labs/FLUX.1-Kontext-dev", "FLUX.1 Kontext"), ("flux1-krea-dev", "FLUX.1"),
            ("black-forest-labs/FLUX.1-schnell", "FLUX.1 schnell"), ("flux1-dev-bnb-nf4-v2", "FLUX.1 NF4"), ("flux1-schnell-bnb-nf4", "FLUX.1 NF4"),
            ("black-forest-labs/FLUX.1-Fill-dev", "FLUX.1 Fill, Canny, Depth and Redux"), ("black-forest-labs/FLUX.1-Redux-dev", "FLUX.1 Fill, Canny, Depth and Redux"),
            ("black-forest-labs/flux-3-image-klein-comfy", "FLUX.3 klein"), ("black-forest-labs/flux-3-image-klein-base", "FLUX.3 klein base"), ("flux3_image_klein_base_int8_convrot", "FLUX.3 klein base"),
            ("unsloth/flux-3-image-klein-GGUF", "FLUX.3 klein"), ("black-forest-labs/flux-3-image-klein-pup", "FLUX.3"), ("black-forest-labs/FLUX.3-video", "FLUX.3"),
            ("Qwen/Qwen-Image", "Qwen-Image"), ("Qwen/Qwen-Image-Edit-2511", "Qwen-Image-Edit"), ("qwen_image_2.1_turbo", "Qwen-Image 2.1"),
            ("Qwen/Qwen-Image-2512", "Qwen-Image"), ("qwen_image_2512_fp8_e4m3fn", "Qwen-Image"), ("Qwen/Qwen-Image-Layered", "Qwen-Image-Layered"),
            ("Tongyi-MAI/Z-Image-Turbo", "Z-Image"), ("Comfy-Org/z_image_turbo", "Z-Image"), ("circlestone-labs/Anima", "Anima"), ("krea/Krea-2-Raw", "Krea 2"),
            ("OpenMOSS-Team/MOSS-Image-SFT", "MOSS-Image"), ("moss_image_turbo_8step", "MOSS-Image"), ("OpenMOSS-Team/MOSS-TTS", ""),
            ("MiniMaxAI/MiniMax-H3-Image", "MiniMax H3 Image"), ("minimax_h3_image_pruned_w4a8", "MiniMax H3 Image"), ("MiniMaxAI/MiniMax-H3", "MiniMax H3"),
            ("cagliostrolab/animagine-xl-4.0", ""), ("stabilityai/stable-diffusion-xl-base-1.0", ""), ("someone/my-lora", ""), ("Tencent/hunyuan3d-2.1", "Hunyuan 3D 2.1"),
            ("tencent/Hunyuan3D-2", "Hunyuan 3D 2"), ("tencent/HunyuanVideo-1.5", "HunyuanVideo 1.5"), ("tencent/HunyuanVideo", "HunyuanVideo"), ("zai-org/SCAIL-2", "SCAIL-2"), ("Comfy-Org/stable-audio-3", "Stable Audio 3"), ("Comfy-Org/YuE2", "YuE2"), ("yue2_3b_int8_convrot", "YuE2"), ("Comfy-Org/MiniMax-Music-3", "MiniMax Music 3"), ("minimax_music3_dit_int8_convrot", "MiniMax Music 3"), ("stable_audio_3_medium_base", "Stable Audio 3 Medium Base"), ("stabilityai/stable-audio-3-small-sfx", "Stable Audio 3 Small"), ("stable_audio_3_small_music_base", "Stable Audio 3 Small Base"), ("stabilityai/stable-audio-open-1.0", "Stable Audio Open"), ("wan2.1_14B_SCAIL_2_int8_convrot", "SCAIL-2"), ("zai-org/SCAIL-Preview", "SCAIL"), ("hunyuanvideo1.5_480p_i2v_step_distilled_fp8", "HunyuanVideo 1.5 I2V, few steps"), ("hunyuanvideo1.5_720p_i2v_fp16", "HunyuanVideo 1.5 I2V"), ("Lightricks/LTX-2", "LTX-2"), ("Lightricks/LTX-Video", "LTX-Video"),
            ("Lightricks/LTX-2.5", "LTX-2.5"), ("Lightricks/LTX-2.3", "LTX-2.3"), ("ltx-2.3-22b-dev-fp8", "LTX-2.3"), ("LTX2.3_comfy", "LTX-2.3"), ("Wan-AI/Wan2.2-T2V-A14B", "Wan 2.2 T2V"), ("Wan-AI/Wan2.2-TI2V-5B", "Wan 2.2 5B"),
            ("Wan-AI/Wan2.2-Animate-14B", "Wan Animate"), ("Wan-AI/Wan2.1-VACE-14B", "Wan 2.1 VACE"), ("Wan-AI/Wan2.1-VACE-1.3B", "Wan 2.1 VACE 1.3B"), ("wan2.2_fun_vace_high_noise", "Wan 2.2 VACE"), ("wan2.2_fun_control_high_noise", "Wan Fun"), ("Wan-AI/Wan2.1-I2V-14B-480P", "Wan 2.1 I2V"),
            ("microsoft/TRELLIS.2-4B", "TRELLIS.2"), ("Comfy-Org/Pixal3D", "Pixal3D"), ("pixal3d_multiview_int8_convrot", "Pixal3D, several views"), ("microsoft/TRELLIS-image-large", "TRELLIS"), ("lodestones/Chroma1-HD", "Chroma"), ("lodestones/Chroma1-Radiance", "Chroma1-Radiance"), ("lodestones/Zeta-Chroma", "Zeta-Chroma"), ("stabilityai/stable-diffusion-3.5-large", "Stable Diffusion 3"),
        ]:
            self.assertEqual(told(name), wanted, name)

    def test_a_base_is_named_once(self):
        """[MODEL-072] Civitai's name of a base model is in one place of the table; those of SD are in none."""
        bases = [base for one in TABLE for base in one["civitai"]]
        self.assertEqual(sorted(bases), sorted(set(bases)))
        self.assertEqual([base for base in bases if base in ("SD 1.5", "SDXL 1.0", "Illustrious", "NoobAI", "Pony", "Other")], [])

    def test_a_file_is_told_by_its_header(self):
        """[MODEL-073] The folder a file belongs in and whether it runs; what says nothing certain is left alone."""
        whole = ["conditioner.embedders.0.x.weight", "first_stage_model.decoder.conv_in.weight"]
        flux = {"double_blocks.0.img_attn.qkv.weight": [1], "single_blocks.0.modulation.lin.weight": [1], "img_in.weight": [3072, 64], "txt_in.weight": [3072, 4096]}
        inside = dict(("model.diffusion_model." + one, shape) for one, shape in flux.items())
        for tensors, kind, wanted in [
            (["llm_adapter.blocks.0.cross_attn.q_proj.weight"], "checkpoints", ("diffusion_models", True, "")),
            (["shared_block_modulation.weight", "layers.0.proj.ffn_up_gate.weight"], "checkpoints", ("diffusion_models", True, "")),
            (flux, "checkpoints", ("diffusion_models", True, "")),
            ({"video_patch_proj.weight": [7168, 96], "condition_proj.weight": [7168, 5376], "final_layer.video_out.weight": [576, 7168]}, "checkpoints", ("diffusion_models", True, "")),
            (inside, "checkpoints", ("diffusion_models", True, "")),
            (dict(inside, **dict((one, [1]) for one in whole)), "diffusion_models", ("checkpoints", True, "")),
            (dict(flux, **{"distilled_guidance_layer.in_proj.weight": [5120, 64]}), "checkpoints", ("diffusion_models", True, "")),
            ({"double_blocks.0.img_attn.qkv.weight": [1], "distilled_guidance_layer.in_proj.weight": [5120, 64], "nerf_blocks.0.norm.scale": [64], "txt_in.weight": [3072, 4096]}, "diffusion_models", ("diffusion_models", None, "")),
            ({"double_stream_modulation_img.lin.weight": [1, 1], "txt_in.weight": [6144, 15360]}, "diffusion_models", ("diffusion_models", False, "FLUX.2 dev")),
            (["cap_embedder.1.weight", "noise_refiner.0.attention.k_norm.weight"], "checkpoints", ("diffusion_models", None, "")),  # the core draws with it
            ({"double_stream_modulation_img.lin.weight": [1, 1], "txt_in.weight": [3072, 7680]}, "checkpoints", ("diffusion_models", True, "")),
            (["model.diffusion_model.input_blocks.0.0.weight"] + whole, "diffusion_models", ("checkpoints", True, "")),
            (["lora_unet_x.lora_down.weight", "lora_unet_x.lora_up.weight"], "checkpoints", ("loras", None, "")),
            (["decoder.conv_in.weight", "decoder.conv_out.weight"], "checkpoints", ("vae", None, "")),
            (["model.layers.0.self_attn.q_proj.weight"], "diffusion_models", ("text_encoders", None, "")),
            (["something.nobody.knows"], "checkpoints", ("", None, "")),
            ({}, "checkpoints", ("", None, "")),
        ]:
            found = what(self.file(tensors), kind)
            self.assertEqual((found["kind"], found["runs"], found["called"]), wanted, tensors)

    def test_what_is_no_model_is_left_alone(self):
        """[MODEL-073] A broken file, one of another kind and one that is not there."""
        path = self.file([])
        with open(path, "wb") as made:
            made.write(b"\xff" * 40)
        for one in (path, path + ".none", os.path.dirname(path), ""):
            self.assertEqual(what(one, "checkpoints"), {"kind": "", "runs": None, "called": ""})


if __name__ == "__main__":
    unittest.main()
