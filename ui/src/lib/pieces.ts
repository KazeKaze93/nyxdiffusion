import { chipOfTag, loraKey, tagOf } from '@/lib/loras'
import { endsSentence, isSentences } from '@/lib/words'
import type { CardRef, LoraChip, SheetRequest } from '@/types'

/* The styles, LoRAs and random styles of the request stand in its words as plain text, and each chip
 * remembers which pieces of the text it put there: places, never words looked up again. So a tag typed
 * by hand is never taken for a style's. Every change of the request goes through `settle`, whoever makes
 * it: the pieces follow the text, a chip added writes itself, one taken off takes its own words with it. */

export type Side = 'prompt' | 'negative'
export const SIDES: readonly Side[] = ['prompt', 'negative']

/** A piece of one of the texts. */
export interface Piece {
  from: number
  to: number
  /** The chips it belongs to, the one that wrote it first. */
  by: string[]
  /** The tags it was written as, as `keysOf` reads them; `raw`: its very text. */
  tags: string[]
  /** Held to the letter and not by the commas around it: a sentence, a side of a `{prompt}` style, a token. */
  raw?: true
  /** What a `{prompt}` style puts before everything else. */
  lead?: true
}
export interface Pieces {
  prompt: Piece[]
  negative: Piece[]
  /** The chips in their order. A style whose words are not known yet is not in it. */
  order: string[]
}
/** What a style writes. */
export interface CardWords {
  prompt: string
  negative: string
}
/** A style that went because its words were erased: put back when they come back (cut and pasted). */
interface Gone extends CardWords {
  card: CardRef
  pieces: Piece[]
  tags: string[]
}
export interface Settling {
  /** The words of styles about to be written, by `cardKey`. */
  words: Map<string, CardWords>
  /** The trigger words of a LoRA, and the name its file goes by. */
  triggers: (name: string) => string[]
  nameOf: (name: string) => string
  gone: Gone[]
  /** LoRA tags the user typed, waiting for the field to be left. */
  typed: Set<string>
}
export type Held = Pick<SheetRequest, 'prompt' | 'negative' | 'cards' | 'loras' | 'pieces'>

export const PLACEHOLDER = '{prompt}'
export const cardKey = (card: CardRef) => `card:${card.source}\n${card.name}`
const isRandom = (key: string) => key.startsWith('random:')
const isLora = (key: string) => key.startsWith('lora:')

// ------------------------------------------------------------------ the text in segments

interface Span {
  from: number
  to: number
}
const CLOSES: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' }

/** Where each bracket that has its pair is closed; one without a pair is a letter as any other. */
function pairs(text: string): Map<number, number> {
  const open: number[] = []
  const found = new Map<number, number>()
  for (let at = 0; at < text.length; at++) {
    const letter = text[at]
    if (letter === '\\') at++
    else if (letter === '(' || letter === '[' || letter === '{' || letter === '<') open.push(at)
    else if (letter in CLOSES) {
      const back = open.findLastIndex((one) => text[one] === CLOSES[letter])
      if (back >= 0) {
        found.set(open[back], at)
        open.length = back
      }
    }
  }
  return found
}

let lastCut: { text: string; spans: Span[] } = { text: '', spans: [] }
/** The parts between the commas and line ends that are in no bracket, without the spaces around them. */
export function segments(text: string): Span[] {
  if (lastCut.text === text) return lastCut.spans
  const closed = pairs(text)
  const spans: Span[] = []
  let from = 0
  const put = (to: number) => {
    let [a, b] = [from, to]
    while (a < b && /\s/.test(text[a])) a++
    while (b > a && /\s/.test(text[b - 1])) b--
    if (b > a) spans.push({ from: a, to: b })
    from = to + 1
  }
  for (let at = 0; at < text.length; at++) {
    const end = closed.get(at)
    if (end !== undefined) at = end
    else if (text[at] === ',' || text[at] === '\n') put(at)
  }
  put(text.length)
  lastCut = { text, spans }
  return spans
}

/** The tags of a piece of text: without weights and the brackets of a weight, spaces and case aside; a
 * LoRA tag by its name alone. */
export function keysOf(text: string): string[] {
  const kept = readKeys.get(text)
  if (kept) return kept
  if (readKeys.size > 4000) readKeys.clear()
  const made = keysIn(text)
  if (text.length < 200) readKeys.set(text, made)
  return made
}
/** The tags read last: a letter typed among hundreds of them changes one. */
const readKeys = new Map<string, string[]>()
function keysIn(text: string): string[] {
  const made: string[] = []
  for (const span of segments(text)) {
    const one = text.slice(span.from, span.to)
    const inner = (one[0] === '(' || one[0] === '[') && pairs(one).get(0) === one.length - 1 ? one.slice(1, -1).replace(/:\s*-?[\d.]+\s*$/, '') : null
    if (inner !== null) made.push(...keysOf(inner))
    else made.push(one.replace(/\s+/g, ' ').toLowerCase().replace(/^<lora:([^:>]+)[^>]*>$/, '<lora:$1>'))
  }
  return made
}
const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((one, index) => one === b[index])

/** Whether a piece still says what it was written as: a weight given by hand is no change of it. */
export const untouched = (text: string, piece: Piece) => {
  const now = text.slice(piece.from, piece.to)
  return piece.raw ? now === piece.tags[0] : sameTags(keysOf(now), piece.tags)
}

