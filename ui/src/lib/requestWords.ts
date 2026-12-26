import { api } from '@/api'
import { cardKey, movedChip, settle, unwritten, type CardWords, type Settling } from '@/lib/pieces'
import type { CardRef, SheetRequest } from '@/types'

/* The request in the store is always whole: whoever sets it, its words, styles and LoRAs are brought to one
 * by lib/pieces.ts before anyone sees it, the words of a style not known yet are asked for and written when
 * they come, and each change of the words can be taken back with Ctrl+Z, the chips with the text. */

type Snap = Pick<SheetRequest, 'prompt' | 'negative' | 'cards' | 'loras' | 'pieces'>
/** How many changes of the words can be taken back. */
const STEPS = 200
/** Letters typed one after another within this long are one step. */
const TOGETHER_MS = 900

const env: Settling = { words: new Map<string, CardWords>(), triggers: () => [], nameOf: (name) => name, gone: [], typed: new Set() }
/** The words of a style the page has at hand: written at once, without asking for them. */
export const knownWords = (card: CardRef & Partial<CardWords>) => {
  if (typeof card.prompt === 'string' && typeof card.negative === 'string') env.words.set(cardKey(card), { prompt: card.prompt, negative: card.negative })
}

const past: Snap[] = []
const future: Snap[] = []
let lastTyped = { side: '', at: 0 }
/** The request each set of pieces was made for: one set back later is told by them. */
const made = new WeakMap<object, SheetRequest>()

const snapOf = ({ prompt, negative, cards, loras, pieces }: SheetRequest): Snap => ({ prompt, negative, cards, loras, pieces })
const same = (a: Snap, b: Snap) => a.prompt === b.prompt && a.negative === b.negative && a.cards === b.cards && a.loras === b.loras

function remember(before: SheetRequest, after: SheetRequest) {
  if (same(before, after)) return
  const side = before.cards !== after.cards || before.loras !== after.loras ? '' : before.negative === after.negative ? 'prompt' : before.prompt === after.prompt ? 'negative' : ''
  const letters = side && Math.abs(after.prompt.length - before.prompt.length + after.negative.length - before.negative.length) <= 1
  const now = Date.now()
  if (!(letters && lastTyped.side === side && now - lastTyped.at < TOGETHER_MS)) {
    past.push(snapOf(before))
    if (past.length > STEPS) past.shift()
  }
  lastTyped = { side: letters ? side : '', at: now }
  future.length = 0
}

interface Known {
  triggers: (name: string) => string[]
  nameOf: (name: string) => string
}
/** What the store does with each request it is given. */
export function keeper(get: () => SheetRequest | null, put: (request: SheetRequest) => void, known: Known) {
  env.triggers = known.triggers
  env.nameOf = known.nameOf
  const asking = new Set<string>()

  const own = (request: SheetRequest) => {
    if (request.pieces) made.set(request.pieces, request)
    return request
  }
  const settled = (given: SheetRequest, note = true): SheetRequest => {
    const now = get()
    const base = given.pieces ? made.get(given.pieces) : now
    // Pieces of an earlier session, checked when it was read.
    const next = own(given.pieces && !base ? given : settle(base ?? null, given, env))
    if (now && note) remember(now, next)
    queueMicrotask(ask)
    return next
  }
  /** Look at the request anew: words or trigger words have come. No step of its own to take back. */
  const again = () => {
    const now = get()
    if (now?.pieces) put(own(settle(now, now, env, true)))
  }
  /** The words of the styles that are not written yet. */
  const ask = () => {
    const now = get()
    const missing = now?.pieces ? now.cards.filter((card) => !now.pieces!.order.includes(cardKey(card)) && !asking.has(cardKey(card))) : []
    if (!missing.length) return
    for (const card of missing) asking.add(cardKey(card))
    void api
      .cardWords(missing)
      .then((used) => {
        for (const card of missing) env.words.set(cardKey(card), { prompt: '', negative: '' })
        for (const card of used) env.words.set(cardKey(card), { prompt: card.prompt, negative: card.negative })
        again()
      })
      // The server puts them in when the picture is made; they are asked for again with the next change.
      .catch(() => undefined)
      .finally(() => {
        for (const card of missing) asking.delete(cardKey(card))
      })
  }
  const step = (from: Snap[], to: Snap[]) => {
    const now = get()
    const snap = from.pop()
    if (!now || !snap) return false
    to.push(snapOf(now))
    lastTyped = { side: '', at: 0 }
    put({ ...now, ...snap })
    queueMicrotask(ask)
    return true
  }
  return {
    settled,
    again,
    /** A chosen style has other words now: they stand in the place of the old ones, what the user changed by hand stays. */
    restyled: (card: CardRef, words: CardWords) => {
      const now = get()
      const key = cardKey(card)
      const order = now?.pieces?.order ?? []
      if (!now || !order.includes(key)) return
      const off = own(settle(now, { ...now, cards: now.cards.filter((one) => cardKey(one) !== key) }, env))
      env.words.set(key, words)
      const on = own(settle(off, { ...off, cards: [...off.cards, { source: card.source, name: card.name }] }, env))
      const next = own(settle(on, movedChip(on, key, order[order.indexOf(key) + 1] ?? null), env))
      remember(now, next)
      put(next)
    },
    undo: () => step(past, future),
    redo: () => step(future, past),
    /** A page opened anew has nothing to take back. */
    forget: () => {
      past.length = 0
      future.length = 0
      env.gone = []
      env.typed.clear()
    },
    /** The LoRA tags typed since the field was entered, once. */
    typed: () => {
      const keys = [...env.typed]
      env.typed.clear()
      return keys
    },
  }
}

/** The words of a kept form without what its styles wrote into them. */
export async function ownWords(form: Pick<SheetRequest, 'prompt' | 'negative' | 'cards'>): Promise<{ prompt: string; negative: string }> {
  const texts = { prompt: form.prompt ?? '', negative: form.negative ?? '' }
  const cards = (form.cards ?? []).filter((card) => card.written)
  if (!cards.length) return texts
  const words = new Map((await api.cardWords(cards).catch(() => [])).map((card) => [cardKey(card), { prompt: card.prompt, negative: card.negative }]))
  const { prompt, negative } = unwritten(settle(null, { ...texts, cards, loras: undefined, pieces: undefined }, { ...env, words, gone: [], typed: new Set() }))
  return { prompt, negative }
}
export const ownNegative = async (form: Pick<SheetRequest, 'prompt' | 'negative' | 'cards'>) => (await ownWords(form)).negative
