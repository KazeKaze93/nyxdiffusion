# NyxDiffusion

**English** · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

**[Download](https://github.com/KazeKaze93/nyxdiffusion/releases/latest)** · [Wiki](https://github.com/KazeKaze93/nyxdiffusion/wiki) · **[Roadmap](ROADMAP.md)** · [Discussions](https://github.com/KazeKaze93/nyxdiffusion/discussions)

**A free, open source desktop app that makes pictures on your own computer, and also video, sound and 3D models.**

Generate a batch of quick drafts, pick the best, and enlarge, retouch or letter only those. There is no node graph and no Python to install, and the models you have for ComfyUI, Forge or A1111 stay where they are.

Start here: [your first picture](https://github.com/KazeKaze93/nyxdiffusion/wiki/First-picture) · [coming from A1111, Forge or reForge](https://github.com/KazeKaze93/nyxdiffusion/wiki/Coming-from-A1111-Forge-reForge) · [coming from ComfyUI](https://github.com/KazeKaze93/nyxdiffusion/wiki/Coming-from-ComfyUI)

It runs on Windows; there are Linux packages too, untested on a real machine. The engine is its own: a pinned copy of ComfyUI's core run as a library, with no node graph and no node packs.

It is meant for any model family the engine can put together, not for one kind of picture: SD 1.5, SDXL and its v-pred models, Anima, Z-Image, FLUX.3 klein, FLUX.2 klein, FLUX.1, Chroma, Qwen-Image, Qwen-Image 2.1, Krea 2, MiniMax H3 Image, MOSS-Image, ERNIE-Image, Ideogram 4 and 4.6 and Ming-Image today.

![The way of work in three steps: a batch of drafts with some picked, a picked one after Hires fix, then lettered](docs/images/hero.jpg)

**[Watch it at work, 43 seconds on YouTube](https://youtu.be/SPy4vr-IcD0)**: 36 drafts, three picked for Hires fix, one finished with inpaint, with the real times on screen.

> **Status: in development.** Every station works in the app and is described below as it is today. What was tried, with which models, is said where it matters, and what is missing is listed under [Limits](#limits). What is planned next is in the [roadmap](ROADMAP.md).

## Contents

- [What it does](#what-it-does)
- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [Generate](#generate)
- [Models](#models)
- [Reference images](#reference-images)
- [The tray and the large view](#the-tray-and-the-large-view)
- [Hires fix and detailers](#hires-fix-and-detailers)
- [Fix](#fix)
- [Adjust](#adjust)
- [Letter](#letter)
- [Video](#video)
- [Audio](#audio)
- [3D](#3d)
- [X/Y/Z plot](#xyz-plot)
- [Recipes](#recipes)
- [Statistics](#statistics)
- [Catalog](#catalog)
- [Merge](#merge)
- [Settings](#settings)
- [Add-ons](#add-ons)
- [Where things are kept](#where-things-are-kept)
- [What leaves your computer](#what-leaves-your-computer)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [For developers](#for-developers)
- [License](#license)

## What it does

| | |
|---|---|
| **Drafts first** | One press makes one picture or a batch. Click picks, `X` rejects, `M` makes more like one of them. |
| **Hires fix for what was picked** | The picked drafts are enlarged with an upscaler and gone over by the model; detailers then find faces and hands and redraw them large, as ADetailer does. |
| **Styles** | Styles of CSV packs are chosen by a click and joined with your prompt by [Style Grid](https://github.com/KazeKaze93/sd-webui-style-organizer)'s rules; a set of them is kept as a preset. |
| **Prompt** | Tag autocomplete in every prompt field, a picture's tags or its description read off it, a short prompt expanded by TIPO, the A1111 prompt syntax, Dynamic Prompts' variants and wildcards. |
| **Models** | Checkpoints, LoRAs and embeddings with previews, trigger words, notes, favourites, a checkpoint's own settings, and how often each was used and picked. |
| **Sampling options and a refiner** | Deep Shrink, HyperTile, FreeU, SAG, PAG, NAG, Detail Daemon, CFG Rescale, step caches and the rest; a second checkpoint mixed in, or taking over the last steps. |
| **Speed** | Pictures shown at half of their steps and carried on in the background; a TensorRT engine for a series with one checkpoint and size. |
| **Reference images and ControlNet** | A picture followed for its pose, its character or its face, as the model can, and up to four ControlNet units, each showing what the model sees. |
| **Regional Prompter** | Two to four characters with prompts of their own: columns, rows, a 2 × 2 grid, a painted mask, or one region per figure of a pose. |
| **Fix** | Fifteen tools for a picked picture: anatomy ([sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix)), text in the picture ([sd-text-fix](https://github.com/KazeKaze93/sd-text-fix)), inpaint, retouch, outpaint, img2img, changes said in plain words, relighting, colorizing, LivePortrait, colour and tone, crop, motion, puppet warp and pixel art. Or the picture opened in Photoshop, Krita or GIMP, each save coming back as a new version. |
| **Before and after** | Any version of a picture beside the newest, side by side or under one line to drag. |
| **Letter** | Speech bubbles, captions, sound effects and whole comic pages, drawn with no model ([sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering)). |
| **Video** | Text to video, image to video, first and last frame, keyframes, a picture that speaks, motion taken from another video: MiniMax H3, Wan 2.1 and 2.2, Wan VACE, Wan Animate 2, SCAIL-2, HunyuanVideo 1.5, LTX-Video, LTX-2.3 and 2.5 with sound. Upscaling, frame interpolation, loops, an editor, Wallpaper Engine export. |
| **Audio** | Sounds and songs from text: Stable Audio 3 and Open, ACE-Step 1.5, ACE Music V1 Flash, MiniMax Music 3, YuE2. Speech in a ready voice or in the voice of a recording, by VoxCPM2, Qwen3-TTS, OmniVoice, Supertonic 3 and more. |
| **3D** | A model of an object from one picture: Hunyuan 3D 2.1, TRELLIS.2 and Pixal3D, saved as `.glb`. |
| **X/Y/Z plot** | Up to three axes, on one seed unless the seed is an axis, shown as a table, zoomed together, saved as one PNG with its headings. |
| **Library, recipes, statistics** | Every picture you picked is kept, and found by prompt, styles, model and date; a whole setup as one `.nyxd.json` file; which styles and settings get picked and which never do. |
| **Catalog** | Models found on Civitai and Hugging Face, downloaded into the right folder and kept up to date; draft posts to Civitai. |
| **Merge** | Checkpoints merged by blocks, LoRAs baked in, a LoRA extracted; compared on one seed before anything is saved. |
| **Add-ons, themes, languages** | Style packs, LUTs, fonts, tools, stations, layouts, themes and translations made by others, from a `.zip`, without a restart. |

## Requirements

| | |
|---|---|
| System | Windows 10 or 11, 64-bit. Linux x64 (glibc, WebKitGTK 4.1; Ubuntu 22.04 or newer): packages untested on a real machine, see [Install](#install). There is no macOS app |
| Graphics card | NVIDIA, GTX 16xx / RTX 20xx or newer (CUDA 13 no longer runs on GTX 10xx and older). AMD and Intel cards are not supported yet. Without an NVIDIA card everything runs on the processor, slowly: on a 12-core Ryzen 9 9900X an SD 1.5 picture (512 × 512, 20 steps) takes about 50 seconds, an SDXL one (832 × 1216, 25 steps) about 6 minutes |
| Video memory | About 4 GB for SD 1.5 and 8 GB for SDXL; 12 GB or more is better for Anima, Z-Image, FLUX.1, Chroma, FLUX.2 klein, FLUX.3 klein, Qwen-Image 2.1, MOSS-Image and ERNIE-Image, 16 GB for Krea 2, Qwen-Image, MiniMax H3 Image and Ideogram 4 and 4.6 (the last three also want 32 GB of RAM), less with their `.gguf` files |
| Driver | NVIDIA's 580 driver branch or newer; none for the processor |
| Memory | 16 GB; 32 GB is better for the larger models. On the processor SDXL took up to 34 GB and SD 1.5 up to 10 GB: with less memory than that, use SD 1.5 |
| Disk | About 5 GB beside the program: the program about 150 MB, its own Python about 4.5 GB. Pictures and downloaded models come on top. Your models are read where they are and not copied; only the support files you tick at the first start are |
| Models | SD 1.5 and SDXL checkpoints; also Anima, Z-Image, FLUX.1 (dev, schnell, Krea dev), Chroma, FLUX.2 klein 4B and 9B, FLUX.3 klein, Qwen-Image (the first and 2512), Qwen-Image 2.1, Krea 2, MiniMax H3 Image, MOSS-Image, ERNIE-Image (Turbo and the base), Ideogram 4 and 4.6 and Ming-Image, as `.safetensors` or as quantized `.gguf` files (the GGUF loader is installed from the form), see [Models](#models) |
| Python | Not needed beforehand. The app installs its own Python 3.12, with every package at a tested version, on the first start |
| Node.js | Not needed. The interface comes ready built |
| Optional | Detector models (YOLO) in the `ultralytics` folders of the models, for the detailers of Hires fix. Such a file is read as a model only: one with anything more in it is refused. The text tool's detector models, without which it finds text by looks alone. A WD tagger on disk, for reading tags off a picture and for checking regions |

## Install

NyxDiffusion is a program of its own, in its own window. It brings its own copy of ComfyUI's core (0.50.0) and runs it as a library in a process of its own: no node graph, no node packs. On Windows it installs with `NyxDiffusion_<version>_x64-setup.exe`, without administrator rights, and starts from the Start menu or the desktop. The installer is on the [releases page](https://github.com/KazeKaze93/nyxdiffusion/releases/latest). It is not signed for Windows, so SmartScreen may warn at the first start. [Check the file](https://github.com/KazeKaze93/nyxdiffusion/wiki/Install-on-Windows) against `SHA256SUMS` on the same page; if it matches, `More info`, then `Run anyway`.

On the first start it shows one screen, a picture beside a short form (the night picture with the dark look, the same scene in the morning with the light one), each choice filled in with what it finds on the machine:

1. The folder of models. It may be laid out as Stability Matrix's shared models (`StableDiffusion`, `Lora`, ...) as ComfyUI's `models` folder (`checkpoints`, `loras`, `diffusion_models`, ...) or as the `models` of A1111, Forge or reForge (`Stable-diffusion`, `Lora`, ..., with `embeddings` beside it): the layout is told from the folder, and what you download goes where that program reads it too. With no models yet, a new folder `Models` beside `Library` is chosen already and is made when you go on; any empty folder can be chosen instead.
2. Whether to copy, once, from a ComfyUI it finds: the models of the ControlNet preprocessors (the `ckpts` of `comfyui_controlnet_aux`), the text tool's detector models (those of sd-text-fix), the ComfyUI Style Grid's packs and thumbnails, and its `extra_model_paths.yaml`, whose folders of models the engine then reads too (a ComfyUI of Stability Matrix keeps its models elsewhere and lists them only there). From an A1111, Forge or reForge with Style Grid it finds, the Style Grid's packs (those beside `styles.csv` and in the extension's `styles/`) and thumbnails. Each install found is a line with its own box, all ticked at the first start and none when these settings are opened later; `Add another folder…` adds one it did not find. NyxDiffusion then does not need them again.
3. Whether to copy the pictures, recipes and notes of NyxxWorks, NyxDiffusion's earlier name.

Nothing in the folders it copies from is changed. Then it installs its own Python beside the program: Python 3.12 with every package at a tested version, about 3 GB downloaded, or about 500 MB when it runs on the processor (no NVIDIA card, or `Use the CPU only, without the graphics card` ticked). A stopped install goes on from where it was at the next start. A settings file of an earlier version that named a ComfyUI install is taken over: that install's `models` becomes the folder of models, and the one-time copy is made on the next start.

On Windows everything it keeps is beside the program unless you choose another place: `Library`, `Engine`, `Logs` and `settings.toml` (see [Where things are kept](#where-things-are-kept)); uninstalling leaves them. The tray icon shows the window, opens the pictures folder and the engine's log, puts together a report of a problem for GitHub (sent by you, signed in there), restarts the engine, and opens these settings again. Closing the window quits, and asks first while a job runs or a tool holds work that was not kept. When the engine stops on its own, the window says so with the last lines of its log.

For Linux (x64) the [releases page](https://github.com/KazeKaze93/nyxdiffusion/releases/latest) has an AppImage and a .deb, **untested on a real machine**: each is started on Ubuntu 22.04, 24.04 and 26.04 without a graphics card before a release, and was tried with an NVIDIA card only in Ubuntu 26.04 under WSL 2. The AppImage uses the graphics libraries of the desktop; on a system without them install `libegl1 libgles2 libgl1 libgbm1`. A .deb updates itself through the package manager and asks for your password. There it keeps everything in `~/.local/share/NyxDiffusion` (`$XDG_DATA_HOME`), as the install folder cannot be written. There is no macOS app.

**Updates.** The app looks for a new version on the project's GitHub releases 20 seconds after it starts and once a day while it stays open (`Check for updates at startup and once a day` in Settings › `Updates`, on at first), or when `Check now` is pressed there. A new version is told of once, on whatever station is open, and a dot stays at `Settings` until it is installed; with the option off there is neither. A version found is shown there with what is new in it, and the tray menu offers `Install NyxDiffusion <version>…`. Nothing is installed until you say so: it asks first, and says when a job is still running or a tool holds work that was not kept. An update carries the project's own signature, which is checked before it is installed (this is not the Windows signature the installer lacks); the app closes, the new version is installed and starts again. `Library`, `Engine` with its Python, `Logs` and `settings.toml` are kept. What is new in the version you have stands there too and can be read offline, and after an update a notice leads to it. A build made without the signing key cannot update itself: install the new version over the old one, which keeps the same folders.

## Quick start

1. Start NyxDiffusion from the Start menu. Its window opens once the engine is up. It opens on Generate; `Opens on` in Settings › Appearance chooses another station or the last one open. `Restore the last session` beside it says what comes back: everything, only the model with its LoRAs and settings, or nothing. After a recipe the second choice also brings back what the recipe set, its words and Hires fix among it.
2. No model yet? Press `Choose a model` on `Generate`. DreamShaper 8 is the smallest (2 GB) and runs on nearly any card; the others draw better and need more video memory. If you have models, the first screen asked for their folder.
3. On `Generate`, write a prompt at the right, choose styles if you like, and press `Generate` (`Ctrl+Enter` does the same). The pictures appear under `Results`. On another station, one notice says when all of it is ready and leads there; `Hires fix` has its own.
4. Click the ones worth keeping. They go to the tray at the bottom and stay there, also after a restart. Drafts you did not pick are deleted in time, see [Results](#results).
5. To save one, point at it and press `Download`: a PNG with its prompt and settings lands in your Downloads folder. `Export…` in the large view (a double click) can leave those out.
6. To make them larger, press `Hires fix` in the tray. Each picked draft is enlarged and detailed. The result stands in the draft's place, in the tray and under `Results`, marked `Hires fix`, until you take it off; pressing `Hires fix` again leaves it alone.
7. Point at a picture, in the tray or under `Results`, and send it to `Fix`, or to `Letter` for a comic. `Keep` in the top bar puts the result back into the tray.

With no model at all, `Generate` offers five to start with, for anime, for photos, for detail and lettering, for editing by words and for weaker video cards; one button downloads one and fills in its settings. The first two offer a choice of model: Anima, NoobAI XL, Illustrious XL, Pony Diffusion V6 or Animagine XL for anime, Z-Image Turbo or RealVisXL for photos. Each says whether it takes words or tags, how large it is and which LoRAs are made for it. Several can be ticked and downloaded together: a file they share comes once, the whole size and the free space are shown first, and a download that was stopped, or cut by closing the program, goes on from where it was. `About the model` tells the architecture, the size it works at, the video memory, the LoRAs that fit and how to write a prompt for it. The same list is in the Catalog, under `Where to start`.

Settings you want to keep can be pinned: point at the model, size, steps, CFG, sampler, schedule type, seed or batch count in `Generation settings` and press the pin over it, or `Alt+P` in the field. A recipe, a picture's settings, a Civitai example or another model then leave it as it is, and the notice says which were left. You can still change it by hand. VAE, clip skip and the other settings of the model go with the pinned model.

`Ctrl+K` from any place opens quick find: a few letters of a station, a tool of `Fix`, an action or a setting, and Enter goes there. The names of A1111, Forge and ComfyUI work too: `PNG Info`, `Extras`, `Checkpoint Merger`, `KSampler`, `preset`.

The queue stands in the top bar of every station while anything is made or waits: what it is, which station asked for it and its own prompt. The cross takes out one waiting job, `Remove all waiting` all of them, and `Stop` ends the one being made. `Cancel` beside `Generate` is only for what was asked for there: it does not touch a film or a job of `Fix`.

The rail at the left holds the stations: `Generate` and `Fix`, then `X/Y/Z plot`, `Letter`, `Video`, `Audio` and `3D`; lower down `Library`, `Recipes`, `Statistics`, `Catalog`, `Merge` and `Add-ons`; `Settings` at the foot. In a low window the lower group folds under `More`. The logo at the top opens the list of layouts. The top bar says where you are and which checkpoint is loaded.

Point at a setting, and the foot of its panel explains it.

## Generate

![Generate: the list of models and styles, the styles as tiles, the prompt and settings at the right](docs/images/compose.jpg)

The middle shows the `Styles` to choose from or the `Results`; the prompt and settings stay at the right. The list and the panel at the right each fold away by the button in their heading; `Styles` and `Results` remember this apart, and nothing typed is lost. With the panel folded, a small `Generate` stays at the edge.

### Styles

- A style is one row of a styles CSV of the A1111 family. **Style pack** at the left chooses one pack or `All packs`; the choice is remembered (a start opens no category of it), the categories under it and the search work inside it. Drag the edge of the list to make it wider.
- A click adds a style, one more removes it. The number on a chosen tile is its place in the prompt. The star makes it a favourite.
- `Size` over the tiles: S is the name alone, M the preview or what the style is, L also its tags with their weights and its negative prompt.
- `Presets` are named sets of styles, added to the prompt or put in its place in one click; Style Grid's `presets.json` can be imported, and those it has deleted are found in its backups.
- A preview is one you chose, one made for the style, or the thumbnail Style Grid already has. `Make previews…` on a pack, a category, the favourites or a search makes the missing ones in the background; a generation asked for meanwhile goes first.
- A style is known by its pack and its name together: the same name in two packs is two styles.
- A style writes its tags into the prompt and the negative prompt as plain text, after what is there; a style with `{prompt}` stands around it. A tag that is there already is not written twice. What you change or add by hand is yours: a style taken off takes back only what it wrote and you left as it was.
- `Styles and LoRAs` shows everything the prompt is made of as chips in one row: styles, LoRAs, random styles. Point at a chip and its words are marked in both fields. Drag it to any place in the row, or press `Alt` with an arrow, and its words move in the prompt. `Ctrl+Z` in a field takes back the text and the chips together.
- `Full prompt` shows what the model is given: a repeated tag goes in once, with the higher weight; a negative tag the prompt asks for is left out.

Packs are read from `Library/style_grid` (the copy made on the first start) and `Library/styles` (put yours there). They are never written to.

### Prompt

- The A1111 syntax works: weights (on SD 1.5, SD 2, SDXL, Anima, FLUX.1 and Chroma: the text encoders of the other families do not read them, `(word:1.3)` goes in as `word`, and the form and the picture say so), `[a:b:when]`, `[a|b]`, `BREAK`; on SD 1.5, SDXL, Anima and Z-Image also a negative weight, `(hat:-1)` (NegPiP). The steps are counted as A1111 counts them: Hires fix goes on from the steps of the first pass (`[a:b:1.5]` changes half-way through it), and on Heun, DPM2, DPM++ SDE and DPM++ 2S a, which ask the model twice in a step, `[a:b:10]` changes at the fifth step.
- On SD 1.5 and SDXL also `a cat AND a dog:0.5`, where each part pulls the picture by its own weight, and embeddings written by their file's name alone. Other models read `AND` as a word and take no `BREAK`. What of a prompt could not be used is said when the picture is made and stands with it in the viewer.
- **Autocomplete** offers the trigger words of the chosen LoRAs, booru tags and styles in every prompt field. Up and Down move, Enter or Tab takes one, `Ctrl+Space` asks for it in a prompt written as sentences. With an Anima model an artist goes in as `@name`, the way Anima reads it, and `@` with the first letters finds artists; one written without it is named under the prompt. The tag lists are in `Settings` › `Tag suggestions`.
- **Random styles**: `{sg:lighting}` draws a style of that category for each picture, `{sgd:lighting}` deals them so that none comes twice before every one has come.
- **Variants and wildcards** as Dynamic Prompts writes them: `{red|blue|green}`, `{2$$hat|scarf|gloves}`, `{0.2::rare|common}`, `__places__` for a line of `wildcards/places.txt`.
- `Write it out` expands a short prompt with a TIPO model, when one is on disk (`config.json`, `model.safetensors`, `tokenizer.model`, `added_tokens.json` in a `TIPO` folder beside the model folders). It runs on the processor. TIPO-100M is Apache-2.0, the others are under the Kohaku License.
- `Open a picture…` in the tray, `Ctrl+O` or `Ctrl+V` puts a picture of your own to work: into the library and the tray, where `Fix` and `Letter` take it. Several at once come in as one batch under `Results` with none picked; dropped on the tray they go into it.
- A picture dropped on the prompt offers its tags; dropped on the tray, it goes to work; dropped on the page, it opens `File details`: the settings of a file of A1111, Forge, reForge, ComfyUI, SwarmUI, Fooocus, InvokeAI, NovelAI or NyxDiffusion, to take whole or line by line. From the A1111 family come also the variation seed, the second pass with its Hires steps, and the way it draws noise (its settings RNG and ENSD), which NyxDiffusion follows for that picture only: the sampling option `A1111 noise`. A file saved from here leads back to its picture, renamed, exported as a JPEG or without its settings all the same; one that was changed or saved again elsewhere is not recognised, and neither is one saved before 0.2.0. The checksums stay on this computer.

### Generation settings

The line above the button opens them: the prompt's side turns into a panel with `Model`, `Image`, `Sampling`, `Advanced` and `Performance`.

- **Batch**: `Batch count` and `Batch size` stand over the button, as in A1111: count passes of size pictures each (3 and 4 make 12), every one the picture its seed gives alone; a pass that runs out of memory is made again with half as many.
- **A second model**: mixed into the first, or taking over the last steps as a refiner.
- **Sampling options**, all off unless turned on: SAG, PAG, FreSca, APG, TCFG, Perp-Neg, Detail Daemon, NAG (FLUX.2 klein at CFG 1), skip-layer guidance (Anima, Z-Image, FLUX.1 dev, Chroma, FLUX.2 klein, Krea 2, MOSS-Image, ERNIE-Image, Ideogram 4); CFG Rescale, Dynamic Thresholding, AutomaticCFG, Skimmed CFG; Deep Shrink, HyperTile, FreeU; Cutoff; Skip late CFG, DeepCache, EasyCache, LazyCache and Spectrum. What the model cannot take is not offered.
- Clip skip (SD 1.5, SDXL), a VAE of your choice, Shift for Anima, Z-Image, FLUX.1, Chroma, FLUX.3 klein, Qwen-Image, Krea 2, MOSS-Image and ERNIE-Image, Distilled CFG for FLUX.1 dev and Krea dev, v-pred for a checkpoint whose file does not say it.
- While a picture is being made, its tile shows it at every step. `Skip this one` drops a bad one and the rest of the batch goes on. Hires fix and detailers mark the spot they are working on. `Show each step on the tile` in `Settings` › `Appearance` turns this off.
- `Show pictures at halfway` shows each picture at half of its steps and completes it in the background. `TensorRT engine` (SDXL checkpoints) is built once for each set of checkpoint, LoRAs and size; a step then takes about 45% less time. It is for speed only, has nothing to do with Turbo LoRAs, and no recipe needs it.
- `Transparent background` (LayerDiffuse, SDXL only) needs `layer_xl_transparent_attn.safetensors` and `vae_transparent_decoder.safetensors` in a `layer_model` folder of the models.
- `Seamless tile` makes textures that tile, or a 360° panorama to look round in (SD 1.5 and SDXL, not with TensorRT).

### Results

![Results: the newest batch large, earlier ones under it, the tray at the bottom](docs/images/pick.jpg)

- The newest batch stands on top and is scrolled to. The size `Auto` fits the pictures to the room: one stands large, many make a grid.
- Click or `Space` picks, `X` rejects, `M` makes more like it (the same seed with a variation seed for each), `V` or a double click opens it large. `?` lists the keys.
- `New batch from the picked`, in the menu of a batch, makes a batch with the same settings and new seeds that leans to the pictures you picked: they are put in as Character references, three at most, and each new picture follows one of them in turn. The frame is laid out before they are followed, so the batch stays varied. Where the model or the batch cannot take them, the menu says why.
- Every batch is kept. `Settings` › `Storage` can keep the newest 12, 50 or 200 alone: then, when a new one starts, the unpicked drafts of the oldest are deleted, and `Batch history` warns before that. A library begun with 0.2.0 or older goes on with the rule it had, the newest 12 unless you chose another. When old drafts take much of the disk, the program offers once to clear them. The clearing never deletes a picture while it is picked, nor those you lettered, those a version, a video of the `Video` station or a 3D model was made from, or pictures you added from outside, which take no place among those kept. What a job in the queue needs stays until the job ends. X/Y/Z plots and comparisons of Merge are counted apart, as many of them: they never push drafts of Generate out, and what goes next is said on their own line.
- The pin on the line of a batch keeps that batch large and in sight while new ones come beside it, for example to compare ten weights of a LoRA with the first. One batch is pinned at a time. It stays over a restart and past the 12 kept batches, and its drafts are not deleted until it is unpinned.
- One job runs at a time, the rest wait. Every picture is a PNG with its parameters as the A1111 family writes them.

## Models

`Checkpoints`, `LoRAs` and `Embeddings` at the top of the list on `Generate` open the models of your folder as tiles.

- Search over names, trigger words and tags; filter by type (pictures, video, sound, 3D) and family; sort by folder, date or use. A press on a folder's name folds it. A click opens a model's details: its preview, description, trigger words, your note and, for a LoRA, its weight.
- `Delete` in a model's details, or the Delete key, puts the file with its preview and its settings file into the Recycle Bin (on Linux into the trash of the desktop); `Undo` brings them back. Several are ticked with Ctrl or Shift and a click. A question comes first when the model is loaded or lies in a folder other programs read too, and a separate one where no bin takes it. `Show in folder` opens the file's place.
- A model copied into the folder while the program is open is listed when you come back to the window. No restart is needed.
- LoRAs that are not of the checkpoint's family stand folded at the end: `Another model family, results may vary`, and `Do not fit this checkpoint` for another architecture. `Family`, on an SDXL checkpoint, says which LoRAs fit it: NoobAI and Illustrious count as one, and you can write a name of your own.
- A checkpoint's card says its family, its size, whether it is loaded, and how many pictures it made. The sliders on it choose it with its recommended settings: its own if it has any, else those usual for its family; `Undo` puts the form back.
- A checkpoint can keep settings of its own, used whenever it is chosen.
- `<lora:name:0@0,1@0.5>` changes a LoRA's weight over the steps. `Where it works` puts it on some blocks only, on SD 1.5 and SDXL: its style without its content or the other way round. The tag is that of sd-webui-lora-block-weight, `<lora:name:1:lbw=STYLE>`.

The folders are named here as in ComfyUI's `models`; in Stability Matrix's layout they have its own names (`StableDiffusion` for `checkpoints`, `Lora`, `DiffusionModels`, `TextEncoders`, `VAE` and the rest), in that of A1111, Forge or reForge theirs (`Stable-diffusion`, `Lora`, `VAE`, `ESRGAN`, `ControlNet`); the kinds a WebUI has no folder for keep ComfyUI's names there.

- **Checkpoints** of `checkpoints`: SD 1.5 and SDXL, loaded whole. FLUX.1 comes this way too: what such a file has inside is taken from it, and only a missing encoder or VAE from the folders beside.
- **Models loaded in parts**, of the families NyxDiffusion knows how to put together. Such a model is a file of `diffusion_models`; its family is told by the header of the file, not by its name. Beside it NyxDiffusion loads a text encoder and a VAE, as ComfyUI's own workflow for that family does; without one of them the job says which is missing.

  | Family | Text encoder (`text_encoders`) | VAE (`vae`) | The form starts with |
  |---|---|---|---|
  | Anima (Base, Aesthetic, Turbo) | `qwen_3_06b...` | `qwen_image_vae...` | 30 steps, CFG 4.5, `euler`, `simple`; a file with `turbo` in its name: 10 steps, CFG 1 |
  | Z-Image | `qwen_3_4b...` | `ae` | 25 steps, CFG 4, `res_multistep`, `simple`; a file with `turbo` in its name: 8 steps, CFG 1 |
  | FLUX.1 dev and Krea dev | `clip_l...` and `t5xxl...` | `ae` | 20 steps, CFG 1, Distilled CFG 3.5, `euler`, `simple`; a file with `krea` in its name: 28 steps, Distilled CFG 4.5; with `turbo`, `hyper` or `8step`: 8 steps |
  | FLUX.1 schnell | the same | `ae` | 4 steps, CFG 1, `euler`, `simple`; it has no Distilled CFG |
  | Chroma (HD, Base) | `t5xxl...` | `ae` | 26 steps, CFG 3.5, `euler`, `beta`; a file with `flash` in its name: 8 steps, CFG 1, `heun` |
  | FLUX.2 klein 4B and 9B | `qwen_3_4b...` for 4B, `qwen_3_8b...` for 9B (told by the header) | `flux2-vae...` | 4 steps, CFG 1, `euler`; a file with `base` in its name: 20 steps, CFG 5 |
  | FLUX.3 klein and its base | `qwen3vl_4b...` | `flux2-vae...` | 16 steps, CFG 1, `euler`, `simple`; the base, told by its header: 50 steps, CFG 4 |
  | Qwen-Image (the first, 2512) | `qwen_2.5_vl_7b...` | `qwen_image_vae...` | 1328 by 1328, 20 steps, CFG 4, `euler`, `simple`; a file with `2512` in its name: 50 steps; with `distill`: 15 steps, CFG 1; with `lightning`, `turbo` or `8step`: 8 steps, CFG 1; with `4step`: 4 steps |
  | Qwen-Image 2.1 | `qwen3vl_8b...` | `qwen_image_2.1_vae...` | 25 steps, CFG 1, `euler`, `simple`; a file with `turbo` in its name: 8 steps on its own schedule, `qwen_image_2.1_turbo` |
  | Krea 2 (Turbo, Raw) | `qwen3vl_4b...` | `qwen_image_vae...` | 8 steps, CFG 1, `euler`, `simple`; a file with `raw` in its name: 52 steps, CFG 4.5 |
  | MOSS-Image (SFT, Base) | `qwen3.5_9b...` | `flux2-vae...` | 25 steps, CFG 2.5, `er_sde`, `simple`, and block 22 left out of the negative's pass in the first half, as its template; a file with `turbo` or `8step` in its name: 8 steps, CFG 1, `euler`; with `4step`: 4 steps |
  | ERNIE-Image (Turbo) | `ministral-3-3b...` | `flux2-vae...` | 8 steps, CFG 1, `euler`, `simple`; the base (`ernie-image` in the name without `turbo`): 20 steps, CFG 4, and its makers count on 50 |
  | Ideogram 4 | `qwen3vl_8b...` | `flux2-vae...` | 20 steps, CFG 7, `euler`; it needs a second model beside it, the one with `unconditional` in its name |
  | Ideogram 4.6 | `qwen3vl_8b...` | `flux2-vae...` | 12 steps, CFG 1, `euler`, one model alone |
  | MiniMax H3 Image | `qwen3vl_32b_minimax...` | `minimax_h3_image_vae...` | 2048 by 2048, 6 steps, CFG 1, `euler`, `simple`, as its template |
  | Ming-Image (Design) | `ling_mini...` | `ming_image_vae...` | 12 steps, CFG 1, `euler`, `simple`; its flow shifted by the picture's size, as its template |

  Qwen-Image and Qwen-Image 2512 are alike inside, and so are the files distilled from them, so they are told by their names: if a file has another name, set the steps and CFG and press `Save current settings` for it. A model whose name says `edit` is taken for Qwen-Image-Edit. With a Lightning LoRA set 4 or 8 steps, as its name says, and CFG 1. LoRAs of Qwen-Image-Edit load on Qwen-Image too, but what comes out is not promised; those of Qwen-Image 2.1 do not fit.

  All of them at 1024 by 1024 but Qwen-Image and MiniMax H3 Image. The latter is made for large pictures: at 1024 a drawn figure may fall apart that is whole at 2048. It makes one picture at a time. FLUX.2 and both Ideogram 4 and 4.6 have a schedule of their own, set by the size of the picture, so there is no `Schedule type` with them. Ideogram 4 does not read a negative prompt; the form says so.

  FLUX.1 dev and Krea dev are alike inside, so Krea is told by its name: if a file has another name, set Distilled CFG and the steps and press `Save current settings` for it. At CFG 1 the negative prompt does nothing, and the form says so. Files in NF4 (bitsandbytes), and Fill, Canny, Depth and Redux are named and do not run.
- **GGUF models.** A model of these families may also be a quantized `.gguf` file in `diffusion_models` (Q8_0, Q4_K and the like), told by its header the same way, with the same text encoder and VAE. It is loaded by city96's ComfyUI-GGUF: the form offers to install that loader (about 1 MB, into `Engine/gguf`), and the GGUF models join the list once it is there. On an NVIDIA card the program keeps such a model unpacked while it fits there, with its LoRAs on, and then draws about as fast as the bf16 file; where it does not fit, Q4_K and the like take longer for each step. On the card this was measured on, an RTX 5080, int8 files were faster than every GGUF tried. So a GGUF is worth taking for room on the disk, for a computer short of RAM, or where there is no int8 or fp8 file. The Video station takes `.gguf` files of its families the same way, the two files of Wan 2.2 14B too.
- **Models of other families.** A picture model that is in no row above, but that ComfyUI knows (Stable Diffusion 3.5, Lumina Image 2.0, HiDream, HunyuanImage 2.1, OmniGen2, AuraFlow and others), is listed too, and the form says that it was not tried here. ComfyUI's own code is asked which text encoder reads its prompt and which VAE it wants, and those files are looked for in your folders. What was found, or what is missing, stands under the model, where another file can be chosen; up to four text encoders. The choice is kept with the settings of that model. Two were run on 16 GB at 1024: Lumina Image 2.0 in 30 steps about 18 s, Stable Diffusion 3.5 Medium about 11 s, with Hires fix and a LoRA, and as well with only 12 GB of the card free. A LoRA that has no layer of the model is refused.

  - The form starts with careful values: 1024 by 1024, 30 steps, CFG 4, `euler`, `simple`; a file with `turbo`, `schnell`, `lightning`, `distill`, `fast` or the like in its name: 8 steps, CFG 1. Correct them and press `Save current settings`.
  - It makes pictures from a prompt, takes LoRAs in the formats ComfyUI reads, and Hires fix goes over its pictures. ControlNet, Regional Prompter, reference images, the sampling options, ADetailer and the tools of Fix are off with it.
  - A text encoder or a VAE that cannot fit is refused before anything is loaded, with the name of the file.
  - Files of such models that draw no picture from words (video, sound, 3D, only for editing or painting in, upscalers) are named under the list as what they are. GGUF files of these families are not listed.
- **Models that only edit**, of `diffusion_models`: they change a picture as words say (Fix › Change and Relight) and are not offered for drawing. Each is put together as ComfyUI's own workflow for it does.

  | Model | Told by | Beside it | Runs with |
  |---|---|---|---|
  | Qwen-Image-Edit (2511, 2509, the first) | its header; 2509 and the first by `edit` in the name | `qwen_2.5_vl_7b...` in `text_encoders`, `qwen_image_vae...` in `vae` | 20 steps, CFG 4, `euler`, `simple`; the encoder sees the picture too |
  | FLUX.1 Kontext dev | FLUX.1 dev's header and `kontext` in the name | `clip_l...` and `t5xxl...` in `text_encoders`, `ae` in `vae` | 20 steps, guidance 2.5 (CFG 1), `euler`, `simple` |
  | IC-Light (`iclight_sd15_fc`; `iclight_sd15_fbc` lights by a background), Relight only | its header | an SD 1.5 checkpoint in `checkpoints`: the picture's own when it is SD 1.5, else the first | 25 steps, CFG 2, `dpmpp_2m_sde`, `karras`; at about 512 by 640, then 1.5 times larger |

  Chroma takes a prompt in plain English and a negative prompt, and draws better with one: without it the picture comes out darker and its lettering may fall apart. Of the Chroma line Zeta-Chroma is named and does not run, and Chroma1-Radiance is a model of another family here (see above), not tried. A LoRA of FLUX.1 is not one of Chroma, though most of its layers fit.

  ERNIE-Image takes a prompt in plain words, English or Chinese, and long lettering too. Its makers let a second language model of 6.9 GB rewrite the prompt first; that is not done here, so say in the prompt all that should be seen.

  Ideogram 4 was taught on detailed captions in JSON alone, so its text encoder first writes one of your prompt: 4 to 12 s, once for the same words. The caption is kept with the picture and shown under `How it was made`. A caption of your own goes in as it is, and `Prompt as written` in the generation settings switches the writing off. A negative prompt does nothing. The model has a filter of its own inside: for some prompts, harmless ones too, it draws a grey picture with "Image blocked by safety filter". The program can neither foretell nor change that; other words or another seed may help. Its licence is for non-commercial use.
  Ideogram 4.6 is a model of its own beside it: it draws lettering well, follows reference pictures and changes a picture by words in Fix (`Change`). Its captions are written in the same way. To give a person of a reference picture another thing to hold, say so: `reads a book instead of holding the mug`. LoRAs made for Ideogram 4 load on it and show little. Its licence is for non-commercial use too, and its file opens on Hugging Face after the terms are accepted there.

  FLUX.3 klein wants a prompt in plain English with the details said: a few words give a plain picture. Of FLUX.3 only klein draws here; the video model and the prompt expander (`pup`) are named and do not run. The files are under the FLUX Kommunity License, which limits commercial use, and open on Hugging Face after it is accepted there. LoRAs made for the base also load on the usual file. A LoRA that needs a sampler of its own (PDD) is refused with the reason.

  FLUX.2 klein 9B, FLUX.1 dev, Krea dev and Kontext dev are under Black Forest Labs' non-commercial licence: their files on Hugging Face open after it is accepted there.

  The licence of MiniMax H3 Image does not cover the European Union, the United Kingdom, South Korea and the USA; elsewhere commercial use has terms of its own. LoRAs of the video model MiniMax H3 load on it and the other way round, as the layers are the same; what comes out is not promised.

Where a pass differs from ComfyUI's own nodes:

- `<lora:name:weight>` tags in a prompt are taken out and the LoRAs loaded. `<lora:name:0.5:1>` gives the text encoder 0.5 and the model 1; `te=0.5`, `unet=1` and `dyn=16` (only so many of its ranks) work too, and `<lyco:…>` means the same as `<lora:…>`. The name may also be the one the LoRA was trained under (`Alias from file` in A1111). A LoRA named twice is put on twice. Hypernetworks do not work.
- A LoRA made for Anima 2B is put on the matching blocks of an Anima 2.9B model, wherever a prompt's LoRAs act; the file is not changed. Which of the two it was made for is told from its file. Where that does not say, it is used as one for 2.9B, and `Made for` in the LoRA's settings (`<lora:name:1:lbw=2B>` in the prompt) says otherwise. Weights by block work with SD 1.5 and SDXL only.
- A LoRA saved by diffusers keeps its strength (`lora_alpha`) in the file's header: it is read there, for pictures, video and `Merge` alike. Where it cannot be read, a message names the LoRA once the job is done.
- A pass over an existing picture (Hires fix, the tools of Fix) runs the share of the steps that its strength is: 25 steps at strength 0.4 are 10 steps. In A1111, Forge and reForge img2img does the same, but Hires fix there runs all 25: set `Hires steps` in the settings of Hires fix to have so many here. Settings taken from a picture of theirs set it by themselves.
- The tools of Fix repaint a spot as the A1111 family's "only masked" does: a square around it, enlarged, repainted and put back, so nothing outside the spot changes.

## Reference images

![A reference image in use: what of it is followed, and its weight](docs/images/references.jpg)

A reference image is a picture the model is asked to follow. Add one from your disk under `Reference images`, or press `Use as a reference` in the large view. Three at most are in use at once, each with a weight where the model takes one.

`Find on Openverse` searches openly licensed pictures, says each one's licence (NC: not for commercial use, ND: no changed versions) and finds by it, and keeps the author, licence and page with the one you take: give credit where the licence asks for it.

| Followed for | What comes over |
|---|---|
| Pose | The pose of the body. Who it is and where comes from the prompt |
| Character | Who is in the picture: the hair, the face, how they are drawn. The prompt sets the scene |
| Face | The face found in the picture and the hair around it. The scene comes from the prompt, and the clothes when it names them. The likeness is close, not exact |

What a model can follow, and with what:

| | Pose | Character | Face |
|---|---|---|---|
| SD and SDXL | DWPose with an `openpose` ControlNet | The checkpoint's own attention, no further model needed | Not offered |
| Anima | The outlines of the reference, with Anima's control patch | Anima's IP-Adapter with SigLIP2 | Not offered |
| FLUX.2 Klein, FLUX.3 Klein, Qwen-Image 2.1, Ideogram 4.6 and MiniMax H3 Image | Not offered | The model reads the picture itself | The model reads the face itself |
| Krea 2 | DWPose with the LoRA `krea2_turbo_openpose_controlnet` | The LoRA `krea2_identity_edit_v2_r64` | The same LoRA, given the face |
| Z-Image, FLUX.1, Chroma, Qwen-Image, MOSS-Image, ERNIE-Image and Ideogram 4 | Not offered | Not offered | Not offered |

With several faces in a reference, the page shows them and you choose one. Where none is found, it says so and offers the whole picture.

What the model cannot do is not offered, and the page says with what each reference is followed. Nothing is downloaded by itself: the models have to be on disk, and some, those of Krea 2 among them, can be installed from `Settings` › `Optional models`. Which files, where they go, and what came of trying each combination is in [docs/REFERENCES.md](docs/REFERENCES.md).

### ControlNet

`Add a ControlNet` turns a reference image into a ControlNet unit: lines, edges, soft edges, scribble, depth, surfaces, areas, pose, tile, colours, inpaint or a QR code. The editor shows the picture and what the model sees side by side, with the preprocessor, the model, the weight, the steps and a mask. Four units at most.

The preprocessors are NyxDiffusion's copies of those of `comfyui_controlnet_aux` (DWPose, Lineart, Anime lineart, Depth Anything V2, Tile) and the core's Canny. One is offered only when its files are in `Engine/preprocessors`. Union models are offered for every type they know.

SD and SDXL aside, a ControlNet fits one family of models only. The program tells whose it is by the file itself, whatever its name, offers it with that family alone and refuses it with another. `Settings` › `Optional models` › `ControlNet` has a set for each; other files go into `controlnet` or `model_patches`, a LoRA into `loras`.

| Models | Files | What they follow |
| --- | --- | --- |
| Anima | `anima-lllite-…` (kohya-ss) | lines, edges, scribble, depth, pose, each a file of its own; `any-test-like` reads lines and grey |
| Z-Image | `Z-Image-Turbo-Fun-Controlnet-Union-2.1…` (alibaba-pai) | edges, soft edges, scribble, depth, pose, light and dark |
| FLUX.1 | `FLUX.1-dev-ControlNet-Union-Pro-2.0…` (Shakker Labs), InstantX, XLabs | edges, soft edges, depth, pose, light and dark |
| Qwen-Image | `Qwen-Image-2512-Fun-Controlnet-Union…` (alibaba-pai), InstantX, DiffSynth | edges, soft edges, scribble, depth, pose, light and dark |
| Qwen-Image 2.1 | `Qwen-Image-2.1-Fun-Controlnet-Union…` (alibaba-pai) | lines, edges, soft edges, scribble, depth, pose, light and dark |
| MOSS-Image | `moss_image_sft_…_control_lora` | edges, depth or pose: a LoRA for each, one at a time, without regions, a mask or steps |

Tried on an RTX 5080 (16 GB) at 1024: Z-Image Turbo 9 to 17 s, Anima 19 to 48 s, FLUX.1 dev 20 to 33 s, MOSS-Image 23 to 28 s, Qwen-Image 2512 in 20 steps 87 to 103 s, Qwen-Image 2.1 15 to 33 s. Z-Image and Qwen-Image 2.1 also drew with only 12 GB of the card free. Edges hold the letters of the guide too: a sign keeps its old words on MOSS-Image and Qwen-Image, while depth leaves the words to the prompt. InstantX's file for Qwen-Image was made for the first one and hardly holds 2512.

For Krea 2 a pose goes through `Pose` among the reference images. For FLUX.2 Klein, FLUX.3 Klein, Chroma, ERNIE-Image, Ideogram 4 and 4.6, Ming-Image and MiniMax H3 Image none was published, and the page says so. The one for MiniMax H3 is made for the video model.

`A QR code` among the reference images makes a code from a link. With a QR ControlNet (QR Code Monster) the pictures tried could be scanned from a weight of 1.1 on SD 1.5 and of 1.6 to 2 on SDXL. The picture says whether its code reads, and what; `Check again` in `How it was made` asks once more, also after Fix. Leave its white border light.

### Regional Prompter

`Split the frame` gives two to four characters prompts and negative prompts of their own; the main prompt still speaks for the whole frame. The frame is split into `Columns`, `Rows` or a `Grid 2 × 2` with lines to drag, painted by hand with `Mask` (keys `1`–`4`, `E` erases, `[` `]` brush size), or taken `From the pose`, a region for each figure.

`Region prompt strength` and `Region isolation` keep the regions apart. `Styles go to` above the styles says which region a clicked style goes into. A `<lora:…>` in a region's prompt works in that region only, on SDXL. Regions go with a Pose reference, not with a Character or Face one. With a tagger on disk each picture is checked, and says when one region took another's look.

**Ready poses.** `Ready poses`, beside the pictures for a reference or a ControlNet, has two dozen figures: standing, walking, running, sitting, kneeling, lying and more. Turn one to any side, look at it from above or below, mirror it, and take it as a skeleton or as a map of depth, in the shape of your frame. They are reckoned on the spot, no pictures are downloaded.

**A pose set by hand.** `Set the pose by hand` on a Pose reference lays its skeleton over the picture: drag joints and bones, mirror a figure, add up to four, and `Keep this pose`. It needs only the `openpose` ControlNet and is not offered with Anima, which follows outlines.

## The tray and the large view

![A picture large: one bar under it, and how it was made](docs/images/viewer.jpg)

The tray holds the pictures in work, grouped by how far they have come: drafts, Hires fix, fixed. A picture stays there until you take it off; the eraser takes off the drafts, all but the drafts, or everything, with `Undo`. Pointing at one offers `Fix`, `Letter`, `Animate`, `Make 3D` and `Remove from tray`. The menu `With these` makes a comic page, a collage or a draft post on Civitai.

The large view: the wheel zooms, a drag moves, `0` fits. A click beside the picture or `Esc` closes it.

| Key | |
|---|---|
| `P` `X` | Pick, reject |
| `M` | More like this |
| `C` | Keep it beside the next ones: both always show the same spot at the same size |
| `B` | The version it was made from beside it |
| `S` | Side by side or split |
| `H` | Hide the bar |
| `←` `→` | Step through the batch |

- `How it was made` shows the prompt, the styles and the settings. The seed is copied by a click.
- `Add its tags to the prompt` needs a WD tagger on disk; `Add its description to the prompt` needs a captioner (Florence-2, Qwen2.5-VL, Qwen3-VL or JoyCaption in the transformers format, in a `Captioners` folder beside the model folders).
- `Edit in another program` opens the picture in Photoshop, Krita, GIMP, Paint.NET or Clip Studio Paint; each save comes back as its newest version.
- `Export…` writes PNG, JPEG or WebP, smaller if asked, with a watermark, with or without the generation settings. `File names` takes variables: the seed, the checkpoint, a number, the date, and `{name}`, the name of the file a picture was opened from. The library exports a whole selection the same way.

![Two pictures side by side in the large view, zoomed and moved together](docs/images/viewer-compare.jpg)

**Before and after.** A picture opened from the tray can stand beside any of its earlier versions, in two panes that move together or under one line to drag. `Split` needs two pictures of the same aspect ratio. `Make … the current version` in the list of versions puts an older one on top again as a new version, and `Undo` in the notice after `Keep` does the same; nothing is deleted.

![A lettered picture against its earlier version, under one line](docs/images/before-after.jpg)

## Hires fix and detailers

`Hires fix` in the tray enlarges the picked pictures with an upscaler and goes over them with the model. The button beside it opens its settings: `Upscaler`, `Upscale by`, `Denoising strength`, `Hires steps` and `Details`. Changes are saved automatically; `Reset` goes back to the first numbers.

![A picture after Hires fix on the left, its newest version on the right](docs/images/finished-compare.jpg)

- `Enlarge only` runs the upscaler alone. The detailers still run if they are on.
- `Tiled Hires fix` works in 1024 px pieces for a card that runs out of memory at 2× and more. It adds no detail, and a figure can come out doubled where two pieces disagree.
- `Keep the pose` follows the pose references and pose ControlNet again.
- Kandinsky ImageSR 2.0 is offered as an upscaler when its file is among the diffusion models and FLUX.1's `ae.safetensors` among the VAEs: 2× or 4× in one step, with fine detail drawn back.
- `Hires fix for a folder…` does the same for every picture of a folder.
- `Hires fix again…` in the menu of a picture makes it once more with other settings, from the version before it was enlarged. The former result stays among the versions.
- `Watch the folder for new pictures…` (under `Hires fix for a folder…`, and where a preset of Adjust is put on a folder) goes on with it: each new picture that comes into the folder is put through Hires fix or the preset, after your own jobs. Its sign in the top bar opens how it stands and pauses it: what is being done with the picture (the model loaded, upscaling, Hires fix, ADetailer) and how much of that is done. The originals are only read; the results are in the Library, `Made with` › `Watched folder`, and push no batch of yours out of the kept ones. A picture whose checkpoint is not here is done with the one that was in use when the watch was turned on, and the block says so; the checkpoint you work with stays as it is. A folder NyxDiffusion saves into (`Downloads`, unless you chose another in `Settings` › `Storage`) cannot be watched. After a restart it waits, paused.

`Details` is what ADetailer does: detectors find the places, and each is redrawn large with the picture's prompt.

![The settings of Hires fix, opened from the tray](docs/images/details-steps.jpg)

## Fix

Send a picked picture to `Fix` from the tray. The tools stand at the left in four groups. Undo, redo, `Keep` and `Close` are always at the top right; zoom and the place you look at stay when you change the tool; `\` held shows the original.

| Tool | What it does |
|---|---|
| **Anatomy** | The editor of [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix): mark a hand, a limb, an eye or teeth, pose a bone or a 3D hand, and the model blends it in as several variants. |
| **Text** | The editor of [sd-text-fix](https://github.com/KazeKaze93/sd-text-fix): click a line of text in the picture, type the new one, and the model blends the letters in. |
| **Inpaint** | Paint over a spot and say what should be there; nothing outside it changes. |
| **Retouch** | Spots, blotches and rough skin mended by brush with no model: tones and texture are treated apart. |
| **Outpaint** | New margins on any side, up to 1024 px each and 4096 px in all. |
| **img2img** | The whole picture redrawn by a prompt. A strength of about 0.4 keeps it with new light and colours, about 0.75 draws the scene anew. |
| **Change** | Say what to change in plain words (`make it night`) to an edit model: FLUX.2 klein, FLUX.3 klein, Qwen-Image 2.1, MiniMax H3 Image, Ideogram 4.6, Qwen-Image-Edit or FLUX.1 Kontext. Up to two more pictures can be named in the prompt, the person can be put into the clothes of one picture and the pose of another, and a character sheet is drawn: four sides, the clothes laid out, the main colours. |
| **Relight** | Up to three lights set on a sphere, or light painted by hand, shown at once; an edit model or IC-Light then makes it believable. |
| **Colorize** | Colour for a black and white photo by DDColor. Line art coloured by a few strokes, with no model, or after another picture by an edit model. |
| **Adjust** | Colour, tone and sharpness with no model, see [below](#adjust). |
| **Crop** | Crop by hand or by numbers, straighten, turn, flip. |
| **Pixel art** | Large pixels and few colours, with old consoles' palettes. |
| **Motion** | A looping video from the still, with no video model: a camera move by depth, painted flow, particles, light, blinking eyes. |
| **Puppet warp** | Pins that bend a part of the picture, for a pose or a loop. |
| **LivePortrait** | The face follows the face of a video. |

A tool whose model is missing offers to install it: the size, the licence, the files checked, no restart. Every such set is also in `Settings` › `Optional models`.

![Inpaint: a painted spot, its prompt, and the variants to choose from](docs/images/fix-repaint.jpg)

**Inpaint in detail.**

- Describe the spot, not the picture: `red balloon`. `Click a thing` selects an object with Segment Anything (a SAM or SAM 2 folder in `sams`), `Auto-find` selects faces, hands or bodies. `Colour` lays paint down first: a red stroke with `a bush of red roses` turns into roses at a high strength.
- `Remove it` takes a thing away: the spot is filled from around it (with LaMa when `big-lama.pt` is in an `inpaint` folder) and smoothed by the model.
- Inpaint, and Outpaint once words of its own are typed, draw with the LoRAs the picture was made with: a switch with their names, on at first. One that is gone is named. `Remove it` goes without them.
- img2img of a picture much larger than its model draws (over about four times the area) works at the model's size and brings the result back to the picture's. `Working resolution` switches it to the full size.
- `Checkpoint for this repair` draws the spot with another checkpoint than the picture's own, with the settings that one is made for. The checkpoint chosen in `Generate` stays as it is, and the version says which one drew it.
- `Another face` (SD 1.5 and SDXL) puts the face of a reference image into the painted spot.
- **A painted hand**, in `Redraw it` and in `Anatomy`, is found by a detector (a file with `hand` in its name in `ultralytics`; without one, name the hand in the prompt). Up to three switches then show what is done for it by itself, and each takes its part back:
  - `Whole hand`: a hand painted in part is painted whole, with a little room around it. What stands close to the hand is redrawn too.
  - `More context around the hand`: the model sees more of the picture, so the hand keeps its size and colour better. A very small hand may lose detail.
  - `Leave out: …`: with an empty prompt, tags about the whole picture (`1girl`, `solo`, `cowboy shot`) are not used, as they often drew a small person in place of the hand. Your own words and prompts in sentences are never cut.
  - Hard poses, a hand from the side or with bent fingers, still come out wrong and need several variants. Now and then a hand has another colour. Anima models mostly keep the number of fingers the hand had: lay a 3D hand over it in `Anatomy`.
- `Fit what is around` makes a new thing fit its surroundings: on SDXL by an inpainting ControlNet (union ProMax), on Anima, FLUX.1 dev, Chroma, FLUX.2 Klein, FLUX.3 Klein, Krea 2, MOSS-Image, Qwen-Image and Ideogram 4 by extra steps, in two to four times the time. It is shown only where it works. On Anima it is on by itself for a painted hand, and Anatomy has it there too. `Feather` softens the edge.

**Also in the large view:** `Save without background` (a BiRefNet file in `background_removal`), and `Put on a mock-up…`: a poster, a frame, a phone, a book, a mug.

![The anatomy tool](docs/images/fix-anatomy.jpg)

![The text tool: a line of text picked and typed anew](docs/images/fix-text.jpg)

`Keep` puts the result into the tray; the version before it is kept too. The installed originals of these tools are neither needed nor touched.

## Adjust

![Adjust: a preset on a picture, before and after under one line, the settings at the right](docs/images/adjust.jpg)

Adjust grades a picture with no model: the preview is worked out on a smaller copy while you work, and `Keep` makes the new version at full size, dithered so that skies do not band. On a lettered picture it works under the lettering: open Letter afterwards and keep, and the text is back on top.

| Section | What is in it |
|---|---|
| **Tone** | Levels and a curve per channel over the histogram, `Haze` |
| **Colour** | `White balance` with `Pick something grey`, `Saturation`, `Vibrance`; `Colour ranges` for eight colours; `Split toning`; a `.cube` LUT; `Colours like a picture`; `Gradient map` |
| **Detail** | `Sharpening`, `Fine detail`, `Clarity`, `Noise reduction`, `JPEG clean-up` |
| **Light** | `Vignette`, `Bloom`, `Glow from a point`, `Depth of field` by the picture's depth or by a gradient |
| **Texture** | `Line art`, `Halftone`, `Grain`, `Chromatic aberration` |

- **Parts.** `Add a part` keeps a change to a part of the picture: `Brush` (`B` paints, `E` erases, `[` `]` size, `M` shows the mask), `Gradient`, `By brightness`, `By depth`, `Figure` or `Background`.
- **Presets.** `Save as a preset…` keeps the settings under a name; a preset goes on one picture, on every picture in the tray, or on a folder.
- The eye of a section shows the picture without it; the `\` key held shows the original.

## Letter

![Letter: a caption and a sound effect on a picture](docs/images/letter.jpg)

The editor of [sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering): speech bubbles, captions, sound effects, marks and areas of your own, drawn onto the picture with no model. Send a picture to it from the tray.

- Double-click a bubble and type in it. The panel at the left has two parts: `Objects` lists everything on the picture, and what is picked opens there with its own settings; under it stands the look of the text. The tools are in the strip beside the picture: bubbles and captions, `Brush`, `Eraser`. `All texts at once` takes the text of the whole picture as lines.
- `Look of the text` sets fonts, colours, mood and edges for the whole picture, with ready looks for each kind of text.
- `Keep` puts the lettered picture into the tray. Lettering always starts from the newest version with no lettering, so keeping again replaces the letters.
- What was placed, and the look it has, is kept with the picture in the library: deleted with it, and back with Undo.
- The wheel zooms the picture or the page, the middle button or `Space` moves it, `Fit` shows all of it. Over a panel the wheel zooms its image; with `Ctrl` it zooms the page.

**Comics.** `Comic page` lays pictures of the tray, the library or your disk out in panels: ready layouts or panels cut by hand, each picture moved and zoomed in its panel, then bubbles, captions and a `Voice box` for someone outside the panel. A strip at the bottom holds the pages of a comic: add, reorder, copy, open again; the menu at its name renames, copies or deletes a whole comic, with Undo. Each page keeps the fonts and colours it was made with, and a font that is gone is named. `Export` gives the page as a PNG, or the whole comic as a CBZ or a ZIP of PNGs. For paper choose a size under `For print` in `Page`: US comic, manga B5, A5, A4, a square or your own, at 300 dpi with bleed. The line of the cut and the line text stays inside of are seen while you work and are never saved, and a picture too small for 300 dpi is named with the dpi it comes to. `PDF for print` is then an RGB file (sRGB) with the cut and the bleed marked in it for the printer. A page can also be built from a text spec in a folder.

Fonts come with the program (`fonts/bundled/`); put your own into `fonts/`, or install Google's in `Settings` › `Fonts`. Letters the chosen font lacks (Chinese, Japanese, Korean, signs) are drawn in a font of your system that has them; those no font has are left out and named.

## Video

The Video station makes short videos from text or pictures with a video model of ComfyUI's core, the way ComfyUI's own template for that model does. The videos of Motion, Puppet warp and LivePortrait come here too.

| Family | The model | Beside it | Made |
|---|---|---|---|
| MiniMax H3 | `minimax_h3_...` in `diffusion_models` | text encoder `qwen3vl_32b_minimax...`; VAEs `minimax_h3_video_vae...` and `minimax_h3_audio_vae...` | with its sound; a first and a last picture; 20 steps, 8 with the turbo LoRA (a file with `minimax_h3` and `turbo` in its name, in `loras` or `diffusion_models`) |
| Wan 2.1, text to video (1.3B, 14B) | `wan2.1_t2v_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae` | from words alone; 16 frames a second; 30 steps, CFG 6; with `EasyCache`, steps that would change little are skipped: 1.6 times as fast on the 1.3B at the usual threshold, 0.1 |
| Wan 2.1, image to video (14B, 480p or 720p) | `wan2.1_i2v_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `clip_vision_h` in `clip_vision` | from a first picture; 16 frames a second; 20 steps, CFG 5, 6 at CFG 1 with lightx2v's i2v LoRA (a file with `lightx2v` and `i2v` in its name); with a `Voice`, see below |
| Wan 2.1 FLF2V (14B, 720p) | `wan2.1_flf2v_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `clip_vision_h` in `clip_vision` | from a first to a last picture, and through keyframes; 16 frames a second; 20 steps, CFG 3 |
| Wan VACE 2.1 (14B, 1.3B) | `wan2.1_vace_14B...` or `wan2.1_vace_1.3B...` in `diffusion_models`, a GGUF too | `umt5_xxl...`; `wan_2.1_vae` | from words, a first picture, a last one or both, with a `Reference` (who or what is in the video; the 1.3B hardly follows it), or following another video (`Video to follow`): its poses, its depth, its outlines, or the video as it is when it shows those already; poses and depth need the preprocessor files of ControlNet; 16 frames a second; 20 steps, CFG 5; the 14B with lightx2v's text to video LoRA for Wan 2.1 in 6 steps |
| Wan Animate 2 (14B, distilled) | a Wan 2.1 image to video file whose metadata says `animate2`, in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `clip_vision_h` in `clip_vision` | the picture's character moved as the people of another video move (`Motion from`), face and hands too; at that video's rate, no longer than it, its sound kept; 10 steps, CFG 1 |
| SCAIL-2 (Wan 2.1 14B) | `wan2.1_14B_SCAIL_2...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `clip_vision_h` in `clip_vision`; `sam3.1...` in `checkpoints`; its DPO LoRA in `loras`, used when it is there | the picture's character moved as somebody in another video moves (`Move the picture`), or put into that video in their place (`Replace the person`); several people, animals and drawn figures too, `Who in the video` says in English who is meant; the length and the frames a second of that video; 40 steps with CFG 5, 6 steps with lightx2v's image to video LoRA for Wan 2.1 |
| Wan 2.2 5B | `wan2.2_ti2v_5B...` in `diffusion_models` | `umt5_xxl...`; `wan2.2_vae` | from words or a first picture; 24 frames a second; 20 steps, CFG 5 |
| Wan 2.2 14B | two files, `wan2.2_t2v_high_noise_14B...` and `..._low_noise_...` (or `i2v`), in `diffusion_models`: their names differ in the half alone, and the list shows them as one model | `umt5_xxl...`; `wan_2.1_vae` | T2V from words, I2V from a first picture, a last one or both; 16 frames a second; 20 steps, half on each file, CFG 3.5 (4 with a last picture); 4 at CFG 1 with lightx2v's pair of LoRAs (`lightx2v`, `t2v` or `i2v`, and `high_noise` / `low_noise` in the names) |
| Wan 2.2 S2V (14B) | `wan2.2_s2v_14B_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `wav2vec2_large_english` in `audio_encoders` | a picture moved by a voice (a `Voice` is needed); 16 frames a second, as long as the voice, in pieces of 77 frames; 20 steps, CFG 4.5, 4 at CFG 1 with lightx2v's Wan 2.2 t2v LoRA (a file with `lightx2v`, `t2v` and `high_noise` in its name) |
| LTX-Video 0.9.x | `ltx-video-2b-...` in `checkpoints`, its VAE inside | `t5xxl...` | from words or a first picture; 24 frames a second; 30 steps, CFG 3; a file with `distilled` in its name: 8 steps, CFG 1 |
| LTX-2.5 (22B, distilled) | `ltx-2.5-22b-distilled...` in `diffusion_models` | `gemma4-12b-with-proj-ltx...`; `ltx-2.5-video-vae`, `ltx-2.5-audio-vae`; `ltx-2.5-latent-spatial` in `latent_upscale_models` | with sound and speech, from words, a first picture, a last one or both; 24 frames a second; both sides multiples of 64; steps fixed at 8 at half the size and 3 at the full one, 8 at the full size with a last picture; no CFG, so no negative prompt |
| HunyuanVideo 1.5 (8.3B) | `hunyuanvideo1.5_480p_t2v...`, `..._i2v...` or `..._i2v_step_distilled...` in `diffusion_models`: their tensors are alike, the name tells which | `qwen_2.5_vl_7b...` and `byt5_small_glyphxl...`; `hunyuanvideo15_vae`; `sigclip_vision_patch14_384` in `clip_vision` for the two that start on a picture | from words, or from a first picture (it is needed there); 24 frames a second; 20 steps, CFG 6; `cfg_distilled` files 50 steps, as their authors ask, and CFG 1; 4 steps with lightx2v's LoRA for it, not for `cfg_distilled` files, whose colours it burns; `step_distilled` 8 steps. 3 s of 864×480 on an RTX 5080: 65 s with the LoRA, 290 s in full, about 330 s `cfg_distilled` (reckoned from 130 s for 20 steps) |
| LTX-2.3 (22B) | `ltx-2.3-22b-distilled...` in `diffusion_models`; or `ltx-2.3-22b-dev...` there with a distilled LoRA (`ltx-2.3-22b-distilled-lora...`) in `loras`, put on it at half strength; or Lightricks' whole checkpoint of either in `checkpoints` | `gemma_3_12b...`; `ltx-2.3_text_projection...` in `text_encoders`, `LTX23_video_vae...` and `LTX23_audio_vae...` in `vae` (these three are inside the whole checkpoint); `ltx-2.3-spatial-upscaler-x2...` in `latent_upscale_models` | as LTX-2.5: with sound and speech, from words, a first picture, a last one or both; the same sizes and steps |

- A family is told by the header of the file, not by its name, except for the halves of Wan 2.2 14B, whose headers are alike; the files beside it are found by parts of their names. A half without the other is named, with what is missing. `Settings › Optional models` downloads Wan 2.2 14B (35 GB for words and as much for pictures), LTX-2.3 (34 GB), LTX-2.5 (37 GB), HunyuanVideo 1.5 (27 GB for words, 20 GB for pictures), SCAIL-2 (27 GB) and Wan VACE 1.3B (11 GB). Hugging Face gives the files of LTX-2.5 after you accept the licence on the model's page, with your token. The other families you bring yourself.
- The slots decide the mode: with no picture it is text to video; a `First frame` makes image to video; a `Last frame`, `Add a keyframe`, a `Voice` or `Motion from` another video where the model takes them. The button says what will be made. Then the prompt, the resolution, 1 to 15 seconds, the seed, and fast steps where a fast LoRA is on disk.
- `+ LoRAs` under the prompt puts LoRAs of your own on the video model, as in `Generate`: the same shelf, chips with a weight and trigger words, and `<lora:name:weight>` in the prompt. Those made for the chosen model come first, the rest are folded. A Wan 2.2 14B LoRA of two files is told by its name (`high_noise` / `low_noise`, `High` / `Low`, `HN` / `LN`, `H` / `L`): choose one, and the other goes on its half with the same weight, also when only the numbers at the end of the names differ (`_high_20`, `_low_30`); with one file here only its half gets it, and one whose name says no half goes on both. A video takes one weight for the whole LoRA, from -10 to 10, none over the steps or by block. One that fits no layer of the model stops the job and is named; one that fits in part says how many layers. All families take them; films were made with them on MiniMax H3, LTX-2.3 and Wan 2.2 14B; on the others only the reading of the LoRA was checked, no film was made.
- The large stage plays the video chosen, with its versions beside it. `Regenerate with all steps` makes a draft again with the same seed and all the steps. `Continue from the last frame` starts the next one on its last frame, `Join with preceding videos` makes one of the chain, `Send this frame to Fix` makes the frame a picture. It saves as MP4, WebM or GIF.
- `Make it smoother` puts frames between its frames (RIFE or FILM in `frame_interpolation`), `Slow motion` makes it longer, `Enlarge video` runs SeedVR2 (its file in `diffusion_models`, its VAE in `vae`), from 1.5 to 4 times, or RelayVSR, twice or four times as its file is made for; RelayVSR can be downloaded in `Settings › Optional models`, 4.9 GB for each. `Make a loop` joins its end to its start.
- `Save as a wallpaper` and `Save as a scene wallpaper` make a folder for Wallpaper Engine; the scene has layers that move with the mouse.
- `Voice`, with Wan 2.1 image to video (14B) and InfiniteTalk (`wan2.1_infiniteTalk_single` in `model_patches`, a `wav2vec2` encoder in `audio_encoders`), makes the picture speak or sing; `wan2.1_infiniteTalk_multi` lets two people of it speak in turn.
- `Edit video` opens the editor: clips on a timeline, trimmed, sped up or slowed, with cuts or crossfades, music, titles, and a shape for Shorts or Reels. `Subtitles from speech` writes down what is said in the clips, in 30 languages, each line at its time; they can be edited, burned into the video and saved as `.srt`. It is a download of 3.5 GB in `Settings › Optional models › Audio`. With music the picture can move to it: `Zoom closer`, `Flash` or `RGB split`, by the beat or by the loudness; the wave under the clips shows where and how strongly. Never more than three flashes a second.
- `Add a video…`, in the station and in the editor, or a file dropped on the page takes in a video of your own, of any length: from a phone (upright), a camera or the screen. What the player shows as it is, is copied; the rest is written again as H.264, HDR in ordinary colours, 4K at most. The room on the disk and the memory are looked at first, and it can be stopped. A video saved from here leads to the one it was saved from and is not added twice.
- Beside the chosen video stand its model, steps, frames and words. `Use its prompt and settings` fills the form and names what is no longer here; `Copy all metadata` copies them as text.
- On a 16 GB card at 864×480: MiniMax H3, two 3-second drafts with sound in about 70 s; Wan 2.1 1.3B, 2 s in 67 s; Wan 2.2 5B, 2 s in 37 s; LTX-Video 2B, 3 s in 21 s. RelayVSR enlarges 5 s of 1344×768 twice in about 20 s with 10 GB of the card, and up to 3840 wide in about 40 s with 14 GB. Wan 2.2 14B at 640×640: 5 s in about 65 s with the pair of LoRAs, in 8 to 9 minutes with 20 steps. LTX-2.5 at 1280×704: 5 s with sound in 35 to 55 s, longer for the first; 10 s in 75 s, 15 s in about 2 minutes; 5 s at 1920×1088 in about 90 s, 15 s in nearly 7 minutes. LTX-2.3 at 1280×704: 5 s with sound in about 30 s, 55 s for the first; 4 s between two pictures at 768×768 in 28 s; the full checkpoint of Lightricks (29 GB, with the distilled LoRA) in 85 s, 140 s for the first, and a GGUF Q4_K_M in about 110 s for the first. Wan VACE at 480×832: 3 s with the 1.3B in about 85 to 140 s; with the 14B (GGUF Q6_K) in about 100 s with the LoRA for 6 steps, in nearly 7 minutes with 20 steps. SCAIL-2 at 480×864: 3 s in about 105 s with the LoRA for 6 steps, in 19 minutes with 40. On Windows the usual film needs 26 GB of memory, the page file included (what the card holds counts too); longer and larger ones need more, up to 41 GB, and the program says so before it starts. Upscaling, interpolation and motion from another video are refused the same way when there is no memory for the frames. With more memory free it takes up to 37 GB and starts sooner.

## Audio

The Audio station makes sounds and songs from words with an audio model of ComfyUI's core, the way ComfyUI's own template for that model makes them. Without a model it offers one to install; sounds of your own can be added and put under a video all the same.

| Family | The model | Beside it | Made |
|---|---|---|---|
| Stable Audio Open 1.0 | `stable-audio-open-1.0` in `checkpoints`, its VAE inside | `t5-base` in `text_encoders` | sounds and music from words, 1 to 47 seconds; 50 steps, CFG 5 |
| Stable Audio 3 | `stable_audio_3_medium...` for both, `stable_audio_3_small_sfx...` for sounds, `stable_audio_3_small_music...` for music, in `checkpoints`, the VAE inside; the `_base` files too | `t5gemma_b_b_ul2` in `text_encoders` | sounds and music from words, 44.1 kHz stereo, up to 380 seconds with Medium and 120 with the small ones; 8 steps, no CFG; the `_base` files 50 steps, CFG 7; on an RTX 5080 1 to 3 s with the small ones, 6 s for a minute of music and 41 s for 380 s with Medium, 4 to 11 GB of the card |
| ACE-Step 1.5 | `acestep_v1.5_...` in `diffusion_models` | `qwen_0.6b_ace15` and `qwen_1.7b_ace15` (or `_4b_`) in `text_encoders`; `ace_1.5_vae` in `vae`; nothing beside `ace_step_1.5_..._aio` in `checkpoints`, which has them inside | songs with words, or instrumentals, 10 to 240 seconds; tempo, key, metre and language; 8 steps, and 50 with CFG 7 for a file with `base` or `sft` in its name and no `turbo` |
| ACE Music V1 Flash | `ace_music_v1_flash_...` in `checkpoints`, its text encoders and VAE inside | nothing | songs with words, or instrumentals, up to 10 minutes, 48 kHz stereo; it plans tempo, key and language itself from the style (name them there), writes a score, then the music; the length is a ceiling, the song may end sooner; 15 steps |
| MiniMax Music 3 | `minimax_music3_dit...` in `diffusion_models` | `minimax_music3_text_encoder...` in `text_encoders`; `minimax_music3_dav...` in `vae` | songs with words, or instrumentals, up to 5 minutes, 44.1 kHz stereo; tempo, key and language are said in the style; the song may end sooner; 30 steps, CFG 1.7; about as long to make as the song itself, a little less, with 15 GB of the card |
| YuE2 (3B) | `yue2_3b...` in `checkpoints`, all inside | nothing | songs up to 6 minutes, 48 kHz stereo, made for English and Chinese, other languages work too (one song in Russian was tried and sounded clean); it always sings, without words it makes up its own; it writes a score first; the song may end sooner; 32 steps; not for commercial use; a minute in 13 to 32 s, with 8 GB of the card |
| VoxCPM2 | its four files in `voxcpm`, 4.6 GB; `Settings › Optional models › Audio` or the Audio station downloads them | nothing | speech, 48 kHz, as long as the text; 10 steps, CFG 2 |
| Supertonic 3 | its files in `speech`, 0.4 GB; downloaded the same way | nothing | speech, 44.1 kHz, in ten ready voices, on the processor; 8 steps |
| OmniVoice | its files in `speech`, 3 GB; downloaded the same way | nothing | speech, 24 kHz, over 600 languages; the weights are not for commercial use; 32 steps |
| Qwen3-TTS 1.7B, ready voices | its files in `speech`, 4.2 GB; downloaded the same way | nothing | speech, 24 kHz, 10 languages, nine voices told in words how to speak |
| Qwen3-TTS 1.7B, voice of a sample | its files in `speech`, 4.2 GB; downloaded the same way | nothing | speech, 24 kHz, 10 languages |
| MOSS-SoundEffect v2 | one file in `speech`, 4 GB; downloaded the same way | nothing | sounds from words in English or Chinese, 1 to 30 seconds, 48 kHz; 50 steps |
| KittenTTS 2 Mini, GigaEdge, Kokoro 82M, PocketTTS | one file in `speech`, 0.3 to 1 GB; downloaded the same way | nothing | speech, 24 kHz, in ready voices: KittenTTS 2 Mini in 15 languages, GigaEdge in Russian, Kokoro 82M in 7 languages, PocketTTS in English |
| Ming 3.0 TTS, Zonos 3 Mini, CosyVoice 3, Chatterbox, VibeVoice 1.5B, dots.tts, IndexTTS 2.5 | one to three files in `speech`, 1.2 to 3.4 GB; downloaded the same way | nothing | speech in the voice of a sample; Ming also in a voice told in words, dots.tts also in one it picks; IndexTTS under a licence of bilibili's own |
| MOSS-TTS-Local v1.5 | one file in `speech`, 7.1 GB; downloaded the same way | nothing | speech in 17 languages, Russian among them, 48 kHz, in the voice of a sample or one it picks itself |
| Higgs Audio v3, Fish Audio S2 Pro, Kitten TTS 2, Voxtral TTS, Breeze TTS 2 | one file in `speech`, 3.2 to 6 GB; downloaded the same way | nothing | speech in the voice of a sample, Russian among the languages of the first three; Kitten also in 92 ready voices, Voxtral only in its 20, Breeze also in a voice told in words. The weights are not for commercial use, but for Kitten's, free below a million dollars a year |

- `Settings › Optional models › Audio` also downloads Stable Audio 3 Small, both files (5.3 GB), MiniMax Music 3 (11.1 GB) and YuE2 (3.7 GB).
- `Speech` says a text aloud. VoxCPM2 speaks 30 languages: in a voice you describe (`an old man, warm and slow`), in the voice of a recording (`Voice sample`, its first 30 seconds), or in one the model picks for the seed. A long text is said in pieces in one voice. A phrase the model cannot finish is said again by itself, and named if it still did not end. Supertonic 3 speaks 31 languages, without Chinese, in ready voices, and leaves the graphics card alone. OmniVoice takes a voice picked by sex, age, pitch and accent, or that of a sample of 30 seconds at most, whose words it must be told (`Write down what is said` does it, with the same download as the subtitles); Qwen3-TTS copies a sample closer with its words, but takes only the sound of one longer than 30 seconds, and says so. The words of a sample said here are known already.
- OmniVoice, Qwen3-TTS and MOSS-SoundEffect v2 and all below it in the table run in a process of their own, with their packages from their own folder; it ends when the card is needed for something else. MOSS-SoundEffect v2 and all below it run on [audio.cpp](https://github.com/0xShug0/audio.cpp), 40 MB, downloaded with the first of them: on any card with Vulkan, on Apple's with Metal.
- `Speaks` under the text names the languages an engine is offered for: those that were heard to come out well. A text in letters it does not read is refused with a word about it. `Language` is there for the engines that want it named; `By the text` guesses it.
- Say what it should sound like and, for a song, its words; then the duration and the seed, and for ACE-Step the tempo, the beats per bar, the key and the language.
- Sounds come as rows with a player and their wave, newest first, and are saved as `.flac`. `Add a sound file` takes in one of your own, 256 MB at most. `How it was made` shows the model, the words, the tempo and the key, with `Use its prompt and settings` and `Copy all metadata`.
- `Use this sound` in the Video station puts a sound under a video.
- On a 16 GB card: Stable Audio, 10 s of rain in 10 s; ACE-Step 1.5, a song of 40 s in 13 s; ACE Music V1 Flash, a song of 40 s in 34 s; VoxCPM2, 33 s of speech in 19 s. Supertonic 3 on the processor, 42 s of speech in 4 s.

## 3D

The 3D station makes a model of an object from one picture in work, the way ComfyUI's own template for the model makes it, and shows it in a viewer that turns. Without a model it offers two to install, each with a model that removes the background: Hunyuan 3D 2.1, 7.3 GB, for the shape alone, and Pixal3D, 9.3 GB, with colours; 3D models made before stay in sight.

| Family | The model | Beside it | Made |
|---|---|---|---|
| Hunyuan 3D 2.1 | `hunyuan_3d_v2.1` in `checkpoints`, its image encoder and VAE inside | | the shape alone; 30 steps; detail 192 to 512 |
| TRELLIS.2 | `trellis_2_...` in `diffusion_models` | `dino_v3_vit_l` in `clip_vision`; `trellis_2_shape_vae...` and `trellis_2_texture_vae...` in `vae` | the shape with textures (colour, metal and roughness, normals, shading); detail 1024 to 2048 |
| Pixal3D | `pixal3d_...` in `diffusion_models`; `pixal3d_multiview_...` for several sides, told by its name | `dino_v3_l_naf...` in `clip_vision`; the shape and texture VAEs of TRELLIS.2 in `vae`; `moge_2_vitl_normal...` in `geometry_estimation`, which finds the angle of the camera (without it a usual one is taken) | the shape with textures, keeping close to the picture; the multi-view file also takes the left side, the back and the right side of the object, each one it has (left and right are its own: seen from its left side it faces left). On an RTX 5080: 25 to 60 s, 12 GB of the card; a drawing with black outlines may leave black stripes on the sides, another seed changes the colours |
| Direct3D-V3 (1.1 or the first) | `direct3d_v3_..._512_...`, `..._1024_...` and `..._1536_...` in `diffusion_models`, a stage in each | `dino_v3_vit_h` in `clip_vision` | no model of its own: makes the shape of either one finer, looking at the picture again; `Finer shape` `Low` (512), `Medium` (1024), `High` (1536) |

- `Make 3D` on a picture in work opens 3D with that picture. The background is cut off first (BiRefNet, when it is on disk), and the object is put in the middle as the model wants it.
- The form: the model, the cut, `Colours from the picture` (TRELLIS.2 and Pixal3D; off, the shape alone, sooner), the detail, `Finer shape` (when Direct3D-V3 is on disk; off at first), the most faces (the model is brought down to them), how many, the seed.
- Models come as tiles with a picture of each; the viewer turns the model with the pointer, zooms with the wheel, shows its wires, and `Save the file` saves the `.glb`, which Blender and most 3D programs open.
- `Lighting` in the viewer is the studio's lamps or an HDRI around the model. `More light…` lists Poly Haven's free (CC0) HDRIs, searched by name and kind of place (outdoor, indoor, studio, skies, night); `Fetch it` at 1k (enough for light) or 2k (the place sharper behind the model) puts one into `hdri/` of the data folder, and the viewer says `Powered by Poly Haven` while one is used. Poly Haven is asked only when the list is opened.
- Tried live on a 16 GB card: Hunyuan 3D 2.1, about 200 000 faces in 40 to 50 s; TRELLIS.2 with textures in 120 s at detail 1024 (510 s at 1536, hardly a difference to see). Made finer by Direct3D-V3 1.1 (int8): Hunyuan 49 s to `Low`, 234 s to `High`; TRELLIS.2 179 s to `Medium`. Detail painted on the picture (a pattern) does not become relief; a clay or normal-map picture gives it most.

Each model has a licence of its own, named before a download: Hunyuan 3D's, for one, does not cover the EU, the UK and South Korea, and Stable Audio's is Stability AI's community licence.

## X/Y/Z plot

![An X/Y/Z plot: one seed, each cell its place on the axes](docs/images/compare.jpg)

Every picture has the same settings and differs only by its place on one, two or three axes; the seed is the same too, unless it is an axis: text added to the prompt, Prompt S/R, one style of a category at a time, styles left out in turn, emotions, CFG, steps, sampler, schedule, seed, a LoRA's weight or blocks, a sampling option.

- Numbers take A1111's ranges (`3-9 (+2)`, `3-9 [4]`), a pasted list, or `Start value`, `End value` and `Increment`. `With the original beside them` adds an unchanged picture.
- The plot is shown before it is made, with how many pictures it takes and about how long.
- `Zoom all`, or `Ctrl`+wheel over a cell, zooms every picture at the same place; a drag moves them together.
- A cell's settings are put into the form with `A`. A plot can be made again with a new seed, a stopped one completed, and any saved as one PNG with its headings.

## Recipes

![Recipes: the saved recipes, and what each needs](docs/images/recipes.jpg)

A recipe is a way of working kept as one file: the prompt, styles, model, LoRAs, settings, regions, ControlNet and references, Hires fix and, if you like, the plot's axes. You choose what it holds.

- Save the current settings, or a picture's from the large view, its seed included. `Use` fills the form, `Use parts` only what you tick; Undo brings the whole form back. Its row shows the author's example and the newest pictures made from it.
- The pin of a recipe puts it on `Generate`, under the heading of `Prompt and settings`: one press there fills in the whole recipe, and Undo brings back the form. Five at most. `Save…` beside them keeps what the form has now as a recipe, pinned at once if you leave the tick.
- `What it needs` says which models are missing and lets you choose others. A style someone does not have is written into the prompt; whatever was replaced is named.
- `Export recipe…` saves it as a `.nyxd.json` file: with an example picture (18+ can be marked, it then opens blurred), a note, the parts you tick and, if you want, the pictures the generation went by. Models go by name, size, hash and page, never as files; your folders and your name stay with you.
- A `.nyxd.json` file dropped on the page is shown first: nothing is kept or changed until you press. Several at once stand in one window, each with what is missing for it, and are imported together. Model files are told by their hash, so a renamed one is found and another file of the same name is not mistaken for it.
- Missing files are looked up on Civitai when you press `Find`, by their hashes alone, and downloaded one by one; a file is kept only when its hash agrees.

A style preset is only a set of styles; a recipe can hold the whole setup.

## Statistics

![Statistics: how often each style and each value was used and picked](docs/images/statistics.jpg)

How often each style, checkpoint, sampler, schedule, step count, CFG and size was used, and how often the picture was then picked or rejected. A row opens its pictures in the library. Imported pictures are not counted, and Hires fix or fixing is not a second choice.

## Catalog

- **Civitai**: words or a pasted link; base model, type, period, author, tag. Adult models and previews are hidden unless `Adult models` is on; it is off in a new library, and stays as it was for who used the program before 0.2.1. A model's page has its versions, files, trigger words and examples; `Use these settings` fills the form.
- **Hugging Face**: words or `owner/name`; a model's files are listed and each goes into the folder it belongs to, checked by its sha256.
- A model of a family that is not put together here says `Does not run here` in the place of `Fits, …`; it can be downloaded all the same. For one loaded in parts the page names the text encoder and the VAE it needs. After a download the file's header is read: one of another kind goes to the folder of that kind, and one that will not run is named under `Downloads`.
- **Downloads** go two at a time into your model folders. One that broke off goes on from where it stood when you ask for the file again, also after a restart, wherever the whole file can be checked at the end. A file Civitai's scan did not pass is marked. A language model of no use here is said to be one.
- **Updates**: `Check for newer versions` sends the hashes of your files to Civitai, only when you press it.
- **Keys** are needed for some downloads and for posting: paste one on the page, or set `CIVITAI_API_KEY` and `HF_TOKEN` in the environment; one pasted on the page goes first. A key goes only to the site it was given for, over https; the engine is not given it. An add-on with code of its own runs with your rights and could read a kept key, as any program you start can. Kept keys open only for your user on this computer: with the data folder on another one, give them again. A Linux without a keyring keeps them as plain text, and the page says so.
- **Posting**: `Post a draft to Civitai…` in the tray's menu. Publishing stays on Civitai's site.

## Merge

- **Checkpoint merge**: `Weighted sum` or `Add difference`, with one share, a share for each part (`By blocks`) or for each block; the text encoder apart; LoRAs baked in. The new file's architecture, precision and size are said before it is written. In the model's own precision the new file draws what `Compare` shows; in another one the picture can differ. Where the text encoder of SD 1.5 or SDXL is changed too, it comes close but not the same: that encoder draws in fp32 and is saved in the file's precision.
- **Bake LoRA**: a new checkpoint with the LoRAs merged in; the files they come from stay as they are. It works with an Anima model too, 2B or 2.9B, kept in bf16, fp16 or fp32: a LoRA made for 2B goes to the matching blocks of 2.9B, as at generation, and only the drawing model is changed, not the text encoder.
- **Extract LoRA**: the difference of a trained checkpoint from the one it was trained from, at a rank of 4 to 256.
- **Comparison on one seed** makes the first model, the merge and the second side by side, or the merge at several shares, without a merged checkpoint being saved. The row is one batch.

Files go to a `NyxDiffusion` folder beside the models they were made from, with a note of how; none is written over. Checkpoints of two kinds are not merged, nor are models loaded in parts (Anima, FLUX.2 klein, Z-Image); of those, LoRAs can be baked into Anima, whose new file stays among the diffusion models. A v-prediction checkpoint with one that is not marked as such can be merged, after a warning: the pictures usually come out washed out or broken.

## Settings

`Search settings` finds any setting by name.

- **Appearance**: language, theme, accent colour, interface size, animation, the live preview, the start screen.
- **Layouts**: `Standard`, `Minimal` and others made for drawing, comics, research or video; your own saved, handed on as a `.nyxd-setup.json` file. The logo opens the same list.
- **`Stations`, `Fix tools`, `Generation fields`, `Right panel of Generate`, `Anatomy panel`**: what is shown and in what order, with a preview beside it. The eye hides, a drag or the arrows move. A hidden field keeps its value, and the page says when one is in use.
- **Optional models**: every set of files a tool needs, installed with one button. `Delete…` puts a set into the Recycle Bin; files in a folder of another program stay.
- **Model folders**: the main folder of models, and more beside it: a ComfyUI, an A1111, Forge or reForge, a folder on another disk. Their models are used where they are; adding a folder or taking it off moves and deletes nothing. Downloads always go into the main one. Of two models with the same name the one in the folder read first is used, and the page says how many are left out.
- **Transfer from WebUI**: styles, their previews, presets and favourites of an A1111, Forge or reForge, its model folders and its generation settings. Nothing there is changed, and it can be repeated.
- **Tag suggestions**: the tag lists, each switched on or off, one of them offered before the others if you like; add a tagcomplete `.csv` or fetch Danbooru's tags. Which goes first, tags, trigger words or styles, after how many letters they come, how many, and whether a tag is put in with spaces and a comma.
- **Fonts**: Google's fonts shown in their own letters, with your own sample text and a filter for Cyrillic, and the weights and italics each family has. `Favourites` shows the ones you starred in one style, and only the ticked of them, to compare them; installed for Letter and Text.
- **Sounds**: off at first; the volume, and each event by itself.
- **Updates**, in the app: whether to look for a new version, and what is new in this one.
- **Storage**: how much room each kind of file takes, where what you save goes, `Move to another folder…` for the whole library, `Use another library…`, and `Clear cache and temporary files…` for what the program makes again by itself: small copies of pictures, temporary files, samples of fonts.
- **Connection**: the proxy for everything the program downloads: the system's, an address of your own, or none (the GGUF loader, TensorRT and add-ons follow the system's alone); `Check the connection` says whether it works.
- **Diagnostics**: what the program runs on, `Report a problem…` and the logs.

### Themes

`Like the system`, `Dark`, `Light`, or a file of your own: `Import a theme` takes a `.json` such as

`{"name": "Forest", "base": "dark", "tokens": {"background": "#0f1a14", "primary": "#4ade80"}}`

The tokens are the names in `ui/src/index.css` without their `--`. A theme may bring sounds: `"sounds": {"done": "chime.ogg"}` beside the file, 2 MB at most.

### Languages

English, Русский, 简体中文, and any translation put into `locales/` of the data folder: `{"code": "de", "name": "Deutsch", "strings": {"Save": "Speichern"}}`. Every text is in `nyxdiffusion/locales/template.json`; `{0|picture|pictures}` is a word that goes by the number `{0}`. A file with the code of a built-in language changes its texts.

## Add-ons

`Install from ZIP` takes an add-on: style packs, LUTs, fonts, looks, recipes, sampling options, steps of Adjust, tools of Fix, stations, mock-ups, layouts, themes, translations. It is shown before it goes in, and switched on and off without a restart. One with code of its own runs with your rights: it can read and change your files, the saved keys among them, and use the network. So it asks to be trusted, and asks again when its code changes. If the engine ends while loading such code, the next start leaves that add-on switched off and names it. How to make one: [docs/ADDONS.md](docs/ADDONS.md).

## Where things are kept

| What | Where |
|---|---|
| Pictures, their index, the last settings, recipes, presets, reference images, the layout of the page | `Library` beside the program, the data folder (on Linux in `~/.local/share/NyxDiffusion`) |
| The previews of styles, chosen or made | `card_pictures/` of the data folder |
| Your own style packs | `Library/styles` |
| The copy of the Style Grid's packs and thumbnails, of ComfyUI or a WebUI | `Library/style_grid` |
| The engine: its Python, the core's files, the preprocessors' models, the text tool's models | `Engine`, with `Engine/preprocessors` and `Engine/textfix` |
| Models, when there were none before and the offered folder was kept | `Models` beside `Library` |
| Other folders of models, from the copied `extra_model_paths.yaml` of a ComfyUI | `Engine/extra_model_paths.yaml` |
| The logs of the window and the engine | `Logs` |
| The app's settings: the folder of models, the port | `settings.toml` |
| Your own fonts | `fonts/` |
| What was written on Letter for each picture | `<id>.letter.json` beside the picture in the library |
| Comics | `letter/comic-pages/` of the data folder; the page being worked on is also kept in the browser |
| LUTs taken in on Adjust | `luts/` of the data folder |
| Your notes on models | `model-notes.json` of the data folder |
| The Civitai key, when pasted on the page: closed by the system for your user (DPAPI on Windows, the keyring on Linux) | `civitai-key.json` of the data folder |
| The Hugging Face token, when pasted on the page, closed the same way | `hf-token.json` of the data folder |
| The proxy, when set in Settings; its password is closed the same way | `proxy.json` of the data folder |
| What you save and export | `Downloads`, or the folders chosen in Settings, `Storage`, for each kind of file (`save-folders.json` of the data folder) |
| Watermark pictures | `marks/` of the data folder |
| Fonts and HDRIs fetched, tag lists | `fonts/`, `hdri/` and `tags/` of the data folder |

Pictures are full PNG files, about 1.3 MB each at SDXL size. `Results` shows the newest 12 batches, `Library` all of them; drafts are deleted by themselves only where `Settings` › `Storage` is set to keep the newest batches alone. What is picked, and every picture made from it, is never deleted by itself; nor are videos, sounds, 3D models and pictures you added. You delete those yourself: a picture in `Library`, one or all selected (`Delete`, the menu of the right button, or the large view), a video, a sound or a 3D model on its own station (the bin button, or `Delete` on it in the list), a whole kind in `Settings` › `Storage`. What you delete goes into the Recycle Bin, and `Undo` brings it back; where the bin does not take it, the question before says so, and whether `Undo` will still work. The menu of a picture has `Copy picture` too (`Ctrl+C` in the large view), to paste it into another program, and `Show in folder`, in the window of the program. `Statistics` › `On disk` says how much room they take. Uninstalling leaves `Library` as it is, wherever it is.

`Library` can read the data of imported pictures anew, for example when a prompt, a sampler or a schedule type was read wrong: the button with the file and the lens at the top for all of them, `Reread metadata` for those you selected. It says first how many would change and which could not be read; picks, rejections and later versions stay, and the former values can be brought back. A JPEG, a WebP or a ComfyUI picture that came in without its data is read from the original file, if it came from the watched folder and still lies there; otherwise add the file again.

The library can be moved to another folder or disk in Settings, `Storage`, with everything in it. The program restarts, copies it, compares every file, and only then uses the new place; the old copy stays until you remove it there. A folder synced by OneDrive, Dropbox or the like is warned of: syncing can damage the database. `Use another library…` opens one that lies elsewhere, such as the one you left for an empty library while its disk was away; the one in use stays as it is. If the move is broken off, by a full disk, a disk pulled out or the power, the library is whole in its old folder, and the next start offers to go on. If the folder is not there at a start, the program says so and begins no empty library in its stead. A network drive is refused: the database could be damaged there.

## What leaves your computer

Generating, editing and everything in the library work on your computer alone. There is no account, and the program sends no statistics of its use; the telemetry of the libraries inside it is switched off. What does go out:

| When | Where | What |
|---|---|---|
| At the first start, after an update, and when you install optional models or a tool | PyPI, PyTorch, GitHub, Hugging Face and the other sites the files lie on | Requests for the files |
| Shortly after the start and once a day, in the app, unless `Settings` › `Updates` has it off | GitHub | A question whether there is a newer version |
| When you open the `Catalog`, and while you use it | Civitai, Hugging Face | The search, and your key for that site if you gave one. Previews are loaded from these two sites and their picture servers alone; a picture a model's author keeps elsewhere is a link |
| When you press `Check for newer versions`, `Find` or ask for a model's data | Civitai | The hashes of model files, never the files |
| When you open `Fonts` in Settings or the list of HDRIs, look for pictures on the web, or fetch tags | Fontsource, jsDelivr and GitHub; Poly Haven; Openverse and the sites of its pictures; Danbooru | The search, and requests for the files |
| When you post a draft | Civitai | The pictures you chose and the data you left with them |
| When you press `Report a problem…` | GitHub, in your browser | Versions, the graphics card and the end of the logs; your user name, keys and tokens are taken out wherever they can be told. GitHub's form opens with the text in it, and it is published only when you press `Create` there |

As on any site, the one asked sees your IP address. Add-ons with code of their own may connect to what they like. The window is drawn by the system's WebView2 (WebKitGTK on Linux), which has settings of its own in the system.

## Limits

- Style packs are not edited here.
- Reference pictures: no style; the face alone only with FLUX.2 Klein, FLUX.3 Klein, Qwen-Image 2.1, MiniMax H3 Image, Ideogram 4.6 and Krea 2; nothing with Z-Image, FLUX.1, Chroma, Qwen-Image and MOSS-Image but ControlNet, and nothing at all with ERNIE-Image and Ideogram 4; no pose with MiniMax H3 Image, whose Extend also leaves a seam that shows, as Chroma's does; with Krea 2 a pose goes without regions and without other references; with Anima only models of the published depth (28 blocks). A model trained further from Anima with another number of blocks is offered none.
- Not put together: FLUX.1's Fill, Canny, Depth and Redux, Qwen-Image-Layered. They are not listed. FLUX.2 dev is listed as a model of another family: its text encoder has to be chosen by hand, and it was not run.
- Video: MiniMax H3, Wan 2.1 (text to video, image to video 14B, FLF2V, VACE without repainting a part of a video), Wan 2.2 14B, 5B and S2V, Wan Animate 2, SCAIL-2, HunyuanVideo 1.5, LTX-Video 0.9.x, LTX-2.3 and LTX-2.5 distilled only; not LTX-2 (19B), the full LTX-2.5 (dev), the first HunyuanVideo, Wan Fun or AnimateDiff. Videos are enlarged by SeedVR2 and RelayVSR alone.
- With models loaded in parts the Guide of the anatomy tool has no ControlNet to follow, and LoRAs made for SDXL do nothing.
- Before and after: the line is upright only; there is no difference view.
- Tried with SDXL checkpoints of the NoobAI line (eps and v-pred), an SD 1.5 checkpoint, two Anima models, Z-Image Turbo, FLUX.1 dev, schnell and Krea dev (fp8 at 1024 on 16 GB: about 19 s, 6 s and 17 s a picture; a Q8_0 GGUF of schnell draws too; bf16 files were not tried), Chroma1-HD (fp8 mixed at 1024 on 16 GB: about 25 s a picture, the first about 50 s, no longer when only 12 GB of the card are free; 8 steps with the Flash LoRA about 10 s; a Q4_K_S GGUF draws too, in about 50 s; Base, the Flash file and bf16 were not tried), FLUX.2 klein 4B and 9B, FLUX.3 klein and its base (int8 at 1024 on 16 GB: about 5 s and 17 s a picture, the first about 25 s, an edit about 10 s, no longer when only 12 GB of the card are free; a Q4_K_M GGUF draws too; bf16 and fp8 files were not tried), Qwen-Image and Qwen-Image 2512 (fp8 at 1328 on 16 GB: 20 steps about 65 s a picture, the 50 steps of 2512 about 4 min, 4 steps with a Lightning LoRA about 15 to 20 s; a Q4_K_S GGUF of 2512 draws too; bf16 and distilled files were not tried), Qwen-Image 2.1 (int8: about 10 s a picture at 1024, an edit with a second picture about 12 s on 16 GB), Krea 2 Turbo (int8: about 7 s a picture at 1024 on 16 GB; a Q4_K_M GGUF draws too; Raw, int8: 28 steps about 35 s, the 52 of its makers about 70 s, 8 with the Turbo LoRA about 10 s, no longer when only 12 GB of the card are free; repainting with it wants `Fit what is around`; bf16 files were not tried), MOSS-Image SFT (int8: about 13 s a picture at 1024 on 16 GB, 30 s for the first with the loading; a Q8_0 GGUF draws too; Base int8: about 11 s; the Turbo files were not tried), ERNIE-Image Turbo (fp8 at 1024 on 16 GB: about 7 s a picture, the first about 30 s, no longer when only 12 GB of the card are free; bf16 about 10 s; a Q4_K_M GGUF draws too, in about 13 s) and its base (bf16, 20 steps: about 40 s; its fp8 file was not tried), Ideogram 4 (int8 at 1024 on 16 GB: about 26 s a picture at 20 steps, the first about 55 s, 36 s when only 12 GB of the card are free, about 8 s at 4 steps with the TurboTime LoRA; its GGUF files were not tried), Ideogram 4.6 (int8 at 1024 on 16 GB: about 10 s a picture at 12 steps, the first about 30 s, 37 s at 2048, an edit 11 to 17 s, no longer when only 12 GB of the card are free; other formats were not tried), MiniMax H3 Image (w4a8 on 16 GB: about 5 s a picture at 1024 and 8 to 10 s at 2048, the first about 25 s; a Q2_K GGUF takes 10 s at 1024 and 21 s at 2048, no longer and with the same pixels when only 8 GB of the card are free; its other files were not tried); for editing Qwen-Image-Edit 2511 and FLUX.1 Kontext dev; for light IC-Light fc on DreamShaper 8. The app is tried on Windows with an NVIDIA card only.
- The Linux packages are untested on a real machine: with a graphics card they were tried only in Ubuntu 26.04 under WSL 2. There is no macOS app.

## Troubleshooting

| What you see | What to do |
|---|---|
| The page looks old after an update | Hard-refresh the page (Ctrl+F5) |
| `Fix` and `Letter` in the rail are grey | They work on a picked picture: pick one in the results first |
| No `Details` in the settings of `Hires fix` | The `ultralytics` folders of the models have no file with `face`, `hand` or `ntd11` in its name |
| The model list is empty | No checkpoint was found in the folder of models. Check it in `Settings` › `Model folders`, or add the folder where yours are |
| A LoRA is missing on the shelf | It is made for another base than the checkpoint: look in the folded lists at the end, or set the checkpoint's `Family` |
| A reference kind is not offered | The model cannot follow it, or a file it needs is not on disk: see [docs/REFERENCES.md](docs/REFERENCES.md) |
| A sampling option is not offered | The model or the request cannot take it: FreeU, SAG and PAG need a UNet model, SAG and PAG go without regions |
| `Split` is grey in the large view | The two versions have different aspect ratios, as after Outpaint: they show side by side |
| Downloads fail behind a proxy | The proxy of Windows and the variables `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY` are followed. Another one is set in Settings › `Connection`, where `Check the connection` says what is wrong. A proxy auto-configuration script (PAC) is not read: write the address by hand. When the first install cannot reach the web, the start page asks for the proxy itself: set it there and press `Start again`. The GGUF loader, Turbo and add-ons follow only the system's proxy |
| Something else is wrong | `Report a problem…` in Settings › `Diagnostics`, in Ctrl+K, beside a failed job and in the tray: it shows what would be sent, without keys, and opens GitHub |
| Civitai: a download or a draft post is refused | It needs an API key: paste one in the Catalog |
| A job says a text encoder or a VAE is missing | A model loaded in parts needs both beside it: see the table under [Models](#models) |

## For developers

| Document | What is in it |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The layers, the repository layout, how a job travels from a click to a picture, the data folder |
| [docs/API.md](docs/API.md) | The HTTP routes of the page |
| [docs/ADDONS.md](docs/ADDONS.md) | How to make an add-on: its files, what it can bring, code of its own |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Building the page and the app, the page without the app, the tests, conventions |
| [docs/REFERENCES.md](docs/REFERENCES.md) | Reference pictures in full: files, folders and what came of trying each way |
| [SOURCES.md](SOURCES.md) | What was copied from which repository and commit |

## License

The code is licensed under the [GNU Affero General Public License v3.0](LICENSE).

The bundled fonts keep their own licenses, in `fonts/bundled/licenses/`. Code taken from other projects keeps its license, as [SOURCES.md](SOURCES.md) says. Pictures you make with this tool are yours: the license covers the program, not its output.
