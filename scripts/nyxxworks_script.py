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

        def generate(self, request, count, on_image, stopped):
            """Text to image with the loaded checkpoint, one picture at a time. Each waits its
            turn in the host's queue like a generation of the host's own page would."""
            from modules.call_queue import queue_lock

            for index in range(count):
                if stopped():
                    return
                seed = int(request["seed"]) + index
                with queue_lock:
                    p = processing.StableDiffusionProcessingTxt2Img(
                        sd_model=shared.sd_model,
                        outpath_samples=shared.opts.outdir_samples or shared.opts.outdir_txt2img_samples,
                        prompt=request["prompt"],
                        negative_prompt=request["negative"],
                        seed=seed,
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
                    if request.get("scheduler"):
                        p.scheduler = request["scheduler"]
                    # The scripts of the host page (ADetailer, style pickers, letterers) take no
                    # part: NyxxWorks does those things at its own stations. reForge reads
                    # p.scripts, so it gets a runner with nothing in it rather than None.
                    p.scripts = scripts.ScriptRunner()
                    p.script_args = []
                    shared.state.begin(job="nyxxworks")
                    try:
                        processed = processing.process_images(p)
                        interrupted = bool(getattr(shared.state, "interrupted", False))
                    finally:
                        shared.state.end()
                        p.close()
                if interrupted or stopped():
                    return  # a picture given up half-way is not a picture
                if not processed.images:
                    raise RuntimeError("The model pass gave no image.")
                infotext = processed.infotexts[0] if getattr(processed, "infotexts", None) else ""
                on_image(processed.images[0], dict(request, seed=seed, model=self.model()), infotext)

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
