import { t } from '@/lib/i18n'
import type { Options } from '@/types'

/** Style Grid's {sg:...} and {sgd:...} tokens in the words, read as the server reads them
 * (nyxdiffusion/wildcards.py): only to say on the page what each one will draw. The server draws. */

export interface Token {
  /** As written in the words. */
  text: string
  kind: 'sg' | 'sgd'
  /** In lower case, as the server looks it up; with a pack, `hair@my_pack`. */
  category: string
  /** The slice after the second ":", '' for none. */
  spec: string
}

/** A pack as a token names it: its file's name without the ending, in lower case; '' for one
 * whose name cannot stand in a token. */
export const packWord = (source: string) => {
  const word = source.toLowerCase().replace(/\.csv$/, '')
  return /[{}:,|@\\]|__/.test(word) || word !== word.trim() ? '' : word
}

/** The category as a random style names it, drawn from one pack or ('' or a pack that cannot be
 * named) from all of them. */
export const drawFrom = (category: string, source: string) => category.toLowerCase() + (source && packWord(source) ? `@${packWord(source)}` : '')

/** What a token's category names: the category and the word of its pack, '' for all packs. A
 * category that has an @ in its own name is itself. */
export function categoryOf(category: string, known: (category: string) => boolean): { category: string; pack: string } {
  const at = category.lastIndexOf('@')
  if (at < 0 || known(category)) return { category, pack: '' }
  return { category: category.slice(0, at).trim(), pack: category.slice(at + 1).trim().replace(/\.csv$/, '') }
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
/** A line under the words: what it says, and whether its token is left out of the pictures
 * (said first, so never behind "and n more", in any language). */
export type TokenLine = { text: string; skipped: boolean }

export function tokenLine(token: Token, known: boolean, count: number | null, shown: string): TokenLine {
  if (!known) return { text: t('No pack contains category {0}. Skipped.', token.category), skipped: true }
  if (count === 0) return { text: t('{0} No style in {1} matches. Skipped.', token.text, shown), skipped: true }
  if (count === null) return { text: t('{0} one style of {1} per picture.', token.text, shown), skipped: false }
  const cards = t('one of {0} {0|style|styles} per picture', count)
  if (token.spec) return { text: `${token.text} ${cards}.`, skipped: false }
  const text = token.kind === 'sgd' ? t('{0} {1}, no repeats until all have been used.', token.text, cards) : t('{0} {1}, drawn anew for each.', token.text, cards)
  return { text, skipped: false }
}

/** A variant, {a|b}, or a wildcard list, __name__, at the top of the words, as
 * nyxdiffusion/wildcards.py expand() reads them: only to say what each draws. */
export type Variant = { kind: 'variant'; text: string; options: number; low: number; high: number; list: string } | { kind: 'list'; text: string; name: string }

/** A brace that opens a JSON object (a caption for Ideogram 4 or FLUX.2) is no variant: as is_json in wildcards.rs. */
const JSON_OPENS = /^\{\s*"[^"\n]*"\s*:/
const LIST = /^__([A-Za-z0-9_\-./*]+?)__/
const COUNT = /^\s*(\d*)\s*(-?)\s*(\d*)\s*\$\$/

/** The variants and lists of a text, outside one another, in their order, each once. */
export function variantsOf(text: string): Variant[] {
  const found: Variant[] = []
  const seen = new Set<string>()
  const add = (variant: Variant) => {
    if (seen.has(variant.text)) return
    seen.add(variant.text)
    found.push(variant)
  }
  let at = 0
  while (at < text.length) {
    const char = text[at]
    if (char === '\\') {
      at += 2
      continue
    }
    if (char === '{' && !JSON_OPENS.test(text.slice(at))) {
      let depth = 0
      let end = -1
      for (let index = at; index < text.length; index++) {
        if (text[index] === '\\') {
          index++
          continue
        }
        if (text[index] === '{') depth++
        else if (text[index] === '}' && --depth === 0) {
          end = index
          break
        }
      }
      if (end < 0) break
      const whole = text.slice(at, end + 1)
      if (!/^\{sgd?:/i.test(whole)) add(variantOf(whole))
      at = end + 1
      continue
    }
    const list = char === '_' ? LIST.exec(text.slice(at)) : null
    if (list) {
      add({ kind: 'list', text: list[0], name: list[1].toLowerCase() })
      at += list[0].length
      continue
    }
    at++
  }
  return found
}

function variantOf(whole: string): Variant {
  let body = whole.slice(1, -1)
  let low = 1
  let high = 1
  const count = COUNT.exec(body)
  if (count && (count[1] || count[2] || count[3])) {
    body = body.slice(count[0].length)
    if (count[2]) {
      low = count[1] ? Number(count[1]) : 1
      high = count[3] ? Number(count[3]) : -1
    } else low = high = Number(count[1] || count[3])
    const cut = body.indexOf('$$')
    if (cut >= 0 && !body.slice(0, cut).includes('|') && !body.slice(0, cut).includes('{')) body = body.slice(cut + 2)
  }
  let depth = 0
  let options = 1
  for (let index = 0; index < body.length; index++) {
    const char = body[index]
    if (char === '\\') index++
    else if (char === '{') depth++
    else if (char === '}') depth--
    else if (char === '|' && depth === 0) options++
  }
  const alone = options === 1 ? /^__([A-Za-z0-9_\-./*]+?)__$/.exec(body.trim()) : null
  return { kind: 'variant', text: whole, options, low, high, list: alone ? alone[1].toLowerCase() : '' }
}

/** Those of the names a list name stands for: itself, or with * every one it matches. */
function matching(name: string, names: string[]): string[] {
  if (!name.includes('*')) return names.includes(name) ? [name] : []
  const pattern = new RegExp('^' + name.replace(/[.+?^$()|[\]\\{}]/g, '\\$&').replace(/\*+/g, '.*') + '$')
  return names.filter((one) => pattern.test(one))
}

/** The entries a list name draws from: its own, or with * those of every list it matches;
 * null when none does. */
export function listSize(name: string, lists: Record<string, number>): number | null {
  if (!name.includes('*')) return name in lists ? lists[name] : null
  const matched = matching(name, Object.keys(lists))
  return matched.length ? matched.reduce((sum, one) => sum + lists[one], 0) : null
}

/** What a variant or a list draws, in one line under the words. `lists` is null while the
 * page has not had them. */
export function variantLine(variant: Variant, told: NonNullable<Options['wildcards']> | null): TokenLine {
  const lists = told?.lists ?? null
  const folder = told?.folder ?? ''
  /** What a name asks for and is there, but is not read. */
  const unread = (name: string) => {
    const large = matching(name, told?.large ?? []).length
    const more = told?.more && (name.includes('*') || (lists && !(name in lists) && !large)) ? told.more : 0
    return [
      large > 0 && t('{0} {0|list|lists} of that name {0|is|are} larger than {1} MB and {0|is|are} not read.', large, told!.mostMB ?? 32),
      more > 0 && t('Only the first {0} files of lists are read, {1} more are left out.', told!.mostFiles ?? 50000, more),
    ].filter(Boolean).join(' ')
  }
  const missing = (name: string) => unread(name) ? { text: `${t('{0} stays as written.', variant.text)} ${unread(name)}`, skipped: true } : ({
    text: t('No wildcard list {0}. {1} stays as written. Put {2} into {3}.', name, variant.text, name.includes('*') ? t('the .txt lists') : `${name}.txt`, folder || t('the wildcards folder')),
    skipped: true,
  })
  const line = (text: string, name = '') => {
    const rest = name && unread(name)
    // Said under the prompt too: a part of what it asks for is not here.
    return { text: rest ? `${text} ${rest}` : text, skipped: !!rest }
  }
  if (variant.kind === 'list') {
    const size = lists ? listSize(variant.name, lists) : null
    if (lists && size === null) return missing(variant.name)
    return line(size === null ? t('{0} one line of {1} per picture.', variant.text, variant.name) : t('{0} one of {1} {1|line|lines} per picture.', variant.text, size), variant.name)
  }
  let options = variant.options
  if (variant.list) {
    const size = lists ? listSize(variant.list, lists) : null
    if (lists && size === null) return missing(variant.list)
    if (size !== null) options = size
  }
  const high = variant.high < 0 ? options : Math.min(variant.high, options)
  const low = Math.min(variant.low, high)
  const many = low === high ? `${high}` : t('{0} to {1}', low, high)
  if (low === 1 && high === 1) return line(t('{0} one of {1} per picture.', variant.text, options), variant.list)
  return line(t('{0} {1} of {2}, none twice, per picture.', variant.text, many, options), variant.list)
}
