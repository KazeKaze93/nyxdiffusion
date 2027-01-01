import { t } from '@/lib/i18n'
import { droppedFor, without } from '@/lib/sampling'
import type { Options, SheetRequest } from '@/types'

/* The pinned fields of Generate: only the user's own hand changes them. The value is the form's
 * own; a pin is no more than the name of its field, kept with the form (lib/session.ts). */

export type Pin = 'model' | 'size' | 'steps' | 'cfg' | 'sampler' | 'scheduler' | 'seed' | 'count'

/** What of the request each holds. The other settings of the model go with the model: another
 * one's shift or VAE would spoil the one that is pinned. */
const HOLDS: Record<Pin, (keyof SheetRequest)[]> = {
  model: ['model', 'prediction', 'shift', 'guidance', 'mix', 'switch', 'clipSkip', 'vae'],
  size: ['width', 'height'],
  steps: ['steps'],
  cfg: ['cfg'],
  sampler: ['sampler'],
  scheduler: ['scheduler'],
  seed: ['seed', 'variation', 'subseed'],
  count: ['count', 'batch'],
}
const PINS = Object.keys(HOLDS) as Pin[]

const NAMES: Record<Pin, string> = {
  model: t('Model'),
  size: t('Size'),
  steps: t('Steps'),
  cfg: 'CFG',
  sampler: t('Sampler'),
  scheduler: t('Schedule type'),
  seed: t('Seed'),
  count: t('Batch count'),
}
/** Their names in the order of the form. */
export const pinNames = (pins: Pin[]) => PINS.filter((pin) => pins.includes(pin)).map((pin) => NAMES[pin]).join(', ')

/** Whether one of them holds this field of the request. */
export const holds = (pins: Pin[], field: string) => pins.some((pin) => (HOLDS[pin] as string[]).includes(field))

/** Those of a kept list that the page knows. */
export const asPins = (kept: unknown): Pin[] => (Array.isArray(kept) ? PINS.filter((pin) => kept.includes(pin)) : [])

const same = (a: unknown, b: unknown) => (a || '') === (b || '') || JSON.stringify(a) === JSON.stringify(b)

/** The form `made` in place of `was` with the pinned fields as they were, and which of them it would have changed. */
export function heldBack(was: SheetRequest, made: SheetRequest, pins: Pin[], options: Options | null): { request: SheetRequest; left: Pin[] } {
  const loaded = options?.model ?? ''
  const left = PINS.filter((pin) => pins.includes(pin)).filter((pin) =>
    // A model asked for by name may be the very one that is loaded: then what goes with it is held all the same.
    pin === 'model' ? (made.model || loaded) !== (was.model || loaded) || HOLDS.model.some((key) => key !== 'model' && !same(was[key], made[key])) : HOLDS[pin].some((key) => !same(was[key], key === 'batch' ? (made[key] ?? 1) : made[key])),
  )
  if (!left.length) return { request: made, left }
  const request = { ...made, ...Object.fromEntries(left.flatMap((pin) => HOLDS[pin]).map((key) => [key, was[key]])) } as SheetRequest
  if (left.includes('model')) request.sampling = without(request.sampling, droppedFor(options, request, request.model || loaded).map((option) => option.name))
  return { request, left }
}

/** What a notice says of the fields left as they were, after what it says of the rest. */
export const leftWords = (left: Pin[]) => (left.length ? t('Pinned, so left as they were: {0}.', pinNames(left)) : '')
