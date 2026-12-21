import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, Plus, Search, Star } from 'lucide-react'

import { api } from '@/api'
import { Select, SliderField } from '@/components/ui/controls'
import { embeddingWord, entryOfCheckpoint, LINES, madeFor, otherBase, ownSettingsLine, shortName, startWeight, triggersOf, weightText } from '@/lib/loras'
import { cn } from '@/lib/utils'
import { modelOf, useStore } from '@/store'
import type { ModelEntry, ModelKind } from '@/types'

import { NO_CHIPS, TriggerChips } from './LoraChips'
import { t } from '@/lib/i18n'

/* The models shelf (handoff 15b §3, variant D1): a kind of the host's models chosen in the pack
 * list, as tiles by folder, with a detail column at the right. The decisions of the owner of
 * 2026-12-07 (§10, 7–10): a checkpoint's line, NoobAI and Illustrious as one line, hiding by
 * line only when both are known, and the hidden ones in a folded group at the bottom. */

export const KIND_NAMES: Record<ModelKind, { many: string; one: string }> = {
  checkpoints: { many: t('Checkpoints'), one: 'checkpoint' },
  loras: { many: 'LoRAs', one: 'LoRA' },
  embeddings: { many: t('Embeddings'), one: 'embedding' },
}

const SORTS: { value: string; label: string; use?: boolean }[] = [
  { value: '', label: t('By folder') },
  { value: 'used', label: t('Most used'), use: true },
  { value: 'picked', label: t('Most picked'), use: true },
  { value: 'last', label: t('Last used'), use: true },
  { value: 'recent', label: t('Newest files') },
]

const FIELD = 'h-[30px] rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** The text of a description, which Civitai gives as HTML. */
const plain = (text: string) =>
  text
    .replace(/<br\s*\/?>|<\/p>/gi, '\n')
    // Inline tags sit inside the words: `<b>detail</b>.` stays `detail.`
    .replace(/<\/?(?:a|b|i|u|em|strong|span|code|small|sup|sub)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()

const megabytes = (size: number) => `${Math.max(1, Math.round(size / (1024 * 1024)))} MB`

/** Base and line of a model, as one line: `SDXL · NoobAI`, or `base unknown`. */
const baseLine = (entry: ModelEntry) => [entry.base || t('base unknown'), entry.line].filter(Boolean).join(' · ')

/** What a tile says under its name. */
function tileLine(entry: ModelEntry, other: string) {
  if (other) return other
  const use = entry.use ? (entry.use.used ? t('used {0} · picked {1}', entry.use.used, entry.use.picked) : t('never used')) : ''
  return [entry.base || t('base unknown'), entry.line, use].filter(Boolean).join(' · ')
}

/** A model's picture, or the first letter of its name where it has none. */
function Picture({ entry, className }: { entry: ModelEntry; className: string }) {
  const [broken, setBroken] = useState(false)
  if (entry.picture && !broken) {
    return (
      <img
        src={api.modelPictureUrl(entry.kind, entry.file)}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setBroken(true)}
        className={cn('rounded-[6px] object-cover', className)}
      />
    )
  }
  return (
    <span aria-hidden className={cn('flex items-center justify-center rounded-[6px] bg-card shadow-[inset_0_0_0_1px_hsl(var(--border))]', className)}>
      <span className="text-[28px] font-bold text-muted-foreground/50">{entry.name.charAt(0).toUpperCase()}</span>
    </span>
  )
}

function StarButton({ entry, onStar, className }: { entry: ModelEntry; onStar: () => void; className?: string }) {
  const on = !!entry.mine.favourite
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? t('Remove {0} from favourites', entry.name) : t('Star {0}', entry.name)}
      onClick={(event) => {
        event.stopPropagation()
        onStar()
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn('flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60', className)}
    >
      <Star className={cn('size-3.5', on ? 'fill-foreground text-foreground' : 'text-muted-foreground')} aria-hidden />
    </button>
  )
}

/** What a model is in the request now: the tag at the bottom of its picture, or ''. */
function useInRequest(): (entry: ModelEntry) => string {
  const chips = useStore((state) => state.request?.loras)
  const prompt = useStore((state) => state.request?.prompt ?? '')
  const model = useStore(modelOf)
  return (entry) => {
    if (entry.kind === 'loras') return chips?.some((chip) => chip.name.toLowerCase() === entry.name.toLowerCase()) ? t('in the request') : ''
    if (entry.kind === 'checkpoints') return model && entryOfCheckpoint(model, [entry]) ? t('in use') : ''
    return prompt.includes(embeddingWord(entry)) ? t('in the words') : ''
  }
}

