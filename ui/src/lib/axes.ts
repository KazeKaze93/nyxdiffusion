import { t } from '@/lib/i18n'
import { withWeight } from '@/lib/loras'
import { largeRange, MOST_SEED, plainNumber } from '@/lib/seeds'
import type { AxisForm, CardRef, LoraChip, Matrix, Options, SamplingRequest, Sheet, SheetRequest } from '@/types'

/* The axes of an X/Y/Z plot as the page works with them. What the server takes of an axis is in
 * nyxdiffusion/axes.py. An axis's values are kept as a text with one on each line. */

/** A value that adds nothing: the picture to compare the others with. */
export const UNCHANGED = '-'
/** The most numbers one range gives. */
export const MOST_RANGE = 100
/** The weights a LoRA axis may try (axes.py LORA_WEIGHTS). */
export const LORA_WEIGHTS: [number, number] = [-2, 3]

/** To so many places as Python rounds: a half goes to the even one. */
function rounded(value: number, places: number): number {
  const [low, high] = [Math.floor(value * 10 ** places), Math.ceil(value * 10 ** places)]
  // Only eighths and the like stand exactly in the middle.
  if (Number.isInteger(value * 2 ** (places + 1)) && value * 10 ** places - low === 0.5) return (low % 2 ? high : low) / 10 ** places
  return Number(value.toFixed(places))
}

/** A value of an axis of numbers as the engine makes it (axes.py `clean_axis`); any other as it was typed. */
function asMade(form: Pick<AxisForm, 'kind' | 'which'>, line: string): string {
  const { kind } = form
  if (kind === 'sampling' && form.which !== 'several') {
    if (line === UNCHANGED) return 'off'
    const value = plainNumber(line.replace(',', '.'))
    return Number.isFinite(value) ? String(rounded(value, 4)) : line
  }
  if (!['cfg', 'guidance', 'lora', 'steps', 'seed'].includes(kind)) return line
  if (kind === 'seed' && /^\+?\d+$/.test(line)) return BigInt(line.replace('+', '')).toString()
  const value = plainNumber(line)
  if (!Number.isFinite(value)) return line
  return String(kind === 'steps' || kind === 'seed' ? value : rounded(value, 2))
}

/** The values of an axis as the engine makes them: without the empty lines and what is one value
 * written twice. Prompt S/R tells `Night` from `night`, as the server does. */
export function valuesOfAxis(form: Pick<AxisForm, 'kind' | 'values' | 'which'>): string[] {
  const seen = new Set<string>()
  const key = (line: string) => (form.kind === 'replace' ? line : line.toLowerCase())
  return form.values
    .split('\n')
    .map((line) => line.trim())
    .map((line) => (line ? asMade(form, line) : line))
    .filter((line) => line && !seen.has(key(line)) && !!seen.add(key(line)))
}

/** A name as `Euler A`, `SGMUniform` or `sgm uniform` are one. */
const folded = (name: string) => name.replace(/ /g, '').toLowerCase()

/** What a value of a Sampler or a Schedule type axis sets here, null for a name nobody knows
 * (axes.py `setting`). `Euler a` of A1111 is the sampler here called otherwise; a sampler may name
 * its schedule too, `DPM++ 2M Karras`. */
export function settingNamed(kind: 'sampler' | 'scheduler', text: string, options: Pick<Options, 'samplers' | 'schedulers' | 'otherNames'>): { sampler?: string; scheduler?: string } | null {
  const here = (key: 'sampler' | 'scheduler', name: string) => {
    const have = options[`${key}s`]
    const others = options.otherNames?.[key] ?? {}
    const alike = folded(name)
    return have.find((one) => one === name) ?? others[name] ?? have.find((one) => folded(one) === alike) ?? others[Object.keys(others).find((one) => folded(one) === alike) ?? '']
  }
  const name = text.trim()
  const own = here(kind, name)
  if (own) return { [kind]: own }
  if (kind === 'scheduler') return null
  for (let at = name.indexOf(' '); at >= 0; at = name.indexOf(' ', at + 1)) {
    const [sampler, scheduler] = [here('sampler', name.slice(0, at)), here('scheduler', name.slice(at + 1))]
    if (sampler && scheduler) return { sampler, scheduler }
  }
  return null
}

