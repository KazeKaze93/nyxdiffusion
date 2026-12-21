import { useEffect, useRef } from 'react'

/** Whether a key goes to a field the user is typing in, not to the tool. */
function typing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
}

/** The one key that shows the picture as it was, in every Fix tool: `\` held down, like the
 * `Hold to see the picture` button. Let go, or the window losing the focus, shows the result again.
 * Does nothing while `enabled` is false, as the button is then disabled. */
export function useHoldKey(hold: (held: boolean) => void, enabled: boolean) {
  const latest = useRef(hold)
  latest.current = hold
  useEffect(() => {
    if (!enabled) return
    const down = (event: KeyboardEvent) => {
      if (event.key !== '\\' || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return
      event.preventDefault()
      if (!event.repeat) latest.current(true)
    }
    const up = (event: KeyboardEvent) => {
      if (event.key === '\\') latest.current(false)
    }
    const away = () => latest.current(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', away)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', away)
      latest.current(false)
    }
  }, [enabled])
}
