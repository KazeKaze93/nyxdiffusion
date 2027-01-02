import { loraKey, loraNameOf, tagOf } from '@/lib/loras'
import { t } from '@/lib/i18n'
import { piecesIn, settle, unwritten } from '@/lib/pieces'
import { without } from '@/lib/sampling'
import { asSeed } from '@/lib/seeds'
import type { CardRef, FinishHow, LoraChip, Options, RecipePart, SheetRequest } from '@/types'

/** What stands in the prompt panel, kept in the browser from one start to the next: the prompt,
 * styles, LoRAs, ControlNet, regions, reference images and the generation settings. */

const KEY = 'nyxdiffusion.session'
const ON_KEY = 'nyxdiffusion.restoreSession'

/** What a start brings back: all of the form and the results, only the model with its LoRAs and the
 * generation settings, or nothing. */
export type Restore = 'all' | 'model' | 'nothing'
/** As they are kept: '1' and '0' are those of the switch this was before. */
const KEPT_AS: Record<Restore, string> = { all: '1', model: 'model', nothing: '0' }

/** All of it unless chosen otherwise. */
export const storedRestore = (): Restore => {
  try {
    const kept = window.localStorage.getItem(ON_KEY)
    return kept === KEPT_AS.nothing ? 'nothing' : kept === KEPT_AS.model ? 'model' : 'all'
  } catch {
    return 'all'
  }
}

const BEGUN_KEY = 'nyxdiffusion.begun'

/** A start of the program: true at the first page of a window, not when the page is loaded anew in it
 * (F5, the engine started again). The browser keeps `sessionStorage` as long as the window lives, and the
 * program's window lives as long as the program does. The same answer until the page is left. */
let first: boolean | undefined
export const firstOfWindow = () => {
  try {
    return (first ??= !window.sessionStorage.getItem(BEGUN_KEY))
  } catch {
    return (first ??= false)
  }
}
/** The page has opened: from now on it is only loaded anew in this window. */
export const windowBegun = () => {
  try {
    window.sessionStorage.setItem(BEGUN_KEY, '1')
  } catch {
    // A browser that keeps nothing has no last place either.
  }
}

/** What is not to come back is forgotten at once. */
export const chooseRestore = (what: Restore, request: SheetRequest | null, loaded = '', pins: string[] = [], from: From = {}) => {
  try {
    window.localStorage.setItem(ON_KEY, KEPT_AS[what])
    if (what !== 'nothing' && request) keepSession(request, loaded, pins, from)
    else window.localStorage.removeItem(KEY)
  } catch {
    // A browser that keeps nothing: every start is a fresh one.
  }
}

/** What of a form is the model with its LoRAs and the generation settings. */
const SETTINGS = ['model', 'vae', 'clipSkip', 'width', 'height', 'count', 'batch', 'steps', 'cfg', 'guidance', 'sampler', 'scheduler', 'seed', 'variation', 'subseed', 'shift', 'prediction', 'sampling', 'switch', 'mix', 'transparent', 'seamless', 'asWritten'] as const

/** What of a request a recipe wrote: its words, and what else of it stands beside the settings. */
const WORDS = ['prompt', 'negative', 'cards', 'loras', 'pieces', 'regions'] as const
type Words = Pick<SheetRequest, (typeof WORDS)[number]>

/** The recipe the form was set from, as it came: what was typed after it is not in it. */
export interface Applied {
  id: string
  name: string
  /** Absent where its words were not taken. */
  words?: Words
  /** The ids of its ControlNet and reference images, where its settings were taken. */
  pictures?: string[]
  /** Hires fix was set from it too. */
  finish?: boolean
}
/** What the form was set from, and Hires fix as it stands now. */
export interface From {
  applied?: Applied | null
  finish?: FinishHow | null
}

/** What `request` took from a recipe, just filled in from it. */
export function appliedOf(recipe: { id: string; name: string }, request: SheetRequest, taken: RecipePart[], finish: boolean): Applied {
  // The styles that stood in the form before are no part of it.
  const own = taken.includes('styles') ? request : { ...unwritten(request), cards: [] }
  return {
    id: recipe.id,
    name: recipe.name,
    ...(taken.includes('prompt') ? { words: Object.fromEntries(WORDS.map((key) => [key, own[key]])) as Words } : {}),
    ...(taken.includes('settings') ? { pictures: [...request.refs.map((one) => one.id), ...(request.controls ?? []).map((one) => one.ref)] } : {}),
    ...(finish ? { finish } : {}),
  }
}

