# Roadmap

What NyxxWorks is to get next, in rough order. Everything is NyxxWorks' own code on both hosts (the A1111 family and ComfyUI): no other extension is needed at run time, and none of the host's modules is replaced; where the model is changed, it is through the patches the hosts' shared `ModelPatcher` offers, on a clone for one pass.

Status: **done** (on `main`), **built** (on a branch, not merged yet), **next**, **planned**, **later**. Each item names the layers it touches: core (`nyxxworks/`), host glue (`scripts/nyxxworks_script.py`, `nyxxworks/comfy.py`), page (`ui/`). Page work starts from a design handoff.

## 1. Regions: several characters in one frame

Parts of the frame follow words of their own, in place of the Regional Prompter extension and free of its known faults: regions found by counting 75-token chunks (a long region shifting into the next), attributes leaking across a hard cut, one negative for everyone, faces detailed with the whole prompt, breakage with host updates.

| Item | Status | Layers |
|---|---|---|
| Core: each region encoded on its own; one masked cross-attention per layer with a soft border; per-region negatives (`nyxxworks/regions.py`) | done | core |
| A sheet's pass with regions on the A1111 family, through a script of NyxxWorks' own | done | host glue |
| The same on ComfyUI | done | host glue |
| Finishing (the hires pass) keeps the regions | done | host glue |
| Details: each face or hand found gets the words of the region it is in | done | core |
| Regions together with a pose reference (not with a character or style reference, which use the same attention): tried live, the pose held and each character kept its words in 8 of 8, against 0 of 8 with one prompt | done | host glue |
| Measured: two characters side by side and hugging, 8 of 8 frames right, against 3–6 of 8 with one prompt | done | — |
| Regions on Compose: split presets, a brush, regions from a pose; cards and words per region | next | page |
| Diffusion transformers (Anima, FLUX.2 Klein, Z-Image), on ComfyUI where they run: the regions' words joined to the base's, and a mask in every attention call where text and picture meet, through ComfyUI's attention override | done | core, host glue |
| Measured on every model: SDXL, both Anima models, FLUX.2 Klein, Z-Image put each character where its region is, also with the regions swapped against the order of the words | done | — |
| A LoRA for one region only: a `<lora:NAME:WEIGHT>` tag in a region's words acts inside that region and on that region's words, in the same pass (`nyxxworks/masked_lora.py`), on both hosts; UNet models only for now | done | core, host glue |
| A check after a sheet that every region has its character (`nyxxworks/region_check.py`, in a picture's `region_check`): each region's own words (its tags the tagger knows that no other region and not the base has) looked for by the booru tagger in the figure below each face the host's face detector finds, given to the region its middle is in; without faces, in the region's part of the frame cut a little inside. A region holds with half of its own words and none of another's; no face in it, it holds not. Nothing is said without a tagger. Tried live on both hosts, two girls on sheets of four: it caught a blue-haired girl in a maid's apron (reForge) and one with her neighbour's green eyes (ComfyUI), and passed the six clean ones; with the two standing close, both regions of a leaking picture are marked, not only the one that took the look | done | core |
| The check's mark on the tile | next | page |
| Regions in the Fix station's repaint: a spot of a picture made with regions goes to the region it lies in most (`regions.owner_of`), and the repaint's words are the user's with that region's, its negative the picture's with the region's (`how["region"]` says which); ComfyUI's repaint now takes `how["negative"]` as reForge's did. Tried live on both hosts, "hair ribbon" over the blue-haired girl's head at 0.8, against the same picture taken in with no regions: with them the hair stays blue and the face stays; without them it went pale green (reForge) and a gray mass with no face (ComfyUI) | done | core |
| Measured against Regional Prompter at its working settings (Attention, two columns, base prompt at 0.5) on the same seeds: side by side, hugging, a woman and a man, from behind, with a pose reference. NyxxWorks 40 of 40 right, Regional Prompter 29 of 40: as right only with a pose reference, otherwise it loses the framing the words ask for (close-ups instead of full body, heads cut off) | done | — |
| Measured: a character LoRA in the left region against the same LoRA on the whole frame, seeds 1001–1008, on both hosts: the left character takes the LoRA, the right half moves about a third less from the picture without the LoRA (reForge 34.5 → 28.2 and 29.5 → 17.7; ComfyUI 31.7 → 19.7 and 24.0 → 19.7, mean pixel difference) | done | — |

## 2. Models: cards for checkpoints, LoRAs and embeddings

The host shows models as tabs of cards under the prompt; NyxxWorks today has a checkpoint list and a LoRA name field.

| Item | Status | Layers |
|---|---|---|
| An index of checkpoints, LoRAs and embeddings (`nyxxworks/model_index.py`, `GET /models?kind=&q=`, the preview at `/models/{kind}/picture?file=`): preview, the sidecar `.json` (description, trigger words, preferred weight, notes, sha256, Civitai ids), from the safetensors header the kind of model (by its metadata, else by its tensors' names), the line a LoRA was trained on (else by its file name) and its training tags, folder, size, date; read once and kept by size and time. On this install: 235 LoRAs in 0.9 s, 0.06 s from the cache; the kind of model known for all but two video files, the line for 182 | done | core, host glue |
| NyxxWorks' own notes beside them (`nyxxworks/model_notes.py`, in the data folder): favourite, weight, chosen trigger words, the user's own words, a checkpoint's starting settings; shown with each model in `GET /models` (`mine`), `favourites=1` keeps the favourites, `POST /models/note` changes one; a note follows its file to another folder by its sha256. The host's files only read: tried live, the LoRA's own sidecar byte for byte the same | done | core |
| A models drawer on Compose: folders, search over names, triggers and descriptions, sort by recent, used or picked, favourites, models of another base hidden | planned | page |
| A LoRA in the request as a chip with a weight and trigger words as check boxes | planned | page |
| Per-checkpoint defaults: a checkpoint's note keeps steps, CFG, sampler, schedule, size and its finishing (scale, denoise, upscaler); `options.checkpointDefaults` gives them under the host's own name for the checkpoint (matched to the index's file by path without reForge's [hash], else by file name), and a finish follows the picture's checkpoint for what was not set by hand. Tried live on both hosts: reForge's `sd\nyx_v2.fp16.safetensors [73e5270214]` and ComfyUI's `nyx_v2.fp16.safetensors` found their note, a finish with nothing set by hand took its 1.25 | done | core |
| The form taking them when a checkpoint is picked | next | page |
| LoRA weight as an axis of Compare: `{"kind": "lora", "lora": a host's LoRA, "values": weights}` (-2 to 3), the tag's weight changed in the words put together (from the words or a card), else the tag added. Tried live on both hosts with a character LoRA at 0, 0.4, 0.8, 1.2 on one seed: it shows from 0.4, and past 0.8 the picture hardly changes | done | core |
| The LoRA axis on the page | next | page |

## 3. Civitai

NyxxWorks' own implementation, on both hosts. The Civitai Browser+ extension is archived; everything it does is covered, its faults left out.

| Item | Status | Layers |
|---|---|---|
| Search and browse (type, base model, sort, period, tag, creator, a pasted link) with paging that always ends (`nyxxworks/civitai.py`, `GET /civitai/search`) | done | core |
| A model's page: versions, files, trigger words, example pictures with their settings as a request takes them (`GET /civitai/model`) | done | core |
| A download queue in the job style: progress, cancel, a `.part` file renamed when whole, the sha256 checked, never overwriting a file, safe file names, only files on Civitai's own host and ones its scan passed (`POST /civitai/download`, `GET /civitai/downloads`) | done | core |
| Downloads into the host's own folders, with a preview and a sidecar `.json` the host's LoRA page and the model index read | done | core, host glue |
| Installed models looked up by hash in batches; which have a newer version (`POST /civitai/installed`, only when asked) | done | core |
| The API key from `CIVITAI_API_KEY` or the data folder (`/civitai/key`), sent only as a header and only to Civitai's host, not on to its file store after a redirect; only its last four characters shown | done | core |
| Tried live: a search with its second page, a model's page with its pictures' settings, one 3 MB public LoRA downloaded into a scratch folder (sha256 right, sidecar and preview beside it, the index reads it, a second download refused), four of the user's LoRAs looked up by hash (all found, versions as their sidecars say) | done | — |
| The Civitai station on the page: search, a model's page, "use these settings", downloads, the key, updates | next | page |
| Posting a picture as a draft through Civitai's own MCP endpoint (the public REST API has no upload), shown and confirmed before anything is sent | later | core, page |

## 4. Control and references

Everything the host's ControlNet offers, through NyxxWorks' own page.

| Item | Status | Layers |
|---|---|---|
| ControlNet units in a request, up to four, `"controls"` (`nyxxworks/controls.py`): a reference card followed by any type (pose, lines, edges, soft edges, scribble, depth, normal, segmentation, tile, recolor, inpaint) with a preprocessor and a model the host offers for it (`options.controls.types`, from `Host.control_types()`: the host ControlNet's tags on the A1111 family, comfyui_controlnet_aux nodes on ComfyUI; models by the host's filter and by name, union models for every type they know), weight, start and end, control mode, the preprocessor's resolution or pixel perfect. A union model is told its type's kind of hint (on reForge only where the pass's union units share one, and only with the union loading fixed, Panchovix/stable-diffusion-webui-reForge#499). Tried live on both hosts with ProMax on one seed, a café card followed into a library: lines, edges, soft edges, scribble and depth keep the card's figure and pose, tile copies it, the pose (DWPose found half a skeleton on a drawn figure) holds little. Normal on reForge fails in the host's own preprocessor (normalbae: `ModelPatcher(current_device=…)`); the check of the pass says so | done | core, host glue |
| The units on the page: their types, preprocessors, models and settings | next | page |
| A preview of what the model sees from a card, before a sheet: `/controls/preview?ref&type&preprocessor&resolution`, the host's preprocessor with its own default thresholds | done | core, host glue |
| A preprocessor's own settings and a mask on a unit: each preprocessor's settings with their limits and defaults in `options.controls.types[type].settings` (reForge: its first two sliders that show, given as threshold_a and threshold_b; ComfyUI: the number inputs of its node), a unit's `settings` and the preview's `settings` clamped to them; a unit's `mask` card weights its ControlNet's own control at each output's size (`controls.masked_control`/`weigh`), on ComfyUI on the copy it applies and on reForge on the unit's ControlNet in the pass's chain. Tried live on both hosts: canny's thresholds near their top left 12699 of 18765 edge pixels (reForge), 8478 of 13092 (ComfyUI); a café card's edges masked to the left half kept the figure there and left the right half to the words (a library shelf) | done | host glue |
| reForge's ldm_patched never reads the weights its ControlNet sets (positive/negative_advanced_weighting for the control modes, advanced_mask_weighting for a unit's mask, the frame and sigma weightings): in its own UI a unit's mask and "My prompt is more important" / "ControlNet is more important" do nothing. Fixed in the host, Panchovix/stable-diffusion-webui-reForge#500 (Forge's `compute_controlnet_weighting`). NyxxWorks puts the mask on itself either way, and offers the prompt and picture modes only where the host has that function, balanced alone elsewhere. Tried live with the fix, ProMax edges on one seed: both other modes use Forge's soft weights per layer (0.1 to 0.46 on SDXL's output layers), so at weight 0.8 the card's lines fade; picture at 2.0 follows them hard, as Forge and A1111 do | done | host glue |
| The settings and the mask on the page | next | page |
| A picture's pose reference kept in finishing, as an option (`"pose": true` in how a picture is finished; off by default), on both hosts. A character or style reference is in the picture already and is not used again. Tried live at strength 0.6 on both hosts: it takes part (the pass is slower), the picture changes a little; at that strength the pose held without it too | done | core, host glue |
| Its switch on the page, beside the finishing settings | next | page |
| The same on ComfyUI, with its ControlNet nodes: the units through comfyui_controlnet_aux's preprocessor nodes (their own defaults, run by their declared inputs) and ControlNetApplyAdvanced; ComfyUI has no control mode, so a unit there is balanced. Its preprocessors fetch their models on first use, as the A1111 family's do | done | host glue |

