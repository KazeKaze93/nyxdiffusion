# NyxxWorks

An interface for image generation built around the path of a picture, not around a prompt form: make a sheet, pick the best, finish only those, then fix and letter them. The whole path can be saved as a recipe.

For AUTOMATIC1111 / Forge / reForge and ComfyUI, from one repository.

> **Status: early skeleton, not usable yet.** What exists: the page, a sheet of pictures made by the host, picking and rejecting, and a tray of picked pictures that survives a restart. Only the A1111 family is wired up.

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
