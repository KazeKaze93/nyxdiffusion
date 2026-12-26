import { expect, test } from '@playwright/test'

import { cardKey, movedChip, piecesIn, segments, settle, unwritten, untouched, withoutRandom, type CardWords, type Settling } from '../src/lib/pieces'
import type { CardRef, LoraChip, SheetRequest } from '../src/types'

/* The words the styles and LoRAs write into the prompt (lib/pieces.ts): plain functions, no page. */

const card = (name: string): CardRef => ({ source: 'pack.csv', name })
const BOOK: Record<string, CardWords> = {
  coat: { prompt: 'red coat, gold buttons', negative: 'blurry, bad hands' },
  rain: { prompt: 'rain, wet street', negative: 'blurry, sun' },
  hall: { prompt: 'red coat, ballroom', negative: '' },
  frame: { prompt: 'oil painting of {prompt}, thick paint', negative: '' },
  twice: { prompt: '{prompt} and again {prompt}', negative: '' },
  tale: { prompt: 'A quiet street after the rain, with lamps in the windows.', negative: '' },
  none: { prompt: '', negative: 'text' },
}
const TRIGGERS: Record<string, string[]> = { inky: ['ink style', 'wash'] }
const lora = (name: string, weight = 1, triggers: string[] = []): LoraChip => ({ name, weight, text: '', triggers })

const newEnv = (): Settling => ({ words: new Map(), triggers: (name) => TRIGGERS[name.toLowerCase()] ?? [], nameOf: (name) => name, gone: [], typed: new Set() })
type Req = SheetRequest

/** A form with the words of every style at hand. */
function form(prompt = '', negative = '') {
  const env = newEnv()
  let now = settle<Req>(null, { prompt, negative, cards: [], loras: [], refs: [] } as unknown as Req, env)
  const go = (next: Req) => {
    for (const one of next.cards) if (BOOK[one.name]) env.words.set(cardKey(one), BOOK[one.name])
    now = settle(now, next, env)
    check(now)
    return now
  }
  return {
    env,
    get now() {
      return now
    },
    put: (...names: string[]) => names.map((name) => go({ ...now, cards: [...now.cards, card(name)] })),
    off: (name: string) => go({ ...now, cards: now.cards.filter((one) => one.name !== name) }),
    type: (text: string, side: 'prompt' | 'negative' = 'prompt') => go({ ...now, [side]: text }),
    loras: (loras: LoraChip[]) => go({ ...now, loras }),
    load: (next: Partial<Req>) => go({ ...now, ...next, pieces: undefined }),
    move: (key: string, before: string | null) => go(movedChip(now, key, before)),
    back: (request: Req) => go(request),
    names: () => now.pieces!.order.map((key) => key.replace(/^card:pack\.csv\n/, '')),
  }
}

/** The pieces are in order, do not lie over each other, and are places of the text. */
function check(request: Req) {
  for (const side of ['prompt', 'negative'] as const) {
    let last = 0
    for (const piece of request.pieces![side]) {
      if (piece.from < last || piece.to <= piece.from || piece.to > request[side].length || piece.by.some((key) => !request.pieces!.order.includes(key))) throw new Error(`a piece out of place in the ${side}: ${JSON.stringify(request)}`)
      last = piece.to
    }
  }
  if (!piecesIn(JSON.parse(JSON.stringify(request.pieces)), request)) throw new Error(`pieces that would not be kept: ${JSON.stringify(request)}`)
}

test('[GEN-019] a style writes its tags into both fields, and takes back only what it wrote', () => {
  const made = form('1girl, ', 'lowres')
  made.put('coat', 'rain')
  expect(made.now.prompt).toBe('1girl, red coat, gold buttons, rain, wet street')
  // A tag of two styles stands once.
  expect(made.now.negative).toBe('lowres, blurry, bad hands, sun')
  expect(made.now.cards.every((one) => one.written)).toBe(true)
  made.off('coat')
  expect(made.now.prompt).toBe('1girl, rain, wet street')
  expect(made.now.negative).toBe('lowres, blurry, sun')
  made.off('rain')
  expect([made.now.prompt, made.now.negative]).toEqual(['1girl', 'lowres'])
})

