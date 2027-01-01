# Reference pictures in full

What a reference picture is and how it is used is in the [README](../README.md#reference-images). This page says, for each model, with what a reference is followed, which files that needs, and what came of trying it.

Nothing is downloaded by itself: every model named here has to be on disk. Some, those of Krea 2 among them, can be installed from `Settings › Optional models`; the others you put there yourself. What the model cannot do is not offered, and the page says with what each reference is followed.

## SD and SDXL checkpoints

| Followed for | How | Needs |
|---|---|---|
| Pose | The skeleton of the reference, read by the DWPose node, handed to a ControlNet model with `openpose` in its name | DWPose's model files in `Engine/preprocessors` (NyxDiffusion's copy of the DWPose of `comfyui_controlnet_aux`; the first start copies them from a ComfyUI that has them) and such a model |
| Character | The reference goes through the model beside the picture being made, and the picture may look at it in every self-attention layer: the "reference only" of the A1111 family | Nothing |
| Style | Not offered: it cannot be told apart from what is in the picture | |

Things to know, from trying it with an SDXL checkpoint and `OpenPoseXL2`:

- A pose is followed when the words leave room for it. A full-body reference with words that draw a close view from behind lost to the words, also at a weight of 1.6; with `full body` added, the same reference was followed exactly.
- The DWPose node finds the person before it reads the pose, and its finder was taught on photographs: it missed a plainly drawn figure standing whole in the picture. When it finds no one, the whole picture is taken for the figure, and the skeleton is used when enough of the body is read for sure. When that fails too, the job stops and says so, instead of making a picture that follows nothing.
- The weight of a character reference is the share of the steps it is followed for: 0.5 is the first half, 1 and above all of them. At 0.5 the hair came over paler, the dress still did.
- Pose and character together work: the pose of one picture, the one in another.
- A character reference makes a picture take about twice as long, and each further one adds as much.
- Face was tried as a square cut out around the face, handed to the same Character way, and is not offered. With a drawn SDXL checkpoint 30 of 40 pictures were the same character by the CCIP measure, against 45 of 48 with the whole picture. The cut also hands over its framing: heads were cut off at the edge.

## Anima models

| Followed for | How | Needs |
|---|---|---|
| Pose | The outlines of the reference (its edges), handed to Anima's control patch | `anima-lllite-any...` in `model_patches`. The newest by name is taken |
| Character | The reference is read by SigLIP2 and handed to Anima's IP-Adapter. One reference picture | `ip_adapter-Character_Reference...` in `ipadapter`, and the folder `siglip2-base-patch16-512` (the files `config.json`, `preprocessor_config.json` and `model.safetensors` of `google/siglip2-base-patch16-512`) in `clip_vision` |
| Style | Not offered | |

Things to know, from trying it with `anima-base-v1.0`:

- A pose follows the outlines of the reference, not a skeleton: given a skeleton, the patch draws the sticks. So the outline of the whole figure comes over, its hair and clothes too; a lower weight leaves the model more room.
- The one in a character reference came over with hair, eyes and clothes at weights from 0.6 to 1.3, alone and together with a pose reference.
- The adapter writes its own weights into the loaded model. NyxDiffusion takes them out again after each picture: a picture made without a reference afterwards was the same as before.
- The adapter is by LuciferTC; its nodes are a part of NyxDiffusion, copied unchanged, see [SOURCES.md](../SOURCES.md).
- Both parts were made for Anima as it was published, a model of 28 blocks. A model trained further from it can have more (`oneObsession_anima29BV1` has 40): it ignored the control patch, and the adapter turned its picture into a flat color. So a model whose file has another number of blocks is offered no references.
- LoRAs are another matter. The 40 blocks of a 2.9B model are the 28 in their order with new ones at 2, 5, 8, 11, 14, 17, 21, 24, 27, 30, 33 and 36, each made as a copy of the one before it: compared weight by weight on two such models, the old ones differ from Anima's by 1 to 2 %, the next nearest block by 90 % and more. So a LoRA for 28 blocks gets the numbers its blocks have there (`nyxdiffusion/anima_blocks.py`).
- Face was tried here too, as a square cut out around the face, and is not offered: it did no better than the whole picture. Both gave the same character in all 24 pictures of 3 drawn ones (CCIP). A photographed person is drawn anew by both: 2 of 24 pictures were over the line of AuraFace with the cut, none with the whole picture.

## FLUX.2 Klein

