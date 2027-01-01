# Development

## Building the page

```
cd ui
npm install
npm run build
```

The app and its installer take the page from `ui/dist` as it is, so build it before looking at a change and before `npx tauri build`. The copy in the repository is an old one and is not committed with changes: put it back with `git checkout -- ui/dist`. After a rebuild, reload the page in the app's window or the browser.

`npm run dev` serves the page with hot reload and passes `/nyxdiffusion` on to the engine at `http://127.0.0.1:8190` (see `ui/vite.config.ts`).

## The desktop app

```
cd app
npm install
npx tauri dev      # a debug window, the repository itself is its root
npx tauri build    # the installer, in app/src-tauri/target/release/bundle/nsis
```

On Linux (x64, glibc) the same `npx tauri build` makes an AppImage and a .deb in `bundle/appimage` and `bundle/deb`: `app/src-tauri/tauri.linux.conf.json` is merged over `tauri.conf.json` and ships `uv`, `python-linux.lock` and `python-cpu-linux.lock` in place of `uv.exe`, `python.lock` and `python-cpu.lock`. It needs Tauri's Linux packages (on Debian and Ubuntu `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`). What is shipped lies under `code/` there: without the `.exe` the program and the package's folder have one name, and the build puts both into `target/release`. A build that takes anything out of what is shipped wants `bundle/appimage/NyxDiffusion.AppDir` and `target/release/code` deleted first, or the old files stay in it. Tried in Ubuntu 26.04 under WSL 2 (first start, a picture on an NVIDIA card, a film, quitting and `kill -9`), not on a machine of its own. Without a signing key add `--config '{"bundle":{"createUpdaterArtifacts":false}}'`. There the root is `$XDG_DATA_HOME/NyxDiffusion` (`~/.local/share/NyxDiffusion`), as an AppImage and a .deb's folder cannot be written; each process of the engine starts in a process group of its own, which stopping the engine or quitting ends (SIGTERM, then SIGKILL 5 seconds later). If the app itself is killed, the kernel ends the engine (`PR_SET_PDEATHSIG`).

It needs Rust (stable, through rustup), git and, on Windows, WebView2, which Windows 11 has. A release carries `latest.json`, by which the app finds it: `node scripts/latest.mjs` in `app` writes it after the build, from the installers and their signatures and with the sha256 of the Python locks, so that the app can say before an update whether its first start downloads packages again. It has an entry for each package there is: `windows-x86_64`, `linux-x86_64` (the AppImage) and `linux-x86_64-deb`; an app installed from a .deb takes only the last, installs it through the package manager with the administrator's password, and refuses a release without it before anything is downloaded. What is new in a version is the message of its tag, in the languages of the program (see “A release”): the release build gets it in `NYXD_RELEASE_NOTES` and the app carries it, so that Settings › Updates shows it without a net; an app built without it says so and leads to the releases. Drawn are `###` headings, `- ` lists, bold, code and `https` links, anything else is shown as plain text. An update is tried from a server of one's own with `NYXD_UPDATE_URL` set to its `latest.json`; a release build takes only `https` there, unless it was built with `plugins.updater.dangerousInsecureTransportProtocol` in a configuration of its own (`--config`), which is never committed. Such a build gets another `productName`, `mainBinaryName`, `identifier` and `publisher` too, or it meets the installed program. The installer's own texts and what the uninstaller asks are in `app/src-tauri/nsis/hooks.nsh`. The installer leaves a file `install-unfinished` beside the program until its last file is there: the program that finds it says so at its start and offers to install again. The shell (`app/src-tauri`) is Rust: on the first start it asks for a folder of models and offers the one-time copies from a ComfyUI it finds, installs NyxDiffusion's own Python, starts the engine with that Python in a Windows job object (so the engine ends with the window), waits for `/nyxdiffusion/options`, then shows the page in its window.

