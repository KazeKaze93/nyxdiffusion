import { loraNameOf, tagOf } from '@/lib/loras'
import { t } from '@/lib/i18n'
import { piecesIn } from '@/lib/pieces'
import { asSeed } from '@/lib/seeds'
import type { CardRef, Options, SheetRequest } from '@/types'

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
export const chooseRestore = (what: Restore, request: SheetRequest | null, loaded = '', pins: string[] = []) => {
  try {
    window.localStorage.setItem(ON_KEY, KEPT_AS[what])
    if (what !== 'nothing' && request) keepSession(request, loaded, pins)
    else window.localStorage.removeItem(KEY)
  } catch {
    // A browser that keeps nothing: every start is a fresh one.
  }
}

/** What of a form is the model with its LoRAs and the generation settings. */
const SETTINGS = ['model', 'vae', 'clipSkip', 'width', 'height', 'count', 'batch', 'steps', 'cfg', 'guidance', 'sampler', 'scheduler', 'seed', 'variation', 'subseed', 'shift', 'prediction', 'sampling', 'switch', 'mix', 'transparent', 'seamless', 'asWritten'] as const

/** That part alone, with no word of the prompt: its LoRAs stand in it as their tags. Without them the
 * few steps of a Turbo LoRA would come back with nothing to draw in so few. */
export const settingsOnly = (request: SheetRequest): Partial<SheetRequest> => {
  const loras = (request.loras ?? []).map((chip) => ({ ...chip, triggers: [] }))
  return { ...Object.fromEntries(SETTINGS.filter((key) => request[key] !== undefined).map((key) => [key, request[key]])), loras, prompt: loras.map(tagOf).join(', ') }
}

/** `loaded`: the checkpoint an unnamed one stands for now. After the next start another one stands for it.
 * `pins`: the pinned fields (lib/pins.ts), kept with the values they hold. */
export const keepSession = (request: SheetRequest, loaded = '', pins: string[] = []) => {
  // A trial of the Merge station and the recipe a form was set from are not the person's own form.
  const { merge: _merge, recipe: _recipe, ...whole } = request
  const kept = storedRestore() === 'model' ? settingsOnly(request) : whole
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...kept, ...(kept.model || !loaded ? {} : { loaded }), ...(pins.length ? { pins } : {}) }))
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

/** What there is on the disk now, for what the form names. */
export interface Here {
  options: Pick<Options, 'model' | 'models' | 'loras' | 'loraAliases' | 'loraFiles' | 'samplers' | 'schedulers' | 'controls' | 'limits'> & { vaes?: string[] }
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
  // What goes with one model only comes back with that model.
  if (sameModel) {
    if (typeof kept.shift === 'number' && Number.isFinite(kept.shift)) request.shift = kept.shift
    if (typeof kept.guidance === 'number' && Number.isFinite(kept.guidance)) request.guidance = kept.guidance
    if (kept.prediction === 'eps' || kept.prediction === 'v' || kept.prediction === 'vz') request.prediction = kept.prediction
    if (isObject(kept.sampling)) request.sampling = kept.sampling as SheetRequest['sampling']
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