## 5. Sampling options

Options of the host's own extensions, applied by NyxxWorks itself as model patches, so they work in its passes and on both hosts. **All of them are off by default**; each one is turned on by hand.

| Item | Status | Layers |
|---|---|---|
| HyperTile in a request (`"sampling": {"hypertile": …}`, `nyxxworks/sampling.py`), through each host's own HyperTile node, in a sheet's pass and in finishing, on both hosts; depth 1 by default, as at the host's depth 0 it does nothing on SDXL. Refused, with a reason, on diffusion transformers and together with a region's LoRA or bounded regions. Measured on SDXL at 1344 × 1728: it changes the picture (softer, less detail at the sheet stage) and is faster on reForge, about the same on ComfyUI | done | core, host glue |
| A HyperTile switch on the page, with its settings | next | page |
| FreeU (v2), FreSca, SAG, PAG, APG, TCFG in a request, the same way as HyperTile (`"sampling": {"freeu": …, "pag": …}`), each through the host's own node, in a fixed order, on both hosts. FreeU, SAG and PAG work on UNet models only and are refused on diffusion transformers; FreSca, APG and TCFG work on any. SAG and PAG are refused with bounded regions. Tried live on both hosts, each alone on the same seed and PAG with regions | done | core, host glue |
| Their switches and settings on the page, and as axes of Compare | next | page, core |
| Perp-Neg ("sampling": {"perpneg": ...}), NyxxWorks' own on each host's sampling helpers, as reForge's copy of the node is broken (it calls a function its sample module lacks) and ComfyUI's is deprecated; any model; refused with regions, which would put their negatives into its empty pass. Tried live on both hosts: it goes on and changes the picture; a test of its point (a negative word that also takes away something asked for) showed no difference on nyx_v2, which kept the asked-for colour without it too | done | core, host glue |
| Skip-layer guidance: the hosts' node is for diffusion transformers (SD3, FLUX); whether and how it fits Anima, FLUX.2 Klein and Z-Image is to be found out first | later | host glue |
| Deep shrink ("sampling": {"deepshrink": ...}), Kohya's downscale node of each host, the node's own defaults (block 3, factor 2, the first 35% of the steps); UNet models only. Tried live at 1536 × 1920 on four seeds on both hosts: faster (reForge 84 s against 105 s, ComfyUI 54 s against 109 s for four), the figure full and centred as at the model's own size, the pictures more alike one another; plain pictures had no doubled bodies on that test either, so that part is not shown | done | core, host glue |
| Schedules of their own: Align Your Steps and GITS on ComfyUI too (lign_your_steps, gits in its schedule list, the sigmas from its own nodes; reForge lists both already), the strength's share of the steps in finishing as elsewhere; Align Your Steps refused on diffusion transformers, which it has no table for. Tried live: sheets at 15 steps and a finish. Optimal steps left out: its tables are for FLUX.1, Wan and Chroma, none of the models here | done | host glue |
| A tiled VAE above a size: not needed, both hosts fall back to tiled decoding and encoding by themselves when the plain one runs out of memory (reForge `ldm_patched/modules/sd.py`, ComfyUI `comfy/sd.py`) | done | — |
| A tiled finish for large sizes (2x and above), `"tiles": true` in finishing, off by default: NyxxWorks' own MultiDiffusion with Gaussian weights (`nyxxworks/tiled.py`) through the model wrapper both hosts have; refused with regions, a region's LoRA, HyperTile and a pose kept in finishing. Measured on nyx_v2, 16 GB, denoise 0.4: reForge 2x 17.3 s against 19.3 s, 3x 94.6 s against 109.9 s, the same VRAM peak; ComfyUI 2x 14.3 s against 11.2 s. No seams, but no gain in what it shows either: the plain pass made no doubled bodies at 2x or 3x, and the tiled one once left a half-transparent figure where two tiles disagreed and once added a person to a crowd. Kept as an option for cards that cannot hold the plain pass; the page has no switch for it yet | done | core, host glue |
| Soft edges in Repaint (`"soft": true`, off by default): the spot fades into the picture over a 24-pixel edge, through the host's soft inpainting on the A1111 family and Differential Diffusion on ComfyUI. Tried live on both hosts on one spot and seed: on reForge the hard repaint left a visible straight seam and the soft one none (its infotext says soft inpainting took part); on ComfyUI, whose repaint already pasted through an 8-pixel edge, the change rises more gradually | done | core, host glue |
| An inpainting model in Repaint (`"inpaint": true`, off by default): xinsir's ControlNet Union ProMax (`promax` in the file name, `options.repaint.inpaintModel`) told "repaint" and shown the spot blacked out, as xinsir's example does (the -1 of the older inpaint ControlNet turned the spot black); refused where the host has none. Tried live at strength 1.0 on both hosts: without it the new object is cut off at the spot's edge, with it the object is whole and sits on the table. On reForge it needs the host's built-in ControlNet to load union layers, which it did not (fixed in the fork, Panchovix/stable-diffusion-webui-reForge#499); the union type is set on the pass's ControlNet by NyxxWorks, as the host's own "Union Control Type" field reaches nothing. No inpainting checkpoint was on disk to try | done | core, host glue |
| The Inpaint model switch in Repaint on the page | next | page |
| The Soft edges switch in Repaint on the page | next | page |

## 6. Picture tools

| Item | Status | Layers |
|---|---|---|
| Redraw a whole picture with new words and a strength (image to image): `/fix/redraw` {id, prompt, negative, strength, count, seed}, the host's finish at the picture's own size with those words; variants that stand as Repaint's until one is chosen. The picture's regions are left out (their words are of the old picture), its sampling options and mix go on. Tried live on both hosts: at 0.4 the picture stays with the new light and colours, at 0.75 the scene is redrawn by the words | done | core |
| Redraw on the page | next | page |
| Enlarge only, with no pass of the model: `"enlarge_only": true` in how a picture is finished (off by default), the host's upscaler alone through `Host.enlarge()`; detailing still runs when on. Tried live x2 with YandereNeoXL: reForge 2.6 s against 17.2 s with the pass, ComfyUI 4.7 s against 15.2 s; made small again, the picture differs from the draft by under 1 (8.1 and 4.2 with the pass) | done | core, host glue |
| The Enlarge only switch on the page | next | page |
| Colour hints in Repaint; extending the canvas | planned | core, page |
| Tags read off a picture (a booru tagger): `POST /tags` with the picture (or `?id=` of one in the library), a WD tagger (SmilingWolf's ONNX) on the CPU through onnxruntime (`nyxxworks/tagger.py`): the rating, characters from 0.85, general tags from 0.35, and the words as a prompt has them (spaces, brackets escaped, kaomoji kept); `options.tagger` names it. Used only when on disk, in a Taggers folder beside the models (wd-vit-tagger-v3 put in D:\SD\Models\Taggers with the user's OK); nothing is downloaded. Tried live on both hosts on a café picture: cup, mug, steam, sweater, window, elbows on table, from side; 0.2 s a picture after the first | done | core |
| Dropping a picture on the words to take its tags | next | page |
| What a picture file says about how it was made, without taking it in | later | page |
| Finishing a folder of pictures: `POST /finish/folder` {folder, how, prompt}, from the host's own machine only (the request names a path). Its pictures (png, jpg, webp, up to 64) are taken into the library as one sheet, each with what its file says of how it was made (`prompt` for one that says nothing), and finished in one job. Tried live on both hosts: two pictures made there read back their words, steps and seeds, a plain one took the given words, all three finished at 1.5x | done | core |
| Choosing the folder on the page | next | page |

## 7. Compose

| Item | Status | Layers |
|---|---|---|
| Style Grid's `{sg:…}` and `{sgd:…}` tokens in the words (`nyxxworks/wildcards.py`, taken from Style Grid's wildcards and deck): a card of a category drawn for each picture (the same for the same seed and picture), slices with names, `-name` and `name*`, a deck over a sheet with no card again before every one has come, nested tokens, the negative taking the card the prompt drew. A sheet with tokens is made a picture at a time; each picture keeps its words as drawn and the cards in `drawn`, its own words as written. Favourite cards: `/cards/favourite`, a `favourite` mark on every card found and `favourites=1` for them alone, kept in NyxxWorks' data. Tried live: on reForge `{sgd:lighting}` over the user's packs drew Candlelight, Soft Warm and Studio Three Point; on ComfyUI over a pack of three, each once, with its negative | done | core |
| Tokens and favourites on the page | next | page |

