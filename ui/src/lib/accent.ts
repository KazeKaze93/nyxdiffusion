/* The accent of the page out of one colour: what is chosen, switched on or filled, progress and
 * the keyboard's focus. A user's pick keeps its hue; its lightness moves only as far as reading
 * needs, on the dark base and on the light one. The logo and the main button are not part of it.
 * Nothing in Settings offers it yet: theme.ts puts a kept accent on over any theme. */

type Rgb = [number, number, number]
export interface Hsl { h: number; s: number; l: number }
type Base = 'dark' | 'light'

/** The surfaces the accent lies on (--card and --raised of index.css): the hardest of each base. */
const SURFACE: Record<Base, Hsl> = { dark: { h: 224, s: 12, l: 14 }, light: { h: 220, s: 18, l: 94 } }
const DARK_WORDS: Hsl = { h: 224, s: 45, l: 7 }
const WHITE: Hsl = { h: 0, s: 0, l: 100 }

/** '#rrggbb' as hue, saturation and lightness; null for anything else. */
export function hslOf(hex: string): Hsl | null {
  const found = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!found) return null
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(found[1].slice(at, at + 2), 16) / 255) as Rgb
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)]
  const [l, d] = [(most + least) / 2, most - least]
  if (!d) return { h: 0, s: 0, l: l * 100 }
  const h = most === r ? ((g - b) / d + 6) % 6 : most === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: h * 60, s: (d / (1 - Math.abs(2 * l - 1))) * 100, l: l * 100 }
}

function rgbOf({ h, s, l }: Hsl): Rgb {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const part = (n: number) => {
    const k = (n + h / 30) % 12
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [part(0), part(8), part(4)]
}

/** The contrast of two colours as WCAG counts it, 1 to 21. */
export function contrast(one: Hsl, other: Hsl): number {
  const light = (colour: Hsl) => {
    const [r, g, b] = rgbOf(colour).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [a, b] = [light(one), light(other)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** The colour, lighter on dark and darker on light, until it stands out from all of `grounds`. */
function until(colour: Hsl, base: Base, least: number, grounds: Hsl[]): Hsl {
  const step = base === 'dark' ? 1 : -1
  let now = { ...colour, l: Math.round(colour.l) }
  while (now.l + step >= 0 && now.l + step <= 100 && grounds.some((ground) => contrast(now, ground) < least)) now = { ...now, l: now.l + step }
  return now
}

const whole = ({ h, s, l }: Hsl): Hsl => ({ h: Math.round(h) % 360, s: Math.round(s), l: Math.round(l) })
const said = ({ h, s, l }: Hsl) => `${h} ${s}% ${l}%`

/** The tokens of an accent (names of index.css without the dashes), or null when `hex` is none. */
export function accentTokens(hex: string, base: Base): Record<string, string> | null {
  const read = hslOf(hex)
  if (!read) return null
  const own = whole(read)
  const chosen = until(own, base, 3, [SURFACE[base]])
  const soft: Hsl = base === 'dark' ? { h: own.h, s: Math.min(own.s, 42), l: 20 } : { h: own.h, s: Math.min(own.s, 80), l: 92 }
  const words = until(chosen, base, 4.5, [SURFACE[base], soft])
  const on = contrast(chosen, WHITE) >= contrast(chosen, DARK_WORDS) ? WHITE : DARK_WORDS
  return {
    chosen: said(chosen),
    'chosen-text': said(words),
    'chosen-foreground': said(on),
    'chosen-soft': said(soft),
    progress: said(chosen),
    ring: said(chosen),
  }
}