/** The first segment that ends after `at`. */
function segmentAt(spans: Span[], at: number): number {
  let [low, high] = [0, spans.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if (spans[middle].to <= at) low = middle + 1
    else high = middle
  }
  return low
}

// ------------------------------------------------------------------ one text with its pieces

interface Doc {
  text: string
  pieces: Piece[]
}
const byPlace = (a: Piece, b: Piece) => a.from - b.from || a.to - b.to

/** The pieces over a text that was changed elsewhere (typed in, pasted, put in by a tool). `put`: where the change is. */
function follow(doc: Doc, text: string): { doc: Doc; lost: Piece[]; put: Span } {
  const was = doc.text
  const most = Math.min(was.length, text.length)
  let start = 0
  while (start < most && was[start] === text[start]) start++
  let tail = 0
  while (tail < most - start && was[was.length - 1 - tail] === text[text.length - 1 - tail]) tail++
  let oldEnd = was.length - tail
  let newEnd = text.length - tail
  // "red coat, rain" without "red coat, " could as well be without "ed coat, r": a cut or a paste is taken at the
  // edge of a piece or a tag where it can be.
  if (start === oldEnd || start === newEnd) {
    const [longer, end] = start === newEnd ? [was, oldEnd] : [text, newEnd]
    const edges = new Set(doc.pieces.flatMap((one) => [one.from, one.to]))
    const slides = (by: number) => start - by >= 0 && (by === 0 || longer[start - by] === longer[end - by])
    let found = -1
    for (let by = 0; slides(by); by++) {
      const at = start - by
      if (edges.has(at)) {
        found = by
        break
      }
      if (found < 0 && (at === 0 || /[,\n]\s*$/.test(longer.slice(Math.max(0, at - 4), at)))) found = by
    }
    if (found > 0) {
      start -= found
      oldEnd -= found
      newEnd -= found
    }
  }
  const by = newEnd - oldEnd
  const lost: Piece[] = []
  const kept: Piece[] = []
  for (const piece of doc.pieces) {
    if (piece.to <= start) kept.push(piece)
    else if (piece.from >= oldEnd) kept.push(by ? { ...piece, from: piece.from + by, to: piece.to + by } : piece)
    else {
      // Typed inside it: what was typed is a part of it too. Changed at one end: what is left of it.
      if (piece.from < start || piece.to > oldEnd) kept.push({ ...piece, from: piece.from < start ? piece.from : newEnd, to: piece.to > oldEnd ? piece.to + by : start })
      else lost.push(piece)
    }
  }
  const found = aligned({ text, pieces: kept })
  return { doc: found.doc, lost: [...lost, ...found.lost], put: { from: start, to: newEnd } }
}

/** The segments without the raw pieces in them. */
function around(text: string, raws: Piece[]): Span[] {
  const made: Span[] = []
  let next = 0
  for (const span of segments(text)) {
    while (next < raws.length && raws[next].to <= span.from) next++
    let { from } = span
    for (let at = next; at < raws.length && raws[at].from < span.to; at++) {
      if (raws[at].from > from) made.push({ from, to: raws[at].from })
      from = Math.max(from, raws[at].to)
    }
    if (from < span.to) made.push({ from, to: span.to })
  }
  return made
    .map(({ from, to }) => {
      while (from < to && /\s/.test(text[from])) from++
      while (to > from && /\s/.test(text[to - 1])) to--
      return { from, to }
    })
    .filter((one) => one.to > one.from)
}

/** Each piece as long as the segments it stands in; two that run together in one become one, and a run
 * that is again as it was written falls apart into its tags. */
function aligned(doc: Doc): { doc: Doc; lost: Piece[] } {
  const { text } = doc
  // What is held to the letter is no part of the tags beside it.
  const raws = doc.pieces.filter((one) => one.raw).sort(byPlace)
  const spans = raws.length ? around(text, raws) : segments(text)
  const lost: Piece[] = []
  const made: Piece[] = []
  const put = (piece: Piece) => {
    const last = made[made.length - 1]
    if (last && !last.raw && !piece.raw && piece.from < last.to) {
      made[made.length - 1] = {
        ...last,
        to: Math.max(last.to, piece.to),
        by: [...last.by, ...piece.by.filter((one) => !last.by.includes(one))],
        tags: [...last.tags, ...piece.tags],
      }
    } else made.push(piece)
  }
  for (const piece of [...doc.pieces].sort(byPlace)) {
    if (piece.raw) {
      let { from, to } = piece
      while (from < to && /\s/.test(text[from])) from++
      while (to > from && /\s/.test(text[to - 1])) to--
      if (to > from) made.push(from === piece.from && to === piece.to ? piece : { ...piece, from, to })
      else lost.push(piece)
      continue
    }
    const first = segmentAt(spans, piece.from)
    if (first >= spans.length || spans[first].from >= piece.to) {
      lost.push(piece)
      continue
    }
    let last = first
    while (last + 1 < spans.length && spans[last + 1].from < piece.to) last++
    if (last > first && last - first + 1 === piece.tags.length && piece.tags.every((tag, index) => sameTags(keysOf(text.slice(spans[first + index].from, spans[first + index].to)), [tag]))) {
      piece.tags.forEach((tag, index) => put({ ...piece, ...spans[first + index], tags: [tag] }))
      continue
    }
    const { from } = spans[first]
    const { to } = spans[last]
    put(piece.from === from && piece.to === to ? piece : { ...piece, from, to })
  }
  return { doc: { text, pieces: made }, lost }
}

