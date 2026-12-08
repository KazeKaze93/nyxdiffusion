import { useEffect, useMemo, useState } from 'react'
import { Dialog, Popover } from 'radix-ui'
import { Loader2 } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { DISABLED } from '@/components/Shell'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Card, CardPictureSettings, CardRef, Job, MadeWith } from '@/types'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'
const FIELD = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const ITEM =
  'flex w-full items-baseline gap-2 rounded px-2 py-1.5 text-left text-[13px] outline-none hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50'
const LONG_RUN = 200

const same = (a: CardRef, b: CardRef) => a.source === b.source && a.name === b.name

/** A day as `8 Dec`. */
const day = (iso?: string) => {
  const date = iso ? new Date(iso) : null
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''
}

const shortModel = (name: string) =>
  name
    .replace(/\s*\[[0-9a-f]+\]$/, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.(safetensors|ckpt)$/, '') ?? ''

/** Where the picture a card shows is from, in words. `full` adds how a made one was made. */
export function pictureFrom(card: Card, full = false) {
  if (card.picture === 'stylegrid') return 'Style Grid’s picture'
  if (card.picture === 'chosen') return `chosen from a picture of ${day(card.pictureAt)}`
  if (card.picture === 'made') {
    const how = full
      ? [card.pictureModel && shortModel(card.pictureModel), card.pictureSeed !== undefined && `seed ${card.pictureSeed}`, 'the base words of then']
          .filter(Boolean)
          .join(', ')
      : ''
    return `made for it, ${day(card.pictureAt)}${how ? `, ${how}` : ''}`
  }
  return 'no picture'
}

export const ordinal = (n: number) => {
  const tens = n % 100
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'
  return `${n}${suffix}`
}

