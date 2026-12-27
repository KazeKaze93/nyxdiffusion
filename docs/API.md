# HTTP routes

Everything is under `/nyxdiffusion` on the app's server, `http://127.0.0.1:8190/nyxdiffusion/...` by default. The page, `/static/*`, the themes and translations, the setups, Adjust's looks, the keeping of recipes (listing, renaming, deleting, taking in, handing out) and the library's own routes and every other route marked *server* below (the sheets and the tray, marks, versions, search, statistics, the files of pictures, films, sounds and meshes, taking pictures and sounds in, reference cards, collages, mock-ups, character sheets, QR codes, export, Fix's Frame, Pixel, Colour, Light, Warp and Motion, the film editor and loops, wallpapers, add-ons, LUTs and Adjust's pictures, the job line, Civitai, Hugging Face, fonts, HDRIs, Openverse and the tag refresh) are answered by the server itself (`app/server`, Rust; `library.rs` reads the engine's `library.db`, `grade.rs` puts Adjust's changes on a picture as the engine's `adjust.py` does; a few of them ask the engine for what needs a model, through the worker routes at the end); every other route goes on to the engine (`nyxdiffusion/engine.py`), whose table is `routes()` in `nyxdiffusion/web.py`, each route a plain function of `Works` that returns `(status, body)`. While no engine runs, those answer 503.

- A `GET` takes its values from the query, a `POST` from a JSON body, unless the table says the body is a file.
- JSON answers are sent with `Cache-Control: no-store`. An error is `{"error": "..."}` with a 4xx status, in words meant for the user.
- The server listens on 127.0.0.1 only and answers only this computer's own page: a request whose `Host` is not `127.0.0.1`, `localhost` or `[::1]` (a DNS name pointed at this computer by another site), or whose `Origin` is another page's, gets 403. The engine behind it answers only requests carrying the key the server got for this run (`x-nyxd-worker-key`, from `NYXD_WORKER_KEY`), so a page cannot go round the server to the engine's port. There is no access from other computers.

The routes keep the names of the code: a sheet is a batch, a card a style, a reference card a reference image, a guide a ControlNet unit, to finish is Hires fix. The whole list is in [ARCHITECTURE.md](ARCHITECTURE.md).

## The page

