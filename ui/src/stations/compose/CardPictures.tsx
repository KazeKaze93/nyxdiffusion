import { useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, Popover } from 'radix-ui'
import { EyeOff, ImagePlus, Loader2 } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { NumberStepper, SeedField } from '@/components/ui/number'
import { Select } from '@/components/ui/controls'
import { pictureFrom, shortModel, useCardMarks } from '@/components/CardMark'
import { copyText } from '@/lib/parameters'
import { isOwn } from './OwnStyle'
import { counted, DISABLED, roughly } from '@/components/Shell'
import { categoryName } from '@/lib/category'
import { comboParts, combosOf } from '@/lib/combos'
import { styleWords } from '@/lib/styleWords'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useStore } from '@/store'
import type { Card, CardPictureModel, CardPictureSettings, CardRef, Job, MadeWith } from '@/types'
import { inEnglish, t } from '@/lib/i18n'
import type { Seed } from '@/lib/seeds'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const FIELD = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const ITEM =
  'flex w-full items-baseline gap-2 rounded px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:text-disabled-foreground'
const LONG_RUN = 200

const same = (a: CardRef, b: CardRef) => a.source === b.source && a.name === b.name

export const ordinal = (n: number) => {
  // `2nd` is English; the other languages say the number.
  if (!inEnglish()) return String(n)
  const tens = n % 100
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'
  return `${n}${suffix}`
}

/** The run of card pictures waiting, going on or paused for a sheet, if any. */
export const useCardRun = () =>
  useStore(
    (state) =>
      state.jobs.find((job) => job.kind === 'card_pictures' && (job.state === 'running' || job.state === 'waiting' || job.state === 'paused')) ?? null,
  )

/** What a tile says while a run has it: `Making…` for the one being made, `Waiting · 2nd` for those to come. */
export function runPlace(job: Job | null, card: CardRef): { making: boolean; waiting: string } | null {
  if (!job?.cards) return null
  const index = job.cards.findIndex((entry) => same(entry, card))
  if (index < 0) return null
  const at = job.state === 'running' || job.state === 'paused' ? job.done : 0
  if (index < at) return null
  if (index === at && job.state === 'running') return { making: true, waiting: '' }
  return { making: false, waiting: t('Waiting · {0}', ordinal(index - at + 1)) }
}

/** The page's tiles and marks read their pictures again after any change made here or in the large view. */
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
    noticeWithUndo(t('This picture is {0}’s preview now.', title))
  } catch (error) {
    useStore.setState({ error: (error as Error).message })
  }
}

const fail = (error: unknown) => useStore.setState({ error: error instanceof Error ? error.message : String(error) })

/** Start a run of card pictures with the model kept for them (`model`; null: the request's,
 * for a run before any was kept). `label` names the run in the queue. */
async function startRun(cards: CardRef[], base: string, negative: string, seed: Seed, label: string, model: CardPictureModel | null) {
  const request = useStore.getState().request
  if (!request) return
  try {
    const { job } = await api.makePictures({ cards, base, negative, seed, label, model, request })
    useStore.setState((state) => ({ error: '', jobs: [...state.jobs.filter((entry) => entry.id !== job.id), job] }))
    useStore.getState().watchJobs()
  } catch (error) {
    fail(error)
  }
}

const newSeed = () => Math.floor(Math.random() * 2 ** 31)

