import type { Picture, RegionCheck, Regions, SheetRequest } from '@/types'
import { t } from '@/lib/i18n'

/* Regions: a frame split into parts, each with words of its own, and the check
 * of the pictures made so (§5). What the server takes is in nyxdiffusion/regions.py `clean()`. */

export const MOST_PARTS = 4
/** The most words of a part, as the server cuts them (`MAX_WORDS`). */
export const MAX_WORDS = 4000
/** No part narrower than this share of the frame, in percent: room for a figure. */
export const FLOOR = 10

/** The model families that are diffusion transformers: no keeping apart, no LoRA for one part. */
export const DIT = new Set(['anima', 'zimage', 'flux2klein', 'krea2', 'mossimage', 'flux1', 'flux1schnell', 'h3image', 'qwenimage', 'flux3klein', 'flux3kleinbase', 'chroma', 'ernie', 'ideogram4', 'ideogram46'])
export const FAMILY_NAMES: Record<string, string> = { anima: t('Anima'), zimage: 'Z-Image', flux2klein: t('FLUX.2 Klein'), qwenimage21: 'Qwen-Image 2.1', mingimage: 'Ming-Image', krea2: 'Krea 2', mossimage: 'MOSS-Image', flux1: 'FLUX.1 dev', flux1schnell: 'FLUX.1 schnell', h3image: 'MiniMax H3 Image', qwenimage: 'Qwen-Image', flux3klein: 'FLUX.3 Klein', flux3kleinbase: 'FLUX.3 Klein Base', chroma: 'Chroma', ernie: 'ERNIE-Image', ideogram4: 'Ideogram 4', ideogram46: 'Ideogram 4.6' }
export const familyName = (family: string) => FAMILY_NAMES[family] ?? family
/** Families whose pictures `Part strength` breaks: not used with them (comfy._joint_regional). */
export const NO_STRENGTH = new Set(['anima', 'ideogram4', 'ideogram46'])

/** A part's colour, by its place (0 is part 1). */
export const regionColor = (index: number, alpha = 1) => `hsl(var(--region-${(index % MOST_PARTS) + 1}) / ${alpha})`

/** The parts' names, by how the frame is split. */
export function partNames(count: number, across: boolean): string[] {
  const [first, last] = across ? [t('Left'), t('Right')] : [t('Top'), t('Bottom')]
  if (count <= 2) return [first, last]
  if (count === 3) return [first, t('Middle'), last]
  return [first, t('Second'), t('Third'), last]
}

/** Equal whole percents: the first parts get what is left over (34 : 33 : 33). */
export function equalShares(count: number): number[] {
  const base = Math.floor(100 / count)
  return Array.from({ length: count }, (_, index) => base + (index < 100 - base * count ? 1 : 0))
}

/** The shares as whole percents that add up to 100, whatever numbers the request holds. */
export function percents(ratios: number[]): number[] {
  const total = ratios.reduce((sum, value) => sum + Math.max(0, value), 0) || 1
  const exact = ratios.map((value) => (Math.max(0, value) / total) * 100)
  const whole = exact.map(Math.floor)
  let left = 100 - whole.reduce((sum, value) => sum + value, 0)
  // The largest remainders get the percents that are left.
  const order = exact.map((value, index) => [value - Math.floor(value), index] as const).sort((a, b) => b[0] - a[0])
  for (const [, index] of order) {
    if (left <= 0) break
    whole[index] += 1
    left -= 1
  }
  return whole
}

export const isEqual = (ratios: number[]) => {
  const shares = percents(ratios)
  return shares.every((value, index) => value === equalShares(shares.length)[index])
}

/** The kind of the regions: bands when they do not say. */
export const layoutOf = (regions: Regions) => regions.layout ?? 'bands'

/** A grid's parts, in the order the server takes them. */
export const GRID_NAMES = [t('Top left'), t('Top right'), t('Bottom left'), t('Bottom right')]

/** The parts' names, whatever the kind. */
export function namesOf(regions: Regions): string[] {
  const count = regions.prompts.length
  const layout = layoutOf(regions)
  if (layout === 'grid') return GRID_NAMES.slice(0, count)
  if (layout === 'paint') return Array.from({ length: count }, (_, index) => t('Region {0}', index + 1))
  return partNames(count, regions.across !== false)
}

