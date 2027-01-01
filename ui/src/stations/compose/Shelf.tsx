import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Check, ChevronRight, FolderOpen, Hash, Layers, NotebookPen, Plus, SlidersHorizontal, SquareCheck, Star, Trash2, X } from 'lucide-react'

import { Button, ICON_GHOST, SMALL_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { api } from '@/api'
import { FilterMany } from '@/components/ui/filter'
import { FoldAll, FoldButton } from '@/components/ui/fold'
import { NearTiles, useNear } from '@/components/ui/near'
import { useFolds } from '@/lib/folds'
import { Described } from '@/components/Described'
import { SectionName, Select, SliderField } from '@/components/ui/controls'
import { FamilyChoice, FamilyWhy, hasFamily } from '@/components/FamilyChoice'
import { useLoraPlace } from '@/lib/loraPlace'
import { MAKES, animaNote, embeddingWord, entryOfCheckpoint, fitOf, fitWords, makesOf, makesPictures, type Makes, otherBase, ownSettingsLine, recommendedOf, shortName, startWeight, triggersOf, weightText } from '@/lib/loras'
import { useDeleteModels } from '@/lib/deleteModels'
import { modelTitle } from '@/lib/modelTitle'
import { cn } from '@/lib/utils'
import { fail, modelOf, notesKept, useStore } from '@/store'
import type { ModelEntry, ModelKind } from '@/types'

import { TriggerChips } from './LoraChips'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'

/* The models shelf: a kind of the host's models chosen in the pack
 * list, as tiles by folder, with a detail column at the right. The decisions of the owner of
 * 2026-12-07 (§10, 7–10): a checkpoint's line, NoobAI and Illustrious as one line, hiding by
 * line only when both are known, and the hidden ones in a folded group at the bottom. */

/** How many of a kind, said whole: the number asks for its own form of the word. */
const howMany = (kind: ModelKind, number: number) =>
  kind === 'checkpoints' ? t('{0} {0|checkpoint|checkpoints}', number) : kind === 'loras' ? t('{0} {0|LoRA|LoRAs}', number) : t('{0} {0|embedding|embeddings}', number)

export const KIND_NAMES: Record<ModelKind, { many: string }> = {
  checkpoints: { many: t('Checkpoints') },
  loras: { many: t('LoRAs') },
  embeddings: { many: t('Embeddings') },
}

const SORTS: { value: string; label: string; use?: boolean }[] = [
  { value: '', label: t('By folder') },
  { value: 'base', label: t('By model family') },
  { value: 'used', label: t('Most used'), use: true },
  { value: 'picked', label: t('Most picked'), use: true },
  { value: 'last', label: t('Last used'), use: true },
  { value: 'recent', label: t('Newest files') },
]

/** A model that names no family, among the values of a filter. */
const UNKNOWN = '\u0000unknown'
const baseOf = (entry: ModelEntry) => entry.base || UNKNOWN
const lineOf = (entry: ModelEntry) => entry.line || UNKNOWN
const typeOf = (entry: ModelEntry) => makesOf(entry) || UNKNOWN
const TYPE_NAMES: Record<Makes, string> = { pictures: t('Pictures'), video: t('Video'), audio: t('Sound'), mesh: t('3D') }
const OPEN_STATION: Record<Exclude<Makes, 'pictures'>, string> = { video: t('Open the Video station'), audio: t('Open the Audio station'), mesh: t('Open the 3D station') }
const filterWord = (value: string) => (value === UNKNOWN ? t('not stated') : (TYPE_NAMES[value as Makes] ?? value))

/** The values of a filter, by how many models have each, the unnamed ones last. */
function counted(entries: ModelEntry[], of: (entry: ModelEntry) => string, chosen: string[]) {
  const counts = new Map<string, number>(chosen.map((value) => [value, 0]))
  for (const entry of entries) counts.set(of(entry), (counts.get(of(entry)) ?? 0) + 1)
  return [...counts]
    .sort(([a, one], [b, two]) => Number(a === UNKNOWN) - Number(b === UNKNOWN) || two - one || a.localeCompare(b))
    .map(([value, count]) => ({ value, label: filterWord(value), count }))
}


const megabytes = (size: number) => (size >= 1024 ** 3 ? `${(size / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(size / (1024 * 1024)))} MB`)

const KIND_ICONS = { checkpoints: Box, loras: Layers, embeddings: Hash }

/** Base and line of a model, as one line: `SDXL · NoobAI`, or `base unknown`. */
const baseLine = (entry: ModelEntry) => [entry.base || t('base unknown'), entry.line].filter(Boolean).join(' · ')

/** How many pictures a checkpoint made, a line of its own. */
const madeLine = (entry: ModelEntry) => (entry.use?.used ? t('{0} {0|picture|pictures} made · picked {1}', entry.use.used, entry.use.picked) : t('no pictures yet'))

/** The checkpoints as the engine names them, by the file of the index: by the path, else by the file's name. */
function hostNames(models: string[], entries: ModelEntry[]): Map<string, string> {
  const plain = (name: string) => name.replace(/\s*\[[0-9a-fA-F]+\]\s*$/, '').replace(/\\/g, '/').toLowerCase()
  const last = (path: string) => path.replace(/^.*\//, '')
  const paths = new Map<string, string>()
  const files = new Map<string, string>()
  for (const name of models) {
    const path = plain(name)
    if (!paths.has(path)) paths.set(path, name)
    if (!files.has(last(path))) files.set(last(path), name)
  }
  const found = new Map<string, string>()
  for (const entry of entries) {
    const file = entry.file.toLowerCase()
    const name = paths.get(file) ?? files.get(last(file))
    if (name) found.set(entry.file, name)
  }
  return found
}

/** How often a model was used, a line of its own under a tile's base. */
const useLine = (entry: ModelEntry) => (entry.use ? (entry.use.used ? t('used {0} · picked {1}', entry.use.used, entry.use.picked) : '') : '')

/** What a model is, in a few plain words: the note kept on it, else its description's text. */
const aboutLine = (entry: ModelEntry) => {
  const text = entry.mine.note?.trim() || entry.description
  if (!/[<&]/.test(text)) return text.replace(/\s+/g, ' ').trim()
  // A document that runs and loads nothing, as in Described; a tag parts the words.
  return (new DOMParser().parseFromString(text.replace(/</g, ' <'), 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** A model's picture; without one, what kind of model it is, its base and its size. */
function Picture({ entry, className, whole, onBroken }: { entry: ModelEntry; className: string; whole?: boolean; onBroken?: () => void }) {
  const [broken, setBroken] = useState(false)
  if (entry.picture && !broken) {
    return (
      <img
        src={api.modelPictureUrl(entry.kind, entry.file)}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => {
          setBroken(true)
          onBroken?.()
        }}
        className={cn('rounded-[6px]', whole ? 'object-contain' : 'object-cover', className)}
      />
    )
  }
  const Icon = KIND_ICONS[entry.kind]
  return (
    <span aria-hidden className={cn('flex flex-col items-center justify-center gap-1.5 rounded-[6px] bg-card text-muted-foreground shadow-[inset_0_0_0_1px_hsl(var(--border))]', className)}>
      <Icon className="size-6" />
      <span className="text-xs">{entry.base || t('base unknown')}</span>
      <span className="text-2xs tabular-nums">{megabytes(entry.size)}</span>
    </span>
  )
}

/** The picture of a model as large as the window; a click or Escape closes it. */
function LargePicture({ entry, onClose }: { entry: ModelEntry; onClose: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    button.current?.focus()
    return () => before?.focus()
  }, [])
  return (
    <div role="dialog" aria-modal aria-label={t('The preview of {0}', entry.name)} className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.92)]">
      <button
        ref={button}
        type="button"
        aria-label={t('Close')}
        onClick={onClose}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' && event.key !== 'Tab') return
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') onClose()
        }}
        className="flex size-full cursor-zoom-out items-center justify-center p-8 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring"
      >
        <img src={api.modelPictureUrl(entry.kind, entry.file)} alt="" className="max-h-full max-w-full rounded-[6px] object-contain" />
      </button>
    </div>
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
      className={cn('flex size-6 items-center justify-center rounded-md outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', className)}
    >
      <Star className={cn('size-3.5', on ? 'fill-foreground text-foreground' : 'text-muted-foreground')} aria-hidden />
    </button>
  )
}

