import { t } from '@/lib/i18n'
import type { Options } from '@/types'

/* ControlNet by the words of the page: its kinds, and which models go with which checkpoint. */

/** The kinds' names and lines on the page, by the server's type. */
export const KINDS: Record<string, { name: string; line: string }> = {
  pose: { name: t('Pose'), line: t('the body’s pose as a skeleton; clothes, face and style come from the prompt') },
  lines: { name: t('Lines'), line: t('the drawn lines of the picture') },
  edges: { name: t('Edges'), line: t('the hard edges found in the picture; the thresholds set how many') },
  softedge: { name: t('Soft edges'), line: t('the outlines without fine detail') },
  scribble: { name: t('Scribble'), line: t('rough strokes, as a sketch has them') },
  depth: { name: t('Depth'), line: t('what is near and what is far') },
  normal: { name: t('Surfaces'), line: t('which way each surface faces') },
  segmentation: { name: t('Areas'), line: t('which area is which thing: sky, wall, person') },
  tile: { name: t('Detail'), line: t('the picture itself, drawn again with more detail') },
  recolor: { name: t('Light and dark'), line: t('the light and dark of the picture, coloured anew') },
  inpaint: { name: t('Fill'), line: t('a spot filled so that it fits what is around it') },
  qr: { name: t('QR code'), line: t('a QR code or a black and white shape drawn into the scene; the code scans at a weight of about 1.1 on SD 1.5 and 1.6 to 2 on SDXL, lower draws more scene. Whether it reads is said at the picture') },
}

export const kindName = (type: string) => KINDS[type]?.name ?? type

/** Whether a ControlNet model goes with a checkpoint of `base`: yes, too, where either is not known. */
export const goesWith = (model: string, base: string, bases?: Record<string, string>) => !base || !bases?.[model] || bases[model] === base

/** The first model of a kind that goes with the checkpoint; none of them does: the first. */
export const modelOfKind = (models: string[], base: string, bases?: Record<string, string>) => models.find((model) => goesWith(model, base, bases)) ?? models[0] ?? ''

/** What stands in the way of the chosen ControlNets on this checkpoint, or ''. */
export function basesBlock(guides: { model: string }[] | undefined, base: string, controls: Options['controls']): string {
  const at = (guides ?? []).findIndex((guide) => !goesWith(guide.model, base, controls?.bases))
  if (at < 0) return ''
  return t('ControlNet {0}: its model is for {1}, the checkpoint is {2}. Choose another ControlNet model.', at + 1, controls!.bases![guides![at].model], base)
}
