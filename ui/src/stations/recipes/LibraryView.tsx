import { useEffect, useRef, useState } from 'react'
import { Check, Library, Search } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty'
import { ExportDialog } from '@/components/ExportDialog'
import { Input, ToggleGroup } from '@/components/ui/controls'
import { DateRangeChip, FilterChip } from '@/components/ui/filter'
import { cn } from '@/lib/utils'
import { arrive } from '@/lib/motion'
import { useStore } from '@/store'
import type { LibraryFound, LibraryQuery } from '@/types'
import { t } from '@/lib/i18n'

type Found = LibraryFound['pictures'][number]
type Mark = NonNullable<LibraryQuery['mark']>

const MARKS: { value: Mark | 'all'; label: string; hint: string }[] = [
  { value: 'all', label: t('All'), hint: t('Picked, rejected and not marked') },
  { value: 'picked', label: t('Picked'), hint: t('Only the pictures picked on their sheet') },
  { value: 'rejected', label: t('Rejected'), hint: t('Only the pictures rejected on their sheet') },
  { value: 'unmarked', label: t('Not marked'), hint: t('Neither picked nor rejected') },
]

/** A day as 'YYYY-MM-DD' as seconds since 1970, at the start of that day here; with
 * `next`, the start of the day after it. */
const dayOf = (day: string, next = false) => {
  if (!day) return null
  const at = new Date(`${day}T00:00:00`)
  if (Number.isNaN(at.getTime())) return null
  if (next) at.setDate(at.getDate() + 1)
  return at.getTime() / 1000
}

/** "12 Dec 2026, 14:05" */
const when = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** The library: every picture of the sheets still kept, found by its words, cards, checkpoint,
 * LoRAs, date and marks. A picked one shows its newest version, as in the tray. */