function Tile({
  entry,
  other,
  tag,
  selected,
  onSelect,
  onMain,
  onStar,
}: {
  entry: ModelEntry
  other: string
  tag: string
  selected: boolean
  onSelect: () => void
  onMain: () => void
  onStar: () => void
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={entry.name}
      onClick={onSelect}
      onDoubleClick={onMain}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        }
      }}
      className={cn('flex w-[150px] flex-col gap-1 rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60', other && 'opacity-45')}
    >
      <div className="relative h-[192px] w-[150px]">
        <Picture entry={entry} className="h-[192px] w-[150px]" />
        {selected && <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[6px] shadow-[inset_0_0_0_2px_hsl(var(--foreground))]" />}
        <StarButton entry={entry} onStar={onStar} className="absolute right-1.5 top-1.5 bg-[hsl(var(--canvas)/0.75)]" />
        {tag && <span className="absolute bottom-1.5 left-1.5 rounded bg-chosen px-1.5 py-px text-[11px] font-semibold text-[hsl(var(--canvas))]">{tag}</span>}
      </div>
      <span className="truncate text-xs font-semibold" title={entry.name}>
        {entry.name}
      </span>
      <span className="truncate text-[11px] text-muted-foreground" title={tileLine(entry, other)}>
        {tileLine(entry, other)}
      </span>
    </div>
  )
}

/** The note the user keeps on a model, kept when the field is left. */
function NoteField({ entry, onNote }: { entry: ModelEntry; onNote: (note: string) => void }) {
  const [text, setText] = useState(entry.mine.note ?? '')
  useEffect(() => setText(entry.mine.note ?? ''), [entry.file, entry.mine.note])
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {t('Your note')}<textarea
        rows={2}
        maxLength={2000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          if (text.trim() !== (entry.mine.note ?? '')) onNote(text)
        }}
        className="block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      />
    </label>
  )
}

const MAIN =
  'flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-input text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

