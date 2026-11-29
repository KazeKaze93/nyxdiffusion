import type { EyeItem, Point } from './types'

/** The eye's frame, as anatomy_fix/eye.py has it: `along` from the inner corner to the
 * outer one, `down` across it towards the cheek. */
export function frame(eye: Pick<EyeItem, 'inner' | 'outer'>) {
  const dx = eye.outer[0] - eye.inner[0]
  const dy = eye.outer[1] - eye.inner[1]
  const length = Math.max(Math.hypot(dx, dy), 1e-6)
  const along: Point = [dx / length, dy / length]
  let down: Point = [-along[1], along[0]]
  if (down[1] < 0) down = [-down[0], -down[1]]
  return { along, down, length }
}

/** The upper and the lower lid, as eye.py draws them: quadratic curves from corner to
 * corner, the upper one over the iris by `cover` radii, the lower one under it. */
export function lids(eye: EyeItem, steps = 24): [Point[], Point[]] {
  const { along, down, length } = frame(eye)
  const rel: Point = [eye.iris[0] - eye.inner[0], eye.iris[1] - eye.inner[1]]
  const iu = rel[0] * along[0] + rel[1] * along[1]
  const iv = rel[0] * down[0] + rel[1] * down[1]
  const r = eye.radius
  const top = Math.min(iv - r * (1 - eye.cover), -0.05 * length)
  const bottom = Math.max(iv + r * (1 - eye.lower), 0.05 * length)
  const cu = Math.min(Math.max(iu, 0.25 * length), 0.75 * length)
  const curve = (peak: number) => {
    const pts: Point[] = []
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1)
      const u = 2 * (1 - t) * t * cu + t * t * length
      const v = 2 * (1 - t) * t * 2 * peak
      pts.push([eye.inner[0] + along[0] * u + down[0] * v, eye.inner[1] + along[1] * u + down[1] * v])
    }
    return pts
  }
  return [curve(top), curve(bottom)]
}

/** A new eye from a drag between its corners: the iris in the middle, a size eyes have. */
export function eyeFrom(inner: Point, outer: Point, id: string, redraw: boolean): EyeItem {
  const length = Math.hypot(outer[0] - inner[0], outer[1] - inner[1])
  const radius = Math.round(length * 0.24 * 10) / 10
  const { down } = frame({ inner, outer })
  // The iris sits a little under the line between the corners.
  const mid: Point = [(inner[0] + outer[0]) / 2, (inner[1] + outer[1]) / 2]
  const iris: Point = [Math.round((mid[0] + down[0] * radius * 0.15) * 10) / 10, Math.round((mid[1] + down[1] * radius * 0.15) * 10) / 10]
  return { id, inner, outer, iris, radius, cover: 0.45, lower: 0.25, redraw }
}

/** Where the handle that sets the iris's size sits: on its rim, towards the outer corner. */
export function radiusHandle(eye: EyeItem): Point {
  const { along } = frame(eye)
  return [eye.iris[0] + along[0] * eye.radius, eye.iris[1] + along[1] * eye.radius]
}
