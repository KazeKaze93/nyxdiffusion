# Sources

NyxDiffusion takes code from the author's other tools by copying it. The original repositories are not changed and are not dependencies. This file says what came from where, so that a fix made there can be carried over by hand.

| Here | Taken from | Commit | What was changed |
|---|---|---|---|
| `LICENSE` | [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix) | `13a704d` | nothing |
| `ui/package.json`, `ui/package-lock.json`, `ui/vite.config.ts`, `ui/tailwind.config.js`, `ui/postcss.config.js`, `ui/tsconfig*.json`, `ui/index.html` | sd-anatomy-fix, `ui/` | `13a704d` | the package name, the page title, the dev proxy |
| `ui/src/index.css`, `ui/src/lib/utils.ts`, `ui/src/main.tsx`, `ui/src/components/ui/button.tsx` | sd-anatomy-fix, `ui/src/` | `13a704d` | nothing: the color tokens and the button are the shared base of the page |
| `nyxdiffusion/web.py`: `ui_html()` and the shape of `register()` | sd-anatomy-fix, `anatomy_fix/web.py` | `13a704d` | rewritten around the library and the queue |
| `scripts/nyxdiffusion_script.py`: the model pass under the host's queue lock with a script runner of its own | sd-anatomy-fix, `scripts/anatomy_fix_script.py` | `13a704d` | text to image instead of inpainting |

## The Fix station: anatomy

From [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix), commit `13a704d`.

