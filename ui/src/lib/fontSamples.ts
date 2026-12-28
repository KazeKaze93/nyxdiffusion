/** The names of Google's fonts drawn in their own letters, from Fontsource's small cuts by
 * script (app/server/src/fontsource.rs), and which of them are marked as favourites. */
import { api } from '@/api'
import type { CatalogFont, FontCut } from '@/types'

const KEY = 'nyxdiffusion.fonts.favourites'

export function favouriteFonts(): string[] {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string') : []
  } catch {
    return []
  }
}

export function keepFavouriteFonts(ids: string[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(ids))
  } catch {
    /* the choice lasts while the page is open */
  }
  return ids
}

const RANGES: Record<string, string> = {
  latin: 'U+0000-024F, U+2000-206F, U+20AC, U+2122',
  cyrillic: 'U+0400-052F, U+2116',
}
const asked = new Map<string, Promise<boolean>>()

/** The name the page knows a font's face by; its usual one without `face`. */
const nameOf = (font: CatalogFont, face?: FontCut) => `sample ${font.id}${face ? ` ${face.join(' ')}` : ''}`

function cut(font: CatalogFont, subset: string, face?: FontCut) {
  const key = `${nameOf(font, face)}:${subset}`
  let coming = asked.get(key)
  if (!coming) {
    const made = new FontFace(nameOf(font, face), `url("${api.fontSampleUrl(font.id, subset, face)}")`, RANGES[subset] ? { unicodeRange: RANGES[subset] } : {})
    coming = made.load().then(
      (loaded) => {
        document.fonts.add(loaded)
        return true
      },
      () => {
        // Asked for again the next time it comes into sight.
        asked.delete(key)
        return false
      },
    )
    asked.set(key, coming)
  }
  return coming
}

/** Fetches what `words` need of a font, in its usual face or in `face`; its family name for the page, or '' when it cannot be shown. */
export async function showSample(font: CatalogFont, words: string, face?: FontCut) {
  const wanted = ['latin', ...(/[\u0400-\u052f]/.test(words) ? ['cyrillic'] : [])].filter((subset) => font.subsets.includes(subset))
  const came = await Promise.all(wanted.map((subset) => cut(font, subset, face)))
  return came.some(Boolean) ? nameOf(font, face) : ''
}
