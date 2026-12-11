# Development

## Building the page

```
cd ui
npm install
npm run build
```

The build in `ui/dist` is committed, so the extension works without Node. Rebuild and commit it together with the sources. After a rebuild, hard-refresh the browser page (Ctrl+F5).

`npm run dev` serves the page with hot reload and passes `/nyxdiffusion` on to a host at `http://127.0.0.1:7860` (see `ui/vite.config.ts`).

## The desktop app

```
cd app
npm install
npx tauri dev      # a debug window, the repository itself is its root
npx tauri build    # the installer, in app/src-tauri/target/release/bundle/nsis
```

On Linux (x64, glibc) the same `npx tauri build` makes an AppImage and a .deb in `bundle/appimage` and `bundle/deb`: `app/src-tauri/tauri.linux.conf.json` is merged over `tauri.conf.json` and ships `uv` and `python-linux.lock` in place of `uv.exe` and `python.lock`. It needs Tauri's Linux packages (on Debian and Ubuntu `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`). Not tried on a real machine yet. There the root is `$XDG_DATA_HOME/NyxDiffusion` (`~/.local/share/NyxDiffusion`), as an AppImage and a .deb's folder cannot be written; each process of the engine starts in a process group of its own, which stopping the engine or quitting ends (SIGTERM, then SIGKILL 5 seconds later). If the app itself is killed, the engine is not ended with it there, unlike the job object on Windows.

It needs Rust (stable, through rustup), git and, on Windows, WebView2, which Windows 11 has. The shell (`app/src-tauri`) is Rust: it finds or asks for a ComfyUI, starts the engine with that ComfyUI's Python in a Windows job object (so the engine ends with the window), waits for `/nyxdiffusion/options`, then shows the page in its window.

