import { t } from '@/lib/i18n'
import type { Options } from '@/types'

/* ControlNet by the words of the page: its kinds, and which models go with which checkpoint. */

/** The kinds' names and lines on the page, by the server's type. */
export const KINDS: Record<string, { name: string; line: string }> = {
  pose: { name: t('Pose'), line: t('the body’s pose as a skeleton; clothes, face and style come from the prompt') },
  lines: { name: t('Lineart'), line: t('the drawn lines of the picture') },
  edges: { name: t('Edges (Canny)'), line: t('the hard edges found in the picture; the thresholds set how many') },
  softedge: { name: t('SoftEdge'), line: t('the outlines without fine detail') },
  scribble: { name: t('Scribble'), line: t('rough strokes, as a sketch has them') },
  depth: { name: t('Depth'), line: t('what is near and what is far') },
  normal: { name: t('Normal map'), line: t('which way each surface faces') },
  segmentation: { name: t('Segmentation'), line: t('which area is which thing: sky, wall, person') },
  tile: { name: t('Tile/Blur'), line: t('the picture itself, drawn again with more detail') },
  recolor: { name: t('Recolor'), line: t('the light and dark of the picture, coloured anew') },
  inpaint: { name: t('Inpaint'), line: t('a spot filled so that it fits what is around it') },
  qr: { name: t('QR code'), line: t('a QR code or a black and white shape drawn into the scene; the code scans at a weight of about 1.1 on SD 1.5 and 1.6 to 2 on SDXL, lower draws more scene. Whether it reads is said at the picture') },
}

export const kindName = (type: string) => KINDS[type]?.name ?? type

type Controls = Options['controls']

/** Whether `base` is that of a family of its own (Z-Image, FLUX.1), whose ControlNets are told by what is in their files. */
const ofFamily = (base: string, controls: Controls) => Object.values(controls?.families ?? {}).includes(base)

/** Whether a ControlNet model goes with a checkpoint of `base`: yes, too, where either is not known,
 * but for a family of its own, which takes no file that is not known to be made for it. */
export const goesWith = (model: string, base: string, controls: Controls) =>
  !base || (controls?.bases?.[model] ?? (ofFamily(base, controls) ? '' : base)) === base

/** The first model of a kind that goes with the checkpoint; none of them does: the first. */
export const modelOfKind = (models: string[], base: string, controls: Controls) => models.find((model) => goesWith(model, base, controls)) ?? models[0] ?? ''

/** The kinds to choose from with a checkpoint of `base`: for a family of its own only those a file made for it knows. */
export const kindsFor = (base: string, controls: Controls) =>
  Object.keys(controls?.types ?? {}).filter((type) => !ofFamily(base, controls) || controls!.types[type].models.some((model) => goesWith(model, base, controls)))

/** Whether a model of `family` ('' for SD and SDXL) can be led by a ControlNet that is installed here. */
export const canControl = (family: string, controls: Controls) =>
  family ? !!controls?.families?.[family] && kindsFor(controls.families[family], controls).length > 0 : Object.keys(controls?.types ?? {}).length > 0

/** Whether a unit's model can act in a part of the picture (`mask`) or of the steps (`steps`). */
export const canDo = (model: string, what: 'mask' | 'steps', controls: Controls) => !controls?.without?.[model]?.includes(what)

/** What a unit must let go of when it is given `model`: the mask or the steps that one cannot do. */
export const letGo = (model: string, controls: Controls) => ({
  ...(canDo(model, 'mask', controls) ? {} : { mask: undefined }),
  ...(canDo(model, 'steps', controls) ? {} : { start: 0, end: 1 }),
})

/** What stands in the way of the chosen ControlNets on this checkpoint, or ''. */
export function basesBlock(guides: { model: string }[] | undefined, base: string, controls: Controls): string {
  const at = (guides ?? []).findIndex((guide) => !goesWith(guide.model, base, controls))
  if (at < 0) return ''
  const made = controls?.bases?.[guides![at].model]
  if (!made) return t('ControlNet {0}: its model is not one for {1}. Choose another ControlNet model.', at + 1, base)
  return t('ControlNet {0}: its model is for {1}, the checkpoint is {2}. Choose another ControlNet model.', at + 1, made, base)
}
