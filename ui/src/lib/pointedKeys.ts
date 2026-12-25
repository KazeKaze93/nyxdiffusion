import { keyOf } from './keyOf'

/** The keys written on a tile work on the tile under the mouse, whichever was pressed last.
 *
 * Arrows and Tab hand them back to the tile with the focus until the mouse moves again. */
interface Pointed {
  box: HTMLElement
  /** Does what the key is for; false when it is not one of the tile's. */
  act: { current: (key: string, held?: boolean) => boolean }
  x: number
  y: number
}

let pointed: Pointed | null = null

/** A key that belongs to what has the focus: a field, a list, a menu, a window. */
const taken = (target: EventTarget | null) =>
  target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable=true], [role=combobox], [role=listbox], [role=menu], [role=dialog]')

function onKey(event: KeyboardEvent) {
  if (!pointed) return
  if (event.key.startsWith('Arrow') || event.key === 'Tab') return pointAway(pointed.box)
  if (event.ctrlKey || event.metaKey || event.altKey || taken(event.target)) return
  // Something opened over the tile since the mouse last moved: the key is not for the tile.
  const top = document.elementFromPoint(pointed.x, pointed.y)
  if (!top || !pointed.box.contains(top)) return
  if (!pointed.act.current(keyOf(event), event.repeat)) return
  event.preventDefault()
  event.stopPropagation()
}

export function pointAt(box: HTMLElement, act: Pointed['act'], x: number, y: number) {
  if (!pointed) window.addEventListener('keydown', onKey, true)
  pointed = { box, act, x, y }
}

export function pointAway(box: HTMLElement) {
  if (pointed?.box !== box) return
  pointed = null
  window.removeEventListener('keydown', onKey, true)
}
