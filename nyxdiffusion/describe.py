"""What the choices of the page mean, in plain words: one line on what a setting or a value
does, and one on when to use it. The page shows these; both hosts get the same words.

Hosts name their samplers, schedules and upscalers in their own ways (reForge: "DPM++ 2M SDE",
ComfyUI: "dpmpp_2m_sde"), and reForge alone has 80 samplers. So a value is looked up by a
normalised name; a sampler the catalog does not name is described from the parts of its name
("SDE", "CFG++", "Turbo"...); anything else gets a plain "not described" line. Every entry says
where its words came from: "named", "parts" or "unknown".

What is "not measured here" is a property of the method or of what a model was trained for,
not something compared on this install. What was measured is in MEASURED: one line for a value
by its exact name, under "measured", taken from sheets on one seed (MEASURED_ON says how).
Plain Python, nothing of a host.
"""
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

Entry = Dict[str, str]


def _entry(summary, use="", source="named"):
    # type: (str, str, str) -> Entry
    made = {"summary": summary, "source": source}
    if use:
        made["use"] = use
    return made


# ------------------------------------------------------------ settings of the page

FIELDS = {
    "model": ("The model that draws: its look, what it knows and which words it understands.",
              "Change it for another style or subject; the form then takes that model's own defaults."),
    "lora": ("A small model that teaches a checkpoint a character, style or concept: <lora:name:weight> in the prompt.",
             "Weight 0.6 to 1.0 is usual; above 1 it distorts the picture, below 0.5 it has little effect."),
    "sampler": ("How the noise is turned into a picture, step by step.", ""),
    "scheduler": ("How the steps are spaced, from much noise to none.", ""),
    "steps": ("How many times the model goes over the picture.",
              "More steps add detail but take longer. Most samplers stop improving after about 30. Few-step models need 4 to 8."),
    "clipSkip": ("Which text encoder layer reads the prompt, counted from the last layer; 0 uses the model's default.",
                 "SD 1.5 anime models want 2. SDXL, Pony, Illustrious and NoobAI already read the layer before the last: "
                 "for them 1 and 2 change nothing, 3 and more read a deeper one, as in reForge."),
    "vae": ("What turns the finished latent into pixels, and a picture into a latent for Hires fix or inpaint.",
            "Most checkpoints have their own VAE: use that by default. Another VAE slightly changes colour and detail; "
            "it must match the model family (SDXL VAEs for SDXL, Pony, Illustrious, NoobAI)."),
    "cfg": ("How closely the picture follows the prompt.",
            "Low (3 to 5) is softer and more natural. High (7 to 10) follows the prompt more closely but may oversaturate colours. CFG++ needs about 1 to 2."),
    "shift": ("How long a flow model (Anima, Z-Image, FLUX.1, FLUX.3 Klein, Chroma, ERNIE-Image, Qwen-Image, Krea 2, MOSS-Image) stays on the large shapes before the details; empty uses the model's own.",
              "Higher spends more steps on composition and less on fine detail; lower the reverse. Most pictures need the model's own; "
              "try a little higher for large sizes."),
    "guidance": ("How closely FLUX.1 dev and Krea dev follow the prompt: the guidance they were distilled with, FluxGuidance in ComfyUI. Empty uses the model's own.",
                 "Leave CFG at 1 and change this instead: 2 to 3 for photos and softer light, 3.5 is usual, higher follows the words more closely and looks harder. "
                 "FLUX.1 schnell has none."),
    "asWritten": ("Off, the text encoder of Ideogram 4 first writes your prompt out as the detailed caption the model was trained on. On, the model gets your words as they are.",
                  "Leave it off for prompts in plain words or tags: the model draws a grey \"Image blocked\" picture for many short ones. The caption is kept with the picture. "
                  "A prompt that is a JSON caption already is never changed."),
    "prediction": ("What the checkpoint was trained to predict, when its file does not say.",
                   "Leave it to the file. A v-pred checkpoint whose file does not say so draws grey or burnt pictures: set v-pred, "
                   "with zero terminal SNR if its page asks for it. Set on an ordinary checkpoint, it ruins the picture."),
    "size": ("The picture's size. Models draw best near the size they were trained at (SDXL: about one megapixel).",
             "Far above it you get doubled bodies and extra limbs: generate near it and enlarge with Hires fix."),
    "seed": ("The starting noise: the same seed with the same settings gives the same picture.",
             "Keep it to compare settings; change it for a new picture."),
    "subseed": ("A1111's Variation seed: a second noise mixed into the seed's, by its strength.",
                "Comes with the settings of a picture that has one. Empty the strength to leave it out."),
    "hires_steps": ("How many steps the model runs over the enlarged picture, all of them, as A1111's Hires steps. 0: as large a share of the picture's own steps as the denoising strength is.",
                    "Set by itself with the settings of a picture from A1111, Forge or reForge. More steps cost time."),
    "variation": ("Pictures close to a chosen one: its seed with a second noise mixed in.",
                  "Low changes small things (hands, folds); high makes a new picture of the same idea."),
    "count": ("How many pictures one press of Generate makes.", ""),
    "batch": ("How many pictures the model makes together in one pass. Each is the picture its seed gives alone.",
              "With VRAM to spare it is usually 10 to 25% faster, not several times. "
              "A batch that does not fit is tried again at half the size."),
    "early": ("Each picture is first shown halfway through generation. They are then completed in the "
              "background, picked ones first. Each picture is completed before Hires fix or fixing.",
              "The pictures show in about half the time, and the finished ones are the same as without it, "
              "pixel for pixel. Works with Euler, Euler a, Heun, DPM2, DPM2 a and DDPM; other samplers "
              "make the whole picture at once."),
    "upscaler": ("What makes the picture bigger before the model goes over it.", ""),
    "scale": ("How much bigger the picture gets in Hires fix.",
              "1.5 is safe; 2 and up wants a lower strength, or new faces grow in the background."),
    "denoise": ("How much the model can change when refining the enlarged picture.",
                "0.25 to 0.35 sharpens and keeps everything; 0.4 to 0.5 adds small detail; above 0.55 faces and hands change."),
    "details": ("After enlarging, detected parts (faces, hands) are redrawn at a larger size and placed back.", ""),
    "confidence": ("How certain a detector must be before a part counts.",
                   "Lower finds more faces, including false matches. Higher misses small or turned faces."),
    "top": ("Only the surest finds are redrawn.", "A limit of two hands leaves a third detected 'hand' alone."),
    "grow": ("Widens each found part by some pixels.", "More blends the redraw better; too much takes in the surroundings."),
    "detail_strength": ("How much each found part may change.",
                        "0.3 cleans up; 0.4 to 0.5 redraws a broken hand; higher may give a different face."),
    "reference_weight": ("How strongly a reference picture leads.", "Lower lets the prompt lead."),
    "regions": ("Regions of the frame with their own prompts, for several characters in one picture.",
                "What both share (scene, camera, what they do together) goes in the main prompt."),
    "region_negative": ("What one character must not have.", "Prevents colours or hair from leaking between regions."),
    "region_strength": ("How firmly a region holds against the main prompt inside it.", "Raise it when a region's look washes out; 0 is usually right."),
    "region_bound": ("Keeps the regions' pictures apart in the early steps.", "Off by default: when strong it made panels and extra people."),
    "region_lora": ("A <lora:name:weight> in a region's prompt acts in that region only.",
                    "Some of it still reaches the neighbour, about a third less than on the whole frame."),
    "repaint_strength": ("How much of the painted spot is redrawn.", "1.0 keeps nothing of what was there."),
    "repaint_variants": ("How many versions of the spot to choose from.", ""),
    # A second checkpoint in the same pass (the request's "switch" and "mix").
    "second_switch": ("Another checkpoint takes over the pass part-way through the steps.",
                      "Keeps the first model's layout and clothes; around halfway it takes the second model's face. Hires fix uses the first."),
    "second_mix": ("A second checkpoint blended into the first at the chosen weight for this pass.",
                   "At 95% the picture is nearly the second model's. Used for this pass only; nothing is saved. About 5 s more per pass."),
    "checkpoint_line": ("The model family a checkpoint belongs to (NoobAI, Illustrious, Pony, Animagine) determines which LoRAs fit it.",
                        "Set a model family if the files don't specify one, so LoRAs for other families stay off the shelf."),
    "lora_steps": ("A LoRA's weight that changes over the steps, in place of one weight.",
                   "WEIGHT@WHEN, as 0@0,1@0.5: from no weight at the start to full weight from half the steps."),
    # The shelf of models.
    "shelf_sort": ("The order of the shelf: by folder, most used, most picked, last used or newest files.", ""),
    "shelf_favourites": ("Only the models you starred.", "Star a model on its tile to find it here."),
    "shelf_other_bases": ("LoRAs for a different model family from the loaded checkpoint are put aside.",
                          "Open the list to use one of them anyway."),
}

