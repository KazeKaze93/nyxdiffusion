# Reference pictures in full

What a reference picture is and how it is used is in the [README](../README.md#reference-pictures). This page says, for each host and model, with what a reference is followed, which files that needs, and what came of trying it.

Nothing is downloaded by NyxDiffusion: every model named here has to be on disk already. What the host cannot do is not offered, and the page says with what each reference is followed.

## Forge and reForge, SD and SDXL checkpoints

| Followed for | How | Needs |
|---|---|---|
| Pose | The host's ControlNet: `dw_openpose_full` with a ControlNet model that has `openpose` in its name | Such a model |
| Character | `reference_only`, style fidelity 0.5 | Nothing |
| Style | An IP-Adapter model through the host's ControlNet, on the style layers only (the host's `Style` block weights) | The adapter and its image encoder, below. Without them: `reference_only`, style fidelity 1, which brings much of the picture along |

The adapter is picked from the host's ControlNet models (`models/ControlNet` and its subfolders) and used only when the encoder file of its preprocessor is on disk.

| Adapter | Encoder file in `models/ControlNetPreprocessor` | For |
|---|---|---|
| `NOOB-IPA-MARK1` (`noobIPAMARK1_mark1`) | `CLIP-ViT-bigG.safetensors` | Checkpoints of the NoobAI line. Taken first when it is there |
| `ip-adapter_sdxl` | `CLIP-ViT-bigG.safetensors` | Plain SDXL checkpoints |
| `ip-adapter_sdxl_vit-h`, `ip-adapter-plus_sdxl_vit-h` | `CLIP-ViT-H-14.safetensors` | Plain SDXL checkpoints |

Things to know, from trying it on reForge with an SDXL checkpoint:

- Without an IP-Adapter, character and style are two strengths of the same thing, and style brings the one in the picture along.
- The adapter has to fit the checkpoint. On a NoobAI-line checkpoint the standard adapters gave color casts and stripes instead of the style; on SDXL base they worked. NyxDiffusion cannot tell the line of a checkpoint, so with a NoobAI adapter in the folder it is used for every SDXL checkpoint: take it out of the folder to use a standard one.
- With `NOOB-IPA-MARK1` at weight 1 a neon night reference turned a daylight beach into dusk with pink light; at 0.6 the change was mild. The red of the reference's dress came over into the clothes both times. The linework did not visibly come over.
- Tried and not used: `Style IPAdapter for NoobAI-XL`, an adapter made for styles alone. It is trained to read the reference at 448 pixels a side, which no preprocessor of the host does; NyxDiffusion was given an encoder of its own for it, built from the host's classes. Read that way, on an ink drawing, a watercolor and a neon night scene, it brought the clothes and the things of the reference over, and neither its manner nor its palette. `NOOB-IPA-MARK1` on the style layers did better on all three, so it stays the way.
- A pose and a style reference together worked: the pose of one picture, the palette of another.
- A style and a character reference together: the style came over and the character did not (its hair and glasses were lost). Alone, the same character reference brought the hair over.
- On a second checkpoint of the same line the style came over the same way.
- A pose together with a character reference: in the one try made, the character came over and the pose did not.
- The host's `reference_adain` is not used: there it changed nothing at all.

## ComfyUI, SD and SDXL checkpoints

| Followed for | How | Needs |
|---|---|---|
| Pose | The skeleton of the reference, read by the DWPose node, handed to a ControlNet model with `openpose` in its name | The node pack `comfyui_controlnet_aux` and such a model. The node fetches its detector files the first time it is used, if it does not have them |
| Character | The reference goes through the model beside the picture being made, and the picture may look at it in every self-attention layer: the "reference only" of the A1111 family | Nothing |
| Style | Not offered: it cannot be told apart from what is in the picture here | |

Things to know, from trying it with an SDXL checkpoint and `OpenPoseXL2`:

- A pose is followed when the words leave room for it. A full-body reference with words that draw a close view from behind lost to the words, also at a weight of 1.6; with `full body` added, the same reference was followed exactly.
- The DWPose node finds the person before it reads the pose, and its finder was taught on photographs: it missed a plainly drawn figure standing whole in the picture. When it finds no one, the whole picture is taken for the figure, and the skeleton is used when enough of the body is read for sure. When that fails too, the job stops and says so, instead of making a picture that follows nothing.
- The weight of a character reference is the share of the steps it is followed for: 0.5 is the first half, 1 and above all of them. At 0.5 the hair came over paler, the dress still did.
- Pose and character together work: the pose of one picture, the one in another.
- A character reference makes a picture take about twice as long, and each further one adds as much.

## ComfyUI, Anima models

| Followed for | How | Needs |
|---|---|---|
| Pose | The outlines of the reference (its edges), handed to Anima's control patch | `anima-lllite-any...` in `model_patches`. The newest by name is taken |
| Character | The reference is read by SigLIP2 and handed to Anima's IP-Adapter. One reference picture | `ip_adapter-Character_Reference...` in `ipadapter`, and the folder `siglip2-base-patch16-512` (the files `config.json`, `preprocessor_config.json` and `model.safetensors` of `google/siglip2-base-patch16-512`) in `clip_vision` |
| Style | Not offered | |

Things to know, from trying it with `anima-base-v1.0`:

- A pose follows the outlines of the reference, not a skeleton: given a skeleton, the patch draws the sticks. So the outline of the whole figure comes over, its hair and clothes too; a lower weight leaves the model more room.
- The one in a character reference came over with hair, eyes and clothes at weights from 0.6 to 1.3, alone and together with a pose reference.
- The adapter writes its own weights into the loaded model. NyxDiffusion takes them out again after each picture: a picture made without a reference afterwards was the same as before.
- The adapter is by LuciferTC; its nodes are a part of NyxDiffusion, copied unchanged, see [SOURCES.md](../SOURCES.md). They are not registered as nodes in ComfyUI.
- Both parts were made for Anima as it was published, a model of 28 blocks. A model trained further from it can have more (`oneObsession_anima29BV1` has 40): it ignored the control patch, and the adapter turned its picture into a flat color. So a model whose file has another number of blocks is offered no references.

## ComfyUI, Z-Image and FLUX.2

No reference pictures.