const sameChip = (a: LoraChip, b: LoraChip) => a.name === b.name && a.weight === b.weight && a.text === b.text && a.blocks === b.blocks

/** The words of a recipe with the LoRAs as they stand in the form now: one taken off since goes with its
 * words, one put in since stands as its tag. */
function wordsWith(words: Words, now: LoraChip[]): Words {
  const loras = now.map((chip) => {
    const was = words.loras?.find((one) => loraKey(one.name) === loraKey(chip.name))
    return was && sameChip(was, chip) ? was : { ...chip, triggers: was?.triggers ?? [] }
  })
  return settle(words, { ...words, loras }, { words: new Map(), triggers: () => [], nameOf: (name) => name, gone: [], typed: new Set() })
}

/** That part alone, with no word typed into the prompt: its LoRAs stand in it as their tags. Without them the
 * few steps of a Turbo LoRA would come back with nothing to draw in so few. Of a form set from a recipe the
 * recipe's own words come too. */
export const settingsOnly = (request: SheetRequest, applied?: Applied | null): Partial<SheetRequest> => {
  const pictures = applied?.pictures ?? []
  const settings = {
    ...Object.fromEntries(SETTINGS.filter((key) => request[key] !== undefined).map((key) => [key, request[key]])),
    ...(pictures.length ? { refs: request.refs.filter((one) => pictures.includes(one.id)), controls: (request.controls ?? []).filter((one) => pictures.includes(one.ref)) } : {}),
  }
  if (applied?.words) return { ...settings, ...wordsWith({ ...applied.words, regions: request.regions && applied.words.regions }, request.loras ?? []) }
  const loras = (request.loras ?? []).map((chip) => ({ ...chip, triggers: [] }))
  return { ...settings, loras, prompt: loras.map(tagOf).join(', ') }
}

/** `loaded`: the checkpoint an unnamed one stands for now. After the next start another one stands for it.
 * `pins`: the pinned fields (lib/pins.ts), kept with the values they hold. */
export const keepSession = (request: SheetRequest, loaded = '', pins: string[] = [], from: From = {}) => {
  // A trial of the Merge station is not the person's own form. The recipe is kept as what it set, below:
  // its id alone would say of any words that they are the recipe's.
  const { merge: _merge, recipe, ...whole } = request
  const applied = from.applied && from.applied.id === recipe ? from.applied : null
  const kept = storedRestore() === 'model' ? settingsOnly(request, applied) : whole
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...kept, ...(kept.model || !loaded ? {} : { loaded }), ...(pins.length ? { pins } : {}), ...(applied ? { applied } : {}), ...(applied?.finish && from.finish ? { finish: from.finish } : {}) }))
  } catch {
    // No room, or no storage: the last form kept stays.
  }
}

export const readSession = (): Record<string, unknown> | null => {
  if (storedRestore() === 'nothing') return null
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? 'null')
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** The recipe a kept form was set from, and Hires fix as it stood with it; null where it is not one. */
export function appliedIn(kept: Record<string, unknown> | null, options: Pick<Options, 'finish' | 'upscalers'>): { applied: Applied; finish: FinishHow | null } | null {
  const applied = kept?.applied as Applied | undefined
  if (!isObject(applied) || typeof applied.id !== 'string' || typeof applied.name !== 'string') return null
  const words = isObject(applied.words) && typeof applied.words.prompt === 'string' && typeof applied.words.negative === 'string' && Array.isArray(applied.words.cards)
  const how = isObject(kept!.finish) && typeof kept!.finish.scale === 'number' && typeof kept!.finish.denoise === 'number' && isObject(kept!.finish.steps) ? (kept!.finish as unknown as FinishHow) : null
  const upscaler = how && options.upscalers.includes(how.upscaler) ? how.upscaler : options.finish?.upscaler
  return {
    applied: { ...applied, ...(words ? {} : { words: undefined }) },
    finish: applied.finish && how && options.finish ? { ...options.finish, ...how, upscaler: upscaler ?? '' } : null,
  }
}