/** The text with [from, to) made `put`; the pieces after it stand where they stood. */
function spliced(doc: Doc, from: number, to: number, put: string): Doc {
  const by = put.length - (to - from)
  return {
    text: doc.text.slice(0, from) + put + doc.text.slice(to),
    pieces: by ? doc.pieces.map((one) => (one.from >= to ? { ...one, from: one.from + by, to: one.to + by } : one)) : doc.pieces,
  }
}

/** A piece taken out with one of the commas it stood between. */
function cut(doc: Doc, piece: Piece): Doc {
  const { text } = doc
  let { from, to } = piece
  const before = text.slice(0, from)
  const after = text.slice(to)
  const alone = /(^|[,\n])[ \t]*$/.test(before) || endsSentence(before.trimEnd())
  const comma = /^[ \t]*,[ \t]*/.exec(after)
  if (!alone) from -= /[ \t]*$/.exec(before)![0].length
  else if (comma) {
    to += comma[0].length
    if (/(^|\n)$/.test(before) && text[to] === '\n') to++
  } else if (/^[ \t]*(\n|$)/.test(after)) from -= /([ \t]*,[ \t]*|[ \t]+)?$/.exec(before)![0].length
  else to += /^[ \t]*/.exec(after)![0].length
  return spliced({ text, pieces: doc.pieces.filter((one) => one !== piece) }, from, to, '')
}

/** What stands between a text and what follows it. */
const gapAfter = (text: string) => (!text ? '' : endsSentence(text) ? ' ' : ', ')

interface Bit {
  text: string
  tags: string[]
  by: string[]
  raw?: true
}
const pieceOf = (bit: Bit, from: number): Piece => ({ from, to: from + bit.text.length, by: bit.by, tags: bit.tags, ...(bit.raw ? { raw: true as const } : {}) })
/** Bits as one run of text, and where each begins in it. */
function run(bits: Bit[]): { text: string; at: number[] } {
  let text = ''
  const at = bits.map((bit) => {
    text += gapAfter(text)
    const start = text.length
    text += bit.text
    return start
  })
  return { text, at }
}

/** Bits put at `at`: the start of a segment, or the end of one (or of the text). */
function put(doc: Doc, bits: Bit[], at: number): Doc {
  if (!bits.length) return doc
  const made = run(bits)
  const before = doc.text.slice(0, at)
  const start = !before.trim() || /[,\n]\s*$/.test(before) || (endsSentence(before.trimEnd()) && /\s$/.test(before))
  const lead = start ? '' : gapAfter(before)
  const rest = doc.text.slice(at)
  const gap = rest.trim() && !/^\s*[,\n]/.test(rest) ? gapAfter(made.text) : ''
  const tail = /^\s/.test(rest) ? gap.trimEnd() : gap
  const next = spliced(doc, at, at, lead + made.text + tail)
  return { text: next.text, pieces: [...next.pieces, ...bits.map((bit, index) => pieceOf(bit, at + lead.length + made.at[index]))].sort(byPlace) }
}
/** Bits at the end of the text, a comma left there taken into account. */
function append(doc: Doc, bits: Bit[]): Doc {
  if (!bits.length) return doc
  const text = doc.text.replace(/[\s,]+$/, '')
  return put({ text, pieces: doc.pieces }, bits, text.length)
}

// ------------------------------------------------------------------ styles

/** Each tag of the text: where it stands, and the piece it is in. */
function tagsIn(doc: Doc): Map<string, { span: Span; piece: Piece | null }[]> {
  const found = new Map<string, { span: Span; piece: Piece | null }[]>()
  let next = 0
  for (const span of segments(doc.text)) {
    while (next < doc.pieces.length && doc.pieces[next].to <= span.from) next++
    const piece = next < doc.pieces.length && doc.pieces[next].from < span.to ? doc.pieces[next] : null
    for (const key of keysOf(doc.text.slice(span.from, span.to))) {
      const all = found.get(key)
      if (all) all.push({ span, piece })
      else found.set(key, [{ span, piece }])
    }
  }
  return found
}
const shared = (pieces: Piece[], those: Set<Piece>, key: string) =>
  those.size ? pieces.map((one) => (those.has(one) && !one.by.includes(key) ? { ...one, by: [...one.by, key] } : one)) : pieces

/** What a style is made of on one side: whole, around `{prompt}`, or its tags. */
function shapeOf(words: string): { kind: 'none' | 'whole' | 'around' | 'tags'; parts: string[] } {
  if (!words.trim()) return { kind: 'none', parts: [] }
  if (words.includes(PLACEHOLDER)) return { kind: 'around', parts: words.split(PLACEHOLDER) }
  if (isSentences(words)) return { kind: 'whole', parts: [words.trim().replace(/^,+|,+$/g, '').trim()] }
  return { kind: 'tags', parts: segments(words).map((span) => words.slice(span.from, span.to)) }
}
/** A style with `{prompt}` twice says the prompt twice: it cannot stand in the field, the server puts it in. */
export const writable = (words: CardWords) => SIDES.every((side) => words[side].split(PLACEHOLDER).length <= 2)

