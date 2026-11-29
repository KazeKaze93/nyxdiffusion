# NyxxWorks

An interface for image generation built around the path of a picture, not around a prompt form: make a sheet, pick the best, finish only those, then fix and letter them. The whole path can be saved as a recipe.

For AUTOMATIC1111 / Forge / reForge and ComfyUI, from one repository.

> **Status: in development, one station of five.** Only the A1111 family is wired up, and the page has no design yet.

## What works: the Pick station

| | |
|---|---|
| **A sheet** | Prompt, negative, size, steps, CFG, sampler, schedule, seed and how many. The checkpoint can be the loaded one or another of the host's; a LoRA is found by typing a part of its name and added to the prompt as a tag. |
| **Picking** | Click or `Space` picks, `X` rejects, the arrows go from picture to picture. Picked pictures stay in the tray at the bottom, also after a restart. |
| **More like this** | `M` on a picture makes a sheet of pictures like it: the same seed with a variation seed for each. A slider says how different they may be. |
| **Looking closely** | `V` or a double click opens a picture large. The wheel zooms, a drag moves. `C` keeps the picture on the left, and the arrows then bring the others beside it: both always show the same spot at the same size. |
| **Finishing** | The picked pictures are enlarged with an upscaler of the host and gone over by the model, from the picture itself. A finished picture stands in the tray in place of its draft and opens beside it for comparing. |
| **Taking a picture in** | A PNG dropped on the page joins the library, and the settings it carries fill the form. |
| **The queue** | One job at a time, with progress and cancel. A cancelled job ends after the picture being made. |

Every picture is kept as a PNG with its generation parameters, in the form the A1111 family writes them.

Changing the checkpoint changes it for the host too, as picking it on the host page would.

## What is here

| Path | What it is |
|---|---|
| `nyxxworks/` | The core: the library of pictures on disk, the job queue, the host interface, the routes |
| `scripts/` | Entry for AUTOMATIC1111 / Forge / reForge: the host adapter |
| `javascript/` | The button on the host page that opens NyxxWorks |
| `ui/` | The page: React, Vite, TypeScript, Zustand, Tailwind |
| `tests/` | Tests of the core, plain Python |
| `SOURCES.md` | What was copied from which repository and commit |

## Running it

Put the folder into the host's `extensions/`, restart the host and open `/nyxxworks/ui` on the host's address, or press the `NyxxWorks` button on the host page.

Pictures, their index and the last settings are kept in `data/` inside the extension folder.

## Building the page

```
cd ui
npm install
npm run build
```

The build in `ui/dist` is committed, so the extension works without Node.

## Tests

```
python -m unittest discover tests
```

## License

AGPL-3.0, see [LICENSE](LICENSE).
