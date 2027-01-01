import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type TextareaHTMLAttributes } from 'react'

import { api } from '@/api'
import { LitWords } from '@/components/LitWords'
import { LoraPlaceContext } from '@/lib/loraPlace'
import { isAnima, triggersOf } from '@/lib/loras'
import { packName } from '@/lib/packName'
import type { Side } from '@/lib/pieces'
import { artistsOf, bareArtists, matching, pieceAt, putIn, spliced, tagSettings, takeOut, type ListedTag, type Suggestion } from '@/lib/suggest'
import { cn } from '@/lib/utils'
import { isSentences } from '@/lib/words'
import { modelOf, useStore } from '@/store'
import { t } from '@/lib/i18n'

/** The tag list, asked for once per page, the first time a words field is typed in. */
let listed: Promise<ListedTag[]> | null = null
const tagList = () => {
  listed ??= api
    .tagList()
    .then((made) => made.tags)
    .catch(() => {
      listed = null
      return []
    })
  return listed
}

/** Ask for the list again the next time (it was fetched anew). */
export const forgetTagList = () => {
  listed = null
}

/** The artists of the list, counted out once for each list. */
let known: { tags: ListedTag[]; artists: Set<string> } | null = null
const artistList = async () => {
  const tags = await tagList()
  if (known?.tags !== tags) known = { tags, artists: artistsOf(tags) }
  return known.artists
}
/** So long after the last letter the words are looked through for artists without their @. */
const REST_MS = 500

/** Anima reads an artist as `@name`: those the words name without it are said, never written over. */
function ArtistsNote({ text }: { text: string }) {
  const [bare, setBare] = useState<string[]>([])
  useEffect(() => {
    let gone = false
    const look = window.setTimeout(() => void (text.trim() ? artistList() : Promise.resolve(new Set<string>())).then((artists) => gone || setBare(bareArtists(text, artists))), REST_MS)
    return () => {
      gone = true
      window.clearTimeout(look)
    }
  }, [text])
  if (!bare.length) return null
  return <p data-bare-artists className="mt-1 break-words text-xs leading-snug text-muted-foreground">{t('Anima follows an artist only with @ before the name, such as @{0}. Without it here: {1}.', bare[0], bare.join(', '))}</p>
}

const CARDS = 3
/** Styles that go above other suggestions are waited for this long, so that the list does not move under the pointer. */
const WAIT_MS = 400

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string
  onChange: (text: string) => void
  /** Offer cards by their names too, chosen into the request rather than written. */
  cards?: boolean
  /** Which of the request's texts this is: the words of a chip are marked in it, and Ctrl+Z takes the chips back with the text. */
  side?: Side
  /** The model these words go to, where it is not the one of Generate; null for one that is no picture model of ours. */
  model?: string | null
  /** The textarea itself, for a caller that keeps it. */
  areaRef?: (element: HTMLTextAreaElement | null) => void
}

