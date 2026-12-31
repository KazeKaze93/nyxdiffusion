import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { familyOf } from '../assetStyles'
import { bodyOf, type Box } from '../geometry'
import { areaOf, numberIn } from '../objects'
import { textOf, useStore } from '../store'
import type { Region, Slot } from '../types'
import { MarksBar } from './MarksBar'
import { t } from '@/lib/i18n'

/** An object's text as it stands: what is being typed, else what it has. */
const useText = (key: string) => useStore((state) => (state.draft?.key === key ? state.draft.text : textOf(state, key)))

/** The field an object's text is typed in now: the one in use, on the picture or in the panel. */
function fieldOf(key: string, own: HTMLTextAreaElement | null) {
  const active = document.activeElement
  return active instanceof HTMLTextAreaElement && active.dataset.letterText === key ? active : own
}

/** Enter takes the text and Shift+Enter starts a new line. A form is lines, so there Enter is
 * one; Ctrl+Enter takes the text anywhere. */
function keys(event: KeyboardEvent<HTMLTextAreaElement>, lines: boolean) {
  event.stopPropagation()
  if (event.key === 'Escape' || (event.key === 'Enter' && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey || (!lines && !event.shiftKey)))) {
    event.preventDefault()
    event.currentTarget.blur()
  }
}

const regionIn = (slot: Slot | null, key: string) => slot?.regions.find((region) => region.id === areaOf(key))

/** The text of an object in its row of the table. Typing in it picks the object. */
export function RowText({ id, sort, chosen, dim, autoFocus }: { id: string; sort: string; chosen: boolean; dim?: boolean; autoFocus?: boolean }) {
  const text = useText(id)
  const lines = useStore((state) => regionIn(state.slots[state.source], id)?.kind === 'card')
  const pressed = useRef(false)
  const { type, take, choose } = useStore.getState()
  const pick = () => {
    if (!chosen) choose(id)
  }
  return (
    <textarea
      autoFocus={autoFocus}
      data-letter-text={id}
      data-letter-row
      aria-label={chosen ? t('Text') : t('{0}: text', sort)}
      title={lines ? t('Ctrl+Enter: done') : t('Enter: done · Shift+Enter: new line')}
      value={text}
      rows={Math.min(6, text.split('\n').length)}
      spellCheck={false}
      placeholder={t('No text')}
      onPointerDown={() => (pressed.current = true)}
      // A press picks when it is over: the settings that unfold must not move the row under the pointer.
      onFocus={() => !pressed.current && pick()}
      onClick={() => {
        pressed.current = false
        pick()
      }}
      onChange={(event) => {
        pick()
        type(id, event.target.value)
      }}
      onBlur={() => {
        pressed.current = false
        take()
      }}
      onKeyDown={(event) => keys(event, lines)}
      className={`block min-h-7 min-w-0 flex-1 resize-none overflow-y-auto rounded border border-cl-border bg-cl-raised px-2 py-1 text-sm leading-[18px] [field-sizing:content] placeholder:text-placeholder hover:border-cl-muted ${dim ? 'text-cl-muted' : 'text-cl-text'}`}
    />
  )
}

/** The marks and the emphasis for the text of the picked object. */
export function TextMarks({ id }: { id: string }) {
  const text = useText(id)
  const row = () => document.querySelector<HTMLTextAreaElement>(`textarea[data-letter-row][data-letter-text="${CSS.escape(id)}"]`)
  return <MarksBar alone label={t('Text')} target={() => fieldOf(id, row())} value={text} onChange={(next) => useStore.getState().type(id, next)} />
}

/** What a bubble's letters stand on while they are typed: the colours it will be drawn in. */
function coloursOf(region: Region | undefined, key: string): { background: string; color: string } {
  const fills: Partial<Record<Region['fill'], [string, string]>> = { light: ['#fafafa', '#000'], dark: ['#0e0e12', '#fff'], black: ['#000', '#fff'], gray: ['#e6e6ea', '#000'], blue: ['#2f7cf6', '#fff'], soft: ['#6e6e6e', '#fff'] }
  const usual = region ? fills[region.fill] : key.startsWith('bubble:') ? fills.light : undefined
  const [background, color] = usual ?? ['rgb(0 0 0 / 0.6)', '#fff']
  return { background: region?.body ?? background, color: region?.ink ?? color }
}

/** An object's text typed on the picture, where it stands and in its own font. */
export function Typing({ id, slot, scale, place }: { id: string; slot: Slot; scale: number; place: { box: Box; angle: number } | null }) {
  const text = useText(id)
  const options = useStore((state) => state.options)
  const settings = useStore((state) => state.settings)
  const field = useRef<HTMLTextAreaElement>(null)
  const region = regionIn(slot, id)
  const lines = region?.kind === 'card'
  const at = region ? bodyOf(region) : place
  const { type, commit } = useStore.getState()
  // As high as its text, so that it stands in the middle of the bubble.
  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  })
  useEffect(() => {
    const element = field.current
    element?.focus()
    element?.select()
  }, [])
  useEffect(() => {
    // Nowhere to type: it has no place on the picture yet.
    if (!at) commit()
  })
  if (!at) return null
  const { box, angle } = at
  const wide = Math.max(96, (box[2] - box[0]) * scale)
  const tall = Math.max(36, (box[3] - box[1]) * scale)
  const item = slot.items.find((entry) => (region ? entry.id === `region:${region.id}` : numberIn(id, 'bubble') >= 0 ? entry.kind === 'bubble' && entry.bubble === numberIn(id, 'bubble') : entry.id === id))
  const size = Math.max(12, Math.min(tall * 0.5, item ? item.size * scale : tall * 0.22))
  const sound = id.startsWith('sfx:') || region?.kind === 'sfx'
  const font = region?.font || String((sound ? settings.sfx_font : id === 'caption' && settings.caption_font !== options?.sameFont ? settings.caption_font : '') || settings.font || '')
  const { background, color } = coloursOf(region, id)
  return (
    <div
      className="absolute z-30 flex items-center justify-center rounded-[12px] ring-2 ring-cl-accent"
      style={{ left: ((box[0] + box[2]) / 2) * scale, top: ((box[1] + box[3]) / 2) * scale, width: wide, minHeight: tall, transform: `translate(-50%, -50%) rotate(${angle}deg)`, background, color }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <textarea
        ref={field}
        data-letter-text={id}
        aria-label={t('Text on the picture')}
        value={text}
        rows={1}
        spellCheck={false}
        placeholder={lines ? t('Header, then one LABEL: value per line') : t('Type here')}
        onChange={(event) => type(id, event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => keys(event, lines)}
        className={`block w-full resize-none overflow-hidden bg-transparent px-3 py-1 text-center outline-none ${settings.uppercase && !lines ? 'uppercase placeholder:normal-case' : ''}`}
        style={{ fontFamily: familyOf(options, font), fontSize: size, lineHeight: 1.15 }}
      />
    </div>
  )
}