/** The words of a style found in the text and taken for its own: none is written. How many were found. */
function claim(doc: Doc, words: string, key: string): { doc: Doc; found: number } {
  const shape = shapeOf(words)
  if (shape.kind === 'none') return { doc, found: 0 }
  if (shape.kind !== 'tags') {
    const pieces = [...doc.pieces]
    let found = 0
    shape.parts.forEach((part, index) => {
      const said = part.trim().replace(/^,+|,+$/g, '').trim()
      if (!said) return
      const from = index ? doc.text.lastIndexOf(said) : doc.text.indexOf(said)
      if (from < 0) return
      found++
      pieces.push({ from, to: from + said.length, by: [key], tags: [said], raw: true, ...(shape.kind === 'around' && !index ? { lead: true as const } : {}) })
    })
    return { doc: { text: doc.text, pieces: pieces.sort(byPlace) }, found }
  }
  const there = tagsIn(doc)
  const joined = new Set<Piece>()
  const added: Piece[] = []
  let found = 0
  for (const part of shape.parts) {
    const [tag] = keysOf(part)
    const places = there.get(tag)?.filter(({ span }) => !added.some((one) => one.from === span.from))
    const free = places?.find((one) => !one.piece && sameTags(keysOf(doc.text.slice(one.span.from, one.span.to)), keysOf(part)))
    if (free) added.push({ ...free.span, by: [key], tags: keysOf(part) })
    else {
      const taken = places?.find((one) => one.piece && !one.piece.raw)
      if (!taken) continue
      joined.add(taken.piece!)
    }
    found++
  }
  return { doc: { text: doc.text, pieces: [...shared(doc.pieces, joined, key), ...added].sort(byPlace) }, found }
}

/** A style written at the end of the text. A tag that is there already is not said again: another chip's is
 * then of both, the user's own stays the user's. */
function write(doc: Doc, words: string, key: string): Doc {
  const shape = shapeOf(words)
  if (shape.kind === 'none') return doc
  if (shape.kind === 'whole') return append(doc, [{ text: shape.parts[0], tags: shape.parts, by: [key], raw: true }])
  if (shape.kind === 'around') {
    const [before, after] = shape.parts
    let next = doc
    const lead = before.trim().replace(/^,+|,+$/g, '').trim()
    if (lead) {
      const gap = doc.text.trim() ? before.slice(before.indexOf(lead) + lead.length) : ''
      next = spliced(next, 0, 0, lead + gap)
      next = { text: next.text, pieces: [{ from: 0, to: lead.length, by: [key], tags: [lead], raw: true, lead: true }, ...next.pieces] }
    }
    const tail = after.trim().replace(/^,+|,+$/g, '').trim()
    if (tail) {
      const gap = after.slice(0, after.indexOf(tail))
      const text = next.text.replace(/[\s,]+$/, '')
      const from = text.length + gap.length
      next = { text: text + gap + tail, pieces: [...next.pieces, { from, to: from + tail.length, by: [key], tags: [tail], raw: true }] }
    }
    return next
  }
  const there = tagsIn(doc)
  const joined = new Set<Piece>()
  const said = new Set<string>()
  const bits: Bit[] = []
  for (const part of shape.parts) {
    const tags = keysOf(part)
    const isBreak = part.toUpperCase() === 'BREAK'
    if (!isBreak && tags.every((tag) => there.has(tag) || said.has(tag))) {
      for (const tag of tags) {
        const piece = there.get(tag)?.find((one) => one.piece && !one.piece.raw)?.piece
        if (piece) joined.add(piece)
      }
      continue
    }
    tags.forEach((tag) => said.add(tag))
    bits.push({ text: part, tags, by: [key] })
  }
  return append({ text: doc.text, pieces: shared(doc.pieces, joined, key) }, bits)
}

/** Everything of a chip taken out: its own untouched words go, what the user made of them stays, and a
 * tag that is another chip's too stays with that one. */
function without(doc: Doc, key: string): Doc {
  let next: Doc = { text: doc.text, pieces: doc.pieces.map((one) => (one.by.includes(key) && one.by.length > 1 ? { ...one, by: one.by.filter((other) => other !== key) } : one)) }
  for (;;) {
    const at = next.pieces.findLastIndex((one) => one.by.length === 1 && one.by[0] === key)
    if (at < 0) return next
    const piece = next.pieces[at]
    next = untouched(next.text, piece) ? cut(next, piece) : { text: next.text, pieces: next.pieces.filter((one) => one !== piece) }
  }
}

// ------------------------------------------------------------------ LoRAs and random styles

const LORA = /<lora:([^:>]+)(?::([^>]*))?>/gi
const RANDOM = /\{sgd?:[^{}]+\}/gi
const isTag = (piece: Piece) => !!piece.raw && /^<lora:/i.test(piece.tags[0])

/** The bits of a LoRA chip: its tag, then those of its trigger words the text does not have. */
function loraBits(doc: Doc, chip: LoraChip): Bit[] {
  const there = tagsIn(doc)
  const key = loraKey(chip.name)
  const tag = tagOf(chip)
  return [{ text: tag, tags: [tag], by: [key], raw: true }, ...chip.triggers.filter((word) => keysOf(word).some((one) => !there.has(one))).map((word) => ({ text: word, tags: keysOf(word), by: [key] }))]
}

