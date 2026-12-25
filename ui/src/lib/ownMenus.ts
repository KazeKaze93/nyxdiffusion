/** The browser's own menu (Back, Reload, Print…) has nothing to do in the app: it opens only where
 * it cuts, copies and pastes text. In the app's window the keys of the same things are off too:
 * a page loaded anew by a slip of the hand is no part of the work. */
const writes = (target: EventTarget | null) => target instanceof Element && !!target.closest('input, textarea, [contenteditable=true]')

export function keepOwnMenus(inApp: boolean) {
  const menu = (event: MouseEvent) => {
    if (writes(event.target) || window.getSelection()?.toString()) return
    event.preventDefault()
  }
  const key = (event: KeyboardEvent) => {
    const control = event.ctrlKey || event.metaKey
    if (event.code === 'F5' || (control && !event.altKey && (event.code === 'KeyR' || event.code === 'KeyP'))) event.preventDefault()
  }
  window.addEventListener('contextmenu', menu)
  if (inApp) window.addEventListener('keydown', key)
  return () => {
    window.removeEventListener('contextmenu', menu)
    window.removeEventListener('keydown', key)
  }
}
