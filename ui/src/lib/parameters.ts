import { t } from '@/lib/i18n'
import { mergeWords } from '@/lib/merge'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/** All the data of a picture as the A1111 family writes it (library.py `describe`): pasted into
 * the prompt of A1111, Forge or reForge, its arrow button reads it back. */
export function parametersOf(picture: Pick<Picture, 'params' | 'width' | 'height'>): string {
  const { params } = picture
  const noise = typeof params.sampling?.a1111noise === 'object' ? params.sampling.a1111noise : undefined
  const parts: [string, unknown][] = [
    ['Steps', params.steps],
    ['Sampler', params.sampler],
    ['Schedule type', params.ownSchedule ? undefined : params.scheduler],
    ['CFG scale', params.cfg],
    ['Distilled CFG Scale', params.guidance],
    ['Seed', params.seed],
    ['Size', `${picture.width}x${picture.height}`],
    ['Model', params.model],
    ['Merge', params.merge && JSON.stringify(mergeWords(params.merge, (text) => text))],
    ['Clip skip', params.clipSkip || undefined],
    ['VAE', params.vae],
    ['Variation seed', params.variation ? params.subseed : undefined],
    ['Variation seed strength', params.variation || undefined],
    ['Variations before', params.starts?.map(([share, seed]) => `${seed} at ${share}`).join('; ')],
    ['ENSD', noise?.ensd || undefined],
    ['RNG', noise?.source],
  ]
  const line = parts
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => `${name}: ${value}`)
    .join(', ')
  return [params.prompt ?? '', params.negative ? `Negative prompt: ${params.negative}` : '', line].filter((one, index) => index === 0 || one).join('\n')
}

/** Put a text on the clipboard and say so; where it cannot be, that is said. */
export async function copyText(text: string, notice: string) {
  try {
    await navigator.clipboard.writeText(text)
    useStore.setState({ notice, noticeUndo: null })
  } catch {
    useStore.setState({ notice: t('The clipboard is not available here.'), noticeUndo: null })
  }
}
