import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Dialog } from 'radix-ui'
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'

import { Button, QUIET_LINK } from '@/components/ui/button'
import { CardMark, shortModel, useCardMarks } from '@/components/CardMark'
import { Message } from '@/components/Shell'
import { freeLines, loraWeights, lorasInWords, readLines, type ReadLine } from '@/lib/fileRead'
import { heldBack, pinNames } from '@/lib/pins'
import { savedHow } from '@/lib/savedFrom'
import { useTakeFilms } from '@/lib/takeFilms'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { FileRead, SavedFrom } from '@/types'
import { t } from '@/lib/i18n'

/** A text button that takes one line. */
const TAKE = 'text-xs underline underline-offset-2 outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)

/** Programs whose own text was read, by their names. */
const PROGRAMS: Partial<Record<FileRead['format'], string>> = { swarmui: 'SwarmUI', fooocus: 'Fooocus', invokeai: 'InvokeAI', novelai: 'NovelAI' }

function sourceChip(read: FileRead) {
  const program = PROGRAMS[read.format]
  if (program) return program
  if (read.format === 'a1111') return t('A1111 family · {0}', read.container === 'jpeg' ? 'JPEG' : read.container === 'webp' ? 'WebP' : 'PNG text')
  if (read.format === 'comfyui') return t('ComfyUI · the graph')
  if (read.format === 'nyxdiffusion') return t('NyxDiffusion')
  return t('Nothing found')
}

function sourceLine(read: FileRead) {
  if (read.format === 'a1111' || read.format === 'nyxdiffusion' || PROGRAMS[read.format]) return t('What differs from your settings has Take; the rest is the same already.')
  if (read.format === 'comfyui' && read.comfy?.read_from) {
    const [id, kind] = read.comfy.read_from.split(' · ')
    return read.comfy.samplers > 1
      ? t('{0} samplers; read from the one that starts from an empty picture (node {1}, {2})', read.comfy.samplers, id, kind)
      : t('Read from its sampler (node {0}, {1})', id, kind)
  }
  return ''
}

/** A key in a small box. */
function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[4px] border border-input px-1 font-sans text-xs text-muted-foreground">
      {children}
    </kbd>
  )
}

/** Words shown whole and wrapped; over six lines they fold, with Show all. */
function Folded({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  const box = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    const node = box.current
    if (node && !open) setLong(node.scrollHeight > node.clientHeight + 1)
  }, [text, open])
  return (
    <>
      <p ref={box} className={cn('whitespace-pre-wrap break-words', !open && 'line-clamp-6')}>
        {text}
      </p>
      {long && (
        <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => setOpen(!open)}>
          {open ? t('Show less') : t('Show all')}
        </button>
      )}
    </>
  )
}

const ok = (text: string) => <p className="text-xs text-muted-foreground">✓ {text}</p>
const warn = (text: string) => <p className="text-xs text-warning">⚠ {text}</p>

