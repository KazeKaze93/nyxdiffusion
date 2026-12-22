import { FIX_TOOLS } from '@/components/FixPalette'
import { STATIONS } from '@/components/Rail'
import { t } from '@/lib/i18n'

/** The name and the line of every part: the stations and the tools of Fix as the rail and the palette
 * name them, then the fields and blocks. */
export const names = (): Record<string, [string, string]> => ({
  ...Object.fromEntries(Object.entries(STATIONS).map(([id, entry]) => [id, [entry.label, entry.hint]])),
  ...Object.fromEntries(Object.entries(FIX_TOOLS).map(([id, entry]) => [id, [entry.label, entry.hint]])),
  words: [t('Prompt'), t('What the pictures should show')],
  loras: [t('LoRAs'), t('The LoRAs in use, with their weights')],
  negative: [t('Negative prompt'), t('What the pictures should not show')],
  model: [t('Checkpoint'), t('The checkpoint, and a second one for the last steps')],
  vae: ['VAE', t('The VAE the pictures are decoded with')],
  width: [t('Width'), ''],
  height: [t('Height'), ''],
  steps: [t('Steps'), ''],
  cfg: ['CFG', ''],
  shift: [t('Shift (empty: the model’s)'), t('Anima and Z-Image')],
  prediction: [t('Prediction'), t('SD 1.5 and SDXL checkpoints whose file does not say')],
  sampler: [t('Sampler'), ''],
  scheduler: [t('Schedule'), ''],
  seed: [t('Seed (-1: random)'), ''],
  clipSkip: [t('Clip skip (0: the model’s)'), ''],
  count: [t('Pictures'), t('How many pictures one press of Generate makes')],
  batch: [t('Batch size'), t('Only where the engine can make several in one pass')],
  early: [t('Show pictures at halfway'), t('Only where the engine can')],
  turbo: [t('Turbo (TensorRT)'), t('Only where the engine has it')],
  transparent: [t('Transparent background'), t('Only where LayerDiffuse is on disk')],
  seamless: [t('Seamless tile'), t('Textures and patterns; SD 1.5 and SDXL checkpoints')],
  likeness: [t('More like this: how different'), ''],
  sampling: [t('Sampling options'), t('FreeU, PAG, DeepCache and the rest')],
  cards: [t('Chosen styles, in prompt order'), t('With the styles of each region')],
  references: [t('Reference images'), t('The reference images in use')],
  guides: [t('ControlNet'), t('Pose, depth, outline and the rest the pictures follow')],
  regions: [t('Regional Prompter'), t('The frame split into regions, each with its own prompt')],
  prompt: [t('Full prompt'), t('The prompt and the styles put together, each tag once')],
  held: [t('Full negative prompt'), t('The full negative prompt, and the tags left out of it')],
  tool: [t('Tool'), t('What the chosen tool adds to the picture: bones, a model or a mask')],
  guide: [t('ControlNet'), t('Depth, skeleton or outline from the same marks')],
  draft: [t('Draft'), t('Colour, roundness and light of what is drawn')],
  strength: [t('Strength'), t('How much the model redraws each kind of fix')],
  run: [t('Model pass'), t('Prompt, steps, seed and sampler of the fix')],
})
