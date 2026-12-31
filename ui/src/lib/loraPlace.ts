import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { firstWeight, loraKey, loraNameOf, madeFor, newChip, overSteps, triggersOf } from '@/lib/loras'
import { settle, type Held, type Settling } from '@/lib/pieces'
import { modelOf, useStore } from '@/store'
import type { LoraChip, VideoOptions } from '@/types'
import { t } from '@/lib/i18n'

/* Whose LoRAs the shelf, the chips and the trigger words speak of: those of the request of Generate, or of
 * the prompt of a video, where the station gives its own. In both the words are what is kept and sent,
 * and the chips are read from them (lib/pieces.ts). */

export interface LoraPlace {
  chips: LoraChip[]
  /** What the model in use is made for, and its name. */
  against: { base: string; line: string }
  model: string
  add: (name: string) => void
  set: (index: number, changes: Partial<LoraChip>) => void
  remove: (index: number) => void
  /** Of a video: what a LoRA is told besides (which half of Wan 2.2 it goes on), and what of its tag a video does not take. */
  film?: { note: (name: string) => string; problem: (chip: LoraChip) => string }
}

export const LoraPlaceContext = createContext<LoraPlace | null>(null)
const NONE: LoraChip[] = []

export function useLoraPlace(): LoraPlace {
  const given = useContext(LoraPlaceContext)
  const chips = useStore((state) => state.request?.loras) ?? NONE
  const options = useStore((state) => state.options)
  const model = useStore(modelOf)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const against = useMemo(() => madeFor(options, model, checkpoints ?? []), [options, model, checkpoints])
  const { addChip: add, setChip: set, removeChip: remove } = useStore.getState()
  return given ?? { chips, against, model, add, set, remove }
}

/** The most a LoRA weighs in a video, either way (video.py MOST_WEIGHT). */
const MOST_WEIGHT = 10

/** The LoRAs a text names that are not here, as they are named there. */
export function lorasGone(words: string): string[] {
  const { options } = useStore.getState()
  const nameOf = loraNameOf(options)
  const here = new Set((options?.loras ?? []).map((name) => name.toLowerCase()))
  return [...new Set([...words.matchAll(/<(?:lora|lyco):([^:>]+)/gi)].map((found) => found[1].trim()))].filter((name) => !here.has(nameOf(name).toLowerCase()))
}

/** Which half of Wan 2.2 14B a LoRA goes on, for the page (video.py lora_halves, lora_places); '' on any other model. */
function halfNote(video: VideoOptions, pair: boolean, chips: LoraChip[], name: string): string {
  if (!pair) return ''
  const about = Object.entries(video.loraHalves ?? {}).find(([one]) => one.toLowerCase() === name.toLowerCase())?.[1]
  if (!about) return t('On both halves of the model: its name does not say high or low noise.')
  const half = `${about.half} noise`
  if (!about.other) return t('On the {0} half alone. The file for the other half is not here: {1}', half, about.missing ?? '')
  if (chips.some((chip) => chip.name.toLowerCase() === about.other!.toLowerCase())) return t('On the {0} half.', half)
  return t('On the {0} half; {1} goes on the other one with the same weight.', half, about.other)
}

/** The LoRAs of a video's prompt: chips over the text, which alone is kept. */
export function useFilmLoras(prompt: string, onPrompt: (text: string) => void, video: VideoOptions | undefined, model: string): LoraPlace & { left: () => void } {
  const entries = useStore((state) => state.models.loras)
  const options = useStore((state) => state.options)
  const env = useRef<Settling>({ words: new Map(), triggers: () => [], nameOf: (name) => name, gone: [], typed: new Set() })
  env.current.triggers = (name) => triggersOf(entries?.find((one) => one.name.toLowerCase() === name.toLowerCase()))
  env.current.nameOf = loraNameOf(options)
  const held = useRef<Held>({ prompt: '', negative: '', cards: [], loras: [], pieces: undefined })
  const [, drawn] = useState(0)
  const change = (next: Partial<Held>) => {
    held.current = settle(held.current, { ...held.current, ...next }, env.current)
    onPrompt(held.current.prompt)
    drawn((was) => was + 1)
  }
  // The text as it is in the form: typed, taken from a video, or put back by Undo.
  if (held.current.prompt !== prompt || !held.current.pieces) held.current = settle(held.current, { ...held.current, prompt }, env.current)
  // The trigger words of the LoRAs have been read: those after a tag are of its chip.
  useEffect(() => {
    held.current = settle(held.current, held.current, env.current, true)
    drawn((was) => was + 1)
  }, [entries, options])

  const chips = held.current.loras ?? NONE
  const now = () => held.current.loras ?? NONE
  const entryOf = (name: string) => entries?.find((one) => one.name.toLowerCase() === name.toLowerCase())
  const chosen = video?.models.find((one) => one.name === model)
  const pair = !!(chosen && video?.families[chosen.family]?.pair)
  return {
    chips,
    against: { base: 'Video', line: chosen?.line ?? '' },
    model,
    add: (name) => {
      if (now().some((chip) => chip.name.toLowerCase() === name.toLowerCase())) return
      const entry = entryOf(name)
      change({ loras: [...now(), newChip(entry?.name ?? name, entry)] })
    },
    set: (index, changes) => now()[index] && change({ loras: now().map((chip, place) => (place === index ? { ...chip, ...changes } : chip)) }),
    remove: (index) => change({ loras: now().filter((_, place) => place !== index) }),
    // A tag typed by hand gets the user's kept trigger words, else the first, once the field is left.
    left: () => {
      const typed = [...env.current.typed]
      env.current.typed.clear()
      const next = now().map((chip) => {
        const entry = entryOf(chip.name)
        return chip.triggers.length || !typed.includes(loraKey(chip.name)) || !entry ? chip : { ...chip, triggers: entry.mine.triggers ?? triggersOf(entry).slice(0, 1) }
      })
      if (next.some((chip, index) => chip !== now()[index])) change({ loras: next })
    },
    film: {
      note: (name) => (video ? halfNote(video, pair, chips, name) : ''),
      problem: (chip) => {
        if (overSteps(chip) || chip.blocks) return t('A video takes one weight for the whole LoRA: a weight over the steps or by block does not work here.')
        const weight = firstWeight(chip)
        return weight === null || Math.abs(weight) > MOST_WEIGHT ? t('Its weight is not a number from -{0} to {0}.', MOST_WEIGHT) : ''
      },
    },
  }
}