/** The words and chips taken back a step (or made again), the caret where the text changed. */
function stepWords(again: boolean, side: Side, box: HTMLTextAreaElement) {
  const { request, undoWords, redoWords } = useStore.getState()
  const was = request?.[side] ?? ''
  if (!(again ? redoWords() : undoWords())) return
  const now = useStore.getState().request?.[side] ?? ''
  if (now === was) return
  let tail = 0
  while (tail < Math.min(was.length, now.length) && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++
  requestAnimationFrame(() => box.setSelectionRange(now.length - tail, now.length - tail))
}

/** A words field that offers booru tags while a tag is typed: the tagger's list and the data
 * folder's lists, the trigger words of the LoRAs chosen, and (with `cards`) card names. Up and
 * Down move, Enter or Tab take one, Escape closes. Words written as sentences are left alone
 * unless Ctrl+Space asks for tags. */
export function WordsField({ value, onChange, cards = false, side, model, areaRef, className, onKeyDown, onBlur, ...rest }: Props) {
  const area = useRef<HTMLTextAreaElement>(null)
  const place = useContext(LoraPlaceContext)
  const anima = useStore((state) => model !== null && isAnima(state.options, model || modelOf(state)))
  const [shown, setShown] = useState<Suggestion[]>([])
  const [at, setAt] = useState(0)
  const asked = useRef(0)
  // Asked for with Ctrl+Space in sentences: the piece is the word being typed.
  const wordOnly = useRef(false)

  const close = () => {
    asked.current += 1
    setShown([])
    setAt(0)
  }

  const offer = async (text: string, caret: number, forced = false) => {
    const sentences = isSentences(text)
    const asSet = tagSettings()
    const piece = pieceAt(text, caret, forced && sentences, asSet.least)
    const ask = ++asked.current
    wordOnly.current = forced && sentences
    if (!piece || (!forced && sentences)) return setShown([])
    const typed = piece.typed.toLowerCase()
    const state = useStore.getState()
    const triggers: Suggestion[] = []
    for (const chip of place?.chips ?? state.request?.loras ?? []) {
      const entry = state.models.loras?.find((one) => one.name.toLowerCase() === chip.name.toLowerCase())
      for (const word of triggersOf(entry)) {
        if (word.toLowerCase().includes(typed) && !triggers.some((one) => one.text === word))
          triggers.push({ text: word, note: `${chip.name}`, kind: 'trigger' })
      }
    }
    const tags = matching(await tagList(), piece.typed, asSet, anima)
    if (ask !== asked.current) return
    const inOrder = (styles: Suggestion[]) => asSet.order.flatMap((kind) => (kind === 'trigger' ? triggers.slice(0, 3) : kind === 'tag' ? tags : styles))
    const here = inOrder([])
    const lookFor = async (): Promise<Suggestion[]> => {
      if (!cards || typed.length <= asSet.least) return []
      try {
        // By their names alone: among all that speak of it, one named so may be pages away.
        const made = await api.findCards('', '', piece.typed, 0, false, {}, true)
        // From the beginning of a word of the name.
        const named = (card: { title: string; name: string }) =>
          ` ${(card.title || card.name).toLowerCase().replace(/[_\s]+/g, ' ')}`.includes(` ${typed.replace(/[_\s]+/g, ' ')}`)
        return made.cards
          .filter(named)
          .slice(0, CARDS)
          .map((card) => ({
            text: card.title || card.name, // The same name can be in several packs: the pack tells them apart.
            note: t('style · {0} · {1}', card.category, packName(card.source)),
            kind: 'card',
            card: { source: card.source, name: card.name },
          }))
      } catch {
        return []
      }
    }
    const coming = lookFor()
    // At once; the styles, which the server looks for, stand under the rest and change none of their
    // places. Where they go above something, they are waited for, but not for long.
    const last = asSet.order[2] === 'card'
    const early = last ? null : await Promise.race([coming, new Promise<null>((done) => window.setTimeout(() => done(null), WAIT_MS))])
    if (ask !== asked.current) return
    setShown(early ? inOrder(early) : here)
    setAt(0)
    if (early) return
    const found = await coming
    if (ask === asked.current && found.length) setShown([...here, ...found])
  }

  const take = (suggestion: Suggestion) => {
    const box = area.current
    if (!box) return
    const asSet = tagSettings()
    const piece = pieceAt(value, box.selectionStart, wordOnly.current, asSet.least)
    close()
    if (!piece) return
    const made = suggestion.card ? takeOut(value, piece) : wordOnly.current ? spliced(value, piece, suggestion.text) : putIn(value, piece, suggestion.text, asSet.comma)
    box.focus()
    put.current = made
    // The name goes first, then the style writes its own words.
    onChange(made.text)
    if (suggestion.card)
      useStore.getState().toggleCard({
        source: suggestion.card.source,
        name: suggestion.card.name,
        add: true,
      })
  }
  // The caret goes with the words, before anything more is typed: a frame later it would jump
  // into what was written since.
  const put = useRef<{ text: string; caret: number } | null>(null)
  useLayoutEffect(() => {
    const made = put.current
    put.current = null
    if (made && made.text === value) area.current?.setSelectionRange(made.caret, made.caret)
  }, [value])

  useEffect(() => () => void (asked.current += 1), [])

  // A long list scrolls after the one chosen with the arrows.
  const list = useRef<HTMLUListElement>(null)
  const listed = useId()
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' })
  }, [at])

  return (
    <div>
    <div className="relative">
      <textarea
        {...rest}
        ref={(element) => {
          area.current = element
          areaRef?.(element)
        }}
        value={value}
        className={className}
        aria-autocomplete="list"
        aria-expanded={shown.length > 0}
        aria-controls={shown.length ? listed : undefined}
        aria-activedescendant={shown.length ? `${listed}-${at}` : undefined}
        onChange={(event) => {
          onChange(event.target.value)
          void offer(event.target.value, event.target.selectionStart)
        }}
        onKeyDown={(event) => {
          if (event.key === ' ' && event.ctrlKey) {
            event.preventDefault()
            void offer(value, event.currentTarget.selectionStart, true)
            return
          }
          if (side && (event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'KeyZ' || event.code === 'KeyY')) {
            event.preventDefault()
            event.stopPropagation()
            close()
            stepWords(event.code === 'KeyY' || event.shiftKey, side, event.currentTarget)
            return
          }
          // The caret goes elsewhere: what was offered was for the piece it stood in.
          if (shown.length && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) close()
          else if (shown.length && !event.nativeEvent.isComposing) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setAt((at + step + shown.length) % shown.length)
              return
            }
            // With another key held it is not for the list: Ctrl+Enter generates, Shift+Tab goes back.
            const held = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
            if (held && (event.key === 'Enter' || event.key === 'Tab')) close()
            else if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              take(shown[at])
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              close()
              return
            }
          }
          onKeyDown?.(event)
        }}
        onMouseDown={close}
        onBlur={(event) => {
          close()
          onBlur?.(event)
        }}
      />
      {side && <LitWords side={side} area={area} />}
      {shown.length > 0 && (
        <ul
          ref={list}
          id={listed}
          role="listbox"
          aria-label={t('Tags to put in')}
          className="absolute inset-x-0 top-full z-40 mt-1 max-h-64 overflow-y-auto rounded-md border bg-popover py-1 text-xs text-popover-foreground shadow-lg"
        >
          {shown.map((suggestion, index) => (
            <li
              key={`${suggestion.kind}:${suggestion.text}:${index}`}
              id={`${listed}-${index}`}
              role="option"
              aria-selected={index === at}
              // Taken on the press, before the field loses its focus and closes the list.
              onMouseDown={(event) => {
                event.preventDefault()
                take(suggestion)
              }}
              onMouseEnter={() => setAt(index)}
              className={cn('flex cursor-pointer items-baseline justify-between gap-3 px-2 py-1', index === at && 'bg-accent text-accent-foreground')}
            >
              <span className="truncate">{suggestion.text}</span>
              <span className="shrink-0 text-2xs text-muted-foreground">
                {suggestion.kind === 'trigger' ? t('trigger · {0}', suggestion.note) : suggestion.note}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
    {anima && <ArtistsNote text={value} />}
    </div>
  )
}
