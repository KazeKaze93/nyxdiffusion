import { create } from 'zustand'

/** The panels at the sides of Generate folded away: each by itself, and apart for the styles and
 * for the results in the middle. Kept in the browser. */
const KEY = 'nyxdiffusion.sidePanels'
export type Side = 'left' | 'right'
type Middle = 'styles' | 'results'
type Folded = Record<Middle, Record<Side, boolean>>

const read = (): Folded => {
  let kept: Partial<Record<Middle, Partial<Record<Side, unknown>>>> | null = null
  try {
    kept = JSON.parse(window.localStorage.getItem(KEY) ?? 'null')
  } catch {
    // Nothing kept, or not readable: both are open.
  }
  const of = (middle: Middle) => ({ left: kept?.[middle]?.left === true, right: kept?.[middle]?.right === true })
  return { styles: of('styles'), results: of('results') }
}

export const useSidePanels = create<Folded>(read)

export function foldPanel(middle: Middle, side: Side, folded: boolean) {
  const all = useSidePanels.getState()
  if (all[middle][side] === folded) return
  const next = { styles: all.styles, results: all.results, [middle]: { ...all[middle], [side]: folded } }
  useSidePanels.setState(next)
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // A browser that keeps nothing: it holds until the page is left.
  }
}