The engine is `nyxdiffusion/engine.py`, a process of its own: it imports ComfyUI's core as a library from a pinned copy, loads only its built-in nodes and no node pack, serves the page and NyxDiffusion's routes on an aiohttp server of its own and runs each pass at once, with what ComfyUI's `main.py` and `execution.py` do about the graphics card's memory around it, so a seed gives the same pixels as in ComfyUI. Its arguments are in the docstring at the top of `engine.py`: `--core` (the copy of the core), `--models-dir` (a folder of models laid out as ComfyUI's `models`), `--models-root` (one laid out as Stability Matrix's), `--data` (the data folder), `--engine-dir` (the engine's own files), `--styles` (packs of cards put in by hand), `--style-grid` (the copy of the Style Grid's folder: a ComfyUI's, with the packs and thumbnails of a WebUI's beside them, whose thumbnails keep the WebUI's `webui/` and `styles/` keys), `--port` (8190 by default), `--listen` (127.0.0.1 by default; 0.0.0.0 for the network); anything after `--` goes to the core's own arguments (`--lowvram` and the like). The pin is `app/core.json` (tag and commit). `node app/scripts/core.mjs` clones it into `Engine/comfyui` when missing, refuses a copy at another commit or with changes, and copies it without `.git` and tests to `app/core` (git-ignored), which the build ships as `core/`; `npx tauri dev` and `npx tauri build` run it first. Cargo alone (`cargo clippy`, `cargo test`) needs `app/core` and `app/uv` too: run `node scripts/core.mjs` and `node scripts/uv.mjs` in `app` once after cloning. A debug window uses `Engine/comfyui`.

`nyxdiffusion/reforge_samplers.py` holds reForge's samplers and schedules the core has not; the engine adds them at its start (`install()`). The part below its line is made from reForge's files, not written by hand: to take a newer reForge, copy the same functions again from the files its docstring names, keep the changes it lists, update the commit there and in `SOURCES.md`, and check each one against reForge's own function on a test denoiser with the same seed (the numbers must be the same).

NyxDiffusion's own Python is made by `app/src-tauri/src/python.rs` in `Engine/python`: uv installs Python 3.12.12 into `interpreters`, makes `venv` and syncs it to the lock, keeping its downloads in `cache` so a stopped install goes on. When the lock changes a new venv is made beside it (`venv-new`) and takes its place whole (`venv/nyxdiffusion.lock` is the copy it was made from): if the packages do not arrive, the engine runs on the ones it had and the next start tries again. uv links the files of both from `cache`, so the second takes room only for what is new. The lock is `app/python/python.lock`, made from `app/python/requirements.in` by `node scripts/python-lock.mjs <python.exe>` with the versions of the Python the engine was tested on, so the pixels stay the same; run it after a change of either. The same run makes `app/python/python-linux.lock` at the versions of `python.lock` (Linux adds the CUDA wheels torch takes there and triton). It then makes `python-cpu.lock` and `python-cpu-linux.lock`, the same versions with torch for the processor; `node scripts/python-lock.mjs` without a Python makes only these three. uv for each system is pinned in `app/uv.json` under `platforms`: `node scripts/uv.mjs` fetches that release into `app/uv` (git-ignored) and checks its sha256, and `npx tauri dev` and `npx tauri build` run it first; its licenses are `app/uv-licenses`. The preprocessors of the ControlNet references come from `nyxdiffusion/preprocess` (copied from comfyui_controlnet_aux, see `SOURCES.md`): only those whose models are in `Engine/preprocessors` are offered (the first start copies them once from a ComfyUI's `comfyui_controlnet_aux/ckpts`), and nothing is downloaded. The first-start and error screens are plain HTML in `app/splash`. The icon is drawn once, in `app/src-tauri/icons/app-icon.svg`; after a change, `npx tauri icon src-tauri/icons/app-icon.svg -o <a temporary folder>` makes every size, and only the files already in `icons` are copied over (the app ships no Android, iOS or Store icons). The first-start screen draws the same mark in `app/splash/index.html`. Windows keeps old icons of a program in its icon cache, so a test install into a folder an older build used may show the old one on the taskbar and the shortcut. The page tells the shell which jobs are at work and whether work is unkept through the `page_state` command. The commands the page may call are listed in `app/src-tauri/engine-page.json`, given at the start for the port of the page alone.

