import { t } from '@/lib/i18n'
import { storedLanguage } from '@/lib/i18n'
import type { Matrix, Picture } from '@/types'

/* The line under a picture of the library: what tells it from its neighbours. */

export type CaptionField = 'model' | 'seed' | 'size' | 'steps' | 'sampler' | 'time'
export const CAPTION_FIELDS: { value: CaptionField; label: string }[] = [
  { value: 'model', label: t('Checkpoint') },
  { value: 'seed', label: t('Seed') },
  { value: 'size', label: t('Size') },
  { value: 'steps', label: t('Steps and CFG') },
  { value: 'sampler', label: t('Sampler') },
  { value: 'time', label: t('Date and time') },
]

export const modelFile = (name: unknown) =>
  String(name ?? '')
    .replace(/\s*\[[0-9a-f]+\]$/, '')
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(safetensors|ckpt|gguf|sft)$/i, '')

/** The seed that tells a picture from its neighbours: the second noise's of one made like another,
 * its own where the variation was set in the form (then its request stands beside it). */
export const ownSeed = ({ own, seed, subseed }: Picture['params']) => (own ? seed : (subseed ?? seed))

/** The seed it was made with; '' when it is not known (an imported picture says -1). */
export const seedOf = (picture: Pick<Picture, 'params'>) => {
  const seed = ownSeed(picture.params)
  return seed === undefined || seed === null || Number(seed) < 0 ? '' : String(seed)
}

const time = (seconds: number, day: boolean) =>
  new Date(seconds * 1000).toLocaleString(storedLanguage(), { ...(day ? { day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit' })

/** Where a picture of an X/Y/Z plot stands: "CFG 8 · Steps 30". */
export function plotWords(matrix: Matrix) {
  return ([[matrix.xname, matrix.xs[matrix.x]], [matrix.yname, matrix.ys[matrix.y]], [matrix.zname, matrix.zs?.[matrix.z ?? 0]]] as const)
    .filter(([name, value]) => name && value !== undefined && value !== '')
    .map(([name, value]) => (String(value).startsWith(String(name)) ? value : `${name} ${value}`))
    .join(' · ')
}

/** `fields` null: what tells it apart, the axes of a plot or the model, the seed and the time;
 * `day`: the day is said too (not under a heading that says it already). */
export function captionOf(picture: Picture, fields: CaptionField[] | null, day = true) {
  const { params } = picture
  const seed = seedOf(picture)
  const said: Record<CaptionField, string> = {
    model: params.model ? modelFile(params.model) : '',
    seed: seed && t('seed {0}', seed),
    size: `${picture.width} × ${picture.height}`,
    steps: [params.steps && t('{0} {0|step|steps}', params.steps), params.cfg && `CFG ${params.cfg}`].filter(Boolean).join(' · '),
    sampler: params.sampler ?? '',
    time: time(picture.created, day),
  }
  if (fields) return fields.map((field) => said[field]).filter(Boolean).join(' · ')
  if (params.matrix) {
    const plot = plotWords(params.matrix)
    if (plot) return plot
  }
  return [said.seed, said.model, said.time].filter(Boolean).join(' · ')
}
