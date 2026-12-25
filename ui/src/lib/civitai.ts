import type { CivitaiItem, CivitaiPicture, ModelEntry, ModelKind, Options, SheetRequest } from '@/types'
import { t } from '@/lib/i18n'
import { FIT_WORDS, sameLine } from '@/lib/loras'

/* The Civitai station's own reckoning: the filters as Civitai takes them, the
 * tags of a result from the models index, and an example's settings as a request. */

export type Kind = 'Checkpoints' | 'LoRAs' | 'Embeddings'
export const KINDS: Kind[] = ['Checkpoints', 'LoRAs', 'Embeddings']
/** The kinds as the page names them. */
export const KIND_WORDS: Record<Kind, string> = { Checkpoints: t('Checkpoints'), LoRAs: t('LoRAs'), Embeddings: t('Embeddings') }
/** Civitai's model types for each kind of the station (civitai.KINDS). */
export const TYPES: Record<Kind, string[]> = {
  Checkpoints: ['Checkpoint'],
  LoRAs: ['LORA', 'LoCon', 'DoRA'],
  Embeddings: ['TextualInversion'],
}
/** The host's folder kind of each. */
export const FOLDER_KIND: Record<Kind, ModelKind> = { Checkpoints: 'checkpoints', LoRAs: 'loras', Embeddings: 'embeddings' }
export const KIND_OF: Record<ModelKind, Kind> = { checkpoints: 'Checkpoints', loras: 'LoRAs', embeddings: 'Embeddings' }

/** The bases offered as chips, by Civitai's own spelling of them. */
export const BASES = ['Illustrious', 'NoobAI', 'SDXL 1.0', 'Pony']
export const SORTS = [
  { value: 'Highest Rated', label: t('Highest rated') },
  { value: 'Most Downloaded', label: t('Most downloaded') },
  { value: 'Newest', label: t('Newest') },
]
export const PERIODS = [
  { value: 'AllTime', label: t('All time') },
  { value: 'Year', label: t('Year') },
  { value: 'Month', label: t('Month') },
  { value: 'Week', label: t('Week') },
  { value: 'Day', label: t('Day') },
]

export interface Filters {
  kinds: Kind[]
  bases: string[]
  sort: string
  period: string
  adult: boolean
  /** A creator's name and a tag, as Civitai writes them; '' for any. */
  author: string
  tag: string
  /** Models that are here already are left out of the results. */
  hideInstalled: boolean
}

/** What the station's filters start from: the loaded checkpoint's line chooses the bases. */
export function defaultFilters(line: string, base: string): Filters {
  // A family nobody has named: all of the architecture, for which of them fits is not known.
  const bases = line === 'NoobAI' || line === 'Illustrious' ? ['Illustrious', 'NoobAI'] : line === 'Pony' ? ['Pony'] : line === 'SDXL' ? ['SDXL 1.0'] : !line && base === 'SDXL' ? [...BASES] : base === 'SD 1.5' ? ['SD 1.5'] : []
  return { kinds: ['LoRAs'], bases, sort: 'Highest Rated', period: 'AllTime', adult: true, author: '', tag: '', hideInstalled: false }
}

const FILTERS_KEY = 'nyxdiffusion.civitai'