REFERENCES = {
    "pose": ("The figure's pose from a picture, as a skeleton; clothes, face and style come from the prompt.",
             "1.0 holds the pose; 0.5 lets it bend. Goes together with regions."),
    "character": ("The look of the person in the picture.", "Higher keeps more of the look and drifts from the prompt."),
    "face": ("The face from the picture, and nothing else of it.", "Say the hair, clothes and scene in the prompt."),
    "style": ("The picture's colours and drawing style.", "0.5 to 0.8 is usual; 1.0 can carry over things from the picture."),
}

SAMPLING = {
    "deepshrink": ("Draws the layout smaller in the early steps, then at full size. This helps large pictures keep a single figure instead of two.",
                   "Pictures above about one megapixel on SDXL. UNet models only."),
    "hypertile": ("Self-attention over tiles of the picture: faster at large sizes.",
                  "Softer, with less detail before Hires fix: meant to be used with it. UNet models only."),
    "freeu": ("Adjusts weights inside the model: stronger colours and contrast, bolder shapes.", "Can oversaturate. UNet models only."),
    "fresca": ("Scales fine and coarse guidance separately to bring out a little more detail.", "Mild. Any model."),
    "sag": ("Self-attention guidance: cleaner shapes, fewer smudges.", "Slower: an extra pass. UNet models only."),
    "pag": ("Perturbed-attention guidance: firmer structure and form.", "Slower; changes the picture a lot. UNet models only."),
    "apg": ("Higher CFG without oversaturated colours.", "Paler at the same CFG. Any model."),
    "tcfg": ("Aligns the negative with the positive prompt to improve the effect of the negative prompt.", "Mild. Any model."),
    "perpneg": ("Removes the part of the negative prompt that overlaps the prompt, so it holds back only what it names.",
                "When a tag in the negative prompt also removes something wanted. Slower: an extra pass. Not with regions."),
    "detail": ("Detail Daemon: the model is told the picture is a little less noisy than it is, in the middle steps, so it adds fine detail; a negative amount takes detail away.",
               "More texture without changing composition: framing stays, details change. It scales with CFG: about 0.1–0.3 at CFG 4–5 (SDXL, Anima), 0.5–1 at CFG 1 (FLUX.2 Klein, Z-Image). Twice that can turn to noise."),
    "easycache": ("EasyCache: a step whose input has changed little since the last one worked out is given that step's change, without a pass of the model.",
                  "For diffusion transformers and video at high step counts: Anima at 30 steps went from 17 to 7.6 seconds with small details redrawn. Few steps (Z-Image Turbo's 8) or ancestral samplers (SDXL, Euler a) leave nothing to skip. Higher thresholds skip and change more."),
    "lazycache": ("LazyCache: EasyCache's way over the whole prediction, so it goes with everything else on the model.",
                  "Skips where EasyCache finds nothing (SDXL, Euler a: 4.9 to 3.6 seconds, small changes), but keeps less: on Anima the fine detail flattens."),
    "cutoff": ("Cutoff: each colour stays on the thing it is written for, so 'blue hair, red shoes' does not give blue shoes. The colours are found in the words between commas by themselves.",
               "For a character with several colours (hair, eyes, clothes) on a model that mixes them up: on SD 1.5 'pink skirt' came out pink in 2 of 3 seeds with it, in none without. Models trained on tags (NoobAI and its line) keep colours apart already, and it changes little there. The weight is how far, 0.5 as usual; Strongly also keeps the colours off the words without one. A colour only reaches the words after it, so the first part with a colour stays as it is. SD 1.x and SDXL only: other models' text encoders read the words otherwise."),
    "rescalecfg": ("CFG Rescale: the guided prediction scaled back to the spread of the prompt's own, so a high CFG does not burn.",
                   "The one for v-pred models with zero terminal SNR (NoobAI v-pred): measured at CFG 5 and 9, the share of burnt-out pixels fell from 54–66% to 5–6%. 0.7 as usual; on eps models it flattens a little."),
    "dynthres": ("Dynamic Thresholding: the guidance of the CFG asked for, the colours and contrast of the Mimic CFG.",
                 "For eps models at a high CFG (10–20): set Mimic CFG to the CFG the model looks right at. On v-pred models with zero terminal SNR it darkens the picture whatever the Mimic CFG (measured on NoobAI v-pred): use CFG Rescale there."),
    "autocfg": ("AutomaticCFG: each channel's guidance scaled so the picture reaches as far as a tenth of the CFG, whatever it was.",
                "Keeps a too-high or too-low CFG near the model's usual look; the CFG still sets how strong it is. On NoobAI v-pred at CFG 9 it took burnt-out pixels from 66% to 25%."),
    "skimmed": ("Skimmed CFG: the values the guidance would overshoot are pulled back to what the Skimming CFG gives.",
                "A high CFG without burning, the rest of the picture left to the CFG asked for; 7 for a CFG above it."),
    "nag": ("Normalized attention guidance: the negative prompt works inside the attention, also at CFG 1.",
            "For models run at CFG 1 (FLUX.2 Klein), where the negative otherwise does nothing; costs a pass of the negative at each step. FLUX.2 Klein on ComfyUI only."),
    "slg": ("Skip-layer guidance: steers away from a pass with a few middle blocks skipped, in the early steps.",
            "Another kind of guidance, not an anatomy fix: crisper on Anima, flatter anime on Z-Image. Slower in those steps. Anima, Z-Image, FLUX.1 dev, FLUX.2 Klein, Chroma, ERNIE-Image, Ideogram 4, Krea 2 and MOSS-Image only. MOSS-Image has a gentler one of its own on its negative, which this replaces."),
    "deepcache": ("Between two whole passes of the model only its outer blocks are worked out; the deeper part is taken from the last whole pass. "
                  "The first three steps and the last two are whole.",
                  "About a third faster with a full pass every 2nd step, faster every 3rd. Character and style "
                  "stay; framing and details change. Best for drafts, where you pick the result. ComfyUI only."),
    "spectrum": ("Spectrum: between full passes, each step's result is predicted from the steps before it instead of running the model. "
                 "The first steps and the last tenth always run in full.",
                 "About a third faster on any model; the scene stays, small details change. nyx_nai at 25 steps with Euler a: 36% faster "
                 "(DeepCache 23%). Anima at 30 steps: 38% faster (EasyCache 50%, but it changes the picture twice as much). "
                 "More window growth is faster but changes more. ComfyUI only."),
    "latecfg": ("The last portion of steps uses only the prompt, skipping the negative prompt, so each costs half as much.",
                "Faster by about a tenth at 0.3 and a fifth at 0.4 on SDXL, the picture almost the same. ComfyUI only."),
    "skipcfg": ("reForge's Skip Early CFG: the first share of the steps follows the words alone, without the negative.",
                "To match a picture made in reForge with this setting on (0.1 is its usual value). Not faster here. ComfyUI only."),
    "discardsigma": ("reForge's Discard penultimate sigma: the schedule is made for one step more and its last step but one is left out.",
                     "To match a picture made in reForge with this setting on. ComfyUI only."),
    "a1111noise": ("Noise drawn as A1111, Forge and reForge draw it: on the graphics card unless their setting RNG says CPU or NV, and the steps' noise with their Eta noise seed delta (ENSD).",
                   "To make a picture of theirs again from its seed. Set by itself when their settings are taken from a picture."),
}