test('[GEN-019] a tag typed by hand is not written twice and stays when the style goes', () => {
  const made = form('1girl, (Red Coat:1.2), BREAK, sky')
  made.put('coat')
  expect(made.now.prompt).toBe('1girl, (Red Coat:1.2), BREAK, sky, gold buttons')
  made.off('coat')
  expect(made.now.prompt).toBe('1girl, (Red Coat:1.2), BREAK, sky')
  // A tag of two styles goes with the last of them.
  made.put('coat', 'hall')
  made.off('coat')
  made.type('sky, red coat, ballroom')
  made.load({ prompt: '', cards: [] })
  made.put('coat', 'hall')
  expect(made.now.prompt).toBe('red coat, gold buttons, ballroom')
  made.off('coat')
  expect(made.now.prompt).toBe('red coat, ballroom')
  made.off('hall')
  expect(made.now.prompt).toBe('')
})

test('[GEN-019] what was changed by hand is the user’s: it stays when its style is taken off', () => {
  const made = form('sky')
  made.put('coat')
  made.type('sky, long red coat, gold buttons')
  made.off('coat')
  expect(made.now.prompt).toBe('sky, long red coat')
  // A weight given by hand changes no words: it goes with the style.
  made.load({ prompt: 'sky', cards: [] })
  made.put('coat')
  made.type('sky, (red coat:1.2), gold buttons, cat')
  made.off('coat')
  expect(made.now.prompt).toBe('sky, cat')
})

test('[GEN-020] words erased take the chip with them, and words pasted back bring it back', () => {
  const made = form('sky')
  made.put('coat', 'rain')
  const whole = made.now
  made.type('sky, red coat, rain, wet street')
  expect(made.names()).toEqual(['coat', 'rain'])
  made.type('sky, rain, wet street')
  expect(made.names()).toEqual(['rain'])
  // Its negative tags go too; the one both have stays.
  expect(made.now.negative).toBe('blurry, sun')
  // Undo gives the text, the chip and its pieces back together.
  made.back({ ...made.now, prompt: whole.prompt, negative: whole.negative, cards: whole.cards, pieces: whole.pieces })
  expect(made.names()).toEqual(['coat', 'rain'])
  made.off('coat')
  expect(made.now.prompt).toBe('sky, rain, wet street')
  // Cut and pasted elsewhere.
  const other = form('sky')
  other.put('coat', 'rain')
  other.type('sky, rain, wet street')
  other.type('red coat, gold buttons, sky, rain, wet street')
  expect(other.names()).toEqual(['coat', 'rain'])
  expect(other.now.negative).toContain('bad hands')
})

test('[GEN-020] all erased leaves nothing; another prompt pasted over it breaks nothing', () => {
  const made = form('sky', 'lowres')
  made.put('coat', 'tale', 'frame')
  made.type('')
  expect(made.now.cards).toEqual([])
  expect(made.names()).toEqual([])
  expect(made.now.negative).toBe('lowres')
  made.put('coat', 'rain')
  made.type('masterpiece, <lora:inky:0.7>, ink style, city, ((unbalanced, {sg:hair}, [a|b], (x')
  expect(made.names()).toEqual(['lora:inky', 'random:{sg:hair}'])
  expect(made.now.loras).toEqual([{ ...lora('inky', 0.7), triggers: ['ink style'] }])
  // A prompt that has the same words as the style keeps the chip.
  made.load({ prompt: '', cards: [], loras: [] })
  made.put('coat')
  made.type('portrait, gold buttons, red coat, night')
  expect(made.names()).toEqual(['coat'])
  made.off('coat')
  expect(made.now.prompt).toBe('portrait, night')
})

