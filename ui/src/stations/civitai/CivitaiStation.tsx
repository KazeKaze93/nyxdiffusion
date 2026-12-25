import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Popover } from 'radix-ui'
import { Download, EyeOff, ImageOff, Search, Star, X } from 'lucide-react'

import { FamilyChoice } from '@/components/FamilyChoice'
import { SMALL_OUTLINE } from '@/components/ui/button'
import { api } from '@/api'
import { Select, SwitchField } from '@/components/ui/controls'
import {
  BASES,
  KINDS,
  PERIODS,
  SORTS,
  KIND_WORDS,
  defaultFilters,
  forAdults,
  forAnother,
  keepFilters,
  resultsLine,
  searchQuery,
  shortCount,
  storedFilters,
  tileTag,
  sized,
  TILE_WIDTH,
  type Filters,
  type Kind,
} from '@/lib/civitai'
import { entryOfCheckpoint, madeFor, shortName } from '@/lib/loras'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiItem, ModelEntry } from '@/types'

import type { Pick } from './CatalogStation'
import { KeyRow } from './LeftParts'
import { ModelPage } from './ModelPage'
import { t } from '@/lib/i18n'
import { useHoverClip } from './HoverClip'

/* The Civitai tab of the Catalog: the filters and the key on the left, the
 * results in the middle, the model page on the right once a model is chosen. */

export const CHIP =
  'flex h-[26px] shrink-0 items-center gap-1 rounded-md border px-2 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