| Route | Query | What it gives |
|---|---|---|
| `GET /ui` *server* | | The page |
| `GET /static/...` *server* | | The built files of the page, from `ui/dist` |
| `GET /themes` *server* | | `{themes: [{id, name, base, tokens, from, sounds}], folder}`: the themes made by others, of `<data>/themes` and then of the add-ons that are on (`from` the add-on's name, `""` for the folder); `tokens` only the page's own colour variables, each as `"H S% L%"`; `sounds` the page's sounds it brings its own of. `folder` is where a theme of one's own goes |
| `GET /themes/sound` *server* | `id` (a theme's), `name` (`done`, `failed`, `pick`, `keep`) | A sound the theme brings in place of the page's own: a `wav`, `ogg`, `mp3` or `flac` file beside the theme's, 2 MB at most. 404 when it brings none |
| `GET /locales` *server* | | `{languages: [{code, name, from, count}], folder}`: the languages the page can be in besides English: the built-in ones, `<data>/locales` and the add-ons that are on, one row for each code (`from` `""` built in, `"own"` the data folder, else the add-on's name; `count` how many texts all its files have together). `folder` is where a translation of one's own goes |
| `GET /locale` *server* | `code` | `{code, strings, server}`: the texts of one language, keyed by the English, the data folder's and the add-ons' files over the built-in one; `server` the sentences of the server (`nyxdiffusion/locales/server.json`) it has, which the page translates in every answer, exactly or with their `{0}` values found. 404 when there is no file of that code |

## What the engine has

| Route | What it gives |
|---|---|
| `GET /options` | `host`, `processor` (whether the models run on the processor, with no graphics card), `names` (which names of ComfyUI are a sampler or a schedule the A1111 family calls otherwise), `setup` (the setup in use, null for the usual layout), `video`, `audio`, `mesh` (what the Video, Audio and 3D stations have: below), `model`, `models`, `loras`, `loraAliases` (other names the host takes for a LoRA in a prompt, each to its name in `loras`: a LoRA's `ss_output_name` from its header where it differs from its file's name; empty without a folder of models), `samplers`, `schedulers`, `upscalers`, `vaes` (the VAE files a request can use in place of the checkpoint's own), `transparent` (whether the host can make pictures with a transparent background), `loraBlocks` (`can`, whether a LoRA can go on some blocks only, and `presets`, each `value` with its `label`), `batch` (several pictures in one pass: `can`, `most`, and `samplers`, those tried), `gguf` (GGUF models, `nyxdiffusion/gguf_models.py`: `can`, `installed`, `download`, and `waiting`, the GGUF models found that wait for the loader), `merge` (the Merge station: `can`, `ranks` and `rank` of a LoRA taken out, `loraWeights`, `mostLoras`, `folder`), `early` (the samplers a sheet can be shown with at half its steps; [] where the host cannot), `modelDefaults` (each model's family and starting settings), `sampling` (the sampling options in the order they go on: `name`, `label`, `models` `unet`/`dit`/`any`, `hosts` `both`/`comfy`, `clash` `bound`/`regions`, `regionLora`, and `settings` with `key`, `label`, `kind` `number`/`bool`/`choice`, `default`, `min`, `max`, `whole`, `choices`), `wildcards` (`folder`, where one's own `.txt` lists go, and `lists`, each list's name with its number of entries), `checkpointDefaults` (a checkpoint's own settings from its note), `checkpointLines` (the line of models each checkpoint belongs to: `defaults.line` of its note, else Civitai's `baseModel` in its sidecar or its file's name), `defaults` and `settings` (the form as new and as it was last), `finish` and `finishBase`, `limits`, `variation`, `detail`, `repaint`, `redraw`, `instruct` (Change: `count`, `limits`, `models`, the edit models on disk, `relights`, the IC-Light models, `backgrounds`, those of them that light by a background, and `references`, how many other pictures it reads), `extend`, `controls` (the guide types this host has, with their readers, models and settings), `tagger`, `captioners` (the captioners on disk, the first used unless another is asked for), `colour_models` (the DDColor files of the `colorization` folder, the general one first; [] where none is), `tipo` (the TIPO models on disk, the smallest first), `axes`, `descriptions` (what every setting means, `nyxdiffusion/describe.py`) |
| `GET /host/facts` *server* | What a request is checked against: `model`, `models`, `loras`, `loraAliases`, `vaes`, `samplers`, `schedulers`, `upscalers`, `defaults` (the host's own sampler and schedule), `batches`, `transparent`, `merges`, `detail` and `detectors`, `controls`, `references` (the ways of following a reference picture for each model, `""` for the loaded one), `sampling` (the add-ons' sampling options), `samplingOptions` (every sampling option in the order they go on, built in or added: `name`, `settings` as `[setting, default, lowest, highest]`), `modelFolders` (`{checkpoints, loras, embeddings}`: the folders each kind is kept in, for `GET /models`), `partFolders` (`{diffusion_models, text_encoders, vae}`: those of models loaded in parts), `kitFolders` (each kind of folder the optional tools read their models from, the one downloads go to first, for `/kits`), `unlistedReferences` (the ways for a model the host does not list) and `rev`, a hash of all of it. The server asks the engine (`Works.host_facts`) and keeps the answer 2 seconds, then asks again with `?rev=`, which the engine answers `{rev, same: true}` when nothing changed; while the engine does not answer it gives the last facts. 503 with no engine, 502 when the engine never answered |
| `GET /controls/preview` | What the model is shown of a reference card by a guide's reader, before a sheet: query `ref`, `type`, `preprocessor`, `resolution`, `settings`. A picture |

## Models

| Route | Body or query | What it does |
|---|---|---|
| `GET /models` *server* | `kind` (`checkpoints`, `loras`, `embeddings`), `q`, `favourites=1`, `sort` (`used`, `picked`, `last`, `recent`) | The model files with what the files beside them say (preview, description, trigger words, weight, base, sha256, Civitai ids), `mine` (NyxDiffusion's own note) and, for checkpoints and LoRAs, `use` {`used`, `picked`, `last`} over the pictures of the sheets |
| `GET /models/{kind}/picture` *server* | `file` | A model's preview picture, only from inside the model folders |
| `POST /models/note` *server* | `kind`, `file`, any of `favourite`, `weight`, `triggers`, `note`, `defaults` (a checkpoint's steps, cfg, sampler, scheduler, width, height, scale, denoise, upscaler and `line`: NoobAI, Illustrious, Pony or Animagine) | Change NyxDiffusion's own note on a model; `null` takes one away. The model files are only read |

## Civitai

| Route | Body or query | What it does |
|---|---|---|
| `GET /civitai/search` *server* | the filters (type, base model, sort, period, tag, creator, page), or `link` | Civitai's models, with paging that always ends |
| `GET /civitai/enums` *server* | | Civitai's own lists of `types` and `bases` (base models), read from it and kept a few minutes |
| `GET /civitai/model` *server* | `id` | A model's versions, files, trigger words and example pictures with their settings as a request takes them |
| `POST /civitai/download` *server* | `version`, `file`, `folder`, `replace` (`kind` and `file` of a model here) | Download into the folder of the models for that kind, with a preview and a sidecar `.json`; the sha256 checked, nothing overwritten. A kind nothing here uses goes to the user's Downloads. With `replace` the old model goes to the bin once the new one is here and whole, and its note, favourite and weight pass to the new one |
| `GET /civitai/downloads` *server* | | The download queue |
| `POST /civitai/downloads/cancel` *server* | the download | |
| `POST /civitai/installed` *server* | `kind` | The installed models of a kind that Civitai knows by their sha256, and which have a newer version; `baseModel` of the one here and, under `about`, the model's `versions` (each `id`, `name`, `baseModel`, `published`, `size`, `file`, `picture`, `level`, `early`). Sends those sha256 to Civitai, only when asked |
| `POST /civitai/fill` *server* | `kind`, `files` (up to 20) | What Civitai knows of these models put beside them where it is missing: a preview, trigger words, the family. Nothing that is there is changed. `filled`, `unknown`, `failed` |
| `GET /civitai/key`, `POST /civitai/key` *server* | | Whether a key is set (its last four characters only), and setting it: it is tried on Civitai first and not kept when refused. It is sent only as a header, only to Civitai |
| `GET /civitai/account` *server* | | Whose the key is: `known`, `name` |
| `POST /civitai/post/preview` *server* | `ids` (up to 20), `title`, `detail`, `tags`, `words` | What a draft post would be, and a token of it. Sends nothing |
| `POST /civitai/post` *server* | the same, with the token | Upload the pictures and make the post, always as a draft: publishing is done on Civitai's site |

## Merge

Where `options.merge.can`. A recipe (`nyxdiffusion/merging.py`): `{a, b, c, method, ratio, blocks, clip, loras}`; `method` `sum` (A·(1 − r) + B·r) or `difference` (A + (B − C)·r); `blocks` `{BASE, IN00…, M00, OUT00…: r}` in place of `ratio` for those blocks; `clip` the text encoder's share; `loras` `[{name, weight}]` baked in. `b` may be empty when there are LoRAs: they are baked into `a` alone.

| Route | Body or query | What it does |
|---|---|---|
| `GET /merge/blocks` *server* | `model` | `{blocks}`: the blocks of a checkpoint's UNet that take shares of their own; `[]` for one merged as a whole |
| `POST /merge/about` | `models`, `kind`, `name`, `folder` | What the file would be: each model's `size`, `precision` and, for a LoRA, its size by rank; the `folder` it goes to, the `folders` there are, the room (`free`) and whether the name is `taken` |
| `POST /merge/save` | `merge`, `name`, `folder` (`NyxDiffusion`), `precision` (`fp16`, `bf16`, `fp32`; as the engine keeps it when not given) | A `merge_save` job: the checkpoint written to that folder of the checkpoints folder `a` is in, with `NAME.json` beside it and `sd_merge_recipe` in its header; `{job, file}`. 400 when a file of that name is there |
| `POST /merge/extract` | `tuned`, `base`, `rank` (4 to 256, 32), `name`, `folder` (`NyxDiffusion`) | A `lora_extract` job: the difference as a LoRA with kohya's names, written to that folder of the LoRA folder beside `tuned`'s |

A done job's `notes` say `{file, kind}`.

## Jobs

| Route | Body | What it does |
|---|---|---|
| `GET /jobs` *server* | | `jobs`: each with `id`, `kind`, `state`, `total`, `done`, `progress`, `error`, `pictures`, `sheet`, `notes` (what a job has to say besides its pictures: for a finish in tiles `plain`, how many pictures went the plain way, and `why`, each reason once; `{}` otherwise), `tiles` (a finish that goes over its pictures in tiles); and `model`, the checkpoint the host has loaded now. `state` is `waiting`, `running`, `paused`, `done`, `failed` or `cancelled`: only a `card_pictures` job pauses, between two cards, while the jobs asked meanwhile are made, then goes on by itself |
| `POST /jobs/cancel` *server* | `job` | A waiting job is dropped; a running one ends after the picture being made; a paused one ends where it is |
| `GET /watching` *server* | | The watched folder: `state` (`off`, `on`, `pausing`, `paused`, `stopped`), `why` (`restart`, `cancelled`, `folder`, `disk`, `model`, `errors`), `folder`, `kind`, `how` or `look`, `waiting`, `done`, `failed`, `left` (up to 200 files left out, with their reasons), `leftAll`, `now` (`name`, `progress`), `held`, `engine`, `loaded`. Its jobs are not among `GET /jobs` |
| `POST /watching/look` *server* | `folder` | How many `pictures` are in it, or why it cannot be watched |
| `POST /watching/begin` *server* | `folder`, `old`, `how` and `prompt`, or `look` | Watch it: Hires fix or a preset of Adjust, kept as they are now; `old`: the pictures already there too |
| `POST /watching/pause`, `/resume`, `/retry`, `/end` *server* | | Pause after the present file, go on, put the failed ones in line again, turn it off |
| `GET /live` | `seen` (the `seq` last given, -1 at first) | How the picture being made looks, `{seq}` alone when nothing changed since `seen`: `job` (`""` when nothing is made), `unit` (the piece of work: the pictures of one pass, or one picture's finish), `at` (the number in the job of the first of its pictures), `count`, `source` (the picture being finished, else `""`), `stage` (`hires` or `detail`) and `name` (the detailer), `box` (left, top, width, height of the spot the model is on, as shares of the picture, or null), `step`, `steps`, `dropped` (places skipped), `frames` (each picture's guess at the newest step, small JPEGs as data URLs; none for a finish) |
| `POST /live/skip` | `unit`, `place` | Leave out one picture being made; the rest of the job goes on, its `total` one less and `notes.skipped` one more. `{skipped: false}` when it was too late |
| `POST /sheet` | `request`; or `like`: `{id, strength, count}` | Ask for a sheet. A seed of -1 is settled here. With `like`, a sheet of pictures like that one. `request.seamless: true` makes pictures that tile, `"across"` joins their left and right edges only (a 360° panorama) (SD 1.5 and SDXL checkpoints; refused by the engine for others). `request.shift` (0.01 to 20) sets the shift of a flow model that takes one (Anima, Z-Image; ignored by others), `request.prediction` (`eps`, `v`, `vz`: v with zero terminal SNR) how an SD 1.x or SDXL checkpoint is sampled when its file does not say (ignored by the other families); both left out mean the model file's own, and recipes keep them. `GET /options` says which: `usualSizes` ({checkpoint: {`width`, `height`}} for the SD 1.5 and SD 2 checkpoints, made for smaller pictures), `sampledAs` {`shifts`: {family: the model's own shift}, `prediction`: whether a checkpoint's can be set}. `request.transparent: true` makes them with a transparent background (LayerDiffuse, SDXL checkpoints), where `options.transparent` says the host can: their PNGs have alpha, and finishing keeps it |
| `POST /gguf/install` | | Install the GGUF loader into the engine folder (the app's engine only, where `options.gguf.can` and not `installed`): a `gguf_install` job; `{installed: true}` when it is there already |
| `GET /turbo` | | Turbo, TensorRT engines built for SDXL checkpoints (NyxDiffusion's own engine only): `can` (with `why` when not), `installed`, `download`, `disk`, and `engines`, those kept, each `checkpoint`, `loras`, `width`, `height`, `bytes` |
| `POST /turbo/for` | `request` | The same, with `for`: what turbo does for a sheet of that request, `state` (`ready`, `build`, `building`, `failed`, `off`) and `why` |
| `POST /turbo/install` | | Install turbo into the engine folder: a `turbo_install` job, `{job}`; `{installed: true}` when it is there already. 400 where the host has no turbo, with the reason |
| `POST /matrix` | `request`, `x`, `y` | Ask for a sheet varied along axes. `y` may be left out. An axis is `{kind, values}` with `kind` one of `text`, `cards` (with `category`), `without` (no values: the request whole, then each of its cards left out in turn; two cards at least), `emotions` (values emotion names, `options.axes.emotions` the ones it knows, each put into the words with what draws it; any other value as written), `cfg`, `steps`, `sampler`, `lora` (with `lora`, values the weights), `lora_blocks` (with `lora`, values presets or block weights; where `loraBlocks.can`), `sampling` (with `option` and `setting`, values numbers, `off` and `on`; or without `option`, values naming options). A cards axis puts `xcards` / `ycards` in each picture's `matrix`: `{source, name}` per value, `null` for a value without a card |
| `POST /finish` | `ids`, `how` | Finish picked pictures: enlarge, go over, then the details. `how` may say `enlarge_only` (the upscaler alone), `pose` (keep the pose references and pose guides) and `tiles` (go over it in 1024 px tiles). A picture that cannot go in tiles (regions, a LoRA in a region, HyperTile, a pose kept) is finished the plain way: its record's `finish` has `tiles` false and `tiles_not`, the reason |
| `POST /finish/settings` *server* | `how` | Keep how pictures are finished with no finish, cleaned as `/finish` cleans it (against the host's facts: 503 with no engine, 502 when it never answered); `options.finish` gives it back after a reload or a new start. Answers `{finish}` |
| `POST /finish/folder` | `folder`, `how`, `prompt` | Take the pictures of a folder in as one sheet and finish them. Only from the machine the engine runs on |

A `request` has `prompt`, `negative`, `width`, `height`, `steps`, `cfg`, `sampler`, `scheduler`, `seed`, `count`, `model`, `cards` (each `{source, name}`) and `refs` (each `{id, kind, weight}`), and may have:

- `controls`: up to four guides (ControlNet units), each a reference card with a type, reader, model, weight, the steps it acts in, and its own settings and mask (`nyxdiffusion/controls.py`);
- `regions`: parts of the frame with words of their own (`nyxdiffusion/regions.py`);
- `sampling`: options of the host's own extensions, put on by NyxDiffusion itself, all off unless named, each `true` or its settings (`nyxdiffusion/sampling.py`; `GET /options` `sampling` gives their settings and limits): `deepshrink` (Deep Shrink: the UNet's insides drawn smaller in the early steps, so a picture above the model's size gets one body), `hypertile` (HyperTile: self-attention over tiles, faster at large sizes), `freeu` (FreeU v2: the UNet's backbone and skip features weighted anew), `fresca` (FreSca: the guidance's low and high frequencies scaled apart), `sag` (self-attention guidance), `pag` (perturbed-attention guidance), `apg` (adaptive projected guidance: CFG with less over-saturation), `tcfg` (tangential damping of the negative), `slg` (skip-layer guidance: guidance away from a pass with some blocks skipped; diffusion transformers only), `perpneg` (Perp-Neg: the negative's part that runs along the prompt taken out), `skipcfg` (Skip early CFG: the negative left out in the first share of the steps), `latecfg` (Skip late CFG: the negative left out in the last share of the steps, which then cost half), `discardsigma` (Discard penultimate sigma: the schedule made for one step more and its last step but one left out), `detail` (Detail Daemon: the model told a lower noise level along a curve over the steps, so it draws more fine detail, or less with a negative amount), `easycache` and `lazycache` (ComfyUI's step caches: a step whose input changed little is given the last step's change instead of a pass of the model), `rescalecfg` (CFG Rescale), `dynthres` (Dynamic Thresholding) and `autocfg` (AutomaticCFG), against a high CFG burning the picture, `skimmed` (Skimmed CFG), `nag` (normalized attention guidance; FLUX.2 Klein only), `deepcache` (DeepCache: between two whole passes of the UNet only its outer blocks are worked out), `spectrum` (Spectrum: steps between those worked out forecast from the outputs before them; any model), `cutoff` (Cutoff: each colour word kept on the thing it is written for, on the encoding of the words; SD 1.x and SDXL). Add-ons add options named `<add-on id>:<name>`. Two step caches, or two of CFG Rescale, Dynamic Thresholding, AutomaticCFG and Perp-Neg, are refused together;
- `mix`: `{model, ratio}`, a second checkpoint mixed in for this pass only; a model of another kind (SD 1.5 into SDXL, an SDXL checkpoint into Anima) fails the job, checked by the weights' names and shapes in both files' headers (`nyxdiffusion/mixing.py`);
- `switch`: `{model, at}`, a second checkpoint the pass goes on with from a share of its steps;
- `batch`: pictures made together in one pass, 1 to `options.batch.most`, where `options.batch.can`; each picture is the one its seed gives alone, and has `batch` in its params. What `nyxdiffusion/batching.py` `why_not()` names goes one at a time, and so does a sampler not in `options.batch.samplers`;
- `merge`: a merge recipe (below) tried for this pass, nothing saved; its `a` becomes the request's `model`, and `mix` and `switch` are left out. Where the host cannot merge, or the recipe is wrong, the sheet is answered 400 with the reason.

`{sg:…}` and `{sgd:…}` tokens in the words draw a card for each picture, variants `{a|b}` and wildcard lists `__name__` (Dynamic Prompts' syntax, lists in `<data>/wildcards` and add-ons) an option or a line for each picture (the rules of `nyxdiffusion/wildcards.py`, drawn by the app's server when the sheet is asked for: `app/server/src/wildcards.rs`); `GET /options` has the lists in `wildcards`; `<lora:NAME:0@0,1@0.5>` changes a LoRA's weight over the steps (`nyxdiffusion/lora_steps.py`); `<lora:NAME:W:lbw=VALUE>` puts it on some blocks only, VALUE a preset (`ALL`, `NOSTYLE`, `STYLE`, `INALL`, `OUTALL`, `NONE`) or 12, 17, 20 or 26 block weights in sd-webui-lora-block-weight's order (`nyxdiffusion/lora_blocks.py`; where `GET /options` has `loraBlocks.can`).

## The library

| Route | Body | What it does |
|---|---|---|
| `GET /library` *server* | | `sheets` with their pictures, and `tray`: the picked pictures, each with `final` (its newest version), `last` (what made it: `finished`, `fixed`, `lettered`), `clean` (its newest version without lettering), `reached` (what made that one, `draft` for the picture itself), `relettering` (lettered once, with a newer version that has no lettering yet) and, when its newest clean version came from Adjust, `adjusted` {`from`, `stack`} |
| `GET /picture/qr` *server* | `id`: a picture or a version of it | Whether the QR code it was drawn round reads (`app/server/src/qr.rs`, on this computer alone): `text`, what it says or null; `drawn`, false where its QR reference was a shape and no code. 404 for a picture not in the library |
| `GET /picture/versions` *server* | `id`: a draft or any version of it | `draft`, and `versions` in the order they were made: the draft and its live finished, fixed, adjusted and lettered versions (a variant only once chosen), each with `id`, `kind`, `made` (`draft`, `finished`, `fixed`, `adjusted`, `lettered`), `tool` (the tool of Fix, or `enlarge`), `look` (the look an adjusted version was given), `width`, `height` and `from`, the version it was made from; a finished one also `finish`, how it was finished (`tiles`, `tiles_not` among it). A version kept before `from` was written, or whose source is gone, gets `adjust.from` or the version before it. 404 for a picture not in the library |
| `POST /mark` *server* | `id`, and any of `picked`, `rejected`, `station` | Pick or reject a picture, or move it to a station |
| `GET /image/{id}/{size}` *server* | | A picture; `size` is `thumb` or `full`. Never changes, so the browser keeps it (`max-age=31536000, immutable`), except a picture shown half-way (`no-store`) |
| `POST /import?name=&sheet=` *server* | a picture file | Take a picture in as a sheet of one, or into `sheet` (a sheet's id, for several files as one sheet); answers with the request its parameters give |
| `POST /picture/read?name=` *server* | a picture file | What it says of how it was made, without writing anything: `format` (`a1111`, `comfyui`, `nyxdiffusion`, `none`), `container`, `words`, `negative`, `settings`, `cards` and `own_words` (NyxDiffusion's own text), `loras`, `other` (every other key of the A1111 line), `raw`, `comfy` (`samplers`, `read_from`, `why`), `host` (whether the model, matched by its file, the sampler and the schedule are here; each LoRA and card has `here`) and `take` (its values in this host's terms, only those that can be taken). A JPEG or WebP is read from its EXIF `UserComment` |
| `POST /tags` | a picture file, or `?id=` of one in the library | Booru tags read off it by a WD tagger, when one is on disk (`options.tagger`) |
| `POST /edits/editors` *server* | | `local` (always: the server answers this machine only), `editors` (`id`, `name`: the editors installed, the program PNG files open with last), `chosen`, `folder` |
| `POST /edits/open` *server* | `{id, editor}`: a version, an editor's id | the version saved into `<data>/edits` and opened in the editor, the editor remembered; each save of that file comes back as a new version (the server watches the folder, `edits.rs`) |
| `GET /edits/state` *server* | `?id=` a picture's draft | `changes` (edits come back so far), `newest` (that picture's newest version made elsewhere) |
| `POST /edits/take` *server* | a picture file; `?id=` the version it was made from | `picture` (the new version), `tray` |
| `POST /words/write-out` | `{words, width, height, seed, negative?, model?}` (seed -1: any; a tag of `negative` is not added) | `text` (the words with TIPO's after them), `added`, `model`, `seed`; 404 when no TIPO model is on disk (`options.tipo`) |
| `GET /tags/list` *server* | | `tags`: `[name, category, count, aliases]` offered while the words are typed, the most used first (the tagger's `selected_tags.csv` without its ratings, and the tagcomplete-format `.csv` lists of `<data>/tags`), `sources`, `folder` |
| `POST /describe` | a picture file, or `?id=` of one in the library; `?captioner=` a name of `options.captioners` | `text` (the picture in sentences), `captioner`, `device`; 404 when no captioner is on disk |
| `POST /folder/open` *server* | | Open the data folder on the engine's machine, only from that machine |

## Video

`options.video` says what the Video station has: `models` (`name`, `family`), `families` (each with `fps`, `sound`, `firstFrame`, `lastFrame`, `motion` (takes its motion from a film), `talk` (can speak a voice here), `voiceNeeded`, `pictureNeeded` (makes nothing from words alone), `talkFps`, `talkTwo` (two people can speak here), `cache` (can be made with EasyCache), `defaults` {`steps`, `fast_steps`, `seconds`, `width`, `height`} and `fast`, the fast LoRA on disk or `""`), `sizes`, `seconds` (the shortest and longest), `most` (films of one sheet), `between` (pictures a film may pass through at most), `upscalers` and `enlarge` (the models that enlarge films and the scales offered), `smoothers` and `smooth` (the models that put frames between frames and the times offered), `cache` (the lowest, highest and usual threshold of EasyCache), `later` (the video files no film is made with: `name`, `is`, and `missing`, the other file of a Wan 2.2 14B pair). The two files of Wan 2.2 14B are one model, named without the half; its films have `params.files`.

| Route | Body | What it does |
|---|---|---|
| `POST /video` | `model`, `prompt`, and any of `width`, `height`, `seconds`, `count`, `seed` (-1: any), `steps`, `fast`, `first`, `last` (ids of pictures in the library), `between` (up to 4 pictures the film passes through, in order, with a first and a last), `after` (a film of the library carried on from its last frame, in place of `first`), `motion_from` (the film whose motion the character takes: Wan Animate), `voice` (a sound, or a film with its sound, that the picture speaks or sings: InfiniteTalk, Wan S2V), `voice2` and `first_side` (`left` or `right`: a second voice spoken after the first by the person on the other half of the picture, and the half the first speaker is on), `sampling` {`easycache`: {`reuse_threshold`}} (steps that would change little are skipped; only on a family with `cache` and without `fast`, the film's `params.skipped` says how many were) | A sheet of films as a job of kind `video`: `job`, `sheet`. Each film is the next seed; with pictures to pass through, each film is made as one stretch from each picture to the next, joined afterwards. A picture to start on is used only by a family that takes one (`firstFrame`), a picture to end on only by one with `lastFrame` (MiniMax H3, Wan FLF2V, Wan 2.2 14B I2V). With a voice the film is as long as the voice, at the family's talking rate; with a motion film, at that film's rate and no longer than it. 400 with no video model, an unknown one, no words, a picture, film or voice that is not in the library any more, a family that moves to a film or a voice without one, or a voice with no picture to speak or no model to make it speak |
| `GET /videos` *server* | | `sheets` of films, newest first, each film with `video` {`frames`, `fps`, `seconds`, `sound`} and `finished` (the id of its newest finished version, or `""`); `keep` |
| `POST /video/finish` | `id`: a draft film | The film made again as it was asked, with the same seed and the full steps of its model, without the fast LoRA or EasyCache: a job whose film is kept as its `final` version. 404 for a picture that is not a draft film |
| `POST /video/upscale` | `id`: a film; `scale` (1.5 to 4, 2 when not a number; lowered so the long side stays within 3840), `model` (one of `options.video.upscalers`, else the first) | The film enlarged by a video upscaler (SeedVR2), steady from frame to frame: a job of kind `video_upscale`, `job`, `sheet`. The new film is kept on the same sheet with its sound, `params.enlarged` {`from`, `scale`, `model`}. 404 for a film not in the library, 400 with no upscaler on disk |
| `POST /video/smooth` | `id`: a film; `times` (2, 3 or 4; lowered while the film would pass 1500 frames), `slow` (true: as many times slower, not smoother), `model` (one of `options.video.smoothers`, else the first) | Frames put between the film's frames (RIFE, FILM): a job of kind `video_smooth`, `job`, `sheet`. The new film is kept on the same sheet, `params.smoothed` {`from`, `times`, `slow`, `model`}. 404 for a film not in the library, 400 with no such model on disk or a film too long |
| `POST /video/frame` | `id`: a film; `at`: the second | The frame shown at that second as a picture of its own, picked: `picture`, its `params.frame_of` {`id`, `at`} naming the film |
| `POST /video/loop` *server* | `id`: a film; `loop` {`how` (`blend`: its last frames blended into its first; `bounce`: played forward and back), `blend` (0.2 to 2 seconds, 0.5), `trim` (true, the default: the loop ends where its tail looks most like its head; false: at the film's end)} | A seamless loop of the film, made by the app's ffmpeg and kept as a new film beside it on its sheet: `film`; `params.loop`. 404 for a film not in the library, 400 for one that loops already (Motion's, Warp's or a loop) or one too short |
| `POST /video/edit/preview` *server* | `edit` {`clips` (1 to 50, each `id`, a film, `from` and `to` in its seconds, `speed` 0.25 to 4, `fade` 0 to 2 seconds, the crossfade from the clip before, at most half of either clip), `sound` (the clips' own sound, true by default), `music` {`id`, a sound of the library, `volume` 0 to 2, `fade` 0 to 10 seconds}, `titles` (up to 10, each `text`, `from`, `to`, `place` `top`/`middle`/`bottom`, `size` `small`/`medium`/`large`), `shape` (`film`, `16:9`, `9:16`, `1:1`), `fit` (`crop`, `bars`)}; 600 seconds at most | The film editor: the edit rendered by the app's ffmpeg as a small film (480 px on its long side, 12 frames a second at most), as `video/mp4`. 404 for a clip or the music not in the library, 400 for a trim outside its film or a clip under 0.2 seconds |
| `POST /video/edit` *server* | `edit` | The edit rendered at its size (its first film's long side, 1920 at most) and kept as a new film on a sheet of its own: `film`; `params.edit` |
| `GET /library/{id}/video` *server* | | The `.mp4` of a film, answered in ranges for a player |
| `GET /library/{id}/webm` *server* | | The film as a WebM (VP9 pictures, Opus sound) to download, named by its seed |
| `GET /library/{id}/gif` *server* | | The film as a looping GIF to download (480 px on its long side at most, 15 frames a second), named by its seed |
| `GET /library/{id}/wallpaper` *server* | | The film as a Wallpaper Engine video wallpaper: a `.zip` holding one folder with the film, its `project.json` and a looping preview, to unpack into Wallpaper Engine's `projects/myprojects` |
| `GET /library/{id}/scene-wallpaper` *server* | | A picture (a film's cover too) as a Wallpaper Engine scene wallpaper: a `.zip` of one folder, the picture cut into layers by its depth map with camera parallax on. The depth map is worked out first by the engine's depth reader; 400 when there is none |

## Audio

`options.audio` says what the Audio station has: `models` (`name`, `family`), `families` (each with `speech`, whether it says a text aloud, and then `hears`, whether in the voice of a sound, `told`, whether in a voice told in words, `voices`, its ready ones, `needs`, whether it says nothing without a sample, `speaks`, the languages it speaks by code where they are listed, `named`, whether the language can be named to it, `tongues`, the language of each ready voice that speaks only one; `lyrics`, whether it takes words of a song, `seconds`, the shortest and longest, and `defaults` {`steps`, `seconds`}), `keys`, `meters`, `languages`, `mostSpeech` (the most characters said in one go) and `most` (sounds of one sheet).

| Route | Body | What it does |
|---|---|---|
| `POST /audio` | `model`, `prompt`, and any of `seconds`, `count`, `seed` (-1: any), `steps`; for ACE-Step 1.5 `lyrics` (empty: an instrumental), `bpm`, `key`, `meter`, `language`; for ACE Music Flash `lyrics` only; for VoxCPM2 `prompt` is the text said, `voice` who speaks and how in words, `sample` a sound or a film with sound in the library whose voice is taken (no `seconds`); for Supertonic 3 `prompt` and `speaker`, one of its `voices`; for the other engines what `options` says of them: `voices` (`speaker`), `told` (`voice`), `traits` (`voice` made of one of each list, by commas), `hears` (`sample`), `words` (`may` or `must`: `words`, what is said in the sample), `named` (`language`; else by the text) | A sheet of sounds as a job of kind `audio`: `job`, `sheet`. Each sound is the next seed. 400 with no audio model, an unknown one or no words, or a text in letters the speech engine does not read |
| `GET /sounds` *server* | | `sheets` of sounds, newest first, each with `audio` {`seconds`, `rate`, `channels`}; `keep` |
| `POST /audio/words` | `id`, a sound or a film with sound of the library | What is said in it: `text`, `language`, `lines` [{`from`, `to`, `text`}] as subtitles, in seconds. `options.audio.hearing` tells whether there is what does it. 400 where there is not, or nothing is said |
| `POST /sounds/import?name=` *server* | a sound file (256 MB at most) | Any file the app's ffmpeg reads (a song, a recorded voice, the sound of a film) kept as a `.flac` with a picture of its loudness, a sheet of its own: `sound`. 400 for a file it cannot read |
| `GET /library/{id}/sound` *server* | | The `.flac` of a sound |
| `POST /video/sound` | `id`: a film; `sound`: a sound | The film with that sound under it (the picture copied as it is, the sound cut where the film ends): a new film on the same sheet, its `params.sound_of` naming the sound. 404 for a film or a sound not in the library |

## 3D

`options.mesh` says what the 3D station has: `models` (`name`, `family`), `families` (each with `defaults` {`steps`, `detail`, `faces`}, `details`, the detail levels it takes, and `texture`, whether it paints the model), `mostFaces`, `most` (models of one sheet) and `cut` (a background cutter on disk).

| Route | Body | What it does |
|---|---|---|
| `POST /mesh` | `model`, `image` (a picture in the library), and any of `detail`, `faces` (0: all), `cut`, `texture`, `refine` (a Direct3D-V3 stage of `/options` `mesh.refines`, 0: none), `count`, `seed` (-1: any), `steps` | A sheet of 3D models as a job of kind `mesh`: `job`, `sheet`. Each model is the next seed; its cover is the model seen from three quarters. 400 with no 3D model, an unknown one, or a picture that is not in the library any more |
| `GET /meshes` *server* | | `sheets` of 3D models, newest first, each with `mesh` {`vertices`, `faces`} and `params.image`, the picture it was made from; `keep` |
| `GET /library/{id}/mesh` *server* | | The `.glb` of a 3D model |

## Cards

| Route | Body or query | What it does |
|---|---|---|
| `GET /cards` *server* | | `packs` with their categories, and `total` |
| `GET /cards/find` *server* | `source`, `category`, `q`, `offset`, `shut` | Cards of a pack and a category that match a search; each may be left out. `shut` (a JSON list) names categories whose cards are not sent, only counted. They come grouped by pack and, in a pack, by category; `groups` names every group of the whole answer with its count |
| `POST /cards/compose` *server* | `prompt`, `negative`, `cards`, `words` | What a text and cards give together, to show before a sheet is asked for. A card with `written: true` has its words in the texts already: they are not put in again, here and in a request. With `words`, each of `used` has its own `prompt` and `negative` |
| `POST /cards/favourite` *server* | `source`, `name`, `favourite` | Mark a card a favourite or not; `GET /cards/find` with `favourites=1` gives them alone |
| `GET /cards/picture` *server* | `source`, `name`, `v` | The picture a card shows: chosen, else made, else Style Grid's thumbnail unless hidden; each card of `/cards/find` carries `picture` (its source), `pv`, `stylegrid`, `made` and `hidden`, and each group `without` (hidden ones count as without) |
| `POST /cards/pictures/about` *server* | `cards` (500 at most) | `cards`, in the order asked: `{source, name, title, category, picture, pv}`; a card no pack has gives `picture` `""` and its name as `title` |
| `GET /cards/made-with` *server* | `source`, `name` | Library pictures made with the card, picked first then newest, each `{id, picked, cards, at}` |
| `POST /cards/picture/choose` *server* | `source`, `name`, `picture` | Keep a library picture as the card's chosen one; refused unless it was made with the card. Undoable |
| `POST /cards/picture/use-style-grid` *server* | `source`, `name` | Drop the chosen and made pictures so Style Grid's shows. Undoable |
| `POST /cards/picture/remove` *server* | `source`, `name` | Drop the chosen or made picture on show. Undoable |
| `POST /cards/picture/hide` *server* | `source`, `name` | Hide Style Grid's picture of the card (its file is not touched); 400 when Style Grid has none. Undoable |
| `POST /cards/picture/show` *server* | `source`, `name` | Show Style Grid's picture again. Undoable |
| `POST /cards/picture/undo` *server* | | Put back what the last choose, use-style-grid, remove, hide or show changed |
| `GET /cards/pictures/settings` *server* | `model` | Kept base words and negative, `model` (the kept model for card pictures: `checkpoint`, `sampler`, `scheduler`, `steps`, `cfg`; `null` before the first run) and `missing` (its checkpoint is no longer on the host), the size for `model` or else the kept checkpoint, seconds measured per size |
| `POST /cards/pictures/make` | `cards`, `category`, `label`, `base`, `negative`, `seed`, `model`, `request` | A `card_pictures` job: one picture per card, the card alone over the base words, with `model` (else the kept one, else the request's), one seed for all. The base words and the model are kept as the next defaults. 409 when the checkpoint is not on the host. The job is named `Card pictures · <label or category>` and shows `current`, `currentCategory`, `each` (mean seconds per card so far) and `cards` |

## Reference pictures

| Route | Body or query | What it does |
|---|---|---|
| `GET /references` *server* | `model` | `cards`, and `ways`: what this host can follow with that model (the loaded one when none is named), each `{kind, with}`, from the host's facts (`unlistedReferences` for a model the host does not list) |
| `POST /references/add?name=` *server* | an image file | Keep a picture from outside as a reference card |
| `POST /references/from` *server* | `id` | Keep a picture of the library as a reference card |
| `POST /references/delete` *server* | `id` | |
| `GET /reference/{id}/{size}` *server* | | A reference picture; `thumb` or `full` |
| `POST /regions/from-pose` *server* | `ref`, `width`, `height` | Regions from the figures of a Pose reference card with the card fitted to the frame: a pose set by hand is answered by the server (`pose_regions.rs`), a picture goes on to the engine, whose pose estimator reads it. Answers `map`, `figures`, `skeleton` and maybe `note` (`nyxdiffusion/pose_regions.py`) |
| `POST /pose/read` *server* | `ref`, `width`, `height` | The figures of a Pose reference card in a frame of that size, to set its pose by hand: `{figures, width, height}`, each figure `{body: 18 points, left, right: 21 each or none, face}`, a point `[x, y]` in shares of the frame or `null`. A card that is a pose set by hand gives its own figures fitted to the frame (the server); a picture goes on to the engine and is read by the host's pose estimator, and `note` says when it can read none |
| `POST /pose/save` *server* | `figures`, `width`, `height`, `name` | Keep a pose set by hand as a reference card of its own, its picture the skeleton as an OpenPose preprocessor draws it; four figures at most. `{card, cards}`; the card has `pose` |
| `GET /openverse/search` *server* | `q` (up to 200 characters), `page` | Openly licensed pictures on Openverse, twenty a page, only those whose licence lets them be changed (CC0, public domain, BY, BY-SA) and none marked mature: `pictures` (each `id`, `title`, `creator`, `creatorUrl`, `license`, `licenseVersion`, `licenseUrl`, `landing`, `attribution`, `provider`, `url`, `thumbnail`, `width`, `height`), `page`, `pages`, `count` |
| `POST /openverse/take` *server* | `id` | The picture fetched from its own site and kept as a reference card with its attribution under `source`: `card`, `cards`. 400 for a licence that does not let it be changed or a picture marked mature |

## Fix

| Route | Body | What it does |
|---|---|---|
| `POST /fix/repaint` | `id`, `strokes`, `colours`, `prompt`, `count`, `strength`, `inpaint`, `soft` | Repaint a spot of a picked picture as several variants. None of them replaces the picture yet. `colours` are strokes painted solid before the pass. `take: true` takes the thing in the spot away instead: the spot filled from around it (LaMa when on disk, else OpenCV), then gone over at `strength` 0 to 0.8 (0.3 by default; 0 is the fill alone, one picture), `prompt` optional, no `colours`. `options.repaint.take` gives the strength, its limits and `lama`, LaMa's file or `""`. `mask`, a PNG data URL from `/fix/mask`, is a spot on its own or added to the strokes. `face`, a reference card's id, puts the face of that card on in the spot (not with `take`), where `options.repaint.face.can`: the face on the card is found by the face detector and followed by the model's own attention; `prompt` is optional, by default the picture's people and quality tags with `face, portrait`; `options.repaint.face.strength` is the strength it starts with. `inpaint: true` fits the spot into what is around it; `options.repaint.fits` says how with each checkpoint: `control` (an inpainting ControlNet), `turns` (`nyxdiffusion/around.py`), `missing` (it would work with an inpainting ControlNet) or `""`; 400 with the reason for the last two |
| `POST /fix/mask` | `id`, and `points` `[{x, y, on}]` or `find` (`face`, `hand`, `body`) | A mask of a thing on the newest version of a picked picture: by clicks on it with SAM or SAM 2 (`on: false` marks what is not the thing), or every face, hand or body the host's detectors find. Answers `mask` (PNG data URL, white on the thing), `score` or `found`, and `model`. `options.repaint.mask` gives `sam`, the model folder or `""`, `finds`, and `cutout`, the background removal model or `""`. `find` `figure` and `background` use that model and give a grey mask, soft at the edge |
| `POST /fix/cutout` | `id` | The newest version of a picked picture with the background taken away: a PNG with alpha, by the host's background removal model (BiRefNet in the `background_removal` folder of the models). 404 with `error` when there is none |
| `POST /collage` *server* | `width`, `height` (256 to 2048), `background` (`{colour: "#rrggbb"}` or `{id}`), `pieces` `[{id, x, y, width, cut, flip}]` (at most 12, the first lowest; x and y the middle on the canvas) | Pictures laid on a canvas made into a new picture, picked: `{picture, tray, cut}`. `cut` says whether the host had a background removal model to cut the pieces out with; without one they go on whole. Its words are the pieces' then the background picture's, its settings those of the first piece |
| `GET /character/views` *server* | | The views of a character sheet in order, `[{key, label, words}]`: the words Change tells an edit model for each (`POST /fix/instruct` with `each`, one variant a view) |
| `POST /character/sheet` *server* | `ids` (2 to 6 pictures: Change's variants, or pictures of sheets taken as their newest version), `palette` (true: up to five colours of the character, read from the first view, in a row under them) | The views laid side by side, as tall as each other, on a light grey canvas at most 2048 wide: a new picture, picked, `{picture, tray}`; its words and settings those of the first view, `character_sheet` the count, `palette` its colours (`#rrggbb`). 404 when a view is gone |
| `POST /worker/colour` *engine, the server's* | `id`, `model` (empty: the first of `colour_models`) | Always 200: `picture` (the version coloured, a PNG in base64 of its size) and `by` (the model), or `picture` null with `error` (no such picture or model, a file that is no DDColor) or without it (no model on disk) |
| `POST /worker/relight/painted` *server, the engine's* | `light` (its `painted`: `[{points: [[x, y]…] in shares of the picture, size: the brush's radius in shares of the long side (0.01 to 0.5), colour: "#rrggbb"}]`, at most 64 strokes and 4000 points), `width`, `height` (1 to 2048) | The light the strokes lay at that size, `{map}`: a PNG in base64, each stroke's colour full along its line and fading to its brush's edge. Light's own routes take the same `painted` in their `light` and keep it in the version's params |
| `GET /mockups` *server* | | `{templates: [{id, name, width, height, from}]}`: the templates of mock-ups, the app's own (`poster`, `framed`, `phone`, `book`) and those of the add-ons that are on (`<add-on>/<name>`, `from` the add-on) |
| `GET /mockups/thumb` *server* | `id` | A small JPEG of a template |
| `POST /references/qr` *server* | `text` (up to 1000 characters) | A QR code of the text (error correction H, a white quiet zone, grey round it, 768 px) kept as a reference card: `card`, `cards` |
| `POST /pixel/preview` *server* | `id`, `source`, `pixel` {`block` 1–64, `colours` 2–64, `palette` `own`/`pico8`/`gameboy`/`grey`, `dither`, `large`} | The version as pixel art, a PNG at its small size (one pixel a block) |
| `POST /colour/preview` *server* | `id`, `source`, `colour` {`way` `model` (usual)/`strokes`/`picture`, `strength` 0–1.5, and for `model`: `model`; for `strokes`: `strokes` [{`points` [[x, y]] 0–1, `size` 0.001–0.5 (radius, share of the long side), `colour` `#rrggbb` or null: the area stays}] up to 200 and 8000 points, `gap` 0–40, `lines` 0–100; for `picture`: `variant` (a coloured variant of the version), `own_lines`} | The version coloured and mixed by the strength, a PNG: by the engine's DDColor (asked once per version and model, kept in memory), by strokes filling the areas of a line drawing, or with the colours of a variant |
| `POST /colour/keep` *server* | `id`, `source`, `colour` | The same kept as a new version: `picture`, `tray`; `params.colour` {`from`, `colour`} |
| `POST /retouch/preview` *server* | `id`, `source`, `retouch` {`strokes` [{`points`, `size`, `how` `spot`/`tone`/`texture`, `strength` 1–100}], `detail` 1–20} | The version retouched by the strokes, a PNG |
| `POST /retouch/keep` *server* | `id`, `source`, `retouch` | The same kept as a new version: `picture`, `tray`; `params.retouch` {`from`, `retouch`} |
| `POST /pixel/keep` *server* | `id`, `source`, `pixel` | The version as pixel art kept as a new version: `picture`, `tray`; `params.pixel` {`from`, `pixel`} |
| `POST /frame/keep` *server* | `id`, `source`, `frame` {`flip_x`, `flip_y`, `turns` (quarter turns clockwise), `angle` (-45 to 45 degrees), `crop` [x, y, width, height] in shares of the straightened picture} | Frame: the version flipped, turned, straightened (the largest rectangle of its shape that fits, no corners filled) and cropped at full size, kept as a new version: `picture`, `tray`; `params.frame` {`from`, `frame`} |
| `POST /frame/fit` *server* | `source`, `frame` (its crop left out), `ratio` [width, height] (0.2 to 5) | The largest crop of that ratio put on the subject: `crop` [x, y, width, height] in shares of the straightened picture, and `by`: `body`, `figure` or `face` when the engine found the subject (`/worker/subject`), `saliency` (what stands out) otherwise |
| `POST /relight/preview` *server* | `id`, `source`, `light` {`from` (0 to 360 degrees), `height` (5 to 90), `colour` `#rrggbb`, `strength`, `ambient`, `relief` (0 to 100), `more` (up to two more lights, each `from`, `height`, `colour`, `strength`), `painted` (strokes of light, as `/worker/relight/painted` takes them)} | Light without a model: the version's depth map read as a relief and its slopes lit, 640 px on its long side, a PNG. The depth map is worked out first by the engine's depth reader when the version has none; 400 when there is no depth reader |
| `POST /relight/keep` *server* | `id`, `source`, `light` | The same at full size, its alpha kept, as a new version: `picture`, `tray`; `params.relight` {`from`, `light`} |
| `POST /relight/words` *server* | `light` | `words`: the light in the words an edit model takes (Change's words for Light's pass with a model), and `short`, the light alone as IC-Light takes words |
| `POST /warp/preview` *server* | `id`, `source`, `warp` {`cut` (the part that moves, painted or lassoed, 64 strokes at most), `pins` (1 to 64 points on it), `bones` (pairs of pins that stay straight, 64 at most), `to` (where the pins are dragged)} | Warp: the part bent as rigidly as it can be, what it uncovers filled from around it, 640 px on its long side, a PNG |
| `POST /warp/keep` *server* | `id`, `source`, `warp` | The same at full size, its alpha kept, as a new version: `picture`, `tray`; `params.warp` {`from`, `warp`} |
| `POST /warp/film` *server* | `id`, `source`, `warp` with `poses` (2 to 8 poses of the pins) in place of `to`, `seconds` (2 to 12), `fps` (24 or 30), `size` (720, 1080, or 0: the picture's own) | A small film through the poses and back, eased at each (480 px on its long side, 12 frames a second), as `video/mp4` |
| `POST /warp/film/keep` *server* | the same | The film at its size kept as a film of its own, a draft on a sheet of its own made from the version: `picture`; `params.warp_loop` |
| `POST /motion/preview` *server* | `id`, `source`, `motion` {`move` (`push`, `orbit`, `sway`, `zoom`, `pan`, `paint`), `strength`, `focus` (0 to 100), `seconds` (2 to 12), `fps` (24 or 30), `size` (720, 1080, or 0: the picture's own), `overlay` (`none`, `snow`, `rain`, `petals`, `embers`, `dust`), `amount`, `place` (`front`, `behind`), `light` (`none`, `ripples`, `caustics`, `rays`, `shine`, `glitter`), `glow`, `part` (`none`, `sway`, `pulse`, `shake`, `spin`), `swing`, `blink`, `glance`, `paint` (up to 64 strokes, each `how` `flow`/`sway`/`area`/`part`/`eyes`, `width`, `points`)} | Motion: a looping film from one still with no model, the camera moving over it cut into layers by its depth map (worked out first; zoom and pan need none), small (480 px on its long side, 12 frames a second), as `video/mp4`. 400 when what moves is not painted, the eyes' frames are not made, or there is no depth reader |
| `POST /motion/keep` *server* | the same | The film at its size kept as a film of its own, a draft on a sheet of its own made from the version (not a version of the picture): `picture`; `params.motion` |
| `POST /motion/eyes` *server* | `id`, `source`, `variant` (a variant Inpaint made of the picture), `which` (`closed`, `aside`) | The variant kept beside the version as its eyes closed or looking aside, for `blink` and `glance`; it never becomes a version: `{which, source}`. 404 when the variant is gone, 400 when it was made for another version |
| `POST /motion/eyes/made` *server* | `id`, `source` | `{closed, aside}`: which eyes' frames the version has |
| `POST /mockup` *server* | `id`, `template` | The newest version of a picture put on a template: a PNG as large as the template, the middle of the picture cut to its place, in its perspective and under its light |
| `POST /fix/redraw` | `id`, `prompt`, `negative`, `strength`, `count`, `seed` | Redraw the whole picture with new words (image to image), as variants |
| `POST /fix/instruct` | `id`, `words`, `model` (one of `options.instruct.models` or `relights`; the first when not given), `count` (1 to 8, 4), `seed`, `references` (up to 2 other pictures of the library the model reads beside it), `each` (words of their own for each variant, as many variants as there are: the views of a character sheet), `outfit` (in place of `references`: `{clothes, pose}`, pictures of the library, or `pose_ref`, a reference card, for the pose; a pass for each, the pose first, shown to the model as a skeleton; `words` are then what else is wanted) | Change: the picture drawn anew by an edit model (FLUX.2 Klein, Qwen-Image 2.1, Qwen-Image-Edit, FLUX.1 Kontext) as the words say, or lit by an IC-Light model, as variants that stand as Repaint's do until one is chosen: `{job}`. An IC-Light that lights by a background takes one other picture as the background. 404 for a picture not in the library, 400 with no words, no edit model on disk, an unknown one, or too many views or other pictures |
| `POST /fix/extend` | `id`, `sides` {`left`, `right`, `top`, `bottom`}, `prompt`, `strength`, `count`, `seed`, `inpaint` | Grow the canvas; the model draws the new margins. Variants larger than the picture |
| `POST /fix/promote` *server* | `id`, `variant` | A variant becomes the newest version of the picked picture |
| `POST /fix/keep` | `tool`, `session`, `id`, `from` | Keep what the anatomy tool, the text tool or the Letter station made of a picture. `from` is the version the tool was opened on; one that is not a live version of that picture is written as unknown |

Every new version records what it was made from: a finish its draft, a variant of Inpaint, img2img or Outpaint the version it was made from, a Keep its `from`, a grade its `source`. `GET /picture/versions` lists them.

The copied tools keep their own routes under their own prefixes: `/nyxdiffusion/anatomy/...`, `/nyxdiffusion/text/...` and `/nyxdiffusion/letter/...`. Each is answered by the tool's own code; the tools' repositories describe them. One is NyxDiffusion's: `POST /nyxdiffusion/text/find` also takes `keep`, the numbers of found areas that lines are made of. They go on meaning the same areas after the new search, and the answer's `held` lists those that are no area of it.

Comic pages of Letter (`/nyxdiffusion/letter/page/...`) are the tool's own routes too, with these differences:

- `GET /letter/page/recent` *server* lists the pictures in the tray, each in its newest version with no lettering, instead of the host's outputs; `page/thumb` *server* takes only files of the library, `page/open` those and the pictures a comic keeps of its pages (`_edit/sources`).
- `page/export`, `page/saved` *server* and `page/load` keep pages in `letter/comic-pages/` of the data folder; `page/export` answers with `kept`, the copy it keeps of each panel's picture.
- `GET comic/export?project=&as=slices` *server*: the comic for reading by scrolling, a ZIP. `width` 320–2048 (800), `height` 320–8192 (1280, the most a slice has), `space` 0–1000 between pages, `colour` of the space, `format` `jpeg`/`png`. The headers `x-nyxd-slices` and `x-nyxd-through` tell how many slices there are and how many cuts went through a drawing.
- `GET /letter/font?name=` *server* gives a font's file by the name Letter's list gives it (`fonts.rs` names fonts as FreeType does for Pillow).
- `page/specs` and `page/import` name a path on the engine's machine and are answered only from that machine.
- `POST /letter/page/keep` (`session`, `name`) is NyxDiffusion's own: the page becomes a new picture of its own, a sheet of one, picked and done.

## Adjust

Photo editing with no model (`nyxdiffusion/adjust.py`). A grade is a `stack`: `{v, steps, parts}`, the steps of the whole picture and Parts with their masks (brush, gradient, by brightness). `source` is the library version a grade is put on.

| Route | Body or query | What it does |
|---|---|---|
| `POST /adjust/preview` *server* | `id`, `source`, `stack`, `long` (400 to 1600) | The grade on `source` at `long` pixels on its longer side, as a JPEG |
| `POST /adjust/keep` *server* | `id`, `source`, `stack`, `look` | The grade at full size as a new version of the tray picture `id`; `look` names the look it was given, if any |
| `POST /adjust/auto-levels` *server* | `source` | Levels per channel that clip 0.1 % at each end |
| `POST /adjust/neutral` *server* | `source`, `stack`, `x`, `y` (0 to 1) | The temperature and tint that make that patch grey, read after the stack's steps before white balance |
| `POST /adjust/depth` *server* | `source` | The version's depth map worked out now by the engine's depth reader and kept beside it, so the first preview with depth of field does not wait for it: `map`, a grey PNG in base64, near bright. 404 for a picture not in the library, 400 when there is no depth reader |
| `POST /adjust/focus` *server* | `source` | Where depth of field focuses at first: `focus` [x, y] in shares, on the subject the engine finds, with `by` `body`, `figure` or `face`; on what stands out, `by` `saliency`, when it finds none |
| `GET /adjust/looks` *server* | | `looks`: kept grades by name, without brush parts |
| `POST /adjust/looks/save` *server* | `name`, `stack` | Keep a look; answers `looks` |
| `POST /adjust/looks/rename` *server* | `name`, `to` | |
| `POST /adjust/looks/delete` *server* | `name` | Answers `deleted`, for `restore` |
| `POST /adjust/looks/restore` *server* | `look` | Put a deleted look back |
| `POST /adjust/every` *server* | `look` {`name`, `stack`} | A job of kind `adjust`: every picture in work but kept comic pages gets a new version with the look, graded from its newest version without lettering. The server puts the job on its line; the engine runs it and asks the server for each picture (`POST /worker/adjust/grade` {`id`, `source`, `stack`, `look`}, with the worker key): the server grades it and answers `picture`, the new version or null. 400 with no look, one that changes nothing, or no pictures in work |
| `POST /adjust/folder` *server* | `folder`, `look` | The pictures of a folder taken in as one sheet, as `/finish/folder` does, and the look put on each in one job. The originals are only read |
| `POST /adjust/take-back` *server* | `job` | Take back what such a job made: each version only while it is still the newest of its picture. Answers `taken`, `left`, `tray`; 404 for no such job |
| `GET /adjust/luts` *server* | | `luts`: the `.cube` files taken in |
| `POST /adjust/luts/add?name=` *server* | a `.cube` file | Take a LUT in; answers `lut`, `already`, `luts` |
| `POST /adjust/luts/delete` *server* | `id` | Answers `deleted` |
| `POST /adjust/luts/restore` *server* | `id` | Put a deleted LUT back |
| `POST /adjust/colours` *server* | `id` | The colours of the newest version of a picture as the `colour_match` step takes them: `{name, mean, spread}`, mean and spread of L, a, b |
| `POST /adjust/colours/file?name=` *server* | a picture file | The same of a file; nothing is kept |

## Export

Pictures of the library written out as PNG, JPEG or WebP (`app/server/src/export.rs`); the library's own files are only read. `settings`: `format` (`png`, `jpeg`, `webp`), `quality` (60 to 100, 92), `lossless`, `long_side` (512 to 8192; a picture is never made larger), `words` (keep the generation settings or take them off; must be said), `names` (a pattern of `{seed}`, `{id}`, `{n}` and `{date}`; `{seed}` by default), `mark` {`kind` (`none`, `text`, `picture`), `text`, `font`, `colour`, `edge` (`none`, `outline`, `shadow`), `picture` (a kept watermark's name), `place` (`top-left` to `bottom-right`, `centre`), `margin` (0 to 25), `size` (1 to 50), `opacity` (0 to 100)}; the margin and size are shares of the picture's short side, in percent.

| Route | Body or query | What it does |
|---|---|---|
| `GET /export/fonts?text=` *server* | | `fonts`: the fonts of this computer a text watermark can be drawn in; `lacking`: by font, the letters of `text` it has none for |
| `GET /export/marks` *server* | | `marks`: the watermark pictures kept in `<data>/marks` |
| `POST /export/marks?name=` *server* | a picture file | Kept as a watermark picture (a PNG with its alpha) under a name not taken: `name`, `marks` |
| `POST /export/marks/delete` *server* | `name` | Let a watermark picture go: `marks` |
| `POST /export/preview` *server* | `id`, `settings` | The picture as it would be exported, 768 px a side at most, a PNG (alpha on white); its exported size in the `x-nyxd-size` header |
| `POST /export/start` *server* | `ids` (1 to 2000), `settings`, `to` (`download`, `folder`), `folder` (a full path, made when missing; `exports/<today>` of the library when left out) | Start an export: `run` {`id`, `total`, `done`, `state` (`running`, `done`, `failed`, `cancelled`), `why`, `file`, `file_name`, `folder`, `names`, `words_left_out`}. 404 for a picture not in the library |
| `GET /export/run/{id}` *server* | | `run`: how it goes. 404 for an export not known |
| `POST /export/run/{id}/cancel` *server* | | Stop it before its next picture. 404 when it is not running |
| `GET /export/run/{id}/file` *server* | | The file of a done export to download: the picture, or a `.zip` of many |
| `POST /export/run/{id}/show` *server* | | Open the folder it wrote into. 404 when it wrote into none |

## Add-ons

An add-on is a folder of `<data>/addons` with a manifest (`nyxdiffusion/addons.py`, `app/server/src/addon_store.rs`). After each change the engine is told (`/worker/addons/changed`) and loads their sampling options, steps of Adjust, tools of Fix and code again; the server reads the steps of Adjust of those that are on and trusted, so a stack can name them as `addon:<id>:<name>`, and `GET /options` lists them for the page as `adjustAddons` (`op`, `label`, `description`, `addon`, `fields`); the tools of Fix as `fixAddons` (`tool`, `label`, `description`, `addon`, `icon`, `mask`, `words`, `model`, `fields`), run by `POST /fix/addon` (engine): `id`, `tool`, `settings`, `words`, `strokes` and `mask` (as Repaint's), `count` (1 to 4), `seed`; a job of kind `addon_tool` whose pictures are variants (`params.addon_tool`), kept with `/promote`. 404 for a tool not loaded, 400 for settings out of their limits or no spot painted. A station's page is served by the server alone, `GET /addons/<id>/station/<name>/<path>`, while its add-on is on and trusted as it is now: its own files only (no empty, dot, backslash or colon parts, a page's ending, no links), with a policy that lets it load its own files and data or blob URLs and make no requests (`connect-src 'none'`), `Access-Control-Allow-Origin: null` for its sandboxed frame; 404 for anything else.

| Route | Body | What it does |
|---|---|---|
| `GET /addons` *server* | | `addons`: each with its manifest (`id`, `name`, `version`, `author`, `url`, `license`, `description`), `contents` (how many locales, themes, packs, cards, LUTs, fonts, looks, recipes, sampling options, steps of Adjust, tools of Fix, stations, mock-ups and setups it has), `stations` (`name`, `label`, `description`, `icon`, `page`, `asks`), `on`, `cover`, `code`, `trusted`, `problem` (why it cannot be read) and `failed` (why the engine could not load one that is on) |
| `GET /addons/{id}/cover` *server* | | Its cover picture |
| `POST /addons/stage` *server* | a `.zip` | Unpacked into `addons/.incoming` and checked, waiting to be confirmed: `token`, `addon`, `replaces`. 400 with the reason it is refused |
| `POST /addons/confirm` *server* | `token`, `trust` | Moved in, in place of one of its id, and switched on: `addon`, `addons`. Code not trusted is refused 409 with `trust: true` until it is sent with `trust` |
| `POST /addons/cancel` *server* | `token` | The staged add-on dropped: `addons` |
| `POST /addons/switch` *server* | `id`, `on`, `trust` | On (checked first) or off; code not trusted as it is now goes on only with `trust` (409 otherwise): `addons` |
| `POST /addons/remove` *server* | `id` | Switched off, its trust forgotten and its folder deleted (or hidden and deleted at the next start when a file of it is in use): `gone`, `addons` |
| `POST /addons/folder` *server* | | Open the add-ons' folder, made first when there is none |

## Other sources

Asked only when the page asks; each needs no engine but `POST /hf/download` and `/kits`, which need the host's folders. Files go through the download line of `/civitai/downloads` (`downloads.rs`), each answer of a download being its jobs there.

| Route | Body or query | What it does |
|---|---|---|
| `GET /hf/key`, `POST /hf/key` *server* | `key` (empty: taken away) | Whether a Hugging Face token is set (`set`, `from` `environment` or `file`, `end`: its last four characters), and setting it; 400 for one that does not start with `hf_` or that the Hub refuses. It goes only to the Hub's own host |
| `GET /hf/account` *server* | | Whose the token is: `known`, `name` |
| `GET /hf/filters` *server* | | The Hub's own `purposes`, `libraries` and `licenses`, each `id` and `label` |
| `GET /hf/search` *server* | `q`, `purpose`, `type`, `format`, `tags` (by commas), `all` (also what does not run here), `sort` (`downloads`, `likes`, `trendingScore`, `lastModified`), `cursor` | Models on the Hugging Face Hub: `models` (each `id`, `downloads`, `likes`, `pipeline`, `tags`, `gated`, `updated`, `baseModel`, `picture`, `adult`) and `next`, the next page's cursor |
| `GET /hf/model` *server* | `id` (`owner/name`) | What the repository is (`rev`, `gated`, `pipeline`, `language`: it writes text, which nothing here runs, `tags`, `license`, `downloads`, `likes`, `updated`, `token`, `picture`, `memory`: the video card's) and its model files, each `path`, `size`, `sha256`, `kind` (where it likely goes), `split` and `here` (the file that is here already) |
| `POST /hf/download` *server* | `id`, `path`, `kind` (`checkpoints`, `loras`, `embeddings`, `diffusion_models`, `text_encoders`, `vae`), `folder` (under the host's first folder of the kind) | The file into that folder, checked against its sha256 (else its size). 400 for a file that is not a model, one part of a split model, or a gated repository without a token; 404 for a file the listing has not |
| `GET /kits` *server* | | The sets of models the optional tools need, and the ones offered to one who has no model yet: `anime`, `photo`, `edit`, `light` (`app/server/src/kits.json`): `kits`, each `id`, `name`, `license`, `size`, `missing` (bytes still to fetch), `ready` and `files` (each `name`, `size`, `here`, `folder` it goes to, `path` where it is, `page` on Hugging Face). A file is known by its name and size, a large one by its size under any name, or by the size of another precision of it (`also`) |
| `POST /kits/install` *server* | `id` | The files of the set that are not here into the download line, at a fixed revision and checked against their sha256: `jobs` (of `kind` `kit`), without those already on their way. 400 where another file of that name stands or the host has no folder for one; then nothing is fetched. 404 for an unknown `id` |
| `POST /kits/folder` *server* | `id` | Open the folder the set goes to, made first when there is none |
| `GET /fonts/catalog` *server* | `q`, `category`, `subset` | Google's fonts on Fontsource (kept a day): `fonts` (each `id`, `family`, `category`, `subsets`, `weights`, `styles`, `variable`, `license`, `fetched`) and `total` |
| `POST /fonts/download` *server* | `id` | A family's files and its licence's text from Google's fonts repository into `<data>/fonts/<family>/`, for Letter and the text tool: `family`, `folder`, `jobs`. 400 for a licence other than OFL, Apache or Ubuntu, or a family that is there already |
| `GET /hdri/catalog` *server* | `q`, `category` | Poly Haven's HDRIs (CC0, kept a day), for the 3D station: `hdris` (each `id`, `name`, `categories`, `tags`, `fetched`, the sizes fetched) and `total` |
| `POST /hdri/download` *server* | `id`, `resolution` (`1k`, `2k`; 1k) | The `.hdr` into `<data>/hdri/<id>_<resolution>.hdr`, checked by its size. 400 when it is there already |
| `GET /hdri/list` *server* | | `hdris`: those fetched, each `id`, `resolution`, `file` |
| `GET /hdri/file` *server* | `name` | The file of one fetched, for the 3D viewer |
| `GET /tags/refresh` *server* | | How the refresh of Danbooru's tags stands: `state` (`idle`, `running`, `done`, `failed`, `cancelled`), `phase`, `pages`, `of`, `tags`, `aliases`, `error`, `updated` (when the list on disk was written), `file` |
| `POST /tags/refresh` *server* | `most` (1000 to 100000, the most when not given) | Start it in the background: the most used tags and their active aliases written as `<data>/tags/danbooru.csv`, the old list kept until everything came. 400 while one runs |
| `POST /tags/refresh/cancel` *server* | | Stop it: `cancelled` |

## Settings

How the page is laid out (`app/server/src/setups.rs`, held to `nyxdiffusion/setups.py` by `tests/test_setups_rust.py`; `ui/src/lib/layout.ts`). All of these are answered by the server. A setup is `{"kind": "nyxdiffusion-setup", "version": 1, "name", "note", "known": [every part the page had], "places": {place: {"order": [ids], "hidden": [ids], "columns"?: 1 | 2}}, "start"?: station}`. Places now: `stations`, `fixTools`, `request` (the fields of the request form; `columns` for its numbers and lists), `compose` (the blocks of Compose's right column), `fixPanel` (the sections of the panel of Anatomy in Fix). The page leaves out ids it does not have and shows ids not in `known` in their usual place. `GET /options` says the setup in use as `setup` (null: the usual layout).

| Route | Body | What it does |
|---|---|---|
| `GET /setup` *server* | | `setup`: the one in use, or null |
| `POST /setup` *server* | `setup` (null: the usual layout) | Use it; kept as `setup.json` of the data folder |
| `GET /setups` *server* | | `setups`: those kept, newest first, then those of add-ons (with `addon`) |
| `POST /setups/save` *server* | `setup` | Keep it under its name |
| `POST /setups/use` *server* | `id` | Use a kept one |
| `POST /setups/rename` *server* | `id`, `name`, `note` | |
| `POST /setups/delete` *server* | `id` | Not one of an add-on |
| `GET /setups/{id}/file` *server* | | The setup as a `.nyxd-setup.json` download |
| `POST /setups/import` *server* | a setup file (64 KB at most) | Keep it; it is not used until asked |

## Recipes and statistics

| Route | Body | What it does |
|---|---|---|
| `GET /recipes` *server* | | `recipes`: those kept, newest first, then those of add-ons (with `addon`) |
| `POST /recipes/save` *server* | `name`, `note`, `request`, `finish`, `axes` | Keep the way of working the forms hold now (checked against the host's facts: 503 with no engine, 502 when it never answered) |
| `POST /recipes/from` *server* | `id`, `name`, `note` | Keep how a picture was made, its seed included; 404 for a picture not in the library, 503/502 as above |
| `POST /recipes/use` *server* | `id` | The recipe made ready for this host: the request, the finishing, the axes, and `notes` on what was replaced. Makes nothing; a look the recipe carries is kept in Adjust's Looks (an equal one is not kept twice). 404 for no such recipe, 503/502 as above |
| `POST /recipes/rename` *server* | `id`, `name`, `note` | An add-on's recipe is kept here under its id, and shown instead |
| `POST /recipes/delete` *server* | `id` | Not one of an add-on |
| `GET /recipes/{id}/file` *server* | | The recipe as a `.nyxd.json` download |
| `POST /recipes/import` *server* | a recipe file (512 KB at most) | Take a recipe file in |
| `POST /library/search` *server* | `words`, `card` `{source, name}`, `model`, `lora`, `since`, `until` (seconds since 1970), `mark` (`picked`, `rejected`, `unmarked`), `offset`, `limit` (60 by default, 200 at most) | The pictures of the sheets still kept that match, the newest first (`nyxdiffusion/library_search.py`): `pictures` (each its record, with `final` the newest version of a picked one), `total`, `gone` (how many matched but were thrown away with their old sheets) and `choices` (the checkpoints, LoRAs and cards of the pictures kept, with counts, and the first and last date). Words are all found in the words or the negative, case aside; a checkpoint by its file |
| `GET /stats` *server* | | How often each card and each value of a setting was used, picked and rejected |

## Worker routes

For the engine and the server alone: each takes only the run's worker key (`x-nyxd-worker-key`). Those the server answers are asked by the engine at `NYXD_SERVER`; those the engine answers are asked by the server.

| Route | Answered by | What it does |
|---|---|---|
| `GET /worker/jobs` | server | The job line as the engine's `Queue.state()` and `busy()` gave it: `jobs`, `busy` |
| `POST /worker/jobs` | server | `{kind, request, total}`: a job asked for, its pictures' requests drawn by the server (`cells`): `job` |
| `GET /worker/jobs/next` | server | The oldest waiting job, now running, or none after up to 25 seconds |
| `POST /worker/jobs/{id}/yield` | server | The job asked meanwhile that goes first, or none |
| `POST /worker/jobs/{id}/said` | server | `{job}`: how a job ended, or what it holds now |
| `POST /worker/pictures/keep` | server | A picture the engine made (4 bytes of length, that much JSON, then its RGB and alpha bytes), kept with its PNG, its thumbnail and its row, a film's, sound's or mesh's file beside it: `record` |
| `POST /worker/pictures/carried` | server | A picture shown half-way, made whole: `record`, null for one that is not there |
| `POST /worker/adjust/grade` | server | One picture of a job of kind `adjust` (see `/adjust/every`) |
| `POST /worker/relight/painted` | server | Light's painted strokes as a map (see Fix) |
| `GET /worker/jobs/live` | engine | The jobs the engine runs now, as they are, and the loaded checkpoint: `jobs`, `model` |
| `POST /worker/jobs/stop` | engine | `{job, interrupt}`: a job it runs was cancelled on the page |
| `GET /worker/addons/failed` | engine | `failed`: why each add-on that is on could not be loaded |
| `POST /worker/addons/changed` | engine | An add-on was switched, added or removed: what the add-ons give is loaded again; `failed` |
| `POST /worker/adjust/addon` | engine | The steps of add-ons of an Adjust stack on the picture the server has drawn the rest of: `plane` (float32 RGB, little-endian, base64), `w`, `h`, `steps`, `seed`, `full`, `scale`; the `plane` back the same way, or `error` |
| `POST /worker/colour` | engine | Fix's Colour (see Fix) |
| `POST /worker/depth` | engine | `{id}`: the picture's depth by the host's first depth reader, near bright, a grey PNG in base64 of its size, and `by`; `map` null when there is no depth reader. 404 for a picture not in the library |
| `POST /worker/figure` | engine | `{ids}`: for a collage, the figure of each picture as a grey PNG in base64 (`masks`), and `model`, whether there is a background removal model |
| `POST /worker/subject` | engine | `{id}`: for Frame's fit and Adjust's focus, `box`, the picture's subject as [x0, y0, x1, y1] in its pixels, and `by`: the surest body the detectors find (`body`), else the figure (`figure`), else the surest face widened to the shoulders (`face`); null and `""` when nothing is found. 404 for a picture not in the library |
