import { useEffect, useRef } from 'react'

import { useStore } from '@/store'

/** The tools left with work in them that is kept for coming back (lib/work.ts), by tool and picture. */
const away = new Map<string, string>()
const tell = (title: string) => useStore.getState().setUnkept(title || (away.values().next().value ?? ''))

/** Tell the page that the tool on it holds work that was not kept, so that closing the program asks
 * first, also when another station is open by then.
 *
 * `signature` is '' while the tool holds nothing, and changes whenever its work does. The work
 * counts as kept from the moment something is kept from the tool until it changes again.
 * `title` is the title of the question asked on leaving. */
export function useUnkept(title: string, signature: string) {
  const kept = useStore((state) => state.kept)
  const fixing = useStore((state) => state.fixing)
  const settled = useRef({ kept, fixing, signature: '' })
  // Kept just now: what is there now is not unkept work. Another picture has work of its own.
  if (settled.current.kept !== kept) settled.current = { kept, fixing, signature }
  else if (settled.current.fixing !== fixing) settled.current = { kept, fixing, signature: '' }
  const unkept = signature !== '' && signature !== settled.current.signature
  const before = useRef(kept)
  useEffect(() => {
    const mine = `${title}|${fixing}`
    away.delete(mine)
    // A new version of the picture: what the other tools held was for the one before.
    if (before.current !== kept) for (const key of [...away.keys()]) if (key.endsWith(`|${fixing}`)) away.delete(key)
    before.current = kept
    tell(unkept ? title : '')
    return () => {
      if (unkept && useStore.getState().kept === kept) away.set(mine, title)
      tell('')
    }
  }, [unkept, title, fixing, kept])
}
