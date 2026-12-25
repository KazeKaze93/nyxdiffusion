import type { CardRef } from '@/types'

/* What a pack says a style works with, in its description: `Combos: A; B + C (note). …`, up to
 * the first full stop outside brackets, as Style Grid writes and reads it. */

/** One piece of the list: a style's name (or a category's, `HAIR_*`) and the note in brackets. */
export type ComboPart = { name: string; note: string }

const HEAD = /Combos?:\s*/i

/** Split outside brackets: a `;` or a `+` in a note does not part the list. */
function outside(text: string, marks: string): string[] {
  const out: string[] = []
  let depth = 0
  let piece = ''
  for (const char of text) {
    if (char === '(') depth++
    else if (char === ')' && depth) depth--
    if (!depth && marks.includes(char)) {
      out.push(piece)
      piece = ''
    } else piece += char
  }
  return [...out, piece].map((one) => one.trim()).filter(Boolean)
}

/** The list of a description, each name once. */
export function comboParts(description: string): ComboPart[] {
  const head = HEAD.exec(description)
  if (!head) return []
  const [list = ''] = outside(description.slice(head.index + head[0].length), '.')
  const found = new Map<string, ComboPart>()
  for (const text of outside(list, ';+')) {
    const open = text.indexOf('(')
    const name = (open < 0 ? text : text.slice(0, open)).trim()
    const note = open < 0 ? '' : text.slice(open + 1).replace(/\)\s*$/, '').trim()
    if (name && !found.has(name)) found.set(name, { name, note })
  }
  return [...found.values()]
}

export type Combo = { kind: 'style'; card: CardRef; note: string } | { kind: 'category'; category: string; note: string }

/** What of the list is in the pack: a style by its whole name, else the category the name begins
 * with. What the pack has neither of is left out: there is nothing to press. */
export function combosOf(description: string, source: string, has: (card: CardRef) => boolean, categories: string[]): Combo[] {
  const made: Combo[] = []
  // The longest first: HAIR_COLOUR_Red is of HAIR_COLOUR, not of HAIR.
  const longest = [...categories].sort((a, b) => b.length - a.length)
  for (const { name, note } of comboParts(description)) {
    const card = { source, name }
    if (has(card)) made.push({ kind: 'style', card, note })
    else {
      const upper = name.toUpperCase()
      const category = longest.find((one) => upper === one.toUpperCase() || upper.startsWith(`${one.toUpperCase()}_`))
      if (category && !made.some((one) => one.kind === 'category' && one.category === category)) made.push({ kind: 'category', category, note })
    }
  }
  return made
}