test('[GEN-021] a chip moved takes its words along; the user’s words stay where they are', () => {
  const made = form('1girl')
  made.put('coat', 'rain')
  made.type('1girl, (red coat:1.2), gold buttons, MINE, rain, wet street, LAST')
  const [coat, rain] = made.now.pieces!.order
  made.move(rain, coat)
  expect(made.now.prompt).toBe('1girl, rain, wet street, (red coat:1.2), gold buttons, MINE, LAST')
  expect(made.names()).toEqual(['rain', 'coat'])
  expect(made.now.cards.map((one) => one.name)).toEqual(['rain', 'coat'])
  made.move(rain, null)
  expect(made.now.prompt).toBe('1girl, (red coat:1.2), gold buttons, rain, wet street, MINE, LAST')
  // The place of a LoRA is changed as that of a style.
  made.loras([lora('inky', 0.8, ['wash'])])
  expect(made.now.prompt).toBe('1girl, (red coat:1.2), gold buttons, rain, wet street, MINE, LAST, <lora:inky:0.8>, wash')
  made.move('lora:inky', coat)
  expect(made.now.prompt).toBe('1girl, <lora:inky:0.8>, wash, (red coat:1.2), gold buttons, rain, wet street, MINE, LAST')
  made.type(`${made.now.prompt}, {sg:hair}`)
  made.move('random:{sg:hair}', 'lora:inky')
  expect(made.now.prompt.startsWith('1girl, {sg:hair}, <lora:inky:0.8>, wash')).toBe(true)
  expect(withoutRandom(made.now, 'random:{sg:hair}').prompt.startsWith('1girl, <lora:inky:0.8>')).toBe(true)
})

test('[GEN-021] a LoRA: its weight and trigger words are changed in the text, and the text changes the chip', () => {
  const made = form('sky')
  made.loras([lora('inky', 0.8, ['ink style'])])
  expect(made.now.prompt).toBe('sky, <lora:inky:0.8>, ink style')
  made.loras([{ ...made.now.loras![0], weight: 0.65, triggers: ['ink style', 'wash'] }])
  expect(made.now.prompt).toBe('sky, <lora:inky:0.65>, ink style, wash')
  made.type('sky, <lora:inky:1.1>, ink style, wash')
  expect(made.now.loras![0].weight).toBe(1.1)
  made.type('sky, <lora:inky:1.1>, wash')
  expect(made.now.loras![0].triggers).toEqual(['wash'])
  made.loras([])
  expect(made.now.prompt).toBe('sky')
  // Weights over the steps are kept as written.
  made.type('sky, <lora:inky:0@0,1@0.5>')
  expect(made.now.loras![0]).toMatchObject({ weight: null, text: '0@0,1@0.5' })
  expect([...made.env.typed]).toContain('lora:inky')
})

test('[GEN-022] styles around the prompt, of sentences, and one the page cannot write', () => {
  const made = form('a cat')
  made.put('frame')
  expect(made.now.prompt).toBe('oil painting of a cat, thick paint')
  made.type('oil painting of a black cat, thick paint')
  made.off('frame')
  expect(made.now.prompt).toBe('a black cat')
  made.put('tale')
  expect(made.now.prompt).toBe('a black cat, A quiet street after the rain, with lamps in the windows.')
  made.off('tale')
  expect(made.now.prompt).toBe('a black cat')
  // The prompt said twice: the server puts it in when the picture is made.
  made.put('twice')
  expect(made.now.prompt).toBe('a black cat')
  expect(made.now.cards).toEqual([card('twice')])
  made.put('none')
  expect(made.now.negative).toBe('text')
  made.off('none')
  expect(made.now.negative).toBe('')
})

test('[GEN-022] a kept form: the words of its styles are found, not written again; an older one writes them', () => {
  const made = form()
  made.put('coat', 'rain')
  const { prompt, negative } = made.now
  made.load({ prompt, negative, cards: [{ ...card('coat'), written: true }, { ...card('rain'), written: true }] })
  expect([made.now.prompt, made.now.negative]).toEqual([prompt, negative])
  expect(unwritten(made.now)).toMatchObject({ prompt: '', negative: '', cards: [card('coat'), card('rain')] })
  // Before this version styles were no part of the text.
  made.load({ prompt: 'sky', negative: 'lowres', cards: [card('coat')], loras: [lora('inky', 0.5)] })
  expect(made.now.prompt).toContain('red coat, gold buttons')
  expect(made.now.prompt).toContain('<lora:inky:0.5>')
  expect(made.now.negative).toBe('lowres, blurry, bad hands')
  expect(piecesIn({ prompt: [{ from: 0, to: 99, by: ['x'], tags: [] }], negative: [], order: [] }, { prompt: 'a', negative: '' })).toBeUndefined()
  expect(piecesIn('x', { prompt: 'a', negative: '' })).toBeUndefined()
})