AXES = {
    "text": ("The same picture with different prompts.", ""),
    "replace": ("Prompt S/R: the first value is found in the prompt, and each of the others takes its place.",
                "Red hair, then blonde hair, then black hair, with everything else the same."),
    "cards": ("Each style of a category in turn.", ""),
    "without": ("The full prompt, then one version without each style, using the same seed.",
                "What each style adds, and which ones have no effect or work against the others."),
    "emotions": ("One character with several emotions on the same seed: a set for a visual novel or stickers.",
                 "Each recognised emotion adds the tags needed to draw it. Other lines are used as written."),
    "seed": ("The same request on several seeds.", "Whether a difference on the other axis holds or was chance."),
    "cfg": ("How closely to follow the prompt, side by side.", ""),
    "guidance": ("Distilled CFG side by side, for FLUX.1 dev and Krea dev; CFG does little there.", ""),
    "steps": ("Where more steps stop helping.", ""),
    "sampler": ("Samplers side by side on the same seed.", ""),
    "scheduler": ("Schedule types side by side on the same seed.", ""),
    "model": ("Checkpoints side by side on the same seed.", "Each is loaded in turn: put it on the axis with the fewest changes, Z or Y."),
    "lora": ("One LoRA at several weights, side by side on the same seed.",
             "Where its effect starts and where it starts to distort the picture."),
    "lora_blocks": ("One LoRA on all of the model, without its style and with its style only, side by side on the same seed.",
                    "Whether a character LoRA keeps the character while preserving the checkpoint's style, or a style LoRA changes only the style."),
    "sampling": ("One sampling option off and at several strengths, or several options side by side, on the same seed.",
                 "Whether an option is worth its time on this model, and how strong to set it."),
}

# ------------------------------------------------------------ the tools' own choices

# Keyed by tool, then by the list as the tool names it, then by the value as the tool spells
# it (tools/anatomy, tools/textfix, tools/lettering). Each is (what it is, when to use it).
TOOLS = {
    "anatomy": {
        "guide": {
            "depth": ("A depth picture of the drawn fingers: near is bright, each finger a rounded cylinder.",
                      "Holds the fingers' thickness and overlap; the usual choice for hands."),
            "skeleton": ("The hand as an OpenPose skeleton: the wrist and four joints on every finger, in coloured bones.",
                         "Preserves pose and finger count while leaving the shape free; for an OpenPose model."),
            "outline": ("White lines on black: the edges of the drawn fingers, eyes and mouths, and of the picture around them.",
                        "Holds outlines closely; for a lineart or edge model."),
        },
        "hand": {
            "open": ("Every finger straight and spread.", "A waving or reaching hand."),
            "relaxed": ("Fingers a little bent, the little finger most: a hand at rest.", "A hand hanging or lying on something."),
            "fist": ("Every finger curled in, the thumb bent.", ""),
            "point": ("The index finger straight, the rest curled.", ""),
            "peace": ("Index and middle finger straight and apart, the rest curled.", "The V sign."),
            "thumbs_up": ("The thumb straight, the fingers curled.", ""),
            "grip": ("Every finger half bent, as round a handle or a cup.", "A hand holding something."),
        },
        "foot": {
            "flat": ("Toes straight.", "Standing."),
            "curled": ("Toes bent down.", ""),
            "spread": ("Toes straight and fanned apart.", ""),
        },
    },
    "textfix": {
        "search": {
            "auto": ("Use the light detector if its models are installed, otherwise use visual search.", "When unsure."),
            "looks": ("Finds text by its look alone: strokes of one colour against what is around them.",
                      "Needs no model; misses text on busy backgrounds."),
            "light": ("A small text detector (PP-OCR mobile): fast, finds most lines.", "Most pictures."),
            "full": ("The larger text detector (PP-OCR server): slower, finds small and slanted lines too.",
                     "When the smaller detector misses lines."),
        },
        "material": {
            "none": ("Plain painted letters.", ""),
            "embroidery": ("Satin stitches on a slant across each letter, darker where the thread enters the cloth.",
                           "Text on clothes and fabric."),
            "stencil": ("Bridges across each letter and worn patches, with a little overspray.", "Sprayed signs, crates, walls."),
            "neon": ("A tube burning nearly white in the middle, with a glow on the wall around it.", "Shop signs at night."),
            "engraving": ("Letters cut into the surface: the surface itself in shade, lit on one side of each cut.",
                          "Stone, metal, wood."),
        },
    },
    "lettering": {
        "mood": {
            "calm": ("Even letters on straight lines.", "Ordinary speech."),
            "playful": ("Letters a little uneven in size and place, lines slightly tilted.", "Teasing, cheerful lines."),
            "shout": ("Large changes in letter size, tilted and staggered lines, slightly rough edges.", "Shouting."),
            "shaky": ("Letters jittering in place, rough edges.", "Fear, cold, a trembling voice."),
            "rough": ("Straight letters with torn, rough edges.", "A rasping or angry voice."),
            "scream": ("Letters of different sizes on strongly tilted, staggered lines, with torn edges.", "A scream."),
            "custom": ("The jitter, tilt, spacing and roughness set by hand.", ""),
        },
        "fill": {
            "light": ("The area is painted as a white bubble first, with dark letters inside.", ""),
            "dark": ("A dark bubble with light letters.", "Inner voice, a menacing line."),
            "black": ("A black bubble with light letters, no outline.", ""),
            "gray": ("A light grey bubble with no outline, as in a chat app.", ""),
            "blue": ("A blue bubble with light letters, as in a chat app.", ""),
            "soft": ("A partly transparent grey patch with a soft edge.", "Text over the art that should not hide it."),
        },
        "area": {
            "text": ("The text fits the area like a speech bubble; the fill setting decides whether to paint a bubble first.", ""),
            "sfx": ("The text is a sound effect, sized to the area and put in its middle.", ""),
            "keepout": ("Automatically placed items avoid this area.", "Keep text off a face or a hand."),
            "censor": ("The area is hidden: a bar, white, mosaic, blur or ghost copies.", ""),
            "mark": ("A symbol drawn in the area: a heart, a star, a drop and the like.", ""),
            "tone": ("A screen tone painted over the area: dots, hatching, cross-hatching or a fade.", "Shading, a mood on a part of the picture."),
            "lines": ("Lines painted in the area: focus lines, speed lines, trembling lines, a halo or dashes.", "Movement, shock, shaking, a glow."),
            "frame": ("The area gets a frame: a border, a double border, darkened, or an x-ray window.", "An inset or an x-ray view."),
            "voice": ("The text in a box, as large as the area allows, for someone speaking from outside the panel.", "A voice off screen, a phone, a radio."),
            "narration": ("The narrator's box: pale yellow, in capitals, as large as the area allows.", "Time and place, what the narrator says."),
            "card": ("A form: the first line is its header, each next line is LABEL: value, the values handwritten.", "An application form, an ID card, a note with fields."),
        },
    },
}