/** A chip changed: its tag written anew where it stands, its trigger words after it. */
function rewritten(doc: Doc, was: LoraChip, chip: LoraChip): Doc {
  const key = loraKey(chip.name)
  const mine = doc.pieces.filter((one) => one.by[0] === key && isTag(one))
  if (!mine.length) return append(doc, loraBits(doc, chip))
  let next = doc
  // The same LoRA twice in the text: what the chip says stands once.
  for (const more of mine.slice(1).reverse()) next = cut(next, more)
  const tag = tagOf(chip)
  const [old] = mine
  if (next.text.slice(old.from, old.to) !== tag && tagOf(was) !== tag) {
    next = spliced(next, old.from, old.to, tag)
    next = { text: next.text, pieces: next.pieces.map((one) => (one === old ? { ...one, to: one.from + tag.length, tags: [tag] } : one)) }
  }
  const lower = (words: string[]) => words.map((word) => word.toLowerCase())
  for (const word of was.triggers.filter((one) => !lower(chip.triggers).includes(one.toLowerCase()))) {
    const piece = next.pieces.find((one) => one.by.includes(key) && sameTags(one.tags, keysOf(word)))
    if (piece) next = piece.by.length > 1 ? { text: next.text, pieces: next.pieces.map((one) => (one === piece ? { ...one, by: one.by.filter((other) => other !== key) } : one)) } : cut(next, piece)
  }
  const there = tagsIn(next)
  const added = chip.triggers.filter((one) => !lower(was.triggers).includes(one.toLowerCase()) && keysOf(one).some((word) => !there.has(word)))
  if (!added.length) return next
  const last = next.pieces.filter((one) => one.by[0] === key).pop()!
  return put(next, added.map((word) => ({ text: word, tags: keysOf(word), by: [key] })), last.to)
}

/** The LoRA tags and random styles as they stand in the text now. Those inside a style's own words are the
 * style's. The trigger words right after a tag that is new are its own. */
function scanned(doc: Doc, side: Side, known: Set<string>, env: Settling): { doc: Doc; tags: { key: string; name: string; rest?: string }[] } {
  const others = doc.pieces.filter((one) => !isTag(one) && !isRandom(one.by[0]))
  const inside = (from: number, to: number) => others.some((one) => one.from <= from && one.to >= to && one.by.some((key) => !isLora(key)))
  const pieces = [...others]
  const tags: { key: string; name: string; rest?: string }[] = []
  if (side === 'prompt')
    for (const found of doc.text.matchAll(LORA)) {
      const [from, to] = [found.index, found.index + found[0].length]
      if (inside(from, to)) continue
      const name = env.nameOf(found[1].trim())
      const key = loraKey(name)
      if (!known.has(key) && !tags.some((one) => one.key === key)) {
        const own = env.triggers(name).map((word) => keysOf(word)[0])
        const spans = segments(doc.text)
        for (let at = segmentAt(spans, to); own.length && at < spans.length; at++) {
          const span = spans[at]
          const [tag, more] = keysOf(doc.text.slice(span.from, span.to))
          if (more || !own.includes(tag)) break
          if (!others.some((one) => one.from < span.to && one.to > span.from)) pieces.push({ ...span, by: [key], tags: [tag] })
        }
      }
      if (!tags.some((one) => one.key === key)) tags.push({ key, name, rest: found[2] })
      pieces.push({ from, to, by: [key], tags: [found[0]], raw: true })
    }
  const seen = new Map<string, number>()
  for (const found of doc.text.matchAll(RANDOM)) {
    const [from, to] = [found.index, found.index + found[0].length]
    if (inside(from, to)) continue
    const said = `random:${side === 'negative' ? '-' : ''}${found[0].toLowerCase()}`
    const count = (seen.get(said) ?? 0) + 1
    seen.set(said, count)
    pieces.push({ from, to, by: [count > 1 ? `${said}#${count}` : said], tags: [found[0]], raw: true })
  }
  // A trigger word whose LoRA is no longer there is a word as any other.
  const here = new Set(tags.map((one) => one.key))
  const kept = side === 'negative' ? pieces : pieces.filter((one) => !isLora(one.by[0]) || here.has(one.by[0]))
  return { doc: { text: doc.text, pieces: kept.sort(byPlace) }, tags }
}

// ------------------------------------------------------------------ the whole request

type Docs = Record<Side, Doc>

/** The chips by where they stand: by the first piece of their own that is not before everything else. One with
 * none (all its tags were there already) stays after the one it was after. */
function ordered(docs: Docs, keys: string[]): string[] {
  const place = new Map<string, number>()
  const far = docs.prompt.text.length + 1
  for (const side of SIDES)
    for (const lead of [false, true])
      for (const piece of docs[side].pieces) {
        if (!!piece.lead !== lead || place.has(piece.by[0])) continue
        place.set(piece.by[0], piece.from + (side === 'negative' ? far : 0))
      }
  let last = -1
  const at = keys.map((key) => (last = place.get(key) ?? last))
  return keys.map((key, index) => ({ key, index })).sort((a, b) => at[a.index] - at[b.index] || a.index - b.index).map((one) => one.key)
}

