import { t } from '@/lib/i18n'

/** What a job at work is doing (nyxdiffusion/stages.py), in words. */
const WORDS: Record<string, string> = {
  load: t('loading the model'),
  enlarge: t('upscaling'),
  hires: t('Hires fix'),
  detail: 'ADetailer',
  read: t('reading the frames'),
  decode: t('decoding the frames'),
}

/** How a job at work stands: what it is doing, and the share done, 0 to 1; null while nothing can be counted.
 * One picture goes by the share of its stage, several by the share of them all, so that the bar does not run
 * back and forth. */
export function standing({ progress, stage, share, total = 1 }: { progress: number; stage?: string; share?: number; total?: number }): { doing: string; share: number | null } {
  const doing = WORDS[stage ?? ''] ?? ''
  const all = progress > 0 ? progress : null
  // A model taken to the card between two passes is no news: the share of what is made stays.
  if (!doing || (stage === 'load' && all !== null)) return { doing: all === null ? t('getting ready') : '', share: all }
  return { doing, share: total > 1 ? all : share ?? null }
}

export const percent = (share: number | null) => (share === null ? '' : `${Math.round(share * 100)}%`)