/** A grid's shares as whole percents: [left column, top row]. */
export function gridPercents(regions: Regions): [number, number] {
  const [left = 0.5, top = 0.5] = regions.ratios
  return [Math.round(left * 100), Math.round(top * 100)]
}

/** A grid's shares as they are said: `50 : 50 across · 55 : 45 down` (joined by `joint`). */
export function gridLine(regions: Regions, joint = ' · ') {
  const [left, top] = gridPercents(regions)
  return t('{0} : {1} across{2}{3} : {4} down', left, 100 - left, joint, top, 100 - top)
}

/** Each part's share of the frame in whole percents, for bands and a grid (a painted part's comes from its map). */
export function areaPercents(regions: Regions): number[] {
  if (layoutOf(regions) === 'grid') {
    const [left, top] = gridPercents(regions)
    return [left * top, (100 - left) * top, left * (100 - top), (100 - left) * (100 - top)].map((value) => Math.round(value / 100))
  }
  return percents(regions.ratios)
}

/** Two parts side by side at 50 : 50, no words: what `Split the frame` makes. */
export const newRegions = (): Regions => ({ across: true, ratios: [50, 50], prompts: ['', ''], negatives: ['', ''], strength: 0, bound: 0, until: 0.4 })

/** The split as the panel's row says it: `Columns · 50 : 50`, `Grid · 50 : 50 across, 55 : 45 down`, `Mask · 3 regions`. */
export function splitLine(regions: Regions) {
  const layout = layoutOf(regions)
  if (layout === 'grid') return t('Grid · {0}', gridLine(regions, ', '))
  if (layout === 'paint') return t('Mask · {0} {0|region|regions}', regions.prompts.length)
  return `${regions.across ? t('Columns') : t('Rows')} · ${percents(regions.ratios).join(' : ')}`
}

/** The regions in the settings sentence: `regions 4, grid`, `regions 3, mask`; bands as `regions 2, columns`. */
export function regionsWords(regions: Regions, bandsWord = true) {
  const layout = layoutOf(regions)
  const count = regions.prompts.length
  if (layout === 'grid') return t('regions {0}, grid', count)
  if (layout === 'paint') return t('regions {0}, mask', count)
  return bandsWord ? regions.across ? t('regions {0}, columns', count) : t('regions {0}, rows', count) : t('regions {0}', count)
}

/** A part's cards, by position. */
export const partCards = (regions: Regions, index: number) => regions.cards?.[index] ?? []

const LORA = /<(?:lora|lyco):[^>]*>/i
const LORA_STEPS = /<(?:lora|lyco):[^>]*@[^>]*>/i

/** What stops a part from being made, under its words: '' for nothing. `sampling`: the
 * request's sampling options (HyperTile cannot go with a LoRA in a part). */
export function partProblem(regions: Regions, index: number, family: string, sampling?: SheetRequest['sampling']): string {
  const words = regions.prompts[index] ?? ''
  const against = regions.negatives[index] ?? ''
  if (LORA_STEPS.test(words) || LORA_STEPS.test(against)) return t('A LoRA’s weight over the steps works in the main prompt, not in a region’s.')
  if (DIT.has(family) && LORA.test(words)) return t('A LoRA for one region works on SDXL models for now, not on {0}.', familyName(family))
  if (sampling?.hypertile && LORA.test(words)) return t('HyperTile can’t go with a LoRA in a region: turn it off under Sampling options.')
  return ''
}

/** The share of the map each part (1 to 4) has painted, by the map's text: filled in by the
 * editor and the panel as they read a map (lib/paintmap.ts), so the line under the button can
 * say what the server would refuse. A map not read yet holds nothing back. */
export const paintedShares = new Map<string, number[]>()

/** The first painted part with too little painted (regions.LEAST_PAINTED), or -1. */
export function unpaintedPart(regions: Regions): number {
  if (layoutOf(regions) !== 'paint' || !regions.map) return -1
  const shares = paintedShares.get(regions.map)
  if (!shares) return -1
  return regions.prompts.findIndex((_, index) => (shares[index] ?? 0) < 0.005)
}