const docsOf = (request: Held): Docs => ({
  prompt: { text: request.prompt, pieces: request.pieces?.prompt ?? [] },
  negative: { text: request.negative, pieces: request.pieces?.negative ?? [] },
})
const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((one, index) => one === b[index])
const sameChip = (a: LoraChip, b: LoraChip) => a.weight === b.weight && a.text === b.text && a.blocks === b.blocks && a.keep === b.keep && a.name === b.name && sameList(a.triggers, b.triggers)

/** The chip of a LoRA from the text: its tag, and the trigger words of it that are there. */
function chipFrom(doc: Doc, tag: { key: string; name: string; rest?: string }, before: LoraChip | undefined): LoraChip {
  const mine = doc.pieces.filter((one) => one.by.includes(tag.key) && !isTag(one) && untouched(doc.text, one))
  const triggers = mine.map((one) => {
    const said = one.tags.join(', ')
    return before?.triggers.find((word) => word.toLowerCase() === said) ?? doc.text.slice(one.from, one.to).replace(/^\((.*):[\d.]+\)$/, '$1')
  })
  const made = { ...chipOfTag(tag.name, tag.rest), triggers, ...(before?.keep !== undefined ? { keep: before.keep } : {}) }
  // A word ticked that stood in the text already stays ticked while it is there.
  if (before) {
    const there = tagsIn(doc)
    made.triggers = [...before.triggers.filter((word) => keysOf(word).every((one) => there.has(one))), ...triggers.filter((word) => !before.triggers.some((one) => one.toLowerCase() === word.toLowerCase()))]
  }
  return before && sameChip(before, made) ? before : made
}

/** The request with its words, styles, LoRAs and pieces brought to one: `before` is what it was, `after`
 * what somebody made of it. `again`: look at it anew though nothing was changed (words or trigger
 * words have been read). */
