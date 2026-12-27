import { useEffect, useRef } from 'react'

import { useStore } from '@/store'

/** The tools left with work in them that is kept for coming back (lib/work.ts), by tool and picture. */
const away = new Map<string, string>()
/** What was kept last, by tool and picture. */
const keptAs = new Map<string, string>()
/** Of the tool on the page: its title while it holds work that was not kept. */
let here = ''
const tell = () => useStore.getState().setUnkept(here || (away.values().next().value ?? ''))
/** What a tool held of a picture was kept after the tool was left. */
export function keptAway(title: string, picture: string) {
  if (away.delete(`${title}|${picture}`)) tell()
}

/** Tell the page that the tool on it holds work that was not kept, so that closing the program asks
 * first, also when another station is open by then.
 *
 * `signature` is '' while the tool holds nothing, and changes whenever its work does. The work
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
    tell()
    return () => {
      if (unkept && useStore.getState().kept === kept) away.set(mine, title)
      here = ''
      tell()
    }
  }, [unkept, title, fixing, kept, named])
}
