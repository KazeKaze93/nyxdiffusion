# Architecture

NyxDiffusion is a desktop app. A shell written in Rust (Tauri) owns the window, the tray and the first start; its own server (Rust, axum) serves the page and passes every route it does not answer itself on to NyxDiffusion's engine, a Python process that loads a pinned copy of ComfyUI's core as a library; the page is a React app shown in the shell's window.

**Names in the code and on the page.** The code, the routes and the records keep older names than the page shows, so that kept libraries and recipes stay readable:

| In the code | On the page |
|---|---|
| sheet | a batch of `Generate` |
| card, pack of cards | a style, a style pack |
| reference card | a reference image |
| guide, control | a ControlNet unit |
| finish | `Hires fix` with its details |
| compose, pick | the station `Generate`: its styles and its results |
| compare, matrix, axes | `X/Y/Z plot` |
| repaint, redraw, extend | `Inpaint`, `img2img`, `Outpaint` in `Fix` |
| setup | a layout of the page |

## Layers

```mermaid
flowchart LR
  subgraph app["The desktop app (Rust)"]
    shell["Shell<br/>window, tray, first start<br/>app/src-tauri"]
    server["Server<br/>routes, job queue<br/>127.0.0.1:8190<br/>app/server"]
  end
  page["Page<br/>React<br/>ui"]
  subgraph worker["The engine (a Python process of its own)"]
    core["Core<br/>runs the jobs, its routes<br/>nyxdiffusion"]
    host["ComfyHost<br/>comfy.py"]
    comfy["ComfyUI's core<br/>a pinned copy, no node packs"]
  end
  library[("Library<br/>library.db, images")]
  models[("Your models")]
  shell -- "shows" --> page
  shell -- "starts and stops" --> core
  page -- "every request" --> server
  server -- "what needs a model" --> core
  core --> host --> comfy
  server <--> library
  core <--> library
  comfy -- "reads" --> models
```