test('[GEN-021] whatever is done in whatever order, the pieces hold and the user’s words are not lost', () => {
  let seed = 7
  const random = (most: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * most)
  }
  const names = Object.keys(BOOK)
  for (let round = 0; round < 250; round++) {
    const made = form('mine one, mine two', 'mine neg')
    for (let step = 0; step < 14; step++) {
      const roll = random(8)
      const free = names.filter((name) => !made.now.cards.some((one) => one.name === name))
      if (roll < 3 && free.length) made.put(free[random(free.length)])
      else if (roll === 3 && made.now.cards.length) made.off(made.now.cards[random(made.now.cards.length)].name)
      else if (roll === 4 && made.now.pieces!.order.length > 1) {
        const { order } = made.now.pieces!
        const target = random(order.length + 1)
        const tags = (text: string) => segments(text).map((one) => text.slice(one.from, one.to)).sort()
        const was = made.now.prompt
        made.move(order[random(order.length)], order[target] ?? null)
        // Moving only puts the same tags in another order (styles of sentences and around the prompt aside).
        if (!made.now.cards.some((one) => ['frame', 'tale'].includes(one.name))) expect(tags(made.now.prompt)).toEqual(tags(was))
      } else if (roll === 5) made.loras(made.now.loras?.length ? [] : [lora('inky', 0.8, ['wash'])])
      else if (roll === 6) made.type(`${made.now.prompt}${made.now.prompt ? ', ' : ''}typed ${step}`)
      else if (roll === 7) {
        // Letters struck out anywhere but in the user's words.
        const at = made.now.pieces!.prompt[random(made.now.pieces!.prompt.length || 1)]
        if (at) made.type(made.now.prompt.slice(0, at.from) + made.now.prompt.slice(Math.min(at.to, at.from + 1 + random(9))))
      }
      // By hand: tens of thousands of `expect` take minutes.
      if (!['mine one', 'mine two'].every((own) => made.now.prompt.includes(own)) || !made.now.negative.includes('mine neg'))
        throw new Error(`round ${round}, step ${step}: the user's words are lost: ${made.now.prompt} | ${made.now.negative}`)
      for (const piece of made.now.pieces!.prompt) if (!untouched(made.now.prompt, piece) && !piece.tags.length) throw new Error(`a piece of nothing: ${JSON.stringify(piece)}`)
    }
    for (const one of [...made.now.cards]) made.off(one.name)
    made.loras([])
    expect(made.names()).toEqual([])
  }
})

test('[STYLE-021] a hundred styles: a letter typed is worked out in a few milliseconds', () => {
  const env = newEnv()
  const cards = Array.from({ length: 100 }, (_, index) => card(`many${index}`))
  for (const one of cards) env.words.set(cardKey(one), { prompt: Array.from({ length: 6 }, (_, tag) => `${one.name} tag ${tag}`).join(', '), negative: `${one.name} not` })
  let now = settle<Req>(null, { prompt: 'sky', negative: '', cards, loras: [], refs: [] } as unknown as Req, env)
  expect(now.pieces!.order).toHaveLength(100)
  const took: number[] = []
  for (let letter = 0; letter < 60; letter++) {
    const start = performance.now()
    now = settle(now, { ...now, prompt: `s${now.prompt}` }, env)
    took.push(performance.now() - start)
  }
  took.sort((a, b) => a - b)
  console.log(`a letter among 100 styles: median ${took[30].toFixed(2)} ms, slowest ${took[59].toFixed(2)} ms`)
  expect(took[30]).toBeLessThan(8)
})