/** The value as it is called here, as it was typed when nobody knows it. */
export function settingValue(kind: 'sampler' | 'scheduler', text: string, options: Pick<Options, 'samplers' | 'schedulers' | 'otherNames'>): string {
  const sets = settingNamed(kind, text, options)
  return sets ? [sets.sampler, sets.scheduler].filter(Boolean).join(' ') : text
}

/** What is wrong with a value of a Sampler or a Schedule type axis; '' for nothing. `kinds`: the axes of the plot. */
export function settingProblem(kind: 'sampler' | 'scheduler', text: string, options: Pick<Options, 'samplers' | 'schedulers' | 'otherNames'>, kinds: string[]): string {
  const sets = settingNamed(kind, text, options)
  if (sets?.sampler && sets.scheduler && kinds.includes('scheduler')) return t('“{0}” sets the schedule type too, and another axis changes it.', text)
  if (sets) return ''
  if (kind === 'scheduler' && settingNamed('sampler', text, options)) return t('“{0}” names a sampler. This axis takes schedule types only.', text)
  return t('“{0}” is not here.', text)
}

/** Whether the axis is set to anything, for a recipe to keep it. */
export const axisSet = (form: AxisForm) => form.kind !== 'none' && (form.kind.startsWith('cards:') || form.kind === 'without' || form.values.trim() !== '')

const NUMBER = String.raw`[+-]?\d+(?:\.\d+)?`
const RANGE = new RegExp(String.raw`^(${NUMBER})\s*-\s*(${NUMBER})(?:\s*\(\s*(${NUMBER})\s*\)|\s*\[\s*(\d+)\s*\])?$`)
/** Six places at most, so 0.1 + 0.2 is 0.3. */
const tidy = (value: number) => String(Number(value.toFixed(6)))

/** From, to and the step between, both ends in it when the steps meet the end. */
export function rangeOf(from: number, to: number, step: number): string[] {
  const by = Math.abs(step)
  if (!(by > 0) || !Number.isFinite(from) || !Number.isFinite(to)) return []
  const many = Math.min(MOST_RANGE, Math.floor(Math.abs(to - from) / by + 1e-9) + 1)
  return Array.from({ length: many }, (_, index) => tidy(from + (to < from ? -1 : 1) * by * index))
}

/** Numbers as they are typed or pasted: apart by commas, semicolons, spaces or lines, and
 * A1111's ranges: `1-5`, `1-5 (+2)`, `10-5 (-3)`, `1-10 [5]`. Any other word stays as it is. */
export function numbersOf(text: string): string[] {
  const found: string[] = []
  for (const part of text.split(/[\n,;]+/)) {
    const piece = part.trim()
    const range = RANGE.exec(piece)
    const large = range && largeRange(range[1], range[2], (range[3] ?? '1').replace(/^[+-]/, ''), MOST_RANGE, range[4] === undefined ? undefined : Number(range[4]))
    if (large) found.push(...large)
    else if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])]
      const many = Math.min(MOST_RANGE, Number(range[4]))
      if (range[4] !== undefined) found.push(...(many > 1 ? Array.from({ length: many }, (_, index) => tidy(from + ((to - from) * index) / (many - 1))) : many === 1 ? [tidy(from)] : []))
      else found.push(...rangeOf(from, to, range[3] === undefined ? 1 : Number(range[3])))
    } else found.push(...piece.split(/\s+/).filter(Boolean))
  }
  return found
}

/** What is wrong with a value of an axis of numbers; '' for nothing. `whole`: steps and seeds. */
export function numberProblem(text: string, limits?: [number, number], words: string[] = [], whole = false): string {
  if (words.includes(text.toLowerCase())) return ''
  const value = plainNumber(text)
  if (!Number.isFinite(value)) return t('“{0}” is not a number.', text)
  if (whole && !Number.isInteger(value)) return t('“{0}” is not a whole number.', text)
  // A seed goes past what is counted as a number.
  if (limits && limits[1] > Number.MAX_SAFE_INTEGER && /^\d+$/.test(text)) return BigInt(text) > BigInt(MOST_SEED) ? t('{0} is outside {1} to {2}.', text, limits[0], MOST_SEED) : ''
  if (limits && (value < limits[0] || value > limits[1])) return t('{0} is outside {1} to {2}.', text, limits[0], limits[1])
  return ''
}

