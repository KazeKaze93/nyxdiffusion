/** Booru tags offered while the words are typed: the piece being typed, the tags it may start,
 * and the words with the chosen one put in its place. */

/** [name, category, count, aliases] as GET /tags/list gives them, the most used first. */
export type ListedTag = [string, number, number, string]

/** A suggestion: what goes into the words, what the list shows beside it, and its kind. */
export interface Suggestion {
  text: string
  note: string
  kind: 'tag' | 'trigger' | 'card'
  /** For a card: which, to be chosen rather than written. */
  card?: { source: string; name: string }
}

/** Kaomoji tags keep their underscores (as nyxdiffusion/tagger.py writes them). */
const KAOMOJI = new Set([
  '0_0',
  '(o)_(o)',
  '+_+',
  '+_-',
  '._.',
  '<o>_<o>',
  '<|>_<|>',
  '=_=',
  '>_<',
  '3_3',
  '6_9',
  '>_o',
  '@_@',
  '^_^',
  'o_o',
  'u_u',
  'x_x',
  '|_|',
  '||_||',
])

/** A tag as the words say it: underscores as spaces, a kaomoji kept, brackets and
 * backslashes escaped (a single backslash is dropped as the words are read). */
export const spoken = (name: string, spaces = true) => (KAOMOJI.has(name) || !spaces ? name : name.replace(/_/g, ' ')).replace(/[\\()]/g, '\\$&')

/** Danbooru's categories as tagcomplete's lists number them; e621's differ a little. */
const CATEGORY: Record<number, string> = {
  1: 'artist',
  3: 'series',
  4: 'character',
  5: 'meta',
}

/** How tags are offered and put in, as Settings has it. */
export interface TagSettings {
  /** How many are offered at once. */
  most: number
  /** The fewest letters typed before they are. */
  least: number
  /** ", " after a tag put in. */
  comma: boolean
  /** Spaces in place of the underscores of a tag. */
  spaces: boolean
  /** How often a tag is used, beside it. */
  counts: boolean
  /** Which kind stands above which. */
  order: Suggestion['kind'][]
}
export const TAGS_USUAL: TagSettings = { most: 8, least: 2, comma: true, spaces: true, counts: true, order: ['trigger', 'tag', 'card'] }
export const TAGS_MOST = [5, 8, 12, 20]
export const TAGS_LEAST = [1, 2, 3, 4]
const KEPT = 'nyxdiffusion.tags'

export function tagSettings(): TagSettings {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEPT) ?? 'null') as Partial<TagSettings> | null
    const one = <T,>(value: T | undefined, among: T[], usual: T) => (value !== undefined && among.includes(value) ? value : usual)
    return {
      most: one(kept?.most, TAGS_MOST, TAGS_USUAL.most),
      least: one(kept?.least, TAGS_LEAST, TAGS_USUAL.least),
      comma: kept?.comma !== false,
      spaces: kept?.spaces !== false,
      counts: kept?.counts !== false,
      order: Array.isArray(kept?.order) && [...kept.order].sort().join() === [...TAGS_USUAL.order].sort().join() ? kept.order : TAGS_USUAL.order,
    }
  } catch {
    return TAGS_USUAL
  }
}

export function keepTagSettings(settings: TagSettings) {
  try {
    window.localStorage.setItem(KEPT, JSON.stringify(settings))
  } catch {
    // A browser that keeps nothing: the usual ones stay.
  }
}
/** A piece of more words than this is a clause being written, not a tag. */
const MOST_WORDS = 3

/** The piece being typed at `caret`: where it starts and ends, and its text; null where no tag
 * is being typed (inside a LoRA tag, a weight, a {…} token, or a clause). */
export function pieceAt(text: string, caret: number, lastWord = false, least = TAGS_USUAL.least): { start: number; end: number; typed: string } | null {
  const before = text.slice(0, caret)
  const open = Math.max(before.lastIndexOf('<'), before.lastIndexOf('{'))
  if (open > Math.max(before.lastIndexOf('>'), before.lastIndexOf('}'))) return null
  // In sentences (asked for with Ctrl+Space) only the word being typed is the piece.
  const stops = lastWord ? ',\n([| ' : ',\n([|'
  let start = caret
  while (start > 0 && !stops.includes(text[start - 1])) start -= 1
  while (start < caret && text[start] === ' ') start += 1
  let end = caret
  while (end < text.length && /[\w'-]/.test(text[end])) end += 1
  const typed = text.slice(start, caret)
  if (typed.length < least || /[:<>{}\]).!?]/.test(typed) || typed.split(/\s+/).length > MOST_WORDS) return null
  return { start, end, typed }
}

