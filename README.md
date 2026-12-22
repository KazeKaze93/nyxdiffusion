# NyxDiffusion

**English** · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

**An interface for image generation built around the path of a picture, not around a prompt form.**

Make a sheet of cheap drafts, pick the best, and spend the expensive passes only on those: enlarge them, go over faces and hands, fix what the model got wrong, grade them, letter them. The whole way of working can be kept as a recipe and handed to someone else.

It is a desktop app for Windows with an engine of its own: a pinned copy of ComfyUI's core run as a library, with no node graph and no node packs.

It is meant for any model family the engine can put together, not for one kind of picture: SD 1.5, SDXL and its v-pred models, Anima, Z-Image, FLUX.2 klein, Qwen-Image 2.1 and Ming-Image today.

![The way of work in three steps: a sheet of eight drafts with four picked and one rejected, a picked one finished, then lettered](docs/images/hero.jpg)

> **Status: in development.** Every station works in the app and is described below as it is today. What was tried, with which models, is said where it matters, and what is missing is listed under [Limits](#limits).

## Contents

- [What it does](#what-it-does)
- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [Compose: the request from cards](#compose-the-request-from-cards)
- [Models](#models)
- [Reference pictures](#reference-pictures)
- [Pick: sheets and choosing](#pick-sheets-and-choosing)
- [The request form](#the-request-form)
- [The tray and the large view](#the-tray-and-the-large-view)
- [Finishing and details](#finishing-and-details)
- [Fix: anatomy, text, any spot, a larger canvas, a new pass, change, relight, adjust, frame, motion, warp, pixel art, colour](#fix-anatomy-text-any-spot-a-larger-canvas-a-new-pass-change-relight-adjust-frame-motion-warp-pixel-art-colour)
- [Adjust](#adjust)
- [Letter](#letter)
- [Video](#video)
- [Audio](#audio)
- [3D](#3d)
- [Compare: sheets with axes](#compare-sheets-with-axes)
- [Recipes](#recipes)
- [Statistics](#statistics)
- [Civitai](#civitai)
- [Merge](#merge)
- [Settings](#settings)
- [Themes](#themes)
- [Sounds](#sounds)
- [Languages](#languages)
- [Add-ons](#add-ons)
- [Where things are kept](#where-things-are-kept)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [For developers](#for-developers)
- [License](#license)

## What it does

| | |
|---|---|
| **Sheets instead of single pictures** | A request makes a sheet of drafts. Click picks, `X` rejects, `M` makes more like one of them. |
| **Finishing only what was picked** | The picked drafts are enlarged with an upscaler and gone over by the model; faces and hands are then found and repainted large. |
| **The request from cards** | A card is one style of a styles CSV pack. Chosen cards and your own words are put together into the prompt by [Style Grid](https://github.com/KazeKaze93/sd-webui-style-organizer)'s rules. |
| **Words** | Tags or sentences: booru tags offered while typing, a picture's tags or a description of it in sentences read off it, a short prompt written out into a whole one by TIPO, the A1111 family's prompt syntax and Dynamic Prompts' variants and wildcards. |
| **Models** | Checkpoints, LoRAs and embeddings as a shelf on Compose: previews, trigger words, notes, favourites, a checkpoint's own settings, and how often each was used and picked. |
| **Sampling options and a second model** | Deep Shrink, HyperTile, FreeU, SAG, PAG, NAG, Detail Daemon, CFG Rescale, step caches and the rest in the request form; a second checkpoint mixed in, or taking over the last steps. |
| **Speed** | A sheet shown at half of its steps and carried on in the background; also Turbo (TensorRT) for a series with one checkpoint and size, and the finish made ready while you look at the sheet. |
| **Reference pictures** | A picture the model follows for its pose, for who is in it, or for its style. |
| **Guides** | Up to four ControlNet units built from reference pictures: lines, edges, depth, pose, tile and the rest, each with what the model sees shown beside the picture. |
| **Regions** | Two to four characters with words of their own: bands, a 2 × 2 grid, painted parts, or one part per figure of a pose. |
| **Fixing** | Fourteen tools on a picked picture: anatomy ([sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix)), text in the picture ([sd-text-fix](https://github.com/KazeKaze93/sd-text-fix)), repainting any spot, extending the canvas, redrawing the whole picture, changing it as words say, new light, colour grading, cropping, a looping film from the still, a part moved by pins, pixel art, colour for a black and white photo, and a face that moves as in another film. Or the picture opened in Photoshop, Krita, GIMP or another editor, each save coming back as a new version. |
| **Adjust** | Levels, curves, white balance, colour ranges, LUTs, gradient maps, sharpening, light, depth of field, grain, halftone and line art, with parts drawn by brush, gradient or brightness. Saved as looks, put on every picture in work or on a folder. |
| **Before and after** | Any version of a picture beside the newest, side by side or under one line to drag. |
| **Lettering** | Speech bubbles, captions and sound effects, drawn with no model ([sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering)), and comic pages of several pictures. For the pictures that need it: not a step every picture goes through. |
| **Video** | Short films from words or from a picture: MiniMax H3 with its sound, Wan 2.1 (from words, from a picture, from a first to a last picture, a picture that speaks), Wan 2.2 5B and S2V, Wan Animate 2 and LTX-Video. Fast drafts first, then the one you like finished; any frame taken out as a picture. Films enlarged (SeedVR2), made smoother or slow, made into loops, put together in a film editor with music and titles, saved as MP4, GIF or WebM, or as Wallpaper Engine wallpapers. |
| **Audio** | Sounds and songs from words: Stable Audio Open, ACE-Step 1.5 and ACE Music V1 Flash, with words or instrumental; a sound put under a film. |
| **3D** | A model of an object from one picture: Hunyuan 3D 2.1 (the shape) and TRELLIS.2 (with textures), shown in a viewer that turns, lit by its lamps or a Poly Haven HDRI, saved as `.glb`. |
| **Sheets with axes** | One seed, one thing changed at a time: three outfits by three kinds of light, not nine chance seeds. |
| **Recipes** | Words, cards, settings, guides and finishing as one `.nyxd.json` file that works for someone who does not have your packs. |
| **Library** | Every picture kept, found by its words, cards, checkpoint, LoRAs, date and marks: opened large, its settings taken into the form, picked or sent to Fix. Drafts of old sheets are thrown away, so it says how many more matched. Exported as PNG, JPEG or WebP, with a watermark, with or without the settings. |
| **Statistics** | Which cards and settings get picked, and which never do. |
| **Civitai** | Search, a model's page, downloads into the models folder, updates of installed models, and drafts posted from the tray. Hugging Face searched and downloaded from the same station. |
| **Merge** | Checkpoints mixed into one by a share for each block, LoRAs baked in, a LoRA taken out of two checkpoints; tried on a sheet before it is saved. |
| **Add-ons** | Packs of cards, LUTs, fonts, looks, recipes, sampling options, steps of Adjust, tools of Fix, stations, mock-up templates, setups of the page, themes and translations from other people, added from a `.zip` and switched on and off without a restart. |
| **One library** | Every picture is a PNG with its generation parameters; picks survive a restart. |

## Requirements

| | |
|---|---|
| System | Windows 10 or 11, 64-bit. On Linux the app can be built, untried; there is no macOS app |
| Graphics card | NVIDIA, GTX 16xx / RTX 20xx or newer (CUDA 13 no longer runs on GTX 10xx and older). AMD, Intel and the processor alone are not supported yet |
| Video memory | About 4 GB for SD 1.5 and 8 GB for SDXL; 12 GB or more is better for Anima, Z-Image, FLUX.2 klein and Qwen-Image 2.1, less with their `.gguf` files |
| Driver | NVIDIA's 580 driver branch or newer |
| Memory | 16 GB; 32 GB is better for the larger models |
| Disk | About 5 GB beside the program: the program about 150 MB, its own Python about 4.5 GB. Models are read where they are and not copied |
| Models | SD 1.5 and SDXL checkpoints; also Anima, Z-Image, FLUX.2 klein 4B and 9B, Qwen-Image 2.1 and Ming-Image, as `.safetensors` or as quantized `.gguf` files (the GGUF loader is installed from the form), see [Models](#models) |
| Python | Not needed beforehand. The app installs its own Python 3.12, with every package at a tested version, on the first start |
| Node.js | Not needed. The page is shipped built |
| Optional | Detector models (YOLO) in the `ultralytics` folders of the models, for going over details after finishing. The text tool's detector models, without which it finds text by looks alone. A WD tagger on disk, for reading tags off a picture and for checking regions |

## Install

NyxDiffusion is a program of its own, in its own window. It brings its own copy of ComfyUI's core (0.49.1) and runs it as a library in a process of its own: no node graph, no node packs, the same pixels as ComfyUI gives for the same seed. On Windows it installs with `NyxDiffusion_<version>_x64-setup.exe`, without administrator rights, and starts from the Start menu or the desktop. There is no published installer yet: it is built from this repository (`docs/DEVELOPMENT.md`).

On the first start it shows one screen, a picture beside a short form (the night picture with the dark look, the same scene in the morning with the light one), each choice filled in with what it finds on the machine:

1. The folder of models. It may be laid out as Stability Matrix's shared models (`StableDiffusion`, `Lora`, ...) or as ComfyUI's `models` folder (`checkpoints`, `loras`, `diffusion_models`, ...): the layout is told from the folder.
2. Whether to copy, once, from a ComfyUI it finds: the models of the ControlNet preprocessors (the `ckpts` of `comfyui_controlnet_aux`), the text tool's detector models (those of sd-text-fix), the ComfyUI Style Grid's packs and thumbnails, and its `extra_model_paths.yaml`, whose folders of models the engine then reads too (a ComfyUI of Stability Matrix keeps its models elsewhere and lists them only there). From an A1111, Forge or reForge with Style Grid it finds, the Style Grid's packs (those beside `styles.csv` and in the extension's `styles/`) and thumbnails. Each install found is a line with its own box, all ticked at first; `Add another folder…` adds one it did not find. NyxDiffusion then does not need them again.
3. Whether to copy the pictures, recipes and notes of NyxxWorks, NyxDiffusion's earlier name.

Nothing in the folders it copies from is changed. Then it installs its own Python beside the program: Python 3.12 with every package at a tested version, about 3–4 GB downloaded; NVIDIA graphics cards only for now. A stopped install goes on from where it was at the next start. A settings file of an earlier version that named a ComfyUI install is taken over: that install's `models` becomes the folder of models, and the one-time copy is made on the next start.

Everything it keeps is beside the program: `Library`, `Engine`, `Logs` and `settings.toml` (see [Where things are kept](#where-things-are-kept)); uninstalling leaves them. The tray icon shows the window, opens the pictures folder and the engine's log, puts together a report of a problem for GitHub (sent by you, signed in there), restarts the engine, and opens these settings again. Closing the window quits, and asks first while a job runs or a tool holds work that was not kept. When the engine stops on its own, the window says so with the last lines of its log.

On Linux the app builds as an AppImage and a .deb (`docs/DEVELOPMENT.md`), not yet tried on a real machine; there it keeps everything in `~/.local/share/NyxDiffusion` (`$XDG_DATA_HOME`), as the install folder cannot be written. There is no macOS app.

**Updates.** The app looks for a new version on the project's GitHub releases 20 seconds after it starts (`Look for a new version when the app starts` in Settings › `Updates`, on at first), or when `Look now` is pressed there. A version found is shown there with its notes, and the tray menu offers `Install NyxDiffusion <version>…`. Nothing is installed until you say so: it asks first, and says when a job is still running or a tool holds work that was not kept. Only a version signed by the project's author is installed; the app closes, the new version is installed and starts again. `Library`, `Engine` with its Python, `Logs` and `settings.toml` are kept. A build made without the signing key cannot update itself: install the new version over the old one, which keeps the same folders.

## Quick start

1. Start NyxDiffusion from the Start menu. It opens its window once its engine is up.
2. On **Pick**, press the request at the left of the line under the station's bar: the form opens. Write a prompt there, close it, and press `Make a sheet` (`Ctrl+Enter` in the prompt does the same).
3. Click the drafts worth keeping. They go to the tray at the bottom and stay there, also after a restart.
4. Press `Finish` in the tray. Each picked draft is enlarged and gone over, and stands in the tray in place of its draft.
5. Point at a picture in the tray and send it to `Fix` from the small panel above it, or to `Letter` if it is to be a comic panel. `Keep` in the station's bar puts the result back into the tray.

The stations are in the rail at the left of the window, each a sign with its name under it. At the top is the usual order of work, **Compose › Pick › Fix**, then **Compare**, **Letter** (for the pictures that get lettering) and **Video** beside it, **Audio** and **3D** too when such a model is on disk. Lower down are the places of what is kept: `Library`, `Recipes`, `Statistics`, `Civitai`, `Merge` (where the engine can merge) and `Add-ons`. `Settings` is last, at the foot of the rail. When the window is lower than 860 px, the places of what is kept fold into one item, `Kept`, which opens a list of them; the place you are on shows in its stead. A place pressed again leads back to Pick. Above the work area is the station's bar: the station's name and a line of what it does at the left, the loaded checkpoint at the right (outside Fix and Letter). NyxDiffusion opens on the station it was left on; the first time on Compose, or on Pick when there are sheets already.

Most settings say what they do: point at one, and the line at the bottom of its panel explains it.

## Compose: the request from cards

![Compose: packs and categories on the left, cards as tiles in the middle with their place in the prompt, the request on the right](docs/images/compose.jpg)

A card is one style of a pack; a pack is a styles CSV file of the A1111 family (`name`, `prompt`, `negative_prompt`, and in the packs of [Style Grid](https://github.com/KazeKaze93/sd-webui-style-organizer) also `description` and `category`).

- On the left the models, the reference pictures, the favourite cards and the packs with their categories; in the middle the cards with a search over names, descriptions and tags; on the right the request: the chosen cards, the LoRAs, the reference pictures, the guides, the regions, your own words, and the prompt as it will be.
- A card is a tile with its name, and at sizes M and L (`Tiles S M L` in the search row, kept in the browser) with its picture; a card without a picture is a plain tile with its name, its words and `no picture yet`. Tiles stand in groups by category, written in ordinary case even when the pack writes it in capitals; a category has its color, worked out from its name the way Style Grid does it, shown only as a dot and a short line on top of the tile, never as the tile's ground. What a card adds is read in the line under the grid, for the card under the pointer. A card that adds nothing and only holds back has a minus before its name.
- A click chooses a card, one more takes it out. A chosen tile and its chip in the request show a number: the card's place in the prompt.
- The star on a tile makes the card a favourite; `Favourites` in the list on the left shows them all, from every pack.
- A card's picture is, in this order: one you chose for it, one made for it, or the thumbnail Style Grid already keeps for it (read only, never written). `Make pictures · N without` on a category's heading makes the missing ones with the request's model and sampling, a card alone over base words you set once, one seed for the run; the run shows in the queue and can be stopped. `Make its picture` on a tile without a picture (under the pointer) makes that card's alone; with one pack shown, `Make pictures for this pack…` in the search row makes the whole pack's, as `···` on the pack does; `···` on Favourites makes the favourites', and a search offers `Make pictures for these N`. The dialog keeps a model of its own for card pictures (checkpoint, sampler, steps, CFG), apart from the request, and says how many pictures and about how long; a run over 200 asks for a tick. A run is made category by category, and a sheet asked for meanwhile is made between two cards: the run pauses and goes on by itself. Right-click a card for `Make its picture`, `Choose from pictures made with it…`, `Use Style Grid's picture`, `Hide this picture` (Style Grid's, without touching its file) and `Remove this picture`; the large view of a picture offers `Use as a card's picture` when it was made with cards. At size S the picture shows on a pause over the tile. Outside the grid a card shows its picture as a small round mark, or a dot in its category's colour: on the chosen cards, in the large view's lists, in Compare's headings of a cards axis; in Recipes and Statistics a name with a picture is underlined with dots. A pause over any of them shows the picture larger.
- `One of these per picture` on a category's heading puts `{sg:category}` into your words: each picture of the sheet draws one card of that category.
- A card is known by its pack and its name together, so the same name in two packs is two cards.
- The prompt is put together by Style Grid's rules: your words first, then the cards in the order chosen; a card with `{prompt}` in it takes what is before it into that place; a tag said twice is said once, with the higher weight; a negative tag that the prompt also asks for is left out. Words written as sentences (for models with a language encoder) are left as they are, and what is added after a sentence follows it with a space, not a comma.
- `Make a sheet of N` makes the sheet and goes to Pick. The settings of the sheet are one line above the button; pressing it opens the same form as on Pick.
- Style Grid's tokens work in your own words: `{sg:lighting}` draws a card of that category for each picture (the same one again for the same seed), `{sgd:lighting}` deals them like a deck over the sheet, so none comes twice before every one has come. Each picture keeps the words as drawn and the cards it drew.
- Variants and wildcard lists, as Dynamic Prompts writes them: `{red|blue|green}` takes one for each picture, `{2$$hat|scarf|gloves}` two of them, `{0.2::rare|common}` with weights. `__places__` takes a line of `places.txt` from the `wildcards` folder in NyxDiffusion's data (folders too: `__places/indoor__`, `__places/*__`); add-ons can bring lists. Under the words, Compose says what each will draw.
- A picture dropped on your own words, with a tagger on disk, offers `Take its tags into the words`: its booru tags are read and put at the end.
- While a tag is typed in the words (also a part's words and the negatives), tags are offered: the trigger words of the LoRAs chosen first, then booru tags, the most used first, then cards whose name starts so (chosen into the request, not written). Up and Down move, Enter or Tab takes one, Escape closes. The tags come from the tagger's own list when a tagger is on disk, and from tag lists put into the data folder's `tags` folder in a1111-sd-webui-tagcomplete's format (`danbooru.csv`, `e621.csv`: name, category, count, aliases). Words written as sentences are left alone; Ctrl+Space asks for tags for the word being typed.
- With a TIPO model on disk, `Write it out` under the words has it write short words out: more tags after tags, the sentences carried on after sentences. Your words stay as they are, Undo takes it back, and each press writes them anew. TIPO's first family is taken (KBlueLeaf's TIPO-100M, TIPO-200M, TIPO-500M and their fine-tunes, from Hugging Face: `config.json`, `model.safetensors`, `tokenizer.model`, `added_tokens.json`), put into a `TIPO` or `PromptExpansion` folder beside the model folders; it runs on the CPU in a few seconds. Mind each model's license: TIPO-100M is Apache-2.0, the others are under the Kohaku License.
- A picture carries the whole prompt in its PNG text, so it can be opened anywhere. A second text of its own, `nyxdiffusion`, keeps your own words and the cards it was made with apart, so another NyxDiffusion names them.

Where packs are found: `Library/style_grid`, the copy of the Style Grid's packs and thumbnails (of ComfyUI, A1111, Forge or reForge) made on the first start; then `Library/styles`, for packs put in by hand.

Packs are only read. The pack in the screenshots is a small demonstration pack, not one that comes with NyxDiffusion.

## Models

`Checkpoints`, `LoRAs` and `Embeddings` at the top of Compose's list open the models of the folder of models, as tiles by folder, with a column for the one chosen.

- A search over names, trigger words and tags, and a sort: by folder, newest files, last used, most used, most picked. `Favourites` on each kind, starred as cards are.
- Each tile shows the model's preview where there is one, and how often it was used and picked (`used 12 · picked 4`).
- The column of the chosen model: its picture, your own note on it, the line it belongs to (NoobAI, Illustrious and so on), its trigger words, and for a LoRA its weight. The ticked trigger words go into the words with it; a weight you set is kept for next time.
- A LoRA made for another base than the checkpoint's is put away under `For other bases (N)`, folded. NoobAI and Illustrious count as one line.
- A checkpoint can have settings of its own: picking it then takes them over the form's. `Keep the form's settings as X's own…`, in the request form, saves them.
- A LoRA in the request is a chip with its weight, under `LoRAs` in the request panel; `Browse` opens the shelf. A LoRA's weight can change over the steps: `<lora:name:0@0,1@0.5>` is off at first and at full weight from half of the steps. `Where it works` in the chip puts a LoRA on some blocks of the model only, on SD 1.5 and SDXL: `Without its style` keeps what it draws and not how it draws it, `Its style only` the other way round. The tag is the one of the sd-webui-lora-block-weight extension, `<lora:name:1:lbw=STYLE>`, and a list of block weights in its order works too.

The folders are named here as in ComfyUI's `models`; in Stability Matrix's layout they have its own names (`StableDiffusion` for `checkpoints`, `Lora`, `DiffusionModels`, `TextEncoders`, `VAE` and the rest).

- **Checkpoints** of `checkpoints`: SD 1.5 and SDXL, loaded whole.
- **Models loaded in parts**, of the families NyxDiffusion knows how to put together. Such a model is a file of `diffusion_models`; its family is told by the header of the file, not by its name. Beside it NyxDiffusion loads a text encoder and a VAE, as ComfyUI's own workflow for that family does; without one of them the job says which is missing.

  | Family | Text encoder (`text_encoders`) | VAE (`vae`) | The form starts with |
  |---|---|---|---|
  | Anima (Base, Aesthetic, Turbo) | `qwen_3_06b...` | `qwen_image_vae...` | 30 steps, CFG 4.5, `euler`, `simple`; a file with `turbo` in its name: 10 steps, CFG 1 |
  | Z-Image | `qwen_3_4b...` | `ae` | 25 steps, CFG 4, `res_multistep`, `simple`; a file with `turbo` in its name: 8 steps, CFG 1 |
  | FLUX.2 klein 4B and 9B | `qwen_3_4b...` for 4B, `qwen_3_8b...` for 9B (told by the header) | `flux2-vae...` | 4 steps, CFG 1, `euler`; a file with `base` in its name: 20 steps, CFG 5 |
  | Qwen-Image 2.1 | `qwen3vl_8b...` | `qwen_image_2.1_vae...` | 25 steps, CFG 1, `euler`, `simple`; a file with `turbo` in its name: 8 steps |
  | Ming-Image (Design) | `ling_mini...` | `ming_image_vae...` | 12 steps, CFG 1, `euler`, `simple`; its flow shifted by the picture's size, as its template |

  All of them at 1024 by 1024. FLUX.2 has a schedule of its own, set by the size of the picture, so the form's schedule is not used with it.
- **GGUF models.** A model of these families may also be a quantized `.gguf` file in `diffusion_models` (Q8_0, Q4_K and the like), told by its header the same way, with the same text encoder and VAE. It is loaded by city96's ComfyUI-GGUF: the form offers to install that loader (about 1 MB, into `Engine/gguf`), and the GGUF models join the list once it is there. A GGUF model is smaller on disk and in memory, not faster.
- **Models that only edit**, of `diffusion_models`: they change a picture as words say (Fix › Change, and Light's finish) and are not offered for drawing. Each is put together as ComfyUI's own workflow for it does.

  | Model | Told by | Beside it | Runs with |
  |---|---|---|---|
  | Qwen-Image-Edit (2511, 2509, the first) | its header; 2509 and the first by `edit` in the name | `qwen_2.5_vl_7b...` in `text_encoders`, `qwen_image_vae...` in `vae` | 20 steps, CFG 4, `euler`, `simple`; the encoder sees the picture too |
  | FLUX.1 Kontext dev | FLUX.1 dev's header and `kontext` in the name | `clip_l...` and `t5xxl...` in `text_encoders`, `ae` in `vae` | 20 steps, guidance 2.5 (CFG 1), `euler`, `simple` |
  | IC-Light (`iclight_sd15_fc`; `iclight_sd15_fbc` lights by a background), Light's finish only | its header | an SD 1.5 checkpoint in `checkpoints`: the picture's own when it is SD 1.5, else the first | 25 steps, CFG 2, `dpmpp_2m_sde`, `karras`; at about 512 by 640, then 1.5 times larger |

  FLUX.2 klein 9B and FLUX.1 Kontext dev are under Black Forest Labs' non-commercial licence: their files on Hugging Face open after it is accepted there.

Where a pass differs from ComfyUI's own nodes:

- `<lora:name:weight>` tags in a prompt are taken out and the LoRAs loaded.
- A pass over an existing picture (finishing, the tools of Fix) runs the share of the steps that its strength is, as on the A1111 family: 25 steps at strength 0.4 are 10 steps.
- The tools of Fix repaint a spot as the A1111 family's "only masked" does: a square around it, enlarged, repainted and put back, so nothing outside the spot changes.

## Reference pictures

![A reference card put into the request: what of it is followed, and its weight](docs/images/references.jpg)

A reference card is a picture the model is asked to follow. `Reference pictures` at the top of the list on Compose: add pictures from your disk, or open any picture of a sheet large and press `Use as a reference`. A request follows three at most, each with a weight.

`Find on Openverse`, among the reference cards, searches Openverse for openly licensed pictures of Flickr, Wikimedia and other sites, only those whose licence lets them be changed and used for anything (CC0, public domain, BY, BY-SA). `Keep as a reference card` keeps the one picked; the card keeps its title, who made it, its licence and its page, and shows them under it: give credit where the licence asks for it. Openverse needs no key and is asked only when you search.

| Followed for | What comes over |
|---|---|
| Pose | The pose of the body. Who it is and where comes from the words and cards |
| Character | Who is in the picture: the hair, the face, how they are drawn. The words set the scene |
| Style | The palette and the light |

What a model can follow, and with what:

| | Pose | Character | Style |
|---|---|---|---|
| SD and SDXL | DWPose with an `openpose` ControlNet | The model's own attention, needs no model | Not offered |
| Anima | The outlines of the reference, with Anima's control patch | Anima's IP-Adapter with SigLIP2 | Not offered |
| Z-Image and FLUX.2 | Not offered | Not offered | Not offered |

What the model cannot do is not offered, and the page says with what each reference is followed. Nothing is downloaded: the models have to be on disk. Which files, where they go, and what came of trying each combination is in [docs/REFERENCES.md](docs/REFERENCES.md).

A recipe holds no pictures: it names the reference cards it follows, and on another NyxDiffusion they are followed only where the same cards are there.

### Guides

`Add a guide` in Compose's request panel (`Guides N of 4`) turns a reference card into a ControlNet unit: the model follows the card's lines, edges, soft edges, scribble, depth, normals, segmentation, pose, tile, colours or what is around a spot. A guide opens over the card grid with the card and what the model sees from it side by side, and beside them its settings: the kind, the reader (a preprocessor) and its own settings, the model, the weight, the steps it acts in, and a mask card that keeps the guide to a part of the frame. The preview is asked for when a setting is let go.

The guides run as the core's ControlNet nodes, every guide balanced. The readers are NyxDiffusion's copies of those of `comfyui_controlnet_aux` (DWPose, Lineart standard, Anime lineart, Depth Anything V2, Tile) and the core's own Canny. A reader is offered only when its model files are in `Engine/preprocessors`, where the first start copies them from a ComfyUI that has them; nothing is downloaded.

A union model (ProMax and the like) is offered for every type it knows. Diffusion transformers (Anima, Z-Image, FLUX.2) take no guides.

`A QR code`, among the reference cards, makes a card of a QR code from a link or a few words. Guided by it as a `QR code` guide, with a QR ControlNet in the models' `controlnet` folder (QR Code Monster, `control_v1p_sd15_qrcode_monster_v2.safetensors` for SD 1.5, OpenRAIL++; the Illusion Diffusion models), the picture is drawn round the code and can be scanned. At a weight of 1.1 every picture tried scanned; at 0.9 the scene shows more and some did not; at 0.8 none. Try the picture with a phone. The code has the highest error correction and a white border round it: a scanner finds a code by that border, so leave it light.

### Regions

`Split the frame`, under the guides, gives two to four characters words of their own, and words they must not have. Your own words and the cards still speak for the whole frame. The parts open over the card grid, with the frame in the request's shape. `How the frame is split`:

| Kind | The parts |
|---|---|
| Bands | Side by side or one above the other, with a line to drag between two parts |
| Grid 2 × 2 | Four parts; the cross of the grid is dragged |
| Paint | Painted by hand where each one is (keys `1`–`4` a part, `E` erase, `[` `]` brush size). Ground no part covers has the whole frame's words only |
| From the pose | One part for each figure of the Pose reference, read by the pose reader (DWPose); `Show the pose` draws the bones under the parts |

While there are regions, `Cards go to` above the grid says which part's words a clicked card goes into. `How firmly each part holds` and `Keep the parts apart` are there too; diffusion transformers do without the second. A `<lora:…>` in a part's words acts in that part only, on SDXL models; a LoRA with a weight over the steps belongs in the base words. Regions go with a Pose reference, not with a Character or Style one.

Where a tagger is on disk, each picture made with regions is checked: the tagger reads each part and looks for that part's own words, and for the other parts' words. The tile on Pick carries the result (`2 of 2`, or what went wrong, such as `Part 2 took part 1's look`), and the large view says per part what was seen and what came from another part.

**A pose set by hand.** A Pose reference in the request has `Set the pose by hand`: its skeleton, as the pose reader finds it in the picture fitted to the frame, lies over the picture, and each joint can be dragged. A bone moves the whole figure, a wrist takes its hand along and the nose its face; a double-click hides a joint (out of the frame, behind the body), `Mirror` turns a figure the other way round, `Add a figure` puts a standing one beside, four at most, and Ctrl+Z goes back a step. `Keep this pose` keeps it as a reference card of its own in the old one's place; the old card stays. Its picture is the skeleton drawn as an OpenPose preprocessor draws it, and it is followed as it is, with no pose read: it needs only the `openpose` ControlNet. Regions `From the pose` take its figures as they are set. An Anima model follows a pose by the outline of the picture, which a pose set by hand has none of, so there it is not offered.

## Pick: sheets and choosing

![Pick: the request in one line, sheets with the drafts kept and picked, the tray at the bottom](docs/images/pick.jpg)

| | |
|---|---|
| **A sheet** | The request is one line above the sheets; pressing its words opens the form (see below). `Pictures` and `Make a sheet` are at the right of the line. |
| **Picking** | Click or `Space` picks, `X` rejects, the arrows go from picture to picture. Picked pictures stay in the tray at the bottom, also after a restart. `?` at the right of the line lists the keys. |
| **Tiles** | Three sizes, `S` `M` `L`. A sheet's heading says its time, your own words and how many were picked and rejected. Pointing at a tile shows its three quick actions along its foot, each with its key: `Large` `V`, `More like it` `M`, reject; on a narrow tile only the keys. A rejected picture stays dimmed. The request floats over the sheets as one card. |
| **More like this** | `M` on a picture makes a sheet of pictures like it: the same seed with a variation seed for each. A slider says how different they may be. |
| **Looking closely** | `V` or a double click opens a picture large: see [The tray and the large view](#the-tray-and-the-large-view). |
| **Reading a picture file** | A picture dropped on the page opens `What this file says`: its words and settings against your request, read from the A1111 family's text (PNG, JPEG, WebP), a ComfyUI graph (from the sampler that starts from an empty picture) or NyxDiffusion's own text. Nothing is written until you choose: `Use its settings` (with Undo), `Take` on one line, `Add it to the library`, `Use as a reference`, `Take its tags` or `Take its description`. Several files are read one at a time and can go in as one sheet. |
| **The queue** | One job at a time, the rest wait their turn. A sheet that was asked for stands on the page at once, with a dashed tile for every picture to come, so nothing moves when they arrive. A cancelled job ends after the picture being made. |

Every picture is kept as a PNG with its generation parameters, in the form the A1111 family writes them.

## The request form

The form that opens from the request's line, on Pick and on Compose, holds the prompt and the negative, the size, steps, CFG, sampler, schedule, seed and how many pictures, and `More settings` for the rest.

- **Model**: the loaded checkpoint or another of the folder of models, with its own settings under it (see [Models](#models)).
- **A second model**: `None`; `Mix in` another checkpoint for this sheet, with `Its share`; or `Go on with` another one `From this share of the steps`, as a refiner would. Offered where there is another checkpoint of the same kind.
- **Sampling options**, each a switch with its own settings, all off unless turned on, in a sheet's pass and in finishing:
  - guidance: SAG, PAG, FreSca, APG, TCFG, Perp-Neg, Detail Daemon; NAG for FLUX.2 klein at CFG 1; skip-layer guidance for Anima, Z-Image and FLUX.2 klein;
  - for v-pred models and a high CFG: CFG Rescale, Dynamic Thresholding, AutomaticCFG, Skimmed CFG (one at a time);
  - the UNet: Deep Shrink, HyperTile, FreeU;
  - words: Cutoff (colours kept on what they are written for) on SD 1.5 and SDXL;
  - speed: Skip late CFG; DeepCache, EasyCache, LazyCache and Spectrum (steps forecast from the ones before: about a third faster on SDXL and Anima, the same scene).

  What the model or the request cannot take (FreeU, SAG and PAG on a diffusion transformer, SAG and PAG with regions) is not offered. An add-on can bring more.
- **Clip skip** and a **VAE** in place of the checkpoint's own, both kept in the picture's text.
- **Shift** for Anima and Z-Image, and **v-pred** (with or without zero terminal SNR) for an SD 1.5 or SDXL checkpoint whose file does not say it is one: fields beside CFG, shown only for the models that take them, kept in recipes.
- **The prompt**: the A1111 family's syntax works: `[a:b:when]`, `[a|b]`, weights, `BREAK`; on SD 1.5, SDXL, Anima and Z-Image also a negative weight, `(hat:-1)`, which takes the thing away (NegPiP).
- **Show the sheet half-way**, on Pick (on by default): each picture shown at half of its steps, then carried on in the background, for the samplers that allow it. `Turbo (TensorRT)` builds an engine once for each set of checkpoint, LoRAs and size; a step then takes about 45% less time.
- **Pictures at once**, in the sheet's form: several pictures of the sheet made in one pass of the model, each the picture its seed gives alone. Words drawn for each picture, references, guides, regions, Turbo and transparent pictures go one picture at a time, and the form says why. A batch shown half-way is carried on one picture at a time, each to the picture its seed gives alone. A pass the card has no memory for is made again with half as many.

## The tray and the large view

![A picture large: one bar under it with what can be done, and how it was made opened above the bar](docs/images/viewer.jpg)

The tray at the bottom holds the pictures in work, in groups by how far along the path they have come, each with its count: `draft`, `finished`, `fixed`. Statistics, Settings, Civitai, Merge and Add-ons have no tray: they give its height back. Lettering is beside the path: a lettered picture stays in the group it had reached before its lettering, with a small speech-bubble mark.

- Pointing at a picture in the tray opens a small panel above it: `Fix`, `Letter`, `Animate` (when a video model is on disk), `Make 3D` (when a 3D model is on disk), `Take out of work`, and `Open the page` for a comic page kept from Letter.
- Beside the tray: the menu `With these` (`Make a comic page…`, `Make a collage…`, `Post a draft to Civitai…`), the line saying how pictures are finished, and `Finish N`.

  `Make a collage…` lays pictures in work on a canvas: press one to lay it on, drag it, size it, mirror it, move it forward or back; the background is a colour or one of the pictures. With a background removal model (BiRefNet) each picture goes on cut out. `Make it and redraw` makes the canvas a picture in work, its words those of the pictures and then of the background (without their `white background` and the background's `no humans`), and opens it in Redraw: a strength of 0.4 to 0.5 puts the pieces in one light.

A picture opens large with `V`, a double click, or a click in the tray. The wheel zooms, a drag moves, `0` brings back the whole picture, `1 : 1` shows it pixel for pixel. One bar floats under the picture: where it is on the sheet, its seed and size, then what can be done with it, each action with its key and the mark first (`Picked` turns blue). `How it was made` opens your words, the cards in their order, the settings and the sheet; `···` holds the rest. The arrows at the sides of the picture step through the sheet.

| Key | |
|---|---|
| `P` | Pick, or take the pick back |
| `X` | Reject |
| `M` | More like this |
| `C` | Keep it on the left: the arrows then bring the others of the sheet beside it, and both always show the same spot at the same size |
| `B` | Before: the version it was made from, beside it (opened from the tray) |
| `S` | Side by side or Split, while a before is shown |
| `←` `→` | Step through the sheet |
| `Esc` | Close |

For a picture of a sheet there are also `Save as a recipe`, `Use as a reference` and, with a tagger on disk, `Take its tags`. With a captioner on disk there is `Take its description`: the picture described in sentences, for models that read sentences. A captioner is a Florence-2, Qwen2.5-VL, Qwen3-VL or JoyCaption model folder in the transformers format (`config.json` and its `.safetensors`), put into a `Captioners` folder beside the model folders; nothing is downloaded. JoyCaption (`fancyfeast/llama-joycaption-beta-one-hf-llava`) also describes in sentences what the others leave out, adult pictures included, but it is 17 GB. A captioner runs on the graphics card while nothing is being made and it fits the card, after asking the engine to make room, and goes back to the computer's memory after each picture; one larger than the card runs on the processor, which for JoyCaption takes about two minutes a picture. When the words are sentences, `Take its tags` leaves out the tags they already say.

A picked picture can be edited in another program: `Edit in Photoshop` (the editor chosen last; `Another program…` lists the others found: Photoshop, Krita, GIMP, Paint.NET, Clip Studio Paint, also bought on Steam, and the program PNG files open with). The version on show is saved into the data folder's `edits` folder and opened there; each time it is saved, it comes back as the picture's newest version, the one before it kept. A picture file dropped on the large picture does the same, which is the way from another machine: `Download it to edit`, then drop the saved file back.

`Export…`, among the large view's actions, writes the picture out as PNG, JPEG or WebP (`Quality` 60 to 100, or `Lossless`), made smaller to a `Long side` of 512 to 8192 if asked (never larger). `Generation settings` has to be answered each time: `Keep them`, as the A1111 family writes them, or `Take them off`. A `Watermark` can be stamped on: a line of text in a font of this computer, with an outline or a shadow, or a picture with alpha, kept in `marks/` of the data folder; its place (nine), size, margin and opacity count by the picture's short side, so it looks the same on any size. `File names` take `{seed}`, `{id}`, `{n}` and `{date}`. In the Library, `Export the N shown…` does the same for the pictures found, each in its newest version, 2000 at most: as a `.zip`, or into a folder (at first the data folder's `exports/<date>`). The library's own files are only read.

![Two drafts side by side in the large view, zoomed and moved together](docs/images/viewer-compare.jpg)

### Before and after

A picture opened from the tray opens beside the version it was made from: its draft, its finished version, the version before a fix or a grade. `Before` at the bottom left is a menu of every version of the picture, in the order they were made, each with what made it and its size; the one it was made from is marked, and the newest stands on the right.

- `Side by side` shows the two in two panes that zoom and move together.
- `Split` shows them in one place, before on the left of a line and after on its right. Drag the line, or move it with the arrows while it has the focus (`Shift` for larger steps). Split needs two pictures of one shape; an extended picture shows side by side.
- The choice is kept in the browser.

![A lettered picture against its finished version, under one line, with the version menu open](docs/images/before-after.jpg)

## Finishing and details

The picked pictures are enlarged with an upscaler and gone over by the model, from the picture itself. A finished picture stands in the tray in place of its draft, and opens beside it.

![A finished picture on the left, its newest version, lettered, on the right](docs/images/finished-compare.jpg)

How pictures are finished is said in one line beside `Finish`; pressing it opens the panel with the upscaler (`Enlarge with`), `How much larger`, the strength and the details. Everything there applies by itself.

- `Enlarge only` runs the upscaler alone, with no pass of the model: seconds, and nothing of the picture changes. Details still run.
- Kandinsky ImageSR 2.0 is an upscaler too when its file is in the folder of diffusion models (`transformer/diffusion_pytorch_model.safetensors` of kandinskylab/Kandinsky-ImageSR-2.0, 7.9 GB, under any name) and FLUX.1's VAE (`ae.safetensors`) in the folder of VAEs. It enlarges by 2 or 4 in one step of its own and draws fine detail back (ropes, nets, wood grain); on a 16 GB card 768 × 512 takes 4 s at 2× and 18 s at 4×.
- `Go over it in tiles` has the model go over the picture one 1024 px piece at a time, for a card that runs out of memory at 2× and more. It makes nothing better, and where two pieces disagree a figure can come out half seen. A picture with regions, a LoRA in a region, HyperTile or a pose kept is finished the plain way, and the page says which ones and why. It is off by default.
- `Keep the pose`, where poses can be followed, has the finishing pass follow the request's pose references and pose guides again, each with its own settings and mask (`· pose kept` in the line). Guides of other kinds and the character and style references are not used again: they are in the picture already. It is off by default; the pass is slower with it.
- `Finish a folder…` finishes every picture of a folder on the machine the engine runs on with these settings; the pictures come in as one new sheet on Pick. The files in the folder are only read.

Finishing starts from NyxDiffusion's own numbers below. What you change in the panel is remembered; `As at first` goes back to them.

A whole figure leaves a face or a hand a handful of pixels, and they come out vague. With `Details` on, each finished picture is gone over once more: detectors find those places, and each is repainted large with the words of the picture and put back. It is what the ADetailer extension does on the page of the A1111 family; here it is a part of finishing and needs no extension.

![How pictures are finished: the panel that opens from the tray](docs/images/details-steps.jpg)

| Step | Detector file whose name has | How sure | Places at most | Strength |
|---|---|---|---|---|
| parts | `ntd11` | 0.8 | 6 | 0.3 |
| face | `face` | 0.3 | 6 | 0.3 |
| hands | `hand` | 0.5 | 2 | 0.4 |

- The detectors are YOLO models (`.pt`, `.onnx`) read through `ultralytics`. NyxDiffusion looks for them in the `ultralytics` folders of the models (`ultralytics`, `ultralytics/bbox`, `ultralytics/segm`; `Ultralytics` in Stability Matrix's layout). It downloads none. A step with no file is left out; with no files at all there is no `Details` switch.
- A detector file runs code when it is loaded. Put only files you trust into those folders.
- Under `Details` in the panel are the steps: each can be turned off, and how sure its detector must be and how strongly a place is repainted can be set. `As at first` brings back the numbers of the table. What is set is remembered and goes into a recipe.
- Each step looks at the picture as the steps before it left it. What was found and done is kept with the picture.
- If a detector fails, the picture is kept as it was finished, and the job says what went wrong.
- Tried with an SDXL checkpoint: on a small figure seen from afar, a face of scribbled lines and broken eyes came out clean. On a face that already fills a good part of the picture there was no gain, only a face a little changed. Finishing took about twice as long (15 seconds against 7 for a face and two hands).

## Fix: anatomy, text, any spot, a larger canvas, a new pass, change, relight, adjust, frame, motion, warp, pixel art, colour

A picked picture is sent to Fix from the tray (`Fix` in the panel above a picture there, or `Fix` in the rail). The station has fourteen tools, in a palette at the left of the picture, in three groups: `Mend with a model` (Anatomy, Text, Repaint, Extend), `Change with a model` (Redraw, Change, Relight, Colour, Face) and `By hand, no model` (Adjust, Frame, Motion, Warp, Pixel art). When the window is narrower than 1240 px, the palette shows the signs alone, with the names in tips. The station's bar names the tool too (`Fix › Repaint`). The seed and size, undo and redo, `Keep` and `Close` of every tool are at the right of that bar, always in the same place. In every tool that changes the picture, `Hold to see the picture`, or the `\` key held down, shows it as it was.

Every tool fits the picture to all the room it has: a small one is made larger, up to four times its size, and from twice its size up its pixels stay square and sharp (pixel art is not smoothed). A chip at the corner of the canvas says the picture's own size and the scale it is shown at.

| Tool | What it does |
|---|---|
| **Anatomy** | The editor of [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix): you mark the spot and pick the tool (mask, bones, a fan of five, split, donor, eye, teeth, a posed 3D hand or foot), it draws a draft, and the model blends it in as several variants. |
| **Text** | The editor of [sd-text-fix](https://github.com/KazeKaze93/sd-text-fix): it finds the text on clothes, signs, equipment or lettering, you click a line and type what it should say, and the model blends the new letters in. |
| **Repaint** | NyxDiffusion's own: paint over any spot with the brush, write what should be there, and the model repaints only that spot as several variants. Nothing outside the spot changes. |
| **Extend** | NyxDiffusion's own: grow the picture on any side, and the model draws the new margins to fit what is there. |
| **Redraw** | NyxDiffusion's own: the whole picture gone over again with new words, as several variants. |
| **Change** | The picture changed as the words say (`make it night`, `a denim jacket instead of the sweater`) by an edit model that reads it: FLUX.2 klein, Qwen-Image 2.1, Qwen-Image-Edit or FLUX.1 Kontext, as several variants. On a 16 GB card one variant takes 7–9 s with klein 4B, 11–13 s with klein 9B, about 35 s with Kontext (fp8) and 60–85 s with Qwen-Image-Edit 2511 (int8), which keeps the rest of the picture best. `Other pictures` adds up to two pictures of the tray that the model reads beside it, picture 2 and 3 of the words (`put her in the room of picture 2`): klein and Kontext read them as more references, Qwen-Image-Edit as its second and third picture. Each other picture adds time: with two, klein 4B took 11 s, Kontext 65 s, Qwen-Image-Edit 128 s. `Character sheet` draws the character from the front, at three-quarters, from the side and from behind, then `Lay the views out as one sheet` puts the four side by side as a new picture: about 35 s with klein 9B, about 190 s with Qwen-Image-Edit. |
| **Relight** | NyxDiffusion's own: a light set on a dial (side, height, colour, strength, light around) shown at once on the picture, with no model, and kept as a version. `Finish` then makes that light believable as several variants: by an edit model, which keeps the picture and lays the light on it, or by IC-Light, which draws the picture anew in that light (its own shadows and sunlit patches, an SD 1.5 look). On a 16 GB card one IC-Light variant takes about 7 s. `Add a light` adds up to two more lights, each from its own side with its own colour and strength (a warm key light and a cool rim light): an edit model is told all of them, and klein 9B lit a figure orange from the left and blue from the right in 9–21 s; IC-Light follows the first light and hardly shows the others. `Paint light` paints light on the picture by hand, in the colour of the light being set: the preview glows there, an edit model is told of the painted glow (klein 9B, 15 s), IC-Light starts from it (it may draw the scene anew around the light). With IC-Light's `fbc` file a `Background` is picked from the tray instead: the person is cut out and put on that picture, lit as it lights them (6–9 s). |
| **Adjust** | NyxDiffusion's own: colour and tone with no model. See [Adjust](#adjust). |
| **Frame** | Crop, straighten, turn and flip, with no model; `Fit the subject` puts a crop of the shape a site wants on the figure or face. |
| **Motion** | A looping film from the still, with no model: the camera moves over it by its depth (`Push in`, `Orbit`, `Sway`), the whole picture zooms or pans with no depth, or, with `Painted`, only the parts painted with strokes move, flowing on (water, clouds, smoke) or swaying (leaves, hair, cloth). On any move: `A part that moves` (cut out, then it sways, pulses, shakes or spins), `Particles` (snow, rain, petals, embers or dust, in front of the figure or behind it), `Light and water` (ripples, caustics, rays, a shine, glitter) and `Eyes`: painted over, they are repainted once by the model closed and looking aside, a variant is picked for each, and the film blinks and looks aside now and then. 2 to 12 seconds at 24 or 30 frames a second; `Keep` puts it in the Video station as an MP4, and the picture stays as it is. The depth is worked out once by the depth reader of the guides and kept. |
| **Warp** | Pins on a part cut out of the picture: drag them to change a pose by hand, or make a looping film from poses. No model. |
| **Pixel art** | Large pixels and few colours, as old games drew them, with no model: the size of a pixel (1 to 32), the picture's own colours (2 to 64), PICO-8's sixteen, the Game Boy's four greens or greys, and dithering for smooth gradients. Kept as large as the picture, or one pixel each for a game or a sprite editor. |
| **Colour** | A black and white photo coloured by DDColor (Apache-2.0): the model guesses skin, sky, leaves and the rest at 512 × 512, the photo keeps its own light and shade at its own size. `Strength` from 0 (the photo as it was) to 150% (brighter than the model made them); the model is run once, the strength only mixes. Put `ddcolor_modelscope.pth` (the general one, 0.9 GB) or `ddcolor_artistic.pth` / `ddcolor_paper_tiny.pth` from piddnad/DDColor-models on Hugging Face in the models' `colorization` folder (Stability Matrix: `Colorization`). On a 16 GB card a photo takes 0.06 s on the card, about 0.5 s with the preview. |
| **Face** | A film of the picture whose face moves as the face in another film moves: expressions, eyes, mouth and the turns of the head (LivePortrait, MIT). The film that leads is one of the Video station's or one of your own (`A film of your own…`: its first minute is taken); one face looking at the camera works best. `Expressions` from 25% to 200%; the film's sound comes along when it has one. The face is found by the face detector of the detail chain (`face_yolov8m.pt` in the ultralytics bbox folder), which knows drawn faces too. Put the six files of Kijai/LivePortrait_safetensors on Hugging Face (`appearance_feature_extractor`, `motion_extractor`, `warping_module`, `spade_generator`, `stitching_retargeting_module` as `.safetensors`, and `landmark.onnx`; 0.7 GB) in the models' `liveportrait` folder (Stability Matrix: `LivePortrait`). The film made goes to the Video station on a sheet of its own. On a 16 GB card a frame of a 1344 × 1728 picture takes about 0.3 s and some 7 GB. |

A tool whose model is not on disk says so in its own panel and installs it with one button: `Download and install` shows the size and the licence, fetches the files from Hugging Face, checks them and opens the tool without a restart. `Install by hand`, below it, lists the files and the folders they go to. `Settings › Optional models` has every such set in one place.

![Repaint: a painted spot, what should be there, and four variants to choose from](docs/images/fix-repaint.jpg)

For Repaint, describe the spot, not the whole picture: `red balloon`, not `a girl in a park with a red balloon`. The strip of variants stands under the picture from the moment `Repaint` is pressed. Pick a variant and `Keep` it; `Ctrl+Z` takes back a stroke, `Ctrl+Enter` runs.

`Take it away`, at the top of Repaint, removes what is painted over instead: paint over the thing and its shadow, a little beyond the edge. The spot is first filled from what is around it, with LaMa when `big-lama.pt` is in an `inpaint` folder beside the models (as comfyui-inpaint-nodes keeps it), else with OpenCV, and then the model goes over it lightly (strength 0.3) to take the seams away. Words are optional: what is behind the thing, such as `wooden floor`. At strength 0 the fill alone is kept, with no model. Tried on SDXL: an apple and its shadow taken off a table with the wood grain kept; on a v-pred checkpoint a strength over 0.2 drew a new round thing back into the spot.

`Click a thing`, in the same tools, makes the spot without a brush: click on the thing and Segment Anything outlines it; click again to add a part, Alt+click or right-click marks what is not the thing. It needs a SAM or SAM 2 folder in transformers' layout (such as `facebook/sam2.1-hiera-small`, 176 MB) in a `sams` folder beside the models; nothing is downloaded. `Find: Faces / Hands / Bodies` makes the spot of everything the detectors find, the same ones detailing uses. Both work for repainting and for taking a thing away, and the brush can add to the spot they make.

`Another face`, the third way of Repaint (SD 1.5 and SDXL checkpoints), puts on the face of another picture: choose a reference card (`Use as a reference` in the viewer, or `Add…` for a file), mark the face to change (`Find › Faces`) and press `Put the face on`. The face on the card is found by the face detector and followed by the model inside the marked spot, in this picture's style and light; the words are optional (an expression), by default `1girl` and the like from the picture's own words. It carries the eyes and the look of the face more than its exact shape, so make a few variants: one of four may come with patches where a hand touches the face; a mask on the face alone does better.

`Save without background`, among the viewer's actions, saves a picked picture as a PNG with a transparent background. `Find: Figure / Background` in Repaint makes the spot of the figure or of everything else, and Adjust gets `Figure` and `Background` parts. All three need a BiRefNet file (such as `birefnet.safetensors` from Comfy-Org/BiRefNet, 424 MB) in the `background_removal` folder of the models, run by the core's own loader. To put a new background behind a figure, write a scene with `no humans, scenery` first: tried on an anime checkpoint, `a sunny beach` alone drew new people beside her.

`Put on a mock-up…`, beside it, shows the picture on a poster on a wall, in a frame, on a phone's screen, on a book's cover or round a mug, with their perspective and light, and saves it as a PNG. The middle of the picture is cut to the shape of the place; on the mug it bends round the body, narrowing at the sides. The five templates are drawn by the app; more come in add-ons (see Add-ons).

`Transparent background`, in the sheet's form, makes the pictures with no background from the start: LayerDiffuse, with SDXL checkpoints only. It needs `layer_xl_transparent_attn.safetensors` and `vae_transparent_decoder.safetensors` from LayerDiffusion/layerdiffusion-v1 (900 MB together) in a `layer_model` folder of the models; nothing is downloaded. The pictures are PNGs with alpha, and finishing keeps it; a fix gives an opaque version. Leave the background out of the words: with `simple background` one of two pictures came with a pink haze around the figure.

`Seamless tile`, in the same form, makes pictures that tile with no seam, for textures and patterns: the left edge meets the right and the top the bottom. While the picture is drawn, the model and the VAE see its edges as each other's neighbours (their convolutions wrap round); finishing keeps it so. SD 1.5 and SDXL checkpoints only, not with Turbo; nothing is downloaded. Ask for a texture or a pattern in the words: a scene comes out as a scene, cut to tile. `360° panorama`, its other choice, joins only the left and right edges: a picture to look round in, made twice as wide as high (1024 × 512 on SD 1.5, 2048 × 1024 on SDXL). `Look round in 360°`, in the large view of such a picture, puts you in its middle: drag to look round, the wheel to come closer, Esc to come back.

- `Colour`, the second brush, lays a colour on the picture before the pass: a red stroke with `a bush of red roses` turns into roses at a high strength and stays a flat blob at a low one. Six recent colours are kept, and an eyedropper takes one from the picture.
- `Fit what is around` follows an inpainting ControlNet, where one is on disk, so the spot matches its surroundings. `Soft edges` fades the repainted spot into the picture. Both are kept across reloads.

For Extend, drag the edges of the frame or set each side in steps of 8, or pick a shape (1:1 to 9:16) that puts the picture in the middle. The words are for the whole larger frame; left empty, the picture's own are used. Each side grows by up to 1024 pixels and half the picture's shorter side, and the result by 4096 at most; a shape those limits do not allow is greyed with the reason. The variants are larger than the picture; after `Keep` the sides go back to 0. `Fit what is around` is the same switch as Repaint's.

For Redraw, `What the picture should show` starts as the picture's own words: change the light, the colours or the scene. `Strength`: about 0.4 keeps the picture with new light and colours, about 0.75 draws the scene anew by the words. `Variants` says how many to choose from. Redraw does not draw cards: a `{sg:…}` token in the words is refused. The picture's regions, references and guides are left out; its sampling options and checkpoint mix go on.

![The anatomy tool](docs/images/fix-anatomy.jpg)

![The text tool: a line of a caption picked and typed anew](docs/images/fix-text.jpg)

The repositories of the first two explain them in full.

`Keep` puts the result into the tray in place of the picture it was made from; the picture on the sheet stays as it was. Each kept version records the version it was made from, which is what the large view shows as before. `Esc` goes back to Pick, except in Adjust, where it only puts a picker away.

NyxDiffusion carries its own copies of the tools under its own address. The installed originals are not needed and are not disturbed: each keeps its own settings. The text tool's detector models are kept in `Engine/textfix`: the first start can copy them from a ComfyUI that has sd-text-fix, or the tool's own button downloads them.

## Adjust

![Adjust: the Warm dusk look on a picture, before and after under one line, and the settings at the right](docs/images/adjust.jpg)

Adjust grades a picture with no model: the preview is worked out on a smaller copy while you work, and `Keep` makes the new version at full size. On a lettered picture it works under the lettering: after `Keep`, open Letter, where the text is still there and one `Keep` puts it back.

| Section | What is in it |
|---|---|
| **Tone** | Levels for all channels or for red, green and blue, with `Auto`; a curve per channel (click to add a point, drag it, double-click to remove); `Haze`, below 0 taking mist away and above 0 adding it |
| **Colour** | White balance (`Temperature`, `Tint`, and `Pick something grey` to set them from the picture), `Saturation`, `Vibrance`; colour ranges with hue, saturation and lightness for each of eight colours, and `Pick a colour in the picture`; split toning of shadows and highlights; a LUT, taken in as a `.cube` file, with its strength; `Colours like a picture`, the colours of another picture in work or a file carried over (their mean and spread in Lab), with `Its colour` and `Its light`; the numbers are kept in the step, so a look made with it goes on any picture; `Gradient map`, the picture's tones made into two to five colours from dark to light, with ready gradients (`Sepia`, `Cyanotype`, `Teal and orange` and others) and `Reverse` |
| **Detail** | Sharpening (`Edges only` keeps skin and sky from getting grainy), `Fine detail` (more texture, or smoother skin with the lines kept), clarity, noise reduction, JPEG clean-up |
| **Light** | Vignette, bloom, a glow from a point dragged on the picture, and `Depth of field`: what lies behind the focus blurred as a lens does, with a `Sharp zone`, `Set the focus` by a click, and `Blur in front of the focus too`; near and far are told by the depth reader of the guides (worked out once for a picture and kept), or `By a gradient` drawn on the picture where there is none |
| **Texture** | `Line art`, the picture as black lines on white (detail, line width 1 to 5 px, clean-up of specks, and up to three screentone tones), for a page to colour in or a manga page; `Halftone`, dots or lines of black ink as a screentone or of the four print colours, with a cell size and an angle; grain, which follows the picture's own seed; chromatic aberration |

Every section can be hidden for a moment with its eye, and reset. Every `Keep` is dithered to 8 bits, so smooth skies do not band.

- **Parts.** `Add a part` keeps a change to a part of the picture: `Brush` (paint it, `B` brush, `E` erase, `[` `]` size, `M` shows the mask), `Gradient` (drag on the picture: the full change where the drag starts, none where it ends), `By brightness` or `By depth`.
- **Looks.** `Save as a look…` keeps the settings under a name; `Look` at the top of the panel puts one on. The menu of a look renames or deletes it (with Undo), and puts it `on every picture in work…` (each gets a new version, with Undo) or `on a folder…`: every picture of a folder on the machine the engine runs on is taken in as one new sheet on Pick and gets a new version with the look. Brush parts are never in a look: their mask is of one picture.
- **Before and after.** `Whole` or `Split` under the picture (`S`): split shows the picture as it was on the left and your changes on the right, under one line, and the pickers and parts work on both sides of it. Hold `Hold to see the picture` or `\` to see it without the changes.

## Letter

![Letter: a caption and a sound effect placed on a finished picture](docs/images/letter.jpg)

A picked picture is sent to Letter from the tray (`Letter` in the panel above a picture there, or `Letter` in the rail). The station is the editor of [sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering): speech bubbles, a caption, sound effects, marks, and areas drawn by hand, all drawn onto the picture with no model. Its repository explains it in full.

- Text is lettered when you leave the field or press `Ctrl+Enter`.
- `Keep`, in the station's bar, puts the lettered picture into the tray in place of the one it was made from. It is active once something is lettered.
- Lettering always starts from the newest version of the picture that has no lettering on it, so keeping again replaces the letters instead of writing over them. A picture adjusted after it was lettered gets its text back the same way.
- What was written and placed is kept for each picture, in the browser, for the last 40 pictures: it is there again when you come back to the picture, also after the page is loaded anew. A picture that has changed its size since (finished after it was lettered) gets the texts back, not the places.
- `Esc` goes back to Pick; the other keys are the editor's own (`V` `B` `P` `E` for the tools, `F` frames, hold `C` to compare).

### Comic pages

`Comic page`, at the left of Letter's own row, makes one page of several pictures; `Picture` goes back to the picture from the tray. `Make a comic page…` in the tray's menu `With these` opens it too. The page is the editor's Comic page mode: a size, margins and gutters, layouts of one to four panels cut by hand, each picture moved and zoomed in its panel, then bubbles, captions, a voice from outside the panel, a narrator's box and a form card, with auto-place around what must stay clear (`G` panels, `O` voice, `K` card).

- `In work` under Images lists the pictures in the tray, each in its newest version with no lettering: click one to put it into a panel, or drag it onto one. `Add files…` takes pictures from the disk for this page only.
- `Keep` puts the page into the tray as a new picture of its own, and writes it into `letter/comic-pages/<project>/page_NN.png` of the data folder, with what is needed to open it again; the pictures it was made of stay as they were. Project and number are under Page.
- `Pages saved with Keep` lists those pages. A kept page in the tray has `Open the page` in its panel, which opens it on Letter again.
- `Import spec` builds a page from a text spec in a folder, as sd-comic-lettering describes; only on the machine the engine runs on.
- The page is kept in the browser while you work and is there again after the page is loaded anew.

Not taken from sd-comic-lettering: the automatic lettering of every new image, its saving to a web UI's output folders, and its ComfyUI node.

Fonts for the text tool and the Letter station: the ones in `fonts/bundled/` come with NyxDiffusion; put your own `.ttf`, `.otf` or `.ttc` files into `fonts/`, or fetch Google's fonts in Settings › `Fonts`.

## Video

The Video station makes short films from words, or from a picture to start on, with a video model of ComfyUI's core, the same way ComfyUI's own template for that model makes them. It is always in the rail: the films Motion and Warp make with no model come there too; without a video model on disk it makes none itself.

| Family | The model | Beside it | Made |
|---|---|---|---|
| MiniMax H3 | `minimax_h3_...` in `diffusion_models` | text encoder `qwen3vl_32b_minimax...`; VAEs `minimax_h3_video_vae...` and `minimax_h3_audio_vae...` | with its sound; a first and a last picture; 20 steps, 8 with the turbo LoRA (a file with `minimax_h3` and `turbo` in its name, in `loras` or `diffusion_models`) |
| Wan 2.1, text to video (1.3B, 14B) | `wan2.1_t2v_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae` | from words alone; 16 frames a second; 30 steps, CFG 6 |
| Wan 2.1, image to video (14B, 480p or 720p) | `wan2.1_i2v_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `clip_vision_h` in `clip_vision` | from a first picture; 16 frames a second; 20 steps, CFG 5, 6 at CFG 1 with lightx2v's i2v LoRA (a file with `lightx2v` and `i2v` in its name); with a `Voice`, see below |
| Wan 2.1 FLF2V (14B, 720p) | `wan2.1_flf2v_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `clip_vision_h` in `clip_vision` | from a first to a last picture, and through keyframes; 16 frames a second; 20 steps, CFG 3 |
| Wan Animate 2 (14B, distilled) | a Wan 2.1 image to video file whose metadata says `animate2`, in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `clip_vision_h` in `clip_vision` | the picture's character moved as the people of a film of the Video station move (`Motion from`), face and hands too; at that film's rate, no longer than it, its sound kept; 10 steps, CFG 1 |
| Wan 2.2 5B | `wan2.2_ti2v_5B...` in `diffusion_models` | `umt5_xxl...`; `wan2.2_vae` | from words or a first picture; 24 frames a second; 20 steps, CFG 5 |
| Wan 2.2 S2V (14B) | `wan2.2_s2v_14B_...` in `diffusion_models` | `umt5_xxl...`; `wan_2.1_vae`; `wav2vec2_large_english` in `audio_encoders` | a picture moved by a voice (a `Voice` is needed); 16 frames a second, the film as long as the voice, in pieces of 77 frames; 20 steps, CFG 6, 4 at CFG 1 with lightx2v's Wan 2.2 t2v LoRA (a file with `lightx2v`, `t2v` and `high_noise` in its name) |
| LTX-Video 0.9.x | `ltx-video-2b-...` in `checkpoints`, its VAE inside | `t5xxl...` | from words or a first picture; 24 frames a second; 30 steps, CFG 3 |

- A family is told by the header of the file, not by its name; the files beside it are found by parts of their names. Nothing is downloaded.
- The form: what happens (the scene, what moves, the camera, and for H3 the sound), the picture to start on and, for H3 and FLF2V, to end on (from the pictures in work), for Animate 2 the film it takes its motion from (`Motion from`), the size, a length of 1 to 15 seconds (rounded up to a frame count the model takes), how many films, the seed, and `Fast drafts` where a fast LoRA is on disk. With MiniMax H3 and FLF2V, a film that starts and ends on a picture can also pass through up to four more (`Add a picture to pass through`): it is made as one stretch from each to the next with the same seed, and the stretches are joined in the film editor.
- Films come on sheets of their own, newest first; a film plays without sound while the pointer is on it. Pick, the tray and the Library have no films. The newest 12 sheets of films are kept, apart from the sheets of pictures.
- The player plays a film with its sound and steps it frame by frame. `Finish` makes the film again with the same seed and all the steps, without the fast LoRA, and keeps it beside the draft (`Draft` and `Finished` switch between them). `Take this frame to Fix` makes the frame shown a picture of its own, picked and opened in Fix. `Save the file` saves the `.mp4`, `Save as GIF` a looping GIF without sound, 480 pixels at most on its long side, and `Save as WebM` VP9 with Opus sound, smaller for the web.
- `Carry on from its end` starts a new film on the last frame, on any model that starts on a picture; `Join with the films it carries on` makes one film of the chain.
- `Make a loop` makes a film beside it that plays round without a seam: `Blend` blends its end into its start (0.2 to 2 s), and `Find the best end` first cuts it where its last frames look most like its first; `Back and forth` plays it forward, then backward.
- `Save as a wallpaper` saves a `.zip` for Wallpaper Engine: a folder with the film, its `project.json` and a looping preview. `Save as a scene wallpaper` cuts the film's first frame into layers by depth that move with the mouse. Unpacked into Wallpaper Engine's `projects\myprojects` folder, either shows among the wallpapers.
- `Enlarge the film` (×1.5 to ×4, the longest side at most 3840) runs SeedVR2 3B or 7B as ComfyUI's own blueprint does, the sound kept: a new film beside it. The SeedVR2 file goes in `diffusion_models`, told by its header, and its VAE, with `seedvr2` in its name, in `vae`.
- `Edit films` opens the film editor, with no model: films of the station on a line (50 at most), each trimmed (`From`, `Until`), sped up or slowed, moved, with a cut or a crossfade of up to 2 s into the next; music from the sounds of the Audio station, with its volume and a fade at the end, the films' own sound kept or not; up to 10 titles of up to 3 lines each, at the top, middle or bottom for a stretch of time; a shape (`16:9 wide`, `1:1 square`, `9:16 Shorts, Reels`), cropped to fill or fitted with bars. `Make the film` keeps it as a new film of the station; it saves as MP4 (H.264 with AAC sound), WebM or GIF.
- `Voice`, with Wan 2.1 image to video (14B), makes the picture speak or sing a sound of the Audio station or a film's sound: InfiniteTalk (`wan2.1_infiniteTalk_single` in `model_patches`, the base Chinese `wav2vec2` encoder in `audio_encoders`) moves the lips, the face and the body, 25 frames a second, the film as long as the voice. `Second voice` makes two people of the picture speak one after the other, the first on the half chosen in `Who speaks first`, the second on the other; it needs `wan2.1_infiniteTalk_multi` beside it, and the film is as long as both voices. A voice at a rate a film's sound is not written at is brought to 48 kHz. `A voice from a file…` takes in a sound of your own as the voice. On a 16 GB card eight seconds of two people took 8 minutes. With Wan 2.2 S2V and its fast LoRA, 3 seconds took 83 s and 7.5 seconds 135 s at 640×640.
- `Make it smoother` in the player puts frames between the film's frames (×2, ×3 or ×4) with RIFE or FILM, as ComfyUI's own blueprint does: a new film beside it, as long, at a rate as many times higher, with its sound. `Slow motion` keeps the rate and makes the film as many times longer, without its sound. The models go in `frame_interpolation` (Stability Matrix: `FrameInterpolation`), for example `rife_v4.26` and `film_net_fp16` from Comfy-Org on Hugging Face; at most 1500 frames come out. On a 16 GB card two seconds take about 3 s with RIFE and 6 s with FILM; six seconds made four times as smooth, 19 s with FILM.
- `Animate` on a picture in work opens Video with that picture to start on.
- Tried live on a 16 GB card at 864×480: MiniMax H3 with its sound (two 3-second drafts in about 70 s, then one finished); Wan 2.1 1.3B, 2 s in 67 s; Wan 2.2 5B, 2 s in 37 s; LTX-Video 2B, 3 s in 21 s; Wan 2.2 and LTX-Video from a frame of another film.

## Audio

The Audio station makes sounds and songs from words with an audio model of ComfyUI's core, the way ComfyUI's own template for that model makes them. It is in the rail when an audio model is on disk.

| Family | The model | Beside it | Made |
|---|---|---|---|
| Stable Audio Open 1.0 | `stable-audio-open-1.0` in `checkpoints`, its VAE inside | `t5-base` in `text_encoders` | sounds and music from words, 1 to 47 seconds; 50 steps, CFG 5 |
| ACE-Step 1.5 | `acestep_v1.5_...` in `diffusion_models` | `qwen_0.6b_ace15` and `qwen_1.7b_ace15` (or `_4b_`) in `text_encoders`; `ace_1.5_vae` in `vae` | songs with words, or instrumentals, 10 to 240 seconds; tempo, key, metre and language; 8 steps |
| ACE Music V1 Flash | `ace_music_v1_flash_...` in `checkpoints`, its text encoders and VAE inside | nothing | songs with words, or instrumentals, up to 10 minutes, 48 kHz stereo; it plans tempo, key and language itself from the style (name them there), writes a score, then the music; the length is a ceiling, the song may end sooner; 15 steps |

- The form: what it should sound like, the words of the song (empty: an instrumental), the length, how many, the seed; for ACE-Step also tempo, key, metre and language.
- Sounds come as rows with a player and a picture of their wave, newest first; `Save the file` saves the `.flac`. The newest 12 sheets of sounds are kept, apart from pictures and films.
- `Add a sound file` takes in a sound of your own: any file the app's ffmpeg reads (a song, a voice recorded on a phone, the sound of a film), 256 MB at most, kept as a `.flac` with a picture of its wave on a sheet of its own.
- In the Video station's player, `Use this sound` puts a sound under a film: a new film beside it, with the sound cut where the film ends.
- Tried live on a 16 GB card: Stable Audio, 10 s of rain in 10 s; ACE-Step 1.5, a song of 40 s in 13 s; ACE Music V1 Flash, a song of 40 s in 34 s and an instrumental of 30 s in 14 s.

## 3D

The 3D station makes a model of an object from one picture in work, the way ComfyUI's own template for the model makes it, and shows it in a viewer that turns. It is in the rail when a 3D model is on disk.

| Family | The model | Beside it | Made |
|---|---|---|---|
| Hunyuan 3D 2.1 | `hunyuan_3d_v2.1` in `checkpoints`, its image encoder and VAE inside | | the shape alone; 30 steps; detail 192 to 512 |
| TRELLIS.2 | `trellis_2_...` in `diffusion_models` | `dino_v3_vit_l` in `clip_vision`; `trellis_2_shape_vae...` and `trellis_2_texture_vae...` in `vae` | the shape with textures (colour, metal and roughness, normals, shading); detail 1024 to 2048 |
| Direct3D-V3 (1.1 or the first) | `direct3d_v3_..._512_...`, `..._1024_...` and `..._1536_...` in `diffusion_models`, a stage in each | `dino_v3_vit_h` in `clip_vision` | no model of its own: makes the shape of either one finer, looking at the picture again; `Finer shape` `A little` (512), `More` (1024), `The most` (1536) |

- `Make 3D` on a picture in work opens 3D with that picture. The background is cut off first (BiRefNet, when it is on disk), and the object is put in the middle as the model wants it.
- The form: the model, the cut, `Colours from the picture` (TRELLIS.2; off, the shape alone, sooner), the detail, `Finer shape` (when Direct3D-V3 is on disk; off at first), the most faces (the model is brought down to them), how many, the seed.
- Models come as tiles with a picture of each; the viewer turns the model with the pointer, zooms with the wheel, shows its wires, and `Save the file` saves the `.glb`, which Blender and most 3D programs open.
- `Light` in the viewer is the studio's lamps or an HDRI around the model. `More light…` lists Poly Haven's free (CC0) HDRIs, searched by name and kind of place (outdoor, indoor, studio, skies, night); `Fetch it` at 1k (enough for light) or 2k (the place sharper behind the model) puts one into `hdri/` of the data folder, and the viewer says `Powered by Poly Haven` while one is used. Poly Haven is asked only when the list is opened.
- Tried live on a 16 GB card: Hunyuan 3D 2.1, about 200 000 faces in 40 to 50 s; TRELLIS.2 with textures in 120 s at detail 1024 (510 s at 1536, hardly a difference to see). Made finer by Direct3D-V3 1.1 (int8): Hunyuan 49 s to `A little`, 234 s to `The most`; TRELLIS.2 179 s to `More`. Detail painted on the picture (a pattern) does not become relief; a clay or normal-map picture gives it most.

Each model has a licence of its own, and NyxDiffusion downloads none of them: Hunyuan 3D's, for one, does not cover the EU, the UK and South Korea, and Stable Audio's is Stability AI's community licence.

## Compare: sheets with axes

![A sheet with axes: three hats and nothing added across, three emotions down, one seed](docs/images/compare.jpg)

Every picture of such a sheet has the same seed and the same settings, and differs from the others only by its place on one or two named axes.

| Axis | Its values |
|---|---|
| Text added to the prompt | One piece on each line. A line with only `-` adds nothing: the picture to compare the others with |
| Chosen cards of a category | The cards of that category chosen on Compose, one at a time instead of all together. The cards of other categories are in every picture |
| Each card left out in turn | The request with all its cards, then without each of them: what each card brings, and which does nothing |
| Emotions of one character | One emotion on each line, a list of twelve to start with: each is put into the words with what draws it (`happy` brings `happy, smiling`), any other line goes in as written. On one seed, a sheet for a visual novel or stickers |
| CFG, Steps, Sampler | One value on each line |
| LoRA weight | A LoRA of the request at several weights, from −2 to 3 |
| LoRA blocks | A LoRA on all of the model, without its style and with its style only, or other block weights |
| Sampling option | One option at several values of a setting, or several options side by side |

The request is the one of Compose and Pick. An axis has 12 values at most, a sheet 36 pictures. The sheet is shown as a table with the first axis across and the second down; pictures are picked, rejected and opened large from it as on Pick, and `C` in the large view keeps one beside the next, zoomed together. The same sheet is also on Pick, as a plain one.

`Tiles` at the right of a sheet's heading has two sizes. `Whole sheet` makes the tiles as small as it takes to see every row and column at once; `Large` makes them as wide as the columns allow, and the headings of columns and rows stay in view while the sheet is scrolled.

## Recipes

![Recipes: the request the forms hold now on the left, the kept recipes on the right](docs/images/recipes.jpg)

A recipe is a way of working kept as one file: your own words, the cards, the model and the settings, the LoRAs, the sampling options, a second model, the regions, the guides and reference cards it follows (by name, without the pictures), how the picked pictures are finished, and, if you want, the axes of Compare.

- **Save** the request the forms hold now, with a name and a note. Or open a picture of a sheet large and press `Save as a recipe`: that keeps how that picture was made, its seed included.
- **Use** fills the forms and goes to Pick. It makes nothing by itself. The sheets made after it remember the recipe, and its card shows the newest four pictures made from it, picked first (rejected ones never); a click opens them large. A recipe used before this has no pictures until it is used again.
- **Download** gives the recipe as a `.nyxd.json` file to hand to someone else. **Open a recipe file**, or drop one on the page, takes one in.
- The cards are written into the file whole, so a recipe works for someone who does not have your packs: a card they do not have, or have with other words, is written into the prompt instead. A model, a sampler or an upscaler they do not have is replaced by theirs. Guides and reference cards they do not have are left out, and the page names them. A sampler or a schedule named the A1111 family's way is taken under the engine's name (`Euler a` as `euler_ancestral`), for the pairs the table of names knows; see Statistics. The page says each time what was replaced or renamed.
- A recipe file is plain JSON and is read as a description only: anything in it that a recipe does not have is dropped when it is taken in.

On the same machine a recipe with a seed gives the same picture again. (The very first picture after the engine starts can differ by a hair from all later ones of the same request; that is the engine warming up, with or without a recipe.)

## Statistics

![Statistics: how often each card and each value of a setting was used and picked](docs/images/statistics.jpg)

`Statistics` counts, over every picture on the sheets, how often each card and each value of a setting was used and how often the picture was then picked or rejected. Cards used four times or more and never picked are named at the top. Pictures taken in from outside are not counted, and finishing or fixing a picture is not a second choice. How often each model was used and picked is on its tile on the [Models](#models) shelf.

The settings are the checkpoint, the sampler, the schedule, the steps, CFG and the size. A setting gets a table of its own, like Cards, when the sheets have more than one value of it; the ones with a single value are listed in a box. A checkpoint is counted by its file. A sampler or a schedule that ComfyUI and the A1111 family call by two names is counted under the A1111 family's name (`euler_ancestral` with `Euler a`) when the data folder has the table of names (`names.json`) that the earlier A1111-family extension wrote from its own lists; a name the table does not know is counted as it is.

`On disk`, at the end, is described under [Where things are kept](#where-things-are-kept).

## Civitai

`Civitai`, in the rail, is a station for finding models and for posting.

- **Search**: words, or a pasted Civitai link; `Kind` (checkpoint, LoRA, embedding and the rest), `Made for` (the base), `Sort` and `Period`. Adult models, and example pictures Civitai marks as adult, are hidden unless `Adult models` is turned on.
- **A model's page**: its versions, files, trigger words and example pictures. An example that says how it was made has `Use these settings`, which opens Compose with the request filled.
- **Downloads** go into the folders of the models for checkpoints, LoRAs and embeddings, with a `Subfolder` if you want one: one at a time, in order, with their progress. A file Civitai's scan did not pass is marked.
- **Your models on Civitai**: `Look for newer versions…` sends the hashes of your model files to Civitai, only when you press it, and lists the models that have a newer version.
- **Posting**: `Post a draft to Civitai…` in the tray's menu `With these` sends pictures of the tray to Civitai as a draft post. Publishing stays on Civitai's own site.
- **The key**: search works without one; some downloads and every draft post need it. Paste it once on the page, or set `CIVITAI_API_KEY` in the environment the app starts in, which wins over a kept key.
- **Hugging Face**: `Source` at the top turns the station to Hugging Face. Search by words or `owner/name`, with a filter (`Text to image` and others) and a sort (`Trending`, `Most downloaded`, `Most liked`, `Newest`); a model's files are listed, and each goes through the same downloads into the folder chosen under `Where it goes` (checkpoints, LoRAs, embeddings, diffusion models, text encoders, VAEs), checked by its sha256, a small file by its size. A model split into several files is not taken. Search and most downloads need no token; a gated model needs a read token of an account let in on its page, pasted once or set as `HF_TOKEN`, which wins. Check the licence on a model's page before you use it.

## Merge

`Merge`, in the rail, makes checkpoints into one.

- **Mix checkpoints**: `Weighted sum` (some of the first, some of the second) or `Add difference` (what the second learned beyond the third, added to the first), with a share. `By blocks` gives each part of the model a share of its own: `Base`, `In`, `Middle`, `Out`, or `Each block…` (IN00 to OUT11 on SD 1.5, IN00 to OUT08 on SDXL), with presets such as `The second's look, the first's composition`. `Share of the second's text encoder` mixes how the words are read; 0 keeps the first one's. `LoRAs baked in` puts LoRAs into the result for good; with no second checkpoint, only the LoRAs are baked into the first.
- **Try on a sheet** makes a sheet of the request on Compose on the merge, nothing written; its pictures remember the merge, so finishing them uses it too.
- **Save** writes the checkpoint to a `NyxDiffusion` folder in the checkpoints folder the first checkpoint is in, with a `.json` note beside it saying how it was made (also in the file's header as `sd_merge_recipe`). A file of that name is never written over.
- **Take a LoRA out**: the difference of a trained checkpoint from the one it was trained from, as a LoRA of the rank you choose (4 to 256), written to a `NyxDiffusion` folder among the LoRAs beside it. Its names are the A1111 family's, so it works there and in ComfyUI.

Checkpoints of two kinds (SD 1.5 and SDXL) are not merged: it says so before anything is loaded. Models loaded in parts (Anima, FLUX.2 Klein, Z-Image) are not merged yet.

## Settings

`Settings`, at the foot of the rail, opens on `Look`: the language and the theme of the page ([Themes](#themes), [Languages](#languages)). `Stations` chooses which stations the rail shows and in what order: Compose can be hidden, Pick and Fix always stay, and the path Compose › Pick › Fix keeps its order; the stations beside it and the places of what is kept move each inside their own group. `Open on` chooses the station the page opens with, or the one it was left on. `Fix tools` does the same for the tools of Fix: a tool moves only inside its group, a hidden tool is not offered, and Fix opens on the first one shown. A setup made before keeps each tool in its group. `Request form` does it for the fields of the request form on Pick and Compose (the words always come first, the checkpoint always stays), and puts the numbers and lists in two columns or one. A hidden field keeps its value and the sheet is made with it: when one changes the pictures and Pick says it nowhere else (a negative, several pictures at once, the sheet half-way, Turbo, how different More like this is), the line of settings says `1 hidden setting in use`, which opens the form with them, and the form itself can show them again. `Compose panel` and `Fix panel` do the same for the blocks of the column at the right of Compose (the chosen cards always first) and the sections of the panel of Anatomy in Fix: a hidden one keeps what it holds, Compose says when a hidden block is in use, and each can show its hidden ones again. Every change is used at once.

`Setups` keeps the layout under a name, to use again, and hands it out as a `.nyxd-setup.json` file; `Open a setup file`, or a setup file dropped anywhere on the page, takes one in, and an add-on can bring them in its `setups/` folder. `Back to the usual layout` puts everything where it always is. The layout in use is `setup.json` of the data folder; with no such file the page is as it always was. A setup made by an older NyxDiffusion still works: what came after it is shown in its usual place, and what has been taken away since is left out.

`Tag suggestions` says where the tags offered while typing come from: the tagger's own list and every tagcomplete `.csv` in the `tags` folder. `Fetch from Danbooru` writes Danbooru's most used tags with their aliases into `danbooru.csv` there: 100 000, 50 000 or 20 000 tags, about one page a second as Danbooru asks, so a few minutes; `Stop`, or a failure, leaves the old list as it was. `Fonts` lists Google's fonts, from Fontsource's list, by name, kind and script; `Fetch` puts a whole family, with its licence, into `fonts/` of the data folder, and Letter and the text tool draw with it. `Sounds` is under [Sounds](#sounds). `Updates`, in the desktop app only, is under [Install](#install).

## Themes

Every station has the same controls: one kind of list to choose from (never the browser's own), one slider, one look of a disabled button, which still says why when pointed at, and one empty state: a station with nothing to show yet says so in a heading and a sentence, with the way to go on (an empty Library leads to Pick). The Library's filters are one kind of button: a filter in use turns blue and gets an `×` to clear it, long lists can be searched, and the dates come from the app's own calendar (a first click the start, a second the end; `Today`, `This week`, `This month`, `All time` at its foot).

`Theme`, in Settings › `Look`, chooses the theme of the page: `Like the system` (dark or light as Windows, macOS or the browser says, followed while it changes), `Dark` (the one it opens with) or `Light`, and any theme made by others. The choice is kept in the browser, and the stations, Letter and Fix too, follow it.

`Motion`, in Settings › `Look`, says how much the page moves: `Like the system` (its setting to reduce motion), `Less` (short moves, nothing that runs on its own) or `None`. The choice is kept in the browser. The app's own page (setup, the engine starting, a failure) takes the theme and motion the page had last.

`The start`, in Settings › `Look`, chooses how the app shows the engine starting, from its next start: `Steps in a list` (the default: each step with a tick when done and the seconds it took, the one at work with its own line), `A ring round the sign` (the sign in a ring that fills, the step at work named under it) or `A path of parts` (a row of parts, one a step). The steps are the engine's own (waking the graphics card, finding your models, loading the tools, opening the page), with the install's first when there is one. `Along the line` puts a spark on it, with a soft trail (`A spark`, the default), or `Nothing`. While a step's share is not known the light runs to and fro; under `Less` motion it stands still.

A theme of your own is a `.json` file in `themes/` of the data folder (Settings › `Look` says where it is), or in the `themes/` folder of an add-on that is on: `{"name": "Forest", "base": "dark", "tokens": {"background": "#0f1a14", "card": "#15241b", "primary": "#4ade80", "primary-foreground": "#052e16"}}`. `base` is the built-in theme it starts from; `tokens` change some of the page's colours, each as a hex colour or as the page writes it (`142 69% 58%`, hue, saturation and lightness). The names are those of `ui/src/index.css` without their `--`: `background`, `foreground`, `card`, `popover`, `primary`, `primary-foreground`, `secondary`, `muted`, `muted-foreground`, `accent`, `border`, `input`, `ring`, `destructive`, `warning`, `chosen`, `found`, `mask`, `region-1` to `region-4`, `cat-0` to `cat-29`, the surfaces `rail`, `sunken`, `raised`, `selected`, the states `success`, `disabled`, `progress` and the rest. Anything else in the file is left out: a theme sets colours, and may bring sounds. A file changed on disk is taken as it is the next time the list opens.

A theme may bring its own sounds for the page's sounds: `"sounds": {"done": "chime.ogg", "failed": "low.wav", "pick": "tick.mp3", "keep": "pop.flac"}`, each a file beside the theme's file (`.wav`, `.ogg`, `.mp3` or `.flac`, at most 2 MB); a sound it does not bring is the app's own.

## Sounds

Settings, `Sounds`: short, quiet sounds when a job is done or fails, a picture is picked or something is kept. They are off until `Play sounds` is switched on; the volume and the switch are kept in the browser, and each sound can be tried there. The app's own sounds are made by `ui/scripts/sounds.py` from plain tones.

## Languages

`Language`, beside it in Settings › `Look`, chooses the language of the page: English, Русский, 简体中文, and any translation made by others. The page is drawn anew in it, and the choice is kept in the browser. What the server says (errors, the notes of a job or a tool, what a setting does) is in that language too, and so are the desktop app's tray menu, its quit question and its setup page. A text a translation does not have stays in English, and so does a sentence the server puts together from pieces.

A translation of your own is a `.json` file in `locales/` of the data folder (Settings › `Look` says where it is), or in the `locales/` folder of an add-on that is on: `{"code": "de", "name": "Deutsch", "strings": {"Save": "Speichern", "{0} {0|picture|pictures}": "{0} {0|Bild|Bilder}"}}`. Each key is a text exactly as the page writes it in English, each value the same text in that language; `{0}`, `{1}` are values put in later and may be moved, and `{0|one form|other forms}` is a word that goes by the number `{0}`, with as many forms as the language has, in the order one, few, many (Russian `{0|картинка|картинки|картинок}`). A file with the code of a built-in language changes or adds to its texts, so a translation can be put right on your own machine. The template with every text of the page is `nyxdiffusion/locales/template.json`.

## Add-ons

`Add-ons`, in the rail, lists what other people made for NyxDiffusion: packs of cards, LUTs, fonts, looks, recipes, sampling options, steps of Adjust, tools of Fix, mock-up templates, setups of the page ([Settings](#settings)), themes ([Themes](#themes)) and translations ([Languages](#languages)). `Open an add-on .zip` takes one: it is checked (data files only, no links, nothing outside its own folder) and shown before it goes in. Each add-on is switched off and on without a restart, or deleted for good. A sampling option written as code, and every step of Adjust an add-on brings, runs with NyxDiffusion's own rights, so it asks to be trusted first, and asks again when its code changes. A step of Adjust is a `.json` in the add-on's `adjust/` folder with a `.py` beside it, under `"permissions": ["code"]` in its manifest: `{"name": "posterise", "label": "Posterise", "code": "posterise.py", "description": "Fewer tones.", "settings": {"levels": {"default": 0, "min": 0, "max": 16}, "mono": {"default": false}, "mode": {"default": "even", "choices": ["even", "soft"]}}}`, and in the `.py` `def apply(image, settings, ctx)`, which takes and gives back float RGB from 0 to 1 of the same size (`ctx`: `seed`, `full`, the picture's full size, `scale`, of the copy worked on). At its defaults a step changes nothing. It shows in Fix › Adjust under From add-ons, goes on after every step of Adjust's own, in the preview, the Keep, a look and Put on every picture, and needs the engine running; a look whose add-on is off keeps the rest of its steps. A tool of Fix is a `.json` in `fix/` with its `.py`, under the same permission: `{"name": "ink-wash", "label": "Ink wash", "code": "ink.py", "description": "Greys a spot, then redraws it.", "icon": "brush", "mask": true, "words": true, "model": true, "settings": {"strength": {"default": 0.5, "min": 0.1, "max": 1}}}`; `mask` gives it a brush (the code gets the spot painted, or None), `words` a field of words, `model` a pass of the model, `icon` one of brush, wand, sparkles, palette, scissors, layers, sun, droplet, grid, shapes. In the `.py`, `def run(image, mask, settings, ctx)` takes and gives back float RGB from 0 to 1 of the same size; `ctx` has `seed`, `words`, `index`, `stopped()` and, with `model`, `repaint(image, mask, words, strength, seed=None)`, the host's pass over the spot with the picture's own settings. It stands in Fix under From add-ons, makes 1 to 4 variants as a job of the engine, and the one kept takes the picture's place as Repaint's does. A station is a `.json` in `stations/` and its page in the folder of the same name beside it (`.html`, `.js`, `.css`, pictures and fonts), under the same permission: `{"name": "contact-sheet", "label": "Contact sheet", "description": "Prints the picked.", "icon": "grid", "page": "index.html", "asks": ["pictures.picked", "picture.read", "picture.add", "notify"]}`. It is in the rail's folder `Add-on stations`, under a line after the app's own stations: the folder opens a list of every station of the add-ons that are on, the pinned ones first, then the others by name, with a field to find one from eight on. A pin puts a station in the rail after the folder, a piece of a puzzle on its sign, as many as there is room for under the app's own stations (the rest stay in the folder, marked `In folder`); the top bar of a station has its pin too, and Settings › Stations orders the pins. Pins are kept with the setup ([Settings](#settings)), so they go with it to another computer; a pin whose add-on is off, waits for trust again or is not installed stays in the list as unavailable, and its page says why and leads to Add-ons. Its page runs in a sandboxed frame that reaches no file, no network and nothing of the app, and asks the app by `postMessage` (`{nyxd: 1, id, call, args}`, answered `{nyxd: 1, id, ok, value | error}`) for only what `asks` lists: the picked pictures, a picked picture's file, a picture added to the library, a short note. `hello` is always answered (the API's version, the theme's colours, the language), and the page is told when the theme changes. The station's menu loads the page again and says what it may do. A node of the pass is a sampling option whose `"place"` is a place of the pass, with its code in `sampling/` under the same permission: `prompt` (the words before they are encoded: `def prompt(words, settings, ctx)` takes and gives back `{"prompt", "negative"}`), `conditioning` (the encoded words, `{"positive", "negative"}`), `start` and `end` (the latent before and after sampling, ComfyUI's `{"samples"}`) and `picture` (the picture as soon as it is decoded, a PIL image), each a function of the place's name; `ctx` has `seed`, `seeds`, `width`, `height`, `steps`, `cfg`, `checkpoint`, `family`, after the words `vae`, and for a picture its `index`. It is chosen with the sampling options under From add-ons, goes on after every option of the model in the order of the pass, and is kept with the picture as they are; the words it gives are used, the words asked are kept. Add-ons are kept in `addons/` of the data folder. A mock-up template, in an add-on's `mockups/` folder, is a picture and a `.json` of the same name beside it: `{"name": "Poster in a hall", "corners": [[x, y], [x, y], [x, y], [x, y]], "light": 1, "mask": "poster-mask.png"}`, the four corners of the place in the picture's pixels from the top left going round, `light` (0 to 1) how much of the place's light the picture takes, `mask` (optional) a picture beside it, white where the picture shows. A place that bends: `curve` (0 to 180) the degrees of a cylinder seen, for a mug or a can, and `bow` (0 to 0.3) how far its top and bottom edges sag at the middle, a share of its height; `displace` a grey picture beside it whose brightness moves the picture, for the folds of a shirt (mid grey stays, white and black move it by up to `depth` pixels, 1 to 64, 12 when not given).

## Where things are kept

| What | Where |
|---|---|
| Pictures, their index, the last settings, recipes, reference cards, looks, the layout of the page and kept setups | `Library` beside the program, the data folder (on Linux in `~/.local/share/NyxDiffusion`) |
| The cards' pictures, chosen or made | `card_pictures/` of the data folder |
| Your own packs of cards | `Library/styles` |
| The copy of the Style Grid's packs and thumbnails, of ComfyUI or a WebUI | `Library/style_grid` |
| The engine: its Python, the core's files, the preprocessors' models, the text tool's models | `Engine`, with `Engine/preprocessors` and `Engine/textfix` |
| Other folders of models, from the copied `extra_model_paths.yaml` of a ComfyUI | `Engine/extra_model_paths.yaml` |
| The logs of the window and the engine | `Logs` |
| The app's settings: the folder of models, the port | `settings.toml` |
| Your own fonts | `fonts/` |
| What was written on Letter for each picture | The browser, for the last 40 pictures |
| Comic pages kept on Letter | `letter/comic-pages/` of the data folder; the page being worked on is also kept in the browser |
| LUTs taken in on Adjust | `luts/` of the data folder |
| Your notes on models | `model-notes.json` of the data folder |
| The Civitai key, when pasted on the page | `civitai-key.json` of the data folder |
| The Hugging Face token, when pasted on the page | `hf-token.json` of the data folder |
| Pictures exported into a folder, and watermark pictures | `exports/<date>` and `marks/` of the data folder |
| Fonts and HDRIs fetched, tag lists | `fonts/`, `hdri/` and `tags/` of the data folder |

Pictures are kept as full PNG files, about 1.3 MB each at SDXL size. Pick shows the newest 12 sheets, and NyxDiffusion throws away the drafts of older sheets on its own, when the engine starts and each time a new sheet begins: so the folder holds the sheets you can see, not every sheet ever made. What you picked, and every picture finished, fixed, adjusted or lettered from it, is never thrown away, also when its sheet is old. `Statistics` still counts the drafts that were thrown away. On Pick, the oldest sheet says how many of its drafts the next sheet deletes once there are 12; `Statistics` ends with `On disk`: how many picture files there are and how much room they take, how many were deleted so far, the folder with a button to copy its path, and `Open folder` when the page is opened on the machine the engine runs on. Uninstalling leaves `Library` as it is.

## Limits

- Compose has no editing of packs.
- Reference pictures: no style; nothing with Z-Image and FLUX.2; with Anima only models of the published depth (28 blocks). A model trained further from Anima with another number of blocks is offered none.
- Not put together: FLUX.2 dev, FLUX.1 (Kontext only, for editing), Lumina Image 2.0, Qwen Image (Qwen-Image 2.1, and Qwen-Image-Edit for editing). They are not listed.
- Video: MiniMax H3, Wan 2.1 (text to video, image to video 14B, FLF2V), Wan 2.2 5B and S2V, Wan Animate 2 and LTX-Video 0.9.x only; not the 14B pair of Wan 2.2, LTX-2, HunyuanVideo, Wan VACE or AnimateDiff. SeedVR2 is the only video upscaler.
- With models loaded in parts the Guide of the anatomy tool has no ControlNet to follow, and LoRAs made for SDXL do nothing.
- Before and after: the line is upright only; there is no difference view, and Compare has no before.
- Tried with SDXL checkpoints of the NoobAI line (eps and v-pred), an SD 1.5 checkpoint, two Anima models, Z-Image Turbo, FLUX.2 klein 4B and 9B, Qwen-Image 2.1 (int8: about 10 s a picture at 1024, an edit with a second picture about 12 s on 16 GB); for editing Qwen-Image-Edit 2511 and FLUX.1 Kontext dev; for light IC-Light fc on DreamShaper 8. The app is tried on Windows with an NVIDIA card only.
- The desktop app for Linux is built from this repository and was not tried on a real machine yet ([ROADMAP](docs/ROADMAP.md), wave 6); there is no published AppImage or .deb. There is no macOS app.

## Troubleshooting

| What you see | What to do |
|---|---|
| The page looks old after an update | Hard-refresh the page (Ctrl+F5) |
| `Fix` and `Letter` in the rail are grey | They work on a picked picture: pick one on a sheet first |
| No `Details` beside `Finish` | The `ultralytics` folders of the models have no file with `face`, `hand` or `ntd11` in its name |
| The model list is empty | No checkpoint was found in the folder of models. Check the folder, or the links in it, in the settings from the tray icon, and restart the engine |
| A LoRA is missing on the shelf | It is made for another base than the checkpoint: look under `For other bases`, or set the checkpoint's line |
| A reference kind is not offered | The model cannot follow it, or a file it needs is not on disk: see [docs/REFERENCES.md](docs/REFERENCES.md) |
| A sampling option is not offered | The model or the request cannot take it: FreeU, SAG and PAG need a UNet model, SAG and PAG go without regions |
| `Split` is grey in the large view | The two versions have different shapes, as after Extend: they show side by side |
| Civitai: a download or a draft post is refused | It needs an API key: paste one on the Civitai station |
| A job says a text encoder or a VAE is missing | A model loaded in parts needs both beside it: see the table under [Models](#models) |

## For developers

| Document | What is in it |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The layers, the repository layout, how a job travels from a click to a picture, the data folder |
| [docs/API.md](docs/API.md) | The HTTP routes of the page |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Building the page and the app, the page without the app, the tests, conventions |
| [docs/REFERENCES.md](docs/REFERENCES.md) | Reference pictures in full: files, folders and what came of trying each way |
| [docs/ROADMAP.md](docs/ROADMAP.md) | What is done and what comes next, item by item, with what was tried: regions, models, Civitai, guides, sampling options, picture tools, photo editing |
| [SOURCES.md](SOURCES.md) | What was copied from which repository and commit |

## License

The code is licensed under the [GNU Affero General Public License v3.0](LICENSE).

The bundled fonts keep their own licenses, in `fonts/bundled/licenses/`. Code taken from other projects keeps its license, as [SOURCES.md](SOURCES.md) says. Pictures you make with this tool are yours: the license covers the program, not its output.
