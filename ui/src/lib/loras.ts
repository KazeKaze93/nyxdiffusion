import type { CheckpointDefaults, FitWay, LoraChip, ModelEntry, Options, SheetRequest } from '@/types'
import { regionsWords } from '@/lib/regions'
import { predictionWords } from '@/lib/sampling'
import { t } from '@/lib/i18n'

/* LoRAs as chips, the lines and bases models are made for (§3.3), a
 * checkpoint's own settings (§5.1–5.3) and the names a model goes by. The tag forms are the
 * server's: nyxdiffusion/lora_steps.py and nyxdiffusion/comfy.py `split_loras`. */

const POINT = /^\s*(-?\d+(?:\.\d+)?)\s*@\s*(\d+(?:\.\d+)?)\s*$/

/** A weight as the chip and the tag write it: two decimals at most, no trailing zeros in the tag. */
export const weightText = (weight: number) => weight.toFixed(2)
const tagNumber = (weight: number) => String(Number(weight.toFixed(2)))

/** Whether a chip's weight changes over the steps (`0@0,1@0.5`). */
export const overSteps = (chip: LoraChip) => chip.text.includes('@')

/** The trigger words a LoRA's files name: its text split at commas, trimmed, each once. */
export function triggersOf(entry: Pick<ModelEntry, 'triggers'> | undefined): string[] {
  const seen = new Set<string>()
  const made: string[] = []
  for (const word of (entry?.triggers ?? '').split(',')) {
    const clean = word.trim()
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase())
      made.push(clean)
    }
  }
  return made
}

/** The weight a LoRA starts with: the user's own, else its file's, else 1. */
export const startWeight = (entry: ModelEntry | undefined) => entry?.mine.weight ?? entry?.weight ?? 1

/** A new chip for a LoRA of the index: its weight as above, and the trigger words the user
 * kept for it, else only the first one. */
export function newChip(name: string, entry: ModelEntry | undefined): LoraChip {
  const words = triggersOf(entry)
  return { name, weight: startWeight(entry), text: '', triggers: entry?.mine.triggers ?? words.slice(0, 1) }
}

/** A chip of a tag as written; its blocks (`lbw=`) apart from its weight. */
export function chipOfTag(name: string, rest: string | undefined): LoraChip {
  const parts = (rest ?? '').split(':')
  const lbw = parts.find((part) => /^\s*lbw\s*=/i.test(part))
  const chip = plainChip(name, parts.filter((part) => part !== lbw).join(':'))
  return lbw ? { ...chip, blocks: lbw.replace(/^\s*lbw\s*=\s*/i, '').replace(/\s+/g, '') } : chip
}

function plainChip(name: string, rest: string | undefined): LoraChip {
  const text = (rest ?? '').trim()
  if (text === '') return { name, weight: 1, text: '', triggers: [] }
  const plain = Number(text)
  if (!text.includes(':') && !text.includes('@') && Number.isFinite(plain)) return { name, weight: plain, text: '', triggers: [] }
  // Another form is kept exactly as written; the chip shows its first weight.
  return { name, weight: null, text, triggers: [] }
}

/** The tag of a chip, as it goes into the words. */
export const tagOf = (chip: LoraChip) => `<lora:${chip.name}:${chip.text || tagNumber(chip.weight ?? 1)}${chip.blocks ? `:lbw=${chip.blocks}` : ''}>`

/** How a LoRA is named among the chips of the request (lib/pieces.ts). */
export const loraKey = (name: string) => `lora:${name.toLowerCase()}`

/** The tags of LoRAs in words: the name, and what is after it (nyxdiffusion/lora_names.py). */
export const LORA_TAG = /<(?:lora|lyco):([^:>]+)(?::([^>]*))?>/gi
export const hasLora = (words: string) => /<(?:lora|lyco):[^>]*>/i.test(words)