## 7a. What every setting means

Each choice on the page with a short plain-language line: what it does, when to use it, how its values differ.

| Item | Status | Layers |
|---|---|---|
| A catalog in the core (`nyxxworks/describe.py`), served with the options as `descriptions`: every setting of the page, the reference kinds, the sampling options, the Compare axes, and each value of the host's own lists (samplers, schedules, upscalers, detectors) under the host's own spelling. A sampler it does not name is described from the parts of its name (`a`, `SDE`, `CFG++`, `Turbo`, `RF`, `Comfy`, `Dy`); the rest say plainly that they are not described. On this install: reForge 58 of 79 samplers, 15 of 25 schedules, every upscaler and detector; ComfyUI 33 of 45 samplers and all the rest | done | core |
| Showing them on the page: a line under a field, a hint per value of a list, the Letter station's controls | next | page |
| Measured lines in place of "not measured here": sheets on one seed on reForge with nyx_v2 for all 79 samplers (cost per step against Euler, change from 20 to 30 steps, what came out), the 25 schedules (DPM++ 2M at 10 and 40 steps) and the 7 upscalers (a 1.5x finish at 0.4); each value's line under "measured", the setup under "measuredOn". Found on the way, both faults of reForge itself (its own API fails the same): DPM2 stops with an error on the Comfy sampling backend, and the bf16 DAT upscalers (4x-UltraSharpV2, JaNai DAT2) stop with a dtype error. Still not measured: Dy/SMEA at large sizes, and ComfyUI's own samplers | done | core |
| Lines for the Fix and Letter tools' own choices, served under `descriptions.tools`: Anatomy's guide kinds and hand and foot poses, Text Fix's search modes and materials, Letter's moods, fills and area kinds; a test holds them to the tools' own lists | done | core |

