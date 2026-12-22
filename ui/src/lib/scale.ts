/** The size of the whole page (Settings, Look): the desktop app's window is zoomed by its shell, as
 * a browser zooms a page. In a browser tab the browser's own zoom does it. Kept in this browser. */

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>
const desktop = () => (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke

const KEY = 'nyxdiffusion.scale'
export const SCALES = [80, 90, 100, 110, 125, 150] as const
const watchers = new Set<() => void>()

export const canScale = () => !!desktop()

export function storedScale(): number {
  try {
    const kept = Number(window.localStorage.getItem(KEY))
    return (SCALES as readonly number[]).includes(kept) ? kept : 100
  } catch {
    return 100
  }
}

export function applyScale(percent = storedScale()) {
  desktop()?.('set_scale', { percent }).catch(() => undefined)
}

export function chooseScale(percent: number) {
  try {
    window.localStorage.setItem(KEY, String(percent))
  } catch {
    // Nothing kept: the size holds until the page is closed.
  }
  applyScale(percent)
  for (const tell of watchers) tell()
}

export function watchScale(tell: () => void) {
  watchers.add(tell)
  return () => {
    watchers.delete(tell)
  }
}

/** Ctrl + and Ctrl − go a step, Ctrl 0 back to 100 %, as in a browser. Only in the desktop app:
 * in a tab the browser takes these keys itself. */
export function scaleKeys() {
  if (!canScale()) return
  window.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    const step = event.key === '+' || event.key === '=' ? 1 : event.key === '-' || event.key === '_' ? -1 : 0
    if (!step && event.key !== '0') return
    event.preventDefault()
    const now = SCALES.indexOf(storedScale() as (typeof SCALES)[number])
    const next = step ? SCALES[Math.max(0, Math.min(SCALES.length - 1, now + step))] : 100
    if (next !== storedScale()) chooseScale(next)
  })
}
