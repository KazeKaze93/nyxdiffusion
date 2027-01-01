import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { Dices, Plus, Shuffle, X } from 'lucide-react'

import { ICON_GHOST, QUIET_LINK } from '@/components/ui/button'
import { categoryName } from '@/lib/category'
import { dragChip } from '@/lib/chipDrag'
import { t } from '@/lib/i18n'
import { light } from '@/lib/litChip'
import { useLoraPlace } from '@/lib/loraPlace'
import { loraKey } from '@/lib/loras'
import { packName } from '@/lib/packName'
import { bare, cardKey, placesOf, SIDES } from '@/lib/pieces'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CardRef, LoraChip } from '@/types'

import { LoraSettings, useLoraChip } from './LoraChips'

/* The styles, LoRAs and random styles of the prompt in one row that wraps, in the order they stand in it. A chip
 * pointed at marks its words in both fields; dragged, it takes them along (lib/chipDrag.ts, lib/pieces.ts). */

/** As many rows as are seen at once; more are scrolled, or shown with a press. */
const HEIGHT = 176
const RING = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

export type TitleOf = (card: CardRef) => { title: string; category: string } | undefined

const NO_KEYS: string[] = []
const listOf = (element: Element) => element.closest<HTMLElement>('[data-chips]')
const bodyOf = (list: HTMLElement | null, key: string | undefined) => (key ? list?.querySelector<HTMLElement>(`[data-chip="${CSS.escape(key)}"] [data-chip-body]`) : null)

function remove(key: string) {
  const { request, setRequest, removeChip, removeRandom } = useStore.getState()
  if (!request) return
  light(null)
  if (key.startsWith('card:')) setRequest({ cards: request.cards.filter((card) => cardKey(card) !== key) })
  else if (key.startsWith('lora:')) removeChip(request.loras?.findIndex((chip) => loraKey(chip.name) === key) ?? -1)
  else removeRandom(key)
}

/** Its first words picked in the field, for changing them there. */
function toWords(key: string) {
  const { request } = useStore.getState()
  for (const side of SIDES) {
    const [first] = request ? placesOf(request, side, key) : []
    const field = document.querySelector<HTMLTextAreaElement>(side === 'prompt' ? '#compose-prompt' : '#compose-negative')
    if (!first || !field) continue
    field.focus()
    field.setSelectionRange(first.from, first.to)
    return
  }
}

/** One chip: what it is, and a × of its own. */
function Shell({ id, kind, name, removeLabel, bad, open, onRemove, children }: { id: string; kind: 'style' | 'lora' | 'random'; name: string; removeLabel: string; bad?: boolean; open?: boolean; onRemove?: () => void; children: ReactNode }) {
  return (
    <li
      data-chip={id}
      {...(kind === 'style' ? { 'data-style-chip': name } : {})}
      onPointerEnter={() => light(id)}
      onPointerLeave={() => light(null)}
      onFocus={() => light(id)}
      onBlur={() => light(null)}
      className={cn(
        'flex h-[26px] max-w-full select-none items-center rounded-[13px] border bg-card text-xs',
        kind === 'random' ? 'border-dashed border-chosen/55 hover:bg-chosen/15' : kind === 'style' ? 'border-chosen/55 hover:bg-chosen/15' : 'border-input hover:bg-accent',
        bad && 'border-destructive',
        open && 'bg-accent',
      )}
    >
      {children}
      <button type="button" tabIndex={-1} aria-label={removeLabel} title={removeLabel} onClick={onRemove ?? (() => remove(id))} className={cn('mr-[3px] flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground', RING)}>
        <X className="size-3" aria-hidden />
      </button>
    </li>
  )
}
const BODY = cn('flex h-full min-w-0 cursor-grab items-center gap-1.5 rounded-l-[13px] pl-2.5 pr-1', RING)
const DRAG_TIP = () => t('Drag to change the order in the prompt, or press Alt+← and Alt+→.')

const StyleChip = memo(function StyleChip({ id, name, source, title, category, tab, waits }: { id: string; name: string; source: string; title: string; category: string; tab: boolean; waits: boolean }) {
  const label = title || cardTitle(name)
  const tip = [`${category ? `${categoryName(category)} · ` : ''}${packName(source)}`, waits ? t('Its words are put in when the picture is made.') : DRAG_TIP()].join('\n')
  return (
    <Shell id={id} kind="style" name={name} removeLabel={t('Remove {0}', label)}>
      <button type="button" data-chip-body tabIndex={tab ? 0 : -1} title={tip} onClick={() => toWords(id)} className={BODY}>
        <span className="truncate">{label}</span>
      </button>
    </Shell>
  )
})

