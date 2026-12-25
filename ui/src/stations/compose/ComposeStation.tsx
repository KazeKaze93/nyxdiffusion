import { Fragment, memo, useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { Check, ChevronDown, Dices, GripVertical, ImagePlus, Loader2, MoreHorizontal, Settings2, Shuffle, Star, X } from 'lucide-react'

import { api } from '@/api'
import { Button, ICON_GHOST, QUIET_LINK } from '@/components/ui/button'
import { NumberStepper } from '@/components/ui/number'
import { Select, TileSizes, ToggleGroup } from '@/components/ui/controls'
import { keptWidth, PullEdge } from '@/components/PullEdge'
import { useSayPlace } from '@/lib/headerPlace'
import { packName } from '@/lib/packName'
import { CancelJob, ClearButton, FIELD, HiddenInUse, RequestForm, ResultsBar, Sheets, useShownSheets } from '@/components/Sheet'
import { active, counted, jobLine } from '@/components/Shell'
import { TagDrop } from '@/components/TagDrop'
import { categoryColor, categoryName } from '@/lib/category'
import { arrive } from '@/lib/motion'
import { makesPictures, settingsSentence } from '@/lib/loras'
import { onLabels } from '@/lib/sampling'
import { namesOf, regionColor } from '@/lib/regions'
import { cardTitle, holdsToken, sliceOf, tokenLine, tokensOf, variantLine, variantsOf } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { styleWords } from '@/lib/styleWords'
import { WordsField } from '@/components/WordsField'
import { baseOfState, cardTargetOf, requestBlock, sendable, useStore } from '@/store'
import type { Card, CardRef, Composed, ModelKind, Pack } from '@/types'

import { CardMark, HoverPicture, useCardMarks } from '@/components/CardMark'
import { CardMenu, MakeChip, MakeDialog, runPlace, useCardRun, type MakeAsk } from './CardPictures'
import { CategoryMenu, PickStyles, type CategoryAsk } from './CategoryMenu'
import { FinalPrompt } from './FinalPrompt'
import { GuideEditor, GuidesBlock, newGuide } from './Guides'
import { BlockOpen, Fold } from './PanelBlock'
import { LorasBlock } from './LoraChips'
import { ChosenReferences, PickForGuide, ReferenceGrid } from './References'
import { Badge, RegionEditor, RegionsBlock } from './Regions'
import { PresetList, usePresetCount } from './Presets'
import { KIND_NAMES, Shelf } from './Shelf'
import { Starters, useStarting } from './Starters'
import { t } from '@/lib/i18n'
import { arranged } from '@/lib/layout'

/** What the middle column shows besides the cards: a guide open, or the reference cards to pick one for a guide from. */
type GuideView = { mode: 'none' } | { mode: 'edit'; index: number } | { mode: 'pick'; what: 'new' | 'card' | 'mask'; index: number }

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const ROW = 'flex w-full items-baseline gap-2 rounded px-2 py-1 text-left text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** In place of a pack's file name: the reference pictures are shown instead of cards. */
const REFERENCES = '\u0000references'
/** In place of a pack's file name: the favourite cards of every pack. */
const FAVOURITES = '\u0000favourites'
/** In place of a pack's file name: the presets of cards. */
const PRESETS = '\u0000presets'
/** In place of a pack's file name: a kind of the host's models is shown on the shelf. */
const MODELS = '\u0000models:'
const KINDS: ModelKind[] = ['checkpoints', 'loras', 'embeddings']
const shelfKind = (source: string) => (source.startsWith(MODELS) ? (source.slice(MODELS.length) as ModelKind) : null)

const same = (a: CardRef, b: CardRef) => a.source === b.source && a.name === b.name
const keyOf = (card: CardRef) => `${card.source}\n${card.name}`

/** The pack and the category last chosen, kept in the browser: the list works in that pack until
 * another is chosen. */
const PACK_KEY = 'nyxdiffusion.pack'
const keptPack = (): { source: string; category: string } => {
  try {
    const kept = JSON.parse(window.localStorage.getItem(PACK_KEY) ?? 'null') as { source?: unknown; category?: unknown } | null
    return { source: typeof kept?.source === 'string' ? kept.source : '', category: typeof kept?.category === 'string' ? kept.category : '' }
  } catch {
    return { source: '', category: '' }
  }
}
const keepPack = (source: string, category: string) => {
  try {
    window.localStorage.setItem(PACK_KEY, JSON.stringify({ source, category }))
  } catch {
    // A browser that keeps nothing: the choice holds until the page is left.
  }
}
/** In place of a pack's file name: the middle shows none of the list (the results, an editor). */
const ELSEWHERE = '\u0000elsewhere'
/** In place of a pack's name in the choice of packs: every pack. */
const ALL_PACKS = '*'

const LIST = keptWidth('nyxdiffusion.styleList', { least: 176, usual: 224, most: 420 })

/** The "…" at the end of a row of the left list, seen when the row is pointed at. */
const MORE =
  'flex h-7 w-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 outline-none hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:opacity-100 data-[state=open]:opacity-100'

/** A row of the left list with a "…" menu of one item. `hint` says what the item does; `off`, why it cannot (the item is then disabled). */
function RowMore({ label, item, hint, off, onPick, className, children }: { label: string; item: string; hint: string; off?: string; onPick: () => void; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const hintId = useId()
  return (
    <div
      className={cn('group flex items-stretch rounded', className)}
      onContextMenu={(event) => {
        event.preventDefault()
        setOpen(true)
      }}
    >
      {children}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          aria-label={t('More for {0}', label)}
          title={t('More for {0}', label)}
          className={MORE}
        >
          <MoreHorizontal className="size-3.5" aria-hidden />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="right"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            className="z-50 flex w-[240px] flex-col rounded-lg border bg-card p-1.5 shadow-lg outline-none"
          >
            <div role="menu" aria-label={label}>
              <button
                type="button"
                role="menuitem"
                disabled={!!off}
                aria-describedby={`${hintId}`}
                className="flex w-full flex-col gap-0.5 rounded px-2 py-1.5 text-left text-sm outline-none enabled:hover:bg-accent enabled:focus-visible:bg-accent disabled:text-muted-foreground"
                onClick={() => {
                  setOpen(false)
                  onPick()
                }}
              >
                {item}
                <span id={hintId} className="text-xs text-muted-foreground">
                  {off ?? hint}
                </span>
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}

/** What there is to choose from: models, reference images, favourites and presets; then one pack
 * (or all of them), chosen once and kept, with its categories under it. */
function PackList({
  packs,
  total,
  references,
  favourites,
  pack,
  source,
  category,
  choose,
  make,
  askCategory,
}: {
  packs: Pack[]
  total: number
  references: number
  favourites: number | null
  /** The pack worked in, '' for all of them; `source` is what the grid shows, which may be none. */
  pack: string
  source: string
  category: string
  choose: (source: string, category: string) => void
  /** Make pictures for a pack or for the favourites. */
  make: (ask: MakeAsk) => void
  /** The menu of a category, on the right button. */
  askCategory: (ask: CategoryAsk) => void
}) {
  // How many models of each kind there are, once that kind was read.
  const counts = useStore((state) => state.models)
  const presets = usePresetCount()
  const width = LIST.useWidth((state) => state.width)
  // Each kind is read once, so the three entries have their counts before one is opened.
  useEffect(() => {
    for (const kind of KINDS) {
      void useStore
        .getState()
        .readModels(kind)
        .catch(() => undefined)
    }
  }, [])
  const chosen = packs.find((entry) => entry.source === pack)
  // All packs: a category several packs have is one row.
  const categories = useMemo(() => {
    const sum = new Map<string, number>()
    for (const entry of packs) for (const one of entry.categories) sum.set(one.name, (sum.get(one.name) ?? 0) + one.count)
    // By the alphabet, as they are read: a category is found without reading them all.
    return (chosen ? [...chosen.categories] : [...sum].map(([name, count]) => ({ name, count }))).sort((a, b) => categoryName(a.name).localeCompare(categoryName(b.name)))
  }, [packs, chosen])
  const row = (id: string, label: string, count: number | null, on: boolean, onClick: () => void) => (
    <button
      key={id}
      type="button"
      aria-pressed={on}
      onClick={onClick}
      // pr-8: the count ends where it ends on the rows with a "…" button, one column for every count.
      className={cn(ROW, 'pr-8', on ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}
    >
      <span className="min-w-0 flex-1 truncate" title={label}>
        {label}
      </span>
      {count !== null && <span className="shrink-0 tabular-nums">{count}</span>}
    </button>
  )
  const inPack = source === pack
  const whole = inPack && category === ''
  return (
    <div className="relative flex min-h-0 max-w-[40%] shrink-0" style={{ width }}>
      <nav aria-label={t('Style packs')} className="scroll-thin flex w-full min-w-0 flex-col gap-0.5 overflow-y-auto border-r bg-card p-2">
        <h3 className="px-2 pb-1 pt-1.5 text-sm font-semibold text-foreground">{t('Models')}</h3>
        {KINDS.map((kind) => row(kind, KIND_NAMES[kind].many, counts[kind]?.filter(makesPictures).length ?? null, source === MODELS + kind, () => choose(MODELS + kind, '')))}
        <hr className="my-1" />
        {row('references', t('Reference images'), references, source === REFERENCES, () => choose(REFERENCES, ''))}
        <RowMore
          label={t('Favourites')}
          item={t('Make previews…')}
          hint={t('One preview for each favourite style, made in the background.')}
          off={favourites === 0 ? t('No favourite styles yet: star a style first.') : undefined}
          onPick={() => make({ kind: 'favourites' })}
          className={source === FAVOURITES ? 'bg-secondary text-foreground' : 'text-muted-foreground'}
        >
          <button
            type="button"
            aria-pressed={source === FAVOURITES}
            onClick={() => choose(FAVOURITES, '')}
            className={cn(ROW, 'min-w-0 flex-1 items-center', source !== FAVOURITES && 'hover:bg-accent hover:text-foreground')}
          >
            <span className="min-w-0 flex-1 truncate">{t('Favourites')}</span>
            {favourites !== null && <span className="shrink-0 tabular-nums">{favourites}</span>}
          </button>
        </RowMore>
        {row('presets', t('Presets'), presets, source === PRESETS, () => choose(PRESETS, ''))}
        <hr className="my-1" />
        <h3 className="px-2 pb-1 pt-1.5 text-sm font-semibold text-foreground">{t('Styles')}</h3>
        {packs.length > 0 && (
          <Select
            label={t('Style pack')}
            title={pack || undefined}
            className="mb-1"
            value={pack || ALL_PACKS}
            onValueChange={(next) => choose(next === ALL_PACKS ? '' : next, '')}
            items={[{ value: ALL_PACKS, label: t('All packs') }, ...packs.map((entry) => ({ value: entry.source, label: packName(entry.source) }))]}
            detail={(value) => (value === ALL_PACKS ? t('{0} {0|style|styles}', total) : `${t('{0} {0|style|styles}', packs.find((entry) => entry.source === value)?.count ?? 0)} · ${value}`)}
          />
        )}
        {chosen ? (
          <RowMore
            label={packName(pack)}
            item={t('Make previews…')}
            hint={t('One preview for each style of this pack, made in the background.')}
            onPick={() => make({ kind: 'pack', source: pack, name: packName(pack) })}
            className={whole ? 'bg-secondary text-foreground' : 'text-muted-foreground'}
          >
            <button type="button" aria-pressed={whole} onClick={() => choose(pack, '')} className={cn(ROW, 'min-w-0 flex-1', !whole && 'hover:bg-accent hover:text-foreground')}>
              <span className="min-w-0 flex-1 truncate">{t('All categories')}</span>
              <span className="shrink-0 tabular-nums">{chosen.count}</span>
            </button>
          </RowMore>
        ) : (
          row('all', t('All categories'), total, whole, () => choose('', ''))
        )}
        {categories.map((entry) => {
          const on = inPack && category === entry.name
          return (
            <div
              key={`c:${entry.name}`}
              className={cn('group flex items-stretch rounded', on ? 'bg-secondary text-foreground' : 'text-muted-foreground')}
              onContextMenu={(event) => {
                event.preventDefault()
                askCategory({ category: entry.name, source: pack, x: event.clientX, y: event.clientY })
              }}
            >
              <button type="button" aria-pressed={on} onClick={() => choose(pack, entry.name)} className={cn(ROW, 'min-w-0 flex-1', !on && 'hover:bg-accent hover:text-foreground')}>
                <span className="min-w-0 flex-1 truncate" title={categoryName(entry.name)}>
                  {categoryName(entry.name)}
                </span>
                <span className="shrink-0 tabular-nums">{entry.count}</span>
              </button>
              <button
                type="button"
                aria-haspopup="menu"
                aria-label={t('More for {0}', categoryName(entry.name))}
                title={t('Previews and random styles of {0}', categoryName(entry.name))}
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect()
                  askCategory({ category: entry.name, source: pack, x: box.right + 4, y: box.top })
                }}
                className={MORE}
              >
                <MoreHorizontal className="size-3.5" aria-hidden />
              </button>
            </div>
          )
        })}
      </nav>
      <PullEdge side="right" label={t('Width of the list')} width={width} kept={LIST} />
    </div>
  )
}

/** The size of the card tiles: S a line with the name, M and L a picture at 3 : 4. Kept in the
 * browser, apart from Pick's. */
type CardTiles = 'S' | 'M' | 'L'
const CARD_TILES_KEY = 'nyxdiffusion.cardTiles'
const CARD_TILE_WIDTH: Record<CardTiles, number> = { S: 150, M: 132, L: 170 }
/** A style without a picture is a low tile, wide enough for a line of words. */
const WORD_TILE_WIDTH = { M: 200, L: 250 }
const storedCardTiles = (): CardTiles => {
  try {
    const value = window.localStorage.getItem(CARD_TILES_KEY)
    return value === 'S' || value === 'L' ? value : 'M'
  } catch {
    return 'M'
  }
}

/** What a tile tells the station besides a click: the pointer rests on it (for S's picture), or
 * its menu is asked for. The rectangle is the tile's, to put things beside it. */
type TileEvents = {
  rest?: (card: Card | null, rect?: DOMRect) => void
  menu: (card: Card, rect: DOMRect) => void
  /** Make the picture of a card that has none yet. */
  make?: (card: Card) => void
}

/** All there is to say of a style, on resting on its tile: its name, where it is from, what it is, what it adds. */
const aboutStyle = (card: Card) =>
  [
    `${card.title} · ${categoryName(card.category)} · ${packName(card.source)}`,
    card.description && styleWords({ description: card.description, prompt: '', negative: '' }),
    card.prompt && t('Adds: {0}', card.prompt),
    card.negative && t('Negative: {0}', card.negative),
  ]
    .filter(Boolean)
    .join('\n\n')

/** The round number of a chosen card: its place in the prompt; a check while it is the only one. */
function Place({ place }: { place: number }) {
  const alone = useStore((state) => (state.request?.cards.length ?? 0) < 2)
  return (
    <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-chosen px-1 text-xs font-bold tabular-nums text-chosen-foreground">
      {alone ? <Check className="size-3" strokeWidth={3} role="img" aria-label={t('Chosen')} /> : place}
    </span>
  )
}

/** A card as a tile of one line: its name. `place` is its place in the prompt, 0 when it is not
 * chosen. A name that is cut is shown whole while the tile is pointed at: the tile grows over
 * its neighbours, to the right, or to the left when there is no room at the right. */
const CardTile = memo(function CardTile({
  card,
  place,
  toggle,
  star,
  parts = '',
  events,
}: {
  card: Card
  place: number
  events: TileEvents
  /** The parts of the regions it is in, as their numbers from 1 joined: '13' is parts 1 and 3. */
  parts?: string
  toggle: (card: Card) => void
  star: (card: Card) => void
}) {
  const [wide, setWide] = useState<'' | 'right' | 'left'>('')
  const name = useRef<HTMLSpanElement>(null)
  const liked = !!card.favourite
  const enter = (event: PointerEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>) => {
    const cell = event.currentTarget.closest('[data-cell]')
    if (cell) events.rest?.(card, cell.getBoundingClientRect())
    const label = name.current
    const grid = cell?.parentElement
    if (!label || !cell || !grid || label.scrollWidth <= label.clientWidth) return
    const more = label.scrollWidth - label.clientWidth
    setWide(cell.getBoundingClientRect().right + more > grid.getBoundingClientRect().right ? 'left' : 'right')
  }
  return (
    <div
      data-cell
      className="group relative h-11"
      onContextMenu={(event) => {
        event.preventDefault()
        events.menu(card, event.currentTarget.getBoundingClientRect())
      }}
    >
      {/* The tile and its star grow together when a cut name is shown whole. */}
      <div className={cn('absolute inset-y-0', wide ? 'z-10 w-max min-w-full' : 'w-full', wide === 'left' ? 'right-0' : 'left-0')}>
      <button
        type="button"
        aria-pressed={place > 0}
        title={aboutStyle(card)}
        data-tip-beside
        onClick={() => toggle(card)}
        onPointerEnter={enter}
        onPointerLeave={() => {
          setWide('')
          events.rest?.(null)
        }}
        onFocus={enter}
        onBlur={() => {
          setWide('')
          events.rest?.(null)
        }}
        className={cn(
          'flex h-full w-full items-center gap-2 rounded-lg px-3 text-left outline-none hover:bg-accent focus-visible:bg-accent',
          // Room for the star where it shows; none where it is absent.
          liked ? 'pr-[34px] group-hover:pr-[58px] group-focus-within:pr-[58px]' : 'group-hover:pr-[58px] group-focus-within:pr-[58px]',
          wide && 'shadow-lg',
          place > 0
            ? 'bg-raised shadow-[inset_0_0_0_2px_hsl(var(--chosen))]'
            : 'bg-raised shadow-elevation-1',
        )}
      >
        {/* A card that adds nothing and only holds back: the one thing about a card that
            changes what a click on it does, so it is said on the tile itself. */}
        {!card.prompt && !!card.negative && (
          <span role="img" aria-label={t('only holds back')} title={t('Adds nothing to the prompt, only to the negative prompt')} className="shrink-0 text-sm font-semibold text-muted-foreground">
            −
          </span>
        )}
        <span ref={name} className={cn('min-w-0 flex-1 whitespace-nowrap text-sm font-semibold', !wide && 'truncate')}>
          {card.title}
        </span>
        {place > 0 && <Place place={place} />}
        {parts && (
          <span aria-label={t('In region {0}', parts.split('').join(' and '))} className="flex shrink-0 gap-[2px]">
            {parts.split('').map((number) => (
              <span
                key={number}
                className="flex size-[18px] items-center justify-center rounded-full text-2xs font-bold leading-none tabular-nums text-[hsl(var(--canvas))]"
                style={{ background: regionColor(Number(number) - 1) }}
              >
                {number}
              </span>
            ))}
          </span>
        )}
      </button>
      {/* Beside the tile's button, not in it: a click on them does not choose the card. */}
      <button
        type="button"
        aria-haspopup="menu"
        aria-label={t('More for {0}', card.title)}
        title={t('Preview, and the styles it works with')}
        onClick={(event) => {
          const cell = event.currentTarget.closest('[data-cell]')
          if (cell) events.menu(card, cell.getBoundingClientRect())
        }}
        className="pointer-events-none absolute right-[30px] top-1/2 flex size-[22px] -translate-y-1/2 items-center justify-center rounded-[5px] text-muted-foreground opacity-0 outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
      >
        <MoreHorizontal className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        aria-label={liked ? t('Remove from favourites') : t('Mark as favourite')}
        aria-pressed={liked}
        title={liked ? t('Remove from favourites') : t('Mark as favourite')}
        onClick={() => star(card)}
        className={cn(
          'absolute right-1.5 top-1/2 flex size-[22px] -translate-y-1/2 items-center justify-center rounded-[5px] outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
          liked ? 'text-foreground' : 'pointer-events-none text-muted-foreground opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100',
        )}
      >
        <Star className="size-3.5" fill={liked ? 'currentColor' : 'none'} aria-hidden />
      </button>
      </div>
    </div>
  )
})

/** A card as a tile (M and L): its picture at 3 : 4 with the name along the foot, or, with no
 * picture, a low tile with its name and two lines of what it is. Chosen, it is framed and numbered. */
const PictureTile = memo(function PictureTile({
  card,
  place,
  toggle,
  star,
  parts = '',
  events,
  making = false,
  waiting = '',
}: {
  card: Card
  place: number
  parts?: string
  toggle: (card: Card) => void
  star: (card: Card) => void
  events: TileEvents
  /** A run of card pictures is making this one now, or will (`Waiting · 2nd`). */
  making?: boolean
  waiting?: string
}) {
  const liked = !!card.favourite
  const shown = !!card.picture
  const holds = !card.prompt && !!card.negative
  const menu = (event: { currentTarget: Element }) => {
    const cell = event.currentTarget.closest('[data-cell]')
    if (cell) events.menu(card, cell.getBoundingClientRect())
  }
  return (
    <div
      data-cell
      className={cn('group relative min-w-0', shown ? 'aspect-[3/4]' : 'h-[84px]')}
      onContextMenu={(event) => {
        event.preventDefault()
        menu(event)
      }}
    >
      <button
        type="button"
        aria-pressed={place > 0}
        aria-label={card.title}
        title={aboutStyle(card)}
        data-tip-beside
        onClick={() => toggle(card)}
        className={cn(
          'relative block h-full w-full overflow-hidden rounded-panel text-left shadow-elevation-1 outline-none transition-shadow duration-quick hover:shadow-elevation-2 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
          shown ? 'bg-canvas' : 'bg-raised',
        )}
      >
        {shown ? (
          <>
            <img
              src={api.cardPictureUrl(card, card.pv)}
              alt=""
              loading="lazy"
              onLoad={(event) => arrive(event.currentTarget, `card:${card.source}/${card.name}:${card.pv}`)}
              decoding="async"
              draggable={false}
              className="absolute inset-0 h-full w-full bg-card object-cover"
            />
            <span
              className="absolute inset-x-0 bottom-0 flex items-end gap-1.5 px-2 pb-1.5 pt-7"
              style={{ background: 'linear-gradient(to top, hsl(var(--canvas) / 0.88), hsl(var(--canvas) / 0))' }}
            >
              {holds && (
                <span role="img" aria-label={t('only holds back')} title={t('Adds nothing to the prompt, only to the negative prompt')} className="shrink-0 text-xs font-semibold text-muted-foreground">
                  −
                </span>
              )}
              <span className="line-clamp-2 min-w-0 flex-1 break-words text-xs font-semibold leading-tight">{card.title}</span>
            </span>
          </>
        ) : (
          <>
            {/* A card without a picture: a neutral tile. Its category is said by the heading over the group. */}
            <span className="flex h-full flex-col gap-1 px-3 py-2.5">
              <span className="flex min-w-0 items-start gap-1.5">
                {holds && (
                  <span role="img" aria-label={t('only holds back')} title={t('Adds nothing to the prompt, only to the negative prompt')} className="shrink-0 text-sm font-semibold text-muted-foreground">
                    −
                  </span>
                )}
                <span className={cn('min-w-0 truncate text-sm font-semibold leading-snug', (place > 0 || parts) && 'pr-6')}>{card.title}</span>
              </span>
              <span className={cn('line-clamp-2 min-w-0 break-words text-xs leading-snug text-muted-foreground', parts && 'pr-6')}>{styleWords(card)}</span>
            </span>
          </>
        )}
        {/* The frame is drawn over the picture. */}
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-0 rounded-panel',
            place > 0 ? 'shadow-[inset_0_0_0_2px_hsl(var(--chosen))]' : 'shadow-[inset_0_0_0_1px_hsl(var(--border))]',
          )}
        />
        {(place > 0 || parts) && (
          <span className="absolute right-1.5 top-1.5 flex flex-col items-end gap-1">
            {place > 0 && <Place place={place} />}
            {parts && (
              <span aria-label={t('In region {0}', parts.split('').join(' and '))} className="flex gap-[2px]">
                {parts.split('').map((number) => (
                  <span
                    key={number}
                    className="flex size-4 items-center justify-center rounded-full text-2xs font-bold leading-none tabular-nums text-[hsl(var(--canvas))]"
                    style={{ background: regionColor(Number(number) - 1) }}
                  >
                    {number}
                  </span>
                ))}
              </span>
            )}
          </span>
        )}
        {making && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[hsl(var(--canvas)/0.6)] text-xs font-semibold">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t('Making…')}</span>
        )}
        {!making && waiting && (
          // At the foot, right: the card's name and words at the top stay readable.
          <span data-waiting className="absolute bottom-1.5 right-1.5 rounded-[4px] bg-[hsl(var(--canvas)/0.8)] px-1.5 py-0.5 text-2xs text-muted-foreground">{waiting}</span>
        )}
      </button>
      {/* Beside the tile's button, not in it: a click on them does not choose the card. Left of
          the number of a chosen card. */}
      <span className={cn('absolute top-1.5 flex gap-1', place > 0 || parts ? 'right-8' : 'right-1.5')}>
        {!shown && !making && !waiting && events.make && (
          <button
            type="button"
            aria-label={t('Make its preview')}
            title={t('Make its preview')}
            onClick={(event) => {
              event.stopPropagation()
              events.make?.(card)
            }}
            className="pointer-events-none flex size-6 items-center justify-center rounded-[5px] bg-[hsl(var(--canvas)/0.8)] text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
          >
            <ImagePlus className="size-3.5" aria-hidden />
          </button>
        )}
        <button
          type="button"
          aria-label={t('More for {0}', card.title)}
          title={t('Preview, and the styles it works with')}
          onClick={(event) => {
            event.stopPropagation()
            menu(event)
          }}
          className="pointer-events-none flex size-6 items-center justify-center rounded-[5px] bg-[hsl(var(--canvas)/0.8)] text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
        >
          <MoreHorizontal className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={liked ? t('Remove from favourites') : t('Mark as favourite')}
          aria-pressed={liked}
          title={liked ? t('Remove from favourites') : t('Mark as favourite')}
          onClick={(event) => {
            event.stopPropagation()
            star(card)
          }}
          className={cn(
            'flex size-6 items-center justify-center rounded-[5px] bg-[hsl(var(--canvas)/0.8)] outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
            liked ? 'text-foreground' : 'pointer-events-none text-muted-foreground opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100',
          )}
        >
          <Star className="size-3.5" fill={liked ? 'currentColor' : 'none'} aria-hidden />
        </button>
      </span>
    </div>
  )
})

