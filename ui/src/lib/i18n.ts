/** The language of the page. Every text of the page is written in English in the code and goes
 * through t(): a locale file (nyxdiffusion/locales.py) gives the same text in another language,
 * keyed by the English itself, and whatever it does not have stays in English. `{0}`, `{1}`…
 * in a text are the values given after it, in their order, so a translation can move them.
 * `{0|picture|pictures}` is a word that goes by the number `{0}`: its forms in the order of
 * one, few, many, other, as many as the language has (English: one, other; Russian: one, few,
 * many), the last standing for any it does not give.
 *
 * The language is chosen in the top bar and kept in this browser; a change reloads the page,
 * so every text, those of constants too, is read once in the language chosen. */

const KEY = 'nyxdiffusion.language'
const BASE = '/nyxdiffusion'

export interface Language {
  code: string
  name: string
  /** '' for one that comes with NyxDiffusion, else where it came from (the data folder, an add-on). */
  from: string
  /** How many of the page's texts it has. */
  count: number
}

let strings: Record<string, string> = {}

const ORDER = ['zero', 'one', 'two', 'few', 'many', 'other']
let rules: Intl.PluralRules | null = null

/** The form of a word for a number: `forms` in the order of the language's own kinds of number. */
function formOf(value: unknown, forms: string[]): string {
  rules ??= new Intl.PluralRules((typeof document !== 'undefined' && document.documentElement.lang) || 'en')
  const kinds = ORDER.filter((kind) => rules!.resolvedOptions().pluralCategories.includes(kind as Intl.LDMLPluralRule))
  // English-like rules have "one" and "other"; a text with two forms for a language with "zero"
  // or "two" still means one and the rest.
  const usable = kinds.filter((kind) => kind !== 'zero' && kind !== 'two' || forms.length > 2)
  const at = usable.indexOf(rules!.select(Number(value)))
  return forms[Math.min(at < 0 ? forms.length - 1 : at, forms.length - 1)]
}

/** A text of the page in the language chosen, with `{0}`, `{1}`… and `{0|form|forms}` put in. */
export function t(text: string, ...values: unknown[]): string {
  const found = strings[text] || text
  if (!values.length) return found
  return fill(found, values)
}

function fill(found: string, values: unknown[]): string {
  return found
    .replace(/\{(\d+)\|([^{}]*)\}/g, (all, number: string, forms: string) =>
      values[Number(number)] === undefined ? all : formOf(values[Number(number)], forms.split('|')),
    )
    .replace(/\{(\d+)\}/g, (all, number: string) => {
      const value = values[Number(number)]
      return value === undefined ? all : String(value)
    })
}

/** Before a language is chosen: the one of the system, where the app comes with a translation of it. */
export function systemLanguage(asked: readonly string[]): string {
  for (const code of asked) {
    const language = code.toLowerCase().split('-')[0]
    if (language === 'en') return 'en'
    if (language === 'ru') return 'ru'
    if (language === 'zh') return 'zh-CN'
  }
  return 'en'
}

export function storedLanguage(): string {
  try {
    return window.localStorage.getItem(KEY) || systemLanguage(navigator.languages)
  } catch {
    return 'en'
  }
}

/** Whether the page is in English, for what only English writes its own way. */
export const inEnglish = () => document.documentElement.lang === 'en'

/** Several things one after another as the language lists them: `1, 2 and 3`. */
export const listed = (things: string[]) => new Intl.ListFormat(inEnglish() ? 'en-GB' : document.documentElement.lang, { type: 'conjunction' }).format(things)

/** The texts of the language kept from before. They are read here, as this module is first
 * evaluated, and at once (a request that waits): the page's other modules come after it, and
 * the texts their constants hold must already be in that language. English needs none. */
function startLanguage() {
  const code = storedLanguage()
  document.documentElement.lang = code
  // In the desktop app, its tray, dialogs and own page take the same language.
  const invoke = (window as unknown as { __TAURI__?: { core?: { invoke?: (command: string, args: unknown) => Promise<unknown> } } }).__TAURI__?.core?.invoke
  invoke?.('set_language', { code }).catch(() => undefined)
  if (code === 'en') return
  // The texts are English after all: so is what the page says of itself, and its lists. The choice stays for the next start.
  const english = () => void (document.documentElement.lang = 'en')
  try {
    const request = new XMLHttpRequest()
    request.open('GET', `${BASE}/locale?code=${encodeURIComponent(code)}`, false)
    request.send()
    if (request.status === 200) {
      const answer = JSON.parse(request.responseText) as { strings?: Record<string, string>; server?: string[] }
      strings = answer.strings ?? {}
      learn(answer.server ?? [])
    } else english()
  } catch {
    english() // no server, or not a translation
  }
}

/** The sentences the server says (scripts/server_strings.py) that this language has: those
 * without values by their English, those with values as patterns, found by their first words. */
interface Pattern {
  match: RegExp
  text: string
  /** Which value each part the pattern catches is, in the order they come. */
  order: number[]
}
const said = new Map<string, string>()
const patterns = new Map<string, Pattern[]>()
const loose: Pattern[] = []
const OPENING = 6
const KEPT = ' What came is kept: asking for it again goes on from there.'

function learn(server: string[]) {
  for (const english of server) {
    const text = strings[english]
    if (!text) continue
    if (!/\{\d+\}/.test(english)) {
      said.set(english, text)
      continue
    }
    const parts = english.split(/\{\d+\}/)
    const order = [...english.matchAll(/\{(\d+)\}/g)].map((found) => Number(found[1]))
    const match = new RegExp('^' + parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+?)') + '$', 's')
    const pattern: Pattern = { match, text, order }
    if (parts[0].length >= OPENING) {
      const key = parts[0].slice(0, OPENING)
      patterns.set(key, [...(patterns.get(key) ?? []), pattern])
    } else loose.push(pattern)
  }
}

/** One sentence of the server in the language chosen; anything else as it came. */
export function fromServer(text: string): string {
  // Said after whatever broke a download: a sentence of its own.
  if (text.endsWith(KEPT)) return `${fromServer(text.slice(0, -KEPT.length))} ${t('What came is kept: asking for it again goes on from there.')}`
  const exact = said.get(text)
  if (exact) return exact
  if (text.length < 12 || !text.includes(' ')) return text
  for (const pattern of [...(patterns.get(text.slice(0, OPENING)) ?? []), ...loose]) {
    const found = pattern.match.exec(text)
    if (!found) continue
    const values: string[] = []
    pattern.order.forEach((number, index) => (values[number] = found[index + 1]))
    return fill(pattern.text, values)
  }
  return text
}

/** An answer of the server with its sentences in the language chosen: every string in it that is
 * one of them. Names, words and paths are never sentences of the server, so they stay as they are. */
export function translateAnswer<T>(value: T): T {
  if (!said.size && !patterns.size && !loose.length) return value
  const walk = (one: unknown): unknown => {
    if (typeof one === 'string') return fromServer(one)
    if (Array.isArray(one)) return one.map(walk)
    if (one && typeof one === 'object' && Object.getPrototypeOf(one) === Object.prototype) {
      const made: Record<string, unknown> = {}
      for (const [key, inner] of Object.entries(one)) made[key] = walk(inner)
      return made
    }
    return one
  }
  return walk(value) as T
}

// Not in the tests, which read a module of the page outside a browser.
if (typeof document !== 'undefined') startLanguage()

/** Choose a language: kept, and the page drawn anew in it. */
export function chooseLanguage(code: string) {
  try {
    window.localStorage.setItem(KEY, code)
  } catch {
    // A browser that keeps nothing stays in English.
  }
  window.location.reload()
}
