import { lineFates, readLine } from './lines'
import { KINDS } from './regionKinds'
import type { Flags, Region, SceneItem, Slot } from './types'
import { t } from '@/lib/i18n'

/** What stands on the picture, one by one. An object's key says what it is: `bubble:2` the third
 * bubble found in the art, `caption`, `sfx:0` the first sound effect, `area:x` what was put or
 * drawn by hand. The first three are the server's own ids of what it draws. */
export interface LetterObject {
  key: string
  kind: 'bubble' | 'caption' | 'sfx' | 'area'
  /** What it is called: the name given to it, else its text. '' when it has neither. */
  label: string
  /** The name given to it; '' for none. */
  name: string
  /** What kind of thing it is, in a word or two. */
  sort: string
  hidden: boolean
  locked: boolean
  region?: Region
}

export const areaKey = (id: string) => `area:${id}`
export const areaOf = (key: string | null) => (key?.startsWith('area:') ? key.slice(5) : null)
/** The number in `bubble:3` or `sfx:3`; -1 for any other key. */
export const numberIn = (key: string | null, kind: 'bubble' | 'sfx') => (key?.startsWith(`${kind}:`) ? Number(key.slice(kind.length + 1)) : -1)

/** A sound effect of the Sound effects text, not of an area. */
export const ownEffect = (item: SceneItem) => item.kind === 'sfx' && item.region === undefined

const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ')

export function sortOf(region: Region) {
  if (region.kind === 'text') return region.fill === 'none' ? t('Text') : t('Bubble')
  return KINDS.find((entry) => entry.value === region.kind)?.label ?? region.kind
}

/** An object just asked for and not drawn yet, the caption or an effect: it has a row to be typed in. */
export function objectToCome(key: string): LetterObject | null {
  const kind = key === 'caption' ? 'caption' : numberIn(key, 'sfx') >= 0 ? 'sfx' : null
  return kind && { key, kind, label: '', name: '', sort: kind === 'caption' ? t('Caption') : t('Effect'), hidden: false, locked: false }
}

/** Every object, the one in front first: effects, the caption, what was put by hand (the last
 * drawn first), then the bubbles found in the art, in their order. */
export function objectsOf(slot: Slot, text: string, spill: boolean): LetterObject[] {
  const of = (key: string, kind: LetterObject['kind'], said: string, sort: string, region?: Region): LetterObject => {
    const flags: Flags = slot.flags[key] ?? {}
    return { key, kind, label: flags.name || oneLine(said), name: flags.name ?? '', sort, hidden: !!flags.hidden, locked: !!flags.locked, region }
  }
  const effects = slot.items.filter(ownEffect).map((item) => of(item.id as string, 'sfx', item.text, t('Effect'))).reverse()
  const caption = slot.items.filter((item) => item.id === 'caption').map((item) => of('caption', 'caption', item.text, t('Caption')))
  const areas = slot.regions.map((region) => of(areaKey(region.id), 'area', region.text, sortOf(region), region)).reverse()
  const fates = lineFates(text, slot.applied || null, slot.items, slot.bubbles.length, spill)
  const lines = text.replace(/\r/g, '').split('\n')
  const bubbles = slot.bubbles.map((_, index) => {
    const at = fates.findIndex((fate) => 'number' in fate && fate.number === index + 1)
    return of(`bubble:${index}`, 'bubble', at < 0 ? '' : readLine(lines[at]).text, t('Bubble {0}', index + 1))
  })
  return [...effects, ...caption, ...areas, ...bubbles]
}