## 8. What ComfyUI has that the A1111 family gets too

reForge samples through a copy of ComfyUI's own backend (`ldm_patched`), and that copy carries most of ComfyUI's sampling nodes (`ldm_patched/contrib`, the counterpart of `comfy_extras`). So what NyxxWorks builds on those parts is written once and works on both hosts; only the module it is read from differs.

| What | Status | Layers |
|---|---|---|
| A LoRA's strength changing over the steps: `<lora:NAME:0@0,1@0.5>` in the words, WEIGHT@WHEN as sd-webui-loractl writes it (WHEN a share of the steps, above 1 a step's number), in a straight line between the points (`nyxxworks/lora_steps.py`). Not through conditioning hooks: reForge's A1111 pipeline has none. The model's part is added by forward hooks at each step's weight, as a region's LoRA is; the text encoder gets the LoRA at its highest weight (`<lora:NAME:TE:0>` for the A1111 family's own loader). The step comes from the run's `sample_sigmas`, else the host's own count. Refused with a list that cannot be read and in a region's words. Tried live on both hosts with a character LoRA on one seed: on only from 50% of the steps the picture is the one without it, on only until 40% it is the one with it all the way: what such a LoRA changes is settled early | done | core, host glue |
| Masks and areas on conditionings, and latent compositing: not done, the regions of section 1 cover it (several words for parts of the frame, measured against Regional Prompter, with a region's LoRA). Both hosts' samplers take a mask or an area on a conditioning (`get_area_and_mult`), but reForge's bridge from the A1111 conditioning (`modules_forge/forge_sampler.py`) makes one conditioning without one, so it would mean replacing that bridge for a second way of doing the same | dropped | — |
| Two stages on one schedule: a sheet's pass goes on with a second checkpoint from a share of its steps, `"switch": {"model", "at"}` (0.1 to 0.9), as the A1111 family's refiner. reForge: its own refiner (`p.refiner_checkpoint`, checked in the infotext); ComfyUI: two sample_custom calls on KSampler's own schedule, the first left with its noise, the second with none added and the words encoded by the second checkpoint's own text encoder. Refused with regions, sampling options, a mix, a LoRA over the steps and references, which are on the first checkpoint only; on ComfyUI also with diffusion transformers and the node schedules. Tried live with nyx_v2 then nyx_v1 on one seed: from half the steps the picture keeps nyx_v2's layout and clothes and takes nyx_v1's face; from 80% little changes | done | core, host glue |
| The second checkpoint of a sheet on the page | next | page |
| Guiders of their own: Perp-Neg, APG and TCFG are among the sampling options already; the others (dual CFG) are for instruct-edit models | done | — |
| Mixing a second checkpoint into the model for one pass, nothing saved: `"mix": {"model", "ratio"}` in the request (the second one's share, 0.05 to 0.95), kept with the picture so its finish mixes the same. ComfyUI's ModelMergeSimple on both hosts (reForge's copy in `ldm_patched/contrib`); the second checkpoint is loaded on its own, its model part only, and kept for the next pass. The text encoder stays the loaded checkpoint's. Tried live with nyx_v2 + nyx_v1 on one seed: at 0.95 the picture is nearly nyx_v1's, at 0.5 one between; about 5 s more a pass | done | core, host glue |
| The checkpoint mix on the page | next | page |
| LoRAs into a checkpoint for one pass: the LoRA tags in the words do it already | done | — |
| Soft-edged inpainting (differential diffusion): in Repaint, see section 5 | done | host glue |

Not carried over: the diffusion-transformer families (Anima, FLUX.2, Z-Image) and the video models. The A1111 family cannot load them; in NyxxWorks they work on ComfyUI.
