import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { Check, ChevronDown, Layers, Library, Search, SlidersHorizontal, X } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty'
import { ExportDialog } from '@/components/ExportDialog'
import { Field, Input, Select, TileSizes, ToggleGroup } from '@/components/ui/controls'
import { DateRangeChip, dayKey, FilterChip } from '@/components/ui/filter'
import { CAPTION_FIELDS, captionOf, seedOf, type CaptionField } from '@/lib/captions'
import { cn } from '@/lib/utils'
import { storedLanguage, t } from '@/lib/i18n'
import { arrive } from '@/lib/motion'
import { useStore } from '@/store'
import type { LibraryFound, LibraryQuery } from '@/types'
import { TILE_WIDTH, TILES, useLibraryLook } from './libraryLook'

type Found = LibraryFound['pictures'][number]
type Mark = NonNullable<LibraryQuery['mark']>

const MARKS: { value: Mark | 'all'; label: string; hint: string }[] = [
  { value: 'all', label: t('All'), hint: t('Picked, rejected and not marked') },
  { value: 'picked', label: t('Picked'), hint: t('Only picked pictures') },
  { value: 'rejected', label: t('Rejected'), hint: t('Only rejected pictures') },
  { value: 'unmarked', label: t('Not marked'), hint: t('Neither picked nor rejected') },
]
const SORTS = [
  { value: 'newest', label: t('Newest first') },
  { value: 'oldest', label: t('Oldest first') },
  { value: 'edited', label: t('Last edited') },
  { value: 'model', label: t('By checkpoint') },
  { value: 'resolution', label: t('By resolution') },
  { value: 'size', label: t('By file size') },
]
const GROUPS = [
  { value: 'none', label: t('No groups') },
  { value: 'day', label: t('By day') },
  { value: 'batch', label: t('By batch') },
]
export const SOURCE_WORDS: Record<string, string> = { sheet: t('Generate'), plot: 'X/Y/Z plot', similar: t('Similar'), imported: t('Imported') }
const SHAPES: Record<string, string> = { portrait: t('Portrait'), landscape: t('Landscape'), square: t('Square') }
const STAGES: Record<string, string> = { draft: t('Draft only'), finished: t('Hires fix done'), fixed: t('Edited') }

/** The filters beyond the first row, each with its name; the value as it is said. */
type MoreKey = 'shape' | 'size' | 'stage' | 'source' | 'sampler' | 'scheduler' | 'steps' | 'cfg' | 'seed'
const MORE: { key: MoreKey; name: string; say: (value: string) => string }[] = [
  { key: 'shape', name: t('Orientation'), say: (value) => SHAPES[value] ?? value },
  { key: 'size', name: t('Size'), say: (value) => value.replace('x', ' × ') },
  { key: 'stage', name: t('Stage'), say: (value) => STAGES[value] ?? value },
  { key: 'source', name: t('Made with'), say: (value) => SOURCE_WORDS[value] ?? value },
  { key: 'sampler', name: t('Sampler'), say: (value) => value },
  { key: 'scheduler', name: t('Schedule type'), say: (value) => value },
  { key: 'steps', name: t('Steps'), say: (value) => value },
  { key: 'cfg', name: 'CFG', say: (value) => value },
  { key: 'seed', name: t('Seed'), say: (value) => value },
]
/** The most pictures one export takes (the server's export.rs MOST). */
const MOST = 2000

/** A day as 'YYYY-MM-DD' as seconds since 1970, at the start of that day here; with
 * `next`, the start of the day after it. */
export const dayOf = (day: string, next = false) => {
  if (!day) return null
  const at = new Date(`${day}T00:00:00`)
  if (Number.isNaN(at.getTime())) return null
  if (next) at.setDate(at.getDate() + 1)
  return at.getTime() / 1000
}

interface Filters {
  model: string
  lora: string
  card: string
  from: string
  to: string
  mark: Mark | 'all'
  more: Partial<Record<MoreKey, string>>
}
const NONE: Filters = { model: '', lora: '', card: '', from: '', to: '', mark: 'all', more: {} }

