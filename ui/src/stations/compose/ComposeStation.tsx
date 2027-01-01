import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { Check, ChevronDown, Dices, ImagePlus, Loader2, MoreHorizontal, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Pin, Play, Settings2, Plus, Star, TriangleAlert, Upload } from 'lucide-react'

import { api } from '@/api'
import { MoreOnScroll } from '@/components/ui/more'
import { Button, ICON_GHOST, QUIET_LINK } from '@/components/ui/button'
import { BatchRow } from '@/components/BatchFields'
import { TourHint, TourOffer } from '@/components/Tour'
import { dropOffer } from '@/lib/tour'
import { FoldAll, FoldButton } from '@/components/ui/fold'
import { useFolds } from '@/lib/folds'
import { Select, TileSizes, ToggleGroup } from '@/components/ui/controls'
import { keptWidth, PullEdge } from '@/components/PullEdge'
import { useSayPlace } from '@/lib/headerPlace'
import { foldPanel, useSidePanels, type Side } from '@/lib/sidePanels'
import { packName } from '@/lib/packName'
import { CancelJob, ClearButton, HiddenInUse, RequestForm, ResultsBar, Sheets, useShownSheets } from '@/components/Sheet'
import { active, counted, jobLine } from '@/components/Shell'
import { TagDrop } from '@/components/TagDrop'
import { categoryColor, categoryName } from '@/lib/category'
import { arrive } from '@/lib/motion'
import { settingsSentence } from '@/lib/loras'
import { onLabels } from '@/lib/sampling'
import { namesOf, regionColor } from '@/lib/regions'
import { cardTitle, categoryOf, drawFrom, holdsToken, packWord, sliceOf, tokenLine, tokensOf, variantLine, variantsOf } from '@/lib/tokens'
import { focusTile, moveInTiles } from '@/lib/tileKeys'
import { pinNames } from '@/lib/pins'
import { cn } from '@/lib/utils'
import { styleTags } from '@/lib/styleTags'
import { described, styleWords } from '@/lib/styleWords'
import { WordsField } from '@/components/WordsField'
import { weighed } from '@/lib/weights'
import { cardTargetOf, controlBaseOf, familyOf, requestBlock, useStore } from '@/store'
import type { Card, CardGroup, CardRef, Composed, ModelKind, Pack } from '@/types'

import { CardMark, HoverPicture, useCardMarks } from '@/components/CardMark'
import { PinnedRecipes } from './PinnedRecipes'
import { CardMenu, MakeChip, MakeDialog, runPlace, useCardRun, type MakeAsk } from './CardPictures'
import { addPacks, deleteOwn, OWN_PACK, StyleDialog, type StyleAsk } from './OwnStyle'
import { CategoryMenu, PickStyles, type CategoryAsk } from './CategoryMenu'
import { FinalPrompt } from './FinalPrompt'
import { GuideEditor, GuidesBlock, newGuide, guideOfPose } from './Guides'
import { ChipsBlock } from './Chips'
import { ChosenReferences, PickForGuide, ReferenceGrid } from './References'
import { Badge, RegionEditor, RegionsBlock } from './Regions'
import { PresetList, usePresetCount } from './Presets'
import { KIND_NAMES, Shelf } from './Shelf'
import { Starters, useStarting } from './Starters'
import { SearchField } from '@/components/ui/search'
import { listed, t } from '@/lib/i18n'
import { arranged } from '@/lib/layout'

/** What the middle column shows besides the cards: a guide open, or the reference cards to pick one for a guide from. */
type GuideView = { mode: 'none' } | { mode: 'edit'; index: number } | { mode: 'pick'; what: 'new' | 'card' | 'mask'; index: number }

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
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
/** A style as each pack that has it names it: one tile stands for all of them. */
const copiesOf = (card: Card): CardRef[] => (card.copies ?? [card.source]).map((source) => ({ source, name: card.name }))

/** A category of the list: its name, '' for all of them, null while none is chosen: no style is listed then. */
type Chosen = string | null
/** The pack last chosen, kept in the browser: the list works in it until another is chosen. Its
 * category is kept for this window alone: a start of the program opens none. */
const PACK_KEY = 'nyxdiffusion.pack'
const CATEGORY_KEY = 'nyxdiffusion.category'
const keptPack = (): { source: string; category: Chosen } => {
  try {
    const kept = JSON.parse(window.localStorage.getItem(PACK_KEY) ?? 'null') as { source?: unknown } | null
    return { source: typeof kept?.source === 'string' ? kept.source : '', category: window.sessionStorage.getItem(CATEGORY_KEY) }
  } catch {
    return { source: '', category: null }
  }
}
let referencesShown = 0
const keepPack = (source: string, category: Chosen) => {
  try {
    window.localStorage.setItem(PACK_KEY, JSON.stringify({ source }))
    if (category === null) window.sessionStorage.removeItem(CATEGORY_KEY)
    else window.sessionStorage.setItem(CATEGORY_KEY, category)
  } catch {
    // A browser that keeps nothing: the choice holds until the page is left.
  }
}
/** Where the list was left for another station: which one, how far down, and how many of its styles were read. */
let leftAt = { place: '', top: 0, count: 0 }
/** In place of a pack's file name: the middle shows none of the list (the results, an editor). */
const ELSEWHERE = '\u0000elsewhere'
/** In place of a pack's name in the choice of packs: every pack. */
const ALL_PACKS = '*'

/** The button that folds a side panel, in its heading. */
function FoldPanel({ side, label, onFold }: { side: Side; label: string; onFold: () => void }) {
  const Icon = side === 'left' ? PanelLeftClose : PanelRightClose
  return (
    <button type="button" data-fold={side} aria-expanded aria-label={label} title={t('{0}. Styles and Results each remember this.', label)} className={cn(ICON_GHOST, 'shrink-0')} onClick={onFold}>
      <Icon aria-hidden />
    </button>
  )
}