/** The card's menu, beside its tile (`anchor`): make, choose, Style Grid's, hide, remove. */
export function CardMenu({
  card,
  anchor,
  chosen,
  categories,
  onToggle,
  onCategory,
  onClose,
  onMake,
  onCopyStyle,
  onEdit,
  onDelete,
}: {
  card: Card | null
  anchor: DOMRect | null
  /** The styles chosen, and the categories of the card's pack: for what the card works with. */
  chosen: CardRef[]
  categories: string[]
  onToggle: (card: CardRef) => void
  onCategory: (source: string, category: string) => void
  onClose: () => void
  /** Make its picture with the dialog first (no base words or model kept yet). */
  onMake: (card: Card) => void
  /** A style of one's own like this one; one's own changed, or deleted. */
  onCopyStyle: (card: Card) => void
  onEdit: (card: Card) => void
  onDelete: (card: Card) => void
}) {
  const file = useRef<HTMLInputElement>(null)
  // The card a picture file is being chosen for: the menu is closed by then.
  const forFile = useRef<Card | null>(null)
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
      .pictureSettings('')
      .then((answer) => live && setEach(answer.each))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [card])
  // What the pack says it works with: whether each name is a style is asked once, with its picture.
  // The server answers for each name asked; one the packs do not have comes without a category.
  const names = useMemo(() => (card ? comboParts(card.description).map((part) => ({ source: card.source, name: part.name })) : []), [card])
  const markOf = useCardMarks(names)
  const combos = card ? combosOf(card.description, card.source, (one) => !!markOf(one)?.category, categories) : []
  const words = card ? styleWords(card) : ''
  const time = each > 0 ? t('about {0}', roughly(each)) : ''
  const shows = card?.picture ?? ''
  const hidden = !!card?.hidden && !!card.stylegrid

  const make = async () => {
    if (!card) return
    onClose()
    try {
      // With the kept base words and model; the first time, the dialog asks for them.
      const settings = await api.pictureSettings('')
      if (!settings.kept || !settings.model || settings.missing) return onMake(card)
      await startRun([card], settings.base, settings.negative, newSeed(), card.title, settings.model)
    } catch (error) {
      fail(error)
    }
  }
  const change = async (doing: () => Promise<unknown>, notice: string) => {
    onClose()
    try {
      await doing()
      picturesChanged()
      noticeWithUndo(notice)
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
              <>
              <div className="flex flex-col gap-1.5 px-2 pb-1.5 pt-1">
                <p className="text-sm font-semibold">{card.title}</p>
                {words && <p className="line-clamp-4 text-xs leading-snug text-muted-foreground">{words}</p>}
                {combos.length > 0 && (
                  <div role="group" aria-label={t('Works with')} className="scroll-thin flex max-h-40 flex-wrap items-center gap-1 overflow-y-auto">
                    <span className="mr-0.5 text-xs text-muted-foreground">{t('Works with')}</span>
                    {combos.map((combo) =>
                      combo.kind === 'style' ? (
                        <Chip
                          key={`s:${combo.card.name}`}
                          on={chosen.some((one) => same(one, combo.card))}
                          title={combo.note || t('Click to add it to the prompt or take it out')}
                          aria-pressed={chosen.some((one) => same(one, combo.card))}
                          label={cardTitle(combo.card.name)}
                          onClick={() => onToggle(combo.card)}
                        />
                      ) : (
                        <Chip
                          key={`c:${combo.category}`}
                          title={combo.note || t('Show the styles of {0}', categoryName(combo.category))}
                          onClick={() => {
                            onCategory(card.source, combo.category)
                            onClose()
                          }}
                          label={`${categoryName(combo.category)} ›`}
                        />
                      ),
                    )}
                  </div>
                )}
              </div>
              <hr className="mx-1 mb-1 border-border" />
              <div role="menu" aria-label={t('The preview of {0}', card.title)} className="flex flex-col gap-0.5">
                {hidden && !shows ? (
                  <p className="px-2 pb-1 pt-0.5 text-xs leading-snug text-muted-foreground">{t('Style Grid’s picture is hidden')}</p>
                ) : (
                  shows && (shows !== 'stylegrid' || card.pictureFrom) && <p className="px-2 pb-1 pt-0.5 text-xs leading-snug text-muted-foreground">{pictureFrom(card, true)}</p>
                )}
                <button type="button" role="menuitem" className={ITEM} onClick={() => void make()}>
                  <span className="flex-1">{card.made ? t('Make a new one') : t('Make its preview')}</span>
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
                    <span className="flex-1">{t('Choose from pictures made with it…')}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className={ITEM}
                  onClick={() => {
                    forFile.current = card
                    file.current?.click()
                    onClose()
                  }}
                >
                  {t('Preview from a file…')}</button>
                {hidden ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={ITEM}
                    onClick={() => void change(() => api.showPicture(card), t('{0} shows Style Grid’s picture again.', card.title))}
                  >
                    {t('Show Style Grid’s picture again')}</button>
                ) : (
                  card.stylegrid &&
                  shows !== 'stylegrid' && (
                    <button
                      type="button"
                      role="menuitem"
                      className={ITEM}
                      onClick={() => void change(() => api.useStyleGridPicture(card), t('{0} shows Style Grid’s picture now.', card.title))}
                    >
                      {t('Use Style Grid’s picture')}</button>
                  )
                )}
                {shows === 'stylegrid' && !card.pictureFrom && (
                  <>
                    <hr className="my-1 border-border" />
                    <button
                      type="button"
                      role="menuitem"
                      className={cn(ITEM, 'items-center')}
                      onClick={() => void change(() => api.hidePicture(card), t('Hid Style Grid’s picture of {0}.', card.title))}
                    >
                      <EyeOff className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      {t('Hide this picture')}</button>
                  </>
                )}
                {(shows === 'chosen' || shows === 'made') && !card.pictureFrom && (
                  <>
                    <hr className="my-1 border-border" />
                    <button
                      type="button"
                      role="menuitem"
                      className={cn(ITEM, 'text-destructive')}
                      onClick={() => void change(() => api.removePicture(card), t('Removed the picture of {0}.', card.title))}
                    >
                      {t('Remove this picture')}</button>
                  </>
                )}
              </div>
              <hr className="mx-1 my-1 border-border" />
              <div role="menu" aria-label={t('The style {0}', card.title)} className="flex flex-col gap-0.5">
                {(card.prompt || card.negative) && (
                  <button
                    type="button"
                    role="menuitem"
                    className={ITEM}
                    onClick={() => {
                      void copyText(card.prompt || card.negative, card.prompt ? t('The prompt of {0} is copied.', card.title) : t('The negative prompt of {0} is copied.', card.title))
                      onClose()
                    }}
                  >
                    {card.prompt ? t('Copy its prompt') : t('Copy its negative prompt')}</button>
                )}
                {isOwn(card) && (
                  <button type="button" role="menuitem" className={ITEM} onClick={() => { onClose(); onEdit(card) }}>
                    {t('Change the style…')}</button>
                )}
                <button type="button" role="menuitem" className={ITEM} title={t('A copy in your own pack, to be changed as you like. The style itself stays as it is.')} onClick={() => { onClose(); onCopyStyle(card) }}>
                  {t('Copy to my styles…')}</button>
                {isOwn(card) && (
                  <button type="button" role="menuitem" className={cn(ITEM, 'text-destructive')} onClick={() => { onClose(); onDelete(card) }}>
                    {t('Delete the style')}</button>
                )}
              </div>
              </>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <input
        ref={file}
        type="file"
        accept="image/png,image/webp,image/jpeg"
        hidden
        aria-label={t('A picture file for the preview')}
        onChange={(event) => {
          const picked = event.target.files?.[0]
          const own = forFile.current
          event.target.value = ''
          if (picked && own) void change(() => api.setPictureFile(own, picked), t('This picture is {0}’s preview now.', own.title))
        }}
      />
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
    let live = true // the answer for a style closed since is not for the next one
    api
      .madeWith(card)
      .then((answer) => {
        if (!live) return
        setPictures(answer.pictures)
        setChosen(answer.pictures[0]?.id ?? '')
      })
      .catch((error) => live && fail(error))
    return () => {
      live = false
    }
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
          <Dialog.Title className="text-md font-bold">{t('A picture for')}{' '}{card?.title}</Dialog.Title>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('Pictures in the library made with this style: picked first, then the newest. Each was made with other styles too; they are named under it.')}</p>
          <div role="listbox" aria-label={t('Pictures made with it')} className="scroll-thin grid min-h-0 grid-cols-4 gap-2 overflow-y-auto">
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
                  className="flex min-w-0 flex-col gap-1 rounded-[6px] p-1 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                >
                  <img
                    src={api.imageUrl(picture.id, 'thumb')}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className={cn('aspect-[3/4] w-full rounded-[5px] object-cover', chosen === picture.id && 'ring-2 ring-chosen')}
                  />
                  <span className="line-clamp-2 text-2xs leading-snug text-muted-foreground">
                    {picture.picked && t('picked · ')}
                    {others.length ? `+ ${others.map((entry) => cardTitle(entry.name)).join(', ')}` : t('this style alone')}
                  </span>
                </button>
              )
            })}
          </div>
          <p className="text-xs text-muted-foreground">{t('The tile shows the middle of it at 3 : 4.')}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('Cancel')}</Button>
            <Button
              size="sm"
              className={DISABLED}
              disabled={!chosen || !card}
              onClick={() => card && void chooseCardPicture(card, chosen, card.title).then(onClose)}
            >
              {t('Use this one')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** Every card an answer of /cards/find gives, page by page, in its order: by category; of all
 * packs, a style several of them have comes once. */
async function allCards(source: string, category: string, words: string, favourites = false): Promise<Card[]> {
  const cards: Card[] = []
  for (;;) {
    const answer = await api.findCards(source, category, words, cards.length, favourites)
    cards.push(...answer.cards.filter((card) => !category || card.category === category))
    if (!answer.cards.length || cards.length >= answer.total) return cards
  }
}

/** What the dialog makes pictures for: a category (its heading), one card (its menu, the first
 * time), a pack, the favourites, or the results of a search. */
export type MakeAsk =
  | { kind: 'category'; source: string; category: string; favourites?: boolean }
  | { kind: 'card'; card: Card }
  | { kind: 'pack'; source: string; name: string }
  | { kind: 'favourites' }
  | { kind: 'search'; words: string; source: string; category: string; favourites: boolean }

const titleOf = (ask: MakeAsk) =>
  ask.kind === 'category'
    ? ask.category
    : ask.kind === 'card'
      ? ask.card.title
      : ask.kind === 'pack'
        ? ask.name
        : ask.kind === 'favourites'
          ? t('your favourites')
          : `“${ask.words}”`

/** The run's label in the queue: the category, the card, the pack, `Favourites` or `“<words>”`. */
const labelOf = (ask: MakeAsk) => (ask.kind === 'favourites' ? t('Favourites') : titleOf(ask))

const cardsFor = (ask: MakeAsk): Promise<Card[]> =>
  ask.kind === 'card'
    ? Promise.resolve([ask.card])
    : ask.kind === 'category'
      ? allCards(ask.source, ask.category, '', ask.favourites)
      : ask.kind === 'pack'
        ? allCards(ask.source, '', '')
        : ask.kind === 'favourites'
          ? allCards('', '', '', true)
          : allCards(ask.source, ask.category, ask.words, ask.favourites)

/** The model of the request, as the kept model for card pictures starts the first time. */
const requestModel = (): CardPictureModel => {
  const { request, options } = useStore.getState()
  return {
    checkpoint: request?.model || options?.model || '',
    sampler: request?.sampler ?? '',
    scheduler: request?.scheduler ?? '',
    steps: request?.steps ?? 20,
    cfg: request?.cfg ?? 5,
  }
}

/** `Make previews for <category | pack | your favourites | “words”>`: which cards, the base
 * words, the model kept for card pictures, the cost, then the run. */
export function MakeDialog({ ask, onClose }: { ask: MakeAsk | null; onClose: () => void }) {
  const options = useStore((state) => state.options)
  const [cards, setCards] = useState<Card[] | null>(null)
  const [settings, setSettings] = useState<CardPictureSettings | null>(null)
  const [which, setWhich] = useState<'without' | 'all'>('without')
  const [base, setBase] = useState('')
  const [negative, setNegative] = useState('')
  const [seed, setSeed] = useState<Seed>(0)
  const [model, setModel] = useState<CardPictureModel | null>(null)
  const [sure, setSure] = useState(false)

  useEffect(() => {
    setCards(null)
    setSettings(null)
    setSure(false)
    if (!ask) return
    setSeed(newSeed())
    let live = true
    void Promise.all([cardsFor(ask), api.pictureSettings('')])
      .then(([found, kept]) => {
        if (!live) return
        setCards(found)
        setSettings(kept)
        setBase(kept.base)
        setNegative(kept.negative)
        setModel(kept.model ?? requestModel())
        setWhich(found.some((card) => !card.picture) ? 'without' : 'all')
      })
      .catch((error) => {
        if (!live) return
        fail(error)
        onClose()
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask])

  // The size and the measured speed follow the checkpoint chosen here.
  const checkpoint = model?.checkpoint ?? ''
  useEffect(() => {
    if (!ask || !checkpoint) return
    let live = true
    api
      .pictureSettings(checkpoint)
      .then((answer) => live && setSettings((now) => (now ? { ...now, width: answer.width, height: answer.height, each: answer.each } : answer)))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [ask, checkpoint])

  const without = useMemo(() => (cards ?? []).filter((card) => !card.picture), [cards])
  const fromStyleGrid = (cards ?? []).filter((card) => card.picture === 'stylegrid').length
  const chosenByHand = (cards ?? []).filter((card) => card.picture === 'chosen').length
  const one = ask?.kind === 'card'
  const going = which === 'without' && !one ? without : (cards ?? [])
  const n = going.length
  const long = n > LONG_RUN
  const kept = [fromStyleGrid && t('{0} Style Grid pictures stay underneath', counted(fromStyleGrid)), chosenByHand && t('{0} chosen by hand stay as they are', counted(chosenByHand))].filter(
    Boolean,
  )
  const models = options?.models ?? []
  // The host's name of the kept checkpoint: an A1111-family host writes its hash after it once loaded.
  const onHost = models.find((name) => name === checkpoint) ?? models.find((name) => shortModel(name) === shortModel(checkpoint))
  const gone = !!checkpoint && !onHost
  const time = settings && settings.each > 0 ? roughly(settings.each * n) : ''
  const set = (change: Partial<CardPictureModel>) => setModel((now) => (now ? { ...now, ...change } : now))

  const make = () => {
    if (!ask || !n || !model || gone) return
    void startRun(going, base, negative, seed, labelOf(ask), model)
    onClose()
  }

  return (
    <Dialog.Root open={!!ask} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[500px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-md font-bold">{t('Make previews for')}{' '}{ask ? titleOf(ask) : ''}</Dialog.Title>
          {!cards || !settings || !model ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden /> {' '}{t('Reading the styles…')}</p>
          ) : (
            <>
              {!one && (
                <div role="radiogroup" aria-label={t('Which styles')} className="flex flex-col gap-1.5 text-sm">
                  {without.length > 0 && (
                    <label className="flex items-start gap-2">
                      <input type="radio" name="which" className="mt-1" checked={which === 'without'} onChange={() => setWhich('without')} />
                      <span>{t('The')}{' '}{counted(without.length)} {' '}{t('without a picture')}</span>
                    </label>
                  )}
                  <label className="flex items-start gap-2">
                    <input type="radio" name="which" className="mt-1" checked={which === 'all'} onChange={() => setWhich('all')} />
                    <span>
                      {t('All')}{' '}{counted(cards.length)}{t(', including those already made')}{kept.length > 0 && <span className="text-muted-foreground"> ({kept.join('; ')})</span>}
                    </span>
                  </label>
                </div>
              )}
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('Base prompt · each style is added to this alone')}<WordsField model={onHost} rows={2} className={AREA} value={base} maxLength={2000} onChange={(text) => setBase(text)} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('Full negative prompt')}<input className={FIELD} value={negative} maxLength={2000} onChange={(event) => setNegative(event.target.value)} />
              </label>
              <div role="group" aria-label={t('Checkpoint for style previews')} className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">{t('Checkpoint for style previews · kept for every run, apart from your generation settings')}</span>
                <div className="flex items-center gap-2">
                  <Select
                    label={t('Checkpoint')}
                    className="h-8 min-w-0 flex-1 bg-background px-2"
                    value={onHost ?? ''}
                    placeholder={gone ? shortModel(checkpoint) : t('Choose a model')}
                    options={models}
                    renderOption={(name) => shortModel(name)}
                    onValueChange={(name) => set({ checkpoint: name })}
                  />
                  <Select
                    label={t('Sampler')}
                    className="h-8 w-[140px] shrink-0 bg-background px-2"
                    value={model.sampler}
                    options={options?.samplers ?? []}
                    onValueChange={(sampler) => set({ sampler })}
                  />
                  <NumberStepper whole label={t('Steps')} title={t('Steps')} min={options?.limits.steps?.[0] ?? 1} max={options?.limits.steps?.[1]} value={model.steps} onChange={(steps) => set({ steps })} className="w-[88px] shrink-0" />
                  <NumberStepper label="CFG" title="CFG" step={0.5} min={options?.limits.cfg?.[0] ?? 0} max={options?.limits.cfg?.[1]} value={model.cfg} onChange={(cfg) => set({ cfg })} className="w-[88px] shrink-0" />
                </div>
                {gone && <p className="text-xs text-destructive">{shortModel(checkpoint)} {' '}{t('is not here any more: choose another model for style previews.')}</p>}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {settings.width} × {settings.height} · {t('{0} {0|step|steps} · CFG {1}', model.steps, model.cfg)} {' '}{t('· one seed for all (')}<SeedField small least={0} value={seed} onChange={setSeed} className="inline-flex w-[104px] align-middle text-foreground" />
                  ) ·{' '}
                  <button type="button" className="text-foreground underline-offset-2 hover:underline" onClick={() => setModel(requestModel())}>
                    {t('Match request')}</button>
                </p>
              </div>
              <div className={cn('rounded-[6px] px-3 py-2 text-xs', long ? 'border border-warning/50 bg-warning/10' : 'bg-secondary')}>
                <p className="font-semibold">
                  {t('{0} {0|picture|pictures}', n)} · {time ? t('about {0} at the last measured speed', time) : t('time unknown until the first one is made')}
                </p>
                {!one && (
                  <p className="mt-1 leading-snug text-muted-foreground">
                    {t('Made category by category. Pictures you generate meanwhile go in between two styles. Stop keeps what is made; making the ones without a preview again goes on from there.')}</p>
                )}
              </div>
              {long && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={sure} onChange={(event) => setSure(event.target.checked)} />
                  {time ? t('I know this runs for about {0}', time) : t('I know this is {0} pictures', counted(n))}
                </label>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={onClose}>
                  {t('Cancel')}</Button>
                <Button size="sm" className={DISABLED} disabled={!n || !base.trim() || gone || !checkpoint || (long && !sure)} onClick={make}>
                  {t('Make {0} {1|preview|previews}', counted(n), n)}
                </Button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** `Make the missing previews (n)` on a category heading; with `label`, that (the search row's chip). */
export function MakeChip({ without, making, onClick, label }: { without: number; making: boolean; onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      disabled={making}
      onClick={onClick}
      className="flex h-[22px] shrink-0 items-center gap-1 rounded-[5px] px-1.5 text-xs tracking-normal text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground"
    >
      <ImagePlus className="size-3.5" aria-hidden />
      {making ? t('Making…') : label ?? (without > 0 ? t('Make the missing previews ({0})', counted(without)) : t('Make previews…'))}
    </button>
  )
}
