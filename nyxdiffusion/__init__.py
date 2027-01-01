"""NyxDiffusion: the core shared by both hosts. It imports no host module."""
import os

# Ultralytics, the detectors' library, sends statistics to Google and, at a picture it cannot open,
# installs packages by itself unless it is told not to before it is first loaded.
os.environ["YOLO_OFFLINE"] = "true"
os.environ["YOLO_AUTOINSTALL"] = "false"
# Nor do the others say anything of this computer: ONNX Runtime (its builds from the variable on;
# for the one of today see engine.quiet_onnx), Hugging Face's libraries, which read models from
# folders alone here, and whatever else keeps to DO_NOT_TRACK. What is started from here has them too.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["DO_NOT_TRACK"] = "1"
# A detector file is read as weights and known parts of a model: nothing in it is run.
os.environ["ULTRALYTICS_SAFE_LOAD"] = "true"
