import type { CivitaiItem, CivitaiPicture, FileKind, ModelEntry, Options, SheetRequest } from '@/types'
import { settingNamed } from '@/lib/axes'
import { t } from '@/lib/i18n'
import { FIT_WORDS, sameLine } from '@/lib/loras'
import { civitaiNames } from '@/lib/runs'
import type { Pin } from '@/lib/pins'

/* The Civitai station's own reckoning: the filters as Civitai takes them, the
 * tags of a result from the models index, and an example's settings as a request. */

/** The folders files go to, as the page names them. */
export const FOLDER_WORDS: Record<FileKind, string> = {
  checkpoints: t('Checkpoints'),
  loras: t('LoRAs'),
  embeddings: t('Embeddings'),
  diffusion_models: t('Diffusion models'),
  text_encoders: t('Text encoders'),
  vae: t('VAEs'),
  controlnet: 'ControlNet',
  upscale_models: t('Upscalers'),
  ultralytics_bbox: t('Detectors'),
  clip_vision: 'CLIP Vision',
  other: t('Downloads'),
}

/** Civitai's model types as the page names them; one it adds later is shown by its own name. */
const TYPE_WORDS: Record<string, string> = {
  Checkpoint: t('Checkpoint'),
  LORA: 'LoRA',
  LoCon: 'LoCon',
  DoRA: 'DoRA',
  TextualInversion: t('Embedding'),
  Controlnet: 'ControlNet',
  Upscaler: t('Upscaler'),
  VAE: 'VAE',
  TextEncoder: t('Text encoder'),
  Detection: t('Detector'),
  UNet: 'UNet',
  CLIP: 'CLIP',
  CLIPVision: 'CLIP Vision',
  Hypernetwork: t('Hypernetwork'),
  AestheticGradient: t('Aesthetic gradient'),
  MotionModule: t('Motion module'),
  Poses: t('Poses'),
  Wildcards: t('Wildcards'),
  Workflows: t('Workflows'),
  ComfyWorkflows: t('ComfyUI workflows'),
  VisionLanguage: t('Vision and language'),
  LLM: 'LLM',
  Other: t('Other'),
}
export const typeWord = (type: string) => TYPE_WORDS[type] ?? type
/** The types that run here; the rest are only downloaded. */
export const RUNS = ['Checkpoint', 'LORA', 'LoCon', 'DoRA', 'TextualInversion', 'Controlnet', 'Upscaler', 'VAE', 'TextEncoder', 'Detection', 'UNet', 'CLIP']

/** The bases of the SDXL architecture, by Civitai's own spelling of them. */
export const BASES = ['Illustrious', 'NoobAI', 'SDXL 1.0', 'Pony']
/** What Civitai filters by, for when its own list cannot be read. */
export const KNOWN = {
  types: Object.keys(TYPE_WORDS),
  bases: ['Anima', 'Chroma', 'Ernie', 'Ernie Turbo', 'Flux.1 D', 'Flux.1 S', 'Flux.1 Krea', 'Flux.1 Kontext', 'Flux.2 D', 'Flux.2 Klein 9B', 'Flux.2 Klein 4B', 'HiDream', 'Hunyuan Video', 'Ideogram 4.0', 'Ideogram 4.6', 'Illustrious', 'Krea 2', 'LTXV2', 'Lumina', 'MiniMax H3', 'MiniMax H3 Image', 'MOSS Image', 'NoobAI', 'Pony', 'Pony V7', 'Qwen', 'SD 1.5', 'SD 2.1', 'SDXL 1.0', 'SDXL Hyper', 'SDXL Lightning', 'Wan Video 2.2 I2V-A14B', 'Wan Video 2.2 T2V-A14B', 'ZImageBase', 'ZImageTurbo'],
}
const bare = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')
/** Of Civitai's bases, those of the loaded checkpoint's architecture. */
export function fitting(base: string, names: string[]): string[] {
  if (base === 'SDXL') return [...BASES, ...names.filter((name) => /^SDXL/.test(name) && !BASES.includes(name))]
  const own = bare(base)
  const called = civitaiNames(base)
  return own.length < 4 ? [] : names.filter((name) => bare(name).startsWith(own) || called.includes(name))
}
export const FORMATS = [
  { value: 'SafeTensor', label: 'safetensors' },
  { value: 'GGUF', label: 'GGUF' },
  { value: 'Diffusers', label: 'Diffusers' },
  { value: 'PickleTensor', label: t('Pickle (.ckpt, .pt)') },
  { value: 'ONNX', label: 'ONNX' },
]
export const SORTS = [
  { value: 'Highest Rated', label: t('Highest rated') },
  { value: 'Most Downloaded', label: t('Most downloaded') },
  { value: 'Hot', label: t('Trending') },
  { value: 'Newest', label: t('Newest') },
  { value: 'Oldest', label: t('Oldest') },
  { value: 'Most Liked', label: t('Most liked') },
  { value: 'Most Discussed', label: t('Most discussed') },
  { value: 'Most Collected', label: t('Most collected') },
  { value: 'Most Images', label: t('Most pictures') },
  { value: 'Recently Added', label: t('Recently added') },
]
export const PERIODS = [
  { value: 'AllTime', label: t('All time') },
  { value: 'Year', label: t('Year') },
  { value: 'Month', label: t('Month') },
  { value: 'Week', label: t('Week') },
  { value: 'Day', label: t('Day') },
]

