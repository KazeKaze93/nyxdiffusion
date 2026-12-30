import { api } from '@/api'
import { storedLanguage, t } from '@/lib/i18n'
import type { SavedFrom } from '@/types'

/* A file saved from here leads back to its picture or video by its checksum
 * (app/server/src/saved.rs). */

/** What a file was saved from: null when it is not known, undefined when that could not be asked. */
export async function savedFrom(file: File): Promise<SavedFrom | null | undefined> {
  try {
    // A large file is read only when one of its size was saved from here.
    if (!(await api.savedMaybe(file.size, file.name)).maybe) return null
    return (await api.savedFind(file, file.name)).saved
  } catch {
    return undefined
  }
}

/** Keep that a file the page made itself is of this version. The file is saved in any case. */
export async function keepSaved(file: Blob, id: string, name: string, how: 'cutout' | 'mockup' | 'grid') {
  try {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
    await api.savedKeep({ sha: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''), size: file.size, id, name, how })
  } catch {
    // It is only not found later.
  }
}

/** When and how a file was saved, in one line. */
export function savedHow({ at, how }: SavedFrom) {
  const kinds: Record<string, string> = {
    cutout: t('without its background'), mockup: t('on a mock-up'), grid: t('a plot of its batch'), library: t('a copy of the library’s file'),
    webm: 'WebM', gif: 'GIF',
  }
  const settings =
    how.kind === 'export'
      ? [
          { png: 'PNG', jpg: 'JPEG', webp: 'WebP' }[how.format ?? 'png'],
          how.quality ? t('quality {0}', how.quality) : '',
          how.long_side ? t('long side {0}', how.long_side) : '',
          how.mark ? (how.mark.text ? t('watermark “{0}”', how.mark.text) : t('with a watermark')) : '',
          how.words ? '' : t('without its settings'),
        ]
      : [kinds[how.kind] ?? '']
  const day = at ? new Date(at * 1000).toLocaleString(storedLanguage(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
  return [day, ...settings].filter(Boolean).join(' · ')
}
