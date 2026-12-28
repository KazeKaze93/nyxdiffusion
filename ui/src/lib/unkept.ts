import { useEffect, useRef } from 'react'

import { useStore } from '@/store'

/** The tools left with work in them that is kept for coming back (lib/work.ts), by tool and picture. */
const away = new Map<string, string>()
/** What was kept last, by tool and picture. */
const keptAs = new Map<string, string>()
/** Of the tool on the page: its title while it holds work that was not kept, and the picture it is of. */
let here = ''
let hereOf = ''
/** Deleted pictures: a tool left with work on one of them has nothing to ask about. */
const deleted = new Set<string>()
const tell = () => useStore.getState().setUnkept(here || (away.values().next().value ?? ''))
/** What a tool held of a picture was kept after the tool was left. */
export function keptAway(title: string, picture: string) {
  if (away.delete(`${title}|${picture}`)) tell()
}

/** The tool that holds work on one of these pictures that was not kept, or ''. */
export function heldOf(pictures: string[]): string {
  if (here && pictures.includes(hereOf)) return here
  for (const [key, title] of away) if (pictures.some((picture) => key.endsWith(`|${picture}`))) return title
  return ''
}
/** These pictures are deleted, and what was held of them is nothing to ask about on leaving. The answer
 * takes that back, when they are. */
export function letGo(pictures: Set<string>): () => void {
  const gone = [...away].filter(([key]) => pictures.has(key.slice(key.lastIndexOf('|') + 1)))
  for (const [key] of gone) away.delete(key)
  if (here && pictures.has(hereOf)) gone.push([`${here}|${hereOf}`, here])
  for (const id of pictures) deleted.add(id)
  if (gone.length) tell()
  return () => {
    for (const id of pictures) deleted.delete(id)
    for (const [key, title] of gone) away.set(key, title)
    if (gone.length) tell()
  }
}

/** Tell the page that the tool on it holds work that was not kept, so that closing the program asks
 * first, also when another station is open by then.
 *
 * `signature` is '' while the tool holds nothing, and changes whenever its work does. A job of the tool
 * counts from its start: its variants come also when the tool was left meanwhile. The work
 * counts as kept from the moment something is kept from the tool until it changes again.
 * `title` is the title of the question asked on leaving. `named`: the signature names the work it is of
 * and no other has the same, so what was kept is known also after the tool was left and opened again. */
export function useUnkept(title: string, signature: string, named = false) {
  const kept = useStore((state) => state.kept)
  const fixing = useStore((state) => state.fixing)
  const last = () => (named ? (keptAs.get(`${title}|${fixing}`) ?? '') : '')
  const settled = useRef({ kept, fixing, signature: '' })
  if (settled.current.signature === '') settled.current.signature = last()
  // Kept just now: what is there now is not unkept work. Another picture has work of its own.
  if (settled.current.kept !== kept) settled.current = { kept, fixing, signature }
  else if (settled.current.fixing !== fixing) settled.current = { kept, fixing, signature: last() }
  const unkept = signature !== '' && signature !== settled.current.signature
  const before = useRef(kept)
  useEffect(() => {
    const mine = `${title}|${fixing}`
    away.delete(mine)
    // A new version of the picture: what the other tools held was for the one before.
    if (before.current !== kept && named) keptAs.set(mine, settled.current.signature)
    if (before.current !== kept) for (const key of [...away.keys()]) if (key.endsWith(`|${fixing}`)) away.delete(key)
    before.current = kept
    here = unkept ? title : ''
    hereOf = fixing ?? ''
    tell()
    return () => {
      if (unkept && !deleted.has(fixing ?? '') && useStore.getState().kept === kept) away.set(mine, title)
      here = ''
      tell()
    }
  }, [unkept, title, fixing, kept, named])
}