/** A time in seconds, said roughly. */
export const roughly = (seconds: number) => {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** The run of card pictures waiting or going on, if any. */
export const useCardRun = () =>
  useStore((state) => state.jobs.find((job) => job.kind === 'card_pictures' && (job.state === 'running' || job.state === 'waiting')) ?? null)

/** What a tile says while a run has it: `Making…` for the one being made, `Waiting · 2nd` for those to come. */
export function runPlace(job: Job | null, card: CardRef): { making: boolean; waiting: string } | null {
  if (!job?.cards) return null
  const index = job.cards.findIndex((entry) => same(entry, card))
  if (index < 0) return null
  const at = job.state === 'running' ? job.done : 0
  if (index < at) return null
  if (index === at && job.state === 'running') return { making: true, waiting: '' }
  return { making: false, waiting: `Waiting · ${ordinal(index - at + 1)}` }
}

/** The page's tiles read their pictures again after any change made here or in the large view. */
export const picturesChanged = () => useStore.setState((state) => ({ cardPictureStamp: state.cardPictureStamp + 1 }))

/** A notice of a change to a card's picture, with Undo. */
function noticeWithUndo(notice: string) {
  const run = () => {
    void api
      .undoPicture()
      .then(() => {
        useStore.setState({ notice: '', noticeUndo: null })
        picturesChanged()
      })
      .catch((error: Error) => useStore.setState({ error: error.message }))
  }
  useStore.setState({ error: '', notice, noticeUndo: { notice, run } })
}

/** Use a library picture as a card's own picture. */
export async function chooseCardPicture(card: CardRef, picture: string, title: string) {
  try {
    await api.choosePicture(card, picture)
    picturesChanged()
    noticeWithUndo(`This picture is ${title}’s picture now.`)
  } catch (error) {
    useStore.setState({ error: (error as Error).message })
  }
}

const fail = (error: unknown) => useStore.setState({ error: error instanceof Error ? error.message : String(error) })

/** Start a run of card pictures with the request's model and sampling. */
async function startRun(cards: CardRef[], base: string, negative: string, seed: number, category: string) {
  const request = useStore.getState().request
  if (!request) return
  try {
    const { job } = await api.makePictures({ cards, base, negative, seed, category, request })
    useStore.setState((state) => ({ error: '', jobs: [...state.jobs.filter((entry) => entry.id !== job.id), job] }))
    useStore.getState().watchJobs()
  } catch (error) {
    fail(error)
  }
}

const newSeed = () => Math.floor(Math.random() * 2 ** 31)

/** The card's menu, beside its tile (`anchor`): make, choose, Style Grid's, remove. */
export function CardMenu({
  card,
  anchor,
  onClose,
  onMake,
}: {
  card: Card | null
  anchor: DOMRect | null
  onClose: () => void
  /** Make its picture with the dialog first (no base words kept yet). */
  onMake: (card: Card) => void
}) {
  const [count, setCount] = useState<number | null>(null)
  // Seconds one picture took last; 0 when not known.
  const [each, setEach] = useState(0)
  const [choosing, setChoosing] = useState<Card | null>(null)
  useEffect(() => {
    setCount(null)
    if (!card) return
    let live = true
    api
      .madeWith(card)
      .then((answer) => live && setCount(answer.pictures.length))
      .catch(() => live && setCount(0))
    api
      .pictureSettings(useStore.getState().request?.model ?? '')
      .then((answer) => live && setEach(answer.each))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [card])
  const time = each > 0 ? `about ${roughly(each)}` : ''
  const shows = card?.picture ?? ''

  const make = async () => {
    if (!card) return
    onClose()
    try {
      const settings = await api.pictureSettings(useStore.getState().request?.model ?? '')
      if (!settings.kept) return onMake(card)
      await startRun([card], settings.base, settings.negative, newSeed(), card.title)
    } catch (error) {
      fail(error)
    }
  }
  const useStyleGrid = async () => {
    if (!card) return
    onClose()
    try {
      await api.useStyleGridPicture(card)
      picturesChanged()
      noticeWithUndo(`${card.title} shows Style Grid’s picture now.`)
    } catch (error) {
      fail(error)
    }
  }
  const remove = async () => {
    if (!card) return
    onClose()
    try {
      await api.removePicture(card)
      picturesChanged()
      noticeWithUndo(`Removed the picture of ${card.title}.`)
    } catch (error) {
      fail(error)
    }
  }

  return (
    <>
      <Popover.Root open={!!card && !!anchor} onOpenChange={(open) => !open && onClose()}>
        {anchor && <Popover.Anchor virtualRef={{ current: { getBoundingClientRect: () => anchor } }} />}
        <Popover.Portal>
          <Popover.Content
            side="right"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="z-50 flex w-[290px] flex-col gap-0.5 rounded-lg border bg-card p-1.5 shadow-lg outline-none"
          >
            {card && (
              <div role="menu" aria-label={`The picture of ${card.title}`} className="flex flex-col gap-0.5">
                {shows && <p className="px-2 pb-1 pt-0.5 text-xs leading-snug text-muted-foreground">{pictureFrom(card, true)}</p>}
                <button type="button" role="menuitem" className={ITEM} onClick={() => void make()}>
                  <span className="flex-1">{card.made ? 'Make a new one' : 'Make its picture'}</span>
                  {time && <span className="text-xs text-muted-foreground">{time}</span>}
                </button>
                {!!count && (
                  <button
                    type="button"
                    role="menuitem"
                    className={ITEM}
                    onClick={() => {
                      setChoosing(card)
                      onClose()
                    }}
                  >
                    <span className="flex-1">Choose from pictures made with it…</span>
                    <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
                  </button>
                )}
                {card.stylegrid && shows !== 'stylegrid' && (
                  <button type="button" role="menuitem" className={ITEM} onClick={() => void useStyleGrid()}>
                    Use Style Grid’s picture
                  </button>
                )}
                {(shows === 'chosen' || shows === 'made') && (
                  <>
                    <hr className="my-1 border-border" />
                    <button type="button" role="menuitem" className={cn(ITEM, 'text-destructive')} onClick={() => void remove()}>
                      Remove this picture
                    </button>
                  </>
                )}
                {!shows && <p className="px-2 pb-0.5 pt-1 text-xs text-muted-foreground">It has no picture yet</p>}
              </div>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Chooser card={choosing} onClose={() => setChoosing(null)} />
    </>
  )
}

/** `A picture for <name>`: one of the library's pictures made with the card. */
function Chooser({ card, onClose }: { card: Card | null; onClose: () => void }) {
  const [pictures, setPictures] = useState<MadeWith[] | null>(null)
  const [chosen, setChosen] = useState('')
  useEffect(() => {
    setPictures(null)
    setChosen('')
    if (!card) return
    api
      .madeWith(card)
      .then((answer) => {
        setPictures(answer.pictures)
        setChosen(answer.pictures[0]?.id ?? '')
      })
      .catch(fail)
  }, [card])
  return (
    <Dialog.Root open={!!card} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[640px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-[15px] font-bold">A picture for {card?.title}</Dialog.Title>
          <p className="text-xs leading-snug text-muted-foreground">
            Pictures in the library made with this card: picked first, then the newest. Each was made with other cards too; they are named under it.
          </p>
          <div role="listbox" aria-label="Pictures made with it" className="scroll-thin grid min-h-0 grid-cols-4 gap-2 overflow-y-auto">
            {(pictures ?? []).map((picture) => {
              const others = card ? picture.cards.filter((entry) => !same(entry, card)) : []
              return (
                <button
                  key={picture.id}
                  type="button"
                  role="option"
                  aria-selected={chosen === picture.id}
                  onClick={() => setChosen(picture.id)}
                  onDoubleClick={() => card && void chooseCardPicture(card, picture.id, card.title).then(onClose)}
                  className="flex min-w-0 flex-col gap-1 rounded-[6px] p-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  <img
                    src={api.imageUrl(picture.id, 'thumb')}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className={cn('aspect-[3/4] w-full rounded-[5px] object-cover', chosen === picture.id && 'ring-2 ring-chosen')}
                  />
                  <span className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                    {picture.picked && 'picked · '}
                    {others.length ? `+ ${others.map((entry) => cardTitle(entry.name)).join(', ')}` : 'this card alone'}
                  </span>
                </button>
              )
            })}
          </div>
          <p className="text-xs text-muted-foreground">The tile shows the middle of it at 3 : 4.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              size="sm"
              className={DISABLED}
              disabled={!chosen || !card}
              onClick={() => card && void chooseCardPicture(card, chosen, card.title).then(onClose)}
            >
              Use this one
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** All the cards of one pack's category, page by page. */
async function cardsOf(source: string, category: string): Promise<Card[]> {
  const cards: Card[] = []
  for (;;) {
    const answer = await api.findCards(source, category, '', cards.length)
    cards.push(...answer.cards.filter((card) => card.category === category))
    if (!answer.cards.length || cards.length >= answer.total) return cards
  }
}

export type MakeAsk = { source: string; category: string; card?: Card }

/** `Make pictures for <category>`: which cards, the base words, the cost, then the run. With
 * `card`, for that one card only. */
export function MakeDialog({ ask, onClose }: { ask: MakeAsk | null; onClose: () => void }) {
  const request = useStore((state) => state.request)
  const loaded = useStore((state) => state.options?.model ?? '')
  const [cards, setCards] = useState<Card[] | null>(null)
  const [settings, setSettings] = useState<CardPictureSettings | null>(null)
  const [which, setWhich] = useState<'without' | 'all'>('without')
  const [base, setBase] = useState('')
  const [negative, setNegative] = useState('')
  const [seed, setSeed] = useState(0)
  const model = request?.model || loaded

  useEffect(() => {
    setCards(null)
    setSettings(null)
    if (!ask) return
    setSeed(newSeed())
    let live = true
    void Promise.all([ask.card ? Promise.resolve([ask.card]) : cardsOf(ask.source, ask.category), api.pictureSettings(request?.model ?? '')])
      .then(([found, kept]) => {
        if (!live) return
        setCards(found)
        setSettings(kept)
        setBase(kept.base)
        setNegative(kept.negative)
        setWhich(found.some((card) => !card.picture) ? 'without' : 'all')
      })
      .catch(fail)
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask])

  const without = useMemo(() => (cards ?? []).filter((card) => !card.picture), [cards])
  const fromStyleGrid = (cards ?? []).filter((card) => card.picture === 'stylegrid').length
  const chosenByHand = (cards ?? []).filter((card) => card.picture === 'chosen').length
  const going = which === 'without' && !ask?.card ? without : (cards ?? [])
  const n = going.length
  const kept = [fromStyleGrid && `${fromStyleGrid} from Style Grid stay under them`, chosenByHand && `${chosenByHand} chosen by hand stay as they are`].filter(Boolean)
  const name = ask?.card ? ask.card.title : ask?.category ?? ''

  const make = () => {
    if (!ask || !n) return
    void startRun(going, base, negative, seed, ask.card ? ask.card.title : ask.category)
    onClose()
  }

  return (
    <Dialog.Root open={!!ask} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[480px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-[15px] font-bold">Make pictures for {name}</Dialog.Title>
          {!cards || !settings ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden /> Reading the cards…
            </p>
          ) : (
            <>
              {!ask?.card && (
                <div role="radiogroup" aria-label="Which cards" className="flex flex-col gap-1.5 text-[13px]">
                  {without.length > 0 && (
                    <label className="flex items-start gap-2">
                      <input type="radio" name="which" className="mt-1" checked={which === 'without'} onChange={() => setWhich('without')} />
                      <span>The {without.length} without a picture</span>
                    </label>
                  )}
                  <label className="flex items-start gap-2">
                    <input type="radio" name="which" className="mt-1" checked={which === 'all'} onChange={() => setWhich('all')} />
                    <span>
                      All {cards.length}, the made ones made again
                      {kept.length > 0 && <span className="text-muted-foreground"> ({kept.join('; ')})</span>}
                    </span>
                  </label>
                </div>
              )}
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Base words · each card is added to these alone
                <textarea rows={2} className={AREA} value={base} maxLength={2000} onChange={(event) => setBase(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Held back
                <input className={FIELD} value={negative} maxLength={2000} onChange={(event) => setNegative(event.target.value)} />
              </label>
              <p className="text-xs leading-relaxed text-muted-foreground">
                With the request’s model and sampling: {shortModel(model) || 'the loaded model'}, {request?.sampler}, {request?.steps} steps, CFG {request?.cfg}. At{' '}
                {settings.width} × {settings.height}, no finishing, one seed for all (
                <input
                  type="number"
                  aria-label="Seed"
                  min={0}
                  className="inline-block h-5 w-[92px] rounded border border-input bg-background px-1 text-center text-xs tabular-nums text-foreground outline-none [appearance:textfield] focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-inner-spin-button]:appearance-none"
                  value={seed}
                  onChange={(event) => setSeed(Math.max(0, Math.floor(Number(event.target.value) || 0)))}
                />
                ) so the cards compare. Kept in NyxxWorks’ data, never in the pack or in Style Grid’s folder.
              </p>
              <div className="rounded-[6px] bg-secondary px-3 py-2 text-xs">
                {n} {n === 1 ? 'picture' : 'pictures'} ·{' '}
                {settings.each > 0 ? `about ${roughly(settings.each * n)} at the last measured speed` : 'time unknown until the first one is made'}
                {n > LONG_RUN && <p className="mt-1 text-muted-foreground">This is a long run: you can stop it at any time from the queue.</p>}
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={onClose}>
                  Cancel
                </Button>
                <Button size="sm" className={DISABLED} disabled={!n || !base.trim()} onClick={make}>
                  Make {n} {n === 1 ? 'picture' : 'pictures'}
                </Button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** At S: the picture of the card rested on, beside its tile, with where it is from under it. */
export function HoverPicture({ card, anchor }: { card: Card | null; anchor: DOMRect | null }) {
  const open = !!card?.picture && !!anchor
  return (
    <Popover.Root open={open}>
      {anchor && <Popover.Anchor virtualRef={{ current: { getBoundingClientRect: () => anchor } }} />}
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="pointer-events-none z-50 flex w-[192px] flex-col gap-1.5 rounded-lg border bg-card p-1.5 shadow-lg outline-none"
        >
          {card?.picture && (
            <>
              <img src={api.cardPictureUrl(card, card.pv)} alt="" decoding="async" className="h-[240px] w-[180px] rounded-[5px] object-cover" />
              <span className="px-0.5 text-[11px] leading-snug text-muted-foreground">{pictureFrom(card)}</span>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** `Make pictures · <n> without` on a category heading. */
export function MakeChip({ without, making, onClick }: { without: number; making: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={making}
      onClick={onClick}
      className="flex h-[22px] shrink-0 items-center gap-1 rounded-[5px] border border-input px-1.5 tracking-normal text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-60"
    >
      {making ? 'Making…' : without > 0 ? `Make pictures · ${without} without` : 'Make pictures'}
    </button>
  )
}
