#!/bin/sh
# NyxDiffusion on its own, with ComfyUI as the engine. See nyxdiffusion/standalone.py for the options.
here="$(cd "$(dirname "$0")" && pwd)"
if [ -n "$NYXDIFFUSION_COMFYUI" ] && [ -x "$NYXDIFFUSION_COMFYUI/venv/bin/python" ]; then exec "$NYXDIFFUSION_COMFYUI/venv/bin/python" "$here/nyxdiffusion/standalone.py" "$@"; fi
exec python3 "$here/nyxdiffusion/standalone.py" "$@"