export function LibraryView() {
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('') // the words, once typing has paused
  const [model, setModel] = useState('')
  const [lora, setLora] = useState('')
  const [card, setCard] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [mark, setMark] = useState<Mark | 'all'>('all')
  const [found, setFound] = useState<LibraryFound | null>(null)
  const [more, setMore] = useState(false)
  const [failed, setFailed] = useState('')
  const asking = useRef(0)

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [words])

  const query = (offset: number): LibraryQuery => {
    const [source, name] = !card ? ['', ''] : card.split('\n')
    return {
      words: asked,
      model,
      lora,
      card: !card ? null : { source, name },
      since: dayOf(from),
      until: dayOf(to, true),
      mark: mark === 'all' ? '' : mark,
      offset,
    }
  }

  useEffect(() => {
    const number = ++asking.current
    setFailed('')
    api
      .searchLibrary(query(0))
      .then((answer) => number === asking.current && setFound(answer))
      .catch((error: Error) => number === asking.current && setFailed(error.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, model, lora, card, from, to, mark])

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
  const filtered = !!asked || !!model || !!lora || !!card || !!from || !!to || mark !== 'all'
  const clear = () => {
    setWords('')
    setAsked('')
    setModel('')
    setLora('')
    setCard('')
    setFrom('')
    setTo('')
    setMark('all')
  }

  /** The picture shown for a found one: its newest version when picked. */
  const shown = (picture: Found) => picture.final || picture.id
  const picked = (id: string) => setFound((now) => (now ? { ...now, pictures: now.pictures.map((one) => (one.id === id ? { ...one, picked: true, rejected: false } : one)) } : now))

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="search" aria-label={t('Search the library')} className="flex flex-wrap items-center gap-2 border-b border-divider px-6 py-3">
        <div className="relative w-[260px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
          <Input value={words} onChange={(event) => setWords(event.target.value)} placeholder={t('In the words or the negative')} aria-label={t('Words')} className="pl-8" />
        </div>
        <FilterChip
          name={t('Checkpoint')}
          value={model}
          onChange={(value) => setModel(value)}
          options={(choices?.models ?? []).map((one) => ({ value: one.name, label: one.name, count: one.count }))}
        />
        <FilterChip
          name="LoRA"
          value={lora}
          onChange={(value) => setLora(value)}
          options={(choices?.loras ?? []).map((one) => ({ value: one.name, label: one.name, count: one.count }))}
        />
        <FilterChip
          name={t('Card')}
          value={card}
          onChange={(value) => setCard(value)}
          options={(choices?.cards ?? []).map((one) => ({ value: `${one.source}\n${one.name}`, label: one.title, count: one.count }))}
        />
        <DateRangeChip
          name={t('Made')}
          from={from}
          to={to}
          onChange={(start, end) => {
            setFrom(start)
            setTo(end)
          }}
        />
        <ToggleGroup value={mark} onValueChange={setMark} items={MARKS} className="ml-auto" />
        {filtered && (
          <Button variant="ghost" size="sm" onClick={clear}>
            {t('Show all')}</Button>
        )}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3">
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
              <Button variant="secondary" onClick={() => useStore.getState().goTo('pick')}>
                {t('Go to Pick')}</Button>
            }
          >
            {t('The pictures you keep on Pick come here.')}
          </EmptyState>
        ) : (
          <>
            <div className="mb-3 flex items-start gap-3">
            <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
              {found.total === 0
                ? filtered
                  ? t('No picture kept matches.')
                  : t('The library is empty: make a sheet first.')
                : t('{0} {0|picture|pictures}, the newest first.', found.total)}
              {found.gone > 0 && t(' {0} more matched, but were thrown away with their old sheets: only what was picked is kept for good.', found.gone)}
            </p>
            {found.pictures.length > 0 && (
              <ExportDialog
                ids={found.pictures.map(shown)}
                label={t('Export the {0} shown…', found.pictures.length)}
                hint={t('The pictures shown here, each as its newest version: as PNG, JPEG or WebP, with a watermark, into a zip or a folder')}
                row="h-8 shrink-0 rounded-md border border-input px-3 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
              />
            )}
            </div>
            <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
              {found.pictures.map((picture, index) => (
                <FoundTile key={picture.id} picture={picture} ids={found.pictures.map(shown)} index={index} onPicked={picked} />
              ))}
            </div>
            {found.pictures.length < found.total && (
              <div className="mt-4 flex justify-center">
                <Button variant="outline" size="sm" onClick={showMore} disabled={more}>
                  {more ? t('Looking…') : t('Show more ({0} left)', found.total - found.pictures.length)}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** One picture found: opened on a double click, with what can be done with it on resting. */
function FoundTile({ picture, ids, index, onPicked }: { picture: Found; ids: string[]; index: number; onPicked: (id: string) => void }) {
  const { view, mark, openFix, readFiles } = useStore.getState()
  const id = picture.final || picture.id
  const seed = String(picture.params.subseed ?? picture.params.seed ?? '')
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
  const line = [picture.params.model ? String(picture.params.model).replace(/\.[^.]+$/, '') : '', seed && t('seed {0}', seed), when(picture.created)]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="group relative" data-found={picture.id}>
      <button
        type="button"
        title={`${line}\n${picture.params.prompt ?? ''}`.trim()}
        aria-label={t('Seed {0}: press to open', seed)}
        onClick={() => view({ ids, index, beside: null })}
        className={cn(
          'block w-full overflow-hidden rounded-[6px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-foreground',
          picture.picked && 'ring-[3px] ring-chosen',
        )}
      >
        <img
          src={api.imageUrl(id, 'thumb')}
          alt=""
          loading="lazy"
          onLoad={(event) => arrive(event.currentTarget, id)}
          className={cn('block w-full transition-opacity duration-instant', picture.rejected && 'opacity-40 saturate-[.3]')}
          style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
        />
      </button>
      {picture.picked && (
        <span className="pointer-events-none absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-chosen text-background">
          <Check className="size-3" strokeWidth={3} aria-hidden />
        </span>
      )}
      <p className="mt-1 truncate text-[11px] text-muted-foreground">{line}</p>
      <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <Button size="sm" variant="secondary" className="h-6 px-2 text-[11px]" onClick={takeSettings} disabled={busy} title={t('Read how it was made, to take its settings into the form')}>
          {t('Settings')}</Button>
        {picture.picked ? (
          <Button size="sm" variant="secondary" className="h-6 px-2 text-[11px]" onClick={() => openFix(picture.id)} title={t('Open it in Fix')}>
            {t('Fix')}</Button>
        ) : (
          <Button size="sm" variant="secondary" className="h-6 px-2 text-[11px]" onClick={pick} title={t('Pick it: it goes to the tray and is kept for good')}>
            {t('Pick')}</Button>
        )}
      </div>
    </div>
  )
}