export function settle<T extends Held>(before: Held | null, after: T, env: Settling, again = false): T {
  const fresh = !before || !after.pieces
  const typed = !!before && (before.prompt !== after.prompt || before.negative !== after.negative)
  if (!again && !fresh) {
    // Put back whole, with its own pieces (Undo).
    if (after.pieces !== before.pieces) return after
    if (!typed && before.cards === after.cards && before.loras === after.loras) return after
  }
  let docs = fresh ? docsOf({ ...after, pieces: undefined }) : docsOf({ ...before, pieces: after.pieces })
  const order = fresh ? [] : [...after.pieces!.order]
  let cards = after.cards
  const known = new Set(fresh ? [] : (before.loras ?? []).map((chip) => loraKey(chip.name)))

  if (!fresh && typed) {
    const had = new Set(docs.prompt.pieces.flatMap((one) => one.by))
    const hadAny = new Set([...had, ...docs.negative.pieces.flatMap((one) => one.by)])
    const old = docs
    const wasOf = (card: CardRef, key: string): Gone | null => {
      const [pieces, others] = SIDES.map((side) => old[side].pieces.filter((one) => one.by[0] === key))
      const said = (side: Side, list: Piece[]) => list.map((one) => old[side].text.slice(one.from, one.to)).join(', ')
      return pieces.length ? { card, pieces, tags: pieces.map((one) => one.tags.join('\n')), prompt: said('prompt', pieces), negative: said('negative', others) } : null
    }
    for (const side of SIDES) {
      if (docs[side].text === after[side]) continue
      const moved = follow(docs[side], after[side])
      let { doc } = moved
      // Cut and put elsewhere, or a text put over the whole: a chip whose lost words all came with it keeps them.
      const chips = new Set(moved.lost.map((one) => one.by[0]))
      for (const key of chips) {
        const lost = moved.lost.filter((one) => one.by[0] === key)
        const back = reclaimed(doc, lost, moved.put)
        if (back) doc = back
      }
      docs = { ...docs, [side]: doc }
    }
    const [inPrompt, inNegative] = SIDES.map((side) => new Set(docs[side].pieces.flatMap((one) => one.by)))
    // Styles whose words were all erased go, with what they wrote into the other field.
    for (const card of before.cards) {
      const key = cardKey(card)
      if (!hadAny.has(key) || inPrompt.has(key) || (!had.has(key) && inNegative.has(key))) continue
      cards = cards.filter((one) => cardKey(one) !== key)
      docs = { prompt: without(docs.prompt, key), negative: without(docs.negative, key) }
      const was = wasOf(card, key)
      if (was) env.gone = [was, ...env.gone.filter((one) => cardKey(one.card) !== key)].slice(0, 100)
    }
    // And come back when their words do.
    // (Only a text pasted or put in brings a whole style.)
    const more = after.prompt.length - before.prompt.length > 1 && env.gone.length ? tagsIn(docs.prompt) : null
    for (const was of more ? env.gone : []) {
      if (!was.tags.every((tags) => tags.split('\n').every((tag) => more!.has(tag) || docs.prompt.text.includes(tag)))) continue
      if (cards.some((one) => cardKey(one) === cardKey(was.card))) continue
      const pieces = was.pieces
      const back = reclaimed(docs.prompt, pieces, { from: 0, to: docs.prompt.text.length })
      if (!back) continue
      cards = [...cards, was.card]
      order.push(cardKey(was.card))
      docs = { prompt: back, negative: write(docs.negative, was.negative, cardKey(was.card)) }
      env.gone = env.gone.filter((one) => one !== was)
    }
  }

  // Styles taken off.
  if (!fresh && before.cards !== after.cards)
    for (const card of before.cards) {
      const key = cardKey(card)
      if (!cards.some((one) => cardKey(one) === key)) docs = { prompt: without(docs.prompt, key), negative: without(docs.negative, key) }
    }
  // LoRAs added, changed, taken off.
  const loras = after.loras ?? []
  if (fresh || before.loras !== after.loras) {
    const was = fresh ? [] : (before.loras ?? [])
    for (const chip of was) if (!loras.some((one) => loraKey(one.name) === loraKey(chip.name))) docs = { ...docs, prompt: without(docs.prompt, loraKey(chip.name)) }
    for (const chip of loras) {
      const old = was.find((one) => loraKey(one.name) === loraKey(chip.name))
      if (old === chip) continue
      if (old) docs = { ...docs, prompt: rewritten(docs.prompt, old, chip) }
      else if (![...docs.prompt.text.matchAll(LORA)].some((found) => loraKey(env.nameOf(found[1].trim())) === loraKey(chip.name))) docs = { ...docs, prompt: append(docs.prompt, loraBits(docs.prompt, chip)) }
      else continue
      known.add(loraKey(chip.name))
    }
  }
  // Styles put in: those whose words are known are written, or found where they are said to be written already.
  cards = cards.map((card) => {
    const key = cardKey(card)
    if (order.includes(key)) return card
    const words = env.words.get(key)
    if (!words) return card
    env.words.delete(key)
    order.push(key)
    if (card.written) {
      const [prompt, negative] = SIDES.map((side) => claim(docs[side], words[side], key))
      if (fresh || again || prompt.found || (!words.prompt.trim() && negative.found)) {
        docs = { prompt: prompt.doc, negative: negative.doc }
        return card
      }
    }
    if (!writable(words)) return { source: card.source, name: card.name }
    docs = { prompt: write(docs.prompt, words.prompt, key), negative: write(docs.negative, words.negative, key) }
    return { source: card.source, name: card.name, written: true }
  })

  // LoRA tags and random styles as they are in the text now.
  const prompt = scanned(docs.prompt, 'prompt', again && !typed ? new Set([...known].filter((key) => (before?.loras ?? []).some((chip) => loraKey(chip.name) === key && chip.triggers.length))) : known, env)
  const negative = scanned(docs.negative, 'negative', known, env)
  docs = { prompt: prompt.doc, negative: negative.doc }
  const chips = prompt.tags.map((tag) => chipFrom(docs.prompt, tag, loras.find((chip) => loraKey(chip.name) === tag.key) ?? before?.loras?.find((chip) => loraKey(chip.name) === tag.key)))
  if (typed && !fresh) for (const tag of prompt.tags) if (!known.has(tag.key)) env.typed.add(tag.key)

  const there = new Set([
    ...cards.map(cardKey).filter((key) => order.includes(key)),
    ...prompt.tags.map((tag) => tag.key),
    ...SIDES.flatMap((side) => docs[side].pieces.filter((one) => isRandom(one.by[0])).map((one) => one.by[0])),
  ])
  const line = ordered(docs, [...new Set([...order.filter((key) => there.has(key)), ...there])])
  const rank = new Map(line.map((key, index) => [key, index]))
  const inLine = <V>(list: V[], keyOf: (one: V) => string) => {
    const sorted = [...list].sort((a, b) => (rank.get(keyOf(a)) ?? line.length) - (rank.get(keyOf(b)) ?? line.length))
    return sameList(sorted, list) ? list : sorted
  }
  const nextCards = inLine(cards, cardKey)
  const nextLoras = inLine(chips, (chip) => loraKey(chip.name))
  return {
    ...after,
    prompt: docs.prompt.text,
    negative: docs.negative.text,
    cards: sameList(nextCards, after.cards) ? after.cards : nextCards,
    loras: after.loras && sameList(nextLoras, after.loras) ? after.loras : !nextLoras.length && !after.loras ? undefined : nextLoras,
    pieces: { prompt: docs.prompt.pieces, negative: docs.negative.pieces, order: before?.pieces && sameList(before.pieces.order, line) ? before.pieces.order : line },
  }
}

/** Pieces that were lost, found again among the words of nobody in `within`; null unless all are there. */
function reclaimed(doc: Doc, lost: Piece[], within: Span): Doc | null {
  let next = 0
  const spans = segments(doc.text).filter((span) => {
    while (next < doc.pieces.length && doc.pieces[next].to <= span.from) next++
    return span.to > within.from && span.from < within.to && !(next < doc.pieces.length && doc.pieces[next].from < span.to)
  })
  const found: Piece[] = []
  for (const piece of lost) {
    if (piece.raw) {
      const from = doc.text.indexOf(piece.tags[0], within.from)
      if (from < 0 || doc.pieces.some((one) => one.from < from + piece.tags[0].length && one.to > from)) return null
      found.push({ ...piece, from, to: from + piece.tags[0].length })
      continue
    }
    const span = spans.find((one) => !found.some((other) => other.from === one.from) && sameTags(keysOf(doc.text.slice(one.from, one.to)), piece.tags))
    if (!span) return null
    found.push({ ...piece, ...span })
  }
  return { text: doc.text, pieces: [...doc.pieces, ...found].sort(byPlace) }
}