# Adjust's sliders and handles, by the step they set (adjust.SLIDERS holds this to the registry).
TOOLS["adjust"] = {
    "white_balance": {
        "temperature": ("Cooler to the left, warmer to the right.", "Fix a blue or orange cast, or set a mood."),
        "tint": ("Greener to the left, more magenta to the right.", "Fix a green or pink cast."),
        "pick": ("Click something that should be grey: the white balance is set to make it grey.", "A wall, paper, a cloud."),
    },
    "levels": {
        "black": ("This brightness and darker tones become black.", "Deepen washed-out shadows."),
        "gamma": ("Moves the midtones: above 1 lighter, below 1 darker.", ""),
        "white": ("This brightness and lighter tones become white.", "Brighten a dull picture."),
        "out_black": ("How dark black may be: raised, the shadows turn grey and soft.", "A faded, matte look."),
        "out_white": ("How light white may be: lowered, the highlights turn grey.", ""),
        "auto": ("Sets black and white to the picture's own darkest and lightest, for each colour.", "A flat or tinted picture."),
    },
    "curve": {
        "points": ("Raise a point to lighten those tones, lower it to darken them.", "An S shape adds contrast."),
    },
    "hsl": {
        "hue": ("Turns one family of colours towards its neighbours.", "A blue sky towards teal."),
        "saturation": ("Makes one family of colours more vivid or greyer.", "Tone down skin, deepen the sky."),
        "lightness": ("Makes one family of colours lighter or darker; greys stay.", ""),
        "pick": ("Click a colour in the picture to find its slider.", ""),
    },
    "saturation": {
        "saturation": ("Every colour more vivid or greyer by the same share.", ""),
        "vibrance": ("Dull colours change more than vivid ones.", "More colour without loud skin."),
    },
    "split_toning": {
        "shadows_hue": ("The colour the dark tones take.", "Blue or teal shadows."),
        "shadows_amount": ("How much of that colour the dark tones take.", ""),
        "highlights_hue": ("The colour the light tones take.", "Warm, golden light."),
        "highlights_amount": ("How much of that colour the light tones take.", ""),
        "balance": ("The brightness threshold: lower includes more light tones, higher includes more dark tones.", ""),
    },
    "lut": {
        "strength": ("How much of the LUT’s look goes on the picture: 100 is all of it.", "Below 100 to soften a strong film look."),
        "pick": ("A colour look from a .cube file, as made in Resolve, Premiere or Photoshop.",
                 "LUTs for ordinary pictures (Rec.709 / sRGB). A log or camera LUT makes the picture look washed out or too strong."),
    },
    "colour_match": {
        "amount": ("How much of the other picture's colours the picture takes: 100 is all of them.", "Lower for a hint of its palette."),
        "tone": ("How much of the other picture's light the picture takes too: its brightness and contrast.", "0 keeps this picture's own light."),
        "pick": ("A picture to take colours from: a tray picture, reference image or file.", "A video frame, a painting, an earlier picture in a series."),
    },
    "gradient_map": {
        "amount": ("How much of the gradient's colours the picture takes: 100 is all of them.", "Lower for a tint of them."),
        "stops": ("The colours the picture's tones become, from its darkest on the left to its lightest on the right. "
                  "Click a colour to change it.", "Two colours for a duotone."),
        "preset": ("A ready gradient to start from.", "Sepia for an old photo, cyanotype for a blueprint."),
        "reverse": ("Reverses the gradient: the dark tones take the light end's colour.", "A negative."),
    },
    "line_art": {
        "amount": ("How strongly the black-and-white drawing blends into the picture. 100 is the drawing alone.",
                   "All the way for a page to colour in or a manga page."),
        "detail": ("How many lines are found: more to the right, only the strongest edges to the left.", "Lower for a cleaner drawing."),
        "width": ("How thick the lines are, in pixels of the full picture.", ""),
        "clean": ("Takes away specks of ink smaller than this many pixels of the full picture.", "Higher for a noisy or textured picture."),
        "tones": ("How many grey tones lie between black and white, drawn as screentone dots. 0 leaves lines on white paper.",
                  "Two or three for a manga page; none for a colouring book."),
        "size": ("How large a cell of the tones' dots is, in pixels of the full picture.", ""),
    },
    "halftone": {
        "amount": ("How much of the print dots the picture takes: 100 is dots alone.", "Lower for dots over the picture."),
        "mode": ("Black ink on white paper, as manga screentone, or the four print colours, as a comic or a newspaper.", ""),
        "shape": ("Round dots or lines.", "Lines for an engraved look."),
        "size": ("Halftone cell size, in pixels of the full picture.", "Larger for a bold pop-art look."),
        "angle": ("The angle the dots or lines run at.", "45 is the usual angle of a screen."),
    },
    "clarity": {
        "amount": ("Contrast between nearby areas in the midtones: crisper to the right, softer to the left.", "Texture and depth; less for skin."),
    },
    "denoise": {
        "luminance": ("Smooths grainy noise in light and dark while keeping edges.",
                      "Grain from enlarging or from a camera; keep it low on line art."),
        "colour": ("Smooths blotches of colour that are noise.", "Coloured specks in dark areas."),
    },
    "jpeg": {
        "amount": ("Smooths the 8 × 8 blocks and the halos around edges of a picture saved as a JPEG.",
                   "Pictures from the web. One enlarged since it was a JPEG has no blocks left to find; only its halos are smoothed."),
    },
    "sharpen": {
        "amount": ("How strongly edges are sharpened.", "After enlarging."),
        "radius": ("How wide the sharpened edges are, in pixels of the full picture.", "Small for fine detail."),
        "edges": ("Keeps flat areas, skin and sky, from being sharpened.", "Keeps noise from growing."),
    },
    "fine_detail": {
        "amount": ("Contrast of fine detail, between Sharpen and Clarity: more texture to the right; "
                   "to the left skin and surfaces get smoother while drawn lines stay.",
                   "Below 0 for skin; above 0 for fabric, bark, stone."),
    },
    "haze": {
        "amount": ("Above 0 the picture fades as through mist, its blacks lifting; below 0 the mist it has is taken away.",
                   "Below 0 for a washed-out picture; above 0 for distance or a soft, faded look."),
    },
    "depth_of_field": {
        "amount": ("How strongly what lies behind the focus is blurred, as a camera lens does.", "A portrait with a soft background."),
        "zone": ("Depth of the sharp area around the focus.", "Wider to keep a whole figure sharp."),
        "near": ("Blurs what is in front of the focus too, not only what is behind it.", "A subject in the middle of a scene."),
        "focus": ("Click what should be sharp to set the focus depth.", "A face, the subject."),
        "source": ("By the depth the depth reader works out, or by a gradient drawn on the picture when there is none.", ""),
    },
    "bloom": {
        "amount": ("A soft glow around the brightest parts.", "Lamps, sun, shine."),
        "threshold": ("How bright a part must be to glow.", ""),
        "spread": ("How far the glow reaches.", ""),
    },
    "glow": {
        "strength": ("How bright the light from the point is.", "A lamp, a window, low sun."),
        "reach": ("How far the light spreads from the point.", ""),
        "hue": ("The light's colour.", ""),
        "colour": ("From white light to the pure colour of the hue.", ""),
        "point": ("Where the light comes from: drag it on the picture.", ""),
    },
    "vignette": {
        "amount": ("Darkens the edges to the left, lightens them to the right.", "Draw the eye to the middle."),
        "midpoint": ("How far from the middle it starts.", ""),
        "roundness": ("From the picture's own shape to a circle.", ""),
        "feather": ("How soft its edge is.", ""),
    },
    "aberration": {
        "amount": ("Colour fringes towards the edges, as an old lens gives. Below 0, red and blue swap sides.", ""),
    },
    "grain": {
        "amount": ("Film-like noise, strongest in the midtones.", "Hide banding, give a filmic texture."),
        "size": ("How large the grains are.", ""),
        "colour": ("From grey grain to grain of every colour.", ""),
    },
    "part": {
        "brightness": ("Lighter or darker, like the exposure of a photo.", ""),
        "contrast": ("More or less difference between light and dark.", ""),
        "temperature": ("Cooler or warmer.", ""),
        "tint": ("Greener or more magenta.", ""),
        "saturation": ("More vivid or greyer.", ""),
        "clarity": ("Crisper or softer.", ""),
        "sharpen": ("Sharper edges.", ""),
        "fine_detail": ("More or less fine texture; lines stay.", ""),
    },
    "mask": {
        "brush": ("A part painted by hand.", "A face, an object."),
        "gradient": ("A part that fades from full where the drag starts to nothing where it ends.", "A sky, the ground."),
        "luminance": ("The part of the picture in a range of brightness.", "Only the shadows, only the highlights."),
        "depth": ("The part of the picture in a range of depth, near or far.", "Only the background, only the subject."),
        "invert": ("Changes everything outside the part instead.", ""),
        "luminance_from": ("The darkest tone in the part.", ""),
        "luminance_to": ("The lightest tone in the part.", ""),
        "luminance_soft": ("How gently the part fades out beyond its range.", ""),
        "depth_from": ("The farthest depth in the part: 0 is the farthest thing in the picture.", ""),
        "depth_to": ("The nearest depth in the part: 100 is the nearest thing in the picture.", ""),
        "depth_soft": ("How gently the part fades out beyond its range of depth.", ""),
    },
}

