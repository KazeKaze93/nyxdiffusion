"""A1111 / Forge / reForge.

NyxDiffusion is a page of its own (ui/), served by nyxdiffusion/web.py. This script gives the core
what only the host can do, the model pass, and adds the routes when the host starts. It makes
no Gradio parts. The button on the host page that opens NyxDiffusion is javascript/nyxdiffusion.js.

Nothing here may stop the host from starting: if anything fails, the host's console says so
and the host goes on without NyxDiffusion.
"""
import os
import sys
import traceback

try:
    from modules import processing, script_callbacks, scripts, sd_samplers, shared

    _BASE = scripts.basedir()
    if _BASE not in sys.path:
        sys.path.append(_BASE)
    # The host runs this file again on "Reload UI" but keeps imported packages. Drop ours, so a
    # reload also picks up changes in nyxdiffusion/ without restarting the process.
    for _name in [n for n in sys.modules if n == "nyxdiffusion" or n.startswith("nyxdiffusion.")]:
        del sys.modules[_name]

    import numpy as np  # noqa: E402
    from PIL import Image  # noqa: E402

    from nyxdiffusion import references as references_core  # noqa: E402
    from nyxdiffusion import shared as shared_files  # noqa: E402
    from nyxdiffusion import web  # noqa: E402
    from nyxdiffusion.host import Host, inpaint_controlnet  # noqa: E402
    from nyxdiffusion.tools.anatomy import passes as anatomy_passes  # noqa: E402
    from nyxdiffusion.tools.anatomy import web as anatomy_web  # noqa: E402
    from nyxdiffusion.tools.textfix import blend_mask as textfix_mask  # noqa: E402
    from nyxdiffusion.tools.textfix import web as textfix_web  # noqa: E402

    def _pass_cfg(p):
        """The CFG of the pass that is about to sample: the hires pass's own when it has one
        (reForge's hr_cfg, set to the first pass's when 0), else the first pass's."""
        if getattr(p, "is_hr_pass", False) and float(getattr(p, "hr_cfg", 0) or 0) > 0:
            return float(p.hr_cfg)
        return float(getattr(p, "cfg_scale", 1.0) or 1.0)

    def _backend(name):
        """A module of the host's ComfyUI backend: comfy.NAME where reForge carries ComfyUI's own
        package (since it took in ComfyUI 0.47), ldm_patched.modules.NAME where it has the older
        copy. The newer reForge still answers to the old names, but warns and will drop them."""
        import importlib

        try:
            return importlib.import_module("comfy." + name)
        except ImportError:
            return importlib.import_module("ldm_patched.modules." + name)

    def _node_class(module, kind):
        """One of ComfyUI's nodes as the host has it (reForge's frozen copies, or the older
        ldm_patched.contrib), else NyxDiffusion's own copy of it (nyxdiffusion.guidance): the newer
        reForge left PAG, APG, TCFG, FreSca and ModelMergeSimple out."""
        import importlib

        from nyxdiffusion import guidance

        for package in ("modules_forge.nodes_frozen.", "ldm_patched.contrib."):
            try:
                return getattr(importlib.import_module(package + module), kind)
            except (ImportError, AttributeError):
                continue
        made = guidance.NODES.get(module, {}).get(kind)
        if made is None:
            raise RuntimeError("The host has no %s (%s)." % (kind, module))
        return made

    class WebUIHost(Host):
        name = "a1111"

        def model(self):
            return str(getattr(shared.opts, "sd_model_checkpoint", "") or "")

        def samplers(self):
            try:
                return [sampler.name for sampler in sd_samplers.visible_samplers()]
            except Exception:
                return [sampler.name for sampler in getattr(sd_samplers, "samplers", [])]

        def schedulers(self):
            try:
                from modules import sd_schedulers
                return [scheduler.label for scheduler in sd_schedulers.schedulers]
            except Exception:
                return []  # an A1111 older than 1.9 has no schedule types

        def _ui_defaults(self):
            # The defaults the host's page was saved with (--ui-config-file, ui-config.json).
            from nyxdiffusion import a1111_config
            return a1111_config.read(getattr(shared.cmd_opts, "ui_config_file", "") or "ui-config.json")

        def finish_defaults(self):
            # Finishing starts from the hires fix of the txt2img page as saved.
            from nyxdiffusion import a1111_config
            return a1111_config.finish_defaults(self._ui_defaults())

        def detail_tabs(self):
            # Going over the details follows the ADetailer tabs as saved, when there are some.
            from nyxdiffusion import a1111_config
            most = shared.opts.data.get("ad_max_models", 4) if hasattr(shared.opts, "data") else 4
            return a1111_config.detail_tabs(self._ui_defaults(), most)

        def can_open_folder(self):
            # The host hides its own folder buttons when started with --hide-ui-dir-config
            # (modules/ui_common.py); NyxDiffusion follows it.
            return not getattr(shared.cmd_opts, "hide_ui_dir_config", False)

        def names(self):
            # The host's own lists say what its samplers and schedules are underneath: a
            # sampler's k-diffusion function, a schedule's short name. ComfyUI calls them by those.
            try:
                from modules import sd_samplers_kdiffusion, sd_schedulers
                from nyxdiffusion import recipes
                return recipes.same_names([(entry[0], entry[1]) for entry in sd_samplers_kdiffusion.samplers_k_diffusion],
                                          [(entry.label, entry.name) for entry in sd_schedulers.schedulers])
            except Exception:
                return {}

        def models(self):
            # The host lists every model file under its checkpoints folder, also the ones it
            # cannot load: the diffusion models other programs keep there (models loaded in
            # parts, video models). Only what can be a checkpoint is offered.
            try:
                from modules import sd_models
                return sorted((info.title for info in sd_models.checkpoints_list.values()
                               if shared_files.is_checkpoint(getattr(info, "filename", "") or "")), key=str.lower)
            except Exception:
                return []

        def model_folders(self):
            # The host's own folders, as its command line sets them: --ckpt-dir besides the
            # models folder, --lora-dir (the built-in Lora extension's) and --embeddings-dir.
            found = {"checkpoints": [], "loras": [], "embeddings": []}
            try:
                from modules import sd_models

                found["checkpoints"] = [folder for folder in (getattr(shared.cmd_opts, "ckpt_dir", None), sd_models.model_path) if folder]
            except Exception:
                pass
            for kind, option in (("loras", "lora_dir"), ("embeddings", "embeddings_dir")):
                folder = getattr(shared.cmd_opts, option, None)
                if folder:
                    found[kind] = [folder]
            return found

        def loras(self):
            # The host's built-in Lora extension is the module `networks`; it is there once the
            # host has loaded its scripts. Without it there are simply no names to offer.
            networks = sys.modules.get("networks")
            try:
                return sorted(networks.available_networks.keys(), key=str.lower) if networks else []
            except Exception:
                return []

        def lora_aliases(self):
            # A LoRA's alias (its `ss_output_name`) is what the host's own LoRA cards write with
            # "Alias from file"; the host loads a tag by it unless two LoRAs share it.
            networks = sys.modules.get("networks")
            if not networks:
                return {}
            try:
                forbidden = networks.forbidden_network_aliases
                return dict((alias, entry.name) for alias, entry in networks.available_network_aliases.items()
                            if alias and alias != entry.name and alias.lower() not in forbidden
                            and networks.available_networks.get(entry.name) is entry)
            except Exception:
                return {}

        def refresh_models(self):
            # What the host's own refresh buttons do: its checkpoints and its LoRAs listed anew.
            # Its embeddings are read again before each pass by the host itself.
            try:
                from modules import sd_models

                sd_models.list_models()
            except Exception:
                pass
            networks = sys.modules.get("networks")
            try:
                if networks:
                    networks.list_available_networks()
            except Exception:
                pass

        def upscalers(self):
            try:
                return [upscaler.name for upscaler in shared.sd_upscalers if upscaler.name != "None"]
            except Exception:
                return []

        def vaes(self):
            # The host's own list of VAE files: what its "SD VAE" setting takes.
            try:
                from modules import sd_vae

                return sorted(sd_vae.vae_dict, key=str.lower)
            except Exception:
                return []

        def detectors(self):
            # Where the ADetailer extension keeps its models: models/adetailer, then the models
            # it brings itself (face_yolov8s.pt and the like), which it has fetched into the
            # Hugging Face cache, Bingsu/adetailer. Only what is on disk; nothing is fetched.
            import glob
            found, names = [], set()
            folders = []
            try:
                from modules import paths
                folders.append(os.path.join(paths.models_path, "adetailer"))
                caches = [os.path.join(paths.models_path, "diffusers")]
            except Exception:
                caches = []
            try:
                from huggingface_hub import constants
                caches.append(constants.HF_HUB_CACHE)
            except Exception:
                pass
            for cache in caches:
                folders.extend(sorted(glob.glob(os.path.join(cache, "models--Bingsu--adetailer", "snapshots", "*"))))
            for folder in folders:
                try:
                    files = sorted(os.listdir(folder))
                except OSError:
                    continue
                for name in files:
                    path = os.path.join(folder, name)
                    # A file of the same name found earlier is the one in use: the user's own first.
                    if name.lower() not in names and os.path.isfile(path):
                        names.add(name.lower())
                        found.append(path)
            return found

        def style_files(self):
            # Where Style Grid looks, apart from its own folders: the host's styles files,
            # then every CSV beside them in the host's folder, where downloaded packs are put.
            found = []
            try:
                found.extend(str(path) for path in shared.prompt_styles.all_styles_files)
            except Exception:
                pass
            try:
                root = os.getcwd()
                found.extend(os.path.join(root, name) for name in sorted(os.listdir(root)) if name.lower().endswith(".csv"))
            except OSError:
                pass
            return found

        def stylegrid(self):
            # Style Grid's thumbnails, read only, with the rules of its own stylegrid/config.py
            # and source_ids.py: its data under <--data-dir>/style_grid when the host names one,
            # else in its own folder; a card's key names its pack by the folder it is in.
            home = None
            try:
                from modules import extensions
                for one in extensions.extensions:
                    if os.path.isfile(os.path.join(one.path, "stylegrid", "thumbnails.py")):
                        home = one.path
                        break
            except Exception:
                home = None
            if not home:
                return {}
            folders = []
            data = getattr(getattr(shared, "cmd_opts", None), "data_path", None)
            data = data.strip() if isinstance(data, str) and data.strip() else None
            if data:
                folders.append(os.path.join(data, "style_grid", "thumbnails"))
            folders.append(os.path.join(home, "data", "thumbnails"))
            parents = []
            try:
                for path in shared.prompt_styles.all_styles_files:
                    parent = os.path.abspath(str(path.parent))
                    if parent not in parents:
                        parents.append(parent)
            except Exception:
                pass
            fixed = [os.path.join(home, "styles"), os.path.join(home, "samples"), os.path.abspath(data or os.getcwd())]
            roots = [["styles", fixed[0]], ["samples", fixed[1]], ["webui", fixed[2]]]
            same = lambda one, two: os.path.normcase(os.path.normpath(one)) == os.path.normcase(os.path.normpath(two))  # noqa: E731
            others = [parent for parent in parents + [os.path.abspath(os.getcwd())] if not any(same(parent, one) for one in fixed)]
            unique = []
            for parent in others:
                if not any(same(parent, one) for one in unique):
                    unique.append(parent)
            for parent in unique:
                base = os.path.basename(parent)
                if len([one for one in unique if os.path.basename(one) == base]) > 1:
                    import hashlib
                    base = base + "~" + hashlib.md5(os.path.normcase(parent).encode("utf-8")).hexdigest()[:6]
                roots.append(["shared/" + base, parent])
            return {"folders": folders, "roots": roots, "bases": [os.path.join(home, "styles")] + parents}

        # How a reference picture is followed with what Forge and reForge have built in. A pose
        # needs a ControlNet model for poses. The other two need none: they are the host's
        # "reference_only" preprocessor, which reads the picture through the checkpoint itself,
        # at two settings of its "style fidelity" (threshold_a). Tried on reForge with an SDXL
        # checkpoint: at 0.5 the one in the picture comes over and the prompt keeps the scene;
        # at 1.0 the palette and the linework come over too, and more of the picture with them.
        # "reference_adain" is not used: there it changed nothing at all.
        #
        # A style apart from what is in the picture needs an IP-Adapter: the picture is read by
        # an image encoder and handed to the model's cross-attention, and of the 11 groups of
        # attention layers of an SDXL model only those that carry the style get it (the host's
        # own "Style" preset of block weights). That is used when the host has an adapter
        # model, its preprocessor and the encoder file that preprocessor reads; nothing is
        # downloaded here. Without them a style is followed with reference_only, as before.
        # Which adapter: references.style_adapter(). Tried on reForge with a NoobAI-line
        # checkpoint and NOOB-IPA-MARK1: the palette and the light of the reference come over
        # more than with reference_only, and its colors still reach the clothes.
        POSE_MODULES = ("dw_openpose_full", "openpose_full", "openpose")
        LOOK_MODULE = "reference_only"
        LOOK_FIDELITY = {"character": 0.5, "style": 1.0}
        STYLE_BLOCKS = "0, 0, 1, 0, 0.0, 0, 1, 0, 0, 0, 0"   # the host's own "Style" preset of the unit's block weights

        @staticmethod
        def _controlnet_script():
            """The ControlNet script of the txt2img tab: built into Forge and reForge, an
            extension in A1111. None when it is not there."""
            try:
                for script in scripts.scripts_txt2img.alwayson_scripts:
                    if script.title() == "ControlNet":
                        return script
            except Exception:
                pass
            return None

        def _pose_model(self):
            """(preprocessor, model) to follow a pose with, or None. A model made for poses
            alone is taken before one that does many things."""
            try:
                from lib_controlnet import global_state
                global_state.update_controlnet_filenames()
                modules = global_state.get_all_preprocessor_names()
                models = [name for name in global_state.get_all_controlnet_names() if name and name != "None"]
            except Exception:
                return None
            module = next((name for name in self.POSE_MODULES if name in modules), None)
            model = next((name for name in models if "openpose" in name.lower()), None)
            return (module, model) if module and model else None

        def _style_model(self):
            """(preprocessor, model) of the IP-Adapter to follow a style with, or None: with an
            SDXL checkpoint loaded, an adapter whose preprocessor and encoder file are there."""
            try:
                from lib_controlnet import global_state
                from modules_forge.shared import preprocessor_dir
                global_state.update_controlnet_filenames()
                modules = global_state.get_all_preprocessor_names()
                models = [name for name in global_state.get_all_controlnet_names() if name and name != "None"]
            except Exception:
                return None
            if not getattr(shared.sd_model, "is_sdxl", False):
                return None
            usable = [key for key, (module, encoder) in references_core.ENCODERS.items()
                      if module in modules and os.path.isfile(os.path.join(preprocessor_dir, encoder))]
            found = references_core.style_adapter(models, usable)
            return (references_core.ENCODERS[found["encoder"]][0], found["model"]) if found else None

        def references(self, model=None):
            if self._controlnet_script() is None:
                return []
            ways = []
            pose = self._pose_model()
            if pose is not None:
                ways.append({"kind": "pose", "with": "%s with %s" % pose})
            try:
                from lib_controlnet import global_state
                modules = global_state.get_all_preprocessor_names()
            except Exception:
                modules = []
            adapter = self._style_model()
            if self.LOOK_MODULE in modules:
                for kind in ("character",) if adapter else ("character", "style"):
                    ways.append({"kind": kind, "with": "%s, style fidelity %g" % (self.LOOK_MODULE, self.LOOK_FIDELITY[kind])})
            if adapter:
                ways.append({"kind": "style", "with": "IP-Adapter %s, the style layers only" % adapter[1]})
            return ways

        @staticmethod
        def _lora_file(name):
            """The file of a LoRA by the name a prompt calls it, from the host's Lora extension."""
            networks = sys.modules.get("networks")
            if networks is None:
                return None
            for attempt in range(2):
                found = networks.available_network_aliases.get(name) or networks.available_networks.get(name)
                if found is not None:
                    return found.filename
                if attempt == 0:
                    networks.list_available_networks()
            return None

        def _region_loras(self, p, unet, given):
            """For each region, the differences of its LoRA tags on the UNet and on the text
            encoder (nyxdiffusion.masked_lora), loaded with the host's own LoRA loader."""
            host_lora = _backend("lora")
            host_utils = _backend("utils")

            from nyxdiffusion import masked_lora

            files = masked_lora.lora_files(given["prompts"], self._lora_file)
            if not any(files):
                return None
            clip = p.sd_model.forge_objects.clip
            unet_keys = host_lora.model_lora_keys_unet(unet.model, {})
            clip_keys = host_lora.model_lora_keys_clip(clip.cond_stage_model, {})
            on_unet, on_clip, loaded = [], [], {}
            for region in files:
                unet_parts, clip_parts = [], []
                for path, weight in region:
                    if path not in loaded:
                        loaded[path] = host_utils.load_torch_file(path, safe_load=True)
                    state = loaded[path]
                    found, _ = masked_lora.deltas(host_lora.load_lora(state, unet_keys, log_missing=False), weight,
                                                  lambda key: host_utils.get_attr(unet.model, key))
                    if not found:
                        raise RuntimeError("The LoRA %s does not fit this checkpoint." % os.path.basename(path))
                    unet_parts.append(found)
                    clip_parts.append(masked_lora.deltas(host_lora.load_lora(state, clip_keys, log_missing=False), weight,
                                                         lambda key: host_utils.get_attr(clip.cond_stage_model, key))[0])
                on_unet.append(masked_lora.merged(unet_parts))
                on_clip.append(masked_lora.merged(clip_parts))
            return on_unet, on_clip, clip.cond_stage_model

        def _regions_runner(self, given, runner=None):
            """A runner with a script of NyxDiffusion's own: before sampling it puts the regions'
            attention patches on a clone of the UNet (nyxdiffusion.regions), and the LoRAs named in
            a region's words inside that region only (nyxdiffusion.masked_lora). Given a runner (the
            one of a pose reference), the script goes into it after what is there. Says
            (runner, args, checks): each check is a list filled when that part took part in the
            pass, as the host swallows a script's errors."""
            from nyxdiffusion import masked_lora, regions

            done, used = [], []
            host = self
            wanted = any(masked_lora.split_tags(text)[1] for text in given["prompts"])

            def encode(p, text, found=None):
                text = masked_lora.split_tags(text)[0]
                if not text.strip():
                    return None
                if found:
                    with masked_lora.Unmasked(found[1], found[0]):
                        made = p.sd_model.get_learned_conditioning([text])
                else:
                    made = p.sd_model.get_learned_conditioning([text])
                return made["crossattn"] if isinstance(made, dict) else made

            class Regional(scripts.Script):
                filename = "nyxdiffusion-regions"

                def title(self):
                    return "NyxDiffusion regions"

                def show(self, is_img2img):
                    return scripts.AlwaysVisible

                def process_before_every_sampling(self, p, *args, **kwargs):
                    unet = p.sd_model.forge_objects.unet.clone()
                    masks = regions.masks(given, max(1, p.width // 8), max(1, p.height // 8))
                    loras = host._region_loras(p, unet, given) if wanted else None
                    positive = [encode(p, text, (loras[1][number], loras[2]) if loras else None)
                                for number, text in enumerate(given["prompts"])]
                    if any(one is None for one in positive):
                        raise RuntimeError("A region has no words.")
                    negative = [encode(p, text) for text in given["negatives"]]
                    until = None
                    if given["bound"] > 0 and given["until"] < 1.0:
                        until = float(unet.model.model_sampling.percent_to_sigma(given["until"]))
                    made = regions.Regions(masks, positive, negative, strength=given["strength"], bound=given["bound"], bound_until=until)
                    made.apply(unet, unet.model.diffusion_model)
                    if loras:
                        inside = masked_lora.MaskedLoras(masks, loras[0], regions=made)
                        inner = inside.wrapper(unet.model, unet.model_options.get("model_function_wrapper"))

                        def counted(apply_model, args):
                            if not used:
                                used.append(inside)
                            return inner(apply_model, args)

                        unet.set_model_unet_function_wrapper(counted)
                    p.sd_model.forge_objects.unet = unet
                    done.append(made)

            script = Regional()
            script.args_from, script.args_to = 0, 0
            if runner is None:
                runner = scripts.ScriptRunner()
                runner.alwayson_scripts, runner.scripts = [], []
            runner.alwayson_scripts = list(runner.alwayson_scripts) + [script]
            runner.scripts = list(runner.scripts) + [script]
            checks = [(done, "The regions did not take part in the pass; see the host's console.")]
            if wanted:
                checks.append((used, "A region's LoRA did not take part in the pass; see the host's console."))
            return runner, [], checks

        def _runner_for(self, request):
            """The host scripts of a pass: ControlNet for reference pictures, NyxDiffusion's own for
            regions, both for regions with a pose reference. Says (runner, args, checks): each
            check is a list that must not be empty after the pass, with what it means."""
            references = request.get("_references") or []
            given = request.get("regions")
            if given and any(one["kind"] != "pose" for one in references):
                # A character or a style reference works through the same cross-attention the
                # regions take over: one would undo the other.
                raise RuntimeError("Regions go together with a pose reference only, not with a character or a style reference.")
            from nyxdiffusion import sampling

            why = sampling.conflict(request)
            if why:
                raise RuntimeError(why)
            runner, units, checks = None, None, []
            if references or request.get("_controls"):
                runner, units, followed = self._reference_runner(references, request.get("_controls"))
                checks.append((followed, "ControlNet did not take part in the pass; see the host's console."))
            if request.get("mix"):
                self._check_mix(request.get("model") or self.model(), request["mix"])
                runner, mixed = self._mix_runner(request["mix"], runner)
                checks.append((mixed, "The second checkpoint was not mixed in; see the host's console."))
            if given:
                runner, _, found = self._regions_runner(given, runner)
                checks.extend(found)
            if request.get("sampling"):
                runner, applied = self._sampling_runner(request["sampling"], runner)
                checks.append((applied, "The sampling options did not take part in the pass; see the host's console."))
            return runner, units, checks

        _mixed_with = None  # (title, the second checkpoint's model) of the last mix: loaded once

        @staticmethod
        def _check_mix(first, mix):
            """Refuse a mix of two checkpoints of different kinds (nyxdiffusion.mixing), before the
            second is loaded: SD 1.5 into SDXL would mix a few weights only and leave the rest."""
            from modules import sd_models
            from nyxdiffusion import mixing

            def path(title):
                info = sd_models.get_closet_checkpoint_match(title) if title else None
                return getattr(info, "filename", "") or str(title or "")

            why = mixing.problem(path(first), path(mix["model"]))
            if why:
                raise RuntimeError(why)

        def _mix_model(self, title):
            """The model of a second checkpoint, loaded on its own beside the one the host has
            (its UNet only), and kept for the next pass with the same one."""
            host_sd = _backend("sd")
            from modules import sd_models

            if WebUIHost._mixed_with is not None and WebUIHost._mixed_with[0] == title:
                return WebUIHost._mixed_with[1]
            info = sd_models.get_closet_checkpoint_match(title)
            if info is None:
                raise RuntimeError("The checkpoint %s to mix in is not among the host's models any more." % title)
            WebUIHost._mixed_with = None  # let go of the other one first
            model = host_sd.load_checkpoint_guess_config(info.filename, output_vae=False, output_clip=False)[0]
            WebUIHost._mixed_with = (title, model)
            return model

        def _mix_runner(self, mix, runner=None):
            """A runner with a script of NyxDiffusion's own that mixes a second checkpoint into a
            clone of the UNet before sampling, ComfyUI's ModelMergeSimple (_node_class):
            mix["ratio"] of it, the rest the loaded one. Nothing is saved. Says (runner, mixed)."""
            mixed = []
            host = self

            class Mixed(scripts.Script):
                filename = "nyxdiffusion-mix"

                def title(self):
                    return "NyxDiffusion checkpoint mix"

                def show(self, is_img2img):
                    return scripts.AlwaysVisible

                def process_before_every_sampling(self, p, *args, **kwargs):
                    merge = _node_class("nodes_model_merging", "ModelMergeSimple")()
                    # ModelMergeSimple's ratio is the share of the first model: the loaded one.
                    p.sd_model.forge_objects.unet = merge.merge(p.sd_model.forge_objects.unet, host._mix_model(mix["model"]),
                                                                1.0 - float(mix["ratio"]))[0]
                    mixed.append(mix["model"])

            script = Mixed()
            script.args_from, script.args_to = 0, 0
            if runner is None:
                runner = scripts.ScriptRunner()
                runner.alwayson_scripts, runner.scripts = [], []
            runner.alwayson_scripts = list(runner.alwayson_scripts) + [script]
            runner.scripts = list(runner.scripts) + [script]
            return runner, mixed

        def _tiles_runner(self, runner=None):
            """A runner with a script of NyxDiffusion's own that puts the tiled finish (nyxdiffusion.tiled)
            on a clone of the UNet before sampling, around what the runner's other scripts put
            there. Says (runner, tiles): tiles.seen is filled when the model went through it."""
            from nyxdiffusion import tiled

            tiles = tiled.Tiles()

            class Tiled(scripts.Script):
                filename = "nyxdiffusion-tiles"

                def title(self):
                    return "NyxDiffusion tiled finish"

                def show(self, is_img2img):
                    return scripts.AlwaysVisible

                def process_before_every_sampling(self, p, *args, **kwargs):
                    p.sd_model.forge_objects.unet = tiles.apply(p.sd_model.forge_objects.unet.clone())

            script = Tiled()
            script.args_from, script.args_to = 0, 0
            if runner is None:
                runner = scripts.ScriptRunner()
                runner.alwayson_scripts, runner.scripts = [], []
            runner.alwayson_scripts = list(runner.alwayson_scripts) + [script]
            runner.scripts = list(runner.scripts) + [script]
            return runner, tiles

        def _sampling_runner(self, options, runner=None):
            """A runner with a script of NyxDiffusion's own that puts the sampling options that are
            on (nyxdiffusion.sampling) on a clone of the UNet before sampling, after any other
            script of the runner. Says (runner, applied): applied is filled when they were put on."""
            from nyxdiffusion import sampling

            applied = []

            def node(module, kind, model, settings):
                """One of ComfyUI's nodes as reForge has it (_node_class), run on the model."""
                made = _node_class(module, kind)
                return getattr(made(), getattr(made, "FUNCTION", "patch"))(model, **settings)[0]

            class Options(scripts.Script):
                filename = "nyxdiffusion-sampling"

                def title(self):
                    return "NyxDiffusion sampling options"

                def show(self, is_img2img):
                    return scripts.AlwaysVisible

                def process_before_every_sampling(self, p, *args, **kwargs):
                    def empty():
                        # Empty words as ComfyUI's nodes take a conditioning. SDXL's "vector"
                        # starts with CLIP-G's pooled output (1280), the size embeddings after it.
                        made = p.sd_model.get_learned_conditioning([""])
                        if not isinstance(made, dict):
                            return [[made, {}]]
                        vector = made.get("vector")
                        extra = {"pooled_output": vector[:, :1280]} if vector is not None and vector.shape[-1] >= 1280 else {}
                        return [[made["crossattn"], extra]]

                    sampler_helpers = _backend("sampler_helpers")
                    host_samplers = _backend("samplers")

                    helpers = {"convert_cond": sampler_helpers.convert_cond, "encode_model_conds": host_samplers.encode_model_conds,
                               "calc_cond_batch": host_samplers.calc_cond_batch}
                    p.sd_model.forge_objects.unet = sampling.apply(p.sd_model.forge_objects.unet, options, node=node,
                                                                   empty=empty, helpers=helpers, cfg=_pass_cfg(p))
                    applied.append(sorted(options))

            script = Options()
            script.args_from, script.args_to = 0, 0
            if runner is None:
                runner = scripts.ScriptRunner()
                runner.alwayson_scripts, runner.scripts = [], []
            runner.alwayson_scripts = list(runner.alwayson_scripts) + [script]
            runner.scripts = list(runner.scripts) + [script]
            return runner, applied

        @staticmethod
        def _checked(checks):
            for done, what in checks:
                if not done:
                    raise RuntimeError(what)

        # The tags of the host's ControlNet for each type of unit (nyxdiffusion.controls.TYPES).
        CONTROL_TAGS = {"pose": "OpenPose", "lines": "Lineart", "edges": "Canny", "softedge": "SoftEdge", "scribble": "Scribble",
                        "depth": "Depth", "normal": "NormalMap", "segmentation": "Segmentation", "tile": "Tile",
                        "recolor": "Recolor", "inpaint": "Inpaint"}

        def control_types(self):
            """What each type of unit has here: the preprocessors the host's ControlNet tags with
            it, and its models for it (by the host's own filter and by name, union models too)."""
            if self._controlnet_script() is None:
                return {}
            from lib_controlnet import global_state

            from nyxdiffusion import controls

            global_state.update_controlnet_filenames()
            names = [name for name in global_state.get_all_controlnet_names() if name and name != "None"]
            # The other two modes only where the host applies them: reForge reads the weights its
            # ControlNet sets for them only with compute_controlnet_weighting (Panchovix/
            # stable-diffusion-webui-reForge#500), in modules_forge.controlnet since it took in
            # ComfyUI 0.47, in ldm_patched before; without it they would do nothing.
            import importlib

            weighted = False
            for where in ("modules_forge.controlnet", "ldm_patched.modules.controlnet"):
                try:
                    if hasattr(importlib.import_module(where), "compute_controlnet_weighting"):
                        weighted = True
                        break
                except Exception:
                    continue
            modes = list(controls.MODES) if weighted else ["balanced"]
            made = {}
            for kind, tag in self.CONTROL_TAGS.items():
                try:
                    preprocessors = [name for name in global_state.get_filtered_preprocessor_names(tag) if name != "None"]
                    tagged = [name for name in global_state.get_filtered_controlnet_names(tag) if name and name != "None"]
                except Exception:
                    preprocessors, tagged = [], []
                models = list(dict.fromkeys(tagged + controls.models_for(kind, names)))
                if models:
                    made[kind] = {"preprocessors": preprocessors, "models": models, "modes": modes,
                                  "settings": dict((name, self._slider_specs(name)) for name in preprocessors)}
            return made

        @staticmethod
        def _slider_specs(name):
            """The settings of one of the host's preprocessors: its first two sliders that show
            (a unit takes them as threshold_a and threshold_b), with their limits and defaults."""
            from lib_controlnet import global_state

            found = global_state.get_preprocessor(name)
            specs = []
            for key in ("slider_1", "slider_2"):
                given = getattr(getattr(found, key, None), "gradio_update_kwargs", None) or {}
                if not given.get("visible"):
                    continue
                step = float(given.get("step", 0.01) or 0.01)
                specs.append({"name": key, "label": str(given.get("label") or key), "min": float(given.get("minimum", 0.0)),
                              "max": float(given.get("maximum", 1.0)), "default": given.get("value"), "integer": step >= 1.0})
            return specs

        def pose_points(self, image, resolution):
            """What the preprocessor the Pose reference uses finds in a picture fitted to the
            frame: the OpenPose JSON it hands to its callback."""
            from lib_controlnet import global_state
            from modules.call_queue import queue_lock

            pose = self._pose_model()
            if pose is None:
                raise RuntimeError("The host has no ControlNet model for poses any more.")
            found = global_state.get_preprocessor(pose[0])
            if found is None:
                raise RuntimeError("The host's ControlNet has no %s preprocessor any more." % pose[0])
            picture = np.ascontiguousarray(np.asarray(image.convert("RGB")))
            got = []
            with queue_lock:
                found(input_image=picture, resolution=int(resolution), slider_1=None, slider_2=None, slider_3=None,
                      json_pose_callback=got.append)
            return got

        def preprocess(self, image, kind, preprocessor, resolution, settings=None):
            """What a preprocessor of the host's ControlNet makes of a picture, with its own
            default settings where `settings` sets none; resolution 0: the picture's shorter
            side. None where it makes no picture (an adapter's embeddings)."""
            from lib_controlnet import global_state
            from modules.call_queue import queue_lock

            found = global_state.get_preprocessor(preprocessor)
            if found is None:
                return None
            picture = np.ascontiguousarray(np.asarray(image.convert("RGB")))
            asked = settings or {}
            value = lambda key: asked.get(key, getattr(found, key).gradio_update_kwargs.get("value"))
            with queue_lock:
                made = found(input_image=picture, resolution=int(resolution or min(picture.shape[:2])),
                             slider_1=value("slider_1"), slider_2=value("slider_2"), slider_3=value("slider_3"))
            if not isinstance(made, np.ndarray) or made.ndim not in (2, 3):
                return None
            if made.dtype != np.uint8:
                made = np.clip(made * (255.0 if float(made.max()) <= 1.0 else 1.0), 0, 255).astype(np.uint8)
            return Image.fromarray(made if made.ndim == 2 or made.shape[2] != 1 else made[:, :, 0])

        @staticmethod
        def _control_unit(unit):
            """A ControlNet unit of the host's for one of the request's (nyxdiffusion.controls)."""
            from lib_controlnet.external_code import ControlMode, ControlNetUnit

            picture = np.ascontiguousarray(np.asarray(unit["image"].convert("RGB")))
            modes = {"balanced": ControlMode.BALANCED, "prompt": ControlMode.PROMPT, "picture": ControlMode.CONTROL}
            module = "None" if unit["preprocessor"] == "none" else unit["preprocessor"]
            # A unit's mask is put on its ControlNet by _reference_runner(), not given to the host:
            # the older reForge never reads it, and the host's preprocessors would take it as their own.
            settings = unit.get("settings") or {}
            return ControlNetUnit(enabled=True, module=module, model=unit["model"], weight=float(unit["weight"]),
                                  image={"image": picture, "mask": np.zeros_like(picture)},
                                  threshold_a=float(settings.get("slider_1", -1)), threshold_b=float(settings.get("slider_2", -1)),
                                  guidance_start=float(unit["start"]), guidance_end=float(unit["end"]),
                                  control_mode=modes[unit["mode"]], pixel_perfect=not unit["resolution"],
                                  processor_res=int(unit["resolution"]) if unit["resolution"] else -1)

        def _reference_runner(self, references, units_given=None):
            """A script runner with the host's ControlNet alone, one unit for each reference and
            for each of the request's ControlNet units (nyxdiffusion.controls). Returns (runner,
            script_args, done): `done` gets an entry when ControlNet has handed them to the
            sampler. The union models of the pass are told their kind of hint where the units
            share one (the host tells them none)."""
            import copy

            from lib_controlnet.external_code import ControlNetUnit

            from nyxdiffusion import controls

            found = self._controlnet_script()
            if found is None:
                raise RuntimeError("The host's ControlNet is not loaded: take the reference cards out of the request.")
            units = []
            adapter = self._style_model()
            for reference in references:
                picture = np.ascontiguousarray(np.asarray(reference["image"].convert("RGB")))
                if reference["kind"] == "style" and adapter:
                    units.append(ControlNetUnit(enabled=True, module=adapter[0], model=adapter[1],
                                                weight=float(reference["weight"]),
                                                image={"image": picture, "mask": np.zeros_like(picture)},
                                                guidance_start=0.0, guidance_end=1.0, ipa_block_weight=self.STYLE_BLOCKS))
                    continue
                if reference["kind"] == "pose":
                    pose = self._pose_model()
                    if pose is None:
                        raise RuntimeError("The host has no ControlNet model for poses any more.")
                    module, model = pose
                    # A pose set by hand: its picture is the skeleton already (the core drew it at
                    # the frame's size), to be followed as it is.
                    if reference.get("pose") is not None:
                        module = "None"
                    fidelity = -1  # not a setting of a pose
                else:
                    module, model = self.LOOK_MODULE, "None"
                    fidelity = self.LOOK_FIDELITY[reference["kind"]]
                units.append(ControlNetUnit(enabled=True, module=module, model=model, weight=float(reference["weight"]),
                                            image={"image": picture, "mask": np.zeros_like(picture)}, threshold_a=fidelity,
                                            guidance_start=0.0, guidance_end=1.0, pixel_perfect=True))
            given_units = list(units_given or [])
            # The place of each masked unit among all the units of the pass, and its mask.
            masks = dict((len(units) + number, unit["mask_image"]) for number, unit in enumerate(given_units) if unit.get("mask_image") is not None)
            units.extend(self._control_unit(unit) for unit in given_units)
            union = controls.union_kind(given_units)
            net = copy.copy(found)  # its args_from and args_to belong to the page
            net.args_from, net.args_to = 0, len(units)
            done = []

            def before_sampling(p, *given, **kwargs):
                type(found).process_before_every_sampling(net, p, *given, **kwargs)
                if union is not None and not AnatomyHost._tell_union(p, union):
                    raise RuntimeError("The union ControlNet could not be told its kind of hint.")
                if masks:
                    # The host gets no unit's mask (_control_unit): the mask is put on that
                    # unit's ControlNet here. They are chained in the units' order.
                    chain = list(reversed(p.sd_model.forge_objects.unet.list_controlnets()))
                    if len(chain) != len(units):
                        raise RuntimeError("The ControlNets of the pass are not one for each unit; a unit's mask cannot be put on.")
                    for number, mask in masks.items():
                        controls.weigh(chain[number], mask, p.width, p.height)
                done.append(True)

            net.process_before_every_sampling = before_sampling
            runner = scripts.ScriptRunner()
            runner.alwayson_scripts = [net]
            runner.scripts = [net]
            return runner, units, done

        def _pass(self, p, request, job, runner=None, args=None):
            """Run one model pass and say (processed, interrupted). It waits its turn in the
            host's queue like a generation of the host's own page would; the caller holds no lock.
            runner, args: the host scripts that take part and what they are given; none by default."""
            from modules.call_queue import queue_lock

            from nyxdiffusion import lora_steps

            # A LoRA whose weight changes over the steps: the host's own LoRA handling gets it on
            # the text encoder alone, NyxDiffusion's script adds the model's part at each step.
            steps = int(getattr(p, "steps", 0) or 25)
            p.prompt, over = lora_steps.split(p.prompt, steps)
            p.negative_prompt = lora_steps.flat(p.negative_prompt, steps)
            checks = []
            if over:
                runner, used = self._steps_runner(over, runner)
                checks.append((used, "The LoRA over the steps did not take part in the pass; see the host's console."))
            with queue_lock:
                if request.get("scheduler"):
                    p.scheduler = request["scheduler"]
                if request.get("model") and request["model"] != self.model():
                    # The checkpoint is changed for good, as picking it on the host page would:
                    # changing it back after every picture would load it twice per picture.
                    p.override_settings = {"sd_model_checkpoint": request["model"]}
                    p.override_settings_restore_afterwards = False
                # The VAE of the request: the host's "SD VAE" for this pass, then the user's again.
                vae = request.get("vae") if isinstance(request.get("vae"), str) else ""
                kept_vae = getattr(shared.opts, "sd_vae", None)
                if vae and kept_vae != vae:
                    p.override_settings = dict(p.override_settings or {}, sd_vae=vae)
                else:
                    vae = ""
                # The scripts of the host page (ADetailer, style pickers, letterers) take no
                # part: NyxDiffusion does those things at its own stations. reForge reads
                # p.scripts, so it gets a runner with nothing in it rather than None.
                # A request with reference cards brings a runner with the host's ControlNet alone.
                p.scripts = runner if runner is not None else scripts.ScriptRunner()
                p.script_args = list(args or [])
                # Clip skip of the request: the host's own setting for this pass only, then back
                # to what the user has there (0: the user's setting stays as it is).
                skip = request.get("clipSkip")
                skip = int(skip) if isinstance(skip, int) and not isinstance(skip, bool) and 0 < skip <= 12 else 0
                kept_skip = getattr(shared.opts, "CLIP_stop_at_last_layers", None)
                if skip and kept_skip is not None:
                    shared.opts.CLIP_stop_at_last_layers = skip
                shared.state.begin(job=job)
                try:
                    processed = processing.process_images(p)
                    interrupted = bool(getattr(shared.state, "interrupted", False))
                finally:
                    shared.state.end()
                    if skip and kept_skip is not None:
                        shared.opts.CLIP_stop_at_last_layers = kept_skip
                    if vae and not p.override_settings_restore_afterwards and kept_vae is not None:
                        # The checkpoint was changed for good, which keeps every setting of the
                        # pass: the VAE goes back by hand.
                        from modules import sd_vae

                        shared.opts.sd_vae = kept_vae
                        sd_vae.reload_vae_weights()
                    p.close()
            if not interrupted:
                self._checked(checks)
            return processed, interrupted

        def _steps_runner(self, over, runner=None):
            """A runner with a script of NyxDiffusion's own that puts the LoRAs over the steps
            (nyxdiffusion.lora_steps) on a clone of the UNet before sampling, after any other script
            of the runner, loaded with the host's own LoRA loader. Says (runner, used): used is
            filled when the model was called with them."""
            host_lora = _backend("lora")
            host_utils = _backend("utils")

            from nyxdiffusion import lora_steps, masked_lora

            used = []
            host = self

            def counted_share():
                # The host's own count of the steps, where the sampler gives no list of levels.
                state = shared.state
                total = int(getattr(state, "sampling_steps", 0) or 0)
                return min(1.0, float(getattr(state, "sampling_step", 0)) / max(1, total - 1)) if total else None

            class OverSteps(scripts.Script):
                filename = "nyxdiffusion-lora-steps"

                def title(self):
                    return "NyxDiffusion LoRA over the steps"

                def show(self, is_img2img):
                    return scripts.AlwaysVisible

                def process_before_every_sampling(self, p, *args, **kwargs):
                    unet = p.sd_model.forge_objects.unet.clone()
                    keys = host_lora.model_lora_keys_unet(unet.model, {})
                    loras = []
                    for name, schedule in over:
                        path = host._lora_file(name)
                        if path is None:
                            raise RuntimeError("The LoRA %s is not in the host's LoRA folders." % name)
                        state = host_utils.load_torch_file(path, safe_load=True)
                        found, _ = masked_lora.deltas(host_lora.load_lora(state, keys, log_missing=False), 1.0,
                                                      lambda key: host_utils.get_attr(unet.model, key))
                        if not found:
                            raise RuntimeError("The LoRA %s does not fit this checkpoint." % name)
                        loras.append((found, schedule))
                    made = lora_steps.OverSteps(loras, lora_steps.share_from_options(counted_share))
                    inner = made.wrapper(unet.model, unet.model_options.get("model_function_wrapper"))

                    def counted(apply_model, args):
                        if not used:
                            used.append(made)
                        return inner(apply_model, args)

                    unet.set_model_unet_function_wrapper(counted)
                    p.sd_model.forge_objects.unet = unet

            script = OverSteps()
            script.args_from, script.args_to = 0, 0
            if runner is None:
                runner = scripts.ScriptRunner()
                runner.alwayson_scripts, runner.scripts = [], []
            runner.alwayson_scripts = list(runner.alwayson_scripts) + [script]
            runner.scripts = list(runner.scripts) + [script]
            return runner, used

        def generate(self, request, count, on_image, stopped):
            """Text to image, one picture at a time."""
            strength = request.get("variation")
            for index in range(count):
                if stopped():
                    return
                params = dict(request)
                if strength is None:
                    params["seed"] = int(request["seed"]) + index
                else:
                    params["subseed"] = int(request["subseed"]) + index
                p = processing.StableDiffusionProcessingTxt2Img(
                    sd_model=shared.sd_model,
                    outpath_samples=shared.opts.outdir_samples or shared.opts.outdir_txt2img_samples,
                    prompt=request["prompt"],
                    negative_prompt=request["negative"],
                    seed=int(params["seed"]),
                    subseed=int(params.get("subseed", -1)),
                    subseed_strength=float(strength or 0.0),
                    steps=int(request["steps"]),
                    cfg_scale=float(request["cfg"]),
                    sampler_name=request["sampler"],
                    width=int(request["width"]),
                    height=int(request["height"]),
                    batch_size=1,
                    n_iter=1,
                    do_not_save_samples=True,
                    do_not_save_grid=True,
                )
                switch = request.get("switch")
                if switch:
                    # Going on with a second checkpoint part-way: the host's own refiner. It loads
                    # that checkpoint in the middle of the pass and leaves it loaded.
                    p.refiner_checkpoint = switch["model"]
                    p.refiner_switch_at = float(switch["at"])
                runner, units, checks = self._runner_for(request)
                first = request.get("model") or self.model()
                processed, interrupted = self._pass(p, request, "nyxdiffusion", runner, units)
                if interrupted or stopped():
                    return  # a picture given up half-way is not a picture
                # A picture meant to follow a reference or regions must not pass for one that did.
                self._checked(checks)
                if not processed.images:
                    raise RuntimeError("The model pass gave no image.")
                infotext = processed.infotexts[0] if getattr(processed, "infotexts", None) else ""
                if switch and "Refiner:" not in infotext:
                    raise RuntimeError("The pass did not go on with the second checkpoint; see the host's console.")
                # The checkpoint the picture was begun with: after a switch the host has the other.
                params["model"] = first if switch else self.model()
                on_image(processed.images[0], params, infotext)

        def enlarge(self, image, scale, upscaler):
            """The picture enlarged by the host's upscaler alone, at finish()'s size: no model
            pass. It waits its turn in the host's queue, as an upscaler model uses the card."""
            from modules import images
            from modules.call_queue import queue_lock

            width = max(64, int(round(image.width * float(scale) / 8.0)) * 8)
            height = max(64, int(round(image.height * float(scale) / 8.0)) * 8)
            with queue_lock:
                return images.resize_image(0, image.convert("RGB"), width, height, upscaler_name=upscaler or None)

        def finish(self, image, params, how):
            """Enlarge the picture with the chosen upscaler, then image to image over the whole
            of it with the prompt and settings it was made with."""
            from modules import images

            width = max(64, int(round(image.width * how["scale"] / 8.0)) * 8)
            height = max(64, int(round(image.height * how["scale"] / 8.0)) * 8)
            enlarged = images.resize_image(0, image, width, height, upscaler_name=how.get("upscaler") or None)
            seed = params.get("seed")
            # What the hires fix of the host's page sets for its pass (how["pass"]), over what
            # the picture was made with.
            done = how.get("pass") or {}
            p = processing.StableDiffusionProcessingImg2Img(
                sd_model=shared.sd_model,
                outpath_samples=shared.opts.outdir_samples or shared.opts.outdir_img2img_samples,
                prompt=str(params.get("prompt") or ""),
                negative_prompt=str(params.get("negative") or ""),
                init_images=[enlarged],
                resize_mode=0,
                denoising_strength=float(how["denoise"]),
                seed=int(seed) if isinstance(seed, int) and seed >= 0 else -1,
                steps=int(done.get("steps") or params.get("steps") or 25),
                cfg_scale=float(done.get("cfg") or params.get("cfg") or 5.0),
                sampler_name=str(done.get("sampler") or params.get("sampler") or "Euler a"),
                width=width,
                height=height,
                batch_size=1,
                n_iter=1,
                do_not_save_samples=True,
                do_not_save_grid=True,
            )
            if done.get("steps"):
                # Hires steps are the steps the pass runs, whatever the strength; an img2img
                # pass otherwise runs only the strength's share of its steps.
                p.override_settings = {"img2img_fix_steps": True}
                p.override_settings_restore_afterwards = True
            # A picture made with regions is finished with them: the base prompt alone would
            # tell the model nothing of who stands where. (References are not used again here.)
            # The sampling options it was made with go on in finishing too.
            again = dict((key, params[key]) for key in ("regions", "sampling", "mix") if params.get(key))
            # A pose reference kept in finishing (how["pose"]: the core opens it into "_references"),
            # and the pose guides of the request with all their own settings (into "_controls").
            poses = [one for one in params.get("_references") or [] if one["kind"] == "pose"]
            if poses:
                again["_references"] = poses
            guides = [unit for unit in params.get("_controls") or [] if unit.get("type") == "pose"]
            if guides:
                again["_controls"] = guides
            runner, units, checks = self._runner_for(again) if again else (None, None, [])
            if how.get("tiles"):
                runner, tiles = self._tiles_runner(runner)
                checks.append((tiles.seen, "The tiled finish did not take part in the pass; see the host's console."))
            # The checkpoint stays the one that is loaded: the name a picture carries is the
            # host's own wording of it, not always one the host can load by.
            processed, _ = self._pass(p, {"scheduler": done.get("scheduler") or params.get("scheduler"), "clipSkip": params.get("clipSkip"),
                                         "vae": params.get("vae")},
                                      "nyxdiffusion finish", runner, units)
            self._checked(checks)
            if not processed.images:
                raise RuntimeError("The model pass gave no image.")
            infotext = processed.infotexts[0] if getattr(processed, "infotexts", None) else ""
            return processed.images[0], infotext

        def repaint(self, image, mask, params, how):
            """A masked inpaint of the spot, "only masked": the spot with some of what is around
            it is repainted large and put back, so a small spot gets the model's full attention.
            It starts from what is there; at full strength nothing of it is left."""
            # A step of detailing may bring settings of its own (ADetailer's tab: detail.repaint_how);
            # the Fix station's repaint brings none and gets the numbers below.
            size = how.get("size") or [1024, 1024]
            runner, args, done = None, None, []
            # An inpainting ControlNet (how["inpaint"], its file): it is shown the picture with
            # the spot blacked out (InpaintGuide), so what is drawn there fits what is around it.
            # It is given the hard spot; the soft edge is the pass's own.
            guide = None
            if how.get("inpaint"):
                spot = np.asarray(mask.convert("L").resize(image.size)) > 127
                guide = InpaintGuide(np.asarray(image.convert("RGB")), spot, str(how["inpaint"]))
            if how.get("soft"):
                # Soft edges: the mask fades over how["blur"] pixels and the host's soft
                # inpainting repaints each pixel as strongly as the mask says.
                area = np.asarray(mask.convert("L").resize(image.size)) > 127
                mask = Image.fromarray((anatomy_passes.soft_edge(area, float(how.get("blur", 24))) * 255).round().astype(np.uint8), "L")
            if guide is not None or how.get("soft"):
                runner, args, done = AnatomyHost()._runner(guide, bool(how.get("soft")))
            p = processing.StableDiffusionProcessingImg2Img(
                sd_model=shared.sd_model,
                outpath_samples=shared.opts.outdir_samples or shared.opts.outdir_img2img_samples,
                prompt=how["prompt"],
                negative_prompt=str(how.get("negative") or params.get("negative") or ""),
                init_images=[image],
                mask=mask,
                mask_blur=int(how.get("blur", 8)),
                inpainting_fill=1,
                inpaint_full_res=True,
                inpaint_full_res_padding=int(how.get("padding", 64)),
                denoising_strength=float(how["strength"]),
                seed=int(how["seed"]),
                steps=int(how.get("steps") or params.get("steps") or 25),
                cfg_scale=float(how.get("cfg") or params.get("cfg") or 5.0),
                sampler_name=str(how.get("sampler") or params.get("sampler") or "Euler a"),
                width=max(64, int(size[0]) // 8 * 8),
                height=max(64, int(size[1]) // 8 * 8),
                batch_size=1,
                n_iter=1,
                do_not_save_samples=True,
                do_not_save_grid=True,
            )
            processed, _ = self._pass(p, {"scheduler": how.get("scheduler") or params.get("scheduler"), "clipSkip": params.get("clipSkip"),
                                         "vae": params.get("vae")},
                                      "nyxdiffusion repaint", runner, args)
            # A repaint meant to follow the inpainting model must not pass for one that did.
            if guide is not None and not done:
                raise RuntimeError("ControlNet did not take part in the repaint; see the host's console.")
            if not processed.images:
                raise RuntimeError("The model pass gave no image.")
            out = processed.images[0].convert("RGB")
            if out.size != image.size:
                out = out.resize(image.size, Image.LANCZOS)
            infotext = processed.infotexts[0] if getattr(processed, "infotexts", None) else ""
            return out, infotext

        def inpaint_model(self):
            return inpaint_controlnet(AnatomyHost().controlnets())

        def progress(self):
            state = shared.state
            steps = getattr(state, "sampling_steps", 0) or 0
            return min(1.0, getattr(state, "sampling_step", 0) / float(steps)) if steps else 0.0

        def interrupt(self):
            shared.state.interrupt()

        def anatomy(self):
            return AnatomyHost()

        def text(self):
            return TextHost()

    class InpaintGuide(object):
        """Repaint's inpainting ControlNet (union ProMax) as AnatomyHost._runner() takes a
        guide: the picture with the spot blacked out, as xinsir's own example gives it, through
        the "None" preprocessor. The host's inpaint_only marks the spot -1 instead, the older
        inpaint ControlNet's way, and ProMax turned it black."""

        module = "None"
        weight = 1.0
        end = 1.0
        union_type = "repaint"   # told to the model by AnatomyHost._tell_union()

        def __init__(self, image, spot, model):
            self.image = np.array(image, copy=True)
            self.image[spot] = 0
            self.model = model

    class TextHost(textfix_web.Host):
        """What the text tool needs of the A1111 family: its blending pass over the new
        letters, guided by their edges with the host's ControlNet when asked. Taken from
        scripts/text_fix_script.py of sd-text-fix; see SOURCES.md."""

        name = "a1111"

        def can_blend(self):
            return True

        def samplers(self):
            try:
                return [sampler.name for sampler in sd_samplers.samplers_for_img2img]
            except Exception:
                return []

        @staticmethod
        def controlnet_script():
            """The ControlNet script of the img2img tab: built into Forge and reForge, an
            extension in AUTOMATIC1111. None when there is none."""
            runner = getattr(scripts, "scripts_img2img", None)
            for script in getattr(runner, "alwayson_scripts", []) or []:
                try:
                    if script.title() == "ControlNet":
                        return script
                except Exception:
                    continue
            return None

        def controlnets(self):
            if self.controlnet_script() is None:
                return []
            names = []
            try:  # Forge and reForge
                from lib_controlnet import global_state
                names = list(global_state.get_all_controlnet_names())
            except ImportError:
                try:  # the AUTOMATIC1111 extension
                    from scripts import global_state
                    names = list(getattr(global_state, "cn_models", {}).keys())
                except ImportError:
                    names = []
            return [name for name in names if name and name != "None"]

        def guide(self, p, image, model):
            """Guide the pass by the edges of the drawn letters: a ControlNet unit with the canny
            preprocessor over the image as drawn, so the model may repaint the surface but keeps
            the letters' shapes. Only the ControlNet script runs alongside the pass."""
            import base64
            import io

            script = self.controlnet_script()
            if script is None:
                raise RuntimeError("ControlNet is not installed: turn off the guide by the letters' edges.")
            buffer = io.BytesIO()
            image.save(buffer, "PNG")
            unit = {
                "enabled": True, "module": "canny", "model": model["guide"], "weight": float(model["guideWeight"]),
                "image": "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"),
                "resize_mode": "Crop and Resize", "processor_res": int(model["resolution"]), "threshold_a": 100,
                "threshold_b": 200, "guidance_start": 0.0, "guidance_end": 1.0, "pixel_perfect": True,
                "control_mode": "Balanced",
            }
            count = script.args_to - script.args_from
            units = [unit] + [{"enabled": False} for _ in range(max(0, count - 1))]
            runner = scripts.ScriptRunner()
            runner.scripts = [script]
            runner.alwayson_scripts = [script]
            p.scripts = runner
            p.script_args = [None] * script.args_from + units

        def model_dir(self):
            # The same folder as sd-text-fix uses: the detector's models are downloaded once
            # for both.
            from modules import paths
            return os.path.join(paths.models_path, "text_fix")

        def blend(self, image, selection, model):
            """A light inpainting pass over the new text: the model adds the light, the fabric
            and the soft edges, the letters keep their shape. Waits for the host's queue."""
            from modules.call_queue import queue_lock

            with queue_lock:
                shared.state.begin(job="nyxdiffusion text")
                try:
                    return self.pass_now(image, selection, model)
                finally:
                    shared.state.end()

        def pass_now(self, image, selection, model):
            mask = Image.fromarray(textfix_mask(image.size[::-1], selection).astype(np.uint8) * 255, "L")
            p = processing.StableDiffusionProcessingImg2Img(
                sd_model=shared.sd_model,
                outpath_samples=shared.opts.outdir_samples or shared.opts.outdir_img2img_samples,
                prompt=model.get("prompt") or "",
                negative_prompt=model.get("negative") or "",
                init_images=[image],
                mask=mask,
                mask_blur=int(max(2, round(0.3 * selection.height()))),
                inpainting_fill=1,  # start from what is there: the letters just drawn
                inpaint_full_res=True,
                inpaint_full_res_padding=int(model["padding"]),
                denoising_strength=float(model["strength"]),
                steps=int(model["steps"]),
                cfg_scale=float(model["cfg"]),
                sampler_name=model["sampler"],
                width=int(model["resolution"]),
                height=int(model["resolution"]),
                seed=int(model.get("seed", -1)),
                do_not_save_samples=True,
                do_not_save_grid=True,
            )
            # No scripts of the page take part in this pass, but ControlNet when the pass is
            # guided by the letters. reForge still reads p.scripts, so it gets a runner with
            # nothing in it rather than None.
            p.scripts = scripts.ScriptRunner()
            p.script_args = []
            if model.get("guide"):
                self.guide(p, image, model)
            try:
                processed = processing.process_images(p)
            finally:
                p.close()
            return processed.images[0] if processed.images else image

    # The host's soft inpainting (extensions-builtin/soft-inpainting in A1111 1.8+, Forge and
    # reForge), and its arguments: enabled, then its own defaults for schedule bias, preservation
    # strength, transition contrast boost, mask influence, difference threshold and difference
    # contrast.
    SOFT_TITLE = "Soft Inpainting"
    SOFT_ARGS = [True, 1.0, 0.5, 4.0, 0.0, 0.5, 2.0]

    class AnatomyHost(anatomy_web.Host):
        """What the anatomy tool needs of the A1111 family: its masked model pass, with the
        host's ControlNet for a guide and its soft inpainting for soft edges. Taken from
        scripts/anatomy_fix_script.py of sd-anatomy-fix; see SOURCES.md."""

        name = "a1111"

        def can_inpaint(self):
            return True

        def samplers(self):
            try:
                return [sampler.name for sampler in sd_samplers.samplers_for_img2img]
            except Exception:
                return []

        def controlnets(self):
            """The ControlNet models the host's built-in ControlNet knows; none without it."""
            try:
                from lib_controlnet import global_state
                global_state.update_controlnet_filenames()
                return [name for name in global_state.get_all_controlnet_names() if name and name != "None"]
            except Exception:
                return []

        @staticmethod
        def _host_script(title):
            """The page's img2img script of that title, or None."""
            for script in scripts.scripts_img2img.alwayson_scripts:
                if script.title() == title:
                    return script
            return None

        def can_soften(self):
            return self._host_script(SOFT_TITLE) is not None

        def _runner(self, guide, soft):
            """A script runner with only the host scripts this pass needs: its ControlNet for a
            guide, its soft inpainting for soft edges. The other scripts of the page (ADetailer
            and the like) must not take part in this pass, so the page's own runner is not used.
            Copies of the scripts are taken: their args_from and args_to belong to the page.
            Returns (runner, script_args, done): `done` gets an entry when ControlNet has handed
            the guide to the sampler."""
            import copy

            runner = scripts.ScriptRunner()
            mine, args, done = [], [], []
            if guide is not None:
                found = self._host_script("ControlNet")
                if found is None:
                    raise RuntimeError("The host's ControlNet is not loaded: the Guide needs it.")
                net = copy.copy(found)
                net.args_from, net.args_to = len(args), len(args) + 1
                args.append(self._controlnet_unit(guide))

                # The host reports a failing script to its console and goes on without it. The
                # step that hands the guide to the sampler is wrapped, so it is known whether it
                # got done.
                def before_sampling(p, *given, **kwargs):
                    type(found).process_before_every_sampling(net, p, *given, **kwargs)
                    # The host's ControlNet never tells a union model its kind of guide (its
                    # "Union Control Type" field reaches nothing); a guide that needs one
                    # (InpaintGuide: repaint) gets it here, on the ControlNet of this pass.
                    wanted = getattr(guide, "union_type", None)
                    if wanted is not None and not self._tell_union(p, wanted):
                        raise RuntimeError("The ControlNet model is not a union model that knows %s." % wanted)
                    done.append(True)

                net.process_before_every_sampling = before_sampling
                mine.append(net)
            if soft:
                # Its own name: before_sampling above reads `found` when the pass runs, so the
                # ControlNet script must not be replaced by this one.
                softer = self._host_script(SOFT_TITLE)
                if softer is None:
                    raise RuntimeError("The host has no soft inpainting: turn Soft edges off.")
                # A fresh one: it keeps the masks and overlays of its pass on itself.
                fresh = type(softer)()
                fresh.filename, fresh.alwayson = softer.filename, True
                fresh.args_from, fresh.args_to = len(args), len(args) + len(SOFT_ARGS)
                args.extend(SOFT_ARGS)
                mine.append(fresh)
            runner.alwayson_scripts = mine
            runner.scripts = list(mine)
            return runner, args, done

        @staticmethod
        def _tell_union(p, kind):
            """Tell the union ControlNets of this pass their kind of guide (the backend's
            control_types). False when there is none that knows it."""
            try:
                from comfy.cldm.control_types import UNION_CONTROLNET_TYPES
            except ImportError:
                from ldm_patched.controlnet.control_types import UNION_CONTROLNET_TYPES

            number = UNION_CONTROLNET_TYPES.get(kind)
            told = False
            for net in p.sd_model.forge_objects.unet.list_controlnets():
                count = getattr(getattr(net, "control_model", None), "num_control_type", None)
                if number is not None and count is not None and number < count:
                    net.set_extra_arg("control_type", [number])
                    told = True
            return told

        @staticmethod
        def _controlnet_unit(guide):
            from lib_controlnet.external_code import ControlNetUnit

            # The guide is the size of the picture; the preprocessor crops it with the
            # inpainting mask, as the picture is cropped for "only masked". An InpaintGuide
            # brings its own preprocessor and the spot as the unit's mask.
            picture = np.ascontiguousarray(guide.image)
            spot = getattr(guide, "mask", None)
            return ControlNetUnit(enabled=True, module=getattr(guide, "module", "None"), model=guide.model, weight=float(guide.weight),
                                  image={"image": picture, "mask": np.zeros_like(picture) if spot is None else spot},
                                  guidance_start=0.0, guidance_end=float(guide.end), pixel_perfect=False)

        def inpaint(self, image, area, prompt, negative, strength, seed, model, guide=None):
            """One masked inpaint of the area, "only masked" at the chosen resolution, with the
            loaded checkpoint. It waits its turn in the host's queue like a generation would.
            With a guide, the host's ControlNet follows it. With the strength map in
            `model["levels"]`, the mask is the soft mask of the pass and the host's soft inpainting
            repaints each pixel as strongly as it says."""
            from modules.call_queue import queue_lock

            levels = model.get("levels")
            soft = levels is not None
            if soft:
                given = anatomy_passes.soft_mask(area, levels, strength, float(model["blur"]))
                mask = Image.fromarray((given * 255).round().astype(np.uint8), "L")
            else:
                mask = Image.fromarray(area.astype(np.uint8) * 255, "L")
            with queue_lock:
                p = processing.StableDiffusionProcessingImg2Img(
                    sd_model=shared.sd_model,
                    outpath_samples=shared.opts.outdir_samples or shared.opts.outdir_img2img_samples,
                    prompt=prompt,
                    negative_prompt=negative,
                    init_images=[Image.fromarray(image)],
                    mask=mask,
                    mask_blur=int(model["blur"]),
                    inpainting_fill=1,  # start from what is there: the draft
                    inpaint_full_res=True,
                    inpaint_full_res_padding=int(model["padding"]),
                    denoising_strength=float(strength),
                    steps=int(model["steps"]),
                    cfg_scale=float(model["cfg"]),
                    sampler_name=model["sampler"],
                    width=int(model["resolution"]),
                    height=int(model["resolution"]),
                    seed=int(seed),
                    do_not_save_samples=True,
                    do_not_save_grid=True,
                )
                # Only the scripts this pass needs take part. reForge reads p.scripts, so a pass
                # with none gets a runner with nothing in it rather than None.
                p.scripts, p.script_args, done = self._runner(guide, soft)
                shared.state.begin(job="nyxdiffusion anatomy")
                try:
                    processed = processing.process_images(p)
                finally:
                    shared.state.end()
                    p.close()
                # A pass meant to follow a guide must not pass for one that did.
                if guide is not None and not done:
                    raise RuntimeError("ControlNet did not take part in the pass; see the host's console.")
            if not processed.images:
                raise RuntimeError("The model pass gave no image.")
            out = processed.images[0].convert("RGB")
            if out.size != (image.shape[1], image.shape[0]):
                out = out.resize((image.shape[1], image.shape[0]), Image.LANCZOS)
            return np.asarray(out)

    def _register(_demo, app):
        try:
            web.register(app, WebUIHost())
        except Exception:
            traceback.print_exc()
            print("NyxDiffusion: could not add its routes; the host goes on without it.", file=sys.stderr)

    script_callbacks.on_app_started(_register)
except Exception:
    traceback.print_exc()
    print("NyxDiffusion: did not load; the host goes on without it.", file=sys.stderr)
