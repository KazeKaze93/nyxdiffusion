import type { Point } from './types'

export const round = (p: Point): Point => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]

/** How far a point lies from the piece of line between two others. */
export function offLine(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const along = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / Math.max(dx * dx + dy * dy, 1e-6)))
  return Math.hypot(p[0] - a[0] - along * dx, p[1] - a[1] - along * dy)
}

/** A stroke with the points left out that lie on the line between the others. A stroke that ends where
 * it began has no line to lie on: measured from one, a circle painted over a palm became a dot. */
export function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points.map(round)
  const [a, b] = [points[0], points[points.length - 1]]
  let far = 0
  let at = -1
  for (let i = 1; i < points.length - 1; i++) {
    const d = offLine(points[i], a, b)
    if (d > far) {
      far = d
      at = i
    }
  }
  if (far <= tolerance || at < 0) return [round(a), round(b)]
  const left = simplify(points.slice(0, at + 1), tolerance)
  const right = simplify(points.slice(at), tolerance)
  return [...left.slice(0, -1), ...right]
}