| Layer | Where | What it is |
|---|---|---|
| Shell | `app/src-tauri` | Rust, Tauri. The window, the tray, the first-start questions, the one-time copies from a ComfyUI, installing the own Python, starting and stopping the engine. Its first-start and error screens are plain HTML in `app/splash` |
| Server | `app/server` | Rust, axum, the crate `nyxd-server`, run inside the shell. Serves the page, its files, the themes and the translations, and answers most routes itself (the library, cards, setups, recipes, models, the job line, Adjust, pictures and sounds taken in, collages, mock-ups, character sheets, QR codes, export, Fix's Frame, Pixel, Colour, Light, Warp and Motion, the film editor and loops, wallpapers, add-ons, Civitai, Hugging Face, fonts, HDRIs, Openverse and the tag refresh; see below); the routes that still need the engine go on to it, and while no engine runs those answer 503. It answers only this computer's own page (the `Host` and `Origin` of each request are checked) and gives the engine a key for each run, without which the engine refuses a request. `nyxd-serve` runs it alone, in front of an engine started by hand (the e2e tests do) |
| Engine | `nyxdiffusion/engine.py` | A Python process of its own: imports ComfyUI's core from the pinned copy, loads only its built-in nodes and no node pack, and answers NyxDiffusion's other routes on an aiohttp server at a private port |
| Engine host | `nyxdiffusion/comfy.py` | `ComfyHost`: what the core of NyxDiffusion asks of the engine, answered with the same calls ComfyUI's own nodes make |
| Other models | `nyxdiffusion/others.py` | A picture model no family of the program is of: ComfyUI's `supported_models` and its loader of text encoders are asked on the headers of the files alone, on the `meta` device, which model it is, what reads its prompt and which VAE it wants |
| Core | `nyxdiffusion/` | The library of pictures, the job queue, cards, axes, recipes, reference cards, detailing, the routes. Python 3.12; imports nothing of ComfyUI at import time, so the tests and the fake host run without it |
| Host interface | `nyxdiffusion/host.py` | `Host`: what the core asks of the program that makes the pictures. `FakeHost` draws pictures instead of generating them, for the tests and for working on the page |
| Tools | `nyxdiffusion/tools/` | Copies of the author's other tools and of third-party code, not edited here: `anatomy`, `textfix`, `lettering`, `stylegrid`, `animaip`. See `SOURCES.md` |
| Preprocessors | `nyxdiffusion/preprocess/` | The ControlNet preprocessors the engine has, copied from `comfyui_controlnet_aux`, with their downloading turned off |
| Page | `ui/` | React, Vite, TypeScript, Zustand, Tailwind. Built into `ui/dist`; the copy in the repository is an old one, see [DEVELOPMENT.md](DEVELOPMENT.md) |

The page is served by the shell's server at `http://127.0.0.1:8190/` (the port is in `settings.toml`; a taken one is replaced by a free one for that run). The engine listens on a free port of its own, known only to the server; the shell shows the page in its window once the engine's `/nyxdiffusion/options` answers.

## The shell

| Module | What it holds |
|---|---|
| `main.rs` | The window, the log window (the app's own page at `#log` or `#report`), the tray menu, the commands the setup page calls, quitting |
| `places.rs` | Where everything is: the code (the install folder, or the repository in a debug build) and the root (beside the program on Windows, `$XDG_DATA_HOME/NyxDiffusion` on Linux, or `NYXDIFFUSION_ROOT`) with `Library`, `Engine`, `Logs` and `settings.toml`. The library is where `library-place.json` of the root says, else in `Library` |
| `library.rs` | The library moved to another folder (`nyxd_server::moving`), or gone from its place. The move is made at a start: the page asks (`library_move`), the wish is kept in `library-move.json` and the app starts anew; that run starts neither the server nor the engine, only the app's own page at `#library`, copies, compares every file by sha256, replaces `library-place.json` in one rename (the switch) and starts anew as usual. Broken off before the rename, the old library is in use and whole. The old copy goes only by `library_remove_old`: the files listed in `library-moved.json` that are as they were copied. `library_open` puts another library in place of the one in use, which is kept in `library-place.before.json` and offered again. A wish of a library that is not in use any more is dropped, and the half-made copy it left is named in Settings |
| `settings.rs` | `settings.toml`: the port, what the engine runs on (`device`: `auto` or `processor`) and the folder of models with its layout (Stability Matrix's or ComfyUI's). A settings file of an earlier version that named a ComfyUI install is migrated: that install's `models` becomes the folder of models |
| `detect.rs` | What is already on the machine: folders of models laid out as Stability Matrix's, ComfyUI's or a WebUI's (its folder names are those of the server's `transfer.rs`, written for the engine into `Engine/webui_paths.yaml`), the folder made for somebody who has none (`Models` beside `Library`), ComfyUI installs (whose preprocessor models, text tool models and Style Grid packs are copied once into `Engine/preprocessors`, `Engine/textfix` and `Library/style_grid`, and whose `extra_model_paths.yaml` is copied to `Engine/extra_model_paths.yaml`, read by the engine too), and the data of NyxxWorks, the earlier name |
| `python.rs` | NyxDiffusion's own Python in `Engine/python`, installed by uv from `app/python/python.lock`, or from `python-cpu.lock` (torch for the processor) where `Settings::on_processor` says so: no NVIDIA card, or `[engine] device = "processor"`. The engine is then given `-- --cpu --use-pytorch-cross-attention` |
| `gpu.rs` | The graphics cards by maker and memory, without starting a program: DXGI on Windows (by hand: windows-sys has no COM), `/sys/class/drm` on Linux, `nvidia-smi` when neither finds an NVIDIA card. The setup says whether the engine runs on a card or on the processor, names the other cards when there is no NVIDIA one, and warns of an NVIDIA card under 6 GB |
| `engine.rs` | Starting the engine with that Python and its arguments, its log in `Logs/engine.log` (the four runs before kept as `engine.1.log` to `engine.4.log`), noticing when it stops: after it was ready it is started again up to three times, after 2, 8 and 30 s (a run of ten minutes counts anew); one that stops while starting is not |
| `job.rs` | The engine's processes in one Windows job object, or in process groups elsewhere, so they end with the app; on Linux the engine and the install are also told to end when the app is killed (`PR_SET_PDEATHSIG`) |
| `report.rs` | The report of a problem for a GitHub issue: the app, the system, the graphics card, the own Python, the engine's last lines, the user's name taken out of paths, and the issue's address |
| `history.rs` | The window never walks back to the start page it left: Back (the side button of the mouse, `Alt+Left`) does nothing there |
| `words.rs` | The tray's and the dialogs' texts in the chosen language, read with the server's `locales` module |

The engine is started as `python nyxdiffusion/engine.py --core <core> --data Library --engine-dir Engine --models-root|--models-dir <models> [--model-folders Engine/webui_paths.yaml] --styles Library/styles --style-grid Library/style_grid --uv <uv> --port <free port>`; the arguments are in the docstring at the top of `engine.py`. Variables of a Python or a uv installed elsewhere (`PYTHONPATH`, `PYTHONHOME`, `UV_*`, `VIRTUAL_ENV`, ...) are taken out of its environment and of uv's, so neither loads or installs anything from outside NyxDiffusion.

## The core

| Module | What it holds |
|---|---|
| `library.py` | Every picture as a record in one index file and a PNG beside it, with a small JPEG for the sheet. Sheets, picks, rejections, the tray |
| `jobs.py` | The queue: one job at a time on the graphics card, progress, cancel |
| `cards.py` | Styles CSV packs read as cards; the prompt put together by Style Grid's rules |
| `axes.py` | Sheets varied along one, two or three axes |
| `recipes.py` | Recipes as plain JSON files |
| `references.py` | Reference cards |
| `detail.py` | Going over faces, hands and parts after finishing |
| `flux1.py`, `flux3.py`, `ideogram.py`, `krea_guide.py` | What single families need beside their entry in `comfy.FAMILIES`: files told apart, LoRAs under the names ComfyUI reads, the captions of Ideogram 4 |
| `video.py`, `audio.py`, `mesh.py` | A request of the Video, Audio and 3D stations made the way ComfyUI's own workflow for the model makes it. `speech_cpp.py` has the speech models that audio.cpp runs, `speech_apart.py` those that run in a process of their own |
| `prompt_syntax.py`, `a1111_noise.py` | A prompt read as A1111, Forge and reForge read it; noise drawn as they draw it |
| `sampling.py`, `regions.py`, `controls.py` | Sampling options, regions with words of their own, ControlNet units |
| `lora_names.py`, `lora_blocks.py`, `lora_steps.py`, `lora_scale.py`, `lora_halves.py`, `anima_blocks.py` | LoRAs: what each is called by, blocks, weights over the steps, a strength kept in the header, files that change one layer twice under two names, those of Anima 2B on 2.9B |
| `gguf_models.py`, `gguf_weights.py` | GGUF models: told by their header, and kept unpacked on the card while they fit |
| `merging.py`, `turbo.py` | The Merge station; the UNet of a checkpoint built into a TensorRT engine |
| `stages.py`, `live.py` | What the job at work is doing, for the page to say; the picture of each step |
| `what_model.py` | What a model file is, by its header: the folder it belongs in, and whether this engine runs it |
| `shared.py` | `Guard`: one index file read again when another process has changed it; reading the header of a `.safetensors` file |
| `web.py` | `Works`, whose `answer_*` functions are everything a route does, and `routes()`, the route table free of any web framework |

`web.py` gives each route as `(method, path, kind, handler)`. `add_aiohttp()` serves that table, and `register_aiohttp()` puts the whole of NyxDiffusion, its tools included, onto the engine's server. A handler is a plain function that returns `(status, body)`, so the tests call it directly.

## What a host gives

One object with these methods (`nyxdiffusion/host.py`); the engine's is `ComfyHost`:

| Method | What it answers |
|---|---|
| `model()`, `models()`, `loras()`, `samplers()`, `schedulers()`, `upscalers()` | What there is |
| `model_defaults()` | Settings a model starts the form with (models loaded in parts) |
| `detectors()` | The detector files for detailing |
| `style_files()` | Where packs of cards are |
| `references(model)` | Which kinds of reference can be followed with that model, and with what |
| `generate(request, count, on_image, stopped)` | Make the pictures of a sheet |
| `finish(image, params, how)` | Enlarge a picture and go over it |
| `repaint(image, mask, params, how)` | Repaint a spot, nothing outside it |
| `progress()`, `interrupt()` | How far the pass is; stop it |
| `anatomy()`, `text()` | The host objects the copied tools ask for |

## How a job travels

```mermaid
sequenceDiagram
  participant P as Page
  participant S as Server (Rust)
  participant W as Engine (Python)
  participant H as ComfyHost
  participant L as Library
  P->>S: POST /nyxdiffusion/sheet
  S->>W: passed on, with the key of this run
  W->>L: a record for the batch
  W->>S: POST /worker/jobs, into the queue
  W-->>P: the job
  W->>S: GET /worker/jobs/next
  S-->>W: the job whose turn it is
  W->>H: generate()
  loop each picture
    H-->>W: the picture
    W->>S: POST /worker/pictures/keep
    S->>L: PNG with its settings, thumbnail, record
  end
  loop while the job runs
    P->>S: GET /nyxdiffusion/jobs
    S-->>P: how far it is
  end
  P->>S: GET /nyxdiffusion/library
  S-->>P: the new pictures
```

1. The page posts a request to `/nyxdiffusion/sheet` (or `/matrix`, `/finish`, `/fix/repaint`).
2. `Works` cleans the request, settles a seed of -1, makes a sheet record in the library and puts a job into the queue, which the server holds (`POST /worker/jobs`). An engine run without the app has a queue of its own (`jobs.py`).
3. The engine's worker thread takes the next job (`GET /worker/jobs/next`) and calls the host: `generate()` for a sheet, `finish()` and then `detail.run()` for finishing, `repaint()` for a spot.
4. The host hands each picture back as it is made. The engine gives it to the server (`POST /worker/pictures/keep`), which writes the PNG with its parameters and the thumbnail and adds the record to the library; without the app the engine writes them itself.
5. The page asks `/nyxdiffusion/jobs` while a job runs and `/nyxdiffusion/library` when one ends.

There is no ComfyUI queue in the engine: `ComfyHost` runs each pass at once, one at a time, in inference mode, with a stop asked for an earlier pass cleared first, and with what ComfyUI's `main.py` and `execution.py` do about the graphics card's memory around it, so a seed gives the same pixels as in ComfyUI. At its start the engine adds reForge's samplers and schedules that the core has not (`nyxdiffusion/reforge_samplers.py`) to the core's own lists.

## The tools

The Fix station's anatomy and text tools and the Letter station are whole tools copied from their own repositories. Their Python is byte for byte the same as there; their address, settings files and fonts folder are set from outside, in `web.py` (`attach_anatomy()`, `attach_textfix()`, `attach_lettering()`). Their editors are in `ui/src/stations/` with only the import paths and the bridge changed: each talks to the rest of the page by a call inside the page, where the original talks to a page around an iframe.

`SOURCES.md` says what came from which commit, so a fix made there can be carried over by hand.

## The data folder

`Library` under the root (the engine's `--data`); `data/` of the repository when the engine or the fake host is started without one.

| In it | What |
|---|---|
| `library.db` | The library: sheets, pictures, marks, the tray. SQLite in WAL mode, schema in `nyxdiffusion/library.sql`: a row a record, its whole record as JSON in `body`, the columns looked things up by beside it. A change writes only its own rows, in one transaction. Checked at each start (`quick_check`): a damaged file is put aside as `library.db.damaged-<time>` and the newest daily copy taken. A library still in `index.json` is moved in once, the file kept as `index.json.bak` |
| `backups/` | A copy of `library.db` a day (`VACUUM INTO`), the newest 7 kept |
| `saved.db` | The files saved from here (`app/server/src/saved.rs`): the checksum and the size of each, the version it was made from, its name, the settings of its export and when. Asked when a file is dropped; the files themselves are not marked |
| `watching.db` | The watched folder (`app/server/src/watching.rs`): the folder, the work with its settings, and a row for each file seen: waiting, sent, done, failed or left out, with the reason. Written before and after each file, so that a restart neither loses one nor does one twice. The batches it makes carry `watched` in their `params`: `sheets()` and the throwing away of old batches pass them by, in Rust and in Python alike |
| `runs.db` | The pipelines at work (`app/server/src/runs.rs`): what was asked for and under which key, each picture, each step tried with its mark and what came of it, each file written. Written before and after each step. After a restart a run stands `cut` and goes on by a press alone: a version in the library that carries the mark of the step (`step` in its record) and a file with the sum noted before it was given its name are counted, not made again. The drafts a run still needs are kept from the throwing away of old batches |
| `pipelines.json` | The pipelines saved by name, at most three of them pinned, and the steps used last (`app/server/src/pipelines.rs`). A preset of Adjust is named in them, not copied |
| `images/` | Each picture as `<id>.png`, with its thumbnail |
| `settings.json` | The forms as they were last |
| `names.json` | Which names ComfyUI has for the samplers and schedules of the A1111 family (`recipes.same_names`), as the earlier A1111-family extension wrote it from its own lists. Read only; the statistics count such a value under one name |
| `recipes/` | One JSON file for each recipe, with its example (`<id>.example.webp`) and the pictures it came with (`<id>.refs-0.png` and the like) beside it; `Export recipe…` gives it as `.nyxd.json` |
| `references/` | The reference cards |
| `styles/` | Packs of cards put in by hand (`--styles`) |
| `style_grid/` | The copy of the ComfyUI Style Grid's packs and thumbnails (`--style-grid`) |
| `letter-settings.json`, `text-settings.json`, `anatomy-settings.json` | The settings of the Letter station, the text tool and the anatomy tool |

The library keeps the drafts of the newest `KEEP_SHEETS` sheets (12, what the results show; `library.newest_first` is the one order both use). When it is opened and each time a new sheet begins, the other drafts lose their files; their records stay in the index marked `"gone"`, so that `Statistics` counts them, and are left out of everything else. A draft that is picked or lettered (`<id>.letter.json`), or that a version, a variant, a film of the Video station or a 3D model was made from, is never thrown away; one a job of the queue was asked for with is left until that job ends. Under the app the server alone throws away, as the queue is its own. A picture brought in from outside, a film, a sound and a 3D model are never thrown away: their stations have nothing to mark one as kept with.

Every reading and change of an index goes through a `Guard` (`shared.py`): one writer at a time, and the index is read again when another process has changed the file.

Two programs use `library.db`: the engine, which makes it and brings its schema up, and the server (`app/server/src/library.rs`), which answers the library's routes, writes marks and adds the pictures the engine hands over (`library/adding.rs`). Without the app the engine adds them itself. Both take the same lock file (`library.db.lock`) to write. Each write raises the one row of `counter` and sets that number as `rev` on the rows it writes; a deleted row leaves its id in `removed`. Each program keeps the records in memory and, before answering, reads only the rows above the last `rev` it saw; a counter lower than that (a copy put back) means everything is read again. Search uses `records_text`, an FTS5 trigram index of each record's words kept by triggers. The server opens the file only while it answers, so the engine can put a damaged one aside; it never makes the file and answers 503 until the engine has. Card titles for search and statistics are read by the server from the packs (`cards.rs`, `--styles`, `--style-grid`) the way `cards.py` reads them. `tests/test_library_rust.py` holds the two to the same answers.

Adjust's looks (`looks.json`) are kept by the server (`looks.rs`, with `adjust.rs` checking a stack as `adjust.clean_stack` does), but the engine still adds a look when a recipe brings one (`Looks.take_in`): both hold `looks.json.lock` (`lockfile.rs`, `shared.Guard`) while they read and write the file. Kept recipes are listed, renamed, deleted, taken in and handed out by the server too (`recipes.rs`, with `recipes.clean` ported); the engine makes them (save, from a picture) and makes one ready for its host (use). Both write files as Python writes them (`py.rs`: its JSON, its floats, `\r\n` on Windows). `tests/test_adjust_rust.py` and the clean tests of `tests/test_recipes_rust.py` hold the ports to the engine's on thousands of generated stacks and recipes, through `nyxd-check`, a small tool of the server's crate made for that; `tests/test_looks_rust.py` and `tests/test_recipes_rust.py` hold the routes and files.

What the server knows of the engine's host comes from the engine (`host.rs`, `GET /host/facts`): its lists, what it can do and `rev`, a hash of all of it. The server keeps the facts two seconds and then asks again by their rev, so an unchanged host costs one small answer; a model dropped into a folder is seen within that time. They are what a request will be checked against in the server, as `Works.clean` checks it (`tests/test_host_facts.py`).

`request.rs` is that check: `Works.clean` and `Works.clean_finish` with what they call (the cards and reference cards a request names, ControlNet units, regions and their painted maps, sampling options, the Merge station's recipe, the steps of detailing), against the host's facts. The sampling options and their settings are not written twice: the facts carry them (`samplingOptions`). `tests/test_request_rust.py` holds it to the engine's code on thousands of generated requests against hosts of four kinds, with the facts the engine itself gives; the painted maps are read as Pillow reads them (grey of 2 and 4 bits stretched, palettes by number, interlaced ones, a cut or a broken checksum refused).

`settings.json` holds the last request of a sheet and, under `finish`, the last way of finishing. The engine writes the request when a sheet starts (`Works._remember`); the server keeps the way of finishing the finishing panel has (`settings.rs`, `POST /finish/settings`, cleaned by `request.rs`). Both hold `settings.json.lock` while they read and write it, as for `looks.json`, so neither puts back what the other has just changed; `/options` stays with the engine and reads the file as before (`tests/test_settings_rust.py`, a sheet and the finishing panel at once among them).

A recipe goes from one computer to another as one `.nyxd.json` file of plain data. `recipe_handout.rs` writes it from a list of allowed fields, so that no folder, name or id of this computer goes along; `recipes.rs` reads it back field by field and says what of a newer version it does not know; `shared_pictures.rs` makes and reads the pictures in it, guarded by size and dimensions. `recipe_files.rs` tells the model files by their sha256, through the index of `hashes.rs`: here under this or another name, another file of the same name, or missing. Civitai is asked by hash only when the page asks (`civitai.rs`), and `downloads.rs` then takes the file of that hash and no other.

For recipes the server reads the cards whole (`cards.rs`: words, description, title and category, as `Cards.get` gives them) and the reference cards of `references/index.json` (`references.rs`: the cards kept, with an id of the engine's making and their picture on disk, and what each is called), read only; taking a picture in and deleting a card stay with the engine. `request::clean_here` checks a request with both, as `Works.clean` does with the engine's own `Cards` and `References` (`tests/test_cards_rust.py`). With them the server makes recipes (`making.rs`): `POST /recipes/save` from the request the page has, `POST /recipes/from` from a picture of the library (its draft's own words or whole prompt, the form's count from `settings.json`, the last way it was finished, the grade of its newest clean version), held to `answer_recipe_save` and `answer_recipe_from` by `tests/test_recipes_making_rust.py`. It makes a recipe ready for this host too (`using.rs`, `POST /recipes/use`): cards it does not have written into the words, checkpoints found by their file, samplers and schedules by `names.json`, every replacement in the notes, and the recipe's look taken into `looks.json` under the same lock as the engine (`Looks::take_in`). Which LUT a look uses that is not here is found by `luts.rs`: the ids of `luts/index.json` and those of the add-ons' `.cube` files, worked out of the file as `luts.read_cube` and `content_id` do. Held to `answer_recipe_use` by `tests/test_recipes_use_rust.py`; taking LUTs in and applying them stay with the engine.

The cards are read by the server too: the packs and a search of them (`cards.rs`, `GET /cards`, `GET /cards/find`), the picture each card shows (`card_pictures.rs`: chosen, else made, else Style Grid's thumbnail unless hidden, its keys of every generation found in the copy of Style Grid's folder; `GET /cards/picture`, `POST /cards/pictures/about`), the library pictures made with a card (`GET /cards/made-with`) and what a text and cards give together (`composing.rs`, `POST /cards/compose`: Style Grid's saying a tag once and leaving out a negative tag the prompt has, `words.is_sentences`). Held to the Works methods by `tests/test_cards_read_rust.py`. So are marking favourites (`card-favourites.json`) and hiding Style Grid's picture, showing it, removing a picture of NyxDiffusion's own, going back to Style Grid's and Undo (`card_pictures.rs`, held by `tests/test_cards_write_rust.py`): the server changes `card_pictures.json` and the step in `.removed/` under the lock file the engine's Guard holds (`card_pictures.json.lock`), and the engine reads the index again when it has changed. Choosing a library picture for a card (an undoable step too), making card pictures and their settings stay with the engine for now.

The host's models are listed by the server as well (`models.rs`, `GET /models`, `GET /models/{kind}/picture`): what a checkpoint, a LoRA or an embedding is, from its sidecar `.json`, its preview and the header of a `.safetensors` file, as `model_index.py` reads them. The folders of each kind are the engine's (ComfyUI's, `extra_model_paths.yaml` included) and come with the host facts as `modelFolders`, so the list needs the engine to have answered once. The cache of what was read (`models-index.json`) is one file for both programs: the same keys (the kind and the file's real path) and stamps, written under `models-index.json.lock`, read again by either when the other changed it. NyxDiffusion's notes on the models (`model-notes.json`) are read and changed here too (`POST /models/note`), under `model-notes.json.lock`; the engine's ModelNotes holds the same lock with a Guard and reads the file again when it changed, so a sheet starts from a checkpoint's defaults and line as they are now. Held to the Works methods by `tests/test_models_read_rust.py` and `tests/test_models_notes_rust.py`. A kind's list, once made, is kept with a `notify` watch on every folder walked for it (each on its own, so folders linked in from elsewhere are watched too) and made again only on a change in them, a change of the cache file, or after a minute; with a folder that is not there or cannot be watched it is made every time.

The keys of Civitai and Hugging Face and the password of the proxy are kept by the system's own means (`vault.rs`): on Windows the file in the data folder has them sealed by DPAPI for the user signed in, on Linux it has the number of an entry in the keyring (Secret Service). A file of an older version, plain text, is taken over at the start: written beside, read back, compared, then put in place. Where there is no store it stays plain text and the answer has `plain`; what cannot be opened (another user or computer, a damaged file) is `lost`, and `GET /keys/lost` lets the page ask for it after the start. An older version reads such a file as one without a key.

Reading Civitai is the server's too (`civitai.rs`): the API key (from the data folder's `civitai-key.json`, else `CIVITAI_API_KEY`), searching, a model's page and looking up the installed models by sha256 (from the same model index as `GET /models`). The server reaches Civitai over HTTPS with rustls and its own roots, sends the key only as a header to Civitai's own API over https (never to another address set in its place, never over plain http, never on a redirect; `key_for`, the Hugging Face token alike), and reads Civitai's answers as the engine's Python did, down to `str()` and truthiness of odd values; an answer of the wrong shape is one plain 502 on both sides. These routes need no engine. Held to the Works methods by `tests/test_civitai_read_rust.py` against a stand-in Civitai. Downloads are the server's as well (`downloads.rs`): two at a time into the first of the host's folders for the kind (from the engine's host facts, so a download needs the engine to start), through a `.part` file, the sha256 checked before the file gets its name, never over a file, with a sidecar `.json` written as the A1111 family's LoRA page writes it and a preview fetched from the web only. The jobs live in the server, so an engine restart leaves them running; `tests/test_civitai_downloads_rust.py` holds them to the engine's. Draft posts are the server's too (`posts.rs`), through Civitai's MCP server: the preview reads the chosen library pictures as Pillow reads them (the pixels of every PNG kind; the words from the last `parameters` text chunk, before or after the data) and gives a token of the whole draft; sending works the draft out again, refuses when the token differs, uploads each picture as a PNG of its pixels (the words only when asked) and makes the post with `publish: false`, never publishing. A redirect from the MCP server is refused, not followed. The server's PNG bytes are not Pillow's, so its tokens are its own. `tests/test_civitai_post_rust.py` holds it to the engine's answers, requests and uploaded pictures.

Every request to a site is opened by one connector (`proxy.rs`): straight, through the proxy of the system (the usual variables, else the settings of Windows, looked up at each connection), or through the one in the data folder's `proxy.json`, by CONNECT or SOCKS. This computer itself is asked straight. A failure at the proxy is told apart from one of the site, and never names the password. The shell gives the same proxy to uv as variables of that process and to the updater, a SOCKS one as `socks5h`/`socks4a`, so that they too leave the names of the sites to it; when the first install cannot reach the web, the start page sets the same `proxy.json` (`proxy_state`, `proxy_set`); `without_password` cleans what they say before it is logged or shown. The engine is not told of it: its installer of the GGUF loader follows the system's proxy by itself, and not one set by hand.

Downloads are the server's (`downloads.rs`): from Civitai (`POST /civitai/download`), the Hugging Face Hub (`hf.rs`; `kits.rs` for the models of the optional tools, listed in `kits.json`; when the Hub gives no answer the sets marked `mirror` there can be asked of ModelScope, held to the same size and sha256, with no token and no redirect but to its own stores), Poly Haven's HDRIs (`polyhaven.rs`) and Fontsource's fonts (`fontsource.rs`; one that is not Google's comes cut by script and is put into one file by `fontjoin.rs`), all through one queue, two at a time (`SLOTS`) in the order asked, each through a `.part` file checked against the sha256 where the source lists one and its size otherwise. One stream already reaches the line's speed (measured 2026-12-14: parts asked for at once gave nothing on the Hub and were slowed by Civitai's store), so a file is never split; sha2 is built optimized in debug builds too, or hashing held a debug server to 90 MB/s. A break while the file comes asks for the rest with a Range from where it broke, up to three times after 1, 3 and 10 s (a try that brought more counts anew); a store that answers with the whole file starts over, one that gives the rest from another place fails. When it still breaks and the sha256 is listed, the `.part` stays, and asking for the file again, after a restart too, hashes it and goes on from its end (a whole one, answered 416, starts over once). Sets of models asked for together are counted by `kits.rs` with a shared file once and the room of every disk looked at before the first byte; which were asked for is kept in `kits-wanted.json` in the data folder until all of them are whole, so that a program closed in the middle can go on. A stop keeps the `.part`, a cancel deletes it. `tests/test_civitai_downloads_rust.py` holds the rest to the engine and the breaks to the server alone.

Once a model has come, the engine tells it by its header (`what_model.py`, asked through `Tells` of `downloads.rs`): one of another kind goes to the folder of that kind, never over a file, and one of a family that is not put together is named. What the sites' names mean is one table of the page, `ui/src/lib/runs.json`; `tests/test_runs_here.py` holds it to the engine's own families, so a family added to the engine must be added there.

The files of the shelf are deleted, brought back and shown in their folder by `shelf.rs` (the bin: `recycle.rs`; on Linux the trash of the desktop by the freedesktop.org rules, `recycle/trash.rs`), and the folders added beside the main one are kept by `model_folders.rs` in `model-folders.json`, which the engine reads without a restart; the names of the folders inside are those of `transfer.rs`.

Looking for newer versions (`POST /civitai/installed`) sends Civitai the sha256 of the installed models. A model with no sidecar giving one gets the hash the server works out in the background (`hashes.rs`): only when that button is pressed (listing models never reads a whole file), two files at a time, kept in `<data>/model-hashes.json` by real path, size and time of change, read again when the file changes and not kept when it changed while being read. The answer's `reading` says how many of the kind's files are still being read; the page says so under the button. `tests/test_civitai_read_rust.py` holds it.

The tags offered while the words are typed are the server's as well (`tags.rs`, `GET /tags/list`): the tagger's `selected_tags.csv`, found as the engine finds its tagger ("Taggers" beside each model folder of the host facts, by where it really is, then `<data>/taggers`), and the tagcomplete-format lists of `<data>/tags`, read as Python's csv module reads them and kept until a file changes. Reading tags off a picture stays in the engine, which keeps its own copy of the list for its wildcards' categories. Held to `Works.answer_tag_list` by `tests/test_tag_list_rust.py`.

The job line is the server's too (`jobs.rs`): the page's `GET /jobs` and `POST /jobs/cancel` are answered there, from the line it keeps. The engine asks for jobs through it (`POST /worker/jobs`), takes the oldest waiting one (`GET /worker/jobs/next`, held up to 25 s), runs it on its one thread and says how it ended (`/worker/jobs/{id}/said`); a yielding job asks between its steps which job goes first (`/worker/jobs/{id}/yield`). Each question names the jobs in the engine's hands, so one whose answer was lost on its way waits again, and one whose end was not heard is never made twice. These worker routes take only the run's worker key; the engine is given the server's address in `NYXD_SERVER`. While a job is in the engine's hands the server asks it what the job has made so far (`/worker/jobs/live`, 2 s at most, the last answer kept), and a cancelled one is told to stop (`/worker/jobs/stop`, interrupting a running one). An engine that stops leaves its jobs behind: the server learns it when the app clears the engine's port (stopped or failed) or when a new engine asks for work under another session (`x-nyxd-engine`, a new one each run). The jobs it held, a paused one with the job it let go, fail with "The engine stopped while this was being made." and keep what the engine last said they had made; waiting jobs stay for the next engine, whose queue asks for work from the start; a late word from the engine that stopped changes nothing. The engine run alone (tests, scripts) keeps its own `jobs.Queue`. Held to that Queue by `tests/test_jobs_rust.py`.

The rest of the work that needs no model is the server's as well. Pictures are read and written as Pillow does (`pictures.rs`: its resampling filters, `thumbnail`, `reduce`, JPEG through libjpeg's own code, WebP, a file read to its end marker before it is opened); a file's words are read from PNG text, EXIF and a ComfyUI graph (`/picture/read`); pictures are taken in (`/import`, `/references/add`, `/references/from`, `/cards/picture/choose`, `/fix/promote`); collages, mock-ups and poses set by hand are made there (`/collage`, `/mockups`, `/mockup`, `/pose/save`), the collage asking the engine only for the figures' masks (`/worker/figure`). Adjust's pictures are graded by `grade.rs`, a port of `adjust.py` step by step (`cv.rs` for OpenCV's blurs and colour spaces, `nprandom.rs` and `ziggurat.rs` for numpy's random numbers, so grain and dither are the engine's): `/adjust/preview`, `/adjust/keep`, `/adjust/auto-levels`, `/adjust/neutral`, `/adjust/colours`, the LUTs (`luts.rs`), and a look on every picture (`/adjust/every`, `/adjust/take-back`), whose job the engine runs by asking the server to grade each picture (`/worker/adjust/grade`). The films, sounds and meshes are listed there, and the data folder is opened from there. Each move is held to the engine by a cross-test (`tests/test_*_rust.py`) that asks both the same and compares the whole answer and the files left; the differences kept on purpose are named in those tests. The last routes without a model followed: the reference cards' list, the card pictures' settings, a checkpoint's blocks, a look on a folder, the external editor round trip (`edits.rs`: the editors found, a version saved and opened, the folder watched by the server alone) and Letter's glue (the tray list, its thumbnails, saved pages, font files by `fonts.rs`). Then the work around a pass began to leave the engine too ("thin Python"): the server draws what each picture of a sheet draws, its cards, variants and wildcard lists, when the job is asked for (`POST /worker/jobs`), and hands the engine one ready request for each picture (`cells`); `pyrandom.rs` is Python's `random.Random`, so a seed draws what it always drew. The pictures the engine makes are kept by the server as well: the engine hands over their pixels (`POST /worker/pictures/keep`, a film's, sound's or mesh's file beside its cover; `/worker/pictures/carried` for a picture shown half-way made whole) and the server writes the PNG, the small JPEG and the row (`library/adding.rs`, PNG rows filtered as Pillow filters them, so the files are as big). The engine run on its own, without the app, keeps them itself. A Pose card set by hand is read and made into regions by the server (`pose_regions.rs`: `/pose/read`, `/regions/from-pose`); a Pose card that is a picture still goes on to the engine, whose estimator reads it. What Repaint and Extend put on a picture before the pass is made by the server when the job is asked for (`fix_prep.rs`: the spot from the strokes, the colour hints and the mask given; the larger canvas with its margins blurred as Pillow's GaussianBlur blurs; the spots), and handed to the engine once in the job's `prepared`; the engine runs the pass, and makes these itself when they are not there (a picture shown half-way, a mask the server cannot read as Pillow does, the engine on its own). Still the engine's: making pictures, films, sounds and meshes, the tagger and the describer, the lettering tool itself and its sessions (pages made, exported and opened), `/fix/keep`, `/finish/folder`, `/options`, `/turbo`, `/words/write-out`.

## The server's other modules

The modules of `app/server/src` not named above, each as its own doc comment has it:

| Module | What it holds |
|---|---|
| `page.rs` | The built page (`ui/dist`) and its files |
| `themes.rs` | Themes of the page made by others: JSON files of `<data>/themes` and of the add-ons that are on, which set colours only and may bring sounds of their own for the page's sounds |
| `locales.rs` | Translations of the page: the built-in ones of `nyxdiffusion/locales`, `<data>/locales` and the add-ons', each text looked up by its English; the app's own words are read from the same files |
| `setups.rs` | The page's setups, kept and handed to others: a port of `setups.py` |
| `page_settings.rs` | `page.json` of the data folder: what the page keeps in its browser (theme, scale, session), kept beside the library too, for a browser profile that is lost |
| `storage.rs` | What the data folder and the models take on the disk, what of it can be cleared, and how many batches keep their drafts (Settings › Storage) |
| `restored.rs` | The library put back from a daily copy: the pictures made after that copy found on the disk and taken in again under their own ids |
| `own_styles.rs` | The user's own styles, in one pack (`my_styles.csv`, the file before a change beside it as `.bak`), and packs taken in from a file. No other pack is written to |
| `card_presets.rs` | Presets: named sets of cards (`card-presets.json`) |
| `checkpoint_names.rs`, `lora_names.rs` | Which checkpoint here a name of a picture or a recipe means, by A1111's short hash too; what a LoRA is called by in a prompt |
| `catalog_pictures.rs` | The pictures the page shows from the sites of the Catalog, fetched by the server so that they go through the same proxy (`/outside`) |
| `card_answers.rs` | What the page reads of the cards: the packs, a search, the picture a card shows, the pictures of many cards at once |
| `importing.rs` | A picture from outside taken into the library, its A1111 words read as the request they give |
| `runs.rs`, `runs_web.rs`, `pipelines.rs` | Pipelines: the picked drafts of one batch through Hires fix (a `finish` job of the line), a preset of Adjust and export, one picture after another. `runs.rs` keeps the ledger and decides what is next, asking the program through its trait `World`; `runs_web.rs` is that world and the routes; `pipelines.rs` keeps the saved ones. No call of `World` is made while the ledger is held: the library asks it which drafts are needed under its own lock |
| `copying.rs` | The colour and the grain of one picture's Adjust put on others, each over its own grade |
| `rereading.rs` | The data of imported pictures read anew by the same reader (`importing::said`): from the words in the library's copy, or from the original when `watching.db` knows its path and its pixels are still the same. A look first, then the writing (`library/patching.rs`), which keeps the first former values in the record under `reread` |
| `library/deleting.rs` | Pictures, films, sounds and 3D models deleted into the Recycle Bin and brought back, one or many: until the next start a hard link of each file stays in `tmp/deleted` |
| `picture_read.rs`, `png_read.rs` | What a picture file says of how it was made (`/picture/read`), a port of `file_read.py`, with `foreign.rs` for SwarmUI, Fooocus, InvokeAI, NovelAI and the A1111 keys beside the usual ones (`foreign.py`); a PNG read as Pillow reads it, its text chunks and pixels |
| `sound_import.rs` | A sound from outside, any file the app's ffmpeg reads, kept as a `.flac` with a picture of its loudness (`/sounds/import`) |
| `film_import.rs` | A video from outside, any film the app's ffmpeg reads, kept as an `.mp4`: copied when it is plain H.264, else written again upright, at a constant rate and in ordinary colours (`/videos/import`) |
| `wildcards.rs` | What each picture of a sheet draws for itself: Style Grid's `{sg:...}` tokens, Dynamic Prompts' variants and wildcard lists |
| `lut_tables.rs` | A LUT's table as Adjust applies it, and the `.npy` file it is kept in |
| `collage.rs` | Collages: pictures of the tray, cut out or whole, laid on a canvas, a port of `collage.py` |
| `mockups.rs` | Mock-ups: a picture placed on a template with the template's perspective and light, a port of `mockups.py` |
| `character_sheet.rs` | A character sheet: one character seen from several sides, each view drawn by an edit model (Change), laid side by side on one light canvas as a collage |
| `pose.rs` | A pose set by hand kept as a reference card, its picture the skeleton as the OpenPose preprocessor draws it |
| `draw.rs` | The part of Pillow's ImageDraw the server draws with (a filled polygon, a filled ellipse, a line wider than one pixel), ported from `Draw.c` so the pixels come out the same |
| `qr.rs` | A QR code as a reference card: the picture a QR guide draws a scene into, so the scene can be scanned; and whether a made picture still reads as one |
| `export.rs` | Export: pictures of the library written out as PNG, JPEG or WebP, made smaller when asked, their generation settings kept or taken off, a watermark stamped on; one file, a `.zip`, or all into a folder |
| `frame.rs` | Fix's Frame: a picture flipped, turned by quarter turns, straightened and cropped, and a crop fitted to a ratio around the subject. No model |
| `pixel.rs` | Fix's pixel art: a picture made of large pixels and few colours. No model |
| `colour.rs` | Fix's Colour: a black and white photo coloured by the engine's DDColor (`/worker/colour`), then mixed with the photo by the strength chosen; or line art coloured by strokes or by a variant (`lineart.rs`) |
| `lineart.rs` | Line art coloured by a few strokes: lines found, areas closed over small gaps, colours grown under the lines; a variant's colours under the drawing's own lines. No model |
| `retouch.rs` | Fix's Retouch: tones and texture split (frequency separation), the brushes for spots, tones and texture. No model |
| `strokes.rs` | Strokes sent by the page: checked, and laid on a picture |
| `slices.rs` | A comic joined into one strip and cut into slices between panels |
| `relight.rs` | Fix's Light: without a model, the picture's depth map read as a relief and its slopes lit; with a model, the words that tell an edit model the same light |
| `warp.rs` | Fix's Warp: a puppet warp with no model, the part bent as rigidly as it can be over a triangle mesh, what it uncovers filled; poses of the pins make a looping film |
| `motion.rs` | Fix's Motion: a looping film made from one still with no model, camera moves over the picture cut into layers by its depth map, or a plain pan and zoom |
| `film.rs` | Films written by the ffmpeg shipped with the app (`app/ffmpeg.json`, an LGPL build): MP4, WebM or a looping GIF |
| `film_save.rs` | A film written as a GIF or a WebM to be saved: how far it is, stopped when asked, sent from the disk |
| `sound_drive.rs` | A film that moves to its music: the beats and the loudness of a sound, and what they do to each frame |
| `comics.rs` | The pages of a comic: put in another order, copied, deleted and brought back; the whole comic written out as one file. `srgb.rs` has the colour profile of the PDF for print |
| `cutting.rs` | The Video station's film editor: films trimmed, sped up or slowed, joined by cuts or crossfades, with music, titles and a shape, rendered by ffmpeg in one filter graph |
| `looping.rs` | Seamless loops made from a film: its last frames blended into its first, or played forward and back |
| `wallpaper.rs` | A Wallpaper Engine video wallpaper made from a film: a zip of one folder with the film, its `project.json` and a looping preview |
| `scene_wallpaper.rs` | A Wallpaper Engine scene wallpaper made from a picture and its depth map, one image layer per depth band, as Wallpaper Engine's own editor lays one out |
| `openverse.rs` | Reference pictures found on Openverse: openly licensed pictures searched by words, one kept as a reference card with its attribution |
| `danbooru.rs` | Danbooru's most used tags and the aliases that lead to them, written as a tagcomplete list (`<data>/tags/danbooru.csv`) for the suggestions while typing |
| `addon_store.rs`, `addons.rs` | The add-ons as the page keeps them: listed, a `.zip` unpacked and checked, moved in, switched on and off, removed; and what the server reads of those that are on, their steps of Adjust among it (`adjust::set_added`; `grade::render` hands those steps to the engine); tools of Fix are checked here and run by the engine (`Works._run_addon_tool`); stations are checked here and their pages served (`page_file`, `addon_page` in `lib.rs`), the page's side in `ui/src/stations/addonstation/` |

## Where it is going

Decided on 2026-12-11 and mostly done: the server is Rust (axum inside the Tauri shell) and answers most routes itself, the library, the job line and every tool that needs no model among them (above). Python stays as the worker: what runs torch or a model (making pictures, films, sounds and meshes, finishing, Fix's passes, merges, turbo, the tagger, the describer, TIPO, and the depth, colour, figure and subject readers the server asks for through `/worker/*`) and what calls ComfyUI's core or the copied tools (the anatomy and text tools, the Letter station and its sessions), with `/options`, `/fix/keep` and `/finish/folder`.