const key = (value: string) =>
  value
    .toLowerCase()
    .replace(/\\([\\()])/g, '$1')
    .replace(/[\s_]+/g, '_')

const ARTIST = 1

/** Up to `most` tags the typed piece may start: itself first, then those that start with it, then those
 * with a word or an alias that does, the most used first in each. `marked`: the model reads an artist only
 * as `@name`, so artists are found with the @ typed too, and go in with it. */
export function matching(tags: ListedTag[], typed: string, { most, least, spaces, counts }: TagSettings = TAGS_USUAL, marked = false): Suggestion[] {
  const whole = key(typed)
  const named = marked ? whole.replace(/^@_?/, '') : whole
  if (whole.length < least) return []
  const exact: ListedTag[] = []
  const first: ListedTag[] = []
  const then: ListedTag[] = []
  for (const tag of tags) {
    const name = tag[0].toLowerCase()
    const wanted = tag[1] === ARTIST ? named : whole
    if (wanted.length < least) continue
    if (name === wanted) {
      exact.push(tag)
    } else if (name.startsWith(wanted)) {
      if (first.length < most) first.push(tag)
    } else if (
      then.length < most &&
      (name.includes(`_${wanted}`) ||
        (tag[3] &&
          tag[3]
            .toLowerCase()
            .split(',')
            .some((alias) => alias.startsWith(wanted))))
    ) {
      then.push(tag)
    }
  }
  return [...exact, ...first, ...then].slice(0, most).map(([name, category, count]) => ({
    text: (marked && category === ARTIST ? '@' : '') + spoken(name, spaces),
    note: [CATEGORY[category], counts && count > 0 ? shortCount(count) : ''].filter(Boolean).join(' · '),
    kind: 'tag' as const,
  }))
}

/** The artists of a list, as `key` writes them. */
export const artistsOf = (tags: ListedTag[]) => new Set(tags.filter((tag) => tag[1] === ARTIST).map((tag) => key(tag[0])))

/** The artists the words name without the @ before them, as they are written there, each once. Only whole tags:
 * weights, brackets and `[a:b:0.5]` are taken apart, LoRA tags and {…} tokens passed over. */
export function bareArtists(text: string, artists: Set<string>): string[] {
  const found = new Map<string, string>()
  // Escaped brackets are letters of a name: put aside while the others are taken apart.
  const pieces = text.replace(/<[^>]*>|\{[^}]*\}/g, ',').replace(/\\\(/g, '\u0001').replace(/\\\)/g, '\u0002').split(/[,\n()[\]|:]/)
  for (const piece of pieces) {
    const name = piece.replace(/\u0001/g, '\\(').replace(/\u0002/g, '\\)').trim().replace(/^by\s+/i, '')
    if (artists.has(key(name)) && !found.has(key(name))) found.set(key(name), name)
  }
  return [...found.values()]
}

/** A count as the list shows it: 5.1M, 23k, 870. */
export function shortCount(count: number) {
  if (count >= 1e6) return `${(count / 1e6).toFixed(1).replace(/\.0$/, '')}M`
  if (count >= 1e3) return `${Math.round(count / 1e3)}k`
  return String(count)
}

/** The words with the piece replaced by `text` and ", " (a space without `comma`) after it unless a comma follows;
 * the caret goes after that. */
export function putIn(words: string, piece: { start: number; end: number }, text: string, comma = true) {
  const after = words.slice(piece.end)
  const joiner = /^\s*,/.test(after) ? '' : comma ? ', ' : ' '
  const made = words.slice(0, piece.start) + text + joiner + after.replace(/^\s+(?=\S)/, '')
  return { text: made, caret: piece.start + text.length + joiner.length }
}

/** The words with the piece replaced by `text` as it is, in a sentence: no comma after it,
 * a tag's escapes of brackets left out. */
export function spliced(words: string, piece: { start: number; end: number }, text: string) {
  const plain = text.replace(/\\([()])/g, '$1')
  return {
    text: words.slice(0, piece.start) + plain + words.slice(piece.end),
    caret: piece.start + plain.length,
  }
}

/** The words with the piece taken out (a card chosen in its place). */
export function takeOut(words: string, piece: { start: number; end: number }) {
  const before = words.slice(0, piece.start).replace(/[\s,]*$/, '')
  const after = words.slice(piece.end).replace(/^[\s,]*/, '')
  const text = before && after ? `${before}, ${after}` : before || after
  return { text, caret: before.length }
}
