/** How the app's own start page looks (app/splash): how it shows the steps of a start, and what
 * runs along its line while the engine starts. Kept in the browser, set on <html data-splash>
 * and <html data-figure>; the app's shell is told them with the theme (lib/layer.ts) and keeps
 * them for the next start. */
export type Splash = 'list' | 'ring' | 'path'
export type Figure = 'spark' | 'moon' | 'none'

const SPLASH_KEY = 'nyxdiffusion.splash'
const FIGURE_KEY = 'nyxdiffusion.figure'
const SPLASHES: Splash[] = ['list', 'ring', 'path']
const FIGURES: Figure[] = ['spark', 'moon', 'none']

function stored<T extends string>(key: string, all: T[], fallback: T): T {
  try {
    const kept = window.localStorage.getItem(key) as T | null
    return kept && all.includes(kept) ? kept : fallback
  } catch {
    return fallback
  }
}

function keep(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // A browser that keeps nothing: the choice holds until the page is closed.
  }
}

export const storedSplash = (): Splash => stored(SPLASH_KEY, SPLASHES, 'list')
export const storedFigure = (): Figure => stored(FIGURE_KEY, FIGURES, 'spark')

/** Put the kept choices on <html>, where the shell's teller reads them. */
export function applySplash() {
  document.documentElement.dataset.splash = storedSplash()
  document.documentElement.dataset.figure = storedFigure()
}

export function chooseSplash(splash: Splash) {
  keep(SPLASH_KEY, splash)
  document.documentElement.dataset.splash = splash
}

export function chooseFigure(figure: Figure) {
  keep(FIGURE_KEY, figure)
  document.documentElement.dataset.figure = figure
}
