import { useEffect, type RefObject } from 'react'

/** A panel that lies over the page closes on Esc and on a press anywhere outside `inside`
 * (the panel together with the button that opens it, so a second press on the button is the
 * button's own matter). A press on something marked `data-keeps-panels` leaves it open: the
 * button that hides the layer over the host page, so the page is shown again as it was. */
export function useClosing(open: boolean, close: () => void, inside: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (target?.closest?.('[data-keeps-panels]')) return
      if (inside.current && !inside.current.contains(target)) close()
    }
    const onKey = (event: KeyboardEvent) => {
      // Esc in a list open inside the panel closes that list alone.
      if (event.key === 'Escape' && !document.querySelector('[role="listbox"][data-keeps-panels]')) close()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
    // `close` is made anew on every render of its owner; only `open` decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
}
