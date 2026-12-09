"""The IP-Adapter for Anima models: nodes.py is a copy of ComfyUI-Anima_IP-Adapter that is not
edited here; see SOURCES.md. It runs inside ComfyUI only, so nothing is imported from here.

nodes.py reads the folder of its image encoder from this name. NyxDiffusion sets it to a folder
that is on disk before it asks for the adapter, and never asks for a download."""

SIGLIP2_DIR = ""
