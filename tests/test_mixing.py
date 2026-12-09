import json
import os
import shutil
import struct
import tempfile
import unittest

from nyxdiffusion import mixing


def header_file(folder, name, shapes, meta=None):
    """A .safetensors file with a header only: what mixing reads of a model."""
    header = dict((key, {"dtype": "F16", "shape": list(shape), "data_offsets": [0, 0]}) for key, shape in shapes.items())
    if meta:
        header["__metadata__"] = meta
    data = json.dumps(header).encode("utf-8")
    path = os.path.join(folder, name)
    with open(path, "wb") as target:
        target.write(struct.pack("<Q", len(data)) + data)
    return path


def sdxl(extra=0):
    shapes = {"model.diffusion_model.input_blocks.0.0.weight": (320, 4, 3, 3),
              "model.diffusion_model.label_emb.0.0.weight": (1280, 2816),
              "conditioner.embedders.1.model.ln_final.weight": (1280,)}
    for index in range(20):
        shapes["model.diffusion_model.middle_block.1.transformer_blocks.%d.attn1.to_q.weight" % index] = (1280, 1280)
    for index in range(extra):
        shapes["first_stage_model.decoder.%d.weight" % index] = (4,)
    return shapes


def sd15():
    # The same names as SDXL's for some weights, and of them a few of the same shape.
    shapes = {"model.diffusion_model.input_blocks.0.0.weight": (320, 4, 3, 3),
              "cond_stage_model.transformer.text_model.final_layer_norm.weight": (768,)}
    for index in range(20):
        shapes["model.diffusion_model.middle_block.1.transformer_blocks.%d.attn1.to_q.weight" % index] = (1280, 1280) if index < 2 else (640, 640)
    for index in range(30):
        shapes["model.diffusion_model.output_blocks.%d.0.weight" % index] = (320, 320)
    return shapes


def anima():
    shapes = {"net.llm_adapter.proj.weight": (2048, 1024)}
    for index in range(28):
        shapes["net.blocks.%d.self_attn.q_proj.weight" % index] = (2048, 2048)
    return shapes


class MixingTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder)

    def test_two_checkpoints_of_one_kind_mix(self):
        first = header_file(self.folder, "nyx_a.safetensors", sdxl())
        # Text encoders and the VAE are not mixed: a checkpoint with others still is of the kind.
        second = header_file(self.folder, "nyx_b.safetensors", sdxl(extra=40))
        self.assertIsNone(mixing.problem(first, second))

    def test_sd15_into_sdxl_is_refused_though_some_names_are_the_same(self):
        first = header_file(self.folder, "nyx_a.safetensors", sdxl())
        second = header_file(self.folder, "old15.safetensors", sd15())
        why = mixing.problem(first, second)
        self.assertEqual(why, "Mix in needs two models of one kind: nyx_a (SDXL) cannot take the weights of old15 (SD 1.5). "
                              "Choose a second model of the same kind.")
        self.assertIsNotNone(mixing.problem(second, first))

    def test_an_sdxl_checkpoint_into_anima_is_refused(self):
        # The family of the first is the host's own; the second is a checkpoint (no family):
        # the files are read, and they share no weight.
        first = header_file(self.folder, "nyx_anima.safetensors", anima())
        second = header_file(self.folder, "nyx_a.safetensors", sdxl())
        why = mixing.problem(first, second, "anima", None)
        self.assertIn("nyx_anima (Anima) cannot take the weights of nyx_a (SDXL)", why)

    def test_two_known_families_that_differ_are_refused_without_the_files(self):
        why = mixing.problem("/nowhere/a.safetensors", "/nowhere/b.safetensors", "anima", "zimage")
        self.assertIn("a (anima) cannot take the weights of b (zimage)", why)

    def test_a_file_that_cannot_be_read_is_not_refused(self):
        first = header_file(self.folder, "nyx_a.safetensors", sdxl())
        self.assertIsNone(mixing.problem(first, os.path.join(self.folder, "old.ckpt")))
        self.assertIsNone(mixing.problem(os.path.join(self.folder, "gone.safetensors"), first))

    def test_the_weights_are_read_without_their_prefixes(self):
        made, kind = mixing.weights_of(header_file(self.folder, "x.safetensors", anima()))
        self.assertEqual(kind, "Anima")
        self.assertIn("blocks.0.self_attn.q_proj.weight", made)
        made, kind = mixing.weights_of(header_file(self.folder, "y.safetensors", sdxl(extra=3)))
        self.assertEqual(kind, "SDXL")
        self.assertEqual(sorted(made)[:2], ["input_blocks.0.0.weight", "label_emb.0.0.weight"])
        self.assertFalse(any(name.startswith("first_stage") or name.startswith("conditioner") for name in made))


if __name__ == "__main__":
    unittest.main()