type Found = { total: number; cards: Card[]; groups: { source: string; category: string; count: number; without?: number }[] }

/** The names of every card of a category (as a pack writes it), page by page. */
async function allCardNames(category: string): Promise<string[]> {
  const names: string[] = []
  for (;;) {
    const answer = await api.findCards('', category, '', names.length)
    names.push(...answer.cards.map((card) => card.name))
    if (!answer.cards.length || names.length >= answer.total) return names
  }
}

/** The words with a token put in at the end, after ", ". */
const withToken = (words: string, token: string) => {
  const base = words.replace(/[\s,]+$/, '')
  return base ? `${base}, ${token}` : token
}

/** `Random style per image` on a category heading: puts {sg:category} into the words, or takes it out. */
function TokenChip({ category, count, words, toggle }: { category: string; count: number; words: string; toggle: (token: string) => void }) {
  const there = holdsToken(words, category)
  return (
    <button
      type="button"
      aria-pressed={there}
      title={there ? t('Remove the random style from the prompt') : t('Each picture draws one of the {0} {0|style|styles} that all packs have in {1}', count, categoryName(category))}
      onClick={() => toggle(`{sg:${category.toLowerCase()}}`)}
      className={cn(
        'ml-1.5 flex h-[22px] shrink-0 items-center gap-1 rounded-[5px] border px-1.5 tracking-normal outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        there ? 'border-chosen/60 text-foreground' : 'border-input text-muted-foreground',
      )}
    >
      {there ? <Check className="size-3 text-chosen" strokeWidth={3} aria-hidden /> : <Dices className="size-3" aria-hidden />}
      {there ? t('In the prompt') : t('Random style per image')}
      {!there && count > 0 && <span className="tabular-nums">{count}</span>}
    </button>
  )
}

