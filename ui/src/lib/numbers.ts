/** Numbers of the page's fields: shown with a point, as Stable Diffusion writes them, and read
 * with a point or a comma. No imports: the tests take it alone. */

/** What was typed as a number, or null for what is none: '', '-', 'abc', '1.2.3'. */
export function readNumber(text: string): number | null {
  const plain = text.trim().replace(/[\s\u00a0]/g, '').replace(',', '.').replace('−', '-')
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : null
}

/** Kept to its ends and free of the noise of floats (0.1 + 0.2). A typed value keeps its own
 * decimals: the step is for the buttons, not a limit. */
export const keepIn = (value: number, min: number, max: number) => Number(Math.min(max, Math.max(min, value)).toFixed(6))

/** One step from here, to the grid of steps: 13 with a step of 8 goes to 16 up and to 8 down. */
export function stepFrom(value: number, by: number, step: number, min: number, max: number): number {
  const at = (value - (Number.isFinite(min) ? min : 0)) / step
  const near = Math.round(at)
  const on = Math.abs(at - near) < 1e-6
  const next = on ? near + by : by > 0 ? Math.ceil(at) + by - 1 : Math.floor(at) + by + 1
  return keepIn(Number(((Number.isFinite(min) ? min : 0) + next * step).toFixed(6)), min, max)
}

/** As it is written: 5, 0.4, never 5.0 or 1e-7. */
export const showNumber = (value: number) => String(Number(value.toFixed(6)))

import { asSeed, isSet, type Seed } from './seeds'

/** The seed of the picture made last, of batches listed newest first. */
export const lastSeedOf = (sheets: { pictures: { params: { seed?: unknown } }[] }[]): Seed | undefined => {
  const seed = asSeed(sheets.find((sheet) => sheet.pictures.length)?.pictures.at(-1)?.params.seed)
  return seed !== undefined && isSet(seed) ? seed : undefined
}
