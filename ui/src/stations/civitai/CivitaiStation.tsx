import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Popover } from 'radix-ui'
import { Search, X } from 'lucide-react'

import { api } from '@/api'
import { Select, Switch } from '@/components/ui/controls'
import {
  BASES,
  FOLDER_KIND,
  KINDS,
  PERIODS,
  SORTS,
  KIND_WORDS,
  defaultFilters,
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
import type { CivitaiInstalled, CivitaiItem, ModelEntry } from '@/types'

import { HubStation, SourceSwitch, keepSource, storedSource, type Source } from './HubStation'
import { DownloadsPart, KeyRow, UpdatesPart, UpdatesList } from './LeftParts'
import { ModelPage } from './ModelPage'
import { t } from '@/lib/i18n'
import { useHoverClip } from './HoverClip'

/* The Civitai station, variant CV1 (handoff 15d §3): filters, downloads, updates and the key on
 * the left; the results in the middle; the model page on the right. */

export const CHIP =
  'flex h-[26px] shrink-0 items-center gap-1 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
export const chipLook = (on: boolean) => (on ? 'border-foreground/60 bg-secondary text-foreground' : 'border-input text-muted-foreground hover:text-foreground')
export const QUIET_LINK =
  'text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-disabled-foreground'
export const BORDERED =
  'flex h-[30px] w-full items-center justify-center gap-1.5 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'
const LINE = 'h-px shrink-0 bg-border'

/** The models of the index, all three kinds, for the tags on the results. */
function useIndex(): ModelEntry[] {
  const models = useStore((state) => state.models)
  useEffect(() => {
    const { readModels } = useStore.getState()
    for (const kind of ['checkpoints', 'loras', 'embeddings'] as const) void readModels(kind).catch(() => undefined)
  }, [])
  return useMemo(() => [...(models.checkpoints ?? []), ...(models.loras ?? []), ...(models.embeddings ?? [])], [models])
}

/** The models station: Civitai, or Hugging Face beside it (ROADMAP 3a). */
export function CivitaiStation() {
  const [source, setSourceNow] = useState<Source>(storedSource)
  const setSource = (next: Source) => {
    setSourceNow(next)
    keepSource(next)
  }
  return source === 'huggingface' ? <HubStation source={source} onSource={setSource} /> : <CivitaiSearch onSource={setSource} />
}

function CivitaiSearch({ onSource }: { onSource: (source: Source) => void }) {
  const options = useStore((state) => state.options)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const index = useIndex()
  const loaded = options?.model ?? ''
  const fromLine = useMemo(() => {
    const said = madeFor(options, loaded, checkpoints ?? [])
    // The note's line first, else what the checkpoint's own files say.
    return defaultFilters(said.line || entryOfCheckpoint(loaded, checkpoints ?? [])?.line || '', said.base)
  }, [options, loaded, checkpoints])
  const [filters, setFiltersNow] = useState<Filters>(() => storedFilters() ?? fromLine)
  const [kept] = useState(() => storedFilters() !== null)
  // Bases from the line, until the user or a kept choice says otherwise (the index comes a moment later).
  const [ownBases, setOwnBases] = useState(kept)
  const shownFilters = ownBases ? filters : { ...filters, bases: fromLine.bases }
  const setFilters = (changes: Partial<Filters>) => {
    const next = { ...shownFilters, ...changes }
    if (changes.bases) setOwnBases(true)
    setFiltersNow(next)
    keepFilters(next)
  }
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('') // the words the search was made with, 400 ms after the last key
  const [items, setItems] = useState<CivitaiItem[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState('')
  const [nonce, setNonce] = useState(0)
  const [selected, setSelected] = useState<number | null>(null)
  const [chosenVersion, setChosenVersion] = useState<number | null>(null)
  const [updates, setUpdates] = useState<CivitaiInstalled[] | null>(null)
  const [showUpdates, setShowUpdates] = useState(false)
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
        setShowUpdates(false)
        if (found.link) {
          setSelected(found.link.model)
          setChosenVersion(found.link.version ?? null)
        }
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

  useEffect(() => {
    void useStore.getState().readDownloads()
  }, [])

  const open = (id: number, version: number | null = null) => {
    setSelected(id)
    setChosenVersion(version)
  }

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || !items.length) return
    event.preventDefault()
    const columns = Math.max(1, Math.floor(((grid.current?.clientWidth ?? 160) + 12) / 172))
    const at = Math.max(0, items.findIndex((item) => item.id === selected))
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key] ?? 0
    const to = items[Math.min(items.length - 1, Math.max(0, at + step))]
    open(to.id)
    grid.current?.querySelector<HTMLElement>(`[data-item="${to.id}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  const basesNamed = shownFilters.bases.join(', ')
  const lineDefault = !ownBases || JSON.stringify(shownFilters.bases) === JSON.stringify(fromLine.bases)

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {/* The left column: what to look for, downloads, updates, the key. */}
      <aside aria-label={t('Search Civitai')} className="scroll-thin flex w-[280px] shrink-0 flex-col gap-3 overflow-y-auto border-r p-3">
        <SourceSwitch source="civitai" onChange={onSource} />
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
            className="h-[30px] w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60"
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

        <div role="group" aria-label={t('Made for')} className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Made for')}</span>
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
          {lineDefault && shownFilters.bases.length > 0 && loaded && (
            <span className="text-2xs text-muted-foreground">{t('Set from')}{' '}{shortName(loaded)}{t('’s line.')}</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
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

        <label className="flex items-center justify-between gap-2 text-xs">
          {t('Adult models')}{/* No orange on the station: the switch is on in the foreground colour. */}
          <Switch
            aria-label={t('Adult models')}
            checked={shownFilters.adult}
            onCheckedChange={(adult) => setFilters({ adult })}
            className="data-[state=checked]:bg-foreground"
          />
        </label>

        <div className={LINE} />
        <DownloadsPart />
        <div className={LINE} />
        <UpdatesPart
          kinds={shownFilters.kinds.map((kind) => FOLDER_KIND[kind])}
          updates={updates}
          onAnswer={(answer) => {
            setUpdates(answer)
            setShowUpdates(true)
          }}
          onShow={() => setShowUpdates(true)}
        />

        <div className="mt-auto flex flex-col gap-3 pt-1">
          <button type="button" className={BORDERED} onClick={() => useStore.getState().setDraftOpen(true)}>
            {t('Post a draft to Civitai…')}</button>
          <div className={LINE} />
          <KeyRow trigger={keyRow} />
        </div>
      </aside>

      {/* The middle column: the results, or the answer about newer versions. */}
      <section aria-label={t('Results')} className="scroll-thin min-w-0 flex-1 overflow-y-auto px-4 py-3">
        {showUpdates && updates ? (
          <UpdatesList updates={updates} index={index} kinds={shownFilters.kinds.map((kind) => FOLDER_KIND[kind])} back={() => setShowUpdates(false)} open={open} />
        ) : (
          <>
            <p className="mb-2 text-xs text-muted-foreground">{resultsLine(shownFilters, items.length, items.length > 0 && next === null)}</p>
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
                tabIndex={items.length ? 0 : -1}
                onKeyDown={onGridKey}
                className={cn(
                  'grid grid-cols-[repeat(auto-fill,160px)] gap-x-3 gap-y-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                  searching && 'opacity-50',
                )}
              >
                {items.map((item) => (
                  <Tile key={item.id} item={item} tag={tileTag(item, index)} selected={item.id === selected} onSelect={() => open(item.id)} />
                ))}
              </div>
            </div>
            {next && !problem && (
              <button type="button" disabled={searching} onClick={() => void more()} className={cn(BORDERED, 'mt-4 w-auto px-3')}>
                {t('Show 20 more')}</button>
            )}
          </>
        )}
      </section>

      {/* The right column: the model page. */}
      <aside aria-label={t('The model on Civitai')} className="scroll-thin flex w-[440px] shrink-0 flex-col gap-2.5 overflow-y-auto border-l px-4 py-3">
        {selected === null ? (
          <p className="text-xs text-muted-foreground">{t('Choose a model to open its page.')}</p>
        ) : (
          <ModelPage
            key={`${selected}-${chosenVersion ?? ''}`}
            id={selected}
            version={chosenVersion}
            name={items.find((item) => item.id === selected)?.name ?? ''}
            adult={shownFilters.adult}
            index={index}
          />
        )}
      </aside>
    </div>
  )
}

/** A result: its picture, name, type and base, creator and downloads; a tag from the index. */
function Tile({ item, tag, selected, onSelect }: { item: CivitaiItem; tag: string; selected: boolean; onSelect: () => void }) {
  const [broken, setBroken] = useState(false)
  const picture = item.picture && !broken
  const motion = useHoverClip(item.picture, TILE_WIDTH)
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={item.name}
      data-item={item.id}
      onClick={onSelect}
      className="flex w-40 cursor-pointer flex-col gap-1"
    >
      <div className="relative h-[204px] w-40 overflow-hidden rounded-md bg-secondary" {...motion.handlers}>
        {picture ? (
          <>
            <img src={sized(item.picture, TILE_WIDTH)} alt="" width={160} height={204} loading="lazy" decoding="async" onError={() => setBroken(true)} className="h-full w-full object-cover" />
            {motion.video}
          </>
        ) : (
          <span className="flex h-full w-full items-center justify-center text-3xl font-semibold text-muted-foreground">
            {item.name.slice(0, 1).toUpperCase()}
          </span>
        )}
        {selected && <span aria-hidden className="pointer-events-none absolute inset-0 rounded-md ring-2 ring-inset ring-foreground" />}
        {tag && (
          <span
            className={cn(
              'absolute bottom-1.5 left-1.5 rounded px-1.5 py-0.5 text-2xs font-semibold',
              tag === 'installed'
                ? 'bg-chosen text-canvas'
                : 'bg-[hsl(var(--canvas)/0.85)] text-foreground shadow-[inset_0_0_0_1px_hsl(var(--foreground)/0.6)]',
            )}
          >
            {tag === 'installed' ? t('installed') : t('newer version')}
          </span>
        )}
      </div>
      <span className="truncate text-xs font-semibold">{item.name}</span>
      <span className="truncate text-2xs text-muted-foreground">{[item.type, item.baseModel].filter(Boolean).join(' · ')}</span>
      <span className="truncate text-2xs text-muted-foreground">
        {item.creator} · ↓ {shortCount(item.stats.downloadCount)}
      </span>
    </div>
  )
}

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
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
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
