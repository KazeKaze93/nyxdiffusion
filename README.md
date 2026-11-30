# NyxxWorks

An interface for image generation built around the path of a picture, not around a prompt form: make a sheet, pick the best, finish only those, then fix and letter them. The whole path can be saved as a recipe.

For AUTOMATIC1111 / Forge / reForge and ComfyUI, from one repository.

> **Status: in development.** All five stations work on AUTOMATIC1111 / Forge / reForge with SD and SDXL checkpoints, and in ComfyUI with the same checkpoints and with Anima, Z-Image and FLUX.2 klein 4B models. Reference pictures in ComfyUI: pose and character with SD and SDXL checkpoints and with Anima as it was published (not with models of another depth trained from it). Tried with two SDXL checkpoints of the NoobAI line, two Anima models, Z-Image Turbo and FLUX.2 klein 4B. The page has no design yet.

## Requirements

`numpy`, `scipy`, `opencv-python` and `Pillow` 9.2 or newer; `onnxruntime` for the text tool's detector, which works without it by looks alone; `ultralytics` for going over the details of a finished picture, which is simply not offered without it. AUTOMATIC1111, Forge and reForge have the first four; `ultralytics` comes with ADetailer there and with the Impact Pack in ComfyUI.

## What works: the Pick station

| | |
|---|---|
| **A sheet** | Prompt, negative, size, steps, CFG, sampler, schedule, seed and how many. The checkpoint can be the loaded one or another of the host's; a LoRA is found by typing a part of its name and added to the prompt as a tag. |
| **Picking** | Click or `Space` picks, `X` rejects, the arrows go from picture to picture. Picked pictures stay in the tray at the bottom, also after a restart. |
| **More like this** | `M` on a picture makes a sheet of pictures like it: the same seed with a variation seed for each. A slider says how different they may be. |
| **Looking closely** | `V` or a double click opens a picture large. The wheel zooms, a drag moves. `C` keeps the picture on the left, and the arrows then bring the others beside it: both always show the same spot at the same size. |
| **Finishing** | The picked pictures are enlarged with an upscaler of the host and gone over by the model, from the picture itself. A finished picture stands in the tray in place of its draft and opens beside it for comparing. |
| **Details** | After that, with `Details` on, the places a model draws badly from afar are found and gone over large, one by one: see below. |
| **Taking a picture in** | A PNG dropped on the page joins the library, and the settings it carries fill the form. |
| **The queue** | One job at a time, with progress and cancel. A cancelled job ends after the picture being made. |

Every picture is kept as a PNG with its generation parameters, in the form the A1111 family writes them.

Changing the checkpoint changes it for the host too, as picking it on the host page would.

### Details

A whole figure leaves a face or a hand a handful of pixels, and they come out vague. With `Details` on beside `Finish`, each finished picture is gone over once more: detectors find those places, and each is repainted large with the words of the picture and put back. It is what the ADetailer extension does on the page of the A1111 family; here it is a part of finishing, on every host, and needs no extension.

| Step | Detector file whose name has | How sure | Places at most | Strength |
|---|---|---|---|---|
| parts | `ntd11` | 0.8 | 6 | 0.3 |
| face | `face` | 0.3 | 6 | 0.3 |
| hands | `hand` | 0.5 | 2 | 0.4 |

- The detectors are YOLO models (`.pt`, `.onnx`) read through `ultralytics`. NyxxWorks looks where the host keeps them: `models/adetailer` on AUTOMATIC1111, Forge and reForge; the `ultralytics` folders (`bbox`, `segm`) on ComfyUI, also those an `extra_model_paths.yaml` names. It downloads none. A step with no file is left out; with no files at all, or without `ultralytics`, there is no `Details` switch.
- A detector file runs code when it is loaded. Put only files you trust into those folders.
- The `…` beside `Details` opens the steps: each can be turned off, and how sure its detector must be and how strongly a place is repainted can be set. `As at first` brings the numbers of the table back. What is set is remembered and goes into a recipe.
- Each step looks at the picture as the steps before it left it. What was found and done is kept with the picture.
- If a detector fails, the picture is kept as it was finished, and the job says what went wrong.
- Tried on reForge and ComfyUI with an SDXL checkpoint: on a small figure seen from afar, a face of scribbled lines and broken eyes came out clean. On a face that already fills a good part of the picture there was no gain, only a face a little changed. Finishing took about twice as long (15 seconds against 7 for a face and two hands).

## What works: the Compose station