The engine is `nyxdiffusion/engine.py` unless `settings.toml` says `[engine] kind = "comfyui"`, which starts `nyxdiffusion/standalone.py` (ComfyUI itself, with NyxDiffusion's page in place of its own) as before. `engine.py` is a process of its own: it imports ComfyUI's core as a library from a pinned copy, loads only its built-in nodes and no node pack, serves the page and NyxDiffusion's routes on an aiohttp server of its own and runs each pass at once (`ComfyHost(direct=True)`), with what ComfyUI's `main.py` and `execution.py` do about the graphics card's memory around it, so a seed gives the same pixels as in ComfyUI. The pin is `app/core.json` (tag and commit). `node app/scripts/core.mjs` clones it into `Engine/comfyui` when missing, refuses a copy at another commit or with changes, and copies it without `.git` and tests to `app/core` (git-ignored), which the build ships as `core/`; `npx tauri dev` and `npx tauri build` run it first. Cargo alone (`cargo clippy`, `cargo test`) needs `app/core` and `app/uv` too: run `node scripts/core.mjs` and `node scripts/uv.mjs` in `app` once after cloning. A debug window uses `Engine/comfyui`.

`nyxdiffusion/reforge_samplers.py` holds reForge's samplers and schedules the core has not; the engine adds them at its start (`install()`). The part below its line is made from reForge's files, not written by hand: to take a newer reForge, copy the same functions again from the files its docstring names, keep the changes it lists, update the commit there and in `SOURCES.md`, and check each one against reForge's own function on a test denoiser with the same seed (the numbers must be the same).

NyxDiffusion's own Python (`[engine] python = "own"`, the default of a new `settings.toml`) is made by `app/src-tauri/src/python.rs` in `Engine/python`: uv installs Python 3.12.12 into `interpreters`, makes `venv` and syncs it to the lock, keeping its downloads in `cache` so a stopped install goes on. The venv is made again when the lock changes (`venv/nyxdiffusion.lock` is the copy it was made from). The lock is `app/python/python.lock`, made from `app/python/requirements.in` by `node scripts/python-lock.mjs <python.exe>` with the versions of the Python the engine was tested on, so the pixels stay the same; run it after a change of either. The same run makes `app/python/python-linux.lock` at the versions of `python.lock` (Linux adds the CUDA wheels torch takes there and triton); `node scripts/python-lock.mjs` without a Python makes only that one. uv for each system is pinned in `app/uv.json` under `platforms`. uv is pinned in `app/uv.json`: `node scripts/uv.mjs` fetches that release into `app/uv` (git-ignored) and checks its sha256, and `npx tauri dev` and `npx tauri build` run it first; its licenses are `app/uv-licenses`. The preprocessors of the ControlNet references come from `nyxdiffusion/preprocess` (copied from comfyui_controlnet_aux, see `SOURCES.md`): only those whose models are already in that ComfyUI's `custom_nodes/comfyui_controlnet_aux/ckpts` are offered, and nothing is downloaded. The first-start and error screens are plain HTML in `app/splash`. The icon is drawn once, in `app/src-tauri/icons/app-icon.svg`; after a change, `npx tauri icon src-tauri/icons/app-icon.svg -o <a temporary folder>` makes every size, and only the files already in `icons` are copied over (the app ships no Android, iOS or Store icons). The first-start screen draws the same mark in `app/splash/index.html`. Windows keeps old icons of a program in its icon cache, so a test install into a folder an older build used may show the old one on the taskbar and the shortcut. The page tells the shell whether a job runs or work is unkept through the `page_state` command, the only command the engine's address may call (`app/src-tauri/capabilities/engine-page.json`).

The root is the folder of the program, or `NYXDIFFUSION_ROOT` when set; in a debug build the repository. Under it: `settings.toml`, `Library`, `Engine` (the paths files, a `nodes` folder linked to the code, ComfyUI's own output, input, temp and user folders) and `Logs` (`shell.log`, `engine.log`, `engine.previous.log`). To watch the window's page, set `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and open `http://127.0.0.1:9333`.

## The page without a host

```
python -m nyxdiffusion [port] [data folder] [folder of card packs]
```

Starts a small server with the fake host, which draws pictures instead of generating them: for working on the page and for trying the queue and the library with no model loaded. The port is 8199 when none is given. It needs `fastapi` and `uvicorn`; the venv of any A1111-family host has them.

## Tests

```
python -m unittest discover tests
```

Plain Python against the core, with no host and no model: the library, the queue, cards, axes, recipes, the routes' functions, detailing with a stub detector, the header reader.

### End-to-end

```
cd ui
npm run build
npm run e2e
```

Playwright drives the built page (`ui/dist`) in a real browser against the fake host: no model and no GPU. `e2e/serve.mjs` starts `python -m nyxdiffusion` on port 7871 over a library and two small packs of cards made anew in `ui/e2e/.run` on every run. Set `NYXD_PYTHON` to a Python that has `fastapi`, `uvicorn` and Pillow (the venv of an A1111-family host has them) when plain `python` does not. The browser is Edge on the machine (`channel: 'msedge'`); elsewhere set `NYXD_E2E_CHANNEL=chromium` after `npx playwright install chromium`.

The files run in the order of their names on one library: `01-smoke` goes once through every station from an empty library, `02-packs` checks the pack list on Compose, `03-storage` fills the library past the 12 kept sheets and checks the warning, the deleting and `On disk`. A failure leaves a screenshot and a trace in `ui/test-results`: `npx playwright show-trace <trace.zip>`.

Not covered there: the layer over the host's own page and the host's buttons (they need the host's page), the work of the real models, and `Open folder` (it would open a window on the machine).

## Trying it on real hosts without touching your own library

Set `NYXDIFFUSION_DATA` to an empty folder before starting the host: pictures, the index and the settings then go there instead of into `data/`.

- A1111 family: the page is also served with `--nowebui`, so a second instance on another port (`--port 7861`) with copies of the settings files (`--ui-settings-file`, `--ui-config-file`) leaves the first one alone.
- ComfyUI: `--base-directory <an empty folder>` with NyxDiffusion copied into its `custom_nodes`, and `--extra-model-paths-config` pointing at the models, gives an instance with nothing but NyxDiffusion in it.

## Conventions

- Python 3.9: `typing.Dict` / `List` / `Optional`, no `X | Y`, no `match`.
- The core (`nyxdiffusion/`) imports no host module at import time. What a host can do is asked through `Host` (`nyxdiffusion/host.py`), never by importing the host from the core.
- A route is a plain function that returns `(status, body)`, added to the table in `routes()`. It then exists on both hosts.
- Host page scripts of the A1111 family (`javascript/`) are ES5-style: no arrow functions, no template literals.
- Nothing is downloaded at run time. A model that is not on disk means the feature is not offered, and the page or the job says what is missing.
- Errors are sentences for the user, not codes.
- The page: colors only through the tokens of `ui/src/index.css`, both themes; controls from `ui/src/components/ui/` before new ones; no new runtime dependency without a reason written down.
- A style is known by its pack and its name together, never by its name alone.
- Every text the page shows goes through `t()` of `ui/src/lib/i18n.ts`, written whole in English: values as `{0}`, a word that goes by a number as `{0|picture|pictures}`, never English words glued on in code. After changing texts, `node scripts/strings.mjs` in `ui/` writes the template and says what each built-in translation lacks; `--missing ru` prints those texts to fill in.
- What the server says to the page is written as whole sentences, values through `%s` or `{}`, not glued from pieces: the page finds and translates them that way. After changing them, run `python scripts/server_strings.py`, then `node scripts/strings.mjs`. The desktop app's tray and dialog texts go through `words.tr("…")`, its setup page's through `data-t` and `T('…')`; `strings.mjs` reads those too.

## Copied code

`nyxdiffusion/tools/` holds copies of other repositories that are not edited here. To carry a fix over, copy the files again from the commit you want and update `SOURCES.md` in the same commit. What had to differ is kept outside the copies: addresses and settings files are set in `nyxdiffusion/web.py`, and the editors' bridges are rewritten in `ui/src/stations/*/bridge.ts`.

## Adding a model family in ComfyUI

A family is one entry of `FAMILIES` in `nyxdiffusion/comfy.py`: the tensors that tell it (`tell`), the words its text encoder and VAE files are found by, the CLIP type, the settings its form starts with, and its schedule when it has one of its own. `told_by()` reads only the header of the file. Add a test with a made-up header beside the ones in `tests/test_core.py`, and try a sheet, finishing and a repaint with a real model before listing the family in the README.

## Adding a video family

A video family is one entry of `FAMILIES` in `nyxdiffusion/video.py`: the graph it is made by (`graph`, a branch of `ComfyHost._made_video` in `nyxdiffusion/comfy.py`), the tensors that tell it (`tell`, `without`, and `channels` where the shape of a tensor tells families apart), whether it is a checkpoint, the words its text encoder and VAEs are found by, its frame grid, frames a second, sampler, CFG, shift, negative prompt and defaults. Take every number from ComfyUI's own template for the model. Add a test with a made-up header in `tests/test_video.py`, and make a film from words, and from a picture where the family takes one, with a real model before listing it in the README.

## Screenshots

The screenshots in `docs/images/` are of the working page at 1600 by 1000, dark theme, made with pictures that are fit to show anywhere and a small demonstration pack of cards. Keep to that when replacing one.
