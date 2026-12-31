"""NyxDiffusion: the core shared by both hosts. It imports no host module."""
import os

# Ultralytics, the detectors' library, sends statistics to Google and, at a picture it cannot open,
# installs packages by itself unless it is told not to before it is first loaded.
os.environ["YOLO_OFFLINE"] = "true"
os.environ["YOLO_AUTOINSTALL"] = "false"
# A detector file is read as weights and known parts of a model: nothing in it is run.
os.environ["ULTRALYTICS_SAFE_LOAD"] = "true"
