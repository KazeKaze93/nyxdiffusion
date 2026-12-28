type Point = [number, number, number]

/** The scale and the shift that put a model of these bounds into the middle of the view, two across
 * its diagonal. The scale works before the shift, so the shift is of the scaled middle. */
export function placed(min: Point, max: Point): { scale: number; shift: Point } {
  const scale = 2 / (Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1)
  const shift = [0, 1, 2].map((axis) => -((min[axis] + max[axis]) / 2) * scale) as Point
  return { scale, shift }
}
