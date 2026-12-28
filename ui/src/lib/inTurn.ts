/** Saves of one kind go to the server one after another, in the order they were asked for: the
 * last choice is the one kept, and its answer is the last to be put on the page. Sent side by
 * side, the answer to an earlier one could come later and undo it. */
const last = new Map<string, Promise<unknown>>()
const waiting = new Set<() => void>()

export function inTurn<T>(kind: string, ask: () => Promise<T>): Promise<T> {
  const before = last.get(kind)
  const mine = before
    ? new Promise<void>((go) => {
        const next = () => {
          waiting.delete(next)
          go()
        }
        waiting.add(next)
        void before.then(next, next)
      }).then(ask)
    : ask()
  last.set(kind, mine)
  const over = () => {
    if (last.get(kind) === mine) last.delete(kind)
  }
  void mine.then(over, over)
  return mine
}

// The page is being closed: what still waits is sent now, or it would be lost.
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => waiting.forEach((go) => go()))
