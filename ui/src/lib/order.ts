/** Orders of lists, without the page (lib/ordering.tsx is what drags). */
export type Side = 'before' | 'after'

/** The list with the one at `from` standing at `to`; the same list when there is nothing to do. */
export function reordered<T>(list: readonly T[], from: number, to: number): readonly T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/** Where the one from `from` stands when it is let go on this side of the one at `over`. */
export function landing(from: number, over: number, side: Side): number {
  const gap = over + (side === 'after' ? 1 : 0)
  return from < gap ? gap - 1 : gap
}

/** The side meant when the one from `from` is over another: a neighbour is stepped over wherever it is touched,
 * for its near side is where the dragged one already stands. */
export function sideTaken(from: number, over: number, side: Side): Side {
  return over === from + 1 ? 'after' : over === from - 1 ? 'before' : side
}
