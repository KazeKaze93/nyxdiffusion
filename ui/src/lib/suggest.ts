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

/** A tag as the words say it: underscores as spaces, a kaomoji kept, brackets escaped. */
export const spoken = (name: string) => (KAOMOJI.has(name) ? name : name.replace(/_/g, ' ')).replace(/\(/g, '\\(').replace(/\)/g, '\\)')

/** Danbooru's categories as tagcomplete's lists number them; e621's differ a little. */
const CATEGORY: Record<number, string> = {
  1: 'artist',
  3: 'series',
  4: 'character',
  5: 'meta',
}

/** The fewest letters typed before tags are offered. */
export const LEAST = 2
/** A piece of more words than this is a clause being written, not a tag. */
const MOST_WORDS = 3

/** The piece being typed at `caret`: where it starts and ends, and its text; null where no tag
 * is being typed (inside a LoRA tag, a weight, a {…} token, or a clause). */
export function pieceAt(text: string, caret: number, lastWord = false): { start: number; end: number; typed: string } | null {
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
  if (typed.length < LEAST || /[:<>{}\]).!?]/.test(typed) || typed.split(/\s+/).length > MOST_WORDS) return null
  return { start, end, typed }
}

const key = (value: string) =>
  value
    .toLowerCase()
    .replace(/\\/g, '')
    .replace(/[\s_]+/g, '_')

/** Up to `most` tags the typed piece may start: those that start with it first, then those
 * with a word or an alias that does, the most used first in each. */
export function matching(tags: ListedTag[], typed: string, most = 8): Suggestion[] {
  const wanted = key(typed)
  if (wanted.length < LEAST) return []
  const first: ListedTag[] = []
  const then: ListedTag[] = []
  for (const tag of tags) {
    const name = tag[0].toLowerCase()
    if (name.startsWith(wanted)) {
      if (name !== wanted || first.length === 0) first.push(tag)
      if (first.length >= most) break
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
  return [...first, ...then].slice(0, most).map(([name, category, count]) => ({
    text: spoken(name),
    note: [CATEGORY[category], count > 0 ? shortCount(count) : ''].filter(Boolean).join(' · '),
    kind: 'tag' as const,
  }))
}

/** A count as the list shows it: 5.1M, 23k, 870. */
export function shortCount(count: number) {
  if (count >= 1e6) return `${(count / 1e6).toFixed(1).replace(/\.0$/, '')}M`
  if (count >= 1e3) return `${Math.round(count / 1e3)}k`
  return String(count)
}

/** The words with the piece replaced by `text` and ", " after it unless a comma follows;
 * the caret goes after that. */
export function putIn(words: string, piece: { start: number; end: number }, text: string) {
  const after = words.slice(piece.end)
  const joiner = /^\s*,/.test(after) ? '' : ', '
  const made = words.slice(0, piece.start) + text + joiner + after.replace(/^\s+(?=\S)/, '')
  return { text: made, caret: piece.start + text.length + joiner.length }
}

/** The words with the piece replaced by `text` as it is, in a sentence: no comma after it,
 * a tag's escapes left out. */
export function spliced(words: string, piece: { start: number; end: number }, text: string) {
  const plain = text.replace(/\\/g, '')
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
