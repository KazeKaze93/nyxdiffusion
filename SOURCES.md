# Sources

NyxxWorks takes code from the author's other tools by copying it. The original repositories are not changed and are not dependencies. This file says what came from where, so that a fix made there can be carried over by hand.

| Here | Taken from | Commit | What was changed |
|---|---|---|---|
| `LICENSE` | [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix) | `13a704d` | nothing |
| `ui/package.json`, `ui/package-lock.json`, `ui/vite.config.ts`, `ui/tailwind.config.js`, `ui/postcss.config.js`, `ui/tsconfig*.json`, `ui/index.html` | sd-anatomy-fix, `ui/` | `13a704d` | the package name, the page title, the dev proxy |
| `ui/src/index.css`, `ui/src/lib/utils.ts`, `ui/src/main.tsx`, `ui/src/components/ui/button.tsx` | sd-anatomy-fix, `ui/src/` | `13a704d` | nothing: the color tokens and the button are the shared base of the page |
| `nyxxworks/web.py`: `ui_html()` and the shape of `register()` | sd-anatomy-fix, `anatomy_fix/web.py` | `13a704d` | rewritten around the library and the queue |
| `scripts/nyxxworks_script.py`: the model pass under the host's queue lock with a script runner of its own | sd-anatomy-fix, `scripts/anatomy_fix_script.py` | `13a704d` | text to image instead of inpainting |

Rules for copies:

- A Python core is copied as a whole folder and not edited inside, so an update is a replacement of the folder.
- Everything copied lives under the name `nyxxworks`: package names, route prefixes, settings files and ComfyUI node names of the originals are not reused, so an installed original and NyxxWorks do not collide.