function Detail({
  entry,
  tag,
  onMain,
  onStar,
  onChange,
}: {
  entry: ModelEntry | undefined
  tag: string
  onMain: () => void
  onStar: () => void
  onChange: (entry: ModelEntry) => void
}) {
  const options = useStore((state) => state.options)
  const chips = useStore((state) => state.request?.loras) ?? NO_CHIPS
  const { noteModel, setChip } = useStore.getState()
  const [more, setMore] = useState(false)
  useEffect(() => setMore(false), [entry?.file])
  if (!entry || !options) {
    return <p className="text-xs text-muted-foreground">{t('Choose a model to see what it is.')}</p>
  }
  const note = (changes: Parameters<typeof noteModel>[2]) =>
    void noteModel(entry.kind, entry.file, changes).then((mine) => {
      if (mine) onChange({ ...entry, mine })
    })
  const description = plain(entry.description)
  const words = triggersOf(entry)
  const chipAt = chips.findIndex((chip) => chip.name.toLowerCase() === entry.name.toLowerCase())
  const ticked = chipAt >= 0 ? chips[chipAt].triggers : (entry.mine.triggers ?? words.slice(0, 1))
  const weight = chipAt >= 0 && chips[chipAt].weight !== null && !chips[chipAt].text ? (chips[chipAt].weight ?? 1) : startWeight(entry)
  const fileWeight = entry.weight ?? 1
  // A checkpoint's own settings, under the host's name for it.
  const hostName = entry.kind === 'checkpoints' ? (options.models.find((name) => entryOfCheckpoint(name, [entry])) ?? '') : ''
  const own = hostName ? options.checkpointDefaults?.[hostName] : undefined
  const ownLine = own ? ownSettingsLine(own, options).line : ''
  return (
    <div className="flex flex-col gap-[10px]">
      <Picture entry={entry} className="h-[250px] w-[284px]" />
      <div className="flex items-start gap-2">
        <h2 className="min-w-0 flex-1 break-words text-sm font-bold">{entry.name}</h2>
        <StarButton entry={entry} onStar={onStar} className="-mt-0.5 shrink-0 hover:bg-accent" />
      </div>
      <p className="break-words text-xs text-muted-foreground">
        {entry.file} · {megabytes(entry.size)} · {baseLine(entry)}
      </p>
      {description && (
        <div className="flex flex-col items-start gap-0.5">
          <p className={cn('whitespace-pre-line break-words text-xs leading-snug text-foreground/85', !more && 'line-clamp-6')}>{description}</p>
          {description.length > 300 && (
            <button type="button" className="text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => setMore(!more)}>
              {more ? t('Less') : t('More')}
            </button>
          )}
        </div>
      )}
      {entry.kind === 'loras' && (
        <>
          {words.length ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">{t('Trigger words: selected ones are added to your words')}</span>
              <TriggerChips
                words={words}
                ticked={ticked}
                onChange={(triggers) => {
                  if (chipAt >= 0) setChip(chipAt, { triggers })
                  note({ triggers })
                }}
              />
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t('Its file names no trigger words.')}</p>
          )}
          <div className="flex flex-col gap-1">
            <SliderField
              label={t('Weight')}
              value={weight}
              min={-2}
              max={2}
              step={0.05}
              format={weightText}
              onChange={(value) => {
                const rounded = Math.round(value * 100) / 100
                if (chipAt >= 0 && !chips[chipAt].text) setChip(chipAt, { weight: rounded })
                onChange({
                  ...entry,
                  mine: { ...entry.mine, weight: rounded },
                })
              }}
              onCommit={(value) => note({ weight: Math.round(value * 100) / 100 })}
            />
            {Math.abs(weight - fileWeight) > 0.001 && (
              <p className="text-xs text-muted-foreground">{t('Its file says')}{' '}{weightText(fileWeight)}{t('. Yours is kept for next time.')}</p>
            )}
          </div>
        </>
      )}
      <NoteField entry={entry} onNote={(text) => note({ note: text.trim() || null })} />
      {entry.kind === 'checkpoints' && (
        <>
          <p className="text-xs leading-snug text-muted-foreground">{ownLine ? t('Its own settings: {0}.', ownLine) : t('No settings of its own.')}</p>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0">{t('Family')}</span>
            <Select
              small
              label={t('Model family of {0}', entry.name)}
              className="flex-1 text-foreground"
              value={own?.line ?? ''}
              items={[{ value: '', label: entry.line ? t('From its files: {0}', entry.line) : t('Not set') }, ...LINES.map((line) => ({ value: line, label: line }))]}
              onValueChange={(line) => {
                const { line: _old, ...rest } = own ?? {}
                const defaults = line ? { ...rest, line } : rest
                void useStore
                  .getState()
                  .keepOwnSettings(
                    hostName || entry.file,
                    Object.keys(defaults).length ? defaults : null,
                    line ? t('{0} is in the {1} family.', entry.name, line) : t('{0} has no family set.', entry.name),
                  )
              }}
            />
          </label>
        </>
      )}
      <button type="button" className={MAIN} onClick={onMain} disabled={entry.kind === 'checkpoints' && !!tag}>
        {entry.kind === 'loras' ? (
          tag ? (
            <>
              <Check className="size-4" aria-hidden />
              {t('In the request · remove')}</>
          ) : (
            <>
              <Plus className="size-4" aria-hidden />
              {t('Put in the request')}</>
          )
        ) : entry.kind === 'checkpoints' ? (
          tag ? (
            t('In use')
          ) : (
            t('Use for the next sheet')
          )
        ) : (
          <>
            <Plus className="size-4" aria-hidden />
            {t('Put into the words')}</>
        )}
      </button>
    </div>
  )
}

