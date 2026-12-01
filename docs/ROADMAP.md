# Roadmap

What NyxxWorks is to get next, in rough order. Everything is NyxxWorks' own code on both hosts (the A1111 family and ComfyUI): no other extension is needed at run time, and none of the host's modules is replaced; where the model is changed, it is through the patches the hosts' shared `ModelPatcher` offers, on a clone for one pass.

Status: **done** (on `main`), **built** (on a branch, not merged yet), **next**, **planned**, **later**. Each item names the layers it touches: core (`nyxxworks/`), host glue (`scripts/nyxxworks_script.py`, `nyxxworks/comfy.py`), page (`ui/`). Page work starts from a design handoff.

## 1. Regions: several characters in one frame

Parts of the frame follow words of their own, in place of the Regional Prompter extension and free of its known faults: regions found by counting 75-token chunks (a long region shifting into the next), attributes leaking across a hard cut, one negative for everyone, faces detailed with the whole prompt, breakage with host updates.

| Item | Status | Layers |
|---|---|---|
| Core: each region encoded on its own; one masked cross-attention per layer with a soft border; per-region negatives (`nyxxworks/regions.py`) | built | core |
| A sheet's pass with regions on the A1111 family, through a script of NyxxWorks' own | built | host glue |
| The same on ComfyUI | built | host glue |
| Finishing (the hires pass) keeps the regions | built | host glue |
| Details: each face or hand found gets the words of the region it is in | built | core |
| Regions together with a pose reference (not with a character or style reference, which use the same attention) | built, not tried live | host glue |
| Measured: two characters side by side and hugging, 8 of 8 frames right, against 3–6 of 8 with one prompt | done | — |
| Regions on Compose: split presets, a brush, regions from a pose; cards and words per region | next | page |
| Diffusion transformers (Anima, FLUX.2 Klein, Z-Image): their attention is shared by text and picture, so each family needs its own mask; today they say plainly that regions do not work on them | next | core, host glue |
| A LoRA for one region only, through the conditioning hooks both hosts have (`create_hook_lora`, `set_hooks_for_conditioning`) | planned | core, host glue |
| A check after a sheet that every region has its character, marked on the tile | planned | core, page |
| Regions in the Fix station's repaint (a spot inside a region starts from its words) | planned | core, page |
| More measurement: back views, a man and a woman, a character LoRA, side by side with Regional Prompter on the same seeds | next | — |

## 2. Models: cards for checkpoints, LoRAs and embeddings

The host shows models as tabs of cards under the prompt; NyxxWorks today has a checkpoint list and a LoRA name field.

| Item | Status | Layers |
|---|---|---|
| An index of checkpoints, LoRAs and embeddings: preview, the sidecar `.json` the host and Civitai tools write, header tags, folder, date | planned | core |
| NyxxWorks' own notes beside them (favourites, preferred weight, chosen trigger words, per-model defaults); the host's files only read | planned | core |
| A models drawer on Compose: folders, search over names, triggers and descriptions, sort by recent, used or picked, favourites, models of another base hidden | planned | page |
| A LoRA in the request as a chip with a weight and trigger words as check boxes | planned | page |
| Per-checkpoint defaults (steps, CFG, sampler, size, finishing) | planned | core, page |
| LoRA weight as an axis of Compare | planned | core, page |

## 3. Civitai

The Civitai Browser+ extension is archived; NyxxWorks gets the same and more, on both hosts.

| Item | Status | Layers |
|---|---|---|
| Search and browse (type, base model, sort, period, tags, creators, a pasted link) with paging that always ends | planned | core, page |
| A model's page: versions, files, trigger words, example pictures and their settings ("use these settings" into a sheet or a recipe) | planned | core, page |
| A download queue in the job style: progress, cancel, a `.part` file renamed when whole, the hash checked, never overwriting a file, safe file names | planned | core |
| Downloads into the host's own folders, with a preview and a sidecar `.json` the host's cards read | planned | core |
| Installed models looked up by hash in batches; a list of updates | planned | core |
| The API key from an environment variable or the data folder, sent only as a header, never shown whole, never in a URL, a log or a picture | planned | core, page |
| Posting a picture as a draft through Civitai's own MCP endpoint (the public REST API has no upload), shown and confirmed before anything is sent | later | core, page |

## 4. Control and references

| Item | Status | Layers |
|---|---|---|
| More reference kinds: lines, depth, edges, tile (one union ControlNet model when it is on disk) | planned | core, host glue, page |
| A preview of what the model sees from a reference | planned | core, page |
| How long a reference holds (until a share of the steps) and how much it leads (prompt, balanced, picture) | planned | host glue, page |
| References kept in finishing, as an option | planned | host glue |

## 5. Sampling options

Options of the host's own extensions, applied by NyxxWorks itself as model patches, so they work in its passes and on both hosts.

| Item | Status | Layers |
|---|---|---|
| HyperTile | next | host glue, page |
| FreeU, APG, SAG (also as axes of Compare) | planned | host glue, page |
| A tiled finish for large sizes, and a tiled VAE above a size | planned | host glue |
| Soft inpainting and an inpainting model in Repaint | planned | host glue |

## 6. Picture tools

| Item | Status | Layers |
|---|---|---|
| Redraw a whole picture with new words and a strength (image to image) | planned | core, host glue, page |
| Enlarge only, with no pass of the model | planned | host glue, page |
| Colour hints in Repaint; extending the canvas | planned | core, page |
| Tags read off a dropped picture (a booru tagger) into the words | planned | core, page |
| What a picture file says about how it was made, without taking it in | later | page |
| Finishing a folder of pictures | later | core, page |

## 7. Compose

| Item | Status | Layers |
|---|---|---|
| Style Grid's `{sg:…}` tokens and favourite cards | planned | core, page |
