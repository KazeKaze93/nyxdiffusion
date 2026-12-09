import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from nyxdiffusion import standalone  # noqa: E402


def make_comfyui(folder, venv=True):
    os.makedirs(os.path.join(folder, "comfy"))
    open(os.path.join(folder, "main.py"), "w").close()
    if venv:
        os.makedirs(os.path.join(folder, "venv", "Scripts"))
        open(os.path.join(folder, "venv", "Scripts", "python.exe"), "w").close()
    return folder


class StandaloneTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.data = os.path.join(self.root, "data")

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_finds_comfyui_in_order(self):
        named = make_comfyui(os.path.join(self.root, "named"))
        from_env = make_comfyui(os.path.join(self.root, "env"))
        # Stability Matrix's layout: Packages/ComfyUI beside Packages/reforge/extensions/nyxdiffusion.
        beside = make_comfyui(os.path.join(self.root, "Packages", "ComfyUI"))
        repo = os.path.join(self.root, "Packages", "reforge", "extensions", "nyxdiffusion")
        os.makedirs(repo)
        self.assertEqual(standalone.find_comfyui(named, self.data, {"NYXDIFFUSION_COMFYUI": from_env}, repo), named)
        self.assertEqual(standalone.find_comfyui("", self.data, {"NYXDIFFUSION_COMFYUI": from_env}, repo), from_env)
        self.assertEqual(standalone.find_comfyui("", self.data, {}, repo), beside)
        standalone.remember(self.data, named)
        self.assertEqual(standalone.find_comfyui("", self.data, {}, repo), named)
        # A folder asked for that is no ComfyUI: no guessing past it.
        self.assertEqual(standalone.find_comfyui(os.path.join(self.root, "nothing"), self.data, {}, repo), "")
        self.assertEqual(standalone.find_comfyui("", os.path.join(self.root, "other"), {}, self.root), "")

    def test_python_and_packs(self):
        comfyui = make_comfyui(os.path.join(self.root, "ComfyUI"))
        self.assertEqual(standalone.find_python(comfyui), os.path.join(comfyui, "venv", "Scripts", "python.exe"))
        bare = make_comfyui(os.path.join(self.root, "bare"), venv=False)
        self.assertEqual(standalone.find_python(bare), sys.executable)
        for name in ("comfyui_controlnet_aux", "ComfyUI-Impact-Pack", "rgthree-comfy", "was-node-suite"):
            os.makedirs(os.path.join(comfyui, "custom_nodes", name))
        self.assertEqual(standalone.packs(comfyui), ["ComfyUI-Impact-Pack", "comfyui_controlnet_aux"])
        self.assertEqual(standalone.packs(comfyui, ("RGTHREE-comfy",)), ["ComfyUI-Impact-Pack", "comfyui_controlnet_aux", "rgthree-comfy"])
        self.assertEqual(standalone.packs(os.path.join(self.root, "none")), [])

    def test_command(self):
        repo = os.path.join(self.root, "NyxDiffusion")
        os.makedirs(os.path.join(repo, "nyxdiffusion"))
        engine = os.path.join(self.root, "Engine")
        paths = standalone.paths_file(engine, repo)
        nodes = os.path.join(engine, "nodes")
        with open(paths, encoding="utf-8") as text:
            self.assertEqual(text.read(), "nyxdiffusion:\n  custom_nodes: |-\n    %s\n" % nodes.replace("\\", "/"))
        # The engine folder holds one link to the repository, under the name ComfyUI is told to load.
        self.assertEqual(os.listdir(nodes), ["nyxdiffusion_app"])
        self.assertTrue(os.path.isdir(os.path.join(nodes, "nyxdiffusion_app", "nyxdiffusion")))
        # Made again: the same link stays; a link to another folder is made anew.
        standalone.paths_file(engine, repo)
        other = os.path.join(self.root, "moved")
        os.makedirs(os.path.join(other, "inside"))
        standalone.link_nodes(engine, other)
        self.assertTrue(os.path.isdir(os.path.join(nodes, "nyxdiffusion_app", "inside")))
        self.assertTrue(os.path.isdir(os.path.join(repo, "nyxdiffusion")), "the old target is left as it was")
        made = standalone.command("py", "C:/ComfyUI", 8190, "127.0.0.1", ["comfyui_controlnet_aux"], paths, repo, ("--lowvram",))
        self.assertEqual(made[:2], ["py", os.path.join("C:/ComfyUI", "main.py")])
        self.assertEqual(made[made.index("--front-end-root") + 1], os.path.join(repo, "ui", "dist"))
        self.assertEqual(made[made.index("--whitelist-custom-nodes") + 1:made.index("--disable-auto-launch")],
                         ["nyxdiffusion_app", "comfyui_controlnet_aux"])
        self.assertIn("--disable-all-custom-nodes", made)
        self.assertEqual(made[-1], "--lowvram")
        self.assertEqual(standalone.address("0.0.0.0", 8190), "http://127.0.0.1:8190/")
        self.assertEqual(standalone.address("::1", 8190), "http://[::1]:8190/")

    def test_models_laid_out_as_stability_matrix(self):
        models = os.path.join(self.root, "Models")
        for folder in ("StableDiffusion", "Lora", "LyCORIS", os.path.join("Ultralytics", "bbox")):
            os.makedirs(os.path.join(models, folder))
        with open(standalone.models_file(os.path.join(self.root, "Engine"), models), encoding="utf-8") as text:
            written = text.read()
        self.assertEqual(written, "nyxdiffusion_models:\n  checkpoints: |-\n    {0}/StableDiffusion\n  loras: |-\n"
                                  "    {0}/Lora\n    {0}/LyCORIS\n  ultralytics: |-\n    {0}/Ultralytics\n"
                                  "  ultralytics_bbox: |-\n    {0}/Ultralytics/bbox\n".format(models.replace("\\", "/")))
        made = standalone.command("py", "C:/ComfyUI", 8190, "127.0.0.1", [], ["a.yaml", "b.yaml"], self.root)
        self.assertEqual(made[made.index("--extra-model-paths-config") + 1:made.index("--disable-all-custom-nodes")], ["a.yaml", "b.yaml"])

    def test_no_comfyui_says_so(self):
        os.environ.pop("NYXDIFFUSION_COMFYUI", None)
        old = standalone.DATA_DIR
        standalone.DATA_DIR = self.data
        try:
            self.assertEqual(standalone.main(["--comfyui", os.path.join(self.root, "nothing"), "--no-browser"]), 2)
        finally:
            standalone.DATA_DIR = old


if __name__ == "__main__":
    unittest.main()