/** What is wrong with a LoRA's block weights; '' for nothing (lora_blocks.py `clean`). */
export function blocksProblem(text: string, presets: string[]): string {
  const plain = text.replace(/\s+/g, '')
  if (presets.includes(plain.toUpperCase())) return ''
  const parts = plain.split(',')
  if (![12, 17, 20, 26].includes(parts.length)) return t('“{0}” is neither a preset nor a list of 12, 17, 20 or 26 numbers.', text)
  return parts.map((part) => (part ? numberProblem(part, [-2, 2]) : t('“{0}” is not a number.', part))).find(Boolean) ?? ''
}

const SERVER_NAMES: Record<string, string> = {
  Text: t('Text'),
  Emotion: t('Emotion'),
  Seed: t('Seed'),
  Steps: t('Steps'),
  Sampler: t('Sampler'),
  'Schedule type': t('Schedule type'),
  Checkpoint: t('Checkpoint'),
  'Styles left out': t('Styles left out'),
  'Sampling option': t('Sampling option'),
}
/** An axis's name, as the server gives it, in the page's language. */
export const axisNamed = (name: string) => SERVER_NAMES[name] ?? (name.startsWith('Blocks of ') ? t('Blocks of {0}', name.slice('Blocks of '.length)) : name)

/** The emotions the server draws, in the page's words. */
export const EMOTIONS: Record<string, string> = {
  neutral: t('neutral'),
  happy: t('happy'),
  laughing: t('laughing'),
  sad: t('sad'),
  crying: t('crying'),
  angry: t('angry'),
  surprised: t('surprised'),
  scared: t('scared'),
  embarrassed: t('embarrassed'),
  smug: t('smug'),
  thinking: t('thinking'),
  sleepy: t('sleepy'),
}
/** What of a LoRA an axis of its blocks keeps, as the server names it (lora_blocks.py `WORDS`). */
const BLOCKS: Record<string, string> = {
  'Without its style': t('Without its style'),
  'Its style only': t('Its style only'),
  'All of it': t('All of it'),
}

/** A value's heading: what adds nothing is said in words; a number alone has its axis's name
 * before it (`CFG 3`), when the name is short. */
export function headingOf(axis: string, value: string): string {
  if (value === '—' || value === UNCHANGED) return t('Original')
  if (value === 'All styles') return t('All styles')
  if (axis === 'Emotion' && EMOTIONS[value]) return EMOTIONS[value]
  if (axis.startsWith('Blocks of ') && BLOCKS[value]) return BLOCKS[value]
  if (value.startsWith('Without ')) return t('Without {0}', value.slice('Without '.length))
  const name = axisNamed(axis)
  return /^[+-]?\d+(\.\d+)?$/.test(value) && name && name.length <= 14 ? `${name} ${value}` : value
}

/** What a plot is called: its axes' names. */
export const plotName = (names: { xname: string; yname?: string; zname?: string }) =>
  [names.xname, names.yname, names.zname].filter((name): name is string => !!name).map(axisNamed).join(' × ')

/** Seconds a million pixels take for one step, by the pictures made lately; 0 when not known.
 * Two pictures of one sheet made one after the other say it; the middle one of all is taken,
 * so a pause or a loaded model does not count. */
export function paceOf(sheets: Sheet[]): number {
  const found: number[] = []
  for (const sheet of sheets.slice(0, 12)) {
    const made = [...sheet.pictures].filter((picture) => !picture.params.fixed && !picture.params.finish).sort((a, b) => a.created - b.created)
    for (let index = 1; index < made.length; index++) {
      const taken = made[index].created - made[index - 1].created
      const work = (made[index].width * made[index].height * Number(made[index].params.steps ?? 0)) / 1e6
      if (taken > 0 && work > 0) found.push(taken / work)
    }
  }
  found.sort((a, b) => a - b)
  return found[Math.floor(found.length / 2)] ?? 0
}

