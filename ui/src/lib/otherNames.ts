import { t } from '@/lib/i18n'

/* What other programs call the things found by Ctrl+K: the names of their tabs, scripts and nodes,
 * as they write them, and the usual words for them in the language of the page. */

export interface OtherName {
  name: string
  /** The program it is from; none for a usual word. */
  of?: string
}

const WEBUI = 'A1111, Forge'
const COMFY = 'ComfyUI'

/** By the entry of quick find: the names of the A1111 family, those of ComfyUI, and usual words. */
const NAMES: Record<string, [webui: string, comfy: string, usual?: string]> = {
  form: ['Batch count, Batch size, Sampling method, Sampling steps, CFG Scale, SD VAE, Stable Diffusion checkpoint', 'KSampler, KSampler Advanced, Empty Latent Image, Load Checkpoint, Load VAE, CLIP Set Last Layer', t('sampler, steps, size, seed, checkpoint, batch')],
  'station:compose': ['txt2img, Extra Networks, Dynamic Prompts, Wildcards, styles.csv', 'CLIP Text Encode, Queue Prompt, Load LoRA', t('text to image')],
  guides: ['ControlNet, sd-webui-controlnet', 'Apply ControlNet, ControlNetApply, Load ControlNet Model, AIO Aux Preprocessor', t('pose, depth map, canny, lineart, OpenPose')],
  regions: ['Regional Prompter, Forge Couple, Latent Couple, Tiled Diffusion', 'Conditioning Set Area, Regional Conditioning', t('regions, two characters, split the frame')],
  details: ['ADetailer, After Detailer', 'FaceDetailer', t('fix the face, fix the hands')],
  export: ['', '', t('watermark, signature, export, JPEG, WebP')],
  'tool:redraw': ['img2img', 'VAE Encode', t('image to image, redraw')],
  'tool:repaint': ['Inpaint, Inpaint sketch, Inpaint upload, Soft inpainting', 'VAE Encode (for Inpainting), Set Latent Noise Mask, MaskEditor', t('inpainting, mask, remove an object')],
  'tool:extend': ['Outpainting mk2, Poor man’s outpainting', 'Pad Image for Outpainting', t('outpainting, extend the picture')],
  'tool:frame': ['', 'Image Crop, Image Rotate, Image Flip', t('cut, rotate, mirror, aspect ratio')],
  'tool:anatomy': ['ADetailer, Depth Library, OpenPose Editor', 'FaceDetailer, MeshGraphormer', t('hands, fingers, eyes, extra limbs')],
  'tool:text': ['', 'AnyText', t('letters, caption in the picture, translate')],
  'tool:retouch': ['', '', t('healing brush, clone stamp, skin, smoothing')],
  'tool:instruct': ['InstructPix2Pix', 'Qwen Image Edit, FLUX Kontext, TextEncodeQwenImageEdit', t('character sheet, edit by words, change clothes, change the background, pose')],
  'tool:light': ['IC-Light', 'IC-Light', t('lighting, sunset')],
  'tool:colour': ['', 'DDColor', t('black and white, old photo, line art')],
  'tool:pixel': ['', '', t('pixelate, sprite, palette')],
  'tool:motion': ['', 'DepthFlow', t('live wallpaper, parallax, GIF')],
  'tool:warp': ['', '', t('liquify, bend, slim')],
  'tool:face': ['SadTalker', 'LivePortrait, Advanced Live Portrait', t('facial expression, talking face, smile')],
  references: ['ReActor, Roop, FaceSwapLab, IP-Adapter', 'IPAdapter, InstantID, PuLID, ReActor', t('same character, same face, face swap, consistent character, style of a picture')],
  cutout: ['ABG Remover, Rembg', 'Remove Background, BiRefNet, Rembg', t('cutout, remove background, transparent background, cut out, PNG without background')],
  watched: ['Batch img2img, Batch from Directory', 'Load Image Batch', t('batch, whole folder, automatic')],
  open: ['', 'Load Image', t('upload, import a picture')],
  comic: ['', '', t('manga, webtoon, panels, storyboard')],
  'station:letter': ['', '', t('speech bubble, comic, manga, censor, mosaic, blur, black bar')],
  'tool:adjust': ['', 'Color Match, Image Sharpen, Image Blur, Image Blend', t('colour grading, LUT')],
  finish: ['Hires. fix, Extras, Upscaler, SD upscale, Ultimate SD Upscale, Restore faces, CodeFormer, GFPGAN', 'Upscale Image (using Model), Latent Upscale', t('upscale, enlarge, face detail, improve quality')],
  read: ['PNG Info, Infotext, Interrogate CLIP, Interrogate DeepBooru, Tagger', 'WD14 Tagger', t('metadata, settings of a picture, tags of a picture')],
  'station:merge': ['Checkpoint Merger, SuperMerger, Merge Block Weighted', 'ModelMergeSimple, ModelMergeBlocks, Save Checkpoint', t('merge models, mix checkpoints')],
  'station:compare': ['X/Y/Z plot, X/Y plot, Prompt matrix', 'XY Plot', t('grid, comparison')],
  'station:recipes': ['Preset, Config Presets', 'Workflow, Workflow templates', t('preset, workflow, template')],
  'station:library': ['Image Browser, Infinite Image Browsing', 'Assets, Save Image', t('gallery, history, output folder, favourites, export')],
  'station:addons': ['Extensions', 'Custom nodes, ComfyUI Manager', t('extension, plugin')],
  'station:civitai': ['Civitai Helper, Civitai Browser', 'Model Manager, Model Library', t('download a model, LoRA')],
  'station:video': ['AnimateDiff, Deforum, SVD', 'Video Combine, Create Video, AnimateDiff', t('animation, text to video, image to video, join videos, subtitles')],
  'station:audio': ['', 'Save Audio, Empty Latent Audio', t('speech, text to speech, music, voice, voice cloning, song, sound effects')],
  'station:mesh': ['', 'Preview 3D, Save GLB, Hunyuan3D', t('image to 3D')],
  'section:modelFolders': ['webui-user.bat, --ckpt-dir', 'extra_model_paths.yaml'],
  'section:transfer': ['ui-config.json', ''],
  'section:storage': ['Paths for saving', 'output directory', t('keep drafts, delete old pictures, free disk space, save folder')],
  'section:models': ['', '', t('ControlNet models, background remover, upscaler models')],
}

const list = (names = '') => names.split(/\s*[,，、]\s*/).filter(Boolean)

/** The other names of an entry of quick find. */
export const otherNames = (id: string): OtherName[] => {
  const [webui, comfy, usual] = NAMES[id] ?? []
  return [...list(webui).map((name) => ({ name, of: WEBUI })), ...list(comfy).map((name) => ({ name, of: COMFY })), ...list(usual).map((name) => ({ name }))]
}

/** What the line of a result says of the name it was found by. */
export const foundAs = ({ name, of }: OtherName, note: string) => (of ? `${t('“{0}” in {1}', name, of)} · ${note}` : note)
