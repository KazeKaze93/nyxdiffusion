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
  rules ??= new Intl.PluralRules(document.documentElement.lang || 'en')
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
  return found
    .replace(/\{(\d+)\|([^{}]*)\}/g, (all, number: string, forms: string) =>
      values[Number(number)] === undefined ? all : formOf(values[Number(number)], forms.split('|')),
    )
    .replace(/\{(\d+)\}/g, (all, number: string) => {
      const value = values[Number(number)]
      return value === undefined ? all : String(value)
    })
}

export function storedLanguage(): string {
  try {
    return window.localStorage.getItem(KEY) || 'en'
  } catch {
    return 'en'
  }
}

/** The texts of the language kept from before. They are read here, as this module is first
 * evaluated, and at once (a request that waits): the page's other modules come after it, and
 * the texts their constants hold must already be in that language. English needs none. */
function startLanguage() {
  const code = storedLanguage()
  document.documentElement.lang = code
  if (code === 'en') return
  try {
    const request = new XMLHttpRequest()
    request.open('GET', `${BASE}/locale?code=${encodeURIComponent(code)}`, false)
    request.send()
    if (request.status === 200) strings = (JSON.parse(request.responseText) as { strings?: Record<string, string> }).strings ?? {}
  } catch {
    // No server or no such language: the page is in English.
  }
}

startLanguage()

/** Choose a language: kept, and the page drawn anew in it. */
export function chooseLanguage(code: string) {
  try {
    window.localStorage.setItem(KEY, code)
  } catch {
    // A browser that keeps nothing stays in English.
  }
  window.location.reload()
}
