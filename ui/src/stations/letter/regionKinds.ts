import type { RegionKind, RegionLook } from './types'
import { t } from '@/lib/i18n'

/** What an area drawn by hand can be for. */
export const KINDS: { value: RegionKind; label: string }[] = [
  { value: 'text', label: t('Text') },
  { value: 'sfx', label: t('Effect') },
  { value: 'mark', label: t('Mark') },
  { value: 'censor', label: t('Censor') },
  { value: 'tone', label: t('Tone') },
  { value: 'lines', label: t('Effect lines') },
  { value: 'frame', label: t('Window') },
  { value: 'keepout', label: t('Keep out') },
  { value: 'voice', label: t('Voice box') },
  { value: 'card', label: t('Card (form)') },
  { value: 'narration', label: t('Narration box') },
]

/** The looks of the kinds that have any, the first being the default (the server's order). */
export const LOOKS: Partial<Record<RegionKind, { value: RegionLook; label: string }[]>> = {
  censor: [
    { value: 'bar', label: t('Black') },
    { value: 'white', label: t('White') },
    { value: 'mosaic', label: t('Mosaic') },
    { value: 'blur', label: t('Blur') },
    { value: 'ghost', label: t('Ghost') },
  ],
  tone: [
    { value: 'dots', label: t('Dots') },
    { value: 'hatch', label: t('Hatching') },
    { value: 'cross', label: t('Cross') },
    { value: 'fade', label: t('Fade') },
  ],
  lines: [
    { value: 'focus', label: t('Focus') },
    { value: 'speed', label: t('Speed') },
    { value: 'tremor', label: t('Tremor') },
    { value: 'halo', label: t('Halo') },
    { value: 'dashes', label: t('Dashes') },
  ],
  frame: [
    { value: 'border', label: t('Border') },
    { value: 'double', label: t('Double') },
    { value: 'dark', label: t('Dark frame') },
    { value: 'xray', label: 'X-ray' },
  ],
}

/** The look an area of this kind has when none is set. */
export const firstLook = (kind: RegionKind): RegionLook | undefined => LOOKS[kind]?.[0].value

/** Areas that are painted on the art, under the lettering. */
export const painted = (kind: RegionKind) => kind === 'censor' || kind === 'tone' || kind === 'lines' || kind === 'frame'

/** Areas that carry a color of their own. */
export const inked = (kind: RegionKind) => kind === 'mark' || kind === 'tone' || kind === 'lines' || kind === 'frame'

/** What the "Size, %" slider of an area is called, and what it does, by kind. */
export const STRENGTH: Partial<Record<RegionKind, { label: string; hint: string }>> = {
  censor: { label: t('Strength, %'), hint: t('How coarse the mosaic is, how far the blur reaches, or how far each ghost copy is shifted') },
  tone: { label: t('Dot size, %'), hint: t('How coarse the tone is') },
  lines: { label: t('Density, %'), hint: t('How many lines there are; for a tremor, how many run beside the stroke; for a halo, how long the spikes are') },
  frame: { label: t('Border width, %'), hint: t('How thick the border is') },
}