# ------------------------------------------------------------ samplers

# Keys are normalised names (see _key()).
SAMPLERS = {
    "euler": ("Simple and steady: the picture settles and stops changing with more steps.", "A baseline; quick tests."),
    "euler a": ("Adds fresh noise at every step, so it never settles: softer, more varied, changes with the step count.",
                "Anime and illustration."),
    "dpm++ 2m": ("Settles in 20 to 30 steps, sharp and clean.", "Most tasks, with Karras."),
    "dpm++ 2m sde": ("Like DPM++ 2M with fresh noise mixed in: more texture and detail, a little less predictable.",
                     "Detailed work; Karras or Exponential, 25 to 40 steps."),
    "dpm++ sde": ("Fresh noise and two model calls per step: detailed, about twice as slow.", "Detail when time does not matter."),
    "dpm++ 3m sde": ("Remembers three past steps: can be very detailed, needs 30 steps or more.", "With Exponential."),
    "dpm++ 2s a": ("Adds fresh noise, two model calls per step.", "Like Euler a with more detail; slower."),
    "heun": ("Accurate, two model calls per step: about twice as slow as Euler.", "When Euler leaves small faults."),
    "ddim": ("The original: steady and fast with few steps.", "Image to image and repainting, to preserve existing content."),
    "unipc": ("Good pictures in few steps.", "10 to 20 steps."),
    "unipc bh2": ("UniPC with another update rule: close to UniPC, sometimes better at very few steps.", "10 to 20 steps."),
    "lcm": ("Only for LCM models and the LCM LoRA.", "4 to 8 steps, CFG 1 to 2; on other models it gives mush."),
    "restart": ("Periodically adds some noise back and redraws.", "Quality at a higher cost."),
    "dpm adaptive": ("Picks its own number of steps and ignores the steps setting.", "Rarely; slow."),
    "lms": ("An older solver; can leave colour faults at few steps.", "Mostly kept for old recipes."),
    "dpm2": ("An older solver, two model calls per step.", "Mostly kept for old recipes."),
    "dpm2 a": ("An older solver with fresh noise, two model calls per step.", "Mostly kept for old recipes."),
    "dpm fast": ("An older fast solver; rough at usual step counts.", "Rarely."),
    "plms": ("An older solver from the first Stable Diffusion.", "Mostly kept for old recipes."),
    # ComfyUI core's newer ones
    "heunpp2": ("Adds a third estimate near the end of each step (Heun++). Up to three model calls per step: the slowest here.",
                "When accuracy matters more than time."),
    "exp heun 2 x0": ("A second-order exponential solver without fresh noise: two model calls per step, settles early.",
                      "Like Heun, steady pictures."),
    "exp heun 2 x0 sde": ("The same solver with fresh noise mixed in: two model calls per step, more texture, less repeatable.",
                          "Like DPM++ SDE."),
    "ddpm": ("The original diffusion sampler: fresh noise at every step, like Euler a.", "Mostly kept for old recipes."),
    "ipndm": ("Uses up to four past steps, one model call each: as fast as Euler, settles in 20 to 30 steps.",
              "An Euler with more accuracy at the same cost."),
    "ipndm v": ("iPNDM that takes steps of different sizes into account: as fast as Euler.", "With Karras and other uneven schedules."),
    "deis": ("A multistep exponential solver made for few steps (DEIS): as fast as Euler.", "10 to 20 steps."),
    "res multistep": ("A multistep exponential solver (RES): one model call per step, settles like DPM++ 2M.", "Most tasks, like DPM++ 2M."),
    "res multistep a": ("RES with fresh noise at every step: varied, never fully settles.", "Like Euler a."),
    "gradient estimation": ("Euler with a correction from the last step's direction: one model call per step, a little sharper.",
                            "In place of Euler."),
    "er sde": ("A reverse-time SDE solver with the fresh noise kept small: one model call per step, detailed.",
               "Detail at Euler's speed."),
    "seeds 2": ("SEEDS: a stochastic exponential solver, two model calls per step: fresh noise, varied.", "Detail when time does not matter."),
    "seeds 3": ("SEEDS with three model calls per step: fresh noise, varied, three times Euler's time.", "Detail when time does not matter."),
    "sa solver": ("SA-Solver: a stochastic multistep solver, one model call per step, fresh noise at every step: needs more steps to settle.",
                  "30 steps or more."),
    "sa solver pece": ("SA-Solver with a correcting pass on every step: twice the model calls, settles sooner.", "Detail when time does not matter."),
    "cfg++ ud10 ab": ("A CFG++ sampler that leans on the past steps' guidance: use CFG about 1 to 2, not 5 to 7.", "With CFG near 1.5."),
    "custom sampler": ("The sampler set in the engine's own Custom Sampler settings.", "Change those settings on the engine."),
}

# Parts of a sampler's name, in the order they are said: (pattern on the normalised name, words).
PARTS = [
    (r"cfg\+\+", "Guidance done differently: use CFG about 1 to 2, not 5 to 7, or the picture burns."),
    (r"\bturbo\b", "For few-step models (Turbo, Lightning, Hyper): 4 to 8 steps."),
    (r"\brf\b", "For flow models (FLUX, SD3 and their kind)."),
    (r"\b(a|ancestral)\b", "Adds fresh noise each step: varied, never fully settles, changes with the step count."),
    (r"\bsde\b", "Some fresh noise mixed in: more texture and detail, less repeatable."),
    (r"\b(dy|smea)\b", "Made against faults at large sizes, by its authors' account (not measured here)."),
    (r"\bcomfy\b", "ComfyUI's version of the method: results close to the other one."),
]