export interface Filters {
  /** Civitai's model types; none is every type. */
  types: string[]
  bases: string[]
  /** One of FORMATS, or '' for any. */
  format: string
  sort: string
  period: string
  adult: boolean
  /** A creator's name and a tag, as Civitai writes them; '' for any. */
  author: string
  tag: string
  /** Models that are here already are left out of the results. */
  hideInstalled: boolean
}

/** What the station's filters start from: the loaded checkpoint's line chooses the bases; `adult`: see adult.ts. */
export function defaultFilters(line: string, base: string, adult: boolean): Filters {
  // A family nobody has named: all of the architecture, for which of them fits is not known.
  const bases = line === 'NoobAI' || line === 'Illustrious' ? ['Illustrious', 'NoobAI'] : line === 'Pony' ? ['Pony'] : line === 'SDXL' ? ['SDXL 1.0'] : !line && base === 'SDXL' ? [...BASES] : base && base !== 'SDXL' ? fitting(base, KNOWN.bases).slice(0, 10) : []
  return { types: ['LORA', 'LoCon', 'DoRA'], bases, format: '', sort: 'Highest Rated', period: 'AllTime', adult, author: '', tag: '', hideInstalled: false }
}

const FILTERS_KEY = 'nyxdiffusion.civitai'
const OLD_KINDS: Record<string, string[]> = { Checkpoints: ['Checkpoint'], LoRAs: ['LORA', 'LoCon', 'DoRA'], Embeddings: ['TextualInversion'] }

/** The filters kept from the last opening, or null. */
export function storedFilters(): Filters | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(FILTERS_KEY) ?? 'null') as (Partial<Filters> & { kinds?: string[] }) | null
    // Kept before there were all of Civitai's types: the three kinds there were.
    const types = Array.isArray(kept?.types) ? kept.types : Array.isArray(kept?.kinds) ? kept.kinds.flatMap((kind) => OLD_KINDS[kind] ?? []) : null
    if (!kept || !types || !Array.isArray(kept.bases)) return null
    return {
      types: types.filter((one): one is string => typeof one === 'string' && /^[A-Za-z]{1,40}$/.test(one)),
      format: FORMATS.some((one) => one.value === kept.format) ? String(kept.format) : '',
      bases: kept.bases.filter((one): one is string => typeof one === 'string').slice(0, 10),
      sort: SORTS.some((one) => one.value === kept.sort) ? String(kept.sort) : 'Highest Rated',
      period: PERIODS.some((one) => one.value === kept.period) ? String(kept.period) : 'AllTime',
      adult: kept.adult !== false,
      author: typeof kept.author === 'string' ? kept.author : '',
      tag: typeof kept.tag === 'string' ? kept.tag : '',
      hideInstalled: kept.hideInstalled === true,
    }
  } catch {
    return null
  }
}

/** Whether the base models kept were chosen, and not only what went with the checkpoint then. */
export function basesChosen(): boolean {
  try {
    const kept = JSON.parse(window.localStorage.getItem(FILTERS_KEY) ?? 'null') as { basesChosen?: boolean } | null
    return !!kept && kept.basesChosen !== false
  } catch {
    return false
  }
}

export function keepFilters(filters: Filters, basesChosen: boolean) {
  try {
    window.localStorage.setItem(FILTERS_KEY, JSON.stringify({ ...filters, basesChosen }))
  } catch {
    // Without storage the filters start from their defaults next time.
  }
}

/** The search's query as the server takes it (all strings, lists at commas). */
export function searchQuery(filters: Filters, words: string, cursor = ''): Record<string, string> {
  const query: Record<string, string> = {
    types: filters.types.join(','),
    baseModels: filters.bases.join(','),
    sort: filters.sort,
    period: filters.period,
    nsfw: filters.adult ? 'true' : 'false',
    limit: '40',
  }
  if (words.trim()) query.query = words.trim()
  if (filters.author.trim()) query.username = filters.author.trim()
  if (filters.format) query.format = filters.format
  if (filters.tag.trim()) query.tag = filters.tag.trim()
  if (cursor) query.cursor = cursor
  if (!query.types) delete query.types
  if (!query.baseModels) delete query.baseModels
  return query
}

