#!/bin/sh
# NyxxWorks on its own, with ComfyUI as the engine. See nyxxworks/standalone.py for the options.
here="$(cd "$(dirname "$0")" && pwd)"
if [ -n "$NYXXWORKS_COMFYUI" ] && [ -x "$NYXXWORKS_COMFYUI/venv/bin/python" ]; then exec "$NYXXWORKS_COMFYUI/venv/bin/python" "$here/nyxxworks/standalone.py" "$@"; fi
exec python3 "$here/nyxxworks/standalone.py" "$@"