# The method a sampler's name starts with, for one built from parts.
METHODS = [
    ("dpm++ 3m", "DPM++ 3M: remembers three past steps."),
    ("dpm++ 2m", "DPM++ 2M: settles in 20 to 30 steps, sharp."),
    ("dpm++ 2s", "DPM++ 2S: two model calls per step."),
    ("dpm++", "DPM++."),
    ("euler", "Euler: simple and steady."),
    ("heun", "Heun: accurate, two model calls per step."),
]

EXPERIMENTAL = ("A newer or experimental solver. Most aim for good pictures in fewer steps. Not compared here.",
                "Try it against Euler a on the same seed in Compare.")

# ------------------------------------------------------------ schedules

SCHEDULERS = {
    "automatic": ("The sampler's own choice.", "When unsure."),
    "karras": ("More steps near the end, where fine detail is drawn.", "Most samplers."),
    "exponential": ("Even steps on a log scale.", "SDE samplers."),
    "normal": ("Plainly even steps.", "A baseline."),
    "uniform": ("Evenly spaced steps over the whole range.", "A baseline."),
    "polyexponential": ("Between Karras and Exponential: more steps near the end, set by a curve.", "SDE samplers."),
    "simple": ("Plainly even steps (ComfyUI's simple).", "A baseline."),
    "sgm uniform": ("Even, as the newer models were trained.", "Turbo, Lightning and LCM models; ADetailer's own pass."),
    "beta": ("More steps at both the start and the end.", "Few steps; often a little cleaner than Karras."),
    "kl optimal": ("A newer spacing for few steps.", "Few steps."),
    "align your steps": ("Step lists tuned by NVIDIA for SD 1.5 and SDXL: good pictures in 10 to 25 steps.", "Speed at near-full quality."),
    "gits": ("A step list found from the shape of the sampling path (GITS): good pictures in 10 to 20 steps.", "Speed at near-full quality."),
    "qwen image 2.1 turbo": ("The 8 steps the authors of Qwen-Image 2.1 Turbo set for it.", "Only with the Turbo file of Qwen-Image 2.1."),
    "ddim": ("For the DDIM sampler.", "With DDIM."),
    "ddim uniform": ("For the DDIM sampler.", "With DDIM."),
    "turbo": ("For SDXL Turbo.", "Turbo models."),
    "linear quadratic": ("Linear, then quadratic: made for some video models.", "Rarely for pictures."),
}

ALIGN = ("align your steps", "Step lists tuned by NVIDIA for SD 1.5 and SDXL: good pictures in 10 to 25 steps. This is a variant.",
         "Speed at near-full quality.")

SCHEDULE_EXPERIMENTAL = ("An experimental spacing. Not compared here.", "Compare it against Karras on the same seed first.")

# ------------------------------------------------------------ upscalers and detectors

# (pattern on the normalised name, summary, use)
UPSCALERS = [
    (r"^lanczos$", "Plain resizing: fast, adds no detail; the model's pass has to do all of it.", ""),
    (r"^bicubic$", "Plain resizing, smoother than Lanczos.", ""),
    (r"^bilinear$", "Plain resizing, soft.", ""),
    (r"^nearest", "Blocky: only for pixel art.", ""),
    (r"^none$", "No enlarging before the model's pass.", ""),
    (r"latent", "Enlarges the model's own latent instead of the picture: needs a denoising strength of about 0.5 or more.", ""),
    (r"yandere", "Trained on anime art: clean lines, flat colour kept.", "Anime and illustration."),
    (r"janai", "Anime illustration, adds fine detail; a large model, slow.", "Anime with fine detail."),
    (r"ultrasharp", "Sharp on anything, photo and drawing; can oversharpen lines.", "General use."),
    (r"anime ?6b", "Anime, light and fast; flatter than the bigger anime models.", "Quick anime enlarging."),
    (r"esrgan|realesrgan", "General and photos; smooths noise, can look waxy on drawings.", "Photos."),
    (r"swinir", "General use, preserves detail; slow.", ""),
    (r"\bdat\b|dat2", "A large transformer upscaler: detailed, slow.", ""),
    (r"scunet", "Removes noise and compression faults rather than adding detail.", "Noisy or compressed pictures."),
    (r"ldsr", "A diffusion upscaler: detailed, very slow.", ""),
]

UPSCALER_UNKNOWN = ("An upscaler model. What it is best at depends on what it was trained on: its name often says (anime, photo).",
                    "Compare it on one picture before relying on it.")

DETECTORS = [
    (r"face", "Finds faces."),
    (r"hand", "Finds hands."),
    (r"person", "Finds whole people."),
    (r"segm|seg", "Finds parts of the body by their outline, not by a box."),
]

DETECTOR_UNKNOWN = "A detector model: it finds what it was trained on, which its name usually says."


# ------------------------------------------------------------ measured

MEASURED_ON = ("Measured on reForge with an SDXL anime model (eps prediction), 896 x 1152, one seed, CFG 5 "
               "(CFG++ samplers at 1.5). Samplers: Karras, 20 and 30 steps; the cost is the time of one step "
               "against Euler's; the change is how much the picture still moved from 20 to 30 steps. "
               "Schedules: DPM++ 2M at 10 and 40 steps. Upscalers: a finish at 1.5x, strength 0.4.")


def _cost(times, change, more=""):
    # type: (float, float, str) -> str
    if change < 5:
        moves = "settled"
    elif change < 10:
        moves = "still moving a little"
    else:
        moves = "still changing a lot"
    text = "%.1fx Euler's time per step; from 20 to 30 steps the picture changed %d%%: %s." % (times, round(change), moves)
    return text + (" " + more if more else "")


BURNED = "At CFG 1.5 it still burned the colours to orange and red: on this model it wants CFG near 1."
NO_STEPS = "Ignores the step count: took %d s where Euler takes about 6 s for 30 steps; the picture was fine."
FLOW_ONLY = "On an eps model it gave a black picture: for flow models only."

