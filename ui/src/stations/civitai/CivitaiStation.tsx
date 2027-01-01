import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Download, X } from 'lucide-react'

import { FamilyChoice } from '@/components/FamilyChoice'
import { SMALL_OUTLINE } from '@/components/ui/button'
import { api, says } from '@/api'
import { Select, SwitchField } from '@/components/ui/controls'
import { FilterMenu } from '@/components/ui/filter'
import { MoreOnScroll } from '@/components/ui/more'
import { SearchField } from '@/components/ui/search'
import {
  FORMATS,
  KNOWN,
  PERIODS,
  RUNS,
  SORTS,
  defaultFilters,
  fitting,
  forAdults,
  forAnother,
  basesChosen,
  keepFilters,
  searchQuery,
  shortCount,
  storedFilters,
  tileTag,
  typeWord,
  type Filters,
} from '@/lib/civitai'
import { useAdultAtFirst } from '@/lib/adult'
import { holding } from '@/lib/found'
import { t } from '@/lib/i18n'
import { entryOfCheckpoint, madeFor, shortName } from '@/lib/loras'
import { UNFIT_WORDS, familyOfBase, unfit, unfitWhy } from '@/lib/runs'
import { cn } from '@/lib/utils'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'
import type { CivitaiItem, ModelEntry } from '@/types'

import type { Pick } from './CatalogStation'
import { KeyButton } from './KeyButton'
import { ModelPage } from './ModelPage'
import { BADGE, BADGE_HERE, BADGE_WARNING, ModelTile, TILE_GRID, TilePlaces, columnsOf } from './ModelTile'

/* The Civitai tab of the Catalog: the filters and the key in rows on top, the
 * results under them, the model page on the right once a model is chosen. */

export const CHIP =
  'flex h-[26px] shrink-0 items-center gap-1 rounded-md border px-2 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