/** What there is on the disk now, for what the form names. */
export interface Here {
  options: Pick<Options, 'model' | 'models' | 'loras' | 'loraAliases' | 'loraFiles' | 'samplers' | 'schedulers' | 'controls' | 'limits' | 'sampling'> & { vaes?: string[] }
  /** The ids of the reference pictures. */
  references: Set<string>
  /** Whether a style is in the packs. */
  hasCard: (card: CardRef) => boolean
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isCard = (value: unknown): value is CardRef => isObject(value) && typeof value.source === 'string' && typeof value.name === 'string'
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')

/** Every style a kept form names, its regions' too. */
export const cardsOf = (kept: Record<string, unknown>): CardRef[] => {
  const regions = isObject(kept.regions) && Array.isArray(kept.regions.cards) ? kept.regions.cards.flat() : []
  return [...(Array.isArray(kept.cards) ? kept.cards : []), ...regions].filter(isCard)
}

/** The fields that are simply absent while they are off. */
const EXTRAS = ['variation', 'subseed', 'regions', 'loras', 'sampling', 'shift', 'guidance', 'prediction', 'switch', 'mix', 'transparent', 'seamless', 'asWritten', 'merge'] as const

/** A form without them. A start takes its settings from the last batch, and what a person has
 * since taken off must not come back with those. */
export const withoutExtras = (request: SheetRequest): SheetRequest => {
  const made = { ...request }
  for (const key of EXTRAS) delete made[key]
  return made
}

/** The kept form over the one a start begins with: each field only where it is still what the
 * page can use, and the names of what is gone. */
export function restored(kept: Record<string, unknown>, base: SheetRequest, here: Here): { request: SheetRequest; missing: string[] } {
  const request = { ...base }
  const missing: string[] = []
  const gone = (name: string) => {
    if (!missing.includes(name)) missing.push(name)
  }
  for (const key of ['prompt', 'negative'] as const) if (typeof kept[key] === 'string') request[key] = kept[key]
  for (const key of ['width', 'height', 'steps', 'cfg', 'count'] as const) {
    const value = kept[key]
    const limits = here.options.limits?.[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && (!limits || (value >= limits[0] && value <= limits[1]))) request[key] = value
  }
  request.seed = asSeed(kept.seed) ?? request.seed
  const second = asSeed(kept.subseed)
  if (typeof kept.variation === 'number' && kept.variation > 0 && kept.variation <= 1 && second !== undefined) Object.assign(request, { variation: kept.variation, subseed: second })
  if (typeof kept.sampler === 'string' && here.options.samplers.includes(kept.sampler)) request.sampler = kept.sampler
  if (typeof kept.scheduler === 'string' && here.options.schedulers.includes(kept.scheduler)) request.scheduler = kept.scheduler
  const model = (name: unknown) => typeof name === 'string' && here.options.models.includes(name)
  // The one that was loaded is named where another is loaded now.
  const named = kept.model === '' && typeof kept.loaded === 'string' && kept.loaded !== here.options.model ? kept.loaded : kept.model
  let sameModel = named === ''
  if (typeof named === 'string') {
    if (sameModel || model(named)) {
      request.model = named
      sameModel = true
    } else gone(named)
  }
  for (const key of ['batch', 'clipSkip'] as const) if (Number.isInteger(kept[key]) && (kept[key] as number) >= 0) request[key] = kept[key] as number
  if (typeof kept.transparent === 'boolean') request.transparent = kept.transparent
  if (kept.asWritten === true) request.asWritten = true
  if (typeof kept.seamless === 'boolean' || kept.seamless === 'across') request.seamless = kept.seamless
  if (typeof kept.vae === 'string') {
    if (!kept.vae || here.options.vaes?.includes(kept.vae)) request.vae = kept.vae
    else gone(kept.vae)
  }
  // An option of an add-on that is not here, or is off: named, whatever the model.
  const options = here.options.sampling
  const lost = isObject(kept.sampling) && options ? Object.keys(kept.sampling).filter((name) => name.includes(':') && !options.some((one) => one.name === name)) : []
  for (const name of lost) gone(t('add-on {0}', name.split(':')[0]))
  // What goes with one model only comes back with that model.
  if (sameModel) {
    if (typeof kept.shift === 'number' && Number.isFinite(kept.shift)) request.shift = kept.shift
    if (typeof kept.guidance === 'number' && Number.isFinite(kept.guidance)) request.guidance = kept.guidance
    if (kept.prediction === 'eps' || kept.prediction === 'v' || kept.prediction === 'vz') request.prediction = kept.prediction
    if (isObject(kept.sampling)) request.sampling = (lost.length ? without(kept.sampling as SheetRequest['sampling'], lost) : kept.sampling) as SheetRequest['sampling']
    for (const [key, share] of [['switch', 'at'], ['mix', 'ratio']] as const) {
      const second = kept[key]
      if (!isObject(second) || typeof second[share] !== 'number') continue
      if (model(second.model)) Object.assign(request, { [key]: second })
      else if (typeof second.model === 'string') gone(second.model)
    }
  }
  const cards = (list: unknown): CardRef[] =>
    (Array.isArray(list) ? list : []).filter(isCard).filter((card) => {
      const there = here.hasCard(card)
      if (!there) gone(card.name)
      return there
    })
  request.cards = cards(kept.cards)
  const loras = (Array.isArray(kept.loras) ? kept.loras : []).filter(
    (chip) => isObject(chip) && typeof chip.name === 'string' && (chip.weight === null || typeof chip.weight === 'number') && typeof chip.text === 'string' && texts(chip.triggers),
  ) as NonNullable<SheetRequest['loras']>
  const nameOf = loraNameOf(here.options)
  request.loras = loras.filter((chip) => {
    const mine = nameOf(chip.name).toLowerCase()
    const there = here.options.loras.some((name) => name.toLowerCase() === mine)
    if (!there) gone(chip.name)
    return there
  })
  // The tag of a LoRA that is gone goes from the prompt; the words of a style that is gone stay, as the user's own.
  for (const name of loras.map((chip) => chip.name).filter((name) => missing.includes(name)))
    request.prompt = request.prompt.replace(new RegExp(`<(?:lora|lyco):${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(:[^>]*)?>[ \\t]*,?[ \\t]*`, 'gi'), '').replace(/[\s,]+$/, '')
  // Which words the chips wrote: found anew where something is missing.
  request.pieces = missing.length ? undefined : piecesIn(kept.pieces, { prompt: request.prompt, negative: request.negative })
  let pictures = 0
  const picture = (id: unknown): id is string => {
    const there = typeof id === 'string' && here.references.has(id)
    if (!there) pictures += 1
    return there
  }
  request.refs = (Array.isArray(kept.refs) ? kept.refs : [])
    .filter((pick) => isObject(pick) && typeof pick.kind === 'string' && typeof pick.weight === 'number' && picture(pick.id))
    .slice(0, 3) as SheetRequest['refs']
  const types = here.options.controls?.types ?? {}
  request.controls = (Array.isArray(kept.controls) ? kept.controls : [])
    .filter((guide) => {
      if (!isObject(guide) || typeof guide.type !== 'string' || typeof guide.weight !== 'number' || typeof guide.start !== 'number' || typeof guide.end !== 'number') return false
      if (!picture(guide.ref)) return false
      const kind = types[guide.type]
      if (kind && (kind.models.length === 0 || kind.models.includes(String(guide.model)))) return true
      gone(String(guide.model || guide.type))
      return false
    })
    .slice(0, here.options.controls?.max ?? 4)
    .map((guide) => (guide.mask && !picture(guide.mask) ? { ...guide, mask: undefined } : guide)) as SheetRequest['controls']
  const regions = kept.regions
  if (isObject(regions) && texts(regions.prompts) && regions.prompts.length >= 2 && regions.prompts.length <= 4 && texts(regions.negatives) && Array.isArray(regions.ratios) && regions.ratios.every((one) => typeof one === 'number'))
    request.regions = {
      ...(regions as unknown as NonNullable<SheetRequest['regions']>),
      ...(Array.isArray(regions.cards) ? { cards: regions.cards.map(cards) } : {}),
    }
  if (pictures) gone(t('{0} reference {0|image|images}', pictures))
  return { request, missing }
}

const MISSED_KEY = 'nyxdiffusion.told-missing'
/** Whether this very list of what is no longer here was said at the start before. The form is kept as it
 * was until it is changed, so that what comes back (a disk put in again) is found again. */
export const toldOfMissing = (what: string): boolean => {
  try {
    if (what && window.localStorage.getItem(MISSED_KEY) === what) return true
    if (what) window.localStorage.setItem(MISSED_KEY, what)
    else window.localStorage.removeItem(MISSED_KEY)
  } catch {
    // Nothing is kept here: it is said again.
  }
  return false
}

const TOLD_KEY = 'nyxdiffusion.told-of-start'
/** Whether what this start of the engine has to say was said by a page before; it counts as said from now on. */
export const toldOfStart = (start = ''): boolean => {
  try {
    if (start && window.localStorage.getItem(TOLD_KEY) === start) return true
    window.localStorage.setItem(TOLD_KEY, start)
  } catch {
    // Nothing is kept here: it is said again.
  }
  return false
}