# (the name as a host spells it, what was measured)
_MEASURED = {
    "samplers": [
        ("DPM++ 2M", _cost(0.9, 3.1)),
        ("DPM++ SDE", _cost(1.8, 6.5)),
        ("DPM++ 2M SDE", _cost(1.2, 9.6)),
        ("DPM++ 2M SDE Heun", _cost(1.0, 9.6, "The same picture as DPM++ 2M SDE.")),
        ("DPM++ 2S a", _cost(2.0, 7.0)),
        ("DPM++ 3M SDE", _cost(1.1, 13.0, "It has not settled at 20 to 30 steps. Increase the step count.")),
        ("Euler a", _cost(1.0, 7.9)),
        ("Euler A2", "Gave coloured noise, not a picture, at 20 and 30 steps."),
        ("Euler", _cost(1.0, 4.4)),
        ("LMS", _cost(1.0, 4.0)),
        ("Heun", _cost(2.0, 1.9)),
        ("DPM2", "On reForge with its Comfy sampling backend it stops with an error in the engine, regardless of the method."),
        ("DPM2 a", _cost(2.1, 10.5, "A different picture from the rest on the same seed.")),
        ("DPM fast", _cost(1.0, 17.9, "A different and rougher picture.")),
        ("DPM adaptive", NO_STEPS % 18),
        ("Restart", _cost(2.0, 5.4)),
        ("Euler Dy", _cost(1.2, 10.7)),
        ("Euler SMEA Dy", _cost(1.1, 7.8)),
        ("Euler Negative", _cost(1.0, 11.7)),
        ("Euler Negative Dy", _cost(1.0, 10.3, "Changed the hair colour against the prompt.")),
        ("DDIM", _cost(1.0, 2.4)),
        ("PLMS", _cost(1.0, 4.7)),
        ("UniPC", _cost(1.0, 4.1)),
        ("LCM", _cost(1.0, 15.9, "On a model that is not LCM: a soft, flat picture.")),
        ("DPM++ SDE Classic", _cost(2.6, 5.2)),
        ("ER SDE", _cost(1.0, 5.1)),
        ("Kohaku_LoNyu_Yog", _cost(2.4, 10.2)),
        ("Euler CFG++", _cost(1.1, 9.6, BURNED + " On NyxDiffusion's engine at 1.5 it did not burn.")),
        # ComfyUI core's own, measured the same way on NyxDiffusion's engine (the A1111 family has none of them)
        ("seeds_2", _cost(2.0, 7.7, "On NyxDiffusion's engine; a different picture from Euler's on the same seed.")),
        ("seeds_3", _cost(3.1, 9.6, "On NyxDiffusion's engine; a different picture from Euler's on the same seed.")),
        ("cfgpp_ud10_ab", _cost(1.0, 7.4, "On NyxDiffusion's engine at CFG 1.5: clean colours, close to Euler's picture.")),
        ("UniPC BH2", _cost(1.1, 5.2, "On NyxDiffusion's engine: 0.7% from UniPC's picture.")),
        ("Euler Ancestral CFG++", _cost(1.1, 7.7, "At CFG 1.5: darker, but whole.")),
        ("DPM++ 2S Ancestral CFG++", _cost(2.2, 10.4, "At CFG 1.5: pale and washed out.")),
        ("DPM++ 2M CFG++", _cost(1.1, 11.1, BURNED)),
        ("DPM++ SDE CFG++", _cost(2.4, 11.9, "At CFG 1.5: a whole picture.")),
        ("DPM++ 3M SDE CFG++", _cost(1.2, 9.3, BURNED)),
        ("Euler DY CFG++", _cost(1.1, 6.6, "At CFG 1.5: a whole picture.")),
        ("Euler SMEA DY CFG++", _cost(1.2, 6.5, "At CFG 1.5: a whole picture.")),
        ("Euler A DY CFG++", _cost(1.1, 7.3, "At CFG 1.5: pale.")),
        ("DPM++ 2M DY CFG++", _cost(1.0, 12.2, BURNED)),
        ("RES Multistep", _cost(1.2, 3.8)),
        ("RES Multistep CFG++", _cost(1.0, 8.6, BURNED)),
        ("RES Multistep Ancestral", _cost(1.0, 10.0)),
        ("RES Multistep Ancestral CFG++", _cost(1.2, 9.1, "At CFG 1.5: warm, but whole.")),
        ("Gradient Estimation", _cost(1.1, 5.1)),
        ("Gradient Estimation CFG++", _cost(1.0, 8.5, BURNED)),
        ("SEEDS 2 DP", _cost(2.2, 8.1)),
        ("SEEDS 3 DP", _cost(3.4, 12.4)),
        ("SA-Solver", _cost(0.9, 14.2)),
        ("SA-Solver-Pece", _cost(2.2, 6.9)),
        ("EXP Heun 2 x0", _cost(2.3, 3.0)),
        ("EXP Heun 2 x0 SDE", _cost(2.2, 8.7)),
        ("DPM++ 2M DY", _cost(1.0, 11.5, "Changed the hair colour against the prompt.")),
        ("DPM++ 3M DY", _cost(1.0, 16.0, "Changed the hair colour against the prompt.")),
        ("DPM++ 3M SDE DY", _cost(1.3, 33.4, "A different picture at each step count.")),
        ("DDPM", _cost(1.2, 7.1)),
        ("HeunPP2", _cost(3.3, 1.8)),
        ("IPNDM", _cost(1.0, 5.6)),
        ("IPNDM_V", _cost(1.1, 5.3)),
        ("DEIS", _cost(1.0, 5.4)),
        ("RES Solver", _cost(2.3, 2.0)),
        ("ODE (Bosh3)", NO_STEPS % 25),
        ("ODE (Fehlberg2)", NO_STEPS % 25),
        ("ODE (Adaptive Heun)", NO_STEPS % 24),
        ("ODE (Dopri5)", NO_STEPS % 17),
        ("ODE Custom", NO_STEPS % 35),
        ("Euler A Turbo", _cost(1.2, 6.5, "On an ordinary model at 30 steps: a whole picture.")),
        ("DPM++ 2M Turbo", _cost(1.2, 3.0, "On an ordinary model at 30 steps: a whole picture.")),
        ("DPM++ 2M SDE Turbo", _cost(1.2, 6.7, "On an ordinary model at 30 steps: a whole picture.")),
        ("Euler Comfy", _cost(1.2, 5.1)),
        ("Euler A Comfy", _cost(1.1, 7.2)),
        ("Euler A Comfy RF", FLOW_ONLY),
        ("Heun Comfy", _cost(2.3, 1.6)),
        ("DPM++ 2S Ancestral Comfy", _cost(1.9, 13.0)),
        ("DPM++ 2S Ancestral Comfy RF", FLOW_ONLY),
        ("DPM++ SDE Comfy", _cost(2.4, 5.2)),
        ("DPM++ 2M Comfy", _cost(1.1, 3.8)),
        ("DPM++ 2M SDE Comfy", _cost(1.1, 7.0)),
        ("DPM++ 3M SDE Comfy", _cost(1.1, 8.9)),
        ("DPM++ 2S Ancestral CFG++ Dyn", _cost(2.2, 10.2, "At CFG 1.5: pale.")),
        ("DPM++ 2S Ancestral CFG++ Intern", _cost(1.3, 16.4, "At CFG 1.5: another, painterly look.")),
    ],
    "schedulers": [
        ("Automatic", "As Karras with DPM++ 2M."),
        ("Karras", "At 10 steps a whole picture, but lighter and less finished than at 40."),
        ("Exponential", "At 10 steps a whole picture, a little smudged; at 40 close to Karras."),
        ("Polyexponential", "At 10 steps a whole picture, a little smudged; at 40 close to Karras."),
        ("Sinusoidal SF", "At 10 steps a little grainy; at 40 close to Karras."),
        ("Invcosinusoidal SF", "At 10 steps noisy and broken; at 40 a whole picture."),
        ("React Cosinusoidal DynSF", "At 10 steps wild colours, no usable picture; at 40 still grainy."),
        ("Uniform", "At 10 steps a whole picture; at 40 close to Karras."),
        ("SGM Uniform", "At 10 steps a whole picture; at 40 close to Karras."),
        ("KL Optimal", "At 10 steps grainy; at 40 clean, with a lighter look than Karras."),
        ("Simple", "At 10 steps a whole picture; at 40 close to Karras."),
        ("Normal", "At 10 steps a whole picture; at 40 close to Karras."),
        ("DDIM", "At 10 steps a whole picture; at 40 close to Karras."),
        ("Align Your Steps", "At 10 steps already the same picture as at 40, with a lighter look than Karras."),
        ("Align Your Steps Custom", "At 10 steps already the same picture as at 40."),
        ("Align Your Steps 11", "At 10 steps already the same picture as at 40."),
        ("Align Your Steps 32", "At 10 steps already the same picture as at 40."),
        ("Align Your Steps GITS", "At 10 steps already the same picture as at 40."),
        ("Beta", "At 10 steps a whole picture, darker; at 40 close to Karras."),
        ("Turbo", "At 10 steps a whole picture; at 40 close to Karras."),
        ("Cosine", "At 10 steps a whole picture, darker; at 40 close to Karras."),
        ("Cosine-exponential Blend", "A blurred shape, no picture, at both 10 and 40 steps."),
        ("Phi", "At 10 steps a whole picture, darker; at 40 close to Karras."),
        ("Laplace", "Pale and washed out at both 10 and 40 steps."),
        ("Karras Dynamic", "At 10 and 40 steps a whole picture, darker and warmer than Karras."),
    ],
    "upscalers": [
        ("Lanczos", "After the model's pass at 0.4: softer lines than with an upscaler model."),
        ("Nearest", "After a model pass at 0.4, lines are still jagged: unsuitable for Hires fix."),
        ("4x_NMKD-YandereNeoXL_200k", "About 1.5 s more than Lanczos; clean lines after the pass."),
        ("R-ESRGAN 4x+", "About 13 s more than Lanczos, with no difference to see after the pass at 0.4."),
        ("R-ESRGAN 4x+ Anime6B", "As fast as Lanczos; crisp lines after the pass."),
        ("4x-UltraSharpV2", "On reForge it stops with an error (a bf16 model given float pictures): an engine error."),
        ("4x_IllustrationJaNai_V3detail_DAT2_28k_bf16",
         "On reForge it stops with an error (a bf16 model given float pictures): an engine error."),
    ],
}


