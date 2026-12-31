/** How much the page moves: like the system (its "reduce motion"), less, or not at all. Kept in
 * the browser, set on <html data-motion> before the page is drawn; index.css does the rest. */
export type Motion = 'system' | 'less' | 'none'

const KEY = 'nyxdiffusion.motion'
const ALL: Motion[] = ['system', 'less', 'none']

export function storedMotion(): Motion {
  try {
    const kept = window.localStorage.getItem(KEY) as Motion | null
    return kept && ALL.includes(kept) ? kept : 'system'
  } catch {
    return 'system'
  }
}

export function applyMotion(motion: Motion) {
  document.documentElement.dataset.motion = motion
}

export function chooseMotion(motion: Motion) {
  try {
    window.localStorage.setItem(KEY, motion)
  } catch {
    // A browser that keeps nothing: the choice holds until the page is closed.
  }
  applyMotion(motion)
}

/** What moves now: the choice, with "like the system" read from the system's reduce motion. The
 * app's own choice wins over the system's (Less keeps its short moves under a reducing system). */
export function effectiveMotion(): 'full' | Motion {
  const chosen = (document.documentElement.dataset.motion as Motion | undefined) || 'system'
  if (chosen !== 'system') return chosen
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'none' : 'full'
}

/** A duration token in milliseconds as it is now (0 under None or a reducing system). */
export function duration(token: 'instant' | 'quick' | 'base' | 'slow'): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--duration-${token}`).trim()
  const ms = parseFloat(value)
  return Number.isFinite(ms) ? (value.endsWith('s') && !value.endsWith('ms') ? ms * 1000 : ms) : 0
}

const EASE_OUT = 'cubic-bezier(.2, .8, .2, 1)'

/** A picture that has come fades in once, if anything moves and it is in the window. Never again
 * for the same key: a picture seen before, or one that came while scrolled away, is just there. */
const seen = new Set<string>()
/** The page as it opens is not news: what is there in its first moments is just there. */
const BORN = typeof performance === 'undefined' ? 0 : performance.now()
export function arrive(element: HTMLElement | null, key: string, token: 'instant' | 'quick' | 'base' = 'quick', from = 0) {
  if (!element || seen.has(key)) return
  seen.add(key)
  if (performance.now() - BORN < 1500) return
  const ms = duration(token)
  if (!ms || typeof element.animate !== 'function') return
  arrived.push({ element, ms, from })
  if (arrived.length === 1) requestAnimationFrame(shown)
}

/** Those that came since the last frame. Looked at together, before that frame is drawn: each by itself had the
 * whole list laid out again. */
const arrived: { element: HTMLElement; ms: number; from: number }[] = []
function shown() {
  const seen = arrived.splice(0).map((one) => ({ ...one, box: one.element.getBoundingClientRect(), to: Number(getComputedStyle(one.element).opacity) || 1 }))
  for (const { element, ms, from, box, to } of seen) {
    if (box.bottom < 0 || box.top > window.innerHeight || box.right < 0 || box.left > window.innerWidth) continue
    // To the opacity it rests at (a rejected picture stays faint).
    element.animate([{ opacity: from * to }, { opacity: to }], { duration: ms, easing: EASE_OUT })
  }
}

/** Whether the half-way picture of this one was shown. */
export function seenEarly(id: string) {
  return seen.has(`${id}:early`)
}

/** A station opened: its content comes from 0.88 to whole, quick. */
export function stationArrives(element: HTMLElement | null) {
  const ms = duration('quick')
  if (!element || !ms || typeof element.animate !== 'function') return
  element.animate([{ opacity: 0.88 }, { opacity: 1 }], { duration: ms, easing: EASE_OUT })
}

/** Marks a picture as already seen, so it does not fade when it is shown again. */
export function alreadySeen(key: string) {
  seen.add(key)
}

/** Ends every running animation of the page at once: the choice changed, or the system's. */
function settle() {
  document.getAnimations?.().forEach((animation) => {
    if (animation.effect?.getTiming().iterations === Infinity) return
    try {
      animation.finish()
    } catch {
      animation.cancel()
    }
  })
}

export function watchMotion() {
  window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', settle)
  new MutationObserver(settle).observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] })
}