export const chipLook = (on: boolean) => (on ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input text-muted-foreground hover:text-foreground')
export const QUIET_LINK =
  'text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'
export const BORDERED =
  cn(SMALL_OUTLINE, 'w-full')

/** Civitai's own types and base models; until they are read, or when they cannot be, those known here. */
let sitesOwn: { types: string[]; bases: string[] } | null = null
function useEnums() {
  const [found, setFound] = useState(sitesOwn ?? KNOWN)
  useEffect(() => {
    if (sitesOwn) return
    api
      .civitaiEnums()
      .then((said) => setFound((sitesOwn = said)))
      .catch(() => undefined)
  }, [])
  return found
}

/** The models of the index, all three kinds, for the tags on the results. */
export function useIndex(): ModelEntry[] {
  const models = useStore((state) => state.models)
  useEffect(() => {
    const { readModels } = useStore.getState()
    for (const kind of ['checkpoints', 'loras', 'embeddings'] as const) void readModels(kind).catch(() => undefined)
  }, [])
  return useMemo(() => [...(models.checkpoints ?? []), ...(models.loras ?? []), ...(models.embeddings ?? [])], [models])
}

/** How far the list was looked through: there again when one comes back to the tab. */
const left = { top: 0 }

export function CivitaiSearch({ index, pick, onPick }: { index: ModelEntry[]; pick: Pick | null; onPick: (pick: Pick | null) => void }) {
  const options = useStore((state) => state.options)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const loaded = options?.model ?? ''
  const own = useMemo(() => {
    const said = madeFor(options, loaded, checkpoints ?? [])
    return { base: said.base, line: said.line || entryOfCheckpoint(loaded, checkpoints ?? [])?.line || '' }
  }, [options, loaded, checkpoints])
  const adultAtFirst = useAdultAtFirst()
  const fromLine = useMemo(() => {
    // The note's line first, else what the checkpoint's own files say.
    return defaultFilters(own.line, own.base, adultAtFirst)
  }, [own, adultAtFirst])
  const [chosen, setFiltersNow] = useState(storedFilters)
  const filters = chosen ?? fromLine
  // Bases from the line, until the user or a kept choice says otherwise (the index comes a moment later).
  const [ownBases, setOwnBases] = useState(() => storedFilters() !== null && basesChosen())
  const shownFilters = ownBases ? filters : { ...filters, bases: fromLine.bases }
  // The latest, for two changes that come before the page is drawn again (the author and the tag).
  const latest = useRef(shownFilters)
  latest.current = shownFilters
  const setFilters = (changes: Partial<Filters>) => {
    const next = { ...latest.current, ...changes }
    latest.current = next
    if (changes.bases) setOwnBases(true)
    setFiltersNow(next)
    keepFilters(next, ownBases || !!changes.bases)
  }
  const unnamed = own.base === 'SDXL' && !own.line
  const nameFamily = async (line: string) => {
    if (!line) return
    const kept = options?.checkpointDefaults?.[loaded] ?? {}
    await useStore.getState().keepOwnSettings(loaded, { ...kept, line }, t('{0} is in the {1} family.', shortName(loaded), line))
  }
  // Another station lets go of the tab: what was looked for and found is kept.
  const [words, setWords] = useWork('civitai:words', '', '')
  const [asked, setAsked] = useWork('civitai:asked', '', '') // the words the search was made with, 400 ms after the last key
  const [items, setItems] = useWork<CivitaiItem[]>('civitai:items', '', [])
  const [next, setNext] = useWork<string | null>('civitai:next', '', null)
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState('')
  const [keyless, setKeyless] = useState(false) // it is a key that is wanting
  const [going, setGoing] = useState(false) // the next part of the same search is on its way
  const [stopped, setStopped] = useState('') // why the next part did not come; those shown stay
  const [nonce, setNonce] = useState(0)
  const selected = pick?.id ?? null
  const downloads = useStore((state) => state.downloads)
  const keyRow = useRef<HTMLButtonElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const aborter = useRef<AbortController | null>(null)
  const [foundFor, setFoundFor] = useWork('civitai:foundFor', '', '') // the search the items are of and `next` goes on with
  const list = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = left.top
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 400)
    return () => window.clearTimeout(timer)
  }, [words])

  const queryKey = JSON.stringify([shownFilters, asked, nonce])
  useEffect(() => {
    aborter.current?.abort()
    const control = new AbortController()
    aborter.current = control
    if (foundFor === queryKey) {
      // Come back to, from another station or from another search begun meanwhile: it is there.
      setSearching(false)
      setGoing(false)
      setProblem('')
      setStopped('')
      return
    }
    setSearching(true)
    setGoing(false)
    setProblem('')
    setStopped('')
    api
      .civitaiSearch(searchQuery(shownFilters, asked), control.signal)
      .then((found) => {
        setItems(found.items)
        setNext(found.next)
        setFoundFor(queryKey)
        if (found.link) onPick({ id: found.link.model, version: found.link.version ?? null })
      })
      .catch((error: Error) => {
        if (control.signal.aborted) return
        setItems([])
        setNext(null)
        setFoundFor('')
        setProblem(error.message)
        setKeyless(says(error, /an API key/))
      })
      .finally(() => !control.signal.aborted && setSearching(false))
    return () => control.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey])

  const more = async () => {
    // The end of the list may be reached before a new search has begun to show: `next` is the old one's.
    if (!next || foundFor !== queryKey) return
    const mine = aborter.current
    setSearching(true)
    setGoing(true)
    setStopped('')
    try {
      const found = await api.civitaiSearch(searchQuery(shownFilters, asked, next))
      // Asked for something else meanwhile: this page belongs to the search before.
      if (mine !== aborter.current) return
      setItems((was) => [...was, ...found.items.filter((item) => !was.some((old) => old.id === item.id))])
      setNext(found.next)
    } catch (error) {
      if (mine === aborter.current) setStopped((error as Error).message)
    } finally {
      if (mine === aborter.current) {
        setSearching(false)
        setGoing(false)
      }
    }
  }

  const open = useCallback((id: string) => onPick({ id: Number(id), version: null }), [onPick])
  // Shown: without what is here already, when that is asked for.
  const tagged = useMemo(() => items.map((item) => ({ item, tag: tileTag(item, index) })), [items, index])
  const shown = shownFilters.hideInstalled ? tagged.filter((one) => !one.tag) : tagged

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || !shown.length) return
    event.preventDefault()
    const columns = columnsOf(grid.current)
    const at = Math.max(0, shown.findIndex((one) => one.item.id === selected))
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key] ?? 0
    const to = shown[Math.min(shown.length - 1, Math.max(0, at + step))].item
    open(String(to.id))
    grid.current?.querySelector<HTMLElement>(`[data-item="${to.id}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  const enums = useEnums()
  const near = useMemo(() => fitting(own.base, enums.bases), [own.base, enums.bases])
  const basesNamed = shownFilters.bases.join(', ')
  const basesSaid = shownFilters.bases.length > 1 ? `${shownFilters.bases[0]} +${shownFilters.bases.length - 1}` : basesNamed
  // What of the folded filters is in force is named on their button.
  const moreSaid = [FORMATS.find((one) => one.value === shownFilters.format)?.label, shownFilters.hideInstalled && t('hide installed'), shownFilters.adult !== adultAtFirst && (adultAtFirst ? t('nothing adult') : t('adult models too'))].filter(Boolean).join(', ')
  const lineDefault = !ownBases || JSON.stringify(shownFilters.bases) === JSON.stringify(fromLine.bases)

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* What to look for, in a row over the results; the key at its end. */}
      <div role="search" aria-label={t('Search Civitai')} className="flex shrink-0 flex-col gap-2 border-b px-4 py-2.5">
        <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <SearchField
            wrapClass="w-64"
            aria-label={t('Search Civitai')}
            placeholder={t('Words, or paste a Civitai link')}
            value={words}
            onChange={setWords}
            onPaste={(event) => {
              // A link opens its model at once.
              const text = event.clipboardData.getData('text')
              if (/civitai\.(com|green|red)\/models\/\d+/.test(text)) window.setTimeout(() => setAsked(text.trim()), 0)
            }}
          />
          <FilterMenu wide name={t('Type')} said={shownFilters.types.map(typeWord).join(', ')} onClear={() => setFilters({ types: [] })} className="max-w-72">
            <TypeChoice types={enums.types} chosen={shownFilters.types} onChange={(types) => setFilters({ types })} />
          </FilterMenu>
          <FilterMenu wide name={t('Base model')} said={basesSaid} full={basesNamed} onClear={() => setFilters({ bases: [] })} className="max-w-72">
            <BaseChoice bases={enums.bases} near={near} chosen={shownFilters.bases} onChange={(bases) => setFilters({ bases })} />
          </FilterMenu>
          <Select label={t('Sort')} className="w-auto" value={shownFilters.sort} onValueChange={(sort) => setFilters({ sort })} items={SORTS} />
          <Select label={t('Period')} className="w-auto" value={shownFilters.period} onValueChange={(period) => setFilters({ period })} items={PERIODS} />
          <WordsFilter label={t('Author')} value={shownFilters.author} onChange={(author) => setFilters({ author })} />
          <WordsFilter label={t('Tag')} value={shownFilters.tag} onChange={(tag) => setFilters({ tag })} />
          <FilterMenu name={t('More')} said={moreSaid} onClear={() => setFilters({ format: '', hideInstalled: false, adult: adultAtFirst })} className="max-w-72">
            <div className="flex flex-col gap-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{t('File format')}</span>
                <Select label={t('File format')} className="w-36" value={shownFilters.format} onValueChange={(format) => setFilters({ format })} items={[{ value: '', label: t('Any') }, ...FORMATS]} />
              </div>
              <SwitchField label={t('Hide installed')} checked={shownFilters.hideInstalled} onChange={(hideInstalled) => setFilters({ hideInstalled })} />
              <SwitchField label={t('Adult models')} checked={shownFilters.adult} onChange={(adult) => setFilters({ adult })} />
              {fromLine.bases.length > 0 && (
                <SwitchField
                  label={t('Only what fits the loaded checkpoint')}
                  checked={JSON.stringify(shownFilters.bases) === JSON.stringify(fromLine.bases)}
                  onChange={(on) => setFilters({ bases: on ? fromLine.bases : [] })}
                />
              )}
            </div>
          </FilterMenu>
        </div>
        <KeyButton site="civitai" trigger={keyRow} />
        </div>
        {lineDefault && shownFilters.bases.length > 0 && loaded && (
          <div role="note" aria-label={t('Base model')} className="flex min-w-0 items-center">
            {unnamed ? (
              // The files do not name the family: it is asked for, once, instead of guessed.
              <div className="flex min-w-0 flex-1 items-center gap-3 text-2xs text-muted-foreground [&>:last-child]:w-52 [&>:last-child]:shrink-0">
                <span className="min-w-0">{t('The same architecture as {0}. Its family is not known, so what of these fits it best is not known either. Name it once:', shortName(loaded))}</span>
                <FamilyChoice name={shortName(loaded)} value="" fileLine="" onChange={(line) => void nameFamily(line)} />
              </div>
            ) : (
              <span className="truncate text-2xs text-muted-foreground">{t('Fits the loaded checkpoint, {0}', shortName(loaded))}</span>
            )}
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
      {/* The results. */}
      <section ref={list} onScroll={(event) => (left.top = event.currentTarget.scrollTop)} aria-label={t('Results')} className="scroll-thin min-w-0 flex-1 overflow-y-auto px-4 py-3">
            <p className="mb-2 text-xs text-muted-foreground">{t('{0} shown', shown.length)}{items.length > 0 && next === null && ` · ${t('that is all')}`}{shown.length < items.length && ` · ${t('{0} installed hidden', items.length - shown.length)}`}</p>
            {problem ? (
              <div className="flex flex-col items-start gap-1.5 text-xs">
                {keyless ? (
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
            {searching && <p role="status" className="sr-only">{t('Searching Civitai…')}</p>}
            <div
              ref={grid}
              role="listbox"
              aria-label={t('Models on Civitai')}
              aria-busy={searching}
              tabIndex={shown.length ? 0 : -1}
              onKeyDown={onGridKey}
              // A new search dims what was found before; a next part of the same one leaves it as it is.
              className={cn(TILE_GRID, 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', searching && !going && 'opacity-50')}
            >
              {shown.map(({ item, tag }) => (
                <Found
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
              {searching && (going || !items.length) && <TilePlaces count={going ? 6 : 12} />}
            </div>
            {next && !problem && (
              <>
                {stopped && <p role="alert" className="mt-3 text-center text-xs text-destructive">{stopped}</p>}
                <MoreOnScroll key={queryKey} onMore={() => void more()} loading={searching} failed={!!stopped} shown={shown.length} />
              </>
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
    <SearchField value={text} aria-label={label} placeholder={label} onChange={setText} wrapClass="w-36" className={cn(text && 'border-chosen bg-chosen-soft')} />
  )
}

/** A result: its picture, name, type and base, creator and downloads; what is known of it here. */
function Found({ item, tag, busy, favourite, other, hidden, selected, onSelect }: {
  item: CivitaiItem
  tag: string
  busy: boolean
  favourite: boolean
  other: string
  hidden: boolean
  selected: boolean
  onSelect: (id: string) => void
}) {
  const family = familyOfBase(item.baseModel)
  const how = RUNS.includes(item.type) ? unfit(family) : ''
  return (
    <ModelTile
      id={String(item.id)}
      name={item.name}
      picture={item.picture}
      hidden={hidden ? t('Adult preview hidden') : ''}
      favourite={favourite}
      selected={selected}
      onSelect={onSelect}
      badges={
        <>
          {how && family && <span className={BADGE_WARNING} title={unfitWhy(family, how)}>{UNFIT_WORDS[how]}</span>}
          {other && !how && <span className={BADGE} title={other}>{t('for {0}', item.baseModel ?? '')}</span>}
          {busy ? (
            <span className={cn(BADGE, 'flex items-center gap-1')}>
              <Download className="size-3" aria-hidden />
              {t('downloading')}
            </span>
          ) : (
            tag && <span className={tag === 'installed' ? BADGE_HERE : BADGE}>{tag === 'installed' ? t('installed') : t('newer version')}</span>
          )}
        </>
      }
      lines={[[typeWord(item.type), item.baseModel].filter(Boolean).join(' · '), `${item.creator} · ↓ ${shortCount(item.stats.downloadCount)}`]}
    />
  )
}

const HEAD = 'text-2xs text-muted-foreground'

/** One value of several, pressed or not; `quiet`: one that is only downloaded. */
function Value({ on, onPress, disabled, quiet, children }: { on: boolean; onPress: () => void; disabled?: boolean; quiet?: boolean; children: string }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled && !on} onClick={onPress} className={cn(CHIP, chipLook(on), quiet && 'border-dashed', 'disabled:cursor-not-allowed disabled:text-disabled-foreground')}>
      {children}
    </button>
  )
}

/** Civitai's types: those that run here, and those that are only downloaded. */
function TypeChoice({ types, chosen, onChange }: { types: string[]; chosen: string[]; onChange: (types: string[]) => void }) {
  const press = (type: string) => onChange(chosen.includes(type) ? chosen.filter((one) => one !== type) : [...chosen, type])
  const group = (label: string, list: string[], quiet?: boolean) =>
    list.length > 0 && (
      <div role="group" aria-label={label} className="flex flex-col gap-1.5">
        <span className={HEAD}>{label}</span>
        <div className="flex flex-wrap gap-1.5">
          {list.map((type) => (
            <Value key={type} on={chosen.includes(type)} quiet={quiet} onPress={() => press(type)}>{typeWord(type)}</Value>
          ))}
        </div>
      </div>
    )
  return (
    <div className="flex flex-col gap-3">
      {group(t('Run in the program'), RUNS.filter((type) => types.includes(type)))}
      {group(t('Only downloaded'), [...new Set([...types, ...chosen])].filter((type) => !RUNS.includes(type)), true)}
    </div>
  )
}

/** So many base models at a time, as the server asks Civitai for each by itself. */
const MOST_BASES = 10

/** Civitai's base models: those of the loaded checkpoint first, a search over all of them. */
function BaseChoice({ bases, near, chosen, onChange }: { bases: string[]; near: string[]; chosen: string[]; onChange: (bases: string[]) => void }) {
  const [find, setFind] = useState('')
  const all = [...new Set([...near, ...bases, ...chosen])]
  const found = holding(all, find, (base) => base)
  const press = (base: string) => onChange(chosen.includes(base) ? chosen.filter((one) => one !== base) : [...chosen, base].slice(0, MOST_BASES))
  const full = chosen.length >= MOST_BASES
  const group = (label: string, list: string[]) =>
    list.length > 0 && (
      <div role="group" aria-label={label} className="flex flex-col gap-1.5">
        <span className={HEAD}>{label}</span>
        <div className="flex flex-wrap gap-1.5">
          {list.map((base) => (
            <Value key={base} on={chosen.includes(base)} disabled={full} onPress={() => press(base)}>{base}</Value>
          ))}
        </div>
      </div>
    )
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <SearchField autoFocus value={find} onChange={setFind} aria-label={t('Find in {0}', t('Base model'))} placeholder={t('Find among {0}', all.length)} />
      <div className="scroll-thin -mr-2 flex max-h-[min(360px,50vh)] flex-col gap-3 overflow-y-auto pr-2">
        {group(t('Fit your checkpoint'), found.filter((base) => near.includes(base)))}
        {group(near.length ? t('The rest') : t('All of them'), found.filter((base) => !near.includes(base)))}
        {!found.length && <p className="text-xs text-muted-foreground">{t('Nothing matches.')}</p>}
      </div>
      {full && <p className={HEAD}>{t('{0} at a time, no more.', MOST_BASES)}</p>}
    </div>
  )
}