const inside = (span: Span | undefined, at: number) => (span && span.from < at ? span.to : at)

/** The chip `key` put before the chip `next`, or after all (null): its own words go with it, in both fields;
 * the words of the user between the chips stay where they are. */
export function movedChip<T extends Held>(request: T, key: string, next: string | null): T {
  const pieces = request.pieces
  if (!pieces || key === next || !pieces.order.includes(key)) return request
  const rest = pieces.order.filter((one) => one !== key)
  const at = next === null ? rest.length : rest.indexOf(next)
  if (at < 0) return request
  const line = [...rest.slice(0, at), key, ...rest.slice(at)]
  if (sameList(line, pieces.order)) return request
  let docs = docsOf(request)
  for (const side of SIDES) {
    let doc = docs[side]
    const mine = doc.pieces.filter((one) => one.by[0] === key && !one.lead && untouched(doc.text, one))
    if (!mine.length) continue
    const bits = mine.map((one): Bit => ({ text: doc.text.slice(one.from, one.to), tags: one.tags, by: one.by, ...(one.raw ? { raw: true as const } : {}) }))
    for (const piece of [...mine].reverse()) doc = cut(doc, doc.pieces.find((one) => one.from === piece.from && one.by[0] === key)!)
    const first = (chip: string) => doc.pieces.find((one) => one.by[0] === chip && !one.lead)
    const target = rest.slice(at).map(first).find(Boolean)
    const spans = around(doc.text, doc.pieces.filter((one) => one.raw))
    let place: number
    if (target) place = target.from
    else {
      const last = Math.max(-1, ...doc.pieces.filter((one) => rest.slice(0, at).includes(one.by[0]) && !one.lead).map((one) => one.to))
      place = last < 0 ? doc.text.length : Math.max(last, inside(spans[segmentAt(spans, last - 1)], last))
    }
    docs = { ...docs, [side]: place === doc.text.length ? append(doc, bits) : put(doc, bits, place) }
  }
  const order = ordered(docs, line)
  const rank = new Map(order.map((one, index) => [one, index]))
  const sorted = <V>(list: V[], keyOf: (one: V) => string) => [...list].sort((a, b) => (rank.get(keyOf(a)) ?? order.length) - (rank.get(keyOf(b)) ?? order.length))
  return {
    ...request,
    prompt: docs.prompt.text,
    negative: docs.negative.text,
    cards: sorted(request.cards, cardKey),
    ...(request.loras ? { loras: sorted(request.loras, (chip) => loraKey(chip.name)) } : {}),
    pieces: { prompt: docs.prompt.pieces, negative: docs.negative.pieces, order },
  }
}

/** The request without its chips: the words of the user alone. */
export function bare<T extends Held>(request: T): Pick<SheetRequest, 'prompt' | 'negative' | 'cards' | 'loras' | 'pieces'> {
  const docs = docsOf(request)
  for (const key of request.pieces?.order ?? []) for (const side of SIDES) docs[side] = without(docs[side], key)
  return { prompt: docs.prompt.text, negative: docs.negative.text, cards: [], loras: [], pieces: undefined }
}

/** The request without a random style: its token goes from the text. */
export function withoutRandom<T extends Held>(request: T, key: string): Pick<SheetRequest, 'prompt' | 'negative'> {
  const docs = docsOf(request)
  return { prompt: without(docs.prompt, key).text, negative: without(docs.negative, key).text }
}

/** The request with its styles taken out of the texts again, for the server to put them in: a plot that
 * changes the styles from picture to picture, and what a new session starts from. */
export function unwritten<T extends Held>(request: T): T {
  if (!request.cards.some((card) => card.written)) return request
  let docs = docsOf(request)
  for (const card of request.cards) if (card.written) docs = { prompt: without(docs.prompt, cardKey(card)), negative: without(docs.negative, cardKey(card)) }
  return { ...request, prompt: docs.prompt.text, negative: docs.negative.text, cards: request.cards.map(({ source, name }) => ({ source, name })), pieces: undefined }
}

/** Where the words of a chip stand in a text. */
export const placesOf = (request: Held, side: Side, key: string): Span[] =>
  request.pieces?.[side].filter((one) => one.by.includes(key) && untouched(request[side], one)) ?? []

/** Pieces kept from an earlier session, or undefined when they are not of these texts. */
export function piecesIn(given: unknown, texts: Record<Side, string>): Pieces | undefined {
  const pieces = given as Pieces | undefined
  const strings = (list: unknown) => Array.isArray(list) && list.every((one) => typeof one === 'string')
  if (!pieces || typeof pieces !== 'object' || !strings(pieces.order)) return undefined
  const good = SIDES.every((side) => {
    if (!Array.isArray(pieces[side])) return false
    let last = 0
    return pieces[side].every((one) => {
      const fits = Number.isInteger(one?.from) && Number.isInteger(one.to) && one.from >= last && one.to > one.from && one.to <= texts[side].length && strings(one.by) && one.by.length > 0 && strings(one.tags)
      last = one?.from ?? 0
      return fits
    })
  })
  return good ? pieces : undefined
}