/** The shelf of one kind of model. `onSelectCheckpoint` is how the hint about a line goes to the checkpoint's own settings. */
export function Shelf({ kind, select, onShowCheckpoint }: { kind: ModelKind; select?: string; onShowCheckpoint: (file: string) => void }) {
  const options = useStore((state) => state.options)
  const model = useStore(modelOf)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const { readModels, noteModel, addChip, removeChip, pickModel, setRequest } = useStore.getState()
  const inRequest = useInRequest()
  const [query, setQuery] = useState('')
  const [favourites, setFavourites] = useState(false)
  const [sort, setSort] = useState('')
  const [found, setFound] = useState<ModelEntry[] | null>(null)
  const [selected, setSelected] = useState(select ?? '')
  const [othersOpen, setOthersOpen] = useState(false)
  const asked = useRef(0)
  useEffect(() => setSelected(select ?? ''), [select, kind])

  useEffect(() => {
    void readModels('checkpoints').catch(() => undefined)
  }, [readModels])

  // The models shown follow the kind, the search, the favourites and the order, a moment after the last key.
  useEffect(() => {
    const mine = ++asked.current
    const plainList = !query && !favourites && !sort
    const timer = window.setTimeout(
      () => {
        const asking = plainList ? readModels(kind, true) : api.models(kind, { q: query, favourites, sort }).then((answer) => answer.models)
        asking
          .then((models) => {
            if (mine === asked.current) setFound(models)
          })
          .catch((error: Error) => {
            if (mine === asked.current) {
              setFound([])
              useStore.setState({ error: error.message })
            }
          })
      },
      query ? 250 : 0,
    )
    return () => window.clearTimeout(timer)
  }, [kind, query, favourites, sort, readModels])
  // Another kind starts as a new search.
  useEffect(() => {
    setFound(null)
    setQuery('')
    setFavourites(false)
    setSort('')
  }, [kind])

  const against = useMemo(() => madeFor(options, model, checkpoints ?? []), [options, model, checkpoints])
  if (!options) return null
  const names = KIND_NAMES[kind]
  const entries = found ?? []
  const shown = entries.filter((entry) => !otherBase(entry, against))
  const others = entries.filter((entry) => otherBase(entry, against))
  const chosen = entries.find((entry) => entry.file === selected)
  const sorts = SORTS.filter((entry) => kind !== 'embeddings' || !entry.use)
  const loaded = shortName(model)
  const family = !!options.modelDefaults?.[model]?.family

  const change = (entry: ModelEntry) => setFound((now) => (now ?? []).map((one) => (one.file === entry.file ? entry : one)))
  // Under Favourites, a model whose star is taken off leaves the list at once, with Undo (remark 5).
  const star = (entry: ModelEntry) => {
    const starring = !entry.mine.favourite
    void noteModel(kind, entry.file, { favourite: starring ? true : null }).then((mine) => {
      if (!mine) return
      if (starring || !favourites) return change({ ...entry, mine })
      let place = -1
      setFound((now) => {
        place = (now ?? []).findIndex((one) => one.file === entry.file)
        return (now ?? []).filter((one) => one.file !== entry.file)
      })
      const notice = t('{0} is no longer a favourite.', entry.name)
      useStore.setState({
        notice,
        noticeUndo: {
          notice,
          run: () =>
            void noteModel(kind, entry.file, { favourite: true }).then((back) => {
              if (!back) return
              setFound((now) => {
                const list = (now ?? []).filter((one) => one.file !== entry.file)
                list.splice(place < 0 ? list.length : Math.min(place, list.length), 0, { ...entry, mine: back })
                return list
              })
            }),
        },
      })
    })
  }
  const main = (entry: ModelEntry) => {
    if (kind === 'loras') {
      const at = useStore.getState().request?.loras?.findIndex((chip) => chip.name.toLowerCase() === entry.name.toLowerCase()) ?? -1
      if (at >= 0) removeChip(at)
      else addChip(entry.name)
    } else if (kind === 'checkpoints') {
      const name = options.models.find((one) => entryOfCheckpoint(one, [entry]))
      if (name) pickModel(name)
      else
        useStore.setState({
          error: t('The engine does not list that checkpoint as one it can load.'),
        })
    } else {
      const word = embeddingWord(entry)
      const prompt = useStore.getState().request?.prompt ?? ''
      if (!prompt.includes(word))
        setRequest({
          prompt: prompt.trim() ? `${prompt.replace(/[\s,]+$/, '')}, ${word}` : word,
        })
    }
  }

  /** The tiles of some models, by folder when the order is by folder. */
  const tiles = (list: ModelEntry[], grouped: boolean) => {
    const groups: { folder: string; entries: ModelEntry[] }[] = []
    for (const entry of list) {
      const folder = grouped ? entry.folder : ''
      const last = groups[groups.length - 1]
      if (last && last.folder === folder) last.entries.push(entry)
      else groups.push({ folder, entries: [entry] })
    }
    return groups.map((group, index) => (
      <section key={`${group.folder}:${index}`} className="flex flex-col gap-2">
        {grouped && (
          <h3 className={cn('flex items-baseline gap-2', index > 0 && 'mt-3')}>
            <span className="text-base font-semibold text-foreground">{group.folder || t('In the folder itself')}</span>
            <span className="text-[13px] tabular-nums text-muted-foreground">{group.entries.length}</span>
          </h3>
        )}
        <div className="flex flex-wrap gap-3">
          {group.entries.map((entry) => (
            <Tile
              key={entry.file}
              entry={entry}
              other={otherBase(entry, against)}
              tag={inRequest(entry)}
              selected={entry.file === selected}
              onSelect={() => setSelected(entry.file)}
              onMain={() => main(entry)}
              onStar={() => star(entry)}
            />
          ))}
        </div>
      </section>
    ))
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Where the middle column is narrow (1280 px), the count goes under the rest and the search gives way first. */}
        <div className="mt-[10px] flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-4">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <label className="relative flex w-[320px] min-w-[120px] max-w-full shrink items-center">
              <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" aria-hidden />
              <input
                type="search"
                aria-label={t('Find {0}', names.many)}
                className={cn(FIELD, 'w-full pl-7')}
                value={query}
                placeholder={t('Search names, trigger words, tags')}
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <button
              type="button"
              aria-pressed={favourites}
              onClick={() => setFavourites(!favourites)}
              className={cn(
                'flex h-[30px] shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                favourites ? 'border-foreground/60 bg-secondary text-foreground' : 'border-input text-muted-foreground hover:text-foreground',
              )}
            >
              <Star className={cn('size-3.5', favourites && 'fill-foreground')} aria-hidden />
              {t('Favourites')}</button>
            <Select small label={t('Sort')} className="w-auto shrink-0" value={sort} onValueChange={setSort} items={sorts.map((entry) => ({ value: entry.value, label: entry.label }))} />
          </div>
          <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
            {found ? `${entries.length} ${entries.length === 1 ? names.one : names.many}` : names.many} ·{' '}
            {against.base ? t('made for {0}', [against.base, against.line].filter(Boolean).join(' · ')) : t('base unknown')} ({loaded || t('none')})
          </span>
        </div>
        {kind === 'loras' && !family && !against.line && model && (
          <p className="mx-4 mt-2 shrink-0 text-xs text-muted-foreground">
            {loaded} {' '}{t('has no family set.')}{' '}
            <button
              type="button"
              className="text-foreground underline-offset-2 hover:underline"
              onClick={() => {
                const entry = entryOfCheckpoint(model, checkpoints ?? [])
                if (entry) onShowCheckpoint(entry.file)
              }}
            >
              {t('Set it')}</button>{' '}
            {t('to hide LoRAs for other families.')}</p>
        )}
        <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-3 pt-3">
          {found === null ? (
            <p className="text-xs text-muted-foreground">{t('Reading the model folders…')}</p>
          ) : entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {query ? t('Nothing matches “{0}”.', query) : favourites ? t('No {0} are starred.', names.many) : t('No {0} in the engine\'s folders.', names.many)}
            </p>
          ) : (
            <>
              {shown.length === 0 && (
                <p className="text-sm text-muted-foreground">{query ? t('Nothing matches “{0}” for this model.', query) : t('None for this model.')}</p>
              )}
              {tiles(shown, !sort)}
              {others.length > 0 && (
                <section className="flex flex-col gap-2 border-t pt-3">
                  <button
                    type="button"
                    aria-expanded={othersOpen}
                    onClick={() => setOthersOpen(!othersOpen)}
                    className="flex items-center gap-1 self-start rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    <ChevronRight className={cn('size-3.5 transition-transform', othersOpen && 'rotate-90')} aria-hidden />
                    {t('For other bases (')}{others.length})
                  </button>
                  {othersOpen && tiles(others, false)}
                </section>
              )}
            </>
          )}
        </div>
      </div>
      <aside aria-label={t('The chosen model')} className="scroll-thin w-[300px] shrink-0 overflow-y-auto border-l py-3 pl-4 pr-2">
        <Detail
          entry={chosen}
          tag={chosen ? inRequest(chosen) : ''}
          onMain={() => chosen && main(chosen)}
          onStar={() => chosen && star(chosen)}
          onChange={change}
        />
      </aside>
    </div>
  )
}