export const chipLook = (on: boolean) => (on ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input text-muted-foreground hover:text-foreground')
export const QUIET_LINK =
  'text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'
export const BORDERED =
  cn(SMALL_OUTLINE, 'w-full')
const LINE = 'h-px shrink-0 bg-border'

/** The models of the index, all three kinds, for the tags on the results. */
export function useIndex(): ModelEntry[] {
  const models = useStore((state) => state.models)
  useEffect(() => {
    const { readModels } = useStore.getState()
    for (const kind of ['checkpoints', 'loras', 'embeddings'] as const) void readModels(kind).catch(() => undefined)
  }, [])
  return useMemo(() => [...(models.checkpoints ?? []), ...(models.loras ?? []), ...(models.embeddings ?? [])], [models])
}

export function CivitaiSearch({ index, pick, onPick }: { index: ModelEntry[]; pick: Pick | null; onPick: (pick: Pick | null) => void }) {
  const options = useStore((state) => state.options)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const loaded = options?.model ?? ''
  const own = useMemo(() => {
    const said = madeFor(options, loaded, checkpoints ?? [])
    return { base: said.base, line: said.line || entryOfCheckpoint(loaded, checkpoints ?? [])?.line || '' }
  }, [options, loaded, checkpoints])
  const fromLine = useMemo(() => {
    // The note's line first, else what the checkpoint's own files say.
    return defaultFilters(own.line, own.base)
  }, [own])
  const [filters, setFiltersNow] = useState<Filters>(() => storedFilters() ?? fromLine)
  const [kept] = useState(() => storedFilters() !== null)
  // Bases from the line, until the user or a kept choice says otherwise (the index comes a moment later).
  const [ownBases, setOwnBases] = useState(kept)
  const shownFilters = ownBases ? filters : { ...filters, bases: fromLine.bases }
  // The latest, for two changes that come before the page is drawn again (the author and the tag).
  const latest = useRef(shownFilters)
  latest.current = shownFilters
  const setFilters = (changes: Partial<Filters>) => {
    const next = { ...latest.current, ...changes }
    latest.current = next
    if (changes.bases) setOwnBases(true)
    setFiltersNow(next)
    keepFilters(next)
  }
  const unnamed = own.base === 'SDXL' && !own.line
  const nameFamily = async (line: string) => {
    if (!line) return
    const kept = options?.checkpointDefaults?.[loaded] ?? {}
    await useStore.getState().keepOwnSettings(loaded, { ...kept, line }, t('{0} is in the {1} family.', shortName(loaded), line))
  }
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('') // the words the search was made with, 400 ms after the last key
  const [items, setItems] = useState<CivitaiItem[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState('')
  const [nonce, setNonce] = useState(0)
  const selected = pick?.id ?? null
  const downloads = useStore((state) => state.downloads)
  const keyRow = useRef<HTMLButtonElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const aborter = useRef<AbortController | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words), 400)
    return () => window.clearTimeout(timer)
  }, [words])

  const queryKey = JSON.stringify([shownFilters, asked, nonce])
  useEffect(() => {
    aborter.current?.abort()
    const control = new AbortController()
    aborter.current = control
    setSearching(true)
    setProblem('')
    api
      .civitaiSearch(searchQuery(shownFilters, asked), control.signal)
      .then((found) => {
        setItems(found.items)
        setNext(found.next)
        if (found.link) onPick({ id: found.link.model, version: found.link.version ?? null })
      })
      .catch((error: Error) => {
        if (control.signal.aborted) return
        setItems([])
        setNext(null)
        setProblem(error.message)
      })
      .finally(() => !control.signal.aborted && setSearching(false))
    return () => control.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey])

  const more = async () => {
    if (!next) return
    setSearching(true)
    try {
      const found = await api.civitaiSearch(searchQuery(shownFilters, asked, next))
      setItems((was) => [...was, ...found.items.filter((item) => !was.some((old) => old.id === item.id))])
      setNext(found.next)
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setSearching(false)
    }
  }

  const open = useCallback((id: number) => onPick({ id, version: null }), [onPick])
  // Shown: without what is here already, when that is asked for.
  const tagged = useMemo(() => items.map((item) => ({ item, tag: tileTag(item, index) })), [items, index])
  const shown = shownFilters.hideInstalled ? tagged.filter((one) => !one.tag) : tagged

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || !shown.length) return
    event.preventDefault()
    const columns = Math.max(1, Math.floor(((grid.current?.clientWidth ?? 160) + 12) / 172))
    const at = Math.max(0, shown.findIndex((one) => one.item.id === selected))
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key] ?? 0
    const to = shown[Math.min(shown.length - 1, Math.max(0, at + step))].item
    open(to.id)
    grid.current?.querySelector<HTMLElement>(`[data-item="${to.id}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  const basesNamed = shownFilters.bases.join(', ')
  const lineDefault = !ownBases || JSON.stringify(shownFilters.bases) === JSON.stringify(fromLine.bases)

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {/* The left column: what to look for, and the key. */}
      <aside aria-label={t('Search Civitai')} className="scroll-thin flex w-[280px] shrink-0 flex-col gap-3 overflow-y-auto border-r p-3">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label={t('Search Civitai')}
            placeholder={t('Words, or paste a Civitai link')}
            value={words}
            onChange={(event) => setWords(event.target.value)}
            onPaste={(event) => {
              // A link opens its model at once.
              const text = event.clipboardData.getData('text')
              if (/civitai\.(com|green)\/models\/\d+/.test(text)) window.setTimeout(() => setAsked(text.trim()), 0)
            }}
            className="h-[30px] w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          />
        </label>

        <div role="group" aria-label={t('Kind')} className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Kind')}</span>
          <div className="flex flex-wrap gap-1.5">
            {KINDS.map((kind) => {
              const on = shownFilters.kinds.includes(kind)
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilters({ kinds: on ? shownFilters.kinds.filter((one) => one !== kind) : [...shownFilters.kinds, kind] })}
                  className={cn(CHIP, chipLook(on))}
                >
                  {KIND_WORDS[kind]}
                </button>
              )
            })}
          </div>
        </div>

        <div role="group" aria-label={t('Base model')} className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Base model')}</span>
          <div className="flex flex-wrap gap-1.5">
            {[...BASES, ...shownFilters.bases.filter((base) => !BASES.includes(base))].map((base) => {
              const on = shownFilters.bases.includes(base)
              return (
                <button
                  key={base}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilters({ bases: on ? shownFilters.bases.filter((one) => one !== base) : [...shownFilters.bases, base].slice(0, 10) })}
                  className={cn(CHIP, chipLook(on))}
                >
                  {base}
                </button>
              )
            })}
            <OtherBase bases={shownFilters.bases} add={(base) => setFilters({ bases: [...shownFilters.bases, base].slice(0, 10) })} />
          </div>
          {lineDefault && shownFilters.bases.length > 0 && loaded ? (
            unnamed ? (
              // The files do not name the family: it is asked for, once, instead of guessed.
              <div className="flex flex-col gap-1.5 text-2xs text-muted-foreground">
                <span>{t('The same architecture as {0}. Its family is not known, so what of these fits it best is not known either. Name it once:', shortName(loaded))}</span>
                <FamilyChoice name={shortName(loaded)} value="" fileLine="" onChange={(line) => void nameFamily(line)} />
              </div>
            ) : (
              <span className="text-2xs text-muted-foreground">{t('Fits the loaded checkpoint, {0}', shortName(loaded))}</span>
            )
          ) : (
            fromLine.bases.length > 0 && (
              <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => setFilters({ bases: fromLine.bases })}>
                {t('Only what fits the loaded checkpoint')}</button>
            )
          )}
        </div>

        <div className="flex flex-col gap-2">
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('Sort')}</span>
            <Select
              label={t('Sort')}
              className="h-[30px] text-xs"
              value={shownFilters.sort}
              onValueChange={(sort) => setFilters({ sort })}
              options={SORTS.map((one) => one.value)}
              renderOption={(value) => SORTS.find((one) => one.value === value)?.label}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('Period')}</span>
            <Select
              label={t('Period')}
              className="h-[30px] text-xs"
              value={shownFilters.period}
              onValueChange={(period) => setFilters({ period })}
              options={PERIODS.map((one) => one.value)}
              renderOption={(value) => PERIODS.find((one) => one.value === value)?.label}
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <WordsFilter label={t('Author')} value={shownFilters.author} onChange={(author) => setFilters({ author })} />
          <WordsFilter label={t('Tag')} value={shownFilters.tag} onChange={(tag) => setFilters({ tag })} />
        </div>
        <SwitchField label={t('Hide installed')} checked={shownFilters.hideInstalled} onChange={(hideInstalled) => setFilters({ hideInstalled })} />
        <SwitchField label={t('Adult models')} checked={shownFilters.adult} onChange={(adult) => setFilters({ adult })} />

        <div className="mt-auto flex flex-col gap-3 pt-1">
          <button type="button" className={BORDERED} onClick={() => useStore.getState().setDraftOpen(true)}>
            {t('Post a draft to Civitai…')}</button>
          <div className={LINE} />
          <KeyRow trigger={keyRow} />
        </div>
      </aside>

      {/* The middle column: the results. */}
      <section aria-label={t('Results')} className="scroll-thin min-w-0 flex-1 overflow-y-auto px-4 py-3">
            <p className="mb-2 text-xs text-muted-foreground">{resultsLine(shownFilters, shown.length, items.length > 0 && next === null)}{shown.length < items.length && ` · ${t('{0} installed hidden', items.length - shown.length)}`}</p>
            {problem ? (
              <div className="flex flex-col items-start gap-1.5 text-xs">
                {/an API key/.test(problem) ? (
                  <>
                    <span>{problem}</span>
                    <button type="button" className={QUIET_LINK} onClick={() => keyRow.current?.click()}>
                      {t('Set the key')}</button>
                  </>
                ) : (
                  <>
                    <span className="text-destructive">{problem}</span>
                    <button type="button" className={QUIET_LINK} onClick={() => setNonce((count) => count + 1)}>
                      {t('Try again')}</button>
                  </>
                )}
              </div>
            ) : !searching && !items.length ? (
              <p className="text-xs text-muted-foreground">
                {t('Nothing on Civitai matches')}{asked.trim() ? ` “${asked.trim()}”` : t(' these filters')}
                {basesNamed ? t(' for {0}', basesNamed) : ''}.{' '}
                {basesNamed && (
                  <button type="button" className={QUIET_LINK} onClick={() => setFilters({ bases: [] })}>
                    {t('Search every base')}</button>
                )}
              </p>
            ) : null}
            <div className="relative">
              {searching && items.length === 0 && <p className="text-xs text-muted-foreground">{t('Searching Civitai…')}</p>}
              {searching && items.length > 0 && (
                <p className="absolute inset-x-0 top-0 z-10 text-center text-xs text-muted-foreground">{t('Searching Civitai…')}</p>
              )}
              <div
                ref={grid}
                role="listbox"
                aria-label={t('Models on Civitai')}
                tabIndex={shown.length ? 0 : -1}
                onKeyDown={onGridKey}
                className={cn(
                  'grid grid-cols-[repeat(auto-fill,160px)] gap-x-3 gap-y-3.5 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                  searching && 'opacity-50',
                )}
              >
                {shown.map(({ item, tag }) => (
                  <Tile
                    key={item.id}
                    item={item}
                    tag={tag}
                    busy={downloads.some((job) => job.model === item.id && !job.source && (job.state === 'waiting' || job.state === 'running'))}
                    favourite={index.some((entry) => entry.civitai?.model === item.id && entry.mine.favourite)}
                    other={forAnother(item, own)}
                    hidden={!shownFilters.adult && forAdults(item.level)}
                    selected={item.id === selected}
                    onSelect={open}
                  />
                ))}
              </div>
            </div>
            {next && !problem && (
              <button type="button" disabled={searching} onClick={() => void more()} className={cn(BORDERED, 'mt-4 w-auto px-3')}>
                {t('Show 20 more')}</button>
            )}
      </section>

      {/* The right column: the model page, once there is one to show. */}
      {pick && (
        <aside aria-label={t('The model on Civitai')} className="scroll-thin relative flex w-[clamp(312px,34vw,440px)] shrink-0 flex-col gap-2.5 overflow-y-auto border-l px-4 py-3 max-[1199px]:w-[312px]">
          <ClosePage onClose={() => onPick(null)} />
          <ModelPage
            key={`${pick.id}-${pick.version ?? ''}`}
            id={pick.id}
            version={pick.version}
            name={items.find((item) => item.id === pick.id)?.name ?? ''}
            adult={shownFilters.adult}
            index={index}
          />
        </aside>
      )}
    </div>
  )
}

/** × of the page at the right: the results take its width back. */
export function ClosePage({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      aria-label={t('Close the model')}
      title={t('Close')}
      onClick={onClose}
      className="-mb-1 flex size-7 shrink-0 items-center justify-center self-end rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
    >
      <X className="size-4" aria-hidden />
    </button>
  )
}

/** A filter of free words, taken 500 ms after the last key. */
function WordsFilter({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value)
  const take = useRef(onChange)
  take.current = onChange
  useEffect(() => {
    if (text.trim() === value) return
    const timer = window.setTimeout(() => take.current(text.trim()), 500)
    return () => window.clearTimeout(timer)
  }, [text, value])
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <input
        value={text}
        placeholder={t('Any')}
        onChange={(event) => setText(event.target.value)}
        className="h-[30px] w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      />
    </label>
  )
}

/** A result: its picture, name, type and base, creator and downloads; what is known of it here. */
const Tile = memo(function Tile({
  item, tag, busy, favourite, other, hidden, selected, onSelect,
}: {
  item: CivitaiItem
  tag: string
  busy: boolean
  favourite: boolean
  other: string
  hidden: boolean
  selected: boolean
  onSelect: (id: number) => void
}) {
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading')
  const [tries, setTries] = useState(0)
  const picture = hidden ? '' : item.picture
  const motion = useHoverClip(picture, TILE_WIDTH)
  const empty = 'flex h-full w-full flex-col items-center justify-center gap-1.5 px-3 text-center text-2xs text-muted-foreground'
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={item.name}
      data-item={item.id}
      onClick={() => onSelect(item.id)}
      className="flex w-40 cursor-pointer flex-col gap-1"
    >
      <div className="relative h-[204px] w-40 overflow-hidden rounded-md bg-secondary" {...motion.handlers}>
        {hidden ? (
          <span className={empty}>
            <EyeOff className="size-5" aria-hidden />
            {t('Adult preview hidden')}
          </span>
        ) : !picture ? (
          <span className={empty}>
            <ImageOff className="size-5" aria-hidden />
            {t('No preview')}
          </span>
        ) : state === 'failed' ? (
          <span className={empty}>
            <ImageOff className="size-5" aria-hidden />
            {t('The preview did not load')}
            <button
              type="button"
              className={QUIET_LINK}
              onClick={(event) => {
                event.stopPropagation()
                setState('loading')
                setTries(tries + 1)
              }}
            >
              {t('Try again')}</button>
          </span>
        ) : (
          <>
            {state === 'loading' && <span aria-hidden data-loading className="absolute inset-0 animate-pulse bg-accent" />}
            <img
              key={tries}
              src={sized(picture, TILE_WIDTH)}
              alt=""
              width={160}
              height={204}
              loading="lazy"
              decoding="async"
              onLoad={() => setState('shown')}
              onError={() => setState('failed')}
              className="relative h-full w-full object-cover"
            />
            {motion.video}
          </>
        )}
        {selected && <span aria-hidden className="pointer-events-none absolute inset-0 rounded-md ring-2 ring-inset ring-foreground" />}
        {favourite && (
          <span role="img" aria-label={t('Favourite')} title={t('Favourite')} className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded bg-[hsl(var(--canvas)/0.85)]">
            <Star className="size-3 fill-current" aria-hidden />
          </span>
        )}
        <span className="absolute inset-x-1.5 bottom-1.5 flex flex-col items-start gap-1">
          {other && <span className={BADGE} title={other}>{t('for {0}', item.baseModel ?? '')}</span>}
          {busy ? (
            <span className={cn(BADGE, 'flex items-center gap-1')}>
              <Download className="size-3" aria-hidden />
              {t('downloading')}
            </span>
          ) : (
            tag && <span className={tag === 'installed' ? 'rounded bg-chosen px-1.5 py-0.5 text-2xs font-semibold text-canvas' : BADGE}>{tag === 'installed' ? t('installed') : t('newer version')}</span>
          )}
        </span>
      </div>
      <span className="line-clamp-2 break-words text-xs font-semibold leading-tight" title={item.name}>{item.name}</span>
      <span className="truncate text-2xs text-muted-foreground">
        {[item.type, item.baseModel].filter(Boolean).join(' · ')}
      </span>
      <span className="truncate text-2xs text-muted-foreground">
        {item.creator} · ↓ {shortCount(item.stats.downloadCount)}
      </span>
    </div>
  )
})
const BADGE = 'max-w-full truncate rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 py-0.5 text-2xs font-semibold text-foreground shadow-[inset_0_0_0_1px_hsl(var(--foreground)/0.6)]'

/** `Other…`: any other Civitai base by its name. */
function OtherBase({ bases, add }: { bases: string[]; add: (base: string) => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const full = bases.length >= 10
  const take = () => {
    const base = text.trim().slice(0, 60)
    if (base && !bases.some((one) => one.toLowerCase() === base.toLowerCase())) add(base)
    setText('')
    setOpen(false)
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" disabled={full} className={cn(CHIP, chipLook(false), 'disabled:text-disabled-foreground')}>
          {t('Other…')}</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-keeps-panels side="bottom" align="start" sideOffset={6} className="z-50 flex w-[240px] flex-col gap-2 rounded-lg border bg-card p-2.5 shadow-lg outline-none">
          <span className="text-xs text-muted-foreground">{t('Another base, as Civitai names it')}</span>
          <div className="flex gap-1.5">
            <input
              autoFocus
              aria-label={t('Another base')}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && take()}
              placeholder={t('e.g. {0}', t('Flux.1 D'))}
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            />
            <button type="button" onClick={take} className={cn(BORDERED, 'h-7 w-auto')}>
              {t('Add')}</button>
          </div>
          <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => setOpen(false)}>
            <X className="mr-1 inline size-3" aria-hidden />
            {t('Close')}</button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export type { Kind }
