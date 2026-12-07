import type { RegionKind, RegionLook } from './types'

/** What an area drawn by hand can be for. */
export const KINDS: { value: RegionKind; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'sfx', label: 'Effect' },
  { value: 'mark', label: 'Mark' },
  { value: 'censor', label: 'Censor' },
  { value: 'tone', label: 'Tone' },
  { value: 'lines', label: 'Lines' },
  { value: 'frame', label: 'Window' },
  { value: 'keepout', label: 'Keep out' },
  { value: 'voice', label: 'Voice box' },
  { value: 'card', label: 'Card (form)' },
  { value: 'narration', label: 'Narration box' },
]

/** The looks of the kinds that have any, the first being the default (the server's order). */
export const LOOKS: Partial<Record<RegionKind, { value: RegionLook; label: string }[]>> = {
  censor: [
    { value: 'bar', label: 'Black' },
    { value: 'white', label: 'White' },
    { value: 'mosaic', label: 'Mosaic' },
    { value: 'blur', label: 'Blur' },
    { value: 'ghost', label: 'Ghost' },
  ],
  tone: [
    { value: 'dots', label: 'Dots' },
    { value: 'hatch', label: 'Lines' },
    { value: 'cross', label: 'Cross' },
    { value: 'fade', label: 'Fade' },
  ],
  lines: [
    { value: 'focus', label: 'Focus' },
    { value: 'speed', label: 'Speed' },
    { value: 'tremor', label: 'Tremor' },
    { value: 'halo', label: 'Halo' },
    { value: 'dashes', label: 'Dashes' },
  ],
  frame: [
    { value: 'border', label: 'Border' },
    { value: 'double', label: 'Double' },
    { value: 'dark', label: 'Dark' },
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
  censor: { label: 'Strength, %', hint: 'How coarse the mosaic is, how far the blur reaches, or how far each ghost copy is shifted' },
  tone: { label: 'Dot size, %', hint: 'How coarse the tone is' },
  lines: { label: 'Density, %', hint: 'How many lines there are; for a tremor, how many run beside the stroke; for a halo, how long the spikes are' },
  frame: { label: 'Border width, %', hint: 'How thick the border is' },
}
