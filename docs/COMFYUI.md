# ComfyUI in full

The short version is in the [README](../README.md#comfyui). This page has the rest.

## What NyxDiffusion is there

A page served at `/nyxdiffusion/ui` on ComfyUI's address. It adds no nodes for workflows. `Open NyxDiffusion` in the `Extensions` menu and in the command search shows it over the graph in the same browser tab; `← comfyui` at its far left hides it, and the graph is as you left it. While NyxDiffusion is shown it has the keys, so Delete or Ctrl+Z never reach the graph under it. The page also works opened on its own.

A pass of NyxDiffusion waits its turn in ComfyUI's own queue, as one node, `NyxDiffusion (internal)`. So a NyxDiffusion job and a workflow of yours never run at once, and ComfyUI's own stop button stops a NyxDiffusion pass too.

The checkpoint "loaded now" is the one NyxDiffusion used last.

## Models

**Checkpoints** of ComfyUI's `checkpoints` folders: SD and SDXL, loaded whole.

**Models loaded in parts.** Such a model is a file of the `diffusion_models` folders. Its family is told by the header of the file (which tensors it has, and of what size), not by its name. Beside it NyxDiffusion loads a text encoder and a VAE, as ComfyUI's own workflow for that family does; without one of them the job says which is missing.

| Family | Text encoder (`text_encoders`) | VAE (`vae`) | The form starts with |
|---|---|---|---|
| Anima | `qwen_3_06b...` | `qwen_image_vae...` | 30 steps, CFG 4.5, `euler`, `simple` |
| Z-Image | `qwen_3_4b...` | `ae` | 25 steps, CFG 4, `res_multistep`, `simple`; a file with `turbo` in its name: 8 steps, CFG 1 |
| FLUX.2 klein 4B | `qwen_3_4b...` | `flux2-vae...` | 4 steps, CFG 1, `euler`; a file with `base` in its name: 20 steps, CFG 5 |

- All of them at 1024 by 1024.
- FLUX.2 has a schedule of its own, set by the size of the picture, so the scheduler of the form is not used with it.
- When such a model is picked, the form takes these values; when a checkpoint is picked after it, the usual ones come back.
- Not put together: FLUX.2 klein 9B and FLUX.2 dev (other text encoders), FLUX.1, Lumina Image 2.0, Qwen Image. They are not listed. Video models (MiniMax H3, Wan 2.1 text to video, Wan 2.2 5B, LTX-Video 0.9.x) are on the Video station.

**GGUF models.** A model of these families may also be a `.gguf` file in the `diffusion_models` folders (quantized: Q8_0, Q4_K and the like). Its family is told by the header of the file in the same way, and its text encoder and VAE are the same files. It is loaded by city96's ComfyUI-GGUF:
- in ComfyUI, the copy installed there; without one the form says the GGUF models found can be used once ComfyUI-GGUF is installed;
- on the app's engine, ComfyUI's copy when the ComfyUI it was given has one; else the form offers to install the loader (about 1 MB: the `gguf` package and ComfyUI-GGUF at a fixed commit, into the engine folder's `gguf`), and the GGUF models join the list once it is there.

## What was tried

- With each family: a sheet, the same seed giving the same picture, finishing to 1536 by 1536, the details of a face and hands, repainting a spot.
- A sheet picture took about 3 seconds with FLUX.2 klein 4B, 6 with Z-Image Turbo and 12 to 17 with Anima.
- A LoRA of the Anima family by a `<lora:...>` tag worked. LoRAs made for SDXL do nothing with the other families.
- The base (not distilled) Z-Image and FLUX.2 klein models were not tried: only Z-Image Turbo and the distilled klein 4B.
- FLUX.2 klein 4B as GGUF Q8_0 (4.3 GB) against the same model in bf16 (7.8 GB), the same seeds at 1024 by 1024: a mean difference of 1.1 to 1.3 of 255, the same pictures. A sheet of two took 7.6 seconds against 5.1: a GGUF model is smaller on disk and in memory, not faster.
- With any of the three families the Guide of the anatomy tool has no ControlNet to follow.
- In a ComfyUI with fifteen node packs installed, the Impact Pack, rgthree, KJNodes and the ComfyUI builds of Style Grid, sd-anatomy-fix, sd-text-fix and sd-comic-lettering among them: all of them loaded, and NyxDiffusion and its copies of those tools worked beside the originals.

Reference pictures in ComfyUI are in [REFERENCES.md](REFERENCES.md).

## How passes are run

- `<lora:name:weight>` tags in a prompt are taken out and the LoRAs loaded, since ComfyUI does not read such tags.
- A pass over an existing picture (finishing, the tools of Fix) runs the share of the steps that its strength is, as on the A1111 family: 25 steps at strength 0.4 are 10 steps. ComfyUI's own nodes would run all 25.
- The tools of Fix repaint a spot as the A1111 family's "only masked" does: a square around it, enlarged, repainted and put back, so nothing outside the spot changes. The anatomy tool's Guide and the text tool's guide by the letters' edges use the ControlNet models of ComfyUI's `controlnet` folders; the anatomy tool's soft edges use ComfyUI's Differential Diffusion.
- Repaint uses the checkpoint the picture was made with. Anatomy and Text use the one NyxDiffusion used last; after ComfyUI is restarted that is the first one in the list, until a sheet is made.

## Packs of cards

Taken from the ComfyUI Style Grid (`sd-comfyui-style-organizer`), when it is installed: from `style_grid` in ComfyUI's user folder, where it keeps them, and from `styles/` of NyxDiffusion. Without it, only from `styles/`.

## Detectors for details

The `ultralytics` folders (`bbox`, `segm`) of ComfyUI, also those an `extra_model_paths.yaml` names. `ultralytics` itself comes with the Impact Pack.