| Here | Taken from | What was changed |
|---|---|---|
| `nyxdiffusion/tools/anatomy/*.py` (15 files) | `anatomy_fix/*.py` | nothing: the files are the same byte for byte. The tool's address and settings file are set from outside, in `nyxdiffusion/web.py`, `attach_anatomy()` |
| `scripts/nyxdiffusion_script.py`: `AnatomyHost` | `scripts/anatomy_fix_script.py`: `WebUIHost` | the imports; `save()` and the Gradio parts of the script are left out |
| `nyxdiffusion/comfy.py`: `_masked()`, `_control()`, `_differential()`, `UNION_TYPES` | `comfy_nodes.py`: `Pass`, `_union()`, `_differential()` | one pass for all three tools of Fix: it loads the checkpoint and the ControlNet itself instead of taking them from a workflow, tells a union ControlNet by the model instead of by a switch, takes the blur from the caller, can make the guide from the edges of the square (the text tool), and runs the share of the steps its strength is |
| `ui/src/stations/fix/store.ts`, `types.ts`, `eyes.ts`, `components/Canvas.tsx`, `components/SidePanel.tsx` | `ui/src/` of the same names | the import paths: `@/store` became `@/stations/fix/store`, and so on; `components/SidePanel.tsx` also takes the page's wording, spelling and run button (see [The page's words and look](#the-pages-words-and-look)) |
| `ui/src/stations/fix/api.ts` | `ui/src/api.ts` | the address: `/anatomy_fix` became `/nyxdiffusion/anatomy` |
| `ui/src/stations/fix/components/Bars.tsx` | `ui/src/components/Bars.tsx` | the import paths; the top row holds only the tool's own controls (the view switch, clearing the marks, undoing the image): its name, the seed, undo and redo, `Keep` and closing are in the top bar of NyxDiffusion |
| `ui/src/stations/fix/bridge.ts` | `ui/src/bridge.ts` | rewritten: the same messages, sent by a call inside the page instead of to a page around an iframe |
| `ui/src/stations/fix/FixStation.tsx` | `ui/src/App.tsx` | the editor as a part of NyxDiffusion: opened from the tray, no file chooser, no drop of its own |
| `ui/src/components/ui/controls.tsx` | `ui/src/components/ui/controls.tsx` | `Section` draws the page's section heading, `SectionHead`, which Adjust and Letter use too (see [The page's words and look](#the-pages-words-and-look)) |

Not taken: the ComfyUI node and its page script, the tests of the tool (they import it by its own name), `dev/`.

## The Fix station: text

From [sd-text-fix](https://github.com/KazeKaze93/sd-text-fix), commit `f14bbaf`; `text_fix/core.py` from `46cc2b8` (the fix of `034c56c`: a click on heavy lettering finds the letters, not the gaps inside them).

| Here | Taken from | What was changed |
|---|---|---|
| `nyxdiffusion/tools/textfix/*.py` (5 files) | `text_fix/*.py` | nothing: the files are the same byte for byte. The tool's address, its settings and presets files and its fonts folder are set from outside, in `nyxdiffusion/web.py`, `attach_textfix()` |
| `fonts/` (the bundled fonts with their licenses, and `README.txt`) | `fonts/` | nothing |
| `scripts/nyxdiffusion_script.py`: `TextHost` | `scripts/text_fix_script.py`: `WebUIHost` | the imports; `save()`, the folder mode and the Gradio parts of the script are left out |
| `ui/src/stations/text/store.ts`, `types.ts`, `fonts.ts`, `components/Canvas.tsx`, `components/SidePanel.tsx` | `ui/src/` of the same names | the import paths; `components/Canvas.tsx` and `components/SidePanel.tsx` also take the page's wording, spelling and run button (see [The page's words and look](#the-pages-words-and-look)) |
| `ui/src/stations/text/api.ts` | `ui/src/api.ts` | the address: `/text_fix` became `/nyxdiffusion/text` |
| `ui/src/stations/text/components/TopBar.tsx` | `ui/src/components/TopBar.tsx` | the import paths; no opening of a file or a folder, no `Save`, no sending to img2img or inpaint; the row holds only the tool's own controls: its name, the step back, `Keep` and closing are in the top bar of NyxDiffusion, on every host |
| `ui/src/stations/text/bridge.ts` | `ui/src/bridge.ts` | rewritten, as for the anatomy tool |
| `ui/src/stations/text/TextStation.tsx` | `ui/src/App.tsx` | the editor as a part of NyxDiffusion: opened from the tray, no file chooser, no drop or paste of its own, always dark |
| `ui/src/components/ui/controls.tsx` | `ui/src/components/ui/controls.tsx` | nothing. It replaces the copy from sd-anatomy-fix: the two differ only in that this one lets a `Select` have a placeholder |

Not taken: the whole-folder mode with its page (`components/Batch.tsx`), the ComfyUI nodes and their page script, `docs/`.

The detector's models are kept where sd-text-fix keeps them, `text_fix` in the host's models folder, so they are downloaded once for both.

## The Letter station

From [sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering), commit `43d0d15` (version 1.11.2, with comic pages). The first copy was `4a2effc` (1.10.0).

| Here | Taken from | What was changed |
|---|---|---|
| `nyxdiffusion/tools/lettering/*.py` (10 files, `page.py` among them) | `comic_lettering/*.py` | nothing: the files are the same byte for byte. The tool's settings file and its fonts folder are set from outside, in `nyxdiffusion/web.py`, `attach_lettering()` |
| `nyxdiffusion/web.py`: the routes in `lettering_routes()` | `comic_lettering/web.py`: `register()` | written anew under `/nyxdiffusion/letter`, each answered by the tool's own function. The tool's `register()` has its address written into it, so it is not called. No `/ui`, `/save`, `/session/last`. For comic pages: the page's "outputs" are `letter/` of the data folder; its list of recent outputs is answered by NyxDiffusion with the tray (`Works.page_pictures()`), and only the library's files are opened from it; `/letter/page/keep` is NyxDiffusion's own (`Works.answer_keep_page()`); spec files are read only from the host's machine |
| `fonts/bundled/` (13 more fonts with their licenses) | `fonts/bundled/` | nothing. The 16 fonts both tools ship are the same files |
| `ui/src/stations/letter/geometry.ts`, `lines.ts`, `regionKinds.ts`, `assetStyles.ts`, `pageLayout.ts`, `components/*.tsx` (7 files but `PageSection.tsx`) | `ui/src/` of the same names | nothing, but for `components/controls.tsx`, `components/SidePanel.tsx` and `components/PagePanels.tsx`, which take the page's spelling and section look (see [The page's words and look](#the-pages-words-and-look)) |
| `ui/src/stations/letter/store.ts`, `components/PageSection.tsx`, `types.ts` | `ui/src/` of the same names | the names the page is kept under in the browser (`comic-lettering:page` and `comic-lettering:spec-folder` became `nyxdiffusion.letter:page` and `nyxdiffusion.letter:spec-folder`), so a page of an installed sd-comic-lettering on the same host is not taken for NyxDiffusion's own; in `PageSection.tsx` also the line that says where a page is saved. For a comic page made from the tray (handoff 16): in `store.ts` the actions `requestPage`, `startPage` (the dialog's pictures into a layout, one recorded change), `freeNumber` (Keep takes the next free number of the project) and the `savedAs` and `pending` state; `openSaved` and `openPage` can keep the page history (`undoable`); `exportPage` answers whether it saved; a step of the history keeps `savedAs`, and taking back a page opened or started over another gives back that one's place (project and number). A page started or opened from the tray starts with empty Bubbles, Caption and Sound effects fields; the words Letter held go into that step, for Undo. In `PageSection.tsx`: `TemplateIcon` is exported (the dialog draws the layouts with it); `Recent outputs` is `In work`, open from the start, its pictures titled by their name and numbered with the panel they are in (by path, or by name for a saved page opened again, whose panels hold copies); `Saved pages` speaks of Keep instead of Save. In `types.ts`: `RecentImage` has the picture's `id` in the tray |
| `ui/src/stations/letter/api.ts` | `ui/src/api.ts` | the address: `/comic_lettering` became `/nyxdiffusion/letter` |
| `ui/src/stations/letter/bridge.ts` | `ui/src/bridge.ts` | rewritten, as for the tools of Fix |
| `ui/src/stations/letter/LetterStation.tsx` | `ui/src/App.tsx` | the editor as a part of NyxDiffusion: opened from the tray; in the top bar the name, no automatic mode, `To gallery` is `Keep`; the choice of source is `Picture` / `Comic page`; on a page `Keep` saves the page (as the tool's `Save` did) and then puts it into the tray, so that it opens again as a page; there is no `Save` button; a page asked for from the tray (`Make a comic page…`, `Open the page`) is opened once the editor is ready, and the picture sent with it does not load its own words first; the words kept per picture in the browser are written only on `Picture`; a dropped file is taken into the library instead of opened |
| `ui/tailwind.config.js`: the `cl-*` colors; `ui/src/index.css`: `.cl-swatch`, `.cl-checker` | `ui/tailwind.config.js`, `ui/src/index.css` | the editor's color names point at the colors of NyxDiffusion instead of its own palette |

Not taken: the host script with the automatic lettering of new images and the saving to the host's folders, the ComfyUI node and its page script, the tests of the tool (pytest tests that import it by its own name; they are run against the copy when it is updated).

## The page's words and look

Since handoff 29 the editors of Anatomy, Text and Letter are no longer copies of their sources in what they show. They take the page's words, its British spelling and its section look, so a fix carried over from a source repository has to be merged by hand in these files:

| File | What differs from the source |
|---|---|
| `ui/src/components/ui/controls.tsx` | `Section` is drawn with the page's `SectionHead` (sentence case, 13 px semibold, the chevron on the left), the heading Adjust uses; the `Collapsible` look is gone |
| `ui/src/stations/fix/components/SidePanel.tsx` | `Model pass` is `Pass of the model`, `Guide (ControlNet)` is `Guide`, the `Prompt` field is `Words`; colour and centre spelt the British way; a space before every unit (`22 px`); the run button (`Fix · <n> variants`) moved out of the section to the bottom of the panel, with its reason under it |
| `ui/src/stations/fix/FixStation.tsx` | the top bar is told the picture's size too |
| `ui/src/stations/text/components/SidePanel.tsx` | `Model pass` is `Pass of the model`; the `Prompt` field is `Words`, `Negative prompt` is `Negative`; British spelling; the run button reads `Blend in · <n> variants`, 36 px high, with its reason under it |
| `ui/src/stations/text/components/Canvas.tsx` | the view `Compare` is `Side by side` (Compare is a station of the page) |
| `ui/src/stations/text/TextStation.tsx` | the status bar no longer shows the name and size: the picture's seed and size are in the top bar |
| `ui/src/stations/letter/components/controls.tsx` | `Section` is drawn with the page's `SectionHead`; a value such as `gray` is shown as `grey`, while the value itself stays |
| `ui/src/stations/letter/components/SidePanel.tsx`, `components/PageSection.tsx` | British spelling in labels and hints (`Outline colour`, `Grey message`, `Page background colour`) |
| `ui/src/stations/letter/components/PagePanels.tsx`, `components/PageSection.tsx` | scale is written `×1.05` |
| `ui/src/stations/letter/LetterStation.tsx` | the top bar is told the picture's size, or the page's on a comic page |

Identifiers, settings keys and the values the cores take (`bubble_colors`, `gray`, `center`) are unchanged.

## The Compose station

From [sd-webui-style-organizer](https://github.com/KazeKaze93/sd-webui-style-organizer) (Style Grid), commit `e02f2a1` (version 5.6.0).

| Here | Taken from | What was changed |
|---|---|---|
| `nyxdiffusion/tools/stylegrid/prompt_ops.py` | `stylegrid/prompt_ops.py` | nothing: the file is the same byte for byte |
| `nyxdiffusion/cards.py`: `read_pack()`, `_category()` | `stylegrid/csv_io.py`: `parse_styles_csv()`, `enrich_style()` | written anew by the same rules, for Python 3.9 and with no ties to the host: which cell is what, the header row, the category and the title read from the name |
| `nyxdiffusion/cards.py`: `Cards.compose()` | `scripts/style_grid.py`: `process()` and its helpers | written anew: the order of the parts, the cards' negatives after the user's, a negative tag dropped when the prompt has it |
| `scripts/nyxdiffusion_script.py`: `style_files()` | `stylegrid/config.py`: `get_all_styles_file_paths()` | the host's styles files and the CSVs in the host's folder; Style Grid's own `styles/` and `samples/` folders are not looked into |
| `nyxdiffusion/wildcards.py` | `stylegrid/wildcards.py` and `stylegrid/deck.py`, commit `aa42bec` | written for Python 3.9 (no dataclasses, no `X \| None`), the two files as one; the draws, the slices, the deck and its seams as they are; the pool is NyxDiffusion's cards by category |

Not taken: the rest of Style Grid (thumbnails, its favorites file, presets, editing and saving of styles, the LoRA scan, its LoRA and active-source pools for wildcards), its page and its host script. NyxDiffusion keeps favourite cards of its own. The packs themselves are not copied: they are read where they lie.

Rules for copies:

- A Python core is copied as a whole folder and not edited inside, so an update is a replacement of the folder.
- Everything copied lives under the name `nyxdiffusion`: package names, route prefixes, settings files and ComfyUI node names of the originals are not reused, so an installed original and NyxDiffusion do not collide.

## From other authors

| Here | Taken from | License | What was changed |
|---|---|---|---|
| `nyxdiffusion/cfg_fixes.py`: `rescale_cfg_patch()` | [ComfyUI](https://github.com/comfyanonymous/ComfyUI) by comfyanonymous, 0.48.1, `comfy_extras/nodes_model_advanced.py` (`RescaleCFG`) | GPL-3.0 | written as a function; the standard deviations over every dimension but the batch instead of (1, 2, 3); the flow check by the class name. The same output as the node, checked on eps and flow |
| `nyxdiffusion/cfg_fixes.py`: `dyn_scale()`, `dyn_thresh()`, `dyn_thresh_patch()`; `nyxdiffusion/LICENSE-cfg-fixes.txt` | [sd-dynamic-thresholding](https://github.com/mcmonkeyprojects/sd-dynamic-thresholding) by mcmonkey, `dynthres_core.py`, `dynthres_comfyui.py`, as on 2026-12-10 | MIT | one cond per picture; the experiment modes left out; `torch.quantile` over more than 16M values done with `kthvalue` |
| `nyxdiffusion/cfg_fixes.py`: `denoised_ranges()`, `auto_cfg_patch()`, `skimming_mask()`, `skimmed()`, `skimmed_patch()`; `nyxdiffusion/LICENSE-cfg-fixes.txt` | [ComfyUI-AutomaticCFG](https://github.com/Extraltodeus/ComfyUI-AutomaticCFG) (`nodes.py`: `simpleDynamicCFG`, `advancedDynamicCFG`'s rescaling) and [Skimmed_CFG](https://github.com/Extraltodeus/Skimmed_CFG) (`skimmed_CFG.py`: `CFG_Skimming_Single_Scale_Pre_CFG`) by Extraltodeus, as on 2026-12-10 | Apache-2.0 | see the changes listed in `LICENSE-cfg-fixes.txt` |
| `nyxdiffusion/sampling.py`: `detail_schedule()`, `detail_at()`, `detail_daemon_patch()`; `nyxdiffusion/LICENSE-detail-daemon.txt` | [sd-webui-detail-daemon](https://github.com/muerrilla/sd-webui-detail-daemon) by muerrilla (`scripts/detail_daemon.py`: `make_schedule`) and [ComfyUI-Detail-Daemon](https://github.com/Jonseed/ComfyUI-Detail-Daemon) by Jonseed (`detail_daemon_node.py`: `make_detail_daemon_schedule`, `get_dd_schedule`, `detail_daemon_sampler`, the node's settings), as on 2026-12-10 | MIT | rewritten in plain Python without numpy (the same values, checked against the original on 3000 settings); the sigma changed in a model function wrapper instead of a wrapped sampler, so it works on both hosts as a sampling option; the CFG is the pass's as NyxDiffusion knows it |
| `nyxdiffusion/tools/animaip/nodes.py`, `LICENSE` | [ComfyUI-Anima_IP-Adapter](https://github.com/LuciferTC9527/ComfyUI-Anima_IP-Adapter) by LuciferTC9527, `nodes.py`, commit `6b77cd0` | Apache-2.0 | nothing: the file is the same byte for byte. Its nodes are not registered in ComfyUI; `nyxdiffusion/comfy.py`, `_like_anima()`, calls the loader and the apply node itself, names the folder of the picture reader from outside and never asks for a download; `_unlike_anima()` takes the adapter's low-rank weights out of the loaded model again after each picture |
| `nyxdiffusion/comfy.py`: `_like()` | [ComfyUI_experiments](https://github.com/comfyanonymous/ComfyUI_experiments) by comfyanonymous, `reference_only.py` (`ReferenceOnlySimple`) | GPL-3.0 | several references instead of one; each followed for the share of the steps its weight is; the picture is the last of the batch and keeps the noise of its own seed; the reference is encoded here, cut to the shape of the request |
| `nyxdiffusion/guidance.py` | [ComfyUI](https://github.com/comfyanonymous/ComfyUI) by comfyanonymous, 0.47.0, `comfy_extras/nodes_pag.py`, `nodes_apg.py`, `nodes_tcfg.py`, `nodes_fresca.py`, `nodes_model_merging.py` (`ModelMergeSimple`) | GPL-3.0 | the sampling code unchanged, but APG's two norms, taken over every dimension but the batch and in float32 (ComfyUI's take the last three, leaving the channels of a five-dimensional latent out); each node written as an old-style node class (`FUNCTION`, the method takes the model and its settings and gives `(model,)`) instead of ComfyUI's schema nodes; APG keeps its running average in a dictionary instead of `nonlocal`. APG is used by every host; the others on reForge only where it has no node of that name: since it took in ComfyUI 0.47 it keeps some of ComfyUI's nodes (`modules_forge/nodes_frozen`) and leaves these out |
| `nyxdiffusion/preprocess/node_wrappers/` (`dwpose.py`, `depth_anything_v2.py`, `lineart_standard.py`, `lineart_anime.py`, `tile.py`), `utils.py`, `log.py`, `src/custom_controlnet_aux/` (`util.py`, `dwpose/`, `depth_anything_v2/`, `lineart_standard/`, `lineart_anime/`, `tile/`), `LICENSE.txt` | [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) by Fannovel16, as installed beside ComfyUI 0.47.0 on 2026-12-09 | Apache-2.0 (DWPose and Anime lineart: the licenses in their folders) | `util.py`: `custom_torch_download` and `custom_hf_download` raise when a model is not on disk instead of downloading it, with a note at the top of the file. Nothing else. Used by the own engine only: `nyxdiffusion/preprocess/__init__.py` registers the nodes whose models are on disk, under the pack's own names |
| The own engine's core (`Engine/comfyui` while developing, `core/` beside the installed program) | [ComfyUI](https://github.com/comfyanonymous/ComfyUI) by comfyanonymous, tag `v0.47.0`, commit `4ff9e84` (`app/core.json`) | GPL-3.0 | nothing: `app/scripts/core.mjs` copies the tag as released, without `.git`, `.github` and tests, and refuses a copy with changes of its own. `nyxdiffusion/engine.py` does at its start what ComfyUI's `main.py` does about the graphics card's memory and the log, and `ComfyHost(direct=True)` what `execution.py` does around a node |
| `uv/uv.exe` in the installed program (`app/uv`, fetched at build), `app/uv-licenses/` | [uv](https://github.com/astral-sh/uv) by Astral, release `0.12.5` (`app/uv.json`, sha256 checked) | MIT or Apache-2.0 | nothing: the release's `uv.exe` as published; its two license files taken from the repository at that tag |
| `nyxdiffusion/reforge_samplers.py`: the functions below its line | [stable-diffusion-webui-reForge](https://github.com/Panchovix/stable-diffusion-webui-reForge) by Panchovix, commit `4919fb4b` (2026-12-06): `modules_forge/samplers_extra.py`, `modules/sd_samplers_kdiffusion_smea.py`, `modules/sd_samplers_extra.py`, `modules_forge/schedulers_extra.py` | AGPL-3.0 | the SMEA module's settings read from a table of reForge's defaults; its `Rescaler` written anew for ComfyUI's sampler; Restart takes `get_sigmas_karras` from the core |
| `nyxdiffusion/prompt_syntax.py`: `parse_attention`, `chunks` and the "Original" emphasis of `_Emphasis` | [stable-diffusion-webui-reForge](https://github.com/Panchovix/stable-diffusion-webui-reForge) by Panchovix, commit `596038a1` (2026-12-09): `modules/prompt_parser.py` (`parse_prompt_attention`, with its `(word:xN)` repeat), `modules/sd_hijack_clip.py` (`tokenize_line`), `modules/sd_emphasis.py` (`EmphasisOriginal`), all from AUTOMATIC1111's stable-diffusion-webui | AGPL-3.0 | the editing grammar written by hand from its lark grammar (no lark); the chunks made of plain token lists with no textual inversion; the emphasis put on ComfyUI's CLIP encoders, with the batch's mean over a schedule's texts kept |
| `nyxdiffusion/prompt_syntax.py`: NegPiP (`NEGATIVE_WEIGHT`, `_negpip_rows`, `_side_by_side`, `negpip_attn2`) | [sd-webui-negpip](https://github.com/hako-mikan/sd-webui-negpip) by hako-mikan, commit `97140e4` (2026-10-25): `scripts/negpip.py`; the keys and values side by side from [ComfyUI-ppm](https://github.com/pamparamm/ComfyUI-ppm) by pamparamm, commit `b273ad4` (2026-11-28): `src/negpip/unet_negpip.py` | AGPL-3.0 | the tags taken out and encoded as sd-webui-negpip does, put on ComfyUI's cross-attention with ppm's rows side by side instead of a hooked forward; SD 1.x and SDXL only |
| `nyxdiffusion/prompt_syntax.py`: Cutoff (`_cutoff_parts`, `_token_parts`, `_with_cutoff`) | [sd-webui-cutoff](https://github.com/hnmr293/sd-webui-cutoff) by hnmr293, commit `33f102c` (2023-11-14): `scripts/cutoff.py`, `scripts/cutofflib/embedding.py` | MIT | the parts between commas, the "_" padding and the lerp as there; put on the A1111-family encoding of NyxDiffusion's engine instead of a hook on the text encoder; the targets are the colour words found in the words, not typed; SLerp left out |
| `nyxdiffusion/wildcards.py`: `expand()` and the functions above it to the line of variants | [dynamicprompts](https://github.com/adieyal/dynamicprompts) by Adi Eyal and others, commit `2750abb` (2026-11-20): `docs/SYNTAX.md`, its random sampler | MIT | written anew from the syntax as documented, not from its parser: variants, weights, counts and ranges, joiners, .txt lists with folders, globs and nesting; variables, templates and YAML/JSON lists left out; a list no file has stays as written; Style Grid's `{sg:…}` tokens are left for `resolve()` |
| `nyxdiffusion/tag_list.py`: `read_list()` | [a1111-sd-webui-tagcomplete](https://github.com/DominikDoom/a1111-sd-webui-tagcomplete) by DominikDoom: the format of its tag lists (`tags/danbooru.csv`) | MIT | only the file format is read (name, category, count, aliases); no code or list is taken, the lists are the user's own |
| `nyxdiffusion/tipo.py`: `prompt_of()`, `parsed()`, the sampling settings | [KGen](https://github.com/KohakuBlueleaf/KGen) by KBlueLeaf (`tipo-kgen` 0.3.1, `executor/tipo.py`, `metainfo.py`) and [z-tipo-extension](https://github.com/KohakuBlueleaf/z-tipo-extension) | Apache-2.0 | written anew from the format the models were taught: the meta and target lines, the task tokens, the line parser; the user's words are kept and TIPO's tags or sentences put after them, not KGen's formats; tags sorted by NyxDiffusion's own tag lists, not KGen's |
| `nyxdiffusion/pieces.py` | [SentencePiece](https://github.com/google/sentencepiece) by Google: its model file and its BPE with byte fallback | Apache-2.0 | written anew in plain Python, checked id for id against sentencepiece on TIPO's tokenizer |
| `nyxdiffusion/fill.py` | [LaMa](https://github.com/advimman/lama) by Samsung AI (Suvorov et al.), as [lama-cleaner](https://github.com/Sanster/lama-cleaner) runs its TorchScript `big-lama.pt` and [comfyui-inpaint-nodes](https://github.com/Acly/comfyui-inpaint-nodes) keeps it in `models/inpaint` | Apache-2.0 | no code taken: the model file is the user's, called with the picture and the hole as lama-cleaner does; the crop, the size, the soft paste and the light pass after it are NyxDiffusion's own |
| `nyxdiffusion/segment.py` | [Segment Anything](https://github.com/facebookresearch/segment-anything) and [SAM 2](https://github.com/facebookresearch/sam2) by Meta AI (Kirillov et al., Ravi et al.), run with [transformers](https://github.com/huggingface/transformers)' `SamModel` / `Sam2Model` | Apache-2.0 | no code taken: the model folder is the user's, in the layout Meta publishes on Hugging Face (`facebook/sam2.1-hiera-small`); keeping each picture's embedding, joining detector masks and the round trip of the mask are NyxDiffusion's own |
