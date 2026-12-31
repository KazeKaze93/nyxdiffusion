import { create } from 'zustand'

import { useStore } from '@/store'

/** One notice on the page. `undo` is what its button does, while it can be done. */
export interface Said {
  id: number
  text: string
  undo: { label?: string; run: () => void; aside?: boolean; stays?: boolean } | null
}

/** As many notices as stand on the page at once. */
const MOST = 3

/** The notices on the page, the newest last. The stations say one with `notice` and `noticeUndo`
 * of the store, as they always did; here each stays for its own time, so that one said a moment
 * later does not take away the other's `Undo`. */
export const useMessages = create<{ said: Said[] }>(() => ({ said: [] }))

let next = 1
/** The one the store's `notice` stands for now. */
let current = 0

const said = () => useMessages.getState().said

/** A button that undoes something. One `aside` (show a file) can be pressed at any time and stands in nobody's way. */
const undoes = (entry: Said) => !!entry.undo && !entry.undo.aside

/** What was done last is undone first: many an Undo puts back the whole of what was there, or
 * undoes the last thing done. An older one can be undone again once all after it are undone. */
export const canUndo = (all: Said[], entry: Said) => !!entry.undo && (!!entry.undo.aside || !all.some((other) => other.id > entry.id && undoes(other)))

/** Take one off the page. What it did stays done, so nothing before it can be undone any more. */
export function leave(id: number) {
  const gone = said().find((entry) => entry.id === id)
  if (!gone) return
  const left = said().filter((entry) => entry.id !== id)
  useMessages.setState({ said: undoes(gone) ? left.map((entry) => (entry.id < id && undoes(entry) ? { ...entry, undo: null } : entry)) : left })
  if (current !== id) return
  current = 0
  useStore.setState({ notice: '', noticeUndo: null })
}

export function undo(id: number) {
  const entry = said().find((one) => one.id === id)
  if (!entry?.undo || !canUndo(said(), entry)) return
  useMessages.setState({ said: said().filter((one) => one.id !== id) })
  // What its Undo says of the store's notice is about itself, not about the ones still here.
  current = 0
  entry.undo.run()
}

useStore.subscribe((state, before) => {
  if (state.notice === before.notice && state.noticeUndo === before.noticeUndo) return
  const last = said().find((entry) => entry.id === current)
  // `Expanding the prompt…`: what comes after takes its place.
  const passing = !!last && !last.undo && last.text.endsWith('…')
  if (!state.notice) {
    // An error does not take away what was said before it, nor its Undo.
    if (last && !last.undo?.stays && (passing || !state.error || state.error === before.error)) leave(last.id)
    current = 0
    return
  }
  const run = state.noticeUndo?.notice === state.notice ? state.noticeUndo : null
  const entry: Said = { id: next++, text: state.notice, undo: run && { label: run.label, run: run.run, aside: run.aside, stays: run.stays } }
  current = entry.id
  // The same words again are the same message, unless each has something of its own to undo.
  const kept = said().filter((one) => !(one === last && passing) && !(one.text === entry.text && !one.undo))
  // What the user still has to do gives no place up to what is only told.
  const passes = kept.filter((one) => !one.undo?.stays)
  const pushed = new Set(passes.slice(0, Math.max(0, kept.length + 1 - MOST)))
  useMessages.setState({ said: [...kept.filter((one) => !pushed.has(one)), entry] })
})
