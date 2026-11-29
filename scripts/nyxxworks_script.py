"""A1111 / Forge / reForge.

NyxxWorks is a page of its own (ui/), served by nyxxworks/web.py. This script gives the core
what only the host can do, the model pass, and adds the routes when the host starts. It makes
no Gradio parts. The button on the host page that opens NyxxWorks is javascript/nyxxworks.js.

Nothing here may stop the host from starting: if anything fails, the host's console says so
and the host goes on without NyxxWorks.
"""
import sys
import traceback

try:
    from modules import processing, script_callbacks, scripts, sd_samplers, shared

    _BASE = scripts.basedir()
    if _BASE not in sys.path:
        sys.path.append(_BASE)
    # The host runs this file again on "Reload UI" but keeps imported packages. Drop ours, so a
    # reload also picks up changes in nyxxworks/ without restarting the process.
    for _name in [n for n in sys.modules if n == "nyxxworks" or n.startswith("nyxxworks.")]:
        del sys.modules[_name]

    from nyxxworks import web  # noqa: E402
    from nyxxworks.host import Host  # noqa: E402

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

        def models(self):
            try:
                from modules import sd_models
                return sorted((info.title for info in sd_models.checkpoints_list.values()), key=str.lower)
            except Exception:
                return []

        def loras(self):
            # The host's built-in Lora extension is the module `networks`; it is there once the
            # host has loaded its scripts. Without it there are simply no names to offer.
            networks = sys.modules.get("networks")
            try:
                return sorted(networks.available_networks.keys(), key=str.lower) if networks else []
            except Exception:
                return []

        def upscalers(self):
            try:
                return [upscaler.name for upscaler in shared.sd_upscalers if upscaler.name != "None"]
            except Exception:
                return []

        def _pass(self, p, request, job):
            """Run one model pass and say (processed, interrupted). It waits its turn in the
            host's queue like a generation of the host's own page would; the caller holds no lock."""
            from modules.call_queue import queue_lock

            with queue_lock:
                if request.get("scheduler"):
                    p.scheduler = request["scheduler"]
                if request.get("model") and request["model"] != self.model():
                    # The checkpoint is changed for good, as picking it on the host page would:
                    # changing it back after every picture would load it twice per picture.
                    p.override_settings = {"sd_model_checkpoint": request["model"]}
                    p.override_settings_restore_afterwards = False
                # The scripts of the host page (ADetailer, style pickers, letterers) take no
                # part: NyxxWorks does those things at its own stations. reForge reads
                # p.scripts, so it gets a runner with nothing in it rather than None.
                p.scripts = scripts.ScriptRunner()
                p.script_args = []
                shared.state.begin(job=job)
                try:
                    processed = processing.process_images(p)
                    interrupted = bool(getattr(shared.state, "interrupted", False))
                finally:
                    shared.state.end()
                    p.close()
            return processed, interrupted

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
                processed, interrupted = self._pass(p, request, "nyxxworks")
                if interrupted or stopped():
                    return  # a picture given up half-way is not a picture
                if not processed.images:
                    raise RuntimeError("The model pass gave no image.")
                infotext = processed.infotexts[0] if getattr(processed, "infotexts", None) else ""
                params["model"] = self.model()
                on_image(processed.images[0], params, infotext)

        def finish(self, image, params, how):
            """Enlarge the picture with the chosen upscaler, then image to image over the whole
            of it with the prompt and settings it was made with."""
            from modules import images

            width = max(64, int(round(image.width * how["scale"] / 8.0)) * 8)
            height = max(64, int(round(image.height * how["scale"] / 8.0)) * 8)
            enlarged = images.resize_image(0, image, width, height, upscaler_name=how.get("upscaler") or None)
            seed = params.get("seed")
            p = processing.StableDiffusionProcessingImg2Img(
                sd_model=shared.sd_model,
                outpath_samples=shared.opts.outdir_samples or shared.opts.outdir_img2img_samples,
                prompt=str(params.get("prompt") or ""),
                negative_prompt=str(params.get("negative") or ""),
                init_images=[enlarged],
                resize_mode=0,
                denoising_strength=float(how["denoise"]),
                seed=int(seed) if isinstance(seed, int) and seed >= 0 else -1,
                steps=int(params.get("steps") or 25),
                cfg_scale=float(params.get("cfg") or 5.0),
                sampler_name=str(params.get("sampler") or "Euler a"),
                width=width,
                height=height,
                batch_size=1,
                n_iter=1,
                do_not_save_samples=True,
                do_not_save_grid=True,
            )
            # The checkpoint stays the one that is loaded: the name a picture carries is the
            # host's own wording of it, not always one the host can load by.
            processed, _ = self._pass(p, {"scheduler": params.get("scheduler")}, "nyxxworks finish")
            if not processed.images:
                raise RuntimeError("The model pass gave no image.")
            infotext = processed.infotexts[0] if getattr(processed, "infotexts", None) else ""
            return processed.images[0], infotext

        def progress(self):
            state = shared.state
            steps = getattr(state, "sampling_steps", 0) or 0
            return min(1.0, getattr(state, "sampling_step", 0) / float(steps)) if steps else 0.0

        def interrupt(self):
            shared.state.interrupt()

    def _register(_demo, app):
        try:
            web.register(app, WebUIHost())
        except Exception:
            traceback.print_exc()
            print("NyxxWorks: could not add its routes; the host goes on without it.", file=sys.stderr)

    script_callbacks.on_app_started(_register)
except Exception:
    traceback.print_exc()
    print("NyxxWorks: did not load; the host goes on without it.", file=sys.stderr)
