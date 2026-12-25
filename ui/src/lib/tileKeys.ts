/** The arrow keys in a grid of tiles: from the tile with the focus to the one beside it, or to
 * the nearest of the row above or below, over the headings between. Home and End go to the first
 * and the last tile. False when the key is not for the tiles. */
export function moveInTiles(box: HTMLElement, from: EventTarget | null, key: string): boolean {
  const at = from instanceof HTMLElement ? from.closest<HTMLElement>('[data-cell]') : null
  if (!at) return false
  const cells = [...box.querySelectorAll<HTMLElement>('[data-cell]')]
  const place = cells.indexOf(at)
  let to: HTMLElement | undefined
  if (key === 'ArrowRight') to = cells[place + 1]
  else if (key === 'ArrowLeft') to = cells[place - 1]
  else if (key === 'Home') to = cells[0]
  else if (key === 'End') to = cells[cells.length - 1]
  else if (key === 'ArrowDown' || key === 'ArrowUp') {
    const here = at.getBoundingClientRect()
    const middle = here.left + here.width / 2
    const step = key === 'ArrowDown' ? 1 : -1
    let row: number | null = null
    let best = Infinity
    for (let next = place + step; next >= 0 && next < cells.length; next += step) {
      const one = cells[next].getBoundingClientRect()
      if (step > 0 ? one.top < here.bottom - 1 : one.bottom > here.top + 1) continue
      const edge = step > 0 ? one.top : one.bottom
      if (row !== null && Math.abs(edge - row) > 2) break
      row = edge
      const away = Math.abs(one.left + one.width / 2 - middle)
      if (away < best) [best, to] = [away, cells[next]]
    }
  } else return false
  focusTile(to)
  return true
}

export function focusTile(cell: HTMLElement | null | undefined) {
  const button = cell?.querySelector<HTMLElement>('button')
  button?.focus({ preventScroll: true })
  cell?.scrollIntoView({ block: 'nearest' })
}