/** What a model is in the request now: the tag at the bottom of its picture, or ''. */
function useInRequest(): (entry: ModelEntry) => string {
  const { chips } = useLoraPlace()
  const prompt = useStore((state) => state.request?.prompt ?? '')
  const model = useStore(modelOf)
  return (entry) => {
    if (entry.kind === 'loras') return chips.some((chip) => chip.name.toLowerCase() === entry.name.toLowerCase()) ? t('in use') : ''
    if (entry.kind === 'checkpoints') return model && entryOfCheckpoint(model, [entry]) ? t('in use') : ''
    return prompt.includes(embeddingWord(entry)) ? t('in the prompt') : ''
  }
}

/** Drawn again only when what it shows changes: with thousands of models, a letter of the prompt
 * would draw every one of them. */
const Tile = memo(function Tile({
  entry,
  other,
  tag,
  compact,
  selected,
  marked,
  marking,
  onSelect,
  onMark,
  onDelete,
  onBin,
  loaded = false,
  settings = '',
  onMain,
  onStar,
  onSettings,
}: {
  entry: ModelEntry
  other: string
  tag: string
  /** No model beside it has a picture: a row of its icon and its words. */
  compact: boolean
  selected: boolean
  /** Ticked among several, and whether any is. */
  marked: boolean
  marking: boolean
  onSelect: (entry: ModelEntry) => void
  onMark: (entry: ModelEntry, range: boolean) => void
  onDelete: (entry: ModelEntry) => void
  onBin: (entry: ModelEntry) => void
  onMain: (entry: ModelEntry) => void
  onStar: (entry: ModelEntry) => void
  /** A checkpoint that lies in the memory now. */
  loaded?: boolean
  /** The settings recommended for a checkpoint, as a line; '' where there are none to take. */
  settings?: string
  onSettings?: (entry: ModelEntry) => void
}) {
  const checkpoint = entry.kind === 'checkpoints'
  const Icon = KIND_ICONS[entry.kind]
  const sign = tag && <span className="rounded bg-chosen px-1.5 py-px text-2xs font-semibold text-chosen-foreground">{tag}</span>
  const about = aboutLine(entry)
  // A row says its base and its size, whole; how often it was used only where it was.
  const line = checkpoint
    ? [baseLine(entry), megabytes(entry.size)].join(' · ')
    : compact
    ? [other || baseLine(entry), megabytes(entry.size), entry.use?.used ? t('used {0} · picked {1}', entry.use.used, entry.use.picked) : ''].filter(Boolean).join(' · ')
    : other || baseLine(entry)
  const use = checkpoint ? madeLine(entry) : compact || other ? '' : useLine(entry)
  const take = settings && onSettings && (
    <button
      type="button"
      aria-label={t('Use {0} with its recommended settings', entry.name)}
      title={`${t('Use it with its recommended settings')}\n${settings}`}
      onClick={(event) => {
        event.stopPropagation()
        onSettings(entry)
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn('flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', compact ? 'hover:bg-accent' : 'bg-[hsl(var(--canvas)/0.75)]')}
    >
      <SlidersHorizontal className="size-3.5" aria-hidden />
    </button>
  )
  const tick = (
    <button
      type="button"
      role="checkbox"
      aria-checked={marked}
      aria-label={t('Select {0}', entry.name)}
      title={t('Select it, to delete several at once (also Ctrl+click, Shift+click)')}
      onClick={(event) => {
        event.stopPropagation()
        onMark(entry, event.shiftKey)
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        'absolute flex size-5 items-center justify-center rounded border outline-none focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:opacity-100',
        compact ? 'inset-0' : 'left-1.5 top-1.5',
        marked ? 'border-chosen bg-chosen text-chosen-foreground' : compact ? 'border-foreground/70 bg-card' : 'border-foreground/70 bg-[hsl(var(--canvas)/0.6)]',
        !marked && !marking && 'opacity-0',
      )}
    >
      {marked && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
    </button>
  )
  // While several are picked one press deletes them all: then it stands in the bar alone.
  const bin = !marking && (
    <button
      type="button"
      aria-label={t('Delete {0}', entry.name)}
      title={t('Into the Recycle Bin, with its preview and its settings file.')}
      onClick={(event) => {
        event.stopPropagation()
        onBin(entry)
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn('flex size-6 shrink-0 items-center justify-center rounded-md text-destructive outline-none hover:bg-destructive hover:text-destructive-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', !compact && 'bg-[hsl(var(--canvas)/0.75)]')}
    >
      <Trash2 className="size-3.5" aria-hidden />
    </button>
  )
  return (
    <div
      role="button"
      tabIndex={0}
      data-model-file={entry.file}
      aria-pressed={selected}
      aria-label={entry.name}
      onClick={(event) => (marking || event.ctrlKey || event.metaKey || event.shiftKey ? onMark(entry, event.shiftKey) : onSelect(entry))}
      // Shift and a click would mark the words between.
      onMouseDown={(event) => event.shiftKey && event.preventDefault()}
      onDoubleClick={(event) => !marking && !event.ctrlKey && !event.metaKey && !event.shiftKey && onMain(entry)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          if (marking) onMark(entry, false)
          else onSelect(entry)
        } else if (event.key === 'Delete' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.repeat) {
          event.preventDefault()
          event.stopPropagation()
          onDelete(entry)
        }
      }}
      className={cn(
        'group min-w-0 cursor-pointer rounded-[6px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        compact
          ? cn('flex items-start gap-2.5 bg-card px-2.5 py-2.5 hover:bg-accent', selected ? 'shadow-[inset_0_0_0_2px_hsl(var(--foreground))]' : 'shadow-[inset_0_0_0_1px_hsl(var(--border))]')
          : 'flex flex-col gap-1',
      )}
    >
      {compact ? (
        <span className="relative mt-0.5 size-5 shrink-0">
          <Icon className={cn('size-5 text-muted-foreground', other && 'opacity-45')} aria-hidden />
          {tick}
        </span>
      ) : (
        <div className="relative aspect-[25/32] w-full overflow-hidden rounded-[6px]">
          <Picture entry={entry} className={cn('size-full', other && 'opacity-45')} />
          {selected && <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[6px] shadow-[inset_0_0_0_2px_hsl(var(--foreground))]" />}
          {tick}
          <span className="absolute right-1.5 top-1.5 flex gap-1">
            {take}
            <StarButton entry={entry} onStar={() => onStar(entry)} className="bg-[hsl(var(--canvas)/0.75)]" />
          </span>
          {sign && <span className="absolute bottom-1.5 left-1.5 flex">{sign}</span>}
          {bin && <span className="absolute bottom-1.5 right-1.5 flex">{bin}</span>}
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {/* In a row the tag stands by the star and takes its room from the name alone: what is under it never moves. */}
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cn('min-w-0 flex-1 text-sm font-semibold leading-snug [overflow-wrap:anywhere]', checkpoint ? 'line-clamp-4' : compact ? 'truncate' : 'line-clamp-2')} title={entry.name}>
            {modelTitle(entry.name)}
          </span>
          {compact && sign && <span data-in-use className="-my-0.5 flex shrink-0">{sign}</span>}
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <span data-kind-line className={cn('text-xs', compact || checkpoint ? 'leading-snug' : 'truncate', other ? 'text-foreground/80' : 'text-muted-foreground')} title={line}>
            {line}
          </span>
        </span>
        {use && (
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {loaded && (
              <span data-loaded title={t('The model is loaded')} className="flex items-center gap-1 text-foreground">
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
                {t('loaded')}
              </span>
            )}
            <span className="min-w-0 truncate">{use}</span>
          </span>
        )}
        {about && <span data-about className={cn('mt-0.5 text-xs leading-snug [overflow-wrap:anywhere]', compact ? 'line-clamp-3' : 'line-clamp-2')}>{about}</span>}
      </div>
      {compact && take}
      {compact && (
        <span className="flex shrink-0 flex-col items-center justify-between gap-1 self-stretch">
          <StarButton entry={entry} onStar={() => onStar(entry)} className="shrink-0" />
          {bin}
        </span>
      )}
    </div>
  )
})

/** A preview for a model that has none: from a file, or the newest result. */
function SetPreview({ entry, onSet }: { entry: ModelEntry; onSet: () => void }) {
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const newest = useStore((state) => {
    let found: { id: string; created: number } | undefined
    for (const sheet of state.sheets) for (const picture of sheet.pictures) if (!found || picture.created > found.created) found = picture
    return found?.id ?? ''
  })
  const keep = async (picture: () => Promise<Blob>) => {
    setBusy(true)
    try {
      await api.setModelPreview(entry.kind, entry.file, await picture())
      onSet()
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const button = 'rounded text-foreground underline-offset-2 outline-none hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'
  return (
    <div role="group" aria-label={t('Set a preview')} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>{t('Set a preview')}</span>
      <button type="button" disabled={busy} className={button} onClick={() => file.current?.click()}>
        {t('From a file…')}
      </button>
      {newest && (
        <button
          type="button"
          disabled={busy}
          className={button}
          onClick={() =>
            void keep(async () => {
              const answer = await fetch(api.imageUrl(newest, 'full'))
              if (!answer.ok) throw new Error(t('That picture could not be read.'))
              return answer.blob()
            })
          }
        >
          {t('The newest result')}
        </button>
      )}
      <input
        ref={file}
        type="file"
        accept="image/png,image/webp,image/jpeg"
        hidden
        onChange={(event) => {
          const chosen = event.target.files?.[0]
          event.target.value = ''
          if (chosen) void keep(() => Promise.resolve(chosen))
        }}
      />
    </div>
  )
}

/** The note the user keeps on a model, kept when the field is left. */
function NoteField({ entry, onNote }: { entry: ModelEntry; onNote: (note: string) => void }) {
  const [text, setText] = useState(entry.mine.note ?? '')
  const [writing, setWriting] = useState(false)
  useEffect(() => setText(entry.mine.note ?? ''), [entry.file, entry.mine.note])
  useEffect(() => setWriting(false), [entry.file])
  if (!writing && !entry.mine.note) {
    return (
      <button
        type="button"
        onClick={() => setWriting(true)}
        className="flex items-center gap-1.5 self-start rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        <NotebookPen className="size-3.5" aria-hidden />
        {t('Add a note')}
      </button>
    )
  }
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {t('Your note')}<textarea
        rows={2}
        autoFocus={writing}
        maxLength={2000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          if (text.trim() !== (entry.mine.note ?? '')) onNote(text)
          setWriting(false)
        }}
        className="block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      />
    </label>
  )
}

const MAIN =
  cn(SMALL_OUTLINE, 'h-8 w-full text-sm')

function Detail({
  entry,
  tag,
  onMain,
  onStar,
  onSettings,
  onChange,
  onDelete,
  onClose,
}: {
  entry: ModelEntry
  tag: string
  onMain: () => void
  onStar: () => void
  onSettings: () => void
  onChange: (entry: ModelEntry) => void
  onDelete: () => void
  onClose: () => void
}) {
  const options = useStore((state) => state.options)
  const { chips, set: setChip, against, model, film } = useLoraPlace()
  const { noteModel } = useStore.getState()
  const [large, setLarge] = useState(false)
  // The preview could not be read: then there is nothing to open large.
  const [broken, setBroken] = useState(false)
  if (!options) return null
  const fit = entry.kind === 'loras' ? fitOf(entry, against) : ''
  const half = entry.kind === 'loras' && fit !== 'no' ? film?.note(entry.name) : ''
  const note = (changes: Parameters<typeof noteModel>[2]) =>
    void noteModel(entry.kind, entry.file, changes).then((mine) => {
      if (mine) onChange({ ...entry, mine })
    })
  const words = triggersOf(entry)
  const inUse = chips.find((chip) => chip.name.toLowerCase() === entry.name.toLowerCase())
  const anima = animaNote(entry, options, model, inUse?.blocks?.toUpperCase()).note
  const chipAt = chips.findIndex((chip) => chip.name.toLowerCase() === entry.name.toLowerCase())
  const ticked = chipAt >= 0 ? chips[chipAt].triggers : (entry.mine.triggers ?? words.slice(0, 1))
  const weight = chipAt >= 0 && chips[chipAt].weight !== null && !chips[chipAt].text ? (chips[chipAt].weight ?? 1) : startWeight(entry)
  const fileWeight = entry.weight ?? 1
  // A checkpoint's own settings, under the host's name for it.
  const hostName = entry.kind === 'checkpoints' ? (options.models.find((name) => entryOfCheckpoint(name, [entry])) ?? '') : ''
  const own = hostName ? options.checkpointDefaults?.[hostName] : undefined
  const recommended = hostName && makesPictures(entry) ? recommendedOf(options, hostName) : null
  return (
    <>
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-[10px] overflow-y-auto overflow-x-hidden px-4 py-3">
      <div className="flex items-start gap-1">
        <h2 className="min-w-0 flex-1 text-sm font-bold [overflow-wrap:anywhere]">{entry.name}</h2>
        <StarButton entry={entry} onStar={onStar} className="-mt-0.5 shrink-0 hover:bg-accent" />
        <button
          type="button"
          aria-label={t('Close the details')}
          onClick={onClose}
          className={cn(ICON_GHOST, '-mt-0.5 size-6')}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      {entry.picture && !broken && (
        <button
          type="button"
          aria-label={t('Show the preview of {0} large', entry.name)}
          onClick={() => setLarge(true)}
          className="shrink-0 cursor-zoom-in rounded-[6px] bg-card outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <Picture entry={entry} whole onBroken={() => setBroken(true)} className="mx-auto max-h-[300px] w-full" />
        </button>
      )}
      {!entry.picture && <SetPreview entry={entry} onSet={() => onChange({ ...entry, picture: true })} />}
      {large && <LargePicture entry={entry} onClose={() => setLarge(false)} />}
      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {entry.file} · {megabytes(entry.size)} · {baseLine(entry)}
      </p>
      {fit && <p data-fit={fit} className={cn('text-xs leading-snug', fit === 'no' ? 'text-destructive' : fit === 'architecture' ? 'text-warning' : 'text-muted-foreground')}>{fitWords(fit, !!film)}</p>}
      {anima && <p data-anima className="text-xs leading-snug text-muted-foreground">{anima}</p>}
      {half && <p className="text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{half}</p>}
      {entry.description.trim() && <Described text={entry.description} />}
      {entry.kind === 'loras' && (
        <>
          {words.length ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">{t('Trigger words: selected ones are added to the prompt')}</span>
              <TriggerChips
                all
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
              <p className="text-xs text-muted-foreground">{t('Its file says')}{' '}{weightText(fileWeight)}{t('. Your weight is kept for next time.')}</p>
            )}
          </div>
        </>
      )}
      <NoteField entry={entry} onNote={(text) => note({ note: text.trim() || null })} />
      {entry.kind === 'checkpoints' && (
        <>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {hostName === options.model && (
              <span className="flex items-center gap-1 text-foreground" title={t('The model is loaded')}>
                <span aria-hidden className="size-1.5 rounded-full bg-success" />
                {t('loaded')}
              </span>
            )}
            <span>{madeLine(entry)}</span>
          </p>
          {recommended && (
            <section aria-label={t('Recommended settings')} className="flex flex-col gap-1.5">
              <SectionName>{t('Recommended settings')}</SectionName>
              <p className="text-xs leading-snug text-muted-foreground">
                {ownSettingsLine(recommended.values, options).line}
                <span className="block">{recommended.whose === 'own' ? t('Kept by you for this checkpoint') : recommended.whose === 'family' ? t('Usual for its family') : t('The usual settings')}</span>
              </p>
              <button type="button" className={cn(SMALL_OUTLINE, 'self-start')} onClick={onSettings}>
                {tag ? t('Put them into the form') : t('Use it with these settings')}
              </button>
            </section>
          )}
          {hasFamily(entry.base) && (
            <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="shrink-0">{t('Family')}</span>
              <FamilyChoice
                name={entry.name}
                value={own?.line ?? ''}
                fileLine={entry.line}
                onChange={(line) => {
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
            </div>
            <FamilyWhy set={!!(own?.line || entry.line)} />
            </div>
          )}
        </>
      )}
    </div>
    <div className="shrink-0 border-t px-4 py-3">
      <button type="button" className={MAIN} onClick={onMain} disabled={entry.kind === 'checkpoints' && makesPictures(entry) && !!tag}>
        {entry.kind === 'loras' ? (
          tag ? (
            <>
              <Check className="size-4" aria-hidden />
              {t('In use · remove')}</>
          ) : (
            <>
              <Plus className="size-4" aria-hidden />
              {t('Use it')}</>
          )
        ) : entry.kind === 'checkpoints' ? (
          !makesPictures(entry) ? (
            OPEN_STATION[makesOf(entry) as keyof typeof OPEN_STATION]
          ) : tag ? (
            t('In use')
          ) : (
            t('Use for generation')
          )
        ) : (
          <>
            <Plus className="size-4" aria-hidden />
            {t('Add to the prompt')}</>
        )}
      </button>
      <div className="mt-1.5 flex flex-wrap justify-between gap-1">
        <button type="button" className={cn(SMALL_GHOST, 'px-1.5')} onClick={() => void api.revealModel(entry).catch(fail)}>
          <FolderOpen aria-hidden />
          {t('Show in folder')}
        </button>
        <button type="button" className={cn(SMALL_GHOST, 'px-1.5 text-destructive hover:text-destructive')} title={t('Into the Recycle Bin, with its preview and its settings file. The Delete key does the same.')} onClick={onDelete}>
          <Trash2 aria-hidden />
          {t('Delete')}
        </button>
      </div>
    </div>
    </>
  )
}

const fileOf = (entry: ModelEntry) => entry.file
/** A tile before it is drawn: its picture, a line of its name and two under it; a row of words: two lines. */
const tileTall = (_: ModelEntry, width: number) => (width * 32) / 25 + 66
const rowTall = () => 62

/** The shelf of one kind of model. `onSelectCheckpoint` is how the hint about a line goes to the checkpoint's own settings. */
export function Shelf({ kind, select, onShowCheckpoint }: { kind: ModelKind; select?: string; onShowCheckpoint?: (file: string) => void }) {
  const options = useStore((state) => state.options)
  const { chips, against, model, film, add: addChip, remove: removeChip } = useLoraPlace()
  const checkpoints = useStore((state) => state.models.checkpoints)
  const { readModels, noteModel, pickModel, setRequest } = useStore.getState()
  const inRequest = useInRequest()
  const [typed, setQuery] = useState('')
  const query = typed.trim()
  const [favourites, setFavourites] = useState(false)
  const [sort, setSort] = useState('')
  const [bases, setBases] = useState<string[]>([])
  const [lines, setLines] = useState<string[]>([])
  const [types, setTypes] = useState<string[]>([])
  const [found, setFound] = useState<ModelEntry[] | null>(null)
  const [selected, setSelected] = useState(select ?? '')
  const [othersOpen, setOthersOpen] = useState<string[]>([])
  /** Ticked for what is done to several at once, and the one ticked last. */
  const [marked, setMarked] = useState<string[]>([])
  const lastMarked = useRef('')
  /** `Select` is on: a press on a tile ticks it. */
  const [picking, setPicking] = useState(false)
  const seen = useStore((state) => state.modelsSeen)
  const asked = useRef(0)
  const list = useRef<HTMLDivElement>(null)
  const near = useNear(list)
  useEffect(() => setSelected(select ?? ''), [select, kind])
  // The details take a part of the width: the tile chosen stays in sight as the others move up.
  const ready = found !== null
  useEffect(() => {
    if (selected && ready) near.reveal(selected)
  }, [selected, ready, near])
  // A weight or a word kept elsewhere (the LoRA's own popover) is the same one here.
  const kept = useStore((state) => state.models[kind])
  useEffect(() => {
    if (!kept) return
    const mine = new Map(kept.map((entry) => [entry.file, entry.mine]))
    setFound((now) => now && now.map((entry) => (mine.has(entry.file) ? { ...entry, mine: mine.get(entry.file)! } : entry)))
  }, [kept])

  useEffect(() => {
    void readModels('checkpoints').catch(() => undefined)
    void useStore.getState().lookForModels()
  }, [readModels, kind])

  // The models shown follow the kind, the search, the favourites and the order, a moment after the last key.
  useEffect(() => {
    const mine = ++asked.current
    const order = sort === 'base' ? '' : sort // grouped here, in the order of the folders
    const plainList = !query && !favourites && !order
    const timer = window.setTimeout(
      () => {
        const asking = plainList ? readModels(kind, true) : (favourites ? notesKept() : Promise.resolve()).then(() => api.models(kind, { q: query, favourites, sort: order })).then((answer) => {
          useStore.getState().sawModels(kind, answer.models, true)
          return answer.models
        })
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
  }, [kind, query, favourites, sort, readModels, seen])
  // Another kind starts as a new search.
  useEffect(() => {
    setFound(null)
    setQuery('')
    setFavourites(false)
    setSort('')
    setBases([])
    setLines([])
    setTypes([])
    setMarked([])
    setPicking(false)
  }, [kind])

  const searching = !!query || favourites || types.length > 0 || bases.length > 0 || lines.length > 0
  const folds = useFolds(kind, searching ? JSON.stringify([query, favourites, types, bases, lines]) : '')
  /** The group a model is in, as it is kept when folded. */
  const groupOf = (entry: ModelEntry, by: string) => (by === 'base' ? `base:${baseOf(entry)}` : `folder:${entry.folder}`)
  // A model shown from elsewhere is not left in a folded group.
  useEffect(() => {
    const entry = select && found?.find((one) => one.file === select)
    const group = entry && groupOf(entry, sort)
    if (group && folds.folded.includes(group)) folds.toggle(group)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [select, ready])

  const hosts = useMemo(() => (kind === 'checkpoints' ? hostNames(options?.models ?? [], found ?? []) : new Map<string, string>()), [kind, options, found])
  if (!options) return null
  const names = KIND_NAMES[kind]
  const all = found ?? []
  // Two filters over what was found: the family, and of SDXL alone the line. Each counts what the other leaves.
  const inBases = (entry: ModelEntry) => !bases.length || bases.includes(baseOf(entry))
  const inLines = (entry: ModelEntry) => !lines.length || (entry.base === 'SDXL' && lines.includes(lineOf(entry)))
  const inTypes = (entry: ModelEntry) => !types.length || types.includes(typeOf(entry))
  const entries = all.filter((entry) => inTypes(entry) && inBases(entry) && inLines(entry))
  const filtering = types.length > 0 || bases.length > 0 || lines.length > 0
  const typeOptions = counted(all.filter((entry) => inBases(entry) && inLines(entry)), typeOf, [...MAKES, ...types])
  const baseOptions = counted(all.filter((entry) => inTypes(entry) && inLines(entry)), baseOf, bases)
  const lineOptions = counted(all.filter((entry) => entry.base === 'SDXL' && inTypes(entry) && inBases(entry)), lineOf, lines)
  // A checkpoint is not for another one: every one of them is in the list, whatever its family.
  const otherOf = (entry: ModelEntry) => (kind === 'checkpoints' ? '' : otherBase(entry, against))
  // Asked for by its family, a model is shown where it is, not folded away as one for another checkpoint.
  const whole = filtering || sort === 'base'
  // Checkpoints of the other stations stand apart, at the bottom.
  const apart = (entry: ModelEntry) => kind === 'checkpoints' && !makesPictures(entry)
  const shown = whole ? entries : entries.filter((entry) => !otherOf(entry) && !apart(entry))
  // Of another family it may still work; of another architecture it cannot.
  const others = (['architecture', 'no', 'apart'] as const)
    .map((fit) => ({ fit, entries: entries.filter((entry) => (fit === 'apart' ? apart(entry) : otherOf(entry) && (fitOf(entry, against) === 'no') === (fit === 'no'))) }))
    .filter((group) => !whole && group.entries.length > 0)
  const chosen = entries.find((entry) => entry.file === selected)
  const settingsOf = (entry: ModelEntry) => {
    const name = kind === 'checkpoints' && makesPictures(entry) ? hosts.get(entry.file) : undefined
    return name ? ownSettingsLine(recommendedOf(options, name).values, options).line : ''
  }
  const sorts = SORTS.filter((entry) => kind !== 'embeddings' || !entry.use)
  const loaded = shortName(model)
  const family = !!options.modelDefaults?.[model]?.family

  const change = (entry: ModelEntry) => setFound((now) => (now ?? []).map((one) => (one.file === entry.file ? entry : one)))
  // Under Favourites, a model whose star is taken off leaves the list at once, with Undo.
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
      const at = chips.findIndex((chip) => chip.name.toLowerCase() === entry.name.toLowerCase())
      if (at >= 0) removeChip(at)
      else addChip(entry.name)
    } else if (kind === 'checkpoints' && !makesPictures(entry)) {
      useStore.getState().goTo(makesOf(entry) as 'video' | 'audio' | 'mesh')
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

  const order = sort === '' ? 'folder' : sort === 'base' ? 'base' : ''
  const headings = order ? [...new Set(shown.map((entry) => groupOf(entry, order)))] : []
  if (order === 'base') headings.sort((a, b) => Number(a.endsWith(UNKNOWN)) - Number(b.endsWith(UNKNOWN)) || a.localeCompare(b))
  /** With no picture among them, models are rows of words, not empty frames. */
  const compact = (list: ModelEntry[]) => !list.some((entry) => entry.picture)
  // The same three functions at every drawing, so that a tile whose model did not change stays.
  const settings = (entry: ModelEntry) => {
    const name = hosts.get(entry.file)
    if (name) pickModel(name, true)
  }
  // In the order they stand in, for a range and for the next one after a deletion.
  const inPlace = [...shown.toSorted((a, b) => (order ? headings.indexOf(groupOf(a, order)) - headings.indexOf(groupOf(b, order)) : 0)), ...others.flatMap((group) => group.entries)]
  const ticked = inPlace.filter((entry) => marked.includes(entry.file))
  const mark = (entry: ModelEntry, range: boolean) => {
    const from = inPlace.findIndex((one) => one.file === lastMarked.current)
    const to = inPlace.findIndex((one) => one.file === entry.file)
    lastMarked.current = entry.file
    if (range && from >= 0 && to >= 0) {
      const between = inPlace.slice(Math.min(from, to), Math.max(from, to) + 1).map((one) => one.file)
      setMarked((was) => [...new Set([...was, ...between])])
    } else setMarked((was) => (was.includes(entry.file) ? was.filter((file) => file !== entry.file) : [...was, entry.file]))
  }
  const deleting = useDeleteModels(kind, inPlace, (files) => {
    setMarked((was) => was.filter((file) => !files.includes(file)))
    if (files.includes(selected)) setSelected('')
    setPicking(false)
  })
  const many = picking || ticked.length > 0
  const stopPicking = () => {
    setMarked([])
    setPicking(false)
  }
  /** What stands open on the shelf now: what is folded away is not picked unseen. */
  const inSight = [...shown.filter((entry) => !order || !folds.folded.includes(groupOf(entry, order))), ...others.filter((group) => othersOpen.includes(group.fit)).flatMap((group) => group.entries)]
  const allTicked = inSight.length > 0 && inSight.every((entry) => marked.includes(entry.file))
  // Delete on one of those ticked is for all of them, on another one for it alone.
  const remove = (entry: ModelEntry) => deleting.remove(ticked.some((one) => one.file === entry.file) ? [entry, ...ticked.filter((one) => one.file !== entry.file)] : [entry])
  /** In the page wherever one is: the ends, for Tab from outside, and the one that takes the keys after a deletion. */
  const also = [inPlace[0]?.file, inPlace.at(-1)?.file, deleting.next.current].filter((file) => !!file) as string[]
  const bin = (entry: ModelEntry) => deleting.remove([entry])
  const now = useRef({ main, star, settings, mark, remove, bin })
  now.current = { main, star, settings, mark, remove, bin }
  const [tileDo] = useState(() => ({
    select: (entry: ModelEntry) => setSelected(entry.file),
    main: (entry: ModelEntry) => now.current.main(entry),
    star: (entry: ModelEntry) => now.current.star(entry),
    settings: (entry: ModelEntry) => now.current.settings(entry),
    mark: (entry: ModelEntry, range: boolean) => now.current.mark(entry, range),
    remove: (entry: ModelEntry) => now.current.remove(entry),
    bin: (entry: ModelEntry) => now.current.bin(entry),
  }))

  /** The tiles of some models, by folder or by family when that is the order. */
  const tiles = (list: ModelEntry[], by: '' | 'folder' | 'base') => {
    const groups: { folder: string; entries: ModelEntry[] }[] = []
    for (const entry of list) {
      const folder = by === 'folder' ? entry.folder : by === 'base' ? baseOf(entry) : ''
      // One name of a folder is one group, though the models may lie in two places on the disk.
      const same = groups.find((group) => group.folder === folder)
      if (same) same.entries.push(entry)
      else groups.push({ folder, entries: [entry] })
    }
    if (by === 'base') groups.sort((a, b) => Number(a.folder === UNKNOWN) - Number(b.folder === UNKNOWN) || a.folder.localeCompare(b.folder))
    return groups.map((group) => ({ ...group, rows: compact(group.entries) })).map((group, index) => {
      const key = groupOf(group.entries[0], by)
      const open = !by || !folds.folded.includes(key)
      return (
      <section key={`${group.folder}:${index}`} className="flex flex-col gap-2">
        {by && (
          <h3 className={cn('flex items-center gap-2', index > 0 && open && 'mt-3')}>
            <FoldButton open={open} onToggle={() => folds.toggle(key)}>
              <span className="min-w-0 text-base font-semibold text-foreground [overflow-wrap:anywhere]">{group.folder === UNKNOWN ? t('Family not stated') : group.folder || t('In the folder itself')}</span>
              <span className="text-sm tabular-nums text-muted-foreground">{group.entries.length}</span>
              {!open && group.entries.some((entry) => inRequest(entry)) && <span className="shrink-0 rounded bg-chosen px-1.5 py-px text-2xs font-semibold text-chosen-foreground">{t('in use')}</span>}
            </FoldButton>
          </h3>
        )}
        {open && <NearTiles near={near} items={group.entries} idOf={fileOf} min={group.rows ? 300 : kind === 'checkpoints' ? 180 : 150} gap={group.rows ? 8 : 12} tall={group.rows ? rowTall : tileTall} also={also}>
          {(entry) => (
            <Tile
              entry={entry}
              other={otherOf(entry)}
              tag={inRequest(entry)}
              compact={group.rows}
              selected={entry.file === selected}
              marked={marked.includes(entry.file)}
              marking={many}
              onSelect={tileDo.select}
              onMark={tileDo.mark}
              onDelete={tileDo.remove}
              onBin={tileDo.bin}
              onMain={tileDo.main}
              onStar={tileDo.star}
              onSettings={tileDo.settings}
              loaded={kind === 'checkpoints' && !!options.model && hosts.get(entry.file) === options.model}
              settings={settingsOf(entry)}
            />
          )}
        </NearTiles>}
      </section>
      )
    })
  }

  return (
    <div className="relative flex min-h-0 flex-1 [container-type:inline-size]">
      <div
        className="relative flex min-w-0 flex-1 flex-col"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !many || (event.target as HTMLElement).closest('input')) return
          event.stopPropagation()
          stopPicking()
        }}
      >
        {/* Where the middle column is narrow (1280 px), the count goes under the rest and the search gives way first. */}
        <div className="mt-[10px] flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-4">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <SearchField aria-label={t('Find {0}', names.many)} placeholder={t('Search models and tags')} value={typed} onChange={setQuery} wrapClass="w-[320px] min-w-[120px] max-w-full shrink" />
            <button
              type="button"
              aria-pressed={favourites}
              onClick={() => setFavourites(!favourites)}
              className={cn(
                'flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                favourites ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input text-muted-foreground hover:text-foreground',
              )}
            >
              <Star className={cn('size-3.5', favourites && 'fill-foreground')} aria-hidden />
              {t('Favourites only')}</button>
            {kind !== 'embeddings' && <FilterMany name={t('Type')} value={types} options={typeOptions} onChange={setTypes} className="max-w-72" />}
            {(baseOptions.length > 1 || bases.length > 0) && <FilterMany name={t('Model family')} value={bases} options={baseOptions} onChange={setBases} className="max-w-72" />}
            {!film && (lineOptions.length > 1 || lines.length > 0) && <FilterMany name={t('SDXL family')} value={lines} options={lineOptions} onChange={setLines} className="max-w-72" />}
            <Select small label={t('Sort')} className="h-8 w-auto shrink-0" value={sort} onValueChange={setSort} items={sorts.map((entry) => ({ value: entry.value, label: entry.label }))} />
            {headings.length > 1 && <FoldAll folded={headings.every((one) => folds.folded.includes(one))} onToggle={() => folds.toggleAll(headings)} />}
          </div>
          <button
            type="button"
            aria-pressed={many}
            disabled={!entries.length}
            title={t('Pick several models, to delete them at once')}
            onClick={() => (many ? stopPicking() : setPicking(true))}
            className={cn(
              'flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground',
              many ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input text-muted-foreground hover:text-foreground',
            )}
          >
            <SquareCheck className="size-3.5" aria-hidden />
            {t('Select')}</button>
          <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
            {found ? (filtering ? t('{0} of {1}', entries.length, all.length) : howMany(kind, entries.length)) : names.many}
            {kind !== 'checkpoints' && ' · '}
            {kind === 'checkpoints' ? '' : against.base ? t('made for {0}', [against.base, against.line].filter(Boolean).join(' · ')) : t('base unknown')}
            {kind !== 'checkpoints' && ` (${loaded || t('none')})`}
          </span>
        </div>
        {kind === 'loras' && !film && !family && !against.line && model && (
          <p className="mx-4 mt-2 shrink-0 text-xs text-muted-foreground">
            {loaded} {' '}{t('has no family set.')}{' '}
            <button
              type="button"
              className="text-foreground underline-offset-2 hover:underline"
              onClick={() => {
                const entry = entryOfCheckpoint(model, checkpoints ?? [])
                if (entry) onShowCheckpoint?.(entry.file)
              }}
            >
              {t('Set it')}</button>{' '}
            {t('to hide LoRAs for other families.')}</p>
        )}
        <div ref={list} className={cn('scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3 [overflow-anchor:none]', many ? 'pb-20' : 'pb-3')}>
          {found === null ? (
            <p className="text-xs text-muted-foreground">{t('Reading the model folders…')}</p>
          ) : entries.length === 0 && filtering && all.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('No {0} match the filter {1}.', names.many, [...types, ...bases, ...lines].map(filterWord).join(', '))}{' '}
              <button type="button" className="text-foreground underline-offset-2 hover:underline" onClick={() => (setTypes([]), setBases([]), setLines([]))}>
                {t('Clear the filters')}</button>
            </p>
          ) : entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {query ? t('Nothing matches “{0}”.', query) : favourites ? t('No {0} are starred.', names.many) : t('No {0} in the engine\'s folders.', names.many)}
            </p>
          ) : (
            <>
              {shown.length === 0 && (
                <p className="text-sm text-muted-foreground">{query ? t('Nothing matches “{0}” for this model.', query) : t('None for this model.')}</p>
              )}
              {tiles(shown, order)}
              {others.map(({ fit, entries: list }) => {
                const open = othersOpen.includes(fit)
                return (
                  <section key={fit} className="flex flex-col gap-2 border-t pt-3">
                    <button
                      type="button"
                      aria-expanded={open}
                      title={fit === 'apart' ? t('These checkpoints work in the stations Video, Audio and 3D') : fitWords(fit, !!film)}
                      onClick={() => setOthersOpen(open ? othersOpen.filter((one) => one !== fit) : [...othersOpen, fit])}
                      className="flex items-center gap-1 self-start rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                    >
                      <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />
                      {fit === 'apart' ? t('For video, sound and 3D ({0})', list.length) : fit === 'no' ? (film ? t('Do not fit this video model ({0})', list.length) : t('Do not fit this checkpoint ({0})', list.length)) : t('Another model family, results may vary ({0})', list.length)}
                    </button>
                    {open && tiles(list, '')}
                  </section>
                )
              })}
            </>
          )}
        </div>
        {many && (
          <div role="group" aria-label={t('Selected models')} className="absolute inset-x-4 bottom-4 z-10 mx-auto flex w-fit flex-wrap items-center gap-2 rounded-panel border bg-popover px-3 py-2 shadow-elevation-3">
            <span className="text-sm tabular-nums">{t('{0} {0|model|models}', ticked.length)}{ticked.length > 0 && ` · ${megabytes(ticked.reduce((sum, entry) => sum + entry.size, 0))}`}</span>
            <Button size="sm" variant="outline" disabled={!inSight.length || allTicked} onClick={() => setMarked((was) => [...new Set([...was, ...inSight.map(fileOf)])])}>{t('All shown ({0})', inSight.length)}</Button>
            <Button size="sm" variant="ghost" onClick={stopPicking}>{ticked.length ? t('Clear the selection') : t('Cancel')}</Button>
            <Button size="sm" variant="destructive" className="ml-2" disabled={!ticked.length} title={ticked.length ? undefined : t('Nothing is selected yet.')} busy={deleting.busy} onClick={() => deleting.remove(ticked)}>
              <Trash2 aria-hidden /> {t('Delete')}
            </Button>
          </div>
        )}
        {deleting.dialog}
      </div>
      {chosen && (
        <aside aria-label={t('The chosen model')} className="flex w-[300px] shrink-0 flex-col overflow-hidden border-l bg-background [@container(max-width:600px)]:absolute [@container(max-width:600px)]:inset-0 [@container(max-width:600px)]:z-20 [@container(max-width:600px)]:w-full [@container(max-width:600px)]:border-l-0">
          <Detail key={chosen.file} entry={chosen} tag={inRequest(chosen)} onMain={() => main(chosen)} onStar={() => star(chosen)} onSettings={() => settings(chosen)} onChange={change} onDelete={() => deleting.remove([chosen])} onClose={() => setSelected('')} />
        </aside>
      )}
    </div>
  )
}
