import type { Point } from './types'

/** A line drawn by hand with no more than `most` points: those that shape it least are left out, the ends stay.
 * The server takes that many and drops the rest, so a long stroke would end too early. */
export function thinned(points: Point[], most: number): Point[] {
  if (points.length <= most) return points
  // How far each point lies from the line drawn without it (Douglas and Peucker): the most needed ones are taken.
  const need = new Array<number>(points.length).fill(0)
  need[0] = need[points.length - 1] = Infinity
  const spans: [number, number, number][] = [[0, points.length - 1, Infinity]]
  while (spans.length) {
    const [from, to, above] = spans.pop()!
    if (to - from < 2) continue
    const [ax, ay] = points[from]
    const [dx, dy] = [points[to][0] - ax, points[to][1] - ay]
    const length = dx * dx + dy * dy
    let [far, at] = [-1, from + 1]
    for (let i = from + 1; i < to; i += 1) {
      const [px, py] = [points[i][0] - ax, points[i][1] - ay]
      const along = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0
      const off = Math.hypot(px - along * dx, py - along * dy)
      if (off > far) [far, at] = [off, i]
    }
    // A point is never more needed than the one its span was cut at, so what is taken makes one line.
    need[at] = Math.min(far, above)
    spans.push([from, at, need[at]], [at, to, need[at]])
  }
  const taken = new Set(
    need
      .map((value, index) => [value, index] as const)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])
      .slice(0, most)
      .map(([, index]) => index),
  )
  return points.filter((_, index) => taken.has(index))
}