/** Why the request cannot be made as it is because of its regions, in one line; '' when it can. */
export function regionsBlock(request: SheetRequest | null, family: string): string {
  const regions = request?.regions
  if (!regions) return ''
  if (family && !DIT.has(family)) return t('Regional Prompter does not work with this model: remove the regions, or choose another model.')
  // A part with cards and no words is fine.
  const empty = regions.prompts.findIndex((words, index) => !words.trim() && !partCards(regions, index).length)
  if (empty >= 0) return t('Region {0} has no prompt.', empty + 1)
  if (layoutOf(regions) === 'paint') {
    if (!regions.map) return t('Paint the mask of the regions first.')
    const thin = unpaintedPart(regions)
    if (thin >= 0) return t('Region {0} has nothing painted.', thin + 1)
  }
  const wrong = regions.prompts.findIndex((_, index) => partProblem(regions, index, family, request.sampling))
  if (wrong >= 0) return t('Region {0} cannot be made: see under its prompt.', wrong + 1)
  if (request.refs.some((pick) => pick.kind !== 'pose')) return t('Regions work only with a Pose reference.')
  return ''
}

/** The regions as they are sent: a diffusion transformer has no keeping apart, and Anima no
 * holding firmly. */
export function regionsToSend(regions: Regions, family: string): Regions {
  if (!DIT.has(family)) return regions
  const { bound: _bound, until: _until, ...rest } = regions
  return NO_STRENGTH.has(family) ? { ...rest, strength: 0 } : rest
}

/** Which part a word of another part's own came from (1-based), or 0. */
function fromPart(check: RegionCheck, index: number, word: string) {
  const parts = check.regions ?? []
  const found = parts.findIndex((part, other) => other !== index && part.own.includes(word))
  return found + 1
}

export type CheckMark = {
  /** quiet: checked and fine, or not told; bad: a part does not hold. */
  tone: 'quiet' | 'bad'
  icon: 'check' | 'alert' | 'help'
  /** The chip's text on a tile, and on a narrow one. */
  text: string
  short: string
  /** The sentence of the large view when it does not hold. */
  sentence: string
}

/** What the check of a picture says, for its chip; null for a picture with no check. */
export function checkMark(check: RegionCheck | undefined): CheckMark | null {
  if (!check) return null
  if (check.error) return { tone: 'quiet', icon: 'help', text: t('Not checked'), short: t('Not checked'), sentence: '' }
  const parts = check.regions ?? []
  const told = parts.map((part, index) => ({ part, index })).filter(({ part }) => part.share !== null)
  if (!told.length) return { tone: 'quiet', icon: 'help', text: t('Cannot tell'), short: t('Cannot tell'), sentence: '' }
  const failing = told.filter(({ part }) => !part.holds)
  if (!failing.length) {
    const text = t('{0} of {1}', told.length, told.length)
    return { tone: 'quiet', icon: 'check', text, short: `${told.length}/${told.length}`, sentence: '' }
  }
  if (failing.length > 1) {
    const text = t('{0} regions failed', failing.length)
    return { tone: 'bad', icon: 'alert', text, short: t('{0} {0|region|regions}', failing.length), sentence: `${text}.` }
  }
  const { part, index } = failing[0]
  const number = index + 1
  const from = part.others.length ? fromPart(check, index, part.others[0]) : 0
  if (from) {
    return { tone: 'bad', icon: 'alert', text: t('Region {0} took region {1}’s look', number, from), short: t('Region {0}', number), sentence: t('Region {0} does not hold: it took region {1}’s look.', number, from) }
  }
  if (part.figures === 0) {
    return { tone: 'bad', icon: 'alert', text: t('No one in region {0}', number), short: t('Region {0}', number), sentence: t('Region {0} does not hold: no one was found in it.', number) }
  }
  return { tone: 'bad', icon: 'alert', text: t('Region {0} is not clear', number), short: t('Region {0}', number), sentence: t('Region {0} does not hold: its look is not clear.', number) }
}

/** Another part's words seen in part `index`, by the part they belong to. */
export function leaksOf(check: RegionCheck, index: number): { from: number; words: string[] }[] {
  const part = check.regions?.[index]
  if (!part) return []
  const by = new Map<number, string[]>()
  for (const word of part.others) {
    const from = fromPart(check, index, word)
    by.set(from, [...(by.get(from) ?? []), word])
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([from, words]) => ({ from, words }))
}

/** The regions a picture was made with, as the server keeps them in its params. */
export const regionsOf = (picture: Picture | undefined) => (picture?.params.regions?.prompts?.length ? picture.params.regions : undefined)