/** The words with a token taken out wherever it stands, and the comma that stood with it. */
function withoutToken(words: string, token: string) {
  let rest = words
  for (let at = rest.indexOf(token); at >= 0; at = rest.indexOf(token)) {
    const before = rest.slice(0, at).replace(/,?[ \t]*$/, '')
    const after = rest.slice(at + token.length).replace(/^[ \t]*,?[ \t]*/, '')
    rest = before && after && !before.endsWith('\n') && !after.startsWith('\n') ? `${before}, ${after}` : before + after
  }
  return rest
}

/** How many of the cards stand under each heading (pack and category). */
const groupsOf = (cards: Card[]): Found['groups'] => {
  const counts = new Map<string, Found['groups'][number]>()
  for (const card of cards) {
    const key = `${card.source}\n${card.category}`
    const group = counts.get(key) ?? { source: card.source, category: card.category, count: 0, without: 0 }
    group.count += 1
    if (!card.picture) group.without = (group.without ?? 0) + 1
    counts.set(key, group)
  }
  return [...counts.values()]
}

/** The Compose station: the request put together from cards, with the text as the other way in. */
export function ComposeStation() {
  const request = useStore((state) => state.request)
  // Something is made or waits already: another batch joins the queue.
  const busy = useStore((state) => active(state.jobs).length > 0)
  const loaded = useStore((state) => state.options?.model ?? '')
  const { setRequest, toggleCard, makeSheet } = useStore.getState()
  const [packs, setPacks] = useState<Pack[] | null>(null)
  const [total, setTotal] = useState(0)
  const [source, setSource] = useState(() => keptPack().source)
  const [category, setCategory] = useState(() => keptPack().category)
  // The pack worked in: it stays while the models, the favourites or the presets are looked at.
  const [pack, setPack] = useState(() => keptPack().source)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found>({ total: 0, cards: [], groups: [] })
  // How many favourite cards there are, null until read.
  const [favourites, setFavourites] = useState<number | null>(null)
  const [composed, setComposed] = useState<Composed | null>(null)
  const [failed, setFailed] = useState('')
  // Whether the blocks the setup hides are shown for now.
  const [allBlocks, setAllBlocks] = useState(false)
  const composeSetup = useStore((state) => state.options?.setup)
  const form = useStore((state) => state.openPanel === 'form')
  const setForm = (open: boolean) => useStore.getState().setOpenPanel('form', open)
  const asked = useRef(0)
  const refCount = useStore((state) => state.refCards.length)
  const guideCount = useStore((state) => state.request?.controls?.length ?? 0)
  const [guideView, setGuideView] = useState<GuideView>({ mode: 'none' })
  // The regions open in the middle column; a guide opened closes them, and the reverse.
  const [regionsOpen, setRegionsOpen] = useState(false)
  const regionCount = useStore((state) => state.request?.regions?.prompts.length ?? 0)
  // Where a click on a card puts it while there are regions (`Cards go to`).
  const target = useStore((state) => cardTargetOf(state))
  const blocked = useStore(requestBlock)
  const middle = useStore((state) => state.middle)
  const made = useShownSheets().reduce((sum, sheet) => sum + sheet.pictures.length, 0)
  const { setMiddle } = useStore.getState()
  // Where the grid of cards was left when the results (or an editor) took the middle.
  const gridTop = useRef(0)
  const placeGrid = useCallback((grid: HTMLDivElement | null) => {
    if (grid) grid.scrollTop = gridTop.current
  }, [])
  /** The checkpoint whose tile the shelf opens with selected (the line hint's link). */
  const [shelfSelect, setShelfSelect] = useState('')
  const [tiles, setTilesState] = useState<CardTiles>(storedCardTiles)
  const setTiles = (size: CardTiles) => {
    setTilesState(size)
    try {
      window.localStorage.setItem(CARD_TILES_KEY, size)
    } catch {
      // A browser that keeps nothing: the size holds until the page is left.
    }
  }
  // The card whose menu is open, and the card rested on at S, each with its tile's rectangle.
  const [menu, setMenu] = useState<{ card: Card; rect: DOMRect } | null>(null)
  const [rest, setRest] = useState<{ card: Card; rect: DOMRect } | null>(null)
  const restTimer = useRef(0)
  const [makeAsk, setMakeAsk] = useState<MakeAsk | null>(null)
  const [categoryAsk, setCategoryAsk] = useState<CategoryAsk | null>(null)
  const [pickFrom, setPickFrom] = useState('')
  const run = useCardRun()
  // A search with results offers to make their pictures, in a chip after the count.
  const searching = !!query.trim() && found.total > 0 && source !== REFERENCES && source !== PRESETS && !shelfKind(source)
  const starting = useStarting()
  // One pack shown: its pictures can be made from here too, not only from its menu in the list.
  const onePack = source !== '' && source !== REFERENCES && source !== FAVOURITES && source !== PRESETS && !shelfKind(source) && found.total > 0
  const stamp = useStore((state) => state.cardPictureStamp)
  const events = useMemo<TileEvents>(
    () => ({
      menu: (card, rect) => {
        window.clearTimeout(restTimer.current)
        setRest(null)
        setMenu({ card, rect })
      },
      make: (card) => setMakeAsk({ kind: 'card', card }),
      // At S the picture shows after the pointer has rested half a second.
      rest: (card, rect) => {
        window.clearTimeout(restTimer.current)
        if (!card || !rect || !card.picture) return setRest(null)
        restTimer.current = window.setTimeout(() => setRest({ card, rect }), 500)
      },
    }),
    [],
  )
  useEffect(() => () => window.clearTimeout(restTimer.current), [])
  // A finished download asks for its model on the shelf (the Civitai station).
  useEffect(() => {
    const asked = useStore.getState().shelfAsk
    if (!asked) return
    useStore.setState({ shelfAsk: null })
    useStore.getState().setMiddle('styles')
    setSource(MODELS + asked.kind)
    setShelfSelect(asked.file)
  }, [])
  /** A kind of model on the shelf, in the middle column. */
  const goShelf = (kind: ModelKind) => {
    setSource(MODELS + kind)
    setCategory('')
    setShelfSelect('')
    setMiddle('styles')
    gridTop.current = 0
    setRegionsOpen(false)
    setGuideView({ mode: 'none' })
  }
  useSayPlace(
    regionsOpen
      ? 'Regional Prompter'
      : guideView.mode !== 'none'
        ? 'ControlNet'
        : middle === 'results'
          ? ''
          : shelfKind(source)
            ? KIND_NAMES[shelfKind(source) as ModelKind].many
            : source === REFERENCES
              ? t('Reference images')
              : source === FAVOURITES
                ? t('Favourites')
                : source === PRESETS
                  ? t('Presets')
                  : [source ? packName(source) : t('All packs'), category && categoryName(category)].filter(Boolean).join(' · '),
  )
  /** The styles in the middle column: the pack worked in, unless its styles or the favourites are there. */
  const goStyles = () => {
    if (source === REFERENCES || source === PRESETS || shelfKind(source)) setSource(pack)
    setShelfSelect('')
    setMiddle('styles')
    setRegionsOpen(false)
    setGuideView({ mode: 'none' })
  }
  /** An editor (ControlNet, its picker, Regional Prompter) lies over the middle. */
  const editing = regionsOpen || guideView.mode !== 'none'
  const closeRegions = useCallback(() => setRegionsOpen(false), [])
  const openGuides = (view: GuideView) => {
    setRegionsOpen(false)
    setGuideView(view)
  }

  // Generate pressed over an editor (ControlNet, its picker, Regional Prompter): the editor gives
  // way to the results, or the press seems to have done nothing.
  const toSheet = useStore((state) => state.toSheet)
  useEffect(() => {
    if (!toSheet) return
    setRegionsOpen(false)
    setGuideView({ mode: 'none' })
  }, [toSheet])

  // A guide taken out (or cleared) while it is open: the cards come back.
  useEffect(() => {
    if (guideView.mode === 'edit' && guideView.index >= guideCount) setGuideView({ mode: 'none' })
  }, [guideView, guideCount])

  /** A card chosen in the picker: a new guide on it, or the card or mask of the open one. */
  const picked = (id: string) => {
    if (guideView.mode !== 'pick') return
    const { addGuide, setGuide, options } = useStore.getState()
    // The picture of a ControlNet deleted in the picker takes the ControlNet with it: the one
    // chosen next is a new one, and its settings open, as they would have.
    if (guideView.what === 'new' || !useStore.getState().request?.controls?.[guideView.index]) {
      const made = options?.controls ? newGuide(id, options.controls, baseOfState(useStore.getState())) : null
      const index = made ? addGuide(made) : -1
      setGuideView(index >= 0 ? { mode: 'edit', index } : { mode: 'none' })
      return
    }
    setGuide(guideView.index, guideView.what === 'card' ? { ref: id } : { mask: id })
    setGuideView({ mode: 'edit', index: guideView.index })
  }

  useEffect(() => {
    void useStore.getState().loadReferences()
    api
      .cards()
      .then((answer) => {
        setPacks(answer.packs)
        setTotal(answer.total)
        // The pack kept is gone (or lost its category): the choice falls back to what is there.
        const kept = keptPack()
        const there = answer.packs.filter((entry) => !kept.source || entry.source === kept.source)
        const lost = !there.length
        if (lost || (kept.category && !there.some((entry) => entry.categories.some((one) => one.name === kept.category)))) {
          if (lost) {
            setPack('')
            setSource((now) => (now === kept.source ? '' : now))
          }
          setCategory((now) => (now === kept.category ? '' : now))
          keepPack(lost ? '' : kept.source, '')
        }
      })
      .catch((error: Error) => setFailed(error.message))
    api
      .findCards('', '', '', 0, true)
      .then((answer) => setFavourites(answer.total))
      .catch(() => undefined)
  }, [])

  // The cards shown follow the pack, the category and the search, a moment after the last change.
  useEffect(() => {
    const mine = ++asked.current
    if (source === REFERENCES || source === PRESETS || shelfKind(source)) return
    const liked = source === FAVOURITES
    const timer = window.setTimeout(() => {
      api
        .findCards(liked ? '' : source, liked ? '' : category, query, 0, liked)
        .then((answer) => {
          if (mine !== asked.current) return
          // The favourites come as one list with no groups: their headings are counted here.
          const groups = answer.groups?.length || !liked ? (answer.groups ?? []) : groupsOf(answer.cards)
          setFound({ total: answer.total, cards: answer.cards, groups })
        })
        .catch((error: Error) => setFailed(error.message))
    }, 180)
    return () => window.clearTimeout(timer)
  }, [source, category, query])

  // A card's picture changed (here, in the large view, or a run made one): the tiles shown read
  // theirs again, and the headings their counts.
  const runStep = run ? `${run.id}:${run.state}:${run.done}` : ''
  const seen = useRef({ stamp, runStep })
  useEffect(() => {
    if (seen.current.stamp === stamp && seen.current.runStep === runStep) return
    seen.current = { stamp, runStep }
    if (source === REFERENCES || source === PRESETS || shelfKind(source)) return
    const mine = asked.current
    const liked = source === FAVOURITES
    // /cards/find gives 200 cards a page: as many pages as are shown.
    const pages = liked ? [0] : Array.from({ length: Math.max(1, Math.ceil(found.cards.length / 200)) }, (_, index) => index * 200)
    void Promise.all(pages.map((offset) => api.findCards(liked ? '' : source, liked ? '' : category, query, offset, liked)))
      .then((answers) => {
        if (mine !== asked.current) return
        const fresh = new Map(answers.flatMap((answer) => answer.cards).map((card) => [keyOf(card), card]))
        setFound((now) => {
          const cards = now.cards.map((card) => {
            const read = fresh.get(keyOf(card))
            return read
              ? { ...card, picture: read.picture, pv: read.pv, pictureAt: read.pictureAt, pictureModel: read.pictureModel, pictureSeed: read.pictureSeed, stylegrid: read.stylegrid, made: read.made, hidden: read.hidden }
              : card
          })
          return { ...now, cards, groups: liked ? groupsOf(cards) : (answers[0].groups ?? now.groups) }
        })
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, runStep])

  /** Mark a card a favourite or take the mark off: at once on the page, then on the server. In
   *  the favourites, a card whose star is taken off leaves the list at once, with Undo. */
  const shownSource = useRef(source)
  shownSource.current = source
  const star = useCallback((card: Card) => {
    const favourite = !card.favourite
    const leaving = !favourite && shownSource.current === FAVOURITES
    const flip = (value: boolean) =>
      setFound((now) => ({ ...now, cards: now.cards.map((entry) => (same(entry, card) ? { ...entry, favourite: value } : entry)) }))
    let place = -1
    if (leaving) {
      setFound((now) => {
        place = now.cards.findIndex((entry) => same(entry, card))
        const cards = now.cards.filter((entry) => !same(entry, card))
        return { ...now, total: Math.max(0, now.total - 1), cards, groups: groupsOf(cards) }
      })
    } else flip(favourite)
    setFavourites((now) => (now === null ? now : now + (favourite ? 1 : -1)))
    const putBack = () => {
      setFound((now) => {
        if (now.cards.some((entry) => same(entry, card))) return now
        const cards = [...now.cards]
        cards.splice(place < 0 ? cards.length : Math.min(place, cards.length), 0, { ...card, favourite: true })
        return { ...now, total: now.total + 1, cards, groups: groupsOf(cards) }
      })
      setFavourites((now) => (now === null ? now : now + 1))
    }
    api.favouriteCard(card.source, card.name, favourite).then(
      () => {
        if (!leaving) return
        const notice = t('{0} is no longer a favourite.', card.name)
        useStore.setState({
          notice,
          noticeUndo: {
            notice,
            run: () => {
              putBack()
              api.favouriteCard(card.source, card.name, true).catch((error: Error) => setFailed(error.message))
            },
          },
        })
      },
      (error: Error) => {
        if (leaving) putBack()
        else {
          flip(!favourite)
          setFavourites((now) => (now === null ? now : now + (favourite ? -1 : 1)))
        }
        setFailed(error.message)
      },
    )
  }, [])

  const more = () => {
    const mine = asked.current
    void api.findCards(source, category, query, found.cards.length).then((answer) => {
      if (mine === asked.current) setFound((now) => ({ total: answer.total, cards: [...now.cards, ...answer.cards], groups: answer.groups ?? now.groups }))
    })
  }

  // What the text and the cards give together, shown before a sheet is asked for: the LoRA
  // chips are in the words as they will be sent.
  const prompt = useStore((state) => (state.request ? sendable(state, state.request).prompt : ''))
  const negative = request?.negative ?? ''
  const cards = request?.cards ?? []
  const cardsKey = cards.map(keyOf).join('\n\n')
  useEffect(() => {
    const timer = window.setTimeout(() => {
      api
        .compose(prompt, negative, cards)
        .then(setComposed)
        .catch((error: Error) => setFailed(error.message))
    }, 220)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt, negative, cardsKey])

  // Each category of every pack, by its name in lower case (as a token names it): how it is
  // written, and how many cards all packs have of it, which is what {sg:...} draws from.
  const categories = useMemo(() => {
    const made = new Map<string, { shown: string; names: string[]; count: number }>()
    for (const pack of packs ?? []) {
      for (const entry of pack.categories) {
        const key = entry.name.toLowerCase()
        const now = made.get(key) ?? { shown: entry.name, names: [], count: 0 }
        if (!now.names.includes(entry.name)) now.names.push(entry.name)
        now.count += entry.count
        made.set(key, now)
      }
    }
    return made
  }, [packs])
  // The card names of a category a slice token needs, read once per category.
  // null while it is being read, or when it could not be.
  const [named, setNamed] = useState<Record<string, string[] | null>>({})
  const words = request?.prompt ?? ''
  const tokens = useMemo(() => tokensOf(words), [words])
  const variants = useMemo(() => variantsOf(words), [words])
  const wildcardLists = useStore((state) => state.options?.wildcards)
  useEffect(() => {
    for (const token of tokens) {
      const known = categories.get(token.category)
      if (!token.spec || !known || token.category in named) continue
      setNamed((now) => ({ ...now, [token.category]: null }))
      void Promise.all(known.names.map((name) => allCardNames(name)))
        .then((lists) => setNamed((now) => ({ ...now, [token.category]: lists.flat() })))
        .catch(() => undefined)
    }
  }, [tokens, categories, named])

  // The chips' marks: the pictures of the chosen cards and of the cards in parts.
  const markOf = useCardMarks([...cards, ...(request?.regions?.cards?.flat() ?? [])])

  // The chip of a chosen style being dragged, and the one it is over.
  const [dragged, setDragged] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const noModel = useStore((state) => !!state.options && !state.options.models.length)
  const tipo = useStore((state) => !!state.options?.tipo?.length)
  if (!request) return null
  const title = (card: CardRef) => composed?.used.find((entry) => same(entry, card))
  // The words or a card are enough: the prompt as it will be comes a moment later.
  const ready = !!prompt.trim() || cards.length > 0 || !!composed?.prompt.trim()
  /** Why Generate cannot be pressed, '' when it can. */
  const why = blocked || (noModel ? t('No model is installed to make pictures with.') : ready ? '' : t('Write a prompt or choose a style to generate.'))
  /** A chosen style put in the place of another: the order is that of the prompt. */
  const moveCard = (from: number, to: number) => {
    if (from === to || to < 0 || to >= cards.length) return
    const next = [...cards]
    next.splice(to, 0, ...next.splice(from, 1))
    setRequest({ cards: next })
  }
  /** The place of each chosen card in the prompt, by pack and name. */
  const places = new Map(cards.map((card, index) => [keyOf(card), index + 1]))
  const sizes = new Map(found.groups.map((group) => [`${group.source}\n${group.category}`, group.count]))
  const withoutOf = new Map(found.groups.map((group) => [`${group.source}\n${group.category}`, group.without ?? 0]))
  // The parts each card is in, by pack and name: its badges on the tile.
  const inParts = new Map<string, string>()
  request.regions?.cards?.forEach((list, index) => {
    for (const card of list) inParts.set(keyOf(card), (inParts.get(keyOf(card)) ?? '') + String(index + 1))
  })
  const partNames = request.regions ? namesOf(request.regions) : []
  const settings = settingsSentence(request, loaded, regionCount)
  const samplingLabels = onLabels(useStore.getState().options, request)
  const limits = useStore.getState().options?.limits.count

  /** Where a random style goes: the words of the part `Styles go to` names, else the prompt. */
  const part = target >= 0 && request.regions ? target : -1
  const targetWords = part >= 0 && request.regions ? request.regions.prompts[part] : request.prompt
  const hasToken = (words: string, token: string) => words.toLowerCase().includes(token.toLowerCase())
  /** Put a random style's token at the end of the words, or take it out, with Undo. */
  const toggleToken = (token: string, from = part) => {
    const now = useStore.getState().request
    if (!now) return
    const words = from >= 0 && now.regions ? now.regions.prompts[from] : now.prompt
    const there = tokensOf(words).find((one) => one.text.toLowerCase() === token.toLowerCase())
    const next = there ? withoutToken(words, there.text) : withToken(words, token)
    const write = (text: string) => {
      const after = useStore.getState().request
      if (!after) return
      if (from >= 0) {
        if (after.regions) setRequest({ regions: { ...after.regions, prompts: after.regions.prompts.map((old, index) => (index === from ? text : old)) } })
      } else setRequest({ prompt: text })
    }
    write(next)
    const notice = there ? t('Removed: {0}', there.text) : from >= 0 ? t('Added to region {0}: {1}', from + 1, token) : t('Added: {0}', token)
    const run = () => {
      write(words)
      useStore.setState({ notice: '', noticeUndo: null })
    }
    useStore.setState({ error: '', notice, noticeUndo: { notice, run } })
  }
  // What each token of the words draws: the tooltip of its chip.
  const tokenLines = tokens.map((token) => {
    const known = categories.get(token.category)
    const names = named[token.category]
    const count = !known ? null : !token.spec ? known.count : names ? sliceOf(names, token.category, token.spec).length : null
    return tokenLine(token, !!known || !packs, count, known?.shown ?? token.category)
  })
  // And one for each variant, {a|b}, and wildcard list, __name__.
  for (const variant of variants) tokenLines.push(variantLine(variant, wildcardLists?.lists ?? null, wildcardLists?.folder ?? ''))
  const skipped = tokenLines.filter((line) => line.skipped)

  // The grid: a heading where the pack or the category changes, then the cards of that group.
  // In a group the styles with a picture come first; those without lie under them as low tiles.
  const cells: React.ReactNode[] = []
  let before = ''
  let low: React.ReactNode[] = []
  const layLow = () => {
    if (!low.length || tiles === 'S') return
    cells.push(
      <div key={`words:${before}`} className="col-span-full grid gap-[6px]" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${WORD_TILE_WIDTH[tiles]}px, 1fr))` }}>
        {low}
      </div>,
    )
    low = []
  }
  for (const card of found.cards) {
    const group = `${card.source}\n${card.category}`
    if (group !== before) {
      layLow()
      before = group
      cells.push(
        <h3
          key={`group:${group}`}
          onContextMenu={(event) => {
            event.preventDefault()
            setCategoryAsk({ category: card.category, source: card.source, x: event.clientX, y: event.clientY })
          }}
          className="col-span-full mt-3 flex h-7 items-center gap-2 text-xs text-muted-foreground first:mt-0">
          <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: categoryColor(card.category) }} />
          <span className="text-base font-semibold text-foreground">{categoryName(card.category)}</span>
          <span className="text-sm tabular-nums">{sizes.get(group) ?? ''}</span>
          {(source === '' || source === FAVOURITES) && <span>· {packName(card.source)}</span>}
          <TokenChip category={card.category} count={categories.get(card.category.toLowerCase())?.count ?? 0} words={targetWords} toggle={toggleToken} />
          {/* At the far end: it makes the previews of the tiles, and changes nothing in the prompt. */}
          <span className="ml-auto">
            <MakeChip
              without={withoutOf.get(group) ?? 0}
              making={!!run && run.label === `Card pictures · ${card.category}`}
              onClick={() => setMakeAsk({ kind: 'category', source: card.source, category: card.category })}
            />
          </span>
        </h3>,
      )
    }
    const shared = {
      card,
      place: places.get(keyOf(card)) ?? 0,
      parts: inParts.get(keyOf(card)) ?? '',
      toggle: toggleCard,
      star,
      events,
    }
    const runs = runPlace(run, card)
    if (tiles === 'S') cells.push(<CardTile key={keyOf(card)} {...shared} />)
    else (card.picture ? cells : low).push(<PictureTile key={keyOf(card)} {...shared} making={runs?.making} waiting={runs?.waiting} />)
  }
  layLow()

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {packs && (
        <PackList
          packs={packs}
          total={total}
          references={refCount}
          favourites={favourites}
          pack={pack}
          source={middle === 'results' || regionsOpen || guideView.mode !== 'none' ? ELSEWHERE : source}
          category={category}
          make={setMakeAsk}
          askCategory={setCategoryAsk}
          choose={(nextSource, nextCategory) => {
            setSource(nextSource)
            setCategory(nextCategory)
            if (![REFERENCES, FAVOURITES, PRESETS].includes(nextSource) && !shelfKind(nextSource)) {
              setPack(nextSource)
              keepPack(nextSource, nextCategory)
            }
            setShelfSelect('')
            setMiddle('styles')
            gridTop.current = 0
            // What was chosen takes the middle: an editor left over it would hide it.
            setRegionsOpen(false)
            setGuideView({ mode: 'none' })
          }}
        />
      )}
      <CategoryMenu
        ask={categoryAsk}
        count={categories.get(categoryAsk?.category.toLowerCase() ?? '')?.count ?? 0}
        holds={(token) => hasToken(targetWords, token)}
        onClose={() => setCategoryAsk(null)}
        onToken={toggleToken}
        onPick={setPickFrom}
        onPreviews={(ask) => setMakeAsk({ kind: 'category', source: ask.source, category: ask.category })}
      />
      <PickStyles
        category={pickFrom}
        read={async (category) => (await Promise.all((categories.get(category.toLowerCase())?.names ?? [category]).map((name) => allCardNames(name)))).flat()}
        onClose={() => setPickFrom('')}
        onToken={toggleToken}
      />
      <MakeDialog ask={makeAsk} onClose={() => setMakeAsk(null)} />
      <main className="flex min-w-0 flex-1 flex-col">
        {failed && (
          <p role="alert" className="shrink-0 border-b bg-destructive/15 px-4 py-1.5 text-xs text-destructive">
            {failed}
          </p>
        )}
        {/* The middle: the styles to choose from, or what was made. An editor of a region or a guide
            lies over either; a press on a tab closes it. */}
        <div data-middle className="nx-middle relative z-10 shrink-0 border-b">
        {/* What does not fit goes to a second line: a small window or one Windows enlarges. */}
        <div className="flex min-h-11 flex-wrap items-center justify-end gap-x-3 gap-y-1.5 px-4 py-1">
          <ToggleGroup
            label={t('What the middle shows')}
            className="mr-auto shrink-0"
            value={editing ? 'editor' : middle}
            onValueChange={(next) => {
              if (next === 'editor') return
              setRegionsOpen(false)
              setGuideView({ mode: 'none' })
              // Over an editor the tab says Styles, and that is where it leads.
              if (next === 'styles' && editing) return goStyles()
              setMiddle(next)
            }}
            items={[
              { value: 'styles', label: editing ? t('Styles') : shelfKind(source) ? KIND_NAMES[shelfKind(source) as ModelKind].many : source === REFERENCES ? t('Reference images') : source === FAVOURITES ? t('Favourites') : source === PRESETS ? t('Presets') : t('Styles'), hint: t('Styles, models, presets and reference images to choose from') },
              { value: 'results', label: <>{t('Results')}{made > 0 && <span className="tabular-nums text-muted-foreground">{made}</span>}</>, hint: t('The pictures made, newest first') },
            ]}
          />
          {middle === 'results' && !regionsOpen && guideView.mode === 'none' && <ResultsBar />}
        </div>
        </div>
        {regionsOpen ? (
          <RegionEditor whole={composed?.prompt ?? prompt} onBack={closeRegions} />
        ) : guideView.mode === 'edit' ? (
          <GuideEditor
            key={guideView.index}
            index={guideView.index}
            onBack={() => setGuideView({ mode: 'none' })}
            onPick={(what) => setGuideView({ mode: 'pick', what, index: guideView.index })}
          />
        ) : guideView.mode === 'pick' ? (
          <PickForGuide
            title={guideView.what === 'mask' ? t('Pick a mask for ControlNet {0}', guideView.index + 1) : t('Pick the picture for ControlNet {0}', guideView.index + 1)}
            about={
              guideView.what === 'mask'
                ? t('ControlNet acts only where this picture is white.')
                : t('The new picture repeats the pose, lines or depth of this one. Add a file or click a picture below: it is connected at once.')
            }
            onPick={picked}
            onBack={() => setGuideView(guideView.what === 'new' ? { mode: 'none' } : { mode: 'edit', index: guideView.index })}
          />
        ) : middle === 'results' ? (
          <Sheets />
        ) : shelfKind(source) ? (
          <Shelf
            kind={shelfKind(source) as ModelKind}
            select={shelfSelect}
            onShowCheckpoint={(file) => {
              setShelfSelect(file)
              setSource(MODELS + 'checkpoints')
            }}
          />
        ) : source === REFERENCES ? (
          <ReferenceGrid />
        ) : source === PRESETS ? (
          <PresetList />
        ) : starting ? (
          <Starters />
        ) : packs && packs.length === 0 ? (
          <div className="m-auto max-w-md p-8 text-center text-sm text-muted-foreground">
            <p className="text-foreground">{t('Write a prompt on the right and press Generate.')}</p>
            <p className="mt-2">
              {t('No style packs found.')}{' '}
              {t('A pack is a styles CSV file. Put packs into the')}{' '}<code>{t('styles')}</code> {' '}{t('folder of NyxDiffusion, or beside the engine\'s own')}{' '}
              <code>{t('styles.csv')}</code>{t(', and open this station again. The text on the right works without them.')}</p>
          </div>
        ) : (
          <>
            <div className="flex shrink-0 items-center gap-3 px-4 pt-[10px]">
              <input
                type="search"
                aria-label={t('Find a style')}
                className={cn(FIELD, 'min-w-[160px] max-w-[420px] shrink-[4]')}
                value={query}
                placeholder={t('Find a style by its name, its description or its tags')}
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
              />
              {/* While pictures are made the run line takes the room: the count keeps its numbers, the hint goes. */}
              <span
                title={t('The number on a chosen style is its place in the prompt.')}
                className={cn(
                  'text-xs tabular-nums text-muted-foreground',
                  run ? 'shrink-0 whitespace-nowrap' : searching || onePack ? 'min-w-0 truncate' : 'min-w-0 flex-1 truncate',
                )}
              >
                {t('{0} {0|style|styles} · {1} chosen', found.total, cards.length)}</span>
              {onePack && !searching && !run && (
                <>
                  <MakeChip without={0} making={false} label={t('Make previews for the pack…')} onClick={() => setMakeAsk({ kind: 'pack', source, name: packName(source) })} />
                  <span className="flex-1" />
                </>
              )}
              {searching && !run && (
                <>
                  <MakeChip
                    without={0}
                    making={false}
                    label={t('Make previews for these {0}', counted(found.total))}
                    onClick={() =>
                      setMakeAsk({
                        kind: 'search',
                        words: query.trim(),
                        source: source === FAVOURITES ? '' : source,
                        category,
                        favourites: source === FAVOURITES,
                      })
                    }
                  />
                  <span className="flex-1" />
                </>
              )}
              {run && (
                <span className="ml-auto flex min-w-0 items-center gap-2 text-xs tabular-nums">
                  <span className={cn('min-w-0 truncate', run.state === 'paused' && 'text-muted-foreground')} title={jobLine(run)}>
                    {jobLine(run)}
                  </span>
                  <Button variant="outline" size="sm" className="shrink-0" onClick={() => void useStore.getState().cancel(run.id)}>
                    {t('Stop')}</Button>
                </span>
              )}
              <TileSizes label={t('Size of the tiles')} value={tiles} sizes={['S', 'M', 'L'] as CardTiles[]} onChange={setTiles} title={(size) => t('Tiles at least {0} pixels wide', CARD_TILE_WIDTH[size])} />
            </div>
            {request.regions && (
              <div role="toolbar" aria-label={t('Styles go to')} className="mx-4 mt-2 flex h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-secondary px-2">
                <span className="mr-1 shrink-0 text-xs text-muted-foreground">{t('Styles go to')}</span>
                {[-1, ...request.regions.prompts.map((_, index) => index)].map((place) => (
                  <button
                    key={place}
                    type="button"
                    aria-pressed={target === place}
                    title={place < 0 ? 'Alt+0' : `Alt+${place + 1}`}
                    onClick={() => useStore.getState().setCardTarget(place)}
                    className={cn(
                      'inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                      target === place ? 'border-foreground/60 bg-background font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    {place >= 0 && <span aria-hidden className="size-[10px] rounded-full" style={{ background: regionColor(place) }} />}
                    {place < 0 ? t('Whole frame') : partNames[place]}
                  </button>
                ))}
                <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
                  {t('A click puts a style into')}{' '}{target < 0 ? t('the whole frame') : t('region {0} · {1}', target + 1, partNames[target])}
                </span>
              </div>
            )}
            <div
              ref={placeGrid}
              onScroll={(event) => (gridTop.current = event.currentTarget.scrollTop)}
              className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-2"
              onKeyDown={(event) => {
                // Alt+0 the whole frame, Alt+1 to Alt+4 a part, while the grid has focus.
                const number = /^Digit([0-4])$/.exec(event.code)?.[1]
                if (!event.altKey || number === undefined || !request.regions) return
                const place = Number(number) - 1
                if (place >= request.regions.prompts.length) return
                event.preventDefault()
                useStore.getState().setCardTarget(place)
              }}
            >
              {packs && found.total === 0 ? (
                <p className="p-8 text-center text-sm text-muted-foreground">
                  {source === FAVOURITES && !query.trim()
                    ? t('No favourite styles yet. Mark one with the star on its tile.')
                    : t('No style matches. Try fewer words or another pack.')}
                </p>
              ) : (
                <div className="grid gap-[6px]" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_TILE_WIDTH[tiles]}px, 1fr))` }}>
                  {cells}
                </div>
              )}
              {found.cards.length < found.total && (
                <div className="mt-3 flex justify-center">
                  <Button variant="outline" size="sm" onClick={more}>
                    {t('Show more ({0} left)', found.total - found.cards.length)}</Button>
                </div>
              )}
            </div>
            <CardMenu
              chosen={cards}
              categories={packs?.find((entry) => entry.source === menu?.card.source)?.categories.map((one) => one.name) ?? []}
              onToggle={toggleCard}
              onCategory={(of, name) => {
                setSource(of)
                setPack(of)
                setCategory(name)
                setQuery('')
                keepPack(of, name)
                gridTop.current = 0
              }}
              card={menu?.card ?? null} anchor={menu?.rect ?? null} onClose={() => setMenu(null)} onMake={(card) => setMakeAsk({ kind: 'card', card })} />
            {tiles === 'S' && <HoverPicture card={rest?.card ?? null} anchor={rest?.rect ?? null} />}
          </>
        )}
      </main>
      <aside
        className={cn('flex shrink-0 flex-col border-l bg-card', form ? 'w-[420px]' : 'w-[360px]')}
        onKeyDown={(event) => {
          // Esc goes back from the settings to the prompt; in a list or a box open over them it closes that alone.
          if (event.key === 'Escape' && form && !event.defaultPrevented && !document.querySelector('[role="listbox"], [role="dialog"]')) return setForm(false)
          // Ctrl+Enter anywhere in the request makes it, as the button does.
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.defaultPrevented) return
          event.preventDefault()
          if (!why) void makeSheet()
        }}
      >
        {form && <RequestForm onClose={() => setForm(false)} />}
        {/* Kept behind the settings, as it was left. */}
        <div className={cn('scroll-thin min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3', form ? 'hidden' : 'flex')}>
          <div className="-my-1 flex items-center gap-2">
            <h2 className="text-base font-semibold">{t('Prompt and settings')}</h2>
            <span className="ml-auto">
              <ClearButton />
            </span>
          </div>
          {(() => {
            // The blocks in the setup's order (lib/layout.ts). A hidden block keeps what it holds,
            // and the request is made with it: said at the end of the column, with a way to show them.
            const block: Record<string, ReactNode> = {
              cards: (
                <>
                <div className="flex flex-col gap-1.5">
                  <BlockOpen label={t('Styles')} count={cards.length} action={t('Choose styles')} onClick={goStyles}>
                    {cards.length > 0 && (
                      <button type="button" aria-label={t('Remove all styles')} title={t('Remove all styles')} className={ICON_GHOST} onClick={() => setRequest({ cards: [] })}>
                        <X aria-hidden />
                      </button>
                    )}
                  </BlockOpen>
                  {(cards.length > 0 || tokens.length > 0) && (
                    <ul className="flex flex-wrap gap-1">
                      {tokens.map((token) => (
                        <li key={token.text} className="max-w-full">
                          <button
                            type="button"
                            aria-label={t('Remove the random style {0}', token.text)}
                            title={`${tokenLines.find((line) => line.text.includes(token.text))?.text ?? token.text}\n${t('Click to remove.')}`}
                            onClick={() => toggleToken(token.text, -1)}
                            className="flex h-[26px] max-w-full items-center gap-1.5 rounded-[13px] border border-dashed border-chosen/55 px-2 text-xs outline-none hover:bg-chosen/15 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                          >
                            {token.kind === 'sgd' ? <Shuffle className="size-3.5 shrink-0" aria-hidden /> : <Dices className="size-3.5 shrink-0" aria-hidden />}
                            <span className="truncate">{t('random: {0}', categoryName(categories.get(token.category)?.shown ?? token.category))}</span>
                            <span aria-hidden className="text-muted-foreground">
                              ×
                            </span>
                          </button>
                        </li>
                      ))}
                      {cards.map((card, index) => {
                        const known = title(card)
                        return (
                          <li
                            key={keyOf(card)}
                            className={cn('max-w-full rounded-[13px]', dragged === index && 'opacity-40', dragged !== null && dragged !== index && over === index && 'ring-2 ring-chosen')}
                            onDragOver={(event) => {
                              if (dragged === null) return
                              event.preventDefault()
                              event.dataTransfer.dropEffect = 'move'
                              setOver(index)
                            }}
                            onDrop={(event) => {
                              if (dragged === null) return
                              event.preventDefault()
                              moveCard(dragged, index)
                              setDragged(null)
                            }}
                          >
                            <button
                              type="button"
                              data-style-chip
                              draggable={cards.length > 1}
                              onDragStart={(event) => {
                                event.dataTransfer.effectAllowed = 'move'
                                event.dataTransfer.setData('text/plain', known?.title ?? card.name)
                                setDragged(index)
                                setOver(null)
                              }}
                              onDragEnd={() => setDragged(null)}
                              onKeyDown={(event) => {
                                if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
                                event.preventDefault()
                                moveCard(index, index + (event.key === 'ArrowLeft' ? -1 : 1))
                              }}
                              aria-label={t('Remove {0}, number {1} in the prompt', known?.title ?? card.name, index + 1)}
                              title={
                                t('{0} · {1}. Click to remove.', categoryName(known?.category ?? ''), packName(card.source)) +
                                (cards.length > 1 ? `\n${t('Drag to change the order in the prompt, or press Alt+← and Alt+→.')}` : '')
                              }
                              onClick={() => toggleCard(card)}
                              className="flex h-[26px] max-w-full items-center gap-1.5 rounded-[13px] border border-chosen/55 pl-1 pr-2 text-xs outline-none hover:bg-chosen/15 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                            >
                              {cards.length > 1 && <GripVertical className="-ml-0.5 -mr-1 size-3.5 shrink-0 cursor-grab text-muted-foreground" aria-hidden />}
                              <Place place={index + 1} />
                              <CardMark card={markOf(card) ?? card} category={markOf(card)?.category ?? known?.category ?? ''} />
                              <span className="truncate">{known?.title ?? card.name}</span>
                              <span aria-hidden className="text-muted-foreground">
                                ×
                              </span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
                {request.regions?.cards?.some((list) => list.length) && (
                  <div className="-mt-1 flex flex-col gap-1">
                    {request.regions.cards.map((list, index) =>
                      list.length ? (
                        <div key={index} className="flex flex-wrap items-center gap-1">
                          <Badge index={index} size={16} />
                          <span className="mr-1 text-xs text-muted-foreground">{partNames[index]}</span>
                          {list.map((card) => (
                            <button
                              key={keyOf(card)}
                              type="button"
                              aria-label={t('Remove {0} from region {1}', cardTitle(card.name), index + 1)}
                              title={t('{0}. Click to remove from region {1}.', packName(card.source), index + 1)}
                              onClick={() => {
                                const regions = useStore.getState().request?.regions
                                if (!regions?.cards) return
                                const cards = regions.cards.map((own, place) => (place === index ? own.filter((entry) => !same(entry, card)) : own))
                                setRequest({ regions: { ...regions, cards: cards.some((own) => own.length) ? cards : undefined } })
                              }}
                              className="flex h-[26px] max-w-full items-center gap-1.5 rounded-[13px] border pl-1 pr-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                              style={{ borderColor: regionColor(index, 0.55) }}
                            >
                              <CardMark card={markOf(card) ?? card} category={markOf(card)?.category ?? ''} />
                              <span className="truncate">{cardTitle(card.name)}</span>
                              <span aria-hidden className="text-muted-foreground">
                                ×
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : null,
                    )}
                  </div>
                )}
                </>
              ),
              loras: (
                <>
                <LorasBlock onAdd={() => goShelf('loras')} />
                </>
              ),
              references: (
                <>
                <ChosenReferences />
                </>
              ),
              guides: (
                <>
                <GuidesBlock
                  open={!regionsOpen && guideView.mode === 'edit' ? guideView.index : null}
                  onOpen={(index) => openGuides({ mode: 'edit', index })}
                  onClose={() => setGuideView({ mode: 'none' })}
                  onAdd={() => openGuides({ mode: 'pick', what: 'new', index: guideCount })}
                />
                </>
              ),
              regions: (
                <>
                <RegionsBlock
                  open={regionsOpen}
                  onOpen={() => {
                    setGuideView({ mode: 'none' })
                    setRegionsOpen(true)
                  }}
                  onClose={closeRegions}
                />
                </>
              ),
              words: (
                <>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="compose-prompt" className="text-sm font-medium" title={t('Goes before the styles. You can write everything here without using styles.')}>
                    {t('Prompt')}
                  </label>
                    <TagDrop>
                      <WordsField
                        id="compose-prompt"
                        rows={6}
                        className={AREA}
                        value={request.prompt}
                        cards
                        spellCheck={false}
                        placeholder={t('Tags or a sentence: who, how many, what is happening')}
                        onChange={(text) => setRequest({ prompt: text })}
                        // A LoRA tag typed or pasted here becomes a chip when the field is left.
                        onBlur={() => useStore.getState().takeTags()}
                      />
                    </TagDrop>
                </div>
                {tipo && (
                  <button
                    type="button"
                    disabled={!request.prompt.trim()}
                    onClick={() => void useStore.getState().writeOut()}
                    title={t('TIPO adds tags or continues your sentences. Each press generates new text; Undo restores the previous text.')}
                    className={cn(QUIET_LINK, '-mt-2 self-start rounded')}
                  >
                    {t('Write it out')}</button>
                )}
                {/* Only what will not be drawn: no such pack, style or list. */}
                {skipped.length > 0 && (
                  <ul aria-label={t('What the prompt asks for and is not here')} className="-mt-2 flex flex-col gap-0.5 text-xs leading-snug text-warning">
                    {skipped.map((line) => (
                      <li key={line.text} className="break-words">
                        {line.text}
                      </li>
                    ))}
                  </ul>
                )}
                </>
              ),
              negative: (
                <Fold keep="nyxdiffusion.panel.negative" label={t('Negative prompt')} summary={request.negative.trim()}>
                  <WordsField
                    aria-label={t('Negative prompt')}
                    rows={3}
                    className={AREA}
                    value={request.negative}
                    spellCheck={false}
                    onChange={(text) => setRequest({ negative: text })}
                  />
                </Fold>
              ),
              prompt: (
                <FinalPrompt
                  composed={composed}
                  requestKey={`${prompt}\n${negative}\n${cardsKey}`}
                  named={(category) => categoryName(categories.get(category.toLowerCase())?.shown ?? category)}
                />
              ),
            }
            const inUse: Record<string, boolean> = {
              loras: !!request.loras?.length,
              references: request.refs.length > 0,
              guides: !!request.controls?.length,
              regions: !!request.regions,
              words: !!request.prompt.trim(),
              negative: !!request.negative.trim(),
            }
            const parts = arranged('compose', composeSetup)
            const hidden = parts.filter((part) => part.hidden)
            const used = hidden.filter((part) => inUse[part.id]).length
            return (
              <>
                {parts
                  .filter((part) => allBlocks || !part.hidden)
                  .map((part) => (
                    <Fragment key={part.id}>{block[part.id]}</Fragment>
                  ))}
                {hidden.length > 0 && (
                  <button
                    type="button"
                    className={cn(
                      'self-start text-xs outline-none hover:underline focus-visible:underline',
                      used && !allBlocks ? 'text-warning' : 'text-muted-foreground hover:text-foreground',
                    )}
                    onClick={() => setAllBlocks(!allBlocks)}
                  >
                    {allBlocks
                      ? t('Hide optional blocks again')
                      : used
                        ? t('{0} hidden {0|block|blocks} in use: show them', used)
                        : t('Show the {0} {0|block|blocks} hidden in Settings', hidden.length)}
                  </button>
                )}
              </>
            )
          })()}
        </div>
        <div className="flex shrink-0 flex-col gap-2 border-t px-4 py-3">
          <div className="flex">
            <button
              type="button"
              aria-expanded={form}
              aria-label={t('Generation settings: {0}{1}. Press to change them.', settings, samplingLabels ? ` · ${samplingLabels}` : '')}
              title={t('Checkpoint, size, steps, CFG, sampler and the rest')}
              onClick={(event) => {
                // The sampling options' part of the sentence opens the form at them.
                if ((event.target as Element).closest('[data-sampling-part]')) {
                  useStore.getState().setSamplingOpen(true)
                  setForm(true)
                } else setForm(!form)
              }}
              className={cn(
                'flex min-h-[30px] min-w-0 flex-1 items-center gap-2 rounded-md border border-input px-2 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                form && 'bg-accent text-foreground',
              )}
            >
              <Settings2 className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 leading-snug tabular-nums">
                <span className="block font-medium text-foreground">{t('Generation settings')}</span>
                <span className="line-clamp-2">
                {settings}
                {samplingLabels && (
                  <span data-sampling-part className="hover:underline">
                    {' '}
                    · {samplingLabels}
                  </span>
                )}
                </span>
              </span>
              <ChevronDown className="size-3.5 shrink-0" aria-hidden />
            </button>
          </div>
          <HiddenInUse onOpen={() => setForm(true)} />
          <div className="flex items-center gap-2">
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              {t('Pictures')}<NumberStepper whole label={t('Pictures')} min={limits?.[0]} max={limits?.[1]} value={request.count} onChange={(count) => setRequest({ count })} className="h-9 w-[92px] text-foreground" />
            </span>
            <Button
              className="h-9 min-w-0 flex-1"
              aria-disabled={why ? true : undefined}
              aria-describedby={why ? 'why-not' : undefined}
              aria-label={busy ? t('Add {0} to the queue', request.count) : t('Generate {0}', request.count)}
              onClick={() => !why && void makeSheet()}
              title={why || t('Ctrl+Enter in the prompt')}
            >
              {/* The words of the label without the number: `Generate` alone is the station's name, a noun in some languages. */}
              {busy ? t('Add to the queue') : t('Generate {0}', '').trim()}
            </Button>
            <CancelJob />
          </div>
          {why && <p id="why-not" className="text-xs leading-snug text-muted-foreground">{why}</p>}
        </div>
      </aside>
    </div>
  )
}
