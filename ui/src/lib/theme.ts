/** The theme of the page: dark or light as built in, the system's, or one made by others
 * (nyxdiffusion/themes.py), which sets some colour variables over its base. Kept in this
 * browser; the theme chosen is kept whole beside its choice, so the page opens in it at once,
 * before the server has said which themes there are. An accent of the user's own (lib/accent.ts)
 * goes over whichever theme is on. */

import { accentTokens } from './accent'

export interface Theme {
  id: string
  name: string
  base: 'dark' | 'light'
  tokens: Record<string, string>
  /** The add-on it comes from, or '' for one of the data folder. */
  from: string
  /** The page's sounds it brings its own of (lib/sounds.ts). */
  sounds?: string[]
}

/** 'system', 'dark', 'light' or 'own:<id>'. */
export type ThemeChoice = string

const KEY = 'nyxdiffusion.theme'
const KEPT = 'nyxdiffusion.theme.own'
const ACCENT = 'nyxdiffusion.accent'
const set = new Set<string>()
let watching: MediaQueryList | null = null

const system = () => (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')

export function storedChoice(): ThemeChoice {
  try {
    return window.localStorage.getItem(KEY) || 'dark'
  } catch {
    return 'dark'
  }
}

/** The accent kept, '#rrggbb', or '' for the theme's own colours. */
export function storedAccent(): string {
  try {
    return window.localStorage.getItem(ACCENT) ?? ''
  } catch {
    return ''
  }
}

function storedOwn(): Theme | null {
  try {
    return JSON.parse(window.localStorage.getItem(KEPT) ?? 'null') as Theme | null
  } catch {
    return null
  }
}

/** The theme made by others that is chosen, or null when a built-in one is. */
export function chosenOwn(): Theme | null {
  const choice = storedChoice()
  const theme = choice.startsWith('own:') ? storedOwn() : null
  return theme && `own:${theme.id}` === choice ? theme : null
}

/** The base, dark or light, the page is in now. */
export function currentBase(): 'dark' | 'light' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

/** Put a theme on the page. `own` is the theme of an 'own:' choice, when it is known. */
export function applyTheme(choice: ThemeChoice, own?: Theme | null, accent = storedAccent()) {
  const root = document.documentElement
  for (const name of set) root.style.removeProperty(`--${name}`)
  set.clear()
  const theme = choice.startsWith('own:') ? (own ?? storedOwn()) : null
  const usable = theme && `own:${theme.id}` === choice ? theme : null
  const base = usable ? usable.base : choice === 'light' ? 'light' : choice === 'system' ? system() : 'dark'
  root.classList.toggle('dark', base === 'dark')
  for (const [name, value] of Object.entries({ ...usable?.tokens, ...accentTokens(accent, base) })) {
    root.style.setProperty(`--${name}`, value)
    set.add(name)
  }
  // The system's theme is followed while it is chosen.
  if (choice === 'system' && !watching && window.matchMedia) {
    watching = window.matchMedia('(prefers-color-scheme: light)')
    watching.addEventListener('change', onSystem)
  } else if (choice !== 'system' && watching) {
    watching.removeEventListener('change', onSystem)
    watching = null
  }
}

function onSystem() {
  if (storedChoice() === 'system') applyTheme('system')
}

/** Choose a theme: put it on and keep it. */
export function chooseTheme(choice: ThemeChoice, own?: Theme | null) {
  try {
    window.localStorage.setItem(KEY, choice)
    if (own) window.localStorage.setItem(KEPT, JSON.stringify(own))
    else window.localStorage.removeItem(KEPT)
  } catch {
    // A browser that keeps nothing still shows the theme until the page is closed.
  }
  applyTheme(choice, own)
}

/** Choose an accent, '#rrggbb', or '' for the theme's own: put it on and keep it. */
export function chooseAccent(accent: string) {
  try {
    if (accent) window.localStorage.setItem(ACCENT, accent)
    else window.localStorage.removeItem(ACCENT)
  } catch {
    // As with a theme: shown until the page is closed.
  }
  applyTheme(storedChoice(), undefined, accent)
}