/** The filters kept from the last opening, or null. */
export function storedFilters(): Filters | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(FILTERS_KEY) ?? 'null') as Partial<Filters> | null
    if (!kept || !Array.isArray(kept.kinds) || !Array.isArray(kept.bases)) return null
    return {
      kinds: kept.kinds.filter((kind): kind is Kind => KINDS.includes(kind as Kind)),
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

export function keepFilters(filters: Filters) {
  try {
    window.localStorage.setItem(FILTERS_KEY, JSON.stringify(filters))
  } catch {
    // Without storage the filters start from their defaults next time.
  }
}

/** The search's query as the server takes it (all strings, lists at commas). */
export function searchQuery(filters: Filters, words: string, cursor = ''): Record<string, string> {
  const query: Record<string, string> = {
    types: filters.kinds.flatMap((kind) => TYPES[kind]).join(','),
    baseModels: filters.bases.join(','),
    sort: filters.sort,
    period: filters.period,
    nsfw: filters.adult ? 'true' : 'false',
    limit: '20',
  }
  if (words.trim()) query.query = words.trim()
  if (filters.author.trim()) query.username = filters.author.trim()
  if (filters.tag.trim()) query.tag = filters.tag.trim()
  if (cursor) query.cursor = cursor
  if (!query.types) delete query.types
  if (!query.baseModels) delete query.baseModels
  return query
}

/** The line over the results: `LoRAs · made for Illustrious, NoobAI · highest rated · 20 shown`. */
export function resultsLine(filters: Filters, shown: number, all: boolean): string {
  const kinds = filters.kinds.length ? filters.kinds.join(', ') : t('Every kind')
  const bases = filters.bases.length ? t(' · made for {0}', filters.bases.join(', ')) : ''
  const sort = SORTS.find((one) => one.value === filters.sort)?.label.toLowerCase() ?? ''
  return t('{0}{1} · {2} · {3} shown{4}', kinds, bases, sort, shown, all ? ' · that is all' : '')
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
 * ComfyUI `names` maps its own names to the A1111 family's; the A1111 family takes its own. */
function hostName(given: string, list: string[], names: Record<string, string> | undefined): string {
  const word = given.trim().toLowerCase()
  const own = list.find((name) => name.toLowerCase() === word)
  if (own) return own
  const mapped = Object.entries(names ?? {}).find(([name, a1111]) => a1111.toLowerCase() === word && list.includes(name))
  return mapped?.[0] ?? ''
}

/** Schedules the A1111 family once wrote at the end of a sampler's name (`DPM++ 2M Karras`). */
const OLD_SCHEDULES = ['Karras', 'Exponential', 'SGM Uniform', 'Polyexponential', 'Simple', 'Uniform', 'Normal', 'Beta']

/** An example's settings as changes of the request, and the notice that says what was taken. */
export function exampleRequest(settings: CivitaiPicture['settings'], options: Options): { changes: Partial<SheetRequest>; notice: string } {
  const changes: Partial<SheetRequest> = {}
  const said: string[] = []
  const left: string[] = []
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
    said.push(`${settings.width} × ${settings.height}`)
  }
  if (typeof settings.steps === 'number') {
    changes.steps = Math.round(settings.steps)
    said.push(t('{0} {0|step|steps}', changes.steps))
  }
  if (typeof settings.cfg === 'number') {
    changes.cfg = settings.cfg
    said.push(`CFG ${settings.cfg}`)
  }
  if (typeof settings.clipSkip === 'number' && settings.clipSkip >= 1 && settings.clipSkip <= 12) {
    changes.clipSkip = Math.round(settings.clipSkip)
    said.push(t('clip skip {0}', changes.clipSkip))
  }
  let sampler = settings.sampler ?? ''
  let scheduler = settings.scheduler ?? ''
  if (sampler && !scheduler) {
    const old = OLD_SCHEDULES.find((name) => sampler.endsWith(` ${name}`))
    if (old && !hostName(sampler, options.samplers, options.names?.sampler)) {
      scheduler = old
      sampler = sampler.slice(0, -old.length - 1)
    }
  }
  if (sampler) {
    const name = hostName(sampler, options.samplers, options.names?.sampler)
    if (name) {
      changes.sampler = name
      said.push(sampler)
    } else left.push(t('Its sampler “{0}” is missing from this engine.', sampler))
  }
  if (scheduler) {
    const name = hostName(scheduler, options.schedulers, options.names?.scheduler)
    if (name) {
      changes.scheduler = name
      said.push(scheduler)
    } else left.push(t('Its schedule “{0}” is missing from this engine.', scheduler))
  }
  if (typeof settings.seed === 'number') {
    changes.seed = settings.seed
    said.push(t('seed {0}', settings.seed))
  }
  const notice = [t('Copied from the example: {0}. Styles and references removed.', said.join(', ') || 'nothing'), ...left.map((line) => `· ${line}`)].join(' ')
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

/** A small playing copy of a Civitai video, for its preview under the mouse; null for a picture. */
export function clip(url: string, width: number): string | null {
  const found = /^(https:\/\/image\.civitai\.com\/[^/]+\/[^/]+\/)(?:[^/]*=[^/]*\/)?([^/?#]+)$/.exec(url)
  return found && isVideo(url) ? `${found[1]}transcode=true,width=${width}/${found[2]}` : null
}