The root is the folder of the program, or `NYXDIFFUSION_ROOT` when set; in a debug build the repository. Under it: `settings.toml`, `Library` (the data folder, with `styles` and `style_grid`; elsewhere when `library-place.json` says so, see `app/server/src/moving.rs`), `Engine` (the Python, the core's paths file, its output, input, temp and user folders under `comfy`, `preprocessors`, `textfix`, `gguf`, `turbo`, and `extra_model_paths.yaml`, a ComfyUI's own copied once on the first start, whose folders of models the engine reads too) and `Logs` (`shell.log`, `engine.log`, and `engine.1.log` to `engine.4.log`, the four runs before). To try the app without touching your own library, set `NYXDIFFUSION_ROOT` to an empty folder. To watch the window's page, set `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and open `http://127.0.0.1:9333`.

## Without the window

`python launch.py` in the root starts the server and the engine without the desktop window and prints the page's address (`http://127.0.0.1:8290/`) when both answer; Stability Matrix's package starts it so. The Python that runs it needs the packages of `app/python/python.lock`. The Rust server and the built page are not in the repository: the script fetches them from the release of its version, `NyxDiffusion_<version>_server_windows-x64.zip` or `..._linux-x64.tar.gz`, checks the file against `SHA256SUMS` and unpacks it into `Engine/server`. `node scripts/pack-server.mjs` in `app` makes that archive, from the same list of files as the installer and `nyxd-serve`; what has to be built before it stands at its top, and `python launch.py --from FILE` takes one that is on the disk. There is no updater in it: another version is another checkout.

## The page without the app

```
python -m nyxdiffusion [port] [data folder] [folder of card packs] [folder of models]
```

Starts the engine's aiohttp application with the fake host, which draws pictures instead of generating them: for working on the page and for trying the queue and the library with no model and no graphics card. The port is 8199 when none is given; the data folder is `data/` of the repository; a folder of models (`checkpoints/`, `loras/`, `embeddings/`) fills the model lists. It needs `aiohttp` and Pillow; the engine's own venv (`Engine/python/venv`) has them.

## Tests

```
python -m unittest discover tests
```

Plain Python against the core, with no model: the library, the queue, cards, axes, recipes, the routes' functions, detailing with a stub detector, the header reader.

In `ui/`:

```
npx tsc -b
node scripts/strings.mjs --check
npm run build
npx playwright test
```

In `app/src-tauri`:

```
cargo clippy --all-targets -- -D warnings
cargo test
```

### End-to-end

