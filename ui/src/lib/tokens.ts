/** Style Grid's {sg:...} and {sgd:...} tokens in the words, read as the server reads them
 * (nyxdiffusion/wildcards.py): only to say on the page what each one will draw. The server draws. */

export interface Token {
  /** As written in the words. */
  text: string
  kind: 'sg' | 'sgd'
  /** In lower case, as the server looks it up. */
  category: string
  /** The slice after the second ":", '' for none. */
  spec: string
}

const TOKEN = /\{(sgd?):([^}]+)\}/gi

/** A card's name as its title: what follows its category, as the packs are read. */
export const cardTitle = (name: string) =>
  name.includes('_') ? name.split('_').slice(1).join(' ') : name.includes('-') ? name.split('-').slice(1).join(' ') : name

/** The tokens of a text, in their order, each once. */
export function tokensOf(text: string): Token[] {
  const found: Token[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(TOKEN)) {
    const [whole, kind, inner] = match
    if (seen.has(whole.toLowerCase())) continue
    seen.add(whole.toLowerCase())
    const cut = inner.indexOf(':')
    const category = (cut < 0 ? inner : inner.slice(0, cut)).trim().toLowerCase()
    const spec = cut < 0 ? '' : inner.slice(cut + 1).trim()
    found.push({ text: whole, kind: kind.toLowerCase() as Token['kind'], category, spec })
  }
  return found
}

/** Whether the words hold exactly `{sg:category}` already. */
export const holdsToken = (text: string, category: string) =>
  tokensOf(text).some((token) => token.kind === 'sg' && !token.spec && token.category === category.toLowerCase())

/** The card names a slice keeps, as wildcards.slice_of keeps them: the union of its includes
 * (all when it has none), less its excludes; "name*" every name that starts so. Names are
 * compared as CATEGORY_name, case aside. */
export function sliceOf(names: string[], category: string, spec: string): string[] {
  if (!spec) return names
  const includes: [string, boolean][] = []
  const excludes: [string, boolean][] = []
  for (const raw of spec.split(',')) {
    const entry = raw.trim()
    if (!entry) continue
    const leave = entry.startsWith('-')
    const body = leave ? entry.slice(1).trim() : entry
    if (!body) continue
    const glob = body.endsWith('*')
    const pattern = `${category.toUpperCase()}_${glob ? body.slice(0, -1) : body}`.toLowerCase()
    ;(leave ? excludes : includes).push([pattern, glob])
  }
  const matches = (name: string, [pattern, glob]: [string, boolean]) => (glob ? name.toLowerCase().startsWith(pattern) : name.toLowerCase() === pattern)
  const chosen = includes.length ? names.filter((name) => includes.some((entry) => matches(name, entry))) : names
  return chosen.filter((name) => !excludes.some((entry) => matches(name, entry)))
}

/** What a token draws, in one line under the words. `count` is how many cards it draws from,
 * null when the page could not work it out; `known` whether any pack has its category. */
export function tokenLine(token: Token, known: boolean, count: number | null, shown: string): string {
  if (!known) return `No pack has the category ${token.category}: it is left out.`
  if (count === 0) return `${token.text} no card of ${shown} matches: it is left out.`
  if (count === null) return `${token.text} one card of ${shown} per picture.`
  const cards = `one of ${count} ${count === 1 ? 'card' : 'cards'} per picture`
  if (token.spec) return `${token.text} ${cards}.`
  return token.kind === 'sgd' ? `${token.text} ${cards}, none twice before all have come.` : `${token.text} ${cards}, drawn anew for each.`
}
