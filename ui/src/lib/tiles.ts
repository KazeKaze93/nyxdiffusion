/** How a batch of few pictures fills the results: large for one, side by side for two, a row or two
 * rows for three and four, and so on up to MOST; more than that is a grid of plain tiles. */

/** The most pictures shown by the room there is; above it the tiles have a size of their own. */
export const MOST = 8
/** The gap between two tiles, and the least width of one. */
export const GAP = 8
const LEAST = 150
/** The share of the window's height the pictures take: something of the next batch stays in view. */
const SHARE = 0.72

/** The columns and the width of a tile that show `count` pictures of `ratio` (width / height)
 * largest in a window of `width` × `height`; null when a plain grid is the better way. */
export function fitTiles(count: number, ratio: number, width: number, height: number): { columns: number; width: number } | null {
  if (count < 1 || count > MOST || !(ratio > 0) || width < LEAST || height < 1) return null
  let best: { columns: number; width: number } | null = null
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns)
    const wide = (width - GAP * (columns - 1)) / columns
    const tall = ((height * SHARE - GAP * (rows - 1)) / rows) * ratio
    const tile = Math.floor(Math.min(wide, tall))
    if (!best || tile > best.width) best = { columns, width: tile }
  }
  // Too small a window for them all: the plain grid, which scrolls.
  return best && best.width >= LEAST ? best : null
}
