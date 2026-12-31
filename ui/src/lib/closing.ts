import { useEffect, type RefObject } from 'react'

import { keysTaken } from '@/lib/keysTaken'

/** How many of these panels are open now. */
let panels = 0
/** Escape was for something that lies over the page (a picker, a menu, a window, a panel), not for the page under it. */
export const escapeTaken = (event: KeyboardEvent) => keysTaken(event) || panels > 0

/** A panel that lies over the page closes on Esc and on a press anywhere outside `inside`
 * (the panel together with the button that opens it, so a second press on the button is the
 * button's own matter). A press on something marked `data-keeps-panels` leaves it open. */
export function useClosing(open: boolean, close: () => void, inside: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return
    panels += 1
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (target?.closest?.('[data-keeps-panels]')) return
      if (inside.current && !inside.current.contains(target)) close()
    }
    const onKey = (event: KeyboardEvent) => {
      // Esc in a list open inside the panel closes that list alone; one Esc closes one thing.
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="listbox"][data-keeps-panels]')) return
      event.preventDefault()
      close()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      panels -= 1
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
    // `close` is made anew on every render of its owner; only `open` decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
}