/** `40 s`, `12 min`, `3 h 20 min`. */
export function lasting(seconds: number): string {
  if (seconds < 90) return t('{0} s', Math.max(1, Math.round(seconds)))
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return t('{0} min', minutes)
  return minutes % 60 ? t('{0} h {1} min', Math.floor(minutes / 60), minutes % 60) : t('{0} h', minutes / 60)
}

const sameCard = (a: CardRef, b: CardRef) => a.source === b.source && a.name === b.name

/** The form's request with what the axes changed for one picture of a plot put into it; the
 * rest of the form stays as it is, its seed too unless the seed was an axis. */
export function requestAt(request: SheetRequest, matrix: Matrix, newLora: (name: string) => LoraChip): SheetRequest {
  const made: SheetRequest = { ...request }
  const newOne = (name: string): LoraChip => ({ ...newLora(name), triggers: [], weight: 1 })
  const inTurn = [matrix.xcards, matrix.ycards, matrix.zcards]
  const chip = (name: string, put: (was: LoraChip) => Partial<LoraChip>) => {
    const chips = made.loras ?? []
    const at = chips.findIndex((one) => one.name.toLowerCase() === name.toLowerCase())
    made.loras = at < 0 ? [...chips, newOne(name)].map((one, index) => (index === chips.length ? { ...one, ...put(one) } : one)) : chips.map((one, index) => (index === at ? { ...one, ...put(one) } : one))
  }
  for (const change of matrix.set ?? []) {
    for (const key of ['seed', 'cfg', 'guidance', 'steps', 'sampler', 'scheduler', 'model'] as const) {
      const value = change[key]
      if (value !== undefined) Object.assign(made, { [key]: value })
    }
    if (change.text) {
      const own = made.prompt.replace(/[\s,]+$/, '')
      if (!own.endsWith(change.text)) made.prompt = [own, change.text].filter(Boolean).join(', ')
    }
    if (change.replace) {
      const [sought, put] = change.replace
      made.prompt = made.prompt.split(sought).join(put)
      made.negative = made.negative.split(sought).join(put)
    }
    const card = change.card
    if (card) {
      const others = inTurn.find((cards) => cards?.some((one) => one && sameCard(one, card))) ?? []
      const kept = made.cards.filter((one) => !others.some((other) => other && sameCard(one, other) && !sameCard(one, card)))
      made.cards = kept.some((one) => sameCard(one, card)) ? kept : [...kept, { source: card.source, name: card.name }]
    }
    const left = change.without
    if (left) made.cards = made.cards.filter((one) => !sameCard(one, left))
    if (change.lora) {
      const weight = change.lora[1]
      chip(change.lora[0], (was) => withWeight(was, weight))
    }
    if (change.blocks) {
      const blocks = change.blocks[1] === 'ALL' ? undefined : change.blocks[1]
      chip(change.blocks[0], () => ({ blocks }))
    }
    if (change.sampling) {
      const { option, on, settings } = change.sampling
      const now: SamplingRequest = { ...(made.sampling ?? {}) }
      const had = now[option]
      if (!on) delete now[option]
      else now[option] = settings ? { ...(had && had !== true ? had : {}), ...settings } : (had ?? true)
      made.sampling = Object.keys(now).length ? now : undefined
    }
  }
  return made
}

/** The place in words: `CFG 5, Steps 30`. */
export const placeWords = (matrix: Matrix) =>
  [
    [matrix.xname, matrix.xs[matrix.x]],
    [matrix.yname, matrix.ys[matrix.y]],
    [matrix.zname, matrix.zs?.[matrix.z ?? 0]],
  ]
    .filter((pair): pair is [string, string] => !!pair[0] && pair[1] !== undefined)
    .map(([name, value]) => {
      const heading = headingOf(name, value)
      return heading === value ? `${axisNamed(name)}: ${value}` : heading
    })
    .join(', ')
