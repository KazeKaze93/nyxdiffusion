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