/** What a folded side panel leaves in its place: the way back, and what is needed without opening it. */
function FoldedPanel({ side, label, onOpen, children }: { side: Side; label: string; onOpen: () => void; children?: ReactNode }) {
  const Icon = side === 'left' ? PanelLeftOpen : PanelRightOpen
  return (
    <div data-folded={side} className={cn('flex w-10 shrink-0 flex-col items-center bg-card py-2', side === 'left' ? 'border-r' : 'border-l')}>
      <button type="button" data-fold={side} aria-expanded={false} aria-label={label} title={label} className={ICON_GHOST} onClick={onOpen}>
        <Icon aria-hidden />
      </button>
      {children}
    </div>
  )
}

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
  together,
  references,
  favourites,
  pack,
  source,
  category,
  choose,
  make,
  askCategory,
  onNewStyle,
  onAddPack,
  folded,
  onFold,
}: {
  packs: Pack[]
  /** The different styles of all packs together, and of each category. */
  together: Together
  references: number
  favourites: number | null
  /** The pack worked in, '' for all of them; `source` is what the grid shows, which may be none. */
  pack: string
  source: string
  category: Chosen
  choose: (source: string, category: string) => void
  /** Make pictures for a pack or for the favourites. */
  make: (ask: MakeAsk) => void
  /** The menu of a category, on the right button. */
  askCategory: (ask: CategoryAsk) => void
  onNewStyle: () => void
  onAddPack: () => void
  /** Folded away: kept as it is, out of sight. */
  folded: boolean
  onFold: () => void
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
  const total = together.total
  // By the alphabet, as they are read: a category is found without reading them all.
  const categories = useMemo(
    () => [...(chosen ?? together).categories].sort((a, b) => categoryName(a.name).localeCompare(categoryName(b.name))),
    [together, chosen],
  )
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
    <div className={cn('relative min-h-0 max-w-[40%] shrink-0', folded ? 'hidden' : 'flex')} style={{ width }}>
      <nav aria-label={t('Style packs')} className="scroll-thin flex w-full min-w-0 flex-col gap-0.5 overflow-y-auto border-r bg-card p-2">
        <div className="sticky -top-2 z-10 -mt-2 flex shrink-0 items-center gap-0.5 bg-card pt-2">
          <h3 className="mr-auto px-2 pb-1 pt-1.5 text-sm font-semibold text-foreground">{t('Models')}</h3>
          <FoldPanel side="left" label={t('Fold the list away')} onFold={onFold} />
        </div>
        {KINDS.map((kind) => row(kind, KIND_NAMES[kind].many, counts[kind]?.length ?? null, source === MODELS + kind, () => choose(MODELS + kind, '')))}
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
        <div className="flex items-center gap-0.5 pb-1 pt-1.5">
          <h3 className="mr-auto px-2 text-sm font-semibold text-foreground">{t('Styles')}</h3>
          <button type="button" aria-label={t('New style…')} title={t('New style from the prompt as it is written')} className={ICON_GHOST} onClick={onNewStyle}>
            <Plus aria-hidden />
          </button>
          <button type="button" aria-label={t('Add a pack from a file…')} title={t('Add a CSV pack')} className={ICON_GHOST} onClick={onAddPack}>
            <Upload aria-hidden />
          </button>
        </div>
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

/** The size of the card tiles: S a line with the name, M a picture at 3 : 4 or the name and what it is,
 * L that and what the style writes: its tags with their weights, and its negative. Kept in the
 * browser, apart from Pick's. */
type CardTiles = 'S' | 'M' | 'L'
const CARD_TILES_KEY = 'nyxdiffusion.cardTiles'
const CARD_TILE_WIDTH: Record<CardTiles, number> = { S: 150, M: 132, L: 200 }
/** A style without a picture is a low tile, wide enough for a line of words. */
const WORD_TILE_WIDTH = { M: 200, L: 280 }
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
    `${card.title} · ${categoryName(card.category)} · ${(card.copies ?? [card.source]).map(packName).join(', ')}`,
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
          <span aria-label={t('In region {0}', listed(parts.split('')))} className="flex shrink-0 gap-[2px]">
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

/** The tags a large tile shows: the rest is told by its tooltip. */
const TILE_TAGS = 14

/** What a style writes, on a large tile: its tags, each with its weight where it has one, and its negative. */
function StyleWrites({ card, className }: { card: Card; className?: string }) {
  const { tags, count } = useMemo(() => styleTags(card.prompt, TILE_TAGS), [card.prompt])
  const less = useMemo(() => styleTags(card.negative, TILE_TAGS), [card.negative])
  const line = (list: typeof tags) =>
    list.map((tag, index) => (
      <Fragment key={index}>
        {index > 0 && ', '}
        {tag.text}
        {tag.weight !== 1 && <span className="tabular-nums text-muted-foreground">:{tag.weight}</span>}
      </Fragment>
    ))
  return (
    <span className={cn('flex min-w-0 flex-col gap-1 text-xs leading-snug', className)}>
      {tags.length > 0 && (
        <span data-tags className="line-clamp-3 min-w-0 break-words">
          {line(tags)}
          {count > tags.length && ' …'}
        </span>
      )}
      {less.tags.length > 0 && (
        <span data-negative className="line-clamp-2 min-w-0 break-words text-muted-foreground">
          <span className="font-semibold">{t('Negative: {0}', '').trim()}</span> {line(less.tags)}
          {less.count > less.tags.length && ' …'}
        </span>
      )}
    </span>
  )
}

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
  full = false,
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
  /** L: with what the style writes. */
  full?: boolean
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
      className={cn('group relative min-w-0', full ? 'flex min-h-[84px]' : shown ? 'aspect-[3/4]' : 'h-[84px]')}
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
          'relative overflow-hidden rounded-panel text-left shadow-elevation-1 outline-none transition-shadow duration-quick hover:shadow-elevation-2 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
          // Tiles of one row are as tall as the tallest of them.
          full ? 'flex min-w-0 flex-1 flex-col' : 'block h-full w-full',
          shown && !full ? 'bg-canvas' : 'bg-raised',
        )}
      >
        {shown ? (
          <>
            <span className={cn('block', full ? 'relative aspect-[3/4] w-full shrink-0 overflow-hidden bg-canvas' : 'absolute inset-0')}>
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
            </span>
            {full && <StyleWrites card={card} className="px-2.5 py-2" />}
          </>
        ) : (
          <>
            {/* A card without a picture: a neutral tile. Its category is said by the heading over the group. */}
            <span className={cn('flex flex-col gap-1 px-3 py-2.5', !full && 'h-full')}>
              <span className="flex min-w-0 items-start gap-1.5">
                {holds && (
                  <span role="img" aria-label={t('only holds back')} title={t('Adds nothing to the prompt, only to the negative prompt')} className="shrink-0 text-sm font-semibold text-muted-foreground">
                    −
                  </span>
                )}
                <span className={cn('min-w-0 truncate text-sm font-semibold leading-snug', (place > 0 || parts) && 'pr-6')}>{card.title}</span>
              </span>
              {/* At L its words are written out under it: said again as a description, they would stand twice. */}
              {(!full || described(card)) && (
                <span className={cn('line-clamp-2 min-w-0 break-words text-xs leading-snug text-muted-foreground', parts && 'pr-6')}>{styleWords(card)}</span>
              )}
              {full && <StyleWrites card={card} />}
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
              <span aria-label={t('In region {0}', listed(parts.split('')))} className="flex gap-[2px]">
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

/** `shut`: the categories that were folded when it was read, whose styles are not among `cards`. */
type Found = { total: number; cards: Card[]; groups: CardGroup[]; shut: string[] }
type Together = { total: number; categories: Pack['categories'] }

/** Every different style of a category (as a pack writes it), page by page: its name, and the
 * words of the packs that have it. */
type Named = { name: string; packs: string[] }
async function allCardNames(category: string): Promise<Named[]> {
  const found: Named[] = []
  for (;;) {
    const answer = await api.findCards('', category, '', found.length)
    found.push(...answer.cards.map((card) => ({ name: card.name, packs: (card.copies ?? [card.source]).map(packWord) })))
    if (!answer.cards.length || found.length >= answer.total) return found
  }
}

/** The words with a token put in at the end, after ", ". */
const withToken = (words: string, token: string) => {
  const base = words.replace(/[\s,]+$/, '')
  return base ? `${base}, ${token}` : token
}

/** `Random style per image` on a category heading: puts {sg:category} into the words, or takes it
 * out. While one pack is looked at (`source`), its styles alone are drawn: {sg:category@pack}. */
function TokenChip({ category, source, count, words, toggle }: { category: string; source: string; count: number; words: string; toggle: (token: string) => void }) {
  const from = drawFrom(category, source)
  const there = holdsToken(words, from)
  return (
    <button
      type="button"
      aria-pressed={there}
      title={there ? t('Remove the random style from the prompt') : from.length > category.length ? t('Each picture draws one of the {0} {0|style|styles} that {1} has in {2}', count, packName(source), categoryName(category)) : t('Each picture draws one of the {0} {0|style|styles} that all packs have in {1}', count, categoryName(category))}
      onClick={() => toggle(`{sg:${from}}`)}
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

/** The headings after a style has left the list. */
const lessOne = (groups: CardGroup[], card: Card) =>
  groups
    .map((group) => (group.category === card.category ? { ...group, count: group.count - 1, without: group.without - (card.picture ? 0 : 1) } : group))
    .filter((group) => group.count > 0 || group.category !== card.category)

const NOTHING: Found = { total: 0, cards: [], groups: [], shut: [] }
/** How long an answer may take before the styles shown are dimmed, and how long typing rests before it is searched for, ms. */
const DIM_AFTER = 120
const TYPING = 120

/** The stars still on their way to the server: the list of favourites waits for them. */
let starring: Promise<unknown> = Promise.resolve()

/** The Compose station: the request put together from cards, with the text as the other way in. */
export function ComposeStation() {
  const request = useStore((state) => state.request)
  // Something is made or waits already: another batch joins the queue.
  const busy = useStore((state) => active(state.jobs).length > 0)
  const loaded = useStore((state) => state.options?.model ?? '')
  const { setRequest, toggleCard, makeSheet } = useStore.getState()
  const [packs, setPacks] = useState<Pack[] | null>(null)
  const [together, setTogether] = useState<Together>({ total: 0, categories: [] })
  const [source, setSource] = useState(() => keptPack().source)
  const [category, setCategory] = useState<Chosen>(() => keptPack().category)
  // The pack worked in: it stays while the models, the favourites or the presets are looked at.
  const [pack, setPack] = useState(() => keptPack().source)
  const [query, setQuery] = useState('')
  // The styles listed; null until the first answer.
  const [answered, setFound] = useState<Found | null>(null)
  // Nothing chosen to list: neither a category nor all of them, and nothing is searched.
  const listed = source !== REFERENCES && source !== PRESETS && !shelfKind(source)
  const empty = listed && source !== FAVOURITES && category === null && !query.trim()
  const found = (!empty && answered) || NOTHING
  // Styles looked for by oneself: no need of an offer to be shown the way.
  useEffect(() => {
    if (listed && !empty) dropOffer()
  }, [listed, empty])
  // Among all packs, the pack each category is narrowed to.
  const [within, setWithin] = useState<Record<string, string>>({})
  // Other styles are on their way: those shown stay, dimmed.
  const [waiting, setWaiting] = useState(false)
  // Counts up to have the list read anew.
  const [reread, setReread] = useState(0)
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
  // The side panels folded away for what the middle shows.
  const folded = useSidePanels((state) => state[middle])
  const fold = (side: Side, away: boolean) => {
    foldPanel(middle, side, away)
    // The button pressed is gone: its other half takes the focus.
    window.requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>(`[data-fold="${side}"]`)].find((one) => one.getClientRects().length)?.focus({ preventScroll: true }))
  }
  // Where the grid of cards was left when the results (or an editor) took the middle.
  const gridTop = useRef(leftAt.place === `${source}\n${category ?? ''}\n` ? leftAt.top : 0)
  const gridBox = useRef<HTMLDivElement | null>(null)
  const placeGrid = useCallback((grid: HTMLDivElement | null) => {
    gridBox.current = grid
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
  const [pickFrom, setPickFrom] = useState<CategoryAsk | null>(null)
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
    setCategory((now) => now && '')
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

  const referencesAsk = useStore((state) => state.referencesAsk)
  useEffect(() => {
    if (referencesAsk === referencesShown) return
    referencesShown = referencesAsk
    setSource(REFERENCES)
    setRegionsOpen(false)
    setGuideView({ mode: 'none' })
  }, [referencesAsk])

  // ControlNet or Regional Prompter asked for from elsewhere: brought into sight, with the keys on it. Nothing is opened.
  const blockAsk = useStore((state) => state.blockAsk)
  useEffect(() => {
    if (!blockAsk) return
    useStore.setState({ blockAsk: '' })
    foldPanel(middle, 'right', false)
    let tries = 0
    const look = () => {
      const block = document.querySelector<HTMLElement>(`[data-block="${blockAsk}"]`)
      // The panel may be on its way: folded out, or its layout changed.
      if (!block?.getClientRects().length) return void (tries++ < 20 && window.setTimeout(look, 50))
      block.scrollIntoView({ block: 'center' })
      block.querySelector('button')?.focus({ preventScroll: true })
      block.classList.add('nx-found')
      window.setTimeout(() => block.classList.remove('nx-found'), 2000)
    }
    window.setTimeout(look, 0)
  }, [blockAsk, middle])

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
  const picked = (id: string, as?: 'pose' | 'depth') => {
    if (guideView.mode !== 'pick') return
    const { addGuide, setGuide, options } = useStore.getState()
    // The picture of a ControlNet deleted in the picker takes the ControlNet with it: the one
    // chosen next is a new one, and its settings open, as they would have.
    if (guideView.what === 'new' || !useStore.getState().request?.controls?.[guideView.index]) {
      const made = options?.controls ? newGuide(id, options.controls, controlBaseOf(useStore.getState())) : null
      const index = made ? addGuide(as ? guideOfPose(made, as, options!.controls!, controlBaseOf(useStore.getState())) : made) : -1
      setGuideView(index >= 0 ? { mode: 'edit', index } : { mode: 'none' })
      return
    }
    const guide = useStore.getState().request!.controls![guideView.index]
    setGuide(guideView.index, guideView.what === 'mask' ? { mask: id }
      : as && options?.controls ? { ...guideOfPose(guide, as, options.controls, controlBaseOf(useStore.getState())), ref: id } : { ref: id })
    setGuideView({ mode: 'edit', index: guideView.index })
  }

  /** The packs read anew after one of them has changed here. */
  const packsChanged = () => {
    void api
      .cards()
      .then((answer) => {
        setPacks(answer.packs)
        setTogether(answer.together)
        setNamed({})
        setReread((now) => now + 1)
      })
      .catch((error: Error) => setFailed(error.message))
    void countFavourites()
  }
  /** The styles of a pack in the middle, from their top. */
  const showPack = (of: string, name = '') => {
    setSource(of)
    setPack(of)
    setCategory(name)
    setQuery('')
    keepPack(of, name)
    setShelfSelect('')
    setMiddle('styles')
    gridTop.current = 0
    setRegionsOpen(false)
    setGuideView({ mode: 'none' })
  }
  const [styleAsk, setStyleAsk] = useState<StyleAsk | null>(null)
  const packFile = useRef<HTMLInputElement>(null)
  const styleOf = (card: Card) => ({ title: card.title, category: card.category, prompt: card.prompt, negative: card.negative, description: card.description })

  useEffect(() => {
    void useStore.getState().loadReferences()
    api
      .cards()
      .then((answer) => {
        setPacks(answer.packs)
        setTogether(answer.together)
        // The pack kept is gone (or lost its category): the choice falls back to what is there.
        const kept = keptPack()
        const there = answer.packs.filter((entry) => !kept.source || entry.source === kept.source)
        const lost = !there.length
        if (lost || (kept.category && !there.some((entry) => entry.categories.some((one) => one.name === kept.category)))) {
          if (lost) {
            setPack('')
            setSource((now) => (now === kept.source ? '' : now))
          }
          setCategory((now) => (now === kept.category ? now && '' : now))
          keepPack(lost ? '' : kept.source, kept.category && '')
        }
      })
      .catch((error: Error) => setFailed(error.message))
    void countFavourites()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const liked = source === FAVOURITES
  // Each category of all packs narrowed to one of them; a pack open is a filter already.
  const narrowed = useMemo(() => (source === '' || source === FAVOURITES ? within : {}), [source, within])
  // Folded categories; a search and a category chosen by itself open what they show.
  const folds = useFolds('styles', query.trim() || category ? `${query.trim()}\n${category}` : '')
  const shut = folds.folded
  const shutKey = [...shut].sort().join('\n')
  const ask = (offset: number) => (liked ? starring : Promise.resolve()).then(() => api.findCards(liked ? '' : source, liked ? '' : (category ?? ''), query, offset, liked, narrowed, false, shut)).then((answer) => ({ ...answer, shut }))
  /** /cards/find gives 200 cards a page: as many pages as are shown. */
  const askShown = (count = found.cards.length) =>
    Promise.all(Array.from({ length: Math.max(1, Math.ceil(count / 200)) }, (_, index) => ask(index * 200)))
      .then((answers): Found => ({ total: answers[0].total, cards: answers.flatMap((answer) => answer.cards), groups: answers[0].groups, shut }))
  // The cards shown follow the pack, the category and the search: at once, or a moment after the
  // last key while a search is typed.
  const place = `${source}\n${category ?? ''}\n${query}`
  const last = useRef({ query, place })
  const notFound = useRef('')
  const [adding, setAdding] = useState(false)
  const [stopped, setStopped] = useState(false) // the next part did not come
  useEffect(() => {
    const mine = ++asked.current
    setStopped(false)
    if (!listed) return
    if (empty) {
      setFound(null)
      last.current = { query, place }
      return
    }
    const typing = query !== last.current.query && !!query.trim()
    const dim = window.setTimeout(() => setWaiting(true), DIM_AFTER + (typing ? TYPING : 0))
    const timer = window.setTimeout(
      () => {
        const first = last.current.place !== place
        ;(first ? ask(0) : askShown(answered ? undefined : leftAt.place === place ? leftAt.count : 0))
          .then((answer) => {
            if (mine !== asked.current) return
            setFound({ total: answer.total, cards: answer.cards, groups: answer.groups, shut: answer.shut })
            // Another list begins at its top; the same one narrowed or read anew stays where it was.
            if (last.current.place !== place && gridBox.current) gridBox.current.scrollTop = 0
            last.current = { query, place }
            // What this list itself complained of is over.
            setFailed((now) => (now === notFound.current ? '' : now))
          })
          .catch((error: Error) => {
            if (mine !== asked.current) return
            notFound.current = error.message
            setFailed(error.message)
          })
          .finally(() => {
            if (mine !== asked.current) return
            window.clearTimeout(dim)
            setWaiting(false)
          })
      },
      typing ? TYPING : 0,
    )
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(dim)
      setWaiting(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, category, query, narrowed, reread, shutKey])

  // Another station and back: the list is where it was, once its styles are there again.
  const listing = !!answered
  useLayoutEffect(() => {
    if (listing && gridBox.current) gridBox.current.scrollTop = gridTop.current
  }, [listing])
  const shown = useRef({ place, count: 0 })
  shown.current = { place, count: found.cards.length }
  useEffect(
    () => () => {
      leftAt = { ...shown.current, top: gridTop.current }
    },
    [],
  )

  // A card's picture changed (here, in the large view, or a run made one): the pages shown are
  // read again.
  const runStep = run ? `${run.id}:${run.state}:${run.done}` : ''
  const seen = useRef({ stamp, runStep })
  useEffect(() => {
    if (seen.current.stamp === stamp && seen.current.runStep === runStep) return
    seen.current = { stamp, runStep }
    if (!listed || empty) return
    const mine = asked.current
    void askShown()
      .then((answer) => {
        if (mine === asked.current) setFound(answer)
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, runStep])

  const countFavourites = () =>
    api
      .findCards('', '', '', 0, true)
      .then((answer) => setFavourites(answer.total))
      .catch(() => undefined)
  /** Mark a card a favourite or take the mark off: at once on the page, then on the server. A
   *  tile that stands for several packs loses the star of each. In the favourites, a card whose
   *  star is taken off leaves the list at once, with Undo. */
  const shownSource = useRef(source)
  shownSource.current = source
  const star = useCallback((card: Card) => {
    const favourite = !card.favourite
    const leaving = !favourite && shownSource.current === FAVOURITES
    const stars = favourite || !card.likedIn?.length ? [card.source] : card.likedIn
    const mark = (value: boolean) => {
      const kept = Promise.all(stars.map((source) => api.favouriteCard(source, card.name, value)))
      starring = Promise.all([starring, kept.catch(() => undefined)])
      return kept
    }
    const again = () => {
      setReread((now) => now + 1)
      void countFavourites()
    }
    setFound((now) => {
      if (!now) return now
      if (!leaving) return { ...now, cards: now.cards.map((entry) => (same(entry, card) ? { ...entry, favourite, ...(entry.copies && { likedIn: favourite ? stars : [] }) } : entry)) }
      if (!now.cards.some((entry) => same(entry, card))) return now
      return { total: now.total - 1, cards: now.cards.filter((entry) => !same(entry, card)), groups: lessOne(now.groups, card), shut: now.shut }
    })
    setFavourites((now) => (now === null ? now : now + (favourite ? 1 : -1)))
    mark(favourite).then(
      () => {
        void countFavourites()
        if (!leaving) return
        const notice = t('{0} is no longer a favourite.', card.name)
        useStore.setState({
          notice,
          noticeUndo: {
            notice,
            run: () =>
              void mark(true)
                .catch((error: Error) => setFailed(error.message))
                .then(again),
          },
        })
      },
      (error: Error) => {
        setFailed(error.message)
        again()
      },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const more = () => {
    const mine = asked.current
    setAdding(true)
    setStopped(false)
    ask(found.cards.length)
      .then((answer) => {
        if (mine !== asked.current) return
        setFound((now) => ({ total: answer.total, cards: [...(now ?? NOTHING).cards, ...answer.cards], groups: answer.groups, shut: answer.shut }))
        setFailed((now) => (now === notFound.current ? '' : now))
      })
      .catch((error: Error) => {
        if (mine !== asked.current) return
        notFound.current = error.message
        setStopped(true)
        setFailed(error.message)
      })
      .finally(() => setAdding(false))
  }

  // What the text and the cards give together, shown before a sheet is asked for.
  const prompt = request?.prompt ?? ''
  const negative = request?.negative ?? ''
  const cards = request?.cards ?? []
  const cardsKey = cards.map(keyOf).join('\n\n')
  useEffect(() => {
    let gone = false
    const timer = window.setTimeout(() => {
      api
        .compose(prompt, negative, cards)
        .then((answer) => !gone && setComposed(answer))
        .catch((error: Error) => !gone && setFailed(error.message))
    }, 220)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt, negative, cardsKey, reread])

  // Each category of every pack, by its name in lower case (as a token names it): how it is
  // written, and how many different styles all packs have of it, which is what {sg:...} draws from.
  const categories = useMemo(() => {
    const made = new Map<string, { shown: string; names: string[]; count: number }>()
    for (const entry of together.categories) {
      const now = made.get(entry.name.toLowerCase()) ?? { shown: entry.name, names: [], count: 0 }
      made.set(entry.name.toLowerCase(), { ...now, names: [...now.names, entry.name], count: now.count + entry.count })
    }
    return made
  }, [together])
  /** How many styles of a category (in any case) a pack has, by its file's name or its word in a token. */
  const inPack = (pack: string, category: string) =>
    (packs?.find((entry) => entry.source === pack || packWord(entry.source) === pack)?.categories ?? [])
      .filter((entry) => entry.name.toLowerCase() === category.toLowerCase())
      .reduce((sum, entry) => sum + entry.count, 0)
  /** What a random style of a category is drawn from: the pack looked at, else all of them. */
  const drawnFrom = (category: string, pack: string) => (packWord(pack) ? inPack(pack, category) : (categories.get(category.toLowerCase())?.count ?? 0))
  /** A token's category as it is read: "Hair", or "Hair · My pack". */
  const tokenName = (written: string) => {
    const { category, pack } = categoryOf(written.toLowerCase(), (one) => categories.has(one))
    const from = pack && packs?.find((entry) => packWord(entry.source) === pack)?.source
    return [categoryName(categories.get(category)?.shown ?? category), pack && packName(from || pack)].filter(Boolean).join(' · ')
  }
  // The card names of a category a slice token needs, read once per category.
  // null while it is being read, or when it could not be.
  const [named, setNamed] = useState<Record<string, Named[] | null>>({})
  const words = request?.prompt ?? ''
  const tokens = useMemo(() => tokensOf(words).map((token) => ({ ...token, from: categoryOf(token.category, (one) => categories.has(one)) })), [words, categories])
  const variants = useMemo(() => variantsOf(words), [words])
  const wildcardLists = useStore((state) => state.options?.wildcards)
  useEffect(() => {
    for (const { spec, from } of tokens) {
      const known = categories.get(from.category)
      if (!spec || !known || from.category in named) continue
      setNamed((now) => ({ ...now, [from.category]: null }))
      void Promise.all(known.names.map((name) => allCardNames(name)))
        .then((lists) => setNamed((now) => ({ ...now, [from.category]: lists.flat() })))
        .catch(() => undefined)
    }
  }, [tokens, categories, named])

  // The chips' marks: the pictures of the chosen cards and of the cards in parts.
  const markOf = useCardMarks([...cards, ...(request?.regions?.cards?.flat() ?? [])])

  const noModel = useStore((state) => !!state.options && !state.options.models.length)
  const pins = useStore((state) => state.pins)
  const tipo = useStore((state) => !!state.options?.tipo?.length)
  if (!request) return null
  const title = (card: CardRef) => composed?.used.find((entry) => same(entry, card))
  // The words or a card are enough: the prompt as it will be comes a moment later.
  /** Whether the model in the form has no use for a thing the form offers. */
  const deaf = (what: 'noNegative' | 'noWeights') => !!useStore.getState().options?.sampledAs?.[what]?.includes(familyOf(useStore.getState()))
  const ready = !!prompt.trim() || cards.length > 0 || !!composed?.prompt.trim()
  /** Why Generate cannot be pressed, '' when it can. */
  const why = blocked || (noModel ? t('No model is installed to make pictures with.') : ready ? '' : t('Write a prompt or choose a style to generate.'))
  /** The place of each chosen card in the prompt, by pack and name. */
  const places = new Map(cards.map((card, index) => [keyOf(card), index + 1]))
  // The parts each card is in, by pack and name: its badges on the tile.
  const inParts = new Map<string, string>()
  request.regions?.cards?.forEach((list, index) => {
    for (const card of list) inParts.set(keyOf(card), (inParts.get(keyOf(card)) ?? '') + String(index + 1))
  })
  const partNames = request.regions ? namesOf(request.regions) : []
  const settings = settingsSentence(request, loaded, regionCount)
  const samplingLabels = onLabels(useStore.getState().options, request)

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
    const { category, pack } = token.from
    const known = categories.get(category)
    const here = pack ? inPack(pack, category) : (known?.count ?? 0)
    const names = named[category]?.filter((one) => !pack || one.packs.includes(pack)).map((one) => one.name)
    const count = !known ? null : !token.spec ? here : names ? sliceOf(names, category, token.spec).length : null
    if (pack && known && !here) return { text: t('{0} Pack {1} has no category {2}. Skipped.', token.text, pack, known.shown), skipped: true }
    return tokenLine(token, !!known || !packs, count, known?.shown ?? category)
  })
  // And one for each variant, {a|b}, and wildcard list, __name__.
  for (const variant of variants) tokenLines.push(variantLine(variant, wildcardLists ?? null))
  const skipped = tokenLines.filter((line) => line.skipped)
  /** What the chip of a random style says: its category, and in the tooltip what it draws from. */
  const randomOf = (text: string) => {
    const at = tokens.findIndex((token) => token.text.toLowerCase() === text)
    const token = tokens[at] ?? tokensOf(text)[0]
    return { label: token ? tokenName(token.category) : text, tip: tokenLines[at]?.text ?? text }
  }

  // The grid: a heading for each category, then its cards. In a group the styles with a picture
  // come first; those without lie under them as low tiles.
  const cells: ReactNode[] = []
  let at = 0
  /** Styles of open categories still to be read. */
  const left = found.total - found.cards.length - found.groups.reduce((sum, group) => sum + (found.shut.includes(group.category) ? group.count : 0), 0)
  for (const group of found.groups) {
    // Folded when the list was read: none of its styles came with it.
    const away = found.shut.includes(group.category)
    const open = !shut.includes(group.category)
    const mine = away ? [] : found.cards.slice(at, at + group.count)
    // A heading whose styles are still to be read comes with them; one with none (its category
    // narrowed to a pack where nothing matches) stays, or the choice of its pack could not be changed.
    if (!away && !mine.length && (group.count > 0 || (left > 0 && at >= found.cards.length))) break
    if (!away) at += group.count
    const only = narrowed[group.category] ?? ''
    // The pack looked at: the one open, or the one this category is narrowed to.
    const pack = liked ? only : source || only
    const tilesOf: ReactNode[] = []
    const low: ReactNode[] = []
    for (const card of open ? mine : []) {
      const copies = copiesOf(card)
      const shared = {
        card,
        place: copies.map((one) => places.get(keyOf(one)) ?? 0).find(Boolean) ?? 0,
        parts: [...new Set(copies.flatMap((one) => (inParts.get(keyOf(one)) ?? '').split('')))].sort().join(''),
        toggle: toggleCard,
        star,
        events,
      }
      const runs = runPlace(run, card)
      if (tiles === 'S') tilesOf.push(<CardTile key={keyOf(card)} {...shared} />)
      else (card.picture ? tilesOf : low).push(<PictureTile key={keyOf(card)} {...shared} making={runs?.making} waiting={runs?.waiting} full={tiles === 'L'} />)
    }
    cells.push(
      <h3
        key={`group:${group.category}`}
        onContextMenu={(event) => {
          event.preventDefault()
          setCategoryAsk({ category: group.category, source: pack, favourites: liked, x: event.clientX, y: event.clientY })
        }}
        className="col-span-full mt-3 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground first:mt-0">
        <FoldButton open={open} onToggle={() => folds.toggle(group.category)} className="max-w-[80%] shrink-0">
          <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: categoryColor(group.category) }} />
          <span className="min-w-0 truncate text-base font-semibold text-foreground" title={categoryName(group.category)}>{categoryName(group.category)}</span>
          <span className="text-sm tabular-nums">{group.count}</span>
        </FoldButton>
        {(source === '' || liked) &&
          (group.packs.length > 1 || only ? (
            <Select
              small
              label={t('Pack for {0}', categoryName(group.category))}
              title={only || t('Show the styles of one pack in this category')}
              className="h-[22px] w-auto min-w-[104px] max-w-[200px] shrink font-normal"
              value={only || ALL_PACKS}
              onValueChange={(next) => {
                setWithin((now) => {
                  const { [group.category]: _, ...rest } = now
                  return next === ALL_PACKS ? rest : { ...rest, [group.category]: next }
                })
              }}
              items={[
                { value: ALL_PACKS, label: t('All packs') },
                ...group.packs.map((one) => ({ value: one.source, label: packName(one.source) })),
                ...(only && !group.packs.some((one) => one.source === only) ? [{ value: only, label: packName(only) }] : []),
              ]}
              detail={(value) => (value === ALL_PACKS ? t('The same style of several packs stands once') : t('{0} {0|style|styles}', group.packs.find((one) => one.source === value)?.count ?? 0))}
            />
          ) : (
            <span className="max-w-[200px] truncate">· {packName(group.packs[0]?.source ?? '')}</span>
          ))}
        <TokenChip category={group.category} source={pack} count={drawnFrom(group.category, pack)} words={targetWords} toggle={toggleToken} />
        {/* At the far end: it makes the previews of the tiles, and changes nothing in the prompt. */}
        <span className="ml-auto">
          <MakeChip
            without={group.without}
            making={!!run && run.label === `Card pictures · ${group.category}`}
            onClick={() => setMakeAsk({ kind: 'category', source: pack, category: group.category, favourites: liked })}
          />
        </span>
      </h3>,
      ...tilesOf,
    )
    if (open && !mine.length && !group.count) cells.push(<p key={`none:${group.category}`} className="col-span-full text-sm text-muted-foreground">{t('Nothing found in this pack.')}</p>)
    if (low.length && tiles !== 'S')
      cells.push(
        <div key={`words:${group.category}`} className="col-span-full grid gap-[6px]" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${WORD_TILE_WIDTH[tiles]}px), 1fr))` }}>
          {low}
        </div>,
      )
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {folded.left && <FoldedPanel side="left" label={t('Show the list')} onOpen={() => fold('left', false)} />}
      {packs && (
        <PackList
          folded={folded.left}
          onFold={() => fold('left', true)}
          packs={packs}
          together={together}
          references={refCount}
          favourites={favourites}
          pack={pack}
          source={middle === 'results' || regionsOpen || guideView.mode !== 'none' ? ELSEWHERE : source}
          category={category}
          make={setMakeAsk}
          onNewStyle={() => setStyleAsk({ title: '', category: category ? categoryName(category) : '', prompt: request.prompt, negative: request.negative, description: '' })}
          onAddPack={() => packFile.current?.click()}
          askCategory={setCategoryAsk}
          choose={(nextSource, nextCategory) => {
            setSource(nextSource)
            // The models, the favourites or the presets choose no category.
            const styles = ![REFERENCES, FAVOURITES, PRESETS].includes(nextSource) && !shelfKind(nextSource)
            setCategory((now) => (styles ? nextCategory : now && ''))
            if (styles) {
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
        count={categoryAsk ? drawnFrom(categoryAsk.category, categoryAsk.source) : 0}
        holds={(token) => hasToken(targetWords, token)}
        onClose={() => setCategoryAsk(null)}
        onToken={toggleToken}
        onPick={setPickFrom}
        onPreviews={(ask) => setMakeAsk({ kind: 'category', source: ask.source, category: ask.category, favourites: ask.favourites })}
      />
      <PickStyles
        ask={pickFrom}
        read={async ({ category, source }) => {
          const all = (await Promise.all((categories.get(category.toLowerCase())?.names ?? [category]).map((name) => allCardNames(name)))).flat()
          return all.filter((one) => !packWord(source) || one.packs.includes(packWord(source))).map((one) => one.name)
        }}
        onClose={() => setPickFrom(null)}
        onToken={toggleToken}
      />
      <MakeDialog ask={makeAsk} onClose={() => setMakeAsk(null)} />
      <StyleDialog
        ask={styleAsk}
        categories={together.categories.map((one) => one.name)}
        onClose={() => setStyleAsk(null)}
        onSaved={() => {
          packsChanged()
          // A new one is shown where it lies, unless its place is on show already.
          if (!styleAsk?.name && (empty || (source !== '' && source !== OWN_PACK))) showPack(OWN_PACK)
        }}
      />
      <input
        ref={packFile}
        type="file"
        accept=".csv,text/csv"
        multiple
        hidden
        aria-label={t('A pack of styles (CSV)')}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          void addPacks(files, (of) => {
            packsChanged()
            showPack(of)
          })
        }}
      />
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
            poses={guideView.what !== 'mask'}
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
            <TourOffer className="mt-4" />
            <p className="mt-2">
              {t('No style packs found.')}{' '}
              {t('A pack is a styles CSV file. Put packs into the')}{' '}<code>{t('styles')}</code> {' '}{t('folder of NyxDiffusion, or beside the engine\'s own')}{' '}
              <code>{t('styles.csv')}</code>{t(', and open this station again. The text on the right works without them.')}</p>
            <Button variant="outline" className="mt-4" onClick={() => packFile.current?.click()}>
              {t('Add a pack from a file…')}</Button>
          </div>
        ) : (
          <>
            <div className={cn('flex shrink-0 items-center gap-x-3 gap-y-2 px-4 pt-[10px]', !run && 'flex-wrap')}>
              <SearchField
                aria-label={t('Find a style')}
                wrapClass="w-full min-w-[160px] max-w-[420px] shrink-[4]"
                value={query}
                placeholder={t('Find a style by its name, its description or its tags')}
                onChange={setQuery}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowDown') return
                  event.preventDefault()
                  focusTile(gridBox.current?.querySelector<HTMLElement>('[data-cell]'))
                }}
              />
              {/* While pictures are made the run line takes the room: the count keeps its numbers, the hint goes. */}
              <span
                title={t('The number on a chosen style is its place in the prompt.')}
                className={cn(
                  'text-xs tabular-nums text-muted-foreground',
                  run ? 'shrink-0 whitespace-nowrap' : searching || onePack ? 'min-w-0 truncate' : 'min-w-0 flex-1 truncate',
                )}
              >
                {t('{0} {0|style|styles} · {1} chosen', empty ? (packs?.find((entry) => entry.source === source)?.count ?? together.total) : found.total, cards.length)}</span>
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
                        category: category ?? '',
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
              {found.groups.length > 1 && <FoldAll folded={found.groups.every((group) => shut.includes(group.category))} onToggle={() => folds.toggleAll(found.groups.map((group) => group.category))} />}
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
              aria-busy={waiting}
              className={cn('scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-2', waiting && 'opacity-50')}
              onKeyDown={(event) => {
                if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && moveInTiles(event.currentTarget, event.target, event.key)) return event.preventDefault()
                // Alt+0 the whole frame, Alt+1 to Alt+4 a part, while the grid has focus.
                const number = /^Digit([0-4])$/.exec(event.code)?.[1]
                if (!event.altKey || number === undefined || !request.regions) return
                const place = Number(number) - 1
                if (place >= request.regions.prompts.length) return
                event.preventDefault()
                useStore.getState().setCardTarget(place)
              }}
            >
              {empty ? (
                packs && (
                  <div className="flex flex-col items-center gap-4 p-8">
                    <p className="text-center text-sm text-muted-foreground">{t('Choose a category or type a search.')}</p>
                    <TourOffer />
                  </div>
                )
              ) : !answered ? (
                waiting && <p className="p-8 text-center text-sm text-muted-foreground">{t('Reading the styles…')}</p>
              ) : packs && !cells.length ? (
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
              {left > 0 && (
                <MoreOnScroll onMore={more} loading={adding || [...found.shut].sort().join('\n') !== shutKey} failed={stopped} shown={found.cards.length} left={left} />
              )}
            </div>
            <CardMenu
              chosen={cards}
              categories={packs?.find((entry) => entry.source === menu?.card.source)?.categories.map((one) => one.name) ?? []}
              onToggle={toggleCard}
              onCategory={showPack}
              onCopyStyle={(card) => setStyleAsk(styleOf(card))}
              onEdit={(card) => setStyleAsk({ ...styleOf(card), name: card.name })}
              onDelete={(card) => void deleteOwn(card, packsChanged)}
              card={menu?.card ?? null} anchor={menu?.rect ?? null} onClose={() => setMenu(null)} onMake={(card) => setMakeAsk({ kind: 'card', card })} />
            {tiles === 'S' && <HoverPicture card={rest?.card ?? null} anchor={rest?.rect ?? null} />}
          </>
        )}
      </main>
      <aside
        className={cn('shrink-0 flex-col border-l bg-card', form ? 'w-[420px]' : 'w-[360px]', folded.right ? 'hidden' : 'flex')}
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
          {/* The heading stays while the panel scrolls: the button that folds it is always at hand. */}
          <div className="sticky -top-3 z-10 -mb-1 -mr-2 -mt-3 flex items-center gap-1 bg-card pb-1 pt-2">
            <h2 className="min-w-0 truncate text-base font-semibold">{t('Prompt and settings')}</h2>
            <span className="ml-auto shrink-0 whitespace-nowrap">
              <ClearButton />
            </span>
            <FoldPanel side="right" label={t('Fold the prompt and settings away')} onFold={() => fold('right', true)} />
          </div>
          <PinnedRecipes />
          {(() => {
            // The blocks in the setup's order (lib/layout.ts). A hidden block keeps what it holds,
            // and the request is made with it: said at the end of the column, with a way to show them.
            const block: Record<string, ReactNode> = {
              cards: (
                <>
                <ChipsBlock titleOf={title} randomOf={randomOf} onStyles={goStyles} onLoras={() => goShelf('loras')}>
                  {!!composed?.conflicts?.length && (
                    <ul aria-label={t('Styles that do not go together')} className="flex flex-col gap-0.5 text-xs leading-snug text-warning">
                      {composed.conflicts.slice(0, 3).map(([one, other]) => (
                        <li key={`${keyOf(one)}\n${keyOf(other)}`} className="flex items-start gap-1.5" title={t('Said in the description of the style. The picture can be made all the same.')}>
                          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
                          <span className="min-w-0 break-words">{t('{0} and {1} do not go together', title(one)?.title ?? cardTitle(one.name), title(other)?.title ?? cardTitle(other.name))}</span>
                        </li>
                      ))}
                      {composed.conflicts.length > 3 && <li className="pl-5">{t('and {0} more {0|pair|pairs}', composed.conflicts.length - 3)}</li>}
                    </ul>
                  )}
                </ChipsBlock>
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
              references: (
                <>
                <ChosenReferences />
                </>
              ),
              guides: (
                <div data-block="guides" className="flex flex-col gap-3 rounded-lg">
                <GuidesBlock
                  open={!regionsOpen && guideView.mode === 'edit' ? guideView.index : null}
                  onOpen={(index) => openGuides({ mode: 'edit', index })}
                  onClose={() => setGuideView({ mode: 'none' })}
                  onAdd={() => openGuides({ mode: 'pick', what: 'new', index: guideCount })}
                  // The one that is open stays open under its new number.
                  onRemove={(gone) => setGuideView((view) => (view.mode === 'none' || (view.mode === 'pick' && view.what === 'new') || view.index < gone ? view : view.index === gone ? { mode: 'none' } : { ...view, index: view.index - 1 }))}
                />
                </div>
              ),
              regions: (
                <div data-block="regions" className="flex flex-col gap-3 rounded-lg">
                <RegionsBlock
                  open={regionsOpen}
                  onOpen={() => {
                    setGuideView({ mode: 'none' })
                    setRegionsOpen(true)
                  }}
                  onClose={closeRegions}
                />
                </div>
              ),
              words: (
                <>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="compose-prompt" className="text-sm font-medium" title={t('The styles and LoRAs write their words here; the rest is yours.')}>
                    {t('Prompt')}
                  </label>
                    <TagDrop>
                      <WordsField
                        id="compose-prompt"
                        rows={6}
                        className={AREA}
                        value={request.prompt}
                        side="prompt"
                        cards
                        spellCheck={false}
                        placeholder={t('Tags or a sentence: who, how many, what is happening')}
                        onChange={(text) => setRequest({ prompt: text })}
                        // A LoRA tag typed or pasted here becomes a chip when the field is left.
                        onBlur={() => useStore.getState().takeTags()}
                      />
                    </TagDrop>
                    {deaf('noWeights') && weighed([prompt, composed?.prompt ?? ''].join('\n')) && (
                      <p className="text-xs leading-snug text-muted-foreground">{t('This model does not read weights: (word:1.3) goes to it as word.')}</p>
                    )}
                    {!form && <TourHint steps={['prompt']} />}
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
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="compose-negative" className="text-sm font-medium">
                    {t('Negative prompt')}
                  </label>
                  <WordsField
                    id="compose-negative"
                    rows={3}
                    className={AREA}
                    value={request.negative}
                    side="negative"
                    spellCheck={false}
                    onChange={(text) => setRequest({ negative: text })}
                  />
                  {!!request.negative.trim() && (deaf('noNegative') || (request.cfg <= 1 && !request.sampling?.nag)) && (
                    <p className="text-xs leading-snug text-muted-foreground">{deaf('noNegative') ? t('This model does not read a negative prompt.') : t('At CFG 1 the negative prompt does nothing.')}</p>
                  )}
                </div>
              ),
              prompt: (
                <FinalPrompt
                  composed={composed}
                  requestKey={`${prompt}\n${negative}\n${cardsKey}`}
                  named={tokenName}
                />
              ),
            }
            const inUse: Record<string, boolean> = {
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
              aria-label={t('Generation settings: {0}{1}. Press to change them.', settings, `${samplingLabels ? ` · ${samplingLabels}` : ''}${pins.length ? ` · ${t('Pinned: {0}', pinNames(pins))}` : ''}`)}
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
              {pins.length > 0 && (
                <span title={t('Pinned: {0}', pinNames(pins))} className="flex shrink-0 items-center gap-0.5 tabular-nums text-chosen-text">
                  <Pin className="size-3.5" aria-hidden />
                  {pins.length}
                </span>
              )}
              <ChevronDown className="size-3.5 shrink-0" aria-hidden />
            </button>
          </div>
          <HiddenInUse onOpen={() => setForm(true)} />
          <BatchRow />
          <div className="flex items-center gap-2">
            <Button
              data-tour="generate"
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
          <TourHint steps={['generate']} />
          {why && <p id="why-not" className="text-xs leading-snug text-muted-foreground">{why}</p>}
        </div>
      </aside>
      {folded.right && (
        <FoldedPanel side="right" label={t('Show the prompt and settings')} onOpen={() => fold('right', false)}>
          <Button
            size="icon-sm"
            className="mt-auto"
            aria-disabled={why ? true : undefined}
            aria-label={busy ? t('Add {0} to the queue', request.count) : t('Generate {0}', request.count)}
            title={why || (busy ? t('Add {0} to the queue', request.count) : t('Generate {0}', request.count))}
            onClick={() => !why && void makeSheet()}
          >
            <Play aria-hidden />
          </Button>
        </FoldedPanel>
      )}
    </div>
  )
}