/** The weights a chip's tag gives the text encoder and the model, as written: the first two parts, or te= and unet=. */
export function twoWeights(chip: LoraChip): { te: string; model: string } {
  const placed: string[] = []
  const named: Record<string, string> = {}
  for (const part of (chip.text || String(chip.weight ?? 1)).split(':')) {
    const [, key, value] = /^\s*(te|unet|dyn|\w+)\s*=(.*)$/i.exec(part) ?? []
    if (key) named[key.toLowerCase()] = value.trim()
    else placed.push(part.trim())
  }
  const te = named.te ?? placed[0] ?? ''
  return { te: te || '1', model: (named.unet ?? placed[1]) || te || '1' }
}

/** What a LoRA weighs on the model, for the chip; null for a weight over the steps. */
export function firstWeight(chip: LoraChip): number | null {
  if (!chip.text) return chip.weight
  const model = Number(twoWeights(chip).model.split(/[,@]/)[0])
  return Number.isFinite(model) ? model : null
}

/** A chip's weight as its tile says it: one number, or the text encoder's beside the model's where they differ. */
export function weightsText(chip: LoraChip): string {
  const { te, model } = twoWeights(chip)
  const [words, drawn] = [Number(te), Number(model)]
  return chip.text && Number.isFinite(words) && Number.isFinite(drawn) && words !== drawn
    ? t('{0}, text encoder {1}', weightText(drawn), weightText(words)) : weightText(firstWeight(chip) ?? 1)
}

/** A chip's text with another weight, the text encoder's own kept (lora_names.py `with_weight`); '' where one number says it all. */
export function withWeight(chip: LoraChip, weight: number): Pick<LoraChip, 'weight' | 'text'> {
  const { te, model } = twoWeights(chip)
  const rank = chip.text.split(':').map((part) => part.trim()).filter((part) => /^dyn\s*=/i.test(part))
  const placed = chip.text.split(':').filter((part) => !part.includes('='))
  if (placed[2]?.trim()) rank.push(`dyn=${placed[2].trim()}`)
  const own = te !== model && te !== '' && Number.isFinite(Number(te))
  return own || rank.length ? { weight: null, text: [...(own ? [te] : []), String(weight), ...rank.slice(0, 1)].join(':') } : { weight, text: '' }
}

/** The name the host lists a LoRA under, for a name a tag was written with: an alias of the
 * A1111 family (what its own LoRA cards write with "Alias from file") becomes the file's name,
 * so the chip finds its LoRA in the index; any other name stays as written. */