/** A count as a few characters: 41.2k, 1.3M. */
export function shortCount(count: number | undefined): string {
  const value = count ?? 0
  if (value >= 1e6) return `${(value / 1e6).toFixed(1).replace(/\.0$/, '')}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(1).replace(/\.0$/, '')}k`
  return String(value)
}

/** A size in bytes as a few characters: 218 MB, 6.5 GB. */
export function shortSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** The tag on a result's picture, from the index only: nothing is sent to Civitai for it. */
export function tileTag(item: CivitaiItem, index: ModelEntry[]): 'installed' | 'newer version' | '' {
  const mine = index.filter((entry) => entry.civitai?.model === item.id)
  if (!mine.length) return ''
  return item.latest && !mine.some((entry) => entry.civitai?.version === item.latest) ? 'newer version' : 'installed'
}

/** What a Civitai base is here: the base a file is read as and its line; null for one not known. */
function baseHere(name: string): { base: string; line: string } | null {
  if (/noob/i.test(name)) return { base: 'SDXL', line: 'NoobAI' }
  if (/illustrious/i.test(name)) return { base: 'SDXL', line: 'Illustrious' }
  if (/^pony$/i.test(name)) return { base: 'SDXL', line: 'Pony' }
  if (/^sdxl/i.test(name)) return { base: 'SDXL', line: '' }
  if (/^sd 1/i.test(name)) return { base: 'SD 1.5', line: '' }
  return null
}

/** Whether two of Civitai's bases are one family: what is made for one goes with the other. */
export function sameFamily(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || bare(a) === bare(b)) return true // one that is not named is not said to differ
  const [one, other] = [baseHere(a), baseHere(b)]
  if (!one || !other || one.base !== other.base) return false
  return one.line && other.line ? sameLine(one.line, other.line) : one.line === other.line
}
/** Whether two bases are at least of one architecture: a model for one loads with the other. */
export function sameArchitecture(a: string, b: string): boolean {
  const [one, other] = [baseHere(a), baseHere(b)]
  return !!one && !!other && one.base === other.base
}

/** Why a LoRA or an embedding is for another base than the loaded checkpoint, as far as both are known; '' when it is not. */
export function forAnother(item: Pick<CivitaiItem, 'kind' | 'baseModel'>, loaded: { base: string; line: string }): string {
  const own = item.kind === 'checkpoints' || !item.kind ? null : baseHere(item.baseModel ?? '')
  if (!own || !loaded.base) return ''
  if (own.base !== loaded.base) return FIT_WORDS.no
  return item.kind === 'loras' && !!own.line && !!loaded.line && !sameLine(own.line, loaded.line) ? FIT_WORDS.architecture : ''
}

/** Civitai's levels over 2 are for adults. */
export const forAdults = (level: number | null | undefined) => (level ?? 0) > 2

/** A Civitai sampler or schedule name as this host has it, or '' when it has neither name. On
 * ComfyUI `names` maps its own names to the A1111 family's; the A1111 family takes its own. Other
 * programs' names are known from the table the plot's lists go by. */
function hostName(kind: 'sampler' | 'scheduler', given: string, options: Options): string {
  const [list, names] = [options[`${kind}s`], options.names?.[kind]]
  const word = given.trim().toLowerCase()
  const own = list.find((name) => name.toLowerCase() === word)
  if (own) return own
  const mapped = Object.entries(names ?? {}).find(([name, a1111]) => a1111.toLowerCase() === word && list.includes(name))
  if (mapped) return mapped[0]
  const other = settingNamed(kind, given, options)
  return (Object.keys(other ?? {}).length === 1 && other?.[kind]) || ''
}

/** Schedules the A1111 family once wrote at the end of a sampler's name (`DPM++ 2M Karras`). */
const OLD_SCHEDULES = ['Karras', 'Exponential', 'SGM Uniform', 'Polyexponential', 'Simple', 'Uniform', 'Normal', 'Beta']

