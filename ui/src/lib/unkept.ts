import { useEffect, useRef } from 'react'

import { useStore } from '@/store'

/** Tell the page that the tool on it holds work that was not kept, so that leaving asks first.
 *
 * `signature` is '' while the tool holds nothing, and changes whenever its work does. The work
 * counts as kept from the moment something is kept from the tool until it changes again.
 * `title` is the title of the question asked on leaving. */
export function useUnkept(title: string, signature: string) {
  const kept = useStore((state) => state.kept)
  const fixing = useStore((state) => state.fixing)
  const settled = useRef({ kept, fixing, signature: '' })
  // Kept just now, or another picture sent here: what is there now is not unkept work.
  if (settled.current.kept !== kept || settled.current.fixing !== fixing) settled.current = { kept, fixing, signature }
  const unkept = signature !== '' && signature !== settled.current.signature
  useEffect(() => {
    useStore.getState().setUnkept(unkept ? title : '')
  }, [unkept, title])
  useEffect(() => () => useStore.getState().setUnkept(''), [])
}