export function loraNameOf(options: Pick<Options, 'loras' | 'loraAliases' | 'loraFiles'> | null | undefined): (name: string) => string {
  const names = new Map((options?.loras ?? []).map((name) => [name.toLowerCase(), name]))
  const aliases = new Map(Object.entries(options?.loraAliases ?? {}).map(([alias, name]) => [alias.toLowerCase(), name]))
  // One of a folder is the file there, or the only one of that name wherever it lies now (lora_names.py `find`).
  const inFolder = (name: string) => {
    const path = name.replace(/\\/g, '/').toLowerCase()
    if (!path.includes('/')) return undefined
    const own = names.get(path)
    if (own) return own
    const file = path.replace(/^\.\//, '')
    const there = Object.entries(options?.loraFiles ?? {}).find(([, one]) => one.toLowerCase() === file || one.toLowerCase().replace(/\.[^./]+$/, '') === file)
    if (there) return there[0]
    const last = file.replace(/^.*\//, '')
    const alike = [...names].filter(([one]) => [last, last.replace(/\.[^.]+$/, '')].includes(one.replace(/^.*[\\/]/, '')))
    return alike.length === 1 ? alike[0][1] : undefined
  }
  return (name) => names.get(name.toLowerCase()) ?? aliases.get(name.toLowerCase()) ?? inFolder(name) ?? name
}

/** What is wrong with a chip's weight over the steps, in the server's sentence; '' for nothing. */
export function scheduleProblem(chip: LoraChip): string {
  if (!overSteps(chip)) return ''
  const { te, model } = twoWeights(chip)
  for (const part of [...new Set([te, model])].filter((one) => one.includes('@')).flatMap((one) => one.split(','))) {
    if (!POINT.test(part)) return t('Write LoRA weight changes as WEIGHT@WHEN, e.g. 0@0,1@0.5. \'{0}\' is invalid.', part.trim())
  }
  return ''
}

/** The chips' first problem that stops a sheet, in one line; '' when there is none. */
export function chipsBlock(request: SheetRequest | null): string {
  for (const chip of request?.loras ?? []) {
    const why = scheduleProblem(chip)
    if (why) return why
  }
  return ''
}

// ------------------------------------------------------------------ names of models

/** The host's name of a checkpoint as a path to match the index's file by: no [hash], forward slashes, lower case. */
const hostPath = (name: string) =>
  name
    .replace(/\s*\[[0-9a-fA-F]+\]\s*$/, '')
    .replace(/\\/g, '/')
    .toLowerCase()

/** The index's entry of a checkpoint the host names so, as the server matches them (web.py
 * `_checkpoints_by_name`): by its path, else by the file's name alone. */
export function entryOfCheckpoint(name: string, entries: ModelEntry[]): ModelEntry | undefined {
  const path = hostPath(name)
  const file = path.replace(/^.*\//, '')
  return entries.find((entry) => entry.file.toLowerCase() === path) ?? entries.find((entry) => entry.file.toLowerCase().replace(/^.*\//, '') === file)
}

/** How a spot of a picture can be made to fit what is around it, by the checkpoint it is gone
 * over with: its own, or the one in use where its own is gone (web.py `_fit_way`). */
export function fitWayOf(options: Options | null, model: string): FitWay {
  const fits = options?.repaint.fits ?? {}
  const file = (name: string) => hostPath(name).replace(/^.*\//, '')
  const own = model in fits ? model : Object.keys(fits).find((name) => file(name) === file(model))
  return fits[own ?? options?.model ?? ''] ?? ''
}

/** A model as a few words: its file without the folder, the ending and the hash. */
export const shortName = (name: string) =>
  name
    .replace(/^.*[\\/]/, '')
    .replace(/\s*\[[0-9a-f]+\]$/i, '')
    .replace(/\.(safetensors|sft|ckpt|gguf|pt|pth|bin)$/i, '')

/** How an embedding is written in the words: `embedding:NAME`, its path in the embeddings
 * folder with the ending left out. */
export const embeddingWord = (entry: ModelEntry) => `embedding:${entry.file.replace(/\.[^./]+$/, '')}`

// ------------------------------------------------------------------ bases and lines

/** The lines told by a file's name or header (model_index.LINES); a user may name others (FamilyChoice). */
export const LINES = ['NoobAI', 'Illustrious', 'Pony', 'Animagine']
/** NoobAI is built on Illustrious: their LoRAs work with each other's checkpoints. */
const lineGroup = (line: string) => (line === 'NoobAI' ? t('Illustrious') : line)
export const sameLine = (a: string, b: string) => lineGroup(a) === lineGroup(b)

/** The kind of model a family of ComfyUI's own is, as the index names bases. */
const FAMILY_BASES: Record<string, string> = { anima: 'Anima', zimage: 'Z-Image', flux2klein: 'FLUX.2', qwenimage21: 'Qwen-Image 2.1', krea2: 'Krea 2', mossimage: 'MOSS-Image', flux1: 'FLUX.1', flux1schnell: 'FLUX.1', h3image: 'MiniMax H3 Image', qwenimage: 'Qwen-Image', flux3klein: 'FLUX.3', flux3kleinbase: 'FLUX.3', chroma: 'Chroma', ernie: 'ERNIE-Image', ideogram4: 'Ideogram 4', ideogram46: 'Ideogram 4.6' }

/** Whether a model is an Anima, one trained further from it included: told by its file, not by its name. */
export const isAnima = (options: Options | null, model: string) => options?.modelDefaults?.[model]?.family === 'anima'

/** What the model of the next sheet is made for: its base (SDXL, Anima...) and its line. */
export function madeFor(options: Options | null, model: string, checkpoints: ModelEntry[]): { base: string; line: string } {
  const family = options?.modelDefaults?.[model]?.family
  if (family && family !== 'other') return { base: FAMILY_BASES[family] ?? family, line: '' } // of one only the core knows the index says it
  const entry = entryOfCheckpoint(model, checkpoints)
  return { base: entry?.base ?? '', line: options?.checkpointLines?.[model] ?? '' }
}

/** The family (`base`) of a checkpoint by its file's name, for the places that know only the name
 * a picture was made with; '' for one that is not on the disk any more or says nothing. */
export function basesByFile(options: Options | null, checkpoints: ModelEntry[]): (name: string) => string {
  const file = (name: string) => hostPath(name).replace(/^.*\//, '')
  const bases = new Map(checkpoints.map((entry) => [file(entry.file), entry.base]))
  for (const name of options?.models ?? []) {
    const { base } = madeFor(options, name, checkpoints)
    if (base) bases.set(file(name), base)
  }
  // The A1111 family writes a checkpoint into its pictures without the ending of its file.
  const bare = new Map([...bases].map(([name, base]) => [shortName(name), base]))
  return (name) => bases.get(file(name)) ?? bare.get(file(name)) ?? ''
}

/** A family nobody has named, as a filter keeps it. */
export const NO_BASE = '\u0000none'

/** The families of the checkpoints pictures were made with, for a filter, and what each asks for. */
export function familiesOf(models: { name: string; count: number }[], baseOf: (name: string) => string) {
  const found = new Map<string, { count: number; names: string[] }>()
  for (const { name, count } of models) {
    const base = baseOf(name) || NO_BASE
    const row = found.get(base) ?? { count: 0, names: [] }
    found.set(base, { count: row.count + count, names: [...row.names, name] })
  }
  const options = [...found]
    .sort(([a, one], [b, two]) => Number(a === NO_BASE) - Number(b === NO_BASE) || two.count - one.count || a.localeCompare(b))
    .map(([base, { count }]) => ({ value: base, label: base === NO_BASE ? t('not stated') : base, count }))
  return { options, names: (base: string) => found.get(base)?.names ?? [] }
}

/** The blocks of the Anima models: as it was published (2B), and trained further with more of them (2.9B). */
const ANIMA = { 28: '2B', 40: '2.9B' } as Record<number, string>
/** Which Anima the user says a LoRA was made for, as the tag writes it (lora_blocks.py). */
export const ANIMA_KINDS = Object.values(ANIMA)

/** What a LoRA for Anima 2B does on a 2.9B model, and the like, in one line; '' when there is nothing to say.
 * `choice`: the user may say which it is for. Its numbers are moved by the engine (anima_blocks.py). */
export function animaNote(entry: ModelEntry | undefined, options: Options | null, model: string, said?: string): { note: string; choice: boolean } {
  const blocks = options?.modelDefaults?.[model]?.blocks
  if (!blocks || entry?.base !== 'Anima' || entry.blocks == null) return { note: '', choice: false }
  if (blocks === 40 && entry.blocks < 40) {
    const kind = said && ANIMA_KINDS.includes(said) ? said : ANIMA[entry.blocks]
    const note =
      kind === '2B' ? t('Made for Anima 2B: NyxDiffusion puts it on the matching blocks of this 2.9B model.')
        : kind ? '' : t('Its file does not say whether it was made for Anima 2B or 2.9B, so it is used as one for 2.9B. If pictures come out washed out, choose 2B in its settings.')
    return { note, choice: true }
  }
  const other = entry.blocks !== blocks && ANIMA[entry.blocks]
  return { note: other ? t('Made for Anima {0}. This model has another number of blocks, so it works only in part.', other) : '', choice: false }
}

/** What a model makes, by its base; '' when its file does not say. */
export type Makes = 'pictures' | 'video' | 'audio' | 'mesh'
export const MAKES: Makes[] = ['pictures', 'video', 'audio', 'mesh']
export const makesOf = (entry: Pick<ModelEntry, 'base'>): Makes | '' => (!entry.base ? '' : entry.base === 'Video' ? 'video' : entry.base === 'Audio' ? 'audio' : entry.base === '3D' ? 'mesh' : 'pictures')
/** Checkpoints of the others work in stations of their own. */
export const makesPictures = (entry: ModelEntry) => ['', 'pictures'].includes(makesOf(entry))

/** Why a model is for another base than the model of the next sheet, as its line on a tile
 * ('made for Pony'); '' when it is not, or when that cannot be told. A model whose base is not
 * known is never one; lines count only when both are known (decisions 8 and 9). */
export function otherBase(entry: Pick<ModelEntry, 'kind' | 'base' | 'line'>, against: { base: string; line: string }): string {
  if (entry.base && against.base && entry.base !== against.base) return t('made for {0}', entry.base)
  if (entry.kind === 'loras' && entry.line && against.line && !sameLine(entry.line, against.line)) return t('made for {0}', entry.line)
  return ''
}

/** How a model goes with the one of the next sheet. `family`: one architecture and one family;
 * `architecture`: the same architecture, but another family, or a family nobody has named: it
 * loads, and what comes out is not promised; `no`: another architecture, it does not work;
 * '' when the base of either is not known, or the line of a video model. Only SDXL parts into families. */
export type Fit = 'family' | 'architecture' | 'no' | ''
/** MiniMax H3 Image is MiniMax H3, the video model, trained on for pictures: the same layers, so a LoRA of one loads on the other. */
const isH3 = (one: { base: string; line: string }) => one.base === 'MiniMax H3 Image' || (one.base === 'Video' && one.line === 'MiniMax H3')
/** Qwen-Image, its Edit and its Layered have the same layers too. */
const isQwen = (one: { base: string }) => ['Qwen-Image', 'Qwen-Image-Edit', 'Qwen-Image-Layered'].includes(one.base)
export function fitOf(own: { base: string; line: string }, against: { base: string; line: string }): Fit {
  if (!own.base || !against.base) return ''
  if (own.base !== against.base) return (isH3(own) && isH3(against)) || (isQwen(own) && isQwen(against)) ? 'architecture' : 'no'
  // Video models part by what their layers are: a LoRA of one does nothing on another.
  if (own.base === 'Video') return !own.line || !against.line ? '' : own.line === against.line ? 'family' : 'no'
  return own.base !== 'SDXL' || (!!own.line && !!against.line && sameLine(own.line, against.line)) ? 'family' : 'architecture'
}
/** The same in words, for a title. */
export const FIT_WORDS: Record<Exclude<Fit, ''>, string> = {
  family: t('Same family as the checkpoint in use.'),
  architecture: t('Same architecture as the checkpoint in use, but not the same family for certain: it will load, the result is not guaranteed.'),
  no: t('Another architecture than the checkpoint in use: it does not work with it.'),
}

/** The same for the model of a video, which is no checkpoint. */
export const fitWords = (fit: Exclude<Fit, ''>, film: boolean) =>
  !film ? FIT_WORDS[fit] : fit === 'no' ? t('Made for another model: it does not work with the video model in use.')
    : fit === 'architecture' ? t('Same architecture as the video model in use, but another family: it will load, the result is not guaranteed.') : t('Made for the video model in use.')

// ------------------------------------------------------------------ the finishing sentence

/** How finishing is said everywhere on the page, as the tray says it:
 * `Lanczos × 1.5 · denoising strength 0.4 · details: face, hands`. A part not given is left out;
 * `details` is the names of the steps that are on, or `'off'`. */
/** The detailers of the host by name, as the page says them; a name of one's own stays. */
const DETAILERS: Record<string, string> = { parts: t('body parts'), face: t('face'), hands: t('hands') }
export const detailerName = (name: string) => DETAILERS[name] ?? name

export function finishingSentence(how: {
  upscaler?: string
  scale?: number
  denoise?: number
  steps?: number
  enlargeOnly?: boolean
  tiles?: boolean
  details?: string[] | 'off'
  poseKept?: boolean
}): string {
  return [
    how.scale !== undefined ? `${how.upscaler || t("the engine's upscaler")} × ${how.scale}` : how.upscaler || '',
    how.enlargeOnly ? t('enlarge only') : how.denoise !== undefined ? t('denoising strength {0}', how.denoise) : '',
    how.steps && !how.enlargeOnly ? t('{0} {0|step|steps}', how.steps) : '',
    how.tiles && !how.enlargeOnly ? t('in tiles') : '',
    how.details === 'off' ? t('details off') : how.details?.length ? t('details: {0}', how.details.map(detailerName).join(', ')) : '',
    how.poseKept && !how.enlargeOnly ? t('pose kept') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Why a picture is finished the plain way though tiles are asked, in a few words, or ''. As
 * the server's `tiled.conflict()` judges it, read from what the picture was made with; the
 * server stays the judge. */
export function plainWay(params: { regions?: { prompts?: string[] } | null; sampling?: Record<string, unknown> | null; refs?: { kind?: string }[]; controls?: { type?: string }[] }, poseKept: boolean): string {
  const regions = params.regions
  if (regions && Object.keys(regions).length) {
    return (regions.prompts ?? []).some(hasLora) ? t('a LoRA in a region') : t('regions')
  }
  if (params.sampling && 'hypertile' in params.sampling) return t('HyperTile')
  if (poseKept && ((params.refs ?? []).some((pick) => pick.kind === 'pose') || (params.controls ?? []).some((unit) => unit.type === 'pose'))) return t('a pose kept')
  return ''
}

/** What a job says of a checkpoint that was not certain: several files here have its name, or the one here is another. */
export const checkpointSaid = (notes?: { alike?: [string, string]; other?: [string, string] } | null) =>
  [
    notes?.alike && t('Several checkpoints here are called {0}: {1} was used.', notes.alike[0], notes.alike[1]),
    notes?.other && t('The checkpoint {0} here is another file than the one the picture was made with.', notes.other[1]),
  ]
    .filter(Boolean)
    .join(' ')

/** What a job says of LoRAs whose file gives a strength that could not be read. */
export const unscaledSaid = (notes?: { loras_unscaled?: string[] } | null) =>
  notes?.loras_unscaled?.length
    ? t('The strength given in the file of {0} could not be read, so it may act stronger or weaker than its author meant. Set its weight by eye.', notes.loras_unscaled.join(', '))
    : ''

/** The server's sentence of why a picture went the plain way, in the same few words. */
export function plainWhy(sentence: string): string {
  if (/LoRA in a region/i.test(sentence)) return t('a LoRA in a region')
  if (/HyperTile/i.test(sentence)) return t('HyperTile')
  if (/pose/i.test(sentence)) return t('a pose kept')
  if (/regions/i.test(sentence)) return t('regions')
  return sentence
}

/** The detail steps a finishing has on: undefined when the host has none, `'off'` when it is off. */
export function detailsOn(
  finish: { detail?: boolean; steps?: Record<string, { on?: boolean }> },
  steps: { name: string }[],
): string[] | 'off' | undefined {
  if (!steps.length) return undefined
  const on = steps.filter((step) => finish.steps?.[step.name]?.on ?? true).map((step) => step.name)
  return finish.detail && on.length ? on : 'off'
}

// ------------------------------------------------------------------ a checkpoint's own settings

/** A checkpoint's own settings as the line under `Model` says them: only what it has, in the
 * form's order; a sampler or upscaler the host lacks is left out and named in `missing`. */
export function ownSettingsLine(own: CheckpointDefaults, options: Options): { line: string; missing: string[] } {
  const parts: string[] = []
  const missing: string[] = []
  if (own.width !== undefined && own.height !== undefined) parts.push(`${own.width} × ${own.height}`)
  if (own.steps !== undefined) parts.push(t('{0} {0|step|steps}', own.steps))
  if (own.cfg !== undefined) parts.push(`CFG ${own.cfg}`)
  if (own.guidance !== undefined) parts.push(`Distilled CFG ${own.guidance}`)
  if (own.sampler) {
    if (options.samplers.includes(own.sampler)) parts.push(own.sampler)
    else missing.push(t('Sampler “{0}” is not available. The current sampler stays selected.', own.sampler))
  }
  if (own.scheduler) {
    if (options.schedulers.includes(own.scheduler)) parts.push(own.scheduler)
    else missing.push(t('Schedule type “{0}” is missing. The form uses its current one.', own.scheduler))
  }
  let upscaler = own.upscaler
  if (upscaler && !options.upscalers.includes(upscaler)) {
    missing.push(t('Upscaler “{0}” is missing. Hires fix uses the current upscaler.', upscaler))
    upscaler = undefined
  }
  const finishing = finishingSentence({ upscaler, scale: own.scale, denoise: own.denoise })
  if (finishing) parts.push(t('Hires fix {0}', finishing))
  return { line: parts.join(' · '), missing }
}

/** The form's values a checkpoint's own settings set, those the host has. */
export function ownFormValues(own: CheckpointDefaults, options: Options): Partial<SheetRequest> {
  const made: Partial<SheetRequest> = {}
  if (own.steps !== undefined) made.steps = own.steps
  if (own.cfg !== undefined) made.cfg = own.cfg
  if (own.guidance !== undefined) made.guidance = own.guidance
  if (own.sampler && options.samplers.includes(own.sampler)) made.sampler = own.sampler
  if (own.scheduler && options.schedulers.includes(own.scheduler)) made.scheduler = own.scheduler
  if (own.width !== undefined) made.width = own.width
  if (own.height !== undefined) made.height = own.height
  return made
}

/** The size a model draws whole: its family's, or the usual one of what it was made for. */
export function modelSize(options: Options, model: string): { width: number; height: number } {
  const { width, height } = options.modelDefaults?.[model] ?? { ...options.defaults, ...options.usualSizes?.[model] }
  return { width, height }
}

/** The settings to make a picture with this checkpoint: its own over its family's, or over the usual ones
 * with the size it was made for. `whose`: the strongest of them that says anything. */
export function recommendedOf(options: Options, model: string): { values: CheckpointDefaults; whose: 'own' | 'family' | 'usual' } {
  const family = options.modelDefaults?.[model]
  const own = options.checkpointDefaults?.[model]
  const { steps, cfg, sampler, scheduler, width, height } = family ?? { ...options.defaults, ...options.usualSizes?.[model] }
  const values = { steps, cfg, sampler, scheduler, width, height, ...own }
  return { values, whose: own && Object.keys(ownFormValues(own, options)).length ? 'own' : family ? 'family' : 'usual' }
}

/** What changed between two forms, as the notice says it: `30 steps, CFG 6`. */
export function changesLine(before: SheetRequest, after: SheetRequest): string {
  const parts: string[] = []
  if (before.steps !== after.steps) parts.push(t('{0} {0|step|steps}', after.steps))
  if (before.cfg !== after.cfg) parts.push(`CFG ${after.cfg}`)
  if (before.guidance !== after.guidance && after.guidance) parts.push(`Distilled CFG ${after.guidance}`)
  if (before.sampler !== after.sampler) parts.push(after.sampler)
  if (before.scheduler !== after.scheduler) parts.push(after.scheduler)
  if (before.width !== after.width || before.height !== after.height) parts.push(`${after.width} × ${after.height}`)
  return parts.join(', ')
}

/** The settings of the next sheet as a sentence, ending with the second model (§5.4). */
export function settingsSentence(request: SheetRequest, loaded: string, regionCount: number) {
  return [
    shortName(request.model || loaded),
    `${request.width} × ${request.height}`,
    t('{0} {0|step|steps}', request.steps),
    `CFG ${request.cfg}`,
    request.guidance ? `Distilled CFG ${request.guidance}` : '',
    request.shift ? t('shift {0}', request.shift) : '',
    request.prediction ? predictionWords(request.prediction) : '',
    request.sampler,
    request.regions ? regionsWords(request.regions, false) : regionCount ? t('regions {0}', regionCount) : '',
    secondModelWords(request),
    request.seamless === 'across' ? t('360° panorama') : request.seamless ? t('seamless') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The second model as the settings sentence ends with it: `then nyx_v1 from 50%`, `mixed with nyx_v1 at 50%`. */
export const secondModelWords = (request: SheetRequest) =>
  request.switch
    ? t('then {0} from {1}%', shortName(request.switch.model), Math.round(request.switch.at * 100))
    : request.mix
      ? t('mixed with {0} at {1}%', shortName(request.mix.model), Math.round(request.mix.ratio * 100))
      : ''
