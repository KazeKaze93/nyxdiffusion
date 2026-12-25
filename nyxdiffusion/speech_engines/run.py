"""The process of a speech engine (nyxdiffusion/speech_apart.py starts it): run.py ENGINE FOLDER DEVICE [NATIVE],
NATIVE being what is known of the model, as JSON, for an engine that runs many.

It loads the engine's file beside it, says {"rate": n}, then answers each line of its input, a piece
of a text to say, with {"rate": n, "unended": false} or {"error": "..."}; the sound goes to the file
"out" as float32. It stands alone: nothing of the package nyxdiffusion is here, only the engine's packages and torch."""

import importlib.util
import json
import os
import queue
import sys
import threading
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))


def main(family, folder, device, native=""):
    # What the engine's libraries print must not get between the answers.
    answers = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)
    # Its input is read by a thread from a handle of its own: on Windows a library that asks about
    # the standard input while it is loaded would wait for that read, for ever.
    told = os.fdopen(os.dup(0), "rb")
    nothing = os.open(os.devnull, os.O_RDONLY)
    os.dup2(nothing, 0)
    asked = queue.Queue()

    def listen():
        for line in told:
            asked.put(line)
        os._exit(0)  # NyxDiffusion has ended, or has no more use for this

    threading.Thread(target=listen, daemon=True).start()

    def answer(what):
        answers.write(json.dumps(what) + "\n")
        answers.flush()

    def wrong(error):
        traceback.print_exc()
        text = " ".join(str(error).split()) or type(error).__name__
        if "out of memory" in text.lower():
            text = "Not enough video memory for this speech engine."
        answer({"error": text[:400]})

    try:
        spec = importlib.util.spec_from_file_location("nyxdiffusion_speech_engine", os.path.join(HERE, "engine_%s.py" % family))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        import numpy
        import torch

        engine = module.Engine(folder, device, json.loads(native)) if native else module.Engine(folder, device)
        answer({"rate": engine.rate})
    except BaseException as error:
        wrong(error)
        return 1
    while True:
        ask = json.loads(asked.get().decode("utf-8"))
        try:
            torch.manual_seed(ask["seed"])
            numpy.random.seed(ask["seed"])
            if ask.get("hear"):
                answer(engine.hear(ask))
                continue
            with torch.inference_mode():
                wave = engine.say(ask)
            numpy.asarray(wave, dtype=numpy.float32).reshape(-1).tofile(ask["out"])
            answer({"rate": engine.rate, "unended": bool(getattr(engine, "unended", False))})
        except Exception as error:
            wrong(error)


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:5]))
