# HTTP routes

Everything is under `/nyxdiffusion` on the app's server, `http://127.0.0.1:8190/nyxdiffusion/...` by default. The page, `/static/*`, `/themes`, `/locales`, `/locale` the setups, Adjust's looks, the keeping of recipes (listing, renaming, deleting, taking in, handing out) and the library's own routes and every other route marked *server* below (the sheets and the tray, marks, versions, search, statistics, the files of pictures, films, sounds and meshes, taking pictures in, reference cards, collages, mock-ups, add-ons, LUTs and Adjust's pictures) are answered by the server itself (`app/server`, Rust; `library.rs` reads the engine's `library.db`, `grade.rs` puts Adjust's changes on a picture as the engine's `adjust.py` does); every other route goes on to the engine (`nyxdiffusion/engine.py`), whose table is `routes()` in `nyxdiffusion/web.py`, each route a plain function of `Works` that returns `(status, body)`. While no engine runs, those answer 503.

- A `GET` takes its values from the query, a `POST` from a JSON body, unless the table says the body is a file.
- JSON answers are sent with `Cache-Control: no-store`. An error is `{"error": "..."}` with a 4xx status, in words meant for the user.
- The server listens on 127.0.0.1 only and answers only this computer's own page: a request whose `Host` is not `127.0.0.1`, `localhost` or `[::1]` (a DNS name pointed at this computer by another site), or whose `Origin` is another page's, gets 403. The engine behind it answers only requests carrying the key the server got for this run (`x-nyxd-worker-key`, from `NYXD_WORKER_KEY`), so a page cannot go round the server to the engine's port. There is no access from other computers.

## The page

| Route | What it gives |
|---|---|
| `GET /ui` | The page |
| `GET /static/...` | The built files of the page, from `ui/dist` |

## What the engine has

| Route | What it gives |
|---|---|
| `GET /options` | `host`, `names` (which names of ComfyUI are a sampler or a schedule the A1111 family calls otherwise), `model`, `models`, `loras`, `loraAliases` (other names the host takes for a LoRA in a prompt, each to its name in `loras`: the A1111 family's aliases from a LoRA's `ss_output_name`; empty on the engine), `samplers`, `schedulers`, `upscalers`, `modelDefaults` (each model's family and starting settings), `sampling` (the sampling options in the order they go on: `name`, `label`, `models` `unet`/`dit`/`any`, `hosts` `both`/`comfy`, `clash` `bound`/`regions`, `regionLora`, and `settings` with `key`, `label`, `kind` `number`/`bool`/`choice`, `default`, `min`, `max`, `whole`, `choices`), `checkpointDefaults` (a checkpoint's own settings from its note), `checkpointLines` (the line of models each checkpoint belongs to: `defaults.line` of its note, else Civitai's `baseModel` in its sidecar or its file's name), `defaults` and `settings` (the form as new and as it was last), `finish` and `finishBase`, `limits`, `variation`, `detail`, `repaint`, `redraw`, `extend`, `controls` (the guide types this host has, with their readers, models and settings), `tagger`, `captioners` (the captioners on disk, the first used unless another is asked for), `colour_models` (the DDColor files of the `colorization` folder, the general one first; [] where none is), `tipo` (the TIPO models on disk, the smallest first), `gguf` (GGUF models, `nyxdiffusion/gguf_models.py`: `can`, `installed`, `download`, and `waiting`, the GGUF models found that wait for the loader), `axes`, `descriptions` (what every setting means, `nyxdiffusion/describe.py`) |
| `GET /host/facts` *server* | | What a request is checked against: `model`, `models`, `loras`, `vaes`, `samplers`, `schedulers`, `upscalers`, `defaults` (the host's own sampler and schedule), `batches`, `transparent`, `merges`, `detail` and `detectors`, `controls`, `references` (the ways of following a reference picture for each model, `""` for the loaded one), `sampling` (the add-ons' sampling options), `samplingOptions` (every sampling option in the order they go on, built in or added: `name`, `settings` as `[setting, default, lowest, highest]`), `modelFolders` (`{checkpoints, loras, embeddings}`: the folders each kind is kept in, for `GET /models`), `unlistedReferences` (the ways for a model the host does not list) and `rev`, a hash of all of it. The server asks the engine (`Works.host_facts`) and keeps the answer 2 seconds, then asks again with `?rev=`, which the engine answers `{rev, same: true}` when nothing changed; while the engine does not answer it gives the last facts. 503 with no engine, 502 when the engine never answered |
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
| `GET /civitai/model` *server* | `id` | A model's versions, files, trigger words and example pictures with their settings as a request takes them |
| `POST /civitai/download` *server* | the version and file | Download into the folder of the models for that kind, with a preview and a sidecar `.json`; the sha256 checked, nothing overwritten |
| `GET /civitai/downloads` *server* | | The download queue |
| `POST /civitai/downloads/cancel` *server* | the download | |
| `POST /civitai/installed` *server* | `kind` | The installed models of a kind that Civitai knows by their sha256, and which have a newer version. Sends those sha256 to Civitai, only when asked |
| `GET /civitai/key`, `POST /civitai/key` *server* | | Whether a key is set (its last four characters only), and setting it. It is sent only as a header, only to Civitai |
| `POST /civitai/post/preview` *server* | `ids` (up to 20), `title`, `detail`, `tags`, `words` | What a draft post would be, and a token of it. Sends nothing |
| `POST /civitai/post` *server* | the same, with the token | Upload the pictures and make the post, always as a draft: publishing is done on Civitai's site |

## Merge

Where `options.merge.can`. A recipe (`nyxdiffusion/merging.py`): `{a, b, c, method, ratio, blocks, clip, loras}`; `method` `sum` (A·(1 − r) + B·r) or `difference` (A + (B − C)·r); `blocks` `{BASE, IN00…, M00, OUT00…: r}` in place of `ratio` for those blocks; `clip` the text encoder's share; `loras` `[{name, weight}]` baked in. `b` may be empty when there are LoRAs: they are baked into `a` alone.

| Route | Body or query | What it does |
|---|---|---|
| `GET /merge/blocks` *server* | `model` | `{blocks}`: the blocks of a checkpoint's UNet that take shares of their own; `[]` for one merged as a whole |
| `POST /merge/save` | `merge`, `name` | A `merge_save` job: the checkpoint written to `NyxDiffusion/` of the checkpoints folder `a` is in, with `NAME.json` beside it and `sd_merge_recipe` in its header; `{job, file}`. 400 when a file of that name is there |
| `POST /merge/extract` | `tuned`, `base`, `rank` (4 to 256, 32), `name` | A `lora_extract` job: the difference as a LoRA with kohya's names, written to `NyxDiffusion/` of the LoRA folder beside `tuned`'s |

A done job's `notes` say `{file, kind}`.

## Jobs

| Route | Body | What it does |
|---|---|---|
| `GET /jobs` *server* | | `jobs`: each with `id`, `kind`, `state`, `total`, `done`, `progress`, `error`, `pictures`, `sheet`, `notes` (what a job has to say besides its pictures: for a finish in tiles `plain`, how many pictures went the plain way, and `why`, each reason once; `{}` otherwise), `tiles` (a finish that goes over its pictures in tiles); and `model`, the checkpoint the host has loaded now. `state` is `waiting`, `running`, `paused`, `done`, `failed` or `cancelled`: only a `card_pictures` job pauses, between two cards, while the jobs asked meanwhile are made, then goes on by itself |
| `POST /jobs/cancel` *server* | `job` | A waiting job is dropped; a running one ends after the picture being made; a paused one ends where it is |
| `POST /sheet` | `request`; or `like`: `{id, strength, count}` | Ask for a sheet. A seed of -1 is settled here. With `like`, a sheet of pictures like that one. `request.seamless: true` makes pictures that tile, `"across"` joins their left and right edges only (a 360° panorama) (SD 1.5 and SDXL checkpoints; refused by the engine for others). `request.transparent: true` makes them with a transparent background (LayerDiffuse, SDXL checkpoints), where `options.transparent` says the host can: their PNGs have alpha, and finishing keeps it |
| `POST /gguf/install` | | Install the GGUF loader into the engine folder (the app's engine only, where `options.gguf.can` and not `installed`): a `gguf_install` job; `{installed: true}` when it is there already |
| `POST /matrix` | `request`, `x`, `y` | Ask for a sheet varied along axes. `y` may be left out. An axis is `{kind, values}` with `kind` one of `text`, `cards` (with `category`), `without` (no values: the request whole, then each of its cards left out in turn; two cards at least), `emotions` (values emotion names, `options.axes.emotions` the ones it knows, each put into the words with what draws it; any other value as written), `cfg`, `steps`, `sampler`, `lora` (with `lora`, values the weights), `lora_blocks` (with `lora`, values presets or block weights; where `loraBlocks.can`), `sampling` (with `option` and `setting`, values numbers, `off` and `on`; or without `option`, values naming options). A cards axis puts `xcards` / `ycards` in each picture's `matrix`: `{source, name}` per value, `null` for a value without a card |
| `POST /finish` | `ids`, `how` | Finish picked pictures: enlarge, go over, then the details. `how` may say `enlarge_only` (the upscaler alone), `pose` (keep the pose references and pose guides) and `tiles` (go over it in 1024 px tiles). A picture that cannot go in tiles (regions, a LoRA in a region, HyperTile, a pose kept) is finished the plain way: its record's `finish` has `tiles` false and `tiles_not`, the reason |
| `POST /finish/settings` *server* | `how` | Keep how pictures are finished with no finish, cleaned as `/finish` cleans it (against the host's facts: 503 with no engine, 502 when it never answered); `options.finish` gives it back after a reload or a new start. Answers `{finish}` |
| `POST /finish/folder` | `folder`, `how`, `prompt` | Take the pictures of a folder in as one sheet and finish them. Only from the machine the engine runs on |

A `request` has `prompt`, `negative`, `width`, `height`, `steps`, `cfg`, `sampler`, `scheduler`, `seed`, `count`, `model`, `cards` (each `{source, name}`) and `refs` (each `{id, kind, weight}`), and may have:

- `controls`: up to four guides (ControlNet units), each a reference card with a type, reader, model, weight, the steps it acts in, and its own settings and mask (`nyxdiffusion/controls.py`);
- `regions`: parts of the frame with words of their own (`nyxdiffusion/regions.py`);
- `sampling`: options of the host's own extensions, all off unless named: `deepshrink`, `hypertile`, `freeu`, `sag`, `pag`, `fresca`, `apg`, `tcfg`, `slg`, `perpneg`, each `true` or its settings (`nyxdiffusion/sampling.py`);
- `mix`: `{model, ratio}`, a second checkpoint mixed in for this pass only; a model of another kind (SD 1.5 into SDXL, an SDXL checkpoint into Anima) fails the job, checked by the weights' names and shapes in both files' headers (`nyxdiffusion/mixing.py`);
- `switch`: `{model, at}`, a second checkpoint the pass goes on with from a share of its steps;
- `batch`: pictures made together in one pass, 1 to `options.batch.most`, where `options.batch.can`; each picture is the one its seed gives alone, and has `batch` in its params. What `nyxdiffusion/batching.py` `why_not()` names goes one at a time, and so does a sampler not in `options.batch.samplers`;
- `merge`: a merge recipe (below) tried for this pass, nothing saved; its `a` becomes the request's `model`, and `mix` and `switch` are left out. Where the host cannot merge, or the recipe is wrong, the sheet is answered 400 with the reason.

`{sg:…}` and `{sgd:…}` tokens in the words draw a card for each picture, variants `{a|b}` and wildcard lists `__name__` (Dynamic Prompts' syntax, lists in `<data>/wildcards` and add-ons) an option or a line for each picture (the rules of `nyxdiffusion/wildcards.py`, drawn by the app's server when the sheet is asked for: `app/server/src/wildcards.rs`); `GET /options` has the lists in `wildcards`; `<lora:NAME:0@0,1@0.5>` changes a LoRA's weight over the steps (`nyxdiffusion/lora_steps.py`); `<lora:NAME:W:lbw=VALUE>` puts it on some blocks only, VALUE a preset (`ALL`, `NOSTYLE`, `STYLE`, `INALL`, `OUTALL`, `NONE`) or 12, 17, 20 or 26 block weights in sd-webui-lora-block-weight's order (`nyxdiffusion/lora_blocks.py`; where `GET /options` has `loraBlocks.can`).

## The library

| Route | Body | What it does |
|---|---|---|
| `GET /library` *server* | | `sheets` with their pictures, and `tray`: the picked pictures, each with `final` (its newest version), `last` (what made it: `finished`, `fixed`, `lettered`), `clean` (its newest version without lettering), `reached` (what made that one, `draft` for the picture itself), `relettering` (lettered once, with a newer version that has no lettering yet) and, when its newest clean version came from Adjust, `adjusted` {`from`, `stack`} |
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
| `POST /words/write-out` | `{words, width, height, seed, model?}` (seed -1: any) | `text` (the words with TIPO's after them), `added`, `model`, `seed`; 404 when no TIPO model is on disk (`options.tipo`) |
| `GET /tags/list` *server* | | `tags`: `[name, category, count, aliases]` offered while the words are typed, the most used first (the tagger's `selected_tags.csv` without its ratings, and the tagcomplete-format `.csv` lists of `<data>/tags`), `sources`, `folder` |
| `POST /describe` | a picture file, or `?id=` of one in the library; `?captioner=` a name of `options.captioners` | `text` (the picture in sentences), `captioner`, `device`; 404 when no captioner is on disk |
| `POST /folder/open` *server* | | Open the data folder on the engine's machine, only from that machine |

## Video

`options.video` says what the Video station has: `models` (`name`, `family`), `families` (each with `fps`, `sound`, `firstFrame`, `lastFrame`, `defaults` {`steps`, `fast_steps`, `seconds`, `width`, `height`} and `fast`, the fast LoRA on disk or `""`), `sizes`, `seconds` (the shortest and longest) and `most` (films of one sheet).

| Route | Body | What it does |
|---|---|---|
| `POST /video` | `model`, `prompt`, and any of `width`, `height`, `seconds`, `count`, `seed` (-1: any), `fast`, `first`, `last` (ids of pictures in the library) | A sheet of films as a job of kind `video`: `job`, `sheet`. Each film is the next seed. A picture to start on is used only by a family that takes one, a picture to end on only by MiniMax H3. 400 with no video model, an unknown one, no words, or a picture that is not in the library any more |
| `GET /videos` *server* | | `sheets` of films, newest first, each film with `video` {`frames`, `fps`, `seconds`, `sound`} and `finished` (the id of its newest finished version, or `""`); `keep` |
| `POST /video/finish` | `id`: a draft film | The film made again as it was asked, with the same seed and the full steps of its model, without the fast LoRA: a job whose film is kept as its `final` version. 404 for a picture that is not a draft film |
| `POST /video/frame` | `id`: a film; `at`: the second | The frame shown at that second as a picture of its own, picked: `picture`, its `params.frame_of` {`id`, `at`} naming the film |
| `GET /library/{id}/video` *server* | | The `.mp4` of a film, answered in ranges for a player |

## Audio

`options.audio` says what the Audio station has: `models` (`name`, `family`), `families` (each with `lyrics`, whether it takes words of a song, `seconds`, the shortest and longest, and `defaults` {`steps`, `seconds`}), `keys`, `meters`, `languages` and `most` (sounds of one sheet).

| Route | Body | What it does |
|---|---|---|
| `POST /audio` | `model`, `prompt`, and any of `seconds`, `count`, `seed` (-1: any), `steps`; for ACE-Step 1.5 `lyrics` (empty: an instrumental), `bpm`, `key`, `meter`, `language`; for ACE Music Flash `lyrics` only | A sheet of sounds as a job of kind `audio`: `job`, `sheet`. Each sound is the next seed. 400 with no audio model, an unknown one or no words |
| `GET /sounds` *server* | | `sheets` of sounds, newest first, each with `audio` {`seconds`, `rate`, `channels`}; `keep` |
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
| `GET /cards/find` *server* | `source`, `category`, `q`, `offset` | Cards of a pack and a category that match a search; each may be left out. They come grouped by pack and, in a pack, by category; `groups` names every group of the whole answer with its count |
| `POST /cards/compose` *server* | `prompt`, `negative`, `cards` | What a text and cards give together, to show before a sheet is asked for |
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
| `POST /regions/from-pose` | `ref`, `width`, `height` | Regions from the figures of a Pose reference card, read by the host's pose estimator with the card fitted to the frame: `map`, `figures`, `skeleton` and maybe `note` (`nyxdiffusion/pose_regions.py`) |
| `POST /pose/read` | `ref`, `width`, `height` | The figures of a Pose reference card in a frame of that size, to set its pose by hand: `{figures, width, height}`, each figure `{body: 18 points, left, right: 21 each or none, face}`, a point `[x, y]` in shares of the frame or `null`. A card that is a pose set by hand gives its own figures fitted to the frame; a picture is read by the host's pose estimator, and `note` says when it can read none |
| `POST /pose/save` *server* | `figures`, `width`, `height`, `name` | Keep a pose set by hand as a reference card of its own, its picture the skeleton as an OpenPose preprocessor draws it; four figures at most. `{card, cards}`; the card has `pose` |

## Fix

| Route | Body | What it does |
|---|---|---|
| `POST /fix/repaint` | `id`, `strokes`, `colours`, `prompt`, `count`, `strength`, `inpaint`, `soft` | Repaint a spot of a picked picture as several variants. None of them replaces the picture yet. `colours` are strokes painted solid before the pass. `take: true` takes the thing in the spot away instead: the spot filled from around it (LaMa when on disk, else OpenCV), then gone over at `strength` 0 to 0.8 (0.3 by default; 0 is the fill alone, one picture), `prompt` optional, no `colours`. `options.repaint.take` gives the strength, its limits and `lama`, LaMa's file or `""`. `mask`, a PNG data URL from `/fix/mask`, is a spot on its own or added to the strokes. `face`, a reference card's id, puts the face of that card on in the spot (not with `take`), where `options.repaint.face.can`: the face on the card is found by the face detector and followed by the model's own attention; `prompt` is optional, by default the picture's people and quality tags with `face, portrait`; `options.repaint.face.strength` is the strength it starts with |
| `POST /fix/mask` | `id`, and `points` `[{x, y, on}]` or `find` (`face`, `hand`, `body`) | A mask of a thing on the newest version of a picked picture: by clicks on it with SAM or SAM 2 (`on: false` marks what is not the thing), or every face, hand or body the host's detectors find. Answers `mask` (PNG data URL, white on the thing), `score` or `found`, and `model`. `options.repaint.mask` gives `sam`, the model folder or `""`, `finds`, and `cutout`, the background removal model or `""`. `find` `figure` and `background` use that model and give a grey mask, soft at the edge |
| `POST /fix/cutout` | `id` | The newest version of a picked picture with the background taken away: a PNG with alpha, by the host's background removal model (BiRefNet in the `background_removal` folder of the models). 404 with `error` when there is none |
| `POST /collage` *server* | `width`, `height` (256 to 2048), `background` (`{colour: "#rrggbb"}` or `{id}`), `pieces` `[{id, x, y, width, cut, flip}]` (at most 12, the first lowest; x and y the middle on the canvas) | Pictures laid on a canvas made into a new picture, picked: `{picture, tray, cut}`. `cut` says whether the host had a background removal model to cut the pieces out with; without one they go on whole. Its words are the pieces' then the background picture's, its settings those of the first piece |
| `GET /character/views` *server* | | The views of a character sheet in order, `[{key, label, words}]`: the words Change tells an edit model for each (`POST /fix/instruct` with `each`, one variant a view) |
| `POST /character/sheet` *server* | `ids` (2 to 6 pictures: Change's variants, or pictures of sheets taken as their newest version) | The views laid side by side, as tall as each other, on a light grey canvas at most 2048 wide: a new picture, picked, `{picture, tray}`; its words and settings those of the first view, `character_sheet` the count. 404 when a view is gone |
| `POST /worker/colour` *engine, the server's* | `id`, `model` (empty: the first of `colour_models`) | Always 200: `picture` (the version coloured, a PNG in base64 of its size) and `by` (the model), or `picture` null with `error` (no such picture or model, a file that is no DDColor) or without it (no model on disk) |
| `POST /worker/relight/painted` *server, the engine's* | `light` (its `painted`: `[{points: [[x, y]…] in shares of the picture, size: the brush's radius in shares of the long side (0.01 to 0.5), colour: "#rrggbb"}]`, at most 64 strokes and 4000 points), `width`, `height` (1 to 2048) | The light the strokes lay at that size, `{map}`: a PNG in base64, each stroke's colour full along its line and fading to its brush's edge. Light's own routes take the same `painted` in their `light` and keep it in the version's params |
| `GET /themes` | | `{themes: [{id, name, base, tokens, from}], folder}`: the themes made by others, of `<data>/themes` and then of the add-ons that are on (`from` the add-on's name, `""` for the folder); `tokens` only the page's own colour variables, each as `"H S% L%"`. `folder` is where a theme of one's own goes |
| `GET /locales` | | `{languages: [{code, name, from, count}], folder}`: the languages the page can be in besides English: the built-in ones, `<data>/locales` and the add-ons that are on, one row for each code (`from` `""` built in, `"own"` the data folder, else the add-on's name; `count` how many texts all its files have together). `folder` is where a translation of one's own goes |
| `GET /locale` | `code` | `{code, strings, server}`: the texts of one language, keyed by the English, the data folder's and the add-ons' files over the built-in one; `server` the sentences of the server (`nyxdiffusion/locales/server.json`) it has, which the page translates in every answer, exactly or with their `{0}` values found. 404 when there is no file of that code |
| `GET /mockups` *server* | | `{templates: [{id, name, width, height, from}]}`: the templates of mock-ups, the app's own (`poster`, `framed`, `phone`, `book`) and those of the add-ons that are on (`<add-on>/<name>`, `from` the add-on) |
| `GET /mockups/thumb` *server* | `id` | A small JPEG of a template |
| `POST /references/qr` *server* | `text` (up to 1000 characters) | A QR code of the text (error correction H, a white quiet zone, grey round it, 768 px) kept as a reference card: `card`, `cards` |
| `POST /pixel/preview` *server* | `id`, `source`, `pixel` {`block` 1–64, `colours` 2–64, `palette` `own`/`pico8`/`gameboy`/`grey`, `dither`, `large`} | The version as pixel art, a PNG at its small size (one pixel a block) |
| `POST /colour/preview` *server* | `id`, `source`, `colour` {`model`, `strength` 0–1.5} | The version coloured by the engine's DDColor (asked once per version and model, kept in memory) and mixed by the strength: a PNG |
| `POST /colour/keep` *server* | `id`, `source`, `colour` | The same kept as a new version: `picture`, `tray`; `params.colour` {`from`, `colour`} |
| `POST /pixel/keep` *server* | `id`, `source`, `pixel` | The version as pixel art kept as a new version: `picture`, `tray`; `params.pixel` {`from`, `pixel`} |
| `POST /mockup` *server* | `id`, `template` | The newest version of a picture put on a template: a PNG as large as the template, the middle of the picture cut to its place, in its perspective and under its light |
| `POST /fix/redraw` | `id`, `prompt`, `negative`, `strength`, `count`, `seed` | Redraw the whole picture with new words (image to image), as variants |
| `POST /fix/extend` | `id`, `sides` {`left`, `right`, `top`, `bottom`}, `prompt`, `strength`, `count`, `seed`, `inpaint` | Grow the canvas; the model draws the new margins. Variants larger than the picture |
| `POST /fix/promote` *server* | `id`, `variant` | A variant becomes the newest version of the picked picture |
| `POST /fix/keep` | `tool`, `session`, `id`, `from` | Keep what the anatomy tool, the text tool or the Letter station made of a picture. `from` is the version the tool was opened on; one that is not a live version of that picture is written as unknown |

Every new version records what it was made from: a finish its draft, a variant of Repaint, Redraw or Extend the version it was made from, a Keep its `from`, a grade its `source`. `GET /picture/versions` lists them.

The copied tools keep their own routes under their own prefixes: `/nyxdiffusion/anatomy/...`, `/nyxdiffusion/text/...` and `/nyxdiffusion/letter/...`. Each is answered by the tool's own code; the tools' repositories describe them.

Comic pages of Letter (`/nyxdiffusion/letter/page/...`) are the tool's own routes too, with these differences:

- `GET /letter/page/recent` *server* lists the pictures in the tray, each in its newest version with no lettering, instead of the host's outputs; `page/thumb` *server* and `page/open` take only files of the library.
- `page/export`, `page/saved` *server* and `page/load` keep pages in `letter/comic-pages/` of the data folder.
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
| `GET /adjust/looks` *server* | | `looks`: kept grades by name, without brush parts |
| `POST /adjust/looks/save` *server* | `name`, `stack` | Keep a look; answers `looks` |
| `POST /adjust/looks/rename` *server* | `name`, `to` | |
| `POST /adjust/looks/delete` *server* | `name` | Answers `deleted`, for `restore` |
| `POST /adjust/looks/restore` *server* | `look` | Put a deleted look back |
| `POST /adjust/every` | `look` {`name`, `stack`} | A job of kind `adjust`: every picture in work but kept comic pages gets a new version with the look. The engine runs the job and asks the server for each picture (`POST /worker/adjust/grade` {`id`, `source`, `stack`, `look`}, with the worker key): the server grades it and answers `picture`, the new version or null |
| `POST /adjust/folder` *server* | `folder`, `look` | The pictures of a folder taken in as one sheet, as `/finish/folder` does, and the look put on each in one job. The originals are only read |
| `POST /adjust/take-back` | `job` | Take back what such a job made: each version only while it is still the newest of its picture. Answers `taken`, `left`, `tray` |
| `GET /adjust/luts` *server* | | `luts`: the `.cube` files taken in |
| `POST /adjust/luts/add?name=` *server* | a `.cube` file | Take a LUT in; answers `lut`, `already`, `luts` |
| `POST /adjust/luts/delete` *server* | `id` | Answers `deleted` |
| `POST /adjust/luts/restore` *server* | `id` | Put a deleted LUT back |
| `POST /adjust/colours` *server* | `id` | The colours of the newest version of a picture as the `colour_match` step takes them: `{name, mean, spread}`, mean and spread of L, a, b |
| `POST /adjust/colours/file?name=` *server* | a picture file | The same of a file; nothing is kept |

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