const RandomChip = memo(function RandomChip({ id, token, label, tip, tab }: { id: string; token: string; label: string; tip: string; tab: boolean }) {
  const Icon = /^\{sgd:/i.test(token) ? Shuffle : Dices
  return (
    <Shell id={id} kind="random" name={token} removeLabel={t('Remove the random style {0}', token)}>
      <button type="button" data-chip-body tabIndex={tab ? 0 : -1} title={`${tip}\n${DRAG_TIP()}`} aria-label={t('random: {0}', label)} onClick={() => toWords(id)} className={BODY}>
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{label}</span>
      </button>
    </Shell>
  )
})

const LoraTile = memo(function LoraTile({ id, chip, index, tab }: { id: string; chip: LoraChip; index: number; tab: boolean }) {
  const { shown, problem } = useLoraChip(chip)
  const { film, remove: removeAt } = useLoraPlace()
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Shell id={id} kind="lora" name={chip.name} removeLabel={t('Remove {0}', chip.name)} bad={!!problem} open={open} onRemove={film && (() => removeAt(index))}>
        <Popover.Trigger data-chip-body tabIndex={tab ? 0 : -1} aria-label={t('{0} {1}: its weight and trigger words', chip.name, shown)} title={film ? problem || [t('Weight and trigger words'), film.note(chip.name)].filter(Boolean).join('\n') : `${problem || t('Weight and trigger words')}\n${DRAG_TIP()}`} className={BODY}>
          <span className="shrink-0 text-muted-foreground">LoRA</span>
          <span className="truncate">{chip.name}</span>
          <span className="shrink-0 tabular-nums">{shown}</span>
        </Popover.Trigger>
      </Shell>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label={t('{0}: its weight and trigger words', chip.name)}
          onKeyDown={(event) => event.stopPropagation()}
          className="z-50 w-[328px] max-w-[calc(100vw-32px)] rounded-lg border bg-card p-3 text-left shadow-lg outline-none"
        >
          <LoraSettings chip={chip} index={index} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
})

/** The LoRAs of a video's prompt, under it. What a half without its other file goes on is said in sight. */
export function FilmLoras({ onChoose, choosing }: { onChoose: () => void; choosing: boolean }) {
  const { chips, film } = useLoraPlace()
  useEffect(() => void useStore.getState().readModels('loras').catch(() => undefined), [])
  const halves = useStore((state) => state.options?.video?.loraHalves)
  const alone = chips.filter((chip) => film?.note(chip.name) && Object.entries(halves ?? {}).some(([name, about]) => name.toLowerCase() === chip.name.toLowerCase() && about.missing))
  return (
    <section aria-label={t('LoRAs')} className="-mt-1.5 flex flex-col gap-1.5">
      <div className="flex min-h-7 items-center">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t('LoRAs')}{chips.length > 0 && <span className="ml-1 tabular-nums">{chips.length}</span>}</span>
        <button type="button" aria-label={t('Choose LoRAs')} title={t('Choose LoRAs')} aria-pressed={choosing} onClick={onChoose} className={cn('flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground active:bg-selected aria-pressed:bg-selected aria-pressed:text-foreground', RING)}>
          <Plus className="size-3" aria-hidden />
          {t('LoRAs')}
        </button>
      </div>
      {chips.length > 0 && (
        <ul aria-label={t('LoRAs')} className="flex flex-wrap gap-1.5">
          {chips.map((chip, index) => <LoraTile key={loraKey(chip.name)} id={loraKey(chip.name)} chip={chip} index={index} tab />)}
        </ul>
      )}
      {alone.map((chip) => <p key={chip.name} role="status" className="text-xs leading-snug text-warning [overflow-wrap:anywhere]">{chip.name}: {film!.note(chip.name)}</p>)}
    </section>
  )
}

/** The block `Styles and LoRAs`. `titleOf`: a style's title and category, once they are known; `randomOf`: what a
 * token is called and what it draws from. */
