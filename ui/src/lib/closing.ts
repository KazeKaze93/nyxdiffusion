import { useEffect, type RefObject } from 'react'

/** A panel that lies over the page closes on Esc and on a press anywhere outside `inside`
 * (the panel together with the button that opens it, so a second press on the button is the
 * button's own matter). */
export function useClosing(open: boolean, close: () => void, inside: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (inside.current && !inside.current.contains(event.target as Node)) close()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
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
