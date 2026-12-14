import type { ComponentType } from 'react'

import { Colour } from './sections/Colour'
import { Detail } from './sections/Detail'
import { Light } from './sections/Light'
import { Texture } from './sections/Texture'
import { Tone } from './sections/Tone'
import { t } from '@/lib/i18n'

/* The sections of Adjust's panel for the whole picture, in the canonical order (handoff 18 §4.4).
 * A later iteration adds an entry here, or adds its op to one: that is the whole of its page
 * work outside its own body. Parts come after these, apart. */

export interface Section {
  id: string
  title: string
  /** The steps the section sets: its dot, eye and Reset are over these. */
  ops: string[]
  Body: ComponentType
}

export const SECTIONS: Section[] = [
  { id: 'tone', title: t('Tone'), ops: ['levels', 'haze', 'curve'], Body: Tone },
  { id: 'colour', title: t('Colour'), ops: ['white_balance', 'saturation', 'hsl', 'split_toning', 'lut', 'colour_match', 'gradient_map'], Body: Colour },
  { id: 'detail', title: t('Detail'), ops: ['denoise', 'jpeg', 'sharpen', 'clarity', 'fine_detail'], Body: Detail },
  { id: 'light', title: t('Light'), ops: ['vignette', 'bloom', 'glow', 'depth_of_field'], Body: Light },
  { id: 'texture', title: t('Texture'), ops: ['line_art', 'halftone', 'aberration', 'grain'], Body: Texture },
]

/** Which section holds an op, for the large view's lines. */
export const sectionOf = (op: string) => SECTIONS.find((section) => section.ops.includes(op))