/** An example's settings as changes of the request, and the notice that says what was taken. */
export function exampleRequest(settings: CivitaiPicture['settings'], options: Options, left: Pin[] = []): { changes: Partial<SheetRequest>; notice: string } {
  const changes: Partial<SheetRequest> = {}
  const said: string[] = []
  const lost: string[] = []
  if (typeof settings.prompt === 'string') {
    changes.prompt = settings.prompt
    said.push(t('prompt'))
  }
  if (typeof settings.negative === 'string') {
    changes.negative = settings.negative
    said.push(t('negative prompt'))
  }
  if (typeof settings.width === 'number' && typeof settings.height === 'number') {
    changes.width = settings.width
    changes.height = settings.height
    if (!left.includes('size')) said.push(`${settings.width} × ${settings.height}`)
  }
  if (typeof settings.steps === 'number') {
    changes.steps = Math.round(settings.steps)
    if (!left.includes('steps')) said.push(t('{0} {0|step|steps}', changes.steps))
  }
  if (typeof settings.cfg === 'number') {
    changes.cfg = settings.cfg
    if (!left.includes('cfg')) said.push(`CFG ${settings.cfg}`)
  }
  if (typeof settings.guidance === 'number' && settings.guidance > 0) {
    changes.guidance = settings.guidance
    said.push(`Distilled CFG ${settings.guidance}`)
  }
  if (typeof settings.clipSkip === 'number' && settings.clipSkip >= 1 && settings.clipSkip <= 12) {
    changes.clipSkip = Math.round(settings.clipSkip)
    said.push(t('clip skip {0}', changes.clipSkip))
  }
  let sampler = settings.sampler ?? ''
  let scheduler = settings.scheduler ?? ''
  if (sampler && !scheduler) {
    const old = OLD_SCHEDULES.find((name) => sampler.endsWith(` ${name}`))
    if (old && !hostName('sampler', sampler, options)) {
      scheduler = old
      sampler = sampler.slice(0, -old.length - 1)
    }
  }
  if (sampler) {
    const name = hostName('sampler', sampler, options)
    if (name) {
      changes.sampler = name
      if (!left.includes('sampler')) said.push(sampler)
    } else lost.push(t('Its sampler “{0}” is missing from this engine.', sampler))
  }
  if (scheduler) {
    const name = hostName('scheduler', scheduler, options)
    if (name) {
      changes.scheduler = name
      if (!left.includes('scheduler')) said.push(scheduler)
    } else lost.push(t('Its schedule “{0}” is missing from this engine.', scheduler))
  }
  if (settings.seed !== undefined) {
    changes.seed = settings.seed
    if (!left.includes('seed')) said.push(t('seed {0}', settings.seed))
  }
  const notice = [t('Copied from the example: {0}. Styles and references removed.', said.join(', ') || 'nothing'), ...lost.map((line) => `· ${line}`)].join(' ')
  return { changes, notice }
}

/** The rows of an example's settings box: only what it has. */
export function settingsRows(settings: CivitaiPicture['settings']): { label: string; value: string; long?: boolean }[] {
  const rows: { label: string; value: string; long?: boolean }[] = []
  if (settings.steps !== undefined) rows.push({ label: t('Steps'), value: String(settings.steps) })
  if (settings.cfg !== undefined) rows.push({ label: 'CFG', value: String(settings.cfg) })
  if (settings.sampler) rows.push({ label: t('Sampler'), value: [settings.sampler, settings.scheduler].filter(Boolean).join(', ') })
  if (settings.width && settings.height) rows.push({ label: t('Size'), value: `${settings.width} × ${settings.height}` })
  if (settings.seed !== undefined) rows.push({ label: t('Seed'), value: String(settings.seed) })
  if (settings.prompt) rows.push({ label: t('Prompt'), value: settings.prompt, long: true })
  if (settings.negative) rows.push({ label: t('Negative prompt'), value: settings.negative, long: true })
  return rows
}

/** Whether a Civitai picture is a video. */
export const isVideo = (url: string) => /\.(mp4|webm|mov)(\?|$)/i.test(url)

/** Tiles show 160 px, the model page's examples 128 px: twice that for sharp screens. */
export const TILE_WIDTH = 320
export const EXAMPLE_WIDTH = 256

/**
 * A smaller copy of a Civitai picture, made by Civitai's image server, so a tile does not load the
 * original (often a 1–8 MB PNG); a still frame for a video. Any other address comes back as it is.
 */
export function sized(url: string, width: number): string {
  const found = /^(https:\/\/image\.civitai\.com\/[^/]+\/[^/]+\/)(?:[^/]*=[^/]*\/)?([^/?#]+)$/.exec(url)
  if (!found) return url
  return `${found[1]}${isVideo(url) ? 'anim=false,transcode=true,' : ''}width=${width}/${found[2]}`
}

/** The address a picture of the Catalog's sites is loaded from: by way of the app's server, so that
 * the proxy set in Settings holds for it too (app/server/src/catalog_pictures.rs). */
export const outside = (url: string) => (/^https:\/\//i.test(url) ? `/nyxdiffusion/outside?url=${encodeURIComponent(url)}` : url)

/** A small playing copy of a Civitai video, for its preview under the mouse; null for a picture. */
export function clip(url: string, width: number): string | null {
  const found = /^(https:\/\/image\.civitai\.com\/[^/]+\/[^/]+\/)(?:[^/]*=[^/]*\/)?([^/?#]+)$/.exec(url)
  return found && isVideo(url) ? `${found[1]}transcode=true,width=${width}/${found[2]}` : null
}