The request put together from cards. A card is one style of a pack; a pack is a styles CSV file of the A1111 family (`name`, `prompt`, `negative_prompt`, and in the packs of [Style Grid](https://github.com/KazeKaze93/sd-webui-style-organizer) also `description` and `category`).

- Packs are found where Style Grid finds them: the host's styles files and every CSV beside them in the host's folder. Packs put into `styles/` of NyxxWorks come first. Packs are only read.
- On the left the packs and their categories, in the middle the cards with a search over names, descriptions and tags, on the right the request: the chosen cards, your own words, and the prompt as it will be.
- A card is known by its pack and its name together, so the same name in two packs is two cards.
- The prompt is put together by Style Grid's rules: your words first, then the cards in the order chosen; a card with `{prompt}` in it takes what is before it into that place; a tag said twice is said once, with the higher weight; a negative tag that the prompt also asks for is left out.
- `Make a sheet` makes the sheet and goes to Pick. The model, the size and the rest are on Pick, which says how many cards the request has.
- A picture carries the whole prompt in its PNG text, so it can be opened anywhere, and the names of the cards it was made with.

Not here yet: previews on the cards, editing packs, Style Grid's `{sg:...}` wildcards, favorites.

### Reference pictures

A reference card is a picture the model is asked to follow. `Reference pictures` at the top of the list on Compose: add pictures from your disk, or open any picture of a sheet large and press `Use as a reference`. A request follows three at most, each with a weight.

| Followed for | What comes over | How, on Forge and reForge |
|---|---|---|
| Pose | The pose of the body. Who it is and where comes from the words and cards | The host's ControlNet: `dw_openpose_full` with a ControlNet model that has `openpose` in its name. Needs such a model |
| Character | Who is in the picture: the hair, the face, how they are drawn. The words set the scene | `reference_only`, style fidelity 0.5. Needs no model |
| Style | The palette and the light. Its colors also reach the clothes | An IP-Adapter model through the host's ControlNet, on the style layers only (the host's `Style` block weights). Needs the adapter and its image encoder, see below. Without them: `reference_only`, style fidelity 1, which brings much of the picture along |

What the host cannot do is not offered. Things to know, from trying it on reForge with an SDXL checkpoint:

- Without an IP-Adapter, character and style are two strengths of the same thing, and style brings the one in the picture along.
- With one, a style reference is read by an image encoder and reaches only the layers of the model that carry style. NyxxWorks picks the adapter from the host's ControlNet models (`models/ControlNet` and its subfolders) and uses it only when the encoder file of its preprocessor is on disk; it downloads nothing itself. The page says which adapter a style is followed with.

  | Adapter | Encoder file in `models/ControlNetPreprocessor` | For |
  |---|---|---|
  | `NOOB-IPA-MARK1` (`noobIPAMARK1_mark1`) | `CLIP-ViT-bigG.safetensors` | Checkpoints of the NoobAI line. Taken first when it is there |
  | `ip-adapter_sdxl` | `CLIP-ViT-bigG.safetensors` | Plain SDXL checkpoints |
  | `ip-adapter_sdxl_vit-h`, `ip-adapter-plus_sdxl_vit-h` | `CLIP-ViT-H-14.safetensors` | Plain SDXL checkpoints |

- The adapter has to fit the checkpoint. On a NoobAI-line checkpoint the standard adapters gave color casts and stripes instead of the style; on SDXL base they worked. NyxxWorks cannot tell the line of a checkpoint, so with a NoobAI adapter in the folder it is used for every SDXL checkpoint: take it out of the folder to use a standard one.
- With `NOOB-IPA-MARK1` at weight 1 a neon night reference turned a daylight beach into dusk with pink light; at 0.6 the change was mild. The red of the reference's dress came over into the clothes both times. The linework did not visibly come over.
- Tried and not used: `Style IPAdapter for NoobAI-XL`, an adapter made for styles alone. It is trained to read the reference at 448 pixels a side, which no preprocessor of the host does; NyxxWorks was given an encoder of its own for it, built from the host's classes. Read that way, on an ink drawing, a watercolor and a neon night scene, it brought the clothes and the things of the reference over (a kimono and a sword, a long dress, at a higher weight the old man himself), and neither its manner nor its palette. `NOOB-IPA-MARK1` on the style layers did better on all three, so it stays the way. The code is on the branch `feat/style-448`, not in the main line.
- A pose and a style reference together worked: the pose of one picture, the palette of another.
- A style and a character reference together: the style came over and the character did not (its hair and glasses were lost). Alone, the same character reference brought the hair over.
- On a second checkpoint of the same line the style came over the same way.
- A pose together with a character reference: in the one try made, the character came over and the pose did not.
- The host's `reference_adain` is not used: there it changed nothing at all.
- Reference pictures are not part of a recipe: a recipe holds no pictures.

In ComfyUI:

| Followed for | How | Needs |
|---|---|---|
| Pose | The skeleton of the reference, read by the DWPose node, handed to a ControlNet model with `openpose` in its name | The node pack `comfyui_controlnet_aux` and such a model. The node fetches its detector files the first time it is used, if it does not have them |
| Pose, with an Anima model | The outlines of the reference, handed to Anima's control patch | `anima-lllite-any...` in `model_patches`. See the models in ComfyUI, below |
| Character | The reference goes through the model beside the picture being made, and the picture may look at it in every self-attention layer: the "reference only" of the A1111 family | Nothing |
| Character, with an Anima model | The reference is read by SigLIP2 and handed to Anima's IP-Adapter. One reference picture | `ip_adapter-Character_Reference...` in `ipadapter` and the folder `siglip2-base-patch16-512` (the files of `google/siglip2-base-patch16-512`) in `clip_vision`. Nothing is fetched: both have to be on disk |
| Style | Not offered: it cannot be told apart from what is in the picture here | |

Things to know, from trying it with an SDXL checkpoint and `OpenPoseXL2`:

- A pose is followed when the words leave room for it. A full-body reference with words that draw a close view from behind lost to the words, also at a weight of 1.6; with `full body` added, the same reference was followed exactly.
- The DWPose node finds the person before it reads the pose, and its finder was taught on photographs: it missed a plainly drawn figure standing whole in the picture. When it finds no one, the whole picture is taken for the figure, and the skeleton is used when enough of the body is read for sure. When that fails too, the job stops and says so, instead of making a picture that follows nothing.
- The weight of a character reference is the share of the steps it is followed for: 0.5 is the first half, 1 and above all of them. At 0.5 the hair came over paler, the dress still did.
- Pose and character together work: the pose of one picture, the one in another.
- A character reference makes a picture take about twice as long, and each further one adds as much.

## What works: the Fix station

A picked picture is sent to Fix from the tray (`Fix` on a picture there, or the `Fix` station at the top). The station has three tools, switched at the right of the station bar:

| Tool | What it does |
|---|---|
| **Anatomy** | The editor of [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix): you mark the spot and pick the tool (mask, bones, a fan of five, split, donor, eye, teeth, a posed 3D hand or foot), it draws a draft, and the model blends it in as several variants. |
| **Text** | The editor of [sd-text-fix](https://github.com/KazeKaze93/sd-text-fix): it finds the gibberish text on clothes, signs and equipment, you click a line and type what it should say, and the model blends the new letters in. |
| **Repaint** | NyxxWorks' own: paint over any spot with the brush, write what should be there, and the model repaints only that spot as several variants. Nothing outside the spot changes. Describe the spot, not the whole picture: `red balloon`, not `a girl in a park with a red balloon`. Pick a variant and `Keep` it; `Ctrl+Z` takes back a stroke, `Ctrl+Enter` runs. |

The repositories of the first two explain them in full.

`Keep` puts the result into the tray in place of the picture it was made from; the picture on the sheet stays as it was. The tray says under each picture what was done to it last: `finished`, `fixed` or `lettered`. `Esc` goes back to Pick.

NyxxWorks carries its own copies of the tools under its own address. The installed originals are not needed and are not disturbed: each keeps its own settings. The text tool's detector models are shared with an installed sd-text-fix, so they are downloaded once.

## What works: the Letter station

A picked picture is sent to Letter from the tray (`Letter` on a picture there, or the `Letter` station at the top). The station is the editor of [sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering): speech bubbles, a caption, sound effects, marks, and areas drawn by hand, all drawn onto the picture with no model. Its repository explains it in full.

- Text is lettered when you leave the field or press `Ctrl+Enter`.
- `Keep` puts the lettered picture into the tray in place of the one it was made from. It is active once something is lettered.
- Lettering always starts from the newest version of the picture that has no lettering on it, so keeping again replaces the letters instead of writing over them.
- What was written and placed is kept for each picture, in the browser, for the last 40 pictures: it is there again when you come back to the picture, also after the page is loaded anew. A picture that has changed its size since (finished after it was lettered) gets the texts back, not the places.
- `Esc` goes back to Pick; the other keys are the editor's own (`V` `B` `P` `E` for the tools, `F` frames, hold `C` to compare).

Not taken from sd-comic-lettering: the automatic lettering of every new image, saving to the host's folders, and the ComfyUI node.

## What works: the Compare station

Sheets varied along axes: every picture has the same seed and the same settings, and differs from the others only by its place on one or two named axes. Not sixteen chance seeds, but three coats by three points of view.

An axis is one of:

| Axis | Its values |
|---|---|
| Text added to the prompt | One piece on each line. A line with only `-` adds nothing: the picture to compare the others with |
| Chosen cards of a category | The cards of that category chosen on Compose, one at a time instead of all together. The cards of other categories are in every picture |
| CFG, Steps, Sampler | One value on each line |

The request is the one of Compose and Pick. An axis has 12 values at most, a sheet 36 pictures. The sheet is shown as a table with the first axis across and the second down; pictures are picked, rejected and opened large from it as on Pick, and `C` in the large view keeps one beside the next, zoomed together. The same sheet is also on Pick, as a plain one.

## What works: recipes

A recipe is a way of working kept as one file: your own words, the cards, the model and the settings, how the picked pictures are finished, and, if you want, the axes of Compare. `Recipes` at the top of the page.

- **Save** the request the forms hold now, with a name and a note. Or open a picture large and press `Save as a recipe`: that keeps how that picture was made, its seed included.
- **Use** fills the forms and goes to Pick. It makes nothing by itself.
- **Download** gives the recipe as a `.nyxx.json` file to hand to someone else. **Open a recipe file**, or drop one on the page, takes one in.
- The cards are written into the file whole, so a recipe works for someone who does not have your packs: a card they do not have, or have with other words, is written into the prompt instead. A model, a sampler or an upscaler they do not have is replaced by theirs. The page says each time what was replaced.
- A recipe file is plain JSON and is read as a description only: anything in it that a recipe does not have is dropped when it is taken in.

On the same host a recipe with a seed gives the same picture again. (The very first picture after the host starts can differ by a hair from all later ones of the same request; that is the host warming up, with or without a recipe.)

## What works: statistics

`Statistics` at the top of the page counts, over every picture on the sheets, how often each card and each value of a setting was used and how often the picture was then picked or rejected. Cards used four times or more and never picked are named at the top. Pictures taken in from outside are not counted, and finishing or fixing a picture is not a second choice.

Fonts for the text tool and the Letter station: the ones in `fonts/bundled/` come with NyxxWorks; put your own `.ttf`, `.otf` or `.ttc` files into `fonts/`.

## What is here

| Path | What it is |
|---|---|
| `nyxxworks/` | The core: the library of pictures on disk, the job queue, the host interface, the routes, detailing |
| `nyxxworks/tools/` | Tools copied whole from the author's other repositories and not edited here |
| `scripts/` | Entry for AUTOMATIC1111 / Forge / reForge: the host adapter |
| `javascript/` | The button on the host page that opens NyxxWorks |
| `__init__.py`, `nyxxworks/comfy.py` | Entry for ComfyUI and its host adapter |
| `comfy_web/` | `Open NyxxWorks` in ComfyUI's menu |
| `pyproject.toml`, `.comfyignore` | What the ComfyUI registry reads, and what its archive leaves out |
| `ui/` | The page: React, Vite, TypeScript, Zustand, Tailwind |
| `tests/` | Tests of the core, plain Python |
| `SOURCES.md` | What was copied from which repository and commit |

## Running it

**AUTOMATIC1111 / Forge / reForge.** Only checkpoints are offered there: the host also lists the diffusion models other programs keep under its checkpoints folder, which it cannot load, and NyxxWorks leaves those out. Put the folder into the host's `extensions/`, restart the host and open `/nyxxworks/ui` on the host's address, or press the `NyxxWorks` button on the host page. The page is also there when the host runs with `--nowebui`.

**ComfyUI.** Put the folder into `custom_nodes/`, restart ComfyUI and open `/nyxxworks/ui` on its address, or run the command `Open NyxxWorks` (in the `Extensions` menu and in the command search). NyxxWorks adds no nodes: it is a page of its own beside the graph.

Models in ComfyUI:

- **Checkpoints** of ComfyUI's `checkpoints` folders: SD and SDXL, loaded whole.
- **Models loaded in parts**, of the families NyxxWorks knows how to put together. Such a model is a file of the `diffusion_models` folders; its family is told by the header of the file, not by its name. Beside it NyxxWorks loads a text encoder and a VAE, as ComfyUI's own workflow for that family does; without one of them the job says which is missing.

  | Family | Text encoder (`text_encoders`) | VAE (`vae`) | The form starts with |
  |---|---|---|---|
  | Anima | `qwen_3_06b...` | `qwen_image_vae...` | 30 steps, CFG 4.5, `euler`, `simple` |
  | Z-Image | `qwen_3_4b...` | `ae` | 25 steps, CFG 4, `res_multistep`, `simple`; a file with `turbo` in its name: 8 steps, CFG 1 |
  | FLUX.2 klein 4B | `qwen_3_4b...` | `flux2-vae...` | 4 steps, CFG 1, `euler`; a file with `base` in its name: 20 steps, CFG 5 |

  All of them at 1024 by 1024. FLUX.2 has a schedule of its own, set by the size of the picture, so the scheduler of the form is not used with it.
- When such a model is picked, the form takes these values; when a checkpoint is picked after it, the usual ones come back.
- Tried with each family: a sheet, the same seed giving the same picture, finishing to 1536 by 1536, the details of a face and hands, repainting a spot. A sheet picture took about 3 seconds with FLUX.2 klein 4B, 6 with Z-Image Turbo and 12 to 17 with Anima; a LoRA of the Anima family by a `<lora:...>` tag worked.
- A pose reference with an Anima model follows the outlines of the reference with Anima's control patch (`anima-lllite-any...` in `model_patches`), not a skeleton: given a skeleton, the patch draws the sticks. So the outline of the whole figure comes over, its hair and clothes too; a lower weight leaves the model more room. It held the figure on `anima-base-v1.0`.
- A character reference with an Anima model goes through Anima's IP-Adapter (by LuciferTC; its nodes are part of NyxxWorks, see `SOURCES.md`). On `anima-base-v1.0` the one in the reference came over with hair, eyes and clothes at weights from 0.6 to 1.3, alone and together with a pose reference; a picture made without a reference afterwards was the same as before.
- Both parts were made for Anima as it was published, a model of 28 blocks. A model trained further from it can have more (`oneObsession_anima29BV1` has 40): it ignored the control patch, and the adapter turned its picture into a flat color. So a model whose file has another number of blocks is offered no references.
- With Z-Image and FLUX.2 there are no reference pictures; with any of the three the Guide of the anatomy tool has no ControlNet to follow, and LoRAs made for SDXL do nothing.
- Not put together: FLUX.2 klein 9B and FLUX.2 dev (other text encoders), FLUX.1, Lumina Image 2.0, Qwen Image, video models. They are not listed.

Tried in a ComfyUI with fifteen node packs installed, the Impact Pack, rgthree, KJNodes and the ComfyUI builds of Style Grid, sd-anatomy-fix, sd-text-fix and sd-comic-lettering among them: all of them loaded, and NyxxWorks and its copies of those tools worked beside the originals.

What works in ComfyUI so far: sheets, sheets with axes, "more like this", finishing, the three tools of Fix, reference pictures for pose and character, and everything that needs no model (the library, Compose with its cards, Letter, recipes, statistics).

- The tools of Fix repaint a spot as the A1111 family's "only masked" does: a square around it, enlarged, repainted and put back, so nothing outside the spot changes. The anatomy tool's Guide and the text tool's guide by the letters' edges use the ControlNet models of ComfyUI's `controlnet` folders; the anatomy tool's soft edges use ComfyUI's Differential Diffusion.
- Repaint uses the checkpoint the picture was made with. Anatomy and Text use the one NyxxWorks used last; after ComfyUI is restarted that is the first one in the list, until a sheet is made.
- A pass over an existing picture (finishing, the tools of Fix) runs the share of the steps that its strength is, as on the A1111 family: 25 steps at strength 0.4 are 10 steps. ComfyUI's own nodes would run all 25.

A pass of NyxxWorks waits its turn in ComfyUI's own queue, as one node, `NyxxWorks (internal)`, which is not for workflows. `<lora:name:weight>` tags in a prompt are taken out and the LoRAs loaded, since ComfyUI does not read such tags; the checkpoint "loaded now" is the one NyxxWorks used last. Packs of cards are taken from the ComfyUI Style Grid (`sd-comfyui-style-organizer`), when it is installed: from `style_grid` in ComfyUI's user folder, where it keeps them, and from `styles/` of NyxxWorks.

**Both on one library.** Give both hosts the same data folder: set the environment variable `NYXXWORKS_DATA` to it before each is started, or link the extension folder into both. They then keep one library and one set of reference cards, and both may run at once: each reads the index again when the other has changed it, and only one writes at a time. Tried with reForge and ComfyUI running together: a mark made in one showed in the other, and two sheets made at the same moment were both kept.

Pictures, their index, the last settings, the recipes and the reference cards are kept in `data/` inside the extension folder, or in the folder `NYXXWORKS_DATA` names.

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
