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
  form: ['Sampling method, Sampling steps, CFG Scale, SD VAE, Stable Diffusion checkpoint', 'KSampler, KSampler Advanced, Empty Latent Image, Load Checkpoint, Load VAE, CLIP Set Last Layer', t('sampler, steps, size, seed, checkpoint')],
  'station:compose': ['txt2img, ControlNet, Regional Prompter, Forge Couple, Latent Couple, Extra Networks, Dynamic Prompts, Wildcards, styles.csv', 'CLIP Text Encode, Queue Prompt, Load LoRA, Apply ControlNet, IPAdapter, Conditioning Set Area', t('text to image')],
  'tool:redraw': ['img2img', 'VAE Encode', t('image to image')],
  'tool:repaint': ['Inpaint, Inpaint sketch, Inpaint upload, Soft inpainting', 'VAE Encode (for Inpainting), Set Latent Noise Mask, MaskEditor', t('inpainting, mask')],
  'tool:extend': ['Outpainting mk2, Poor man’s outpainting', 'Pad Image for Outpainting', t('outpainting, extend the picture')],
  'tool:frame': ['', 'Image Crop, Image Rotate, Image Flip'],
  'tool:adjust': ['', 'Color Match, Image Sharpen, Image Blur, Image Blend', t('colour grading, LUT')],
  finish: ['Hires. fix, Extras, Upscaler, SD upscale, Ultimate SD Upscale, ADetailer, Restore faces, CodeFormer, GFPGAN', 'Upscale Image (using Model), Latent Upscale, FaceDetailer', t('upscale, enlarge, face detail')],
  read: ['PNG Info, Infotext, Interrogate CLIP, Interrogate DeepBooru, Tagger', 'WD14 Tagger', t('metadata, settings of a picture, tags of a picture')],
  'station:merge': ['Checkpoint Merger, SuperMerger, Merge Block Weighted', 'ModelMergeSimple, ModelMergeBlocks, Save Checkpoint', t('merge models, mix checkpoints')],
  'station:compare': ['X/Y/Z plot, X/Y plot, Prompt matrix', 'XY Plot', t('grid, comparison')],
  'station:recipes': ['Preset, Config Presets', 'Workflow, Workflow templates', t('preset, workflow, template')],
  'station:library': ['Image Browser, Infinite Image Browsing', 'Assets, Save Image', t('gallery, history, output folder')],
  'station:addons': ['Extensions', 'Custom nodes, ComfyUI Manager', t('extension, plugin')],
  'station:civitai': ['Civitai Helper, Civitai Browser', 'Model Manager, Model Library', t('download a model')],
  'station:video': ['AnimateDiff, Deforum, SVD', 'Video Combine, Create Video, AnimateDiff', t('animation, text to video')],
  'station:audio': ['', 'Save Audio, Empty Latent Audio', t('text to speech, music')],
  'station:mesh': ['', 'Preview 3D, Save GLB, Hunyuan3D', t('image to 3D')],
  'section:modelFolders': ['webui-user.bat, --ckpt-dir', 'extra_model_paths.yaml'],
  'section:transfer': ['ui-config.json', ''],
}

const list = (names = '') => names.split(/\s*[,，、]\s*/).filter(Boolean)

/** The other names of an entry of quick find. */
export const otherNames = (id: string): OtherName[] => {
  const [webui, comfy, usual] = NAMES[id] ?? []
  return [...list(webui).map((name) => ({ name, of: WEBUI })), ...list(comfy).map((name) => ({ name, of: COMFY })), ...list(usual).map((name) => ({ name }))]
}

/** What the line of a result says of the name it was found by. */
export const foundAs = ({ name, of }: OtherName, note: string) => (of ? `${t('“{0}” in {1}', name, of)} · ${note}` : note)