# ------------------------------------------------------------ lookup

def _key(name):
    # type: (Any) -> str
    """A name as the catalog keys it: lower case, words apart, the hosts' spellings joined."""
    text = str(name or "").strip().lower()
    text = text.replace("_", " ").replace("-", " ")
    text = re.sub(r"\bdpmpp\b", "dpm++", text)
    text = re.sub(r"\bcfg ?pp\b", "cfg++", text)
    text = re.sub(r"\bancestral\b", "a", text)
    text = re.sub(r"\buni ?pc\b", "unipc", text)
    text = re.sub(r"\bdpm 2\b", "dpm2", text)
    text = re.sub(r"\bgpu\b", "", text)           # ComfyUI's noise on the GPU: the same method
    # reForge's own as NyxDiffusion's engine names them (nyxdiffusion/reforge_samplers.py)
    text = re.sub(r"\bcosexpblend\b", "cosine exponential blend", text)
    text = re.sub(r"\beuler dy negative\b", "euler negative dy", text)
    return re.sub(r"\s+", " ", text).strip()


CORE_PARTS = (r"\b(a|ancestral)\b", r"\bsde\b")   # parts that name a method of their own (Euler a, DPM++ 2M SDE)


def _without(key, words):
    # "cfg++" ends in no word character, so \b cannot close it: it is taken out apart.
    key = key.replace("cfg++", " ")
    return re.sub(r"\s+", " ", re.sub(r"\b(%s)\b" % "|".join(word for word in words if "+" not in word), "", key)).strip()


def _sampler(name):
    # type: (Any) -> Entry
    key = _key(name)
    if key in SAMPLERS:
        return _entry(*SAMPLERS[key])
    parts = [(pattern, words) for pattern, words in PARTS if re.search(pattern, key)]
    if not parts:
        return _entry(*EXPERIMENTAL, source="unknown")
    extras = ["cfg\\+\\+", "turbo", "rf", "comfy", "dy", "smea", "dyn", "intern", "negative", "classic", "heun"]
    # The method with its noise kept (Euler A Turbo is Euler a, DPM++ SDE Classic is DPM++ SDE):
    # then what that method's line says is not said again.
    known = SAMPLERS.get(_without(key, extras))
    if known is not None:
        said = [words for pattern, words in parts if pattern not in CORE_PARTS]
        lead = known[0]
    else:
        said = [words for _, words in parts]
        bare = SAMPLERS.get(_without(key, extras + ["a", "sde"]))
        lead = bare[0] if bare and not any(re.search(pattern, key) for pattern in CORE_PARTS) else \
            next((words for start, words in METHODS if key.startswith(start)), "")
    return _entry(" ".join(text for text in [lead] + said if text), source="parts")


def _scheduler(name):
    # type: (Any) -> Entry
    key = _key(name)
    if key in SCHEDULERS:
        return _entry(*SCHEDULERS[key])
    if key.startswith(ALIGN[0]):
        return _entry(ALIGN[1], ALIGN[2], source="parts")
    return _entry(*SCHEDULE_EXPERIMENTAL, source="unknown")


def _upscaler(name):
    # type: (Any) -> Entry
    key = _key(name)
    for pattern, summary, use in UPSCALERS:
        if re.search(pattern, key):
            return _entry(summary, use, source="named")
    return _entry(*UPSCALER_UNKNOWN, source="unknown")


MEASURED = dict((group, dict((_key(name), text) for name, text in rows)) for group, rows in _MEASURED.items())


def _measure(group, name, entry):
    # type: (str, Any, Entry) -> Entry
    """The entry with what was measured of this very value, if anything was."""
    found = MEASURED.get(group, {}).get(_key(name))
    if found:
        entry = dict(entry, measured=found)
    return entry


def sampler(name):
    # type: (Any) -> Entry
    return _measure("samplers", name, _sampler(name))


def scheduler(name):
    # type: (Any) -> Entry
    return _measure("schedulers", name, _scheduler(name))


def upscaler(name):
    # type: (Any) -> Entry
    return _measure("upscalers", name, _upscaler(name))


def detector(name):
    # type: (Any) -> Entry
    key = _key(name)
    for pattern, summary in DETECTORS:
        if re.search(pattern, key):
            return _entry(summary)
    return _entry(DETECTOR_UNKNOWN, source="unknown")


def _table(table):
    # type: (Dict[str, Tuple[str, str]]) -> Dict[str, Entry]
    return dict((key, _entry(*value)) for key, value in table.items())


def _added_sampling():
    # type: () -> Dict[str, Entry]
    """The words of the add-ons' sampling options, as their add-ons give them."""
    from . import sampling

    return dict((name, _entry(entry.get("description") or "From the add-on “%s”." % entry["addon"], entry.get("use") or "", "addon"))
                for name, entry in sampling.ADDED.items())


def catalog(samplers=(), schedulers=(), upscalers=(), detectors=()):
    # type: (Iterable[str], Iterable[str], Iterable[str], Iterable[str]) -> Dict[str, Any]
    """Everything the page may describe, for this host's own lists: each list value under
    its own name as the host spells it."""
    return {
        "fields": _table(FIELDS),
        "references": _table(REFERENCES),
        "sampling": dict(_table(SAMPLING), **_added_sampling()),
        "axes": _table(AXES),
        "samplers": dict((name, sampler(name)) for name in samplers),
        "schedulers": dict((name, scheduler(name)) for name in schedulers),
        "upscalers": dict((name, upscaler(name)) for name in upscalers),
        "detectors": dict((name, detector(name)) for name in detectors),
        "measuredOn": MEASURED_ON,
        "tools": dict((tool, dict((group, _table(values)) for group, values in lists.items())) for tool, lists in TOOLS.items()),
    }


def unknown(found):
    # type: (Dict[str, Any]) -> List[str]
    """The list values the catalog could only say 'not described' of, as "list: name"."""
    return ["%s: %s" % (group, name) for group in ("samplers", "schedulers", "upscalers", "detectors")
            for name, entry in sorted((found.get(group) or {}).items()) if entry.get("source") == "unknown"]


def lookup(group, name):
    # type: (str, Any) -> Optional[Entry]
    """One value's description by its list, or None for a list the catalog does not know."""
    return {"samplers": sampler, "schedulers": scheduler, "upscalers": upscaler, "detectors": detector}.get(group, lambda _: None)(name)