export function ChipsBlock({ titleOf, randomOf, onStyles, onLoras, children }: { titleOf: TitleOf; randomOf: (token: string) => { label: string; tip: string }; onStyles: () => void; onLoras: () => void; children?: ReactNode }) {
  const order = useStore((state) => state.request?.pieces?.order) ?? NO_KEYS
  const cards = useStore((state) => state.request?.cards)
  const loras = useStore((state) => state.request?.loras)
  // The LoRAs and checkpoints are read once: the chips need their trigger words, notes and families.
  useEffect(() => {
    const { readModels } = useStore.getState()
    void readModels('loras').catch(() => undefined)
    void readModels('checkpoints').catch(() => undefined)
    return () => light(null)
  }, [])
  const byKey = useMemo(() => new Map((cards ?? []).map((card) => [cardKey(card), card])), [cards])
  const loraAt = useMemo(() => new Map((loras ?? []).map((chip, index) => [loraKey(chip.name), index])), [loras])
  // A style whose words are not read yet, or that the server alone can put in, stands last and is not moved.
  const waiting = useMemo(() => [...byKey.keys()].filter((key) => !order.includes(key)), [byKey, order])
  const keys = useMemo(() => [...order, ...waiting], [order, waiting])

  const list = useRef<HTMLUListElement>(null)
  const line = useRef<HTMLLIElement>(null)
  const [stop, setStop] = useState('')
  const [all, setAll] = useState(false)
  const [tall, setTall] = useState(false)
  const count = keys.length
  useLayoutEffect(() => {
    const box = list.current
    if (!box) return setTall(false)
    const measure = () => setTall(box.scrollHeight > HEIGHT + 2)
    measure()
    const size = new ResizeObserver(measure)
    size.observe(box)
    return () => size.disconnect()
  }, [count])
  const tab = keys.includes(stop) ? stop : keys[0]

  /** The chip stays under the fingers after a move or a removal. */
  const focus = (key: string | undefined) => {
    if (!key) return
    setStop(key)
    requestAnimationFrame(() => {
      const body = bodyOf(list.current, key)
      body?.focus()
      body?.scrollIntoView({ block: 'nearest' })
    })
  }
  const move = (key: string, before: string | null) => useStore.getState().moveChip(key, before)
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.closest('[data-chip-body]')) return
    const key = event.target.closest<HTMLElement>('[data-chip]')!.dataset.chip!
    const at = keys.indexOf(key)
    const side = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 0
    if ((event.ctrlKey || event.metaKey) && (event.code === 'KeyZ' || event.code === 'KeyY')) {
      const { undoWords, redoWords } = useStore.getState()
      if (event.code === 'KeyY' || event.shiftKey) redoWords()
      else undoWords()
      focus(useStore.getState().request?.pieces?.order.includes(key) ? key : (useStore.getState().request?.pieces?.order[Math.min(at, order.length - 1)] ?? undefined))
    } else if (event.ctrlKey || event.metaKey || event.shiftKey) return
    else if (event.altKey && side) {
      if (order.includes(key)) {
        const place = order.indexOf(key)
        if (side < 0 && place > 0) move(key, order[place - 1])
        if (side > 0 && place < order.length - 1) move(key, order[place + 2] ?? null)
        focus(key)
      }
    } else if (event.altKey) return
    else if (side) focus(keys[Math.min(count - 1, Math.max(0, at + side))])
    else if (event.key === 'Home' || event.key === 'End') focus(keys[event.key === 'Home' ? 0 : count - 1])
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      remove(key)
      focus(keys[at + 1] ?? keys[at - 1])
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
  const onPointerDown = (event: ReactPointerEvent<HTMLUListElement>) => {
    const chip = (event.target as Element).closest<HTMLElement>('[data-chip]')
    if (!chip || !(event.target as Element).closest('[data-chip-body]') || !order.includes(chip.dataset.chip!) || !line.current || order.length < 2) return
    dragChip(event.nativeEvent, listOf(chip)!, line.current, move)
  }

  return (
    <section aria-label={t('Styles and LoRAs')} className="flex flex-col gap-1.5">
      <div className="flex min-h-7 items-center">
        <h3 className="flex min-w-0 flex-1 text-sm font-medium" title={t('Styles and LoRAs')}>
          <span className="truncate">{t('Styles and LoRAs')}</span>
          <span className="ml-1 shrink-0 font-normal tabular-nums text-muted-foreground">{count}</span>
        </h3>
        {([[t('Choose styles'), t('Styles'), onStyles], [t('Choose LoRAs'), t('LoRAs'), onLoras]] as const).map(([label, short, go]) => (
          <button key={label} type="button" aria-label={label} title={label} onClick={go} className={cn('flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground active:bg-selected', RING)}>
            <Plus className="size-3" aria-hidden />
            {short}
          </button>
        ))}
        {count > 0 && (
          <button
            type="button"
            aria-label={t('Remove all styles and LoRAs')}
            title={t('Remove all styles and LoRAs')}
            className={ICON_GHOST}
            onClick={() => {
              const { request, setRequest } = useStore.getState()
              light(null)
              if (request) setRequest(bare(request))
            }}
          >
            <X aria-hidden />
          </button>
        )}
      </div>
      {count > 0 && (
        <ul
          ref={list}
          data-chips
          aria-label={t('Styles and LoRAs, in prompt order')}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onFocus={(event) => setStop((event.target as Element).closest<HTMLElement>('[data-chip]')?.dataset.chip ?? stop)}
          className="scroll-thin relative flex flex-wrap gap-1.5 overflow-y-auto overflow-x-hidden"
          style={{ maxHeight: all ? undefined : HEIGHT }}
        >
          {keys.map((key) => {
            const card = byKey.get(key)
            if (card) {
              const known = titleOf(card)
              return <StyleChip key={key} id={key} name={card.name} source={card.source} title={known?.title ?? ''} category={known?.category ?? ''} tab={key === tab} waits={!card.written} />
            }
            const index = loraAt.get(key)
            if (index !== undefined) return <LoraTile key={key} id={key} chip={loras![index]} index={index} tab={key === tab} />
            const token = key.replace(/^random:-?/, '').replace(/#\d+$/, '')
            const { label, tip } = randomOf(token)
            return <RandomChip key={key} id={key} token={token} label={label} tip={tip} tab={key === tab} />
          })}
          <li ref={line} aria-hidden data-insert className="pointer-events-none invisible absolute left-0 top-0 z-10 w-0.5 rounded-full bg-chosen" />
        </ul>
      )}
      {tall && (
        <button type="button" className={cn(QUIET_LINK, 'self-start rounded')} onClick={() => setAll(!all)}>
          {all ? t('Show fewer') : t('Show all {0}', count)}
        </button>
      )}
      {children}
    </section>
  )
}