| Followed for | How | Needs |
|---|---|---|
| Character | The model reads the whole reference beside the picture being made (ComfyUI's ReferenceLatent), and a sentence is added to the prompt: `The person is the one in the reference image.` | Nothing |
| Face | The same, with a square cut out around the face | A face detector to find it; with none, or no face found, the whole picture can be taken |
| Pose, Style | Not offered | |

There is no weight: the model reads the reference in every step.

From trying Face with `flux-2-klein-4b`, on 6 photographed and 3 drawn people who do not exist, 4 scenes (close, half figure, whole figure, watercolor), 2 seeds:

- Likeness was over the line in all 72 pictures: the drawn ones by CCIP (0.11 at most, 0.178 is the line), the photographs by AuraFace (0.35 to 0.79; 0.31 is reached by 1 in 100 pairs of different people). Character did as well where it was tried.
- The hair comes with the face. So do the clothes at the edge of the cut, when the prompt names none: `wearing a bright red raincoat` gave the raincoat in all 24 pictures tried.
- The dark skin of two drawn characters came out lighter, and the measure does not see it. Named in the prompt (`with dark brown skin`) it stayed dark in all 8 pictures tried, against none of 8 without the words; in one the hair turned dark too. The page says so beside the reference.
- With one person in the reference, Face and Character differ little. Face is for a reference with several people, or with a scene that must not come over.

## FLUX.3 Klein

Character and Face as with FLUX.2 Klein, no weight, for the usual model and the base. Tried with the int8 file on an RTX 5080: a person of a reference in a new scene in 8 s, the face alone, and a pose and clothes taken from other pictures in Change, 9 to 14 s with one and two pictures (33 s on the base). Likeness was not measured as it was for FLUX.2 Klein.

A reference that was itself drawn from the noise the new picture starts from, as happens with a fixed seed, brings its place and pose back too; the program keeps the two apart for this family.

## New batch from the picked

Each picture of the new batch follows one of the picked pictures, in turn, as a Character reference, from 20% of the steps on. From trying it with a drawn SDXL checkpoint, Anima, FLUX.2 Klein 4B and Qwen-Image 2.1 Turbo, two prompts, two picked pictures, four pictures a batch:

- Followed from the first step, the batch was the picked pictures over again: the same pose and frame. With Klein and Qwen the layout was as good as a copy (0.98 likeness of the layout to the picked one).
- From 20% on the poses and the frames differed about as much as without references, and the character stayed nearer to the picked one. From 30% on the SDXL checkpoint began to lose the color of the hair.
- Two references in one picture were read by Qwen-Image 2.1 as two people. One in each picture gave one person in every picture. A batch that follows takes longer than a usual one.

## Ideogram 4.6

Character and Face, no weight, up to three pictures; the face alone too. A caption of the picture is written first by its text encoder, which sees the references. To give the person another thing to hold, say what it replaces: `reads a book instead of holding the mug`. In Change an edit took 11 to 17 s with the int8 file at 1024 on 16 GB.

## Z-Image, FLUX.1, Chroma, Qwen-Image, MOSS-Image, ERNIE-Image and Ideogram 4

No reference pictures. Z-Image, FLUX.1, Qwen-Image and MOSS-Image follow a picture through a ControlNet, see the [README](../README.md#controlnet).

## MiniMax H3 Image

Character and Face, no weight, read by its text encoder and by the model itself (MiniMaxH3ImageConditioning); up to three pictures, 11 to 17 s a picture at 1536 by 1024 on 16 GB. Tried on one photographed person who does not exist: the same face, hair and coat in a street, the face alone with other clothes on a stage. With two pictures in one prompt that did not say which is which, one was drawn over again and the other left out: say `Picture 1` and `Picture 2`.

It settles who is in the picture in its first steps of six: read from 20% of the steps on, a picture was not followed at all, from 10% on it was, in another pose. So a new batch from the picked follows them from 10% on here.

In Change the picture and up to two others are read the same way, at a short side of 1024 to 2048: a season changed around the same animal (8 s), and an animal of a second picture put into a person's arms (13 s).

## Qwen-Image 2.1

The same as FLUX.2 Klein in Generate: Character and Face, no weight. Tried with `qwen_image_2.1_turbo` (int8), 8 steps, on 3 photographed and 3 drawn people who do not exist: all 48 pictures of Face were over the line of likeness, and all 48 of Character (CCIP 0.07 at most; AuraFace 0.58 to 0.94). It kept the color of the skin, which Klein made lighter, and took 8 to 27 s a picture on 16 GB. The clothes at the edge of the cut come with the face when the prompt names none.

In Change (`POST /fix/instruct`) the picture and up to two other pictures of the library go to its text encoder (Qwen3-VL 8B), which sees them, and their latents are its references (TextEncodeQwenImage21): tried live with the int8 model on 16 GB, a person kept while the season changed (9 s), and put into the room of a second picture (12 s).

## Krea 2

| | With | Files, in `loras` |
|---|---|---|
| Pose | DWPose, or a pose set by hand | `krea2_turbo_openpose_controlnet` (thedeoxen, Apache-2.0) |
| Character, Face | The model's text encoder and a LoRA; no weight | `krea2_identity_edit_v2_r64` (conradlocke, not for commercial use) |

`Settings › Optional models` and the reference images' own page download both. Tried with `krea2_turbo_int8_convrot`, 8 steps, 896 by 1152, on 16 GB:

- Character: a photographed woman put from a cafe onto a railway platform kept her face, hair and glasses; the sweater and the book of the reference came along, though the prompt named a coat and a suitcase only. Face, tried once with a cut-out of the same face, brought her face, hair and glasses onto a beach without the sweater and the book; people with raised hands, not asked for, stood behind her.
- Pose: a pose set by hand and one read from a picture were both followed, at weights 1.0 and 0.8, in about 20 to 26 s with the change of LoRA. The skeleton is read apart from the picture drawn (`nyxdiffusion/krea_guide.py`), as the LoRA was taught; in one row with it, the picture broke into dark blots.
- A pose goes alone: with regions or with other references the job is refused and says so.

## Ming-Image

No reference pictures. Its own edit, which takes a layout of boxes written as JSON, is not offered.