/** What another page asked the library to show (a row of Statistics), as the filters say it. */
function filtersOf(ask: LibraryQuery | null): Filters {
  if (!ask) return NONE
  const more: Filters['more'] = {}
  for (const { key } of MORE) if (ask[key]) more[key] = ask[key]
  const day = (seconds?: number | null, before = 0) => (seconds ? dayKey(new Date((seconds - before) * 1000)) : '')
  return {
    ...NONE,
    model: ask.model ?? '',
    lora: ask.lora ?? '',
    card: ask.card ? `${ask.card.source}\n${ask.card.name}` : '',
    from: day(ask.since),
    to: day(ask.until, 1),
    mark: ask.mark || 'all',
    more,
  }
}

const PRESSED = 'flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-input bg-sunken px-2.5 text-sm text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const PANEL = 'z-50 rounded-panel border bg-popover p-3 text-sm text-popover-foreground shadow-elevation-3 outline-none'
const EXPORT = 'h-8 shrink-0 rounded-md border border-input px-3 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:text-disabled-foreground'

/** The library: every picture of the batches still kept, found by its words, styles, checkpoint,
 * LoRAs, date, marks and settings. A picked one shows its newest version, as in the tray. */
export function LibraryView() {
  const [ask] = useState(() => useStore.getState().libraryAsk)
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('') // the words, once typing has paused
  const [filters, setFilters] = useState<Filters>(() => filtersOf(ask))
  const [look, setLook] = useLibraryLook()
  const [found, setFound] = useState<LibraryFound | null>(null)
  const [more, setMore] = useState(false)
  const [failed, setFailed] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const last = useRef('') // the tile a Shift+click counts from
  const asking = useRef(0)
  const scroll = useRef<HTMLDivElement>(null)
  const change = (next: Partial<Filters>) => setFilters((was) => ({ ...was, ...next }))
  const changeMore = (key: MoreKey, value: string) => setFilters((was) => ({ ...was, more: { ...was.more, [key]: value || undefined } }))

  // Asked for once: coming back to the library later shows it whole.
  useEffect(() => useStore.setState({ libraryAsk: null }), [])

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [words])

  const query = (offset: number): LibraryQuery => {
    const [source, name] = filters.card.split('\n')
    return {
      ...filters.more,
      words: asked,
      model: filters.model,
      lora: filters.lora,
      card: !filters.card ? null : { source, name },
      since: dayOf(filters.from),
      until: dayOf(filters.to, true),
      mark: filters.mark === 'all' ? '' : filters.mark,
      sort: look.sort,
      offset,
    }
  }

  useEffect(() => {
    const number = ++asking.current
    setFailed('')
    setSelected(new Set())
    api
      .searchLibrary(query(0))
      .then((answer) => number === asking.current && setFound(answer))
      .catch((error: Error) => number === asking.current && setFailed(error.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, filters, look.sort])

  const showMore = () => {
    if (!found) return
    const number = asking.current
    setMore(true)
    api
      .searchLibrary(query(found.pictures.length))
      .then((answer) => number === asking.current && setFound({ ...answer, pictures: [...found.pictures, ...answer.pictures] }))
      .catch((error: Error) => setFailed(error.message))
      .finally(() => setMore(false))
  }

  const choices = found?.choices
  const inUse = MORE.filter(({ key }) => filters.more[key])
  const filtered = !!asked || !!filters.model || !!filters.lora || !!filters.card || !!filters.from || !!filters.to || filters.mark !== 'all' || inUse.length > 0
  const clear = () => {
    setWords('')
    setAsked('')
    setFilters(NONE)
  }

  /** The picture shown for a found one: its newest version when picked. */
  const shown = (picture: Found) => picture.final || picture.id
  const picked = (id: string) => setFound((now) => (now ? { ...now, pictures: now.pictures.map((one) => (one.id === id ? { ...one, picked: true, rejected: false } : one)) } : now))

  const pictures = found?.pictures ?? []
  const groups = grouped(pictures, look.group)
  const inOrder = groups.flatMap((group) => group.pictures)

  /** Selected for what is done to several at once; it has nothing to do with being picked. */
  const select = (id: string, range: boolean) => {
    const next = new Set(selected)
    const from = inOrder.findIndex((one) => one.id === last.current)
    const to = inOrder.findIndex((one) => one.id === id)
    if (range && from >= 0 && to >= 0) for (const one of inOrder.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(one.id)
    else if (!next.delete(id)) next.add(id)
    last.current = id
    setSelected(next)
  }
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined)
  keys.current = (event) => {
    const at = event.target as HTMLElement
    if (event.defaultPrevented || at.closest?.('input, textarea, [contenteditable], [role="dialog"], [role="listbox"]') || useStore.getState().viewing || document.querySelector('[role="dialog"]')) return
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyA') {
      event.preventDefault()
      setSelected(new Set(inOrder.map((one) => one.id)))
    } else if (event.key === 'Escape' && selected.size) {
      event.preventDefault()
      setSelected(new Set())
    }
  }
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  // Ctrl and the wheel: the next size of the tiles, not the page's zoom.
  const resize = useRef<(step: number) => void>(() => undefined)
  resize.current = (step) => setLook({ tiles: TILES[Math.min(TILES.length - 1, Math.max(0, TILES.indexOf(look.tiles) + step))] })
  useEffect(() => {
    const box = scroll.current
    let gone = 0
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      // A touchpad sends many small ones: a size for each full notch.
      gone += event.deltaY
      if (Math.abs(gone) < 60) return
      resize.current(gone < 0 ? 1 : -1)
      gone = 0
    }
    box?.addEventListener('wheel', wheel, { passive: false })
    return () => box?.removeEventListener('wheel', wheel)
  }, [])

  const ids = inOrder.map(shown)
  let index = 0
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="search" aria-label={t('Search the library')} className="flex flex-wrap items-center gap-2 border-b border-divider px-6 py-3">
        <div className="relative w-[260px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
          <Input value={words} onChange={(event) => setWords(event.target.value)} placeholder={t('Prompt or negative prompt')} aria-label={t('Prompt')} className="pl-8" />
        </div>
        <FilterChip
          name={t('Checkpoint')}
          value={filters.model}
          onChange={(model) => change({ model })}
          options={(choices?.models ?? []).map((one) => ({ value: one.name, label: one.name, count: one.count }))}
        />
        <FilterChip
          name="LoRA"
          value={filters.lora}
          onChange={(lora) => change({ lora })}
          options={(choices?.loras ?? []).map((one) => ({ value: one.name, label: one.name, count: one.count }))}
        />
        <FilterChip
          name={t('Style')}
          value={filters.card}
          onChange={(card) => change({ card })}
          options={(choices?.cards ?? []).map((one) => ({ value: `${one.source}\n${one.name}`, label: one.title, count: one.count }))}
        />
        <DateRangeChip name={t('Date')} from={filters.from} to={filters.to} onChange={(from, to) => change({ from, to })} />
        <MoreFilters filters={filters.more} choices={choices} onChange={changeMore} />
        <ToggleGroup value={filters.mark} onValueChange={(mark) => change({ mark })} items={MARKS} className="ml-auto" />
        {(inUse.length > 0 || filtered) && (
          <div role="group" aria-label={t('Filters in use')} className="flex w-full flex-wrap items-center gap-1.5">
            {inUse.map(({ key, name, say }) => (
              <button
                key={key}
                type="button"
                aria-label={t('Clear the filter {0}', name)}
                title={t('Clear the filter {0}', name)}
                onClick={() => changeMore(key, '')}
                className="flex h-6 items-center gap-1 rounded-full border border-chosen bg-chosen-soft px-2 text-xs outline-none hover:border-foreground/40 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              >
                <span className="text-muted-foreground">{name}</span>
                <span className="font-semibold">{say(filters.more[key]!)}</span>
                <X className="size-3 text-muted-foreground" aria-hidden />
              </button>
            ))}
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={clear}>
              {t('Reset all')}</Button>
          </div>
        )}
      </div>
      <div ref={scroll} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3">
        {failed ? (
          <p className="text-sm text-destructive">{failed}</p>
        ) : !found ? (
          <p className="text-sm text-muted-foreground">{t('Looking…')}</p>
        ) : found.total === 0 && !filtered && !found.gone ? (
          <EmptyState
            className="h-full"
            icon={Library}
            title={t('The library is empty')}
            action={
              <Button variant="secondary" onClick={() => useStore.getState().showResults()}>
                {t('Go to Results')}</Button>
            }
          >
            {t('The pictures you pick in the results come here.')}
          </EmptyState>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <p className="mr-auto min-w-0 text-sm text-muted-foreground" title={found.gone > 0 ? t('{0} more matched, but were deleted with their old batches: only picked pictures are kept for good.', found.gone) : undefined}>
                {found.total === 0 ? t('No saved picture matches.') : t('{0} {0|picture|pictures}', found.total)}
                {found.gone > 0 && ` · ${t('{0} deleted with old batches', found.gone)}`}
              </p>
              {pictures.length > 0 && (
                <>
                  <Select label={t('Sort')} value={look.sort} onValueChange={(sort) => setLook({ sort })} items={SORTS} className="w-auto" />
                  <Select label={t('Groups')} value={look.group} onValueChange={(group) => setLook({ group: group as typeof look.group })} items={GROUPS} className="w-auto" />
                  <CaptionMenu fields={look.caption} onChange={(caption) => setLook({ caption })} />
                  <TileSizes label={t('Size of the tiles')} value={look.tiles} sizes={TILES} onChange={(tiles) => setLook({ tiles })} title={(size) => t('Tiles at least {0} pixels wide. Ctrl and the wheel change it too.', TILE_WIDTH[size])} />
                  <span className="h-5 w-px bg-border" aria-hidden />
                  {selected.size > 0 ? (
                    <>
                      <ExportDialog
                        ids={inOrder.filter((one) => selected.has(one.id)).map(shown)}
                        label={t('Export selected ({0})', selected.size)}
                        hint={t('Export the newest version of each selected picture')}
                        row={cn(EXPORT, 'border-foreground/60 font-semibold')}
                      />
                      <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                        {t('Clear the selection')}</Button>
                    </>
                  ) : (
                    <ExportDialog
                      ids={() => (found.total === pictures.length ? Promise.resolve(ids) : api.libraryIds(query(0)).then((answer) => answer.ids.slice(0, MOST)))}
                      label={found.total > MOST ? t('Export the first {0} found', MOST) : t('Export all found ({0})', found.total)}
                      hint={t('Export the newest version of every picture found, also those further down. To export a few, select them: click with Ctrl or Shift, or Ctrl+A for all shown.')}
                      row={EXPORT}
                    />
                  )}
                </>
              )}
            </div>
            {groups.map((group) => (
              <section key={group.key} aria-label={group.title || undefined}>
                {group.title && (
                  <h2 className="mb-2 mt-4 flex items-baseline gap-2 text-sm font-semibold first:mt-0">
                    {group.title}
                    <span className="text-xs font-normal tabular-nums text-muted-foreground">{group.pictures.length}</span>
                  </h2>
                )}
                <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${TILE_WIDTH[look.tiles]}px, 1fr))` }}>
                  {group.pictures.map((picture) => (
                    <FoundTile
                      key={picture.id}
                      picture={picture}
                      large={look.tiles === 'XL'}
                      caption={captionOf(picture, look.caption, look.group !== 'day')}
                      ids={ids}
                      index={index++}
                      onPicked={picked}
                      selected={selected.has(picture.id)}
                      selecting={selected.size > 0}
                      onSelect={(range) => select(picture.id, range)}
                    />
                  ))}
                </div>
              </section>
            ))}
            {pictures.length < found.total && (
              <div className="mt-4 flex justify-center">
                <Button variant="outline" size="sm" onClick={showMore} disabled={more}>
                  {more ? t('Looking…') : t('Show more ({0} left)', found.total - pictures.length)}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** The pictures in their groups, both in the order they came. */
function grouped(pictures: Found[], by: 'none' | 'day' | 'batch'): { key: string; title: string; pictures: Found[] }[] {
  if (by === 'none') return [{ key: 'all', title: '', pictures }]
  const groups = new Map<string, Found[]>()
  for (const picture of pictures) {
    const key = by === 'day' ? dayKey(new Date(picture.created * 1000)) : picture.sheet
    groups.set(key, [...(groups.get(key) ?? []), picture])
  }
  const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(storedLanguage(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  return [...groups].map(([key, list]) => {
    if (by === 'day') return { key, title: day(list[0].created), pictures: list }
    const words = list[0].params.own?.prompt || list[0].params.prompt || t('No prompt')
    return { key, title: words.length > 90 ? `${words.slice(0, 90)}…` : words, pictures: list }
  })
}

/** The filters that are asked for now and then, behind one button; those in use are chips under the row. */
function MoreFilters({ filters, choices, onChange }: { filters: Filters['more']; choices?: LibraryFound['choices']; onChange: (key: MoreKey, value: string) => void }) {
  const any = { value: '', label: t('Any') }
  const list = (key: MoreKey, items: { value: string; label: string }[]) => {
    // One set from Statistics is offered even when the list does not hold it.
    const value = filters[key] ?? ''
    const known = !value || items.some((item) => item.value === value)
    return <Select label={MORE.find((one) => one.key === key)!.name} value={value} onValueChange={(next) => onChange(key, next)} items={[any, ...items, ...(known ? [] : [{ value, label: value }])]} />
  }
  const words = (table: Record<string, string>) => Object.entries(table).map(([value, label]) => ({ value, label }))
  const number = (key: 'steps' | 'cfg' | 'seed', name: string) => (
    <Input value={filters[key] ?? ''} inputMode="decimal" aria-label={name} placeholder={t('Any')} onChange={(event) => onChange(key, event.target.value.replace(/[^\d.]/g, ''))} />
  )
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className={PRESSED}>
          <SlidersHorizontal className="size-3.5" aria-hidden />
          {t('More filters')}
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} aria-label={t('More filters')} className={cn(PANEL, 'grid w-[420px] grid-cols-2 gap-3')}>
          <Field label={t('Orientation')}>{list('shape', words(SHAPES))}</Field>
          <Field label={t('Size')}>{list('size', (choices?.sizes ?? []).map((one) => ({ value: one.name, label: `${one.name.replace('x', ' × ')} (${one.count})` })))}</Field>
          <Field label={t('Stage')}>{list('stage', words(STAGES))}</Field>
          <Field label={t('Made with')}>{list('source', (choices?.sources ?? []).map((one) => ({ value: one.name, label: `${SOURCE_WORDS[one.name] ?? one.name} (${one.count})` })))}</Field>
          <Field label={t('Sampler')}>{list('sampler', (choices?.samplers ?? []).map((one) => ({ value: one.name, label: `${one.name} (${one.count})` })))}</Field>
          <Field label={t('Seed')}>{number('seed', t('Seed'))}</Field>
          <Field label={t('Steps')}>{number('steps', t('Steps'))}</Field>
          <Field label="CFG">{number('cfg', 'CFG')}</Field>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** What the line under each picture says. */
function CaptionMenu({ fields, onChange }: { fields: CaptionField[] | null; onChange: (fields: CaptionField[] | null) => void }) {
  const row = (label: string, on: boolean, onClick: () => void, hint?: string): ReactNode => (
    <button key={label} type="button" role="menuitemcheckbox" aria-checked={on} title={hint} onClick={onClick} className="relative flex h-8 w-full items-center rounded-sm pl-7 pr-2 text-left outline-none hover:bg-accent focus-visible:bg-accent">
      {on && <Check className="absolute left-2 size-3.5" aria-hidden />}
      {label}
    </button>
  )
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className={PRESSED} title={t('What is said under each picture')}>
          {t('Caption')}
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} role="menu" aria-label={t('Caption')} className={cn(PANEL, 'w-[240px] p-1.5')}>
          {row(t('Automatic'), fields === null, () => onChange(null), t('What tells a picture apart: the values of a plot, else the seed, the checkpoint and the time'))}
          <div className="my-1 h-px bg-border" />
          {CAPTION_FIELDS.map(({ value, label }) =>
            row(label, !!fields?.includes(value), () => {
              const next = CAPTION_FIELDS.map((one) => one.value).filter((one) => (one === value ? !fields?.includes(one) : fields?.includes(one)))
              onChange(next.length ? next : null)
            }),
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** One picture found: a click opens it large, Ctrl or Shift selects; what can be done with it on resting. */
function FoundTile({
  picture,
  caption,
  large,
  ids,
  index,
  onPicked,
  selected,
  selecting,
  onSelect,
}: {
  picture: Found
  caption: string
  large: boolean
  ids: string[]
  index: number
  onPicked: (id: string) => void
  selected: boolean
  selecting: boolean
  onSelect: (range: boolean) => void
}) {
  const { view, mark, openFix, readFiles } = useStore.getState()
  const id = picture.final || picture.id
  const seed = seedOf(picture)
  const [busy, setBusy] = useState(false)
  const takeSettings = () => {
    setBusy(true)
    fetch(api.imageUrl(id, 'full'))
      .then((response) => response.blob())
      .then((blob) => readFiles([new File([blob], `${seed || id}.png`, { type: 'image/png' })]))
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  const pick = () => void mark(picture.id, { picked: true }).then(() => onPicked(picture.id))
  const made = picture.made ?? []
  const whole = captionOf(picture, CAPTION_FIELDS.map((field) => field.value))
  return (
    <div className="group relative" data-found={picture.id}>
      <button
        type="button"
        title={`${whole}\n${picture.params.prompt ?? ''}`.trim()}
        aria-label={t('Seed {0}: press to open', seed)}
        onClick={(event) => (event.ctrlKey || event.metaKey || event.shiftKey ? onSelect(event.shiftKey) : view({ ids, index, beside: null }))}
        className={cn(
          'block w-full overflow-hidden rounded-[6px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-foreground',
          selected && 'ring-[3px] ring-chosen',
        )}
      >
        <img
          src={api.imageUrl(id, large ? 'full' : 'thumb')}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={(event) => arrive(event.currentTarget, id)}
          // Not under the pointer itself: Edge opens its own magnifier on Ctrl over a picture, and
          // that takes the clicks after a Ctrl+click.
          className={cn('pointer-events-none block w-full transition-opacity duration-instant', picture.rejected && 'opacity-40 saturate-[.3]')}
          style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
        />
      </button>
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={t('Select')}
        title={t('Select it, to export several at once (also Ctrl+click, Shift+click)')}
        onClick={(event) => onSelect(event.shiftKey)}
        className={cn(
          'absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded border outline-none focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:opacity-100',
          selected ? 'border-chosen bg-chosen text-chosen-foreground' : 'border-foreground/70 bg-[hsl(var(--canvas)/0.6)]',
          !selected && !selecting && 'opacity-0',
        )}
      >
        {selected && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
      </button>
      <div className="mt-1 flex items-center gap-1.5">
        {picture.picked && (
          <span title={t('Picked: kept for good')} className="flex size-3.5 shrink-0 items-center justify-center rounded-full bg-chosen text-chosen-foreground">
            <Check className="size-2.5" strokeWidth={3.5} aria-label={t('Picked')} />
          </span>
        )}
        <p className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">{caption}</p>
        {made.length > 0 && (
          <button
            type="button"
            aria-label={t('{0} versions: open them', made.length + 1)}
            title={t('{0} versions: open them', made.length + 1)}
            onClick={() => view({ ids: [picture.id, ...made], index: made.length, beside: null })}
            className="flex shrink-0 items-center gap-1 rounded px-1 text-2xs tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <Layers className="size-3" aria-hidden />
            {made.length + 1}
          </button>
        )}
      </div>
      <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <Button size="sm" variant="secondary" className="h-6 px-2 text-2xs" onClick={takeSettings} disabled={busy} title={t('Read how it was made, to take its settings into the form')}>
          {t('Settings')}</Button>
        {picture.picked ? (
          <Button size="sm" variant="secondary" className="h-6 px-2 text-2xs" onClick={() => openFix(picture.id)} title={t('Open it in Fix')}>
            {t('Fix')}</Button>
        ) : (
          <Button size="sm" variant="secondary" className="h-6 px-2 text-2xs" onClick={pick} title={t('Pick it: it goes to the tray and is kept for good')}>
            {t('Pick')}</Button>
        )}
      </div>
    </div>
  )
}