`npx playwright test` (or `npm run e2e`) drives the built page (`ui/dist`) in a real browser against the fake host: no model and no GPU. `e2e/serve.mjs` builds `nyxd-serve` (`app/server`, with cargo from `CARGO`, the PATH or `~/.cargo/bin`), starts `python -m nyxdiffusion` on port 7872 over a library and two small packs of cards made anew in `ui/e2e/.run` on every run, and `nyxd-serve` on port 7871 in front of it, as the app does. The first run builds the server and takes a few minutes. Set `NYXD_PYTHON` to a Python that has `aiohttp` and Pillow (the engine's own venv has them) when plain `python` does not. The browser is Edge on the machine (`channel: 'msedge'`); elsewhere set `NYXD_E2E_CHANNEL=chromium` after `npx playwright install chromium`.

The files run in the order of their names on one library: `01-smoke` goes once through every station from an empty library, `02-packs` checks the list of styles on Generate, `03-storage` fills the library past the 12 kept sheets and checks the warning, the deleting and `On disk`. A failure leaves a screenshot and a trace in `ui/test-results`: `npx playwright show-trace <trace.zip>`.

Not covered there: the shell's window and tray, the work of the real models, and `Open folder` (it would open a window on the machine).

### Speed
By hand before a release, on a computer with nothing else at work; the limits in the script are our own numbers with room. Part of the ordinary tests it is not: a busy moment would fail it.

```
python scripts/speed_make.py FOLDER 100000
(cd app/server && cargo build --release --locked --bins)
python scripts/speed_check.py FOLDER
python scripts/speed_check.py FOLDER --server OLD/nyxd-serve --code OLD
```

The last line measures another version on the same library: its `..._server_...` package, unpacked. On another computer compare two versions and leave the limits aside.

## A release

`.github/workflows/release.yml` makes one from a tag `v*` on `main`: it builds the packages (Windows Server 2025; Ubuntu 22.04, the oldest system the Linux ones are for), installs and starts each of them on machines without a graphics card, puts the Windows one over the last published version with a library in it, runs every test on Linux on that commit (`linux-check.yml`), and only when all of it is green signs them and leaves a **draft** of a release. A person looks at the draft and publishes it. The same run on a branch `ci/**`, or started by hand, is a rehearsal: it signs with a key made for the run, checks that wrong signatures are refused, and makes no draft.

1. Raise the version in every place `node app/scripts/versions.mjs` names, and merge.
2. Set the tag `v<version>` on that commit with the notes as its message, `git tag -a v<version> --cleanup=whitespace -F <file>` (without `--cleanup` git drops the headings), and push it. The notes are in English first, then in Russian after a line `<!-- ru -->` and in Chinese after a line `<!-- zh-CN -->`; `node app/scripts/notes.mjs <file>` says whether the file can be set (30,000 characters at most, since Windows gives the build the text in a variable). GitHub and `notes` of `latest.json`, which the versions before 0.2.1 show as it is, get the English alone; the others go into `notes_in`, and a program shows the one of its language, or English. The message is the only place the notes are written: the release, `latest.json` and the program itself, which has them compiled in to show them without a net, take them from there.
3. Let the job `sign` go on. The updater's key is a secret of the environment `release`, given to one step of that job, never to a build script.
4. Try the files of the draft, then publish. `.github/workflows/released.yml` then takes the release by the address the app asks and checks it.

A published release is never changed: a fault in it needs a higher version. The first try of an update over GitHub: publish as a prerelease, which no app is offered, and start the installed older version with `NYXD_UPDATE_URL` set to `https://github.com/KazeKaze93/nyxdiffusion/releases/download/v<version>/latest.json`.

The scripts of it are in `app/scripts`, each with a test in `tests/test_release_scripts.py`: `versions.mjs` (one version everywhere), `packages.mjs` (what is in a package), `smoke.mjs` (a package comes up, its page draws itself in the window, and no engine is left behind), `sign.sh`, `verify.mjs` (the app would take the signature), `notes.mjs` (the notes by language), `latest.mjs`, `gather.sh`, `released.mjs`, `over.mjs` (a new version over an older one: the library, the settings, and what the uninstaller leaves), `smoke-server.mjs` (the server's archive started by `launch.py`, its page looked at by `drawn.mjs` in a browser without a window). `app/appimage-tools.json` pins what Tauri packs an AppImage with, which it would download unchecked; `linuxdeploy-plugin-appimage` is built anew on the first of each month, and then the build stops until the new file is looked at and its sha256 written there: after the first of a month run a rehearsal before the tag. After an update of the Tauri CLI look whether it still asks for the same files.

`.github/workflows/linux-check.yml` runs the Rust, Python and page tests on Linux: as a part of `release.yml`, tag and rehearsal alike, or alone by hand. A test that failed for a reason outside the program: `Re-run failed jobs`; nothing goes on to `sign` past a red one.

The update an installed program makes itself is tried by hand, between `sign` and publishing: a program takes only packages signed with the real key, and a rehearsal is signed with one that is thrown away.

## Conventions

- Python 3.12: the code targets the Python of the engine's own venv (3.12.12).
- The core (`nyxdiffusion/`) imports nothing of ComfyUI at import time; only the modules the engine alone loads (`engine.py`, `comfy.py`, `reforge_samplers.py`, `preprocess/`) touch ComfyUI's core. What the engine can do is asked through `Host` (`nyxdiffusion/host.py`), so the tests and the fake host run without it.
- A route is a plain function that returns `(status, body)`, added to the table in `routes()`.
- Nothing is downloaded without the user's press (Catalog, the kits of models, the first models, updates). A model that is not on disk means the feature is not offered, and the page or the job says what is missing.
- Errors are sentences for the user, not codes.
- The page: colors only through the tokens of `ui/src/index.css`, both themes; controls from `ui/src/components/ui/` before new ones; no new runtime dependency without a reason written down. A button is one of seven kinds: main action, button, icon button (`button.tsx`), row (`row.tsx`), chip or filter (`chip.tsx`, `filter.tsx`), mode switch (`controls.tsx`), tile (`tile.tsx`). A list that grows to thousands of tiles keeps only those near the view in the page (`near.tsx`): what is asked of the whole list goes by its data, never by the elements in the page. Orange is for the main action alone, blue for what is picked or switched on. `npx vite build -c vite.sample.config.ts` in `ui/` makes a page of all of them in every state and both themes, `node_modules/.sample/index.html`.
- A style is known by its pack and its name together, never by its name alone.
- Every text the page shows goes through `t()` of `ui/src/lib/i18n.ts`, written whole in English: values as `{0}`, a word that goes by a number as `{0|picture|pictures}`, never English words glued on in code. After changing texts, `node scripts/strings.mjs` in `ui/` writes the template and says what each built-in translation lacks; `--missing ru` prints those texts to fill in.
- What the server says to the page is written as whole sentences, values through `%s` or `{}`, not glued from pieces: the page finds and translates them that way. After changing them, run `python scripts/server_strings.py`, then `node scripts/strings.mjs`. The desktop app's tray and dialog texts go through `words.tr("…")`, its setup page's through `data-t` and `T('…')`; `strings.mjs` reads those too.

## Copied code

`nyxdiffusion/tools/` holds copies of other repositories that are not edited here. To carry a fix over, copy the files again from the commit you want and update `SOURCES.md` in the same commit. What had to differ is kept outside the copies: addresses and settings files are set in `nyxdiffusion/web.py`, and the editors' bridges are rewritten in `ui/src/stations/*/bridge.ts`.

## Adding a model family

A family is one entry of `FAMILIES` in `nyxdiffusion/comfy.py`: the tensors that tell it (`tell`), the words its text encoder and VAE files are found by, the CLIP type, the settings its form starts with, and its schedule when it has one of its own. Optional keys: `lacks`, tensors whose presence says it is another family (Ming-Image is Z-Image's tensors without `cap_pad_token`); `named`, settings for a file by a word in its name (`turbo`); `flux_shift`, the max and base shift of a flow shifted by the picture's size (ModelSamplingFlux). Families are tried in the order of `FAMILIES`, so one told by fewer tensors goes after the one it could be taken for. A family that changes pictures as words say goes into `EDIT_FAMILIES`, one that takes parts of the frame into `REGION_FAMILIES`, one with a shift of its own into `SHIFTS`. `told_by()` reads only the header of the file. Add a test with a made-up header beside the ones in `tests/test_core.py`, and try a sheet, finishing and a repaint with a real model before listing the family in the README.

## Adding a video family

A video family is one entry of `FAMILIES` in `nyxdiffusion/video.py`: the graph it is made by (`graph`, a branch of `ComfyHost._made_video` in `nyxdiffusion/comfy.py`), the tensors that tell it (`tell`, `without`, and `channels` where the shape of a tensor tells families apart), whether it is a checkpoint, the words its text encoder and VAEs are found by, its frame grid, frames a second, sampler, CFG, shift, negative prompt and defaults. Take every number from ComfyUI's own template for the model. The user's own LoRAs go on through `_FilmLoras` in the same branch, and `LORA_LINES` names what they are made for, as `VIDEO_LINES` in `nyxdiffusion/model_index.py` and `app/server/src/models.rs` tells it of a file. Add a test with a made-up header in `tests/test_video.py`, and make a film from words, and from a picture where the family takes one, with a real model before listing it in the README.

## Screenshots

The screenshots in `docs/images/` are of the working page at 1600 by 960, dark theme, made with pictures that are fit to show anywhere and a small demonstration style pack. Keep to that when replacing one.