/** What the window says of a file: its source, its lines, the rest of its text. */
function Lines({ read, lines }: { read: FileRead; lines: ReadLine[] }) {
  const takeRead = useStore((state) => state.takeRead)
  const markOf = useCardMarks(read.cards)
  const [more, setMore] = useState(false)
  const [raw, setRaw] = useState(false)
  const unread = read.format === 'comfyui' && read.words === null ? t('Made in ComfyUI. Could not read its prompt: {0}.', read.comfy?.why || t('its graph could not be read')) : ''

  if (read.format === 'none') {
    return <p className="text-sm leading-snug">{t('This file does not say how it was made. Its text was taken off, or it was never written.')}</p>
  }
  if (unread && !lines.some((line) => line.value !== null)) return <p className="text-sm leading-snug">{unread}</p>

  const notes = (line: ReadLine) => {
    if (line.key === 'model' && read.host.model.alike) return warn(t('{0} files here have this name: {1} is taken', read.host.model.alike, read.take.model ?? ''))
    if (line.key === 'model' && read.host.model.other) return warn(t('the file of this name here is another one'))
    if (line.key === 'model') return read.host.model.here ? ok(t('here, found by its file')) : warn(t('not here: the one that is loaded stays'))
    if (line.key === 'sampler') {
      const s = read.settings
      return (s.sampler && !read.host.sampler) || (s.scheduler && !read.host.scheduler) ? warn(t('not on this host: the request’s stays')) : null
    }
    if (line.key === 'words') {
      const gone = lorasInWords(read) ? read.loras.filter((lora) => !lora.here) : []
      return (
        <>
          {read.notes?.includes('two_texts') && warn(t('Two texts, one for each text encoder, are joined here: both encoders read all of it.'))}
          {read.notes?.includes('compel') && warn(t('.and(), .blend() and .swap() of InvokeAI are left as written: they are read as words here.'))}
          {gone.map((lora) => <div key={lora.name}>{warn(t('{0} is not among your LoRAs: it stays in the prompt as written', shortModel(lora.name)))}</div>)}
        </>
      )
    }
    if (line.key === 'hires') return read.host.upscaler ? null : warn(read.settings.hires?.upscaler ? t('{0} is not among your upscalers: yours stays', read.settings.hires.upscaler) : t('it does not say its upscaler: yours stays'))
    if (line.key === 'denoise') return warn(t('It was made from another picture, which the file does not hold: these settings alone make another one.'))
    if (line.key === 'cards') {
      const gone = read.cards.filter((card) => !card.here)
      return gone.map((card) => (
        <p key={`${card.source}\n${card.name}`} className="text-xs text-muted-foreground">
          {card.title} {' '}{t('is missing from your packs. Use its settings adds the style\'s text directly to the prompt, as a recipe does.')}</p>
      ))
    }
    return null
  }

  const value = (line: ReadLine) => {
    if (line.value === null) return <p className="text-muted-foreground">{unread}</p>
    if (line.key === 'words' || line.key === 'negative') return <Folded text={line.value} />
    if (line.key === 'cards')
      return (
        <ul className="flex flex-wrap gap-1">
          {read.cards.map((card) => (
            <li
              key={`${card.source}\n${card.name}`}
              title={card.name}
              className={cn('flex h-6 items-center gap-1.5 rounded-full border border-input pl-0.5 pr-2 text-xs', !card.here && 'opacity-60')}
            >
              <CardMark card={markOf(card) ?? card} category={markOf(card)?.category ?? ''} />
              {card.title || cardTitle(card.name)}
            </li>
          ))}
        </ul>
      )
    if (line.key === 'loras')
      return (
        <ul className="flex flex-col gap-0.5">
          {read.loras.map((lora, index) => (
            <li key={`${index}:${lora.name}`} className="flex items-baseline gap-2">
              <span>
                {shortModel(lora.name)} {loraWeights(lora)}
              </span>
              <span className={cn('text-xs', lora.here ? 'text-muted-foreground' : 'text-warning')}>{lora.here ? t('✓ here') : t('⚠ not here')}</span>
            </li>
          ))}
        </ul>
      )
    return <p className="tabular-nums">{line.value}</p>
  }

  return (
    <div className="flex flex-col">
      {lines.map((line) => (
        <div key={line.key} className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-start gap-x-3 border-b border-border py-2 text-sm leading-snug">
          <span className="pt-px text-xs text-muted-foreground">{line.label}</span>
          <div className="flex min-w-0 flex-col gap-1">
            {value(line)}
            {line.differs && line.key !== 'loras' && <p className="break-words text-xs text-muted-foreground">{t('now:')}{' '}{line.now.trim() || t('nothing')}</p>}
            {notes(line)}
          </div>
          <div className="pt-px text-right">
            {line.take ? (
              <button type="button" className={TAKE} onClick={() => void takeRead(line.key)}>
                {t('Take')}</button>
            ) : line.value !== null && line.key !== 'denoise' && !line.differs && (line.key !== 'model' || read.host.model.here) ? (
              <span className="text-xs text-muted-foreground">{t('same as in Generate')}</span>
            ) : null}
          </div>
        </div>
      ))}
      {read.other.length === 0 && read.raw && (
        <div className="flex flex-col gap-2 pt-3">
          <button type="button" className={cn(TAKE, 'self-start')} onClick={() => setRaw(!raw)}>
            {raw ? t('Hide the whole text') : t('Show the whole text')}
          </button>
          {raw && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-input bg-background p-2 font-mono text-xs">{read.raw}</pre>}
        </div>
      )}
      {read.other.length > 0 && (
        <div className="flex flex-col gap-2 pt-3">
          <button type="button" className="flex items-baseline gap-2 self-start text-left outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" onClick={() => setMore(!more)}>
            {more ? <ChevronLeft className="size-3.5 -rotate-90 self-center" aria-hidden /> : <ChevronRight className="size-3.5 self-center" aria-hidden />}
            <span className="text-sm font-medium">{t('Also in the file ·')}{' '}{read.other.length}</span>
            <span className="text-xs text-muted-foreground">{t('no such setting here: read but not applied')}</span>
          </button>
          {more && (
            <>
              <dl className="grid grid-cols-[minmax(120px,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 pl-5 text-xs">
                {read.other.map((entry, index) => (
                  <div key={`${index}:${entry.key}`} className="contents">
                    <dt className="text-muted-foreground">{entry.key}</dt>
                    <dd className="break-words">{entry.value}</dd>
                  </div>
                ))}
              </dl>
              {read.raw && (
                <button type="button" className={cn(TAKE, 'ml-5 self-start')} onClick={() => setRaw(!raw)}>
                  {raw ? t('Hide the whole text') : t('Show the whole text')}
                </button>
              )}
              {raw && read.raw && <pre className="ml-5 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-input bg-background p-2 font-mono text-xs">{read.raw}</pre>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Which picture of the library this file was saved from, when it is known, and the way to it. */
function Source({ from }: { from: SavedFrom | null }) {
  const { closeReading, view, goTo } = useStore.getState()
  if (!from)
    return <p className="text-xs text-muted-foreground">{t('Not recognised as a file saved from here. One that was changed since, or saved before version 0.2.0, cannot be matched to its picture.')}</p>
  const { record } = from
  const open = () => {
    closeReading()
    if (record?.video) {
      useTakeFilms.setState({ added: record })
      goTo('video')
    } else view({ ids: [from.id], index: 0, beside: null })
  }
  return (
    <section aria-label={t('Saved from here')} className="flex flex-col items-start gap-1.5 border-t border-border pt-2 text-xs">
      <p className="font-medium">{t('Saved from here')}</p>
      <p className="break-words text-muted-foreground">{savedHow(from)}</p>
      {record ? (
        <Button variant="outline" size="sm" onClick={open}>{record.video ? t('Open its video') : t('Open its picture')}</Button>
      ) : (
        <p className="text-warning">{t('The picture itself was deleted from the library.')}</p>
      )}
    </section>
  )
}

/** The window of a dropped picture: what it says of how it was made, and what of it to take.
 * Nothing is written until a button is pressed. */
export function FileReading() {
  const reading = useStore((state) => state.reading)
  const request = useStore((state) => state.request)
  const options = useStore((state) => state.options)
  const pins = useStore((state) => state.pins)
  const finish = useStore((state) => state.finish)
  const { readAt, closeReading, readDone, takeRead, addReadToLibrary, openPictures, addReference, putTags, putDescription } = useStore.getState()
  const file = reading?.files[reading.at]
  const read = reading?.reads[reading.at]
  const url = useMemo(() => (file ? URL.createObjectURL(file) : ''), [file])
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url])
  const [shape, setShape] = useState<{ w: number; h: number } | null>(null)
  useEffect(() => setShape(null), [url])

  if (!reading || !file) return null
  const total = reading.files.length
  const found = read && typeof read !== 'string' ? read : null
  const lines = found && request ? readLines(found, request, options, finish) : []
  const takes = lines.filter((line) => line.take && line.differs)
  const w = found?.width || shape?.w
  const h = found?.height || shape?.h

  // What Use its settings takes, and what stays.
  const { left } = request ? heldBack(request, Object.assign({}, request, ...takes.map((line) => line.take)), pins, options) : { left: [] }
  const stays: string[] = left.length ? [t('Pinned: {0}', pinNames(left))] : []
  if (found && found.settings.model && !found.host.model.here) stays.push(t('the loaded model stays'))
  if (found && found.format !== 'nyxdiffusion' && request?.cards.length) stays.push(t('your styles are cleared: their text is included'))
  const what = [freeLines(takes, left).map((line) => line.said).join(', '), ...stays].filter(Boolean).join(' · ')

  const onKey = (event: KeyboardEvent) => {
    if (total < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    if ((event.target as HTMLElement).closest('input, textarea')) return
    event.preventDefault()
    event.stopPropagation()
    readAt(reading.at + (event.key === 'ArrowLeft' ? -1 : 1))
  }

  const reference = async () => {
    await addReference(file)
    if (!useStore.getState().error) useStore.setState({ notice: t('Kept {0} as a reference image. It is on Generate, under Reference images.', file.name), noticeUndo: null })
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && closeReading()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          onKeyDown={onKey}
          className="fixed left-1/2 top-1/2 z-50 flex h-[760px] max-h-[calc(100vh-48px)] w-[1040px] max-w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-card shadow-lg outline-none"
        >
          <div className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-4">
            <Dialog.Title className="shrink-0 text-md font-bold">{t('File details')}</Dialog.Title>
            <span className="min-w-0 truncate text-xs text-muted-foreground">{file.name}</span>
            <span className="flex-1" />
            {total > 1 && (
              <span className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                <Button variant="ghost" size="icon-sm" aria-label={t('The file before')} disabled={reading.at === 0} onClick={() => readAt(reading.at - 1)}>
                  <ChevronLeft aria-hidden />
                </Button>
                {reading.at + 1} {' '}{t('of')}{' '}{total}
                <Button variant="ghost" size="icon-sm" aria-label={t('The file after')} disabled={reading.at === total - 1} onClick={() => readAt(reading.at + 1)}>
                  <ChevronRight aria-hidden />
                </Button>
              </span>
            )}
            <Dialog.Close className="flex items-center gap-2 rounded px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
              <Key>{t('Esc')}</Key>
              {t('Close')}</Dialog.Close>
          </div>

          <div className="relative flex min-h-0 flex-1">
            <div className="flex w-[340px] shrink-0 flex-col gap-2 border-r border-border p-4">
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md bg-background">
                <img
                  src={url}
                  alt=""
                  className="max-h-full max-w-full object-contain"
                  onLoad={(event) => setShape({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
                />
              </div>
              <p className="break-words text-xs text-muted-foreground">
                {file.name}
                {w && h ? ` · ${w} × ${h}` : ''} · {sizeOf(file.size)}
              </p>
              {reading.from[reading.at] !== undefined && <Source from={reading.from[reading.at] ?? null} />}
            </div>
            {/* Room at the bottom so the last line scrolls clear of a notice lying over it. */}
            <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pb-16">
              {read === undefined ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  {t('Reading {0}…', file.name)}
                </p>
              ) : typeof read === 'string' ? (
                <p className="text-sm text-destructive">{read}</p>
              ) : (
                <>
                  <div className="flex flex-col items-start gap-1.5">
                    <span className="rounded-full border border-input px-2 py-0.5 text-xs">{sourceChip(read)}</span>
                    {sourceLine(read) && <p className="text-xs text-muted-foreground">{sourceLine(read)}</p>}
                  </div>
                  <Lines key={reading.at} read={read} lines={lines} />
                </>
              )}
            </div>
            <Message />
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-3">
            {takes.length > 0 && (
              <>
                <Button onClick={() => void takeRead('all')}>{t('Use its settings')}</Button>
                <span className="min-w-0 flex-1 text-xs text-muted-foreground">{what}</span>
              </>
            )}
            <span className={cn(takes.length === 0 && 'flex-1')} />
            <Button variant="outline" size="sm" disabled={typeof read === 'string'} title={t('Into the library and the tray: Fix and Letter work on it')} onClick={() => void openPictures([file]).then((taken) => taken && readDone(file))}>
              {t('Put it in the tray')}</Button>
            {total > 1 && (
              <Button variant="outline" size="sm" onClick={() => void addReadToLibrary(true)}>
                {t('Add all')}{' '}{total} {' '}{t('to the library as one batch')}</Button>
            )}
            <Button variant="outline" size="sm" disabled={typeof read === 'string'} onClick={() => void addReadToLibrary(false)}>
              {t('Add it to the library')}</Button>
            <Button variant="outline" size="sm" disabled={typeof read === 'string'} onClick={() => void reference()}>
              {t('Use as a reference')}</Button>
            {options?.tagger && (
              <Button variant="outline" size="sm" disabled={typeof read === 'string'} onClick={() => void putTags(file, t('Added its tags to the prompt.'))}>
                {t('Add its tags to the prompt')}</Button>
            )}
            {!!options?.captioners?.length && (
              <Button variant="outline" size="sm" disabled={typeof read === 'string'} onClick={() => void putDescription(file)}>
                {t('Add its description to the prompt')}</Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
